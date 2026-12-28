// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { EnvironmentId } from "@t3tools/contracts";
import { useProposals } from "./proposalsStore";
import { useRoomSpanSummaries, RoomInnerSheet, RoomSpanLine } from "./RoomInnerSheet";
import { postRubato } from "./rubatoHttp";
import { describe, expect, it, vi } from "vite-plus/test";

import { innerBlocks, innerTimeRange, roomSpans, spanDuration, spanActivityLabel, toolDisplayName, toolDuration, toolRowDisplay } from "./roomInner";
import { roomItems, type RoomItem } from "./roomModel";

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

  it("does not put the live link outside the status while a call replaces it", () => {
    const items = roomItems([], [{
      id: "call", uuid: "00000000-0000-4000-8000-000000000000", companion: "roo", title: "Roo",
      direction: "outgoing", status: "active", reason: null, createdAt: 1, answeredAt: 2,
      endedAt: null, transcript: [],
    }]);
    expect(roomSpans(items, { writing: true, partial: false }).tail.placement).toBe("quiet");
  });
});

vi.mock("./copy", () => ({ phoneLocale: () => "ko-KR" }));
vi.mock("./rubatoHttp", () => ({ postRubato: vi.fn() }));
vi.mock("../../lib/ToolDetail", () => ({ ToolDetail: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children: ReactNode }) => children,
  Modal: ({ children }: { children: ReactNode }) => children,
  useWindowDimensions: () => ({fontScale: 1}),
  FlatList: ({ data, renderItem, ListEmptyComponent }: { data: unknown[]; renderItem: (entry: {item: unknown; index: number}) => ReactNode; ListEmptyComponent: ReactNode }) =>
    data.length ? data.map((item, index) => createElement("div", {key:index}, renderItem({ item, index }))) : ListEmptyComponent,
  ActivityIndicator: () => null,
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) =>
    createElement("button", { onClick: onPress }, children),
}));

describe("activity disclosure", () => {
  const normal = { thinking: 9, text: 1, tools: 13, wakes: 0, messages: 0, from: 0, to: 392 * 60_000 };
  it("omits missing and subsecond times, and leaves elapsed time to the live status", () => {
    const options = { live: false, isKorean: false };
    const message = { ...normal, messages: 1 };
    expect(spanActivityLabel(null, options)).toBeNull();
    expect(spanActivityLabel(message, options)).toBe("View activity · 6h 32m");
    expect(spanActivityLabel({ ...message, from: null }, options)).toBe("View activity");
    expect(spanActivityLabel({ ...message, to: 999 }, options)).toBe("View activity");
    expect(spanActivityLabel({ ...message, to: 1000 }, options)).toBe("View activity · 1s");
    expect(spanActivityLabel(normal, { ...options, live: true })).toBe("View activity");
  });

  it("hides chat work and passes the tapped background span to the activity sheet", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const root = createRoot(host);
    const place = { index: 1, after: 0, until: normal.to, placement: "attached" } as const;
    const onOpen = vi.fn();
    try {
      act(() => root.render(createElement(RoomSpanLine, { place, summary: normal, onOpen })));
      expect(host.childElementCount).toBe(0);
      const summary = { ...normal, wakes: 1 };
      act(() => root.render(createElement(RoomSpanLine, { place, summary, onOpen })));
      expect(host.textContent).toBe("활동 보기 · 6시간 32분");
      act(() => host.querySelector("button")!.click());
      expect(onOpen).toHaveBeenCalledWith(place, summary);
      vi.mocked(postRubato).mockResolvedValueOnce({ items: [
        { kind: "wake", what: "schedule", text: "", at: 1 },
        { kind: "thinking", text: "Check files", at: 2 },
        { kind: "tool", id: "t", name: "bash", summary: "pwd", input: "", at: 3, done: 4 },
      ] });
      const [selectedPlace, selectedSummary] = onOpen.mock.calls[0]!;
      await act(async () => root.render(createElement(RoomInnerSheet, {
        environmentId: "mac" as EnvironmentId, companionId: "room", visible: true, onClose: vi.fn(),
        selected: { place: selectedPlace, summary: selectedSummary },
      })));
      expect(host.textContent).toContain("예약 작업");
      expect(host.textContent).toContain("Check files");
      expect(host.textContent).toContain("pwd");
      const live = { ...place, until: null, placement: "live" } as const;
      act(() => root.render(createElement(RoomSpanLine, { place: live, summary: null, onOpen })));
      expect(host.textContent).toBe("활동 보기");
      act(() => host.querySelector("button")!.click());
      expect(onOpen).toHaveBeenLastCalledWith(live, null);
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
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

const selected = { place: { index: 0, after: 10, until: null, placement: "live" } as const, summary: null };

it("pauses live item requests offscreen and resumes immediately with the same selection", async () => {
  const post = vi.mocked(postRubato);
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (visible: boolean) => act(async () => root.render(createElement(RoomInnerSheet, {
    environmentId: "mac" as EnvironmentId, companionId: "test", visible, selected, onClose: () => {},
  })));
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  post.mockReset();
  post.mockResolvedValueOnce({ items: [], revision: "rev" }).mockResolvedValue({ unchanged: true, revision: "rev" });
  try {
    await render(true);
    await tick(2500);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]?.[3]).toMatchObject({versioned:true, revision:"rev"});
    await render(false);
    post.mockClear();
    await tick(60_000);
    expect(post).not.toHaveBeenCalled();
    await render(true);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.slice(0, 4)).toEqual(["mac", "/rubato/companion", "inner-items", { companionId: "test", after: 10, versioned: true }]);
    // Background the room with a request in flight. Its stale result must not restart polling.
    let finish!: () => void;
    post.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ items: [] }); }));
    await tick(2500);
    const signal = post.mock.calls[1]?.[4]?.signal;
    await render(false);
    expect(signal?.aborted).toBe(true);
    await act(async () => finish());
    post.mockClear();
    await tick(60_000);
    expect(post).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    post.mockReset();
  }
});

it("reuses span and proposal rows, honors waking on unchanged, and releases images on leave", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const post = vi.mocked(postRubato);
  const root = createRoot(document.createElement("div"));
  let proposals!: ReturnType<typeof useProposals>;
  let spans!: ReturnType<typeof useRoomSpanSummaries>;
  const environmentId = "mac" as EnvironmentId;
  const companionId = "segno";
  function Room() {
    proposals = useProposals(environmentId, companionId, true);
    spans = useRoomSpanSummaries({environmentId, companionId, boundaries: [1], after: undefined, working: true, active: true});
    return null;
  }
  post.mockReset();
  const avatar = {kind: "avatar", createdAt: 1, image: {url: "data:image/png;base64,AAA"}};
  post.mockImplementation(async (_env, _route, action, body) => {
    if (body?.revision) return {unchanged: true, revision: "v1", waking: true};
    if (action === "inner") return {spans: [null], revision: "v1"};
    return {proposals: [{...avatar, id:"1", status:"applied"}, {...avatar, id:"2"}], revision:"v1"};
  });
  try {
    await act(async () => root.render(createElement(Room)));
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    const initial = {rows: proposals.proposals, spans};
    expect(initial.rows[0]).toMatchObject({image:null});
    expect(initial.rows[1]).toMatchObject({image:avatar.image.url});
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(spans).toBe(initial.spans);
    expect(proposals.proposals).toBe(initial.rows);
    expect(proposals.waking).toBe(true);
    expect(post.mock.calls.some(args => args[2] === "inner" && args[3]?.revision === "v1" && args[3]?.versioned)).toBe(true);
    expect(post.mock.calls.findLast(args => args[2] === "proposals")?.[3]).toMatchObject({roomOpen: true, language:"ko", versioned:true, revision:"v1"});
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(Room)));
    expect(post.mock.calls.at(-1)?.[3]?.revision).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    post.mockReset();
  }
});
