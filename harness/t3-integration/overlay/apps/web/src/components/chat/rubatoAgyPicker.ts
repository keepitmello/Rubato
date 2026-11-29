/**
 * Rubato: the composer's model picker shows each Antigravity login once. One T3 Antigravity
 * instance pairs one agy agent with one Google login, so a login with the lead and Helena is two
 * instances; the picker's rail shows the login, and the agents on it are a choice above its
 * models. Logins are grouped as the provider settings group them (shared rubatoAgyAccounts.ts),
 * and the rail order is persisted in ServerSettings so desktop and phone match.
 */
import type { EnvironmentId, ServerSettings } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useCallback, useMemo } from "react";

import { agyPickerAccounts } from "@t3tools/shared/rubatoAgyAccounts";
import { orderPickerItems } from "@t3tools/shared/rubatoAccountPrefs";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

type Instances = Parameters<typeof agyPickerAccounts>[0];

const noSettingsAtom = Atom.make<ServerSettings | null>(null);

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
