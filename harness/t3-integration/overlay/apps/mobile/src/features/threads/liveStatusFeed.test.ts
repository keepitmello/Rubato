import { expect, it } from "vite-plus/test";
import { buildThreadFeed, deriveThreadFeedPresentation, LIVE_ACTIVITY_ROW_ID } from "@t3tools/client-runtime/work-log/thread-feed";
import { RunId, ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { liveStatusFeed } from "./liveStatusFeed";

const threadId = ThreadId.make("thread");
const runId = RunId.make("run");
const start = "2026-12-25T12:00:00Z";
const at = DateTime.makeUnsafe(start);
const base = (ordinal: number) => ({
  id: TurnItemId.make(`item-${ordinal}`), ordinal, threadId, runId, nodeId: null, providerThreadId: null,
  providerTurnId: null, nativeItemRef: null, parentItemId: null, status: "running" as const,
  title: null, startedAt: at, completedAt: null, updatedAt: at,
});
const thought = { ...base(1), type: "reasoning", streaming: true, text: "English reasoning" } as const;
const tool = { ...base(2), type: "command_execution", input: "vp check", output: "" } as const;
const rows = (items: OrchestrationV2TurnItem[], expanded = new Set<string>(), zen = false, done = false) =>
  deriveThreadFeedPresentation(buildThreadFeed(items.map((item, position) => ({
    position, visibility: "local", sourceThreadId: threadId, sourceItemId: item.id, item,
  }))), { runId, status: done ? "completed" : "running", startedAt: start, completedAt: done ? start : null }, new Set(), expanded, done ? null : start,
  false, undefined, { toolCallVisibility: zen ? "zen" : "showAll", revealedMessageId: null });

it("replaces a thought and elapsed fold with one status; the group retains raw reasoning", () => {
  const original = rows([thought]);
  const feed = liveStatusFeed(original, "생각하는 중…", false);
  expect(feed).toHaveLength(1);
  const header = feed[0];
  if (header?.type !== "work-toggle") throw new Error("no work toggle");
  expect(header.summary).toBe("생각하는 중…");
  expect(header.thought).toBeUndefined();
  expect(liveStatusFeed(original, "Thinking…", true).some((row) => row.type === "run-fold")).toBe(true);
  const open = liveStatusFeed(rows([thought], new Set([header.groupId])), "Thinking…", false);
  expect(open.find((row) => row.type === "activity-group")).toMatchObject({
    activities: [{ workEntry: { detail: thought.text } }],
  });
  const zen = liveStatusFeed(rows([thought], new Set(), true), "Thinking…", false);
  expect(zen.at(-1)).toMatchObject({ label: "Thinking…", zenPreview: thought.text });
});

it("keeps the running command, failures and settled summaries without stacking a thought", () => {
  const running = liveStatusFeed(rows([thought, tool]), "Thinking…", false);
  expect(running).toHaveLength(1);
  expect(running[0]).toMatchObject({ type: "work-toggle", summary: "Running vp", shimmer: true });
  expect(running[0]).not.toHaveProperty("thought");
  expect(running[0]).not.toHaveProperty("liveThinking");
  const toolFirst = liveStatusFeed(rows([tool, thought]), "Thinking…", false);
  expect(toolFirst[0]).toMatchObject({ type: "work-toggle", summary: "Running vp", shimmer: true });
  expect(toolFirst[0]).not.toHaveProperty("liveThinking");
  const failed = rows([{ ...thought, status: "completed", streaming: false, completedAt: at },
    { ...tool, status: "failed", exitCode: 1, completedAt: at }]);
  expect(liveStatusFeed(failed, "Thinking…", false).some((row) => row.type === "work-toggle" && row.hasFailure)).toBe(true);
  const settled = rows([{ ...thought, status: "completed", streaming: false, completedAt: at },
    { ...tool, status: "completed", exitCode: 0, completedAt: at }], new Set(), false, true);
  expect(settled.some((row) => row.type === "run-fold" || row.type === "work-toggle")).toBe(true);
  expect(settled.some((row) => row.id === LIVE_ACTIVITY_ROW_ID)).toBe(false);
  expect(liveStatusFeed(settled, "Thinking…", false)).toBe(settled);
});

it("thinks before any tool and keeps the latest finished tool while the turn is still running", () => {
  const waiting = liveStatusFeed(rows([]), "Thinking…", false);
  expect(waiting.at(-1)).toMatchObject({ type: "thinking", label: "Thinking…" });
  const doneTool = { ...tool, status: "completed" as const, exitCode: 0, completedAt: at };
  const finished = liveStatusFeed(rows([doneTool]), "Thinking…", false);
  expect(finished).toHaveLength(1);
  expect(finished[0]).toMatchObject({ type: "activity-group", activities: [{ groupStandIn: { label: "Running vp" } }] });
  const doneInGroup = liveStatusFeed(rows([{ ...thought, status: "completed", streaming: false, completedAt: at }, doneTool]), "Thinking…", false);
  expect(doneInGroup).toHaveLength(1);
  expect(doneInGroup[0]).toMatchObject({ type: "work-toggle", summary: "Running vp", shimmer: true });
  expect(doneInGroup[0]).not.toHaveProperty("liveThinking");
});
