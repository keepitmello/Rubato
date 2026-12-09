import { describe, expect, it } from "vite-plus/test";

import {
  deriveRubatoMobileThreadAgents,
  resolveRubatoAgentsPillSegment,
  type RubatoMobileSessionState,
} from "./rubatoThreadAgentsModel";

describe("deriveRubatoMobileThreadAgents", () => {
  it("keeps every live member of an active team (including idle ones) and drops failed/stopped ghosts", () => {
    const state: RubatoMobileSessionState = {
      teams: [
        {
          teamRunId: "team-1",
          name: "rubato-updater",
          status: "running",
          members: ["st_failed", "st_verifier", "st_owner"],
        },
      ],
      agents: [
        { taskId: "st_failed", memberName: "updater-owner", role: "owner", status: "failed", teamRunId: "team-1" },
        { taskId: "st_verifier", memberName: "updater-verifier", role: "verifier", model: "agy/gemini-4-neon", status: "running", activity: "Running tests", teamRunId: "team-1" },
        { taskId: "st_owner", memberName: "updater-owner", role: "owner", model: "anthropic/claude-opus-5-5-sub", status: "idle", activity: "Waiting for verifier", teamRunId: "team-1" },
      ],
    };
    const derived = deriveRubatoMobileThreadAgents(state);
    expect(derived.hasAny).toBe(true);
    expect(derived.workingCount).toBe(1);
    expect(derived.totalCount).toBe(2);
    expect(derived.teams[0]?.members.map((m) => [m.taskId, m.role, m.working])).toEqual([
      ["st_owner", "owner", false],
      ["st_verifier", "verifier", true],
    ]);
  });

  it("keeps a live team reachable even when all members are idle", () => {
    const state: RubatoMobileSessionState = {
      teams: [{ teamRunId: "team-1", name: "release", status: "idle", members: ["st_a", "st_b"] }],
      agents: [
        { taskId: "st_a", memberName: "owner", role: "owner", status: "idle", teamRunId: "team-1" },
        { taskId: "st_b", memberName: "verifier", role: "verifier", status: "idle", teamRunId: "team-1" },
      ],
    };
    expect(resolveRubatoAgentsPillSegment(state, null, true)).toEqual({
      label: "팀 2",
      accessibilityLabel: "팀원 2명 대기 중",
    });
    expect(resolveRubatoAgentsPillSegment(state, null, false)).toEqual({
      label: "Team 2",
      accessibilityLabel: "2 team members waiting",
    });
  });

  it("hides the pill once teams or standalone agents have ended or failed so errors do not linger", () => {
    const staleFallback = { label: "1 done", accessibilityLabel: "1 agent done" };
    const endedTeam: RubatoMobileSessionState = {
      teams: [{ teamRunId: "team-1", name: "done-team", status: "completed", members: ["st_a"] }],
      agents: [{ taskId: "st_a", memberName: "owner", status: "completed", teamRunId: "team-1" }],
    };
    expect(resolveRubatoAgentsPillSegment(endedTeam, staleFallback, true)).toBeNull();

    const failedTeam: RubatoMobileSessionState = {
      teams: [{ teamRunId: "team-2", name: "broken", status: "failed", members: ["st_bad"] }],
      agents: [{ taskId: "st_bad", memberName: "owner", status: "failed", teamRunId: "team-2" }],
    };
    expect(resolveRubatoAgentsPillSegment(failedTeam, staleFallback, true)).toBeNull();

    const failedSolo: RubatoMobileSessionState = {
      teams: [],
      agents: [{ taskId: "st_solo", label: "Check", status: "failed" }],
    };
    expect(resolveRubatoAgentsPillSegment(failedSolo, staleFallback, true)).toBeNull();
  });

  it("preserves the T3 fallback pill for non-Rubato threads with no Rubato session history", () => {
    const fallback = { label: "1/1", accessibilityLabel: "1 of 1 agents working" };
    expect(resolveRubatoAgentsPillSegment(null, fallback, false)).toEqual(fallback);
    expect(resolveRubatoAgentsPillSegment({ speedIndex: null, teams: [], agents: [] }, fallback, false)).toEqual(fallback);
  });
});
