// Small pieces the memory page's views share, one set per kind of screen (DESIGN.md section 2):
// grouped cards and rows where the person changes values, summary cards, browse lists on the plain
// background, a detail's hero and actions, and an activity log; plus relative times in the
// interface language and what the person put away on this device.
import { ChevronLeftIcon, ChevronRightIcon, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { uiLanguage, uiText } from "../../rubatoI18n";
import { inlineMarkdown, leadAndRest, relativeTime } from "./RubatoMemoryPage.logic";
import { requestConfirmDialog } from "../../confirmDialog";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import type { SegnoMemoryView } from "../../state/rubatoSegnoMemory";
import { RubatoSettingsGroupSection } from "./RubatoSettingsPatterns";

export function MemoryHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return <header className="flex min-w-0 flex-wrap items-start justify-between gap-3 px-4">
    <div className="min-w-0 flex-1 basis-40 wrap-anywhere">
      <h1 className="text-[21px] font-semibold tracking-tight">{title}</h1>
      {subtitle ? <div className="mt-1 text-xs text-muted-foreground tabular-nums">{subtitle}</div> : null}
    </div>
    {actions ? <div className="flex flex-wrap items-center gap-2 text-xs">{actions}</div> : null}
  </header>;
}

// --- Settings & forms (DESIGN.md 2.1): only where the person changes values.

export function MemoryCard({
  title,
  aside,
  footer,
  children,
  className,
  id,
}: {
  title?: ReactNode;
  aside?: ReactNode;
  /** A caption under the card on the same 16px axis. */
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  // The shared grouped section: header outside the card on the 16px axis, a raised card whose rows
  // get the inset dividers, and an optional caption under it (RubatoSettingsPatterns.tsx).
  return (
    <RubatoSettingsGroupSection
      id={id}
      className="min-w-0"
      title={title}
      headerAction={aside !== undefined ? <span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">{aside}</span> : undefined}
      footer={footer}
      cardClassName={cn("overflow-hidden", className)}
    >
      {children}
    </RubatoSettingsGroupSection>
  );
}

export function MemoryRow({
  children,
  actions,
  value,
  chevron = false,
  onClick,
  selected = false,
  className,
  ...rest
}: {
  children: ReactNode;
  actions?: ReactNode;
  /** Calm right-aligned secondary text ("32 · 2h ago"), before any actions. */
  value?: ReactNode;
  /** A disclosure chevron at the trailing edge, for rows that open somewhere. */
  chevron?: boolean;
  onClick?: () => void;
  selected?: boolean;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  const trailing = value !== undefined || actions !== undefined || chevron;
  const body = (
    <>
      <div className="min-w-0 flex-1">{children}</div>
      {trailing ? (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {value !== undefined ? <span className="text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">{value}</span> : null}
          {actions}
          {chevron ? <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/70" /> : null}
        </div>
      ) : null}
    </>
  );
  const classes = cn(
    "group/row flex min-h-9 items-center gap-3 px-4 py-2.5 text-[13px] leading-[18px]",
    onClick && "cursor-pointer hover:bg-accent/40",
    selected && "bg-accent/60",
    className,
  );
  return onClick ? (
    <div
      {...rest}
      role="button"
      tabIndex={0}
      className={classes}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
    >
      {body}
    </div>
  ) : (
    <div {...rest} className={classes}>
      {body}
    </div>
  );
}

export function Muted({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mt-0.5 text-xs text-muted-foreground", className)}>{children}</div>;
}

/** A quiet line for loading, empty and error states, on the browse list's text axis. */
export function Quiet({ children, className, error = false }: { children: ReactNode; className?: string; error?: boolean }) {
  return (
    <p className={cn("flex items-center gap-2 px-4 py-2 text-[13px]", error ? "text-destructive-foreground" : "text-muted-foreground", className)}>
      {children}
    </p>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <Quiet>
      <Spinner className="size-3.5" /> {label}
    </Quiet>
  );
}

// --- Browse (DESIGN.md 2.4): a header, then rows on the plain background with dividers inset from the text.

/** A titled part of a browse or summary screen: the header and its trailing note share the rows' text axis. */
export function MemorySection({
  title,
  aside,
  footer,
  children,
  className,
  id,
}: {
  title?: ReactNode;
  aside?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} data-rubato-browse-section="" className={cn("min-w-0", className)}>
      {title !== undefined || aside !== undefined ? (
        <div data-rubato-browse-header="">
          {title !== undefined ? <h2 className="min-w-0 truncate">{title}</h2> : <span />}
          {aside !== undefined ? <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">{aside}</div> : null}
        </div>
      ) : null}
      {children}
      {footer ? <p data-rubato-browse-footer="">{footer}</p> : null}
    </section>
  );
}

/** Rows of one list: no card, a 0.5px divider from the text to the end between rows (rubatoPolish.css). */
export function MemoryList({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div data-rubato-browse="" role="list" aria-label={label} className={className}>
      {children}
    </div>
  );
}

/**
 * One item of a browse list: its words, a trailing time or place on the title's line, and actions.
 * With onClick the row opens something (Enter or Space from the keyboard); controls inside it act on their own.
 */
export function ListRow({
  children,
  trailing,
  actions,
  onClick,
  selected = false,
  className,
  ...rest
}: {
  children: ReactNode;
  /** Calm text at the first line's end: a time, a count, the place it belongs to. */
  trailing?: ReactNode;
  actions?: ReactNode;
  onClick?: () => void;
  selected?: boolean;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  const body = (
    <>
      <div className="min-w-0 flex-1">{children}</div>
      {trailing !== undefined && trailing !== null && trailing !== "" ? (
        <div className="shrink-0 text-xs leading-[18px] whitespace-nowrap text-muted-foreground tabular-nums">{trailing}</div>
      ) : null}
      {actions ? <div className="-my-1 flex shrink-0 items-center gap-1 self-center">{actions}</div> : null}
    </>
  );
  const classes = cn("group/row flex min-h-11 items-start gap-3 px-4 py-2.5 text-[13px] leading-[18px]", className);
  if (!onClick)
    return (
      <div {...rest} role="listitem" data-rubato-browse-row="" className={classes}>
        {body}
      </div>
    );
  return (
    <div
      {...rest}
      role="listitem"
      data-rubato-browse-row=""
      data-opens=""
      data-selected={selected ? "" : undefined}
      aria-current={selected ? "true" : undefined}
      tabIndex={0}
      className={cn(classes, "cursor-pointer")}
      onClick={(event) => {
        // A button or a field inside the row does its own thing.
        const target = event.target as HTMLElement;
        if (target !== event.currentTarget && target.closest("button, a, input, textarea, form") !== null) return;
        onClick();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
    >
      {body}
    </div>
  );
}

/** The first line of a row in body colour, one line or two. */
export function RowTitle({ children, className, clamp = 1 }: { children: ReactNode; className?: string; clamp?: 1 | 2 }) {
  return <div className={cn("text-foreground", clamp === 1 ? "truncate" : "line-clamp-2", className)}>{children}</div>;
}

/**
 * Someone's note in a row, read as text: bold in body weight, code in the app's inline code face,
 * links as their words. Always marked translate="no": it is the person's or a model's writing.
 */
export function InlineText({ text, className }: { text: string; className?: string }) {
  return (
    <span translate="no" className={className}>
      <InlinePieces text={text} />
    </span>
  );
}

function InlinePieces({ text, nested = false }: { text: string; nested?: boolean }) {
  return (
    <>
      {inlineMarkdown(text).map((piece, index) =>
        // Pieces have no identity beyond their place in the note.
        piece.kind === "strong" && !nested ? (
          <strong key={index} className="font-semibold text-foreground">
            <InlinePieces text={piece.text} nested />
          </strong>
        ) : piece.kind === "code" ? (
          <code key={index} className="rounded-[4px] bg-[var(--rb-fill-control)] px-1 py-px font-mono text-[0.92em]">
            {piece.text}
          </code>
        ) : (
          <span key={index}>{piece.text}</span>
        ),
      )}
    </>
  );
}

/**
 * A note as a browse row's words (DESIGN.md 2.4): a leading bold label becomes the title and the rest
 * its muted summary; a note without one is the title, one or two lines.
 */
export function NoteLines({ text, clamp = 2 }: { text: string; clamp?: 1 | 2 }) {
  const { lead, rest } = leadAndRest(text);
  if (lead === null)
    return (
      <RowTitle clamp={clamp} className="whitespace-normal">
        <InlineText text={rest} />
      </RowTitle>
    );
  return (
    <>
      <RowTitle className="font-medium">
        <InlineText text={lead} />
      </RowTitle>
      <Muted className="line-clamp-2 text-[13px] leading-[18px]">
        <InlineText text={rest} />
      </Muted>
    </>
  );
}

/** A list folded under its name (empty stores): plain, on the browse axis. */
export function MemoryFold({ title, count, children }: { title: ReactNode; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex min-h-9 w-full cursor-pointer items-center gap-1.5 rounded-[var(--rb-radius-control)] px-4 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <ChevronRightIcon aria-hidden className={cn("size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")} />
        <span className="font-medium">{title}</span>
        {count !== undefined ? <span className="text-xs tabular-nums">{count}</span> : null}
      </CollapsibleTrigger>
      <CollapsiblePanel>{children}</CollapsiblePanel>
    </Collapsible>
  );
}

// --- Summary (DESIGN.md 2.5): one value per card, the number as the headline, its label tinted by role.

export type SummaryTone = "primary" | "info" | "success" | "muted";

const TONE_TEXT: Record<SummaryTone, string> = {
  primary: "text-primary",
  info: "text-info-foreground",
  success: "text-success-foreground",
  muted: "text-muted-foreground",
};

export function SummaryCard({
  label,
  tone,
  value,
  unit,
  sub,
  onClick,
  className,
  children,
  ...rest
}: {
  label: ReactNode;
  tone: SummaryTone;
  /** The headline: a count or a time. */
  value: ReactNode;
  /** A word after the number, in the label's size. */
  unit?: ReactNode;
  sub?: ReactNode;
  /** Where the card leads: the view that holds what it counts. */
  onClick?: () => void;
  className?: string;
  children?: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  const body = (
    <>
      <span className={cn("flex items-center gap-0.5 text-xs leading-4 font-semibold", TONE_TEXT[tone])}>
        {label}
        {onClick ? <ChevronRightIcon aria-hidden className="size-3.5 opacity-60" /> : null}
      </span>
      <span className="mt-2 flex min-w-0 items-baseline gap-1.5">
        <span className="truncate text-[28px] leading-8 font-bold tracking-tight text-foreground tabular-nums">{value}</span>
        {unit ? <span className="min-w-0 truncate text-[13px] text-muted-foreground">{unit}</span> : null}
      </span>
      {sub ? <span className="mt-1 block min-w-0 truncate text-xs leading-4 text-muted-foreground">{sub}</span> : null}
      {children}
    </>
  );
  const classes = cn("flex min-w-0 flex-col items-stretch p-4 text-left", className);
  return onClick ? (
    <button {...rest} type="button" data-rubato-summary-card="" className={cn(classes, "cursor-pointer")} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div {...rest} data-rubato-summary-card="" className={classes}>
      {body}
    </div>
  );
}

// --- Detail (DESIGN.md 2.6): the thing leads, then its actions as a row of equal buttons.

export function BackLink({ label, onClick }: { label: ReactNode; onClick: () => void }) {
  return (
    <div className="-mb-3">
      <Button size="xs" variant="ghost" className="ms-2.5 text-muted-foreground" onClick={onClick}>
        <ChevronLeftIcon className="size-3.5" />
        {label}
      </Button>
    </div>
  );
}

export function DetailHero({
  title,
  line,
  note,
  actions,
  size = "page",
}: {
  title: ReactNode;
  /** One line of what it is. */
  line?: ReactNode;
  note?: ReactNode;
  actions?: ReactNode;
  /** The page's own subject, or the item open beside its list. */
  size?: "page" | "pane";
}) {
  return (
    <header className="min-w-0 px-4">
      <h2 className={cn("tracking-tight text-foreground", size === "page" ? "text-[22px] leading-7 font-bold" : "text-[17px] leading-6 font-semibold")}>{title}</h2>
      {line ? <div className="mt-1 text-[13px] leading-[18px] text-muted-foreground">{line}</div> : null}
      {note ? <div className="mt-1 text-xs leading-4 text-muted-foreground">{note}</div> : null}
      {actions ? <div className={size === "page" ? "pt-4" : "pt-3"}>{actions}</div> : null}
    </header>
  );
}

export interface DetailAction {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly onClick: () => void;
  readonly disabled?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly destructive?: boolean | undefined;
  readonly title?: string | undefined;
  readonly ariaLabel?: string | undefined;
}

/** A detail's primary actions: equal buttons in one row, on the content layer (not glass). */
export function DetailActions({ actions, compact = false }: { actions: ReadonlyArray<DetailAction | null | false>; compact?: boolean }) {
  const shown = actions.filter((action): action is DetailAction => Boolean(action));
  return (
    <div className="flex flex-wrap gap-2">
      {shown.map((action) => {
        const Icon = action.icon;
        return (
          <button
            key={action.label}
            type="button"
            data-rubato-detail-action={compact ? "compact" : ""}
            data-destructive={action.destructive ? "" : undefined}
            disabled={action.disabled}
            title={action.title}
            aria-label={action.ariaLabel}
            onClick={action.onClick}
          >
            {action.busy ? <Spinner className="size-4" /> : <Icon aria-hidden className="size-4" />}
            <span className="max-w-full truncate">{action.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// --- Activity log (DESIGN.md 2.3): what happened, in order, as one plain list.

export function ActivityList({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ol data-rubato-activity="" aria-label={label}>
      {children}
    </ol>
  );
}

/**
 * One change in a history: a plain symbol for its kind, the muted verb and the target in body colour,
 * an optional second line, the time at the end. With onToggle the row opens its details in place.
 */
export function ActivityRow({
  icon: Icon,
  verb,
  target,
  second,
  trailing,
  open,
  onToggle,
  children,
  ...rest
}: {
  icon: LucideIcon;
  verb: ReactNode;
  target?: ReactNode;
  second?: ReactNode;
  trailing?: ReactNode;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  const line = (
    <>
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block">
          <span className="text-muted-foreground">{verb}</span>
          {target ? (
            <>
              {" "}
              <span className="text-foreground">{target}</span>
            </>
          ) : null}
        </span>
        {second ? <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">{second}</span> : null}
      </span>
      {trailing ? <span className="shrink-0 text-xs leading-[18px] whitespace-nowrap text-muted-foreground tabular-nums">{trailing}</span> : null}
    </>
  );
  return (
    <li {...rest} data-rubato-activity-row="">
      {onToggle ? (
        <button
          type="button"
          aria-expanded={open}
          className="flex w-full cursor-pointer items-start gap-3 rounded-[var(--rb-radius-control)] px-4 py-[7px] text-left text-[13px] leading-[18px] transition-colors hover:bg-[var(--rb-fill-quiet)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={onToggle}
        >
          {line}
        </button>
      ) : (
        <div className="flex items-start gap-3 px-4 py-[7px] text-[13px] leading-[18px]">{line}</div>
      )}
      {open && children ? <div className="ps-[2.625rem] pe-4 pt-1 pb-2">{children}</div> : null}
    </li>
  );
}

// Relative times in the interface language as it is now (the dictionary cannot template every unit).
export function ago(iso: string | null | undefined): string {
  return relativeTime(iso, uiLanguage());
}

/** A date and time, short: "11-09 03:00". */
export function shortStamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** "2026-11-08" → "11-08". */
export function monthDay(date: string): string {
  return /^\d{4}-(\d{2}-\d{2})$/.exec(date)?.[1] ?? date;
}

export function reportError(title: string, error: unknown) {
  console.error(title, error);
  toastManager.add({ type: "error", title, description: "Check your connection and try again." });
}

export async function confirmAction(message: string, destructive = false): Promise<boolean> {
  const answer = requestConfirmDialog(message, { variant: destructive ? "destructive" : "default" });
  return answer ? await answer : window.confirm(message);
}

const DISMISSED_KEY = "rubato:memory-page:dismissed";

/** Ids the person put away on this device (a "needs you" item, an overlap kept as it is). */
export function useDismissed(): { readonly dismissed: ReadonlySet<string>; readonly dismiss: (id: string) => void } {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? "[]") as unknown;
      return new Set(Array.isArray(stored) ? stored.filter((value): value is string => typeof value === "string") : []);
    } catch {
      return new Set();
    }
  });
  const dismiss = useCallback((id: string) => {
    setDismissed((current) => {
      const next = new Set([...current, id]);
      try {
        window.localStorage.setItem(DISMISSED_KEY, JSON.stringify([...next].slice(-500)));
      } catch {
        // Storage refused (a private window): it holds for this visit.
      }
      return next;
    });
  }, []);
  return { dismissed, dismiss };
}

/** Where the person writes an answer for the companion; it is sent as their message in its conversation. */
export function AnswerBox({
  companion,
  placeholder,
  onSend,
  onCancel,
}: {
  companion: string;
  placeholder?: string | undefined;
  onSend: (text: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => ref.current?.focus(), []);
  const submit = async () => {
    if (text.trim() === "" || sending) return;
    setSending(true);
    try {
      await onSend(text);
    } catch (error) {
      reportError(`Could not send to ${companion}`, error);
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className="mt-2 space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        ref={ref}
        rows={2}
        value={text}
        aria-label={uiText(`Your answer for ${companion}`)}
        placeholder={uiText(placeholder ?? `Your answer. It goes to ${companion}'s conversation as your message.`)}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit();
          }
          if (event.key === "Escape") onCancel();
        }}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="xs" disabled={sending || text.trim() === ""}>
          {sending ? <Spinner className="size-3" /> : null}
          {`Send to ${companion}`}
        </Button>
      </div>
    </form>
  );
}


/**
 * Parts of one line joined with " · ", each its own element so the interface translation finds every
 * part on its own. `keep` parts are a person's or a model's words and stay as written.
 */
type DotPart = string | { readonly keep: string; readonly lead?: string };

export function Dots({ parts }: { parts: ReadonlyArray<DotPart | null | false | undefined> }) {
  const shown = parts.filter((part): part is DotPart => Boolean(part));
  return (
    <>
      {shown.map((part, index) => (
        // Parts have no identity beyond their place in the line.
        <span key={index}>
          {index > 0 ? " · " : null}
          {typeof part === "string" ? (
            <span>{part}</span>
          ) : (
            <>
              {part.lead ? <span>{part.lead}</span> : null}
              {part.lead ? " " : null}
              <span translate="no">{part.keep}</span>
            </>
          )}
        </span>
      ))}
    </>
  );
}

/** A companion's view with its name as the interface says it ("Segno" is 세뇨 in Korean). */
export function namedInInterface(view: SegnoMemoryView): SegnoMemoryView {
  return { ...view, title: uiText(view.title) };
}

