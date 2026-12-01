import { describe, expect, it } from "vite-plus/test";

import { roomSpans, spanDuration, spanSummaryParts, toolDisplayName } from "./roomInner";
import type { RoomItem } from "./roomModel";

function bubble(overrides: Partial<Extract<RoomItem, { kind: "bubble" }>> & { id: string; side: "me" | "companion"; at: number }): RoomItem {
  return {
    kind: "bubble",
    text: "hello",
    files: "",
    attachments: [],
    pending: null,
    streaming: false,
    groupStart: true,
    groupEnd: true,
    part: 0,
    typedAfter: 0,
    ...overrides,
  };
}

describe("roomSpans", () => {
  it("splits spans at server-backed first bubbles and exposes quiet tail when no reply followed", () => {
    const items: RoomItem[] = [
      bubble({ id: "m1", side: "me", at: 1_000 }),
      bubble({ id: "c1", side: "companion", at: 2_000, part: 0 }),
      bubble({ id: "c1#1", side: "companion", at: 2_000, part: 1 }),
      bubble({ id: "pending-1", side: "me", at: 3_000, pending: { attachments: [] } }),
    ];
    const spans = roomSpans(items, { writing: false, partial: false });
    expect(spans.boundaries).toEqual([1_000, 2_000]);
    expect(spans.after).toBeUndefined();
    expect(spans.before.get("m1")).toEqual({ index: 0, after: null, until: 1_000, placement: "quiet" });
    expect(spans.before.get("c1")).toEqual({ index: 1, after: 1_000, until: 2_000, placement: "attached" });
    expect(spans.before.has("c1#1")).toBe(false);
    expect(spans.before.has("pending-1")).toBe(false);
    expect(spans.tail).toEqual({ index: 2, after: 2_000, until: null, placement: "quiet" });
  });

  it("marks tail as live while the companion is writing and scopes after when history is partial", () => {
    const items: RoomItem[] = [
      bubble({ id: "c1", side: "companion", at: 5_000 }),
    ];
    const spans = roomSpans(items, { writing: true, partial: true });
    expect(spans.after).toBe(5_000);
    expect(spans.before.get("c1")).toEqual({ index: 0, after: 5_000, until: 5_000, placement: "attached" });
    expect(spans.tail).toEqual({ index: 1, after: 5_000, until: null, placement: "live" });
  });

  it("still yields a tail span when the room has no bubbles yet", () => {
    const spans = roomSpans([], { writing: false, partial: false });
    expect(spans.boundaries).toEqual([]);
    expect(spans.tail).toEqual({ index: 0, after: null, until: null, placement: "quiet" });
  });
});

describe("spanSummaryParts", () => {
  it("matches desktop Korean wording for wakes, thoughts, tools, and duration", () => {
    const parts = spanSummaryParts(
      {
        thinking: 10,
        text: 4,
        tools: 14,
        wakes: 4,
        wakeKinds: { sleep: 1, wake: 1, recall: 1, heartbeat: 1 },
        messages: 0,
        from: 0,
        to: 28 * 60_000,
      },
      { live: false, isKorean: true },
    );
    expect(parts).toEqual(["잠들기 1", "다시 시작 1", "떠올리기 1", "하트비트 1", "생각 14", "도구 14", "28분"]);
  });

  it("formats English wording and prepends Working now when live", () => {
    const parts = spanSummaryParts(
      {
        thinking: 1,
        text: 0,
        tools: 2,
        wakes: 1,
        wakeKinds: { schedule: 1 },
        messages: 1,
        from: 10_000,
        to: 51_000,
      },
      { live: true, isKorean: false },
    );
    expect(parts).toEqual(["Working now", "Scheduled task 1", "1 message", "1 thought", "2 tools", "41s"]);
  });

  it("returns empty for an idle empty span, and Working now for a live empty span", () => {
    expect(spanSummaryParts(null, { live: false, isKorean: true })).toEqual([]);
    expect(spanSummaryParts(null, { live: true, isKorean: true })).toEqual(["지금 하는 중"]);
  });
});

describe("spanDuration and toolDisplayName", () => {
  it("formats seconds, minutes, and hours", () => {
    expect(spanDuration(41_000, true)).toBe("41초");
    expect(spanDuration(3 * 60_000, true)).toBe("3분");
    expect(spanDuration(80 * 60_000, true)).toBe("1시간 20분");
    expect(spanDuration(80 * 60_000, false)).toBe("1h 20m");
  });

  it("strips internal MCP tool prefixes", () => {
    expect(toolDisplayName("mcp_rubato-tools_memory_search")).toBe("memory_search");
    expect(toolDisplayName("rubato-tools.bash")).toBe("bash");
  });
});
