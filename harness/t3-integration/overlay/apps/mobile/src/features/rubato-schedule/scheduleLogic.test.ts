import type { ServerSettings } from "@t3tools/contracts";
import { AGY_CLI_ACCOUNT_LABEL } from "@t3tools/shared/rubatoCompanionModelChoice";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const httpMocks = vi.hoisted(() => ({
  awaitPrepared: vi.fn(),
  rubatoFetch: vi.fn(),
}));

vi.mock("../companions/rubatoHttp", () => ({
  RubatoRequestError: class RubatoRequestError extends Error {
    readonly _tag = "RubatoRequestError";
    readonly code: string;
    readonly status: number;
    constructor(args: { code: string; message: string; status: number }) {
      super(args.message);
      this.code = args.code;
      this.status = args.status;
    }
  },
  isRubatoRequestError: (error: unknown) =>
    error instanceof Error && (error as { _tag?: string })._tag === "RubatoRequestError",
  awaitPrepared: httpMocks.awaitPrepared,
  rubatoFetch: httpMocks.rubatoFetch,
}));

import { callScheduleAction, scheduleApi, SCHEDULE_ROUTE } from "./scheduleApi";
import {
  buildScheduleFromForm,
  buildTaskInputFromForm,
  classifyTask,
  COPY,
  emptyTaskForm,
  filterTasks,
  folderBasename,
  formatDuration,
  formatRelativeTime,
  formatScheduleSummary,
  intervalFromPreset,
  intervalPresetValue,
  isQuietConditionSkip,
  isValidDate,
  isValidTime,
  parseRunsResponse,
  parseTaskList,
  reasonLabel,
  runStatusTone,
  scheduleModelChoices,
  targetLabel,
  taskFormFromTask,
  tildePath,
  validateTaskForm,
} from "./scheduleLogic";
import type { ScheduledTask } from "./scheduleTypes";

function makeTask(overrides: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: "task-1",
    name: "Morning digest",
    sendTo: null,
    cwd: "/Users/wy/repos/app",
    prompt: "Summarize changes.",
    model: null,
    thinking: null,
    schedule: { kind: "daily", time: "09:00" },
    condition: null,
    conditionState: null,
    enabled: true,
    summary: "Every day at 9:00 AM",
    nextRunAt: "2026-12-27T00:00:00.000Z",
    nextRunLabel: "Tomorrow at 9:00 AM",
    lastRun: null,
    running: false,
    ...overrides,
  };
}

describe("rubato-schedule formatting & helpers", () => {
  it("formats schedule summaries in English and Korean across all kinds", () => {
    expect(formatScheduleSummary({ kind: "daily", time: "09:00" }, "en")).toBe("Every day at 9:00 AM");
    expect(formatScheduleSummary({ kind: "daily", time: "09:00" }, "ko")).toBe("매일 오전 9시");
    expect(formatScheduleSummary({ kind: "weekdays", time: "14:30" }, "en")).toBe("Weekdays at 2:30 PM");
    expect(formatScheduleSummary({ kind: "weekdays", time: "14:30" }, "ko")).toBe("평일 오후 2:30");
    expect(
      formatScheduleSummary({ kind: "weekly", days: ["mon", "wed", "fri"], time: "08:15" }, "en"),
    ).toBe("Mon, Wed, Fri at 8:15 AM");
    expect(
      formatScheduleSummary({ kind: "weekly", days: ["mon", "wed", "fri"], time: "08:15" }, "ko"),
    ).toBe("월·수·금 오전 8:15");
    expect(formatScheduleSummary({ kind: "interval", everyMinutes: 15 }, "en")).toBe("Every 15 min");
    expect(formatScheduleSummary({ kind: "interval", everyHours: 2, window: { start: "09:00", end: "18:00" } }, "ko")).toBe(
      "2시간마다 (오전 9시–오후 6시)",
    );
    expect(formatScheduleSummary({ kind: "once", date: "2026-12-31", time: "23:45" }, "en")).toBe(
      "2026-12-31 at 11:45 PM",
    );
  });

  it("formats durations and relative times", () => {
    expect(formatDuration("2026-12-26T00:00:00Z", "2026-12-26T00:00:42Z", "en")).toBe("42s");
    expect(formatDuration("2026-12-26T00:00:00Z", "2026-12-26T00:02:15Z", "ko")).toBe("2분 15초");
    expect(formatDuration("2026-12-26T00:00:00Z", "2026-12-26T01:05:00Z", "en")).toBe("1h 5m");
    expect(formatDuration(null, "2026-12-26T00:00:42Z", "en")).toBe("");

    const now = Date.parse("2026-12-26T00:00:00Z");
    expect(formatRelativeTime("2026-12-26T00:20:00Z", now, "en")).toBe("in 20m");
    expect(formatRelativeTime("2026-12-25T22:00:00Z", now, "ko")).toBe("2시간 전");
  });

  it("handles path, target, and status helpers", () => {
    expect(folderBasename("/Users/wy/repos/app/")).toBe("app");
    expect(tildePath("/Users/wy/repos/app", "/Users/wy")).toBe("~/repos/app");
    expect(targetLabel("companion", "en")).toBe("Segno");
    expect(targetLabel("companion:nova", "ko")).toBe("컴패니언 nova");
    expect(targetLabel("01a1b2c3d4e5", "en")).toBe("Existing conversation");
    expect(classifyTask(makeTask())).toBe("personal");
    expect(classifyTask(makeTask({ sendTo: "companion" }))).toBe("companion");
    expect(isQuietConditionSkip({ status: "skipped", reason: "condition-unmet" })).toBe(true);
    expect(runStatusTone({ status: "skipped", reason: "condition-unmet" })).toBe("neutral");
    expect(runStatusTone({ status: "skipped", reason: "sleep" })).toBe("neutral");
    expect(runStatusTone({ status: "failed", reason: "turn-error" })).toBe("danger");
    expect(runStatusTone({ status: "success", reason: null })).toBe("success");
    expect(reasonLabel("sleep", "ko")).toBe("기기가 잠자기 상태였습니다");
  });

  it("converts interval presets accurately", () => {
    expect(intervalPresetValue({ everyMinutes: 15, everyHours: 1 })).toBe("m:15");
    expect(intervalPresetValue({ everyMinutes: null, everyHours: 4 })).toBe("h:4");
    expect(intervalFromPreset("m:30")).toEqual({ everyMinutes: 30, everyHours: 1 });
    expect(intervalFromPreset("h:6")).toEqual({ everyMinutes: null, everyHours: 6 });
    expect(intervalFromPreset("invalid")).toBeNull();
  });
});

describe("rubato-schedule form validation & roundtrip", () => {
  it("validates dates, times, and form fields", () => {
    expect(isValidTime("09:00")).toBe(true);
    expect(isValidTime("24:00")).toBe(false);
    expect(isValidDate("2026-12-26")).toBe(true);
    expect(isValidDate("2026-02-30")).toBe(false);

    const empty = emptyTaskForm("");
    const errs = validateTaskForm(empty, "en");
    expect(errs.name).toBeTruthy();
    expect(errs.cwd).toBeTruthy();
    expect(errs.prompt).toBeTruthy();

    const relativeCwd = validateTaskForm({ ...empty, name: "T", cwd: "repos/app", prompt: "Go" }, "en");
    expect(relativeCwd.cwd).toBeTruthy();

    for (const cwd of ["C:\\work\\Rubato", "D:/work/Rubato", "C:\\", "\\\\server\\share", "\\\\server\\share\\Rubato"]) {
      const form = { ...empty, name: "T", cwd, prompt: "Go" };
      expect(validateTaskForm(form, "en").cwd).toBeUndefined();
      expect(buildTaskInputFromForm(form).cwd).toBe(cwd);
    }
    for (const cwd of ["C:relative", "\\\\server", "\\work\\Rubato"]) {
      expect(validateTaskForm({ ...empty, name: "T", cwd, prompt: "Go" }, "en").cwd).toBe(COPY.errors.cwdAbsolute);
    }

    const badWindow = validateTaskForm(
      {
        ...empty,
        name: "Poll",
        cwd: "/Users/wy/app",
        prompt: "Check",
        kind: "interval",
        windowOn: true,
        windowStart: "18:00",
        windowEnd: "09:00",
      },
      "en",
    );
    expect(badWindow.window).toBeTruthy();

    const noDays = validateTaskForm(
      { ...empty, name: "Weekly", cwd: "/Users/wy/app", prompt: "Check", kind: "weekly", days: [] },
      "en",
    );
    expect(noDays.days).toBeTruthy();

    const companionMissingConv = validateTaskForm(
      { ...empty, name: "Ping", destination: "conversation", conversation: "", prompt: "Hi" },
      "en",
    );
    expect(companionMissingConv.conversation).toBeTruthy();
  });

  it("roundtrips tasks and preserves existing conditions when enabled", () => {
    const task = makeTask({
      model: "openai/gpt-5",
      schedule: { kind: "interval", everyHours: 2, window: { start: "09:00", end: "18:00" } },
      condition: {
        command: "test -f ready",
        summary: "Ready file exists",
        mode: "on_change",
        timeoutSec: 10,
        passOutput: true,
      },
    });
    const form = taskFormFromTask(task);
    expect(form.keepCondition).toBe(true);
    const input = buildTaskInputFromForm(form);
    expect(input.model).toBe("openai/gpt-5");
    expect(input.schedule).toEqual(task.schedule);
    expect(input.condition).toEqual(task.condition);

    const cleared = buildTaskInputFromForm({ ...form, keepCondition: false });
    expect(cleared.condition).toBeNull();
    expect(buildScheduleFromForm({ ...emptyTaskForm("/a"), kind: "weekdays", time: "10:00" })).toEqual({
      kind: "weekdays",
      time: "10:00",
    });
  });

  it("filters and sorts tasks by enabled state, next run time, and query", () => {
    const tasks = [
      makeTask({ id: "b", name: "Beta", enabled: false }),
      makeTask({ id: "c", name: "Gamma", enabled: true, nextRunAt: "2026-12-28T00:00:00Z" }),
      makeTask({ id: "a", name: "Alpha", enabled: true, nextRunAt: "2026-12-26T12:00:00Z", sendTo: "companion" }),
    ];
    expect(filterTasks(tasks, { status: "active", search: "" }).map((t) => t.id)).toEqual(["a", "c"]);
    expect(filterTasks(tasks, { status: "inactive", search: "" }).map((t) => t.id)).toEqual(["b"]);
    expect(filterTasks(tasks, { status: "all", search: "segno" }).map((t) => t.id)).toEqual(["a"]);
    expect(filterTasks(tasks, { status: "all", scope: "personal", search: "" }).map((t) => t.id)).toEqual(["c", "b"]);
  });
});

describe("rubato-schedule parsing & API client", () => {
  beforeEach(() => {
    httpMocks.awaitPrepared.mockReset();
    httpMocks.rubatoFetch.mockReset();
  });

  it("parses valid task lists and drops malformed entries safely", () => {
    const list = parseTaskList({
      revision: 4,
      scheduler: { running: true, pid: 123, lastTickAt: "2026-12-26T00:00:00Z" },
      home: "/Users/wy",
      tasks: [makeTask(), { id: "bad", name: "Broken", schedule: { kind: "unknown" } }],
    });
    expect(list.revision).toBe(4);
    expect(list.scheduler.running).toBe(true);
    expect(list.tasks).toHaveLength(1);
    expect(() => parseTaskList("not-an-object")).toThrow();

    const runs = parseRunsResponse({
      revision: 4,
      runs: [{ id: "r1", taskId: "task-1", trigger: "manual", status: "success", skipCount: 0 }],
    });
    expect(runs.runs[0]?.trigger).toBe("manual");
    expect(runs.runs[0]?.status).toBe("success");
  });

  it("sends POST requests via rubatoFetch and maps errors cleanly", async () => {
    httpMocks.awaitPrepared.mockResolvedValue({ httpBaseUrl: "http://mac.local:3773/", httpAuthorization: null });
    httpMocks.rubatoFetch.mockResolvedValue(
      new Response(JSON.stringify({ revision: 2, scheduler: { running: true }, tasks: [], home: "/Users/wy" }), {
        status: 200,
      }),
    );
    const result = await scheduleApi.list("mac-1" as never);
    expect(result.revision).toBe(2);
    expect(httpMocks.rubatoFetch).toHaveBeenCalledWith(
      expect.anything(),
      `http://mac.local:3773${SCHEDULE_ROUTE}/list`,
      expect.objectContaining({ method: "POST" }),
    );

    httpMocks.rubatoFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "not-found", message: "Task missing." } }), { status: 404 }),
    );
    await expect(callScheduleAction("mac-1" as never, "delete", { taskId: "x" })).rejects.toMatchObject({
      code: "not-found",
      status: 404,
      message: "Task missing.",
    });

    httpMocks.awaitPrepared.mockResolvedValue(null);
    await expect(scheduleApi.list("mac-1" as never)).rejects.toMatchObject({
      code: "unavailable",
      status: 0,
    });
  });
});

describe("rubato-schedule model option mapping", () => {
  it("maps native rubato-pi and eligible Antigravity options with normalized labels and filtering", () => {
    const agent = (value: string) => ({ name: "RUBATO_LOCAL_AGY_AGENT", value });
    const instances = {
      "agy-helena": { displayName: "헬레나", environment: [agent("helena")] },
      "agy-rubato-lead": { displayName: "Antigravity", environment: [agent("rubato-lead")] },
      "agy-sub": {
        displayName: "Antigravity [sub]",
        environment: [agent("rubato-lead"), { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" }],
      },
      "agy-remote": { displayName: "Remote", environment: [] },
    } as unknown as ServerSettings["providerInstances"];

    const agyModels = [
      { slug: "gemini-4-neon", name: "Neon 4" },
      { slug: "claude-opus-5-5-high", name: "Opus 5.5 High" },
      { slug: "gemini-3-pro", name: "Legacy 3" },
    ];
    const providers = [
      {
        instanceId: "agy-helena" as never,
        driver: "antigravity" as const,
        enabled: true,
        installed: true,
        status: "ready" as const,
        availability: "available" as const,
        displayName: "헬레나",
        models: agyModels,
      },
      {
        instanceId: "agy-rubato-lead" as never,
        driver: "antigravity" as const,
        enabled: true,
        installed: true,
        status: "ready" as const,
        availability: "available" as const,
        displayName: "Antigravity",
        models: agyModels,
      },
      {
        instanceId: "agy-sub" as never,
        driver: "antigravity" as const,
        enabled: true,
        installed: true,
        status: "ready" as const,
        availability: "available" as const,
        displayName: "Antigravity [sub]",
        models: agyModels,
      },
      {
        instanceId: "agy-remote" as never,
        driver: "antigravity" as const,
        enabled: true,
        installed: true,
        status: "ready" as const,
        availability: "available" as const,
        displayName: "Remote",
        models: agyModels,
      },
    ] as unknown as Parameters<typeof scheduleModelChoices>[1];

    const options = [
      {
        selection: { instanceId: "rubato" as never, model: "anthropic/claude-opus-5-5" },
        providerDriver: "rubato-pi",
        providerLabel: "Rubato",
        label: "Claude Opus 5.5",
        shortName: "Opus 5.5",
      },
      // Duplicate rubato-pi slug should be dropped.
      {
        selection: { instanceId: "rubato-2" as never, model: "anthropic/claude-opus-5-5" },
        providerDriver: "rubato-pi",
        providerLabel: "Rubato",
        label: "Duplicate Opus",
      },
      // Hidden and unavailable options should be excluded.
      {
        selection: { instanceId: "rubato" as never, model: "openai/gpt-6-hidden" },
        providerDriver: "rubato-pi",
        providerLabel: "Rubato",
        label: "Hidden",
        isHidden: true,
      },
      {
        selection: { instanceId: "rubato" as never, model: "openai/gpt-6-down" },
        providerDriver: "rubato-pi",
        providerLabel: "Rubato",
        label: "Unavailable",
        isUnavailable: true,
      },
      // Non-Rubato, non-Antigravity provider should be excluded.
      {
        selection: { instanceId: "codex-cli" as never, model: "gpt-6.2-sol" },
        providerDriver: "codex",
        providerLabel: "Codex",
        label: "GPT 6.2 Sol",
      },
      // Shared CLI login uses normalized account.label ("Antigravity"), not first agent name ("헬레나").
      {
        selection: { instanceId: "agy-helena" as never, model: "gemini-4-neon" },
        providerDriver: "antigravity",
        providerLabel: "헬레나",
        label: "Neon",
        shortName: "",
      },
      // Duplicate CLI route should be dropped.
      {
        selection: { instanceId: "agy-helena" as never, model: "gemini-4-neon" },
        providerDriver: "antigravity",
        providerLabel: "헬레나",
        label: "Neon 4 Duplicate",
      },
      // Secondary instance sharing the CLI login is not offered by companionModelAccounts.
      {
        selection: { instanceId: "agy-rubato-lead" as never, model: "gemini-4-neon" },
        providerDriver: "antigravity",
        providerLabel: "Antigravity",
        label: "Neon 4 Secondary",
      },
      // Isolated profile keeps its own display label and uses rubato-agy-profile prefix.
      {
        selection: { instanceId: "agy-sub" as never, model: "claude-opus-5-5-high" },
        providerDriver: "antigravity",
        providerLabel: "Antigravity [sub]",
        label: "Opus 5.5 High",
        shortName: "Opus High",
      },
      // Legacy or unsupported model slug rejected by scheduledAgyModelSlug.
      {
        selection: { instanceId: "agy-sub" as never, model: "gemini-3-pro" },
        providerDriver: "antigravity",
        providerLabel: "Antigravity [sub]",
        label: "Legacy 3",
      },
      // Antigravity instance without RUBATO_LOCAL_AGY_AGENT is excluded.
      {
        selection: { instanceId: "agy-remote" as never, model: "gemini-4-neon" },
        providerDriver: "antigravity",
        providerLabel: "Remote",
        label: "Remote Neon",
      },
    ];

    expect(scheduleModelChoices(options, providers, instances)).toEqual([
      { slug: "anthropic/claude-opus-5-5", name: "Opus 5.5", providerLabel: "Rubato" },
      { slug: "rubato-agy-cli/agy-helena/gemini-4-neon", name: "Neon 4", providerLabel: AGY_CLI_ACCOUNT_LABEL },
      {
        slug: "rubato-agy-profile/agy-sub/claude-opus-5-5-high",
        name: "Opus 5.5 (Antigravity) (High)",
        providerLabel: "Antigravity [sub]",
      },
    ]);
  });
});

import { agenda, chooseMachines, dualTime } from "@t3tools/shared/rubatoAgenda";

it("keeps machine clocks, named targets and read-only move receipts on the phone",()=>{
  const original=makeTask({sendTo:"a-conversation",targetTitle:"Roo",updatedAt:"version",movedTo:{destination:"VM",ticket:"receipt"}});
  const state=parseTaskList({tasks:[original],timeZone:"UTC",moveVersion:1,targets:[{title:"Roo",sendTo:"companion:roo"}]});
  expect(state).toMatchObject({timeZone:"UTC",moveVersion:1,tasks:[{targetTitle:"Roo",updatedAt:"version",movedTo:original.movedTo}]});
  expect(dualTime("2026-12-31T00:00:00Z","ko",state.timeZone,"Asia/Seoul")).toMatch(/09:00.*00:00/);
});

it("merges all checked machines without dropping a colliding task id",()=>{
  const machines=chooseMachines(["primary","vm","offline"],["vm","primary"],"primary");
  const rows=agenda(machines.ids.map(environmentId=>({environmentId,tasks:[makeTask({nextRunAt:environmentId==="vm"?"2026-12-29T03:00:00Z":"2026-12-29T13:00:00+09:00"})]})));
  expect(rows.map(row=>row.environmentId)).toEqual(["vm","primary"]);
  expect(machines.createOn).toBe("primary");
  expect(machines.showOwner).toBe(true);
});

import { targetPreview } from "./scheduleLogic";

it("requires a confirmed instant and target clock rather than falling back to phone time", () => {
  const result = { nextRunAt: "2026-12-31T00:00:00Z", summary: "", nextRunLabel: null };
  expect(targetPreview(result, "ko", "Asia/Seoul")?.label).toContain("09:00");
  expect(targetPreview({ ...result, timeZone: "UTC" }, "ko", "Asia/Seoul")?.label).toContain("00:00");
  expect(targetPreview(result, "ko")).toBeNull();
  expect(targetPreview(result, "ko", "Bad/Zone")).toBeNull();
  expect(targetPreview({ ...result, nextRunAt: null }, "en", "UTC")).toBeNull();
});
