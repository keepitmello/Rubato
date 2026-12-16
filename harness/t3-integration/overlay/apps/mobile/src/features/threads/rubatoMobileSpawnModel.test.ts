import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

import {
  isRubatoMobileSpawnItem,
  normalizeRubatoMobileSpawnToolName,
  resolveRubatoMobileSpawn,
} from "./rubatoMobileSpawnModel";

function makeToolItem(
  toolName: string,
  overrides: Record<string, unknown> = {},
): OrchestrationV2TurnItem {
  return {
    type: "dynamic_tool",
    id: "item-1",
    threadId: "thread-1",
    toolName,
    status: "completed",
    nativeItemRef: { driver: "antigravity", nativeId: "call-1", strength: "strong" },
    ...overrides,
  } as unknown as OrchestrationV2TurnItem;
}

describe("rubatoMobileSpawnModel", () => {
  it("recognizes native and AGY MCP Agent/task/team_create tool names across rubato servers", () => {
    expect(normalizeRubatoMobileSpawnToolName("Agent")).toBe("Agent");
    expect(normalizeRubatoMobileSpawnToolName("team_create")).toBe("team_create");
    expect(normalizeRubatoMobileSpawnToolName("Run mcp_rubato-tools_Agent")).toBe("Agent");
    expect(normalizeRubatoMobileSpawnToolName("mcp_rubato_session_Agent")).toBe("Agent");
    expect(normalizeRubatoMobileSpawnToolName("Run mcp_rubato_session_team_create")).toBe("team_create");
    expect(normalizeRubatoMobileSpawnToolName("rubato_companion.Agent")).toBe("Agent");
    expect(normalizeRubatoMobileSpawnToolName("mcp_rubato_session_bash")).toBeNull();
    expect(isRubatoMobileSpawnItem(makeToolItem("mcp_rubato_session_Agent"))).toBe(true);
    expect(isRubatoMobileSpawnItem(makeToolItem("bash"))).toBe(false);
  });

  it("matches a live AGY Agent spawn by taskId from tool output and reflects session state", () => {
    const item = makeToolItem("Run mcp_rubato_session_Agent", {
      input: { summary: "2차 시안 뽑기", model: "openai-codex/gpt-6.3-astra" },
      output: JSON.stringify({ agentId: "st_01a27d75", status: "running" }),
    });
    const resolved = resolveRubatoMobileSpawn(
      {
        agents: [
          {
            taskId: "st_01a27d75",
            label: "2차 시안 뽑기",
            model: "openai-codex/gpt-6.3-astra",
            status: "running",
            activity: "Reading RubatoAgentsPanel.tsx",
            startedAt: "2026-12-16T06:05:00.000Z",
          },
        ],
        teams: [],
      },
      item,
    );
    expect(resolved).toMatchObject({
      kind: "agent",
      taskId: "st_01a27d75",
      title: "2차 시안 뽑기",
      model: "openai-codex/gpt-6.3-astra",
      working: true,
      doing: "Reading RubatoAgentsPanel.tsx",
    });
  });

  it("renders a fallback card immediately before session-state catches up", () => {
    const item = makeToolItem("mcp_rubato_session_Agent", {
      status: "inProgress",
      input: { summary: "Check mobile layout", model: "openai-codex/gpt-6.3-astra" },
    });
    const resolved = resolveRubatoMobileSpawn(null, item);
    expect(resolved).toMatchObject({
      kind: "agent",
      taskId: null,
      title: "Check mobile layout",
      model: "openai-codex/gpt-6.3-astra",
      working: true,
      failed: false,
    });
  });

  it("matches AGY team_create by runtimeTeamRunId and summarizes member counts", () => {
    const item = makeToolItem("mcp_rubato_session_team_create", {
      input: {
        inline_spec: {
          name: "ui-crew",
          members: [
            { name: "owner", kind: "owner", model: "openai-codex/gpt-6.3-astra" },
            { name: "verifier", kind: "verifier", model: "agy/gemini-4-neon" },
          ],
        },
      },
      output: JSON.stringify({ team_run_id: "11111111-2222-4333-8444-555555555555", name: "ui-crew" }),
    });
    const resolved = resolveRubatoMobileSpawn(
      {
        teams: [
          {
            teamRunId: "team-1",
            runtimeTeamRunId: "11111111-2222-4333-8444-555555555555",
            name: "ui-crew",
            status: "running",
            members: ["st_a", "st_b"],
          },
        ],
        agents: [
          { taskId: "st_a", teamRunId: "team-1", status: "running" },
          { taskId: "st_b", teamRunId: "team-1", status: "completed" },
        ],
      },
      item,
    );
    expect(resolved).toMatchObject({
      kind: "team",
      teamRunId: "team-1",
      title: "ui-crew",
      working: true,
      memberCount: 2,
      workingMemberCount: 1,
      completedMemberCount: 1,
    });
  });
});
