// Host-side dispatcher for shared memory operations. Invoked by `rubato memory` on the chosen
// memory host after authenticating the client grant and resolving `store` (pre-authorized host
// project store id, or null for user-only sessions). Executes ONLY validated agent operations
// restricted to `[store, user.shared]` with sanitized returns.

import { isAbsolute, join, resolve } from "node:path"

import {
  MemoryApplyPatchError,
  MemoryPatchHunkError,
  MemoryPatchParseError,
  MemoryToolError,
  USER_STORE_ID,
  buildIdentityPaths,
  runMemoryApplyPatch,
  runMemoryTool,
  userStorePaths,
  type MemoryToolCommit,
  type MemoryToolParams,
} from "@rubato/memory-core"

import {
  executeLocalSearch,
  listLocalIndexedScopes,
  type LocalSearchItem,
} from "../../../../harness/msearch/src/cli.mjs"
import { prepareMemoryEngineSession } from "../components/memory/engine-session"
import {
  MemoryAuthorityError,
  isValidStoreId,
  parseMemoryReadTarget,
  readLocalAuthorizedMemoryFile,
  sanitizeAuthorityError,
  type MemoryReadResultPayload,
} from "../components/memory/shared-authority"
import { MEMORY_UNBOUND_MESSAGE } from "../components/memory/tool-metadata"

export type AuthorityScope = "project" | "user"
export type AuthoritySearchScope = "project" | "user" | "all"
export type AuthorityMemoryCommand =
  | "create"
  | "str_replace"
  | "insert"
  | "delete"
  | "rename"
  | "update_description"

export interface AuthoritySearchOperation {
  readonly op: "search"
  readonly query?: string
  readonly scope?: AuthoritySearchScope
  readonly scopeId?: string
  readonly limit?: number
  readonly json?: boolean
  readonly listScopes?: boolean
}

export interface AuthorityReadOperation {
  readonly op: "read"
  readonly path: string
  readonly scope?: AuthorityScope
  readonly offset?: number
  readonly limit?: number
  readonly sessionId?: string
}

export interface AuthorityMemoryOperation {
  readonly op: "memory"
  readonly command: AuthorityMemoryCommand
  readonly reason: string
  readonly scope?: AuthorityScope
  readonly file_path?: string
  readonly old_path?: string
  readonly new_path?: string
  readonly old_string?: string
  readonly new_string?: string
  readonly insert_line?: number
  readonly insert_text?: string
  readonly description?: string
  readonly file_text?: string
  readonly sessionId?: string
}

export interface AuthorityPatchOperation {
  readonly op: "patch"
  readonly reason: string
  readonly input: string
  readonly scope?: AuthorityScope
  readonly sessionId?: string
}

export type AuthorityOperation =
  | AuthoritySearchOperation
  | AuthorityReadOperation
  | AuthorityMemoryOperation
  | AuthorityPatchOperation

export interface SanitizedSearchHit {
  readonly rel_path: string
  readonly title: string
  readonly section: string
  readonly content: string
  readonly content_preview: string
  readonly score: number
  readonly retrieval_score: number
  readonly record_kind: string
  readonly epistemic: string
  readonly updated_at?: string
  readonly age_days?: number
  readonly mtime?: number
}

export interface AuthoritySearchResponse {
  readonly text: string
  readonly items: readonly SanitizedSearchHit[]
  readonly notice: string | null
  readonly warning?: string
}

export interface AuthorityListScopesResponse {
  readonly scopes: readonly string[]
  readonly current: string | null
  readonly warning?: string
}

export interface AuthorityWriteResponse {
  readonly message: string
  readonly commit?: MemoryToolCommit
}

const VALID_MEMORY_COMMANDS = new Set<AuthorityMemoryCommand>([
  "create",
  "str_replace",
  "insert",
  "delete",
  "rename",
  "update_description",
])
const MAX_QUERY_LENGTH = 4_000
const MAX_REASON_LENGTH = 2_000
const MAX_PATCH_BYTES = 2 * 1024 * 1024
const MAX_SEARCH_LIMIT = 20
const PATCH_PATH_DIRECTIVE_RE = /^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/gm

const NO_STORE_NOTICE = "no_store"
const EMPTY_PROJECT_NOTICE = "empty_project"

export async function runAuthorityOperation(
  memoryRoot: string,
  store: string | null,
  operation: unknown,
): Promise<unknown> {
  if (typeof memoryRoot !== "string" || memoryRoot.trim().length === 0) {
    throw new MemoryAuthorityError("invalid memoryRoot")
  }
  const resolvedRoot = resolve(memoryRoot)
  const authorizedStore = validateAuthorizedStore(store)
  if (!isPlainObject(operation)) {
    throw new MemoryAuthorityError("invalid operation: expected object")
  }

  const op = operation.op
  if (op === "search") return runSearchOperation(resolvedRoot, authorizedStore, operation)
  if (op === "read") return runReadOperation(resolvedRoot, authorizedStore, operation)
  if (op === "memory") return runMemoryWriteOperation(resolvedRoot, authorizedStore, operation)
  if (op === "patch") return runPatchWriteOperation(resolvedRoot, authorizedStore, operation)
  throw new MemoryAuthorityError(`unsupported operation: ${typeof op === "string" ? op : String(op)}`)
}

function validateAuthorizedStore(store: string | null): string | null {
  if (store === null) return null
  if (!isValidStoreId(store) || store === USER_STORE_ID) {
    throw new MemoryAuthorityError("invalid authorized store")
  }
  return store
}

function hostSearchEnv(memoryRoot: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    RUBATO_MEMORY_HOME: memoryRoot,
    MSEARCH_ROOT: join(memoryRoot, "agents"),
    MSEARCH_STATE_DIR: join(memoryRoot, "msearch-state"),
  }
  delete env.MSEARCH_DB
  delete env.ROO_MEMORY_ROOT
  delete env.ROO_STATE_DIR
  return env
}

async function runSearchOperation(
  memoryRoot: string,
  store: string | null,
  op: Record<string, unknown>,
): Promise<AuthoritySearchResponse | AuthorityListScopesResponse> {
  const allowed = new Set<string>([USER_STORE_ID, ...(store === null ? [] : [store])])
  const env = hostSearchEnv(memoryRoot)

  if (op.listScopes === true) {
    const listed = await listLocalIndexedScopes({ env })
    const scopes = listed.scopes.filter((scope) => allowed.has(scope))
    return {
      scopes,
      current: store,
      ...(listed.warning ? { warning: sanitizeAuthorityError(listed.warning, memoryRoot) } : {}),
    }
  }

  if (typeof op.query !== "string") {
    throw new MemoryAuthorityError("search operation requires a string query")
  }
  const query = op.query.trim()
  if (query.length === 0 || query.length > MAX_QUERY_LENGTH) {
    throw new MemoryAuthorityError("search query must be non-empty and within length limits")
  }

  const scope = op.scope === undefined ? "project" : op.scope
  if (scope !== "project" && scope !== "user" && scope !== "all") {
    throw new MemoryAuthorityError(`invalid search scope: ${String(scope)}`)
  }

  let limit: number | undefined
  if (op.limit !== undefined) {
    if (typeof op.limit !== "number" || !Number.isInteger(op.limit) || op.limit < 1 || op.limit > MAX_SEARCH_LIMIT) {
      throw new MemoryAuthorityError(`invalid search limit: ${String(op.limit)}`)
    }
    limit = op.limit
  }

  let scopes: Set<string>
  let explicitScopeId: string | undefined
  if (op.scopeId !== undefined) {
    if (typeof op.scopeId !== "string" || !isValidStoreId(op.scopeId) || !allowed.has(op.scopeId)) {
      throw new MemoryAuthorityError(`access denied: store '${String(op.scopeId)}' is not granted`)
    }
    explicitScopeId = op.scopeId
    scopes = new Set([op.scopeId])
  } else if (scope === "user") {
    scopes = new Set([USER_STORE_ID])
  } else {
    // Both "project" and "all" are strictly restricted to the granted store + user.shared.
    // Never search unrelated host projects.
    scopes = allowed
  }

  const json = op.json === true
  const prelim = await executeLocalSearch({
    query,
    scopes,
    ...(limit === undefined ? {} : { limit }),
    json,
    includeIntents: false,
    env,
    notice: null,
    caller: "shared-authority",
  })

  const notice = scope === "project" && explicitScopeId === undefined
    ? (store === null ? NO_STORE_NOTICE : (prelim.indexedScopes.includes(store) ? null : EMPTY_PROJECT_NOTICE))
    : null

  const items = sanitizeSearchItems(prelim.items, scopes)
  let text = items.length === 0 ? "NO RELEVANT MEMORY" : sanitizeAuthorityError(prelim.text, memoryRoot)
  if (notice === NO_STORE_NOTICE) {
    text = `${text}\n\n(이 폴더에는 프로젝트 기억 저장소가 없어 사용자에 대한 기억만 찾았다. 모든 프로젝트를 보려면 -a.)`
  } else if (notice === EMPTY_PROJECT_NOTICE) {
    text = `${text}\n\n(이 프로젝트에는 아직 색인된 기억이 없어 사용자에 대한 기억만 찾았다. 다른 프로젝트까지 보려면 -a.)`
  }

  return {
    text,
    items,
    notice,
    ...(prelim.warning ? { warning: sanitizeAuthorityError(prelim.warning, memoryRoot) } : {}),
  }
}

function sanitizeSearchItems(items: readonly LocalSearchItem[], scopes: ReadonlySet<string>): SanitizedSearchHit[] {
  const out: SanitizedSearchHit[] = []
  for (const item of items) {
    const rel = typeof item.rel_path === "string" ? item.rel_path.replaceAll("\\", "/") : ""
    const prefix = rel.split("/", 1)[0] ?? ""
    if (!rel || !scopes.has(prefix) || rel.split("/").includes("..")) continue
    out.push({
      rel_path: rel,
      title: typeof item.title === "string" ? item.title : "",
      section: typeof item.section === "string" ? item.section : "",
      content: typeof item.content === "string" ? item.content : "",
      content_preview: typeof item.content_preview === "string" ? item.content_preview : "",
      score: typeof item.score === "number" && Number.isFinite(item.score) ? item.score : 0,
      retrieval_score: typeof item.retrieval_score === "number" && Number.isFinite(item.retrieval_score) ? item.retrieval_score : 0,
      record_kind: typeof item.record_kind === "string" ? item.record_kind : "durable",
      epistemic: typeof item.epistemic === "string" ? item.epistemic : "stated",
      ...(typeof item.updated_at === "string" ? { updated_at: item.updated_at } : {}),
      ...(typeof item.age_days === "number" && Number.isFinite(item.age_days) ? { age_days: item.age_days } : {}),
      ...(typeof item.mtime === "number" && Number.isFinite(item.mtime) ? { mtime: item.mtime } : {}),
    })
  }
  return out
}

function runReadOperation(
  memoryRoot: string,
  store: string | null,
  op: Record<string, unknown>,
): MemoryReadResultPayload {
  if (typeof op.path !== "string") {
    throw new MemoryAuthorityError("read operation requires a string path")
  }
  const scope = validateOptionalScope(op.scope)
  const offset = validateOptionalPositiveInt(op.offset, "offset")
  const limit = validateOptionalPositiveInt(op.limit, "limit")
  const sessionId = validateOptionalSessionId(op.sessionId)

  const parsed = parseMemoryReadTarget({
    rawPath: op.path,
    memoryRoot,
    allowedProjectStore: store,
    ...(scope === undefined ? {} : { scope }),
    allowAbsolute: false,
  })

  return readLocalAuthorizedMemoryFile({
    memoryRoot,
    store: parsed.store,
    innerPath: parsed.innerPath,
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    ...(sessionId === undefined ? { sessionId: "shared-authority" } : { sessionId }),
    env: hostSearchEnv(memoryRoot),
  })
}

async function runMemoryWriteOperation(
  memoryRoot: string,
  store: string | null,
  op: Record<string, unknown>,
): Promise<AuthorityWriteResponse> {
  if (typeof op.command !== "string" || !VALID_MEMORY_COMMANDS.has(op.command as AuthorityMemoryCommand)) {
    throw new MemoryAuthorityError(`invalid memory command: ${String(op.command)}`)
  }
  const command = op.command as AuthorityMemoryCommand
  if (typeof op.reason !== "string" || op.reason.trim().length === 0 || op.reason.length > MAX_REASON_LENGTH) {
    throw new MemoryAuthorityError("memory operation requires a non-empty reason")
  }
  const scope = validateOptionalScope(op.scope) ?? "project"
  const target = resolveWriteTarget(memoryRoot, store, scope, "memory")
  const sessionId = validateOptionalSessionId(op.sessionId)

  const filePath = validateOptionalRelativeRepoPath(op.file_path, "file_path")
  const oldPath = validateOptionalRelativeRepoPath(op.old_path, "old_path")
  const newPath = validateOptionalRelativeRepoPath(op.new_path, "new_path")
  const oldString = validateOptionalString(op.old_string, "old_string")
  const newString = validateOptionalString(op.new_string, "new_string")
  const insertText = validateOptionalString(op.insert_text, "insert_text")
  const description = validateOptionalString(op.description, "description")
  const fileText = validateOptionalString(op.file_text, "file_text")
  const insertLine = validateOptionalPositiveInt(op.insert_line, "insert_line")

  try {
    const session = await prepareMemoryEngineSession(target.id, target.paths)
    const params = {
      command,
      reason: op.reason,
      ...(filePath === undefined ? {} : { file_path: filePath }),
      ...(oldPath === undefined ? {} : { old_path: oldPath }),
      ...(newPath === undefined ? {} : { new_path: newPath }),
      ...(oldString === undefined ? {} : { old_string: oldString }),
      ...(newString === undefined ? {} : { new_string: newString }),
      ...(insertLine === undefined ? {} : { insert_line: insertLine }),
      ...(insertText === undefined ? {} : { insert_text: insertText }),
      ...(description === undefined ? {} : { description }),
      ...(fileText === undefined ? {} : { file_text: fileText }),
      author: session.author,
      ...(sessionId === undefined ? {} : { provenance: { sessionId } }),
    } as MemoryToolParams
    const result = await runMemoryTool({ repo: session.repo, lock: session.lock, params })
    return sanitizeWriteResult(result.message, result.commit, memoryRoot)
  } catch (error) {
    if (error instanceof MemoryToolError || error instanceof MemoryAuthorityError) {
      throw new MemoryAuthorityError(sanitizeAuthorityError(error.message, memoryRoot))
    }
    throw new MemoryAuthorityError(sanitizeAuthorityError(error instanceof Error ? error.message : String(error), memoryRoot))
  }
}

async function runPatchWriteOperation(
  memoryRoot: string,
  store: string | null,
  op: Record<string, unknown>,
): Promise<AuthorityWriteResponse> {
  if (typeof op.reason !== "string" || op.reason.trim().length === 0 || op.reason.length > MAX_REASON_LENGTH) {
    throw new MemoryAuthorityError("patch operation requires a non-empty reason")
  }
  if (typeof op.input !== "string" || op.input.trim().length === 0 || Buffer.byteLength(op.input, "utf8") > MAX_PATCH_BYTES) {
    throw new MemoryAuthorityError("patch operation requires a valid patch input")
  }
  const scope = validateOptionalScope(op.scope) ?? "project"
  const target = resolveWriteTarget(memoryRoot, store, scope, "memory_apply_patch")
  const sessionId = validateOptionalSessionId(op.sessionId)

  validatePatchDirectivePaths(op.input)

  try {
    const session = await prepareMemoryEngineSession(target.id, target.paths)
    const result = await runMemoryApplyPatch({
      repo: session.repo,
      lock: session.lock,
      params: {
        reason: op.reason,
        input: op.input,
        author: session.author,
        ...(sessionId === undefined ? {} : { provenance: { sessionId } }),
      },
    })
    return sanitizeWriteResult(result.message, result.commit, memoryRoot)
  } catch (error) {
    if (
      error instanceof MemoryApplyPatchError
      || error instanceof MemoryPatchParseError
      || error instanceof MemoryPatchHunkError
      || error instanceof MemoryAuthorityError
    ) {
      throw new MemoryAuthorityError(sanitizeAuthorityError(error.message, memoryRoot))
    }
    throw new MemoryAuthorityError(sanitizeAuthorityError(error instanceof Error ? error.message : String(error), memoryRoot))
  }
}

function resolveWriteTarget(
  memoryRoot: string,
  store: string | null,
  scope: AuthorityScope,
  toolName: string,
) {
  if (scope === "user") {
    return { id: USER_STORE_ID, paths: userStorePaths(memoryRoot) }
  }
  if (store === null) {
    throw new MemoryAuthorityError(`${toolName}: ${MEMORY_UNBOUND_MESSAGE}`)
  }
  return { id: store, paths: buildIdentityPaths(memoryRoot, store) }
}

function sanitizeWriteResult(
  message: string,
  commit: MemoryToolCommit | undefined,
  memoryRoot: string,
): AuthorityWriteResponse {
  const sanitizedCommit: MemoryToolCommit | undefined = commit === undefined
    ? undefined
    : {
        sha: commit.sha,
        subject: commit.subject,
        affectedPaths: commit.affectedPaths.filter((p) => !isAbsolute(p) && !p.includes("..")),
      }
  return {
    message: sanitizeAuthorityError(message, memoryRoot),
    ...(sanitizedCommit === undefined ? {} : { commit: sanitizedCommit }),
  }
}

function validateOptionalScope(value: unknown): AuthorityScope | undefined {
  if (value === undefined) return undefined
  if (value === "project" || value === "user") return value
  throw new MemoryAuthorityError(`invalid scope: ${String(value)}`)
}

function validateOptionalPositiveInt(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new MemoryAuthorityError(`invalid ${field}: must be a positive integer`)
  }
  return value
}

function validateOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") {
    throw new MemoryAuthorityError(`invalid ${field}: expected string`)
  }
  return value
}

function validateOptionalSessionId(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 128 || /[\r\n\0]/.test(value)) {
    throw new MemoryAuthorityError("invalid sessionId")
  }
  return value.trim()
}

function validateRelativeRepoPath(raw: string, field: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes("\0") || isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\")) {
    throw new MemoryAuthorityError(`access denied: ${field} must be a relative path inside the memory repo`)
  }
  const posix = trimmed.replaceAll("\\", "/").replace(/^\.\//, "")
  const segments = posix.split("/")
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment === ".git") {
      throw new MemoryAuthorityError(`access denied: invalid ${field} '${raw}'`)
    }
  }
  return segments.join("/")
}

function validateOptionalRelativeRepoPath(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") {
    throw new MemoryAuthorityError(`invalid ${field}: expected string`)
  }
  return validateRelativeRepoPath(value, field)
}

function validatePatchDirectivePaths(patchInput: string): void {
  PATCH_PATH_DIRECTIVE_RE.lastIndex = 0
  let match = PATCH_PATH_DIRECTIVE_RE.exec(patchInput)
  while (match !== null) {
    const rawPath = match[1]
    if (rawPath !== undefined) {
      validateRelativeRepoPath(rawPath, "patch path")
    }
    match = PATCH_PATH_DIRECTIVE_RE.exec(patchInput)
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
