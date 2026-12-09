import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { readFile, realpath, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { MemoryIdentityPaths } from "@rubato/memory-core"
import type { Git } from "./runner"

/** Recall only determines eligibility for a spot check. Neither the model nor search receives counts. */
export function coldCandidates(pathsByAge: string[], recalled: ReadonlySet<string>, seed: string): string[] {
  const draw = (pool: string[], count: number) => pool.map(path => ({
    path, order: createHash("sha256").update(`${seed}\0${path}`).digest("hex"),
  })).sort((a, b) => a.order.localeCompare(b.order)).slice(0, count).map(entry => entry.path)
  const old = draw(pathsByAge.slice(0, Math.max(2, Math.ceil(pathsByAge.length / 3))), 2)
  return [...old, ...draw(pathsByAge.filter(path => !old.includes(path) && !recalled.has(path)), 2)]
}

/**
 * Three nearest records in this store using cached vectors from msearch's local SQLite index.
 * Mirrors the old record-neighbors.py without Python or Redis.
 */
async function nearestNeighborsFromSqlite(input: {
  dbPath: string; worktree: string; repo: string; store: string; files: string[]; channel: string
}): Promise<Record<string, string[]>> {
  if (input.files.length < 2 || !existsSync(input.dbPath)) return {}
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(input.dbPath, { readOnly: true })
    const fileStmt = db.prepare("SELECT fingerprint FROM files WHERE ns = ? AND rel = ?")
    const chunkStmt = db.prepare(
      "SELECT file_path, vector FROM chunks WHERE ns = ? AND rel = ? AND chunk_idx IN ('0', '1', '1-0') AND vector IS NOT NULL",
    )
    const resolvedRepo = await realpath(input.repo).catch(() => input.repo)
    const names: string[] = []
    const vectors: Float32Array[] = []
    for (const relFile of input.files) {
      const rel = `${input.store}/repo/${relFile}`
      const row = fileStmt.get(input.channel, rel) as { fingerprint?: string } | undefined
      if (!row?.fingerprint) continue
      const bytes = await readFile(join(input.worktree, relFile)).catch(() => null)
      if (!bytes) continue
      const digest = createHash("sha256").update(bytes).digest("hex")
      if (row.fingerprint.split(":").at(-1) !== digest) continue
      const expectedPath = join(resolvedRepo, relFile)
      const legacyPath = join(input.repo, relFile)
      const chunks = chunkStmt.all(input.channel, rel) as Array<{ file_path?: string; vector?: Uint8Array }>
      const parts: Float32Array[] = []
      for (const ch of chunks) {
        if (!ch.vector || (ch.file_path !== expectedPath && ch.file_path !== legacyPath)) continue
        const view = new Float32Array(ch.vector.buffer, ch.vector.byteOffset, Math.floor(ch.vector.byteLength / 4))
        if (view.length > 0) parts.push(view)
      }
      if (parts.length === 0) continue
      const dim = parts[0]!.length
      const avg = new Float32Array(dim)
      for (const p of parts) {
        if (p.length !== dim) continue
        for (let i = 0; i < dim; i++) avg[i]! += p[i]!
      }
      let normSq = 0
      for (let i = 0; i < dim; i++) {
        avg[i]! /= parts.length
        normSq += avg[i]! * avg[i]!
      }
      const norm = Math.sqrt(normSq)
      if (norm > 0) {
        for (let i = 0; i < dim; i++) avg[i]! /= norm
        names.push(relFile)
        vectors.push(avg)
      }
    }
    const result: Record<string, string[]> = {}
    for (let i = 0; i < names.length; i++) {
      const vi = vectors[i]!
      const scored: Array<{ name: string; score: number }> = []
      for (let j = 0; j < names.length; j++) {
        if (i === j) continue
        const vj = vectors[j]!
        let dot = 0
        for (let k = 0; k < vi.length; k++) dot += vi[k]! * vj[k]!
        scored.push({ name: names[j]!, score: dot })
      }
      scored.sort((a, b) => b.score - a.score)
      result[names[i]!] = scored.slice(0, Math.min(3, scored.length)).map(s => s.name)
    }
    return result
  } catch {
    return {}
  } finally {
    try { db?.close() } catch { /* ignore */ }
  }
}

export async function consolidationGuide(input: {
  git: Git; paths: MemoryIdentityPaths; worktree: string; store: string; seed: string; runDir: string; env: NodeJS.ProcessEnv
}): Promise<string> {
  const { git, worktree, paths, store, seed, env } = input
  // Only committed markdown blobs in the checked-out revision: no symlinks, runtime, or system prompts.
  const tree = await git(worktree, ["ls-tree", "-rz", "HEAD"])
  const files = tree.stdout.split("\0").flatMap(row => {
    const match = /^100(?:644|755) blob [0-9a-f]+\t(.+\.md)$/.exec(row)
    return match && !/^(?:system|scratch)\//.test(match[1]!) ? [match[1]!] : []
  })
  const ages = new Map<string, number>()
  let at = 0
  for (const line of (await git(worktree, ["log", "--format=@%ct", "--name-only", "--no-renames", "--", "*.md"])).stdout.split("\n")) {
    if (/^@\d+$/.test(line)) at = Number(line.slice(1))
    else if (line && !ages.has(line)) ages.set(line, at)
  }
  const recalled = new Set<string>()
  const agents = dirname(paths.root)
  const logDir = env.MSEARCH_STATE_DIR || env.ROO_STATE_DIR || join(dirname(agents), "msearch-state")
  const log = await readFile(join(logDir, "recall-log.jsonl"), "utf8").catch(() => "")
  const prefix = `${store}/repo/`
  for (const row of log.split("\n")) {
    try {
      for (const hit of JSON.parse(row).hits) if (typeof hit.rel_path === "string" && hit.rel_path.startsWith(prefix)) recalled.add(hit.rel_path.slice(prefix.length))
    } catch { /* older or partial log row */ }
  }
  const review = coldCandidates([...files].sort((a, b) => (ages.get(a) ?? 0) - (ages.get(b) ?? 0)), recalled, seed)
  const channel = env.MSEARCH_CHANNEL || env.ROO_MEMORY_CHANNEL || "rubato"
  const dbPath = env.MSEARCH_DB || join(logDir, `msearch-${channel}.sqlite`)
  const neighbors = await nearestNeighborsFromSqlite({ dbPath, worktree, repo: paths.repo, store, files, channel })
  const file = join(input.runDir, "consolidation.md")
  await writeFile(file, [
    "# Review these records (a sample, not a verdict)", ...review.map(path => `- ${path}`),
    "", "# Closest existing records (cached msearch vectors)",
    "Look up a candidate home by path. For missing or new records, search the worktree's descriptions and conclusions for the question instead.",
    ...Object.entries(neighbors).map(([path, near]) => `${path}\t${near.join("\t")}`), "",
  ].join("\n"))
  return file
}
