// T3's settings navigation structure test names T3's own menu groups; Rubato's
// settings registry (rubatoSettingsRegistry.ts) gives them Rubato's 4-group names.
export const settingsMenuOverlays = [];

export const settingsMenuEdits = {
  'apps/web/src/components/settings/SettingsSidebarNav.composition.browser.test.tsx': [
    ['  await page.getByRole("option", { name: /^Theme\\s*Appearance/ }).click();',
      '  await page.getByRole("option", { name: /^Theme\\s*Display/ }).click(); // Rubato: Display label (rubatoSettingsRegistry.ts)',
      'replace'],
    ['  await expect.element(page.getByRole("button", { name: "Appearance" })).toBeInTheDocument();',
      '  await expect.element(page.getByRole("button", { name: "Display" })).toBeInTheDocument(); // Rubato: Display label (rubatoSettingsRegistry.ts)',
      'replace'],
    ['  await page.getByText("Appearance").click();',
      '  await page.getByText("Display").click(); // Rubato: Display label (rubatoSettingsRegistry.ts)',
      'replace'],
    ['  await page.getByRole("heading", { name: "Agents" }).click();',
      '  await page.getByRole("heading", { name: "AI" }).click(); // Rubato: 4-group layout (rubatoSettingsRegistry.ts)',
      'replace'],
  ],
};
