import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent"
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
  type MemoryToolProvenance,
} from "@rubato/memory-core"
import { Type, type Static, type TSchema } from "typebox"

import { prepareMemoryEngineSession } from "./engine-session"
import {
  MemoryAuthorityError,
  getShareRoute,
  normalizePatchForRemoteMemoryTool,
  normalizePathForRemoteMemoryTool,
  sendAuthorityOperation,
  shouldRouteToHost,
  type AuthorityTransport,
} from "./shared-authority"

import type { SenpiExtensionAPI } from "../../extension/types"
import type { MemoryIdentityContext } from "./context"

import {
  MEMORY_APPLY_PATCH_DESCRIPTION,
  MEMORY_APPLY_PATCH_TOOL_NAME,
  MEMORY_MCP_SERVER_NAME,
  MEMORY_SHARED_SESSION_CHANGED_MESSAGE,
  MEMORY_TOOL_DESCRIPTION,
  MEMORY_TOOL_NAME,
  MEMORY_UNBOUND_MESSAGE,
} from "./tool-metadata"

export { MEMORY_APPLY_PATCH_TOOL_NAME, MEMORY_MCP_SERVER_NAME, MEMORY_TOOL_NAME }

declare const RUBATO_MEMORY_MCP_BUNDLE: string | undefined

function memoryMcpBundleName(): string {
  return typeof RUBATO_MEMORY_MCP_BUNDLE !== "undefined" ? RUBATO_MEMORY_MCP_BUNDLE : "rubato-memory-mcp.js"
}

export const MemoryToolScope = Type.Union([
  Type.Literal("project"),
  Type.Literal("user"),
], {
  description: "Target memory store: \"project\" (default, this project's memory) or \"user\" (shared user memory, when the user explicitly asks to record a cross-project fact or preference).",
})

export const MemoryToolParams = Type.Object({
  command: Type.Union([
    Type.Literal("create"),
    Type.Literal("str_replace"),
    Type.Literal("insert"),
    Type.Literal("delete"),
    Type.Literal("rename"),
    Type.Literal("update_description"),
  ], { description: "The memory operation to perform." }),
  reason: Type.String({ description: "Git commit message recorded for this memory change." }),
  scope: Type.Optional(MemoryToolScope),
  file_path: Type.Optional(Type.String({ description: "Target memory file: relative to the memory repo, or absolute inside it. Required by create, str_replace, insert, delete, and update_description." })),
  old_path: Type.Optional(Type.String({ description: "Current path of the memory file. Required by rename." })),
  new_path: Type.Optional(Type.String({ description: "Destination path of the memory file. Required by rename." })),
  old_string: Type.Optional(Type.String({ description: "Exact text to replace. Required by str_replace." })),
  new_string: Type.Optional(Type.String({ description: "Replacement text. Required by str_replace." })),
  insert_line: Type.Optional(Type.Number({ description: "1-based line number at which to insert text. Required by insert." })),
  insert_text: Type.Optional(Type.String({ description: "Text to insert. Required by insert." })),
  description: Type.Optional(Type.String({ description: "Frontmatter description of the memory block. Required by create and update_description." })),
  file_text: Type.Optional(Type.String({ description: "Initial body text for create." })),
})

export const MemoryApplyPatchParams = Type.Object({
  reason: Type.String({ description: "Git commit message recorded for this memory change." }),
  input: Type.String({ description: "Patch text in the standard apply_patch format (*** Begin Patch ... *** End Patch)." }),
  scope: Type.Optional(MemoryToolScope),
})

export interface MemoryToolResultDetails {
  readonly message: string
}

// The agent loop honors an inline `isError` on the returned result (senpi builtin tool convention);
// the base AgentToolResult type does not declare it, so it is intersected on here.
export type MemoryToolExecutionResult = AgentToolResult<MemoryToolResultDetails> & { readonly isError?: boolean }

export type MemoryToolDefinition<TParams extends TSchema> = Omit<ToolDefinition<TParams, MemoryToolResultDetails>, "execute"> & {
  readonly execute: (toolCallId: string, params: Static<TParams>) => Promise<MemoryToolExecutionResult>
}

export interface MemoryToolsOptions {
  /** Memory root directory; enables scope="user" even in sessions without a bound project store. */
  readonly memoryRoot?: string
  /** Working directory for shared-memory route resolution. */
  readonly resolveCwd?: () => string
  /** Optional authority transport overrides for tests. */
  readonly transport?: AuthorityTransport
  /** Writer-lock wait budget before contention is reported; defaults to 5000ms. */
  readonly lockWaitTimeoutMs?: number
  /** Writer-lock retry cadence while waiting; defaults to the memory-core default (25ms). */
  readonly lockRetryDelayMs?: number
  /** Invoked once after each successful commit, never on errors. */
  readonly onCommit?: (commit: MemoryToolCommit) => void
}

export type MemoryContextResolver = () => MemoryIdentityContext | undefined

export function createMemoryTools(
  resolveContext: MemoryContextResolver,
  options: MemoryToolsOptions = {},
): readonly [MemoryToolDefinition<typeof MemoryToolParams>, MemoryToolDefinition<typeof MemoryApplyPatchParams>] {
  return [createMemoryTool(resolveContext, options), createMemoryApplyPatchTool(resolveContext, options)]
}

// Registration is cheap and always available; ACTIVATION is gated at execute time through the
// resolver (the session_start binding seam), so a stale invocation in an unbound session returns
// an actionable initialization error instead of failing to find the tool.
export function registerMemoryTools(
  pi: SenpiExtensionAPI,
  resolveContext: MemoryContextResolver,
  options: MemoryToolsOptions = {},
): void {
  for (const tool of createMemoryTools(resolveContext, options)) pi.registerTool({ ...tool })
}

export interface MemoryToolSurfaceOptions extends MemoryToolsOptions {
  readonly exposure?: "direct" | "search"
}

// Direct registration is the DEFAULT surface: an extension-declared MCP server that fails to start
// (as shipped in 5.0.0-beta.3, where the declaration missing `enabled: true` resolved as state
// "disabled") removes memory entirely. The search exposure stays available as an explicit opt-in
// (memory.tool_exposure: "search") and must declare enabled: true so senpi actually starts it;
// hosts without registerMcpServer fall back to direct registration even when opted in.
export function registerMemoryToolSurface(
  pi: SenpiExtensionAPI,
  resolveContext: MemoryContextResolver,
  options: MemoryToolSurfaceOptions = {},
): void {
  if (options.exposure === "search" && typeof pi.registerMcpServer === "function") {
    pi.registerMcpServer(MEMORY_MCP_SERVER_NAME, {
      command: process.execPath,
      args: [join(dirname(fileURLToPath(import.meta.url)), memoryMcpBundleName())],
      exposure: "search",
      enabled: true,
    })
    return
  }
  registerMemoryTools(pi, resolveContext, options)
}

function createMemoryTool(
  resolveContext: MemoryContextResolver,
  options: MemoryToolsOptions,
): MemoryToolDefinition<typeof MemoryToolParams> {
  return {
    name: MEMORY_TOOL_NAME,
    label: "Memory",
    description: MEMORY_TOOL_DESCRIPTION,
    promptSnippet: "memory - edit Rubato memory files (create/str_replace/insert/delete/rename/update_description); auto-commits each change",
    promptGuidelines: [
      "Read Skill(memory-discipline) before writing memory. Write when a thread of work closes, only the why git cannot answer, one current answer per file; not saving is a valid outcome.",
    ],
    parameters: MemoryToolParams,
    executionMode: "sequential",
    execute: async (_toolCallId, params) => {
      const context = resolveContext()
      const { scope, ...toolParams } = params
      const requestedScope: "project" | "user" = scope === "user" ? "user" : "project"
      const memoryRoot = resolveEffectiveMemoryRoot(context, options)
      const cwd = options.resolveCwd?.() ?? context?.root ?? process.cwd()

      let route
      if (memoryRoot !== undefined) {
        try {
          route = getShareRoute(memoryRoot, cwd, options.transport)
        } catch (error) {
          return errorResult(error instanceof Error ? error.message : String(error))
        }
      }

      if (memoryRoot !== undefined && shouldRouteToHost(route, requestedScope)) {
        if (requestedScope === "project" && context?.remoteShared === true && route?.project !== context.identity) {
          return errorResult(`${MEMORY_TOOL_NAME}: ${MEMORY_SHARED_SESSION_CHANGED_MESSAGE}`)
        }
        try {
          const targetStore = requestedScope === "user" ? USER_STORE_ID : route?.project
          if (!targetStore) return errorResult(`${MEMORY_TOOL_NAME}: ${MEMORY_UNBOUND_MESSAGE}`)
          const provenance = readToolProvenance(toolParams)
          const operation: Record<string, unknown> = {
            op: "memory",
            command: toolParams.command,
            reason: toolParams.reason,
            scope: requestedScope,
            ...(toolParams.file_path === undefined ? {} : { file_path: normalizePathForRemoteMemoryTool(toolParams.file_path, memoryRoot, targetStore) }),
            ...(toolParams.old_path === undefined ? {} : { old_path: normalizePathForRemoteMemoryTool(toolParams.old_path, memoryRoot, targetStore) }),
            ...(toolParams.new_path === undefined ? {} : { new_path: normalizePathForRemoteMemoryTool(toolParams.new_path, memoryRoot, targetStore) }),
            ...(toolParams.old_string === undefined ? {} : { old_string: toolParams.old_string }),
            ...(toolParams.new_string === undefined ? {} : { new_string: toolParams.new_string }),
            ...(toolParams.insert_line === undefined ? {} : { insert_line: toolParams.insert_line }),
            ...(toolParams.insert_text === undefined ? {} : { insert_text: toolParams.insert_text }),
            ...(toolParams.description === undefined ? {} : { description: toolParams.description }),
            ...(toolParams.file_text === undefined ? {} : { file_text: toolParams.file_text }),
            ...(provenance === undefined ? {} : { sessionId: provenance.sessionId }),
          }
          const raw = await sendAuthorityOperation(memoryRoot, cwd, operation, options.transport)
          const remote = parseRemoteWriteResult(raw)
          if (remote.commit !== undefined) options.onCommit?.(remote.commit)
          return okResult(remote.message)
        } catch (error) {
          return errorResult(error instanceof Error ? error.message : String(error))
        }
      }

      // Do not switch to a local store if the project was unlinked mid-session.
      if (context?.remoteShared === true) {
        return errorResult(`${MEMORY_TOOL_NAME}: ${MEMORY_SHARED_SESSION_CHANGED_MESSAGE}`)
      }

      const target = resolveEngineTarget(scope, context, options, route?.mode === "host" ? route.project : undefined)
      if (target === undefined) return errorResult(`${MEMORY_TOOL_NAME}: ${MEMORY_UNBOUND_MESSAGE}`)
      try {
        const { repo, lock, author } = await prepareEngine(target, options)
        const provenance = readToolProvenance(toolParams)
        const result = await runMemoryTool({
          repo,
          lock,
          params: { ...toolParams, author, ...(provenance === undefined ? {} : { provenance }) },
        })
        if (result.commit !== undefined) options.onCommit?.(result.commit)
        return okResult(result.message)
      } catch (error) {
        if (error instanceof MemoryToolError) return errorResult(error.message)
        throw error
      }
    },
  }
}

function createMemoryApplyPatchTool(
  resolveContext: MemoryContextResolver,
  options: MemoryToolsOptions,
): MemoryToolDefinition<typeof MemoryApplyPatchParams> {
  return {
    name: MEMORY_APPLY_PATCH_TOOL_NAME,
    label: "Memory Apply Patch",
    description: MEMORY_APPLY_PATCH_DESCRIPTION,
    promptSnippet: "memory_apply_patch - apply a codex-style patch to Rubato memory files; auto-commits the change",
    promptGuidelines: [
      "Use memory_apply_patch for multi-file or multi-hunk memory edits; prefer the memory tool for single-block changes.",
      "Patches may only target paths inside the memory repo, and read_only memory files cannot be modified.",
    ],
    parameters: MemoryApplyPatchParams,
    executionMode: "sequential",
    execute: async (_toolCallId, params) => {
      const context = resolveContext()
      const { scope, ...patchParams } = params
      const requestedScope: "project" | "user" = scope === "user" ? "user" : "project"
      const memoryRoot = resolveEffectiveMemoryRoot(context, options)
      const cwd = options.resolveCwd?.() ?? context?.root ?? process.cwd()

      let route
      if (memoryRoot !== undefined) {
        try {
          route = getShareRoute(memoryRoot, cwd, options.transport)
        } catch (error) {
          return errorResult(error instanceof Error ? error.message : String(error))
        }
      }

      if (memoryRoot !== undefined && shouldRouteToHost(route, requestedScope)) {
        if (requestedScope === "project" && context?.remoteShared === true && route?.project !== context.identity) {
          return errorResult(`${MEMORY_APPLY_PATCH_TOOL_NAME}: ${MEMORY_SHARED_SESSION_CHANGED_MESSAGE}`)
        }
        try {
          const targetStore = requestedScope === "user" ? USER_STORE_ID : route?.project
          if (!targetStore) return errorResult(`${MEMORY_APPLY_PATCH_TOOL_NAME}: ${MEMORY_UNBOUND_MESSAGE}`)
          const provenance = readToolProvenance(patchParams)
          const normalizedInput = normalizePatchForRemoteMemoryTool(patchParams.input, memoryRoot, targetStore)
          const raw = await sendAuthorityOperation(
            memoryRoot,
            cwd,
            {
              op: "patch",
              reason: patchParams.reason,
              input: normalizedInput,
              scope: requestedScope,
              ...(provenance === undefined ? {} : { sessionId: provenance.sessionId }),
            },
            options.transport,
          )
          const remote = parseRemoteWriteResult(raw)
          if (remote.commit !== undefined) options.onCommit?.(remote.commit)
          return okResult(remote.message)
        } catch (error) {
          return errorResult(error instanceof Error ? error.message : String(error))
        }
      }

      // Do not switch to a local store if the project was unlinked mid-session.
      if (context?.remoteShared === true) {
        return errorResult(`${MEMORY_APPLY_PATCH_TOOL_NAME}: ${MEMORY_SHARED_SESSION_CHANGED_MESSAGE}`)
      }

      const target = resolveEngineTarget(scope, context, options, route?.mode === "host" ? route.project : undefined)
      if (target === undefined) return errorResult(`${MEMORY_APPLY_PATCH_TOOL_NAME}: ${MEMORY_UNBOUND_MESSAGE}`)
      try {
        const { repo, lock, author } = await prepareEngine(target, options)
        const provenance = readToolProvenance(patchParams)
        const result = await runMemoryApplyPatch({
          repo,
          lock,
          params: { ...patchParams, author, ...(provenance === undefined ? {} : { provenance }) },
        })
        if (result.commit !== undefined) options.onCommit?.(result.commit)
        return okResult(result.message)
      } catch (error) {
        if (
          error instanceof MemoryApplyPatchError
          || error instanceof MemoryPatchParseError
          || error instanceof MemoryPatchHunkError
        ) {
          return errorResult(error.message)
        }
        throw error
      }
    },
  }
}

type EngineTarget =
  | { readonly kind: "project"; readonly context: MemoryIdentityContext }
  | { readonly kind: "host-project"; readonly memoryRoot: string; readonly identity: string; readonly root?: string }
  | { readonly kind: "user"; readonly memoryRoot: string }

function resolveEffectiveMemoryRoot(
  context: MemoryIdentityContext | undefined,
  options: MemoryToolsOptions,
): string | undefined {
  return options.memoryRoot ?? (context === undefined ? undefined : dirname(dirname(context.identityPaths.root)))
}

function resolveEngineTarget(
  scope: "project" | "user" | undefined,
  context: MemoryIdentityContext | undefined,
  options: MemoryToolsOptions,
  hostMappedProject?: string,
): EngineTarget | undefined {
  if (scope === "user") {
    const memoryRoot = resolveEffectiveMemoryRoot(context, options)
    return memoryRoot === undefined ? undefined : { kind: "user", memoryRoot }
  }
  // Host mapped project always wins over a stale local session context.
  if (hostMappedProject !== undefined) {
    const memoryRoot = resolveEffectiveMemoryRoot(context, options)
    if (memoryRoot !== undefined) {
      if (context !== undefined && !context.remoteShared && context.identity === hostMappedProject) {
        return { kind: "project", context }
      }
      return { kind: "host-project", memoryRoot, identity: hostMappedProject, root: options.resolveCwd?.() }
    }
  }
  if (context !== undefined && !context.remoteShared) return { kind: "project", context }
  return undefined
}

async function prepareEngine(target: EngineTarget, options: MemoryToolsOptions) {
  if (target.kind === "user") {
    return prepareMemoryEngineSession(USER_STORE_ID, userStorePaths(target.memoryRoot), options)
  }
  if (target.kind === "host-project") {
    return prepareMemoryEngineSession(target.identity, buildIdentityPaths(target.memoryRoot, target.identity), {
      ...options,
      origin: target.root === undefined ? {} : { root: target.root, home: false },
    })
  }
  return prepareMemoryEngineSession(target.context.identity, target.context.identityPaths, {
    ...options,
    origin: {
      ...(target.context.root === undefined ? {} : { root: target.context.root }),
      home: target.context.home === true,
    },
  })
}

function parseRemoteWriteResult(value: unknown): { readonly message: string; readonly commit?: MemoryToolCommit } {
  if (!isRecord(value) || typeof value.message !== "string") {
    throw new MemoryAuthorityError("invalid shared memory write response")
  }
  let commit: MemoryToolCommit | undefined
  if (isRecord(value.commit) && typeof value.commit.sha === "string" && typeof value.commit.subject === "string") {
    const affectedPaths = Array.isArray(value.commit.affectedPaths)
      ? value.commit.affectedPaths.filter((p): p is string => typeof p === "string")
      : []
    commit = { sha: value.commit.sha, subject: value.commit.subject, affectedPaths }
  }
  return { message: value.message, ...(commit === undefined ? {} : { commit }) }
}

function readToolProvenance(value: unknown): MemoryToolProvenance | undefined {
  if (!isRecord(value) || !isRecord(value.provenance)) return undefined
  const provenance = value.provenance
  if (typeof provenance.sessionId !== "string" || provenance.sessionId.length === 0) return undefined
  return { sessionId: provenance.sessionId }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function okResult(message: string): MemoryToolExecutionResult {
  return { content: [{ type: "text", text: message }], details: { message } }
}

function errorResult(message: string): MemoryToolExecutionResult {
  return { content: [{ type: "text", text: message }], details: { message }, isError: true }
}
