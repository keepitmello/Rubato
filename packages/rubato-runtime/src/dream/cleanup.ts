import { randomBytes } from "node:crypto"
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

import { ARCHIVE_DIR, countRecords, fileRefusals, landingGate, protectedSpans, sizeCap, storeChanges } from "./gate"
import { NO_USAGE, addUsage, confinedEnv, runJob, type JobUsage, type SpawnJob } from "./job"
import { readMigrations, migrationsPath } from "./migrate-language"
import {
  AS_DREAM,
  NO_BUMP_TRAILER,
  commitsAhead,
  deleteBranch,
  dreamDir,
  dreamLockPath,
  mergeUnderWriterLock,
  removeWorktree,
  underWriterLock,
  type ChildLaunch,
  type DreamAttempt,
  type DreamRung,
  type DreamRunRecord,
  type DreamStatus,
  type Git,
} from "./runner"

// The one-time cleanup: every record that breaks the writing standard is rewritten to it, one record
// per model call. The model only rewrites; the runner picks the records, checks each answer (the
// user's words byte for byte, `## Conclusion` present, shorter than before) and writes it. A record
// whose answer fails twice stays as it was and the run goes on. Everything lands as one
// `merge(dream): <runId>` so `rubato dream --revert` takes it back out, and its commit carries the
// no-bump trailer so search does not take rewritten records for recently learned ones.

export const CLEANUP_ID = "standard-cleanup-1"
const LEGACY_DIR = "system/"
const DEFAULT_CONCURRENCY = 4

// Past answers kept beside the current one: dated headings and the phrases that narrate a change.
const HISTORY_TALK = /(^#{2,4} .*\b20\d\d-\d\d-\d\d)|\b(no longer|used to|previously|formerly|outdated|superseded|was changed|later changed|at first|originally)\b|\((?:updated|changed|was|later|since) [^)]*\)/im

/** Why a record needs the cleanup; empty when it already meets the mechanical part of the standard. */
export function cleanupReasons(path: string, text: string): string[] {
  const reasons: string[] = []
  const size = Buffer.byteLength(text)
  if (size > sizeCap(path)) reasons.push(`${size} bytes, over the ${sizeCap(path)}-byte cap`)
  if (/^(?:decisions|reference)\//.test(path) && !/^##\s+Conclusion\s*$/m.test(text)) reasons.push("no `## Conclusion`")
  if (HISTORY_TALK.test(text)) reasons.push("past answers beside the current one")
  return reasons
}

/** What is wrong with a rewrite; empty means it may land. */
export function rewriteProblems(path: string, before: string, after: string): string[] {
  const problems = fileRefusals({ path, status: "M", before, after }).filter((problem) => !problem.includes("byte cap"))
  if (Buffer.byteLength(after) >= Buffer.byteLength(before)) problems.push(`not shorter than the original (${Buffer.byteLength(after)} vs ${Buffer.byteLength(before)} bytes)`)
  if (/^(?:decisions|reference)\//.test(path) && !/^##\s+Conclusion\s*$/m.test(after) && !problems.includes("no `## Conclusion` section")) problems.push("no `## Conclusion` section")
  if (!/^---\r?\n[\s\S]*?^description:\s*\S/m.test(after)) problems.push("no `description:` in the frontmatter")
  return problems
}

export type CleanupAnswer = { readonly keep: true; readonly reason: string } | { readonly keep: false; readonly reason: string; readonly content: string }

export function parseCleanupAnswer(text: string): { value: CleanupAnswer } | { error: string } {
  const trimmed = text.replace(/^\s+/, "")
  const keep = /^KEEP:\s*(.*)/.exec(trimmed)
  if (keep !== null) return { value: { keep: true, reason: keep[1]!.trim() } }
  const reason = /^REASON:\s*(.*)\r?\n/.exec(trimmed)
  // A bare file with no reason line is still a rewrite.
  if (reason === null && !trimmed.startsWith("---")) return { error: "starts with neither KEEP:, REASON: nor the file's frontmatter" }
  let content = (reason === null ? trimmed : trimmed.slice(reason[0].length)).replace(/^\s*\n/, "")
  const fenced = /^```[a-z]*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(content)
  if (fenced !== null) content = fenced[1]!
  if (!content.startsWith("---")) return { error: "the rewritten file does not start with its frontmatter" }
  return { value: { keep: false, reason: reason?.[1]!.trim() || "rewritten to the writing standard", content: `${content.trimEnd()}\n` } }
}

export interface CleanupOptions {
  readonly store: string
  readonly paths: MemoryIdentityPaths
  readonly ladder: readonly DreamRung[]
  readonly launch: ChildLaunch
  readonly systemPrompt: string
  readonly env: NodeJS.ProcessEnv
  /** Leave the result on its branch: nothing merges, no marker. */
  readonly trial?: boolean
  /** Run even when the cleanup already landed. */
  readonly force?: boolean
  /** Only these records (still only those the lint picks). */
  readonly only?: readonly string[]
  readonly concurrency?: number
  readonly now?: () => number
  readonly spawnJob?: SpawnJob
}

export interface CleanupRecord extends DreamRunRecord {
  readonly usage?: JobUsage
  readonly rewritten?: number
  readonly kept?: number
  readonly leftAsIs?: number
}

export async function cleanupDone(paths: MemoryIdentityPaths): Promise<boolean> {
  return (await readMigrations(paths)).done?.[CLEANUP_ID] !== undefined
}

export async function runStandardCleanup(options: CleanupOptions): Promise<CleanupRecord> {
  const now = options.now ?? Date.now
  await mkdir(options.paths.locks, { recursive: true })
  const lock = await createLockRecord(`dream standard cleanup (${options.store})`)
  try {
    return await withLock(dreamLockPath(options.paths), lock, () => cleanupLocked(options, now), { waitTimeoutMs: 0 })
  } catch (error) {
    if (!(error instanceof LockContentionError)) throw error
    const at = new Date(now()).toISOString()
    return { runId: "", kind: "standard-cleanup", store: options.store, startedAt: at, finishedAt: at, status: "busy", reason: "another dream is running for this store", sessions: [], commits: [] }
  }
}

interface Outcome {
  readonly path: string
  readonly reasons: readonly string[]
  readonly result: "rewritten" | "kept" | "left"
  readonly note: string
  readonly before: number
  readonly after?: number
  readonly content?: string
  readonly attempts: readonly DreamAttempt[]
  readonly model?: string
}

async function cleanupLocked(options: CleanupOptions, now: () => number): Promise<CleanupRecord> {
  const { paths, store } = options
  const startedAt = new Date(now()).toISOString()
  if (!options.trial && !options.force && await cleanupDone(paths)) {
    return { runId: "", kind: "standard-cleanup", store, startedAt, finishedAt: startedAt, status: "noop", reason: "the cleanup already ran", sessions: [], commits: [] }
  }
  const runId = `cleanup-${startedAt.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`
  const runDir = join(dreamDir(paths), "runs", runId)
  const outDir = join(runDir, "out")
  await mkdir(outDir, { recursive: true })
  let usage = NO_USAGE

  const finish = async (status: DreamStatus, extra: Partial<CleanupRecord> = {}): Promise<CleanupRecord> => {
    const result: CleanupRecord = {
      runId, kind: "standard-cleanup", store, startedAt, finishedAt: new Date(now()).toISOString(), status, sessions: [], commits: [], usage, ...extra,
    }
    await writeFile(join(runDir, "run.json"), `${JSON.stringify(result, null, 2)}\n`, "utf8")
    if (!options.trial && (status === "merged" || status === "noop")) {
      const state = await readMigrations(paths)
      await writeFile(migrationsPath(paths), `${JSON.stringify({ ...state, done: { ...state.done, [CLEANUP_ID]: { status, runId, at: result.finishedAt } } }, null, 2)}\n`, "utf8")
    }
    return result
  }

  const exec = createNodeGitExec()
  const git: Git = async (cwd, argv) => exec.run(argv, { cwd, timeoutMs: 60_000, env: options.env })
  const repo = new GitMemoryRepo({ dir: paths.repo, agentId: store, exec })
  if (!options.trial) await underWriterLock(paths, store, "dream adopt", () => repo.adoptStrayEdits())
  const head = await git(paths.repo, ["rev-parse", "--verify", "HEAD^{commit}"])
  if (head.code !== 0) return finish("noop", { reason: "the store has no records yet" })
  const baseRevision = head.stdout.trim()

  const listed = await git(paths.repo, ["ls-tree", "-r", "-z", "--name-only", baseRevision])
  const candidates: { path: string; text: string; reasons: string[] }[] = []
  for (const path of listed.stdout.split("\0").filter(Boolean)) {
    if (!path.endsWith(".md") || path.startsWith(LEGACY_DIR) || path.startsWith(ARCHIVE_DIR) || path.startsWith("scratch/")) continue
    if (options.only !== undefined && !options.only.includes(path)) continue
    const blob = await git(paths.repo, ["cat-file", "blob", `${baseRevision}:${path}`])
    if (blob.code !== 0) continue
    const reasons = cleanupReasons(path, blob.stdout)
    if (reasons.length > 0) candidates.push({ path, text: blob.stdout, reasons })
  }
  if (candidates.length === 0) return finish("noop", { reason: "every record already meets the standard" })
  if (options.ladder.length === 0) return finish("failed", { reason: "no model configured" })

  const jobsDir = join(runDir, "jobs")
  const rewrite = async (candidate: { path: string; text: string; reasons: string[] }, index: number): Promise<Outcome> => {
    const before = Buffer.byteLength(candidate.text)
    const base = [
      `Path: ${candidate.path}`,
      `Size: ${before} bytes; the cap for this folder is ${sizeCap(candidate.path)} bytes.`,
      before > sizeCap(candidate.path) ? `Target: at most ${sizeCap(candidate.path)} bytes.` : `Target: shorter than ${before} bytes, or KEEP.`,
      `Flagged for: ${candidate.reasons.join("; ")}.`,
      ...protectedList(candidate.text),
      "",
      "The record:",
      "",
      candidate.text,
    ].join("\n")
    const attempts: DreamAttempt[] = []
    let problems: string[] = []
    for (const round of [1, 2]) {
      const message = round === 1 ? base : `${base}\n\nYour previous rewrite of this record was thrown away because:\n${problems.map((problem) => `- ${problem}`).join("\n")}\nRewrite it again from the record above, or answer KEEP.`
      const dir = join(jobsDir, `${String(index + 1).padStart(3, "0")}-${round}`)
      const job = await runJob({
        launch: options.launch, ladder: options.ladder, systemPrompt: options.systemPrompt, message, dir,
        env: confinedEnv(options.env, [], dir), parse: parseCleanupAnswer, ...(options.spawnJob === undefined ? {} : { spawnJob: options.spawnJob }),
      })
      usage = addUsage(usage, job.usage)
      attempts.push(...job.attempts)
      if (job.value === undefined) return { path: candidate.path, reasons: candidate.reasons, result: "left", note: "no usable answer from any model", before, attempts }
      if (job.value.keep) return { path: candidate.path, reasons: candidate.reasons, result: "kept", note: job.value.reason, before, attempts, ...(job.model === undefined ? {} : { model: job.model }) }
      problems = rewriteProblems(candidate.path, candidate.text, job.value.content)
      if (problems.length === 0) {
        return {
          path: candidate.path, reasons: candidate.reasons, result: "rewritten", note: job.value.reason, before,
          after: Buffer.byteLength(job.value.content), content: job.value.content, attempts, ...(job.model === undefined ? {} : { model: job.model }),
        }
      }
      await writeFile(join(dir, "problems.txt"), `${problems.join("\n")}\n`, "utf8")
    }
    return { path: candidate.path, reasons: candidate.reasons, result: "left", note: `its rewrite failed the check twice: ${problems.join("; ")}`, before, attempts }
  }
  const outcomes = await pool(candidates, options.concurrency ?? DEFAULT_CONCURRENCY, rewrite)
  await writeFile(join(runDir, "outcomes.json"), `${JSON.stringify(outcomes.map(({ content: _content, ...rest }) => rest), null, 2)}\n`, "utf8")
  const rewritten = outcomes.filter((outcome) => outcome.result === "rewritten")
  const counts = { rewritten: rewritten.length, kept: outcomes.filter((o) => o.result === "kept").length, leftAsIs: outcomes.filter((o) => o.result === "left").length }
  const models = [...new Set(outcomes.flatMap((outcome) => outcome.model === undefined ? [] : [outcome.model]))]
  const modelField = models.length === 0 ? {} : { model: models.join(", ") }
  const report = cleanupReport(outcomes)
  await writeFile(join(outDir, "report.md"), report, "utf8")
  if (rewritten.length === 0) return finish(options.trial ? "trial" : "noop", { ...modelField, ...counts, baseRevision, reason: "no rewrite passed the check" })

  const branch = `dream/${runId}`
  const worktree = join(paths.worktrees, runId)
  await mkdir(paths.worktrees, { recursive: true })
  await removeWorktree(repo, git, worktree, branch)
  await repo.worktreeAdd(worktree, branch, baseRevision)
  for (const outcome of rewritten) {
    await mkdir(dirname(join(worktree, outcome.path)), { recursive: true })
    await writeFile(join(worktree, outcome.path), outcome.content!, "utf8")
  }
  await git(worktree, ["add", "-A"])
  await git(worktree, [...AS_DREAM, "commit", "-q", "-m", `dream: rewrite ${rewritten.length} record(s) to the writing standard`, "-m", rewritten.map((o) => `${o.path}: ${o.note}`).join("\n"), "-m", NO_BUMP_TRAILER])
  // The whole branch once more through the landing gate, as every dream lands.
  const verdict = landingGate({ changes: await storeChanges(git, worktree, baseRevision, "HEAD"), totalRecords: await countRecords(git, worktree, baseRevision), report })
  if (verdict.runRefusal !== undefined || verdict.refused.size > 0) {
    await writeFile(join(runDir, "gate.json"), `${JSON.stringify({ refused: Object.fromEntries(verdict.refused), runRefusal: verdict.runRefusal }, null, 2)}\n`, "utf8")
    await removeWorktree(repo, git, worktree, branch)
    return finish("failed", { ...modelField, ...counts, baseRevision, reason: "the combined result failed the landing gate; see gate.json" })
  }
  await repo.worktreeRemove(worktree, true).catch(() => undefined)
  await rm(worktree, { recursive: true, force: true })
  const commits = await commitsAhead(git, paths.repo, branch, baseRevision)
  if (options.trial) return finish("trial", { ...modelField, ...counts, commits, branch, baseRevision })
  const merged = await mergeUnderWriterLock(paths, store, git, branch, runId)
  await deleteBranch(git, paths.repo, branch)
  if (merged !== true) return finish("failed", { ...modelField, ...counts, commits, baseRevision, reason: merged })
  return finish("merged", { ...modelField, ...counts, commits, baseRevision })
}

/** The spans a rewrite must carry unchanged, listed so the model does not have to find them. */
function protectedList(text: string): string[] {
  const spans = protectedSpans(text)
  return spans.length === 0 ? [] : ["", "These must appear in your answer exactly as written (the user's words; move them, never change them):", ...spans.map((span) => `- ${span}`)]
}

async function pool<T, R>(items: readonly T[], size: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index]!, index)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker))
  return results
}

/** The report the memory page shows; written by the runner, so it says only what was checked. */
export function cleanupReport(outcomes: readonly Outcome[]): string {
  const rewritten = outcomes.filter((o) => o.result === "rewritten")
  const left = outcomes.filter((o) => o.result === "left")
  const before = rewritten.reduce((sum, o) => sum + o.before, 0)
  const after = rewritten.reduce((sum, o) => sum + (o.after ?? 0), 0)
  return [
    "## Summary",
    `Rewrote ${rewritten.length} record(s) to the writing standard, once: ${before} → ${after} bytes. Meaning, rationale and the user's own words are unchanged; the runner checked each file before landing.`,
    ...(rewritten.length === 0 ? [] : ["## Changed", ...rewritten.map((o) => `- \`${o.path}\`: rewritten — ${o.note} (${o.before} → ${o.after} bytes)`)]),
    ...(left.length === 0 ? [] : ["## Left out", ...left.map((o) => `- \`${o.path}\`: left as it was — ${o.note}`)]),
    "",
  ].join("\n")
}
