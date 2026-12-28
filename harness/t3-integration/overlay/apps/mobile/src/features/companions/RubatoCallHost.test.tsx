// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { RubatoCallHost } from "./RubatoCallHost";

const fake = vi.hoisted(() => ({
  native: false, token: false, current: false, live: vi.fn(),
  listener: () => ({ remove() {} }),
}));
vi.mock("react-native", () => ({ Alert: {}, AppState: { currentState: "active", addEventListener: fake.listener } }));
vi.mock("expo-notifications", () => ({ addNotificationResponseReceivedListener: fake.listener }));
vi.mock("../../../modules/rubato-call", () => ({
  get RubatoCall() { return fake.native ? { addListener: fake.listener } : null; },
}));
vi.mock("./callStore", () => ({
  IDLE_RING_POLL_MS: 15_000, startCallBridge: () => {}, hasVoipPush: () => fake.token,
  useCallError: () => null, useRinging: () => false, useOnCall: () => fake.current,
  pollLiveRings: fake.live, useCallView: () => ({
    current: fake.current ? { call: { id: "call", companion: "test" }, environmentId: "mac" } : null,
    error: null, ringing: null, minimized: false,
  }),
}));
vi.mock("./companionsStore", () => ({ useCompanions: () => ({ companions: [] }) }));
vi.mock("./CallScreen", () => ({ CallScreen: () => null, CallPill: () => null, RingScreen: () => null }));
vi.mock("./copy", () => ({ copy: {} }));

it.each([
  { name: "in-app ring", native: false, token: false, pollsDuringCall: 0 },
  { name: "CallKit without push", native: true, token: false, pollsDuringCall: 4 },
  { name: "CallKit with push", native: true, token: true, pollsDuringCall: 0 },
])("$name keeps incoming ring checks only when they can be delivered", ({ native, token, pollsDuringCall }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  fake.native = native;
  fake.token = token;
  fake.live.mockClear();
  const root = createRoot(document.createElement("div"));
  const call = (active: boolean) => act(() => { fake.current = active; root.render(<RubatoCallHost />); });
  try {
    call(false);
    expect(fake.live).toHaveBeenCalledTimes(1);
    call(true);
    fake.live.mockClear();
    act(() => vi.advanceTimersByTime(60_000));
    expect(fake.live).toHaveBeenCalledTimes(pollsDuringCall);
    if (!native) {
      call(false);
      expect(fake.live).toHaveBeenCalledTimes(1); // Check immediately after hangup, not 15 seconds later.
      act(() => vi.advanceTimersByTime(15_000));
      expect(fake.live).toHaveBeenCalledTimes(2);
    }
  } finally {
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
