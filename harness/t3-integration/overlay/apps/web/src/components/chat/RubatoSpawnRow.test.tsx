import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import type { RubatoSessionState } from "../../state/rubatoSessionState";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import type { TimelineEntry } from "../../session-logic";

// The panel module pulls in the thread's timeline, which a node test cannot load.
vi.mock("./MessagesTimeline", () => ({ MessagesTimeline: () => null }));

vi.mock("../../state/rubatoSessionState", async (load) => ({
  ...await load<typeof import("../../state/rubatoSessionState")>(),
  usePublishedRubatoSessionState: () => state,
}));

import { RubatoNativeTeamSlot, RubatoSpawnRow, isRubatoSpawnItem, rubatoSpawnFor, spawnCallId } from "./RubatoSpawnRow";

const AT = "2026-10-16T10:00:00.000Z";
const state: RubatoSessionState = {
  cache: null,
  speedIndex: null,
  agents: [
    {
      taskId: "st_a",
      spawnToolCallId: "call-agent",
      title: "opus-5-5 · high · Review…",
      label: "Review the port",
      modelLabel: "Opus 5.5 · High",
      role: "verifier",
      status: "running",
      activity: "Reading apply.mjs",
      speedIndex: 140,
      turns: 3,
      startedAt: AT,
      updatedAt: AT,
    },
    { taskId: "st_m", title: "ui", memberName: "ui", status: "idle", startedAt: AT, updatedAt: AT },
  ],
  teams: [{ teamRunId: "team-1", spawnToolCallId: "call-team", name: "t3-v2-port", members: ["st_m"], board: null }],
};

const tool = (toolName: string, nativeId: string, status = "completed") =>
  ({ type: "dynamic_tool", toolName, status, nativeItemRef: { driver: "rubato-pi", nativeId, strength: "strong" } }) as never;

describe("Rubato spawn rows in the conversation", () => {
  it.each(["showAll", "hideAll", "zen"] as const)("keeps the native team after the lead settles (%s)", (toolCallVisibility) => {
    const member = {
      id: "native-member", runId: "run", type: "subagent", origin: "provider_native",
      status: "completed", subagentId: "node:member",
      nativeItemRef: { driver: "rubato-pi", nativeId: "rubato:subagent:st_m", strength: "strong" },
    };
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        { kind: "work", id: "work", createdAt: AT, entry: { id: "work", runId: "run", createdAt: AT,
          tone: "tool", label: "Save", itemType: "dynamic_tool", toolLifecycleStatus: "completed" } },
        { kind: "event", id: member.id, createdAt: AT, projectedItem: { item: member } },
        { kind: "message", id: "answer", createdAt: AT,
          message: { id: "answer", runId: "run", role: "assistant", text: "Started", createdAt: AT } },
      ] as unknown as TimelineEntry[],
      isWorking: false, toolCallVisibility, supportsConversationRollback: false, turnDiffSummaries: [],
    });
    const cards = rows.flatMap((row) => row.kind === "event" ? [row.projectedItem.item] : []);
    expect(cards).toHaveLength(1);
    const html = renderToStaticMarkup(
      <RubatoNativeTeamSlot item={cards[0]!} threadKey="thread" threadRef={null}>
        <span>Fallback</span>
      </RubatoNativeTeamSlot>,
    );
    expect(html).toContain(">t3-v2-port<");
    expect(html).not.toContain("Fallback");
  });

  it("recognizes the spawn tools by name and keys them by the Pi call id", () => {
    expect(spawnCallId(tool("Agent", "call-agent"))).toBe("call-agent");
    expect(spawnCallId(tool("team_create", "call-team"))).toBe("call-team");
    expect(spawnCallId(tool("read", "call-read"))).toBeNull();
  });

  it("draws an Agent call as a subagent card with avatar, summary, meta, and open affordance", () => {
    const spawn = rubatoSpawnFor(state, "call-agent")!;
    const html = renderToStaticMarkup(
      <RubatoSpawnRow
        spawn={spawn}
        threadRef={{ environmentId: "env-1" as never, threadId: "t-1" as never }}
      />,
    );
    const text = html.replace(/<[^>]*>/g, "");
    expect(html).toContain("Review the port");
    expect(html).toContain("Reading apply.mjs");
    expect(text).toContain("Opus 5.5 · High");
    expect(text).toContain("Speed 140");
    expect(text).toMatch(/3/);
    expect(html).toContain('data-rubato-model-mark');
    expect(html).toContain('role="button"');
    expect(html).toContain("bg-info");
  });

  it("draws team_create as its taskforce with member counts", () => {
    const html = renderToStaticMarkup(<RubatoSpawnRow spawn={rubatoSpawnFor(state, "call-team")!} />);
    expect(html).toContain(">t3-v2-port<");
    expect(html).toContain('data-rubato-spawn-row="team"');
    expect(html).toMatch(/1 \w+/);
  });

  it("leaves a call the roster does not know to the plain tool row", () => {
    expect(rubatoSpawnFor(state, "call-unknown")).toBeNull();
  });

  it("recognizes AGY MCP spawn tools, matches by teamRunId/name, and shows member model/effort/role", () => {
    const agyItem = {
      type: "dynamic_tool",
      toolName: "Run mcp_rubato-tools_team_create",
      status: "completed",
      nativeItemRef: { driver: "antigravity", nativeId: "acp-call-99", strength: "strong" },
      input: {
        inline_spec: {
          name: "t3-v2-port",
          members: [
            { name: "ui", kind: "owner", model: "agy/gemini-4-neon", effort: "high" },
          ],
        },
      },
      output: JSON.stringify({ teamRunId: "team-1", name: "t3-v2-port" }),
    } as never;
    expect(isRubatoSpawnItem(agyItem)).toBe(true);
    expect(spawnCallId(agyItem)).toBe("acp-call-99");
    const spawn = rubatoSpawnFor(state, "acp-call-99", agyItem);
    expect(spawn?.kind).toBe("team");

    const fallbackItem = {
      type: "dynamic_tool",
      toolName: "mcp_rubato-tools_team_create",
      status: "completed",
      nativeItemRef: { driver: "antigravity", nativeId: "acp-call-100", strength: "strong" },
      input: {
        inline_spec: {
          name: "windows-e2e-hardening",
          members: [
            { name: "windows-e2e-owner", kind: "owner", model: "agy/gemini-4-neon", effort: "high" },
            { name: "windows-e2e-verifier", kind: "verifier", model: "anthropic/claude-opus-5-5", effort: "high" },
          ],
        },
      },
    } as never;
    const emptyState: RubatoSessionState = { cache: null, speedIndex: null, agents: [], teams: [] };
    const fallback = rubatoSpawnFor(emptyState, "acp-call-100", fallbackItem)!;
    const html = renderToStaticMarkup(<RubatoSpawnRow spawn={fallback} />);
    expect(html).toContain(">windows-e2e-hardening<");
    expect(html).toContain("windows-e2e-owner");
    expect(html).toContain("windows-e2e-verifier");
    expect(html).toContain("Lead");
    expect(html).toContain("Reviewer");
  });

  it("matches AGY teams by runtimeTeamRunId UUID and skips cards for failed or in-progress spawn calls", () => {
    const stateWithUuid: RubatoSessionState = {
      ...state,
      teams: [
        {
          ...state.teams[0]!,
          teamRunId: "agy-call-old",
          runtimeTeamRunId: "uuid-real-team-1",
          name: "old-team",
        },
      ],
    };
    const uuidMatchItem = {
      type: "dynamic_tool",
      toolName: "mcp_rubato-tools_team_create",
      status: "completed",
      nativeItemRef: { driver: "antigravity", nativeId: "acp-call-uuid", strength: "strong" },
      input: { inline_spec: { name: "old-team" } },
      output: JSON.stringify({ team_run_id: "uuid-real-team-1", name: "old-team" }),
    } as never;
    const matched = rubatoSpawnFor(stateWithUuid, "acp-call-uuid", uuidMatchItem);
    expect(matched?.kind).toBe("team");
    if (matched?.kind === "team") {
      expect(matched.team.id).toBe("agy-call-old");
      expect(matched.team.label).toBe("old-team");
    }

    const failedNewTeam = {
      type: "dynamic_tool",
      toolName: "mcp_rubato-tools_team_create",
      status: "failed",
      nativeItemRef: { driver: "antigravity", nativeId: "acp-call-failed", strength: "strong" },
      input: { inline_spec: { name: "new-team", members: [{ name: "m1", kind: "owner", model: "agy/gemini-4-neon" }] } },
    } as never;
    expect(isRubatoSpawnItem(failedNewTeam)).toBe(false);
    expect(rubatoSpawnFor(stateWithUuid, "acp-call-failed", failedNewTeam)).toBeNull();
    const inFlightTeam = {
      type: "dynamic_tool",
      toolName: "mcp_rubato-tools_team_create",
      status: "running",
      nativeItemRef: { driver: "antigravity", nativeId: "acp-call-inflight", strength: "strong" },
    } as never;
    expect(isRubatoSpawnItem(inFlightTeam)).toBe(false);
    expect(rubatoSpawnFor(stateWithUuid, "acp-call-inflight", inFlightTeam)).toBeNull();
  });

  it("recognizes rubato_session and rubato_companion MCP spawn tool names", () => {
    expect(isRubatoSpawnItem(tool("mcp_rubato_session_Agent", "c1"))).toBe(true);
    expect(isRubatoSpawnItem(tool("Run mcp_rubato_session_team_create", "c2"))).toBe(true);
    expect(isRubatoSpawnItem(tool("rubato_companion.Agent", "c3"))).toBe(true);
    expect(isRubatoSpawnItem(tool("mcp_rubato_session_Agent", "c5", "failed"))).toBe(false);
    expect(isRubatoSpawnItem(tool("mcp_rubato_session_Agent", "c6", "running"))).toBe(false);
    expect(isRubatoSpawnItem(tool("mcp_rubato_session_bash", "c4"))).toBe(false);
  });
});
