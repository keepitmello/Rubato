import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { appGlyph, type CompanionApp, type CompanionAppRequest, type CompanionAppResponse, type CompanionAppTheme } from "@t3tools/shared/rubatoCompanionApps";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { ChevronRightIcon, EllipsisIcon, LayoutGridIcon, Loader2Icon, MaximizeIcon, MinimizeIcon, PinIcon, RefreshCwIcon, RotateCcwIcon, SquareIcon, SquarePenIcon, Trash2Icon, XIcon } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";
import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { retainEqual } from "../../state/rubatoRoomCache";
import { postRubato } from "../../state/rubatoHttp";
import { readPreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { focusRoomComposer } from "./RubatoCompanionFace";

interface Room { environmentId: EnvironmentId; companionId: string }
interface Tools {
  apps: CompanionApp[] | undefined;
  failed?: boolean;
  refresh?: () => void;
  open: (app: CompanionApp) => void;
  active: boolean;
}
export const RoomApps = createContext<Tools | null>(null);

const KO = {
  title: "미니앱",
  newApps: "새 미니앱",
  pinned: "고정됨",
  recent: "최근 사용",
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
  askToFix: "고쳐 달라고 하기",
  more: "더 보기",
  pin: "고정하기",
  unpin: "고정 해제",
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
  title: "Mini apps",
  newApps: "New mini apps",
  pinned: "Pinned",
  recent: "Recently used",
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
  askToFix: "Ask to fix",
  more: "More actions",
  pin: "Pin",
  unpin: "Unpin",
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

function useMiniAppsCopy() {
  const locale = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  return useCallback((key: CopyKey) => (locale === "ko" ? KO[key] : EN[key]), [locale]);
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

function appendComposerDraft(environmentId: EnvironmentId, threadId: string, text: string) {
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(ref)?.prompt ?? "";
  store.setPrompt(ref, draft ? `${draft}\n\n${text}` : text);
  focusRoomComposer();
}

function request<T>(room: Room, action: string, args: Record<string, unknown>, signal?: AbortSignal) {
  return postRubato<T>(room.environmentId, "/rubato/companion", "apps", { companionId: room.companionId, action, ...args }, "mini apps", signal);
}

function Icon({ app }: { app: CompanionApp }) {
  return <span aria-hidden className="shrink-0 text-xl" translate="no">{appGlyph(app.icon) ?? <LayoutGridIcon className="size-5 text-primary" />}</span>;
}

export function AppLaunchCard({ id }: { id: string }) {
  const tools = useContext(RoomApps);
  const t = useMiniAppsCopy();
  const app = tools?.apps?.find(item => item.id === id);
  if (!app) {
    if (!tools?.apps && tools?.failed) {
      return (
        <div className="mx-2 mt-2 flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <span>{t("offline")}</span>
          {tools.refresh ? (
            <Button size="sm" variant="ghost" onClick={tools.refresh}>{t("retry")}</Button>
          ) : null}
        </div>
      );
    }
    return <p className="mx-2 mt-2 text-sm text-muted-foreground">{t(tools?.apps ? "missing" : "loading")}</p>;
  }
  const detail = app.description;
  return (
    <button type="button" data-rubato-present-card="" data-rubato-app-card="" onClick={() => tools?.open(app)}>
      <span className="flex items-center gap-3">
        <Icon app={app} />
        <span className="min-w-0 flex-1" translate="no">
          <strong className="block truncate font-semibold">{app.name}</strong>
          {detail && <span className="mt-0.5 block truncate text-muted-foreground">{detail}</span>}
        </span>
        <span className="flex items-center text-xs font-medium text-primary">{t("open")}<ChevronRightIcon aria-hidden size={14} /></span>
      </span>
    </button>
  );
}

export function AppLauncher({ room, className, setApps, setAppsFailed, revision = 0, refresh, onRemoved }: {
  room: Room;
  className: string;
  setApps: React.Dispatch<React.SetStateAction<CompanionApp[] | undefined>>;
  setAppsFailed?: React.Dispatch<React.SetStateAction<boolean>>;
  revision?: number;
  refresh?: () => void;
  onRemoved?: (appId: string) => void;
}) {
  const { apps, open } = useContext(RoomApps)!;
  const t = useMiniAppsCopy();
  const [expanded, expand] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [localRevision, setLocalRevision] = useState(0);
  const visible = useRubatoRoomVisible(true);
  const { environmentId, companionId } = room;
  const key = `rubato:mini-apps:${environmentId}:${companionId}`;
  const legacyKey = `rubato:tools:${environmentId}:${companionId}`;
  const [seen, setSeen] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(key) ?? localStorage.getItem(legacyKey);
      return saved ? saved.split(",").filter(Boolean) : [];
    } catch { return []; }
  });
  const triggerRefresh = useCallback(() => {
    setLocalRevision(n => n + 1);
    refresh?.();
  }, [refresh]);
  useEffect(() => {
    if (!visible || busy) return;
    return startRoomPoll(3000, async (signal) => {
      try {
        const result = await request<{ apps: CompanionApp[] }>({ environmentId, companionId }, "list", {}, signal);
        if (signal.aborted) return;
        setApps(current => retainEqual(current, result.apps ?? []));
        setFailed(false);
        setAppsFailed?.(false);
      } catch {
        if (!signal.aborted) {
          setFailed(true);
          setAppsFailed?.(true);
        }
      }
    });
  }, [environmentId, companionId, visible, expanded, busy, revision, localRevision, setApps, setAppsFailed]);
  useEffect(() => {
    if (!expanded || !apps) return;
    const ids = apps.map(app => app.id);
    setSeen(ids);
    try { localStorage.setItem(key, ids.join(",")); } catch { /* Only remember this visit. */ }
  }, [expanded, apps, key]);
  const change = async (action: "pin" | "remove" | "restart" | "stop", app: CompanionApp) => {
    setBusy(true);
    setError(false);
    try {
      await request(room, action, { appId: app.id, ...(action === "pin" && { pinned: !app.pinned }) });
      setConfirm(undefined);
      if (action === "remove") onRemoved?.(app.id);
      triggerRefresh();
    } catch { setError(true); } finally { setBusy(false); }
  };
  const fresh = apps?.some(app => !seen.includes(app.id));
  const label = t("title");
  const pinned = apps?.filter(app => app.pinned) ?? [];
  const recent = apps?.filter(app => !app.pinned) ?? [];
  const renderRow = (app: CompanionApp) => {
    const canStop = app.mode === "server" && (app.status === "running" || app.status === "starting");
    const description = app.description?.trim();
    const errorDetail = app.status === "error" ? app.error?.trim() : undefined;
    return (
      <div key={app.id} data-rubato-app-row={app.id} className="flex items-center gap-0.5 rounded-lg hover:bg-muted">
        {confirm === app.id ? (
          <div className="w-full p-2">
            <p className="truncate font-medium" translate="no">{app.name}</p>
            <p>{t("removeConfirm")}</p>
            <div className="mt-2 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirm(undefined)}>{t("cancel")}</Button>
              <Button size="sm" variant="destructive" disabled={busy} onClick={() => void change("remove", app)}>{t("remove")}</Button>
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              disabled={busy}
              title={errorDetail || undefined}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-2 text-left"
              onClick={() => { expand(false); open(app); }}
            >
              <Icon app={app} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium" translate="no">{app.name}</span>
                {description ? <span className="block truncate text-xs text-muted-foreground" translate="no">{description}</span> : null}
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className={`size-1.5 shrink-0 rounded-full ${app.status === "error" ? "bg-destructive" : app.status === "running" || app.status === "starting" ? "bg-primary" : "bg-muted-foreground/60"}`} />
                  <span>{t(app.status)}</span>
                </span>
                {errorDetail ? (
                  <span className="block truncate text-xs text-destructive" title={errorDetail} translate="no">{errorDetail}</span>
                ) : null}
              </span>
            </button>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={busy}
              aria-pressed={app.pinned}
              aria-label={t(app.pinned ? "unpin" : "pin")}
              title={t(app.pinned ? "unpin" : "pin")}
              onClick={() => void change("pin", app)}
            >
              <PinIcon className={app.pinned ? "fill-current text-primary" : "text-muted-foreground"} />
            </Button>
            <Menu>
              <MenuTrigger aria-label={t("more")} render={<Button size="icon-sm" variant="ghost" disabled={busy} />}><EllipsisIcon /></MenuTrigger>
              <MenuPopup align="end">
                {canStop ? <MenuItem onClick={() => void change("stop", app)}><SquareIcon />{t("stop")}</MenuItem> : null}
                {app.mode === "server" ? <MenuItem onClick={() => void change("restart", app)}><RotateCcwIcon />{t("restart")}</MenuItem> : null}
                <MenuItem onClick={() => setConfirm(app.id)}><Trash2Icon />{t("remove")}</MenuItem>
              </MenuPopup>
            </Menu>
          </>
        )}
      </div>
    );
  };
  return (
    <Popover open={expanded} onOpenChange={(next) => { expand(next); setConfirm(undefined); setError(false); }}>
      <PopoverTrigger data-rubato-app-launcher="" aria-label={label} title={fresh ? t("newApps") : label}
        render={<Button type="button" size="icon" variant="ghost" className={`relative ${className}`} />}>
        <LayoutGridIcon aria-hidden className={!apps?.length ? "opacity-65" : undefined} />
        {fresh && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-primary"><span className="sr-only">{t("newApps")}</span></span>}
      </PopoverTrigger>
      <PopoverPopup padding="none" width="md" align="end" aria-label={label}>
        <div data-rubato-app-list="" className="bg-card p-2 text-sm text-foreground">
          <h2 className="px-2 py-1.5 font-semibold">{label}</h2>
          {error && <p role="alert" className="p-2 text-destructive">{t("updateFailed")}</p>}
          {failed && !apps?.length ? (
            <div role="alert" className="flex items-center justify-between gap-2 p-2">
              <span>{t("loadFailed")}</span>
              <Button size="sm" variant="ghost" onClick={triggerRefresh}>{t("retry")}</Button>
            </div>
          ) : !apps?.length ? (
            <p className="p-2 text-muted-foreground">{t(apps ? "empty" : "loading")}</p>
          ) : (
            <div className="max-h-[min(60vh,28rem)] space-y-2 overflow-y-auto">
              {pinned.length > 0 ? (
                <div data-rubato-app-group="pinned">
                  <h3 className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">{t("pinned")}</h3>
                  {pinned.map(renderRow)}
                </div>
              ) : null}
              {recent.length > 0 ? (
                <div data-rubato-app-group="recent">
                  <h3 className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">{t("recent")}</h3>
                  {recent.map(renderRow)}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function theme(): CompanionAppTheme {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const roles = ["background", "foreground", "card", "muted", "muted-foreground", "primary", "primary-foreground", "border", "accent", "destructive"];
  return {
    mode: root.classList.contains("dark") ? "dark" : "light",
    palette: root.dataset.themeId ?? "standard",
    locale: uiLanguage(),
    colors: Object.fromEntries(roles.map(role => [role, styles.getPropertyValue(`--${role}`).trim()])),
  };
}

async function host(
  room: Room,
  app: CompanionApp,
  threadId: string | null,
  { method, params }: CompanionAppRequest,
  signal: AbortSignal,
) {
  if (method === "theme") return theme();
  const safeParams = params && typeof params === "object" ? params : {};
  const local = isLocalApp(app);
  if (method === "share" || method === "clipboard" || method === "notify") {
    if (!local && !app.permissions.includes(method)) throw new Error("Not allowed");
    const title = typeof safeParams.title === "string" ? safeParams.title : app.name;
    if (method === "notify") {
      if (typeof safeParams.text !== "string" || !safeParams.text.trim()) throw new Error("Missing text");
      if (typeof Notification === "undefined") throw new Error("Notifications unavailable");
      if (await Notification.requestPermission() !== "granted") throw new Error("Notification permission denied");
      new Notification(title, { body: safeParams.text });
    } else if (method === "share") {
      const url = typeof safeParams.url === "string" && safeParams.url.trim() ? safeParams.url.trim() : undefined;
      const text = typeof safeParams.text === "string" && safeParams.text.trim() ? safeParams.text : undefined;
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
    if (typeof safeParams.text !== "string" || !safeParams.text.trim()) throw new Error("Missing text");
    if (safeParams.draft === true) {
      if (!threadId) throw new Error("No companion thread");
      appendComposerDraft(room.environmentId, threadId, safeParams.text);
      return true;
    }
  }
  const { result } = await request<{ result: unknown }>(room, "host", { appId: app.id, method, params: safeParams }, signal);
  return result;
}

function AppFrame({ room, app, threadId, src }: { room: Room; app: CompanionApp; threadId: string | null; src: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const appRef = useRef(app);
  appRef.current = app;
  const { environmentId, companionId } = room;
  useLayoutEffect(() => {
    const child = frame.current?.contentWindow;
    if (!child) return;
    const controller = new AbortController();
    let allowedOrigin: string | null = null;
    try {
      const parsed = new URL(src, window.location.href);
      if (parsed.origin && parsed.origin !== "null") allowedOrigin = parsed.origin;
    } catch { /* fall back to opaque origin only */ }
    // Match this exact child frame window and its expected origin (or "null" for opaque/data frames).
    const send = (message: CompanionAppResponse) => {
      if (frame.current?.contentWindow === child && !controller.signal.aborted) child.postMessage(message, "*");
    };
    const sync = () => send({ type: "rubato-theme", theme: theme() });
    const receive = (event: MessageEvent<CompanionAppRequest>) => {
      if (event.source !== child || event.data?.type !== "rubato-app") return;
      if (event.origin !== "null" && (!allowedOrigin || event.origin !== allowedOrigin)) return;
      const { id, method } = event.data;
      if (typeof id !== "string" || typeof method !== "string") return;
      void host({ environmentId, companionId }, appRef.current, threadId, event.data, controller.signal).then(
        result => send({ type: "rubato-result", id, result }),
        cause => send({ type: "rubato-result", id, error: errorMessage(cause) }),
      );
    };
    window.addEventListener("message", receive);
    const unsubscribe = subscribeUiLanguage(sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-id", "class", "style"] });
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

export function AppRunner({ room, app, threadId, container, width, close }: {
  room: Room; app: CompanionApp; threadId: string | null; container: HTMLDivElement;
  width: number; close: () => void;
}) {
  const { environmentId, companionId } = room;
  const t = useMiniAppsCopy();
  const appRef = useRef(app);
  appRef.current = app;
  const [full, setFull] = useState(false);
  const [session, setSession] = useState<{ app: CompanionApp; url: string }>();
  const [phase, setPhase] = useState<"loading" | "starting" | "ready" | "error">("loading");
  const [errorDetail, setErrorDetail] = useState<string>();
  const [attempt, load] = useState(() => ({ restart: false, seq: 0 }));
  const loadedAttempt = useRef<object | null>(null);
  const [composerClearance, setComposerClearance] = useState(88);

  useLayoutEffect(() => {
    const composer = container.querySelector<HTMLElement>("[data-chat-composer-overlay]");
    if (!composer) return;
    const measure = () => {
      const height = Math.round(composer.getBoundingClientRect().height);
      if (height > 0) setComposerClearance(height);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(composer);
    return () => observer.disconnect();
  }, [container]);

  useEffect(() => {
    if (!full) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFull(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);

  useEffect(() => {
    if (loadedAttempt.current === attempt) return;
    const controller = new AbortController();
    const { signal } = controller;
    setErrorDetail(undefined);
    const current = appRef.current;
    const needsStart = current.mode === "server" && current.status !== "running";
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
      let opened = await request<{ app: CompanionApp; url: string }>(target, "open", { appId: app.id }, signal);
      if (!attempt.restart && !needsStart && opened.app.mode === "server" && opened.app.status !== "running") {
        if (!signal.aborted) setPhase("starting");
        await request(target, "start", { appId: app.id }, signal);
        opened = await request<{ app: CompanionApp; url: string }>(target, "open", { appId: app.id }, signal);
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
  }, [environmentId, companionId, app.id, attempt]);

  const reload = (restart: boolean) => {
    loadedAttempt.current = null;
    setSession(undefined);
    setErrorDetail(undefined);
    setPhase(restart ? "starting" : "loading");
    load(prev => ({ restart, seq: prev.seq + 1 }));
  };
  const tweak = (withError = false) => {
    if (!threadId) return;
    const text = t(withError ? "tweakErrorPrompt" : "tweakPrompt").replace("{name}", app.name);
    if (full) setFull(false);
    appendComposerDraft(environmentId, threadId, text);
  };
  const failed = phase === "error";
  const expand = t(full ? "exitFull" : "expand");
  const windowStyle = full
    ? undefined
    : ({
        width: `min(960px, ${Math.max(0, width - 32)}px)`,
        left: width / 2,
        "--rubato-app-bottom": `${composerClearance}px`,
      } as CSSProperties);
  return createPortal(
    <section
      role="region"
      aria-label={app.name}
      data-rubato-app-window=""
      data-full={full || undefined}
      className="flex flex-col overflow-hidden bg-background text-foreground outline-none [-webkit-app-region:no-drag]"
      style={windowStyle}
    >
      <header className="dropdown-glass flex shrink-0 items-center gap-1 px-3 py-2">
        <h2 translate="no" className="mr-auto truncate pl-1 text-sm font-semibold">{app.name}</h2>
        {threadId ? (
          <Button variant="ghost" size="sm" title={t("tweak")} aria-label={t("tweak")} onClick={() => tweak(failed)}>
            <SquarePenIcon /><span className="hidden @lg:inline">{t("tweak")}</span>
          </Button>
        ) : null}
        <Button size="icon-sm" variant="ghost" title={t("reload")} aria-label={t("reload")} onClick={() => reload(false)}><RefreshCwIcon /></Button>
        {app.mode === "server" ? (
          <Button size="icon-sm" variant="ghost" disabled={!failed && !session} title={t("restart")} aria-label={t("restart")} onClick={() => reload(true)}><RotateCcwIcon /></Button>
        ) : null}
        <Button size="icon-sm" variant="ghost" title={expand} aria-label={expand} onClick={() => setFull(!full)}>
          {full ? <MinimizeIcon /> : <MaximizeIcon />}
        </Button>
        <Button size="icon-sm" variant="ghost" title={t("close")} aria-label={t("close")} onClick={close}><XIcon /></Button>
      </header>
      {session ? (
        <AppFrame room={room} app={session.app} threadId={threadId} src={session.url} />
      ) : (
        <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 bg-background px-6 text-center text-sm text-muted-foreground">
          {failed ? (
            <>
              <p className="font-medium text-foreground">{t("openFailed")}</p>
              {errorDetail ? <p className="max-w-md truncate text-xs text-muted-foreground" title={errorDetail} translate="no">{errorDetail}</p> : null}
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={() => reload(false)}>{t("retry")}</Button>
                {app.mode === "server" ? (
                  <Button size="sm" variant="outline" onClick={() => reload(true)}>{t("restart")}</Button>
                ) : null}
                {threadId ? (
                  <Button size="sm" variant="outline" onClick={() => tweak(true)}>{t("askToFix")}</Button>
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
    </section>,
    container,
  );
}
