// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CompanionNote } from "./RubatoMePages";
import { PersonalitySection, UserMemoryPanel } from "./RubatoUserMemory";
import type { rubatoMemory } from "../../state/rubatoMemory";

const api = vi.hoisted(() => ({
  userView: vi.fn(), userRule: vi.fn(), userAsk: vi.fn(), meEdit: vi.fn(), meShare: vi.fn(),
  self: vi.fn(), saveSoul: vi.fn(),
}));
vi.mock("../../state/rubatoMemory", () => ({ rubatoMemory: api }));
vi.mock("../../rubatoI18n", () => ({ uiText: (text: string) => text, uiLanguage: () => "en" }));
vi.mock("../../confirmDialog", () => ({ requestConfirmDialog: vi.fn() }));
vi.mock("../ui/spinner", () => ({ Spinner: () => null }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("./settingsLayout", () => ({
  useSettingsSearchTarget: () => null, useSettingsSearchTargetId: () => null,
  SettingsRow: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const env = "local" as NonNullable<Parameters<typeof rubatoMemory.userView>[0]>;
const address = { path: "memory/areas/habits.md", revision: "v1", companionId: "roo" };
const page = { ...address, title: "Habits", description: "", text: "secret\r\njust this\r\nline\r\nsecret" };
const path = "preferences/short.md";
const fact = { path, text: "Brief replies", evidence: [], scope: [], conclusion: ["Raw conclusion"], summarized: true };
const view = (state: string) => ({
  asks: [], dream: { running: false, waiting: 0 }, updatedAt: new Date().toISOString(),
  topics: [{ title: "Preferences", id: "preferences", items: [
    { ...fact, rule: { description: "Answer in one line", state, blob: "revision" } },
    { ...fact, path: "bio/name.md", text: "Name", rule: null },
  ] }],
});
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  api.userView.mockResolvedValue(view("off"));
  api.self.mockResolvedValue({ soul: "Kind" });
  api.saveSoul.mockResolvedValue({ commit: "saved" });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function mount() {
  await act(async () => root.render(<UserMemoryPanel environmentId={env} highlight={null} footer={<PersonalitySection environmentId={env} />} />));
}
function bySelector<T extends HTMLElement = HTMLButtonElement>(selector: string, parent: Element = host): T {
  const target = parent.querySelector<T>(selector);
  if (!target) throw new Error(`Missing ${selector}: ${host.textContent}`);
  return target;
}
async function clickSelector(selector: string, parent: Element = host) {
  await act(async () => bySelector(selector, parent).click());
}
async function type(field: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
it("keeps each rule on its own row and saves the reviewed version both ways", async () => {
  api.userView.mockResolvedValue(view("changed"));
  await mount();
  expect(host.textContent).not.toContain("Conversation rules");
  expect(host.querySelectorAll("[data-rule-path]")).toHaveLength(0);
  expect(host.textContent).not.toContain("Raw conclusion");
  expect(host.textContent).not.toContain("Answer in one line");
  await clickSelector("[data-memory-path] button");
  expect(host.textContent).toContain("Raw conclusion");
  const ruleBtn = () => bySelector(`[data-rule-path="${path}"]`);
  expect(ruleBtn().closest("[data-memory-path]")?.querySelector('[data-rule-state="changed"]')).toBeTruthy();
  expect(host.textContent).toContain("Answer in one line");
  const pending = Promise.withResolvers<void>();
  api.userRule.mockReturnValueOnce(pending.promise);
  await clickSelector(`[data-rule-path="${path}"]`);
  expect(ruleBtn().disabled).toBe(true);
  expect(bySelector("[data-rule-leave-out]").disabled).toBe(true);
  api.userView.mockResolvedValue(view("on"));
  await act(async () => pending.resolve());
  expect(ruleBtn().getAttribute("aria-pressed")).toBe("true");
  api.userView.mockResolvedValue(view("off"));
  await clickSelector(`[data-rule-path="${path}"]`);
  expect(api.userRule.mock.calls).toEqual([[env, path, "revision", true], [env, path, "revision", false]]);
  expect(ruleBtn().getAttribute("aria-pressed")).toBe("false");
});
it("lets people leave out a changed rule and reports a failed write", async () => {
  api.userView.mockResolvedValue(view("changed"));
  api.userRule.mockRejectedValueOnce(new Error());
  await mount();
  await clickSelector("[data-memory-path] button");
  await clickSelector("[data-rule-leave-out]");
  expect(api.userRule).toHaveBeenCalledWith(env, path, "revision", false);
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  expect(bySelector("[data-rule-leave-out]").disabled).toBe(false);
});
it("retains a failed question, then shows the answer and last update", async () => {
  await mount();
  const field = bySelector<HTMLTextAreaElement>("[data-memory-composer]");
  expect(field.placeholder.length).toBeGreaterThan(0);
  expect(host.querySelector("[data-memory-updated]")).toBeTruthy();
  await type(field, "What do I prefer?");
  api.userAsk.mockRejectedValueOnce(new Error("offline"));
  const send = bySelector<HTMLButtonElement>("[data-memory-send]");
  await act(async () => send.click());
  expect(field.value).toBe("What do I prefer?");
  const ask = { id: "answer", text: field.value, createdAt: new Date().toISOString(), focus: null };
  api.userAsk.mockResolvedValue(ask);
  api.userView.mockResolvedValue({ ...view("off"), asks: [{ ...ask, state: "done", result: { reply: "A short answer.", changes: [] } }] });
  await act(async () => send.click());
  expect(api.userAsk).toHaveBeenCalledWith(env, ask.text, null);
  expect(field.value).toBe("");
  expect(host.textContent).toContain("A short answer.");
});
it("keeps an unsent correction when asking why a memory was saved", async () => {
  await mount();
  const row = bySelector<HTMLElement>(`[data-memory-path="${path}"]`);
  const click = async (label: string) => {
    const button = Array.from(row.querySelectorAll("button")).find((item) => item.textContent?.trim() === label);
    if (!button) throw new Error(`Missing button: ${label}`);
    await act(async () => button.click());
  };
  await clickSelector("button", row);
  await click("Correct");
  const draft = "Keep technical answers detailed.";
  await type(bySelector<HTMLTextAreaElement>("textarea", row), draft);
  await click("Why?");
  const why = "Why do you remember this? What did I say?";
  const focus = { path, text: fact.text };
  const ask = { id: "why", text: why, focus, createdAt: new Date().toISOString() };
  api.userAsk.mockResolvedValue(ask);
  api.userView.mockResolvedValue({ ...view("off"), asks: [{ ...ask, state: "done", result: { reply: "From an earlier chat.", changes: [] } }] });
  await click("Ask Rubato to explain");
  expect(api.userAsk.mock.calls).toEqual([[env, why, focus]]);
  expect(row.textContent).toContain("From an earlier chat.");
  expect(row.querySelector("textarea")?.value).toBe(draft);
  await click("Send correction");
  expect(api.userAsk).toHaveBeenNthCalledWith(2, env, draft, focus);
  expect(row.querySelector("textarea")).toBeNull();
});
it("preserves edits made after sending a correction", async () => {
  await mount();
  const row = bySelector<HTMLElement>(`[data-memory-path="${path}"]`);
  await clickSelector("button", row);
  const correct = Array.from(row.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Correct")!;
  await act(async () => correct.click());
  const field = bySelector<HTMLTextAreaElement>("textarea", row);
  const first = "Give detailed answers.";
  const revised = "Give detailed answers for code reviews.";
  await type(field, first);
  const focus = { path, text: fact.text };
  const ask = { id: "edit", text: first, focus, createdAt: new Date().toISOString() };
  let accept!: (value: typeof ask) => void;
  api.userAsk.mockReturnValueOnce(new Promise<typeof ask>((resolve) => { accept = resolve; }));
  api.userView.mockResolvedValue({ ...view("off"), asks: [{ ...ask, state: "done", result: { reply: "Updated.", changes: [] } }] });
  await clickSelector('button[type="submit"]', row);
  expect(api.userAsk.mock.calls).toEqual([[env, first, focus]]);
  await type(field, revised);
  await act(async () => accept(ask));
  expect(row.querySelector("textarea")?.value).toBe(revised);
  expect(api.userAsk).toHaveBeenCalledTimes(1);
  api.userAsk.mockResolvedValueOnce({ ...ask, id: "next", text: revised });
  await clickSelector('button[type="submit"]', row);
  expect(api.userAsk).toHaveBeenNthCalledWith(2, env, revised, focus);
  expect(row.querySelector("textarea")).toBeNull();
});
async function openPage() {
  await act(async () => root.render(<CompanionNote environmentId={env} companionId={address.companionId} page={page}
    shared={[]} refresh={vi.fn()} onDeleted={vi.fn()}>{page.text}</CompanionNote>));
  expect(host.textContent).not.toContain(address.path);
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.textContent).not.toContain("Select the exact words");
}
it("does not promote ambiguous or unconfirmed text; sends only the original selected bytes", async () => {
  await openPage();
  await clickSelector('[data-me-action="select"]');
  const field = bySelector<HTMLTextAreaElement>("textarea");
  const select = async (start: number, end: number) => act(async () => {
    field.focus();
    field.setSelectionRange(start, end);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await select(0, 6);
  expect(bySelector('[data-me-action="share"]').disabled).toBe(true);
  await select(7, 21);
  await clickSelector('[data-me-action="share"]');
  expect(host.querySelector("blockquote")?.textContent).toBe("just this\r\nline");
  expect(api.meShare).not.toHaveBeenCalled();
  await clickSelector('[data-me-action="confirm"]');
  expect(api.meShare).toHaveBeenCalledWith(env, { ...address, selection: "just this\r\nline", confirmed: true });
});
it("keeps the draft after a revision conflict, then forgets only on confirmation", async () => {
  await openPage();
  await clickSelector('[data-me-action="edit"]');
  const field = bySelector<HTMLTextAreaElement>("textarea");
  expect(document.activeElement).toBe(field);
  await type(field, "private draft");
  api.meEdit.mockRejectedValueOnce(new Error("memory-conflict"));
  await clickSelector('[data-me-action="confirm"]');
  expect(field.value).toBe("private draft");
  expect(api.meEdit).toHaveBeenCalledWith(env, { ...address, text: "private draft" });
  await clickSelector('[data-me-action="cancel"]');
  const row = bySelector("[data-note-detail]");
  await clickSelector('[data-me-action="forget"]', row);
  expect(api.meEdit).toHaveBeenCalledTimes(1);
  await clickSelector('[data-me-action="confirm"]', row);
  expect(api.meEdit).toHaveBeenLastCalledWith(env, { ...address, text: null });
  expect(api.meShare).not.toHaveBeenCalled();
});
it("folds the personality editor and saves the exact words", async () => {
  await mount();
  const toggle = bySelector("#memory-self button");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await act(async () => toggle.click());
  await type(bySelector<HTMLTextAreaElement>("[data-personality-editor]"), "Brief and warm");
  await clickSelector("[data-personality-save]");
  expect(api.saveSoul).toHaveBeenCalledWith(env, "Brief and warm");
});
it("keeps a memory scannable and reveals the active preference only when opened", async () => {
  api.userView.mockResolvedValue(view("on"));
  await mount();
  expect(host.textContent).toContain("2 memories");
  expect(host.textContent).not.toMatch(/Always appl|shared with|overlap/i);
  expect(host.querySelector("[data-rule-path], [data-overlap-notice]")).toBeNull();
  await clickSelector("[data-memory-path] button");
  expect(bySelector("[data-rule-path]").getAttribute("aria-pressed")).toBe("true");
  for (const action of ["Why?", "Correct", "Forget", "Always apply"]) expect(host.textContent).toContain(action);
});
