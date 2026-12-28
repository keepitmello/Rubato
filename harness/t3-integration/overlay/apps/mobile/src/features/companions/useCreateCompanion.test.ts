// @vitest-environment jsdom
import { agyChoiceName } from "@t3tools/shared/rubatoCompanionModelChoice";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useCreateCompanion } from "./useCreateCompanion";

type Choice = { text?: string; onPress?: () => void };
const { choose, createCompanion, alert } = vi.hoisted(() => ({
  choose: vi.fn<(_title: string, entries: readonly Choice[]) => void>(),
  createCompanion: vi.fn().mockResolvedValue({ id: "room" }),
  alert: vi.fn(),
}));
vi.mock("../../components/ui/Dialog", () => ({ choose }));
vi.mock("react-native", () => ({ Platform: { OS: "android" }, Alert: { alert } }));
vi.mock("@react-navigation/native", () => ({
  CommonActions: { navigate: vi.fn() }, useNavigation: () => ({ dispatch: vi.fn() }),
}));
vi.mock("./copy", () => ({ copy: { newCompanion: "New", creating: "Creating", companionModelTitle: "Companion model", rubatoDefault: "Rubato default", modelDefault: "Default", createFailed: "Create failed", retryHint: "Try again" } }));
vi.mock("./companionsStore", () => ({ createCompanion }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: [{ environmentId: "mac", label: "Mac" }] }),
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useRemoteEnvironmentRuntime: () => ({ serverConfig: {
    providers: [{
      instanceId: "agy-work", driver: "antigravity", installed: true, enabled: true, status: "ready",
      availability: "available", models: ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "gemini-helium"]
        .map(slug => ({ slug, name: slug })),
    }],
    settings: { providerInstances: { "agy-work": { driver: "antigravity", environment: [{ name: "RUBATO_LOCAL_AGY_AGENT", value: "work" }] } } },
  } }),
}));

it("can dismiss and reopen Android companion creation, then create with the fifth model", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  function Trigger() {
    const { create } = useCreateCompanion();
    return createElement("button", { onClick: create });
  }
  function pick(label: string) {
    const entry = choose.mock.calls.at(-1)?.[1].find(item => item.text === label);
    expect(entry?.onPress).toBeTypeOf("function");
    act(() => entry!.onPress!());
  }
  try {
    act(() => root.render(createElement(Trigger)));
    const start = () => act(() => container.querySelector("button")!.click());
    start();
    // The app's choice dialog invokes no selection callback on Android Back.
    start();
    expect(choose).toHaveBeenCalledTimes(2);
    expect(createCompanion).not.toHaveBeenCalled();
    pick("Gemini · Antigravity");
    expect(choose.mock.calls.at(-1)?.[1]).toHaveLength(5);
    await act(async () => { pick(agyChoiceName("gemini-helium", "gemini-helium")); });
    expect(createCompanion).toHaveBeenCalledTimes(1);
    expect(createCompanion).toHaveBeenCalledWith("mac", { instanceId: "agy-work", model: "gemini-helium" });
    expect(alert).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
