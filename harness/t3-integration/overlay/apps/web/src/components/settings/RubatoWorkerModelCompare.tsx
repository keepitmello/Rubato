import { useMemo, useState } from "react";
import { iconForProviderModel } from "../chat/rubatoModelIcons";

interface ModelBenchmark {
  readonly match: string;
  readonly label: string;
  readonly family: "claude" | "codex" | "gemini" | "xai";
  /** OSWorld 2.1 offline partial (%) */
  readonly osworld: number | null;
  /** Output throughput (tok/s) */
  readonly speed: number | null;
  /** Standard input / output price per 1M tokens (USD) */
  readonly inputPrice: number;
  readonly outputPrice: number;
}

type SortKey = "name" | "osworld" | "speed" | "price";
type SortDir = "asc" | "desc";

const DEFAULT_DIR: Readonly<Record<SortKey, SortDir>> = {
  name: "asc",
  osworld: "desc",
  speed: "desc",
  price: "asc",
};

const MODEL_BENCHMARKS: readonly ModelBenchmark[] = [
  { match: "claude-haiku-5-5", label: "Claude Haiku 5.5", family: "claude", osworld: 72.4, speed: 258, inputPrice: 0.1, outputPrice: 0.5 },
  { match: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", family: "claude", osworld: 83.9, speed: 154, inputPrice: 2, outputPrice: 10 },
  { match: "claude-opus-5-5", label: "Claude Opus 5.5", family: "claude", osworld: 87.2, speed: 117, inputPrice: 4, outputPrice: 20 },
  { match: "gpt-6-luna", label: "GPT-6 Luna", family: "codex", osworld: 48.9, speed: null, inputPrice: 0.1, outputPrice: 0.5 },
  { match: "gpt-6.2-sol", label: "GPT-6.2 Sol", family: "codex", osworld: null, speed: null, inputPrice: 2, outputPrice: 10 },
  { match: "gpt-6.2-astra", label: "GPT-6.2 Astra", family: "codex", osworld: null, speed: null, inputPrice: 8, outputPrice: 40 },
  { match: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", family: "gemini", osworld: 77.6, speed: 177, inputPrice: 1.5, outputPrice: 7.5 },
  { match: "gemini-4-neon", label: "Gemini 4 Neon", family: "gemini", osworld: null, speed: 85, inputPrice: 3, outputPrice: 15 },
  { match: "gemini-4-argon", label: "Gemini 4 Argon", family: "gemini", osworld: 74.7, speed: 78, inputPrice: 4, outputPrice: 20 },
  { match: "grok-4.7", label: "Grok 4.7", family: "xai", osworld: null, speed: 77, inputPrice: 2, outputPrice: 6 },
];

const FAMILY_COLOR: Readonly<Record<ModelBenchmark["family"], { fill: string; stroke: string }>> = {
  claude: { fill: "rgba(232,155,109,0.28)", stroke: "#e89b6d" },
  codex: { fill: "rgba(52,211,153,0.24)", stroke: "#34d399" },
  gemini: { fill: "rgba(96,165,250,0.28)", stroke: "#60a5fa" },
  xai: { fill: "rgba(212,212,216,0.22)", stroke: "#d4d4d8" },
};

function formatPrice(value: number) {
  return value < 1 ? `$${value.toFixed(2)}` : Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

function logX(inputPrice: number) {
  const minLog = Math.log10(0.08);
  const maxLog = Math.log10(10);
  const ratio = (Math.log10(Math.max(0.08, inputPrice)) - minLog) / (maxLog - minLog);
  return 72 + ratio * 560;
}

function scoreY(osworld: number) {
  const clamped = Math.max(45, Math.min(92, osworld));
  const ratio = (clamped - 45) / (92 - 45);
  return 148 - ratio * 124;
}

function speedRadius(speed: number | null) {
  if (!speed) return 8;
  return Math.max(7.5, Math.min(14.5, 6 + (speed / 260) * 8.5));
}

function compareNullable(a: number | null, b: number | null, dir: SortDir) {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === "asc" ? a - b : b - a;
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
  const [sortKey, setSortKey] = useState<SortKey>("osworld");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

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
      const hit = connectedModels.find(
        (m) => !m.slug.endsWith("-sub") && !m.slug.endsWith("-sub2") && m.slug.toLowerCase().includes(bench.match),
      );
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
      if (sortKey === "osworld") {
        return compareNullable(a.bench.osworld, b.bench.osworld, sortDir) || a.bench.inputPrice - b.bench.inputPrice;
      }
      if (sortKey === "speed") {
        return compareNullable(a.bench.speed, b.bench.speed, sortDir) || compareNullable(a.bench.osworld, b.bench.osworld, "desc");
      }
      const priceDiff = sortDir === "asc"
        ? a.bench.inputPrice - b.bench.inputPrice || a.bench.outputPrice - b.bench.outputPrice
        : b.bench.inputPrice - a.bench.inputPrice || b.bench.outputPrice - a.bench.outputPrice;
      return priceDiff || compareNullable(a.bench.osworld, b.bench.osworld, "desc");
    });
    return copy;
  }, [rows, sortKey, sortDir]);

  const plotted = useMemo(() => rows.filter((r) => r.bench.osworld !== null), [rows]);

  if (rows.length === 0) return null;

  const sortHeader = (key: SortKey, label: string) => {
    const active = sortKey === key;
    return (
      <button
        type="button"
        onClick={() => toggleSort(key)}
        className={`inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground ${active ? "text-foreground" : "text-muted-foreground"}`}
      >
        <span>{label}</span>
        <span className="text-[10px] opacity-80">{active ? (sortDir === "desc" ? "↓" : "↑") : "↕"}</span>
      </button>
    );
  };

  return (
    <div className="mt-2 overflow-hidden rounded-xl border border-border/70 bg-card/50">
      {plotted.length >= 2 ? (
        <div className="border-b border-border/60 px-4 pt-3 pb-2">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
            <span>가성비 맵 — 왼쪽이 싸고 위쪽이 정확함 (원 크기 = 속도)</span>
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-[#e89b6d]" />
                Claude
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-[#34d399]" />
                Codex
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-[#60a5fa]" />
                Gemini
              </span>
            </div>
          </div>

          <svg viewBox="0 0 680 176" className="block h-[176px] w-full">
            <rect
              x="70"
              y="18"
              width="335"
              height="88"
              rx="10"
              fill="rgba(52,211,153,0.06)"
              stroke="rgba(52,211,153,0.22)"
              strokeDasharray="4 4"
            />
            <text x="82" y="34" fill="#6ee7b7" fontSize="10.5" fontWeight="600">
              가성비 구간
            </text>

            {[90, 75, 60, 45].map((tick) => {
              const y = scoreY(tick);
              return (
                <g key={tick}>
                  <line x1="60" y1={y} x2="650" y2={y} stroke="currentColor" strokeOpacity="0.08" />
                  <text x="52" y={y + 3.5} textAnchor="end" fill="currentColor" fillOpacity="0.45" fontSize="10">
                    {tick}%
                  </text>
                </g>
              );
            })}

            {[
              { price: 0.1, label: "$0.10" },
              { price: 1.5, label: "$1.50" },
              { price: 2, label: "$2" },
              { price: 4, label: "$4" },
              { price: 8, label: "$8" },
            ].map((tick) => (
              <text
                key={tick.label}
                x={logX(tick.price)}
                y="168"
                textAnchor="middle"
                fill="currentColor"
                fillOpacity="0.45"
                fontSize="10"
              >
                {tick.label}
              </text>
            ))}

            {plotted.map(({ bench }) => {
              const cx = logX(bench.inputPrice);
              const cy = scoreY(bench.osworld!);
              const r = speedRadius(bench.speed);
              const colors = FAMILY_COLOR[bench.family];
              const alignLeft = bench.match === "gemini-4-hydrogen" || cx > 540;
              const tx = alignLeft ? cx - r - 6 : cx + r + 6;
              const anchor = alignLeft ? "end" : "start";
              return (
                <g key={bench.match}>
                  <circle cx={cx} cy={cy} r={r} fill={colors.fill} stroke={colors.stroke} strokeWidth="1.8" />
                  <text
                    x={tx}
                    y={cy - 1}
                    textAnchor={anchor}
                    fill="currentColor"
                    fillOpacity="0.92"
                    fontSize="10.5"
                    fontWeight="600"
                  >
                    {bench.label.replace(/^(Claude|Gemini 4) /, "")}
                  </text>
                  <text
                    x={tx}
                    y={cy + 11}
                    textAnchor={anchor}
                    fill="currentColor"
                    fillOpacity="0.55"
                    fontSize="9.5"
                  >
                    {bench.osworld}%{bench.speed ? ` · ${bench.speed} t/s` : ""}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      ) : null}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border/60 text-[11px]">
              <th className="px-3.5 py-2 font-medium">{sortHeader("name", "모델")}</th>
              <th className="px-3.5 py-2 font-medium">{sortHeader("osworld", "정확도 (OSWorld)")}</th>
              <th className="px-3.5 py-2 font-medium">{sortHeader("speed", "속도 (tok/s)")}</th>
              <th className="px-3.5 py-2 font-medium">{sortHeader("price", "단가 (1M 입/출)")}</th>
            </tr>
          </thead>
          <tbody>
            {sortedRows.map(({ slug, name, bench }) => (
              <tr key={bench.match} className="border-b border-border/40 last:border-b-0">
                <td className="px-3.5 py-2 font-medium text-foreground">
                  <span className="inline-flex items-center gap-2">
                    <ModelIcon slug={slug} />
                    <span>{name}</span>
                  </span>
                </td>
                <td className="w-36 px-3.5 py-2 tabular-nums">
                  {bench.osworld !== null ? (
                    <div>
                      <div className="mb-1 text-[11px] text-foreground">{bench.osworld}%</div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/60">
                        <div
                          className="h-full rounded-full bg-emerald-400/85"
                          style={{ width: `${Math.min(100, Math.round((bench.osworld / 92) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="w-32 px-3.5 py-2 tabular-nums">
                  {bench.speed !== null ? (
                    <div>
                      <div className="mb-1 text-[11px] text-foreground">{bench.speed} t/s</div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/60">
                        <div
                          className="h-full rounded-full bg-sky-400/85"
                          style={{ width: `${Math.min(100, Math.round((bench.speed / 260) * 100))}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-3.5 py-2 tabular-nums text-foreground">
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
