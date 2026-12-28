// Packaged desktop release overlay edits: a packaged Rubato updates through its own release
// updater (overlay RubatoReleaseUpdater.ts over electron-updater, keepitmello/Rubato), not T3's.
// T3's DesktopUpdates stays off there (so its remote update path stays off too) and only lends the
// shutdown its own install would run. Exported so integration into apply.mjs is a 2-line hook:
//
//   import { desktopReleaseEdits, desktopReleaseOverlays } from './desktop-release-edits.mjs';
//   // merge desktopReleaseOverlays into overlays and desktopReleaseEdits into edits

export const desktopReleaseOverlays = [
  'apps/desktop/src/updates/RubatoFastPatch.ts',
  'apps/desktop/src/updates/RubatoFastPatch.test.ts',
  'apps/desktop/src/updates/RubatoFastPatchBootstrap.ts',
  'apps/desktop/src/updates/RubatoFastPatchBootstrap.test.ts',
  'apps/desktop/src/updates/RubatoReleaseUpdater.ts',
  'apps/desktop/src/updates/RubatoReleaseUpdates.ts',
  'apps/desktop/src/updates/RubatoRemoteRestart.ts',
  'apps/web/src/state/rubatoRelease.ts',
  'apps/web/src/state/rubatoRelease.test.ts',
  'apps/web/src/components/sidebar/RubatoSidebarUpdatePill.tsx',
];

// Pin hash for new upstream targets not yet in upstream.json (at commit 438d68c65ef346015d14cdc3a0e603b83e75f13a).
export const desktopReleaseTargetHashes = {
  'apps/desktop/src/updates/DesktopUpdates.ts':
    'c3321c8ddd58053d6eb2cd0e321fe022e704929631a1f1052db5de3c48342483',
};

const isRubatoRelease = '"electron" in process.versions && isPackagedRubato()';

export const desktopReleaseEdits = {
  'apps/server/src/serverRuntimeState.ts': [
    ['    serverVersion: packageJson.version,',
      '    serverVersion: process.env.RUBATO_EFFECTIVE_VERSION?.trim() || packageJson.version,', 'replace'],
  ],
  'apps/server/src/environment/ServerEnvironment.ts': [
    ['    serverVersion: packageJson.version,',
      '    serverVersion: process.env.RUBATO_EFFECTIVE_VERSION?.trim() || packageJson.version,', 'replace'],
  ],
  'apps/desktop/src/updates/DesktopUpdates.ts': [
    [
      'import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";',
      'import { isPackagedRubato } from "../rubato/RubatoEngineLifecycle.ts";\n' +
        'import {\n' +
        '  registerRubatoReleaseShutdown,\n' +
        '  RUBATO_RELEASE_OWNS_UPDATES,\n' +
        '} from "./RubatoReleaseUpdates.ts";\n',
    ],
    // Off in a packaged Rubato: nothing here configures electron-updater, polls, or installs, and
    // canInstallUpdates stays false, so the server never offers T3's remote desktop update.
    [
      '  if (args.policy.mode === "off") {',
      '  // Rubato: a packaged Rubato installs through its own release updater (RubatoReleaseUpdater.ts).\n' +
        `  if (args.isPackaged && ${isRubatoRelease}) {\n` +
        '    return RUBATO_RELEASE_OWNS_UPDATES;\n' +
        '  }\n',
    ],
    // The release updater stops T3's backends and tunnels the way T3's own install does.
    [
      '  return DesktopUpdates.of({',
      '  // Rubato: what an install here stops before quitAndInstall, lent to the release updater.\n' +
        '  const rubatoReleaseShutdown = Effect.gen(function* () {\n' +
        '    yield* Ref.set(desktopState.quitting, true);\n' +
        '    yield* writeUpdateRestartMarker;\n' +
        '    yield* writeUpdateInProgressMarker;\n' +
        '    const instances = yield* pool.list;\n' +
        '    const runningInstances = yield* Effect.filter(instances, (instance) =>\n' +
        '      instance.snapshot.pipe(Effect.map((snapshot) => snapshot.desiredRunning)),\n' +
        '    );\n' +
        '    yield* Ref.set(installRunningBackendsRef, runningInstances);\n' +
        '    yield* Effect.all(\n' +
        '      [\n' +
        '        Effect.forEach(\n' +
        '          instances,\n' +
        '          (instance) =>\n' +
        '            instance.stop({ timeout: DesktopBackendManager.BACKEND_QUIT_STOP_TIMEOUT }),\n' +
        '          { concurrency: "unbounded" },\n' +
        '        ),\n' +
        '        sshEnvironment.closeAllTunnels,\n' +
        '      ],\n' +
        '      { concurrency: "unbounded" },\n' +
        '    );\n' +
        '  }).pipe(\n' +
        '    Effect.tapCause((cause) =>\n' +
        '      logUpdaterError("Rubato release install could not stop every backend.", {\n' +
        '        cause: describeUpdateErrorCause(cause),\n' +
        '      }),\n' +
        '    ),\n' +
        '  );\n' +
        '  const rubatoReleaseRecover = Effect.gen(function* () {\n' +
        '    yield* Ref.set(desktopState.quitting, false);\n' +
        '    yield* removeUpdateRestartMarker;\n' +
        '    yield* removeUpdateInProgressMarker;\n' +
        '    const runningInstances = yield* Ref.getAndSet(installRunningBackendsRef, []);\n' +
        '    const instances = (yield* pool.list).filter((instance) =>\n' +
        '      runningInstances.includes(instance),\n' +
        '    );\n' +
        '    yield* Effect.forEach(instances, (instance) => instance.start, {\n' +
        '      concurrency: "unbounded",\n' +
        '      discard: true,\n' +
        '    });\n' +
        '  }).pipe(\n' +
        '    Effect.catchCause((cause) =>\n' +
        '      logUpdaterError("Rubato release install recovery could not restart every backend.", {\n' +
        '        cause: describeUpdateErrorCause(cause),\n' +
        '      }),\n' +
        '    ),\n' +
        '  );\n\n',
    ],
    [
      '      const notAppliedInstall = yield* readNotAppliedInstall;',
      `      if (environment.isPackaged && ${isRubatoRelease}) {\n` +
        '        registerRubatoReleaseShutdown({\n' +
        '          prepare: () => Effect.runPromiseWith(context)(rubatoReleaseShutdown),\n' +
        '          recover: () => Effect.runPromiseWith(context)(rubatoReleaseRecover),\n' +
        '        });\n' +
        '      }\n',
    ],
  ],
  'apps/desktop/src/window/DesktopWindow.ts': [
    [
      'import * as ElectronApp from "../electron/ElectronApp.ts";',
      'import { attachPatchRenderer } from "../rubato/RubatoEngineLifecycle.ts";\n' +
      'import { attachRubatoReleaseIpc } from "../updates/RubatoReleaseUpdates.ts";\n',
    ],
    [
      '    window.webContents.on("did-finish-load", () => {',
      '    attachRubatoReleaseIpc(Electron);\n    attachPatchRenderer(window.webContents, applicationUrl);\n',
    ],
  ],
  // "Check for Updates..." in a packaged Rubato asks the release updater.
  'apps/desktop/src/window/DesktopApplicationMenu.ts': [
    [
      'import * as DesktopUpdates from "../updates/DesktopUpdates.ts";',
      'import { checkRubatoReleaseFromMenu, rubatoReleaseUpdater } from "../updates/RubatoReleaseUpdates.ts";\n',
    ],
    [
      '  const disabledReason = yield* updates.disabledReason;',
      '  if (rubatoReleaseUpdater()) {\n' +
        '    const rubatoReleaseWindow = yield* DesktopWindow.DesktopWindow;\n' +
        '    yield* rubatoReleaseWindow.revealOrCreateMain;\n' +
        '    if (yield* Effect.promise(() => checkRubatoReleaseFromMenu(Electron.dialog))) return;\n' +
        '  }\n',
    ],
    [
      'msg`T3 Code ${{ version: updateState.currentVersion }} is currently the newest version available.`',
      'msg`Rubato ${{ version: updateState.currentVersion }} is currently the newest version available.`',
      'replace',
    ],
  ],
  'apps/desktop/src/preload.ts': [
    [
      '  installUpdate: (expectedVersion) =>',
      [
        '  rubatoRelease: {',
        '    getInfo: () => ipcRenderer.invoke("rubato:release:info"),',
        '    restartApp: () => ipcRenderer.invoke("rubato:release:restart"),',
        '    getState: () => ipcRenderer.invoke("rubato:release:get-state"),',
        '    check: () => ipcRenderer.invoke("rubato:release:check"),',
        '    install: () => ipcRenderer.invoke("rubato:release:install"),',
        '    onState: (listener) => {',
        '      const handler = (_event: Electron.IpcRendererEvent, state: unknown) => {',
        '        if (state && typeof state === "object") listener(state as Parameters<typeof listener>[0]);',
        '      };',
        '      ipcRenderer.on("rubato:release:state", handler);',
        '      return () => ipcRenderer.removeListener("rubato:release:state", handler);',
        '    },',
        '  },',
        '',
      ].join('\n'),
    ],
  ],
  'packages/contracts/src/ipc.ts': [
    [
      'export interface DesktopBridge {',
      [
        '/** Rubato: the packaged app\'s release updater (desktop RubatoReleaseUpdater.ts). */',
        'export interface RubatoReleaseState {',
        '  phase:',
        '    | "disabled"',
        '    | "idle"',
        '    | "checking"',
        '    | "up-to-date"',
        '    | "available"',
        '    | "downloading"',
        '    | "downloaded"',
        '    | "installing"',
        '    | "error";',
        '  currentVersion: string;',
        '  platform: string;',
        '  availableVersion: string | null;',
        '  downloadedVersion: string | null;',
        '  downloadPercent: number | null;',
        '  checkedAt: string | null;',
        '  message: string | null;',
        '  errorContext: "check" | "download" | "install" | null;',
        '  notAppliedVersion: string | null;',
        '}',
        '',
      ].join('\n'),
    ],
    [
      '  getAppBranding: () => DesktopAppBranding | null;',
      [
        '  rubatoRelease?: {',
        '    getInfo: () => Promise<{ isPackaged: boolean; version: string }>;',
        '    restartApp: () => Promise<{ accepted: boolean; reason?: string }>;',
        '    /** Null outside a packaged app. */',
        '    getState: () => Promise<RubatoReleaseState | null>;',
        '    check: () => Promise<RubatoReleaseState | null>;',
        '    install: () => Promise<{ accepted: boolean; reason?: string; state: RubatoReleaseState | null }>;',
        '    onState: (listener: (state: RubatoReleaseState) => void) => () => void;',
        '  };',
        '',
      ].join('\n'),
    ],
  ],
  // The sidebar's update button in a packaged Rubato is the release updater's (T3's stays for dev).
  'apps/web/src/components/sidebar/SidebarChrome.tsx': [
    [
      'import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";',
      'import { RubatoSidebarUpdateSlot } from "./RubatoSidebarUpdatePill";\n',
    ],
    [
      '      <SidebarUpdatePill />\n',
      '      <RubatoSidebarUpdateSlot fallback={<SidebarUpdatePill />} />\n',
      'replace',
    ],
  ],
  // T3's "update did not apply" notice reads T3's install record, which a packaged Rubato never
  // writes; Rubato's own notice is on its update button and Settings > About.
  'apps/web/src/AppRoot.tsx': [
    [
      '    if (isElectron) stop.push(startDesktopUpdateLaunchNotice(m));',
      '    if (isElectron && !window.desktopBridge?.rubatoRelease) stop.push(startDesktopUpdateLaunchNotice(m));',
      'replace',
    ],
  ],
};
