export type DayName = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"
export type IntervalMinutes = 5 | 10 | 15 | 30
export type IntervalHours = 1 | 2 | 3 | 4 | 6 | 12
export type Schedule =
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; days: DayName[]; time: string }
  | { kind: "interval"; everyHours: IntervalHours; everyMinutes?: undefined; window?: { start: string; end: string } }
  | { kind: "interval"; everyMinutes: IntervalMinutes; everyHours?: undefined; window?: { start: string; end: string } }
  | { kind: "once"; date: string; time: string }

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
export type SkipReason = "sleep" | "not-running" | "overlap" | "condition-unmet" | "condition-unchanged"
export type FailureReason = "cwd-missing" | "engine-unavailable" | "start-failed" | "model" | "turn-error" | "aborted" | "interrupted"
  | "no-target" | "delivery-failed" | "condition-error" | "system-prompt"

export type TaskSystemPrompt =
  | { readonly id: string }
  | { readonly text: string; readonly label?: string }

export type TaskSystemPromptInput =
  | string
  | { readonly id: string }
  | { readonly text: string; readonly label?: string | null }

export type ConditionMode = "on_change" | "every_match"

export interface TaskCondition {
  command: string
  summary: string | null
  mode: ConditionMode
  timeoutSec: number
  passOutput: boolean
}

export interface TaskConditionInput {
  command: string
  summary?: string | null
  mode?: ConditionMode
  timeoutSec?: number
  passOutput?: boolean
}

export interface ConditionState {
  lastCheckedAt: string | null
  lastMatched: boolean | null
  lastFingerprint: string | null
  lastTriggeredFingerprint: string | null
  lastOutputPreview: string | null
  lastError: string | null
  unmetCount: number
}

export interface ConditionEvaluation {
  matched: boolean
  exitCode: number | null
  output: string
  outputPreview: string | null
  stderr: string
  truncated: boolean
  fingerprint: string
  changed: boolean
  wouldTrigger: boolean
  timedOut: boolean
  aborted: boolean
  error: string | null
  durationMs: number
}

/** "companion" (Segno, whichever conversation is its own at the time) or a conversation id. */
export type SendTo = "companion" | (string & {})

export interface Task {
  movedTo?: { destination: string; ticket: string }
  id: string
  name: string
  /** Null: each run starts a new session in `cwd`. Set: each run sends `prompt` to that conversation, no session. */
  sendTo: SendTo | null
  /** Null for a message task. */
  cwd: string | null
  prompt: string
  model: string | null
  thinking: ThinkingLevel | null
  /** Null: Rubato's default system prompt. Set: registered prompt `{ id }` or inline `{ text, label? }`. Null for message tasks. */
  systemPrompt: TaskSystemPrompt | null
  schedule: Schedule
  condition: TaskCondition | null
  conditionState: ConditionState | null
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface Run {
  id: string
  taskId: string
  trigger: "schedule" | "manual"
  scheduledFor: string | null
  lastScheduledFor: string | null
  skipCount: number
  status: "running" | "success" | "failed" | "skipped"
  reason: SkipReason | FailureReason | null
  detail: string | null
  startedAt: string | null
  finishedAt: string | null
  model: string | null
  thinking: string | null
  cwd: string | null
  /** "message" for a run that sent a message (its sessionId is the conversation it reached); absent for a session run. */
  kind?: "message"
  sessionId: string | null
  serverId: string | null
  title: string | null
  rerunOf: string | null
}

export interface TaskView extends Task {
  summary: string
  nextRunAt: string | null
  nextRunLabel: string | null
  lastRun: Run | null
  running: boolean
}

export interface SchedulerStatus {
  running: boolean
  pid: number | null
  startedAt: string | null
  lastTickAt: string | null
}

export interface TaskInput {
  name: string
  sendTo?: SendTo | null
  cwd?: string | null
  prompt: string
  schedule: Schedule
  condition?: TaskConditionInput | null
  model?: string | null
  thinking?: ThinkingLevel | null
  systemPrompt?: TaskSystemPromptInput | null
  enabled?: boolean
}

export interface SchedulePreview {
  schedule: Schedule
  summary: string
  nextRunAt: string | null
  nextRunLabel: string | null
}

export declare class ScheduleError extends Error {
  constructor(code: ScheduleError["code"], message: string, options?: { field?: string; closest?: Schedule })
  code: "invalid" | "schedule-unsupported" | "schedule-in-past" | "not-found" | "already-running" | "scheduler-offline" | "busy" | "corrupt"
  field?: string
  closest?: Schedule
  toJSON(): { code: string; message: string; field?: string; closest?: Schedule }
}

export interface ScheduleStore {
  readonly files: { root: string; state: string; lock: string; scheduler: string; logs: string }
  list(): Promise<{ revision: number; scheduler: SchedulerStatus; tasks: TaskView[] }>
  get(taskId: string): Promise<TaskView>
  revision(): Promise<number>
  runs(taskId: string, options?: { limit?: number }): Promise<{ revision: number; runs: Run[] }>
  stageMove(input: TaskInput): Promise<{ ticket: string }>
  relinquish(taskId: string, updatedAt: string, enabled: boolean, destination: string, ticket: string): Promise<{ destination: string; ticket: string }>
  acceptMove(ticket: string): Promise<TaskView>
  create(input: TaskInput): Promise<TaskView>
  update(taskId: string, patch: Partial<TaskInput>): Promise<TaskView>
  setEnabled(taskId: string, enabled: boolean): Promise<TaskView>
  remove(taskId: string): Promise<{ deleted: true }>
  runNow(taskId: string, options?: { fromRunId?: string | null }): Promise<{ requestId: string }>
  /** One message now, outside any task; the scheduler delivers it. */
  send(message: { to: SendTo; text: string }): Promise<{ requestId: string }>
  preview(schedule: unknown, options?: { now?: Date }): SchedulePreview
  schedulerStatus(): SchedulerStatus
}

export declare const SCHEDULE_KINDS: readonly Schedule["kind"][]
export declare const INTERVAL_HOURS: readonly number[]
export declare const INTERVAL_MINUTES: readonly number[]
export declare const DAY_NAMES: readonly DayName[]
export declare const THINKING_LEVELS: readonly ThinkingLevel[]
export declare const CONDITION_MODES: readonly ConditionMode[]
export declare const CONDITION_DEFAULT_TIMEOUT_SEC: number
export declare const CONDITION_MIN_TIMEOUT_SEC: number
export declare const CONDITION_MAX_TIMEOUT_SEC: number
export declare const CONDITION_COMMAND_CHARS: number
export declare const CONDITION_SUMMARY_CHARS: number
export declare const CONDITION_OUTPUT_BYTES: number
export declare const CONDITION_PREVIEW_CHARS: number
export declare const EMPTY_CONDITION_FINGERPRINT: string
export declare const COMPANION_TARGET: "companion"
export declare const MESSAGE_CHARS: number
export declare const SYSTEM_PROMPT_LIMIT: number
export declare const SYSTEM_PROMPT_LABEL_LIMIT: number
export declare function validateCondition(value: unknown): TaskCondition | null
export declare function conditionSpawnSpec(command: string, options?: {
  platform?: NodeJS.Platform; env?: Record<string, string | undefined>
}): {
  file: string
  args: string[]
  options: { detached: boolean; windowsHide: boolean; windowsVerbatimArguments?: boolean }
}
export declare function fingerprintConditionOutput(output: unknown): string
export declare function previewConditionOutput(text: unknown, maxChars?: number): string | null
export declare function appendConditionOutput(baseText: string, output: unknown, options?: { maxTotalChars?: number | null; truncated?: boolean }): string
export declare function evaluateCondition(condition: TaskConditionInput, options?: {
  cwd?: string | null; env?: Record<string, string | undefined>; signal?: AbortSignal; previousFingerprint?: string | null
}): Promise<ConditionEvaluation>
export declare function validateSendTo(value: unknown): SendTo | null
export declare function validateMessageText(value: unknown): string
export declare function validateSystemPrompt(value: unknown): TaskSystemPrompt | null
export declare const GRACE_MS: number
export declare const RUNS_KEPT_PER_TASK: number
export declare function createScheduleStore(options?: { env?: Record<string, string | undefined>; now?: () => Date; root?: string }): ScheduleStore
export declare function findTask<T extends { id: string; name: string }>(tasks: T[], query: string | undefined): T
export declare function scheduleHome(env?: Record<string, string | undefined>): string
export declare function validateSchedule(input: unknown, options?: { now?: Date }): Schedule
export declare function previewSchedule(input: unknown, options?: { now?: Date }): SchedulePreview
export declare function describeSchedule(schedule: Schedule, options?: { now?: Date }): string
export declare function formatNextRun(date: Date | string | null, now?: Date): string | null
export declare function formatClock(value: number | Date): string
export declare function nextRunAfter(schedule: Schedule, after?: Date): Date | null
export declare function occurrencesBetween(schedule: Schedule, from: Date, to: Date): Date[]
export declare function validateTaskFields(input: unknown, options?: { partial?: boolean; now?: Date; current?: Task }): Partial<TaskInput>
export declare function judgeTask(task: Task & { evaluatedThrough: string | null }, options: {
  now: Date; schedulerStartedAt?: Date | string | null; running?: boolean; graceMs?: number
}): { fire: Date | null; skips: { scheduledFor: Date; reason: SkipReason }[]; evaluatedThrough: Date; disable: boolean }
export declare function recordSkip(runs: Run[], options: {
  taskId: string; scheduledFor: Date; reason: SkipReason; cwd: string | null; newId: () => string; now: Date
}): Run
export declare function pruneRuns(runs: Run[], limit?: number): Run[]
