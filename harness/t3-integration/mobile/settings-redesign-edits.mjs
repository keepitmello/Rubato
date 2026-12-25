// Mobile Settings redesign (intent/mobile-settings-redesign/intent.md rev 1):
// Reorganizes mobile Settings into Desktop's 4-group cognitive layout (AI, Tools & Connections,
// Appearance & Alerts, Dev & System), replaces T3 remnants (upstream Providers, Scheduled tasks,
// Voice, Labs, preview browser toggle, AI branch instructions, standalone Keyboard/General/
// Worktrees/Navigation/Thread rows/Archive) with live Rubato screens, and integrates all four
// workstreams (rubato-providers, rubato-models/rubato-ai-settings, rubato-schedule/rubato-memory,
// and rubato-settings-shell).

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
  'apps/mobile/src/features/rubato-settings-shell/RubatoChatSettingsRouteScreen.tsx',
  'apps/mobile/src/features/rubato-settings-shell/RubatoDisplaySettingsRouteScreen.tsx',
  'apps/mobile/src/features/rubato-settings-shell/RubatoListsAndTabsSettingsRouteScreen.tsx',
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
  'apps/mobile/src/features/rubato-ai-settings/voiceSettingsApi.ts',
  'apps/mobile/src/features/rubato-ai-settings/voiceSettingsApi.test.ts',
  'apps/mobile/src/features/rubato-ai-settings/SettingsRubatoVoiceRouteScreen.tsx',
  'apps/mobile/src/features/companions/CompanionNamesSettingsScreen.test.tsx',
  // Scheduled tasks & Memory (schedule-memory-owner)
  'apps/mobile/src/features/rubato-schedule/index.ts',
  'apps/mobile/src/features/rubato-schedule/scheduleTypes.ts',
  'apps/mobile/src/features/rubato-schedule/scheduleLogic.ts',
  'apps/mobile/src/features/rubato-schedule/scheduleApi.ts',
  'apps/mobile/src/features/rubato-schedule/ScheduleStatusTag.tsx',
  'apps/mobile/src/features/rubato-schedule/TaskDetailSheet.tsx',
  'apps/mobile/src/features/rubato-schedule/TaskEditorSheet.tsx',
  'apps/mobile/src/features/rubato-schedule/SettingsRubatoScheduleRouteScreen.tsx',
  'apps/mobile/src/features/rubato-schedule/scheduleLogic.test.ts',
  'apps/mobile/src/features/rubato-memory/index.ts',
  'apps/mobile/src/features/rubato-memory/memoryTypes.ts',
  'apps/mobile/src/features/rubato-memory/memoryLogic.ts',
  'apps/mobile/src/features/rubato-memory/memoryApi.ts',
  'apps/mobile/src/features/rubato-memory/MemoryDetailSheet.tsx',
  'apps/mobile/src/features/rubato-memory/SettingsRubatoMemoryRouteScreen.tsx',
  'apps/mobile/src/features/rubato-memory/memoryLogic.test.ts',
];

export const mobileSettingsRedesignEdits = {
  // Register new Rubato Settings targets alongside existing SettingsCompanions.
  'apps/mobile/src/features/settings/components/settings-page-targets.ts': [
    [
      '  "SettingsLanguage",\n',
      '  "SettingsCompanions",\n  "SettingsModels",\n  "SettingsMemory",\n  "SettingsBrowserAgent",\n',
    ],
  ],

  // Wire 4-group Settings index and bilingual English/Korean search.
  'apps/mobile/src/features/settings/SettingsRouteScreen.tsx': [
    [
      'import { filterSettingsSections } from "./settings-search";\n',
      'import { buildRubatoSettingsSections } from "../rubato-settings-shell/rubatoSettingsLayout";\nimport { filterRubatoSettingsSections } from "../rubato-settings-shell/rubatoSettingsSearch";\n',
      'replace',
    ],
    [
      'import { useGT, useMessages } from "gt-react-native";\n',
      'import { useGT, useLocale, useMessages } from "gt-react-native";\n',
      'replace',
    ],
    [
      'function SettingsList(props: { readonly connections: readonly SettingsListRow[] }) {\n  const gt = useGT();\n  const m = useMessages();\n  // UIKit\'s scroll-edge material takes the scroll view\'s own color; like the chat list, match\n  // the sidebar\'s surface so the bar doesn\'t darken over content at rest.\n  // Grouped cards only lift off the screen surface; the drawer is as dark as they are.\n  const listSurface = use(SettingsSidebarContext) ? "bg-drawer" : "bg-screen";\n  const insets = useSafeAreaInsets();\n  // UIKit insets the scroll view by its column\'s safe area, which this context can report as 0.\n  const bottomSafeArea = useNativeColumnLayoutMetrics()?.safeArea.bottom ?? insets.bottom;\n  const workspace = useWorkspaceTabControls();\n  const query = useWorkspaceTabsSelector((state) => state.tabs.settings.query) ?? "";\n  const overflowRows = useOverflowRows();\n  const indexSections = useSettingsIndexSections();\n  const sections = filterSettingsSections(\n    [{ rows: overflowRows }, { title: gt`Connections`, rows: props.connections }, ...indexSections],\n    query,\n    m,\n  );',
      'function SettingsList(props: { readonly connections: readonly SettingsListRow[] }) {\n  void props.connections;\n  const gt = useGT();\n  // UIKit\'s scroll-edge material takes the scroll view\'s own color; like the chat list, match\n  // the sidebar\'s surface so the bar doesn\'t darken over content at rest.\n  // Grouped cards only lift off the screen surface; the drawer is as dark as they are.\n  const listSurface = use(SettingsSidebarContext) ? "bg-drawer" : "bg-screen";\n  const insets = useSafeAreaInsets();\n  // UIKit insets the scroll view by its column\'s safe area, which this context can report as 0.\n  const bottomSafeArea = useNativeColumnLayoutMetrics()?.safeArea.bottom ?? insets.bottom;\n  const workspace = useWorkspaceTabControls();\n  const query = useWorkspaceTabsSelector((state) => state.tabs.settings.query) ?? "";\n  const overflowRows = useOverflowRows();\n  const indexSections = useSettingsIndexSections(overflowRows);\n  const sections = filterRubatoSettingsSections(indexSections, query);',
      'replace',
    ],
    [
      'function useSettingsIndexSections(): SettingsListSection[] {\n  const gt = useGT();\n  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();\n  const noServerTargets = selectedTargets.length === 0;\n  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);\n  const scopedProjectMembers =\n    selectedProject?.members\n      .map((member) => member.project)\n      .filter((project) =>\n        selectedTargets.some((target) => target.environmentId === project.environmentId),\n      ) ?? [];\n  const projectLabel =\n    selectedProject && scopedProjectMembers.length > 0\n      ? deriveProjectGroupLabel({\n          groupKey: selectedProject.key,\n          representative: scopedProjectMembers[0]!,\n          members: scopedProjectMembers,\n        })\n      : (selectedProject?.label ?? gt`Unavailable project`);\n  const page = (\n    target: SettingsPageTarget,\n    icon: SettingsListRow["icon"],\n    label: string,\n    extra?: Pick<SettingsListRow, "disabled" | "value">,\n  ): SettingsListRow => ({ id: target, icon, label, target, ...extra });\n  const serverPage = (target: SettingsPageTarget, icon: SettingsListRow["icon"], label: string) =>\n    page(target, icon, label, { disabled: noServerTargets });\n  // The same pages and groups as Settings on web, minus what mobile has no setting for.\n  return [\n    {\n      rows: [\n        page("SettingsOrganization", "gearshape", gt`General`),\n        page("SettingsAppearance", "paintbrush", gt`Appearance`),\n        page("SettingsThreadRows", "text.alignleft", gt`Thread rows`),\n        page("SettingsFollowUp", "bubble.left.and.bubble.right", gt`Chat`),\n        page("SettingsNavigation", "line.3.horizontal", gt`Navigation tabs`),\n        page("SettingsKeyboard", "keyboard", gt`Keyboard`),\n        page("SettingsVoice", "mic", gt`Voice`),\n      ],\n    },\n    {\n      title: gt`Agents`,\n      rows: [\n        serverPage("SettingsProviderAccounts", "person.crop.circle", gt`Providers`),\n        serverPage("SettingsThreads", "text.bubble", gt`Threads`),\n        page("SettingsScheduledTasks", "clock", gt`Scheduled tasks`),\n      ],\n    },\n    {\n      title: gt`Code`,\n      rows: [\n        page(\n          "SettingsProjectOverview",\n          "folder",\n          gt`Projects`,\n          selectedProjectKey !== null ? { value: projectLabel } : undefined,\n        ),\n        serverPage(\n          "SettingsEnvironmentSourceControl",\n          "arrow.triangle.branch",\n          gt`Source control & issues`,\n        ),\n        serverPage("SettingsWorktrees", "square.on.square", gt`Worktrees`),\n      ],\n    },\n    {\n      rows: [\n        serverPage("SettingsEnvironmentMaintenance", "arrow.clockwise", gt`Maintenance`),\n        page("SettingsLabs", "flask", gt`Labs`),\n        page("SettingsAbout", "info.circle", gt`About`),\n        page("SettingsArchive", "archivebox", gt`Archive`),\n      ],\n    },\n  ];\n}',
      'function useSettingsIndexSections(overflowRows: readonly SettingsListRow[]): SettingsListSection[] {\n  const gt = useGT();\n  const locale = useLocale();\n  const { savedConnectionsById } = useSavedRemoteConnections();\n  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();\n  const noServerTargets = selectedTargets.length === 0;\n  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);\n  const scopedProjectMembers =\n    selectedProject?.members\n      .map((member) => member.project)\n      .filter((project) =>\n        selectedTargets.some((target) => target.environmentId === project.environmentId),\n      ) ?? [];\n  const projectLabel =\n    selectedProject && scopedProjectMembers.length > 0\n      ? deriveProjectGroupLabel({\n          groupKey: selectedProject.key,\n          representative: scopedProjectMembers[0]!,\n          members: scopedProjectMembers,\n        })\n      : (selectedProject?.label ?? gt`Unavailable project`);\n  return buildRubatoSettingsSections({\n    locale,\n    savedConnectionsCount: Object.keys(savedConnectionsById).length,\n    noServerTargets,\n    selectedProjectLabel: selectedProjectKey !== null ? projectLabel : undefined,\n    overflowRows,\n  });\n}',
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
        'import { SettingsRubatoMemoryRouteScreen } from "./features/rubato-memory";\n' +
        'import { RubatoChatSettingsRouteScreen } from "./features/rubato-settings-shell/RubatoChatSettingsRouteScreen";\n' +
        'import { RubatoDisplaySettingsRouteScreen } from "./features/rubato-settings-shell/RubatoDisplaySettingsRouteScreen";\n' +
        'import { RubatoListsAndTabsSettingsRouteScreen } from "./features/rubato-settings-shell/RubatoListsAndTabsSettingsRouteScreen";\n' +
        'import { rubatoSettingsRouteTitle } from "./features/rubato-settings-shell/rubatoSettingsCopy";\n',
    ],
    [
      '  SettingsAbout: msg("About"),\n',
      '  SettingsModels: msg("Models"),\n  SettingsMemory: msg("Memory"),\n  SettingsBrowserAgent: msg("Browser agent"),\n',
    ],
    [
      '  SettingsProviderAccounts: createNativeStackScreen({\n    screen: SettingsProviderAccountsRouteScreen,\n',
      '  SettingsProviderAccounts: createNativeStackScreen({\n    screen: SettingsRubatoProvidersRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsLabs: createNativeStackScreen({\n    screen: SettingsLabsRouteScreen,\n',
      '  SettingsLabs: createNativeStackScreen({\n    screen: SettingsEnvironmentMaintenanceRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsAbout: createNativeStackScreen({\n',
      '  SettingsModels: createNativeStackScreen({\n    screen: SettingsModelsRouteScreen,\n    linking: "settings/models",\n    options: settingsPage(),\n  }),\n  SettingsMemory: createNativeStackScreen({\n    screen: SettingsRubatoMemoryRouteScreen,\n    linking: "settings/memory",\n    options: settingsPage(),\n  }),\n  SettingsBrowserAgent: createNativeStackScreen({\n    screen: SettingsBrowserAgentRouteScreen,\n    linking: "settings/browser-agent",\n    options: settingsPage(),\n  }),\n',
    ],
    [
      '  SettingsAppearance: createNativeStackScreen({\n    screen: SettingsAppearanceRouteScreen,\n',
      '  SettingsAppearance: createNativeStackScreen({\n    screen: RubatoDisplaySettingsRouteScreen,\n',
      'replace',
    ],
    [
      '  SettingsProjectGrouping: createNativeStackScreen({\n    screen: SettingsProjectGroupingRouteScreen,\n    linking: "settings/project-grouping",\n    options: settingsPage(),\n  }),\n  SettingsOrganization: createNativeStackScreen({\n    screen: SettingsProjectGroupingRouteScreen,\n    linking: "settings/organization",\n',
      '  SettingsProjectGrouping: createNativeStackScreen({\n    screen: RubatoListsAndTabsSettingsRouteScreen,\n    linking: "settings/project-grouping",\n    options: settingsPage(),\n  }),\n  SettingsOrganization: createNativeStackScreen({\n    screen: RubatoListsAndTabsSettingsRouteScreen,\n    linking: { path: "settings/lists-tabs", alias: ["settings/organization"] },\n',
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
      '        const title =\n          route.name === "Home"\n            ? getCompactBrandHeaderOptions(undefined, resolve).title\n            : ROUTE_TITLES[route.name] === undefined\n              ? undefined\n              : resolve(ROUTE_TITLES[route.name]);',
      '        const title =\n          route.name === "Home"\n            ? getCompactBrandHeaderOptions(undefined, resolve).title\n            : (rubatoSettingsRouteTitle(route.name, locale) ??\n                (ROUTE_TITLES[route.name] === undefined\n                  ? undefined\n                  : resolve(ROUTE_TITLES[route.name])));',
      'replace',
    ],
  ],

  // Consolidate Sessions & Threads (Auto-compact at top + ThreadListVisibilitySettings, no Preview browser,
  // no Default model), Git & Worktrees (combined + static branch prefix only), and Advanced (Maintenance + Archive).
  'apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.tsx': [
    [
      'import { BranchNamingSettings } from "./components/BranchNamingSettings";\n',
      'import { AutoCompactSettingsSection } from "../rubato-ai-settings/AutoCompactSettingsSection";\n' +
        'import { RubatoBranchNamingSettings } from "../rubato-settings-shell/RubatoBranchNamingSettings";\n' +
        'import { useRubatoSettingsCopy } from "../rubato-settings-shell/rubatoSettingsCopy";\n' +
        'import { ThreadListVisibilitySettings } from "../rubato-shell/threadListVisibility";\n',
      'replace',
    ],
    [
      'const PAGE_TITLES: Record<SettingsPage, string | Msg> = {\n  threads: msg({ context: "settings page title" })`Threads`,\n  "source-control": msg("Source control & issues"),\n  worktrees: msg("Worktrees"),\n  maintenance: msg("Maintenance"),\n};',
      'const PAGE_TITLES: Record<SettingsPage, string> = {\n  threads: "Sessions & Threads",\n  "source-control": "Git & Worktrees",\n  worktrees: "Git & Worktrees",\n  maintenance: "Advanced",\n};',
      'replace',
    ],
    [
      'const PAGE_PROJECT_KEYS: Record<SettingsPage, readonly ProjectScopedServerSettingKey[]> = {\n  threads: [\n    "defaultThreadEnvMode",\n    "defaultRuntimeMode",\n    "responseStreamingMode",\n    "enableAgentBrowserAccess",\n    "sidebarAutoSettleOnMerge",\n    "sidebarAutoSettleAfterDays",\n  ],\n  "source-control": ["defaultAutoPull", "removeAgentCreditsOnMerge"],\n  worktrees: [\n    "newWorktreesStartFromOrigin",\n    "worktreeSubmodules",\n    "branchNamingMode",\n    "branchNamePrefix",\n    "branchNameInstructions",\n  ],\n  maintenance: ["continueThreadsAfterServerUpdate"],\n};',
      'const GIT_WORKTREE_PROJECT_KEYS: readonly ProjectScopedServerSettingKey[] = [\n  "defaultAutoPull",\n  "removeAgentCreditsOnMerge",\n  "newWorktreesStartFromOrigin",\n  "worktreeSubmodules",\n  "branchNamingMode",\n  "branchNamePrefix",\n];\n\nconst PAGE_PROJECT_KEYS: Record<SettingsPage, readonly ProjectScopedServerSettingKey[]> = {\n  threads: [\n    "defaultThreadEnvMode",\n    "defaultRuntimeMode",\n    "responseStreamingMode",\n    "sidebarAutoSettleOnMerge",\n    "sidebarAutoSettleAfterDays",\n  ],\n  "source-control": GIT_WORKTREE_PROJECT_KEYS,\n  worktrees: GIT_WORKTREE_PROJECT_KEYS,\n  maintenance: ["continueThreadsAfterServerUpdate"],\n};',
      'replace',
    ],
    [
      '  const gt = useGT();\n  const m = useMessages();\n',
      '  const gt = useGT();\n  const m = useMessages();\n  const t = useRubatoSettingsCopy();\n',
      'replace',
    ],
    [
      '    <SettingsScreen title={m(PAGE_TITLES[props.page])} menus={[environmentMenu]}>',
      '    <SettingsScreen title={t(PAGE_TITLES[props.page])} menus={[environmentMenu]}>',
      'replace',
    ],
    [
      '        {!hasConnectedSelection || reference === null ? (',
      '        {props.page === "threads" ? (\n          <>\n            <AutoCompactSettingsSection />\n            <ThreadListVisibilitySettings />\n          </>\n        ) : null}\n',
      'before',
    ],
    [
      '                <SettingsSection title={gt`Preview browser`}>\n                  <SettingsSwitchRow\n                    icon="globe"\n                    label={gt`Agent browser access`}\n                    subtitle={managedSubtitle(\n                      "enableAgentBrowserAccess",\n                      gt`Allow agents to use the in-app preview browser.`,\n                    )}\n                    value={uniform("enableAgentBrowserAccess")}\n                    disabled={disabledFor("enableAgentBrowserAccess")}\n                    onValueChange={(value) => write({ enableAgentBrowserAccess: value })}\n                  />\n                </SettingsSection>\n',
      '',
      'replace',
    ],
    [
      '            {props.page === "source-control" ? (',
      '            {props.page === "source-control" || props.page === "worktrees" ? (',
      'replace',
    ],
    [
      '            {props.page === "worktrees" ? (',
      '            {props.page === "source-control" || props.page === "worktrees" ? (',
      'replace',
    ],
    [
      '                <BranchNamingSettings\n                  key={targetsKey}\n                  mode={uniform("branchNamingMode")}\n                  prefix={uniform("branchNamePrefix")}\n                  instructions={uniform("branchNameInstructions")}\n                  disabled={{\n                    mode: disabledFor("branchNamingMode"),\n                    prefix: disabledFor("branchNamePrefix"),\n                    instructions: disabledFor("branchNameInstructions"),\n                  }}\n                  onChange={write}\n                />',
      '                <RubatoBranchNamingSettings\n                  key={targetsKey}\n                  mode={uniform("branchNamingMode")}\n                  prefix={uniform("branchNamePrefix")}\n                  disabled={disabledFor("branchNamePrefix") || disabledFor("branchNamingMode")}\n                  onChange={write}\n                />',
      'replace',
    ],
    [
      '      </ScrollView>\n    </SettingsScreen>',
      '        {props.page === "maintenance" ? (\n          <SettingsSection title={t("Archive")}>\n            <SettingsRow icon="archivebox" label={t("Archived threads")} target="SettingsArchive" />\n          </SettingsSection>\n        ) : null}\n      </ScrollView>\n    </SettingsScreen>',
      'replace',
    ],
  ],

  // Keep upstream SettingsServerControlsRouteScreen unit tests aligned with Rubato components.
  'apps/mobile/src/features/settings/SettingsServerControlsRouteScreen.test.tsx': [
    [
      'vi.mock("./components/IssueTrackerSection", () => ({ IssueTrackerSection: () => null }));\n',
      'vi.mock("../rubato-ai-settings/AutoCompactSettingsSection", () => ({ AutoCompactSettingsSection: () => null }));\n' +
        'vi.mock("../rubato-shell/threadListVisibility", () => ({ ThreadListVisibilitySettings: () => null }));\n' +
        'vi.mock("../rubato-settings-shell/rubatoSettingsCopy", () => ({ useRubatoSettingsCopy: () => (s: string) => s }));\n',
    ],
    [
      'vi.mock("./components/BranchNamingSettings", () => ({\n  BranchNamingSettings: (props: { onChange: (patch: ServerSettingsPatch) => void }) => {\n    mocks.branchNaming.onChange = props.onChange;\n    return null;\n  },\n}));',
      'vi.mock("../rubato-settings-shell/RubatoBranchNamingSettings", () => ({\n  RubatoBranchNamingSettings: (props: { onChange: (patch: ServerSettingsPatch) => void }) => {\n    mocks.branchNaming.onChange = props.onChange;\n    return null;\n  },\n}));',
      'replace',
    ],
    [
      '    act(() => mocks.branchNaming.onChange({ branchNamingMode: "custom" }));\n    act(() => mocks.branchNaming.onChange({ branchNameInstructions: "Use issue IDs." }));\n    expect(mocks.updateSettings).toHaveBeenCalledOnce();\n\n    await act(async () => pending.resolve(AsyncResult.success(undefined)));\n\n    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);\n    expect(mocks.updateSettings).toHaveBeenLastCalledWith({\n      environmentId: "local",\n      input: {\n        patch: { branchNamingMode: "custom", branchNameInstructions: "Use issue IDs." },\n      },\n    });',
      '    act(() => mocks.branchNaming.onChange({ branchNamingMode: "static" }));\n    act(() => mocks.branchNaming.onChange({ branchNamePrefix: "rubato/" }));\n    expect(mocks.updateSettings).toHaveBeenCalledOnce();\n\n    await act(async () => pending.resolve(AsyncResult.success(undefined)));\n\n    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);\n    expect(mocks.updateSettings).toHaveBeenLastCalledWith({\n      environmentId: "local",\n      input: {\n        patch: { branchNamingMode: "static", branchNamePrefix: "rubato/" },\n      },\n    });',
      'replace',
    ],
  ],
};
