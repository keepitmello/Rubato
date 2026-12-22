import type { CompanionTimelineDay, CompanionTimelineMatch } from "@t3tools/shared/rubatoCompanionTimeline";
import type { RoomItem } from "./roomModel";

export const ROOM_RECENT_DAYS = 3;
export const FIND_HEIGHT = 54;
export const PREVIEW_HEIGHT = 44;
export const RAIL_PITCH = 7.5;
export const FLIP_HEIGHT = 24;
export const DAY_HEIGHT = 12;

/** Keep the original pitch on sparse days. Short viewports (keyboard) shrink only the pitch. */
export function railLayout(count: number, available: number) {
  const fixed = 2 * FLIP_HEIGHT + DAY_HEIGHT;
  const pitch = Math.min(RAIL_PITCH, Math.max(0, available - fixed) / Math.max(count, 1));
  return { pitch, height: fixed + count * pitch, strip: count * pitch };
}

export function tickAt(y: number, count: number, pitch: number) {
  return Math.max(0, Math.min(count - 1, Math.floor(y / pitch)));
}

export function oldestRoomDay(days: readonly CompanionTimelineDay[], pages: number, requested: string | null) {
  const start = Math.max(0, days.length - ROOM_RECENT_DAYS * pages);
  const requestedIndex = requested ? days.findIndex(day => day.dayKey === requested) : -1;
  return days[requestedIndex < 0 ? start : Math.min(start, requestedIndex)];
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
  if (!query) return [text];
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.split(new RegExp(`(${escaped})`, "giu"));
}

/** Layout reads are taken once, before the scrub. Move each side as a group, so even a
 * multi-line reply sitting across the preview doesn't collide with it or its neighbours. */
export type RowFrame = { id: string; top: number; bottom: number };
export function previewOffsets(rows: readonly RowFrame[], center: number) {
  const gap = PREVIEW_HEIGHT / 2 + 6;
  let up = 0;
  let down = 0;
  const above = (row: RowFrame) => (row.top + row.bottom) / 2 < center;
  for (const row of rows) {
    if (above(row)) up = Math.min(up, center - gap - row.bottom);
    else down = Math.max(down, center + gap - row.top);
  }
  return new Map(rows.map(row => [row.id, above(row) ? up : down]));
}
