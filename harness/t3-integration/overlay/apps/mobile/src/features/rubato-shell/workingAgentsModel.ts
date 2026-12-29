// Phone thread list: the companion block is independent of any shelf.
import { workingAgentsBySession, workingMember, type WorkingAgent, type WorkingAgentBoard } from "@t3tools/shared/rubatoWorkingAgents";

type AgentRows = ReadonlyMap<string, readonly WorkingAgent[]>;

export type PhoneWorkingBoard = WorkingAgentBoard & { readonly version?: string; readonly unchanged?: boolean };

/** One visible set of project folders. A Mac with an unchanged board need not send its logs again. */
export function createWorkingBoardReader() {
  const held = new Map<string, { version: string; sessions: AgentRows }>();
  return async (environmentId: string, read: (version: string | undefined) => Promise<PhoneWorkingBoard>) => {
    const previous = held.get(environmentId);
    const board = await read(previous?.version);
    if (board.unchanged && previous) return previous.sessions;
    const sessions = workingAgentsBySession(board);
    if (board.version) held.set(environmentId, { version: board.version, sessions });
    else held.delete(environmentId); // An older host answers in full every time.
    return sessions;
  };
}

/** A board poll builds fresh arrays. Reuse each unchanged roster, not just an unchanged board. */
export function reconcileWorkingAgentRows(previous: AgentRows, incoming: Map<string, readonly WorkingAgent[]>): AgentRows {
  let changed = incoming.size !== previous.size;
  for (const [key, agents] of incoming) {
    const old = previous.get(key);
    if (old && JSON.stringify(old) === JSON.stringify(agents)) incoming.set(key, old);
    else changed = true;
  }
  return changed ? incoming : previous;
}

/** The lead shelf reads only these thread keys; an ordinary thread changing must not wake the whole list. */
export function selectWorkingAgentRows(keys: readonly string[], readBoard: () => AgentRows) {
  let seen: AgentRows | undefined;
  let selected = new Map<string, readonly WorkingAgent[]>();
  return (): AgentRows => {
    const next = readBoard();
    if (seen !== next) {
      seen = next;
      if (keys.some((key) => next.get(key) !== selected.get(key))) {
        selected = new Map();
        for (const key of keys) {
          const agents = next.get(key);
          if (agents) selected.set(key, agents);
        }
      }
    }
    return selected;
  };
}

/** Resolve the deepest open branch still on the board; a settled branch returns to its parent. */
export function workingInspection(agents: readonly WorkingAgent[], trail: readonly string[]) {
  for (let i = trail.length - 1; i >= 0; i--) {
    const member = workingMember(agents, trail[i]!);
    if (member) return { member, path: trail.slice(0, i + 1) };
  }
  return { member: undefined, path: [] };
}

export const COMPANION_WORK_KEY = "rubato-companion-work";

export interface CompanionWorkListItem {
  readonly type: "rubato-companion-work";
  readonly key: typeof COMPANION_WORK_KEY;
}

type ListItem = { readonly type: string; readonly key: string };
/** Idle leads remain available under their companion but do not inflate the working filter. */
export function workingFilterCount(
  liveCount: number,
  groups: readonly { readonly leads: readonly unknown[]; readonly idleCount: number }[],
) {
  return groups.reduce((sum, group) => sum + group.leads.length - group.idleCount, liveCount);
}

export function withCompanionWork<I extends ListItem>(
  items: readonly I[],
  groupCount: number,
): readonly (I | CompanionWorkListItem)[] {
  if (!groupCount) return items;
  const block: CompanionWorkListItem = { type: "rubato-companion-work", key: COMPANION_WORK_KEY };
  const at = items.findIndex(({ type }) => type === "list-snoozed-shelf" || type === "list-settled-shelf");
  return at < 0 ? [...items, block] : [...items.slice(0, at), block, ...items.slice(at)];
}

/**
 * The markup of an SVG icon data URL, or null for anything else. The Mac checked it before storing
 * it (harness/companion/line-icon); this refuses anything that could reach outside the drawing.
 */
export function companionIconSvg(url: string): string | null {
  const match = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)$/.exec(url);
  if (!match) return null;
  let text: string;
  try {
    text = atob(match[1]!);
  } catch {
    return null;
  }
  if (text.length > 64 * 1024 || !/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/.test(text)) return null;
  if (/<(script|foreignObject|image|use|style|a)\b|href\s*=|url\s*\(|javascript:/i.test(text)) return null;
  return text;
}


/** A companion group can span hosts. Each host owns its own dismissal timestamps. */
export function dismissalBatches<T extends { readonly thread: { readonly environmentId: string } }>(leads: readonly T[]) {
  const batches = new Map<T["thread"]["environmentId"], T[]>();
  for (const lead of leads) {
    const id = lead.thread.environmentId;
    const batch = batches.get(id);
    if (batch) batch.push(lead);
    else batches.set(id, [lead]);
  }
  return batches;
}
