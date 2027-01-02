import { appLaunchId, appReplyParts } from "@t3tools/shared/rubatoCompanionApps";
import { AppLaunchCard, RoomApps } from "./RubatoCompanionApps";
import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";
import { roomFormat } from "../../state/rubatoRoomCache";
// Segno's chat room (user f38c36a6): the thread drawn as a messenger, not as a work log. It stands
// where the ordinary timeline stands in Segno's thread (companion-edits.mjs, ChatView) and reads the
// same timeline. The person's bubbles sit on the right in the accent color, Segno's on the left in a
// soft glass tone; a group's last bubble carries the tail; time lines mark long gaps; three dots
// bounce in Segno's bubble while it writes an answer. A bubble that arrives while the room is open
// springs in: up from the composer for the person's, a short pop for Segno's. Motion stops for
// prefers-reduced-motion (RubatoSegnoChat.css).
//
// Between the bubbles, one quiet line holds what the companion did there — thinking, words to itself,
// tools, what woke it — and opens in place (RubatoSegnoInner.tsx, user f8828a9f). The person's own
// bubble shows a pencil on hover, as an ordinary thread does (RubatoMessageEdit.tsx, user 97580a28):
// the bubble becomes an editor, and sending rewinds to just before that message and sends the edit.
// Its menu (right click, or a long press on the rim) offers the same edit, and "Rewind from here": the
// conversation goes back to just before that message and the message returns to the composer.
// Files stay either way: the companion's home is its own record (diary, notes), committed as it goes.
//
// Two things the companion did stay out of that line, because the person needs them without opening
// it: a conversation it started or forked shows as a work card that follows that conversation live
// (RubatoWorkCard.tsx), and a record it committed to its home leaves one grey line with its own words
// for the change ("Memory changed · …"), read from the conversation's own companion_commit call (segno_commit in older transcripts) — so the
// line is this conversation's change, not a file change seen from outside.
//
// The room has what an ordinary thread has for moving through a long conversation: the timeline at
// its left edge, one mark per turn with the person's words and the answer on hover (the same
// RubatoTimelineRail an ordinary thread draws), and "Scroll to end" over the composer once the reader
// has left the end; it counts the companion's messages that arrive meanwhile. The room draws its
// latest three days, each under its day's name that stays at the top while the day scrolls by, and
// draws the day before as the reader nears the top. Page keys move the room from the composer or
// from anywhere outside a field, a bubble shows its time on hover, and either side's bubble has a
// menu with Copy (user f7c42421).
import {
  Fragment,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  memo,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { ThreadId, type EnvironmentId, type MessageId, type ScopedThreadRef } from "@t3tools/contracts";
import { replyBubbleGapMs, replyBubbles } from "@t3tools/shared/rubatoReplyBubbles";
import { roomTasks } from "@t3tools/shared/rubatoRoomDelivery";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { historyGapSeamsByRow } from "@t3tools/client-runtime/state/threads";
import { companionDayKey, companionWelcome } from "@t3tools/shared/rubatoCompanionTimelineUi";
import { ChevronDownIcon } from "lucide-react";

import { useAssetUrls } from "~/assets/assetUrls";
import { subscribeUiLanguage, uiLanguage, uiText } from "../../rubatoI18n";
import { selectMessageImageResources, type TimelineEntry } from "../../session-logic";
import type { ChatImageAttachment, ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { MessageCopyButton } from "./MessageCopyButton";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import {
  editRubatoMessage,
  RubatoEditMessageButton,
  RubatoMessageEditor,
  useRubatoMessageEditing,
} from "./RubatoMessageEdit";
import { RubatoLiveStatusLine } from "./RubatoLiveStatusLine";
import { RubatoSegnoSpanLine, useCompanionLiveWork, useSegnoSpanSummaries } from "./RubatoSegnoInner";
import { RubatoWorkCard } from "./RubatoWorkCard";
import { rubatoLaunchOfSegno } from "./rubatoWorkCardModel";
import type { SegnoSpanSummary } from "../../state/rubatoCompanion";
import { loadedRoomPage, RubatoRoomRail } from "./RubatoRoomRail";
import { useRoomFind } from "./RubatoRoomFind";
import { ThreadFindTimelineContext } from "./ThreadFindProvider";
import { useThreadFindHighlights } from "./threadFindHighlights";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";
import { railDayTitle } from "./rubatoTimelineRail.logic";
import { isHorizontalWheel } from "./timelineScrollTarget";
import {
  arrivals,
  NO_SEGNO_LIVE,
  ROOM_RECENT_DAYS,
  segnoChatItems,
  segnoDays,
  segnoDaysThrough,
  segnoDrawStart,
  segnoIsWriting,
  segnoSpans,
  segnoTurnStart,
  segnoTypingLines,
  segnoLiveStatus,
  spanDuration,
  splitHtmlFileLines,
  type SegnoChatItem,
  type SegnoChatMessageInput,
  type SegnoLive,
  type SegnoLiveWork,
} from "./rubatoSegnoRoom";
import { RubatoCompanionHtmlCard } from "./RubatoCompanionHtmlCard";
import "./RubatoSegnoChat.css";
import { RubatoCallCard } from "./RubatoCallCard";
import { callPlacement, withoutCallSpeech } from "./rubatoCallRoom";
import { useRoomCalls } from "../../state/rubatoCall";
import { proposalPlacement, shownProposals } from "../../state/rubatoCompanionModel";
import { RubatoOnboardingChips, RubatoProposalCard, useCompanionProposals } from "./RubatoCompanionProposals";
import { HiddenThreadContext } from "./backgroundThread";
import { RubatoPresentCard, useReadAtBottom, useRoomDelivery } from "./RubatoPresentModal";
import { PROGRESS_HEIGHT, RoomPanelContext, RubatoRoomProgress } from "./RubatoRoomProgress";

function forwardWheelToTimeline(event: WheelEvent, timeline: HTMLElement): void {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.deltaY === 0 ||
    isHorizontalWheel(event.deltaY, event)
  ) {
    return;
  }
  event.preventDefault();
  const pixelsPerUnit =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? timeline.clientHeight
        : 1;
  timeline.scrollBy({ top: event.deltaY * pixelsPerUnit });
}

/** Spoken words: a light line in the bubble's own ink, the way ChatGPT marks a dictation. */
const VOICE_UNDERLINE = {
  textDecorationLine: "underline",
  textDecorationThickness: "1px",
  textDecorationColor: "color-mix(in srgb, currentColor 18%, transparent)",
  textUnderlineOffset: "0.3em",
} as const;

/** Closer to the end than this, the room follows new bubbles down. */
const FOLLOW_PX = 64;
/** How long the room's own smooth scroll to the end may take; its frames do not count as leaving. */
const GLIDE_MS = 1_000;
/** "Scroll to end" waits this long after the reader leaves the end, so passing frames do not flash it. */
const PILL_DELAY_MS = 150;
/** Room left above a turn the timeline jumps to, under the title bar (the lane's pt-14). */
const JUMP_TOP_PX = 64;
/** Closer to the top than this, the room draws the day before (or asks for earlier history). */
const EARLIER_PX = 200;
/** Window after a programmatic snap or layout resize where non-user scroll events cannot detach atEnd. */
const LAYOUT_SETTLE_MS = 1_000;
/** Window after a wheel/touch/pointer/key gesture where a scroll event counts as the reader moving. */
const USER_GESTURE_MS = 1_000;

export interface SegnoHistoryControls extends Omit<MessagesTimelineHistoryControls, "error"> {
  readonly error?: string | null;
  readonly onLoadRecent?: (throughEntryId: string) => void;
}

function messagesOf(entries: ReadonlyArray<TimelineEntry>): SegnoChatMessageInput[] {
  const messages: SegnoChatMessageInput[] = [];
  for (const entry of entries) {
    if (entry.kind !== "message") continue;
    messages.push({
      id: entry.message.id,
      role: entry.message.role,
      text: entry.message.text,
      createdAt: entry.message.createdAt,
      streaming: entry.message.streaming,
      attachments: entry.message.attachments,
    });
  }
  return messages;
}

function useLocale(): string | undefined {
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  return language === "ko" ? "ko-KR" : undefined;
}

/** The tail at a group's last bubble, drawn in the bubble's own color (--rubato-bubble). */
function Tail() {
  return (
    <svg data-rubato-segno-tail="" viewBox="0 0 12 16" aria-hidden="true">
      <path d="M0 0 L0 16 C3 16 9 16.5 12 15 C8 13.5 6 10 6 4 L6 0 Z" />
    </svg>
  );
}

/** The person's pictures, drawn the way the ordinary thread draws them (MessagesTimeline). */
function Images({ images, environmentId }: { images: ReadonlyArray<ChatImageAttachment>; environmentId: EnvironmentId }) {
  const resources = useMemo(() => selectMessageImageResources(images), [images]);
  const urls = useAssetUrls(environmentId, resources);
  const urlById = new Map(resources.flatMap((resource, index) => (urls[index] ? [[resource.attachmentId, urls[index]!] as const] : [])));
  return (
    <div data-rubato-segno-images="">
      {images.map((image) => {
        const src = urlById.get(image.id) ?? image.previewUrl;
        return src ? (
          <a key={image.id} href={src} target="_blank" rel="noreferrer">
            <img src={src} alt={image.name ?? ""} loading="lazy" decoding="async" />
          </a>
        ) : (
          <span key={image.id} data-rubato-segno-image-pending="">{image.name}</span>
        );
      })}
    </div>
  );
}

/** How long a finger rests on a bubble before its menu opens. */
const LONG_PRESS_MS = 500;

/** A bubble's menu: copy, and on the person's bubble edit it or rewind the conversation to just before it. */
function BubbleMenu({
  text,
  onEdit,
  onRewind,
  onClose,
}: {
  text: string;
  onEdit: (() => void) | undefined;
  onRewind: (() => void) | undefined;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const away = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  return (
    <div ref={menu} role="menu" data-rubato-segno-menu="">
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void navigator.clipboard?.writeText(text);
          onClose();
        }}
      >
        Copy
      </button>
      {onEdit ? (
        <button
          type="button"
          role="menuitem"
          data-rubato-segno-edit-item=""
          onClick={() => {
            onClose();
            onEdit();
          }}
        >
          Edit message
        </button>
      ) : null}
      {onRewind ? (
        <button
          type="button"
          role="menuitem"
          data-rubato-segno-rewind=""
          onClick={() => {
            onClose();
            onRewind();
          }}
        >
          <span>Rewind from here</span>
          <small>This message and everything after it leave the conversation. Diary and record files stay.</small>
        </button>
      ) : null}
    </div>
  );
}

/** The hover time below a bubble: the clock, with the full date on a longer hover. */
function BubbleTime({ at, locale }: { at: number; locale: string | undefined }) {
  const date = new Date(at);
  return (
    <time
      data-rubato-segno-at=""
      dateTime={date.toISOString()}
      title={roomFormat(locale, "title").format(date)}
    >
      {roomFormat(locale).format(date)}
    </time>
  );
}

/** Text selected inside this element: the browser's own menu copies it, so ours stays away. */
function selectsWithin(element: Element): boolean {
  const selection = element.ownerDocument.getSelection();
  return !!selection && !selection.isCollapsed && selection.containsNode(element, true);
}

/** What editing the person's bubble needs: ChatView's edit host is keyed by the thread. */
interface BubbleEdit {
  threadKey: string;
  message: ChatMessage;
  /** A turn runs: the editor keeps its draft and waits to send. */
  busy: boolean;
}

// Capture the first real size before allowing the browser to skip a row. A
// guessed height on first layout would move the reading anchor during prepend.
let rowSizes: ResizeObserver | undefined;
function observeRow(node: HTMLDivElement) {
  if (typeof ResizeObserver === "undefined") return;
  rowSizes ??= new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      if (contentRect.height <= 0 || !(target instanceof HTMLElement)) continue;
      target.style.containIntrinsicBlockSize = `auto ${contentRect.height}px`;
      target.dataset.roomMeasured = "";
      rowSizes?.unobserve?.(target);
    }
  });
  rowSizes.observe(node);
  return () => rowSizes?.unobserve?.(node);
}

function Bubble({
  item,
  enter,
  locale,
  cwd,
  environmentId,
  threadRef,
  onRewind,
  edit,
}: {
  item: Extract<SegnoChatItem, { kind: "bubble" }>;
  enter: boolean;
  locale: string | undefined;
  cwd: string | undefined;
  environmentId: EnvironmentId | undefined;
  /**
   * The companion's thread: ChatMarkdown loads a file named by an absolute path through it, so a
   * picture or a video the companion sent draws in place and any other file opens in the side panel,
   * as in an ordinary thread.
   */
  threadRef: ScopedThreadRef | undefined;
  /** The person's bubble only: rewinds the conversation to just before it. */
  onRewind?: (() => void) | undefined;
  /** The person's bubble only: edits it in place. */
  edit?: BubbleEdit | undefined;
}) {
  const [menu, setMenu] = useState(false);
  const press = useRef<number | undefined>(undefined);
  const endPress = () => {
    if (press.current !== undefined) window.clearTimeout(press.current);
    press.current = undefined;
  };
  const closeMenu = useCallback(() => setMenu(false), []);
  const editing = useRubatoMessageEditing(edit?.threadKey ?? "", item.id as MessageId);
  if (editing && edit) {
    return (
      <div data-rubato-segno-row="" data-side={item.side} data-group-start="" data-group-end="" data-editing="">
        <div data-rubato-segno-editor="">
          <RubatoMessageEditor threadKey={edit.threadKey} message={edit.message} busy={edit.busy} />
        </div>
      </div>
    );
  }
  const appId = item.side === "segno" && !item.streaming ? appLaunchId(item.text) : null;
  if (appId) return <div ref={observeRow} data-timeline-row-id={item.id}><AppLaunchCard id={appId} /></div>;
  const segnoSplit = item.side === "segno" ? splitHtmlFileLines(item.text) : null;
  const personFilesSplit = item.files ? splitHtmlFileLines(item.files) : null;
  const htmlFiles = segnoSplit ? segnoSplit.htmlFiles : (personFilesSplit?.htmlFiles ?? []);
  return (
    <div
      data-rubato-segno-row=""
      className="flex-wrap"
      ref={observeRow}
      data-timeline-row-id={item.id}
      data-side={item.side}
      data-group-start={item.groupStart ? "" : undefined}
      data-group-end={item.groupEnd ? "" : undefined}
      data-enter={enter ? (item.side === "me" ? "send" : "arrive") : undefined}
      data-menu-open={menu ? "" : undefined}
    >
      <div
        data-rubato-segno-bubble=""
        className="select-text"
        data-has-html={htmlFiles.length > 0 ? "" : undefined}
        data-thread-find-text=""
        onContextMenu={(event: ReactMouseEvent) => {
          if (event.defaultPrevented || selectsWithin(event.currentTarget)) return;
          // Touch can request the native menu before the browser has selected the word.
          if (event.target !== event.currentTarget &&
              "pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch") return;
          event.preventDefault();
          setMenu(true);
        }}
        onPointerDown={(event: ReactPointerEvent) => {
          // A long press on the words belongs to native text selection, not the bubble menu.
          if (event.pointerType !== "touch" || event.target !== event.currentTarget) return;
          endPress();
          const bubble = event.currentTarget;
          press.current = window.setTimeout(() => {
            if (!selectsWithin(bubble)) setMenu(true);
          }, LONG_PRESS_MS);
        }}
        onPointerUp={endPress}
        onPointerMove={endPress}
        onPointerCancel={endPress}
      >
        {item.images.length > 0 && environmentId ? <Images images={item.images} environmentId={environmentId} /> : null}
        {segnoSplit ? (
          segnoSplit.text ? (
            <ChatMarkdown text={segnoSplit.text} cwd={cwd} threadRef={threadRef} isStreaming={item.streaming} renderInsights lineBreaks />
          ) : null
        ) : /^ {0,3}>[ \t]*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/im.test(item.text) ? (
          <ChatMarkdown text={item.text} cwd={cwd} threadRef={threadRef} isStreaming={false} parseRawHtml={false} lineBreaks className="text-inherit" />
        ) : item.text ? (
          <p className="whitespace-pre-wrap break-words" style={item.voiced ? VOICE_UNDERLINE : undefined}>
            {item.text}
          </p>
        ) : null}
        {personFilesSplit?.text ? <ChatMarkdown text={personFilesSplit.text} cwd={cwd} threadRef={threadRef} isStreaming={false} /> : null}
        {htmlFiles.map((htmlFile, index) => (
          <RubatoCompanionHtmlCard
            // oxlint-disable-next-line react/no-array-index-key -- a message can link the same file path more than once
            key={`${htmlFile.path}:${index}`}
            label={htmlFile.label}
            path={htmlFile.path}
            cwd={cwd}
            environmentId={environmentId}
            threadRef={threadRef}
          />
        ))}
        {item.attachmentNames.length > 0 ? (
          <div data-rubato-segno-attachments="">
            {item.attachmentNames.map((name) => (
              <span key={name}>{name}</span>
            ))}
          </div>
        ) : null}
        {item.groupEnd ? <Tail /> : null}
      </div>
      <div data-rubato-segno-actions="">
        {item.text ? <MessageCopyButton text={item.text} variant="ghost" size="icon-xs" /> : null}
        {edit ? (
          <span data-rubato-segno-edit="">
            {/* Opens while the companion works too: the editor keeps the draft and waits to send. */}
            <RubatoEditMessageButton threadKey={edit.threadKey} messageId={edit.message.id} busy={false} />
          </span>
        ) : null}
        <BubbleTime at={item.at} locale={locale} />
      </div>
      {menu ? (
        <BubbleMenu
          text={item.text}
          onEdit={edit ? () => editRubatoMessage(edit.threadKey, edit.message.id) : undefined}
          onRewind={onRewind}
          onClose={closeMenu}
        />
      ) : null}
    </div>
  );
}

/** A reply said longer ago than this shows all its bubbles at once. */
const TYPED_WITHIN_MS = 60_000;

/**
 * Only a short conversational pair splits. A pair that arrives while the room is open
 * appears one bubble at a time, with writing dots before the second.
 */
const Bubbles = memo(function Bubbles({ writing, rewind, message, threadKey, busy, ...props }:
  Omit<Parameters<typeof Bubble>[0], "edit" | "onRewind"> & {
    writing: boolean;
    rewind: ((id: MessageId) => void) | undefined;
    message: ChatMessage | undefined;
    threadKey: string | undefined;
    busy: boolean;
  }) {
  const { item } = props;
  const edit = message?.role === "user" && threadKey ? { message, threadKey, busy } : undefined;
  const onRewind = rewind ? () => rewind(item.id as MessageId) : undefined;
  const parts = item.side === "segno" && !item.streaming ? replyBubbles(item.text).flatMap(appReplyParts) : [];
  // Only words said just now are typed out; a room drawn again shows older ones whole.
  const [shown, setShown] = useState(() =>
    props.enter && Date.now() - item.at < TYPED_WITHIN_MS ? 1 : Number.POSITIVE_INFINITY,
  );
  const next = parts[shown];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: the next bubble shows once its typing time has passed
  useEffect(() => {
    if (next === undefined) return;
    const timer = window.setTimeout(() => setShown((count) => count + 1), replyBubbleGapMs(next));
    return () => window.clearTimeout(timer);
  }, [next]);
  if (parts.length < 2) return <Bubble {...props} edit={edit} onRewind={onRewind} />;
  const last = parts.length - 1;
  return (
    <>
      {parts.slice(0, shown).map((text, index) => (
        <Bubble
          // oxlint-disable-next-line react/no-array-index-key -- a message's bubbles have no identity besides their order
          key={index}
          {...props}
          item={{ ...item, text, groupStart: item.groupStart && index === 0, groupEnd: item.groupEnd && index === last }}
        />
      ))}
      {shown < parts.length && !writing ? <Writing /> : null}
    </>
  );
});

/** Each kind of work as a small mark, around (0, 0) (mobile RoomMotion.tsx draws the same). */
const WORK_MARKS: Record<SegnoLiveWork, readonly string[]> = {
  search: ["M -2.2 -6.8 a 4.6 4.6 0 1 0 0.01 0", "M 1.3 1.3 L 5.6 5.6"],
  file: ["M -4.8 -6.5 L 1.6 -6.5 L 4.8 -3.3 L 4.8 6.5 L -4.8 6.5 Z", "M -2.6 -0.6 L 2.6 -0.6", "M -2.6 2.6 L 2.6 2.6"],
  terminal: [
    "M -6.4 -5.2 L 6.4 -5.2 Q 7.4 -5.2 7.4 -4.2 L 7.4 4.6 Q 7.4 5.6 6.4 5.6 L -6.4 5.6 Q -7.4 5.6 -7.4 4.6 L -7.4 -4.2 Q -7.4 -5.2 -6.4 -5.2 Z",
    "M -4.2 -2 L -1.6 0.3 L -4.2 2.6",
    "M 0.4 2.8 L 3.8 2.8",
  ],
  other: ["M 0 -6.5 Q 0.9 -0.9 6.5 0 Q 0.9 0.9 0 6.5 Q -0.9 0.9 -6.5 0 Q -0.9 -0.9 0 -6.5 Z"],
};

function WorkMark(props: { readonly mark: SegnoLiveWork | "think"; readonly size: number }) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="-8 -8 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {props.mark === "think"
        ? [-4.5, 0, 4.5].map((x) => <circle key={x} cx={x} cy={0} r={1.5} fill="currentColor" stroke="none" />)
        : WORK_MARKS[props.mark].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

function Writing(props: { readonly live?: SegnoLive; readonly startedAt?: number | null; readonly locale?: string | undefined; readonly children?: ReactNode }) {
  const live = props.live ?? NO_SEGNO_LIVE;
  const [open, setOpen] = useState(false);
  const lines = open ? segnoTypingLines(live) : [];
  const status = segnoLiveStatus(live, uiText);
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a clock: the opened bubble's time moves each second
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [open]);
  const startedAt = props.startedAt ?? null;
  return (
    <div data-rubato-segno-row="" data-side="segno" data-group-start="" data-rubato-segno-writing="">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setNow(Date.now());
          setOpen((value) => !value);
        }}
      >
        <RubatoLiveStatusLine
          label={status.label}
          icon={status.mark ? <WorkMark mark={status.mark} size={15} /> : undefined}
          accentIcon={status.running}
        />
        {open && startedAt !== null ? <span data-rubato-segno-elapsed="">{spanDuration(now - startedAt, props.locale)}</span> : null}
      </button>
      {open ? (
        <div data-rubato-segno-lines="">
          {lines.map((line) => (
            <span key={line.key} data-rubato-segno-line="" data-now={line.now ? "" : undefined}>
              <WorkMark mark={line.mark} size={15} />
              <span>
                {line.verb}
                {line.label ? (
                  <>
                    {" "}
                    <span translate="no">{line.label}</span>
                  </>
                ) : null}
              </span>
            </span>
          ))}
          {props.children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * One room per conversation: Segno's and Roo's rooms share this spot in ChatView, so the room is
 * keyed by its thread and every room opens fresh, at its end, instead of carrying the last room's
 * place, drawn days and arrivals along.
 */
function ProgressSlot({ environmentId, bottom, locale, onHeight }: {
  environmentId: EnvironmentId | undefined;
  bottom: number;
  locale: string | undefined;
  onHeight: (height: number) => void;
}) {
  const panel = use(RoomPanelContext);
  const tasks = useMemo(() => roomTasks(panel), [panel]);
  const height = tasks.length && environmentId ? PROGRESS_HEIGHT : 0;
  useLayoutEffect(() => onHeight(height), [height, onHeight]);
  return height && environmentId ? (
    <RubatoRoomProgress environmentId={environmentId} tasks={tasks} bottom={bottom} locale={locale} />
  ) : null;
}

export function RubatoSegnoChat(props: Parameters<typeof RubatoSegnoRoom>[0]) {
  const background = use(HiddenThreadContext);
  const roomHome = use(RoomApps)?.active === true;
  return (
    <HiddenThreadContext value={background || roomHome}>
      <RubatoSegnoRoom key={props.threadId} {...props} />
    </HiddenThreadContext>
  );
}

interface SegnoRoomProps {
  entries: ReadonlyArray<TimelineEntry>;
  working: boolean;
  cwd: string | undefined;
  /** Where the thread's attachments are served from. */
  environmentId?: EnvironmentId | undefined;
  /** Room kept under the last bubble for the composer that floats over the room. */
  bottomInset: number;
  /** Where "Scroll to end" floats: just above the composer (ChatView measures it). */
  scrollToEndClearance?: number | undefined;
  historyControls?: SegnoHistoryControls | undefined;
  /** The companion's thread. */
  threadId?: string | undefined;
  /** ChatView's key for the thread, which its message edit host answers to (RubatoMessageEdit.tsx). */
  threadKey?: string | undefined;
  /**
   * Rewinds the conversation to just before `messageId` and puts it back in the composer, files
   * untouched (ChatView's revert, which a companion room takes through RubatoCompanionRewind.ts).
   */
  onRewind?: ((messageId: MessageId) => void) | undefined;
}

function RubatoSegnoRoom(props: SegnoRoomProps) {
  const navigation = useRoomFind({
    threadKey: props.threadKey,
    threadId: props.threadId,
    environmentId: props.environmentId,
    revision: `${props.entries.at(-1)?.id}:${props.working}`,
    hidden: use(HiddenThreadContext),
  });
  return (
    <ThreadFindTimelineContext value={navigation.timeline}>
      <RubatoSegnoContent {...props} navigation={navigation} />
    </ThreadFindTimelineContext>
  );
}

function RubatoSegnoContent(props: SegnoRoomProps & { navigation: ReturnType<typeof useRoomFind> }) {
  const { navigation } = props;
  const find = use(ThreadFindTimelineContext)!;
  const companionChoice = useRubatoCompanion().companions.find((item) => item.threadId === props.threadId);
  const companionId = companionChoice?.id;
  const hidden = !useRubatoRoomVisible(true);
  const delivery = useRoomDelivery(props.environmentId, companionId, hidden);
  // A call's card replaces the person's call speech the thread kept (rubatoCallRoom.ts).
  const calls = useRoomCalls(props.environmentId ?? null, companionId);
  const items = useMemo(() => segnoChatItems(withoutCallSpeech(messagesOf(props.entries), calls), delivery.cards),
    [props.entries, calls, delivery.cards]);
  const placement = useMemo(() => callPlacement(items, calls), [items, calls]);
  // What the companion proposes to change stands among the bubbles by when it was written.
  const proposals = useCompanionProposals(props.environmentId, hidden ? undefined : companionId, `${items.length}:${props.working}`);
  const proposalPlace = useMemo(
    () =>
      proposalPlacement(
        items.flatMap((item) => (item.kind === "bubble" ? [{ id: item.id, at: item.at }] : [])),
        shownProposals(proposals.proposals, null),
      ),
    [items, proposals.proposals],
  );
  const { onboarding, waking } = companionWelcome(companionId, companionChoice?.onboarding, proposals.waking, items.length);
  const messageById = useMemo(() => {
    const byId = new Map<string, ChatMessage>();
    for (const entry of props.entries) if (entry.kind === "message") byId.set(entry.message.id, entry.message);
    return byId;
  }, [props.entries]);
  const writing = segnoIsWriting(items, props.working);
  const turnStart = segnoTurnStart(items);
  const live = useCompanionLiveWork(props.environmentId, companionId, writing, turnStart);
  const locale = useLocale();
  const partial = props.historyControls?.hasMoreHistory === true;
  const spans = useMemo(() => segnoSpans(items, { writing: props.working, partial }), [items, props.working, partial]);
  const summaries = useSegnoSpanSummaries({
    environmentId: props.environmentId,
    companionId,
    boundaries: spans.boundaries,
    after: spans.after,
    working: props.working,
  });
  const { environmentId, threadId, threadKey, onRewind } = props;
  const threadRef = useMemo(
    () => (environmentId && threadId ? scopeThreadRef(environmentId, ThreadId.make(threadId)) : undefined),
    [environmentId, threadId],
  );
  const callCard = (call: (typeof calls)[number]) => (
    <RubatoCallCard key={call.id} call={call} environmentId={environmentId}
      title={companionChoice?.title ?? call.companion} locale={locale} />
  );
  const proposalCard = (proposal: (typeof proposals.proposals)[number]) =>
    companionId ? (
      <RubatoProposalCard
        key={`proposal:${proposal.id}`}
        proposal={proposal}
        name={companionChoice?.title}
        companionId={companionId}
        environmentId={environmentId}
        threadId={threadId}
        onUpdate={proposals.update}
        onRefresh={() => void proposals.refresh()}
      />
    ) : null;
  // The work behind a reply stands above its bubble; what came of it (cards, memory changes) below.
  const spanOutcome = (place: (typeof spans)["tail"] | undefined, key: string) =>
    place ? <SegnoSpanOutcome key={`${key}:outcome`} summary={summaries[place.index]} environmentId={environmentId} locale={locale} /> : null;
  const spanLine = (place: (typeof spans)["tail"] | undefined, key: string) =>
    place ? [
      <RubatoSegnoSpanLine
        key={key}
        place={place}
        summary={summaries[place.index]}
        companionId={companionId}
        environmentId={environmentId}
        locale={locale}
      />,
      place.placement === "attached" ? null : spanOutcome(place, key),
    ] : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Bubbles already there when the room's history first arrives stay still; later ones spring in.
  const seen = useRef<{ ids: Set<string>; latest: number } | null>(null);
  const animated = useRef(new Set<string>());
  // Bubbles that arrived since the last render, read once by the effect that follows them.
  const fresh = useRef<string[]>([]);
  useMemo(() => {
    const bubbles = items.filter((item) => item.kind === "bubble");
    if (seen.current === null) {
      if (bubbles.length > 0)
        seen.current = { ids: new Set(bubbles.map((item) => item.id)), latest: Math.max(...bubbles.map((item) => item.at)) };
      return;
    }
    for (const id of arrivals(bubbles, seen.current)) {
      animated.current.add(id);
      fresh.current.push(id);
    }
  }, [items]);

  const page = useMemo(
    () => navigation.data ?? loadedRoomPage(items, navigation.dayKey),
    [navigation.data, items, navigation.dayKey],
  );
  const scroller = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const attachScroller = useCallback((el: HTMLDivElement | null) => {
    scroller.current = el;
    setViewport(el);
  }, []);
  const lane = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const opened = useRef(false);
  useReadAtBottom(scroller, environmentId, companionId, delivery.reading, items);
  const needsSnapOnVisible = useRef(false);
  const lastScrollTop = useRef(0);
  const lastScrollHeight = useRef(0);
  const lastClientHeight = useRef(0);
  const layoutSettlingUntil = useRef(0);
  const lastUserGestureAt = useRef(-Infinity);
  // Until this time the room's own smooth scroll to the end is under way. A reader's gesture ends it.
  const glideUntil = useRef(0);
  const pillTimer = useRef<number | undefined>(undefined);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  // The companion's messages that arrived while the reader was away from the end.
  const [unread, setUnread] = useState(0);
  // The index spans the whole conversation; the body still opens on the three latest active days.
  const [drawnDays, setDrawnDays] = useState(ROOM_RECENT_DAYS);
  const drawStart = useMemo(() => segnoDrawStart(items, drawnDays), [items, drawnDays]);
  const days = useMemo(() => segnoDays(items, drawStart), [items, drawStart]);
  const history = props.historyControls;
  // What the reader looks at before more is drawn above it, so it stays where it was on screen.
  const anchorBeforeDraw = useRef<{ row: HTMLElement; top: number } | null>(null);
  const awaitingHistory = useRef(false);
  const [destination, setDestination] = useState<{ id: string; search: boolean } | null>(null);
  const pendingDay = useRef<string | null>(null);
  const trackingDay = useRef(false);
  const revealMatch = useRef<string | null>(null);
  const holdReadingPosition = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    for (const row of element.querySelectorAll<HTMLElement>("[data-rubato-segno-row]")) {
      const box = row.getBoundingClientRect();
      if (box.bottom > top) {
        anchorBeforeDraw.current = { row, top: box.top - top };
        return;
      }
    }
  }, []);
  const drawEarlier = useCallback(() => {
    if (anchorBeforeDraw.current !== null || destination !== null) return;
    if (drawStart > 0) {
      holdReadingPosition();
      setDrawnDays((count) => count + 1);
    } else if (history?.hasMoreHistory && !history.loading) {
      holdReadingPosition();
      awaitingHistory.current = true;
      history.onLoadEarlier();
    }
  }, [drawStart, history, holdReadingPosition, destination]);
  const drawEarlierRef = useRef(drawEarlier);
  useLayoutEffect(() => {
    drawEarlierRef.current = drawEarlier;
  }, [drawEarlier]);
  // History that failed to arrive leaves nothing to hold.
  const historyLoading = history?.loading === true;
  useEffect(() => {
    if (historyLoading || !awaitingHistory.current) return;
    awaitingHistory.current = false;
    anchorBeforeDraw.current = null;
  }, [historyLoading]);

  const { setDayKey } = navigation;
  // The first server page may be only six turns. Extend it once, contiguously, to the same
  // three-day boundary. Deep jumps below use the server's detached page instead.
  const recentStart = navigation.data?.days.at(-Math.min(ROOM_RECENT_DAYS, navigation.data.days.length));
  const recentRequested = useRef(false);
  const recentId = recentStart?.firstEntryId ??
    (navigation.data?.dayKey === recentStart?.dayKey ? navigation.data?.ticks[0]?.entryId : undefined);
  const firstAt = items[0]?.at;
  const loadRecent = history?.onLoadRecent;
  useEffect(() => {
    if (recentRequested.current || !recentId || !recentStart || trackingDay.current ||
        !loadRecent || !history?.hasMoreHistory || historyLoading || hidden || destination ||
        find.findOpen || firstAt === undefined || firstAt <= Date.parse(recentStart.firstAt)) return;
    recentRequested.current = true;
    loadRecent(recentId);
  }, [recentId, recentStart, history?.hasMoreHistory, loadRecent,
    historyLoading, hidden, destination, find.findOpen, firstAt]);

  const gapSeams = useMemo(() => {
    const ordinals = new Map<string, number>();
    if (history?.gaps?.length) {
      for (const entry of props.entries) if (entry.kind === "message" && entry.projectedItem)
        ordinals.set(entry.message.id, entry.projectedItem.item.ordinal);
    }
    return historyGapSeamsByRow(history?.gaps, items, (item) => ordinals.get(item.id));
  }, [history?.gaps, items, props.entries]);

  const settlePill = useCallback(() => {
    if (atEnd.current) {
      window.clearTimeout(pillTimer.current);
      pillTimer.current = undefined;
      setAwayFromEnd(false);
      setUnread(0);
    } else if (pillTimer.current === undefined) {
      pillTimer.current = window.setTimeout(() => {
        pillTimer.current = undefined;
        setAwayFromEnd(!atEnd.current);
      }, PILL_DELAY_MS);
    }
  }, []);
  useEffect(() => () => window.clearTimeout(pillTimer.current), []);
  const snapToEnd = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    glideUntil.current = 0;
    atEnd.current = true;
    needsSnapOnVisible.current = false;
    settlePill();
    if (element.scrollHeight - element.clientHeight - element.scrollTop >= 1)
      element.scrollTo({ top: element.scrollHeight, behavior: "instant" });
    if (element.clientHeight > 0) {
      layoutSettlingUntil.current = Math.max(layoutSettlingUntil.current, performance.now() + LAYOUT_SETTLE_MS);
    }
    lastScrollHeight.current = element.scrollHeight;
    lastClientHeight.current = element.clientHeight;
    lastScrollTop.current = element.scrollTop;
  }, [settlePill]);
  // Work lines, pictures and work cards fill in after the room first draws; while the room is at its
  // end it stays at its end as the lane or viewport grows, so opening never stops part of the way up.
  useEffect(() => {
    const element = scroller.current;
    const content = lane.current;
    if (!element || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === 0) return;
      if (needsSnapOnVisible.current && atEnd.current) {
        needsSnapOnVisible.current = false;
        snapToEnd();
        return;
      }
      if (!opened.current || !atEnd.current) return;
      layoutSettlingUntil.current = Math.max(layoutSettlingUntil.current, performance.now() + LAYOUT_SETTLE_MS);
      const gap = element.scrollHeight - element.scrollTop - element.clientHeight;
      if (gap < 1) {
        lastScrollHeight.current = element.scrollHeight;
        lastClientHeight.current = element.clientHeight;
        lastScrollTop.current = element.scrollTop;
        return;
      }
      if (performance.now() < glideUntil.current) {
        if (element.scrollHeight !== lastScrollHeight.current) {
          glideUntil.current = performance.now() + GLIDE_MS;
          lastScrollHeight.current = element.scrollHeight;
          lastClientHeight.current = element.clientHeight;
          element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
        }
        return;
      }
      snapToEnd();
    });
    observer.observe(content);
    observer.observe(element);
    return () => observer.disconnect();
  }, [snapToEnd]);
  // Returning from Settings/Usage where the room stayed mounted out of sight snaps back to the end.
  useLayoutEffect(() => {
    if (hidden) {
      if (atEnd.current) needsSnapOnVisible.current = true;
      return;
    }
    if (needsSnapOnVisible.current && atEnd.current) {
      const element = scroller.current;
      if (element && element.clientHeight > 0) {
        needsSnapOnVisible.current = false;
        snapToEnd();
      }
    }
  }, [hidden, snapToEnd]);
  const onScroll = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    if (element.clientHeight === 0) return;
    const maxTop = Math.max(0, element.scrollHeight - element.clientHeight);
    const near = maxTop - element.scrollTop < FOLLOW_PX;
    if (needsSnapOnVisible.current && atEnd.current) {
      needsSnapOnVisible.current = false;
      if (element.scrollTop === 0) {
        snapToEnd();
        return;
      }
    }
    const hadLayout = lastScrollHeight.current > 0 && lastClientHeight.current > 0;
    const layoutChanged =
      element.scrollHeight !== lastScrollHeight.current ||
      element.clientHeight !== lastClientHeight.current;
    const nowMs = performance.now();
    const hasRecentUserGesture = nowMs - lastUserGestureAt.current < USER_GESTURE_MS;
    const settlingLayout = hadLayout && (layoutChanged || nowMs < layoutSettlingUntil.current) && !hasRecentUserGesture;
    if (atEnd.current && !near && settlingLayout && nowMs >= glideUntil.current) {
      snapToEnd();
      return;
    }
    lastScrollHeight.current = element.scrollHeight;
    lastClientHeight.current = element.clientHeight;
    lastScrollTop.current = element.scrollTop;
    if (near) glideUntil.current = 0;
    atEnd.current = near || nowMs < glideUntil.current;
    settlePill();
    if (trackingDay.current) {
      const top = element.getBoundingClientRect().top + JUMP_TOP_PX;
      const day = Array.from(element.querySelectorAll<HTMLElement>("[data-room-day]"))
        .find((section) => section.getBoundingClientRect().bottom > top);
      setDayKey(near ? null : day?.dataset.roomDay ?? null);
    }
    if (opened.current && !atEnd.current && element.scrollTop < EARLIER_PX && element.scrollHeight > element.clientHeight
        && (trackingDay.current || !navigation.data))
      drawEarlierRef.current();
  }, [settlePill, setDayKey, navigation.data, snapToEnd]);
  const readerMoves = useCallback(() => {
    trackingDay.current = true;
    pendingDay.current = null;
    revealMatch.current = null;
    setDestination(null);
    glideUntil.current = 0;
    needsSnapOnVisible.current = false;
    layoutSettlingUntil.current = 0;
    lastUserGestureAt.current = performance.now();
  }, []);
  const mediaFrame = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (mediaFrame.current !== undefined) cancelAnimationFrame(mediaFrame.current);
    mediaFrame.current = undefined;
  }, []);
  const onMediaLoadCapture = useCallback(() => {
    if (!atEnd.current) return;
    mediaFrame.current ??= requestAnimationFrame(() => {
      mediaFrame.current = undefined;
      if (!scroller.current?.clientHeight || !atEnd.current || performance.now() < glideUntil.current) return;
      if (performance.now() - lastUserGestureAt.current >= USER_GESTURE_MS) snapToEnd();
    });
  }, [snapToEnd]);
  const glideToEnd = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    trackingDay.current = false;
    pendingDay.current = null;
    setDestination(null);
    setDayKey(null);
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 1) {
      snapToEnd();
      return;
    }
    if (performance.now() < glideUntil.current && lastScrollHeight.current === element.scrollHeight) return;
    glideUntil.current = performance.now() + GLIDE_MS;
    atEnd.current = true;
    needsSnapOnVisible.current = false;
    settlePill();
    lastScrollHeight.current = element.scrollHeight;
    lastClientHeight.current = element.clientHeight;
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  }, [settlePill, setDayKey, snapToEnd]);
  // What just arrived: the person's own message brings the room to the end, as sending does in any
  // messenger; the companion's, while the reader is up the conversation, counts on the pill.
  useEffect(() => {
    const arrived = fresh.current;
    fresh.current = [];
    if (arrived.length === 0) return;
    const sides = new Map(items.flatMap((item) => (item.kind === "bubble" ? [[item.id, item.side] as const] : [])));
    if (!atEnd.current && arrived.some((id) => sides.get(id) === "me")) glideToEnd();
    else if (!atEnd.current) setUnread((count) => count + arrived.filter((id) => sides.get(id) === "segno").length);
  }, [items, glideToEnd]);
  // Page keys move the room when no field has them: PageUp/PageDown, the arrows, Home and End.
  const [progressHeight, setProgressHeight] = useState(0);
  const bottomInset = props.bottomInset + progressHeight;
  useEffect(() => {
    if (hidden) return;
    const onKey = (event: KeyboardEvent) => {
      const element = scroller.current;
      if (!element || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      const free =
        target === document.body ||
        target === document.documentElement ||
        (target instanceof Element &&
          element.contains(target) &&
          target.closest("input, textarea, select, button, summary, a, [contenteditable]") === null);
      if (!free || document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      const page = Math.max(40, element.clientHeight - bottomInset - 80);
      const by = (delta: number, behavior: ScrollBehavior) => {
        readerMoves();
        element.scrollBy({ top: delta, behavior });
      };
      switch (event.key) {
        case "PageUp":
          by(-page, "smooth");
          break;
        case "PageDown":
          by(page, "smooth");
          break;
        case "ArrowUp":
          by(-40, "auto");
          break;
        case "ArrowDown":
          by(40, "auto");
          break;
        case "Home":
          readerMoves();
          element.scrollTo({ top: 0, behavior: "smooth" });
          break;
        case "End":
          glideToEnd();
          break;
        default:
          return;
      }
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [hidden, bottomInset, glideToEnd, readerMoves]);
  const forwardWheel = useCallback((event: WheelEvent) => {
    readerMoves();
    if (scroller.current) forwardWheelToTimeline(event, scroller.current);
  }, [readerMoves]);

  const jumpToMark = useCallback((id: string, search = false) => {
    readerMoves();
    trackingDay.current = false;
    anchorBeforeDraw.current = null;
    atEnd.current = false;
    revealMatch.current = search ? id : null;
    setDestination({ id, search });
  }, [readerMoves]);
  const matchId = find.activeFindMatch?.entryId;
  const matchDay = navigation.active?.dayKey;
  useLayoutEffect(() => {
    if (matchId && matchDay) {
      setDayKey(matchDay);
      jumpToMark(matchId, true);
    } else {
      revealMatch.current = null;
      setDestination((old) => old?.search ? null : old);
    }
  }, [matchId, matchDay, find.findNavigationId, setDayKey, jumpToMark]);
  useLayoutEffect(() => {
    if (pendingDay.current && pendingDay.current === page.dayKey && page.ticks[0])
      jumpToMark(page.ticks[0].entryId);
  }, [page, jumpToMark]);
  const requested = useRef<typeof destination>(null);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !destination || hidden) return;
    const { id, search } = destination;
    const index = items.findIndex((item) => item.kind === "bubble" && item.id === id);
    if (index < 0) {
      if (history?.loading) return;
      if (history && requested.current !== destination) {
        requested.current = destination;
        history.onLoadEarlier(id);
      } else if (history?.error || !history) setDestination(null);
      return;
    }
    if (index < drawStart) {
      setDrawnDays(segnoDaysThrough(items, index));
      return;
    }
    const row = element.querySelector<HTMLElement>(`[data-timeline-row-id="${CSS.escape(id)}"]`);
    if (row) {
      const top = row.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
      const inset = search ? Math.max(96, (element.clientHeight - bottomInset) / 3) : JUMP_TOP_PX;
      atEnd.current = false;
      element.scrollTo({ top: Math.max(0, top - inset), behavior: "instant" });
      settlePill();
    }
    setDestination(null);
  }, [destination, items, drawStart, history, hidden, bottomInset, settlePill]);
  useThreadFindHighlights({
    container: viewport,
    query: find.findQuery,
    activeRowId: matchId ?? null,
    activeOccurrence: find.activeFindMatch?.occurrence ?? 0,
    navigationId: find.findNavigationId,
    onActiveRange: (range) => {
      // A single reply can be many paragraphs/bubbles. Reveal the exact visible text once,
      // without pulling the reader back on every streaming mutation.
      if (!range || !viewport || !matchId || revealMatch.current !== matchId) return;
      const box = range.getBoundingClientRect();
      if (!box.height) return;
      revealMatch.current = null;
      const top = box.top - viewport.getBoundingClientRect().top;
      if (top < 90 || top + box.height > viewport.clientHeight - bottomInset - 24)
        viewport.scrollBy({ top: top - Math.max(96, (viewport.clientHeight - bottomInset) / 3), behavior: "instant" });
    },
  });

  // Drawing earlier days keeps the bubble in view where it was.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const anchor = anchorBeforeDraw.current;
    if (anchor !== null) {
      anchorBeforeDraw.current = null;
      if (anchor.row.isConnected) {
        element.scrollTop += anchor.row.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.top;
        atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_PX;
      }
      // Earlier history may land on days not drawn yet; still at the top, the room draws on.
      if (element.scrollTop < EARLIER_PX && element.scrollHeight > element.clientHeight)
        requestAnimationFrame(() => drawEarlierRef.current());
      return;
    }
    if (!opened.current || atEnd.current) {
      if (hidden || element.clientHeight === 0) {
        needsSnapOnVisible.current = true;
      } else if (opened.current && fresh.current.length > 0 && performance.now() >= layoutSettlingUntil.current) {
        const gap = element.scrollHeight - element.scrollTop - element.clientHeight;
        if (element.clientHeight > 0 && gap > element.clientHeight) snapToEnd();
        else glideToEnd();
      } else {
        snapToEnd();
      }
    }
    // A room whose history has not arrived is not open yet: its first bubbles open it at the end.
    if (items.length > 0) opened.current = true;
  }, [items, summaries, writing, bottomInset, glideToEnd, snapToEnd, drawStart, hidden]);

  const gapButton = (id: string | null) => gapSeams.get(id)?.map((seam) => (
    <button key={seam} type="button" data-rubato-segno-earlier="" disabled={historyLoading}
      onClick={() => {
        holdReadingPosition();
        awaitingHistory.current = true;
        void history?.onLoadGap?.(seam);
      }}>
      {historyLoading ? "Loading…" : "Load earlier messages"}
    </button>
  ));
  return (
    <div data-rubato-segno-room="" className="relative flex min-h-0 flex-1 flex-col">
    {navigation.bar}
    <div
      ref={attachScroller}
      onScroll={onScroll}
      onLoadCapture={onMediaLoadCapture}
      onWheel={readerMoves}
      onTouchStart={readerMoves}
      onPointerDown={readerMoves}
      onKeyDown={readerMoves}
      data-rubato-segno-scroller=""
      data-thread-find-highlights={find.findExpanded || undefined}
      className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
    >
      <div
        ref={lane}
        className="chat-content-lane flex flex-col pt-14"
        style={{ paddingBottom: bottomInset + 20, ...(onboarding ? { paddingTop: "6.75rem" } : {}) }}
      >
        {waking && !writing ? (
          <div role="status" className="py-8 text-center text-sm text-muted-foreground">Starting…</div>
        ) : null}
        {drawStart > 0 || history?.hasMoreHistory ? (
          <button type="button" data-rubato-segno-earlier="" disabled={history?.loading === true} onClick={drawEarlier}>
            {history?.loading ? "Loading…" : "Load earlier messages"}
          </button>
        ) : null}
        {days.map((day) => (
          <section key={day.key} data-rubato-segno-day="" data-room-day={companionDayKey(day.at)}>
            <div data-rubato-segno-day-name="">
              <span className="surface-glass">{railDayTitle(day.at, now, locale)}</span>
            </div>
            {items.slice(day.from, day.to).map((item, offset) => {
              const index = day.from + offset;
              if (item.kind === "separator") {
                // Work with no reply belongs above the person's next time line.
                const next = items[index + 1];
                const quiet = next?.kind === "bubble" && next.side === "me" ? spans.before.get(next.id) : undefined;
                return (
                  <Fragment key={item.id}>
                    {spanLine(quiet, `span:${next?.id}`)}
                    <div data-rubato-segno-time="">{clockAt(item.at, locale)}</div>
                  </Fragment>
                );
              }
              if (item.kind === "presentation") return (
                <Fragment key={item.id}>
                  <RubatoPresentCard card={item.card} onOpen={() => delivery.open(item.card.key)} />
                </Fragment>
              );
              const separated = items[index - 1]?.kind === "separator";
              const place = spans.before.get(item.id);
              return (
                <Fragment key={item.id}>
                  {gapButton(item.id)}
                  {(placement.before.get(item.id) ?? []).map(callCard)}
                  {item.side === "segno" || !separated ? spanLine(place, `span:${item.id}`) : null}
                  {(proposalPlace.before.get(item.id) ?? []).map(proposalCard)}
                  <Bubbles
                    writing={writing}
                    item={item}
                    enter={animated.current.has(item.id)}
                    locale={locale}
                    cwd={props.cwd}
                    environmentId={props.environmentId}
                    threadRef={threadRef}
                    rewind={item.side === "me" && threadId ? onRewind : undefined}
                    message={item.side === "me" ? messageById.get(item.id) : undefined}
                    threadKey={threadKey}
                    busy={props.working}
                  />
                  {place?.placement === "attached" ? spanOutcome(place, `span:${item.id}`) : null}
                </Fragment>
              );
            })}
          </section>
        ))}
        {gapButton(null)}
        {proposalPlace.tail.map(proposalCard)}
        {writing ? (
          <Writing key={turnStart} live={live} startedAt={turnStart} locale={locale}>
            {spanLine(spans.tail, "span:tail")}
          </Writing>
        ) : spanLine(spans.tail, "span:tail")}
        {placement.tail.map(callCard)}
      </div>
    </div>
    {onboarding ? <RubatoOnboardingChips onboarding={onboarding} /> : null}
    <ProgressSlot environmentId={environmentId} bottom={props.bottomInset} locale={locale} onHeight={setProgressHeight} />
    {delivery.modal}
    <RubatoRoomRail
      page={page}
      matches={navigation.matches}
      activeId={matchId ?? null}
      searching={find.findExpanded}
      language={locale ?? "en"}
      now={now}
      onWheel={forwardWheel}
      onJump={jumpToMark}
      onMatch={navigation.choose}
      onFlip={(key) => {
        setDayKey(key);
        const first = page.days.find((day) => day.dayKey === key)?.firstEntryId;
        if (first) return jumpToMark(first);
        readerMoves();
        trackingDay.current = false;
        pendingDay.current = key;
      }}
    />
    {awayFromEnd ? (
      <div
        className="chat-scroll-to-bottom pointer-events-none absolute inset-x-0 z-30 flex justify-center py-1.5"
        style={{ bottom: (props.scrollToEndClearance ?? props.bottomInset) + progressHeight + 4 }}
      >
        <Button
          aria-label="Scroll to end"
          onPointerDown={(event) => event.preventDefault()}
          onClick={glideToEnd}
          className="pointer-events-auto"
          size="xs"
          variant="glass"
        >
          <ChevronDownIcon className="size-3.5" />
          {unread === 0 ? "Scroll to end" : unread === 1 ? "1 new message" : `${unread} new messages`}
        </Button>
      </div>
    ) : null}
    </div>
  );
}

function clockAt(at: number, locale: string | undefined): string {
  return roomFormat(locale).format(at);
}

/**
 * What came of one span that the person should see without opening its line: the conversations the
 * companion launched, as work cards, and each record it committed, as one grey line.
 */
function SegnoSpanOutcome({
  summary,
  environmentId,
  locale,
}: {
  summary: SegnoSpanSummary | null | undefined;
  environmentId: EnvironmentId | undefined;
  locale: string | undefined;
}) {
  const launches = (summary?.launches ?? []).filter((launch) => launch.error === null && launch.sessionId !== null);
  const commits = summary?.commits ?? [];
  if (launches.length === 0 && commits.length === 0) return null;
  return (
    <>
      {launches.map((launch) => (
        <div key={`launch:${launch.id}`} data-rubato-segno-work="">
          <RubatoWorkCard launch={rubatoLaunchOfSegno(launch)} environmentId={environmentId ?? null} />
        </div>
      ))}
      {commits.map((commit) => (
        <p key={`commit:${commit.id}`} data-rubato-segno-memory-change="" title={commit.files.join("\n")}>
          <span>Memory changed</span>
          {commit.message ? (
            <>
              {" · "}
              <span translate="no">“{commit.message}”</span>
            </>
          ) : null}
          {" · "}
          <span>{clockAt(commit.at, locale)}</span>
        </p>
      ))}
    </>
  );
}
