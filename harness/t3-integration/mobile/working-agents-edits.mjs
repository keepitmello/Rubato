// What runs under the phone's thread list, as on the desktop's sidebar (status-board-edits.mjs):
// a thread's agents at work folded to their logos inside its row, and the leads companions started,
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
  'apps/mobile/src/features/home/HomeRouteScreen.tsx': [
    ['          onSelectThread={handleSelectThread}\n',
      '          rubatoCompanionWork={visibility.hiddenCompanionWork(threads)}\n'],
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
      '    threadListV2Items,',
      '    rubatoCompanionLeads.groups.reduce((sum, group) => sum + group.leads.length, 0),',
      '    { enabled: workingShelfEnabled, expanded: workingShelfExpanded },',
      '  ) as readonly ThreadListV2ListItem[];',
      '',
    ].join('\n')],
    ['  const renderV2Item = ({ item }: { readonly item: ThreadListV2ListItem }) => {\n', [
      '  const renderV2Item = ({ item }: { readonly item: ThreadListV2ListItem }) => {',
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
    ['    return (\n      <ThreadListV2Row\n        rowLayout={rowLayout}\n', [
      '    return (',
      '      <ThreadRowWithAgents',
      '        environmentId={thread.environmentId}',
      '        threadId={thread.id}',
      '        pane={sidebarSurface ? "sidebar" : "screen"}',
      '        showTrailingDivider={item.showTrailingDivider}',
      '        renderRow={(rubatoTrailingDivider) => (',
      '      <ThreadListV2Row',
      '        rowLayout={rowLayout}',
      '',
    ].join('\n'), 'replace'],
    ['        timeLabel={item.timeLabel}\n        showTrailingDivider={item.showTrailingDivider}\n',
      '        timeLabel={item.timeLabel}\n        showTrailingDivider={rubatoTrailingDivider}\n', 'replace'],
    ['        activationKey={item.key}\n      />\n    );\n  };\n  const v2KeyExtractor',
      '        activationKey={item.key}\n      />\n        )}\n      />\n    );\n  };\n  const v2KeyExtractor', 'replace'],
    ['                data={threadListV2Items}\n', '                data={rubatoListItems}\n', 'replace'],
  ],
};
