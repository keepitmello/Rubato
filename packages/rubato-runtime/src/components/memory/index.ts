import { RubatoMemorySettingsSchema, type RubatoMemorySettings } from "@rubato/config-core"
import { USER_STORE_ID, buildIdentityPaths, recordStoreRoot, resolveMemoryRoot, resolveProjectStore, userStorePaths } from "@rubato/memory-core"

import type { ComponentContext, RubatoComponent, SenpiExtensionAPI } from "../../extension/types"
import { loadSenpiRubatoConfig, type SenpiRubatoConfigResult } from "../config-resolution"
import {
  MEMORY_BINDING_CUSTOM_TYPE,
  createMemoryBinding,
  findLatestMemoryBinding,
  type SessionEntryLike,
} from "./binding"
import { renderMemoryBindingEntry } from "./bindings/entry-renderer"
import { hasMemoryCapabilities, missingMemoryCapabilities } from "./capabilities"
import { registerMemoryRepositoryCommand } from "./commands/memory-repository"
import { createMemoryIdentityContext, type MemoryIdentityContext } from "./context"
import { createDreamLauncher, type DreamLauncher } from "./dream-launch"
import { registerMemoryGuard } from "./guard"
import { registerMemoryFilesystemPolicy } from "./policy-guard"
import {
  RESIDENT_ENTRY_TYPE,
  ensureSelfRepo,
  readResidentBlock,
  recordedResidentSnapshot,
  withResidentBlock,
  type ResidentSnapshot,
} from "./prompt"
import {
  MEMORY_APPLY_PATCH_TOOL_NAME,
  MEMORY_MCP_APPLY_PATCH_TOOL_NAME,
  MEMORY_MCP_TOOL_NAME,
  MEMORY_SHARED_SESSION_CHANGED_MESSAGE,
  MEMORY_TOOL_NAME,
} from "./tool-metadata"
import { registerMemoryReadTool } from "./read-tool"
import { findMatchingProjectRoot, getShareRoute, type AuthorityTransport } from "./shared-authority"
import { registerMemoryToolSurface } from "./tools"
import { registerMemorySearchTool } from "./search-tool"
import { isRecord, sessionIdFrom } from "./wiring-context"

const GLOBAL_DISABLED_FLAG = "rubato-disabled"
const MEMORY_DISABLED_FLAG = "rubato-memory-disabled"

export type ResolvedMemoryConfig = RubatoMemorySettings

export interface MemoryComponentOptions {
  readonly env?: Record<string, string | undefined>
  readonly loadConfig?: (options?: { readonly cwd?: string }) => SenpiRubatoConfigResult
  readonly now?: () => number
  readonly resolveCwd?: () => string
  /** Starts `rubato dream --due` in the background; tests inject a recorder. */
  readonly dreamLauncher?: DreamLauncher
  /** Optional authority transport overrides for tests. */
  readonly transport?: AuthorityTransport
}

type SessionUi = { notify(message: string, level: "error" | "warning"): void }
type SessionSurface = {
  readonly entries: readonly SessionEntryLike[]
  readonly id: string
  readonly ui?: SessionUi
  readonly hasUI: boolean
}
type SessionState = {
  context?: MemoryIdentityContext
  resident?: ResidentSnapshot
  startedInClientMode?: boolean
}

export { MEMORY_BINDING_CUSTOM_TYPE } from "./binding"
export { ensureIdentityRuntimeDirs } from "./context"
export type { MemoryIdentityContext } from "./context"

export function createMemoryComponent(options: MemoryComponentOptions = {}): RubatoComponent {
  const loadConfig = options.loadConfig ?? loadSenpiRubatoConfig
  const resolveCwd = options.resolveCwd ?? (() => process.cwd())
  const now = options.now ?? Date.now
  const env = options.env ?? process.env

  return {
    name: "memory",
    register(pi: SenpiExtensionAPI, ctx: ComponentContext): void {
      // An existing private companion home is already its authoritative record repository.
      // Native companion-home tools own those records; a second generic store would split them.
      if (env.RUBATO_COMPANION_RECORDS_ONLY === "1") return
      const cwd = resolveCwd()
      const bootConfig = resolveMemoryConfig(loadConfig({ cwd }))
      if (!isEnabled(bootConfig, ctx)) return

      const missing = missingMemoryCapabilities(pi)
      if (missing.length > 0 || !hasMemoryCapabilities(pi)) {
        ctx.logger.warn("Rubato memory component skipped: missing ExtensionAPI capabilities", { missing })
        return
      }

      const sessions = new Map<string, SessionState>()
      let activeSession: string | undefined
      const activeContext = () => (activeSession === undefined ? undefined : sessions.get(activeSession)?.context)
      const contextFor = (eventCtx: unknown) => {
        const id = sessionIdFrom(eventCtx)
        return id === undefined ? undefined : sessions.get(id)?.context
      }
      const memoryRoot = resolveMemoryRoot(env, cwd)
      const dream = options.dreamLauncher ?? createDreamLauncher({
        env,
        now,
        log: (message, details) => ctx.logger.warn(message, details),
      })
      // Only a session a person is at asks for the dream: print-mode workers (`rubato dispatch`) and
      // hosts without a UI would otherwise fire it once per worker.
      const launchDream = (reason: string, surface: SessionSurface) => {
        if (surface.hasUI) dream.launch(reason)
      }

      pi.registerEntryRenderer(MEMORY_BINDING_CUSTOM_TYPE, renderMemoryBindingEntry)
      pi.registerEntryRenderer(RESIDENT_ENTRY_TYPE, renderMemoryBindingEntry)

      // Boot snapshot: tool registration must not re-read config.
      registerMemoryToolSurface(pi, activeContext, {
        exposure: bootConfig.tool_exposure,
        memoryRoot,
        resolveCwd,
        ...(options.transport === undefined ? {} : { transport: options.transport }),
      })
      // Search does not need a bound store: msearch falls back to the memory about the user.
      registerMemorySearchTool(pi, { env, resolveCwd })
      registerMemoryReadTool(pi, activeContext, {
        memoryRoot,
        resolveCwd,
        env,
        ...(options.transport === undefined ? {} : { transport: options.transport }),
        isClientSession: () => (activeSession === undefined ? false : sessions.get(activeSession)?.startedInClientMode === true),
      })
      pi.on("tool_call", (payload, eventCtx) => {
        if (!isRecord(payload) || !isMemoryToolName(payload.toolName) || !isRecord(payload.input)) return
        const sessionId = sessionIdFrom(eventCtx)
        if (sessionId === undefined) {
          delete payload.input.provenance
          return
        }
        const callCwd = resolveCwd()
        let share
        try {
          share = getShareRoute(memoryRoot, callCwd, options.transport)
        } catch (error) {
          // Fail closed when sharing metadata is unreadable/malformed: never fall back to local.
          delete payload.input.provenance
          return {
            block: true,
            reason: error instanceof Error ? error.message : String(error),
          }
        }
        const state = sessions.get(sessionId)
        const context = contextFor(eventCtx)
        // A work location may have been removed or remapped mid-session.
        if (state?.startedInClientMode === true && share?.mode !== "client") {
          delete payload.input.provenance
          return { block: true, reason: MEMORY_SHARED_SESSION_CHANGED_MESSAGE }
        }
        if (
          payload.input.scope !== "user"
          && context?.remoteShared === true
          && (share?.mode !== "client" || share.project !== context.identity)
        ) {
          delete payload.input.provenance
          return { block: true, reason: MEMORY_SHARED_SESSION_CHANGED_MESSAGE }
        }
        if (payload.input.scope === "user") {
          payload.input.provenance = {
            sessionId,
            identityId: USER_STORE_ID,
            repoPath: userStorePaths(memoryRoot).repo,
            cwd: callCwd,
            home: false,
            ...(state?.startedInClientMode === true ? { remoteShared: true } : {}),
          }
          return
        }
        // On host mode, a live mapped project always wins over a stale local session context.
        if (share?.mode === "host" && share.project !== undefined) {
          payload.input.provenance = {
            sessionId,
            identityId: share.project,
            repoPath: buildIdentityPaths(memoryRoot, share.project).repo,
            cwd: callCwd,
            root: findMatchingProjectRoot(share, callCwd) ?? callCwd,
            home: false,
          }
          return
        }
        if (context === undefined) {
          // Never trust model-supplied provenance: it would pick the store the write lands in.
          delete payload.input.provenance
          return
        }
        payload.input.provenance = {
          sessionId,
          identityId: context.identity,
          repoPath: context.identityPaths.repo,
          cwd: callCwd,
          ...(context.root === undefined ? {} : { root: context.root }),
          home: context.home === true,
          ...(context.remoteShared === true ? { remoteShared: true } : {}),
        }
      })
      registerMemoryGuard(pi, ctx, {
        getContext: contextFor,
        resolveCwd,
        env,
        memoryRoot,
        ...(options.transport === undefined ? {} : { transport: options.transport }),
      })
      registerMemoryRepositoryCommand(pi, { contextForSession: (sessionId) => sessions.get(sessionId)?.context })

      pi.on("system_prompt", (payload, eventCtx) => {
        if (!isRecord(payload) || typeof payload.systemPrompt !== "string") return undefined
        const id = sessionIdFrom(eventCtx)
        const state = id === undefined ? undefined : sessions.get(id)
        if (!state) return undefined
        const boundary = isRecord(payload.project) ? payload.project.boundary : undefined
        if ((boundary === null || typeof boundary === "string") && boundary !== (state.resident?.boundary ?? null)) {
          const recorded = recordedResidentSnapshot(readSessionSurface(eventCtx, true).entries)
          if (recorded && (recorded.boundary ?? null) === boundary) state.resident = recorded
          else {
            state.resident = { block: readResidentBlock(memoryRoot), ...(boundary ? { boundary } : {}) }
            pi.appendEntry(RESIDENT_ENTRY_TYPE, state.resident)
          }
        }
        const systemPrompt = withResidentBlock(payload.systemPrompt, state.resident)
        return systemPrompt === undefined ? undefined : { systemPrompt }
      })

      pi.on("session_start", (_payload, eventCtx) => {
        const surface = readSessionSurface(eventCtx)
        const sessionConfig = resolveMemoryConfig(loadConfig({ cwd }))
        sessions.delete(surface.id)
        if (!isEnabled(sessionConfig, ctx)) return
        const state: SessionState = {}
        sessions.set(surface.id, state)
        activeSession = surface.id

        state.resident = recordedResidentSnapshot(readSessionSurface(eventCtx, true).entries)
        if (!state.resident) {
          state.resident = { block: readResidentBlock(memoryRoot) }
          pi.appendEntry(RESIDENT_ENTRY_TYPE, state.resident)
        }
        void ensureSelfRepo(memoryRoot).catch((error: unknown) => {
          ctx.logger.warn("memory self store could not be created", { error: String(error) })
        })
        launchDream("session_start", surface)

        // Named by config, by the git project root, or the home directory; anywhere else there is no
        // store. Binding creates nothing: the store directory appears with the first memory write.
        // When shared memory maps this folder (including non-git host or linked client folders),
        // bind directly to the mapped store id.
        // When sharing/authority.json is unreadable or malformed, fail closed without falling back
        // to a local store binding.
        let share
        try {
          share = getShareRoute(memoryRoot, cwd, options.transport)
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          ctx.logger.warn("shared memory metadata is unreadable; skipping local memory binding", { reason })
          surface.ui?.notify(`shared memory unavailable: ${reason}`, "error")
          return
        }
        if (share?.mode === "client") {
          state.startedInClientMode = true
        }
        const mappedIdentity = share?.project !== undefined
          ? {
              id: share.project,
              paths: buildIdentityPaths(memoryRoot, share.project),
              root: findMatchingProjectRoot(share, cwd) ?? cwd,
              home: false,
              remoteShared: share.mode === "client",
            }
          : undefined
        const identity = mappedIdentity ?? resolveProjectStore(sessionConfig.agent, cwd, { env })
        if (identity === undefined) return
        const previous = findLatestMemoryBinding(surface.entries)
        if (previous !== undefined && previous.identity !== identity.id) {
          surface.ui?.notify(
            `memory identity conflict: session is bound to ${previous.identity}, but config resolved ${identity.id}; restart with the original identity or fork a new session`,
            "error",
          )
          return
        }
        const binding = createMemoryBinding({ identity: identity.id, repoPath: identity.paths.repo, boundAt: now() })
        state.context = createMemoryIdentityContext({
          identity: identity.id,
          identityPaths: identity.paths,
          binding,
          ...(identity.root === undefined ? {} : { root: identity.root }),
          home: identity.home,
          ...(mappedIdentity?.remoteShared === true ? { remoteShared: true } : {}),
        })
        // An existing store learns a root it is now used from; a new one waits for its first write.
        // In client mode for a host-mapped project, never mutate local store.json.
        if (!(share?.mode === "client" && share.project !== undefined)) {
          try {
            recordStoreRoot(identity)
          } catch (error) {
            ctx.logger.warn("memory store.json could not be updated", { error: String(error) })
          }
        }
        pi.appendEntry(MEMORY_BINDING_CUSTOM_TYPE, binding)
        registerMemoryFilesystemPolicy(pi, state.context)
      })

      pi.on("session_shutdown", (_payload, eventCtx) => {
        const surface = readSessionSurface(eventCtx)
        if (sessions.has(surface.id)) launchDream("session_end", surface)
        sessions.delete(surface.id)
        if (activeSession === surface.id) activeSession = undefined
      })
    },
  }
}

export function resolveMemoryConfig(loaded: SenpiRubatoConfigResult): ResolvedMemoryConfig {
  return loaded.config.memory ?? RubatoMemorySettingsSchema.parse({})
}

function isEnabled(config: ResolvedMemoryConfig, ctx: ComponentContext): boolean {
  return config.enabled
    && ctx.config.getFlag(GLOBAL_DISABLED_FLAG) !== true
    && ctx.config.getFlag(MEMORY_DISABLED_FLAG) !== true
}

function isMemoryToolName(value: unknown): boolean {
  return value === MEMORY_TOOL_NAME
    || value === MEMORY_APPLY_PATCH_TOOL_NAME
    || value === MEMORY_MCP_TOOL_NAME
    || value === MEMORY_MCP_APPLY_PATCH_TOOL_NAME
}

function readSessionSurface(value: unknown, branchOnly = false): SessionSurface {
  if (!isRecord(value)) return { entries: [], id: "unknown-session", hasUI: false }
  const manager = isRecord(value.sessionManager) ? value.sessionManager : undefined
  const getEntries = branchOnly ? manager?.getBranch ?? manager?.getEntries : manager?.getEntries
  const entries = typeof getEntries === "function" ? Reflect.apply(getEntries, manager, []) : []
  const ui = isSessionUi(value.ui) ? value.ui : undefined
  return {
    entries: Array.isArray(entries) ? entries : [],
    id: sessionIdFrom(value) ?? "unknown-session",
    hasUI: value.hasUI === true,
    ...(ui === undefined ? {} : { ui }),
  }
}

function isSessionUi(value: unknown): value is SessionUi {
  return isRecord(value) && typeof value.notify === "function"
}
