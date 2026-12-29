// @vitest-environment jsdom
import type { EnvironmentId } from "@t3tools/contracts";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { TaskDetailSheet } from "./TaskDetailSheet";
import type { ScheduledTask, ScheduleRun } from "./scheduleTypes";

const { runs } = vi.hoisted(() => ({ runs: vi.fn() }));
vi.mock("./scheduleApi", () => ({ scheduleApi: { runs } }));
vi.mock("react-native", () => ({ Pressable: ({ children }: { children: ReactNode }) => children, View: "div" }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: ({ children }: { children: ReactNode }) => children }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: ({ children }: { children: ReactNode }) => children }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => children }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ confirm: vi.fn() }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: () => null }));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("./ScheduleStatusTag", () => ({ ScheduleStatusTag: ({ label }: { label: string }) => label }));

it.each(["empty", "error"] as const)("keeps a completed run when the earlier history response arrives late (%s)", async (late) => {
  const old = Promise.withResolvers<{ runs: ScheduleRun[] }>();
  const task: ScheduledTask = {
    id: "daily", name: "Daily", enabled: true, running: false, cwd: "/project", sendTo: null,
    prompt: "Review", model: null, thinking: null, schedule: { kind: "daily", time: "09:00" },
    summary: "", condition: null, conditionState: null, nextRunAt: null, nextRunLabel: null, lastRun: null,
  };
  const run: ScheduleRun = {
    id: "first", taskId: task.id, status: "success", trigger: "schedule", reason: null, detail: null,
    skipCount: 0, model: null, thinking: null, cwd: null, scheduledFor: null, lastScheduledFor: null,
    startedAt: "2026-12-01T09:00:00Z", finishedAt: "2026-12-01T09:00:02Z",
    sessionId: null, serverId: null, title: null, rerunOf: null,
  };
  runs.mockReset().mockReturnValueOnce(old.promise).mockResolvedValueOnce({ runs: [run] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (revisionSignal: number) => act(async () => root.render(createElement(TaskDetailSheet, {
    environmentId: "mac" as EnvironmentId, task, machine: "Mac", timeZone: "UTC", lang: "en",
    revisionSignal, onClose: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(), onToggleEnabled: vi.fn(),
    onRunNow: vi.fn(), onRecover: vi.fn(),
  })));
  try {
    await render(1);
    await render(2); // The scheduler's revision advances as the first run completes.
    const latest = host.textContent;
    expect(latest).toContain("2s");
    await act(async () => { if (late === "empty") old.resolve({ runs: [] }); else old.reject(new Error("offline")); });
    expect(host.textContent).toBe(latest);
    expect(runs.mock.calls).toEqual([["mac", "daily"], ["mac", "daily"]]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
