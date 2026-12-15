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
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['  {\n    id: "boring-sidebar",\n',
      [
        '  {',
        '    id: "legacy-context-window-indicator",',
        '    title: msg("Context window indicator (legacy)"),',
        '    to: "/settings/labs",',
        '    searchTerms: [msg("composer meter usage tokens circle old ring prompt cache 컨텍스트 링 캐시")],',
        '  },',
        '  {',
        '    id: "rubato-auto-compact-threshold",',
        '    title: msg("Auto-compact nudge threshold"),',
        '    to: "/settings/labs",',
        '    searchTerms: [msg("auto compact context threshold nudge 자동 압축 임계점 75%")],',
        '  },',
        '  {',
        '    id: "rubato-auto-compact-pre-expiry",',
        '    title: msg("Pre-expiry auto-compact minimum context"),',
        '    to: "/settings/labs",',
        '    searchTerms: [msg("auto compact cache expiry minimum tokens 자동 압축 캐시 식기전 250k")],',
        '  },',
        '',
      ].join('\n')],
  ],
  // Restore defaults turns the ring off again, as on v0.1.0.
  'apps/web/src/components/settings/SettingsPanels.tsx': [
    ['    ...(settings.enableAgentBrowserAccess !== DEFAULT_UNIFIED_SETTINGS.enableAgentBrowserAccess\n',
      '    ...(settings.contextWindowMeterEnabled !== DEFAULT_UNIFIED_SETTINGS.contextWindowMeterEnabled\n      ? [gt`Context window indicator`]\n      : []),\n'],
    ['      autoResumeLimitedThreads: DEFAULT_UNIFIED_SETTINGS.autoResumeLimitedThreads,\n',
      '      contextWindowMeterEnabled: DEFAULT_UNIFIED_SETTINGS.contextWindowMeterEnabled,\n'],
  ],
  'apps/web/src/components/chat/useComposerSend.ts': [
    ['import { msg } from "gt-react";\n',
      [
        'import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";',
        'import type { RubatoCacheSnapshot } from "~/state/rubatoSessionState";',
        'import { rubatoCacheIsCold } from "./RubatoCacheSection";',
        'import { confirmRubatoColdCacheSend } from "./RubatoColdCacheConfirm";',
        '',
      ].join('\n')],
    ['  readonly resumeCompactionTokens: number | null;\n',
      '  readonly rubatoCache?: RubatoCacheSnapshot | null;\n  readonly rubatoContextWindow?: ContextWindowSnapshot | null;\n'],
    ['    resumeCompactionTokens,\n    usageLimitsKey,\n',
      '    rubatoCache,\n    rubatoContextWindow,\n'],
    ['    if (\n      isCurrentRouteThread() &&\n      composerRef.current?.validateProviderInput(outgoingMessageText) === false\n    ) {\n      return;\n    }\n',
      [
        '    if (',
        '      isCurrentRouteThread() &&',
        '      composerRef.current?.validateProviderInput(outgoingMessageText) === false',
        '    ) {',
        '      return;',
        '    }',
        '    if (',
        '      isServerThread &&',
        '      !freshArm &&',
        '      phase !== "running" &&',
        '      multipleModelSelections === null &&',
        '      rubatoCacheIsCold(rubatoCache, Date.now())',
        '    ) {',
        '      // A background image send needs no mounted composer unless it must ask first.',
        '      if (!isCurrentRouteThread()) return;',
        '      const confirmed = await confirmRubatoColdCacheSend({',
        '        threadKey: routeThreadKey,',
        '        cache: rubatoCache ?? null,',
        '        contextWindow: rubatoContextWindow ?? null,',
        '      });',
        '      if (!confirmed || !isCurrentRouteThread()) return;',
        '    }',
        '',
      ].join('\n'), 'replace'],
  ],
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoCacheWarmingRouteLayer } from "./RubatoCacheWarming.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoCacheWarmingRouteLayer,\n'],
  ],
};
