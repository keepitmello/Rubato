// Companion mini apps on mobile, matching web's RubatoCompanionApps.tsx.
// Server returns sorted apps; phone adds calm header launcher, pinned/recent sheet, one-tap chat
// card, fullscreen WebView (one-use ticket reload + 401 recovery + tweak draft), and app-sdk.js bridge.
import { MenuView, type MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  appGlyph,
  type CompanionApp,
  type CompanionAppOpenParams,
  type CompanionAppRequest,
  type CompanionAppResponse,
  type CompanionAppTheme,
  type CompanionAppsListResult,
  type CompanionTab,
  type CompanionTabsResult,
} from "@t3tools/shared/rubatoCompanionApps";
import * as Clipboard from "expo-clipboard";
import Storage from "expo-sqlite/kv-store";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { startRoomPoll } from "./roomPoll";
import { awaitPrepared, postRubato } from "./rubatoHttp";

const KO = {
  title: "미니앱",
  tabChat: "대화",
  tabApps: "미니앱",
  customizeTabs: "탭 구성",
  currentTabs: "현재 탭",
  addTab: "탭에 추가",
  addToTopTabs: "상단 탭에 추가",
  removeFromTopTabs: "상단 탭에서 빼기",
  defaultTab: "시작 탭",
  setDefaultTab: "시작 탭으로 설정",
  renameTab: "이름 바꾸기",
  save: "저장",
  moveUp: "앞으로 이동",
  moveDown: "뒤로 이동",
  removeTab: "탭에서 빼기",
  tabUpdateFailed: "탭 구성을 저장할 수 없어요. 다시 시도해 보세요.",
  tabsHint: "컴패니언에게 탭 구성을 부탁할 수도 있어요.",
  expand: "전체 화면으로 보기",
  newApps: "새 미니앱",
  pinned: "고정됨",
  empty: "필요한 기능을 컴패니언에게 이야기해 보세요. 함께 만든 미니앱이 여기에 표시돼요.",
  missing: "더 이상 사용할 수 없는 미니앱이에요.",
  offline: "미니앱 상태를 확인할 수 없어요.",
  loadFailed: "미니앱 목록을 불러올 수 없어요.",
  openFailed: "이 미니앱을 열 수 없어요.",
  updateFailed: "미니앱을 변경할 수 없어요. 다시 시도해 보세요.",
  loading: "불러오는 중…",
  startingApp: "미니앱을 시작하는 중…",
  open: "열기",
  close: "닫기",
  reload: "새로고침",
  tweak: "변경 요청하기",
  more: "더 보기",
  pin: "고정하기",
  unpin: "고정 해제",
  restart: "다시 시작",
  stop: "중지",
  remove: "제거하기",
  removeConfirm: "이 미니앱을 제거할까요?",
  cancel: "취소하기",
  retry: "다시 시도",
  linkFailed: "이 링크를 열 수 없어요.",
  ready: "준비됨",
  starting: "시작 중…",
  running: "실행 중",
  stopped: "대기 중",
  error: "확인 필요",
  newTag: "새 미니앱",
  tweakPrompt: "‘{name}’ 미니앱에서 바꾸고 싶은 게 있어요.",
  tweakErrorPrompt: "‘{name}’ 미니앱에 문제가 있어요. 확인하고 고쳐 주세요.",
  askToFix: "고쳐 달라고 하기",
} as const;

const EN: Record<keyof typeof KO, string> = {
  title: "Mini apps",
  tabChat: "Chat",
  tabApps: "Mini apps",
  customizeTabs: "Customize tabs",
  currentTabs: "Current tabs",
  addTab: "Add tab",
  addToTopTabs: "Add to top tabs",
  removeFromTopTabs: "Remove from top tabs",
  defaultTab: "Default tab",
  setDefaultTab: "Set as default tab",
  renameTab: "Rename",
  save: "Save",
  moveUp: "Move earlier",
  moveDown: "Move later",
  removeTab: "Remove tab",
  tabUpdateFailed: "Could not save tab layout. Try again.",
  tabsHint: "You can also ask your companion to arrange tabs.",
  expand: "Expand to full screen",
  newApps: "New mini apps",
  pinned: "Pinned",
  empty: "Tell your companion what you need. Mini apps you make together will appear here.",
  missing: "This mini app is no longer available.",
  offline: "Could not check mini apps.",
  loadFailed: "Could not load mini apps.",
  openFailed: "Could not open this mini app.",
  updateFailed: "Could not update this mini app. Try again.",
  loading: "Loading…",
  startingApp: "Starting mini app…",
  open: "Open",
  close: "Close",
  reload: "Reload",
  tweak: "Ask for changes",
  more: "More actions",
  pin: "Pin",
  unpin: "Unpin",
  restart: "Restart",
  stop: "Stop",
  remove: "Remove",
  removeConfirm: "Remove this mini app?",
  cancel: "Cancel",
  retry: "Try again",
  linkFailed: "Could not open this link.",
  ready: "Ready",
  starting: "Starting…",
  running: "Running",
  stopped: "Sleeping",
  error: "Needs attention",
  newTag: "New",
  tweakPrompt: "I'd like to change something in ‘{name}’.",
  tweakErrorPrompt: "‘{name}’ ran into a problem. Please check and fix it.",
  askToFix: "Ask to fix",
};

type CopyKey = keyof typeof KO;
type Copy = (key: CopyKey) => string;
export const useAppsCopy = (): Copy => {
  const ko = useLocale().toLowerCase().startsWith("ko");
  return useCallback((key: CopyKey) => (ko ? KO[key] : EN[key]), [ko]);
};

const GROUP_RADIUS = Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios;
const MAX_BRIDGE_BYTES = 10 * 1024 * 1024;
const BLOCKED_SCHEMES = new Set(["javascript:", "vbscript:", "file:"]);
const SEEN_STORAGE_PREFIX = "rubato.mini-apps.seen.v1:";
const DEFAULT_CHAT_TAB: CompanionTab = { id: "chat", kind: "chat", label: "Chat" };
const DEFAULT_APPS_TAB: CompanionTab = { id: "apps", kind: "apps", label: "Mini apps" };

export function resolveCompanionTabs(
  rawTabs: readonly CompanionTab[] | undefined,
  apps: readonly CompanionApp[],
  rawDefaultTab?: string,
): { readonly tabs: CompanionTab[]; readonly defaultTab: string } {
  const seen = new Set<string>();
  const tabs: CompanionTab[] = [];
  if (Array.isArray(rawTabs) && rawTabs.length > 0) {
    for (const tab of rawTabs) {
      if (!tab || typeof tab.id !== "string" || !tab.id.trim() || seen.has(tab.id)) continue;
      if (tab.kind !== "chat" && tab.kind !== "apps" && tab.kind !== "app") continue;
      if (tab.kind === "app" && (typeof tab.appId !== "string" || !tab.appId.trim())) continue;
      seen.add(tab.id);
      tabs.push({
        id: tab.id,
        kind: tab.kind,
        label: typeof tab.label === "string" ? tab.label : "",
        ...(tab.appId ? { appId: tab.appId } : {}),
        ...(tab.icon ? { icon: tab.icon } : {}),
      });
    }
  } else {
    tabs.push(DEFAULT_CHAT_TAB);
    if (apps.length > 0) tabs.push(DEFAULT_APPS_TAB);
  }
  if (!tabs.some((tab) => tab.kind === "chat")) {
    tabs.unshift(DEFAULT_CHAT_TAB);
  }
  const chatId = tabs.find((tab) => tab.kind === "chat")!.id;
  const defaultTab = rawDefaultTab && tabs.some((tab) => tab.id === rawDefaultTab) ? rawDefaultTab : chatId;
  return { tabs, defaultTab };
}

export function displayTabLabel(tab: CompanionTab, apps: readonly CompanionApp[], t: Copy): string {
  const trimmed = tab.label?.trim() ?? "";
  if (tab.kind === "chat") {
    return !trimmed || trimmed === "Chat" || trimmed === "대화" ? t("tabChat") : trimmed;
  }
  if (tab.kind === "apps") {
    return !trimmed || trimmed === "Mini apps" || trimmed === "Apps" || trimmed === "미니앱" ? t("tabApps") : trimmed;
  }
  return trimmed || apps.find((app) => app.id === tab.appId)?.name || tab.appId || "";
}

export function isAppInTabs(tabs: readonly CompanionTab[], appId: string): boolean {
  return tabs.some((tab) => tab.kind === "app" && tab.appId === appId);
}

export function addAppTab(tabs: readonly CompanionTab[], defaultTab: string, app: CompanionApp): CompanionTabsResult {
  if (isAppInTabs(tabs, app.id)) return { tabs: [...tabs], defaultTab };
  const id = tabs.some((tab) => tab.id === app.id) ? `app-${app.id}` : app.id;
  const next: CompanionTab = {
    id,
    kind: "app",
    label: app.name,
    appId: app.id,
    ...(app.icon ? { icon: app.icon } : {}),
  };
  return { tabs: [...tabs, next], defaultTab };
}

export function removeAppTab(tabs: readonly CompanionTab[], defaultTab: string, appId: string): CompanionTabsResult {
  const nextTabs = tabs.filter((tab) => !(tab.kind === "app" && tab.appId === appId));
  const chatId = nextTabs.find((tab) => tab.kind === "chat")?.id ?? "chat";
  return {
    tabs: nextTabs,
    defaultTab: nextTabs.some((tab) => tab.id === defaultTab) ? defaultTab : chatId,
  };
}

export function addAppsGridTab(tabs: readonly CompanionTab[], defaultTab: string): CompanionTabsResult {
  if (tabs.some((tab) => tab.kind === "apps")) return { tabs: [...tabs], defaultTab };
  const next = [...tabs];
  const chatIndex = next.findIndex((tab) => tab.kind === "chat");
  next.splice(chatIndex >= 0 ? chatIndex + 1 : 0, 0, DEFAULT_APPS_TAB);
  return { tabs: next, defaultTab };
}

export function removeTabById(tabs: readonly CompanionTab[], defaultTab: string, tabId: string): CompanionTabsResult {
  const target = tabs.find((tab) => tab.id === tabId);
  if (!target || target.kind === "chat") return { tabs: [...tabs], defaultTab };
  const nextTabs = tabs.filter((tab) => tab.id !== tabId);
  const chatId = nextTabs.find((tab) => tab.kind === "chat")?.id ?? "chat";
  return {
    tabs: nextTabs,
    defaultTab: nextTabs.some((tab) => tab.id === defaultTab) ? defaultTab : chatId,
  };
}

export function renameTab(tabs: readonly CompanionTab[], tabId: string, label: string): CompanionTab[] {
  const trimmed = label.trim();
  if (!trimmed) return [...tabs];
  return tabs.map((tab) => (tab.id === tabId ? { ...tab, label: trimmed } : tab));
}

export function moveTab(tabs: readonly CompanionTab[], tabId: string, delta: -1 | 1): CompanionTab[] {
  const index = tabs.findIndex((tab) => tab.id === tabId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= tabs.length) return [...tabs];
  const next = [...tabs];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

function isLocalApp(app: CompanionApp): boolean {
  const source = (app as CompanionApp & { source?: unknown }).source;
  return !source || source === "local" || (typeof source === "object" && (source as { type?: unknown }).type === "local");
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  if (typeof cause === "string" && cause.trim()) return cause;
  return "Request failed";
}

export function headerFitsLauncher(paneWidth: number, sideInset: number, avatarWidth: number, buttonSize: number, rightCount: number): boolean {
  return (paneWidth - avatarWidth) / 2 > sideInset + rightCount * buttonSize + 2;
}

function AppIcon({ icon, size = 18 }: { readonly icon?: string; readonly size?: number }) {
  const glyph = appGlyph(icon);
  if (glyph) return <Text style={{ fontSize: size }} accessible={false}>{glyph}</Text>;
  return <SymbolView name="square.grid.2x2" size={size} tintColorClassName="text-foreground-muted" />;
}

export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const url = new URL(raw);
    const protocol = url.protocol.toLowerCase();
    if (BLOCKED_SCHEMES.has(protocol) || protocol === "blob:" || protocol === "data:" || protocol === "about:") {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function allowAppNavigation(targetUrl: string, sessionUrl: string | null): "allow" | "external" | "block" {
  if (targetUrl === "about:blank" || targetUrl === "about:srcdoc") return "allow";
  let target: URL;
  try {
    target = new URL(targetUrl);
  } catch {
    return "block";
  }
  const protocol = target.protocol.toLowerCase();
  if (protocol === "blob:" || protocol === "data:") return "allow";
  if (BLOCKED_SCHEMES.has(protocol)) return "block";
  if (protocol !== "https:" && protocol !== "http:") return "external";
  if (!sessionUrl) return "block";
  try {
    const base = new URL(sessionUrl);
    const match = /^(\/rubato\/companion-apps\/[\w-]+\/[\w-]+\/)/.exec(base.pathname);
    const scope = match ? match[1]! : base.pathname;
    if (target.origin === base.origin && target.pathname.startsWith(scope)) return "allow";
  } catch {
    return "block";
  }
  return "external";
}

export function buildAppTheme(
  mode: "light" | "dark",
  palette: string,
  locale: string,
  vars: Readonly<Record<string, string | undefined>>,
): CompanionAppTheme {
  const colors: Record<string, string> = {
    background: vars["--color-sheet-solid"] ?? "",
    foreground: vars["--color-foreground"] ?? "",
    card: vars["--color-card"] ?? "",
    muted: vars["--color-card-alt"] ?? "",
    "muted-foreground": vars["--color-foreground-muted"] ?? "",
    primary: vars["--color-primary"] ?? "",
    "primary-foreground": vars["--color-primary-foreground"] ?? "",
    border: vars["--color-border"] ?? "",
    accent: vars["--color-secondary"] ?? "",
    destructive: vars["--color-danger"] ?? "",
  };
  return { mode, palette, locale, colors };
}

function dispatchScript(event: CompanionAppResponse): string {
  const encoded = JSON.stringify(JSON.stringify(event)).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029").replaceAll("<", "\\u003c");
  return `(function(){try{window.dispatchEvent(new MessageEvent('message',{data:${encoded}}));}catch(e){}})();true;`;
}

function appsPost<T>(env: EnvironmentId, companionId: string, action: string, extra: Record<string, unknown> = {}, signal?: AbortSignal, timeoutMs?: number) {
  return postRubato<T>(env, "/rubato/companion", "apps", { companionId, action, ...extra }, { signal, timeoutMs });
}

const seenByRoom = new Map<string, Set<string>>();

function readSeenIds(key: string): Set<string> {
  const cached = seenByRoom.get(key);
  if (cached) return cached;
  try {
    const raw = Storage.getItemSync(`${SEEN_STORAGE_PREFIX}${key}`);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const set = new Set(parsed.filter((item): item is string => typeof item === "string"));
        seenByRoom.set(key, set);
        return set;
      }
    }
  } catch {
    // Fall back to in-memory tracking when persistent storage is unavailable.
  }
  return new Set<string>();
}

function writeSeenIds(key: string, set: Set<string>): void {
  seenByRoom.set(key, set);
  try {
    void Storage.setItemAsync(`${SEEN_STORAGE_PREFIX}${key}`, JSON.stringify([...set])).catch(() => {});
  } catch {
    // Keep in-memory state for this session even if persistence fails.
  }
}

export function useRoomApps(environmentId: EnvironmentId | null, companionId: string, visible: boolean) {
  const [apps, setApps] = useState<readonly CompanionApp[]>([]);
  const [rawTabs, setRawTabs] = useState<readonly CompanionTab[] | undefined>(undefined);
  const [rawDefaultTab, setRawDefaultTab] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [seenTick, setSeenTick] = useState(0);
  const key = environmentId ? `${environmentId}:${companionId}` : null;

  useEffect(() => {
    setApps([]);
    setRawTabs(undefined);
    setRawDefaultTab(undefined);
    setLoaded(false);
    setFailed(false);
  }, [key]);

  useEffect(() => {
    if (!visible || !environmentId) return;
    return startRoomPoll(3_000, async (signal) => {
      try {
        const result = await appsPost<Partial<CompanionAppsListResult>>(environmentId, companionId, "list", {}, signal, 6_000);
        if (signal.aborted) return false;
        const next = result.apps ?? [];
        setApps((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
        if (Array.isArray(result.tabs)) {
          setRawTabs((old) => (JSON.stringify(old) === JSON.stringify(result.tabs) ? old : result.tabs));
        } else {
          setRawTabs(undefined);
        }
        setRawDefaultTab(typeof result.defaultTab === "string" ? result.defaultTab : undefined);
        setLoaded(true);
        setFailed(false);
      } catch {
        if (!signal.aborted) {
          setFailed(true);
        }
        return 10_000;
      }
    });
  }, [environmentId, companionId, visible, revision]);

  const seenIds = useMemo<ReadonlySet<string>>(() => {
    void seenTick;
    return key ? readSeenIds(key) : new Set<string>();
  }, [key, seenTick]);
  const unseen = useMemo(() => apps.some((app) => !seenIds.has(app.id)), [apps, seenIds]);

  const markSeen = useCallback(() => {
    if (!key || !apps.length) return;
    const set = new Set(readSeenIds(key));
    const before = set.size;
    for (const app of apps) set.add(app.id);
    if (set.size !== before) {
      writeSeenIds(key, set);
      setSeenTick((n) => n + 1);
    }
  }, [key, apps]);

  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  const resolved = useMemo(
    () => resolveCompanionTabs(rawTabs, apps, rawDefaultTab),
    [rawTabs, apps, rawDefaultTab],
  );
  const setTabs = useCallback(async (nextTabs: CompanionTab[], nextDefaultTab?: string) => {
    if (!environmentId) return;
    const prevTabs = rawTabs;
    const prevDefault = rawDefaultTab;
    setRawTabs(nextTabs);
    if (nextDefaultTab !== undefined) setRawDefaultTab(nextDefaultTab);
    try {
      const result = await appsPost<CompanionTabsResult>(
        environmentId,
        companionId,
        "set_tabs",
        { tabs: nextTabs, ...(nextDefaultTab !== undefined ? { defaultTab: nextDefaultTab } : {}) },
      );
      if (Array.isArray(result?.tabs)) setRawTabs(result.tabs);
      if (typeof result?.defaultTab === "string") setRawDefaultTab(result.defaultTab);
      refresh();
    } catch (error) {
      setRawTabs(prevTabs);
      setRawDefaultTab(prevDefault);
      throw error;
    }
  }, [environmentId, companionId, rawTabs, rawDefaultTab, refresh]);
  const pin = useCallback(async (appId: string, pinned: boolean) => {
    if (!environmentId) return;
    await appsPost(environmentId, companionId, "pin", { appId, pinned });
    refresh();
  }, [environmentId, companionId, refresh]);
  const stop = useCallback(async (appId: string) => {
    if (!environmentId) return;
    await appsPost(environmentId, companionId, "stop", { appId });
    refresh();
  }, [environmentId, companionId, refresh]);
  const restart = useCallback(async (appId: string) => {
    if (!environmentId) return;
    await appsPost(environmentId, companionId, "restart", { appId }, undefined, 25_000);
    refresh();
  }, [environmentId, companionId, refresh]);
  const remove = useCallback(async (appId: string) => {
    if (!environmentId) return;
    await appsPost(environmentId, companionId, "remove", { appId });
    setApps((old) => old.filter((app) => app.id !== appId));
    if (isAppInTabs(resolved.tabs, appId)) {
      const next = removeAppTab(resolved.tabs, resolved.defaultTab, appId);
      await setTabs(next.tabs, next.defaultTab).catch(() => undefined);
    }
    refresh();
  }, [environmentId, companionId, resolved.tabs, resolved.defaultTab, setTabs, refresh]);

  return { apps, tabs: resolved.tabs, defaultTab: resolved.defaultTab, loaded, failed, unseen, seenIds, markSeen, refresh, setTabs, pin, stop, restart, remove };
}

export function AppLaunchCard({
  app,
  onOpen,
  loaded,
  failed,
  onRetry,
}: {
  readonly app: CompanionApp | undefined;
  readonly loaded?: boolean;
  readonly failed?: boolean;
  readonly onRetry?: () => void;
  readonly onOpen: (appId: string) => void;
}) {
  const t = useAppsCopy();
  if (!app) {
    if (failed && !loaded) {
      return (
        <View className="flex-row items-center gap-2 self-start py-1">
          <Text className="text-sm text-foreground-muted">{t("offline")}</Text>
          {onRetry ? (
            <Pressable accessibilityRole="button" onPress={onRetry} className="min-h-11 justify-center px-2 active:opacity-70">
              <Text className="text-sm font-medium text-primary-text">{t("retry")}</Text>
            </Pressable>
          ) : null}
        </View>
      );
    }
    return <Text className="text-sm text-foreground-muted">{t(loaded ? "missing" : "loading")}</Text>;
  }
  const status = app.status;
  const tone = status === "error" ? "text-danger-foreground" : status === "running" || status === "starting" ? "text-primary-text" : "text-foreground-muted";
  const sub = app.description?.trim() || t(status);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${app.name}, ${t("open")}`}
      onPress={() => onOpen(app.id)}
      className="min-h-11 flex-row items-center gap-3 self-start rounded-2xl border-border bg-card px-4 py-3 active:opacity-75"
      style={{ maxWidth: "88%", borderWidth: StyleSheet.hairlineWidth }}
    >
      <AppIcon icon={app.icon} size={18} />
      <View className="min-w-0 shrink">
        <Text className="font-semibold text-foreground" numberOfLines={2}>{app.name}</Text>
        <Text className={`text-sm ${tone}`} numberOfLines={1}>{sub}</Text>
      </View>
      <View className="shrink-0 flex-row items-center gap-1 pl-1">
        <Text className="text-sm font-medium text-primary-text">{t("open")}</Text>
        <SymbolView name="chevron.right" size={12} tintColorClassName="text-primary-text" />
      </View>
    </Pressable>
  );
}

export function RoomAppsGrid(props: {
  readonly apps: readonly CompanionApp[];
  readonly tabs: readonly CompanionTab[];
  readonly defaultTab: string;
  readonly loaded: boolean;
  readonly failed: boolean;
  readonly seenIds: ReadonlySet<string>;
  readonly topInset?: number;
  readonly bottomInset?: number;
  readonly onOpen: (appId: string) => void;
  readonly onSaveTabs: (nextTabs: CompanionTab[], nextDefaultTab?: string) => Promise<void>;
  readonly onPin: (app: CompanionApp, pinned: boolean) => Promise<void>;
  readonly onStop?: (app: CompanionApp) => Promise<void>;
  readonly onRestart: (app: CompanionApp) => Promise<void>;
  readonly onRemove: (app: CompanionApp) => Promise<void>;
  readonly onRetry: () => void;
}) {
  const t = useAppsCopy();
  const theme = useUniwindTheme();
  const [busy, setBusy] = useState(false);
  const ordered = useMemo(
    () => [...props.apps].sort((a, b) => Number(b.pinned) - Number(a.pinned)),
    [props.apps],
  );

  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch {
      Alert.alert(t("updateFailed"));
    } finally {
      setBusy(false);
    }
  }

  function confirmRemove(app: CompanionApp) {
    Alert.alert(t("removeConfirm"), app.name, [
      { text: t("cancel"), style: "cancel" },
      { text: t("remove"), style: "destructive", onPress: () => void act(() => props.onRemove(app)) },
    ]);
  }

  const paddingTop = (props.topInset ?? 0) + 12;
  const paddingBottom = (props.bottomInset ?? 0) + 24;

  if (props.failed && !ordered.length) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-screen px-6" style={{ paddingTop, paddingBottom }}>
        <Text className="text-center text-sm text-foreground-muted">{t("loadFailed")}</Text>
        <Pressable accessibilityRole="button" onPress={props.onRetry} className="min-h-11 justify-center rounded-xl bg-secondary px-5 py-2">
          <Text className="font-semibold text-secondary-foreground">{t("retry")}</Text>
        </Pressable>
      </View>
    );
  }
  if (!props.loaded && !ordered.length) {
    return (
      <View className="flex-1 items-center justify-center bg-screen" style={{ paddingTop, paddingBottom }}>
        <ActivityIndicator />
      </View>
    );
  }
  if (!ordered.length) {
    return (
      <View className="flex-1 items-center justify-center bg-screen px-8" style={{ paddingTop, paddingBottom }}>
        <Text className="text-center text-sm text-foreground-muted">{t("empty")}</Text>
      </View>
    );
  }

  const rows: Array<readonly CompanionApp[]> = [];
  for (let i = 0; i < ordered.length; i += 2) {
    rows.push(ordered.slice(i, i + 2));
  }

  return (
    <ScrollView
      className="flex-1 bg-screen"
      contentContainerStyle={{ paddingTop, paddingBottom, paddingHorizontal: 16, gap: 12 }}
      showsVerticalScrollIndicator={false}
    >
      {rows.map((pair, rowIndex) => (
        <View key={pair[0]?.id ?? rowIndex} className="flex-row gap-3">
          {pair.map((app) => {
            const inTabs = isAppInTabs(props.tabs, app.id);
            const isRunning = app.status === "running" || app.status === "starting";
            const isError = app.status === "error";
            const canRestart = app.mode === "server";
            const canStop = Boolean(props.onStop) && app.mode === "server" && isRunning;
            const description = app.description?.trim();
            const errorDetail = isError ? app.error?.trim() : undefined;
            const actions: Array<MenuAction & { readonly id: string }> = [
              { id: "tab", title: t(inTabs ? "removeFromTopTabs" : "addToTopTabs"), image: inTabs ? "rectangle.badge.minus" : "rectangle.badge.plus" },
              { id: "pin", title: t(app.pinned ? "unpin" : "pin"), image: app.pinned ? "pin.slash" : "pin" },
              ...(canStop ? [{ id: "stop", title: t("stop"), image: "stop.circle" }] : []),
              ...(canRestart ? [{ id: "restart", title: t("restart"), image: "arrow.clockwise" }] : []),
              { id: "remove", title: t("remove"), image: "trash", attributes: { destructive: true } },
            ];
            const handle = (event: string) => {
              if (event === "tab") {
                const next = inTabs
                  ? removeAppTab(props.tabs, props.defaultTab, app.id)
                  : addAppTab(props.tabs, props.defaultTab, app);
                void act(() => props.onSaveTabs(next.tabs, next.defaultTab));
              } else if (event === "pin") void act(() => props.onPin(app, !app.pinned));
              else if (event === "stop" && props.onStop) void act(() => props.onStop!(app));
              else if (event === "restart") void act(() => props.onRestart(app));
              else if (event === "remove") confirmRemove(app);
            };
            return (
              <View
                key={app.id}
                className="min-w-0 flex-1 bg-card p-3.5"
                style={{ borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: theme["--color-border-subtle"] }}
              >
                <View className="flex-row items-start justify-between gap-1">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${app.name}, ${t("open")}`}
                    disabled={busy}
                    onPress={() => props.onOpen(app.id)}
                    className="size-12 items-center justify-center rounded-xl bg-secondary active:opacity-75"
                  >
                    <AppIcon icon={app.icon} size={24} />
                  </Pressable>
                  <View className="flex-row items-center">
                    {isRunning || isError ? (
                      <View
                        className={isError ? "bg-danger" : "bg-primary"}
                        style={{ width: 7, height: 7, borderRadius: 3.5, marginRight: 2 }}
                      />
                    ) : null}
                    <MenuView actions={actions} onPressAction={({ nativeEvent }) => handle(nativeEvent.event)}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${app.name} ${t("more")}`}
                        className="-mr-2 -mt-2 size-11 items-center justify-center active:opacity-60"
                      >
                        <SymbolView name="ellipsis" size={16} tintColorClassName="text-foreground-muted" />
                      </Pressable>
                    </MenuView>
                  </View>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${app.name}, ${t(app.status)}`}
                  accessibilityActions={actions.map((a) => ({ name: a.id, label: a.title }))}
                  onAccessibilityAction={(e) => handle(e.nativeEvent.actionName)}
                  disabled={busy}
                  onPress={() => props.onOpen(app.id)}
                  className="mt-3 min-h-11 justify-start gap-0.5 active:opacity-75"
                >
                  <View className="flex-row flex-wrap items-center gap-x-1.5">
                    <Text className="shrink font-semibold text-foreground" numberOfLines={2}>{app.name}</Text>
                    {!props.seenIds.has(app.id) ? <Text className="text-xs font-semibold text-primary-text">{t("newTag")}</Text> : null}
                  </View>
                  {description ? <Text className="text-xs text-foreground-muted" numberOfLines={2}>{description}</Text> : null}
                  {isRunning ? <Text className="mt-1 text-xs font-medium text-primary-text" numberOfLines={1}>{t(app.status)}</Text> : null}
                  {isError ? <Text className="mt-1 text-xs text-danger-foreground" numberOfLines={1}>{errorDetail || t("error")}</Text> : null}
                </Pressable>
              </View>
            );
          })}
          {pair.length === 1 ? <View className="flex-1" /> : null}
        </View>
      ))}
    </ScrollView>
  );
}

export function RoomTabsEditorContent(props: {
  readonly apps: readonly CompanionApp[];
  readonly tabs: readonly CompanionTab[];
  readonly defaultTab: string;
  readonly maxListHeight: number;
  readonly onSaveTabs: (nextTabs: CompanionTab[], nextDefaultTab?: string) => Promise<void>;
  readonly onSelectTab: (tabId: string) => void;
  readonly onClose: () => void;
}) {
  const t = useAppsCopy();
  const theme = useUniwindTheme();
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");

  async function commit(nextTabs: CompanionTab[], nextDefaultTab?: string) {
    if (busy) return;
    setBusy(true);
    try {
      await props.onSaveTabs(nextTabs, nextDefaultTab);
    } catch {
      Alert.alert(t("tabUpdateFailed"));
    } finally {
      setBusy(false);
    }
  }

  const hasAppsTab = props.tabs.some((tab) => tab.kind === "apps");
  const addableApps = props.apps.filter((app) => !isAppInTabs(props.tabs, app.id));

  return (
    <View>
      <View className="flex-row items-center justify-between gap-2 pb-1">
        <Text accessibilityRole="header" className="min-w-0 flex-1 text-lg font-semibold text-foreground" numberOfLines={1}>{t("customizeTabs")}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t("close")} className="size-11 shrink-0 items-end justify-center" onPress={props.onClose}>
          <SymbolView name="chevron.down" size={16} tintColor={theme["--color-foreground-muted"]} />
        </Pressable>
      </View>
      <ScrollView style={{ flexShrink: 1, maxHeight: props.maxListHeight }} contentContainerStyle={{ paddingBottom: 8, gap: 14 }}>
        <View className="gap-1.5">
          <Text accessibilityRole="header" className="px-1 text-xs font-semibold text-foreground-muted">{t("currentTabs")}</Text>
          <View className="overflow-hidden bg-grouped-card" style={{ borderRadius: GROUP_RADIUS, borderWidth: StyleSheet.hairlineWidth, borderColor: theme["--color-border-subtle"] }}>
            {props.tabs.map((tab, index) => {
              const matchedApp = tab.kind === "app" ? props.apps.find((a) => a.id === tab.appId) : undefined;
              const isDefault = tab.id === props.defaultTab;
              const isEditing = editingId === tab.id;
              return (
                <View key={tab.id} style={{ borderTopWidth: index ? StyleSheet.hairlineWidth : 0, borderTopColor: theme["--color-border-subtle"] }}>
                  {isEditing ? (
                    <View className="min-h-12 flex-row items-center gap-2 px-3 py-1.5">
                      <TextInput
                        value={draftLabel}
                        onChangeText={setDraftLabel}
                        autoFocus
                        returnKeyType="done"
                        onSubmitEditing={() => {
                          const val = draftLabel.trim();
                          setEditingId(null);
                          if (val) void commit(renameTab(props.tabs, tab.id, val), props.defaultTab);
                        }}
                        style={{ flex: 1, minHeight: 36, color: theme["--color-foreground"] }}
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("save")}
                        className="min-h-11 justify-center px-3"
                        onPress={() => {
                          const val = draftLabel.trim();
                          setEditingId(null);
                          if (val) void commit(renameTab(props.tabs, tab.id, val), props.defaultTab);
                        }}
                      >
                        <Text className="font-semibold text-primary-text">{t("save")}</Text>
                      </Pressable>
                    </View>
                  ) : (
                    <View className="min-h-12 flex-row items-center pl-4 pr-1">
                      <View className="min-w-0 flex-1 flex-row items-center gap-2 py-2">
                        {tab.kind === "app" ? <AppIcon icon={tab.icon ?? matchedApp?.icon} size={18} /> : null}
                        <Text className="min-w-0 flex-1 font-medium text-foreground" numberOfLines={1}>
                          {displayTabLabel(tab, props.apps, t)}
                        </Text>
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t(isDefault ? "defaultTab" : "setDefaultTab")}
                        accessibilityState={{ selected: isDefault }}
                        disabled={busy}
                        onPress={() => void commit([...props.tabs], tab.id)}
                        className="size-11 items-center justify-center active:opacity-60"
                      >
                        <SymbolView name="house" size={16} tintColor={isDefault ? theme["--color-primary-text"] : theme["--color-foreground-muted"]} />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("renameTab")}
                        disabled={busy}
                        onPress={() => { setEditingId(tab.id); setDraftLabel(displayTabLabel(tab, props.apps, t)); }}
                        className="size-11 items-center justify-center active:opacity-60"
                      >
                        <SymbolView name="pencil" size={15} tintColorClassName="text-foreground-muted" />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("moveUp")}
                        disabled={busy || index === 0}
                        onPress={() => void commit(moveTab(props.tabs, tab.id, -1), props.defaultTab)}
                        className="size-11 items-center justify-center active:opacity-60"
                        style={index === 0 ? { opacity: 0.35 } : undefined}
                      >
                        <SymbolView name="chevron.up" size={14} tintColorClassName="text-foreground-muted" />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("moveDown")}
                        disabled={busy || index === props.tabs.length - 1}
                        onPress={() => void commit(moveTab(props.tabs, tab.id, 1), props.defaultTab)}
                        className="size-11 items-center justify-center active:opacity-60"
                        style={index === props.tabs.length - 1 ? { opacity: 0.35 } : undefined}
                      >
                        <SymbolView name="chevron.down" size={14} tintColorClassName="text-foreground-muted" />
                      </Pressable>
                      {tab.kind !== "chat" ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t("removeTab")}
                          disabled={busy}
                          onPress={() => {
                            const next = removeTabById(props.tabs, props.defaultTab, tab.id);
                            void commit(next.tabs, next.defaultTab);
                          }}
                          className="size-11 items-center justify-center active:opacity-60"
                        >
                          <SymbolView name="xmark" size={14} tintColorClassName="text-foreground-muted" />
                        </Pressable>
                      ) : null}
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        </View>

        <View className="gap-1.5">
          <Text accessibilityRole="header" className="px-1 text-xs font-semibold text-foreground-muted">{t("addTab")}</Text>
          {!hasAppsTab || addableApps.length > 0 ? (
            <View className="overflow-hidden bg-grouped-card" style={{ borderRadius: GROUP_RADIUS, borderWidth: StyleSheet.hairlineWidth, borderColor: theme["--color-border-subtle"] }}>
              {!hasAppsTab ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => {
                    const next = addAppsGridTab(props.tabs, props.defaultTab);
                    void commit(next.tabs, next.defaultTab);
                  }}
                  className="min-h-12 flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
                >
                  <SymbolView name="square.grid.2x2" size={18} tintColorClassName="text-primary-text" />
                  <Text className="min-w-0 flex-1 font-medium text-foreground">{t("tabApps")}</Text>
                  <SymbolView name="plus" size={15} tintColorClassName="text-primary-text" />
                </Pressable>
              ) : null}
              {addableApps.map((app, index) => (
                <Pressable
                  key={app.id}
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => {
                    const next = addAppTab(props.tabs, props.defaultTab, app);
                    void commit(next.tabs, next.defaultTab).then(() => {
                      const added = next.tabs.find((tab) => tab.kind === "app" && tab.appId === app.id);
                      if (added) props.onSelectTab(added.id);
                      props.onClose();
                    });
                  }}
                  className="min-h-12 flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
                  style={{ borderTopWidth: index > 0 || !hasAppsTab ? StyleSheet.hairlineWidth : 0, borderTopColor: theme["--color-border-subtle"] }}
                >
                  <AppIcon icon={app.icon} size={18} />
                  <Text className="min-w-0 flex-1 font-medium text-foreground" numberOfLines={1}>{app.name}</Text>
                  <SymbolView name="plus" size={15} tintColorClassName="text-primary-text" />
                </Pressable>
              ))}
            </View>
          ) : (
            <Text className="px-2 py-2 text-xs text-foreground-muted">{t("tabsHint")}</Text>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

export function RoomAppViewer(props: {
  readonly environmentId: EnvironmentId;
  readonly companionId: string;
  readonly app: CompanionApp;
  readonly presentation?: "modal" | "inline";
  readonly topInset?: number;
  readonly bottomInset?: number;
  readonly tabs?: readonly CompanionTab[];
  readonly defaultTab?: string;
  readonly onSaveTabs?: (nextTabs: CompanionTab[], nextDefaultTab?: string) => Promise<void>;
  readonly onOpenApp?: (params: CompanionAppOpenParams) => boolean;
  readonly onTabsChanged?: () => void;
  readonly onExpandFullscreen?: () => void;
  readonly onClose: () => void;
  readonly onTweak: (draftText: string) => void;
  readonly onPin: (app: CompanionApp, pinned: boolean) => Promise<void>;
  readonly onStop?: (app: CompanionApp) => Promise<void>;
  readonly onRestart: (app: CompanionApp) => Promise<void>;
  readonly onRemove: (app: CompanionApp) => Promise<void>;
}) {
  const {
    environmentId,
    companionId,
    app,
    presentation = "modal",
    tabs,
    defaultTab,
    onSaveTabs,
    onOpenApp,
    onTabsChanged,
    onExpandFullscreen,
    onClose,
    onTweak,
    onPin,
    onStop,
    onRestart,
    onRemove,
  } = props;
  const t = useAppsCopy();
  const locale = useLocale();
  const insets = useSafeAreaInsets();
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  const webRef = useRef<WebView<object>>(null);
  const alive = useRef(false);
  const appRef = useRef(app);
  appRef.current = app;
  const authRetries = useRef(0);
  const hadHttpErrorRef = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const theme = useMemo(() => buildAppTheme(themeAppearance, themeId, locale, themeVariables), [themeAppearance, themeId, locale, themeVariables]);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const send = useCallback((event: CompanionAppResponse) => webRef.current?.injectJavaScript(dispatchScript(event)), []);

  // One-use ticket: never prefetch/HEAD; increment tick to reload with a fresh ticket.
  useEffect(() => {
    const controller = new AbortController();
    setSrc(null);
    setFailed(false);
    setErrorDetail(null);
    setLoading(true);
    const current = appRef.current;
    const needsStart = current.mode === "server" && current.status !== "running";
    setStarting(needsStart);
    void (async () => {
      const prepared = await awaitPrepared(environmentId, 5_000, controller.signal);
      if (!prepared) throw new Error("offline");
      if (needsStart) {
        await appsPost(environmentId, companionId, "start", { appId: app.id }, controller.signal, 30_000);
      }
      let opened = await appsPost<{ url: string; app?: CompanionApp }>(environmentId, companionId, "open", { appId: app.id }, controller.signal, 25_000);
      if (!needsStart && opened.app?.mode === "server" && opened.app.status !== "running") {
        if (!controller.signal.aborted) setStarting(true);
        await appsPost(environmentId, companionId, "start", { appId: app.id }, controller.signal, 30_000);
        opened = await appsPost<{ url: string; app?: CompanionApp }>(environmentId, companionId, "open", { appId: app.id }, controller.signal, 25_000);
      }
      const url = opened.url;
      const resolved = /^https?:\/\//i.test(url) ? url : `${prepared.httpBaseUrl.replace(/\/+$/, "")}${url.startsWith("/") ? url : `/${url}`}`;
      if (!controller.signal.aborted) {
        setStarting(false);
        setSrc(resolved);
      }
    })().catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setStarting(false);
        setErrorDetail(errorMessage(cause));
        setFailed(true);
        setLoading(false);
      }
    });
    return () => controller.abort();
  }, [environmentId, companionId, app.id, tick]);

  useEffect(() => {
    if (src) send({ type: "rubato-theme", theme });
  }, [src, theme, send]);

  const onMessage = useCallback(async (event: WebViewMessageEvent) => {
    if (!alive.current || !src) return;
    const sender = event.nativeEvent.url;
    if (!sender || !/^https?:\/\//i.test(sender) || allowAppNavigation(sender, src) !== "allow") return;
    const raw = event.nativeEvent.data;
    if (typeof raw !== "string") return;
    if (raw.length > MAX_BRIDGE_BYTES) {
      const idMatch = /"id"\s*:\s*"([^"\\]+)"/.exec(raw.slice(0, 512));
      if (idMatch?.[1] && alive.current) {
        send({ type: "rubato-result", id: idMatch[1], error: "Message too large (limit 10 MB)" });
      }
      return;
    }
    let req: CompanionAppRequest;
    try {
      req = JSON.parse(raw) as CompanionAppRequest;
    } catch {
      return;
    }
    if (req?.type !== "rubato-app" || typeof req.id !== "string" || typeof req.method !== "string") return;
    const params = req.params && typeof req.params === "object" ? req.params : {};
    const reply = (payload: { result?: unknown; error?: string }) => {
      if (alive.current) send({ type: "rubato-result", id: req.id, ...payload });
    };
    try {
      const { method } = req;
      if (method === "theme") return reply({ result: themeRef.current });
      if (method === "apps.open") {
        const appId = typeof params.appId === "string" ? params.appId.trim() : "";
        if (!appId) return reply({ error: "Missing appId" });
        const mode = params.mode === "split" || params.mode === "tab" || params.mode === "fullscreen" ? params.mode : undefined;
        if (!onOpenApp) return reply({ error: "App navigation unavailable" });
        const opened = onOpenApp({ appId, ...(mode ? { mode } : {}) });
        if (!opened) return reply({ error: "Mini app not found" });
        return reply({ result: true });
      }
      if (!isLocalApp(app) && method !== "data.read" && method !== "data.write" && !app.permissions.includes(method)) {
        return reply({ error: "Not allowed" });
      }
      if (method === "clipboard") {
        if (typeof params.text !== "string") return reply({ error: "Missing text" });
        await Clipboard.setStringAsync(params.text);
        return reply({ result: true });
      }
      if (method === "share") {
        const url = safeExternalUrl(params.url);
        if (params.url !== undefined && !url) return reply({ error: "Invalid URL" });
        const text = typeof params.text === "string" ? params.text : url ?? "";
        if (!text) return reply({ error: "Missing text" });
        await Share.share({ message: text, ...(typeof params.title === "string" && { title: params.title }), ...(url && { url }) });
        return reply({ result: true });
      }
      if (method === "notify") {
        if (typeof params.text !== "string" || !params.text.trim()) return reply({ error: "Missing text" });
        Alert.alert(typeof params.title === "string" ? params.title : app.name, params.text);
        return reply({ result: true });
      }
      if (method === "message") {
        if (typeof params.text !== "string" || !params.text.trim()) return reply({ error: "Missing text" });
        if (params.draft === true) { onTweak(params.text); onClose(); return reply({ result: true }); }
      }
      const { result } = await appsPost<{ result: unknown }>(environmentId, companionId, "host", { appId: app.id, method, params });
      if (method === "tabs.set") onTabsChanged?.();
      reply({ result });
    } catch (cause) {
      reply({ error: errorMessage(cause) });
    }
  }, [src, app, companionId, environmentId, onOpenApp, onTabsChanged, onTweak, onClose, send]);

  const canRestart = app.mode === "server";
  const canStop = Boolean(onStop) && app.mode === "server" && (app.status === "running" || app.status === "starting");
  const inTabs = tabs ? isAppInTabs(tabs, app.id) : false;
  const menuActions: MenuAction[] = [
    ...(tabs && onSaveTabs ? [{ id: "tab", title: t(inTabs ? "removeFromTopTabs" : "addToTopTabs"), image: inTabs ? "rectangle.badge.minus" : "rectangle.badge.plus" }] : []),
    { id: "pin", title: t(app.pinned ? "unpin" : "pin"), image: app.pinned ? "pin.slash" : "pin" },
    ...(canStop ? [{ id: "stop", title: t("stop"), image: "stop.circle" }] : []),
    ...(canRestart ? [{ id: "restart", title: t("restart"), image: "arrow.clockwise" }] : []),
    { id: "remove", title: t("remove"), image: "trash", attributes: { destructive: true } },
  ];
  const tweak = (withError = false) => {
    onTweak(t(withError ? "tweakErrorPrompt" : "tweakPrompt").replace("{name}", app.name));
    onClose();
  };
  const manualReload = () => {
    authRetries.current = 0;
    setTick((n) => n + 1);
  };
  const restart = () => {
    authRetries.current = 0;
    void onRestart(app).then(() => setTick((n) => n + 1)).catch(() => Alert.alert(t("updateFailed")));
  };

  const isInline = presentation === "inline";
  const containerStyle = isInline
    ? { paddingTop: props.topInset ?? 0, paddingBottom: props.bottomInset ?? 0 }
    : { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right };

  const body = (
    <View className="flex-1 bg-sheet-solid" style={containerStyle}>
      <View className="min-h-11 flex-row items-center gap-1 border-border px-2 py-0.5" style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderTopWidth: isInline ? StyleSheet.hairlineWidth : 0 }}>
        {!isInline ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t("close")} onPress={onClose} className="size-11 shrink-0 items-center justify-center">
            <SymbolView name="xmark" size={18} tintColorClassName="text-foreground" />
          </Pressable>
        ) : null}
        <View className="min-w-0 flex-1 flex-row items-center gap-2 px-1">
          {isInline ? <AppIcon icon={app.icon} size={16} /> : null}
          <Text className="min-w-0 flex-1 font-semibold text-foreground" numberOfLines={1}>{app.name}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t("tweak")} onPress={() => tweak(failed)} className="size-11 shrink-0 items-center justify-center">
          <SymbolView name="pencil" size={17} tintColorClassName="text-foreground" />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={t("reload")} onPress={manualReload} className="size-11 shrink-0 items-center justify-center">
          <SymbolView name="arrow.clockwise" size={17} tintColorClassName="text-foreground" />
        </Pressable>
        {isInline && onExpandFullscreen ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t("expand")} onPress={onExpandFullscreen} className="size-11 shrink-0 items-center justify-center">
            <SymbolView name="arrow.up.left.and.arrow.down.right" size={16} tintColorClassName="text-foreground" />
          </Pressable>
        ) : null}
        <MenuView actions={menuActions} onPressAction={({ nativeEvent }) => {
          if (nativeEvent.event === "tab" && tabs && onSaveTabs) {
            const next = inTabs
              ? removeAppTab(tabs, defaultTab ?? "chat", app.id)
              : addAppTab(tabs, defaultTab ?? "chat", app);
            void onSaveTabs(next.tabs, next.defaultTab).catch(() => Alert.alert(t("tabUpdateFailed")));
          } else if (nativeEvent.event === "pin") void onPin(app, !app.pinned).catch(() => Alert.alert(t("updateFailed")));
          else if (nativeEvent.event === "stop" && onStop) void onStop(app).then(onClose).catch(() => Alert.alert(t("updateFailed")));
          else if (nativeEvent.event === "restart") restart();
          else if (nativeEvent.event === "remove") Alert.alert(t("removeConfirm"), app.name, [
            { text: t("cancel"), style: "cancel" },
            { text: t("remove"), style: "destructive", onPress: () => void onRemove(app).then(onClose).catch(() => Alert.alert(t("updateFailed"))) },
          ]);
        }}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("more")} className="size-11 shrink-0 items-center justify-center">
            <SymbolView name="ellipsis" size={17} tintColorClassName="text-foreground" />
          </Pressable>
        </MenuView>
      </View>
      <View className="flex-1 bg-sheet-solid">
          {failed ? (
            <View className="flex-1 items-center justify-center gap-3 px-6">
              <Text className="text-center font-semibold text-foreground">{t("openFailed")}</Text>
              {errorDetail ? <Text className="text-center text-xs text-foreground-muted" numberOfLines={3}>{errorDetail}</Text> : null}
              <Pressable accessibilityRole="button" onPress={manualReload} className="min-h-11 justify-center rounded-xl bg-primary px-5 py-2">
                <Text className="font-semibold text-primary-foreground">{t("retry")}</Text>
              </Pressable>
              {canRestart ? <Pressable accessibilityRole="button" onPress={restart} className="min-h-11 justify-center rounded-xl bg-secondary px-5 py-2">
                <Text className="font-semibold text-secondary-foreground">{t("restart")}</Text>
              </Pressable> : null}
              <Pressable accessibilityRole="button" onPress={() => tweak(true)} className="min-h-11 justify-center rounded-xl bg-secondary px-5 py-2">
                <Text className="font-semibold text-secondary-foreground">{t("askToFix")}</Text>
              </Pressable>
            </View>
          ) : src ? (
            <>
              <WebView
                ref={webRef}
                key={src}
                source={{ uri: src }}
                style={{ flex: 1, backgroundColor: themeVariables["--color-sheet-solid"] }}
                originWhitelist={["*"]}
                onShouldStartLoadWithRequest={({ url }) => {
                  const v = allowAppNavigation(url, src);
                  if (v === "allow") return true;
                  if (v === "external") {
                    const safe = safeExternalUrl(url);
                    if (safe) void Linking.openURL(safe).catch(() => Alert.alert(t("linkFailed")));
                  }
                  return false;
                }}
                onOpenWindow={({ nativeEvent }) => {
                  const safe = safeExternalUrl(nativeEvent.targetUrl);
                  if (safe) void Linking.openURL(safe).catch(() => Alert.alert(t("linkFailed")));
                }}
                onMessage={(e) => void onMessage(e)}
                onLoadStart={() => { hadHttpErrorRef.current = false; setLoading(true); }}
                onLoadEnd={() => {
                  setLoading(false);
                  if (!hadHttpErrorRef.current) authRetries.current = 0;
                  send({ type: "rubato-theme", theme: themeRef.current });
                }}
                onError={() => { setLoading(false); setFailed(true); }}
                onHttpError={(e) => {
                  const status = e.nativeEvent.statusCode;
                  if (status === 401 && authRetries.current < 2) {
                    authRetries.current += 1;
                    hadHttpErrorRef.current = true;
                    setLoading(true);
                    setTick((n) => n + 1);
                    return;
                  }
                  if (status === 401 || status >= 500) {
                    hadHttpErrorRef.current = true;
                    setLoading(false);
                    setFailed(true);
                  }
                }}
                javaScriptEnabled
                javaScriptCanOpenWindowsAutomatically={true}
                domStorageEnabled={true}
                sharedCookiesEnabled={true}
                thirdPartyCookiesEnabled={true}
                allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
                mixedContentMode={src.startsWith("https://") ? "never" : "compatibility"}
                allowsLinkPreview={true}
              />
              {loading ? <View pointerEvents="none" className="absolute inset-0 items-center justify-center bg-sheet-solid"><ActivityIndicator /></View> : null}
            </>
          ) : (
            <View className="flex-1 items-center justify-center gap-3 px-6">
              <ActivityIndicator />
              {starting ? <Text className="text-sm text-foreground-muted">{t("startingApp")}</Text> : null}
            </View>
          )}
      </View>
    </View>
  );

  if (isInline) return body;
  return (
    <Modal visible presentationStyle="fullScreen" animationType="slide" onRequestClose={onClose}>
      {body}
    </Modal>
  );
}
