// The packaged Rubato app owns its bundled engine (intent rubato-desktop-releases, Phase 1).
//
//   - Before the T3 server starts, a packaged app resolves its bundle (rubato-pi runtime-paths.mjs),
//     writes the server's Rubato provider wiring to the bundled bridge, then removes the checkout-era
//     launchd jobs and starts the bundled engine on its own Electron (RubatoEngineLifecycle.ts,
//     RubatoLegacyMigration.ts). A source build (no bundle) does none of this.
//   - Quitting, a signal or a relaunch stops that engine after the window and server are down, and
//     waits while running tool calls drain, so nothing outlives the app.
//   - A Windows build ships its runtime as one archive. Before anything resolves the bundle, the app
//     unpacks it once into %LOCALAPPDATA%\Rubato\rt\<hash> behind an update-finishing window, or finds
//     it ready, and points RUBATO_BUNDLE_DIR there (RubatoBundleUnpack.ts, RubatoUpdateSplash.ts).
//     Close in that window after a failure quits the app before the server starts. A few minutes
//     after boot, old runtimes and install leftovers are removed in the background (RubatoUpdateCleanup.ts).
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
  'apps/desktop/src/rubato/RubatoBundleUnpack.ts',
  'apps/desktop/src/rubato/RubatoBundleUnpack.test.ts',
  'apps/desktop/src/rubato/RubatoUpdateSplash.ts',
  'apps/desktop/src/rubato/RubatoUpdateSplash.test.ts',
  'apps/desktop/src/rubato/RubatoUpdateSplashView.ts',
  'apps/desktop/src/rubato/RubatoUpdateSplashIcon.ts',
  'apps/desktop/src/rubato/RubatoUpdateCleanup.ts',
  'apps/desktop/src/rubato/RubatoUpdateCleanup.test.ts',
  'apps/desktop/src/rubato/RubatoWslArchive.ts',
  'apps/desktop/src/rubato/RubatoWslArchive.test.ts',
  'apps/desktop/src/rubato/RubatoWindowsBootGuard.ts',
  'apps/desktop/src/rubato/RubatoWindowsBootGuard.test.ts',
];

const stopEngine = (indent) => [
  `${indent}// Rubato: the bundled engine drains and ends with the app (bundled-runtime-edits.mjs).`,
  `${indent}yield* Effect.promise(() => stopBundledEngine({ drain: true }).catch(() => undefined));`,
  '',
].join('\n');

export const bundledRuntimeEdits = {
  'apps/desktop/src/app/DesktopApp.ts': [
    ['import { m } from "../i18n/messages.ts";',
      'import { bootPackagedRubato, initializeRubatoPatch, isPackagedRubato } from "../rubato/RubatoEngineLifecycle.ts";\n' +
      'import * as RubatoElectron from "electron";\n' +
      'import { migrateLegacyLaunchAgentsForApp } from "../rubato/RubatoLegacyMigration.ts";\n' +
      'import { scheduleRubatoUpdateCleanup } from "../rubato/RubatoUpdateCleanup.ts";\n' +
      'import { prepareRubatoBundleForApp } from "../rubato/RubatoUpdateSplash.ts";\n' +
      'import { applyRubatoWindowsBootGuard } from "../rubato/RubatoWindowsBootGuard.ts";\n'],
    // Must run before electronApp.whenReady so disableHardwareAcceleration() takes effect on older Windows GPUs.
    ['  yield* electronApp.setPath("userData", userDataPath);\n',
      '  yield* electronApp.setPath("userData", userDataPath);\n' +
      '  yield* Effect.sync(() => applyRubatoWindowsBootGuard(RubatoElectron.app, userDataPath));\n',
      'replace'],
    // DesktopClerk already owns the instance lock. Pin the generation before backend settings or a window.
    ['  yield* logStartupInfo("app ready");',
      '  yield* Effect.promise(() => initializeRubatoPatch(RubatoElectron.app));\n'],
    // Before the connecting window (apply.mjs shows it on every launch): a Windows build's first launch
    // unpacks its runtime behind its own update window, so the two never stand on screen together.
    ['  // Rubato: native launches show progress even before the server is ready.\n  yield* desktopWindow.showConnectingSplash;',
      [
        '  // Rubato: a Windows build unpacks its runtime archive on its first launch and points',
        '  // RUBATO_BUNDLE_DIR at it; Close after a failure quits the app (bundled-runtime-edits.mjs).',
        '  const rubatoBundleFailure = yield* Effect.promise(() =>',
        '    prepareRubatoBundleForApp().then((ready) => (ready ? null : "closed"), (error: unknown) => String(error)),',
        '  );',
        '  if (rubatoBundleFailure === "closed") {',
        '    return false;',
        '  }',
        '  if (rubatoBundleFailure !== null) {',
        '    yield* logBootstrapWarning("bootstrap could not prepare the bundled Rubato runtime", { error: rubatoBundleFailure });',
        '  }',
        '',
      ].join('\n')],
    ['  yield* primaryBackend.start;\n  yield* logBootstrapInfo("bootstrap backend start requested");',
      [
        '  // Rubato: a packaged app resolves its bundle and writes the server\'s provider wiring before the',
        '  // server starts; the engine starts after the checkout-era launchd jobs are gone (bundled-runtime-edits.mjs).',
        '  const rubatoBootFailure = yield* Effect.promise(() =>',
        '    bootPackagedRubato({',
        '      serverSettingsPath: environment.serverSettingsPath,',
        '      migrate: () => migrateLegacyLaunchAgentsForApp(),',
        '      onBooted: (paths) => { scheduleRubatoUpdateCleanup({ activeDir: paths.bundleDir }); },',
        '    }).then(() => null, (error: unknown) => String(error)),',
        '  );',
        '  if (rubatoBootFailure !== null) {',
        '    yield* logBootstrapWarning("bootstrap could not start the bundled Rubato runtime", { error: rubatoBootFailure });',
        '  }',
        '',
      ].join('\n')],
    ['  yield* Effect.forkScoped(tray.initialize, {\n    startImmediately: true,\n  });\n',
      '  if (!isPackagedRubato()) {\n    yield* Effect.forkScoped(tray.initialize, {\n      startImmediately: true,\n    });\n  }\n',
      'replace'],
  ],
  'apps/desktop/src/window/DesktopTray.ts': [
    ['import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";\n',
      'import { isPackagedRubato } from "../rubato/RubatoEngineLifecycle.ts";\n'],
    ['        Option.isSome(stored) && stored.value.keepRunningInTray ? applyEnabled : Effect.void,\n',
      '        !isPackagedRubato() && Option.isSome(stored) && stored.value.keepRunningInTray ? applyEnabled : Effect.void,\n',
      'replace'],
    ['        .withPermits(1)(enabled ? applyEnabled : applyDisabled)\n',
      '        .withPermits(1)(!isPackagedRubato() && enabled ? applyEnabled : applyDisabled)\n',
      'replace'],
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
    ['      yield* Ref.set(state.quitting, true);\n      const shutdown = requestDesktopShutdownAndWait();\n      yield* channelSwitch ? shutdown.pipe(Effect.timeout(SHUTDOWN_STALL_THRESHOLD)) : shutdown;\n      if (environment.isDevelopment && !channelSwitch) {',
      '      yield* Ref.set(state.quitting, true);\n      markRubatoQuitting();\n      const shutdown = requestDesktopShutdownAndWait();\n      yield* channelSwitch ? shutdown.pipe(Effect.timeout(SHUTDOWN_STALL_THRESHOLD)) : shutdown;\n' +
      stopEngine('      ') + '      if (environment.isDevelopment && !channelSwitch) {',
      'replace'],
    // An update install closes the windows itself; a hidden window must not hold it up.
    ['      quit.phase = "allowed";\n      // The updater\'s quit closes the windows too and waits for them.',
      '      quit.phase = "allowed";\n      markRubatoQuitting();\n      // The updater\'s quit closes the windows too and waits for them.',
      'replace'],
  ],
  'apps/desktop/src/window/DesktopWindow.ts': [
    ['import * as ElectronMenu from "../electron/ElectronMenu.ts";',
      'import { isPackagedRubato } from "../rubato/RubatoEngineLifecycle.ts";\n' +
      'import { attachRubatoResidency, rubatoTrayIconPath, runRubatoUpdateCheck, setRubatoUpdateCheck } from "../rubato/RubatoTray.ts";\n' +
      'import { checkRubatoReleaseFromMenu } from "../updates/RubatoReleaseUpdates.ts";\n'],
    ['    window.on("close", (event) => {\n      runFork(flushBoundsPersist);\n',
      [
        '    // Rubato: closing the packaged app\'s window hides it; the menu bar or tray icon keeps the app',
        '    // and its engine running (bundled-runtime-edits.mjs).',
        '    if (isPackagedRubato()) {',
        '      setRubatoUpdateCheck(() => void checkRubatoReleaseFromMenu(Electron.dialog).catch(console.warn));',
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
