import { dirname } from "node:path"

import { USER_STORE_ID } from "@rubato/memory-core"
import { Type, type Static } from "typebox"

import type { SenpiExtensionAPI } from "../../extension/types"
import type { MemoryIdentityContext } from "./context"
import {
  MemoryAuthorityError,
  getShareRoute,
  parseMemoryReadTarget,
  readLocalAuthorizedMemoryFile,
  sendAuthorityOperation,
  shouldRouteToHost,
  type AuthorityTransport,
  type MemoryReadResultPayload,
} from "./shared-authority"
import {
  MEMORY_READ_DESCRIPTION,
  MEMORY_READ_TOOL_NAME,
  MEMORY_SHARED_SESSION_CHANGED_MESSAGE,
  MEMORY_UNBOUND_MESSAGE,
} from "./tool-metadata"
import { MemoryToolScope, type MemoryContextResolver, type MemoryToolExecutionResult } from "./tools"

export const MemoryReadParams = Type.Object({
  path: Type.String({
    description: "Memory file path from memory_search [path] (e.g. '<store>/repo/file.md' or 'user.shared/repo/file.md'), or a repo-relative path.",
  }),
  scope: Type.Optional(MemoryToolScope),
  offset: Type.Optional(Type.Number({ description: "Optional 1-based line number to start reading from." })),
  limit: Type.Optional(Type.Number({ description: "Optional maximum number of lines to read." })),
})

export type MemoryReadInput = Static<typeof MemoryReadParams>

export interface MemoryReadToolOptions {
  readonly memoryRoot?: string
  readonly resolveCwd?: () => string
  readonly env?: Record<string, string | undefined>
  readonly transport?: AuthorityTransport
  /** True when the active session started under shared client mode. */
  readonly isClientSession?: () => boolean
}

function formatMemoryReadResult(payload: MemoryReadResultPayload): string {
  const header = `[${payload.path}] (lines ${payload.offset}-${payload.offset + Math.max(0, payload.limit - 1)} of ${payload.totalLines}${payload.truncated ? ", truncated" : ""})`
  return payload.content.length > 0 ? `${header}\n${payload.content}` : header
}

function validateRemoteReadPayload(value: unknown): MemoryReadResultPayload {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new MemoryAuthorityError("invalid shared memory read response")
  }
  const record = value as Record<string, unknown>
  if (
    typeof record.path !== "string"
    || (record.scope !== "project" && record.scope !== "user")
    || typeof record.store !== "string"
    || typeof record.content !== "string"
    || typeof record.totalLines !== "number"
    || typeof record.offset !== "number"
    || typeof record.limit !== "number"
    || typeof record.truncated !== "boolean"
  ) {
    throw new MemoryAuthorityError("invalid shared memory read response")
  }
  return {
    path: record.path,
    scope: record.scope,
    store: record.store,
    content: record.content,
    totalLines: record.totalLines,
    offset: record.offset,
    limit: record.limit,
    truncated: record.truncated,
  }
}

export function createMemoryReadTool(
  resolveContext: MemoryContextResolver,
  options: MemoryReadToolOptions = {},
) {
  const resolveCwd = options.resolveCwd ?? (() => process.cwd())
  return {
    name: MEMORY_READ_TOOL_NAME,
    label: "Memory Read",
    description: MEMORY_READ_DESCRIPTION,
    exposure: "direct" as const,
    promptSnippet: "memory_read - read a matched Rubato memory file by [path] or repo-relative path (works across local and shared-host memory)",
    promptGuidelines: [
      "After memory_search returns a [path] line, read the full file with memory_read before relying on a snippet.",
    ],
    parameters: MemoryReadParams,
    async execute(_toolCallId: string, params: MemoryReadInput): Promise<MemoryToolExecutionResult> {
      const context = resolveContext()
      const memoryRoot = options.memoryRoot ?? (context === undefined ? undefined : dirname(dirname(context.identityPaths.root)))
      if (memoryRoot === undefined) {
        return errorResult(`${MEMORY_READ_TOOL_NAME}: ${MEMORY_UNBOUND_MESSAGE}`)
      }
      const cwd = resolveCwd()

      let route
      try {
        route = getShareRoute(memoryRoot, cwd, options.transport)
      } catch (error) {
        return errorResult(`${MEMORY_READ_TOOL_NAME}: ${error instanceof Error ? error.message : String(error)}`)
      }

      // If this session bound to a remote shared store at session_start, never fall back to a
      // local store of the same name when the work location changes mid-session.
      const remoteBindingStillValid = context?.remoteShared === true
        && route?.mode === "client"
        && route.project === context.identity
      if (context?.remoteShared === true && !remoteBindingStillValid) {
        // While another project is still linked, user.shared
        // may still be read from host if explicitly targeted; project reads and stopped-sharing fail closed.
        const explicitlyUserTarget = params.scope === "user"
          || params.path.trim().replaceAll("\\", "/").replace(/^\.\//, "").startsWith(`${USER_STORE_ID}/repo/`)
        if (route?.mode !== "client" || !explicitlyUserTarget) {
          return errorResult(`${MEMORY_READ_TOOL_NAME}: ${MEMORY_SHARED_SESSION_CHANGED_MESSAGE}`)
        }
      }
      if (options.isClientSession?.() === true && route?.mode !== "client") {
        const explicitlyUserTarget = params.scope === "user"
          || params.path.trim().replaceAll("\\", "/").replace(/^\.\//, "").startsWith(`${USER_STORE_ID}/repo/`)
        if (explicitlyUserTarget) {
          return errorResult(`${MEMORY_READ_TOOL_NAME}: ${MEMORY_SHARED_SESSION_CHANGED_MESSAGE}`)
        }
      }

      const localContextStore = context?.remoteShared === true ? null : (context?.identity ?? null)
      const allowedProjectStore = route?.mode === "client"
        ? (route.project ?? localContextStore)
        : (route?.mode === "host" && route.project !== undefined ? route.project : localContextStore)

      let parsed
      try {
        parsed = parseMemoryReadTarget({
          rawPath: params.path,
          memoryRoot,
          allowedProjectStore,
          ...(params.scope === undefined ? {} : { scope: params.scope }),
          allowAbsolute: true,
        })
      } catch (error) {
        return errorResult(`${MEMORY_READ_TOOL_NAME}: ${error instanceof Error ? error.message : String(error)}`)
      }

      if (shouldRouteToHost(route, parsed.scope)) {
        try {
          const raw = await sendAuthorityOperation(
            memoryRoot,
            cwd,
            {
              op: "read",
              path: parsed.canonicalPath,
              scope: parsed.scope,
              ...(params.offset === undefined ? {} : { offset: params.offset }),
              ...(params.limit === undefined ? {} : { limit: params.limit }),
            },
            options.transport,
          )
          const payload = validateRemoteReadPayload(raw)
          const message = formatMemoryReadResult(payload)
          return { content: [{ type: "text", text: message }], details: { message } }
        } catch (error) {
          return errorResult(`${MEMORY_READ_TOOL_NAME}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }

      try {
        const payload = readLocalAuthorizedMemoryFile({
          memoryRoot,
          store: parsed.store,
          innerPath: parsed.innerPath,
          ...(params.offset === undefined ? {} : { offset: params.offset }),
          ...(params.limit === undefined ? {} : { limit: params.limit }),
          ...(options.env === undefined ? {} : { env: options.env }),
        })
        const message = formatMemoryReadResult(payload)
        return { content: [{ type: "text", text: message }], details: { message } }
      } catch (error) {
        if (error instanceof MemoryAuthorityError) {
          return errorResult(`${MEMORY_READ_TOOL_NAME}: ${error.message}`)
        }
        throw error
      }
    },
  }
}

export function registerMemoryReadTool(
  pi: Pick<SenpiExtensionAPI, "registerTool">,
  resolveContext: MemoryContextResolver,
  options: MemoryReadToolOptions = {},
): void {
  pi.registerTool({ ...createMemoryReadTool(resolveContext, options) })
}

function errorResult(message: string): MemoryToolExecutionResult {
  return { content: [{ type: "text", text: message }], details: { message }, isError: true }
}
