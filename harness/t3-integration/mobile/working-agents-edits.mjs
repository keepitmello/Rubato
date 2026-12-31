// What runs under the phone's thread list, as on the desktop's sidebar (status-board-edits.mjs):
// a thread's agents folded to their logos and count on the provider logo's line (or beside the title
// when no separate metadata line carries the provider logo), and the leads companions started,
// which the list leaves out, under their companion as cards, two lines or one
// (Settings > Threads > List display; rubato-shell/workingAgents.tsx, workingAgentsModel.ts). The
// folds and that choice are kept in the phone's preferences. The agents come from the Mac's /rubato/status-board and /rubato/board-threads.
export const mobileWorkingAgentsOverlays = [
  'apps/mobile/src/features/rubato-shell/workingAgents.tsx',
  'apps/mobile/src/features/rubato-shell/workingAgents.test.tsx',
  'apps/mobile/src/features/rubato-shell/workingAgentsModel.ts',
  'apps/mobile/src/features/rubato-shell/workingAgentsModel.test.ts',
  'apps/mobile/src/features/rubato-shell/unifiedThreads.test.ts',
];

const workListImports = `import { PhoneCompanionWork, ThreadRowWithAgents, usePhoneWorkList } from "../rubato-shell/workingAgents";
`;
const workFilter = ['    layout: threadListLayout,\n', '    workingOnly, toggleWorkingFilter,\n'];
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
  // Keep the shared desktop group differences untouched. Phone children always identify the
  // project and model, including the common case where every member uses the same ones.
  'apps/mobile/src/features/threads/thread-list-items.tsx': [
    ['  resolveSidebarRowLines,\n', '  resolveSidebarRowLayout,\n'],
    ['const GROUP_RAIL_ELBOW_WIDTH = 8;\n',
      `const PHONE_GROUP_ROW = resolveSidebarRowLayout({
  top: ["projectIcon", "title:truncate", "pullRequest", "agents", "time"],
  hidden: ["environment", "projectName", "branch", "terminals", "subagents", "issues"],
  keep: [],
});

`],
    // As in SidebarThreadRow: a full stem until the last member, with one opacity group
    // for both strokes. Mobile rows touch, so no -1px gap compensation is needed.
    ['      className={props.sidebarPane ? undefined : THREAD_LIST_GROUP_INSETS.railClassName}\n',
      '      needsOffscreenAlphaCompositing\n'],
    ['            top: "50%",\n            marginTop: -GROUP_RAIL_RADIUS,\n            bottom: 0,\n',
      '            top: 0,\n            bottom: 0,\n', 'replace'],
    ['          grouped && "min-h-[44px] justify-center android:min-h-[48px]",\n',
      '          grouped ? "min-h-[54px] justify-center" : "min-h-[68px] justify-center",\n', 'replace'],
    ['  const { providerStack, providerIconUrl } = useMemo(() => {\n',
      '  const providerIconUrl = useMemo(() => {\n', 'replace'],
    [`    return {
      providerStack: resolveThreadListProviderStack(thread, props.providers),
      providerIconUrl: provider?.iconUrl,
    };
`, '    return provider?.iconUrl;\n', 'replace'],
    ['          nameLabel: providerNameLabel,\n          earlier: providerStack.slice(0, -1),\n',
      '          nameLabel: null,\n          earlier: [],\n', 'replace'],
    ['  readonly resolvedSnoozePresets: ReadonlyArray<SnoozePreset> | undefined;\n  readonly project: EnvironmentProject | null;\n',
      '  /** Rubato: the agents this thread runs, folded to one line (rubato-shell/workingAgents.tsx). */\n'
        + '  readonly rubatoAgentsSummary?: ReactNode;\n'],
    ['    <ThreadRowLines\n      content={rowItemContent}\n      layout={\n        props.outline ? threadGroupRowLayout(props.outline.differences, rowLayout) : rowLayout\n      }\n',
      '    <ThreadRowLines\n      content={rowItemContent}\n      layout={grouped ? PHONE_GROUP_ROW : rowLayout}\n      rubatoAgentsSummary={props.rubatoAgentsSummary}\n', 'replace'],
    ['  readonly belowTitle?: ReactNode;\n}) {\n',
      '  readonly belowTitle?: ReactNode;\n  readonly rubatoAgentsSummary?: ReactNode;\n}) {\n', 'replace'],
    ['  const slotTime = layout.top.at(-1)?.id === "time" ? layout.top.at(-1) : undefined;\n',
      '  const rubatoSummaryLine = props.rubatoAgentsSummary\n'
        + '    ? ((["bottom", "middle"] as const).find(\n'
        + '        (line) => line !== titleLine && lines[line]?.some((token) => token.id === "agents"),\n'
        + '      ) ?? null)\n'
        + '    : null;\n'],
    ['              {line === errorLine && props.error ? (\n',
      '              {line === rubatoSummaryLine ? (\n'
        + '                <View className={cn("min-w-0 flex-row items-center", tokens.some((token) => token.id === "spacer") ? "shrink" : "flex-1")}>\n'
        + '                  {props.rubatoAgentsSummary}\n'
        + '                </View>\n'
        + '              ) : null}\n'],
    ['              {line === "top" && showsTopTrailing ? (\n',
      `              {rubatoSummaryLine === null && isTitleLine && props.rubatoAgentsSummary ? (
                <View className="max-w-[45%] shrink justify-center" style={{ minHeight: metrics.titleLineHeight }}>
                  {props.rubatoAgentsSummary}
                </View>
              ) : null}
`],
  ],
  'apps/mobile/src/features/home/HomeRouteScreen.tsx': [
    ['        onSelectThread={handleSelectThread}\n',
      '        rubatoCompanionWork={visibility.hiddenCompanionWork(threads)}\n        rubatoHiddenProjectKeys={visibility.hidden}\n'],
  ],
  'apps/mobile/src/features/home/HomeScreen.tsx': [
    ['import { deriveHomeEmptyState } from "./home-empty-state";\n', workListImports],
    workFilter,
    ['  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;\n',
      '  /** Rubato: the companion work the list leaves out (rubato-shell/workingAgents.tsx). */\n'
        + '  readonly rubatoCompanionWork: ReadonlyArray<\n'
        + '    import("@t3tools/shared/rubatoCompanionWorkThreads").HiddenCompanionWork<EnvironmentThreadShell>\n'
        + '  >;\n  readonly rubatoHiddenProjectKeys: ReadonlySet<string>;\n'],
    ['  // Called as `props.onSelectThread(...)`, the compiler would cache this handler on the whole\n', [
      '  const { leads: rubatoCompanionLeads, items: rubatoListItems, workingFilter } = usePhoneWorkList({',
      '    items: threadListItems, projects: props.projects, work: props.rubatoCompanionWork, hiddenProjectKeys: props.rubatoHiddenProjectKeys, visible: props.visible,',
      '    environmentId: props.selectedEnvironmentId, projectRefs: scopedProjectGroup?.projectRefs ?? null,',
      '    searching: hasSearchQuery, liveCount: threadListLayout.liveCount ?? 0, workingOnly, toggleWorkingFilter,',
      '  });',
      '',
    ].join('\n')],
    ['  const homeListItems = insertThreadListShelfSpacer(threadListItems);\n',
      '  const homeListItems = insertThreadListShelfSpacer(rubatoListItems);\n', 'replace'],
    ['  const renderRow = (item: HomeListItem) => {\n', [
      '  const renderRow = (item: HomeListItem) => {',
      '    if (item.type === "rubato-companion-work") {',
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
      '        renderRow={(rubatoAgentsSummary) => (',
      '      <ThreadListRow',
      '        threadSwipes={threadSwipes}',
      '        rowLayout={rowLayout}',
      '',
    ].join('\n'), 'replace'],
    ['        timeLabel={item.timeLabel}\n        showTrailingDivider={item.showTrailingDivider}\n',
      '        timeLabel={item.timeLabel}\n        showTrailingDivider={false}\n        rubatoAgentsSummary={rubatoAgentsSummary}\n', 'replace'],
    ['        activationKey={item.key}\n      />\n    );\n  };\n  const keyExtractor',
      '        activationKey={item.key}\n      />\n        )}\n      />\n    );\n  };\n  const keyExtractor', 'replace'],
    // The companion shelf can be the only content after companion work is filtered out of the thread list.
    ['  const hasAnyThreads =\n',
      '  const hasAnyThreads =\n    workingOnly || rubatoListItems !== threadListItems ||\n', 'replace'],
    ['    hasShelves: homeListItems !== threadListItems,\n',
      '    hasShelves: homeListItems !== rubatoListItems,\n', 'replace'],
    ['  const listMounted = hasAnyThreads && (Platform.OS !== "android" || threadListItems.length > 0);\n',
      '  const listMounted = hasAnyThreads && (Platform.OS !== "android" || rubatoListItems.length > 0);\n', 'replace'],
    ['  const hasRowsToLayOut = props.visible && hasAnyThreads && threadListItems.length > 0;\n',
      '  const hasRowsToLayOut = props.visible && hasAnyThreads && rubatoListItems.length > 0;\n', 'replace'],
  ],
  'apps/mobile/src/features/threads/ThreadNavigationSidebar.tsx': [
    ['type SidebarListItem =\n', workListImports + '\n'],
    workFilter,
    ['  const listItems: readonly SidebarListItem[] = insertThreadListShelfSpacer(baseListItems);\n',
      `  const { leads, items: withLeads, workingFilter } = usePhoneWorkList({
    items: baseListItems, projects, work: visibility.hiddenCompanionWork(threads), hiddenProjectKeys: visibility.hidden, visible: listActive,
    environmentId: options.selectedEnvironmentId, projectRefs: selectedProjectScope?.projectRefs ?? null,
    searching, liveCount: threadListLayout.liveCount ?? 0, workingOnly, toggleWorkingFilter,
  });
  const listItems: readonly SidebarListItem[] = insertThreadListShelfSpacer(withLeads);
`, 'replace'],
    ['    hasShelves: listItems !== baseListItems,\n',
      '    hasShelves: listItems !== withLeads,\n', 'replace'],
    ['      case "list-shelf-spacer":\n',
      `      case "rubato-companion-work":
        return <PhoneCompanionWork leads={leads} pane="sidebar"
          projectFor={(thread) => projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null}
          onSelectThread={handleSelectThread} />;
`],
    ['          <ThreadListRow\n            threadSwipes={threadSwipes}\n',
      `          <ThreadRowWithAgents environmentId={thread.environmentId} threadId={thread.id} pane="sidebar"
            renderRow={(summary) => (
          <ThreadListRow
            rubatoAgentsSummary={summary}
            threadSwipes={threadSwipes}
`, 'replace'],
    ['          />\n        );\n      }\n      case "list-group":\n',
      '          />\n            )} />\n        );\n      }\n      case "list-group":\n', 'replace'],
  ],
};
