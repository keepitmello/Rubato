import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import {
  GitMemoryRepo,
  LockContentionError,
  createLockRecord,
  createNodeGitExec,
  withLock,
  type MemoryIdentityPaths,
} from "@rubato/memory-core"

import { lexicalNeighbors } from "./capture"
import { ARCHIVE_DIR, countRecords, isReadOnly, landingGate, retireCap, storeChanges } from "./gate"
import { NO_USAGE, addUsage, confinedEnv, runJob, type JobUsage, type SpawnJob } from "./job"
import {
  AS_DREAM,
  NO_BUMP_TRAILER,
  commitsAhead,
  deleteBranch,
  dreamDir,
  dreamLockPath,
  mergeUnderWriterLock,
  readJson,
  removeWorktree,
  underWriterLock,
  type ChildLaunchInput,
  type DreamAttempt,
  type DreamRung,
  type DreamRunRecord,
  type DreamStatus,
  type Git,
} from "./runner"
import { COLD_DAYS, coldRecords, recordAges, usageSince, type Use } from "./signals"

// Tidy: one model call looks at a few records with their evidence cards and says keep, archive or
// delete for each. Fed the cold list it is forgetting: a record that gained nothing and was neither
// found nor opened for 60 days is retired unless the model can name the decision it changes. The
// runner moves archived records to `archive/` (search skips it; the user can restore), deletes, and
// stops retiring at the per-run cap so the rest wait for the next run. A kept record is not asked
// again for 60 days.

const DAY_MS = 24 * 60 * 60_000
const GROUP = 3

export type Verdict = { readonly path: string; readonly verdict: "keep" | "archive" | "delete"; readonly reason: string }

export function parseVerdicts(text: string, paths: readonly string[]): { value: Verdict[] } | { error: string } {
  const verdicts: Verdict[] = []
  for (const line of text.split("\n")) {
    const match = /^\s*[-*]?\s*`?([^\s`:]+\.md)`?:\s*(KEEP|ARCHIVE|DELETE)\b\s*[—–-]*\s*(.*)$/.exec(line)
    if (match === null || !paths.includes(match[1]!)) continue
    if (verdicts.some((verdict) => verdict.path === match[1])) continue
    verdicts.push({ path: match[1]!, verdict: match[2]!.toLowerCase() as Verdict["verdict"], reason: match[3]!.trim() })
  }
  const missing = paths.filter((path) => !verdicts.some((verdict) => verdict.path === path))
  return missing.length > 0 ? { error: `no verdict for ${missing.join(", ")}` } : { value: verdicts }
}

export interface TidyState {
  /** When tidy last kept each record. */
  readonly kept?: Readonly<Record<string, string>>
}

export function tidyStatePath(paths: MemoryIdentityPaths): string {
  return join(dreamDir(paths), "tidy.json")
}

export interface TidyOptions {
  readonly store: string
  readonly paths: MemoryIdentityPaths
  readonly ladder: readonly DreamRung[]
  readonly launch: ChildLaunchInput
  readonly systemPrompt: string
  readonly env: NodeJS.ProcessEnv
  readonly trial?: boolean
  /** Ignore usage logged at or after this time (a polluted stretch of the logs). */
  readonly usageUntilMs?: number
  readonly days?: number
  /** Every retirement goes to the archive, a DELETE verdict included: the daily run never removes a record outright. */
  readonly archiveOnly?: boolean
  readonly now?: () => number
  readonly spawnJob?: SpawnJob
}

export interface TidyRecord extends DreamRunRecord {
  readonly usage?: JobUsage
  readonly verdicts?: readonly Verdict[]
}

export async function runForgetting(options: TidyOptions): Promise<TidyRecord> {
  const now = options.now ?? Date.now
  await mkdir(options.paths.locks, { recursive: true })
  const lock = await createLockRecord(`dream tidy (${options.store})`)
  try {
    return await withLock(dreamLockPath(options.paths), lock, () => tidyLocked(options, now), { waitTimeoutMs: 0 })
  } catch (error) {
    if (!(error instanceof LockContentionError)) throw error
    const at = new Date(now()).toISOString()
    return { runId: "", kind: "tidy", store: options.store, startedAt: at, finishedAt: at, status: "busy", reason: "another dream is running for this store", sessions: [], commits: [] }
  }
}

function card(worktree: string, path: string, now: number, ages: ReadonlyMap<string, number>, use: ReadonlyMap<string, Use>, days: number): string {
  const text = readFileSync(join(worktree, path), "utf8")
  const age = ages.get(path)
  const used = use.get(path)
  const near = lexicalNeighbors(worktree, `${path} ${/^description:(.*)$/m.exec(text)?.[1] ?? ""}`, 4).filter((other) => other !== path).slice(0, 3)
  return [
    `## ${path}`,
    "",
    "Evidence card:",
    `- Content last changed ${age === undefined ? "at an unknown time" : `${Math.floor((now - age) / DAY_MS)} days ago`}.`,
    `- In the last ${days} days: returned by search on ${used?.hitDays ?? 0} day(s), opened ${used?.opens ?? 0} time(s).`,
    ...(near.length === 0 ? ["- Nearest records: none."] : ["- Nearest records:", ...near.map((other) => `  - ${other}: ${/^description:\s*(.*)$/m.exec(readFileSync(join(worktree, other), "utf8"))?.[1] ?? ""}`)]),
    "",
    "Record:",
    "",
    text,
  ].join("\n")
}

async function tidyLocked(options: TidyOptions, now: () => number): Promise<TidyRecord> {
  const { paths, store } = options
  const startedAt = new Date(now()).toISOString()
  const days = options.days ?? COLD_DAYS
  const runId = `tidy-${startedAt.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`
  const runDir = join(dreamDir(paths), "runs", runId)
  const outDir = join(runDir, "out")
  await mkdir(outDir, { recursive: true })
  let usage = NO_USAGE
  const finish = async (status: DreamStatus, extra: Partial<TidyRecord> = {}): Promise<TidyRecord> => {
    const result: TidyRecord = { runId, kind: "tidy", store, startedAt, finishedAt: new Date(now()).toISOString(), status, sessions: [], commits: [], usage, ...extra }
    await writeFile(join(runDir, "run.json"), `${JSON.stringify(result, null, 2)}\n`, "utf8")
    return result
  }
  const exec = createNodeGitExec()
  const git: Git = async (cwd, argv) => exec.run(argv, { cwd, timeoutMs: 60_000, env: options.env })
  const repo = new GitMemoryRepo({ dir: paths.repo, agentId: store, exec })
  if (!options.trial) await underWriterLock(paths, store, "dream adopt", () => repo.adoptStrayEdits())
  const head = await git(paths.repo, ["rev-parse", "--verify", "HEAD^{commit}"])
  if (head.code !== 0) return finish("noop", { reason: "the store has no records yet" })
  const baseRevision = head.stdout.trim()
  const records = (await git(paths.repo, ["ls-tree", "-r", "--name-only", baseRevision])).stdout.split("\n").filter((path) => path.endsWith(".md"))
  const ages = await recordAges(git, paths.repo, baseRevision)
  const use = usageSince({ agentsRoot: dirname(paths.root), store, sinceMs: now() - days * DAY_MS, ...(options.usageUntilMs === undefined ? {} : { untilMs: options.usageUntilMs }), env: options.env })
  const state = (await readJson<TidyState>(tidyStatePath(paths))) ?? {}
  const keptAt = new Map(Object.entries(state.kept ?? {}).map(([path, at]) => [path, Date.parse(at)]))
  // A pinned record is never offered: the user said it stays.
  const offered: string[] = []
  for (const path of coldRecords({ records, ages, use, now: now(), days, keptAt })) {
    if (!isReadOnly((await git(paths.repo, ["cat-file", "blob", `${baseRevision}:${path}`])).stdout)) offered.push(path)
  }
  if (offered.length === 0) return finish(options.trial ? "trial" : "noop", { reason: "no record has gone unused that long", baseRevision })
  if (options.ladder.length === 0) return finish("failed", { reason: "no model configured" })

  const branch = `dream/${runId}`
  const worktree = join(paths.worktrees, runId)
  await mkdir(paths.worktrees, { recursive: true })
  await removeWorktree(repo, git, worktree, branch)
  await repo.worktreeAdd(worktree, branch, baseRevision)
  const verdicts: Verdict[] = []
  const attempts: DreamAttempt[] = []
  for (let start = 0; start < offered.length; start += GROUP) {
    const group = offered.slice(start, start + GROUP)
    const dir = join(runDir, "jobs", `tidy-${String(start / GROUP + 1).padStart(3, "0")}`)
    const job = await runJob({
      launch: options.launch, ladder: options.ladder, systemPrompt: options.systemPrompt, dir, env: confinedEnv(options.env, [], dir),
      message: group.map((path) => card(worktree, path, now(), ages, use, days)).join("\n\n---\n\n"),
      parse: (text) => parseVerdicts(text, group), ...(options.spawnJob === undefined ? {} : { spawnJob: options.spawnJob }),
    })
    usage = addUsage(usage, job.usage)
    attempts.push(...job.attempts)
    if (job.value !== undefined) {
      verdicts.push(...job.value.map((verdict) => options.archiveOnly && verdict.verdict === "delete" ? { ...verdict, verdict: "archive" as const } : verdict))
    }
  }
  // Oldest first, up to the cap; the rest are retired by a later run.
  const cap = retireCap(await countRecords(git, worktree, baseRevision))
  const retiring = verdicts.filter((verdict) => verdict.verdict !== "keep").slice(0, cap)
  for (const verdict of retiring) {
    if (verdict.verdict === "archive") {
      await mkdir(dirname(join(worktree, ARCHIVE_DIR, verdict.path)), { recursive: true })
      await git(worktree, ["mv", verdict.path, `${ARCHIVE_DIR}${verdict.path}`])
    } else {
      await git(worktree, ["rm", "-q", verdict.path])
    }
  }
  const report = [
    "## Summary",
    `Looked at ${offered.length} record(s) unused for ${days} days: kept ${verdicts.filter((v) => v.verdict === "keep").length}, archived ${retiring.filter((v) => v.verdict === "archive").length}, deleted ${retiring.filter((v) => v.verdict === "delete").length}. Archived records leave search and can be restored.`,
    ...(retiring.length === 0 ? [] : ["## Changed", ...retiring.map((v) => `- \`${v.path}\`: ${v.verdict === "archive" ? "archived" : "deleted"} — ${v.reason}`)]),
    "",
  ].join("\n")
  await writeFile(join(outDir, "report.md"), report, "utf8")
  await writeFile(join(runDir, "verdicts.json"), `${JSON.stringify(verdicts, null, 2)}\n`, "utf8")
  const models = [...new Set(attempts.filter((a) => a.ok).map((a) => a.model))]
  const common = { verdicts, attempts, baseRevision, ...(models.length === 0 ? {} : { model: models.join(", ") }) }
  const keepStamp = async () => {
    if (options.trial) return
    const kept = { ...state.kept }
    for (const verdict of verdicts) if (verdict.verdict === "keep") kept[verdict.path] = new Date(now()).toISOString()
    await writeFile(tidyStatePath(paths), `${JSON.stringify({ ...state, kept }, null, 2)}\n`, "utf8")
  }
  if (retiring.length === 0) {
    await removeWorktree(repo, git, worktree, branch)
    await keepStamp()
    return finish(options.trial ? "trial" : "noop", common)
  }
  await git(worktree, [...AS_DREAM, "commit", "-q", "-m", `dream: retire ${retiring.length} record(s) unused for ${days} days`, "-m", retiring.map((v) => `${v.path}: ${v.verdict} — ${v.reason}`).join("\n"), "-m", NO_BUMP_TRAILER])
  const verdict = landingGate({ changes: await storeChanges(git, worktree, baseRevision, "HEAD"), totalRecords: await countRecords(git, worktree, baseRevision), report })
  if (verdict.runRefusal !== undefined || verdict.refused.size > 0) {
    await writeFile(join(runDir, "gate.json"), `${JSON.stringify({ refused: Object.fromEntries(verdict.refused), runRefusal: verdict.runRefusal }, null, 2)}\n`, "utf8")
    await removeWorktree(repo, git, worktree, branch)
    return finish("failed", { ...common, reason: "the result failed the landing gate; see gate.json" })
  }
  await repo.worktreeRemove(worktree, true).catch(() => undefined)
  await rm(worktree, { recursive: true, force: true })
  const commits = await commitsAhead(git, paths.repo, branch, baseRevision)
  if (options.trial) return finish("trial", { ...common, commits, branch })
  const merged = await mergeUnderWriterLock(paths, store, git, branch, runId)
  await deleteBranch(git, paths.repo, branch)
  if (merged !== true) return finish("failed", { ...common, commits, reason: merged })
  await keepStamp()
  return finish("merged", { ...common, commits })
}
