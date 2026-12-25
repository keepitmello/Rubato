// Native FormSheet for managing one provider (Rubato `/rubato/auth/*` or Antigravity):
// - Detail mode: accounts, check connection, pin/unpin, rename, remove, enable/disable,
//   Anthropic load balancing, custom models list/remove.
// - Connect mode: in-sheet mobile sign-in flow (avoids nested FormSheets on iOS).
// - Add custom model mode: in-sheet form cloning a base model's limits & pricing.
import type { EnvironmentId, ServerProvider, ServerProviderModel } from "@t3tools/contracts";
import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";
import { normalizeAccountName, rubatoAuthAccountNameKey } from "@t3tools/shared/rubatoAccountPrefs";
import type { MenuAction } from "@react-native-menu/menu";
import { useCallback, useMemo, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { AntigravityProviderSection, AntigravitySignInView } from "./AntigravityProviderSection";
import {
  formatAccountCount,
  formatAccountRemoveMessage,
  formatBasedOn,
  formatConnectionState,
  formatConnectTitle,
  formatCredentialType,
  formatCustomModelRemoveMessage,
  useProviderCopy,
} from "./providerCopy";
import {
  rubatoAuth,
  type CheckResult,
  type CustomModelEntry,
  type ProviderAccount,
  type ProviderStatus,
} from "./rubatoAuthClient";
import { RubatoLoginFlowView } from "./RubatoLoginFlowView";
import { RubatoProviderLogo } from "./RubatoProviderLogo";
import {
  ANTIGRAVITY_ACP_NAV_ID,
  baseModelCandidates,
  canAddCustomModel,
  DISPLAY_NAME,
  modelIdFromSlug,
  pendingCustomModelEntries,
  providerDisplayName,
  RUBATO_DRIVER,
  rubatoAccountLabel,
  shouldShowAccountTag,
  sortProviderAccounts,
  type AgyEntries,
  type BaseModelCandidate,
  type ProviderNavItem,
} from "./rubatoProvidersLogic";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };

type SheetMode =
  | { readonly kind: "detail" }
  | { readonly kind: "connect" }
  | { readonly kind: "agy-signin"; readonly instanceId: string; readonly createdForSignIn: boolean }
  | { readonly kind: "add-custom-model" };

export interface RubatoProviderDetailSheetProps {
  readonly environmentId: EnvironmentId;
  readonly item: ProviderNavItem;
  readonly agyEntries: AgyEntries;
  readonly agyAccounts: ReadonlyArray<AgyAccount>;
  readonly liveById: ReadonlyMap<string, ServerProvider>;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly accountNames: Readonly<Record<string, string>> | undefined;
  readonly customModelsByProvider: Readonly<Record<string, readonly CustomModelEntry[]>>;
  readonly onCustomModelsChange: (
    next: Readonly<Record<string, readonly CustomModelEntry[]>>,
  ) => void;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}

export function RubatoProviderDetailSheet({
  environmentId,
  item,
  agyEntries,
  agyAccounts: agyList,
  liveById,
  serverProviders,
  accountNames,
  customModelsByProvider,
  onCustomModelsChange,
  onChanged,
  onClose,
}: RubatoProviderDetailSheetProps) {
  const { ko, t } = useProviderCopy();
  const [mode, setMode] = useState<SheetMode>({ kind: "detail" });
  const [loginRunning, setLoginRunning] = useState(false);

  const title =
    item.kind === "antigravity-acp"
      ? (DISPLAY_NAME[ANTIGRAVITY_ACP_NAV_ID] ?? "Antigravity")
      : providerDisplayName(item.provider);

  const sheetTitle =
    mode.kind === "connect" || mode.kind === "agy-signin"
      ? formatConnectTitle(ko, title)
      : mode.kind === "add-custom-model"
        ? t("Add custom model")
        : title;

  const accountCount =
    item.kind === "antigravity-acp" ? agyList.length : item.provider.accounts.length;

  const rubatoServerProvider = useMemo(
    () => serverProviders.find((provider) => provider.driver === RUBATO_DRIVER),
    [serverProviders],
  );

  const providerModels = useMemo(() => {
    if (item.kind !== "rubato") return [];
    const prefix = `${item.provider.id}/`;
    return (rubatoServerProvider?.models ?? []).filter((model: ServerProviderModel) =>
      model.slug.startsWith(prefix),
    );
  }, [item, rubatoServerProvider]);

  const providerCustomEntries = useMemo(
    () => (item.kind === "rubato" ? (customModelsByProvider[item.provider.id] ?? []) : []),
    [customModelsByProvider, item],
  );

  const baseCandidates = useMemo(
    () =>
      item.kind === "rubato"
        ? baseModelCandidates(item.provider.id, providerModels, providerCustomEntries)
        : [],
    [item, providerCustomEntries, providerModels],
  );

  const sheetDismissLocked = loginRunning || mode.kind === "agy-signin";
  const showTopBack =
    mode.kind === "add-custom-model" || (mode.kind === "connect" && !loginRunning);

  return (
    <Sheet title={sheetTitle} dismissDisabled={sheetDismissLocked} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-5 px-5 pt-3 pb-10"
      >
        {showTopBack ? (
          <View className="flex-row items-center">
            <Button
              label={t("Back")}
              icon="chevron.left"
              tone="text"
              size="compact"
              onPress={() => setMode({ kind: "detail" })}
            />
          </View>
        ) : null}

        {mode.kind === "detail" ? (
          <>
            <View className="items-center gap-2 py-2">
              <View className="h-14 w-14 items-center justify-center rounded-2xl bg-subtle">
                <RubatoProviderLogo providerId={item.id} size={30} />
              </View>
              <Text textRole="title" className="font-t3-bold text-foreground">
                {title}
              </Text>
              <Text textRole="footnote" className="tabular-nums text-foreground-muted">
                {accountCount > 0 ? formatAccountCount(ko, accountCount) : t("Not connected")}
              </Text>
            </View>

            {item.kind === "antigravity-acp" ? (
              <AntigravityProviderSection
                environmentId={environmentId}
                entries={agyEntries}
                accounts={agyList}
                liveById={liveById}
                accountNames={accountNames}
                onOpenSignIn={(instanceId, createdForSignIn) =>
                  setMode({ kind: "agy-signin", instanceId, createdForSignIn })
                }
                onChanged={onChanged}
              />
            ) : (
              <RubatoProviderDetailBody
                environmentId={environmentId}
                provider={item.provider}
                models={providerModels}
                customEntries={providerCustomEntries}
                baseCandidates={baseCandidates}
                accountNames={accountNames}
                onOpenConnect={() => setMode({ kind: "connect" })}
                onOpenAddCustomModel={() => setMode({ kind: "add-custom-model" })}
                onCustomModelsChange={onCustomModelsChange}
                onChanged={onChanged}
              />
            )}
          </>
        ) : mode.kind === "connect" && item.kind === "rubato" ? (
          <RubatoLoginFlowView
            environmentId={environmentId}
            provider={item.provider}
            onRunningChange={setLoginRunning}
            onConnected={() => {
              setLoginRunning(false);
              onChanged();
              setMode({ kind: "detail" });
            }}
            onCancel={() => {
              setLoginRunning(false);
              setMode({ kind: "detail" });
            }}
          />
        ) : mode.kind === "agy-signin" ? (
          <AntigravitySignInView
            environmentId={environmentId}
            instanceId={mode.instanceId}
            live={liveById.get(mode.instanceId)}
            createdForSignIn={mode.createdForSignIn}
            onConnected={() => {
              onChanged();
              setMode({ kind: "detail" });
            }}
            onCancel={() => {
              onChanged();
              setMode({ kind: "detail" });
            }}
          />
        ) : mode.kind === "add-custom-model" && item.kind === "rubato" ? (
          <AddCustomModelForm
            environmentId={environmentId}
            providerId={item.provider.id}
            baseCandidates={baseCandidates}
            onSaved={(nextProviders) => {
              onCustomModelsChange(nextProviders);
              onChanged();
              setMode({ kind: "detail" });
            }}
            onCancel={() => setMode({ kind: "detail" })}
          />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

function RubatoProviderDetailBody({
  environmentId,
  provider,
  models,
  customEntries,
  baseCandidates,
  accountNames,
  onOpenConnect,
  onOpenAddCustomModel,
  onCustomModelsChange,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ProviderStatus;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly customEntries: ReadonlyArray<CustomModelEntry>;
  readonly baseCandidates: ReadonlyArray<BaseModelCandidate>;
  readonly accountNames: Readonly<Record<string, string>> | undefined;
  readonly onOpenConnect: () => void;
  readonly onOpenAddCustomModel: () => void;
  readonly onCustomModelsChange: (
    next: Readonly<Record<string, readonly CustomModelEntry[]>>,
  ) => void;
  readonly onChanged: () => void;
}) {
  const { ko, t } = useProviderCopy();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
    reportDefect: false,
  });

  const name = providerDisplayName(provider);
  const enabled = provider.disabled !== true;
  const accounts = useMemo(() => sortProviderAccounts(provider.accounts), [provider.accounts]);
  const hasAccounts = accounts.length > 0;

  const [switchingEnabled, setSwitchingEnabled] = useState(false);
  const [switchingBalance, setSwitchingBalance] = useState(false);
  const [busyAccount, setBusyAccount] = useState<string | null>(null);
  const [removingModelId, setRemovingModelId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkBanner, setCheckBanner] = useState<{
    readonly accountTitle: string;
    readonly result: CheckResult;
  } | null>(null);

  const handleToggleEnabled = useCallback(
    async (next: boolean) => {
      setSwitchingEnabled(true);
      setError(null);
      try {
        await rubatoAuth.setEnabled(environmentId, provider.id, next);
        onChanged();
      } catch {
        setError(t("Could not update provider setting."));
      }
      setSwitchingEnabled(false);
    },
    [environmentId, onChanged, provider.id, t],
  );

  const handleToggleLoadBalancing = useCallback(
    async (next: boolean) => {
      setSwitchingBalance(true);
      setError(null);
      try {
        await rubatoAuth.setLoadBalancing(environmentId, provider.id, next);
        onChanged();
      } catch {
        setError(t("Could not update provider setting."));
      }
      setSwitchingBalance(false);
    },
    [environmentId, onChanged, provider.id, t],
  );

  const handleCheckAccount = useCallback(
    async (account: ProviderAccount, displayTitle: string) => {
      setBusyAccount(account.name);
      setError(null);
      try {
        const result = await rubatoAuth.check(environmentId, provider.id, account.name);
        setCheckBanner({ accountTitle: displayTitle, result });
        onChanged();
      } catch {
        setError(t("Could not check the account."));
      }
      setBusyAccount(null);
    },
    [environmentId, onChanged, provider.id, t],
  );

  const handlePinAccount = useCallback(
    async (account: ProviderAccount) => {
      const nextAccount = account.pinned ? null : account.name;
      setBusyAccount(account.name);
      setError(null);
      try {
        await rubatoAuth.pin(environmentId, provider.id, nextAccount);
        onChanged();
      } catch {
        setError(t("Could not change the pinned account."));
      }
      setBusyAccount(null);
    },
    [environmentId, onChanged, provider.id, t],
  );

  const handleRenameAccount = useCallback(
    (account: ProviderAccount, currentTitle: string, fallbackTitle: string) => {
      const key = rubatoAuthAccountNameKey(provider.id, account.name);
      Dialog.prompt({
        title: t("Rename account"),
        message: t("Leave blank to use the default name."),
        initialValue: currentTitle,
        placeholder: fallbackTitle,
        confirmText: t("Save"),
        onConfirm: (rawValue) => {
          const normalized = normalizeAccountName(rawValue);
          setBusyAccount(account.name);
          setError(null);
          void updateSettings({
            environmentId,
            input: { patch: { rubatoAccountNames: { [key]: normalized } } },
          })
            .then((result) => {
              if (result._tag === "Success") onChanged();
              else setError(t("Could not rename the account."));
            })
            .finally(() => setBusyAccount(null));
        },
      });
    },
    [environmentId, onChanged, provider.id, t, updateSettings],
  );

  const handleRemoveAccount = useCallback(
    (account: ProviderAccount) => {
      Dialog.confirm({
        title: t("Remove this account?"),
        message: formatAccountRemoveMessage(ko, name, account),
        confirmText: t("Remove"),
        destructive: true,
        onConfirm: () => {
          setBusyAccount(account.name);
          setError(null);
          void rubatoAuth
            .remove(environmentId, provider.id, account.name)
            .then(() => onChanged())
            .catch(() => setError(t("Could not remove the account.")))
            .finally(() => setBusyAccount(null));
        },
      });
    },
    [environmentId, ko, name, onChanged, provider.id, t],
  );

  const handleRemoveCustomModel = useCallback(
    (modelId: string) => {
      Dialog.confirm({
        title: t("Remove custom model"),
        message: formatCustomModelRemoveMessage(ko, modelId),
        confirmText: t("Remove"),
        destructive: true,
        onConfirm: () => {
          setRemovingModelId(modelId);
          setError(null);
          void rubatoAuth
            .removeCustomModel(environmentId, provider.id, modelId)
            .then((res) => {
              onCustomModelsChange(res.providers ?? {});
              onChanged();
            })
            .catch(() => setError(t("Could not remove custom model.")))
            .finally(() => setRemovingModelId(null));
        },
      });
    },
    [environmentId, ko, onChanged, onCustomModelsChange, provider.id, t],
  );

  const pendingCustom = useMemo(
    () => pendingCustomModelEntries(provider.id, models, customEntries),
    [customEntries, models, provider.id],
  );
  const liveCustomIds = useMemo(
    () => new Set(models.filter((model) => model.isCustom).map((model) => modelIdFromSlug(provider.id, model.slug))),
    [models, provider.id],
  );
  const baseLabelById = useMemo(
    () => new Map(baseCandidates.map((candidate) => [candidate.id, candidate.name])),
    [baseCandidates],
  );
  const allowCustomModels = canAddCustomModel(provider.id) && (hasAccounts || customEntries.length > 0);

  return (
    <View className="gap-5">
      {error ? (
        <Text accessibilityRole="alert" textRole="footnote" className="px-2 text-danger-foreground">
          {error}
        </Text>
      ) : null}

      {checkBanner ? (
        <SettingsSection title={t("Connection check")}>
          <View className="flex-row items-start gap-3 px-4 py-3.5">
            <SymbolView
              name={
                checkBanner.result.kind === "ok"
                  ? "checkmark.circle.fill"
                  : checkBanner.result.kind === "unsupported"
                    ? "info.circle"
                    : "exclamationmark.triangle"
              }
              size={20}
              tintColorClassName={
                checkBanner.result.kind === "ok"
                  ? "accent-adaptive-emerald-700-300"
                  : checkBanner.result.kind === "unsupported"
                    ? "accent-icon"
                    : "accent-warning-foreground"
              }
              type="monochrome"
            />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text textRole="headline" className="font-t3-medium text-foreground">
                {`${checkBanner.accountTitle} · ${
                  checkBanner.result.kind === "ok"
                    ? t("Working")
                    : checkBanner.result.kind === "unsupported"
                      ? t("Cannot pre-check")
                      : t("Needs attention")
                }`}
              </Text>
              {checkBanner.result.message ? (
                <Text textRole="footnote" className="text-foreground-muted">
                  {checkBanner.result.message}
                </Text>
              ) : null}
            </View>
            <ControlPill
              icon="xmark"
              accessibilityLabel={t("Close")}
              onPress={() => setCheckBanner(null)}
            />
          </View>
        </SettingsSection>
      ) : null}

      {!hasAccounts ? (
        <SettingsSection>
          <ListActionRow
            icon="person.crop.circle"
            label={t("Connect")}
            onPress={onOpenConnect}
          />
        </SettingsSection>
      ) : (
        <>
          <SettingsSection
            footer={t("Hide its models from pickers while keeping the login saved.")}
          >
            <SettingsSwitchRow
              label={t("Use provider")}
              value={enabled}
              disabled={switchingEnabled}
              onValueChange={(next) => void handleToggleEnabled(next)}
            />
          </SettingsSection>

          <SettingsSection title={t("Accounts")}>
            {accounts.map((account, index) => {
              const defaultLabel = rubatoAccountLabel(account.modelSuffix);
              const defaultTitle = defaultLabel ? t(defaultLabel) : account.name;
              const nameKey = rubatoAuthAccountNameKey(provider.id, account.name);
              const displayTitle = accountNames?.[nameKey]?.trim() || defaultTitle;
              const suffixTag = account.modelSuffix ? account.modelSuffix.slice(1) : null;
              const typeLabel = formatCredentialType(ko, account.type);
              const stateLabel = formatConnectionState(ko, account.state);
              const stateToneClass =
                account.state === "connected"
                  ? "text-adaptive-emerald-700-300"
                  : account.state === "blocked" || account.state === "stale"
                    ? "text-warning-foreground"
                    : "text-foreground-muted";
              const busy = busyAccount === account.name;

              const menuActions: MenuAction[] = [
                { id: "check", title: t("Check connection"), image: "checkmark.circle" },
                ...(accounts.length > 1
                  ? [
                      {
                        id: "pin",
                        title: account.pinned
                          ? t("Use all accounts")
                          : t("Use only this account"),
                        image: account.pinned ? "pin.slash" : "pin",
                      } satisfies MenuAction,
                    ]
                  : []),
                { id: "rename", title: t("Rename"), image: "pencil" },
                ...(account.removable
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
                  key={account.name}
                  className="border-border-subtle px-4 py-3"
                  style={index > 0 ? HAIRLINE_TOP : undefined}
                >
                  <View className="flex-row items-center gap-3">
                    <View className="min-w-0 flex-1 gap-0.5">
                      <View className="flex-row flex-wrap items-center gap-1.5">
                        <Text textRole="body" className="text-foreground" numberOfLines={1}>
                          {displayTitle}
                        </Text>
                        {suffixTag && shouldShowAccountTag(displayTitle, suffixTag) ? (
                          <Text textRole="caption" className="text-foreground-muted">
                            [{suffixTag}]
                          </Text>
                        ) : null}
                        {account.pinned ? (
                          <View className="rounded-md bg-subtle px-1.5 py-0.5">
                            <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                              {t("Pinned")}
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <View className="flex-row flex-wrap items-center gap-1">
                        {typeLabel ? (
                          <>
                            <Text textRole="footnote" className="text-foreground-muted">
                              {typeLabel}
                            </Text>
                            <Text textRole="footnote" className="text-foreground-muted">
                              ·
                            </Text>
                          </>
                        ) : null}
                        <Text textRole="footnote" className={stateToneClass}>
                          {stateLabel}
                        </Text>
                        {account.source === "env" ? (
                          <>
                            <Text textRole="footnote" className="text-foreground-muted">
                              ·
                            </Text>
                            <Text textRole="footnote" className="text-foreground-muted">
                              {t("Environment variable")}
                            </Text>
                          </>
                        ) : null}
                      </View>
                    </View>

                    {busy ? (
                      <View className="h-11 w-11 items-center justify-center">
                        <AppActivityIndicator colorClassName="accent-icon" />
                      </View>
                    ) : (
                      <Menu
                        accessible
                        accessibilityRole="button"
                        accessibilityLabel={t("Account actions")}
                        title={displayTitle}
                        actions={menuActions}
                        onPressAction={({ nativeEvent }) => {
                          if (nativeEvent.event === "check") {
                            void handleCheckAccount(account, displayTitle);
                          } else if (nativeEvent.event === "pin") {
                            void handlePinAccount(account);
                          } else if (nativeEvent.event === "rename") {
                            handleRenameAccount(account, displayTitle, defaultTitle);
                          } else if (nativeEvent.event === "remove") {
                            handleRemoveAccount(account);
                          }
                        }}
                      >
                        <ControlPill icon="ellipsis" accessibilityLabel={t("Account actions")} />
                      </Menu>
                    )}
                  </View>
                </View>
              );
            })}

            <View className="border-border-subtle" style={HAIRLINE_TOP}>
              <ListActionRow icon="plus" label={t("Add account")} onPress={onOpenConnect} />
            </View>
          </SettingsSection>

          {provider.id === "anthropic" ? (
            <SettingsSection>
              <SettingsSwitchRow
                label={t("Balance across accounts")}
                subtitle={t("New chats use the account with the most quota left.")}
                value={provider.loadBalancing === true}
                disabled={switchingBalance}
                onValueChange={(next) => void handleToggleLoadBalancing(next)}
              />
            </SettingsSection>
          ) : null}

          {allowCustomModels ? (
            <SettingsSection title={t("Custom models")}>
              {customEntries.map((entry, index) => {
                const baseLabel = baseLabelById.get(entry.baseId) ?? entry.baseId;
                const isPending =
                  pendingCustom.some((pending) => pending.id === entry.id) &&
                  !liveCustomIds.has(entry.id);
                const removing = removingModelId === entry.id;
                const subtitle = isPending
                  ? `${entry.id} · ${formatBasedOn(ko, baseLabel)} · ${t("Updating…")}`
                  : `${entry.id} · ${formatBasedOn(ko, baseLabel)}`;
                return (
                  <View
                    key={entry.id}
                    className="border-border-subtle px-4 py-3"
                    style={index > 0 ? HAIRLINE_TOP : undefined}
                  >
                    <View className="flex-row items-center gap-3">
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text textRole="body" className="text-foreground" numberOfLines={1}>
                          {entry.name?.trim() || entry.id}
                        </Text>
                        <Text textRole="footnote" className="text-foreground-muted" numberOfLines={2}>
                          {subtitle}
                        </Text>
                      </View>
                      {removing ? (
                        <View className="h-11 w-11 items-center justify-center">
                          <AppActivityIndicator colorClassName="accent-danger-foreground" />
                        </View>
                      ) : (
                        <ControlPill
                          icon="trash"
                          variant="danger"
                          accessibilityLabel={t("Remove custom model")}
                          onPress={() => handleRemoveCustomModel(entry.id)}
                        />
                      )}
                    </View>
                  </View>
                );
              })}

              {baseCandidates.length > 0 ? (
                <View
                  className="border-border-subtle"
                  style={customEntries.length > 0 ? HAIRLINE_TOP : undefined}
                >
                  <ListActionRow
                    icon="plus"
                    label={t("Add custom model")}
                    onPress={onOpenAddCustomModel}
                  />
                </View>
              ) : customEntries.length === 0 ? (
                <View className="px-4 py-3.5">
                  <Text textRole="footnote" className="text-foreground-muted">
                    {t("No base models available for this provider yet.")}
                  </Text>
                </View>
              ) : null}
            </SettingsSection>
          ) : null}
        </>
      )}
    </View>
  );
}

function AddCustomModelForm({
  environmentId,
  providerId,
  baseCandidates,
  onSaved,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerId: string;
  readonly baseCandidates: ReadonlyArray<BaseModelCandidate>;
  readonly onSaved: (
    nextProviders: Readonly<Record<string, readonly CustomModelEntry[]>>,
  ) => void;
  readonly onCancel: () => void;
}) {
  const { t } = useProviderCopy();
  const [modelId, setModelId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [selectedBaseId, setSelectedBaseId] = useState(baseCandidates[0]?.id ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveBaseId =
    selectedBaseId && baseCandidates.some((candidate) => candidate.id === selectedBaseId)
      ? selectedBaseId
      : (baseCandidates[0]?.id ?? "");

  const handleSubmit = useCallback(async () => {
    const trimmedId = modelId.trim();
    if (!trimmedId || !effectiveBaseId) return;
    const trimmedName = displayName.trim();
    const payload = trimmedName
      ? { provider: providerId, id: trimmedId, baseId: effectiveBaseId, name: trimmedName }
      : { provider: providerId, id: trimmedId, baseId: effectiveBaseId };
    setSaving(true);
    setError(null);
    let nextProviders: Readonly<Record<string, readonly CustomModelEntry[]>> | null = null;
    try {
      const res = await rubatoAuth.addCustomModel(environmentId, payload);
      nextProviders = res.providers;
    } catch {
      setError(t("Could not add custom model."));
    }
    setSaving(false);
    if (nextProviders !== null) {
      onSaved(nextProviders);
    }
  }, [displayName, effectiveBaseId, environmentId, modelId, onSaved, providerId, t]);

  return (
    <View className="gap-5">
      <SettingsSection
        title={t("Model ID")}
        footer={t(
          "Uses the base model's limits and pricing. Replaced automatically when officially added.",
        )}
      >
        <View className="gap-3 px-4 py-4">
          <TextInput
            accessibilityLabel={t("Model ID")}
            className="min-h-11 rounded-xl border-[0.5px] border-input-border bg-input px-3 py-2.5 font-mono text-sm text-foreground"
            placeholderTextColorClassName="accent-placeholder"
            placeholder={effectiveBaseId || "model-id"}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!saving}
            value={modelId}
            onChangeText={setModelId}
          />
          <TextInput
            accessibilityLabel={t("Display name (optional)")}
            className="min-h-11 rounded-xl border-[0.5px] border-input-border bg-input px-3 py-2.5 text-base text-foreground"
            placeholderTextColorClassName="accent-placeholder"
            placeholder={t("Defaults to model ID")}
            editable={!saving}
            value={displayName}
            onChangeText={setDisplayName}
          />
        </View>
      </SettingsSection>

      <SettingsSection title={t("Copy settings from")}>
        {baseCandidates.map((candidate, index) => (
          <ListChoiceRow
            key={candidate.id}
            label={candidate.name}
            description={candidate.id !== candidate.name ? candidate.id : undefined}
            selected={effectiveBaseId === candidate.id}
            separated={index > 0}
            disabled={saving}
            onPress={() => setSelectedBaseId(candidate.id)}
          />
        ))}
      </SettingsSection>

      {error ? (
        <Text accessibilityRole="alert" textRole="footnote" className="px-2 text-danger-foreground">
          {error}
        </Text>
      ) : null}

      <View className="gap-2.5">
        <Button
          label={t("Add model")}
          tone="primary"
          fullWidth
          loading={saving}
          disabled={!modelId.trim() || !effectiveBaseId}
          onPress={() => void handleSubmit()}
        />
        <Button label={t("Cancel")} tone="text" fullWidth disabled={saving} onPress={onCancel} />
      </View>
    </View>
  );
}
