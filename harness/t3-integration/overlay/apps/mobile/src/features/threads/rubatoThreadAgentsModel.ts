/**
 * Pure model for Rubato's mobile thread Agents pill and sheet (rubatoThreadAgents.ts).
 *
 * Reads GET /rubato/session-state?threadId=... so native Rubato, AGY ACP, normal threads and
 * companions all see the same live team roster regardless of T3 turn boundaries. A live team stays
 * reachable until it is shut down or ends, even while every member is idle or the lead has run
 * later turns; failed, stopped, or replaced attempts never linger.
 */

export interface RubatoMobileSessionAgent {
  readonly taskId: string;
  readonly spawnToolCallId?: string | null;
  readonly title?: string | null;
  readonly label?: string | null;
  readonly memberName?: string | null;
  readonly role?: string | null;
  readonly model?: string | null;
  readonly modelLabel?: string | null;
  readonly effort?: string | null;
  readonly status?: string | null;
  readonly activity?: string | null;
  readonly lastToolName?: string | null;
  readonly resultSummary?: string | null;
  readonly error?: string | null;
  readonly parentAgentId?: string | null;
  readonly teamRunId?: string | null;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly updatedAt?: string | null;
}

export interface RubatoMobileSessionTeam {
  readonly teamRunId: string;
  readonly runtimeTeamRunId?: string | null;
  readonly spawnToolCallId?: string | null;
  readonly name?: string | null;
  readonly status?: string | null;
  readonly members?: readonly string[];
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly updatedAt?: string | null;
}

export interface RubatoMobileSessionState {
  readonly speedIndex?: number | null;
  readonly agents?: readonly RubatoMobileSessionAgent[];
  readonly teams?: readonly RubatoMobileSessionTeam[];
}

export interface RubatoMobileLiveAgent {
  readonly taskId: string;
  readonly name: string;
  readonly role: "owner" | "verifier" | null;
  readonly model: string | null;
  readonly modelLabel: string | null;
  readonly working: boolean;
  readonly doing: string | null;
}

export interface RubatoMobileLiveTeam {
  readonly teamRunId: string;
  readonly name: string;
  readonly members: readonly RubatoMobileLiveAgent[];
}

export interface RubatoMobileThreadAgents {
  readonly teams: readonly RubatoMobileLiveTeam[];
  readonly directAgents: readonly RubatoMobileLiveAgent[];
  readonly workingCount: number;
  readonly totalCount: number;
  readonly hasAny: boolean;
  /** True when Rubato session state owns this thread's agent history (even if all ended/failed). */
  readonly hasRubatoHistory: boolean;
}

export interface MobileAgentsPillSegment {
  readonly label: string;
  readonly accessibilityLabel: string;
}

const ENDED_TEAM_STATUS = new Set(["completed", "failed", "stopped", "cancelled", "interrupted", "ended", "lost"]);
const LIVE_MEMBER_STATUS = new Set(["running", "waiting", "pending", "idle"]);
const WORKING_STATUS = new Set(["running", "waiting", "pending"]);

function nonempty(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function doingOf(agent: RubatoMobileSessionAgent): string | null {
  const activity = nonempty(agent.activity);
  if (activity) return activity;
  const tool = nonempty(agent.lastToolName);
  return tool ? `▸ ${tool}` : null;
}

function toLiveAgent(agent: RubatoMobileSessionAgent, inTeam: boolean): RubatoMobileLiveAgent {
  const status = agent.status ?? "running";
  const role = agent.role === "verifier" ? "verifier" : agent.role === "owner" ? "owner" : null;
  return {
    taskId: agent.taskId,
    name: (inTeam ? nonempty(agent.memberName) : null) ?? nonempty(agent.label) ?? nonempty(agent.title) ?? agent.taskId,
    role,
    model: nonempty(agent.model),
    modelLabel: nonempty(agent.modelLabel),
    working: WORKING_STATUS.has(status),
    doing: doingOf(agent),
  };
}

export function deriveRubatoMobileThreadAgents(state: RubatoMobileSessionState | null): RubatoMobileThreadAgents {
  if (!state) {
    return { teams: [], directAgents: [], workingCount: 0, totalCount: 0, hasAny: false, hasRubatoHistory: false };
  }
  const rawAgents = Array.isArray(state.agents) ? state.agents : [];
  const rawTeams = Array.isArray(state.teams) ? state.teams : [];
  const hasRubatoHistory = rawTeams.length > 0 || rawAgents.length > 0;
  const byId = new Map<string, RubatoMobileSessionAgent>();
  for (const agent of rawAgents) {
    if (agent && typeof agent.taskId === "string") byId.set(agent.taskId, agent);
  }

  const allTeamIds = new Set(rawTeams.map((team) => team.teamRunId));
  const teams: RubatoMobileLiveTeam[] = [];
  const claimedIds = new Set<string>();

  for (const team of rawTeams) {
    if (!team || typeof team.teamRunId !== "string") continue;
    if (team.status != null && ENDED_TEAM_STATUS.has(team.status)) continue;
    const memberIds =
      Array.isArray(team.members) && team.members.length > 0
        ? team.members
        : rawAgents
            .filter((agent) => (agent.teamRunId ?? agent.parentAgentId) === team.teamRunId)
            .map((agent) => agent.taskId);

    const liveMembers: RubatoMobileLiveAgent[] = [];
    for (const id of memberIds) {
      const agent = byId.get(id);
      if (!agent) continue;
      if (!LIVE_MEMBER_STATUS.has(agent.status ?? "")) continue;
      claimedIds.add(agent.taskId);
      liveMembers.push(toLiveAgent(agent, true));
    }
    if (liveMembers.length === 0) continue;
    // Owners first, then verifiers, keeping original order within each role.
    const ordered = [
      ...liveMembers.filter((member) => member.role !== "verifier"),
      ...liveMembers.filter((member) => member.role === "verifier"),
    ];
    teams.push({
      teamRunId: team.teamRunId,
      name: nonempty(team.name) ?? "Team",
      members: ordered,
    });
  }

  const directAgents: RubatoMobileLiveAgent[] = [];
  for (const agent of rawAgents) {
    if (!agent || typeof agent.taskId !== "string") continue;
    if (claimedIds.has(agent.taskId)) continue;
    const parentTeam = agent.teamRunId ?? agent.parentAgentId ?? null;
    if (parentTeam && allTeamIds.has(parentTeam)) continue;
    if (!WORKING_STATUS.has(agent.status ?? "")) continue;
    directAgents.push(toLiveAgent(agent, false));
  }

  const all = [...teams.flatMap((team) => team.members), ...directAgents];
  const workingCount = all.filter((agent) => agent.working).length;
  const totalCount = all.length;

  return {
    teams,
    directAgents,
    workingCount,
    totalCount,
    hasAny: totalCount > 0,
    hasRubatoHistory,
  };
}

/**
 * Resolves the floating Agents pill above the mobile composer.
 * - Live Rubato team or working subagent: always shown (even when idle or after later turns).
 * - Rubato thread whose teams/agents all ended or failed: hidden (no stale/error ghost pill).
 * - Non-Rubato thread (no Rubato session state yet or empty): falls back to T3's turn pill.
 */
export function resolveRubatoAgentsPillSegment(
  state: RubatoMobileSessionState | null,
  fallback: MobileAgentsPillSegment | null,
  isKorean = false,
): MobileAgentsPillSegment | null {
  if (state === null) return fallback;
  const derived = deriveRubatoMobileThreadAgents(state);
  if (derived.hasAny) {
    if (derived.workingCount > 0) {
      return {
        label: `${derived.workingCount}/${derived.totalCount}`,
        accessibilityLabel: isKorean
          ? `에이전트 ${derived.totalCount}명 중 ${derived.workingCount}명 작업 중`
          : `${derived.workingCount} of ${derived.totalCount} agents working`,
      };
    }
    const label =
      derived.teams.length > 0
        ? isKorean
          ? `팀 ${derived.totalCount}`
          : `Team ${derived.totalCount}`
        : `${derived.totalCount}`;
    return {
      label,
      accessibilityLabel: isKorean
        ? `팀원 ${derived.totalCount}명 대기 중`
        : `${derived.totalCount} team members waiting`,
    };
  }
  if (derived.hasRubatoHistory) return null;
  return fallback;
}
