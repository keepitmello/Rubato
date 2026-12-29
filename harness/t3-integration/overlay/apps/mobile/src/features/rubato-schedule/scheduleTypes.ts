import type { AgendaTask, AgendaClock } from "@t3tools/shared/rubatoAgenda";
export type ScheduleLang = "en" | "ko";
export type ScheduleScope = "all" | "personal" | "companion";
export type ScheduleStatusFilter = "active" | "inactive" | "all";
export type ScheduleKind = "daily" | "weekdays" | "weekly" | "interval" | "once";
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type RunStatus = "running" | "success" | "failed" | "skipped";
export type ConditionMode = "on_change" | "every_match";
export type Destination = "session" | "companion" | "conversation";

export type Schedule =
  | { readonly kind: "daily"; readonly time: string }
  | { readonly kind: "weekdays"; readonly time: string }
  | { readonly kind: "weekly"; readonly days: readonly Weekday[]; readonly time: string }
  | {
      readonly kind: "interval";
      readonly everyHours: number;
      readonly everyMinutes?: undefined;
      readonly window?: { readonly start: string; readonly end: string };
    }
  | {
      readonly kind: "interval";
      readonly everyMinutes: number;
      readonly everyHours?: undefined;
      readonly window?: { readonly start: string; readonly end: string };
    }
  | { readonly kind: "once"; readonly date: string; readonly time: string };

export interface TaskCondition {
  readonly command: string;
  readonly summary: string | null;
  readonly mode: ConditionMode;
  readonly timeoutSec: number;
  readonly passOutput: boolean;
}

export interface TaskConditionInput {
  readonly command: string;
  readonly summary?: string | null;
  readonly mode?: ConditionMode;
  readonly timeoutSec?: number;
  readonly passOutput?: boolean;
}

export interface ConditionState {
  readonly lastCheckedAt: string | null;
  readonly lastMatched: boolean | null;
  readonly lastFingerprint: string | null;
  readonly lastTriggeredFingerprint: string | null;
  readonly lastOutputPreview: string | null;
  readonly lastError: string | null;
  readonly unmetCount: number;
}

export interface ConditionTestResult {
  readonly matched: boolean;
  readonly exitCode: number | null;
  readonly output: string;
  readonly outputPreview: string | null;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly fingerprint: string;
  readonly changed: boolean;
  readonly wouldTrigger: boolean;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly error: string | null;
  readonly durationMs: number;
}

export interface ScheduleRun {
  readonly id: string;
  readonly taskId: string;
  readonly trigger: "schedule" | "manual";
  readonly scheduledFor: string | null;
  readonly lastScheduledFor: string | null;
  readonly skipCount: number;
  readonly status: RunStatus;
  readonly reason: string | null;
  readonly detail: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly model: string | null;
  readonly thinking: string | null;
  readonly cwd: string | null;
  readonly kind?: "message";
  readonly sessionId: string | null;
  readonly serverId: string | null;
  readonly title: string | null;
  readonly rerunOf: string | null;
}

export interface ScheduledTask extends AgendaTask {
  readonly systemPrompt?: { readonly id:string } | { readonly text:string; readonly label?:string } | null;
  readonly id: string;
  readonly name: string;
  readonly sendTo: string | null;
  readonly cwd: string | null;
  readonly prompt: string;
  readonly model: string | null;
  readonly thinking: string | null;
  readonly schedule: Schedule;
  readonly condition: TaskCondition | null;
  readonly conditionState: ConditionState | null;
  readonly enabled: boolean;
  readonly summary: string;
  readonly nextRunAt: string | null;
  readonly nextRunLabel: string | null;
  readonly lastRun: ScheduleRun | null;
  readonly running: boolean;
}

export interface SchedulerState {
  readonly running: boolean;
  readonly pid: number | null;
  readonly lastTickAt: string | null;
}

export interface TaskInput {
  readonly name: string;
  readonly sendTo: string | null;
  readonly cwd: string | null;
  readonly prompt: string;
  readonly model: string | null;
  readonly thinking: string | null;
  readonly schedule: Schedule;
  readonly condition?: TaskConditionInput | null;
  readonly enabled?: boolean;
}

export interface SchedulePreview extends AgendaClock {
  readonly summary: string;
  readonly nextRunAt: string | null;
  readonly nextRunLabel: string | null;
}

export interface TaskList extends AgendaClock {
  readonly revision: number;
  readonly scheduler: SchedulerState;
  readonly tasks: readonly ScheduledTask[];
  readonly home: string | null;
}

export interface ScheduleModelChoice {
  readonly slug: string;
  readonly name: string;
  readonly providerLabel: string;
  readonly thinkingLevels?: readonly string[];
}

export interface TaskForm {
  readonly name: string;
  readonly destination: Destination;
  readonly conversation: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly model: string | null;
  readonly thinking: string | null;
  readonly kind: ScheduleKind;
  readonly time: string;
  readonly days: readonly Weekday[];
  readonly everyMinutes: number | null;
  readonly everyHours: number;
  readonly windowOn: boolean;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly date: string;
  readonly condition: TaskCondition | null;
  readonly keepCondition: boolean;
}

export type TaskFormField =
  | "name"
  | "conversation"
  | "cwd"
  | "prompt"
  | "days"
  | "time"
  | "date"
  | "window";

export type TaskFormErrors = Partial<Record<TaskFormField, string>>;

export type StatusTone = "info" | "success" | "danger" | "warning" | "neutral";
