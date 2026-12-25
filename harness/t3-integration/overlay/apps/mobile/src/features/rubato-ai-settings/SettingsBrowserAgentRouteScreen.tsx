// Settings › Browser agent: choose browser agent backend (ego (lite) vs Aside) on the paired Mac
// via /rubato/browser-agent/*.
import { useGT } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import {
  BROWSER_AGENT_BACKENDS,
  browserBackendLabel,
  fetchBrowserAgentStatus,
  hostPlatformLabel,
  isBrowserBackendSelectable,
  updateBrowserAgentBackend,
  type BrowserAgentBackend,
  type BrowserAgentSettingsStatus,
} from "./browserAgentApi";

function HairlineDivider() {
  return (
    <View
      className="ml-4 bg-border-subtle"
      style={{ height: StyleSheet.hairlineWidth }}
    />
  );
}

function InstalledTag(props: { readonly installed: boolean }) {
  const gt = useGT();
  return (
    <View
      className={
        props.installed
          ? "self-start rounded-full bg-adaptive-emerald-500-a12-a16 px-2 py-0.5"
          : "self-start rounded-full bg-subtle px-2 py-0.5"
      }
    >
      <Text
        textRole="caption"
        className={
          props.installed
            ? "font-t3-medium text-adaptive-emerald-700-300"
            : "font-t3-medium text-foreground-muted"
        }
      >
        {props.installed ? gt`Installed` : gt`Not installed`}
      </Text>
    </View>
  );
}

export function SettingsBrowserAgentRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const insets = useSafeAreaInsets();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const environmentId = selectedTargets[0]?.environmentId ?? null;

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
          (cause: unknown) => {
            if (signal?.aborted) return;
            setError(
              cause instanceof Error ? cause.message : gt`Failed to load browser agent settings`,
            );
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
    if (status.effectiveBackend === backend || !isBrowserBackendSelectable(status, backend)) return;
    setSaving(true);
    void updateBrowserAgentBackend(environmentId, backend)
      .then(
        (next) => {
          setStatus(next);
          setError(null);
        },
        (cause: unknown) => {
          Dialog.alert(
            gt`Failed to save browser agent settings`,
            cause instanceof Error ? cause.message : gt`Try again in a moment.`,
          );
        },
      )
      .finally(() => setSaving(false));
  };

  const backendDescription = (
    current: BrowserAgentSettingsStatus,
    backend: BrowserAgentBackend,
  ): string => {
    if (backend === "ego") {
      return current.installed.ego
        ? gt`Runs locally with no extra account.`
        : gt`Runs locally with no extra account. Not installed on this host yet.`;
    }
    if (!current.asideSupported) {
      return gt`Not supported on this host.`;
    }
    return current.installed.aside
      ? gt`Uses its built-in browser.`
      : gt`Uses its built-in browser. Not installed on this host yet.`;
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
              footer={
                status.configError
                  ? gt`Could not read the saved browser agent config, so the default backend is in use.`
                  : status.effectiveBackend === "ego"
                    ? gt`Set the Research and Browser & Computer Use pools in Settings › Models.`
                    : gt`Aside uses its built-in browser; ego (lite) runs locally with no extra account.`
              }
            >
              {BROWSER_AGENT_BACKENDS.map((backend, index) => {
                const selectable = isBrowserBackendSelectable(status, backend);
                return (
                  <ListChoiceRow
                    key={backend}
                    label={browserBackendLabel(backend)}
                    description={backendDescription(status, backend)}
                    meta={<InstalledTag installed={status.installed[backend]} />}
                    selected={status.effectiveBackend === backend}
                    separated={index > 0}
                    disabled={saving || !selectable}
                    onPress={() => chooseBackend(backend)}
                  />
                );
              })}
            </SettingsSection>

            <SettingsSection title={gt`Host status`}>
              <ListRowLayout
                label={gt`Platform`}
                detail={platformLabel(status.platform)}
              />
              <HairlineDivider />
              <ListRowLayout
                label="ego (lite)"
                detail={status.installed.ego ? gt`Installed` : gt`Not installed`}
              />
              <HairlineDivider />
              <ListRowLayout
                label="Aside"
                detail={
                  !status.asideSupported
                    ? gt`Not supported`
                    : status.installed.aside
                      ? gt`Installed`
                      : gt`Not installed`
                }
              />
            </SettingsSection>
          </>
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}
