// Mount RubatoPeerRoute (`/rubato/peer/*`) on T3's server so Rubato's deferred peer tools
// can use T3's Linked Environments & Remote Delegation without attaching the 50-tool t3-code MCP.
export const peerBridgeOverlays = [
  'apps/server/src/RubatoPeerDirectory.ts',
  'apps/server/src/RubatoPeerRoute.ts',
  'apps/server/src/RubatoPeerRoute.test.ts',
];

export const peerBridgeEdits = {
  'apps/server/src/server.ts': [
    [
      'import * as DeviceService from "./device/DeviceService.ts";',
      'import { rubatoPeerRouteLayer } from "./RubatoPeerRoute.ts";\n',
    ],
    [
      '    ServerBrowserStream.routeLayer,\n',
      '    rubatoPeerRouteLayer,\n',
    ],
  ],
};
