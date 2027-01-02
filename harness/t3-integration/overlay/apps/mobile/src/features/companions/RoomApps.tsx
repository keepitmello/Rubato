import { MOBILE_SHAPE } from "../../lib/designTokens";
// Companion mini apps on mobile, matching web's RubatoCompanionApps.tsx.
import type { ComponentType, PropsWithChildren } from "react";
import IconLayoutGridFilled from "@tabler/icons-react-native/IconLayoutGridFilled";
import { MenuView, type MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  flattenThemeColor,
  themeAccentWithContrast,
  themeColorWithAlpha,
} from "@t3tools/shared/mobileTheme";
import {
  roomTasks,
  roomTaskHeadline,
  type RoomPanel,
  type RoomTask,
} from "@t3tools/shared/rubatoRoomDelivery";
import {
  appVector,
  COMPANION_ROOM_BUILTIN_WIDGETS,
  DEFAULT_ROOM_BUILTIN_ITEMS,
  isBuiltinRoomWidget,
  parsePortalIcon,
  parseRoomWallpaper,
  roomWallpaperAssetPath,
  type CompanionApp,
  type CompanionAppOpenParams,
  type CompanionAppRequest,
  type CompanionAppResponse,
  type CompanionAppTheme,
  type CompanionAppsListResult,
  type CompanionRoomState,
  type CompanionRoomItem,
  type CompanionRoomPatch,
  type CompanionRoomPortalPatch,
} from "@t3tools/shared/rubatoCompanionApps";
import { Image } from "expo-image";
import { selectionAsync } from "expo-haptics";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  withRepeat,
  LinearTransition,
  FadeInDown,
} from "react-native-reanimated";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
  Text as SvgText,
} from "react-native-svg";
import * as Clipboard from "expo-clipboard";

import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  TextInput,
  type LayoutRectangle,
  type ScrollViewInstance,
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
  edit: "방 편집하기",
  done: "완료",
  back: "취소",
  customize: "꾸미기",
  gallery: "위젯 및 앱 추가",
  add: "추가하기",
  clock: "시계",
  calendar: "달력",
  tasks: "작업",
  needsReply: "답변 필요",
  queued: "순서 대기 중",
  noRecords: "아직 기록이 없어요.",
  icon: "앱 아이콘",
  widget: "위젯",
  dock: "독",
  editDock: "독 편집하기",
  removeTile: "방에서 빼기",
  earlier: "앞으로 이동하기",
  later: "뒤로 이동하기",
  size: "크기",
  small: "작게",
  medium: "중간",
  large: "크게",
  wallpaper: "배경화면",
  backgroundHint: "이미지 주소 또는 색상",
  invalidWallpaper: "이미지 주소나 색상을 확인하세요.",
  original: "기본",
  tide: "물결",
  sky: "하늘",
  glow: "노을",
  portal: "포털",
  portalDefault: "{name}의 방 열기",
  portalTitle: "포털 제목",
  portalIcon: "포털 아이콘",
  iconHint: "아이콘 이름 또는 이미지 주소",
  invalidIcon: "아이콘 이름이나 이미지 주소를 확인하세요.",
  homeIcon: "집",
  starIcon: "별",
  plantIcon: "새싹",
  musicIcon: "음표",
  heartIcon: "하트",
  subtitle: "부제목",
  preview: "미니앱 미리보기",
  portalReset: "포털 초기화하기",
  layoutReset: "기본 배치로 되돌리기",
  startInRoom: "먼저 방 열기",
  changed: "다른 기기에서 방을 편집했어요. 변경한 부분을 덮어쓸까요?",
  save: "저장하기",
  emptyDock: "독에 고정할 미니앱이 없어요.",
  label: "표시 이름",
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
  edit: "Edit Room",
  done: "Done",
  back: "Cancel",
  customize: "Customize",
  gallery: "Add Widgets & Apps",
  add: "Add",
  clock: "Clock",
  calendar: "Calendar",
  tasks: "Tasks",
  needsReply: "Needs reply",
  queued: "Queued",
  noRecords: "No records yet.",
  icon: "App icon",
  widget: "Widget",
  dock: "Dock",
  editDock: "Edit Dock",
  removeTile: "Remove from Room",
  earlier: "Move earlier",
  later: "Move later",
  size: "Size",
  small: "Small",
  medium: "Medium",
  large: "Large",
  wallpaper: "Wallpaper",
  backgroundHint: "Image URL or color",
  invalidWallpaper: "Check the image address or color.",
  original: "Default",
  tide: "Tide",
  sky: "Sky",
  glow: "Glow",
  portal: "Portal",
  portalDefault: "Open {name}’s room",
  portalTitle: "Portal title",
  portalIcon: "Portal icon",
  iconHint: "Icon name or image URL",
  invalidIcon: "Check the icon name or image URL.",
  homeIcon: "House",
  starIcon: "Star",
  plantIcon: "Sprout",
  musicIcon: "Music",
  heartIcon: "Heart",
  subtitle: "Subtitle",
  preview: "Preview mini apps",
  portalReset: "Reset portal",
  layoutReset: "Restore default layout",
  startInRoom: "Open Room first",
  changed: "Room changed on another device. Overwrite the parts you edited?",
  save: "Save",
  emptyDock: "No mini apps to pin yet.",
  label: "Display name",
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

export function roomHomeActions(
  layout: CompanionRoomState | undefined,
  copy: Copy,
  undo: (reset: boolean) => void,
) {
  const actions = [];
  if (layout?.canUndo) actions.push({ id: "undo", title: copy("undo"), run: () => undo(false) });
  if (layout?.shellAppId || layout?.wallpaper || layout?.customCss || layout?.portal || layout?.chatTheme) {
    actions.push({ id: "reset", title: copy("reset"), run: () => undo(true) });
  }
  return actions;
}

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

// Desktop saves theme references in its wallpaper presets. Resolve those for the
// native gradient renderer without changing the expression stored on the Mac.
function nativeWallpaper(value: string | null | undefined, palette: RoomPalette) {
  const raw = parseRoomWallpaper(value);
  if (raw?.kind !== "css" || !raw.value.includes("var(")) return raw;
  const roles = new Map([
    ["background", palette.paper],
    ["card", palette.paper],
    ["foreground", palette.ink],
    ["primary", palette.accent],
    ["app-theme-accent", palette.accent],
    ["info", palette.sky],
    ["success", palette.sea],
  ]);
  const resolved = raw.value
    .replace(/var\(--([\w-]+)\)/g, (source, role: string) => roles.get(role) ?? source)
    .replace(
      /color-mix\(in okl(?:ab|ch),\s*(#[\da-f]+)\s+(\d+)%,\s*(#[\da-f]+)\)/gi,
      (_, tone: string, percent: string, base: string) =>
        flattenThemeColor(themeColorWithAlpha(tone, Number(percent) / 100), base),
    );
  return parseRoomWallpaper(resolved);
}

// The server signs assets per companion home, not per path. With no signed artwork yet,
// wait for Save to return the first URL instead of loading an unauthorized preview.
function roomAssetPreview({ layout, companionId, baseUrl }: RoomShell, path: string, saved?: string | null) {
  if (saved) return resolveMobileAssetUrl(baseUrl, saved);
  const prefix = roomWallpaperAssetPath(companionId, "");
  for (const url of [
    layout?.wallpaperUrl,
    layout?.portal?.backgroundUrl,
    layout?.portal?.iconUrl,
    layout?.chatTheme?.wallpaperUrl,
  ]) {
    if (!url?.startsWith(prefix)) continue;
    const token = new URLSearchParams(url.slice(url.indexOf("?"))).get("__rubato_media");
    if (token) {
      const asset = roomWallpaperAssetPath(companionId, path);
      return resolveMobileAssetUrl(baseUrl, `${asset}&__rubato_media=${encodeURIComponent(token)}`);
    }
  }
  return undefined;
}

function RoomWallpaperLayer({
  palette,
  wallpaper,
  wallpaperUrl,
  shell,
}: {
  readonly palette: RoomPalette;
  readonly wallpaper: string | null | undefined;
  readonly wallpaperUrl?: string | null;
  readonly shell: RoomShell;
}) {
  const [failedUri, setFailedUri] = useState<string>();
  const gradientId = `room-wall-${useId().replace(/\W/g, "")}`;
  const parsed = nativeWallpaper(wallpaper, palette);
  if (!parsed) return <RoomBackdrop palette={palette} />;
  if (parsed.kind === "asset" || parsed.kind === "url") {
    const uri =
      parsed.kind === "asset"
        ? roomAssetPreview(shell, parsed.path, wallpaperUrl)
        : parsed.url;
    if (!uri || failedUri === uri) return <RoomBackdrop palette={palette} />;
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
              <LinearGradient id={gradientId} x1={x1} y1={y1} x2={x2} y2={y2}>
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
              <RadialGradient id={gradientId} cx="50%" cy="50%" r="70%">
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
          <Rect x="0" y="0" width="100" height="100" fill={`url(#${gradientId})`} />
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
  const contentHeight = item.h >= 3 ? 296 : item.h === 1 || item.w <= 3 ? 132 : 188;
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

// Pull the light and shade of the two lenses from the same two theme hues as the widgets.
function useRoomPalette() {
  const theme = useUniwindTheme();
  const { themeAppearance } = useAppearancePreferences();
  return useMemo(() => {
    const dark = themeAppearance === "dark";
    const paper = theme["--color-card"];
    const ink = theme["--color-foreground"];
    const light = dark ? ink : paper;
    const blue = theme["--color-update"];
    const accent = theme["--color-primary"];
    return {
      dark,
      paper,
      ink,
      light,
      accent,
      shadow: theme["--color-primary-shadow"],
      sky: themeAccentWithContrast(blue, [paper], dark ? 3.35 : 2.5),
      sea: themeAccentWithContrast(accent, [ink], dark ? 2.8 : 7),
      deep: themeAccentWithContrast(blue, [light], 7.5),
    };
  }, [theme, themeAppearance]);
}

type RoomPalette = ReturnType<typeof useRoomPalette>;

/** Each lens uses a single radial profile for its interior, refracted lip and outer glow. */
function RoomBackdrop({ palette }: { palette: RoomPalette }) {
  const { dark, paper, light, sky, sea, deep } = palette;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 400 860"
        preserveAspectRatio="none"
        accessible={false}
      >
        <Defs>
          <LinearGradient id="room-sky" x1="60%" x2="30%" y1="0%" y2="100%">
            <Stop offset="0" stopColor={paper} />
            <Stop offset=".36" stopColor={dark ? deep : sky} />
            <Stop offset=".64" stopColor={dark ? paper : light} />
            <Stop offset="1" stopColor={dark ? deep : sky} />
          </LinearGradient>
          <RadialGradient id="room-upper">
            <Stop offset="0" stopColor={paper} />
            <Stop offset=".58" stopColor={sky} stopOpacity={dark ? 0.26 : 0.48} />
            <Stop offset=".83" stopColor={deep} stopOpacity={0.72} />
            <Stop offset=".947" stopColor={sky} stopOpacity={dark ? 0.45 : 1} />
            <Stop offset=".955" stopColor={light} stopOpacity={0.52} />
            <Stop offset=".958" stopColor={deep} stopOpacity={0.32} />
            <Stop offset="1" stopColor={deep} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="room-lower">
            <Stop offset="0" stopColor={deep} />
            <Stop offset=".47" stopColor={sky} stopOpacity={dark ? 0.56 : 1} />
            <Stop offset=".8" stopColor={dark ? deep : sea} />
            <Stop offset=".916" stopColor={dark ? sky : sea} stopOpacity={0.8} />
            <Stop offset=".948" stopColor={light} stopOpacity={dark ? 0.58 : 0.9} />
            <Stop offset=".951" stopColor={dark ? sky : sea} stopOpacity={0.36} />
            <Stop offset="1" stopColor={dark ? sky : sea} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="room-glow">
            <Stop offset="0" stopColor={light} stopOpacity={dark ? 0.38 : 0.7} />
            <Stop offset="1" stopColor={light} stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id="room-arc" x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0" stopColor={sky} stopOpacity={0} />
            <Stop offset="1" stopColor={sky} stopOpacity={0.36} />
          </LinearGradient>
          <LinearGradient id="room-haze" x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0" stopColor={paper} />
            <Stop offset=".38" stopColor={paper} stopOpacity={0.97} />
            <Stop offset="1" stopColor={paper} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="400" height="860" fill="url(#room-sky)" />
        <Rect x="-786" y="-515" width="1180" height="1180" fill="url(#room-upper)" />
        <Rect x="4" y="456" width="980" height="1080" fill="url(#room-lower)" />
        <Rect
          x="42"
          y="487"
          width="484"
          height="219"
          fill="url(#room-glow)"
          transform="rotate(-28 284 596)"
        />
        <Path
          d="M-5 544 Q154 696 405 700 V0 H-5Z"
          fill="url(#room-arc)"
          stroke={light}
          strokeOpacity={0.52}
          strokeWidth={0.8}
        />
        <Rect width="400" height="273" fill="url(#room-haze)" />
      </Svg>
    </View>
  );
}

function RoomPaper({
  children,
  color,
  tint,
  id,
  square,
  label,
}: PropsWithChildren<{
  color: string;
  tint: string;
  id: string;
  square?: boolean;
  label?: string;
}>) {
  const theme = useUniwindTheme();
  const radius = Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios;
  const shape = { borderRadius: radius, borderCurve: "continuous" as const };
  return (
    <View
      accessible={Boolean(label)}
      accessibilityLabel={label}
      style={{
        ...shape,
        ...(square && { width: "100%" as const, aspectRatio: 1 }),
        backgroundColor: color,
        shadowColor: theme["--color-primary-shadow"],
        shadowOpacity: 0.2,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 5 },
        elevation: 4,
      }}
    >
      <View
        style={{ ...StyleSheet.absoluteFill, ...shape, overflow: "hidden" }}
        pointerEvents="none"
      >
        <Svg width="100%" height="100%" accessible={false}>
          <Defs>
            <LinearGradient id={id} x1="10%" x2="85%" y1="0%" y2="100%">
              <Stop offset="0" stopColor={tint} stopOpacity={0} />
              <Stop offset="1" stopColor={tint} stopOpacity={0.34} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill={`url(#${id})`} />
        </Svg>
      </View>
      <View style={square ? StyleSheet.absoluteFill : undefined}>{children}</View>
    </View>
  );
}

function RoomCalendar({ now, locale }: { now: Date; locale: string }) {
  const theme = useUniwindTheme();
  const first = new Date(now.getFullYear(), now.getMonth(), 1).getDay();
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const rows = Math.ceil((first + days) / 7);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  const x = (index: number) => 20 + (index % 7) * 20;
  const y = (index: number) => 56 + (Math.floor(index / 7) * 85) / (rows - 1);
  const today = first + now.getDate() - 1;
  return (
    <RoomPaper
      square
      id="room-month"
      label={now.toLocaleDateString(locale, { dateStyle: "full" })}
      color={theme["--color-card"]}
      tint={theme["--color-update"]}
    >
      <Svg width="100%" height="100%" viewBox="0 0 160 160" accessible={false}>
        <SvgText x={15} y={27} fill={theme["--color-primary-text"]} fontSize={17} fontWeight="700">
          {now.toLocaleDateString(locale, { month: "long" })}
        </SvgText>
        {Array.from({ length: 7 }, (_, i) => (
          <SvgText
            key={i}
            x={x(i)}
            y={42}
            textAnchor="middle"
            fontSize={10}
            fontWeight="600"
            fill={theme["--color-foreground-muted"]}
          >
            {weekday.format(new Date(now.getFullYear(), now.getMonth(), 1 - first + i))}
          </SvgText>
        ))}
        <Circle cx={x(today)} cy={y(today)} r={9} fill={theme["--color-primary"]} />
        {Array.from({ length: days }, (_, i) => (
          <SvgText
            key={i}
            x={x(first + i)}
            y={y(first + i) + 4}
            fontSize={11.5}
            textAnchor="middle"
            fontWeight={i + first === today ? "700" : "500"}
            fill={
              i + first === today
                ? theme["--color-primary-foreground"]
                : theme["--color-foreground"]
            }
          >
            {String(i + 1)}
          </SvgText>
        ))}
      </Svg>
    </RoomPaper>
  );
}

// Resync at minute boundaries and on resume; the native UI thread owns the sweep.
function RoomSweep({ now, color }: { now: Date; color: string }) {
  const reduced = useReducedMotion();
  const angle = useSharedValue(now.getSeconds() * 6);
  useEffect(() => {
    if (reduced) return;
    const elapsed = Date.now() % 60_000;
    angle.set(elapsed * 0.006);
    angle.set(withTiming(360, { duration: 60_000 - elapsed, easing: Easing.linear }));
    return () => cancelAnimation(angle);
  }, [now, reduced, angle]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${angle.get()}deg` }] }));
  if (reduced) return null;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]} pointerEvents="none">
      <Svg width="100%" height="100%" viewBox="-66 -66 132 132" accessible={false}>
        <Path d="M0 13V-57" stroke={color} strokeWidth={1.2} />
        <Circle r={2.6} fill={color} />
      </Svg>
    </Animated.View>
  );
}

function RoomDial({
  now,
  time,
  active,
  palette,
}: {
  now: Date;
  time: string;
  active: boolean;
  palette: RoomPalette;
}) {
  const { paper, ink, accent, sky } = palette;
  const minute = now.getMinutes();
  return (
    <RoomPaper square id="room-dial" label={time} color={paper} tint={sky}>
      <Svg width="100%" height="100%" viewBox="-66 -66 132 132" accessible={false}>
        <Circle r={60} fill={paper} />
        {Array.from({ length: 60 }, (_, i) => (
          <Path
            key={i}
            d="M0 -57v4"
            transform={`rotate(${6 * i})`}
            stroke={ink}
            strokeWidth={i % 5 ? 0.7 : 1.4}
            opacity={i % 5 ? 0.53 : 1}
          />
        ))}
        {Array.from({ length: 12 }, (_, i) => (
          <SvgText
            key={i}
            x={44 * Math.sin((i * Math.PI) / 6)}
            y={4.5 - 44 * Math.cos((i * Math.PI) / 6)}
            textAnchor="middle"
            fill={ink}
            fontSize={13}
            fontWeight="600"
          >
            {String(i || 12)}
          </SvgText>
        ))}
        <Path
          d="M0 1v-26"
          transform={`rotate(${now.getHours() * 30 + minute / 2})`}
          stroke={ink}
          strokeWidth={5.2}
          strokeLinecap="round"
        />
        <Path
          d="M0 1v-36"
          transform={`rotate(${minute * 6})`}
          stroke={ink}
          strokeWidth={3.6}
          strokeLinecap="round"
        />
        <Circle r={4} fill={ink} />
        <Circle r={2.5} fill={accent} />
        <Circle r={1} fill={paper} />
      </Svg>
      {active && <RoomSweep now={now} color={accent} />}
    </RoomPaper>
  );
}

type RoomShell = ReturnType<typeof useRoomApps>;
type RecordDay = { date: string; headline: string };

// The gallery and all copies of a widget share the same stream. Removing the last
// copy or covering the Room stops that stream.
function useRoomContent(
  { environmentId, companionId }: RoomShell,
  active: boolean,
  items: readonly CompanionRoomItem[],
  gallery: boolean,
) {
  const [records, setRecords] = useState<RecordDay[]>([]);
  const [tasks, setTasks] = useState<RoomTask[]>([]);
  const showRecords =
    active && (gallery || items.some((i) => i.kind === "builtin" && i.appId === "records"));
  const showTasks =
    active && (gallery || items.some((i) => i.kind === "builtin" && i.appId === "tasks"));
  useEffect(() => {
    if (!showRecords || !environmentId) return;
    return startRoomPoll(60_000, async (signal) => {
      const result = await postRubato<{ records: RecordDay[] }>(
        environmentId,
        "/rubato/memory",
        "companion-memory",
        { companionId },
        { signal },
      );
      if (!signal.aborted)
        setRecords(result.records.filter((day) => day.headline.trim()).slice(0, 3));
    });
  }, [environmentId, companionId, showRecords]);
  useEffect(() => {
    if (!showTasks || !environmentId) return;
    return startRoomPoll(10_000, async (signal) => {
      const panel = await postRubato<RoomPanel>(
        environmentId,
        "/rubato/companion",
        "panel",
        { companionId },
        { signal, timeoutMs: 4_000 },
      );
      if (signal.aborted) return false;
      const next = roomTasks(panel);
      setTasks((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
      return next.length ? 3_000 : 10_000;
    });
  }, [environmentId, companionId, showTasks]);
  const locale = useLocale();
  const now = useRoomClock(active);
  const time = now.toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return { records, tasks, now, time, locale };
}

function RoomBuiltin({
  item,
  palette,
  system,
  content,
  side,
}: {
  item: CompanionRoomItem;
  palette: RoomPalette;
  system: RoomSystem;
  content: ReturnType<typeof useRoomContent>;
  side: number;
}) {
  const t = useAppsCopy();
  const { dark, light, deep, sky, ink, paper } = palette;
  const { records, tasks, now, time, locale } = content;
  if (item.appId === "clock")
    return <RoomDial now={now} time={time} active={system.active} palette={palette} />;
  if (item.appId === "calendar") return <RoomCalendar now={now} locale={locale} />;
  const compact = item.w <= 3;
  const large = item.h >= 3;
  const padding = side < 146 ? 12 : 18;
  const minHeight = large ? side * 1.65 : compact ? side : 0;
  if (item.appId === "tasks") {
    const current = roomTaskHeadline(tasks);
    const visible = current
      ? [current, ...tasks.filter((task) => task !== current)].slice(0, large ? 4 : 1)
      : [];
    return (
      <RoomPaper id="room-tasks" color={paper} tint={sky}>
        <View style={{ minHeight, padding, gap: 8, justifyContent: "space-between" }}>
          <View className="flex-row flex-wrap items-center justify-between gap-1">
            <View className="flex-row items-center gap-1.5">
              <Svg width={19} height={19} viewBox="0 0 20 20" accessible={false}>
                <Path
                  d="m2 5 2 2 3-4m-5 9 2 2 3-4m3-5h8m-8 7h8"
                  fill="none"
                  stroke={ink}
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
              <Text className="text-sm font-semibold">{item.title || t("tasks")}</Text>
            </View>
            {current ? (
              <Text className="text-base font-semibold text-primary-text tabular-nums">
                {tasks.length}
              </Text>
            ) : (
              !compact && (
                <Text className="min-w-0 shrink text-sm" numberOfLines={2} ellipsizeMode="middle">
                  {system.title} · {t(system.status)}
                </Text>
              )
            )}
          </View>
          {visible.map((task) => (
            <View key={task.sessionId} className="gap-1">
              {task.title && (
                <Text className="text-base font-medium" numberOfLines={2}>
                  {task.title}
                </Text>
              )}
              <Text className="text-sm text-primary-text">
                {t(
                  task.status === "asked"
                    ? "needsReply"
                    : task.status === "queued"
                      ? "queued"
                      : "working",
                )}
              </Text>
            </View>
          ))}
          {compact && !current && (
            <Text className="text-sm" numberOfLines={3}>
              {system.title} · {t(system.status)}
            </Text>
          )}
        </View>
      </RoomPaper>
    );
  }
  return (
    <RoomPaper id="room-record" color={deep} tint={dark ? sky : ink}>
      <View
        style={{
          minHeight: Math.max(minHeight, side * 0.72),
          padding,
          gap: 8,
          justifyContent: "space-between",
        }}
      >
        <View className="flex-row flex-wrap items-center justify-between gap-1">
          <View className="flex-row items-center gap-1.5">
            <Svg width={19} height={19} viewBox="0 0 20 20" accessible={false}>
              <Path
                d="M4 2.5h10.5A2.5 2.5 0 0 1 17 5v10a2.5 2.5 0 0 1-2.5 2.5H4zM7 2.5v15m3-10h4m-4 3h3"
                fill="none"
                stroke={light}
                strokeWidth={1.65}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
            <Text className="text-sm font-semibold" style={{ color: light }}>
              {item.title || t("records")}
            </Text>
          </View>
          <Text className="text-xs tabular-nums" style={{ color: light }}>
            {large ? time : records[0]?.date}
          </Text>
        </View>
        {records.slice(0, large ? 3 : 1).map((day) => (
          <View key={day.date} className="gap-1">
            {large && (
              <Text className="text-xs tabular-nums" style={{ color: light }}>
                {day.date}
              </Text>
            )}
            <Text
              numberOfLines={large ? 2 : 3}
              className="font-medium"
              style={{
                color: light,
                fontSize: side < 146 ? 15 : 16,
                lineHeight: side < 146 ? 20 : 23,
              }}
            >
              {day.headline}
            </Text>
          </View>
        ))}
        {!records.length && (
          <Text className="text-sm" style={{ color: light }}>
            {t("noRecords")}
          </Text>
        )}
      </View>
    </RoomPaper>
  );
}

function useRoomClock(active: boolean) {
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
  return now;
}

type EditPanel = "gallery" | "customize" | "dock" | { id: string };
type RoomDraft = { base: CompanionRoomState; patch: CompanionRoomPatch };

// Six logical columns give a phone three icons or two small widgets per row.
// Preserve desktop coordinates until the user actually edits the grid.
function span(item: CompanionRoomItem) {
  return item.kind === "app" ? 2 : item.w <= 3 ? 3 : 6;
}

function pack(items: readonly CompanionRoomItem[]) {
  let x = 0,
    y = 0,
    row = 0;
  return items.map((item, index) => {
    const w = span(item);
    if (x + w > 6) {
      x = 0;
      y += row;
      row = 0;
    }
    const id = item.id.length > 64 ? `mobile-${index}-${item.id.slice(-48)}` : item.id;
    const placed = { ...item, id, x, y, w };
    x += w;
    row = Math.max(row, item.h);
    return placed;
  });
}

function move<T>(items: readonly T[], from: number, to: number) {
  const next = [...items];
  if (from >= 0 && from < items.length && to >= 0 && to < items.length) {
    next.splice(to, 0, next.splice(from, 1)[0]!);
  }
  return next;
}

function homeItems(
  layout: CompanionRoomState | undefined,
  apps: readonly CompanionApp[],
  patch?: CompanionRoomPatch,
): readonly CompanionRoomItem[] {
  if (patch?.items) return patch.items;
  if (patch?.items === null)
    return [
      ...DEFAULT_ROOM_BUILTIN_ITEMS,
      ...apps.map((app, i) => ({
        id: `icon-${i}`,
        kind: "app" as const,
        appId: app.id,
        w: 2,
        h: 2,
        x: 0,
        y: i + 4,
      })),
    ];
  const items = [...(layout?.items ?? [])].sort((a, b) => a.y - b.y || a.x - b.x);
  // Pre-customization servers didn't mark saved widget layouts.
  return layout?.itemsCustomized || items.some((item) => item.kind !== "app")
    ? items
    : [...DEFAULT_ROOM_BUILTIN_ITEMS, ...items];
}

function useRoomEditor(shell: RoomShell, revealFirst: () => void) {
  const t = useAppsCopy();
  const [draft, setDraft] = useState<RoomDraft>();
  const [panel, show] = useState<EditPanel>();
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const base = draft?.base ?? shell.layout;
  const patch = draft?.patch;
  const items = homeItems(base, shell.apps, patch);
  const pins =
    patch?.dock === null
      ? shell.apps.slice(0, 4).map((app) => app.id)
      : (patch?.dock ?? base?.dock ?? []);
  const background = patch?.wallpaper === undefined ? base?.wallpaper : patch.wallpaper;
  const portal = patch?.portal === undefined ? base?.portal : patch.portal;
  const begin = () => {
    if (!shell.layout || !shell.loaded || !shell.environmentId || draft) return;
    void selectionAsync();
    setDraft({ base: shell.layout, patch: {} });
  };
  function cancel() {
    if (pending.current) return;
    show(undefined);
    setDraft(undefined);
  }
  function update(change: CompanionRoomPatch) {
    setDraft((old) => old && { ...old, patch: { ...old.patch, ...change } });
  }
  function save() {
    if (!draft || pending.current) return;
    const { patch, base } = draft;
    const keys = Object.keys(patch) as (keyof CompanionRoomPatch)[];
    if (!keys.length) return cancel();
    const submit = async () => {
      if (pending.current) return;
      pending.current = true;
      setSaving(true);
      try {
        await shell.change("set_room", { ...patch });
        setDraft(undefined);
      } catch {
        Alert.alert(t("updateFailed"));
      } finally {
        pending.current = false;
        setSaving(false);
      }
    };
    // Signed asset URLs rotate independently of actual portal edits.
    const value = (room: CompanionRoomState, key: keyof CompanionRoomPatch) =>
      JSON.stringify(room[key], (field, v) =>
        field === "backgroundUrl" || field === "iconUrl" ? undefined : v,
      );
    const latest = shell.layout;
    if (
      latest &&
      keys.some(
        (key) =>
          value(base, key) !== value(latest, key) ||
          (key === "items" && base.itemsCustomized !== latest.itemsCustomized),
      )
    ) {
      Alert.alert(t("changed"), undefined, [
        { text: t("back"), style: "cancel" },
        { text: t("save"), onPress: submit },
      ]);
    } else void submit();
  }
  const replace = (next: readonly CompanionRoomItem[]) => update({ items: pack(next) });
  function add(kind: CompanionRoomItem["kind"], appId: string) {
    const builtin =
      kind === "builtin" ? DEFAULT_ROOM_BUILTIN_ITEMS.find((i) => i.appId === appId) : undefined;
    const stem = builtin?.id ?? `${kind}-${appId.slice(0, 42)}`;
    let id = stem;
    for (let n = 2; items.some((i) => i.id === id); n++) id = `${stem}-${n}`;
    const entry = builtin
      ? { ...builtin, id }
      : {
          id,
          kind,
          appId,
          x: 0,
          y: 0,
          w: kind === "app" ? 2 : 6,
          h: 2,
        };
    replace([entry, ...items]);
    show(undefined);
    revealFirst();
    void selectionAsync();
  }
  function togglePin(id: string) {
    update({ dock: pins.includes(id) ? pins.filter((x) => x !== id) : [...pins, id] });
  }
  return {
    draft,
    panel,
    show,
    begin,
    cancel,
    save,
    saving,
    update,
    add,
    togglePin,
    replace,
    items,
    pins,
    background,
    portal,
    base,
  };
}
type RoomEditor = ReturnType<typeof useRoomEditor>;

// Hit-test in the shared flow container, not screen coordinates: scrolling, safe
// areas and Dynamic Type change the rectangles, not the drop operation.
function dropTarget(
  boxes: Map<string, LayoutRectangle>,
  ids: readonly string[],
  id: string,
  dx: number,
  dy: number,
) {
  const from = boxes.get(id);
  if (!from) return -1;
  const x = from.x + from.width / 2 + dx;
  const y = from.y + from.height / 2 + dy;
  let distance = Infinity,
    target = -1;
  ids.forEach((key, index) => {
    const box = boxes.get(key);
    if (!box) return;
    const d = Math.hypot(
      Math.max(0, Math.abs(box.x + box.width / 2 - x) - box.width / 2),
      Math.max(0, Math.abs(box.y + box.height / 2 - y) - box.height / 2),
    );
    if (d < distance) {
      distance = d;
      target = index;
    }
  });
  return target;
}

function EditingTile({
  children,
  width,
  id,
  index,
  label,
  boxes,
  drop,
  open,
  remove,
  dock,
  icon,
}: PropsWithChildren<{
  width: number;
  id: string;
  index: number;
  label: string;
  boxes: Map<string, LayoutRectangle>;
  drop: (dx: number, dy: number) => void;
  open: () => void;
  remove: () => void;
  dock?: boolean;
  icon?: boolean;
}>) {
  const theme = useUniwindTheme();
  const t = useAppsCopy();
  const reduced = useReducedMotion();
  const rotation = useSharedValue(0);
  const offset = useSharedValue({ x: 0, y: 0, lifted: false });
  useEffect(() => {
    if (reduced) return;
    const angle = (index % 2 ? -1 : 1) * (width < 150 ? 1.1 : 0.55);
    rotation.set(-angle);
    rotation.set(withRepeat(withTiming(angle, { duration: 170 + (index % 3) * 12 }), -1, true));
    return () => cancelAnimation(rotation);
  }, [index, rotation, reduced, width]);
  const pan = Gesture.Pan()
    .activateAfterLongPress(130)
    .onStart(() => {
      offset.set({ x: 0, y: 0, lifted: true });
    })
    .onUpdate((e) => {
      offset.set({ x: e.translationX, y: e.translationY, lifted: true });
    })
    .onEnd((e, success) => {
      if (success) scheduleOnRN(drop, e.translationX, e.translationY);
    })
    .onFinalize(() => {
      offset.set({ x: 0, y: 0, lifted: false });
    });
  const style = useAnimatedStyle(() => {
    const { x, y, lifted } = offset.get();
    return {
      zIndex: lifted ? 10 : 1,
      transform: [
        { translateX: x },
        { translateY: y },
        { scale: lifted && !reduced ? 1.05 : 1 },
        { rotate: `${lifted ? 0 : rotation.get()}deg` },
      ],
    };
  });
  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        style={[{ width }, style]}
        onLayout={(e) => boxes.set(id, e.nativeEvent.layout)}
        layout={reduced ? undefined : LinearTransition.duration(185)}
      >
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {children}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}, ${t("edit")}`}
          onPress={open}
          style={StyleSheet.absoluteFill}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}, ${t(dock ? "unpin" : "removeTile")}`}
          onPress={remove}
          className="absolute size-11 active:opacity-60"
          style={{ top: icon ? 0 : -10, left: icon ? (width - 56) / 2 : -10 }}
        >
          <View
            className="size-6 items-center justify-center rounded-full bg-sheet-solid"
            style={{
              left: icon ? -5 : 0,
              shadowColor: theme["--color-primary-shadow"],
              shadowRadius: 4,
              shadowOpacity: 0.24,
              shadowOffset: { width: 0, height: 1 },
              elevation: 3,
            }}
          >
            <View className="h-0.5 w-3 rounded-full bg-foreground" />
          </View>
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
}

function DockColumn({ width, children }: PropsWithChildren<{ width: number }>) {
  if (!width) return <>{children}</>;
  return (
    <View style={{ position: "absolute", right: 0, bottom: 0, top: 0, width }}>{children}</View>
  );
}

function EditButton({
  label,
  onPress,
  symbol,
  active,
  disabled,
}: {
  label: string;
  onPress: () => void;
  symbol?: "plus" | "xmark" | "arrow.up" | "arrow.down" | "pencil" | "checkmark";
  active?: boolean;
  disabled?: boolean;
}) {
  const theme = useUniwindTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled: Boolean(disabled) }}
      onPress={onPress}
      className={`min-h-11 min-w-11 items-center justify-center rounded-full active:opacity-60 ${symbol ? "" : "px-4 py-1.5"} ${active ? "bg-primary" : "bg-grouped-card"}`}
      style={disabled ? { opacity: 0.4 } : undefined}
    >
      {symbol ? (
        <SymbolView
          name={symbol}
          size={symbol === "plus" ? 23 : 17}
          weight="semibold"
          tintColor={theme[active ? "--color-primary-foreground" : "--color-foreground"]}
        />
      ) : (
        <Text
          className={`text-center text-sm font-semibold ${active ? "text-primary-foreground" : "text-foreground"}`}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

function EditField({
  label,
  value,
  onChange,
  maxLength,
  placeholder,
}: {
  label: string;
  value?: string | null;
  onChange: (value: string) => void;
  maxLength: number;
  placeholder?: string;
}) {
  const theme = useUniwindTheme();
  return (
    <View
      className="bg-grouped-card px-3"
      style={{
        borderRadius:
          Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios,
      }}
    >
      <TextInput
        accessibilityLabel={label}
        value={value ?? ""}
        onChangeText={onChange}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={maxLength}
        placeholder={placeholder ?? label}
        placeholderTextColor={theme["--color-placeholder"]}
        className="min-h-11 py-2 text-base text-foreground"
        returnKeyType="done"
      />
    </View>
  );
}

function EditSwitch({
  label,
  checked,
  toggle,
}: {
  label: string;
  checked: boolean;
  toggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      onPress={toggle}
      className="min-h-11 flex-row items-center justify-between gap-2 active:opacity-60"
    >
      <Text className="min-w-0 flex-1 text-base">{label}</Text>
      <View
        className={`w-13 rounded-full p-0.5 ${checked ? "items-end bg-primary" : "items-start bg-foreground-muted"}`}
      >
        <View
          className={`size-6 rounded-full ${checked ? "bg-primary-foreground" : "bg-sheet-solid"}`}
        />
      </View>
    </Pressable>
  );
}

function validBackground(value: string | null | undefined, palette: RoomPalette) {
  if (!value?.trim()) return true;
  const parsed = nativeWallpaper(value, palette);
  return !!parsed && (parsed.kind !== "css" || !!(parsed.nativeColor || parsed.nativeGradient));
}

function BackgroundPicker({
  palette,
  shell,
  value,
  set,
  label,
}: {
  palette: RoomPalette;
  shell: RoomShell;
  value?: string | null;
  set: (v: string | null) => void;
  label: string;
}) {
  const t = useAppsCopy();
  const { paper, sky, sea, accent, deep } = palette;
  const options = [
    [t("original"), null],
    [t("tide"), `linear-gradient(140deg, ${paper}, ${sea}, ${deep})`],
    [t("sky"), `radial-gradient(circle, ${paper}, ${sky}, ${deep})`],
    [t("glow"), `linear-gradient(25deg, ${deep}, ${accent}, ${paper})`],
  ] as const;
  return (
    <View className="gap-3">
      <View className="flex-row gap-2">
        {options.map(([name, wallpaper]) => (
          <Pressable
            key={name}
            accessibilityRole="button"
            accessibilityLabel={`${label}, ${name}`}
            accessibilityState={{ selected: (value || null) === wallpaper }}
            className="min-h-11 flex-1 active:opacity-60"
            onPress={() => set(wallpaper)}
          >
            <View className="h-20 items-center justify-center overflow-hidden rounded-2xl">
              <RoomWallpaperLayer palette={palette} wallpaper={wallpaper} shell={shell} />
              {(value || null) === wallpaper && (
                <View className="size-7 items-center justify-center rounded-full bg-sheet-solid">
                  <SymbolView name="checkmark" size={15} tintColor={palette.ink} weight="bold" />
                </View>
              )}
            </View>
          </Pressable>
        ))}
      </View>
      <EditField
        label={label}
        placeholder={t("backgroundHint")}
        value={options.some(([, v]) => v === value) ? "" : value}
        maxLength={2048}
        onChange={(v) => set(v || null)}
      />
      {!validBackground(value, palette) && (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {t("invalidWallpaper")}
        </Text>
      )}
    </View>
  );
}

function RoomCustomization({
  editor,
  palette,
  shell,
  system,
}: {
  editor: RoomEditor;
  palette: RoomPalette;
  shell: RoomShell;
  system: RoomSystem;
}) {
  const t = useAppsCopy();
  const { draft, portal, background, update } = editor;
  const icon = parsePortalIcon(portal?.icon);
  const iconUrl =
    icon?.kind === "url"
      ? icon.url
      : icon?.kind === "asset"
        ? roomAssetPreview(
            shell,
            icon.path,
            portal?.icon === shell.layout?.portal?.icon ? shell.layout?.portal?.iconUrl : null,
          )
        : undefined;
  const iconOptions = [
    ["home", t("homeIcon")],
    ["star", t("starIcon")],
    ["plant", t("plantIcon")],
    ["music", t("musicIcon")],
    ["heart", t("heartIcon")],
  ] as const;
  const previews = [...new Set([...editor.pins, ...shell.apps.map((a) => a.id)])]
    .map((id) => shell.apps.find((a) => a.id === id))
    .filter((app): app is CompanionApp => !!app)
    .slice(0, 4);
  const startInRoom = (draft?.patch.defaultView ?? draft?.base.defaultView) === "room";
  // set_room replaces the whole portal. Retain desktop CSS, but never persist a signed preview URL.
  function changePortal(fields: CompanionRoomPortalPatch) {
    update({
      portal: {
        title: portal?.title ?? null,
        subtitle: portal?.subtitle ?? null,
        icon: portal?.icon ?? null,
        background: portal?.background ?? null,
        showPreview: portal?.showPreview ?? null,
        customCss: portal?.customCss ?? null,
        ...fields,
      },
    });
  }
  return (
    <View className="gap-4">
      <Text accessibilityRole="header" className="text-lg font-semibold">
        {t("wallpaper")}
      </Text>
      <BackgroundPicker
        palette={palette}
        shell={shell}
        label={t("wallpaper")}
        value={background}
        set={(wallpaper) => update({ wallpaper })}
      />
      <Text accessibilityRole="header" className="mt-2 text-lg font-semibold">
        {t("portal")}
      </Text>
      <View
        className="gap-4 overflow-hidden bg-grouped-card p-3"
        style={{
          borderRadius:
            Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios,
        }}
      >
        {!!portal?.background && (
          <RoomWallpaperLayer
            palette={palette}
            shell={shell}
            wallpaper={portal.background}
            wallpaperUrl={
              portal.background === shell.layout?.portal?.background
                ? shell.layout?.portal?.backgroundUrl
                : null
            }
          />
        )}
        {portal?.showPreview !== false && previews.length > 0 ? (
          <View className="flex-row gap-3 pt-1">
            {previews.map((app) => (
              <View
                className="size-11 items-center justify-center overflow-hidden rounded-xl bg-card"
                key={app.id}
              >
                <AppIcon
                  icon={app.icon}
                  iconUrl={resolveMobileAssetUrl(shell.baseUrl, app.iconUrl)}
                  boxSize={44}
                  size={26}
                  borderRadius={12}
                />
              </View>
            ))}
          </View>
        ) : portal?.background ? (
          <View className="h-10" />
        ) : null}
        <View
          className={`flex-row items-center gap-2 ${portal?.background ? "bg-card rounded-2xl p-3" : "p-1"}`}
        >
          <AppIcon
            icon={
              icon?.kind === "key" && appVector(icon.key).path !== appVector().path
                ? icon.key
                : "home"
            }
            iconUrl={iconUrl}
            size={22}
          />
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-base font-semibold" numberOfLines={2}>
              {portal?.title || t("portalDefault").replace("{name}", system.title)}
            </Text>
            {!!portal?.subtitle && (
              <Text className="text-sm text-foreground-muted" numberOfLines={2}>
                {portal.subtitle}
              </Text>
            )}
          </View>
          <SymbolView name="arrow.right" size={18} tintColor={palette.accent} />
        </View>
      </View>
      <View className="flex-row gap-2">
        {iconOptions.map(([key, name]) => {
          const selected = (portal?.icon || "home") === key;
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={`${t("portalIcon")}, ${name}`}
              accessibilityState={{ selected }}
              className="min-h-11 flex-1 items-center justify-center rounded-full bg-grouped-card active:opacity-60"
              style={selected ? { borderWidth: 2, borderColor: palette.accent } : undefined}
              onPress={() => changePortal({ icon: key === "home" ? null : key })}
            >
              <AppIcon icon={key} size={23} />
            </Pressable>
          );
        })}
      </View>
      <EditField
        label={t("portalIcon")}
        placeholder={t("iconHint")}
        maxLength={2048}
        value={portal?.icon}
        onChange={(value) => changePortal({ icon: value || null })}
      />
      {!!portal?.icon?.trim() && !icon && (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {t("invalidIcon")}
        </Text>
      )}
      <EditField
        label={t("portalTitle")}
        maxLength={80}
        value={portal?.title}
        onChange={(title) => changePortal({ title })}
      />
      <EditField
        label={t("subtitle")}
        maxLength={120}
        value={portal?.subtitle}
        onChange={(subtitle) => changePortal({ subtitle })}
      />
      <BackgroundPicker
        palette={palette}
        shell={shell}
        label={`${t("portal")} ${t("wallpaper")}`}
        value={portal?.background}
        set={(value) => changePortal({ background: value })}
      />
      <EditSwitch
        label={t("preview")}
        checked={portal?.showPreview !== false}
        toggle={() => changePortal({ showPreview: portal?.showPreview === false })}
      />
      <EditButton label={t("portalReset")} onPress={() => update({ portal: null })} />
      <EditSwitch
        label={t("startInRoom")}
        checked={startInRoom}
        toggle={() => update({ defaultView: startInRoom ? "chat" : "room" })}
      />
      <EditButton
        label={t("layoutReset")}
        onPress={() => {
          update({ items: null, dock: null });
          editor.show(undefined);
        }}
      />
      <EditButton
        label={t("reset")}
        onPress={() => {
          update({
            items: null,
            dock: null,
            wallpaper: null,
            portal: null,
            customCss: null,
            shellAppId: null,
            defaultView: "chat",
          });
          editor.show(undefined);
        }}
      />
    </View>
  );
}

function MoveButtons({
  index,
  count,
  onMove,
  label,
}: {
  index: number;
  count: number;
  onMove: (to: number) => void;
  label: string;
}) {
  const t = useAppsCopy();
  return (
    <View className="flex-row gap-2">
      <EditButton
        symbol="arrow.up"
        label={`${label}, ${t("earlier")}`}
        disabled={index === 0}
        onPress={() => onMove(index - 1)}
      />
      <EditButton
        symbol="arrow.down"
        label={`${label}, ${t("later")}`}
        disabled={index === count - 1}
        onPress={() => onMove(index + 1)}
      />
    </View>
  );
}

function RoomEditSheet({
  editor,
  palette,
  shell,
  system,
  content,
  width,
}: {
  editor: RoomEditor;
  palette: RoomPalette;
  shell: RoomShell;
  system: RoomSystem;
  content: ReturnType<typeof useRoomContent>;
  width: number;
}) {
  const t = useAppsCopy();
  const theme = useUniwindTheme();
  const insets = useSafeAreaInsets();
  const { panel, items, pins, update, replace, add, togglePin } = editor;
  const selected = typeof panel === "object" ? items.find((i) => i.id === panel.id) : undefined;
  const sheetY = useSharedValue(0);
  const reduced = useReducedMotion();
  const shift = useAnimatedStyle(() => ({ transform: [{ translateY: sheetY.get() }] }));
  if (!panel) return null;
  const name = (i: CompanionRoomItem) =>
    i.title ||
    (i.kind === "builtin" && isBuiltinRoomWidget(i.appId)
      ? t(i.appId)
      : (shell.apps.find((a) => a.id === i.appId)?.name ?? i.appId));
  const title = typeof panel === "string" ? t(panel) : selected ? name(selected) : "";
  const close = () => editor.show(undefined);
  const dismiss = Gesture.Pan()
    .activeOffsetY(5)
    .onUpdate((e) => {
      sheetY.set(Math.max(0, e.translationY));
    })
    .onEnd((e, success) => {
      if (success && (e.translationY > 72 || e.velocityY > 800)) scheduleOnRN(close);
    })
    .onFinalize(() => {
      sheetY.set(withTiming(0, { duration: 160 }));
    });
  const apps =
    panel === "dock"
      ? [...pins, ...shell.apps.map((a) => a.id).filter((id) => !pins.includes(id))]
          .map((id) => shell.apps.find((app) => app.id === id))
          .filter((a): a is CompanionApp => !!a)
      : shell.apps;
  const side = Math.floor((Math.min(width, 520) - 56) / 2);
  const edit = (change: Partial<CompanionRoomItem>) =>
    replace(items.map((item) => (item === selected ? { ...item, ...change } : item)));
  const index = selected ? items.indexOf(selected) : -1;
  const scaleOptions =
    selected?.kind === "builtin" && (selected.appId === "clock" || selected.appId === "calendar")
      ? (["small", "large"] as const)
      : (["small", "medium", "large"] as const);
  return (
    <View style={{ ...StyleSheet.absoluteFill, zIndex: 30 }} accessibilityViewIsModal>
      <Pressable
        style={{ ...StyleSheet.absoluteFill, backgroundColor: theme["--color-backdrop"] }}
        onPress={close}
        accessible={false}
      />
      <Animated.View
        entering={reduced ? undefined : FadeInDown.duration(190)}
        className="absolute bottom-0 w-full self-center bg-sheet-solid"
        style={[
          {
            maxWidth: 520,
            maxHeight: "86%",
            borderTopLeftRadius: 34,
            borderTopRightRadius: 34,
            borderCurve: "continuous",
          },
          shift,
        ]}
      >
        <GestureDetector gesture={dismiss}>
          <View className="pt-2">
            <View className="h-1 w-9 self-center rounded-full bg-foreground-muted opacity-40" />
            <View className="flex-row items-center gap-2 px-4 pt-1.5 pb-2">
              <Text
                accessibilityRole="header"
                className="min-w-0 flex-1 pl-1 text-xl font-semibold"
                numberOfLines={2}
              >
                {title}
              </Text>
              <EditButton label={t("close")} symbol="xmark" onPress={close} />
            </View>
          </View>
        </GestureDetector>
        <ScrollView
          key={typeof panel === "string" ? panel : panel.id}
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            padding: 20,
            gap: 16,
            paddingBottom: Math.max(24, insets.bottom + 12),
          }}
        >
          {panel === "gallery" && (
            <>
              <View className="flex-row flex-wrap" style={{ gap: 16 }}>
                {COMPANION_ROOM_BUILTIN_WIDGETS.map((id) => {
                  const item = DEFAULT_ROOM_BUILTIN_ITEMS.find((i) => i.appId === id)!;
                  return (
                    <Pressable
                      key={id}
                      accessibilityRole="button"
                      accessibilityLabel={`${t(id)}, ${t("add")}`}
                      onPress={() => add("builtin", id)}
                      className="gap-2 active:opacity-70"
                      style={{ width: item.w > 3 ? "100%" : side }}
                    >
                      <View pointerEvents="none">
                        <RoomBuiltin
                          item={item}
                          palette={palette}
                          system={{ ...system, active: false }}
                          content={content}
                          side={side}
                        />
                      </View>
                      <View className="flex-row items-center justify-center gap-1">
                        <SymbolView
                          name="plus"
                          size={15}
                          weight="bold"
                          tintColor={theme["--color-primary-text"]}
                        />
                        <Text className="text-sm font-semibold text-primary-text">{t(id)}</Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
              {apps.length > 0 && <Text className="text-lg font-semibold">{t("title")}</Text>}
            </>
          )}
          {(panel === "gallery" || panel === "dock") &&
            apps.map((app) => {
              const pinAt = pins.indexOf(app.id);
              return (
                <View
                  key={app.id}
                  className="flex-row flex-wrap items-center justify-between gap-2"
                >
                  <View className="min-w-0 shrink flex-row items-center gap-2">
                    <AppIcon
                      icon={app.icon}
                      iconUrl={resolveMobileAssetUrl(shell.baseUrl, app.iconUrl)}
                      size={26}
                      boxSize={44}
                      borderRadius={12}
                    />
                    <Text className="min-w-0 shrink text-base font-medium">{app.name}</Text>
                  </View>
                  {panel === "dock" ? (
                    <View className="flex-row items-center gap-2">
                      {pinAt >= 0 && (
                        <MoveButtons
                          label={app.name}
                          index={pinAt}
                          count={pins.length}
                          onMove={(to) => update({ dock: move(pins, pinAt, to) })}
                        />
                      )}
                      <EditButton
                        label={`${app.name}, ${t(pinAt >= 0 ? "unpin" : "pin")}`}
                        symbol={pinAt >= 0 ? "xmark" : "plus"}
                        active={pinAt < 0}
                        onPress={() => togglePin(app.id)}
                      />
                    </View>
                  ) : (
                    <View className="flex-row flex-wrap gap-2">
                      {(["icon", "widget"] as const).map((kind) => (
                        <Pressable
                          key={kind}
                          accessibilityLabel={`${app.name}, ${t(kind)} ${t("add")}`}
                          accessibilityRole="button"
                          className="min-h-11 justify-center rounded-full bg-grouped-card px-3 active:opacity-60"
                          onPress={() => add(kind === "icon" ? "app" : "widget", app.id)}
                        >
                          <Text className="text-sm font-semibold text-primary-text">{t(kind)}</Text>
                        </Pressable>
                      ))}
                    </View>
                  )}
                </View>
              );
            })}
          {panel === "dock" && !apps.length && (
            <Text className="text-sm text-foreground-muted">{t("emptyDock")}</Text>
          )}
          {panel === "customize" && (
            <RoomCustomization editor={editor} palette={palette} shell={shell} system={system} />
          )}
          {selected && (
            <>
              {selected.kind !== "app" && (
                <>
                  <Text className="text-sm font-medium text-foreground-muted">{t("size")}</Text>
                  <View className="flex-row flex-wrap gap-3">
                    {scaleOptions.map((size) => {
                      const current =
                        selected.h >= 3 ? "large" : span(selected) === 3 ? "small" : "medium";
                      return (
                        <Pressable
                          key={size}
                          accessibilityRole="button"
                          accessibilityLabel={t(size)}
                          accessibilityState={{ selected: current === size }}
                          onPress={() =>
                            edit({ w: size === "small" ? 3 : 6, h: size === "large" ? 4 : 2 })
                          }
                          style={{
                            borderRadius:
                              Platform.OS === "android"
                                ? MOBILE_SHAPE.group.android
                                : MOBILE_SHAPE.group.ios,
                          }}
                          className={`min-w-20 flex-1 items-center justify-end gap-2 p-3 active:opacity-60 ${current === size ? "bg-primary" : "bg-grouped-card"}`}
                        >
                          <View
                            style={{
                              width: size === "small" ? 24 : 46,
                              height: size === "large" ? 46 : 24,
                              borderRadius: 8,
                              backgroundColor:
                                theme[
                                  current === size
                                    ? "--color-primary-foreground"
                                    : "--color-primary"
                                ],
                            }}
                          />
                          <Text
                            className={`text-sm font-semibold ${current === size ? "text-primary-foreground" : "text-foreground"}`}
                          >
                            {t(size)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              )}
              {selected.kind !== "builtin" && (
                <EditField
                  label={t("label")}
                  value={selected.title}
                  maxLength={80}
                  onChange={(value) => edit({ title: value })}
                />
              )}
              <MoveButtons
                label={title}
                index={index}
                count={items.length}
                onMove={(to) => replace(move(items, index, to))}
              />
              {selected.kind !== "builtin" && (
                <EditButton
                  label={t(pins.includes(selected.appId) ? "unpin" : "pin")}
                  onPress={() => togglePin(selected.appId)}
                />
              )}
              <EditButton
                label={t("removeTile")}
                onPress={() => {
                  replace(items.filter((i) => i !== selected));
                  close();
                }}
              />
            </>
          )}
        </ScrollView>
      </Animated.View>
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
  const { fontScale, width: screenWidth, height } = useWindowDimensions();
  const palette = useRoomPalette();
  const { paper, accent, light, dark, sky, deep, sea, shadow } = palette;
  const [drawer, setDrawer] = useState(false);
  const [width, setWidth] = useState(screenWidth);
  const home = useRef<ScrollViewInstance>(null);
  const editor = useRoomEditor(shell, () => home.current?.scrollTo({ y: 0, animated: false }));
  const editing = !!editor.draft;
  const tileBoxes = useRef(new Map<string, LayoutRectangle>());
  const pinBoxes = useRef(new Map<string, LayoutRectangle>());
  const begin = () => {
    setDrawer(false);
    editor.begin();
  };
  const hold = Gesture.LongPress().enabled(!editing).minDuration(480).runOnJS(true).onStart(begin);
  const ordered = editor.items;
  const content = useRoomContent(
    shell,
    system.active && (!drawer || !apps.length),
    ordered,
    editor.panel === "gallery",
  );
  const find = (id: string) => apps.find((a) => a.id === id);
  const openFromWidget = useCallback(
    ({ appId }: CompanionAppOpenParams) => {
      if (!apps.some((a) => a.id === appId)) return false;
      onOpen(appId);
      return true;
    },
    [apps, onOpen],
  );
  const running = (a: CompanionApp) => a.status === "running" || a.status === "starting";
  const pinned = editor.pins;
  const recent = apps
    .filter((a) => !pinned.includes(a.id) && !running(a) && a.lastOpenedAt)
    .sort((a, b) => Date.parse(b.lastOpenedAt!) - Date.parse(a.lastOpenedAt!))
    .slice(0, 2);
  const dock = editing
    ? pinned
    : [
        ...pinned,
        ...apps.filter((a) => !pinned.includes(a.id) && running(a)).map((a) => a.id),
        ...recent.map((a) => a.id),
      ];
  // Leave enough room for at least one scrollable app on a 320 pt phone.
  // In a short, wide window, let the starter scroll beside the Dock rather than behind it.
  const beside = !editing && !apps.length && width >= 560 && height - top - insets.bottom < 330;
  const dockSide = dock.length ? 52 : width < 360 || beside ? 58 : 62;
  const dockColumn = beside ? Math.round(Math.max(284, width * 0.44)) : 0;
  const available = width - dockColumn;
  const gap = available < 360 ? 16 : 22;
  const side = Math.min(190, Math.floor((available - 3 * gap - 4) / 2));
  const gridWidth = side * 2 + gap;
  const dockTile = {
    width: dockSide,
    height: dockSide,
    borderRadius: Math.round(dockSide * 0.28),
    borderCurve: "continuous" as const,
  };
  const cell = Math.floor(
    (width - 24) / Math.max(2, Math.floor((width - 24) / (72 * Math.max(1, fontScale)))),
  );
  function dockControl(
    id: string,
    label: string,
    onPress: () => void,
    base: string,
    tint: string,
    glyph: React.ReactNode,
  ) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={id === "drawer" ? { expanded: drawer } : undefined}
        onPress={onPress}
        className="items-center justify-center active:opacity-60"
        style={{
          ...dockTile,
          backgroundColor: base,
          marginHorizontal: dock.length ? 0 : 7,
          marginVertical: dock.length ? 0 : 3,
          shadowColor: shadow,
          shadowOpacity: 0.22,
          shadowRadius: 4,
          shadowOffset: { width: 0, height: 2 },
          elevation: 2,
        }}
      >
        <View
          style={{
            ...StyleSheet.absoluteFill,
            ...dockTile,
            overflow: "hidden",
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: themeColorWithAlpha(light, 0.42),
          }}
          pointerEvents="none"
        >
          <Svg width="100%" height="100%" accessible={false}>
            <Defs>
              <LinearGradient id={`tile-${id}`} x1="24%" y1="0%" x2="56%" y2="100%">
                <Stop offset="0" stopColor={light} stopOpacity={0.27} />
                <Stop offset=".38" stopColor={tint} stopOpacity={0.28} />
                <Stop offset="1" stopColor={tint} stopOpacity={0.08} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#tile-${id})`} />
          </Svg>
        </View>
        <View pointerEvents="none">{glyph}</View>
      </Pressable>
    );
  }
  function icon(app: CompanionApp, small = false, iconWidth = cell, title = app.name) {
    const tone = ["bg-primary", "bg-foreground", "bg-grouped-card"][appVector(app.icon).tone % 3];
    const side = small ? dockSide : 56;
    const radius = small ? dockTile.borderRadius : 16;
    const iconUri = resolveMobileAssetUrl(shell.baseUrl, app.iconUrl);
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title || app.name}
        className="items-center justify-center gap-1 active:opacity-60"
        style={{ width: small ? dockSide : iconWidth, minHeight: small ? dockSide : 96 }}
        onLongPress={begin}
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
            {title || app.name}
          </Text>
        )}
      </Pressable>
    );
  }
  function homeTile(item: CompanionRoomItem, index: number) {
    const app = item.kind !== "builtin" ? find(item.appId) : undefined;
    const tileWidth = Math.floor(((gridWidth + gap) * span(item)) / 6) - gap;
    const isBuiltin = item.kind === "builtin" && isBuiltinRoomWidget(item.appId);
    const label =
      item.title ||
      (item.kind === "builtin" && isBuiltinRoomWidget(item.appId)
        ? t(item.appId)
        : (app?.name ?? item.appId));
    if (!editing && !isBuiltin && !app) return null;
    if (
      !editing &&
      !layout?.itemsCustomized &&
      isBuiltin &&
      item.appId === "records" &&
      !content.records.length
    )
      return null;
    const tile = isBuiltin ? (
      <RoomBuiltin item={item} palette={palette} system={system} content={content} side={side} />
    ) : !app ? (
      <Text className="min-h-11 text-foreground">{label}</Text>
    ) : item.kind === "app" ? (
      icon(app, false, tileWidth, label)
    ) : (
      <RoomWidgetTile
        environmentId={shell.environmentId}
        companionId={shell.companionId}
        baseUrl={shell.baseUrl}
        app={app}
        item={item}
        onOpen={onOpen}
        onOpenApp={openFromWidget}
        onRoomChanged={shell.refresh}
        onTweak={onTweak}
      />
    );
    if (!editing)
      return (
        <View key={item.id} style={{ width: tileWidth }}>
          {tile}
        </View>
      );
    return (
      <EditingTile
        key={item.id}
        id={item.id}
        icon={item.kind === "app"}
        width={tileWidth}
        index={index}
        label={label}
        boxes={tileBoxes.current}
        open={() => editor.show({ id: item.id })}
        remove={() => editor.replace(ordered.filter((i) => i.id !== item.id))}
        drop={(dx, dy) => {
          const to = dropTarget(
            tileBoxes.current,
            ordered.map((i) => i.id),
            item.id,
            dx,
            dy,
          );
          if (to !== index && to >= 0) {
            editor.replace(move(ordered, index, to));
            void selectionAsync();
          }
        }}
      >
        {tile}
      </EditingTile>
    );
  }
  const canSave =
    validBackground(editor.draft?.patch.wallpaper, palette) &&
    (!editor.portal?.icon?.trim() || !!parsePortalIcon(editor.portal.icon)) &&
    (editor.portal?.background === editor.base?.portal?.background ||
      validBackground(editor.draft?.patch.portal?.background, palette));
  const traySpace =
    Math.max(12, insets.bottom) + (editing ? (pinned.length ? 88 : 76) : dockSide + 32);
  const canvas = (
    <GestureDetector gesture={hold}>
      <View
        collapsable={false}
        className="flex-1 bg-screen"
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      >
        <RoomWallpaperLayer
          palette={palette}
          wallpaper={editor.background}
          wallpaperUrl={editor.background === layout?.wallpaper ? layout?.wallpaperUrl : null}
          shell={shell}
        />
        {editing && (
          <View
            style={{ paddingTop: insets.top + 4, paddingHorizontal: 14 }}
            className="flex-row items-center justify-between gap-2"
          >
            <EditButton label={t("back")} symbol="xmark" onPress={editor.cancel} />
            <EditButton label={t("gallery")} symbol="plus" onPress={() => editor.show("gallery")} />
            <EditButton label={t("customize")} onPress={() => editor.show("customize")} />
            {editor.saving ? (
              <View className="size-11 justify-center">
                <ActivityIndicator />
              </View>
            ) : (
              <EditButton active label={t("done")} disabled={!canSave} onPress={editor.save} />
            )}
          </View>
        )}
        <ScrollView
          ref={home}
          key={drawer ? "drawer" : "home"}
          style={{
            marginRight: dockColumn,
            marginBottom: beside ? 0 : traySpace,
            overflow: "hidden",
            zIndex: 0,
          }}
          contentContainerStyle={{
            paddingTop: editing ? 26 : top + 12,
            paddingBottom: 12,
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
              <View className="flex-row items-center justify-between gap-2">
                <Text
                  accessibilityRole="header"
                  className="min-w-0 shrink text-lg font-semibold text-foreground"
                >
                  {t("title")}
                </Text>
                {layout && shell.loaded && (
                  <EditButton label={t("edit")} symbol="pencil" active onPress={begin} />
                )}
              </View>
              {!apps.length && !shell.failed && (
                <Text className="text-sm text-foreground-muted">
                  {t(shell.loaded ? "emptyDrawer" : "loading")}
                </Text>
              )}
            </View>
          )}
          {(!drawer || !apps.length) && (
            <View
              className="self-center flex-row flex-wrap items-start pb-4"
              style={{ width: gridWidth, gap }}
            >
              {ordered.map(homeTile)}
            </View>
          )}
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
          {drawer && (
            <View className="flex-row flex-wrap">
              {apps.map((a) => (
                <View key={a.id}>{icon(a)}</View>
              ))}
            </View>
          )}
        </ScrollView>
        {editing ? (
          <Dock>
            {pinned.length > 0 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ flexGrow: 0, flexShrink: 1 }}
                className="-my-2"
                contentContainerStyle={{ gap: 14, paddingHorizontal: 9, paddingVertical: 10 }}
              >
                {pinned.map((id, index) => {
                  const app = find(id);
                  if (!app) return null;
                  return (
                    <EditingTile
                      key={id}
                      dock
                      width={dockSide}
                      id={id}
                      index={index}
                      label={app.name}
                      boxes={pinBoxes.current}
                      open={() => editor.show("dock")}
                      remove={() => editor.togglePin(id)}
                      drop={(dx, dy) => {
                        const to = dropTarget(pinBoxes.current, pinned, id, dx, dy);
                        if (to >= 0 && to !== index)
                          editor.update({ dock: move(pinned, index, to) });
                      }}
                    >
                      {icon(app, true)}
                    </EditingTile>
                  );
                })}
              </ScrollView>
            )}
            <EditButton
              label={t("editDock")}
              symbol={pinned.length ? "pencil" : undefined}
              onPress={() => editor.show("dock")}
            />
          </Dock>
        ) : (
          <DockColumn width={dockColumn}>
            <Dock>
              {dockControl(
                "chat",
                t("tabChat"),
                onChat,
                accent,
                sea,
                <SymbolView
                  name={{ ios: "message.fill", android: "chat_bubble" }}
                  size={Math.round(dockSide * 0.64)}
                  tintColor={theme["--color-primary-foreground"]}
                />,
              )}
              {dockControl(
                "create",
                t("create"),
                () => onTweak(t("prompt")),
                paper,
                theme["--color-update"],
                <SymbolView
                  name="plus"
                  size={Math.round(dockSide * 0.6)}
                  weight="bold"
                  tintColor={theme["--color-primary-text"]}
                />,
              )}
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
              {dockControl(
                "drawer",
                drawer ? t("close") : t("title"),
                () => setDrawer(!drawer),
                dark ? sky : deep,
                sky,
                drawer ? (
                  <SymbolView name="xmark" size={30} weight="bold" tintColor={light} />
                ) : (
                  <IconLayoutGridFilled size={Math.round(dockSide * 0.68)} color={light} />
                ),
              )}
            </Dock>
          </DockColumn>
        )}
        {editing && (
          <RoomEditSheet
            editor={editor}
            palette={palette}
            shell={shell}
            system={system}
            content={content}
            width={width}
          />
        )}
        {editor.saving && <View style={{ ...StyleSheet.absoluteFill, zIndex: 40 }} />}
      </View>
    </GestureDetector>
  );
  return editing ? (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={() => (editor.panel ? editor.show(undefined) : editor.cancel())}
    >
      <GestureHandlerRootView style={{ flex: 1 }}>{canvas}</GestureHandlerRootView>
    </Modal>
  ) : (
    canvas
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
