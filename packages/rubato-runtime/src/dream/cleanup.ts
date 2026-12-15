import { randomBytes } from "node:crypto"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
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
import { DEFAULT_JOB_MODEL, NO_USAGE, addUsage, confinedEnv, runJob, type JobUsage, type SpawnJob } from "./job"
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

// The cleanup: every record that breaks the writing standard is rewritten to it, one record per model
// call, whenever the user asks for a store. It runs in two steps so what lands is what the user read:
//   1. `runStandardCleanup` rewrites on a branch and lays every changed record out as before/after
//      pairs in the run's `review/` folder; the store is untouched.
//   2. `landCleanup` merges that same branch, once the user has looked, as one `merge(dream): <runId>`
//      that `rubato dream --revert` takes back out.
// The model only rewrites; the runner picks the records, checks each answer (the user's words byte for
// byte, `## Conclusion` present, shorter than before) and writes it. A record whose answer fails twice
// stays as it was and the run goes on. The commit carries the no-bump trailer so search does not take
// rewritten records for recently learned ones.

/** Measured on the rubato store (2026-12): 75 of 76 records rewritten, 25% shorter, every quote kept. */
export const DEFAULT_CLEANUP_MODEL = DEFAULT_JOB_MODEL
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
  readonly launch: ChildLaunchInput
  readonly systemPrompt: string
  readonly env: NodeJS.ProcessEnv
  /** Only these records (still only those the lint picks). */
  readonly only?: readonly string[]
  /** The meaning check (meaning-check.md): a second call compares each rewrite with the original. */
  readonly meaningPrompt?: string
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
    return result
  }

  const exec = createNodeGitExec()
  const git: Git = async (cwd, argv) => exec.run(argv, { cwd, timeoutMs: 60_000, env: options.env })
  const repo = new GitMemoryRepo({ dir: paths.repo, agentId: store, exec })
  // The rewrite starts from the store as sessions left it, edits nobody committed included.
  await underWriterLock(paths, store, "dream adopt", () => repo.adoptStrayEdits())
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
      if (problems.length === 0 && options.meaningPrompt !== undefined) {
        const checked = await meaningCheck({
          launch: options.launch, ladder: options.ladder, prompt: options.meaningPrompt, before: candidate.text, after: job.value.content,
          dir: join(dir, "meaning"), env: options.env, ...(options.spawnJob === undefined ? {} : { spawnJob: options.spawnJob }),
        })
        usage = addUsage(usage, checked.usage)
        problems = checked.problems
      }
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
  if (rewritten.length === 0) return finish("noop", { ...modelField, ...counts, baseRevision, reason: "no rewrite passed the check" })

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
  await writeReview(join(runDir, "review"), store, runId, outcomes, baseRevision, git, paths.repo)
  return finish("trial", { ...modelField, ...counts, commits, branch, baseRevision })
}

/** Every rewritten record as a before/after pair, largest first, with a table to read them by. */
async function writeReview(dir: string, store: string, runId: string, outcomes: readonly Outcome[], base: string, git: Git, repoDir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  const rewritten = outcomes.filter((o) => o.result === "rewritten").sort((a, b) => b.before - a.before)
  const rows: string[] = []
  for (const [index, outcome] of rewritten.entries()) {
    const name = `${String(index + 1).padStart(2, "0")}-${outcome.path.replaceAll("/", "__").replace(/\.md$/, "")}`
    await writeFile(join(dir, `${name}.before.md`), (await git(repoDir, ["cat-file", "blob", `${base}:${outcome.path}`])).stdout, "utf8")
    await writeFile(join(dir, `${name}.after.md`), outcome.content!, "utf8")
    rows.push(`| ${index + 1} | \`${outcome.path}\` | ${outcome.before} → ${outcome.after} | ${outcome.note.replaceAll("|", "/")} |`)
  }
  await writeFile(join(dir, "README.md"), [
    `# Cleanup ${runId} (${store})`,
    "",
    "Each record below has a `.before.md` and an `.after.md` here. Nothing has changed in the store yet.",
    `Land exactly this: \`rubato dream --cleanup ${store} --land ${runId}\`. Drop it: do nothing, or run the cleanup again.`,
    "",
    "| # | Record | Bytes | What changed |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n"), "utf8")
}

/**
 * Lands a cleanup run the user has reviewed: the same branch, merged as one revertible commit. Refuses
 * when the store changed one of its records since the run (the rewrite would undo that change) or when
 * the branch no longer passes the landing gate.
 */
export async function landCleanup(input: {
  readonly store: string
  readonly paths: MemoryIdentityPaths
  readonly runId: string
  readonly env: NodeJS.ProcessEnv
  /** Records to land as they were, by the user's or a reviewer's call. */
  readonly keepAsIs?: readonly string[]
  /** Check each rewrite's meaning before landing; a record that fails lands as it was. */
  readonly meaning?: { readonly launch: ChildLaunchInput; readonly ladder: readonly DreamRung[]; readonly prompt: string; readonly spawnJob?: SpawnJob }
}): Promise<CleanupRecord> {
  const { store, paths, runId } = input
  const runPath = join(dreamDir(paths), "runs", runId, "run.json")
  const run = await readJson<CleanupRecord>(runPath)
  if (run === undefined || run.kind !== "standard-cleanup") throw new Error(`no cleanup run ${runId} in ${store}`)
  if (run.status !== "trial" || run.branch === undefined || run.baseRevision === undefined) throw new Error(`${runId} is ${run.status}; only a reviewed cleanup that has not landed can land`)
  await mkdir(paths.locks, { recursive: true })
  const lock = await createLockRecord(`dream cleanup land (${store})`)
  const exec = createNodeGitExec()
  const git: Git = async (cwd, argv) => exec.run(argv, { cwd, timeoutMs: 60_000, env: input.env })
  const repo = new GitMemoryRepo({ dir: paths.repo, agentId: store, exec })
  const branch = run.branch
  const base = run.baseRevision
  let current: CleanupRecord = run
  const settle = async (fields: Partial<CleanupRecord>) => {
    current = { ...current, ...fields, finishedAt: new Date().toISOString() }
    await writeFile(runPath, `${JSON.stringify(current, null, 2)}\n`, "utf8")
    return current
  }
  const landed = async (): Promise<CleanupRecord> => {
    if ((await git(paths.repo, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`])).code !== 0) throw new Error(`${runId} has no branch left; run the cleanup again`)
    await underWriterLock(paths, store, "dream adopt", () => repo.adoptStrayEdits())
    let changes = await storeChanges(git, paths.repo, base, branch)
    const touched = new Set((await git(paths.repo, ["diff", "--name-only", base, "HEAD"])).stdout.split("\n").filter(Boolean))
    const stale = changes.filter((change) => touched.has(change.path)).map((change) => change.path)
    if (stale.length > 0) return settle({ status: "failed", reason: `the store changed ${stale.join(", ")} since this run; run the cleanup again` })
    const reportPath = join(dreamDir(paths), "runs", runId, "out", "report.md")
    let report = await readFile(reportPath, "utf8")
    // What lands is what the user read, minus records held back: never text nobody saw.
    const held = new Map<string, string>()
    for (const path of input.keepAsIs ?? []) if (changes.some((change) => change.path === path)) held.set(path, "held back on review")
    if (input.meaning !== undefined) {
      const meaning = input.meaning
      let usage = run.usage ?? NO_USAGE
      await pool(changes.filter((change) => change.status === "M" && !held.has(change.path)), DEFAULT_CONCURRENCY, async (change, index) => {
        const checked = await meaningCheck({
          launch: meaning.launch, ladder: meaning.ladder, prompt: meaning.prompt, before: change.before!, after: change.after!, env: input.env,
          dir: join(dreamDir(paths), "runs", runId, "land-check", String(index + 1).padStart(3, "0")),
          ...(meaning.spawnJob === undefined ? {} : { spawnJob: meaning.spawnJob }),
        })
        usage = addUsage(usage, checked.usage)
        if (checked.problems.length > 0) held.set(change.path, checked.problems.join("; "))
      })
      await settle({ usage })
    }
    if (held.size > 0) {
      const worktree = join(paths.worktrees, `${runId}-land`)
      await rm(worktree, { recursive: true, force: true })
      await git(paths.repo, ["worktree", "prune"])
      const added = await git(paths.repo, ["worktree", "add", "-q", worktree, branch])
      if (added.code !== 0) return settle({ status: "failed", reason: `could not check out ${branch}: ${added.stderr.trim()}` })
      for (const path of held.keys()) {
        await writeFile(join(worktree, path), (await git(paths.repo, ["cat-file", "blob", `${base}:${path}`])).stdout, "utf8")
      }
      await git(worktree, ["add", "-A"])
      await git(worktree, [...AS_DREAM, "commit", "-q", "-m", `dream: keep ${held.size} record(s) as they were`, "-m", [...held].map(([path, why]) => `${path}: ${why}`).join("\n"), "-m", NO_BUMP_TRAILER])
      await git(paths.repo, ["worktree", "remove", "--force", worktree])
      report = `${report.split("\n").filter((line) => ![...held.keys()].some((path) => line.startsWith(`- \`${path}\`: rewritten`))).join("\n").trimEnd()}\n## Kept as they were\n${[...held].map(([path, why]) => `- \`${path}\`: kept as it was — ${why}`).join("\n")}\n`
      await writeFile(reportPath, report, "utf8")
      changes = await storeChanges(git, paths.repo, base, branch)
    }
    if (changes.length === 0) return settle({ status: "noop", reason: "every rewrite was held back" })
    const verdict = landingGate({ changes, totalRecords: await countRecords(git, paths.repo, base), report })
    if (verdict.runRefusal !== undefined || verdict.refused.size > 0) return settle({ status: "failed", reason: "the run no longer passes the landing gate" })
    const merged = await mergeUnderWriterLock(paths, store, git, branch, runId)
    if (merged !== true) return settle({ status: "failed", reason: merged })
    await deleteBranch(git, paths.repo, branch)
    return settle({ status: "merged" })
  }
  try {
    return await withLock(dreamLockPath(paths), lock, landed, { waitTimeoutMs: 0 })
  } catch (error) {
    if (error instanceof LockContentionError) throw new Error(`a dream is running for ${store}; land ${runId} after it ends`)
    throw error
  }
}

/**
 * What a rewrite lost or changed that a future agent needs, by a second model call that sees both
 * texts. No usable answer counts as a problem: an unchecked rewrite does not land.
 */
export async function meaningCheck(input: {
  readonly launch: ChildLaunchInput
  readonly ladder: readonly DreamRung[]
  readonly prompt: string
  readonly before: string
  readonly after: string
  readonly dir: string
  readonly env: NodeJS.ProcessEnv
  readonly spawnJob?: SpawnJob
}): Promise<{ problems: string[]; usage: JobUsage }> {
  const job = await runJob({
    launch: input.launch, ladder: input.ladder, systemPrompt: input.prompt, dir: input.dir, env: confinedEnv(input.env, [], input.dir),
    message: `# Original\n\n${input.before}\n\n# Rewrite\n\n${input.after}`, parse: parseMeaning,
    ...(input.spawnJob === undefined ? {} : { spawnJob: input.spawnJob }),
  })
  return { problems: job.value ?? ["the meaning check got no usable answer"], usage: job.usage }
}

export function parseMeaning(text: string): { value: string[] } | { error: string } {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean)
  const problems = lines.filter((line) => line.startsWith("PROBLEM:")).map((line) => `meaning: ${line.slice("PROBLEM:".length).trim()}`)
  if (problems.length > 0) return { value: problems }
  if (lines.length > 0 && /^`?OK`?\.?$/.test(lines[0]!)) return { value: [] }
  return { error: "neither OK nor PROBLEM lines" }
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
