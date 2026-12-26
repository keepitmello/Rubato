import type { TaskRecord } from "../state"
import { nowIso, TERMINAL_STATUSES, type LifecycleContext } from "./context"
import {
  deferred,
  isClaimHeld,
  isOrphan,
  reclaimResident,
  REVIVABLE_STATUSES,
  reviveClaimed,
  type SessionPathResolver,
  type SuspendedResidency,
} from "./reconcile-reclamation"
import { admitResident, admitSuspendedBatch, admitSuspendedTask } from "./residency"
import type { ReconcileOutcome } from "./types"

export { beginLocalReclamation } from "./reconcile-reclamation"

const SUSPENDED_RESIDENCIES = new Set(["persisted_only", "rpc_detached"])

type RevivalCandidate = {
  readonly record: TaskRecord
  readonly priorResidency: SuspendedResidency
}

export async function reconcileScopedRevival(
  context: LifecycleContext,
  parentSessionId: string,
  records: readonly TaskRecord[],
  sessionPathFor: SessionPathResolver,
): Promise<readonly ReconcileOutcome[]> {
  if (context.config.resume_children === false) return []

  const outcomes: ReconcileOutcome[] = []
  const sessionRecords = records.filter((record) => record.parent_session_id === parentSessionId)

  // Reclamation runs first and OUTSIDE admission. These records already occupy their slot, and a
  // killed orphan can release one for the admission batch that follows.
  for (const observed of sessionRecords) {
    if (observed.residency_state !== "resident") continue
    if (!isOrphan(context, observed)) continue
    outcomes.push(await reclaimResident(context, observed, sessionPathFor))
  }

  // A terminal record without a transcript is not a revival candidate at all. Dispose it before
  // capacity selection so it neither consumes a slot nor reruns its persisted prompt. Once seen,
  // exclude it from THIS pass even if disposal lock contention is transient: admission must never
  // turn a failed no-rerun disposal into a fresh terminal prompt launch.
  const excludedFromAdmission = new Set(context.reconcileAdmission.excludeTaskIds)
  for (const observed of sessionRecords) {
    if (!isSuspended(observed) || !TERMINAL_STATUSES.has(observed.status) || observed.status === "lost") continue
    if (observed.killed === true || sessionPathFor(observed.task_id) !== undefined) continue
    excludedFromAdmission.add(observed.task_id)
    const disposal = disposeSuspendedTerminalWithoutTranscript(context, observed)
    if (disposal === "disposed") {
      outcomes.push({
        task_id: observed.task_id,
        kind: "resumed",
        reason: "terminal without transcript disposed; persisted result preserved",
      })
    } else if (disposal === "lock_contended") {
      outcomes.push(deferred(observed.task_id, "lock_contended"))
    }
  }

  const candidates = suspendedCandidates(context, parentSessionId)
    .filter(({ record }) => !excludedFromAdmission.has(record.task_id))
  if (context.config.reattach_on_reconcile === false) {
    outcomes.push(...candidates.map(({ record }) => deferred(record.task_id, "reattach_disabled")))
    return outcomes
  }

  const priorResidencies = new Map(candidates.map((candidate) => [candidate.record.task_id, candidate.priorResidency]))
  const admission = await admitSuspendedBatch(context, parentSessionId, {
    ...context.reconcileAdmission,
    excludeTaskIds: excludedFromAdmission,
  })
  const reported = new Set<string>()
  for (const outcome of admission.outcomes) {
    reported.add(outcome.task_id)
    if (outcome.kind === "deferred") {
      outcomes.push(deferred(outcome.task_id, outcome.reason === "lease_lost" ? "lock_contended" : outcome.reason))
      continue
    }
    const priorResidency = priorResidencies.get(outcome.task_id)
    if (priorResidency === undefined) {
      outcomes.push(deferred(outcome.task_id, "foreign_live_owner"))
      continue
    }
    const claimed = context.store.load(outcome.task_id)
    if (!isClaimHeld(context, claimed, parentSessionId)) {
      outcomes.push(deferred(outcome.task_id, "foreign_live_owner"))
      continue
    }
    outcomes.push(await reviveClaimed(context, claimed, priorResidency, sessionPathFor(claimed.task_id)))
  }
  // A concurrent sweep may claim a candidate while this sweep waits for the admission lease. The
  // fresh selector then omits it; retain one outcome per observed candidate and report the lost CAS.
  for (const candidate of candidates) {
    if (!reported.has(candidate.record.task_id)) {
      outcomes.push(deferred(candidate.record.task_id, "foreign_live_owner"))
    }
  }
  return outcomes
}

export async function reviveSingleSuspendedTask(
  context: LifecycleContext,
  parentSessionId: string,
  taskId: string,
  sessionPathFor: SessionPathResolver,
): Promise<ReconcileOutcome> {
  if (context.config.resume_children === false || context.config.reattach_on_reconcile === false) {
    return deferred(taskId, "reattach_disabled")
  }
  const observed = context.store.load(taskId)
  if (observed === null || observed.parent_session_id !== parentSessionId) {
    return deferred(taskId, "foreign_live_owner")
  }
  if (observed.host_pid !== undefined && observed.host_pid !== context.hostPid && context.signaller.isAlive(observed.host_pid)) {
    return deferred(taskId, "foreign_live_owner")
  }
  if (context.registry.get(taskId) !== undefined || context.registry.entries().some((handle) => handle.task_id === taskId)) {
    return { task_id: taskId, kind: "resumed", reason: "owned by this process" }
  }
  if (observed.residency_state === "resident") {
    if (!isOrphan(context, observed)) return deferred(taskId, "foreign_live_owner")
    return reclaimResident(context, observed, sessionPathFor)
  }
  if (!isSuspended(observed) || !REVIVABLE_STATUSES.has(observed.status) || observed.killed === true) {
    return deferred(taskId, "session_unavailable")
  }
  const sessionPath = sessionPathFor(taskId)
  if (TERMINAL_STATUSES.has(observed.status) && sessionPath === undefined) {
    const disposal = disposeSuspendedTerminalWithoutTranscript(context, observed)
    if (disposal === "disposed") {
      return {
        task_id: taskId,
        kind: "resumed",
        reason: "terminal without transcript disposed; persisted result preserved",
      }
    }
    return deferred(taskId, disposal === "lock_contended" ? "lock_contended" : "foreign_live_owner")
  }

  let admission = await admitSuspendedTask(context, parentSessionId, taskId, context.reconcileAdmission)
  if (admission.kind === "deferred" && admission.reason === "capacity") {
    const slot = await admitResident(context, parentSessionId)
    if (slot.kind === "admitted" || slot.kind === "evicted") {
      admission = await admitSuspendedTask(context, parentSessionId, taskId, context.reconcileAdmission)
    }
  }
  if (admission.kind === "deferred") {
    return deferred(taskId, admission.reason === "lease_lost" ? "lock_contended" : admission.reason)
  }
  const claimed = context.store.load(taskId)
  if (!isClaimHeld(context, claimed, parentSessionId)) {
    return deferred(taskId, "foreign_live_owner")
  }
  return reviveClaimed(context, claimed, admission.priorResidency, sessionPath)
}

function disposeSuspendedTerminalWithoutTranscript(
  context: LifecycleContext,
  observed: TaskRecord,
): "disposed" | "not_applied" | "lock_contended" {
  let applied = false
  try {
    context.store.mutate(observed.task_id, (fresh) => {
      if (!SUSPENDED_RESIDENCIES.has(fresh.residency_state) || !TERMINAL_STATUSES.has(fresh.status)) return fresh
      applied = true
      const { host_pid: _hostPid, ...rest } = fresh
      return { ...rest, residency_state: "disposed", updated_at: nowIso(context) }
    })
  } catch {
    return "lock_contended"
  }
  return applied ? "disposed" : "not_applied"
}

function suspendedCandidates(context: LifecycleContext, parentSessionId: string): readonly RevivalCandidate[] {
  return context.store.list().records.flatMap((record): readonly RevivalCandidate[] => {
    if (record.parent_session_id !== parentSessionId || !isSuspended(record)) return []
    if (!REVIVABLE_STATUSES.has(record.status) || record.killed === true) return []
    return [{ record, priorResidency: record.residency_state }]
  })
}

function isSuspended(record: TaskRecord): record is TaskRecord & { readonly residency_state: SuspendedResidency } {
  return record.residency_state === "persisted_only" || record.residency_state === "rpc_detached"
}
