/**
 * Rubato: the composer's model picker shows each Antigravity login once. One T3 Antigravity
 * instance pairs one agy agent with one Google login, so a login with the lead and Helena is two
 * instances; the picker's rail shows the login, and the agents on it are a choice above its
 * models. Logins are grouped as the provider settings group them (shared rubatoAgyAccounts.ts),
 * and the rail order is persisted in ServerSettings so desktop and phone match.
 */
import type { EnvironmentId, ProviderDriverKind, ProviderInstanceId, ServerSettings } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useCallback, useMemo } from "react";

import { agyPickerAccounts } from "@t3tools/shared/rubatoAgyAccounts";
import { orderPickerItems } from "@t3tools/shared/rubatoAccountPrefs";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

type Instances = Parameters<typeof agyPickerAccounts>[0];
const LOCAL_AGY_AGENT = "RUBATO_LOCAL_AGY_AGENT";

const noSettingsAtom = Atom.make<ServerSettings | null>(null);

/**
 * Returns local-AGY `antigravity` instance IDs that should be omitted from the model picker
 * because Rubato (`rubato-pi`) already exposes unified `agy/*` models for them.
 *
 * Legacy `antigravity` threads (`lockedProvider === "antigravity"` or an active selection on an
 * `antigravity` instance, e.g. a stopped legacy thread) keep all Antigravity instances visible so
 * existing conversations remain fully readable and continuable.
 */
export function hiddenUnifiedAgyInstances(input: {
  readonly instances: Instances | undefined;
  readonly instanceEntries: ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly driverKind: ProviderDriverKind }>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<{ readonly slug: string }>>;
  readonly lockedProvider: ProviderDriverKind | null;
  readonly activeInstanceId?: ProviderInstanceId | null | undefined;
}): ReadonlySet<ProviderInstanceId> {
  const activeDriver = input.activeInstanceId
    ? (input.instanceEntries.find((entry) => entry.instanceId === input.activeInstanceId)?.driverKind ??
      (input.instances?.[input.activeInstanceId]?.driver as ProviderDriverKind | undefined))
    : undefined;
  if (input.lockedProvider === "antigravity" || activeDriver === "antigravity") return new Set();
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
    const hasLocalAgent = cfg?.environment?.some(
      (item) => item.name === LOCAL_AGY_AGENT && typeof item.value === "string" && item.value.trim().length > 0,
    );
    if (hasLocalAgent) hidden.add(entry.instanceId);
  }
  return hidden;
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
