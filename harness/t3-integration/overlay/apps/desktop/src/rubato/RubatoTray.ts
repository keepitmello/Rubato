// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off -- A plain Electron-side helper, outside the Effect runtime.
// Closing Rubato's window does not quit Rubato. The companion, the nightly dream, scheduled tasks
// and the phone's remote hub live in the engine the app owns (RubatoEngineLifecycle.ts), so the
// window hides and a menu bar (macOS) or system tray (Windows) icon stays with Open Rubato, Check
// for Updates and Quit Rubato. Quitting — from that menu, Cmd-Q, or an update installing — closes
// the window for real.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync, type FSWatcher, type Dirent } from "node:fs";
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
  const accelerator = process.env.RUBATO_DESKTOP_STOP_SHORTCUT?.trim() || "CommandOrControl+Shift+.";
  mkdirSync(root, { recursive: true, mode: 0o700 });
  let registered = false;
  let count = -1;
  const active = () => {
    const names: string[] = [];
    let files: Dirent[];
    try { files = readdirSync(root, { withFileTypes: true }); }
    catch { return names; }
    for (const file of files) {
      if (!file.isFile() || !/^rubato-[0-9a-f]{32}\.json$/.test(file.name)) continue;
      const path = NodePath.join(root, file.name);
      try {
        const { pid, born } = JSON.parse(readFileSync(path, "utf8"));
        if (!Number.isSafeInteger(pid) || pid <= 0) continue;
        const mailbox = path.slice(0, -5) + ".stop";
        if (typeof born === "string") {
          // A dead outer process may still own a detached provider. Keep its
          // shortcut until the bundled runtime confirms both identities are gone.
          if (!checking.has(path)) {
            checking.add(path);
            void reconcile(NodePath.dirname(root), file.name.slice(0, -5), existsSync(mailbox), { pid, born })
              .then(live => {
                if (live) return;
                rmSync(path, { force: true });
                rmSync(mailbox, { force: true });
              }).catch(() => { /* retain Stop and retry on the next scan */ })
              .finally(() => checking.delete(path));
          }
        } else process.kill(pid, 0); // Legacy records are liveness-only.
        names.push(mailbox);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          try { rmSync(path, { force: true }); } catch { /* retry on the next scan */ }
        }
      }
    }
    return names;
  };
  function stop() {
    for (const path of active()) {
      try { writeFileSync(path, "", { flag: "wx", mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") console.warn("Desktop stop request failed"); }
    }
  }
  const refresh = () => {
    const next = active().length;
    if (next === count) return;
    count = next;
    if (count && !registered) {
      try { registered = shortcuts.register(accelerator, stop); } catch { registered = false; }
    } else if (!count && registered) {
      shortcuts.unregister(accelerator);
      registered = false;
    }
    render(count, registered ? accelerator : "", stop);
  };
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(root, refresh);
    watcher.on("error", () => watcher?.close());
  } catch { /* Periodic reconciliation remains available. */ }
  const timer = setInterval(refresh, 1000);
  timer.unref();
  refresh();
  return () => {
    watcher?.close();
    clearInterval(timer);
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
