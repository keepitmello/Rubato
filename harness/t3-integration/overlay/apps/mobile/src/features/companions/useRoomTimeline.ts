import { samePayload } from "../../lib/rubatoPollSnapshot";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { CompanionTimeline, CompanionTimelineMatch } from "@t3tools/shared/rubatoCompanionTimeline";
import { companionDayKey } from "@t3tools/shared/rubatoCompanionTimelineUi";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Alert, type FlatList } from "react-native";
import { copy } from "./copy";
import { roomLaunchAfter, type RoomItem, type RoomMessageInput } from "./roomModel";
import { nearEarlierEdge, nextHit, oldestRoomDay, planEarlierLoad, ROOM_RECENT_DAYS, targetIndex, type InvertedScrollMetrics } from "./roomTimelineModel";
import { startRoomPoll } from "./roomPoll";
import { postRubato } from "./rubatoHttp";

type Destination = Pick<CompanionTimelineMatch, "dayKey" | "entryId" | "messageId">;
const EMPTY: CompanionTimeline = { days: [], dayKey: null, matches: [], ticks: [] };

export type LoadThroughOutcome = boolean | "loaded" | "noop" | "busy" | "error";

export function useRoomTimeline(input: {
  environmentId: EnvironmentId; threadId: ThreadId; visible: boolean; pages: number;
  messages: readonly RoomMessageInput[]; hasEarlier: boolean; loading: boolean;
  ready?: boolean;
  loadThrough: (entryId: string) => Promise<LoadThroughOutcome>;
}) {
  const { environmentId, threadId, visible, pages, messages, hasEarlier, loading, loadThrough } = input;
  const ready = input.ready ?? true;
  const [text, setText] = useState("");
  const query = text.trim();
  const [dayKey, setDay] = useState<string>();
  const [earliest, setEarliest] = useState<string | null>(null);
  const [answer, setAnswer] = useState({ query: "", index: EMPTY });
  const [failed, setFailed] = useState(false);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const tracking = useRef(false);
  const pendingFlip = useRef<string | null>(null);
  const firstQuery = useRef("");
  const index = answer.index;
  const matches = answer.query === query ? index.matches : EMPTY.matches;
  const active = matches.length ? Math.max(0, matches.findIndex(hit => hit.entryId === selection)) : -1;
  const activeId = matches[active]?.entryId ?? null;
  const hitIds = useMemo(() => new Set(matches.map(hit => hit.messageId)), [matches]);
  const jump = useCallback((target: Destination, hit: boolean) => {
    pendingFlip.current = null;
    tracking.current = false;
    setDay(target.dayKey);
    setEarliest(old => old && old < target.dayKey ? old : target.dayKey);
    setDestination({ ...target });
    if (hit) setSelection(target.entryId);
  }, []);
  const step = (direction: -1 | 1) => {
    const hit = nextHit(matches, activeId, direction);
    if (hit) jump(hit, true);
  };
  const changeText = useCallback((value: string) => {
    setText(value);
    if (value.trim() === query) return;
    firstQuery.current = "";
    pendingFlip.current = null;
    setSelection(null);
    setFailed(false);
    setDestination(null);
  }, [query]);
  const latestMessage = messages.at(-1);
  const lastMessage = latestMessage?.streaming ? null : latestMessage?.id;
  useEffect(() => {
    if (!visible) return;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      stop = startRoomPoll(30_000, async signal => {
        try {
          const result = await postRubato<CompanionTimeline>(environmentId, "/rubato/companion", "timeline",
            { threadId, dayKey, query }, { signal, waitForConnectionMs: 4_000 });
          if (signal.aborted) return;
          setFailed(false);
          setAnswer(old => old.query === query && samePayload(old.index, result) ? old : { query, index: result });
          if (dayKey && dayKey !== result.dayKey) {
            pendingFlip.current = null;
            setDay(undefined);
          }
          if (query && firstQuery.current !== query && result.matches.length) jump(result.matches[0]!, true);
          firstQuery.current = query;
        } catch {
          if (!signal.aborted) setFailed(true);
        }
      });
    }, 0);
    return () => { clearTimeout(timer); stop?.(); };
  }, [visible, environmentId, threadId, dayKey, query, lastMessage, jump]);

  // The index gives us a boundary even when the initial page is shorter than three active days.
  const oldest = oldestRoomDay(index.days, pages, earliest);
  const firstAt = oldest ? Date.parse(oldest.firstAt) : undefined;
  const oldestKey = oldest?.dayKey;
  const shownDays = oldest ? index.days.length - index.days.indexOf(oldest) : 0;
  const morePages = shownDays < index.days.length ? Math.floor(shownDays / ROOM_RECENT_DAYS) + 1 : null;
  const missing = destination && !messages.some(message => message.id === destination.messageId) ? destination : null;
  const earliestLoadedAt = messages.length > 0 ? Date.parse(messages[0]!.createdAt) : Number.POSITIVE_INFINITY;
  const needPage = hasEarlier && firstAt !== undefined && earliestLoadedAt > firstAt;
  const attempted = useRef<Destination | string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [fetching, setFetching] = useState(false);
  const fetchToken = useRef(0);
  const wasReady = useRef(ready);
  useEffect(() => {
    if (!wasReady.current && ready) attempted.current = null;
    wasReady.current = ready;
  }, [ready]);
  const retryEarlier = useCallback(() => {
    attempted.current = null;
    setRetryNonce((value) => value + 1);
  }, []);
  const firstEntry = oldest?.firstEntryId ?? (index.dayKey === oldestKey ? index.ticks[0]?.entryId : undefined);
  useEffect(() => {
    if (!visible || !ready || loading || !oldestKey || (!missing && !needPage)) return;
    const attempt = missing ?? oldestKey;
    if (attempted.current === attempt) return;
    const abort = new AbortController();
    const { signal } = abort;
    const token = ++fetchToken.current;
    async function load() {
      setFetching(true);
      try {
        const entry = missing?.entryId ?? firstEntry ?? (await postRubato<CompanionTimeline>(environmentId,
          "/rubato/companion", "timeline", { threadId, dayKey: oldestKey }, { signal })).ticks[0]?.entryId;
        if (signal.aborted || !entry) return;
        attempted.current = attempt;
        // The room doesn't draw seams between detached pages. Keep the loaded range contiguous.
        const outcome = await loadThrough(entry);
        if (outcome === "busy") {
          if (attempted.current === attempt) attempted.current = null;
          return;
        }
        const ok = outcome === true || outcome === "loaded" || outcome === "noop";
        if (!ok && missing && attempted.current === attempt) Alert.alert(copy.earlierFailed);
      } catch {
        if (!signal.aborted && missing) Alert.alert(copy.earlierFailed);
      } finally {
        if (fetchToken.current === token) setFetching(false);
      }
    }
    void load();
    return () => abort.abort();
  }, [visible, ready, loading, oldestKey, needPage, missing, firstEntry, environmentId, threadId, loadThrough, retryNonce]);

  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: readonly { item: RoomItem }[] }) => {
    if (!tracking.current) return;
    const middle = viewableItems[Math.floor(viewableItems.length / 2)];
    if (middle) setDay(companionDayKey(middle.item.at));
  }, []);
  const startScroll = useCallback(() => { pendingFlip.current = null; tracking.current = true; setDestination(null); }, []);
  const latest = useCallback(() => { pendingFlip.current = null; tracking.current = false; setDestination(null); setDay(undefined); setEarliest(null); }, []);
  const flip = (key: string, badge: boolean) => {
    const hit = badge && matches.find(match => match.dayKey === key);
    if (hit) return jump(hit, true);
    const first = index.days.find(day => day.dayKey === key)?.firstEntryId;
    if (first) return jump({ dayKey: key, entryId: first, messageId: first }, false);
    tracking.current = false;
    setDay(key);
    setDestination(null);
    pendingFlip.current = key;
  };
  useEffect(() => {
    if (!pendingFlip.current || pendingFlip.current !== dayKey || index.dayKey !== dayKey) return;
    const first = index.ticks[0];
    pendingFlip.current = null;
    if (first) jump({ ...first, dayKey }, false);
  }, [dayKey, index, jump]);
  return { index, matches, active, selection: activeId, hitIds, query, text, changeText, failed, step, flip, jump,
    destination, startScroll, latest, onViewableItemsChanged, firstAt,
    pending: answer.query !== query, morePages, needPage, loadingEarlier: loading || fetching, retryEarlier };
}

export type RoomTimeline = ReturnType<typeof useRoomTimeline>;

/**
 * Drives upward-scroll lazy loading on the inverted companion room FlatList while
 * preventing mount-time misfires, jump interference, and duplicate rapid page bumps.
 */
export function useRoomHistoryScroll(input: {
  readonly history: { readonly hasMoreHistory: boolean; readonly loading: boolean; readonly error: string | null };
  readonly ready: boolean;
  readonly timeline: Pick<RoomTimeline, "firstAt" | "morePages" | "needPage" | "loadingEarlier" | "destination" | "retryEarlier">;
  readonly messages: readonly RoomMessageInput[];
  readonly historyPages: number;
  readonly setHistoryPages: (next: number | ((pages: number) => number)) => void;
  readonly loadServerPage: () => Promise<LoadThroughOutcome>;
}) {
  const latestRef = useRef(input);
  useLayoutEffect(() => { latestRef.current = input; });
  const userScrolledRef = useRef(false);
  const lastOffsetYRef = useRef(0);
  const contentHeightRef = useRef(0);
  const awaitingGrowthRef = useRef<number | null>(null);
  const generation = useRef(0);
  const directLoadingRef = useRef(false);
  const [directLoading, setDirectLoading] = useState(false);

  const trigger = useCallback((source: "scroll" | "press"): boolean => {
    const current = latestRef.current;
    const busy = directLoadingRef.current || current.history.loading || current.timeline.loadingEarlier;
    if (source === "scroll" && (!userScrolledRef.current || awaitingGrowthRef.current !== null)) return false;
    const action = planEarlierLoad({
      trigger: source,
      busy,
      hasError: current.history.error !== null,
      hasDestination: current.timeline.destination !== null,
      ready: current.ready,
      hasMoreHistory: current.history.hasMoreHistory,
      morePages: current.timeline.morePages,
      needPage: current.timeline.needPage,
      hasTimelineIndex: current.timeline.firstAt !== undefined,
      hasHiddenFallbackPage: current.timeline.firstAt === undefined && roomLaunchAfter(current.messages, current.historyPages, false) !== undefined,
    });
    if (action.kind === "none") return false;
    if (source === "scroll") {
      awaitingGrowthRef.current = contentHeightRef.current;
    }
    if (action.kind === "retry-timeline") {
      current.timeline.retryEarlier();
      return true;
    }
    if (action.kind === "set-pages") {
      current.setHistoryPages(action.pages);
      return true;
    }
    if (action.kind === "increment-pages") {
      current.setHistoryPages((pages) => pages + 1);
      return true;
    }
    directLoadingRef.current = true;
    setDirectLoading(true);
    const requested = generation.current;
    void current.loadServerPage()
      .then((outcome) => {
        if (requested === generation.current && (outcome === true || outcome === "loaded")) {
          latestRef.current.setHistoryPages((pages) => pages + 1);
        }
      })
      .catch(() => {})
      .finally(() => {
        directLoadingRef.current = false;
        setDirectLoading(false);
      });
    return true;
  }, []);

  const onScrollBeginDrag = useCallback(() => {
    userScrolledRef.current = true;
    awaitingGrowthRef.current = null;
  }, []);

  const resetScroll = useCallback(() => {
    generation.current++;
    userScrolledRef.current = false;
    awaitingGrowthRef.current = null;
  }, []);

  const onContentSizeChange = useCallback((_width: number, height: number) => {
    contentHeightRef.current = height;
    if (awaitingGrowthRef.current !== null && height > awaitingGrowthRef.current) {
      awaitingGrowthRef.current = null;
    }
  }, []);

  const onScroll = useCallback((metrics: InvertedScrollMetrics) => {
    const current = latestRef.current;
    contentHeightRef.current = metrics.contentHeight;
    if (awaitingGrowthRef.current !== null && metrics.contentHeight > awaitingGrowthRef.current) {
      awaitingGrowthRef.current = null;
    }
    if (current.timeline.destination === null && metrics.offsetY > lastOffsetYRef.current && metrics.offsetY > 0) {
      userScrolledRef.current = true;
    }
    lastOffsetYRef.current = metrics.offsetY;
    if (nearEarlierEdge(metrics)) trigger("scroll");
  }, [trigger]);

  const onEndReached = useCallback(() => {
    if (!userScrolledRef.current) return;
    trigger("scroll");
  }, [trigger]);

  const onPressEarlier = useCallback(() => {
    awaitingGrowthRef.current = null;
    trigger("press");
  }, [trigger]);

  return {
    loading: directLoading || input.history.loading || input.timeline.loadingEarlier,
    onScroll,
    onScrollBeginDrag,
    onEndReached,
    onContentSizeChange,
    onPressEarlier,
    resetScroll,
  };
}

/** Variable-height inverted list: an unmeasured destination first needs a window of rows
 * mounted around its estimated offset. Retry against the current data, never a stale index. */
export function useRoomJump(timeline: RoomTimeline, rows: readonly RoomItem[], list: RefObject<FlatList<RoomItem> | null>,
  header: number, composer: number) {
  const { destination, query } = timeline;
  const index = useMemo(() => destination ? targetIndex(rows, destination.messageId, query) : -1,
    [rows, destination, query]);
  type Failure = { index: number; averageItemLength: number };
  const pending = useRef<((info: Failure) => void) | null>(null);
  const landed = useRef<Destination | null>(null);
  useEffect(() => {
    if (!destination || index < 0 || landed.current === destination) return;
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    const scroll = () => {
      if (!list.current) return;
      // FlatList reports an unmeasured row synchronously. Only move its window when
      // another precise attempt is scheduled, never as a final fallback.
      landed.current = destination;
      list.current.scrollToIndex({ index, viewPosition: 0.5,
        viewOffset: (composer - header) / 2, animated: false });
    };
    pending.current = info => {
      if (info.index !== index || ++tries > 8) return;
      landed.current = null;
      clearTimeout(timer);
      timer = setTimeout(scroll, 90);
      list.current?.scrollToOffset({ offset: info.averageItemLength * index, animated: false });
    };
    timer = setTimeout(scroll, 30);
    return () => { clearTimeout(timer); pending.current = null; };
  }, [destination, index, header, composer, list]);
  return useCallback((info: Failure) => pending.current?.(info), []);
}
