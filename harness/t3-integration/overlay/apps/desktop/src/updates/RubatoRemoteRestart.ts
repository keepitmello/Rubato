// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- A plain file watch in Electron main, outside the Effect runtime.
// A paired phone restarts or updates a packaged Rubato through files, because the server that hears
// the phone runs as this app's child and cannot quit it. The server (src/app/service.mjs restart-app,
// update-app) writes request.json with the kind; this app takes it, writes result.json "running"
// with its pid, and restarts (RubatoReleaseUpdates.ts restartPackagedRubatoApp) or updates
// (RubatoReleaseUpdater.ts updateNow). The app that comes up next finds that "running" from a pid
// that is gone and marks it "succeeded" (an update only when this app is the release it went to),
// which the phone reads as done. updater.json carries the updater's live state for update-status.
import { watch } from "node:fs";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export type RemoteAppCommandKind = "restart" | "update";

export interface RemoteRestartRequest {
  readonly token: string;
  readonly requestedAt: string;
  /** Absent in requests from servers before updates moved here: a restart. */
  readonly kind?: RemoteAppCommandKind;
}

export interface RemoteRestartResult {
  readonly token: string;
  readonly kind: RemoteAppCommandKind;
  readonly status: "running" | "succeeded" | "failed";
  readonly message: string | null;
  readonly pid: number;
  readonly at: string;
  /** The release the app ran when it took the request. */
  readonly fromVersion?: string | null;
}

/** A request older than this was left by an app that never took it; the phone gave up on it. */
export const REMOTE_RESTART_REQUEST_MAX_AGE_MS = 60_000;
const POLL_MS = 1_500;
// Recover missed directory notifications well before a phone's request expires.
const WATCH_SAFETY_POLL_MS = 15_000;
export const REMOTE_UPDATER_STATE_FILE = "updater.json";

/** Same place as service.mjs remoteRestartDirectory: the server inherits this app's environment. */
export function remoteRestartDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.HOME || env.USERPROFILE || homedir(), ".rubato-pi", "app-restart");
}

function alive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 2) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${process.pid}.tmp`;
  const handle = await open(temporary, "w", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
  } finally {
    await handle.close();
  }
  await rename(temporary, file);
}

/** Whether `current` is a later release than `from`: an update that applied. */
function isNewerRelease(current: string, from: string): boolean {
  const parse = (value: string) => (/^v?(\d+)\.(\d+)\.(\d+)/.exec(value) ?? []).slice(1, 4).map(Number);
  const a = parse(current);
  const b = parse(from);
  if (a.length !== 3 || b.length !== 3) return current !== from;
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index]! > b[index]!;
  return false;
}

interface RemoteStateOptions { readonly directory?: string; readonly pid?: number; readonly now?: () => number }

/** One writer owns the temporary name. Phase changes bypass the progress
 * timer; an older queued percentage can never overwrite a terminal state. */
export function createRemoteStateWriter(write = writeJson, intervalMs = 1_000) {
  let tail = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let progress: (() => void) | undefined;
  let lastFile: string | undefined;
  let downloading = false;
  const publish = (state: { readonly phase?: string }, options: RemoteStateOptions = {}) => {
    const directory = options.directory ?? remoteRestartDirectory();
    const file = path.join(directory, REMOTE_UPDATER_STATE_FILE);
    const value = { state, pid: options.pid ?? process.pid, at: new Date((options.now ?? Date.now)()).toISOString() };
    const enqueue = () => {
      tail = tail.then(async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await write(file, value);
      }).catch((error) => console.warn("RubatoRemoteRestart: could not write the updater state:", error));
    };
    if (state.phase === "downloading" && downloading && lastFile === file) {
      progress = enqueue;
      timer ??= setTimeout(() => {
        timer = undefined;
        progress?.();
        progress = undefined;
      }, intervalMs);
      timer.unref?.();
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    progress = undefined;
    lastFile = file;
    downloading = state.phase === "downloading";
    enqueue();
  };
  return { publish, settled: () => tail };
}

const remoteState = createRemoteStateWriter();
export const writeRemoteUpdaterState = remoteState.publish;

export function watchRemoteRestart(options: {
  readonly restart: () => Promise<{ readonly accepted: boolean; readonly reason?: string }>;
  /** Check, download and install the newest release; absent where the app cannot update itself. */
  readonly update?: () => Promise<{ readonly accepted: boolean; readonly reason?: string }>;
  /** This app's release, to tell an update that applied from one that reopened the old app. */
  readonly version?: string;
  readonly directory?: string;
  readonly pid?: number;
  readonly alive?: (pid: number) => boolean;
  readonly now?: () => number;
  readonly intervalMs?: number;
}) {
  const directory = options.directory ?? remoteRestartDirectory();
  const pid = options.pid ?? process.pid;
  const isAlive = options.alive ?? alive;
  const now = options.now ?? Date.now;
  const requestPath = path.join(directory, "request.json");
  const resultPath = path.join(directory, "result.json");
  let polling = false;
  let requestDuringPoll = false;
  let stopped = false;
  const result = (
    token: string,
    kind: RemoteAppCommandKind,
    status: RemoteRestartResult["status"],
    message: string | null = null,
  ) =>
    writeJson(resultPath, {
      token, kind, status, message, pid, at: new Date(now()).toISOString(), fromVersion: options.version ?? null,
    } satisfies RemoteRestartResult);

  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      // The restart or update this app came up from: its "running" came from an app that is gone now.
      const last = await readJson<RemoteRestartResult>(resultPath);
      if (last?.status === "running" && last.pid !== pid && !isAlive(last.pid)) {
        const kind = last.kind === "update" ? "update" : "restart";
        const notApplied =
          kind === "update" && options.version && last.fromVersion && !isNewerRelease(options.version, last.fromVersion);
        await writeJson(resultPath, {
          ...last,
          kind,
          status: notApplied ? "failed" : "succeeded",
          message: notApplied ? `The update did not apply; Rubato reopened on ${options.version}.` : null,
          at: new Date(now()).toISOString(),
        } satisfies RemoteRestartResult);
      }
      const request = await readJson<RemoteRestartRequest>(requestPath);
      if (!request) return;
      // Taking the file is the claim: a second app instance or poll cannot take it again.
      try {
        await unlink(requestPath);
      } catch {
        return;
      }
      const requestedAt = Date.parse(request.requestedAt);
      if (typeof request.token !== "string" || !(now() - requestedAt <= REMOTE_RESTART_REQUEST_MAX_AGE_MS)) return;
      const kind: RemoteAppCommandKind = request.kind === "update" ? "update" : "restart";
      await result(request.token, kind, "running");
      const run = kind === "update" ? options.update : options.restart;
      let answer: { readonly accepted: boolean; readonly reason?: string };
      try {
        answer = run ? await run() : { accepted: false, reason: "This Rubato app cannot update itself." };
      } catch (error) {
        answer = { accepted: false, reason: error instanceof Error ? error.message : String(error) };
      }
      // Once the phone sees the accepted request, its phase is already visible.
      if (kind === "update") await remoteState.settled();
      if (!answer.accepted)
        await result(request.token, kind, "failed", answer.reason ?? (kind === "update" ? "Rubato did not update." : "Rubato did not restart."));
    } catch (error) {
      console.warn("RubatoRemoteRestart: could not read the phone's request:", error);
    } finally {
      polling = false;
      if (requestDuringPoll && !stopped) {
        requestDuringPoll = false;
        void poll();
      }
    }
  }

  let watcher: ReturnType<typeof watch> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const startTimer = (ms: number) => {
    if (timer) clearInterval(timer);
    if (stopped) return;
    timer = setInterval(() => void poll(), options.intervalMs ?? ms);
    timer.unref?.();
  };

  const ready = mkdir(directory, { recursive: true, mode: 0o700 }).then(async () => {
    if (stopped) return;
    try {
      // The server publishes each complete request by renaming it into this directory.
      watcher = watch(directory, { persistent: false }, (_event, name) => {
        if (stopped || (name !== null && name !== "request.json")) return;
        if (polling) requestDuringPoll = true;
        else void poll();
      });
      watcher.on("error", () => {
        watcher?.close();
        startTimer(POLL_MS);
      });
      startTimer(WATCH_SAFETY_POLL_MS);
    } catch {
      startTimer(POLL_MS);
    }
    await poll();
  }, () => startTimer(POLL_MS));
  return { ready, poll, stop: () => {
    stopped = true;
    watcher?.close();
    if (timer) clearInterval(timer);
  } };
}
