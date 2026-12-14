import type {
  Allocation,
  AllocationEntry,
  AllocationRule,
  AllocationSeat,
  SeatId,
} from "../../state/rubatoAgentAllocation";
import { SEAT_IDS } from "../../state/rubatoAgentAllocation";

/** A seat with nothing stored follows this one (agent-allocation.mjs SEAT_FOLLOWS). */
export const SEAT_FOLLOWS: Readonly<Record<SeatId, SeatId | null>> = {
  leadMain: null,
  leadLight: null,
  owner: "leadMain",
  verifier: "leadMain",
  subagentMain: "owner",
  subagentLight: "leadLight",
};

/** A seat's whole name, where it stands alone (rules, "Same as"). */
export const SEAT_FULL_NAME: Readonly<Record<SeatId, string>> = {
  leadMain: "Lead main",
  leadLight: "Lead light",
  owner: "Team owner",
  verifier: "Team verifier",
  subagentMain: "Subagent main",
  subagentLight: "Subagent light",
};

export const EMPTY_ALLOCATION: Allocation = {
  seats: { leadMain: null, leadLight: null, owner: null, verifier: null, subagentMain: null, subagentLight: null },
  rules: [],
};

export const EMPTY_SEAT: AllocationSeat = { usual: [], reserve: [] };

export interface AllocationModelLike {
  readonly slug: string;
  readonly name: string;
}

function normalizedModelLeaf(slug: string): string {
  const leaf = slug.trim().split("/").at(-1) ?? slug.trim();
  return leaf.replace(/-sub$/i, "").toLowerCase();
}

function humanizeModelSlug(slug: string): string {
  const leaf = (slug.trim().split("/").at(-1) ?? slug.trim()).replace(/-sub$/i, "");
  if (!leaf) return slug;
  const parts = leaf.split("-").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i]!;
    const next = parts[i + 1];
    // Join version pairs like "5", "5" -> "5.5" or "4", "7" -> "4.7".
    if (/^\d+$/.test(cur) && next && /^\d+$/.test(next) && i > 0) {
      out.push(`${cur}.${next}`);
      i += 1;
      continue;
    }
    if (/^gpt$/i.test(cur)) out.push("GPT");
    else if (/^glm$/i.test(cur)) out.push("GLM");
    else out.push(cur.charAt(0).toUpperCase() + cur.slice(1));
  }
  return out.join(" ");
}

/** Find a catalogue entry for an allocation slug, tolerating canonical `/main/` and `-sub` forms. */
export function findAllocationModel<T extends AllocationModelLike>(
  slug: string,
  models: readonly T[],
): T | undefined {
  const exact = models.find((model) => model.slug === slug);
  if (exact) return exact;
  const trimmed = slug.trim();
  if (!trimmed) return undefined;
  const provider = trimmed.split("/")[0]?.toLowerCase() ?? "";
  const targetLeaf = normalizedModelLeaf(trimmed);
  const sameProvider = models.find(
    (model) =>
      model.slug.split("/")[0]?.toLowerCase() === provider &&
      normalizedModelLeaf(model.slug) === targetLeaf,
  );
  if (sameProvider) return sameProvider;
  return models.find((model) => normalizedModelLeaf(model.slug) === targetLeaf);
}

/** Human-readable model name for an allocation slug (never leaks raw `agy/main/...` paths). */
export function resolveAllocationModelName(
  slug: string,
  models: readonly AllocationModelLike[],
): string {
  return findAllocationModel(slug, models)?.name ?? humanizeModelSlug(slug);
}

/** The seat whose lists this one shows: itself when it has its own, else the one it follows. */
export function seatSource(allocation: Allocation, seatId: SeatId): SeatId {
  let id: SeatId = seatId;
  for (let hops = 0; hops < SEAT_IDS.length; hops += 1) {
    const next = SEAT_FOLLOWS[id];
    if (allocation.seats[id] !== null || next === null) return id;
    id = next;
  }
  return id;
}

/** The lists a seat uses: its own, the ones it follows, or for a lead seat the connected-provider default. */
export function seatLists(stored: Allocation, defaults: Allocation, seatId: SeatId): AllocationSeat {
  const source = seatSource(stored, seatId);
  return stored.seats[source] ?? defaults.seats[source] ?? EMPTY_SEAT;
}

export function withSeat(allocation: Allocation, seatId: SeatId, seat: AllocationSeat | null): Allocation {
  return { ...allocation, seats: { ...allocation.seats, [seatId]: seat } };
}

/** Keep a model in one list only: adding it to one list takes it out of the other. */
export function placeModel(seat: AllocationSeat, list: "usual" | "reserve", entry: AllocationEntry): AllocationSeat {
  const other = list === "usual" ? "reserve" : "usual";
  return {
    ...seat,
    [other]: seat[other].filter((item) => item.model !== entry.model),
    [list]: [...seat[list].filter((item) => item.model !== entry.model), entry],
  } as AllocationSeat;
}

/** The folded row's value: usual model names, then "→" and the reserve names. */
export function seatSummary(seat: AllocationSeat, nameOf: (slug: string) => string): string {
  const usual = seat.usual.map((entry) => nameOf(entry.model)).join(", ");
  const reserve = seat.reserve.map((entry) => nameOf(entry.model)).join(", ");
  if (!usual && !reserve) return "";
  return reserve ? `${usual || "—"} → ${reserve}` : usual;
}

export function ruleSummary(rule: AllocationRule, nameOf: (slug: string) => string, effortLabel: (effort: string) => string): string {
  if (rule.kind === "fixed") return rule.effort ? `${nameOf(rule.model)} · ${effortLabel(rule.effort)}` : nameOf(rule.model);
  if (rule.kind === "note") return "";
  return rule.models.map(nameOf).join(", ");
}

export function replaceRule(allocation: Allocation, index: number, rule: AllocationRule | null): Allocation {
  const rules = rule === null
    ? allocation.rules.filter((_, at) => at !== index)
    : allocation.rules.map((item, at) => (at === index ? rule : item));
  return { ...allocation, rules };
}
