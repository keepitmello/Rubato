import type { ManagedChildHandle } from "../manager/child-handle"
import type { TaskRecord, TaskRunStats, TaskStatus } from "../state"
import type { TaskRecordStore } from "../store"
import type { ChildCacheInspection } from "./cold-cache"

export type DestructionCause = "cancel" | "cancel_without_abort" | "fallback_handoff"

// Structural port implemented by lifecycle (todo 12). Steering delegates ALL child destruction here
// and NEVER calls dispose()/terminate()/SIGTERM itself (the dispose single-writer rule). Idempotent.
export type DestructionPort = {
  destroyResidentTask(taskId: string, cause: DestructionCause): Promise<void>
}

// The seam steering consumes from the manager. The manager owns concurrency + live handles + the
// record store; steering reads through this port so it never forks that state.
export type ReviveReservation =
  | { readonly ok: false }
  | { readonly ok: true; commit(): void; release(): void }

export type PersistedReviveResult =
  | { readonly ok: true; readonly run_epoch: number }
  | { readonly ok: false; readonly kind: "capacity_deferred" | "not_continuable"; readonly reason: string }

export type SteeringPort = {
  readonly store: TaskRecordStore
  liveHandle(taskId: string): ManagedChildHandle | undefined
  dequeuePending(taskId: string): boolean
  reserveForRevive(taskId: string): ReviveReservation
  // Optional cache/session inspection for guarding cold revives above COLD_SEND_TOKENS.
  inspectReviveCache?(record: TaskRecord): ChildCacheInspection | undefined
  // Optional persisted-session resume for idle/disposed/evicted/suspended/cancelled children.
  revivePersisted?(record: TaskRecord, message: string): Promise<PersistedReviveResult>
  readonly destruction: DestructionPort
  // Snapshot of the manager-owned run-stats accumulator for a live task, attached to the cancel
  // transition steering performs (the manager's later outcome transition is late-transition
  // ignored by terminal idempotence, so this is the only chance cancel has).
  runStatsSnapshot(taskId: string): TaskRunStats | undefined
  now(): number
}

export type SendDelivery = "steer" | "followUp"

export type SendInput = {
  readonly idOrName: string
  readonly message: string
  readonly deliverAs?: SendDelivery
  readonly callerSessionId?: string
  readonly allScope?: boolean
  readonly allowCold?: boolean
  // Opt-in flag set only by interactive AgentSend calls so internal callers (e.g. team shutdown
  // notifications or continueTask) never accidentally revive cancelled/disposed/team tasks.
  readonly resumePersisted?: boolean
}

// The SEND DEFAULT is "followUp": codex's followup_task routes a send to a running child as a
// follow-up prompt, not an interrupting steer. "steer" is opt-in for polite mid-turn injection.
export const DEFAULT_SEND_DELIVERY: SendDelivery = "followUp"

export type SendOutcome =
  | { readonly kind: "steered"; readonly task_id: string; readonly status: TaskStatus; readonly delivered: SendDelivery }
  | { readonly kind: "revived"; readonly task_id: string; readonly run_epoch: number }
  | {
      readonly kind: "cold_context"
      readonly task_id: string
      readonly cache_state: "cold" | "unknown"
      readonly context_tokens: number
      readonly limit: number
      readonly reason: string
    }
  | { readonly kind: "capacity_deferred"; readonly task_id: string; readonly reason: string }
  | { readonly kind: "queued"; readonly task_id: string; readonly queue_position: number }
  | { readonly kind: "not_continuable"; readonly task_id: string; readonly reason: string; readonly suggestion: string }
  | { readonly kind: "scope_denied"; readonly task_id: string; readonly owning_session_id: string; readonly reason: string }
  | { readonly kind: "not_found"; readonly reason: string; readonly suggestion: string }

export type InterruptOutcome =
  | { readonly kind: "interrupted"; readonly task_id: string; readonly previous_status: TaskStatus }
  | { readonly kind: "noop"; readonly task_id: string; readonly status: TaskStatus; readonly reason: string }
  | { readonly kind: "not_found"; readonly reason: string }

export type CancelOptions = {
  readonly abort?: "request" | "skip"
  // The parent's turn watch saw a resident wake that the manager could not adopt.
  readonly activeTurn?: boolean
}

export type CancelOutcome =
  | { readonly kind: "cancelled"; readonly task_id: string; readonly previous_status: TaskStatus }
  | { readonly kind: "noop"; readonly task_id: string; readonly status: TaskStatus; readonly reason: string }
  | { readonly kind: "not_found"; readonly reason: string }

export type SteeringEngine = {
  sendToTask(input: SendInput): Promise<SendOutcome>
  interruptTask(idOrName: string): Promise<InterruptOutcome>
  cancelTask(idOrName: string, reason?: string, options?: CancelOptions): Promise<CancelOutcome>
  // Called by the manager right after a queued child launches: drains ordered pending messages.
  notifyStarted(taskId: string): Promise<void>
  // Called by the manager when a task is forgotten (destroyed/evicted/failed to launch) so buffered
  // messages for a child that will never start are not retained for the session.
  dropPending(taskId: string): void
  // Called by the manager when a settled child starts a turn its own background work woke (a late
  // monitor event, a background exit). Reopens the record as a new run so it does not say "done"
  // while the child works, and the dispatcher gets that run's answer. False when it cannot.
  adoptWake(taskId: string): boolean
}

export type { TaskRecord }
