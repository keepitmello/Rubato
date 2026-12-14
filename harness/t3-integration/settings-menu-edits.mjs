// The settings menu in Rubato's 4-group cognitive layout (rubatoSettingsNavGroups.ts).
// T3's list keeps its own name and contents; the exported menu and sidebar label
// overrides are built from it so later T3 pages need no edit here.
export const settingsMenuOverlays = [
  'apps/web/src/components/settings/rubatoSettingsNavGroups.ts',
  'apps/web/src/components/settings/rubatoSettingsNavGroups.test.ts',
];

export const settingsMenuEdits = {
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['import { commandLabel } from "./KeybindingsSettings.logic";\n',
      'import { RUBATO_NAV_LABEL_OVERRIDES, rubatoSettingsNavGroups } from "./rubatoSettingsNavGroups";\n'],
    ['  "/settings/access": msg({ context: "settings navigation item" })`Sharing & access`,\n};',
      '  "/settings/access": msg({ context: "settings navigation item" })`Sharing & access`,\n  // Rubato: sidebar labels for reorganized tabs (settings-menu-edits.mjs).\n  ...RUBATO_NAV_LABEL_OVERRIDES,\n};',
      'replace'],
    ['const ALL_SETTINGS_NAV_GROUPS: ReadonlyArray<SettingsNavGroup> = [',
      '// Rubato: T3\'s menu, regrouped below (settings-menu-edits.mjs).\nconst UPSTREAM_SETTINGS_NAV_GROUPS: ReadonlyArray<SettingsNavGroup> = [',
      'replace'],
    ['const navGroupsWithout = (hidden: ReadonlySet<string>) =>\n',
      '// Rubato: the menu in Rubato\'s 4-group layout (rubatoSettingsNavGroups.ts).\nexport const SETTINGS_NAV_GROUPS = rubatoSettingsNavGroups(UPSTREAM_SETTINGS_NAV_GROUPS);\nconst ALL_SETTINGS_NAV_GROUPS = SETTINGS_NAV_GROUPS;\n\n'],
  ],
  // T3's own structure test names its groups; the menu's headings are Rubato's now.
  'apps/web/src/components/settings/SettingsSidebarNav.composition.browser.test.tsx': [
    ['  await page.getByRole("option", { name: /^Theme\\s*Appearance/ }).click();',
      '  await page.getByRole("option", { name: /^Theme\\s*Display/ }).click(); // Rubato: Display label (settings-menu-edits.mjs)',
      'replace'],
    ['  await expect.element(page.getByRole("button", { name: "Appearance" })).toBeInTheDocument();',
      '  await expect.element(page.getByRole("button", { name: "Display" })).toBeInTheDocument(); // Rubato: Display label (settings-menu-edits.mjs)',
      'replace'],
    ['  await page.getByText("Appearance").click();',
      '  await page.getByText("Display").click(); // Rubato: Display label (settings-menu-edits.mjs)',
      'replace'],
    ['  await page.getByRole("heading", { name: "Agents" }).click();',
      '  await page.getByRole("heading", { name: "AI" }).click(); // Rubato: 4-group layout (settings-menu-edits.mjs)',
      'replace'],
  ],
};
