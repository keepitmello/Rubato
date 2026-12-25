// Consolidated Appearance & Alerts › Lists & Tabs screen (mobile counterpart to Desktop Sidebar):
// Navigation tabs order/visibility + Thread rows layout entry + Project grouping +
// Working section (Automatic ordering) + New thread defaults.
import { useAtomValue } from "@effect/atom-react";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react-native";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import {
  mobileProjectGroupingModePatch,
  resolveMobileProjectGroupingSettings,
} from "../../state/project-grouping";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import {
  moveNavigationTab,
  navigationCustomizationAvailable,
  resolveHiddenNavigationTabs,
  toggleNavigationTabVisibility,
} from "../layout/workspace/navigation-tab-order";
import {
  NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useEnabledNavigationTabs,
  useNavigationTabOrder,
} from "../layout/workspace/navigation-tabs";
import { resolveWorkspaceTabOrder } from "../layout/workspace/workspace-tabs-state";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { NewThreadSettingsSection, WorkingSectionSettings } from "../settings/ThreadSettingsSections";
import { useRubatoSettingsCopy } from "./rubatoSettingsCopy";

const GROUPING_OPTIONS: ReadonlyArray<{
  readonly mode: SidebarProjectGroupingMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "repository",
    label: msg("Group by repository"),
    description: msg("Matching repositories appear as one project."),
  },
  {
    mode: "repository_path",
    label: msg("Group by repository path"),
    description: msg("Keep monorepo paths separate."),
  },
  {
    mode: "separate",
    label: msg("Keep separate"),
    description: msg("Show every workspace as its own project."),
  },
];

export function RubatoListsAndTabsSettingsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const t = useRubatoSettingsCopy();
  const insets = useSafeAreaInsets();
  const order = useNavigationTabOrder();
  const { layout } = useAdaptiveWorkspaceLayout();
  const capacity = Platform.OS === "android" && layout.usesSplitView ? 5 : 4;
  const enabled = useEnabledNavigationTabs();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const hidden = resolveHiddenNavigationTabs(
    AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value.hiddenNavigationTabs : undefined,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferencesReady = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const customizable = navigationCustomizationAvailable();
  const tabsReady = customizable && preferencesReady;
  const selectedGrouping = AsyncResult.isSuccess(preferencesResult)
    ? resolveMobileProjectGroupingSettings(preferencesResult.value).sidebarProjectGroupingMode
    : null;

  return (
    <SettingsScreen title={t("Lists & Tabs")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {customizable ? (
          <View className="gap-3">
            <SettingsSection
              title={gt`Tab order`}
              footer={gt`Phones show the first four enabled sections; Android tablet rails show all enabled sections. Remaining sections appear at the top of Settings. Hidden sections appear only here. Settings always stays last. Saved on this device.`}
            >
              {order.map((tab, index) => (
                <View
                  key={tab}
                  className="flex-row items-center gap-3 px-4 py-3 border-border-subtle"
                  style={index > 0 ? { borderTopWidth: StyleSheet.hairlineWidth } : undefined}
                >
                  <SymbolView
                    name={NAVIGATION_TAB_ICONS[tab]}
                    size={22}
                    tintColorClassName="accent-icon"
                  />
                  <View className="flex-1">
                    <Text>{m(WORKSPACE_TAB_LABELS[tab])}</Text>
                    <Text className="text-xs text-foreground-muted">
                      {hidden.includes(tab)
                        ? gt({ context: "navigation tab visibility status" })`Hidden`
                        : enabled.indexOf(tab) < capacity
                          ? gt`Tab ${{ position: enabled.indexOf(tab) + 1 }}`
                          : gt`In Settings`}
                    </Text>
                  </View>
                  <IconButton
                    icon={hidden.includes(tab) ? "eye.slash" : "eye"}
                    accessibilityLabel={
                      hidden.includes(tab)
                        ? gt`Show ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }}`
                        : gt`Hide ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }}`
                    }
                    disabled={!tabsReady}
                    onPress={() => {
                      void savePreferences({
                        transform: (current) => ({
                          hiddenNavigationTabs: toggleNavigationTabVisibility(
                            current.hiddenNavigationTabs,
                            tab,
                          ),
                        }),
                      });
                    }}
                  />
                  <IconButton
                    icon="arrow.up"
                    accessibilityLabel={gt`Move ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }} up`}
                    disabled={!tabsReady || index === 0}
                    onPress={() => {
                      void savePreferences({
                        transform: (current) => ({
                          navigationTabOrder: moveNavigationTab(
                            resolveWorkspaceTabOrder(current.navigationTabOrder),
                            tab,
                            index - 1,
                          ),
                        }),
                      });
                    }}
                  />
                  <IconButton
                    icon="arrow.down"
                    accessibilityLabel={gt`Move ${{ tab: m(WORKSPACE_TAB_LABELS[tab]) }} down`}
                    disabled={!tabsReady || index === order.length - 1}
                    onPress={() => {
                      void savePreferences({
                        transform: (current) => ({
                          navigationTabOrder: moveNavigationTab(
                            resolveWorkspaceTabOrder(current.navigationTabOrder),
                            tab,
                            index + 1,
                          ),
                        }),
                      });
                    }}
                  />
                </View>
              ))}
            </SettingsSection>
            <Button
              label={gt`Reset tabs`}
              tone="text"
              disabled={!tabsReady}
              onPress={() => {
                void savePreferences({ navigationTabOrder: [], hiddenNavigationTabs: [] });
              }}
            />
          </View>
        ) : null}

        <SettingsSection
          title={gt`Thread rows`}
          footer={t("Choose what each thread row shows and how items are arranged.")}
        >
          <SettingsRow
            icon="text.alignleft"
            label={t("Customize thread rows")}
            target="SettingsThreadRows"
          />
        </SettingsSection>

        <SettingsSection title={gt`Project grouping`}>
          {GROUPING_OPTIONS.map((option, index) => (
            <SettingsChoiceRow
              key={option.mode}
              label={m(option.label)}
              description={m(option.description)}
              selected={selectedGrouping === option.mode}
              separated={index > 0}
              disabled={!preferencesReady}
              onPress={() => {
                void savePreferences(mobileProjectGroupingModePatch(option.mode));
              }}
            />
          ))}
        </SettingsSection>

        <WorkingSectionSettings />
        <NewThreadSettingsSection />
      </ScrollView>
    </SettingsScreen>
  );
}
