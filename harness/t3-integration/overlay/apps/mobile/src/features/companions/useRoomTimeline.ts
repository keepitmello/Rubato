import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { CompanionTimeline, CompanionTimelineMatch } from "@t3tools/shared/rubatoCompanionTimeline";
import { companionDayKey } from "@t3tools/shared/rubatoCompanionTimelineUi";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Alert, type FlatList } from "react-native";
import { copy } from "./copy";
import type { RoomItem, RoomMessageInput } from "./roomModel";
import { nextHit, oldestRoomDay, ROOM_RECENT_DAYS, targetIndex } from "./roomTimelineModel";
import { startRoomPoll } from "./roomPoll";
import { postRubato } from "./rubatoHttp";

type Destination = Pick<CompanionTimelineMatch, "dayKey" | "entryId" | "messageId">;
const EMPTY: CompanionTimeline = { days: [], dayKey: null, matches: [], ticks: [] };

export function useRoomTimeline(input: {
  environmentId: EnvironmentId; threadId: ThreadId; visible: boolean; pages: number;
  messages: readonly RoomMessageInput[]; hasEarlier: boolean; loading: boolean;
  loadThrough: (entryId: string) => Promise<boolean>;
}) {
  const { environmentId, threadId, visible, pages, messages, hasEarlier, loading, loadThrough } = input;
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
  const changeText = (value: string) => {
    setText(value);
    if (value.trim() === query) return;
    firstQuery.current = "";
    pendingFlip.current = null;
    setSelection(null);
    setFailed(false);
    setDestination(null);
  };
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
          setAnswer({ query, index: result });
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
    }, query && query !== firstQuery.current ? 160 : 0);
    return () => { clearTimeout(timer); stop?.(); };
  }, [visible, environmentId, threadId, dayKey, query, lastMessage, jump]);

  // The index gives us a boundary even when the initial page is shorter than three active days.
  const oldest = oldestRoomDay(index.days, pages, earliest);
  const firstAt = oldest ? Date.parse(oldest.firstAt) : undefined;
  const oldestKey = oldest?.dayKey;
  const shownDays = oldest ? index.days.length - index.days.indexOf(oldest) : 0;
  const morePages = shownDays < index.days.length ? Math.floor(shownDays / ROOM_RECENT_DAYS) + 1 : null;
  const missing = destination && !messages.some(message => message.id === destination.messageId) ? destination : null;
  const needPage = hasEarlier && firstAt !== undefined && Date.parse(messages[0]?.createdAt ?? "") > firstAt;
  const attempted = useRef<Destination | string | null>(null);
  const firstEntry = oldest?.firstEntryId ?? (index.dayKey === oldestKey ? index.ticks[0]?.entryId : undefined);
  useEffect(() => {
    if (!visible || loading || !oldestKey || (!missing && !needPage)) return;
    const attempt = missing ?? oldestKey;
    if (attempted.current === attempt) return;
    const abort = new AbortController();
    const { signal } = abort;
    async function load() {
      const entry = missing?.entryId ?? firstEntry ?? (await postRubato<CompanionTimeline>(environmentId,
        "/rubato/companion", "timeline", { threadId, dayKey: oldestKey }, { signal })).ticks[0]?.entryId;
      if (signal.aborted || !entry) return;
      attempted.current = attempt;
      // The room doesn't draw seams between detached pages. Keep the loaded range contiguous.
      if (!await loadThrough(entry) && missing && attempted.current === attempt) Alert.alert(copy.earlierFailed);
    }
    void load().catch(() => { if (!signal.aborted && missing) Alert.alert(copy.earlierFailed); });
    return () => abort.abort();
  }, [visible, loading, oldestKey, needPage, missing, firstEntry, environmentId, threadId, loadThrough]);

  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: readonly { item: RoomItem }[] }) => {
    if (!tracking.current) return;
    const middle = viewableItems[Math.floor(viewableItems.length / 2)];
    if (middle) setDay(companionDayKey(middle.item.at));
  }, []);
  const startScroll = useCallback(() => { pendingFlip.current = null; tracking.current = true; setDestination(null); }, []);
  const latest = useCallback(() => { pendingFlip.current = null; tracking.current = false; setDestination(null); setDay(undefined); }, []);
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
    pending: answer.query !== query, morePages };
}

export type RoomTimeline = ReturnType<typeof useRoomTimeline>;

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
