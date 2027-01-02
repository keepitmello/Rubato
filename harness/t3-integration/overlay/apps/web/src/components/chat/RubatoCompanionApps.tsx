import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  appVector,
  type CompanionApp,
  type CompanionAppOpenParams,
  type CompanionAppRequest,
  type CompanionAppResponse,
  type CompanionAppTheme,
  type CompanionAppsListResult,
  type CompanionRoomState,
  type CompanionRoomPatch,
} from "@t3tools/shared/rubatoCompanionApps";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { ChevronRightIcon, Loader2Icon } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";
import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { retainEqual } from "../../state/rubatoRoomCache";
import { postRubato } from "../../state/rubatoHttp";
import { readPreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { focusRoomComposer } from "./RubatoCompanionFace";

export interface Room {
  environmentId: EnvironmentId;
  companionId: string;
}
export type AppOpenMode = NonNullable<CompanionAppOpenParams["mode"]>;

export interface Tools {
  environmentId?: EnvironmentId;
  apps: CompanionApp[] | undefined;
  failed?: boolean;
  refresh?: () => void;
  open: (app: CompanionApp, mode?: AppOpenMode) => void;
  openById?: (appId: string, mode?: AppOpenMode) => boolean;
  active: boolean;
}
export const RoomApps = createContext<Tools | null>(null);

const KO = {
  clock: "시계",
  calendar: "달력",
  records: "기록",
  noRecords: "아직 기록이 없습니다.",
  recordsFailed: "기록을 불러올 수 없습니다.",
  add: "추가하기",
  gallery: "위젯과 앱",
  icon: "아이콘",
  live: "위젯",
  hideIcon: "아이콘 빼기",
  editDock: "독",
  wallpaper: "배경화면",
  editPortal: "포털",
  portalTitle: "제목",
  subtitle: "부제목",
  showPreview: "앱 미리보기",
  background: "배경",
  imageHint: "이미지 경로, HTTPS 주소, 색상 또는 그라디언트",
  invalidBackground: "이미지 경로, 주소 또는 색상을 확인하세요.",
  original: "기본",
  mist: "안개",
  tide: "물결",
  eclipse: "일식",
  plain: "단색",
  apply: "적용하기",
  move: "이동하기",
  clear: "기본값으로 되돌리기",
  customCss: "사용자 지정 CSS",
  roomFailed: "방을 변경할 수 없습니다. 다시 시도하세요.",
  resetConfirm: "위젯과 앱 배치, 독, 배경화면, 포털을 기본값으로 되돌릴까요?",
  openFirst: "대화 대신 방 먼저 열기",
  iconHint: "이미지 경로 또는 주소",
  home: "집",
  book: "책",
  music: "음악",
  coffee: "커피",
  map: "지도",
  star: "별",
  invalidIcon: "아이콘 이름이나 이미지 경로를 확인하세요.",
  title: "미니앱",
  split: "화면 나누기",
  place: "방에 놓기",
  resize: "크기 조절하기",
  next: "뒤로 이동",
  back: "앞으로 이동",
  minimize: "최소화",
  shell: "기본 OS 셸로 쓰기",
  undock: "독에서 빼기",
  dock: "독에 고정",
  hideWidget: "위젯 빼기",
  widget: "위젯으로 놓기",
  done: "완료",
  edit: "배치 편집하기",
  reset: "기본 방으로 되돌리기",
  undo: "이전 방으로 되돌리기",
  room: "방",
  portal: "{name}의 방 열기",
  tabChat: "대화",
  tasks: "작업",
  create: "미니앱 만들기",
  createPrompt: "방에 쓸 미니앱을 만들어 주세요. 필요한 기능은 ",
  drawer: "앱 보관함",
  returnChat: "대화로 돌아가기",
  emptyDrawer: "아직 설치한 미니앱이 없습니다.",
  approval: "승인 대기 중",
  noWork: "진행 중인 작업이 없습니다.",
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
  askToFix: "고쳐 달라고 하기",
  more: "더 보기",

  restart: "다시 시작",
  stop: "중지",
  remove: "제거하기",
  removeConfirm: "이 미니앱을 제거할까요?",
  cancel: "취소하기",
  retry: "다시 시도",
  expand: "전체 화면으로 보기",
  exitFull: "전체 화면 종료",
  ready: "준비됨",
  starting: "시작 중…",
  running: "실행 중",
  stopped: "대기 중",
  error: "확인 필요",
  tweakPrompt: "‘{name}’ 미니앱에서 바꾸고 싶은 게 있어요. ",
  tweakErrorPrompt: "‘{name}’ 미니앱에 문제가 있어요. 확인하고 고쳐 주세요.",
} as const;

const EN: Record<keyof typeof KO, string> = {
  clock: "Clock",
  calendar: "Calendar",
  records: "Records",
  noRecords: "No records yet.",
  recordsFailed: "Could not load records.",
  add: "Add",
  gallery: "Widgets & apps",
  icon: "Icon",
  live: "Widget",
  hideIcon: "Remove icon",
  editDock: "Dock",
  wallpaper: "Wallpaper",
  editPortal: "Portal",
  portalTitle: "Title",
  subtitle: "Subtitle",
  showPreview: "Preview apps",
  background: "Background",
  imageHint: "Image path, HTTPS URL, color, or gradient",
  invalidBackground: "Check the image path, URL, or color.",
  original: "Default",
  mist: "Mist",
  tide: "Tide",
  eclipse: "Eclipse",
  plain: "Solid",
  apply: "Apply",
  move: "Move",
  clear: "Restore defaults",
  customCss: "Custom CSS",
  roomFailed: "Could not update the room. Try again.",
  resetConfirm: "Restore the default layout, Dock, wallpaper and portal?",
  openFirst: "Open Room before chat",
  iconHint: "Image path or URL",
  home: "Home",
  book: "Book",
  music: "Music",
  coffee: "Coffee",
  map: "Map",
  star: "Star",
  invalidIcon: "Check the icon name or image path.",
  title: "Mini apps",
  split: "Split screen",
  place: "Add to room",
  resize: "Resize",
  next: "Move later",
  back: "Move earlier",
  minimize: "Minimize",
  shell: "Use as room shell",
  undock: "Remove from Dock",
  dock: "Pin to Dock",
  hideWidget: "Remove widget",
  widget: "Add widget",
  done: "Done",
  edit: "Arrange",
  reset: "Restore default room",
  undo: "Restore previous room",
  room: "Room",
  portal: "Open {name}’s room",
  tabChat: "Chat",
  tasks: "Tasks",
  create: "Create mini app",
  createPrompt: "Please make a mini app for this room. Here’s what I need: ",
  drawer: "App Library",
  returnChat: "Back to chat",
  emptyDrawer: "No mini apps installed yet.",
  approval: "Awaiting approval",
  noWork: "No tasks in progress.",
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
  askToFix: "Ask to fix",
  more: "More actions",

  restart: "Restart",
  stop: "Stop",
  remove: "Remove",
  removeConfirm: "Remove this mini app?",
  cancel: "Cancel",
  retry: "Try again",
  expand: "Expand to full screen",
  exitFull: "Exit full screen",
  ready: "Ready",
  starting: "Starting…",
  running: "Running",
  stopped: "Sleeping",
  error: "Needs attention",
  tweakPrompt: "I'd like to change something in ‘{name}’: ",
  tweakErrorPrompt: "‘{name}’ ran into a problem. Please check and fix it.",
};

type CopyKey = keyof typeof KO;
type Copy = (key: CopyKey) => string;

export function useMiniAppsCopy(): Copy {
  const locale = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  return useCallback((key: CopyKey) => (locale === "ko" ? KO[key] : EN[key]), [locale]);
}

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

export function appendComposerDraft(environmentId: EnvironmentId, threadId: string, text: string) {
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(ref)?.prompt ?? "";
  store.setPrompt(ref, draft ? `${draft}\n\n${text}` : text);
  focusRoomComposer();
}

function request<T>(
  room: Room,
  action: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) {
  return postRubato<T>(
    room.environmentId,
    "/rubato/companion",
    "apps",
    { companionId: room.companionId, action, ...args },
    "mini apps",
    signal,
  );
}

export function resolveRoomAssetUrl(
  environmentId: EnvironmentId | null | undefined,
  urlOrPath: string | null | undefined,
): string | undefined {
  if (!urlOrPath) return undefined;
  if (/^https?:\/\//i.test(urlOrPath)) return urlOrPath;
  const base = environmentId ? readPreparedConnection(environmentId)?.httpBaseUrl : undefined;
  if (base) {
    try {
      return new URL(urlOrPath, base).href;
    } catch {
      return urlOrPath;
    }
  }
  return urlOrPath;
}

export function AppTile({
  app,
  lit,
  environmentId,
}: {
  app: Pick<CompanionApp, "icon" | "iconUrl">;
  lit?: boolean;
  environmentId?: EnvironmentId;
}) {
  const tools = useContext(RoomApps);
  const { path, tone } = appVector(app.icon);
  const src = resolveRoomAssetUrl(environmentId ?? tools?.environmentId, app.iconUrl);
  const [failedSrc, setFailedSrc] = useState<string>();
  const showImg = Boolean(src && failedSrc !== src);
  return (
    <span
      aria-hidden
      className="room-tile"
      data-tone={tone}
      data-custom-icon={showImg ? "" : undefined}
      data-running={lit || undefined}
    >
      {showImg ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className="room-tile-img"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <svg
          viewBox="0 0 24 24"
          width="58%"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={path} />
        </svg>
      )}
    </span>
  );
}

export function AppLaunchCard({ id }: { id: string }) {
  const tools = useContext(RoomApps);
  const t = useMiniAppsCopy();
  const app = tools?.apps?.find((item) => item.id === id);
  if (!app) {
    if (!tools?.apps && tools?.failed) {
      return (
        <div
          className="mx-2 mt-2 flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
        >
          <span>{t("offline")}</span>
          {tools.refresh ? (
            <Button size="sm" variant="ghost" onClick={tools.refresh}>
              {t("retry")}
            </Button>
          ) : null}
        </div>
      );
    }
    return (
      <p className="mx-2 mt-2 text-sm text-muted-foreground">
        {t(tools?.apps ? "missing" : "loading")}
      </p>
    );
  }
  const detail = app.description;
  return (
    <button
      type="button"
      data-rubato-present-card=""
      data-rubato-app-card=""
      onClick={() => tools?.open(app)}
    >
      <span className="flex items-center gap-3">
        <AppTile app={app} />
        <span className="min-w-0 flex-1" translate="no">
          <strong className="block truncate font-semibold">{app.name}</strong>
          {detail && <span className="mt-0.5 block truncate text-muted-foreground">{detail}</span>}
        </span>
        <span className="flex items-center text-xs font-medium text-primary">
          {t("open")}
          <ChevronRightIcon aria-hidden size={14} />
        </span>
      </span>
    </button>
  );
}

export function starterRoom(apps: CompanionApp[]): CompanionRoomState {
  return {
    dock: [...apps]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned))
      .slice(0, 4)
      .map((app) => app.id),
    items: apps.map(({ id }, i) => ({
      id,
      appId: id,
      kind: "app",
      x: i % 8,
      y: Math.floor(i / 8),
      w: 1,
      h: 1,
    })),
    shellAppId: null,
    defaultView: "chat",
    canUndo: false,
  };
}

export function useCompanionAppsShell(room: Room | null, visible: boolean) {
  const environmentId = room?.environmentId,
    companionId = room?.companionId;
  const [apps, setApps] = useState<CompanionApp[]>();
  const [layout, setLayout] = useState<CompanionRoomState>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  const active = useRubatoRoomVisible(visible);
  const generation = useRef(0);
  const roomKey = JSON.stringify([environmentId, companionId]);
  const previousRoom = useRef(roomKey);
  useEffect(() => {
    // Revealing a background thread reconnects effects, not a new companion.
    if (previousRoom.current === roomKey) return;
    previousRoom.current = roomKey;
    generation.current++;
    setApps(undefined);
    setLayout(undefined);
    setFailed(false);
    setBusy(false);
    setError(false);
  }, [roomKey]);
  useEffect(() => {
    if (!active || !environmentId || !companionId || busy) return;
    return startRoomPoll(3000, async (signal) => {
      try {
        const result = await request<Partial<CompanionAppsListResult>>(
          { environmentId, companionId },
          "list",
          {},
          signal,
        );
        if (signal.aborted) return;
        setApps((prev) => retainEqual(prev, result.apps ?? []));
        setLayout((prev) => retainEqual(prev, result.room ?? starterRoom(result.apps ?? [])));
        setFailed(false);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    });
  }, [active, environmentId, companionId, busy, revision]);
  async function change(
    action: "set_room" | "undo_shell" | "remove" | "stop" | "restart",
    args: Record<string, unknown>,
  ) {
    if (!room || busy) return false;
    const token = generation.current;
    setBusy(true);
    setError(false);
    try {
      const result = await request<{ room?: CompanionRoomState }>(room, action, args);
      if (token !== generation.current) return false;
      if (result?.room) setLayout(result.room);
      setBusy(false);
      refresh();
      return true;
    } catch {
      if (token === generation.current) {
        setError(true);
        setBusy(false);
      }
      return false;
    }
  }
  return {
    apps,
    layout,
    failed,
    busy,
    error,
    refresh,
    change,
    save: (patch: CompanionRoomPatch) => change("set_room", { ...patch }),
  };
}

function theme(): CompanionAppTheme {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const roles = [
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
    "info",
    "success",
    "warning",
  ];
  return {
    mode: root.classList.contains("dark") ? "dark" : "light",
    palette: root.dataset.themeId ?? "standard",
    locale: uiLanguage(),
    colors: Object.fromEntries(
      roles.map((role) => [role, styles.getPropertyValue(`--${role}`).trim()]),
    ),
  };
}

async function host(
  room: Room,
  app: CompanionApp,
  threadId: string | null,
  { method, params }: CompanionAppRequest,
  signal: AbortSignal,
  onOpenApp?: (params: CompanionAppOpenParams) => boolean,
  onRoomChanged?: () => void,
) {
  if (method === "theme") return theme();
  const safeParams = params && typeof params === "object" ? params : {};
  const local = isLocalApp(app);
  if (method === "apps.open") {
    const appId = typeof safeParams.appId === "string" ? safeParams.appId.trim() : "";
    if (!appId) throw new Error("Missing appId");
    const mode =
      safeParams.mode === "split" || safeParams.mode === "tab" || safeParams.mode === "fullscreen"
        ? safeParams.mode
        : undefined;
    if (!onOpenApp) throw new Error("App navigation unavailable");
    const opened = onOpenApp({ appId, ...(mode ? { mode } : {}) });
    if (!opened) throw new Error("Mini app not found");
    return true;
  }
  if (method === "share" || method === "clipboard" || method === "notify") {
    if (!local && !app.permissions.includes(method)) throw new Error("Not allowed");
    const title = typeof safeParams.title === "string" ? safeParams.title : app.name;
    if (method === "notify") {
      if (typeof safeParams.text !== "string" || !safeParams.text.trim())
        throw new Error("Missing text");
      if (typeof Notification === "undefined") throw new Error("Notifications unavailable");
      if ((await Notification.requestPermission()) !== "granted")
        throw new Error("Notification permission denied");
      new Notification(title, { body: safeParams.text });
    } else if (method === "share") {
      const url =
        typeof safeParams.url === "string" && safeParams.url.trim()
          ? safeParams.url.trim()
          : undefined;
      const text =
        typeof safeParams.text === "string" && safeParams.text.trim() ? safeParams.text : undefined;
      if (!text && !url) throw new Error("Missing text or url");
      if (typeof navigator.share === "function") {
        await navigator.share({ title, ...(text && { text }), ...(url && { url }) });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text && url ? `${text}\n${url}` : (text ?? url!));
      } else {
        throw new Error("Sharing unavailable");
      }
    } else {
      if (typeof safeParams.text !== "string") throw new Error("Missing text");
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(safeParams.text);
    }
    return true;
  }
  if (method === "message") {
    if (!local && !app.permissions.includes("message")) throw new Error("Not allowed");
    if (typeof safeParams.text !== "string" || !safeParams.text.trim())
      throw new Error("Missing text");
    if (safeParams.draft === true) {
      if (!threadId) throw new Error("No companion thread");
      appendComposerDraft(room.environmentId, threadId, safeParams.text);
      return true;
    }
  }
  const { result } = await request<{ result: unknown }>(
    room,
    "host",
    { appId: app.id, method, params: safeParams },
    signal,
  );
  if (/^(tabs|room|os)\./.test(method)) onRoomChanged?.();
  return result;
}

function AppFrame({
  room,
  app,
  threadId,
  src,
  onOpenApp,
  onRoomChanged,
}: {
  room: Room;
  app: CompanionApp;
  threadId: string | null;
  src: string;
  onOpenApp: ((params: CompanionAppOpenParams) => boolean) | undefined;
  onRoomChanged: (() => void) | undefined;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const appRef = useRef(app);

  const onOpenAppRef = useRef(onOpenApp);

  const onRoomChangedRef = useRef(onRoomChanged);
  useLayoutEffect(() => {
    appRef.current = app;
    onOpenAppRef.current = onOpenApp;
    onRoomChangedRef.current = onRoomChanged;
  }, [app, onOpenApp, onRoomChanged]);
  const { environmentId, companionId } = room;
  useLayoutEffect(() => {
    const child = frame.current?.contentWindow;
    if (!child) return;
    const controller = new AbortController();
    let allowedOrigin: string | null = null;
    try {
      const parsed = new URL(src, window.location.href);
      if (parsed.origin && parsed.origin !== "null") allowedOrigin = parsed.origin;
    } catch {
      /* fall back to opaque origin only */
    }
    // Match this exact child frame window and its expected origin (or "null" for opaque/data frames).
    const send = (message: CompanionAppResponse) => {
      if (frame.current?.contentWindow === child && !controller.signal.aborted)
        child.postMessage(message, "*");
    };
    const sync = () => send({ type: "rubato-theme", theme: theme() });
    const receive = (event: MessageEvent<CompanionAppRequest>) => {
      if (event.source !== child || event.data?.type !== "rubato-app") return;
      if (event.origin !== "null" && (!allowedOrigin || event.origin !== allowedOrigin)) return;
      const { id, method } = event.data;
      if (typeof id !== "string" || typeof method !== "string") return;
      void host(
        { environmentId, companionId },
        appRef.current,
        threadId,
        event.data,
        controller.signal,
        (openParams) => onOpenAppRef.current?.(openParams) ?? false,
        () => onRoomChangedRef.current?.(),
      ).then(
        (result) => send({ type: "rubato-result", id, result }),
        (cause) => send({ type: "rubato-result", id, error: errorMessage(cause) }),
      );
    };
    window.addEventListener("message", receive);
    const unsubscribe = subscribeUiLanguage(sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme-id", "class", "style"],
    });
    // Re-sync live theme & locale when Activity reveals a previously hidden iframe.
    sync();
    return () => {
      controller.abort();
      window.removeEventListener("message", receive);
      observer.disconnect();
      unsubscribe();
    };
  }, [environmentId, companionId, app.id, src, threadId]);
  return (
    <iframe
      ref={frame}
      src={src}
      title={app.name}
      referrerPolicy="no-referrer"
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
      allow="clipboard-read; clipboard-write; geolocation; camera; microphone; fullscreen; autoplay"
      className="min-h-0 w-full flex-1 border-0 bg-background"
    />
  );
}

export function AppRunner({
  room,
  app,
  threadId,
  onOpenApp,
  onRoomChanged,
  onTweak,
  widget = false,
}: {
  room: Room;
  app: CompanionApp;
  threadId: string | null;
  widget?: boolean;
  onOpenApp?: (params: CompanionAppOpenParams) => boolean;
  onRoomChanged?: () => void;
  onTweak?: (prompt: string) => void;
}) {
  const { environmentId, companionId } = room;
  const t = useMiniAppsCopy();
  const appRef = useRef(app);
  useLayoutEffect(() => {
    appRef.current = app;
  }, [app]);
  const [session, setSession] = useState<{ app: CompanionApp; url: string }>();
  const [phase, setPhase] = useState<"loading" | "starting" | "ready" | "error">("loading");
  const [errorDetail, setErrorDetail] = useState<string>();
  const [attempt, load] = useState(() => ({ restart: false, seq: 0 }));
  const loadedAttempt = useRef<object | null>(null);
  useEffect(() => {
    if (loadedAttempt.current === attempt) return;
    const controller = new AbortController();
    const { signal } = controller;
    setErrorDetail(undefined);
    const current = appRef.current;
    const embedded = widget && isLocalApp(current);
    const needsStart = !embedded && current.mode === "server" && current.status !== "running";
    setPhase(attempt.restart || needsStart ? "starting" : "loading");
    const launch = async () => {
      const base = readPreparedConnection(environmentId)?.httpBaseUrl;
      if (!base) throw new Error("Disconnected");
      const target = { environmentId, companionId };
      if (attempt.restart) {
        await request(target, "restart", { appId: app.id }, signal);
      } else if (needsStart) {
        await request(target, "start", { appId: app.id }, signal);
      }
      // The widget ticket does not record a launch or change the user's recent-app order.
      const ticket = embedded
        ? await request<{ result: { app: CompanionApp; url: string } }>(
            target,
            "host",
            { appId: app.id, method: "apps.url", params: { appId: app.id } },
            signal,
          )
        : null;
      let opened = ticket?.result?.url
        ? ticket.result
        : await request<{ app: CompanionApp; url: string }>(
            target,
            "open",
            { appId: app.id },
            signal,
          );
      if (
        !attempt.restart &&
        !needsStart &&
        opened.app.mode === "server" &&
        opened.app.status !== "running"
      ) {
        if (!signal.aborted) setPhase("starting");
        await request(target, "start", { appId: app.id }, signal);
        opened = await request<{ app: CompanionApp; url: string }>(
          target,
          "open",
          { appId: app.id },
          signal,
        );
      }
      if (!signal.aborted) {
        loadedAttempt.current = attempt;
        setSession({ app: opened.app, url: new URL(opened.url, base).href });
        setPhase("ready");
      }
    };
    void launch().catch((cause: unknown) => {
      if (!signal.aborted) {
        setErrorDetail(errorMessage(cause));
        setPhase("error");
      }
    });
    return () => controller.abort();
  }, [environmentId, companionId, app.id, attempt, widget]);

  const reload = (restart: boolean) => {
    loadedAttempt.current = null;
    setSession(undefined);
    setErrorDetail(undefined);
    setPhase(restart ? "starting" : "loading");
    load((prev) => ({ restart, seq: prev.seq + 1 }));
  };
  const tweak = (withError = false) => {
    if (!threadId) return;
    const text = t(withError ? "tweakErrorPrompt" : "tweakPrompt").replace("{name}", app.name);

    appendComposerDraft(environmentId, threadId, text);
    onTweak?.(text);
  };
  const failed = phase === "error";
  return (
    <>
      {session ? (
        <AppFrame
          room={room}
          app={session.app}
          threadId={threadId}
          src={session.url}
          onOpenApp={onOpenApp}
          onRoomChanged={onRoomChanged}
        />
      ) : (
        <div
          role="status"
          className="flex flex-1 flex-col items-center justify-center gap-3 bg-background px-6 text-center text-sm text-muted-foreground"
        >
          {failed ? (
            <>
              <p className="font-medium text-foreground">{t("openFailed")}</p>
              {errorDetail ? (
                <p
                  className="max-w-md truncate text-xs text-muted-foreground"
                  title={errorDetail}
                  translate="no"
                >
                  {errorDetail}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={() => reload(false)}>
                  {t("retry")}
                </Button>
                {app.mode === "server" ? (
                  <Button size="sm" variant="outline" onClick={() => reload(true)}>
                    {t("restart")}
                  </Button>
                ) : null}
                {threadId ? (
                  <Button size="sm" variant="outline" onClick={() => tweak(true)}>
                    {t("askToFix")}
                  </Button>
                ) : null}
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
              <span>{t(phase === "starting" ? "startingApp" : "loading")}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}
