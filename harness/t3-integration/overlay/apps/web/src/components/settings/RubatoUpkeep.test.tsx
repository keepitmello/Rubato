// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { MePages } from "./RubatoMePages";
import { DreamView } from "./RubatoMemoryDream";
import type { MemoryPageData } from "./RubatoMemoryPage";
import type { UserMemoryItem } from "../../state/rubatoMemory";

const api = vi.hoisted(() => ({
  mePages: vi.fn(), meEdit: vi.fn(), meShare: vi.fn(), dreamCenter: vi.fn(), dreamNow: vi.fn(),
  config: vi.fn(), saveSettings: vi.fn(), dream: vi.fn(), delayed: false,
}));
vi.mock("../../state/rubatoMemory", () => ({ rubatoMemory: api, USER_STORE: "user.shared" }));
vi.mock("../../state/rubatoCompanion", () => ({
  rubatoCompanion: api, useReadyEnvironmentId: () => "local", acceptCompanionStatus: vi.fn(),
  useRubatoCompanion: () => ({ companions: ["segno", "roo"].map((id) => ({
    id, title: id === "roo" ? "New companion" : id, settings: { dream: { models: [{ model: id }], docs: { cadence: "weekly", roots: [{ path: "/docs", mode: "branch" }] } } },
  })) }),
}));
vi.mock("./RubatoSkillProposals", () => ({ SkillProposalsSection: () => null, useSkillProposalSummary: () => ({ reviewDelayed: api.delayed }) }));
vi.mock("./settingsLayout", () => ({ useSettingsSearchTarget: () => null, useSettingsSearchTargetId: () => null }));
vi.mock("./RubatoMemorySettings", () => ({ DreamModelsEditor: () => null, useRubatoModels: () => [] }));
vi.mock("./RubatoMemoryParts", () => {
  const Part = ({ title, children, actions, aside }: { title?: ReactNode; children?: ReactNode; actions?: ReactNode; aside?: ReactNode }) =>
    <div>{title}{aside}{children}{actions}</div>;
  return { MemorySection: Part, MemoryList: Part, ListRow: Part, Muted: Part, Quiet: Part, RowTitle: Part,
    Dots: Part, MemoryCard: Part, MemoryRow: Part, reportError: vi.fn(), shortStamp: (stamp: string) => stamp };
});

vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../ui/spinner", () => ({ Spinner: () => null }));
vi.mock("../ui/select", () => ({
  Select: ({ children, onValueChange }: { children: ReactNode; onValueChange: (value: string) => void }) =>
    <div>{children}<button onClick={() => onValueChange("notes/one.md")}>Pick existing</button></div>,
  SelectTrigger: () => null, SelectPopup: () => null, SelectItem: () => null, SelectValue: () => null,
}));

const env = "local" as NonNullable<MemoryPageData["environmentId"]>;
const address = { companionId: "roo", path: "memory/areas/habits.md", revision: "v1" };
const text = "secret\r\njust this\r\nline\r\nsecret";
const page = { title: "Habits", description: "", path: address.path, revision: address.revision, text };
const center = {
  selfImprovementEnabled: true, selfImprovementDisabledByEnv: false,
  targets: [
    { kind: "user", enabled: true, lastStatus: "merged" },
    { kind: "companion", companionId: "segno", title: "Segno", enabled: true, running: true },
    { kind: "companion", companionId: "roo", title: "Roo", enabled: false },
    { kind: "docs", companionId: "roo", title: "Roo", enabled: false, lastStatus: "failed", error: "No folder" },
  ],
};
let host: HTMLElement;
let dispose: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  api.delayed = false;
  api.dreamNow.mockResolvedValue({ ok: true });
  api.mePages.mockResolvedValue({ companions: [
    { id: "segno", title: "Segno", pages: [{ ...page, title: "About", path: "memory/user.md" }] },
    { id: "roo", title: "Roo", pages: [page] },
  ] });
  api.dreamCenter.mockResolvedValue(center);
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  dispose();
  host.remove();
  vi.unstubAllGlobals();
});
async function mount(content: ReactNode) {
  const root = createRoot(host);
  dispose = () => act(() => root.unmount());
  await act(async () => root.render(content));
  return async (next: ReactNode) => { await act(async () => root.render(next)); };
}
const buttons = (name: string) => [...host.querySelectorAll("button")].filter((button) => button.textContent?.trim() === name);
const click = async (button: HTMLElement) => { await act(async () => button.click()); };
async function openPage() {
  await mount(<MePages environmentId={env} shared={[{ path: "notes/one.md", text: "Shared" } as UserMemoryItem]} refresh={vi.fn()} />);
  expect(host.textContent).not.toContain("memory/user.md");
  expect(host.textContent).not.toContain(address.path);
  await click([...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.startsWith("Roo"))!);
  await click(buttons("Habits")[0]!);
  return host.querySelector("textarea")!;
}
it.each([false, true])("shares only the confirmed text, link existing: %s", async (link) => {
  const field = await openPage();
  expect(buttons("Share selection")[0]!.disabled).toBe(true);
  await act(async () => {
    field.focus();
    field.setSelectionRange(7, 21);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await click(buttons("Share selection")[0]!);
  expect(api.meShare).not.toHaveBeenCalled();
  if (link) await click(buttons("Pick existing")[0]!);
  await click(buttons(link ? "Replace with link" : "Also tell all agents")[0]!);
  expect(api.meShare).toHaveBeenCalledWith(env, { ...address, selection: "just this\r\nline", confirmed: true, ...(link ? { sharedPath: "notes/one.md" } : {}) });
  expect(api.mePages).toHaveBeenCalledTimes(2);
});
it("keeps a stale draft visible and does not share on edit or forget", async () => {
  const field = await openPage();
  await click(buttons("Edit")[0]!);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "draft");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  api.meEdit.mockRejectedValueOnce(new Error("memory-conflict"));
  await click(buttons("Save")[0]!);
  expect(api.meEdit).toHaveBeenCalledWith(env, { ...address, text: "draft" });
  expect(field.value).toBe("draft");
  expect(host.querySelector("[role=alert]")).not.toBeNull();
  await click(buttons("Cancel")[0]!);
  await click(buttons("Forget")[0]!);
  expect(api.meEdit).toHaveBeenCalledTimes(1);
  await click(buttons("Forget page")[0]!);
  expect(api.meEdit).toHaveBeenLastCalledWith(env, { ...address, text: null });
  expect(api.meShare).not.toHaveBeenCalled();
});
function dashboard(environmentId: MemoryPageData["environmentId"] = env, stores: unknown[] = []) {
  const data = { environmentId, stores, status: null, searchConfig: null, setStores: vi.fn(), reloadStores: vi.fn() } as unknown as MemoryPageData;
  return <DreamView data={data} onTop={vi.fn()} onOpenStore={vi.fn()} />;
}
const fold = (section: string) => host.querySelector<HTMLButtonElement>(`#rubato-upkeep-${section} button`)!;
it("shows failure scope but not paths, then routes individual runs and toggles suggestions", async () => {
  api.delayed = true;
  await mount(dashboard());
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Roo · Documents");
  expect(host.textContent).not.toMatch(/No folder|\/docs|Upkeep healthy/);
  expect(host.textContent).toContain("Segno checks first");
  expect(host.textContent).toContain("taking longer");
  expect(buttons("Running")[0]!.disabled).toBe(true);
  expect(fold("targets").getAttribute("aria-expanded")).toBe("false");
  expect(fold("advanced").getAttribute("aria-expanded")).toBe("false");
  await click(fold("targets"));
  expect(host.textContent).toContain("No folder");
  await click(buttons("Run now")[0]!);
  await click(buttons("Run now")[2]!);
  expect(api.dreamNow.mock.calls).toEqual([[env, { kind: "user" }], [env, { kind: "docs", companionId: "roo" }]]);
  api.dreamCenter.mockResolvedValue({ ...center, selfImprovementEnabled: false });
  await click(host.querySelector<HTMLElement>("[role=switch]")!);
  expect(api.config).toHaveBeenCalledWith(env, { selfImprovementEnabled: false });
  expect(host.querySelector("[role=switch]")!.getAttribute("aria-checked")).toBe("false");
});
it("respects the environment lock", async () => {
  api.dreamCenter.mockResolvedValue({ ...center, selfImprovementDisabledByEnv: true });
  await mount(dashboard());
  expect(host.textContent).toContain("Disabled by this environment");
  await click(host.querySelector<HTMLElement>("[role=switch]")!);
  expect(api.config).not.toHaveBeenCalled();
});
it("uses the dashboard name even for a nameless profile and targets its ID in both drawers", async () => {
  api.dreamCenter.mockResolvedValue({
    ...center,
    targets: [center.targets[1], { kind: "companion", companionId: "roo", title: "라임", enabled: true }],
  });
  await mount(dashboard());
  expect(fold("targets").textContent).toContain("라임");
  await click(fold("targets"));
  await click(fold("advanced"));
  expect(host.textContent).not.toContain("New companion");
  expect([...host.querySelectorAll('[translate="no"]')].filter((el) => el.textContent === "라임")).toHaveLength(2);
  await click(buttons("Stop using its own models")[1]!);
  await click(buttons("Remove")[1]!);
  expect(api.saveSettings.mock.calls).toEqual([
    [env, { dream: { models: [] } }, "roo"],
    [env, { dream: { docs: { roots: [] } } }, "roo"],
  ]);
});
it("tidies enabled stores and shared memory once, then docs after the same companion releases its lock", async () => {
  const targets = [{ ...center.targets[0], lastAt: "2026-12-23T12:00:00Z" },
    { ...center.targets[1], running: false }, { kind: "docs", enabled: true, companionId: "segno" }, center.targets[2]];
  api.dreamCenter.mockResolvedValue({ ...center, targets });
  await mount(dashboard(env, [{ store: "alpha", enabled: true }, { store: "beta", enabled: false }, { store: "user.shared", enabled: true }]));
  expect(host.textContent).toContain("Upkeep healthy");
  expect(host.textContent).toContain("2026-12-23T12:00:00Z · Shared memory");
  expect(host.querySelector("[role=alert]")).toBeNull();
  vi.useFakeTimers();
  try {
    api.dreamCenter.mockResolvedValueOnce({ ...center, targets: [center.targets[1], targets[2]] });
    await click(buttons("Tidy now")[0]!);
    expect(api.dream.mock.calls).toEqual([[env, "alpha"]]);
    expect(api.dreamNow.mock.calls).toEqual([[env, { kind: "user" }], [env, { kind: "companion", companionId: "segno" }]]);
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(api.dreamNow).toHaveBeenLastCalledWith(env, { kind: "docs", companionId: "segno" });
  } finally { vi.useRealTimers(); }
});
it("keeps failed projects, shared and companion runs visible with Segno off and supports project controls", async () => {
  api.dreamCenter.mockResolvedValue({ ...center, targets: [{ kind: "user", enabled: true, lastStatus: "failed" },
    { ...center.targets[1], running: false, enabled: false, lastStatus: "crashed" }] });
  await mount(dashboard(env, [{ store: "alpha", enabled: false, lastRun: { status: "failed", reason: "/private" } }]));
  expect(host.textContent).toContain("Review suggestions yourself");
  expect(host.querySelector("[role=alert]")?.textContent).toContain("alpha, Shared memory, Segno · Memory");
  expect(host.textContent).not.toContain("/private");
  await click(fold("targets"));
  await click(host.querySelector<HTMLElement>('[aria-label="Automatic upkeep · alpha"]')!);
  expect(api.config).toHaveBeenCalledWith(env, { store: "alpha", enabled: true });
  await click(host.querySelector<HTMLElement>('[aria-label="Run now"]')!);
  expect(api.dream).toHaveBeenCalledWith(env, "alpha");
});

it("waits for a connection, then ignores late replies from the previous environment", async () => {
  const screen = (environmentId: MemoryPageData["environmentId"]) => (
    <>
      {dashboard(environmentId)}
      <MePages environmentId={environmentId} shared={[]} refresh={vi.fn()} />
    </>
  );
  const rerender = await mount(screen(null));
  expect(api.dreamCenter).not.toHaveBeenCalled();
  expect(api.mePages).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Could not");
  const oldCenter = Promise.withResolvers<unknown>();
  const oldPages = Promise.withResolvers<unknown>();
  api.dreamCenter.mockReturnValueOnce(oldCenter.promise);
  api.mePages.mockReturnValueOnce(oldPages.promise);
  await rerender(screen(env));
  await rerender(screen("other" as typeof env));
  await act(async () => {
    oldCenter.reject(new Error("stale"));
    oldPages.resolve({ companions: [{ id: "old", title: "Old private data", pages: [] }] });
  });
  expect(host.textContent).toContain("Roo · Documents");
  expect(host.textContent).toContain("Habits");
  expect(host.textContent).not.toMatch(/Could not|Old private data/);
  await rerender(screen(null));
  expect(host.textContent).not.toMatch(/Roo · Documents|Habits/);
});

it("recovers status failures in place and keeps the advanced search switch connected", async () => {
  api.dreamCenter.mockRejectedValueOnce(new Error("offline"));
  const data = {
    environmentId: env, stores: [], reloadStores: vi.fn(), status: null,
    searchConfig: { route: "gateway", effectiveRoute: "gateway", rerank: false },
    setSearchConfig: vi.fn(), reloadSearchConfig: vi.fn(),
  } as unknown as MemoryPageData;
  await mount(<DreamView data={data} onOpenStore={vi.fn()} onTop={vi.fn()} />);
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Could not read upkeep status");
  await click(buttons("Try again")[0]!);
  expect(data.reloadStores).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Latest upkeep");
  expect(fold("advanced").textContent).toContain("Rubato default search");
  expect(host.querySelector('[aria-label="Refine matches"]')).toBeNull();
  await click(fold("advanced"));
  await click(host.querySelector<HTMLElement>('[aria-label="Refine matches"]')!);
  expect(api.config).toHaveBeenCalledWith(env, { searchRerank: true });
  expect(data.reloadSearchConfig).toHaveBeenCalledOnce();
});
