// Mount RubatoPeerRoute (`/rubato/peer/*`) on T3's server so Rubato's deferred peer tools
// can use T3's Linked Environments & Remote Delegation without attaching the 50-tool t3-code MCP.
export const peerBridgeOverlays = [
  'apps/server/src/RubatoBrowserRelay.ts',
  'apps/server/src/RubatoBrowserRelay.test.ts',
  'apps/server/src/RubatoProjectTransfer.ts',
  'apps/server/src/RubatoProjectTransferRoute.ts',
  'apps/server/src/RubatoProjectTransferRoute.test.ts',
  'apps/web/src/state/rubatoProjectTransferPlan.ts',
  'apps/web/src/state/rubatoProjectTransfer.ts',
  'apps/server/src/RubatoPeerDirectory.ts',
  'apps/server/src/RubatoPeerRoute.ts',
  'apps/server/src/RubatoPeerRoute.test.ts',
];

export const peerBridgeEdits = {
  'apps/server/src/server.ts': [
    [
      'import * as DeviceService from "./device/DeviceService.ts";',
      'import { rubatoBrowserRelayLayer } from "./RubatoBrowserRelay.ts";\nimport { rubatoPeerRouteLayer } from "./RubatoPeerRoute.ts";\nimport { rubatoProjectTransferRouteLayer } from "./RubatoProjectTransferRoute.ts";\n',
    ],
    [
      '    ServerBrowserStream.routeLayer,\n',
      '    rubatoBrowserRelayLayer,\n    rubatoPeerRouteLayer,\n    rubatoProjectTransferRouteLayer,\n',
    ],
  ],
};
