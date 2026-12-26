const sharedDev = `      remark-rehype:
        specifier: 'catalog:'
        version: 11.1.2
      unicode-segmenter:
        specifier: 0.17.3
        version: 0.17.3
      unified:
        specifier: 'catalog:'
        version: 11.0.5
      yaml:
        specifier: ^2.9.0
        version: 2.9.0
    devDependencies:
`;
export const clientSettingsOverlays = [
  'apps/server/src/RubatoDesktopSettingsRoute.test.ts',
  'apps/desktop/src/settings/rubatoSettingsWatch.test.ts',
  'packages/shared/src/rubatoClientSettings.ts',
  'apps/desktop/src/settings/rubatoSettingsWatch.ts',
  'apps/desktop/src/settings/rubatoSettingsPersistence.ts',
  'apps/server/src/RubatoDesktopSettingsRoute.ts',
];

export const clientSettingsEdits = {
  'packages/shared/package.json': [
    ['  "exports": {\n', '  "exports": {\n    "./rubatoClientSettings": "./src/rubatoClientSettings.ts",\n', 'replace'],
    ['    "property-information":', '    "proper-lockfile": "4.1.2",\n'],
    ['    "hast-util-to-html":', '    "@types/proper-lockfile": "^4.1.4",\n'],
  ],
  'pnpm-lock.yaml': [
    ['  packages/shared:\n    dependencies:\n', `  packages/shared:
    dependencies:
      proper-lockfile:
        specifier: 4.1.2
        version: 4.1.2
`, 'replace'],
    [sharedDev, `${sharedDev}      '@types/proper-lockfile':
        specifier: ^4.1.4
        version: 4.1.4
`, 'replace'],
  ],
  'apps/server/src/server.ts': [
    ['import { rubatoDeviceRouteLayer }', 'import { rubatoDesktopSettingsRouteLayer } from "./RubatoDesktopSettingsRoute.ts";\n'],
    ['    rubatoDeviceRouteLayer,', '    rubatoDesktopSettingsRouteLayer,\n'],
  ],
  'apps/desktop/src/preload.ts': [
    ['import * as IpcChannels', 'import { desktopSettingsPersistence } from "./settings/rubatoSettingsPersistence.ts";\n'],
    [`  getClientSettings: () => ipcRenderer.invoke(IpcChannels.GET_CLIENT_SETTINGS_CHANNEL),
  setClientSettings: (settings) =>
    ipcRenderer.invoke(IpcChannels.SET_CLIENT_SETTINGS_CHANNEL, settings),`, `  ...desktopSettingsPersistence(
    () => ipcRenderer.invoke(IpcChannels.GET_CLIENT_SETTINGS_CHANNEL),
    (patch) => ipcRenderer.invoke(IpcChannels.SET_CLIENT_SETTINGS_CHANNEL, { patch }),
    (changed) => ipcRenderer.on("rubato:client-settings-changed", changed),
  ),`, 'replace'],
  ],
  'apps/desktop/src/app/DesktopApp.ts': [
    ['import { installDesktopIpcHandlers }', 'import { installSettingsWatch } from "../settings/rubatoSettingsWatch.ts";\n'],
    ['  yield* installDesktopIpcHandlers();', '  yield* installSettingsWatch;\n'],
  ],
  'apps/desktop/src/ipc/methods/clientSettings.ts': [
    ['import { ClientSettingsSchema }', 'import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS }', 'replace'],
    ['    return Option.getOrNull(yield* clientSettings.get);', '    return Option.getOrElse(yield* clientSettings.get, () => DEFAULT_CLIENT_SETTINGS);', 'replace'],
    ['import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS }', `import { patchRubatoClient } from "@t3tools/shared/rubatoClientSettings";
import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
import { isPackagedRubato } from "../../rubato/RubatoEngineLifecycle.ts";
`],
    ['  payload: ClientSettingsSchema,', `  payload: Schema.Union([
    Schema.Struct({ patch: Schema.Record(Schema.String, Schema.Unknown) }),
    ClientSettingsSchema,
  ]),`, 'replace'],
    [`function* (settings) {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
    const tray = yield* DesktopTray.DesktopTray;
    yield* clientSettings.set(settings);
    applyRubatoSidebarMaterial(settings.sidebarMaterial);
    yield* snapShot.configure(settings);
    yield* tray.configure(settings.keepRunningInTray);`, `function* (input) {
    const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
    const tray = yield* DesktopTray.DesktopTray;
    const { clientSettingsPath } = yield* DesktopEnvironment;
    const settings = yield* patchRubatoClient(clientSettingsPath,
      "patch" in input ? input.patch : Schema.encodeSync(ClientSettingsSchema)(input));
    applyRubatoSidebarMaterial(settings.sidebarMaterial);
    yield* snapShot.configure(settings);
    if (!isPackagedRubato()) yield* tray.configure(settings.keepRunningInTray);`, 'replace'],
  ],
};
