/**
 * Rubato: the composer's model picker shows each Antigravity login once. One T3 Antigravity
 * instance pairs one agy agent with one Google login, so a login with the lead and Helena is two
 * instances; the picker's rail shows the login, and the agents on it are a choice above its
 * models. Logins are grouped as the provider settings group them (shared rubatoAgyAccounts.ts),
 * and the rail order is persisted in ServerSettings so desktop and phone match.
 */
import type {
  EnvironmentId,
  ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProvider,
  ServerSettings,
} from "@t3tools/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Atom } from "effect/reactivity";
import { use, useCallback, useMemo, useRef } from "react";

import {
  agyPickerAccounts,
  findUnifiedRubatoPiProvider,
  isLocalAgyInstanceConfig,
  normalizeUnifiedAgyFavorites,
  normalizeUnifiedAgySelection,
  unifiedAgyFavoriteToggleChanges,
  type UnifiedAgyFavoriteLike,
  type UnifiedAgyModelLike,
  type UnifiedAgyProviderLike,
} from "@t3tools/shared/rubatoAgyAccounts";
import { orderPickerItems } from "@t3tools/shared/rubatoAccountPrefs";

import { useUpdateEnvironmentModelPreferences } from "~/hooks/useSettings";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

type Instances = Parameters<typeof agyPickerAccounts>[0];
type WebSettingsLike = {
  readonly providerInstances?: Instances | undefined;
  readonly rubatoAccountNames?: Readonly<Record<string, string>> | undefined;
};

const noSettingsAtom = Atom.make<ServerSettings | null>(null);

/**
 * Returns local-AGY `antigravity` instance IDs that should be omitted from the model picker
 * because Rubato (`rubato-pi`) already exposes unified `agy/*` models for them.
 *
 * Local-AGY instances are hidden unconditionally across draft, Pi, and legacy `antigravity`
 * threads (search, favorites, rail, and list); legacy threads auto-migrate onto `rubato-pi` via
 * cross-provider handoff while non-local Antigravity instances remain untouched.
 */
export function hiddenUnifiedAgyInstances(input: {
  readonly instances: Instances | undefined;
  readonly instanceEntries: ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly driverKind: ProviderDriverKind }>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<{ readonly slug: string }>>;
  readonly lockedProvider?: ProviderDriverKind | null | undefined;
  readonly activeInstanceId?: ProviderInstanceId | null | undefined;
}): ReadonlySet<ProviderInstanceId> {
  const rubatoHasUnifiedAgy = input.instanceEntries.some(
    (entry) =>
      entry.driverKind === "rubato-pi" &&
      (input.modelOptionsByInstance.get(entry.instanceId) ?? []).some((model) =>
        model.slug.startsWith("agy/"),
      ),
  );
  if (!rubatoHasUnifiedAgy) return new Set();
  const hidden = new Set<ProviderInstanceId>();
  for (const entry of input.instanceEntries) {
    if (entry.driverKind !== "antigravity") continue;
    const cfg = input.instances?.[entry.instanceId];
    if (isLocalAgyInstanceConfig(cfg)) hidden.add(entry.instanceId);
  }
  return hidden;
}

function providersFromPickerEntries(
  instanceEntries: ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly driverKind: ProviderDriverKind }>,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<UnifiedAgyModelLike>>,
): ReadonlyArray<UnifiedAgyProviderLike> {
  return instanceEntries.map((entry) => ({
    instanceId: entry.instanceId,
    driverKind: entry.driverKind,
    models: modelOptionsByInstance.get(entry.instanceId) ?? [],
  }));
}

/** Maps a legacy local-AGY `ModelSelection` onto its unified `rubato-pi` `agy/<alias>/<model>` route. */
export function normalizeWebLegacyAgySelection<T extends ModelSelection | null | undefined>(
  selection: T,
  providers: ReadonlyArray<ServerProvider>,
  settings: WebSettingsLike | null | undefined,
): T {
  return normalizeUnifiedAgySelection(selection, {
    instances: settings?.providerInstances,
    accountNames: settings?.rubatoAccountNames,
    providers,
  });
}

/** Whether `instanceId` is a local-AGY `antigravity` instance that should migrate to `rubato-pi` instead of locking. */
export function isWebLegacyLocalAgyMigrating(
  instanceId: ProviderInstanceId | string | null | undefined,
  providers: ReadonlyArray<ServerProvider>,
  settings: WebSettingsLike | null | undefined,
): boolean {
  if (!instanceId) return false;
  return (
    isLocalAgyInstanceConfig(settings?.providerInstances?.[instanceId]) &&
    findUnifiedRubatoPiProvider(providers) !== null
  );
}

/** Omits local-AGY `antigravity` providers from the composer catalog once `rubato-pi` exposes `agy/*` models. */
export function filterWebVisibleComposerProviders(
  providers: ReadonlyArray<ServerProvider>,
  settings: WebSettingsLike | null | undefined,
): ReadonlyArray<ServerProvider> {
  if (findUnifiedRubatoPiProvider(providers) === null) return providers;
  return providers.filter((provider) => {
    if (provider.driver !== "antigravity") return true;
    return !isLocalAgyInstanceConfig(settings?.providerInstances?.[provider.instanceId]);
  });
}

export function useHiddenUnifiedAgyInstances(
  environmentId: EnvironmentId | null,
  instanceEntries: ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly driverKind: ProviderDriverKind }>,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<{ readonly slug: string }>>,
  lockedProvider: ProviderDriverKind | null,
  activeInstanceId?: ProviderInstanceId | null,
): ReadonlySet<ProviderInstanceId> {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettingsAtom,
  );
  return useMemo(
    () =>
      hiddenUnifiedAgyInstances({
        instances: settings?.providerInstances as Instances | undefined,
        instanceEntries,
        modelOptionsByInstance,
        lockedProvider,
        activeInstanceId,
      }),
    [settings?.providerInstances, instanceEntries, modelOptionsByInstance, lockedProvider, activeInstanceId],
  );
}

/** Maps saved legacy local-AGY favorites onto unified `rubato-pi` `agy/*` entries (deduplicated). */
export function useNormalizedUnifiedAgyFavorites<T extends UnifiedAgyFavoriteLike>(
  environmentId: EnvironmentId | null,
  rawFavorites: ReadonlyArray<T>,
  instanceEntries: ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly driverKind: ProviderDriverKind }>,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<UnifiedAgyModelLike>>,
): ReadonlyArray<T> {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettingsAtom,
  );
  return useMemo(
    () =>
      normalizeUnifiedAgyFavorites(rawFavorites, {
        instances: settings?.providerInstances as Instances | undefined,
        accountNames: settings?.rubatoAccountNames,
        providers: providersFromPickerEntries(instanceEntries, modelOptionsByInstance),
      }),
    [
      rawFavorites,
      settings?.providerInstances,
      settings?.rubatoAccountNames,
      instanceEntries,
      modelOptionsByInstance,
    ],
  );
}

/**
 * Toggles a favorite star in `ModelPickerContent`, removing any legacy local-AGY favorite entries
 * that mapped to the toggled unified `rubato-pi` `agy/*` model so unstarring leaves no ghost entry.
 */
export function useUnifiedAgyToggleFavorite(
  environmentId: EnvironmentId | null,
  rawFavorites: ReadonlyArray<{ readonly provider: ProviderInstanceId; readonly model: string }>,
  instanceEntries: ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly driverKind: ProviderDriverKind }>,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<UnifiedAgyModelLike>>,
) {
  const registry = use(RegistryContext);
  const pendingFavorites = useRef(
    new Map<string, { favorite: boolean; settings: ServerSettings; pending: boolean }>(),
  );
  const save = useUpdateEnvironmentModelPreferences(environmentId);
  return async (provider: ProviderInstanceId, model: string) => {
    if (!environmentId) return;
    const settingsAtom = serverEnvironment.settingsValueAtom(environmentId);
    const currentSettings = registry.get(settingsAtom);
    if (!currentSettings) return;
    const providers = providersFromPickerEntries(instanceEntries, modelOptionsByInstance);
    const key = JSON.stringify([environmentId, provider, model]);
    const previous = pendingFavorites.current.get(key);
    const { nextFavorite: computedNext, changes } = unifiedAgyFavoriteToggleChanges(
      currentSettings.favorites ?? rawFavorites,
      provider,
      model,
      {
        instances: currentSettings.providerInstances as Instances | undefined,
        accountNames: currentSettings.rubatoAccountNames,
        providers,
      },
    );
    const desiredFavorite =
      previous && (previous.pending || previous.settings.favorites === currentSettings.favorites)
        ? !previous.favorite
        : computedNext;
    const setModelFavorites = (
      desiredFavorite
        ? [{ provider, model, favorite: true }]
        : !computedNext
          ? changes
          : [{ provider, model, favorite: false }]
    ).map((entry) => ({
      provider: entry.provider as ProviderInstanceId,
      model: entry.model,
      favorite: entry.favorite,
    }));
    const pending = {
      favorite: desiredFavorite,
      settings: currentSettings,
      pending: true,
    };
    pendingFavorites.current.set(key, pending);
    const result = await save({ setModelFavorites });
    if (
      result &&
      AsyncResult.isSuccess(result) &&
      registry.get(settingsAtom)?.favorites === currentSettings.favorites
    ) {
      pending.pending = false;
    }
    if (pending.pending && pendingFavorites.current.get(key) === pending) {
      if (
        previous &&
        !previous.pending &&
        registry.get(settingsAtom)?.favorites === previous.settings.favorites
      ) {
        pendingFavorites.current.set(key, previous);
      } else {
        pendingFavorites.current.delete(key);
      }
    }
  };
}
export function useAgyPickerAccounts(environmentId: EnvironmentId | null, shownIds: ReadonlyArray<string>) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettingsAtom,
  );
  const key = shownIds.join("\n");
  return useMemo(
    () =>
      agyPickerAccounts(
        settings?.providerInstances as Instances | undefined,
        key ? key.split("\n") : [],
        settings?.rubatoAccountNames,
      ),
    [settings?.providerInstances, settings?.rubatoAccountNames, key],
  );
}

export function useRubatoPickerOrder(environmentId: EnvironmentId | null) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noSettingsAtom,
  );
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "model picker order update",
    reportFailure: false,
  });
  const order = settings?.rubatoPickerOrder;
  const arrange = useCallback(
    <T extends { readonly instanceId: string }>(entries: ReadonlyArray<T>): T[] =>
      orderPickerItems(entries, order, (entry) => entry.instanceId),
    [order],
  );
  const saveOrder = useCallback(
    (nextOrder: ReadonlyArray<string>) => {
      if (!environmentId) return;
      void update({ environmentId, input: { patch: { rubatoPickerOrder: [...nextOrder] } } });
    },
    [environmentId, update],
  );
  return { order, arrange, saveOrder };
}
