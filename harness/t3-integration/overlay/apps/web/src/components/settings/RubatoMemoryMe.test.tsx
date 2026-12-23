// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { PersonalitySection, UserMemoryPanel } from "./RubatoUserMemory";
import type { rubatoMemory } from "../../state/rubatoMemory";

const api = vi.hoisted(() => ({
  userView: vi.fn(), userRule: vi.fn(), userAsk: vi.fn(), mePages: vi.fn(), meEdit: vi.fn(), meShare: vi.fn(),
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
const fact = { path, text: "Brief replies", evidence: [], scope: [], summarized: true };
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
  api.mePages.mockResolvedValue({ companions: [
    { title: "Segno", id: "segno", pages: [] }, { title: "Roo", id: "roo", pages: [page] },
  ] });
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
function button(name: string, parent: Element = host) {
  const target = [...parent.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
  if (!target) throw new Error(`Missing ${name}: ${host.textContent}`);
  return target;
}
async function click(name: string) { await act(async () => button(name).click()); }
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
  expect(host.querySelectorAll("[data-rule-path]")).toHaveLength(1);
  expect(button("Always apply").closest("[data-memory-path]")?.textContent).toContain("Paused for review");
  expect(host.textContent).toContain("Answer in one line");
  const pending = Promise.withResolvers<void>();
  api.userRule.mockReturnValueOnce(pending.promise);
  await click("Always apply");
  expect(button("Always apply").disabled).toBe(true);
  expect(button("Leave out").disabled).toBe(true);
  api.userView.mockResolvedValue(view("on"));
  await act(async () => pending.resolve());
  expect(button("Always apply").getAttribute("aria-pressed")).toBe("true");
  api.userView.mockResolvedValue(view("off"));
  await click("Always apply");
  expect(api.userRule.mock.calls).toEqual([[env, path, "revision", true], [env, path, "revision", false]]);
  expect(button("Always apply").getAttribute("aria-pressed")).toBe("false");
});
it("lets people leave out a changed rule and reports a failed write", async () => {
  api.userView.mockResolvedValue(view("changed"));
  api.userRule.mockRejectedValueOnce(new Error());
  await mount();
  await click("Leave out");
  expect(api.userRule).toHaveBeenCalledWith(env, path, "revision", false);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not save");
  expect(button("Leave out").disabled).toBe(false);
});
it("retains a failed question, then shows the answer and last update", async () => {
  await mount();
  const field = host.querySelector("textarea")!;
  expect(field.placeholder).toBe("Correct a memory or tell me something new");
  expect(host.textContent).toContain("Updated");
  await type(field, "What do I prefer?");
  api.userAsk.mockRejectedValueOnce(new Error("offline"));
  const send = host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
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
async function openPage() {
  await mount();
  expect(host.textContent).not.toContain(address.path);
  await click("SegnoMemory pages · 0");
  expect(host.textContent).toContain("No private memories yet");
  await click("RooMemory pages · 1");
  await click("Habits");
  return host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Habits"]')!;
}
it("does not promote ambiguous or unconfirmed text; sends only the original selected bytes", async () => {
  const field = await openPage();
  const select = async (start: number, end: number) => act(async () => {
    field.focus();
    field.setSelectionRange(start, end);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await select(0, 6);
  expect(button("Share selection").disabled).toBe(true);
  await select(7, 21);
  await click("Share selection");
  expect(host.querySelector("blockquote")?.textContent).toBe("just this\r\nline");
  expect(api.meShare).not.toHaveBeenCalled();
  await click("Also tell all agents");
  expect(api.meShare).toHaveBeenCalledWith(env, { ...address, selection: "just this\r\nline", confirmed: true });
});
it("keeps the draft after a revision conflict, then forgets only on confirmation", async () => {
  const field = await openPage();
  await click("Edit");
  expect(document.activeElement).toBe(field);
  await type(field, "private draft");
  api.meEdit.mockRejectedValueOnce(new Error("memory-conflict"));
  await click("Save");
  expect(field.value).toBe("private draft");
  expect(api.meEdit).toHaveBeenCalledWith(env, { ...address, text: "private draft" });
  await click("Cancel");
  const row = button("Habits").closest('[role="listitem"]')!;
  await act(async () => button("Forget", row).click());
  expect(api.meEdit).toHaveBeenCalledTimes(1);
  await click("Forget page");
  expect(api.meEdit).toHaveBeenLastCalledWith(env, { ...address, text: null });
  expect(api.meShare).not.toHaveBeenCalled();
});
it("folds the personality editor and saves the exact words", async () => {
  await mount();
  const toggle = button("Write your own default tone and personality for agents");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await act(async () => toggle.click());
  await type(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Personality"]')!, "Brief and warm");
  await click("Save");
  expect(api.saveSoul).toHaveBeenCalledWith(env, "Brief and warm");
});
it("keeps conflicts beside the fact without automatically sharing the companion’s words", async () => {
  const line = { id: "private", text: "Long replies", refs: null, updatedAt: null, kind: "user", file: "memory/user.md" } as const;
  const overlap = { line: line.id, shared: path, relation: "conflict", note: "Check reply length" } as const;
  const onKeep = vi.fn();
  await act(async () => root.render(<UserMemoryPanel environmentId={env} highlight={null} companion={{
    title: "Segno", id: "segno", canAsk: true, overlapStatus: "ready", kept: new Set(), onKeep,
    onAsk: vi.fn(), reload: vi.fn(), placed: { besideShared: new Map([[path, [{ line, overlap }]]]), alone: [] },
  }} />));
  expect(host.querySelector("[data-memory-path]")?.nextElementSibling?.querySelector('[role="note"]')?.textContent).toContain(overlap.note);
  await click("Keep both");
  expect(onKeep).toHaveBeenCalledWith(overlap);
  expect(api.meShare).not.toHaveBeenCalled();
});
