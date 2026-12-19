import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

import { buildIdentityPaths, createNodeGitExec, GitMemoryRepo, type MemoryIdentityPaths } from "@rubato/memory-core"
import { shareRoute } from "../../../../harness/msearch/src/authority.mjs"
import { cleanTerm, INBOX_DIR, type Observation } from "../user-memory/observations"
import { userStore, writeJsonFile } from "../user-memory/store"
import { userDreamDue } from "../user-memory/user-dream"
import { fileRefusals } from "./gate"
import { AS_DREAM, dreamDir, removeWorktree, underWriterLock, type Git } from "./runner"
import { isCapturePath, type DreamPage } from "./shared"

const exec = createNodeGitExec()
const git: Git = (cwd, argv) => exec.run(argv, { cwd, timeoutMs: 60_000 })

class DreamError extends Error {}
function check(condition: unknown, message = "Invalid shared dream request."): asserts condition {
  if (!condition) throw new DreamError(message)
}

async function checkPath(root: string, path: string) {
  let current = root
  for (const part of relative(root, path).split(sep)) {
    check(part !== "..")
    current = join(current, part)
    const stat = await lstat(current).catch(error => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    if (!stat) break
    check(!stat.isSymbolicLink() && (part !== ".git" || stat.isDirectory()))
  }
}

// Never accept an object id, revision, file selector or shell argument from a client.
// List the current tree and read the regular blobs by their host-supplied ids, in one git process.
async function context(repo: GitMemoryRepo, base: string, offset: unknown): Promise<DreamPage> {
  const tree = await git(repo.dir, ["ls-tree", "-rlz", base, "--", "decisions", "reference"])
  check(tree.code === 0 && typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0)
  const files = tree.stdout.split("\0").flatMap(row => {
    const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t(.+)$/.exec(row)
    return match && isCapturePath(match[3]) ? [{ id: match[1]!, size: Number(match[2]), path: match[3] }] : []
  })
  const records: { path: string; content: string }[] = []
  if (offset === files.length) return { base, records }
  check(offset < files.length)
  let end = offset
  let bytes = 0
  while (end < files.length && (bytes += files[end]!.size + 256) <= 1024 * 1024) end++
  check(end > offset, "A shared record exceeds the dream page limit.")
  const page = files.slice(offset, end)
  const blobs = await exec.run(["cat-file", "--batch"], {
    cwd: repo.dir, timeoutMs: 60_000, stdin: page.map(file => file.id + "\n").join(""),
  })
  check(blobs.code === 0)
  let data = Buffer.from(blobs.stdout)
  for (const file of page) {
    const header = `${file.id} blob ${file.size}\n`
    check(data.subarray(0, header.length).toString() === header && data[header.length + file.size] === 10)
    records.push({ path: file.path, content: data.subarray(header.length, header.length + file.size).toString() })
    data = data.subarray(header.length + file.size + 1)
  }
  return { base, records, ...(end < files.length ? { next: end } : {}) }
}

// Receive only the evidence fields the curator uses. The host supplies provenance;
// in particular a quote's delivery time is never proof it was said after a forget.
function observations(value: unknown, project: string, termsOnly = false): Observation[] {
  check(Array.isArray(value) && value.length <= (termsOnly ? 30 : 1000))
  return value.filter(item => !item?.term || item.typed === true).map(item => {
    check(item && typeof item === "object")
    const { term, quote, claim, situation, at } = item
    check(term === undefined || (typeof term === "string" && cleanTerm(term) === term))
    if (termsOnly) {
      check(typeof term === "string")
      return { kind: "session", project, term, typed: true, claim: `The user says "${term}"` }
    }
    check(typeof claim === "string" && claim.length > 0 && claim.length <= 4096)
    check(typeof quote === "string" && quote.length > 0 && quote.length <= 4096)
    check(situation === undefined || (typeof situation === "string" && situation.length <= 4096))
    check(at === undefined || (typeof at === "string" && Number.isFinite(Date.parse(at))))
    return {
      kind: "session", project, term, claim, quote, situation,
      ...(term ? { typed: true as const } : {}),
      ...(at && Date.parse(at) <= Date.now() ? { at: new Date(at).toISOString() } : {}),
    }
  })
}

async function receive(memoryRoot: string, entries: Observation[]): Promise<void> {
  if (!entries.length) return
  const digest = createHash("sha256").update(JSON.stringify(entries)).digest("hex")
  const file = join(userStore(memoryRoot).paths.runtime, INBOX_DIR, `shared-${digest}.json`)
  await checkPath(memoryRoot, file)
  if (!existsSync(file)) {
    const seenAt = new Date().toISOString()
    await writeJsonFile(file, entries.map(entry => ({ ...entry, seenAt })))
  }
}

// Never write into the live checkout piecemeal. Validate the whole batch in a new
// worktree, then publish one revertible merge while still holding the writer lock.
async function land(paths: MemoryIdentityPaths, repo: GitMemoryRepo, base: string, edits: unknown): Promise<string[]> {
  check(Array.isArray(edits) && edits.length <= 1000)
  if (!edits.length) return []
  const startedAt = new Date().toISOString()
  const runId = `dream-${startedAt.replace(/[:.]/g, "-")}-${randomUUID()}`
  const branch = `dream/${runId}`
  const worktree = join(paths.worktrees, runId)
  await mkdir(paths.worktrees, { recursive: true })
  await repo.worktreeAdd(worktree, branch, base)
  try {
    const changed = new Set<string>()
    for (const edit of edits) {
      check(isCapturePath(edit?.path) && typeof edit.content === "string" && edit.content.startsWith("---"))
      const { path, content } = edit
      check(!changed.has(path))
      const target = join(worktree, path)
      await checkPath(worktree, target)
      const before = existsSync(target) ? await readFile(target, "utf8") : undefined
      if (before === content) continue
      check(!fileRefusals({ path, before, after: content, status: before === undefined ? "A" : "M" }).length,
        "The memory host refused the captured record.")
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content)
      changed.add(path)
    }
    if (!changed.size) return []
    const commit = await new GitMemoryRepo({ dir: worktree, agentId: repo.agentId }).commitWrite(
      [...changed], "dream: capture shared project records", { agentId: "dream", authorName: "dream" },
    )
    const merge = await git(paths.repo, [...AS_DREAM, "merge", "--no-ff", "-m", `merge(dream): ${runId}`, branch])
    if (merge.code !== 0) {
      await git(paths.repo, ["merge", "--abort"])
      throw new DreamError("Shared dream merge failed.")
    }
    const commits = [commit.sha]
    const dir = join(dreamDir(paths), "runs", runId)
    await writeJsonFile(join(dir, "run.json"), {
      runId, startedAt, finishedAt: new Date().toISOString(), store: repo.agentId,
      status: "merged", commits, baseRevision: base, sessions: [],
    })
    await mkdir(join(dir, "out"), { recursive: true })
    await writeFile(join(dir, "out", "report.md"), `## Changed\n${[...changed].map(path => `- \`${path}\``).join("\n")}\n`)
    return commits
  } finally {
    await removeWorktree(repo, git, worktree, branch)
  }
}

// A dream may take tens of minutes. The authenticated request only starts the
// host's own guarded CLI, never a client-selected command/model or a remote tool call.
async function queueDream(memoryRoot: string, args: string[]) {
  const here = dirname(fileURLToPath(import.meta.url))
  const bundled = join(here, "..", "dream", "cli.bundled.mjs")
  const cli = existsSync(bundled) ? bundled : join(here, "..", "dream", "cli.ts")
  const child = spawn(process.execPath, [cli, "--authority", ...args], {
    env: { ...process.env, RUBATO_MEMORY_HOME: memoryRoot }, detached: true, windowsHide: true, stdio: "ignore",
  })
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject)
    child.once("spawn", resolve)
  })
  child.unref()
  return { status: "queued" }
}

/** The caller authenticated this grant and resolved its one permitted store, or user-only. */
export async function runAuthorityDream(memoryRoot: string, store: string | null, operation: unknown): Promise<unknown> {
  try {
    check(operation && typeof operation === "object")
    const request = operation as Record<string, unknown>
    if (request.op === "dream-terms") {
      const terms = observations(request.terms, "companion", true)
      await receive(memoryRoot, terms)
      return { count: terms.length }
    }
    if (request.op === "dream-user") {
      if (request.force !== true && !await userDreamDue(memoryRoot, Date.now(), 0)) return { status: "noop" }
      return await queueDream(memoryRoot, request.force === true ? ["--user"] : [])
    }
    check(store && /^[a-z0-9][a-z0-9-]*$/.test(store), "A shared project grant is required.")
    check(request.op === "dream-context" || request.op === "dream-land")
    const paths = buildIdentityPaths(memoryRoot, store)
    await checkPath(memoryRoot, join(paths.repo, ".git"))
    await checkPath(memoryRoot, paths.worktrees)
    await checkPath(memoryRoot, paths.locks)
    await checkPath(memoryRoot, join(dreamDir(paths), "runs"))
    await mkdir(paths.locks, { recursive: true })
    return await underWriterLock(paths, store, "shared dream", async () => {
      const repo = new GitMemoryRepo({ dir: paths.repo, agentId: store })
      if (!existsSync(join(paths.repo, ".git"))) await repo.init()
      await repo.adoptStrayEdits()
      const base = await repo.head()
      check(base && (request.base === base || (request.op === "dream-context" && request.base === undefined)),
        "Shared memory changed; the next dream will reread these sessions.")
      if (request.op === "dream-context") return context(repo, base, request.offset)
      const entries = observations(request.observations, store)
      const commits = await land(paths, repo, base, request.edits)
      await receive(memoryRoot, entries)
      // Usage history, archiving and restore all belong to the authority too.
      if (shareRoute(memoryRoot, memoryRoot)?.mode === "host") await queueDream(memoryRoot, ["--forget", store])
      return { commits }
    })
  } catch (error) {
    // Do not forward git stderr, local paths, model/provider output or stack traces.
    if (error instanceof DreamError) throw error
    throw new Error("Shared memory dream failed on the host.")
  }
}
