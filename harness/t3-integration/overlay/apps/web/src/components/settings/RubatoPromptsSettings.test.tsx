// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { RubatoPromptsSettingsPanel } from "./RubatoPromptsSettings";

const api = vi.hoisted(() => ({
  state: vi.fn(), saveAgents: vi.fn(), saveLead: vi.fn(), resetLead: vi.fn(),
}));
vi.mock("../../state/rubatoPrompts", () => ({ rubatoPrompts: api }));
vi.mock("../../state/rubatoCompanion", () => ({ useReadyEnvironmentId: () => "mac" }));
vi.mock("../../rubatoI18n", () => ({ subscribeUiLanguage: () => () => {}, uiLanguage: () => "en" }));
vi.mock("../chat/RubatoSessionPrompt", () => ({
  useRubatoSessionPromptLibrary: () => [], loadRubatoSessionPrompts: async () => [], canRegisterSessionPromptFiles: () => false,
}));
vi.mock("./settingsLayout", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SettingsRow: ({ children, control }: { children?: ReactNode; control?: ReactNode }) => <div>{control}{children}</div>,
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));

const initial = {
  agents: { text: "old user instructions", exists: true, path: "AGENTS.md" },
  lead: { text: "old lead prompt", defaultText: "default", isCustom: true, path: "lead.md" },
};
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each([
  ["User AGENTS.md", "Save", "saveAgents"],
  ["User AGENTS.md", "Clear", "saveAgents"],
  ["Lead system prompt", "Save", "saveLead"],
  ["Lead system prompt", "Back to default", "resetLead"],
] as const)("keeps edits typed after %s: %s while the reply is pending", async (label, action, method) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const pending = Promise.withResolvers<typeof initial>();
  api.state.mockResolvedValue(initial);
  api[method].mockReturnValueOnce(pending.promise);
  const button = (scope: Element, name: string) =>
    [...scope.querySelectorAll("button")].find((el) => el.textContent?.trim() === name)!;
  try {
    await act(async () => root.render(<RubatoPromptsSettingsPanel />));
    if (method !== "saveAgents") await act(async () => button(host, "View & Edit").click());
    const field = host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
    const edit = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const section = field.closest("section")!;
    edit("first draft");
    await act(async () => button(section, action).click());
    expect(api[method]).toHaveBeenCalledTimes(1);
    edit("next unsaved edit");
    const saved = action === "Clear" ? "" : method === "resetLead" ? "default" : "first draft";
    await act(async () => pending.resolve({
      agents: method === "saveAgents" ? { ...initial.agents, text: saved, exists: !!saved } : initial.agents,
      lead: method !== "saveAgents" ? { ...initial.lead, text: saved, isCustom: method !== "resetLead" } : initial.lead,
    }));
    expect(field.value).toBe("next unsaved edit");
    expect(button(section, "Save").disabled).toBe(false);
    await act(async () => button(section, "Discard").click());
    expect(field.value).toBe(saved);
  } finally { act(() => root.unmount()); host.remove(); }
});
