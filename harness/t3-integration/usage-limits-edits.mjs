// The Usage page's subscription bars for Rubato's own accounts. T3 reads quota through each
// vendor CLI's login, and Rubato runs on its own credentials instead, so the bars were empty.
// Rubato's accounts join as a usage-limit source of kind "rubato" beside any CLIProxyAPI hub:
// one row per account under that provider's icon, read by `rubato auth usage --json`
// (overlay/apps/server/src/usage/RubatoUsageLimits.ts, harness/scripts/rubato-usage.mjs).
//
// The page shows long windows (weekly, monthly) and Gemini's five-hour quota by default. Each
// provider's heading moves it up or down, folds it away, and switches each of its windows on or
// off; each window's card moves it up or down within its provider. The arrangement stays in this browser
// (overlay/apps/web/src/components/usage/rubatoUsageLayout.ts, with its meaning in
// overlay/packages/shared/src/rubatoUsageLayout.ts, which the phone shares).
//
// Each account's bar says, as CodexBar does, how far its spend is off an even pace and when it
// runs out at the speed so far ("12% in deficit · Runs out in 21h 32m"), and T3's even-pace tick
// turns red in deficit and green in reserve (overlay/packages/shared/src/rubatoUsagePace.ts,
// shared with the phone's Usage page in mobile/shell-edits.mjs).
//
// The page's token and cost history reads Rubato's own sessions too. They are Pi session logs
// under ~/.rubato-pi/agent/sessions, which T3's Pi reader never looked at, so usage through
// Rubato (most of the Claude use) was missing. The summary splits that directory into one source
// per model vendor (overlay/apps/server/src/usage/rubatoVendorUsage.ts): Anthropic under Claude,
// OpenAI Codex under Codex, xAI under Grok, Antigravity and Cursor under their own, and a
// Gemini or DeepSeek model reached through another road (Vertex, OpenGateway) under Gemini or
// DeepSeek, two usage kinds Rubato adds. Each model keeps its full name, so DeepSeek's eco and
// ultrafast lanes stay apart. The split happens after the scan cache, which holds one provider per
// file, and before the clients, which take one provider per source.
export const usageLimitsOverlays = [
  'apps/server/src/usage/RubatoUsageLimits.ts',
  'apps/server/src/usage/RubatoUsageLimits.test.ts',
  'apps/web/src/components/usage/RubatoUsagePoolSection.tsx',
  'apps/web/src/components/usage/rubatoUsageEnvironmentFilter.ts',
  'apps/web/src/components/usage/rubatoUsageEnvironmentFilter.test.ts',
  'apps/web/src/components/usage/rubatoUsageLayout.ts',
  'apps/web/src/components/usage/rubatoUsageLayout.test.ts',
  'packages/shared/src/rubatoUsageLayout.ts',
  'packages/shared/src/rubatoUsagePace.ts',
  'packages/shared/src/rubatoUsagePace.test.ts',
  'apps/web/src/components/usage/rubatoUsagePace.browser.test.tsx',
  'apps/server/src/usage/rubatoVendorUsage.ts',
  'apps/server/src/usage/rubatoVendorUsage.test.ts',
];

const PACE_TICK_OLD = [
  '                <span className="w-0.5 rounded-full bg-foreground" />',
  '              </span>',
  '              <span',
  '                className={cn(',
  '                  "flex h-1 justify-center rounded-t-xs bg-background pt-px @2xl/pool:h-1.5 @2xl/pool:py-px",',
  '                  fullHeightMarker && "@2xl/pool:hidden",',
  '                )}',
  '              >',
  '                <span className="w-0.5 rounded-full bg-foreground" />',
].join('\n');

const PACE_TICK_NEW = [
  '                <span className={cn("w-0.5 rounded-full", PACE_TICK[paceForecast(window, now)?.stage ?? "on"])} />',
  '              </span>',
  '              <span',
  '                className={cn(',
  '                  "flex h-1 justify-center rounded-t-xs bg-background pt-px @2xl/pool:h-1.5 @2xl/pool:py-px",',
  '                  fullHeightMarker && "@2xl/pool:hidden",',
  '                )}',
  '              >',
  '                <span className={cn("w-0.5 rounded-full", PACE_TICK[paceForecast(window, now)?.stage ?? "on"])} />',
].join('\n');

export const usageLimitsEdits = {
  'apps/web/src/components/usage/UsagePage.tsx': [
    [
      '} from "./usagePagePreferences";\n',
      '} from "./usagePagePreferences";\nimport { readSavedUsageEnvironmentIds, saveUsageEnvironmentIds } from "./rubatoUsageEnvironmentFilter";\n',
      'replace',
    ],
    [
      '  const [selectedEnvironmentIds, setSelectedEnvironmentIds] =\n    useState<ReadonlySet<EnvironmentId> | null>(null);',
      '  const [selectedEnvironmentIds, setSelectedEnvironmentIds] =\n    useState<ReadonlySet<EnvironmentId> | null>(readSavedUsageEnvironmentIds);',
      'replace',
    ],
    [
      '            onSelectionChange={setSelectedEnvironmentIds}',
      '            onSelectionChange={(next) => {\n              setSelectedEnvironmentIds(next);\n              saveUsageEnvironmentIds(next);\n            }}',
      'replace',
    ],
  ],
  'apps/web/src/components/usage/UsageLimitsPooled.tsx': [
    ['} from "./UsageLimits";\n', '} from "./UsageLimits";\nimport { paceForecast } from "@t3tools/shared/rubatoUsagePace";\nimport { PACE_TICK, PaceForecastLine, RubatoPoolSection, SegmentNameHeader, SegmentWeightRow } from "./RubatoUsagePoolSection";\nimport { useRubatoUsageLayout } from "./rubatoUsageLayout";\nimport { useRubatoUsageAccountPrefs } from "./rubatoUsageWeights";\n', 'replace'],
    [PACE_TICK_OLD, PACE_TICK_NEW, 'replace'],
    [
      '          {resetsIn || credits ? (\n',
      '          {credits ? (\n            <span className="ms-auto flex shrink-0 items-center gap-0.5 rounded-sm bg-background/85 px-1.5 py-0.5 text-2xs font-semibold whitespace-nowrap text-foreground tabular-nums">\n              <TicketIcon className="size-3" aria-hidden />\n              {credits}\n            </span>\n          ) : null}\n          {(false as boolean) && (resetsIn || credits) ? (\n',
      'replace',
    ],
    [
      '      <LegendRow payload={payload} color={color} now={now} index={index} />',
      [
        '      <LegendRow payload={payload} color={color} now={now} index={index} />',
        '      <PaceForecastLine',
        '        window={window}',
        '        now={now}',
        '        refillIn={refillIn}',
        '        className="hidden px-0.5 pt-0.5 @2xl/pool:flex"',
        '        style={{ gridColumn: index, gridRow: 2 }}',
        '      />',
      ].join('\n'),
      'replace',
    ],
    [
      '<span className="shrink-0 font-semibold text-foreground tabular-nums">\n        {usageLimitDisplayPercent(remaining, showUsed)}%\n      </span>',
      '<span className="shrink-0 font-semibold text-foreground tabular-nums">\n        {usageLimitDisplayPercent(remaining, showUsed)}%\n      </span>\n      <PaceForecastLine window={window} now={now} className="min-w-0 flex-1" />',
      'replace',
    ],
    [
      '  const pools = collectLimitPools(collectLimitAccounts(presentations), now);',
      [
        '  const layout = useRubatoUsageLayout();',
        '  const accountPrefs = useRubatoUsageAccountPrefs();',
        '  const pools = layout.arrange(',
        '    accountPrefs',
        '      .applyPools(',
        '        collectLimitPools(accountPrefs.applyAccounts(collectLimitAccounts(presentations)), now),',
        '        now,',
        '      )',
        '      .filter((pool) => layout.keepsPool(pool)),',
        '  );',
      ].join('\n'),
      'replace',
    ],
    [
      '      <div\n        className="grid gap-x-1 gap-y-1"\n        style={{ gridTemplateColumns: `repeat(${pool.columns.length}, minmax(0, 1fr))` }}\n      >',
      [
        '      <div',
        '        className="grid gap-x-1 gap-y-1"',
        '        style={{ gridTemplateColumns: accountPrefs.gridTemplate(pool.columns) }}',
        '      >',
      ].join('\n'),
      'replace',
    ],
    [
      '  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));\n  const gt = useGT();',
      '  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));\n  const accountPrefs = useRubatoUsageAccountPrefs();\n  const gt = useGT();',
      'replace',
    ],
    [
      '      {choices.length > 0 && redeem ? (',
      [
        '      <SegmentWeightRow account={account} />',
        '      {choices.length > 0 && redeem ? (',
      ].join('\n'),
      'replace',
    ],
    [
      '          <span dir="auto" className="truncate">\n            {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}\n          </span>',
      '          <SegmentNameHeader\n            account={account}\n            fallback={providerClients.get(account.driver)?.label ?? String(account.driver)}\n          />',
      'replace',
    ],
    [
      '        {pools.map((pool) => (\n          <Fragment key={pool.driver}>\n            <PoolSection\n              pool={pool}\n              now={now}\n              links={externalLinks.filter((link) => link.driver === pool.driver)}\n            />',
      [
        '        {pools.map((pool, index) => (',
        '          <Fragment key={pool.driver}>',
        '            <RubatoPoolSection',
        '              pool={pool}',
        '              links={externalLinks.filter((link) => link.driver === pool.driver)}',
        '              collapsed={layout.isCollapsed(pool.driver)}',
        '              onToggle={() => layout.toggle(pool.driver)}',
        '              onMove={(delta) =>',
        '                layout.move(',
        '                  pools.map((entry) => entry.driver),',
        '                  pool.driver,',
        '                  delta,',
        '                )',
        '              }',
        '              canMoveUp={index > 0}',
        '              canMoveDown={index < pools.length - 1}',
        '              layout={layout}',
        '              renderLink={(link) => <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />}',
        '              renderCard={(window, details) => (',
        '                <PoolWindowCard',
        '                  pool={window}',
        '                  color={barColor(pool.driver)}',
        '                  now={now}',
        '                  label={details?.label}',
        '                  description={details?.description}',
        '                />',
        '              )}',
        '            />',
      ].join('\n'),
      'replace',
    ],
  ],
  'packages/contracts/src/providerUsageLimits.ts': [
    [
      'export const UsageLimitSourceSnapshot = Schema.Struct({\n  id: UsageLimitSourceId,\n  kind: Schema.Literals(["cliproxy", "http"]),',
      'export const UsageLimitSourceSnapshot = Schema.Struct({\n  id: UsageLimitSourceId,\n  kind: Schema.Literals(["cliproxy", "http", "rubato"]),',
      'replace',
    ],
  ],
  'apps/server/src/usage/UsageLimitSources.ts': [
    ['import { makeCliproxyApi } from "./cliproxyApi.ts";', 'import { readRubatoUsageSource } from "./RubatoUsageLimits.ts";\n'],
    [
      '      yield* publish(keepLastGoodReadings(yield* Ref.get(stateRef), snapshots));\n    },\n    refreshLock.withPermits(1),\n    Effect.ignoreCause({ log: true }),\n  );',
      [
        '      // Rubato\'s own accounts, beside any configured hub (RubatoUsageLimits.ts).',
        '      const rubato = yield* readRubatoUsageSource(settings, yield* Ref.get(stateRef));',
        '      yield* publish(',
        '        keepLastGoodReadings(yield* Ref.get(stateRef), rubato ? [...snapshots, rubato] : snapshots),',
        '      );',
        '    },',
        '    refreshLock.withPermits(1),',
        '    Effect.ignoreCause({ log: true }),',
        '  );',
      ].join('\n'),
      'replace',
    ],
  ],
  'packages/shared/src/usageLimits.ts': [
    ['        sourceLabel: "CLI Proxy",', '        sourceLabel: source.kind === "rubato" ? "Rubato" : "CLI Proxy",', 'replace'],
  ],
  'packages/provider-pi/src/server/usage.ts': [
    ['      { dir: yield* resolvePiSessionsDir(environment, launchHome) },',
      '      { dir: yield* resolvePiSessionsDir(environment, launchHome) },\n'
      + '      // Rubato: its sessions are Pi logs under its own home (rubatoVendorUsage.ts splits them by vendor).\n'
      + '      { dir: path.join(home, ".rubato-pi", "agent", "sessions") },',
      'replace'],
  ],
  'apps/server/src/usage/UsageService.ts': [
    ['import { grokUsageFormat } from "./grokTranscriptUsage.ts";',
      'import { splitRubatoVendorSources } from "./rubatoVendorUsage.ts";\n'],
    ['    const crossFileSessions = sharedSessions(allFiles);',
      '    // Rubato: a Pi directory reports one source per model vendor (rubatoVendorUsage.ts).\n'
      + '    const rubatoSources = splitRubatoVendorSources(scannedDirs, filesByDir);\n'],
    ['    ] of scannedDirs.entries()) {\n      let scannedFiles = 0;',
      '    ] of rubatoSources.dirs.entries()) {\n      let scannedFiles = 0;', 'replace'],
    ['      for (const file of filesByDir[index] ?? []) {\n        const cached = activeCachedFiles.get(file);',
      '      for (const file of rubatoSources.files[index] ?? []) {\n        const cached = activeCachedFiles.get(file);', 'replace'],
  ],
  // Gemini and DeepSeek as usage kinds, with their names, colours and marks on the page.
  'packages/contracts/src/usage.ts': [
    ['  "pi",\n  "muse",\n  "githubCopilot",\n]);\nexport type UsageProviderKind', '  "pi",\n  "muse",\n  "githubCopilot",\n  "gemini",\n  "deepseek",\n]);\nexport type UsageProviderKind', 'replace'],
  ],
  'apps/web/src/components/usage/usageProviders.ts': [
    ['} satisfies Record<UsageProviderKind, UsageProviderPresentation>;',
      '  gemini: { label: "Gemini", color: "#4796e3", driverKind: ProviderDriverKind.make("gemini") },\n'
      + '  deepseek: { label: "DeepSeek", color: "#4d6bfe", driverKind: ProviderDriverKind.make("deepseek") },\n'
      + '} satisfies Record<UsageProviderKind, UsageProviderPresentation>;',
      'replace'],
  ],
  'packages/shared/package.json': [
    ['    "./usageLimitsCopy": "./src/usageLimitsCopy.ts",\n',
      '    "./rubatoUsageLayout": {\n      "types": "./src/rubatoUsageLayout.ts",\n      "import": "./src/rubatoUsageLayout.ts"\n    },\n'
      + '    "./rubatoUsagePace": {\n      "types": "./src/rubatoUsagePace.ts",\n      "import": "./src/rubatoUsagePace.ts"\n    },\n'],
  ],
};
