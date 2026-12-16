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
  subagentMain: "leadMain",
  subagentLight: "leadLight",
  workerMain: null,
  workerLight: "workerMain",
};

/** The 3 user-facing model pools shown in Settings › Models. */
export const POOL_SEAT_IDS: readonly SeatId[] = ["leadMain", "leadLight", "workerMain"];

/** A seat's whole name, where it stands alone (rules, "Same as"). */
export const SEAT_FULL_NAME: Readonly<Record<SeatId, string>> = {
  leadMain: "Primary models",
  leadLight: "Light models",
  owner: "Team owner",
  verifier: "Team verifier",
  subagentMain: "Subagent main",
  subagentLight: "Subagent light",
  workerMain: "Browser & Desktop",
  workerLight: "Browser & Computer use light",
};

export const EMPTY_ALLOCATION: Allocation = {
  seats: {
    leadMain: null,
    leadLight: null,
    owner: null,
    verifier: null,
    subagentMain: null,
    subagentLight: null,
    workerMain: null,
    workerLight: null,
  },
  rules: [],
  considerQuota: false,
};

export interface WorkerGroupEnvironment {
  readonly browserBackend?: "aside" | "ego" | null;
  readonly computerUseSupported?: boolean | null;
}

/**
 * Caption for the unified Browser & Computer use seat pair, or null when neither
 * built-in browser (ego lite) nor native computer use is active on this host.
 */
export function resolveWorkerGroupCaption({
  browserBackend = null,
  computerUseSupported = null,
}: WorkerGroupEnvironment = {}): string | null {
  const usesAside = browserBackend === "aside";
  const supportsComputerUse = computerUseSupported !== false;
  if (usesAside && !supportsComputerUse) return null;
  if (usesAside) return "Desktop apps (Aside uses its own browser models)";
  if (!supportsComputerUse) return "Built-in browser (ego lite)";
  return "When controlling the browser or desktop apps";
}

export const EMPTY_SEAT: AllocationSeat = {
  models: [],
};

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

/** The upstream default seat for any seat id (walking `SEAT_FOLLOWS` for inherited seats). */
export function seatUpstreamDefault(defaults: Allocation, seatId: SeatId): AllocationSeat {
  const source = seatSource(defaults, seatId);
  return defaults.seats[source] ?? EMPTY_SEAT;
}

/** Per-seat recommended entries for dropdown badges (includes API recommendations alongside subscription defaults). */
export function seatRecommendedEntries(
  defaults: Allocation,
  recommendedModels: Readonly<Record<SeatId, readonly AllocationEntry[]>> | null | undefined,
  seatId: SeatId,
): readonly AllocationEntry[] {
  const provided = recommendedModels?.[seatId];
  if (provided && provided.length > 0) return provided;
  return seatUpstreamDefault(defaults, seatId).models;
}

export function withSeat(allocation: Allocation, seatId: SeatId, seat: AllocationSeat | null): Allocation {
  return { ...allocation, seats: { ...allocation.seats, [seatId]: seat } };
}

function modelKeysMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const providerA = a.trim().split("/")[0]?.toLowerCase() ?? "";
  const providerB = b.trim().split("/")[0]?.toLowerCase() ?? "";
  return providerA === providerB && normalizedModelLeaf(a) === normalizedModelLeaf(b);
}

/** Find the matching upstream recommended entry for a model slug, tolerating canonical `/main/` forms. */
export function recommendedEntryForModel(
  recommended: AllocationSeat | readonly AllocationEntry[] | null | undefined,
  slug: string,
): AllocationEntry | undefined {
  if (!recommended) return undefined;
  const list = Array.isArray(recommended) ? recommended : (recommended as AllocationSeat).models;
  return list.find((entry) => modelKeysMatch(entry.model, slug));
}

/**
 * Resolve an allocation entry slug against the user's live available model catalogue.
 * Returns the exact live slug (mapping canonical `agy/main/<id>` to the live AGY slug when present)
 * or `null` when the model is not available in the current catalogue.
 */
export function resolveCatalogueSlug(
  slug: string,
  models: readonly { readonly slug: string }[],
): string | null {
  const exact = models.find((m) => m.slug === slug);
  if (exact) return exact.slug;
  const matches = models.filter((m) => modelKeysMatch(slug, m.slug));
  if (matches.length === 0) return null;
  const preferred =
    matches.find((m) => !/-sub\d*$/i.test(m.slug) && !/\/sub\d*\//i.test(m.slug))
    ?? matches[0];
  return preferred?.slug ?? null;
}

/**
 * Filter upstream default pools strictly to models present in the live catalogue so auto-defaults
 * never show models missing from the user's current model list. When `models` is empty (catalogue
 * not yet loaded), returns `defaults` unchanged.
 */
export function filterDefaultsToCatalogue(
  defaults: Allocation,
  models: readonly { readonly slug: string }[],
): Allocation {
  if (models.length === 0) return defaults;
  const filterSeat = (seat: AllocationSeat | null): AllocationSeat | null => {
    if (!seat) return null;
    const kept: AllocationEntry[] = [];
    const seen = new Set<string>();
    for (const entry of seat.models) {
      const resolved = resolveCatalogueSlug(entry.model, models);
      if (!resolved || seen.has(resolved)) continue;
      seen.add(resolved);
      kept.push({ model: resolved, effort: entry.effort });
    }
    if (kept.length === 0 && seat.models.length > 0 && models[0]) {
      kept.push({ model: models[0].slug, effort: null });
    }
    return { models: kept };
  };
  const seats = Object.fromEntries(
    SEAT_IDS.map((seatId) => [seatId, filterSeat(defaults.seats[seatId])]),
  ) as Record<SeatId, AllocationSeat | null>;
  return { ...defaults, seats };
}

/** Filter per-seat recommended dropdown badges to models present in the live catalogue. */
export function filterRecommendedToCatalogue(
  recommendedModels: Readonly<Record<SeatId, readonly AllocationEntry[]>> | null | undefined,
  models: readonly { readonly slug: string }[],
): Readonly<Record<SeatId, readonly AllocationEntry[]>> | null {
  if (!recommendedModels) return null;
  if (models.length === 0) return recommendedModels;
  const out = {} as Record<SeatId, readonly AllocationEntry[]>;
  for (const seatId of SEAT_IDS) {
    const kept: AllocationEntry[] = [];
    const seen = new Set<string>();
    for (const entry of recommendedModels[seatId] ?? []) {
      const resolved = resolveCatalogueSlug(entry.model, models);
      if (!resolved || seen.has(resolved)) continue;
      seen.add(resolved);
      kept.push({ model: resolved, effort: entry.effort });
    }
    out[seatId] = kept;
  }
  return out;
}
/** Add a model to a seat's pool if not already present. */
export function addSeatModel(seat: AllocationSeat, entry: AllocationEntry): AllocationSeat {
  if (seat.models.some((item) => modelKeysMatch(item.model, entry.model))) return seat;
  return { ...seat, models: [...seat.models, entry] };
}

/** Remove a model from a seat's pool. */
export function removeSeatModel(seat: AllocationSeat, slug: string): AllocationSeat {
  return { ...seat, models: seat.models.filter((item) => item.model !== slug) };
}

/** Update one model's thinking effort inside a seat's pool. */
export function setSeatModelEffort(
  seat: AllocationSeat,
  slug: string,
  effort: AllocationEntry["effort"],
): AllocationSeat {
  return {
    ...seat,
    models: seat.models.map((item) => (item.model === slug ? { ...item, effort } : item)),
  };
}

/** True when two seats contain the same set of models and efforts (order-independent). */
export function seatsMatch(a: AllocationSeat, b: AllocationSeat): boolean {
  if (a.models.length !== b.models.length) return false;
  return a.models.every((entry) =>
    b.models.some((other) => modelKeysMatch(entry.model, other.model) && (entry.effort ?? null) === (other.effort ?? null)),
  );
}

/** The folded row's value: model names in the pool joined with "·". */
export function seatSummary(seat: AllocationSeat, nameOf: (slug: string) => string): string {
  if (seat.models.length === 0) return "";
  return seat.models.map((entry) => nameOf(entry.model)).join(" · ");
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

export type NoteAllocationRule = Extract<AllocationRule, { readonly kind: "note" }>;
export type ExceptionAllocationRule = Exclude<AllocationRule, { readonly kind: "note" }>;

export interface IndexedRule<T extends AllocationRule = AllocationRule> {
  readonly index: number;
  readonly rule: T;
}

/** Split stored rules into surfaced Notes and Exception rules while keeping original indices. */
export function splitNotesAndRules(rules: readonly AllocationRule[]): {
  readonly notes: readonly IndexedRule<NoteAllocationRule>[];
  readonly exceptionRules: readonly IndexedRule<ExceptionAllocationRule>[];
} {
  const notes: IndexedRule<NoteAllocationRule>[] = [];
  const exceptionRules: IndexedRule<ExceptionAllocationRule>[] = [];
  rules.forEach((rule, index) => {
    if (rule.kind === "note") notes.push({ index, rule });
    else exceptionRules.push({ index, rule });
  });
  return { notes, exceptionRules };
}

export function addNote(allocation: Allocation, rawText: string): Allocation {
  const text = rawText.trim();
  if (!text) return allocation;
  return { ...allocation, rules: [...allocation.rules, { kind: "note", text }] };
}
