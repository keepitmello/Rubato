import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckIcon,
  MessageCircleQuestionIcon,
  PencilIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { uiText } from "../../rubatoI18n";
import {
  rubatoMemory,
  type UserMemoryAsk,
  type UserMemoryChange,
  type UserMemoryItem,
  type UserMemoryView,
  type MemoryOverlap,
} from "../../state/rubatoMemory";
import type { SegnoAboutLine } from "../../state/rubatoSegnoMemory";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  changeWord,
  evidenceSource,
  FAILURE_TEXTS,
  failureText,
  forgottenRows,
  itemBasis,
  justChanged,
  needsForgetRecorded,
  presetRequest,
  refreshDelay,
  problemTexts,
  threadAsks,
  topicTitle,
  workingAsk,
} from "./RubatoUserMemory.logic";
import { SettingsRow } from "./settingsLayout";
import { RubatoStatusTag } from "./RubatoSettingsPatterns";
import type { PlacedLines } from "./RubatoMemoryPage.logic";
import { MemoryHeader, ago, InlineText, ListRow, MemoryList, MemorySection, Muted, Quiet, RowTitle } from "./RubatoMemoryParts";
import { FoldedSettingsSection } from "./FoldedSettingsSection";


// Shared lines and companion pages are browse lists. Only the personality editor is a settings group.
type EnvironmentId = Parameters<typeof rubatoMemory.userView>[0];
type Focus = { readonly path: string; readonly text: string };

/**
 * A companion's own lines about the person, shown beside the shared memory on the Me view.
 * Keep those excerpts in sync after editing their source pages.
 */
export interface CompanionLinesForMe {
  readonly id: string;
  readonly title: string;
  readonly placed: PlacedLines;
  /** Whether the overlap check is still being written ("working") or could not run. */
  readonly overlapStatus: "ready" | "working" | "failed" | "idle" | null;
  /** False while the companion's conversation is not in the app: asking it is not possible. */
  readonly canAsk: boolean;
  /** Sends the person's request about one line to the companion; true once it is in its conversation. */
  readonly onAsk: (line: SegnoAboutLine, request: string) => Promise<boolean>;
  /** Overlaps the person chose to keep as they are, on this device. */
  readonly kept: ReadonlySet<string>;
  readonly onKeep: (overlap: MemoryOverlap) => void;
  readonly reload: () => Promise<void>;
}

type PanelProps = {
  environmentId: EnvironmentId;
  /** A remembered line to bring into view (a search result opened from the overview). */
  highlight: string | null;
  companion?: CompanionLinesForMe | null;
  /** The companion's lines are being compared with the shared memory. */
  onLoaded?: (view: UserMemoryView) => void;
  footer?: ReactNode;
};

export function UserMemoryPanel(props: PanelProps) {
  return <MemoryForEnvironment key={props.environmentId} {...props} />;
}

function MemoryForEnvironment({ environmentId, highlight, companion, onLoaded, footer }: PanelProps) {
  const [savingRule, setSavingRule] = useState<string | null>(null);
  const [ruleError, setRuleError] = useState<string | null>(null);
  const requestId = useRef(0);
  const [view, setView] = useState<UserMemoryView | null>(null);
  const [onlyOverlaps, setOnlyOverlaps] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [focus, setFocus] = useState<Focus | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // Requests sent from this page: their outcome shows in place, on the line they were about.
  const [sentHere, setSentHere] = useState<ReadonlySet<string>>(new Set());
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // A refresh that fails keeps the last view on screen, says so, and keeps trying; `attempts` re-arms the
  // follow-up timer after every try, failed or not.
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  // Requests the server accepted that the last view does not show yet: shown as working until it does.
  const [accepted, setAccepted] = useState<readonly UserMemoryAsk[]>([]);

  const load = useCallback(async () => {
    if (environmentId === null) return;
    const request = ++requestId.current;
    try {
      const next = await rubatoMemory.userView(environmentId);
      if (request !== requestId.current) return;
      setView(next);
      onLoaded?.(next);
      setLoadError(null);
      setRefreshError(null);
      setAccepted((current) => current.filter((ask) => !next.asks.some((shown) => shown.id === ask.id)));
    } catch (cause) {
      if (request !== requestId.current) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      setLoadError(message);
      setRefreshError(message);
    } finally {
      setAttempts((value) => value + 1);
    }
  }, [environmentId, onLoaded]);

  useEffect(() => {
    void load();
  }, [load]);

  const asks: readonly UserMemoryAsk[] = view ? [...accepted, ...view.asks] : accepted;
  // While a request is handled (or a dream updates the memory), look again until it ends; after a failed
  // refresh, try again shortly whatever was going on.
  const delay = refreshDelay(view, refreshError !== null, accepted.length);
  useEffect(() => {
    if (delay === null) return;
    const timer = window.setTimeout(() => void load(), delay);
    return () => window.clearTimeout(timer);
  }, [delay, attempts, load]);

  const saveRule = async (item: UserMemoryItem, enabled: boolean) => {
    if (!item.rule || savingRule || (enabled && !item.rule.description)) return;
    setSavingRule(item.path);
    setRuleError(null);
    try {
      await rubatoMemory.userRule(environmentId, item.path, item.rule.blob, enabled);
    } catch {
      setRuleError(item.path);
    } finally {
      await load();
      setSavingRule(null);
    }
  };

  const working = workingAsk(asks);
  const busy = sending || working !== null;

  const send = async (request: string, about: Focus | null, { fromComposer }: { fromComposer: boolean }): Promise<boolean> => {
    const trimmed = request.trim();
    if (trimmed === "" || busy) return false;
    setSending(true);
    setSendError(null);
    try {
      const started = await rubatoMemory.userAsk(environmentId, trimmed, about);
      setSentHere((current) => new Set([...current, started.id]));
      setAccepted((current) => [
        { id: started.id, text: trimmed, focus: about, createdAt: started.createdAt, state: "working", result: null },
        ...current,
      ]);
      if (fromComposer) {
        setText("");
        setFocus(null);
      }
      await load();
      return true;
    } catch (cause) {
      // The words stay where they were typed; nothing was sent.
      console.error("Could not send the request", cause);
      if (fromComposer) setSendError("Could not send your request. Try again.");
      else toastManager.add({ type: "error", title: "Could not send the request", description: "Check your connection and try again." });
      return false;
    } finally {
      setSending(false);
    }
  };

  const editAgain = (ask: UserMemoryAsk) => {
    setText(ask.text);
    setFocus(ask.focus ? { path: ask.focus.path, text: ask.focus.text ?? ask.focus.path } : null);
    window.requestAnimationFrame(() => composerRef.current?.focus());
  };

  useEffect(() => {
    if (!highlight || !view) return;
    const row = document.querySelector(`[data-memory-path="${CSS.escape(highlight)}"]`);
    row?.scrollIntoView({ block: "center" });
  }, [highlight, view]);

  const shareLine = async (line: SegnoAboutLine) => {
    if (!companion) return false;
    try {
      const { companions } = await rubatoMemory.mePages(environmentId);
      const page = companions.find((group) => group.id === companion.id)?.pages.find((item) => item.path === line.file);
      if (!page || !page.text.includes(line.text)) throw new Error();
      await rubatoMemory.meShare(environmentId, {
        companionId: companion.id, path: page.path, revision: page.revision, selection: line.text, confirmed: true,
      });
      await Promise.all([load(), companion.reload()]);
      return true;
    } catch {
      toastManager.add({ type: "error", title: "Could not share this line. Select the words on the private page instead." });
      return false;
    }
  };

  if (view === null) {
    return (
      <section id="memory-you" className="space-y-3">
        <h2 className="px-4 text-[15px] font-semibold">Shared with all agents</h2>
        {loadError ? (
          <div className="space-y-2 px-4">
            <p className="text-[13px] text-foreground">Could not load what Rubato remembers</p>
            <p translate="no" className="text-xs text-muted-foreground">
              {loadError}
            </p>
            <Button size="xs" variant="outline" onClick={() => void load()}>
              <RefreshCwIcon className="size-3" />
              Try again
            </Button>
          </div>
        ) : (
          <Quiet>
            <Spinner className="size-3.5" /> Loading what Rubato remembers
          </Quiet>
        )}
        {loadError ? footer : null}
      </section>
    );
  }

  const shared = view.topics.flatMap((topic) => topic.items);
  const changed = justChanged(asks, sentHere);
  const paths = new Set(view.topics.flatMap((topic) => topic.items.map((item) => item.path)));
  // A request sent here about one line answers on that line; a forgotten line stays as a crossed-out
  // row until the page is left, so the result is seen where it happened.
  const inlineAsk = (path: string) => asks.find((ask) => sentHere.has(ask.id) && ask.focus?.path === path) ?? null;
  const forgottenHere = forgottenRows(asks, sentHere, paths);
  const recordForget = async (ask: UserMemoryAsk) => {
    try {
      await rubatoMemory.userReforget(environmentId, ask.id);
      toastManager.add({ type: "success", title: "Marked as forgotten" });
    } catch (cause) {
      console.error("Could not mark as forgotten", cause);
      toastManager.add({ type: "error", title: "Could not mark as forgotten", description: "Check your connection and try again." });
    }
    await load();
  };
  const shownInline = new Set(asks.filter((ask) => sentHere.has(ask.id) && ask.focus !== null).map((ask) => ask.id));
  const topicIds = [...new Set([...view.topics.map((topic) => topic.id), ...forgottenHere.map((ask) => topicOf(ask.focus!.path))])];
  const overlaps = new Map([...(companion?.placed.besideShared ?? [])].flatMap(([path, lines]) => {
    const pending = lines.filter(({ overlap }) => !companion?.kept.has(overlapKey(overlap)));
    return pending.length && paths.has(path) ? [[path, pending] as const] : [];
  }));
  const filtered = onlyOverlaps && overlaps.size > 0;
  return (
    <>
      <MemoryHeader title="About me" subtitle={<div className="flex flex-wrap items-center gap-x-2">
        <span>{`${shared.length} memories shared with all agents`}</span>
        <DreamState view={view} />
      </div>} />
      <section id="memory-you" className="space-y-4">
        {refreshError !== null ? (
          <div role="status" className="mx-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--rb-radius-control)] bg-warning/8 px-3 py-2 text-xs">
            <span className="min-w-0 flex-1">
              <span className="block text-warning-foreground">Could not refresh what Rubato remembers</span>
              <span className="block text-muted-foreground">
                <span>Showing what was last read. Trying again every few seconds.</span>{" "}
                <span translate="no">{refreshError.split("\n")[0]}</span>
              </span>
            </span>
            <Button size="xs" variant="outline" onClick={() => void load()}>
              <RefreshCwIcon className="size-3" />
              Try again
            </Button>
          </div>
        ) : null}
        {view.legacyProfile === "waiting" ? (
          <div className="mx-4 rounded-[var(--rb-radius-control)] bg-[var(--rb-fill-quiet)] px-3 py-2 text-xs">
            <span className="block text-foreground">Your previous profile will move in here</span>
            <span className="block text-muted-foreground">
              Your old profile will be organized automatically. It is no longer added to every conversation.
            </span>
          </div>
        ) : null}
        <div className="space-y-2 px-4">
          <Composer
            textareaRef={composerRef}
            text={text}
            focus={focus}
            busy={busy}
            sending={sending}
            working={working !== null}
            error={sendError}
            onText={(value) => {
              setText(value);
              if (sendError) setSendError(null);
            }}
            onClearFocus={() => setFocus(null)}
            onSend={() => void send(text, focus, { fromComposer: true })}
          />
          <AskThread
            {...threadAsks(asks, sentHere, shownInline, Date.now())}
            busy={busy}
            onRetry={(ask) =>
              void send(ask.text, ask.focus ? { path: ask.focus.path, text: ask.focus.text ?? "" } : null, { fromComposer: false })
            }
            onEdit={editAgain}
            onRecord={(ask) => void recordForget(ask)}
          />
        </div>
      </section>

      {companion && overlaps.size > 0 ? (
        <div className="mx-4 flex items-center justify-between gap-2 rounded-[var(--rb-radius-control)] bg-warning/10 px-3 py-2 text-xs" data-overlap-notice="">
          <span>{`${overlaps.size} memories overlap with ${companion.title}’s private notes.`}</span>
          <Button size="xs" variant="outline" aria-pressed={filtered} onClick={() => setOnlyOverlaps(!filtered)}>{filtered ? "Show all memories" : "Show overlaps only"}</Button>
        </div>
      ) : null}
      <div className="space-y-5">
        {topicIds.length === 0 ? <Quiet>No shared memories yet</Quiet> : null}
        {topicIds.map((id) => {
          const topic = view.topics.find((entry) => entry.id === id) ?? { id, title: null, items: [] };
          const items = filtered ? topic.items.filter((item) => overlaps.has(item.path)) : topic.items;
          if (filtered && !items.length) return null;
          return (
            <MemorySection key={id} id={`memory-you-${id || "other"}`} title={topicTitle(topic)} aside={items.length}>
              <MemoryList>
                {items.map((item) => (
                  <Fragment key={item.path}>
                    <RememberedItem
                      item={item}
                      savingRule={savingRule}
                      ruleError={ruleError === item.path}
                      onRule={(enabled) => void saveRule(item, enabled)}
                      changed={changed.get(item.path) ?? null}
                      ask={inlineAsk(item.path)}
                      highlighted={highlight === item.path}
                      busy={busy}
                      onSend={(request) => send(request, { path: item.path, text: item.text }, { fromComposer: false })}
                      onEdit={editAgain}
                    />
                    {(filtered ? overlaps.get(item.path) ?? [] : []).map(({ line, overlap }) => (
                      <CompanionLine
                        key={line.id}
                        companion={companion!}
                        line={line}
                        overlap={companion!.kept.has(overlapKey(overlap)) ? null : overlap}
                        busy={busy}
                        onShare={() => shareLine(line)}
                      />
                    ))}
                  </Fragment>
                ))}
                {forgottenHere
                  .filter((ask) => topicOf(ask.focus!.path) === id)
                  .map((ask) => (
                    <ForgottenRow key={ask.id} ask={ask} onRecord={() => void recordForget(ask)} />
                  ))}
              </MemoryList>
            </MemorySection>
          );
        })}
      </div>
      {footer}
    </>
  );
}

export const overlapKey = (overlap: MemoryOverlap) => `${overlap.line}:${overlap.shared}`;

const RELATION_TEXT: Record<MemoryOverlap["relation"], string> = {
  same: "Says the same as the line above.",
  overlap: "Overlaps the line above.",
  conflict: "Seems to contradict the line above.",
};

/**
 * One of the companion's lines about the person: who reads it, where the companion noted it from,
 * how it relates to the shared line above it, and what the person can do.
 */
function CompanionLine({
  companion,
  line,
  overlap,
  busy,
  onShare,
  alone = false,
}: {
  companion: CompanionLinesForMe;
  line: SegnoAboutLine;
  overlap: MemoryOverlap | null;
  busy: boolean;
  onShare: () => Promise<boolean>;
  /** In its own list rather than under the shared line it touches. */
  alone?: boolean;
}) {
  const [mode, setMode] = useState<"idle" | "ask" | "share">("idle");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [shared, setShared] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (mode === "ask") editorRef.current?.focus();
  }, [mode]);
  const ask = async () => {
    if (draft.trim() === "" || sending) return;
    setSending(true);
    try {
      if (await companion.onAsk(line, draft)) {
        setDraft("");
        setMode("idle");
      }
    } finally {
      setSending(false);
    }
  };
  const share = async () => {
    setSending(true);
    try {
      if (await onShare()) {
        setShared(true);
        setMode("idle");
      }
    } finally {
      setSending(false);
    }
  };
  const sent = line.sent && Date.parse(line.sent) > Date.parse(line.updatedAt ?? "1970-01-01") ? line.sent : null;
  return (
    <ListRow
      data-companion-line={line.id}
      className={cn(!alone && "ps-9", overlap && "rounded-[var(--rb-radius-menu)] bg-muted/40")}
    >
      <div className="wrap-anywhere">
        <RubatoStatusTag>{`${companion.title} only`}</RubatoStatusTag>{" "}
        <InlineText text={line.text} />
      </div>
      <span className="flex flex-wrap gap-0.5" data-row-hover-action={overlap || mode !== "idle" ? undefined : ""}>
        <Button size="xs" variant={overlap ? "default" : "ghost"} disabled={busy || sending || shared} onClick={() => setMode(mode === "share" ? "idle" : "share")}>
          <ArrowRightIcon className="size-3" />
          Share with all agents
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={!companion.canAsk || sending}
          title={companion.canAsk ? undefined : `${companion.title} is not in the app right now.`}
          aria-expanded={mode === "ask"}
          onClick={() => setMode(mode === "ask" ? "idle" : "ask")}
        >
          <PencilIcon className="size-3" />
          {`Ask ${companion.title} to change`}
        </Button>
        {overlap ? (
          <Button size="xs" variant="ghost" data-overlap-keep="" onClick={() => companion.onKeep(overlap)}>
            Keep both
          </Button>
        ) : null}
      </span>
      <Muted className="wrap-anywhere">
        <span className="block space-y-1.5">
          <span className="block">
            {`${companion.title} noticed`}
            {line.refs ? <span translate="no">{` · ${line.refs}`}</span> : null}
          </span>
          {overlap ? (
            <span
              role="note"
              className={cn(
                "block rounded-md px-2.5 py-1.5 text-xs",
                overlap.relation === "conflict" ? "bg-warning/10 text-warning-foreground" : "bg-muted text-foreground/80",
              )}
            >
              <span className="font-medium">{RELATION_TEXT[overlap.relation]}</span>{" "}
              {overlap.note ? <span translate="no">{overlap.note}</span> : null}
            </span>
          ) : null}
          {sent ? (
            <span className="block text-xs text-muted-foreground">
              <span>{`Sent to ${companion.title}`}</span>
              {" · "}
              <span>{ago(sent)}</span>
            </span>
          ) : null}
          {shared ? <span className="block text-xs text-success-foreground">Shared with all agents</span> : null}
        </span>
      </Muted>
      {mode === "share" ? (
        <div role="group" aria-label="Confirm sharing" className="mt-2 flex flex-wrap items-center gap-2 rounded-md border-[0.5px] border-border bg-muted/30 px-2.5 py-2 text-xs">
          <span className="min-w-0 flex-1">
            All agents will see these words. A link will replace them on this private page.
          </span>
          <Button size="xs" disabled={busy || sending} onClick={() => void share()}>
            {sending ? <Spinner className="size-3" /> : <SendIcon className="size-3" />}
            Share
          </Button>
          <Button size="xs" variant="ghost" disabled={sending} onClick={() => setMode("idle")}>
            Cancel
          </Button>
        </div>
      ) : null}
      {mode === "ask" ? (
        <form
          className="mt-2 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          <Textarea
            ref={editorRef}
            aria-label={uiText(`What should ${companion.title} change?`)}
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void ask();
              }
              if (event.key === "Escape") setMode("idle");
            }}
            placeholder={uiText(`Tell ${companion.title} what is true instead, or to forget it. It goes to ${companion.title}'s conversation.`)}
          />
          <div className="flex items-center justify-end gap-2">
            <Button type="button" size="xs" variant="ghost" disabled={sending} onClick={() => setMode("idle")}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={sending || draft.trim() === ""}>
              {sending ? <Spinner className="size-3" /> : <SendIcon className="size-3" />}
              {`Send to ${companion.title}`}
            </Button>
          </div>
        </form>
      ) : null}
    </ListRow>
  );
}

function topicOf(path: string): string {
  return path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
}

/** A line forgotten from this page, kept in place as crossed out so the result is visible where it was. */
function ForgottenRow({ ask, onRecord }: { ask: UserMemoryAsk; onRecord: () => void }) {
  const before = ask.result?.changes.find((change) => change.path === ask.focus?.path)?.before ?? ask.focus?.text ?? "";
  const problems = problemTexts(ask);
  return (
    <ListRow
      className="rounded-[var(--rb-radius-menu)] bg-muted/30"
      actions={
        needsForgetRecorded(ask) ? (
          <Button size="xs" variant="outline" onClick={onRecord}>
            Mark as forgotten
          </Button>
        ) : undefined
      }
    >
      <RowTitle clamp={2} className="whitespace-normal">
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span translate="no" className="text-muted-foreground line-through">
            {before}
          </span>
          <RubatoStatusTag>Forgotten</RubatoStatusTag>
        </span>
      </RowTitle>
      <Muted>
        <span className="block space-y-1">
          {problems.length === 0 ? (
            <span className="flex items-center gap-1">
              <CheckIcon className="size-3" />
              Removed from memory and search.
            </span>
          ) : (
            problems.map((text) => (
              <span key={text} className="flex items-start gap-1 text-warning-foreground">
                <AlertCircleIcon className="mt-0.5 size-3 shrink-0" />
                {text}
              </span>
            ))
          )}
          {ask.result?.reply ? (
            <span translate="no" className="block">
              {ask.result.reply}
            </span>
          ) : null}
        </span>
      </Muted>
    </ListRow>
  );
}

function DreamState({ view }: { view: UserMemoryView }) {
  if (view.dream.running)
    return (
      <RubatoStatusTag tone="info">
        <Spinner className="size-3" />
        Updating from recent conversations
      </RubatoStatusTag>
    );
  if (!view.updatedAt && view.dream.waiting === 0) return null;
  return (
    <span className="flex flex-wrap gap-x-2" data-memory-status="">
      {view.updatedAt ? <span data-memory-updated="">{`Updated ${ago(view.updatedAt)}`}</span> : null}
      {view.dream.waiting > 0 ? <span>New notes will be added automatically</span> : null}
    </span>
  );
}

function Composer({
  textareaRef,
  text,
  focus,
  busy,
  sending,
  working,
  error,
  onText,
  onClearFocus,
  onSend,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  text: string;
  focus: Focus | null;
  busy: boolean;
  sending: boolean;
  working: boolean;
  error: string | null;
  onText: (value: string) => void;
  onClearFocus: () => void;
  onSend: () => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSend();
    }
    if (event.key === "Escape" && focus) onClearFocus();
  };
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      {focus ? (
        <div className="flex items-start gap-2 rounded-md border-[0.5px] border-info/30 bg-info/8 px-2.5 py-1.5 text-xs">
          <span className="shrink-0 font-medium text-info-foreground">Asking about</span>
          <span translate="no" className="min-w-0 flex-1 text-foreground">
            {focus.text}
          </span>
          <button
            type="button"
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="Stop asking about this line"
            onClick={onClearFocus}
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}
      <div className="flex items-end gap-1 rounded-[var(--rb-radius-control)] border-[0.5px] border-[var(--rb-hairline-strong)] bg-card p-2 focus-within:border-ring">
        <Textarea
          ref={textareaRef}
          unstyled
          className="min-w-0 flex-1 [&_textarea]:resize-none text-[13px]"
          data-memory-composer=""
          aria-label={uiText("Add or update a memory…")}
          value={text}
          rows={1}
          readOnly={sending}
          onChange={(event) => onText(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          placeholder={uiText(focus ? "What should it say instead? Or ask why it remembers this." : "Add or update a memory…")}
        />
        <Button type="submit" size="xs" className="mb-0.5" data-memory-send="" aria-label={uiText("Send")} title={uiText("⌘/Ctrl Enter to send")} disabled={busy || text.trim() === ""}>
          {sending ? <Spinner className="size-3.5" /> : "Send"}
        </Button>
      </div>
      {working ? <p role="status" className="text-xs text-muted-foreground">Wait for your current request to finish.</p> : null}
      {error ? (
        <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive-foreground">
          <AlertCircleIcon className="size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
    </form>
  );
}

function AskThread({
  current,
  earlier,
  busy,
  onRetry,
  onEdit,
  onRecord,
}: {
  current: readonly UserMemoryAsk[];
  earlier: readonly UserMemoryAsk[];
  busy: boolean;
  onRetry: (ask: UserMemoryAsk) => void;
  onEdit: (ask: UserMemoryAsk) => void;
  onRecord: (ask: UserMemoryAsk) => void;
}) {
  const [showEarlier, setShowEarlier] = useState(false);
  if (current.length === 0 && earlier.length === 0) return null;
  const shown = showEarlier ? [...current, ...earlier] : current;
  return (
    <div className="space-y-2 pb-3">
      {shown.length > 0 ? (
        <ol className="space-y-2" aria-label="Your requests">
          {shown.map((ask) => (
            <AskCard key={ask.id} ask={ask} busy={busy} onRetry={() => onRetry(ask)} onEdit={() => onEdit(ask)} onRecord={() => onRecord(ask)} />
          ))}
        </ol>
      ) : null}
      {earlier.length > 0 ? (
        <button type="button" className="text-xs text-muted-foreground hover:text-foreground" aria-expanded={showEarlier} onClick={() => setShowEarlier(!showEarlier)}>
          {showEarlier ? "Hide earlier requests" : `Earlier requests (${earlier.length})`}
        </button>
      ) : null}
    </div>
  );
}

function AskCard({ ask, busy, compact = false, onRetry, onEdit, onRecord }: { ask: UserMemoryAsk; busy: boolean; compact?: boolean; onRetry: () => void; onEdit: () => void; onRecord?: () => void }) {
  const result = ask.result;
  return (
    <li className="wrap-anywhere py-2.5 text-[13px]" data-ask-state={ask.state}>
      <div className="flex flex-col items-end gap-1">
        <p translate="no" className="max-w-[90%] whitespace-pre-wrap rounded-[var(--rb-radius-card)] bg-accent px-2.5 py-1.5">
          {ask.text}
        </p>
        {ask.focus?.text && !compact ? (
          <p className="max-w-[90%] text-right text-xs text-muted-foreground">
            <span>About this line:</span> <span translate="no">“{ask.focus.text}”</span>
          </p>
        ) : null}
      </div>
      <div className="mt-2" aria-live="polite">
        {ask.state === "working" ? (
          <p role="status" className="flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-3.5" />
            Rubato is looking at your memory. This usually takes under a minute.
          </p>
        ) : ask.state === "done" && result ? (
          <div className="space-y-2">
            {result.reply ? (
              <p translate="no" className="whitespace-pre-wrap">
                {result.reply}
              </p>
            ) : null}
            {problemTexts(ask).map((text) => (
              <p key={text} className="flex items-start gap-1.5 text-xs text-warning-foreground">
                <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                {text}
              </p>
            ))}
            {needsForgetRecorded(ask) && onRecord ? (
              <Button size="xs" variant="outline" onClick={onRecord}>
                Mark as forgotten
              </Button>
            ) : null}
            {result.changes.length > 0 ? (
              <ChangeList changes={result.changes} />
            ) : (result.problems ?? []).length === 0 ? (
              <p className="text-xs text-muted-foreground">Nothing in your memory changed.</p>
            ) : null}
            {result.changes.length > 0 ? (
              <p className="flex items-center gap-1 text-xs text-success-foreground">
                <CheckIcon className="size-3" />
                <span>{`Saved ${ago(result.finishedAt)}. Agents' search uses it from now on.`}</span>
              </p>
            ) : null}
          </div>
        ) : (
          <div className="space-y-2">
            <p className="flex items-start gap-1.5 text-destructive-foreground">
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
              <span>
                <span>Nothing was changed.</span> <FailureReason ask={ask} />
              </span>
            </p>
            <div className="flex gap-1">
              <Button size="xs" variant="outline" disabled={busy} onClick={onRetry}>
                <RefreshCwIcon className="size-3" />
                Try again
              </Button>
              <Button size="xs" variant="ghost" onClick={onEdit}>
                <PencilIcon className="size-3" />
                Edit request
              </Button>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}

/** Known reasons are interface text; anything else came from the runner or a provider and stays as it is. */
function FailureReason({ ask }: { ask: UserMemoryAsk }) {
  const text = failureText(ask);
  return FAILURE_TEXTS.has(text) ? <span>{text}</span> : <span translate="no">{text}</span>;
}

function ChangeList({ changes }: { changes: readonly UserMemoryChange[] }) {
  return (
    <ul className="space-y-1.5 rounded-md border-[0.5px] border-border/60 bg-background/60 px-2.5 py-2" aria-label="What changed">
      {changes.map((change) => (
        <li key={`${change.change}:${change.path}`} className="text-xs">
          <RubatoStatusTag tone={change.change === "added" ? "success" : "neutral"} className="me-1.5">
            {changeWord(change)}
          </RubatoStatusTag>
          {change.before && change.change !== "added" ? (
            <span translate="no" className={cn(change.after ? "text-muted-foreground line-through" : "line-through")}>
              {change.before}
            </span>
          ) : null}
          {change.before && change.after && change.change !== "added" ? (
            <ArrowRightIcon className="mx-1 inline size-3 text-muted-foreground" aria-hidden />
          ) : null}
          {change.after ? <span translate="no">{change.after}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function RememberedItem({
  item,
  savingRule,
  ruleError,
  onRule,
  changed,
  ask,
  highlighted,
  busy,
  onSend,
  onEdit,
}: {
  item: UserMemoryItem;
  savingRule: string | null;
  ruleError: boolean;
  onRule: (enabled: boolean) => void;
  changed: UserMemoryChange | null;
  /** The newest request sent from this page about this line, shown under it. */
  ask: UserMemoryAsk | null;
  highlighted: boolean;
  busy: boolean;
  onSend: (request: string) => Promise<boolean>;
  onEdit: (ask: UserMemoryAsk) => void;
}) {
  const [expanded, setExpanded] = useState(highlighted);
  const [why, setWhy] = useState(false);
  const [mode, setMode] = useState<"idle" | "correct" | "forget">("idle");
  const [draft, setDraft] = useState("");
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const basis = itemBasis(item);
  const rule = item.rule;
  const applying = rule?.state === "on";

  useEffect(() => {
    if (mode === "correct") editorRef.current?.focus();
  }, [mode]);

  const submit = async (request: string) => {
    if (await onSend(request)) {
      setMode("idle");
      setDraft("");
    }
  };

  return (
    <ListRow
      data-memory-path={item.path}
      className={cn((highlighted || (changed && ask?.state !== "working")) && "rounded-[var(--rb-radius-menu)]", highlighted && "bg-info/8", changed && ask?.state !== "working" && "bg-success/6")}
    >
      <button type="button" className="flex w-full items-center gap-3 text-left" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <span className="min-w-0 flex-1">
          <InlineText className={cn("block", expanded ? "wrap-anywhere" : "truncate")} text={item.text} />
          {basis ? <span className="mt-0.5 block truncate text-xs text-muted-foreground tabular-nums">{basis}</span> : null}
        </span>
        {applying ? <RubatoStatusTag tone="success">Always applied</RubatoStatusTag> : null}
        {changed && ask?.state !== "working" ? <RubatoStatusTag tone="success">Just changed</RubatoStatusTag> : null}
      </button>
      {expanded ? <div className="mt-2 space-y-2 wrap-anywhere">
        {item.conclusion.filter((line) => line !== item.text && line !== rule?.description).map((line, index) => (
          <p key={index} translate="no" className="text-xs text-muted-foreground">{line}</p>
        ))}
        <div>
        {rule ? (
          <Button size="xs" variant={applying ? "default" : "outline"} aria-pressed={applying}
            aria-label={`${uiText("Always apply")}: ${item.text}`} data-rule-path={item.path}
            disabled={savingRule !== null || (!applying && !rule.description)} onClick={() => onRule(!applying)}>
            {savingRule === item.path ? <Spinner className="size-3" /> : applying ? <CheckIcon className="size-3" /> : null}
            Always apply
          </Button>
        ) : null}
      </div>
      {rule && !rule.description ? <Muted>No instruction to include yet.</Muted> : null}
      {rule?.description && rule.description !== item.text ? (
        <Muted><span translate="no">{rule.description}</span></Muted>
      ) : null}
      {rule?.state === "changed" ? (
        <div data-rule-state="changed" className="mt-1 flex flex-wrap items-center gap-2 text-xs text-warning-foreground">
          <span>Changed since you chose it. Paused for review.</span>
          <Button size="xs" variant="ghost" data-rule-leave-out="" disabled={savingRule !== null} onClick={() => onRule(false)}>Leave out</Button>
        </div>
      ) : null}
      {ruleError ? <p role="alert" className="text-xs text-destructive-foreground">Could not save. Check the current wording and try again.</p> : null}
      <span className="flex flex-wrap -mb-1 -ms-1 gap-0.5" >
        <Button size="xs" variant="ghost" aria-expanded={why} onClick={() => setWhy(!why)}>
          <MessageCircleQuestionIcon className="size-3" />
          Why?
        </Button>
        <Button size="xs" variant="ghost" aria-expanded={mode === "correct"} disabled={busy} onClick={() => setMode(mode === "correct" ? "idle" : "correct")}>
          <PencilIcon className="size-3" />
          Correct
        </Button>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => setMode("forget")}>
          <Trash2Icon className="size-3" />
          Forget
        </Button>
      </span>
      {why ? (
        <div className="mt-2 space-y-2">
          {item.evidence.length === 0 ? (
            <p className="text-xs text-muted-foreground">No words of yours were kept for this one.</p>
          ) : (
            <ul className="space-y-1.5" aria-label="Why Rubato remembers this">
              {item.evidence.map((entry) => (
                <li key={entry.raw} className="border-s-[0.5px] border-border ps-2.5 text-xs">
                  <span className="text-muted-foreground">
                    <span>{evidenceSource(entry)}</span>
                    {entry.date ? <span translate="no">{` · ${entry.date}`}</span> : null}
                  </span>
                  {entry.quote ? (
                    <q translate="no" className="mt-0.5 block text-[13px] text-foreground">
                      {entry.quote}
                    </q>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {item.scope.length > 0 ? (
            <p className="text-xs text-muted-foreground">{`Only applies: ${item.scope.join("; ")}`}</p>
          ) : null}
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void submit(uiText(presetRequest("why")))}>
            <MessageCircleQuestionIcon className="size-3" />
            Ask Rubato to explain
          </Button>
        </div>
      ) : null}
      {mode === "correct" ? (
        <form
          className="mt-2 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(draft);
          }}
        >
          <Textarea
            ref={editorRef}
            aria-label={uiText("What should it remember instead?")}
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (!event.nativeEvent.isComposing && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit(draft);
              }
              if (event.key === "Escape") setMode("idle");
            }}
            placeholder={uiText("What is true instead, or when it applies. e.g. Only for code reviews; for design talks I want detail.")}
          />
          <div className="flex items-center justify-end gap-2">
            <Button type="button" size="xs" variant="ghost" onClick={() => setMode("idle")}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={busy || draft.trim() === ""}>
              <SendIcon className="size-3" />
              Send correction
            </Button>
          </div>
        </form>
      ) : null}
      {mode === "forget" ? (
        <div role="group" aria-label="Confirm forgetting" className="mt-2 flex flex-wrap items-center gap-2 rounded-md border-[0.5px] border-destructive/30 bg-destructive/6 px-2.5 py-2 text-xs">
          <span className="min-w-0 flex-1">Forget this? Rubato removes it and will not learn it again from old conversations.</span>
          <Button size="xs" variant="destructive" disabled={busy} onClick={() => void submit(uiText(presetRequest("forget")))}>
            Forget
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setMode("idle")}>
            Keep
          </Button>
        </div>
      ) : null}
      </div> : null}
      {ask ? (
        <ol className="mt-2">
          <AskCard ask={ask} busy={busy} compact onRetry={() => void onSend(ask.text)} onEdit={() => onEdit(ask)} />
        </ol>
      ) : null}
    </ListRow>
  );
}

/** The personality setting: the one thing about how agents work with the user that every conversation carries. */
export function PersonalitySection({ environmentId }: { environmentId: EnvironmentId }) {
  const [retry, setRetry] = useState(0);
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    rubatoMemory.self(environmentId).then(
      (result) => {
        if (cancelled) return;
        setSaved(result.soul);
        setDraft((current) => current ?? result.soul);
        setError(null);
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [environmentId, retry]);

  const dirty = saved !== null && draft !== null && draft !== saved;
  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    try {
      const result = await rubatoMemory.saveSoul(environmentId, draft);
      const content = draft === "" || draft.endsWith("\n") ? draft : `${draft}\n`;
      setSaved(content);
      setDraft(content);
      toastManager.add({ type: "success", title: result.commit ? "Personality saved" : "No changes to save" });
    } catch (cause) {
      console.error("Could not save personality", cause);
      toastManager.add({ type: "error", title: "Could not save", description: "Check your connection and try again." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <FoldedSettingsSection id="memory-self" title={<span className="block max-w-[min(55vw,24rem)] text-[13px]">Default agent tone and style</span>}>
      <SettingsRow
        title="Personality"
        description="Rubato uses your exact words. Start a new conversation to see the change right away."
      >
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 pb-3 text-xs text-destructive-foreground">
            <span translate="no" className="wrap-anywhere">{error}</span>
            <Button size="xs" variant="outline" onClick={() => { setError(null); setRetry((count) => count + 1); }}>Try again</Button>
          </div>
        ) : null}
        {draft === null && !error ? (
          <div className="flex items-center gap-2 pb-3 text-[13px] text-muted-foreground">
            <Spinner className="size-3.5" /> Loading
          </div>
        ) : null}
        {draft !== null ? (
          <div className="space-y-2 pt-2 pb-3">
            <Textarea
              data-personality-editor=""
              aria-label={uiText("Personality")}
              value={draft}
              onChange={(event) => setDraft(event.currentTarget.value)}
              rows={6}
              readOnly={saving}
              placeholder={uiText("- Lead with the conclusion")}
            />
            <div className="flex items-center justify-end gap-2">
              <Button size="xs" variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(saved)}>
                Revert
              </Button>
              <Button size="xs" data-personality-save="" disabled={!dirty || saving} onClick={() => void save()}>
                {saving ? <Spinner className="size-3" /> : null}
                Save
              </Button>
            </div>
          </div>
        ) : null}
      </SettingsRow>
    </FoldedSettingsSection>
  );
}
