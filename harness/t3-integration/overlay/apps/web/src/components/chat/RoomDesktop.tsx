import {
  parseRoomWallpaper,
  roomWallpaperAssetPath,
  scopeRoomCss,
  type CompanionApp,
  type CompanionRoomState,
} from "@t3tools/shared/rubatoCompanionApps";
import {
  Activity,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  ArrowDownRight,
  Check,
  Columns2,
  Grid2X2,
  Maximize,
  MessageCircle,
  Minimize,
  Minus,
  Pencil,
  RefreshCw,
  RotateCcw,
  SquarePen,
  X,
} from "lucide-react";
import { Menu, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";
import { Button } from "../ui/button";
import {
  AppRunner,
  AppTile,
  appendComposerDraft,
  resolveRoomAssetUrl,
  useMiniAppsCopy,
  type useCompanionAppsShell,
  type Room,
  type AppOpenMode,
} from "./RubatoCompanionApps";

type Box = { x: number; y: number; w: number; h: number };
type Item = CompanionRoomState["items"][number];
export type WindowState = { id: string; hidden: boolean; full: boolean; z: number; box?: Box };
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, value), max);
// z-order never reorders the DOM: moving an iframe node reloads its document.
export function focusApp(ws: WindowState[], id: string, mode?: AppOpenMode) {
  const z = Math.max(0, ...ws.map((w) => w.z)) + 1;
  if (!ws.some((w) => w.id === id))
    return [...ws, { id, z, hidden: false, full: mode === "fullscreen" }];
  return ws.map((w) =>
    w.id === id ? { ...w, z, hidden: false, full: mode === "fullscreen" || w.full } : w,
  );
}
export function arrange(items: readonly Item[], cols: number) {
  const placed: Item[] = [];
  for (const original of items) {
    const w = Math.min(original.w, cols);
    const item = { ...original, w, x: clamp(original.x, 0, cols - w) };
    while (
      placed.some(
        (p) =>
          p.x < item.x + w && item.x < p.x + p.w && p.y < item.y + item.h && item.y < p.y + p.h,
      )
    ) {
      if (++item.x + w > cols) {
        item.x = 0;
        item.y++;
      }
    }
    placed.push(item);
  }
  return placed;
}
// Saved layouts always win. Only new widgets get a suggested footprint.
export function widgetFootprint(count: number, cols: number) {
  if (cols >= 8 && count === 0) return { w: 4, h: 3, y: 0 };
  if (cols >= 8 && count === 3) return { w: 4, h: 1, y: 3 };
  return { w: 2, h: 2, y: 0 };
}
function fit(b: Box, width: number, height: number) {
  const w = clamp(b.w, 310, width),
    h = clamp(b.h, 190, height);
  return { w, h, x: clamp(b.x, 0, width - w), y: clamp(b.y, 0, height - h) };
}
const edges = ["n", "e", "s", "w", "ne", "se", "sw", "nw"];
export function RoomDesktop({
  room,
  shell,
  windows,
  setWindows,
  threadId,
  chat,
  open,
}: {
  room: Room;
  shell: ReturnType<typeof useCompanionAppsShell>;
  windows: WindowState[];
  setWindows: Dispatch<SetStateAction<WindowState[]>>;
  threadId: string | null;
  chat: () => void;
  open: (id: string, mode?: AppOpenMode) => boolean;
}) {
  const t = useMiniAppsCopy();
  const root = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [editing, edit] = useState(false);
  const [drawer, showDrawer] = useState(false);
  const [menu, setMenu] = useState<{
    app: CompanionApp;
    anchor: HTMLElement;
    widget?: string;
  } | null>(null);
  const [preview, setPreview] = useState<Item>();
  const [reload, setReload] = useState<Record<string, number>>({});
  const [customDock, setCustomDock] = useState(false);
  const [stopped, setStopped] = useState<string[]>([]);
  const [failedWallpaperSrc, setFailedWallpaperSrc] = useState<string>();
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth) setSize({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { layout, apps = [], busy, save } = shell;
  const appFor = (id: string) => apps.find((a) => a.id === id);
  const custom = layout?.shellAppId ? appFor(layout.shellAppId) : null;
  const parsedWallpaper = parseRoomWallpaper(layout?.wallpaper);
  const wallpaperImageUrl =
    parsedWallpaper?.kind === "asset"
      ? resolveRoomAssetUrl(
          room.environmentId,
          layout?.wallpaperUrl ?? roomWallpaperAssetPath(room.companionId, parsedWallpaper.path),
        )
      : parsedWallpaper?.kind === "url"
        ? parsedWallpaper.url
        : undefined;
  const showWallpaperImg = Boolean(
    !custom && wallpaperImageUrl && failedWallpaperSrc !== wallpaperImageUrl,
  );
  const showWallpaperCss = Boolean(!custom && parsedWallpaper?.kind === "css");
  const scopedCustomCss = scopeRoomCss(layout?.customCss);
  const running = (app: CompanionApp) =>
    windows.some((w) => w.id === app.id) || app.status === "running" || app.status === "starting";
  const pinned = layout?.dock ?? [];
  const recent = apps
    .filter((a) => !pinned.includes(a.id) && !running(a) && a.lastOpenedAt)
    .sort((a, b) => Date.parse(b.lastOpenedAt!) - Date.parse(a.lastOpenedAt!))
    .slice(0, 2);
  const extras = [...apps.filter((a) => !pinned.includes(a.id) && running(a)), ...recent];
  const showDock = !custom || windows.some((w) => !w.hidden) || (customDock && windows.length > 0);
  const previousShell = useRef(custom?.id);
  useLayoutEffect(() => {
    if (previousShell.current === custom?.id) return;
    previousShell.current = custom?.id;
    setCustomDock(false);
    if (custom) setWindows((ws) => ws.map((w) => ({ ...w, hidden: true })));
  }, [custom?.id, setWindows]);
  const width = size.width,
    height = Math.max(0, size.height - (showDock ? 108 : 0));
  // Respect the server’s 12-column seed and a denser, hand-arranged board on wide panes.
  const extent = (layout?.items ?? []).reduce((n, i) => Math.max(n, i.x + i.w), 8);
  const cols = clamp(Math.floor((width - 40) / 80), 2, Math.min(12, extent));
  const items = arrange(layout?.items ?? [], cols);
  const launch = (id: string, mode?: AppOpenMode) => {
    showDrawer(false);
    setStopped((ids) => ids.filter((a) => a !== id));
    return open(id, mode);
  };
  const frame = (app: CompanionApp, widget = false) => (
    <AppRunner
      widget={widget}
      key={`${app.id}:${reload[app.id] ?? 0}`}
      app={app}
      room={room}
      threadId={threadId}
      onTweak={chat}
      onRoomChanged={shell.refresh}
      onOpenApp={({ appId, mode }) => launch(appId, mode)}
    />
  );
  const close = (id: string) => setWindows((ws) => ws.filter((w) => w.id !== id));
  const refresh = (id: string) => setReload((old) => ({ ...old, [id]: (old[id] ?? 0) + 1 }));
  async function change(action: "restart" | "remove" | "stop", app: CompanionApp) {
    if (action === "remove" && !window.confirm(`${app.name}\n${t("removeConfirm")}`)) return;
    if (!(await shell.change(action, { appId: app.id }))) return;
    if (action === "restart") {
      setStopped((ids) => ids.filter((id) => id !== app.id));
      refresh(app.id);
    } else {
      close(app.id);
      if (action === "stop") setStopped((ids) => [...ids, app.id]);
    }
  }
  function gesture(
    e: PointerEvent,
    update: (dx: number, dy: number) => void,
    finish?: (cancel: boolean) => void,
  ) {
    if (e.button !== 0 || !e.isPrimary) return;
    const el = e.currentTarget as HTMLElement,
      canvas = root.current!;
    el.setPointerCapture(e.pointerId);
    canvas.dataset.dragging = "";
    el.onpointermove = (ev) => {
      if (ev.pointerId === e.pointerId) update(ev.clientX - e.clientX, ev.clientY - e.clientY);
    };
    el.onlostpointercapture =
      el.onpointerup =
      el.onpointercancel =
        (ev) => {
          if (ev.pointerId !== e.pointerId) return;
          delete canvas.dataset.dragging;
          el.onpointermove = el.onpointerup = el.onpointercancel = el.onlostpointercapture = null;
          finish?.(ev.type !== "pointerup");
        };
  }
  function moveItem(e: PointerEvent, item: Item, resize = false) {
    if (!editing || busy) return;
    e.stopPropagation();
    const step = (e.currentTarget.closest(".room-grid")!.clientWidth + 20) / cols;
    let next = item;
    gesture(
      e,
      (dx, dy) => {
        const x = Math.round(dx / step),
          y = Math.round(dy / 124);
        next = resize
          ? { ...item, w: clamp(item.w + x, 1, cols - item.x), h: clamp(item.h + y, 1, 8) }
          : { ...item, x: clamp(item.x + x, 0, cols - item.w), y: clamp(item.y + y, 0, 100) };
        setPreview(next);
      },
      (cancel) => {
        setPreview(undefined);
        if (
          cancel ||
          (next.x === item.x && next.y === item.y && next.w === item.w && next.h === item.h)
        )
          return;
        // Resolve collisions in favour of the dragged tile, then preserve DOM order. Moving
        // an existing iframe node would discard its live document and reuse its spent ticket.
        const placed = arrange([next, ...items.filter((a) => a.id !== item.id)], cols);
        const byId = new Map(placed.map((a) => [a.id, a]));
        void save({ items: items.map((a) => byId.get(a.id)!) });
      },
    );
  }
  function icon(app: CompanionApp, label: boolean) {
    return (
      <button
        type="button"
        className="room-launch"
        title={app.name}
        aria-label={app.name}
        data-launch={app.id}
        onClick={() => launch(app.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ app, anchor: e.currentTarget });
        }}
      >
        <AppTile app={app} lit={running(app)} environmentId={room.environmentId} />
        {label && (
          <span translate="no" className="max-w-full truncate text-[13px] font-medium">
            {app.name}
          </span>
        )}
      </button>
    );
  }
  const target = menu?.app;
  const pinIndex = layout && target ? layout.dock.indexOf(target.id) : -1;
  function shift(delta: number) {
    if (!layout || !target) return;
    const next = [...layout.dock];
    next.splice(pinIndex, 1);
    next.splice(pinIndex + delta, 0, target.id);
    void save({ dock: next });
  }
  function place(kind: Item["kind"]) {
    if (!target) return;
    const widgets = items.filter((i) => i.kind === "widget");
    const tile = {
      kind,
      id: `${kind}-${Date.now()}`,
      appId: target.id,
      x: 0,
      ...(kind === "widget" ? widgetFootprint(widgets.length, cols) : { w: 1, h: 1, y: 0 }),
    };
    void save({
      items: arrange([...widgets, tile, ...items.filter((i) => i.kind === "app")], cols),
    });
    showDrawer(false);
  }
  const front = Math.max(0, ...windows.filter((w) => !w.hidden).map((w) => w.z));
  return (
    <section
      ref={root}
      data-rubato-apps-canvas=""
      aria-label={t("room")}
      className="room-canvas flex flex-col overflow-hidden text-foreground [-webkit-app-region:no-drag]"
    >
      {scopedCustomCss ? <style data-rubato-room-custom-css="">{scopedCustomCss}</style> : null}
      {showWallpaperImg ? (
        <img
          data-rubato-room-wallpaper="image"
          src={wallpaperImageUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="room-wallpaper-img"
          onError={() => setFailedWallpaperSrc(wallpaperImageUrl)}
        />
      ) : showWallpaperCss && parsedWallpaper?.kind === "css" ? (
        <div
          data-rubato-room-wallpaper="css"
          aria-hidden="true"
          className="room-wallpaper-css"
          style={{ background: parsedWallpaper.value }}
        />
      ) : null}
      {custom ? (
        frame(custom)
      ) : (
        <>
          <div className="room-scroll flex-1 overflow-auto px-5 pt-14 pb-28">
            {!apps.length ? (
              <div className="mx-auto mt-24 max-w-xs text-center text-sm text-muted-foreground">
                {shell.failed ? (
                  <Button variant="outline" onClick={shell.refresh}>
                    {t("retry")}
                  </Button>
                ) : (
                  t(layout ? "empty" : "loading")
                )}
              </div>
            ) : null}
            <div
              className="room-grid"
              data-edit={editing || undefined}
              style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))` }}
            >
              {items.map((item) => {
                const app = appFor(item.appId);
                if (!app) return null;
                const b = preview?.id === item.id ? preview : item;
                const widget = item.kind === "widget";
                return (
                  <div
                    key={item.id}
                    data-item={item.id}
                    className={widget ? "room-widget" : "room-shortcut"}
                    style={{
                      gridColumn: `${b.x + 1} / span ${b.w}`,
                      gridRow: `${b.y + 1} / span ${b.h}`,
                      zIndex: b === preview ? 1 : undefined,
                    }}
                    onPointerDown={(e) => moveItem(e, item)}
                    onContextMenu={(e) => {
                      if (e.defaultPrevented) return;
                      e.preventDefault();
                      setMenu({
                        app,
                        anchor: e.currentTarget,
                        ...(widget ? { widget: item.id } : {}),
                      });
                    }}
                  >
                    {widget && !stopped.includes(app.id) ? frame(app, true) : icon(app, true)}
                    {editing && widget && (
                      <>
                        <button
                          type="button"
                          aria-label={t("hideWidget")}
                          className="absolute top-2 left-2 rounded-full bg-card p-1"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() =>
                            void save({ items: layout!.items.filter((a) => a.id !== item.id) })
                          }
                        >
                          <Minus size={16} />
                        </button>
                        <button
                          type="button"
                          aria-label={t("resize")}
                          className="absolute right-0 bottom-0 cursor-se-resize touch-none rounded-tl-xl bg-card p-2"
                          onPointerDown={(e) => moveItem(e, item, true)}
                        >
                          <ArrowDownRight size={17} />
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {!!apps.length && (
            <Button
              data-room-edit=""
              className="absolute top-3 right-4"
              size="sm"
              variant={editing ? "default" : "ghost"}
              title={t(editing ? "done" : "edit")}
              aria-label={t(editing ? "done" : "edit")}
              onClick={() => edit(!editing)}
            >
              {editing ? (
                <>
                  <Check />
                  {t("done")}
                </>
              ) : (
                <Pencil />
              )}
            </Button>
          )}
        </>
      )}
      {windows.map((win, index) => {
        const app = appFor(win.id);
        if (!app) return null;
        const patch = (changes: Partial<WindowState>) =>
          setWindows((ws) => ws.map((w) => (w.id === win.id ? { ...w, ...changes } : w)));
        const focus = () => {
          if (front !== win.z) setWindows((ws) => focusApp(ws, win.id));
        };
        const box = win.full
          ? { x: 0, y: 0, w: width, h: height }
          : fit(
              win.box ?? {
                x: index % 2 ? width * 0.46 : width * 0.045,
                y: index % 2 ? height * 0.16 : height * 0.065,
                w: Math.min(660, Math.max(420, width * 0.49)),
                h: height * 0.77,
              },
              width,
              height,
            );
        function drag(e: PointerEvent, edge = "") {
          if (win.full || (e.target as Element).closest("button")) return;
          gesture(e, (dx, dy) => {
            let { x, y, w, h } = box;
            if (!edge) {
              x += dx;
              y += dy;
            }
            if (edge.includes("w")) {
              const d = clamp(dx, -x, w - 310);
              x += d;
              w -= d;
            }
            if (edge.includes("n")) {
              const d = clamp(dy, -y, h - 190);
              y += d;
              h -= d;
            }
            if (edge.includes("e")) w = Math.min(width - x, w + dx);
            if (edge.includes("s")) h = Math.min(height - y, h + dy);
            patch({ box: fit({ x, y, w, h }, width, height) });
          });
        }
        function split() {
          const peer = windows
            .filter((w) => !w.hidden && w.id !== win.id)
            .sort((a, b) => b.z - a.z)[0];
          setWindows((ws) =>
            ws.map((w) =>
              w.id === win.id || w.id === peer?.id
                ? {
                    ...w,
                    full: false,
                    box: {
                      x: w.id === win.id ? 0 : width / 2 + 2,
                      y: 0,
                      w: width / 2 - 2,
                      h: height,
                    },
                  }
                : w,
            ),
          );
        }
        const toggle = () => patch({ full: !win.full });
        const control = (label: string, Icon: typeof X, run: () => void) => (
          <Button variant="ghost" size="icon-sm" title={label} aria-label={label} onClick={run}>
            <Icon />
          </Button>
        );
        return (
          <Activity key={win.id} mode={win.hidden ? "hidden" : "visible"}>
            <section
              aria-label={app.name}
              data-rubato-app-window={win.id}
              data-front={win.z === front || undefined}
              className="room-window flex flex-col"
              style={{ left: box.x, top: box.y, width: box.w, height: box.h, zIndex: win.z }}
              onPointerDownCapture={focus}
              onFocusCapture={focus}
            >
              <header
                data-rubato-app-strip=""
                className="dropdown-glass flex shrink-0 cursor-move touch-none items-center gap-0.5 px-2 py-1.5"
                onPointerDown={(e) => drag(e)}
                onDoubleClick={(e) => {
                  if (!(e.target as Element).closest("button")) toggle();
                }}
              >
                <h2
                  translate="no"
                  className="mr-auto flex min-w-0 items-center gap-2 pl-1 text-[13px] font-semibold"
                >
                  <AppTile app={app} environmentId={room.environmentId} />
                  <span className="truncate">{app.name}</span>
                </h2>
                {threadId &&
                  control(t("tweak"), SquarePen, () => {
                    chat();
                    appendComposerDraft(
                      room.environmentId,
                      threadId,
                      t("tweakPrompt").replace("{name}", app.name),
                    );
                  })}
                {control(t("reload"), RefreshCw, () => refresh(app.id))}
                {app.mode === "server" &&
                  control(t("restart"), RotateCcw, () => void change("restart", app))}
                {width >= 628 && control(t("split"), Columns2, split)}
                {control(t("minimize"), Minus, () => {
                  if (custom) setCustomDock(true);
                  patch({ hidden: true });
                })}
                {control(
                  t(win.full ? "exitFull" : "expand"),
                  win.full ? Minimize : Maximize,
                  toggle,
                )}
                {control(t("close"), X, () => close(win.id))}
              </header>
              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-[inherit] bg-card">
                {frame(app)}
                {win.z !== front && <div className="absolute inset-0" />}
              </div>
              {!win.full &&
                edges.map((edge) => (
                  <div
                    key={edge}
                    data-edge={edge}
                    style={{ cursor: `${edge}-resize` }}
                    onPointerDown={(e) => drag(e, edge)}
                  />
                ))}
            </section>
          </Activity>
        );
      })}
      {drawer && (
        <div
          className="absolute inset-0 flex items-end justify-center pb-24"
          style={{ zIndex: front + 1 }}
          onClick={() => showDrawer(false)}
        >
          <div
            className="dropdown-glass grid max-h-full w-[min(92%,480px)] grid-cols-3 gap-5 overflow-auto rounded-3xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            {apps.map((a) => (
              <div key={a.id}>{icon(a, true)}</div>
            ))}
          </div>
        </div>
      )}
      {showDock && (
        <nav className="room-dock dropdown-glass" style={{ zIndex: front + 2 }}>
          <button type="button" title={t("tabChat")} aria-label={t("tabChat")} onClick={chat}>
            <MessageCircle />
          </button>
          {pinned.map((id) => {
            const app = appFor(id);
            return app ? <div key={id}>{icon(app, false)}</div> : null;
          })}
          <span aria-hidden className="room-divider" />
          {extras.map((app) => (
            <div key={app.id}>{icon(app, false)}</div>
          ))}
          <button
            type="button"
            aria-label={t("title")}
            title={t("title")}
            onClick={() => showDrawer(!drawer)}
          >
            <Grid2X2 />
          </button>
        </nav>
      )}
      {layout && target && menu && (
        <Menu
          open
          onOpenChange={(next) => {
            if (!next) setMenu(null);
          }}
        >
          <MenuPopup anchor={menu.anchor}>
            <MenuItem onClick={() => launch(target.id)}>{t("open")}</MenuItem>
            {!layout.items.some((a) => a.appId === target.id && a.kind === "app") && (
              <MenuItem onClick={() => place("app")}>{t("place")}</MenuItem>
            )}
            <MenuItem data-add-widget="" onClick={() => place("widget")}>
              {t("widget")}
            </MenuItem>
            {menu.widget && (
              <MenuItem
                onClick={() =>
                  void save({ items: layout.items.filter((a) => a.id !== menu.widget) })
                }
              >
                {t("hideWidget")}
              </MenuItem>
            )}
            <MenuItem
              onClick={() =>
                void save({
                  dock:
                    pinIndex < 0
                      ? [...layout.dock, target.id]
                      : layout.dock.filter((id) => id !== target.id),
                })
              }
            >
              {t(pinIndex < 0 ? "dock" : "undock")}
            </MenuItem>
            {pinIndex > 0 && <MenuItem onClick={() => shift(-1)}>{t("back")}</MenuItem>}
            {pinIndex >= 0 && pinIndex < layout.dock.length - 1 && (
              <MenuItem onClick={() => shift(1)}>{t("next")}</MenuItem>
            )}
            <MenuItem
              data-use-shell=""
              onClick={() => {
                showDrawer(false);
                void save({ shellAppId: target.id });
              }}
            >
              {t("shell")}
            </MenuItem>
            {target.mode === "server" && (
              <>
                <MenuItem onClick={() => void change("restart", target)}>{t("restart")}</MenuItem>
                {running(target) && (
                  <MenuItem onClick={() => void change("stop", target)}>{t("stop")}</MenuItem>
                )}
              </>
            )}
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={() => void change("remove", target)}>
              {t("remove")}
            </MenuItem>
          </MenuPopup>
        </Menu>
      )}
    </section>
  );
}
