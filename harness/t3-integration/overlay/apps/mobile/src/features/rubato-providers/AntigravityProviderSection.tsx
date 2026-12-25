// Mobile Antigravity (Gemini / AGY) account list and Google sign-in flow.
// Account enable/disable, rename, remove, and slot creation mutate the paired Mac's
// `providerInstances` & `rubatoAccountNames`. Sign-in reuses T3's `serverEnvironment`
// providerAuth RPCs (including mobile-friendly callback URL paste).
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  ProviderInstanceId,
  type EnvironmentId,
  type ProviderAuthResponse,
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
  type ServerProvider,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  agyPickerTag,
  agySignInView,
  nextAgyAccountSlot,
  type AgyAccount,
} from "@t3tools/shared/rubatoAgyAccounts";
import { normalizeAccountName } from "@t3tools/shared/rubatoAccountPrefs";
import type { MenuAction } from "@react-native-menu/menu";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { m } from "../../i18n/messages";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  formatAgyAccountState,
  formatAgyRemoveMessage,
  useProviderCopy,
} from "./providerCopy";
import { rubatoAuth } from "./rubatoAuthClient";
import {
  agyBinaryPathOf,
  buildAgyIsolatedInstance,
  planAntigravityExitCleanup,
  shouldShowAccountTag,
  type AgyEntries,
} from "./rubatoProvidersLogic";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };

type MutateInstanceFn = (args: {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly patch: ServerSettingsPatch;
    readonly providerInstanceMutation: ProviderInstanceMutation;
  };
}) => Promise<AtomCommandResult<unknown, unknown>>;

type UpdateSettingsFn = (args: {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly patch: ServerSettingsPatch;
  };
}) => Promise<AtomCommandResult<unknown, unknown>>;

async function upsertAgyAccountEnabled(
  mutateInstance: MutateInstanceFn,
  environmentId: EnvironmentId,
  targets: ReadonlyArray<readonly [string, ProviderInstanceConfig]>,
  enabled: boolean,
): Promise<boolean> {
  try {
    for (const [instanceId, instance] of targets) {
      const result = await mutateInstance({
        environmentId,
        input: {
          patch: {},
          providerInstanceMutation: {
            operation: "upsert",
            instanceId: ProviderInstanceId.make(instanceId),
            instance: { ...instance, enabled },
          },
        },
      });
      if (result._tag !== "Success") return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function saveAgyAccountName(
  updateSettings: UpdateSettingsFn,
  mutateInstance: MutateInstanceFn,
  environmentId: EnvironmentId,
  entries: AgyEntries,
  account: AgyAccount,
  normalized: string | null,
): Promise<boolean> {
  try {
    await updateSettings({
      environmentId,
      input: { patch: { rubatoAccountNames: { [account.key]: normalized } } },
    });
    if (account.isolated && normalized) {
      const existing = entries.find(([id]) => id === account.key)?.[1];
      if (existing) {
        await mutateInstance({
          environmentId,
          input: {
            patch: {},
            providerInstanceMutation: {
              operation: "upsert",
              instanceId: ProviderInstanceId.make(account.key),
              instance: { ...existing, displayName: normalized },
            },
          },
        });
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function removeAgyAccountSlots(
  mutateInstance: MutateInstanceFn,
  environmentId: EnvironmentId,
  ids: ReadonlySet<string>,
): Promise<boolean> {
  try {
    for (const instanceId of ids) {
      const result = await mutateInstance({
        environmentId,
        input: {
          patch: {},
          providerInstanceMutation: {
            operation: "remove",
            instanceId: ProviderInstanceId.make(instanceId),
          },
        },
      });
      if (result._tag !== "Success") return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function createAgyAccountSlot(
  mutateInstance: MutateInstanceFn,
  environmentId: EnvironmentId,
  entries: AgyEntries,
  accountNames: Readonly<Record<string, string>> | undefined,
): Promise<string | null> {
  try {
    const slot = nextAgyAccountSlot(entries, accountNames);
    let binaryPath = agyBinaryPathOf(entries);
    if (!binaryPath) {
      const prepared = await rubatoAuth.prepareAgy(environmentId).catch(() => null);
      if (prepared?.agyBinaryPath) binaryPath = prepared.agyBinaryPath;
    }
    const instance = buildAgyIsolatedInstance({
      displayName: slot.defaultLabel,
      binaryPath,
    });
    const result = await mutateInstance({
      environmentId,
      input: {
        patch: {},
        providerInstanceMutation: {
          operation: "create",
          instanceId: ProviderInstanceId.make(slot.id),
          instance,
        },
      },
    });
    return result._tag === "Success" ? slot.id : null;
  } catch {
    return null;
  }
}

export interface AntigravityProviderSectionProps {
  readonly environmentId: EnvironmentId;
  readonly entries: AgyEntries;
  readonly accounts: ReadonlyArray<AgyAccount>;
  readonly liveById: ReadonlyMap<string, ServerProvider>;
  readonly accountNames: Readonly<Record<string, string>> | undefined;
  readonly onOpenSignIn: (instanceId: string, createdForSignIn: boolean) => void;
  readonly onChanged: () => void;
}

export function AntigravityProviderSection({
  environmentId,
  entries,
  accounts,
  liveById,
  accountNames,
  onOpenSignIn,
  onChanged,
}: AntigravityProviderSectionProps) {
  const { ko, t } = useProviderCopy();
  const mutateInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
    reportDefect: false,
  });

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickerNames = useMemo(
    () =>
      accounts.map((account) => accountNames?.[account.key]?.trim() || account.name || "Google account"),
    [accountNames, accounts],
  );

  const setAccountEnabled = useCallback(
    async (account: AgyAccount, enabled: boolean) => {
      const byId = new Map(entries);
      const targets = account.prompts
        .map((prompt) => [prompt.instanceId, byId.get(prompt.instanceId)] as const)
        .filter((entry): entry is readonly [string, ProviderInstanceConfig] => Boolean(entry[1]));
      if (targets.length === 0) return;
      setBusyKey(account.key);
      setError(null);
      const ok = await upsertAgyAccountEnabled(mutateInstance, environmentId, targets, enabled);
      if (ok) onChanged();
      else setError(t("Could not update provider setting."));
      setBusyKey(null);
    },
    [entries, environmentId, mutateInstance, onChanged, t],
  );

  const renameAccount = useCallback(
    (account: AgyAccount, currentName: string) => {
      Dialog.prompt({
        title: t("Rename account"),
        message: t("Leave blank to use the default name."),
        initialValue: currentName,
        placeholder: account.name ?? t("Google account"),
        confirmText: t("Save"),
        onConfirm: (rawValue) => {
          const normalized = normalizeAccountName(rawValue);
          setBusyKey(account.key);
          setError(null);
          void (async () => {
            const ok = await saveAgyAccountName(
              updateSettings,
              mutateInstance,
              environmentId,
              entries,
              account,
              normalized,
            );
            if (ok) onChanged();
            else setError(t("Could not rename the account."));
            setBusyKey(null);
          })();
        },
      });
    },
    [entries, environmentId, mutateInstance, onChanged, t, updateSettings],
  );

  const removeAccount = useCallback(
    (account: AgyAccount, displayName: string) => {
      if (!account.isolated) return;
      Dialog.confirm({
        title: t("Remove this account?"),
        message: formatAgyRemoveMessage(ko, displayName),
        confirmText: t("Remove"),
        destructive: true,
        onConfirm: () => {
          const ids = new Set([account.key, ...account.prompts.map((prompt) => prompt.instanceId)]);
          setBusyKey(account.key);
          setError(null);
          void (async () => {
            const ok = await removeAgyAccountSlots(mutateInstance, environmentId, ids);
            if (ok) onChanged();
            else setError(t("Could not remove the account."));
            setBusyKey(null);
          })();
        },
      });
    },
    [environmentId, ko, mutateInstance, onChanged, t],
  );

  const handleAddGoogleAccount = useCallback(async () => {
    if (creating) return;
    setCreating(true);
    setError(null);
    const createdId = await createAgyAccountSlot(
      mutateInstance,
      environmentId,
      entries,
      accountNames,
    );
    if (createdId !== null) onOpenSignIn(createdId, true);
    else setError(t("Could not start sign-in. Try again."));
    setCreating(false);
  }, [accountNames, creating, entries, environmentId, mutateInstance, onOpenSignIn, t]);

  return (
    <View className="gap-5">
      {error ? (
        <Text accessibilityRole="alert" textRole="footnote" className="px-2 text-danger-foreground">
          {error}
        </Text>
      ) : null}

      {accounts.length === 0 ? (
        <SettingsSection>
          <ListActionRow
            icon="plus"
            label={t("Add Google account")}
            loading={creating}
            onPress={() => void handleAddGoogleAccount()}
          />
        </SettingsSection>
      ) : (
        <SettingsSection title={t("Accounts")}>
          {accounts.map((account, index) => {
            const isolatedId = account.isolated ? account.key : null;
            const on = account.state !== "off";
            const defaultName = account.name ?? t("Google account");
            const customName = accountNames?.[account.key]?.trim();
            const name = customName || defaultName;
            const tag = agyPickerTag(account, customName, pickerNames);
            const needsSignIn = account.state === "signin" || account.state === "absent";
            const busy = busyKey === account.key;
            const live = isolatedId ? liveById.get(isolatedId) : undefined;
            const stateLabel = formatAgyAccountState(ko, account.state);
            const stateToneClass =
              account.state === "connected"
                ? "text-adaptive-emerald-700-300"
                : needsSignIn
                  ? "text-warning-foreground"
                  : "text-foreground-muted";

            const actions: MenuAction[] = [
              ...(isolatedId && on
                ? [
                    {
                      id: "signin",
                      title: needsSignIn ? t("Sign in") : t("Change Google account"),
                      image: "person.crop.circle",
                    } satisfies MenuAction,
                  ]
                : []),
              { id: "rename", title: t("Rename"), image: "pencil" },
              ...(isolatedId
                ? [
                    {
                      id: "remove",
                      title: t("Remove account"),
                      image: "trash",
                      attributes: { destructive: true },
                    } satisfies MenuAction,
                  ]
                : []),
            ];

            return (
              <View
                key={account.key}
                className="border-border-subtle px-4 py-3"
                style={index > 0 ? HAIRLINE_TOP : undefined}
              >
                <View className="flex-row items-center gap-3">
                  <View className="min-w-0 flex-1 gap-0.5">
                    <View className="flex-row flex-wrap items-center gap-1.5">
                      <Text textRole="body" className="text-foreground" numberOfLines={1}>
                        {name}
                      </Text>
                      {tag && shouldShowAccountTag(name, tag) ? (
                        <Text textRole="caption" className="text-foreground-muted">
                          [{tag}]
                        </Text>
                      ) : null}
                    </View>
                    <View className="flex-row flex-wrap items-center gap-1">
                      <Text textRole="footnote" className="text-foreground-muted">
                        {account.isolated ? t("Google account") : "Antigravity"}
                      </Text>
                      <Text textRole="footnote" className="text-foreground-muted">
                        ·
                      </Text>
                      <Text textRole="footnote" className={stateToneClass}>
                        {stateLabel}
                      </Text>
                      {live?.auth?.email ? (
                        <>
                          <Text textRole="footnote" className="text-foreground-muted">
                            ·
                          </Text>
                          <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                            {live.auth.email}
                          </Text>
                        </>
                      ) : null}
                    </View>
                  </View>

                  <ThemedSwitch
                    accessibilityLabel={name}
                    value={on}
                    disabled={busy}
                    onValueChange={(next) => void setAccountEnabled(account, next)}
                  />

                  {busy ? (
                    <View className="h-11 w-11 items-center justify-center">
                      <AppActivityIndicator colorClassName="accent-icon" />
                    </View>
                  ) : (
                    <Menu
                      accessible
                      accessibilityRole="button"
                      accessibilityLabel={t("Account actions")}
                      title={name}
                      actions={actions}
                      onPressAction={({ nativeEvent }) => {
                        if (nativeEvent.event === "signin" && isolatedId) {
                          onOpenSignIn(isolatedId, false);
                        } else if (nativeEvent.event === "rename") {
                          renameAccount(account, name);
                        } else if (nativeEvent.event === "remove") {
                          removeAccount(account, name);
                        }
                      }}
                    >
                      <ControlPill icon="ellipsis" accessibilityLabel={t("Account actions")} />
                    </Menu>
                  )}
                </View>

                {isolatedId && on && needsSignIn ? (
                  <View className="pt-2.5">
                    <Button
                      label={t("Sign in")}
                      size="compact"
                      tone="primary"
                      onPress={() => onOpenSignIn(isolatedId, false)}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}

          <View className="border-border-subtle" style={HAIRLINE_TOP}>
            <ListActionRow
              icon="plus"
              label={t("Add Google account")}
              loading={creating}
              onPress={() => void handleAddGoogleAccount()}
            />
          </View>
        </SettingsSection>
      )}
    </View>
  );
}

export interface AntigravitySignInViewProps {
  readonly environmentId: EnvironmentId;
  readonly instanceId: string;
  readonly live: ServerProvider | undefined;
  readonly createdForSignIn: boolean;
  readonly onConnected: () => void;
  readonly onCancel: () => void;
}

export function AntigravitySignInView({
  environmentId,
  instanceId,
  live,
  createdForSignIn,
  onConnected,
  onCancel,
}: AntigravitySignInViewProps) {
  const { t } = useProviderCopy();
  const typedId = ProviderInstanceId.make(instanceId);
  const target = useMemo(
    () => ({ environmentId, input: { instanceId: typedId } }),
    [environmentId, typedId],
  );
  const auth = useEnvironmentQuery(serverEnvironment.providerAuthState(target));
  const cmdOptions = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, cmdOptions);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, cmdOptions);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, cmdOptions);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, cmdOptions);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, cmdOptions);
  const mutateInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, cmdOptions);

  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [draft, setDraft] = useState<{ readonly id: string; readonly values: Readonly<Record<string, string>> }>({
    id: "",
    values: {},
  });
  const completedRef = useRef(false);
  const autoStartedRef = useRef(false);
  const exitHandledRef = useRef(false);
  const latestExitInputRef = useRef({
    active: false,
    flowId: null as string | null,
    authenticated: false,
  });

  const state = auth.data;
  const interaction = state?.interaction;
  const draftId = `${state?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const values = draft.id === draftId ? draft.values : {};
  const active =
    state?.phase === "starting" || state?.phase === "waiting" || state?.phase === "verifying";
  const effectiveLive = live ? agySignInView({ state: "signin" }, live) : undefined;
  const authenticated = Boolean(
    live && (live.auth?.status === "authenticated" || live.status === "ready"),
  );
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : state?.authorizationUrl;
  const showCallback =
    Boolean(url) && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction);

  const run = useCallback(
    async (command: () => Promise<AtomCommandResult<unknown, unknown>>) => {
      if (pendingRef.current) return false;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      const result = await command();
      pendingRef.current = false;
      setPending(false);
      if (result._tag === "Success") return true;
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : t("Could not start sign-in. Try again."),
        );
      }
      return false;
    },
    [t],
  );

  const send = (response: ProviderAuthResponse) => {
    const flowId = state?.flowId;
    if (!flowId || !interaction) return Promise.resolve(false);
    return run(() =>
      respond({
        environmentId,
        input: {
          instanceId: typedId,
          flowId,
          interactionId: interaction.id,
          response,
        },
      }),
    );
  };

  useEffect(() => {
    latestExitInputRef.current = {
      active,
      flowId: state?.flowId ?? null,
      authenticated,
    };
  }, [active, authenticated, state?.flowId]);

  // Defense-in-depth unmount cleanup: cancels any active auth flow and removes an
  // unauthenticated provisional slot if the view ever unmounts without explicit Cancel/Done.
  useEffect(() => {
    return () => {
      if (exitHandledRef.current) return;
      exitHandledRef.current = true;
      const snapshot = latestExitInputRef.current;
      const plan = planAntigravityExitCleanup({
        active: snapshot.active,
        flowId: snapshot.flowId,
        createdForSignIn,
        authenticated: snapshot.authenticated,
        completed: completedRef.current,
      });
      if (plan.cancelFlowId) {
        void cancel({
          environmentId,
          input: { instanceId: typedId, flowId: plan.cancelFlowId },
        }).catch(() => undefined);
      }
      if (plan.removeProvisionalSlot) {
        void mutateInstance({
          environmentId,
          input: {
            patch: {},
            providerInstanceMutation: { operation: "remove", instanceId: typedId },
          },
        }).catch(() => undefined);
      }
    };
  }, [cancel, createdForSignIn, environmentId, mutateInstance, typedId]);

  // Auto-start sign-in once the live slot is ready and installed.
  useEffect(() => {
    if (autoStartedRef.current || !live || !live.installed || active || state === undefined) return;
    if (createdForSignIn && authenticated) return;
    autoStartedRef.current = true;
    void run(() => start(target));
  }, [active, authenticated, createdForSignIn, live, run, start, state, target]);

  // Complete automatically once a newly created slot finishes authentication.
  useEffect(() => {
    if (!createdForSignIn || !authenticated || completedRef.current) return;
    completedRef.current = true;
    exitHandledRef.current = true;
    onConnected();
  }, [authenticated, createdForSignIn, onConnected]);

  // Complete when an existing slot finishes a sign-in flow.
  useEffect(() => {
    if (createdForSignIn || state?.phase !== "succeeded" || completedRef.current) return;
    completedRef.current = true;
    exitHandledRef.current = true;
    onConnected();
  }, [createdForSignIn, onConnected, state?.phase]);

  const handleCancel = async () => {
    exitHandledRef.current = true;
    const plan = planAntigravityExitCleanup({
      active,
      flowId: state?.flowId ?? null,
      createdForSignIn,
      authenticated,
      completed: completedRef.current,
    });
    if (plan.cancelFlowId) {
      await cancel({
        environmentId,
        input: { instanceId: typedId, flowId: plan.cancelFlowId },
      }).catch(() => undefined);
    }
    if (plan.removeProvisionalSlot) {
      await mutateInstance({
        environmentId,
        input: {
          patch: {},
          providerInstanceMutation: { operation: "remove", instanceId: typedId },
        },
      }).catch(() => undefined);
    }
    onCancel();
  };

  const handleDone = () => {
    exitHandledRef.current = true;
    onConnected();
  };

  const handlePasteCallback = useCallback(async () => {
    try {
      const text = await Clipboard.getStringAsync();
      if (text) {
        setDraft({ id: draftId, values: { ...values, callback: text } });
      }
    } catch {
      setError(t("Could not read clipboard."));
    }
  }, [draftId, t, values]);

  if (!live) {
    return (
      <View className="gap-4">
        <SettingsSection>
          <View className="flex-row items-center gap-3 px-4 py-4">
            <AppActivityIndicator colorClassName="accent-icon" />
            <Text textRole="body" className="text-foreground-muted">
              {t("Preparing Google sign-in…")}
            </Text>
          </View>
        </SettingsSection>
        <Button label={t("Cancel")} tone="text" fullWidth onPress={() => void handleCancel()} />
      </View>
    );
  }

  if (!live.installed) {
    return (
      <View className="gap-4">
        <SettingsSection>
          <View className="gap-2 px-4 py-4">
            <Text textRole="body" className="text-foreground">
              {live.message?.trim() ||
                t(
                  "Antigravity is not installed on this Mac. Install or configure it on your Mac first.",
                )}
            </Text>
          </View>
        </SettingsSection>
        <Button label={t("Close")} tone="secondary" fullWidth onPress={() => void handleCancel()} />
      </View>
    );
  }

  return (
    <View className="gap-5">
      {!active && !url ? (
        <SettingsSection>
          <View className="gap-3 px-4 py-4">
            {state?.message ? (
              <Text textRole="footnote" className="text-foreground-muted">
                {state.message}
              </Text>
            ) : null}
            <Button
              label={t("Sign in")}
              icon="person.crop.circle"
              tone="primary"
              fullWidth
              loading={pending}
              onPress={() => void run(() => start(target))}
            />
            {!createdForSignIn &&
            authenticated &&
            (effectiveLive?.auth.canLogout ?? effectiveLive?.setup?.canAuthenticate) ? (
              <Button
                label={t("Sign out")}
                tone="danger"
                fullWidth
                disabled={pending}
                onPress={() => {
                  Dialog.confirm({
                    title: t("Sign out?"),
                    message: t(
                      "Running threads sharing this sign-in will stop. Thread history is kept.",
                    ),
                    confirmText: t("Sign out"),
                    destructive: true,
                    onConfirm: () => {
                      void run(() => logout(target));
                    },
                  });
                }}
              />
            ) : null}
          </View>
        </SettingsSection>
      ) : null}

      {active && !url && !interaction ? (
        <SettingsSection>
          <View className="flex-row items-center gap-3 px-4 py-4">
            <AppActivityIndicator colorClassName="accent-primary-text" />
            <Text textRole="body" className="flex-1 text-foreground-muted">
              {state?.message || t("Preparing Google sign-in…")}
            </Text>
          </View>
        </SettingsSection>
      ) : null}

      {interaction?.type === "deviceCode" ? (
        <SettingsSection>
          <View className="gap-3 px-4 py-4">
            <Text textRole="footnote" className="text-foreground-muted">
              {t("Enter this code on the verification page:")}
            </Text>
            <View className="items-center rounded-xl border-[0.5px] border-border-subtle bg-subtle px-4 py-4">
              <Text
                selectable
                className="font-mono text-2xl font-t3-bold tracking-widest tabular-nums text-foreground"
              >
                {interaction.userCode}
              </Text>
            </View>
            <Button
              label={t("Copy code")}
              icon="doc.on.doc"
              tone="secondary"
              fullWidth
              onPress={() => void tryCopyTextWithHaptic(interaction.userCode, { target: "code" })}
            />
          </View>
        </SettingsSection>
      ) : null}

      {url ? (
        <SettingsSection
          footer={
            showCallback
              ? t(
                  "After signing in, copy the final localhost URL from your browser's address bar and paste it here.",
                )
              : undefined
          }
        >
          <View className="gap-3 px-4 py-4">
            <Button
              label={t("Open sign-in page")}
              icon="safari"
              tone="primary"
              fullWidth
              disabled={pending}
              onPress={() => {
                void (async () => {
                  if (
                    interaction?.type === "browser" &&
                    interaction.requiresConsent &&
                    !(await send({ type: "browser", action: "accept" }))
                  ) {
                    return;
                  }
                  const opened = await tryOpenExternalUrl(url, "provider-auth");
                  if (!opened) setError(t("Could not open the sign-in page."));
                })();
              }}
            />
          </View>
          <View className="border-border-subtle" style={HAIRLINE_TOP}>
            <ListActionRow
              icon={copiedLink ? "checkmark" : "link"}
              label={copiedLink ? t("Copied") : t("Copy link")}
              onPress={() => {
                void tryCopyTextWithHaptic(url, { target: "link" }).then((ok) => {
                  if (ok) setCopiedLink(true);
                });
              }}
            />
          </View>
        </SettingsSection>
      ) : null}

      {showCallback ? (
        <SettingsSection title={t("Final localhost URL")}>
          <View className="gap-3 px-4 py-4">
            <TextInput
              accessibilityLabel={t("Final localhost URL")}
              className="min-h-11 rounded-xl border-[0.5px] border-input-border bg-input px-3 py-2.5 font-mono text-sm text-foreground"
              placeholderTextColorClassName="accent-placeholder"
              placeholder="http://localhost:..."
              autoCapitalize="none"
              autoCorrect={false}
              editable={!pending}
              value={values.callback ?? ""}
              onChangeText={(value) =>
                setDraft({ id: draftId, values: { ...values, callback: value } })
              }
            />
            <View className="flex-row gap-2">
              <View className="flex-1">
                <Button
                  label={t("Paste")}
                  tone="secondary"
                  fullWidth
                  disabled={pending}
                  onPress={() => void handlePasteCallback()}
                />
              </View>
              <View className="flex-1">
                <Button
                  label={t("Continue")}
                  tone="primary"
                  fullWidth
                  loading={pending}
                  disabled={!values.callback?.trim() || !state?.flowId}
                  onPress={() => {
                    if (!state?.flowId || !values.callback) return;
                    void run(() =>
                      complete({
                        environmentId,
                        input: {
                          instanceId: typedId,
                          flowId: state.flowId!,
                          callbackUrl: values.callback!,
                        },
                      }),
                    ).then((sent) => {
                      if (sent) setDraft({ id: "", values: {} });
                    });
                  }}
                />
              </View>
            </View>
          </View>
        </SettingsSection>
      ) : null}

      {interaction?.type === "credentials" ? (
        <SettingsSection>
          <View className="gap-3 px-4 py-4">
            {interaction.fields.map((entry) => (
              <TextInput
                key={entry.name}
                accessibilityLabel={entry.label}
                className="min-h-11 rounded-xl border-[0.5px] border-input-border bg-input px-3 py-2.5 text-base text-foreground"
                placeholderTextColorClassName="accent-placeholder"
                placeholder={entry.label}
                secureTextEntry={entry.secret}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!pending}
                value={values[entry.name] ?? ""}
                onChangeText={(value) =>
                  setDraft({ id: draftId, values: { ...values, [entry.name]: value } })
                }
              />
            ))}
            <Button
              label={t("Connect")}
              tone="primary"
              fullWidth
              loading={pending}
              onPress={() => {
                void send({ type: "credentials", values }).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            />
          </View>
        </SettingsSection>
      ) : null}

      {error || auth.error ? (
        <Text accessibilityRole="alert" textRole="footnote" className="px-2 text-danger-foreground">
          {error ?? auth.error}
        </Text>
      ) : null}

      {authenticated && !active ? (
        <SettingsSection>
          <View className="flex-row items-center gap-3 px-4 py-3.5">
            <SymbolView
              name="checkmark.circle.fill"
              size={20}
              tintColorClassName="accent-adaptive-emerald-700-300"
              type="monochrome"
            />
            <Text textRole="body" className="flex-1 text-foreground">
              {t("Connected!")}
            </Text>
          </View>
        </SettingsSection>
      ) : null}

      <Button
        label={authenticated && !active ? t("Done") : t("Cancel")}
        tone="text"
        fullWidth
        onPress={() => {
          if (authenticated && !active) handleDone();
          else void handleCancel();
        }}
      />
    </View>
  );
}
