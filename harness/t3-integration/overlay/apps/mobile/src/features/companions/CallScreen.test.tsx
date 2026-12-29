// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@t3tools/contracts";
import { CallPill, CallScreen } from "./CallScreen";
import type { CurrentCall } from "./callStore";

const fake = vi.hoisted(() => ({
  state: "active", listeners: new Set<() => void>(),
  insets: vi.fn(() => ({ top: 0, bottom: 0, left: 0, right: 0 })),
}));
vi.mock("react-native", () => ({
  Modal: host, Pressable: host, View: host, StyleSheet: { absoluteFill: {} },
  useWindowDimensions: () => ({ height: 800 }), AppState: {
    get currentState() { return fake.state; },
    addEventListener(_: string, listener: () => void) {
      fake.listeners.add(listener);
      return { remove: () => fake.listeners.delete(listener) };
    },
  },
}));
function host({ children }: { children?: ReactNode }) { return <div>{children}</div>; }
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: fake.insets }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("../../lib/rubatoResponsive", () => ({ columnStyle: () => ({}) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: host }));
vi.mock("../../components/ui/GlassSurface", () => ({ GlassSurface: host }));
vi.mock("./callStore", () => ({ callActions: {} }));
vi.mock("./CompanionAvatar", () => ({ CompanionAvatar: () => null }));
vi.mock("./copy", () => ({ copy: { callMe: "나", connecting: "Connecting", listening: "Listening" } }));

const call: CurrentCall = {
  environmentId: "mac" as EnvironmentId, state: "listening", muted: false, speaker: false,
  connectedAt: 0, lines: [], callKit: false,
  call: { id: "call", companion: "test", direction: "outgoing", status: "active", reason: null,
    createdAt: 0, answeredAt: 0, endedAt: null, transcript: [] },
};

it.each([{ name: "screen", Surface: CallScreen }, { name: "pill", Surface: CallPill }])("$name ticks only its visible clock and catches up after background audio", ({ Surface }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(0);
  fake.state = "active";
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (current: CurrentCall) => act(() => root.render(<Surface current={current} companion={null} />));
  const state = (next: string) => act(() => { fake.state = next; fake.listeners.forEach(fn => fn()); });
  const tick = () => act(() => vi.advanceTimersByTime(1000));
  try {
    show({ ...call, connectedAt: null });
    expect(container.textContent).toContain("Connecting");
    expect(vi.getTimerCount()).toBe(0);
    show(call);
    const mounted = fake.insets.mock.calls.length;
    for (let i = 0; i < 60; i++) tick();
    expect(container.textContent).toContain("1:00");
    expect(fake.insets.mock.calls.length).toBe(mounted);
    state("background");
    expect(vi.getTimerCount()).toBe(0);
    for (let i = 0; i < 60; i++) tick();
    state("active");
    expect(container.textContent).toContain("2:00");
    tick();
    expect(container.textContent).toContain("2:01");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["me", "companion"] as const)("labels a lone %s subtitle", (who) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    const current = { ...call, call: { ...call.call, title: "Roo" }, lines: [{ who, text: "안녕", at: 1 }] };
    act(() => root.render(<CallScreen current={current} companion={null} />));
    expect(container.textContent).toContain(who === "me" ? "나 · 안녕" : "Roo · 안녕");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
