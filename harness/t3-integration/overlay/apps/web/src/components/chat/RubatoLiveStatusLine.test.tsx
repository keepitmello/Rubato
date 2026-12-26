// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { initializeGT } from "gt-react/testing";
import { RunId } from "@t3tools/contracts";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import { LiveWorkEntryTimelineRow, ThinkingTimelineRow, WorkingTimelineRow } from "./TimelineWorkGroupRows";
import { TimelineRowActivityCtx, TimelineRowCtx, type TimelineRowSharedState, type TimelineRowActivityState, type TimelineRow } from "./timelineRowContext";

vi.mock("./TimelineWorkEntryRow", () => ({ useThreadReadTarget: () => null, threadReadLabel: () => null }));
vi.mock("./TimelinePendingApprovalRow", () => ({ TimelinePendingApprovalRow: () => <span>Approval</span> }));

it("keeps live reasoning inside the disclosure and hands off to approval, failure and completed work", () => {
  initializeGT({ defaultLocale: "en", locale: "en" });
  const host = document.createElement("div");
  const root = createRoot(host);
  const onToggleWorkGroup = vi.fn();
  const pendingApprovals = new Map();
  const render = (children: ReactNode) => act(() => root.render(
    <TimelineRowCtx value={{ pendingApprovals, onToggleWorkGroup, threadRef: null } as unknown as TimelineRowSharedState}>
      <TimelineRowActivityCtx value={{ providerStartingLabel: null, liveAnswerPreview: "Raw prose" } as TimelineRowActivityState}>
        {children}
      </TimelineRowActivityCtx>
    </TimelineRowCtx>,
  ));
  const runId = RunId.make("run");
  const createdAt = "2026-01-01T00:00:00Z";
  const thought = { id: "thought", runId, createdAt, tone: "thinking", itemType: "reasoning", label: "Thinking", detail: "Raw prose", toolLifecycleStatus: "inProgress" } as const;
  const tool = { id: "tool", runId, createdAt, tone: "tool", label: "Running cat", command: "cat a.md", toolLifecycleStatus: "inProgress" } as const;
  const rows = (entries: Array<Extract<TimelineRow, { kind: "work-live" }>["entry"]>, expanded?: string, working = true) =>
    deriveMessagesTimelineRows({
      timelineEntries: entries.map((entry) => ({ kind: "work", id: entry.id, createdAt, entry })),
      runningRunId: working ? runId : null,
      isWorking: working, activeTurnStartedAt: createdAt, turnDiffSummaries: [], supportsConversationRollback: false,
      expandedWorkGroupIds: new Set(expanded ? [expanded] : []),
    });
  try {
    const initial = rows([]);
    render(<>{initial.map((row) => row.kind === "working" ? <WorkingTimelineRow key={row.id} row={row} /> :
      row.kind === "thinking" ? <ThinkingTimelineRow key={row.id} row={row} /> : null)}</>);
    expect(host.textContent).toBe("Thinking…");
    const thinking = rows([thought]).find((row) => row.kind === "work-live")!;
    render(<LiveWorkEntryTimelineRow row={thinking} />);
    expect(host.textContent).toBe("Thinking…");
    expect(host.querySelectorAll("[data-rubato-live-status] i")).toHaveLength(3);
    expect(host.querySelector("[data-live-icon]")).toBeNull();
    const live = rows([tool, thought]).find((row) => row.kind === "work-live")!;
    render(<LiveWorkEntryTimelineRow row={live} />);
    expect(host.textContent).toContain("cat");
    expect(host.textContent).not.toContain(thought.detail);
    expect(host.querySelector("[data-live-icon]")).not.toBeNull();
    expect(host.querySelectorAll("[data-rubato-live-status] i")).toHaveLength(0);
    act(() => host.querySelector("button")!.click());
    expect(onToggleWorkGroup).toHaveBeenCalledWith(live.groupId, live.id);
    expect(rows([tool, thought], live.groupId).find((row) => row.kind === "work")?.groupedEntries).toContainEqual(thought);
    const done = { ...tool, toolLifecycleStatus: "completed" } as const;
    render(<LiveWorkEntryTimelineRow row={rows([done]).find((row) => row.kind === "work-live")!} />);
    expect(host.textContent).toContain("cat");
    expect(host.querySelector("[data-live-icon]")).not.toBeNull();
    expect(host.querySelectorAll("[data-rubato-live-status] i")).toHaveLength(0);
    const failed = rows([{ ...tool, toolLifecycleStatus: "failed" }]).find((row) => row.kind === "thinking")!;
    render(<ThinkingTimelineRow row={failed} />);
    expect(host.querySelector("[data-rubato-live-failed]")).not.toBeNull();
    pendingApprovals.set("a", {});
    render(<LiveWorkEntryTimelineRow row={{ ...live, entry: { ...tool, projectedItem: { item: { type: "approval_request", requestId: "a" } } as never } }} />);
    expect(host.textContent).toBe("Approval");
    expect(rows([done, { ...done, id: "two" }], undefined, false).map((row) => row.kind)).toContain("turn-fold");
  } finally {
    act(() => root.unmount());
    initializeGT({ defaultLocale: "en", locales: ["en"] });
  }
});
