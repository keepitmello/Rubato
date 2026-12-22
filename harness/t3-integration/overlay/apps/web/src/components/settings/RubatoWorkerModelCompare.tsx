import { useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { iconForProviderModel } from "../chat/rubatoModelIcons";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export type ModelFamily = "claude" | "codex" | "gemini" | "deepseek" | "xai" | "glm";

export interface ModelBenchmark {
  readonly match: string;
  /** Optional regex override when substring matching would collide (e.g. glm-5.3 vs glm-5.3-flash). */
  readonly matchPattern?: RegExp;
  readonly label: string;
  readonly family: ModelFamily;
  /** Artificial Analysis Intelligence Index v5.0.2 at the primary recommended effort. */
  readonly intelligence: number | null;
  /** Effort label for the primary intelligence score (e.g. "High", "Max"). */
  readonly intelligenceEffort: "High" | "Max" | null;
  /** Secondary reference effort score (e.g. Max or Med) shown subtly in the cell. */
  readonly intelligenceAlt: { readonly effort: "Max" | "Med"; readonly score: number } | null;
  /** OSWorld 2.1 offline partial (%). */
  readonly osworld: number | null;
  /** Output throughput (tok/s). */
  readonly speed: number | null;
  /** Standard input / output price per 1M tokens (USD). */
  readonly inputPrice: number;
  readonly outputPrice: number;
  /** Short tag for newly released models awaiting full AA indexing. */
  readonly releaseTag?: string;
}

type SortKey = "name" | "intelligence" | "osworld" | "speed" | "price";
type SortDir = "asc" | "desc";
type ChartMetric = "intelligence" | "osworld";

const DEFAULT_DIR: Readonly<Record<SortKey, SortDir>> = {
  name: "asc",
  intelligence: "desc",
  osworld: "desc",
  speed: "desc",
  price: "asc",
};

/** Verified 2026-12-15 benchmark data (AA Intelligence Index v5.0.2 & OSWorld 2.1). */
export const MODEL_BENCHMARKS: readonly ModelBenchmark[] = [
  {
    match: "claude-fable-5-2",
    label: "Claude Fable 5.2",
    family: "claude",
    intelligence: 62,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Max", score: 65 },
    osworld: 89.3,
    speed: 108,
    inputPrice: 8,
    outputPrice: 40,
  },
  {
    match: "claude-opus-5-6",
    label: "Claude Opus 5.6",
    family: "claude",
    intelligence: null,
    intelligenceEffort: null,
    intelligenceAlt: null,
    osworld: null,
    speed: null,
    inputPrice: 4,
    outputPrice: 20,
    releaseTag: "1221",
  },
  {
    match: "claude-sonnet-5-6",
    label: "Claude Sonnet 5.6",
    family: "claude",
    intelligence: null,
    intelligenceEffort: null,
    intelligenceAlt: null,
    osworld: null,
    speed: null,
    inputPrice: 2,
    outputPrice: 10,
    releaseTag: "1221",
  },
  {
    match: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    family: "claude",
    intelligence: 30,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Max", score: 37 },
    osworld: 72.4,
    speed: 254,
    inputPrice: 0.1,
    outputPrice: 0.5,
  },
  {
    match: "gpt-6.3-astra",
    matchPattern: /gpt-6[.-]3-astra/i,
    label: "GPT-6.3 Astra",
    family: "codex",
    intelligence: 61,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Max", score: 64 },
    osworld: null,
    speed: 60,
    inputPrice: 8,
    outputPrice: 40,
  },
  {
    match: "gpt-6.2-sol",
    matchPattern: /gpt-6[.-]2-sol/i,
    label: "GPT-6.2 Sol",
    family: "codex",
    intelligence: 55,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Max", score: 57 },
    osworld: 75.5,
    speed: 65,
    inputPrice: 2,
    outputPrice: 10,
  },
  {
    match: "gpt-6.1-sol",
    matchPattern: /gpt-6[.-]1-sol/i,
    label: "GPT-6.1 Sol",
    family: "codex",
    intelligence: 50,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Max", score: 55 },
    osworld: null,
    speed: 48,
    inputPrice: 2,
    outputPrice: 10,
  },
  {
    match: "gpt-6-luna",
    label: "GPT-6 Luna",
    family: "codex",
    intelligence: 21,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Max", score: 28 },
    osworld: 48.9,
    speed: 150,
    inputPrice: 0.1,
    outputPrice: 0.5,
  },
  {
    match: "gemini-4-neon",
    label: "Gemini 4 Neon",
    family: "gemini",
    intelligence: 60,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Med", score: 55 },
    osworld: 76.6,
    speed: 129,
    inputPrice: 3,
    outputPrice: 15,
  },
  {
    match: "gemini-4-carbon",
    label: "Gemini 4 Carbon",
    family: "gemini",
    intelligence: 60,
    intelligenceEffort: "High",
    intelligenceAlt: null,
    osworld: 81.5,
    speed: 80,
    inputPrice: 4,
    outputPrice: 20,
  },
  {
    match: "gemini-helium",
    label: "Gemini Helium",
    family: "gemini",
    // AA Intelligence Index v5.1 (2026-12-19): High 50, Med 40, XHigh 55; OSWorld not yet indexed.
    intelligence: 50,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Med", score: 40 },
    osworld: null,
    speed: 251,
    inputPrice: 1.5,
    outputPrice: 7.5,
    releaseTag: "1218",
  },
  {
    match: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    family: "gemini",
    intelligence: 51,
    intelligenceEffort: "High",
    intelligenceAlt: { effort: "Med", score: 41 },
    osworld: 77.6,
    speed: 195,
    inputPrice: 1.5,
    outputPrice: 7.5,
  },
  {
    match: "deepseek-v4.1-flash",
    matchPattern: /deepseek-v4[.-]1-flash/i,
    label: "DeepSeek V4.1-Flash",
    family: "deepseek",
    intelligence: null,
    intelligenceEffort: null,
    intelligenceAlt: null,
    osworld: 83.3,
    speed: null,
    inputPrice: 0.15,
    outputPrice: 0.6,
    releaseTag: "1214",
  },
  {
    match: "grok-4.7",
    matchPattern: /grok-4[.-]7/i,
    label: "Grok 4.7",
    family: "xai",
    intelligence: 35,
    intelligenceEffort: "High",
    intelligenceAlt: null,
    osworld: null,
    speed: 92,
    inputPrice: 2,
    outputPrice: 6,
  },
  {
    match: "glm-5.3",
    matchPattern: /glm-5[.-]3(?!-flash)/i,
    label: "GLM-5.3",
    family: "glm",
    intelligence: 32,
    intelligenceEffort: "Max",
    intelligenceAlt: null,
    osworld: null,
    speed: 81,
    inputPrice: 1.4,
    outputPrice: 4.4,
  },
];

// Families read apart by theme role (plus the legend and the labels), so every theme in
// light and dark keeps the same contrast.
const FAMILY_MARK: Readonly<Record<ModelFamily, string>> = {
  claude: "fill-foreground/20 stroke-foreground",
  codex: "fill-success/20 stroke-success",
  gemini: "fill-info/20 stroke-info",
  deepseek: "fill-primary/20 stroke-primary",
  xai: "fill-muted-foreground/25 stroke-muted-foreground",
  glm: "fill-muted-foreground/15 stroke-foreground/60",
};

const LEGEND: ReadonlyArray<{ readonly family: ModelFamily; readonly label: string }> = [
  { family: "claude", label: "Claude" },
  { family: "codex", label: "Codex" },
  { family: "gemini", label: "Gemini" },
  { family: "deepseek", label: "DeepSeek" },
  { family: "xai", label: "xAI" },
  { family: "glm", label: "GLM" },
];

const SORT_COLUMNS: ReadonlyArray<{ readonly key: SortKey; readonly label: string }> = [
  { key: "name", label: "Model" },
  { key: "intelligence", label: "Intelligence (AA)" },
  { key: "osworld", label: "OSWorld" },
  { key: "speed", label: "Speed (tok/s)" },
  { key: "price", label: "Price (1M in/out)" },
];

function formatPrice(value: number) {
  return value < 1 ? `$${value.toFixed(2)}` : Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

function logX(inputPrice: number) {
  const minLog = Math.log10(0.08);
  const maxLog = Math.log10(10);
  const ratio = (Math.log10(Math.max(0.08, inputPrice)) - minLog) / (maxLog - minLog);
  return 72 + ratio * 560;
}

function intelligenceY(score: number) {
  const clamped = Math.max(18, Math.min(66, score));
  const ratio = (clamped - 18) / (66 - 18);
  return 216 - ratio * 188;
}

function osworldY(osworld: number) {
  const clamped = Math.max(45, Math.min(92, osworld));
  const ratio = (clamped - 45) / (92 - 45);
  return 216 - ratio * 188;
}

interface PlacedLabel {
  readonly key: string;
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly tx: number;
  readonly ty: number;
  readonly anchor: "start" | "end" | "middle";
  readonly text: string;
  readonly family: ModelFamily;
  readonly needsLeader: boolean;
  readonly box: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };
}

function boxesOverlap(
  a: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number },
  b: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number },
  padX = 5,
  padY = 3,
): boolean {
  return !(a.x2 + padX <= b.x1 || b.x2 + padX <= a.x1 || a.y2 + padY <= b.y1 || b.y2 + padY <= a.y1);
}

function placeChartLabels(
  points: ReadonlyArray<{
    readonly key: string;
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly text: string;
    readonly family: ModelFamily;
  }>,
): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  // Sort by x desc, y asc so crowded right-edge frontier points claim clean slots first.
  const ordered = [...points].sort((a, b) => b.cx - a.cx || a.cy - b.cy);
  const labelH = 14;
  const minX = 58;
  const maxX = 670;
  const minY = 14;
  const maxY = 224;

  const circleBoxes = points.map((p) => ({
    x1: p.cx - p.r - 2,
    y1: p.cy - p.r - 2,
    x2: p.cx + p.r + 2,
    y2: p.cy + p.r + 2,
    key: p.key,
  }));

  for (const p of ordered) {
    const labelW = Math.ceil(p.text.length * 6.1) + 6;
    const preferLeft = p.cx > 470;
    const sides: ReadonlyArray<"start" | "end"> = preferLeft ? ["end", "start"] : ["start", "end"];
    const dySteps = [0, -15, 15, -28, 28, -42, 42, -56, 56];

    const candidates: Array<{ tx: number; ty: number; anchor: "start" | "end" | "middle"; dx: number; dy: number }> = [];
    for (const dy of dySteps) {
      for (const anchor of sides) {
        const offset = p.r + (dy === 0 ? 6 : 10);
        const tx = anchor === "start" ? p.cx + offset : p.cx - offset;
        const ty = p.cy + dy;
        candidates.push({ tx, ty, anchor, dx: tx - p.cx, dy });
      }
    }
    // Also allow centered directly above/below as fallback.
    for (const dy of [-p.r - 9, p.r + 14, -p.r - 24, p.r + 28]) {
      candidates.push({ tx: p.cx, ty: p.cy + dy, anchor: "middle", dx: 0, dy });
    }

    let best: PlacedLabel | null = null;
    let bestPenalty = Number.POSITIVE_INFINITY;

    for (const cand of candidates) {
      const x1 =
        cand.anchor === "start"
          ? cand.tx
          : cand.anchor === "end"
            ? cand.tx - labelW
            : cand.tx - labelW / 2;
      const x2 = x1 + labelW;
      const y1 = cand.ty - labelH / 2;
      const y2 = cand.ty + labelH / 2;

      if (x1 < minX || x2 > maxX || y1 < minY || y2 > maxY) continue;
      const box = { x1, y1, x2, y2 };

      let overlaps = 0;
      for (const other of placed) {
        if (boxesOverlap(box, other.box, 5, 3)) overlaps += 1000;
      }
      for (const cb of circleBoxes) {
        if (boxesOverlap(box, cb, 2, 2)) overlaps += 250;
      }

      const dist = Math.hypot(cand.dx, cand.dy);
      const penalty = overlaps + dist * 0.4 + Math.abs(cand.dy) * 0.8;
      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        best = {
          key: p.key,
          cx: p.cx,
          cy: p.cy,
          r: p.r,
          tx: cand.tx,
          ty: cand.ty,
          anchor: cand.anchor,
          text: p.text,
          family: p.family,
          needsLeader: Math.abs(cand.dy) >= 12 || dist > p.r + 14,
          box,
        };
        if (overlaps === 0 && Math.abs(cand.dy) === 0) break;
      }
    }

    if (best) {
      placed.push(best);
    } else {
      const tx = preferLeft ? p.cx - p.r - 6 : p.cx + p.r + 6;
      const anchor = preferLeft ? "end" : "start";
      const x1 = anchor === "start" ? tx : tx - labelW;
      placed.push({
        key: p.key,
        cx: p.cx,
        cy: p.cy,
        r: p.r,
        tx,
        ty: p.cy,
        anchor,
        text: p.text,
        family: p.family,
        needsLeader: false,
        box: { x1, y1: p.cy - labelH / 2, x2: x1 + labelW, y2: p.cy + labelH / 2 },
      });
    }
  }

  return placed;
}

function speedRadius(speed: number | null) {
  if (!speed) return 8;
  return Math.max(7.5, Math.min(14, 6 + (speed / 260) * 8));
}

function compareNullable(a: number | null, b: number | null, dir: SortDir) {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === "asc" ? a - b : b - a;
}

function matchesBenchmark(slug: string, bench: ModelBenchmark): boolean {
  if (slug.endsWith("-sub") || slug.endsWith("-sub2")) return false;
  if (bench.matchPattern) return bench.matchPattern.test(slug);
  return slug.toLowerCase().includes(bench.match);
}

function shortChartLabel(label: string): string {
  return label
    .replace(/^(Claude|Gemini 4) /, "")
    .replace(/^DeepSeek /, "DS ");
}

function FamilySwatch({ family }: { readonly family: ModelFamily }) {
  return (
    <svg viewBox="0 0 8 8" className="size-2 shrink-0" aria-hidden>
      <circle cx="4" cy="4" r="3.25" strokeWidth="1.5" className={FAMILY_MARK[family]} />
    </svg>
  );
}

function ModelIcon({ slug }: { readonly slug: string }) {
  const Icon = iconForProviderModel("rubato-pi" as never, { slug });
  return Icon ? <Icon className="size-3.5 shrink-0" aria-hidden /> : null;
}

export function RubatoWorkerModelCompare({
  connectedModels,
}: {
  readonly connectedModels: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
}) {
  const [sortKey, setSortKey] = useState<SortKey>("intelligence");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [chartMetric, setChartMetric] = useState<ChartMetric>("intelligence");

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(DEFAULT_DIR[key]);
    }
  };

  const rows = useMemo(() => {
    const matched: Array<{ slug: string; name: string; bench: ModelBenchmark }> = [];
    const seen = new Set<string>();
    for (const bench of MODEL_BENCHMARKS) {
      const hit = connectedModels.find((m) => matchesBenchmark(m.slug, bench));
      if (hit && !seen.has(bench.match)) {
        seen.add(bench.match);
        matched.push({ slug: hit.slug, name: hit.name, bench });
      }
    }
    return matched;
  }, [connectedModels]);

  const sortedRows = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      if (sortKey === "name") {
        const cmp = a.name.localeCompare(b.name);
        return sortDir === "asc" ? cmp : -cmp;
      }
      if (sortKey === "intelligence") {
        return (
          compareNullable(a.bench.intelligence, b.bench.intelligence, sortDir) ||
          compareNullable(a.bench.osworld, b.bench.osworld, "desc") ||
          a.bench.inputPrice - b.bench.inputPrice
        );
      }
      if (sortKey === "osworld") {
        return (
          compareNullable(a.bench.osworld, b.bench.osworld, sortDir) ||
          compareNullable(a.bench.intelligence, b.bench.intelligence, "desc") ||
          a.bench.inputPrice - b.bench.inputPrice
        );
      }
      if (sortKey === "speed") {
        return (
          compareNullable(a.bench.speed, b.bench.speed, sortDir) ||
          compareNullable(a.bench.intelligence, b.bench.intelligence, "desc")
        );
      }
      const priceDiff =
        sortDir === "asc"
          ? a.bench.inputPrice - b.bench.inputPrice || a.bench.outputPrice - b.bench.outputPrice
          : b.bench.inputPrice - a.bench.inputPrice || b.bench.outputPrice - a.bench.outputPrice;
      return priceDiff || compareNullable(a.bench.intelligence, b.bench.intelligence, "desc");
    });
    return copy;
  }, [rows, sortKey, sortDir]);

  const plotted = useMemo(() => {
    const scoreOf = (bench: ModelBenchmark) =>
      chartMetric === "intelligence" ? bench.intelligence : bench.osworld;
    return rows.filter((r) => scoreOf(r.bench) !== null);
  }, [rows, chartMetric]);

  const activeLegend = useMemo(() => {
    const families = new Set(plotted.map((p) => p.bench.family));
    return LEGEND.filter((entry) => families.has(entry.family));
  }, [plotted]);

  if (rows.length === 0) return null;

  const sortHeader = (key: SortKey, label: string) => {
    const active = sortKey === key;
    return (
      <button
        type="button"
        onClick={() => toggleSort(key)}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 rounded-sm transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        <span>{label}</span>
        <span aria-hidden className="text-[10px] text-muted-foreground">
          {active ? (sortDir === "desc" ? "↓" : "↑") : "↕"}
        </span>
      </button>
    );
  };

  const yFor = (bench: ModelBenchmark) =>
    chartMetric === "intelligence" ? intelligenceY(bench.intelligence!) : osworldY(bench.osworld!);

  const yTicks = chartMetric === "intelligence" ? [65, 50, 35, 20] : [90, 75, 60, 45];

  return (
    <div className="overflow-hidden" data-rubato-model-compare="">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-[0.5px] border-(--rb-hairline) px-4 py-2.5">
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium text-foreground">Model benchmarks (2026-12-15)</div>
          <div className="text-[11px] text-muted-foreground">
            AA Intelligence Index v5.0.2 at recommended High effort (GLM Max) and OSWorld 2.1.
          </div>
        </div>
        <ToggleGroup
          aria-label="Chart metric"
          variant="segmented"
          value={[chartMetric]}
          onValueChange={(next) => {
            const picked = (next as string[]).find((v) => v !== chartMetric);
            if (picked === "intelligence" || picked === "osworld") setChartMetric(picked);
          }}
        >
          <Toggle value="intelligence" className="px-2.5 text-[11px]">
            Intelligence (AA)
          </Toggle>
          <Toggle value="osworld" className="px-2.5 text-[11px]">
            OSWorld
          </Toggle>
        </ToggleGroup>
      </div>

      {plotted.length >= 2 ? (
        <div className="border-b-[0.5px] border-(--rb-hairline) px-4 pt-2.5 pb-2">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span>
              {chartMetric === "intelligence"
                ? "Value map: cheaper to the left, stronger higher up (circle size = speed)"
                : "Value map: cheaper to the left, more accurate higher up (circle size = speed)"}
            </span>
            <div className="flex flex-wrap items-center gap-3" translate="no">
              {activeLegend.map((entry) => (
                <span key={entry.family} className="inline-flex items-center gap-1.5">
                  <FamilySwatch family={entry.family} />
                  {entry.label}
                </span>
              ))}
            </div>
          </div>

          {/* The map keeps a readable size and scrolls sideways in a narrow window. */}
          <div className="overflow-x-auto">
            <svg viewBox="0 0 680 250" className="block h-[250px] w-full min-w-[560px] text-foreground">
              <rect
                x="70"
                y="20"
                width="365"
                height="112"
                rx="10"
                className="fill-foreground/[0.03] stroke-foreground/20"
                strokeDasharray="4 4"
              />
              <text x="82" y="36" className="fill-muted-foreground" fontSize="10.5" fontWeight="600">
                Value zone
              </text>

              {yTicks.map((tick) => {
                const y = chartMetric === "intelligence" ? intelligenceY(tick) : osworldY(tick);
                return (
                  <g key={tick}>
                    <line x1="60" y1={y} x2="660" y2={y} stroke="currentColor" strokeOpacity="0.08" />
                    <text x="52" y={y + 3.5} textAnchor="end" fill="currentColor" fillOpacity="0.45" fontSize="10">
                      {chartMetric === "intelligence" ? tick : `${tick}%`}
                    </text>
                  </g>
                );
              })}

              {[
                { price: 0.1, label: "$0.10" },
                { price: 0.5, label: "$0.50" },
                { price: 1.5, label: "$1.50" },
                { price: 2, label: "$2" },
                { price: 4, label: "$4" },
                { price: 8, label: "$8" },
              ].map((tick) => (
                <text
                  key={tick.label}
                  x={logX(tick.price)}
                  y="240"
                  textAnchor="middle"
                  fill="currentColor"
                  fillOpacity="0.45"
                  fontSize="10"
                >
                  {tick.label}
                </text>
              ))}

              {placeChartLabels(
                plotted.map(({ bench }) => ({
                  key: bench.match,
                  cx: logX(bench.inputPrice),
                  cy: yFor(bench),
                  r: speedRadius(bench.speed),
                  text:
                    chartMetric === "intelligence"
                      ? `${shortChartLabel(bench.label)} · ${bench.intelligence}`
                      : `${shortChartLabel(bench.label)} · ${bench.osworld}%`,
                  family: bench.family,
                })),
              ).map((item) => {
                const leaderEndX =
                  item.anchor === "start" ? item.tx - 2 : item.anchor === "end" ? item.tx + 2 : item.tx;
                return (
                  <g key={item.key}>
                    {item.needsLeader ? (
                      <line
                        x1={item.cx}
                        y1={item.cy}
                        x2={leaderEndX}
                        y2={item.ty}
                        stroke="currentColor"
                        strokeOpacity="0.28"
                        strokeWidth="0.9"
                      />
                    ) : null}
                    <circle cx={item.cx} cy={item.cy} r={item.r} strokeWidth="1.8" className={FAMILY_MARK[item.family]} />
                    <text
                      data-point-label={item.key}
                      x={item.tx}
                      y={item.ty + 3.5}
                      textAnchor={item.anchor}
                      fill="currentColor"
                      fillOpacity="0.9"
                      fontSize="10"
                      fontWeight="600"
                    >
                      {item.text}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>
      ) : null}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b-[0.5px] border-(--rb-hairline) text-[11px]">
              {SORT_COLUMNS.map((column) => (
                <th
                  key={column.key}
                  aria-sort={sortKey === column.key ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                  className="px-3 py-2 font-medium first:ps-4 last:pe-4"
                >
                  {sortHeader(column.key, column.label)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map(({ slug, name, bench }) => (
              <tr key={bench.match} className="border-b-[0.5px] border-(--rb-hairline) last:border-b-0">
                <td className="py-2 ps-4 pe-3 font-medium text-foreground">
                  <span className="inline-flex items-center gap-2" translate="no">
                    <ModelIcon slug={slug} />
                    <span>{name}</span>
                  </span>
                </td>
                <td className="w-36 px-3 py-2 tabular-nums">
                  {bench.intelligence !== null ? (
                    <div>
                      <div className="mb-1 flex items-baseline justify-between gap-1 text-[11px]">
                        <span className="text-foreground">
                          {bench.intelligence}
                          {bench.intelligenceEffort ? (
                            <span className="ms-1 text-[10px] text-muted-foreground">
                              {bench.intelligenceEffort}
                            </span>
                          ) : null}
                        </span>
                        {bench.intelligenceAlt ? (
                          <span className="text-[10px] text-muted-foreground">
                            {bench.intelligenceAlt.effort} {bench.intelligenceAlt.score}
                          </span>
                        ) : null}
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-foreground/75"
                          style={{ width: `${Math.min(100, Math.round((bench.intelligence / 66) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">
                      {bench.releaseTag ? `— (${bench.releaseTag})` : "—"}
                    </span>
                  )}
                </td>
                <td className="w-32 px-3 py-2 tabular-nums">
                  {bench.osworld !== null ? (
                    <div>
                      <div className="mb-1 text-[11px] text-foreground">{bench.osworld}%</div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-foreground/60"
                          style={{ width: `${Math.min(100, Math.round((bench.osworld / 92) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="w-28 px-3 py-2 tabular-nums">
                  {bench.speed !== null ? (
                    <div>
                      <div className="mb-1 text-[11px] text-foreground">{bench.speed} t/s</div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-muted-foreground/60"
                          style={{ width: `${Math.min(100, Math.round((bench.speed / 260) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="py-2 ps-3 pe-4 tabular-nums text-foreground">
                  {formatPrice(bench.inputPrice)} / {formatPrice(bench.outputPrice)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
