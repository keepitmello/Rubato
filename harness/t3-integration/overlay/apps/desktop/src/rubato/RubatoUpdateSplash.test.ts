// @effect-diagnostics globalTimers:off -- A plain vitest file for a plain Electron-side helper.
import * as NodeEvents from "node:events";
import { describe, expect, it } from "vite-plus/test";

import { BundleArchiveError } from "./RubatoBundleUnpack.ts";
import { createUpdateSplashUi, type SplashElectron, type SplashWindow } from "./RubatoUpdateSplash.ts";
import {
  errorState,
  formatSize,
  renderUpdateSplashHtml,
  scriptJson,
  splashLangFromLocale,
  splashText,
  workingState,
} from "./RubatoUpdateSplashView.ts";

const ko = { lang: "ko", version: "0.1.44", isUpdate: true } as const;
const en = { lang: "en", version: "0.1.44", isUpdate: true } as const;

describe("the update window's copy", () => {
  it("says which version it is finishing, in the app's language, with the file count", () => {
    const startKo = workingState(ko, { phase: "starting" });
    expect(startKo).toMatchObject({ kind: "working", detail: "", fraction: null });
    expect(startKo.status).toContain("0.1.44");
    expect(startKo.status).toMatch(/[가-힣]/);
    expect(workingState(en, { phase: "extracting", files: 12_400, totalFiles: 28_099, fraction: 12_400 / 28_099 }))
      .toMatchObject({ kind: "working", detail: "12,400 / 28,099 · 44%", fraction: 12_400 / 28_099 });
    const setupKo = workingState({ ...ko, isUpdate: false }, { phase: "starting" });
    expect(setupKo.status).toContain("0.1.44");
    expect(setupKo.status).not.toBe(startKo.status);
    const partial = workingState(ko, { phase: "extracting", files: 9, totalFiles: null, fraction: 0.5 });
    expect(partial.kind === "working" && partial.detail).toContain("9");
    expect(partial.kind === "working" && partial.detail).toContain("50%");
    expect(workingState(ko, { phase: "opening" })).toMatchObject({ status: splashText("ko", "opening"), fraction: 1 });
    expect(splashLangFromLocale("ko-KR")).toBe("ko");
    expect(splashLangFromLocale("ko")).toBe("ko");
    expect(splashLangFromLocale("en-US")).toBe("en");
    expect(splashLangFromLocale("")).toBe("en");
  });

  it("explains a failure in one language and offers Try again and Close", () => {
    const disk = errorState(ko, { kind: "disk-full", detail: "ENOSPC", neededBytes: 1_900_000_000 });
    expect(disk).toMatchObject({
      kind: "error",
      status: splashText("ko", "errorUpdate"),
      retry: splashText("ko", "retry"),
      close: splashText("ko", "close"),
    });
    expect(disk.kind === "error" && disk.message).toContain("1.8 GB");
    const access = errorState(en, { kind: "access", detail: "EPERM: operation not permitted, rename" });
    expect(access).toMatchObject({
      kind: "error",
      status: splashText("en", "errorUpdate"),
      retry: splashText("en", "retry"),
      close: splashText("en", "close"),
    });
    expect(access.kind === "error" && access.message).toContain("EPERM: operation not permitted, rename");
    expect(formatSize(300 * 1024 ** 2)).toBe("300 MB");
  });

  it("renders a self-contained page with no network access", () => {
    const html = renderUpdateSplashHtml("ko", workingState(ko, { phase: "starting" }));
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain("prefers-color-scheme: dark");
    expect(html).toContain('lang="ko"');
    expect(scriptJson({ text: "</script><script>alert(1)</script>" })).not.toContain("</script>");
  });
});


class FakeWindow extends NodeEvents.EventEmitter {
  destroyed = false;
  visible = false;
  scripts: string[] = [];
  readonly webContents = Object.assign(new NodeEvents.EventEmitter(), {
    setWindowOpenHandler: () => {},
    executeJavaScript: async (code: string) => { this.scripts.push(code); },
  });
  loadURL = async () => { queueMicrotask(() => { this.webContents.emit("did-finish-load"); this.emit("ready-to-show"); }); };
  show() { this.visible = true; this.emit("show"); }
  hide() { this.visible = false; }
  destroy() { this.destroyed = true; this.visible = false; }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  /** What the person's Alt+F4 does: a close the window may refuse. */
  tryClose() { let refused = false; this.emit("close", { preventDefault: () => { refused = true; } }); if (!refused) this.destroy(); return !refused; }
  navigate(url: string) { let prevented = false; this.webContents.emit("will-navigate", { preventDefault: () => { prevented = true; } }, url); return prevented; }
}

function fakeElectron() {
  const app = new NodeEvents.EventEmitter();
  const windows: FakeWindow[] = [];
  const electron: SplashElectron = {
    app: app as unknown as SplashElectron["app"],
    createWindow: () => { const window = new FakeWindow(); windows.push(window); return window as unknown as SplashWindow; },
    shouldUseDarkColors: () => false,
  };
  const openMainWindow = () => { const main = new FakeWindow(); app.emit("browser-window-created", {}, main); return main; };
  return { app, windows, electron, openMainWindow };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("createUpdateSplashUi", () => {
  it("shows itself, follows the progress, and stays until the main window is shown", async () => {
    const f = fakeElectron();
    const ui = createUpdateSplashUi(f.electron, { context: ko });
    const splash = f.windows[0]!;
    await tick();
    expect(splash.visible).toBe(true);
    ui.progress({ phase: "extracting", files: 10, totalFiles: 20, bytes: 1, fraction: 0.5 });
    await tick();
    expect(splash.scripts.at(-1)).toContain("10 / 20 · 50%");
    ui.done();
    await tick();
    expect(splash.scripts.at(-1)).toContain(splashText("ko", "opening"));
    // Closing it now would leave no window, and Windows' app quits on the last window closing.
    expect(splash.destroyed).toBe(false);
    expect(splash.tryClose()).toBe(false);
    const main = f.openMainWindow();
    expect(splash.destroyed).toBe(false);
    main.show();
    expect(splash.destroyed).toBe(true);
    expect(f.app.listenerCount("browser-window-created")).toBe(0);
  });

  it("keeps a window that never got shown hidden, not closed, when the unpack finished first", async () => {
    const f = fakeElectron();
    const ui = createUpdateSplashUi(f.electron, { context: en });
    ui.done();
    await tick();
    const splash = f.windows[0]!;
    expect(splash.visible).toBe(false);
    expect(splash.destroyed).toBe(false);
    f.openMainWindow().show();
    expect(splash.destroyed).toBe(true);
  });

  it("waits for Try again or Close after a failure; Alt+F4 then means Close", async () => {
    const f = fakeElectron();
    const ui = createUpdateSplashUi(f.electron, { context: ko, neededBytes: 2 * 1024 ** 3 });
    const splash = f.windows[0]!;
    await tick();
    const retry = ui.fail(new BundleArchiveError("disk-full", "ENOSPC"));
    await tick();
    expect(splash.scripts.at(-1)).toContain('"kind":"error"');
    expect(splash.scripts.at(-1)).toContain("2.0 GB");
    expect(splash.navigate("https://example.com/")).toBe(true);
    expect(splash.navigate("rubato-splash:retry")).toBe(true);
    expect(await retry).toBe("retry");
    await tick();
    expect(splash.scripts.at(-1)).toContain('"kind":"working"');

    const close = ui.fail(new BundleArchiveError("corrupt", "bad"));
    expect(splash.tryClose()).toBe(false);
    expect(await close).toBe("close");
  });

  it("gets out of the way when the app quits", async () => {
    const f = fakeElectron();
    createUpdateSplashUi(f.electron, { context: ko });
    f.app.emit("before-quit");
    expect(f.windows[0]!.destroyed).toBe(true);
  });
});
