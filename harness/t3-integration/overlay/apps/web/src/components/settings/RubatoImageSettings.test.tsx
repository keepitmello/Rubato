// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { RubatoImageSettingsSection } from "./RubatoImageSettings";

const api = vi.hoisted(() => ({ status: vi.fn(), save: vi.fn(), env: "mac" }));
vi.mock("../../state/rubatoImageSettings", () => ({ rubatoImageSettings: api }));
vi.mock("./RubatoMemorySettings", () => ({ useReadyEnvironmentId: () => api.env }));
vi.mock("../../rubatoI18n", () => ({ uiLanguage: () => "en", subscribeUiLanguage: () => () => {} }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("./settingsLayout", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SettingsRow: ({ control }: { control: ReactNode }) => <div>{control}</div>,
}));
vi.mock("../ui/button", () => ({ Button: () => null }));
vi.mock("../ui/input", () => ({ Input: () => null }));
vi.mock("../ui/select", () => ({
  Select: ({ value, disabled, onValueChange }: { value: string; disabled: boolean; onValueChange: (value: string) => void }) =>
    <button data-model={value} disabled={disabled} onClick={() => onValueChange("nano-banana-3")}>{value}</button>,
  SelectTrigger: () => null, SelectValue: () => null, SelectPopup: () => null, SelectItem: () => null,
}));

it("keeps the saved default image model when the initial settings response arrives late", async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const initial = Promise.withResolvers<{ defaultModel: string }>();
  api.status.mockReturnValue(initial.promise);
  api.save.mockResolvedValue({ defaultModel: "nano-banana-3" });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<RubatoImageSettingsSection />));
    const choice = host.querySelector<HTMLButtonElement>("[data-model]")!;
    expect(api.status).toHaveBeenCalledTimes(1);
    await act(async () => choice.click());
    expect(api.save).toHaveBeenCalledWith("mac", { defaultModel: "nano-banana-3" });
    expect(choice.dataset.model).toBe("nano-banana-3");
    await act(async () => initial.resolve({ defaultModel: "gpt" }));
    expect(choice.dataset.model).toBe("nano-banana-3");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("does not show the former environment's model after its pending save completes", async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pending = Promise.withResolvers<{ defaultModel: string }>();
  api.env = "mac";
  api.status.mockResolvedValue({ defaultModel: "gpt" });
  api.save.mockReturnValue(pending.promise);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<RubatoImageSettingsSection />));
    const choice = host.querySelector<HTMLButtonElement>("[data-model]")!;
    await act(async () => choice.click());
    api.env = "other";
    await act(async () => root.render(<RubatoImageSettingsSection />));
    expect(api.status).toHaveBeenLastCalledWith("other");
    await act(async () => pending.resolve({ defaultModel: "nano-banana-3" }));
    expect(choice.dataset.model).toBe("gpt");
    expect(choice.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    api.env = "mac";
    vi.unstubAllGlobals();
  }
});
