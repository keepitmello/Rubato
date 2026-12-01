// Mobile product branding ("T3 Code" → "Rubato") for i18n message resolution
// and hardcoded titles, props, and `{ product: "T3 Code" }` parameters.

export const mobileBrandingOverlays = [];

export const mobileBrandingEdits = {
  'apps/mobile/src/i18n/messages.ts': [
    ['import { DEFAULT_LOCALE } from "./locales";\n',
      'import { brandRubatoText } from "@t3tools/shared/rubatoWording";\n'],
    [
      '  return typeof target === "string"\n    ? gtFallback(target, { ...options, $locale: activeLocale, $_fallback: source })\n    : gtFallback(source, { ...options, $locale: DEFAULT_LOCALE });\n',
      '  return brandRubatoText(\n    typeof target === "string"\n      ? gtFallback(target, { ...options, $locale: activeLocale, $_fallback: source })\n      : gtFallback(source, { ...options, $locale: DEFAULT_LOCALE }),\n  );\n',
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
      '            "Install {product} {version}. The desktop app will close and relaunch. Running threads may be interrupted.",\n            { product: "T3 Code", version: targetVersion },',
      '            "Install {product} {version}. The desktop app will close and relaunch. Running threads may be interrupted.",\n            { product: "Rubato", version: targetVersion },',
      'replace',
    ],
    [
      '            "Install {product} {version}. The server will restart and reconnect. Running threads may be interrupted.",\n            { product: "T3 Code", version: targetVersion },',
      '            "Install {product} {version}. The server will restart and reconnect. Running threads may be interrupted.",\n            { product: "Rubato", version: targetVersion },',
      'replace',
    ],
    ['                <SettingsSection title="T3 Code">', '                <SettingsSection title="Rubato">', 'replace'],
    [
      '                          : gt("Update and restart {product} on this machine.", {\n                              product: "T3 Code",\n                            })}',
      '                          : gt("Update and restart {product} on this machine.", {\n                              product: "Rubato",\n                            })}',
      'replace',
    ],
  ],
  'apps/mobile/src/features/settings/OutdatedServerUpdateSection.tsx': [
    [
      '        "Install {product} {version}. {product} restarts on that machine and reconnects. Running threads may be interrupted.",\n        { product: "T3 Code", version: targetVersion },',
      '        "Install {product} {version}. {product} restarts on that machine and reconnects. Running threads may be interrupted.",\n        { product: "Rubato", version: targetVersion },',
      'replace',
    ],
    ['    <SettingsSection title="T3 Code">', '    <SettingsSection title="Rubato">', 'replace'],
    [
      '              : gt("This app needs a newer version of {product} on this machine.", {\n                  product: "T3 Code",\n                })}',
      '              : gt("This app needs a newer version of {product} on this machine.", {\n                  product: "Rubato",\n                })}',
      'replace',
    ],
  ],
  'apps/mobile/src/features/settings/SettingsNotificationsRouteScreen.tsx': [
    [
      '      gt("Open system Settings to disable notifications for {product}.", { product: "T3 Code" }),',
      '      gt("Open system Settings to disable notifications for {product}.", { product: "Rubato" }),',
      'replace',
    ],
    [
      '                      "Open Android Settings, select {product}, then enable Live Updates in Notifications.",\n                      { product: "T3 Code" },',
      '                      "Open Android Settings, select {product}, then enable Live Updates in Notifications.",\n                      { product: "Rubato" },',
      'replace',
    ],
  ],
  'apps/mobile/src/features/settings/SettingsScheduledTasksRouteScreen.tsx': [
    ['          { product: "T3 Code" },', '          { product: "Rubato" },', 'replace'],
  ],
  'apps/mobile/src/features/settings/VoiceModelSection.tsx': [
    ['                  product: "T3 Code",', '                  product: "Rubato",', 'replace'],
  ],
  'apps/mobile/src/features/settings/SettingsVoiceRouteScreen.tsx': [
    ['                    product: "T3 Code",', '                    product: "Rubato",', 'replace'],
  ],
  'apps/mobile/src/state/use-thread-composer-state.ts': [
    ['          product: "T3 Code",', '          product: "Rubato",', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadNavigationSidebar.tsx': [
    [
      '      accessibilityLabel={gt("{appName}, Threads", { appName: "T3 Code" })}',
      '      accessibilityLabel={gt("{appName}, Threads", { appName: "Rubato" })}',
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
