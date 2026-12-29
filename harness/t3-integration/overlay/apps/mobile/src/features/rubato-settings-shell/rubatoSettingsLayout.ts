// Mobile 4-group Settings index mirroring Desktop rubatoSettingsRegistry.ts.
// Keeps T3 remnants (Labs, standalone Keyboard/Worktrees/Navigation/Thread rows/Archive)
// out of the top-level index while preserving overflow workspace tabs.
import type { ComponentProps } from "react";

import type { SettingsRow } from "../settings/components/SettingsRow";
import type { SettingsPageTarget } from "../settings/components/settings-page-targets";
import { resolveRubatoSettingsCopy } from "./rubatoSettingsCopy";

export type RubatoSettingsRow = ComponentProps<typeof SettingsRow> & { readonly id: string };

export interface RubatoSettingsSection {
  readonly title?: string;
  readonly rows: readonly RubatoSettingsRow[];
}

export interface BuildRubatoSettingsSectionsInput {
  readonly locale: string;
  readonly savedConnectionsCount: number;
  readonly noServerTargets: boolean;
  readonly selectedProjectLabel?: string | undefined;
  readonly overflowRows?: readonly RubatoSettingsRow[];
}

/**
 * Builds the 4-group cognitive Settings layout:
 *   1. AI: Providers, Models, Companion, Chat, Sessions & Threads, Scheduled tasks, Memory
 *   2. Tools & Connections: Tools, Connections & Devices, Sharing & access, Voice, Browser agent
 *   3. Appearance & Alerts: Display, Lists & Tabs, Notifications
 *   4. Dev & System: Projects, Git & Worktrees, Advanced, About
 */
export function buildRubatoSettingsSections(
  input: BuildRubatoSettingsSectionsInput,
): RubatoSettingsSection[] {
  const t = (english: string) => resolveRubatoSettingsCopy(english, input.locale);
  const page = (
    target: SettingsPageTarget,
    icon: RubatoSettingsRow["icon"],
    englishLabel: string,
    extra?: Pick<RubatoSettingsRow, "disabled" | "value" | "valuePosition">,
  ): RubatoSettingsRow => ({
    id: target,
    icon,
    label: t(englishLabel),
    target,
    ...extra,
  });
  const serverPage = (
    target: SettingsPageTarget,
    icon: RubatoSettingsRow["icon"],
    englishLabel: string,
  ) => page(target, icon, englishLabel, { disabled: input.noServerTargets });

  const sections: RubatoSettingsSection[] = [
    ...(input.overflowRows && input.overflowRows.length > 0
      ? [{ rows: input.overflowRows }]
      : []),
    {
      title: t("AI"),
      rows: [
        page("SettingsProviderAccounts", "person.crop.circle", "Providers"),
        page("SettingsModels", "slider.horizontal.3", "Models"),
        page("SettingsCompanions", "person.2", "Companion"),
        page("SettingsFollowUp", "bubble.left.and.bubble.right", "Chat"),
        page("SettingsThreads", "text.bubble", "Sessions & Threads"),
        page("SettingsScheduledTasks", "calendar.badge.clock", "Scheduled tasks"),
        page("SettingsMemory", "brain", "Memory"),
        page("SettingsStats", "chart.bar.xaxis", "Stats"),
      ],
    },
    {
      title: t("Tools & Connections"),
      rows: [
        serverPage("SettingsTools", "wrench.and.screwdriver", "Tools"),
        page("SettingsEnvironments", "desktopcomputer", "Connections & Devices", {
          value: `${input.savedConnectionsCount}`,
          valuePosition: "trailing",
        }),
        page("SettingsAccess", "person.2", "Sharing & access", {
          disabled: input.savedConnectionsCount === 0,
        }),
        page("SettingsVoice", "mic", "Voice"),
        page("SettingsBrowserAgent", "globe", "Browser agent"),
      ],
    },
    {
      title: t("Appearance & Alerts"),
      rows: [
        page("SettingsAppearance", "paintbrush", "Display"),
        page("SettingsOrganization", "sidebar.left", "Lists & Tabs"),
        page("SettingsNotifications", "bell.badge", "Notifications"),
      ],
    },
    {
      title: t("Dev & System"),
      rows: [
        page(
          "SettingsProjectOverview",
          "folder",
          "Projects",
          input.selectedProjectLabel !== undefined
            ? { value: input.selectedProjectLabel }
            : undefined,
        ),
        serverPage("SettingsEnvironmentSourceControl", "arrow.triangle.branch", "Git & Worktrees"),
        page("SettingsEnvironmentMaintenance", "wrench.and.screwdriver", "Advanced"),
        page("SettingsAbout", "info.circle", "About"),
      ],
    },
  ];
  return sections;
}
