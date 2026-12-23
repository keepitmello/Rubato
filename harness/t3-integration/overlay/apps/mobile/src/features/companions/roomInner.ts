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

/** The sheet's icon for a kind of work (SF Symbols with an Android twin in AppSymbol.android). */
export type InnerToolIcon =
  | "doc.text"
  | "pencil"
  | "terminal"
  | "magnifyingglass"
  | "globe"
  | "bubble.left"
  | "git.commit"
  | "person.2"
  | "wrench.and.screwdriver";

/** One tool row of the sheet: a quiet verb, the thing it worked on, and where (user 62b9c71e, a21f51e9). */
export interface InnerToolDisplay {
  readonly icon: InnerToolIcon;
  readonly verb: string;
  readonly primary: string;
  readonly secondary?: string;
}

type ToolFamily = { readonly icon: InnerToolIcon; readonly ko: string; readonly en: string; readonly path?: boolean };

const TOOL_FAMILIES: ReadonlyArray<readonly [RegExp, ToolFamily]> = [
  [/^(read|ls|find|glob)$/, { icon: "doc.text", ko: "읽기", en: "Read", path: true }],
  [/^(write)$/, { icon: "pencil", ko: "작성", en: "Write", path: true }],
  [/^(edit|multi_edit|apply_patch)$/, { icon: "pencil", ko: "편집", en: "Edit", path: true }],
  [/^(bash|shell|powershell|bash_output|bash_input|kill_bash)$/, { icon: "terminal", ko: "터미널", en: "Terminal" }],
  [/^(eval)$/, { icon: "terminal", ko: "코드 실행", en: "Run code" }],
  [/^(grep|rg|ast_grep)$/, { icon: "magnifyingglass", ko: "검색", en: "Search" }],
  [/^(memory_search|msearch|recall)$/, { icon: "magnifyingglass", ko: "메모리 검색", en: "Search memory" }],
  [/^(tool_search)$/, { icon: "magnifyingglass", ko: "도구 찾기", en: "Find tool" }],
  [/^(session_search|history_search_contents)$/, { icon: "magnifyingglass", ko: "대화 검색", en: "Search chats" }],
  [/^(web_search)$/, { icon: "globe", ko: "웹 검색", en: "Web search" }],
  [/^(webfetch|web_fetch|fetch)$/, { icon: "globe", ko: "웹 읽기", en: "Web page" }],
  [/^(browser_agent|aside|deep_research|outpost)$/, { icon: "globe", ko: "브라우저", en: "Browser" }],
  [/^(reply|say|call_say)$/, { icon: "bubble.left", ko: "답장", en: "Reply" }],
  [/^(companion_commit|segno_commit)$/, { icon: "git.commit", ko: "기록", en: "Commit" }],
  [/^(notes_|memory_|companion_record|companion_piece)/, { icon: "pencil", ko: "메모", en: "Note" }],
  [/^(session_|team_|agent)/, { icon: "person.2", ko: "대화", en: "Chat" }],
];

/** A path as its file name and the last few folders above it, without the home folder. */
function splitPath(raw: string): { readonly name: string; readonly folder?: string } | null {
  const normalized = raw.trim().replaceAll("\\", "/");
  if (!normalized.includes("/") || /\s/.test(normalized)) return null;
  const parts = normalized.replace(/^~?\/(?:Users|home)\/[^/]+\//, "").split("/").filter(Boolean);
  const name = parts.pop();
  if (!name) return null;
  const folder = parts.slice(-3).join("/");
  return folder ? { name, folder } : { name };
}

/** The command a terminal call ran, from its input, when its summary is a description instead. */
function commandOf(input: string, summary: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(input);
    const command = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).command : undefined;
    if (typeof command !== "string") return undefined;
    const line = command.trim().split("\n", 1)[0]!.trim();
    return line && line !== summary ? line : undefined;
  } catch {
    return undefined;
  }
}

export function toolRowDisplay(
  item: { readonly name: string; readonly summary: string; readonly input: string },
  isKorean: boolean,
): InnerToolDisplay {
  const tool = toolDisplayName(item.name).toLowerCase();
  const family = TOOL_FAMILIES.find(([pattern]) => pattern.test(tool))?.[1];
  const summary = item.summary.trim().split("\n", 1)[0]!.trim();
  const verb = family ? (isKorean ? family.ko : family.en) : tool.replace(/_/g, " ");
  const icon = family?.icon ?? "wrench.and.screwdriver";
  if (!summary) return { icon, verb: "", primary: verb };
  if (family?.path) {
    const split = splitPath(summary);
    if (split) return split.folder ? { icon, verb, primary: split.name, secondary: split.folder } : { icon, verb, primary: split.name };
  }
  if (icon === "terminal") {
    const command = commandOf(item.input, summary);
    if (command) return { icon, verb, primary: summary, secondary: command };
  }
  return { icon, verb, primary: summary };
}

/** How long one call took: tenths under a second, whole seconds under a minute, then as a span. */
export function toolDuration(ms: number, isKorean: boolean): string {
  if (ms < 60_000) {
    const seconds = ms < 1_000 ? Math.max(0.1, Math.round(ms / 100) / 10) : Math.round(ms / 1000);
    return isKorean ? `${seconds}초` : `${seconds}s`;
  }
  return spanDuration(ms, isKorean);
}

/** The sheet's blocks: calls in a row sit together under the thought that led to them; everything else stands on its own. */
export type InnerBlock =
  | { readonly kind: "tools"; readonly items: ReadonlyArray<Extract<RoomInnerItem, { kind: "tool" }>> }
  | { readonly kind: "piece"; readonly item: Exclude<RoomInnerItem, { kind: "tool" }> };

export function innerBlocks(items: ReadonlyArray<RoomInnerItem>): InnerBlock[] {
  const blocks: InnerBlock[] = [];
  for (const item of items) {
    const last = blocks.at(-1);
    if (item.kind !== "tool") blocks.push({ kind: "piece", item });
    else if (last?.kind === "tools") blocks[blocks.length - 1] = { kind: "tools", items: [...last.items, item] };
    else blocks.push({ kind: "tools", items: [item] });
  }
  return blocks;
}

/** When the span's pieces began and last moved, or null while it has none. */
export function innerTimeRange(items: ReadonlyArray<RoomInnerItem>): { readonly from: number; readonly to: number } | null {
  if (items.length === 0) return null;
  let from = Infinity;
  let to = -Infinity;
  for (const item of items) {
    from = Math.min(from, item.at);
    to = Math.max(to, item.kind === "tool" && item.done !== undefined ? item.done : item.at);
  }
  return { from, to };
}
