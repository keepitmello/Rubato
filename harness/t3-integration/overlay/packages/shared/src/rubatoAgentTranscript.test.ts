import { describe, expect, it } from "vite-plus/test";

import { agentTurnItems, agentTurnOpen, type AgentTranscriptItem } from "./rubatoAgentTranscript.ts";

const brief: AgentTranscriptItem = { kind: "user", text: "Build the installer", at: 1 };
const call = (output?: string): AgentTranscriptItem => ({
  kind: "tool", id: "c1", name: "bash", itemType: "command_execution", title: "bash",
  input: JSON.stringify({ command: "make" }), ...(output === undefined ? {} : { output }), message: 0, at: 2,
});
const answer: AgentTranscriptItem = { kind: "assistant", text: "Done.", message: 1, at: 3 };

describe("agentTurnOpen", () => {
  it("is open from the brief until the agent answers", () => {
    expect(agentTurnOpen([])).toBe(true);
    expect(agentTurnOpen([brief])).toBe(true);
    expect(agentTurnOpen([brief, call()])).toBe(true);
    expect(agentTurnOpen([brief, call("ok")])).toBe(true);
    expect(agentTurnOpen([brief, call("ok"), answer])).toBe(false);
    expect(agentTurnOpen([brief, call("ok"), { ...answer, writing: true }])).toBe(true);
    expect(agentTurnOpen([brief, { kind: "error", text: "quota", message: 1 }])).toBe(false);
  });
});

describe("agentTurnItems", () => {
  it("draws one run per brief, a command for bash, and names the thread it is given", () => {
    const { visibleTurnItems, runs } = agentTurnItems([brief, call("ok"), answer], { taskId: "st_1", threadId: "lead-1" });
    expect(runs).toHaveLength(1);
    expect(visibleTurnItems.map((row) => row.item.type)).toEqual(["user_message", "command_execution", "assistant_message"]);
    expect(visibleTurnItems.every((row) => row.sourceThreadId === "lead-1" && row.item.runId === runs[0]!.id)).toBe(true);
    expect(agentTurnItems([brief], { taskId: "st_1" }).threadId).toBe("agent:st_1");
  });
});
