// Phone thread list: the companion block is independent of any shelf.
import { workingMember, type WorkingAgent } from "@t3tools/shared/rubatoWorkingAgents";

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
