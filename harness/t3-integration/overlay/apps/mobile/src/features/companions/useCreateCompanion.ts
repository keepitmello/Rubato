// Making a new companion from the phone (intent companion-manage). Making one is rare, so it is a
// small "+" beside the gear in the Companions tab's header (mobile/navbar-edits.mjs), not a row in
// the list (user 7ee05fb0). It makes the companion on the Mac and opens its first conversation.
import { CommonActions, useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { companionModelAccounts, type CompanionModelSelection } from "@t3tools/shared/rubatoCompanionModelChoice";
import { useEffect, useRef, useState } from "react";
import { ActionSheetIOS, Alert, Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { useEnvironments } from "../../state/environments";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { createCompanion } from "./companionsStore";
import { copy } from "./copy";

type Choice = { readonly text: string; readonly onPress: () => void };

function choose(title: string, choices: readonly Choice[]) {
  if (Platform.OS === "ios" && !Platform.isPad) {
    ActionSheetIOS.showActionSheetWithOptions(
      { title, options: [...choices.map(item => item.text), copy.cancel], cancelButtonIndex: choices.length },
      index => choices[index]?.onPress(),
    );
  } else {
    // Android's native Alert silently discards all buttons after the third.
    Dialog.choose(title, choices);
  }
}

function pickModel(accounts: ReturnType<typeof companionModelAccounts>, submit: (model: CompanionModelSelection | null) => void) {
  if (!accounts.length) return submit(null);
  choose(copy.companionModelTitle, [
    { text: copy.rubatoDefault, onPress: () => submit(null) },
    ...accounts.map(account => ({
      text: `Gemini · ${account.label}`,
      onPress: () => choose(account.label, [...account.models]
        .sort((a, b) => Number(b.slug === account.defaultModel) - Number(a.slug === account.defaultModel))
        .map(model => ({
          text: model.slug === account.defaultModel ? `${model.name} · ${copy.modelDefault}` : model.name,
          onPress: () => submit({ instanceId: account.instanceId, model: model.slug }),
        }))),
    })),
  ]);
}

/** `available` while a Mac is paired; no room is created until a model is chosen. */
export function useCreateCompanion(): { readonly available: boolean; readonly creating: boolean; readonly label: string; readonly create: () => void } {
  const navigation = useNavigation();
  const { environments } = useEnvironments();
  const [request, setRequest] = useState<{ environmentId: EnvironmentId } | null>(null);
  const [creating, setCreating] = useState(false);
  const busy = useRef(false);
  const runtime = useRemoteEnvironmentRuntime(request?.environmentId ?? null);
  const handled = useRef<typeof request>(null);
  useEffect(() => {
    if (!request || handled.current === request) return;
    handled.current = request;
    setRequest(null);
    const { environmentId } = request;
    const config = runtime?.serverConfig;
    pickModel(companionModelAccounts(config?.providers ?? [], config?.settings.providerInstances), selection => {
      if (busy.current) return;
      busy.current = true;
      setCreating(true);
      void createCompanion(environmentId, selection)
        .then(({ id }) => navigation.dispatch(CommonActions.navigate("CompanionRoom", { companionId: id, environmentId })))
        .catch((cause: unknown) => {
          console.warn("[useCreateCompanion] create failed:", cause);
          Alert.alert(copy.createFailed, copy.retryHint);
        })
        .finally(() => { busy.current = false; setCreating(false); });
    });
  }, [request, runtime, navigation]);
  const create = () => {
    if (busy.current || !environments.length) return;
    if (environments.length === 1) setRequest({ environmentId: environments[0]!.environmentId });
    else choose(copy.pickMac, environments.map(({ label, environmentId }) => ({
      text: label, onPress: () => setRequest({ environmentId }),
    })));
  };
  return { available: environments.length > 0, creating, label: creating ? copy.creating : copy.newCompanion, create };
}
