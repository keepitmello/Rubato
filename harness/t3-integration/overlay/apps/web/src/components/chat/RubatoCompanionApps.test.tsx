// @vitest-environment jsdom
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CompanionApp, CompanionTab } from "@t3tools/shared/rubatoCompanionApps";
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
import {
  addAppsGridTab,
  addAppTab,
  AppLaunchCard,
  AppRunner,
  AppsGridView,
  moveTab,
  removeAppTab,
  removeTabById,
  renameTab,
  resolveCompanionTabs,
  RoomApps,
  RoomTabBar,
} from "./RubatoCompanionApps";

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

it("resolves defensive default tabs and supports add, remove, rename, reorder, and defaultTab transitions", () => {
  const lunch: CompanionApp = {
    id: "lunch", name: "점심 지도", version: "1", description: "근처 맛집", icon: "map",
    mode: "static", permissions: [], pinned: false, lastOpenedAt: null, status: "ready",
  };
  // Old mocks without tabs fall back cleanly to [chat] or [chat, apps].
  expect(resolveCompanionTabs(undefined, []).tabs.map(t => t.kind)).toEqual(["chat"]);
  const fallback = resolveCompanionTabs(undefined, [lunch]);
  expect(fallback.tabs.map(t => t.kind)).toEqual(["chat", "apps"]);
  expect(fallback.defaultTab).toBe("chat");

  // Missing chat tab is always restored; unknown defaultTab falls back to chat.
  const ensured = resolveCompanionTabs([{ id: "lunch", kind: "app", label: "점심", appId: "lunch" }], [lunch], "missing");
  expect(ensured.tabs.map(t => t.id)).toEqual(["chat", "lunch"]);
  expect(ensured.defaultTab).toBe("chat");

  // Pure tab mutations: add app tab, rename, reorder, remove, re-add apps tab.
  const withLunch = addAppTab(fallback.tabs, fallback.defaultTab, lunch);
  expect(withLunch.tabs.map(t => t.id)).toEqual(["chat", "apps", "lunch"]);
  const renamed = renameTab(withLunch.tabs, "lunch", "동네 맛집");
  expect(renamed.find(t => t.id === "lunch")?.label).toBe("동네 맛집");
  const moved = moveTab(renamed, "lunch", -1);
  expect(moved.map(t => t.id)).toEqual(["chat", "lunch", "apps"]);
  // Chat tab cannot be removed; removing default tab resets defaultTab to chat.
  expect(removeTabById(moved, "lunch", "chat").tabs).toHaveLength(3);
  const removedDefault = removeTabById(moved, "lunch", "lunch");
  expect(removedDefault.tabs.map(t => t.id)).toEqual(["chat", "apps"]);
  expect(removedDefault.defaultTab).toBe("chat");
  const withoutApps = removeTabById(removedDefault.tabs, "chat", "apps");
  expect(withoutApps.tabs.map(t => t.id)).toEqual(["chat"]);
  expect(addAppsGridTab(withoutApps.tabs, "chat").tabs.map(t => t.kind)).toEqual(["chat", "apps"]);
  expect(removeAppTab(withLunch.tabs, "lunch", "lunch").defaultTab).toBe("chat");
});

it("handles Host SDK apps.open (split/tab/fullscreen) and refreshes tabs on tabs.set", async () => {
  const homeApp: CompanionApp = {
    id: "home", name: "바탕화면", version: "1", description: "대시보드", icon: "home",
    mode: "static", permissions: [], pinned: true, lastOpenedAt: null, status: "ready",
  };
  mocks.postRubato.mockImplementation(async (_env, _route, _action, body: { action: string; method?: string }) => {
    if (body.action === "open") return { app: homeApp, url: "/rubato/companion-apps/segno/home/?__rubato_ticket=t1" };
    if (body.action === "host" && body.method === "tabs.set") return { result: { tabs: [], defaultTab: "home" } };
    return { result: true };
  });
  const onOpenApp = vi.fn(({ appId }: { appId: string }) => appId === "lunch");
  const onTabsChanged = vi.fn();
  await act(async () => {
    root.render(
      <AppRunner
        room={{ environmentId: env, companionId: "segno" }}
        app={homeApp}
        threadId={threadId}
        variant="canvas"
        onOpenApp={onOpenApp}
        onTabsChanged={onTabsChanged}
      />,
    );
  });
  const iframe = host.querySelector<HTMLIFrameElement>("iframe")!;
  const childWindow = iframe.contentWindow!;
  const replies: unknown[] = [];
  vi.spyOn(childWindow, "postMessage").mockImplementation((msg: unknown) => { replies.push(msg); });
  const dispatch = async (data: unknown) => {
    await act(async () => {
      window.dispatchEvent(new MessageEvent("message", { origin: "http://127.0.0.1:3773", source: childWindow, data }));
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  await dispatch({ type: "rubato-app", id: "o1", method: "apps.open", params: { appId: "lunch", mode: "split" } });
  expect(onOpenApp).toHaveBeenCalledWith({ appId: "lunch", mode: "split" });
  expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "o1", result: true });

  await dispatch({ type: "rubato-app", id: "o2", method: "apps.open", params: { appId: "missing", mode: "tab" } });
  expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "o2", error: "Mini app not found" });

  await dispatch({ type: "rubato-app", id: "t1", method: "tabs.set", params: { defaultTab: "home" } });
  expect(onTabsChanged).toHaveBeenCalledTimes(1);
});

it("renders visual icon grid without forced recent-section template and renders dynamic tab bar", async () => {
  const lunch: CompanionApp = {
    id: "lunch", name: "점심 지도", version: "1", description: "근처 맛집 3곳", icon: "🗺️",
    mode: "server", permissions: [], pinned: false, lastOpenedAt: null, status: "running",
  };
  const tabs: CompanionTab[] = [
    { id: "chat", kind: "chat", label: "Chat" },
    { id: "apps", kind: "apps", label: "Mini apps" },
    { id: "lunch", kind: "app", label: "점심 지도", appId: "lunch", icon: "🗺️" },
  ];
  const onSelectTab = vi.fn();
  const onOpenApp = vi.fn();
  await act(async () => {
    root.render(
      <>
        <RoomTabBar
          tabs={tabs}
          defaultTab="chat"
          activeTabId="apps"
          apps={[lunch]}
          fresh={false}
          onSelectTab={onSelectTab}
          onSaveTabs={vi.fn(async () => undefined)}
        />
        <AppsGridView
          apps={[lunch]}
          tabs={tabs}
          defaultTab="chat"
          failed={false}
          busy={false}
          onOpenApp={onOpenApp}
          onChangeApp={vi.fn(async () => undefined)}
          onSaveTabs={vi.fn(async () => undefined)}
          onRefresh={vi.fn()}
        />
      </>,
    );
  });
  expect(host.querySelectorAll('[role="tab"]')).toHaveLength(3);
  expect(host.textContent).toContain("대화");
  expect(host.textContent).toContain("미니앱");
  expect(host.textContent).toContain("점심 지도");
  expect(host.textContent).not.toContain("최근 사용");
  expect(host.textContent).not.toContain("최근에 쓴 미니앱");
  act(() => host.querySelector<HTMLButtonElement>('[data-rubato-room-tab="lunch"]')!.click());
  expect(onSelectTab).toHaveBeenCalledWith("lunch");
  act(() => host.querySelector<HTMLButtonElement>('[data-rubato-app-tile="lunch"] button')!.click());
  expect(onOpenApp).toHaveBeenCalledWith(lunch);
});
