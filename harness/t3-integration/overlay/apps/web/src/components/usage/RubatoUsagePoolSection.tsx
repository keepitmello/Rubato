import { paceForecast, paceForecastText, type PaceStage } from "@t3tools/shared/rubatoUsagePace";
import type { LimitAccount, LimitPool, LimitPoolMember, LimitPoolWindow } from "@t3tools/shared/usageLimits";
import { cursorUsageWindowDetails, formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useLocale, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, SlidersHorizontalIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuGroup, MenuGroupLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import type { useRubatoUsageLayout } from "./rubatoUsageLayout";
import { UsageAccountNameControl, UsageWeightControl, useRubatoUsageAccountPrefs } from "./rubatoUsageWeights";

// Rubato: the tick's colour and the line under a bar, from rubatoUsagePace.ts.
export const PACE_TICK: Record<PaceStage, string> = {
  deficit: "bg-destructive",
  reserve: "bg-success",
  on: "bg-foreground",
};

export function PaceForecastLine({
  window,
  now,
  refillIn,
  className,
  style,
}: {
  readonly window: LimitPoolMember["window"];
  readonly now: number;
  readonly refillIn?: string | null;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const locale = useLocale();
  const m = useMessages();
  const forecast = paceForecast(window, now);
  if (!forecast && !refillIn) return null;
  return (
    <span
      className={cn("flex flex-col gap-0.5 text-2xs leading-tight text-muted-foreground tabular-nums", className)}
      style={style}
    >
      {refillIn ? <span className="whitespace-nowrap">{refillIn}</span> : null}
      {forecast ? (
        <span className="break-words">{paceForecastText(forecast, locale, (ms) => formatDuration(ms, m))}</span>
      ) : null}
    </span>
  );
}

export function SegmentNameHeader({ account, fallback }: { readonly account: LimitAccount; readonly fallback: string }) {
  const prefs = useRubatoUsageAccountPrefs();
  return (
    <UsageAccountNameControl
      account={account}
      fallback={fallback}
      onRename={prefs.setAccountName}
    />
  );
}

export function SegmentWeightRow({ account }: { readonly account: LimitAccount }) {
  const prefs = useRubatoUsageAccountPrefs();
  return (
    <UsageWeightControl
      account={account}
      weight={prefs.weightOf(account)}
      onChange={prefs.setWeight}
    />
  );
}

export function RubatoPoolSection<TLink extends { readonly driver: string; readonly url: string }>({
  pool,
  links,
  collapsed = false,
  onToggle,
  onMove,
  canMoveUp = false,
  canMoveDown = false,
  layout,
  renderLink,
  renderCard,
}: {
  readonly pool: LimitPool;
  readonly links: readonly TLink[];
  readonly collapsed?: boolean;
  readonly onToggle?: () => void;
  readonly onMove?: (delta: -1 | 1) => void;
  readonly canMoveUp?: boolean;
  readonly canMoveDown?: boolean;
  readonly layout: ReturnType<typeof useRubatoUsageLayout>;
  readonly renderLink: (link: TLink) => ReactNode;
  readonly renderCard: (
    window: LimitPoolWindow,
    details: ReturnType<typeof cursorUsageWindowDetails>,
  ) => ReactNode;
}) {
  // Upstream T3 renamed `cursor` to "Grok Build"; keep Cursor's name here.
  // Rubato rows can also name a driver T3 does not ship (a Gemini API key → "gemini").
  const label =
    pool.driver === "cursor"
      ? "Cursor"
      : (providerClients.get(pool.driver)?.label ?? (pool.driver === "gemini" ? "Gemini API" : String(pool.driver)));
  const windows = layout.windowsOf(pool);
  const m = useMessages();
  return (
    <section className="group/pool flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          className="-ms-1 flex min-w-0 items-center gap-2 rounded-md px-1 py-0.5 text-sm font-medium text-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", !collapsed && "rotate-90")}
          />
          <ProviderInstanceIcon
            driverKind={pool.driver}
            displayName={label}
            indicatorBackground="var(--background)"
            className="size-5"
            iconClassName="size-4 text-foreground/80"
          />
          <h2 className="truncate">{label}</h2>
          {collapsed ? (
            <span className="truncate text-xs font-normal text-muted-foreground tabular-nums">
              {windows.map((window) => `${window.remainingPercent}%`).join(" · ")} left
            </span>
          ) : null}
        </button>
        {links.map((link) => renderLink(link))}
        <span className="ms-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover/pool:opacity-100 focus-within:opacity-100">
          <Menu>
            <MenuTrigger
              render={<Button variant="ghost-muted" size="icon-xs" aria-label={`Choose ${label} limits`} />}
            >
              <SlidersHorizontalIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuGroup>
                <MenuGroupLabel>Shown limits</MenuGroupLabel>
                {layout.windowChoicesOf(pool).map(({ window, shown }) => (
                  <MenuCheckboxItem
                    key={window.id}
                    variant="switch"
                    checked={shown}
                    closeOnClick={false}
                    onCheckedChange={(checked) => layout.showWindow(pool.driver, window.id, checked)}
                  >
                    {(pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m)?.label : null) ??
                      window.label}
                  </MenuCheckboxItem>
                ))}
              </MenuGroup>
            </MenuPopup>
          </Menu>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            disabled={!canMoveUp}
            onClick={() => onMove?.(-1)}
            aria-label={`Move ${label} up`}
          >
            <ChevronUpIcon aria-hidden />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            disabled={!canMoveDown}
            onClick={() => onMove?.(1)}
            aria-label={`Move ${label} down`}
          >
            <ChevronDownIcon aria-hidden />
          </Button>
        </span>
      </div>
      {(collapsed ? [] : windows).map((window) => {
        const details = pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
        const order = windows.map((entry) => entry.id);
        const position = order.indexOf(window.id);
        return (
          <div key={`${window.kind}:${window.id}`} className="group/window relative">
            {renderCard(window, details)}
            {windows.length > 1 ? (
              <span className="absolute end-2 top-2 flex items-center gap-0.5 opacity-0 transition-opacity group-hover/window:opacity-100 focus-within:opacity-100">
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  disabled={position <= 0}
                  onClick={() => layout.moveWindow(pool.driver, order, window.id, -1)}
                  aria-label={`Move ${window.label} up`}
                >
                  <ChevronUpIcon aria-hidden />
                </Button>
                <Button
                  variant="ghost-muted"
                  size="icon-xs"
                  disabled={position >= order.length - 1}
                  onClick={() => layout.moveWindow(pool.driver, order, window.id, 1)}
                  aria-label={`Move ${window.label} down`}
                >
                  <ChevronDownIcon aria-hidden />
                </Button>
              </span>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
