import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { buildThreadFeed, deriveThreadFeedPresentation } from "@t3tools/client-runtime/work-log/thread-feed";
import { agentTurnItems } from "@t3tools/shared/rubatoAgentTranscript";

import {
  isRubatoMobileSpawnItem,
  normalizeRubatoMobileSpawnToolName,
  resolveNativeMobileTeam,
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
  // The Pi adapter (including Gemini through Pi) emits only the member after the
  // final message. Opening the Agents sheet must not consume that launch row.
  it.each(["showAll", "hideAll", "zen"] as const)("keeps a native team outside the fold (%s)", (toolCallVisibility) => {
    const { visibleTurnItems } = agentTurnItems([
      { kind: "user", text: "Go", at: 1 },
      { kind: "thinking", text: "Plan", at: 2, message: 0 },
      { kind: "assistant", text: "Started", at: 3, message: 0 },
      { kind: "tool", name: "eval", id: "eval", title: "Save", itemType: "dynamic_tool_call",
        input: "{}", output: "ok", at: 4, message: 0 },
      { kind: "tool", name: "team_create", id: "call", title: "Team", itemType: "dynamic_tool_call",
        input: "{}", output: "ok", at: 5, message: 0,
        child: { id: "st_owner", task: "Build", status: "running", model: null, startedAt: 5, endedAt: null } },
    ], { taskId: "lead", threadId: "thread" });
    const feed = buildThreadFeed(visibleTurnItems.map((row) => row.item.type === "subagent" ? {
      ...row, item: { ...row.item, id: "native-owner" as never,
        nativeItemRef: { driver: row.item.driver, nativeId: "rubato:subagent:st_owner", strength: "strong" as const } },
    } : row));
    const rows = deriveThreadFeedPresentation(feed, null, new Set(), new Set(), null, false, undefined,
      { toolCallVisibility, hasSubagents: true, revealedMessageId: null });
    const cards = rows.flatMap((row) => row.type === "activity-group"
      ? row.activities.map((a) => a.projectedItem.item).filter((item) => item.type === "subagent") : []);
    expect(cards).toHaveLength(1);
    expect(resolveNativeMobileTeam({
      teams: [{ teamRunId: "call", name: "Design", members: ["st_owner"] }],
      agents: [{ taskId: "st_owner", status: "running", model: "openai-codex/gpt-6.3-astra" }],
    }, cards[0]!)).toMatchObject({
      kind: "team", title: "Design", workingMemberCount: 1, memberModels: ["openai-codex/gpt-6.3-astra"],
    });
  });

  it.each(["mcp_rubato_session_team_create", "mcp_rubato_companion_team_create"])(
    "keeps %s when successful tool calls are hidden",
    (name) => {
      const { visibleTurnItems } = agentTurnItems([
        { kind: "user", text: "Go", at: 1 },
        { kind: "tool", name, id: "call", title: "Team", itemType: "dynamic_tool_call",
          input: "{}", output: "ok", at: 2, message: 0 },
        { kind: "assistant", text: "Started", at: 3, message: 1 },
      ], { taskId: "lead", threadId: "thread" });
      const rows = deriveThreadFeedPresentation(buildThreadFeed(visibleTurnItems), null, new Set(),
        new Set(), null, false, undefined, { toolCallVisibility: "hideAll", revealedMessageId: null });
      expect(rows.filter((row) => row.type === "activity-group" &&
        isRubatoMobileSpawnItem(row.activities[0]?.projectedItem.item))).toHaveLength(1);
    },
  );

  it("shows one team across groups but leaves unrelated agents and missing rosters to the native row", () => {
    const item = (id: string) => makeToolItem("unused", {
      type: "subagent", nativeItemRef: { nativeId: `rubato:subagent:${id}` },
    });
    const state = { teams: [{ teamRunId: "call", name: "Design", members: ["a", "b"] }] };
    expect(resolveNativeMobileTeam(null, item("a"))).toBeNull();
    expect(resolveNativeMobileTeam(state, item("direct"))).toBeNull();
    expect(resolveNativeMobileTeam(state, item("a"))).toMatchObject({ title: "Design", memberCount: 2 });
    expect(resolveNativeMobileTeam(state, item("b"))).toBe("covered");
  });

  it("keeps one logo per member in team order, from launch through live model changes", () => {
    const models = ["openai-codex/gpt-6.3-astra", "agy/gemini-4-neon", "openai-codex/gpt-6.3-astra"];
    const launch = makeToolItem("mcp_rubato_session_team_create", {
      input: { inline_spec: { members: models.map((model) => ({ model })) } },
    });
    expect(resolveRubatoMobileSpawn(null, launch)).toMatchObject({ memberModels: models });
    const team = { teamRunId: "team", spawnToolCallId: "call-1", members: ["a", "b", "c"] };
    const agents = [
      { taskId: "b", model: models[1]! }, { taskId: "unrelated", model: "other" },
      { taskId: "c", model: models[2]! }, { taskId: "a", model: models[0]! },
    ];
    expect(resolveRubatoMobileSpawn({ teams: [team], agents }, launch)).toMatchObject({ memberModels: models });
    agents[0]!.model = "anthropic/claude";
    expect(resolveRubatoMobileSpawn({ teams: [team], agents }, launch)).toMatchObject({
      memberModels: [models[0], "anthropic/claude", models[2]],
    });
  });

  it("recognizes native and AGY MCP Agent/task/team_create tool names across rubato servers", () => {
    expect(normalizeRubatoMobileSpawnToolName("Agent")).toBe("Agent");
    expect(normalizeRubatoMobileSpawnToolName("team_create")).toBe("team_create");
    expect(normalizeRubatoMobileSpawnToolName("Run mcp_rubato-tools_Agent")).toBe("Agent");
    expect(normalizeRubatoMobileSpawnToolName("mcp_rubato_session_Agent")).toBe("Agent");
    expect(normalizeRubatoMobileSpawnToolName("Run mcp_rubato_session_team_create")).toBe("team_create");
    expect(normalizeRubatoMobileSpawnToolName("rubato_companion.Agent")).toBe("Agent");
    expect(normalizeRubatoMobileSpawnToolName("mcp_rubato_session_bash")).toBeNull();
    expect(isRubatoMobileSpawnItem(makeToolItem("mcp_rubato_session_Agent"))).toBe(true);
    expect(isRubatoMobileSpawnItem(makeToolItem("mcp_rubato_session_Agent", { status: "failed" }))).toBe(false);
    expect(isRubatoMobileSpawnItem(makeToolItem("mcp_rubato_session_Agent", { status: "inProgress" }))).toBe(false);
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

  it("renders a fallback card after completion before session-state catches up, and skips unconfirmed calls", () => {
    const item = makeToolItem("mcp_rubato_session_Agent", {
      status: "completed",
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
    expect(resolveRubatoMobileSpawn(null, makeToolItem("mcp_rubato_session_Agent", { status: "inProgress" }))).toBeNull();
    expect(resolveRubatoMobileSpawn(null, makeToolItem("mcp_rubato_session_Agent", { status: "failed" }))).toBeNull();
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
