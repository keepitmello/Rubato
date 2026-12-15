/**
 * The agents at work in the status board's answer (/rubato/status-board, Rubato's
 * src/status-board/scan.mjs), by the Pi session of the conversation that started each, for the
 * Working section on the desktop and the phone. An agent works while it lives and its turn is open,
 * however long since it last wrote (the desktop Agents panel's rule, rubatoLiveness.ts). A member's own
 * agents are reached through that member, never counted as the lead's direct agents.
 */
export interface WorkingAgent {
  /** The agent's task id, which its thread's agent view opens. */
  readonly id: string;
  /** The Pi session of the conversation that started it. */
  readonly hostSessionId: string;
  /** Its name in its team; null for a plain subagent. */
  readonly name: string | null;
  /** Its team's name; null for a plain subagent, which no team holds. */
  readonly team: string | null;
  readonly model: string | null;
  /** What it last said, the tool it waits on, or the task it was given. */
  readonly doing: string | null;
  /** The project folder the board found it in, where its conversation file lives; the phone sends it to open the agent. */
  readonly cwd: string | null;
  /** True while its own turn is open; false for a live team member currently resting (idle) between messages. */
  readonly working?: boolean;
  readonly role?: string | null;
  readonly task?: string | null;
  readonly startedAt?: number | null;
  readonly children?: readonly WorkingAgent[];
}

interface BoardTarget {
  readonly hostSessionId: string | null;
  readonly agentId: string | null;
}

/** The parts of the board's answer this reads. */
export interface WorkingAgentBoard {
  readonly groups?: ReadonlyArray<{
    readonly kind: string;
    readonly name?: string | null;
    readonly status?: string | null;
    readonly cwd?: string | null;
    readonly lead?: { readonly role?: string | null; readonly open?: BoardTarget | null };
    readonly members: ReadonlyArray<{
      readonly role?: string | null;
      readonly startedAt?: number | null;
      readonly name?: string | null;
      readonly model: string | null;
      readonly status?: string | null;
      readonly task: string | null;
      readonly narration: string | null;
      readonly pendingTool: string | null;
      readonly lifecycle: string;
      readonly turnOpen: boolean;
      readonly open?: BoardTarget | null;
    }>;
  }>;
}

const LIVE_TEAM_STATUS = new Set(["creating", "active", "shutdown_requested"]);
const TERMINAL_ERROR_STATUS = new Set(["failed", "error", "stopped", "cancelled", "interrupted"]);

/**
 * Each host session's live team roster and working plain subagents, in the board's order.
 * A live team stays visible with all of its live members (including idle ones) until the team is
 * shut down or fails; errored, stopped, lost, or ended members and ended teams never linger.
 */
export function workingAgentsBySession(board: WorkingAgentBoard | null): ReadonlyMap<string, readonly WorkingAgent[]> {
  const bySession = new Map<string, WorkingAgent[]>();
  // The board is newest-first, so children usually arrive before their member. Use the
  // member's open target, not its display name or the order of groups, to join the two.
  const byMember = new Map<string, WorkingAgent[]>();
  const key = (agent: WorkingAgent, id: string) => JSON.stringify([agent.cwd, agent.hostSessionId, id]);
  for (const group of board?.groups ?? []) {
    const isTeam = group.kind === "team";
    if (isTeam && group.status != null && !LIVE_TEAM_STATUS.has(group.status)) continue;
    const parent = !isTeam && group.lead?.role === "member" ? group.lead.open : null;
    for (const node of group.members) {
      const host = parent?.hostSessionId ?? node.open?.hostSessionId;
      const id = node.open?.agentId;
      if (!host || !id || node.lifecycle !== "live") continue;
      if (node.status != null && TERMINAL_ERROR_STATUS.has(node.status)) continue;
      if (!isTeam && !node.turnOpen) continue;
      const agent: WorkingAgent = {
        id,
        hostSessionId: host,
        name: isTeam ? (node.name ?? null) : null,
        team: isTeam ? (group.name ?? "team") : null,
        model: node.model,
        doing: node.narration ?? node.pendingTool ?? node.task,
        cwd: group.cwd ?? null,
        working: node.turnOpen,
        ...(isTeam && node.role ? { role: node.role, task: node.task } : {}),
        ...(parent ? { task: node.task, startedAt: node.startedAt ?? null } : {}),
      };
      if (parent?.agentId) {
        const memberKey = key(agent, parent.agentId);
        const children = byMember.get(memberKey) ?? [];
        if (!children.some((child) => child.id === id)) children.push(agent);
        byMember.set(memberKey, children);
        continue;
      }
      const list = bySession.get(host);
      if (list) list.push(agent);
      else bySession.set(host, [agent]);
    }
  }
  if (byMember.size) {
    for (const [session, agents] of bySession) {
      bySession.set(session, agents.map((agent) => {
        const children = agent.team !== null ? byMember.get(key(agent, agent.id)) : undefined;
        return children ? { ...agent, children } : agent;
      }));
    }
  }
  return bySession;
}

/** Resolve the current answer, not the member as it was when tapped. Once its last job
 * settles, both the heading and the rows go back to the team. */
export function workingMember(agents: readonly WorkingAgent[], id: string | null) {
  return id ? agents.find((agent) => agent.id === id && agent.children?.length) : undefined;
}

/** A team's members at work, or the plain subagents, as the Working section shows them together. */
export interface WorkingAgentGroup {
  /** The team's name; null for the plain subagents. */
  readonly team: string | null;
  readonly agents: readonly WorkingAgent[];
}

/** The agents by team, teams first in the order they appear, then the plain subagents. */
export function workingAgentGroups(agents: readonly WorkingAgent[]): WorkingAgentGroup[] {
  const teams = new Map<string, WorkingAgent[]>();
  const solo: WorkingAgent[] = [];
  for (const agent of agents) {
    if (agent.team === null) solo.push(agent);
    else teams.set(agent.team, [...(teams.get(agent.team) ?? []), agent]);
  }
  return [
    ...[...teams].map(([team, members]) => ({ team, agents: members })),
    ...(solo.length > 0 ? [{ team: null, agents: solo }] : []),
  ];
}
