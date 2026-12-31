// Mobile API client and pure allocation/title-model helpers for Settings › Models.
// Server routes: /rubato/models/* (src/models/service.mjs) and /rubato/memory/{title-models,config}
// (src/memory/service.mjs).
import type { EnvironmentId } from "@t3tools/contracts";
import { rubatoProviderLabel } from "@t3tools/shared/rubatoProviderLabels";

import { postRubato } from "../companions/rubatoHttp";

const MODELS_ROUTE = "/rubato/models";
const MEMORY_ROUTE = "/rubato/memory";
const CONNECTION_WAIT_MS = 15_000;

export const SEAT_IDS = [
  "leadMain",
  "leadLight",
  "owner",
  "verifier",
  "subagentMain",
  "subagentLight",
  "workerMain",
  "workerLight",
] as const;
export type SeatId = (typeof SEAT_IDS)[number];

export const POOL_SEAT_IDS = ["leadLight", "leadMain", "workerMain", "workerLight"] as const;
export type PoolSeatId = (typeof POOL_SEAT_IDS)[number];

export const EFFORT_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type AllocationEffort = (typeof EFFORT_ORDER)[number];
export const DEFAULT_EFFORT_CHOICES: readonly AllocationEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const EFFORT_LABELS: Readonly<Record<AllocationEffort, string>> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

export const SEAT_FOLLOWS: Readonly<Record<SeatId, SeatId | null>> = {
  leadMain: null,
  leadLight: null,
  owner: "leadMain",
  verifier: "leadMain",
  subagentMain: "leadMain",
  subagentLight: "leadLight",
  workerMain: null,
  workerLight: null,
};

export const SEAT_FULL_NAME: Readonly<Record<SeatId, string>> = {
  leadLight: "Standard models",
  leadMain: "Deep models",
  owner: "Team lead",
  verifier: "Reviewer",
  subagentLight: "Worker (standard)",
  subagentMain: "Worker (deep)",
  workerMain: "Research",
  workerLight: "Browser & Computer Use",
};

export const POOL_DESCRIPTIONS: Readonly<Record<PoolSeatId, string>> = {
  leadLight: "Most work — design, implementation, investigation, and verification.",
  leadMain: "Unusually hard tasks where peak reasoning is worth the extra cost and latency.",
  workerMain: "Multi-site research and synthesis in the built-in browser.",
  workerLight: "Quick lookups and automation in the built-in browser, plus desktop app control.",
};

export const NOT_USED_AS: Readonly<Record<SeatId, string>> = {
  leadLight: "Excluded from Standard models",
  leadMain: "Excluded from Deep models",
  owner: "Excluded from Team lead",
  verifier: "Excluded from Reviewer",
  subagentLight: "Excluded from Worker (standard)",
  subagentMain: "Excluded from Worker (deep)",
  workerMain: "Excluded from Research",
  workerLight: "Excluded from Browser & Computer Use",
};

export interface AllocationEntry {
  readonly model: string;
  readonly effort: AllocationEffort | null;
}

export interface AllocationSeat {
  readonly models: readonly AllocationEntry[];
}

export type AllocationRule =
  | {
      readonly kind: "fixed";
      readonly work: string;
      readonly model: string;
      readonly effort: AllocationEffort | null;
    }
  | { readonly kind: "avoid"; readonly seat: SeatId; readonly models: readonly string[] }
  | { readonly kind: "approval"; readonly models: readonly string[] }
  | { readonly kind: "note"; readonly text: string };

export interface Allocation {
  readonly seats: Readonly<Record<SeatId, AllocationSeat | null>>;
  readonly rules: readonly AllocationRule[];
  readonly considerQuota?: boolean;
}

export interface DefaultsUpdateInfo {
  readonly available: boolean;
  readonly version: number;
  readonly acknowledgedVersion: number | null;
  readonly summary: string;
  readonly targets?: { readonly allocation: boolean; readonly dream: boolean };
}

export interface AgentAllocationStatus {
  readonly stored: Allocation | null;
  readonly allocation: Allocation;
  readonly defaults: Allocation;
  readonly recommendedModels?: Readonly<Record<SeatId, readonly AllocationEntry[]>>;
  readonly configPath: string;
  readonly configError: "invalid" | "unreadable" | null;
  readonly hasCustomSeats?: boolean;
  readonly defaultsUpdate?: DefaultsUpdateInfo;
}

export interface AllocationModelLike {
  readonly slug: string;
  readonly name: string;
  readonly capabilities?: unknown;
}

export interface TitleModelEntry {
  readonly model: string;
  readonly reasoning: AllocationEffort | null;
}

export interface TitleModelsStatus {
  readonly models: readonly TitleModelEntry[];
  readonly custom: boolean;
  readonly language: string | null;
}

export const AUTO_LANGUAGE = "auto";
export const TITLE_LANGUAGES: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: AUTO_LANGUAGE, label: "Auto" },
  { value: "ko", label: "한국어" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
];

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

export const EMPTY_SEAT: AllocationSeat = { models: [] };

export function defaultsUpdateImpact(info: Pick<DefaultsUpdateInfo, "targets">): string {
  if (!info.targets?.dream) return "Resets your model lists. Rules and notes stay.";
  if (!info.targets.allocation) return "Resets your Memory (Dream) models. Other settings stay.";
  return "Resets your model lists and Memory (Dream) models. Rules and notes stay.";
}

function normalizedModelLeaf(slug: string): string {
  const leaf = slug.trim().split("/").at(-1) ?? slug.trim();
  return leaf.replace(/-sub$/i, "").toLowerCase();
}

function modelKeysMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const providerA = a.trim().split("/")[0]?.toLowerCase() ?? "";
  const providerB = b.trim().split("/")[0]?.toLowerCase() ?? "";
  return providerA === providerB && normalizedModelLeaf(a) === normalizedModelLeaf(b);
}

function humanizeModelSlug(slug: string): string {
  const leaf = (slug.trim().split("/").at(-1) ?? slug.trim()).replace(/-sub$/i, "");
  if (!leaf) return slug;
  const parts = leaf.split("-").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i]!;
    const next = parts[i + 1];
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

export function resolveAllocationModelName(
  slug: string,
  models: readonly AllocationModelLike[],
): string {
  return findAllocationModel(slug, models)?.name ?? humanizeModelSlug(slug);
}

export function resolveCatalogueSlug(
  slug: string,
  models: readonly { readonly slug: string }[],
): string | null {
  const exact = models.find((m) => m.slug === slug);
  if (exact) return exact.slug;
  const matches = models.filter((m) => modelKeysMatch(slug, m.slug));
  if (matches.length === 0) return null;
  const preferred =
    matches.find((m) => !/-sub\d*$/i.test(m.slug) && !/\/sub\d*\//i.test(m.slug)) ?? matches[0];
  return preferred?.slug ?? null;
}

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

export function seatSource(allocation: Allocation, seatId: SeatId): SeatId {
  let id: SeatId = seatId;
  for (let hops = 0; hops < SEAT_IDS.length; hops += 1) {
    const next = SEAT_FOLLOWS[id];
    if (allocation.seats[id] !== null || next === null) return id;
    id = next;
  }
  return id;
}

export function seatLists(stored: Allocation, defaults: Allocation, seatId: SeatId): AllocationSeat {
  const source = seatSource(stored, seatId);
  return stored.seats[source] ?? defaults.seats[source] ?? EMPTY_SEAT;
}

export function seatUpstreamDefault(defaults: Allocation, seatId: SeatId): AllocationSeat {
  const source = seatSource(defaults, seatId);
  return defaults.seats[source] ?? EMPTY_SEAT;
}

export function seatRecommendedEntries(
  defaults: Allocation,
  recommendedModels: Readonly<Record<SeatId, readonly AllocationEntry[]>> | null | undefined,
  seatId: SeatId,
): readonly AllocationEntry[] {
  const provided = recommendedModels?.[seatId];
  if (provided && provided.length > 0) return provided;
  return seatUpstreamDefault(defaults, seatId).models;
}

export function recommendedEntryForModel(
  recommended: AllocationSeat | readonly AllocationEntry[] | null | undefined,
  slug: string,
): AllocationEntry | undefined {
  if (!recommended) return undefined;
  const list = Array.isArray(recommended) ? recommended : (recommended as AllocationSeat).models;
  return list.find((entry) => modelKeysMatch(entry.model, slug));
}

export function withSeat(
  allocation: Allocation,
  seatId: SeatId,
  seat: AllocationSeat | null,
): Allocation {
  return { ...allocation, seats: { ...allocation.seats, [seatId]: seat } };
}

export function addSeatModel(seat: AllocationSeat, entry: AllocationEntry): AllocationSeat {
  if (seat.models.some((item) => modelKeysMatch(item.model, entry.model))) return seat;
  return { ...seat, models: [...seat.models, entry] };
}

export function removeSeatModel(seat: AllocationSeat, slug: string): AllocationSeat {
  return { ...seat, models: seat.models.filter((item) => item.model !== slug) };
}

export function setSeatModelEffort(
  seat: AllocationSeat,
  slug: string,
  effort: AllocationEffort | null,
): AllocationSeat {
  return {
    ...seat,
    models: seat.models.map((item) => (item.model === slug ? { ...item, effort } : item)),
  };
}

export function seatsMatch(a: AllocationSeat, b: AllocationSeat): boolean {
  if (a.models.length !== b.models.length) return false;
  return a.models.every((entry) =>
    b.models.some(
      (other) =>
        modelKeysMatch(entry.model, other.model) && (entry.effort ?? null) === (other.effort ?? null),
    ),
  );
}

export function seatSummary(seat: AllocationSeat, nameOf: (slug: string) => string): string {
  if (seat.models.length === 0) return "";
  return seat.models.map((entry) => nameOf(entry.model)).join(" · ");
}

export function ruleSummary(
  rule: AllocationRule,
  nameOf: (slug: string) => string,
  effortLabel: (effort: string) => string,
): string {
  if (rule.kind === "fixed") {
    return rule.effort ? `${nameOf(rule.model)} · ${effortLabel(rule.effort)}` : nameOf(rule.model);
  }
  if (rule.kind === "note") return "";
  return rule.models.map(nameOf).join(", ");
}

export function replaceRule(
  allocation: Allocation,
  index: number,
  rule: AllocationRule | null,
): Allocation {
  const rules =
    rule === null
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

interface ModelCapabilitiesLike {
  readonly optionDescriptors?: ReadonlyArray<{
    readonly id: string;
    readonly options?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  }>;
}

export function offeredEffortLevels(
  capabilities: unknown,
): ReadonlyArray<{ readonly id: AllocationEffort; readonly label: string }> {
  const descriptors = (capabilities as ModelCapabilitiesLike | null | undefined)?.optionDescriptors ?? [];
  const options = descriptors.find((d) => d.id === "reasoningEffort")?.options ?? [];
  return options
    .filter((opt): opt is { readonly id: AllocationEffort; readonly label: string } =>
      (EFFORT_ORDER as readonly string[]).includes(opt.id),
    );
}

export function effortChoicesForModel(
  slug: string,
  models: readonly AllocationModelLike[],
): ReadonlyArray<{ readonly id: AllocationEffort; readonly label: string }> {
  const known = findAllocationModel(slug, models);
  if (!known) {
    return DEFAULT_EFFORT_CHOICES.map((id) => ({ id, label: EFFORT_LABELS[id] }));
  }
  return offeredEffortLevels(known.capabilities);
}

export function providerGroupForSlug(slug: string): string {
  const slash = slug.indexOf("/");
  const route = slash > 0 ? slug.slice(0, slash) : slug;
  if (route === "agy") return "Antigravity";
  return rubatoProviderLabel(route);
}

export function groupCatalogueByProvider<T extends AllocationModelLike>(
  models: readonly T[],
): ReadonlyArray<{ readonly label: string; readonly models: readonly T[] }> {
  const groups = new Map<string, T[]>();
  for (const model of models) {
    const label = providerGroupForSlug(model.slug);
    const list = groups.get(label) ?? [];
    list.push(model);
    groups.set(label, list);
  }
  return [...groups.entries()].map(([label, items]) => ({ label, models: items }));
}

export function filterDefaultTitleLadder(
  ladder: readonly TitleModelEntry[],
  catalogue: readonly { readonly slug: string }[],
): readonly TitleModelEntry[] {
  if (catalogue.length === 0) return ladder;
  const kept: TitleModelEntry[] = [];
  const seen = new Set<string>();
  for (const entry of ladder) {
    const resolved = resolveCatalogueSlug(entry.model, catalogue);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    kept.push({ model: resolved, reasoning: entry.reasoning });
  }
  if (kept.length === 0 && catalogue[0]) {
    kept.push({ model: catalogue[0].slug, reasoning: null });
  }
  return kept;
}

export function titleLanguageLabel(language: string | null): string {
  const value = language ?? AUTO_LANGUAGE;
  return TITLE_LANGUAGES.find((entry) => entry.value === value)?.label ?? value;
}

export function titleLanguageChoices(language: string | null) {
  const value = language ?? AUTO_LANGUAGE;
  return TITLE_LANGUAGES.some((entry) => entry.value === value)
    ? TITLE_LANGUAGES
    : [...TITLE_LANGUAGES, { value, label: value }];
}

export function addTitleModel(
  ladder: readonly TitleModelEntry[],
  slug: string,
  reasoning: AllocationEffort | null = null,
): readonly TitleModelEntry[] {
  if (ladder.some((item) => modelKeysMatch(item.model, slug))) return ladder;
  return [...ladder, { model: slug, reasoning }].slice(0, 8);
}

export function removeTitleModel(
  ladder: readonly TitleModelEntry[],
  index: number,
): readonly TitleModelEntry[] {
  if (index < 0 || index >= ladder.length) return ladder;
  return ladder.filter((_, at) => at !== index);
}

export function moveTitleModel(
  ladder: readonly TitleModelEntry[],
  index: number,
  direction: "up" | "down",
): readonly TitleModelEntry[] {
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= ladder.length || target < 0 || target >= ladder.length) return ladder;
  const next = [...ladder];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved!);
  return next;
}

export function setTitleModelReasoning(
  ladder: readonly TitleModelEntry[],
  index: number,
  reasoning: AllocationEffort | null,
): readonly TitleModelEntry[] {
  if (index < 0 || index >= ladder.length) return ladder;
  return ladder.map((item, at) => (at === index ? { ...item, reasoning } : item));
}

export function serializeTitleModelsPayload(
  models: readonly TitleModelEntry[],
): ReadonlyArray<{ readonly model: string; readonly reasoning?: AllocationEffort }> {
  return models.map((entry) =>
    entry.reasoning ? { model: entry.model, reasoning: entry.reasoning } : { model: entry.model },
  );
}

export function fetchAgentAllocationStatus(
  environmentId: EnvironmentId,
  options?: { readonly signal?: AbortSignal },
): Promise<AgentAllocationStatus> {
  return postRubato<AgentAllocationStatus>(environmentId, MODELS_ROUTE, "allocation-status", {}, {
    waitForConnectionMs: CONNECTION_WAIT_MS,
    signal: options?.signal,
  });
}

export function updateAgentAllocation(
  environmentId: EnvironmentId,
  allocation: Allocation,
): Promise<AgentAllocationStatus> {
  return postRubato<AgentAllocationStatus>(
    environmentId,
    MODELS_ROUTE,
    "allocation-update",
    {
      seats: allocation.seats,
      rules: allocation.rules,
      considerQuota: allocation.considerQuota ?? false,
    },
    { waitForConnectionMs: CONNECTION_WAIT_MS },
  );
}

export function adoptAllocationDefaults(
  environmentId: EnvironmentId,
): Promise<AgentAllocationStatus> {
  return postRubato<AgentAllocationStatus>(
    environmentId,
    MODELS_ROUTE,
    "allocation-update",
    { adoptDefaults: true },
    { waitForConnectionMs: CONNECTION_WAIT_MS },
  );
}

export function dismissAllocationDefaultsUpdate(
  environmentId: EnvironmentId,
): Promise<AgentAllocationStatus> {
  return postRubato<AgentAllocationStatus>(
    environmentId,
    MODELS_ROUTE,
    "allocation-update",
    { dismissDefaultsUpdate: true },
    { waitForConnectionMs: CONNECTION_WAIT_MS },
  );
}

export function fetchTitleModelsStatus(
  environmentId: EnvironmentId,
  options?: { readonly signal?: AbortSignal },
): Promise<TitleModelsStatus> {
  return postRubato<TitleModelsStatus>(environmentId, MEMORY_ROUTE, "title-models", {}, {
    waitForConnectionMs: CONNECTION_WAIT_MS,
    signal: options?.signal,
  });
}

export function saveTitleModels(
  environmentId: EnvironmentId,
  models: readonly TitleModelEntry[] | null,
): Promise<{ readonly saved: unknown[] }> {
  return postRubato<{ readonly saved: unknown[] }>(
    environmentId,
    MEMORY_ROUTE,
    "config",
    { titleModels: models ? serializeTitleModelsPayload(models) : null },
    { waitForConnectionMs: CONNECTION_WAIT_MS },
  );
}

export function saveTitleLanguage(
  environmentId: EnvironmentId,
  language: string,
): Promise<{ readonly saved: unknown[] }> {
  return postRubato<{ readonly saved: unknown[] }>(
    environmentId,
    MEMORY_ROUTE,
    "config",
    { language: language === AUTO_LANGUAGE ? null : language },
    { waitForConnectionMs: CONNECTION_WAIT_MS },
  );
}
