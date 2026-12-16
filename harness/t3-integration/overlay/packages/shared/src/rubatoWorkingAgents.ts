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
  /** The lead session whose app thread hosts this tree, including nested agents. */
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
      readonly sessionId?: string | null;
      readonly parentSessionId?: string | null;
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
  const groups = board?.groups ?? [];
  // A member's group names its parent task explicitly. Deeper groups can instead
  // name its session, and the board can return children before their parents.
  const key = (cwd: string | null | undefined, id: string) => JSON.stringify([cwd ?? null, id]);
  const sessionOwner = new Map<string, string>();
  for (const group of groups) {
    for (const node of group.members) {
      if (node.sessionId && node.open?.agentId) sessionOwner.set(key(group.cwd, node.sessionId), node.open.agentId);
    }
  }
  const roots: WorkingAgent[] = [];
  const byParent = new Map<string, WorkingAgent[]>();
  const nested = new Set<string>();
  for (const group of groups) {
    const isTeam = group.kind === "team";
    if (isTeam && group.status != null && !LIVE_TEAM_STATUS.has(group.status)) continue;
    const parent = group.lead?.open;
    for (const node of group.members) {
      const id = node.open?.agentId;
      if (!id || node.lifecycle !== "live") continue;
      if (node.status != null && TERMINAL_ERROR_STATUS.has(node.status)) continue;
      if (!isTeam && !node.turnOpen) continue;
      const host = node.open?.hostSessionId;
      const parentSession = node.parentSessionId ?? host;
      const parentId = parent?.agentId ?? (parentSession ? sessionOwner.get(key(group.cwd, parentSession)) : null);
      if (!parentId && !host) continue;
      const agent: WorkingAgent = {
        id,
        hostSessionId: host ?? parent?.hostSessionId ?? "",
        name: isTeam ? (node.name ?? null) : null,
        team: isTeam ? (group.name ?? "team") : null,
        model: node.model,
        doing: node.narration ?? node.pendingTool ?? node.task,
        cwd: group.cwd ?? null,
        working: node.turnOpen,
        ...(isTeam && node.role ? { role: node.role, task: node.task } : {}),
        ...(parentId ? { task: node.task, startedAt: node.startedAt ?? null } : {}),
      };
      if (parentId) {
        const parentKey = key(group.cwd, parentId);
        const children = byParent.get(parentKey) ?? [];
        children.push(agent);
        byParent.set(parentKey, children);
        nested.add(key(group.cwd, id));
      } else roots.push(agent);
    }
  }
  const seen = new Set<string>();
  function attach(agent: WorkingAgent, hostSessionId: string): WorkingAgent | undefined {
    const identity = key(agent.cwd, agent.id);
    if (seen.has(identity)) return undefined;
    seen.add(identity);
    const children: WorkingAgent[] = [];
    for (const child of byParent.get(identity) ?? []) {
      const linked = attach(child, hostSessionId);
      if (linked) children.push(linked);
    }
    return { ...agent, hostSessionId, ...(children.length ? { children } : {}) };
  }
  for (const root of roots) {
    if (root.team === null && nested.has(key(root.cwd, root.id))) continue;
    const linked = attach(root, root.hostSessionId);
    if (!linked) continue;
    const list = bySession.get(root.hostSessionId) ?? [];
    list.push(linked);
    bySession.set(root.hostSessionId, list);
  }
  return bySession;
}

/** Resolve the current answer, not the member as it was when tapped. Once its last job
 * settles, both the heading and the rows go back to the team. */
export function workingMember(agents: readonly WorkingAgent[], id: string | null): WorkingAgent | undefined {
  if (!id) return undefined;
  for (const agent of agents) {
    if (!agent.children?.length) continue;
    if (agent.id === id) return agent;
    const nested = workingMember(agent.children, id);
    if (nested) return nested;
  }
  return undefined;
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
