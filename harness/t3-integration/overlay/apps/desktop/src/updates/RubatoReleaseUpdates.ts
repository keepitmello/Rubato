// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- Electron packaged-release updater & restart bridge.
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type * as Electron from "electron";
import { autoUpdater } from "electron-updater";
import { canRestartNow, currentRubatoPatch, startBundledEngine, stopBundledEngine } from "../rubato/RubatoEngineLifecycle.ts";
import { watchRemoteRestart, writeRemoteUpdaterState } from "./RubatoRemoteRestart.ts";
import {
  createRubatoReleaseUpdater,
  type InstallRecord,
  type ReleaseUpdaterBackend,
  type RubatoReleaseState,
  type RubatoReleaseUpdater,
  type WindowsFastPatch,
} from "./RubatoReleaseUpdater.ts";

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
export const RUBATO_RELEASE_STATE_CHANNEL = "rubato:release:state";
export const RUBATO_RELEASE_GET_STATE_CHANNEL = "rubato:release:get-state";
export const RUBATO_RELEASE_CHECK_CHANNEL = "rubato:release:check";
export const RUBATO_RELEASE_INSTALL_CHANNEL = "rubato:release:install";
/** userData file naming the release an install meant to start (RubatoReleaseUpdater.ts). */
export const RUBATO_RELEASE_INSTALL_RECORD_FILE = "rubato-release-install.json";

export interface RubatoReleaseLifecycleHooks {
  fastPatch?: Omit<WindowsFastPatch, "relaunch">;
  canRestartNow?: () => boolean | Promise<boolean> | { ok: boolean; reason?: string } | Promise<{ ok: boolean; reason?: string }>;
  stopBundledEngine?: (options: { drain: boolean }) => Promise<unknown> | unknown;
  terminateDetachedWorkers?: () => Promise<unknown> | unknown;
  /** The release updater a restart installs through when it holds a downloaded release. */
  releaseUpdater?: Pick<RubatoReleaseUpdater, "getState" | "install"> | null;
}

/**
 * What T3's side stops before an install and brings back after a failed one: its backends, SSH
 * tunnels and the update markers its servers read. DesktopUpdates registers it
 * (desktop-release-edits.mjs), since only it holds those services.
 */
export interface RubatoReleaseShutdownHook {
  readonly prepare: () => Promise<void>;
  readonly recover: () => Promise<void>;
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
  "Finish your call or running work before restarting Rubato.";

let engineDrainedForUpdate = false;
const hookedEventSources = new WeakSet<object>();
let releaseIpcRegistered = false;
let sharedUpdater: RubatoReleaseUpdater | null = null;
let shutdownHook: RubatoReleaseShutdownHook | null = null;

/** Called by T3's DesktopUpdates.configure in the packaged app. */
export function registerRubatoReleaseShutdown(hook: RubatoReleaseShutdownHook): void {
  shutdownHook = hook;
}

/** The packaged app's release updater; null before the first window or outside a packaged app. */
export function rubatoReleaseUpdater(): RubatoReleaseUpdater | null {
  return sharedUpdater;
}

/** Why T3's own updater stays off in a packaged Rubato (desktop-release-edits.mjs). */
export const RUBATO_RELEASE_OWNS_UPDATES =
  "Rubato installs its own updates (Settings › About, or the sidebar update button).";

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

const sameWindowsPath = (a: string, b: string) => path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();

interface WindowsWorker { ProcessId: number; ExecutablePath: string; CommandLine: string }

/** A packaged worker is argv[1] under our exact runtime, not a marker in
 * another process's prompt. The engine now normally runs on bundled Node. */
export function windowsWorkerPrompt(row: WindowsWorker, exe: string, bundle: string): string | null {
  const win = path.win32;
  if (!win.isAbsolute(bundle) || !row.ExecutablePath || !row.CommandLine) return null;
  const node = win.join(win.dirname(exe), "resources", "engine", "node.exe");
  if (!sameWindowsPath(row.ExecutablePath, exe) && !sameWindowsPath(row.ExecutablePath, node)) return null;
  const argv = row.CommandLine.match(/"[^"]*"|[^\s"]+/g)?.slice(0, 4).map((arg) => arg.replace(/^"|"$/g, ""));
  if (!argv?.[1] || argv[2] !== "--prompt-file" || !argv[3] || !win.isAbsolute(argv[3]) || win.basename(argv[3]) !== "prompt.md") return null;
  const research = win.join(bundle, "engine/pi/rubato-features/media-tools/src/research");
  // Only these two runners implement worker-control.mjs's shutdown protocol.
  if (!["ego-browser-run.mjs", "cua-worker-run.mjs"].some((script) => sameWindowsPath(argv[1]!, win.join(research, script)))) return null;
  return argv[3];
}

async function stopWindowsWorkers(exe: string, self: number): Promise<number> {
  const bundle = process.env.RUBATO_BUNDLE_DIR;
  if (!bundle) return 0;
  // One bounded query, no process-name kills. A forced kill would orphan
  // providers and skip the shared browser lease release (jobs.mjs).
  const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const query = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "(Name='Rubato.exe' OR Name='node.exe') AND CommandLine LIKE '%--prompt-file%'" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`;
  const rows = await new Promise<WindowsWorker[]>((resolve) => {
    execFile(shell, ["-NoProfile", "-NonInteractive", "-Command", query],
      { timeout: 4_000, windowsHide: true, maxBuffer: 256 * 1024 }, (error, output) => {
        if (error || !output.trim()) return resolve([]);
        try { const parsed = JSON.parse(output); resolve(Array.isArray(parsed) ? parsed : [parsed]); }
        catch { resolve([]); }
      });
  });
  const stopped: number[] = [];
  for (const row of rows) {
    const pid = row.ProcessId;
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === self) continue;
    const prompt = windowsWorkerPrompt(row, exe, bundle);
    if (!prompt) continue;
    const dir = path.dirname(prompt);
    try {
      const job = JSON.parse(await readFile(path.join(dir, "job.json"), "utf8"));
      if (job.pid !== pid || typeof job.dir !== "string" || !sameWindowsPath(job.dir, dir) || !isPidAlive(pid)) continue;
      await writeFile(path.join(dir, "worker-stop"), "", { flag: "wx", mode: 0o600 });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") continue; }
    stopped.push(pid);
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && stopped.some(isPidAlive)) await new Promise((resolve) => setTimeout(resolve, 100));
  return stopped.filter((pid) => !isPidAlive(pid)).length;
}

export async function terminateDetachedBundleWorkers(options?: {
  readonly execPath?: string;
  readonly selfPid?: number;
  readonly platform?: NodeJS.Platform;
  readonly isElectron?: boolean;
}): Promise<number> {
  const platform = options?.platform ?? process.platform;
  const isElectron = options?.isElectron ?? Boolean(process.versions?.electron);
  if (!isElectron) return 0;
  const execPath = options?.execPath ?? process.execPath;
  const selfPid = options?.selfPid ?? process.pid;
  if (platform === "win32") return stopWindowsWorkers(execPath, selfPid);
  if (platform !== "darwin") return 0;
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
  const stopped = await stop({ drain: true });
  if (stopped && typeof stopped === "object" && "stopped" in stopped && stopped.stopped === false) {
    throw new Error("The bundled engine is still shutting down.");
  }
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
 * Everything an install stops first: refuses during a call, drains the bundled engine, ends
 * detached workers, then stops T3's backends and tunnels.
 */
export async function prepareFullReleaseInstall(
  hooks?: RubatoReleaseLifecycleHooks,
): Promise<RubatoReleasePrepareResult> {
  const verdict = await prepareForReleaseUpdateInstall(hooks);
  if (!verdict.allowed) return verdict;
  if (shutdownHook) {
    // The updater recovers the engine and backends if preparation throws.
    await shutdownHook.prepare();
  }
  return { allowed: true };
}

/** After an install that left the app running: T3's backends, then the bundled engine. */
export async function recoverFromFailedReleaseInstall(): Promise<void> {
  engineDrainedForUpdate = false;
  if (shutdownHook) {
    await shutdownHook.recover().catch((error) => {
      console.warn("RubatoReleaseUpdates: could not restart T3 backends after a failed install:", error);
    });
  }
  await startBundledEngine().catch((error) => {
    console.warn("RubatoReleaseUpdates: could not restart the bundled engine after a failed install:", error);
  });
}

/**
 * Settings > About's Restart and a phone's restart in a packaged app. With a downloaded release
 * it installs that release and reopens into it (relaunching while Windows installs on quit would
 * race the installer against the old app); otherwise it drains the engine and relaunches.
 */
export async function restartPackagedRubatoApp(
  app: Pick<Electron.App, "isPackaged" | "relaunch" | "quit">,
  hooks?: RubatoReleaseLifecycleHooks,
): Promise<RubatoReleaseRestartResult> {
  if (!app.isPackaged) {
    return { accepted: false, reason: "Packaged restart is only available in packaged builds." };
  }
  const releaser = hooks?.releaseUpdater !== undefined ? hooks.releaseUpdater : sharedUpdater;
  const phase = releaser?.getState().phase;
  if (phase === "installing") return { accepted: false, reason: "The update is already installing." };
  if (releaser && phase === "downloaded") {
    const result = await releaser.install("restart");
    return result.accepted ? { accepted: true } : { accepted: false, reason: result.reason ?? DEFAULT_BLOCKED_REASON };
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

/** The install record beside the app's other data, read by the next launch. */
export function installRecordStore(directory: string) {
  const file = path.join(directory, RUBATO_RELEASE_INSTALL_RECORD_FILE);
  return {
    async read(): Promise<InstallRecord | null> {
      try {
        const value = JSON.parse(await readFile(file, "utf8")) as Partial<InstallRecord>;
        return typeof value.fromVersion === "string" && typeof value.targetVersion === "string"
          ? { fromVersion: value.fromVersion, targetVersion: value.targetVersion }
          : null;
      } catch {
        return null;
      }
    },
    async write(record: InstallRecord): Promise<void> {
      await mkdir(directory, { recursive: true });
      await writeFile(file, JSON.stringify(record));
    },
    async clear(): Promise<void> {
      await rm(file, { force: true });
    },
  };
}

type ReleaseElectron = Pick<typeof Electron, "app" | "ipcMain"> &
  Partial<Pick<typeof Electron, "BrowserWindow" | "autoUpdater" | "dialog">>;

function broadcast(electron: ReleaseElectron, state: RubatoReleaseState) {
  for (const window of electron.BrowserWindow?.getAllWindows() ?? []) {
    if (!window.isDestroyed()) window.webContents.send(RUBATO_RELEASE_STATE_CHANNEL, state);
  }
}

/** Builds the packaged app's updater over electron-updater. */
export function createPackagedReleaseUpdater(
  electron: ReleaseElectron,
  hooks?: RubatoReleaseLifecycleHooks,
  backend: ReleaseUpdaterBackend = autoUpdater as unknown as ReleaseUpdaterBackend,
): RubatoReleaseUpdater {
  const records = installRecordStore(electron.app.getPath("userData"));
  return createRubatoReleaseUpdater({
    updater: backend,
    feed: RUBATO_GITHUB_RELEASE_FEED,
    currentVersion: electron.app.getVersion(),
    ...(hooks?.fastPatch && process.platform === "win32" ? { fastPatch: {
      ...hooks.fastPatch,
      relaunch: () => { electron.app.relaunch(); electron.app.quit(); },
    } } : {}),
    platform: process.platform,
    disabledReason:
      process.platform === "darwin" || process.platform === "win32"
        ? null
        : "Automatic updates are available on macOS and Windows.",
    prepareInstall: () => prepareFullReleaseInstall(hooks),
    recoverInstall: recoverFromFailedReleaseInstall,
    readInstallRecord: records.read,
    writeInstallRecord: records.write,
    clearInstallRecord: records.clear,
    onState: (state) => {
      broadcast(electron, state);
      writeRemoteUpdaterState(state);
    },
    log: (message, detail) => console.log(`[rubato-release] ${message}${detail ? ` ${JSON.stringify(detail)}` : ""}`),
  });
}

/**
 * The app menu's "Check for Updates...": checks, then says what it found and offers the next step.
 * Resolves false outside a packaged app so the caller can fall back.
 */
export async function checkRubatoReleaseFromMenu(
  dialog: Pick<typeof Electron.dialog, "showMessageBox"> | undefined,
): Promise<boolean> {
  const updater = sharedUpdater;
  if (!updater || !dialog) return false;
  const state = await updater.check("menu");
  const show = (options: Electron.MessageBoxOptions) => dialog.showMessageBox(options);
  switch (state.phase) {
    case "up-to-date":
      await show({ type: "info", title: "You're up to date", message: `Rubato ${state.currentVersion} is the newest version.`, buttons: ["OK"] });
      break;
    case "downloading":
    case "available":
      await show({
        type: "info",
        title: "Update downloading",
        message: `Rubato ${state.availableVersion ?? ""} is downloading.`.replace("  ", " "),
        detail: "Restart Rubato from the sidebar update button or Settings › About once it is ready.",
        buttons: ["OK"],
      });
      break;
    case "downloaded": {
      const { response } = await show({
        type: "info",
        title: "Update ready",
        message: `Rubato ${state.downloadedVersion} is ready to install.`,
        detail: "Rubato waits for running work, then restarts into the new version.",
        buttons: ["Restart", "Later"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) {
        const result = await updater.install("menu", state.downloadedVersion);
        if (!result.accepted)
          await show({ type: "warning", title: "Could not install the update", message: result.reason ?? "Try again.", buttons: ["OK"] });
      }
      break;
    }
    case "installing":
      break;
    default:
      await show({
        type: "warning",
        title: "Update check failed",
        message: "Could not check for updates.",
        detail: state.message ?? "Try again later.",
        buttons: ["OK"],
      });
  }
  return true;
}

async function installFromPhone(updater: RubatoReleaseUpdater): Promise<RubatoReleaseRestartResult> {
  const result = await updater.updateNow("phone");
  if (!result.accepted) {
    return { accepted: false, reason: result.reason ?? "The update did not start." };
  }
  // Success quits this process; the next launch records it. If install recovery leaves
  // this process running, tell the watcher to clear the phone's running request.
  return new Promise((resolve) => {
    const settleIfFailed = (state: RubatoReleaseState) => {
      if (state.phase === "installing") return;
      unsubscribe();
      resolve({ accepted: false, reason: state.message ?? "The update did not install." });
    };
    const unsubscribe = updater.subscribe(settleIfFailed);
    settleIfFailed(updater.getState());
  });
}

/**
 * Registers the packaged release updater, its IPC (`rubato:release:*`) and the paired phone's
 * restart and update requests (RubatoRemoteRestart.ts).
 */
export function attachRubatoReleaseIpc(electron: ReleaseElectron, hooks?: RubatoReleaseLifecycleHooks): void {
  if (releaseIpcRegistered) return;
  releaseIpcRegistered = true;

  const packaged = Boolean(electron.app.isPackaged);
  if (packaged) {
    // Both electron-updater installers announce the quit on Electron's native autoUpdater.
    registerBeforeQuitForUpdateHook(electron.autoUpdater as unknown as RubatoUpdateEventSource | undefined, hooks);
    const fastPatch = hooks?.fastPatch ?? currentRubatoPatch()?.fastPatch;
    sharedUpdater = createPackagedReleaseUpdater(electron, fastPatch ? { ...hooks, fastPatch } : hooks);
    sharedUpdater.start();
  }
  const updater = sharedUpdater;

  electron.ipcMain.handle(RUBATO_RELEASE_INFO_CHANNEL, (): RubatoReleaseInfo => ({
    isPackaged: packaged,
    version: updater?.getState().currentVersion ?? electron.app.getVersion(),
  }));
  electron.ipcMain.handle(RUBATO_RELEASE_GET_STATE_CHANNEL, () => updater?.getState() ?? null);
  electron.ipcMain.handle(RUBATO_RELEASE_CHECK_CHANNEL, async () => (updater ? updater.check("manual") : null));
  electron.ipcMain.handle(RUBATO_RELEASE_INSTALL_CHANNEL, async () =>
    updater ? updater.install("manual") : { accepted: false, reason: "Updates install only in the packaged app.", state: null },
  );
  electron.ipcMain.handle(RUBATO_RELEASE_RESTART_CHANNEL, async (): Promise<RubatoReleaseRestartResult> => {
    return restartPackagedRubatoApp(electron.app, hooks);
  });

  // A paired phone's restart or update: the same calls as Settings > About's.
  if (packaged && updater) {
    watchRemoteRestart({
      version: updater.getState().currentVersion,
      restart: () => restartPackagedRubatoApp(electron.app, hooks),
      update: () => installFromPhone(updater),
    });
  }
}

/** Test helper to reset module-level guards between unit tests. */
export function resetRubatoReleaseUpdateStateForTests(): void {
  engineDrainedForUpdate = false;
  releaseIpcRegistered = false;
  sharedUpdater?.stop();
  sharedUpdater = null;
  shutdownHook = null;
}
