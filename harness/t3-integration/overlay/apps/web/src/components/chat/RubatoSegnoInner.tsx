// What the companion did between the room's bubbles (user f8828a9f): one quiet line that opens in
// place, always at the room's left edge (user f7c42421). The line under a reply holds the work behind
// it; a line of its own holds work that led to no reply (a heartbeat, a greeting it kept to itself);
// the line under the writing dots is what it does right now. The room stays a chat log of the person's messages and the companion's replies:
// these pieces are read from the conversation's session file when the room asks (bridge
// companion/inner.mjs), never written into the thread, so nothing here reaches the phone.
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { rawToolDetailLabel, toolDetailRows } from "@t3tools/shared/rubatoToolDetail";
import { startLiveWorkPoll } from "@t3tools/shared/rubatoRoomPoll";
import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";

import { rubatoCompanion, type SegnoInnerItem, type SegnoSpanSummary } from "../../state/rubatoCompanion";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import {
  formatCompanionToolDisplay,
  formatToolDuration,
  rubatoToolIconName,
} from "./rubatoToolPresentation";
import {
  NO_SEGNO_LIVE,
  OTHER_WAKE,
  sameSegnoLive,
  segnoLive,
  spanCounts,
  spanDuration,
  WAKE_LABELS,
  wakeCounts,
  type SegnoLive,
  type SegnoSpanPlace,
} from "./rubatoSegnoRoom";

/** How often an open line that runs on now asks again. */
const LIVE_POLL_MS = 2_500;

function clock(at: number, locale: string | undefined): string {
  return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(at);
}

/** A long piece shows its first lines until it is opened. */
function Clamped({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 420 || text.split("\n").length > 6;
  return (
    <div data-rubato-segno-clamped={long && !open ? "" : undefined}>
      <p className="whitespace-pre-wrap break-words">{text}</p>
      {long ? (
        <button type="button" data-rubato-segno-more="" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}

function ToolDetail({ text, korean, outputOf }: { text: string; korean: boolean; outputOf?: string }) {
  const [raw, setRaw] = useState(false);
  const rows = toolDetailRows(text, korean, outputOf);
  return (
    <div>
      <pre data-output={outputOf ? "" : undefined}>
        {rows ? rows.map(({ label, value }, index) => (
          <span className="block" key={`${index}:${label}`}>
            {label ? <span className="text-muted-foreground">{label}{value.includes("\n") ? "\n" : "  "}</span> : null}
            {value}
          </span>
        )) : text}
      </pre>
      {rows ? (
        <button type="button" aria-expanded={raw} data-rubato-segno-more="" onClick={() => setRaw(!raw)}>
          {rawToolDetailLabel(korean, raw)}
        </button>
      ) : null}
      {rows && raw ? <pre>{text}</pre> : null}
    </div>
  );
}

function ToolRow({ item, korean }: { korean: boolean; item: Extract<SegnoInnerItem, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const state = item.done === undefined ? "running" : item.isError ? "failed" : "done";
  const display = formatCompanionToolDisplay(item.name, item.summary);
  const iconName =
    rubatoToolIconName(item.name, {
      code: item.input,
      command: item.input,
      summary: item.summary,
    }) ?? "wrench";
  const duration = item.done !== undefined ? formatToolDuration(item.done - item.at) : undefined;
  return (
    <div data-rubato-segno-tool="" data-state={state}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span data-rubato-segno-tool-icon="" aria-hidden="true">
          <ToolActivityIconView
            icon={undefined}
            fallbackName={iconName}
            className="block size-3.5 shrink-0 stroke-2"
            muted={state !== "running"}
          />
        </span>
        <span data-rubato-segno-tool-label="">
          {display.verb ? <span data-rubato-segno-tool-verb="">{display.verb}</span> : null}
          <span data-rubato-segno-tool-primary="">{display.primary}</span>
          {display.secondary ? <span data-rubato-segno-tool-path="">{display.secondary}</span> : null}
        </span>
        <span data-rubato-segno-tool-trailing="">
          {duration ? <span data-rubato-segno-tool-duration="">{duration}</span> : null}
          {state === "failed" ? (
            <span data-rubato-segno-tool-state="" aria-label={state} />
          ) : null}
          <svg
            data-rubato-segno-tool-chevron=""
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m9 18 6-6-6-6" />
          </svg>
        </span>
      </button>
      {open ? (
        <div data-rubato-segno-tool-detail="">
          {item.input ? <ToolDetail text={item.input} korean={korean} /> : null}
          {item.output ? <ToolDetail text={item.output} korean={korean} outputOf={item.name} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function Piece({ item, locale }: { item: SegnoInnerItem; locale: string | undefined }) {
  switch (item.kind) {
    case "thinking":
    case "text":
    case "error":
      return <Clamped text={item.text} />;
    case "tool":
      return <ToolRow item={item} korean={locale?.startsWith("ko") ?? false} />;
    case "wake":
      return (
        <details data-rubato-segno-wake="">
          <summary>
            {WAKE_LABELS[item.what] ?? OTHER_WAKE} <span>{clock(item.at, locale)}</span>
          </summary>
          {item.text ? <p className="whitespace-pre-wrap break-words">{item.text}</p> : null}
        </details>
      );
    case "message":
      return (
        <div data-rubato-segno-from="">
          <span data-rubato-segno-from-name="">{item.from || "Another conversation"}</span>
          <Clamped text={item.text} />
        </div>
      );
    case "compaction":
      return <div data-rubato-segno-compaction="">Conversation summarized</div>;
  }
}

/** A key per piece that stays put as the span grows: a tool by its call, the rest by kind, time and order. */
function pieceKeys(items: readonly SegnoInnerItem[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    if (item.kind === "tool" && item.id) return `tool:${item.id}`;
    const base = `${item.kind}:${item.at}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return `${base}:${count}`;
  });
}

export function RubatoSegnoSpanPieces({ items, locale }: { items: readonly SegnoInnerItem[]; locale: string | undefined }) {
  const keys = pieceKeys(items);
  return (
    <div data-rubato-segno-inner-panel="">
      {items.map((item, index) => (
        <div key={keys[index]} data-rubato-segno-piece={item.kind}>
          <Piece item={item} locale={locale} />
        </div>
      ))}
    </div>
  );
}

export function RubatoSegnoSpanLine(props: {
  place: SegnoSpanPlace;
  summary: SegnoSpanSummary | null | undefined;
  companionId: string | undefined;
  environmentId: EnvironmentId | undefined;
  locale: string | undefined;
}) {
  const { place, summary, companionId, environmentId, locale } = props;
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<readonly SegnoInnerItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const live = place.placement === "live";
  const runsOn = place.until === null;
  const version = summary ? `${summary.from}:${summary.to}:${summary.tools}:${summary.thinking}:${summary.text}` : "";
  const visible = useRubatoRoomVisible(open);

  useEffect(() => {
    if (!visible || !environmentId || !companionId) return;
    let stopped = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const answer = await rubatoCompanion.innerItems(environmentId, companionId, place.after, place.until);
        if (stopped) return;
        setItems(answer.items);
        setFailed(false);
      } catch {
        if (!stopped) setFailed(true);
      }
      if (!stopped && runsOn) timer = window.setTimeout(load, LIVE_POLL_MS);
    };
    void load();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // A span that ends at a bubble is read again only when its summary moved.
  }, [visible, environmentId, companionId, place.after, place.until, runsOn, version]);

  const empty = !summary || summary.from === null;
  if (empty && !live) return null;
  const counts = summary && !empty ? spanCounts(summary) : [];
  const wakes = summary && !empty ? wakeCounts(summary) : [];
  const duration =
    summary && summary.from !== null && summary.to !== null ? spanDuration(summary.to - summary.from, locale) : null;

  return (
    <div data-rubato-segno-span="" data-placement={place.placement} data-open={open ? "" : undefined}>
      <button type="button" data-rubato-segno-span-line="" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span data-rubato-segno-chevron="" aria-hidden="true" />
        {live ? <span data-rubato-segno-live-dot="" aria-hidden="true" /> : null}
        {live ? <span data-part="">Working now</span> : null}
        {/* The name is its own element, so the interface translates it; the count stays a number. */}
        {wakes.map(({ label, count }) => (
          <span key={`wake:${label}`} data-part="">
            <span>{label}</span> {count}
          </span>
        ))}
        {counts.map((word) => (
          <span key={word} data-part="">
            {word}
          </span>
        ))}
        {duration ? <span data-part="">{duration}</span> : null}
      </button>
      {open ? (
        items === null ? (
          <div data-rubato-segno-inner-panel="" data-loading="">
            {failed ? "Could not read this part of the conversation." : "Loading…"}
          </div>
        ) : items.length === 0 ? (
          <div data-rubato-segno-inner-panel="" data-loading="">
            Nothing yet.
          </div>
        ) : (
          <RubatoSegnoSpanPieces items={items} locale={locale} />
        )
      ) : null}
    </div>
  );
}

export type { SegnoLiveWork } from "./rubatoSegnoRoom";

/** The conversation stamps the person's message a moment after the bridge took it in. */
const TURN_SLACK_MS = 1_000;

/**
 * The kind of work the companion's tool does right now (null while it thinks) and its steps since
 * the person spoke (`after`), asked of the bridge about once a second while the person's turn runs
 * (`active`). The thread never carries the companion's work (intent companion-segno rev 17), so the
 * room asks for it (user a9b0890f).
 */
export function useCompanionLiveWork(
  environmentId: EnvironmentId | undefined,
  companionId: string | undefined,
  active: boolean,
  after: number | null,
): SegnoLive {
  const [live, setLive] = useState<SegnoLive>(NO_SEGNO_LIVE);
  const visible = useRubatoRoomVisible(active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polling: the bridge's answer arrives over time
  useEffect(() => {
    if (!visible || !environmentId || !companionId) return;
    const stop = startLiveWorkPoll(
      async (signal) =>
        segnoLive(await rubatoCompanion.live(environmentId, companionId, after === null ? undefined : after - TURN_SLACK_MS, signal)),
      setLive,
      sameSegnoLive,
    );
    return () => {
      stop();
      setLive(NO_SEGNO_LIVE);
    };
  }, [environmentId, companionId, visible, after]);
  return visible ? live : NO_SEGNO_LIVE;
}

/**
 * The summary of every span of the room, asked again when the bubbles change and every so often
 * while the room is open, more often while the companion is working.
 */
export function useSegnoSpanSummaries(input: {
  environmentId: EnvironmentId | undefined;
  companionId: string | undefined;
  boundaries: readonly number[];
  after: number | undefined;
  working: boolean;
}): ReadonlyArray<SegnoSpanSummary | null> {
  const { environmentId, companionId, after, working } = input;
  const [spans, setSpans] = useState<ReadonlyArray<SegnoSpanSummary | null>>([]);
  // The bubble times as one value, so a new array of the same times asks nothing again.
  const key = input.boundaries.join(",");
  const cacheKey = JSON.stringify([environmentId, companionId, after, key]);
  const last = useRef<{ key: string; revision?: string } | null>(null);
  const visible = useRubatoRoomVisible(Boolean(environmentId && companionId));
  useEffect(() => {
    if (!visible || !environmentId || !companionId) return;
    let stopped = false;
    let timer: number | undefined;
    const controller = new AbortController();
    const boundaries = key ? key.split(",").map(Number) : [];
    const load = async () => {
      if (document.visibilityState === "visible") {
        try {
          const answer = await rubatoCompanion.inner(environmentId, companionId, boundaries, after,
            last.current?.key === cacheKey ? last.current.revision : undefined, controller.signal);
          if (!stopped && answer.spans) {
            last.current = { key: cacheKey, ...(answer.revision ? { revision: answer.revision } : {}) };
            setSpans(answer.spans);
          }
        } catch {
          // The bridge is restarting or older than this room: the lines stay as they were.
        }
      }
      if (!stopped) timer = window.setTimeout(load, working ? 3_000 : 15_000);
    };
    void load();
    return () => {
      stopped = true;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [environmentId, companionId, key, after, working, visible, cacheKey]);
  return spans;
}
