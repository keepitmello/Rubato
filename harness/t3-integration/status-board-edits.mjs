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
  'apps/web/src/components/sidebar/rubatoWorkingDensity.ts',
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
        + '  rubatoWorkingAgents: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),\n'
        + '  // Rubato: how Working draws the person\'s threads and the companions\' leads: a card, two lines\n'
        + '  // or one (sidebar/rubatoWorkingDensity.ts).\n'
        + '  rubatoWorkingDensity: Schema.Literals(["card", "mid", "slim"]).pipe(\n'
        + '    Schema.withDecodingDefault(Effect.succeed("card" as const)),\n'
        + '  ),\n'
        + '  rubatoCompanionDensity: Schema.Literals(["card", "mid", "slim"]).pipe(\n'
        + '    Schema.withDecodingDefault(Effect.succeed("card" as const)),\n'
        + '  ),\n'],
    ['  sidebarWorkingShelfEnabled: Schema.optionalKey(Schema.Boolean),\n',
      '  rubatoWorkingAgents: Schema.optionalKey(Schema.Boolean),\n'
        + '  rubatoWorkingDensity: Schema.optionalKey(Schema.Literals(["card", "mid", "slim"])),\n'
        + '  rubatoCompanionDensity: Schema.optionalKey(Schema.Literals(["card", "mid", "slim"])),\n'],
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
      '  {',
      '    id: "rubato-working-density",',
      '    title: "Working threads",',
      '    to: "/settings/general",',
      '    searchTerms: ["working card compact slim two lines density sidebar 작업 중 카드 중간 슬림 표시"],',
      '  },',
      '  {',
      '    id: "rubato-companion-density",',
      '    title: "Companion leads",',
      '    to: "/settings/general",',
      '    searchTerms: ["companion leads card compact slim two lines density sidebar 컴패니언 리드 카드 중간 슬림 표시"],',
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
        + 'import { threadKeyOfLead, useCompanionLeadGroups } from "../state/rubatoCompanionLeads";\n'
        + 'import { RubatoCompanionWork } from "./sidebar/RubatoCompanionWork";\n'
        + 'import { RubatoExpandAllAgents } from "./sidebar/rubatoSidebarFold";\n'
        + 'import { useWorkingDensity, workingRowLayout } from "./sidebar/rubatoWorkingDensity";\n'],
    ['  const rubatoBlocks = useRubatoSidebarBlocks(threadListRef);\n', [
      '  const rubatoBlocks = useRubatoSidebarBlocks(threadListRef);',
      '  // Rubato: the companions\' leads at work, at the end of Working (status-board-edits.mjs).',
      '  const rubatoCompanionLeads = useCompanionLeadGroups();',
      '  const rubatoCompanionLeadCount = rubatoCompanionLeads.reduce((sum, group) => sum + group.leads.length, 0);',
      '  // Rubato: how Working draws its threads (Settings > Sidebar, sidebar/rubatoWorkingDensity.ts).',
      '  const rubatoWorkingDensity = useWorkingDensity();',
      '  // Rubato: what Working\'s "Expand all" unfolds: every thread\'s agents there, the leads\' too.',
      '  const rubatoAgentThreadKeys = useWorkingAgentThreadKeys();',
      '  const rubatoExpandKeys = [',
      '    ...workingThreads.map(threadShellKey).filter((key) => rubatoAgentThreadKeys.has(key)),',
      '    ...rubatoCompanionLeads.flatMap((group) =>',
      '      group.leads.filter((lead) => lead.agents.length > 0).map(threadKeyOfLead),',
      '    ),',
      '  ].map((key) => `agents:${key}`);',
      '',
    ].join('\n'), 'replace'],
    ['      working: workingThreads.length > 0 ? rowsOf(visibleWorkingThreads, "working") : null,\n', [
      '      working: workingThreads.length > 0 ? rowsOf(visibleWorkingThreads, "working") : null,',
      '      companions:',
      '        !workingShelfEnabled || rubatoCompanionLeadCount === 0 ? null : workingShelfExpanded ? "shown" : "folded",',
      '',
    ].join('\n'), 'replace'],
    ['`Working`}\n                              count={workingThreads.length}\n',
      '`Working`}\n                              count={workingThreads.length + rubatoCompanionLeadCount}\n'
        + '                              rubatoAction={<RubatoExpandAllAgents keys={rubatoExpandKeys} />}\n',
      'replace'],
    // Rubato: Working's threads as a card, two lines or one (Settings > Sidebar).
    ['                          variant={rowVariant}\n                          layout={rowLayout}\n', [
      '                          variant={section === "working" && rubatoWorkingDensity === "slim" ? "slim" : rowVariant}',
      '                          layout={section === "working" ? workingRowLayout(rowLayout, rubatoWorkingDensity) : rowLayout}',
      '',
    ].join('\n'), 'replace'],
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
      '                                projectFor={(thread) =>',
      '                                  projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null',
      '                                }',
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
  // Rubato: a control beside a shelf header's label (Working's "Expand all").
  'apps/web/src/components/sidebar/SidebarListMarkers.tsx': [
    ['  toggle: { expanded: boolean; onToggle: () => void };\n}) {\n  const shelf =\n',
      '  toggle: { expanded: boolean; onToggle: () => void };\n  rubatoAction?: ReactNode;\n}) {\n  const shelf =\n',
      'replace'],
    ['        {props.label}\n      </CollapsibleSectionHeader>\n    </SortableSidebarMarker>\n',
      '        {props.label}\n      </CollapsibleSectionHeader>\n'
        + '      {props.rubatoAction ? (\n'
        + '        <span className="absolute inset-y-0 right-6 z-10 flex items-center">{props.rubatoAction}</span>\n'
        + '      ) : null}\n'
        + '    </SortableSidebarMarker>\n',
      'replace'],
  ],
  'apps/web/src/components/sidebar/SidebarThreadRow.tsx': [
    ['import { RubatoCacheHoverRow } from "./RubatoCacheCapsule";\n', [
      'import {',
      '  RubatoThreadAgentLines,',
      '  RubatoThreadAgentsSummary,',
      '  useThreadAgentsOpen,',
      '  useThreadWorkingAgents,',
      '} from "./RubatoThreadAgents";',
      '',
    ].join('\n')],
    ['  const rowSurfaceClassName = cn(\n', [
      '  // Rubato: the agents a Working thread runs, inside its card (status-board-edits.mjs).',
      '  const rubatoAgents = useThreadWorkingAgents(',
      '    thread.environmentId,',
      '    thread.id,',
      '    props.navigationParent === "shelf:working",',
      '  );',
      '  const [rubatoAgentsOpen] = useThreadAgentsOpen(thread.environmentId, thread.id);',
      '  const rubatoAgentsUnfolded = rubatoAgents.length > 0 && rubatoAgentsOpen;',
      '',
    ].join('\n')],
    // The agents take T3's "Running subagents" item, which the Working layouts place
    // (sidebar/rubatoWorkingDensity.ts); elsewhere it stays T3's badge.
    ['        return subagentsBadge;\n', [
      '        return rubatoAgents.length > 0 ? (',
      '          <RubatoThreadAgentsSummary',
      '            environmentId={thread.environmentId}',
      '            threadId={thread.id}',
      '            agents={rubatoAgents}',
      '          />',
      '        ) : (',
      '          subagentsBadge',
      '        );',
      '',
    ].join('\n'), 'replace'],
    // Unfolded, the card grows by the agents' lines, inside it.
    ['            titleGrows ? "min-h-(--sidebar-card-height)" : "h-(--sidebar-card-height)",\n',
      '            titleGrows || rubatoAgentsUnfolded ? "min-h-(--sidebar-card-height)" : "h-(--sidebar-card-height)",\n',
      'replace'],
    ['          {metaLine}\n        </div>\n      </ThreadHoverCardTrigger>\n    </li>\n', [
      '          {metaLine}',
      '          {rubatoAgentsUnfolded ? (',
      '            <RubatoThreadAgentLines environmentId={thread.environmentId} threadId={thread.id} agents={rubatoAgents} />',
      '          ) : null}',
      '        </div>',
      '      </ThreadHoverCardTrigger>',
      '    </li>',
      '',
    ].join('\n'), 'replace'],
    // A slim Working row (Settings > Sidebar) shows its agents boxed and its provider before the time,
    // and unfolds the agents' lines under it.
    ['            {sortable?.isDragging ? (\n              dragDestination\n            ) : (\n              <span\n                className={cn(\n                  "relative ml-auto flex h-6 min-w-8 shrink-0 items-center justify-end",\n', [
      '            {props.navigationParent === "shelf:working" ? (',
      '              <span className="ml-auto flex shrink-0 items-center gap-2">',
      '                {rubatoAgents.length > 0 ? (',
      '                  <RubatoThreadAgentsSummary',
      '                    environmentId={thread.environmentId}',
      '                    threadId={thread.id}',
      '                    agents={rubatoAgents}',
      '                    slim',
      '                  />',
      '                ) : null}',
      '                {providerIcon}',
      '              </span>',
      '            ) : null}',
      '',
    ].join('\n')],
    ['          {multiline ? metaLine : null}\n        </ThreadHoverCardTrigger>\n      </li>\n', [
      '          {multiline ? metaLine : null}',
      '        </ThreadHoverCardTrigger>',
      '        {rubatoAgentsUnfolded ? (',
      '          <RubatoThreadAgentLines',
      '            environmentId={thread.environmentId}',
      '            threadId={thread.id}',
      '            agents={rubatoAgents}',
      '            firstHeading',
      '            className="mx-(--sidebar-row-content-inset) mb-1 ml-9"',
      '          />',
      '        ) : null}',
      '      </li>',
      '',
    ].join('\n'), 'replace'],
  ],
};
