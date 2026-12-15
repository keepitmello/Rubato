import { spawn } from "node:child_process"
import { createWriteStream, existsSync, readFileSync, readdirSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { launchProductModel } from "@rubato/model-core"

import { isAgyDreamModel, runAgyDreamJob } from "./agy-job"
import { failureLine, resolveChildLaunch, type ChildLaunch, type ChildLaunchInput, type DreamAttempt, type DreamRung } from "./runner"

// A memory job is one judgement by one model call, with no tools. Its whole input rides in the
// message and its answer is the final reply; the runner reads, checks and writes everything. A model
// with no tools cannot read project code or wander the store, and a small model is good at one
// narrow judgement but not at a long browse-and-edit loop.

export interface JobUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
}

export const NO_USAGE: JobUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }

export function addUsage(a: JobUsage, b: JobUsage): JobUsage {
  return {
    input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite, totalTokens: a.totalTokens + b.totalTokens,
  }
}

export type SpawnJob = (input: {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly logPath: string
  readonly timeoutMs: number
}) => Promise<{ readonly code: number | null; readonly stdout: string }>

export interface JobRequest<T> {
  readonly launch: ChildLaunchInput
  readonly ladder: readonly DreamRung[]
  readonly systemPrompt: string
  readonly message: string
  /** An empty folder of this job's own: its cwd, logs and session. */
  readonly dir: string
  readonly env: NodeJS.ProcessEnv
  /** The answer's shape check: a value, or why the answer is unusable (the next rung then tries). */
  readonly parse: (text: string) => { readonly value: T } | { readonly error: string }
  readonly spawnJob?: SpawnJob
  readonly timeoutMs?: number
}

export interface JobResult<T> {
  readonly value?: T
  readonly model?: string
  readonly attempts: readonly DreamAttempt[]
  readonly usage: JobUsage
}

const JOB_TIMEOUT_MS = 10 * 60_000

/**
 * The small model memory jobs run on first. Chosen on recorded input (2026-12): Claude Haiku 5.5 kept
 * every quote and the answer format; Grok 4.7 answered with plans instead of the file when it had no tools.
 */
export const DEFAULT_JOB_MODEL = { model: "anthropic/claude-haiku-5-5", thinking: "medium" } as const

/** Print-mode engine run with no tools, extensions, skills or context files. */
export function jobArgs(launch: ChildLaunch, promptPath: string, sessionDir: string, rung: DreamRung, message: string): string[] {
  return [
    ...launch.prefixArgs,
    "-p",
    "--system-prompt", promptPath,
    "--no-tools",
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

// Variables that name where the caller stood or which projects it serves. A job is pinned to its own
// folder; nothing in its environment points at project code.
const LOCATION_KEYS = ["PWD", "OLDPWD", "INIT_CWD", "PROJECT_DIRS", "CHANGES_PATH", "CONSOLIDATION_PATH", "TRANSCRIPTS_DIR", "MEMORY_DIR", "OUT_DIR"]

/** The caller's environment without any variable that names a project folder, with `PWD` set to the job's folder. */
export function confinedEnv(env: NodeJS.ProcessEnv, projectFolders: readonly string[], dir: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || LOCATION_KEYS.includes(key)) continue
    if (projectFolders.some((folder) => folder !== "" && value.includes(folder))) continue
    out[key] = value
  }
  out.PWD = dir
  return out
}

export async function runJob<T>(request: JobRequest<T>): Promise<JobResult<T>> {
  await mkdir(request.dir, { recursive: true })
  const promptPath = join(request.dir, "system-prompt.md")
  await writeFile(promptPath, request.systemPrompt, "utf8")
  const spawnJob = request.spawnJob ?? spawnCaptured
  const attempts: DreamAttempt[] = []
  let usage = NO_USAGE
  for (const [index, rung] of request.ladder.entries()) {
    const sessionDir = join(request.dir, `session-${index + 1}`)
    const logPath = join(request.dir, `job-${index + 1}.log`)
    let result: { readonly code: number | null; readonly stdout: string }
    if (isAgyDreamModel(rung.model) && request.spawnJob === undefined) {
      result = await runAgyDreamJob({
        model: rung.model,
        ...(rung.thinking === undefined ? {} : { thinking: rung.thinking }),
        systemPrompt: request.systemPrompt,
        message: request.message,
        cwd: request.dir,
        env: request.env,
        logPath,
        timeoutMs: request.timeoutMs ?? JOB_TIMEOUT_MS,
      })
    } else {
      let resolvedLaunch: ChildLaunch
      try {
        resolvedLaunch = await resolveChildLaunch(request.launch)
      } catch (error) {
        attempts.push({ model: rung.model, ok: false, error: error instanceof Error ? error.message : String(error) })
        continue
      }
      result = await spawnJob({
        command: resolvedLaunch.command,
        args: jobArgs(resolvedLaunch, promptPath, sessionDir, rung, request.message),
        cwd: request.dir,
        env: { ...request.env, ...resolvedLaunch.env },
        logPath,
        timeoutMs: request.timeoutMs ?? JOB_TIMEOUT_MS,
      })
    }
    usage = addUsage(usage, sessionUsage(sessionDir))
    if (result.code !== 0) {
      attempts.push({ model: rung.model, ok: false, error: await failureLine(logPath, result.code) })
      continue
    }
    await writeFile(join(request.dir, `answer-${index + 1}.md`), result.stdout, "utf8")
    const parsed = request.parse(result.stdout)
    if ("error" in parsed) {
      attempts.push({ model: rung.model, ok: false, error: `unusable answer: ${parsed.error}` })
      continue
    }
    attempts.push({ model: rung.model, ok: true })
    return { value: parsed.value, model: rung.model, attempts, usage }
  }
  return { attempts, usage }
}

/** Token usage the engine recorded for every assistant message in a session folder. */
export function sessionUsage(sessionDir: string): JobUsage {
  let usage = NO_USAGE
  if (!existsSync(sessionDir)) return usage
  for (const name of readdirSync(sessionDir)) {
    if (!name.endsWith(".jsonl")) continue
    for (const line of readFileSync(join(sessionDir, name), "utf8").split("\n")) {
      if (!line.includes("\"usage\"")) continue
      try {
        const entry = JSON.parse(line)
        const used = entry?.type === "message" ? entry.message?.usage : undefined
        if (used === undefined || used === null) continue
        usage = addUsage(usage, {
          input: Number(used.input) || 0, output: Number(used.output) || 0, cacheRead: Number(used.cacheRead) || 0,
          cacheWrite: Number(used.cacheWrite) || 0, totalTokens: Number(used.totalTokens) || 0,
        })
      } catch { /* partial line */ }
    }
  }
  return usage
}

export const spawnCaptured: SpawnJob = ({ command, args, cwd, env, logPath, timeoutMs }) =>
  new Promise((resolve) => {
    const log = createWriteStream(logPath)
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    const chunks: Buffer[] = []
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.stderr.pipe(log, { end: false })
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs)
    child.on("error", (error) => log.write(`\nspawn error: ${String(error)}\n`))
    child.on("close", (code) => {
      clearTimeout(timer)
      const stdout = Buffer.concat(chunks).toString("utf8")
      if (code !== 0) log.write(stdout.slice(-2000))
      log.end()
      resolve({ code, stdout })
    })
  })
