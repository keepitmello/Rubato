// Settings > About (Rubato release, `rubato update`, `rubato restart`).
// T3's version/updater rows report T3's own release, which a source-built Rubato
// app does not use. The server half is /rubato/app (RubatoServiceRoute.ts,
// src/app/service.mjs). The update dot marks Settings > About.
export const aboutOverlays = [
  'apps/web/src/state/rubatoApp.ts',
  'apps/web/src/components/settings/RubatoAboutSection.tsx',
  'apps/web/src/components/settings/RubatoMobileAppRow.tsx',
  'apps/web/src/state/rubatoApp.test.tsx',
  'apps/web/src/state/rubatoPush.ts',
  'apps/web/src/components/settings/RubatoCompanionThreadNotifications.tsx',
];

// Replace the store link with Rubato's own mobile setup.
export const mobileAppRow = [
  '        <MobileAppSettingsRow />\n',
  '        <RubatoMobileAppRow />\n',
  'replace',
];
