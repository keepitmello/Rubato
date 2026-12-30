import type { ChildProcess } from "node:child_process"
import type { RpcResponse, RpcSessionState } from "@earendil-works/pi-coding-agent"
import { log } from "@rubato/utils"

import type { RunnerOutcome } from "../in-process/child-handle"
import type { PendingWorkHoldOptions } from "../in-process/child-handle"
import type {
  ChildAwaitedWake,
  ChildEventListener,
  ChildExitOutcome,
  ChildTurnFacts,
  RpcChildHandle,
  RpcTerminalAssistantMessage,
  TerminateOptions,
} from "../types"
import { type RpcStreamingBehavior, isBusyChildRejection } from "./delivery-semantics"
import { RpcCommandError } from "./errors"
import { rpcModelControl } from "./model-control"
import { classifyChildExit } from "./exit-mapping"
import { isHarmlessRpcShutdownError, type RpcProtocolClient } from "./protocol-client"
import { terminateRpcChild } from "./terminate"
import { agentEndOutcome, exitTurnOutcome, extractAssistantText, promptFailureOutcome } from "./turn-outcome"

/**
 * The terminal extension's answer to "what will still wake this session"
 * (harness/pi-runtime/features/terminal pending-work.ts terminalAwaitedWakes), asked through the
 * engine's extension-rpc command the same way the app asks a lead.
 */
export const CHILD_AWAITED_WAKES_REQUEST = "rubato.terminal.awaited-wakes"
const CHILD_PENDING_WORK_REQUESTS = [
  "rubato.task.pending-work",
  "rubato.terminal.pending-work",
  "rubato.research.pending-work",
  "rubato.codemode.pending-work",
] as const
const DEFAULT_PENDING_WORK_POLL_MS = 250
const DEFAULT_PENDING_WORK_SETTLE_MS = 3_000
const DEFAULT_PENDING_WORK_STUCK_DELIVERY_MS = 90_000
export const HANDOFF_RETURN_BOUNCE_ENTRY_TYPE = "rubato.handoff-return-bounce"

export type CreateRpcChildHandleOptions = {
  readonly client: RpcProtocolClient
  readonly child: ChildProcess
  readonly taskId: string
  readonly heartbeatIntervalMs: number
  readonly now: () => number
  readonly hold?: PendingWorkHoldOptions
}

export type TrackedRpcChildHandle = RpcChildHandle & {
  startInitialPrompt(text: string): Promise<void>
}

/**
 * Assemble the steerable RpcChildHandle over a protocol client: steer/followUp/
 * abort mapping, event fan-out, idle + exit awaiting, final-text tracking, and
 * a get_state liveness heartbeat (records lastSeen only). terminate() delegates
 * to the single-writer terminate module.
 */
export function createRpcChildHandle(options: CreateRpcChildHandleOptions): TrackedRpcChildHandle {
  const { client, child, taskId, heartbeatIntervalMs, now } = options
  const model = rpcModelControl(client, taskId)
  const idleWaiters: Array<() => void> = []
  const outcomeWaiters: Array<(settled: RunnerOutcome) => void> = []
  const exitWaiters: Array<(outcome: ChildExitOutcome) => void> = []
  let reachedIdle = false
  // A turn the parent is waiting on. A turn the child starts on its own is not tracked until adopted.
  let turnTracked = false
  let sessionId: string | undefined
  let finalText: string | undefined
  let turnBaseline: string | undefined
  let turnOutcome: RunnerOutcome | undefined
  let terminalAssistantMessage: RpcTerminalAssistantMessage | undefined
  let abortedByUser = false
  let handoffBouncePending = false
  let lastSeenAt: number | undefined
  let outcome: ChildExitOutcome | undefined
  let holdTimer: ReturnType<typeof setTimeout> | undefined
  let holdGeneration = 0
  let holdingPendingWork = false

  const clearHold = (): void => {
    holdGeneration += 1
    holdingPendingWork = false
    if (holdTimer !== undefined) {
      clearTimeout(holdTimer)
      holdTimer = undefined
    }
  }

  const settleTurn = (settled: RunnerOutcome): void => {
    clearHold()
    if (turnOutcome !== undefined) return
    turnOutcome = settled
    turnTracked = false
    reachedIdle = true
    flush(idleWaiters)
    for (const waiter of outcomeWaiters.splice(0)) waiter(settled)
  }

  const waitForPendingWorkThenSettle = (initialEvent: Parameters<typeof agentEndOutcome>[0]): void => {
    if (holdingPendingWork || outcome !== undefined || abortedByUser) return
    const pollMs = options.hold?.pollMs ?? DEFAULT_PENDING_WORK_POLL_MS
    const settleMs = options.hold?.settleMs ?? DEFAULT_PENDING_WORK_SETTLE_MS
    const stuckDeliveryMs = options.hold?.stuckDeliveryMs ?? DEFAULT_PENDING_WORK_STUCK_DELIVERY_MS
    const clock = options.hold?.now ?? now
    const generation = ++holdGeneration
    holdingPendingWork = true
    let settledOnce = false
    let stuckSince: number | undefined
    let latestEndEvent = initialEvent

    const schedule = (delayMs: number, step: () => void): void => {
      if (holdGeneration !== generation || outcome !== undefined || abortedByUser) return
      if (holdTimer !== undefined) clearTimeout(holdTimer)
      holdTimer = setTimeout(() => {
        holdTimer = undefined
        if (holdGeneration !== generation || outcome !== undefined || abortedByUser) return
        step()
      }, delayMs)
      holdTimer.unref?.()
    }

    const finish = (): void => {
      if (holdGeneration !== generation) return
      settleTurn(abortedByUser ? { status: "cancelled" } : agentEndOutcome(latestEndEvent, turnBaseline, finalText, terminalAssistantMessage))
    }

    const check = async (): Promise<void> => {
      if (holdGeneration !== generation || outcome !== undefined || abortedByUser || client.exited) {
        if (holdGeneration === generation && outcome === undefined) finish()
        return
      }
      const pending = await readChildPendingWork(client)
      if (holdGeneration !== generation || outcome !== undefined || abortedByUser || client.exited) {
        if (holdGeneration === generation && outcome === undefined) finish()
        return
      }
      if (pending.active === 0 && pending.undelivered === 0) {
        if (settledOnce) {
          finish()
          return
        }
        settledOnce = true
        schedule(settleMs, () => {
          void check()
        })
        return
      }
      settledOnce = false
      if (pending.active === 0) {
        stuckSince ??= clock()
        if (clock() - stuckSince >= stuckDeliveryMs) {
          finish()
          return
        }
      } else {
        stuckSince = undefined
      }
      schedule(pollMs, () => {
        void check()
      })
    }

    // Start checking immediately; only defer settlement if something is actually pending.
    void (async () => {
      if (holdGeneration !== generation || outcome !== undefined || abortedByUser || client.exited) {
        if (holdGeneration === generation && outcome === undefined) finish()
        return
      }
      const pending = await readChildPendingWork(client)
      if (holdGeneration !== generation || outcome !== undefined || abortedByUser || client.exited) {
        if (holdGeneration === generation && outcome === undefined) finish()
        return
      }
      if (pending.active === 0 && pending.undelivered === 0) {
        finish()
        return
      }
      if (pending.active === 0) stuckSince = clock()
      schedule(pollMs, () => {
        void check()
      })
    })()
  }

  client.onEvent((event) => {
    if (isHandoffBounceEntryEvent(event)) {
      clearHold()
      handoffBouncePending = true
      terminalAssistantMessage = undefined
      finalText = undefined
      turnBaseline = undefined
      return
    }
    if (event.type === "agent_start" && holdingPendingWork) {
      // A background completion woke the child before the hold cleared: keep this run open for that turn.
      clearHold()
      terminalAssistantMessage = undefined
      return
    }
    if (event.type === "message_end") {
      const terminal = extractTerminalAssistantMessage(event.message)
      if (terminal !== undefined) {
        terminalAssistantMessage = terminal
        finalText = terminal.text ?? finalText
      }
    }
    if (event.type === "agent_end" && !event.willRetry) {
      if (handoffBouncePending && !abortedByUser) {
        handoffBouncePending = false
        terminalAssistantMessage = undefined
        finalText = undefined
        turnBaseline = undefined
        return
      }
      handoffBouncePending = false
      model.onIdle()
      if (abortedByUser || outcome !== undefined || client.exited || !turnTracked) {
        settleTurn(abortedByUser ? { status: "cancelled" } : agentEndOutcome(event, turnBaseline, finalText, terminalAssistantMessage))
        return
      }
      const endOutcome = agentEndOutcome(event, turnBaseline, finalText, terminalAssistantMessage)
      if (endOutcome.status === "error" || endOutcome.status === "cancelled") {
        settleTurn(endOutcome)
        return
      }
      waitForPendingWorkThenSettle(event)
    }
  })

  const heartbeat = setInterval(() => {
    if (client.exited || child.stdin?.writableEnded || child.stdin?.destroyed) return
    client
      .send({ type: "get_state" })
      .then((response) => {
        lastSeenAt = now()
        sessionId = readSessionId(response) ?? sessionId
      })
      .catch((error: unknown) => {
        if (client.exited || isHarmlessRpcShutdownError(error)) return
        log("senpi-task heartbeat get_state failed", { taskId, error: String(error) })
      })
  }, heartbeatIntervalMs)
  heartbeat.unref?.()

  const settleExit = (built: ChildExitOutcome): void => {
    if (outcome) {
      return
    }
    outcome = built
    clearInterval(heartbeat)
    flush(idleWaiters)
    if (turnOutcome === undefined) settleTurn(exitTurnOutcome(built, finalText))
    for (const waiter of exitWaiters.splice(0)) {
      waiter(built)
    }
  }

  child.once("error", (error) => settleExit(classifyChildExit({ code: null, signal: null, error, pid: child.pid, stderr: client.stderrTail })))
  child.once("close", (code, signal) => settleExit(classifyChildExit({ code, signal, pid: child.pid, stderr: client.stderrTail })))

  const runCommand = async (command: Parameters<RpcProtocolClient["send"]>[0], label: string): Promise<void> => {
    const response = await client.send(command)
    assertOk(response, label)
  }

  const beginTurn = (): void => {
    if (outcome !== undefined) return
    if (reachedIdle || turnOutcome !== undefined) {
      reachedIdle = false
      turnOutcome = undefined
    }
    turnTracked = true
    terminalAssistantMessage = undefined
    abortedByUser = false
    handoffBouncePending = false
    turnBaseline = finalText
  }

  // Deliver with explicit queueing semantics, retrying as followUp when the child answers
  // "busy". Without this a mid-run delivery is rejected outright and aborts the child.
  const deliverPrompt = async (text: string, streamingBehavior: RpcStreamingBehavior): Promise<void> => {
    try {
      await runCommand({ type: "prompt", message: text, streamingBehavior }, "prompt")
    } catch (error) {
      if (streamingBehavior === "followUp" || !isBusyChildRejection(error)) throw error
      await runCommand({ type: "prompt", message: text, streamingBehavior: "followUp" }, "prompt")
    }
  }

  const runPrompt = async (text: string, streamingBehavior: RpcStreamingBehavior = "steer"): Promise<void> => {
    const settling = model.settling()
    if (settling) await settling
    beginTurn()
    try {
      await deliverPrompt(text, streamingBehavior)
    } catch (error) {
      settleTurn(promptFailureOutcome(error))
      throw error
    }
  }

  return {
    task_id: taskId,
    setModel: model.setModel,
    pendingModel: model.pendingModel,
    onDeferredModelApplied: model.onDeferredModelApplied,
    get sessionId() {
      return sessionId
    },
    get pid() {
      return child.pid ?? undefined
    },
    isRunActive: () => turnTracked,
    adoptRun: () => {
      if (turnTracked) return
      beginTurn()
    },
    // AgentSend is documented to ALWAYS steer into the addressed child, so a steer that the
    // host rejects as busy degrades to followUp queueing rather than failing the delivery.
    steer: async (text) => {
      beginTurn()
      try {
        await runCommand({ type: "steer", message: text }, "steer")
      } catch (error) {
        if (!isBusyChildRejection(error)) throw error
        await deliverPrompt(text, "followUp")
      }
    },
    followUp: (text) => runPrompt(text, "followUp"),
    abort: () => {
      abortedByUser = true
      clearHold()
      return runCommand({ type: "abort" }, "abort")
    },
    subscribe: (listener: ChildEventListener) => client.onEvent(listener),
    waitForIdle: () =>
      reachedIdle || outcome ? Promise.resolve() : new Promise<void>((resolve) => idleWaiters.push(resolve)),
    waitForOutcome: () =>
      turnOutcome !== undefined
        ? Promise.resolve(turnOutcome)
        : outcome === undefined
          ? new Promise<RunnerOutcome>((resolve) => outcomeWaiters.push(resolve))
          : Promise.resolve(exitTurnOutcome(outcome, finalText)),
    lastAssistantText: () => finalText,
    terminalAssistantMessage: () => terminalAssistantMessage,
    wasAbortedByUser: () => abortedByUser,
    lastSeen: () => lastSeenAt,
    exitOutcome: () => outcome,
    waitForExit: () => (outcome ? Promise.resolve(outcome) : new Promise<ChildExitOutcome>((resolve) => exitWaiters.push(resolve))),
    dispose: () => {
      clearHold()
      clearInterval(heartbeat)
      client.detach()
      return Promise.resolve()
    },
    terminate: (terminateOptions?: TerminateOptions) => terminateRpcChild(child, terminateOptions),
    startInitialPrompt: (text) => runPrompt(text),
    readTurnFacts: () => readTurnFacts(client),
  }
}

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

async function readChildPendingWork(client: RpcProtocolClient): Promise<{ readonly active: number; readonly undelivered: number }> {
  if (client.exited) return { active: 0, undelivered: 0 }
  const results = await Promise.all(
    CHILD_PENDING_WORK_REQUESTS.map((name) =>
      client
        .send({ type: "extension_request", name } as unknown as Parameters<RpcProtocolClient["send"]>[0])
        .catch(() => undefined),
    ),
  )
  let active = 0
  let undelivered = 0
  for (const response of results) {
    if (response?.success !== true) continue
    const data = (response as { readonly data?: unknown }).data
    if (typeof data !== "object" || data === null) continue
    active += countOf((data as { readonly active?: unknown }).active)
    undelivered += countOf((data as { readonly undelivered?: unknown }).undelivered)
  }
  return { active, undelivered }
}

async function readTurnFacts(client: RpcProtocolClient): Promise<ChildTurnFacts> {
  if (client.exited) return {}
  const ask = (command: Parameters<RpcProtocolClient["send"]>[0]) => client.send(command).catch(() => undefined)
  const [state, text, wakes, pendingWork] = await Promise.all([
    ask({ type: "get_state" }),
    ask({ type: "get_last_assistant_text" }),
    // extension_request is the engine's own RPC command (pi-runtime extension-rpc patch).
    ask({ type: "extension_request", name: CHILD_AWAITED_WAKES_REQUEST } as unknown as Parameters<RpcProtocolClient["send"]>[0]),
    ask({ type: "extension_request", name: "rubato.terminal.pending-work" } as unknown as Parameters<RpcProtocolClient["send"]>[0]),
  ])
  const streaming = state?.success === true && state.command === "get_state" ? state.data.isStreaming : undefined
  const lastText = text?.success === true && text.command === "get_last_assistant_text" ? text.data.text : undefined
  const awaiting = wakes?.success === true ? awaitedWakesOf((wakes as { data?: unknown }).data) : undefined
  const watching = pendingWork?.success === true ? watchingCountOf((pendingWork as { data?: unknown }).data) : undefined
  return {
    ...(typeof streaming === "boolean" ? { streaming } : {}),
    ...(typeof lastText === "string" && lastText.trim().length > 0 ? { lastAssistantText: lastText } : {}),
    ...(awaiting === undefined ? {} : { awaiting }),
    ...(watching !== undefined && watching > 0 ? { watching } : {}),
  }
}

function watchingCountOf(data: unknown): number | undefined {
  const watching = typeof data === "object" && data !== null ? (data as { watching?: unknown }).watching : undefined
  return typeof watching === "number" && Number.isFinite(watching) && watching > 0 ? Math.floor(watching) : undefined
}

function awaitedWakesOf(data: unknown): readonly ChildAwaitedWake[] | undefined {
  const items = typeof data === "object" && data !== null ? (data as { items?: unknown }).items : undefined
  if (!Array.isArray(items)) return undefined
  return items.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return []
    const { id, description } = item as { id?: unknown; description?: unknown }
    if (typeof id !== "string" || id.length === 0) return []
    return [{ id, description: typeof description === "string" && description.length > 0 ? description : id }]
  })
}

function flush(waiters: Array<() => void>): void {
  for (const waiter of waiters.splice(0)) {
    waiter()
  }
}

function assertOk(response: RpcResponse, label: string): void {
  if (!response.success) {
    throw new RpcCommandError(label, response.error)
  }
}

function readSessionId(response: RpcResponse): string | undefined {
  if (response.command !== "get_state" || !response.success) {
    return undefined
  }
  const state: RpcSessionState = response.data
  return state.sessionId
}

function extractTerminalAssistantMessage(message: unknown): RpcTerminalAssistantMessage | undefined {
  if (typeof message !== "object" || message === null) return undefined
  const record = message as Record<string, unknown>
  if (record.role !== "assistant") return undefined
  const text = extractAssistantText(record)
  const stopReason = typeof record.stopReason === "string" ? record.stopReason : undefined
  const errorMessage = typeof record.errorMessage === "string" ? record.errorMessage : undefined
  return {
    ...(text === undefined ? {} : { text }),
    ...(stopReason === undefined ? {} : { stopReason }),
    ...(errorMessage === undefined ? {} : { errorMessage }),
  }
}

function isHandoffBounceEntryEvent(event: unknown): boolean {
  if (typeof event !== "object" || event === null) return false
  const record = event as { readonly type?: unknown; readonly entry?: unknown }
  if (record.type !== "entry_appended" || typeof record.entry !== "object" || record.entry === null) return false
  return (record.entry as { readonly customType?: unknown }).customType === HANDOFF_RETURN_BOUNCE_ENTRY_TYPE
}
