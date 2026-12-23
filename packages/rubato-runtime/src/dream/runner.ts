import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createWriteStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import {
  GitMemoryRepo,
  LockContentionError,
  createLockRecord,
  createNodeGitExec,
  memoryWriterLockPath,
  withLock,
  type MemoryIdentityPaths,
} from "@rubato/memory-core"
import { isAgyModelId, launchProductModel, runAgyAcpTurn } from "@rubato/model-core"

import { OBSERVATIONS_FILE, OBSERVATIONS_OUT, normalizeObservations } from "../user-memory/observations"
import { condenseSession, type CondensedSession } from "./transcript"
import { captureReport, runCapture } from "./capture"
import { captureShared, SharedDreamUnavailable, type SharedProject } from "./shared"
import type { JobUsage, SpawnJob } from "./job"
import { consolidationGuide } from "./consolidation"
import { ARCHIVE_DIR, companionsOfRefused, countRecords, landingGate, refusedSection, storeChanges, type GateVerdict } from "./gate"
import type { SessionFile } from "./stores"

// One dream = one store. The child edits a worktree branch so the working agent can keep writing to
// the store meanwhile, and the branch lands with one merge under the writer lock the memory tool
// takes. Nobody approves it: the user reads and edits memory afterwards. Memory that is wrong costs
// more than memory that is missing, so a failed child never lands, even when it committed something.
// A dream that cannot land leaves its sessions unread, so the next one reads them again.

export const DEFAULT_TRANSCRIPT_BUDGET_CHARS = 250_000
// A 12-session backlog on DeepSeek ran past 20 minutes mid-edit; a killed rung publishes nothing.
const CHILD_TIMEOUT_MS = 45 * 60_000
const FIRST_DREAM_LOOKBACK_MS = 7 * 24 * 60 * 60_000
const CURSOR_RETENTION_MS = 30 * 24 * 60 * 60_000
// Commits the runner itself makes (merge, leftovers) are signed as the dream, whatever the store's config says.
export const AS_DREAM = ["-c", "user.name=dream", "-c", "user.email=dream@rubato.local"] as const
/** Trailer on maintenance commits that rewrite without new content: search takes a record's age from git and skips these. */
export const NO_BUMP_TRAILER = "Rubato-No-Bump-Age: true"

export interface DreamRung {
  readonly model: string
  readonly thinking?: string
}

export interface ChildLaunch {
  readonly command: string
  readonly prefixArgs: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

export type ChildLaunchInput = ChildLaunch | (() => Promise<ChildLaunch>)

export async function resolveChildLaunch(launch: ChildLaunchInput): Promise<ChildLaunch> {
  return typeof launch === "function" ? launch() : launch
}

/** Copies PROMPTING_STANDARD into the run scratch directory so AGY children can read it without repo write access. */
export async function stagePromptingStandard(env: NodeJS.ProcessEnv, runDir: string): Promise<string | undefined> {
  const src = env.PROMPTING_STANDARD?.trim()
  if (!src) return undefined
  try {
    if (!existsSync(src) || !statSync(src).isFile()) return undefined
    const dest = join(runDir, "prompting-standard.md")
    await copyFile(src, dest)
    return dest
  } catch {
    return undefined
  }
}

export interface ChildResult {
  readonly code: number | null
}

export type SpawnChild = (input: {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly logPath: string
  readonly timeoutMs: number
}) => Promise<ChildResult>

export type DreamStatus = "merged" | "noop" | "failed" | "busy" | "trial" | "queued"

export interface DreamRunRecord {
  readonly runId: string
  /** Set on one-time runs that are not a regular dream (the language migration, the standard cleanup). */
  readonly kind?: "language-migration" | "standard-cleanup" | "tidy"
  readonly store: string
  readonly startedAt: string
  readonly finishedAt: string
  readonly status: DreamStatus
  readonly reason?: string
  readonly model?: string
  /** Every model tried, in ladder order: the ones that failed say why, so a fallback is not a mystery. */
  readonly attempts?: readonly DreamAttempt[]
  readonly sessions: readonly { readonly id: string; readonly name?: string; readonly cwd: string; readonly messages: number }[]
  readonly commits: readonly string[]
  /** Branch holding a trial's result. */
  readonly branch?: string
  /** Store revision the dream started from. */
  readonly baseRevision?: string
  /** Tokens the run's model jobs used (job runs only; the engine run keeps its own log). */
  readonly usage?: JobUsage
}

export interface DreamAttempt {
  readonly model: string
  readonly ok: boolean
  /** A failed rung's last output line (the provider's error, usually). */
  readonly error?: string
}

export interface DreamState {
  /** A failed attempt spaces automatic runs without acknowledging a single message. */
  readonly failed_at?: string
  /** On a first-ever failure the initial lookback must not slide forward overnight. */
  readonly unread_since?: string
  /** When the last dream took its input; spaces dreams and is the read floor for sessions with no cursor. */
  readonly last_dream_at?: string
  readonly lastRunId?: string
  /** Per session: the newest message already read. A session left out for budget keeps its old cursor. */
  readonly cursors?: Readonly<Record<string, string>>
}

export interface RunDreamOptions {
  readonly store: string
  readonly paths: MemoryIdentityPaths
  /** When linked, paths hold only this device's cursors and logs. There is no local project repo. */
  readonly shared?: SharedProject
  readonly sessions: readonly SessionFile[]
  /** One scan can serve several stores; another store may take hours to finish first. */
  readonly scannedAtMs?: number
  readonly ladder: readonly DreamRung[]
  readonly launch: ChildLaunchInput
  readonly systemPrompt: string
  readonly env: NodeJS.ProcessEnv
  /** Folders the store's sessions ran in; their git repositories are what claims are checked against. */
  readonly projectFolders?: readonly string[]
  /** Run the resolve pass even when no session is new (manual runs). */
  readonly force?: boolean
  readonly minGapMs?: number
  /**
   * Trial run: start from `baseRevision` (default HEAD) and read from `sinceMs` (default the cursors),
   * keep the result on its branch, and touch neither the store nor its cursors.
   */
  readonly trial?: {
    readonly baseRevision?: string
    readonly sinceMs?: number
    /** Read the condensed transcripts an earlier run kept (its `transcripts/` folder) instead of the sessions. */
    readonly replayDir?: string
  }
  /**
   * Run the dream as narrow model jobs with no tools (capture.ts) instead of one engine run with file
   * tools: extraction per batch of sessions, then one integration per candidate.
   */
  readonly jobs?: { readonly prompts: { readonly extract: string; readonly integrate: string }; readonly spawnJob?: SpawnJob }
  readonly now?: () => number
  readonly spawnChild?: SpawnChild
  readonly runAgyChild?: typeof runAgyAcpTurn
  readonly transcriptBudgetChars?: number
  readonly childTimeoutMs?: number
}

export function dreamDir(paths: MemoryIdentityPaths): string {
  return join(paths.runtime, "dream")
}

export async function readDreamState(paths: MemoryIdentityPaths): Promise<DreamState> {
  return (await readJson<DreamState>(join(dreamDir(paths), "state.json"))) ?? {}
}

// Earlier versions could leave a dream waiting for approval here. Nothing approves anymore, so the
// next run lands it (or drops it when it no longer merges) before dreaming again.
const LEFTOVER_REVIEW = "pending.json"

/** Read floor for a session: its own cursor, else the last dream, else a week back. */
export function sessionSinceMs(state: DreamState, sessionId: string, now: number): number {
  const cursor = parseTime(state.cursors?.[sessionId])
  if (cursor !== undefined) return cursor
  return parseTime(state.last_dream_at) ?? parseTime(state.unread_since) ?? now - FIRST_DREAM_LOOKBACK_MS
}

export function dreamWindowOpen(state: DreamState, now: number, gap: number): boolean {
  return now - Math.max(parseTime(state.last_dream_at) ?? 0, parseTime(state.failed_at) ?? 0) >= gap
}

export async function runDream(options: RunDreamOptions): Promise<DreamRunRecord> {
  const now = options.now ?? Date.now
  await mkdir(options.paths.locks, { recursive: true })
  const record = await createLockRecord(`dream (${options.store})`)
  try {
    return await withLock(dreamLockPath(options.paths), record, () => runLocked(options, now), { waitTimeoutMs: 0 })
  } catch (error) {
    if (!(error instanceof LockContentionError)) throw error
    const at = new Date(now()).toISOString()
    return {
      runId: "", store: options.store, startedAt: at, finishedAt: at, status: "busy",
      reason: "another dream is running for this store", sessions: [], commits: [],
    }
  }
}

async function runLocked(options: RunDreamOptions, now: () => number): Promise<DreamRunRecord> {
  const startedAt = new Date(now()).toISOString()
  const state = await readDreamState(options.paths)
  if (!options.force && !options.trial && !dreamWindowOpen(state, now(), options.minGapMs ?? 0)) {
    return { runId: "", store: options.store, startedAt, finishedAt: startedAt, status: "noop", reason: "waiting for the next dream window", sessions: [], commits: [] }
  }
  const runId = `dream-${startedAt.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`
  const runDir = join(dreamDir(options.paths), "runs", runId)
  const transcriptsDir = join(runDir, "transcripts")
  const outDir = join(runDir, "out")
  await mkdir(transcriptsDir, { recursive: true })
  await mkdir(outDir, { recursive: true })

  const trialSince = options.trial?.sinceMs
  const scannedAt = Math.min(options.scannedAtMs ?? Date.parse(startedAt), Date.parse(startedAt))
  const sinceOf = (id: string) => trialSince ?? sessionSinceMs(state, id, scannedAt)
  const picked = options.trial?.replayDir === undefined
    ? pickSessions(options.sessions, sinceOf, options.transcriptBudgetChars ?? DEFAULT_TRANSCRIPT_BUDGET_CHARS)
    : replaySessions(options.trial.replayDir)
  await Promise.all(picked.map((session, index) => {
    const fileId = session.header.id.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 160)
    return writeFile(join(transcriptsDir, `${String(index + 1).padStart(2, "0")}-${fileId}.md`), session.markdown, "utf8")
  }))
  const oldestRead = Math.min(now(), ...options.sessions.map((session) => sinceOf(session.id)))

  const base = {
    runId,
    store: options.store,
    startedAt,
    sessions: picked.map((session) => ({
      id: session.header.id,
      ...(session.name === undefined ? {} : { name: session.name }),
      cwd: session.header.cwd,
      messages: session.messages,
    })),
  }
  // The input was consumed: move each read session's cursor to what it read. Sessions left out for
  // budget keep an explicit cursor so a later floor cannot skip their unread start.
  // Never move the floor past the snapshot. A new thread can finish while an earlier store runs.
  const consume = async () => {
    const cursors: Record<string, string> = {}
    const floor = now() - CURSOR_RETENTION_MS
    for (const [id, at] of Object.entries(state.cursors ?? {})) {
      if ((parseTime(at) ?? 0) >= floor) cursors[id] = at
    }
    for (const session of options.sessions) cursors[session.id] ??= new Date(sinceOf(session.id)).toISOString()
    for (const session of picked) if (session.lastAt !== undefined) cursors[session.header.id] = session.lastAt
    const floorAt = Math.max(scannedAt, parseTime(state.last_dream_at) ?? 0)
    const next: DreamState = { last_dream_at: new Date(floorAt).toISOString(), lastRunId: runId, cursors }
    await writeFile(join(dreamDir(options.paths), "state.json"), `${JSON.stringify(next, null, 2)}\n`, "utf8")
  }
  const finish = async (status: DreamStatus, extra: Partial<DreamRunRecord> = {}, retryOnReconnect = false): Promise<DreamRunRecord> => {
    const result: DreamRunRecord = { ...base, finishedAt: new Date(now()).toISOString(), status, commits: [], ...extra }
    await writeFile(join(runDir, "run.json"), `${JSON.stringify(result, null, 2)}\n`, "utf8")
    if (!options.trial) {
      if (status === "merged" || status === "noop") await consume()
      if (status === "failed") {
        const next: DreamState = {
          ...state, failed_at: retryOnReconnect ? undefined : result.finishedAt, lastRunId: runId,
          ...(state.last_dream_at ? {} : { unread_since: state.unread_since ?? new Date(scannedAt - FIRST_DREAM_LOOKBACK_MS).toISOString() }),
        }
        await writeFile(join(dreamDir(options.paths), "state.json"), `${JSON.stringify(next, null, 2)}\n`, "utf8")
      }
    }
    return result
  }

  if (options.shared) {
    try {
      const result = await captureShared(options.shared, options, picked, runDir, outDir, runId, startedAt)
      return finish(result.status, result)
    } catch (error) {
      return finish("failed", { reason: error instanceof Error ? error.message : "Shared memory unavailable" }, error instanceof SharedDreamUnavailable)
    }
  }
  const exec = createNodeGitExec()
  const git: Git = async (cwd, argv) => exec.run(argv, { cwd, timeoutMs: 60_000, env: options.env })
  const repo = new GitMemoryRepo({ dir: options.paths.repo, agentId: options.store, exec })
  if (options.trial === undefined) await landLeftoverReview(options.paths, options.store, git)
  if (picked.length === 0 && options.force !== true) return finish("noop", { reason: "no new sessions" })
  if (options.ladder.length === 0) return finish("failed", { reason: "no model configured in memory.dream.models" })
  // The dream starts from the store as sessions left it, edits nobody committed included.
  if (options.trial === undefined) await underWriterLock(options.paths, options.store, "dream adopt", () => repo.adoptStrayEdits())
  const baseResolved = await git(options.paths.repo, ["rev-parse", "--verify", `${options.trial?.baseRevision ?? "HEAD"}^{commit}`])
  if (baseResolved.code !== 0) return finish("failed", { reason: "store has no commits" })
  const baseRevision = baseResolved.stdout.trim()

  const branch = `dream/${runId}`
  const worktree = join(options.paths.worktrees, runId)
  await mkdir(options.paths.worktrees, { recursive: true })
  const promptPath = join(runDir, "system-prompt.md")
  await writeFile(promptPath, options.systemPrompt, "utf8")
  // Job runs never see project code; only the engine run gets the repositories and their changes.
  const projectDirs = options.jobs === undefined ? await projectRepositories(git, options.projectFolders ?? []) : []
  const changesPath = join(runDir, "changes.md")
  if (options.jobs === undefined) await writeFile(changesPath, await describeChanges(git, projectDirs, oldestRead), "utf8")

  const spawnChild = options.spawnChild ?? spawnLogged
  let usedModel: string | undefined
  let childOk = false
  const attempts: DreamAttempt[] = []
  // A trial must not see what landed after its base: a worktree shares the store's refs, and a child
  // that finds the answer already on main writes nothing, so the comparison measures nothing. It gets
  // a clone holding only the base history instead, and its result is fetched back onto a branch.
  const prepare = options.trial === undefined
    ? async () => {
      await removeWorktree(repo, git, worktree, branch)
      await repo.worktreeAdd(worktree, branch, baseRevision)
    }
    : async () => {
      await rm(worktree, { recursive: true, force: true })
      await git(options.paths.worktrees, ["init", "-q", "-b", "trial", worktree])
      // Plumbing only: host git wrappers block porcelain `reset`/`checkout`, and a blocked step here
      // hands the child an empty tree.
      for (const argv of [
        ["fetch", "-q", "--no-tags", options.paths.repo, baseRevision],
        ["update-ref", "refs/heads/trial", "FETCH_HEAD"],
        ["read-tree", "-u", "--reset", "HEAD"],
      ]) {
        const step = await git(worktree, argv)
        if (step.code !== 0) throw new Error(`trial clone failed at git ${argv[0]}: ${(step.stderr || step.stdout).trim()}`)
      }
    }
  let usage: JobUsage | undefined
  if (options.jobs !== undefined) {
    await prepare()
    const capture = await runCapture({
      store: options.store, worktree, runDir, outDir,
      sessions: picked.map((session) => ({ id: session.header.id, markdown: session.markdown })),
      ladder: options.ladder, launch: options.launch, prompts: options.jobs.prompts, env: options.env,
      projectFolders: options.projectFolders ?? [],
      ...(options.jobs.spawnJob === undefined ? {} : { spawnJob: options.jobs.spawnJob }),
    })
    usage = capture.usage
    attempts.push(...capture.attempts)
    usedModel = capture.attempts.find((attempt) => attempt.ok)?.model
    childOk = capture.ok
    if (capture.ok && capture.changed.length > 0) {
      await writeFile(join(outDir, "report.md"), captureReport(picked.length, capture), "utf8")
      await git(worktree, ["add", "-A"])
      await git(worktree, [...AS_DREAM, "commit", "-q", "-m", `dream: capture ${capture.changed.length} record(s) from ${picked.length} session(s)`, "-m", capture.reportLines.join("\n")])
    }
    await writeFile(join(runDir, "capture.json"), `${JSON.stringify({ ...capture, reportLines: undefined }, null, 2)}\n`, "utf8")
  }
  const stagedStandard = await stagePromptingStandard(options.env, runDir)
  for (const [index, rung] of (options.jobs === undefined ? options.ladder : []).entries()) {
    // Every rung starts from a clean branch at the same base: a rung that died leaves nothing behind.
    await prepare()
    if (index > 0) {
      await rm(outDir, { recursive: true, force: true })
      await mkdir(outDir)
    }
    const guide = await consolidationGuide({ git, worktree, paths: options.paths, store: options.store, seed: runId, runDir, env: options.env })
    usedModel = rung.model
    const logPath = join(runDir, `child-${index + 1}.log`)
    const dreamExtraEnv = {
      MEMORY_DIR: worktree,
      TRANSCRIPTS_DIR: transcriptsDir,
      OUT_DIR: outDir,
      CHANGES_PATH: changesPath,
      CONSOLIDATION_PATH: guide,
      PROJECT_DIRS: projectDirs.join(":"),
      DREAM_STORE: options.store,
      ...(stagedStandard === undefined ? {} : { PROMPTING_STANDARD: stagedStandard }),
    }
    let result: { readonly code: number | null; readonly error?: string | null }
    if (isAgyModelId(rung.model)) {
      result = await (options.runAgyChild ?? runAgyAcpTurn)({
        model: rung.model,
        ...(rung.thinking === undefined ? {} : { thinking: rung.thinking }),
        systemPrompt: options.systemPrompt,
        message: "Run the dream now.",
        cwd: worktree,
        env: options.env,
        extraEnv: dreamExtraEnv,
        addDirs: [worktree, runDir, outDir],
        tools: true,
        logPath,
        timeoutMs: options.childTimeoutMs ?? CHILD_TIMEOUT_MS,
        clientName: "rubato-dream",
      })
    } else {
      let resolvedLaunch: ChildLaunch
      try {
        resolvedLaunch = await resolveChildLaunch(options.launch)
      } catch (error) {
        attempts.push({ model: rung.model, ok: false, error: error instanceof Error ? error.message : String(error) })
        continue
      }
      result = await spawnChild({
        command: resolvedLaunch.command,
        args: childArgs(resolvedLaunch, promptPath, join(runDir, "session"), rung, "Run the dream now."),
        cwd: worktree,
        env: { ...options.env, ...resolvedLaunch.env, ...dreamExtraEnv },
        logPath,
        timeoutMs: options.childTimeoutMs ?? CHILD_TIMEOUT_MS,
      })
    }
    if (result.code === 0) {
      attempts.push({ model: rung.model, ok: true })
      childOk = true
      break
    }
    attempts.push({ model: rung.model, ok: false, error: result.error || await failureLine(logPath, result.code) })
  }
  const modelField = { ...(usedModel === undefined ? {} : { model: usedModel }), attempts, ...(usage === undefined ? {} : { usage }) }
  // Trials keep the same evidence for comparison; collectPending only consumes landed project runs.
  if (childOk) {
    const noticed = await readFile(join(outDir, OBSERVATIONS_OUT), "utf8").catch(() => "")
    if (noticed.trim() !== "") {
      const observations = normalizeObservations(noticed, picked, { project: options.store, runId, seenAt: startedAt })
      await writeFile(join(runDir, OBSERVATIONS_FILE), `${JSON.stringify(observations, null, 2)}\n`, "utf8")
    }
  }
  if (options.trial !== undefined) {
    if (childOk && (await git(worktree, ["status", "--porcelain"])).stdout.trim() !== "") {
      await git(worktree, ["add", "-A"])
      await git(worktree, [...AS_DREAM, "commit", "-m", "dream: commit edits the dream left uncommitted"])
    }
    // A trial shows what would land: the gate runs on it too.
    const gated = childOk && existsSync(join(outDir, "report.md"))
      ? await applyLandingGate({ git, worktree, base: baseRevision, reportPath: join(outDir, "report.md"), runDir })
      : undefined
    await git(options.paths.repo, ["fetch", "-q", worktree, `trial:refs/heads/${branch}`])
    await rm(worktree, { recursive: true, force: true })
    const commits = await commitsAhead(git, options.paths.repo, branch, baseRevision)
    return finish(childOk ? "trial" : "failed", {
      ...modelField, commits, branch, baseRevision,
      ...(gated?.runRefusal === undefined ? {} : { reason: `landing gate: ${gated.runRefusal}` }),
    })
  }
  if (!childOk) {
    await removeWorktree(repo, git, worktree, branch)
    return finish("failed", { ...modelField, reason: "every model in the ladder failed; see child-*.log" })
  }
  if ((await git(worktree, ["status", "--porcelain"])).stdout.trim() !== "") {
    await git(worktree, ["add", "-A"])
    await git(worktree, [...AS_DREAM, "commit", "-m", "dream: commit edits the dream left uncommitted"])
  }
  if ((await commitsAhead(git, options.paths.repo, branch, baseRevision)).length === 0) {
    await removeWorktree(repo, git, worktree, branch)
    return finish("noop", modelField)
  }
  if (!existsSync(join(outDir, "report.md"))) {
    await removeWorktree(repo, git, worktree, branch)
    return finish("failed", { ...modelField, reason: "the dream committed but wrote no report; nothing published" })
  }
  const gate = await applyLandingGate({ git, worktree, base: baseRevision, reportPath: join(outDir, "report.md"), runDir })
  const commits = await commitsAhead(git, options.paths.repo, branch, baseRevision)
  const unchanged = (await git(worktree, ["diff", "--quiet", baseRevision, "HEAD"])).code === 0
  await repo.worktreeRemove(worktree, true).catch(() => undefined)
  await rm(worktree, { recursive: true, force: true })
  if (gate.runRefusal !== undefined) {
    await deleteBranch(git, options.paths.repo, branch)
    return finish("failed", { ...modelField, commits, reason: `landing gate: ${gate.runRefusal}; nothing published` })
  }
  if (unchanged) {
    await deleteBranch(git, options.paths.repo, branch)
    return finish("noop", { ...modelField, reason: "the landing gate kept every change out; see gate.json" })
  }

  const merged = await mergeUnderWriterLock(options.paths, options.store, git, branch, runId)
  await deleteBranch(git, options.paths.repo, branch)
  if (merged !== true) return finish("failed", { ...modelField, commits, baseRevision, reason: `${merged}; its sessions stay unread for the next dream` })
  return finish("merged", { ...modelField, commits, baseRevision })
}

/** A dream child: a print-mode engine run with file tools only, no extensions, skills or context files. */
export function childArgs(launch: ChildLaunch, promptPath: string, sessionDir: string, rung: DreamRung, message: string): string[] {
  return [
    ...launch.prefixArgs,
    "-p",
    "--system-prompt", promptPath,
    "--tools", "read,bash,edit,write",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--session-dir", sessionDir,
    "--model", launchProductModel(rung.model),
    ...(rung.thinking === undefined ? [] : ["--thinking", rung.thinking]),
    message,
  ]
}

/**
 * Runs the landing gate over `base..HEAD` in a worktree. Refused records (and records deleted on the same
 * report line, or the archive copy and its source) go back to their base text in one commit, and the
 * report gains a section naming them. A run refusal changes nothing; the caller drops the branch.
 */
export async function applyLandingGate(input: {
  readonly git: Git
  readonly worktree: string
  readonly base: string
  readonly reportPath: string
  readonly runDir: string
}): Promise<GateVerdict & { readonly restored: readonly string[] }> {
  const { git, worktree, base, reportPath } = input
  const report = await readFile(reportPath, "utf8")
  const changes = await storeChanges(git, worktree, base, "HEAD")
  const verdict = landingGate({ changes, totalRecords: await countRecords(git, worktree, base), report })
  const restored: string[] = []
  if (verdict.runRefusal === undefined && verdict.refused.size > 0) {
    const changed = new Set(changes.map((change) => change.path))
    const deleted = new Set(changes.filter((change) => change.status === "D").map((change) => change.path))
    const refused = new Set(verdict.refused.keys())
    const extra = new Set(companionsOfRefused(report, refused, deleted))
    for (const path of refused) {
      const pair = path.startsWith(ARCHIVE_DIR) ? path.slice(ARCHIVE_DIR.length) : `${ARCHIVE_DIR}${path}`
      if (changed.has(pair) && !refused.has(pair)) extra.add(pair)
    }
    restored.push(...extra)
    for (const path of [...refused, ...extra]) {
      const old = await git(worktree, ["cat-file", "blob", `${base}:${path}`])
      const target = join(worktree, path)
      if (old.code === 0) {
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, old.stdout, "utf8")
      } else {
        await rm(target, { force: true })
      }
    }
    await git(worktree, ["add", "-A"])
    await git(worktree, [...AS_DREAM, "commit", "-q", "--no-verify", "-m", "dream: keep the records the landing gate refused as they were", "-m", NO_BUMP_TRAILER])
    await writeFile(reportPath, `${report.trimEnd()}\n${refusedSection(verdict.refused, restored)}`, "utf8")
  }
  await writeFile(join(input.runDir, "gate.json"), `${JSON.stringify({
    refused: Object.fromEntries(verdict.refused), restored, ...(verdict.runRefusal === undefined ? {} : { runRefusal: verdict.runRefusal }),
  }, null, 2)}\n`, "utf8")
  return { ...verdict, restored }
}

async function landLeftoverReview(paths: MemoryIdentityPaths, store: string, git: Git): Promise<void> {
  const leftover = await readJson<{ runId?: string; branch?: string }>(join(dreamDir(paths), LEFTOVER_REVIEW))
  if (leftover === undefined) return
  if (typeof leftover.runId === "string" && typeof leftover.branch === "string") {
    const merged = await mergeUnderWriterLock(paths, store, git, leftover.branch, leftover.runId)
    await deleteBranch(git, paths.repo, leftover.branch)
    await settleRun(paths, leftover.runId, merged === true
      ? { status: "merged" }
      : { status: "failed", reason: `${merged}; dropped instead of waiting for approval` })
  }
  await rm(join(dreamDir(paths), LEFTOVER_REVIEW), { force: true })
}

/**
 * Take a landed dream back out: one revert of its merge commit, under the writer lock, so the store's
 * history keeps both the dream and its undoing. What it read stays read.
 */
export async function revertDream(paths: MemoryIdentityPaths, store: string, runId: string, env: NodeJS.ProcessEnv): Promise<string> {
  // Under the dream lock: a dream running meanwhile would land on top of a half-made revert, or merge
  // its branch, cut from before the revert, after it.
  await mkdir(paths.locks, { recursive: true })
  const lock = await createLockRecord(`dream revert (${store})`)
  try {
    return await withLock(dreamLockPath(paths), lock, () => revertLocked(paths, store, runId, env), { waitTimeoutMs: 0 })
  } catch (error) {
    if (error instanceof LockContentionError) throw new Error(`a dream is running for ${store}; revert ${runId} after it ends`)
    throw error
  }
}

async function revertLocked(paths: MemoryIdentityPaths, store: string, runId: string, env: NodeJS.ProcessEnv): Promise<string> {
  const record = await readJson<{ review?: string }>(join(dreamDir(paths), "runs", runId, "run.json"))
  if (record === undefined) throw new Error(`no dream run ${runId} in ${store}`)
  if (record.review === "reverted") throw new Error(`${runId} is already reverted`)
  const exec = createNodeGitExec()
  const git: Git = async (cwd, argv) => exec.run(argv, { cwd, timeoutMs: 60_000, env })
  const merge = await landedMerge(git, paths.repo, runId)
  if (merge === undefined) throw new Error(`${runId} has not landed in ${store}; nothing to revert`)
  const repo = new GitMemoryRepo({ dir: paths.repo, agentId: store, exec })
  const reverted = await underWriterLock(paths, store, "dream revert", async (): Promise<true | string> => {
    await repo.adoptStrayEdits()
    // The undoing puts old text back, so it does not make records look recently written.
    const revert = await git(paths.repo, [...AS_DREAM, "revert", "--no-commit", "-m", "1", merge])
    if (revert.code === 0) {
      const commit = await git(paths.repo, [...AS_DREAM, "commit", "-q", "--allow-empty", "-m", `Revert "merge(dream): ${runId}"`, "-m", NO_BUMP_TRAILER])
      if (commit.code === 0) return true
    }
    await git(paths.repo, ["revert", "--abort"])
    return `revert failed: ${(revert.stderr || revert.stdout).trim().split("\n")[0]}`
  })
  if (reverted !== true) throw new Error(`${reverted}; ${runId} is still in the store`)
  await recordReview(paths, runId, "reverted")
  return runId
}

/** The merge commit that landed the run, from the subject the runner writes. */
async function landedMerge(git: Git, repoDir: string, runId: string): Promise<string | undefined> {
  const log = await git(repoDir, ["log", "--merges", "--fixed-strings", `--grep=${runId}`, "--format=%H %s"])
  if (log.code !== 0) return undefined
  for (const line of log.stdout.split("\n")) {
    const space = line.indexOf(" ")
    const subject = line.slice(space + 1)
    if (space > 0 && subject.startsWith("merge(dream): ") && subject.endsWith(` ${runId}`)) return line.slice(0, space)
  }
  return undefined
}

export type Git = (cwd: string, argv: readonly string[]) => Promise<{ code: number; stdout: string; stderr: string }>

export function dreamLockPath(paths: MemoryIdentityPaths): string {
  return join(paths.locks, "dream.lock")
}

async function recordReview(paths: MemoryIdentityPaths, runId: string, review: "reverted"): Promise<void> {
  await settleRun(paths, runId, { review, reviewedAt: new Date().toISOString() })
}

async function settleRun(paths: MemoryIdentityPaths, runId: string, fields: Record<string, unknown>): Promise<void> {
  const path = join(dreamDir(paths), "runs", runId, "run.json")
  const run = await readJson<Record<string, unknown>>(path)
  if (run === undefined) return
  await writeFile(path, `${JSON.stringify({ ...run, ...fields }, null, 2)}\n`, "utf8")
}

export async function commitsAhead(git: Git, repoDir: string, branch: string, base: string): Promise<string[]> {
  const result = await git(repoDir, ["rev-list", "--reverse", `${base}..${branch}`])
  return result.code === 0 ? result.stdout.split("\n").map((line) => line.trim()).filter(Boolean) : []
}

export function underWriterLock<T>(paths: MemoryIdentityPaths, store: string, what: string, operation: () => Promise<T>): Promise<T> {
  return createLockRecord(`${what} (${store})`).then((record) =>
    withLock(memoryWriterLockPath(paths.locks), record, operation, { waitTimeoutMs: 60_000 }))
}

export async function mergeUnderWriterLock(
  paths: MemoryIdentityPaths,
  store: string,
  git: Git,
  branch: string,
  runId: string,
): Promise<true | string> {
  const repo = new GitMemoryRepo({ dir: paths.repo, agentId: store })
  return underWriterLock(paths, store, "dream merge", async () => {
    await repo.adoptStrayEdits()
    const merge = await git(paths.repo, [...AS_DREAM, "merge", "--no-ff", "-m", `merge(dream): ${runId}`, branch])
    if (merge.code === 0) return true
    await git(paths.repo, ["merge", "--abort"])
    return `merge failed: ${(merge.stderr || merge.stdout).trim().split("\n")[0]}`
  })
}

export async function removeWorktree(repo: GitMemoryRepo, git: Git, worktree: string, branch: string): Promise<void> {
  if (existsSync(worktree)) await repo.worktreeRemove(worktree, true).catch(() => undefined)
  await rm(worktree, { recursive: true, force: true })
  await git(repo.dir, ["worktree", "prune"])
  await deleteBranch(git, repo.dir, branch)
}

// Plumbing, not `branch -D`: porcelain -D is blocked by some host git wrappers.
export async function deleteBranch(git: Git, repoDir: string, branch: string): Promise<void> {
  await git(repoDir, ["update-ref", "-d", `refs/heads/${branch}`])
}

async function projectRepositories(git: Git, folders: readonly string[]): Promise<string[]> {
  const roots = new Set<string>()
  for (const folder of folders) {
    if (!existsSync(folder)) continue
    const top = await git(folder, ["rev-parse", "--show-toplevel"])
    if (top.code === 0 && top.stdout.trim() !== "") roots.add(top.stdout.trim())
  }
  return [...roots].sort()
}

const CHANGES_MAX_LINES_PER_REPO = 400

/** Commits since the oldest unread point with the files they touched: the dream's stale-claim detector. */
async function describeChanges(git: Git, repos: readonly string[], sinceMs: number): Promise<string> {
  const sections: string[] = ["# Changes since the last dream\n"]
  for (const repo of repos) {
    const log = await git(repo, [
      "log", "--no-merges", `--since=${new Date(sinceMs).toISOString()}`,
      "--date=short", "--format=%n%h %ad %s", "--name-status",
    ])
    const lines = log.code === 0 ? log.stdout.trim().split("\n") : []
    const clipped = lines.length > CHANGES_MAX_LINES_PER_REPO
      ? [...lines.slice(0, CHANGES_MAX_LINES_PER_REPO), `… ${lines.length - CHANGES_MAX_LINES_PER_REPO} more lines; run git log in the repository for the rest`]
      : lines
    sections.push(`## ${repo}\n\n${clipped.join("\n").trim() || "(no commits)"}\n`)
  }
  return sections.join("\n")
}

/** Condensed transcripts an earlier run kept, as that run read them (`NN-<session id>.md`). */
export function replaySessions(dir: string): CondensedSession[] {
  return readdirSync(dir).filter((name) => name.endsWith(".md")).sort().map((name) => {
    const markdown = readFileSync(join(dir, name), "utf8")
    const id = /^\d+-(.+)\.md$/.exec(name)?.[1] ?? name
    return {
      header: { id, cwd: /^cwd: (.*)$/m.exec(markdown)?.[1] ?? "", startedAt: "" },
      markdown,
      messages: (markdown.match(/^## (?:user|assistant)/gm) ?? []).length,
      userTurns: [],
    }
  })
}

/** Oldest activity first, until the budget: the rest keep their cursors for the next dream. */
export function pickSessions(
  sessions: readonly SessionFile[],
  sinceMs: (sessionId: string) => number,
  budgetChars: number,
): CondensedSession[] {
  const condensed = sessions
    .map((session) => condenseSession(session.source ?? session.path, sinceMs(session.id)))
    .filter((session): session is CondensedSession => session !== undefined && session.messages > 0)
    .sort((a, b) => (a.lastAt ?? "").localeCompare(b.lastAt ?? ""))
  const picked: CondensedSession[] = []
  let used = 0
  for (const session of condensed) {
    if (picked.length > 0 && used + session.markdown.length > budgetChars) break
    picked.push(session)
    used += session.markdown.length
  }
  return picked
}

const FAILURE_LINE_MAX = 240

export async function failureLine(logPath: string, code: number | null): Promise<string> {
  const text = await readFile(logPath, "utf8").catch(() => "")
  const last = text.split("\n").map((line) => line.trim()).filter(Boolean).at(-1)
  if (last !== undefined) return last.length > FAILURE_LINE_MAX ? `${last.slice(0, FAILURE_LINE_MAX)}…` : last
  return code === null ? "stopped without output (timed out or killed)" : `exited with code ${code} and no output`
}

export const spawnLogged: SpawnChild = ({ command, args, cwd, env, logPath, timeoutMs }) =>
  new Promise((resolve) => {
    const log = createWriteStream(logPath)
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout.pipe(log, { end: false })
    child.stderr.pipe(log, { end: false })
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs)
    child.on("error", (error) => {
      log.write(`\nspawn error: ${String(error)}\n`)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      log.end()
      resolve({ code })
    })
  })

export async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"))
    return parsed !== null && typeof parsed === "object" ? parsed as T : undefined
  } catch {
    return undefined
  }
}

function parseTime(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}
