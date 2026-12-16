import {
  canSetChildModel,
  childRunnerFamily,
  createChildProgress,
  runTaskCancel,
  runTaskOutput,
  runTaskSend,
  type ManagedChildEvent,
  type TaskRecord,
} from "@rubato/task"

import type { IdleInjectionCoordinator } from "../../extension/idle-injection-coordinator"
import type { SenpiExtensionAPI } from "../../extension/types"
import type { TaskEngine } from "./engine"
import { createAgentControlRegistry } from "./agent-control-registry"
import { watchMemberTurns, type MemberTurnWatch } from "./member-turn-watch"
import {
  boundedTaskOutput,
  invalidArguments,
  liveProgressSnapshot,
  parseTaskCancel,
  parseTaskLiveMessage,
  parseTaskOutput,
  parseTaskSend,
  taskSnapshot,
  type TaskLiveProgressSnapshot,
} from "./task-rpc-codec"

const TASK_UPDATED_EVENT = "rubato.task.updated"
export const TASK_CONTROL_REQUEST = "rubato.task.control"
export type AgentRunnerFamily = "pi" | "agy"
export interface AgentControlState {
  readonly model: string
  readonly effort?: string
  readonly runner: AgentRunnerFamily
  readonly status: string
  readonly controllable: boolean
  readonly canSetModel: boolean
  readonly pendingModel?: string
  readonly pendingEffort?: string
}
/**
 * The snapshot `rubato.task.updated` carries, answered on request. That event goes out only when
 * something changes, so a host that was not listening then (its stream let go of an idle lead, or
 * the event fell out of the engine's buffer before it attached) asks for the current one.
 */
export const TASK_SNAPSHOT_REQUEST = "rubato.task.snapshot"
/**
 * Answered for the hosting server before it reclaims an idle lead: approved children that still
 * have work (queued, or running on a live handle). The host defers the unload while this is > 0,
 * so children are not suspended just because the lead's own turn is idle and no window is open.
 * A completed member waiting for mail is NOT work: it suspends cleanly and revives on resume.
 */
export const PENDING_WORK_REQUEST = "rubato.task.pending-work"
/**
 * A message a person sends a child from a host panel bypasses the lead, which would otherwise
 * read the child's next result against a brief that no longer holds. The lead gets a note in its
 * own context, without a turn of its own: it reads the note on whatever turn comes next.
 */
export const USER_CHILD_MESSAGE_TYPE = "rubato.task.user-message"
/**
 * The assistant message a running child is writing right now, which its session file only gets
 * once the message ends. A host panel reads it to show the child's words as they come; `message`
 * is null between messages.
 */
export const LIVE_MESSAGE_REQUEST = "rubato.task.live-message"
const DELIVERED_SEND_KINDS = new Set(["steered", "revived", "queued"])
const NOTIFYING_TERMINAL_STATUSES = new Set<TaskRecord["status"]>(["completed", "error", "lost"])
const MAX_TASK_SNAPSHOTS = 256

export interface TaskRpcBridge {
  attach(): Promise<void>
  sync(): void
  detach(): void
  dispose(): void
}

export function wireTaskRpcBridge(
  pi: SenpiExtensionAPI,
  engine: TaskEngine,
  coordinator?: Pick<IdleInjectionCoordinator, "pendingCount">,
  env: NodeJS.ProcessEnv = process.env,
): TaskRpcBridge {
  const subscriptions = new Map<string, () => void>()
  const liveProgress = new Map<string, TaskLiveProgressSnapshot>()
  const writing = new Map<string, unknown>()
  // Keyed by task, held with the handle it watches: a revive or respawn brings a new handle.
  const watches = new Map<string, { readonly watch: MemberTurnWatch; readonly handle: unknown }>()
  let activeSessionId: string | undefined
  let lastSnapshot: string | undefined
  let disposed = false
  let registry: ReturnType<typeof createAgentControlRegistry> | undefined

  const recordsForSession = (sessionId: string) => {
    const all = engine.manager.list({ scope: "parent-session", session_id: sessionId }).map((entry) => entry.record)
    const truncatedTasks = Math.max(0, all.length - MAX_TASK_SNAPSHOTS)
    if (truncatedTasks === 0) return { all, records: all, truncatedTasks }
    const live = all.filter(isLive).slice(-MAX_TASK_SNAPSHOTS)
    const terminalSlots = MAX_TASK_SNAPSHOTS - live.length
    return {
      all,
      records: [
        ...live,
        ...(terminalSlots === 0 ? [] : all.filter((record) => !isLive(record)).slice(-terminalSlots)),
      ],
      truncatedTasks,
    }
  }

  const snapshotOf = (sessionId: string, selection: ReturnType<typeof recordsForSession>) => ({
    parent_session_id: sessionId,
    tasks: selection.records.map((record) => {
      const watch = watches.get(record.task_id)?.watch
      return taskSnapshot(
        record,
        isLive(record) ? engine.manager.runStatsSnapshot?.(record.task_id) : undefined,
        liveProgress.get(record.task_id) ?? watch?.progress(),
        watch?.turn(),
      )
    }),
    ...(selection.truncatedTasks === 0 ? {} : { truncated_tasks: selection.truncatedTasks }),
  })

  const emit = (selection?: ReturnType<typeof recordsForSession>): void => {
    const sessionId = activeSessionId
    if (disposed || sessionId === undefined || pi.rpc?.emit === undefined) return
    const data = snapshotOf(sessionId, selection ?? recordsForSession(sessionId))
    const fingerprint = JSON.stringify(data)
    if (fingerprint === lastSnapshot) return
    lastSnapshot = fingerprint
    pi.rpc.emit(TASK_UPDATED_EVENT, data)
  }

  const removeSubscription = (taskId: string): void => {
    subscriptions.get(taskId)?.()
    subscriptions.delete(taskId)
    liveProgress.delete(taskId)
    writing.delete(taskId)
  }

  // A resident child keeps a live handle between runs; its own wakes (team inbox, background work)
  // run turns the record never hears about, so they are watched on the handle (member-turn-watch.ts).
  const syncWatches = (records: readonly TaskRecord[]): void => {
    const handles = new Map(
      records.flatMap((record) => {
        const handle = record.residency_state === "resident" ? engine.manager.getResidentHandle?.(record.task_id) : undefined
        return handle === undefined ? [] : [[record.task_id, handle] as const]
      }),
    )
    for (const [taskId, held] of watches) {
      if (handles.get(taskId) === held.handle) continue
      held.watch.dispose()
      writing.delete(taskId)
      watches.delete(taskId)
    }
    for (const record of records) {
      const handle = handles.get(record.task_id)
      if (handle === undefined || watches.has(record.task_id)) continue
      const readTurnFacts = handle.readTurnFacts
      const watch = watchMemberTurns({
        record,
        subscribe: (listener) => engine.manager.subscribeChild(record.task_id, (event) => {
          // A resident may start a new turn without a running record (inbox/background wake).
          holdWriting(record.task_id, event)
          listener(event)
        }),
        ...(readTurnFacts === undefined ? {} : { readTurnFacts: () => readTurnFacts.call(handle) }),
        changed: () => emit(),
      })
      watches.set(record.task_id, { watch, handle })
    }
  }

  const syncSubscriptions = (records: readonly TaskRecord[]): void => {
    syncWatches(records)
    const liveIds = new Set(
      records
        .filter((record) => isLive(record) && record.residency_state === "resident")
        .map((record) => record.task_id),
    )
    for (const taskId of subscriptions.keys()) {
      if (!liveIds.has(taskId)) removeSubscription(taskId)
    }
    for (const record of records) {
      if (!liveIds.has(record.task_id) || subscriptions.has(record.task_id)) continue
      const progress = createChildProgress(
        record.task_id,
        {
          name: record.name,
          taskSummary: record.task_summary,
          description: record.description,
          preset: record.preset,
          resolvedModel: record.resolved_model,
          model: record.model,
        },
        Date.parse(record.created_at),
      )
      const unsubscribe = engine.manager.subscribeChild(record.task_id, (event: ManagedChildEvent) => {
        holdWriting(record.task_id, event)
        if (!progress.accept(event)) return
        liveProgress.set(record.task_id, liveProgressSnapshot(progress.details()))
        emit()
      })
      subscriptions.set(record.task_id, unsubscribe)
    }
  }

  const holdWriting = (taskId: string, event: ManagedChildEvent): void => {
    if (event.type === "agent_end" || (event.type === "message_end" && (!event.message || isAssistant(event.message)))) writing.delete(taskId)
    else if ((event.type === "message_start" || event.type === "message_update") && isAssistant(event.message))
      writing.set(taskId, event.message)
  }

  const detach = (): void => {
    registry?.dispose()
    registry = undefined
    for (const taskId of [...subscriptions.keys()]) removeSubscription(taskId)
    for (const held of watches.values()) held.watch.dispose()
    watches.clear()
    writing.clear()
    activeSessionId = undefined
    lastSnapshot = undefined
  }

  const sync = (): void => {
    const sessionId = activeSessionId
    if (sessionId === undefined) return
    const selection = recordsForSession(sessionId)
    // list(parent-session) also includes descendants by root. Only immediate children belong
    // to this endpoint, even when there are more than the host's snapshot limit.
    const direct = selection.all.filter((record) => record.parent_session_id === sessionId)
    registry?.sync(direct.map((record) => record.task_id))
    syncSubscriptions(direct)
    emit(selection)
  }

  const currentSession = () => disposed ? undefined : activeSessionId
  const activeTurn = (taskId: string) => watches.get(taskId)?.watch.turn()?.state === "working" || writing.has(taskId)
  const control = createControlHandler(pi, engine, currentSession, writing, activeTurn)
  registerTaskHandlers(pi, engine, currentSession, coordinator, control)
  pi.rpc?.handle?.(TASK_SNAPSHOT_REQUEST, async () => {
    const sessionId = disposed ? undefined : activeSessionId
    if (sessionId === undefined) return unavailable()
    return snapshotOf(sessionId, recordsForSession(sessionId))
  })
  pi.rpc?.handle?.(LIVE_MESSAGE_REQUEST, async (data) => {
    const sessionId = disposed ? undefined : activeSessionId
    if (sessionId === undefined) return unavailable()
    const input = parseTaskLiveMessage(data)
    if ("error" in input) return invalidArguments(input.error)
    const result = await control({ action: "liveMessage", taskId: input.value.task_id })
    if (!("message" in result)) return result
    return { kind: "live-message", task_id: input.value.task_id, message: result.message }
  })

  return {
    async attach() {
      if (disposed) return
      detach()
      activeSessionId = engine.runtime.sessionId()
      if (activeSessionId && engine.stateDir) {
        registry = createAgentControlRegistry({
          stateDir: engine.stateDir, cwd: engine.runtime.cwd?.() ?? process.cwd(), env,
          parentSessionId: activeSessionId, handle: control,
        })
      }
      sync()
      await registry?.ready
    },
    sync,
    detach,
    dispose() {
      if (disposed) return
      disposed = true
      detach()
    },
  }
}

function controlState(engine: TaskEngine, record: TaskRecord, activeTurn: boolean): AgentControlState {
  const handle = engine.manager.getResidentHandle?.(record.task_id)
  const working = record.residency_state === "resident" && !isLive(record) && record.status !== "cancelled"
    && (activeTurn || handle?.isRunActive?.() === true)
  const pending = handle?.pendingModel?.()
  const resolved = record.resolved_model
  const effort = resolved?.reasoning ?? resolved?.reasoning_effort ?? resolved?.variant
  const runner = childRunnerFamily(record.model)
  return {
    model: record.model, runner, status: working ? "running" : record.status,
    ...(effort !== undefined && { effort }),
    controllable: !record.killed && record.status !== "lost" && (runner === "pi" || !!handle || isLive(record)),
    canSetModel: canSetChildModel(record, handle),
    ...(pending && { pendingModel: pending.model, ...(pending.effort !== undefined && { pendingEffort: pending.effort }) }),
  }
}

function createControlHandler(
  pi: SenpiExtensionAPI,
  engine: TaskEngine,
  currentSessionId: () => string | undefined,
  writing: Map<string, unknown>,
  activeTurn: (taskId: string) => boolean,
) {
  return async (data: unknown) => {
    const sessionId = currentSessionId()
    if (sessionId === undefined) return unavailable()
    if (!data || typeof data !== "object" || Array.isArray(data)) return invalidArguments("Request must be an object.")
    const { taskId, action, message, model, effort, reason } = data as Record<string, unknown>
    const id = parseTaskLiveMessage({ task_id: taskId })
    if ("error" in id) return invalidArguments(id.error)
    const record = engine.manager.get(id.value.task_id)
    if (!record || record.parent_session_id !== sessionId) return notFound()
    const state = () => controlState(engine, engine.manager.get(record.task_id) ?? record, activeTurn(record.task_id))
    const note = (kind: string, content: string) => {
      if (currentSessionId() !== sessionId) return
      pi.sendMessage({
        customType: USER_CHILD_MESSAGE_TYPE, content, display: true, details: { task_id: record.task_id, kind },
      }, { triggerTurn: false })
    }
    switch (action) {
      case "state": return { kind: "state", state: state() }
      case "liveMessage": return { kind: "liveMessage", message: writing.get(record.task_id) ?? null, state: state() }
      case "send": {
        const input = parseTaskSend({ to: taskId, message })
        if ("error" in input) return invalidArguments(input.error)
        const details = (await runTaskSend(engine.manager, { agentId: input.value.to, message: input.value.message }, sessionId)).details
        if (DELIVERED_SEND_KINDS.has(details.kind)) {
          engine.store?.mutate?.(record.task_id, (fresh) =>
            fresh.notification.user_direct_epoch === fresh.notification.run_epoch
              ? fresh
              : { ...fresh, notification: { ...fresh.notification, user_direct_epoch: fresh.notification.run_epoch } },
          )
          note(details.kind, `The user messaged ${record.task_id} (${record.task_summary ?? record.description ?? record.name ?? "agent"}) directly, outside your brief:\n\n${input.value.message}`)
        }
        return { ...toRpcChildControlDetails(details), state: state() }
      }
      case "stop": {
        const input = parseTaskCancel({ task_id: taskId, reason })
        if ("error" in input) return invalidArguments(input.error)
        const details = (await runTaskCancel(engine.manager, {
          agentId: input.value.task_id,
          ...(input.value.reason !== undefined ? { reason: input.value.reason } : {}),
        }, activeTurn(record.task_id) ? { activeTurn: true } : undefined)).details
        if (details.kind === "cancelled") writing.delete(record.task_id)
        return { ...toRpcChildControlDetails(details), state: state() }
      }
      case "setModel": {
        if (typeof model !== "string" || !model.trim() || model.length > 512 ||
          (effort !== undefined && (typeof effort !== "string" || effort.length > 64))) {
          return invalidArguments("Expected a model and optional thinking level.")
        }
        const result = await engine.manager.setChildModel(record.task_id, { model, ...(effort !== undefined && { effort }) }, sessionId)
        if (result.kind === "updated") {
          note(result.kind, `The user ${result.pending ? "queued a model change" : "changed the model"} for ${record.task_id} to ${result.model}${result.effort ? ` (thinking: ${result.effort})` : ""}.`)
        }
        return { ...result, state: state() }
      }
      default: return invalidArguments("Unknown control action.")
    }
  }
}

function registerTaskHandlers(
  pi: SenpiExtensionAPI,
  engine: TaskEngine,
  currentSessionId: () => string | undefined,
  coordinator: Pick<IdleInjectionCoordinator, "pendingCount"> | undefined,
  control: ReturnType<typeof createControlHandler>,
): void {
  const handle = pi.rpc?.handle
  if (handle === undefined) return
  handle(TASK_CONTROL_REQUEST, control)
  const legacyControl = async (request: unknown) => {
    const result = await control(request)
    if (!("state" in result)) return result
    const { state: _state, ...details } = result
    return details
  }
  // `undelivered` is a completion between the child's terminal write and the wake it becomes:
  // owed by the record, or queued in the idle-injection coordinator. The host reads `active` only;
  // a one-shot run also waits for these so it exits after the wake, not before it.
  handle(PENDING_WORK_REQUEST, async () => {
    const sessionId = currentSessionId()
    if (sessionId === undefined) return { active: 0, undelivered: 0, tasks: [] }
    const records = engine.manager
      .list({ scope: "parent-session", session_id: sessionId })
      .map((entry) => entry.record)
    const tasks = records
      .filter((record) => isLive(record) && record.killed !== true && (record.status === "pending" || record.residency_state === "resident"))
      .map((record) => ({ task_id: record.task_id, status: record.status }))
    const undelivered = records.filter(owesCompletion).length + (coordinator?.pendingCount() ?? 0)
    return { active: tasks.length, undelivered, tasks }
  })
  handle("rubato.task.send", async (data) => {
    const sessionId = currentSessionId()
    if (sessionId === undefined) return unavailable()
    const input = parseTaskSend(data)
    if ("error" in input) return invalidArguments(input.error)
    return legacyControl({ action: "send", taskId: input.value.to, message: input.value.message })
  })
  handle("rubato.task.cancel", async (data) => {
    const sessionId = currentSessionId()
    if (sessionId === undefined) return unavailable()
    const input = parseTaskCancel(data)
    if ("error" in input) return invalidArguments(input.error)
    return legacyControl({ action: "stop", taskId: input.value.task_id, reason: input.value.reason })
  })
  handle("rubato.task.output", async (data) => {
    const sessionId = currentSessionId()
    if (sessionId === undefined) return unavailable()
    const input = parseTaskOutput(data)
    if ("error" in input) return invalidArguments(input.error)
    return boundedTaskOutput((
      await runTaskOutput(
        { manager: engine.manager, stateDir: engine.stateDir },
        {
          agentId: input.value.task_id,
          ...(input.value.mode === undefined ? {} : { mode: input.value.mode }),
          ...(input.value.tail_lines === undefined ? {} : { tail_lines: input.value.tail_lines }),
        },
        sessionId,
      )
    ).details)
  })
}

// Transitional Senpi RPC adapter: public child-control details use agentId, while the panel
// protocol still addresses children as task_id on rubato.task.* methods.
function toRpcChildControlDetails(details: { readonly kind: string; readonly agentId?: string; readonly known_agents?: readonly string[] }) {
  const { agentId, known_agents, ...rest } = details
  return {
    ...rest,
    ...(agentId === undefined ? {} : { task_id: agentId }),
    ...(known_agents === undefined ? {} : { known_tasks: known_agents }),
  }
}

function isAssistant(message: unknown): boolean {
  return typeof message === "object" && message !== null && (message as { role?: unknown }).role === "assistant"
}

function isLive(record: TaskRecord): boolean {
  return record.status === "pending" || record.status === "running"
}

// A failed delivery is not waited for: only a later session_start reconcile can retry it.
function owesCompletion(record: TaskRecord): boolean {
  const { run_epoch, notified_epoch, notification_failed_epoch } = record.notification
  return record.notify_on_terminal
    && NOTIFYING_TERMINAL_STATUSES.has(record.status)
    && notified_epoch < run_epoch
    && notification_failed_epoch !== run_epoch
}

function unavailable() {
  return { kind: "unavailable", reason: "No active parent session." } as const
}

function notFound() {
  return { kind: "not_found", reason: "Task not found." } as const
}
