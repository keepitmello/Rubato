// @vitest-environment jsdom
import type { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_ROOM_BUILTIN_ITEMS,
  roomWallpaperAssetPath,
  type CompanionApp,
  type CompanionRoomPatch,
  type CompanionRoomState,
} from "@t3tools/shared/rubatoCompanionApps";
import { getMobileThemeVariables, themeColorContrastRatio } from "@t3tools/shared/mobileTheme";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const s = vi.hoisted(() => ({
  post: vi.fn(),
  alert: vi.fn(),
  link: vi.fn(),
  share: vi.fn(),
  clip: vi.fn(),
  web: null as null | Record<string, unknown>,
  webs: [] as Array<Record<string, unknown>>,
  inject: vi.fn(),
  menus: [] as Array<{
    actions: Array<{ id: string; title?: string }>;
    onPressAction: (e: { nativeEvent: { event: string } }) => void;
  }>,

  locale: "ko-KR",
  os: "ios" as "ios" | "android",
  mode: "dark" as "light" | "dark",
  palette: "default",
  window: { width: 320, height: 568, fontScale: 1.5 },
}));
vi.mock("./rubatoHttp", () => ({
  postRubato: s.post,
  awaitPrepared: async () => ({ httpBaseUrl: "http://127.0.0.1:3773/" }),
}));
vi.mock("gt-react-native", () => ({ useLocale: () => s.locale }));
vi.mock("expo-clipboard", () => ({ setStringAsync: s.clip }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));
vi.mock("react-native-gesture-handler", () => {
  function gesture() {
    return {
      start: () => {},
      finish: (_: unknown, _success: boolean) => {},
      enabled() {
        return this;
      },
      minDuration() {
        return this;
      },
      runOnJS() {
        return this;
      },
      activateAfterLongPress() {
        return this;
      },
      activeOffsetY() {
        return this;
      },
      onStart(fn: () => void) {
        this.start = fn;
        return this;
      },
      onUpdate() {
        return this;
      },
      onEnd(fn: (event: unknown, success: boolean) => void) {
        this.finish = fn;
        return this;
      },
      onFinalize() {
        return this;
      },
    };
  }
  return {
    Gesture: { LongPress: gesture, Pan: gesture },
    GestureHandlerRootView: ({ children }: { children: ReactNode }) => <>{children}</>,
    GestureDetector: ({
      children,
      gesture: g,
    }: {
      children: ReactNode;
      gesture: ReturnType<typeof gesture>;
    }) => (
      <div
        data-gesture=""
        onContextMenu={g.start}
        onDoubleClick={(e) => g.finish({ translationX: e.clientX, translationY: e.clientY }, true)}
      >
        {children}
      </div>
    ),
  };
});
vi.mock("@react-native-menu/menu", () => ({
  MenuView: (p: {
    children: ReactNode;
    actions: Array<{ id: string; title?: string }>;
    onPressAction: (e: { nativeEvent: { event: string } }) => void;
  }) => {
    s.menus.push({ actions: p.actions, onPressAction: p.onPressAction });
    return <div>{p.children}</div>;
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeId: s.palette,
    themeAppearance: s.mode,
    themeVariables: {
      "--color-sheet-solid": "#111",
      "--color-foreground": "#eee",
      "--color-border": "#333",
      "--color-primary": "#06f",
    },
  }),
}));
vi.mock("../../lib/useUniwindTheme", () => ({
  useUniwindTheme: () => getMobileThemeVariables(s.mode === "dark" ? "nocturne" : "ocean", s.mode),
}));
vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children, onLayout }: { children: ReactNode; onLayout?: (e: unknown) => void }) => (
      <div
        ref={(node) => {
          if (!node || !onLayout) return;
          const wrapper = node.parentElement!;
          const n = [...wrapper.parentElement!.children].indexOf(wrapper);
          onLayout({ nativeEvent: { layout: { x: n * 120, y: 0, width: 100, height: 100 } } });
        }}
      >
        {children}
      </div>
    ),
  },
  FadeInDown: { duration: () => undefined },
  useReducedMotion: () => true,
  useSharedValue: () => ({}),
  useAnimatedStyle: () => ({}),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({
    name,
    tintColor,
    size,
  }: {
    name: string | { ios: string; android: string };
    tintColor?: string;
    size?: number;
  }) => (
    <i
      data-icon={typeof name === "string" ? name : name[s.os]}
      data-tint={tintColor}
      data-size={size}
    />
  ),
}));
vi.mock("@tabler/icons-react-native/IconLayoutGridFilled", () => ({
  default: ({ color, size }: { color: string; size: number }) => (
    <i data-icon="grid" data-tint={color} data-size={size} />
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("expo-image", () => ({
  Image: ({ source, onError }: { source?: { uri?: string }; onError?: () => void }) => (
    <img data-expo-image="" src={source?.uri} alt="" onError={onError} />
  ),
}));
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children: ReactNode }) => <svg>{children}</svg>,
  Path: "path",
  Circle: "circle",
  Text: "text",
  Defs: "defs",
  LinearGradient: "lineargradient",
  RadialGradient: "radialgradient",
  Rect: "rect",
  Stop: "stop",
}));
vi.mock("react-native-webview", async () => {
  const React = await import("react");
  return {
    WebView: React.forwardRef((props: Record<string, unknown>, ref) => {
      s.web = props;
      s.webs.push(props);
      React.useImperativeHandle(ref, () => ({ injectJavaScript: s.inject }));
      return (
        <div
          data-mobile-webview=""
          data-uri={String((props.source as { uri?: string } | undefined)?.uri ?? "")}
        />
      );
    }),
  };
});
vi.mock("react-native", () => {
  const box = ({
    children,
    accessibilityLabel,
    style,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    style?: { width?: number; marginRight?: number };
  }) => (
    <div aria-label={accessibilityLabel} data-width={style?.width} data-inset={style?.marginRight}>
      {children}
    </div>
  );
  return {
    useWindowDimensions: () => s.window,
    Platform: {
      get OS() {
        return s.os;
      },
    },
    StyleSheet: {
      hairlineWidth: 0.5,
      absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
    },
    Alert: { alert: s.alert },
    Linking: { openURL: s.link },
    Share: { share: s.share },
    Modal: box,
    View: box,
    ScrollView: box,
    ActivityIndicator: () => null,
    TextInput: ({
      value,
      onChangeText,
      accessibilityLabel,
    }: {
      value?: string;
      onChangeText?: (v: string) => void;
      accessibilityLabel?: string;
    }) => (
      <input
        aria-label={accessibilityLabel}
        value={value ?? ""}
        onChange={(e) => onChangeText?.(e.target.value)}
      />
    ),
    Pressable: ({
      children,
      onPress,
      accessibilityLabel,
      disabled,
      style,
    }: {
      disabled?: boolean;
      style?: Record<string, unknown>;
      children?: ReactNode;
      onPress?: () => void;
      accessibilityLabel?: string;
    }) => (
      <button
        type="button"
        aria-label={accessibilityLabel}
        disabled={disabled}
        onClick={onPress}
        data-tile={JSON.stringify(style)}
      >
        {children}
      </button>
    ),
  };
});

import {
  allowAppNavigation,
  AppLaunchCard,
  buildAppTheme,
  RoomAppsGrid,
  RoomAppViewer,
  roomHomeActions,
  safeExternalUrl,
  useRoomApps,
} from "./RoomApps";
import { appLaunchId } from "@t3tools/shared/rubatoCompanionApps";
import { roomItems } from "./roomModel";

const env = "mac" as EnvironmentId;
const system = {
  // A legacy portrait supplied by a caller must never appear in the clock.
  avatar: <span data-avatar="" />,
  title: "Segno",
  status: "idle" as const,
  active: true,
};
const pinned: CompanionApp = {
  id: "notes",
  name: "Notes",
  version: "1",
  description: "Daily",
  icon: "notes",
  mode: "server",
  permissions: ["clipboard", "share", "notify", "message"],
  pinned: true,
  lastOpenedAt: null,
  status: "running",
};
const recent: CompanionApp = {
  id: "map",
  name: "Map",
  version: "1",
  description: "Saved spots",
  icon: "map",
  mode: "static",
  permissions: [],
  pinned: false,
  lastOpenedAt: null,
  status: "error",
  error: "Port bind failed",
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  s.menus.length = 0;
  s.web = null;
  s.webs.length = 0;

  s.os = "ios";
  s.window = { width: 320, height: 568, fontScale: 1.5 };
  s.mode = "dark";
  s.palette = "default";
  s.share.mockResolvedValue({ action: "sharedAction" });
  s.clip.mockResolvedValue(undefined);
  s.link.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("parses launch markers, validates theme color keys, allows blob/data and native deep links, and blocks dangerous schemes", () => {
  expect(appLaunchId("[[rubato-app:spot-map]]")).toBe("spot-map");
  expect(
    roomItems(
      [
        {
          id: "m1",
          role: "assistant",
          text: "[[rubato-app:spot-map]]",
          createdAt: "2027-01-01T00:00:00Z",
          streaming: false,
        },
      ],
      [],
    ).map((i) => i.kind),
  ).toEqual(["separator", "bubble"]);
  const mixed = roomItems(
    [
      {
        id: "m2",
        role: "assistant",
        text: "Try this\n[[rubato-app:spot-map]]",
        createdAt: "2027-01-01T00:00:00Z",
        streaming: false,
      },
    ],
    [],
  );
  expect(mixed.flatMap((item) => (item.kind === "bubble" ? [appLaunchId(item.text)] : []))).toEqual(
    [null, "spot-map"],
  );
  const theme = buildAppTheme("dark", "ocean", "ko", {
    "--color-border": "#333",
    "--color-sheet-solid": "#111",
  });
  expect(Object.keys(theme.colors)).toEqual([
    "background",
    "foreground",
    "card",
    "muted",
    "muted-foreground",
    "primary",
    "primary-foreground",
    "border",
    "accent",
    "destructive",
  ]);
  expect(theme.colors.border).toBe("#333");
  const ticket = "http://127.0.0.1:3773/rubato/companion-apps/segno/map/?__rubato_ticket=t1";
  expect(
    allowAppNavigation("http://127.0.0.1:3773/rubato/companion-apps/segno/map/~s1/a.html", ticket),
  ).toBe("allow");
  expect(allowAppNavigation("blob:http://127.0.0.1:3773/export-1", ticket)).toBe("allow");
  expect(allowAppNavigation("data:text/csv;base64,YSxi", ticket)).toBe("allow");
  expect(
    allowAppNavigation("http://127.0.0.1:3773/rubato/companion-apps/segno/other/", ticket),
  ).toBe("external");
  for (const deep of [
    "kakaomap://look?p=37.5,127.0",
    "nmap://place?lat=37.5&lng=127.0",
    "maps://?q=Seoul",
    "tel:02-123-4567",
    "mailto:test@example.com",
    "geo:37.5,127.0",
  ]) {
    expect(allowAppNavigation(deep, ticket)).toBe("external");
    expect(safeExternalUrl(deep)).toBeTruthy();
  }
  expect(allowAppNavigation("file:///etc/passwd", ticket)).toBe("block");
  expect(allowAppNavigation("javascript:alert(1)", ticket)).toBe("block");
  expect(safeExternalUrl("file:///etc/passwd")).toBeNull();
  expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
});

it("opens launch cards and retries a failed list", async () => {
  const onOpen = vi.fn();
  const onRetry = vi.fn();
  await act(async () =>
    root.render(
      <AppLaunchCard app={undefined} loaded={false} failed onRetry={onRetry} onOpen={onOpen} />,
    ),
  );
  expect(host.textContent).toContain("미니앱 상태를 확인할 수 없어요.");
  expect(host.textContent).not.toContain("더 이상 사용할 수 없는");
  await act(async () => host.querySelector("button")!.click());
  expect(onRetry).toHaveBeenCalledTimes(1);
  await act(async () =>
    root.render(<AppLaunchCard app={{ ...pinned, icon: "📝" }} onOpen={onOpen} />),
  );
  expect(host.querySelector("svg path")).toBeTruthy();
  expect(host.textContent).not.toContain("📝");
  await act(async () => host.querySelector("button")!.click());
  expect(onOpen).toHaveBeenCalledWith("notes");
});

it("unlocks WebView storage/deep links, allows local SDK calls without alerts, forwards errors, and recovers from 401", async () => {
  let n = 0;
  s.post.mockImplementation(async (_e, _r, _a, body: { action: string; method?: string }) => {
    if (body.action === "open")
      return { url: `/rubato/companion-apps/segno/notes/?__rubato_ticket=t${++n}`, app: pinned };
    if (body.action === "host" && body.method === "home.read")
      throw new Error("ENOENT: missing diary.md");
    return { result: true };
  });
  const onClose = vi.fn();
  const onTweak = vi.fn();
  const onOpenApp = vi.fn(({ appId }: { appId: string }) => appId === "map");
  const onRoomChanged = vi.fn();
  const render = (app: CompanionApp = pinned) =>
    act(async () =>
      root.render(
        <RoomAppViewer
          environmentId={env}
          companionId="segno"
          app={app}
          onOpenApp={onOpenApp}
          onRoomChanged={onRoomChanged}
          onClose={onClose}
          onTweak={onTweak}
          onPin={vi.fn()}
          onRestart={vi.fn()}
          onRemove={vi.fn()}
        />,
      ),
    );
  await render(pinned);
  expect(s.web).toMatchObject({
    source: { uri: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/?__rubato_ticket=t1" },
    domStorageEnabled: true,
    sharedCookiesEnabled: true,
    thirdPartyCookiesEnabled: true,
    javaScriptCanOpenWindowsAutomatically: true,
    allowsLinkPreview: true,
    allowFileAccess: false,
  });
  expect(s.web?.incognito).toBeUndefined();
  expect(s.web?.dataDetectorTypes).toBeUndefined();

  // Deep links open natively via Linking.openURL.
  const nav = s.web!.onShouldStartLoadWithRequest as (e: { url: string }) => boolean;
  expect(nav({ url: "kakaomap://look?p=37.5,127.0" })).toBe(false);
  expect(s.link).toHaveBeenCalledWith("kakaomap://look?p=37.5,127.0");
  expect(nav({ url: "blob:http://127.0.0.1:3773/csv" })).toBe(true);

  const send = (id: string, method: string, params: Record<string, unknown> = {}) =>
    act(async () =>
      (s.web!.onMessage as (e: unknown) => Promise<void>)({
        nativeEvent: {
          url: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/~s1/",
          data: JSON.stringify({ type: "rubato-app", id, method, params }),
        },
      }),
    );
  await send("1", "clipboard", { text: "hi" });
  expect(s.clip).toHaveBeenCalledWith("hi");
  await send("2", "share", { text: "go", url: "https://example.org" });
  expect(s.share).toHaveBeenCalledWith({ message: "go", url: "https://example.org/" });
  // Local app bypasses permissions gate and forwards real server error messages.
  await send("3", "home.read", { path: "a.md" });
  expect(s.inject.mock.calls.at(-1)![0]).toContain("ENOENT: missing diary.md");
  await send("4", "data.read", { path: "a.json" });
  expect(s.post).toHaveBeenLastCalledWith(
    env,
    "/rubato/companion",
    "apps",
    {
      companionId: "segno",
      action: "host",
      appId: "notes",
      method: "data.read",
      params: { path: "a.json" },
    },
    expect.anything(),
  );
  // Message sends directly without any blocking Alert.alert confirmation.
  await send("5", "message", { text: "check" });
  expect(s.alert).not.toHaveBeenCalled();
  expect(s.post).toHaveBeenLastCalledWith(
    env,
    "/rubato/companion",
    "apps",
    {
      companionId: "segno",
      action: "host",
      appId: "notes",
      method: "message",
      params: { text: "check" },
    },
    expect.anything(),
  );
  // Host SDK apps.open launches another mini app and validates existence; room.set refreshes Room.
  await send("6", "apps.open", { appId: "map", mode: "tab" });
  expect(onOpenApp).toHaveBeenCalledWith({ appId: "map", mode: "tab" });
  expect(s.inject.mock.calls.at(-1)![0]).toContain('\\"result\\":true');
  await send("7", "apps.open", { appId: "unknown" });
  expect(s.inject.mock.calls.at(-1)![0]).toContain("Mini app not found");
  await send("8", "room.set", { defaultView: "room" });
  expect(onRoomChanged).toHaveBeenCalledTimes(1);
  // Oversized message (>10 MB) returns an explicit error instead of silently dropping.
  await act(async () =>
    (s.web!.onMessage as (e: unknown) => Promise<void>)({
      nativeEvent: {
        url: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/~s1/",
        data: `{"type":"rubato-app","id":"big","method":"data.write","params":{"text":"${"x".repeat(10 * 1024 * 1024)}"}}`,
      },
    }),
  );
  expect(s.inject.mock.calls.at(-1)![0]).toContain("Message too large");

  // 401 session expiry auto-requests a fresh ticket instead of crashing to error screen.
  await act(async () =>
    (s.web!.onHttpError as (e: unknown) => void)({ nativeEvent: { statusCode: 401 } }),
  );
  expect(s.web?.source).toEqual({
    uri: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/?__rubato_ticket=t2",
  });
  await act(async () => (s.web!.onLoadEnd as () => void)());

  s.mode = "light";
  s.palette = "ocean";
  await render(pinned);
  expect(s.inject.mock.calls.at(-1)![0]).toContain("ocean");
  await act(async () =>
    (host.querySelector('button[aria-label="새로고침"]') as HTMLButtonElement).click(),
  );
  expect(s.web?.source).toEqual({
    uri: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/?__rubato_ticket=t3",
  });
  await act(async () =>
    (host.querySelector('button[aria-label="변경 요청하기"]') as HTMLButtonElement).click(),
  );
  expect(onTweak).toHaveBeenCalledWith("‘Notes’ 미니앱에서 바꾸고 싶은 게 있어요.");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("handles offline lists, seeds old lists, renders the dock, and restores the default Room", async () => {
  let latest: ReturnType<typeof useRoomApps> | null = null;
  function Probe({ envId }: { envId: EnvironmentId }) {
    latest = useRoomApps(envId, "segno", true);
    return null;
  }
  s.post.mockRejectedValueOnce(new Error("offline"));
  await act(async () => root.render(<Probe envId={"mac-offline" as EnvironmentId} />));
  expect(latest!.failed).toBe(true);
  expect(latest!.loaded).toBe(false);

  s.post.mockResolvedValue({
    apps: [pinned],
    tabs: [
      { id: "chat", kind: "chat", label: "Chat" },
      { id: "notes", kind: "app", label: "노트", appId: "notes", icon: "notes" },
    ],
    defaultTab: "notes",
  });
  await act(async () => root.render(<Probe envId={"mac-persist" as EnvironmentId} />));
  expect(latest!.loaded).toBe(true);
  expect(latest!.layout?.dock).toEqual(["notes"]);
  expect(latest!.layout?.defaultView).toBe("chat");
  const layout = {
    ...latest!.layout!,
    shellAppId: null,
    items: [
      ...latest!.layout!.items,
      { kind: "widget" as const, appId: recent.id, id: "map-card", x: 0, y: 2, w: 4, h: 2 },
    ],
  };
  s.post.mockResolvedValue({ apps: [pinned, recent], room: layout });
  await act(async () => {
    await latest!.change("undo_shell", { reset: true });
  });
  expect(s.post).toHaveBeenCalledWith(
    "mac-persist",
    "/rubato/companion",
    "apps",
    expect.objectContaining({ action: "undo_shell", reset: true }),
    expect.anything(),
  );
  const open = vi.fn(),
    chat = vi.fn();
  const shell = latest!;
  await act(async () =>
    root.render(
      <RoomAppsGrid
        system={system}
        onTweak={vi.fn()}
        Dock={({ children }) => <div>{children}</div>}
        shell={shell}
        onOpen={open}
        onChat={chat}
        top={80}
      />,
    ),
  );
  expect(host.textContent).toContain("Saved spots");
  const notes = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Notes"]');
  expect(notes.length).toBe(2);
  await act(async () => notes[1]!.click());
  expect(open).toHaveBeenCalledWith("notes");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="대화"]')!.click(),
  );
  expect(chat).toHaveBeenCalledOnce();
  // The drawer lists only installed mini apps, not built-in shortcuts.
  const tap = (label: string) =>
    act(async () =>
      host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
    );
  expect(host.textContent).not.toContain("Segno");
  await tap("미니앱");
  expect(host.textContent).toContain("Map");
  expect(host.textContent).not.toContain("Saved spots");
  await tap("닫기");
  expect(host.textContent).toContain("Saved spots");
});

it("keeps dock membership separate from legacy pins and confirms removal", async () => {
  const onPin = vi.fn(async () => {}),
    onShell = vi.fn(async () => {}),
    onClose = vi.fn(),
    onRemove = vi.fn(async () => {}),
    onStop = vi.fn(async () => {}),
    onRestart = vi.fn(async () => {});
  s.post.mockResolvedValue({ url: "/notes", app: pinned });
  await act(async () =>
    root.render(
      <RoomAppViewer
        environmentId={env}
        companionId="segno"
        app={pinned}
        docked={false}
        onPin={onPin}
        onShell={onShell}
        onClose={onClose}
        onTweak={vi.fn()}
        onRemove={onRemove}
        onRestart={onRestart}
        onStop={onStop}
      />,
    ),
  );
  const menu = s.menus.at(-1)!;
  expect(menu.actions.map((a) => a.title)).toEqual([
    "독에 고정",
    "기본 OS 셸로 쓰기",
    "중지",
    "다시 시작",
    "제거하기",
  ]);
  for (const event of ["pin", "shell", "stop", "restart", "remove"])
    await act(async () => menu.onPressAction({ nativeEvent: { event } }));
  expect(onPin).toHaveBeenCalledWith(pinned, true);
  expect(onShell).toHaveBeenCalledOnce();
  expect(onStop).toHaveBeenCalledWith(pinned);
  expect(onRestart).toHaveBeenCalledWith(pinned);
  expect(onRemove).not.toHaveBeenCalled();
  await act(async () => s.alert.mock.calls.at(-1)![2][1].onPress());
  expect(onRemove).toHaveBeenCalledWith(pinned);
});

it("renders custom app icons and Room wallpapers (companion asset, gradient, and fallback) on mobile", async () => {
  const withIcon: CompanionApp = {
    ...pinned,
    iconUrl: "/rubato/companion-apps/segno/_icon/notes?v=7",
  };
  await act(async () =>
    root.render(<AppLaunchCard app={withIcon} baseUrl="http://127.0.0.1:3773" onOpen={vi.fn()} />),
  );
  const cardImg = host.querySelector<HTMLImageElement>("img[data-expo-image]");
  expect(cardImg?.src).toBe("http://127.0.0.1:3773/rubato/companion-apps/segno/_icon/notes?v=7");
  await act(async () => {
    cardImg!.dispatchEvent(new Event("error"));
  });
  expect(host.querySelector("img[data-expo-image]")).toBeNull();
  expect(host.querySelector("svg")).toBeTruthy();

  const makeShell = (wallpaper?: string | null) => ({
    apps: [withIcon, recent],
    layout: {
      dock: [withIcon.id],
      items: [
        { kind: "app" as const, id: "app-notes", appId: withIcon.id, x: 0, y: 0, w: 2, h: 2 },
        { kind: "widget" as const, id: "w-notes", appId: withIcon.id, x: 2, y: 0, w: 4, h: 2 },
      ],
      shellAppId: null,
      defaultView: "room" as const,
      ...(wallpaper
        ? {
            wallpaper,
            ...(wallpaper === "assets/bg.webp"
              ? {
                  wallpaperUrl:
                    "/rubato/companion-apps/segno/_asset?path=assets%2Fbg.webp&__rubato_media=tok1",
                }
              : {}),
          }
        : {}),
      canUndo: Boolean(wallpaper),
    },
    loaded: true,
    failed: false,
    baseUrl: "http://127.0.0.1:3773",
    environmentId: env,
    companionId: "segno",
    refresh: vi.fn(),
    change: vi.fn(async () => {}),
    pin: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    restart: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  });

  s.post.mockImplementation(async (_e, _r, _a, body: { action: string; method?: string }) => {
    if (body.action === "host" && body.method === "apps.url") {
      return {
        result: {
          app: withIcon,
          url: "/rubato/companion-apps/segno/notes/?__rubato_ticket=w1",
        },
      };
    }
    return { result: true };
  });

  await act(async () =>
    root.render(
      <RoomAppsGrid
        system={system}
        onTweak={vi.fn()}
        Dock={({ children }) => <div>{children}</div>}
        shell={makeShell("assets/bg.webp")}
        onOpen={vi.fn()}
        onChat={vi.fn()}
        top={80}
      />,
    ),
  );
  const imgs = [...host.querySelectorAll<HTMLImageElement>("img[data-expo-image]")].map(
    (el) => el.src,
  );
  expect(imgs).toContain(
    "http://127.0.0.1:3773/rubato/companion-apps/segno/_asset?path=assets%2Fbg.webp&__rubato_media=tok1",
  );
  expect(host.querySelector('[id="room-upper"]')).toBeNull();
  expect(
    imgs.filter((u) => u === "http://127.0.0.1:3773/rubato/companion-apps/segno/_icon/notes?v=7")
      .length,
  ).toBe(3);

  await act(async () =>
    root.render(
      <RoomAppsGrid
        system={system}
        onTweak={vi.fn()}
        Dock={({ children }) => <div>{children}</div>}
        shell={makeShell("linear-gradient(135deg, #102030, #304050)")}
        onOpen={vi.fn()}
        onChat={vi.fn()}
        top={80}
      />,
    ),
  );
  expect(host.querySelector("lineargradient")).toBeTruthy();
});

it("renders live widget WebViews on mobile Room with unlocked props, SDK bridge, expand-to-fullscreen, and offline fallback", async () => {
  const widgetApp: CompanionApp = {
    ...pinned,
    id: "weather",
    name: "날씨 위젯",
    description: "실시간 날씨",
    mode: "static",
    status: "ready",
  };
  const brokenApp: CompanionApp = {
    ...recent,
    id: "broken",
    name: "오프라인 위젯",
    description: "연결 대기 중",
  };
  s.post.mockImplementation(
    async (_e, _r, _a, body: { action: string; appId?: string; method?: string }) => {
      if (body.action === "host" && body.method === "apps.url" && body.appId === "weather") {
        return {
          result: {
            app: widgetApp,
            url: "/rubato/companion-apps/segno/weather/?__rubato_ticket=wt1",
          },
        };
      }
      if (body.action === "host" && body.method === "apps.url" && body.appId === "broken") {
        throw new Error("Server unreachable");
      }
      return { result: true };
    },
  );
  const onOpen = vi.fn();
  const refresh = vi.fn();
  const shell = {
    apps: [widgetApp, brokenApp, pinned],
    layout: {
      dock: [widgetApp.id],
      items: [
        { kind: "widget" as const, id: "w-weather", appId: "weather", x: 0, y: 0, w: 4, h: 2 },
        { kind: "widget" as const, id: "w-broken", appId: "broken", x: 0, y: 2, w: 4, h: 2 },
      ],
      shellAppId: null,
      defaultView: "room" as const,
      canUndo: false,
    },
    loaded: true,
    failed: false,
    baseUrl: "http://127.0.0.1:3773",
    environmentId: env,
    companionId: "segno",
    refresh,
    change: vi.fn(async () => {}),
    pin: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    restart: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  };

  await act(async () =>
    root.render(
      <RoomAppsGrid
        system={system}
        onTweak={vi.fn()}
        Dock={({ children }) => <div>{children}</div>}
        shell={shell}
        onOpen={onOpen}
        onChat={vi.fn()}
        top={80}
      />,
    ),
  );

  // Live widget requests its apps.url ticket and renders an inline WebView with unlocked props and no incognito.
  const webviewEl = host.querySelector<HTMLDivElement>('[data-mobile-webview=""]');
  expect(webviewEl?.dataset.uri).toBe(
    "http://127.0.0.1:3773/rubato/companion-apps/segno/weather/?__rubato_ticket=wt1",
  );
  const widgetWeb = s.webs.find(
    (w) =>
      (w.source as { uri?: string } | undefined)?.uri ===
      "http://127.0.0.1:3773/rubato/companion-apps/segno/weather/?__rubato_ticket=wt1",
  )!;
  expect(widgetWeb).toMatchObject({
    domStorageEnabled: true,
    sharedCookiesEnabled: true,
    thirdPartyCookiesEnabled: true,
    javaScriptEnabled: true,
    javaScriptCanOpenWindowsAutomatically: true,
    allowsLinkPreview: true,
    nestedScrollEnabled: true,
    allowFileAccess: false,
  });
  expect(widgetWeb.incognito).toBeUndefined();

  // Theme sync & SDK bridge work inside the live widget WebView.
  await act(async () => (widgetWeb.onLoadEnd as () => void)());
  expect(s.inject.mock.calls.at(-1)![0]).toContain("rubato-theme");
  await act(async () =>
    (widgetWeb.onMessage as (e: unknown) => Promise<void>)({
      nativeEvent: {
        url: "http://127.0.0.1:3773/rubato/companion-apps/segno/weather/~s1/",
        data: JSON.stringify({
          type: "rubato-app",
          id: "w-open",
          method: "apps.open",
          params: { appId: "notes" },
        }),
      },
    }),
  );
  expect(onOpen).toHaveBeenCalledWith("notes");

  // Compact header bar expand button launches fullscreen modal via onOpen(app.id).
  const expandBtn = host.querySelector<HTMLButtonElement>(
    'button[aria-label="날씨 위젯, 전체 화면으로 보기"]',
  )!;
  expect(expandBtn).toBeTruthy();
  await act(async () => expandBtn.click());
  expect(onOpen).toHaveBeenCalledWith("weather");

  // Offline / failing widget shows clean fallback description + retry/open controls instead of crashing.
  expect(host.textContent).toContain("오프라인 위젯");
  expect(host.textContent).toContain("연결 대기 중");
  expect(
    host.querySelector<HTMLButtonElement>('button[aria-label="오프라인 위젯, 다시 시도"]'),
  ).toBeTruthy();
});

it.each(["ios", "android"] as const)(
  "keeps %s widgets read-only and the empty drawer inside Room with zero installed apps",
  async (os) => {
    s.os = os;
    s.mode = os === "ios" ? "light" : "dark";
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 0, 2, 9, 43, 59));
    const chat = vi.fn(),
      draft = vi.fn(),
      launch = vi.fn();
    const row = { date: "2027-01-02", headline: "준비한 자료" };
    s.post.mockImplementation(async (_env, _route, action) => {
      if (action === "apps") return { apps: [] };
      if (action === "companion-memory") return { records: [row] };
      throw new Error(action);
    });
    function Home({ working }: { working: boolean }) {
      const shell = useRoomApps(env, "segno", true);
      return (
        <RoomAppsGrid
          shell={shell}
          top={56}
          Dock={({ children }) => <div data-dock="">{children}</div>}
          system={{ ...system, status: working ? "working" : "idle" }}
          onTweak={draft}
          onChat={chat}
          onOpen={launch}
        />
      );
    }
    const button = (label: string) =>
      host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const tap = async (label: string) => act(async () => button(label)!.click());
    try {
      await act(async () => root.render(<Home working={false} />));
      expect(host.querySelector('[aria-label="09:43"]')).toBeTruthy();
      expect(host.textContent).toContain("Segno");
      expect(host.textContent).toContain("대기 중");
      expect(host.querySelector("lineargradient")).not.toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      await act(async () => root.render(<Home working />));
      expect(host.querySelector('[aria-label="09:44"]')).toBeTruthy();
      expect(host.textContent).toContain("작업 중");
      expect(host.textContent).toContain(row.headline);
      expect(host.textContent).toContain(row.date);
      expect(host.querySelector("[data-inset]")?.getAttribute("data-inset")).toBe("0");
      expect(host.querySelectorAll("button")).toHaveLength(3);
      expect(
        [...host.querySelectorAll("[data-dock] button")].map((b) => b.getAttribute("aria-label")),
      ).toEqual(["대화", "새 미니앱 요청하기", "미니앱"]);
      expect(host.querySelector("[data-avatar], img")).toBeNull();
      const tiles = [...host.querySelectorAll<HTMLButtonElement>("[data-dock] button")].map(
        (control) => {
          const style = JSON.parse(control.dataset.tile!);
          const glyph = control.querySelector<HTMLElement>("[data-icon]")!.dataset;
          expect(style.width).toBeGreaterThanOrEqual(56);
          expect(style.height).toBe(style.width);
          expect(style.borderCurve).toBe("continuous");
          expect(style.borderRadius).toBeGreaterThan(style.width / 4);
          expect(style.borderRadius).toBeLessThan(style.width / 3);
          expect(Number(glyph.size)).toBeGreaterThanOrEqual(style.width / 2);
          expect(
            themeColorContrastRatio(style.backgroundColor, glyph.tint!),
          ).toBeGreaterThanOrEqual(3);
          return glyph.icon;
        },
      );
      expect(tiles).toEqual([os === "ios" ? "message.fill" : "chat_bubble", "plus", "grid"]);
      // A short viewport reserves the full Dock width outside the widget scroll area.
      s.window = { width: 568, height: 320, fontScale: 1.5 };
      await act(async () => root.render(<Home key="wide" working />));
      const inset = Number(host.querySelector("[data-inset]")?.getAttribute("data-inset"));
      expect(inset).toBeGreaterThan(0);
      expect(host.querySelector("[data-dock]")?.parentElement?.dataset.width).toBe(String(inset));
      await tap("미니앱");
      expect(host.textContent).toContain("아직 미니앱이 없어요.");
      expect(host.querySelectorAll("[data-dock] button")).toHaveLength(3);
      expect(button("방 편집하기")).toBeTruthy();
      expect(chat).not.toHaveBeenCalled();
      expect(draft).not.toHaveBeenCalled();
      await tap("닫기");
      expect(host.textContent).not.toContain("아직 미니앱이 없어요.");
      expect(host.querySelector('[aria-label="09:44"]')).toBeTruthy();
      await tap("새 미니앱 요청하기");
      expect(draft).toHaveBeenCalledWith(expect.stringContaining("미니앱"));
      await tap("대화");
      expect(chat).toHaveBeenCalledOnce();
      expect(launch).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.render(null));
      vi.useRealTimers();
    }
  },
);

it("turns the calendar and the clock together at local midnight, even without records", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2028, 1, 29, 23, 59, 59));
  function Home() {
    const shell = useRoomApps(null, "segno", true);
    return (
      <RoomAppsGrid
        shell={shell}
        top={56}
        Dock={({ children }) => <div>{children}</div>}
        system={system}
        onTweak={vi.fn()}
        onChat={vi.fn()}
        onOpen={vi.fn()}
      />
    );
  }
  try {
    await act(async () => root.render(<Home />));
    expect(host.querySelector('[aria-label="23:59"]')).toBeTruthy();
    const month = () => host.querySelector('[aria-label*="2028"]')!;
    expect(month().getAttribute("aria-label")).toContain("2월 29일");
    expect(month().textContent).toMatch(/272829$/);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(host.querySelector('[aria-label="00:00"]')).toBeTruthy();
    expect(month().getAttribute("aria-label")).toContain("3월 1일");
    expect(month().textContent).toMatch(/293031$/);
    expect(host.textContent).not.toContain("최근 기록");
    expect(host.textContent).toContain("Segno");
  } finally {
    await act(async () => root.render(null));
    vi.useRealTimers();
  }
});

it("keeps the clock, status and Dock when neither the app list nor records are available", async () => {
  s.post.mockRejectedValue(new Error("offline"));
  function Home() {
    const shell = useRoomApps(env, "segno", true);
    return (
      <RoomAppsGrid
        shell={shell}
        top={56}
        Dock={({ children }) => <div>{children}</div>}
        system={{ ...system, status: "disconnected" }}
        onTweak={vi.fn()}
        onChat={vi.fn()}
        onOpen={vi.fn()}
      />
    );
  }
  await act(async () => root.render(<Home />));
  expect(host.textContent).toContain("오프라인");
  expect(host.textContent).not.toContain("최근 기록");
  expect(host.querySelector('[aria-label*=":"]')).toBeTruthy();
  s.post.mockResolvedValue({ apps: [], records: [] });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="다시 시도"]')!.click(),
  );
  expect(host.textContent).not.toContain("미니앱 목록을 불러올 수 없어요.");
  expect(host.querySelectorAll("button")).toHaveLength(3);
});

it("offers Reset even when the portal or chat theme is the only customization", () => {
  const layout: CompanionRoomState = {
    items: [], dock: [], defaultView: "room", canUndo: false, shellAppId: null,
  };
  const undo = vi.fn();
  const actions = (changes: Partial<CompanionRoomState>) =>
    roomHomeActions({ ...layout, ...changes }, (key) => key, undo);
  expect(actions({})).toEqual([]);
  expect(actions({ canUndo: true }).map((action) => action.id)).toEqual(["undo"]);
  for (const change of [{ portal: { title: "밤" } }, { chatTheme: { accent: "#123456" } }]) {
    const menu = actions(change);
    expect(menu.map((action) => action.id)).toEqual(["reset"]);
    menu[0]!.run();
    expect(undo).toHaveBeenLastCalledWith(true);
  }
});

async function editable(initial: Partial<CompanionRoomState> = {}, apps: CompanionApp[] = []) {
  let room: CompanionRoomState = {
    items: [],
    dock: [],
    defaultView: "room",
    canUndo: false,
    shellAppId: null,
    ...initial,
  };
  const save = vi.fn(async (patch: CompanionRoomPatch) => {
    room = {
      ...room,
      ...(patch.items !== undefined && {
        items: patch.items ?? [],
        itemsCustomized: patch.items !== null,
      }),
      ...(patch.dock !== undefined && { dock: patch.dock ?? [] }),
      ...(patch.wallpaper !== undefined && { wallpaper: patch.wallpaper }),
      canUndo: true,
    };
    return { room };
  });
  s.post.mockImplementation(async (_env, _route, method, { action, companionId, ...patch }) => {
    if (method === "panel")
      return { leads: [{ sessionId: "1", state: "asked", title: "검토 요청", since: 1 }] };
    if (method === "companion-memory")
      return { records: [{ date: "2027-01-03", headline: "오늘의 기록" }] };
    if (action === "list") return { room, apps };
    if (action === "set_room") return save(patch);
    if (action === "host") return { result: { url: "/notes", app: pinned } };
    throw new Error(action);
  });
  const launch = vi.fn();
  function Home() {
    const shell = useRoomApps(env, "segno", true);
    return (
      <RoomAppsGrid
        shell={shell}
        system={system}
        top={56}
        onOpen={launch}
        onChat={vi.fn()}
        onTweak={vi.fn()}
        Dock={({ children }) => <div data-dock="">{children}</div>}
      />
    );
  }
  await act(async () => root.render(<Home />));
  const button = (label: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const tap = async (...labels: string[]) => {
    for (const label of labels) {
      expect(button(label), label).toBeTruthy();
      await act(async () => button(label).click());
    }
  };
  const hold = () =>
    act(async () => {
      host
        .querySelector("[data-gesture]")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
  const drag = (label: string, dx: number) =>
    act(async () => {
      button(label)
        .closest("[data-gesture]")!
        .dispatchEvent(new MouseEvent("dblclick", { clientX: dx, bubbles: true }));
    });
  const type = (label: string, value: string) =>
    act(async () => {
      const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  return { tap, hold, drag, type, button, save, launch };
}

it("keeps a long-press edit local until Done, saves a dragged, resized grid and honors an intentionally empty layout", async () => {
  const { hold, tap, drag, save, launch } = await editable();
  expect(host.textContent).toContain("검토 요청");
  expect(host.textContent).toContain("답변 필요");
  expect(host.textContent).toContain("오늘의 기록");
  await hold();
  await drag("시계, 방 편집하기", 120);
  await tap("달력, 방 편집하기", "크게", "닫기", "작업, 방에서 빼기");
  expect(save).not.toHaveBeenCalled();
  await tap("완료");
  const items = save.mock.calls[0]![0].items!;
  expect(items.map((i) => i.appId)).toEqual(["calendar", "clock", "records"]);
  expect(items[0]).toMatchObject({ x: 0, y: 0, w: 6, h: 4, builtin: "calendar" });
  expect(items[1]).toMatchObject({ x: 0, y: 4 });
  await hold();
  await tap("달력, 방에서 빼기", "시계, 방에서 빼기", "최근 기록, 방에서 빼기", "완료");
  expect(save).toHaveBeenLastCalledWith({ items: [] });
  expect(host.textContent).not.toContain("오늘의 기록");
  expect(host.querySelector("[id='room-dial']")).toBeNull();
  await tap("미니앱", "방 편집하기", "꾸미기", "기본 배치로 되돌리기", "완료");
  expect(save).toHaveBeenLastCalledWith({ items: null, dock: null });
  expect(host.querySelector("[id='room-dial']")).toBeTruthy();
  expect(launch).not.toHaveBeenCalled();
});

it("adds built-ins, live widgets and icons and reorders the pinned Dock without launching an app", async () => {
  const { tap, hold, save, launch } = await editable({ itemsCustomized: true }, [pinned, recent]);
  await hold();
  await tap(
    "위젯 및 앱 추가",
    "시계, 추가하기",
    "위젯 및 앱 추가",
    "Notes, 위젯 추가하기",
    "위젯 및 앱 추가",
    "Map, 앱 아이콘 추가하기",
  );
  await tap("Map, 방 편집하기", "Map, 뒤로 이동하기", "독에 고정", "닫기");
  await tap("독 편집하기", "Notes, 독에 고정", "Notes, 앞으로 이동하기", "닫기", "완료");
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]![0].dock).toEqual(["notes", "map"]);
  expect(save.mock.calls[0]![0].items?.map((i) => [i.kind, i.appId])).toEqual([
    ["widget", "notes"],
    ["app", "map"],
    ["builtin", "clock"],
  ]);
  expect(host.querySelector("[data-mobile-webview]")).toBeTruthy();
  await hold();
  await tap("Notes, 독에서 빼기", "완료");
  expect(save).toHaveBeenLastCalledWith({ dock: ["map"] });
  expect(launch).not.toHaveBeenCalled();
});

it("saves portal text and artwork without rotating asset URLs or overwriting an untouched room layout; retries after failure", async () => {
  const { tap, type, hold, save, button } = await editable({
    portal: {
      customCss: "p { display:block }",
      icon: "icons/star.svg",
      iconUrl: "/signed-icon",
      background: "art.jpg",
      backgroundUrl: "/signed-preview",
    },
  });
  await hold();
  await tap("꾸미기", "배경화면, 하늘", "포털 배경화면, 물결", "미니앱 미리보기", "먼저 방 열기");
  await type("포털 제목", "나만의 방");
  await type("부제목", "저녁");
  expect(host.querySelector('img[src$="/signed-icon"]')).toBeTruthy();
  await tap("닫기");
  save.mockRejectedValueOnce(new Error("offline"));
  await tap("완료");
  expect(s.alert).toHaveBeenCalled();
  expect(button("완료")).toBeTruthy();
  await tap("완료");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]![0]).toEqual({
    defaultView: "chat",
    wallpaper: expect.stringContaining("radial-gradient"),
    portal: {
      title: "나만의 방",
      subtitle: "저녁",
      icon: "icons/star.svg",
      showPreview: false,
      customCss: "p { display:block }",
      background: expect.stringContaining("linear-gradient"),
    },
  });
  await hold();
  await tap("꾸미기", "기본 방으로 되돌리기", "취소");
  expect(save).toHaveBeenCalledTimes(2);
});

it("previews local wallpaper, portal background and icon with the current room's token, but saves only paths", async () => {
  const signed = (path: string) => `${roomWallpaperAssetPath("segno", path)}&__rubato_media=tok1`;
  const { hold, tap, type, save } = await editable({
    chatTheme: { wallpaper: "chat.jpg", wallpaperUrl: signed("chat.jpg") },
  });
  await hold();
  await tap("꾸미기");
  const wallpaper = "assets/sky & stars.jpg";
  const background = "art/night.png";
  const icon = "icons/star.svg";
  await type("배경화면", wallpaper);
  await type("포털 배경화면", background);
  await type("포털 아이콘", icon);
  const previews = [...host.querySelectorAll<HTMLImageElement>('img[src*="/_asset?"]')];
  expect(previews.map((image) => image.src)).toEqual(
    [wallpaper, background, icon].map((path) => `http://127.0.0.1:3773${signed(path)}`),
  );
  await tap("닫기", "완료");
  expect(save).toHaveBeenCalledExactlyOnceWith({
    wallpaper,
    portal: expect.objectContaining({ background, icon }),
  });
  expect(JSON.stringify(save.mock.calls)).not.toContain("__rubato_media");
});

it("defers unsigned local artwork until Save when the room has no signed assets", async () => {
  const { hold, tap, type, save } = await editable();
  await hold();
  await tap("꾸미기");
  await type("배경화면", "art.jpg");
  await type("포털 배경화면", "night.png");
  await type("포털 아이콘", "star.svg");
  expect(host.querySelector('img[src*="/_asset?"]')).toBeNull();
  await tap("닫기", "완료");
  expect(save).toHaveBeenCalledExactlyOnceWith({
    wallpaper: "art.jpg",
    portal: expect.objectContaining({ background: "night.png", icon: "star.svg" }),
  });
});

it("previews portal images, validates paths and writes only the chosen icon key", async () => {
  const { hold, tap, type, button, save } = await editable();
  await hold();
  await tap("꾸미기");
  await type("포털 아이콘", "../icon.svg");
  expect(button("완료").disabled).toBe(true);
  await type("포털 아이콘", "https://images.example/door.png");
  expect(host.querySelector('img[src="https://images.example/door.png"]')).toBeTruthy();
  await tap("포털 아이콘, 새싹");
  expect(host.querySelector('img[src="https://images.example/door.png"]')).toBeNull();
  await tap("닫기", "완료");
  expect(save).toHaveBeenCalledExactlyOnceWith({
    portal: expect.objectContaining({ icon: "plant" }),
  });
});

it("does not replace a saved matching built-in or write unused draft fields when setting just the wallpaper", async () => {
  const { hold, tap, type, button, save } = await editable({
    itemsCustomized: true,
    items: [DEFAULT_ROOM_BUILTIN_ITEMS[0]!],
  });
  await hold();
  expect(button("시계, 방에서 빼기")).toBeTruthy();
  expect(button("달력, 방에서 빼기")).toBeNull();
  await tap("꾸미기");
  await type("배경화면", "../invalid.jpg");
  expect(button("완료").disabled).toBe(true);
  await type("배경화면", "https://images.example/room.jpg");
  await tap("닫기", "완료");
  expect(save).toHaveBeenLastCalledWith({ wallpaper: "https://images.example/room.jpg" });
});

it("renders theme-based desktop wallpaper on the phone and resets the whole draft in a single undoable write", async () => {
  const { tap, hold, save } = await editable({
    itemsCustomized: true,
    items: [],
    portal: { title: "밤" },
    wallpaper:
      "linear-gradient(145deg, var(--card), color-mix(in oklch, var(--info) 44%, var(--card)), var(--card))",
  });
  const stops = host.querySelectorAll("lineargradient[id^='room-wall-'] stop");
  expect(stops).toHaveLength(3);
  expect(stops[0]!.getAttribute("stop-color")).not.toBe(stops[1]!.getAttribute("stop-color"));
  await hold();
  await tap("꾸미기", "기본 방으로 되돌리기", "완료");
  expect(save).toHaveBeenCalledExactlyOnceWith({
    items: null,
    dock: null,
    wallpaper: null,
    portal: null,
    defaultView: "chat",
    shellAppId: null,
    customCss: null,
  });
});
