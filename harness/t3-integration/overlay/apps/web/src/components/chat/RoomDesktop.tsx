import {
  COMPANION_ROOM_BUILTIN_WIDGETS,
  DEFAULT_ROOM_BUILTIN_ITEMS,
  isBuiltinRoomWidget,
  type CompanionRoomPortal,
  type CompanionRoomBuiltinWidget,
  scopePortalCss,
  parseRoomWallpaper,
  roomWallpaperAssetPath,
  scopeRoomCss,
  type CompanionApp,
  type CompanionRoomState,
} from "@t3tools/shared/rubatoCompanionApps";
import {
  Activity,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  ArrowUp,
  ArrowDown,
  ArrowRight,
  ChevronRight,
  Dock,
  ImageIcon,
  LayoutGrid,
  NotebookText,
  PanelsTopLeft,
  Undo2,
  Check,
  Columns2,
  ListChecks,
  Maximize,
  Minimize,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  SquarePen,
  X,
} from "lucide-react";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { themeCssValueFetches } from "@t3tools/shared/themeCss";
import { adoptRubatoCss } from "../../rubatoWindowMaterial";
import { rubatoSegnoMemory, type SegnoDay } from "../../state/rubatoSegnoMemory";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";
import { uiLanguage } from "../../rubatoI18n";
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

interface RoomHomeState {
  now: number;
  work: string;
  detail: string;
  count: number | null;
}

// The month and the clock share one local timestamp, including at midnight.
function Calendar({ date, locale }: { date: Date; locale: string }) {
  const first = new Date(date.getFullYear(), date.getMonth(), 1).getDay();
  const days = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow" });
  return (
    <div className="room-calendar room-paper">
      <strong>{date.toLocaleDateString(locale, { month: "long" })}</strong>
      <div>
        {Array.from({ length: 7 }, (_, i) => (
          <b key={i}>
            {weekday.format(new Date(date.getFullYear(), date.getMonth(), 1 - first + i))}
          </b>
        ))}
        {Array.from({ length: days }, (_, i) => (
          <span
            key={i}
            style={i === 0 ? { gridColumnStart: first + 1 } : undefined}
            aria-current={date.getDate() === i + 1 ? "date" : undefined}
          >
            {i + 1}
          </span>
        ))}
      </div>
    </div>
  );
}

function Clock({ date, locale }: { date: Date; locale: string }) {
  const time = date.toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const day = date.toLocaleDateString(locale, { month: "long", day: "numeric", weekday: "long" });
  const minute = date.getMinutes() + date.getSeconds() / 60;
  const sweep = useRef<SVGPathElement>(null);
  // Activity may reveal the clock between ticks. Sync once on reveal, then let
  // the compositor run the second hand without rerendering Room each second.
  useLayoutEffect(() => {
    const animation = sweep.current?.getAnimations?.()[0];
    if (animation) animation.currentTime = Date.now() % 60_000;
  }, []);
  return (
    <div className="room-today room-paper">
      <time dateTime={date.toISOString()} title={`${time} · ${day}`}>
        <span className="sr-only">
          {time} · {day}
        </span>
        <svg viewBox="-60 -60 120 120" aria-hidden="true" fill="currentColor">
          <circle r="60" fill="var(--card)" />
          {Array.from({ length: 60 }, (_, i) => (
            <path
              key={i}
              d="M0 -57v4"
              transform={`rotate(${6 * i})`}
              stroke="currentColor"
              strokeWidth={i % 5 ? 0.78 : 1.35}
              opacity={i % 5 ? 0.6 : 1}
            />
          ))}
          {Array.from({ length: 12 }, (_, i) => (
            <text
              key={i}
              transform={`rotate(${30 * i}) translate(0 -44) rotate(${-30 * i})`}
              textAnchor="middle"
              y="4.6"
            >
              {i || 12}
            </text>
          ))}
          <text className="room-day" y="-18" textAnchor="middle">
            {date.toLocaleDateString(locale, { weekday: "short", day: "numeric" })}
          </text>
          <g stroke="currentColor" strokeLinecap="round">
            <path
              d="M0 0v-28"
              strokeWidth="5.2"
              transform={`rotate(${30 * date.getHours() + minute / 2})`}
            />
            <path d="M0 0v-49" strokeWidth="3.8" transform={`rotate(${minute * 6})`} />
          </g>
          <circle r="3.8" />
          <g fill="var(--primary)">
            <path ref={sweep} className="room-sweep" d="M-.7 14V-58H.7V14Z" />
            <circle r="2.25" />
          </g>
          <circle r=".9" />
        </svg>
      </time>
    </div>
  );
}

function useRecords(room: Room, visible: boolean) {
  const [records, setRecords] = useState<readonly SegnoDay[] | null>();
  const { environmentId, companionId } = room;
  useEffect(() => {
    if (!visible) return;
    return startRoomPoll(30_000, async (signal) => {
      try {
        const result = await rubatoSegnoMemory.memory(environmentId, companionId, signal);
        if (!signal.aborted) setRecords(result.records.slice(0, 3));
      } catch {
        if (!signal.aborted) setRecords((old) => old ?? null);
      }
    });
  }, [environmentId, companionId, visible]);
  return records;
}

function BuiltinWidget({
  name,
  home,
  records,
}: {
  name: CompanionRoomBuiltinWidget;
  home: RoomHomeState;
  records: ReturnType<typeof useRecords>;
}) {
  const t = useMiniAppsCopy();
  const date = new Date(home.now);
  const locale = uiLanguage();
  if (name === "clock") return <Clock date={date} locale={locale} />;
  if (name === "calendar") return <Calendar date={date} locale={locale} />;
  if (name === "records")
    return (
      <div className="room-records room-paper">
        <div>
          <NotebookText size={21} />
          {t("records")}
        </div>
        {records?.length ? (
          records.map(({ date, headline }) => (
            <span key={date} translate="no">
              <time dateTime={date}>
                {new Date(`${date}T12:00:00`).toLocaleDateString(locale, {
                  month: "short",
                  day: "numeric",
                })}
              </time>
              <span className="truncate">{headline || date}</span>
            </span>
          ))
        ) : (
          <small>
            {t(
              records === undefined ? "loading" : records === null ? "recordsFailed" : "noRecords",
            )}
          </small>
        )}
      </div>
    );
  return (
    <div className="room-work room-paper">
      <div>
        <ListChecks size={22} strokeWidth={2.25} />
        {t("tasks")}
        <strong>{home.count ?? "–"}</strong>
      </div>
      <span className="line-clamp-2" translate="no">
        {home.work}
      </span>
      {home.detail && <small>{home.detail}</small>}
    </div>
  );
}

// Media tokens cover one companion home, not one file. Reuse only a signed
// layout URL for this companion, and only on the local asset route.
export function roomPreviewAssetUrl(
  companionId: string,
  layout: CompanionRoomState | undefined,
  value: string,
): string | undefined {
  const parsed = parseRoomWallpaper(value);
  if (parsed?.kind !== "asset" || !layout) return;
  const prefix = roomWallpaperAssetPath(companionId, "");
  for (const url of [
    layout.wallpaperUrl,
    layout.portal?.backgroundUrl,
    layout.portal?.iconUrl,
    layout.chatTheme?.wallpaperUrl,
  ]) {
    if (!url?.startsWith(prefix)) continue;
    const token = new URLSearchParams(url.slice(url.indexOf("?"))).get("__rubato_media");
    if (token) {
      return `${roomWallpaperAssetPath(companionId, parsed.path)}&__rubato_media=${encodeURIComponent(token)}`;
    }
  }
  // A first local image has no signed preview until Save returns the decorated layout.
}

export function useRoomBackground(room: Room, value?: string | null, url?: string | null) {
  const parsed = parseRoomWallpaper(value);
  const src = resolveRoomAssetUrl(
    room.environmentId,
    url || (parsed?.kind === "url" ? parsed.url : undefined),
  );
  const [failed, setFailed] = useState<string>();
  return {
    image: src && src !== failed ? src : undefined,
    css: parsed?.kind === "css" && !themeCssValueFetches(parsed.value) ? parsed.value : undefined,
    fail: () => setFailed(src),
  };
}

interface PortalProps {
  room: Room;
  portal: CompanionRoomPortal | null | undefined;
  apps: readonly CompanionApp[];
  defaultTitle: string;
  height?: number;
  open?: () => void;
}

// The editor and the chat stage use the same portal, including its scoped style and image fallback.
export function RoomPortal({ room, portal, apps, defaultTitle, height = 220, open }: PortalProps) {
  const { image, css, fail } = useRoomBackground(room, portal?.background, portal?.backgroundUrl);
  const { image: iconUrl } = useRoomBackground(room, portal?.icon, portal?.iconUrl);
  const styled = Boolean(image || css);
  const subtitle = portal?.subtitle;
  const preview =
    portal?.showPreview !== false && height >= (subtitle ? 196 : 168) && apps.length > 0;
  const scope = scopePortalCss(portal?.customCss);
  useLayoutEffect(() => adoptRubatoCss(scope), [scope]);
  return (
    <button
      type="button"
      className="room-portal"
      data-rubato-room-portal=""
      data-backdrop={styled || undefined}
      data-compact={height < 156 || undefined}
      style={css ? { background: css } : undefined}
      onClick={open}
      disabled={!open}
    >
      {image && (
        <img className="room-portal-image" alt="" src={image} draggable={false} onError={fail} />
      )}
      {preview && (
        <span className="room-preview">
          {apps.map((app) => (
            <AppTile key={app.id} app={app} environmentId={room.environmentId} />
          ))}
        </span>
      )}
      <span className="room-portal-label flex w-full items-center gap-2">
        {portal?.icon || iconUrl ? (
          <AppTile
            app={{ icon: portal?.icon ?? "home", ...(iconUrl ? { iconUrl } : {}) }}
            environmentId={room.environmentId}
          />
        ) : (
          !preview && !portal && <LayoutGrid aria-hidden size={19} />
        )}
        <span className="mr-auto min-w-0" translate="no">
          <span className="room-portal-title block truncate">{portal?.title || defaultTitle}</span>
          {subtitle && <span className="room-portal-subtitle block truncate">{subtitle}</span>}
        </span>
        <ArrowRight aria-hidden size={19} />
      </span>
    </button>
  );
}

const finishes = {
  original: "",
  mist: "linear-gradient(145deg, var(--card), color-mix(in oklch, var(--info) 44%, var(--card)), var(--card))",
  tide: "linear-gradient(148deg, var(--info), var(--success) 55%, color-mix(in oklab, var(--success) 24%, var(--card)))",
  eclipse:
    "radial-gradient(ellipse at 72% 12%, var(--app-theme-accent), var(--info) 52%, var(--background))",
  plain: "var(--background)",
};

type Shell = ReturnType<typeof useCompanionAppsShell>;
type Sheet = "gallery" | "editDock" | "wallpaper" | "editPortal" | "reset";
function Appearance({
  room,
  portal,
  apps,
  defaultTitle,
  shell,
  close,
  editPortal,
}: PortalProps & { shell: Shell; close: () => void; editPortal: boolean }) {
  const t = useMiniAppsCopy();
  const source = editPortal ? portal?.background : shell.layout?.wallpaper;
  const [background, setBackground] = useState(source ?? "");
  const preset = Object.values(finishes).includes(background);
  const [title, setTitle] = useState(portal?.title ?? "");
  const [icon, setIcon] = useState(portal?.icon ?? "");
  const iconChoices = ["home", "book", "music", "coffee", "map", "star"] as const;
  const [openFirst, setOpenFirst] = useState(shell.layout?.defaultView === "room");
  const [subtitle, setSubtitle] = useState(portal?.subtitle ?? "");
  const [showPreview, setPreview] = useState(portal?.showPreview !== false);
  const [customCss, setCss] = useState(
    (editPortal ? portal?.customCss : shell.layout?.customCss) ?? "",
  );
  const url =
    background === source
      ? editPortal
        ? portal?.backgroundUrl
        : shell.layout?.wallpaperUrl
      : roomPreviewAssetUrl(room.companionId, shell.layout, background);
  const iconUrl = icon === portal?.icon
    ? portal.iconUrl
    : roomPreviewAssetUrl(room.companionId, shell.layout, icon);
  const { css, image, fail } = useRoomBackground(room, background, url);
  const valid =
    !background.trim() ||
    (!!parseRoomWallpaper(background) && (!css || CSS.supports("background", css)));
  const iconSource = parseRoomWallpaper(icon);
  const validIcon =
    !icon.trim() ||
    /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(icon.trim()) ||
    iconSource?.kind === "asset" ||
    iconSource?.kind === "url";
  // The server replaces the entire portal. Keep the user fields but never write signed URLs.
  const draft = { title, subtitle, icon, background, showPreview, customCss };
  const save = async () => {
    if (
      await shell.save(
        editPortal
          ? {
              portal:
                !title && !subtitle && !icon && !background && showPreview && !customCss
                  ? null
                  : draft,
              defaultView: openFirst ? "room" : "chat",
            }
          : { wallpaper: background || null, customCss: customCss || null },
      )
    )
      close();
  };
  return (
    <>
      <div className="room-sheet-content">
        {editPortal ? (
          <div className="room-portal-demo">
            <RoomPortal
              room={room}
              defaultTitle={defaultTitle}
              apps={apps}
              portal={{
                ...draft,
                ...(url ? { backgroundUrl: url } : {}),
                ...(iconUrl ? { iconUrl } : {}),
              }}
            />
          </div>
        ) : (
          <div className="room-wall-demo" style={{ background: css }}>
            {image ? (
              <img src={image} alt="" onError={fail} />
            ) : !css ? (
              <div className="room-prism">
                <div />
              </div>
            ) : null}
          </div>
        )}
        {editPortal && (
          <>
            <label>
              {t("portalTitle")}
              <Input
                nativeInput
                data-portal-title=""
                maxLength={80}
                value={title}
                placeholder={defaultTitle}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              {t("subtitle")}
              <Input
                nativeInput
                data-portal-subtitle=""
                maxLength={120}
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
              />
            </label>
            <div className="room-icon-choices">
              {iconChoices.map((name) => (
                <button
                  key={name}
                  type="button"
                  data-portal-icon={name}
                  aria-label={t(name)}
                  title={t(name)}
                  aria-pressed={icon === name}
                  onClick={() => setIcon(icon === name ? "" : name)}
                >
                  <AppTile app={{ icon: name }} />
                </button>
              ))}
              <Input
                nativeInput
                aria-label={t("icon")}
                maxLength={2048}
                value={iconChoices.some((name) => name === icon) ? "" : icon}
                placeholder={t("iconHint")}
                onChange={(e) => setIcon(e.target.value)}
              />
            </div>
            {!validIcon && (
              <p role="alert" className="text-destructive">
                {t("invalidIcon")}
              </p>
            )}
            <label className="flex items-center justify-between">
              {t("showPreview")}
              <Switch data-show-preview="" checked={showPreview} onCheckedChange={setPreview} />
            </label>
            <label className="flex items-center justify-between">
              {t("openFirst")}
              <Switch checked={openFirst} onCheckedChange={setOpenFirst} />
            </label>
          </>
        )}
        <div className="room-swatches">
          {(Object.keys(finishes) as (keyof typeof finishes)[]).map((key) => (
            <button
              type="button"
              key={key}
              data-finish={key}
              title={t(key)}
              aria-label={t(key)}
              aria-pressed={background === finishes[key]}
              style={{ background: finishes[key] }}
              onClick={() => setBackground(finishes[key])}
            >
              {key === "original" &&
                (editPortal ? (
                  <span>{t(key)}</span>
                ) : (
                  <div className="room-prism">
                    <div />
                  </div>
                ))}
              {background === finishes[key] && <Check size={18} />}
            </button>
          ))}
        </div>
        <Input
          nativeInput
          aria-label={t("background")}
          placeholder={t("imageHint")}
          maxLength={2048}
          value={preset ? "" : background}
          onChange={(e) => setBackground(e.target.value)}
        />
        {!valid && (
          <p role="alert" className="text-destructive">
            {t("invalidBackground")}
          </p>
        )}
        <Collapsible defaultOpen={!!customCss}>
          <CollapsibleTrigger className="group flex items-center gap-1 text-sm text-muted-foreground">
            <ChevronRight size={15} className="group-data-panel-open:rotate-90" />
            {t("customCss")}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <textarea
              className="mt-2 min-h-24 w-full rounded-lg border border-border bg-background p-2 font-mono text-sm"
              aria-label={t("customCss")}
              value={customCss}
              spellCheck={false}
              onChange={(e) => setCss(e.target.value)}
            />
          </CollapsiblePanel>
        </Collapsible>
      </div>
      <div className="room-sheet-actions">
        <Button
          variant="ghost"
          onClick={() => {
            setBackground("");
            setTitle("");
            setSubtitle("");
            setIcon("");
            setOpenFirst(false);
            setPreview(true);
            setCss("");
          }}
        >
          {t("clear")}
        </Button>
        <Button className="ml-auto" variant="outline" onClick={close}>
          {t("cancel")}
        </Button>
        <Button
          data-apply-room=""
          disabled={shell.busy || !valid || (editPortal && !validIcon)}
          onClick={() => void save()}
        >
          {t("apply")}
        </Button>
      </div>
    </>
  );
}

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
// An uncustomized server list contains the installed app shortcuts, not the starter widgets.
// Persist the resulting board as a unit on its first edit; an explicitly empty board stays empty.
export function roomItems(layout: CompanionRoomState | undefined): readonly Item[] {
  const saved = layout?.items ?? [];
  if (layout?.itemsCustomized || saved.some((i) => i.kind !== "app")) return saved;
  return [
    ...DEFAULT_ROOM_BUILTIN_ITEMS,
    ...saved.map((item, i) => ({ ...item, x: 6 + (i % 6), y: 2 + Math.floor(i / 6), w: 1, h: 1 })),
  ];
}

export function moveRoomItem(items: readonly Item[], next: Item, cols: number) {
  const prev = items.find((i) => i.id === next.id)!;
  // Prefer swapping over pushing the last tile off screen. A larger footprint may
  // displace several tiles, in which case arrange fills the open cells in order.
  const others = items
    .filter((i) => i.id !== next.id)
    .map((i) => {
      if (i.x === next.x && i.y === next.y && i.w === prev.w && i.h === prev.h)
        return { ...i, x: prev.x, y: prev.y };
      return i;
    });
  const placed = arrange([next, ...others], cols);
  const byId = new Map(placed.map((i) => [i.id, i]));
  // Never reorder iframe nodes: moving a node reloads its live document.
  return items.map((i) => byId.get(i.id)!);
}

function boardDimensions(width: number, height: number, items: readonly Item[]) {
  // Preserve the larger footprint of hand-arranged legacy eight-column boards.
  if (items.length && items.every((i) => i.kind !== "builtin" && i.x + i.w <= 8)) {
    const cols = clamp(Math.floor((width - 48) / 80), 2, 8);
    const boardWidth = clamp(width - 48, 0, 1040);
    return { cols, boardWidth, gap: 20, stepX: (boardWidth + 20) / cols, stepY: 124 };
  }
  const cols = width >= 760 ? 12 : width >= 390 ? 6 : 4;
  const gap = cols === 12 ? 20 : 14;
  const available = Math.max(0, width - 48);
  const side =
    cols === 12 ? clamp((height - 188) / 2, 148, 202) : clamp((height - 194) / 3, 136, 192);
  const boardWidth = Math.min(available, ((side + gap) * cols) / 3 - gap);
  const stepX = (boardWidth + gap) / cols;
  const stepY = clamp(1.5 * stepX, 78, 114);
  return { cols, gap, boardWidth, stepX, stepY };
}

// A press is separate from a drag: scrolling, losing the pointer, or releasing
// before the threshold must leave both the layout and the launch action alone.
function hold(event: globalThis.PointerEvent, fire: () => void) {
  if (!event.isPrimary || event.button !== 0) return;
  const view = event.view ?? window;
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = window.setTimeout(() => {
    stop();
    fire();
  }, 460);
  controller.signal.addEventListener("abort", () => window.clearTimeout(timer));
  const options = { capture: true, signal: controller.signal };
  for (const name of ["pointerup", "pointercancel", "blur"])
    view.addEventListener(name, stop, options);
  view.addEventListener(
    "pointermove",
    (e) => {
      if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) > 7) stop();
    },
    options,
  );
  return stop;
}

function fit(b: Box, width: number, height: number) {
  const w = clamp(b.w, 310, width),
    h = clamp(b.h, 190, height);
  return { w, h, x: clamp(b.x, 0, width - w), y: clamp(b.y, 0, height - h) };
}
const edges = ["n", "e", "s", "w", "ne", "se", "sw", "nw"];
export function RoomDesktop({
  room,
  home,
  portalTitle,
  portalApps,
  shell,
  windows,
  setWindows,
  threadId,
  chat,
  open,
}: {
  room: Room;
  home: RoomHomeState;
  portalTitle?: string;
  portalApps?: readonly CompanionApp[];
  shell: Shell;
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
  const [sheet, setSheet] = useState<Sheet>();
  const [preview, setPreview] = useState<{ item: Item; items: Item[] }>();
  const [pending, setPending] = useState<Item[]>();
  const cancelPress = useRef<(() => void) | undefined>(undefined);
  const grid = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLElement>(null);
  const [dockDrop, setDockDrop] = useState<number>();

  const [reload, setReload] = useState<Record<string, number>>({});
  const [customDock, setCustomDock] = useState(false);
  const [stopped, setStopped] = useState<string[]>([]);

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
  const {
    image: wallpaperImageUrl,
    css: wallpaperCss,
    fail,
  } = useRoomBackground(room, layout?.wallpaper, layout?.wallpaperUrl);
  const showWallpaperImg = !custom && wallpaperImageUrl;
  const showWallpaperCss = !custom && wallpaperCss;
  const scopedCustomCss = scopeRoomCss(layout?.customCss);
  useLayoutEffect(() => adoptRubatoCss(scopedCustomCss), [scopedCustomCss]);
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
  const original = roomItems(layout);
  const { cols, gap, boardWidth, stepX, stepY } = boardDimensions(width, size.height, original);
  const items = arrange(pending ?? original, cols);
  const records = useRecords(
    room,
    !custom &&
      (sheet === "gallery" || items.some((i) => i.kind === "builtin" && i.appId === "records")),
  );
  const beginEdit = () => {
    if (!layout || custom || !root.current?.isConnected) return;
    showDrawer(false);
    setMenu(null);
    edit(true);
  };
  const done = () => {
    edit(false);
    setSheet(undefined);
  };
  useEffect(() => {
    if (custom) done();
  }, [custom?.id]);
  useLayoutEffect(() => () => cancelPress.current?.(), []);
  useEffect(() => {
    if (!editing || sheet) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !root.current?.hasAttribute("data-dragging")
      )
        done();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [editing, sheet]);
  function press(e: PointerEvent) {
    if (
      editing ||
      !layout ||
      (e.target as Element).closest("button:not(.room-launch,.room-widget-open)")
    )
      return;
    cancelPress.current?.();
    const tile = (e.target as Element).closest<HTMLElement>("[data-item]");
    const item = items.find((i) => i.id === tile?.dataset.item);
    cancelPress.current = hold(e.nativeEvent, () => {
      beginEdit();
      if (tile?.isConnected && item) moveItem(e, item, false, tile);
    });
  }
  // Pointer events inside an iframe don't bubble to the board. Local documents
  // stay interactive; a cross-origin live preview opens its app on a short tap.
  function bindWidget(event: React.SyntheticEvent<HTMLDivElement>) {
    const frame = event.target;
    if (!(frame instanceof HTMLIFrameElement)) return;
    const doc = frame.contentDocument;
    frame.toggleAttribute("data-external", !doc);
    doc?.addEventListener(
      "pointerdown",
      (e) => {
        cancelPress.current?.();
        cancelPress.current = hold(e, () => {
          beginEdit();
          doc.addEventListener(
            "click",
            (click) => {
              if (frame.closest("[inert]")) {
                click.stopImmediatePropagation();
                click.preventDefault();
              }
            },
            { once: true, capture: true },
          );
        });
      },
      true,
    );
  }
  async function commit(next: Item[], focusId?: string) {
    if (busy) return;
    setPending(next);
    const success = await save({ items: next });
    setPending(undefined);
    if (!success) return;
    setSheet(undefined);
    if (focusId)
      requestAnimationFrame(() => {
        grid.current
          ?.querySelector<HTMLElement>(`[data-item="${CSS.escape(focusId)}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
  }
  function pinAt(id: string, index: number) {
    const next = pinned.filter((a) => a !== id);
    next.splice(index, 0, id);
    if (next.some((a, i) => pinned[i] !== a)) void save({ dock: next });
  }
  function dockIndex(id: string, x: number, y: number) {
    const rect = dock.current?.getBoundingClientRect();
    if (
      !rect ||
      y < rect.top - 12 ||
      y > rect.bottom + 12 ||
      x < rect.left - 10 ||
      x > rect.right + 10
    )
      return;
    const peers = Array.from(dock.current!.querySelectorAll<HTMLElement>("[data-pin]")).filter(
      (a) => a.dataset.pin !== id,
    );
    const index = peers.findIndex((a) => {
      const box = a.getBoundingClientRect();
      return x < box.left + box.width / 2;
    });
    return index < 0 ? peers.length : index;
  }
  function reorder(e: PointerEvent, id: string) {
    if (!editing) {
      press(e);
      return;
    }
    if (busy || (e.target as Element).closest("[data-remove]")) return;
    let index: number | undefined;
    const dot = e.currentTarget.querySelector<HTMLElement>(".room-tile");
    gesture(
      e,
      (dx, dy) => {
        index = dockIndex(id, e.clientX + dx, e.clientY + dy);
        if (dot) dot.style.translate = `${dx}px ${clamp(dy, -8, 8)}px`;
        setDockDrop(index);
      },
      (cancel) => {
        setDockDrop(undefined);
        dot?.style.removeProperty("translate");
        if (!cancel && index !== undefined) pinAt(id, index);
      },
    );
  }
  const launch = (id: string, mode?: AppOpenMode) => {
    done();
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
    capture?: HTMLElement,
  ) {
    if (e.button !== 0 || !e.isPrimary) return;
    const el = capture ?? (e.currentTarget as HTMLElement),
      canvas = root.current!;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // The pointer can disappear while a long press waits to enter edit mode.
      return;
    }
    canvas.dataset.dragging = "";
    el.onpointermove = (ev) => {
      if (ev.pointerId === e.pointerId) update(ev.clientX - e.clientX, ev.clientY - e.clientY);
    };
    const cancel = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    window.addEventListener("keydown", cancel);
    el.onlostpointercapture =
      el.onpointerup =
      el.onpointercancel =
        (ev) => {
          if (ev.pointerId !== e.pointerId) return;
          window.removeEventListener("keydown", cancel);
          delete canvas.dataset.dragging;
          el.onpointermove = el.onpointerup = el.onpointercancel = el.onlostpointercapture = null;
          finish?.(ev.type !== "pointerup");
        };
  }
  function adjust(item: Item, x: number, y: number, resize: boolean) {
    return resize
      ? { ...item, w: clamp(item.w + x, 1, cols - item.x), h: clamp(item.h + y, 1, 8) }
      : { ...item, x: clamp(item.x + x, 0, cols - item.w), y: clamp(item.y + y, 0, 100) };
  }
  function moveItem(e: PointerEvent, item: Item, resize = false, held?: HTMLElement) {
    if ((!editing && !held) || busy) return;
    e.stopPropagation();
    const tile = held ?? (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-item]")!;
    const face = tile.querySelector<HTMLElement>(".room-item-face")!;
    let next = item;
    let index: number | undefined;
    const scroller = grid.current!.parentElement!;
    const start = scroller.scrollTop;
    gesture(
      e,
      (dx, dy) => {
        index =
          item.kind === "app" ? dockIndex(item.appId, e.clientX + dx, e.clientY + dy) : undefined;
        setDockDrop(index);
        const x = Math.round(dx / stepX),
          y = Math.round((dy + scroller.scrollTop - start) / stepY);
        const changed = adjust(item, x, y, resize);
        // Follow the pointer continuously. Only grid crossings recompute peer positions.
        if (!resize) {
          face.style.translate = `${dx - (changed.x - item.x) * stepX}px ${dy + scroller.scrollTop - start - (changed.y - item.y) * stepY}px`;
        }
        if (
          next !== item &&
          changed.x === next.x &&
          changed.y === next.y &&
          changed.w === next.w &&
          changed.h === next.h
        )
          return;
        next = changed;
        setPreview({ item: next, items: moveRoomItem(items, next, cols) });
        if (index === undefined) {
          const bounds = scroller.getBoundingClientRect();
          if (e.clientY + dy > bounds.bottom - 72) scroller.scrollTop += 14;
          if (e.clientY + dy < bounds.top + 68) scroller.scrollTop -= 14;
        }
      },
      (cancel) => {
        face.style.removeProperty("translate");
        setPreview(undefined);
        setDockDrop(undefined);
        if (cancel) return;
        if (index !== undefined) {
          pinAt(item.appId, index);
          return;
        }
        if (next.x === item.x && next.y === item.y && next.w === item.w && next.h === item.h)
          return;
        void commit(moveRoomItem(items, next, cols), item.id);
      },
      held,
    );
  }
  function icon(app: CompanionApp, label: boolean, title?: string) {
    return (
      <button
        type="button"
        className="room-launch"
        title={app.name}
        aria-label={app.name}
        data-launch={app.id}
        onClick={() => !editing && launch(app.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (!editing) setMenu({ app, anchor: e.currentTarget });
        }}
      >
        <AppTile app={app} lit={running(app)} environmentId={room.environmentId} />
        {label && (
          <span translate="no" className="max-w-full truncate text-[13px] font-medium">
            {title ?? app.name}
          </span>
        )}
      </button>
    );
  }
  useEffect(() => {
    if (!drawer) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) showDrawer(false);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [drawer]);
  function requestApp() {
    if (!threadId) return;
    showDrawer(false);
    chat();
    appendComposerDraft(room.environmentId, threadId, t("createPrompt"));
  }
  const target = menu?.app;
  const pinIndex = layout && target ? layout.dock.indexOf(target.id) : -1;

  function place(kind: Item["kind"], appId: string) {
    const builtin = kind === "builtin" && isBuiltinRoomWidget(appId) ? appId : undefined;
    const base = DEFAULT_ROOM_BUILTIN_ITEMS.find((i) => i.builtin === builtin);
    const tile: Item = {
      kind,
      appId,
      id: `${kind}-${Date.now()}`,
      x: 0,
      y: 0,
      ...(base && builtin
        ? { builtin, w: base.w, h: base.h }
        : kind === "widget"
          ? widgetFootprint(items.filter((i) => i.kind === "widget").length, cols)
          : { w: 1, h: 1 }),
    };
    void commit(arrange([...items, tile], cols), tile.id);
    showDrawer(false);
  }
  const front = Math.max(0, ...windows.filter((w) => !w.hidden).map((w) => w.z));
  return (
    <section
      ref={root}
      data-rubato-apps-canvas=""
      data-default-wallpaper={(!custom && !showWallpaperImg && !showWallpaperCss) || undefined}
      aria-label={t("room")}
      className="room-canvas flex flex-col overflow-hidden text-foreground [-webkit-app-region:no-drag]"
    >
      {showWallpaperImg ? (
        <img
          data-rubato-room-wallpaper="image"
          src={wallpaperImageUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="room-wallpaper-img"
          onError={fail}
        />
      ) : showWallpaperCss ? (
        <div
          data-rubato-room-wallpaper="css"
          aria-hidden="true"
          className="room-wallpaper-css"
          style={{ background: wallpaperCss }}
        />
      ) : !custom ? (
        <div className="room-prism" aria-hidden="true">
          <div />
        </div>
      ) : null}
      {custom ? (
        frame(custom)
      ) : (
        <>
          <div
            className="room-scroll flex-1 overflow-auto"
            onPointerDown={press}
            onContextMenu={(e) => {
              if (!e.defaultPrevented) {
                e.preventDefault();
                beginEdit();
              }
            }}
          >
            {shell.failed && (
              <Button className="mx-auto" variant="outline" onClick={shell.refresh}>
                {t("loadFailed")} {t("retry")}
              </Button>
            )}
            <div
              ref={grid}
              className="room-grid"
              data-edit={editing || undefined}
              style={{
                width: boardWidth,
                marginInlineStart: Math.max(
                  0,
                  Math.min(width * 0.1 - 24, (width - boardWidth - 48) / 2),
                ),
                gap,
                gridAutoRows: stepY - gap,
                gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`,
              }}
            >
              {(preview?.items ?? items).map((item) => {
                const builtin =
                  item.kind === "builtin" && isBuiltinRoomWidget(item.appId) ? item.appId : null;
                const app = builtin ? null : appFor(item.appId);
                if (!app && !builtin) return null;
                const widget = item.kind !== "app";
                const label = item.title || (builtin ? t(builtin) : app!.name);
                const keyboardMove = (e: React.KeyboardEvent, resize = false) => {
                  const x = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
                  const y = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
                  if (!editing || (!x && !y)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  void commit(moveRoomItem(items, adjust(item, x, y, resize), cols), item.id);
                };
                return (
                  <div
                    key={item.id}
                    data-item={item.id}
                    data-kind={item.kind}
                    data-lift={preview?.item.id === item.id || undefined}
                    className={widget ? "room-widget" : "room-shortcut"}
                    style={{
                      gridColumn: `${item.x + 1} / span ${item.w}`,
                      gridRow: `${item.y + 1} / span ${item.h}`,
                    }}
                    onPointerDown={(e) => moveItem(e, item)}
                    onContextMenu={(e) => {
                      if (e.defaultPrevented || editing || !app) return;
                      e.preventDefault();
                      setMenu({
                        app,
                        anchor: e.currentTarget,
                        ...(widget ? { widget: item.id } : {}),
                      });
                    }}
                  >
                    <div
                      className="room-item-face"
                      inert={editing}
                      onLoadCapture={widget && app ? bindWidget : undefined}
                    >
                      {builtin ? (
                        <BuiltinWidget name={builtin} home={home} records={records} />
                      ) : (
                        app &&
                        (widget && !stopped.includes(app.id)
                          ? frame(app, true)
                          : icon(app, true, item.title))
                      )}
                      {widget && app && (
                        <button
                          type="button"
                          className="room-widget-open"
                          aria-label={app.name}
                          onClick={() => !editing && launch(app.id)}
                        />
                      )}
                    </div>
                    {editing && (
                      <>
                        <button
                          type="button"
                          className="room-move"
                          aria-label={`${label} · ${t("move")}`}
                          onKeyDown={(e) => keyboardMove(e)}
                        />
                        <button
                          type="button"
                          data-remove=""
                          aria-label={t(widget ? "hideWidget" : "hideIcon")}
                          title={label}
                          disabled={busy}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => void commit(original.filter((a) => a.id !== item.id))}
                        >
                          <Minus size={16} strokeWidth={2.8} />
                        </button>
                        {widget && (
                          <button
                            type="button"
                            aria-label={t("resize")}
                            className="room-resize"
                            onKeyDown={(e) => keyboardMove(e, true)}
                            onPointerDown={(e) => moveItem(e, item, true)}
                          >
                            <span />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          {layout && (
            <div className="room-arrange" data-edit={editing || undefined}>
              {editing && (
                <div className="room-tools dropdown-glass">
                  {(
                    [
                      ["gallery", "add", Plus],
                      ["wallpaper", "wallpaper", ImageIcon],
                      ["editPortal", "editPortal", PanelsTopLeft],
                      ["editDock", "editDock", Dock],
                    ] as const
                  ).map(([id, key, Icon]) => (
                    <Button
                      key={id}
                      variant="ghost"
                      size="sm"
                      data-room-tool={id}
                      title={t(key)}
                      aria-label={t(key)}
                      onClick={() => setSheet(id)}
                    >
                      <Icon />
                      <span>{t(key)}</span>
                    </Button>
                  ))}
                  {layout.canUndo && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      data-room-tool="undo"
                      size="icon-sm"
                      aria-label={t("undo")}
                      title={t("undo")}
                      onClick={() => void shell.change("undo_shell", {})}
                    >
                      <Undo2 />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    data-room-tool="reset"
                    size="icon-sm"
                    aria-label={t("reset")}
                    title={t("reset")}
                    onClick={() => setSheet("reset")}
                  >
                    <RotateCcw />
                  </Button>
                </div>
              )}
              <Button
                data-room-edit=""
                size="sm"
                variant={editing ? "default" : "outline"}
                title={t(editing ? "done" : "edit")}
                aria-label={t(editing ? "done" : "edit")}
                onClick={editing ? done : beginEdit}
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
            </div>
          )}
          {sheet && layout && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) setSheet(undefined);
              }}
            >
              <DialogPopup
                className="room-sheet"
                data-room-sheet={sheet}
                bottomStickOnMobile={false}
              >
                <DialogTitle className="room-sheet-title">{t(sheet)}</DialogTitle>
                {(sheet === "gallery" || sheet === "editDock") && (
                  <div className="room-sheet-content">
                    {sheet === "gallery" && (
                      <div className="room-gallery">
                        {COMPANION_ROOM_BUILTIN_WIDGETS.map((name) => (
                          <button
                            key={name}
                            type="button"
                            disabled={busy}
                            data-add-builtin={name}
                            onClick={() => place("builtin", name)}
                          >
                            <div className="room-sample">
                              <BuiltinWidget name={name} home={home} records={records} />
                            </div>
                            <span>
                              {t(name)}
                              <Plus size={16} />
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    {apps.length > 0 && sheet === "gallery" && (
                      <h3 className="font-semibold">{t("title")}</h3>
                    )}
                    {sheet === "editDock" && !apps.length && (
                      <p className="text-muted-foreground">{t("emptyDrawer")}</p>
                    )}
                    {(sheet === "gallery"
                      ? apps
                      : [
                          ...pinned.map(appFor).filter((app): app is CompanionApp => !!app),
                          ...apps.filter((app) => !pinned.includes(app.id)),
                        ]
                    ).map((app) => {
                      const index = pinned.indexOf(app.id);
                      return (
                        <div className="room-choice" key={app.id} data-choice={app.id}>
                          <AppTile app={app} environmentId={room.environmentId} />
                          <span className="mr-auto truncate" translate="no">
                            {app.name}
                          </span>
                          {sheet === "gallery" ? (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                data-add-icon=""
                                onClick={() => place("app", app.id)}
                              >
                                <Plus />
                                {t("icon")}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                data-add-live=""
                                onClick={() => place("widget", app.id)}
                              >
                                <Plus />
                                {t("live")}
                              </Button>
                            </>
                          ) : index < 0 ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => pinAt(app.id, pinned.length)}
                            >
                              {t("dock")}
                            </Button>
                          ) : (
                            <>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                disabled={busy || !index}
                                title={t("back")}
                                aria-label={t("back")}
                                onClick={() => pinAt(app.id, index - 1)}
                              >
                                <ArrowUp />
                              </Button>
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                disabled={busy || index === pinned.length - 1}
                                title={t("next")}
                                aria-label={t("next")}
                                onClick={() => pinAt(app.id, index + 1)}
                              >
                                <ArrowDown />
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() =>
                                  void save({ dock: pinned.filter((id) => id !== app.id) })
                                }
                              >
                                {t("undock")}
                              </Button>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {(sheet === "wallpaper" || sheet === "editPortal") && (
                  <Appearance
                    key={sheet}
                    room={room}
                    shell={shell}
                    editPortal={sheet === "editPortal"}
                    portal={layout.portal}
                    defaultTitle={portalTitle ?? t("room")}
                    apps={portalApps ?? apps.slice(0, 4)}
                    close={() => setSheet(undefined)}
                  />
                )}
                {sheet === "reset" && (
                  <>
                    <div className="room-sheet-content">
                      <p>{t("resetConfirm")}</p>
                    </div>
                    <div className="room-sheet-actions justify-end">
                      <Button variant="outline" onClick={() => setSheet(undefined)}>
                        {t("cancel")}
                      </Button>
                      <Button
                        data-room-defaults=""
                        disabled={busy}
                        onClick={async () => {
                          if (
                            await save({
                              items: null,
                              dock: null,
                              wallpaper: null,
                              customCss: null,
                              portal: null,
                              shellAppId: null,
                              defaultView: null,
                            })
                          )
                            setSheet(undefined);
                        }}
                      >
                        {t("reset")}
                      </Button>
                    </div>
                  </>
                )}
                {shell.error && (
                  <p role="alert" className="p-3 text-sm text-destructive">
                    {t("roomFailed")}
                  </p>
                )}
              </DialogPopup>
            </Dialog>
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
          <Activity key={win.id} mode={win.hidden || editing ? "hidden" : "visible"}>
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
          className="absolute inset-0 flex items-end justify-center pb-32"
          style={{ zIndex: front + 1 }}
          onClick={() => showDrawer(false)}
        >
          <div
            className="room-library dropdown-glass grid max-h-full w-[min(92%,480px)] grid-cols-3 gap-5 overflow-auto rounded-3xl bg-card/85 p-5"
            role="group"
            aria-label={t("drawer")}
            onClick={(e) => e.stopPropagation()}
          >
            {!apps.length && (
              <span className="col-span-full text-center text-sm text-muted-foreground">
                {t(shell.failed ? "loadFailed" : layout ? "emptyDrawer" : "loading")}
              </span>
            )}
            {apps.map((a) => (
              <div key={a.id} onPointerDown={press}>
                {icon(a, true)}
              </div>
            ))}
          </div>
        </div>
      )}
      {showDock && (
        <nav
          ref={dock}
          className="room-dock dropdown-glass"
          data-edit={editing || undefined}
          data-drop={dockDrop}
          data-populated={apps.length > 0 || undefined}
          style={{ zIndex: front + 2 }}
        >
          <Button
            variant="ghost"
            size="icon"
            data-room-chat=""
            aria-label={t("returnChat")}
            title={t("returnChat")}
            onClick={() => {
              showDrawer(false);
              done();
              chat();
            }}
          >
            <span aria-hidden className="room-tile room-message">
              <svg viewBox="0 0 40 40" fill="currentColor">
                <path d="M20 3C9.5 3 1 10 1 19c0 5.6 3 10 8 13 0 2-1.5 4.8-3.5 6.1 4 .1 7.4-1.2 10.1-3.6 1.3.3 3 .5 4.4.5 10.5 0 19-7.1 19-16S30.5 3 20 3Z" />
              </svg>
            </span>
          </Button>
          {pinned.map((id, index) => {
            const app = appFor(id);
            return app ? (
              <div
                key={id}
                data-pin={id}
                data-insert={index === dockDrop || undefined}
                onPointerDown={(e) => reorder(e, id)}
              >
                {icon(app, false)}
                {editing && (
                  <button
                    type="button"
                    data-remove=""
                    title={t("undock")}
                    disabled={busy}
                    aria-label={`${app.name} · ${t("undock")}`}
                    onClick={() => void save({ dock: pinned.filter((a) => a !== id) })}
                  >
                    <Minus size={15} />
                  </button>
                )}
              </div>
            ) : null;
          })}
          {apps.length > 0 && <span aria-hidden className="room-divider" />}
          {!editing &&
            extras.map((app) => (
              <div key={app.id} onPointerDown={press}>
                {icon(app, false)}
              </div>
            ))}
          {threadId && (
            <Button
              variant="ghost"
              size="icon"
              data-room-create=""
              aria-label={t(editing ? "add" : "create")}
              title={t(editing ? "add" : "create")}
              onClick={editing ? () => setSheet("gallery") : requestApp}
            >
              <span aria-hidden className="room-tile room-add">
                <Plus strokeWidth={2.1} />
              </span>
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            data-room-drawer=""
            aria-label={t(editing ? "editDock" : "drawer")}
            title={t(editing ? "editDock" : "drawer")}
            aria-expanded={drawer}
            onClick={() => (editing ? setSheet("editDock") : showDrawer(!drawer))}
          >
            <span aria-hidden className="room-tile room-drawer-icon">
              <svg viewBox="0 0 32 32" fill="currentColor">
                <rect x="1" y="1" width="14" height="14" rx="4" />
                <rect x="17" y="1" width="14" height="14" rx="4" />
                <rect x="1" y="17" width="14" height="14" rx="4" />
                {[17, 25].map((x) =>
                  [17, 25].map((y) => (
                    <rect key={`${x}-${y}`} x={x} y={y} width="6" height="6" rx="1.8" />
                  )),
                )}
              </svg>
            </span>
          </Button>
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
              <MenuItem onClick={() => place("app", target.id)}>{t("place")}</MenuItem>
            )}
            <MenuItem data-add-widget="" onClick={() => place("widget", target.id)}>
              {t("widget")}
            </MenuItem>
            {menu.widget && (
              <MenuItem
                onClick={() => void save({ items: original.filter((a) => a.id !== menu.widget) })}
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
            {pinIndex > 0 && (
              <MenuItem onClick={() => pinAt(target.id, pinIndex - 1)}>{t("back")}</MenuItem>
            )}
            {pinIndex >= 0 && pinIndex < layout.dock.length - 1 && (
              <MenuItem onClick={() => pinAt(target.id, pinIndex + 1)}>{t("next")}</MenuItem>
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
