// The context ring shows the prompt cache. T3 v0.1.11 dropped the composer's context ring
// for a Context row in Thread details; Rubato keeps the ring (RubatoContextWindowMeter.tsx,
// T3 v0.1.0's ring with these additions): it turns red when the cache is cold, and its
// popover puts the cache facts and the thread's own warmer switch above the context window.
// The cache comes with the thread's Rubato state (GET /rubato/session-state, read by
// ChatView's useRubatoSessionState); ChatView hands the composer that and the same context
// snapshot Thread details reads. The switch posts to /rubato/cache-warming, which the bridge
// answers (bridge.mjs).
//
// The ring keeps v0.1.0's client setting, contextWindowMeterEnabled (off unless turned on),
// and its switch, Context window indicator, now on Settings › Labs: T3 v0.1.11 dropped both
// together with its legacy section in General.
export const cacheOverlays = [
  'apps/web/src/components/sidebar/RubatoCacheCapsule.tsx',
  'apps/web/src/components/sidebar/RubatoCacheCapsule.test.tsx',
  'apps/server/src/RubatoCacheWarming.ts',
  'apps/web/src/state/rubatoCacheWarming.ts',
  'apps/web/src/components/chat/RubatoCacheSection.tsx',
  'apps/web/src/components/chat/RubatoCacheSection.test.tsx',
  'apps/web/src/components/chat/RubatoColdCacheConfirm.tsx',
  'apps/web/src/components/chat/RubatoColdCacheConfirm.test.tsx',
  'apps/web/src/components/chat/RubatoContextWindowMeter.tsx',
  'apps/web/src/components/settings/RubatoAutoCompactSettings.tsx',
];

export const cacheEdits = {
  // The ring sits left of the send button, where T3 v0.1.0 had it. Optimize context
  // (T3's manual compaction) shows when the thread's provider takes /compact.
  'packages/contracts/src/settings.ts': [
    ['  boringSidebarEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),\n',
      '  // Rubato: the composer\'s context ring, off unless turned on (cache-edits.mjs).\n  contextWindowMeterEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),\n'],
  ],
  'apps/web/src/components/settings/LabsSettingsPanel.tsx': [
    ['        <BoringSidebarRow />\n', '        <RubatoContextRingRow />\n'],
    ['function BoringSidebarRow() {\n',
      [
        '/** Rubato: the composer\'s context ring with the prompt cache (cache-edits.mjs). */',
        'function RubatoContextRingRow() {',
        '  const searchableSetting = useSearchableSetting();',
        '  const settings = useScopedSettings();',
        '  const updateSettings = useUpdateScopedSettings();',
        '  const gt = useGT();',
        '  return (',
        '    <SettingsRow',
        '      {...searchableSetting("legacy-context-window-indicator")}',
        '      description={gt`Shows context window usage as a circular indicator in the composer.`}',
        '      control={',
        '        <Switch',
        '          checked={settings.contextWindowMeterEnabled}',
        '          onCheckedChange={(checked) =>',
        '            updateSettings({ contextWindowMeterEnabled: Boolean(checked) })',
        '          }',
        '          aria-label={gt`Context window indicator (legacy)`}',
        '        />',
        '      }',
        '    />',
        '  );',
        '}',
        '',
        '',
      ].join('\n')],
  ],
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoCacheWarmingRouteLayer } from "./RubatoCacheWarming.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoCacheWarmingRouteLayer,\n'],
  ],
};
