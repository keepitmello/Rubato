// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalConsole:off -- A plain Electron-side helper, outside the Effect runtime.
// The window a Windows build shows on its first launch after an install or update, while
// RubatoBundleUnpack.ts unpacks the runtime: "Rubato 0.1.44 업데이트를 마무리하는 중…", a thin
// accent bar and the file count, and Try again / Close if it fails. Every later launch finds the
// runtime ready and never opens it. The page is RubatoUpdateSplashView.ts.
//
// The app runs this inside its startup after Electron is ready and before any other window. On
// Windows the app quits when its last window closes (DesktopLifecycle `window-all-closed`), so this
// window is never closed before the main window exists: when the unpack is done it says "Opening
// Rubato…" and goes away once another window has been created and shown.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Electron from "electron";

import {
  prepareArchivedBundle,
  type ArchivedBundleManifest,
  type BundleArchiveError,
  type UnpackProgress,
  type UnpackUi,
} from "./RubatoBundleUnpack.ts";
import {
  errorState,
  renderUpdateSplashHtml,
  SPLASH_ACTION_SCHEME,
  SPLASH_CANVAS,
  SPLASH_HEIGHT,
  SPLASH_WIDTH,
  splashLangFromLocale,
  splashUpdateScript,
  workingState,
  type SplashContext,
  type SplashState,
} from "./RubatoUpdateSplashView.ts";

/** The parts of a BrowserWindow the splash uses. */
export interface SplashWindow {
  readonly webContents: {
    on(event: "will-navigate", listener: (event: { preventDefault(): void }, url: string) => void): unknown;
    once(event: "did-finish-load", listener: () => void): unknown;
    setWindowOpenHandler(handler: () => { action: "deny" }): void;
    executeJavaScript(code: string): Promise<unknown>;
  };
  on(event: "close", listener: (event: { preventDefault(): void }) => void): unknown;
  once(event: "ready-to-show" | "show", listener: () => void): unknown;
  loadURL(url: string): Promise<void>;
  show(): void;
  hide(): void;
  destroy(): void;
  isDestroyed(): boolean;
  isVisible(): boolean;
}

export interface SplashElectron {
  readonly app: {
    on(event: "browser-window-created", listener: (event: unknown, window: SplashWindow) => void): unknown;
    on(event: "before-quit", listener: () => void): unknown;
    removeListener(event: "browser-window-created", listener: (event: unknown, window: SplashWindow) => void): unknown;
    removeListener(event: "before-quit", listener: () => void): unknown;
  };
  readonly createWindow: (options: Electron.BrowserWindowConstructorOptions) => SplashWindow;
  readonly shouldUseDarkColors: () => boolean;
}

export interface SplashOptions {
  readonly context: SplashContext;
  /** Bytes the runtime takes unpacked, for the disk-space message. */
  readonly neededBytes?: number | null;
  /** After "Opening Rubato…", how long to wait for the main window before hiding anyway. */
  readonly dismissAfterMs?: number;
  readonly log?: (line: string) => void;
}

/** Opens the window and returns the hooks the unpack drives (RubatoBundleUnpack.ts UnpackUi). */
export function createUpdateSplashUi(electron: SplashElectron, options: SplashOptions): UnpackUi & { readonly window: SplashWindow } {
  const { context } = options;
  const log = options.log ?? (() => {});
  let state: SplashState = workingState(context, { phase: "starting" });
  let loaded = false;
  let sending = false;
  let dirty = false;
  let allowClose = false;
  let dismissed = false;
  let choose: ((choice: "retry" | "close") => void) | null = null;
  let dismissTimer: ReturnType<typeof setTimeout> | null = null;

  const window = electron.createWindow({
    width: SPLASH_WIDTH,
    height: SPLASH_HEIGHT,
    useContentSize: true,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: true,
    fullscreenable: false,
    center: true,
    title: "Rubato",
    backgroundColor: electron.shouldUseDarkColors() ? SPLASH_CANVAS.dark : SPLASH_CANVAS.light,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, spellcheck: false },
  });

  const push = () => {
    if (!loaded || window.isDestroyed()) { dirty = true; return; }
    if (sending) { dirty = true; return; }
    sending = true;
    dirty = false;
    void window.webContents.executeJavaScript(splashUpdateScript(state)).catch(() => {}).finally(() => {
      sending = false;
      if (dirty) push();
    });
  };
  const set = (next: SplashState) => { state = next; push(); };

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (!url.startsWith(SPLASH_ACTION_SCHEME) || !choose) return;
    const action = url.slice(SPLASH_ACTION_SCHEME.length);
    if (action === "retry" || action === "close") { const resolve = choose; choose = null; resolve(action); }
  });
  window.webContents.once("did-finish-load", () => { loaded = true; push(); });
  // Alt+F4 while working would leave the app with nothing on screen; after a failure it is Close.
  window.on("close", (event) => {
    if (allowClose) return;
    event.preventDefault();
    if (choose) { const resolve = choose; choose = null; resolve("close"); }
  });
  window.once("ready-to-show", () => { if (!dismissed && !window.isDestroyed()) window.show(); });
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(renderUpdateSplashHtml(context.lang, state))}`)
    .catch((error: unknown) => log(`rubato update window: ${String(error)}`));

  const destroy = () => {
    electron.app.removeListener("browser-window-created", onWindow);
    electron.app.removeListener("before-quit", onQuit);
    if (dismissTimer) clearTimeout(dismissTimer);
    allowClose = true;
    if (!window.isDestroyed()) window.destroy();
  };
  // Another window exists from here on, so destroying this one cannot be the app's last window closing.
  const onWindow = (_event: unknown, other: SplashWindow) => {
    if (other === window || !dismissed) return;
    let gone = false;
    const go = () => { if (!gone) { gone = true; destroy(); } };
    other.once("show", go);
    setTimeout(go, 15_000).unref?.();
  };
  const onQuit = () => destroy();
  electron.app.on("browser-window-created", onWindow);
  electron.app.on("before-quit", onQuit);

  return {
    window,
    progress(progress: UnpackProgress) {
      if (dismissed) return;
      set(workingState(context, progress));
    },
    fail(error: BundleArchiveError) {
      // The code (EPERM, ENOSPC, ZSTD_error_...) says enough there; the full message goes to the log.
      const code = (error.cause as { code?: unknown } | undefined)?.code;
      set(errorState(context, { kind: error.kind, detail: typeof code === "string" ? code : error.message, neededBytes: options.neededBytes ?? null }));
      if (!window.isDestroyed() && !window.isVisible() && loaded) window.show();
      return new Promise<"retry" | "close">((resolve) => {
        choose = (choice) => {
          if (choice === "retry") set(workingState(context, { phase: "starting" }));
          resolve(choice);
        };
      });
    },
    done() {
      if (dismissed) return;
      dismissed = true;
      set(workingState(context, { phase: "opening" }));
      // Hidden, not closed, if the main window never comes (a hidden window keeps the app open).
      dismissTimer = setTimeout(() => { if (!window.isDestroyed()) window.hide(); }, options.dismissAfterMs ?? 90_000);
      dismissTimer.unref?.();
    },
  };
}

/** Whether a packaged Rubato already ran for this account (syncBundledAssets' receipt in runtime-paths.mjs). */
export function hasRunPackagedRubatoBefore(home: string = NodeOS.homedir()): boolean {
  return NodeFS.existsSync(NodePath.join(home, ".rubato-pi", "bundle", "installed.json"));
}

const electronSplash = (): SplashElectron => ({
  app: Electron.app as unknown as SplashElectron["app"],
  createWindow: (options) => new Electron.BrowserWindow(options) as unknown as SplashWindow,
  shouldUseDarkColors: () => Electron.nativeTheme.shouldUseDarkColors,
});

/**
 * The app's step before its runtime is resolved (bundled-runtime-edits.mjs): a Windows build's
 * archive is unpacked (with this window) or found ready, and RUBATO_BUNDLE_DIR points at it.
 * Resolves false when the person chose Close after a failure; the app is quitting then.
 */
export async function prepareRubatoBundleForApp(): Promise<boolean> {
  const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
  const result = await prepareArchivedBundle({
    env: process.env,
    resourcesPath: (process as { resourcesPath?: string }).resourcesPath,
    log,
    createUi: (manifest: ArchivedBundleManifest) => createUpdateSplashUi(electronSplash(), {
      context: { lang: splashLangFromLocale(Electron.app.getLocale()), version: manifest.version, isUpdate: hasRunPackagedRubatoBefore() },
      neededBytes: manifest.unpackedBytes,
      log,
    }),
  });
  if (result.status !== "closed") return true;
  Electron.app.quit();
  return false;
}
