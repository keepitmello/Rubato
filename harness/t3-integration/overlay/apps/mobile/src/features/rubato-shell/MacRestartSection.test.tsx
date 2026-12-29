// @vitest-environment jsdom
import type { EnvironmentId } from "@t3tools/contracts";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { MacRestartSection } from "./MacRestartSection";

const state = vi.hoisted(() => ({ focused: true, foreground: true, post: vi.fn() }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => state.focused }));
vi.mock("@t3tools/contracts", () => ({ AuthEnvironmentMaintainScope: "maintain" }));
vi.mock("gt-react-native", () => ({ useLocale: () => "en" }));
vi.mock("react-native", () => ({
  View: "div", Pressable: "button",
  Alert: { alert: (_title: string, _message: string, buttons: { onPress?: () => void }[]) => buttons[1]?.onPress?.() },
}));
vi.mock("../../lib/appState", () => ({ useAppForeground: () => state.foreground }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => createElement("span", null, children) }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ label, onPress }: { label: string; onPress: () => void }) => createElement("button", { onClick: onPress }, label),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../companions/rubatoHttp", () => ({ postRubato: state.post, isRubatoRequestError: () => false }));
vi.mock("../settings/components/SettingsSection", () => ({ SettingsSection: ({ children }: { children: ReactNode }) => children }));

it.each(["focused", "foreground"] as const)("pauses status requests when %s is false and reads the result on return", async (visibility) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.focused = state.foreground = true;
  let finished = false;
  state.post.mockReset().mockImplementation(async (_id: unknown, _route: unknown, action: string) =>
    action === "update-app" ? { token: "job" } : {
      busy: !finished, job: { token: "job", stage: "building" }, log: null,
      result: finished ? { token: "job", kind: "update", status: "succeeded" } : null,
    },
  );
  const statusRequests = () => state.post.mock.calls.filter((call) => call[2] === "restart-status").length;
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => act(() => root.render(createElement(MacRestartSection, {
    environmentId: "pc" as EnvironmentId, label: "Desktop", connected: true, supported: true, targetVersion: "2.0.0",
  })));
  try {
    render();
    await act(async () => host.querySelector("button")!.click());
    expect(statusRequests()).toBe(1);
    state[visibility] = false;
    render();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(statusRequests()).toBe(1);
    finished = true;
    state[visibility] = true;
    render();
    await act(async () => {});
    expect(statusRequests()).toBe(2);
    expect(host.textContent).toContain("Rubato updated.");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(statusRequests()).toBe(2);
    expect(state.post.mock.calls.filter((call) => call[2] === "update-app")).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
