// @vitest-environment jsdom
import type { EnvironmentId } from "@t3tools/contracts";
import type { CompanionApp } from "@t3tools/shared/rubatoCompanionApps";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const s = vi.hoisted(() => ({
  post: vi.fn(), alert: vi.fn(), link: vi.fn(), share: vi.fn(), clip: vi.fn(),
  web: null as null | Record<string, unknown>, inject: vi.fn(),
  menus: [] as Array<{ actions: Array<{ id: string }>; onPressAction: (e: { nativeEvent: { event: string } }) => void }>,
  locale: "ko-KR", os: "ios" as "ios" | "android", mode: "dark" as "light" | "dark", palette: "default",
}));
vi.mock("./rubatoHttp", () => ({ postRubato: s.post, awaitPrepared: async () => ({ httpBaseUrl: "http://127.0.0.1:3773/" }) }));
vi.mock("gt-react-native", () => ({ useLocale: () => s.locale }));
vi.mock("expo-clipboard", () => ({ setStringAsync: s.clip }));
vi.mock("@react-native-menu/menu", () => ({
  MenuView: (p: { children: ReactNode; actions: Array<{ id: string }>; onPressAction: (e: { nativeEvent: { event: string } }) => void }) => {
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
    Pressable: ({ children, onPress, accessibilityLabel }: { children?: ReactNode; onPress?: () => void; accessibilityLabel?: string }) => (
      <button type="button" aria-label={accessibilityLabel} onClick={onPress}>{children}</button>
    ),
  };
});

import { allowAppNavigation, AppLaunchCard, buildAppTheme, headerFitsLauncher, RoomAppsSheetContent, RoomAppViewer } from "./RoomApps";
import { appLaunchId } from "@t3tools/shared/rubatoCompanionApps";
import { roomItems } from "./roomModel";

const env = "mac" as EnvironmentId;
const pinned: CompanionApp = { id: "notes", name: "Notes", version: "1", description: "Daily", icon: "notes", mode: "server", permissions: ["clipboard", "share", "notify", "message"], pinned: true, lastOpenedAt: null, status: "running" };
const recent: CompanionApp = { id: "map", name: "Map", version: "1", description: "", icon: "map", mode: "static", permissions: [], pinned: false, lastOpenedAt: null, status: "error" };

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
  s.menus.length = 0;
  s.web = null;
  s.os = "ios";
  s.mode = "dark";
  s.palette = "default";
  s.share.mockResolvedValue({ action: "sharedAction" });
  s.clip.mockResolvedValue(undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("parses launch markers, validates theme color keys, and isolates navigation", () => {
  expect(appLaunchId("[[rubato-app:spot-map]]")).toBe("spot-map");
  expect(roomItems([{ id: "m1", role: "assistant", text: "[[rubato-app:spot-map]]", createdAt: "2027-01-01T00:00:00Z", streaming: false }], []).map((i) => i.kind)).toEqual(["separator", "bubble"]);
  const mixed = roomItems([{ id: "m2", role: "assistant", text: "Try this\n[[rubato-app:spot-map]]", createdAt: "2027-01-01T00:00:00Z", streaming: false }], []);
  expect(mixed.flatMap(item => item.kind === "bubble" ? [appLaunchId(item.text)] : [])).toEqual([null, "spot-map"]);
  const theme = buildAppTheme("dark", "ocean", "ko", { "--color-border": "#333", "--color-sheet-solid": "#111" });
  expect(Object.keys(theme.colors)).toEqual(["background", "foreground", "card", "muted", "muted-foreground", "primary", "primary-foreground", "border", "accent", "destructive"]);
  expect(theme.colors.border).toBe("#333");
  const ticket = "http://127.0.0.1:3773/rubato/companion-apps/segno/map/?__rubato_ticket=t1";
  expect(allowAppNavigation("http://127.0.0.1:3773/rubato/companion-apps/segno/map/~s1/a.html", ticket)).toBe("allow");
  expect(allowAppNavigation("http://127.0.0.1:3773/rubato/companion-apps/segno/other/", ticket)).toBe("external");
  expect(allowAppNavigation("file:///etc/passwd", ticket)).toBe("block");
  expect(headerFitsLauncher(320, 16, 59, 44, 3)).toBe(false);
  expect(headerFitsLauncher(360, 16, 59, 44, 3)).toBe(true);
});

it("opens launch cards and runs sheet pin/restart/confirmed-remove actions", async () => {
  const onOpen = vi.fn();
  const onPin = vi.fn(async () => undefined);
  const onRestart = vi.fn(async () => undefined);
  const onRemove = vi.fn(async () => undefined);
  await act(async () => root.render(<AppLaunchCard app={pinned} onOpen={onOpen} />));
  await act(async () => host.querySelector("button")!.click());
  expect(onOpen).toHaveBeenCalledWith("notes");
  await act(async () => root.render(<RoomAppsSheetContent apps={[pinned, recent]} loaded failed={false} seenIds={new Set(["notes"])} maxListHeight={360} onOpen={onOpen} onPin={onPin} onRestart={onRestart} onRemove={onRemove} onRetry={vi.fn()} onClose={vi.fn()} />));
  expect(host.textContent).toContain("고정됨");
  expect(host.textContent).toContain("최근 사용");
  expect(host.textContent).toContain("새 도구");
  await act(async () => s.menus[0]!.onPressAction({ nativeEvent: { event: "pin" } }));
  expect(onPin).toHaveBeenCalledWith(pinned, false);
  await act(async () => s.menus[0]!.onPressAction({ nativeEvent: { event: "restart" } }));
  expect(onRestart).toHaveBeenCalledWith(pinned);
  await act(async () => s.menus[0]!.onPressAction({ nativeEvent: { event: "remove" } }));
  expect(onRemove).not.toHaveBeenCalled();
  await act(async () => s.alert.mock.calls[0]![2][1].onPress());
  expect(onRemove).toHaveBeenCalledWith(pinned);
});

it("handles one-use ticket reload, live theme sync, tweak draft, and permission-gated SDK bridge", async () => {
  let n = 0;
  s.post.mockImplementation(async (_e, _r, _a, body: { action: string }) => {
    if (body.action === "open") return { url: `/rubato/companion-apps/segno/notes/?__rubato_ticket=t${++n}` };
    return { result: true };
  });
  const onClose = vi.fn();
  const onTweak = vi.fn();
  const render = () => act(async () => root.render(<RoomAppViewer environmentId={env} companionId="segno" app={pinned} onClose={onClose} onTweak={onTweak} onPin={vi.fn()} onRestart={vi.fn()} onRemove={vi.fn()} />));
  await render();
  expect(s.web).toMatchObject({ source: { uri: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/?__rubato_ticket=t1" }, incognito: true, domStorageEnabled: false, sharedCookiesEnabled: false, allowFileAccess: false, setSupportMultipleWindows: false, dataDetectorTypes: "none" });

  const send = (id: string, method: string, params: Record<string, unknown> = {}) =>
    act(async () => (s.web!.onMessage as (e: unknown) => Promise<void>)({ nativeEvent: { url: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/~s1/", data: JSON.stringify({ type: "rubato-app", id, method, params }) } }));
  await send("1", "clipboard", { text: "hi" });
  expect(s.clip).toHaveBeenCalledWith("hi");
  await send("2", "share", { text: "go", url: "https://example.org" });
  expect(s.share).toHaveBeenCalledWith({ message: "go", url: "https://example.org/" });
  await send("3", "home.read", { path: "a.md" });
  expect(s.inject.mock.calls.at(-1)![0]).toContain("Not allowed");
  await send("4", "data.read", { path: "a.json" });
  expect(s.post).toHaveBeenLastCalledWith(env, "/rubato/companion", "apps", { companionId: "segno", action: "host", appId: "notes", method: "data.read", params: { path: "a.json" } }, expect.anything());
  s.alert.mockImplementationOnce((_t, _m, btns: Array<{ onPress?: () => void }>) => btns[1]?.onPress?.());
  await send("5", "message", { text: "check" });
  expect(s.post).toHaveBeenLastCalledWith(env, "/rubato/companion", "apps", { companionId: "segno", action: "host", appId: "notes", method: "message", params: { text: "check" } }, expect.anything());

  s.mode = "light"; s.palette = "ocean";
  await render();
  expect(s.inject.mock.calls.at(-1)![0]).toContain("ocean");
  await act(async () => (host.querySelector('button[aria-label="새로고침"]') as HTMLButtonElement).click());
  expect(s.web?.source).toEqual({ uri: "http://127.0.0.1:3773/rubato/companion-apps/segno/notes/?__rubato_ticket=t2" });
  await act(async () => (host.querySelector('button[aria-label="수정 요청하기"]') as HTMLButtonElement).click());
  expect(onTweak).toHaveBeenCalledWith(expect.stringContaining("Notes"));
  expect(onClose).toHaveBeenCalledTimes(1);
});
