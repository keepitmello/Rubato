// Mobile Settings > AI > Providers screen replacing upstream T3's Providers screen.
// Connects to the paired Mac's live `/rubato/auth/*` endpoints plus Antigravity
// provider instances, showing Connected and Not connected grouped sections and
// opening a native FormSheet for full account management & mobile sign-in flows.
import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { agyAccounts } from "@t3tools/shared/rubatoAgyAccounts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  useSettingsEnvironmentFilter,
  type SettingsTarget,
} from "../settings/settings-environment-filter";
import { formatProviderRowBadge, useProviderCopy } from "./providerCopy";
import {
  rubatoAuth,
  type AuthStatus,
  type CustomModelEntry,
} from "./rubatoAuthClient";
import { RubatoProviderDetailSheet } from "./RubatoProviderDetailSheet";
import { RubatoProviderLogo } from "./RubatoProviderLogo";
import {
  ANTIGRAVITY_ACP_NAV_ID,
  DISPLAY_NAME,
  isAgyProviderActive,
  isRubatoProviderActive,
  partitionProviderItems,
  providerDisplayName,
  sortAgyEntries,
  summarizeProviderRow,
  type ProviderNavItem,
} from "./rubatoProvidersLogic";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };

export interface SettingsRubatoProvidersRouteScreenProps {
  readonly initialProviderId?: string | null;
}

export function SettingsRubatoProvidersRouteScreen(
  props?: SettingsRubatoProvidersRouteScreenProps,
) {
  const { ko, t } = useProviderCopy();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permittedEnvironments = useEnvironmentsWithScope(selectedTargets, AuthProvidersManageScope);
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
    reportDefect: false,
  });

  const [chosenEnvironmentId, setChosenEnvironmentId] = useState<EnvironmentId | null>(null);
  const activeTarget: SettingsTarget | null = useMemo(() => {
    if (selectedTargets.length === 0) return null;
    if (chosenEnvironmentId) {
      const found = selectedTargets.find((entry) => entry.environmentId === chosenEnvironmentId);
      if (found) return found;
    }
    return selectedTargets[0] ?? null;
  }, [chosenEnvironmentId, selectedTargets]);

  const environmentId = activeTarget?.environmentId ?? null;
  const canManage = environmentId !== null && permittedEnvironments.has(environmentId);

  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [customModelsByProvider, setCustomModelsByProvider] = useState<
    Readonly<Record<string, readonly CustomModelEntry[]>>
  >({});
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(
    props?.initialProviderId ?? null,
  );
  const loadingRef = useRef(false);

  const loadAll = useCallback(
    async (isPullRefresh = false) => {
      if (environmentId === null || !canManage || loadingRef.current) return;
      loadingRef.current = true;
      if (isPullRefresh) setRefreshing(true);
      else setLoading(true);
      let loadedStatus: AuthStatus | null = null;
      let loadedCustom: Readonly<Record<string, readonly CustomModelEntry[]>> | null = null;
      let failed = false;
      try {
        const [nextStatus, nextCustom] = await Promise.all([
          rubatoAuth.status(environmentId),
          rubatoAuth.customModels(environmentId).catch(() => null),
        ]);
        loadedStatus = nextStatus;
        if (nextCustom) loadedCustom = nextCustom.providers;
      } catch {
        failed = true;
      }
      if (failed) {
        setError(t("Check the connection and try again."));
      } else if (loadedStatus !== null) {
        setStatus(loadedStatus);
        if (loadedCustom !== null) setCustomModelsByProvider(loadedCustom);
        setError(null);
      }
      loadingRef.current = false;
      setLoading(false);
      setRefreshing(false);
    },
    [canManage, environmentId, t],
  );

  useEffect(() => {
    setStatus(null);
    setCustomModelsByProvider({});
    setError(null);
    setSelectedProviderId(props?.initialProviderId ?? null);
    void loadAll(false);
  }, [environmentId, canManage, loadAll, props?.initialProviderId]);

  const handleRefresh = useCallback(() => {
    if (environmentId === null) return;
    void loadAll(true);
    void refreshServerProviders({ environmentId, input: { refreshModels: true } });
  }, [environmentId, loadAll, refreshServerProviders]);

  const handleProviderChanged = useCallback(() => {
    if (environmentId === null) return;
    void loadAll(false);
    void refreshServerProviders({ environmentId, input: { refreshModels: true } });
  }, [environmentId, loadAll, refreshServerProviders]);

  const serverProviders: ReadonlyArray<ServerProvider> = useMemo(
    () => (environmentId ? (providersByEnvironment.get(environmentId) ?? []) : []),
    [environmentId, providersByEnvironment],
  );

  const agyEntries = useMemo(
    () => sortAgyEntries(activeTarget?.serverConfig.settings.providerInstances),
    [activeTarget?.serverConfig.settings.providerInstances],
  );

  const liveById = useMemo(
    () =>
      new Map<string, ServerProvider>(
        serverProviders.map((provider) => [provider.instanceId, provider]),
      ),
    [serverProviders],
  );

  const agyList = useMemo(() => agyAccounts(agyEntries, liveById), [agyEntries, liveById]);

  const { connected, notConnected, allItems } = useMemo(() => {
    const list: ProviderNavItem[] = (status?.providers ?? []).map((provider) => ({
      kind: "rubato" as const,
      id: provider.id,
      provider,
      active: isRubatoProviderActive(provider),
    }));
    if (environmentId !== null && (status !== null || error !== null)) {
      list.push({
        kind: "antigravity-acp",
        id: ANTIGRAVITY_ACP_NAV_ID,
        active: isAgyProviderActive(agyList),
      });
    }
    const groups = partitionProviderItems(list);
    return { ...groups, allItems: [...groups.connected, ...groups.notConnected] };
  }, [agyList, environmentId, error, status]);

  const selectedItem = useMemo(
    () =>
      selectedProviderId ? (allItems.find((item) => item.id === selectedProviderId) ?? null) : null,
    [allItems, selectedProviderId],
  );

  const accountNames = activeTarget?.serverConfig.settings.rubatoAccountNames;

  const renderProviderRow = (item: ProviderNavItem, index: number) => {
    const label =
      item.kind === "antigravity-acp"
        ? (DISPLAY_NAME[ANTIGRAVITY_ACP_NAV_ID] ?? "Antigravity")
        : providerDisplayName(item.provider);
    const badge = summarizeProviderRow(item, agyList);
    const badgeText = formatProviderRowBadge(ko, badge);
    return (
      <View
        key={item.id}
        className="border-border-subtle"
        style={index > 0 ? HAIRLINE_TOP : undefined}
      >
        <ListRow
          leading={<RubatoProviderLogo providerId={item.id} size={22} />}
          label={label}
          detail={badgeText}
          onPress={() => setSelectedProviderId(item.id)}
        />
      </View>
    );
  };

  return (
    <SettingsScreen
      title={t("Providers")}
      menus={[environmentMenu]}
      actions={[
        {
          accessibilityLabel: t("Refresh"),
          icon: "arrow.clockwise",
          disabled: !canManage || loading || refreshing,
          loading: refreshing,
          onPress: handleRefresh,
        },
      ]}
    >
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        refreshControl={
          canManage ? (
            <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />
          ) : undefined
        }
      >
        {selectedTargets.length === 0 ? (
          <SettingsSection>
            <View className="px-4 py-4">
              <Text textRole="body" className="text-foreground-muted">
                {t("Select a connected environment.")}
              </Text>
            </View>
          </SettingsSection>
        ) : (
          <>
            {selectedTargets.length > 1 ? (
              <SettingsSection title={t("Environment")}>
                {selectedTargets.map((target, index) => (
                  <ListChoiceRow
                    key={target.environmentId}
                    label={target.label}
                    description={target.displayUrl ?? undefined}
                    selected={activeTarget?.environmentId === target.environmentId}
                    separated={index > 0}
                    onPress={() => setChosenEnvironmentId(target.environmentId)}
                  />
                ))}
              </SettingsSection>
            ) : null}

            {!canManage ? (
              <SettingsSection title={activeTarget?.label}>
                <View className="gap-1 px-4 py-4">
                  <Text textRole="body" className="text-foreground">
                    {t("Limited permissions")}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {t("This session can view providers but cannot change their settings.")}
                  </Text>
                </View>
              </SettingsSection>
            ) : error && status === null ? (
              <SettingsSection title={activeTarget?.label}>
                <View className="gap-1 px-4 py-4">
                  <Text textRole="body" className="text-foreground">
                    {t("Could not read provider accounts")}
                  </Text>
                  <Text textRole="footnote" className="text-foreground-muted">
                    {error}
                  </Text>
                </View>
                <View className="border-border-subtle" style={HAIRLINE_TOP}>
                  <ListActionRow
                    icon="arrow.clockwise"
                    label={t("Retry")}
                    onPress={() => void loadAll(false)}
                  />
                </View>
              </SettingsSection>
            ) : status === null ? (
              <SettingsSection title={activeTarget?.label}>
                <View className="flex-row items-center gap-3 px-4 py-4">
                  <AppActivityIndicator colorClassName="accent-icon" />
                  <Text textRole="body" className="text-foreground-muted">
                    {t("Reading provider accounts…")}
                  </Text>
                </View>
              </SettingsSection>
            ) : (
              <>
                {connected.length > 0 ? (
                  <SettingsSection
                    title={t("Connected")}
                    trailing={
                      <Text textRole="footnote" className="px-2 tabular-nums text-foreground-muted">
                        {String(connected.length)}
                      </Text>
                    }
                  >
                    {connected.map(renderProviderRow)}
                  </SettingsSection>
                ) : null}

                {notConnected.length > 0 ? (
                  <SettingsSection
                    title={t("Not connected")}
                    trailing={
                      <Text textRole="footnote" className="px-2 tabular-nums text-foreground-muted">
                        {String(notConnected.length)}
                      </Text>
                    }
                  >
                    {notConnected.map(renderProviderRow)}
                  </SettingsSection>
                ) : null}
              </>
            )}
          </>
        )}
      </ScreenScrollView>

      {environmentId !== null && selectedItem ? (
        <RubatoProviderDetailSheet
          environmentId={environmentId}
          item={selectedItem}
          agyEntries={agyEntries}
          agyAccounts={agyList}
          liveById={liveById}
          serverProviders={serverProviders}
          accountNames={accountNames}
          customModelsByProvider={customModelsByProvider}
          onCustomModelsChange={setCustomModelsByProvider}
          onChanged={handleProviderChanged}
          onClose={() => setSelectedProviderId(null)}
        />
      ) : null}
    </SettingsScreen>
  );
}
