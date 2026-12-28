// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- native watch lifetimes are scoped by installSettingsWatch.
import { statSync, watch, type BigIntStats, type FSWatcher } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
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
  let closed = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  const watches = new Map<string, FSWatcher>();
  const fingerprint = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  const identity = () => stat(path, { bigint: true }).then(fingerprint, () => "");
  // Capture the baseline before returning. An asynchronous initial stat can
  // observe the caller's first write and then suppress its notification.
  let previous = "";
  try { previous = fingerprint(statSync(path, { bigint: true })); } catch { /* not created yet */ }
  function changed() {
    if (closed) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      pending = pending.then(async () => {
        if (closed) return;
        await bind();
        const next = await identity();
        if (closed || next === previous) return;
        await refresh();
        previous = next;
      }).catch(() => undefined);
    }, 75);
    debounce.unref();
  }
  function retry() {
    if (closed || fallback) return;
    fallback = setTimeout(() => { fallback = undefined; changed(); }, 30_000);
    fallback.unref();
  }
  function follow(file: string) {
    if (closed || watches.has(file)) return;
    try {
      const watcher = watch(dirname(file), { persistent: false }, (_, name) => {
        if (!name || name === basename(file)) changed();
      });
      watcher.on("error", () => { watcher.close(); watches.delete(file); retry(); });
      watches.set(file, watcher);
    } catch { retry(); }
  }
  async function bind() {
    follow(path);
    const target = await realpath(path).catch(() => undefined);
    if (closed) return;
    if (target) follow(target);
    else retry(); // A broken link can acquire its target outside the watched directory.
    for (const [file, watcher] of watches) {
      if (file !== path && file !== target) { watcher.close(); watches.delete(file); }
    }
  }
  pending = bind().then(async () => {
    // A symlink target can change before its parent watcher is installed.
    if (await identity() !== previous) changed();
  });
  return () => {
    closed = true;
    clearTimeout(debounce); clearTimeout(fallback);
    for (const watcher of watches.values()) watcher.close();
  };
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
