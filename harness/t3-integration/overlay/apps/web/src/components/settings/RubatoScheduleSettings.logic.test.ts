import { describe, expect, it } from "@effect/vitest";

import type { ScheduledTask, ScheduleRun } from "../../state/rubatoSchedule";
import {
  COPY,
  COPY_KO,
  classifyTask,
  conditionInputFromForm,
  conditionStatusText,
  durationLabel,
  emptyForm,
  filterTasks,
  folderBasename,
  formFieldOf,
  formFromTask,
  formatNextRunLocalized,
  formatScheduleSummary,
  inputFromForm,
  intervalFromPreset,
  intervalPresetValue,
  isCompletedOnceTask,
  isQuietConditionSkip,
  lastRunCompactLabel,
  partitionAndGroup,
  reasonLabel,
  runActions,
  runBadgeVariant,
  runTimeLabel,
  scheduleFromForm,
  scheduleModels,
  scopeCounts,
  statusLabel,
  systemPromptDisplay,
  systemPromptInputFromForm,
  targetLabel,
  taskHasRecentFailure,
  taskNextLabel,
  validateForm,
  whenLabel,
  type SystemPromptLibraryEntry,
  type TaskForm,
} from "./RubatoScheduleSettings.logic";

const now = new Date(2026, 8, 29, 10, 30); // Tue, Sep 29 2026, 10:30 local

it("offers Gemini 4+ once per official login, with its catalog reasoning options", () => {
  const options = [{ id: "low", label: "Low" }];
  const hydrogen = { slug: "gemini-4-hydrogen", name: "Hydrogen", capabilities: {
    optionDescriptors: [{ id: "reasoningEffort", type: "select", options }],
  } };
  const opus = { slug: "claude-opus-5-5", name: "Opus 5.5 (Antigravity)", capabilities: {
    optionDescriptors: [{ id: "reasoningEffort", type: "select", options }],
  } };
  const providers = ["lead", "another-agent", "work"].map(instanceId => ({
    instanceId, driver: "antigravity", enabled: true, status: "ready", displayName: "Work",
    models: [hydrogen, opus, { slug: "gemini-3-test", name: "Older" }, { slug: "claude-opus-4-6", name: "Unsupported" }],
  }));
  const settings = Object.fromEntries(providers.map(({ instanceId }) => [instanceId, { environment: [
    { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
    ...(instanceId === "work" ? [{ name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" }] : []),
  ] }]));
  expect(scheduleModels(providers as never, settings as never)).toEqual([
    { slug: `rubato-agy-cli/lead/${hydrogen.slug}`, name: "Antigravity · Hydrogen 4", reasoning: options },
    { slug: `rubato-agy-cli/lead/${opus.slug}`, name: "Antigravity · Opus 5.5 (Antigravity)", reasoning: options },
    { slug: `rubato-agy-profile/work/${hydrogen.slug}`, name: "Work · Hydrogen 4", reasoning: options },
    { slug: `rubato-agy-profile/work/${opus.slug}`, name: "Work · Opus 5.5 (Antigravity)", reasoning: options },
  ]);
});

const filled = (patch: Partial<TaskForm> = {}): TaskForm => ({
  ...emptyForm(now),
  name: " Morning digest ",
  cwd: "/code/repo",
  prompt: " Summarize ",
  ...patch,
});

function run(patch: Partial<ScheduleRun>): ScheduleRun {
  return {
    id: "r1",
    taskId: "t1",
    trigger: "schedule",
    scheduledFor: new Date(2026, 8, 29, 9, 0).toISOString(),
    lastScheduledFor: null,
    skipCount: 0,
    status: "success",
    reason: null,
    detail: null,
    startedAt: null,
    finishedAt: null,
    model: null,
    thinking: null,
    cwd: "/code/repo",
    sessionId: null,
    serverId: null,
    title: null,
    rerunOf: null,
    ...patch,
  };
}

describe("schedule form", () => {
  it("starts as a daily 9 AM task with nothing chosen for the user", () => {
    const form = emptyForm(now);
    expect(form.kind).toBe("daily");
    expect(form.time).toBe("09:00");
    expect(form.model).toBeNull();
    expect(form.days).toEqual(["tue"]);
    expect(scheduleFromForm(form)).toEqual({ kind: "daily", time: "09:00" });
  });

  it("sends only the chosen kind's inputs, never a cron expression", () => {
    const base = filled({ time: "07:15", days: ["fri", "mon"], everyHours: 3, date: "2026-10-01" });
    expect(scheduleFromForm({ ...base, kind: "daily" })).toEqual({ kind: "daily", time: "07:15" });
    expect(scheduleFromForm({ ...base, kind: "weekdays" })).toEqual({ kind: "weekdays", time: "07:15" });
    expect(scheduleFromForm({ ...base, kind: "weekly" })).toEqual({
      kind: "weekly",
      days: ["mon", "fri"],
      time: "07:15",
    });
    expect(scheduleFromForm({ ...base, kind: "interval" })).toEqual({ kind: "interval", everyHours: 3 });
    expect(scheduleFromForm({ ...base, kind: "once" })).toEqual({ kind: "once", date: "2026-10-01", time: "07:15" });
  });

  it("adds the active-hours window to an interval only when it is on and in order", () => {
    const base = filled({ kind: "interval", everyHours: 2, windowOn: true, windowStart: "09:00", windowEnd: "18:00" });
    expect(scheduleFromForm(base)).toEqual({
      kind: "interval",
      everyHours: 2,
      window: { start: "09:00", end: "18:00" },
    });
    expect(scheduleFromForm({ ...base, windowEnd: "08:00" })).toBeNull();
    expect(validateForm({ ...base, windowEnd: "08:00" }).window).toBe(COPY.errors.window);
  });

  it("asks for what is missing, under the input it belongs to", () => {
    const errors = validateForm({ ...emptyForm(now), kind: "weekly", days: [], cwd: "repo" });
    expect(Object.keys(errors).toSorted()).toEqual(["cwd", "days", "name", "prompt"]);
    expect(errors.cwd).toBe(COPY.errors.cwdAbsolute);
    expect(inputFromForm({ ...emptyForm(now) })).toBeNull();
  });

  it("can save a session task in a Windows project folder selected on the host", () => {
    for (const cwd of ["C:\\work\\Rubato", "D:/work/Rubato", "\\\\server\\share\\Rubato"]) {
      const form = filled({ cwd, systemPromptMode: "inline", systemPromptText: "Review the project" });
      expect(validateForm(form).cwd).toBeUndefined();
      expect(inputFromForm(form)).toMatchObject({ cwd, systemPrompt: { text: "Review the project" } });
    }
    expect(inputFromForm(filled({ cwd: "C:relative" }))).toBeNull();
  });

  it("trims the text it sends and drops reasoning when the default model is chosen", () => {
    expect(inputFromForm(filled({ model: null, thinking: "high" }))).toEqual({
      name: "Morning digest",
      sendTo: null,
      cwd: "/code/repo",
      prompt: "Summarize",
      model: null,
      thinking: null,
      systemPrompt: null,
      schedule: { kind: "daily", time: "09:00" },
      condition: null,
    });
    expect(inputFromForm(filled({ model: "anthropic/claude-opus-5-5", thinking: "high" }))?.thinking).toBe("high");
  });

  it("round-trips an existing task, keeping defaults for inputs its kind does not use", () => {
    const task: ScheduledTask = {
      id: "t1",
      name: "Deps",
      sendTo: null,
      cwd: "/code/repo",
      prompt: "Check deps",
      model: "openai-codex/gpt-6-sol",
      thinking: "high",
      schedule: { kind: "interval", everyHours: 6, window: { start: "08:00", end: "20:00" } },
      condition: null,
      conditionState: null,
      enabled: true,
      summary: "Every 6 hours (08:00–20:00)",
      nextRunAt: null,
      nextRunLabel: null,
      lastRun: null,
      running: false,
    };
    const form = formFromTask(task, now);
    expect(form).toMatchObject({ kind: "interval", everyHours: 6, windowOn: true, windowStart: "08:00", time: "09:00" });
    expect(inputFromForm(form)?.schedule).toEqual(task.schedule);
    expect(formFromTask({ ...task, schedule: { kind: "weekly", days: ["sat", "sun"], time: "10:00" } }, now).days).toEqual([
      "sat",
      "sun",
    ]);
  });

  it("places the service's field errors on the form's inputs", () => {
    expect(formFieldOf("schedule.time")).toBe("time");
    expect(formFieldOf("schedule.days")).toBe("days");
    expect(formFieldOf("schedule.everyHours")).toBe("schedule");
    expect(formFieldOf("schedule.everyMinutes")).toBe("schedule");
    expect(formFieldOf("condition.command")).toBe("conditionCommand");
    expect(formFieldOf("condition.summary")).toBe("conditionSummary");
    expect(formFieldOf("condition.timeoutSec")).toBe("conditionTimeout");
    expect(formFieldOf("systemPrompt")).toBe("systemPrompt");
    expect(formFieldOf("systemPrompt.id")).toBe("systemPrompt");
    expect(formFieldOf("systemPrompt.text")).toBe("systemPromptText");
    expect(formFieldOf("systemPrompt.label")).toBe("systemPromptLabel");
    expect(formFieldOf("cwd")).toBe("cwd");
    expect(formFieldOf("sendTo")).toBe("conversation");
    expect(formFieldOf(undefined)).toBeNull();
    expect(formFieldOf("somethingElse")).toBeNull();
  });
});

describe("message tasks", () => {
  it("sends a message to Segno with no folder or model, whatever the hidden inputs still hold", () => {
    const form = filled({
      destination: "companion",
      model: "xai/grok-4.7",
      thinking: "high",
      systemPromptMode: "inline",
      systemPromptText: "Hidden prompt",
      prompt: " Report time ",
    });
    expect(inputFromForm(form)).toEqual({
      name: "Morning digest",
      sendTo: "companion",
      cwd: null,
      prompt: "Report time",
      model: null,
      thinking: null,
      systemPrompt: null,
      schedule: { kind: "daily", time: "09:00" },
      condition: null,
    });
    // A folder is not asked for when no session starts.
    expect(validateForm({ ...form, cwd: "" })).toEqual({});
  });

  it("asks for the message and, for one conversation, its id", () => {
    expect(validateForm(filled({ destination: "companion", prompt: " " })).prompt).toBe(COPY.errors.message);
    expect(validateForm(filled({ destination: "conversation", conversation: " " })).conversation).toBe(COPY.errors.conversation);
    expect(inputFromForm(filled({ destination: "conversation", conversation: " 01a154ba-8c2a " }))?.sendTo).toBe("01a154ba-8c2a");
  });

  it("opens an existing message task on its destination", () => {
    const task: ScheduledTask = {
      id: "t2",
      name: "Evening report",
      sendTo: "companion",
      cwd: null,
      prompt: "Report time",
      model: null,
      thinking: null,
      schedule: { kind: "daily", time: "20:00" },
      condition: null,
      conditionState: null,
      enabled: true,
      summary: "Every day at 8:00 PM",
      nextRunAt: null,
      nextRunLabel: null,
      lastRun: null,
      running: false,
    };
    expect(formFromTask(task, now)).toMatchObject({ destination: "companion", conversation: "", cwd: "" });
    expect(formFromTask({ ...task, sendTo: "01a154ba-8c2a" }, now)).toMatchObject({ destination: "conversation", conversation: "01a154ba-8c2a" });
    expect(targetLabel("companion")).toBe(COPY.segno);
    expect(targetLabel("01a154ba-8c2a-74f0")).not.toContain("01a154ba");
  });

  it("names why a message did not arrive and opens the conversation it reached", () => {
    expect(reasonLabel(run({ status: "failed", reason: "no-target" }))).toBe(COPY.reasons["no-target"]);
    expect(reasonLabel(run({ status: "failed", reason: "delivery-failed" }))).toBe(COPY.reasons["delivery-failed"]);
    expect(runActions(run({ kind: "message", cwd: null, sessionId: "01a154ba" })).openThread).toBe(true);
  });
});

describe("run history", () => {
  it("offers the thread only when the run has a session", () => {
    expect(runActions(run({ status: "success", sessionId: "s1" }))).toEqual({ openThread: true, rerun: null });
    expect(runActions(run({ status: "running", sessionId: "s1" }))).toEqual({ openThread: true, rerun: null });
    // Failed after the session started: open it and retry.
    expect(runActions(run({ status: "failed", reason: "turn-error", sessionId: "s1" }))).toEqual({
      openThread: true,
      rerun: "retry",
    });
    // Failed before any session existed: there is nothing to open.
    expect(runActions(run({ status: "failed", reason: "cwd-missing", sessionId: null }))).toEqual({
      openThread: false,
      rerun: "retry",
    });
    expect(runActions(run({ status: "skipped", reason: "sleep" }))).toEqual({ openThread: false, rerun: "run-now" });
  });

  it("says only what the scheduler observed about a skip", () => {
    expect(reasonLabel(run({ status: "skipped", reason: "sleep" }))).toBe(COPY.reasons.sleep);
    expect(reasonLabel(run({ status: "skipped", reason: "not-running" }))).toBe(COPY.reasons["not-running"]);
    expect(reasonLabel(run({ status: "skipped", reason: "overlap" }))).toBe(COPY.reasons.overlap);
    expect(reasonLabel(run({ status: "failed", reason: "interrupted" }))).toBe(COPY.reasons.interrupted);
    expect(reasonLabel(run({ status: "failed", reason: "brand-new-code" }))).toBeNull();
    expect(reasonLabel(run({ status: "success" }))).toBeNull();
  });

  it("shows a folded skip row as a count over its span", () => {
    const folded = run({
      status: "skipped",
      reason: "sleep",
      skipCount: 4,
      scheduledFor: new Date(2026, 8, 29, 1, 0).toISOString(),
      lastScheduledFor: new Date(2026, 8, 29, 7, 0).toISOString(),
    });
    expect(statusLabel(folded)).toBe(`${COPY.status.skipped} ×4`);
    expect(runTimeLabel(folded, now)).toContain("1:00 AM–7:00 AM");
    expect(statusLabel(run({ status: "skipped", skipCount: 1 }))).toBe(COPY.status.skipped);
  });

  it("times a manual run by its start and a scheduled one by its slot", () => {
    expect(runTimeLabel(run({}), now)).toBe("Today 9:00 AM");
    expect(
      runTimeLabel(
        run({ trigger: "manual", scheduledFor: null, startedAt: new Date(2026, 8, 28, 22, 5).toISOString() }),
        now,
      ),
    ).toBe("Yesterday 10:05 PM");
  });

  it("measures a finished run, and a running one up to now", () => {
    const startedAt = new Date(2026, 8, 29, 9, 0, 0).toISOString();
    expect(durationLabel(run({ startedAt, finishedAt: new Date(2026, 8, 29, 9, 2, 13).toISOString() }), 0)).toBe("2m 13s");
    expect(durationLabel(run({ status: "running", startedAt }), new Date(2026, 8, 29, 9, 0, 42).getTime())).toBe("42s");
    expect(durationLabel(run({ startedAt: null }), 0)).toBeNull();
  });
});

describe("minute intervals and pre-run conditions", () => {
  it("handles 5/10/15/30 minute presets without cron expressions", () => {
    const preset = intervalFromPreset("m:15");
    expect(preset).toEqual({ everyMinutes: 15, everyHours: 1 });
    const form = filled({ kind: "interval", ...preset!, windowOn: true, windowStart: "09:00", windowEnd: "18:00" });
    expect(intervalPresetValue(form)).toBe("m:15");
    expect(scheduleFromForm(form)).toEqual({
      kind: "interval",
      everyMinutes: 15,
      window: { start: "09:00", end: "18:00" },
    });

    const task: ScheduledTask = {
      id: "t3",
      name: "PR Watch",
      sendTo: null,
      cwd: "/code/repo",
      prompt: "Review PRs",
      model: null,
      thinking: null,
      schedule: { kind: "interval", everyMinutes: 5 },
      condition: {
        command: "gh pr list",
        summary: "3+ open PRs",
        mode: "on_change",
        timeoutSec: 30,
        passOutput: true,
      },
      conditionState: null,
      enabled: true,
      summary: "Every 5 minutes",
      nextRunAt: null,
      nextRunLabel: null,
      lastRun: null,
      running: false,
    };
    const roundTrip = formFromTask(task, now);
    expect(roundTrip).toMatchObject({
      kind: "interval",
      everyMinutes: 5,
      conditionOn: true,
      conditionSummary: "3+ open PRs",
      conditionCommand: "gh pr list",
      conditionMode: "on_change",
      conditionTimeoutSec: "30",
      conditionPassOutput: true,
    });
    expect(inputFromForm(roundTrip)?.condition).toEqual(task.condition);
    expect(inputFromForm(roundTrip)?.schedule).toEqual({ kind: "interval", everyMinutes: 5 });
  });

  it("validates condition inputs when enabled and clears condition when disabled", () => {
    const bad = filled({ conditionOn: true, conditionCommand: " ", conditionTimeoutSec: "90" });
    expect(validateForm(bad)).toMatchObject({
      conditionCommand: COPY.errors.conditionCommand,
      conditionTimeout: COPY.errors.conditionTimeout,
    });
    expect(conditionInputFromForm(bad)).toBeNull();
    expect(inputFromForm(bad)).toBeNull();

    const good = filled({
      conditionOn: true,
      conditionSummary: "  New files  ",
      conditionCommand: "  ls /tmp/in  ",
      conditionMode: "every_match",
      conditionTimeoutSec: "25",
      conditionPassOutput: false,
    });
    expect(validateForm(good)).toEqual({});
    expect(conditionInputFromForm(good)).toEqual({
      command: "ls /tmp/in",
      summary: "New files",
      mode: "every_match",
      timeoutSec: 25,
      passOutput: false,
    });
    expect(inputFromForm({ ...good, conditionOn: false })?.condition).toBeNull();
  });

  it("treats condition-unmet and condition-unchanged skips quietly and formats last-check status", () => {
    const unmetRun = run({ status: "skipped", reason: "condition-unmet", skipCount: 4 });
    expect(isQuietConditionSkip(unmetRun)).toBe(true);
    expect(runBadgeVariant(unmetRun)).toBe("secondary");
    expect(runActions(unmetRun)).toEqual({ openThread: false, rerun: null });
    expect(reasonLabel(unmetRun)).toBe(COPY.reasons["condition-unmet"]);

    const checkedAt = new Date(2026, 8, 29, 10, 0).toISOString();
    expect(conditionStatusText({
      lastCheckedAt: checkedAt,
      lastMatched: false,
      lastFingerprint: null,
      lastTriggeredFingerprint: null,
      lastOutputPreview: null,
      lastError: null,
      unmetCount: 3,
    }, now)).toEqual({ label: "Checked Today 10:00 AM · Not met ×3", tone: "muted" });

    expect(conditionStatusText({
      lastCheckedAt: checkedAt,
      lastMatched: true,
      lastFingerprint: "abc",
      lastTriggeredFingerprint: "abc",
      lastOutputPreview: "PR #1",
      lastError: null,
      unmetCount: 0,
    }, now)).toEqual({ label: "Checked Today 10:00 AM · Matched", tone: "success" });

    expect(conditionStatusText({
      lastCheckedAt: checkedAt,
      lastMatched: false,
      lastFingerprint: null,
      lastTriggeredFingerprint: null,
      lastOutputPreview: null,
      lastError: "Condition timed out after 15s",
      unmetCount: 1,
    }, now)).toEqual({ label: "Checked Today 10:00 AM · Check failed", tone: "error" });
  });
});

function makeTask(patch: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: "t-default",
    name: "Task",
    sendTo: null,
    cwd: "/Users/wy/Github-repos/rubato-lab/rubato",
    prompt: "Do work",
    model: "openai-codex/gpt-6-sol",
    thinking: null,
    schedule: { kind: "daily", time: "09:00" },
    condition: null,
    conditionState: null,
    enabled: true,
    summary: "Every day at 9:00 AM",
    nextRunAt: new Date(2026, 8, 30, 9, 0).toISOString(),
    nextRunLabel: "Tomorrow at 9:00 AM",
    lastRun: null,
    running: false,
    ...patch,
  };
}

describe("two-tier classification, grouping, filtering and inactive split", () => {
  const home = "/Users/wy";
  const personalActive = makeTask({
    id: "p1",
    name: "Dots PR Review",
    cwd: "/Users/wy/Github-repos/rubato-lab/rubato",
    model: "anthropic/claude-opus-5-5",
    condition: { command: "gh pr list", summary: "3+ open PRs or 1 older than 24h", mode: "on_change", timeoutSec: 30, passOutput: true },
    nextRunAt: new Date(2026, 8, 29, 11, 0).toISOString(),
  });
  const personalInactiveDone = makeTask({
    id: "p2",
    name: "One-off Release Audit",
    cwd: "/Users/wy/Github-repos/app-alpha",
    schedule: { kind: "once", date: "2026-09-28", time: "18:00" },
    enabled: false,
    nextRunAt: null,
    lastRun: run({ id: "r-done", taskId: "p2", status: "success" }),
  });
  const companionActive = makeTask({
    id: "c1",
    name: "Evening Segno Check-in",
    sendTo: "companion",
    cwd: null,
    model: null,
    nextRunAt: new Date(2026, 8, 29, 20, 0).toISOString(),
    lastRun: run({ id: "r-fail", taskId: "c1", status: "failed", reason: "delivery-failed" }),
  });
  const companionOff = makeTask({
    id: "c2",
    name: "Roo Digest",
    sendTo: "companion:roo",
    cwd: null,
    model: null,
    enabled: false,
    nextRunAt: null,
  });
  const allTasks = [personalActive, personalInactiveDone, companionActive, companionOff];
  const modelNameOf = (slug: string | null) => (slug === "anthropic/claude-opus-5-5" ? "Claude Opus 5.5" : "Default model");

  it("classifies Personal vs Companion tasks and computes plain tab counts", () => {
    expect(classifyTask(personalActive)).toBe("personal");
    expect(classifyTask(companionActive)).toBe("companion");
    expect(scopeCounts(allTasks)).toEqual({ all: 4, personal: 2, companion: 2 });
    expect(isCompletedOnceTask(personalInactiveDone)).toBe(true);
    expect(isCompletedOnceTask(companionOff)).toBe(false);
    expect(taskHasRecentFailure(companionActive)).toBe(true);
    expect(taskHasRecentFailure(personalActive)).toBe(false);
    expect(folderBasename("/Users/wy/Github-repos/rubato-lab/rubato/")).toBe("rubato");
  });

  it("splits inactive tasks into the bottom drawer under the default Active filter", () => {
    const activeView = filterTasks(allTasks, {
      scope: "all",
      status: "active",
      search: "",
      modelNameOf,
      home,
      lang: "ko",
    });
    expect(activeView.primary.map((t) => t.id)).toEqual(["p1", "c1"]);
    expect(activeView.inactive.map((t) => t.id)).toEqual(["p2", "c2"]);

    const personalOnly = filterTasks(allTasks, {
      scope: "personal",
      status: "active",
      search: "",
      modelNameOf,
      home,
      lang: "ko",
    });
    expect(personalOnly.primary.map((t) => t.id)).toEqual(["p1"]);
    expect(personalOnly.inactive.map((t) => t.id)).toEqual(["p2"]);

    const conditionalView = filterTasks(allTasks, {
      scope: "all",
      status: "conditional",
      search: "",
      modelNameOf,
      home,
      lang: "ko",
    });
    expect(conditionalView.primary.map((t) => t.id)).toEqual(["p1"]);
    expect(conditionalView.inactive).toEqual([]);

    const inactiveView = filterTasks(allTasks, {
      scope: "all",
      status: "inactive",
      search: "",
      modelNameOf,
      home,
      lang: "ko",
    });
    expect(inactiveView.primary.map((t) => t.id)).toEqual(["p2", "c2"]);
    expect(inactiveView.inactive).toEqual([]);
  });

  it("filters by search across name, project path, companion target, model name and condition summary", () => {
    const search = (q: string) =>
      filterTasks(allTasks, { scope: "all", status: "all", search: q, modelNameOf, home, lang: "ko" }).primary.map(
        (t) => t.id,
      );
    expect(search("opus")).toEqual(["p1"]);
    expect(search("older than 24h")).toEqual(["p1"]);
    expect(search("~/Github-repos/app-alpha")).toEqual(["p2"]);
    expect(search("세뇨")).toEqual(["c1"]);
    expect(search("roo")).toEqual(["c2"]);
  });

  it("groups personal tasks by project folder and companion tasks by destination, and supports flat list mode", () => {
    const grouped = partitionAndGroup(allTasks, {
      groupMode: "grouped",
      home,
      projectTitleOf: (cwd) => (cwd.endsWith("/rubato") ? "Rubato" : undefined),
      lang: "ko",
    });
    expect(grouped.personalCount).toBe(2);
    expect(grouped.companionCount).toBe(2);
    expect(grouped.personal.map((g) => ({ title: g.title, subtitle: g.subtitle, count: g.tasks.length }))).toEqual([
      { title: "app-alpha", subtitle: "~/Github-repos/app-alpha", count: 1 },
      { title: "Rubato", subtitle: "~/Github-repos/rubato-lab/rubato", count: 1 },
    ]);
    expect(grouped.companion.map((g) => ({ title: g.title, subtitle: g.subtitle, count: g.tasks.length }))).toEqual([
      { title: COPY_KO.segno, subtitle: COPY_KO.companionConversation, count: 1 },
      { title: COPY_KO.companionNamed("roo"), subtitle: COPY_KO.companionConversation, count: 1 },
    ]);

    const flat = partitionAndGroup(allTasks, { groupMode: "list", home, lang: "ko" });
    expect(flat.personal).toHaveLength(1);
    expect(flat.personal[0]?.tasks).toHaveLength(2);
    expect(flat.companion).toHaveLength(1);
    expect(flat.companion[0]?.tasks).toHaveLength(2);
  });
});

describe("Korean and English localization with zero mixed copy", () => {
  it("formats schedule sentences cleanly in Korean and English", () => {
    expect(formatScheduleSummary({ kind: "daily", time: "01:00" }, now, "ko")).toBe("매일 오전 1:00");
    expect(formatScheduleSummary({ kind: "daily", time: "01:00" }, now, "en")).toBe("Every day at 1:00 AM");
    expect(formatScheduleSummary({ kind: "weekdays", time: "09:00" }, now, "ko")).toBe("평일(월–금) 오전 9:00");
    expect(formatScheduleSummary({ kind: "weekly", days: ["mon", "wed", "fri"], time: "18:30" }, now, "ko")).toBe(
      "매주 월·수·금 오후 6:30",
    );
    expect(
      formatScheduleSummary({ kind: "interval", everyMinutes: 15, window: { start: "09:00", end: "18:00" } }, now, "ko"),
    ).toBe("15분마다 (09:00–18:00)");
    expect(formatScheduleSummary({ kind: "once", date: "2026-11-06", time: "18:00" }, now, "ko")).toBe(
      "11월 6일 오후 6:00 (1회)",
    );
    expect(formatScheduleSummary({ kind: "once", date: "2026-11-06", time: "18:00" }, now, "en")).toBe(
      "Once on Nov 6 at 6:00 PM",
    );
  });

  it("formats next run, timestamps, status labels and compact last-run without English leaks in Korean", () => {
    const tomorrow1am = new Date(2026, 8, 30, 1, 0).toISOString();
    const dec1At8pm = new Date(2026, 11, 1, 20, 0).toISOString();
    expect(formatNextRunLocalized(tomorrow1am, now, "ko")).toBe("내일 오전 1:00");
    expect(formatNextRunLocalized(tomorrow1am, now, "en")).toBe("Tomorrow at 1:00 AM");
    expect(whenLabel(dec1At8pm, now, "ko")).toBe("12월 1일(화) 오후 8:00");
    expect(statusLabel(run({ status: "success" }), "ko")).toBe(COPY_KO.status.success);
    expect(statusLabel(run({ status: "skipped", skipCount: 3 }), "ko")).toBe(`${COPY_KO.status.skipped} ×3`);
    expect(reasonLabel(run({ status: "skipped", reason: "condition-unmet" }), "ko")).toBe(COPY_KO.reasons["condition-unmet"]);
    expect(targetLabel("companion", "ko")).toBe(COPY_KO.segno);
    expect(targetLabel("companion:roo", "ko")).toBe(COPY_KO.companionNamed("roo"));
    expect(durationLabel(run({ startedAt: new Date(2026, 8, 29, 9, 0, 0).toISOString(), finishedAt: new Date(2026, 8, 29, 9, 2, 13).toISOString() }), 0, "ko")).toBe("2분 13초");

    const doneOnce = makeTask({
      enabled: false,
      schedule: { kind: "once", date: "2026-09-28", time: "18:00" },
      nextRunAt: null,
      lastRun: run({ status: "success", scheduledFor: dec1At8pm }),
    });
    expect(taskNextLabel(doneOnce, now, "ko")).toEqual({ text: COPY_KO.done, tone: "muted" });
    expect(taskNextLabel(makeTask({ enabled: false, nextRunAt: null }), now, "ko")).toEqual({ text: COPY_KO.off, tone: "muted" });
    expect(taskNextLabel(makeTask({ enabled: true, nextRunAt: tomorrow1am }), now, "ko")).toEqual({
      text: "내일 오전 1:00",
      tone: "active",
    });

    // Dimmed inactive task uses neutral muted tone instead of loud green success tone.
    expect(lastRunCompactLabel(doneOnce.lastRun, now, "ko", true)).toEqual({
      text: `${COPY_KO.status.success} · 12월 1일(화) 오후 8:00`,
      tone: "muted",
    });
    expect(lastRunCompactLabel(doneOnce.lastRun, now, "ko", false)).toEqual({
      text: `${COPY_KO.status.success} · 12월 1일(화) 오후 8:00`,
      tone: "success",
    });

    const checkedAt = new Date(2026, 8, 29, 10, 0).toISOString();
    expect(
      conditionStatusText(
        {
          lastCheckedAt: checkedAt,
          lastMatched: false,
          lastFingerprint: null,
          lastTriggeredFingerprint: null,
          lastOutputPreview: null,
          lastError: null,
          unmetCount: 3,
        },
        now,
        "ko",
      ),
    ).toEqual({ label: `${COPY_KO.conditionChecked} 오늘 오전 10:00 · ${COPY_KO.conditionUnmet} ×3`, tone: "muted" });
    expect(runTimeLabel(run({ scheduledFor: dec1At8pm }), now, "ko")).toBe("12월 1일(화) 오후 8:00");
  });
});

describe("system prompt form, display, search, and failure reason", () => {
  const library: readonly SystemPromptLibraryEntry[] = [
    { id: "file:/Users/wy/.rubato/prompts/helena.md", label: "헬레나", source: "/Users/wy/.rubato/prompts/helena.md" },
    {
      id: "file:/Users/wy/.rubato/prompts/gone.md",
      label: "Ghost",
      source: "/Users/wy/.rubato/prompts/gone.md",
      missing: true,
    },
  ];

  it("round-trips registered and inline system prompts and validates inputs", () => {
    const regTask = makeTask({ systemPrompt: { id: "file:/Users/wy/.rubato/prompts/helena.md" } });
    const regForm = formFromTask(regTask, now);
    expect(regForm).toMatchObject({
      systemPromptMode: "registered",
      systemPromptId: "file:/Users/wy/.rubato/prompts/helena.md",
    });
    expect(inputFromForm(regForm)?.systemPrompt).toEqual({ id: "file:/Users/wy/.rubato/prompts/helena.md" });

    const inlineTask = makeTask({ systemPrompt: { text: "Be concise.", label: "Auditor" } });
    const inlineForm = formFromTask(inlineTask, now);
    expect(inlineForm).toMatchObject({
      systemPromptMode: "inline",
      systemPromptLabel: "Auditor",
      systemPromptText: "Be concise.",
    });
    expect(inputFromForm(inlineForm)?.systemPrompt).toEqual({ text: "Be concise.", label: "Auditor" });

    // Blank label omits label; default mode sends null.
    expect(systemPromptInputFromForm(filled({ systemPromptMode: "inline", systemPromptText: "Raw", systemPromptLabel: "  " }))).toEqual({
      text: "Raw",
    });
    expect(systemPromptInputFromForm(filled({ systemPromptMode: "default", systemPromptText: "Ignored" }))).toBeNull();

    // Validation checks empty text, empty registered selection, and oversize label.
    expect(validateForm(filled({ systemPromptMode: "inline", systemPromptText: "   " }), "ko").systemPromptText).toBe(
      COPY_KO.errors.systemPromptText,
    );
    expect(validateForm(filled({ systemPromptMode: "registered", systemPromptId: "" })).systemPrompt).toBe(
      COPY.errors.systemPromptChoice,
    );
    expect(
      validateForm(filled({ systemPromptMode: "inline", systemPromptText: "ok", systemPromptLabel: "a".repeat(201) }))
        .systemPromptLabel,
    ).toBe(COPY.errors.systemPromptLabel);
  });

  it("computes quiet card display metadata including missing and unregistered registered prompts", () => {
    expect(systemPromptDisplay(null, library, "en")).toBeNull();
    expect(systemPromptDisplay({ id: "file:/Users/wy/.rubato/prompts/helena.md" }, library, "ko")).toEqual({
      kind: "registered",
      label: "헬레나",
      source: "/Users/wy/.rubato/prompts/helena.md",
      status: "ok",
    });
    expect(systemPromptDisplay({ id: "file:/Users/wy/.rubato/prompts/gone.md" }, library, "en")).toEqual({
      kind: "registered",
      label: "Ghost",
      source: "/Users/wy/.rubato/prompts/gone.md",
      status: "missing",
    });
    expect(systemPromptDisplay({ id: "file:/Users/wy/.rubato/prompts/removed.md" }, library, "en", true)).toEqual({
      kind: "registered",
      label: "removed",
      source: "/Users/wy/.rubato/prompts/removed.md",
      status: "unregistered",
    });
    expect(systemPromptDisplay({ id: "file:/Users/wy/.rubato/prompts/removed.md" }, library, "en", "ready")).toEqual({
      kind: "registered",
      label: "removed",
      source: "/Users/wy/.rubato/prompts/removed.md",
      status: "unregistered",
    });
    // Loading or error states must never falsely mark an absent id as unregistered/removed.
    expect(systemPromptDisplay({ id: "file:/Users/wy/.rubato/prompts/helena.md" }, [], "en", "loading")).toEqual({
      kind: "registered",
      label: "helena",
      source: "/Users/wy/.rubato/prompts/helena.md",
      status: "ok",
    });
    expect(systemPromptDisplay({ id: "file:/Users/wy/.rubato/prompts/helena.md" }, [], "ko", "error")).toEqual({
      kind: "registered",
      label: "helena",
      source: "/Users/wy/.rubato/prompts/helena.md",
      status: "ok",
    });
    // Stale cached entries still show their label during an error without flagging absent ids as removed.
    expect(systemPromptDisplay({ id: "file:/Users/wy/.rubato/prompts/helena.md" }, library, "ko", "error")).toEqual({
      kind: "registered",
      label: "헬레나",
      source: "/Users/wy/.rubato/prompts/helena.md",
      status: "ok",
    });
    expect(COPY.fields.systemPromptLoadError).toBeTruthy();
    expect(COPY_KO.fields.systemPromptLoadError).toContain("불러올 수 없습니다");
    // Unrelated edits preserve the stored registered id even when library loading failed.
    const regTask = makeTask({ systemPrompt: { id: "file:/Users/wy/.rubato/prompts/helena.md" } });
    const renamed = { ...formFromTask(regTask, now), name: "Renamed digest" };
    expect(inputFromForm(renamed)?.systemPrompt).toEqual({ id: "file:/Users/wy/.rubato/prompts/helena.md" });
    expect(systemPromptDisplay({ text: "Custom body" }, library, "ko")).toEqual({
      kind: "inline",
      label: COPY_KO.fields.systemPromptCustomFallback,
      status: "ok",
    });
    expect(systemPromptDisplay({ text: "Custom body", label: "Security reviewer" }, library, "en")).toEqual({
      kind: "inline",
      label: "Security reviewer",
      status: "ok",
    });
  });

  it("matches search by system prompt label and localizes system-prompt failure reason", () => {
    const helenaTask = makeTask({ id: "sp-reg", systemPrompt: { id: "file:/Users/wy/.rubato/prompts/helena.md" } });
    const inlineTask = makeTask({ id: "sp-inline", systemPrompt: { text: "Review", label: "Security reviewer" } });
    const plainTask = makeTask({ id: "sp-plain", systemPrompt: null });
    const modelNameOf = () => "Default model";
    const systemPromptLabelOf = (task: ScheduledTask) => systemPromptDisplay(task.systemPrompt, library, "ko")?.label ?? null;

    expect(
      filterTasks([helenaTask, inlineTask, plainTask], {
        scope: "all",
        status: "all",
        search: "헬레나",
        modelNameOf,
        systemPromptLabelOf,
        home: "/Users/wy",
        lang: "ko",
      }).primary.map((t) => t.id),
    ).toEqual(["sp-reg"]);

    expect(
      filterTasks([helenaTask, inlineTask, plainTask], {
        scope: "all",
        status: "all",
        search: "security reviewer",
        modelNameOf,
        systemPromptLabelOf,
        home: "/Users/wy",
        lang: "en",
      }).primary.map((t) => t.id),
    ).toEqual(["sp-inline"]);

    expect(reasonLabel(run({ status: "failed", reason: "system-prompt" }), "en")).toBe(COPY.reasons["system-prompt"]);
    expect(reasonLabel(run({ status: "failed", reason: "system-prompt" }), "ko")).toBe(COPY_KO.reasons["system-prompt"]);
  });
});

import { agenda, chooseMachines, dualTime, moveSchedule, scheduleInZone, watchSchedules, type SchedulePost } from "@t3tools/shared/rubatoAgenda";

describe("machine-scoped agenda", () => {
  it("only shows owners in a merged list and preserves the primary creation default", () => {
    expect(chooseMachines(["Mac"], [], "Mac")).toMatchObject({showOwner:false,showPicker:false,createOn:"Mac"});
    expect(chooseMachines(["Mac","VM"], ["VM"], "Mac")).toMatchObject({showOwner:false,showPicker:true,createOn:"VM"});
    expect(chooseMachines(["Mac","VM"], ["VM","Mac"], "Mac")).toMatchObject({showOwner:true,createOn:"Mac"});
  });
  it("orders equal ids from different owners by actual instant", () => {
    const rows=agenda([{environmentId:"Mac",tasks:[makeTask({nextRunAt:"2026-09-29T11:00:00+09:00"})]},
      {environmentId:"VM",tasks:[makeTask({nextRunAt:"2026-09-29T01:00:00Z"})]}],now);
    expect(rows.map(r=>r.environmentId)).toEqual(["VM","Mac"]);
    expect(rows[0]!.key).not.toBe(rows[1]!.key);
  });
  it("converts a date and weekdays across midnight and shows both clocks",()=>{
    const iso="2026-12-27T23:00:00Z";
    expect(scheduleInZone({kind:"weekdays",days:[]},iso,"Asia/Seoul","UTC")).toEqual({time:"23:00",kind:"weekly",days:["sun","mon","tue","wed","thu"]});
    expect(scheduleInZone({kind:"once",days:[]},iso,"Asia/Seoul","UTC")).toEqual({time:"23:00",date:"2026-12-27"});
    const dual=dualTime(iso,"ko","UTC","Asia/Seoul");
    expect(dual).toContain("08:00");expect(dual).toContain("23:00");
  });
  it("publishes a reachable schedule and marks the other unavailable, not empty",async()=>{
    const updates:Record<string,unknown>={};
    const stop=watchSchedules(["Mac","VM"],{async list(id){ if(id==="VM") throw new Error();return {revision:1}; },async revision(){return {revision:1}}},(id,value)=>{updates[id]=value},()=>true);
    await Promise.resolve();stop();
    expect(updates).toEqual({Mac:{revision:1},VM:null});
  });
  it("never activates a staged task when its source has not confirmed release",async()=>{
    const calls:string[]=[];
    const post:SchedulePost<string>=async<T,>(id:string,action:string)=>{
      calls.push(`${id}/${action}`); if(action==="move-release") throw new Error("offline"); return {ticket:"ticket"} as T;
    };
    await expect(moveSchedule(post,"Mac","VM",makeTask({updatedAt:"old"}),{})).rejects.toThrow("offline");
    expect(calls).toEqual(["VM/move-stage","Mac/move-release"]);
  });
});
