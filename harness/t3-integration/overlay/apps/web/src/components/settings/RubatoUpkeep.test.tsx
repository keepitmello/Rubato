// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CompanionNote, useCompanionNotes } from "./RubatoMePages";
import { CompanionUpkeep } from "./RubatoCompanionUpkeep";
import { useRubatoCompanion } from "../../state/rubatoCompanion";
import { useDreamCenter, DreamNow } from "./RubatoDreamControls";
import { DreamView, ProposalsView } from "./RubatoMemoryDream";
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
  const Part = ({ title, children, actions, aside, subtitle }: { subtitle?: ReactNode; title?: ReactNode; children?: ReactNode; actions?: ReactNode; aside?: ReactNode }) =>
    <div>{title}{subtitle}{aside}{children}{actions}</div>;
  const Row = ({ onClick, value, ...props }: { onClick?: () => void; value?: ReactNode }) => <div><button onClick={onClick}>{value}</button><Part {...props} /></div>;
  return { MemoryHeader: Part, Loading: () => null, BackLink: Part, MemorySection: Part, MemoryList: Part, ListRow: Part, Muted: Part, Quiet: Part, RowTitle: Part,
    Dots: ({ parts }: { parts: unknown[] }) => <span>{parts.filter((v) => typeof v === "string").join(" · ")}</span>, MemoryCard: Part, MemoryRow: Row, reportError: vi.fn(), shortStamp: (stamp: string) => stamp };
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
const bySelector = <T extends HTMLElement = HTMLButtonElement>(selector: string) => host.querySelector<T>(selector)!;
const click = async (button: HTMLElement) => { await act(async () => button.click()); };
function Note({ environmentId }: { environmentId: MemoryPageData["environmentId"] }) {
  const { notes, reload } = useCompanionNotes(environmentId, address.companionId);
  const note = notes?.[0];
  return note ? <CompanionNote page={note} environmentId={environmentId} companionId={address.companionId}
    shared={[{ path: "notes/one.md", text: "Example" } as UserMemoryItem]} refresh={reload} onDeleted={vi.fn()}>{note.title}</CompanionNote> : null;
}
async function openPage() {
  await mount(<Note environmentId={env} />);
  expect(host.textContent).not.toContain("memory/user.md");
  expect(host.textContent).not.toContain(address.path);
  expect(host.querySelector("textarea")).toBeNull();
}
it.each([false, true])("shares only the confirmed text, link existing: %s", async (link) => {
  await openPage();
  await click(bySelector('[data-me-action="select"]'));
  const field = bySelector<HTMLTextAreaElement>("textarea");
  expect(bySelector('[data-me-action="share"]').disabled).toBe(true);
  await act(async () => {
    field.focus();
    field.setSelectionRange(7, 21);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await click(bySelector('[data-me-action="share"]'));
  expect(api.meShare).not.toHaveBeenCalled();
  if (link) await click([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Pick existing")!);
  await click(bySelector('[data-me-action="confirm"]'));
  expect(api.meShare).toHaveBeenCalledWith(env, { ...address, selection: "just this\r\nline", confirmed: true, ...(link ? { sharedPath: "notes/one.md" } : {}) });
  expect(api.mePages).toHaveBeenCalledTimes(2);
});
it("keeps a stale draft visible and does not share on edit or forget", async () => {
  await openPage();
  await click(bySelector('[data-me-action="edit"]'));
  const field = bySelector<HTMLTextAreaElement>("textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "draft");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  api.meEdit.mockRejectedValueOnce(new Error("memory-conflict"));
  await click(bySelector('[data-me-action="confirm"]'));
  expect(api.meEdit).toHaveBeenCalledWith(env, { ...address, text: "draft" });
  expect(field.value).toBe("draft");
  expect(host.querySelector("[role=alert]")).not.toBeNull();
  await click(bySelector('[data-me-action="cancel"]'));
  await click(bySelector('[data-me-action="forget"]'));
  expect(api.meEdit).toHaveBeenCalledTimes(1);
  await click(bySelector('[data-me-action="confirm"]'));
  expect(api.meEdit).toHaveBeenLastCalledWith(env, { ...address, text: null });
  expect(api.meShare).not.toHaveBeenCalled();
});
const openCompanion = vi.fn();
function Dashboard({ supplied }: { supplied: MemoryPageData }) {
  const state = useDreamCenter(supplied.environmentId);
  const data = { ...supplied, ...state };
  if (!data.environmentId) return null;
  return <>
    <DreamView data={data} onTop={vi.fn()} onOpenStore={vi.fn()} onCompanion={openCompanion} />
    <ProposalsView data={data} summary={{ reviewDelayed: api.delayed } as never} />
  </>;
}
function dashboard(environmentId: MemoryPageData["environmentId"] = env, stores: unknown[] = []) {
  const data = { environmentId, stores, records: new Map(), status: null, searchConfig: null, setStores: vi.fn(), reloadStores: vi.fn() } as unknown as MemoryPageData;
  return <Dashboard supplied={data} key={environmentId} />;
}
const byText = (text: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === text)!;
const fold = (section: string) => host.querySelector<HTMLButtonElement>(`#rubato-upkeep-${section} button`)!;
it("shows failure scope but not paths, then routes individual runs and toggles suggestions", async () => {
  api.delayed = true;
  await mount(dashboard());
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Roo · Documents");
  expect(host.textContent).not.toMatch(/No folder|\/docs/);
  expect(host.querySelector('[data-upkeep-health="healthy"]')).toBeNull();
  expect(host.querySelector('[data-improvement-state="segno-first"]')).toBeTruthy();
  expect(host.querySelector("[data-improvement-delayed]")).toBeTruthy();
  expect(bySelector("[data-upkeep-run-all]").disabled).toBe(true);
  expect(fold("targets")).toBeNull();
  expect(fold("advanced").getAttribute("aria-expanded")).toBe("false");
  await click(byText("Run history"));
  expect(host.textContent).toContain("No folder");
  await click(byText("Dream now"));
  expect(api.dreamNow).toHaveBeenCalledWith(env, { kind: "user" });
  api.dreamCenter.mockResolvedValue({ ...center, selfImprovementEnabled: false });
  await click(host.querySelector<HTMLElement>("[role=switch]")!);
  expect(api.config).toHaveBeenCalledWith(env, { selfImprovementEnabled: false });
  expect(host.querySelector("[role=switch]")!.getAttribute("aria-checked")).toBe("false");
});
it("respects the environment lock", async () => {
  api.dreamCenter.mockResolvedValue({ ...center, selfImprovementDisabledByEnv: true });
  await mount(dashboard());
  expect(host.querySelector('[data-improvement-state="env-disabled"]')).toBeTruthy();
  await click(host.querySelector<HTMLElement>("[role=switch]")!);
  expect(api.config).not.toHaveBeenCalled();
});
it("uses the dashboard name even for a nameless profile and targets its ID in the shared editor", async () => {
  api.dreamCenter.mockResolvedValue({
    ...center,
    targets: [center.targets[1], { kind: "companion", companionId: "roo", title: "라임", enabled: true }],
  });
  await mount(dashboard());
  expect(host.textContent).toContain("라임");
  expect(host.textContent).toContain("1 folder");
  expect(host.textContent).not.toContain("1 folders");
  expect(host.textContent).not.toContain("New companion");
  const label = [...host.querySelectorAll('[translate="no"]')].find((el) => el.textContent === "라임")!;
  await click(label.parentElement!.parentElement!.querySelector("button")!);
  expect(openCompanion).toHaveBeenCalledWith("roo");
  dispose();
  function Editor() {
    const state = useDreamCenter(env);
    const profile = useRubatoCompanion().companions[1]!;
    return <><CompanionUpkeep companion={profile} state={state} /><DreamNow environmentId={env} state={state} companionId={profile.id} /></>;
  }
  await mount(<Editor />);
  await click(byText("Run document cleanup"));
  await click(byText("Dream now"));
  expect(api.dreamNow.mock.calls).toEqual([[env, { kind: "docs", companionId: "roo" }], [env, { kind: "companion", companionId: "roo" }]]);
  await click(bySelector('[data-companion-clear-models="roo"]'));
  await click(bySelector('[data-companion-remove-root="/docs"]'));
  expect(api.saveSettings.mock.calls).toEqual([
    [env, { dream: { models: [] } }, "roo"],
    [env, { dream: { docs: { roots: [] } } }, "roo"],
  ]);
});
it("omits companion homes known only from the memory records when counting projects", async () => {
  const lastRun = { status: "done", finishedAt: "2026-12-23T12:00:00Z" };
  const data = {
    environmentId: env, stores: [
      { store: "app", roots: ["/work/app"], files: 3, lastRun },
      { store: "notes", roots: ["/work/notes/"], files: 2, lastRun },
    ], records: new Map([["roo", { home: "/work/notes" }]]), status: null, searchConfig: null,
  } as unknown as MemoryPageData;
  api.dreamCenter.mockResolvedValue({ ...center, targets: [center.targets[0]] });
  await mount(<Dashboard supplied={data} />);
  expect(host.textContent).toContain("Projects 1 · Me");
});
it("runs enabled stores and personal memory once, then docs after the same companion releases its lock", async () => {
  const targets = [{ ...center.targets[0], lastAt: "2026-12-23T12:00:00Z" },
    { ...center.targets[1], running: false }, { kind: "docs", enabled: true, companionId: "segno" }, center.targets[2]];
  api.dreamCenter.mockResolvedValue({ ...center, targets });
  await mount(dashboard(env, [{ store: "alpha", enabled: true }, { store: "beta", enabled: false }, { store: "user.shared", enabled: true }]));
  expect(host.querySelector('[data-upkeep-health="healthy"]')).toBeTruthy();
  expect(host.textContent).toContain("2026-12-23T12:00:00Z · Me");
  expect(host.querySelector("[role=alert]")).toBeNull();
  vi.useFakeTimers();
  try {
    api.dreamCenter.mockResolvedValueOnce({ ...center, targets: [center.targets[1], targets[2]] });
    await click(bySelector("[data-upkeep-run-all]"));
    expect(api.dream.mock.calls).toEqual([[env, "alpha"]]);
    expect(api.dreamNow.mock.calls).toEqual([[env, { kind: "user" }], [env, { kind: "companion", companionId: "segno" }]]);
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(api.dreamNow).toHaveBeenLastCalledWith(env, { kind: "docs", companionId: "segno" });
  } finally { vi.useRealTimers(); }
});
it("keeps failed projects, shared and companion runs visible with Segno off without exposing private paths", async () => {
  api.dreamCenter.mockResolvedValue({ ...center, targets: [{ kind: "user", enabled: true, lastStatus: "failed" },
    { ...center.targets[1], running: false, enabled: false, lastStatus: "crashed" }] });
  await mount(dashboard(env, [{ store: "alpha", enabled: false, lastRun: { status: "failed", reason: "/private" } }]));
  expect(host.querySelector('[data-improvement-state="self-review"]')).toBeTruthy();
  expect(host.querySelector("[role=alert]")?.textContent).toContain("alpha, Me, Segno · Memory");
  expect(host.textContent).not.toContain("/private");
  expect(fold("targets")).toBeNull();
});

it("waits for a connection, then ignores late replies from the previous environment", async () => {
  const screen = (environmentId: MemoryPageData["environmentId"]) => (
    <>
      {dashboard(environmentId)}
      <Note environmentId={environmentId} />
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
    environmentId: env, stores: [], records: new Map(), reloadStores: vi.fn(), status: null,
    searchConfig: { route: "gateway", effectiveRoute: "gateway", rerank: false },
    setSearchConfig: vi.fn(), reloadSearchConfig: vi.fn(),
  } as unknown as MemoryPageData;
  await mount(<Dashboard supplied={data} />);
  expect(host.querySelector("[role=alert]")).toBeTruthy();
  await click(bySelector("[data-upkeep-retry]"));
  expect(data.reloadStores).toHaveBeenCalledOnce();
  expect(host.querySelector("[data-upkeep-latest]")).toBeTruthy();
  expect(fold("advanced").textContent?.trim().length).toBeGreaterThan(0);
  expect(host.querySelector("[data-memory-search-rerank]")).toBeNull();
  await click(fold("advanced"));
  await click(bySelector("[data-memory-search-rerank]"));
  expect(api.config).toHaveBeenCalledWith(env, { searchRerank: true });
  expect(data.reloadSearchConfig).toHaveBeenCalledOnce();
});
