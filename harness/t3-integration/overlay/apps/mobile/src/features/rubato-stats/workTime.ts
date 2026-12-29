import type { EnvironmentId } from "@t3tools/contracts";
import { pairedEnvironmentIds, postRubato } from "../companions/rubatoHttp";

type Interval = [number, number];
export type Day = [string, number];
interface Summary {
  readonly daily: Day[];
  readonly timeZone: string;
}

export async function collectWorkTime(signal: AbortSignal) {
  const ids = [...new Set(pairedEnvironmentIds())];
  const results = await Promise.allSettled(
    ids.map(async (id: EnvironmentId) => {
      const { intervals } = await postRubato<{ intervals: Interval[] }>(
        id,
        "/rubato/stats",
        "work-intervals",
        {},
        {
          signal,
          timeoutMs: 30_000,
          waitForConnectionMs: 5_000,
        },
      );
      if (
        !Array.isArray(intervals) ||
        !intervals.every(
          (pair) =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            pair.every(Number.isSafeInteger) &&
            pair[0] >= 0 &&
            pair[1] > pair[0],
        )
      )
        throw new Error("Invalid intervals");
      return { id, intervals };
    }),
  );
  const available = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  // Only anonymous start/end pairs travel to the collecting device. If it disconnected,
  // another responding device can still merge the complete set of successful reads.
  const devices = available.map(({ intervals }) => intervals);
  for (const { id } of available) {
    if (signal.aborted) break;
    const summary = await postRubato<Summary>(
      id,
      "/rubato/stats",
      "work-time",
      { devices },
      { signal },
    ).catch(() => null);
    if (
      Array.isArray(summary?.daily) &&
      summary.daily.length &&
      summary.daily.every(
        (row) =>
          Array.isArray(row) &&
          /^\d{4}-\d{2}-\d{2}$/.test(row[0]) &&
          Number.isFinite(row[1]) &&
          row[1] >= 0,
      )
    ) {
      return { ...summary, partial: available.length !== ids.length };
    }
  }
  return null;
}

export function workPeriod(days: Day[], span: 7 | 30 | null, offset: number) {
  const end = span ? days.length - offset * span : days.length;
  const start = span
    ? Math.max(0, end - span)
    : Math.max(
        0,
        days.findIndex(([, seconds]) => seconds > 0),
      );
  const rows = days.slice(start, end);
  const total = rows.reduce((sum, [, seconds]) => sum + seconds, 0);
  // Long histories use equal-width calendar buckets; the list retains exact daily values.
  const width = Math.ceil(rows.length / 30);
  const bars: number[] = [];
  rows.forEach(([, seconds], index) => {
    const i = Math.floor(index / width);
    bars[i] = (bars[i] ?? 0) + seconds;
  });
  return { rows, bars, total, previous: start > 0 };
}
