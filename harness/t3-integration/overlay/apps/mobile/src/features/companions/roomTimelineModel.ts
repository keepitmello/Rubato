import type { CompanionTimelineDay, CompanionTimelineMatch } from "@t3tools/shared/rubatoCompanionTimeline";
import type { RoomItem } from "./roomModel";

export const ROOM_RECENT_DAYS = 3;
export const FIND_HEIGHT = 54;
export const INDEX_HEIGHT = 44;
export const RAIL_PITCH = 7.5;
export const FLIP_HEIGHT = 24;
export const DAY_HEIGHT = 12;

export const EARLIER_SCROLL_MIN_PX = 360;
export const EARLIER_SCROLL_VIEWPORT_RATIO = 0.5;
export const EARLIER_SCROLL_MIN_OFFSET_PX = 24;

export interface InvertedScrollMetrics {
  readonly offsetY: number;
  readonly contentHeight: number;
  readonly viewportHeight: number;
}

/** Keep the original pitch on sparse days. Short viewports (keyboard) shrink only the pitch. */
export function railLayout(count: number, available: number) {
  const fixed = 2 * FLIP_HEIGHT + DAY_HEIGHT;
  const pitch = Math.min(RAIL_PITCH, Math.max(0, available - fixed) / Math.max(count, 1));
  return { pitch, height: fixed + count * pitch, strip: count * pitch };
}

export function tickAt(y: number, count: number, pitch: number) {
  "worklet";
  return Math.max(0, Math.min(count - 1, Math.floor(y / pitch)));
}

export function oldestRoomDay(days: readonly CompanionTimelineDay[], pages: number, requested: string | null) {
  const start = Math.max(0, days.length - ROOM_RECENT_DAYS * pages);
  const requestedIndex = requested ? days.findIndex(day => day.dayKey === requested) : -1;
  return days[requestedIndex < 0 ? start : Math.min(start, requestedIndex)];
}

/**
 * Inverted FlatList: offsetY 0 is the newest message at the visual bottom, and
 * increasing offsetY scrolls up toward older messages (ListFooterComponent).
 */
export function nearEarlierEdge({ offsetY, contentHeight, viewportHeight }: InvertedScrollMetrics): boolean {
  if (!Number.isFinite(offsetY) || !Number.isFinite(contentHeight) || !Number.isFinite(viewportHeight)) return false;
  if (viewportHeight <= 0 || contentHeight <= 0) return false;
  const maxOffset = Math.max(0, contentHeight - viewportHeight);
  const minOffset = maxOffset > 0 ? Math.min(EARLIER_SCROLL_MIN_OFFSET_PX, maxOffset * 0.5) : EARLIER_SCROLL_MIN_OFFSET_PX;
  if (offsetY <= minOffset) return false;
  const remaining = contentHeight - (offsetY + viewportHeight);
  const threshold = Math.max(EARLIER_SCROLL_MIN_PX, viewportHeight * EARLIER_SCROLL_VIEWPORT_RATIO);
  return remaining <= threshold;
}

export type EarlierLoadAction =
  | { readonly kind: "none" }
  | { readonly kind: "retry-timeline" }
  | { readonly kind: "set-pages"; readonly pages: number }
  | { readonly kind: "increment-pages" }
  | { readonly kind: "load-server" };

export function planEarlierLoad(input: {
  readonly trigger: "scroll" | "press";
  readonly busy: boolean;
  readonly hasError: boolean;
  readonly hasDestination: boolean;
  readonly ready: boolean;
  readonly hasMoreHistory: boolean;
  readonly morePages: number | null;
  readonly needPage: boolean;
  readonly hasTimelineIndex: boolean;
  readonly hasHiddenFallbackPage: boolean;
}): EarlierLoadAction {
  if (input.busy) return { kind: "none" };
  if (input.trigger === "scroll") {
    if (input.hasError || input.hasDestination) return { kind: "none" };
    if (input.needPage && !input.ready) return { kind: "none" };
  }
  if (input.trigger === "press" && input.hasError && input.needPage) return { kind: "retry-timeline" };
  if (input.morePages !== null && !input.hasError) return { kind: "set-pages", pages: input.morePages };
  if (!input.hasTimelineIndex && input.hasHiddenFallbackPage) return { kind: "increment-pages" };
  if (input.hasMoreHistory || (input.trigger === "press" && input.hasError)) {
    if (input.trigger === "scroll" && !input.ready) return { kind: "none" };
    return { kind: "load-server" };
  }
  return { kind: "none" };
}

export function messageIdOf(item: RoomItem) {
  return item.kind === "bubble" && item.part ? item.id.slice(0, -String(item.part).length - 1) : item.id;
}

/** The list is inverted. Prefer the first paragraph containing the hit over the first of the reply. */
export function targetIndex(rows: readonly RoomItem[], messageId: string, query: string) {
  let first = -1;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.kind !== "bubble" || messageIdOf(row) !== messageId) continue;
    if (first < 0) first = index;
    if (!query || row.text.toLowerCase().includes(query.toLowerCase())) return index;
  }
  return first;
}

/** One match per message on the wire; don't mark unrelated paragraphs of a split reply. */
export function matchingBubbles(rows: readonly RoomItem[], hits: ReadonlySet<string>, query: string) {
  const ids = new Set<string>();
  if (!query || !hits.size) return ids;
  const fallback = new Set(hits);
  const needle = query.toLowerCase();
  for (const row of rows) {
    if (row.kind !== "bubble") continue;
    const id = messageIdOf(row);
    if (hits.has(id) && row.text.toLowerCase().includes(needle)) {
      ids.add(row.id);
      fallback.delete(id);
    }
  }
  // A hit can cross markdown or paragraph boundaries; still mark its first bubble.
  for (const id of fallback) ids.add(id);
  return ids;
}

export function nextHit(matches: readonly CompanionTimelineMatch[], active: string | null, delta: number) {
  if (!matches.length) return null;
  const index = matches.findIndex(hit => hit.entryId === active);
  return matches[((index < 0 ? 0 : index + delta) + matches.length) % matches.length]!;
}

export function matchPieces(text: string, query: string) {
  if (!query || !text.toLowerCase().includes(query.toLowerCase())) return [text];
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.split(new RegExp(`(${escaped})`, "giu"));
}
