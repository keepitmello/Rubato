// Shared mid-sized UI patterns for Rubato's settings and management screens (DESIGN.md).
// Built directly over T3's base primitives (ToggleGroup, Input, Badge, Collapsible, SettingsGroup)
// so all nine Rubato themes in light and dark share one macOS-aligned geometry.
import { ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsGroup } from "./SettingsGroup";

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
        <div className="border-t border-border/50">{children}</div>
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
