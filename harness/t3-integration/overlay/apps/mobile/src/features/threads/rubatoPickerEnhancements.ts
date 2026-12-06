// Rubato: mobile model picker enhancements — persistent section fold states across threads/opens,
// and a top Favorites section mirroring desktop's favorites view.
import type { ModelSelection, ProviderInstanceId, ServerSettings } from "@t3tools/contracts";
import {
  findUnifiedRubatoPiProvider,
  isLocalAgyInstanceConfig,
  normalizeUnifiedAgyFavorites,
  normalizeUnifiedAgySelection,
  unifiedAgyFavoriteToggleChanges,
  type UnifiedAgyFavoriteLike,
  type UnifiedAgyProviderLike,
} from "@t3tools/shared/rubatoAgyAccounts";

import type { ModelOption, ProviderGroup } from "../../lib/modelOptions";
import { agyLoginGroups } from "./rubatoAgyLoginGroups";

type MobileServerConfigLike = {
  readonly providers: ReadonlyArray<UnifiedAgyProviderLike>;
  readonly settings?: {
    readonly providerInstances?: ServerSettings["providerInstances"] | undefined;
    readonly rubatoAccountNames?: Readonly<Record<string, string>> | undefined;
  } | undefined;
} | null | undefined;

/** Maps a legacy local-AGY mobile `ModelSelection` onto its unified `rubato-pi` `agy/<alias>/<model>` route. */
export function normalizeMobileLegacyAgySelection<T extends ModelSelection | null | undefined>(
  selection: T,
  config: MobileServerConfigLike,
): T {
  if (!selection || !config) return selection;
  return normalizeUnifiedAgySelection(selection, {
    instances: config.settings?.providerInstances as Parameters<typeof normalizeUnifiedAgySelection>[1]["instances"],
    accountNames: config.settings?.rubatoAccountNames,
    providers: config.providers,
  });
}

/** Whether `instanceId` is a local-AGY `antigravity` instance that should migrate to `rubato-pi` instead of locking. */
export function isMobileLegacyLocalAgyMigrating(
  instanceId: string | null | undefined,
  config: MobileServerConfigLike,
): boolean {
  if (!instanceId || !config) return false;
  const instances = config.settings?.providerInstances as
    | Readonly<Record<string, Parameters<typeof isLocalAgyInstanceConfig>[0]>>
    | undefined;
  return (
    isLocalAgyInstanceConfig(instances?.[instanceId]) &&
    findUnifiedRubatoPiProvider(config.providers) !== null
  );
}

/** Maps saved legacy local-AGY favorites onto unified `rubato-pi` `agy/*` favorites (deduplicated). */
export function normalizeMobileFavorites<T extends UnifiedAgyFavoriteLike>(
  favorites: ReadonlyArray<T>,
  config: MobileServerConfigLike,
): ReadonlyArray<T> {
  if (!config) return favorites;
  return normalizeUnifiedAgyFavorites(favorites, {
    instances: config.settings?.providerInstances as Parameters<typeof normalizeUnifiedAgyFavorites>[1]["instances"],
    accountNames: config.settings?.rubatoAccountNames,
    providers: config.providers,
  });
}

/** Computes `setModelFavorites` patch items for toggling a star without leaving legacy AGY ghost entries. */
export function mobileFavoriteToggleChanges(
  rawFavorites: ReadonlyArray<UnifiedAgyFavoriteLike>,
  option: Pick<ModelOption, "selection">,
  config: MobileServerConfigLike,
): {
  readonly nextFavorite: boolean;
  readonly changes: ReadonlyArray<{
    readonly provider: ProviderInstanceId;
    readonly model: string;
    readonly favorite: boolean;
  }>;
} {
  const result = unifiedAgyFavoriteToggleChanges(
    rawFavorites,
    option.selection.instanceId,
    option.selection.model,
    {
      instances: config?.settings?.providerInstances as Parameters<typeof unifiedAgyFavoriteToggleChanges>[3]["instances"],
      accountNames: config?.settings?.rubatoAccountNames,
      providers: config?.providers,
    },
  );
  return {
    nextFavorite: result.nextFavorite,
    changes: result.changes.map((entry) => ({
      provider: entry.provider as ProviderInstanceId,
      model: entry.model,
      favorite: entry.favorite,
    })),
  };
}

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
