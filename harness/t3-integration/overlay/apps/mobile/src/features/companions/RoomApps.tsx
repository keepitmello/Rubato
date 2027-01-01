// Companion tools on mobile, matching RoomPresentation.tsx and web's RubatoCompanionApps.tsx.
// Server returns sorted apps; phone adds calm header launcher, pinned/recent sheet, one-tap chat
// card, opaque fullscreen safe WebView (one-use ticket reload + tweak draft), and app-sdk.js bridge.
import { MenuView, type MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts";
import { appGlyph, type CompanionApp, type CompanionAppRequest, type CompanionAppResponse, type CompanionAppTheme } from "@t3tools/shared/rubatoCompanionApps";
import * as Clipboard from "expo-clipboard";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Linking, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, View } from "react-native";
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
  title: "내 도구",
  newTools: "새 도구",
  pinned: "고정됨",
  recent: "최근 사용",
  empty: "필요한 기능을 컴패니언에게 이야기해 보세요. 함께 만든 도구가 여기에 표시됩니다.",
  missing: "더 이상 사용할 수 없는 도구입니다.",
  loadFailed: "도구 목록을 불러올 수 없습니다.",
  openFailed: "이 도구를 열 수 없습니다.",
  updateFailed: "도구를 변경할 수 없습니다. 다시 시도하세요.",
  loading: "불러오는 중…",
  open: "열기",
  close: "닫기",
  reload: "새로고침",
  tweak: "수정 요청하기",
  more: "더 보기",
  pin: "도구 고정하기",
  unpin: "도구 고정 해제하기",
  restart: "도구 다시 시작하기",
  remove: "도구 제거하기",
  removeConfirm: "이 도구를 제거할까요?",
  cancel: "취소하기",
  retry: "다시 시도하기",
  send: "보내기",
  sendConfirm: "컴패니언에게 보낼까요?",
  linkFailed: "이 링크를 열 수 없습니다.",
  ready: "바로 열 수 있습니다",
  starting: "시작 중…",
  running: "실행 중",
  stopped: "대기 중",
  error: "확인 필요",
  newTag: "새 도구",
  tweakPrompt: "{name} 도구를 수정하고 싶습니다.",
  tweakErrorPrompt: "{name} 도구에 문제가 있습니다. 확인하고 고쳐 주세요.",
  askToFix: "고쳐 달라고 하기",
} as const;

const EN: Record<keyof typeof KO, string> = {
  title: "My tools",
  newTools: "New tools",
  pinned: "Pinned",
  recent: "Recent",
  empty: "Tell your companion what you need. Tools you make together will appear here.",
  missing: "This tool is no longer available.",
  loadFailed: "Could not load your tools.",
  openFailed: "Could not open this tool.",
  updateFailed: "Could not update this tool. Try again.",
  loading: "Loading…",
  open: "Open",
  close: "Close",
  reload: "Reload",
  tweak: "Ask for changes",
  more: "More actions",
  pin: "Pin tool",
  unpin: "Unpin tool",
  restart: "Restart tool",
  remove: "Remove tool",
  removeConfirm: "Remove this tool?",
  cancel: "Cancel",
  retry: "Try again",
  send: "Send",
  sendConfirm: "Send to companion?",
  linkFailed: "Could not open this link.",
  ready: "Ready",
  starting: "Starting…",
  running: "Running",
  stopped: "Sleeping",
  error: "Needs attention",
  newTag: "New",
  tweakPrompt: "I would like to adjust {name}.",
  tweakErrorPrompt: "{name} ran into a problem. Please check and fix it.",
  askToFix: "Ask to fix",
};

type CopyKey = keyof typeof KO;
type Copy = (key: CopyKey) => string;
export const useAppsCopy = (): Copy => {
  const ko = useLocale().toLowerCase().startsWith("ko");
  return useCallback((key: CopyKey) => (ko ? KO[key] : EN[key]), [ko]);
};

const GROUP_RADIUS = Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios;

export function headerFitsLauncher(paneWidth: number, sideInset: number, avatarWidth: number, buttonSize: number, rightCount: number): boolean {
  return (paneWidth - avatarWidth) / 2 > sideInset + rightCount * buttonSize + 2;
}

function AppIcon({ icon, size = 18 }: { readonly icon?: string; readonly size?: number }) {
  const glyph = appGlyph(icon);
  if (glyph) return <Text style={{ fontSize: size }} accessible={false}>{glyph}</Text>;
  return <SymbolView name="square.grid.2x2" size={size} tintColorClassName="text-foreground-muted" />;
}

function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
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
  if (target.protocol !== "https:" && target.protocol !== "http:") return "block";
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

export function useRoomApps(environmentId: EnvironmentId | null, companionId: string, visible: boolean) {
  const [apps, setApps] = useState<readonly CompanionApp[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [seenTick, setSeenTick] = useState(0);
  const key = environmentId ? `${environmentId}:${companionId}` : null;

  useEffect(() => {
    setApps([]);
    setLoaded(false);
    setFailed(false);
  }, [key]);

  useEffect(() => {
    if (!visible || !environmentId) return;
    return startRoomPoll(3_000, async (signal) => {
      try {
        const { apps: next = [] } = await appsPost<{ apps?: CompanionApp[] }>(environmentId, companionId, "list", {}, signal, 6_000);
        if (signal.aborted) return false;
        setApps((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
        setLoaded(true);
        setFailed(false);
      } catch {
        if (!signal.aborted) {
          setLoaded(true);
          setFailed(true);
        }
        return 10_000;
      }
    });
  }, [environmentId, companionId, visible, revision]);

  const seenIds = useMemo<ReadonlySet<string>>(() => {
    void seenTick;
    return (key && seenByRoom.get(key)) || new Set<string>();
  }, [key, seenTick]);
  const unseen = useMemo(() => apps.some((app) => !seenIds.has(app.id)), [apps, seenIds]);

  const markSeen = useCallback(() => {
    if (!key || !apps.length) return;
    const set = new Set(seenByRoom.get(key) ?? []);
    const before = set.size;
    for (const app of apps) set.add(app.id);
    if (set.size !== before) {
      seenByRoom.set(key, set);
      setSeenTick((n) => n + 1);
    }
  }, [key, apps]);

  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  const pin = useCallback(async (appId: string, pinned: boolean) => {
    if (!environmentId) return;
    await appsPost(environmentId, companionId, "pin", { appId, pinned });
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
    refresh();
  }, [environmentId, companionId, refresh]);

  return { apps, loaded, failed, unseen, seenIds, markSeen, refresh, pin, restart, remove };
}

export function AppLaunchCard({ app, onOpen, loaded }: { readonly app: CompanionApp | undefined; readonly loaded?: boolean; readonly onOpen: (appId: string) => void }) {
  const t = useAppsCopy();
  if (!app) return <Text className="text-sm text-foreground-muted">{t(loaded ? "missing" : "loading")}</Text>;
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

export function RoomAppsSheetContent(props: {
  readonly apps: readonly CompanionApp[];
  readonly loaded: boolean;
  readonly failed: boolean;
  readonly seenIds: ReadonlySet<string>;
  readonly maxListHeight: number;
  readonly onOpen: (appId: string) => void;
  readonly onPin: (app: CompanionApp, pinned: boolean) => Promise<void>;
  readonly onRestart: (app: CompanionApp) => Promise<void>;
  readonly onRemove: (app: CompanionApp) => Promise<void>;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}) {
  const t = useAppsCopy();
  const theme = useUniwindTheme();
  const [busy, setBusy] = useState(false);
  const pinned = props.apps.filter((app) => app.pinned);
  const recent = props.apps.filter((app) => !app.pinned);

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

  function renderGroup(label: string, rows: readonly CompanionApp[]) {
    return (
      <View className="gap-1.5">
        <Text accessibilityRole="header" className="px-1 text-xs font-semibold text-foreground-muted">{label}</Text>
        <View className="overflow-hidden bg-grouped-card" style={{ borderRadius: GROUP_RADIUS, borderWidth: StyleSheet.hairlineWidth, borderColor: theme["--color-border-subtle"] }}>
          {rows.map((app, index) => {
            const statusColor = app.status === "error" ? theme["--color-danger-foreground"] : app.status === "running" || app.status === "starting" ? theme["--color-primary-text"] : theme["--color-foreground-muted"];
            const canRestart = app.mode === "server";
            const actions: Array<MenuAction & { readonly id: string }> = [
              { id: "pin", title: t(app.pinned ? "unpin" : "pin"), image: app.pinned ? "pin.slash" : "pin" },
              ...(canRestart ? [{ id: "restart", title: t("restart"), image: "arrow.clockwise" }] : []),
              { id: "remove", title: t("remove"), image: "trash", attributes: { destructive: true } },
            ];
            const handle = (event: string) => {
              if (event === "pin") void act(() => props.onPin(app, !app.pinned));
              else if (event === "restart") void act(() => props.onRestart(app));
              else if (event === "remove") confirmRemove(app);
            };
            return (
              <View key={app.id} style={{ borderTopWidth: index ? StyleSheet.hairlineWidth : 0, borderTopColor: theme["--color-border-subtle"] }}>
                <View className="flex-row items-center">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${app.name}, ${t(app.status)}`}
                    accessibilityActions={actions.map((a) => ({ name: a.id, label: a.title }))}
                    onAccessibilityAction={(e) => handle(e.nativeEvent.actionName)}
                    disabled={busy}
                    onPress={() => props.onOpen(app.id)}
                    className="min-h-14 flex-1 flex-row items-center gap-3 py-2.5 pl-4 pr-1 active:opacity-70"
                  >
                    <AppIcon icon={app.icon} size={20} />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <View className="flex-row flex-wrap items-center gap-x-2">
                        <Text className="shrink font-semibold text-foreground" numberOfLines={2}>{app.name}</Text>
                        {!props.seenIds.has(app.id) ? <Text className="text-xs font-semibold text-primary-text">{t("newTag")}</Text> : null}
                      </View>
                      <Text className="text-xs" style={{ color: statusColor }} numberOfLines={1}>{t(app.status)}</Text>
                    </View>
                  </Pressable>
                  <MenuView actions={actions} onPressAction={({ nativeEvent }) => handle(nativeEvent.event)}>
                    <Pressable accessibilityRole="button" accessibilityLabel={t("more")} className="size-11 shrink-0 items-center justify-center active:opacity-60">
                      <SymbolView name="ellipsis" size={16} tintColorClassName="text-foreground-muted" />
                    </Pressable>
                  </MenuView>
                </View>
              </View>
            );
          })}
        </View>
      </View>
    );
  }

  return (
    <View>
      <View className="flex-row items-center justify-between gap-2 pb-1">
        <Text accessibilityRole="header" className="min-w-0 flex-1 text-lg font-semibold text-foreground" numberOfLines={1}>{t("title")}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={t("close")} className="size-11 shrink-0 items-end justify-center" onPress={props.onClose}>
          <SymbolView name="chevron.down" size={16} tintColor={theme["--color-foreground-muted"]} />
        </Pressable>
      </View>
      {!props.loaded && !props.apps.length ? (
        <View className="items-center py-10"><ActivityIndicator /></View>
      ) : props.failed && !props.apps.length ? (
        <View className="items-center gap-3 px-4 py-8">
          <Text className="text-center text-sm text-foreground-muted">{t("loadFailed")}</Text>
          <Pressable accessibilityRole="button" onPress={props.onRetry} className="min-h-11 justify-center rounded-xl bg-secondary px-5 py-2">
            <Text className="font-semibold text-secondary-foreground">{t("retry")}</Text>
          </Pressable>
        </View>
      ) : !props.apps.length ? (
        <Text className="px-4 py-8 text-center text-sm text-foreground-muted">{t("empty")}</Text>
      ) : (
        <ScrollView style={{ flexShrink: 1, maxHeight: props.maxListHeight }} contentContainerStyle={{ paddingBottom: 8, gap: 14 }}>
          {pinned.length ? renderGroup(t("pinned"), pinned) : null}
          {recent.length ? renderGroup(t("recent"), recent) : null}
        </ScrollView>
      )}
    </View>
  );
}

export function RoomAppViewer(props: {
  readonly environmentId: EnvironmentId;
  readonly companionId: string;
  readonly app: CompanionApp;
  readonly onClose: () => void;
  readonly onTweak: (draftText: string) => void;
  readonly onPin: (app: CompanionApp, pinned: boolean) => Promise<void>;
  readonly onRestart: (app: CompanionApp) => Promise<void>;
  readonly onRemove: (app: CompanionApp) => Promise<void>;
}) {
  const { environmentId, companionId, app, onClose, onTweak, onPin, onRestart, onRemove } = props;
  const t = useAppsCopy();
  const locale = useLocale();
  const insets = useSafeAreaInsets();
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  const webRef = useRef<WebView<object>>(null);
  const alive = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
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
    setLoading(true);
    void (async () => {
      const prepared = await awaitPrepared(environmentId, 5_000, controller.signal);
      if (!prepared) throw new Error("offline");
      const { url } = await appsPost<{ url: string }>(environmentId, companionId, "open", { appId: app.id }, controller.signal, 25_000);
      const resolved = /^https?:\/\//i.test(url) ? url : `${prepared.httpBaseUrl.replace(/\/+$/, "")}${url.startsWith("/") ? url : `/${url}`}`;
      if (!controller.signal.aborted) setSrc(resolved);
    })().catch(() => {
      if (!controller.signal.aborted) { setFailed(true); setLoading(false); }
    });
    return () => controller.abort();
  }, [environmentId, companionId, app.id, tick]);

  useEffect(() => {
    if (src) send({ type: "rubato-theme", theme });
  }, [src, theme, send]);

  const onMessage = useCallback(async (event: WebViewMessageEvent) => {
    if (!alive.current || !src) return;
    const sender = event.nativeEvent.url;
    if (!sender || sender.startsWith("about:") || allowAppNavigation(sender, src) !== "allow") return;
    let req: CompanionAppRequest;
    try {
      if (typeof event.nativeEvent.data !== "string" || event.nativeEvent.data.length > 262_144) return;
      req = JSON.parse(event.nativeEvent.data) as CompanionAppRequest;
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
      if (method !== "data.read" && method !== "data.write" && !app.permissions.includes(method)) {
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
        Alert.alert(typeof params.title === "string" ? params.title : app.name, params.text.slice(0, 400));
        return reply({ result: true });
      }
      if (method === "message") {
        if (typeof params.text !== "string" || !params.text.trim()) return reply({ error: "Missing text" });
        if (params.draft === true) { onTweak(params.text.slice(0, 2_000)); onClose(); return reply({ result: true }); }
        const ok = await new Promise<boolean>((resolve) => Alert.alert(t("sendConfirm"), params.text as string, [
          { text: t("cancel"), style: "cancel", onPress: () => resolve(false) },
          { text: t("send"), onPress: () => resolve(true) },
        ]));
        if (!ok || !alive.current) return reply({ error: "Cancelled" });
      }
      const { result } = await appsPost<{ result: unknown }>(environmentId, companionId, "host", { appId: app.id, method, params });
      reply({ result });
    } catch {
      reply({ error: "Request failed" });
    }
  }, [src, app, companionId, environmentId, onTweak, onClose, send, t]);

  const canRestart = app.mode === "server";
  const menuActions: MenuAction[] = [
    { id: "pin", title: t(app.pinned ? "unpin" : "pin"), image: app.pinned ? "pin.slash" : "pin" },
    ...(canRestart ? [{ id: "restart", title: t("restart"), image: "arrow.clockwise" }] : []),
    { id: "remove", title: t("remove"), image: "trash", attributes: { destructive: true } },
  ];
  const tweak = (withError = false) => {
    onTweak(t(withError ? "tweakErrorPrompt" : "tweakPrompt").replace("{name}", app.name));
    onClose();
  };
  const restart = () => void onRestart(app).then(() => setTick((n) => n + 1)).catch(() => Alert.alert(t("updateFailed")));

  return (
    <Modal visible presentationStyle="fullScreen" animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 bg-sheet-solid" style={{ paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
        <View className="min-h-12 flex-row items-center gap-1 border-border px-2 py-1" style={{ borderBottomWidth: StyleSheet.hairlineWidth }}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("close")} onPress={onClose} className="size-11 shrink-0 items-center justify-center">
            <SymbolView name="xmark" size={18} tintColorClassName="text-foreground" />
          </Pressable>
          <Text className="min-w-0 flex-1 px-1 font-semibold text-foreground" numberOfLines={1}>{app.name}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={t("reload")} onPress={() => setTick((n) => n + 1)} className="size-11 shrink-0 items-center justify-center">
            <SymbolView name="arrow.clockwise" size={18} tintColorClassName="text-foreground" />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t("tweak")} onPress={() => tweak(failed)} className="size-11 shrink-0 items-center justify-center">
            <SymbolView name="pencil" size={18} tintColorClassName="text-foreground" />
          </Pressable>
          <MenuView actions={menuActions} onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "pin") void onPin(app, !app.pinned).catch(() => Alert.alert(t("updateFailed")));
            else if (nativeEvent.event === "restart") restart();
            else if (nativeEvent.event === "remove") Alert.alert(t("removeConfirm"), app.name, [
              { text: t("cancel"), style: "cancel" },
              { text: t("remove"), style: "destructive", onPress: () => void onRemove(app).then(onClose).catch(() => Alert.alert(t("updateFailed"))) },
            ]);
          }}>
            <Pressable accessibilityRole="button" accessibilityLabel={t("more")} className="size-11 shrink-0 items-center justify-center">
              <SymbolView name="ellipsis" size={18} tintColorClassName="text-foreground" />
            </Pressable>
          </MenuView>
        </View>
        <View className="flex-1 bg-sheet-solid">
          {failed ? (
            <View className="flex-1 items-center justify-center gap-3 px-6">
              <Text className="text-center font-semibold text-foreground">{t("openFailed")}</Text>
              <Pressable accessibilityRole="button" onPress={() => setTick((n) => n + 1)} className="min-h-11 justify-center rounded-xl bg-primary px-5 py-2">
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
                onMessage={(e) => void onMessage(e)}
                onLoadStart={() => setLoading(true)}
                onLoadEnd={() => { setLoading(false); send({ type: "rubato-theme", theme: themeRef.current }); }}
                onError={() => { setLoading(false); setFailed(true); }}
                onHttpError={(e) => { if (e.nativeEvent.statusCode === 401 || e.nativeEvent.statusCode >= 500) { setLoading(false); setFailed(true); } }}
                incognito javaScriptEnabled javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows={false}
                domStorageEnabled={false} sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false}
                allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
                mixedContentMode={src.startsWith("https://") ? "never" : "compatibility"}
                allowsLinkPreview={false} dataDetectorTypes={Platform.OS === "ios" ? "none" : undefined}
              />
              {loading ? <View pointerEvents="none" className="absolute inset-0 items-center justify-center bg-sheet-solid"><ActivityIndicator /></View> : null}
            </>
          ) : (
            <View className="flex-1 items-center justify-center"><ActivityIndicator /></View>
          )}
        </View>
      </View>
    </Modal>
  );
}
