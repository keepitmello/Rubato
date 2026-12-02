// Mobile product branding ("T3 Code" → "Rubato") for i18n message resolution
// and hardcoded titles, props, and `{ product: "T3 Code" }` parameters.

export const mobileBrandingOverlays = [];

export const mobileBrandingEdits = {
  'apps/mobile/src/i18n/messages.ts': [
    ['import { getCurrentMessages, mFallback, type M } from "gt-react-native";\n',
      'import { brandRubatoText } from "@t3tools/shared/rubatoWording";\n'],
    [
      'export const m = ((message, values) => (getCurrentMessages() ?? mFallback)(message, values)) as M;\n',
      'export const m = ((message, values) =>\n  brandRubatoText((getCurrentMessages() ?? mFallback)(message, values))) as M;\n',
      'replace',
    ],
  ],
  'apps/mobile/src/lib/authClientMetadata.ts': [
    ['    label: "T3 Code Mobile",', '    label: "Rubato Mobile",', 'replace'],
  ],
  'apps/mobile/src/features/layout/workspace/ListSearchToolbar.android.tsx': [
    ['      title="T3 Code"', '      title="Rubato"', 'replace'],
  ],
  'apps/mobile/src/features/layout/workspace/WorkspaceListHeader.android.tsx': [
    ['      title="T3 Code"', '      title="Rubato"', 'replace'],
  ],
  'apps/mobile/src/features/settings/SettingsEnvironmentDetailRouteScreen.tsx': [
    [
      '        ? gt`Install ${{ product: "T3 Code" }} ${{ version: targetVersion }}. The desktop app will close and relaunch. Running threads may be interrupted.`',
      '        ? gt`Install ${{ product: "Rubato" }} ${{ version: targetVersion }}. The desktop app will close and relaunch. Running threads may be interrupted.`',
      'replace',
    ],
    [
      '        : gt`Install ${{ product: "T3 Code" }} ${{ version: targetVersion }}. The server will restart and reconnect. Running threads may be interrupted.`,',
      '        : gt`Install ${{ product: "Rubato" }} ${{ version: targetVersion }}. The server will restart and reconnect. Running threads may be interrupted.`,',
      'replace',
    ],
    ['                <SettingsSection title="T3 Code">', '                <SettingsSection title="Rubato">', 'replace'],
    [
      '                          : gt`Update and restart ${{ product: "T3 Code" }} on this machine.`}',
      '                          : gt`Update and restart ${{ product: "Rubato" }} on this machine.`}',
      'replace',
    ],
  ],
  'apps/mobile/src/features/settings/OutdatedServerUpdateSection.tsx': [
    [
      '      gt`Install ${{ product: "T3 Code" }} ${{ version: targetVersion }}. ${{ product: "T3 Code" }} restarts on that machine and reconnects. Running threads may be interrupted.`,',
      '      gt`Install ${{ product: "Rubato" }} ${{ version: targetVersion }}. ${{ product: "Rubato" }} restarts on that machine and reconnects. Running threads may be interrupted.`,',
      'replace',
    ],
    ['    <SettingsSection title="T3 Code">', '    <SettingsSection title="Rubato">', 'replace'],
    [
      '              : gt`This app needs a newer version of ${{ product: "T3 Code" }} on this machine.`}',
      '              : gt`This app needs a newer version of ${{ product: "Rubato" }} on this machine.`}',
      'replace',
    ],
  ],
  'apps/mobile/src/features/settings/SettingsNotificationsRouteScreen.tsx': [
    [
      '      gt`Open system Settings to disable notifications for ${{ product: "T3 Code" }}.`,',
      '      gt`Open system Settings to disable notifications for ${{ product: "Rubato" }}.`,',
      'replace',
    ],
    [
      '                    gt`Open Android Settings, select ${{ product: "T3 Code" }}, then enable Live Updates in Notifications.`,',
      '                    gt`Open Android Settings, select ${{ product: "Rubato" }}, then enable Live Updates in Notifications.`,',
      'replace',
    ],
  ],
  'apps/mobile/src/features/settings/SettingsScheduledTasksRouteScreen.tsx': [
    ['        gt`This environment runs an older ${{ product: "T3 Code" }}. Update it to schedule a one-time task, or pick another schedule.`,',
      '        gt`This environment runs an older ${{ product: "Rubato" }}. Update it to schedule a one-time task, or pick another schedule.`,', 'replace'],
  ],
  'apps/mobile/src/features/settings/VoiceModelSection.tsx': [
    ['              : gt`No model installed · Add one using ${{ product: "T3 Code" }} on ${{ environment: props.label }}`',
      '              : gt`No model installed · Add one using ${{ product: "Rubato" }} on ${{ environment: props.label }}`', 'replace'],
  ],
  'apps/mobile/src/features/settings/SettingsVoiceRouteScreen.tsx': [
    ['                : gt`Turn on microphone access for ${{ product: "T3 Code" }} in Settings to use voice input.`}',
      '                : gt`Turn on microphone access for ${{ product: "Rubato" }} in Settings to use voice input.`}', 'replace'],
  ],
  'apps/mobile/src/state/use-thread-composer-state.ts': [
    ['        msg`Update this environment\'s ${{ product: "T3 Code" }} server to use side chats.`,',
      '        msg`Update this environment\'s ${{ product: "Rubato" }} server to use side chats.`,', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadNavigationSidebar.tsx': [
    [
      '      accessibilityLabel={gt`${{ appName: "T3 Code" }}, Threads`}',
      '      accessibilityLabel={gt`${{ appName: "Rubato" }}, Threads`}',
      'replace',
    ],
  ],
  'apps/mobile/src/features/threads/ThreadComposer.tsx': [
    ['      projectTitle: props.environmentLabel ?? "T3 Code",', '      projectTitle: props.environmentLabel ?? "Rubato",', 'replace'],
  ],
  'apps/mobile/src/features/agent-awareness/remoteRegistration.ts': [
    ['        title: "T3 Code",', '        title: "Rubato",', 'replace'],
  ],
  'apps/mobile/src/widgets/agentActivityWidgetTimeline.ts': [
    ['      title: "T3 Code",', '      title: "Rubato",', 'replace'],
  ],
  'apps/mobile/src/widgets/AgentActivityWidget.tsx': [
    ['    : "Open T3 Code to load agent activity";', '    : "Open Rubato to load agent activity";', 'replace'],
    ['          {summary || (accessory ? "T3 Code" : "")}', '          {summary || (accessory ? "Rubato" : "")}', 'replace'],
  ],
  'apps/mobile/src/features/diagnostics/crash-log-model.ts': [
    ['  const header = `T3 Code ${app.version} (${app.build})`;', '  const header = `Rubato ${app.version} (${app.build})`;', 'replace'],
  ],
};
