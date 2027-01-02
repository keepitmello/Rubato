// @vitest-environment jsdom
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_ROOM_BUILTIN_ITEMS,
  roomWallpaperAssetPath,
  parseRoomWallpaper,
  scopeRoomCss,
  type CompanionApp,
  type CompanionRoomState,
} from "@t3tools/shared/rubatoCompanionApps";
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
vi.mock("../../state/rubatoSegnoMemory", () => ({
  rubatoSegnoMemory: { memory: async () => ({ records: [] }) },
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  readPreparedConnection: () => ({ httpBaseUrl: "http://127.0.0.1:3773" }),
}));
vi.mock("./RubatoCompanionFace", () => ({
  focusRoomComposer: mocks.focusRoomComposer,
}));

import {
  arrange,
  focusApp,
  moveRoomItem,
  roomItems,
  roomPreviewAssetUrl,
  RoomDesktop,
  RoomPortal,
  widgetFootprint,
} from "./RoomDesktop";
import { useComposerDraftStore } from "../../composerDraftStore";
import { setUiLanguage } from "../../rubatoI18n";
import { AppLaunchCard, AppRunner, AppTile, RoomApps, starterRoom } from "./RubatoCompanionApps";

const env = EnvironmentId.make("local");
const threadId = ThreadId.make("segno-thread");
const ref = scopeThreadRef(env, threadId);

const home = {
  now: new Date(2028, 1, 29, 23, 59).getTime(),
  work: "진행 중인 작업이 없습니다.",
  detail: "",
  count: 0,
};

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
      <RoomApps.Provider
        value={{ apps: undefined, failed: true, refresh, open: vi.fn(), active: false }}
      >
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

  await act(async () => {
    root.render(
      <AppRunner
        room={{ environmentId: env, companionId: "segno" }}
        app={stoppedServer}
        threadId={threadId}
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
  expect(host.textContent).toContain("이 미니앱을 열 수 없어요.");
  expect(host.textContent).toContain("Port 9001 already in use");
  const buttons = [...host.querySelectorAll("button")].map((b) => b.textContent?.trim());
  expect(buttons).toContain("다시 시도");
  expect(buttons).toContain("다시 시작");
  expect(buttons).toContain("고쳐 달라고 하기");
  const fixBtn = [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("고쳐 달라고 하기"),
  )!;
  act(() => fixBtn.click());
  expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(
    "‘일기 서버’ 미니앱에 문제가 있어요. 확인하고 고쳐 주세요.",
  );
  expect(mocks.focusRoomComposer).toHaveBeenCalled();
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

  mocks.postRubato.mockImplementation(
    async (_env, _route, _action, body: { action: string; method?: string }) => {
      if (body.action === "open")
        return { app: localApp, url: "/rubato/companion-apps/segno/map/?__rubato_ticket=t1" };
      if (body.action === "host" && body.method === "home.read")
        throw new Error("ENOENT: no such file diary.md");
      return { result: true };
    },
  );

  await act(async () => {
    root.render(
      <AppRunner
        room={{ environmentId: env, companionId: "segno" }}
        app={localApp}
        threadId={threadId}
      />,
    );
  });
  const iframe = host.querySelector<HTMLIFrameElement>("iframe")!;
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
  await dispatchFrom("https://evil.example", {
    type: "rubato-app",
    id: "bad",
    method: "theme",
    params: {},
  });
  expect(replies).toHaveLength(0);

  // Actual iframe origin works for local share URL-only clipboard fallback (even with permissions: []).
  await dispatchFrom("http://127.0.0.1:3773", {
    type: "rubato-app",
    id: "s1",
    method: "share",
    params: { url: "https://map.example/1" },
  });
  expect(writeText).toHaveBeenCalledWith("https://map.example/1");
  expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "s1", result: true });

  // Draft message populates composer without closing runner or posting host RPC.
  await dispatchFrom("http://127.0.0.1:3773", {
    type: "rubato-app",
    id: "d1",
    method: "message",
    params: { text: "이 장소 추가해 줘", draft: true },
  });
  expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe("이 장소 추가해 줘");
  expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "d1", result: true });

  // Real host error message is forwarded instead of generic "Request failed".
  await dispatchFrom("http://127.0.0.1:3773", {
    type: "rubato-app",
    id: "e1",
    method: "home.read",
    params: { path: "diary.md" },
  });
  expect(replies.at(-1)).toEqual({
    type: "rubato-result",
    id: "e1",
    error: "ENOENT: no such file diary.md",
  });
});

it("handles Host SDK apps.open (split/tab/fullscreen) and refreshes Room on room.set", async () => {
  const homeApp: CompanionApp = {
    id: "home",
    name: "바탕화면",
    version: "1",
    description: "대시보드",
    icon: "home",
    mode: "static",
    permissions: [],
    pinned: true,
    lastOpenedAt: null,
    status: "ready",
  };
  mocks.postRubato.mockImplementation(
    async (_env, _route, _action, body: { action: string; method?: string }) => {
      if (body.action === "open")
        return { app: homeApp, url: "/rubato/companion-apps/segno/home/?__rubato_ticket=t1" };
      if (body.action === "host" && body.method === "room.set")
        return { result: { defaultView: "room" } };
      return { result: true };
    },
  );
  const onOpenApp = vi.fn(({ appId }: { appId: string }) => appId === "lunch");
  const onRoomChanged = vi.fn();
  await act(async () => {
    root.render(
      <AppRunner
        room={{ environmentId: env, companionId: "segno" }}
        app={homeApp}
        threadId={threadId}

        onOpenApp={onOpenApp}
        onRoomChanged={onRoomChanged}
      />,
    );
  });
  const iframe = host.querySelector<HTMLIFrameElement>("iframe")!;
  const childWindow = iframe.contentWindow!;
  const replies: unknown[] = [];
  vi.spyOn(childWindow, "postMessage").mockImplementation((msg: unknown) => {
    replies.push(msg);
  });
  const dispatch = async (data: unknown) => {
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", { origin: "http://127.0.0.1:3773", source: childWindow, data }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  await dispatch({
    type: "rubato-app",
    id: "o1",
    method: "apps.open",
    params: { appId: "lunch", mode: "split" },
  });
  expect(onOpenApp).toHaveBeenCalledWith({ appId: "lunch", mode: "split" });
  expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "o1", result: true });

  await dispatch({
    type: "rubato-app",
    id: "o2",
    method: "apps.open",
    params: { appId: "missing", mode: "tab" },
  });
  expect(replies.at(-1)).toEqual({ type: "rubato-result", id: "o2", error: "Mini app not found" });

  await dispatch({
    type: "rubato-app",
    id: "t1",
    method: "room.set",
    params: { defaultView: "room" },
  });
  expect(onRoomChanged).toHaveBeenCalledTimes(1);
});

it("keeps a stable iframe order while focusing and restoring windows", () => {
  const a = focusApp([], "a");
  const both = focusApp(a, "b");
  const next = focusApp(
    both.map((w) => ({ ...w, hidden: w.id === "a" })),
    "a",
  );
  expect(next.map((w) => w.id)).toEqual(["a", "b"]);
  expect(next[0]!.hidden).toBe(false);
  expect(next[0]!.z).toBeGreaterThan(next[1]!.z);
});
it("seeds old lists and reflows occupied cells below a widget", () => {
  const layout = starterRoom([
    { id: "lunch", pinned: false },
    { id: "notes", pinned: true },
  ] as CompanionApp[]);
  expect(layout.dock).toEqual(["notes", "lunch"]);
  expect(layout.defaultView).toBe("chat");
  expect(
    arrange(
      [{ id: "map", appId: "lunch", x: 0, y: 0, w: 3, h: 2, kind: "widget" }, ...layout.items],
      2,
    ).map((i) => i.y),
  ).toEqual([0, 2, 2]);
});

it("suggests asymmetric widgets on wide boards without overwriting saved sizes", () => {
  const widgets = Array.from({ length: 4 }, (_, i) => ({
    id: String(i),
    appId: String(i),
    kind: "widget" as const,
    x: 0,
    ...widgetFootprint(i, 8),
  }));
  expect(arrange(widgets, 8).map(({ x, y, w, h }) => [x, y, w, h])).toEqual([
    [0, 0, 4, 3],
    [4, 0, 2, 2],
    [6, 0, 2, 2],
    [0, 3, 4, 1],
  ]);
  expect(widgetFootprint(0, 2).w).toBe(2);
  expect(arrange([{ ...widgets[0]!, w: 3 }], 8)[0]?.w).toBe(3);
});

it("only previews local artwork with a media token from the same companion's layout", () => {
  const draft = "assets/new & bright.webp";
  const signed = (file: string) => `${roomWallpaperAssetPath("segno", file)}&__rubato_media=demo`;
  const layout = { ...starterRoom([]), portal: { iconUrl: signed("original.png") } };
  expect(roomPreviewAssetUrl("segno", layout, draft)).toBe(signed(draft));
  expect(roomPreviewAssetUrl("segno", starterRoom([]), draft)).toBeUndefined();
  expect(roomPreviewAssetUrl("other", layout, draft)).toBeUndefined();
  expect(roomPreviewAssetUrl("segno", layout, "https://example.org/photo.jpg")).toBeUndefined();
});

it("renders custom app icon images with SVG fallback on error, and renders Room wallpaper without raw styles", async () => {
  expect(parseRoomWallpaper("assets/bg.webp")).toEqual({ kind: "asset", path: "assets/bg.webp" });
  expect(parseRoomWallpaper("https://cdn.example.com/wall.png")).toEqual({
    kind: "url",
    url: "https://cdn.example.com/wall.png",
  });
  expect(parseRoomWallpaper("linear-gradient(135deg, #102030, #304050)")?.kind).toBe("css");
  expect(parseRoomWallpaper("../secret.png")).toBeNull();
  expect(parseRoomWallpaper("javascript:alert(1)")).toBeNull();
  expect(scopeRoomCss(".room-dock { gap: 24px; }")).toBe(
    "@scope ([data-rubato-apps-canvas]) {\n.room-dock { gap: 24px; }\n}",
  );

  const customIconApp: CompanionApp = {
    id: "garden",
    name: "정원",
    version: "1",
    description: "커스텀 아이콘 앱",
    icon: "sprout",
    iconUrl: "/rubato/companion-apps/segno/_icon/garden?v=1",
    mode: "static",
    permissions: [],
    pinned: true,
    lastOpenedAt: null,
    status: "ready",
  };

  // AppTile renders crisp full-bleed <img> for iconUrl and falls back to vector SVG on error.
  await act(async () => {
    root.render(
      <RoomApps.Provider
        value={{ environmentId: env, apps: [customIconApp], open: vi.fn(), active: true }}
      >
        <AppTile app={customIconApp} />
      </RoomApps.Provider>,
    );
  });
  const img = host.querySelector<HTMLImageElement>("img.room-tile-img");
  expect(img?.src).toBe("http://127.0.0.1:3773/rubato/companion-apps/segno/_icon/garden?v=1");
  expect(host.querySelector(".room-tile svg")).toBeNull();
  await act(async () => {
    img!.dispatchEvent(new Event("error"));
  });
  expect(host.querySelector("img.room-tile-img")).toBeNull();
  expect(host.querySelector(".room-tile svg")).toBeTruthy();

  // Scoped rules are tested in Chromium; a client without constructed sheets must fail closed.
  const baseLayout: CompanionRoomState = {
    dock: ["garden"],
    items: [{ id: "app-garden", kind: "app", appId: "garden", x: 0, y: 0, w: 2, h: 2 }],
    shellAppId: null,
    defaultView: "room",
    wallpaper: "assets/bg.webp",
    wallpaperUrl: "/rubato/companion-apps/segno/_asset?path=assets%2Fbg.webp&__rubato_media=tok1",
    customCss: ".room-dock { bottom: 32px; }",
    canUndo: true,
  };
  const makeShell = (layout: CompanionRoomState) => ({
    apps: [customIconApp],
    layout,
    failed: false,
    busy: false,
    error: false,
    refresh: vi.fn(),
    change: vi.fn(async () => true),
    save: vi.fn(async () => true),
  });
  const renderDesktop = async (layout: CompanionRoomState) => {
    await act(async () => {
      root.render(
        <RoomApps.Provider
          value={{ environmentId: env, apps: [customIconApp], open: vi.fn(), active: true }}
        >
          <RoomDesktop
            home={home}
            room={{ environmentId: env, companionId: "segno" }}
            shell={makeShell(layout)}
            windows={[]}
            setWindows={vi.fn()}
            threadId={threadId}
            chat={vi.fn()}
            open={vi.fn(() => true)}
          />
        </RoomApps.Provider>,
      );
    });
  };
  await renderDesktop(baseLayout);
  expect(host.querySelector("[data-default-wallpaper], .room-prism")).toBeNull();
  const wpImg = host.querySelector<HTMLImageElement>('[data-rubato-room-wallpaper="image"]');
  expect(wpImg?.src).toBe(
    "http://127.0.0.1:3773/rubato/companion-apps/segno/_asset?path=assets%2Fbg.webp&__rubato_media=tok1",
  );
  expect(host.querySelector("style[data-rubato-room-custom-css]")).toBeNull();
  expect(host.querySelectorAll("img.room-tile-img").length).toBeGreaterThanOrEqual(2);

  await renderDesktop({ ...baseLayout, wallpaperUrl: null });
  expect(host.querySelector('[data-rubato-room-wallpaper="image"]')).toBeNull();

  await renderDesktop({
    ...baseLayout,
    wallpaper: "linear-gradient(135deg, #102030, #304050)",
    wallpaperUrl: null,
    customCss: null,
  });
  expect(host.querySelector('[data-rubato-room-wallpaper="css"]')).toBeTruthy();
  expect(host.querySelector("[data-default-wallpaper], .room-prism")).toBeNull();
  expect(host.querySelector("style[data-rubato-room-custom-css]")).toBeNull();

  const tile = host.querySelector<HTMLElement>("[data-item]")!;
  tile.setPointerCapture = vi.fn(() => {
    throw new DOMException("No active pointer", "NotFoundError");
  });
  vi.useFakeTimers();
  try {
    act(() => {
      tile.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, isPrimary: true, pointerId: 42 }));
      vi.advanceTimersByTime(500);
    });
    expect(tile.setPointerCapture).toHaveBeenCalledWith(42);
    expect(host.querySelector(".room-grid[data-edit]")).toBeTruthy();
    expect(host.querySelector("[data-dragging]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("guarantees @scope ([data-rubato-apps-canvas]) isolation against @scope bypass, </style> breakout, and unmatched braces", () => {
  const outerPrefix = "@scope ([data-rubato-apps-canvas]) {\n";
  const assertStrictlyInsideScope = (scoped: string) => {
    expect(scoped.startsWith(outerPrefix)).toBe(true);
    expect(scoped.endsWith("\n}")).toBe(true);
    expect(scoped).not.toMatch(/<\/\s*style/i);
    // Walk the inner body with CSS string/comment/escape awareness: brace depth must never dip below 0 and must end at 0.
    const inner = scoped.slice(outerPrefix.length, -2);
    let depth = 0;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i]!;
      if (ch === "/" && inner[i + 1] === "*") {
        const end = inner.indexOf("*/", i + 2);
        expect(end).toBeGreaterThan(i + 1);
        i = end + 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        let closed = false;
        for (i += 1; i < inner.length; i += 1) {
          if (inner[i] === "\\") {
            i += 1;
            continue;
          }
          if (inner[i] === q) {
            closed = true;
            break;
          }
          expect(inner[i]).not.toBe("\n");
        }
        expect(closed).toBe(true);
        continue;
      }
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        expect(depth).toBeGreaterThanOrEqual(0);
      }
    }
    expect(depth).toBe(0);
  };

  // Caller-supplied @scope is never allowed to bypass the outer canvas scope.
  const scopePayload = scopeRoomCss("@scope (body) { .sidebar { display: none; } }");
  assertStrictlyInsideScope(scopePayload);
  expect(scopePayload).toContain("@scope (body)");

  // </style> payloads (including uppercase, whitespace, and split-by-dropped-brace tricks) are neutralized.
  for (const payload of [
    ".a { color: red; }</style><script>alert(1)</script>",
    ".a { content: '</STYLE>'; }",
    "/* </style> */ .a { color: red; }",
    "</st}yle><img src=x onerror=alert(1)>",
  ]) {
    assertStrictlyInsideScope(scopeRoomCss(payload));
  }

  // Unmatched closing braces, escaped backslash before }, bad-string newline breakouts, and unclosed blocks stay inside @scope.
  for (const payload of [
    "} body { background: red; }",
    ".a { color: red; } } body { background: red; }",
    ".a { color: red; } \\\\} body { background: red; }",
    '.a { content: "\n} } body { background: red; }',
    ".a { width: calc(100% } } body { background: red; }",
    '.a::after { content: "}"; /* } */ color: blue;',
    ".a { color: red; /* unclosed comment",
    '.a { content: "unclosed',
  ]) {
    assertStrictlyInsideScope(scopeRoomCss(payload));
  }

  // Pure unmatched closing braces produce empty string (no style tag).
  expect(scopeRoomCss("}}}")).toBe("");

  // Valid CSS with braces inside strings and comments passes through intact.
  const valid = '.a::after { content: "a}b"; } /* } */ .b { width: calc(100% - 8px); }';
  expect(scopeRoomCss(valid)).toBe(`${outerPrefix}${valid}\n}`);
});

it("keeps read-only widgets independent of the mini-app service and rolls the calendar over with the clock", async () => {
  const chat = vi.fn();
  const refresh = vi.fn();
  const render = (now: number, failed: boolean) =>
    act(async () =>
      root.render(
        <RoomDesktop
          room={{ environmentId: env, companionId: "segno" }}
          home={{ ...home, now }}
          shell={{
            apps: [],
            layout: starterRoom([]),
            failed,
            busy: false,
            error: false,
            refresh,
            save: vi.fn(),
            change: vi.fn(),
          }}
          windows={[]}
          setWindows={vi.fn()}
          threadId={threadId}
          chat={chat}
          open={vi.fn()}
        />,
      ),
    );
  await render(home.now, true);
  const current = () => host.querySelector('.room-calendar [aria-current="date"]')?.textContent;
  expect(current()).toBe("29");
  expect(host.querySelector(".room-day")?.textContent).toContain("29");
  expect(host.querySelector(".room-today time")?.textContent).toContain("23:59");
  expect(host.querySelector(".room-work strong")?.textContent).toBe("0");
  expect(host.querySelector(".room-today img")).toBeNull();
  expect(host.querySelectorAll(".room-dock .room-tile")).toHaveLength(3);
  const click = (selector: string) =>
    act(() => host.querySelector<HTMLButtonElement>(selector)!.click());
  click(".room-scroll > button");
  expect(refresh).toHaveBeenCalledOnce();
  await render(home.now + 60_000, false);
  expect(current()).toBe("1");
  expect(host.querySelector(".room-day")?.textContent).toContain("1");
  expect(host.querySelector(".room-today time")?.textContent).toContain("00:00");
  expect(host.querySelector(".room-scroll > button")).toBeNull();
  expect(host.querySelector(".room-grid button, .room-grid a, .room-divider")).toBeNull();
  click(".room-today");
  click(".room-work");
  expect(chat).not.toHaveBeenCalled();
  click("[data-room-chat]");
  expect(chat).toHaveBeenCalledOnce();
});

it("distinguishes empty boards from defaults, and swaps without reordering live frames", () => {
  const starter = starterRoom([]);
  expect(roomItems(starter)).toEqual(DEFAULT_ROOM_BUILTIN_ITEMS);
  expect(roomItems({ ...starter, itemsCustomized: true })).toEqual([]);
  const [clock, month] = DEFAULT_ROOM_BUILTIN_ITEMS;
  const swap = moveRoomItem(DEFAULT_ROOM_BUILTIN_ITEMS, { ...clock!, x: month!.x }, 12);
  expect(swap.map((i) => i.id)).toEqual(DEFAULT_ROOM_BUILTIN_ITEMS.map((i) => i.id));
  expect(swap[1]?.x).toBe(clock!.x);
  expect(arrange(swap, 12)).toEqual(swap);
  expect(roomItems({ ...starter, items: swap, itemsCustomized: true })).toEqual(swap);
});

it("renders portal art without raw styles, hiding previews independently from the custom icon", () => {
  const room = { environmentId: env, companionId: "segno" };
  const app = { id: "book", icon: "book" } as CompanionApp;
  const customCss = ".room-portal-title { font-weight: 700; }";
  const portal = {
    title: "서재",
    subtitle: "오늘의 기록",
    icon: "book",
    iconUrl: "/book.svg",
    background: "assets/bg.webp",
    backgroundUrl: "/room.webp",
    showPreview: false,
    customCss,
  };
  const renderPortal = (value: CompanionRoomState["portal"]) =>
    act(() =>
      root.render(
        <RoomPortal
          room={room}
          apps={[app]}
          portal={value}
          defaultTitle="세뇨의 방 열기"
          open={vi.fn()}
        />,
      ),
    );
  renderPortal(portal);
  const image = host.querySelector<HTMLImageElement>(".room-portal-image")!;
  expect(image.src).toBe("http://127.0.0.1:3773/room.webp");
  expect(host.querySelector<HTMLImageElement>(".room-tile-img")?.src).toBe(
    "http://127.0.0.1:3773/book.svg",
  );
  expect(host.querySelector("[data-room-portal-css]")).toBeNull();
  expect(host.querySelector(".room-portal-title")?.textContent).toBe(portal.title);
  expect(host.querySelector(".room-portal-subtitle")?.textContent).toBe(portal.subtitle);
  expect(host.querySelector(".room-preview")).toBeNull();
  act(() => {
    image.dispatchEvent(new Event("error"));
  });
  expect(host.querySelector(".room-portal-image")).toBeNull();
  renderPortal({ background: "new.png", icon: "draft.webp", showPreview: false });
  expect(host.querySelector(".room-portal img")).toBeNull();
  renderPortal(null);
  expect(host.querySelector(".room-portal-title")?.textContent).toBe("세뇨의 방 열기");
  expect(host.querySelector(".room-preview .room-tile")).toBeTruthy();
  expect(host.querySelector("[data-room-portal-css]")).toBeNull();
});
