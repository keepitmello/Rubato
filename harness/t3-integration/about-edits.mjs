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
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['  {\n    id: "in-app-notifications",\n',
      [
        '  {',
        '    id: "rubato-companion-thread-notifications",',
        '    title: "Companion-created thread notifications",',
        '    to: "/settings/notifications",',
        '    searchTerms: ["companion work completion failure alerts 알림 컴패니언 작업 완료 실패"],',
        '  },',
        '  {',
        '    id: "rubato-mute-mobile-when-desktop-focused",',
        '    title: "Mute mobile notifications while using desktop",',
        '    to: "/settings/notifications",',
        '    searchTerms: ["mobile phone mute desktop focus duplicate alerts 모바일 알림 중복 포커스"],',
        '  },',
        '',
      ].join('\n')],
  ],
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
  'apps/web/src/components/settings/SettingsSidebarNav.tsx': [
    ['import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";\n',
      'import { RubatoUpdateDot } from "./RubatoAboutSection";\n'],
    ['                                  </span>\n                                </SidebarMenuButton>\n',
      '                                  {to === "/settings/about" ? <RubatoUpdateDot /> : null}\n'],
  ],
};
