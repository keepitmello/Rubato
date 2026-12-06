// The status board's data (현황판): every team and subagent in the app's projects, who leads
// whom, what each member last said and when it last moved. The Agents panel reads it for each
// row's liveness (agents-surface-edits.mjs): a member whose turn has been quiet past the
// threshold shows as stalled; one whose process died or was evicted shows as lost, whatever
// its record says.
//
// - server: src/status-board/{scan,service}.mjs behind /rubato/status-board (RubatoServiceRoute.ts);
//   the clock is session_read's (pi-server session-inspect.mjs lastActivity).
// - web: state/rubatoStatusBoard.ts polls it, one poller for every reader;
//   components/rubatoLiveness.ts is the rule and RubatoBoardClock.tsx the ticking "12s ago".
export const statusBoardOverlays = [
  'apps/web/src/state/rubatoStatusBoard.ts',
  'apps/web/src/components/rubatoLiveness.ts',
  'apps/web/src/components/rubatoLiveness.test.ts',
  'apps/web/src/components/rubatoBoardFolders.ts',
  'apps/web/src/components/RubatoBoardClock.tsx',
  'apps/web/src/components/RubatoAgentsPanel.liveness.test.tsx',
];

export const statusBoardEdits = {
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoStatusBoardRouteLayer } from "./RubatoServiceRoute.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoStatusBoardRouteLayer,\n'],
  ],
};
