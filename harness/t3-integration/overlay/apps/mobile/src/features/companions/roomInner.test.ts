import { describe, expect, it } from "vite-plus/test";

import { innerBlocks, innerTimeRange, roomSpans, spanDuration, spanSummaryParts, toolDisplayName, toolDuration, toolRowDisplay, wakeLabel } from "./roomInner";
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
    expect(parts).toHaveLength(7);
    expect(parts.slice(0, 4)).toEqual(["sleep", "wake", "recall", "heartbeat"].map((kind) => `${wakeLabel(kind, true)} 1`));
    expect(parts[4]).toContain("14");
    expect(parts[5]).toContain("14");
    expect(parts[6]).toBe("28분");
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
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBeTruthy();
    expect(parts[1]).toBe(`${wakeLabel("schedule", false)} 1`);
    expect(parts[2]).toContain("1");
    expect(parts[3]).toContain("1");
    expect(parts[4]).toContain("2");
    expect(parts[5]).toBe("41s");
  });

  it("returns empty for an idle empty span, and Working now for a live empty span", () => {
    expect(spanSummaryParts(null, { live: false, isKorean: true })).toEqual([]);
    const liveEmpty = spanSummaryParts(null, { live: true, isKorean: true });
    expect(liveEmpty).toHaveLength(1);
    expect(liveEmpty[0]).toBeTruthy();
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

describe("the sheet's tool rows", () => {
  const tool = (name: string, summary: string, input = "", at = 0, done?: number) =>
    ({ kind: "tool", id: name, name, summary, input, at, ...(done === undefined ? {} : { done }) }) as const;

  it("reads a call as a quiet verb, what it worked on and where", () => {
    expect(toolRowDisplay(tool("read", "/Users/wy/.claude/segno/memory/work/project-ops.md"), true)).toEqual({
      icon: "doc.text",
      verb: "읽기",
      primary: "project-ops.md",
      secondary: "segno/memory/work",
    });
    expect(toolRowDisplay(tool("Run mcp_rubato-tools_edit", "notes/q.md"), false)).toEqual({
      icon: "pencil",
      verb: "Edit",
      primary: "q.md",
      secondary: "notes",
    });
    expect(toolRowDisplay(tool("bash", "스킬 폴더 확인", JSON.stringify({ command: "ls -la ~/.agents\nwc -l", description: "스킬 폴더 확인" })), true)).toEqual({
      icon: "terminal",
      verb: "터미널",
      primary: "스킬 폴더 확인",
      secondary: "ls -la ~/.agents",
    });
    expect(toolRowDisplay(tool("bash", "ls", JSON.stringify({ command: "ls" })), true)).toEqual({ icon: "terminal", verb: "터미널", primary: "ls" });
    expect(toolRowDisplay(tool("companion_commit", ""), true)).toEqual({ icon: "git.commit", verb: "", primary: "기록" });
    expect(toolRowDisplay(tool("odd_tool", "thing"), false)).toEqual({ icon: "wrench.and.screwdriver", verb: "odd tool", primary: "thing" });
    expect(toolRowDisplay(tool("memory_search", "auth"), true)).toEqual({ icon: "magnifyingglass", verb: "메모리 검색", primary: "auth" });
    expect(toolRowDisplay(tool("memory_search", "auth"), false)).toEqual({ icon: "magnifyingglass", verb: "Search memory", primary: "auth" });
    expect(toolRowDisplay(tool("eval", ""), false)).toEqual({ icon: "terminal", verb: "", primary: "Run code" });
  });

  it("says how long a call took in tenths, seconds, then minutes", () => {
    expect(toolDuration(40, true)).toBe("0.1초");
    expect(toolDuration(240, false)).toBe("0.2s");
    expect(toolDuration(12_400, true)).toBe("12초");
    expect(toolDuration(185_000, false)).toBe("3m");
  });

  it("groups calls in a row into one card and keeps thoughts between them", () => {
    const blocks = innerBlocks([
      { kind: "thinking", text: "현황부터", at: 1 },
      tool("read", "a.md", "", 2, 3),
      tool("bash", "ls", "", 4, 9),
      { kind: "thinking", text: "리드를 띄우자", at: 10 },
      tool("reply", "응", "", 11),
    ]);
    expect(blocks.map((block) => (block.kind === "tools" ? block.items.length : block.item.kind))).toEqual(["thinking", 2, "thinking", 1]);
    expect(innerTimeRange([tool("read", "a.md", "", 2, 30), { kind: "text", text: "x", at: 12 }])).toEqual({ from: 2, to: 30 });
    expect(innerTimeRange([])).toBeNull();
  });
});
