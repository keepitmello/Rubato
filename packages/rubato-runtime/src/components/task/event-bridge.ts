import type { SessionShutdownEvent } from "@earendil-works/pi-coding-agent"
import type { TeamBatchWake } from "@rubato/task"

import type { ComponentContext, SenpiExtensionAPI } from "../../extension/types"
import type { TaskEngine } from "./engine"
import type { LeadPollerLifecycle } from "./lead-poller-lifecycle"
import type { ResumptionChannelEmitter } from "./resumption-channel-emitter"
import type { LiveTaskContext } from "./runtime-context"
import { wireReloadGuard } from "./reload-guard"
import type { SessionTransitionBridge } from "./session-transition-bridge"
import type { TaskStatusUi } from "./status-ui"
import { wireTaskRpcBridge } from "./task-rpc-bridge"
import type { TeamBoardRpcBridge } from "./team-board-rpc-bridge"

type EventBridgeState = {
  readonly env?: NodeJS.ProcessEnv
  readonly reconcileTeamMailbox: () => Promise<void>
  readonly leadPollers: Pick<LeadPollerLifecycle, "tick" | "shutdown">
  readonly resumptionChannels: Pick<ResumptionChannelEmitter, "emitSessionStart" | "emitShutdown">
  // The team batch wake. Evaluated on every edge that can newly make "the whole batch is finished"
  // true: session start (a restart may owe a wake the previous process never delivered), and each
  // mailbox tick (the last fact can arrive after every member already parked). Store mutations cover
  // the member turn ends themselves.
  readonly teamBatchWake: Pick<TeamBatchWake, "evaluate">
  // Lead-only board snapshots for the RPC host; follows the same session lifecycle as task snapshots.
  readonly teamBoard?: Pick<TeamBoardRpcBridge, "attach" | "detach" | "dispose">
}

// Session start runs the durable recovery chain in strict order: flush/drop buffered completions
// BEFORE reconcile (revived children must not double-deliver buffered terminals), revive/reattach
// the resumed session's children (undefined session id still runs the legacy crash-orphan sweep),
// re-observe owned-member liveness, reclaim mailbox reservations, redeliver unnotified completions,
// await TTL cleanup (its retention predicate keeps anything with an undelivered notification, so
// cleanup cannot delete what the previous step just queued), then poll owned leads and sync status.
export function wireEventBridge(
  pi: SenpiExtensionAPI,
  ctx: ComponentContext,
  engine: TaskEngine,
  statusUi: TaskStatusUi,
  transitions: SessionTransitionBridge,
  state: EventBridgeState,
): void {
  const taskRpc = wireTaskRpcBridge(pi, engine, ctx.idleCoordinator, state.env)
  const unsubscribeTaskSnapshots = engine.onStoreMutation(() => taskRpc.sync())
  wireReloadGuard(pi, engine.manager)

  // A child that finishes once the session started closing must not wake it: the turn would be
  // refused or killed with the session, yet the completion would count as delivered. Buffered, it
  // stays undelivered on disk and the next session_start redelivers it. The closing edge comes
  // before every extension's teardown; session_shutdown below marks it again when none is wired.
  ctx.onSessionClosing?.(() => transitions.onShutdown(engine.runtime.sessionId()))

  pi.on("session_start", async (_payload, eventCtx) => {
    engine.runtime.captureFrom(asLiveContext(eventCtx))
    const sessionId = engine.runtime.sessionId()
    transitions.onSessionStart(sessionId)
    const reconciliation = await engine.lifecycle.reconcileOnSessionStart(sessionId)
    const livenessRecords = new Map<string, ReturnType<typeof engine.manager.get>>()
    for (const outcome of reconciliation.outcomes) {
      const record = engine.manager.get(outcome.task_id)
      // A previous process can persist the terminal transition before its queued team-liveness steer
      // flushes. Re-observe every reconciled record; the notifier filters non-team/non-error states and
      // its persisted liveness epoch suppresses records already delivered in an earlier process.
      if (record !== undefined) livenessRecords.set(record.task_id, record)
    }
    if (sessionId !== undefined) {
      for (const { record } of engine.manager.list({ scope: "parent-session", session_id: sessionId })) {
        livenessRecords.set(record.task_id, record)
      }
    }
    for (const record of livenessRecords.values()) {
      if (record !== undefined) await engine.notifyOwnedMemberLiveness(record)
    }
    await state.resumptionChannels.emitSessionStart()
    await reconcileTeamMailboxBestEffort(ctx, state)
    if (sessionId !== undefined) {
      engine.notifier.reconcileUnnotifiedNotifications({ sessionId, parentState: engine.runtime.parentState() })
    }
    const cleanup = await engine.lifecycle.cleanupExpiredRecords()
    if (cleanup.deleted.length > 0) {
      ctx.logger.info("senpi-task ttl cleanup", { deleted: cleanup.deleted.length, retained: cleanup.retained.length })
    }
    await tickLeadPollersBestEffort(ctx, state)
    await evaluateTeamBatchBestEffort(ctx, state)
    statusUi.scheduleSync()
    await taskRpc.attach()
    state.teamBoard?.attach()
  })

  pi.on("session_before_switch", (_payload, eventCtx) => {
    taskRpc.detach()
    state.teamBoard?.detach()
    engine.runtime.captureFrom(asLiveContext(eventCtx))
    transitions.onBeforeSwitch(engine.runtime.sessionId())
    engine.runtime.clearUi()
  })

  pi.on("session_before_compact", (_payload, eventCtx) => {
    engine.runtime.captureFrom(asLiveContext(eventCtx))
    transitions.onBeforeCompact(engine.runtime.sessionId())
  })

  pi.on("session_compact", (_payload, eventCtx) => {
    engine.runtime.captureFrom(asLiveContext(eventCtx))
    transitions.onCompact(engine.runtime.sessionId())
    statusUi.scheduleSync()
  })

  pi.on("session_shutdown", async (payload, eventCtx) => {
    unsubscribeTaskSnapshots()
    taskRpc.dispose()
    state.teamBoard?.dispose()
    engine.runtime.captureFrom(asLiveContext(eventCtx))
    transitions.onShutdown(engine.runtime.sessionId())
    engine.runtime.clearUi()
    statusUi.dispose()
    state.leadPollers.shutdown()
    await state.resumptionChannels.emitShutdown()
    const shutdownEvent = payload as SessionShutdownEvent
    const parentSessionId = engine.runtime.sessionId()
    const reason = shutdownEvent.reason
    if (parentSessionId === undefined || typeof reason !== "string") {
      ctx.logger.warn(
        "rubato-runtime task session_shutdown skipped: no captured session id or malformed reason",
        { parentSessionId, reason },
      )
      return
    }
    await engine.lifecycle.suspendOnSessionShutdown({ parentSessionId, reason })
  })

  pi.on("model_select", (_payload, eventCtx) => {
    engine.runtime.captureFrom(asLiveContext(eventCtx))
    statusUi.scheduleSync()
  })

  pi.on("agent_end", async (_payload, eventCtx) => {
    const liveContext = asLiveContext(eventCtx)
    engine.runtime.captureFrom(liveContext)
    const coordinator = ctx.idleCoordinator
    if (coordinator !== undefined) queueMicrotask(() => coordinator.flushOnIdle())
    await engine.memberLiveness.acknowledgePersisted(
      () => liveContext.sessionManager?.getSessionFile?.() ?? engine.runtime.sessionFile(),
    )
  })

  pi.on("before_agent_start", (_payload, eventCtx) => {
    engine.runtime.captureFrom(asLiveContext(eventCtx))
    return undefined
  })
}

async function reconcileTeamMailboxBestEffort(ctx: ComponentContext, state: EventBridgeState): Promise<void> {
  try {
    await state.reconcileTeamMailbox()
  } catch (error) {
    ctx.logger.warn("rubato-runtime task session-start team mailbox reclaim failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

async function tickLeadPollersBestEffort(ctx: ComponentContext, state: EventBridgeState): Promise<void> {
  try {
    await state.leadPollers.tick()
  } catch (error) {
    ctx.logger.warn("rubato-runtime task session-start lead poll failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

async function evaluateTeamBatchBestEffort(ctx: ComponentContext, state: EventBridgeState): Promise<void> {
  try {
    await state.teamBatchWake.evaluate()
  } catch (error) {
    ctx.logger.warn("rubato-runtime task team batch wake failed", {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

function asLiveContext(value: unknown): LiveTaskContext {
  return isLiveContext(value) ? value : {}
}

function isLiveContext(value: unknown): value is LiveTaskContext {
  return typeof value === "object" && value !== null
}
