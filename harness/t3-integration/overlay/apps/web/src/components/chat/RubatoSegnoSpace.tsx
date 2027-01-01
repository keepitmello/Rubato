import type { CompanionApp } from "@t3tools/shared/rubatoCompanionApps";
import {
  AppRunner,
  AppsGridView,
  RoomApps,
  RoomTabBar,
  removeAppTab,
  useCompanionAppsShell,
  type AppOpenMode,
} from "./RubatoCompanionApps";
import { workTarget } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { retainEqual } from "../../state/rubatoRoomCache";
// Segno's space: its conversation on the left, Segno on the right (companion-edits.mjs wraps the
// chat of Segno's thread in this), and at the far right the side panel with what Segno keeps —
// status board, questions, memory, records (RubatoSegnoPanel.tsx) — which the person can close. The stage carries the task panel — the work Segno handed to
// leads, running or finished until the person closes it, and the replies to other people that wait
// for the person — and Segno's art.
// Everything reads the theme's own colors; the space is see-through to the window material where
// the app has one (RubatoSegnoSpace.css), and the chat, the composer and the panel stay opaque.
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  EllipsisIcon,
  ImageIcon,
  ImageOffIcon,
  ListChecksIcon,
  NotebookTextIcon,
  PanelLeftIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { Activity, createContext, useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";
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
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { useSidebar } from "../ui/sidebar";
import { RubatoSegnoPanel, useSegnoPanelOpen } from "./RubatoSegnoPanel";
import { RoomPanelContext } from "./RubatoRoomProgress";
import { CompanionHeaderSearchContext } from "./RubatoRoomFind";
import {
  ROOM_PANEL_DOCK_MIN_PX,
  resolveCompanionRoomLayout,
  resolveCompanionSplitLayout,
  type CompanionRoomLayout,
} from "./rubatoCompanionRoomLayout";
import { HiddenThreadContext } from "./backgroundThread";
import "./RubatoSegnoSpace.css";

/** How often the panel looks again; the engine rewrites it within seconds of a change. */
const PANEL_POLL_MS = 3_000;
const ILLUSTRATION_KEY = "rubato:companion-room-illustration";
const TIMELINE_RAIL_KEY = "rubato:companion-room-timeline-rail";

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

/** Let people hide or restore the left day-timeline rail from the room overflow menu. */
export function useRoomTimelineRail() {
  const [visible, setVisible] = useState(() => {
    try {
      return window.localStorage.getItem(TIMELINE_RAIL_KEY) !== "hidden";
    } catch {
      return true;
    }
  });
  const toggle = useCallback(() => {
    setVisible((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(TIMELINE_RAIL_KEY, next ? "visible" : "hidden");
      } catch {
        // Keep the toggle working without localStorage.
      }
      return next;
    });
  }, []);
  return [visible, toggle] as const;
}

const EMPTY: SegnoPanel = { leads: [], finished: [], dismissed: [], held: [] };
/** The last panel the server gave, so coming back to the space starts from it, not from nothing. */
const lastPanels = new Map<string, SegnoPanel>();
const CompanionSpace = createContext({ id: "segno", title: "Segno" });
const CompanionOverlayHostContext = createContext<HTMLDivElement | null>(null);
const CompanionHeaderActionsSlotContext = createContext<((node: HTMLDivElement | null) => void) | null>(null);

/**
 * The root element of a companion's space (covering chat, stage and records panel).
 * Attachment and HTML overlays mount into it via a portal so they float over the right side
 * without squeezing the chat column or colliding with the character stage.
 */
export function useCompanionOverlayHost(): HTMLDivElement | null {
  return useContext(CompanionOverlayHostContext);
}

/**
 * Renders a right-aligned action slot inside ChatHeader when mounted inside RubatoSegnoSpace.
 * Keeps room controls (tasks, illustration toggle, records panel) on the header row so they
 * never float over messages or the character illustration when zoomed or narrowed.
 */
export function RubatoCompanionHeaderActionsSlot() {
  const setHost = useContext(CompanionHeaderActionsSlotContext);
  if (!setHost) return null;
  return (
    <div
      ref={setHost}
      data-rubato-companion-header-actions=""
      className="flex min-w-0 shrink items-center gap-1.5 [-webkit-app-region:no-drag]"
    />
  );
}

/** `known` is false until the server has answered once; Segno's face waits for it. */
function usePanel(environmentId: ReturnType<typeof useReadyEnvironmentId>, companionId: string) {
  const hidden = useContext(HiddenThreadContext);
  const visible = useRubatoRoomVisible(!hidden && environmentId !== null);
  const key = `${environmentId}:${companionId}`;
  const [panel, setPanel] = useState<SegnoPanel | null>(() => lastPanels.get(key) ?? null);
  const [revision, bump] = useState(0);
  const refresh = useCallback(() => bump((value) => value + 1), []);
  useEffect(() => {
    if (!visible || environmentId === null) return;
    return startRoomPoll(PANEL_POLL_MS, async (signal) => {
      const next = await rubatoCompanion.panel(environmentId, companionId, signal);
      if (signal.aborted) return;
      const panel = retainEqual(lastPanels.get(key) ?? null, next) ?? next;
      lastPanels.set(key, panel);
      setPanel(panel);
    });
  }, [environmentId, companionId, key, revision, visible]);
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
          className="rubato-segno-art pointer-events-none absolute inset-0 h-full w-full select-none object-contain object-bottom"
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
  lost: { now: "Disconnected just now", min: "Disconnected {0} min ago", hr: "Disconnected {0} hr ago", day: "Disconnected {0} days ago" },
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
  const hidden = useContext(HiddenThreadContext);
  const visible = useRubatoRoomVisible(!hidden);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), stepMs);
    return () => window.clearInterval(timer);
  }, [stepMs, visible]);
  return now;
}

/** The proportions of the bundled pictures, until one has loaded. */
const DEFAULT_ASPECT = 804 / 1100;

function readChatWidthPercent(): number {
  if (typeof document === "undefined") return 50;
  const raw =
    document.documentElement.style.getPropertyValue("--chat-width-percent") ||
    window.getComputedStyle(document.documentElement).getPropertyValue("--chat-width-percent");
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 50;
}

function useChatWidthPercent(): number {
  const [percent, setPercent] = useState(readChatWidthPercent);
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const sync = () => setPercent(readChatWidthPercent());
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    sync();
    return () => observer.disconnect();
  }, []);
  return percent;
}

/**
 * Measures `[data-rubato-segno-root]` once via ResizeObserver so every room track derives
 * from one root size without DOM feedback loops.
 */
function useRoomSize(
  rootRef: RefObject<HTMLDivElement | null>,
  spaceRef: RefObject<HTMLDivElement | null>,
): { readonly width: number; readonly height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const rootRect = root.getBoundingClientRect();
      const spaceRect = spaceRef.current?.getBoundingClientRect();
      // Prefer root's box; fall back to space's box when unit tests mock only `[data-rubato-segno-space]`.
      const width = Math.round(
        rootRect.width > 0 ? Math.max(rootRect.width, spaceRect?.width ?? 0) : (spaceRect?.width ?? 0),
      );
      const height = Math.round(
        rootRect.height > 0 ? Math.max(rootRect.height, spaceRect?.height ?? 0) : (spaceRect?.height ?? 0),
      );
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => {
      observer.disconnect();
    };
  }, [rootRef, spaceRef]);
  return size;
}

/** Open the project list only after returning to an ordinary route. */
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
  const environmentId = useReadyEnvironmentId();
  const choice = useRubatoCompanion().companions.find(item => item.id === companionId);
  const identity = { id: companionId, title: choice?.title ?? "Segno" };
  const { panel, known, refresh } = usePanel(environmentId, companionId);
  const now = useNow();
  const state = known ? stageStateOf(panel, new Date(now)) : null;
  const art = useSegnoArt(environmentId, state, companionId);
  const [illustrationVisible, toggleIllustration] = useRoomIllustration();
  const [timelineVisible, toggleTimeline] = useRoomTimelineRail();
  const hideIllustrationLabel = useUiText("Hide room illustration");
  const showIllustrationLabel = useUiText("Show room illustration");
  const hideTimelineLabel = useUiText("Hide timeline");
  const showTimelineLabel = useUiText("Show timeline");
  const searchConversationLabel = useUiText("Search conversation");
  const roomOptionsLabel = useUiText("Room options");
  const manageTasksLabel = useUiText("Manage tasks");
  const showRecordsLabel = useUiText("Show records panel");
  const hideRecordsLabel = useUiText("Hide records panel");
  const missingAppLabel = useUiText("This mini app is no longer available.");
  const loadingLabel = useUiText("Loading…");
  const rootRef = useRef<HTMLDivElement>(null);
  const space = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  const showIllustration = illustrationVisible && art.size > 0;
  const chatWidthPercent = useChatWidthPercent();
  const [panelPreferredOpen, setPanelPreferredOpen] = useSegnoPanelOpen();
  const [panelOverlayOpen, setPanelOverlayOpen] = useState(false);
  const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
  const [tasksOpen, setTasksOpen] = useState(false);
  const searchHandlerRef = useRef<(() => void) | null>(null);
  const [hasSearch, setHasSearch] = useState(false);
  const registerSearch = useCallback((handler: (() => void) | null) => {
    searchHandlerRef.current = handler;
    setHasSearch(handler !== null);
  }, []);
  const hiddenRoom = useContext(HiddenThreadContext);
  const roomRef = useMemo(
    () => (environmentId ? { environmentId, companionId } : null),
    [environmentId, companionId],
  );

  const [activeTabId, setActiveTabId] = useState("chat");
  const userPickedTabRef = useRef(false);
  const appliedDefaultForKeyRef = useRef<string | null>(null);
  const [splitAppId, setSplitAppId] = useState<string>();
  const [ephemeralCanvasAppId, setEphemeralCanvasAppId] = useState<string>();
  const [fullAppId, setFullAppId] = useState<string>();
  const [visitedAppIds, setVisitedAppIds] = useState<string[]>([]);

  const roomKey = environmentId ? `${environmentId}:${companionId}` : null;
  useEffect(() => {
    userPickedTabRef.current = false;
    appliedDefaultForKeyRef.current = null;
    setActiveTabId("chat");
    setSplitAppId(undefined);
    setEphemeralCanvasAppId(undefined);
    setFullAppId(undefined);
    setVisitedAppIds([]);
    setTasksOpen(false);
  }, [roomKey]);

  const handleAppRemoved = useCallback((appId: string) => {
    setSplitAppId((current) => (current === appId ? undefined : current));
    setEphemeralCanvasAppId((current) => (current === appId ? undefined : current));
    setFullAppId((current) => (current === appId ? undefined : current));
    setVisitedAppIds((current) => current.filter((id) => id !== appId));
  }, []);

  const shell = useCompanionAppsShell({
    room: roomRef,
    visible: !hiddenRoom,
    onRemoved: handleAppRemoved,
  });

  // Adopt the companion's configured defaultTab once initial list loads, unless the user already picked a tab.
  useEffect(() => {
    if (!roomKey || !shell.loaded) return;
    if (appliedDefaultForKeyRef.current === roomKey) return;
    appliedDefaultForKeyRef.current = roomKey;
    if (!userPickedTabRef.current) {
      setActiveTabId(shell.defaultTab);
    }
  }, [roomKey, shell.loaded, shell.defaultTab]);

  const activeTab = useMemo(
    () => shell.tabs.find((tab) => tab.id === activeTabId)
      ?? shell.tabs.find((tab) => tab.kind === "chat")
      ?? shell.tabs[0]!,
    [shell.tabs, activeTabId],
  );
  const chatTabId = useMemo(
    () => shell.tabs.find((tab) => tab.kind === "chat")?.id ?? "chat",
    [shell.tabs],
  );

  useEffect(() => {
    if (activeTab.kind === "apps") shell.markSeen();
  }, [activeTab.kind, shell.markSeen]);

  useEffect(() => {
    if (activeTab.kind === "app" && activeTab.appId) {
      const id = activeTab.appId;
      setVisitedAppIds((current) => (current.includes(id) ? current : [...current, id]));
    }
  }, [activeTab]);

  const selectTab = useCallback((tabId: string) => {
    userPickedTabRef.current = true;
    setEphemeralCanvasAppId(undefined);
    setFullAppId(undefined);
    setActiveTabId(tabId);
  }, []);

  const openApp = useCallback((app: CompanionApp, mode: AppOpenMode = "split") => {
    userPickedTabRef.current = true;
    setVisitedAppIds((current) => (current.includes(app.id) ? current : [...current, app.id]));
    if (mode === "tab") {
      const existing = shell.tabs.find((tab) => tab.kind === "app" && tab.appId === app.id);
      setFullAppId(undefined);
      if (existing) {
        setEphemeralCanvasAppId(undefined);
        setActiveTabId(existing.id);
      } else {
        setEphemeralCanvasAppId(app.id);
      }
      return;
    }
    if (mode === "fullscreen") {
      const existing = shell.tabs.find((tab) => tab.kind === "app" && tab.appId === app.id);
      if (existing && activeTab.id === existing.id) {
        setFullAppId(app.id);
        return;
      }
      setEphemeralCanvasAppId(undefined);
      setActiveTabId(chatTabId);
      setSplitAppId(app.id);
      setFullAppId(app.id);
      return;
    }
    setEphemeralCanvasAppId(undefined);
    setFullAppId(undefined);
    setActiveTabId(chatTabId);
    setSplitAppId(app.id);
  }, [shell.tabs, activeTab.id, chatTabId]);

  const openById = useCallback((appId: string, mode?: AppOpenMode) => {
    const found = shell.apps?.find((item) => item.id === appId);
    if (!found) return false;
    openApp(found, mode ?? "split");
    return true;
  }, [shell.apps, openApp]);

  const handleOpenFromGrid = useCallback((app: CompanionApp) => {
    const existingTab = shell.tabs.find((tab) => tab.kind === "app" && tab.appId === app.id);
    if (existingTab) {
      selectTab(existingTab.id);
      return;
    }
    openApp(app, "split");
  }, [shell.tabs, selectTab, openApp]);

  const handleChangeApp = useCallback(async (action: "pin" | "remove" | "restart" | "stop", app: CompanionApp) => {
    await shell.changeApp(action, app);
    if (action === "remove" && shell.tabs.some((tab) => tab.kind === "app" && tab.appId === app.id)) {
      const next = removeAppTab(shell.tabs, shell.defaultTab, app.id);
      await shell.saveTabs(next.tabs, next.defaultTab).catch(() => undefined);
    }
  }, [shell]);

  const splitApp = useMemo(
    () => (splitAppId ? shell.apps?.find((item) => item.id === splitAppId) : undefined),
    [shell.apps, splitAppId],
  );
  const isSplitView = activeTab.kind === "chat" && !ephemeralCanvasAppId && Boolean(splitApp);
  const hasBlockingAppSurface = activeTab.kind !== "chat" || Boolean(ephemeralCanvasAppId);

  const tools = useMemo(
    () => ({
      apps: shell.apps,
      tabs: shell.tabs,
      defaultTab: shell.defaultTab,
      activeTabId: activeTab.id,
      failed: shell.failed,
      refresh: shell.refresh,
      open: openApp,
      openById,
      selectTab,
      saveTabs: shell.saveTabs,
      active: hasBlockingAppSurface,
    }),
    [shell.apps, shell.tabs, shell.defaultTab, shell.failed, shell.refresh, shell.saveTabs, activeTab.id, openApp, openById, selectTab, hasBlockingAppSurface],
  );
  const [headerActionsHost, setHeaderActionsHost] = useState<HTMLDivElement | null>(null);
  const attachRoot = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    setOverlayHost(node);
  }, []);
  const roomSize = useRoomSize(rootRef, space);
  const canDockPanel = roomSize.width >= ROOM_PANEL_DOCK_MIN_PX;
  useEffect(() => {
    if (canDockPanel && panelOverlayOpen) setPanelOverlayOpen(false);
  }, [canDockPanel, panelOverlayOpen]);
  const hasMeasured = roomSize.width > 0 && roomSize.height > 0;
  const layout: CompanionRoomLayout = useMemo(
    () =>
      resolveCompanionRoomLayout({
        rootWidth: roomSize.width,
        rootHeight: roomSize.height,
        chatWidthPercent,
        artAspect: showIllustration ? aspect : 0,
        panelPreferredOpen,
        panelOverlayOpen,
      }),
    [roomSize.width, roomSize.height, chatWidthPercent, showIllustration, aspect, panelPreferredOpen, panelOverlayOpen],
  );
  const panelVisible = layout.panelMode !== "closed";
  const [panelVisited, setPanelVisited] = useState(false);
  useEffect(() => {
    if (panelVisible) setPanelVisited(true);
  }, [panelVisible]);
  const openRecordsPanel = useCallback(() => {
    if (roomSize.width >= ROOM_PANEL_DOCK_MIN_PX) setPanelPreferredOpen(true);
    else setPanelOverlayOpen(true);
  }, [roomSize.width, setPanelPreferredOpen]);
  const closeRecordsPanel = useCallback(() => {
    if (layout.panelMode === "overlay") setPanelOverlayOpen(false);
    else setPanelPreferredOpen(false);
  }, [layout.panelMode, setPanelPreferredOpen]);
  const hasTasks = Boolean(panel.leads.length || panel.finished.length || panel.held.length || panel.dismissed?.length);
  const hasPendingHeldHidden = panel.held.length > 0 && (!layout.showInlineTasks || isSplitView || hasBlockingAppSurface);
  const splitLayout = useMemo(
    () =>
      isSplitView
        ? resolveCompanionSplitLayout({
            spaceWidth: layout.spaceWidth,
            railWidth: layout.railWidth,
            showRail: timelineVisible,
          })
        : null,
    [isSplitView, layout.spaceWidth, layout.railWidth, timelineVisible],
  );
  useEffect(() => {
    if (!tasksOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTasksOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tasksOpen]);
  const inHeader = headerActionsHost !== null;
  const actionButtonVariant = inHeader ? "ghost" : "outline";
  const actionButtonClass = inHeader
    ? "size-8 text-muted-foreground hover:text-foreground"
    : "size-8 bg-card text-muted-foreground shadow-xs";
  const roomControls = (
    <>
      {environmentId ? (
        <RoomTabBar
          tabs={shell.tabs}
          defaultTab={shell.defaultTab}
          activeTabId={activeTab.id}
          apps={shell.apps ?? []}
          fresh={shell.fresh}
          busy={shell.busy}
          onSelectTab={selectTab}
          onSaveTabs={shell.saveTabs}
        />
      ) : null}
      <Menu>
        <MenuTrigger
          data-rubato-room-more=""
          aria-label={roomOptionsLabel}
          title={roomOptionsLabel}
          render={<Button type="button" size="icon" variant={actionButtonVariant} className={`relative ${actionButtonClass}`} />}
        >
          <EllipsisIcon aria-hidden="true" />
          {hasPendingHeldHidden ? (
            <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-warning-foreground" />
          ) : null}
        </MenuTrigger>
        <MenuPopup align="end">
          {hasSearch ? (
            <MenuItem
              data-rubato-room-menu-search=""
              onClick={() => {
                if (activeTab.kind !== "chat" || ephemeralCanvasAppId) selectTab(chatTabId);
                searchHandlerRef.current?.();
              }}
            >
              <SearchIcon aria-hidden="true" />
              {searchConversationLabel}
            </MenuItem>
          ) : null}
          {hasTasks ? (
            <MenuItem data-rubato-room-menu-tasks="" onClick={() => setTasksOpen((open) => !open)}>
              {panel.held.length ? <CircleAlertIcon className="text-warning-foreground" /> : <ListChecksIcon aria-hidden="true" />}
              {manageTasksLabel}
            </MenuItem>
          ) : null}
          <MenuItem data-rubato-room-menu-timeline="" onClick={toggleTimeline}>
            <PanelLeftIcon aria-hidden="true" />
            {timelineVisible ? hideTimelineLabel : showTimelineLabel}
          </MenuItem>
          <MenuItem data-rubato-room-menu-illustration="" onClick={toggleIllustration}>
            {illustrationVisible ? <ImageOffIcon aria-hidden="true" /> : <ImageIcon aria-hidden="true" />}
            {illustrationVisible ? hideIllustrationLabel : showIllustrationLabel}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            data-rubato-segno-panel-open={layout.panelMode === "closed" ? "" : undefined}
            data-rubato-segno-panel-toggle=""
            onClick={layout.panelMode === "closed" ? openRecordsPanel : closeRecordsPanel}
          >
            <NotebookTextIcon aria-hidden="true" />
            {layout.panelMode === "closed" ? showRecordsLabel : hideRecordsLabel}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </>
  );
  const activeChatLeft = splitLayout?.sideBySide ? splitLayout.chatLeft : layout.chatLeft;
  const activeChatWidth = splitLayout?.sideBySide ? splitLayout.chatWidth : layout.chatWidth;
  const spaceStyle = hasMeasured
    ? ({
        "--rubato-room-chat-left": `${activeChatLeft}px`,
        "--rubato-room-chat-width": `${activeChatWidth}px`,
      } as CSSProperties)
    : undefined;
  const mountedAppIds = useMemo(() => {
    const ids = new Set<string>(visitedAppIds);
    if (splitAppId) ids.add(splitAppId);
    if (ephemeralCanvasAppId) ids.add(ephemeralCanvasAppId);
    if (activeTab.kind === "app" && activeTab.appId) ids.add(activeTab.appId);
    return [...ids];
  }, [visitedAppIds, splitAppId, ephemeralCanvasAppId, activeTab]);
  return (
    <RoomApps.Provider value={tools}>
    <CompanionSpace.Provider value={identity}>
    <CompanionOverlayHostContext.Provider value={overlayHost}>
    <CompanionHeaderSearchContext.Provider value={registerSearch}>
    <CompanionHeaderActionsSlotContext.Provider value={setHeaderActionsHost}>
    <div
      ref={attachRoot}
      data-rubato-segno-root=""
      data-rubato-companion-id={identity.id}
      data-rubato-timeline-hidden={timelineVisible ? undefined : ""}
      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
    >
    <div ref={space} data-rubato-segno-space="" style={spaceStyle} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {/* The chat is the ordinary chat at its ordinary width. */}
      <div data-rubato-segno-chat="" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <RoomPanelContext.Provider value={panel}>{children}</RoomPanelContext.Provider>
      </div>
      {/* Progress belongs at the composer. Only messages held for approval need to stay
          visible on the stage; task management and history are still available on demand. */}
      {layout.stageWidth > 0 && !isSplitView && !hasBlockingAppSurface ? (
        <aside
          data-rubato-segno-stage={layout.showInlineTasks ? "full" : "compact"}
          aria-label={identity.title}
          style={{ left: layout.stageLeft, width: layout.stageWidth }}
          className="pointer-events-none absolute top-[var(--workspace-topbar-height,3.25rem)] bottom-0 flex min-h-0 flex-col"
        >
          {layout.showArt ? (
            <div
              className="absolute bottom-0 left-0"
              style={{ width: layout.artWidth, height: layout.artHeight }}
              data-rubato-segno-state={state ?? undefined}
            >
              <SegnoArt art={art} state={state} onAspect={setAspect} />
            </div>
          ) : null}
          {layout.showInlineTasks && panel.held.length > 0 ? (
            <div className="pointer-events-auto relative z-10 mt-3 min-h-0 w-full max-w-[30rem] shrink-0">
              <SegnoTaskPanel
                environmentId={environmentId}
                panel={panel}
                maxHeight={layout.inlineTaskMaxHeight}
                onChanged={() => void refresh()}
              />
            </div>
          ) : null}
        </aside>
      ) : null}
      {headerActionsHost ? (
        createPortal(roomControls, headerActionsHost)
      ) : (
        <div className="absolute top-[3.4rem] right-3 z-20 flex gap-1.5">{roomControls}</div>
      )}
      {activeTab.kind === "apps" && !ephemeralCanvasAppId && environmentId ? (
        <AppsGridView
          apps={shell.apps}
          tabs={shell.tabs}
          defaultTab={shell.defaultTab}
          failed={shell.failed}
          busy={shell.busy}
          onOpenApp={handleOpenFromGrid}
          onChangeApp={handleChangeApp}
          onSaveTabs={shell.saveTabs}
          onRefresh={shell.refresh}
        />
      ) : null}
      {environmentId && mountedAppIds.map((appId) => {
        const app = shell.apps?.find((item) => item.id === appId);
        const isEphemeralCanvas = ephemeralCanvasAppId === appId;
        const isTabCanvas = !ephemeralCanvasAppId && activeTab.kind === "app" && activeTab.appId === appId;
        const isSplit = !ephemeralCanvasAppId && activeTab.kind === "chat" && splitAppId === appId;
        const isVisible = !hiddenRoom && (isEphemeralCanvas || isTabCanvas || isSplit);
        const variant = isEphemeralCanvas || isTabCanvas ? "canvas" : "split";
        if (!app) {
          if (!isVisible) return null;
          return (
            <div
              key={`${environmentId}:${companionId}:missing:${appId}`}
              data-rubato-apps-canvas=""
              className="flex items-center justify-center bg-background p-6 text-sm text-muted-foreground"
            >
              {shell.loaded ? missingAppLabel : loadingLabel}
            </div>
          );
        }
        return (
          <Activity key={`${environmentId}:${companionId}:app:${appId}`} mode={isVisible ? "visible" : "hidden"}>
            <AppRunner
              room={{ environmentId, companionId }}
              app={app}
              threadId={choice?.threadId ?? null}
              variant={variant}
              splitRect={
                variant === "split" && splitLayout
                  ? { sideBySide: splitLayout.sideBySide, left: splitLayout.appLeft, width: splitLayout.appWidth }
                  : undefined
              }
              width={layout.spaceWidth}
              initialFull={fullAppId === appId}
              onOpenApp={(params) => openById(params.appId, params.mode)}
              onTabsChanged={shell.refresh}
              onTweak={variant === "canvas" ? () => {
                setEphemeralCanvasAppId(undefined);
                setFullAppId(undefined);
                setSplitAppId(app.id);
                userPickedTabRef.current = true;
                setActiveTabId(chatTabId);
              } : undefined}
              close={
                variant === "split"
                  ? () => {
                      setSplitAppId(undefined);
                      if (fullAppId === appId) setFullAppId(undefined);
                      setVisitedAppIds((current) =>
                        current.filter((id) => id !== appId || shell.tabs.some((tab) => tab.kind === "app" && tab.appId === appId)),
                      );
                    }
                  : isEphemeralCanvas
                    ? () => {
                        setEphemeralCanvasAppId(undefined);
                        if (fullAppId === appId) setFullAppId(undefined);
                      }
                    : undefined
              }
            />
          </Activity>
        );
      })}
      {tasksOpen && hasTasks ? (
        <>
          <div
            className="absolute inset-0 z-24 [-webkit-app-region:no-drag]"
            onClick={() => setTasksOpen(false)}
          />
          <div
            data-rubato-segno-panel-popover=""
            className="absolute top-[calc(var(--workspace-topbar-height,3.25rem)+0.375rem)] right-3 z-25 w-88 max-w-[calc(100%-1.5rem)] [-webkit-app-region:no-drag]"
          >
            <SegnoTaskPanel environmentId={environmentId} panel={panel} onChanged={() => void refresh()} />
          </div>
        </>
      ) : null}
    </div>
    {/* Do not mount a never-opened panel. After the first visit, hiding it pauses
        its effects without losing the answer being edited when the room narrows. */}
    {panelVisible || panelVisited ? (
      <Activity key={JSON.stringify([environmentId, companionId])} mode={panelVisible ? "visible" : "hidden"}>
        <RubatoSegnoPanel
          environmentId={environmentId}
          companionId={companionId}
          companionTitle={identity.title}
          threadId={choice?.threadId ?? null}
          mode={layout.panelMode === "overlay" ? "overlay" : "docked"}
          width={layout.panelMode === "docked" ? layout.panelWidth : undefined}
          onClose={closeRecordsPanel}
        />
      </Activity>
    ) : null}
    </div>
    </CompanionHeaderActionsSlotContext.Provider>
    </CompanionHeaderSearchContext.Provider>
    </CompanionOverlayHostContext.Provider>
    </CompanionSpace.Provider>
    </RoomApps.Provider>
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
  maxHeight,
  onChanged,
}: {
  environmentId: ReturnType<typeof useReadyEnvironmentId>;
  panel: SegnoPanel;
  maxHeight?: number | undefined;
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
      style={maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      className="mb-3 flex max-h-[min(58vh,36rem)] shrink-0 flex-col overflow-hidden bg-card text-card-foreground"
    >
      <header className="px-4 pt-3 pb-2.5 font-semibold text-[14px] tracking-[-0.01em]">
        Manage tasks
      </header>
      <div className="flex min-h-0 flex-col overflow-x-hidden overflow-y-auto">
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
            Nothing to review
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
                <span className="truncate font-medium">Dismissed</span>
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
      const answer = await rubatoCompanion.thread(environmentId, sessionId).catch(() => ({ threadId: null }));
      const params = workTarget(environmentId, answer);
      if (!params) return;
      await navigate({ to: "/$environmentId/$threadId", params });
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
  const promoteLabel = useUiText("Move to main list");
  const moveLabel = useUiText("Move to companion");
  const ordinaryTag = useUiText("Main thread");
  const tag = leadTag(lead.state);
  const project = projectOf(lead.cwd);
  const detail: DetailPart[] = [
    ...(lead.summary ? [{ text: lead.summary, raw: true }] : []),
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
    ...(item.summary ? [{ text: item.summary, raw: true }] : []),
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
  const promoteLabel = useUiText("Move to main list");
  const moveLabel = useUiText("Move to companion");
  const ordinaryTag = useUiText("Main thread");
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
