// The phone's Working section with what runs under it (workingAgents.tsx): the list items T3
// builds, with the companions' leads at work as one more item at the end of Working. Pure.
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
type WorkingHeader = {
  readonly type: "list-working-shelf";
  readonly key: "list-working-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
};

const SHELF_HEADERS = new Set(["list-working-shelf", "list-snoozed-shelf", "list-settled-shelf"]);

/** The keys of the thread rows under Working's header. */
export function workingRowKeys(items: readonly ListItem[]): ReadonlySet<string> {
  const keys = new Set<string>();
  let inWorking = false;
  for (const item of items) {
    if (SHELF_HEADERS.has(item.type)) inWorking = item.type === "list-working-shelf";
    else if (inWorking && item.type === "list-thread") keys.add(item.key);
  }
  return keys;
}

/**
 * The list with the companions' leads (`leads` of them) at the end of Working: its header counts
 * them, and an open shelf shows them after its own rows. A list without Working gets the header,
 * before Snoozed and Settled, as the shelf would sit. No leads, or the shelf turned off, leaves the
 * list as it is.
 */
export function withCompanionWork<I extends ListItem>(
  items: readonly I[],
  leads: number,
  shelf: { readonly enabled: boolean; readonly expanded: boolean },
): readonly (I | WorkingHeader | CompanionWorkListItem)[] {
  if (leads === 0 || !shelf.enabled) return items;
  const block: CompanionWorkListItem = { type: "rubato-companion-work", key: COMPANION_WORK_KEY };
  const out: (I | WorkingHeader | CompanionWorkListItem)[] = [...items];
  const header = out.findIndex((item) => item.type === "list-working-shelf");
  if (header === -1) {
    const next = out.findIndex((item) => SHELF_HEADERS.has(item.type));
    const at = next === -1 ? out.length : next;
    const added: WorkingHeader = {
      type: "list-working-shelf",
      key: "list-working-shelf",
      count: leads,
      expanded: shelf.expanded,
      disabled: false,
    };
    out.splice(at, 0, ...(shelf.expanded ? [added, block] : [added]));
    return out;
  }
  const current = out[header] as unknown as WorkingHeader;
  out[header] = { ...current, count: current.count + leads };
  if (!shelf.expanded) return out;
  let end = header + 1;
  while (end < out.length && !SHELF_HEADERS.has(out[end]!.type)) end += 1;
  out.splice(end, 0, block);
  return out;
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
