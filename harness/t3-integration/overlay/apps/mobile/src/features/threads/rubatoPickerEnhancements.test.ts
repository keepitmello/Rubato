import { ProviderInstanceId, type ServerConfig } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildModelOptions,
  resolveDefaultableModelSelection,
  resolveSelectableModelSelection,
  type ModelOption,
  type ProviderGroup,
} from "../../lib/modelOptions";
import {
  collectFavoriteModels,
  isMobileLegacyLocalAgyMigrating,
  mobileFavoriteToggleChanges,
  normalizeMobileFavorites,
  normalizeMobileLegacyAgySelection,
  parsePickerSectionStates,
  resolveSectionCollapsed,
} from "./rubatoPickerEnhancements";

const makeOption = (
  instanceId: string,
  driver: string,
  model: string,
  subtitle = "",
): ModelOption => ({
  key: `${instanceId}:${model}`,
  slug: model,
  label: model,
  subtitle,
  providerKey: instanceId,
  providerLabel: driver,
  providerDriver: driver,
  selection: {
    instanceId: ProviderInstanceId.make(instanceId),
    model,
  },
  capabilities: { optionDescriptors: [] },
  isLegacy: false,
  isDefault: false,
});

describe("parsePickerSectionStates", () => {
  it("keeps only boolean entries and drops invalid values", () => {
    expect(parsePickerSectionStates(null)).toBeUndefined();
    expect(parsePickerSectionStates([])).toBeUndefined();
    expect(parsePickerSectionStates({ a: "yes" })).toBeUndefined();
    expect(parsePickerSectionStates({ rubato: true, agy: false, bad: 1 })).toEqual({
      rubato: true,
      agy: false,
    });
  });
});

describe("resolveSectionCollapsed", () => {
  it("falls back to defaultExpanded when untouched", () => {
    expect(
      resolveSectionCollapsed({
        key: "rubato-pi",
        defaultExpanded: true,
        isNarrowed: false,
        savedStates: undefined,
      }),
    ).toBe(false);
    expect(
      resolveSectionCollapsed({
        key: "other",
        defaultExpanded: false,
        isNarrowed: false,
        savedStates: undefined,
      }),
    ).toBe(true);
  });

  it("preserves a saved fold state even when defaultExpanded changes across threads", () => {
    expect(
      resolveSectionCollapsed({
        key: "rubato-pi",
        defaultExpanded: true,
        isNarrowed: false,
        savedStates: { "rubato-pi": true },
      }),
    ).toBe(true);
    expect(
      resolveSectionCollapsed({
        key: "other",
        defaultExpanded: false,
        isNarrowed: false,
        savedStates: { other: false },
      }),
    ).toBe(false);
  });

  it("always expands while narrowed by search or filter", () => {
    expect(
      resolveSectionCollapsed({
        key: "rubato-pi",
        defaultExpanded: true,
        isNarrowed: true,
        savedStates: { "rubato-pi": true },
      }),
    ).toBe(false);
  });
});

describe("collectFavoriteModels", () => {
  it("collects favorites across providers and tags each with its provider label", () => {
    const rubatoModel = makeOption("rubato-pi", "rubato-pi", "claude-opus-4-6", "Anthropic");
    const agyModel = makeOption("antigravity", "antigravity", "gemini-4-neon");
    const groups: ReadonlyArray<ProviderGroup> = [
      { providerKey: "antigravity", providerLabel: "Antigravity", models: [agyModel] },
      { providerKey: "rubato-pi", providerLabel: "Rubato", models: [rubatoModel] },
    ];
    const favorites = collectFavoriteModels({
      groups,
      favoriteKeys: new Set([rubatoModel.key, agyModel.key]),
      instances: undefined,
    });
    expect(favorites.map((m) => m.key)).toEqual([rubatoModel.key, agyModel.key]);
    expect(favorites[0]?.subtitle).toBe("Rubato · Anthropic");
    expect(favorites[1]?.subtitle).toBe("Antigravity");
  });

  it("returns empty when there are no favorites", () => {
    const rubatoModel = makeOption("rubato-pi", "rubato-pi", "claude-opus-4-6");
    const groups: ReadonlyArray<ProviderGroup> = [
      { providerKey: "rubato-pi", providerLabel: "Rubato", models: [rubatoModel] },
    ];
    expect(
      collectFavoriteModels({
        groups,
        favoriteKeys: new Set(),
        instances: undefined,
      }),
    ).toEqual([]);
  });
});

describe("mobile legacy AGY migration & favorites normalization", () => {
  const config = {
    providers: [
      {
        instanceId: "rubato",
        driver: "rubato-pi",
        enabled: true,
        models: [
          { slug: "agy/main/gemini-4-neon" },
          { slug: "agy/sub/gemini-4-neon" },
        ],
      },
      {
        instanceId: "antigravity-plain",
        driver: "antigravity",
        enabled: true,
        models: [{ slug: "gemini-4-neon" }],
      },
    ],
    settings: {
      providerInstances: {
        rubato: { driver: "rubato-pi" },
        "agy-rubato-lead-sub2": {
          driver: "antigravity",
          displayName: "main",
          enabled: true,
          environment: [
            { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
            { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
          ],
        },
        "agy-rubato-lead-sub": {
          driver: "antigravity",
          displayName: "Antigravity [sub]",
          enabled: true,
          environment: [
            { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
            { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
          ],
        },
        "antigravity-plain": {
          driver: "antigravity",
          displayName: "Plain AGY",
          enabled: true,
          environment: [],
        },
      } as never,
      rubatoAccountNames: { "agy-rubato-lead-sub": "sub" },
    },
  };

  it("maps legacy local-AGY selections onto unified rubato-pi routes and unlocks migration", () => {
    expect(
      normalizeMobileLegacyAgySelection(
        {
          instanceId: ProviderInstanceId.make("agy-rubato-lead-sub2"),
          model: "gemini-4-neon",
          options: [{ id: "thought_level", value: "medium" }],
        },
        config,
      ),
    ).toEqual({
      instanceId: ProviderInstanceId.make("rubato"),
      model: "agy/main/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "medium" }],
    });
    expect(isMobileLegacyLocalAgyMigrating("agy-rubato-lead-sub2", config)).toBe(true);
    expect(isMobileLegacyLocalAgyMigrating("antigravity-plain", config)).toBe(false);
  });

  it("normalizes legacy AGY favorites, deduplicates them, and clears ghost entries on unstar", () => {
    const rawFavorites = [
      { provider: ProviderInstanceId.make("agy-rubato-lead-sub2"), model: "gemini-4-neon" },
      { provider: ProviderInstanceId.make("rubato"), model: "agy/main/gemini-4-neon" },
      { provider: ProviderInstanceId.make("agy-rubato-lead-sub"), model: "gemini-4-neon" },
    ];
    const normalized = normalizeMobileFavorites(rawFavorites, config);
    expect(normalized).toEqual([
      { provider: ProviderInstanceId.make("rubato"), model: "agy/main/gemini-4-neon" },
      { provider: ProviderInstanceId.make("rubato"), model: "agy/sub/gemini-4-neon" },
    ]);

    const unstar = mobileFavoriteToggleChanges(
      rawFavorites,
      makeOption("rubato", "rubato-pi", "agy/sub/gemini-4-neon"),
      config,
    );
    expect(unstar).toEqual({
      nextFavorite: false,
      changes: [
        { provider: ProviderInstanceId.make("rubato"), model: "agy/sub/gemini-4-neon", favorite: false },
        { provider: ProviderInstanceId.make("agy-rubato-lead-sub"), model: "gemini-4-neon", favorite: false },
      ],
    });
  });

  it("filters local-AGY options out of buildModelOptions and /model popover while keeping non-local Antigravity and unlocking legacy threads", () => {
    const effortCapabilities = {
      optionDescriptors: [{
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select" as const,
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
        ],
        currentValue: "high",
      }],
    };
    const fullConfig = {
      providers: [
        {
          instanceId: ProviderInstanceId.make("rubato"),
          driver: "rubato-pi",
          displayName: "Rubato",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [
            { slug: "agy/main/gemini-4-neon", name: "Neon 4", isDefault: true, capabilities: effortCapabilities },
            { slug: "agy/sub/gemini-4-neon", name: "Neon 4 [sub]", isDefault: false, capabilities: effortCapabilities },
          ],
        },
        {
          instanceId: ProviderInstanceId.make("agy-rubato-lead-sub2"),
          driver: "antigravity",
          displayName: "main",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", capabilities: { optionDescriptors: [] } }],
        },
        {
          instanceId: ProviderInstanceId.make("antigravity-plain"),
          driver: "antigravity",
          displayName: "Plain AGY",
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          models: [{ slug: "gemini-4-neon", name: "Gemini 4 Neon", capabilities: { optionDescriptors: [] } }],
        },
      ],
      settings: {
        providerInstances: config.settings.providerInstances,
        rubatoAccountNames: config.settings.rubatoAccountNames,
        providerModelPreferences: {},
        projects: {},
      },
    } as never;

    // Even when locked to a legacy local-AGY instance, buildModelOptions omits local-AGY and offers Rubato + non-local Antigravity.
    const options = buildModelOptions(
      fullConfig,
      {
        instanceId: ProviderInstanceId.make("agy-rubato-lead-sub2"),
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "medium" }],
      },
      ProviderInstanceId.make("agy-rubato-lead-sub2"),
      null,
    );
    expect(options.map((o) => o.key)).toEqual([
      "rubato:agy/main/gemini-4-neon",
      "rubato:agy/sub/gemini-4-neon",
      "antigravity-plain:gemini-4-neon",
    ]);

    // Saved default/sticky selections pointing at local-AGY resolve to unified rubato-pi.
    const legacyDefault = {
      instanceId: ProviderInstanceId.make("agy-rubato-lead-sub2"),
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "medium" }],
    };
    expect(resolveSelectableModelSelection(fullConfig, legacyDefault, null)).toEqual({
      instanceId: ProviderInstanceId.make("rubato"),
      model: "agy/main/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "medium" }],
    });
    expect(resolveDefaultableModelSelection(fullConfig, legacyDefault, null)).toEqual({
      instanceId: ProviderInstanceId.make("rubato"),
      model: "agy/main/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "medium" }],
    });
  });

  it("keeps a companion/scheduled AGY route's locked thought_level effort instead of falling back to High", () => {
    const neonCapabilities = {
      optionDescriptors: [{
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select" as const,
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
        ],
        currentValue: "high",
      }],
    };
    const routedConfig = {
      providers: [
        {
          instanceId: ProviderInstanceId.make("rubato"),
          driver: "rubato-pi",
          installed: true,
          enabled: true,
          auth: { status: "authenticated" },
          models: [
            { slug: "agy/main/gemini-4-neon", name: "Neon 4", subProvider: "agy", isDefault: false, capabilities: neonCapabilities },
          ],
        },
      ],
      settings: {
        providerInstances: {
          rubato: { driver: "rubato-pi", enabled: true },
        },
      },
    } as unknown as ServerConfig;

    const lockedLow = {
      instanceId: ProviderInstanceId.make("rubato"),
      model: "agy/main/gemini-4-neon",
      options: [{ id: "thought_level", value: "low" }],
    };
    const routedOptions = buildModelOptions(routedConfig, lockedLow, ProviderInstanceId.make("rubato"), null);
    const routed = routedOptions.find((o) => o.key === "rubato:agy/main/gemini-4-neon");
    expect(routed?.selection.options).toEqual([{ id: "thought_level", value: "low" }]);
    expect(routed?.capabilities?.optionDescriptors).toMatchObject([{
      id: "thought_level",
      currentValue: "low",
      options: [{ id: "low", label: "Low", isDefault: true }],
    }]);

    // Ordinary unified Pi-AGY threads without thought_level keep full selectable reasoningEffort.
    const ordinary = {
      instanceId: ProviderInstanceId.make("rubato"),
      model: "agy/main/gemini-4-neon",
      options: [{ id: "reasoningEffort", value: "medium" }],
    };
    const ordinaryOptions = buildModelOptions(routedConfig, ordinary, ProviderInstanceId.make("rubato"), null);
    const ordinaryOption = ordinaryOptions.find((o) => o.key === "rubato:agy/main/gemini-4-neon");
    expect(ordinaryOption?.selection.options).toEqual([{ id: "reasoningEffort", value: "medium" }]);
    expect(ordinaryOption?.capabilities?.optionDescriptors?.[0]?.id).toBe("reasoningEffort");
  });
});
