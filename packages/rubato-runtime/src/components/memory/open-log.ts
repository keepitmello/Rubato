import { appendFileSync, mkdirSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

export interface MemoryOpenLogEntry {
  readonly ts: string
  readonly rel_path: string
  readonly session: string
}

export interface MemoryOpenLogOptions {
  readonly env?: Record<string, string | undefined>
  readonly now?: () => Date
}

/**
 * Resolves the msearch state directory where `recall-log.jsonl` and `open-log.jsonl` live.
 * Matches `msearch_config.py`: `MSEARCH_STATE_DIR` > `ROO_STATE_DIR` > `<memoryRoot>/msearch-state`.
 */
export function resolveOpenLogPath(
  agentsRoot: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env.MSEARCH_STATE_DIR?.trim() || env.ROO_STATE_DIR?.trim()
  const stateDir = configured && configured.length > 0
    ? resolve(configured)
    : join(dirname(resolve(agentsRoot)), "msearch-state")
  return join(stateDir, "open-log.jsonl")
}

/**
 * Converts a resolved file path inside `<agentsRoot>/<store>/repo/<file>.md` into the
 * `<store>/repo/<file>.md` POSIX relative path used by `recall-log.jsonl`.
 * Returns undefined for non-markdown files or paths outside a store's `repo/` tree.
 */
export function memoryOpenRelPath(agentsRoot: string, targetPath: string): string | undefined {
  const rel = relative(resolve(agentsRoot), resolve(targetPath))
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined
  const posixRel = sep === "/" ? rel : rel.split(sep).join("/")
  const segments = posixRel.split("/")
  if (segments.length < 3) return undefined
  if (segments[1] !== "repo") return undefined
  if (!posixRel.endsWith(".md")) return undefined
  if (segments.includes(".git")) return undefined
  return posixRel
}

/**
 * Appends one JSONL open record when a working session opens a memory markdown file via `read`.
 * Dream children (`DREAM_STORE` set) are skipped so maintenance passes do not look like real use.
 * Failures are swallowed so logging never blocks a file read.
 */
export function logMemoryOpen(
  agentsRoot: string,
  targetPath: string,
  sessionId: string,
  options: MemoryOpenLogOptions = {},
): boolean {
  const env = options.env ?? process.env
  if (env.DREAM_STORE && env.DREAM_STORE.trim().length > 0) return false

  const relPath = memoryOpenRelPath(agentsRoot, targetPath)
  if (relPath === undefined) return false

  const entry: MemoryOpenLogEntry = {
    ts: (options.now ?? (() => new Date()))().toISOString(),
    rel_path: relPath,
    session: sessionId,
  }
  const logPath = resolveOpenLogPath(agentsRoot, env)
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8")
    return true
  } catch {
    return false
  }
}
