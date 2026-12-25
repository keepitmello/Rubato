// What Segno's chat room shows, worked out from the thread's timeline (RubatoSegnoChat.tsx draws it).
// The thread holds the person's messages and what Segno sent with reply or say (intent companion-segno
// rev 11), so every message is a bubble: the person's on the right, Segno's on the left. Messages from
// one side close together form a group whose last bubble carries the tail; a long gap or a new day
// gets a time line between bubbles instead of a time on every message (user f38c36a6). The room draws
// the latest days and cuts them by day, each under its own name (user 1d2f3875).
import { rubatoVoiceDisplay } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { PresentationCard } from "@t3tools/shared/rubatoRoomDelivery";

import { isImageAttachment, type ChatAttachment, type ChatImageAttachment } from "../../types";
import type { TimelineMinimapItem } from "./timelineMinimapItems";

/** Messages from one side within this gap of each other belong to one group. */
export const GROUP_GAP_MS = 3 * 60_000;
/** A gap at least this long, or a new day, puts a time line between two bubbles. */
export const SEPARATOR_GAP_MS = 60 * 60_000;

export type SegnoChatSide = "me" | "segno";

export interface SegnoChatMessageInput {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly createdAt: string;
  readonly streaming: boolean;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
}

export type SegnoChatItem =
  | { readonly kind: "separator"; readonly id: string; readonly at: number }
  | { readonly kind: "presentation"; readonly id: string; readonly at: number; readonly card: PresentationCard }
  | {
      readonly kind: "bubble";
      readonly id: string;
      readonly side: SegnoChatSide;
      readonly text: string;
      /** The person spoke it (a dictation, a call, Telegram): drawn underlined. */
      readonly voiced?: boolean;
      readonly at: number;
      readonly streaming: boolean;
      /** The person's pictures, drawn in the bubble (RubatoSegnoChat.tsx). */
      readonly images: ReadonlyArray<ChatImageAttachment>;
      /** Names of the other files the person sent. */
      readonly attachmentNames: readonly string[];
      /**
       * The person's files sent from the messenger, one markdown line each (said-echo.mjs
       * channelItem): drawn in the bubble as Segno's files are, a picture or video in place and
       * any other file as a link that opens it.
       */
      readonly files: string;
      /** The first bubble of its group: the group gets its full gap above. */
      readonly groupStart: boolean;
      /** The last bubble of its group: it carries the tail. */
      readonly groupEnd: boolean;
    };

/**
 * The person's words as the bubble shows them. T3 writes an attached picture into the message as a
 * context link (`![image.png](t3-context://…)`); the picture itself is drawn from the attachment, so
 * the link goes, and any other context link reads as its label. Spoken words lose their voice mark
 * or `[voice] ` (contracts rubatoVoiceDisplay) and are drawn underlined.
 */
export function personText(text: string): string {
  return replaceComposerContextReferences(rubatoVoiceDisplay(text).text, (reference) => (reference.image ? "" : reference.label)).trim();
}

/** A file line as the engine writes it (companion home.mjs filesMarkdown): `![name](</abs>)` or `[name](</abs>)`. */
const FILE_LINE = /^!?\[([^\]\n]*)\]\(<(\/[^>\n]+)>\)$/;

/** A standalone markdown link line (not an image) pointing to a local/workspace HTML file. */
const STANDALONE_LINK_LINE = /^\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^\s)\n]+))\)$/;
const HTML_FILE_EXT = /\.html?$/i;
const EXTERNAL_URL_SCHEME = /^(?:https?|mailto|tel|data|javascript):/i;
const FENCE_LINE = /^\s*(```|~~~)/;

export interface HtmlFileAttachment {
  readonly label: string;
  readonly path: string;
}

function parseStandaloneHtmlLink(line: string): HtmlFileAttachment | null {
  const match = STANDALONE_LINK_LINE.exec(line.trim());
  if (!match) return null;
  const rawLabel = (match[1] ?? "").trim();
  const rawTarget = (match[2] ?? match[3] ?? "").trim();
  if (!rawTarget || EXTERNAL_URL_SCHEME.test(rawTarget)) return null;
  let path = rawTarget.split(/[?#]/, 1)[0] ?? "";
  if (path.toLowerCase().startsWith("file://")) {
    path = path.slice("file://".length);
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep raw path when percent-encoding is malformed.
    }
  }
  if (!HTML_FILE_EXT.test(path)) return null;
  const fallbackName = path.split("/").filter(Boolean).at(-1) ?? path;
  return { label: rawLabel || fallbackName, path };
}

/**
 * Separates standalone HTML attachment links from a bubble's markdown so the room can render
 * them inline as live preview cards (RubatoCompanionHtmlCard.tsx) while keeping fenced code
 * blocks and inline links untouched.
 */
export function splitHtmlFileLines(text: string): {
  readonly text: string;
  readonly htmlFiles: ReadonlyArray<HtmlFileAttachment>;
} {
  if (!text) return { text: "", htmlFiles: [] };
  const htmlFiles: HtmlFileAttachment[] = [];
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence !== null) {
      kept.push(line);
      if (line.trim().startsWith(fence)) fence = null;
      continue;
    }
    const fenceMatch = FENCE_LINE.exec(line);
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      kept.push(line);
      continue;
    }
    const html = parseStandaloneHtmlLink(line);
    if (html) {
      htmlFiles.push(html);
      continue;
    }
    kept.push(line);
  }
  if (htmlFiles.length === 0) return { text, htmlFiles };
  const cleaned = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text: cleaned, htmlFiles };
}

/** The person's words and their file lines, apart. */
export function splitFileLines(text: string): { words: string; files: string } {
  const blocks = text.split(/\n{2,}/);
  const files = blocks.map((block) => block.trim()).filter((block) => FILE_LINE.test(block));
  if (files.length === 0) return { words: text, files: "" };
  const words = blocks.filter((block) => !FILE_LINE.test(block.trim())).join("\n\n").trim();
  return { words, files: files.join("\n\n") };
}

/** A bubble's text for a one-line preview: each file line reads as its name. */
export function previewText(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => block.trim().replace(FILE_LINE, (_line, name: string) => name))
    .filter(Boolean)
    .join("\n\n");
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** Objects stand where first published, even when the author edits them later. */
export function segnoChatItems(messages: ReadonlyArray<SegnoChatMessageInput>, cards: readonly PresentationCard[] = []): SegnoChatItem[] {
  const bubbles = messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => ({ message, at: Date.parse(message.createdAt) }))
    .filter(({ message, at }) => Number.isFinite(at) && (message.text.trim() !== "" || (message.attachments?.length ?? 0) > 0));
  const shown = [...bubbles, ...cards.map((card) => ({ card, at: card.createdAt }))].sort((a, b) => a.at - b.at);
  const items: SegnoChatItem[] = [];
  let previous: { side: SegnoChatSide | "card"; at: number } | null = null;
  for (let index = 0; index < shown.length; index += 1) {
    const entry = shown[index]!;
    const { at } = entry;
    const separated = previous === null || at - previous.at >= SEPARATOR_GAP_MS || !sameDay(previous.at, at);
    if ("card" in entry) {
      const id = `presentation:${entry.card.key}`;
      if (separated) items.push({ kind: "separator", id: `separator:${id}`, at });
      items.push({ kind: "presentation", id, at, card: entry.card });
      previous = { side: "card", at };
      continue;
    }
    const { message } = entry;
    const side: SegnoChatSide = message.role === "user" ? "me" : "segno";
    if (separated) items.push({ kind: "separator", id: `separator:${message.id}`, at });
    const next = shown[index + 1];
    const nextSide: SegnoChatSide | null = next && "message" in next ? (next.message.role === "user" ? "me" : "segno") : null;
    const nextJoins =
      next !== undefined &&
      nextSide === side &&
      next.at - at < GROUP_GAP_MS &&
      next.at - at < SEPARATOR_GAP_MS &&
      sameDay(at, next.at);
    const person = side === "me" ? splitFileLines(personText(message.text)) : null;
    items.push({
      kind: "bubble",
      id: message.id,
      side,
      text: person ? person.words : message.text,
      voiced: side === "me" && rubatoVoiceDisplay(message.text).voiced,
      at,
      streaming: message.streaming,
      images: (message.attachments ?? []).filter(isImageAttachment),
      attachmentNames: (message.attachments ?? [])
        .filter((attachment) => !isImageAttachment(attachment))
        .map((attachment) => attachment.name ?? "")
        .filter(Boolean),
      files: person ? person.files : "",
      groupStart:
        separated || previous === null || previous.side !== side || at - previous.at >= GROUP_GAP_MS,
      groupEnd: !nextJoins,
    });
    previous = { side, at };
  }
  return items;
}

/**
 * The status line stands the whole time the turn the person opened runs, answered or not: the
 * companion often answers first and works after, and that work never showed (user a9b0890f). A
 * turn of its own (a clock, another conversation) is not the person's and does not run here.
 */
export function segnoIsWriting(items: ReadonlyArray<SegnoChatItem>, working: boolean): boolean {
  return working && items.some((item) => item.kind === "bubble");
}

// ── The status line's live work (user 975dcb0f: opened to the turn's steps) ───────────

/** What kind of work the status line marks (bridge companion/inner.mjs workKind). */
export type SegnoLiveWork = "search" | "file" | "terminal" | "other";
const LIVE_WORKS: ReadonlySet<string> = new Set(["search", "file", "terminal", "other"]);
/** What one step does (bridge companion/inner.mjs workStep). */
export type SegnoStepAct = "search" | "read" | "write" | "run" | "other";
const STEP_ACTS: ReadonlySet<string> = new Set(["search", "read", "write", "run", "other"]);

export interface SegnoStep {
  readonly kind: SegnoLiveWork;
  readonly act: SegnoStepAct;
  readonly label: string;
  readonly running: boolean;
  readonly at: number;
}

/** The kind of work running now (null: thinking) and the steps since the person spoke. */
export interface SegnoLive {
  readonly work: SegnoLiveWork | null;
  readonly steps: ReadonlyArray<SegnoStep>;
}

export const NO_SEGNO_LIVE: SegnoLive = { work: null, steps: [] };

const liveWorkOf = (work: unknown): SegnoLiveWork | null =>
  typeof work !== "string" ? null : LIVE_WORKS.has(work) ? (work as SegnoLiveWork) : "other";

/** The bridge's `live` answer as the bubble reads it; a bridge older than the steps answers the kind alone. */
export function segnoLive(answer: { readonly work?: unknown; readonly steps?: unknown } | null | undefined): SegnoLive {
  const steps: SegnoStep[] = [];
  if (Array.isArray(answer?.steps)) {
    for (const raw of answer.steps as ReadonlyArray<Record<string, unknown>>) {
      if (!raw || typeof raw !== "object" || typeof raw.label !== "string" || typeof raw.at !== "number") continue;
      const act = typeof raw.act === "string" && STEP_ACTS.has(raw.act) ? (raw.act as SegnoStepAct) : "other";
      steps.push({ kind: liveWorkOf(raw.kind) ?? "other", act, label: raw.label, running: raw.running === true, at: raw.at });
    }
  }
  return { work: liveWorkOf(answer?.work), steps };
}

/** Two answers that draw the same bubble. */
export const sameSegnoLive = (a: SegnoLive, b: SegnoLive) =>
  a.work === b.work &&
  a.steps.length === b.steps.length &&
  a.steps.every((step, index) => {
    const other = b.steps[index]!;
    return step.at === other.at && step.label === other.label && step.act === other.act && step.running === other.running;
  });

/** When the person's turn began: their latest message. */
export function segnoTurnStart(items: ReadonlyArray<SegnoChatItem>): number | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.kind === "bubble" && item.side === "me") return item.at;
  }
  return null;
}

/** One line of the opened status line. */
export interface SegnoTypingLine {
  readonly key: string;
  readonly mark: SegnoLiveWork | "think";
  /** The English words around the step's own few words (the page's dictionary turns `<0/>`). */
  readonly verb: string;
  readonly label: string;
  readonly now: boolean;
}

const STEP_VERBS: Record<SegnoStepAct, readonly [now: string, done: string]> = {
  search: ["Searching", "Searched"],
  read: ["Reading", "Read"],
  write: ["Editing", "Edited"],
  run: ["Running", "Ran"],
  other: ["Working on", "Finished"],
};

/** A completed step is never the current activity, even if it was the last one reported. */
export function segnoLiveLabel(live: SegnoLive, translate: (text: string) => string): string | undefined {
  if (!live.work) return undefined;
  const step = live.steps.findLast((candidate) => candidate.running);
  if (!step?.label.trim()) return translate("Working…");
  return translate(`${STEP_VERBS[step.act][0]} <0/>`).replace("<0/>", () => step.label.trim());
}

/**
 * The opened status line's lines, at most four (user: "누르면 펴져서 뭐하는지 보이게(근데 좀
 * 심플하게)"): the latest steps, and a thinking line last while no tool runs.
 */
export function segnoTypingLines(live: SegnoLive): SegnoTypingLine[] {
  const running = live.work !== null && live.steps.some((step) => step.running);
  const lines: SegnoTypingLine[] = live.steps.slice(running ? -4 : -3).map((step, index) => {
    const now = running && step.running;
    return { key: `${step.at}:${index}:${step.label}`, mark: step.kind, verb: STEP_VERBS[step.act][now ? 0 : 1], label: step.label, now };
  });
  if (!running) lines.push({ key: "think", mark: "think", verb: "Thinking it over", label: "", now: true });
  return lines;
}

/** How many of the latest days the room draws when it opens; scrolling up draws one more day each time. */
export const ROOM_RECENT_DAYS = 3;

const dayOf = (at: number) => new Date(at).toDateString();

/**
 * Where the room starts drawing: the first item of the latest `days` days that have messages, so a
 * week away still opens on three days of conversation. Each day starts with a time line.
 */
export function segnoDrawStart(items: ReadonlyArray<SegnoChatItem>, days: number): number {
  let seen = 0;
  let current: string | null = null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const day = dayOf(items[index]!.at);
    if (day === current) continue;
    if (seen === days) return index + 1;
    seen += 1;
    current = day;
  }
  return 0;
}

/** How many days the room must draw so the item at `index` is drawn. */
export function segnoDaysThrough(items: ReadonlyArray<SegnoChatItem>, index: number): number {
  const days = new Set<string>();
  for (let at = Math.max(0, index); at < items.length; at += 1) days.add(dayOf(items[at]!.at));
  return Math.max(1, days.size);
}

/** The drawn items cut at each new day, as index ranges [from, to). */
export function segnoDays(
  items: ReadonlyArray<SegnoChatItem>,
  start: number,
): Array<{ readonly key: string; readonly at: number; readonly from: number; readonly to: number }> {
  const days: Array<{ key: string; at: number; from: number; to: number }> = [];
  for (let index = Math.max(0, start); index < items.length; index += 1) {
    const at = items[index]!.at;
    const key = dayOf(at);
    const last = days.at(-1);
    if (last && last.key === key) last.to = index + 1;
    else days.push({ key, at, from: index, to: index + 1 });
  }
  return days;
}

/**
 * The bubbles that arrived since the room last looked: new, and not older than the newest one it
 * knew, so earlier history loading in above stays still. Updates `known` as it goes.
 */
export function arrivals(
  bubbles: ReadonlyArray<{ readonly id: string; readonly at: number }>,
  known: { ids: Set<string>; latest: number },
): string[] {
  const fresh: string[] = [];
  for (const bubble of bubbles) {
    if (known.ids.has(bubble.id)) continue;
    known.ids.add(bubble.id);
    if (bubble.at >= known.latest) fresh.push(bubble.id);
  }
  for (const bubble of bubbles) known.latest = Math.max(known.latest, bubble.at);
  return fresh;
}

/**
 * The room's marks on the timeline at its left edge, the one an ordinary thread has (MessagesTimeline).
 * A mark is one turn of the conversation: the person's bubbles in a row, and what the companion said
 * before the person spoke again. The mark sits on the turn's first bubble; its preview shows the
 * person's words and the companion's answer.
 */
export function segnoTurnMarks(items: ReadonlyArray<SegnoChatItem>): TimelineMinimapItem[] {
  const marks: { id: string; rowIndex: number; asked: string[]; answered: string[] }[] = [];
  let previousSide: SegnoChatSide | null = null;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (item.kind !== "bubble") continue;
    const words =
      previewText(item.text).trim() ||
      [...item.images.map((image) => image.name ?? ""), ...item.attachmentNames, previewText(item.files)]
        .filter(Boolean)
        .join(", ");
    if (item.side === "me") {
      if (previousSide !== "me") marks.push({ id: item.id, rowIndex: index, asked: [], answered: [] });
      if (words) marks.at(-1)!.asked.push(words);
    } else if (marks.length > 0 && words) {
      marks.at(-1)!.answered.push(words);
    }
    previousSide = item.side;
  }
  return marks.map((mark) => ({
    id: mark.id,
    rowIndex: mark.rowIndex,
    userText: mark.asked.length > 0 ? mark.asked.join("\n") : null,
    assistantText: mark.answered.length > 0 ? mark.answered.join("\n") : null,
  }));
}

// ── What the companion did between bubbles (user f8828a9f) ─────────────────────────────────────
// The room shows only the person's messages and the companion's replies; the rest of its work —
// thinking, words to itself, tools, what woke it — folds into one line between the bubbles and
// opens in place (RubatoSegnoInner.tsx). The bridge reads it from the session file per span
// (companion/inner.mjs): span i ends at bubble i, and one more runs on after the last bubble.

/** Where a span's line goes and what it covers. */
export interface SegnoSpanPlace {
  /** The span's index in the bridge's answer. */
  readonly index: number;
  /** The span starts after this time (ms); null: from the conversation's start. */
  readonly after: number | null;
  /** The span ends at this time, inclusive; null: it runs on now. */
  readonly until: number | null;
  /**
   * `attached`: the work behind a reply, above its bubble. `quiet`: work that led to no reply,
   * as a line of its own. `live`: what the companion does right now, under its writing dots.
   */
  readonly placement: "attached" | "quiet" | "live";
}

export interface SegnoSpans {
  /** The bubble times the bridge splits at, oldest first. */
  readonly boundaries: readonly number[];
  /** Where the first span starts; set while earlier history is not loaded, so it is not read whole. */
  readonly after: number | undefined;
  /** The span that ends at each bubble, by bubble id. */
  readonly before: ReadonlyMap<string, SegnoSpanPlace>;
  /** The span after the last bubble. */
  readonly tail: SegnoSpanPlace;
}

export function segnoSpans(items: ReadonlyArray<SegnoChatItem>, options: { writing: boolean; partial: boolean }): SegnoSpans {
  const bubbles = items.filter((item): item is Extract<SegnoChatItem, { kind: "bubble" }> => item.kind === "bubble");
  const after = options.partial && bubbles.length > 0 ? bubbles[0]!.at : undefined;
  const before = new Map<string, SegnoSpanPlace>();
  bubbles.forEach((bubble, index) => {
    before.set(bubble.id, {
      index,
      after: index === 0 ? (after ?? null) : bubbles[index - 1]!.at,
      until: bubble.at,
      placement: bubble.side === "segno" ? "attached" : "quiet",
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

/** How long a span ran, in the room's language: "41s", "3m", "1h 20m". */
export function spanDuration(ms: number, locale: string | undefined): string {
  const unit = (value: number, name: "second" | "minute" | "hour") =>
    new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "narrow" }).format(value);
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return unit(seconds, "second");
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return unit(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? unit(hours, "hour") : `${unit(hours, "hour")} ${unit(rest, "minute")}`;
}

/**
 * What woke the companion, by its kind (control-tower.mjs notify `what`, the scheduler, a voice call), as the
 * folded line and the opened span name it. Each kind has its own name: only a heartbeat is called one
 * (user ffaeed47).
 */
export const WAKE_LABELS: Readonly<Record<string, string>> = {
  heartbeat: "Check-in",
  greeting: "Greeting",
  // A fresh session, one after compaction, or the same one after the engine restarted.
  wake: "Started again",
  recall: "Recalling",
  sleep: "Going to sleep",
  inbox: "Tasks",
  "persona-review": "Persona review",
  schedule: "Scheduled task",
  call: "Voice call",
};
/** A kind this room does not know yet. */
export const OTHER_WAKE = "Other";

/** The wakes of a span, one name and count per kind, in the order they first came. */
export function wakeCounts(summary: {
  readonly wakes: number;
  readonly wakeKinds?: Readonly<Record<string, number>> | undefined;
}): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  let named = 0;
  for (const [kind, count] of Object.entries(summary.wakeKinds ?? {})) {
    if (count <= 0) continue;
    const label = WAKE_LABELS[kind] ?? OTHER_WAKE;
    counts.set(label, (counts.get(label) ?? 0) + count);
    named += count;
  }
  // A bridge older than the kinds says only how many.
  if (summary.wakes > named) counts.set(OTHER_WAKE, (counts.get(OTHER_WAKE) ?? 0) + summary.wakes - named);
  return [...counts].map(([label, count]) => ({ label, count }));
}

/** The counts a span's line shows besides its wakes, each its own phrase so the interface translates it. */
export function spanCounts(summary: {
  readonly thinking: number;
  readonly text: number;
  readonly tools: number;
  readonly messages: number;
}): string[] {
  const words: string[] = [];
  const thoughts = summary.thinking + summary.text;
  if (summary.messages > 0) words.push(summary.messages === 1 ? "1 message" : `${summary.messages} messages`);
  if (thoughts > 0) words.push(thoughts === 1 ? "1 thought" : `${thoughts} thoughts`);
  if (summary.tools > 0) words.push(summary.tools === 1 ? "1 tool" : `${summary.tools} tools`);
  return words;
}
