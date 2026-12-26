// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { CompanionLiveStatus, usePendingFade } from "./RoomMotion";
import { copyFor } from "./copy";
import { roomLiveWork } from "./roomModel";

const motion = vi.hoisted(() => ({
  focused: true, active: true, marks: vi.fn(), themeReads: vi.fn(), theme: {},
  reduced: true, timing: vi.fn((target: number) => target), start: vi.fn(), stop: vi.fn(), phase: { interpolate: () => 0, setValue: vi.fn() },
}));
const motionEvents = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
    notify() { listeners.forEach(listener => listener()); },
  };
});
vi.mock("react-native", () => ({
  Animated: {
    View: () => <i />, loop: () => ({ start: motion.start, stop: motion.stop }), timing: () => null,
  },
  Easing: { linear: () => null }, useAnimatedValue: () => motion.phase,
  Platform: { OS: "ios" }, Settings: { get: () => ["ko-KR"] },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  Pressable: ({ children, onPress, accessibilityState }: {
    children: ReactNode; onPress: () => void; accessibilityState: { expanded: boolean };
  }) => <button onClick={onPress} aria-expanded={accessibilityState.expanded}>{children}</button>,
}));
vi.mock("react-native-reanimated", async () => {
  const { useRef } = await import("react");
  return {
    default: { View: ({ children }: { children: ReactNode }) => <div>{children}</div> }, FadeIn: { duration: () => null }, FadeOut: { duration: () => null },
    useSharedValue(initial: number) {
      const value = useRef(initial);
      return useRef({ get: () => value.current, set: (next: number) => { value.current = next; } }).current;
    },
    useAnimatedStyle: (style: () => unknown) => style(),
    withTiming: motion.timing,
    Easing: { out: (easing: unknown) => easing, quad: (t: number) => t * t },
  };
});
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children?: ReactNode }) => { motion.marks(); return <svg>{children}</svg>; },
  Circle: () => null,
  Path: () => null,
}));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => undefined }));
vi.mock("../../lib/appState", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useReduceMotionEnabled: () => useSyncExternalStore(motionEvents.subscribe, () => motion.reduced),
    useAppActive: () => useSyncExternalStore(motionEvents.subscribe, () => motion.active),
  };
});
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => { motion.themeReads(); return motion.theme; } }));
vi.mock("@react-navigation/native", async () => {
  const { useSyncExternalStore } = await import("react");
  return { useIsFocused: () => useSyncExternalStore(motionEvents.subscribe, () => motion.focused) };
});
vi.mock("@expo/ui/community/masked-view", () => ({ MaskedView: () => null }));

it("shows tool mark for running or finished steps and three dots only while thinking, disclosing details on tap", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const doneStep = { kind: "file", act: "read", label: "old.ts", at: 1, running: false };
  const steps = [
    doneStep,
    { kind: "file", act: "write", label: "$&.ts", at: 2, running: true },
  ];
  const render = (work: string | null, list: ReadonlyArray<Record<string, unknown>> = steps) => act(() => {
    root.render(<CompanionLiveStatus work={roomLiveWork({ work, steps: list })} startedAt={Date.now() - 5000}>log</CompanionLiveStatus>);
  });
  try {
    render(null, []);
    expect(host.textContent).toBe("생각하는 중…");
    expect(host.querySelectorAll("i")).toHaveLength(3);
    expect(host.querySelector("svg")).toBeNull();
    expect(motion.start).not.toHaveBeenCalled();
    act(() => { motion.reduced = false; motionEvents.notify(); });
    render(null, []);
    expect(motion.start).toHaveBeenCalledTimes(2);
    expect(copyFor("en").stepThink).toBe("Thinking…");
    render(null, [doneStep]);
    expect(host.textContent).toBe("old.ts 읽음");
    expect(host.querySelectorAll("i")).toHaveLength(0);
    expect(host.querySelector("svg")).not.toBeNull();
    render("file", steps);
    expect(host.textContent).toBe("$&.ts 고치는 중");
    expect(host.querySelectorAll("i")).toHaveLength(0);
    expect(host.querySelector("svg")).not.toBeNull();
    expect(motion.start).toHaveBeenCalledTimes(2);
    const button = host.querySelector("button")!;
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).toContain("5초");
    expect(host.textContent).toContain("old.ts 읽음");
    expect(host.textContent).toContain("log");
    act(() => button.click());
    expect(host.textContent).toBe("$&.ts 고치는 중");
  } finally {
    act(() => root.unmount());
    motion.reduced = true;
    vi.unstubAllGlobals();
  }
});

it("ticks only the visible elapsed label without redrawing the live tool marks", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const startedAt = Date.now();
  const host = document.createElement("div");
  const root = createRoot(host);
  const work = roomLiveWork({ work: "file", steps: [
    { kind: "file", act: "read", label: "one.ts", at: 1, running: false },
    { kind: "file", act: "write", label: "two.ts", at: 2, running: true },
  ] });
  const render = (start: number | null = startedAt) => act(() => {
    root.render(<CompanionLiveStatus work={work} startedAt={start}>log</CompanionLiveStatus>);
  });
  try {
    motion.marks.mockClear();
    render();
    expect(vi.getTimerCount()).toBe(0);
    act(() => host.querySelector("button")!.click());
    expect(motion.marks).toHaveBeenCalled();
    motion.marks.mockClear();
    motion.themeReads.mockClear();
    for (let second = 0; second < 30; second++) act(() => vi.advanceTimersByTime(1000));
    expect(host.textContent).toContain("30초");
    expect(motion.themeReads).not.toHaveBeenCalled();
    expect(motion.marks).not.toHaveBeenCalled();
    act(() => { motion.focused = false; motionEvents.notify(); });
    render();
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(10_000));
    act(() => { motion.focused = true; motionEvents.notify(); });
    render();
    expect(host.textContent).toContain("40초");
    expect(host.querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
    act(() => { motion.active = false; motionEvents.notify(); });
    render();
    expect(vi.getTimerCount()).toBe(0);
    act(() => { motion.active = true; motionEvents.notify(); });
    render(null);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    act(() => root.unmount());
    motion.focused = motion.active = true;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("mounts history at rest and animates only an actual pending transition", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  function Fade({ pending }: { pending: boolean }) {
    usePendingFade(pending);
    return null;
  }
  const page = (start: number, lastPending: boolean) => act(() => {
    root.render(Array.from({ length: 32 - start }, (_, i) => {
      const id = start + i;
      return <Fade key={id} pending={id === 31 && lastPending} />;
    }));
  });
  motion.timing.mockClear();
  try {
    page(0, true);
    page(-20, true);
    expect(motion.timing).not.toHaveBeenCalled();
    page(-20, false);
    expect(motion.timing.mock.calls.map(([target]) => target)).toEqual([1]);
    page(-20, false);
    page(-20, true);
    expect(motion.timing.mock.calls.map(([target]) => target)).toEqual([1, 0.6]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
