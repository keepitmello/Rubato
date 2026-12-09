// Tailscale Serve for the iPhone app: the GUI server holds the root (`/`) handler of its Serve
// port while it runs (RubatoTailscaleServe.ts). After a reboot the Mac Tailscale app can come up
// disconnected; upstream's start runs `tailscale serve` once, and when that fails it never starts
// its repair loop, which in any case only re-adds a root left on a dead loopback port, not a
// missing one, so the phone stayed stuck reconnecting. The hold re-checks every 15 s with
// upstream's readTailscaleServeRootHolder and re-adds a missing or dead root, leaves another live
// server's or app's root alone, and stops before upstream's release step, which turns off only a
// root route it can prove is this server's. Why: memory decisions/mobile-client.md.
//
// A phone pairs with this desktop through Tailscale by default, so it keeps working away from home;
// the same Wi-Fi is not the case Rubato plans for (user 2026-12-01). Three things make that the default:
//
//   DesktopAppSettings.ts      Tailscale Serve starts on: the server stays on loopback and Tailscale
//                              publishes it over HTTPS on the tailnet (RubatoTailscaleServe.ts holds it)
//   ConnectionsSettings*.ts    the pairing link's address is Tailscale's, HTTPS when Serve answers, else
//                              the Tailscale IP, over a network-wide first guess; a saved choice still wins
//   RubatoTailscaleSetup.tsx   while this desktop has no Tailscale address, the Tailscale row says how to
//                              get one instead of asking to turn on Network access
//
// The phone's half (its Add environment screen) is mobile/tailscale-edits.mjs.
export const tailscaleOverlays = [
  'apps/server/src/RubatoTailscaleServe.ts',
  'apps/server/src/RubatoTailscaleServe.test.ts',
  'apps/web/src/components/settings/RubatoTailscaleSetup.tsx',
  'apps/web/src/components/settings/RubatoPhoneConnectWizard.tsx',
  'apps/web/src/components/settings/rubatoPairingEndpoint.test.ts',
];

export const tailscaleEdits = {
  // Users who install Tailscale via the official macOS .pkg or Windows .exe while Rubato is
  // already running do not have `tailscale` on this process's PATH. Resolve known install paths
  // directly and pass TAILSCALE_BE_CLI=1 on macOS so Tailscale.app runs in headless CLI mode.
  'packages/tailscale/src/tailscale.ts': [
    ['import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";\n',
      'import { existsSync } from "node:fs";\nimport { ExecutionEnvironmentDescriptor } from "@t3tools/contracts";\n', 'replace'],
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
  'apps/server/src/server.ts': [
    [[
      '  disableTailscaleServe,',
      '  ensureTailscaleServe,',
      '  readTailscaleServeRootHolder,',
      '  readTailscaleServeRoutesTo,',
      '  readTailscaleStatus,',
      '} from "@t3tools/tailscale";',
      '',
    ].join('\n'),
      [
      '  ensureTailscaleServe,',
      '  readTailscaleServeRootHolder,',
      '} from "@t3tools/tailscale";',
      'import { serveTailscaleRoot } from "./RubatoTailscaleServe.ts";',
      '',
    ].join('\n'),
      'replace'],
    // The layer that sets the root route up at start: serveTailscaleRoot replaces its acquire/release.
    [[
      '      ? Layer.effectDiscard(',
      '          Effect.acquireRelease(',
      '            Effect.gen(function* () {',
      '              yield* Deferred.succeed(tailscaleParked, undefined).pipe(Effect.orDie);',
    ].join('\n'),
      [
      '      ? Layer.effectDiscard(',
      '          // Rubato: the root route is held while the server runs, not set once (tailscale-edits.mjs).',
      '          serveTailscaleRoot(',
      '            Effect.gen(function* () {',
      '              yield* Deferred.succeed(tailscaleParked, undefined).pipe(Effect.orDie);',
    ].join('\n'),
      'replace'],
    // A failed start (Tailscale still stopped after a reboot) used to drop the route and every retry.
    [[
      '                  ).pipe(Effect.as(null)),',
      '',
    ].join('\n'),
      [
      '                  ).pipe(',
      '                    // Rubato: a failed start still hands the route to the hold, which retries.',
      '                    Effect.as(route),',
      '                  ),',
      '',
    ].join('\n'),
      'replace'],
    // Upstream's release and its 30 s dead-root repair; the release now lives in RubatoTailscaleServe.ts.
    [[
      '            }),',
      '            (configured) =>',
      '              configured',
      '                ? Effect.all(',
      '                    [',
      '                      readTailscaleServeRoutesTo({',
      '                        host: configured.localHost,',
      '                        port: configured.localPort,',
      '                      }),',
      '                      readTailscaleStatus,',
      '                    ],',
      '                    { concurrency: 2 },',
      '                  ).pipe(',
      '                    // Another service may hold the root route by now, or it may sit under a',
      '                    // former name, where `off` would act on the current one; only ours goes.',
      '                    Effect.map(([routes, status]) =>',
      '                      routes.some(',
      '                        (route) =>',
      '                          route.servePort === configured.servePort &&',
      '                          route.mount === "/" &&',
      '                          route.owner === undefined &&',
      '                          route.ambiguous === undefined &&',
      '                          route.host?.toLowerCase() === status.magicDnsName?.toLowerCase(),',
      '                      ),',
      '                    ),',
      '                    Effect.orElseSucceed(() => false),',
      '                    Effect.flatMap((ours) =>',
      '                      ours',
      '                        ? disableTailscaleServe({ servePort: configured.servePort }).pipe(',
      '                            Effect.tap(() =>',
      '                              Effect.logInfo("Tailscale Serve disabled", {',
      '                                servePort: configured.servePort,',
      '                              }),',
      '                            ),',
      '                          )',
      '                        : Effect.logInfo(',
      '                            "Tailscale Serve left on; its root route is not known to be ours",',
      '                            {',
      '                              servePort: configured.servePort,',
      '                            },',
      '                          ),',
      '                    ),',
      '                    Effect.catch((cause) =>',
      '                      Effect.logWarning("Failed to disable Tailscale Serve", {',
      '                        cause,',
      '                        servePort: configured.servePort,',
      '                      }),',
      '                    ),',
      '                  )',
      '                : Effect.void,',
      '          ).pipe(',
      '            // Startup is not the only time the route can go stale, so whoever finds it on a dead',
      '            // port takes it back.',
      '            Effect.tap((configured) =>',
      '              configured === null',
      '                ? Effect.void',
      '                : Effect.sleep("30 seconds").pipe(',
      '                    Effect.andThen(',
      '                      tailscaleServeRootHolder({',
      '                        host: configured.localHost,',
      '                        port: configured.localPort,',
      '                      }),',
      '                    ),',
      '                    Effect.flatMap((holder) =>',
      '                      holder === "dead"',
      '                        ? ensureTailscaleServe({',
      '                            localPort: configured.localPort,',
      '                            servePort: configured.servePort,',
      '                            localHost: configured.urlHost,',
      '                          }).pipe(',
      '                            Effect.andThen(',
      '                              Effect.logInfo("Tailscale Serve repaired", {',
      '                                localPort: configured.localPort,',
      '                                servePort: configured.servePort,',
      '                              }),',
      '                            ),',
      '                          )',
      '                        : Effect.void,',
      '                    ),',
      '                    Effect.ignore,',
      '                    Effect.forever,',
      '                    Effect.forkScoped,',
      '                  ),',
      '            ),',
      '          ),',
      '',
    ].join('\n'),
      [
      '            }),',
      '            // Rubato: upstream\'s release step and the hold run from serveTailscaleRoot.',
      '          ),',
      '',
    ].join('\n'),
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
  'apps/web/src/components/settings/ConnectionsSettings.logic.ts': [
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
    ['          : missingTailscaleEndpointDescription(desktopServerExposureState, m)\n',
      '          : <RubatoTailscaleSetup hint={missingTailscaleEndpointDescription(desktopServerExposureState, m)} />\n', 'replace'],
  ],
};
