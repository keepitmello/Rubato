import type { EnvironmentId } from "@t3tools/contracts";

import { awaitPrepared, isRubatoRequestError, rubatoFetch, RubatoRequestError } from "../companions/rubatoHttp";
import { parseRunsResponse, parseScheduledTask, parseSchedulerState, parseTaskList } from "./scheduleLogic";
import type { ScheduledTask, SchedulerState, ScheduleRun, TaskInput, TaskList } from "./scheduleTypes";

export const SCHEDULE_ROUTE = "/rubato/schedule";
const DEFAULT_TIMEOUT_MS = 15_000;
const CONNECT_WAIT_MS = 5_000;

export interface ScheduleCallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly waitForConnectionMs?: number;
}

export async function callScheduleAction<T = unknown>(
  environmentId: EnvironmentId,
  action: string,
  body: Record<string, unknown> = {},
  options: ScheduleCallOptions = {},
): Promise<T> {
  const prepared = await awaitPrepared(
    environmentId,
    options.waitForConnectionMs ?? CONNECT_WAIT_MS,
    options.signal,
  );
  if (!prepared) {
    throw new RubatoRequestError({
      code: "unavailable",
      message: "This machine is not connected.",
      status: 0,
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener("abort", abort);

  let response: Response;
  try {
    const baseUrl = prepared.httpBaseUrl.replace(/\/+$/, "");
    response = await rubatoFetch(prepared, `${baseUrl}${SCHEDULE_ROUTE}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (cause) {
    if (isRubatoRequestError(cause)) throw cause;
    throw new RubatoRequestError({
      code: "network",
      message:
        cause instanceof Error && cause.name === "AbortError"
          ? "The machine did not answer in time."
          : "Could not reach the machine.",
      status: 0,
    });
  } finally {
    options.signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
  }

  const payload = (await response.json().catch(() => null)) as
    | (Record<string, unknown> & { error?: { code?: string; message?: string } | string })
    | null;

  if (!response.ok) {
    const error = payload?.error;
    const code =
      typeof error === "object" && typeof error?.code === "string"
        ? error.code
        : `http-${response.status}`;
    const message =
      typeof error === "object" && typeof error?.message === "string"
        ? error.message
        : typeof error === "string"
          ? error
          : response.status === 401
            ? "This connection is not allowed to manage scheduled tasks."
            : `The machine returned an error (HTTP ${response.status}).`;
    throw new RubatoRequestError({ code, message, status: response.status });
  }

  return payload as T;
}

function requireTask(raw: unknown): ScheduledTask {
  const task = parseScheduledTask(raw);
  if (!task) {
    throw new RubatoRequestError({
      code: "invalid-response",
      message: "Received an invalid scheduled task response.",
      status: 500,
    });
  }
  return task;
}

export const scheduleApi = {
  async list(environmentId: EnvironmentId, options?: ScheduleCallOptions): Promise<TaskList> {
    const raw = await callScheduleAction(environmentId, "list", {}, options);
    const list = parseTaskList(raw);
    const titles = new Map<string, Promise<string | null>>();
    const tasks = await Promise.all(list.tasks.map(async task => {
      if (!task.sendTo || task.targetTitle || task.sendTo.startsWith("companion")) return task;
      const lookup = titles.get(task.sendTo) ?? callScheduleAction<{title?:string}>(environmentId, "thread", {sessionId:task.sendTo}, options)
        .then(result=>result.title ?? null,()=>null);
      titles.set(task.sendTo,lookup);
      return {...task,targetTitle:await lookup};
    }));
    return {...list,tasks};
  },

  async revision(environmentId: EnvironmentId, options?: ScheduleCallOptions): Promise<{ readonly revision: number }> {
    const raw = await callScheduleAction<{ revision?: unknown }>(environmentId, "revision", {}, options);
    return { revision: typeof raw?.revision === "number" && Number.isFinite(raw.revision) ? raw.revision : 0 };
  },

  async runs(
    environmentId: EnvironmentId,
    taskId: string,
    options?: ScheduleCallOptions,
  ): Promise<{ readonly revision: number; readonly runs: readonly ScheduleRun[] }> {
    const raw = await callScheduleAction(environmentId, "runs", { taskId }, options);
    return parseRunsResponse(raw);
  },

  async create(environmentId: EnvironmentId, task: TaskInput): Promise<ScheduledTask> {
    return requireTask(await callScheduleAction(environmentId, "create", { task }));
  },

  async update(environmentId: EnvironmentId, taskId: string, patch: Partial<TaskInput>): Promise<ScheduledTask> {
    return requireTask(await callScheduleAction(environmentId, "update", { taskId, patch }));
  },

  async setEnabled(environmentId: EnvironmentId, taskId: string, enabled: boolean): Promise<ScheduledTask> {
    return requireTask(await callScheduleAction(environmentId, "set-enabled", { taskId, enabled }));
  },

  async remove(environmentId: EnvironmentId, taskId: string): Promise<void> {
    await callScheduleAction(environmentId, "delete", { taskId });
  },

  async runNow(environmentId: EnvironmentId, taskId: string, fromRunId?: string): Promise<{ readonly requestId: string }> {
    const raw = await callScheduleAction<{ requestId?: unknown }>(
      environmentId,
      "run-now",
      fromRunId ? { taskId, fromRunId } : { taskId },
    );
    return { requestId: typeof raw?.requestId === "string" ? raw.requestId : "" };
  },

  async startScheduler(environmentId: EnvironmentId): Promise<SchedulerState> {
    const raw = await callScheduleAction<{ scheduler?: unknown }>(environmentId, "start-scheduler", {}, {
      timeoutMs: 30_000,
    });
    return parseSchedulerState(raw?.scheduler);
  },
};
