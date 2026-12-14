// Segno's space: its conversation on the left, Segno on the right (companion-edits.mjs wraps the
// chat of Segno's thread in this), and at the far right the side panel with what Segno keeps —
// status board, questions, memory, records (RubatoSegnoPanel.tsx) — which the person can close. The stage carries the task panel — the work Segno handed to
// leads, running or finished until the person closes it, and the replies to other people that wait
// for the person — and Segno's art.
// Everything reads the theme's own colors; the space is see-through to the window material where
// the app has one (RubatoSegnoSpace.css), and the chat, the composer and the panel stay opaque.
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, CheckIcon, ChevronRightIcon, CircleAlertIcon, ImageIcon, ImageOffIcon, NotebookTextIcon, PlayIcon, SearchIcon, XIcon } from "lucide-react";
import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import {
  rubatoCompanion,
  useReadyEnvironmentId,
  useRubatoCompanion,
  useUiText,
  type SegnoFinished,
  type SegnoHeldMessage,
  type SegnoLead,
  type SegnoPanel,
  type SegnoStageState,
} from "../../state/rubatoCompanion";
import {
  moveThreadToCompanion,
  promoteCompanionThread,
  useCompanionThreadPlacements,
} from "../../state/rubatoSidebarCompanionWork";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { useSidebar } from "../ui/sidebar";
import { RubatoSegnoPanel, useSegnoPanelOpen } from "./RubatoSegnoPanel";
import "./RubatoSegnoSpace.css";

/** How often the panel looks again; the engine rewrites it within seconds of a change. */
const PANEL_POLL_MS = 3_000;
const ILLUSTRATION_KEY = "rubato:companion-room-illustration";

/** Keep the large room art separate from the companion's profile picture and records. */
export function useRoomIllustration() {
  const [visible, setVisible] = useState(() => {
    try {
      return window.localStorage.getItem(ILLUSTRATION_KEY) !== "hidden";
    } catch {
      return true;
    }
  });
  const toggle = () => {
    const next = !visible;
    setVisible(next);
    try {
      window.localStorage.setItem(ILLUSTRATION_KEY, next ? "visible" : "hidden");
    } catch {
      // The control still works in this room without local storage.
    }
  };
  return [visible, toggle] as const;
}

const EMPTY: SegnoPanel = { leads: [], finished: [], dismissed: [], held: [] };
/** The last panel the server gave, so coming back to the space starts from it, not from nothing. */
const lastPanels = new Map<string, SegnoPanel>();
const CompanionSpace = createContext({ id: "segno", title: "Segno" });
const CompanionOverlayHostContext = createContext<HTMLDivElement | null>(null);

/**
 * The root element of a companion's space (covering chat, stage and records panel).
 * Attachment and HTML overlays mount into it via a portal so they float over the right side
 * without squeezing the chat column or colliding with the character stage.
 */
export function useCompanionOverlayHost(): HTMLDivElement | null {
  return useContext(CompanionOverlayHostContext);
}

/** `known` is false until the server has answered once; Segno's face waits for it. */
function usePanel(environmentId: ReturnType<typeof useReadyEnvironmentId>, companionId: string) {
  const key = `${environmentId}:${companionId}`;
  const [panel, setPanel] = useState<SegnoPanel | null>(() => lastPanels.get(key) ?? null);
  const refresh = useCallback(async () => {
    if (environmentId === null) return;
    try {
      const next = await rubatoCompanion.panel(environmentId, companionId);
      lastPanels.set(key, next);
      setPanel(next);
    } catch {
      // A server without the route shows nothing.
    }
  }, [environmentId, companionId, key]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), PANEL_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);
  return { panel: panel ?? EMPTY, known: panel !== null, refresh };
}

/** The quiet hours: with nothing running, Segno sleeps between these local hours. */
export const NIGHT_HOURS = { from: 1, to: 7 } as const;

/**
 * Segno's expression from what it follows: something waits for the person (a held reply, a lead
 * that asked), a lead runs, the quiet hours with nothing running, or resting.
 */
export function stageStateOf(panel: SegnoPanel, now: Date): SegnoStageState {
  if (panel.held.length > 0 || panel.leads.some((lead) => lead.state === "asked")) return "waiting";
  if (panel.leads.some((lead) => lead.state === "running")) return "working";
  const hour = now.getHours();
  if (hour >= NIGHT_HOURS.from && hour < NIGHT_HOURS.to) return "night";
  return "idle";
}

// Each expression loads once per app session, when it is first needed.
const artCaches = new Map<string, Map<SegnoStageState, string>>();
function useSegnoArt(
  environmentId: ReturnType<typeof useReadyEnvironmentId>,
  state: SegnoStageState | null,
  companionId: string,
) {
  const key = `${environmentId}:${companionId}`;
  if (!artCaches.has(key)) artCaches.set(key, new Map());
  const artCache = artCaches.get(key)!;
  const [loaded, setLoaded] = useState(() => ({ key, art: new Map(artCache) }));
  useEffect(() => {
    if (state === null || artCache.has(state) || environmentId === null) return;
    let live = true;
    void rubatoCompanion
      .art(environmentId, state, companionId)
      .then(({ art }) => {
        artCache.set(state, art.url);
        if (live) setLoaded({ key, art: new Map(artCache) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [environmentId, state, companionId, artCache, key]);
  // A reused room must drop the other companion's loaded images in this render,
  // not after an effect or a failed request for its own absent artwork.
  return loaded.key === key ? loaded.art : new Map(artCache);
}

/**
 * The expressions stacked in one place; only the current one shows. A change of state cross-fades
 * once (RubatoSegnoSpace.css); nothing moves in between. Until the new picture has loaded, the one
 * before stays; before the first state is known, none shows. The box the pictures fill is sized by
 * the stage (segnoStageLayout); each picture reports its proportions once it loads.
 */
function SegnoArt({
  art,
  state,
  onAspect,
}: {
  art: ReadonlyMap<SegnoStageState, string>;
  state: SegnoStageState | null;
  onAspect: (aspect: number) => void;
}) {
  const lastShown = useRef<SegnoStageState | null>(null);
  const shown = state !== null && art.has(state) ? state : lastShown.current;
  useEffect(() => {
    if (state !== null && art.has(state)) lastShown.current = state;
  }, [art, state]);
  return (
    <>
      {[...art].map(([key, url]) => (
        <img
          key={key}
          src={url}
          alt=""
          aria-hidden="true"
          draggable={false}
          data-rubato-segno-art={key}
          data-shown={key === shown ? "" : undefined}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (naturalWidth > 0 && naturalHeight > 0) onAspect(naturalWidth / naturalHeight);
          }}
          className="rubato-segno-art pointer-events-none absolute inset-0 h-full w-full select-none object-contain object-right-bottom"
        />
      ))}
    </>
  );
}
/** How long ago, in the unit a person would say it; null under a minute. */
export function elapsed(fromMs: number, nowMs: number): { n: number; unit: "min" | "hr" | "day" } | null {
  const minutes = Math.floor(Math.max(0, nowMs - fromMs) / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return { n: minutes, unit: "min" };
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? { n: hours, unit: "hr" } : { n: Math.floor(hours / 24), unit: "day" };
}

// Each status is one phrase with its time in it, so Korean can put the time first ("12분째 작업
// 중", "4분 전 완료"); rubatoI18n.ko.json holds one template per phrase and unit.
const WORKING = { now: "Just started", min: "Working for {0} min", hr: "Working for {0} hr", day: "Working for {0} days" };
const ENDED: Record<SegnoFinished["outcome"], { now: string; min: string; hr: string; day: string }> = {
  completed: { now: "Done just now", min: "Done {0} min ago", hr: "Done {0} hr ago", day: "Done {0} days ago" },
  failed: { now: "Failed just now", min: "Failed {0} min ago", hr: "Failed {0} hr ago", day: "Failed {0} days ago" },
  stopped: { now: "Stopped just now", min: "Stopped {0} min ago", hr: "Stopped {0} hr ago", day: "Stopped {0} days ago" },
  lost: { now: "Cut off just now", min: "Cut off {0} min ago", hr: "Cut off {0} hr ago", day: "Cut off {0} days ago" },
};
const phrase = (words: { now: string; min: string; hr: string; day: string }, fromMs: number, nowMs: number) => {
  const span = elapsed(fromMs, nowMs);
  return span === null ? words.now : words[span.unit].replace("{0}", String(span.n));
};

const RELATIVE_AGO = { now: "Just now", min: "{0} min ago", hr: "{0} hr ago", day: "{0} days ago" };
const DURATION = { now: "Under 1 min", min: "Took {0} min", hr: "Took {0} hr", day: "Took {0} days" };
const pad2 = (value: number) => String(value).padStart(2, "0");

/** 24-hour local clock time ("14:31"). */
export function clockTime(ms: number): string {
  const date = new Date(ms);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Full local timestamp ("2026-12-04 14:31") for tooltips. */
export function fullTimestamp(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${clockTime(ms)}`;
}

/** Compact completion date + clock label ("Today 14:31", "Yesterday 11:38", or "12/02 14:46"). */
export function endedClockLabel(atMs: number, nowMs: number): { readonly text: string; readonly raw: boolean } {
  const at = new Date(atMs);
  const now = new Date(nowMs);
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  const hhmm = clockTime(atMs);
  if (dayDiff === 0) return { text: `Today ${hhmm}`, raw: false };
  if (dayDiff === 1) return { text: `Yesterday ${hhmm}`, raw: false };
  return { text: `${pad2(at.getMonth() + 1)}/${pad2(at.getDate())} ${hhmm}`, raw: true };
}

/** Compact start clock label ("Started 17:51"). */
export function startedAtLabel(sinceMs: number): string {
  return `Started ${clockTime(sinceMs)}`;
}

/** Quiet relative age ("Just now", "4 min ago", "3 hr ago", "2 days ago"). */
export function relativeAgo(fromMs: number, nowMs: number): string {
  return phrase(RELATIVE_AGO, fromMs, nowMs);
}

/** Elapsed work duration when both start and end timestamps are present. */
export function durationLabel(sinceMs: number | null | undefined, atMs: number): string | null {
  if (typeof sinceMs !== "number" || !Number.isFinite(sinceMs) || atMs < sinceMs) return null;
  return phrase(DURATION, sinceMs, atMs);
}

/** Filters dismissed work rows by title or project folder name. */
export function filterDismissed(items: readonly SegnoFinished[], query: string): SegnoFinished[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [...items];
  return items.filter((item) => {
    const title = (item.title ?? "").toLowerCase();
    const project = (projectOf(item.cwd) ?? "").toLowerCase();
    return title.includes(trimmed) || project.includes(trimmed);
  });
}

/** What a lead is doing, as the row says it. */
export function leadStatus(lead: SegnoLead, nowMs: number): string {
  if (lead.state === "asked") return "Waiting for your answer";
  if (lead.state === "queued") return "Not started yet";
  return lead.since === null ? "Working" : phrase(WORKING, lead.since, nowMs);
}

/** How handed work ended and when, as the row says it. */
export function endingStatus(item: SegnoFinished, nowMs: number): string {
  return phrase(ENDED[item.outcome] ?? ENDED.completed, item.at, nowMs);
}

/** Leads that wait for the person first, then the running ones, then the ones not started. */
export function leadsInOrder(leads: readonly SegnoLead[]): SegnoLead[] {
  const rank = { asked: 0, running: 1, queued: 2 } as const;
  return [...leads].sort((a, b) => rank[a.state] - rank[b.state]);
}

/** The key one ending of handed work is closed by (the same conversation can finish again later). */
export const endingKey = (item: Pick<SegnoFinished, "sessionId" | "at">) => `${item.sessionId}@${item.at}`;

const projectOf = (cwd: string | null) => (cwd ? (cwd.split("/").filter(Boolean).at(-1) ?? cwd) : null);

function useNow(stepMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), stepMs);
    return () => window.clearInterval(timer);
  }, [stepMs]);
  return now;
}

/** The stage holds the full task panel from this width; narrower, it holds a compact one. */
const STAGE_FULL_PX = 200;
/** Narrower than this, the stage steps aside entirely and the chat keeps the whole space. */
const STAGE_PEEK_PX = 64;
/** Room kept between the chat's column and the stage, and off the window's right edge. */
const STAGE_GAP_PX = 16;
const STAGE_EDGE_PX = 8;

/** Segno stands 55% of the space's height (user c89f28d1), within these bounds. */
export const ART_SHARE = 0.55;
export const ART_MIN_PX = 280;
export const ART_MAX_PX = 800;
/** The chat never narrows below this for Segno; past it Segno peeks from the edge. */
export const CHAT_MIN_PX = 576;
/** Segno shows while at least this share of the picture fits; less, and the chat gets the room. */
export const ART_VISIBLE_MIN = 0.6;
/** The proportions of the bundled pictures, until one has loaded. */
const DEFAULT_ASPECT = 804 / 1100;

export interface SegnoStageLayout {
  readonly artHeight: number;
  readonly artWidth: number;
  /** Whether the picture shows at all. */
  readonly showArt: boolean;
  /** The widest the chat's column may be so Segno fits beside it; null leaves the chat alone. */
  readonly chatRoom: number | null;
}

/**
 * Segno's size comes first and from the height alone, so it is the same share of the window at any
 * width and whatever the task panel holds. The chat's column then makes room: it keeps its ordinary
 * width where that fits and narrows down to CHAT_MIN_PX where not. Narrower still, Segno keeps its
 * size and peeks from the right edge while most of the picture fits, and steps aside past that.
 */
export function segnoStageLayout(input: {
  /** The space's right edge and height, in px. */
  readonly right: number;
  readonly height: number;
  /** Where the chat's column starts (the further right of the timeline and the composer). */
  readonly columnLeft: number;
  /** The picture's width over its height; 0 for a companion without pictures. */
  readonly aspect: number;
}): SegnoStageLayout {
  const artHeight = Math.round(Math.min(ART_MAX_PX, Math.max(ART_MIN_PX, input.height * ART_SHARE)));
  const artWidth = Math.round(artHeight * input.aspect);
  if (artWidth <= 0) return { artHeight, artWidth: 0, showArt: false, chatRoom: null };
  const stageRight = input.right - STAGE_EDGE_PX;
  const room = stageRight - artWidth - STAGE_GAP_PX - input.columnLeft;
  if (room >= CHAT_MIN_PX) return { artHeight, artWidth, showArt: true, chatRoom: Math.floor(room) };
  const visible = stageRight - STAGE_GAP_PX - (input.columnLeft + CHAT_MIN_PX);
  if (visible >= artWidth * ART_VISIBLE_MIN) return { artHeight, artWidth, showArt: true, chatRoom: CHAT_MIN_PX };
  return { artHeight, artWidth, showArt: false, chatRoom: null };
}

/**
 * The stage's layout and width. The chat sits at the left of the space (RubatoSegnoSpace.css) and
 * takes `--rubato-segno-chat-room` as its widest; the stage is the room right of the chat's column,
 * measured after the column has made room.
 */
function useStage(space: RefObject<HTMLDivElement | null>, aspect: number) {
  const [stage, setStage] = useState<{ width: number; layout: SegnoStageLayout | null }>({ width: 0, layout: null });
  useEffect(() => {
    const root = space.current;
    if (!root) return;
    let lane: Element | null = null;
    let composer: Element | null = null;
    const sizes = new ResizeObserver(() => measure());
    const measure = () => {
      if (!lane || !lane.isConnected) {
        lane = root.querySelector(".chat-content-lane");
        if (lane) sizes.observe(lane);
      }
      if (!composer || !composer.isConnected) {
        composer = root.querySelector('[data-chat-composer-stack="true"]');
        if (composer) sizes.observe(composer);
      }
      const present = [lane, composer].filter((item): item is Element => item !== null);
      if (present.length === 0) {
        setStage({ width: 0, layout: null });
        return;
      }
      const outer = root.getBoundingClientRect();
      const layout = segnoStageLayout({
        right: outer.right,
        height: outer.height,
        columnLeft: Math.max(...present.map((item) => item.getBoundingClientRect().left)),
        aspect,
      });
      // The column's start does not depend on its width, so setting the room and reading the
      // column again settles in one pass.
      if (layout.chatRoom === null) root.style.removeProperty("--rubato-segno-chat-room");
      else root.style.setProperty("--rubato-segno-chat-room", `${layout.chatRoom}px`);
      const columnRight = Math.max(...present.map((item) => item.getBoundingClientRect().right));
      const free = outer.right - STAGE_EDGE_PX - (columnRight + STAGE_GAP_PX);
      const width = layout.showArt || free >= STAGE_PEEK_PX ? Math.max(0, Math.floor(free)) : 0;
      setStage((current) =>
        current.width === width &&
        current.layout?.artHeight === layout.artHeight &&
        current.layout?.artWidth === layout.artWidth &&
        current.layout?.showArt === layout.showArt
          ? current
          : { width, layout },
      );
    };
    sizes.observe(root);
    // The column appears once the thread loads; look again when the chat's children change.
    const mutations = new MutationObserver(() => {
      if (!lane || !lane.isConnected || !composer || !composer.isConnected) measure();
    });
    mutations.observe(root, { childList: true, subtree: true });
    measure();
    return () => {
      sizes.disconnect();
      mutations.disconnect();
      root.style.removeProperty("--rubato-segno-chat-room");
    };
  }, [space, aspect]);
  return stage;
}

/**
 * A room that hands over to another companion's room (Segno to Roo) unmounts and mounts in one
 * commit. The leaving room restores the list as usual and notes the choice it restored for one tick;
 * the arriving room takes that choice as its own "before" and folds the list again, instead of
 * reading the list as it stood a moment ago and then being undone by the restore.
 */
let handedOver: { before: boolean } | null = null;

/**
 * A companion's space starts with the thread list folded, so the stage gets that room; the rail stays and
 * the sidebar toggle still opens the list here. Leaving for any other route puts the list back as
 * it was when the person came in, so their choice for ordinary routes is never overwritten.
 */
export function useThreadListFoldedHere() {
  const { isMobile, open, setOpen } = useSidebar();
  const latest = useRef({ open, setOpen });
  latest.current = { open, setOpen };
  useEffect(() => {
    if (isMobile) return;
    const before = handedOver ? handedOver.before : latest.current.open;
    handedOver = null;
    if (latest.current.open || before) void latest.current.setOpen(false);
    return () => {
      if (latest.current.open !== before) void latest.current.setOpen(before);
      const note = { before };
      handedOver = note;
      setTimeout(() => {
        if (handedOver === note) handedOver = null;
      }, 0);
    };
  }, [isMobile]);
}

/**
 * Opens the thread list once Segno's space is gone (user 412eb407). Leaving puts the list back as
 * it was before the space folded it (useThreadListFoldedHere), so opening it any earlier would be
 * undone; call the returned function, then leave.
 */
export function useOpenListAfterSegno(inSegno: boolean): () => void {
  const { setOpen } = useSidebar();
  const pending = useRef(false);
  useEffect(() => {
    if (inSegno || !pending.current) return;
    pending.current = false;
    void setOpen(true);
  }, [inSegno, setOpen]);
  return useCallback(() => {
    pending.current = true;
  }, []);
}

export function RubatoSegnoSpace({ children, companionId = "segno" }: { children: ReactNode; companionId?: string }) {
  useThreadListFoldedHere();
  const environmentId = useReadyEnvironmentId();
  const choice = useRubatoCompanion().companions.find(item => item.id === companionId);
  const identity = { id: companionId, title: choice?.title ?? "Segno" };
  const { panel, known, refresh } = usePanel(environmentId, companionId);
  const now = useNow();
  const state = known ? stageStateOf(panel, new Date(now)) : null;
  const art = useSegnoArt(environmentId, state, companionId);
  const [illustrationVisible, toggleIllustration] = useRoomIllustration();
  const illustrationLabel = useUiText("Room illustration");
  const hideIllustrationLabel = useUiText("Hide room illustration");
  const showIllustrationLabel = useUiText("Show room illustration");
  const space = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  // With the art hidden or absent, the task panel still fits wherever there is room.
  const showIllustration = illustrationVisible && art.size > 0;
  const stage = useStage(space, showIllustration ? aspect : 0);
  const stageWidth = stage.width;
  const layout = showIllustration ? stage.layout : null;
  const compact = stageWidth > 0 && stageWidth < STAGE_FULL_PX;
  const [panelOpen, setPanelOpen] = useSegnoPanelOpen();
  const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
  return (
    <CompanionSpace.Provider value={identity}>
    <CompanionOverlayHostContext.Provider value={overlayHost}>
    <div ref={setOverlayHost} data-rubato-segno-root="" className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
    <div ref={space} data-rubato-segno-space="" className="relative flex min-h-0 min-w-0 flex-1">
      {/* The chat is the ordinary chat at its ordinary width. */}
      <div data-rubato-segno-chat="" className="flex min-h-0 min-w-0 flex-1 flex-col">
        {children}
      </div>
      {/* The stage stands in the room right of the chat's column, over the same surface: the panel
          on top (below the title bar controls, at most 30rem wide against the edge) floats over
          Segno, who stands in the bottom-right corner at her own size (segnoStageLayout). With
          little room the panel folds into a button; with none, the stage steps aside. */}
      {stageWidth > 0 ? (
        <aside
          data-rubato-segno-stage={compact ? "compact" : "full"}
          aria-label={identity.title}
          style={{ width: stageWidth, right: STAGE_EDGE_PX }}
          className="pointer-events-none absolute top-[3.25rem] bottom-0 flex min-h-0 flex-col"
        >
          {layout?.showArt ? (
            // Clipped at the window's edge, so a narrow window shows Segno peeking from it.
            <div className="absolute inset-y-0 left-0 overflow-hidden" style={{ right: -STAGE_EDGE_PX }}>
              <div
                className="absolute bottom-0"
                style={{
                  width: layout.artWidth,
                  height: layout.artHeight,
                  right: STAGE_EDGE_PX + Math.min(0, stageWidth - layout.artWidth),
                }}
                data-rubato-segno-state={state ?? undefined}
              >
                <SegnoArt art={art} state={state} onAspect={setAspect} />
              </div>
            </div>
          ) : null}
          <div className="pointer-events-auto relative z-10 ms-auto mt-10 min-h-0 w-full max-w-[30rem] shrink-0">
            {compact ? (
              <CompactTaskPanel
                environmentId={environmentId}
                panel={panel}
                onChanged={() => void refresh()}
              />
            ) : (
              <SegnoTaskPanel
                environmentId={environmentId}
                panel={panel}
                onChanged={() => void refresh()}
              />
            )}
          </div>
        </aside>
      ) : null}
      <div className="absolute top-[3.4rem] right-3 z-20 flex gap-1.5">
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="size-8 bg-card text-muted-foreground shadow-xs"
          aria-label={illustrationLabel}
          aria-pressed={illustrationVisible}
          title={illustrationVisible ? hideIllustrationLabel : showIllustrationLabel}
          onClick={toggleIllustration}
        >
          {illustrationVisible ? <ImageIcon aria-hidden="true" /> : <ImageOffIcon aria-hidden="true" />}
        </Button>
        {panelOpen ? null : (
          <button
            type="button"
            aria-label={`${identity.title}'s records`}
            title={`${identity.title}'s records`}
            data-rubato-segno-panel-open=""
            onClick={() => setPanelOpen(true)}
            className={cn(
              "flex size-8 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-xs [&_svg]:size-4",
              "hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            )}
          >
            <NotebookTextIcon />
          </button>
        )}
      </div>
    </div>
    {panelOpen ? (
      <RubatoSegnoPanel
        environmentId={environmentId}
        companionId={companionId}
        companionTitle={identity.title}
        threadId={choice?.threadId ?? null}
        onClose={() => setPanelOpen(false)}
      />
    ) : null}
    </div>
    </CompanionOverlayHostContext.Provider>
    </CompanionSpace.Provider>
  );
}

/**
 * The panel folded for a narrow window: a button with how many things are under way; pressing it
 * opens the full panel over the stage's corner until pressed again.
 */
function CompactTaskPanel(props: {
  environmentId: ReturnType<typeof useReadyEnvironmentId>;
  panel: SegnoPanel;
  onChanged: () => void;
}) {
  const identity = useContext(CompanionSpace);
  const [open, setOpen] = useState(false);
  const count = props.panel.leads.length + props.panel.held.length;
  const dismissedCount = props.panel.dismissed?.length ?? 0;
  if (count === 0 && props.panel.finished.length === 0 && dismissedCount === 0) return null;
  const waiting =
    props.panel.held.length > 0 || props.panel.leads.some((lead) => lead.state === "asked");
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${identity.title}'s tasks`}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          "ms-auto flex items-center gap-1.5 rounded-[var(--rb-radius-control,6px)] border border-border bg-card px-2.5 py-1 text-card-foreground text-xs shadow-sm",
          "cursor-pointer hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        {waiting ? (
          <CircleAlertIcon aria-hidden="true" className="size-3.5 text-warning-foreground" />
        ) : count > 0 ? (
          <PlayIcon aria-hidden="true" className="size-3.5 text-primary" />
        ) : (
          <CheckIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
        )}
        <span className="tabular-nums">
          {count > 0 ? count : props.panel.finished.length > 0 ? props.panel.finished.length : dismissedCount}
        </span>
      </button>
      {open ? (
        <div data-rubato-segno-panel-popover="" className="absolute top-9 right-0 z-30 w-88 max-w-[calc(100vw-2rem)]">
          <SegnoTaskPanel
            environmentId={props.environmentId}
            panel={props.panel}
            onChanged={props.onChanged}
          />
        </div>
      ) : null}
    </>
  );
}

const UNDO_TIMEOUT_MS = 6_000;

/**
 * What Segno holds for the person (DESIGN.md Option B):
 * - In progress (replies waiting for approval, leads needing reply, working, or waiting)
 * - Finished work (exact completion time + quiet relative age; closeable with undo)
 * - Dismissed history (collapsible archive with search and one-click restore)
 */
function SegnoTaskPanel({
  environmentId,
  panel,
  onChanged,
}: {
  environmentId: ReturnType<typeof useReadyEnvironmentId>;
  panel: SegnoPanel;
  onChanged: () => void;
}) {
  const identity = useContext(CompanionSpace);
  const now = useNow();
  const serverDismissed = panel.dismissed ?? [];
  // Optimistic moves so close / restore react immediately while the server catches up.
  const [optimisticClosed, setOptimisticClosed] = useState<ReadonlyMap<string, SegnoFinished>>(() => new Map());
  const [optimisticRestored, setOptimisticRestored] = useState<ReadonlyMap<string, SegnoFinished>>(() => new Map());
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveQuery, setArchiveQuery] = useState("");
  const [undoItems, setUndoItems] = useState<readonly SegnoFinished[] | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  // Drop optimistic overrides once the server snapshot reflects them.
  useEffect(() => {
    const serverDismissedKeys = new Set(serverDismissed.map(endingKey));
    const serverFinishedKeys = new Set(panel.finished.map(endingKey));
    setOptimisticClosed((current) => {
      let changed = false;
      const next = new Map(current);
      for (const key of next.keys()) {
        if (serverDismissedKeys.has(key) || !serverFinishedKeys.has(key)) {
          next.delete(key);
          changed = true;
        }
      }
      return changed ? next : current;
    });
    setOptimisticRestored((current) => {
      let changed = false;
      const next = new Map(current);
      for (const key of next.keys()) {
        if (serverFinishedKeys.has(key) || !serverDismissedKeys.has(key)) {
          next.delete(key);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [panel.finished, serverDismissed]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    };
  }, []);

  const finished = useMemo(() => {
    const byKey = new Map<string, SegnoFinished>();
    for (const item of panel.finished) {
      const key = endingKey(item);
      if (!optimisticClosed.has(key)) byKey.set(key, item);
    }
    for (const [key, item] of optimisticRestored) {
      if (!optimisticClosed.has(key)) byKey.set(key, item);
    }
    return [...byKey.values()].sort((a, b) => b.at - a.at);
  }, [panel.finished, optimisticClosed, optimisticRestored]);

  const dismissed = useMemo(() => {
    const byKey = new Map<string, SegnoFinished>();
    for (const item of serverDismissed) {
      const key = endingKey(item);
      if (!optimisticRestored.has(key)) byKey.set(key, item);
    }
    for (const [key, item] of optimisticClosed) {
      if (!optimisticRestored.has(key)) byKey.set(key, item);
    }
    return [...byKey.values()].sort((a, b) => b.at - a.at);
  }, [serverDismissed, optimisticClosed, optimisticRestored]);

  const filteredDismissed = useMemo(
    () => filterDismissed(dismissed, archiveQuery),
    [dismissed, archiveQuery],
  );
  const leads = useMemo(() => leadsInOrder(panel.leads), [panel.leads]);
  const placements = useCompanionThreadPlacements(environmentId);

  const showUndo = useCallback((items: readonly SegnoFinished[]) => {
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    setUndoItems(items);
    undoTimerRef.current = window.setTimeout(() => {
      undoTimerRef.current = null;
      setUndoItems(null);
    }, UNDO_TIMEOUT_MS);
  }, []);

  const dismiss = useCallback(
    async (items: readonly SegnoFinished[]) => {
      if (environmentId === null || items.length === 0) return;
      setOptimisticClosed((current) => {
        const next = new Map(current);
        for (const item of items) next.set(endingKey(item), item);
        return next;
      });
      setOptimisticRestored((current) => {
        const next = new Map(current);
        for (const item of items) next.delete(endingKey(item));
        return next;
      });
      showUndo(items);
      try {
        await rubatoCompanion.dismiss(environmentId, items, identity.id);
      } catch {
        setOptimisticClosed((current) => {
          const next = new Map(current);
          for (const item of items) next.delete(endingKey(item));
          return next;
        });
        setUndoItems(null);
      }
      onChanged();
    },
    [environmentId, onChanged, identity.id, showUndo],
  );

  const restore = useCallback(
    async (items: readonly SegnoFinished[]) => {
      if (environmentId === null || items.length === 0) return;
      setOptimisticRestored((current) => {
        const next = new Map(current);
        for (const item of items) next.set(endingKey(item), item);
        return next;
      });
      setOptimisticClosed((current) => {
        const next = new Map(current);
        for (const item of items) next.delete(endingKey(item));
        return next;
      });
      setUndoItems((current) => {
        if (!current) return null;
        const restoredKeys = new Set(items.map(endingKey));
        const remaining = current.filter((item) => !restoredKeys.has(endingKey(item)));
        return remaining.length > 0 ? remaining : null;
      });
      try {
        await rubatoCompanion.restore(environmentId, items, identity.id);
      } catch {
        setOptimisticRestored((current) => {
          const next = new Map(current);
          for (const item of items) next.delete(endingKey(item));
          return next;
        });
      }
      onChanged();
    },
    [environmentId, onChanged, identity.id],
  );

  const underway = leads.length + panel.held.length;
  if (underway === 0 && finished.length === 0 && dismissed.length === 0) return null;
  return (
    <section
      data-rubato-segno-panel=""
      className="mb-3 flex max-h-[min(58vh,36rem)] shrink-0 flex-col overflow-hidden bg-card text-card-foreground"
    >
      <header className="px-4 pt-3 pb-2.5 font-semibold text-[14px] tracking-[-0.01em]">
        {identity.title}'s tasks
      </header>
      <div className="flex min-h-0 flex-col overflow-y-auto">
        {underway > 0 ? (
          <div data-rubato-segno-divider="">
            <SectionLabel label="In progress" count={underway} />
            <ul data-rubato-segno-section="underway" className="flex flex-col">
              {panel.held.map((message) => (
                <HeldRow key={message.id} message={message} environmentId={environmentId} onChanged={onChanged} />
              ))}
              {leads.map((lead) => (
                <LeadRow
                  key={lead.sessionId}
                  lead={lead}
                  now={now}
                  environmentId={environmentId}
                  companionId={identity.id}
                  promoted={placements[lead.sessionId]?.mode === "ordinary"}
                />
              ))}
            </ul>
          </div>
        ) : null}
        {finished.length > 0 ? (
          <div data-rubato-segno-divider="">
            <SectionLabel label="Finished work" count={finished.length}>
              {finished.length > 1 ? (
                <button
                  type="button"
                  onClick={() => void dismiss(finished)}
                  className="-me-1.5 cursor-pointer rounded-[var(--rb-radius-control,6px)] px-1.5 py-0.5 font-medium text-muted-foreground text-xs transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Close all
                </button>
              ) : null}
            </SectionLabel>
            <ul data-rubato-segno-section="finished" className="flex flex-col">
              {finished.map((item) => (
                <FinishedRow
                  key={endingKey(item)}
                  item={item}
                  now={now}
                  environmentId={environmentId}
                  companionId={identity.id}
                  promoted={placements[item.sessionId]?.mode === "ordinary"}
                  onClose={() => void dismiss([item])}
                />
              ))}
            </ul>
          </div>
        ) : underway === 0 && dismissed.length > 0 ? (
          <div data-rubato-segno-divider="" className="px-4 py-4 text-center text-muted-foreground text-xs">
            No finished work to review
          </div>
        ) : null}
        {dismissed.length > 0 ? (
          <Collapsible
            open={archiveOpen}
            onOpenChange={setArchiveOpen}
            render={<div data-rubato-segno-divider="" data-rubato-segno-dismissed="" />}
          >
            <CollapsibleTrigger className="flex min-h-9 w-full items-center justify-between gap-2 px-4 py-2 text-left text-muted-foreground text-[12.5px] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <span className="flex min-w-0 items-center gap-1.5">
                <ChevronRightIcon
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                    archiveOpen && "rotate-90",
                  )}
                />
                <span className="truncate font-medium">Dismissed history</span>
                <span className="font-medium text-xs tabular-nums" translate="no">
                  {dismissed.length}
                </span>
              </span>
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <div data-rubato-segno-divider="" className="pb-1">
                <div className="px-4 pt-2.5 pb-1.5">
                  <div className="relative">
                    <SearchIcon
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      nativeInput
                      size="compact"
                      className="ps-7 pe-6"
                      placeholder="Search dismissed"
                      aria-label="Search dismissed"
                      value={archiveQuery}
                      onChange={(event) => setArchiveQuery(event.target.value)}
                    />
                    {archiveQuery.length > 0 ? (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => setArchiveQuery("")}
                        className="absolute top-1/2 right-1.5 z-10 -translate-y-1/2 cursor-pointer rounded-[4px] p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
                {filteredDismissed.length > 0 ? (
                  <ul data-rubato-segno-section="dismissed" className="flex flex-col">
                    {filteredDismissed.map((item) => (
                      <DismissedRow
                        key={endingKey(item)}
                        item={item}
                        now={now}
                        environmentId={environmentId}
                        onRestore={() => void restore([item])}
                      />
                    ))}
                  </ul>
                ) : (
                  <div className="px-4 py-4 text-center text-muted-foreground text-xs">
                    No matching dismissed work
                  </div>
                )}
              </div>
            </CollapsiblePanel>
          </Collapsible>
        ) : null}
      </div>
      {undoItems && undoItems.length > 0 ? (
        <div
          data-rubato-segno-divider=""
          data-rubato-segno-undo=""
          className="flex shrink-0 items-center justify-between gap-2 px-4 py-2 text-xs"
        >
          <span className="truncate text-muted-foreground">
            {undoItems.length === 1
              ? "Moved to dismissed history"
              : `Moved ${undoItems.length} items to dismissed history`}
          </span>
          <button
            type="button"
            onClick={() => void restore(undoItems)}
            className="-me-1 shrink-0 cursor-pointer rounded-[4px] px-1.5 py-0.5 font-semibold text-info-foreground transition-colors hover:bg-info/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Undo
          </button>
        </div>
      ) : null}
    </section>
  );
}

function SectionLabel({ label, count, children }: { label: string; count: number; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 px-4 pt-2.5 pb-1.5 font-semibold text-muted-foreground text-xs">
      <span className="flex items-center gap-1.5">
        <span>{label}</span>
        <span className="font-medium tabular-nums" translate="no">
          {count}
        </span>
      </span>
      {children}
    </div>
  );
}

/** Opens the T3 thread that shows a lead's conversation. */
function useOpenLead(environmentId: ReturnType<typeof useReadyEnvironmentId>) {
  const navigate = useNavigate();
  return useCallback(
    async (sessionId: string) => {
      if (environmentId === null) return;
      const { threadId } = await rubatoCompanion.thread(environmentId, sessionId).catch(() => ({ threadId: null }));
      if (threadId === null) return;
      await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    },
    [environmentId, navigate],
  );
}

function RowButton({ onClick, title, children }: { onClick: () => void; title?: string | undefined; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-4 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}

interface DetailPart {
  readonly text: string;
  readonly raw?: boolean;
}

/**
 * The title is the lead's own words and stays as written; each detail is its own text, so the
 * Korean dictionary (rubatoI18n) finds the words.
 */
function RowText({
  title,
  detail,
  mutedTitle = false,
}: {
  title: string | null;
  detail: readonly DetailPart[];
  mutedTitle?: boolean;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      {title === null ? (
        <span className={cn("truncate text-[13px] leading-[1.35]", mutedTitle ? "font-normal text-muted-foreground" : "font-medium text-foreground")}>
          Untitled
        </span>
      ) : (
        <span
          className={cn("truncate text-[13px] leading-[1.35]", mutedTitle ? "font-normal text-muted-foreground" : "font-medium text-foreground")}
          translate="no"
          title={title}
        >
          {title}
        </span>
      )}
      {detail.length > 0 ? (
        <span className="truncate text-muted-foreground text-[11.5px] leading-[1.35] tabular-nums">
          {detail.map((part, index) => (
            <span key={index}>
              {index > 0 ? " · " : null}
              {part.raw ? <span translate="no">{part.text}</span> : <span>{part.text}</span>}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

type TaskTagTone = "neutral" | "info" | "warning" | "error";

const TASK_TAG_VARIANT: Record<TaskTagTone, "secondary" | "info" | "warning" | "error"> = {
  neutral: "secondary",
  info: "info",
  warning: "warning",
  error: "error",
};

function TaskStatusTag({ tone, children }: { readonly tone: TaskTagTone; readonly children: ReactNode }) {
  return (
    <Badge
      size="sm"
      variant={TASK_TAG_VARIANT[tone]}
      data-rubato-status-tag={tone}
      className="rounded-[5px] font-medium"
    >
      {children}
    </Badge>
  );
}

function leadTag(state: SegnoLead["state"]): { readonly tone: TaskTagTone; readonly label: string } {
  if (state === "asked") return { tone: "warning", label: "Needs reply" };
  if (state === "running") return { tone: "info", label: "Working" };
  return { tone: "neutral", label: "Waiting" };
}

function endingTag(outcome: SegnoFinished["outcome"]): { readonly tone: TaskTagTone; readonly label: string } | null {
  if (outcome === "failed") return { tone: "error", label: "Failed" };
  if (outcome === "stopped") return { tone: "neutral", label: "Stopped" };
  if (outcome === "lost") return { tone: "neutral", label: "Disconnected" };
  return null;
}

function LeadRow({
  lead,
  now,
  environmentId,
  companionId,
  promoted,
}: {
  lead: SegnoLead;
  now: number;
  environmentId: ReturnType<typeof useReadyEnvironmentId>;
  companionId: string;
  promoted: boolean;
}) {
  const open = useOpenLead(environmentId);
  const { companions } = useRubatoCompanion();
  const promoteLabel = useUiText("Promote to ordinary threads");
  const moveLabel = useUiText("Move to companion");
  const ordinaryTag = useUiText("Ordinary thread");
  const tag = leadTag(lead.state);
  const project = projectOf(lead.cwd);
  const detail: DetailPart[] = [
    ...(project ? [{ text: project, raw: true }] : []),
    { text: leadStatus(lead, now) },
    ...(lead.since !== null ? [{ text: startedAtLabel(lead.since) }] : []),
  ];
  const handleContextMenu = (event: React.MouseEvent) => {
    if (!environmentId) return;
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    void api.contextMenu
      .show(
        [
          ...(!promoted ? [{ id: "promote" as const, label: promoteLabel }] : []),
          {
            id: "move" as const,
            label: moveLabel,
            children: companions.map((c) => ({ id: `move:${c.id}` as const, label: c.title ?? c.id })),
          },
        ],
        { x: event.clientX, y: event.clientY },
      )
      .then((choice) => {
        if (choice === "promote") void promoteCompanionThread(environmentId, lead.sessionId, companionId);
        else if (typeof choice === "string" && choice.startsWith("move:")) {
          void moveThreadToCompanion(environmentId, lead.sessionId, choice.slice("move:".length));
        }
      });
  };
  return (
    <li
      data-rubato-segno-row={lead.state}
      onContextMenu={handleContextMenu}
      className="rubato-segno-row group flex items-center transition-colors hover:bg-accent/50"
    >
      <RowButton
        onClick={() => void open(lead.sessionId)}
        title={lead.since !== null ? fullTimestamp(lead.since) : undefined}
      >
        <RowText title={lead.title} detail={detail} />
        <span className="flex shrink-0 items-center gap-1.5">
          {promoted ? (
            <Badge variant="outline" className="h-5 px-1.5 font-medium text-[10.5px] text-emerald-700 dark:text-emerald-300">
              {ordinaryTag}
            </Badge>
          ) : null}
          <TaskStatusTag tone={tag.tone}>{tag.label}</TaskStatusTag>
        </span>
      </RowButton>
      {!promoted && environmentId ? (
        <button
          type="button"
          aria-label={promoteLabel}
          title={promoteLabel}
          onClick={() => void promoteCompanionThread(environmentId, lead.sessionId, companionId)}
          className={cn(
            "me-3 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--rb-radius-control,6px)] text-muted-foreground [&_svg]:size-3.5",
            "hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
          )}
        >
          <ArrowUpRightIcon />
        </button>
      ) : null}
    </li>
  );
}

function finishedDetail(item: SegnoFinished, now: number): DetailPart[] {
  const project = projectOf(item.cwd);
  const duration = durationLabel(item.since, item.at);
  const clock = endedClockLabel(item.at, now);
  return [
    ...(project ? [{ text: project, raw: true }] : []),
    ...(duration ? [{ text: duration }] : []),
    clock,
  ];
}

function FinishedRow({
  item,
  now,
  environmentId,
  companionId,
  promoted,
  onClose,
}: {
  item: SegnoFinished;
  now: number;
  environmentId: ReturnType<typeof useReadyEnvironmentId>;
  companionId: string;
  promoted: boolean;
  onClose: () => void;
}) {
  const open = useOpenLead(environmentId);
  const { companions } = useRubatoCompanion();
  const promoteLabel = useUiText("Promote to ordinary threads");
  const moveLabel = useUiText("Move to companion");
  const ordinaryTag = useUiText("Ordinary thread");
  const tag = endingTag(item.outcome);
  const handleContextMenu = (event: React.MouseEvent) => {
    if (!environmentId) return;
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    void api.contextMenu
      .show(
        [
          ...(!promoted ? [{ id: "promote" as const, label: promoteLabel }] : []),
          {
            id: "move" as const,
            label: moveLabel,
            children: companions.map((c) => ({ id: `move:${c.id}` as const, label: c.title ?? c.id })),
          },
        ],
        { x: event.clientX, y: event.clientY },
      )
      .then((choice) => {
        if (choice === "promote") void promoteCompanionThread(environmentId, item.sessionId, companionId);
        else if (typeof choice === "string" && choice.startsWith("move:")) {
          void moveThreadToCompanion(environmentId, item.sessionId, choice.slice("move:".length));
        }
      });
  };
  return (
    <li
      data-rubato-segno-row="finished"
      onContextMenu={handleContextMenu}
      className="rubato-segno-row group flex items-center transition-colors hover:bg-accent/50"
    >
      <RowButton onClick={() => void open(item.sessionId)} title={fullTimestamp(item.at)}>
        <RowText title={item.title} detail={finishedDetail(item, now)} />
        <span className="flex shrink-0 items-center gap-1.5">
          {promoted ? (
            <Badge variant="outline" className="h-5 px-1.5 font-medium text-[10.5px] text-emerald-700 dark:text-emerald-300">
              {ordinaryTag}
            </Badge>
          ) : null}
          {tag ? (
            <TaskStatusTag tone={tag.tone}>{tag.label}</TaskStatusTag>
          ) : (
            <span className="whitespace-nowrap text-muted-foreground text-[11.5px] tabular-nums">
              {relativeAgo(item.at, now)}
            </span>
          )}
        </span>
      </RowButton>
      {!promoted && environmentId ? (
        <button
          type="button"
          aria-label={promoteLabel}
          title={promoteLabel}
          onClick={() => void promoteCompanionThread(environmentId, item.sessionId, companionId)}
          className={cn(
            "me-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--rb-radius-control,6px)] text-muted-foreground [&_svg]:size-3.5",
            "hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
          )}
        >
          <ArrowUpRightIcon />
        </button>
      ) : null}
      {/* Closing moves the row into Dismissed history; the conversation stays where it is. */}
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className={cn(
          "me-3 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--rb-radius-control,6px)] text-muted-foreground [&_svg]:size-3.5",
          "hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <XIcon />
      </button>
    </li>
  );
}

function DismissedRow({
  item,
  now,
  environmentId,
  onRestore,
}: {
  item: SegnoFinished;
  now: number;
  environmentId: ReturnType<typeof useReadyEnvironmentId>;
  onRestore: () => void;
}) {
  const open = useOpenLead(environmentId);
  const tag = endingTag(item.outcome);
  return (
    <li
      data-rubato-segno-row="dismissed"
      data-rubato-inactive-row=""
      className="flex items-center transition-colors hover:bg-accent/40"
    >
      <RowButton onClick={() => void open(item.sessionId)} title={fullTimestamp(item.at)}>
        <RowText title={item.title} detail={finishedDetail(item, now)} mutedTitle />
        {tag ? <TaskStatusTag tone={tag.tone}>{tag.label}</TaskStatusTag> : null}
      </RowButton>
      <button
        type="button"
        onClick={onRestore}
        className="me-4 shrink-0 cursor-pointer rounded-[var(--rb-radius-control,6px)] border border-border px-2 py-0.5 font-medium text-muted-foreground text-[11.5px] transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Restore
      </button>
    </li>
  );
}

function HeldRow({
  message,
  environmentId,
  onChanged,
}: {
  message: SegnoHeldMessage;
  environmentId: ReturnType<typeof useReadyEnvironmentId>;
  onChanged: () => void;
}) {
  const identity = useContext(CompanionSpace);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(message.text);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) setText(message.text);
  }, [editing, message.text]);
  useEffect(() => {
    if (editing) area.current?.focus();
  }, [editing]);
  const decide = async (decision: "approve" | "reject") => {
    if (environmentId === null || busy) return;
    setBusy(true);
    try {
      const edited = decision === "approve" && editing && text.trim() !== message.text.trim() ? text : undefined;
      await rubatoCompanion.decideTelegram(environmentId, message.id, decision, edited, identity.id);
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  const recipient = message.to?.name ?? message.to?.chatId;
  return (
    <li data-rubato-segno-row="held" className="rubato-segno-row px-4 py-2.5">
      <div className="flex items-center justify-between gap-2.5">
        <RowText
          title="Reply waiting for approval"
          detail={recipient ? [{ text: recipient, raw: true }] : []}
        />
        <TaskStatusTag tone="warning">Needs approval</TaskStatusTag>
      </div>
      <div className="mt-2 flex flex-col gap-2">
        {editing ? (
          <textarea
            ref={area}
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={Math.min(8, Math.max(3, text.split("\n").length + 1))}
            aria-label="Reply"
            className="w-full resize-none rounded-[var(--rb-radius-control,6px)] border border-input bg-background px-2.5 py-2 text-[13px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        ) : (
          <p className="whitespace-pre-wrap rounded-[var(--rb-radius-control,6px)] border border-border bg-background px-2.5 py-2 text-[13px] leading-relaxed">
            {message.text}
          </p>
        )}
        <div className="flex gap-1.5">
          <Button size="xs" disabled={busy || !text.trim()} onClick={() => void decide("approve")}>
            Send
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => setEditing((value) => !value)}>
            {editing ? "Cancel" : "Edit"}
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void decide("reject")}>
            Don't send
          </Button>
        </div>
      </div>
    </li>
  );
}
