import { completedTurn } from "../runners/in-process/child-handle"
import type { ChildHandle as InProcessChildHandle, RunnerOutcome } from "../runners/in-process/child-handle"
import { mapExitOutcomeToError } from "../runners/rpc/exit-mapping"
import type { ChildAwaitedWake, ChildModelControl, ChildTurnFacts, RpcChildHandle, RpcEntriesResult, RpcSpawnSpec, RpcSwitchSessionResult } from "../runners/types"

export type { RunnerOutcome } from "../runners/in-process/child-handle"

// The child-event seam the manager subscribes to for transcript logging. `type` is the discriminator;
// the transcript-bearing fields are OPTIONAL so both runners' concrete events (in-process
// ChildSessionEvent and rpc AgentSessionEvent) remain assignable to this widened shape.
export type ManagedChildEvent = {
  readonly type: string
  readonly entry?: unknown
  readonly message?: unknown
  readonly toolCallId?: string
  readonly toolName?: string
  readonly args?: unknown
  readonly input?: unknown
  readonly result?: unknown
  readonly isError?: boolean
  readonly to?: string
  readonly awaiting?: readonly ChildAwaitedWake[]
}

export type ManagedChildListener = (event: ManagedChildEvent) => void

// The ONE handle seam the TaskManager (and todos 10-12) program against. Both runners' divergent
// handle surfaces are normalized here: a promise-returning dispose, an optional pid/sessionId, and a
// single waitForOutcome() that yields the unified RunnerOutcome for either runner.
export type ManagedChildHandle = ChildModelControl & {
  readonly task_id: string
  readonly sessionId: string | undefined
  readonly pid: number | undefined
  readonly spawnSpec?: RpcSpawnSpec
  // Whether the run the record calls "running" is still going. Absent means unknown.
  isRunActive?(): boolean
  // Track a turn the child's own background work woke after its run settled.
  adoptRun?(): void
  steer(text: string): Promise<void>
  followUp(text: string): Promise<void>
  abort(): Promise<void>
  subscribe(listener: ManagedChildListener): () => void
  waitForOutcome(): Promise<RunnerOutcome>
  switchSession?(sessionPath: string): Promise<RpcSwitchSessionResult>
  getEntries?(since?: string): Promise<RpcEntriesResult>
  // A resident child's own turns (team inbox wakes) and the waits that will wake it; rpc only.
  readTurnFacts?(): Promise<ChildTurnFacts>
  // Partial assistant text captured so far (used by interrupt to preserve work-in-progress).
  lastAssistantText(): string | undefined
  terminate?(): Promise<void>
  dispose(): Promise<void>
}

export function adaptInProcessHandle(handle: InProcessChildHandle): ManagedChildHandle {
  return {
    task_id: handle.task_id,
    sessionId: handle.sessionId,
    pid: undefined,
    ...(handle.setModel && { setModel: handle.setModel.bind(handle) }),
    isRunActive: () => handle.isRunActive(),
    adoptRun: () => handle.adoptRun(),
    steer: (text) => handle.steer(text),
    followUp: (text) => handle.followUp(text),
    abort: () => handle.abort(),
    subscribe: (listener) => handle.subscribe(listener),
    waitForOutcome: () => handle.waitForIdle(),
    lastAssistantText: () => handle.lastAssistantText(),
    dispose: () => handle.dispose(),
  }
}

export function adaptRpcHandle(handle: RpcChildHandle): ManagedChildHandle {
  const switchSession = handle.switchSession
  const getEntries = handle.getEntries
  const readTurnFacts = handle.readTurnFacts
  const isRunActive = handle.isRunActive
  const adoptRun = handle.adoptRun
  return {
    task_id: handle.task_id,
    get sessionId() {
      return handle.sessionId
    },
    get pid() {
      return handle.pid
    },
    ...(handle.spawnSpec === undefined ? {} : { spawnSpec: handle.spawnSpec }),
    ...(handle.setModel && { setModel: handle.setModel.bind(handle) }),
    ...(handle.pendingModel && { pendingModel: handle.pendingModel.bind(handle) }),
    ...(handle.onDeferredModelApplied && { onDeferredModelApplied: handle.onDeferredModelApplied.bind(handle) }),
    ...(isRunActive === undefined ? {} : { isRunActive: () => isRunActive.call(handle) }),
    ...(adoptRun === undefined ? {} : { adoptRun: () => adoptRun.call(handle) }),
    steer: (text) => handle.steer(text),
    followUp: (text) => handle.followUp(text),
    abort: () => handle.abort(),
    subscribe: (listener) => handle.subscribe(listener),
    waitForOutcome: () => handle.waitForOutcome === undefined ? rpcOutcome(handle) : handle.waitForOutcome(),
    ...(switchSession === undefined ? {} : { switchSession: (sessionPath: string) => switchSession(sessionPath) }),
    ...(getEntries === undefined ? {} : { getEntries: (since?: string) => getEntries(since) }),
    ...(readTurnFacts === undefined ? {} : { readTurnFacts: () => readTurnFacts() }),
    lastAssistantText: () => handle.lastAssistantText(),
    terminate: () => handle.terminate(),
    dispose: () => handle.dispose(),
  }
}

async function rpcOutcome(handle: RpcChildHandle): Promise<RunnerOutcome> {
  await handle.waitForIdle()
  const exit = handle.exitOutcome()
  if (exit !== undefined && exit.kind !== "clean") {
    const facts = mapExitOutcomeToError(exit, { alreadyTerminal: false })
    const message = facts?.error_message ?? "RPC child terminated abnormally"
    return { status: "error", failure: { kind: "child-prompt-failed", message }, killed: facts?.killed === true }
  }
  // A user-requested abort is a cancellation, never a turn failure. Handles that expose the tracked
  // per-turn outcome never reach here; this fallback serves legacy/custom handles only.
  if (handle.wasAbortedByUser?.() === true) return { status: "cancelled" }

  const hasTerminalReader = handle.terminalAssistantMessage !== undefined
  const terminal = handle.terminalAssistantMessage?.()
  if (terminal?.stopReason === "error" || terminal?.stopReason === "aborted") {
    return {
      status: "error",
      failure: {
        kind: "child-turn-failed",
        message: terminal.errorMessage ?? `child turn ended with stopReason "${terminal.stopReason}"`,
      },
    }
  }

  // Legacy handles without the observation seam retain their prior text behavior, so a revived turn
  // cannot silently reuse the previous turn's final text.
  const finalResponse = hasTerminalReader ? terminal?.text : handle.lastAssistantText()
  if (finalResponse !== undefined && finalResponse.length > 0) return completedTurn(finalResponse, terminal?.stopReason)
  // A terminal message that stopped normally with no text ended the turn without a final message.
  if (hasTerminalReader && terminal?.stopReason === "stop") return { status: "completed", finalResponse: "" }
  return {
    status: "error",
    failure: {
      kind: "child-turn-failed",
      message: terminal?.errorMessage ?? "child turn produced no assistant output",
    },
  }
}

export async function discardManagedHandle(handle: ManagedChildHandle): Promise<void> {
  try {
    if (handle.terminate !== undefined) await handle.terminate()
  } finally {
    await handle.dispose()
  }
}

export async function discardRpcHandle(handle: RpcChildHandle): Promise<void> {
  try {
    await handle.terminate()
  } finally {
    await handle.dispose()
  }
}

