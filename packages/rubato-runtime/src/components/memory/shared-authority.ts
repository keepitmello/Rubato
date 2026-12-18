import { lstatSync, readFileSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"

import { USER_STORE_ID } from "@rubato/memory-core"

import {
  requestSharedMemory,
  shareRoute,
  type ShareRoute,
} from "../../../../../harness/msearch/src/authority.mjs"
import { logMemoryOpen } from "./open-log"

export type { ShareRoute }

export interface AuthorityTransport {
  readonly shareRoute?: (memoryRoot: string, cwd: string) => ShareRoute | undefined
  readonly requestSharedMemory?: (memoryRoot: string, cwd: string, operation: object) => Promise<unknown>
}

export interface MemoryReadResultPayload {
  readonly path: string
  readonly scope: "project" | "user"
  readonly store: string
  readonly content: string
  readonly totalLines: number
  readonly offset: number
  readonly limit: number
  readonly truncated: boolean
}

export class MemoryAuthorityError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MemoryAuthorityError"
  }
}

const STORE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i
const MAX_READ_FILE_BYTES = 1024 * 1024
const MAX_READ_OUTPUT_BYTES = 50 * 1024
const MAX_READ_LIMIT = 2000

export function getShareRoute(
  memoryRoot: string,
  cwd: string,
  transport?: AuthorityTransport,
): ShareRoute | undefined {
  return (transport?.shareRoute ?? shareRoute)(memoryRoot, cwd)
}

export function sendAuthorityOperation(
  memoryRoot: string,
  cwd: string,
  operation: object,
  transport?: AuthorityTransport,
): Promise<unknown> {
  return (transport?.requestSharedMemory ?? requestSharedMemory)(memoryRoot, cwd, operation)
}

/**
 * Whether an operation for `scope` should route to the shared memory host.
 * Host mode NEVER routes back to clients.
 * Client mode ALWAYS routes `user` scope to host, and routes `project` scope only when bound.
 */
export function shouldRouteToHost(route: ShareRoute | undefined, scope: "project" | "user"): boolean {
  if (route === undefined || route.mode !== "client") return false
  if (scope === "user") return true
  return route.project !== undefined
}

export function isValidStoreId(value: unknown): value is string {
  return (
    typeof value === "string"
    && value.length > 0
    && value.length <= 128
    && STORE_ID_PATTERN.test(value)
    && !value.includes("..")
  )
}

export function sanitizeAuthorityError(message: string, memoryRoot?: string): string {
  if (!memoryRoot) return message
  const candidates = new Set<string>([resolve(memoryRoot)])
  try {
    candidates.add(realpathSync(memoryRoot))
  } catch { /* ignore */ }
  let cleaned = message
  for (const root of candidates) {
    if (!root) continue
    cleaned = cleaned.split(root).join("<memory-root>")
  }
  return cleaned
}

function canonicalPosix(p: string): string {
  return p.replaceAll("\\", "/")
}

function validateInnerRepoPath(inner: string, rawPath: string): string {
  const trimmed = canonicalPosix(inner).replace(/^\/+/, "").replace(/^\.\//, "")
  if (!trimmed || trimmed.includes("\0")) {
    throw new MemoryAuthorityError(`invalid memory path: ${rawPath}`)
  }
  const segments = trimmed.split("/")
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment === ".git") {
      throw new MemoryAuthorityError(`invalid memory path: ${rawPath}`)
    }
  }
  return segments.join("/")
}

function isWithinDir(parent: string, target: string): boolean {
  const rel = relative(parent, target)
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

function extractAbsoluteStorePath(rawPath: string, memoryRoot: string): { store: string; innerPath: string } | undefined {
  const lexical = resolve(rawPath)
  const agentsRoots = new Set<string>([resolve(memoryRoot, "agents")])
  try {
    agentsRoots.add(realpathSync(resolve(memoryRoot, "agents")))
  } catch { /* ignore */ }

  const targetCandidates = [lexical]
  try {
    targetCandidates.push(realpathSync(lexical))
  } catch { /* ignore */ }

  for (const agentsRoot of agentsRoots) {
    for (const candidate of targetCandidates) {
      if (!isWithinDir(agentsRoot, candidate)) continue
      const rel = canonicalPosix(relative(agentsRoot, candidate))
      const match = /^([^/]+)\/repo\/(.+)$/.exec(rel)
      if (match && match[1] && match[2]) {
        return { store: match[1], innerPath: match[2] }
      }
      throw new MemoryAuthorityError(`access denied: memory path '${rawPath}' is outside store repo`)
    }
  }
  return undefined
}

export interface ParsedMemoryReadTarget {
  readonly store: string
  readonly scope: "project" | "user"
  readonly innerPath: string
  readonly canonicalPath: string
}

export function parseMemoryReadTarget(options: {
  readonly rawPath: string
  readonly memoryRoot: string
  readonly allowedProjectStore: string | null
  readonly scope?: "project" | "user"
  readonly allowAbsolute?: boolean
}): ParsedMemoryReadTarget {
  const rawPath = options.rawPath.trim()
  if (!rawPath || rawPath.includes("\0") || rawPath.length > 1024) {
    throw new MemoryAuthorityError("memory_read: path must be a non-empty string")
  }

  let targetStore: string | null = null
  let rawInner: string

  const looksAbsolute = isAbsolute(rawPath) || /^[a-zA-Z]:[\\/]/.test(rawPath) || rawPath.startsWith("\\\\")
  if (looksAbsolute) {
    if (!options.allowAbsolute) {
      throw new MemoryAuthorityError(`access denied: absolute path is not allowed: ${rawPath}`)
    }
    const extracted = extractAbsoluteStorePath(rawPath, options.memoryRoot)
    if (extracted === undefined) {
      throw new MemoryAuthorityError(`access denied: path '${rawPath}' is outside memory stores`)
    }
    targetStore = extracted.store
    rawInner = extracted.innerPath
  } else {
    const posix = canonicalPosix(rawPath).replace(/^\.\//, "")
    if (posix.split("/").includes("..")) {
      throw new MemoryAuthorityError(`access denied: path traversal is not allowed: ${rawPath}`)
    }
    const prefixed = /^([^/]+)\/repo\/(.+)$/.exec(posix)
    if (prefixed && prefixed[1] && prefixed[2]) {
      targetStore = prefixed[1]
      rawInner = prefixed[2]
    } else if (/^([^/]+)\/(?:runtime|store\.json)(?:\/|$)/.test(posix) || /^sharing(?:\/|$)/.test(posix)) {
      throw new MemoryAuthorityError(`access denied: path '${rawPath}' is outside memory repo`)
    } else {
      if (options.scope === "user") {
        targetStore = USER_STORE_ID
      } else {
        if (options.allowedProjectStore === null) {
          throw new MemoryAuthorityError(
            "access denied: no project store is granted for this session; pass scope 'user' or a user.shared/repo/... path",
          )
        }
        targetStore = options.allowedProjectStore
      }
      rawInner = posix
    }
  }

  if (!isValidStoreId(targetStore)) {
    throw new MemoryAuthorityError(`access denied: invalid memory store '${targetStore}'`)
  }

  if (targetStore === USER_STORE_ID) {
    if (options.scope === "project") {
      throw new MemoryAuthorityError(`access denied: '${rawPath}' belongs to ${USER_STORE_ID}, not project scope`)
    }
  } else if (options.allowedProjectStore !== null && targetStore === options.allowedProjectStore) {
    if (options.scope === "user") {
      throw new MemoryAuthorityError(`access denied: '${rawPath}' belongs to project store '${targetStore}', not user scope`)
    }
  } else {
    throw new MemoryAuthorityError(`access denied: store '${targetStore}' is not granted for this session`)
  }

  const innerPath = validateInnerRepoPath(rawInner, rawPath)
  return {
    store: targetStore,
    scope: targetStore === USER_STORE_ID ? "user" : "project",
    innerPath,
    canonicalPath: `${targetStore}/repo/${innerPath}`,
  }
}

export function readLocalAuthorizedMemoryFile(options: {
  readonly memoryRoot: string
  readonly store: string
  readonly innerPath: string
  readonly offset?: number
  readonly limit?: number
  readonly sessionId?: string
  readonly env?: Record<string, string | undefined>
}): MemoryReadResultPayload {
  const canonicalPath = `${options.store}/repo/${options.innerPath}`
  const agentsRoot = resolve(options.memoryRoot, "agents")
  const repoDir = resolve(agentsRoot, options.store, "repo")
  const lexicalTarget = resolve(repoDir, ...options.innerPath.split("/"))
  if (!isWithinDir(repoDir, lexicalTarget)) {
    throw new MemoryAuthorityError(`access denied: '${canonicalPath}' escapes repository root`)
  }

  let realRepo: string
  let realTarget: string
  try {
    realRepo = realpathSync(repoDir)
    realTarget = realpathSync(lexicalTarget)
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      throw new MemoryAuthorityError(`memory file not found: ${canonicalPath}`)
    }
    throw new MemoryAuthorityError(`failed to read memory file: ${canonicalPath}`)
  }

  if (!isWithinDir(realRepo, realTarget)) {
    throw new MemoryAuthorityError(`access denied: '${canonicalPath}' escapes repository root via symlink`)
  }

  const stat = lstatSync(realTarget)
  if (!stat.isFile()) {
    throw new MemoryAuthorityError(`memory path is not a regular file: ${canonicalPath}`)
  }
  if (stat.size > MAX_READ_FILE_BYTES) {
    throw new MemoryAuthorityError(`memory file exceeds maximum readable size: ${canonicalPath}`)
  }

  const rawText = readFileSync(realTarget, "utf8")
  const lines = rawText.length === 0 ? [] : rawText.split(/\r?\n/)
  const totalLines = lines.length
  const rawOffset = options.offset === undefined ? 1 : Math.floor(options.offset)
  const offset = Math.max(1, rawOffset)
  const rawLimit = options.limit === undefined ? MAX_READ_LIMIT : Math.floor(options.limit)
  const limit = Math.max(1, Math.min(MAX_READ_LIMIT, rawLimit))

  const slice = lines.slice(offset - 1, offset - 1 + limit)
  let content = slice.join("\n")
  let truncated = offset - 1 + slice.length < totalLines
  if (Buffer.byteLength(content, "utf8") > MAX_READ_OUTPUT_BYTES) {
    content = Buffer.from(content, "utf8").subarray(0, MAX_READ_OUTPUT_BYTES).toString("utf8")
    truncated = true
  }

  let realAgentsRoot = agentsRoot
  try {
    realAgentsRoot = realpathSync(agentsRoot)
  } catch { /* ignore */ }
  logMemoryOpen(realAgentsRoot, realTarget, options.sessionId ?? "memory-read", {
    ...(options.env === undefined ? {} : { env: options.env }),
  })

  return {
    path: canonicalPath,
    scope: options.store === USER_STORE_ID ? "user" : "project",
    store: options.store,
    content,
    totalLines,
    offset,
    limit: slice.length,
    truncated,
  }
}

export function normalizePathForRemoteMemoryTool(
  rawPath: string,
  memoryRoot: string,
  targetStore: string,
): string {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes("\0")) {
    throw new MemoryAuthorityError(`invalid memory path: ${rawPath}`)
  }
  const looksAbsolute = isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\")
  if (looksAbsolute) {
    const extracted = extractAbsoluteStorePath(trimmed, memoryRoot)
    if (extracted === undefined || extracted.store !== targetStore) {
      throw new MemoryAuthorityError(`access denied: path '${rawPath}' is outside target store '${targetStore}'`)
    }
    return validateInnerRepoPath(extracted.innerPath, rawPath)
  }
  const posix = canonicalPosix(trimmed).replace(/^\.\//, "")
  if (posix.split("/").includes("..")) {
    throw new MemoryAuthorityError(`access denied: path traversal is not allowed: ${rawPath}`)
  }
  const prefixed = /^([^/]+)\/repo\/(.+)$/.exec(posix)
  if (prefixed && prefixed[1] && prefixed[2]) {
    if (prefixed[1] !== targetStore) {
      throw new MemoryAuthorityError(`access denied: path '${rawPath}' targets store '${prefixed[1]}', expected '${targetStore}'`)
    }
    return validateInnerRepoPath(prefixed[2], rawPath)
  }
  return validateInnerRepoPath(posix, rawPath)
}

const PATCH_HEADER_RE = /^(\*\*\* (?:Add File|Update File|Delete File|Move to):\s*)(.+?)(\s*)$/

export function normalizePatchForRemoteMemoryTool(
  patchInput: string,
  memoryRoot: string,
  targetStore: string,
): string {
  const lines = patchInput.split("\n")
  const out = lines.map((line) => {
    const match = PATCH_HEADER_RE.exec(line)
    if (!match || !match[1] || !match[2]) return line
    const normalized = normalizePathForRemoteMemoryTool(match[2], memoryRoot, targetStore)
    return `${match[1]}${normalized}${match[3] ?? ""}`
  })
  return out.join("\n")
}

export function findMatchingProjectRoot(route: ShareRoute, cwd: string): string | undefined {
  let canonicalCwd = resolve(cwd)
  try {
    canonicalCwd = realpathSync.native(cwd)
  } catch { /* ignore */ }
  const sorted = [...route.projects].sort((a, b) => b.cwd.length - a.cwd.length)
  for (const project of sorted) {
    const rel = relative(project.cwd, canonicalCwd)
    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) {
      return project.cwd
    }
  }
  return undefined
}
