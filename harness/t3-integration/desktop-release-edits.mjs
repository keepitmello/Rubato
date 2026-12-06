// Packaged desktop release overlay edits for standard electron-updater (keepitmello/Rubato)
// and clean packaged restart. Exported cleanly so integration into apply.mjs is a 2-line hook:
//
//   import { desktopReleaseEdits, desktopReleaseOverlays } from './desktop-release-edits.mjs';
//   // merge desktopReleaseOverlays into overlays and desktopReleaseEdits into edits

export const desktopReleaseOverlays = [
  'apps/desktop/src/updates/RubatoReleaseUpdates.ts',
  'apps/desktop/src/updates/RubatoRemoteRestart.ts',
];

// Pin hash for new upstream targets not yet in upstream.json (at commit 1b59ab3b4be76d6e07592c164071d5e231dbfbf8).
export const desktopReleaseTargetHashes = {
  'apps/desktop/src/updates/DesktopUpdates.ts':
    '83537c2f0dc362b74db55c719583a4d1aea89d43212ad7b494e87a4a9cee8945',
};

export const desktopReleaseEdits = {
  'apps/desktop/src/updates/DesktopUpdates.ts': [
    [
      'import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";',
      'import { isPackagedRubato } from "../rubato/RubatoEngineLifecycle.ts";\n' +
        'import {\n' +
        '  prepareForReleaseUpdateInstall,\n' +
        '  RUBATO_GITHUB_RELEASE_FEED,\n' +
        '} from "./RubatoReleaseUpdates.ts";\n',
    ],
    [
      '          // Stop pooled backends and SSH tunnels before quitAndInstall can outrun their scope finalizers.\n',
      '          const rubatoPrepared = yield* Effect.promise(() => prepareForReleaseUpdateInstall());\n' +
        '          if (!rubatoPrepared.allowed) {\n' +
        '            yield* recoverFailedInstall(rubatoPrepared.reason ?? "Cannot restart right now.");\n' +
        '            return { accepted: false, completed: false, failed: true };\n' +
        '          }\n',
    ],
    [
      '      } else if (policy.feedUrl !== undefined) {\n' +
        '        // The administrator\'s mirror replaces the GitHub feed baked into app-update.yml.\n' +
        '        yield* electronUpdater.setFeedURL({\n' +
        '          provider: "generic",\n' +
        '          url: policy.feedUrl,\n' +
        '        } as ElectronUpdater.ElectronUpdaterFeedUrl);\n' +
        '      }\n',
      '      } else if (policy.feedUrl !== undefined) {\n' +
        '        // The administrator\'s mirror replaces the GitHub feed baked into app-update.yml.\n' +
        '        yield* electronUpdater.setFeedURL({\n' +
        '          provider: "generic",\n' +
        '          url: policy.feedUrl,\n' +
        '        } as ElectronUpdater.ElectronUpdaterFeedUrl);\n' +
        '      } else if (environment.isPackaged && Option.isNone(appUpdateYmlConfig)) {\n' +
        '        yield* electronUpdater.setFeedURL(\n' +
        '          RUBATO_GITHUB_RELEASE_FEED as unknown as ElectronUpdater.ElectronUpdaterFeedUrl,\n' +
        '        );\n' +
        '      }\n',
      'replace',
    ],
    [
      '      yield* electronUpdater.setAutoDownload(false);\n',
      '      yield* electronUpdater.setAutoDownload(environment.isPackaged);\n',
      'replace',
    ],
    [
      // T3 installs only from its update button; quitting a Windows app then reopened the old version.
      '      yield* electronUpdater.setAutoInstallOnAppQuit(false);\n',
      '      yield* electronUpdater.setAutoInstallOnAppQuit(environment.isPackaged);\n',
      'replace',
    ],
    [
      '    yield* Effect.sleep(AUTO_UPDATE_STARTUP_DELAY).pipe(\n',
      '    yield* Effect.sleep("electron" in process.versions && isPackagedRubato() ? "45 seconds" : AUTO_UPDATE_STARTUP_DELAY).pipe(\n',
      'replace',
    ],
  ],
  'apps/desktop/src/window/DesktopWindow.ts': [
    [
      'import * as ElectronApp from "../electron/ElectronApp.ts";',
      'import { attachRubatoReleaseIpc } from "../updates/RubatoReleaseUpdates.ts";\n',
    ],
    [
      '    window.webContents.on("did-finish-load", () => {',
      '    attachRubatoReleaseIpc(Electron);\n',
    ],
  ],
  'apps/desktop/src/window/DesktopApplicationMenu.ts': [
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
        '  },',
        '',
      ].join('\n'),
    ],
  ],
  'packages/contracts/src/ipc.ts': [
    [
      '  installUpdate: (expectedVersion?: string) => Promise<DesktopUpdateActionResult>;',
      [
        '  rubatoRelease?: {',
        '    getInfo: () => Promise<{ isPackaged: boolean; version: string }>;',
        '    restartApp: () => Promise<{ accepted: boolean; reason?: string }>;',
        '  };',
        '',
      ].join('\n'),
    ],
  ],
};
