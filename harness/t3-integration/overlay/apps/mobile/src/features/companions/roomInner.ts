// Pure span-splitting and summary formatting for what the companion did between room bubbles,
// matching desktop RubatoSegnoInner.tsx / rubatoSegnoRoom.ts.
import type { RoomItem } from "./roomModel";

/** What a companion did in one span between its room's bubbles (bridge companion/inner.mjs). */
export interface RoomSpanSummary {
  readonly thinking: number;
  readonly text: number;
  readonly tools: number;
  readonly wakes: number;
  readonly wakeKinds?: Readonly<Record<string, number>>;
  readonly messages: number;
  readonly from: number | null;
  readonly to: number | null;
}

/** One piece of a span, oldest first: thinking, words to itself, a tool call, what woke it. */
export type RoomInnerItem =
  | { readonly kind: "thinking" | "text" | "error"; readonly text: string; readonly at: number }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly name: string;
      readonly summary: string;
      readonly input: string;
      readonly output?: string;
      readonly isError?: boolean;
      readonly at: number;
      readonly done?: number;
    }
  | { readonly kind: "wake"; readonly what: string; readonly text: string; readonly at: number }
  | { readonly kind: "message"; readonly from: string; readonly text: string; readonly at: number }
  | { readonly kind: "compaction"; readonly at: number };

export interface RoomSpanPlace {
  readonly index: number;
  readonly after: number | null;
  readonly until: number | null;
  readonly placement: "attached" | "quiet" | "live";
}

export interface RoomSpans {
  readonly boundaries: readonly number[];
  readonly after: number | undefined;
  readonly before: ReadonlyMap<string, RoomSpanPlace>;
  readonly tail: RoomSpanPlace;
}

/**
 * Splits the room's timeline into spans matching the desktop room (segnoSpans): one span ending at
 * each server-backed message's first bubble (`part === 0` and not pending), plus a tail span after
 * the newest bubble.
 */
export function roomSpans(items: ReadonlyArray<RoomItem>, options: { writing: boolean; partial: boolean }): RoomSpans {
  const bubbles = items.filter(
    (item): item is Extract<RoomItem, { kind: "bubble" }> =>
      item.kind === "bubble" && item.part === 0 && item.pending === null,
  );
  const after = options.partial && bubbles.length > 0 ? bubbles[0]!.at : undefined;
  const before = new Map<string, RoomSpanPlace>();
  bubbles.forEach((bubble, index) => {
    before.set(bubble.id, {
      index,
      after: index === 0 ? (after ?? null) : bubbles[index - 1]!.at,
      until: bubble.at,
      placement: bubble.side === "companion" ? "attached" : "quiet",
    });
  });
  return {
    boundaries: bubbles.map((bubble) => bubble.at),
    after,
    before,
    tail: {
      index: bubbles.length,
      after: bubbles.at(-1)?.at ?? after ?? null,
      until: null,
      placement: options.writing ? "live" : "quiet",
    },
  };
}

const WAKE_LABELS_EN: Readonly<Record<string, string>> = {
  heartbeat: "Heartbeat",
  greeting: "Greeting",
  wake: "Started again",
  recall: "Recalling",
  sleep: "Going to sleep",
  inbox: "Work room",
  "persona-review": "Persona review",
  schedule: "Scheduled task",
  call: "Voice call",
};

const WAKE_LABELS_KO: Readonly<Record<string, string>> = {
  heartbeat: "하트비트",
  greeting: "인사",
  wake: "다시 시작",
  recall: "떠올리기",
  sleep: "잠들기",
  inbox: "작업 방",
  "persona-review": "페르소나 점검",
  schedule: "예약 작업",
  call: "음성 통화",
};

export function wakeLabel(what: string, isKorean: boolean): string {
  const table = isKorean ? WAKE_LABELS_KO : WAKE_LABELS_EN;
  return table[what] ?? (isKorean ? "기타" : "Other");
}

/** How long a span ran: "41초", "3분", "1시간 20분" in Korean; "41s", "3m", "1h 20m" in English. */
export function spanDuration(ms: number, isKorean: boolean): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return isKorean ? `${seconds}초` : `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return isKorean ? `${minutes}분` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (isKorean) return rest === 0 ? `${hours}시간` : `${hours}시간 ${rest}분`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** The wake counts of a span, one name and count per kind, in arrival order. */
export function spanWakeCounts(
  summary: Pick<RoomSpanSummary, "wakes" | "wakeKinds">,
  isKorean: boolean,
): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  let named = 0;
  for (const [kind, count] of Object.entries(summary.wakeKinds ?? {})) {
    if (count <= 0) continue;
    const label = wakeLabel(kind, isKorean);
    counts.set(label, (counts.get(label) ?? 0) + count);
    named += count;
  }
  if (summary.wakes > named) {
    const other = isKorean ? "기타" : "Other";
    counts.set(other, (counts.get(other) ?? 0) + summary.wakes - named);
  }
  return [...counts].map(([label, count]) => ({ label, count }));
}

/** Parts for the quiet one-line summary, matching the desktop room's wording. */
export function spanSummaryParts(
  summary: RoomSpanSummary | null | undefined,
  options: { live: boolean; isKorean: boolean },
): string[] {
  const empty = !summary || summary.from === null;
  if (empty && !options.live) return [];
  const { isKorean } = options;
  const parts: string[] = [];
  if (options.live) parts.push(isKorean ? "지금 하는 중" : "Working now");
  if (summary && !empty) {
    for (const { label, count } of spanWakeCounts(summary, isKorean)) {
      parts.push(`${label} ${count}`);
    }
    if (summary.messages > 0) {
      parts.push(isKorean ? `메시지 ${summary.messages}` : summary.messages === 1 ? "1 message" : `${summary.messages} messages`);
    }
    const thoughts = summary.thinking + summary.text;
    if (thoughts > 0) {
      parts.push(isKorean ? `생각 ${thoughts}` : thoughts === 1 ? "1 thought" : `${thoughts} thoughts`);
    }
    if (summary.tools > 0) {
      parts.push(isKorean ? `도구 ${summary.tools}` : summary.tools === 1 ? "1 tool" : `${summary.tools} tools`);
    }
    if (summary.from !== null && summary.to !== null) {
      parts.push(spanDuration(summary.to - summary.from, isKorean));
    }
  }
  return parts;
}

/** Strips internal MCP prefixes so tool names read cleanly inside the bottom sheet. */
export function toolDisplayName(name: string): string {
  return name
    .replace(/^(?:Run(?:ning)?\s+)?(?:mcp_rubato[-_](?:tools|companion|session)_|rubato-tools\.)/i, "")
    .replace(/\?$/, "")
    .trim();
}
