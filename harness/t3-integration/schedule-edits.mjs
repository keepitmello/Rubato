// Settings > Scheduled Tasks. The page, its route and its server route are
// ours; the edits below only register them: a nav entry and search item, a
// device-only page (no scope picker), the route in the generated tree, and the
// HTTP route on the server. The server half's work happens in the Rubato
// checkout (src/schedule/service.mjs over packages/schedule-core).
export const scheduleOverlays = [
  'packages/shared/src/rubatoAgenda.ts',
  'apps/web/src/state/rubatoScheduleRelay.ts',
  'apps/web/src/state/rubatoScheduleRelay.test.ts',
  'apps/server/src/RubatoSchedule.ts',
  'apps/web/src/state/rubatoSchedule.ts',
  'apps/web/src/components/settings/RubatoScheduleSettings.tsx',
  'apps/web/src/components/settings/RubatoScheduleSettings.logic.ts',
  'apps/web/src/components/settings/RubatoScheduleSettings.logic.test.ts',
  'apps/web/src/routes/_chat.settings.scheduled.tsx',
];

export const scheduleEdits = {
  'packages/shared/package.json': [
    ['    "./messageTimestamp": "./src/messageTimestamp.ts",\n', '    "./rubatoAgenda": "./src/rubatoAgenda.ts",\n'],
  ],
  'apps/server/src/server.ts': [
    ['import * as DeviceHubProxy from "./device/DeviceHubProxy.ts";', 'import { rubatoScheduleRouteLayer } from "./RubatoSchedule.ts";\n'],
    ['    DeviceHubProxy.layer,\n', '    rubatoScheduleRouteLayer,\n'],
  ],
};
