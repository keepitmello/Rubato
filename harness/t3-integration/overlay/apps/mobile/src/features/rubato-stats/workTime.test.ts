import { expect, it, vi } from "vite-plus/test";
import { collectWorkTime, workPeriod } from "./workTime";

const post = vi.hoisted(() => vi.fn());
vi.mock("../companions/rubatoHttp", () => ({
  pairedEnvironmentIds: () => ["a", "b"],
  postRubato: post,
}));

it("uses only successful device exports and recovers on retry", async () => {
  const available = { intervals: [[100, 900]] };
  const summary = { daily: [["2026-12-01", 0.8]], timeZone: "UTC" };
  post
    .mockResolvedValueOnce(available)
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(summary);
  const signal = new AbortController().signal;
  expect(await collectWorkTime(signal)).toEqual({ ...summary, partial: true });
  expect(post.mock.calls[2]?.[3]).toEqual({ devices: [available.intervals] });
  post
    .mockResolvedValueOnce(available)
    .mockResolvedValueOnce(available)
    .mockResolvedValueOnce(summary);
  expect(await collectWorkTime(signal)).toEqual({ ...summary, partial: false });
  post.mockRejectedValue(new Error());
  expect(await collectWorkTime(signal)).toBeNull();
});

it("uses calendar windows, retaining exact totals in a long history", () => {
  const days = Array.from({ length: 40 }, (_, i): [string, number] => [String(i), i]);
  expect(workPeriod(days, 7, 0).rows).toEqual(days.slice(-7));
  expect(workPeriod(days, 30, 1).rows).toEqual(days.slice(0, 10));
  expect(workPeriod(days, null, 0).bars.reduce((n, v) => n + v, 0)).toBe(780);
});
