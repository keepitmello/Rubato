// The packaged Rubato app owns its bundled engine (intent rubato-desktop-releases, Phase 1).
//
//   - Before the T3 server starts, a packaged app resolves its bundle (rubato-pi runtime-paths.mjs),
//     writes the server's Rubato provider wiring to the bundled bridge, then removes the checkout-era
//     launchd jobs and starts the bundled engine on its own Electron (RubatoEngineLifecycle.ts,
//     RubatoLegacyMigration.ts). A source build (no bundle) does none of this.
//   - Quitting, a signal or a relaunch stops that engine after the window and server are down, and
//     waits while running tool calls drain, so nothing outlives the app.
//   - Closing the window hides it; a menu bar / system tray icon keeps Open, Check for Updates and
//     Quit (RubatoTray.ts). Packaged app only.
//
// The updater (packaging-owner's desktop-release-edits.mjs) calls `canRestartNow()` and
// `stopBundledEngine()` from RubatoEngineLifecycle.ts before `quitAndInstall()`; the tray's
// "Check for Updates" goes through `setRubatoUpdateCheck` (RubatoTray.ts), set here to today's
// Rubato updater.
export const bundledRuntimeOverlays = [
  'apps/desktop/src/rubato/RubatoEngineLifecycle.ts',
  'apps/desktop/src/rubato/RubatoEngineLifecycle.test.ts',
  'apps/desktop/src/rubato/RubatoTray.ts',
  'apps/desktop/src/rubato/RubatoTray.test.ts',
  'apps/desktop/src/rubato/RubatoLegacyMigration.ts',
  'apps/desktop/src/rubato/RubatoLegacyMigration.test.ts',
];

const stopEngine = (indent) => [
  `${indent}// Rubato: the bundled engine drains and ends with the app (bundled-runtime-edits.mjs).`,
  `${indent}yield* Effect.promise(() => stopBundledEngine({ drain: true }).catch(() => undefined));`,
  '',
].join('\n');

export const bundledRuntimeEdits = {
  'apps/desktop/src/app/DesktopApp.ts': [
    ['import { m } from "../i18n/messages.ts";',
      'import { bootPackagedRubato } from "../rubato/RubatoEngineLifecycle.ts";\n' +
      'import { migrateLegacyLaunchAgentsForApp } from "../rubato/RubatoLegacyMigration.ts";\n'],
    ['  yield* primaryBackend.start;\n  yield* logBootstrapInfo("bootstrap backend start requested");',
      [
        '  // Rubato: a packaged app resolves its bundle and writes the server\'s provider wiring before the',
        '  // server starts; the engine starts after the checkout-era launchd jobs are gone (bundled-runtime-edits.mjs).',
        '  const rubatoBootFailure = yield* Effect.promise(() =>',
        '    bootPackagedRubato({',
        '      serverSettingsPath: environment.serverSettingsPath,',
        '      migrate: () => migrateLegacyLaunchAgentsForApp(),',
        '    }).then(() => null, (error: unknown) => String(error)),',
        '  );',
        '  if (rubatoBootFailure !== null) {',
        '    yield* logBootstrapWarning("bootstrap could not start the bundled Rubato runtime", { error: rubatoBootFailure });',
        '  }',
        '',
      ].join('\n')],
  ],
  'apps/desktop/src/app/DesktopLifecycle.ts': [
    ['import * as DesktopWindow from "../window/DesktopWindow.ts";',
      'import { stopBundledEngine } from "../rubato/RubatoEngineLifecycle.ts";\n' +
      'import { markRubatoQuitting } from "../rubato/RubatoTray.ts";\n'],
    // Cmd-Q / Quit Rubato: after the windows and the server are down.
    ['          ),\n        ),\n      );\n    }).pipe(Effect.withSpan("desktop.lifecycle.beforeQuit")),',
      '          ),\n        ),\n      );\n' + stopEngine('      ') + '    }).pipe(Effect.withSpan("desktop.lifecycle.beforeQuit")),',
      'replace'],
    // SIGINT / SIGTERM to the app.
    ['      yield* requestDesktopShutdownAndWait();\n      quit.phase = "allowed";',
      '      yield* requestDesktopShutdownAndWait();\n' + stopEngine('      ') + '      quit.phase = "allowed";',
      'replace'],
    // Settings > About > Restart and other relaunches.
    ['      yield* Ref.set(state.quitting, true);\n      yield* requestDesktopShutdownAndWait();\n      if (environment.isDevelopment) {',
      '      yield* Ref.set(state.quitting, true);\n      markRubatoQuitting();\n      yield* requestDesktopShutdownAndWait();\n' +
      stopEngine('      ') + '      if (environment.isDevelopment) {',
      'replace'],
    // An update install closes the windows itself; a hidden window must not hold it up.
    ['      quit.phase = "allowed";\n      // This event is synchronous',
      '      quit.phase = "allowed";\n      markRubatoQuitting();\n      // This event is synchronous',
      'replace'],
  ],
  'apps/desktop/src/window/DesktopWindow.ts': [
    ['import * as ElectronMenu from "../electron/ElectronMenu.ts";',
      'import { isPackagedRubato } from "../rubato/RubatoEngineLifecycle.ts";\n' +
      'import { attachRubatoResidency, rubatoTrayIconPath, runRubatoUpdateCheck, setRubatoUpdateCheck } from "../rubato/RubatoTray.ts";\n' +
      'import { checkRubatoUpdatesNow } from "../updates/RubatoUpdates.ts";\n'],
    ['    window.on("close", () => {\n      runFork(flushBoundsPersist);\n    });\n',
      [
        '    // Rubato: closing the packaged app\'s window hides it; the menu bar or tray icon keeps the app',
        '    // and its engine running (bundled-runtime-edits.mjs).',
        '    if (isPackagedRubato()) {',
        '      setRubatoUpdateCheck(() => void checkRubatoUpdatesNow());',
        '      attachRubatoResidency(window, Electron, {',
        '        platform: environment.platform,',
        '        iconPath: rubatoTrayIconPath(environment.platform),',
        '        checkForUpdates: runRubatoUpdateCheck,',
        '      });',
        '    }',
        '',
      ].join('\n')],
  ],
};
