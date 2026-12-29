import type { AgendaClock, AgendaTask } from "@t3tools/shared/rubatoAgenda";
import type { EnvironmentId } from "@t3tools/contracts";

import { readPrimaryEnvironmentId } from "./environments";
import { readPreparedConnection } from "./session";
import { postRubato } from "./rubatoHttp";

/** The route Rubato adds to the T3 server on this Mac for Settings > Scheduled Tasks. */
const SCHEDULE_ROUTE = "/rubato/schedule";

// Shapes follow @rubato/schedule-core (packages/schedule-core/src/index.d.ts).

export type ScheduleKind = "daily" | "weekdays" | "weekly" | "interval" | "once";
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** When a task runs. Chosen, never typed as a cron expression. Times use the selected scheduler’s local clock. */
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

export type RunStatus = "running" | "success" | "failed" | "skipped";
export type ConditionMode = "on_change" | "every_match";

export type TaskSystemPrompt = { readonly id: string } | { readonly text: string; readonly label?: string };

export type TaskSystemPromptInput =
  | { readonly id: string }
  | { readonly text: string; readonly label?: string | null };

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
  /** The slot it was scheduled for; null for a manual run. */
  readonly scheduledFor: string | null;
  /** The last slot a folded skip row covers. */
  readonly lastScheduledFor: string | null;
  /** How many slots a skip row covers; 0 otherwise. */
  readonly skipCount: number;
  readonly status: RunStatus;
  /** A code. Skips: sleep | not-running | overlap | condition-unmet | condition-unchanged. Failures: cwd-missing | engine-unavailable | start-failed | model | turn-error | aborted | interrupted | no-target | delivery-failed | condition-error | system-prompt. */
  readonly reason: string | null;
  /** The failure's own short text. */
  readonly detail: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly model: string | null;
  readonly thinking: string | null;
  /** Null for a message run. */
  readonly cwd: string | null;
  /** "message": the run sent the task's text to a conversation; its sessionId is that conversation. */
  readonly kind?: "message";
  /** Null when the run failed before a session existed (or before it knew where to send). */
  readonly sessionId: string | null;
  readonly serverId: string | null;
  readonly title: string | null;
  readonly rerunOf: string | null;
}

/** "companion" (Segno, whichever conversation is its own at the time) or a conversation id. */
export type SendTo = string;

export interface ScheduledTask extends AgendaTask {
  readonly id: string;
  readonly name: string;
  /** Null: each run starts a new session in `cwd`. Set: each run sends `prompt` there and starts no session. */
  readonly sendTo: SendTo | null;
  /** Null for a message task. */
  readonly cwd: string | null;
  readonly prompt: string;
  /** "provider/id" as T3 lists Rubato models; null: the user's default model when it runs. */
  readonly model: string | null;
  readonly thinking: string | null;
  /** Null: Rubato's default system prompt. Set: registered prompt `{ id }` or inline `{ text, label? }`. Null for message tasks. */
  readonly systemPrompt?: TaskSystemPrompt | null;
  readonly schedule: Schedule;
  readonly condition: TaskCondition | null;
  readonly conditionState: ConditionState | null;
  readonly enabled: boolean;
  /** The shared sentence for the schedule ("Every day at 9:00 AM"). */
  readonly summary: string;
  readonly nextRunAt: string | null;
  /** The shared label for nextRunAt ("Tomorrow at 9:00 AM"), as of the list call. */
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
  readonly sendTo: SendTo | null;
  readonly cwd: string | null;
  readonly prompt: string;
  readonly model: string | null;
  readonly thinking: string | null;
  readonly systemPrompt?: TaskSystemPromptInput | null;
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
  readonly tasks: ScheduledTask[];
  /** The Mac's home folder, to show paths as ~/…. */
  readonly home: string | null;
}

export function callSchedule<T>(
  env: EnvironmentId | null,
  action: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  // Never offer the desktop primary bearer to a different machine.
  if (!env || (env !== readPrimaryEnvironmentId() && !readPreparedConnection(env)?.httpAuthorization)) {
    return Promise.reject(new Error("Schedule environment unavailable."));
  }
  return postRubato<T>(
    env,
    SCHEDULE_ROUTE,
    action,
    body,
    "scheduled tasks",
    AbortSignal.timeout(action === "test-condition" ? 75_000 : 20_000),
  );
}

export const rubatoSchedule = {
  async list(env: EnvironmentId | null): Promise<TaskList> {
    const result = await callSchedule<TaskList>(env, "list");
    const titles = new Map<string, Promise<string | null>>();
    const tasks = await Promise.all(
      result.tasks.map(async (task) => {
        if (!task.sendTo || task.targetTitle || task.sendTo.startsWith("companion")) return task;
        const title =
          titles.get(task.sendTo) ??
          callSchedule<{ title?: string }>(env, "thread", { sessionId: task.sendTo }).then(
            (r) => r.title ?? null,
            () => null,
          );
        titles.set(task.sendTo, title);
        return { ...task, targetTitle: await title };
      }),
    );
    return { ...result, tasks };
  },
  /** A cheap number that changes with every write; poll it and refetch on change. */
  revision: (env: EnvironmentId | null) => callSchedule<{ revision: number }>(env, "revision"),
  runs: (env: EnvironmentId | null, taskId: string) =>
    callSchedule<{ revision: number; runs: ScheduleRun[] }>(env, "runs", { taskId }),
  create: (env: EnvironmentId | null, task: TaskInput) => callSchedule<ScheduledTask>(env, "create", { task }),
  update: (env: EnvironmentId | null, taskId: string, patch: Partial<TaskInput>) =>
    callSchedule<ScheduledTask>(env, "update", { taskId, patch }),
  setEnabled: (env: EnvironmentId | null, taskId: string, enabled: boolean) =>
    callSchedule<ScheduledTask>(env, "set-enabled", { taskId, enabled }),
  remove: (env: EnvironmentId | null, taskId: string) =>
    callSchedule<{ deleted: true }>(env, "delete", { taskId }),
  runNow: (env: EnvironmentId | null, taskId: string, fromRunId?: string) =>
    callSchedule<{ requestId: string }>(env, "run-now", fromRunId ? { taskId, fromRunId } : { taskId }),
  preview: (env: EnvironmentId | null, schedule: Schedule) =>
    callSchedule<SchedulePreview>(env, "preview", { schedule }),
  testCondition: (
    env: EnvironmentId | null,
    params: { readonly taskId?: string; readonly condition?: TaskConditionInput; readonly cwd?: string | null },
  ) => callSchedule<ConditionTestResult>(env, "test-condition", params),
  /** Registers the Rubato engine with launchd if needed and starts it; resolves once its scheduler runs. */
  startScheduler: (env: EnvironmentId | null) =>
    callSchedule<{ scheduler: SchedulerState }>(env, "start-scheduler"),
  /** The T3 thread a run's session shows as; null while the app has not picked it up yet. */
  thread: (env: EnvironmentId | null, sessionId: string, serverId: string | null) =>
    callSchedule<{ threadId: string | null }>(env, "thread", { sessionId, serverId }),
};
