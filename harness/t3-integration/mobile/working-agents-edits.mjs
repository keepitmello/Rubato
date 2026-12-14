// What runs under the phone's thread list, as on the desktop's sidebar (status-board-edits.mjs):
// a thread's agents at work folded to their logos on its row's bottom line, and the leads companions started,
// which the list leaves out, at the end of Working under their companion as cards, two lines or one
// (Settings > Threads > List display; rubato-shell/workingAgents.tsx, workingAgentsModel.ts). The
// folds and that choice are kept in the phone's preferences. The agents come from the Mac's /rubato/status-board and /rubato/board-threads.
export const mobileWorkingAgentsOverlays = [
  'apps/mobile/src/features/rubato-shell/workingAgents.tsx',
  'apps/mobile/src/features/rubato-shell/workingAgentsModel.ts',
  'apps/mobile/src/features/rubato-shell/workingAgentsModel.test.ts',
];

export const mobileWorkingAgentsEdits = {
  'apps/mobile/src/persistence/mobile-preferences.ts': [
    ['  readonly threadListWorkingShelfExpanded?: boolean;\n',
      '  /** Rubato: what the person unfolded or folded in Working (rubato-shell/workingAgents.tsx). */\n  readonly rubatoSidebarFolds?: readonly string[];\n'
        + '  /** Rubato: how the companions\' leads look in Working: a card, two lines or one. */\n  readonly rubatoCompanionDensity?: "card" | "mid" | "slim";\n'],
    ['    threadListWorkingShelfExpanded?: boolean;\n',
      '    rubatoSidebarFolds?: readonly string[];\n    rubatoCompanionDensity?: "card" | "mid" | "slim";\n'],
    ['  if (typeof parsed.threadListWorkingShelfExpanded === "boolean") {\n',
      '  if (Array.isArray(parsed.rubatoSidebarFolds)) {\n    preferences.rubatoSidebarFolds = parsed.rubatoSidebarFolds.filter((key): key is string => typeof key === "string");\n  }\n'
        + '  if (parsed.rubatoCompanionDensity === "card" || parsed.rubatoCompanionDensity === "mid" || parsed.rubatoCompanionDensity === "slim") {\n'
        + '    preferences.rubatoCompanionDensity = parsed.rubatoCompanionDensity;\n  }\n'],
  ],
  // A row's agents at work sit at the start of the line with the provider's logo, so the row keeps
  // its height; in a layout without that logo, under the title.
  'apps/mobile/src/features/threads/thread-list-items.tsx': [
    ['  readonly snoozePresetMinute: string | undefined;\n  readonly resolvedSnoozePresets: ReadonlyArray<SnoozePreset> | undefined;\n  readonly project: EnvironmentProject | null;\n',
      '  /** Rubato: the agents this thread runs, folded to one line (rubato-shell/workingAgents.tsx). */\n'
        + '  readonly rubatoAgentsSummary?: ReactNode;\n'],
    ['    <ThreadRowLines\n      content={rowItemContent}\n      layout={props.outline?.differences.layout ?? rowLayout}\n',
      '    <ThreadRowLines\n      content={rowItemContent}\n      layout={props.outline?.differences.layout ?? rowLayout}\n      rubatoAgentsSummary={props.rubatoAgentsSummary}\n', 'replace'],
    ['  readonly belowTitle?: ReactNode;\n}) {\n',
      '  readonly belowTitle?: ReactNode;\n  /** Rubato: the agents at work, at the start of the provider logo\'s line. */\n  readonly rubatoAgentsSummary?: ReactNode;\n}) {\n', 'replace'],
    ['  const slotTime = layout.top.at(-1)?.id === "time" ? layout.top.at(-1) : undefined;\n',
      '  const rubatoSummaryLine = props.rubatoAgentsSummary\n'
        + '    ? ((["bottom", "middle", "top"] as const).find((line) => lines[line]?.some((token) => token.id === "agents")) ?? null)\n'
        + '    : null;\n'
        + '  const rubatoBelowTitle = props.rubatoAgentsSummary && rubatoSummaryLine === null\n'
        + '    ? props.rubatoAgentsSummary\n'
        + '    : props.belowTitle;\n'],
    ['              {line === errorLine && props.error ? (\n',
      '              {line === rubatoSummaryLine ? (\n'
        + '                <View className="min-w-0 shrink flex-row items-center">{props.rubatoAgentsSummary}</View>\n'
        + '              ) : null}\n'],
    ['            {isTitleLine && props.belowTitle ? (\n              <View className="mt-1" style={{ paddingLeft: titleTextInset }}>\n                {props.belowTitle}\n',
      '            {isTitleLine && rubatoBelowTitle ? (\n              <View className="mt-1" style={{ paddingLeft: titleTextInset }}>\n                {rubatoBelowTitle}\n', 'replace'],
  ],
  'apps/mobile/src/features/home/HomeRouteScreen.tsx': [
    ['        onSelectThread={handleSelectThread}\n',
      '        rubatoCompanionWork={visibility.hiddenCompanionWork(threads)}\n'],
  ],
  'apps/mobile/src/features/home/HomeScreen.tsx': [
    ['import { deriveHomeEmptyState } from "./home-empty-state";\n',
      'import {\n  PhoneCompanionWork,\n  ThreadRowWithAgents,\n  usePhoneCompanionLeads,\n  useWorkingAgentsPoll,\n} from "../rubato-shell/workingAgents";\nimport { withCompanionWork } from "../rubato-shell/workingAgentsModel";\n'],
    ['  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;\n',
      '  /** Rubato: the companion work the list leaves out (rubato-shell/workingAgents.tsx). */\n'
        + '  readonly rubatoCompanionWork: ReadonlyArray<\n'
        + '    import("@t3tools/shared/rubatoCompanionWorkThreads").HiddenCompanionWork<EnvironmentThreadShell>\n'
        + '  >;\n'],
    ['  // Called as `props.onSelectThread(...)`, the compiler would cache this handler on the whole\n', [
      '  // Rubato: agents under their threads, and the companions\' leads at the end of Working',
      '  // (rubato-shell/workingAgents.tsx).',
      '  useWorkingAgentsPoll(props.projects, props.visible);',
      '  const rubatoCompanionLeads = usePhoneCompanionLeads(props.rubatoCompanionWork, props.visible);',
      '  const rubatoListItems = withCompanionWork(',
      '    threadListItems,',
      '    rubatoCompanionLeads.groups.reduce((sum, group) => sum + group.leads.length, 0),',
      '    { enabled: workingShelfEnabled, expanded: workingShelfExpanded },',
      '  ) as readonly ThreadListRowItem[];',
      '',
    ].join('\n')],
    ['  const homeListItems = insertThreadListShelfSpacer(threadListItems);\n',
      '  const homeListItems = insertThreadListShelfSpacer(rubatoListItems);\n', 'replace'],
    ['  const renderItem = ({ item }: { readonly item: HomeListItem }) => {\n', [
      '  const renderItem = ({ item }: { readonly item: HomeListItem }) => {',
      '    if ((item as { readonly type: string }).type === "rubato-companion-work") {',
      '      return (',
      '        <PhoneCompanionWork',
      '          leads={rubatoCompanionLeads}',
      '          pane={sidebarSurface ? "sidebar" : "screen"}',
      '          projectFor={(thread) => projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null}',
      '          onSelectThread={selectThread}',
      '        />',
      '      );',
      '    }',
      '',
    ].join('\n'), 'replace'],
    ['    return (\n      <ThreadListRow\n        threadSwipes={threadSwipes}\n        rowLayout={rowLayout}\n', [
      '    return (',
      '      <ThreadRowWithAgents',
      '        environmentId={thread.environmentId}',
      '        threadId={thread.id}',
      '        pane={sidebarSurface ? "sidebar" : "screen"}',
      '        showTrailingDivider={item.showTrailingDivider}',
      '        renderRow={(rubatoTrailingDivider, rubatoAgentsSummary) => (',
      '      <ThreadListRow',
      '        threadSwipes={threadSwipes}',
      '        rowLayout={rowLayout}',
      '',
    ].join('\n'), 'replace'],
    ['        timeLabel={item.timeLabel}\n        showTrailingDivider={item.showTrailingDivider}\n',
      '        timeLabel={item.timeLabel}\n        showTrailingDivider={rubatoTrailingDivider}\n        rubatoAgentsSummary={rubatoAgentsSummary}\n', 'replace'],
    ['        activationKey={item.key}\n      />\n    );\n  };\n  const keyExtractor',
      '        activationKey={item.key}\n      />\n        )}\n      />\n    );\n  };\n  const keyExtractor', 'replace'],
    // The companion shelf can be the only content after companion work is filtered out of the thread list.
    ['  const hasAnyThreads =\n',
      '  const hasAnyThreads =\n    rubatoListItems !== threadListItems ||\n', 'replace'],
    ['  const listMounted = hasAnyThreads && (Platform.OS !== "android" || threadListItems.length > 0);\n',
      '  const listMounted = hasAnyThreads && (Platform.OS !== "android" || rubatoListItems.length > 0);\n', 'replace'],
    ['  const hasRowsToLayOut = props.visible && hasAnyThreads && threadListItems.length > 0;\n',
      '  const hasRowsToLayOut = props.visible && hasAnyThreads && rubatoListItems.length > 0;\n', 'replace'],
  ],
};
