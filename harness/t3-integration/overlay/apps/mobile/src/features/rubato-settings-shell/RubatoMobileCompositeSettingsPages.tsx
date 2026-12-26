// Composite mobile Settings screens mirroring Desktop's RubatoCompositeSettingsPages.tsx.
// Composes real upstream T3 route screens inside RubatoMobileSettingsScope so future upstream
// additions flow through automatically without duplicating upstream UI or patching big JSX blocks.
import {
  AuthSettingsWriteScope,
  type ProjectScopedServerSettingKey,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useMemo, type ComponentProps, type ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentsWithScope } from "../../state/session";
import { AutoCompactSettingsSection } from "../rubato-ai-settings/AutoCompactSettingsSection";
import { ThreadListVisibilitySettings } from "../rubato-shell/threadListVisibility";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsProjectOverridesSection } from "../settings/components/SettingsProjectOverridesSection";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { resolveMobileSettingsTargets } from "../settings/settings-scoped-server";
import { SettingsAppearanceRouteScreen } from "../settings/SettingsAppearanceRouteScreen";
import { SettingsFollowUpRouteScreen } from "../settings/SettingsFollowUpRouteScreen";
import { SettingsKeyboardRouteScreen } from "../settings/SettingsKeyboardRouteScreen";
import { LanguageSettingsSection } from "../settings/SettingsLanguageRouteScreen";
import { SettingsNavigationRouteScreen } from "../settings/SettingsNavigationRouteScreen";
import { SettingsProjectGroupingRouteScreen } from "../settings/SettingsProjectGroupingRouteScreen";
import {
  SettingsEnvironmentMaintenanceRouteScreen,
  SettingsEnvironmentSourceControlRouteScreen,
  SettingsThreadsRouteScreen,
  SettingsWorktreesRouteScreen,
} from "../settings/SettingsServerControlsRouteScreen";
import { MachineBetaSection } from "../settings/ThreadSettingsSections";
import { RubatoMobileSettingsScope } from "./rubatoMobileSectionFilter";
import { useRubatoSettingsCopy } from "./rubatoSettingsCopy";
import { useRubatoServerSettingsCoordinator } from "./rubatoSettingsWriteCoordinator";

export const GIT_AND_WORKTREE_PROJECT_KEYS: readonly ProjectScopedServerSettingKey[] = [
  "defaultAutoPull",
  "removeAgentCreditsOnMerge",
  "newWorktreesStartFromOrigin",
  "worktreeSubmodules",
  "branchNamingMode",
  "branchNamePrefix",
];

function RubatoMobileSettingsPage(props: {
  readonly title: string;
  readonly menus?: ComponentProps<typeof SettingsScreen>["menus"];
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={props.title} {...(props.menus ? { menus: props.menus } : {})}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {props.children}
      </ScrollView>
    </SettingsScreen>
  );
}

/** AI › Chat: Follow-up behavior (+ Opening threads / Attachments / Feedback) + Hardware Return key. */
export function RubatoChatSettingsRouteScreen() {
  const t = useRubatoSettingsCopy();
  return (
    <RubatoMobileSettingsPage title={t("Chat")}>
      <RubatoMobileSettingsScope>
        <SettingsFollowUpRouteScreen />
      </RubatoMobileSettingsScope>
      <View className="gap-3">
        <RubatoMobileSettingsScope>
          <SettingsKeyboardRouteScreen />
        </RubatoMobileSettingsScope>
      </View>
    </RubatoMobileSettingsPage>
  );
}

/** Appearance & Alerts › Display: Appearance sections (minus Thread rows link) + Language. */
export function RubatoDisplaySettingsRouteScreen() {
  const t = useRubatoSettingsCopy();
  return (
    <RubatoMobileSettingsPage title={t("Display")}>
      <RubatoMobileSettingsScope excludeRowTargets={["SettingsThreadRows"]}>
        <SettingsAppearanceRouteScreen />
      </RubatoMobileSettingsScope>
      <LanguageSettingsSection />
    </RubatoMobileSettingsPage>
  );
}

/**
 * Appearance & Alerts › Lists & Tabs (mobile counterpart to Desktop Sidebar):
 * Navigation tabs order/visibility + Thread rows entry + Project grouping / Working / New threads.
 */
export function RubatoListsAndTabsSettingsRouteScreen() {
  const gt = useGT();
  const t = useRubatoSettingsCopy();
  return (
    <RubatoMobileSettingsPage title={t("Lists & Tabs")}>
      <View className="gap-4">
        <RubatoMobileSettingsScope>
          <SettingsNavigationRouteScreen />
        </RubatoMobileSettingsScope>
      </View>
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
      <RubatoMobileSettingsScope excludeRowTargets={["SettingsLanguage"]}>
        <SettingsProjectGroupingRouteScreen />
      </RubatoMobileSettingsScope>
    </RubatoMobileSettingsPage>
  );
}

/**
 * AI › Sessions & Threads: Auto-compact + Thread list visibility + upstream Threads server settings
 * (filtering out the unsupported Preview browser toggle).
 */
export function RubatoSessionsAndThreadsRouteScreen() {
  const gt = useGT();
  const t = useRubatoSettingsCopy();
  const environmentMenu = useSettingsEnvironmentMenu();
  return (
    <RubatoMobileSettingsPage title={t("Sessions & Threads")} menus={[environmentMenu]}>
      <AutoCompactSettingsSection />
      <ThreadListVisibilitySettings />
      <RubatoMobileSettingsScope excludeTitles={[gt`Preview browser`]}>
        <SettingsThreadsRouteScreen />
      </RubatoMobileSettingsScope>
    </RubatoMobileSettingsPage>
  );
}

/**
 * Dev & System › Git & Worktrees: composes Source control & issues + Worktrees with a single
 * unified project-overrides card, a single disconnected/policy notice, and static branch prefix only.
 */
export function RubatoGitAndWorktreesRouteScreen() {
  const gt = useGT();
  const t = useRubatoSettingsCopy();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const projectSelected = selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const hasConnectedSelection = targets.length > 0;
  const writableEnvironments = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const canWriteSettings =
    targets.length > 0 &&
    targets.every((target) => writableEnvironments.has(target.environment.environmentId));
  const coordinator = useRubatoServerSettingsCoordinator({
    targets,
    projectSelected,
  });
  const sharedWriter = useMemo(
    () => ({ pending: coordinator.pending, write: coordinator.write }),
    [coordinator.pending, coordinator.write],
  );

  return (
    <RubatoMobileSettingsPage title={t("Git & Worktrees")} menus={[environmentMenu]}>
      {!hasConnectedSelection ? (
        <RubatoMobileSettingsScope>
          <SettingsEnvironmentSourceControlRouteScreen />
        </RubatoMobileSettingsScope>
      ) : (
        <>
          {projectSelected ? (
            <SettingsProjectOverridesSection
              projectLabel={selectedProject?.label ?? gt`Unavailable project`}
              hasOverrides={targets.some((target) =>
                GIT_AND_WORKTREE_PROJECT_KEYS.some((key) => target.sources[key] === "project"),
              )}
              pending={coordinator.pending}
              disabled={!canWriteSettings}
              onClear={() => coordinator.clear(GIT_AND_WORKTREE_PROJECT_KEYS)}
            />
          ) : null}
          <RubatoMobileSettingsScope hideProjectOverrides serverSettingsWriter={sharedWriter}>
            <SettingsEnvironmentSourceControlRouteScreen />
          </RubatoMobileSettingsScope>
          <RubatoMobileSettingsScope
            hideProjectOverrides
            suppressChromeNotice
            serverSettingsWriter={sharedWriter}
          >
            <SettingsWorktreesRouteScreen />
          </RubatoMobileSettingsScope>
          <MachineBetaSection
            title={gt`Fast worktree checkout`}
            icon="bolt.circle"
            capability="fastWorktreeCheckout"
            setting="fastWorktreeCheckout"
            description={gt`On Windows and Linux, prepares a new thread’s worktree while you type. If you don’t send, it’s deleted after five minutes. On a Mac, clones new worktrees from a cached checkout, which is deleted when you turn this off.`}
          />
        </>
      )}
    </RubatoMobileSettingsPage>
  );
}

/** Dev & System › Advanced: upstream Maintenance settings + DB pruning + Archive entry. */
export function RubatoAdvancedSettingsRouteScreen() {
  const gt = useGT();
  const t = useRubatoSettingsCopy();
  const environmentMenu = useSettingsEnvironmentMenu();
  return (
    <RubatoMobileSettingsPage title={t("Advanced")} menus={[environmentMenu]}>
      <RubatoMobileSettingsScope>
        <SettingsEnvironmentMaintenanceRouteScreen />
      </RubatoMobileSettingsScope>
      <MachineBetaSection
        title={gt`Delete old tool calls`}
        icon="trash"
        capability="deleteOldToolCalls"
        setting="deleteOldToolCalls"
        description={gt`Permanently delete tool calls and reasoning after a subagent is idle for 2 days or another thread for 30 days, and long tool input and output from before a compaction after 2 days. Messages and answers stay. Runs only when the database is over 1 GiB.`}
      />
      <SettingsSection title={t("Archive")}>
        <SettingsRow icon="archivebox" label={t("Archived threads")} target="SettingsArchive" />
      </SettingsSection>
    </RubatoMobileSettingsPage>
  );
}
