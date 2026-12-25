// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { CompanionLiveStatus } from "./RoomMotion";
import { copyFor } from "./copy";
import { roomLiveWork } from "./roomModel";

const motion = vi.hoisted(() => ({
  reduced: true, start: vi.fn(), stop: vi.fn(), phase: { interpolate: () => 0, setValue: vi.fn() },
}));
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
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children: ReactNode }) => <div>{children}</div> }, FadeIn: { duration: () => null }, FadeOut: { duration: () => null },
}));
vi.mock("react-native-svg", () => ({ default: () => null, Circle: () => null, Path: () => null }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => undefined }));
vi.mock("../../lib/appState", () => ({ useReduceMotionEnabled: () => motion.reduced, useAppActive: () => true }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("@expo/ui/community/masked-view", () => ({ MaskedView: () => null }));

it("shows just the running target or localized thinking, disclosing steps, elapsed time and the full log on tap", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const steps = [
    { kind: "file", act: "read", label: "old.ts", at: 1, running: false },
    { kind: "file", act: "write", label: "$&.ts", at: 2, running: true },
  ];
  const render = (work: string | null) => act(() => {
    root.render(<CompanionLiveStatus work={roomLiveWork({ work, steps })} startedAt={Date.now() - 5000}>log</CompanionLiveStatus>);
  });
  try {
    render(null);
    expect(host.textContent).toBe("생각하는 중…");
    expect(host.querySelectorAll("i")).toHaveLength(3);
    expect(motion.start).not.toHaveBeenCalled();
    motion.reduced = false;
    render(null);
    expect(motion.start).toHaveBeenCalledTimes(2);
    expect(copyFor("en").stepThink).toBe("Thinking…");
    render("file");
    expect(host.textContent).toBe("$&.ts 고치는 중");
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
