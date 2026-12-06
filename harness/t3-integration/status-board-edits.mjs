// The status board's data (현황판): every team and subagent in the app's projects, who leads
// whom, what each member last said and when it last moved. Two readers:
// - the Agents panel, for each row's liveness (agents-surface-edits.mjs): one whose process died
//   or was evicted shows as lost, whatever its record says;
// - the sidebar's Working section: a thread stays there while an agent it started is at work,
//   and each such agent is a line under its card (state/rubatoWorkingAgents.ts,
//   sidebar/RubatoThreadAgents.tsx). Settings > General > Sidebar turns that off (client setting
//   rubatoWorkingAgents, on by default). Folded, those agents are one row of logos.
// - the end of the Working section: the leads companions started, which the thread list leaves
//   out, under their companion while they run (state/rubatoCompanionLeads.ts,
//   sidebar/RubatoCompanionWork.tsx).
//
// - server: src/status-board/{scan,service}.mjs behind /rubato/status-board (RubatoServiceRoute.ts);
//   the clock is session_read's (pi-server session-inspect.mjs lastActivity). /rubato/board-threads
//   (RubatoStatusBoardThreads.ts) tells which app thread shows an agent's host Pi session.
// - web: state/rubatoStatusBoard.ts polls it, one poller for every reader;
//   components/rubatoLiveness.ts is the rule and RubatoBoardClock.tsx the ticking "12s ago".
export const statusBoardOverlays = [
  'apps/server/src/RubatoStatusBoardThreads.ts',
  'apps/web/src/state/rubatoWorkingAgents.ts',
  'apps/web/src/state/rubatoWorkingAgents.test.ts',
  'apps/web/src/components/sidebar/RubatoThreadAgents.tsx',
  'apps/web/src/components/sidebar/RubatoThreadAgents.browser.test.tsx',
  'apps/web/src/components/sidebar/RubatoCompanionWork.tsx',
  'apps/web/src/components/sidebar/rubatoSidebarFold.ts',
  'apps/web/src/state/rubatoCompanionLeads.ts',
  // The phone reads the same agents (mobile/working-agents-edits.mjs).
  'packages/shared/src/rubatoWorkingAgents.ts',
  'apps/web/src/state/rubatoStatusBoard.ts',
  'apps/web/src/components/rubatoLiveness.ts',
  'apps/web/src/components/rubatoLiveness.test.ts',
  'apps/web/src/components/rubatoBoardFolders.ts',
  'apps/web/src/components/RubatoBoardClock.tsx',
  'apps/web/src/components/RubatoAgentsPanel.liveness.test.tsx',
];

export const statusBoardEdits = {
  'packages/shared/package.json': [
    ['    "./textDirection": {\n',
      '    "./rubatoWorkingAgents": {\n      "types": "./src/rubatoWorkingAgents.ts",\n      "import": "./src/rubatoWorkingAgents.ts"\n    },\n'],
  ],
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoStatusBoardRouteLayer } from "./RubatoServiceRoute.ts";\nimport { rubatoStatusBoardThreadsRouteLayer } from "./RubatoStatusBoardThreads.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoStatusBoardRouteLayer,\n    rubatoStatusBoardThreadsRouteLayer,\n'],
  ],
  'packages/contracts/src/settings.ts': [
    ['  sidebarWorkingShelfEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),\n',
      '  // Rubato: the agents each Working thread runs, under its card (status-board-edits.mjs).\n'
        + '  rubatoWorkingAgents: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),\n'],
    ['  sidebarWorkingShelfEnabled: Schema.optionalKey(Schema.Boolean),\n',
      '  rubatoWorkingAgents: Schema.optionalKey(Schema.Boolean),\n'],
  ],
  'apps/web/src/components/settings/settingsSearch.ts': [
    ['  {\n    id: "working-shelf",\n', [
      '  {',
      '    // Rubato: the agents under Working threads (status-board-edits.mjs).',
      '    id: "rubato-working-agents",',
      '    title: "Agents in Working",',
      '    to: "/settings/general",',
      '    searchTerms: ["working section agents team subagents running sidebar 작업 중 에이전트 팀 서브에이전트"],',
      '  },',
      '',
    ].join('\n')],
  ],
  'apps/web/src/components/Sidebar.logic.ts': [
    ['  | "rubato-settled-more";\n', [
      '  | "rubato-settled-more"',
      '  // Rubato: the companions\' leads at work, after Working\'s rows (status-board-edits.mjs).',
      '  | "rubato-companion-work";',
      '',
    ].join('\n'), 'replace'],
  ],
  'apps/web/src/components/Sidebar.tsx': [
    ['import { RubatoRecentBox } from "./sidebar/RubatoRecentBox";\n',
      'import { useWorkingAgentThreadKeys } from "../state/rubatoWorkingAgents";\n'
        + 'import { useCompanionLeadGroups } from "../state/rubatoCompanionLeads";\n'
        + 'import { RubatoCompanionWork } from "./sidebar/RubatoCompanionWork";\n'],
    ['  const rubatoBlocks = useRubatoSidebarBlocks(threadListRef);\n', [
      '  const rubatoBlocks = useRubatoSidebarBlocks(threadListRef);',
      '  // Rubato: the companions\' leads at work, at the end of Working (status-board-edits.mjs).',
      '  const rubatoCompanionLeads = useCompanionLeadGroups();',
      '  const rubatoCompanionLeadCount = rubatoCompanionLeads.reduce((sum, group) => sum + group.leads.length, 0);',
      '',
    ].join('\n'), 'replace'],
    ['      working: workingThreads.length > 0 ? rowsOf(visibleWorkingThreads, "working") : null,\n', [
      '      working: workingThreads.length > 0 ? rowsOf(visibleWorkingThreads, "working") : null,',
      '      companions:',
      '        !workingShelfEnabled || rubatoCompanionLeadCount === 0 ? null : workingShelfExpanded ? "shown" : "folded",',
      '',
    ].join('\n'), 'replace'],
    ['`Working`}\n                              count={workingThreads.length}\n',
      '`Working`}\n                              count={workingThreads.length + rubatoCompanionLeadCount}\n',
      'replace'],
    ['                        case "rubato-settled-more":\n', [
      '                        case "rubato-companion-work":',
      '                          items.push(',
      '                            <SortableSidebarMarker',
      '                              key="rubato-companion-work"',
      '                              marker="rubato-companion-work"',
      '                              data-testid="sidebar-rubato-companion-work"',
      '                            >',
      '                              <RubatoCompanionWork',
      '                                groups={rubatoCompanionLeads}',
      '                                activeThreadKey={routeThreadKey}',
      '                                {...(isMobile ? { onNavigate: () => setOpenMobile(false) } : {})}',
      '                              />',
      '                            </SortableSidebarMarker>,',
      '                          );',
      '                          break;',
      '',
    ].join('\n')],
    ['  // Snooze wakes, the queued-turn grace and the Working shelf\'s exit grace depend\n',
      '  /** Rubato: threads with an agent at work, which stay in Working (status-board-edits.mjs). */\n'
        + '  readonly rubatoAgentThreads: ReadonlySet<string>;\n'],
    ['  const partition = partitionSidebarThreads({\n',
      '  const rubatoAgentThreads = useWorkingAgentThreadKeys();\n'],
    ['    clockKey: `${nowMinute}:', '    rubatoAgentThreads,\n'],
    ['    (manuallyMoved ? isThreadWorking(thread) : inboxObservation.isWorking(thread))\n', [
      '    ((manuallyMoved ? isThreadWorking(thread) : inboxObservation.isWorking(thread)) ||',
      '      // Rubato: a thread stays in Working while an agent it started is at work (status-board-edits.mjs).',
      '      input.rubatoAgentThreads.has(threadShellKey(thread)))',
      '',
    ].join('\n'), 'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarThreadRow.tsx': [
    ['import { RubatoCacheHoverRow } from "./RubatoCacheCapsule";\n',
      'import { RubatoThreadAgents } from "./RubatoThreadAgents";\n'],
    ['      </ThreadHoverCardTrigger>\n    </li>\n  );\n});\n\n// Attached only to the highlighted', [
      '        {/* Rubato: the agents this thread runs, under its card in Working (status-board-edits.mjs). */}',
      '        {props.navigationParent === "shelf:working" ? (',
      '          <RubatoThreadAgents environmentId={thread.environmentId} threadId={thread.id} />',
      '        ) : null}',
      '',
    ].join('\n')],
  ],
};
