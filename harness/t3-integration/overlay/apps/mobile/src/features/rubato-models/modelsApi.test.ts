import type { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const postRubato = vi.hoisted(() => vi.fn());
vi.mock("../companions/rubatoHttp", () => ({
  postRubato,
}));

import {
  AUTO_LANGUAGE,
  EMPTY_ALLOCATION,
  addNote,
  addSeatModel,
  addTitleModel,
  adoptAllocationDefaults,
  defaultsUpdateImpact,
  dismissAllocationDefaultsUpdate,
  effortChoicesForModel,
  fetchAgentAllocationStatus,
  fetchTitleModelsStatus,
  filterDefaultTitleLadder,
  filterDefaultsToCatalogue,
  filterRecommendedToCatalogue,
  groupCatalogueByProvider,
  moveTitleModel,
  removeSeatModel,
  removeTitleModel,
  replaceRule,
  resolveAllocationModelName,
  resolveCatalogueSlug,
  ruleSummary,
  saveTitleLanguage,
  saveTitleModels,
  seatLists,
  seatSource,
  seatSummary,
  seatsMatch,
  serializeTitleModelsPayload,
  setSeatModelEffort,
  setTitleModelReasoning,
  splitNotesAndRules,
  titleLanguageChoices,
  titleLanguageLabel,
  updateAgentAllocation,
  withSeat,
} from "./modelsApi";

const envId = "mac-1" as EnvironmentId;

const catalogue = [
  {
    slug: "agy/gemini-4-neon",
    name: "Gemini 4 Neon",
    capabilities: {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
            { id: "xhigh", label: "Extra High" },
          ],
        },
      ],
    },
  },
  { slug: "openai-codex/gpt-6.2-sol", name: "GPT 6.2 Sol" },
  { slug: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5" },
];

describe("modelsApi allocation logic", () => {
  beforeEach(() => {
    postRubato.mockReset();
    postRubato.mockResolvedValue({});
  });

  it("resolves canonical agy/main aliases and humanizes unknown slugs", () => {
    expect(resolveCatalogueSlug("agy/main/gemini-4-neon", catalogue)).toBe("agy/gemini-4-neon");
    expect(resolveCatalogueSlug("openai-codex/missing", catalogue)).toBeNull();
    expect(resolveAllocationModelName("agy/main/gemini-4-neon", catalogue)).toBe("Gemini 4 Neon");
    expect(resolveAllocationModelName("openai-codex/gpt-6-2-terra", catalogue)).toBe("GPT 6.2 Terra");
  });

  it("filters defaults and recommended entries to the live catalogue", () => {
    const defaults = {
      ...EMPTY_ALLOCATION,
      seats: {
        ...EMPTY_ALLOCATION.seats,
        leadMain: {
          models: [
            { model: "agy/main/gemini-4-neon", effort: "high" as const },
            { model: "xai/grok-unknown", effort: "medium" as const },
          ],
        },
        workerMain: {
          models: [{ model: "xai/grok-unknown", effort: "low" as const }],
        },
      },
    };
    const filtered = filterDefaultsToCatalogue(defaults, catalogue);
    expect(filtered.seats.leadMain?.models).toEqual([
      { model: "agy/gemini-4-neon", effort: "high" },
    ]);
    expect(filtered.seats.workerMain?.models).toEqual([
      { model: "agy/gemini-4-neon", effort: null },
    ]);

    const rec = filterRecommendedToCatalogue(
      {
        ...Object.fromEntries(
          Object.keys(EMPTY_ALLOCATION.seats).map((key) => [key, []]),
        ),
        leadMain: [{ model: "agy/main/gemini-4-neon", effort: "xhigh" }],
      } as never,
      catalogue,
    );
    expect(rec?.leadMain).toEqual([{ model: "agy/gemini-4-neon", effort: "xhigh" }]);
  });

  it("handles seat inheritance, mutations, matching, and summaries", () => {
    const defaults = {
      ...EMPTY_ALLOCATION,
      seats: {
        ...EMPTY_ALLOCATION.seats,
        leadMain: { models: [{ model: "agy/gemini-4-neon", effort: "high" as const }] },
      },
    };
    expect(seatSource(EMPTY_ALLOCATION, "owner")).toBe("leadMain");
    expect(seatLists(EMPTY_ALLOCATION, defaults, "owner").models).toHaveLength(1);

    let seat = addSeatModel({ models: [] }, { model: "agy/gemini-4-neon", effort: "high" });
    seat = addSeatModel(seat, { model: "agy/main/gemini-4-neon", effort: "low" });
    expect(seat.models).toHaveLength(1);
    seat = setSeatModelEffort(seat, "agy/gemini-4-neon", "xhigh");
    expect(seat.models[0]?.effort).toBe("xhigh");
    expect(seatsMatch(seat, { models: [{ model: "agy/main/gemini-4-neon", effort: "xhigh" }] })).toBe(true);
    expect(seatSummary(seat, (s) => resolveAllocationModelName(s, catalogue))).toBe("Gemini 4 Neon");
    expect(removeSeatModel(seat, "agy/gemini-4-neon").models).toEqual([]);

    const updated = withSeat(EMPTY_ALLOCATION, "leadMain", seat);
    expect(updated.seats.leadMain).toEqual(seat);
  });

  it("splits notes and exception rules and formats rule summaries", () => {
    const withNote = addNote(EMPTY_ALLOCATION, "  Prefer fast models for tests  ");
    const full = {
      ...withNote,
      rules: [
        ...withNote.rules,
        { kind: "fixed" as const, work: "Design", model: "agy/gemini-4-neon", effort: "high" as const },
        { kind: "approval" as const, models: ["anthropic/claude-opus-5-5"] },
      ],
    };
    const { notes, exceptionRules } = splitNotesAndRules(full.rules);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.rule.text).toBe("Prefer fast models for tests");
    expect(exceptionRules).toHaveLength(2);
    expect(
      ruleSummary(
        exceptionRules[0]!.rule,
        (s) => resolveAllocationModelName(s, catalogue),
        (e) => e.toUpperCase(),
      ),
    ).toBe("Gemini 4 Neon · HIGH");
    expect(replaceRule(full, 0, null).rules).toHaveLength(2);
    expect(defaultsUpdateImpact({ targets: { allocation: true, dream: false } })).toContain(
      "model lists",
    );
    expect(defaultsUpdateImpact({ targets: { allocation: false, dream: true } })).toContain(
      "Dream",
    );
    expect(defaultsUpdateImpact({ targets: { allocation: true, dream: true } })).toContain(
      "and",
    );
  });

  it("groups catalogue by provider and extracts model effort levels", () => {
    const grouped = groupCatalogueByProvider(catalogue);
    expect(grouped.map((g) => g.label)).toContain("Antigravity");
    expect(effortChoicesForModel("agy/gemini-4-neon", catalogue).map((o) => o.id)).toEqual([
      "low",
      "high",
      "xhigh",
    ]);
    expect(effortChoicesForModel("openai-codex/gpt-6.2-sol", catalogue)).toEqual([]);
    expect(effortChoicesForModel("unknown/model", catalogue).length).toBeGreaterThan(0);
  });

  it("manages title model ladders and languages", () => {
    const ladder = filterDefaultTitleLadder(
      [
        { model: "agy/main/gemini-4-neon", reasoning: "low" },
        { model: "missing/model", reasoning: null },
      ],
      catalogue,
    );
    expect(ladder).toEqual([{ model: "agy/gemini-4-neon", reasoning: "low" }]);

    const added = addTitleModel(ladder, "openai-codex/gpt-6.2-sol", "medium");
    expect(added).toHaveLength(2);
    expect(addTitleModel(added, "agy/main/gemini-4-neon")).toHaveLength(2);
    const moved = moveTitleModel(added, 1, "up");
    expect(moved[0]?.model).toBe("openai-codex/gpt-6.2-sol");
    const edited = setTitleModelReasoning(moved, 0, null);
    expect(serializeTitleModelsPayload(edited)).toEqual([
      { model: "openai-codex/gpt-6.2-sol" },
      { model: "agy/gemini-4-neon", reasoning: "low" },
    ]);
    expect(removeTitleModel(edited, 0)).toHaveLength(1);

    expect(titleLanguageLabel(null)).toBe("Auto");
    expect(titleLanguageLabel("ko")).toBe("한국어");
    expect(titleLanguageChoices("pt-BR").some((c) => c.value === "pt-BR")).toBe(true);
  });

  it("calls the paired Mac /rubato/models and /rubato/memory routes with expected payloads", async () => {
    await fetchAgentAllocationStatus(envId);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/models",
      "allocation-status",
      {},
      expect.objectContaining({ waitForConnectionMs: 15_000 }),
    );

    await updateAgentAllocation(envId, EMPTY_ALLOCATION);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/models",
      "allocation-update",
      { seats: EMPTY_ALLOCATION.seats, rules: [], considerQuota: false },
      expect.any(Object),
    );

    await adoptAllocationDefaults(envId);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/models",
      "allocation-update",
      { adoptDefaults: true },
      expect.any(Object),
    );

    await dismissAllocationDefaultsUpdate(envId);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/models",
      "allocation-update",
      { dismissDefaultsUpdate: true },
      expect.any(Object),
    );

    await fetchTitleModelsStatus(envId);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/memory",
      "title-models",
      {},
      expect.any(Object),
    );

    await saveTitleModels(envId, [{ model: "agy/gemini-4-neon", reasoning: "low" }]);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/memory",
      "config",
      { titleModels: [{ model: "agy/gemini-4-neon", reasoning: "low" }] },
      expect.any(Object),
    );

    await saveTitleModels(envId, null);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/memory",
      "config",
      { titleModels: null },
      expect.any(Object),
    );

    await saveTitleLanguage(envId, AUTO_LANGUAGE);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/memory",
      "config",
      { language: null },
      expect.any(Object),
    );

    await saveTitleLanguage(envId, "ko");
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/memory",
      "config",
      { language: "ko" },
      expect.any(Object),
    );
  });
});
