// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- Electron packaged-release updater & restart bridge.
import type * as Electron from "electron";
import { canRestartNow, stopBundledEngine } from "../rubato/RubatoEngineLifecycle.ts";

export interface RubatoUpdateEventSource {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

export const RUBATO_GITHUB_RELEASE_FEED = {
  provider: "github" as const,
  owner: "keepitmello",
  repo: "Rubato",
  releaseType: "release" as const,
};

export const RUBATO_RELEASE_INFO_CHANNEL = "rubato:release:info";
export const RUBATO_RELEASE_RESTART_CHANNEL = "rubato:release:restart";

export interface RubatoReleaseLifecycleHooks {
  canRestartNow?: () => boolean | Promise<boolean> | { ok: boolean; reason?: string } | Promise<{ ok: boolean; reason?: string }>;
  stopBundledEngine?: (options: { drain: boolean }) => Promise<unknown> | unknown;
}

export interface RubatoReleasePrepareResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface RubatoReleaseInfo {
  readonly isPackaged: boolean;
  readonly version: string;
}

export interface RubatoReleaseRestartResult {
  readonly accepted: boolean;
  readonly reason?: string;
}

const DEFAULT_BLOCKED_REASON =
  "Cannot restart Rubato right now because a companion call or active session is in progress.";

let engineDrainedForUpdate = false;
const hookedEventSources = new WeakSet<object>();
let releaseIpcRegistered = false;

export function isPackagedRubatoBuild(app?: Pick<Electron.App, "isPackaged">): boolean {
  return Boolean(app?.isPackaged);
}

async function evaluateCanRestart(
  hooks?: RubatoReleaseLifecycleHooks,
): Promise<{ allowed: boolean; reason?: string }> {
  const check = hooks?.canRestartNow ?? canRestartNow;
  const verdict = await check();
  if (typeof verdict === "boolean") {
    return verdict ? { allowed: true } : { allowed: false, reason: DEFAULT_BLOCKED_REASON };
  }
  if (verdict && typeof verdict === "object" && "ok" in verdict) {
    return verdict.ok
      ? { allowed: true }
      : { allowed: false, reason: verdict.reason || DEFAULT_BLOCKED_REASON };
  }
  return { allowed: true };
}

/**
 * Called immediately before `electronUpdater.quitAndInstall()`.
 * Blocks auto-restart if `canRestartNow()` returns false (e.g. active companion call),
 * and drains/stops the bundled engine cleanly before quitting.
 */
export async function prepareForReleaseUpdateInstall(
  hooks?: RubatoReleaseLifecycleHooks,
): Promise<RubatoReleasePrepareResult> {
  const verdict = await evaluateCanRestart(hooks);
  if (!verdict.allowed) {
    return verdict;
  }
  const stop = hooks?.stopBundledEngine ?? stopBundledEngine;
  await stop({ drain: true });
  engineDrainedForUpdate = true;
  return { allowed: true };
}

/**
 * Safety-net listener for electron-updater's `before-quit-for-update` event so the
 * bundled engine is always drained/stopped even if an install is initiated externally.
 */
export function registerBeforeQuitForUpdateHook(
  updater?: RubatoUpdateEventSource,
  hooks?: RubatoReleaseLifecycleHooks,
): void {
  if (!updater || typeof updater.on !== "function") return;
  if (hookedEventSources.has(updater)) return;
  hookedEventSources.add(updater);
  updater.on("before-quit-for-update", () => {
    if (engineDrainedForUpdate) return;
    const stop = hooks?.stopBundledEngine ?? stopBundledEngine;
    void Promise.resolve(stop({ drain: true })).catch((error) => {
      console.warn("RubatoReleaseUpdates: failed to stop bundled engine on before-quit-for-update:", error);
    });
  });
}

/**
 * Clean app + bundled engine restart for Settings > About 'Restart' in packaged mode.
 * Zero local rebuild checks: drains the bundled engine, then calls app.relaunch() + app.quit().
 */
export async function restartPackagedRubatoApp(
  app: Pick<Electron.App, "isPackaged" | "relaunch" | "quit">,
  hooks?: RubatoReleaseLifecycleHooks,
): Promise<RubatoReleaseRestartResult> {
  if (!app.isPackaged) {
    return { accepted: false, reason: "Packaged restart is only available in packaged builds." };
  }
  const verdict = await evaluateCanRestart(hooks);
  if (!verdict.allowed) {
    return { accepted: false, reason: verdict.reason ?? DEFAULT_BLOCKED_REASON };
  }
  const stop = hooks?.stopBundledEngine ?? stopBundledEngine;
  await stop({ drain: true });
  app.relaunch();
  app.quit();
  return { accepted: true };
}

/**
 * Registers packaged-mode IPC handlers (`rubato:release:info`, `rubato:release:restart`).
 */
export function attachRubatoReleaseIpc(
  electron: Pick<typeof Electron, "app" | "ipcMain">,
  hooks?: RubatoReleaseLifecycleHooks,
): void {
  if (releaseIpcRegistered) return;
  releaseIpcRegistered = true;

  if (electron.app.isPackaged && typeof (electron.app as unknown as Partial<RubatoUpdateEventSource>).on === "function") {
    registerBeforeQuitForUpdateHook(electron.app as unknown as RubatoUpdateEventSource, hooks);
  }

  electron.ipcMain.handle(RUBATO_RELEASE_INFO_CHANNEL, (): RubatoReleaseInfo => ({
    isPackaged: Boolean(electron.app.isPackaged),
    version: electron.app.getVersion(),
  }));

  electron.ipcMain.handle(RUBATO_RELEASE_RESTART_CHANNEL, async (): Promise<RubatoReleaseRestartResult> => {
    return restartPackagedRubatoApp(electron.app, hooks);
  });
}

/** Test helper to reset module-level guards between unit tests. */
export function resetRubatoReleaseUpdateStateForTests(): void {
  engineDrainedForUpdate = false;
  releaseIpcRegistered = false;
}
