#!/usr/bin/env node
// Standalone stdio MCP server exposing the Rubato memory tools. The senpi extension registers this server
// with exposure "search" so the tools surface through the tool_search catalog instead of occupying
// the always-on tool set. It runs under plain Node with no engine runtime: the extension's tool_call
// bridge injects the session's bound store. A call without it comes from a folder that names no store.

import { dirname, resolve } from "node:path"
import type { Readable, Writable } from "node:stream"
import { pathToFileURL } from "node:url"

import {
  errorResponse,
  isPlainRecord,
  jsonRpcId,
  runJsonRpcStdioServer,
  successResponse,
  type JsonRpcResponse,
} from "@rubato/mcp-stdio-core"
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
  type MemoryToolParams,
} from "@rubato/memory-core"

import { prepareMemoryEngineSession } from "../components/memory/engine-session"
import {
  MemoryAuthorityError,
  getShareRoute,
  normalizePatchForRemoteMemoryTool,
  normalizePathForRemoteMemoryTool,
  sendAuthorityOperation,
  shouldRouteToHost,
  type AuthorityTransport,
} from "../components/memory/shared-authority"
import {
  MEMORY_APPLY_PATCH_DESCRIPTION,
  MEMORY_APPLY_PATCH_TOOL_NAME,
  MEMORY_SHARED_SESSION_CHANGED_MESSAGE,
  MEMORY_TOOL_DESCRIPTION,
  MEMORY_TOOL_NAME,
  MEMORY_UNBOUND_MESSAGE,
} from "../components/memory/tool-metadata"

const SERVER_NAME = "rubato-memory"
const SERVER_VERSION = "0.1.0"

const MEMORY_INPUT_SCHEMA = {
  type: "object",
  properties: {
    command: {
      type: "string",
      enum: ["create", "str_replace", "insert", "delete", "rename", "update_description"],
      description: "The memory operation to perform.",
    },
    reason: { type: "string", description: "Git commit message recorded for this memory change." },
    scope: {
      type: "string",
      enum: ["project", "user"],
      description: "Target memory store: \"project\" (default, this project's memory) or \"user\" (shared user memory, when the user explicitly asks to record a cross-project fact or preference).",
    },
    file_path: { type: "string", description: "Target memory file: relative to the memory repo, or absolute inside it. Required by create, str_replace, insert, delete, and update_description." },
    old_path: { type: "string", description: "Current path of the memory file. Required by rename." },
    new_path: { type: "string", description: "Destination path of the memory file. Required by rename." },
    old_string: { type: "string", description: "Exact text to replace. Required by str_replace." },
    new_string: { type: "string", description: "Replacement text. Required by str_replace." },
    insert_line: { type: "number", description: "1-based line number at which to insert text. Required by insert." },
    insert_text: { type: "string", description: "Text to insert. Required by insert." },
    description: { type: "string", description: "Frontmatter description of the memory block. Required by create and update_description." },
    file_text: { type: "string", description: "Initial body text for create." },
  },
  required: ["command", "reason"],
  additionalProperties: false,
} as const

const APPLY_PATCH_INPUT_SCHEMA = {
  type: "object",
  properties: {
    reason: { type: "string", description: "Git commit message recorded for this memory change." },
    input: { type: "string", description: "Patch text in the standard apply_patch format (*** Begin Patch ... *** End Patch)." },
    scope: {
      type: "string",
      enum: ["project", "user"],
      description: "Target memory store: \"project\" (default, this project's memory) or \"user\" (shared user memory, when the user explicitly asks to record a cross-project fact or preference).",
    },
  },
  required: ["reason", "input"],
  additionalProperties: false,
} as const

const TOOLS = [
  { name: MEMORY_TOOL_NAME, description: MEMORY_TOOL_DESCRIPTION, inputSchema: MEMORY_INPUT_SCHEMA },
  { name: MEMORY_APPLY_PATCH_TOOL_NAME, description: MEMORY_APPLY_PATCH_DESCRIPTION, inputSchema: APPLY_PATCH_INPUT_SCHEMA },
]

export async function handleMemoryMcpRequest(
  input: unknown,
  transport?: AuthorityTransport,
): Promise<JsonRpcResponse | undefined> {
  if (!isPlainRecord(input)) return errorResponse(null, -32600, "Invalid Request")
  const id = jsonRpcId(input["id"])
  const method = typeof input["method"] === "string" ? input["method"] : null

  if (method === "initialize") {
    return successResponse(id, {
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      protocolVersion: readProtocolVersion(input) ?? "2024-11-05",
    })
  }
  if (method === "tools/list") return successResponse(id, { tools: TOOLS })
  if (method === "notifications/initialized") return undefined

  if (method === "tools/call") {
    const params = isPlainRecord(input["params"]) ? input["params"] : {}
    const name = typeof params["name"] === "string" ? params["name"] : ""
    const args = isPlainRecord(params["arguments"]) ? params["arguments"] : {}
    return callMemoryTool(id, name, args, transport)
  }

  return errorResponse(id, -32601, "Method not found")
}

async function callMemoryTool(
  id: string | number | null,
  name: string,
  args: Record<string, unknown>,
  transport?: AuthorityTransport,
): Promise<JsonRpcResponse> {
  if (name !== MEMORY_TOOL_NAME && name !== MEMORY_APPLY_PATCH_TOOL_NAME) {
    return toolText(id, `Unknown ${SERVER_NAME} tool: ${name}`, true)
  }
  try {
    const provenance = readMcpProvenance(args)
    if (provenance === undefined) return toolText(id, `${name}: ${MEMORY_UNBOUND_MESSAGE}`, true)
    const memoryRoot = dirname(dirname(dirname(provenance.repoPath)))
    const cwd = provenance.cwd ?? provenance.root ?? process.cwd()
    const isUserScope = args.scope === "user" || provenance.identityId === USER_STORE_ID
    const requestedScope: "project" | "user" = isUserScope ? "user" : "project"

    const route = getShareRoute(memoryRoot, cwd, transport)
    // Never let a stale remote-client provenance fall through to a local store of the same name
    // if sharing stopped or the project link changed mid-session.
    if (provenance.remoteShared) {
      const stillValidRemote = isUserScope
        ? route?.mode === "client"
        : route?.mode === "client" && route.project === provenance.identityId
      if (!stillValidRemote) {
        return toolText(id, `${name}: ${MEMORY_SHARED_SESSION_CHANGED_MESSAGE}`, true)
      }
    }
    if (shouldRouteToHost(route, requestedScope)) {
      const targetStore = isUserScope ? USER_STORE_ID : route?.project
      if (!targetStore) return toolText(id, `${name}: ${MEMORY_UNBOUND_MESSAGE}`, true)
      if (name === MEMORY_TOOL_NAME) {
        const operation: Record<string, unknown> = {
          op: "memory",
          command: args.command,
          reason: args.reason,
          scope: requestedScope,
          ...(typeof args.file_path === "string" ? { file_path: normalizePathForRemoteMemoryTool(args.file_path, memoryRoot, targetStore) } : {}),
          ...(typeof args.old_path === "string" ? { old_path: normalizePathForRemoteMemoryTool(args.old_path, memoryRoot, targetStore) } : {}),
          ...(typeof args.new_path === "string" ? { new_path: normalizePathForRemoteMemoryTool(args.new_path, memoryRoot, targetStore) } : {}),
          ...(typeof args.old_string === "string" ? { old_string: args.old_string } : {}),
          ...(typeof args.new_string === "string" ? { new_string: args.new_string } : {}),
          ...(typeof args.insert_line === "number" ? { insert_line: args.insert_line } : {}),
          ...(typeof args.insert_text === "string" ? { insert_text: args.insert_text } : {}),
          ...(typeof args.description === "string" ? { description: args.description } : {}),
          ...(typeof args.file_text === "string" ? { file_text: args.file_text } : {}),
          sessionId: provenance.sessionId,
        }
        const raw = await sendAuthorityOperation(memoryRoot, cwd, operation, transport)
        const message = isPlainRecord(raw) && typeof raw.message === "string" ? raw.message : ""
        if (!message) throw new MemoryAuthorityError("invalid shared memory write response")
        return toolText(id, message)
      }
      const rawInput = typeof args.input === "string" ? args.input : ""
      const normalizedInput = normalizePatchForRemoteMemoryTool(rawInput, memoryRoot, targetStore)
      const raw = await sendAuthorityOperation(
        memoryRoot,
        cwd,
        {
          op: "patch",
          reason: typeof args.reason === "string" ? args.reason : "",
          input: normalizedInput,
          scope: requestedScope,
          sessionId: provenance.sessionId,
        },
        transport,
      )
      const message = isPlainRecord(raw) && typeof raw.message === "string" ? raw.message : ""
      if (!message) throw new MemoryAuthorityError("invalid shared memory write response")
      return toolText(id, message)
    }

    const localProjectId = route?.mode === "host" && route.project !== undefined ? route.project : provenance.identityId
    const identity = isUserScope
      ? { id: USER_STORE_ID, paths: userStorePaths(memoryRoot) }
      : { id: localProjectId, paths: buildIdentityPaths(memoryRoot, localProjectId) }
    const session = await prepareMemoryEngineSession(
      identity.id,
      identity.paths,
      isUserScope
        ? {}
        : { origin: { ...(provenance.root === undefined ? {} : { root: provenance.root }), home: provenance.home } },
    )
    const toolProvenance = { sessionId: provenance.sessionId }
    if (name === MEMORY_TOOL_NAME) {
      // Field-level validation lives in runMemoryTool's required() guards, so the MCP argument record
      // is asserted straight into the core param shape rather than re-validated here.
      const { scope: _scope, ...toolArgs } = args
      const params = {
        ...toolArgs,
        author: session.author,
        provenance: toolProvenance,
      } as MemoryToolParams
      const result = await runMemoryTool({ repo: session.repo, lock: session.lock, params })
      return toolText(id, result.message)
    }
    const result = await runMemoryApplyPatch({
      repo: session.repo,
      lock: session.lock,
      params: {
        reason: typeof args.reason === "string" ? args.reason : "",
        input: typeof args.input === "string" ? args.input : "",
        author: session.author,
        provenance: toolProvenance,
      },
    })
    return toolText(id, result.message)
  } catch (error) {
    if (
      error instanceof MemoryToolError
      || error instanceof MemoryApplyPatchError
      || error instanceof MemoryPatchParseError
      || error instanceof MemoryPatchHunkError
      || error instanceof MemoryAuthorityError
    ) {
      return toolText(id, error.message, true)
    }
    if (error instanceof Error) {
      return toolText(id, error.message, true)
    }
    throw error
  }
}

interface McpMemoryProvenance {
  readonly sessionId: string
  readonly identityId: string
  readonly repoPath: string
  /** Project root the session bound from; recorded in store.json on write. */
  readonly root?: string
  /** Working directory of the calling session for shared-memory route checks. */
  readonly cwd?: string
  readonly home: boolean
  /** True when provenance was bound to a remote shared-client grant at session_start. */
  readonly remoteShared?: boolean
}

function readMcpProvenance(args: Record<string, unknown>): McpMemoryProvenance | undefined {
  const value = args.provenance
  if (!isPlainRecord(value)) return undefined
  if (
    typeof value.sessionId !== "string"
    || value.sessionId.length === 0
    || typeof value.identityId !== "string"
    || value.identityId.length === 0
    || typeof value.repoPath !== "string"
    || value.repoPath.length === 0
  ) return undefined
  return {
    sessionId: value.sessionId,
    identityId: value.identityId,
    repoPath: resolve(value.repoPath),
    ...(typeof value.root === "string" && value.root.length > 0 ? { root: resolve(value.root) } : {}),
    ...(typeof value.cwd === "string" && value.cwd.length > 0 ? { cwd: resolve(value.cwd) } : {}),
    home: value.home === true,
    ...(value.remoteShared === true ? { remoteShared: true } : {}),
  }
}

function toolText(id: string | number | null, text: string, isError = false): JsonRpcResponse {
  return successResponse(id, { content: [{ type: "text", text }], isError })
}

function readProtocolVersion(input: Record<string, unknown>): string | null {
  const params = input["params"]
  if (!isPlainRecord(params)) return null
  const version = params["protocolVersion"]
  return typeof version === "string" ? version : null
}

export async function runMemoryMcpStdioServer(input: Readable, output: Writable): Promise<void> {
  await runJsonRpcStdioServer({
    input,
    output,
    handler: handleMemoryMcpRequest,
    handlerOptions: undefined,
    parentWatchdog: {},
    parseErrorResponse: () => errorResponse(null, -32601, "Method not found"),
  })
}

const invokedPath = process.argv[1] === undefined ? "" : pathToFileURL(resolve(process.argv[1])).href
if (invokedPath !== "" && import.meta.url === invokedPath) {
  await runMemoryMcpStdioServer(process.stdin, process.stdout)
}
