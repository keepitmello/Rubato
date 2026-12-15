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
};
