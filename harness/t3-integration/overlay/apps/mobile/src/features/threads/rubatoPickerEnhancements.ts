// Rubato: mobile model picker enhancements — persistent section fold states across threads/opens,
// and a top Favorites section mirroring desktop's favorites view.
import type { ServerSettings } from "@t3tools/contracts";

import type { ModelOption, ProviderGroup } from "../../lib/modelOptions";
import { agyLoginGroups } from "./rubatoAgyLoginGroups";

export const FAVORITES_SECTION_KEY = "@favorites";

export type PickerSectionStates = Readonly<Record<string, boolean>>;

export function parsePickerSectionStates(value: unknown): PickerSectionStates | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const result: Record<string, boolean> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "boolean") {
      result[key] = entry;
      count += 1;
    }
  }
  return count > 0 ? result : undefined;
}

/**
 * Resolves whether a picker section is collapsed. Search and provider filters always expand;
 * otherwise an explicit saved fold state wins over the default (even across threads).
 */
export function resolveSectionCollapsed(input: {
  readonly key: string;
  readonly defaultExpanded: boolean;
  readonly isNarrowed: boolean;
  readonly savedStates: PickerSectionStates | undefined;
}): boolean {
  if (input.isNarrowed) return false;
  const saved = input.savedStates?.[input.key];
  if (typeof saved === "boolean") return saved;
  return !input.defaultExpanded;
}

/**
 * Collects every favorited model across all provider instances (including every agent on
 * multi-agent Antigravity logins) in desktop rail order, tagging each row's subtitle with
 * its provider/account label so favorites from different accounts stay distinguishable.
 */
export function collectFavoriteModels(input: {
  readonly groups: ReadonlyArray<ProviderGroup>;
  readonly favoriteKeys: ReadonlySet<string>;
  readonly instances: ServerSettings["providerInstances"] | undefined;
  readonly accountNames?: Readonly<Record<string, string>> | undefined;
  readonly pickerOrder?: ReadonlyArray<string> | undefined;
}): ReadonlyArray<ModelOption> {
  if (input.favoriteKeys.size === 0) return [];
  const flat = agyLoginGroups({
    groups: input.groups,
    instances: input.instances,
    accountNames: input.accountNames,
    pickerOrder: input.pickerOrder,
    picked: new Map(),
    displayedInstanceId: undefined,
    narrowed: true,
  }).groups;
  const models: Array<ModelOption> = [];
  const seen = new Set<string>();
  for (const group of flat) {
    for (const model of group.models) {
      if (!input.favoriteKeys.has(model.key) || seen.has(model.key)) continue;
      seen.add(model.key);
      const subtitle = model.subtitle
        ? `${group.providerLabel} · ${model.subtitle}`
        : group.providerLabel;
      models.push({ ...model, subtitle });
    }
  }
  return models;
}
