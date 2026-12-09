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
  workingState,
} from "./RubatoUpdateSplashView.ts";

const ko = { lang: "ko", version: "0.1.44", isUpdate: true } as const;
const en = { lang: "en", version: "0.1.44", isUpdate: true } as const;

describe("the update window's copy", () => {
  it("says which version it is finishing, in the app's language, with the file count", () => {
    expect(workingState(ko, { phase: "starting" })).toEqual({ kind: "working", status: "Rubato 0.1.44 업데이트를 마무리하는 중…", detail: "", fraction: null });
    expect(workingState(en, { phase: "extracting", files: 12_400, totalFiles: 28_099, fraction: 12_400 / 28_099 }))
      .toEqual({ kind: "working", status: "Finishing the Rubato 0.1.44 update…", detail: "12,400 / 28,099 · 44%", fraction: 12_400 / 28_099 });
    expect(workingState({ ...ko, isUpdate: false }, { phase: "starting" }).status).toBe("Rubato 0.1.44 설치를 마무리하는 중…");
    expect(workingState(ko, { phase: "extracting", files: 9, totalFiles: null, fraction: 0.5 })).toMatchObject({ detail: "파일 9개 · 50%" });
    expect(workingState(ko, { phase: "opening" })).toMatchObject({ status: "Rubato를 여는 중…", fraction: 1 });
    expect(splashLangFromLocale("ko-KR")).toBe("ko");
    expect(splashLangFromLocale("ko")).toBe("ko");
    expect(splashLangFromLocale("en-US")).toBe("en");
    expect(splashLangFromLocale("")).toBe("en");
  });

  it("explains a failure in one language and offers Try again and Close", () => {
    const disk = errorState(ko, { kind: "disk-full", detail: "ENOSPC", neededBytes: 1_900_000_000 });
    expect(disk).toEqual({
      kind: "error", status: "업데이트를 마무리하지 못했습니다",
      message: "디스크 공간이 부족합니다. 시스템 드라이브에서 1.8 GB 이상 비운 뒤 다시 시도하세요.",
      retry: "다시 시도하기", close: "닫기",
    });
    const access = errorState(en, { kind: "access", detail: "EPERM: operation not permitted, rename" });
    expect(access).toMatchObject({ status: "Couldn't finish the update", retry: "Try again", close: "Close" });
    expect(access.kind === "error" && access.message).toBe("Can't write Rubato's files (EPERM: operation not permitted, rename). Antivirus software may be blocking it.");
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
    expect(splash.scripts.at(-1)).toContain("Rubato를 여는 중…");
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
    expect(splash.scripts.at(-1)).toContain("디스크 공간이 부족합니다");
    expect(splash.navigate("https://example.com/")).toBe(true);
    expect(splash.navigate("rubato-splash:retry")).toBe(true);
    expect(await retry).toBe("retry");
    await tick();
    expect(splash.scripts.at(-1)).toContain("업데이트를 마무리하는 중");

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
