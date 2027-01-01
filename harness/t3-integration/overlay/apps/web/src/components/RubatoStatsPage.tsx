// The Stats page: what the local session logs say about how this person works
// with Rubato. The server half (Rubato's src/stats/service.mjs) does the reading
// and counting; this file only draws, and moves things when the numbers change.
import { useAtomValue } from "@effect/atom-react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleDollarSignIcon,
  FootprintsIcon,
  LightbulbIcon,
  type LucideIcon,
  MoonIcon,
  NetworkIcon,
  SproutIcon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { cn } from "../lib/utils";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { primaryServerProvidersAtom } from "../state/server";
import {
  type StatsAnswer,
  type StatsEpisode,
  type StatsEpisodeKind,
  type StatsPeriod,
  type StatsPeriodName,
  type StatsReady,
  rubatoStats,
} from "../state/rubatoStats";
import { useReadyEnvironmentId } from "./settings/RubatoMemorySettings";
import { Button } from "./ui/button";
import { Toggle, ToggleGroup } from "./ui/toggle-group";
import {
  EPISODE_GROUPS,
  EPISODE_KINDS,
  type EpisodeGroup,
  FAMILY_COLORS,
  episodeNumber,
  type Highlight,
  type KnownModel,
  WEEKDAYS_MONDAY_FIRST,
  attendanceWeeks,
  clock,
  compactNumber,
  daysSinceFirst,
  highlights,
  hourLabel,
  hours,
  mergeModels,
  modelFamily,
  modelName,
  percent,
  shortDate,
  totalTokens,
  weekday,
  wholeNumber,
} from "./rubatoStatsFormat";

const PERIODS: ReadonlyArray<{ value: StatsPeriodName; label: string; caption: string }> = [
  { value: "week", label: "7d", caption: "7 days" },
  { value: "month", label: "30d", caption: "30 days" },
  { value: "all", label: "All", caption: "All time" },
];
const PERIOD_STORAGE_KEY = "rubato:stats-period";
const EPISODES_COLLAPSED_KEY = "rubato:stats-episodes-collapsed";

function loadStoredPeriod(): StatsPeriodName {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(PERIOD_STORAGE_KEY) : null;
    if (saved === "week" || saved === "month" || saved === "all") return saved;
  } catch { /* ignore */ }
  return "month";
}

function loadEpisodesCollapsed(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(EPISODES_COLLAPSED_KEY) === "1";
  } catch { /* ignore */ }
  return false;
}
const EASE = "cubic-bezier(.22,1,.36,1)";
const HIGHLIGHT_MS = 6000;
const LEVEL_ORDER = ["max", "xhigh", "high", "medium", "low", "minimal", "off"] as const;
const LEVEL_COLORS: Record<string, string> = {
  max: "#f472b6",
  xhigh: "#a78bfa",
  high: "#818cf8",
  medium: "#6aa7ff",
  low: "#3fcfb8",
  minimal: "#94a3b8",
  off: "#64748b",
};

// Keyframes the page needs; Tailwind's theme has none of these.
const KEYFRAMES = `
@keyframes rubato-stats-run { from { left: 0 } to { left: calc(var(--to, 100%) - 7px) } }
@keyframes rubato-stats-progress { from { transform: scaleX(0) } to { transform: scaleX(1) } }
@keyframes rubato-stats-rise { from { opacity: 0; transform: translateY(12px) } to { opacity: 1; transform: none } }
@keyframes rubato-stats-breathe { 0%,100% { opacity: .45 } 50% { opacity: 1 } }
@keyframes rubato-stats-flicker { 0%,100% { transform: scale(1) rotate(-2deg) } 50% { transform: scale(1.1) rotate(3deg) } }
@media (prefers-reduced-motion: reduce) { .rubato-stats * { animation: none !important; transition: none !important } }
`;

/* ------------------------------------------------------------------ data */

function useStats(offsets: { readonly weekOffset: number; readonly monthOffset: number }) {
  const environmentId = useReadyEnvironmentId();
  const [answer, setAnswer] = useState<StatsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (environmentId === null) return;
    let cancelled = false;
    rubatoStats
      .summary(environmentId, offsets)
      .then((next) => {
        if (cancelled) return;
        setAnswer(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [environmentId, tick, offsets.weekOffset, offsets.monthOffset]);
  // Ask again while the server is still reading logs or writing a card.
  useEffect(() => {
    if (!answer) return;
    const writing =
      answer.status === "ready" &&
      Object.values(answer.periods).some((period) => period.episodes.some((episode) => episode.storyState === "writing"));
    const delay = answer.status === "scanning" ? 800 : answer.refreshing || writing ? 4000 : null;
    if (delay === null) return;
    const timer = setTimeout(() => setTick((value) => value + 1), delay);
    return () => clearTimeout(timer);
  }, [answer]);
  const retry = () => {
    setError(null);
    setTick((value) => value + 1);
  };
  return { answer, error, retry, connected: environmentId !== null };
}

function useKnownModels(): KnownModel[] {
  const providers = useAtomValue(primaryServerProvidersAtom);
  return useMemo(
    () => providers.flatMap((provider) => provider.models.map((model) => ({ slug: model.slug, name: model.name }))),
    [providers],
  );
}

/* ---------------------------------------------------------------- motion */

const easeOut = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));

/** The value, counted from where it last stood to where it is now. */
function useTweened(target: number, durationMs = 1100): number {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const start = performance.now();
    const origin = from.current;
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const value = origin + (target - origin) * easeOut(t);
      from.current = value;
      setShown(value);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs]);
  return shown;
}

function Counter(props: { value: number; format?: (value: number) => string; className?: string }) {
  const shown = useTweened(props.value);
  return <span className={props.className}>{(props.format ?? wholeNumber)(shown)}</span>;
}

/** False on the first frame, true after: lets widths and heights grow from zero. */
function useEntered(): boolean {
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return entered;
}

interface TipState {
  x: number;
  y: number;
  content: ReactNode;
}
type ShowTip = (event: React.MouseEvent, content: ReactNode) => void;

export function statsTipPosition(
  pointer: Pick<TipState, "x" | "y">,
  tip: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  const inset = 8;
  const maxLeft = Math.max(inset, viewport.width - tip.width - inset);
  const maxTop = Math.max(inset, viewport.height - tip.height - inset);
  const right = pointer.x + 12;
  const above = pointer.y - tip.height - 8;
  const left = right <= maxLeft ? right : pointer.x - tip.width - 12;
  const top = above >= inset ? above : pointer.y + 8;
  return {
    left: Math.max(inset, Math.min(left, maxLeft)),
    top: Math.max(inset, Math.min(top, maxTop)),
  };
}

function StatsTip({ tip }: { tip: TipState }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const place = () => {
      const position = statsTipPosition(tip, node.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      node.style.left = `${position.left}px`;
      node.style.top = `${position.top}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [tip]);

  return (
    <div
      ref={ref}
      role="tooltip"
      className="pointer-events-none fixed top-0 left-0 z-50 w-max max-w-[calc(100dvw-1rem)] rounded-md border border-border bg-popover px-2.5 py-1.5 text-[11.5px] text-popover-foreground shadow-md [overflow-wrap:anywhere]"
    >
      {tip.content}
    </div>
  );
}

/* ----------------------------------------------------------------- pieces */

function Section(props: { title: string; caption?: ReactNode; aside?: ReactNode; children: ReactNode; delay: number }) {
  return (
    <section className="mt-10" style={{ animation: `rubato-stats-rise .8s ${EASE} ${props.delay}s both` }}>
      <div className="flex items-center gap-3 border-b-[0.5px] border-(--rb-hairline-strong) pb-3">
        <h2 className="text-[15px] font-semibold">{props.title}</h2>
        {props.caption ? <span className="truncate text-xs text-muted-foreground">{props.caption}</span> : null}
        {props.aside ? <div className="ms-auto">{props.aside}</div> : null}
      </div>
      {props.children}
    </section>
  );
}

function Bar(props: { share: number; color: string; delay: number; height?: number; under?: number }) {
  const entered = useEntered();
  const height = props.height ?? 8;
  return (
    <div className="relative overflow-hidden rounded-[5px] bg-foreground/[0.05]" style={{ height }}>
      {props.under !== undefined ? (
        <div
          className="absolute inset-y-0 left-0 rounded-[5px] opacity-35"
          style={{ background: props.color, width: entered ? `${props.under * 100}%` : 0, transition: `width 1.1s ${EASE} ${props.delay}s` }}
        />
      ) : null}
      <div
        className="absolute inset-y-0 left-0 rounded-[5px]"
        style={{ background: props.color, width: entered ? `${props.share * 100}%` : 0, transition: `width 1.1s ${EASE} ${props.delay}s` }}
      />
    </div>
  );
}

function Dot(props: { color: string }) {
  return <span className="inline-block size-[7px] shrink-0 rounded-full" style={{ background: props.color }} />;
}

function Sparkline(props: { values: ReadonlyArray<number>; color: string }) {
  const width = 200;
  const height = 28;
  const max = Math.max(1, ...props.values);
  const points = props.values.map((value, index) => [
    (index / Math.max(1, props.values.length - 1)) * width,
    height - 2 - (value / max) * (height - 4),
  ]);
  const line = `M${points.map(([x, y]) => `${x!.toFixed(1)},${y!.toFixed(1)}`).join("L")}`;
  return (
    // Draws at 200px and narrows with its cell on a small window.
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="mt-2.5 block h-7 w-full max-w-[200px]"
      aria-hidden
    >
      <path d={`${line}L${width},${height}L0,${height}Z`} fill={props.color} opacity={0.08} />
      <path
        key={line}
        d={line}
        fill="none"
        stroke={props.color}
        strokeWidth={1.4}
        strokeLinejoin="round"
        pathLength={1}
        strokeDasharray={1}
        style={{ strokeDashoffset: 1, animation: `rubato-stats-draw 1.3s ${EASE} forwards` }}
      />
      <style>{"@keyframes rubato-stats-draw { to { stroke-dashoffset: 0 } }"}</style>
    </svg>
  );
}

/* ------------------------------------------------------------------ strip */

function StripCell(props: { label: string; children: ReactNode; first?: boolean }) {
  return (
    <div className={cn("min-w-0 py-5", props.first ? "pe-6" : "border-s-[0.5px] border-(--rb-hairline-strong) px-6")}>
      <div className="text-xs text-muted-foreground">{props.label}</div>
      {props.children}
    </div>
  );
}

const STRIP_NUMBER = "mt-1.5 block text-[34px] font-bold leading-tight tracking-tight";

/** How much work the period held: sessions, messages, and time worked. */
function Strip(props: { period: StatsPeriod }) {
  const { period } = props;
  const values = period.daily.map(([, count]) => count);
  const activeDays = period.daily.filter(([, count]) => count > 0).length || 1;
  const parallel = period.work.seconds > 0 ? period.work.agentSeconds / period.work.seconds : 0;
  return (
    <div className="mt-4 grid grid-cols-3 border-y-[0.5px] border-(--rb-hairline-strong)" style={{ animation: `rubato-stats-rise .8s ${EASE} .05s both` }}>
      <StripCell label="Sessions" first>
        <Counter value={period.sessions} className={STRIP_NUMBER} />
        <StripFoot>
          <b className="font-semibold text-foreground">{(period.sessions / activeDays).toFixed(1)}</b> a day
        </StripFoot>
        <Sparkline values={values} color="#6aa7ff" />
      </StripCell>
      <StripCell label="Messages you sent">
        <Counter value={period.turns} className={STRIP_NUMBER} />
        <StripFoot>
          <b className="font-semibold text-foreground">{wholeNumber(period.calls)}</b> model calls
        </StripFoot>
        <Sparkline values={values} color="#ff8a5b" />
      </StripCell>
      <StripCell label="Time worked">
        <Counter value={period.work.seconds} format={hours} className={STRIP_NUMBER} />
        <StripFoot>
          <b className="font-semibold text-foreground">{hours(period.work.averageSeconds)}</b> a day
          {parallel > 1.05 ? (
            <> · <b className="font-semibold text-foreground">{parallel.toFixed(1)}×</b> in parallel</>
          ) : null}
        </StripFoot>
        <Sparkline values={period.work.daily.map(([, seconds]) => seconds)} color="#5fe0d0" />
      </StripCell>
    </div>
  );
}

function StripFoot(props: { children: ReactNode }) {
  return <div className="mt-1.5 truncate text-[11.5px] text-muted-foreground/80">{props.children}</div>;
}

/** Top of Rhythm: the streak and every day since the first one. */
function StreakRow(props: { stats: StatsReady; period: StatsPeriod; tip: ShowTip }) {
  const { stats } = props;
  return (
    <div className="flex items-center gap-8 border-b-[0.5px] border-(--rb-hairline) py-5">
      <div className="shrink-0">
        <div className="text-xs text-muted-foreground">Streak</div>
        <div className="mt-1 text-[30px] font-bold leading-tight tracking-tight">
          <Counter value={stats.currentStreak} />
          <small className="ms-1 text-sm font-semibold tracking-normal text-muted-foreground">{stats.currentStreak === 1 ? "day" : "days"}</small>
          {stats.currentStreak >= 3 ? (
            <span className="ms-1 inline-block text-xl" style={{ animation: "rubato-stats-flicker 1.6s ease-in-out infinite", transformOrigin: "50% 90%" }}>
              🔥
            </span>
          ) : null}
        </div>
        <div className="mt-1 text-[11.5px] text-muted-foreground/80">
          {stats.activeDays} of {daysSinceFirst(stats)} days · best {stats.bestStreak}
        </div>
      </div>
      <div className="min-w-0 overflow-x-auto">
        <Attendance stats={stats} period={props.period} tip={props.tip} />
      </div>
      <div className="ms-auto hidden shrink-0 items-center gap-1 text-[10.5px] text-muted-foreground/70 md:flex">
        Less
        {[0, 0.25, 0.5, 0.75, 1].map((level) => (
          <i
            key={level}
            className="block size-3 rounded-[3px]"
            style={{ background: level ? `rgba(63,207,150,${(0.22 + level * 0.78).toFixed(2)})` : "color-mix(in srgb, currentColor 7%, transparent)" }}
          />
        ))}
        More
      </div>
    </div>
  );
}

/** Top of Models: every token the period processed, split into cache, new input and output. */
function TokenLead(props: { period: StatsPeriod }) {
  const { tokens } = props.period;
  const total = totalTokens(props.period) || 1;
  const parts = [
    { label: "From cache", value: tokens.cacheRead, color: "linear-gradient(90deg,#3fcfb8,#6aa7ff)", dot: "#3fcfb8" },
    { label: "New input", value: tokens.input + tokens.cacheWrite, color: "#a78bfa", dot: "#a78bfa" },
    { label: "Output", value: tokens.output, color: "#ff8a5b", dot: "#ff8a5b" },
  ];
  return (
    <div className="flex items-center gap-8 pt-5">
      <div className="shrink-0">
        <div className="text-xs text-muted-foreground">Tokens processed</div>
        <Counter value={totalTokens(props.period)} format={compactNumber} className="mt-1 block text-[30px] font-bold leading-tight tracking-tight" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex h-2 overflow-hidden rounded-full bg-foreground/[0.06]">
          {parts.map((part) => (
            <i
              key={part.label}
              className="block h-full"
              style={{ width: `${(part.value / total) * 100}%`, minWidth: part.value ? 2 : 0, background: part.color, transition: `width 1.3s ${EASE}` }}
            />
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[11.5px] text-muted-foreground/80">
          {parts.map((part) => (
            <span key={part.label} className="whitespace-nowrap">
              <span style={{ color: part.dot }}>●</span> {part.label}{" "}
              <b className="font-semibold text-foreground">{percent(part.value / total)}</b> · {compactNumber(part.value)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** GitHub-style grid of every day since the first one; the chosen period stays lit. */
function Attendance(props: { stats: StatsReady; period: StatsPeriod; tip: ShowTip }) {
  const entered = useEntered();
  const days = useMemo(() => attendanceWeeks(props.stats), [props.stats]);
  const counts = days.map((day) => day.count).filter(Boolean).toSorted((a, b) => a - b);
  const high = counts[Math.floor(counts.length * 0.9)] ?? 1;
  const start = props.period.startDay ?? props.period.daily[0]?.[0];
  const end = props.period.endDay ?? props.period.daily.at(-1)?.[0];
  return (
    <div className="grid grid-flow-col grid-rows-[repeat(7,12px)] gap-[3px]">
      {days.map(({ day, count }, index) => {
        const outside = props.period.days !== null && ((start !== undefined && day < start) || (end !== undefined && day > end));
        const level = Math.min(1, count / Math.max(1, high));
        return (
          <i
            key={day}
            className="block size-3 rounded-[3px]"
            onMouseMove={(event) => props.tip(event, <>{shortDate(day)} · <b>{wholeNumber(count)}</b> messages</>)}
            style={{
              background: count ? `rgba(63,207,150,${(0.22 + level * 0.78).toFixed(2)})` : "color-mix(in srgb, currentColor 7%, transparent)",
              opacity: outside ? 0.22 : 1,
              transform: entered ? "scale(1)" : "scale(0)",
              transition: `transform .45s ${EASE} ${index * 9}ms, opacity .4s, background .4s`,
            }}
          />
        );
      })}
    </div>
  );
}

/* --------------------------------------------------------------- ticker */

function Ticker(props: { items: Highlight[] }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const count = props.items.length;
  const current = count ? props.items[index % count]! : null;
  useEffect(() => setIndex(0), [props.items]);
  if (!current) return null;
  const go = (step: number) => setIndex((value) => (value + step + count) % count);
  return (
    <div
      className="relative mt-6 h-[148px] cursor-pointer select-none overflow-hidden rounded-xl bg-card sm:h-[118px] shadow-[0_0_0_0.5px_var(--rb-hairline-strong),inset_0_0.5px_0_var(--rb-rim)]"
      style={{ animation: `rubato-stats-rise .8s ${EASE} .12s both` }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onClick={() => go(1)}
    >
      {props.items.map((item, position) => (
        <TickerCard key={item.key} item={item} active={position === index % count} />
      ))}
      <div className="absolute right-3 bottom-3 z-10 flex items-center gap-2 text-[11.5px] text-muted-foreground/70 sm:right-4 sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2">
        <TickerButton label="Previous highlight" onClick={() => go(-1)}>
          <ChevronLeftIcon className="size-3.5" />
        </TickerButton>
        <span className="tabular-nums">
          {(index % count) + 1} / {count}
        </span>
        <TickerButton label="Next highlight" onClick={() => go(1)}>
          <ChevronRightIcon className="size-3.5" />
        </TickerButton>
      </div>
      <div
        key={`${current.key}-${index}`}
        className="absolute inset-x-0 bottom-0 h-0.5 origin-left"
        style={{
          background: current.color,
          animation: `rubato-stats-progress ${HIGHLIGHT_MS}ms linear forwards`,
          animationPlayState: paused ? "paused" : "running",
        }}
        onAnimationEnd={() => go(1)}
      />
    </div>
  );
}

function TickerButton(props: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      size="icon-xs"
      variant="outline"
      aria-label={props.label}
      className="text-muted-foreground hover:text-foreground"
      onClick={(event) => {
        event.stopPropagation();
        props.onClick();
      }}
    >
      {props.children}
    </Button>
  );
}

function TickerCard(props: { item: Highlight; active: boolean }) {
  const { item, active } = props;
  return (
    <div
      className="absolute inset-0 flex items-center gap-4 pe-4 ps-4 pb-8 sm:gap-6 sm:pe-32 sm:ps-7 sm:pb-0"
      aria-hidden={!active}
      style={{
        opacity: active ? 1 : 0,
        transform: active ? "none" : "translateY(10px)",
        transition: `opacity .55s ${EASE}, transform .7s ${EASE}`,
        pointerEvents: active ? "auto" : "none",
      }}
    >
      <div className="min-w-[88px] text-right leading-none sm:min-w-[132px]" style={{ color: item.color }}>
        {active ? <Counter value={item.value} className="text-[32px] font-extrabold tracking-[-1.2px] sm:text-[46px] sm:tracking-[-1.8px]" /> : <span className="text-[32px] font-extrabold tracking-[-1.2px] sm:text-[46px] sm:tracking-[-1.8px]">0</span>}
        <small className="mt-1.5 block text-[11.5px] font-semibold tracking-normal text-muted-foreground">{item.unit}</small>
      </div>
      <div className="my-6 w-[0.5px] self-stretch bg-(--rb-hairline-strong)" />
      <div className="min-w-0">
        <div className="text-[11.5px] text-muted-foreground">{item.label}</div>
        <div className="mt-1 truncate text-[17px] font-semibold tracking-[-0.2px]">{item.headline}</div>
        <div className="mt-1 line-clamp-2 max-w-[640px] text-[12.8px] leading-relaxed text-muted-foreground">{item.detail}</div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- rhythm */

type RhythmMode = "day" | "hour";

function Rhythm(props: { period: StatsPeriod; mode: RhythmMode; tip: ShowTip }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  useEffect(() => {
    setSelectedDay(null);
  }, [props.period.days, props.mode]);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  const series = useMemo(() => unifiedDaySeries(props.period), [props.period]);
  const cell = Math.min((width - 26) / 24, 40);
  const height = props.mode !== "hour" ? 230 : 74 + 7 * cell + 22;
  const selectedIndex = selectedDay ? series.rows.findIndex(([day]) => day === selectedDay) : -1;
  return (
    <div className="mt-4">
      <div ref={box} className="relative" style={{ height: width ? height : 230, transition: `height .6s ${EASE}` }}>
        {width > 0 ? (
          props.mode !== "hour" ? (
            <DayBars
              key={`${props.period.days}-day`}
              series={series}
              width={width}
              selectedDay={selectedDay}
              onSelectDay={(day) => setSelectedDay((prev) => (prev === day ? null : day))}
              tip={props.tip}
            />
          ) : (
            <HourGrid key={`${props.period.days}-hour`} period={props.period} width={width} cell={cell} tip={props.tip} />
          )
        ) : null}
      </div>
      {props.mode === "day" && !selectedDay ? (
        <p className="mt-2 text-right text-[11px] text-muted-foreground/65">
          Click any day bar to inspect hourly activity
        </p>
      ) : null}
      {props.mode === "day" && selectedDay && selectedIndex >= 0 ? (
        <DayHourlyDrawer
          day={selectedDay}
          row={series.rows[selectedIndex]!}
          buckets={props.period.hourlyByDay?.[selectedDay] ?? null}
          canPrev={selectedIndex > 0}
          canNext={selectedIndex < series.rows.length - 1}
          onPrev={() => setSelectedDay(series.rows[selectedIndex - 1]![0])}
          onNext={() => setSelectedDay(series.rows[selectedIndex + 1]![0])}
          onClose={() => setSelectedDay(null)}
          tip={props.tip}
        />
      ) : null}
    </div>
  );
}

type UnifiedDayRow = readonly [day: string, wallSeconds: number, agentSeconds: number, messages: number];

interface DaySeries {
  readonly rows: ReadonlyArray<UnifiedDayRow>;
  readonly format: (value: number) => string;
  readonly colors: readonly [string, string];
  readonly highlight: string | null;
}

/** Unified daily series: worked hours in front, parallel agent hours behind, with message count attached. */
function unifiedDaySeries(period: StatsPeriod): DaySeries {
  const msgByDay = new Map(period.daily);
  const rows: UnifiedDayRow[] = period.work.daily.map(([day, wallSec, agentSec]) => [
    day,
    wallSec,
    agentSec,
    msgByDay.get(day) ?? 0,
  ]);
  return {
    rows,
    format: (value) => hours(value),
    colors: ["#5fe0d0", "#3f9fd0"],
    highlight: period.work.longestDay?.day ?? null,
  };
}

function DayBars(props: {
  series: DaySeries;
  width: number;
  selectedDay: string | null;
  onSelectDay: (day: string) => void;
  tip: ShowTip;
}) {
  const entered = useEntered();
  const { rows, format, colors, highlight } = props.series;
  const gradient = `rubato-stats-bar-${colors[0].slice(1)}`;
  const height = 230;
  const base = height - 22;
  const max = Math.max(1, ...rows.map(([, value, behind]) => Math.max(value, behind ?? 0)));
  const n = rows.length;
  const gap = n > 40 ? 3 : n > 10 ? 5 : 14;
  const barWidth = Math.max(1, (props.width - gap * (n - 1)) / n);
  const active = rows.filter(([, value]) => value > 0);
  const average = active.reduce((sum, [, value]) => sum + value, 0) / (active.length || 1);
  const averageY = base - (average / max) * (base - 10);
  const every = Math.ceil(n / 8);
  const grow = (index: number) => `y .8s ${EASE} ${index * (n > 40 ? 10 : 40)}ms, height .8s ${EASE} ${index * (n > 40 ? 10 : 40)}ms`;
  return (
    <svg className="absolute inset-0 overflow-visible" width={props.width} height={height}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={colors[0]} />
          <stop offset="1" stopColor={colors[1]} />
        </linearGradient>
      </defs>
      <line x1={0} x2={props.width} y1={base + 0.5} y2={base + 0.5} className="stroke-border" />
      <line x1={0} x2={props.width} y1={averageY} y2={averageY} stroke="currentColor" strokeOpacity={0.18} strokeDasharray="3 4" />
      <text x={2} y={averageY - 5} className="fill-muted-foreground/70 text-[10.5px]">
        avg {format(average)}
      </text>
      {rows.map(([day, value, behind, messages], index) => {
        const barHeight = value > 0 ? Math.max(2, (value / max) * (base - 10)) : 0;
        const behindHeight = behind ? Math.max(2, (behind / max) * (base - 10)) : 0;
        const isSelected = props.selectedDay === day;
        const dimmed = props.selectedDay !== null && !isSelected;
        const x = index * (barWidth + gap);
        return (
          <g
            key={day}
            className="cursor-pointer"
            onClick={() => props.onSelectDay(day)}
            onMouseMove={(event) =>
              props.tip(
                event,
                <>
                  {weekday(day).slice(0, 3)}, {shortDate(day)} · <b>{format(value)}</b>
                  {messages > 0 ? <> · {wholeNumber(messages)} messages</> : null}
                  {behind > value * 1.05 ? <> · {format(behind)} parallel</> : null}
                </>,
              )
            }
          >
            <rect x={x} y={0} width={barWidth} height={base} fill="transparent" />
            {behindHeight > 0 ? (
              <rect
                x={x}
                y={entered ? base - behindHeight : base}
                width={barWidth}
                height={entered ? behindHeight : 0}
                rx={Math.min(3, barWidth / 2)}
                fill={colors[1]}
                opacity={dimmed ? 0.1 : 0.22}
                style={{ transition: grow(index) }}
              />
            ) : null}
            <rect
              x={x}
              y={entered ? base - barHeight : base}
              width={barWidth}
              height={entered ? barHeight : 0}
              rx={Math.min(3, barWidth / 2)}
              fill={isSelected ? "#ffd29a" : highlight === day ? "#9cf3e8" : `url(#${gradient})`}
              opacity={dimmed ? 0.42 : 1}
              style={{ transition: grow(index) }}
            />
          </g>
        );
      })}
      {rows.map(([day], index) =>
        index === n - 1 || (index % every === 0 && n - 1 - index >= every * 0.6) ? (
          <text key={`label-${day}`} x={index * (barWidth + gap) + barWidth / 2} y={height - 4} textAnchor="middle" className="fill-muted-foreground/70 text-[10.5px]">
            {shortDate(day)}
          </text>
        ) : null,
      )}
    </svg>
  );
}

/** Apple Screen Time–style 24-hour breakdown for a single clicked day. */
function DayHourlyDrawer(props: {
  day: string;
  row: UnifiedDayRow;
  buckets: ReadonlyArray<readonly [number, number]> | null;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  tip: ShowTip;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  const [, wallSec, agentSec, totalMessages] = props.row;
  const buckets = props.buckets ?? Array.from({ length: 24 }, () => [0, 0] as const);
  const peakHour = buckets.reduce((best, [sec], h) => (sec > buckets[best]![0] ? h : best), 0);
  const peakSec = buckets[peakHour]?.[0] ?? 0;

  const height = 136;
  const topPad = 14;
  const base = height - 22;
  const plotH = base - topPad;
  const maxSec = 3600;
  const gap = 5;
  const barW = width > 0 ? Math.max(4, (width - gap * 23) / 24) : 0;

  return (
    <div className="mt-3 rounded-xl bg-card px-4 py-3 shadow-[0_0_0_0.5px_var(--rb-hairline-strong),inset_0_0.5px_0_var(--rb-rim)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <span className="text-sm font-semibold text-foreground">
            {weekday(props.day).slice(0, 3)}, {shortDate(props.day)}
          </span>
          <span className="text-xs text-muted-foreground">
            <b className="font-medium text-foreground">{hours(wallSec)}</b>
            {agentSec > wallSec * 1.05 ? <> ({hours(agentSec)} parallel)</> : null}
            <span className="mx-1.5">·</span>
            <b className="font-medium text-foreground">{wholeNumber(totalMessages)}</b> messages
            {peakSec >= 60 ? (
              <>
                <span className="mx-1.5">·</span>
                Peak {hourLabel(peakHour)} ({Math.round(peakSec / 60)}m)
              </>
            ) : null}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button size="icon-xs" variant="ghost" disabled={!props.canPrev} onClick={props.onPrev} aria-label="Previous day">
            <ChevronLeftIcon className="size-3.5" />
          </Button>
          <Button size="icon-xs" variant="ghost" disabled={!props.canNext} onClick={props.onNext} aria-label="Next day">
            <ChevronRightIcon className="size-3.5" />
          </Button>
          <Button size="icon-xs" variant="ghost" className="ml-1" onClick={props.onClose} aria-label="Close hourly breakdown">
            <XIcon className="size-3.5" />
          </Button>
        </div>
      </div>
      <div ref={box} className="relative mt-3" style={{ height }}>
        {width > 0 ? (
          <svg className="absolute inset-0 overflow-visible" width={width} height={height}>
            <defs>
              <linearGradient id="rubato-stats-hourly-bar" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#5fe0d0" />
                <stop offset="1" stopColor="#3f9fd0" />
              </linearGradient>
            </defs>
            <line x1={0} x2={width} y1={topPad + 0.5} y2={topPad + 0.5} stroke="currentColor" strokeOpacity={0.12} strokeDasharray="3 4" />
            <line x1={0} x2={width} y1={topPad + plotH / 2 + 0.5} y2={topPad + plotH / 2 + 0.5} stroke="currentColor" strokeOpacity={0.12} strokeDasharray="3 4" />
            <line x1={0} x2={width} y1={base + 0.5} y2={base + 0.5} className="stroke-border" />
            <text x={width} y={topPad - 3} textAnchor="end" className="fill-muted-foreground/60 text-[10px]">60m</text>
            <text x={width} y={topPad + plotH / 2 - 3} textAnchor="end" className="fill-muted-foreground/60 text-[10px]">30m</text>
            {[6, 12, 18].map((h) => {
              const gx = h * (barW + gap) - gap / 2;
              return <line key={h} x1={gx} x2={gx} y1={topPad} y2={base} stroke="currentColor" strokeOpacity={0.1} strokeDasharray="2 3" />;
            })}
            {buckets.map(([sec, msgs], hour) => {
              const clamped = Math.min(maxSec, sec);
              const barH = clamped > 0 ? Math.max(3, (clamped / maxSec) * plotH) : msgs > 0 ? 3 : 0;
              const x = hour * (barW + gap);
              const mins = Math.round(sec / 60);
              return (
                <g
                  key={hour}
                  onMouseMove={(event) =>
                    props.tip(
                      event,
                      <>
                        {hourLabel(hour)}–{hourLabel((hour + 1) % 24)} · <b>{mins > 0 ? `${mins}m` : sec > 0 ? "<1m" : "0m"}</b>
                        {msgs > 0 ? <> · {wholeNumber(msgs)} messages</> : null}
                      </>,
                    )
                  }
                >
                  <rect x={x} y={topPad} width={barW} height={plotH} fill="transparent" />
                  {barH > 0 ? (
                    <rect
                      x={x}
                      y={base - barH}
                      width={barW}
                      height={barH}
                      rx={Math.min(3, barW / 2)}
                      fill={hour === peakHour && sec > 0 ? "#ffd29a" : "url(#rubato-stats-hourly-bar)"}
                    />
                  ) : null}
                </g>
              );
            })}
            {[0, 6, 12, 18].map((h) => (
              <text
                key={`lbl-${h}`}
                x={h * (barW + gap) + barW / 2}
                y={height - 4}
                textAnchor={h === 0 ? "start" : "middle"}
                className="fill-muted-foreground/70 text-[10.5px]"
              >
                {hourLabel(h)}
              </text>
            ))}
          </svg>
        ) : null}
      </div>
    </div>
  );
}
function heatColor(level: number): string {
  const stops = [
    [44, 58, 92],
    [106, 90, 205],
    [236, 110, 120],
    [255, 184, 107],
  ] as const;
  const t = level * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(t));
  const f = t - i;
  const rgb = stops[i]!.map((value, k) => Math.round(value + (stops[i + 1]![k]! - value) * f));
  return `rgba(${rgb.join(",")},${(0.35 + level * 0.65).toFixed(2)})`;
}

function HourGrid(props: { period: StatsPeriod; width: number; cell: number; tip: ShowTip }) {
  const entered = useEntered();
  const { heat, hourly } = props.period;
  const { cell } = props;
  const labelWidth = 26;
  const gap = 4;
  const top = 74;
  const offset = Math.max(0, (props.width - labelWidth - 24 * cell) / 2);
  const hourMax = Math.max(1, ...hourly);
  const peakHour = hourly.indexOf(hourMax);
  const nonzero = heat.flat().filter(Boolean).toSorted((a, b) => a - b);
  const high = nonzero[Math.floor(nonzero.length * 0.95)] ?? 1;
  const height = top + 7 * cell + 22;
  const x = (hour: number) => offset + labelWidth + hour * cell;
  return (
    <svg className="absolute inset-0 overflow-visible" width={props.width} height={height}>
      {hourly.map((count, hour) => {
        const barHeight = Math.max(1.5, (count / hourMax) * (top - 16));
        return (
          <rect
            key={`h${hour}`}
            x={x(hour) + gap / 2}
            y={entered ? top - 8 - barHeight : top - 8}
            width={cell - gap}
            height={entered ? barHeight : 0}
            rx={2}
            fill={hour === peakHour ? "#ffd29a" : "url(#rubato-stats-hour)"}
            opacity={hour === peakHour ? 1 : 0.75}
            style={{ transition: `y .7s ${EASE} ${hour * 22}ms, height .7s ${EASE} ${hour * 22}ms` }}
            onMouseMove={(event) => props.tip(event, <>{hourLabel(hour)} · <b>{wholeNumber(count)}</b> messages</>)}
          />
        );
      })}
      <defs>
        <linearGradient id="rubato-stats-hour" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffb86b" />
          <stop offset="1" stopColor="#ff7a59" />
        </linearGradient>
      </defs>
      {heat.map((row, day) => (
        <g key={`d${day}`}>
          <text x={offset} y={top + day * cell + cell / 2 + 4} className="fill-muted-foreground/70 text-[10.5px]">
            {WEEKDAYS_MONDAY_FIRST[day]}
          </text>
          {row.map((count, hour) => {
            const level = Math.min(1, count / Math.max(1, high)) ** 1.3;
            return (
              <rect
                key={`c${day}-${hour}`}
                x={x(hour) + gap / 2}
                y={top + day * cell + gap / 2}
                width={cell - gap}
                height={cell - gap}
                rx={3}
                fill={count ? heatColor(level) : "currentColor"}
                fillOpacity={count ? 1 : 0.035}
                style={{
                  transformBox: "fill-box",
                  transformOrigin: "center",
                  transform: entered ? "scale(1)" : "scale(0)",
                  transition: `transform .5s ${EASE} ${(hour + day * 2) * 14 + 120}ms`,
                }}
                onMouseMove={(event) => props.tip(event, <>{WEEKDAYS_MONDAY_FIRST[day]} {hourLabel(hour)} · <b>{wholeNumber(count)}</b> messages</>)}
              />
            );
          })}
        </g>
      ))}
      {[0, 6, 12, 18, 23].map((hour) => (
        <text key={`t${hour}`} x={x(hour) + cell / 2} y={top + 7 * cell + 16} textAnchor="middle" className="fill-muted-foreground/70 text-[10.5px]">
          {hourLabel(hour)}
        </text>
      ))}
    </svg>
  );
}

function rhythmCaption(period: StatsPeriod, mode: RhythmMode): ReactNode {
  if (mode === "day") {
    const { work } = period;
    if (!work.longestDay) return null;
    return (
      <>
        Longest <b className="font-semibold text-foreground">{weekday(work.longestDay.day).slice(0, 3)}, {shortDate(work.longestDay.day)} · {hours(work.longestDay.seconds)}</b>
        <span className="mx-2">·</span>Daily average <b className="font-semibold text-foreground">{hours(work.averageSeconds)}</b>
        <span className="mx-2">·</span>Total <b className="font-semibold text-foreground">{hours(work.seconds)}</b>
      </>
    );
  }
  const peak = period.hourly.indexOf(Math.max(...period.hourly));
  let hottest: [number, number, number] = [0, 0, 0];
  period.heat.forEach((row, day) => row.forEach((count, hour) => { if (count > hottest[0]) hottest = [count, day, hour]; }));
  return (
    <>
      Peak hour <b className="font-semibold text-foreground">{hourLabel(peak)}</b>
      <span className="mx-2">·</span>Hottest slot <b className="font-semibold text-foreground">{WEEKDAYS_MONDAY_FIRST[hottest[1]]} {hourLabel(hottest[2])}</b>
      <span className="mx-2">·</span>After midnight <b className="font-semibold text-foreground">{percent(period.nightShare)}</b>
    </>
  );
}

/* ---------------------------------------------------------------- models */

function Models(props: { period: StatsPeriod; known: KnownModel[]; tip: ShowTip }) {
  const models = mergeModels(props.period.models, props.known);
  const total = models.reduce((sum, model) => sum + model.tokens, 0) || 1;
  const top = models.slice(0, 6);
  const max = top[0]?.tokens ?? 1;
  return (
    <div>
      <Subhead title="Token share" hint="Lighter part is cache" />
      {top.map((model, index) => {
        const color = FAMILY_COLORS[modelFamily(model.id)];
        return (
          <div
            key={model.name}
            className="grid grid-cols-[176px_1fr_96px] items-center gap-3 py-[7px] text-[12.5px]"
            onMouseMove={(event) =>
              props.tip(event, <>{model.name} · cache {percent(model.cacheRead / Math.max(1, model.input))} · {wholeNumber(model.calls)} calls</>)
            }
          >
            <div className="flex min-w-0 items-center gap-2" title={model.name}><Dot color={color} /><span className="truncate">{model.name}</span></div>
            <Bar share={(model.tokens - model.cacheRead) / max} under={model.tokens / max} color={color} delay={0.08 + index * 0.08} />
            <div className="text-right text-muted-foreground">
              <b className="font-semibold text-foreground">{percent(model.tokens / total)}</b> · {compactNumber(model.tokens)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Speed(props: { period: StatsPeriod; known: KnownModel[]; tip: ShowTip }) {
  const entered = useEntered();
  const rows = props.period.speed.toSorted((a, b) => b.score - a.score).slice(0, 6);
  const max = Math.max(100, ...rows.map((row) => row.score)) * 1.04;
  if (!rows.length) return <Subhead title="Speed index" hint="No timed calls in this period" />;
  return (
    <div>
      <Subhead title="Speed index" hint="GPT-5.6 Sol medium = 100" />
      {rows.map((row, index) => {
        const color = FAMILY_COLORS[modelFamily(row.model)];
        const share = (row.score / max) * 100;
        return (
          <div
            key={row.model}
            className="grid grid-cols-[176px_1fr_48px] items-center gap-3 py-[7px] text-[12.5px]"
            onMouseMove={(event) => props.tip(event, <>{modelName(row.model, props.known)} · from {wholeNumber(row.samples)} calls</>)}
          >
            <div className="flex min-w-0 items-center gap-2"><Dot color={color} /><span className="truncate">{modelName(row.model, props.known)}</span></div>
            <div className="relative h-[18px] overflow-hidden rounded-[5px] bg-foreground/[0.03]">
              <div
                className="absolute inset-y-0 left-0 rounded-[5px] opacity-[0.22]"
                style={{ background: color, width: entered ? `${share}%` : 0, transition: `width 1.1s ${EASE} ${0.08 + index * 0.08}s` }}
              />
              <span
                className="absolute top-1/2 -mt-[3.5px] size-[7px] rounded-full"
                style={{
                  color,
                  background: color,
                  boxShadow: "0 0 10px 2px currentColor",
                  ["--to" as string]: `${share}%`,
                  animation: `rubato-stats-run ${(240 / row.score).toFixed(2)}s linear infinite`,
                } as CSSProperties}
              />
              <span className="absolute -inset-y-1 w-px bg-foreground/30" style={{ left: `${(100 / max) * 100}%` }} />
            </div>
            <div className="text-right font-semibold">{row.score}</div>
          </div>
        );
      })}
    </div>
  );
}

function Subhead(props: { title: string; hint?: string }) {
  return (
    <div className="mb-3 flex gap-2 text-xs text-muted-foreground">
      {props.title}
      {props.hint ? <span className="ms-auto text-[11px] text-muted-foreground/70">{props.hint}</span> : null}
    </div>
  );
}

/* -------------------------------------------------------------- thinking */

/** Messages by the thinking level they went out with, as one bar. */
function ThinkingBar(props: { period: StatsPeriod }) {
  const entered = useEntered();
  const levels = LEVEL_ORDER.filter((level) => props.period.levels[level]);
  const total = levels.reduce((sum, level) => sum + (props.period.levels[level] ?? 0), 0);
  if (!total) return <p className="pt-5 text-sm text-muted-foreground">No messages in this period.</p>;
  return (
    <div className="pt-5">
      <div className="flex h-2.5 overflow-hidden rounded-full bg-foreground/[0.06]">
        {levels.map((level, index) => (
          <i
            key={level}
            className="block h-full"
            style={{
              width: entered ? `${((props.period.levels[level] ?? 0) / total) * 100}%` : 0,
              minWidth: entered ? 2 : 0,
              background: LEVEL_COLORS[level],
              transition: `width 1.1s ${EASE} ${0.08 + index * 0.06}s`,
            }}
          />
        ))}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-[11.5px] text-muted-foreground/80">
        {levels.map((level) => (
          <span key={level} className="whitespace-nowrap">
            <b className="font-semibold" style={{ color: LEVEL_COLORS[level] }}>{level}</b> {wholeNumber(props.period.levels[level] ?? 0)}
            <span className="text-muted-foreground/60"> · {percent((props.period.levels[level] ?? 0) / total)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- episodes */

const EPISODE_ICONS: Record<StatsEpisodeKind, LucideIcon> = {
  mind: LightbulbIcon,
  cost: CircleDollarSignIcon,
  swarm: NetworkIcon,
  night: MoonIcon,
  solo: FootprintsIcon,
  outage: UnplugIcon,
  first: SproutIcon,
};

function episodeSource(episode: StatsEpisode, known: KnownModel[]): string {
  const parts = [episode.project];
  if (episode.title) parts.push(episode.title);
  if (episode.kind === "mind") {
    if (typeof episode.facts.model === "string") parts.push(modelName(episode.facts.model, known));
    if (typeof episode.facts.chars === "number") parts.push(`${wholeNumber(episode.facts.chars)} characters`);
  }
  return parts.join(" · ");
}

/** Moments from the period, newest first, one row each: when, what happened, and its number. */
function Episodes(props: { episodes: ReadonlyArray<StatsEpisode>; known: KnownModel[]; group: EpisodeGroup | "All" }) {
  const shown = props.episodes.filter((episode) => props.group === "All" || EPISODE_KINDS[episode.kind].group === props.group);
  if (!shown.length) return <p className="pt-5 text-sm text-muted-foreground">No episodes in this period yet.</p>;
  return (
    <div>
      {shown.map((episode, index) => {
        const kind = EPISODE_KINDS[episode.kind];
        const Icon = EPISODE_ICONS[episode.kind];
        return (
          <div
            key={episode.id}
            className="grid grid-cols-[92px_28px_minmax(0,1fr)_140px] items-start gap-[18px] border-b-[0.5px] border-(--rb-hairline) py-5 last:border-0"
            style={{ animation: `rubato-stats-rise .7s ${EASE} ${index * 0.06}s both` }}
          >
            <div className="pt-0.5 text-xs leading-snug text-muted-foreground">
              {shortDate(episode.at)}
              <small className="block text-[11px] text-muted-foreground/60">
                {weekday(episode.at.slice(0, 10)).slice(0, 3)} · {clock(episode.at)}
              </small>
            </div>
            {/* The kind's series color on a bare glyph; no tinted box. */}
            <div className="grid h-7 place-items-center" style={{ color: kind.color }}>
              <Icon aria-hidden className="size-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                {kind.group}
                {episode.storyState === "writing" ? (
                  <span className="text-muted-foreground/60" style={{ animation: "rubato-stats-breathe 1.8s ease-in-out infinite" }}>
                    · summarizing…
                  </span>
                ) : null}
              </div>
              <div className="mt-1 text-[17px] font-bold leading-snug tracking-[-0.3px]">{episode.headline}</div>
              <p className="mt-1.5 max-w-[660px] text-[13.2px] leading-[1.7] text-foreground/75">{episode.story}</p>
              <div className="mt-2 truncate text-[11.5px] text-muted-foreground/60">{episodeSource(episode, props.known)}</div>
            </div>
            <div className="text-right leading-none" style={{ color: kind.color }}>
              <span className="text-[34px] font-extrabold tracking-[-1.2px]">{episodeNumber(episode)}</span>
              <small className="mt-1.5 block text-[11px] font-semibold tracking-normal text-muted-foreground">{kind.unit(episode.value)}</small>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------ projects & team */

function Projects(props: { period: StatsPeriod; known: KnownModel[]; tip: ShowTip }) {
  const projects = props.period.projects.slice(0, 6);
  const max = projects[0]?.turns ?? 1;
  return (
    <div>
      <Subhead title="Projects" hint="By messages" />
      {projects.map((project, index) => (
        <div
          key={project.path ?? project.name}
          className="grid grid-cols-[minmax(0,140px)_minmax(3rem,1fr)_max-content_minmax(0,176px)] items-center gap-3 border-b-[0.5px] border-(--rb-hairline) py-2 text-[12.5px] last:border-0"
          onMouseMove={(event) => props.tip(event, <>{project.path ?? project.name} · {project.sessions} sessions · {compactNumber(project.tokens)} tokens</>)}
        >
          <div className="truncate font-semibold">{project.name}</div>
          <Bar share={project.turns / max} color="linear-gradient(90deg,#6aa7ff,#3fcfb8)" delay={0.08 + index * 0.08} />
          <div className="text-right font-semibold">{wholeNumber(project.turns)}</div>
          <div className="flex min-w-0 items-center justify-end gap-1.5 text-[11px] text-muted-foreground">
            {project.topModel ? <><Dot color={FAMILY_COLORS[modelFamily(project.topModel)]} /><span className="truncate">{modelName(project.topModel, props.known)}</span></> : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function Delegation(props: { period: StatsPeriod; known: KnownModel[] }) {
  const { delegation } = props.period;
  const merged = new Map<string, { id: string; count: number }>();
  for (const row of delegation.models) {
    const name = modelName(row.model, props.known);
    const held = merged.get(name) ?? { id: row.model, count: 0 };
    held.count += row.count;
    merged.set(name, held);
  }
  const rows = [...merged.entries()].toSorted((a, b) => b[1].count - a[1].count).slice(0, 4);
  const max = rows[0]?.[1].count ?? 1;
  return (
    <div>
      <div className="flex items-baseline gap-9">
        <div className="text-[30px] font-bold tracking-tight">
          <Counter value={delegation.agents} />
          <small className="mt-0.5 block text-[11.5px] font-medium tracking-normal text-muted-foreground">subagents started</small>
        </div>
        <div className="text-[30px] font-bold tracking-tight">
          <Counter value={delegation.teams} />
          <small className="mt-0.5 block text-[11.5px] font-medium tracking-normal text-muted-foreground">teams formed</small>
        </div>
      </div>
      {rows.length ? (
        <>
          <div className="mb-1 mt-5 text-xs text-muted-foreground">Handed to most</div>
          {rows.map(([name, row], index) => (
            <div key={name} className="grid grid-cols-[minmax(0,176px)_minmax(3rem,1fr)_max-content] items-center gap-3 py-[6px] text-[12.5px]">
              <div className="flex min-w-0 items-center gap-2"><Dot color={FAMILY_COLORS[modelFamily(row.id)]} /><span className="truncate">{name}</span></div>
              <Bar share={row.count / max} color={FAMILY_COLORS[modelFamily(row.id)]} delay={0.08 + index * 0.08} />
              <div className="text-right font-semibold">{row.count}</div>
            </div>
          ))}
        </>
      ) : null}
    </div>
  );
}

/** All, then only the groups the period has episodes in. */
function EpisodeFilter(props: { episodes: ReadonlyArray<StatsEpisode>; value: EpisodeGroup | "All"; onChange: (next: EpisodeGroup | "All") => void }) {
  const present = EPISODE_GROUPS.filter((group) => props.episodes.some((episode) => EPISODE_KINDS[episode.kind].group === group));
  if (present.length < 2) return null;
  const value = props.value === "All" || present.includes(props.value) ? props.value : "All";
  return (
    <ToggleGroup
      aria-label="Episode kind"
      variant="segmented"
      value={[value]}
      onValueChange={(next) => {
        const picked = next[0] as EpisodeGroup | "All" | undefined;
        if (picked) props.onChange(picked);
      }}
    >
      <Toggle value="All">All</Toggle>
      {present.map((group) => (
        <Toggle key={group} value={group}>
          {group}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

/* ------------------------------------------------------------------ page */

function Columns(props: { children: ReactNode; wide?: boolean }) {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-8 pt-[18px] @min-[900px]/stats:gap-0 @min-[900px]/stats:[&>*+*]:border-s-[0.5px] @min-[900px]/stats:[&>*+*]:border-(--rb-hairline) @min-[900px]/stats:[&>*+*]:ps-8 @min-[900px]/stats:[&>*:first-child]:pe-8",
        props.wide ? "@min-[900px]/stats:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]" : "@min-[900px]/stats:grid-cols-2",
      )}
    >
      {props.children}
    </div>
  );
}

export function RubatoStatsPanel() {
  const [periodName, setPeriodNameState] = useState<StatsPeriodName>(loadStoredPeriod);
  const [offsets, setOffsets] = useState<{ week: number; month: number }>({ week: 0, month: 0 });
  const [episodesCollapsed, setEpisodesCollapsedState] = useState<boolean>(loadEpisodesCollapsed);
  const setPeriodName = useCallback((next: StatsPeriodName) => {
    setPeriodNameState(next);
    try { localStorage.setItem(PERIOD_STORAGE_KEY, next); } catch { /* ignore */ }
  }, []);
  const toggleEpisodesCollapsed = useCallback(() => {
    setEpisodesCollapsedState((prev) => {
      const next = !prev;
      try {
        if (next) localStorage.setItem(EPISODES_COLLAPSED_KEY, "1");
        else localStorage.removeItem(EPISODES_COLLAPSED_KEY);
      } catch { /* ignore */ }
      return next;
    });
  }, []);
  const { answer, error, retry, connected } = useStats({ weekOffset: offsets.week, monthOffset: offsets.month });
  const known = useKnownModels();
  const [mode, setMode] = useState<RhythmMode>("day");
  const [group, setGroup] = useState<EpisodeGroup | "All">("All");
  const [tip, setTip] = useState<TipState | null>(null);
  const showTip = useCallback<ShowTip>((event, content) => setTip({ x: event.clientX, y: event.clientY, content }), []);
  const stats = answer?.status === "ready" ? answer : null;
  const period = stats?.periods[periodName] ?? null;
  const items = useMemo(() => (period ? highlights(period, known) : []), [period, known]);
  const activeOffset = periodName === "week" ? offsets.week : periodName === "month" ? offsets.month : 0;
  const rangeLabel = period?.startDay && period?.endDay ? `${shortDate(period.startDay)} – ${shortDate(period.endDay)}` : null;
  const canShiftPrev = periodName !== "all" && Boolean(stats?.firstDay && period?.startDay && period.startDay > stats.firstDay);
  const canShiftNext = periodName !== "all" && activeOffset > 0;
  const shiftPeriod = (delta: number) => {
    if (periodName !== "week" && periodName !== "month") return;
    setOffsets((prev) => ({
      ...prev,
      [periodName]: Math.max(0, prev[periodName] + delta),
    }));
  };

  return (
    <div className="rubato-stats min-h-0 flex-1 overflow-y-auto" data-rubato-stats="" onMouseLeave={() => setTip(null)}>
      <style>{KEYFRAMES}</style>
      <div className="@container/stats mx-auto w-full max-w-[1120px] px-8 pb-16 max-sm:px-4" onMouseMove={(event) => { if (!(event.target as Element).closest("rect,i,[class*='grid-cols']")) setTip(null); }}>
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 bg-background/85 pb-3 pt-5 backdrop-blur-md">
          <div className="text-[12.5px] text-muted-foreground">
            {stats && periodName === "all" && stats.firstDay
              ? `Since ${shortDate(stats.firstDay)} · from your local session logs`
              : rangeLabel
                ? `${rangeLabel} · from your local session logs`
                : `${PERIODS.find((p) => p.value === periodName)!.caption} · from your local session logs`}
            {stats?.refreshing ? <span className="ms-2 text-muted-foreground/60">Updating…</span> : null}
          </div>
          <div className="ms-auto flex items-center gap-2">
            {periodName !== "all" ? (
              <div
                role="group"
                aria-label="Period"
                data-rubato-period-stepper=""
                className="inline-flex items-center gap-0.5 rounded-lg bg-input/40 p-0.5 text-xs"
              >
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={!canShiftPrev}
                  onClick={() => shiftPeriod(1)}
                  aria-label="Previous period"
                >
                  <ChevronLeftIcon className="size-3.5" />
                </Button>
                {rangeLabel ? (
                  <span className="px-2 text-xs font-medium tabular-nums text-foreground">{rangeLabel}</span>
                ) : null}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={!canShiftNext}
                  onClick={() => shiftPeriod(-1)}
                  aria-label="Next period"
                >
                  <ChevronRightIcon className="size-3.5" />
                </Button>
              </div>
            ) : null}
            <ToggleGroup
              aria-label="Stats period"
              variant="segmented"
              value={[periodName]}
              onValueChange={(next) => {
                const value = next[0] as StatsPeriodName | undefined;
                if (value) setPeriodName(value);
              }}
            >
              {PERIODS.map((option) => (
                <Toggle key={option.value} value={option.value}>
                  {option.label}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
        </div>

        {!connected ? (
          <p role="status" className="mt-10 text-sm text-muted-foreground">
            {isLocalEnvironmentDisabled()
              ? "To see stats from this computer, enable the local environment in Settings → Connections & Devices."
              : "Connecting to environment…"}
          </p>
        ) : error ? (
          <div role="alert" className="mt-4 flex items-center gap-2 text-sm text-destructive-foreground">
            {error}
            <Button size="sm" variant="outline" onClick={retry}>Retry</Button>
          </div>
        ) : null}
        {connected && !error && (answer?.status === "scanning" || !answer) ? <Scanning progress={answer?.status === "scanning" ? answer.progress : null} /> : null}

        {stats && !stats.firstDay ? <NoHistory /> : null}

        {stats && stats.firstDay && period ? (
          <>
            <Strip period={period} />
            <Ticker items={items} />

            <Section
              title="Rhythm"
              caption={rhythmCaption(period, mode)}
              delay={0.2}
              aside={
                <ToggleGroup
                  aria-label="Rhythm view"
                  variant="segmented"
                  value={[mode]}
                  onValueChange={(next) => {
                    const value = next[0] as RhythmMode | undefined;
                    if (value) setMode(value);
                  }}
                >
                  <Toggle value="day">By day</Toggle>
                  <Toggle value="hour">By hour</Toggle>
                </ToggleGroup>
              }
            >
              <StreakRow stats={stats} period={period} tip={showTip} />
              <Rhythm period={period} mode={mode} tip={showTip} />
            </Section>

            <Section
              title="Episodes"
              caption="Moments worth retelling from this period"
              delay={0.23}
              aside={
                <div className="flex items-center gap-2">
                  {!episodesCollapsed ? (
                    <EpisodeFilter episodes={period.episodes} value={group} onChange={setGroup} />
                  ) : null}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={toggleEpisodesCollapsed}
                    aria-expanded={!episodesCollapsed}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    {episodesCollapsed ? <ChevronRightIcon className="size-3.5" /> : <ChevronDownIcon className="size-3.5" />}
                    <span>{episodesCollapsed ? "Expand" : "Collapse"}</span>
                    {episodesCollapsed && period.episodes.length > 0 ? (
                      <span className="ms-0.5 text-[11px] text-muted-foreground tabular-nums">{period.episodes.length}</span>
                    ) : null}
                  </Button>
                </div>
              }
            >
              {!episodesCollapsed ? <Episodes episodes={period.episodes} known={known} group={group} /> : null}
            </Section>

            <Section title="Models" caption="Who you worked with, and how fast they were" delay={0.26}>
              <TokenLead period={period} />
              <Columns>
                <Models period={period} known={known} tip={showTip} />
                <Speed period={period} known={known} tip={showTip} />
              </Columns>
            </Section>

            <Section title="Thinking" caption="The thinking level each message went out with" delay={0.32}>
              <ThinkingBar period={period} />
            </Section>

            <Section title="Projects and delegation" delay={0.38}>
              <Columns wide>
                <Projects period={period} known={known} tip={showTip} />
                <Delegation period={period} known={known} />
              </Columns>
            </Section>
          </>
        ) : null}
      </div>
      {tip ? <StatsTip tip={tip} /> : null}
    </div>
  );
}

/** A machine with no session logs yet: say where the numbers will come from. */
function NoHistory() {
  return (
    <div className="mx-auto mt-24 max-w-md text-center" style={{ animation: `rubato-stats-rise .8s ${EASE} both` }}>
      <div className="text-sm font-medium">Nothing to count yet</div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
        Stats reads the session logs Rubato keeps on this computer. Start a conversation, and your sessions, rhythm,
        models and episodes fill in here.
      </p>
    </div>
  );
}

function Scanning(props: { progress: { done: number; total: number } | null }) {
  const share = props.progress && props.progress.total ? props.progress.done / props.progress.total : 0;
  return (
    <div className="mx-auto mt-24 max-w-sm text-center">
      <div className="text-sm font-medium">Reading your session logs</div>
      <div className="mt-1 text-xs text-muted-foreground">
        {props.progress?.total ? `${wholeNumber(props.progress.done)} of ${wholeNumber(props.progress.total)} files` : "Starting…"} · only the first visit takes this long
      </div>
      <div className="mt-4 h-1 overflow-hidden rounded bg-foreground/[0.06]">
        <div className="h-full bg-primary" style={{ width: `${share * 100}%`, transition: "width .3s" }} />
      </div>
    </div>
  );
}
