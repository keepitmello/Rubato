// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- Plain state machine in Electron main, outside the Effect runtime.
// Rubato: the packaged app's one release updater. It owns electron-updater for keepitmello/Rubato
// and nothing else drives it: T3's DesktopUpdates stays off in a packaged Rubato
// (desktop-release-edits.mjs), and the sidebar button, Settings > About, the app menu and a paired
// phone all call this.
//
// Why it is this small and strict (2026-12-09, four failed installs on macOS):
// - autoDownload stays off. A check never downloads by itself; this module downloads a version
//   at most once, after the check that offered it, and never checks or downloads while installing.
//   T3's install re-checked first, which under autoDownload started a second download; on macOS
//   that made Squirrel delete its unpacked bundle, so ShipIt aborted and the old app reopened.
// - autoInstallOnAppQuit is off on macOS: Squirrel unpacks only when an install starts, so an
//   unpacked bundle can never go stale under a newer download. On Windows it stays on, so quitting
//   the app installs a downloaded release (commit a8e7ec34c).
// - Before quitAndInstall the bundled engine drains (or the install is refused while a call is
//   on), detached workers end, and T3's backends and tunnels stop. A record of the install lets
//   the next launch say when it did not apply.

import { availableParallelism, totalmem } from "node:os";

export type RubatoReleasePhase =
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "installing"
  | "error";

export interface RubatoReleaseState {
  readonly phase: RubatoReleasePhase;
  readonly currentVersion: string;
  readonly platform: string;
  /** The newest release the last check offered. */
  readonly availableVersion: string | null;
  /** The release downloaded and ready to install. */
  readonly downloadedVersion: string | null;
  readonly downloadPercent: number | null;
  readonly checkedAt: string | null;
  /** The error, a refusal, or why updates are off. */
  readonly message: string | null;
  readonly errorContext: "check" | "download" | "install" | null;
  /** A release the last install meant to start, while this launch is still older. */
  readonly notAppliedVersion: string | null;
}

export interface RubatoReleaseInstallResult {
  readonly accepted: boolean;
  readonly reason?: string;
  readonly state: RubatoReleaseState;
}

export interface RubatoReleasePrepareResult {
  readonly allowed: boolean;
  readonly reason?: string;
}

/** The part of electron-updater's AppUpdater this module uses. */
export interface ReleaseUpdaterBackend {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  setFeedURL(options: unknown): void;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

export interface InstallRecord {
  readonly fromVersion: string;
  readonly targetVersion: string;
}

export interface WindowsFastPatch {
  readonly effectiveVersion: string;
  readonly prepare: (version: string) => Promise<{ eligible: false; reason: string } |
    { eligible: true; activate: () => Promise<void> }>;
  readonly relaunch: () => void;
}

export interface RubatoReleaseUpdaterDeps {
  readonly fastPatch?: WindowsFastPatch;
  readonly updater: ReleaseUpdaterBackend;
  readonly feed: unknown;
  readonly currentVersion: string;
  readonly platform: NodeJS.Platform | string;
  /** Null when updates run; otherwise why not (shown as phase "disabled"). */
  readonly disabledReason?: string | null;
  /** Refuses during a call; otherwise drains the engine and stops workers, backends and tunnels. */
  readonly prepareInstall: () => Promise<RubatoReleasePrepareResult>;
  /** Brings back what prepareInstall stopped, after an install that did not quit the app. */
  readonly recoverInstall: () => Promise<void>;
  readonly readInstallRecord: () => Promise<InstallRecord | null>;
  readonly writeInstallRecord: (record: InstallRecord) => Promise<void>;
  readonly clearInstallRecord: () => Promise<void>;
  readonly onState?: (state: RubatoReleaseState) => void;
  readonly log?: (message: string, detail?: Record<string, unknown>) => void;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => { cancel(): void };
  readonly startupDelayMs?: number;
  readonly pollIntervalMs?: number;
  /** How long macOS may take to unpack the update before the install counts as failed. */
  readonly macInstallTimeoutMs?: number;
}

export const RUBATO_RELEASE_STARTUP_DELAY_MS = 45_000;
// Discovery immediately starts a download. On small Windows machines wait
// until both cold startup and the initial retirement pass have settled.
export function releaseStartupDelay(platform: string, cores = availableParallelism(), memory = totalmem()): number {
  return platform === "win32" && (cores <= 4 || memory <= 8 * 1024 ** 3) ? 5 * 60_000 : RUBATO_RELEASE_STARTUP_DELAY_MS;
}
export const RUBATO_RELEASE_POLL_INTERVAL_MS = 4 * 60 * 60_000;
export const RUBATO_RELEASE_MAC_INSTALL_TIMEOUT_MS = 5 * 60_000;

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;

/** Semver order of two release versions; prereleases sort before their release. */
export function compareReleaseVersions(a: string, b: string): number {
  const left = VERSION.exec(a.trim());
  const right = VERSION.exec(b.trim());
  if (!left || !right) return a === b ? 0 : a < b ? -1 : 1;
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(left[index]) - Number(right[index]);
    if (difference !== 0) return Math.sign(difference);
  }
  const leftPre = left[4];
  const rightPre = right[4];
  if (leftPre === rightPre) return 0;
  if (leftPre === undefined) return 1;
  if (rightPre === undefined) return -1;
  return leftPre < rightPre ? -1 : 1;
}

function versionOf(info: unknown): string | null {
  const version = (info as { version?: unknown } | null | undefined)?.version;
  return typeof version === "string" && version.length > 0 ? version : null;
}

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  // One line, no URLs or credentials from the feed request.
  return (text.split(/\r?\n/, 1)[0] ?? "")
    .replace(/\b(?:https?|file):\/\/[^\s"'<>]+/gi, "[URL]")
    .replace(/\b(?:Bearer|Basic|token)\s+[^\s,;]+/gi, "[credential]")
    .slice(0, 300);
}

export const NOT_APPLIED_MESSAGE = (target: string, current: string) =>
  `Rubato ${target} did not install; this app is still ${current}. Try the update again.`;

export function createRubatoReleaseUpdater(deps: RubatoReleaseUpdaterDeps) {
  const updater = deps.updater;
  const log = deps.log ?? (() => {});
  const now = deps.now ?? Date.now;
  const setTimer =
    deps.setTimer ??
    ((callback: () => void, ms: number) => {
      const timer = setTimeout(callback, ms);
      (timer as { unref?: () => void }).unref?.();
      return { cancel: () => clearTimeout(timer) };
    });
  const isMac = deps.platform === "darwin";
  const enabled = !deps.disabledReason;
  const fastPatch = deps.platform === "win32" ? deps.fastPatch : undefined;
  const activeVersion = fastPatch && compareReleaseVersions(fastPatch.effectiveVersion, deps.currentVersion) > 0
    ? fastPatch.effectiveVersion : deps.currentVersion;
  let readyPatch: { version: string; activate: () => Promise<void> } | undefined;
  const installerOnly = new Set<string>();

  let state: RubatoReleaseState = {
    phase: enabled ? "idle" : "disabled",
    currentVersion: activeVersion,
    platform: deps.platform,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: null,
    message: enabled ? null : (deps.disabledReason ?? null),
    errorContext: null,
    notAppliedVersion: null,
  };
  const listeners = new Set<(state: RubatoReleaseState) => void>();
  if (deps.onState) listeners.add(deps.onState);

  let started = false;
  let checking: Promise<RubatoReleaseState> | null = null;
  let downloading: Promise<void> | null = null;
  let downloadingVersion: string | null = null;
  let installing = false;
  // Set the moment an install fails, before its recovery finishes.
  let installFailure: Promise<void> | null = null;
  let installTimer: { cancel(): void } | null = null;
  let pollTimer: { cancel(): void } | null = null;
  // Versions whose download finished or is running: each downloads once.
  const downloadedOnce = new Set<string>();

  function set(patch: Partial<RubatoReleaseState>): RubatoReleaseState {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (error) {
        log("state listener failed", { error: messageOf(error) });
      }
    }
    return state;
  }

  const checkedAt = () => new Date(now()).toISOString();
  const isNewer = (version: string | null) =>
    version !== null && compareReleaseVersions(version, activeVersion) > 0;

  // ---------------------------------------------------------------- electron-updater events

  function onUpdateAvailable(info: unknown) {
    const version = versionOf(info);
    if (installing || !isNewer(version)) return;
    if (state.downloadedVersion && version && compareReleaseVersions(version, state.downloadedVersion) < 0) return;
    log("update available", { version });
    if (state.downloadedVersion === version) {
      set({ availableVersion: version, phase: "downloaded", checkedAt: checkedAt(), message: null, errorContext: null });
      return;
    }
    if (state.phase === "downloading") {
      set({ availableVersion: version });
      return;
    }
    set({ availableVersion: version, phase: "available", checkedAt: checkedAt(), message: null, errorContext: null });
  }

  function onUpdateNotAvailable() {
    if (installing || state.phase === "downloading") return;
    set(
      state.downloadedVersion !== null
        ? { phase: "downloaded", checkedAt: checkedAt(), message: null, errorContext: null }
        : { phase: "up-to-date", availableVersion: null, checkedAt: checkedAt(), message: null, errorContext: null },
    );
  }

  function onDownloadProgress(progress: unknown) {
    const percent = (progress as { percent?: unknown } | null)?.percent;
    if (state.phase !== "downloading" || typeof percent !== "number" || !Number.isFinite(percent)) return;
    const rounded = Math.max(0, Math.min(100, Math.floor(percent)));
    if (rounded !== state.downloadPercent) set({ downloadPercent: rounded });
  }

  function onUpdateDownloaded(info: unknown) {
    if (fastPatch && (!downloadingVersion || (versionOf(info) ?? downloadingVersion) !== downloadingVersion)) return;
    const version = versionOf(info) ?? downloadingVersion;
    if (version === null || !isNewer(version)) return;
    if (state.downloadedVersion !== null && compareReleaseVersions(version, state.downloadedVersion) < 0) return;
    downloadedOnce.add(version);
    log("update downloaded", { version });
    if (installing) {
      set({ downloadedVersion: version });
      return;
    }
    set({ downloadedVersion: version, availableVersion: version, phase: "downloaded", downloadPercent: null, message: null, errorContext: null });
  }

  function onError(error: unknown) {
    const message = messageOf(error);
    log("updater error", { message, phase: state.phase });
    if (installing) {
      void failInstall(message || "The update could not be installed.");
      return;
    }
    // Check and download failures are reported by their own promises.
  }

  // ---------------------------------------------------------------- actions

  function start() {
    if (started) return;
    started = true;
    if (!enabled) return;
    updater.autoDownload = false;
    // electron-updater compares with the shell version, which may be older than this launch.
    // Arm its quit hook only for an installer we explicitly requested above the effective version.
    if (fastPatch) updater.autoInstallOnAppQuit = false;
    else updater.autoInstallOnAppQuit = !isMac;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    updater.setFeedURL(deps.feed);
    updater.on("update-available", onUpdateAvailable);
    updater.on("update-not-available", onUpdateNotAvailable);
    updater.on("download-progress", onDownloadProgress);
    updater.on("update-downloaded", onUpdateDownloaded);
    updater.on("error", onError);
    void readNotApplied();
    const schedule = (ms: number, reason: string) => {
      pollTimer = setTimer(() => {
        void check(reason).finally(() => schedule(deps.pollIntervalMs ?? RUBATO_RELEASE_POLL_INTERVAL_MS, "poll"));
      }, ms);
    };
    schedule(deps.startupDelayMs ?? releaseStartupDelay(deps.platform), "startup");
  }

  async function readNotApplied() {
    try {
      const record = await deps.readInstallRecord();
      if (!record) return;
      await deps.clearInstallRecord();
      if (compareReleaseVersions(activeVersion, record.targetVersion) < 0) {
        log("the last update did not apply", { target: record.targetVersion, current: activeVersion });
        set({ notAppliedVersion: record.targetVersion, message: NOT_APPLIED_MESSAGE(record.targetVersion, activeVersion) });
      }
    } catch (error) {
      log("could not read the install record", { error: messageOf(error) });
    }
  }

  /** One check at a time; a check never downloads by itself, and none runs while downloading or installing. */
  function check(reason: string): Promise<RubatoReleaseState> {
    if (!enabled || installing) return Promise.resolve(state);
    if (checking) return checking;
    if (downloading) return downloading.then(() => state);
    const run = async () => {
      const offered = state.phase === "downloaded";
      if (!offered) set({ phase: "checking", message: state.notAppliedVersion ? state.message : null, errorContext: null });
      log("checking for updates", { reason });
      try {
        await updater.checkForUpdates();
      } catch (error) {
        if (installing) return state;
        const message = `Could not check for updates: ${messageOf(error)}`;
        return set(
          offered
            ? { phase: "downloaded", errorContext: "check", message, checkedAt: checkedAt() }
            : { phase: "error", errorContext: "check", message, checkedAt: checkedAt() },
        );
      }
      if (installing) return state;
      // A check with no event (an older electron-updater, or a stubbed one) found nothing.
      if (state.phase === "checking") set({ phase: "up-to-date", checkedAt: checkedAt() });
      const target = state.availableVersion;
      if (target !== null && isNewer(target) && target !== state.downloadedVersion) {
        await download(target);
      }
      return state;
    };
    checking = run().finally(() => {
      checking = null;
    });
    return checking;
  }

  /** Downloads `version` once. Only a check that offered it calls this. */
  function download(version: string): Promise<void> {
    if (downloading) return downloading;
    if (installing || downloadedOnce.has(version)) return Promise.resolve();
    downloadingVersion = version;
    downloadedOnce.add(version);
    set({ phase: "downloading", downloadPercent: 0, message: null, errorContext: null });
    log("downloading update", { version });
    downloading = (async () => {
      try {
        if (fastPatch && !installerOnly.has(version)) {
          try {
            const patch = await fastPatch.prepare(version);
            if (patch.eligible) {
              updater.autoInstallOnAppQuit = false;
              readyPatch = { version, activate: patch.activate };
              onUpdateDownloaded({ version });
              return;
            }
            log("fast patch unavailable", { version, reason: patch.reason });
          } catch { log("fast patch failed", { version }); }
        }
        if (fastPatch) updater.autoInstallOnAppQuit = true;
        await updater.downloadUpdate();
        readyPatch = undefined;
        // update-downloaded normally said so already.
        if (state.downloadedVersion !== version && !installing) onUpdateDownloaded({ version });
      } catch (error) {
        if (fastPatch && (readyPatch || !state.downloadedVersion)) updater.autoInstallOnAppQuit = false;
        // A failed version may download again on the next check.
        downloadedOnce.delete(version);
        if (installing) return;
        const message = `Could not download Rubato ${version}: ${messageOf(error)}`;
        set(
          state.downloadedVersion !== null
            ? { phase: "downloaded", downloadPercent: null, message }
            : { phase: "error", errorContext: "download", downloadPercent: null, message },
        );
      }
    })().finally(() => {
      downloading = null;
      downloadingVersion = null;
    });
    return downloading;
  }

  function failInstall(message: string): Promise<void> {
    if (!installing) return Promise.resolve();
    installFailure ??= recoverFailedInstall(message).finally(() => {
      installFailure = null;
    });
    return installFailure;
  }

  async function recoverFailedInstall(message: string) {
    installTimer?.cancel();
    installTimer = null;
    log("install failed", { message });
    try {
      await deps.clearInstallRecord();
    } catch {}
    try {
      await deps.recoverInstall();
    } catch (error) {
      log("install recovery failed", { error: messageOf(error) });
    }
    installing = false;
    set({ phase: state.downloadedVersion ? "downloaded" : "error", errorContext: "install", message });
  }

  /**
   * Installs the downloaded release and reopens into it. Never checks or downloads first.
   * Refused while another install runs, with nothing downloaded, or while a call is on.
   */
  async function install(source: string): Promise<RubatoReleaseInstallResult> {
    if (!enabled) return { accepted: false, reason: state.message ?? "Updates are off.", state };
    if (installing) return { accepted: false, reason: "The update is already installing.", state };
    const target = state.downloadedVersion;
    if (state.phase !== "downloaded" || target === null) {
      return {
        accepted: false,
        reason: state.phase === "downloading" ? "The update is still downloading." : "No downloaded update to install.",
        state,
      };
    }
    if (checking) {
      // The cached release stays clickable during a feed check. Let its events settle before
      // draining the engine: a feed error is not an installer error.
      await checking;
      if (state.downloadedVersion !== target) {
        return { accepted: false, reason: "The ready release changed. Review it before installing.", state };
      }
      return install(source);
    }
    // The poll keeps running: a check while installing returns at once, and after a refused or
    // failed install the next poll finds the release again.
    installing = true;
    set({ phase: "installing", message: null, errorContext: null, notAppliedVersion: null });
    log("installing update", { version: target, source });
    let prepared: RubatoReleasePrepareResult;
    try {
      prepared = await deps.prepareInstall();
    } catch (error) {
      prepared = { allowed: false, reason: `Could not get ready to install: ${messageOf(error)}` };
      try {
        await deps.recoverInstall();
      } catch {}
    }
    if (!prepared.allowed) {
      installing = false;
      const reason = prepared.reason ?? "Rubato cannot restart right now.";
      set({ phase: "downloaded", message: reason, errorContext: "install" });
      return { accepted: false, reason, state };
    }
    try {
      await deps.writeInstallRecord({ fromVersion: activeVersion, targetVersion: target });
    } catch (error) {
      log("could not record the install", { error: messageOf(error) });
    }
    if (isMac) {
      // Squirrel.Mac unpacks now and only then quits; an app still here after this failed.
      installTimer = setTimer(() => {
        void failInstall("macOS did not finish preparing the update. Try again.");
      }, deps.macInstallTimeoutMs ?? RUBATO_RELEASE_MAC_INSTALL_TIMEOUT_MS);
    }
    if (fastPatch && readyPatch?.version === target) {
      updater.autoInstallOnAppQuit = false;
      try {
        await readyPatch.activate();
      } catch {
        // Nothing was committed. Restore the drained engine before fetching the full installer.
        readyPatch = undefined;
        installerOnly.add(target);
        downloadedOnce.delete(target);
        set({ downloadedVersion: null });
        await failInstall("The staged update could not be activated.");
        await check("installer-fallback");
        if (state.downloadedVersion === target) return install(source);
        return { accepted: false, reason: state.message ?? "The installer is not ready.", state };
      }
      try { fastPatch.relaunch(); }
      catch { await failInstall("The update is staged. Restart Rubato to finish installing."); }
      return { accepted: installing, state };
    }
    try {
      updater.quitAndInstall(true, true);
    } catch (error) {
      await failInstall(`The update could not be installed: ${messageOf(error)}`);
    }
    // quitAndInstall threw, or reported an error synchronously (Windows: no installer file).
    if (installFailure) await installFailure;
    if (!installing) {
      return { accepted: false, reason: state.message ?? "The update could not be installed.", state };
    }
    return { accepted: true, state };
  }

  /**
   * A paired phone's update: check, download what it offers, then install. Resolves when the
   * install started (the app then quits) or with the reason it did not.
   */
  async function updateNow(source: string): Promise<RubatoReleaseInstallResult> {
    if (!enabled) return { accepted: false, reason: state.message ?? "Updates are off.", state };
    if (installing) return { accepted: false, reason: "The update is already installing.", state };
    const checked = await check(source);
    // A local restart may use a cached installer, but the phone asked for the release it just saw.
    if (checked.errorContext === "check") return { accepted: false, reason: checked.message ?? "The update check failed.", state: checked };
    if (downloading) await downloading;
    // A version the last download failed on gets one more try here.
    const offered = state.availableVersion;
    if (offered !== null && isNewer(offered) && state.downloadedVersion !== offered) {
      await download(offered);
      // A failed newer download leaves the previous release ready for a manual install.
      // The phone requested the newest release, not a restart into that older one.
      if (state.downloadedVersion !== offered) {
        return { accepted: false, reason: state.message ?? "The requested update is not ready.", state };
      }
    }
    if (state.phase === "downloaded") return install(source);
    if (state.phase === "up-to-date")
      return { accepted: false, reason: `Rubato ${activeVersion} is the newest version.`, state };
    return { accepted: false, reason: state.message ?? "The update is not ready.", state };
  }

  return {
    start,
    check,
    install,
    updateNow,
    getState: () => state,
    isInstalling: () => installing,
    subscribe(listener: (state: RubatoReleaseState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop() {
      pollTimer?.cancel();
      installTimer?.cancel();
    },
  };
}

export type RubatoReleaseUpdater = ReturnType<typeof createRubatoReleaseUpdater>;
