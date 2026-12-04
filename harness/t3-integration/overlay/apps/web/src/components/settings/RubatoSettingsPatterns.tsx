// Shared mid-sized UI patterns for Rubato's settings and management screens (DESIGN.md).
// Built directly over T3's base primitives (ToggleGroup, Input, Badge, Collapsible, SettingsGroup)
// so all nine Rubato themes in light and dark share one macOS-aligned geometry.
import { ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsGroup } from "./SettingsGroup";

// --- 0. Grouped section + list row (the System Settings building blocks)

/**
 * One grouped section: an optional 13px semibold header with a trailing action outside the card,
 * the raised 12px card with 0.5px inset dividers, and an optional 11px footer caption under it.
 * Header, card text and footer share the 16px axis (rubatoPolish.css `[data-rubato-group-*]`).
 */
export function RubatoSettingsGroupSection({
  title,
  headerAction,
  footer,
  divided = true,
  children,
  className,
  cardClassName,
  ...sectionProps
}: Omit<ComponentProps<"section">, "title" | "children"> & {
  readonly title?: ReactNode;
  readonly headerAction?: ReactNode;
  readonly footer?: ReactNode;
  readonly divided?: boolean;
  readonly children: ReactNode;
  readonly cardClassName?: string;
}) {
  return (
    <section {...sectionProps} data-rubato-group-section="" className={className}>
      {title !== undefined || headerAction ? (
        <div data-rubato-group-header="">
          {title !== undefined ? (
            <h2 className="min-w-0 truncate text-foreground">{title}</h2>
          ) : (
            <span />
          )}
          {headerAction ? (
            <div className="flex shrink-0 items-center gap-1.5">{headerAction}</div>
          ) : null}
        </div>
      ) : null}
      <RubatoGroupedCard divided={divided} className={cardClassName}>
        {children}
      </RubatoGroupedCard>
      {footer ? <p data-rubato-group-footer="">{footer}</p> : null}
    </section>
  );
}

/** The raised grouped card alone, for a card with no header (consecutive cards sit 10px apart). */
export function RubatoGroupedCard({
  divided = true,
  className,
  ...props
}: ComponentProps<"div"> & { readonly divided?: boolean }) {
  return <SettingsGroup {...props} divided={divided} data-rubato-grouped-card="" className={className} />;
}

/**
 * A grouped-card row: 36px with a title, 52px with a subtitle (10px padding, 2px between lines).
 * Leading content is for real logos or avatars only. The trailing side holds a calm muted value,
 * a control, and/or a disclosure chevron, all ending on the -16px axis. With `onClick` the whole
 * row is a button with a quiet hover fill; put interactive controls in `control` only on rows
 * without `onClick`.
 */
export function RubatoListRow({
  title,
  subtitle,
  leading,
  value,
  control,
  chevron = false,
  onClick,
  disabled = false,
  muted = false,
  className,
  ...rest
}: {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly leading?: ReactNode;
  readonly value?: ReactNode;
  readonly control?: ReactNode;
  readonly chevron?: boolean;
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  /** Calm inactive tone (paused, disabled, empty) instead of ad hoc opacity. */
  readonly muted?: boolean;
  readonly className?: string;
  readonly "aria-label"?: string;
  readonly id?: string;
}) {
  const body = (
    <>
      {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
      <span className="min-w-0 flex-1">
        <span
          data-rubato-inactive-title={muted ? "" : undefined}
          className={cn(
            "block truncate text-[13px] leading-4",
            muted ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {title}
        </span>
        {subtitle ? (
          <span className="mt-0.5 block truncate text-[11px] leading-[14px] text-muted-foreground">
            {subtitle}
          </span>
        ) : null}
      </span>
      {value !== undefined && value !== null ? (
        <span className="flex min-w-0 shrink-0 items-center gap-2 text-[13px] leading-4 text-muted-foreground tabular-nums">
          {value}
        </span>
      ) : null}
      {control ? <span className="-my-1 flex shrink-0 items-center gap-2">{control}</span> : null}
      {chevron ? (
        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
      ) : null}
    </>
  );
  const rowClassName = cn(
    "flex w-full items-center gap-2.5 px-4 py-2.5 text-left",
    subtitle ? "min-h-[52px]" : "min-h-9",
    className,
  );
  if (onClick) {
    return (
      <button
        {...rest}
        type="button"
        data-rubato-list-row=""
        data-rubato-inactive-row={muted ? "" : undefined}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          rowClassName,
          "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default",
        )}
      >
        {body}
      </button>
    );
  }
  return (
    <div
      {...rest}
      data-rubato-list-row=""
      data-rubato-inactive-row={muted ? "" : undefined}
      className={rowClassName}
    >
      {body}
    </div>
  );
}

// --- 1. Top underline tabs (Layer 1 view switching + right actions)

export interface RubatoPageTabItem<T extends string = string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly count?: number | null;
}

export function RubatoPageTabs<T extends string>({
  ariaLabel,
  items,
  value,
  onValueChange,
  actions,
  className,
}: {
  readonly ariaLabel: string;
  readonly items: readonly RubatoPageTabItem<T>[];
  readonly value: T;
  readonly onValueChange: (next: T) => void;
  readonly actions?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      data-rubato-page-tabs=""
      className={cn(
        "flex flex-wrap items-end justify-between gap-3 border-b border-border/60",
        className,
      )}
    >
      <div
        role="tablist"
        aria-label={ariaLabel}
        className="flex max-w-full items-center gap-5 overflow-x-auto"
      >
        {items.map((item) => {
          const active = item.value === value;
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onValueChange(item.value)}
              className={cn(
                "relative -mb-px inline-flex shrink-0 cursor-pointer items-baseline gap-1.5 border-b-2 pb-2.5 text-[13px] transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                active
                  ? "border-foreground font-semibold text-foreground"
                  : "border-transparent font-normal text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{item.label}</span>
              {item.count !== undefined && item.count !== null ? (
                <span className="text-xs font-medium text-muted-foreground tabular-nums">
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {actions ? (
        <div className="flex shrink-0 items-center gap-1.5 pb-2">{actions}</div>
      ) : null}
    </div>
  );
}

// --- 2. Segmented filter + compact search bar (Layer 2 list controls)

export interface RubatoFilterOption<T extends string = string> {
  readonly value: T;
  readonly label: ReactNode;
}

export function RubatoFilterBar<T extends string>({
  ariaLabel,
  options,
  value,
  onValueChange,
  search,
  onSearchChange,
  searchPlaceholder,
  clearSearchLabel = "Clear search",
  trailing,
  className,
}: {
  readonly ariaLabel: string;
  readonly options?: readonly RubatoFilterOption<T>[];
  readonly value?: T;
  readonly onValueChange?: (next: T) => void;
  readonly search?: string;
  readonly onSearchChange?: (next: string) => void;
  readonly searchPlaceholder?: string;
  readonly clearSearchLabel?: string;
  readonly trailing?: ReactNode;
  readonly className?: string;
}) {
  const showSegments = Boolean(options && options.length > 0 && value !== undefined && onValueChange);
  const showSearch = search !== undefined && onSearchChange !== undefined;

  return (
    <div
      data-rubato-filter-bar=""
      className={cn("flex flex-wrap items-center justify-between gap-2.5", className)}
    >
      {showSegments && options && value !== undefined && onValueChange ? (
        <ToggleGroup
          aria-label={ariaLabel}
          variant="segmented"
          value={[value]}
          onValueChange={(next) => {
            const picked = options.find((entry) => entry.value === next[0]);
            if (picked) onValueChange(picked.value);
          }}
        >
          {options.map((option) => (
            <Toggle key={option.value} value={option.value} className="text-xs">
              {option.label}
            </Toggle>
          ))}
        </ToggleGroup>
      ) : null}

      {showSearch || trailing ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 sm:flex-initial">
          {showSearch && search !== undefined && onSearchChange ? (
            <div className="relative min-w-44 flex-1 sm:w-56 sm:flex-initial">
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                nativeInput
                size="compact"
                className="ps-6 pe-5"
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder ?? ariaLabel}
                value={search}
                onChange={(event) => onSearchChange(event.target.value)}
              />
              {search.length > 0 ? (
                <button
                  type="button"
                  aria-label={clearSearchLabel}
                  onClick={() => onSearchChange("")}
                  className="absolute top-1/2 right-1.5 z-10 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              ) : null}
            </div>
          ) : null}
          {trailing}
        </div>
      ) : null}
    </div>
  );
}

// --- 3. Square-rounded status tag (6 theme-role tones, no pills)

export type RubatoStatusTone = "neutral" | "outline" | "info" | "success" | "warning" | "error";

const STATUS_BADGE_VARIANT: Record<
  RubatoStatusTone,
  "secondary" | "outline" | "info" | "success" | "warning" | "error"
> = {
  neutral: "secondary",
  outline: "outline",
  info: "info",
  success: "success",
  warning: "warning",
  error: "error",
};

export function RubatoStatusTag({
  tone = "neutral",
  children,
  className,
}: {
  readonly tone?: RubatoStatusTone;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <Badge
      size="sm"
      variant={STATUS_BADGE_VARIANT[tone]}
      data-rubato-status-tag={tone}
      className={cn("rounded-[5px] font-medium", className)}
    >
      {children}
    </Badge>
  );
}

// --- 4. Collapsible inactive section + unified muted row tone

export function RubatoInactiveSection({
  title,
  count,
  summary,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  children,
  className,
}: {
  readonly title: ReactNode;
  readonly count?: number;
  readonly summary?: ReactNode;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={
        <SettingsGroup
          divided={false}
          data-rubato-inactive-section=""
          className={className}
        />
      }
    >
      <CollapsibleTrigger className="flex min-h-9 w-full items-center justify-between gap-3 px-4 py-2 text-left text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <span className="flex min-w-0 items-center gap-2">
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          <span className="truncate font-medium">{title}</span>
          {count !== undefined ? (
            <span className="text-xs font-medium text-muted-foreground tabular-nums">{count}</span>
          ) : null}
        </span>
        {summary ? (
          <span className="shrink-0 truncate text-xs text-muted-foreground">{summary}</span>
        ) : null}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        {/* The card's inset 0.5px divider separates the panel from the trigger (rubatoPolish.css). */}
        <div>{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function RubatoInactiveRow({
  title,
  description,
  trailing,
  className,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly trailing?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      data-rubato-inactive-row=""
      className={cn(
        "flex items-center justify-between gap-4 px-4 py-2.5 text-[13px] text-muted-foreground",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div data-rubato-inactive-title="" className="truncate leading-4 text-muted-foreground">
          {title}
        </div>
        {description ? (
          <div className="mt-0.5 truncate text-xs text-muted-foreground/80">{description}</div>
        ) : null}
      </div>
      {trailing ? <div className="flex shrink-0 items-center gap-2">{trailing}</div> : null}
    </div>
  );
}
