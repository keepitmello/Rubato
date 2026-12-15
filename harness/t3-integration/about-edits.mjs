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

export const aboutEdits = {
  'apps/web/src/components/settings/SettingsPanels.tsx': [
    ['import { MobileAppSettingsRow } from "./MobileAppSettingsRow";\n',
      'import { RubatoMobileAppRow } from "./RubatoMobileAppRow";\n', 'replace'],
    ['import { useDesktopUpdateState } from "../../state/desktopUpdate";\n',
      'import { RubatoAboutSection } from "./RubatoAboutSection";\n'
        + 'import { RubatoCompanionThreadNotifications, RubatoDesktopFocusNotifications } from "./RubatoCompanionThreadNotifications";\n'],
    ['        <NotificationSettings />\n', '        <RubatoCompanionThreadNotifications />\n        <RubatoDesktopFocusNotifications />\n'],
    ['    <SettingsPageContainer>\n      <SettingsSection id="notifications" title={gt`Notifications`}>\n',
      [
        '    <SettingsPageContainer>',
        "      {/* Rubato: the checkout's release, `rubato update` and `rubato restart` (about-edits.mjs). */}",
        '      <SettingsSection id="rubato-about" title={gt`About`}>',
        '        <RubatoAboutSection />',
        '      </SettingsSection>',
        '      <SettingsSection id="notifications" title={gt`Notifications`}>',
        '',
      ].join('\n'),
      'replace'],
    ['        <MobileAppSettingsRow />\n',
      '        <RubatoMobileAppRow />\n', 'replace'],
  ],
};
