// The Stats page: how this person works with Rubato, from the local session logs.
// The page, its routes and its server half (src/stats/service.mjs behind
// RubatoServiceRoute.ts) are ours. The rail button lives in RubatoProjectRail.tsx
// and the route-tree lines in route-tree-edits.mjs; the edits below register the
// server route and list the page in Settings, where a click opens the rail page.
export const statsOverlays = [
  'apps/web/src/state/rubatoStats.ts',
  'apps/web/src/components/RubatoStatsPage.tsx',
  'apps/web/src/components/RubatoStatsPage.test.ts',
  'apps/web/src/components/RubatoStatsPage.browser.test.tsx',
  'apps/web/src/components/rubatoStatsFormat.ts',
  'apps/web/src/components/rubatoStatsFormat.test.ts',
  'apps/web/src/routes/stats.tsx',
  'apps/web/src/routes/_chat.settings.stats.tsx',
];

export const statsEdits = {
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoStatsRouteLayer } from "./RubatoServiceRoute.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoStatsRouteLayer,\n'],
  ],
};
