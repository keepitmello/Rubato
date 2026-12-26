// Tailscale Serve for the iPhone app: upstream e305ce735b adopted the Serve lifecycle hold/retry
// directly in `@t3tools/tailscale` (`manageTailscaleServe`), retiring RubatoTailscaleServe.ts.
// Rubato keeps Tailscale executable discovery off-PATH (macOS Tailscale.app / Windows install dirs)
// and makes Tailscale the default phone-pairing path so paired phones keep working away from home;
// the same Wi-Fi is not the case Rubato plans for (user 2026-12-01). Three things make that the default:
//
//   DesktopAppSettings.ts      Tailscale Serve starts on: the server stays on loopback and Tailscale
//                              publishes it over HTTPS on the tailnet (upstream manageTailscaleServe)
//   ConnectionsSettings*.ts    the pairing link's address is Tailscale's, HTTPS when Serve answers, else
//                              the Tailscale IP, over a network-wide first guess; a saved choice still wins
//   RubatoTailscaleSetup.tsx   while this desktop has no Tailscale address, the Tailscale row says how to
//                              get one instead of asking to turn on Network access
//
// The phone's half (its Add environment screen) is mobile/tailscale-edits.mjs.
export const tailscaleOverlays = [
  'apps/web/src/components/settings/RubatoTailscaleSetup.tsx',
  'apps/web/src/components/settings/RubatoPhoneConnectWizard.tsx',
  'apps/web/src/components/settings/rubatoPairingEndpoint.test.ts',
];

export const tailscaleEdits = {
  // Users who install Tailscale via the official macOS .pkg or Windows .exe while Rubato is
  // already running do not have `tailscale` on this process's PATH. Resolve known install paths
  // directly and pass TAILSCALE_BE_CLI=1 on macOS so Tailscale.app runs in headless CLI mode.
  'packages/tailscale/src/tailscale.ts': [
    ['import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";\n',
      'import { existsSync } from "node:fs";\nimport { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";\n', 'replace'],
    ['const tailscaleCommandForPlatform = (platform: NodeJS.Platform): "tailscale" | "tailscale.exe" =>\n  platform === "win32" ? "tailscale.exe" : "tailscale";\n',
      [
        'const tailscaleCommandForPlatform = (platform: NodeJS.Platform): "tailscale" | "tailscale.exe" =>',
        '  platform === "win32" ? "tailscale.exe" : "tailscale";',
        '',
        'const resolveTailscaleExecutable = (platform: NodeJS.Platform): string => {',
        '  if (platform === "darwin") {',
        '    for (const candidate of [',
        '      "/usr/local/bin/tailscale",',
        '      "/opt/homebrew/bin/tailscale",',
        '      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",',
        '    ]) {',
        '      if (existsSync(candidate)) return candidate;',
        '    }',
        '    return "tailscale";',
        '  }',
        '  if (platform === "win32") {',
        '    const pf = process.env.ProgramFiles || "C:\\\\Program Files";',
        '    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\\\Program Files (x86)";',
        '    for (const candidate of [`${pf}\\\\Tailscale\\\\tailscale.exe`, `${pf86}\\\\Tailscale\\\\tailscale.exe`]) {',
        '      if (existsSync(candidate)) return candidate;',
        '    }',
        '    return "tailscale.exe";',
        '  }',
        '  return "tailscale";',
        '};',
        '',
        'const tailscaleSpawnOptions = (platform: NodeJS.Platform) =>',
        '  platform === "darwin"',
        '    ? { forceKillAfter: TAILSCALE_KILL_GRACE, env: { TAILSCALE_BE_CLI: "1" }, extendEnv: true }',
        '    : { forceKillAfter: TAILSCALE_KILL_GRACE };',
        '',
      ].join('\n'),
      'replace'],
    ['  const command = ChildProcess.make(executable, [...args], {\n    forceKillAfter: TAILSCALE_KILL_GRACE,\n  });\n',
      '  const command = ChildProcess.make(\n    resolveTailscaleExecutable(hostPlatform),\n    [...args],\n    tailscaleSpawnOptions(hostPlatform),\n  );\n',
      'replace'],
    ['      .spawn(ChildProcess.make(executable, args, { forceKillAfter: TAILSCALE_KILL_GRACE }))\n',
      '      .spawn(\n        ChildProcess.make(\n          resolveTailscaleExecutable(hostPlatform),\n          args,\n          tailscaleSpawnOptions(hostPlatform),\n        ),\n      )\n',
      'replace'],
  ],
  'apps/desktop/src/settings/DesktopAppSettings.ts': [
    ['  serverExposureMode: "local-only",\n  tailscaleServeEnabled: false,\n',
      '  serverExposureMode: "local-only",\n  // Rubato: phones reach the desktop through Tailscale by default (tailscale-edits.mjs).\n  tailscaleServeEnabled: true,\n', 'replace'],
    // The file keeps only what differs from the defaults, so a missing key reads as the default.
    ['    tailscaleServeEnabled: parsed.tailscaleServeEnabled === true,\n',
      '    tailscaleServeEnabled: parsed.tailscaleServeEnabled ?? defaultSettings.tailscaleServeEnabled,\n', 'replace'],
  ],
  'apps/desktop/src/settings/DesktopAppSettings.test.ts': [
    ['          serverExposureMode: "local-only",\n          tailscaleServeEnabled: false,\n          tailscaleServePort: 443,\n          updateChannel: "nightly",\n',
      '          serverExposureMode: "local-only",\n          tailscaleServeEnabled: true,\n          tailscaleServePort: 443,\n          updateChannel: "nightly",\n', 'replace'],
    ['          serverExposureMode: "local-only",\n          tailscaleServeEnabled: false,\n          tailscaleServePort: 443,\n          updateChannel: "latest",\n          updateChannelConfiguredByUser: true,\n',
      '          serverExposureMode: "local-only",\n          tailscaleServeEnabled: true,\n          tailscaleServePort: 443,\n          updateChannel: "latest",\n          updateChannelConfiguredByUser: true,\n', 'replace'],
  ],
  'apps/desktop/src/backend/DesktopServerExposure.test.ts': [
    ['          advertisedHost: "192.168.1.20",\n          tailscaleServeEnabled: false,\n',
      '          advertisedHost: "192.168.1.20",\n          tailscaleServeEnabled: true,\n', 'replace'],
  ],
  'packages/client-runtime/src/environmentAccess.ts': [
    ['  return (\n    availableEndpoints.find((endpoint) => endpoint.isDefault) ??\n',
      '  // Rubato: Tailscale first, so a phone paired once keeps working away from home (tailscale-edits.mjs).\n'
        + '  return (\n'
        + '    availableEndpoints.find((endpoint) => endpoint.provider.id === "tailscale" && isTailscaleHttpsEndpoint(endpoint)) ??\n'
        + '    availableEndpoints.find((endpoint) => endpoint.provider.id === "tailscale") ??\n'
        + '    availableEndpoints.find((endpoint) => endpoint.isDefault) ??\n', 'replace'],
  ],
  'apps/web/src/components/settings/ConnectionsSettings.tsx': [
    ['} from "./AuthorizedClientsSettings";\n',
      '} from "./AuthorizedClientsSettings";\nimport { RubatoTailscaleSetup } from "./RubatoTailscaleSetup";\n', 'replace'],
    ['  const defaultDesktopAdvertisedEndpoint =\n    defaultDesktopNetworkAdvertisedEndpoint ??\n    selectPairingEndpoint(\n      tailscaleHttpsEndpoint ? [tailscaleHttpsEndpoint] : [],\n      defaultAdvertisedEndpointKey,\n    );\n',
      '  // Rubato: the pairing address is picked over every address, so Tailscale HTTPS wins over the\n'
        + '  // network list\'s first guess (tailscale-edits.mjs).\n'
        + '  const defaultDesktopAdvertisedEndpoint = selectPairingEndpoint(\n'
        + '    visibleDesktopAdvertisedEndpoints,\n'
        + '    defaultAdvertisedEndpointKey,\n'
        + '  );\n', 'replace'],
    ['              : gt`Start Tailscale to set up HTTPS access through MagicDNS.`\n',
      '              : <RubatoTailscaleSetup hint={gt`Start Tailscale to set up HTTPS access through MagicDNS.`} />\n', 'replace'],
  ],
};
