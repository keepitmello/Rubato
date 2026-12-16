import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { RubatoSessionState } from "../state/rubatoSessionState";
import {
  agentModelText,
  deriveAgentPanelModel,
  formatSubagentModelLabel,
  memberLaunchAgent,
  mergeRubatoAgents,
  rubatoAgentsFromProjectedSubagents,
  rubatoAgentsFromSessionState,
} from "./rubatoAgentPanelModel";

const AT = "2026-10-16T10:00:00.000Z";
const LATER = "2026-10-16T10:05:00.000Z";

const state: RubatoSessionState = {
  cache: null,
  speedIndex: 176,
  agents: [
    {
      taskId: "st_solo",
      title: "opus-5-5 · high · Review the port",
      label: "Review the port",
      modelLabel: "Opus 5.5 · High",
      status: "running",
      activity: "Reading apply.mjs",
      speedIndex: 140,
      turns: 7,
      startedAt: AT,
      updatedAt: LATER,
    },
    {
      taskId: "st_backend",
      title: "backend",
      memberName: "backend",
      teamRunId: "team-1",
      status: "completed",
      result: "Adapter on V2, commit 90fc869.",
      startedAt: AT,
      updatedAt: LATER,
      completedAt: LATER,
    },
    {
      taskId: "st_ui",
      title: "ui",
      memberName: "ui",
      status: "stopped",
      error: "Stopped by the lead.",
      startedAt: AT,
      updatedAt: LATER,
    },
  ],
  teams: [
    {
      teamRunId: "team-1",
      name: "t3-v2-port",
      members: ["st_backend", "st_ui"],
      board: {
        tasks: [
          { id: "1", subject: "ui: re-anchor", description: "…", status: "in_progress", owner: "ui", blockedBy: [] },
          { id: "2", subject: "server: adapter", description: "…", status: "completed", owner: "backend" },
        ],
      },
    },
  ],
};

describe("Agents panel rows from the server's session state", () => {
  const model = deriveAgentPanelModel({ agents: rubatoAgentsFromSessionState(state) });

  it("puts a taskforce's members and board on its card, the rest as direct agents", () => {
    expect(model.workflows).toHaveLength(1);
    const team = model.workflows[0]!;
    expect(team.workflow.title).toBe("t3-v2-port");
    expect(team.workflow.board?.tasks.map((task) => [task.id, task.status, task.owner])).toEqual([
      ["1", "in_progress", "ui"],
      ["2", "completed", "backend"],
    ]);
    // A member is found by the team's member list even when its own record omits the team.
    expect(team.unphasedMembers.map((member) => member.id)).toEqual(["st_backend", "st_ui"]);
    expect(model.directAgents.map((agent) => agent.id)).toEqual(["st_solo"]);
  });

  it("keeps each agent's own words, model name, Speed, turns and how it ended", () => {
    const solo = model.directAgents[0]!;
    expect([solo.label, solo.modelLabel, solo.usage?.speedIndex, solo.usage?.turns, solo.progress]).toEqual([
      "Review the port",
      "Opus 5.5 · High",
      140,
      7,
      "Reading apply.mjs",
    ]);
    const [backend, ui] = model.workflows[0]!.unphasedMembers;
    expect([backend!.status, backend!.result]).toEqual(["completed", "Adapter on V2, commit 90fc869."]);
    expect([ui!.status, ui!.error]).toEqual(["cancelled", "Stopped by the lead."]);
  });

  it("counts the solo agent as live and the team card as no work of its own", () => {
    expect(model.liveCount).toBe(1);
    expect(model.settledCount).toBe(2);
  });

  it("has no rows when the engine knows no agents", () => {
    expect(deriveAgentPanelModel({ agents: rubatoAgentsFromSessionState({ speedIndex: null, cache: null, agents: [], teams: [] }) }).hasAgents).toBe(false);
  });

  it("folds T3 delegated child subagents into the panel model and dedupes against session rows", () => {
    const started = DateTime.makeUnsafe(AT);
    const projected = rubatoAgentsFromProjectedSubagents([
      {
        id: "del-1" as never,
        kind: "subagent",
        origin: "t3",
        driver: "antigravity",
        providerInstanceId: "agy-rubato-lead" as never,
        title: "Wave 2-A: Writers & Review API",
        role: null,
        model: "gemini-4-neon",
        modelSelection: { instanceId: "agy-rubato-lead", model: "gemini-4-neon", options: [{ id: "thought_level", value: "medium" }] },
        status: "running",
        activationCount: 1,
        progress: "Running tests",
        result: null,
        error: null,
        childThreadId: "child-thread-1" as never,
        parentAgentId: null,
        agentIndex: null,
        phaseIndex: null,
        phaseTitle: null,
        workflowName: null,
        phases: [],
        startedAt: started,
        completedAt: null,
        updatedAt: started,
      } as never,
      {
        id: "st_solo" as never,
        kind: "subagent",
        origin: "t3",
        driver: "claudeAgent",
        providerInstanceId: "rubato" as never,
        title: "Duplicate should lose to session row",
        role: null,
        model: "claude-opus-4-20250514",
        effort: null,
        status: "running",
        activationCount: 1,
        progress: null,
        result: null,
        error: null,
        childThreadId: "child-dup" as never,
        parentAgentId: null,
        agentIndex: null,
        phaseIndex: null,
        phaseTitle: null,
        workflowName: null,
        phases: [],
        startedAt: started,
        completedAt: null,
        updatedAt: started,
      } as never,
    ]);
    const merged = mergeRubatoAgents(rubatoAgentsFromSessionState(state), projected);
    const combined = deriveAgentPanelModel({ agents: merged });
    const delegated = combined.directAgents.find((agent) => agent.id === "del-1");
    expect(delegated).toMatchObject({
      title: "Wave 2-A: Writers & Review API",
      label: "Wave 2-A: Writers & Review API",
      modelLabel: "gemini-4-neon · medium",
      effort: "medium",
      status: "running",
      childThreadId: "child-thread-1",
    });
    // The richer session row wins on duplicate id.
    expect(combined.directAgents.find((agent) => agent.id === "st_solo")?.label).toBe("Review the port");
    expect(combined.liveCount).toBe(2);
  });
});

it("keeps the board's effort on a member launch, not just on its label", () => {
  expect(memberLaunchAgent({
    id: "st_nested", task: "Check UI", model: "agy/gemini-4-carbon", effort: "low",
  })).toMatchObject({ effort: "low", modelLabel: "gemini-4-carbon · low" });
});

describe("activeBadgeCount and Rubato projected deduplication", () => {
  it("counts idle members of an active team in activeBadgeCount until the team settles", () => {
    const restingTeam: RubatoSessionState = {
      speedIndex: null,
      cache: null,
      teams: [{ teamRunId: "team-1", name: "release", status: "idle", members: ["st_a", "st_b"], board: { tasks: [] } }],
      agents: [
        { taskId: "st_a", title: "owner", memberName: "owner", role: "owner", status: "idle", teamRunId: "team-1", startedAt: "2026-10-18T00:00:00Z", updatedAt: "2026-10-18T00:01:00Z" },
        { taskId: "st_b", title: "verifier", memberName: "verifier", role: "verifier", status: "idle", teamRunId: "team-1", startedAt: "2026-10-18T00:00:00Z", updatedAt: "2026-10-18T00:01:00Z" },
      ],
    };
    const liveModel = deriveAgentPanelModel({ agents: rubatoAgentsFromSessionState(restingTeam) });
    expect(liveModel.liveCount).toBe(0);
    expect(liveModel.activeBadgeCount).toBe(2);

    const endedTeam: RubatoSessionState = {
      ...restingTeam,
      teams: [{ teamRunId: "team-1", name: "release", status: "completed", members: ["st_a", "st_b"], board: { tasks: [] } }],
      agents: restingTeam.agents.map((a) => ({ ...a, status: "completed" as const })),
    };
    const endedModel = deriveAgentPanelModel({ agents: rubatoAgentsFromSessionState(endedTeam) });
    expect(endedModel.activeBadgeCount).toBe(0);
  });

  it("deduplicates Rubato projected node ids against bare taskIds and drops evicted failed ghosts", () => {
    const state: RubatoSessionState = {
      speedIndex: null,
      cache: null,
      teams: [{ teamRunId: "team-1", name: "updater", status: "running", members: ["st_owner"], board: { tasks: [] } }],
      agents: [
        { taskId: "st_owner", title: "owner", memberName: "owner", role: "owner", status: "idle", teamRunId: "team-1", startedAt: "2026-10-18T00:00:00Z", updatedAt: "2026-10-18T00:01:00Z" },
      ],
    };
    const projected = rubatoAgentsFromProjectedSubagents([
      {
        id: "node:provider:rubato-pi:native-item:rubato%3Asubagent%3Ast_owner" as never,
        threadId: "t1" as never,
        runId: null,
        parentNodeId: "root" as never,
        origin: "provider_native",
        createdBy: "agent",
        driver: "rubato-pi" as never,
        providerInstanceId: "rubato" as never,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Work",
        title: "owner",
        model: "anthropic/claude-opus-5-5-sub",
        status: "idle",
        result: null,
        startedAt: DateTime.makeUnsafe("2026-10-18T00:00:00Z"),
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-10-18T00:01:00Z"),
        promptOmitted: false,
        resultOmitted: false,
      } as never,
      {
        id: "node:provider:rubato-pi:native-item:rubato%3Asubagent%3Ast_failed_old" as never,
        threadId: "t1" as never,
        runId: null,
        parentNodeId: "root" as never,
        origin: "provider_native",
        createdBy: "agent",
        driver: "rubato-pi" as never,
        providerInstanceId: "rubato" as never,
        providerThreadId: null,
        childThreadId: null,
        nativeTaskRef: null,
        prompt: "Old attempt",
        title: "owner",
        model: "anthropic/claude-opus-5-5",
        status: "failed",
        result: "auth blocked",
        startedAt: DateTime.makeUnsafe("2026-10-18T00:00:00Z"),
        completedAt: DateTime.makeUnsafe("2026-10-18T00:00:05Z"),
        updatedAt: DateTime.makeUnsafe("2026-10-18T00:00:05Z"),
        promptOmitted: false,
        resultOmitted: false,
      } as never,
    ]);
    const merged = mergeRubatoAgents(rubatoAgentsFromSessionState(state), projected);
    expect(merged.map((a) => a.id)).toEqual(["team-1", "st_owner"]);
  });
});

describe("agentModelText", () => {
  it("names the company a Rubato model runs through before the model", () => {
    expect(agentModelText({ model: "anthropic/claude-opus-5-5-sub", modelLabel: "Opus 5.5 [sub] · High", effort: "high" })).toBe(
      "Anthropic · Opus 5.5 [sub] · High",
    );
    expect(agentModelText({ model: "openai-codex/gpt-6-astra", modelLabel: null, effort: null })).toBe("OpenAI · gpt-6-astra");
  });

  it("keeps a model with no known route as it is", () => {
    expect(agentModelText({ model: "gemini-4-neon", modelLabel: null, effort: "medium" })).toBe("gemini-4-neon · medium");
    expect(agentModelText({ model: null, modelLabel: null, effort: null })).toBeNull();
  });

  it("drops the route from a raw slug so the company is not said twice", () => {
    expect(formatSubagentModelLabel("anthropic/claude-opus-5-5-sub", "high")).toBe("opus-5-5-sub · high");
  });
});
