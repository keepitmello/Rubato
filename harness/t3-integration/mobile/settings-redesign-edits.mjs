// Mobile Settings redesign (intent/mobile-settings-redesign/intent.md rev 1):
// Reorganizes mobile Settings into Desktop's 4-group cognitive layout (AI, Tools & Connections,
// Appearance & Alerts, Dev & System) via Desktop's pin-bump resilient architecture:
// - 1-line entry hook in SettingsRouteScreen.tsx -> RubatoSettingsIndexList
// - 1-line nesting/filter gates on stable mobile primitives (SettingsScreen, ScreenScrollView,
//   SettingsSection, SettingsRow, SettingsProjectOverridesSection, BranchNamingSettings)
// - Composite screens (RubatoMobileCompositeSettingsPages.tsx) wrapping real upstream route
//   screens inside RubatoMobileSettingsScope so future upstream additions flow through automatically
// - 1-line chrome-notice gate on SettingsServerControlsRouteScreen.tsx (0 test patches needed)
// - Clean Stack.tsx screen swaps preserving all legacy deep links.

export const mobileSettingsRedesignOverlays = [
  // Shell & consolidated screens (shell-settings-owner)
  'apps/mobile/src/features/rubato-settings-shell/rubatoSettingsCopy.ts',
  'apps/mobile/src/features/rubato-settings-shell/rubatoSettingsLayout.ts',
  'apps/mobile/src/features/rubato-settings-shell/rubatoSettingsLayout.test.ts',
  'apps/mobile/src/features/rubato-settings-shell/rubatoSettingsSearch.ts',
  'apps/mobile/src/features/rubato-settings-shell/rubatoSettingsSearch.test.ts',
  'apps/mobile/src/features/rubato-settings-shell/rubatoSettingsDeepLinks.test.ts',
  'apps/mobile/src/features/rubato-settings-shell/rubatoMobileCatalog.ts',
  'apps/mobile/src/features/rubato-settings-shell/rubatoMobileCatalog.test.ts',
  'apps/mobile/src/features/rubato-settings-shell/rubatoMobileSectionFilter.tsx',
  'apps/mobile/src/features/rubato-settings-shell/rubatoMobileSectionFilter.test.tsx',
  'apps/mobile/src/features/rubato-settings-shell/rubatoSettingsWriteCoordinator.ts',
  'apps/mobile/src/features/rubato-settings-shell/RubatoSettingsIndexList.tsx',
  'apps/mobile/src/features/rubato-settings-shell/RubatoMobileCompositeSettingsPages.tsx',
  'apps/mobile/src/features/rubato-settings-shell/RubatoMobileCompositeSettingsPages.test.tsx',
  'apps/mobile/src/features/rubato-settings-shell/RubatoGitAndWorktreesCoordination.test.tsx',
  'apps/mobile/src/features/rubato-settings-shell/RubatoBranchNamingSettings.tsx',
  'apps/mobile/src/features/rubato-settings-shell/RubatoBranchNamingSettings.test.tsx',
  // Providers with mobile sign-in flows (providers-owner)
  'apps/mobile/src/features/rubato-providers/index.ts',
  'apps/mobile/src/features/rubato-providers/SettingsRubatoProvidersRouteScreen.tsx',
  'apps/mobile/src/features/rubato-providers/RubatoProviderDetailSheet.tsx',
  'apps/mobile/src/features/rubato-providers/RubatoLoginFlowView.tsx',
  'apps/mobile/src/features/rubato-providers/AntigravityProviderSection.tsx',
  'apps/mobile/src/features/rubato-providers/RubatoProviderLogo.tsx',
  'apps/mobile/src/features/rubato-providers/rubatoAuthClient.ts',
  'apps/mobile/src/features/rubato-providers/rubatoProvidersLogic.ts',
  'apps/mobile/src/features/rubato-providers/providerCopy.ts',
  'apps/mobile/src/features/rubato-providers/rubatoProvidersLogic.test.ts',
  // Models, Auto-compact, Browser agent, and Voice (ai-settings-owner)
  'apps/mobile/src/features/rubato-models/modelsApi.ts',
  'apps/mobile/src/features/rubato-models/modelsApi.test.ts',
  'apps/mobile/src/features/rubato-models/SettingsModelsRouteScreen.tsx',
  'apps/mobile/src/features/rubato-ai-settings/autoCompactApi.ts',
  'apps/mobile/src/features/rubato-ai-settings/autoCompactApi.test.ts',
  'apps/mobile/src/features/rubato-ai-settings/AutoCompactSettingsSection.tsx',
  'apps/mobile/src/features/rubato-ai-settings/browserAgentApi.ts',
  'apps/mobile/src/features/rubato-ai-settings/browserAgentApi.test.ts',
  'apps/mobile/src/features/rubato-ai-settings/SettingsBrowserAgentRouteScreen.tsx',
  'apps/mobile/src/features/rubato-ai-settings/SettingsBrowserAgentRouteScreen.test.tsx',
  'apps/mobile/src/features/rubato-ai-settings/voiceSettingsApi.ts',
  'apps/mobile/src/features/rubato-ai-settings/voiceSettingsApi.test.ts',
  'apps/mobile/src/features/rubato-ai-settings/SettingsRubatoVoiceRouteScreen.tsx',
  'apps/mobile/src/features/companions/CompanionNamesSettingsScreen.test.tsx',
  'apps/mobile/src/features/rubato-stats/SettingsStatsRouteScreen.tsx',
  'apps/mobile/src/features/rubato-stats/workTime.ts',
  'apps/mobile/src/features/rubato-stats/workTime.test.ts',
  // Scheduled tasks & Memory (schedule-memory-owner)
  'apps/mobile/src/features/rubato-schedule/index.ts',
  'apps/mobile/src/features/rubato-schedule/scheduleTypes.ts',
  'apps/mobile/src/features/rubato-schedule/scheduleLogic.ts',
  'apps/mobile/src/features/rubato-schedule/scheduleApi.ts',
  'apps/mobile/src/features/rubato-schedule/ScheduleStatusTag.tsx',
  'apps/mobile/src/features/rubato-schedule/TaskDetailSheet.tsx',
  'apps/mobile/src/features/rubato-schedule/TaskDetailSheet.test.tsx',
  'apps/mobile/src/features/rubato-schedule/SettingsRubatoScheduleRouteScreen.test.tsx',
  'apps/mobile/src/features/rubato-schedule/TaskEditorSheet.tsx',
  'apps/mobile/src/features/rubato-schedule/SettingsRubatoScheduleRouteScreen.tsx',
  'apps/mobile/src/features/rubato-schedule/scheduleLogic.test.ts',
  'apps/mobile/src/features/rubato-memory/index.ts',
  'apps/mobile/src/features/rubato-memory/memoryTypes.ts',
  'apps/mobile/src/features/rubato-memory/memoryLogic.ts',
  'apps/mobile/src/features/rubato-memory/memoryApi.ts',
  'apps/mobile/src/features/rubato-memory/MemoryDetailSheet.tsx',
  'apps/mobile/src/features/rubato-memory/SettingsRubatoMemoryRouteScreen.tsx',
  'apps/mobile/src/features/rubato-memory/SettingsRubatoMemoryRouteScreen.test.tsx',
  'apps/mobile/src/features/rubato-memory/memoryLogic.test.ts',
];

export const mobileSettingsRedesignEdits = {
  // Register new Rubato Settings targets alongside existing SettingsCompanions.
  'apps/mobile/src/features/settings/components/settings-page-targets.ts': [
    [
      '  "SettingsLanguage",\n',
      '  "SettingsCompanions",\n  "SettingsModels",\n  "SettingsStats",\n  "SettingsMemory",\n  "SettingsBrowserAgent",\n',
    ],
  ],

  // Non-invasive nesting & filter gates on stable mobile settings primitives.
  'apps/mobile/src/features/settings/components/SettingsScreen.tsx': [
    [
      'import { useSettingsPageBack } from "../useSettingsPageBack";\n',
      'import { useRubatoNestedSettingsPage } from "../../rubato-settings-shell/rubatoMobileSectionFilter";\n',
    ],
    [
      'export function SettingsScreen(\n',
      'export function SettingsScreen(props: Parameters<typeof SettingsScreenBody>[0]) {\n' +
        '  // Rubato: composite pages wrap upstream route screens inside one outer SettingsScreen.\n' +
        '  if (useRubatoNestedSettingsPage()) return <>{props.children}</>;\n' +
        '  return <SettingsScreenBody {...props} />;\n' +
        '}\n\n' +
        'function SettingsScreenBody(\n',
      'replace',
    ],
  ],

  'apps/mobile/src/features/settings/ThreadSettingsSections.tsx': [
    [
      'function MachineBetaSection({\n',
      'export function MachineBetaSection({\n',
      'replace',
    ],
  ],

  'apps/mobile/src/components/ui/ScreenScrollView.tsx': [
    [
      'import { NativeScrollView as ScrollView } from "../../native/NativeScrollViewMarker";\n',
      'import { useRubatoNestedSettingsPage } from "../../features/rubato-settings-shell/rubatoMobileSectionFilter";\n',
    ],
    [
      '  const surface = use(ScreenScrollViewSurface);\n',
      '  const surface = use(ScreenScrollViewSurface);\n' +
        '  if (useRubatoNestedSettingsPage()) return <>{props.children}</>;\n',
      'replace',
    ],
  ],

  'apps/mobile/src/features/settings/components/SettingsSection.tsx': [
    [
      'import { ListSection } from "../../../components/ui/ListSection";\n',
      'import {\n  matchesRubatoMobileSectionFilter,\n  useRubatoMobileSectionFilter,\n} from "../../rubato-settings-shell/rubatoMobileSectionFilter";\n',
    ],
    [
      '  if (!use(SettingsSidebarContext)) return <ListSection {...props} />;\n',
      '  const sidebar = use(SettingsSidebarContext);\n' +
        '  const sectionFilter = useRubatoMobileSectionFilter();\n' +
        '  if (sectionFilter && !matchesRubatoMobileSectionFilter(props.title, props.children, sectionFilter)) return null;\n' +
        '  if (!sidebar) return <ListSection {...props} />;\n',
      'replace',
    ],
  ],

  'apps/mobile/src/features/settings/components/SettingsRow.tsx': [
    [
      'import { openSettings, pushSettingsPage } from "../settings-navigation";\n',
      'import {\n  matchesRubatoMobileRowFilter,\n  useRubatoMobileSectionFilter,\n} from "../../rubato-settings-shell/rubatoMobileSectionFilter";\n',
    ],
    [
      '  const inList = ["Home", "Settings"].includes(useRoute().name);\n',
      '  const inList = ["Home", "Settings"].includes(useRoute().name);\n' +
        '  const sectionFilter = useRubatoMobileSectionFilter();\n' +
        '  if (sectionFilter && !matchesRubatoMobileRowFilter(props.target, sectionFilter)) return null;\n',
      'replace',
    ],
  ],

  'apps/mobile/src/features/settings/components/SettingsProjectOverridesSection.tsx': [
    [
      'import { SettingsSection } from "./SettingsSection";\n',
      'import { useRubatoHideProjectOverrides } from "../../rubato-settings-shell/rubatoMobileSectionFilter";\n',
    ],
    [
      '  const gt = useGT();\n',
      '  const gt = useGT();\n  if (useRubatoHideProjectOverrides()) return null;\n',
      'replace',
    ],
  ],

  'apps/mobile/src/features/settings/components/BranchNamingSettings.tsx': [
    [
      'import { SettingsSection } from "./SettingsSection";\n',
      'import { RubatoBranchNamingSettings } from "../../rubato-settings-shell/RubatoBranchNamingSettings";\n' +
        'import { useRubatoNestedSettingsPage } from "../../rubato-settings-shell/rubatoMobileSectionFilter";\n',
    ],
    [
      'export function BranchNamingSettings(props: {\n',
      'export function BranchNamingSettings(props: Parameters<typeof UpstreamBranchNamingSettings>[0]) {\n' +
        '  // Rubato: Git & Worktrees uses static branch prefix only (no unsupported AI instructions).\n' +
        '  if (useRubatoNestedSettingsPage()) {\n' +
        '    return (\n' +
        '      <RubatoBranchNamingSettings\n' +
        '        mode={props.mode}\n' +
        '        prefix={props.prefix}\n' +
        '        disabled={props.disabled.prefix || props.disabled.mode}\n' +
        '        onChange={props.onChange}\n' +
        '      />\n' +
        '    );\n' +
        '  }\n' +
        '  return <UpstreamBranchNamingSettings {...props} />;\n' +
        '}\n\n' +
        'function UpstreamBranchNamingSettings(props: {\n',
      'replace',
    ],
  ],

  // 1-line entry hook in SettingsRouteScreen.tsx -> RubatoSettingsIndexList.
  'apps/mobile/src/features/settings/SettingsRouteScreen.tsx': [
    [
      'import { SettingsScreen } from "./components/SettingsScreen";\n',
      'import { RubatoSettingsIndexList } from "../rubato-settings-shell/RubatoSettingsIndexList";\n',
    ],
    [
      '  return hasCloudPublicConfig() ? <ConfiguredSettingsRouteScreen /> : <LocalSettingsRouteScreen />;\n',
      '  return <RubatoSettingsIndexList />;\n',
      'replace',
    ],
  ],

  // Coordinate writes across composed ServerSettingsDetail halves and deduplicate ManagedPolicyNotice.
  'apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.tsx': [
    [
      'import { SettingsProjectOverridesSection } from "./components/SettingsProjectOverridesSection";\n',
      'import {\n  useRubatoSharedServerSettingsWriter,\n  useRubatoSuppressChromeNotice,\n} from "../rubato-settings-shell/rubatoMobileSectionFilter";\n',
    ],
    [
      '  const writeSettings = useSettingsWriter();\n',
      '  const writeSettings = useSettingsWriter();\n  const sharedWriter = useRubatoSharedServerSettingsWriter();\n',
      'replace',
    ],
    [
      '  const write = (patch: ServerSettingsPatch) => {\n',
      '  const write = (patch: ServerSettingsPatch) => {\n    if (sharedWriter) {\n      sharedWriter.write(patch);\n      return;\n    }\n',
      'replace',
    ],
    [
      '  const disabled = !canWriteSettings || pendingWrites > 0 || !hasConnectedSelection;\n',
      '  const disabled =\n    !canWriteSettings || pendingWrites > 0 || (sharedWriter?.pending ?? false) || !hasConnectedSelection;\n',
      'replace',
    ],
    [
      'function ManagedPolicyNotice(props: { readonly targets: readonly ScopedMobileSettingsTarget[] }) {\n',
      'function ManagedPolicyNotice(props: { readonly targets: readonly ScopedMobileSettingsTarget[] }) {\n' +
        '  if (useRubatoSuppressChromeNotice()) return null;\n',
      'replace',
    ],
  ],

  // Wire Rubato screens into Stack.tsx while keeping backwards-compatible route names and deep links.
  'apps/mobile/src/Stack.tsx': [
    [
      'import { msg, T, useGT, useMessages, type Msg } from "gt-react-native";\n',
      'import { msg, T, useGT, useLocale, useMessages, type Msg } from "gt-react-native";\n',
      'replace',
    ],
    [
      'import { SettingsAboutRouteScreen } from "./features/settings/SettingsAboutRouteScreen";\n',
      'import { SettingsRubatoProvidersRouteScreen } from "./features/rubato-providers";\n' +
        'import { SettingsModelsRouteScreen } from "./features/rubato-models/SettingsModelsRouteScreen";\n' +
        'import { SettingsBrowserAgentRouteScreen } from "./features/rubato-ai-settings/SettingsBrowserAgentRouteScreen";\n' +
        'import { SettingsRubatoVoiceRouteScreen } from "./features/rubato-ai-settings/SettingsRubatoVoiceRouteScreen";\n' +
        'import {\n  SettingsRubatoScheduleNewRouteScreen,\n  SettingsRubatoScheduleRouteScreen,\n} from "./features/rubato-schedule";\n' +
        'import { SettingsStatsRouteScreen } from "./features/rubato-stats/SettingsStatsRouteScreen";\n' +
        'import { SettingsRubatoMemoryRouteScreen } from "./features/rubato-memory";\n' +
        'import {\n' +
        '  RubatoAdvancedSettingsRouteScreen,\n' +
        '  RubatoChatSettingsRouteScreen,\n' +
        '  RubatoDisplaySettingsRouteScreen,\n' +
        '  RubatoGitAndWorktreesRouteScreen,\n' +
        '  RubatoListsAndTabsSettingsRouteScreen,\n' +
        '  RubatoSessionsAndThreadsRouteScreen,\n' +
        '} from "./features/rubato-settings-shell/RubatoMobileCompositeSettingsPages";\n' +
        'import { rubatoRouteTitleOption } from "./features/rubato-settings-shell/rubatoSettingsCopy";\n',
    ],
    [
      '  SettingsAbout: msg("About"),\n',
      '  SettingsModels: msg("Models"),\n  SettingsStats: msg("Stats"),\n  SettingsMemory: msg("Memory"),\n  SettingsBrowserAgent: msg("Browser agent"),\n',
    ],
    [
      '  SettingsEnvironmentNewThreads: createNativeStackScreen({\n    screen: SettingsThreadsRouteScreen,\n',
      '  SettingsEnvironmentNewThreads: createNativeStackScreen({\n    screen: RubatoSessionsAndThreadsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsEnvironmentSourceControl: createNativeStackScreen({\n    screen: SettingsEnvironmentSourceControlRouteScreen,\n',
      '  SettingsEnvironmentSourceControl: createNativeStackScreen({\n    screen: RubatoGitAndWorktreesRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsEnvironmentAgentBehavior: createNativeStackScreen({\n    screen: SettingsThreadsRouteScreen,\n',
      '  SettingsEnvironmentAgentBehavior: createNativeStackScreen({\n    screen: RubatoSessionsAndThreadsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsWorktrees: createNativeStackScreen({\n    screen: SettingsWorktreesRouteScreen,\n',
      '  SettingsWorktrees: createNativeStackScreen({\n    screen: RubatoGitAndWorktreesRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsProviderAccounts: createNativeStackScreen({\n    screen: SettingsProviderAccountsRouteScreen,\n',
      '  SettingsProviderAccounts: createNativeStackScreen({\n    screen: SettingsRubatoProvidersRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsLabs: createNativeStackScreen({\n    screen: SettingsLabsRouteScreen,\n',
      '  SettingsLabs: createNativeStackScreen({\n    screen: RubatoAdvancedSettingsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsEnvironmentMaintenance: createNativeStackScreen({\n    screen: SettingsEnvironmentMaintenanceRouteScreen,\n',
      '  SettingsEnvironmentMaintenance: createNativeStackScreen({\n    screen: RubatoAdvancedSettingsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsThreads: createNativeStackScreen({\n    screen: SettingsThreadsRouteScreen,\n',
      '  SettingsThreads: createNativeStackScreen({\n    screen: RubatoSessionsAndThreadsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsAbout: createNativeStackScreen({\n',
      '  SettingsModels: createNativeStackScreen({\n    screen: SettingsModelsRouteScreen,\n    linking: "settings/models",\n    options: settingsPage(),\n  }),\n  SettingsStats: createNativeStackScreen({\n    screen: SettingsStatsRouteScreen,\n    linking: "settings/stats",\n    options: settingsPage(),\n  }),\n  SettingsMemory: createNativeStackScreen({\n    screen: SettingsRubatoMemoryRouteScreen,\n    linking: "settings/memory",\n    options: settingsPage(),\n  }),\n  SettingsBrowserAgent: createNativeStackScreen({\n    screen: SettingsBrowserAgentRouteScreen,\n    linking: "settings/browser-agent",\n    options: settingsPage(),\n  }),\n',
    ],
    [
      '  SettingsAppearance: createNativeStackScreen({\n    screen: SettingsAppearanceRouteScreen,\n',
      '  SettingsAppearance: createNativeStackScreen({\n    screen: RubatoDisplaySettingsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsProjectGrouping: createNativeStackScreen({\n    screen: SettingsProjectGroupingRouteScreen,\n',
      '  SettingsProjectGrouping: createNativeStackScreen({\n    screen: RubatoListsAndTabsSettingsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsOrganization: createNativeStackScreen({\n    screen: SettingsProjectGroupingRouteScreen,\n    linking: "settings/organization",\n',
      '  SettingsOrganization: createNativeStackScreen({\n    screen: RubatoListsAndTabsSettingsRouteScreen,\n    linking: { path: "settings/lists-tabs", alias: ["settings/organization"] },\n',
      'replace',
    ],
    [
      '  SettingsKeyboard: createNativeStackScreen({\n    screen: SettingsKeyboardRouteScreen,\n',
      '  SettingsKeyboard: createNativeStackScreen({\n    screen: RubatoChatSettingsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsVoice: createNativeStackScreen({\n    screen: SettingsVoiceRouteScreen,\n',
      '  SettingsVoice: createNativeStackScreen({\n    screen: SettingsRubatoVoiceRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsFollowUp: createNativeStackScreen({\n    screen: SettingsFollowUpRouteScreen,\n',
      '  SettingsFollowUp: createNativeStackScreen({\n    screen: RubatoChatSettingsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsScheduledTasks: createNativeStackScreen({\n    screen: SettingsScheduledTasksRouteScreen,\n',
      '  SettingsScheduledTasks: createNativeStackScreen({\n    screen: SettingsRubatoScheduleRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsScheduledTaskNew: createNativeStackScreen({\n    screen: SettingsScheduledTaskNewRouteScreen,\n',
      '  SettingsScheduledTaskNew: createNativeStackScreen({\n    screen: SettingsRubatoScheduleNewRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsScheduledTaskEdit: createNativeStackScreen({\n    screen: SettingsScheduledTaskEditRouteScreen,\n',
      '  SettingsScheduledTaskEdit: createNativeStackScreen({\n    screen: SettingsRubatoScheduleRouteScreen,\n',
      'replace',
    ],
    [
      '  const resolve = useMessages();\n',
      '  const resolve = useMessages();\n  const locale = useLocale();\n',
      'replace',
    ],
    [
      '          ...(title === undefined ? {} : { title }),\n',
      '          ...rubatoRouteTitleOption(route.name, locale, title),\n',
      'replace',
    ],
  ],
};
