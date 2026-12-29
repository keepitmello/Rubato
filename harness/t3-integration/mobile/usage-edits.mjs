// The phone's Usage page tells, like the desktop's (usage-limits-edits.mjs), how far each
// account's spend is off an even pace and when it runs out at the speed so far, and colours
// T3's even-pace tick red in deficit and green in reserve. The reading and its wording are
// shared with the desktop: packages/shared/src/rubatoUsagePace.ts (overlay).
//
//   legend rows      the forecast line under each account's name
//   wide bars        aligned forecasts for inline labels; numbered segments keep their legend
//   account screen   the same line under "Even pace"
//   usage kinds      Gemini and DeepSeek in the history's provider list
//   limits layout    each provider's heading folds it, moves it up or down, and opens its windows to
//                    switch each on or off and order them, kept in the phone's preferences
//                    (rubato-shell/usageLayout.ts, with its meaning shared with the desktop)

export const mobileUsageOverlays = [
  'apps/mobile/src/features/rubato-shell/usageLayout.ts',
  'apps/mobile/src/features/rubato-shell/usageFilter.ts',
  'apps/mobile/src/features/rubato-shell/usageFilter.test.ts',
];

const FILE = 'apps/mobile/src/features/usage/UsageLimitsPooled.tsx';

const FORECAST = [
  '// Rubato: the tick\'s colour and the line under a bar, from rubatoUsagePace.ts.',
  'const PACE_TICK: Record<PaceStage, string> = {',
  '  deficit: "absolute top-0.5 bottom-0.5 w-0.5 rounded-full bg-danger-foreground",',
  '  reserve: "absolute top-0.5 bottom-0.5 w-0.5 rounded-full bg-adaptive-emerald-600-400",',
  '  on: "absolute top-0.5 bottom-0.5 w-0.5 rounded-full bg-foreground",',
  '};',
  '',
  'const PACE_BADGE: Record<"ahead" | "on" | "under", { readonly pill: string; readonly text: string }> = {',
  '  ahead: { pill: "rounded-full bg-danger px-2 py-0.5", text: "text-xs font-t3-medium text-danger-foreground" },',
  '  on: { pill: "rounded-full bg-adaptive-emerald-500-a12-a16 px-2 py-0.5", text: "text-xs font-t3-medium text-adaptive-emerald-700-300" },',
  '  under: { pill: "rounded-full bg-adaptive-emerald-500-a12-a16 px-2 py-0.5", text: "text-xs font-t3-medium text-adaptive-emerald-700-300" },',
  '};',
  '',
  'function PaceForecastText({',
  '  window,',
  '  now,',
  '  className = "text-xs tabular-nums text-foreground-muted",',
  '}: {',
  '  readonly window: LimitPoolWindow["members"][number]["window"] | null;',
  '  readonly now: number;',
  '  readonly className?: string;',
  '}) {',
  '  const locale = useLocale();',
  '  const m = useMessages();',
  '  const forecast = window ? paceForecast(window, now) : null;',
  '  if (!forecast) return null;',
  '  return (',
  '    <Text numberOfLines={1} className={className}>',
  '      {paceForecastText(forecast, locale, (ms) => formatDuration(ms, m))}',
  '    </Text>',
  '  );',
  '}',
  '',
  '',
].join('\n');

export const mobileUsageEdits = {
  // Gemini and DeepSeek usage kinds (usage-limits-edits.mjs adds them to the contract).
  'apps/mobile/src/features/usage/usageProviders.ts': [
    ['  "pi",\n  "githubCopilot",\n  "muse",\n];', '  "pi",\n  "githubCopilot",\n  "muse",\n  "gemini",\n  "deepseek",\n];', 'replace'],
    ['  pi: "Pi",\n  githubCopilot: "GitHub Copilot",\n  muse: "Muse Code",\n};', '  pi: "Pi",\n  githubCopilot: "GitHub Copilot",\n  muse: "Muse Code",\n  gemini: "Gemini",\n  deepseek: "DeepSeek",\n};', 'replace'],
  ],
  'apps/mobile/src/features/usage/providerColors.ts': [
    ['    muse: "#0866ff",\n', '    muse: "#0866ff",\n    gemini: "#4796e3",\n    deepseek: "#4d6bfe",\n', 'replace'],
  ],
  // The phone's environment selection and limits arrangement.
  'apps/mobile/src/persistence/mobile-preferences.ts': [
    ['import * as Context from "effect/Context";\n',
      'import { parseUsageLayout } from "@t3tools/shared/rubatoUsageLayout";\n'],
    ["  readonly collapsedProjectGroups?: readonly string[];\n",
      "  readonly rubatoUsageEnvironmentIds?: readonly EnvironmentId[] | null;\n  /** Rubato: the Usage page's provider order, folds and windows (rubato-shell/usageLayout.ts). */\n  readonly rubatoUsageLayout?: import(\"@t3tools/shared/rubatoUsageLayout\").UsageLayout;\n"],
    ["    collapsedProjectGroups?: readonly string[];\n",
      "    rubatoUsageEnvironmentIds?: readonly EnvironmentId[] | null;\n    rubatoUsageLayout?: import(\"@t3tools/shared/rubatoUsageLayout\").UsageLayout;\n"],
    ['const isThreadListFilters = Schema.is(ThreadListFilters);',
      'const isUsageEnvironmentIds = Schema.is(Schema.NullOr(Schema.Array(EnvironmentId)));\n'],
    ["  if (Array.isArray(parsed.collapsedProjectGroups)) {",
      `  if (isUsageEnvironmentIds(parsed.rubatoUsageEnvironmentIds)) {
    preferences.rubatoUsageEnvironmentIds = parsed.rubatoUsageEnvironmentIds;
  }
  const rubatoUsageLayout = parseUsageLayout(parsed.rubatoUsageLayout);
  if (rubatoUsageLayout) preferences.rubatoUsageLayout = rubatoUsageLayout;
`],
  ],
  'apps/mobile/src/features/usage/UsageRouteScreen.tsx': [
    ['import { EnvironmentId } from "@t3tools/contracts/baseSchemas";',
      'import { useUsageEnvironmentFilter } from "../rubato-shell/usageFilter";', 'replace'],
    ['  return (\n    <UsageScreen\n',
      '  const filter = useUsageEnvironmentFilter();\n  if (!filter) return null;\n  return (\n    <UsageScreen\n      filter={filter}\n', 'replace'],
    ['  readonly tabParam: string | undefined;\n',
      '  readonly filter: NonNullable<ReturnType<typeof useUsageEnvironmentFilter>>;\n'],
    ['  const [selectedEnvironmentIds, setSelectedEnvironmentIds] =\n    useState<ReadonlySet<EnvironmentId> | null>(null);',
      '  const { selectedEnvironmentIds, setSelectedEnvironmentIds } = props.filter;', 'replace'],
  ],
  [FILE]: [
    ["import { SymbolView } from \"../../components/ui/AppSymbol\";\n",
      "import { Menu } from \"../../components/ui/Menu\";\nimport { ThemedSwitch } from \"../../components/ui/ThemedSwitch\";\nimport { showUsageNotice } from \"../rubato-shell/usageFilter\";\nimport { useRubatoUsageLayout } from \"../rubato-shell/usageLayout\";\nimport { MobileUsageWeightPicker, useRubatoUsageAccountPrefs } from \"../rubato-shell/usageWeights\";\n"],
    ["  collectLimitPools,\n  displayLimitWindows,\n  paceRemainingPercent,",
      "  collectLimitPools,\n  paceRemainingPercent,", 'replace'],
    ["  const pools = collectLimitPools(collectLimitAccounts(selected), now);",
      "  // Rubato: show the same windows as the desktop, with manual weights and custom names.\n  const layout = useRubatoUsageLayout();\n  const accountPrefs = useRubatoUsageAccountPrefs();\n  // The provider whose windows are being switched and ordered, if any.\n  const [editingDriver, setEditingDriver] = useState<string | null>(null);\n  const pools = layout.arrange(\n    accountPrefs\n      .applyPools(\n        collectLimitPools(accountPrefs.applyAccounts(collectLimitAccounts(selected)), now),\n        now,\n      )\n      .filter((pool) => layout.keepsPool(pool)),\n  );", 'replace'],
    ["  const notices = collectLimitNotices(selected, m);",
      "  const notices = collectLimitNotices(selected, m).filter(showUsageNotice);", 'replace'],
    [`  const segmentWidth = barWidth / Math.max(pool.columns.length, 1);
  const inlineLabels = wide && segmentWidth >= 96;
  const inlineReset = wide && segmentWidth >= 150;
  const inlineName = wide && segmentWidth >= 220;`,
      `  const accountPrefs = useRubatoUsageAccountPrefs();
  const { columns, gap } = mobilePoolLayout(accountPrefs.flexWeights(pool.columns), barWidth, wide);`, 'replace'],
    [`      className="flex-row gap-1"
      onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}`,
      `      className="flex-row" style={{ gap }}
      onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}`, 'replace'],
    ['      {pool.columns.map((member, index) => {',
      `      {pool.columns.map((member, index) => {
        const { flex, inlineLabels, inlineReset, inlineName } = columns[index]!;`, 'replace'],
    ['      {pool.columns.map(({ account, window }, index) => {',
      `      {pool.columns.map(({ account, window }, index) => {
        if (columns[index]!.inlineLabels) return null;`, 'replace'],
    [
      "            <View\n              key={member.account.key}\n              className={wide ? \"h-9 min-w-0 flex-1\" : \"h-7 min-w-0 flex-1\"}\n            />",
      "            <View\n              key={member.account.key}\n              style={{ flex }}\n              className={wide ? \"h-9 min-w-0\" : \"h-7 min-w-0\"}\n            />",
      'replace',
    ],
    [
      "            className={wide ? \"h-9 min-w-0 flex-1 rounded-md\" : \"h-7 min-w-0 flex-1 rounded-md\"}",
      "            style={{ flex }}\n            className={wide ? \"h-9 min-w-0 rounded-md\" : \"h-7 min-w-0 rounded-md\"}",
      'replace',
    ],
    [
      "  const accounts = collectLimitAccounts(selected);\n  const account = accounts.find((candidate) => candidate.key === accountKey);\n  const pool = collectLimitPools(accounts, now)",
      "  const accountPrefs = useRubatoUsageAccountPrefs();\n  const accounts = accountPrefs.applyAccounts(collectLimitAccounts(selected));\n  const account = accounts.find((candidate) => candidate.key === accountKey);\n  const pool = accountPrefs\n    .applyPools(collectLimitPools(accounts, now), now)",
      'replace',
    ],
    [
      "            <View className=\"gap-2 rounded-[24px] border-continuous bg-grouped-card p-4\">\n              <Text className=\"text-sm font-t3-medium text-foreground\">\n                {account.environments.length\n                  ? gt({ context: \"heading for environments signed in to the account\" })`Signed in`",
      "            <MobileUsageWeightPicker\n              account={account}\n              weight={accountPrefs.weightOf(account)}\n              environmentId={accountPrefs.targetEnvOf(account)}\n              onChange={accountPrefs.setWeight}\n            />\n            <View className=\"gap-2 rounded-[24px] border-continuous bg-grouped-card p-4\">\n              <Text className=\"text-sm font-t3-medium text-foreground\">\n                {account.environments.length\n                  ? gt({ context: \"heading for environments signed in to the account\" })`Signed in`",
      'replace',
    ],
    ["      {pools.map((pool) => {\n        const windows = displayLimitWindows(pool);",
      "      {pools.map((pool, index) => {\n        const windows = layout.windowsOf(pool);\n        const collapsed = layout.isCollapsed(pool.driver);\n        const editing = editingDriver === pool.driver && !collapsed;\n        const label = providerClients.get(pool.driver)?.label ?? pool.driver;", 'replace'],
    ["            {inlineHeading ? null : heading}\n            {rows.map(({ window, details }) => (",
      "            <View className=\"flex-row items-center gap-1\">\n              <Pressable\n                accessibilityRole=\"button\"\n                accessibilityState={{ expanded: !collapsed }}\n                onPress={() => layout.toggle(pool.driver)}\n                className=\"min-h-11 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-60\"\n              >\n                <SymbolView\n                  name={collapsed ? \"chevron.right\" : \"chevron.down\"}\n                  size={12}\n                  tintColorClassName=\"accent-foreground-muted\"\n                />\n                {heading}\n                {collapsed ? (\n                  <Text numberOfLines={1} className=\"shrink-0 text-sm font-t3-medium tabular-nums text-foreground\">\n                    {windows.map((window) => `${usageLimitDisplayPercent(window.remainingPercent, showUsed)}%`).join(\" · \")} {showUsed ? \"used\" : \"left\"}\n                  </Text>\n                ) : null}\n              </Pressable>\n              {editing ? (\n                <Pressable\n                  accessibilityRole=\"button\"\n                  accessibilityLabel={`Done editing ${label} limits`}\n                  onPress={() => setEditingDriver(null)}\n                  className=\"size-11 items-center justify-center active:opacity-60\"\n                >\n                  <SymbolView name=\"checkmark\" size={14} tintColorClassName=\"accent-focus\" />\n                </Pressable>\n              ) : (\n                <Menu\n                  accessible\n                  accessibilityRole=\"button\"\n                  accessibilityLabel={`${label} options`}\n                  actions={[\n                    { id: \"edit\", title: gt`Choose limits`, image: \"slider.horizontal.3\" },\n                    ...(index > 0 ? [{ id: \"up\", title: gt`Move up`, image: \"chevron.up\" }] : []),\n                    ...(index < pools.length - 1 ? [{ id: \"down\", title: gt`Move down`, image: \"chevron.down\" }] : []),\n                  ]}\n                  onPressAction={({ nativeEvent }) => {\n                    if (nativeEvent.event === \"edit\") {\n                      if (collapsed) layout.toggle(pool.driver);\n                      setEditingDriver(pool.driver);\n                    } else if (nativeEvent.event === \"up\") {\n                      layout.move(pools.map((entry) => entry.driver), pool.driver, -1);\n                    } else if (nativeEvent.event === \"down\") {\n                      layout.move(pools.map((entry) => entry.driver), pool.driver, 1);\n                    }\n                  }}\n                >\n                  <View className=\"size-11 items-center justify-center\">\n                    <SymbolView name=\"ellipsis\" size={16} tintColorClassName=\"accent-foreground-muted\" />\n                  </View>\n                </Menu>\n              )}\n            </View>\n            {editing ? <WindowChoices pool={pool} layout={layout} /> : null}\n            {(collapsed || editing ? [] : rows).map(({ window, details }) => (", 'replace'],
    ["                heading={inlineHeading ? heading : null}\n",
      "                heading={null}\n", 'replace'],
    ['import { msg, T, useGT, useMessages, Var, plural, part } from "gt-react-native";',
      'import { msg, T, useGT, useLocale, useMessages, Var, plural, part } from "gt-react-native";\nimport { mobilePoolLayout } from "@t3tools/shared/rubatoAccountPrefs";\nimport { paceForecast, paceForecastText, type PaceStage } from "@t3tools/shared/rubatoUsagePace";',
      'replace'],
    ['  cursorUsageWindowDetails,\n} from "@t3tools/shared/usageLimitsCopy";',
      '  cursorUsageWindowDetails,\n  formatDuration,\n} from "@t3tools/shared/usageLimitsCopy";',
      'replace'],
    ['  readonly timeLeft: number | null;\n  readonly children: ReactNode;\n  readonly notched?: boolean;\n}) {',
      '  readonly timeLeft: number | null;\n  readonly children: ReactNode;\n  readonly notched?: boolean;\n  readonly stage?: PaceStage | undefined;\n}) {',
      'replace'],
    ['function PaceGap({\n  timeLeft,\n  children,\n  notched = false,\n}', 'function PaceGap({\n  timeLeft,\n  children,\n  notched = false,\n  stage,\n}', 'replace'],
    ['          className="absolute top-0.5 bottom-0.5 w-0.5 rounded-full bg-foreground"',
      '          className={PACE_TICK[stage ?? "on"]}', 'replace'],
    ["  const summary = (\n    <View className=\"gap-1.5\">\n      <View className=\"flex-row items-center gap-2\">\n        {heading ??\n          (label !== null ? (\n            <Text className=\"min-w-0 flex-1 text-base font-t3-medium text-foreground\">\n              {label ?? pool.label}\n            </Text>\n          ) : null)}\n        <Text className=\"text-base font-t3-medium tabular-nums text-foreground\">{quotaLabel}</Text>\n        {single ? (\n          <SymbolView\n            name=\"chevron.right\"\n            size={12}\n            tintColorClassName=\"accent-foreground-tertiary\"\n          />\n        ) : null}\n      </View>\n      {description ? <Text className=\"text-sm text-foreground-muted\">{description}</Text> : null}\n      {single ? (\n        <View className=\"h-2.5\">\n          <PaceGap\n            timeLeft={timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)}\n          >\n            <View className=\"absolute inset-0 overflow-hidden rounded-full bg-subtle\">\n              <AccountSegment\n                remaining={pool.remainingPercent}\n                color={normalizeProviderAccentColor(single.account.accentColor) ?? color}\n                refillPercent={single.window.resetsAt ? single.refillPercent : 0}\n                solid\n              />\n            </View>\n          </PaceGap>\n        </View>\n      ) : null}\n      {reset || pool.pace ? (\n        <View className=\"flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1\">\n          {reset ? (\n            <Text className=\"text-sm tabular-nums text-foreground-muted\">{reset}</Text>\n          ) : null}\n          {pool.pace ? (\n            <Text className=\"text-sm text-foreground-muted\">{m(PACE_LABEL[pool.pace])}</Text>\n          ) : null}\n        </View>\n      ) : null}\n    </View>\n  );",
      "  const summary = (\n    <View className=\"gap-2\">\n      <View className=\"gap-0.5\">\n        {heading ??\n          (label !== null ? (\n            <Text className=\"text-sm font-t3-medium text-foreground-muted\">\n              {label ?? pool.label}\n            </Text>\n          ) : null)}\n        <View className=\"flex-row items-center justify-between gap-2\">\n          <Text className=\"text-sm leading-(--text-3xl--line-height) text-foreground-muted\">\n            {showUsed ? (\n              <T>\n                <Text className=\"text-3xl font-t3-bold tabular-nums text-foreground\">\n                  <Var>{usageLimitDisplayPercent(pool.remainingPercent, true)}</Var>%\n                </Text>{\" \"}\n                used\n              </T>\n            ) : (\n              <T>\n                <Text className=\"text-3xl font-t3-bold tabular-nums text-foreground\">\n                  <Var>{pool.remainingPercent}</Var>%\n                </Text>{\" \"}\n                left\n              </T>\n            )}\n          </Text>\n          {pool.pace ? (\n            <View className={PACE_BADGE[pool.pace].pill}>\n              <Text className={PACE_BADGE[pool.pace].text}>{m(PACE_LABEL[pool.pace])}</Text>\n            </View>\n          ) : null}\n        </View>\n      </View>\n      {description ? <Text className=\"text-sm text-foreground-muted\">{description}</Text> : null}\n      {single ? (\n        <View className=\"h-2.5\">\n          <PaceGap\n            timeLeft={timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)}\n            stage={paceForecast(single.window, now)?.stage}\n          >\n            <View className=\"absolute inset-0 overflow-hidden rounded-full bg-subtle\">\n              <AccountSegment\n                remaining={pool.remainingPercent}\n                color={normalizeProviderAccentColor(single.account.accentColor) ?? color}\n                refillPercent={single.window.resetsAt ? single.refillPercent : 0}\n                solid\n              />\n            </View>\n          </PaceGap>\n        </View>\n      ) : null}\n      {reset || single ? (\n        <View className=\"flex-row items-center justify-between gap-2\">\n          {reset ? (\n            <Text className=\"min-w-0 flex-1 text-xs tabular-nums text-foreground-muted\">{reset}</Text>\n          ) : (\n            <View className=\"flex-1\" />\n          )}\n          {single ? (\n            <SymbolView\n              name=\"chevron.right\"\n              size={12}\n              tintColorClassName=\"accent-foreground-tertiary\"\n            />\n          ) : null}\n        </View>\n      ) : null}\n    </View>\n  );", 'replace'],
    ['            <PaceGap\n              timeLeft={timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)}\n              notched\n            >',
      '            <PaceGap\n              timeLeft={timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)}\n              notched\n              stage={paceForecast(window, now)?.stage}\n            >', 'replace'],
    ['            <Text\n              numberOfLines={1}\n              className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"\n            >\n              {accountName(account, m)}\n            </Text>',
      '            <View className="min-w-0 flex-1">\n              <Text numberOfLines={1} className="text-sm font-t3-medium text-foreground">\n                {accountName(account, m)}\n              </Text>\n              <PaceForecastText window={window} now={now} />\n            </View>',
      'replace'],
    ['{inlineLabels ? null : legend}',
      `{columns.some((column) => column.inlineLabels) ? (
            <View className="flex-row" style={{ gap }}>
              {pool.columns.map(({ account, window }, index) => (
                <View key={account.key} className="min-w-0" style={{ flex: columns[index]!.flex }}>
                  {columns[index]!.inlineLabels ? <PaceForecastText window={window} now={now} /> : null}
                </View>
              ))}
            </View>
          ) : null}
          {columns.some((column) => !column.inlineLabels) ? legend : null}`,
      'replace'],
    ['              {reset && reset.restoresPercent > 0 ? (',
      '              <PaceForecastText\n                window={window}\n                now={now}\n                className="text-sm text-foreground-muted"\n              />\n'],
    ['function AccountSegment({', FORECAST + "// Rubato: a provider's windows with a switch each, and up and down among the shown ones.\nfunction WindowChoices({\n  pool,\n  layout,\n}: {\n  readonly pool: Parameters<ReturnType<typeof useRubatoUsageLayout>[\"windowsOf\"]>[0];\n  readonly layout: ReturnType<typeof useRubatoUsageLayout>;\n}) {\n  const choices = layout.windowChoicesOf(pool);\n  const shown = choices.filter((choice) => choice.shown).map((choice) => choice.window.id);\n  return (\n    <View className=\"gap-1 rounded-xl border border-border-subtle px-3 py-1\">\n      <Text className=\"pt-2 text-xs text-foreground-muted\">Shown limits</Text>\n      {choices.map(({ window, shown: on }) => {\n        const position = shown.indexOf(window.id);\n        return (\n          <View key={window.id} className=\"min-h-11 flex-row items-center gap-1\">\n            <Text numberOfLines={2} className=\"min-w-0 flex-1 text-sm text-foreground\">\n              {window.label}\n            </Text>\n            {([[-1, \"chevron.up\", \"up\"], [1, \"chevron.down\", \"down\"]] as const).map(([delta, symbol, word]) => {\n              const disabled = !on || (delta === -1 ? position <= 0 : position >= shown.length - 1);\n              return (\n                <Pressable\n                  key={word}\n                  accessibilityRole=\"button\"\n                  accessibilityLabel={`Move ${window.label} ${word}`}\n                  disabled={disabled}\n                  onPress={() => layout.moveWindow(pool.driver, shown, window.id, delta)}\n                  className=\"size-11 items-center justify-center active:opacity-60\"\n                  style={{ opacity: disabled ? 0.3 : 1 }}\n                >\n                  <SymbolView name={symbol} size={14} tintColorClassName=\"accent-foreground-muted\" />\n                </Pressable>\n              );\n            })}\n            <ThemedSwitch\n              value={on}\n              onValueChange={(value) => layout.showWindow(pool.driver, window.id, value)}\n              accessibilityLabel={`Show ${window.label}`}\n            />\n          </View>\n        );\n      })}\n    </View>\n  );\n}\n\n"],
  ],
};
