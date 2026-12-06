/**
 * The agents at work in the status board's answer (/rubato/status-board, Rubato's
 * src/status-board/scan.mjs), by the Pi session of the conversation that started each, for the
 * Working section on the desktop and the phone. An agent works while it lives and its turn is open,
 * however long since it last wrote (the desktop Agents panel's rule, rubatoLiveness.ts). A subagent
 * a member started lives in that member's session, which no thread shows; its member works meanwhile.
 */
export interface WorkingAgent {
  /** The agent's task id, which its thread's agent view opens. */
  readonly id: string;
  /** The Pi session of the conversation that started it. */
  readonly hostSessionId: string;
  /** Its name in its team; null for a plain subagent. */
  readonly name: string | null;
  readonly model: string | null;
  /** What it last said, the tool it waits on, or the task it was given. */
  readonly doing: string | null;
}

/** The parts of the board's answer this reads. */
export interface WorkingAgentBoard {
  readonly groups?: ReadonlyArray<{
    readonly kind: string;
    readonly members: ReadonlyArray<{
      readonly name?: string | null;
      readonly model: string | null;
      readonly task: string | null;
      readonly narration: string | null;
      readonly pendingTool: string | null;
      readonly lifecycle: string;
      readonly turnOpen: boolean;
      readonly open?: { readonly hostSessionId: string | null; readonly agentId: string | null } | null;
    }>;
  }>;
}

/** Each host session's agents at work, in the board's order. */
export function workingAgentsBySession(board: WorkingAgentBoard | null): ReadonlyMap<string, readonly WorkingAgent[]> {
  const bySession = new Map<string, WorkingAgent[]>();
  for (const group of board?.groups ?? []) {
    for (const node of group.members) {
      const host = node.open?.hostSessionId;
      const id = node.open?.agentId;
      if (!host || !id || node.lifecycle !== "live" || !node.turnOpen) continue;
      const agent: WorkingAgent = {
        id,
        hostSessionId: host,
        name: group.kind === "team" ? (node.name ?? null) : null,
        model: node.model,
        doing: node.narration ?? node.pendingTool ?? node.task,
      };
      const list = bySession.get(host);
      if (list) list.push(agent);
      else bySession.set(host, [agent]);
    }
  }
  return bySession;
}
