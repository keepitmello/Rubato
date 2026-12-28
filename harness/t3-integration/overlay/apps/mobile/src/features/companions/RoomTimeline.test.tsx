// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { CompanionTimelineTick } from "@t3tools/shared/rubatoCompanionTimeline";
import type { FlatList } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { INDEX_FADE_MS, INDEX_LINGER_MS } from "@t3tools/shared/rubatoCompanionTimelineUi";
import { RAIL_WIDTH } from "./roomLayout";
import { RoomFind, RoomRail } from "./RoomTimeline";
import { roomItems, type RoomItem } from "./roomModel";
import { useRoomJump, useRoomTimeline, type RoomTimeline } from "./useRoomTimeline";

const fade = vi.hoisted(() => vi.fn());
const opacity = vi.hoisted(() => ({ set: vi.fn() }));
const editQuery = vi.hoisted(() => ({ change: (_text: string) => {} }));
const request = vi.hoisted(() => vi.fn());
vi.mock("./rubatoHttp", () => ({ postRubato: request }));
const pan = vi.hoisted(() => ({ runOnJS: vi.fn().mockReturnThis(), activeOffsetY: vi.fn().mockReturnThis(),
  failOffsetX: vi.fn().mockReturnThis(), onStart: vi.fn().mockReturnThis(), onUpdate: vi.fn().mockReturnThis(),
  onEnd: vi.fn().mockReturnThis(), onFinalize: vi.fn().mockReturnThis() }));
vi.mock("react-native-gesture-handler", () => ({
  Gesture: { Pan: () => pan, Race: vi.fn(), Tap: () => ({ maxDeltaX: vi.fn().mockReturnThis(),
    maxDeltaY: vi.fn().mockReturnThis(), runOnJS: vi.fn().mockReturnThis(), onEnd: vi.fn() }) },
  GestureDetector: ({ children }: { children: ReactNode }) => <div data-ticks="">{children}</div>,
}));
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args) }));
vi.mock("react-native-reanimated", () => ({
  useSharedValue: () => opacity, withTiming: fade,
  FadeInDown: { duration: vi.fn() }, FadeInUp: { duration: vi.fn() }, useAnimatedStyle: vi.fn(),
  default: { View: ({ children, onLayout, style }: { children: ReactNode; onLayout?: (event: unknown) => void; style?: object | object[] }) => {
    const flat = Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style;
    return <div data-rail={onLayout ? "" : undefined} style={flat} onClick={() => onLayout?.({ nativeEvent: { layout: { height: 480 } } })}>{children}</div>;
  } },
}));
vi.mock("react-native", () => ({
  StyleSheet: { hairlineWidth: 1 }, useWindowDimensions: () => ({width: 390, fontScale: 1}),
  View: ({ children, style }: { children: ReactNode; style?: object }) => <div style={style}>{children}</div>, TextInput: ({onChangeText}: {onChangeText: (text: string) => void}) => { editQuery.change = onChangeText; return <input />; },
  Pressable: ({ children, onPress, accessibilityLabel }: { children: ReactNode; onPress: () => void; accessibilityLabel: string }) =>
    <button aria-label={accessibilityLabel} onClick={onPress}>{children}</button>,
}));
vi.mock("../../components/ui/GlassSurface", () => ({ GlassSurface: ({ children }: { children: ReactNode }) => <aside>{children}</aside> }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({ useAppearancePreferences: () => ({ themeId: "ocean", themeAppearance: "light" }) }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({ "--color-update-foreground": "Highlight", "--color-foreground-muted": "GrayText" }) }));
vi.mock("./copy", () => ({ phoneLocale: () => "ko", dateFormat: (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("ko", options),
  copy: { previousDay: "이전 날", previousHit: "이전 결과", nextHit: "다음 결과", closeSearch: "검색 닫기" } }));
vi.mock("@tabler/icons-react-native/IconSearch", () => ({ default: () => null }));
vi.mock("@tabler/icons-react-native/IconChevronUp", () => ({ default: () => null }));
vi.mock("@tabler/icons-react-native/IconChevronDown", () => ({ default: () => null }));
vi.mock("@tabler/icons-react-native/IconX", () => ({ default: () => null }));

it("loads a search hit outside the three-day window and scrolls only after its bubble arrives", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const all = Array.from({ length: 4 }, (_, i) => ({
    id: `id:${i}`, role: "user" as const, createdAt: `2026-01-0${i + 1}T12:00:00Z`,
    text: i === 0 ? "점심 회의" : "정동진", streaming: false,
  }));
  const days = all.map(({ createdAt, id }) => ({ dayKey: createdAt.slice(0, 10), firstAt: createdAt, firstEntryId: id }));
  const old = { ...all[0], dayKey: days[0]!.dayKey, messageId: all[0]!.id, entryId: all[0]!.id };
  request.mockImplementation(async (_env, _route, _action, input) => ({
    days, dayKey: input.dayKey ?? days.at(-1)!.dayKey, ticks: [], matches: input.query ? [old] : [],
  }));
  const loadThrough = vi.fn(async () => true);
  const scrollToIndex = vi.fn();
  const list = { current: { scrollToIndex } as unknown as FlatList<RoomItem> };
  let timeline!: RoomTimeline;
  function Room({ loaded }: { loaded: boolean }) {
    const messages = loaded ? all : all.slice(1);
    timeline = useRoomTimeline({ environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("companion-test"),
      visible: true, pages: 1, messages, hasEarlier: !loaded, loading: false, loadThrough });
    useRoomJump(timeline, roomItems(messages, []).reverse(), list, 100, 60);
    return null;
  }
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await act(async () => root.render(<Room loaded={false} />));
    await advance(1);
    expect(timeline.firstAt).toBe(Date.parse(all[1]!.createdAt));
    expect(loadThrough).not.toHaveBeenCalled();
    await act(async () => timeline.changeText("회의"));
    await advance(200);
    expect(loadThrough.mock.calls).toEqual([[old.entryId]]);
    expect(scrollToIndex).not.toHaveBeenCalled();
    await act(async () => root.render(<Room loaded />));
    await advance(100);
    const rows = roomItems(all, []).reverse();
    expect(scrollToIndex).toHaveBeenCalledWith(expect.objectContaining({
      index: rows.findIndex(row => row.id === old.messageId), viewPosition: 0.5,
    }));
    expect(timeline.hitIds.has(old.messageId)).toBe(true);
    await act(async () => timeline.flip(days[2]!.dayKey, false));
    expect(timeline.destination?.entryId).toBe(all[2]!.id);
    await act(async () => timeline.latest());
    expect(timeline.firstAt).toBe(Date.parse(all[1]!.createdAt));
    expect(timeline.query).toBe("회의");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("leaves horizontal swipes alone, previews on vertical drag only, and distinguishes day arrows from search badges", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const createdAt = "2026-01-03T12:00:00Z";
  const ticks: CompanionTimelineTick[] = Array.from({ length: 24 }, (_, i) => ({ entryId: String(i), messageId: String(i),
    role: "user", createdAt, preview: `tick ${i}`, ...(i < 2 ? { event: { id: String(i), source: "model", title: "점심 회의", summary: "",
      kind: i === 0 ? "user" : "companion", startedAt: createdAt, updatedAt: createdAt } } : {}) }));
  const days = [1, 2, 3].map(n => ({ dayKey: `2026-01-0${n}`, matchCount: n === 1 ? 2 : 0 }));
  const flip = vi.fn(), jump = vi.fn(), close = vi.fn(), step = vi.fn();
  const dismiss = { current: null as (() => void) | null };
  const render = (query: string, entries = ticks, dayKey = days[2]!.dayKey) => {
    const timeline = { index: { dayKey, days, ticks: entries }, matches: query ? [ticks[7]] : [], active: 0,
      selection: "7", query, text: query, flip, jump, step, changeText: vi.fn() } as unknown as RoomTimeline;
    root.render(<><div data-bubble="" /><RoomRail ref={dismiss} timeline={timeline} top={120} bottom={80} reveal={{ value: 0 } as SharedValue<number>} />{query && <RoomFind timeline={timeline} top={120} close={close} />}</>);
  };
  const click = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click());
  const slots = () => host.querySelector("[data-ticks] > div")!.children;
  try {
    await act(async () => render(""));
    await click("[data-rail]");
    expect(pan.failOffsetX).toHaveBeenCalledWith([-2, 5]);
    expect(pan.activeOffsetY).toHaveBeenCalledWith([-5, 5]);
    expect(host.querySelector("aside")).toBeNull();
    const railColumn = host.querySelector<HTMLElement>("[data-rail] > div > div")!;
    expect(railColumn.style.alignSelf).toBe("flex-end");
    expect(slots()).toHaveLength(24);
    expect((slots()[0] as HTMLElement).style.flexDirection).toBe("row-reverse");
    expect((slots()[0] as HTMLElement).style.paddingRight).toBe("8px");
    expect(slots()[1]!.children).toHaveLength(2);
    await act(async () => { pan.onStart.mock.lastCall![0]({ y: 1, absoluteY: 300 }); });
    expect(host.textContent).not.toContain("내 일과");
    expect(host.querySelector("aside")?.textContent).toMatch(/^\d{2}:\d{2}점심 회의$/);
    const peekHost = host.querySelector("aside")!.parentElement!.parentElement as HTMLElement;
    expect(peekHost.style.right).toBe(`${RAIL_WIDTH + 6}px`);
    expect(peekHost.style.alignItems).toBe("flex-end");
    await act(async () => { pan.onUpdate.mock.lastCall![0]({ y: 17 }); });
    const replaced = ticks.slice(3).reverse();
    await act(async () => render("", replaced));
    expect(host.querySelector("[data-bubble]")?.getAttribute("style")).toBeNull();
    expect(host.querySelector("aside")?.textContent).not.toContain("tick");
    await act(async () => { pan.onEnd.mock.lastCall![0]({ y: 17 }, true); pan.onFinalize.mock.lastCall![0]({}, true); });
    expect(jump).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ dayKey: days[2]!.dayKey, entryId: "2" }), false);
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEX_LINGER_MS - 1); });
    expect(host.querySelector("aside")).not.toBeNull();
    expect(fade).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fade).toHaveBeenCalledWith(0, { duration: INDEX_FADE_MS });
    await act(async () => { await vi.advanceTimersByTimeAsync(INDEX_FADE_MS); });
    expect(host.querySelector("aside")).toBeNull();
    expect(slots()).toHaveLength(replaced.length);
    const begin = () => act(async () => { pan.onStart.mock.lastCall![0]({ y: 2 }); });
    await begin();
    await act(async () => { pan.onFinalize.mock.lastCall![0](); });
    expect(host.querySelector("aside")).toBeNull();
    await begin();
    await act(async () => render("", ticks, days[1]!.dayKey));
    await act(async () => { pan.onEnd.mock.lastCall![0]({ y: 17 }, true); });
    expect(host.querySelector("aside")).toBeNull();
    expect(jump).toHaveBeenCalledOnce();
    await begin();
    await act(async () => { pan.onEnd.mock.lastCall![0]({ y: 1 }, true); });
    await act(async () => { dismiss.current?.(); });
    expect(host.querySelector("aside")).toBeNull();
    await act(async () => render("회의"));
    expect(slots()[1]!.children).toHaveLength(1);
    expect((slots()[1]!.firstChild as HTMLElement).style.width).toBe("8px");
    expect((slots()[7]!.firstChild as HTMLElement).style.width).toBe("18px");
    await click('[aria-label="이전 날"]');
    expect(flip).toHaveBeenLastCalledWith(days[1]!.dayKey, false);
    await click('[aria-label$="· 2"]');
    expect(flip).toHaveBeenLastCalledWith(days[0]!.dayKey, true);
    expect(host.querySelector("aside")?.textContent).toContain("1 / 1");
    await click('[aria-label="다음 결과"]');
    expect(step).toHaveBeenCalledWith(1);
    await click('[aria-label="검색 닫기"]');
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps raw search edits in the field until typing pauses", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  const changeText = vi.fn();
  const timeline = {text: "", query: "", matches: [], changeText} as unknown as RoomTimeline;
  try {
    await act(async () => root.render(<RoomFind timeline={timeline} top={0} close={() => {}} />));
    await act(async () => editQuery.change("a"));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await act(async () => editQuery.change("ab"));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(changeText).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(60); });
    expect(changeText).toHaveBeenCalledExactlyOnceWith("ab");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
