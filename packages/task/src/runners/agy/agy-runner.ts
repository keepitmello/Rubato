import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomUUID, timingSafeEqual } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { createServer } from "node:http"
import path from "node:path"
import { promisify } from "node:util"

import { AgyAccountConfigurationError } from "@rubato/model-core"
import type { ManagedChildEvent, ManagedChildHandle, ManagedChildListener, RunnerOutcome } from "../../manager/child-handle"
import type { ManagedRunner, ManagedStartSpec } from "../../manager/types"
import type { ChildAwaitedWake, ChildSetModelInput, ChildSetModelResult, ChildTurnFacts, TerminateOptions } from "../types"
import { childModel, ChildModelError } from "../child-model"
import { completedTurn } from "../in-process/child-handle"
import { RunnerError } from "../in-process"
import { terminateRpcChild } from "../rpc/terminate"
import { isTeamMemberProcess, MEMBER_TOOLS_ONLY_ENV, type ParsedMemberExtensionEnv } from "../../team/member-extension"
import { listTeamTasks } from "../../team/tasks"
import { TEAM_MESSAGE_CUSTOM_TYPE } from "../../team/messaging/message"
import {
  parseAgyMemberInboxEnv,
  startAgyMemberInboxPoller,
  type AgyMemberInboxPoller,
} from "./agy-member-inbox"
import {
  agyModelSlug,
  agyProfileEnv,
  findLocalAgySync,
  isAgyAgentModel,
  minimalAgyEnv,
  resolveAgyUserHome,
  resolveMainAgyProfileArgs,
} from "./agy-models"
import {
  AGY_TRANSCRIPT_FILE,
  agyToolName,
  createAgyTranscript,
  readAgyTranscriptSession,
  type AgyTranscript,
} from "./agy-transcript"

const execFileAsync = promisify(execFile)

const DEFAULT_CLIENT_INFO = Object.freeze({
  name: "t3-code",
  title: "T3 Code",
  version: "0.1.11",
})
const DEFAULT_AGENT_NAME = "rubato-lead"
const TEAMMATE_AGENT_NAME = "rubato-teammate"
const WORKER_AGENT_NAME = "rubato-agent"
const RUBATO_AGENT_NAMES = new Set([DEFAULT_AGENT_NAME, TEAMMATE_AGENT_NAME, WORKER_AGENT_NAME])
const RUBATO_TOOLS_NAME = "rubato-tools"
const RPC_TIMEOUT_MS = 30_000
const RESUME_RPC_TIMEOUT_MS = 60_000
const MCP_READY_TIMEOUT_MS = 20_000
const MCP_SETTLE_MS = 300
const DEFAULT_TERMINATE_GRACE_MS = 3_000
const DEFAULT_PENDING_WORK_SETTLE_MS = 3_000
const AGENT_LIST_CACHE_TTL_MS = 5 * 60_000
const AGENT_VERIFY_TIMEOUT_MS = 15_000
const AGENT_VERIFY_RETRY_DELAYS_MS: readonly number[] = [250, 750]
const verifiedAgentCache = new Map<string, { readonly stamp: string; readonly expiresAt: number }>()
const inFlightAgentVerifications = new Map<string, Promise<readonly string[]>>()

async function readAgentStamp(home: string, agent: string): Promise<string | undefined> {
  const agentsDir = path.join(home, ".gemini", "config", "agents")
  const [dirStat, fileStat] = await Promise.all([
    stat(agentsDir).catch(() => undefined),
    stat(path.join(agentsDir, `${agent}.md`)).catch(() => undefined),
  ])
  if (!dirStat || !fileStat) return undefined
  return `${dirStat.mtimeMs}:${fileStat.mtimeMs}:${fileStat.size}`
}

export type AgyRunnerOptions = {
  readonly resolveModelGuide?: () => { stamp: string; text: string }
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly maxConcurrent?: number
  readonly clientInfo?: { readonly name: string; readonly title?: string; readonly version: string }
  readonly defaultAgent?: string
  readonly findBinary?: (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => string | undefined
  readonly mcpReadyTimeoutMs?: number
  readonly mcpSettleMs?: number
  readonly memberInboxPollMs?: number
  readonly availableCommandsWaitMs?: number
  readonly unreadyReopenDelaysMs?: readonly number[]
  readonly agentVerifyTimeoutMs?: number
  readonly agentVerifyRetryDelaysMs?: readonly number[]
  readonly terminateGraceMs?: number
  readonly pendingWorkSettleMs?: number
}

const AVAILABLE_COMMANDS_WAIT_MS = 50
const UNREADY_SESSION_REOPEN_DELAYS_MS: readonly number[] = [500, 1000]

// agy acp 1.5.28 can return session/new before Mendel/customization loading finishes after a
// fetchConfig timeout, advertising only ["learn"] (no "plan") and rejecting session MCP servers.
export function isUnreadyAgyAvailableCommands(commands: unknown): boolean {
  if (!Array.isArray(commands) || commands.length !== 1) return false
  const first = commands[0]
  return isRecord(first) && first.name === "learn"
}

type JsonRpcRecord = Record<string, unknown>

const DROPPED_STEER = Symbol("dropped steer")
const HANDOFF_RETURN_MAX_CHARS = 1200
const HANDOFF_RETURN_MAX_LINES = 18

function evaluateAgyHandoffReturn(text: string): { readonly exceeded: boolean; readonly chars: number; readonly lines: number } {
  const trimmed = text.trim()
  if (!trimmed) return { exceeded: false, chars: 0, lines: 0 }
  const chars = trimmed.length
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0).length
  return { exceeded: chars > HANDOFF_RETURN_MAX_CHARS || lines >= HANDOFF_RETURN_MAX_LINES, chars, lines }
}

function buildAgyHandoffBounceMessage(check: { readonly chars: number; readonly lines: number }): string {
  return (
    `Your final return is too long for an agent-to-agent handoff (${check.chars} chars, ${check.lines} lines; keep it within ${HANDOFF_RETURN_MAX_CHARS} chars and under ${HANDOFF_RETURN_MAX_LINES} lines). ` +
    "Return a short plain-language fact card covering only: the outcome, why it happened, the decisive check and its result, open risks or choices, and a path to a separate detail file if lengthy details belong outside. " +
    "Move bulky tables, diffs, code coordinates, or raw logs to a separate file if needed and link it without repeating them. " +
    "If this full length is genuinely required here, resend your answer once and it will pass through automatically."
  )
}

type PendingRequest = {
  readonly method?: string
  readonly resolve: (result: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout> | undefined
}

function isRecord(value: unknown): value is JsonRpcRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasListedAgent(listing: string, agent: string): boolean {
  return listing.split(/\r?\n/).some((line) => line.trim() === agent)
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content
  if (isRecord(content) && typeof content.text === "string") return content.text
  if (Array.isArray(content)) {
    return content
      .map((item) => (isRecord(item) && typeof item.text === "string" ? item.text : ""))
      .join("")
  }
  return ""
}

function findConfigOption(
  configOptions: unknown,
  predicate: (option: JsonRpcRecord) => boolean,
): JsonRpcRecord | undefined {
  if (!Array.isArray(configOptions)) return undefined
  return configOptions.find((entry): entry is JsonRpcRecord => isRecord(entry) && predicate(entry))
}

function selectAutoPermissionOption(params: JsonRpcRecord): string | undefined {
  const toolCall = isRecord(params.toolCall) ? params.toolCall : undefined
  const toolCallId = typeof toolCall?.toolCallId === "string" ? toolCall.toolCallId : ""
  // Interactive user-input prompts cannot be answered by a non-interactive Agent child.
  if (toolCallId.startsWith("interaction_")) return undefined

  const options = Array.isArray(params.options) ? params.options : []
  const byKind = (kind: string) =>
    options.find(
      (entry): entry is JsonRpcRecord =>
        isRecord(entry) && entry.kind === kind && typeof entry.optionId === "string" && entry.optionId.trim().length > 0,
    )
  const preferred = byKind("allow_once") ?? byKind("allow_always")
  return typeof preferred?.optionId === "string" ? preferred.optionId : undefined
}

function composeInitialPrompt(spec: ManagedStartSpec): string {
  const instructions = spec.instructions?.trim()
  if (!instructions) return spec.prompt
  return `${instructions}\n\n${spec.prompt}`
}

async function resolveAgentArg(
  binary: string,
  preferredAgent: string | undefined,
  cwd: string,
  env: Record<string, string>,
  options: {
    readonly timeoutMs?: number
    readonly retryDelaysMs?: readonly number[]
  } = {},
): Promise<readonly string[]> {
  if (!preferredAgent) {
    throw new RunnerError({ kind: "session-create-failed", message: "A Rubato AGY agent must be selected; refusing to use the Antigravity default agent." })
  }
  const home = env.HOME || ""
  const cacheKey = `${binary}\0${home}\0${preferredAgent}`
  const cached = home ? verifiedAgentCache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    const stamp = await readAgentStamp(home, preferredAgent)
    if (stamp !== undefined && stamp === cached.stamp) {
      return ["--agent", preferredAgent]
    }
    verifiedAgentCache.delete(cacheKey)
  }
  const inFlight = inFlightAgentVerifications.get(cacheKey)
  if (inFlight !== undefined) return inFlight
  const timeoutMs = options.timeoutMs ?? AGENT_VERIFY_TIMEOUT_MS
  const retryDelaysMs = options.retryDelaysMs ?? AGENT_VERIFY_RETRY_DELAYS_MS
  const verify = (async (): Promise<readonly string[]> => {
    for (let attempt = 0; ; attempt += 1) {
      let listing: string | undefined
      let execError: unknown
      try {
        const { stdout } = await execFileAsync(binary, ["agents"], {
          cwd,
          env,
          timeout: timeoutMs,
          encoding: "utf8",
        })
        listing = stdout
      } catch (error) {
        execError = error
      }
      if (listing !== undefined && hasListedAgent(listing, preferredAgent)) {
        if (home) {
          const stamp = await readAgentStamp(home, preferredAgent)
          if (stamp !== undefined) {
            verifiedAgentCache.set(cacheKey, { stamp, expiresAt: Date.now() + AGENT_LIST_CACHE_TTL_MS })
          }
        }
        return ["--agent", preferredAgent]
      }
      const retryDelay = retryDelaysMs[attempt]
      const agentFilePresent = home ? (await readAgentStamp(home, preferredAgent)) !== undefined : false
      if (retryDelay !== undefined && agentFilePresent) {
        await new Promise((resolve) => setTimeout(resolve, retryDelay))
        continue
      }
      if (execError !== undefined) {
        throw new RunnerError({
          kind: "session-create-failed",
          message: `Could not verify the Rubato AGY agent ${preferredAgent}; refusing to use the Antigravity default agent.`,
          cause: execError,
        })
      }
      throw new RunnerError({
        kind: "session-create-failed",
        message: `AGY cannot load the Rubato agent ${preferredAgent}. Repair its agent configuration before starting this Agent call.`,
      })
    }
  })()
  inFlightAgentVerifications.set(cacheKey, verify)
  try {
    return await verify
  } finally {
    if (inFlightAgentVerifications.get(cacheKey) === verify) {
      inFlightAgentVerifications.delete(cacheKey)
    }
  }
}

type AcpMcpServerSpec = {
  readonly name: string
  readonly command: string
  readonly args: readonly string[]
  readonly env: readonly { readonly name: string; readonly value: string }[]
}

function resolveGeminiDirFromArgs(profileArgs: readonly string[], home: string): string {
  for (let i = 0; i < profileArgs.length; i += 1) {
    if (profileArgs[i] === "--gemini-dir" && typeof profileArgs[i + 1] === "string") return profileArgs[i + 1]!
    if (profileArgs[i]?.startsWith("--gemini-dir=")) return profileArgs[i]!.slice("--gemini-dir=".length)
  }
  return path.join(home, ".gemini")
}

async function readEnabledRubatoToolsMcp(
  geminiDir: string,
  agent: string | undefined,
  memberEnv?: Readonly<Record<string, string>>,
): Promise<AcpMcpServerSpec | undefined> {
  if (agent === undefined || !RUBATO_AGENT_NAMES.has(agent)) return undefined
  try {
    const raw = await readFile(path.join(geminiDir, "config", "mcp_config.json"), "utf8")
    const parsed = JSON.parse(raw) as {
      mcpServers?: Record<string, {
        disabled?: boolean
        command?: unknown
        args?: unknown
        env?: unknown
      }>
    }
    const entry = parsed?.mcpServers?.[RUBATO_TOOLS_NAME]
    if (!entry || typeof entry !== "object" || entry.disabled === true) return undefined
    if (typeof entry.command !== "string" || !entry.command.trim()) return undefined
    const entryArgs = Array.isArray(entry.args) ? entry.args.filter((item): item is string => typeof item === "string") : []
    const entryEnv = entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)
      ? Object.entries(entry.env as Record<string, unknown>)
          .filter((pair): pair is [string, string] => typeof pair[1] === "string")
          .map(([name, value]) => ({ name, value }))
      : []
    if (!memberEnv || Object.keys(memberEnv).length === 0) {
      return { name: RUBATO_TOOLS_NAME, command: entry.command, args: entryArgs, env: entryEnv }
    }
    const merged = new Map(entryEnv.map(({ name, value }) => [name, value]))
    for (const [name, value] of Object.entries(memberEnv)) {
      merged.set(name, value)
    }
    return {
      name: RUBATO_TOOLS_NAME,
      command: entry.command,
      args: entryArgs,
      env: [...merged.entries()].map(([name, value]) => ({ name, value })),
    }
  } catch {
    return undefined
  }
}

type SkillReads = { dispatching: boolean; modelGuideStamp: string | null; windowGeneration: number }

async function createChildControlServer(
  settleMs: number,
  timeoutMs: number,
  handlers: {
    readonly skillReads: () => SkillReads | null
    readonly onWake: (payload: {
      readonly id: string
      readonly customType: string
      readonly text: string
    }) => Promise<void>
    readonly onAwaiting: (items: readonly ChildAwaitedWake[], pendingCount: number, watchingCount: number) => void
    readonly onMedia: (prompt: JsonRpcRecord[]) => Promise<boolean>
    readonly onNote: (text: string) => void
  },
): Promise<{
  readonly env: Record<string, string>
  readonly wait: (child: ChildProcessWithoutNullStreams) => Promise<boolean>
  readonly close: () => void
}> {
  const token = `Bearer ${randomUUID()}${randomUUID()}`
  const expected = Buffer.from(token)
  let ready = false
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let resolveReady!: () => void
  const seenWakeIds = new Set<string>()
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve
  })
  const release = () => {
    if (settleTimer !== undefined) {
      clearTimeout(settleTimer)
      settleTimer = undefined
    }
    ready = true
    resolveReady()
  }
  const readJsonBody = async (req: import("node:http").IncomingMessage, maxBytes: number): Promise<unknown> => {
    let body = ""
    let bytes = 0
    req.setEncoding("utf8")
    for await (const chunk of req) {
      bytes += Buffer.byteLength(chunk, "utf8")
      if (bytes > maxBytes) throw new Error("payload_too_large")
      body += chunk
    }
    return body.trim() ? JSON.parse(body) : {}
  }
  const server = createServer(async (req, res) => {
    const auth = req.headers.authorization ?? ""
    const candidate = Buffer.from(auth)
    if (
      req.headers.origin !== undefined ||
      candidate.length !== expected.length ||
      !timingSafeEqual(candidate, expected) ||
      (req.method !== "POST" && !(req.method === "GET" && req.url === "/skill-reads"))
    ) {
      res.writeHead(403)
      res.end()
      return
    }
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(handlers.skillReads()))
      return
    }
    if (req.url === "/mcp-ready") {
      if (!ready) {
        ready = true
        if (settleMs > 0) {
          settleTimer = setTimeout(() => {
            settleTimer = undefined
            resolveReady()
          }, settleMs)
          settleTimer.unref?.()
        } else {
          resolveReady()
        }
      }
      res.writeHead(204)
      res.end()
      return
    }
    if (req.url === "/media") {
      try {
        // A 12 MiB read expands to 16 MiB of base64 plus the ACP envelope.
        const prompt = await readJsonBody(req, 17 * 1024 * 1024)
        if (!Array.isArray(prompt) || prompt.length < 2 || prompt[0]?.type !== "text" ||
            !prompt.slice(1).every(block => isRecord(block) && ["audio", "resource", "image"].includes(String(block.type)))) {
          res.writeHead(400)
        } else {
          res.writeHead(await handlers.onMedia(prompt) ? 204 : 409)
        }
      } catch (error) {
        res.writeHead(error instanceof Error && error.message === "payload_too_large" ? 413 : 500)
      }
      res.end()
      return
    }
    if (req.url === "/wake" || req.url === "/note") {
      try {
        const parsed = await readJsonBody(req, 128 * 1024)
        if (!isRecord(parsed) || typeof parsed.text !== "string" || !parsed.text.trim()) {
          res.writeHead(400)
          res.end()
          return
        }
        if (req.url === "/note") {
          handlers.onNote(parsed.text)
          res.writeHead(204)
          res.end()
          return
        }
        const id = typeof parsed.id === "string" && parsed.id.trim() ? parsed.id.trim() : randomUUID()
        const customType =
          typeof parsed.customType === "string" && parsed.customType.trim()
            ? parsed.customType.trim()
            : "rubato.background"
        if (!seenWakeIds.has(id)) {
          await handlers.onWake({ id, customType, text: parsed.text })
          seenWakeIds.add(id)
          if (seenWakeIds.size > 500) {
            const oldest = seenWakeIds.values().next().value
            if (oldest !== undefined) seenWakeIds.delete(oldest)
          }
        }
        res.writeHead(204)
        res.end()
      } catch (error) {
        const msg = error instanceof Error ? error.message : ""
        res.writeHead(msg === "payload_too_large" ? 413 : 500)
        res.end()
      }
      return
    }
    if (req.url === "/awaiting") {
      try {
        const parsed = await readJsonBody(req, 64 * 1024)
        const rawItems = isRecord(parsed) && Array.isArray(parsed.items) ? parsed.items : []
        const items: ChildAwaitedWake[] = rawItems.flatMap((entry) => {
          if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id.trim()) return []
          const desc = typeof entry.description === "string" && entry.description.trim()
            ? entry.description.trim()
            : entry.id.trim()
          return [{ id: entry.id.trim(), description: desc }]
        })
        const active = isRecord(parsed) && typeof parsed.active === "number" && Number.isFinite(parsed.active) && parsed.active > 0
          ? Math.floor(parsed.active)
          : 0
        const undelivered = isRecord(parsed) && typeof parsed.undelivered === "number" && Number.isFinite(parsed.undelivered) && parsed.undelivered > 0
          ? Math.floor(parsed.undelivered)
          : 0
        const watching = isRecord(parsed) && typeof parsed.watching === "number" && Number.isFinite(parsed.watching) && parsed.watching > 0
          ? Math.floor(parsed.watching)
          : 0
        handlers.onAwaiting(items, Math.max(items.length, active + undelivered), watching)
        res.writeHead(204)
        res.end()
      } catch {
        res.writeHead(400)
        res.end()
      }
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  server.unref()
  const address = server.address()
  if (!address || typeof address === "string") {
    server.close()
    throw new Error("Could not bind MCP readiness server")
  }
  const close = () => {
    release()
    server.close()
    server.closeAllConnections?.()
  }
  return {
    env: {
      RUBATO_AGY_MCP_READY_URL: `http://127.0.0.1:${address.port}/mcp-ready`,
      RUBATO_AGY_MCP_READY_TOKEN: token,
      RUBATO_AGY_CHILD_WAKE_URL: `http://127.0.0.1:${address.port}/wake`,
      RUBATO_AGY_CHILD_WAKE_TOKEN: token,
      RUBATO_AGY_CHILD_AWAITING_URL: `http://127.0.0.1:${address.port}/awaiting`,
    },
    async wait(child: ChildProcessWithoutNullStreams): Promise<boolean> {
      if (child.exitCode !== null || child.killed) return false
      child.once("exit", release)
      child.once("error", release)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        if (!ready) {
          await Promise.race([
            readyPromise,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, timeoutMs)
              timer.unref?.()
            }),
          ])
        } else {
          await readyPromise
        }
        return ready
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        child.off("exit", release)
        child.off("error", release)
      }
    },
    close,
  }
}

type PendingWorkResolution =
  | {
      readonly kind: "prompt"
      readonly text: string
      readonly recordInTranscript?: boolean
      readonly onSent?: (error?: Error) => void
    }
  | { readonly kind: "cleared" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "error"; readonly message: string }

class AgyAcpChildHandle implements ManagedChildHandle {
  readonly task_id: string
  sessionId: string | undefined
  readonly pid: number | undefined

  readonly #child: ChildProcessWithoutNullStreams
  readonly #listeners = new Set<ManagedChildListener>()
  readonly #pending = new Map<number, PendingRequest>()
  readonly #parentNotes: string[] = []
  #configOptions: unknown
  #legacyModel: string | undefined
  readonly #onRelease: () => void
  #nextId = 1
  #buffer = ""
  #stderr = ""
  #turnText = ""
  // A tool call flushes the current message. Keep the whole turn only as a fallback.
  #currentMessageText = ""
  #lastText: string | undefined
  #turnTracked = false
  #promptActive = false
  #replaying = false
  #aborted = false
  #disposed = false
  #released = false
  readonly #terminateGraceMs: number
  readonly #pendingWorkSettleMs: number
  #terminatePromise: Promise<void> | undefined
  #currentOutcome: Promise<RunnerOutcome> | undefined
  readonly #resolveModelGuide: AgyRunnerOptions["resolveModelGuide"]
  readonly #reads = new Map<string, { read: boolean; path: string }>()
  readonly #closedReads = new Set<string>() // denied or already terminal; ACP can repeat a full update
  #skills: SkillReads = { dispatching: false, modelGuideStamp: null, windowGeneration: 0 }
  #steeredPrompts: Promise<unknown>[] = []
  readonly #prompts = new Map<number, Promise<unknown>>()
  #permissions = 0
  readonly #waiting: Array<(ready: boolean) => void> = []
  #member: ParsedMemberExtensionEnv | undefined
  #peerSends = new Set<string>()
  #sentToPeer = false
  #inboxPoller: AgyMemberInboxPoller | undefined
  #transcript: AgyTranscript | undefined
  readonly #toolNames = new Map<string, string>()
  readonly #availableCommandsBySession = new Map<string, readonly unknown[]>()
  readonly #availableCommandsWaiters = new Map<string, Set<(commands: readonly unknown[] | undefined) => void>>()
  #controlClose: (() => void) | undefined
  #awaitingWakes: readonly ChildAwaitedWake[] = []
  #pendingWorkCount = 0
  #watchingCount = 0
  #holdingPendingWork = false
  #pendingWaiter: ((resolution: PendingWorkResolution) => void) | undefined
  #pendingClearTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    taskId: string,
    child: ChildProcessWithoutNullStreams,
    onRelease: () => void,
    resolveModelGuide: AgyRunnerOptions["resolveModelGuide"],
    terminateGraceMs = DEFAULT_TERMINATE_GRACE_MS,
    pendingWorkSettleMs = DEFAULT_PENDING_WORK_SETTLE_MS,
  ) {
    this.#resolveModelGuide = resolveModelGuide
    this.task_id = taskId
    this.pid = child.pid
    this.#child = child
    this.#onRelease = onRelease
    this.#terminateGraceMs = Math.max(0, terminateGraceMs)
    this.#pendingWorkSettleMs = Math.max(0, pendingWorkSettleMs)

    child.stdout.on("data", (chunk: Buffer | string) => {
      this.#buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      let nl = this.#buffer.indexOf("\n")
      while (nl !== -1) {
        const line = this.#buffer.slice(0, nl).replace(/\r$/, "").trim()
        this.#buffer = this.#buffer.slice(nl + 1)
        if (line.length > 0) this.#handleLine(line)
        nl = this.#buffer.indexOf("\n")
      }
    })
    child.stderr.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
      if (this.#stderr.length < 4096) this.#stderr += text
    })
    child.once("exit", (code, signal) => {
      this.#prompts.clear()
      this.#flushWaiting()
      this.#inboxPoller?.shutdown()
      this.#controlClose?.()
      this.#release()
      const detail = this.#stderr.trim()
      const message = detail
        ? `agy acp exited (${signal ?? code ?? "unknown"}): ${detail}`
        : `agy acp exited (${signal ?? code ?? "unknown"})`
      for (const [id, pending] of this.#pending) {
        if (pending.timer !== undefined) clearTimeout(pending.timer)
        pending.reject(new Error(message))
        this.#pending.delete(id)
      }
      for (const waiters of this.#availableCommandsWaiters.values()) {
        for (const resolve of waiters) resolve(undefined)
      }
      this.#availableCommandsWaiters.clear()
      this.#resolvePendingWaiter({ kind: "error", message })
    })
  }

  waitForAvailableCommands(targetSessionId: string, waitMs = AVAILABLE_COMMANDS_WAIT_MS): Promise<readonly unknown[] | undefined> {
    if (this.#availableCommandsBySession.has(targetSessionId)) {
      return Promise.resolve(this.#availableCommandsBySession.get(targetSessionId))
    }
    if (!waitMs || waitMs <= 0 || this.#disposed || this.#child.exitCode !== null || this.#child.killed) {
      return Promise.resolve(undefined)
    }
    return new Promise((resolve) => {
      const waiters = this.#availableCommandsWaiters.get(targetSessionId) ?? new Set()
      this.#availableCommandsWaiters.set(targetSessionId, waiters)
      const cleanup = () => {
        clearTimeout(timer)
        waiters.delete(onCommands)
        if (waiters.size === 0) this.#availableCommandsWaiters.delete(targetSessionId)
      }
      const onCommands = (commands: readonly unknown[] | undefined) => {
        cleanup()
        resolve(commands)
      }
      const timer = setTimeout(() => {
        cleanup()
        resolve(undefined)
      }, waitMs)
      timer.unref?.()
      waiters.add(onCommands)
    })
  }

  #release(): void {
    if (this.#released) return
    this.#released = true
    this.#onRelease()
  }

  #emit(event: ManagedChildEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event)
      } catch {
        // listener errors must not disrupt ACP transport
      }
    }
  }

  #assertTransportOpen(): void {
    if (
      this.#disposed ||
      this.sessionId === undefined ||
      this.#child.exitCode !== null ||
      this.#child.killed ||
      this.#child.stdin.destroyed ||
      this.#child.stdin.writableEnded ||
      !this.#child.stdin.writable
    ) {
      throw new Error("agy acp transport is closed")
    }
  }

  #write(message: Record<string, unknown>, flushed?: (error?: Error | null) => void): void {
    if (
      this.#disposed ||
      this.#child.exitCode !== null ||
      this.#child.killed ||
      this.#child.stdin.destroyed ||
      this.#child.stdin.writableEnded
    ) {
      throw new Error("agy acp transport is closed")
    }
    this.#child.stdin.write(`${JSON.stringify(message)}\n`, flushed)
  }

  request(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              this.#pending.delete(id)
              reject(new Error(`agy acp ${method} timed out after ${timeoutMs}ms`))
            }, timeoutMs)
      this.#pending.set(id, { method, resolve, reject, timer })
      try {
        this.#write({ jsonrpc: "2.0", id, method, params })
      } catch (error) {
        if (timer !== undefined) clearTimeout(timer)
        this.#pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  queueParentNote(text: string): void {
    this.#parentNotes.push(text)
    if (this.#parentNotes.length > 20) this.#parentNotes.shift()
  }

  async openSession(params: JsonRpcRecord): Promise<string> {
    const result = await this.request("session/new", params, RPC_TIMEOUT_MS)
    if (!isRecord(result) || typeof result.sessionId !== "string" || !result.sessionId) {
      throw new Error("agy acp session/new returned no sessionId")
    }
    return result.sessionId
  }

  async resumeSession(
    method: "session/resume" | "session/load",
    params: JsonRpcRecord & { readonly sessionId: string },
  ): Promise<string> {
    this.#replaying = true
    try {
      const result = await this.request(method, params, RESUME_RPC_TIMEOUT_MS)
      const resumedId = isRecord(result) && typeof result.sessionId === "string" && result.sessionId
        ? result.sessionId
        : params.sessionId
      this.sessionId = resumedId
      return resumedId
    } finally {
      this.#replaying = false
    }
  }

  #thoughtOption() {
    return findConfigOption(this.#configOptions, (opt) => opt.category === "thought_level" || opt.id === "thought_level")
  }

  async #selectModel(slug: string): Promise<void> {
    const config = findConfigOption(this.#configOptions, (opt) => opt.id === "model")
    if (!config) {
      // Older ACP servers acknowledge session/set_model with an empty result.
      const result = await this.request("session/set_model", { sessionId: this.sessionId, modelId: slug }, RPC_TIMEOUT_MS)
      const current = findConfigOption(this.#configOptions, (opt) => opt.id === "model")?.currentValue
        ?? (isRecord(result) ? result.currentValue ?? result.currentModelId ?? result.modelId : undefined)
      if (current !== undefined && current !== slug) throw new ChildModelError(`AGY did not accept the requested model ${slug}.`)
      this.#legacyModel = slug
      return
    }
    const response = await this.request("session/set_config_option", { sessionId: this.sessionId, configId: "model", value: slug }, RPC_TIMEOUT_MS)
    if (!isRecord(response) || findConfigOption(response.configOptions, (opt) => opt.id === "model")?.currentValue !== slug) {
      throw new ChildModelError(`AGY did not accept the requested model ${slug}.`)
    }
  }

  async setEffort(effort: string): Promise<void> {
    const thought = this.#thoughtOption()
    const configId = thought?.id
    if (typeof configId !== "string") throw new ChildModelError(`AGY does not expose a thinking selector for ${effort}.`)
    if (Array.isArray(thought?.options) && !thought.options.some((opt) => isRecord(opt) && opt.value === effort)) {
      throw new ChildModelError(`AGY did not accept the requested thinking level ${effort}.`)
    }
    const response = await this.request("session/set_config_option", { sessionId: this.sessionId, configId, value: effort }, RPC_TIMEOUT_MS)
    if (!isRecord(response) || findConfigOption(response.configOptions, (opt) => opt.id === configId)?.currentValue !== effort) {
      throw new ChildModelError(`AGY did not accept the requested thinking level ${effort}.`)
    }
  }

  async setModel(input: ChildSetModelInput): Promise<ChildSetModelResult> {
    const target = childModel(input, "agy")
    this.#assertTransportOpen()
    const previousModel = findConfigOption(this.#configOptions, (opt) => opt.id === "model")?.currentValue ?? this.#legacyModel
    const previousEffort = this.#thoughtOption()?.currentValue
    const slug = agyModelSlug(target.model)
    await this.#selectModel(slug)
    try {
      if (target.effort !== undefined) await this.setEffort(target.effort)
      const effort = this.#thoughtOption()?.currentValue
      return { ...target, ...(typeof effort === "string" && { effort }) }
    } catch (error) {
      if (typeof previousModel === "string" && previousModel !== slug) await this.#selectModel(previousModel)
      if (typeof previousEffort === "string" && this.#thoughtOption()?.currentValue !== previousEffort) {
        await this.setEffort(previousEffort)
      }
      throw error
    }
  }

  // Synchronously validate and write the prompt frame so transport/write failures
  // reject immediately before any wake or inbox delivery is acknowledged.
  #sendPromptRequest(
    promptText: string | JsonRpcRecord[],
    options: { readonly recordInTranscript?: boolean } = {},
  ): Promise<unknown> {
    this.#assertTransportOpen()
    const prompt = typeof promptText === "string"
      ? [{ type: "text", text: [...this.#parentNotes, promptText].join("\n\n") }]
      : promptText
    const id = this.#nextId++
    this.#write({
      jsonrpc: "2.0",
      id,
      method: "session/prompt",
      params: {
        sessionId: this.sessionId,
        prompt,
      },
    })
    if (typeof promptText === "string") {
      this.#parentNotes.length = 0
      if (options.recordInTranscript !== false) this.#transcript?.user(promptText)
    }
    const request = new Promise<unknown>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, timer: undefined })
    })
    this.#prompts.set(id, request)
    return request
  }

  notify(method: string, params: Record<string, unknown>): void {
    if (this.#disposed || this.#child.stdin.destroyed) return
    this.#write({ jsonrpc: "2.0", method, params })
  }

  #handleLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    if (!isRecord(parsed)) return

    // Response to one of our outgoing requests.
    if (typeof parsed.id === "number" && !("method" in parsed)) {
      const pending = this.#pending.get(parsed.id)
      if (pending === undefined) return
      this.#pending.delete(parsed.id)
      this.#prompts.delete(parsed.id)
      if (!this.#prompts.size) this.#flushWaiting()
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      if (isRecord(parsed.error)) {
        const message = typeof parsed.error.message === "string" ? parsed.error.message : "ACP request failed"
        // Only a known ACP sign-in failure may cross the child-start boundary, never raw provider text.
        pending.reject(pending.method === "session/new" && message === "Authentication required"
          ? new AgyAccountConfigurationError("authentication-required")
          : new Error(message))
      } else {
        // Consume in wire order: a notification can follow a response in the same stdout chunk.
        const result = parsed.result
        if (
          (pending.method === "session/new" || pending.method === "session/resume" || pending.method === "session/load")
          && isRecord(result)
        ) {
          if (typeof result.sessionId === "string" && result.sessionId) {
            this.sessionId = result.sessionId
          }
          if (Array.isArray(result.configOptions)) {
            this.#configOptions = result.configOptions
          } else if (pending.method === "session/new") {
            this.#configOptions = result.configOptions
          }
          if (isRecord(result.models) && typeof result.models.currentModelId === "string") {
            this.#legacyModel = result.models.currentModelId
          } else if (pending.method === "session/new") {
            this.#legacyModel = undefined
          }
        } else if ((pending.method === "session/set_config_option" || pending.method === "session/set_model")
          && isRecord(result) && Array.isArray(result.configOptions)) {
          this.#configOptions = result.configOptions
        }
        pending.resolve(parsed.result)
      }
      return
    }

    const method = typeof parsed.method === "string" ? parsed.method : ""
    const params = isRecord(parsed.params) ? parsed.params : {}

    // Incoming request from agy (permission prompt).
    if ("id" in parsed && parsed.id !== undefined) {
      if (method === "session/request_permission") {
        const optionId = selectAutoPermissionOption(params)
        if (!optionId && isRecord(params.toolCall) && typeof params.toolCall.toolCallId === "string") {
          this.#closedReads.add(params.toolCall.toolCallId)
        }
        const result = optionId !== undefined
          ? { outcome: { outcome: "selected", optionId } }
          : { outcome: { outcome: "cancelled" } }
        const local = params.sessionId === undefined || params.sessionId === this.sessionId
        if (local) this.#permissions++
        // Bun can call the write callback inline. Consume the rest of this
        // stdout batch (including cancellations and more permissions) first.
        const flushed = (error?: Error | null) => queueMicrotask(() => {
          if (local && --this.#permissions === 0) this.#flushWaiting(!error)
        })
        try {
          this.#write({ jsonrpc: "2.0", id: parsed.id, result }, flushed)
        } catch (error) {
          flushed(error as Error)
        }
        return
      }
      try {
        this.#write({
          jsonrpc: "2.0",
          id: parsed.id,
          error: { code: -32601, message: `Unsupported client method: ${method}` },
        })
      } catch {
        // ignore if process is closing
      }
      return
    }

    if (method === "session/update") {
      this.#handleSessionUpdate(params)
    }
  }

  skillReads() {
    return this.#skills
  }

  #observeRead(update: JsonRpcRecord): void {
    // Responses leave #pending in wire order, before #promptActive changes in
    // a microtask. A later frame in the same chunk cannot steer a settled turn.
    if (!this.#prompts.size) return
    const id = update.toolCallId
    if (typeof id !== "string" || !id || this.#closedReads.has(id) || !this.#promptActive || this.#aborted || this.#disposed) return
    const entry = this.#reads.get(id) ?? { read: false, path: "" }
    if (update.kind === "read") entry.read = true
    if (isRecord(update.rawInput) && typeof update.rawInput.Path === "string") entry.path = update.rawInput.Path
    if (!entry.read && !entry.path) return
    if (update.status !== "completed" && update.status !== "failed" && update.status !== "cancelled") {
      this.#reads.set(id, entry)
      return
    }
    this.#reads.delete(id)
    this.#closedReads.add(id)
    if (!entry.read || update.status !== "completed" || update.sessionUpdate !== "tool_call_update") return
    const skill = /(?:^|\/)(dispatching|model-guide)\/SKILL\.md$/.exec(entry.path.replaceAll("\\", "/"))?.[1]
    const window = this.#skills
    if (skill === "dispatching") window.dispatching = true
    if (skill !== "model-guide" || !this.#resolveModelGuide) return
    void this.#whenReady(previous => {
      if (this.#skills !== window) return
      this.#sendGuide(previous, window)
    }).catch(() => {})
  }

  #sendGuide(previous: Promise<unknown>, window: SkillReads): void {
    if (!this.#resolveModelGuide) return
    try {
      const { stamp, text } = this.#resolveModelGuide()
      if (!text.trim() || !stamp) return
      // A block array bypasses user journaling and leaves queued parent notes alone.
      const next = this.#sendPromptRequest([{ type: "text", text }])
      this.#queueSteer(next, true)
      // ACP acknowledges a live steer by ending the preceding prompt.
      let failed = false
      const revoke = () => {
        failed = true
        if (window.modelGuideStamp === stamp) window.modelGuideStamp = null
      }
      void next.then(result => { if (isRecord(result) && result.stopReason === "cancelled") revoke() }, revoke)
      void previous.then(result => {
        if (!failed && !this.#aborted && !this.#disposed && isRecord(result) && result.stopReason === "end_turn") {
          window.modelGuideStamp = stamp
        }
      }, () => {})
    } catch {
      // A resolver or transport failure must not unlock the gate or break the ACP reader.
    }
  }

  #handleSessionUpdate(params: JsonRpcRecord): void {
    const update = isRecord(params.update) ? params.update : params
    const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : ""
    if (!this.#replaying && (kind === "tool_call" || kind === "tool_call_update") &&
        (params.sessionId === undefined || params.sessionId === this.sessionId)) this.#observeRead(update)
    if (kind === "usage_update" || kind === "compaction_update" || kind === "compaction") {
      if (params.sessionId !== undefined && params.sessionId !== this.sessionId) return
      if (kind !== "usage_update") {
        if (this.#replaying) return
        this.#skills = { dispatching: false, modelGuideStamp: null, windowGeneration: this.#skills.windowGeneration + 1 }
        for (const id of this.#reads.keys()) this.#closedReads.add(id)
        this.#reads.clear()
        this.#transcript?.resetContext(typeof update.summary === "string" ? update.summary : undefined)
        return
      }
      const { used, size } = update
      if (typeof used === "number" && Number.isFinite(used) && used > 0) {
        this.#transcript?.usage(used, typeof size === "number" && Number.isFinite(size) && size > 0 ? size : undefined)
      }
      return
    }
    if (kind === "config_option_update") {
      if ((params.sessionId === undefined || params.sessionId === this.sessionId) && Array.isArray(update.configOptions)) {
        this.#configOptions = update.configOptions
      }
      return
    }
    if (kind === "available_commands_update" && typeof params.sessionId === "string") {
      const commands = Array.isArray(update.availableCommands) ? update.availableCommands : []
      this.#availableCommandsBySession.set(params.sessionId, commands)
      const waiters = this.#availableCommandsWaiters.get(params.sessionId)
      if (waiters !== undefined) {
        this.#availableCommandsWaiters.delete(params.sessionId)
        for (const resolve of waiters) resolve(commands)
      }
      return
    }
    // Replayed history updates during session/resume or session/load are not new turn output.
    if (this.#replaying) return
    if (kind === "agent_thought_chunk") {
      this.#transcript?.thought(extractTextContent(update.content))
      return
    }
    if (kind === "agent_message_chunk") {
      const delta = extractTextContent(update.content)
      if (delta.length > 0) {
        this.#transcript?.text(delta)
        this.#turnText += delta
        this.#currentMessageText += delta
        this.#lastText = this.#currentMessageText.trim() ? this.#currentMessageText : this.#turnText
        this.#emit({
          type: "message_update",
          message: { role: "assistant", content: [{ type: "text", text: this.#currentMessageText }] },
        })
      }
      return
    }
    if (kind === "tool_call") {
      if (this.#currentMessageText.length > 0) {
        this.#emit({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: this.#currentMessageText }] },
        })
        this.#currentMessageText = ""
        this.#lastText = this.#turnText
      }
      const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : undefined
      const toolName =
        typeof update.title === "string" && update.title.trim().length > 0
          ? update.title.trim()
          : typeof update.kind === "string"
            ? update.kind
            : "tool"
      this.#emit({
        type: "tool_execution_start",
        ...(toolCallId === undefined ? {} : { toolCallId }),
        toolName,
        args: update.rawInput,
      })
      if (toolCallId !== undefined) {
        if (this.#member && agyToolName(update.title, update.kind) === "team_send" && isRecord(update.rawInput)) {
          const to = update.rawInput.to
          if (typeof to === "string" && to !== "lead" && to !== this.#member.memberName && this.#member.members.includes(to)) {
            this.#peerSends.add(toolCallId)
          }
        }
        this.#toolNames.set(toolCallId, toolName)
        this.#transcript?.toolCall(toolCallId, agyToolName(update.title, update.kind), update.rawInput)
      }
      return
    }
    if (kind === "tool_call_update") {
      const status = typeof update.status === "string" ? update.status : ""
      if (status === "completed" || status === "failed" || status === "cancelled") {
        const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : undefined
        const toolName = toolCallId === undefined ? undefined : this.#toolNames.get(toolCallId)
        if (toolCallId !== undefined) {
          this.#toolNames.delete(toolCallId)
          if (this.#peerSends.delete(toolCallId) && status === "completed") this.#sentToPeer = true
        }
        this.#emit({
          type: "tool_execution_end",
          ...(toolCallId === undefined ? {} : { toolCallId }),
          // The task log keeps a tool only by its name (manager/transcript-log.ts).
          ...(toolName === undefined ? {} : { toolName }),
          result: update.rawOutput ?? update.content,
          isError: status === "failed",
        })
        if (toolCallId !== undefined) {
          this.#transcript?.toolResult(toolCallId, update.rawOutput ?? update.content, status === "failed")
        }
      }
    }
  }

  #clearPendingSettleTimer(): void {
    if (this.#pendingClearTimer !== undefined) {
      clearTimeout(this.#pendingClearTimer)
      this.#pendingClearTimer = undefined
    }
  }

  #resolvePendingWaiter(resolution: PendingWorkResolution): boolean {
    this.#clearPendingSettleTimer()
    const waiter = this.#pendingWaiter
    if (waiter === undefined) return false
    this.#pendingWaiter = undefined
    this.#holdingPendingWork = false
    waiter(resolution)
    return true
  }

  #waitForPendingWork(): Promise<PendingWorkResolution> {
    this.#holdingPendingWork = true
    return new Promise<PendingWorkResolution>((resolve) => {
      this.#pendingWaiter = resolve
    })
  }

  #wakePendingWork(text: string, options: { readonly recordInTranscript?: boolean } = {}): Promise<void> {
    this.#assertTransportOpen()
    return new Promise<void>((resolve, reject) => {
      const delivered = this.#resolvePendingWaiter({
        kind: "prompt",
        text,
        ...(options.recordInTranscript === undefined ? {} : { recordInTranscript: options.recordInTranscript }),
        onSent: (error) => {
          if (error !== undefined) reject(error)
          else resolve()
        },
      })
      if (!delivered) {
        reject(new Error("agy acp pending work waiter is no longer active"))
      }
    })
  }

  startTurn(
    promptText: string,
    options: { readonly tracked?: boolean; readonly recordInTranscript?: boolean } = {},
  ): Promise<RunnerOutcome> {
    this.#assertTransportOpen()
    const tracked = options.tracked ?? true
    const firstPrompt = this.#sendPromptRequest(promptText, {
      ...(options.recordInTranscript === undefined ? {} : { recordInTranscript: options.recordInTranscript }),
    })
    this.#turnText = ""
    this.#currentMessageText = ""
    this.#reads.clear()
    this.#closedReads.clear()
    this.#sentToPeer = false
    this.#peerSends.clear()
    this.#aborted = false
    this.#promptActive = true
    this.#holdingPendingWork = false
    this.#turnTracked = tracked
    this.#steeredPrompts = []

    const run = (async (): Promise<RunnerOutcome> => {
      let currentRequest: Promise<unknown> = firstPrompt
      let handoffBounced = false
      while (true) {
        let result: unknown
        try {
          result = await currentRequest
          // ACP ends the previous prompt when a live steer arrives, even while
          // the same work continues. Keep the manager's original outcome pending.
          while (this.#steeredPrompts.length > 0) {
            const steered = await this.#steeredPrompts.shift()
            if (steered !== DROPPED_STEER) result = steered
          }
        } catch (error: unknown) {
          if (this.#aborted) {
            this.#transcript?.endTurn("aborted")
            return { status: "cancelled" }
          }
          const message = error instanceof Error ? error.message : String(error)
          this.#transcript?.endTurn("error", message)
          return {
            status: "error",
            failure: { kind: "child-turn-failed", message, cause: error },
          }
        }
        this.#promptActive = false
        const stopReason = isRecord(result) && typeof result.stopReason === "string" ? result.stopReason : undefined
        if (this.#aborted || this.#disposed || stopReason === "cancelled") {
          this.#transcript?.endTurn("aborted")
          return { status: "cancelled" }
        }
        const turnText = this.#currentMessageText.trim() || this.#turnText.trim()
          || extractTextContent(isRecord(result) ? result.output : undefined).trim()
        if (turnText.length > 0) this.#lastText = turnText
        // The official CLI can surface exhausted subscription quota as an
        // ordinary text chunk followed by end_turn. That is not completed work.
        if (/^⚠\s*Individual quota reached\./.test(turnText)) {
          this.#transcript?.endTurn("error", turnText)
          return { status: "error", failure: { kind: "child-turn-failed", message: turnText } }
        }
        const text = this.#turnText.length > 0 ? this.#currentMessageText : turnText
        const outcome = completedTurn(turnText, stopReason, text)
        this.#transcript?.endTurn(outcome.incomplete === "length" ? "length" : "stop")
        this.#emit({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text }], stopReason: stopReason ?? "end_turn" },
        })
        this.#currentMessageText = ""
        if (this.#pendingWorkCount <= 0) {
          if (!handoffBounced && !outcome.incomplete) {
            const check = evaluateAgyHandoffReturn(turnText)
            if (check.exceeded && !/\[user decides\]/i.test(turnText)) {
              if (this.#member) {
                this.#promptActive = true
                const parking = await this.#isParking(this.#member)
                this.#promptActive = false
                if (this.#aborted || this.#disposed) return { status: "cancelled" }
                if (parking) return outcome
              }
              handoffBounced = true
              try {
                this.#turnText = ""
                this.#promptActive = true
                currentRequest = this.#sendPromptRequest(buildAgyHandoffBounceMessage(check), { recordInTranscript: false })
                continue
              } catch (error) {
                this.#promptActive = false
                if (this.#aborted) return { status: "cancelled" }
                const err = error instanceof Error ? error : new Error(String(error))
                return { status: "error", failure: { kind: "child-turn-failed", message: err.message, cause: err } }
              }
            }
          }
          return outcome
        }
        // Hold this run open while background work is still active/undelivered in the
        // child's rubato-tools MCP session so TaskManager, batch-wake, and residency
        // do not treat the assignment as terminal before the background work finishes.
        const resume = await this.#waitForPendingWork()
        if (resume.kind === "cancelled") return { status: "cancelled" }
        if (resume.kind === "error") {
          return { status: "error", failure: { kind: "child-turn-failed", message: resume.message } }
        }
        if (resume.kind === "cleared") {
          return outcome
        }
        try {
          this.#turnText = ""
          this.#promptActive = true
          currentRequest = this.#sendPromptRequest(resume.text, {
            ...(resume.recordInTranscript === undefined ? {} : { recordInTranscript: resume.recordInTranscript }),
          })
          resume.onSent?.()
        } catch (error) {
          this.#promptActive = false
          const err = error instanceof Error ? error : new Error(String(error))
          resume.onSent?.(err)
          if (this.#aborted) return { status: "cancelled" }
          return { status: "error", failure: { kind: "child-turn-failed", message: err.message, cause: err } }
        }
      }
    })().finally(() => {
      this.#promptActive = false
      this.#holdingPendingWork = false
      this.#turnTracked = false
      this.#currentMessageText = ""
      this.#emit({ type: "agent_end" })
      if (!this.#disposed && !this.#aborted) {
        void this.#inboxPoller?.pollOnce(Date.now())
      }
    })

    // Assign the fresh outcome BEFORE emitting agent_start so TaskManager's
    // self-wake adoption (adoptWake -> adoptRun -> waitForOutcome) sees it.
    this.#currentOutcome = run
    this.#emit({ type: "agent_start" })
    return run
  }

  isRunActive(): boolean {
    return this.#turnTracked
  }

  isPromptActive(): boolean {
    return this.#promptActive
  }

  adoptRun(): void {
    if (this.#promptActive || this.#holdingPendingWork) {
      this.#turnTracked = true
    }
  }

  readTurnFacts(): Promise<ChildTurnFacts> {
    return Promise.resolve({
      streaming: this.#promptActive,
      ...(this.#lastText !== undefined && this.#lastText.trim().length > 0
        ? { lastAssistantText: this.#lastText }
        : {}),
      ...(this.#awaitingWakes.length > 0 ? { awaiting: this.#awaitingWakes } : {}),
      ...(this.#watchingCount > 0 ? { watching: this.#watchingCount } : {}),
    })
  }

  /** Where what this child is told and says is written for the Agents panel (agy-transcript.ts). */
  attachTranscript(transcript: AgyTranscript): void {
    this.#transcript = transcript
  }

  attachControlClose(close: () => void): void {
    this.#controlClose = close
  }

  setAwaitingWakes(items: readonly ChildAwaitedWake[], pendingCount = items.length, watchingCount = 0): void {
    this.#awaitingWakes = items
    this.#pendingWorkCount = Math.max(items.length, Number.isFinite(pendingCount) ? Math.max(0, Math.floor(pendingCount)) : 0)
    this.#watchingCount = Number.isFinite(watchingCount) ? Math.max(0, Math.floor(watchingCount)) : 0
    this.#emit({ type: "awaited_wakes_updated", awaiting: items })
    if (this.#pendingWorkCount > 0) {
      this.#clearPendingSettleTimer()
      return
    }
    if (this.#holdingPendingWork) {
      if (this.#pendingWorkSettleMs === 0) {
        this.#resolvePendingWaiter({ kind: "cleared" })
        return
      }
      if (this.#pendingClearTimer === undefined) {
        this.#pendingClearTimer = setTimeout(() => {
          this.#pendingClearTimer = undefined
          if (this.#pendingWorkCount === 0 && this.#holdingPendingWork) {
            this.#resolvePendingWaiter({ kind: "cleared" })
          }
        }, this.#pendingWorkSettleMs)
        this.#pendingClearTimer.unref?.()
      }
    }
  }

  async deliverBackgroundWake(text: string, customType: string): Promise<void> {
    this.#assertTransportOpen()
    const customMessage = {
      role: "custom",
      customType,
      content: text,
      display: false,
    }
    if (this.#promptActive) {
      await this.steer(text, { recordInTranscript: false })
    } else if (this.#holdingPendingWork) {
      await this.#wakePendingWork(text, { recordInTranscript: false })
    } else {
      this.startTurn(text, { tracked: false, recordInTranscript: false })
    }
    this.#emit({ type: "message_start", message: customMessage })
    this.#emit({ type: "message_end", message: customMessage })
  }

  async #isParking(member: ParsedMemberExtensionEnv): Promise<boolean> {
    // A closed board takes precedence over an earlier peer exchange in the same turn.
    try {
      const tasks = await listTeamTasks(member, { owner: member.memberName })
      if (tasks.length) return tasks.some(task => task.status !== "completed" && task.status !== "deleted")
    } catch {
      // No readable board: rely only on a completed peer send in this turn.
    }
    return this.#sentToPeer
  }

  attachMemberInbox(poller: AgyMemberInboxPoller, member: ParsedMemberExtensionEnv): void {
    this.#member = member
    this.#inboxPoller = poller
  }

  async deliverInboxMessage(
    content: string,
    delivery: "steer" | "queue" | undefined,
    messageIds: readonly string[],
  ): Promise<void> {
    this.#assertTransportOpen()
    const details = messageIds.length > 1
      ? { messageId: messageIds[0], messageIds }
      : { messageId: messageIds[0] }
    const customMessage = {
      role: "custom",
      customType: TEAM_MESSAGE_CUSTOM_TYPE,
      content,
      display: false,
      details,
    }
    if (this.#promptActive) {
      if (delivery === "queue") {
        // Never acknowledge a queued inbox message before it is actually submitted;
        // reject so the poller releases its reservation and delivers cleanly on agent_end.
        throw new Error("agy acp turn is busy")
      }
      await this.steer(content)
    } else if (this.#holdingPendingWork) {
      await this.#wakePendingWork(content)
    } else {
      this.startTurn(content, { tracked: false })
    }
    this.#emit({ type: "message_start", message: customMessage })
    this.#emit({ type: "message_end", message: customMessage })
  }

  async steer(text: string, options: { readonly recordInTranscript?: boolean } = {}): Promise<void> {
    this.#assertTransportOpen()
    if (this.#holdingPendingWork) {
      await this.#wakePendingWork(text, options)
      return
    }
    if (!this.#promptActive) {
      this.startTurn(text, { tracked: true, ...options })
      return
    }
    const sent = await this.#whenReady(() => {
      this.#queueSteer(this.#sendPromptRequest(text, options))
      return true
    })
    if (!sent) throw new Error("AGY prompt ended before steer delivery")
  }

  async deliverToolMedia(prompt: JsonRpcRecord[]): Promise<boolean> {
    const sent = await this.#whenReady(previous => {
      const next = this.#sendPromptRequest(prompt)
      this.#queueSteer(next, true)
      return { previous, next }
    })
    if (!sent) return false
    // AGY resolves the previous request when it absorbs the steer. Never wait for
    // the new request here: the model is still waiting on this very tool call.
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        sent.previous.then(() => true),
        sent.next.then(() => false, () => false),
        new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), 10_000) }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  #flushWaiting(ready = false): void {
    for (const dispatch of this.#waiting.splice(0)) dispatch(ready)
  }

  // Dispatch synchronously in wire order, including when the last permission write drains.
  #whenReady<T>(send: (previous: Promise<unknown>) => T): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const dispatch = (ready: boolean) => {
        const previous = [...this.#prompts.values()].at(-1)
        if (!ready || !previous || !this.#promptActive || this.#disposed || this.#aborted) return resolve(undefined)
        try { resolve(send(previous)) } catch (error) { reject(error) }
      }
      if (this.#permissions && this.#prompts.size && this.#promptActive) this.#waiting.push(dispatch)
      else dispatch(true)
    })
  }

  #queueSteer(next: Promise<unknown>, auxiliary = false): void {
    const tracked = auxiliary ? next.catch(error => {
      if (/can't add this prompt|waiting for a permission or question answer/i.test(error.message)) return DROPPED_STEER
      throw error
    }) : next
    // A later prompt may fail before an earlier one settles. The original
    // outcome above owns that failure; avoid an unhandled rejection meanwhile.
    tracked.catch(() => {})
    this.#steeredPrompts.push(tracked)
  }

  async followUp(text: string): Promise<void> {
    this.#assertTransportOpen()
    if (this.#holdingPendingWork) {
      await this.#wakePendingWork(text)
      return
    }
    if (this.#currentOutcome !== undefined && this.#promptActive) {
      await this.#currentOutcome.catch(() => undefined)
    }
    this.startTurn(text, { tracked: true })
  }

  async abort(): Promise<void> {
    this.#aborted = true
    this.#promptActive = false
    this.#turnTracked = false
    this.#resolvePendingWaiter({ kind: "cancelled" })
    if (this.sessionId !== undefined) {
      this.notify("session/cancel", { sessionId: this.sessionId })
    }
    await this.dispose()
  }

  subscribe(listener: ManagedChildListener): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  waitForOutcome(): Promise<RunnerOutcome> {
    return this.#currentOutcome ?? Promise.resolve({ status: "completed", finalResponse: this.#lastText ?? "" })
  }

  lastAssistantText(): string | undefined {
    return this.#lastText
  }

  terminate(options?: TerminateOptions): Promise<void> {
    if (this.#terminatePromise !== undefined) return this.#terminatePromise
    this.#terminatePromise = (async () => {
      this.#inboxPoller?.shutdown()
      this.#controlClose?.()
      this.#disposed = true
      this.#flushWaiting()
      this.#promptActive = false
      this.#turnTracked = false
      this.#resolvePendingWaiter({ kind: "cancelled" })
      try {
        this.#child.stdin.end()
      } catch {
        // ignore
      }
      const terminateOptions =
        options?.sigkillDelayMs !== undefined
          ? options
          : { ...options, sigkillDelayMs: this.#terminateGraceMs }
      await terminateRpcChild(this.#child, terminateOptions)
      this.#release()
    })()
    return this.#terminatePromise
  }

  async dispose(): Promise<void> {
    this.#inboxPoller?.shutdown()
    this.#controlClose?.()
    if (this.#disposed) {
      this.#release()
      return
    }
    this.#disposed = true
    this.#flushWaiting()
    this.#promptActive = false
    this.#turnTracked = false
    this.#resolvePendingWaiter({ kind: "cancelled" })
    try {
      this.#child.stdin.end()
    } catch {
      // ignore
    }
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      try {
        this.#child.kill("SIGTERM")
      } catch {
        // ignore
      }
    }
    this.#release()
  }
}

async function waitForPromiseOrTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  if (timeoutMs <= 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export function createAgyManagedRunner(options: AgyRunnerOptions = {}): ManagedRunner {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const maxConcurrent = options.maxConcurrent === undefined ? Number.POSITIVE_INFINITY : Math.max(1, options.maxConcurrent)
  const clientInfo = options.clientInfo ?? DEFAULT_CLIENT_INFO
  const findBinary = options.findBinary ?? findLocalAgySync
  let activeCount = 0

  async function launchSession(
    spec: ManagedStartSpec,
    resumeTarget?: { readonly sessionPath: string },
  ): Promise<ManagedChildHandle> {
    const savedSession = resumeTarget === undefined ? undefined : readAgyTranscriptSession(resumeTarget.sessionPath)
    if (resumeTarget !== undefined && savedSession === undefined) {
      throw new RunnerError({
        kind: "session_unavailable",
        message: `AGY session transcript at ${resumeTarget.sessionPath} has no valid ACP session header.`,
      })
    }
    if (activeCount >= maxConcurrent) {
      throw new RunnerError({
        kind: "session-create-failed",
        message: `Only ${maxConcurrent} agy agent may run at a time. Wait for the active agy agent to finish.`,
      })
    }
    const binary = findBinary(env, platform)
    if (binary === undefined) {
      throw new RunnerError({
        kind: "model_unavailable",
        message: "Official `agy` CLI was not found on PATH or ~/.local/bin.",
      })
    }

    const home = resolveAgyUserHome(env, platform)
    let profileArgs: readonly string[]
    try {
      profileArgs = resolveMainAgyProfileArgs(env, home)
    } catch (error) {
      throw new RunnerError({
        kind: "session-create-failed",
        message: error instanceof Error ? error.message : String(error),
        cause: error,
      })
    }
    const cleanEnv = agyProfileEnv(minimalAgyEnv(env, home), profileArgs, env, platform)
    const isMember = isTeamMemberProcess(spec.memberEnv)
    const expectedAgent = isMember ? TEAMMATE_AGENT_NAME : WORKER_AGENT_NAME
    const overrideAgent = options.defaultAgent?.trim() || env.RUBATO_AGY_AGENT?.trim() || undefined
    if (overrideAgent === DEFAULT_AGENT_NAME) {
      throw new RunnerError({
        kind: "session-create-failed",
        message: `AGY child sessions cannot use ${DEFAULT_AGENT_NAME}; expected ${expectedAgent}.`,
      })
    }
    if (isMember && overrideAgent === WORKER_AGENT_NAME) {
      throw new RunnerError({
        kind: "session-create-failed",
        message: `AGY team members must run as ${TEAMMATE_AGENT_NAME}, not ${WORKER_AGENT_NAME}.`,
      })
    }
    const preferredAgent = overrideAgent ?? expectedAgent
    const agentArgs = await resolveAgentArg(binary, preferredAgent, spec.cwd, cleanEnv, {
      ...(options.agentVerifyTimeoutMs === undefined ? {} : { timeoutMs: options.agentVerifyTimeoutMs }),
      ...(options.agentVerifyRetryDelaysMs === undefined ? {} : { retryDelaysMs: options.agentVerifyRetryDelaysMs }),
    })
    const requestedRole = spec.memberEnv?.RUBATO_PI_ROLE?.trim()
    if (requestedRole === "lead") {
      throw new RunnerError({
        kind: "session-create-failed",
        message: "AGY child sessions cannot run with RUBATO_PI_ROLE=lead.",
      })
    }
    const childRole = requestedRole || (isMember ? "owner" : "agent")
    // AGY starts from a stripped environment. Its MCP parent must still publish in the
    // same profile as the lead; only profile paths cross here, never credentials.
    const profileDirs: Record<string, string> = {}
    for (const key of ["RUBATO_AGENT_CONTROL_DIR", "RUBATO_AGY_SPEED_DIR", "T3CODE_HOME",
      "RUBATO_AGENT_ALLOCATION_CONFIG", "RUBATO_QUOTA_CACHE_PATH"]) {
      const value = env[key]?.trim()
      if (value) profileDirs[key] = value
    }
    const effectiveChildEnv: Record<string, string> = {
      ...(spec.memberEnv ?? {}),
      RUBATO_PI_ROLE: childRole,
      ...(isAgyAgentModel(spec.model) ? { RUBATO_AGY_MODEL: agyModelSlug(spec.model) } : {}),
      ...(isMember ? { [MEMBER_TOOLS_ONLY_ENV]: "1" } : {}),
    }
    const rubatoToolsMcp = await readEnabledRubatoToolsMcp(
      resolveGeminiDirFromArgs(profileArgs, home),
      preferredAgent,
      { ...effectiveChildEnv, ...profileDirs },
    )
    let liveHandle: AgyAcpChildHandle | undefined
    const controlServer = rubatoToolsMcp
      ? await createChildControlServer(
          options.mcpSettleMs ?? MCP_SETTLE_MS,
          options.mcpReadyTimeoutMs ?? MCP_READY_TIMEOUT_MS,
          {
            skillReads: () => liveHandle?.skillReads() ?? null,
            onWake: async ({ text, customType }) => {
              if (!liveHandle) throw new Error("agy child handle is not ready")
              await liveHandle.deliverBackgroundWake(text, customType)
            },
            onAwaiting: (items, pendingCount, watchingCount) => {
              liveHandle?.setAwaitingWakes(items, pendingCount, watchingCount)
            },
            onMedia: async prompt => liveHandle?.deliverToolMedia(prompt) ?? false,
            onNote: (text) => {
              if (!liveHandle) throw new Error("agy child handle is not ready")
              liveHandle.queueParentNote(text)
            },
          },
        )
      : undefined
    const rubatoToolsMcpWithControl = rubatoToolsMcp && controlServer
      ? {
          ...rubatoToolsMcp,
          env: [
            ...rubatoToolsMcp.env,
            ...Object.entries(controlServer.env)
              .filter(([name]) => name.startsWith("RUBATO_AGY_CHILD_") || name.startsWith("RUBATO_AGY_MCP_READY_"))
              .map(([name, value]) => ({ name, value })),
          ],
        }
      : rubatoToolsMcp
    const spawnEnv = {
      ...cleanEnv,
      ...effectiveChildEnv,
      ...(controlServer ? controlServer.env : {}),
    }

    activeCount += 1
    let released = false
    const releaseSlot = () => {
      if (released) return
      released = true
      activeCount = Math.max(0, activeCount - 1)
    }

    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(binary, ["acp", ...profileArgs, "--sandbox", ...agentArgs], {
        cwd: spec.cwd,
        env: spawnEnv,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      })
    } catch (error) {
      controlServer?.close()
      releaseSlot()
      throw new RunnerError({
        kind: "session-create-failed",
        message: `Failed to start agy acp: ${error instanceof Error ? error.message : String(error)}`,
        cause: error,
      })
    }

    const handle = new AgyAcpChildHandle(
      spec.taskId,
      child,
      releaseSlot,
      options.resolveModelGuide,
      options.terminateGraceMs ?? DEFAULT_TERMINATE_GRACE_MS,
      options.pendingWorkSettleMs ?? DEFAULT_PENDING_WORK_SETTLE_MS,
    )
    liveHandle = handle
    if (controlServer) handle.attachControlClose(controlServer.close)
    try {
      const initResult = await handle.request(
        "initialize",
        {
          protocolVersion: 1,
          clientInfo,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        },
        RPC_TIMEOUT_MS,
      )

      const mcpServers = rubatoToolsMcpWithControl ? [rubatoToolsMcpWithControl] : []
      const availableCommandsWaitMs = options.availableCommandsWaitMs ?? AVAILABLE_COMMANDS_WAIT_MS
      const reopenDelaysMs = options.unreadyReopenDelaysMs ?? UNREADY_SESSION_REOPEN_DELAYS_MS
      let sessionId: string
      if (savedSession !== undefined && resumeTarget !== undefined) {
        const caps = isRecord(initResult) && isRecord(initResult.agentCapabilities)
          ? initResult.agentCapabilities
          : isRecord(initResult) && isRecord(initResult.agent_capabilities)
            ? initResult.agent_capabilities
            : undefined
        const sessionCaps = isRecord(caps?.sessionCapabilities)
          ? caps.sessionCapabilities
          : isRecord(caps?.session_capabilities)
            ? caps.session_capabilities
            : undefined
        const resumeMethod: "session/resume" | "session/load" | undefined =
          sessionCaps?.resume !== undefined
            ? "session/resume"
            : caps?.loadSession === true || caps?.load_session === true || sessionCaps?.load !== undefined
              ? "session/load"
              : undefined
        if (resumeMethod === undefined) {
          throw new RunnerError({
            kind: "session_unavailable",
            message: "Installed agy acp server does not advertise session/resume or session/load.",
          })
        }
        const sessionResumeParams = { sessionId: savedSession.sessionId, cwd: spec.cwd, mcpServers }
        try {
          sessionId = await handle.resumeSession(resumeMethod, sessionResumeParams)
        } catch (error) {
          throw new RunnerError({
            kind: "session_unavailable",
            message: `agy acp ${resumeMethod} failed: ${error instanceof Error ? error.message : String(error)}`,
            cause: error,
          })
        }
        let commands = await handle.waitForAvailableCommands(sessionId, availableCommandsWaitMs)
        for (let attempt = 0; attempt < reopenDelaysMs.length && isUnreadyAgyAvailableCommands(commands); attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, reopenDelaysMs[attempt]))
          await handle.request("session/close", { sessionId }, RPC_TIMEOUT_MS).catch(() => {})
          sessionId = await handle.resumeSession(resumeMethod, sessionResumeParams)
          commands = await handle.waitForAvailableCommands(sessionId, availableCommandsWaitMs)
        }
        handle.attachTranscript(createAgyTranscript(resumeTarget.sessionPath, {
          sessionId,
          cwd: spec.cwd,
          resumedParentId: savedSession.lastEntryId,
        }))
      } else {
        const sessionNewParams = { cwd: spec.cwd, mcpServers }
        sessionId = await handle.openSession(sessionNewParams)
        let commands = await handle.waitForAvailableCommands(sessionId, availableCommandsWaitMs)
        for (let attempt = 0; attempt < reopenDelaysMs.length && isUnreadyAgyAvailableCommands(commands); attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, reopenDelaysMs[attempt]))
          await handle.request("session/close", { sessionId }, RPC_TIMEOUT_MS).catch(() => {})
          sessionId = await handle.openSession(sessionNewParams)
          commands = await handle.waitForAvailableCommands(sessionId, availableCommandsWaitMs)
        }
        handle.attachTranscript(createAgyTranscript(path.join(spec.stateDir, AGY_TRANSCRIPT_FILE), {
          sessionId,
          cwd: spec.cwd,
        }))
      }

      const effort = spec.variant?.trim()
      if (spec.model !== undefined) {
        await handle.setModel({ model: spec.model, ...(effort && { effort }) })
      } else if (effort) await handle.setEffort(effort)

      if (controlServer) {
        const mcpReady = await controlServer.wait(child)
        if (!mcpReady) {
          throw new Error(
            `AGY ${RUBATO_TOOLS_NAME} MCP server did not become ready within ${options.mcpReadyTimeoutMs ?? MCP_READY_TIMEOUT_MS}ms; refusing to start worker without Rubato tools.`,
          )
        }
      }
      const parsedMemberInbox = parseAgyMemberInboxEnv(effectiveChildEnv)
      if (parsedMemberInbox !== undefined) {
        handle.attachMemberInbox(
          startAgyMemberInboxPoller({
            parsed: parsedMemberInbox,
            isBusy: () => handle.isPromptActive(),
            isDisposed: () => child.exitCode !== null || child.killed,
            deliver: (content, delivery, messageIds) =>
              handle.deliverInboxMessage(content, delivery, messageIds),
            ...(options.memberInboxPollMs === undefined ? {} : { pollIntervalMs: options.memberInboxPollMs }),
          }),
          parsedMemberInbox,
        )
      }
      if (resumeTarget === undefined) {
        handle.startTurn(composeInitialPrompt(spec), { tracked: true })
      }
      return handle
    } catch (error) {
      controlServer?.close()
      await handle.dispose()
      if (RunnerError.is(error)) throw error
      throw new RunnerError({
        kind: "session-create-failed",
        message: error instanceof Error ? error.message : String(error),
        cause: error,
      })
    }
  }

  return {
    start(spec: ManagedStartSpec): Promise<ManagedChildHandle> {
      return launchSession(spec)
    },

    resume(spec: ManagedStartSpec, sessionPath: string): Promise<ManagedChildHandle> {
      return launchSession(spec, { sessionPath })
    },
  }
}

/** Route `agy/*` Agent calls to the official `agy acp` runner while keeping all other models on `base`. */
export function wrapRunnerWithAgy(base: ManagedRunner, agyRunner: ManagedRunner): ManagedRunner {
  const hasResume = base.resume !== undefined || agyRunner.resume !== undefined
  return {
    start(spec: ManagedStartSpec): Promise<ManagedChildHandle> {
      if (isAgyAgentModel(spec.model)) return agyRunner.start(spec)
      return base.start(spec)
    },
    ...(!hasResume
      ? {}
      : {
          resume(spec: ManagedStartSpec, sessionPath: string): Promise<ManagedChildHandle> {
            if (isAgyAgentModel(spec.model)) {
              if (agyRunner.resume === undefined) {
                return Promise.reject(
                  new RunnerError({
                    kind: "session_unavailable",
                    message: "agy runner does not support session resume.",
                  }),
                )
              }
              return agyRunner.resume(spec, sessionPath)
            }
            if (base.resume === undefined) {
              return Promise.reject(
                new RunnerError({
                  kind: "session_unavailable",
                  message: "base runner does not support session resume.",
                }),
              )
            }
            return base.resume(spec, sessionPath)
          },
        }),
  }
}
