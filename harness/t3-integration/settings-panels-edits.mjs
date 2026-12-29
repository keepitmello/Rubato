import { mobileAppRow } from './about-edits.mjs';

// Restore defaults: keep the dirty label paired with the key we actually reset.
// Emit literal gt tags so the translation extractor still sees each label.
const sound = {
  notificationCompletionSound: 'Completion sound',
  notificationInputSound: 'Input sound',
  notificationCompanionSound: 'Companion message sound',
};
const meter = { contextWindowMeterEnabled: 'Context window indicator' };
const width = { chatWidthPercent: 'Chat width' };
const dirty = (settings) => Object.entries(settings).map(([key, label]) =>
  `    ...(settings.${key} !== DEFAULT_UNIFIED_SETTINGS.${key}
      ? [gt\`${label}\`]
      : []),
`).join('');
const reset = (settings) => Object.keys(settings).map((key) =>
  `      ${key}: DEFAULT_UNIFIED_SETTINGS.${key},\n`).join('');

export const settingsPanelsEdits = {
  'apps/web/src/components/settings/SettingsPanels.tsx': [
    ['import { MobileAppSettingsRow } from "./MobileAppSettingsRow";\n',
      `import { RubatoAboutSection } from "./RubatoAboutSection";
import { RubatoCompanionThreadNotifications, RubatoDesktopFocusNotifications } from "./RubatoCompanionThreadNotifications";
import { RubatoMobileAppRow } from "./RubatoMobileAppRow";
import { RubatoNotificationSoundSettings } from "./RubatoNotificationSoundSettings";
import { RubatoSidebarSectionsSettingsRows } from "./RubatoSidebarSectionsSetting";
`, 'replace'],
    // General: release and update controls precede all notification rows.
    ['      <SettingsSection id="notifications" title={gt`Notifications`}>\n        <NotificationSettings />\n',
      `      <SettingsSection id="rubato-about" title={gt\`About\`}>
        <RubatoAboutSection />
      </SettingsSection>
      <SettingsSection id="notifications" title="Notify me about">
        <NotificationSettings />
`, 'replace'],
    ['        <SettingsRow\n          {...setting("in-app-notifications")}\n',
      `        <RubatoCompanionThreadNotifications />
      </SettingsSection>
      <SettingsSection id="rubato-notification-devices" title="App and phone notifications">
        <RubatoDesktopFocusNotifications />
`],
    ['      <SettingsSection id="sidebar" title={gt`Sidebar`}>\n',
      `      <SettingsSection id="rubato-notification-sounds" title="Notification sounds">
        <RubatoNotificationSoundSettings />
      </SettingsSection>

`],
    ['              aria-label={gt`Working section`}\n            />\n          }\n        />\n      </SettingsSection>\n',
      `              aria-label={gt\`Working section\`}
            />
          }
        />
        <RubatoSidebarSectionsSettingsRows />
      </SettingsSection>
`, 'replace'],
    // Hide T3's desktop updater, retaining the upstream definition for pin reviews.
    ['        {isElectron || HOSTED_APP_CHANNEL ? (\n          <AboutVersionSection />\n        ) : (\n',
      '        {isElectron || HOSTED_APP_CHANNEL ? null : (\n', 'replace'],
    ['function AboutVersionSection() {\n', 'export function AboutVersionSection() {\n', 'replace'],
    mobileAppRow,
    ['    ...(settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? [gt`Chat width`] : []),\n', dirty(width), 'replace'],
    ['      chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth,\n', reset(width), 'replace'],
    ['    ...(settings.inAppNotificationsEnabled !== DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled\n', dirty(sound)],
    ['      inAppNotificationsEnabled: DEFAULT_UNIFIED_SETTINGS.inAppNotificationsEnabled,\n', reset(sound)],
    ['    ...(settings.enableAgentBrowserAccess !== DEFAULT_UNIFIED_SETTINGS.enableAgentBrowserAccess\n      ? [gt`Agent browser access`]\n      : []),\n', dirty(meter), 'replace'],
    ['      enableAgentBrowserAccess: DEFAULT_UNIFIED_SETTINGS.enableAgentBrowserAccess,\n', '', 'replace'],
    ['      autoResumeLimitedThreads: DEFAULT_UNIFIED_SETTINGS.autoResumeLimitedThreads,\n', reset(meter)],
  ],
};
