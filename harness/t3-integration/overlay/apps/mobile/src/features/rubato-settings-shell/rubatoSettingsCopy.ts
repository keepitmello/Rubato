// Rubato mobile settings copy: reads the shared Korean dictionary (@t3tools/shared/rubatoI18n.ko.json)
// using the active app locale so strings not present in T3's shipped English catalog still localize cleanly.
import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import { useLocale } from "gt-react-native";

const exactDictionary: Readonly<Record<string, string>> = dictionary.exact;
const MOBILE_EXTRA_KO: Readonly<Record<string, string>> = {
  "Sharing & access": "공유 및 액세스",
};

/** Resolve an English label through Rubato's shared Korean dictionary when Korean is active. */
export function resolveRubatoSettingsCopy(english: string, locale: string): string {
  if (!locale.startsWith("ko")) return english;
  return exactDictionary[english] ?? MOBILE_EXTRA_KO[english] ?? english;
}

export function useRubatoSettingsCopy(): (english: string) => string {
  const locale = useLocale();
  return (english: string) => resolveRubatoSettingsCopy(english, locale);
}

/** Route header titles for Rubato's reorganized 4-group mobile Settings screens. */
const RUBATO_SETTINGS_ROUTE_TITLES: Readonly<Record<string, string>> = {
  SettingsProviderAccounts: "Providers",
  SettingsModels: "Models",
  SettingsCompanions: "Companion",
  SettingsFollowUp: "Chat",
  SettingsKeyboard: "Chat",
  SettingsThreads: "Sessions & Threads",
  SettingsEnvironmentNewThreads: "Sessions & Threads",
  SettingsEnvironmentAgentBehavior: "Sessions & Threads",
  SettingsScheduledTasks: "Scheduled tasks",
  SettingsScheduledTaskNew: "Scheduled tasks",
  SettingsScheduledTaskEdit: "Scheduled tasks",
  SettingsMemory: "Memory",
  SettingsStats: "Stats",
  SettingsEnvironments: "Connections & Devices",
  SettingsVoice: "Voice",
  SettingsBrowserAgent: "Browser agent",
  SettingsAppearance: "Display",
  SettingsOrganization: "Lists & Tabs",
  SettingsProjectGrouping: "Lists & Tabs",
  SettingsNotifications: "Notifications",
  SettingsProjectOverview: "Projects",
  SettingsEnvironmentSourceControl: "Git & Worktrees",
  SettingsWorktrees: "Git & Worktrees",
  SettingsEnvironmentMaintenance: "Advanced",
  SettingsLabs: "Advanced",
  SettingsAbout: "About",
};

export function rubatoSettingsRouteTitle(routeName: string, locale: string): string | undefined {
  const english = RUBATO_SETTINGS_ROUTE_TITLES[routeName];
  return english === undefined ? undefined : resolveRubatoSettingsCopy(english, locale);
}

export function rubatoRouteTitleOption(
  routeName: string,
  locale: string,
  fallback: string | undefined,
): { readonly title: string } | Record<string, never> {
  const title = rubatoSettingsRouteTitle(routeName, locale) ?? fallback;
  return title === undefined ? {} : { title };
}
