// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off -- A plain Electron-side helper, outside the Effect runtime.
// Closing Rubato's window does not quit Rubato. The companion, the nightly dream, scheduled tasks
// and the phone's remote hub live in the engine the app owns (RubatoEngineLifecycle.ts), so the
// window hides and a menu bar (macOS) or system tray (Windows) icon stays with Open Rubato, Check
// for Updates and Quit Rubato. Quitting — from that menu, Cmd-Q, or an update installing — closes
// the window for real.
import * as NodePath from "node:path";
import type * as ElectronModule from "electron";

import { findBundleDir } from "./RubatoEngineLifecycle.ts";

export interface RubatoTrayLabels {
  readonly tooltip: string;
  readonly open: string;
  readonly checkForUpdates: string;
  readonly quit: string;
}

export const RUBATO_TRAY_LABELS: { readonly en: RubatoTrayLabels; readonly ko: RubatoTrayLabels } = {
  en: { tooltip: "Rubato", open: "Open Rubato", checkForUpdates: "Check for Updates…", quit: "Quit Rubato" },
  ko: { tooltip: "Rubato", open: "Rubato 열기", checkForUpdates: "업데이트 확인…", quit: "Rubato 종료" },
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
  readonly app: Pick<ElectronModule.App, "on" | "quit" | "emit" | "focus"> & { readonly dock?: { show(): unknown } | undefined };
  readonly Tray: new (image: ElectronModule.NativeImage) => Pick<ElectronModule.Tray, "setToolTip" | "setContextMenu" | "on" | "destroy" | "popUpContextMenu">;
  readonly Menu: Pick<typeof ElectronModule.Menu, "buildFromTemplate">;
  readonly nativeImage: Pick<typeof ElectronModule.nativeImage, "createFromPath">;
  readonly autoUpdater?: { on(event: "before-quit-for-update", listener: () => void): unknown } | undefined;
}

export interface RubatoResidencyOptions {
  readonly platform: NodeJS.Platform;
  /** A template image on macOS (black and clear, `...Template.png`), the app icon on Windows. */
  readonly iconPath: string;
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
    const labels = options.labels ?? RUBATO_TRAY_LABELS.en;
    const icon = new electron.Tray(electron.nativeImage.createFromPath(options.iconPath));
    icon.setToolTip(labels.tooltip);
    const menu = electron.Menu.buildFromTemplate([
      { label: labels.open, click: () => reveal() },
      { label: labels.checkForUpdates, click: () => options.checkForUpdates() },
      { type: "separator" },
      { label: labels.quit, click: () => { quitting = true; electron.app.quit(); } },
    ]);
    icon.setContextMenu(menu);
    // A Windows tray icon opens the app on a click; its menu is the right click.
    if (options.platform === "win32") icon.on("click", () => reveal());
    tray = icon;
  }
  return {
    reveal,
    destroy: () => { tray?.destroy(); tray = null; },
  };
}

/** Tests only. */
export function resetRubatoTrayForTest(): void { tray = null; current = null; quitting = false; }
