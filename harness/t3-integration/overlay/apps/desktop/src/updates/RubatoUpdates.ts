// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalTimers:off globalDate:off -- A plain Electron IPC module (the Rubato updater), outside the Effect runtime.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { RubatoUpdateState } from "@t3tools/contracts";

type Prompt = { type: "info" | "error"; title: string; message: string; detail: string; buttons: string[] };
type Notice = { type: "info" | "error"; message: string; detail?: string };
type ElectronServices = Pick<typeof import("electron"), "ipcMain" | "dialog"> & {
  app?: Partial<Pick<typeof import("electron").app, "isPackaged" | "getLocale">>;
};
type Update = { available: boolean; revision?: string; commits?: number };
// kind: Settings > About runs `rubato restart` through the same one-shot job.
type Result = { token: string; kind?: "update" | "restart"; status: string; pid?: number; message?: string };
const exec = promisify(execFile);
const CHECK_INTERVAL = 4 * 60 * 60_000;
// Prompt answers. The index is the button index; closing without choosing a
// button (Esc, outside click, window closed, app quit) is not a "later".
const UPDATE = 0;
const LATER = 1;
const CLOSED = -1;
// Capture the one-shot handoff before T3 starts its backend. Update-only flags
// must not leak into model tools, terminals, or a future unrelated CLI update.
const restartToken = process.env.RUBATO_GUI_UPDATE_TOKEN;
for (const name of ["RUBATO_GUI_UPDATE", "RUBATO_GUI_UPDATE_TOKEN", "RUBATO_GUI_UPDATE_NODE", "RUBATO_GUI_UPDATE_RELAUNCH"]) {
  delete process.env[name];
}
const home = () => process.env.HOME || process.env.USERPROFILE || homedir();
const directory = () => path.join(home(), ".rubato-pi", "gui-update");
const alive = (pid?: number) => {
  if (!pid || pid < 2) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
};
async function read<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return;
    throw error;
  }
}
async function write(file: string, value: unknown) {
  const temporary = `${file}.${process.pid}.tmp`;
  const fd = await open(temporary, "w", 0o600);
  try { await fd.writeFile(JSON.stringify(value)); } finally { await fd.close(); }
  try { await rename(temporary, file); } finally { await unlink(temporary).catch(() => {}); }
}

// Only fixed actions cross IPC; the renderer never supplies a path or command.
export function createRubatoUpdater(
  window: BrowserWindow,
  options: {
    stateDir: string;
    helper: string;
    message: (prompt: Prompt) => Promise<{ response: number }>;
    // Result of a check the user asked for from the menu. A background check
    // stays silent when there is nothing to update or the check fails.
    notify?: (notice: Notice) => Promise<unknown>;
    /** kind is the running job's; a restart keeps the app usable while it builds. */
    progress?: (value: number, kind?: Result["kind"]) => void;
    check?: () => Promise<Update>;
    launch?: (token: string) => Promise<void>;
    now?: () => number;
    watchMs?: number;
    locale?: () => string;
  },
) {
  const { stateDir, helper } = options;
  const now = options.now ?? Date.now;
  const isKorean = () => /^ko\b/i.test(options.locale?.() ?? "");
  const resultPath = path.join(stateDir, "result.json");
  const seenPath = path.join(stateDir, "seen.json");
  const logPath = path.join(stateDir, "update.log");
  let busy = false;
  let stopped = false;
  let nextCheck = 0;
  let watcher: ReturnType<typeof setInterval> | undefined;
  let watching = false;
  let expectedToken: string | undefined;
  let launchDeadline = 0;
  const progress = (value: number, kind?: Result["kind"]) => {
    if (!window.isDestroyed()) window.setProgressBar(value);
    options.progress?.(value, kind);
  };
  // A prompt on screen already answers a menu request made meanwhile.
  let prompting = false;
  const message = async (prompt: Prompt) => {
    prompting = true;
    try { return await options.message(prompt); } finally { prompting = false; }
  };
  const notify = options.notify ?? (async () => {});
  const check = options.check ?? (async () => {
    try {
      const { stdout } = await exec("/bin/bash", [helper, "check"], { timeout: 25_000, maxBuffer: 128 * 1024 });
      return JSON.parse(stdout) as Update;
    } catch (error) {
      // gui-update.mjs prints the reason (wrong branch, offline, …) as its last line.
      const reason = String((error as { stderr?: unknown }).stderr ?? "").trim().split("\n").at(-1);
      throw new Error(reason || "Could not check for updates.", { cause: error });
    }
  });
  const launch = options.launch ?? (async (token: string) => {
    const log = await open(logPath, "a", 0o600);
    try {
      const child = spawn("/bin/bash", [helper, "run", token, String(process.pid)], {
        detached: true, stdio: ["ignore", log.fd, log.fd],
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      child.unref();
    } finally { await log.close(); }
  });
  const showFailure = async (detail: string, kind: Result["kind"] = "update") => {
    await message({
      type: "error", title: kind === "restart" ? "Rubato Restart" : "Rubato Update",
      message: kind === "restart" ? "The restart did not finish" : "The update did not finish",
      detail, buttons: ["View Log", "OK"],
    });
  };
  const stopWatching = () => {
    clearInterval(watcher);
    watcher = undefined;
    expectedToken = undefined;
    progress(-1);
  };
  const report = async () => {
    if (stopped) return false;
    // Another report owns the job (e.g. a failure prompt is waiting for the
    // user). Checking now would open a second prompt over it.
    if (watching) return true;
    watching = true;
    try {
      const result = await read<Result>(resultPath);
      if (expectedToken && result?.token !== expectedToken) {
        if (now() < launchDeadline) return true;
        stopWatching();
        await showFailure("Could not start the update. Check the log and try again.");
        return false;
      }
      if (!result) { stopWatching(); return false; }
      if (result.status === "running" && alive(result.pid)) {
        progress(2, result.kind);
        return true;
      }
      const seen = await read<{ token: string }>(seenPath);
      stopWatching();
      if (seen?.token !== result.token) {
        if (result.status !== "succeeded") {
          if (result.message) {
            console.warn("Rubato update failure:", result.kind ?? "update", result.message);
          }
          const detail = result.kind === "restart"
            ? (isKorean()
              ? "재시작이 완료되지 않았습니다. 로그를 확인하고 다시 시도하세요."
              : "The restart stopped. Check the log and try again.")
            : (isKorean()
              ? "업데이트가 완료되지 않았습니다. 로그를 확인하고 다시 시도하세요."
              : "The update stopped. Check the log and try again.");
          await showFailure(detail, result.kind);
        }
        if (!stopped) await write(seenPath, { token: result.token });
      }
      return false;
    } finally { watching = false; }
  };
  const watch = () => {
    if (!watcher) {
      watcher = setInterval(() => { void report().catch(console.warn); }, options.watchMs ?? 1000);
      watcher.unref();
    }
  };
  // manual: the user asked from the menu. It skips the check interval and the
  // "later" snooze, and always answers, even when there is nothing to update.
  // A request that lands while another tick holds the lock (e.g. the startup
  // check of a window the menu just opened) is carried into that tick or run
  // right after it, not dropped.
  let manualRequested = false;
  const tick = async (manual = false) => {
    if (manual && !prompting) manualRequested = true;
    if (stopped || busy || window.isDestroyed()) return;
    busy = true;
    try {
      if (await report()) { manualRequested = false; watch(); return; }
      if (!manualRequested && now() < nextCheck) return;
      nextCheck = now() + CHECK_INTERVAL;
      let update: Update;
      try { update = await check(); }
      finally { manual = manualRequested; manualRequested = false; }
      if (stopped) return;
      if (!update.available || !update.revision) {
        if (manual) await notify({ type: "info", message: "Rubato is up to date" }).catch(console.warn);
        return;
      }
      const laterPath = path.join(stateDir, "later.json");
      const postponed = await read<{ revision: string; until: number }>(laterPath);
      if (!manual && postponed?.revision === update.revision && postponed.until > now()) return;
      const answer = await message({
        type: "info", title: "Rubato Update",
        message: "A Rubato update is available",
        detail: `${update.commits ?? 1} new ${(update.commits ?? 1) === 1 ? "change" : "changes"}.\nDownloads in the background while you work, then restarts once current tasks finish.`,
        buttons: ["Update", "Later"],
      });
      if (answer.response !== UPDATE || stopped) {
        if (answer.response === LATER) {
          await write(laterPath, { revision: update.revision, until: now() + 24 * 60 * 60_000 });
        }
        return;
      }
      expectedToken = randomUUID();
      launchDeadline = now() + 15_000;
      progress(2);
      try {
        await launch(expectedToken);
        watch();
      } catch (error) {
        console.warn("Rubato update launch:", error);
        stopWatching();
        await showFailure("Could not start the update. Check the log and try again.");
      }
    } catch (error) {
      // An offline background check is not "up to date", nor a recurring modal.
      console.warn("Rubato update check:", error);
      nextCheck = now() + 15 * 60_000;
      if (manual && !stopped) {
        const raw = error instanceof Error ? error.message : "";
        const detail = /현재 브랜치는|current branch/i.test(raw)
          ? (isKorean()
            ? "현재 브랜치에서는 업데이트를 확인할 수 없습니다."
            : "Cannot check for updates on the current branch.")
          : (isKorean()
            ? "연결을 확인하고 다시 시도하세요."
            : "Check your connection and try again.");
        await notify({ type: "error", message: "Could not check for updates", detail }).catch(console.warn);
      }
    } finally {
      busy = false;
      if (manualRequested && !stopped) void tick();
    }
  };
  const timer = setInterval(() => { void tick(); }, 60_000);
  timer.unref();
  const focus = () => { void tick(); };
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    stopWatching();
    window.removeListener("focus", focus);
  };
  window.on("focus", focus);
  window.once("closed", stop);
  return { tick, stop };
}

let controller: ReturnType<typeof createRubatoUpdater> | undefined;
let state: RubatoUpdateState = { phase: "idle" };
let pending: { id: string; resolve: (answer: { response: number }) => void } | undefined;
const windows = new Map<number, BrowserWindow>();
const applicationUrls = new Map<number, string>();
let registered = false;
let attached = false;
let initializing: Promise<void> | undefined;
const STATE_CHANNEL = "rubato:update:state";
const ACTION_CHANNEL = "rubato:update:action";
const GET_CHANNEL = "rubato:update:get";
// Settings > About's "Update": the same check the app menu runs, so the confirm
// prompt and the run are this updater's, not a second path.
const CHECK_CHANNEL = "rubato:update:check";
function publish(next: RubatoUpdateState) {
  state = next;
  for (const window of windows.values()) {
    if (!window.isDestroyed()) window.webContents.send(STATE_CHANNEL, state);
  }
}
// The app a restart reopened notes its pid at once, before the backend and window are up, so the
// updater (gui-update.mjs) can tell a slow first start from a launch that died.
async function announceLaunch() {
  if (!restartToken || !/^[a-f0-9-]{36}$/.test(restartToken)) return;
  const stateDir = directory();
  const lock = await read<{ token: string }>(path.join(stateDir, "lock.json"));
  if (lock?.token === restartToken)
    await write(path.join(stateDir, `launching-${restartToken}.json`),
      { token: restartToken, pid: process.pid, startedAt: Date.now() });
}
void announceLaunch().catch(console.warn);

async function acknowledgeWindow(window: BrowserWindow) {
  if (window.isDestroyed()) return;
  if (window.webContents.isLoadingMainFrame()) {
    // did-finish-load can fire before isLoadingMainFrame flips to false.
    // Waiting on it again from that callback would miss this load forever.
    window.webContents.once("did-stop-loading", () => { void acknowledgeWindow(window).catch(console.warn); });
    return;
  }
  if (!window.isVisible()) {
    window.once("show", () => { void acknowledgeWindow(window).catch(console.warn); });
    return;
  }
  const stateDir = directory();
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  if (restartToken && /^[a-f0-9-]{36}$/.test(restartToken)) {
    const token = restartToken;
    // The app shell has mounted AND its main window is loaded and visible.
    // A splash, preview or merely live launcher cannot acknowledge readiness.
    const lock = await read<{ token: string }>(path.join(stateDir, "lock.json"));
    if (lock?.token === token) await write(path.join(stateDir, `ready-${token}.json`),
      { token, pid: process.pid, loadedAt: Date.now() });
  }
}

export function authorizedUpdateWindow(event: IpcMainInvokeEvent) {
  const window = windows.get(event.sender.id);
  if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame) throw new Error("Untrusted update sender");
  const expected = new URL(applicationUrls.get(event.sender.id)!);
  const actual = new URL(event.senderFrame.url);
  if (actual.protocol !== expected.protocol || actual.host !== expected.host) throw new Error("Untrusted update origin");
  return window;
}

export function attachRubatoUpdates(window: BrowserWindow, electron: ElectronServices, settingsPath: string, applicationUrl: string) {
  // Packaged builds update through RubatoReleaseUpdater.ts (electron-updater, keepitmello/Rubato).
  if (electron.app?.isPackaged || process.platform !== "darwin" || process.env.VITE_DEV_SERVER_URL) return;
  const windowId = window.webContents.id;
  windows.set(windowId, window);
  applicationUrls.set(windowId, applicationUrl);
  if (!registered) {
    registered = true;
    electron.ipcMain.handle(GET_CHANNEL, async (event) => {
      const sender = authorizedUpdateWindow(event);
      await acknowledgeWindow(sender);
      await initializing;
      return state;
    });
    electron.ipcMain.handle(CHECK_CHANNEL, async (event) => {
      authorizedUpdateWindow(event);
      return checkRubatoUpdatesNow();
    });
    electron.ipcMain.handle(ACTION_CHANNEL, async (event, input: unknown) => {
      authorizedUpdateWindow(event);
      if (!input || typeof input !== "object") throw new Error("Invalid update action");
      const { id, action } = input as { id?: unknown; action?: unknown };
      if (!pending || id !== pending.id) throw new Error("Expired update prompt");
      if (state.phase === "failed" && action === "log") {
        const file = await open(path.join(directory(), "update.log"), "r").catch(() => undefined);
        let log = "No log was recorded.";
        if (file) {
          try {
            const { size } = await file.stat();
            const buffer = Buffer.alloc(Math.min(size, 16_384));
            await file.read(buffer, 0, buffer.length, Math.max(0, size - buffer.length));
            log = buffer.toString("utf8").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
          } finally { await file.close(); }
        }
        publish({ ...state, log });
        return;
      }
      // "dismiss" on an available prompt is a close without a choice: hidden
      // now, asked again on the next check or launch — never a 24h snooze.
      const valid = state.phase === "available" ? ["update", "later", "dismiss"] : ["dismiss"];
      if (typeof action !== "string" || !valid.includes(action)) throw new Error("Invalid update action");
      const request = pending;
      pending = undefined;
      publish({ phase: action === "update" ? "running" : "idle" });
      request.resolve({ response: action === "update" ? UPDATE : action === "later" ? LATER : CLOSED });
    });
  }
  attached = true;
  if (!controller && !initializing) {
    initializing = (async () => {
      const stateDir = directory();
      await mkdir(stateDir, { recursive: true, mode: 0o700 });
      // write-gui-settings.mjs writes the provider wiring to the server
      // settings (userdata/settings.json). desktop-settings.json only holds
      // window state, so reading it left every install without an updater.
      const settings = await read<{ providerInstances?: { rubato?: { config?: { bridgeModule?: string } } } }>(settingsPath);
      const bridge = settings?.providerInstances?.rubato?.config?.bridgeModule;
      if (!bridge || !path.isAbsolute(bridge) || window.isDestroyed()) return;
      controller = createRubatoUpdater(window, {
        stateDir, helper: path.resolve(path.dirname(bridge), "..", "gui-update.sh"),
        locale: () => electron.app?.getLocale?.() ?? "",
        message: (prompt) => new Promise((resolve) => {
          const id = randomUUID();
          pending = { id, resolve };
          publish({ phase: prompt.type === "error" ? "failed" : "available",
            id, message: prompt.message, detail: prompt.detail });
        }),
        notify: async (notice) => {
          if (window.isDestroyed()) return;
          await electron.dialog.showMessageBox(window, {
            type: notice.type, title: "Rubato Update", message: notice.message,
            ...(notice.detail ? { detail: notice.detail } : {}), buttons: ["OK"],
          });
        },
        // A running update shows as running (Settings > About), never as a cover over the app:
        // it builds in the background and restarts once running tool calls finish.
        progress: (value, kind) => {
          if (!pending) publish({ phase: value === 2 && kind !== "restart" ? "running" : "idle" });
        },
      });
      void controller.tick();
    })().catch((error) => { console.warn("Rubato updater:", error); });
  }
  window.once("closed", () => {
    windows.delete(windowId);
    applicationUrls.delete(windowId);
    if (windows.size === 0) {
      controller?.stop();
      controller = undefined;
      initializing = undefined;
      // Quitting or closing the window is not an answer. The next window asks again.
      pending?.resolve({ response: CLOSED });
      pending = undefined;
      state = { phase: "idle" };
    }
  });
}

/** The app menu's "Check for Updates..." goes here once this updater is wired in. */
export function rubatoUpdatesAttached() {
  return attached;
}

/**
 * A check the user asked for. Resolves false when no updater could be set up
 * (no Rubato bridge configured), so the caller can fall back. Never rejects.
 */
export async function checkRubatoUpdatesNow(): Promise<boolean> {
  await initializing;
  if (!controller) return false;
  await controller.tick(true).catch(console.warn);
  return true;
}
