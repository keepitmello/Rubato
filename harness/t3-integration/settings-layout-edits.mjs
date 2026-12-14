// Settings: Rubato's 4-group cognitive layout built via non-invasive section
// filters and composite pages (rubatoSectionFilter.tsx + RubatoCompositeSettingsPages.tsx),
// keeping upstream T3 panel code intact so pin bumps require minimal edits.
//
// - Absorbed upstream pages stay mounted at their original routes for deep links,
//   while the sidebar shows Rubato's 15 reorganized tabs and search redirects there.
// - GeneralSettingsPanel is split cleanly via section filters: Notifications &
//   Confirmations (`only`) and Display & Sidebar (`exclude`), so future upstream
//   General sections automatically surface without getting hidden.
// - Rubato's dedicated pages: Getting started (/settings/onboarding), Models
//   (/settings/models), Permissions & Computer Use (/settings/permissions),
//   Notifications & Confirmations (/settings/notifications), Companion, etc.
export const settingsLayoutOverlays = [
  'apps/web/src/components/settings/rubatoSettingsSurface.ts',
  'apps/web/src/components/settings/rubatoSettingsSurface.test.ts',
  'apps/web/src/components/settings/rubatoSectionFilter.tsx',
  'apps/web/src/components/settings/RubatoCompositeSettingsPages.tsx',
  'apps/web/src/components/settings/RubatoPermissionsLink.tsx',
  'apps/web/src/state/rubatoBrowserAgentSettings.ts',
  'apps/web/src/state/rubatoComputerUseSettings.ts',
  'apps/web/src/components/settings/RubatoBrowserAgentSettings.tsx',
  'apps/web/src/state/rubatoOnboarding.ts',
  'apps/web/src/components/settings/RubatoOnboardingPage.tsx',
  'apps/web/src/routes/_chat.settings.onboarding.tsx',
  'apps/web/src/state/rubatoGuideSettings.ts',
  'apps/web/src/state/rubatoAgentAllocation.ts',
  'apps/web/src/components/settings/RubatoAgentAllocation.tsx',
  'apps/web/src/components/settings/RubatoAgentAllocation.logic.ts',
  'apps/web/src/components/settings/RubatoAgentAllocation.logic.test.ts',
  'apps/web/src/components/settings/RubatoModelsPage.tsx',
  'apps/web/src/components/settings/RubatoWorkerModelCompare.tsx',
  'apps/web/src/routes/_chat.settings.models.tsx',
  'apps/web/src/routes/_chat.settings.notifications.tsx',
  'apps/web/src/routes/_chat.settings.sidebar.tsx',
];

const HIDDEN_GATE = "  // Rubato: rows and sections for what Rubato does not run show nowhere (settings-layout-edits.mjs).\n";

export const settingsLayoutEdits = {
  'apps/web/src/components/settings/settingsLayout.tsx': [
    ['import { createContext, type ComponentPropsWithoutRef, type ReactNode, useContext } from "react";\n',
      'import { createContext, type ComponentPropsWithoutRef, type ReactNode, useCallback, useContext, useMemo } from "react";\n',
      'replace'],
    ['import { SettingsGroup } from "./SettingsGroup";\n',
      'import { RUBATO_HIDDEN_SETTINGS } from "./rubatoSettingsSurface";\n'
        + 'import { matchesRubatoRowFilter, matchesRubatoSectionFilter, useRubatoNestedSettingsPage, useRubatoSectionFilter } from "./rubatoSectionFilter";\n'],
    ['  const value = { targetId, highlightTarget, onTargetHandled };\n  return <SettingsSearchTargetContext value={value}>{children}</SettingsSearchTargetContext>;\n',
      '  const value = useMemo(\n    () => ({ targetId, highlightTarget, onTargetHandled }),\n    [targetId, highlightTarget, onTargetHandled],\n  );\n  return <SettingsSearchTargetContext value={value}>{children}</SettingsSearchTargetContext>;\n',
      'replace'],
    ['export function SettingsSection({\n  title,\n  hideTitle = false,\n',
      'export function SettingsSection(props: Parameters<typeof SettingsSectionBody>[0]) {\n'
        + HIDDEN_GATE
        + '  const sectionFilter = useRubatoSectionFilter();\n'
        + '  if (props.id !== undefined && RUBATO_HIDDEN_SETTINGS.has(props.id)) return null;\n'
        + '  if (sectionFilter && !matchesRubatoSectionFilter(props.id, sectionFilter)) return null;\n'
        + '  return <SettingsSectionBody {...props} />;\n'
        + '}\n'
        + '\n'
        + 'function SettingsSectionBody({\n  title,\n  hideTitle = false,\n',
      'replace'],
    ['export function SettingsRow({\n  title,\n  description,\n',
      'export function SettingsRow(props: Parameters<typeof SettingsRowBody>[0]) {\n'
        + HIDDEN_GATE
        + '  const rowFilter = useRubatoSectionFilter();\n'
        + '  if (props.id !== undefined && RUBATO_HIDDEN_SETTINGS.has(props.id)) return null;\n'
        + '  // Rubato: a row another tab shows instead (rubatoSectionFilter.tsx).\n'
        + '  if (!matchesRubatoRowFilter(props.id, rowFilter)) return null;\n'
        + '  return <SettingsRowBody {...props} />;\n'
        + '}\n'
        + '\n'
        + 'function SettingsRowBody({\n  title,\n  description,\n',
      'replace'],
    ['export function SettingsPageContainer({\n  children,\n  className,\n',
      'export function SettingsPageContainer(props: Parameters<typeof SettingsPageContainerBody>[0]) {\n'
        + '  // Rubato: composite pages wrap multiple upstream panels inside one container (settings-layout-edits.mjs).\n'
        + '  if (useRubatoNestedSettingsPage()) return <>{props.children}</>;\n'
        + '  return <SettingsPageContainerBody {...props} />;\n'
        + '}\n'
        + '\n'
        + 'function SettingsPageContainerBody({\n  children,\n  className,\n',
      'replace'],
    ['  const clearTargetHash = () => {\n    void navigate({\n      hash: "",\n      replace: true,\n      resetScroll: false,\n      hashScrollIntoView: false,\n      state: { settingsTargetHighlight: true },\n    });\n  };\n',
      '  const clearTargetHash = useCallback(() => {\n    void navigate({\n      hash: "",\n      replace: true,\n      resetScroll: false,\n      hashScrollIntoView: false,\n      state: { settingsTargetHighlight: true },\n    });\n  }, [navigate]);\n',
      'replace'],
    // Settings has a solid bordered header; the 3-layer CSS mask-image on the scroll
    // viewport disables GPU composited scrolling on tall composite pages.
    ['      <div\n        className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto"\n        data-settings-page-scroll\n      >\n',
      '      <div\n        className="scrollbar-gutter-both flex-1 overflow-y-auto"\n        data-settings-page-scroll\n      >\n',
      'replace'],
  ],
  // The sidebar and the command palette both search through this hook.
  'apps/web/src/components/settings/useAvailableSettingsSearchItems.ts': [
    ['} from "./settingsSearch";\n',
      '} from "./settingsSearch";\nimport { rubatoSettingsSearchItems } from "./rubatoSettingsSurface";\n',
      'replace'],
    ['  return filterAvailableSettingsSearchItems({\n',
      '  // Rubato: without the rows Rubato hides, and sent to where Rubato keeps a setting (settings-layout-edits.mjs).\n'
        + '  return rubatoSettingsSearchItems(filterAvailableSettingsSearchItems({\n',
      'replace'],
    ['    hasMcpGatewayEnvironment,\n  });\n}\n',
      '    hasMcpGatewayEnvironment,\n  }));\n}\n',
      'replace'],
  ],
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['const SETTINGS_SEARCH_ITEMS = [\n',
      'export const SETTINGS_SEARCH_ITEMS = [\n',
      'replace'],
    ['  | "/settings/general"\n',
      '  | "/settings/onboarding"\n  | "/settings/models"\n  | "/settings/notifications"\n  | "/settings/sidebar"\n  | "/settings/general"\n',
      'replace'],
    ['  "/settings/general": msg("General"),\n',
      '  "/settings/onboarding": msg("Getting started"),\n  "/settings/models": msg("Models"),\n  "/settings/notifications": msg("Notifications & Confirmations"),\n  "/settings/sidebar": msg("Sidebar"),\n  "/settings/general": msg("General"),\n',
      'replace'],
    ['  "/settings/general": null,\n',
      '  "/settings/onboarding": null,\n  "/settings/models": null,\n  "/settings/notifications": null,\n  "/settings/sidebar": null,\n  "/settings/general": null,\n',
      'replace'],
    ['      "/settings/general",\n      "/settings/appearance",\n',
      '      "/settings/onboarding",\n      "/settings/general",\n      "/settings/appearance",\n      "/settings/sidebar",\n      "/settings/notifications",\n',
      'replace'],
    // Rubato's own rows take their id and title from here too.
    ['function searchableSetting(id: SettingsSearchItemId): {\n',
      '// Rubato: Rubato\'s rows read their id and title here as well (settings-layout-edits.mjs).\n'
        + 'export function searchableSetting(id: SettingsSearchItemId): {\n',
      'replace'],
    ['      "/settings/providers",\n      "/settings/tools",\n      "/settings/threads",\n',
      '      "/settings/companion",\n      "/settings/providers",\n      "/settings/models",\n      "/settings/tools",\n      "/settings/threads",\n      "/settings/permissions",\n',
      'replace'],
    ['    paths: ["/settings/connections", "/settings/access", "/settings/secrets"],\n',
      '    paths: ["/settings/connections", "/settings/phone", "/settings/access", "/settings/secrets"],\n',
      'replace'],
    ['  {\n    id: "project-grouping",\n',
      [
        '  {',
        '    id: "rubato-onboarding",',
        '    title: "Getting started",',
        '    to: "/settings/onboarding",',
        '    searchTerms: ["onboarding setup getting started 시작하기 온보딩 초기 설정"],',
        '  },',
        '  {',
        '    id: "rubato-models",',
        '    title: "Models",',
        '    to: "/settings/models",',
        '    searchTerms: ["models role task effort dream title guide browser worker 모델 역할 추론 강도 드림 제목 가이드 브라우저"],',
        '  },',
        '  {',
        '    id: "rubato-browser-agent",',
        '    title: "Browser agent",',
        '    to: "/settings/browser",',
        '    searchTerms: ["browser agent aside ego lite worker model 브라우저 에이전트 에고 어사이드"],',
        '  },',
        '  {',
        '    id: "rubato-auto-compact",',
        '    title: "Auto-compact",',
        '    to: "/settings/threads",',
        '    searchTerms: ["auto compact context window pre-expiry nudge 오토컴팩트 자동 압축 컨텍스트"],',
        '  },',
        '  {',
        '    id: "rubato-title-models",',
        '    title: "Titles and summaries",',
        '    to: "/settings/models",',
        '    searchTerms: ["session title model fallback summary stats longest think text generation 제목 요약 모델 language 언어"],',
        '  },',
        '',
      ].join('\n')],
  ],
  'apps/web/src/components/settings/SettingsSidebarNav.tsx': [
    ['  BotIcon,\n', '  BellIcon,\n  BotIcon,\n', 'replace'],
    ['  Settings2Icon,\n', '  PanelLeftIcon,\n  Settings2Icon,\n  SlidersHorizontalIcon,\n  SparklesIcon,\n', 'replace'],
    ['import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";\n',
      'import { rubatoProjectListSearch } from "./RubatoProjectListSettings";\n'
        + 'import { RubatoOnboardingDot } from "./RubatoOnboardingPage";\n'
        + 'import { useRubatoOnboardingDismissed } from "../../state/rubatoOnboarding";\n'
        + 'import { rubatoOpensProjectList } from "./rubatoSettingsSurface";\n'],
    ['  const handleSectionClick = (to: SettingsPath) => {\n',
      '  const onboardingDismissed = useRubatoOnboardingDismissed();\n'
        + '  const visibleNavGroups = onboardingDismissed\n'
        + '    ? navGroups.filter((group) => !group.paths.every((to) => to === "/settings/onboarding"))\n'
        + '    : navGroups;\n'
        + '  const handleSectionClick = (to: SettingsPath) => {\n',
      'replace'],
    ['                  {navGroups.map((group, index) => (\n',
      '                  {visibleNavGroups.map((group, index) => (\n',
      'replace'],
    ['  "/settings/general": Settings2Icon,\n',
      '  "/settings/onboarding": SparklesIcon,\n  "/settings/models": SlidersHorizontalIcon,\n  "/settings/notifications": BellIcon,\n  "/settings/sidebar": PanelLeftIcon,\n  "/settings/general": Settings2Icon,\n',
      'replace'],
    ['                                  </span>\n                                </SidebarMenuButton>\n',
      '                                  {to === "/settings/onboarding" ? <RubatoOnboardingDot /> : null}\n'],
    ['    void navigate({\n      to,\n      hash: "",\n      replace: true,\n      hashScrollIntoView: false,\n    });\n',
      '    void navigate({\n'
        + '      to,\n'
        + '      hash: "",\n'
        + '      replace: true,\n'
        + '      hashScrollIntoView: false,\n'
        + '      // Rubato: Projects opens the project list (settings-layout-edits.mjs).\n'
        + '      ...(to === "/settings/projects" ? { search: rubatoProjectListSearch } : {}),\n'
        + '    });\n',
      'replace'],
    ['      hashScrollIntoView: false,\n      state: { settingsTargetHighlight: true },\n    });\n',
      '      hashScrollIntoView: false,\n'
        + '      state: { settingsTargetHighlight: true },\n'
        + '      // Rubato: a result on the project list lands on the list (settings-layout-edits.mjs).\n'
        + '      ...(rubatoOpensProjectList(item) ? { search: rubatoProjectListSearch } : {}),\n'
        + '    });\n',
      'replace'],
  ],
  'apps/web/src/components/settings/SettingsPanels.tsx': [
    ['import { CliCommandSettingsRow } from "./CliCommandSettingsRow";\n',
      'import { RubatoSidebarSectionsSettingsRows } from "./RubatoSidebarSectionsSetting";\n'],
    // General > Sidebar.
    ['              aria-label={gt`Working section`}\n            />\n          }\n        />\n      </SettingsSection>\n',
      '              aria-label={gt`Working section`}\n            />\n          }\n        />\n'
        + '        {/* Rubato: Recent\'s length and the section order (settings-layout-edits.mjs). */}\n'
        + '        <RubatoSidebarSectionsSettingsRows />\n'
        + '      </SettingsSection>\n',
      'replace'],
    // About: hide T3's desktop version and updater; Rubato shows its own on Settings > About.
    ['        {isElectron || HOSTED_APP_CHANNEL ? (\n          <AboutVersionSection />\n        ) : (\n',
      '        {/* Rubato: the app\'s version and updates are Rubato\'s About section (settings-layout-edits.mjs). */}\n'
        + '        {isElectron || HOSTED_APP_CHANNEL ? null : (\n',
      'replace'],
    // Kept, unused, so the next pin bump shows upstream's changes to it.
    ['function AboutVersionSection() {\n',
      '// Rubato: About shows Rubato\'s section instead (settings-layout-edits.mjs).\nexport function AboutVersionSection() {\n',
      'replace'],
  ],
  'apps/web/src/components/settings/VoiceSettingsPanel.tsx': [
    ['import { useSearchableSetting } from "./settingsSearch";\n',
      'import { RubatoVoiceSettingsSection } from "./RubatoVoiceSettings";\n'],
    ['      <ReadAloudSettingsSection />\n    </SettingsPageContainer>\n  );\n}\n',
      '      <ReadAloudSettingsSection />\n'
        + '      {/* Rubato: the composer microphone (voice-edits.mjs). */}\n'
        + '      <RubatoVoiceSettingsSection />\n'
        + '    </SettingsPageContainer>\n  );\n}\n',
      'replace'],
  ],
  'apps/web/src/components/settings/settingsScopeNavigation.ts': [
    ['import { movedSettingsPath } from "./settingsSearch";\n',
      'import { isRubatoOnboardingIncomplete } from "../../state/rubatoOnboarding";\n'],
    ['  if (pathname === "/settings") {\n    throw redirect({ to: "/settings/general", replace: true });\n  }\n',
      '  if (pathname === "/settings") {\n'
        + '    throw redirect({ to: isRubatoOnboardingIncomplete() ? "/settings/onboarding" : "/settings/providers", replace: true });\n'
        + '  }\n',
      'replace'],
  ],
  // Rubato: /settings lands on Providers (or Onboarding when incomplete) instead of General.
  'apps/web/src/components/settings/settingsScopeNavigation.test.ts': [
    ['    ["/settings", "/settings/general"],\n    ["/settings/", "/settings/general"],\n',
      '    ["/settings", "/settings/providers"],\n    ["/settings/", "/settings/providers"],\n',
      'replace'],
  ],
  // Wire composite pages into the 7 consolidated route files without splitting upstream panels.
  'apps/web/src/routes/_chat.settings.threads.tsx': [
    ['import { ThreadsSettingsPanel } from "../components/settings/SettingsPanels";\n',
      'import { RubatoSessionsAndThreadsPage } from "../components/settings/RubatoCompositeSettingsPages";\n',
      'replace'],
    ['component: ThreadsSettingsPanel', 'component: RubatoSessionsAndThreadsPage', 'replace'],
  ],
  'apps/web/src/routes/_chat.settings.browser.tsx': [
    ['import { BrowserSettingsPanel } from "../components/settings/IntegrationsSettings";\n',
      'import { RubatoBrowserPage } from "../components/settings/RubatoCompositeSettingsPages";\n',
      'replace'],
    ['component: BrowserSettingsPanel', 'component: RubatoBrowserPage', 'replace'],
  ],
  'apps/web/src/routes/_chat.settings.connections.tsx': [
    ['import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";\n',
      'import { RubatoConnectionsAndDevicesPage } from "../components/settings/RubatoCompositeSettingsPages";\n',
      'replace'],
    ['return <ConnectionsSettings view="environments" />;', 'return <RubatoConnectionsAndDevicesPage />;', 'replace'],
  ],
  'apps/web/src/routes/_chat.settings.appearance.tsx': [
    ['import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";\n',
      'import { RubatoDisplayAndSidebarPage } from "../components/settings/RubatoCompositeSettingsPages";\n',
      'replace'],
    ['return <AppearanceSettingsPanel />;', 'return <RubatoDisplayAndSidebarPage />;', 'replace'],
  ],
  'apps/web/src/routes/_chat.settings.source-control.tsx': [
    ['import { SourceControlSettingsPanel } from "../components/settings/SourceControlSettings";\n',
      'import { RubatoGitAndWorktreesPage } from "../components/settings/RubatoCompositeSettingsPages";\n',
      'replace'],
    ['component: SourceControlSettingsPanel', 'component: RubatoGitAndWorktreesPage', 'replace'],
  ],
  'apps/web/src/routes/_chat.settings.maintenance.tsx': [
    ['import { MaintenanceSettingsPanel } from "../components/settings/SettingsPanels";\n',
      'import { RubatoAdvancedSettingsPage } from "../components/settings/RubatoCompositeSettingsPages";\n',
      'replace'],
    ['component: MaintenanceSettingsPanel', 'component: RubatoAdvancedSettingsPage', 'replace'],
  ],
  'apps/web/src/routes/_chat.settings.about.tsx': [
    ['import { AboutSettingsPanel } from "../components/settings/SettingsPanels";\n',
      'import { RubatoAboutPage } from "../components/settings/RubatoCompositeSettingsPages";\n',
      'replace'],
    ['component: AboutSettingsPanel', 'component: RubatoAboutPage', 'replace'],
  ],
};
