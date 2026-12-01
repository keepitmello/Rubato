import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ModelOption, ProviderGroup } from "../../lib/modelOptions";
import {
  collectFavoriteModels,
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
