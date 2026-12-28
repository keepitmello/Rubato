// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalConsole:off -- A plain Electron-side helper, outside the Effect runtime.
// Closing Rubato's window does not quit Rubato. The companion, the nightly dream, scheduled tasks
// and the phone's remote hub live in the engine the app owns (RubatoEngineLifecycle.ts), so the
// window hides and a menu bar (macOS) or system tray (Windows) icon stays with Open Rubato, Check
// for Updates and Quit Rubato. Quitting — from that menu, Cmd-Q, or an update installing — closes
// the window for real.
import { mkdirSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { access, readdir, readFile, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { homedir } from "node:os";
import * as NodePath from "node:path";
import type * as ElectronModule from "electron";

import { findBundleDir } from "./RubatoEngineLifecycle.ts";

export interface RubatoTrayLabels {
  readonly tooltip: string;
  readonly open: string;
  readonly checkForUpdates: string;
  readonly stop: string;
  readonly unavailable: string;
  readonly quit: string;
}

export const RUBATO_TRAY_LABELS: { readonly en: RubatoTrayLabels; readonly ko: RubatoTrayLabels } = {
  en: { stop: "Stop desktop control", unavailable: "Shortcut unavailable", tooltip: "Rubato", open: "Open Rubato", checkForUpdates: "Check for Updates…", quit: "Quit Rubato" },
  ko: { stop: "컴퓨터 제어 중지하기", unavailable: "단축키 사용 불가", tooltip: "Rubato", open: "Rubato 열기", checkForUpdates: "업데이트 확인하기…", quit: "Rubato 종료하기" },
};

/** The parts of a BrowserWindow residency touches. */
export interface ResidentWindow {
  on(event: "close", listener: (event: { preventDefault(): void }) => void): unknown;
  hide(): void;
  show(): void;
  focus(): void;
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
}

export interface RubatoTrayElectron {
  readonly app: Partial<Pick<ElectronModule.App, "getLocale">> & Pick<ElectronModule.App, "on" | "quit" | "emit" | "focus"> & { readonly dock?: { show(): unknown } | undefined };
  readonly globalShortcut?: Pick<typeof ElectronModule.globalShortcut, "register" | "unregister">;
  readonly Tray: new (image: ElectronModule.NativeImage) => Pick<ElectronModule.Tray, "setToolTip" | "setContextMenu" | "on" | "destroy" | "popUpContextMenu">;
  readonly Menu: Pick<typeof ElectronModule.Menu, "buildFromTemplate">;
  readonly nativeImage: Pick<typeof ElectronModule.nativeImage, "createFromPath">;
  readonly autoUpdater?: { on(event: "before-quit-for-update", listener: () => void): unknown } | undefined;
}

export interface RubatoResidencyOptions {
  readonly platform: NodeJS.Platform;
  /** A template image on macOS (black and clear, `...Template.png`), the app icon on Windows. */
  readonly iconPath: string;
  readonly desktopRegistry?: string;
  readonly reconcileOrphan?: ReconcileOrphan;
  readonly labels?: RubatoTrayLabels;
  readonly checkForUpdates: () => void;
}

/**
 * The tray icon in the bundle: a template image on macOS (drawn in the menu bar's own colour),
 * the app icon elsewhere.
 */
export function rubatoTrayIconPath(platform: NodeJS.Platform, bundleDir: string | null =
  findBundleDir(process.env, (process as { resourcesPath?: string }).resourcesPath)): string {
  const assets = NodePath.join(bundleDir ?? "", "harness", "t3-integration", "assets");
  if (platform === "darwin") return NodePath.join(assets, "tray", "rubatoTrayTemplate.png");
  return NodePath.join(assets, platform === "win32" ? "Rubato.ico" : "Rubato.png");
}

let updateCheck: () => void = () => {};
/** What the tray's Check for Updates runs: the app's updater sets it (bundled-runtime-edits.mjs). */
export function setRubatoUpdateCheck(check: () => void): void { updateCheck = check; }
export function runRubatoUpdateCheck(): void { updateCheck(); }

let quitting = false;
/** Whether the app is quitting for real, so a closing window may close. */
export const rubatoQuitting = (): boolean => quitting;
/** Called by anything that quits on purpose before it closes windows (an update install, a relaunch). */
export function markRubatoQuitting(): void { quitting = true; }
/** Tests only. */
export function resetRubatoQuittingForTest(): void { quitting = false; }

/** A window close is a hide unless the app is quitting. */
export function shouldHideOnClose(isQuitting: boolean): boolean {
  return !isQuitting;
}

/** Hides the window on close instead of closing it, unless the app is quitting. */
export function attachHideOnClose(window: ResidentWindow, isQuitting: () => boolean = rubatoQuitting): void {
  window.on("close", (event) => {
    if (!shouldHideOnClose(isQuitting())) return;
    event.preventDefault();
    window.hide();
  });
}

export interface RubatoResidency {
  readonly reveal: () => void;
  readonly destroy: () => void;
}

type ReconcileOrphan = (root: string, session: string, stop: boolean, worker: { pid: number; born: string }) => Promise<boolean>;

const reconcileOrphan: ReconcileOrphan = async (...args) => {
  const bundle = findBundleDir(process.env, (process as { resourcesPath?: string }).resourcesPath);
  if (!bundle) throw new Error("Desktop runtime not found");
  const file = NodePath.join(bundle, "harness/pi-runtime/features/media-tools/src/research/desktop-process.mjs");
  const runtime = await import(/* @vite-ignore */ pathToFileURL(file).href) as { reconcileDesktopOrphan: ReconcileOrphan };
  return runtime.reconcileDesktopOrphan(...args);
};

// Workers publish one atomic, content-free record per run. File events are the
// fast path; a periodic rescan recovers missed events and reaps crashed owners.
function monitorDesktop(root: string, shortcuts: NonNullable<RubatoTrayElectron["globalShortcut"]>,
  render: (count: number, accelerator: string, stop: () => void) => void, reconcile: ReconcileOrphan) {
  const checking = new Set<string>();
  const interrupted = new Set<string>();
  const accelerator = process.env.RUBATO_DESKTOP_STOP_SHORTCUT?.trim() || "CommandOrControl+Shift+.";
  mkdirSync(root, { recursive: true, mode: 0o700 });
  let registered = false;
  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let scanning = false;
  let dirty = false;
  let mailboxes: string[] = [];
  const active = async () => {
    const names: string[] = [];
    for (const file of await readdir(root, { withFileTypes: true })) {
      if (disposed) break;
      if (!file.isFile() || !/^rubato-[0-9a-f]{32}\.json$/.test(file.name)) continue;
      const path = NodePath.join(root, file.name);
      try {
        const { pid, born } = JSON.parse(await readFile(path, "utf8"));
        if (!Number.isSafeInteger(pid) || pid <= 0) continue;
        const mailbox = path.slice(0, -5) + ".stop";
        if (typeof born === "string") {
          // Never block registration on a slow process-table lookup. A dead worker can own a live provider.
          if (!checking.has(path)) {
            checking.add(path);
            void access(mailbox).then(() => true, () => false)
              .then(stop => reconcile(NodePath.dirname(root), file.name.slice(0, -5), stop, { pid, born }))
              .then(async live => {
                if (live || disposed) return;
                await rm(path, { force: true });
                await rm(mailbox, { force: true });
                refresh();
              }).catch(() => { /* keep Stop available and retry on the next scan */ })
              .finally(() => {
                checking.delete(path);
                if (interrupted.delete(path)) refresh();
              });
          }
        } else process.kill(pid, 0);
        names.push(mailbox);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") await rm(path, { force: true }).catch(() => {});
      }
    }
    return names;
  };
  function sendStop(paths: string[]) {
    for (const path of paths) {
      try { writeFileSync(path, "", { flag: "wx", mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") console.warn("Desktop stop request failed"); }
    }
  }
  function stop() {
    const sent = new Set(mailboxes);
    for (const path of checking) interrupted.add(path);
    sendStop(mailboxes);
    // Also catch jobs registered just before the shortcut, before fs.watch delivered the event.
    void active().then(paths => sendStop(paths.filter(path => !sent.has(path)))).catch(() => {}).finally(refresh);
  }
  async function scan() {
    try {
      do {
        dirty = false;
        const next = await active();
        if (disposed) return;
        const changed = next.length !== mailboxes.length;
        mailboxes = next;
        if (!changed) continue;
        if (next.length && !registered) {
          try { registered = shortcuts.register(accelerator, stop); } catch { registered = false; }
        } else if (!next.length && registered) {
          shortcuts.unregister(accelerator);
          registered = false;
        }
        render(next.length, registered ? accelerator : "", stop);
      } while (dirty && !disposed);
    } catch { /* Keep the last known shortcuts on transient registry errors. */ }
    finally {
      scanning = false;
      if (!disposed && (mailboxes.length || !watcher)) {
        timer = setTimeout(refresh, watcher ? 5000 : 2000);
        timer.unref();
      }
    }
  }
  function refresh() {
    if (disposed) return;
    if (scanning) { dirty = true; return; }
    clearTimeout(timer);
    scanning = true;
    if (!watcher) {
      try {
        watcher = watch(root, refresh);
        watcher.on("error", () => { watcher?.close(); watcher = undefined; refresh(); });
      } catch { /* Fall back until the registry can be watched. */ }
    }
    void scan();
  }
  render(0, "", stop);
  refresh();
  return () => {
    disposed = true;
    watcher?.close();
    clearTimeout(timer);
    if (registered) shortcuts.unregister(accelerator);
  };
}

let tray: Pick<ElectronModule.Tray, "destroy"> | null = null;
let current: ResidentWindow | null = null;

/**
 * Hide-on-close for `window`, and the one tray icon for the app (made on the first call; a window
 * made later, say after the backend restarted, takes the icon's Open over).
 */
export function attachRubatoResidency(
  window: ResidentWindow,
  electron: RubatoTrayElectron,
  options: RubatoResidencyOptions,
): RubatoResidency {
  current = window;
  attachHideOnClose(window);
  const reveal = () => {
    const target = current;
    if (target && !target.isDestroyed()) {
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      if (options.platform === "darwin") {
        electron.app.dock?.show();
        electron.app.focus({ steal: true });
      }
      return;
    }
    // No window left: the app's own activate handler makes one once the backend is ready.
    electron.app.emit("activate");
  };
  if (!tray) {
    electron.app.on("before-quit", () => { quitting = true; });
    electron.autoUpdater?.on("before-quit-for-update", () => { quitting = true; });
    const labels = options.labels ?? RUBATO_TRAY_LABELS[/^ko\b/i.test(electron.app.getLocale?.() ?? "") ? "ko" : "en"];
    const icon = new electron.Tray(electron.nativeImage.createFromPath(options.iconPath));
    const render = (count: number, accelerator: string, stop: () => void) => {
      const action = labels.stop + " (" + count + ")";
      icon.setToolTip(count ? labels.tooltip + " · " + action : labels.tooltip);
      const items: ElectronModule.MenuItemConstructorOptions[] = [{ label: labels.open, click: reveal }];
      if (count) items.push({ label: action + " · " + (accelerator || labels.unavailable), click: stop });
      items.push(
        { label: labels.checkForUpdates, click: () => options.checkForUpdates() },
        { type: "separator" },
        { label: labels.quit, click: () => { quitting = true; electron.app.quit(); } },
      );
      icon.setContextMenu(electron.Menu.buildFromTemplate(items));
    };
    const registry = options.desktopRegistry ?? NodePath.join(homedir(), ".rubato", "desktop-workers");
    const dispose = electron.globalShortcut ? monitorDesktop(registry, electron.globalShortcut, render, options.reconcileOrphan ?? reconcileOrphan) : undefined;
    if (!dispose) render(0, "", () => {});
    electron.app.on("will-quit", () => tray?.destroy());
    // A Windows tray icon opens the app on a click; its menu is the right click.
    if (options.platform === "win32") icon.on("click", () => reveal());
    tray = { destroy() { dispose?.(); icon.destroy(); tray = null; } };
  }
  return {
    reveal,
    destroy: () => { tray?.destroy(); tray = null; },
  };
}

/** Tests only. */
export function resetRubatoTrayForTest(): void { tray?.destroy(); tray = null; current = null; quitting = false; }
