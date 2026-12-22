// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { CompanionTimeline, CompanionTimelineMatch } from "@t3tools/shared/rubatoCompanionTimeline";
import { companionRailTicks } from "@t3tools/shared/rubatoCompanionTimelineUi";
import { RAIL_WIDTH, ROOM_LEFT, ROOM_SIDE, roomLayout } from "./roomLayout";
import { roomItems, type RoomMessageInput } from "./roomModel";
import { matchingBubbles, matchPieces, nextHit, oldestRoomDay, previewOffsets, PREVIEW_HEIGHT, railLayout, targetIndex, tickAt } from "./roomTimelineModel";
import { useRoomJump, useRoomTimeline, type RoomTimeline } from "./useRoomTimeline";

const post = vi.hoisted(() => vi.fn());
vi.mock("./rubatoHttp", () => ({ postRubato: post }));
vi.mock("./copy", () => ({ copy: {} }));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
const days = [1, 2, 4, 5, 8, 9, 11].map(d => {
  const dayKey = `2026-12-${String(d).padStart(2, "0")}`;
  const firstAt = dayKey + "T09:00:00.000Z";
  return { dayKey, firstAt, lastAt: firstAt, turnCount: 1, eventCount: 0, matchCount: 0 };
});
const hits: CompanionTimelineMatch[] = days.map(({ dayKey, firstAt }, index) => ({
  dayKey, entryId: `m${index}`, messageId: `m${index}`, createdAt: firstAt, preview: "회의",
}));
const messages: RoomMessageInput[] = hits.map(hit => ({ id: hit.messageId, createdAt: hit.createdAt, text: hit.preview,
  role: "user", streaming: false }));

describe("phone timeline geometry", () => {
  it("keeps the compact pitch, fits a keyboard and clamps a scrub on either end", () => {
    const { height, pitch, strip } = railLayout(24, 600);
    expect(height).toBe(240);
    expect(pitch).toBe(7.5);
    expect(railLayout(5, 600).pitch).toBe(pitch);
    expect(railLayout(24, 178).height).toBe(178);
    expect([-10, 0, pitch, strip + 50].map(y => tickAt(y, 24, pitch))).toEqual([0, 0, 1, 23]);
    for (const width of [312, 360, 402, 680]) {
      expect(ROOM_LEFT - RAIL_WIDTH).toBeGreaterThanOrEqual(8);
      expect(ROOM_LEFT + roomLayout(width, 1.8, 0, false).blockWidth + ROOM_SIDE).toBeLessThanOrEqual(width);
    }
  });
  it("opens space at the thumb without covering multi-line rows or moving them into neighbours", () => {
    const frames = [0, 40, 210, 270].map((top, i) => ({ top, bottom: [36, 205, 265, 310][i]!, id: `${i}` }));
    for (let center = 0; center < 330; center += 7.5) {
      const shifts = previewOffsets(frames, center);
      let previous = -Infinity;
      for (const { top, bottom, id } of frames) {
        const shift = shifts.get(id)!;
        expect(top + shift).toBeGreaterThan(previous);
        expect(bottom + shift <= center - PREVIEW_HEIGHT / 2 || top + shift >= center + PREVIEW_HEIGHT / 2).toBe(true);
        previous = bottom + shift;
      }
    }
  });
});

describe("timeline navigation", () => {
  it("opens three active days, extends to the chosen day and retains older pages", () => {
    expect(oldestRoomDay(days, 1, null)).toBe(days[4]);
    expect(oldestRoomDay(days, 1, days[2]!.dayKey)).toBe(days[2]);
    expect(oldestRoomDay(days, 2, days[6]!.dayKey)).toBe(days[1]);
    expect(oldestRoomDay([], 1, null)).toBeUndefined();
  });
  it("finds the actual split reply paragraph in the inverted feed and escapes literal punctuation", () => {
    const rows = roomItems([{ ...messages[0]!, role: "assistant", text: "First.\n\nMeeting (A+B)." }], []).reverse();
    expect(rows[targetIndex(rows, "m0", "(a+b)")]?.id).toBe("m0#1");
    expect([...matchingBubbles(rows, new Set(["m0"]), "(a+b)")]).toEqual(["m0#1"]);
    expect(rows[targetIndex(rows, "m0", "")]?.id).toBe("m0");
    expect(targetIndex(rows, "unloaded", "")).toBe(-1);
    expect(matchPieces("회의 (A+B). (a+b)", "(a+b)")).toEqual(["회의 ", "(A+B)", ". ", "(a+b)", ""]);
    expect(nextHit(hits, "m0", -1)).toBe(hits.at(-1));
    expect(nextHit(hits, "m6", 1)).toBe(hits[0]);
  });
  it("keeps the selected match even on a day with hundreds of bubbles", () => {
    const ticks = Array.from({ length: 301 }, (_, i) => ({ ...hits[0]!, entryId: `${i}`, role: "assistant" as const }));
    const marks = companionRailTicks(ticks, [ticks[245]!], "245");
    expect(marks.length).toBe(24);
    expect(marks.find(mark => mark.active)?.tick.entryId).toBe("245");
  });
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); post.mockReset(); });
it("loads the opening range and jumps to a distant search hit without visiting intermediate days", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const through = vi.fn(async (_entry: string) => true);
  const root = createRoot(document.createElement("div"));
  let timeline!: RoomTimeline;
  let feed = messages.slice(-1);
  function Probe() {
    timeline = useRoomTimeline({ environmentId: "mac" as EnvironmentId, threadId: "room" as ThreadId,
      visible: true, pages: 1, messages: feed, hasEarlier: true, loading: false, loadThrough: through });
    return null;
  }
  post.mockImplementation(async (_env, _route, _action, { dayKey, query }): Promise<CompanionTimeline> => {
    const tick = hits.find(m => m.dayKey === dayKey) ?? hits.at(-1)!;
    return { dayKey: tick.dayKey, days, ticks: [{ ...tick, role: "assistant" }], matches: query ? [hits[0]!, hits[5]!] : [] };
  });
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(through).toHaveBeenCalledExactlyOnceWith("m4");
    feed = messages.slice(4);
    await act(async () => root.render(createElement(Probe)));
    await act(async () => timeline.changeText("회의"));
    await act(async () => { await vi.advanceTimersByTimeAsync(180); });
    expect(timeline.destination?.entryId).toBe("m0");
    expect(through.mock.calls).toEqual([["m4"], ["m0"]]);
    expect(timeline.active).toBe(0);
    feed = messages;
    await act(async () => root.render(createElement(Probe)));
    await act(async () => timeline.step(-1));
    expect(timeline.destination?.entryId).toBe("m5");
    expect(through).toHaveBeenCalledTimes(2);
    await act(async () => timeline.changeText(""));
    expect(timeline.matches).toEqual([]);
    expect(timeline.destination).toBeNull();
    await act(async () => timeline.flip(hits[2]!.dayKey, false));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(timeline.destination?.entryId).toBe("m2");
  } finally {
    await act(async () => root.unmount());
  }
});

it("mounts an estimated list window for an unmeasured destination and cancels retries on manual scroll", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const rows = roomItems(messages, []).reverse();
  const scrollToIndex = vi.fn(), scrollToOffset = vi.fn();
  const list = { current: { scrollToIndex, scrollToOffset } } as unknown as Parameters<typeof useRoomJump>[2];
  const target = { query: "회의", destination: hits[0] } as unknown as RoomTimeline;
  const root = createRoot(document.createElement("div"));
  let retry!: ReturnType<typeof useRoomJump>;
  function Probe({ canceled }: { canceled: boolean }) {
    retry = useRoomJump(canceled ? { ...target, destination: null } : target, rows, list, 190, 80);
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe, { canceled: false })));
    await vi.advanceTimersByTimeAsync(40);
    const index = rows.findIndex(item => item.id === "m0");
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ index, viewPosition: 0.5, viewOffset: -55 }));
    retry({ index, averageItemLength: 65 });
    await vi.advanceTimersByTimeAsync(100);
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 65 * index, animated: false });
    expect(scrollToIndex).toHaveBeenCalledTimes(2);
    retry({ index, averageItemLength: 65 });
    await act(async () => root.render(createElement(Probe, { canceled: true })));
    await vi.advanceTimersByTimeAsync(100);
    expect(scrollToIndex).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});
