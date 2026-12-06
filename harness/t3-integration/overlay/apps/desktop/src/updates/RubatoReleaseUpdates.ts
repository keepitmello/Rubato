// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- Electron packaged-release updater & restart bridge.
import { execFile } from "node:child_process";
import type * as Electron from "electron";
import { autoUpdater } from "electron-updater";
import { canRestartNow, stopBundledEngine } from "../rubato/RubatoEngineLifecycle.ts";
import { watchRemoteRestart } from "./RubatoRemoteRestart.ts";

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
  terminateDetachedWorkers?: () => Promise<unknown> | unknown;
  /** Whether electron-updater holds a downloaded release. */
  updateDownloaded?: () => boolean;
  /** Quits into the downloaded release and reopens it. */
  installDownloadedUpdate?: () => void;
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
// Set by electron-updater's update-downloaded, including a download cached by an earlier run.
let updateDownloaded = false;

export function isPackagedRubatoBuild(app?: Pick<Electron.App, "isPackaged">): boolean {
  return Boolean(app?.isPackaged);
}


const DETACHED_WORKER_MARKERS = [
  "ego-browser-run.mjs",
  "cua-worker-run.mjs",
  "gemini-task-run.mjs",
] as const;

export interface DetachedWorkerProcess {
  readonly pid: number;
  readonly pgid: number;
}

/**
 * Parses `ps -axo pid=,ppid=,pgid=,command=` output to find detached background research/browser/CUA
 * workers (and their direct child `pi` processes) executing from our own packaged app binary.
 * Without terminating these before Squirrel's ShipIt runs on macOS, LaunchServices still sees
 * `app.rubato.t3` as running and blocks the bundle replacement.
 */
export function findDetachedBundleWorkers(
  psOutput: string,
  execPath: string,
  selfPid: number,
): ReadonlyArray<DetachedWorkerProcess> {
  const rows: Array<{ pid: number; ppid: number; pgid: number; command: string }> = [];
  for (const rawLine of psOutput.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(rawLine);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const pgid = Number(match[3]);
    const command = match[4] ?? "";
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === selfPid) continue;
    rows.push({ pid, ppid, pgid, command });
  }
  const wrapperPids = new Set<number>();
  const matched = new Map<number, DetachedWorkerProcess>();
  for (const row of rows) {
    const isOurBinary = Boolean(execPath) && row.command.includes(execPath);
    const isWorkerScript = DETACHED_WORKER_MARKERS.some((marker) => row.command.includes(marker));
    if (isOurBinary && isWorkerScript) {
      wrapperPids.add(row.pid);
      matched.set(row.pid, { pid: row.pid, pgid: row.pgid });
    }
  }
  for (const row of rows) {
    if (wrapperPids.has(row.ppid) && !matched.has(row.pid)) {
      matched.set(row.pid, { pid: row.pid, pgid: row.pgid });
    }
  }
  return [...matched.values()];
}

function readProcessTable(): Promise<string> {
  return new Promise((resolve) => {
    execFile("ps", ["-axo", "pid=,ppid=,pgid=,command="], { timeout: 2_000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? "" : String(stdout ?? ""));
    });
  });
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export async function terminateDetachedBundleWorkers(options?: {
  readonly execPath?: string;
  readonly selfPid?: number;
  readonly platform?: NodeJS.Platform;
  readonly isElectron?: boolean;
}): Promise<number> {
  const platform = options?.platform ?? process.platform;
  const isElectron = options?.isElectron ?? Boolean(process.versions?.electron);
  if (platform !== "darwin" || !isElectron) return 0;
  const execPath = options?.execPath ?? process.execPath;
  const selfPid = options?.selfPid ?? process.pid;
  const psOutput = await readProcessTable();
  const targets = findDetachedBundleWorkers(psOutput, execPath, selfPid);
  if (targets.length === 0) return 0;

  const sendSignal = (signal: NodeJS.Signals) => {
    const signaledGroups = new Set<number>();
    for (const target of targets) {
      if (target.pgid > 1 && target.pgid !== selfPid && !signaledGroups.has(target.pgid)) {
        signaledGroups.add(target.pgid);
        try { process.kill(-target.pgid, signal); } catch { /* group gone */ }
      }
      try { process.kill(target.pid, signal); } catch { /* process gone */ }
    }
  };

  sendSignal("SIGTERM");
  const deadline = Date.now() + 600;
  while (Date.now() < deadline && targets.some((t) => isPidAlive(t.pid))) {
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  if (targets.some((t) => isPidAlive(t.pid))) {
    sendSignal("SIGKILL");
  }
  return targets.length;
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
  const terminateWorkers = hooks?.terminateDetachedWorkers ?? terminateDetachedBundleWorkers;
  await Promise.resolve(terminateWorkers()).catch((error) => {
    console.warn("RubatoReleaseUpdates: failed to terminate detached bundle workers:", error);
  });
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
    const terminateWorkers = hooks?.terminateDetachedWorkers ?? terminateDetachedBundleWorkers;
    void Promise.resolve(stop({ drain: true }))
      .then(() => terminateWorkers())
      .catch((error) => {
        console.warn("RubatoReleaseUpdates: failed to stop bundled engine on before-quit-for-update:", error);
      });
  });
}

/**
 * Clean app + bundled engine restart for Settings > About 'Restart' in packaged mode.
 * Zero local rebuild checks: drains the bundled engine, then installs a downloaded release and
 * reopens into it, or else calls app.relaunch() + app.quit(). Relaunching while install-on-quit
 * runs would race the Windows installer against the old app.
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
  if ((hooks?.updateDownloaded ?? (() => updateDownloaded))()) {
    const terminateWorkers = hooks?.terminateDetachedWorkers ?? terminateDetachedBundleWorkers;
    await Promise.resolve(terminateWorkers()).catch((error) => {
      console.warn("RubatoReleaseUpdates: failed to terminate detached bundle workers:", error);
    });
    engineDrainedForUpdate = true;
    (hooks?.installDownloadedUpdate ?? (() => autoUpdater.quitAndInstall(true, true)))();
    return { accepted: true };
  }
  app.relaunch();
  app.quit();
  return { accepted: true };
}

/**
 * Registers packaged-mode IPC handlers (`rubato:release:info`, `rubato:release:restart`) and the
 * paired phone's restart request.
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
  if (electron.app.isPackaged) autoUpdater.on("update-downloaded", () => { updateDownloaded = true; });

  electron.ipcMain.handle(RUBATO_RELEASE_INFO_CHANNEL, (): RubatoReleaseInfo => ({
    isPackaged: Boolean(electron.app.isPackaged),
    version: electron.app.getVersion(),
  }));

  electron.ipcMain.handle(RUBATO_RELEASE_RESTART_CHANNEL, async (): Promise<RubatoReleaseRestartResult> => {
    return restartPackagedRubatoApp(electron.app, hooks);
  });

  // A paired phone's restart (RubatoRemoteRestart.ts): the same restart as Settings > About's.
  if (electron.app.isPackaged) {
    watchRemoteRestart({ restart: () => restartPackagedRubatoApp(electron.app, hooks) });
  }
}

/** Test helper to reset module-level guards between unit tests. */
export function resetRubatoReleaseUpdateStateForTests(): void {
  engineDrainedForUpdate = false;
  releaseIpcRegistered = false;
  updateDownloaded = false;
}
