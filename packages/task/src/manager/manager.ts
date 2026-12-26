import { join } from "node:path"

import { log } from "@rubato/utils"
import { AgyAccountConfigurationError } from "@rubato/model-core"

import { defaultSignaller } from "../lifecycle/context"
import { registerLifecycleReattachPorts, type ReattachResult, type RespawnResult } from "../lifecycle/port"
import { beginLocalReclamation } from "../lifecycle/reconcile-reclamation"
import { isAgyAgentModel } from "../runners/agy/agy-models"
import { RunnerError } from "../runners/in-process/runner-error"
import { RpcProcessRunner } from "../runners/rpc-process"
import type { ChildSetModelInput, ChildSetModelResult, RpcChildHandle, RpcRunnerSpec } from "../runners/types"
import { canSetChildModel, childModel, ChildModelError, childRunnerFamily } from "../runners/child-model"
import { createTaskRecord, isSpawnSpecV1, parseTaskId, syncTaskIdFloor } from "../state"
import { resolvedReasoningFields } from "../state/resolved-reasoning"
import { TaskIdSpaceExhaustedError } from "../state/id"
import type { TaskRecord, TaskRunStats } from "../state"
import { createSteeringEngine, findLatestChildSessionPath, inspectSessionColdCache } from "../steering"
import type {
  CancelOptions,
  CancelOutcome,
  DestructionPort,
  InterruptOutcome,
  PersistedReviveResult,
  SendInput,
  SendOutcome,
  SteeringEngine,
  SteeringPort,
} from "../steering"
import { discardManagedHandle, type ManagedChildHandle, type ManagedChildListener } from "./child-handle"
import { TaskConcurrency } from "./concurrency"
import { admitSpill } from "./spill-admission"
import { decideDepthPolicy } from "./depth-policy"
import { onceOnly } from "./once-only"
import { resolveExecutionMode, type ExecutionMode } from "./execution-mode"
import { toContinueResult } from "./continue-result"
import {
  buildManagedSpec,
  buildRecordInput,
  buildSpawnSpecV1,
  inSession,
  isTeamMemberTaskRecord,
  isTerminalRecord,
  nowIso,
  promotedBackgroundMode,
  recordSpawnedPid,
} from "./manager-helpers"
import { createOutcomeTracker, type OutcomeTracker } from "./manager-outcome"
import { claimTaskRecord, TaskRecordCollisionError } from "../store"
import { reattachManagedTask, respawnManagedTask } from "./manager-respawn"
import { NameRegistry } from "./names"
import { TaskSequence } from "./task-sequence"
import { createRunStatsTracker, type RunStatsTracker } from "../run-stats"
import { createChildUsageListener } from "./child-usage"
import { subscribeTranscriptLog } from "./transcript-log"
import type {
  ContinueResult,
  ListScope,
  ListedTask,
  ManagedRunner,
  ManagedStartSpec,
  ManagerStartSpec,
  ResolvedChildPlan,
  SetChildModelOutcome,
  StartResult,
  TaskManager,
  TaskManagerOptions,
} from "./types"

type LiveTask = {
  readonly handle: ManagedChildHandle
  readonly model: string
  readonly unsubscribe: () => void
  readonly managedSpec?: ManagedStartSpec
  readonly runner?: ManagedRunner
}

type LaunchContext = {
  readonly record: TaskRecord
  readonly managedSpec: ManagedStartSpec
  readonly runner: ManagedRunner
  readonly model: string
}

type TaskWaiter = {
  readonly resolve: (record: TaskRecord) => void
  readonly reject: (reason: unknown) => void
  readonly cleanup: () => void
}

type RpcRespawnRunner = {
  start(spec: RpcRunnerSpec): Promise<RpcChildHandle>
}

type TaskManagerImplOptions = TaskManagerOptions & {
  readonly rpcRespawnRunner?: RpcRespawnRunner
  // Wait between retries of a settled run's record write; injectable for tests.
  readonly outcomeRetrySleep?: (ms: number) => Promise<void>
}

type ReattachingTaskManager = TaskManager & {
  respawn(record: TaskRecord, resumeSessionPath?: string): Promise<RespawnResult>
  reattach(record: TaskRecord, handle: ManagedChildHandle): Promise<ReattachResult>
  waiterKeyCount(): number
  releasedKeyCount(): number
}

const NOOP_DESTRUCTION: DestructionPort = { destroyResidentTask: () => Promise.resolve() }
const GENERIC_START_FAILURE_MESSAGE = "Task runner failed to start."
const START_ATTEMPTS = 2
const START_RETRY_DELAY_MS = 100
export const DEFAULT_SUBAGENT_IDLE_DISPOSE_MS = 5 * 60 * 1000
export const SUBAGENT_IDLE_DISPOSE_ENV = "RUBATO_SUBAGENT_IDLE_DISPOSE_MS"

export function resolveSubagentIdleDisposeMs(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env[SUBAGENT_IDLE_DISPOSE_ENV]
  if (typeof raw !== "string" || !raw.trim()) return DEFAULT_SUBAGENT_IDLE_DISPOSE_MS
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === "0" || trimmed === "off" || trimmed === "false" || trimmed === "disabled") return null
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_SUBAGENT_IDLE_DISPOSE_MS
  return Math.max(1, Math.floor(parsed))
}

function isPidAlive(pid: number | undefined): boolean {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return false
  return defaultSignaller.isAlive(pid)
}

function startFailureKind(error: unknown): string {
  return RunnerError.is(error) ? error.failure.kind : "unclassified"
}

function startFailureDetail(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error)
  } catch {
    return "Unreadable runner failure"
  }
}

function retryableStartFailure(error: unknown): boolean {
  return RunnerError.is(error) && error.failure.kind === "session-create-failed"
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function publicStartFailureMessage(error: unknown): string {
  try {
    if (!RunnerError.is(error)) return GENERIC_START_FAILURE_MESSAGE
    switch (error.failure.kind) {
      case "depth-exceeded":
        return "In-process child depth limit exceeded."
      case "session-create-failed":
        return AgyAccountConfigurationError.publicMessage(error.failure.cause) ?? "In-process child session creation failed."
      case "child-prompt-failed":
        return "Child prompt failed to start."
      case "model_unavailable":
        return "Child model admission failed: the model is not visible to the child process."
      case "session_unavailable":
        return "Child session could not be resumed."
      default:
        return GENERIC_START_FAILURE_MESSAGE
    }
  } catch {
    return GENERIC_START_FAILURE_MESSAGE
  }
}

// allow: SIZE_OK - one stateful manager keeps concurrency, queue, live-handle, and waiter invariants in one closure-backed implementation.
class TaskManagerImpl implements TaskManager {
  readonly #options: TaskManagerImplOptions
  readonly #now: () => number
  readonly #runStats = new Map<string, RunStatsTracker>()
  readonly #hostPid: number
  readonly #concurrency: TaskConcurrency
  readonly #rpcRespawnRunner: RpcRespawnRunner
  readonly #names = new NameRegistry()
  readonly #taskSequence = new TaskSequence()
  readonly #live = new Map<string, LiveTask>()
  readonly #modelChanges = new Map<string, Promise<SetChildModelOutcome>>()
  // Callers can subscribe before a queued task owns a handle. Each entry is attached exactly once
  // when #launch promotes it, and its returned cleanup owns both pending and live subscriptions.
  readonly #childSubscribers = new Map<string, Map<ManagedChildListener, () => void>>()
  // Release guard: latest released run_epoch per task_id. A revived task (higher epoch) can still
  // release its LATER occupancy, while a stale re-release of an already-released epoch is a no-op.
  // Keyed by task_id (not `${taskId}:${epoch}`) so growth is bounded by live tasks and forget()
  // prunes in O(1).
  readonly #released = new Map<string, number>()
  readonly #waiters = new Map<string, TaskWaiter[]>()
  readonly #background = new Set<string>()
  readonly #persistedReviving = new Set<string>()
  readonly #idleDisposeMs: number | null
  readonly #idleDisposeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #idleDisposing = new Map<string, Promise<void>>()
  readonly #activeSends = new Map<string, number>()
  readonly #reviving = new Set<string>()
  readonly #steering: SteeringEngine
  readonly #outcome: OutcomeTracker

  constructor(options: TaskManagerImplOptions) {
    this.#options = options
    try {
      const listed = options.store.list()
      if (listed.diagnostics.length > 0) {
        log("senpi-task manager task record diagnostics while seeding id floor", { count: listed.diagnostics.length })
      }
      const maxId = listed.records.reduce<string | undefined>(
        (maximum, record) => (maximum === undefined || record.task_id > maximum ? record.task_id : maximum),
        undefined,
      )
      if (maxId !== undefined) syncTaskIdFloor(parseTaskId(maxId))
    } catch (error) {
      log("senpi-task manager failed to seed task id floor", { error: String(error) })
    }
    this.#now = options.now ?? Date.now
    this.#hostPid = options.hostPid ?? process.pid
    this.#idleDisposeMs =
      options.idleDisposeMs === undefined
        ? resolveSubagentIdleDisposeMs()
        : options.idleDisposeMs === null || !Number.isFinite(options.idleDisposeMs) || options.idleDisposeMs <= 0
          ? null
          : Math.max(1, Math.floor(options.idleDisposeMs))
    this.#rpcRespawnRunner = options.rpcRespawnRunner ?? new RpcProcessRunner()
    this.#concurrency = new TaskConcurrency({
      default_concurrency: options.config.default_concurrency,
      ...(options.config.provider_concurrency !== undefined && { provider_concurrency: options.config.provider_concurrency }),
      ...(options.config.model_concurrency !== undefined && { model_concurrency: options.config.model_concurrency }),
      ...(options.config.global_concurrency !== undefined && { global_concurrency: options.config.global_concurrency }),
    })
    const port: SteeringPort = {
      store: options.store,
      liveHandle: (taskId) => this.#live.get(taskId)?.handle,
      dequeuePending: (taskId) => {
        const rec = this.#tryLoad(taskId)
        if (rec === null || rec === undefined) return false
        const removed = this.#concurrency.remove(rec.model, taskId)
        this.#background.delete(taskId)
        this.#settleWaiters(taskId)
        return removed
      },
      reserveForRevive: (taskId) => this.#reserveForRevive(taskId),
      inspectReviveCache: (record) => {
        const sessionPath = findLatestChildSessionPath(options.store.stateDir, record.task_id)
        return inspectSessionColdCache(sessionPath, this.#now(), record.model)
      },
      revivePersisted: (record, message) => this.#revivePersisted(record, message),
      destruction: options.destruction ?? NOOP_DESTRUCTION,
      runStatsSnapshot: (taskId) => this.#runStats.get(taskId)?.snapshot(this.#now()),
      now: this.#now,
    }
    this.#steering = createSteeringEngine(port)
    this.#outcome = createOutcomeTracker({
      store: options.store,
      now: this.#now,
      liveHandle: (taskId) => this.#live.get(taskId)?.handle,
      tryLoad: (taskId) => this.#tryLoad(taskId),
      runStatsSnapshot: (taskId) => this.#runStats.get(taskId)?.snapshot(this.#now()),
      releaseSlot: (taskId, model, epoch) => this.#releaseSlot(taskId, model, epoch),
      settleWaiters: (taskId) => this.#settleWaiters(taskId),
      tryRuntimeFallback: (input) => this.#tryRuntimeFallback(input),
      onSettled: (taskId, handle, epoch) => this.#scheduleIdleDispose(taskId, handle, epoch),
      ...(options.outcomeRetrySleep === undefined ? {} : { sleep: options.outcomeRetrySleep }),
    })
    registerLifecycleReattachPorts(options.store, {
      reserve: (record) => this.#reserveForReattach(record),
      respawn: (record, resumeSessionPath) => this.respawn(record, resumeSessionPath),
      reattach: (record, handle) => this.reattach(record, handle),
    })
  }

  async start(spec: ManagerStartSpec): Promise<StartResult> {
    const resolution = this.#options.planner(spec)
    if (resolution.kind === "error") return { kind: "plan_unresolved", error: resolution.error }

    if (this.#options.admit !== undefined) {
      const admission = await this.#options.admit(spec.parent_session_id)
      if (admission.kind === "rejected") return { kind: "residency_denied", reason: admission.message }
    }

    return this.#startResolved(spec, resolution.plan)
  }

  async #startResolved(
    spec: ManagerStartSpec,
    plan: ResolvedChildPlan,
  ): Promise<StartResult> {
    const normalizeSpecName = (value: string | undefined): string | undefined => {
      const trimmed = value?.trim()
      return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed
    }

    const maxDepth = plan.maxDepth ?? this.#options.config.max_depth
    const allowedSubagents = [...(spec.allowed_subagents ?? []), ...(plan.allowedSubagents ?? [])]
    const targetPreset = spec.preset ?? plan.preset
    const decision = decideDepthPolicy({
      childDepth: spec.depth,
      maxDepth,
      ...(targetPreset !== undefined ? { targetPreset } : {}),
      allowedSubagents,
    })
    if (!decision.allowed) {
      return { kind: "depth_denied", reason: decision.reason, child_depth: spec.depth, max_depth: maxDepth }
    }

    const executionMode: ExecutionMode = resolveExecutionMode({
      ...(spec.execution_mode !== undefined && { specMode: spec.execution_mode }),
      ...(plan.agentExecutionMode !== undefined && { agentMode: plan.agentExecutionMode }),
      configMode: this.#options.config.default_execution_mode,
    })

    const requestedName = normalizeSpecName(spec.name)
    const requestedRegistration = requestedName === undefined
      ? undefined
      : this.#names.register(spec.parent_session_id, requestedName)

    let claimed: TaskRecord
    try {
      const draft = createTaskRecord({
        ...buildRecordInput({
          spec,
          plan,
          name: "",
          executionMode,
          taskSeq: this.#taskSequence.next(spec.parent_session_id),
        }),
      }, this.#now())
      const claimDraft: TaskRecord = { ...draft, name: requestedRegistration?.name ?? draft.task_id, host_pid: this.#hostPid }
      claimed = claimTaskRecord(this.#options.store, claimDraft, {
        nameFollowsId: requestedRegistration === undefined,
        ...(requestedRegistration === undefined
          ? { nameAvailable: (name) => this.#names.isAvailable(spec.parent_session_id, name) }
          : {}),
      })
    } catch (error) {
      if (!(error instanceof TaskRecordCollisionError) && !(error instanceof TaskIdSpaceExhaustedError)) throw error
      if (requestedRegistration !== undefined) this.#names.release(spec.parent_session_id, requestedRegistration.name)
      return {
        kind: "start_failed",
        task_id: "",
        name: requestedName ?? "",
        ...(spec.preset ?? plan.preset !== undefined ? { preset: spec.preset ?? plan.preset } : {}),
        execution_mode: executionMode,
        model: plan.model,
        ...(plan.resolved_model !== undefined ? { resolved_model: plan.resolved_model } : {}),
        run_in_background: spec.run_in_background === true,
        error_message: "task id allocation failed under contention; retry the spawn",
      }
    }

    const registration = requestedRegistration ?? this.#names.register(spec.parent_session_id, undefined, claimed.task_id)
    const admission = admitSpill(plan, this.#concurrency, claimed.task_id, claimed.notification.run_epoch)
    const effectivePlan = admission.plan
    const lease = admission.lease
    let finalRecord: TaskRecord
    let managedSpec: ManagedStartSpec
    try {
      const renamedRecord: TaskRecord = registration.name === claimed.name ? claimed : { ...claimed, name: registration.name }
      const effectiveRecord: TaskRecord = {
        ...renamedRecord,
        model: effectivePlan.model,
        ...(effectivePlan.resolved_model === undefined ? {} : { resolved_model: effectivePlan.resolved_model }),
        ...(effectivePlan.fallback_models === undefined ? {} : { fallback_models: effectivePlan.fallback_models }),
      }
      managedSpec = buildManagedSpec({
        record: effectiveRecord,
        spec,
        plan: effectivePlan,
        cwd: this.#options.cwd,
        stateDir: this.#options.store.stateDir,
      })
      // Persist the mode-neutral rebuild spec for BOTH execution modes: v1 carries only safe
      // launch facts (effective prompt, instructions, tool names, cwd) - never executable tools,
      // extensions, or member env.
      finalRecord = { ...effectiveRecord, spawn_spec: buildSpawnSpecV1(managedSpec) }
      this.#options.store.replace(finalRecord)
      if (spec.run_in_background === true) this.#background.add(finalRecord.task_id)
    } catch (error) {
      lease?.release()
      if (registration.name !== claimed.name) this.#names.release(spec.parent_session_id, registration.name)
      this.#background.delete(claimed.task_id)
      const timestamp = nowIso(this.#now)
      const started = this.#options.store.transition(claimed.task_id, { type: "start", timestamp })
      const failed = this.#options.store.transition(claimed.task_id, {
        type: "fail",
        timestamp,
        error_message: "spawn bookkeeping failed",
      })
      if (!started.applied || !failed.applied) throw new Error("spawn bookkeeping failure transitions were not applied")
      return {
        kind: "start_failed",
        task_id: claimed.task_id,
        name: registration.name,
        ...(claimed.preset !== undefined ? { preset: claimed.preset } : {}),
        execution_mode: executionMode,
        model: claimed.model,
        ...(claimed.resolved_model !== undefined ? { resolved_model: claimed.resolved_model } : {}),
        run_in_background: spec.run_in_background === true,
        error_message: "spawn bookkeeping failed",
      }
    }
    const runner = this.#options.runners[executionMode]
    const context: LaunchContext = { record: finalRecord, managedSpec, runner, model: effectivePlan.model }
    const startParts = {
      ...(effectivePlan.resolved_model !== undefined ? { resolved_model: effectivePlan.resolved_model } : {}),
      ...(registration.warning !== undefined ? { name_warning: registration.warning } : {}),
    }

    if (lease !== undefined) {
      const launched = await this.#launch(context)
      if (!launched.ok) {
        return {
          kind: "start_failed",
          task_id: finalRecord.task_id,
          name: registration.name,
          ...(finalRecord.preset !== undefined ? { preset: finalRecord.preset } : {}),
          execution_mode: executionMode,
          model: finalRecord.model,
          ...(finalRecord.resolved_model !== undefined ? { resolved_model: finalRecord.resolved_model } : {}),
          run_in_background: spec.run_in_background === true,
          error_message: launched.error,
        }
      }
      return { kind: "started", task_id: finalRecord.task_id, status: "running", name: registration.name, ...startParts }
    }

    const position = this.#concurrency.enqueue(plan.model, finalRecord.task_id, finalRecord.notification.run_epoch, () => {
      void this.#launch(context)
    })
    return {
      kind: "started",
      task_id: finalRecord.task_id,
      status: "pending",
      name: registration.name,
      queue_position: position,
      ...startParts,
    }
  }

  async continueTask(
    taskIdOrName: string,
    prompt: string,
    deliverAs: "steer" | "followUp" = "followUp",
  ): Promise<ContinueResult> {
    const outcome = await this.sendToTask({ idOrName: taskIdOrName, message: prompt, deliverAs })
    return toContinueResult(outcome)
  }

  async sendToTask(input: SendInput): Promise<SendOutcome> {
    const targetId = this.#resolveTaskId(input.idOrName)
    if (targetId !== undefined) {
      this.#clearIdleDisposeTimer(targetId)
      const inflight = this.#idleDisposing.get(targetId)
      if (inflight !== undefined) await inflight
      this.#activeSends.set(targetId, (this.#activeSends.get(targetId) ?? 0) + 1)
    }
    let outcome: SendOutcome | undefined
    try {
      outcome = await this.#steering.sendToTask(input)
      return outcome
    } finally {
      if (targetId !== undefined) {
        const remaining = (this.#activeSends.get(targetId) ?? 1) - 1
        if (remaining <= 0) this.#activeSends.delete(targetId)
        else this.#activeSends.set(targetId, remaining)
        if (
          outcome === undefined
          || (outcome.kind !== "steered" && outcome.kind !== "revived" && outcome.kind !== "queued")
        ) {
          this.#rescheduleIdleDisposeIfSettled(targetId)
        }
      }
    }
  }

  setChildModel(agentId: string, input: ChildSetModelInput, callerSessionId?: string): Promise<SetChildModelOutcome> {
    const previous = this.#modelChanges.get(agentId)
    const change = async (): Promise<SetChildModelOutcome> => {
      this.#clearIdleDisposeTimer(agentId)
      const inflight = this.#idleDisposing.get(agentId)
      if (inflight !== undefined) await inflight
      try {
        const record = this.get(agentId)
        if (!record || (callerSessionId !== undefined && record.parent_session_id !== callerSessionId)) {
          return { kind: "not_found", reason: "Task not found." }
        }
        const target = childModel(input, childRunnerFamily(record.model))
        const handle = this.getResidentHandle(agentId)
        if (!canSetChildModel(record, handle) || this.#persistedReviving.has(agentId) ||
          (!handle && record.residency_state === "resident" && record.host_pid !== this.#hostPid && isPidAlive(record.host_pid))) {
          return { kind: "unavailable", reason: "Child model control is unavailable." }
        }
        if (!handle) {
          // With no child to reject an unknown id, validate it against the launch catalog.
          const plan = this.#options.planner({
            prompt: "", parent_session_id: record.parent_session_id, depth: record.depth,
            model: target.model, reasoning: target.effort,
          })
          if (plan.kind === "error") return { kind: "invalid_arguments", reason: plan.error.message }
        }
        const applied: ChildSetModelResult = handle?.setModel ? await handle.setModel(target) : target
        if (handle !== this.getResidentHandle(agentId) ||
          (!applied.pending && !this.#saveChildModel(agentId, applied, handle, record.parent_session_id))) {
          return { kind: "unavailable", reason: "Child changed while applying the selection." }
        }
        return { kind: "updated", task_id: agentId, ...applied }
      } catch (error) {
        if (error instanceof ChildModelError) return { kind: error.kind, reason: error.message }
        return { kind: "unavailable", reason: "Child could not apply the requested selection." }
      }
    }
    const result = previous ? previous.then(change) : change()
    this.#modelChanges.set(agentId, result)
    void result.then(() => {
      if (this.#modelChanges.get(agentId) === result) {
        this.#modelChanges.delete(agentId)
        this.#rescheduleIdleDisposeIfSettled(agentId)
      }
    })
    return result
  }

  #saveChildModel(taskId: string, input: ChildSetModelInput, handle?: ManagedChildHandle, parent?: string): boolean {
    const { model, effort } = input
    const slash = model.indexOf("/")
    const live = this.#live.get(taskId)
    if (live?.handle !== handle) return false
    let saved = false
    this.#options.store.mutate(taskId, (fresh) => {
      if ((parent !== undefined && fresh.parent_session_id !== parent) || !canSetChildModel(fresh, handle)
        || childRunnerFamily(fresh.model) !== childRunnerFamily(model)) return fresh
      saved = true
      return {
        ...fresh, model, updated_at: nowIso(this.#now),
        resolved_model: {
          provider: model.slice(0, slash), model_id: model.slice(slash + 1), display: model,
          source: "explicit", effortSource: "explicit",
          ...(effort === undefined ? {} : { reasoning: effort, reasoning_effort: effort, variant: effort }),
        },
      }
    })
    if (saved && live && this.#live.get(taskId) === live) this.#live.set(taskId, { ...live, model })
    return saved
  }

  async interruptTask(idOrName: string): Promise<InterruptOutcome> {
    const targetId = this.#resolveTaskId(idOrName)
    if (targetId !== undefined) this.#clearIdleDisposeTimer(targetId)
    const outcome = await this.#steering.interruptTask(idOrName)
    if (outcome.kind === "interrupted") {
      this.#removeCapacityWaiter(outcome.task_id)
      this.#releaseSlotForTask(outcome.task_id)
      this.#rescheduleIdleDisposeIfSettled(outcome.task_id)
    }
    return outcome
  }

  async cancelTask(idOrName: string, reason?: string, options?: CancelOptions): Promise<CancelOutcome> {
    const targetId = this.#resolveTaskId(idOrName)
    if (targetId !== undefined) this.#clearIdleDisposeTimer(targetId)
    const outcome = await this.#steering.cancelTask(idOrName, reason, options)
    if (outcome.kind === "cancelled") {
      this.#removeCapacityWaiter(outcome.task_id)
      this.#releaseSlotForTask(outcome.task_id)
    }
    return outcome
  }

  get(taskId: string): TaskRecord | undefined {
    return this.#tryLoad(taskId) ?? undefined
  }

  list(scope: ListScope): readonly ListedTask[] {
    const records = this.#options.store.list().records
    const filtered = scope.scope === "all" ? records : records.filter((record) => inSession(record, scope.session_id))
    return filtered.map((record) => {
      const position = record.status === "pending" ? this.#concurrency.queuePosition(record.model, record.task_id) : undefined
      return position === undefined ? { record } : { record, queue_position: position }
    })
  }

  forget(taskId: string): void {
    this.#clearIdleDisposeTimer(taskId)
    this.#live.get(taskId)?.unsubscribe()
    this.#live.delete(taskId)
    const subscribers = this.#childSubscribers.get(taskId)
    if (subscribers !== undefined) {
      for (const unsubscribe of subscribers.values()) unsubscribe()
      this.#childSubscribers.delete(taskId)
    }
    this.#background.delete(taskId)
    this.#released.delete(taskId)
    this.#runStats.delete(taskId)
    this.#steering.dropPending(taskId)
  }

  getResidentHandle(taskId: string): ManagedChildHandle | undefined { return this.#live.get(taskId)?.handle }

  subscribeChild(taskId: string, listener: ManagedChildListener): () => void {
    const live = this.getResidentHandle(taskId)
    // Idempotent cleanup: callers (task_output waits) may release twice, and the manager sweeps too.
    if (live !== undefined) return onceOnly(live.subscribe(listener))
    const subscribers = this.#childSubscribers.get(taskId) ?? new Map<ManagedChildListener, () => void>()
    this.#childSubscribers.set(taskId, subscribers)
    // Pending listeners have no handle yet. A placeholder lets cleanup remove them before promotion.
    subscribers.set(listener, () => {
      subscribers.delete(listener)
      if (subscribers.size === 0) this.#childSubscribers.delete(taskId)
    })
    return () => subscribers.get(listener)?.()
  }

  runStatsSnapshot(taskId: string): TaskRunStats | undefined { return this.#runStats.get(taskId)?.snapshot(this.#now()) }

  residentTaskIds(): readonly string[] { return [...this.#live.keys()] }

  promoteToBackground(taskId: string): boolean {
    const promoted = !this.wasBackground(taskId)
    this.#background.add(taskId)
    // Background intent must survive the owning process: a resumed manager reads the RECORD to
    // decide terminal notification, so promotion is persisted, not just held in memory.
    // A promoted task is neither a background spawn nor a plain foreground run: the mode records
    // the hand-off so terminal accounting keeps the two populations apart.
    this.#options.store.mutate(taskId, (record) => {
      const backgroundMode = promotedBackgroundMode(record)
      if (record.notify_on_terminal && record.background_mode === backgroundMode) return record
      return { ...record, notify_on_terminal: true, background_mode: backgroundMode }
    })
    return promoted
  }

  // The record is authoritative (it outlives this process); the in-memory set only answers for
  // tasks whose record is unsaved or unreadable.
  wasBackground(taskId: string): boolean {
    const record = this.#tryLoad(taskId)
    if (record === null) return this.#background.has(taskId)
    return record.notify_on_terminal
  }

  respawn(record: TaskRecord, resumeSessionPath?: string): Promise<RespawnResult> {
    return respawnManagedTask({
      record,
      sessionPath: resumeSessionPath,
      stateDir: this.#options.store.stateDir,
      runners: this.#options.runners,
      rpcRunner: this.#rpcRespawnRunner,
      ...(this.#options.trustedRespawnLaunch === undefined
        ? {}
        : { trustedLaunch: this.#options.trustedRespawnLaunch }),
    })
  }

  async reattach(record: TaskRecord, handle: ManagedChildHandle): Promise<ReattachResult> {
    this.#clearIdleDisposeTimer(record.task_id)
    const result = await reattachManagedTask({
      record,
      handle,
      store: this.#options.store,
      hostPid: this.#hostPid,
      now: this.#now,
      isAttached: (taskId) => this.#live.has(taskId),
      attachLive: (fresh, attachedHandle) => {
        const unsubscribe = this.#subscribeChildFacts(attachedHandle, fresh)
        this.#live.set(fresh.task_id, { handle: attachedHandle, model: fresh.model, unsubscribe })
        this.#attachChildSubscribers(fresh.task_id, attachedHandle)
        return unsubscribe
      },
      detachLive: (taskId, attachedHandle, unsubscribe) => {
        unsubscribe()
        if (this.#live.get(taskId)?.handle === attachedHandle) this.#live.delete(taskId)
      },
      armOutcome: (fresh, attachedHandle, epoch) => {
        this.#outcome.trackOutcome(fresh.task_id, attachedHandle, fresh.model, epoch)
        void this.#steering.notifyStarted(fresh.task_id)
      },
    })
    if (result.ok) this.#rescheduleIdleDisposeIfSettled(record.task_id)
    return result
  }

  waitFor(taskId: string, options?: { readonly signal?: AbortSignal }): Promise<TaskRecord> {
    const signal = options?.signal
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("waitFor aborted"))
    const id = parseTaskId(taskId)
    const current = this.#tryLoad(id)
    if (current !== null && current !== undefined && isTerminalRecord(current)) return Promise.resolve(current)
    const list = this.#waiters.get(id) ?? []
    if (signal === undefined) {
      // task_output races completion.then() against a timeout without a catch; keeping this path
      // resolve-only is safe until that caller starts passing an AbortSignal.
      return new Promise((resolve) => {
        list.push({ resolve, reject: () => undefined, cleanup: () => undefined })
        this.#waiters.set(id, list)
      })
    }
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        const index = list.indexOf(waiter)
        if (index < 0) return
        list.splice(index, 1)
        if (list.length === 0) this.#waiters.delete(id)
        waiter.reject(signal.reason ?? new Error("waitFor aborted"))
      }
      const waiter: TaskWaiter = {
        resolve,
        reject,
        cleanup: () => signal.removeEventListener("abort", onAbort),
      }
      list.push(waiter)
      this.#waiters.set(id, list)
      signal.addEventListener("abort", onAbort, { once: true })
    })
  }

  // Test-only observability for proving waitFor never retains empty waiter-map keys.
  waiterKeyCount(): number { return this.#waiters.size }

  // Test-only observability for proving the release guard never grows unboundedly across revives.
  releasedKeyCount(): number { return this.#released.size }

  async #startRunner(
    taskId: string,
    runner: ManagedRunner,
    spec: ManagedStartSpec,
  ): Promise<ManagedChildHandle> {
    let lastError: unknown
    for (let attempt = 1; attempt <= START_ATTEMPTS; attempt += 1) {
      try {
        return await runner.start(spec)
      } catch (error) {
        lastError = error
        if (attempt >= START_ATTEMPTS || !retryableStartFailure(error)) throw error
        log("senpi-task runner start retry", {
          taskId,
          attempt,
          failureKind: startFailureKind(error),
          detail: startFailureDetail(error),
        })
        await delay(START_RETRY_DELAY_MS)
      }
    }
    throw lastError
  }

  async #launch(context: LaunchContext): Promise<{ ok: true } | { ok: false; error: string }> {
    const { record, managedSpec, runner, model } = context
    const startResult = this.#options.store.transition(record.task_id, { type: "start", timestamp: nowIso(this.#now) })
    if (!startResult.applied) {
      this.#releaseSlot(record.task_id, model, record.notification.run_epoch)
      this.#steering.dropPending(record.task_id)
      this.#settleWaiters(record.task_id)
      return { ok: false, error: "task was cancelled before launch" }
    }

    let handle: ManagedChildHandle
    try {
      handle = await this.#startRunner(record.task_id, runner, managedSpec)
    } catch (error) { // no-excuse-ok: catch - runner boundary converts every thrown value into a public classification.
      const message = publicStartFailureMessage(error)
      log("senpi-task runner start failed", {
        taskId: record.task_id,
        failureKind: startFailureKind(error),
        detail: startFailureDetail(error),
      })
      this.#releaseSlot(record.task_id, model, record.notification.run_epoch)
      this.#options.store.transition(record.task_id, { type: "fail", timestamp: nowIso(this.#now), error_message: message })
      this.#options.store.appendEvent(record.task_id, { type: "task_start_failed", payload: { error_message: message } })
      this.#steering.dropPending(record.task_id)
      this.#settleWaiters(record.task_id)
      return { ok: false, error: message }
    }

    const current = this.#tryLoad(record.task_id)
    if (current?.status === "cancelled") {
      this.#live.set(record.task_id, { handle, model, unsubscribe: () => undefined })
      await (this.#options.destruction ?? NOOP_DESTRUCTION).destroyResidentTask(record.task_id, "cancel")
      this.#releaseSlot(record.task_id, model, record.notification.run_epoch)
      this.#settleWaiters(record.task_id)
      return { ok: false, error: "task was cancelled during launch" }
    }

    const unsubscribe = this.#subscribeChildFacts(handle, record)
    this.#live.set(record.task_id, {
      handle,
      model,
      unsubscribe,
      managedSpec,
      runner,
    })
    this.#attachChildSubscribers(record.task_id, handle)
    this.#recordSpawnFacts(record.task_id, handle)
    this.#outcome.trackOutcome(record.task_id, handle, model, record.notification.run_epoch)
    void this.#steering.notifyStarted(record.task_id)
    return { ok: true }
  }

  // Persist the spawned child's OS pid onto the running record so task_output(status) and session_start
  // reconciliation can see (and, for an orphan, signal) the live process. The pure decision lives in
  // recordSpawnedPid; in-process children (no pid) and already-terminal records are left untouched.
  #attachChildSubscribers(taskId: string, handle: ManagedChildHandle): void {
    const subscribers = this.#childSubscribers.get(taskId)
    if (subscribers === undefined) return
    for (const [listener] of subscribers) {
      const detach = handle.subscribe(listener)
      subscribers.set(listener, onceOnly(() => {
        detach()
        subscribers.delete(listener)
        if (subscribers.size === 0) this.#childSubscribers.delete(taskId)
      }))
    }
  }

  #recordSpawnFacts(taskId: string, handle: ManagedChildHandle): void {
    const current = this.#tryLoad(taskId)
    if (current === null || isTerminalRecord(current)) return
    const withPid = recordSpawnedPid(current, handle.pid) ?? current
    const spawnSpec = handle.spawnSpec
    // A v1 spawn_spec persisted at spawn is authoritative: the rpc echo would rewrite it as the
    // legacy {cwd, extensions, member_env} shape, dropping the rebuild facts v1 carries.
    const updated: TaskRecord = spawnSpec === undefined || (current.spawn_spec !== undefined && isSpawnSpecV1(current.spawn_spec))
      ? withPid
      : {
          ...withPid,
          spawn_spec: {
            cwd: spawnSpec.cwd,
            ...(spawnSpec.extensions === undefined ? {} : { extensions: spawnSpec.extensions }),
            ...(spawnSpec.memberEnv === undefined ? {} : { member_env: spawnSpec.memberEnv }),
          },
        }
    if (updated !== current) this.#options.store.replace(updated)
  }

  // Each handle feeds the transcript log, per-run stats and the parent's live usage entries.
  // Only per-run stats reset on revive. The stats listener also adopts turns the
  // child starts on its own after its run settled. Looked up per event so a revive can
  // swap in a fresh tracker without resubscribing.
  #subscribeChildFacts(handle: ManagedChildHandle, record: TaskRecord): () => void {
    const taskId = record.task_id
    const reportUsage = createChildUsageListener(record, this.#options.onChildUsage)
    const modelApplied = handle.onDeferredModelApplied?.((applied) => this.#saveChildModel(taskId, applied, handle))
    const transcript = subscribeTranscriptLog(handle, this.#options.store, taskId)
    this.#runStats.set(taskId, createRunStatsTracker(this.#now(), this.#now))
    const stats = handle.subscribe((event) => {
      // A turn that starts with no run tracked was woken by the child's own background work. It is
      // adopted first so the new run's stats tracker sees the turn from its start.
      if (event.type === "agent_start" && handle.isRunActive?.() === false) {
        this.#clearIdleDisposeTimer(taskId)
        this.#steering.adoptWake(taskId)
      }
      this.#runStats.get(taskId)?.accept(event)
      reportUsage?.(event)
    })
    return () => {
      modelApplied?.()
      transcript()
      stats()
    }
  }

  async #tryRuntimeFallback(input: {
    readonly taskId: string
    readonly handle: ManagedChildHandle
    readonly model: string
    readonly epoch: number
    readonly outcome: Awaited<ReturnType<ManagedChildHandle["waitForOutcome"]>>
    readonly runStats: TaskRunStats | undefined
    readonly timestamp: string
  }): Promise<boolean> {
    if (
      input.outcome.status !== "error"
      || input.outcome.killed === true
      || (
        input.outcome.failure.kind !== "child-turn-failed"
        && input.outcome.failure.kind !== "child-prompt-failed"
      )
      || (input.runStats?.tool_calls ?? 0) > 0
    ) {
      return false
    }

    const record = this.#tryLoad(input.taskId)
    const nextModel = record?.fallback_models?.[0]
    const live = this.#live.get(input.taskId)
    if (
      record == null
      || nextModel === undefined
      || live?.handle !== input.handle
      || live.managedSpec === undefined
      || live.runner === undefined
    ) {
      return false
    }
    const managedSpec = live.managedSpec
    const runner = live.runner

    await (this.#options.destruction ?? NOOP_DESTRUCTION)
      .destroyResidentTask(input.taskId, "fallback_handoff")

    live.unsubscribe()
    this.#live.delete(input.taskId)
    this.#releaseSlot(input.taskId, input.model, input.epoch)

    const remainingModels = record.fallback_models?.slice(1) ?? []
    const fallbackAttempts = [
      ...(record.fallback_attempts
        ?? (record.resolved_model === undefined ? [] : [record.resolved_model])),
      nextModel,
    ]
    const nextEpoch = record.notification.run_epoch + 1
    const nextRecord: TaskRecord = {
      ...record,
      model: nextModel.display,
      resolved_model: nextModel,
      fallback_models: remainingModels,
      fallback_attempts: fallbackAttempts,
      updated_at: input.timestamp,
      notification: {
        ...record.notification,
        run_epoch: nextEpoch,
      },
    }
    this.#options.store.replace(nextRecord)
    this.#options.store.appendEvent(input.taskId, {
      type: "task_model_fallback",
      payload: {
        from_model: record.model,
        to_model: nextModel.display,
        error_message: input.outcome.failure.message,
      },
    })

    const nextSpec: ManagedStartSpec = {
      ...managedSpec,
      model: nextModel.display,
      requestedModel: record.requested_model,
      fallbackModels: remainingModels,
      ...resolvedReasoningFields(nextModel),
    }
    const launch = (): void => {
      void this.#launchRuntimeFallback({
        record: nextRecord,
        managedSpec: nextSpec,
        runner,
        model: nextModel.display,
      })
    }

    if (this.#concurrency.tryAcquire(nextModel.display, input.taskId, nextEpoch)) {
      launch()
    } else {
      this.#concurrency.enqueue(nextModel.display, input.taskId, nextEpoch, launch)
    }
    return true
  }

  async #launchRuntimeFallback(context: LaunchContext): Promise<void> {
    const current = this.#tryLoad(context.record.task_id)
    if (current?.status !== "running") {
      this.#releaseSlot(
        context.record.task_id,
        context.model,
        context.record.notification.run_epoch,
      )
      this.#settleWaiters(context.record.task_id)
      return
    }

    let handle: ManagedChildHandle
    try {
      handle = await this.#startRunner(context.record.task_id, context.runner, context.managedSpec)
    } catch (error) {
      const message = publicStartFailureMessage(error)
      log("senpi-task fallback runner start failed", {
        taskId: context.record.task_id,
        failureKind: startFailureKind(error),
        detail: startFailureDetail(error),
      })
      this.#releaseSlot(
        context.record.task_id,
        context.model,
        context.record.notification.run_epoch,
      )
      this.#options.store.transition(context.record.task_id, {
        type: "fail",
        timestamp: nowIso(this.#now),
        error_message: message,
      })
      this.#settleWaiters(context.record.task_id)
      return
    }

    const unsubscribe = this.#subscribeChildFacts(handle, context.record)
    this.#live.set(context.record.task_id, {
      handle,
      model: context.model,
      unsubscribe,
      managedSpec: context.managedSpec,
      runner: context.runner,
    })
    this.#attachChildSubscribers(context.record.task_id, handle)
    this.#recordSpawnFacts(context.record.task_id, handle)
    this.#outcome.trackOutcome(
      context.record.task_id,
      handle,
      context.model,
      context.record.notification.run_epoch,
    )
  }

  // A revived child is running again and SHOULD occupy a slot; re-acquire it and re-arm outcome
  // tracking under the new run_epoch so the eventual second completion releases the slot cleanly.
  #reserveForRevive(taskId: string): { readonly ok: false } | { readonly ok: true; commit(): void; release(): void } {
    this.#clearIdleDisposeTimer(taskId)
    const live = this.#live.get(taskId)
    const record = this.#tryLoad(taskId)
    if (live === undefined || record === null || record === undefined) return { ok: false }
    const epoch = record.notification.run_epoch + 1
    if (!this.#concurrency.tryAcquire(live.model, taskId, epoch)) return { ok: false }
    this.#reviving.add(taskId)
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      this.#reviving.delete(taskId)
      this.#concurrency.releaseLease(taskId, epoch)
    }
    return {
      ok: true,
      release,
      commit: () => {
        this.#reviving.delete(taskId)
        this.#runStats.set(taskId, createRunStatsTracker(this.#now(), this.#now))
        this.#outcome.trackOutcome(taskId, live.handle, live.model, epoch)
      },
    }
  }

  async #revivePersisted(record: TaskRecord, message: string): Promise<PersistedReviveResult> {
    const taskId = record.task_id
    this.#clearIdleDisposeTimer(taskId)
    if (this.#live.has(taskId) || this.#persistedReviving.has(taskId)) {
      return {
        ok: false,
        kind: "not_continuable",
        reason: `Agent ${taskId} already has an active or resuming session in this process.`,
      }
    }
    if (record.killed === true) {
      return {
        ok: false,
        kind: "not_continuable",
        reason: `Agent ${taskId} was forcibly killed and cannot be resumed.`,
      }
    }
    if (isTeamMemberTaskRecord(record)) {
      return {
        ok: false,
        kind: "not_continuable",
        reason: `Agent ${taskId} belongs to a team run; use team_send or team_replace_member instead.`,
      }
    }
    const sessionPath = findLatestChildSessionPath(this.#options.store.stateDir, taskId)
    if (sessionPath === undefined) {
      return {
        ok: false,
        kind: "not_continuable",
        reason: `Agent ${taskId} has no persisted session transcript to resume.`,
      }
    }
    this.#persistedReviving.add(taskId)
    const releaseReclamationLock = beginLocalReclamation({ store: this.#options.store }, taskId)
    if (releaseReclamationLock === undefined) {
      this.#persistedReviving.delete(taskId)
      return {
        ok: false,
        kind: "not_continuable",
        reason: `Agent ${taskId} is already being reclaimed by session reconciliation.`,
      }
    }
    try {
      // Claim exclusive ownership on disk BEFORE respawning so concurrent session-resume
      // reconciliation or another live host process cannot launch a duplicate session.
      const priorEpoch = record.notification.run_epoch
      let claimRejectReason: string | undefined
      let claimedBefore: TaskRecord | undefined
      const claimed = this.#options.store.mutate(taskId, (fresh) => {
        if (fresh.killed === true) {
          claimRejectReason = `Agent ${taskId} was forcibly killed and cannot be resumed.`
          return fresh
        }
        if (isTeamMemberTaskRecord(fresh)) {
          claimRejectReason = `Agent ${taskId} belongs to a team run; use team_send or team_replace_member instead.`
          return fresh
        }
        if (fresh.notification.run_epoch !== priorEpoch) {
          claimRejectReason = `Agent ${taskId} changed state before resume could start.`
          return fresh
        }
        if (
          fresh.residency_state === "resident" &&
          fresh.host_pid !== undefined &&
          fresh.host_pid !== this.#hostPid &&
          isPidAlive(fresh.host_pid)
        ) {
          claimRejectReason = `Agent ${taskId} is still owned by another live host process (pid ${fresh.host_pid}).`
          return fresh
        }
        if ((fresh.execution_mode === "process" || isAgyAgentModel(fresh.model)) && isPidAlive(fresh.pid)) {
          claimRejectReason = `Agent ${taskId} still has a live child process (pid ${fresh.pid}).`
          return fresh
        }
        claimedBefore = fresh
        return {
          ...fresh,
          residency_state: "resident",
          host_pid: this.#hostPid,
          updated_at: nowIso(this.#now),
        }
      })
      if (claimed === null || claimRejectReason !== undefined || claimedBefore === undefined) {
        return {
          ok: false,
          kind: "not_continuable",
          reason: claimRejectReason ?? `Agent ${taskId} could not be claimed for resume.`,
        }
      }
      const snapshotBeforeClaim = claimedBefore
      const rollbackClaim = (): void => {
        try {
          this.#options.store.mutate(taskId, (fresh) => {
            if (fresh.host_pid !== this.#hostPid || fresh.notification.run_epoch !== priorEpoch) return fresh
            return snapshotBeforeClaim
          })
        } catch { /* best-effort rollback */ }
      }

      const epoch = priorEpoch + 1
      if (!this.#concurrency.tryAcquire(claimed.model, taskId, epoch)) {
        rollbackClaim()
        return {
          ok: false,
          kind: "capacity_deferred",
          reason: "Task capacity is full; retry explicitly.",
        }
      }
      let slotReleased = false
      const releaseSlot = (): void => {
        if (slotReleased) return
        slotReleased = true
        this.#concurrency.releaseLease(taskId, epoch)
      }

      const respawned = await respawnManagedTask({
        record: claimed,
        sessionPath,
        stateDir: this.#options.store.stateDir,
        runners: this.#options.runners,
        rpcRunner: this.#rpcRespawnRunner,
        skipAutoContinue: true,
        ...(this.#options.trustedRespawnLaunch === undefined
          ? {}
          : { trustedLaunch: this.#options.trustedRespawnLaunch }),
      })
      if (!respawned.ok) {
        rollbackClaim()
        releaseSlot()
        return {
          ok: false,
          kind: "not_continuable",
          reason: `Failed to resume ${taskId} from its saved session: ${respawned.reason}`,
        }
      }
      const handle = respawned.handle

      // Re-verify fresh on-disk state after async respawn before committing so we never
      // clobber a concurrent cancel/state transition that landed while respawning.
      let commitRejected: string | undefined
      const committed = this.#options.store.mutate(taskId, (fresh) => {
        if (
          fresh.host_pid !== this.#hostPid ||
          fresh.residency_state !== "resident" ||
          fresh.notification.run_epoch !== priorEpoch ||
          fresh.killed === true
        ) {
          commitRejected = `Agent ${taskId} changed state while resuming.`
          return fresh
        }
        const { final_response: _final, error_message: _error, run_stats: _stats, killed: _killed, ...rest } = fresh
        return {
          ...rest,
          status: "running",
          residency_state: "resident",
          host_pid: this.#hostPid,
          updated_at: nowIso(this.#now),
          notification: { ...fresh.notification, run_epoch: epoch },
          ...(handle.pid === undefined ? {} : { pid: handle.pid }),
        }
      })
      if (committed === null || commitRejected !== undefined) {
        try { await discardManagedHandle(handle) } catch { /* best-effort cleanup */ }
        releaseSlot()
        return {
          ok: false,
          kind: "not_continuable",
          reason: commitRejected ?? `Agent ${taskId} changed state while resuming.`,
        }
      }

      const unsubscribe = this.#subscribeChildFacts(handle, committed)
      this.#live.set(taskId, { handle, model: committed.model, unsubscribe })
      this.#attachChildSubscribers(taskId, handle)
      this.#runStats.set(taskId, createRunStatsTracker(this.#now(), this.#now))
      try {
        await handle.followUp(message)
      } catch (error) {
        unsubscribe()
        if (this.#live.get(taskId)?.handle === handle) this.#live.delete(taskId)
        this.#runStats.delete(taskId)
        try {
          this.#options.store.mutate(taskId, (fresh) => {
            if (fresh.host_pid !== this.#hostPid || fresh.notification.run_epoch !== epoch) return fresh
            return snapshotBeforeClaim
          })
        } catch { /* best-effort rollback */ }
        try { await discardManagedHandle(handle) } catch { /* best-effort cleanup */ }
        releaseSlot()
        throw error
      }
      // Arm outcome tracking AFTER followUp starts the resumed turn so restored idle handles
      // (AGY, in-process, RPC) return the new turn's outcome rather than a pre-followUp idle value.
      this.#outcome.trackOutcome(taskId, handle, committed.model, epoch)
      this.#options.store.appendEvent(taskId, {
        type: "revived",
        payload: { run_epoch: epoch, cause: "persisted_resume" },
      })
      return { ok: true, run_epoch: epoch }
    } finally {
      releaseReclamationLock()
      this.#persistedReviving.delete(taskId)
    }
  }

  #reserveForReattach(record: TaskRecord): { readonly ok: false } | { readonly ok: true; release(): void } {
    if (isTerminalRecord(record)) return { ok: true, release: () => undefined }
    const epoch = record.notification.run_epoch + 1
    if (!this.#concurrency.tryAcquire(record.model, record.task_id, epoch)) return { ok: false }
    return { ok: true, release: () => this.#concurrency.releaseLease(record.task_id, epoch) }
  }

  #releaseSlot(taskId: string, model: string, epoch: number): void {
    // Release once per (task, epoch). A stale re-release of an already-released epoch is a no-op;
    // a revived task's higher epoch supersedes the prior one so its later release still counts.
    const released = this.#released.get(taskId)
    if (released !== undefined && released >= epoch) return
    this.#released.set(taskId, epoch)
    this.#concurrency.releaseLease(taskId, epoch)
  }

  #releaseSlotForTask(taskId: string): void {
    const live = this.#live.get(taskId)
    if (live === undefined) return
    const epoch = this.#tryLoad(taskId)?.notification.run_epoch ?? 0
    this.#releaseSlot(taskId, live.model, epoch)
  }

  #removeCapacityWaiter(taskId: string): void {
    const record = this.#tryLoad(taskId)
    if (record === null || record === undefined) return
    this.#concurrency.remove(record.model, taskId)
  }

  #settleWaiters(taskId: string): void {
    const record = this.#tryLoad(taskId)
    if (record === null || record === undefined) return
    const waiters = this.#waiters.get(taskId)
    if (waiters === undefined) return
    const settling = waiters.splice(0)
    if (waiters.length === 0) this.#waiters.delete(taskId)
    for (const waiter of settling) {
      waiter.cleanup()
      waiter.resolve(record)
    }
  }

  #tryLoad(taskId: string): TaskRecord | null {
    try {
      return this.#options.store.load(taskId)
    } catch {
      return null
    }
  }

  #resolveTaskId(idOrName: string): string | undefined {
    const direct = this.#tryLoad(idOrName)
    if (direct !== null) return direct.task_id
    try {
      return this.#options.store.list().records.find((record) => record.name === idOrName)?.task_id
    } catch {
      return undefined
    }
  }

  #isIdleDisposable(record: TaskRecord, handle: ManagedChildHandle): boolean {
    if (this.#options.destruction === undefined || this.#idleDisposeMs === null) return false
    if (isTeamMemberTaskRecord(record)) return false
    if (!isTerminalRecord(record) || record.residency_state !== "resident") return false
    return isAgyAgentModel(record.model) || record.execution_mode === "process" || handle.pid !== undefined
  }

  #clearIdleDisposeTimer(taskId: string): void {
    const timer = this.#idleDisposeTimers.get(taskId)
    if (timer === undefined) return
    clearTimeout(timer)
    this.#idleDisposeTimers.delete(taskId)
  }

  #rescheduleIdleDisposeIfSettled(taskId: string): void {
    const live = this.#live.get(taskId)
    if (live === undefined) return
    const record = this.#tryLoad(taskId)
    if (record === null || !this.#isIdleDisposable(record, live.handle)) return
    this.#scheduleIdleDispose(taskId, live.handle, record.notification.run_epoch)
  }

  #scheduleIdleDispose(taskId: string, handle: ManagedChildHandle, epoch: number): void {
    this.#clearIdleDisposeTimer(taskId)
    if (this.#options.destruction === undefined || this.#idleDisposeMs === null) return
    if (this.#live.get(taskId)?.handle !== handle) return
    const record = this.#tryLoad(taskId)
    if (record === null || record.notification.run_epoch !== epoch || !this.#isIdleDisposable(record, handle)) return
    const timer = setTimeout(() => {
      void this.#runIdleDispose(taskId, handle, epoch)
    }, this.#idleDisposeMs)
    timer.unref?.()
    this.#idleDisposeTimers.set(taskId, timer)
  }

  async #runIdleDispose(taskId: string, handle: ManagedChildHandle, epoch: number): Promise<void> {
    this.#idleDisposeTimers.delete(taskId)
    const canDisposeNow = (): boolean => {
      if (this.#options.destruction === undefined) return false
      if (this.#live.get(taskId)?.handle !== handle) return false
      if (this.#idleDisposing.has(taskId) || this.#persistedReviving.has(taskId) || this.#reviving.has(taskId)) {
        return false
      }
      if ((this.#activeSends.get(taskId) ?? 0) > 0 || this.#modelChanges.has(taskId)) return false
      if (handle.isRunActive?.() === true) return false
      const record = this.#tryLoad(taskId)
      return record !== null && record.notification.run_epoch === epoch && this.#isIdleDisposable(record, handle)
    }
    if (!canDisposeNow()) return

    if (handle.readTurnFacts !== undefined) {
      let facts: Awaited<ReturnType<NonNullable<ManagedChildHandle["readTurnFacts"]>>> | undefined
      try {
        facts = await handle.readTurnFacts()
      } catch {
        // Unreachable handle falls through to re-check and teardown.
      }
      if (facts?.streaming === true) return
      if ((facts?.awaiting?.length ?? 0) > 0 || (facts?.watching ?? 0) > 0) {
        if (this.#live.get(taskId)?.handle === handle) {
          this.#scheduleIdleDispose(taskId, handle, epoch)
        }
        return
      }
    }

    if (!canDisposeNow()) return
    const destruction = this.#options.destruction!
    let run!: Promise<void>
    run = (async () => {
      try {
        await destruction.destroyResidentTask(taskId, "cancel_without_abort")
      } catch (error) {
        log("senpi-task manager idle dispose failed", { taskId, error: String(error) })
      } finally {
        if (this.#idleDisposing.get(taskId) === run) this.#idleDisposing.delete(taskId)
      }
    })()
    this.#idleDisposing.set(taskId, run)
    await run
  }
}

export function createTaskManager(options: TaskManagerImplOptions): ReattachingTaskManager {
  return new TaskManagerImpl(options)
}
