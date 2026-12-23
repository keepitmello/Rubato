import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createLockRecord, LockContentionError, withLock } from "@rubato/memory-core"
import { collectSkillEvidence, type EvidenceState } from "./skill-evidence"
import type { SkillProposalPassOptions } from "./skill-proposals"
import { scanStoreSessions, type StoreScan } from "./stores"
import type { TranscriptSource } from "./transcript"

interface CursorState {
  readonly floor: number
  readonly cursors: Record<string, number>
  readonly evidence?: EvidenceState
}

interface Scope {
  readonly memoryRoot: string
  readonly store: string
  readonly companionId?: string
  readonly workspacePath: string
  readonly initialFloor: number
}

export type ImprovementBatch = Pick<SkillProposalPassOptions, "store" | "memoryRoot" | "workspacePath" | "companionId" | "projectId" |
  "verifiedInputs" | "sessionPaths" | "sinceMs" | "runDir" | "runId">

// T3 project ids are not memory agent names. Only attribute an id if the app threads
// in this batch all belong to one live project; native journals have no such id.
function appProjectId(inputs: readonly TranscriptSource[]): string | undefined {
  const threads = inputs.filter(input => input.header.id.startsWith("acp:") && !input.path.endsWith(".jsonl"))
  if (!threads.length) return
  const db = new DatabaseSync(threads[0]!.path, { readOnly: true })
  try {
    const statement = db.prepare("SELECT project_id FROM orchestration_v2_projection_threads WHERE thread_id=? AND deleted_at IS NULL")
    const ids = new Set(threads.map(thread => statement.get(thread.header.id.slice(4))?.project_id))
    const [id] = ids
    return ids.size === 1 && typeof id === "string" ? id : undefined
  } finally { db.close() }
}

/** Each registered home and each project checkout owns a private transaction. A reused
 * companion id or memory agent must not carry examples into a different directory. */
export function improvementCursor(scope: Scope) {
  const key = createHash("sha256").update(JSON.stringify([scope.store, scope.companionId, scope.workspacePath])).digest("hex")
  const path = join(scope.memoryRoot, "skill-proposals", "cursors", `${key}.json`)
  function load(): CursorState {
    try {
      const state = JSON.parse(readFileSync(path, "utf8"))
      if (!Number.isFinite(state.floor) || !state.cursors) throw new Error("Invalid improvement cursor")
      return state
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return { floor: scope.initialFloor, cursors: {} }
    }
  }
  const since = (state: CursorState) => (id: string) => Object.hasOwn(state.cursors, id) ? state.cursors[id]! : state.floor
  const sinceMs = since(load())
  async function consume(inputs: readonly TranscriptSource[], generate: (batch: ImprovementBatch) => Promise<unknown>, teamsRuntimeDir: string) {
    if (!inputs.some(s => s.rows.some(row => row.through > sinceMs(s.header.id)))) return
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const lock = await createLockRecord("self-improvement")
    try {
      await withLock(`${path}.lock`, lock, async () => {
        // A competing tick may already have consumed some or all of the frozen snapshot.
        const state = load()
        const floor = since(state)
        const cursors: Record<string, number> = Object.assign(Object.create(null), state.cursors)
        const fresh = inputs.map(source => ({ ...source, rows: source.rows.filter(row => row.through > floor(source.header.id)) }))
          .filter(source => source.rows.length)
        if (!fresh.length) return
        for (const source of fresh) {
          const id = source.header.id
          cursors[id] = source.rows.reduce((latest, row) => Math.max(latest, row.through), floor(id))
        }
        const { verified, state: evidence } = collectSkillEvidence({ store: scope.store, sessionPaths: fresh, sinceMs: floor,
          teamsRuntimeDir, maxSessions: Infinity }, state.evidence)
        if (verified.length) {
          const runId = `improvement-${randomUUID()}`
          await generate({ store: scope.store, memoryRoot: scope.memoryRoot, sessionPaths: fresh, sinceMs: floor,
            ...(scope.companionId ? { companionId: scope.companionId } : { workspacePath: scope.workspacePath, projectId: appProjectId(fresh) }),
            verifiedInputs: verified, runId, runDir: join(scope.memoryRoot, "skill-proposals", "runs", runId) })
        }
        // Commit empty evidence too, but never advance on a thrown provider/storage error.
        const tmp = `${path}.${randomUUID()}.tmp`
        try {
          writeFileSync(tmp, JSON.stringify({ floor: state.floor, cursors, evidence }), { mode: 0o600 })
          renameSync(tmp, path)
        } finally { rmSync(tmp, { force: true }) }
      }, { waitTimeoutMs: 0 })
    } catch (error) {
      if (!(error instanceof LockContentionError)) throw error
    }
  }
  return { path, sinceMs, consume }
}

/** One journal/SQLite snapshot, two independent read intervals. The project's memory
 * status and due gate must never count rows that only improvement still needs. */
export function scanWithImprovements(options: Parameters<typeof scanStoreSessions>[0],
  scopeFor: (store: string) => Pick<Scope, "memoryRoot" | "initialFloor"> | undefined) {
  const projects = new Map<string, { store: string; cursor?: ReturnType<typeof improvementCursor>; inputs: TranscriptSource[] }>()
  const scan = scanStoreSessions({ ...options,
    resolveStore(cwd) {
      const store = options.resolveStore(cwd)
      if (store === undefined) return
      const scope = scopeFor(store)
      let workspacePath: string | undefined
      if (scope && isAbsolute(cwd)) {
        try { if (statSync(cwd).isDirectory()) workspacePath = realpathSync(cwd) } catch { /* removed worktree */ }
      }
      const key = JSON.stringify([store, workspacePath])
      if (!projects.has(key)) projects.set(key, { store, inputs: [],
        cursor: scope && workspacePath ? improvementCursor({ ...scope, workspacePath, store }) : undefined })
      return key
    },
    sinceMs(key, id) {
      const { store, cursor } = projects.get(key)!
      return Math.min(options.sinceMs(store, id), cursor?.sinceMs(id) ?? Infinity)
    },
  })
  const memory: StoreScan = { sessions: new Map(), folders: new Map() }
  for (const [key, { store, inputs, cursor }] of projects) {
    const folders = memory.folders.get(store) ?? new Set<string>()
    for (const cwd of scan.folders.get(key) ?? []) folders.add(cwd)
    memory.folders.set(store, folders)
    const list = memory.sessions.get(store) ?? []
    for (const entry of scan.sessions.get(key) ?? []) {
      const source = entry.source!
      if (cursor) inputs.push(source)
      const since = options.sinceMs(store, entry.id)
      const rows = source.rows.filter(row => row.through > since)
      if (rows.length) list.push({ ...entry, source: { ...source, rows } })
    }
    if (list.length) memory.sessions.set(store, list)
  }
  return { ...memory, projects: [...projects.values()] }
}
