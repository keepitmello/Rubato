import { describe, expect, it } from "vite-plus/test";
import { buildThreadFeed, deriveThreadFeedPresentation } from "@t3tools/client-runtime/work-log/thread-feed";
import { agentTurnItems } from "@t3tools/shared/rubatoAgentTranscript";

import { rubatoSubagentTaskId } from "@t3tools/shared/rubatoSubagentTask";

describe("rubatoSubagentTaskId", () => {
  it("reads the task id the provider-pi adapter puts on a Rubato agent's card", () => {
    expect(rubatoSubagentTaskId({ nativeId: "rubato:subagent:st_01a2591f" })).toBe("st_01a2591f");
  });
  it("leaves other providers' subagents and malformed ids to T3", () => {
    expect(rubatoSubagentTaskId({ nativeId: "toolu_01abc" })).toBeNull();
    expect(rubatoSubagentTaskId({ nativeId: "rubato:subagent:st_1:item:3" })).toBeNull();
    expect(rubatoSubagentTaskId({ nativeId: "rubato:subagent:../x" })).toBeNull();
    expect(rubatoSubagentTaskId(null)).toBeNull();
  });
});

it("keeps a member's completed launch visible and addressable in the phone feed", () => {
  const child = { id: "st_links", task: "Trace links", model: null, status: "completed", startedAt: 3, endedAt: 4 } as const;
  const { visibleTurnItems, launches } = agentTurnItems([
    { kind: "user", text: "Check both platforms", at: 1 },
    { kind: "thinking", text: "Compare paths", at: 2, message: 0 },
    { kind: "tool", name: "Agent", id: "call", title: "Agent", itemType: "dynamic_tool_call",
      input: "{}", output: "started", child, at: 3, message: 0 },
    { kind: "assistant", text: "Done", at: 5, message: 1 },
  ], { taskId: "st_owner", threadId: "lead" });
  const rows = deriveThreadFeedPresentation(buildThreadFeed(visibleTurnItems), null, new Set());
  const cards = rows.flatMap((row) => row.type === "activity-group" ? row.activities.flatMap(({ projectedItem: { item } }) =>
    item.type === "subagent" ? [launches.get(item.subagentId)] : []) : []);
  expect(cards).toEqual([child]);
});
