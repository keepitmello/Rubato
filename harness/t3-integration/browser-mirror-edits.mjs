// Rubato: Browser Agent view-only floating PiP overlay (ego & aside).
// - Mounts /rubato/browser-mirror/:action on the T3 server (RubatoBrowserMirrorRoute.ts).
// - Adds "Browser Agent" to the right-panel launcher & "+" menu to open the floating PiP manually.
// - Renders RubatoBrowserMirrorOverlay in ChatView.tsx (starts collapsed as a quiet chip per thread,
//   stays dismissed when closed until explicitly reopened, never forces the right panel open).

export const browserMirrorOverlays = [
  'apps/server/src/RubatoBrowserMirrorRoute.ts',
  'apps/server/src/RubatoBrowserMirrorDispatch.ts',
  'apps/server/src/RubatoBrowserMirrorRoute.test.ts',
  'apps/web/src/state/rubatoBrowserMirror.ts',
  'apps/web/src/components/RubatoBrowserMirrorPanel.tsx',
];

export const browserMirrorEdits = {
  'apps/server/src/server.ts': [
    [
      'import * as DeviceService from "./device/DeviceService.ts";',
      'import { rubatoBrowserMirrorRouteLayer } from "./RubatoBrowserMirrorRoute.ts";\n',
    ],
    [
      '    ServerBrowserStream.routeLayer,\n',
      '    rubatoBrowserMirrorRouteLayer,\n',
    ],
  ],
};
