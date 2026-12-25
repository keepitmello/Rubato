// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { CompanionTimeline, CompanionTimelineMatch } from "@t3tools/shared/rubatoCompanionTimeline";
import { companionRailTicks } from "@t3tools/shared/rubatoCompanionTimelineUi";
import { RAIL_WIDTH, ROOM_RIGHT, ROOM_SIDE, roomLayout } from "./roomLayout";
import { roomItems, type RoomMessageInput } from "./roomModel";
import {
  EARLIER_SCROLL_MIN_OFFSET_PX,
  EARLIER_SCROLL_MIN_PX,
  matchingBubbles,
  matchPieces,
  nearEarlierEdge,
  nextHit,
  oldestRoomDay,
  planEarlierLoad,
  railLayout,
  targetIndex,
  tickAt,
} from "./roomTimelineModel";
import { useRoomHistoryScroll, useRoomJump, useRoomTimeline, type LoadThroughOutcome, type RoomTimeline } from "./useRoomTimeline";

const post = vi.hoisted(() => vi.fn());
vi.mock("./rubatoHttp", () => ({ postRubato: post }));
vi.mock("./copy", () => ({ copy: {} }));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
const days = [1, 2, 4, 5, 8, 9, 11].map(d => {
  const dayKey = `2026-12-${String(d).padStart(2, "0")}`;
  const firstAt = dayKey + "T09:00:00.000Z";
  return { dayKey, firstAt, lastAt: firstAt, turnCount: 1, eventCount: 0, matchCount: 0 };
});
const hits: CompanionTimelineMatch[] = days.map(({ dayKey, firstAt }, index) => ({
  dayKey, entryId: `m${index}`, messageId: `m${index}`, createdAt: firstAt, preview: "회의",
}));
const messages: RoomMessageInput[] = hits.map(hit => ({ id: hit.messageId, createdAt: hit.createdAt, text: hit.preview,
  role: "user", streaming: false }));

describe("phone timeline geometry", () => {
  it("keeps the compact pitch, fits a keyboard and clamps a scrub on either end", () => {
    const { height, pitch, strip } = railLayout(24, 600);
    expect(height).toBe(240);
    expect(pitch).toBe(7.5);
    expect(railLayout(5, 600).pitch).toBe(pitch);
    expect(railLayout(24, 178).height).toBe(178);
    expect([-10, 0, pitch, strip + 50].map(y => tickAt(y, 24, pitch))).toEqual([0, 0, 1, 23]);
    for (const width of [312, 360, 402, 680]) {
      expect(ROOM_RIGHT - RAIL_WIDTH).toBeGreaterThanOrEqual(8);
      expect(ROOM_SIDE + roomLayout(width, 1.8, 0, false).blockWidth + ROOM_RIGHT).toBeLessThanOrEqual(width);
    }
  });
});

describe("timeline navigation", () => {
  it("opens three active days, extends to the chosen day and retains older pages", () => {
    expect(oldestRoomDay(days, 1, null)).toBe(days[4]);
    expect(oldestRoomDay(days, 1, days[2]!.dayKey)).toBe(days[2]);
    expect(oldestRoomDay(days, 2, days[6]!.dayKey)).toBe(days[1]);
    expect(oldestRoomDay([], 1, null)).toBeUndefined();
  });
  it("finds the actual split reply paragraph in the inverted feed and escapes literal punctuation", () => {
    const rows = roomItems([{ ...messages[0]!, role: "assistant", text: "First.\n\nMeeting (A+B)." }], []).reverse();
    expect(rows[targetIndex(rows, "m0", "(a+b)")]?.id).toBe("m0#1");
    expect([...matchingBubbles(rows, new Set(["m0"]), "(a+b)")]).toEqual(["m0#1"]);
    expect(rows[targetIndex(rows, "m0", "")]?.id).toBe("m0");
    expect(targetIndex(rows, "unloaded", "")).toBe(-1);
    expect(matchPieces("회의 (A+B). (a+b)", "(a+b)")).toEqual(["회의 ", "(A+B)", ". ", "(a+b)", ""]);
    expect(nextHit(hits, "m0", -1)).toBe(hits.at(-1));
    expect(nextHit(hits, "m6", 1)).toBe(hits[0]);
  });
  it("keeps the selected match even on a day with hundreds of bubbles", () => {
    const ticks = Array.from({ length: 301 }, (_, i) => ({ ...hits[0]!, entryId: `${i}`, role: "assistant" as const }));
    const marks = companionRailTicks(ticks, [ticks[245]!], "245");
    expect(marks.length).toBe(24);
    expect(marks.find(mark => mark.active)?.tick.entryId).toBe("245");
  });
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); post.mockReset(); });
it("loads the opening range and jumps to a distant search hit without visiting intermediate days", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const through = vi.fn(async (_entry: string) => true);
  const root = createRoot(document.createElement("div"));
  let timeline!: RoomTimeline;
  let feed = messages.slice(-1);
  function Probe() {
    timeline = useRoomTimeline({ environmentId: "mac" as EnvironmentId, threadId: "room" as ThreadId,
      visible: true, pages: 1, messages: feed, hasEarlier: true, loading: false, loadThrough: through });
    return null;
  }
  post.mockImplementation(async (_env, _route, _action, { dayKey, query }): Promise<CompanionTimeline> => {
    const tick = hits.find(m => m.dayKey === dayKey) ?? hits.at(-1)!;
    return { dayKey: tick.dayKey, days, ticks: [{ ...tick, role: "assistant" }], matches: query ? [hits[0]!, hits[5]!] : [] };
  });
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(through).toHaveBeenCalledExactlyOnceWith("m4");
    feed = messages.slice(4);
    await act(async () => root.render(createElement(Probe)));
    await act(async () => timeline.changeText("회의"));
    await act(async () => { await vi.advanceTimersByTimeAsync(180); });
    expect(timeline.destination?.entryId).toBe("m0");
    expect(through.mock.calls).toEqual([["m4"], ["m0"]]);
    expect(timeline.active).toBe(0);
    feed = messages;
    await act(async () => root.render(createElement(Probe)));
    await act(async () => timeline.step(-1));
    expect(timeline.destination?.entryId).toBe("m5");
    expect(through).toHaveBeenCalledTimes(2);
    await act(async () => timeline.changeText(""));
    expect(timeline.matches).toEqual([]);
    expect(timeline.destination).toBeNull();
    await act(async () => timeline.flip(hits[2]!.dayKey, false));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(timeline.destination?.entryId).toBe("m2");
  } finally {
    await act(async () => root.unmount());
  }
});

it("mounts an estimated list window for an unmeasured destination and cancels retries on manual scroll", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const rows = roomItems(messages, []).reverse();
  const scrollToIndex = vi.fn(), scrollToOffset = vi.fn();
  const list = { current: { scrollToIndex, scrollToOffset } } as unknown as Parameters<typeof useRoomJump>[2];
  const target = { query: "회의", destination: hits[0] } as unknown as RoomTimeline;
  const root = createRoot(document.createElement("div"));
  let retry!: ReturnType<typeof useRoomJump>;
  function Probe({ canceled }: { canceled: boolean }) {
    retry = useRoomJump(canceled ? { ...target, destination: null } : target, rows, list, 190, 80);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe, { canceled: false })));
    await vi.advanceTimersByTimeAsync(40);
    const index = rows.findIndex(item => item.id === "m0");
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index, viewPosition: 0.5, viewOffset: -55 }));
    retry({ index, averageItemLength: 65 });
    await vi.advanceTimersByTimeAsync(100);
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 65 * index, animated: false });
    expect(scrollToIndex).toHaveBeenCalledTimes(2);
    retry({ index, averageItemLength: 65 });
    await act(async () => root.render(createElement(Probe, { canceled: true })));
    await vi.advanceTimersByTimeAsync(100);
    expect(scrollToIndex).toHaveBeenCalledTimes(2);
    scrollToIndex.mockClear();
    scrollToOffset.mockClear();
    await act(async () => root.render(createElement(Probe, { canceled: false })));
    await vi.advanceTimersByTimeAsync(40);
    for (let i = 0; i < 9; i++) {
      retry({ index, averageItemLength: 65 });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(scrollToIndex).toHaveBeenCalledTimes(9);
    expect(scrollToOffset).toHaveBeenCalledTimes(8);
    retry({ index, averageItemLength: 999 });
    expect(scrollToOffset).toHaveBeenCalledTimes(8);
  } finally {
    await act(async () => root.unmount());
  }
});

describe("upward-scroll lazy loading geometry and planner", () => {
  it("detects when an inverted list is scrolled up near the older edge without misfiring at rest", () => {
    expect(nearEarlierEdge({ offsetY: 0, contentHeight: 2000, viewportHeight: 800 })).toBe(false);
    expect(nearEarlierEdge({ offsetY: 0, contentHeight: 850, viewportHeight: 800 })).toBe(false);
    expect(nearEarlierEdge({ offsetY: 0, contentHeight: 400, viewportHeight: 800 })).toBe(false);
    // Still far from the older edge: remaining = 2000 - (500 + 800) = 700 > max(360, 400)
    expect(nearEarlierEdge({ offsetY: 500, contentHeight: 2000, viewportHeight: 800 })).toBe(false);
    // Within half-viewport threshold (remaining = 400 <= 400)
    expect(nearEarlierEdge({ offsetY: 800, contentHeight: 2000, viewportHeight: 800 })).toBe(true);
    // Within EARLIER_SCROLL_MIN_PX on a short viewport (viewport = 500 -> threshold = 360)
    expect(nearEarlierEdge({ offsetY: 1140 - EARLIER_SCROLL_MIN_PX, contentHeight: 1640, viewportHeight: 500 })).toBe(true);
    // Barely overflowing list: scrolling past half of maxOffset triggers immediately
    expect(nearEarlierEdge({ offsetY: 15, contentHeight: 820, viewportHeight: 800 })).toBe(true);
    // Short list on iOS overscroll pull: requires pulling past EARLIER_SCROLL_MIN_OFFSET_PX
    expect(nearEarlierEdge({ offsetY: EARLIER_SCROLL_MIN_OFFSET_PX, contentHeight: 400, viewportHeight: 800 })).toBe(false);
    expect(nearEarlierEdge({ offsetY: EARLIER_SCROLL_MIN_OFFSET_PX + 1, contentHeight: 400, viewportHeight: 800 })).toBe(true);
    // Invalid measurements never trigger
    expect(nearEarlierEdge({ offsetY: 100, contentHeight: 0, viewportHeight: 800 })).toBe(false);
    expect(nearEarlierEdge({ offsetY: Number.NaN, contentHeight: 2000, viewportHeight: 800 })).toBe(false);
  });

  it("chooses the right pagination action across scroll, press, error, jump, and fallback states", () => {
    const base = {
      trigger: "scroll" as const,
      busy: false,
      hasError: false,
      hasDestination: false,
      ready: true,
      hasMoreHistory: true,
      morePages: 2 as number | null,
      needPage: false,
      hasTimelineIndex: true,
      hasHiddenFallbackPage: false,
    };
    expect(planEarlierLoad(base)).toEqual({ kind: "set-pages", pages: 2 });
    expect(planEarlierLoad({ ...base, busy: true })).toEqual({ kind: "none" });
    expect(planEarlierLoad({ ...base, hasDestination: true })).toEqual({ kind: "none" });
    expect(planEarlierLoad({ ...base, hasError: true })).toEqual({ kind: "none" });
    expect(planEarlierLoad({ ...base, needPage: true, ready: false })).toEqual({ kind: "none" });
    // Explicit retry after a timeline page error retries the pending day boundary instead of skipping pages
    expect(planEarlierLoad({ ...base, trigger: "press", hasError: true, needPage: true })).toEqual({ kind: "retry-timeline" });
    // Tail beyond the indexed days falls back to direct server pagination when ready
    expect(planEarlierLoad({ ...base, morePages: null })).toEqual({ kind: "load-server" });
    expect(planEarlierLoad({ ...base, morePages: null, ready: false })).toEqual({ kind: "none" });
    // Older server without timeline index reveals locally buffered pages first, then hits server
    expect(planEarlierLoad({ ...base, morePages: null, hasTimelineIndex: false, hasHiddenFallbackPage: true })).toEqual({
      kind: "increment-pages",
    });
    expect(planEarlierLoad({ ...base, morePages: null, hasTimelineIndex: false, hasHiddenFallbackPage: false })).toEqual({
      kind: "load-server",
    });
    expect(planEarlierLoad({ ...base, morePages: null, hasMoreHistory: false })).toEqual({ kind: "none" });
  });
});

it("lazy-loads older pages sequentially when scrolling up in a timeline-indexed companion room", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  const daysWithEntries = days.map((day, index) => ({ ...day, firstEntryId: `m${index}` }));
  post.mockImplementation(async (_env, _route, _action, { dayKey }): Promise<CompanionTimeline> => {
    const tick = hits.find(m => m.dayKey === dayKey) ?? hits.at(-1)!;
    return { dayKey: tick.dayKey, days: daysWithEntries, ticks: [{ ...tick, role: "assistant" }], matches: [] };
  });
  let feed = messages.slice(4); // Opening 3 active days (m4..m6) already loaded
  let hasMoreHistory = true;
  let historyLoading = false;
  let historyError: string | null = null;
  let scrollApi!: ReturnType<typeof useRoomHistoryScroll>;
  let timelineApi!: RoomTimeline;
  let currentPages = 1;
  const loadThrough = vi.fn(async (entryId: string): Promise<LoadThroughOutcome> => {
    const index = messages.findIndex((m) => m.id === entryId);
    if (index >= 0) {
      feed = messages.slice(index);
      hasMoreHistory = index > 0;
    }
    return "loaded";
  });
  const loadServerPage = vi.fn(async (): Promise<LoadThroughOutcome> => "loaded");
  function Probe() {
    const [pages, setPages] = useState(1);
    currentPages = pages;
    timelineApi = useRoomTimeline({
      environmentId: "mac" as EnvironmentId,
      threadId: "room" as ThreadId,
      visible: true,
      pages,
      messages: feed,
      hasEarlier: hasMoreHistory,
      loading: historyLoading,
      ready: true,
      loadThrough,
    });
    scrollApi = useRoomHistoryScroll({
      history: { hasMoreHistory, loading: historyLoading, error: historyError },
      ready: true,
      timeline: timelineApi,
      messages: feed,
      historyPages: pages,
      setHistoryPages: setPages,
      loadServerPage,
    });
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(loadThrough).not.toHaveBeenCalled();
    // Mount-time onEndReached or offset 0 must never trigger before the user scrolls up
    await act(async () => {
      scrollApi.onEndReached();
      scrollApi.onScroll({ offsetY: 0, contentHeight: 2000, viewportHeight: 800 });
    });
    expect(currentPages).toBe(1);
    expect(loadThrough).not.toHaveBeenCalled();

    // User drags up near the visual top -> loads page 2 (through m1)
    await act(async () => {
      scrollApi.onScrollBeginDrag();
      scrollApi.onScroll({ offsetY: 900, contentHeight: 2000, viewportHeight: 800 });
    });
    expect(currentPages).toBe(2);
    // Rapid scroll events before layout grows must not double-bump to page 3
    await act(async () => {
      scrollApi.onScroll({ offsetY: 950, contentHeight: 2000, viewportHeight: 800 });
      scrollApi.onEndReached();
    });
    expect(currentPages).toBe(2);
    await act(async () => root.render(createElement(Probe)));
    expect(loadThrough.mock.calls).toEqual([["m1"]]);

    // Layout grows with the older rows; scrolling up to the new top loads page 3 (through m0)
    await act(async () => {
      scrollApi.onContentSizeChange(390, 3600);
      scrollApi.onScroll({ offsetY: 2500, contentHeight: 3600, viewportHeight: 800 });
    });
    expect(currentPages).toBe(3);
    await act(async () => root.render(createElement(Probe)));
    expect(loadThrough.mock.calls).toEqual([["m1"], ["m0"]]);
    expect(hasMoreHistory).toBe(false);

    // Reached the start of the conversation: further scrolling does nothing
    await act(async () => {
      scrollApi.onContentSizeChange(390, 4400);
      scrollApi.onScroll({ offsetY: 3400, contentHeight: 4400, viewportHeight: 800 });
    });
    expect(currentPages).toBe(3);
    expect(loadThrough).toHaveBeenCalledTimes(2);
    expect(loadServerPage).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("resets timeline load guards across connecting->live, busy results, empty initial feed, and manual error retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  const daysWithEntries = days.map((day, index) => ({ ...day, firstEntryId: `m${index}` }));
  post.mockResolvedValue({ dayKey: daysWithEntries.at(-1)!.dayKey, days: daysWithEntries, ticks: [], matches: [] });
  const outcomes: LoadThroughOutcome[] = ["busy", "error", "loaded"];
  const loadThrough = vi.fn(async (_entry: string): Promise<LoadThroughOutcome> => outcomes.shift() ?? "loaded");
  let ready = false;
  let loading = false;
  let error: string | null = null;
  let feed: RoomMessageInput[] = [];
  let timelineApi!: RoomTimeline;
  let scrollApi!: ReturnType<typeof useRoomHistoryScroll>;
  function Probe() {
    const [pages, setPages] = useState(1);
    timelineApi = useRoomTimeline({
      environmentId: "mac" as EnvironmentId,
      threadId: "room" as ThreadId,
      visible: true,
      pages,
      messages: feed,
      hasEarlier: true,
      loading,
      ready,
      loadThrough,
    });
    scrollApi = useRoomHistoryScroll({
      history: { hasMoreHistory: true, loading, error },
      ready,
      timeline: timelineApi,
      messages: feed,
      historyPages: pages,
      setHistoryPages: setPages,
      loadServerPage: async () => "loaded",
    });
    return null;
  }
  try {
    // While not ready (cached/synchronizing), empty feed + hasEarlier still knows needPage=true but waits
    await act(async () => root.render(createElement(Probe)));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(timelineApi.needPage).toBe(true);
    expect(loadThrough).not.toHaveBeenCalled();

    // Once live, first attempt returns "busy" while another load is running -> guard resets
    ready = true;
    await act(async () => root.render(createElement(Probe)));
    expect(loadThrough).toHaveBeenCalledTimes(1);
    loading = true;
    await act(async () => root.render(createElement(Probe)));
    loading = false;
    await act(async () => root.render(createElement(Probe)));
    // Retried automatically after busy cleared; second attempt returns "error"
    expect(loadThrough).toHaveBeenCalledTimes(2);

    // On error, scrolling up does not spam retries; pressing Try again retries m4
    error = "offline";
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      scrollApi.onScrollBeginDrag();
      scrollApi.onScroll({ offsetY: 900, contentHeight: 1500, viewportHeight: 800 });
    });
    expect(loadThrough).toHaveBeenCalledTimes(2);
    await act(async () => { scrollApi.onPressEarlier(); });
    expect(loadThrough.mock.calls).toEqual([["m4"], ["m4"], ["m4"]]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("lazy-loads on scroll up without a timeline index (local page reveal then deduped server page fetch) and respects resetScroll/jumps", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  post.mockRejectedValue(new Error("no timeline"));
  const bigFeed: RoomMessageInput[] = Array.from({ length: 65 }, (_, index) => ({
    id: `msg-${index}`,
    role: "user",
    text: `hello ${index}`,
    createdAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(),
    streaming: false,
  }));
  let resolveServer!: (outcome: LoadThroughOutcome) => void;
  const loadServerPage = vi.fn(() => new Promise<LoadThroughOutcome>((resolve) => { resolveServer = resolve; }));
  let destination: RoomTimeline["destination"] = null;
  let scrollApi!: ReturnType<typeof useRoomHistoryScroll>;
  let currentPages = 1;
  function Probe() {
    const [pages, setPages] = useState(1);
    currentPages = pages;
    scrollApi = useRoomHistoryScroll({
      history: { hasMoreHistory: true, loading: false, error: null },
      ready: true,
      timeline: {
        firstAt: undefined,
        morePages: null,
        needPage: false,
        loadingEarlier: false,
        destination,
        retryEarlier: vi.fn(),
      },
      messages: bigFeed,
      historyPages: pages,
      setHistoryPages: setPages,
      loadServerPage,
    });
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    // During a jump destination, scroll events near the top do not trigger loading
    destination = hits[0]!;
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      scrollApi.onScroll({ offsetY: 900, contentHeight: 1600, viewportHeight: 800 });
    });
    expect(currentPages).toBe(1);

    // After destination clears, trackpad/wheel upward scroll (without onScrollBeginDrag) reveals hidden local page (65 > 50)
    destination = null;
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      scrollApi.onScroll({ offsetY: 1100, contentHeight: 1600, viewportHeight: 800 });
    });
    expect(currentPages).toBe(2);
    expect(loadServerPage).not.toHaveBeenCalled();

    // resetScroll (from toEnd) disables onEndReached until user scrolls up again
    await act(async () => {
      scrollApi.onContentSizeChange(390, 2600);
      scrollApi.resetScroll();
      scrollApi.onEndReached();
    });
    expect(loadServerPage).not.toHaveBeenCalled();

    // Scrolling up again after local pages are exhausted calls loadServerPage once even under rapid scroll events
    await act(async () => {
      scrollApi.onScrollBeginDrag();
      scrollApi.onScroll({ offsetY: 1600, contentHeight: 2600, viewportHeight: 800 });
      scrollApi.onScroll({ offsetY: 1650, contentHeight: 2600, viewportHeight: 800 });
      scrollApi.onEndReached();
    });
    expect(loadServerPage).toHaveBeenCalledTimes(1);
    expect(scrollApi.loading).toBe(true);
    await act(async () => {
      resolveServer("loaded");
      await Promise.resolve();
    });
    expect(currentPages).toBe(3);
    expect(scrollApi.loading).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});
