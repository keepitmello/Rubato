import type { EnvironmentId } from "@t3tools/contracts";
import { roomTasks, type PresentationCard, type RoomDelivery, type RoomPanel, type RoomReadState, type RoomTask } from "@t3tools/shared/rubatoRoomDelivery";
import dictionary from "@t3tools/shared/rubatoI18n.ko.json";
import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { RoomItem } from "./roomModel";
import { useProposals } from "./proposalsStore";
import { startRoomPoll } from "./roomPoll";
import { postRubato } from "./rubatoHttp";

// New Rubato strings have no hash in T3's bundled English catalog.
export function useDeliveryCopy() {
  const ko = useLocale().startsWith("ko");
  return useCallback((key: keyof typeof dictionary.exact) => ko ? dictionary.exact[key] : key, [ko]);
}

// The server advances asOf even when nothing on screen changed. Deliver those cursors
// only to the receipt, keeping the room, list and animated rows off the polling render path.
function createRoomReading() {
  let snapshot: RoomReadState | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    publish(value: RoomReadState | null) {
      if (snapshot === value) return;
      snapshot = value;
      for (const listener of listeners) listener();
    },
  };
}
export function RoomReadReceipt(props: {
  readonly environmentId: EnvironmentId;
  readonly companionId: string;
  readonly state: ReturnType<typeof createRoomReading>;
  readonly active: boolean;
  readonly proposalReviewOpen?: boolean;
  readonly items: readonly RoomItem[];
}) {
  const snapshot = useSyncExternalStore(props.state.subscribe, props.state.getSnapshot);
  useMarkRoomRead(props.environmentId, props.companionId, snapshot, props.active && !props.proposalReviewOpen, props.items);
  return null;
}

// RoomBody is keyed by environment + thread. Keep the last good content while reconnecting,
// but never acknowledge a snapshot from the previous visit.
export function useRoomDelivery(environmentId: EnvironmentId, companionId: string, visible: boolean, covered = false) {
  const [tasks, setTasks] = useState<readonly RoomTask[]>([]);
  const [cards, setCards] = useState<readonly PresentationCard[]>([]);
  const [presentKey, setPresentKey] = useState<string | null>(null);
  const selected = presentKey === null ? undefined : cards.find((card) => card.key === presentKey);
  const panelVisible = visible && !covered && !selected;
  const [reading] = useState(createRoomReading);
  const [boundary, setBoundary] = useState<RoomReadState | null>(null);
  const [revision, refresh] = useState(0);
  const chosen = useCallback((card: PresentationCard) => {
    setCards((old) => old.map((item) => item.key === card.key && item.updatedAt <= card.updatedAt ? card : item));
    refresh((n) => n + 1);
  }, []);
  useEffect(() => {
    if (!visible) {
      setBoundary(null);
      reading.publish(null);
      return;
    }
    if (covered) return; // Same visit: keep its unread boundary when the overlay closes.
    return startRoomPoll(5_000, async (signal) => {
      const snapshot = await postRubato<RoomDelivery>(environmentId, "/rubato/companion", "presentations",
        { companionId }, { signal, timeoutMs: 4_000 });
      if (signal.aborted) return false;
      setCards((old) => JSON.stringify(old) === JSON.stringify(snapshot.presentations) ? old : snapshot.presentations);
      setBoundary((old) => old ?? snapshot);
      reading.publish(snapshot);
      return 3_000;
    });
  }, [environmentId, companionId, visible, covered, revision, reading]);
  useEffect(() => {
    if (!panelVisible) return;
    return startRoomPoll(10_000, async (signal) => {
      const panel = await postRubato<RoomPanel>(environmentId, "/rubato/companion", "panel",
        { companionId }, { signal, timeoutMs: 4_000 });
      if (signal.aborted) return false;
      const rows = roomTasks(panel);
      setTasks((old) => JSON.stringify(old) === JSON.stringify(rows) ? old : rows);
      return rows.length ? 3_000 : 10_000;
    });
  }, [environmentId, companionId, panelVisible]);
  return { tasks, cards, reading, boundary, chosen, selected, setPresentKey };
}

/** The full-screen review needs live proposal revisions, not the conversation sources behind it. */
export function useRoomSources(environmentId: EnvironmentId, companionId: string, visible: boolean, covered: boolean) {
  const [reviewId, setReviewId] = useState<string | null>(null);
  const delivery = useRoomDelivery(environmentId, companionId, visible, covered || reviewId !== null);
  const [progressOpen, setProgressOpen] = useState(false);
  useEffect(() => { if (!delivery.tasks.length) setProgressOpen(false); }, [delivery.tasks.length]);
  const front = visible && !covered && !delivery.selected && !progressOpen;
  const proposals = useProposals(environmentId, companionId, front);
  const candidate = proposals.proposals.find((proposal) => proposal.id === reviewId);
  const review = candidate?.kind === "piece" && candidate.status !== "superseded" ? candidate : undefined;
  useEffect(() => {
    // A different device can supersede an open draft without the person pressing Close.
    if (reviewId !== null && !review) setReviewId(null);
  }, [reviewId, review]);
  return { ...delivery, ...proposals, progressOpen, setProgressOpen,
    polling: front && !review, review, setReviewId };
}

/** Only count the first bubble of a split reply. An updated card keeps its stream position
 * but its new delivery belongs at the update time when finding the return boundary. */
export function unreadRow(items: readonly RoomItem[], boundary: RoomReadState | null) {
  if (!boundary?.unreadCount) return;
  const since = Math.max(boundary.lastReadAt, boundary.lastUserMessageAt);
  const arrived = items.flatMap((item) => {
    const at = item.kind === "present" ? item.present.updatedAt :
      item.kind === "bubble" && item.side === "companion" && item.part === 0 ? item.at : 0;
    return at > since && at <= boundary.asOf ? [{ at, id: item.id }] : [];
  });
  return arrived.sort((a, b) => a.at - b.at).slice(-boundary.unreadCount)[0]?.id;
}

export function useMarkRoomRead(environmentId: EnvironmentId, companionId: string, snapshot: RoomReadState | null,
  reading: boolean, items: readonly RoomItem[]) {
  const acknowledged = useRef(0);
  const ready = snapshot && (!snapshot.unreadCount || unreadRow(items, snapshot));
  useEffect(() => {
    if (!snapshot) acknowledged.current = 0;
    if (!reading || !snapshot || !ready || !snapshot.asOf) return;
    if (acknowledged.current && (!snapshot.unreadCount || snapshot.asOf <= acknowledged.current)) return;
    const controller = new AbortController();
    // Don't mark a room while swiping through it. A later poll retries an offline read.
    const timer = setTimeout(() => {
      void postRubato(environmentId, "/rubato/companion", "markRead", { companionId, at: snapshot.asOf },
        { signal: controller.signal, timeoutMs: 4_000 }).then(() => {
          if (!controller.signal.aborted) acknowledged.current = snapshot.asOf;
        }).catch(() => {});
    }, 600);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [environmentId, companionId, snapshot, ready, reading]);
}
