import { log } from "@rubato/utils"

import type { ManagedChildHandle } from "../manager/child-handle"
import { messageability } from "../state"
import type { PendingSteeringEntry, TaskRecord } from "../state"
import { COLD_SEND_TOKENS, coldContextWarningReason, shouldWarnColdRevive } from "./cold-cache"
import {
  DEFAULT_SEND_DELIVERY,
  type CancelOptions,
  type CancelOutcome,
  type InterruptOutcome,
  type SendDelivery,
  type SendInput,
  type SendOutcome,
  type SteeringEngine,
  type SteeringPort,
} from "./types"

const RESULT_FILE_SUGGESTION = "Read the completion's result file for the final result."
const NOT_FOUND_SUGGESTION = "Use /tasks to see available agents in this session."

export function createSteeringEngine(port: SteeringPort): SteeringEngine {
  // Prelaunch steering is DURABLE: messages sent to a still-pending (queued) child append to the
  // record's pending_steering via store.mutate, so the queue survives a process restart (and a
  // session shutdown that suspends the pending child) and drains, in persisted order, when the
  // child eventually launches. The record is the single source of truth - no in-memory shadow.

  function resolve(idOrName: string): TaskRecord | undefined {
    const byId = tryLoad(idOrName)
    if (byId !== undefined) return byId
    return port.store.list().records.find((record) => record.name === idOrName)
  }

  function tryLoad(taskId: string): TaskRecord | undefined {
    try {
      return port.store.load(taskId) ?? undefined
    } catch {
      return undefined
    }
  }

  function nowIso(): string {
    return new Date(port.now()).toISOString()
  }

  async function sendToTask(input: SendInput): Promise<SendOutcome> {
    const record = resolve(input.idOrName)
    if (record === undefined) {
      return { kind: "not_found", reason: `No task found for "${input.idOrName}".`, suggestion: NOT_FOUND_SUGGESTION }
    }
    const denied = scopeDenied(record, input)
    if (denied !== undefined) return denied
    const deliverAs = input.deliverAs ?? DEFAULT_SEND_DELIVERY
    if (record.status === "pending") return enqueuePending(record, input.message, deliverAs)

    const mode = messageability(record.status, record.residency_state)
    const handle = port.liveHandle(record.task_id)
    if (mode === "steer" && handle !== undefined) {
      return steerRunning(record, handle, input.message, deliverAs)
    }

    // Live resident child in a stopped/terminal state (completed, error, interrupted).
    if (handle !== undefined && mode === "revive") {
      const coldWarning = checkColdRevive(record, input.allowCold)
      if (coldWarning !== undefined) return coldWarning
      return reviveTerminal(record, handle, input.message)
    }

    // Never overwrite a live in-process handle (e.g. cancel in flight or lost record still attached).
    if (handle !== undefined) {
      return { kind: "not_continuable", task_id: record.task_id, reason: notContinuableReason(record), suggestion: RESULT_FILE_SUGGESTION }
    }

    // Non-resident child (idle/disposed/evicted/persisted_only/rpc_detached, including cancelled):
    // only explicit AgentSend callers (resumePersisted: true) may resume from a persisted JSONL,
    // never internal notifications (such as team shutdown_approved) and never killed records.
    if (input.resumePersisted === true && port.revivePersisted !== undefined && record.killed !== true) {
      const inspection = port.inspectReviveCache?.(record)
      if (inspection !== undefined && !inspection.hasSession) {
        return { kind: "not_continuable", task_id: record.task_id, reason: notContinuableReason(record), suggestion: RESULT_FILE_SUGGESTION }
      }
      if (input.allowCold !== true && shouldWarnColdRevive(inspection)) {
        return buildColdContextOutcome(record.task_id, inspection.cacheState, inspection.contextTokens)
      }
      const resumed = await port.revivePersisted(record, input.message)
      if (resumed.ok) {
        return { kind: "revived", task_id: record.task_id, run_epoch: resumed.run_epoch }
      }
      if (resumed.kind === "capacity_deferred") {
        return { kind: "capacity_deferred", task_id: record.task_id, reason: resumed.reason }
      }
      return { kind: "not_continuable", task_id: record.task_id, reason: resumed.reason, suggestion: RESULT_FILE_SUGGESTION }
    }

    if (mode === "not-continuable") {
      return { kind: "not_continuable", task_id: record.task_id, reason: notContinuableReason(record), suggestion: RESULT_FILE_SUGGESTION }
    }
    return {
      kind: "not_continuable",
      task_id: record.task_id,
      reason: `Task ${record.task_id} has no resident session in this process.`,
      suggestion: RESULT_FILE_SUGGESTION,
    }
  }

  function checkColdRevive(record: TaskRecord, allowCold?: boolean): SendOutcome | undefined {
    if (allowCold === true) return undefined
    const inspection = port.inspectReviveCache?.(record)
    if (!shouldWarnColdRevive(inspection)) return undefined
    return buildColdContextOutcome(record.task_id, inspection.cacheState, inspection.contextTokens)
  }

  function buildColdContextOutcome(
    taskId: string,
    cacheState: "cold" | "unknown",
    contextTokens: number,
  ): SendOutcome {
    return {
      kind: "cold_context",
      task_id: taskId,
      cache_state: cacheState,
      context_tokens: contextTokens,
      limit: COLD_SEND_TOKENS,
      reason: coldContextWarningReason(taskId, cacheState, contextTokens),
    }
  }

  async function steerRunning(record: TaskRecord, handle: ManagedChildHandle, message: string, deliverAs: SendDelivery): Promise<SendOutcome> {
    // The record lags the run when saving the settled result fails (a full disk): the session is
    // idle, a steer only queues there, and "delivered" would be a lie.
    if (handle.isRunActive?.() === false) {
      return {
        kind: "not_continuable",
        task_id: record.task_id,
        reason: `Task ${record.task_id}'s run has ended, but its record still says running while the result is being saved. The message was not delivered.`,
        suggestion: "Send it again in a moment; once the record shows the result, the send starts a new run.",
      }
    }
    if (deliverAs === "steer") await handle.steer(message)
    else await handle.followUp(message)
    // The run epoch scopes this send to the run it steered: a later revive starts a fresh epoch,
    // and counting sends per epoch is what keeps a new run's messages off the prior run's tally.
    port.store.appendEvent(record.task_id, {
      type: "steered",
      payload: { delivered: deliverAs, run_epoch: record.notification.run_epoch },
    })
    return { kind: "steered", task_id: record.task_id, status: record.status, delivered: deliverAs }
  }

  async function reviveTerminal(record: TaskRecord, handle: ManagedChildHandle, message: string): Promise<SendOutcome> {
    const reservation = port.reserveForRevive(record.task_id)
    if (!reservation.ok) {
      return { kind: "capacity_deferred", task_id: record.task_id, reason: "Task capacity is full; retry explicitly." }
    }
    try {
      // Revive is a follow-up prompt on the SAME session (codex followup_task), not a fresh child.
      await handle.followUp(message)
      const revived = buildRevived(record, nowIso())
      port.store.replace(revived)
      port.store.appendEvent(record.task_id, { type: "revived", payload: { run_epoch: revived.notification.run_epoch } })
      reservation.commit()
      return { kind: "revived", task_id: record.task_id, run_epoch: revived.notification.run_epoch }
    } catch (error) {
      reservation.release()
      throw error
    }
  }

  function adoptWake(taskId: string): boolean {
    const record = tryLoad(taskId)
    const handle = port.liveHandle(taskId)
    if (record === undefined || handle?.adoptRun === undefined) return false
    if (messageability(record.status, record.residency_state) !== "revive") return false
    const reservation = port.reserveForRevive(taskId)
    if (!reservation.ok) return false
    try {
      handle.adoptRun()
      const revived = buildRevived(record, nowIso())
      port.store.replace(revived)
      port.store.appendEvent(taskId, { type: "revived", payload: { run_epoch: revived.notification.run_epoch, cause: "self_wake" } })
      reservation.commit()
      return true
    } catch (error) {
      reservation.release()
      log("senpi-task self-wake adoption failed", { taskId, error: String(error) })
      return false
    }
  }

  function enqueuePending(record: TaskRecord, message: string, deliverAs: SendDelivery): SendOutcome {
    let position = 0
    const updated = port.store.mutate(record.task_id, (fresh) => {
      const entry: PendingSteeringEntry = {
        id: `ps-${port.now()}-${(fresh.pending_steering ?? []).length + 1}`,
        message,
        deliver_as: deliverAs,
      }
      const queue = [...(fresh.pending_steering ?? []), entry]
      position = queue.length
      return { ...fresh, pending_steering: queue }
    })
    if (updated === null) {
      return { kind: "not_found", reason: `No task found for "${record.task_id}".`, suggestion: NOT_FOUND_SUGGESTION }
    }
    port.store.appendEvent(record.task_id, {
      type: "steer_queued",
      payload: { queue_position: position, deliverAs, run_epoch: updated.notification.run_epoch },
    })
    return { kind: "queued", task_id: record.task_id, queue_position: position }
  }

  function dropPending(taskId: string): void {
    clearPersistedQueue(taskId)
  }

  // Removes persisted queue entries. With drainedIds, only the entries that were just delivered
  // are cleared, so a concurrent enqueue that landed after the drain read survives; without it
  // the whole queue goes (cancel / manager-forget paths, where the child will never start).
  function clearPersistedQueue(taskId: string, drainedIds?: ReadonlySet<string>): void {
    port.store.mutate(taskId, (fresh) => {
      const queue = fresh.pending_steering
      if (queue === undefined || queue.length === 0) return fresh
      const remaining = drainedIds === undefined ? [] : queue.filter((entry) => !drainedIds.has(entry.id))
      if (remaining.length === queue.length) return fresh
      if (remaining.length === 0) {
        const { pending_steering: _cleared, ...rest } = fresh
        return rest
      }
      return { ...fresh, pending_steering: remaining }
    })
  }

  async function notifyStarted(taskId: string): Promise<void> {
    // Drain from the FRESH record (not a cached copy): a restarted engine must see exactly what
    // was persisted, in persisted order. Malformed entries never reach here - the store parser
    // already dropped them with a diagnostic (todo-2 entry-drop policy).
    const fresh = tryLoad(taskId)
    const queue = fresh?.pending_steering
    if (fresh === undefined || queue === undefined || queue.length === 0) return
    const handle = port.liveHandle(taskId)
    if (handle === undefined) return
    for (const entry of queue) {
      try {
        if (entry.deliver_as === "steer") await handle.steer(entry.message)
        else await handle.followUp(entry.message)
        port.store.appendEvent(taskId, {
          type: "steered",
          payload: { delivered: entry.deliver_as, queued: true, run_epoch: fresh.notification.run_epoch },
        })
      } catch (error) {
        log("senpi-task steering queued delivery failed", { taskId, error: String(error) })
      }
    }
    clearPersistedQueue(taskId, new Set(queue.map((entry) => entry.id)))
  }

  async function interruptTask(idOrName: string): Promise<InterruptOutcome> {
    const record = resolve(idOrName)
    if (record === undefined) return { kind: "not_found", reason: `No task found for "${idOrName}".` }
    if (record.status !== "running") {
      return { kind: "noop", task_id: record.task_id, status: record.status, reason: `Task ${record.task_id} is ${record.status}, not running.` }
    }
    // Transition BEFORE abort so steering is the single terminal writer: abort settles the launch
    // outcome tracker, whose late complete/cancel transition is then rejected by terminal idempotence.
    const result = port.store.transition(record.task_id, { type: "interrupt", timestamp: nowIso() })
    if (!result.applied) {
      return { kind: "noop", task_id: record.task_id, status: result.record.status, reason: `Task ${record.task_id} could not be interrupted from running.` }
    }
    const handle = port.liveHandle(record.task_id)
    if (handle !== undefined) await handle.abort()
    const partial = handle?.lastAssistantText()
    if (partial !== undefined && partial.length > 0) {
      port.store.replace({ ...result.record, final_response: partial })
    }
    port.store.appendEvent(record.task_id, { type: "interrupted", payload: { previous_status: "running" } })
    return { kind: "interrupted", task_id: record.task_id, previous_status: "running" }
  }

  async function cancelTask(idOrName: string, reason?: string, options?: CancelOptions): Promise<CancelOutcome> {
    const record = resolve(idOrName)
    const destructionCause = options?.abort === "skip" ? "cancel_without_abort" : "cancel"
    if (record === undefined) return { kind: "not_found", reason: `No task found for "${idOrName}".` }
    if (record.status === "pending") {
      const result = port.store.transition(record.task_id, {
        type: "cancel",
        timestamp: nowIso(),
        ...(reason !== undefined ? { error_message: reason } : {}),
      })
      if (!result.applied) {
        return { kind: "noop", task_id: record.task_id, status: result.record.status, reason: `Task ${record.task_id} could not be cancelled from pending.` }
      }
      port.dequeuePending(record.task_id)
      clearPersistedQueue(record.task_id)
      port.store.appendEvent(record.task_id, { type: "cancelled", payload: { previous_status: "pending", ...(reason !== undefined ? { reason } : {}) } })
      await port.destruction.destroyResidentTask(record.task_id, destructionCause)
      return { kind: "cancelled", task_id: record.task_id, previous_status: "pending" }
    }
    const handle = port.liveHandle(record.task_id)
    // Transition BEFORE abort so this cancel is the single terminal write; the tracker's later
    // complete/cancel transition (settled by abort) is rejected by terminal idempotence.
    if (record.status === "running") {
      const runStats = port.runStatsSnapshot(record.task_id)
      const result = port.store.transition(record.task_id, {
        type: "cancel",
        timestamp: nowIso(),
        ...(reason !== undefined ? { error_message: reason } : {}),
        ...(runStats !== undefined ? { run_stats: runStats } : {}),
      })
      if (!result.applied) {
        return { kind: "noop", task_id: record.task_id, status: result.record.status, reason: `Task ${record.task_id} could not be cancelled from running.` }
      }
    } else {
      // A self-wake can run without a slot. Its previous run is already terminal, so there
      // is no running transition to cancel. Never overwrite a newer run after an RPC read.
      const active = record.status !== "cancelled" && record.residency_state === "resident" && handle !== undefined
        && (options?.activeTurn === true || handle.isRunActive?.() === true
          || (await handle.readTurnFacts?.().catch(() => undefined))?.streaming === true)
      if (!active) {
        const reasonText = record.status === "cancelled" ? `Task ${record.task_id} is already cancelled.` : `Task ${record.task_id} is ${record.status}, not running.`
        return { kind: "noop", task_id: record.task_id, status: record.status, reason: reasonText }
      }
      const fresh = tryLoad(record.task_id)
      if (!fresh || fresh.status !== record.status || fresh.residency_state !== "resident"
        || fresh.notification.run_epoch !== record.notification.run_epoch || port.liveHandle(record.task_id) !== handle) {
        return { kind: "noop", task_id: record.task_id, status: fresh?.status ?? record.status, reason: `Task ${record.task_id} changed while checking its turn.` }
      }
      const { error_message: _error, ...rest } = fresh
      port.store.replace({
        ...rest, status: "cancelled", updated_at: nowIso(),
        ...(reason !== undefined ? { error_message: reason } : {}),
      })
    }
    // The record is already terminal (cancelled) above. abort() is best-effort: an rpc child that
    // already exited rejects the abort send (protocol-client isExited), and a rejection here must NOT
    // skip the destruction that moves the record OUT of resident - otherwise it freezes at
    // {cancelled, resident}, un-evictable, leaking a residency slot forever.
    if (handle !== undefined && options?.abort !== "skip") {
      try {
        await handle.abort()
      } catch (error) {
        log("senpi-task steering cancel abort rejected", { taskId: record.task_id, error: String(error) })
      }
    }
    port.store.appendEvent(record.task_id, {
      type: "cancelled",
      payload: {
        previous_status: record.status,
        ...(record.status !== "running" && { unadopted_turn: true }),
        ...(reason !== undefined ? { reason } : {}),
      },
    })
    // An active Senpi in-process session can float AbortError from both abort() and dispose(). DAG
    // cancellation therefore records terminal state now and lets that child reach its exact outcome
    // boundary before lifecycle disposes it. RPC children still terminate immediately.
    if (record.status === "running" && options?.abort === "skip" && handle !== undefined && handle.terminate === undefined) {
      destroyAfterSettlement(handle, record.task_id)
    } else {
      // Destruction is delegated EXCLUSIVELY to lifecycle's port; steering never disposes directly.
      await port.destruction.destroyResidentTask(record.task_id, destructionCause)
    }
    return { kind: "cancelled", task_id: record.task_id, previous_status: record.status }
  }

  function destroyAfterSettlement(handle: ManagedChildHandle, taskId: string): void {
    const destroy = (): Promise<void> => port.destruction.destroyResidentTask(taskId, "cancel_without_abort")
    void handle.waitForOutcome().then(destroy, destroy).catch((error: unknown) => {
      log("senpi-task deferred cancel destruction rejected", { taskId, error: String(error) })
    })
  }

  return { sendToTask, interruptTask, cancelTask, notifyStarted, dropPending, adoptWake }
}

function scopeDenied(record: TaskRecord, input: SendInput): SendOutcome | undefined {
  if (input.callerSessionId === undefined || input.allScope === true) return undefined
  const caller = input.callerSessionId
  if (caller === record.parent_session_id || caller === record.root_session_id) return undefined
  return {
    kind: "scope_denied",
    task_id: record.task_id,
    owning_session_id: record.parent_session_id,
    reason: `Agent ${record.task_id} belongs to session ${record.parent_session_id}.`,
  }
}

function notContinuableReason(record: TaskRecord): string {
  // Suspended (session shutdown) is NOT terminal: the record is continuable, just not from this
  // process. No lazy revive-on-send - resuming the session is the wake-up path (user decision).
  if (record.residency_state === "persisted_only" || record.residency_state === "rpc_detached") {
    return `Agent ${record.task_id} is suspended - resumes when its session is resumed.`
  }
  if (record.residency_state === "disposed") return `Agent ${record.task_id} was disposed and can no longer be continued.`
  if (record.residency_state === "evicted") return `Agent ${record.task_id} was evicted from residency and can no longer be continued.`
  return `Agent ${record.task_id} is ${record.status} and can no longer be continued.`
}

function buildRevived(record: TaskRecord, timestamp: string): TaskRecord {
  // run_stats describes the FINISHED run; carrying it into the revived one would let a later
  // terminal transition report stale throughput for a run that produced nothing yet.
  const { final_response: _final, error_message: _error, run_stats: _stats, killed: _killed, ...rest } = record
  return {
    ...rest,
    status: "running",
    residency_state: "resident",
    updated_at: timestamp,
    notification: { ...record.notification, run_epoch: record.notification.run_epoch + 1 },
  }
}
