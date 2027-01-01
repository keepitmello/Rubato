import { Dialog } from "@base-ui/react/dialog";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { appGlyph, type CompanionApp, type CompanionAppRequest, type CompanionAppResponse, type CompanionAppTheme } from "@t3tools/shared/rubatoCompanionApps";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { ChevronRightIcon, EllipsisIcon, LayoutGridIcon, MaximizeIcon, MinimizeIcon, PinIcon, RefreshCwIcon, RotateCcwIcon, SquarePenIcon, Trash2Icon, XIcon } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";
import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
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
  open: (app: CompanionApp) => void;
  active: boolean;
}
export const RoomApps = createContext<Tools | null>(null);

function request<T>(room: Room, action: string, args: Record<string, unknown>, signal?: AbortSignal) {
  return postRubato<T>(room.environmentId, "/rubato/companion", "apps", { companionId: room.companionId, action, ...args }, "tools", signal);
}

function Icon({ app }: { app: CompanionApp }) {
  return <span aria-hidden className="shrink-0 text-xl" translate="no">{appGlyph(app.icon) ?? <LayoutGridIcon className="size-5 text-primary" />}</span>;
}

export function AppLaunchCard({ id }: { id: string }) {
  const tools = useContext(RoomApps);
  const app = tools?.apps?.find(item => item.id === id);
  if (!app) return <p className="mx-2 mt-2 text-sm text-muted-foreground">{uiText(tools?.apps ? "This tool is no longer available." : "Loading…")}</p>;
  const detail = app.description;
  return (
    <button type="button" data-rubato-present-card="" data-rubato-app-card="" onClick={() => tools?.open(app)}>
      <span className="flex items-center gap-3">
        <Icon app={app} />
        <span className="min-w-0 flex-1" translate="no">
          <strong className="block truncate font-semibold">{app.name}</strong>
          {detail && <span className="mt-0.5 block truncate text-muted-foreground">{detail}</span>}
        </span>
        <span className="flex items-center text-xs font-medium text-primary">{uiText("Open")}<ChevronRightIcon aria-hidden size={14} /></span>
      </span>
    </button>
  );
}

const statusText = { ready: "Ready", starting: "Starting…", running: "Running", stopped: "Sleeping", error: "Needs attention" };

export function AppLauncher({ room, className, setApps }: {
  room: Room; className: string; setApps: React.Dispatch<React.SetStateAction<CompanionApp[] | undefined>>;
}) {
  const { apps, open } = useContext(RoomApps)!;
  const [expanded, expand] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const visible = useRubatoRoomVisible(true);
  const { environmentId, companionId } = room;
  const key = `rubato:tools:${environmentId}:${companionId}`;
  const [seen, setSeen] = useState<string[]>(() => {
    try { return localStorage.getItem(key)?.split(",") ?? []; } catch { return []; }
  });
  useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  useEffect(() => {
    if (!visible || busy) return;
    return startRoomPoll(3000, async (signal) => {
      try {
        const result = await request<{ apps: CompanionApp[] }>({ environmentId, companionId }, "list", {}, signal);
        if (signal.aborted) return;
        setApps(current => retainEqual(current, result.apps ?? []));
        setFailed(false);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    });
  }, [environmentId, companionId, visible, expanded, busy, revision, setApps]);
  useEffect(() => {
    if (!expanded || !apps) return;
    const ids = apps.map(app => app.id);
    setSeen(ids);
    try { localStorage.setItem(key, ids.join(",")); } catch { /* Only remember this visit. */ }
  }, [expanded, apps, key]);
  const change = async (action: "pin" | "remove" | "restart", app: CompanionApp) => {
    setBusy(true);
    setError(false);
    try {
      await request(room, action, { appId: app.id, ...(action === "pin" && { pinned: !app.pinned }) });
      setConfirm(undefined);
    } catch { setError(true); } finally { setBusy(false); }
  };
  const fresh = apps?.some(app => !seen.includes(app.id));
  const label = uiText("My tools");
  return (
    <Popover open={expanded} onOpenChange={(next) => { expand(next); setConfirm(undefined); setError(false); }}>
      <PopoverTrigger data-rubato-app-launcher="" aria-label={label} title={fresh ? uiText("New tools") : label}
        render={<Button type="button" size="icon" variant="ghost" className={`relative ${className}`} />}>
        <LayoutGridIcon aria-hidden className={!apps?.length ? "opacity-65" : undefined} />
        {fresh && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-primary"><span className="sr-only">{uiText("New tools")}</span></span>}
      </PopoverTrigger>
      <PopoverPopup padding="none" width="md" align="end" aria-label={label}>
        <div data-rubato-app-list="" className="bg-card p-2 text-sm text-foreground">
          <h2 className="px-2 py-1.5 font-semibold">{label}</h2>
          {error && <p role="alert" className="p-2 text-destructive">{uiText("Could not update this tool. Try again.")}</p>}
          {failed ? <div role="alert" className="p-2">{uiText("Could not load your tools.")}
            <Button size="sm" variant="ghost" onClick={() => refresh(n => n + 1)}>{uiText("Try again")}</Button></div>
            : !apps?.length && <p className="p-2 text-muted-foreground">{uiText(apps ? "Tell your companion what you need. Tools you make together will appear here." : "Loading…")}</p>}
          {apps?.map(app => (
            <div key={app.id} data-rubato-app-row={app.id} className="flex items-center gap-0.5 rounded-lg hover:bg-muted">
              {confirm === app.id ? <div className="w-full p-2">
                <p className="truncate font-medium" translate="no">{app.name}</p><p>{uiText("Remove this tool?")}</p>
                <div className="mt-2 flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => setConfirm(undefined)}>{uiText("Cancel")}</Button>
                  <Button size="sm" variant="destructive" disabled={busy} onClick={() => void change("remove", app)}>{uiText("Remove")}</Button></div>
              </div> : <>
                <button type="button" disabled={busy} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-2 text-left" onClick={() => { expand(false); open(app); }}>
                  <Icon app={app} />
                  <span className="min-w-0"><span className="block truncate font-medium" translate="no">{app.name}</span>
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className={`size-1.5 rounded-full ${app.status === "error" ? "bg-destructive" : app.status === "running" || app.status === "starting" ? "bg-primary" : "bg-muted-foreground/60"}`} />
                      {uiText(statusText[app.status])}
                    </span>
                  </span>
                </button>
                <Button size="icon-sm" variant="ghost" disabled={busy} aria-pressed={app.pinned} aria-label={uiText(app.pinned ? "Unpin tool" : "Pin tool")} title={uiText(app.pinned ? "Unpin tool" : "Pin tool")} onClick={() => void change("pin", app)}>
                  <PinIcon className={app.pinned ? "fill-current text-primary" : "text-muted-foreground"} />
                </Button>
                <Menu>
                  <MenuTrigger aria-label={uiText("More actions")} render={<Button size="icon-sm" variant="ghost" disabled={busy} />}><EllipsisIcon /></MenuTrigger>
                  <MenuPopup align="end">
                    {app.mode === "server" && <MenuItem onClick={() => void change("restart", app)}><RotateCcwIcon />{uiText("Restart tool")}</MenuItem>}
                    <MenuItem onClick={() => setConfirm(app.id)}><Trash2Icon />{uiText("Remove tool")}</MenuItem>
                  </MenuPopup>
                </Menu>
              </>}
            </div>
          ))}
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

async function host(room: Room, app: CompanionApp, { method, params }: CompanionAppRequest, signal: AbortSignal) {
  if (method === "theme") return theme();
  if (method === "share" || method === "clipboard" || method === "notify") {
    if (!app.permissions.includes(method) || typeof params.text !== "string") throw new Error("Not allowed");
    const title = typeof params.title === "string" ? params.title : app.name;
    if (method === "notify") {
      if (await Notification.requestPermission() !== "granted") throw new Error("Not allowed");
      new Notification(title, { body: params.text });
    } else if (method === "share" && navigator.share) {
      await navigator.share({ title, text: params.text, ...(typeof params.url === "string" && { url: params.url }) });
    } else {
      if (method !== "clipboard") throw new Error("Sharing unavailable");
      await navigator.clipboard.writeText(params.text);
    }
    return true;
  }
  const { result } = await request<{ result: unknown }>(room, "host", { appId: app.id, method, params }, signal);
  return result;
}

function AppFrame({ room, app, src }: { room: Room; app: CompanionApp; src: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { environmentId, companionId } = room;
  useLayoutEffect(() => {
    const child = frame.current?.contentWindow;
    if (!child) return;
    const controller = new AbortController();
    // Sandboxed apps have an opaque origin. Match this exact frame, never a sibling or nested frame.
    const send = (message: CompanionAppResponse) => {
      if (frame.current?.contentWindow === child && !controller.signal.aborted) child.postMessage(message, "*");
    };
    const sync = () => send({ type: "rubato-theme", theme: theme() });
    const receive = (event: MessageEvent<CompanionAppRequest>) => {
      if (event.source !== child || event.origin !== "null" || event.data?.type !== "rubato-app") return;
      const { id, method } = event.data;
      if (typeof id !== "string" || typeof method !== "string") return;
      void host({ environmentId, companionId }, app, event.data, controller.signal).then(
        result => send({ type: "rubato-result", id, result }),
        () => send({ type: "rubato-result", id, error: "Request failed" }),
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
  }, [environmentId, companionId, app]);
  return <iframe ref={frame} src={src} title={app.name} referrerPolicy="no-referrer"
    sandbox="allow-scripts allow-forms allow-modals allow-downloads" className="min-h-0 w-full flex-1 border-0 bg-background" />;
}

export function AppRunner({ room, app, threadId, container, width, close }: {
  room: Room; app: CompanionApp; threadId: string | null; container: HTMLDivElement;
  width: number; close: () => void;
}) {
  const { environmentId, companionId } = room;
  const [full, setFull] = useState(false);
  const [session, setSession] = useState<{ app: CompanionApp; url: string }>();
  const [failed, setFailed] = useState(false);
  const [attempt, load] = useState({ restart: false });
  const locale = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const launch = async () => {
      const base = readPreparedConnection(environmentId)?.httpBaseUrl;
      if (!base) throw new Error("Disconnected");
      const target = { environmentId, companionId };
      if (attempt.restart) await request(target, "restart", { appId: app.id }, signal);
      const opened = await request<{ app: CompanionApp; url: string }>(target, "open", { appId: app.id }, signal);
      if (!signal.aborted) setSession({ app: opened.app, url: new URL(opened.url, base).href });
    };
    void launch().catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [environmentId, companionId, app.id, attempt]);
  const reload = (restart: boolean) => {
    setSession(undefined);
    setFailed(false);
    load({ restart });
  };
  const tweak = () => {
    if (!threadId) return;
    const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(ref)?.prompt ?? "";
    const text = locale === "ko" ? `‘${app.name}’에서 바꾸고 싶은 게 있어요. ` : `I'd like to change something in ${app.name}: `;
    store.setPrompt(ref, draft ? `${draft}\n\n${text}` : text);
    close();
    focusRoomComposer();
  };
  const expand = uiText(full ? "Exit full screen" : "Expand to full screen");
  return (
    <Dialog.Root open onOpenChange={next => { if (!next) close(); }}>
      <Dialog.Portal container={container}>
        <Dialog.Backdrop className="absolute inset-y-0 left-0 z-[140] bg-foreground/10" style={{ width }} />
        <Dialog.Popup data-rubato-app-window="" data-full={full || undefined}
          className="flex flex-col overflow-hidden text-foreground outline-none [-webkit-app-region:no-drag]"
          style={full ? undefined : { width: `min(960px, ${Math.max(0, width - 32)}px)`, left: width / 2 }}>
          <header className="dropdown-glass flex shrink-0 items-center gap-1 px-3 py-2">
            <Dialog.Title translate="no" className="mr-auto truncate pl-1 text-sm font-semibold">{app.name}</Dialog.Title>
            {threadId && <Button variant="ghost" size="sm" title={uiText("Ask for changes")} aria-label={uiText("Ask for changes")} onClick={tweak}>
              <SquarePenIcon /><span className="hidden @lg:inline">{uiText("Ask for changes")}</span></Button>}
            <Button size="icon-sm" variant="ghost" title={uiText("Reload")} aria-label={uiText("Reload")} onClick={() => reload(false)}><RefreshCwIcon /></Button>
            {app.mode === "server" && <Button size="icon-sm" variant="ghost" disabled={!failed && !session} title={uiText("Restart tool")} aria-label={uiText("Restart tool")} onClick={() => reload(true)}><RotateCcwIcon /></Button>}
            <Button size="icon-sm" variant="ghost" title={expand} aria-label={expand} onClick={() => setFull(!full)}>{full ? <MinimizeIcon /> : <MaximizeIcon />}</Button>
            <Dialog.Close aria-label={uiText("Close")} render={<Button size="icon-sm" variant="ghost" />}><XIcon /></Dialog.Close>
          </header>
          {session ? <AppFrame room={room} app={session.app} src={session.url} /> : (
            <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 bg-background text-sm text-muted-foreground">
              {failed ? <>{uiText("Could not open this tool.")}<Button size="sm" onClick={() => reload(false)}>{uiText("Try again")}</Button></> : uiText("Loading…")}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
