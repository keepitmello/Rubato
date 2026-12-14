// Mount RubatoDeviceRoute (`/rubato/device/*`) and local bridge discovery file on T3's server
// so Rubato's deferred tools can open iOS/Android simulators in the Device panel without t3-code MCP.
export const deviceBridgeOverlays = [
  'apps/server/src/RubatoDeviceRoute.ts',
];

export const deviceBridgeEdits = {
  'apps/server/src/mcp/toolkits/device/handlers.ts': [
    [
      'function agentDeviceQuickStart(\n',
      'export function agentDeviceQuickStart(\n',
      'replace',
    ],
    [
      'function pngDimensions(png: Uint8Array): { width: number; height: number } {\n',
      'export function pngDimensions(png: Uint8Array): { width: number; height: number } {\n',
      'replace',
    ],
  ],
  'apps/server/src/server.ts': [
    [
      'import * as DeviceService from "./device/DeviceService.ts";',
      'import { rubatoDeviceRouteLayer } from "./RubatoDeviceRoute.ts";\n',
    ],
    [
      '    ServerBrowserStream.routeLayer,\n',
      '    rubatoDeviceRouteLayer,\n',
    ],
  ],
};
