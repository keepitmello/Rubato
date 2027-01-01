// @vitest-environment jsdom
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CompanionApp } from "@t3tools/shared/rubatoCompanionApps";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  postRubato: vi.fn(),
  focusRoomComposer: vi.fn(),
}));

vi.mock("../../state/rubatoHttp", () => ({
  postRubato: mocks.postRubato,
}));
vi.mock("../../state/session", () => ({
  readPreparedConnection: () => ({ httpBaseUrl: "http://127.0.0.1:3773" }),
}));
vi.mock("./RubatoCompanionFace", () => ({
  focusRoomComposer: mocks.focusRoomComposer,
}));

import { useComposerDraftStore } from "../../composerDraftStore";
import { setUiLanguage } from "../../rubatoI18n";
import { AppLaunchCard, AppRunner, RoomApps } from "./RubatoCompanionApps";

const env = EnvironmentId.make("local");
const threadId = ThreadId.make("segno-thread");
const ref = scopeThreadRef(env, threadId);

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await setUiLanguage("ko");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useComposerDraftStore.getState().setPrompt(ref, "");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await setUiLanguage("en");
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("shows retryable offline state on AppLaunchCard instead of sticking on Loading when polling fails", () => {
  const refresh = vi.fn();
  act(() => {
    root.render(
      <RoomApps.Provider value={{ apps: undefined, failed: true, refresh, open: vi.fn(), active: false }}>
        <AppLaunchCard id="lunch" />
      </RoomApps.Provider>,
    );
  });
  expect(host.textContent).toContain("미니앱 상태를 확인할 수 없어요.");
  expect(host.textContent).not.toContain("불러오는 중");
  const retry = host.querySelector<HTMLButtonElement>("button")!;
  expect(retry.textContent).toContain("다시 시도");
  act(() => retry.click());
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("starts stopped server apps before open, and offers retry, restart, and ask-to-fix on startup failure", async () => {
  const stoppedServer: CompanionApp = {
    id: "diary",
    name: "일기 서버",
    version: "1",
    description: "로컬 일기 백엔드",
    icon: "book",
    mode: "server",
    permissions: [],
    pinned: false,
    lastOpenedAt: null,
    status: "stopped",
  };
  mocks.postRubato.mockRejectedValueOnce(new Error("Port 9001 already in use"));
  const container = document.createElement("div");
  document.body.append(container);
  try {
    await act(async () => {
      root.render(
        <AppRunner
          room={{ environmentId: env, companionId: "segno" }}
          app={stoppedServer}
          threadId={threadId}
          container={container}
          width={800}
          close={vi.fn()}
        />,
      );
    });
    expect(mocks.postRubato).toHaveBeenCalledWith(
      env,
      "/rubato/companion",
      "apps",
      expect.objectContaining({ companionId: "segno", action: "start", appId: "diary" }),
      "mini apps",
      expect.anything(),
    );
    expect(container.textContent).toContain("이 미니앱을 열 수 없어요.");
    expect(container.textContent).toContain("Port 9001 already in use");
    const buttons = [...container.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(buttons).toContain("다시 시도");
    expect(buttons).toContain("다시 시작");
    expect(buttons).toContain("고쳐 달라고 하기");
    const fixBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("고쳐 달라고 하기"))!;
    act(() => fixBtn.click());
    expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(
      "‘일기 서버’ 미니앱에 문제가 있어요. 확인하고 고쳐 주세요.",
    );
    expect(mocks.focusRoomComposer).toHaveBeenCalled();
  } finally {
    container.remove();
  }
});

it("accepts matching iframe origin, unlocks local SDK share fallback and draft message, and forwards real host errors", async () => {
  const localApp: CompanionApp = {
    id: "map",
    name: "맛집 지도",
    version: "1",
    description: "",
    icon: "map",
    mode: "static",
    permissions: [],
    pinned: false,
    lastOpenedAt: null,
    status: "ready",
  };
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  Object.defineProperty(navigator, "share", { configurable: true, value: undefined });

  mocks.postRubato.mockImplementation(async (_env, _route, _action, body: { action: string; method?: string }) => {
    if (body.action === "open") return { app: localApp, url: "/rubato/companion-apps/segno/map/?__rubato_ticket=t1" };
    if (body.action === "host" && body.method === "home.read") throw new Error("ENOENT: no such file diary.md");
    return { result: true };
  });

  const container = document.createElement("div");
  document.body.append(container);
  try {
    await act(async () => {
      root.render(
        <AppRunner
          room={{ environmentId: env, companionId: "segno" }}
          app={localApp}
          threadId={threadId}
          container={container}
          width={800}
          close={vi.fn()}
        />,
      );
    });
    const iframe = container.querySelector<HTMLIFrameElement>("iframe")!;
    expect(iframe).toBeTruthy();
    const childWindow = iframe.contentWindow!;
    const replies: unknown[] = [];
    vi.spyOn(childWindow, "postMessage").mockImplementation((msg: unknown) => {
      replies.push(msg);
    });
    const dispatchFrom = async (origin: string, data: unknown) => {
      await act(async () => {
        window.dispatchEvent(new MessageEvent("message", { origin, source: childWindow, data }));
        await Promise.resolve();
        await Promise.resolve();
      });
    };
    // Wrong origin is ignored.
    await dispatchFrom("https://evil.example", { type: "rubato-app", id: "bad", method: "theme", params: {} });
    expect(replies).toHaveLength(0);

    // Actual iframe origin works for local share URL-only clipboard fallback (even with permissions: []).
    await dispatchFrom("http://127.0.0.1:3773", { type: "rubato-app", id: "s1", method: "share", params: { url: "https://map.example/1" } });
    expect(writeText).toHaveBeenCalledWith("https://map.example/1");
    expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "s1", result: true });

    // Draft message populates composer without closing runner or posting host RPC.
    await dispatchFrom("http://127.0.0.1:3773", { type: "rubato-app", id: "d1", method: "message", params: { text: "이 장소 추가해 줘", draft: true } });
    expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe("이 장소 추가해 줘");
    expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "d1", result: true });

    // Real host error message is forwarded instead of generic "Request failed".
    await dispatchFrom("http://127.0.0.1:3773", { type: "rubato-app", id: "e1", method: "home.read", params: { path: "diary.md" } });
    expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "e1", error: "ENOENT: no such file diary.md" });
  } finally {
    container.remove();
  }
});
