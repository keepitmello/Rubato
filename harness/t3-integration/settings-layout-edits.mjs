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
  'apps/web/src/components/settings/rubatoSettingsRegistry.ts',
  'apps/web/src/components/settings/rubatoSettingsNavGroups.test.ts',
  'apps/web/src/components/settings/rubatoSettingsRegistry.browser.test.tsx',
  'apps/web/src/components/settings/rubatoSettingsScope.browser.test.tsx',
  'apps/web/src/components/settings/rubatoSettingsAppearance.browser.test.tsx',
  'apps/web/src/components/settings/RubatoProvidersSettings.browser.test.tsx',
  'apps/web/src/components/settings/rubatoStandalone.browser.test.tsx',
  'apps/web/src/components/settings/rubatoSettingsSurface.ts',
  'apps/web/src/components/settings/rubatoSettingsSurface.test.ts',
  'apps/web/src/components/settings/rubatoSectionFilter.tsx',
  'apps/web/src/components/settings/RubatoCompositeSettingsPages.tsx',
  'apps/web/src/components/settings/RubatoConnectionsAndDevicesPage.tsx',
  'apps/web/src/components/settings/RubatoConnectionsAndDevicesPage.browser.test.tsx',
  'apps/web/src/components/settings/RubatoDeviceArt.tsx',
  'apps/web/src/components/settings/RubatoDeviceDialogs.tsx',
  'apps/web/src/components/settings/rubatoDeviceMap.ts',
  'apps/web/src/components/settings/rubatoDeviceMap.css',
  'apps/web/src/components/settings/RubatoPermissionsLink.tsx',
  'apps/web/src/state/rubatoBrowserAgentSettings.ts',
  'apps/web/src/state/rubatoComputerUseSettings.ts',
  'apps/web/src/components/settings/RubatoBrowserAgentSettings.tsx',
  'apps/web/src/components/settings/RubatoBrowserAgentSettings.browser.test.tsx',
  'apps/web/src/state/rubatoOnboarding.ts',
  'apps/web/src/components/settings/RubatoOnboardingPage.tsx',
  'apps/web/src/routes/_chat.settings.onboarding.tsx',
  'apps/web/src/state/rubatoAgentAllocation.ts',
  'apps/web/src/components/settings/RubatoAgentAllocation.tsx',
  'apps/web/src/components/settings/RubatoAgentAllocation.logic.ts',
  'apps/web/src/components/settings/RubatoAgentAllocation.logic.test.ts',
  'apps/web/src/state/rubatoImageSettings.ts',
  'apps/web/src/components/settings/RubatoImageSettings.tsx',
  'apps/web/src/components/settings/RubatoImageSettings.test.tsx',
  'apps/web/src/components/settings/RubatoModelsPage.tsx',
  'apps/web/src/components/settings/RubatoWorkerModelCompare.tsx',
  'apps/web/src/routes/_chat.settings.models.tsx',
  'apps/web/src/routes/_chat.settings.notifications.tsx',
  'apps/web/src/routes/_chat.settings.sidebar.tsx',
];

const HIDDEN_GATE = "  // Rubato: rows and sections for what Rubato does not run show nowhere (settings-layout-edits.mjs).\n";

export const settingsLayoutEdits = {
  // Reuse the same deduplicated, scoped clients and live revocation editor as Access.
  'apps/web/src/components/settings/AccessClientsSettings.tsx': [
    ['function useAccessClients(environmentId:', 'export '],
    ['function ClientDetails(props:', 'export '],
  ],
  // The overview already chose a connection mode. Keep the upstream dialog and its validation.
  'apps/web/src/components/settings/AddEnvironmentDialog.tsx': [
    ['  prefill = null,\n', '  initialMode = "remote",\n'],
    ['  readonly prefill?: AddEnvironmentPrefill | null;\n', '  readonly initialMode?: "remote" | "ssh";\n'],
    ['useState<"remote" | "ssh">("remote")', 'useState<"remote" | "ssh">(initialMode)', 'replace'],
  ],
  'apps/web/src/components/settings/ConnectionsSettings.tsx': [
    ['import { SessionPermissions } from "./SessionPermissions";\n', 'import { useRubatoNestedSettingsPage } from "./rubatoSectionFilter";\n'],
    ['  const loadBalancingEnvironments = orderPinnedEnvironmentsFirst(\n', '  const nestedOverview = useRubatoNestedSettingsPage();\n'],
    ['<LoadBalancingSettings environments={loadBalancingEnvironments} />', '{!nestedOverview && <LoadBalancingSettings environments={loadBalancingEnvironments} />}', 'replace'],
  ],
  'apps/web/src/components/settings/settingsLayout.tsx': [
    ['import {\n  createContext,\n  type ComponentPropsWithoutRef,\n  type ReactNode,\n  useContext,\n  useId,\n} from "react";\n',
      'import {\n  createContext,\n  type ComponentPropsWithoutRef,\n  type ReactNode,\n  useCallback,\n  useContext,\n  useId,\n  useMemo,\n} from "react";\n',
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
    ['export function SettingsPageContainer({\n  banner,\n  children,\n  className,\n',
      'export function SettingsPageContainer(props: Parameters<typeof SettingsPageContainerBody>[0]) {\n'
        + '  // Rubato: composite pages wrap multiple upstream panels inside one container (settings-layout-edits.mjs).\n'
        + '  if (useRubatoNestedSettingsPage()) return <>{props.children}</>;\n'
        + '  return <SettingsPageContainerBody {...props} />;\n'
        + '}\n'
        + '\n'
        + 'function SettingsPageContainerBody({\n  banner,\n  children,\n  className,\n',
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
    ['    hasSecretProvidersEnvironment,\n  });\n}\n',
      '    hasSecretProvidersEnvironment,\n  }));\n}\n',
      'replace'],
  ],
  // Rubato's settings registry (rubatoSettingsRegistry.ts) owns the routes,
  // labels, icons, nav groups, scope rules and search rows Rubato adds. This is
  // the one hook-in into T3's settings files; feature modules patch only their UI.
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['import { commandLabel } from "./KeybindingsSettings.logic";\n',
      'import { commandLabel } from "./KeybindingsSettings.logic";\n'
        + 'import {\n'
        + '  RUBATO_SETTINGS_NAV_LABEL_OVERRIDES,\n'
        + '  RUBATO_SETTINGS_SCOPES,\n'
        + '  RUBATO_SETTINGS_SECTION_LABELS,\n'
        + '  rubatoMergeSettingsSearchItems,\n'
        + '  rubatoSettingsNavGroups,\n'
        + '  type RubatoSettingsPath,\n'
        + '  type RubatoSettingsSearchItemId,\n'
        + '} from "./rubatoSettingsRegistry";\n', 'replace'],
    ['  | "/settings/archived";\n',
      '  | "/settings/archived"\n  | RubatoSettingsPath;\n',
      'replace'],
    ['export const SETTINGS_SECTION_LABELS: Readonly<Record<SettingsPath, string | Msg>> = {\n',
      '// Rubato: Rubato\'s routes and labels join here (rubatoSettingsRegistry.ts).\n'
        + 'const ORIGINAL_SECTION_LABELS: Readonly<Record<SettingsPath, string | Msg>> = {\n'
        + '  ...RUBATO_SETTINGS_SECTION_LABELS,\n', 'replace'],
    // Keep T3's old section names searchable, but give the breadcrumb the sidebar name.
    ['export const SETTINGS_NAV_LABELS: Readonly<Record<SettingsPath, string | Msg>> = {\n',
      'export const SETTINGS_SECTION_LABELS: Readonly<Record<SettingsPath, string | Msg>> = {\n'
        + '  ...ORIGINAL_SECTION_LABELS,\n  ...RUBATO_SETTINGS_NAV_LABEL_OVERRIDES,\n'
        + '  // Keep T3’s distinct translation contexts for the section and its navigation item.\n'
        + '  "/settings/source-control": msg("Git & Worktrees"),\n};\n\n'],
    ['  "/settings/access": msg({ context: "settings navigation item" })`Sharing & access`,\n};\n',
      '  "/settings/access": msg({ context: "settings navigation item" })`Sharing & access`,\n'
        + '  // Rubato: sidebar labels for reorganized tabs (rubatoSettingsRegistry.ts).\n'
        + '  ...RUBATO_SETTINGS_NAV_LABEL_OVERRIDES,\n'
        + '};\n',
      'replace'],
    ['const ALL_SETTINGS_NAV_GROUPS: ReadonlyArray<SettingsNavGroup> = [\n',
      '// Rubato: T3\'s own menu, regrouped below (rubatoSettingsRegistry.ts).\n'
        + 'const UPSTREAM_SETTINGS_NAV_GROUPS: ReadonlyArray<SettingsNavGroup> = [\n',
      'replace'],
    ['/** Built once, so the sidebar gets a stable list. */\nconst NAV_GROUPS_WITHOUT_SECRETS =',
      '// Rubato: the sidebar menu in Rubato\'s 4-group layout (rubatoSettingsRegistry.ts).\n'
        + 'export const SETTINGS_NAV_GROUPS = rubatoSettingsNavGroups(UPSTREAM_SETTINGS_NAV_GROUPS);\n'
        + 'const ALL_SETTINGS_NAV_GROUPS = SETTINGS_NAV_GROUPS;\n\n'
        + '/** Built once, so the sidebar gets a stable list. */\nconst NAV_GROUPS_WITHOUT_SECRETS =', 'replace'],
    ['const SETTINGS_SEARCH_ITEMS = [\n',
      'const UPSTREAM_SETTINGS_SEARCH_ITEMS = [\n',
      'replace'],
    ['] as const satisfies ReadonlyArray<SettingsSearchItem>;\n\nexport type SettingsSearchItemId = (typeof SETTINGS_SEARCH_ITEMS)[number]["id"];\n',
      '] as const satisfies ReadonlyArray<SettingsSearchItem>;\n\n'
        + '// Rubato: Rubato\'s search rows join T3\'s at the same places (rubatoSettingsRegistry.ts).\n'
        + 'export const SETTINGS_SEARCH_ITEMS: ReadonlyArray<SettingsSearchItem> = rubatoMergeSettingsSearchItems(\n'
        + '  UPSTREAM_SETTINGS_SEARCH_ITEMS,\n'
        + ');\n\n'
        + 'export type SettingsSearchItemId =\n'
        + '  | (typeof UPSTREAM_SETTINGS_SEARCH_ITEMS)[number]["id"]\n'
        + '  | RubatoSettingsSearchItemId;\n',
      'replace'],
    ['const SETTINGS_CATEGORY_SCOPES: Readonly<Record<SettingsPath, SettingsSearchScope | null>> = {\n',
      'const SETTINGS_CATEGORY_SCOPES: Readonly<Record<SettingsPath, SettingsSearchScope | null>> = {\n'
        + '  ...RUBATO_SETTINGS_SCOPES,\n', 'replace'],
    // Rubato's own rows take their id and title from here too.
    ['function searchableSetting(id: SettingsSearchItemId): {\n',
      '// Rubato: Rubato\'s rows read their id and title here as well (settings-layout-edits.mjs).\n'
        + 'export function searchableSetting(id: SettingsSearchItemId): {\n',
      'replace'],
    // Search also matches Rubato's titles through its Korean dictionary (i18n).
    ['import { isMacPlatform, isWindowsPlatform, normalizeSearchText } from "~/lib/utils";\n',
      'import { uiText } from "~/rubatoI18n";\n'],
    ['        normalizeSearchText(translate(SETTINGS_SECTION_LABELS[item.to])),\n',
      [
        '        normalizeSearchText(translate(SETTINGS_SECTION_LABELS[item.to])),',
        '        normalizeSearchText(mSource(ORIGINAL_SECTION_LABELS[item.to])),',
        '        normalizeSearchText(translate(ORIGINAL_SECTION_LABELS[item.to])),',
        "        // Rubato's titles are English literals; in Korean they read from Rubato's dictionary.",
        '        normalizeSearchText(uiText(mSource(item.title))),',
        '        normalizeSearchText(uiText(mSource(SETTINGS_SECTION_LABELS[item.to]))),',
        '',
      ].join('\n'),
      'replace'],
  ],
  'apps/web/src/components/settings/SettingsSidebarNav.tsx': [
    ['import { scrollToSettingsTarget } from "./settingsLayout";\n',
      'import { RubatoUpdateDot } from "./RubatoAboutSection";\n'
        + 'import { RubatoOnboardingDot } from "./RubatoOnboardingPage";\n'
        + 'import { rubatoProjectListSearch } from "./RubatoProjectListSettings";\n'
        + 'import { RUBATO_SETTINGS_NAV_ICONS } from "./rubatoSettingsRegistry";\n'
        + 'import { rubatoOpensProjectList } from "./rubatoSettingsSurface";\n'
        + 'import { useRubatoOnboardingDismissed } from "../../state/rubatoOnboarding";\n'
        + 'import { scrollToSettingsTarget } from "./settingsLayout";\n', 'replace'],
    ['> = {\n  "/settings/general": Settings2Icon,\n',
      '> = {\n  // Rubato: icons for Rubato\'s added sections (rubatoSettingsRegistry.ts).\n'
        + '  ...RUBATO_SETTINGS_NAV_ICONS,\n'
        + '  "/settings/general": Settings2Icon,\n',
      'replace'],
    ['  const navGroups = settingsNavGroups(useHasSecretProvidersEnvironment());\n',
      '  const navGroups = settingsNavGroups(useHasSecretProvidersEnvironment());\n'
        + '  // Rubato: Getting started leaves the sidebar once dismissed (settings-layout-edits.mjs).\n'
        + '  const onboardingDismissed = useRubatoOnboardingDismissed();\n'
        + '  const visibleNavGroups = onboardingDismissed\n'
        + '    ? navGroups.filter((group) => !group.paths.every((to) => to === "/settings/onboarding"))\n'
        + '    : navGroups;\n',
      'replace'],
    ['                  {navGroups.map((group, index) => (\n',
      '                  {visibleNavGroups.map((group, index) => (\n',
      'replace'],
    ['    void navigate({\n      to,\n      hash: "",\n      replace: true,\n      hashScrollIntoView: false,\n    });\n',
      '    void navigate({\n      to,\n      hash: "",\n      replace: true,\n      hashScrollIntoView: false,\n'
        + '      // Rubato: Projects opens the project list (settings-layout-edits.mjs).\n'
        + '      ...(to === "/settings/projects" ? { search: rubatoProjectListSearch } : {}),\n'
        + '    });\n',
      'replace'],
    ['    void navigate({\n      to: item.to,\n      hash: targetId,\n      replace: true,\n      hashScrollIntoView: false,\n      state: { settingsTargetHighlight: true },\n    });\n',
      '    void navigate({\n      to: item.to,\n      hash: targetId,\n      replace: true,\n      hashScrollIntoView: false,\n      state: { settingsTargetHighlight: true },\n'
        + '      // Rubato: a result on the project list lands on the list (settings-layout-edits.mjs).\n'
        + '      ...(rubatoOpensProjectList(item) ? { search: rubatoProjectListSearch } : {}),\n'
        + '    });\n',
      'replace'],
    // Rubato: result subtitles name the tab the sidebar shows (Display, Git & Worktrees, ...).
    ['                            {m(SETTINGS_SECTION_LABELS[item.to])}\n',
      '                            {m(SETTINGS_NAV_LABELS[item.to])}\n',
      'replace'],
    ['                                  </span>\n                                </SidebarMenuButton>\n',
      '                                  </span>\n'
        + '                                  {to === "/settings/about" ? <RubatoUpdateDot /> : null}\n'
        + '                                  {to === "/settings/onboarding" ? <RubatoOnboardingDot /> : null}\n'
        + '                                </SidebarMenuButton>\n', 'replace'],
  ],
  // The active theme card marks itself active (aria-pressed, highlighted card) instead of
  // always rendering as inactive while its preview circles are the only signal.
  'apps/web/src/components/settings/ThemeSettings.tsx': [
    ['      activeModes={activeModesFor(theme.id)}\n      isActive={false}\n',
      '      activeModes={activeModesFor(theme.id)}\n      isActive={activeModesFor(theme.id).length > 0}\n',
      'replace'],
    ['          activeModes={pickedModesFor(null)}\n          isActive={false}\n',
      '          activeModes={pickedModesFor(null)}\n          isActive={pickedModesFor(null).length > 0}\n',
      'replace'],
    ['            activeModes={pickedModesFor(maintainerTheme.id)}\n            isActive={false}\n',
      '            activeModes={pickedModesFor(maintainerTheme.id)}\n            isActive={pickedModesFor(maintainerTheme.id).length > 0}\n',
      'replace'],
    ['            activeModes={pickedModesFor(environmentTheme.id)}\n            isActive={false}\n',
      '            activeModes={pickedModesFor(environmentTheme.id)}\n            isActive={pickedModesFor(environmentTheme.id).length > 0}\n',
      'replace'],
  ],
  // The add-theme dialog opens from a button outside it (controlled `open`), so Base UI
  // has no trigger to restore focus to when it closes; remember the opener instead.
  'apps/web/src/components/settings/ThemeImportDialog.tsx': [
    ['  if (session.open !== open) {\n    setSession(\n',
      '  const returnFocusRef = useRef<HTMLElement | null>(null);\n'
        + '  if (session.open !== open) {\n'
        + '    // Rubato: return focus to the button that opened the dialog (settings-layout-edits.mjs).\n'
        + '    if (open) {\n'
        + '      const active = document.activeElement;\n'
        + '      returnFocusRef.current =\n'
        + '        active instanceof HTMLElement && active !== document.body ? active : null;\n'
        + '    }\n'
        + '    setSession(\n',
      'replace'],
    ['      <DialogPopup className="max-w-3xl overflow-hidden">\n',
      '      <DialogPopup\n'
        + '        className="max-w-3xl overflow-hidden"\n'
        + '        finalFocus={returnFocusRef.current === null ? undefined : () => returnFocusRef.current}\n'
        + '      >\n',
      'replace'],
  ],
  'apps/web/src/components/settings/SettingsScopeSentence.tsx': [
    ['function AccessScopeSentence() {', 'export '],
    ['import { useRenderedSettingsPathname } from "./useRenderedSettingsPathname";\n',
      'import { RUBATO_SETTINGS_DEVICE_ONLY_PATHS } from "./rubatoSettingsRegistry";\n'
        + 'import { useRenderedSettingsPathname } from "./useRenderedSettingsPathname";\n', 'replace'],
    ['  "/settings/about",\n  "/settings/open-source-licenses",\n]);\n',
      '  "/settings/about",\n  "/settings/open-source-licenses",\n  ...RUBATO_SETTINGS_DEVICE_ONLY_PATHS,\n]);\n',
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
    ['  if (pathname === "/settings") {\n    throw redirect({ to: "/settings/general", hash: true, replace: true });\n  }\n',
      '  if (pathname === "/settings") {\n'
        + '    throw redirect({ to: isRubatoOnboardingIncomplete() ? "/settings/onboarding" : "/settings/providers", hash: true, replace: true });\n'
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
