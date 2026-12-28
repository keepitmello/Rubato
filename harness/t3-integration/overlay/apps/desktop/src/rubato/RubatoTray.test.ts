// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off -- A plain vitest file for a plain Electron-side helper.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeEvents from "node:events";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  attachHideOnClose,
  attachRubatoResidency,
  markRubatoQuitting,
  resetRubatoTrayForTest,
  rubatoTrayIconPath,
  RUBATO_TRAY_LABELS,
  runRubatoUpdateCheck,
  setRubatoUpdateCheck,
  shouldHideOnClose,
  type RubatoTrayElectron,
} from "./RubatoTray.ts";

class FakeWindow extends NodeEvents.EventEmitter {
  hidden = false;
  shown = 0;
  destroyed = false;
  hide() { this.hidden = true; }
  show() { this.hidden = false; this.shown++; }
  focus() {}
  isDestroyed() { return this.destroyed; }
  isMinimized() { return false; }
  restore() {}
  /** What Electron does on a close: listeners may prevent it. Returns whether it closed. */
  close() {
    let prevented = false;
    this.emit("close", { preventDefault: () => { prevented = true; } });
    if (!prevented) this.destroyed = true;
    return !prevented;
  }
}

interface MenuItem { label?: string; type?: string; click?: () => void }

function fakeElectron() {
  const app = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & { quit: () => void; focus: () => void; quits: number; dock: { show: () => void } };
  app.quits = 0;
  app.quit = () => { app.quits++; app.emit("before-quit"); };
  app.focus = () => {};
  app.dock = { show: () => {} };
  const autoUpdater = new NodeEvents.EventEmitter();
  const trays: { tooltip?: string; menu?: MenuItem[]; clicks: Array<() => void>; destroyed: boolean }[] = [];
  class Tray {
    state = { clicks: [] as Array<() => void>, destroyed: false } as (typeof trays)[number];
    constructor() { trays.push(this.state); }
    setToolTip(text: string) { this.state.tooltip = text; }
    setContextMenu(menu: { items: MenuItem[] }) { this.state.menu = menu.items; }
    on(_event: string, listener: () => void) { this.state.clicks.push(listener); return this; }
    destroy() { this.state.destroyed = true; }
    popUpContextMenu() {}
  }
  const electron = {
    app, autoUpdater, Tray,
    Menu: { buildFromTemplate: (items: MenuItem[]) => ({ items }) },
    nativeImage: { createFromPath: (file: string) => ({ file }) },
  } as unknown as RubatoTrayElectron;
  return { electron, app, autoUpdater, trays };
}

const item = (menu: MenuItem[] | undefined, label: string) => menu?.find((entry) => entry.label === label);

afterEach(() => resetRubatoTrayForTest());

describe("closing the window keeps Rubato running", () => {
  it("hides instead of closing, until the app quits", () => {
    expect(shouldHideOnClose(false)).toBe(true);
    expect(shouldHideOnClose(true)).toBe(false);
    const window = new FakeWindow();
    let quitting = false;
    attachHideOnClose(window, () => quitting);
    expect(window.close()).toBe(false);
    expect(window.hidden).toBe(true);
    quitting = true;
    expect(window.close()).toBe(true);
  });

  it("makes one tray icon with Open, Check for Updates and Quit", () => {
    const f = fakeElectron();
    const window = new FakeWindow();
    let checks = 0;
    attachRubatoResidency(window, f.electron, { platform: "darwin", iconPath: "/icon.png", checkForUpdates: () => { checks++; } });
    attachRubatoResidency(new FakeWindow(), f.electron, { platform: "darwin", iconPath: "/icon.png", checkForUpdates: () => {} });
    expect(f.trays).toHaveLength(1);
    const menu = f.trays[0]!.menu;
    expect(menu?.filter((entry) => entry.label).map((entry) => entry.label)).toEqual([
      RUBATO_TRAY_LABELS.en.open,
      RUBATO_TRAY_LABELS.en.checkForUpdates,
      RUBATO_TRAY_LABELS.en.quit,
    ]);
    item(menu, RUBATO_TRAY_LABELS.en.checkForUpdates)!.click!();
    expect(checks).toBe(1);
  });

  it("Open brings the newest window back, and asks the app for one when there is none", () => {
    const f = fakeElectron();
    const first = new FakeWindow();
    attachRubatoResidency(first, f.electron, { platform: "darwin", iconPath: "/i", checkForUpdates: () => {} });
    const second = new FakeWindow();
    attachRubatoResidency(second, f.electron, { platform: "darwin", iconPath: "/i", checkForUpdates: () => {} });
    second.close();
    expect(second.hidden).toBe(true);
    item(f.trays[0]!.menu, RUBATO_TRAY_LABELS.en.open)!.click!();
    expect(second.hidden).toBe(false);
    expect(first.shown).toBe(0);
    let activated = 0;
    f.app.on("activate", () => { activated++; });
    second.destroyed = true;
    item(f.trays[0]!.menu, RUBATO_TRAY_LABELS.en.open)!.click!();
    expect(activated).toBe(1);
  });

  it("Quit Rubato quits for real: the window then closes", () => {
    const f = fakeElectron();
    const window = new FakeWindow();
    attachRubatoResidency(window, f.electron, { platform: "win32", iconPath: "/i", checkForUpdates: () => {} });
    expect(window.close()).toBe(false);
    item(f.trays[0]!.menu, RUBATO_TRAY_LABELS.en.quit)!.click!();
    expect(f.app.quits).toBe(1);
    expect(window.close()).toBe(true);
  });

  it("Cmd-Q, an update install and an explicit relaunch let the window close", () => {
    for (const quit of [
      (f: ReturnType<typeof fakeElectron>) => f.app.emit("before-quit"),
      (f: ReturnType<typeof fakeElectron>) => f.autoUpdater.emit("before-quit-for-update"),
      () => markRubatoQuitting(),
    ]) {
      resetRubatoTrayForTest();
      const f = fakeElectron();
      const window = new FakeWindow();
      attachRubatoResidency(window, f.electron, { platform: "darwin", iconPath: "/i", checkForUpdates: () => {} });
      quit(f);
      expect(window.close()).toBe(true);
    }
  });

  it("a Windows tray icon opens the app on a click", () => {
    const f = fakeElectron();
    const window = new FakeWindow();
    attachRubatoResidency(window, f.electron, { platform: "win32", iconPath: "/i", checkForUpdates: () => {} });
    window.close();
    f.trays[0]!.clicks[0]!();
    expect(window.hidden).toBe(false);
  });

  it("uses the menu bar template image on macOS and the app icon on Windows, from the bundle", () => {
    expect(rubatoTrayIconPath("darwin", "/B")).toBe("/B/harness/t3-integration/assets/tray/rubatoTrayTemplate.png");
    expect(rubatoTrayIconPath("win32", "/B")).toMatch(/Rubato\.ico$/);
    expect(RUBATO_TRAY_LABELS.ko.quit).toMatch(/[가-힣]/);
  });

  it("Check for Updates runs whatever updater the app set", () => {
    let ran = 0;
    setRubatoUpdateCheck(() => { ran++; });
    runRubatoUpdateCheck();
    expect(ran).toBe(1);
  });
});

it("keeps emergency Stop live without a renderer, includes queued jobs and unregisters on exit", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-tray-"));
  const f = fakeElectron();
  const window = new FakeWindow();
  const register = vi.fn((_key: string, _callback: () => void) => true);
  const unregister = vi.fn();
  const mailbox = (letter: string) => join(root, "rubato-" + letter.repeat(32));
  const start = (id: string) => writeFileSync(mailbox(id) + ".json", JSON.stringify({ pid: process.pid }));
  vi.stubEnv("RUBATO_DESKTOP_STOP_SHORTCUT", "Control+Shift+P");
  try {
    start("a");
    const handle = attachRubatoResidency(window, { ...f.electron, globalShortcut: { register, unregister } },
      { platform: "darwin", desktopRegistry: root, iconPath: "/test", checkForUpdates() {} });
    await vi.waitFor(() => expect(register).toHaveBeenCalledWith("Control+Shift+P", expect.any(Function)));
    window.destroyed = true;
    start("b");
    await vi.waitFor(() => expect(f.trays[0]?.tooltip).toContain("(2)"));
    register.mock.calls[0]![1]();
    for (const id of ["a", "b"]) {
      expect(existsSync(mailbox(id) + ".stop")).toBe(true);
      rmSync(mailbox(id) + ".json");
    }
    await vi.waitFor(() => expect(unregister).toHaveBeenCalledWith("Control+Shift+P"));
    expect(f.trays[0]?.tooltip).toBe("Rubato");
    handle.destroy();
  } finally {
    resetRubatoTrayForTest();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

it("retains Korean emergency Stop for a crashed worker until the surviving provider exits", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-orphan-"));
  const f = fakeElectron();
  const session = "rubato-" + "b".repeat(32);
  const file = join(root, session + ".json");
  const register = vi.fn((_key: string, _callback: () => void) => true);
  const unregister = vi.fn();
  const reconcile = vi.fn(async (_root: string, _session: string, stop: boolean) => !stop);
  try {
    const worker = { pid: 2147483647, born: "before-crash" };
    writeFileSync(file, JSON.stringify(worker));
    const app = Object.assign(f.electron.app, { getLocale: () => "ko-KR" });
    attachRubatoResidency(new FakeWindow(), { ...f.electron, app, globalShortcut: { register, unregister } },
      { platform: "darwin", desktopRegistry: root, iconPath: "/test", checkForUpdates() {}, reconcileOrphan: reconcile });
    await vi.waitFor(() => expect(f.trays[0]?.tooltip).toContain(RUBATO_TRAY_LABELS.ko.stop));
    expect(reconcile).toHaveBeenCalledWith(join(root, ".."), session, false, worker);
    await Promise.resolve();
    register.mock.calls[0]![1]();
    await vi.waitFor(() => expect(unregister).toHaveBeenCalled(), { timeout: 4000 });
    expect(reconcile).toHaveBeenCalledWith(join(root, ".."), session, true, worker);
    expect(existsSync(file)).toBe(false);
  } finally {
    resetRubatoTrayForTest();
    rmSync(root, { recursive: true, force: true });
  }
});

it("watches an empty registry without a one-second poll and finds the first arriving job", async () => {
  const root = mkdtempSync(join(tmpdir(), "rubato-idle-tray-"));
  const f = fakeElectron();
  const register = vi.fn(() => true), unregister = vi.fn();
  const interval = vi.spyOn(globalThis, "setInterval");
  try {
    attachRubatoResidency(new FakeWindow(), { ...f.electron, globalShortcut: { register, unregister } },
      { platform: "win32", desktopRegistry: root, iconPath: "/test", checkForUpdates() {} });
    expect(interval.mock.calls.some(([, delay]) => delay === 1000)).toBe(false);
    expect(register).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 100));
    writeFileSync(join(root, `rubato-${"a".repeat(32)}.json`), JSON.stringify({ pid: process.pid }));
    await vi.waitFor(() => expect(register).toHaveBeenCalledTimes(1));
    resetRubatoTrayForTest();
    expect(unregister).toHaveBeenCalledTimes(1);
  } finally {
    interval.mockRestore();
    resetRubatoTrayForTest();
    rmSync(root, { recursive: true, force: true });
  }
});
