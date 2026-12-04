// Small pieces the memory page's views share: a grouped card with its section header, a row,
// relative times in the interface language, and what the person put away on this device.
import { ChevronRightIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { uiLanguage, uiText } from "../../rubatoI18n";
import { relativeTime } from "./RubatoMemoryPage.logic";
import { requestConfirmDialog } from "../../confirmDialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import type { SegnoMemoryView } from "../../state/rubatoSegnoMemory";
import { RubatoSettingsGroupSection } from "./RubatoSettingsPatterns";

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
  toastManager.add({ type: "error", title, description: error instanceof Error ? error.message : String(error) });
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

