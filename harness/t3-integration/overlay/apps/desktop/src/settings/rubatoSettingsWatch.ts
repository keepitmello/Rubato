import { watchFile, unwatchFile } from "node:fs";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { DesktopEnvironment } from "../app/DesktopEnvironment.ts";
import { DesktopClientSettings } from "./DesktopClientSettings.ts";
import { ElectronWindow } from "../electron/ElectronWindow.ts";
import { DesktopSnapShot } from "../snapShot/DesktopSnapShot.ts";
import { applyLanguage } from "../i18n/messages.ts";
import { applyRubatoSidebarMaterial } from "../window/rubatoWindowMaterial.ts";

// Watch the path, not an inode: atomic replacement and symlinked settings
// must keep working after the first update. Never broadcast the file contents.
export function watchSettingsFile(path: string, refresh: () => Promise<void>) {
  let pending = Promise.resolve();
  const changed = () => {
    pending = pending.then(refresh).catch(() => undefined);
  };
  watchFile(path, { interval: 350, persistent: false }, changed);
  return () => unwatchFile(path, changed);
}

export const installSettingsWatch = Effect.gen(function* () {
  const { clientSettingsPath } = yield* DesktopEnvironment;
  const settings = yield* DesktopClientSettings;
  const windows = yield* ElectronWindow;
  const snapShot = yield* DesktopSnapShot;
  const refresh = Effect.gen(function* () {
    const next = Option.getOrElse(yield* settings.get, () => DEFAULT_CLIENT_SETTINGS);
    yield* windows.sendAll("rubato:client-settings-changed");
    applyRubatoSidebarMaterial(next.sidebarMaterial);
    yield* snapShot.configure(next);
    yield* applyLanguage(next.language);
  });
  const services = yield* Effect.context<Effect.Services<typeof refresh>>();
  yield* Effect.acquireRelease(
    // Losing live reload must not prevent a window opening or IPC registration.
    Effect.try(() => watchSettingsFile(clientSettingsPath, () => Effect.runPromiseWith(services)(refresh))).pipe(
      Effect.catch(() => Effect.logWarning("Desktop client settings watch unavailable.").pipe(
        Effect.as(() => undefined),
      )),
    ),
    (stop) => Effect.sync(stop),
  );
});
