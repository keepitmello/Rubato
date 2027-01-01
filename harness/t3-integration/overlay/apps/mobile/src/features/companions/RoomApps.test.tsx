// @vitest-environment jsdom
import type { EnvironmentId } from "@t3tools/contracts";
import type { CompanionApp, CompanionTab } from "@t3tools/shared/rubatoCompanionApps";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const s = vi.hoisted(() => ({
  post: vi.fn(), alert: vi.fn(), link: vi.fn(), share: vi.fn(), clip: vi.fn(),
  web: null as null | Record<string, unknown>, inject: vi.fn(),
  menus: [] as Array<{ actions: Array<{ id: string; title?: string }>; onPressAction: (e: { nativeEvent: { event: string } }) => void }>,
  kv: new Map<string, string>(),
  locale: "ko-KR", os: "ios" as "ios" | "android", mode: "dark" as "light" | "dark", palette: "default",
}));
vi.mock("./rubatoHttp", () => ({ postRubato: s.post, awaitPrepared: async () => ({ httpBaseUrl: "http://127.0.0.1:3773/" }) }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => s.kv.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { s.kv.set(key, value); },
  },
}));
vi.mock("gt-react-native", () => ({ useLocale: () => s.locale }));
vi.mock("expo-clipboard", () => ({ setStringAsync: s.clip }));
vi.mock("@react-native-menu/menu", () => ({
  MenuView: (p: { children: ReactNode; actions: Array<{ id: string; title?: string }>; onPressAction: (e: { nativeEvent: { event: string } }) => void }) => {
    s.menus.push({ actions: p.actions, onPressAction: p.onPressAction });
    return <div>{p.children}</div>;
  },
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeId: s.palette, themeAppearance: s.mode, themeVariables: { "--color-sheet-solid": "#111", "--color-foreground": "#eee", "--color-border": "#333", "--color-primary": "#06f" } }),
}));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({ "--color-border-subtle": "#222", "--color-primary-text": "#49f", "--color-danger-foreground": "#f55", "--color-foreground-muted": "#999" }) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("react-native-webview", async () => {
  const React = await import("react");
  return { WebView: React.forwardRef((props: Record<string, unknown>, ref) => {
    s.web = props;
    React.useImperativeHandle(ref, () => ({ injectJavaScript: s.inject }));
    return <div />;
  }) };
});
vi.mock("react-native", () => {
  const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Platform: { get OS() { return s.os; } }, StyleSheet: { hairlineWidth: 0.5 },
    Alert: { alert: s.alert }, Linking: { openURL: s.link }, Share: { share: s.share },
    Modal: box, View: box, ScrollView: box, ActivityIndicator: () => null,
    TextInput: ({ value, onChangeText }: { value?: string; onChangeText?: (v: string) => void }) => (
      <input value={value ?? ""} onChange={(e) => onChangeText?.(e.target.value)} />
    ),
    Pressable: ({ children, onPress, accessibilityLabel }: { children?: ReactNode; onPress?: () => void; accessibilityLabel?: string }) => (
      <button type="button" aria-label={accessibilityLabel} onClick={onPress}>{children}</button>
    ),
  };
});

import {
  allowAppNavigation,
  AppLaunchCard,
  buildAppTheme,
  headerFitsLauncher,
  resolveCompanionTabs,
  RoomAppsGrid,
  RoomAppViewer,
  RoomTabsEditorContent,
  safeExternalUrl,
  useRoomApps,
} from "./RoomApps";
import { appLaunchId } from "@t3tools/shared/rubatoCompanionApps";
import { roomItems } from "./roomModel";

const env = "mac" as EnvironmentId;
const pinned: CompanionApp = { id: "notes", name: "Notes", version: "1", description: "Daily", icon: "notes", mode: "server", permissions: ["clipboard", "share", "notify", "message"], pinned: true, lastOpenedAt: null, status: "running" };
const recent: CompanionApp = { id: "map", name: "Map", version: "1", description: "Saved spots", icon: "map", mode: "static", permissions: [], pinned: false, lastOpenedAt: null, status: "error", error: "Port bind failed" };

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  s.menus.length = 0;
  s.web = null;
  s.kv.clear();
  s.os = "ios";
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
  expect(roomItems([{ id: "m1", role: "assistant", text: "[[rubato-app:spot-map]]", createdAt: "2027-01-01T00:00:00Z", streaming: false }], []).map((i) => i.kind)).toEqual(["separator", "bubble"]);
  const mixed = roomItems([{ id: "m2", role: "assistant", text: "Try this\n[[rubato-app:spot-map]]", createdAt: "2027-01-01T00:00:00Z", streaming: false }], []);
  expect(mixed.flatMap(item => item.kind === "bubble" ? [appLaunchId(item.text)] : [])).toEqual([null, "spot-map"]);
  const theme = buildAppTheme("dark", "ocean", "ko", { "--color-border": "#333", "--color-sheet-solid": "#111" });
  expect(Object.keys(theme.colors)).toEqual(["background", "foreground", "card", "muted", "muted-foreground", "primary", "primary-foreground", "border", "accent", "destructive"]);
  expect(theme.colors.border).toBe("#333");
  const ticket = "http://127.0.0.1:3773/rubato/companion-apps/segno/map/?__rubato_ticket=t1";
  expect(allowAppNavigation("http://127.0.0.1:3773/rubato/companion-apps/segno/map/~s1/a.html", ticket)).toBe("allow");
  expect(allowAppNavigation("blob:http://127.0.0.1:3773/export-1", ticket)).toBe("allow");
  expect(allowAppNavigation("data:text/csv;base64,YSxi", ticket)).toBe("allow");
  expect(allowAppNavigation("http://127.0.0.1:3773/rubato/companion-apps/segno/other/", ticket)).toBe("external");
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
  expect(headerFitsLauncher(320, 16, 59, 44, 3)).toBe(false);
  expect(headerFitsLauncher(360, 16, 59, 44, 3)).toBe(true);
});

it("opens launch cards, renders visual icon grid without forced recent template, and runs tile tab/pin/stop/restart/confirmed-remove actions", async () => {
  const onOpen = vi.fn();
  const onRetry = vi.fn();
  const onSaveTabs = vi.fn(async () => undefined);
  const onPin = vi.fn(async () => undefined);
  const onStop = vi.fn(async () => undefined);
  const onRestart = vi.fn(async () => undefined);
  const onRemove = vi.fn(async () => undefined);
  const tabs: CompanionTab[] = [
    { id: "chat", kind: "chat", label: "Chat" },
    { id: "apps", kind: "apps", label: "Mini apps" },
  ];
  await act(async () => root.render(<AppLaunchCard app={undefined} loaded={false} failed onRetry={onRetry} onOpen={onOpen} />));
  expect(host.textContent).toContain("미니앱 상태를 확인할 수 없어요.");
  expect(host.textContent).not.toContain("더 이상 사용할 수 없는");
  await act(async () => host.querySelector("button")!.click());
  expect(onRetry).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<AppLaunchCard app={pinned} onOpen={onOpen} />));
  await act(async () => host.querySelector("button")!.click());
  expect(onOpen).toHaveBeenCalledWith("notes");
  await act(async () => root.render(<RoomAppsGrid apps={[pinned, recent]} tabs={tabs} defaultTab="chat" loaded failed={false} seenIds={new Set(["notes"])} onOpen={onOpen} onSaveTabs={onSaveTabs} onPin={onPin} onStop={onStop} onRestart={onRestart} onRemove={onRemove} onRetry={vi.fn()} />));
  expect(host.textContent).not.toContain("최근 사용");
  expect(host.textContent).toContain("새 미니앱");
  expect(host.textContent).toContain("Saved spots");
  expect(host.textContent).toContain("Port bind failed");
  expect(s.menus[0]!.actions.map((a) => a.title)).toEqual(["상단 탭에 추가", "고정 해제", "중지", "다시 시작", "제거하기"]);
  await act(async () => s.menus[0]!.onPressAction({ nativeEvent: { event: "tab" } }));
  expect(onSaveTabs).toHaveBeenCalledWith(
    [...tabs, { id: "notes", kind: "app", label: "Notes", appId: "notes", icon: "notes" }],
    "chat",
  );
  await act(async () => s.menus[0]!.onPressAction({ nativeEvent: { event: "pin" } }));
  expect(onPin).toHaveBeenCalledWith(pinned, false);
  await act(async () => s.menus[0]!.onPressAction({ nativeEvent: { event: "stop" } }));
  expect(onStop).toHaveBeenCalledWith(pinned);
  await act(async () => s.menus[0]!.onPressAction({ nativeEvent: { event: "restart" } }));
  expect(onRestart).toHaveBeenCalledWith(pinned);
  await act(async () => s.menus[0]!.onPressAction({ nativeEvent: { event: "remove" } }));
  expect(onRemove).not.toHaveBeenCalled();
  await act(async () => s.alert.mock.calls[0]![2][1].onPress());
  expect(onRemove).toHaveBeenCalledWith(pinned);
});

it("unlocks WebView storage/deep links, allows local SDK calls without alerts, forwards errors, and recovers from 401", async () => {
  let n = 0;
  s.post.mockImplementation(async (_e, _r, _a, body: { action: string; method?: string }) => {
    if (body.action === "open") return { url: `/rubato/companion-apps/segno/notes/?__rubato_ticket=t${++n}`, app: pinned };
    if (body.action === "host" && body.method === "home.read") throw new Error("ENOENT: missing diary.md");
    return { result: true };
  });
  const onClose = vi.fn();
  const onTweak = vi.fn();
  const onOpenApp = vi.fn(({ appId }: { appId: string }) => appId === "map");
  const onTabsChanged = vi.fn();
  const render = (app: CompanionApp = pinned) => act(async () => root.render(
    <RoomAppViewer
      environmentId={env}
      companionId="segno"
      app={app}
      onOpenApp={onOpenApp}
      onTabsChanged={onTabsChanged}
      onClose={onClose}
      onTweak={onTweak}
      onPin={vi.fn()}
      onRestart={vi.fn()}
      onRemove={vi.fn()}
    />,
  ));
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
    act(async () => (s.web!.onMessage as (e: unknown) => Promise<void>)({ nativeEvent: { url: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/~s1/", data: JSON.stringify({ type: "rubato-app", id, method, params }) } }));
  await send("1", "clipboard", { text: "hi" });
  expect(s.clip).toHaveBeenCalledWith("hi");
  await send("2", "share", { text: "go", url: "https://example.org" });
  expect(s.share).toHaveBeenCalledWith({ message: "go", url: "https://example.org/" });
  // Local app bypasses permissions gate and forwards real server error messages.
  await send("3", "home.read", { path: "a.md" });
  expect(s.inject.mock.calls.at(-1)![0]).toContain("ENOENT: missing diary.md");
  await send("4", "data.read", { path: "a.json" });
  expect(s.post).toHaveBeenLastCalledWith(env, "/rubato/companion", "apps", { companionId: "segno", action: "host", appId: "notes", method: "data.read", params: { path: "a.json" } }, expect.anything());
  // Message sends directly without any blocking Alert.alert confirmation.
  await send("5", "message", { text: "check" });
  expect(s.alert).not.toHaveBeenCalled();
  expect(s.post).toHaveBeenLastCalledWith(env, "/rubato/companion", "apps", { companionId: "segno", action: "host", appId: "notes", method: "message", params: { text: "check" } }, expect.anything());
  // Host SDK apps.open launches another mini app and validates existence; tabs.set refreshes tabs.
  await send("6", "apps.open", { appId: "map", mode: "tab" });
  expect(onOpenApp).toHaveBeenCalledWith({ appId: "map", mode: "tab" });
  expect(s.inject.mock.calls.at(-1)![0]).toContain('\\"result\\":true');
  await send("7", "apps.open", { appId: "unknown" });
  expect(s.inject.mock.calls.at(-1)![0]).toContain("Mini app not found");
  await send("8", "tabs.set", { defaultTab: "notes" });
  expect(onTabsChanged).toHaveBeenCalledTimes(1);
  // Oversized message (>10 MB) returns an explicit error instead of silently dropping.
  await act(async () => (s.web!.onMessage as (e: unknown) => Promise<void>)({
    nativeEvent: {
      url: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/~s1/",
      data: `{"type":"rubato-app","id":"big","method":"data.write","params":{"text":"${"x".repeat(10 * 1024 * 1024)}"}}`,
    },
  }));
  expect(s.inject.mock.calls.at(-1)![0]).toContain("Message too large");

  // 401 session expiry auto-requests a fresh ticket instead of crashing to error screen.
  await act(async () => (s.web!.onHttpError as (e: unknown) => void)({ nativeEvent: { statusCode: 401 } }));
  expect(s.web?.source).toEqual({ uri: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/?__rubato_ticket=t2" });
  await act(async () => (s.web!.onLoadEnd as () => void)());

  s.mode = "light"; s.palette = "ocean";
  await render(pinned);
  expect(s.inject.mock.calls.at(-1)![0]).toContain("ocean");
  await act(async () => (host.querySelector('button[aria-label="새로고침"]') as HTMLButtonElement).click());
  expect(s.web?.source).toEqual({ uri: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/?__rubato_ticket=t3" });
  await act(async () => (host.querySelector('button[aria-label="변경 요청하기"]') as HTMLButtonElement).click());
  expect(onTweak).toHaveBeenCalledWith("‘Notes’ 미니앱에서 바꾸고 싶은 게 있어요.");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("persists seen app IDs across reloads and keeps loaded=false when polling fails", async () => {
  s.kv.set("rubato.mini-apps.seen.v1:mac-persist:segno", JSON.stringify(["notes"]));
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
  expect(latest!.unseen).toBe(false);
  expect(latest!.tabs.map((t) => t.id)).toEqual(["chat", "notes"]);
  expect(latest!.defaultTab).toBe("notes");
  expect(resolveCompanionTabs(undefined, [pinned]).tabs.map((t) => t.kind)).toEqual(["chat", "apps"]);

  // Tab customization sheet can add mini apps tab and set default tab.
  const onSaveTabs = vi.fn(async () => undefined);
  await act(async () => root.render(
    <RoomTabsEditorContent
      apps={[pinned, recent]}
      tabs={[{ id: "chat", kind: "chat", label: "Chat" }]}
      defaultTab="chat"
      maxListHeight={360}
      onSaveTabs={onSaveTabs}
      onSelectTab={vi.fn()}
      onClose={vi.fn()}
    />,
  ));
  expect(host.textContent).toContain("탭 구성");
  const addAppsBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("미니앱"))!;
  await act(async () => addAppsBtn.click());
  expect(onSaveTabs).toHaveBeenCalledWith(
    [{ id: "chat", kind: "chat", label: "Chat" }, { id: "apps", kind: "apps", label: "Mini apps" }],
    "chat",
  );
});
