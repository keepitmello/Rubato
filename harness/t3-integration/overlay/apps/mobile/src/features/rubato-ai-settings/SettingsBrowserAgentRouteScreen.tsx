// Settings › Browser agent: choose browser agent backend (ego (lite) vs Aside) on the paired Mac
// via /rubato/browser-agent/*.
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { RubatoModelsAllocationSections } from "../rubato-models/SettingsModelsRouteScreen";
import { useRubatoSettingsCopy } from "../rubato-settings-shell/rubatoSettingsCopy";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import {
  BROWSER_AGENT_BACKENDS,
  browserBackendDescription,
  browserBackendLabel,
  fetchBrowserAgentStatus,
  hostPlatformLabel,
  isBrowserBackendSelectable,
  updateBrowserAgentBackend,
  type BrowserAgentBackend,
  type BrowserAgentSettingsStatus,
} from "./browserAgentApi";

export function SettingsBrowserAgentRouteScreen() {
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const environmentId = selectedTargets[0]?.environmentId ?? null;

  return <BrowserSettings key={environmentId} environmentId={environmentId} />;
}

function BrowserSettings({ environmentId }: { readonly environmentId: EnvironmentId | null }) {
  const ko = useLocale().startsWith("ko");
  const t = useRubatoSettingsCopy();
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const insets = useSafeAreaInsets();
  const [status, setStatus] = useState<BrowserAgentSettingsStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (signal?: AbortSignal) => {
      if (environmentId === null) return;
      setLoading(true);
      void fetchBrowserAgentStatus(environmentId, { signal })
        .then(
          (next) => {
            if (signal?.aborted) return;
            setStatus(next);
            setError(null);
          },
          () => {
            if (signal?.aborted) return;
            setError(gt`Failed to load browser agent settings`);
          },
        )
        .finally(() => {
          if (!signal?.aborted) setLoading(false);
        });
    },
    [environmentId, gt],
  );

  useEffect(() => {
    const controller = new AbortController();
    setStatus(null);
    setError(null);
    if (environmentId !== null) load(controller.signal);
    return () => controller.abort();
  }, [environmentId, load]);

  const chooseBackend = (backend: BrowserAgentBackend) => {
    if (environmentId === null || !status || saving) return;
    if (status.backend === backend || !isBrowserBackendSelectable(status, backend)) return;
    setSaving(true);
    void updateBrowserAgentBackend(environmentId, backend)
      .then(
        (next) => {
          setStatus(next);
          setError(null);
        },
        () => {
          Dialog.alert(
            gt`Failed to save browser agent settings`,
            gt`Try again in a moment.`,
          );
        },
      )
      .finally(() => setSaving(false));
  };

  const platformLabel = (platform: string): string => {
    const raw = hostPlatformLabel(platform);
    return raw === "Unknown" ? gt`Unknown` : raw;
  };

  return (
    <SettingsScreen title={gt`Browser agent`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {environmentId === null ? (
          <Text className="px-2 text-base text-foreground-muted">
            {gt`Use the filter above to select a connected environment.`}
          </Text>
        ) : error && !status ? (
          <SettingsSection title={gt`Browser engine`}>
            <View className="gap-3 px-4 py-3">
              <Text textRole="footnote" className="text-danger-foreground">
                {error}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                label={gt`Try again`}
                onPress={() => void load()}
              />
            </View>
          </SettingsSection>
        ) : loading && !status ? (
          <SettingsSection title={gt`Browser engine`}>
            <View className="flex-row items-center gap-3 px-4 py-3.5">
              <AppActivityIndicator colorClassName="accent-foreground-muted" />
              <Text textRole="footnote" className="text-foreground-muted">
                {gt`Loading browser agent settings…`}
              </Text>
            </View>
          </SettingsSection>
        ) : status ? (
          <>
            <SettingsSection
              title={gt`Browser engine`}
              footer={ko ? "두 엔진 모두 자체 브라우저를 사용합니다." : "Both engines use their own browser."}
              problem={status.configError ? gt`Could not read the saved browser agent config, so the default backend is in use.` : undefined}
            >
              {BROWSER_AGENT_BACKENDS.map((backend, index) => {
                const selectable = isBrowserBackendSelectable(status, backend);
                return (
                  <ListChoiceRow
                    key={backend}
                    label={browserBackendLabel(backend)}
                    description={t(browserBackendDescription(status, backend))}
                    selected={status.backend === backend}
                    separated={index > 0}
                    disabled={saving || !selectable}
                    onPress={() => chooseBackend(backend)}
                  />
                );
              })}
            </SettingsSection>

            {status.backend === "ego" && !status.configError ? (
              <RubatoModelsAllocationSections environmentId={environmentId} browserOnly />
            ) : null}
            <SettingsSection title={gt`Host status`}>
              <ListRowLayout
                label={gt`Platform`}
                detail={platformLabel(status.platform)}
              />
            </SettingsSection>
          </>
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}
