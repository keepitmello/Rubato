import type {
  CompanionTimelineDay,
  CompanionTimelineMatch,
  CompanionTimelineTick,
} from "./rubatoCompanionTimeline.ts";

/** Keep the same strip on both screens. A busy day changes what a mark represents, not the pitch. */
const RAIL_CAPACITY = 24;
export const INDEX_LINGER_MS = 1_400;
export const INDEX_FADE_MS = 230;

export function companionDayKey(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function companionDayLabel(dayKey: string, language: string, now = Date.now()): string {
  const ko = language.startsWith("ko");
  if (dayKey === companionDayKey(now)) return ko ? "오늘" : "Today";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dayKey === companionDayKey(yesterday.getTime())) return ko ? "어제" : "Yesterday";
  return `${Number(dayKey.slice(5, 7))}/${Number(dayKey.slice(8))}`;
}

/** The arrow always flips one active day. Its badge skips to the nearest day with hits. */
export function companionRailNeighbor(days: readonly CompanionTimelineDay[], dayKey: string, direction: -1 | 1) {
  const current = days.findIndex((day) => day.dayKey === dayKey);
  const next = current + direction;
  const adjacent = current < 0 ? null : (days[next] ?? null);
  let badge: CompanionTimelineDay | null = null;
  if (adjacent) {
    for (let i = next; days[i]; i += direction) {
      if (days[i]!.matchCount > 0) {
        badge = days[i]!;
        break;
      }
    }
  }
  return { adjacent, badge };
}

/** Scrubbing identifies a time and topic, never the text of a message or search result. */
export function companionIndexLabel(tick: CompanionTimelineTick, language: string) {
  const { event } = tick;
  if (event?.source === "manual" || event?.source === "model") {
    const title = event.title.replace(/\s+/gu, " ").trim();
    if (title) return title;
  }
  const ko = language.startsWith("ko");
  const hour = new Date(tick.createdAt).getHours();
  if (!Number.isFinite(hour)) return ko ? "최근 대화" : "Recent conversation";
  if (hour < 6) return ko ? "새벽 대화" : "Early morning chat";
  if (hour < 12) return ko ? "오전 대화" : "Morning chat";
  if (hour < 18) return ko ? "오후 대화" : "Afternoon chat";
  return ko ? "저녁 대화" : "Evening chat";
}

function isLandmark({ event, entryId }: CompanionTimelineTick) {
  return event && event.source !== "fallback" && (event.startEntryId ?? event.id) === entryId;
}

export function companionRailTicks(
  ticks: readonly CompanionTimelineTick[],
  matches: readonly CompanionTimelineMatch[],
  activeEntryId: string | null,
) {
  const hits = new Map(matches.map((match) => [match.entryId, match]));
  const size = Math.min(ticks.length, RAIL_CAPACITY);
  // Choose evenly spaced representatives, reserving a slot for each landmark even when two
  // would fall into the same bucket. Search uses the *whole* bucket, not just the representative.
  const anchors = ticks.flatMap((tick, i) => isLandmark(tick) ? [i] : []).slice(0, size);
  const indices = new Set(anchors);
  const remaining = size - indices.size;
  if (remaining) {
    const ordinary = ticks.flatMap((_, i) => indices.has(i) ? [] : [i]);
    for (let i = 0; i < remaining; i++) {
      indices.add(ordinary[Math.floor((i + 0.5) * ordinary.length / remaining)]!);
    }
  }
  const ordered = [...indices].sort((a, b) => a - b);
  let from = 0;
  let accents = Math.round(size * 0.125);
  return ordered.map((index, i) => {
    const next = ordered[i + 1];
    const to = next === undefined ? ticks.length : Math.ceil((index + next) / 2);
    const representative = ticks[index]!;
    let tick = representative;
    let match: CompanionTimelineMatch | null = null;
    for (; from < to; from++) {
      const candidate = ticks[from]!;
      const hit = hits.get(candidate.entryId);
      if (hit && (!match || hit.entryId === activeEntryId)) {
        match = hit;
        tick = candidate;
      }
    }
    const accent = !!isLandmark(representative) && accents-- > 0;
    return { tick, match, active: match !== null && match.entryId === activeEntryId, accent };
  });
}

/** Only an added companion has a profile interview. Never cover a real message with startup UI. */
export function companionWelcome<T>(id: string | undefined, profile: T, preparing = false, items = 0) {
  return { onboarding: id === "segno" ? null : profile ?? null, waking: id === "segno" && preparing && items === 0 };
}
