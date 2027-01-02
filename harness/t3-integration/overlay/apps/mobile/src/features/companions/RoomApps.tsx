import { MOBILE_SHAPE } from "../../lib/designTokens";
// Companion mini apps on mobile, matching web's RubatoCompanionApps.tsx.
import type { ComponentType, PropsWithChildren } from "react";
import IconLayoutGridFilled from "@tabler/icons-react-native/IconLayoutGridFilled";
import { MenuView, type MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  appVector,
  parseRoomWallpaper,
  roomWallpaperAssetPath,
  type CompanionApp,
  type CompanionAppOpenParams,
  type CompanionAppRequest,
  type CompanionAppResponse,
  type CompanionAppTheme,
  type CompanionAppsListResult,
  type CompanionRoomState,
} from "@t3tools/shared/rubatoCompanionApps";
import { Image } from "expo-image";
import Svg, { Defs, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";
import * as Clipboard from "expo-clipboard";

import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";

import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { startRoomPoll } from "./roomPoll";
import { awaitPrepared, postRubato } from "./rubatoHttp";

const KO = {
  title: "미니앱",
  tabChat: "대화",
  working: "작업 중",
  idle: "대기 중",
  connecting: "연결 중…",
  disconnected: "오프라인",
  records: "최근 기록",
  create: "새 미니앱 요청하기",
  prompt: "이런 미니앱을 만들어 주세요: ",
  emptyDrawer: "아직 미니앱이 없어요. + 버튼으로 원하는 미니앱을 요청하세요.",
  room: "방",
  enter: "방 열기",
  undo: "이전 방으로 되돌리기",
  reset: "기본 방으로 되돌리기",
  shell: "기본 OS 셸로 쓰기",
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
  pin: "독에 고정",
  unpin: "독에서 빼기",
  restart: "다시 시작",
  stop: "중지",
  remove: "제거하기",
  removeConfirm: "이 미니앱을 제거할까요?",
  cancel: "취소하기",
  retry: "다시 시도",
  linkFailed: "이 링크를 열 수 없어요.",
  expand: "전체 화면으로 보기",
  ready: "준비됨",
  starting: "시작 중…",
  running: "실행 중",
  stopped: "대기 중",
  error: "확인 필요",

  tweakPrompt: "‘{name}’ 미니앱에서 바꾸고 싶은 게 있어요.",
  tweakErrorPrompt: "‘{name}’ 미니앱에 문제가 있어요. 확인하고 고쳐 주세요.",
  askToFix: "고쳐 달라고 하기",
} as const;

const EN: Record<keyof typeof KO, string> = {
  title: "Mini apps",
  tabChat: "Chat",
  working: "Working",
  idle: "Idle",
  connecting: "Connecting…",
  disconnected: "Offline",
  records: "Latest record",
  create: "Request a mini app",
  prompt: "Please make a mini app that ",
  emptyDrawer: "No mini apps yet. Tap + to request one.",
  room: "Room",
  enter: "Room",
  undo: "Restore previous room",
  reset: "Restore default room",
  shell: "Use as room shell",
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
  pin: "Pin to Dock",
  unpin: "Remove from Dock",
  restart: "Restart",
  stop: "Stop",
  remove: "Remove",
  removeConfirm: "Remove this mini app?",
  cancel: "Cancel",
  retry: "Try again",
  linkFailed: "Could not open this link.",
  expand: "Expand to full screen",
  ready: "Ready",
  starting: "Starting…",
  running: "Running",
  stopped: "Sleeping",
  error: "Needs attention",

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

const MAX_BRIDGE_BYTES = 10 * 1024 * 1024;
const BLOCKED_SCHEMES = new Set(["javascript:", "vbscript:", "file:"]);
function isLocalApp(app: CompanionApp): boolean {
  const source = (app as CompanionApp & { source?: unknown }).source;
  return (
    !source ||
    source === "local" ||
    (typeof source === "object" && (source as { type?: unknown }).type === "local")
  );
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  if (typeof cause === "string" && cause.trim()) return cause;
  return "Request failed";
}

export function resolveMobileAssetUrl(
  baseUrl: string | null | undefined,
  urlOrPath: string | null | undefined,
): string | undefined {
  if (!urlOrPath) return undefined;
  if (/^https?:\/\//i.test(urlOrPath)) return urlOrPath;
  if (!baseUrl) return undefined;
  return `${baseUrl.replace(/\/+$/, "")}${urlOrPath.startsWith("/") ? urlOrPath : `/${urlOrPath}`}`;
}

function AppIcon({
  icon,
  iconUrl,
  size = 18,
  tile = false,
  boxSize,
  borderRadius,
}: {
  readonly icon?: string;
  readonly iconUrl?: string | undefined;
  readonly size?: number;
  readonly tile?: boolean;
  readonly boxSize?: number;
  readonly borderRadius?: number;
}) {
  const [failedUri, setFailedUri] = useState<string>();
  const { path, tone } = appVector(icon);
  const theme = useUniwindTheme();
  if (iconUrl && failedUri !== iconUrl) {
    const dim = boxSize ?? size;
    const radius = borderRadius ?? Math.round(dim * 0.26);
    return (
      <View
        className="overflow-hidden border-border bg-card"
        style={{
          width: dim,
          height: dim,
          borderRadius: radius,
          borderWidth: tile ? 0 : StyleSheet.hairlineWidth,
        }}
      >
        <Image
          source={{ uri: iconUrl }}
          contentFit="cover"
          style={{ width: dim, height: dim }}
          accessibilityIgnoresInvertColors
          onError={() => setFailedUri(iconUrl)}
        />
      </View>
    );
  }
  const stroke =
    !tile || tone % 3 === 2
      ? theme["--color-primary-text"]
      : tone % 3 === 0
        ? theme["--color-primary-foreground"]
        : theme["--color-screen"];
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      <Path
        d={path}
        stroke={stroke}
        strokeWidth={1.9}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function RoomWallpaperLayer({
  wallpaper,
  wallpaperUrl,
  baseUrl,
  companionId,
}: {
  readonly wallpaper: string | null | undefined;
  readonly wallpaperUrl?: string | null;
  readonly baseUrl: string | null;
  readonly companionId: string;
}) {
  const [failedUri, setFailedUri] = useState<string>();
  const parsed = parseRoomWallpaper(wallpaper);
  if (!parsed) return <RoomBackdrop />;
  if (parsed.kind === "asset" || parsed.kind === "url") {
    const uri =
      parsed.kind === "asset"
        ? resolveMobileAssetUrl(
            baseUrl,
            wallpaperUrl ?? roomWallpaperAssetPath(companionId, parsed.path),
          )
        : parsed.url;
    if (!uri || failedUri === uri) return <RoomBackdrop />;
    return (
      <Image
        source={{ uri }}
        contentFit="cover"
        style={StyleSheet.absoluteFill}
        accessibilityIgnoresInvertColors
        onError={() => setFailedUri(uri)}
      />
    );
  }
  if (parsed.nativeGradient) {
    const { kind, angleDeg, stops } = parsed.nativeGradient;
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    const dx = Math.cos(rad) * 0.5;
    const dy = Math.sin(rad) * 0.5;
    const x1 = `${Math.round((0.5 - dx) * 100)}%`;
    const y1 = `${Math.round((0.5 - dy) * 100)}%`;
    const x2 = `${Math.round((0.5 + dx) * 100)}%`;
    const y2 = `${Math.round((0.5 + dy) * 100)}%`;
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100">
          <Defs>
            {kind === "linear" ? (
              <LinearGradient id="rubato-room-wp" x1={x1} y1={y1} x2={x2} y2={y2}>
                {stops.map((stop, idx) => (
                  <Stop
                    key={idx}
                    offset={
                      stop.offset ?? `${Math.round((idx / Math.max(1, stops.length - 1)) * 100)}%`
                    }
                    stopColor={stop.color}
                  />
                ))}
              </LinearGradient>
            ) : (
              <RadialGradient id="rubato-room-wp" cx="50%" cy="50%" r="70%">
                {stops.map((stop, idx) => (
                  <Stop
                    key={idx}
                    offset={
                      stop.offset ?? `${Math.round((idx / Math.max(1, stops.length - 1)) * 100)}%`
                    }
                    stopColor={stop.color}
                  />
                ))}
              </RadialGradient>
            )}
          </Defs>
          <Rect x="0" y="0" width="100" height="100" fill="url(#rubato-room-wp)" />
        </Svg>
      </View>
    );
  }
  if (parsed.nativeColor) {
    return (
      <View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: parsed.nativeColor }]}
      />
    );
  }
  return null;
}

export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const url = new URL(raw);
    const protocol = url.protocol.toLowerCase();
    if (
      BLOCKED_SCHEMES.has(protocol) ||
      protocol === "blob:" ||
      protocol === "data:" ||
      protocol === "about:"
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function allowAppNavigation(
  targetUrl: string,
  sessionUrl: string | null,
): "allow" | "external" | "block" {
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
  const encoded = JSON.stringify(JSON.stringify(event))
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029")
    .replaceAll("<", "\\u003c");
  return `(function(){try{window.dispatchEvent(new MessageEvent('message',{data:${encoded}}));}catch(e){}})();true;`;
}

function appsPost<T>(
  env: EnvironmentId,
  companionId: string,
  action: string,
  extra: Record<string, unknown> = {},
  signal?: AbortSignal,
  timeoutMs?: number,
) {
  return postRubato<T>(
    env,
    "/rubato/companion",
    "apps",
    { companionId, action, ...extra },
    { signal, timeoutMs },
  );
}

export function useRoomApps(
  environmentId: EnvironmentId | null,
  companionId: string,
  visible: boolean,
) {
  const [apps, setApps] = useState<readonly CompanionApp[]>([]);
  const [layout, setLayout] = useState<CompanionRoomState>();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const key = environmentId ? `${environmentId}:${companionId}` : null;

  useEffect(() => {
    generation.current++;
    setApps([]);
    setLayout(undefined);
    setLoaded(false);
    setFailed(false);
    setBaseUrl(null);
  }, [key]);

  useEffect(() => {
    if (!visible || !environmentId) return;
    const controller = new AbortController();
    void awaitPrepared(environmentId, 5_000, controller.signal)
      .then((prepared) => {
        if (!controller.signal.aborted && prepared?.httpBaseUrl) {
          setBaseUrl(prepared.httpBaseUrl.replace(/\/+$/, ""));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [environmentId, visible, revision]);

  useEffect(() => {
    if (!visible || !environmentId) return;
    return startRoomPoll(3_000, async (signal) => {
      const result = await appsPost<Partial<CompanionAppsListResult>>(
        environmentId,
        companionId,
        "list",
        {},
        signal,
        6_000,
      ).catch(() => null);
      if (signal.aborted) return false;
      if (!result) {
        setFailed(true);
        return 10_000;
      }
      const next = result.apps ?? [];
      setApps((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
      const room: CompanionRoomState = result.room ?? {
        items: next.map(({ id }, i) => ({
          kind: "app",
          id,
          appId: id,
          x: i % 8,
          y: Math.floor(i / 8),
          w: 1,
          h: 1,
        })),
        dock: [...next]
          .sort((a, b) => Number(b.pinned) - Number(a.pinned))
          .slice(0, 4)
          .map((a) => a.id),
        shellAppId: null,
        defaultView: "chat",
        canUndo: false,
      };
      setLayout((old) => (JSON.stringify(old) === JSON.stringify(room) ? old : room));
      setLoaded(true);
      setFailed(false);
    });
  }, [environmentId, companionId, visible, revision]);

  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  const change = useCallback(
    async (action: "set_room" | "undo_shell", args: Record<string, unknown>) => {
      if (!environmentId) return;
      const token = generation.current;
      const { room } = await appsPost<{ room: CompanionRoomState }>(
        environmentId,
        companionId,
        action,
        args,
      );
      if (token === generation.current) {
        setLayout(room);
        refresh();
      }
    },
    [environmentId, companionId, refresh],
  );
  const pin = (id: string, pinned: boolean) =>
    change("set_room", {
      dock: pinned
        ? [...new Set([...(layout?.dock ?? []), id])]
        : layout?.dock.filter((a) => a !== id),
    });
  const stop = useCallback(
    async (appId: string) => {
      if (!environmentId) return;
      await appsPost(environmentId, companionId, "stop", { appId });
      refresh();
    },
    [environmentId, companionId, refresh],
  );
  const restart = useCallback(
    async (appId: string) => {
      if (!environmentId) return;
      await appsPost(environmentId, companionId, "restart", { appId }, undefined, 25_000);
      refresh();
    },
    [environmentId, companionId, refresh],
  );
  const remove = useCallback(
    async (appId: string) => {
      if (!environmentId) return;
      await appsPost(environmentId, companionId, "remove", { appId });
      setApps((old) => old.filter((app) => app.id !== appId));
      refresh();
    },
    [environmentId, companionId, refresh],
  );
  return {
    apps,
    layout,
    loaded,
    failed,
    baseUrl,
    environmentId,
    companionId,
    refresh,
    change,
    pin,
    stop,
    restart,
    remove,
  };
}

function useMobileAppWebView({
  environmentId,
  companionId,
  app,
  widget = false,
  onOpenApp,
  onRoomChanged,
  onTweak,
  onClose,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly companionId: string;
  readonly app: CompanionApp;
  readonly widget?: boolean;
  readonly onOpenApp?: (params: CompanionAppOpenParams) => boolean;
  readonly onRoomChanged?: () => void;
  readonly onTweak?: (draftText: string) => void;
  readonly onClose?: () => void;
}) {
  const t = useAppsCopy();
  const locale = useLocale();
  const { themeId, themeAppearance, themeVariables } = useAppearancePreferences();
  const webRef = useRef<WebView<object>>(null);
  const alive = useRef(false);
  const appRef = useRef(app);
  useLayoutEffect(() => {
    appRef.current = app;
  }, [app]);
  const authRetries = useRef(0);
  const hadHttpErrorRef = useRef(false);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const theme = useMemo(
    () => buildAppTheme(themeAppearance, themeId, locale, themeVariables),
    [themeAppearance, themeId, locale, themeVariables],
  );
  const themeRef = useRef(theme);
  useLayoutEffect(() => {
    themeRef.current = theme;
  }, [theme]);
  const send = useCallback(
    (event: CompanionAppResponse) => webRef.current?.injectJavaScript(dispatchScript(event)),
    [],
  );

  // One-use ticket: never prefetch/HEAD; increment tick to reload with a fresh ticket.
  useEffect(() => {
    const controller = new AbortController();
    setSrc(null);
    setFailed(false);
    setErrorDetail(null);
    setLoading(true);
    if (!environmentId) {
      setStarting(false);
      setErrorDetail("offline");
      setFailed(true);
      setLoading(false);
      return () => controller.abort();
    }
    const current = appRef.current;
    const embedded = widget && isLocalApp(current);
    const serverStopped = current.mode === "server" && current.status !== "running";
    const needsStart = !embedded && serverStopped;
    setStarting(serverStopped);
    void (async () => {
      const prepared = await awaitPrepared(environmentId, 5_000, controller.signal);
      if (!prepared) throw new Error("offline");
      let opened: { url?: string; app?: CompanionApp } | undefined;
      if (embedded) {
        const ticket = await appsPost<{ result?: { url?: string; app?: CompanionApp } }>(
          environmentId,
          companionId,
          "host",
          { appId: app.id, method: "apps.url", params: { appId: app.id } },
          controller.signal,
          30_000,
        );
        if (ticket?.result?.url) opened = ticket.result;
      }
      if (!opened?.url) {
        if (needsStart) {
          await appsPost(
            environmentId,
            companionId,
            "start",
            { appId: app.id },
            controller.signal,
            30_000,
          );
        }
        opened = await appsPost<{ url?: string; app?: CompanionApp }>(
          environmentId,
          companionId,
          "open",
          { appId: app.id },
          controller.signal,
          25_000,
        );
        if (!needsStart && opened?.app?.mode === "server" && opened.app.status !== "running") {
          if (!controller.signal.aborted) setStarting(true);
          await appsPost(
            environmentId,
            companionId,
            "start",
            { appId: app.id },
            controller.signal,
            30_000,
          );
          opened = await appsPost<{ url?: string; app?: CompanionApp }>(
            environmentId,
            companionId,
            "open",
            { appId: app.id },
            controller.signal,
            25_000,
          );
        }
      }
      const url = opened?.url;
      if (typeof url !== "string" || !url.trim()) {
        throw new Error(current.error || "Missing app URL");
      }
      const resolved = /^https?:\/\//i.test(url)
        ? url
        : `${prepared.httpBaseUrl.replace(/\/+$/, "")}${url.startsWith("/") ? url : `/${url}`}`;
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
  }, [environmentId, companionId, app.id, widget, tick]);

  useEffect(() => {
    if (src) send({ type: "rubato-theme", theme });
  }, [src, theme, send]);

  const onMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      if (!alive.current || !src || !environmentId) return;
      const sender = event.nativeEvent.url;
      if (!sender || !/^https?:\/\//i.test(sender) || allowAppNavigation(sender, src) !== "allow")
        return;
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
      if (
        req?.type !== "rubato-app" ||
        typeof req.id !== "string" ||
        typeof req.method !== "string"
      )
        return;
      const params = req.params && typeof req.params === "object" ? req.params : {};
      const reply = (payload: { result?: unknown; error?: string }) => {
        if (alive.current) send({ type: "rubato-result", id: req.id, ...payload });
      };
      const dispatch = async () => {
        const { method } = req;
        if (method === "theme") return reply({ result: themeRef.current });
        if (method === "apps.open") {
          const appId = typeof params.appId === "string" ? params.appId.trim() : "";
          if (!appId) return reply({ error: "Missing appId" });
          const mode =
            params.mode === "split" || params.mode === "tab" || params.mode === "fullscreen"
              ? params.mode
              : undefined;
          if (!onOpenApp) return reply({ error: "App navigation unavailable" });
          const opened = onOpenApp({ appId, ...(mode ? { mode } : {}) });
          if (!opened) return reply({ error: "Mini app not found" });
          return reply({ result: true });
        }
        if (
          !isLocalApp(app) &&
          method !== "data.read" &&
          method !== "data.write" &&
          method !== "data.list" &&
          method !== "data.delete" &&
          !app.permissions.includes(method)
        ) {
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
          const text = typeof params.text === "string" ? params.text : (url ?? "");
          if (!text) return reply({ error: "Missing text" });
          await Share.share({
            message: text,
            ...(typeof params.title === "string" && { title: params.title }),
            ...(url && { url }),
          });
          return reply({ result: true });
        }
        if (method === "notify") {
          if (typeof params.text !== "string" || !params.text.trim())
            return reply({ error: "Missing text" });
          Alert.alert(typeof params.title === "string" ? params.title : app.name, params.text);
          return reply({ result: true });
        }
        if (method === "message") {
          if (typeof params.text !== "string" || !params.text.trim())
            return reply({ error: "Missing text" });
          if (params.draft === true) {
            if (!onTweak) return reply({ error: "Composer unavailable" });
            onTweak(params.text);
            onClose?.();
            return reply({ result: true });
          }
        }
        const { result } = await appsPost<{ result: unknown }>(environmentId, companionId, "host", {
          appId: app.id,
          method,
          params,
        });
        if (/^(tabs|room|os)\./.test(method)) onRoomChanged?.();
        reply({ result });
      };
      await dispatch().catch((cause: unknown) => reply({ error: errorMessage(cause) }));
    },
    [src, app, companionId, environmentId, onOpenApp, onRoomChanged, onTweak, onClose, send],
  );

  const manualReload = useCallback(() => {
    authRetries.current = 0;
    setTick((n) => n + 1);
  }, []);

  const renderWebView = (extra?: { readonly nestedScrollEnabled?: boolean }) => {
    if (!src) return null;
    return (
      <WebView
        ref={webRef}
        key={src}
        source={{ uri: src }}
        style={{ flex: 1, backgroundColor: themeVariables["--color-sheet-solid"] }}
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={({ url, isTopFrame }) => {
          if (isTopFrame === false) return true;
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
        onLoadStart={() => {
          hadHttpErrorRef.current = false;
          setLoading(true);
        }}
        onLoadEnd={() => {
          setLoading(false);
          if (!hadHttpErrorRef.current) authRetries.current = 0;
          send({ type: "rubato-theme", theme: themeRef.current });
        }}
        onError={() => {
          setLoading(false);
          setFailed(true);
        }}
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
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode={src.startsWith("https://") ? "never" : "compatibility"}
        allowsLinkPreview={true}
        {...(extra?.nestedScrollEnabled ? { nestedScrollEnabled: true } : {})}
      />
    );
  };

  return {
    src,
    loading,
    starting,
    failed,
    errorDetail,
    manualReload,
    renderWebView,
  };
}

function RoomWidgetTile({
  environmentId,
  companionId,
  baseUrl,
  app,
  item,
  onOpen,
  onOpenApp,
  onRoomChanged,
  onTweak,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly companionId: string;
  readonly baseUrl: string | null;
  readonly app: CompanionApp;
  readonly item: CompanionRoomState["items"][number];
  readonly onOpen: (appId: string) => void;
  readonly onOpenApp: (params: CompanionAppOpenParams) => boolean;
  readonly onRoomChanged: () => void;
  readonly onTweak?: (draftText: string) => void;
}) {
  const t = useAppsCopy();
  const theme = useUniwindTheme();
  const title = item.title || app.name;
  const iconUri = resolveMobileAssetUrl(baseUrl, app.iconUrl);
  const contentHeight = item.h >= 3 ? 240 : item.h === 1 ? 132 : 188;
  const { src, loading, starting, failed, errorDetail, manualReload, renderWebView } =
    useMobileAppWebView({
      environmentId,
      companionId,
      app,
      widget: true,
      onOpenApp,
      onRoomChanged,
      ...(onTweak ? { onTweak } : {}),
    });

  return (
    <View
      className="overflow-hidden bg-grouped-card"
      style={{
        borderRadius:
          Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme["--color-border-subtle"],
      }}
    >
      <View
        className="min-h-11 flex-row items-center gap-2 pl-3 pr-0.5"
        style={{
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme["--color-border-subtle"],
        }}
      >
        <AppIcon icon={app.icon} iconUrl={iconUri} size={16} boxSize={24} borderRadius={7} />
        <Text className="min-w-0 flex-1 text-sm font-semibold text-foreground" numberOfLines={1}>
          {title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${t("expand")}`}
          onPress={() => onOpen(app.id)}
          className="size-11 shrink-0 items-center justify-center active:opacity-60"
        >
          <SymbolView
            name="arrow.up.left.and.arrow.down.right"
            size={15}
            tintColorClassName="text-foreground-muted"
          />
        </Pressable>
      </View>
      <View className="bg-sheet-solid" style={{ height: contentHeight }}>
        {failed ? (
          <View className="flex-1 items-center justify-center gap-2 px-4 py-3">
            <Text className="text-center text-sm text-foreground-muted" numberOfLines={2}>
              {app.description?.trim() || errorDetail || t("openFailed")}
            </Text>
            <View className="flex-row items-center gap-2">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${title}, ${t("retry")}`}
                onPress={manualReload}
                className="min-h-11 justify-center rounded-xl bg-secondary px-4 py-2 active:opacity-70"
              >
                <Text className="text-xs font-semibold text-secondary-foreground">
                  {t("retry")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${title}, ${t("open")}`}
                onPress={() => onOpen(app.id)}
                className="min-h-11 justify-center rounded-xl bg-primary px-4 py-2 active:opacity-70"
              >
                <Text className="text-xs font-semibold text-primary-foreground">{t("open")}</Text>
              </Pressable>
            </View>
          </View>
        ) : src ? (
          <>
            {renderWebView({ nestedScrollEnabled: true })}
            {loading ? (
              <View
                pointerEvents="none"
                className="absolute inset-0 items-center justify-center bg-sheet-solid"
              >
                <ActivityIndicator />
              </View>
            ) : null}
          </>
        ) : (
          <View className="flex-1 items-center justify-center gap-2 px-4">
            <ActivityIndicator />
            <Text className="text-xs text-foreground-muted">
              {t(starting ? "startingApp" : "loading")}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

export function AppLaunchCard({
  app,
  onOpen,
  loaded,
  failed,
  onRetry,
  baseUrl,
}: {
  readonly app: CompanionApp | undefined;
  readonly loaded?: boolean;
  readonly failed?: boolean;
  readonly onRetry?: () => void;
  readonly onOpen: (appId: string) => void;
  readonly baseUrl?: string | null;
}) {
  const t = useAppsCopy();
  if (!app) {
    if (failed && !loaded) {
      return (
        <View className="flex-row items-center gap-2 self-start py-1">
          <Text className="text-sm text-foreground-muted">{t("offline")}</Text>
          {onRetry ? (
            <Pressable
              accessibilityRole="button"
              onPress={onRetry}
              className="min-h-11 justify-center px-2 active:opacity-70"
            >
              <Text className="text-sm font-medium text-primary-text">{t("retry")}</Text>
            </Pressable>
          ) : null}
        </View>
      );
    }
    return (
      <Text className="text-sm text-foreground-muted">{t(loaded ? "missing" : "loading")}</Text>
    );
  }
  const status = app.status;
  const tone =
    status === "error"
      ? "text-danger-foreground"
      : status === "running" || status === "starting"
        ? "text-primary-text"
        : "text-foreground-muted";
  const sub = app.description?.trim() || t(status);
  const iconUri = resolveMobileAssetUrl(baseUrl, app.iconUrl);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${app.name}, ${t("open")}`}
      onPress={() => onOpen(app.id)}
      className="min-h-11 flex-row items-center gap-3 self-start rounded-2xl border-border bg-card px-4 py-3 active:opacity-75"
      style={{ maxWidth: "88%", borderWidth: StyleSheet.hairlineWidth }}
    >
      <AppIcon icon={app.icon} iconUrl={iconUri} size={24} boxSize={36} borderRadius={10} />
      <View className="min-w-0 shrink">
        <Text className="font-semibold text-foreground" numberOfLines={2}>
          {app.name}
        </Text>
        <Text className={`text-sm ${tone}`} numberOfLines={1}>
          {sub}
        </Text>
      </View>
      <View className="shrink-0 flex-row items-center gap-1 pl-1">
        <Text className="text-sm font-medium text-primary-text">{t("open")}</Text>
        <SymbolView name="chevron.right" size={12} tintColorClassName="text-primary-text" />
      </View>
    </Pressable>
  );
}

interface RoomSystem {
  readonly title: string;
  readonly status: "connecting" | "disconnected" | "working" | "idle";
  readonly active: boolean;
}

/** A quiet fold of the current theme behind the icons, replaced by any custom wallpaper. */
function RoomBackdrop() {
  const theme = useUniwindTheme();
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        accessible={false}
      >
        <Defs>
          <LinearGradient id="room-fold" x1="0%" x2="100%" y1="0%" y2="90%">
            <Stop offset="0%" stopColor={theme["--color-primary"]} stopOpacity={0.04} />
            <Stop offset="100%" stopColor={theme["--color-primary"]} stopOpacity={0.34} />
          </LinearGradient>
        </Defs>
        <Path d="M0 0 H100 V24 C68 60 38 23 0 72 Z" fill="url(#room-fold)" />
        <Path d="M0 72 C38 23 68 60 100 24 V100 H0 Z" fill="url(#room-fold)" />
        <Path d="M0 94 C43 54 72 92 100 51 V100 H0 Z" fill="url(#room-fold)" />
      </Svg>
    </View>
  );
}

// The paired Mac returns the daily index newest first. Only keep a real headline;
// an empty or unavailable index needs no placeholder on the home screen.
function RoomRecordPreview({
  environmentId,
  companionId,
  active,
}: {
  environmentId: EnvironmentId;
  companionId: string;
  active: boolean;
}) {
  type RecordDay = { date: string; headline: string };
  const t = useAppsCopy();
  const [latest, setLatest] = useState<RecordDay>();
  useEffect(() => {
    if (!active) return;
    return startRoomPoll(60_000, async (signal) => {
      const result = await postRubato<{ records: RecordDay[] }>(
        environmentId,
        "/rubato/memory",
        "companion-memory",
        { companionId },
        { signal },
      );
      if (!signal.aborted) setLatest(result.records.find((day) => day.headline.trim()));
    });
  }, [environmentId, companionId, active]);
  if (!latest) return null;
  return (
    <View
      className="gap-2 bg-grouped-card p-4"
      style={{
        borderRadius:
          Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios,
      }}
    >
      <View className="flex-row flex-wrap justify-between gap-1">
        <Text className="text-xs font-medium text-foreground-muted">{t("records")}</Text>
        <Text className="text-xs text-foreground-muted tabular-nums">{latest.date}</Text>
      </View>
      <Text numberOfLines={3} className="text-base text-foreground">
        {latest.headline}
      </Text>
    </View>
  );
}

function RoomClock({ system }: { system: RoomSystem }) {
  const { active } = system;
  const t = useAppsCopy();
  const locale = useLocale();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      const time = new Date();
      setNow(time);
      timer = setTimeout(update, 60_000 - (time.getTime() % 60_000));
    }
    update();
    return () => clearTimeout(timer);
  }, [active]);
  return (
    <View
      className="min-h-40 justify-center gap-1 bg-grouped-card px-4 py-5"
      style={{
        borderRadius:
          Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios,
      }}
    >
      <Text className="text-center text-base font-semibold text-primary-text tabular-nums">
        {now.toLocaleDateString(locale, { weekday: "long", month: "short", day: "numeric" })}
      </Text>
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        className="text-center font-medium text-foreground tabular-nums"
        style={{ fontSize: 56, letterSpacing: -1.5, includeFontPadding: false }}
      >
        {now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
      </Text>
      <Text
        className="text-center text-sm text-foreground-muted"
        numberOfLines={2}
        ellipsizeMode="middle"
      >
        {system.title} · {t(system.status)}
      </Text>
    </View>
  );
}

function RoomStarter({
  system,
  shell,
}: {
  system: RoomSystem;
  shell: ReturnType<typeof useRoomApps>;
}) {
  return (
    <View className="gap-3 px-1.5 pb-4">
      <RoomClock system={system} />
      {shell.environmentId && (
        <RoomRecordPreview
          key={`${shell.environmentId}:${shell.companionId}`}
          environmentId={shell.environmentId}
          companionId={shell.companionId}
          active={system.active}
        />
      )}
    </View>
  );
}

export function RoomAppsGrid({
  shell,
  onOpen,
  onChat,
  system,
  onTweak,
  top,
  Dock,
}: {
  Dock: ComponentType<PropsWithChildren>;
  shell: ReturnType<typeof useRoomApps>;
  onOpen: (id: string) => void;
  onChat: () => void;
  system: RoomSystem;
  onTweak: (draftText: string) => void;
  top: number;
}) {
  const { apps, layout } = shell;
  const t = useAppsCopy();
  const theme = useUniwindTheme();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const [drawer, setDrawer] = useState(false);
  const [width, setWidth] = useState(320);
  const ordered = [...(layout?.items ?? [])].sort((a, b) => a.y - b.y || a.x - b.x);
  const find = (id: string) => apps.find((a) => a.id === id);
  // User widgets take over the canvas. The drawer only lists actual mini apps.
  const hasWidgets = ordered.some((item) => item.kind === "widget" && find(item.appId));
  const openFromWidget = useCallback(
    ({ appId }: CompanionAppOpenParams) => {
      if (!apps.some((a) => a.id === appId)) return false;
      onOpen(appId);
      return true;
    },
    [apps, onOpen],
  );
  const running = (a: CompanionApp) => a.status === "running" || a.status === "starting";
  const pinned = layout?.dock ?? [];
  const recent = apps
    .filter((a) => !pinned.includes(a.id) && !running(a) && a.lastOpenedAt)
    .sort((a, b) => Date.parse(b.lastOpenedAt!) - Date.parse(a.lastOpenedAt!))
    .slice(0, 2);
  const dock = [
    ...pinned,
    ...apps.filter((a) => !pinned.includes(a.id) && running(a)).map((a) => a.id),
    ...recent.map((a) => a.id),
  ];
  // Leave enough room for at least one scrollable app on a 320 pt phone.
  const dockSide = dock.length ? 52 : 60;
  const dockTile = {
    width: dockSide,
    height: dockSide,
    borderRadius: Math.round(dockSide * 0.28),
    borderCurve: "continuous" as const,
  };
  const cell = Math.floor(
    (width - 24) / Math.max(2, Math.floor((width - 24) / (72 * Math.max(1, fontScale)))),
  );
  function icon(app: CompanionApp, small = false) {
    const tone = ["bg-primary", "bg-foreground", "bg-grouped-card"][appVector(app.icon).tone % 3];
    const side = small ? dockSide : 56;
    const radius = small ? dockTile.borderRadius : 16;
    const iconUri = resolveMobileAssetUrl(shell.baseUrl, app.iconUrl);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={app.name}
        className="items-center justify-center gap-1 active:opacity-60"
        style={{ width: small ? dockSide : cell, minHeight: small ? dockSide : 96 }}
        onPress={() => onOpen(app.id)}
      >
        <View
          className={`items-center justify-center overflow-hidden border-border ${iconUri ? "bg-card" : tone}`}
          style={{
            width: side,
            height: side,
            borderRadius: radius,
            borderCurve: "continuous",
            borderWidth: StyleSheet.hairlineWidth,
          }}
        >
          <AppIcon
            tile
            icon={app.icon}
            iconUrl={iconUri}
            size={small ? 28 : 30}
            boxSize={side}
            borderRadius={radius}
          />
        </View>
        {running(app) && (
          <View
            className="size-1 rounded-full bg-primary"
            style={small ? { position: "absolute", bottom: -8 } : undefined}
          />
        )}
        {!small && (
          <Text className="text-center text-xs font-medium text-foreground" numberOfLines={2}>
            {app.name}
          </Text>
        )}
      </Pressable>
    );
  }
  return (
    <View className="flex-1 bg-screen" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <RoomWallpaperLayer
        wallpaper={layout?.wallpaper}
        wallpaperUrl={layout?.wallpaperUrl}
        baseUrl={shell.baseUrl}
        companionId={shell.companionId}
      />
      <ScrollView
        key={drawer ? "drawer" : "home"}
        contentContainerStyle={{
          paddingTop: top + 12,
          paddingBottom: insets.bottom + 116,
          paddingHorizontal: 12,
        }}
      >
        {drawer && (
          <View
            className="mx-1.5 mb-3 gap-2 bg-grouped-card p-4"
            style={{
              borderRadius:
                Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios,
            }}
          >
            <Text accessibilityRole="header" className="text-lg font-semibold text-foreground">
              {t("title")}
            </Text>
            {!apps.length && !shell.failed && (
              <Text className="text-sm text-foreground-muted">
                {t(shell.loaded ? "emptyDrawer" : "loading")}
              </Text>
            )}
          </View>
        )}
        {(!drawer || !apps.length) && !hasWidgets && <RoomStarter system={system} shell={shell} />}
        {shell.failed && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("retry")}
            onPress={shell.refresh}
            className="min-h-11 justify-center px-5 py-3"
          >
            <Text className="text-center text-foreground">
              {t("loadFailed")} {t("retry")}
            </Text>
          </Pressable>
        )}
        {!drawer && (
          <View className="flex-row flex-wrap">
            {ordered.map((i) => {
              const app = find(i.appId);
              if (!app || i.kind !== "widget") return null;
              return (
                <View
                  key={i.id}
                  style={{ width: width < 350 || i.w >= 3 ? "100%" : "50%", padding: 6 }}
                >
                  <RoomWidgetTile
                    environmentId={shell.environmentId}
                    companionId={shell.companionId}
                    baseUrl={shell.baseUrl}
                    app={app}
                    item={i}
                    onOpen={onOpen}
                    onOpenApp={openFromWidget}
                    onRoomChanged={shell.refresh}
                    onTweak={onTweak}
                  />
                </View>
              );
            })}
          </View>
        )}
        <View className="flex-row flex-wrap">
          {(drawer ? apps : ordered.filter((i) => i.kind === "app").map((i) => find(i.appId))).map(
            (a, index) => (a ? <View key={`${a.id}:${index}`}>{icon(a)}</View> : null),
          )}
        </View>
      </ScrollView>
      <Dock>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("tabChat")}
          onPress={onChat}
          className="items-center justify-center active:opacity-60"
          style={{ ...dockTile, backgroundColor: theme["--color-primary"] }}
        >
          <SymbolView
            name={{ ios: "message.fill", android: "chat_bubble" }}
            size={Math.round(dockSide * 0.55)}
            tintColor={theme["--color-primary-foreground"]}
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("create")}
          onPress={() => onTweak(t("prompt"))}
          className="items-center justify-center active:opacity-60"
          style={{ ...dockTile, backgroundColor: theme["--color-foreground-muted"] }}
        >
          <SymbolView
            name="plus"
            size={Math.round(dockSide * 0.5)}
            weight="bold"
            tintColor={theme["--color-screen"]}
          />
        </Pressable>
        {dock.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ flexGrow: 0, flexShrink: 1 }}
            contentContainerStyle={{ gap: 12, paddingVertical: 8 }}
            className="-my-2"
          >
            {dock.map((id, index) => {
              const app = find(id);
              return app ? (
                <View key={id} className="flex-row items-center">
                  {index === pinned.length && index > 0 && (
                    <View
                      style={{
                        height: 32,
                        width: StyleSheet.hairlineWidth,
                        marginHorizontal: 6,
                        backgroundColor: theme["--color-border-subtle"],
                      }}
                    />
                  )}
                  {icon(app, true)}
                </View>
              ) : null;
            })}
          </ScrollView>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={drawer ? t("close") : t("title")}
          accessibilityState={{ expanded: drawer }}
          onPress={() => setDrawer(!drawer)}
          className="items-center justify-center active:opacity-60"
          style={{ ...dockTile, backgroundColor: theme["--color-foreground"] }}
        >
          {drawer ? (
            <SymbolView name="xmark" size={26} weight="bold" tintColor={theme["--color-screen"]} />
          ) : (
            <IconLayoutGridFilled
              size={Math.round(dockSide * 0.6)}
              color={theme["--color-screen"]}
            />
          )}
        </Pressable>
      </Dock>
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
  readonly docked?: boolean;
  readonly onShell?: () => Promise<void>;
  readonly onOpenApp?: (params: CompanionAppOpenParams) => boolean;
  readonly onRoomChanged?: () => void;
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
    onOpenApp,
    onRoomChanged,

    onClose,
    onTweak,
    onPin,
    onStop,
    onRestart,
    onRemove,
  } = props;
  const t = useAppsCopy();
  const insets = useSafeAreaInsets();
  const { src, loading, starting, failed, errorDetail, manualReload, renderWebView } =
    useMobileAppWebView({
      environmentId,
      companionId,
      app,
      ...(onOpenApp ? { onOpenApp } : {}),
      ...(onRoomChanged ? { onRoomChanged } : {}),
      onTweak,
      onClose,
    });

  const canRestart = app.mode === "server";
  const canStop =
    Boolean(onStop) &&
    app.mode === "server" &&
    (app.status === "running" || app.status === "starting");
  const menuActions: MenuAction[] = [
    {
      id: "pin",
      title: t(props.docked ? "unpin" : "pin"),
      image: props.docked ? "pin.slash" : "pin",
    },
    ...(props.onShell ? [{ id: "shell", title: t("shell"), image: "house" }] : []),
    ...(canStop ? [{ id: "stop", title: t("stop"), image: "stop.circle" }] : []),
    ...(canRestart ? [{ id: "restart", title: t("restart"), image: "arrow.clockwise" }] : []),
    { id: "remove", title: t("remove"), image: "trash", attributes: { destructive: true } },
  ];
  const tweak = (withError = false) => {
    onTweak(t(withError ? "tweakErrorPrompt" : "tweakPrompt").replace("{name}", app.name));
    onClose();
  };
  const restart = () => {
    void onRestart(app)
      .then(() => manualReload())
      .catch(() => Alert.alert(t("updateFailed")));
  };

  const isInline = presentation === "inline";
  const containerStyle = isInline
    ? { paddingTop: props.topInset ?? 0, paddingBottom: props.bottomInset ?? 0 }
    : {
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      };

  const body = (
    <View className="flex-1 bg-sheet-solid" style={containerStyle}>
      {!isInline && (
        <View
          className="min-h-11 flex-row items-center gap-1 border-border px-2 py-0.5"
          style={{ borderBottomWidth: StyleSheet.hairlineWidth }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("close")}
            onPress={onClose}
            className="size-11 shrink-0 items-center justify-center"
          >
            <SymbolView name="xmark" size={18} tintColorClassName="text-foreground" />
          </Pressable>
          <View className="min-w-0 flex-1 flex-row items-center gap-2 px-1">
            <Text className="min-w-0 flex-1 font-semibold text-foreground" numberOfLines={1}>
              {app.name}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("tweak")}
            onPress={() => tweak(failed)}
            className="size-11 shrink-0 items-center justify-center"
          >
            <SymbolView name="pencil" size={17} tintColorClassName="text-foreground" />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("reload")}
            onPress={manualReload}
            className="size-11 shrink-0 items-center justify-center"
          >
            <SymbolView name="arrow.clockwise" size={17} tintColorClassName="text-foreground" />
          </Pressable>
          <MenuView
            actions={menuActions}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "shell")
                void props
                  .onShell?.()
                  .then(onClose)
                  .catch(() => Alert.alert(t("updateFailed")));
              else if (nativeEvent.event === "pin")
                void onPin(app, !props.docked).catch(() => Alert.alert(t("updateFailed")));
              else if (nativeEvent.event === "stop" && onStop)
                void onStop(app)
                  .then(onClose)
                  .catch(() => Alert.alert(t("updateFailed")));
              else if (nativeEvent.event === "restart") restart();
              else if (nativeEvent.event === "remove")
                Alert.alert(t("removeConfirm"), app.name, [
                  { text: t("cancel"), style: "cancel" },
                  {
                    text: t("remove"),
                    style: "destructive",
                    onPress: () =>
                      void onRemove(app)
                        .then(onClose)
                        .catch(() => Alert.alert(t("updateFailed"))),
                  },
                ]);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("more")}
              className="size-11 shrink-0 items-center justify-center"
            >
              <SymbolView name="ellipsis" size={17} tintColorClassName="text-foreground" />
            </Pressable>
          </MenuView>
        </View>
      )}
      <View className="flex-1 bg-sheet-solid">
        {failed ? (
          <View className="flex-1 items-center justify-center gap-3 px-6">
            <Text className="text-center font-semibold text-foreground">{t("openFailed")}</Text>
            {errorDetail ? (
              <Text className="text-center text-xs text-foreground-muted" numberOfLines={3}>
                {errorDetail}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={manualReload}
              className="min-h-11 justify-center rounded-xl bg-primary px-5 py-2"
            >
              <Text className="font-semibold text-primary-foreground">{t("retry")}</Text>
            </Pressable>
            {canRestart ? (
              <Pressable
                accessibilityRole="button"
                onPress={restart}
                className="min-h-11 justify-center rounded-xl bg-secondary px-5 py-2"
              >
                <Text className="font-semibold text-secondary-foreground">{t("restart")}</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => tweak(true)}
              className="min-h-11 justify-center rounded-xl bg-secondary px-5 py-2"
            >
              <Text className="font-semibold text-secondary-foreground">{t("askToFix")}</Text>
            </Pressable>
          </View>
        ) : src ? (
          <>
            {renderWebView()}
            {loading ? (
              <View
                pointerEvents="none"
                className="absolute inset-0 items-center justify-center bg-sheet-solid"
              >
                <ActivityIndicator />
              </View>
            ) : null}
          </>
        ) : (
          <View className="flex-1 items-center justify-center gap-3 px-6">
            <ActivityIndicator />
            {starting ? (
              <Text className="text-sm text-foreground-muted">{t("startingApp")}</Text>
            ) : null}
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
