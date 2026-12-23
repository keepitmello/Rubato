import { expect, it } from "vite-plus/test";
import type { CompanionTimelineDay, CompanionTimelineTick } from "./rubatoCompanionTimeline.ts";
import { companionWelcome, companionDayKey, companionDayLabel, companionRailNeighbor, companionRailTicks } from "./rubatoCompanionTimelineUi.ts";

const now = new Date(2026, 11, 23, 0, 30).getTime();
const dayKey = companionDayKey(now);
const at = new Date(now).toISOString();
const tick = (i: number, event = false): CompanionTimelineTick => ({
  entryId: String(i), messageId: String(i), role: "user", createdAt: at, preview: String(i),
  ...(event ? { event: { id: String(i), kind: "user", title: "Lunch", summary: "Meeting", startedAt: at, updatedAt: at } } : {}),
});

it("keeps one day compact and quiet, retaining adjacent landmarks and every possible active match", () => {
  const ticks = Array.from({ length: 120 }, (_, i) => tick(i, i === 1 || i === 2 || i === 118));
  const marks = companionRailTicks(ticks, [], null);
  expect(marks).toHaveLength(24);
  expect(marks.filter((mark) => mark.accent).map((mark) => mark.tick.entryId)).toEqual(["1", "2", "118"]);
  const matches = ticks.map((item) => ({ ...item, dayKey }));
  for (const match of matches) {
    const hit = companionRailTicks(ticks, matches, match.entryId).find((mark) => mark.active);
    expect(hit?.tick.entryId).toBe(match.entryId);
    expect(hit?.match).toBe(match);
  }
  expect(companionRailTicks(ticks.slice(0, 7), [], null).filter((mark) => mark.accent)).toHaveLength(1);
  expect(companionRailTicks([], [], null)).toEqual([]);
});

it("keeps arrow and badge destinations distinct across gaps, with local calendar labels", () => {
  const days: CompanionTimelineDay[] = [17, 19, 22, 23].map((day, i) => ({
    dayKey: `2026-12-${day}`, firstAt: at, lastAt: at, turnCount: 3, eventCount: 0, matchCount: i === 1 ? 2 : 0,
  }));
  expect(companionRailNeighbor(days, dayKey, -1)).toEqual({ adjacent: days[2], badge: days[1] });
  expect(companionRailNeighbor(days, dayKey, 1)).toEqual({ adjacent: null, badge: null });
  expect(companionRailNeighbor(days, days[0]!.dayKey, 1).badge).toBe(days[1]);
  expect(days.map((day) => companionDayLabel(day.dayKey, "ko", now))).toEqual(["12/17", "12/19", "어제", "오늘"]);
  expect(companionDayLabel("2026-12-22", "en", now)).toBe("Yesterday");
});

it("keeps Segno chip-free, stops waking with the first bubble and leaves added companions alone", () => {
  const profile = { remaining: 7 };
  expect(companionWelcome("segno", profile, true)).toEqual({ onboarding: null, waking: true });
  expect(companionWelcome("segno", profile, true, 1).waking).toBe(false);
  expect(companionWelcome("segno", profile).waking).toBe(false);
  expect(companionWelcome("other", profile, true)).toEqual({ onboarding: profile, waking: false });
});
