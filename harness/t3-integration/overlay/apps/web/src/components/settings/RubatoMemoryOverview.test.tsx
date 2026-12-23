// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { RubatoMemoryPage } from "./RubatoMemoryPage";

const api = vi.hoisted(() => ({
  navigate: vi.fn(), route: {} as Record<string, string>, send: vi.fn(), summary: vi.fn(),
  center: vi.fn(), file: vi.fn(), memory: vi.fn(), search: vi.fn(), pages: vi.fn(),
}));
vi.mock("gt-react", async (importOriginal) => ({ ...(await importOriginal<typeof import("gt-react")>()), useGT: () => (text: string) => text }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => api.navigate, useSearch: () => api.route }));
vi.mock("../../state/rubatoWorkMemory", () => ({ useWorkMemoryLinks: () => [] }));
vi.mock("../../rubatoI18n", () => ({ uiText: (text: string) => text, uiLanguage: () => "en", subscribeUiLanguage: () => () => {} }));
vi.mock("../../state/rubatoMemory", () => ({
  USER_STORE: "user.shared",
  rubatoMemory: {
    stores: async () => ({ stores: [{ store: "Studio", enabled: true, files: 1, running: null, lastRun: { status: "failed", runId: "r" } }] }),
    status: async () => null, searchConfig: async () => null, dreamCenter: api.center, mePages: api.pages,
    userView: async () => ({ count: 1, topics: [{ items: [{ path: "shared.md", text: "Shared note" }] }] }),
    insights: async () => ({ changes: { days: 7, projects: [] }, projects: {}, overlaps: { segno: { value: { pairs: [{ line: "note", shared: "shared.md", relation: "conflict" }] } } } }),
    search: async () => ({ results: [] }),
  },
}));
vi.mock("../../state/rubatoSegnoMemory", () => ({
  rubatoSegnoMemory: {
    companions: async () => ({ companions: [{ id: "segno", title: "Segno", hasMemory: true }, { id: "roo", title: "Roo", hasMemory: true }] }),
    memory: api.memory, file: api.file, history: async () => ({ commits: [] }), search: api.search,
  },
  answerText: (question: string, answer: string) => `${question}: ${answer}`,
  useCompanionSender: () => ({ ready: true, send: api.send }),
}));
vi.mock("./RubatoSkillProposals", () => ({ useSkillProposalSummary: api.summary }));
vi.mock("./RubatoMemorySettings", () => ({ useReadyEnvironmentId: () => "local" }));
vi.mock("./RubatoMemoryDream", () => ({ DreamView: () => <div>Upkeep opened</div> }));
vi.mock("./RubatoMemoryProjects", () => ({}));
vi.mock("./RubatoUserMemory", () => ({
  overlapKey: () => "kept-overlap",
  UserMemoryPanel: ({ highlight, companion }: { highlight: string; companion: { onKeep: () => void } }) =>
    <div>Selected: {highlight}<button onClick={companion.onKeep}>Keep both</button></div>,
  PersonalitySection: () => null,
}));
vi.mock("../ChatMarkdown", () => ({ default: ({ text }: { text: string }) => <article>{text}</article> }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../../confirmDialog", () => ({}));
vi.mock("./settingsLayout", () => ({ SettingsPageContainer: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("./RubatoSettingsPatterns", () => ({
  RubatoFilterBar: ({ options, onValueChange, onSearchChange }: {
    options: { label: string; value: string }[]; onValueChange: (id: string) => void; onSearchChange?: (text: string) => void;
  }) => <nav>{options.map((item) => <button key={item.value} data-nav-value={item.value} onClick={() => onValueChange(item.value)}>{item.label}</button>)}
    {onSearchChange && <button data-search-trigger="" onClick={() => onSearchChange("tea")}>Search</button>}</nav>,
}));

const path = "memory/areas/tea.md";
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const mount = async () => { await act(async () => root.render(<RubatoMemoryPage />)); };
const find = (label: string, selector = "button, [data-opens]") => [...host.querySelectorAll<HTMLElement>(selector)].find((item) => item.textContent?.includes(label))!;
const click = async (label: string, selector?: string) => { await act(async () => find(label, selector).click()); };
const clickEl = async (selector: string) => { await act(async () => host.querySelector<HTMLElement>(selector)!.click()); };
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  api.route = {};
  api.summary.mockReturnValue({ pendingCount: 2 });
  api.memory.mockImplementation(async (_, id = "segno") => ({
    id, title: id === "segno" ? "Segno" : "Roo", records: [], weekly: [], entities: [],
    about: [{ id: "note", kind: "user", text: "Private note" }],
    status: { sections: [{ title: "Work", items: [{ id: "item", text: "Open task" }] }] },
    questions: { items: id === "segno" ? [{ id: "ask", text: "Tea?" }] : [] },
  }));
  api.center.mockResolvedValue({ targets: [
    { kind: "user", title: "Shared memory", error: "host unavailable" },
    { kind: "companion", companionId: "segno", title: "Segno", lastStatus: "failed" },
    { kind: "docs", companionId: "roo", title: "Roo", lastStatus: "crashed", lastAt: new Date().toISOString() },
  ] });
  api.pages.mockResolvedValue({ companions: ["segno", "roo"].map((id) => ({ id, pages: [
    { path, title: `${id} topic`, description: "Brewing tea" }, { path: "memory/work/rules.md", title: "Rules" },
  ] })) });
  api.file.mockImplementation(async (_, _path, id) => ({ content: `---\nprivate: true\n---\n# ${id} topic\n${id} body` }));
  api.search.mockImplementation(async (_, _query, id) => ({ results: [{ path, line: 1, text: `${id} tea` }] }));
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("combines all failures with suggestions, a question and an overlap; opens upkeep", async () => {
  await mount();
  expect(host.querySelector("#memory-needs-review")).toBeTruthy();
  expect(host.querySelector('[data-memory-summary="me"]')?.textContent).toContain("2");
  const companionsCard = host.querySelector('[data-memory-summary="companions"]');
  expect(companionsCard?.textContent).toContain("2");
  expect(companionsCard?.textContent).toContain("Segno, Roo");
  expect(host.querySelector('[data-memory-summary="upkeep"] [data-upkeep-state="failed"]')?.textContent).toContain("4");
  expect(host.textContent).not.toContain("host unavailable");
  expect(host.querySelector("[data-needs-expand]")?.textContent).toContain("7");
  await clickEl("[data-needs-expand]");
  for (const text of ["Studio", "Shared memory", "Segno", "Roo · Documents"]) expect(find(text, "[data-opens]")?.textContent).toBeTruthy();
  await click("Roo · Documents");
  expect(host.textContent).toContain("Upkeep opened");
  await clickEl('[data-nav-value="home"]');
  await clickEl('[data-need-kind="improvements"]');
  expect(host.textContent).toContain("Upkeep opened");
});
it("opens the answer field and sends an overlap to its exact shared item", async () => {
  await mount();
  await clickEl("[data-need-answer]");
  expect(document.activeElement).toBe(host.querySelector("textarea"));
  await clickEl('[data-need-kind="overlap"][data-overlap-relation="conflict"]');
  expect(host.textContent).toContain("Selected: shared.md");
  await click("Keep both");
  await clickEl('[data-nav-value="home"]');
  expect(host.querySelector('[data-need-kind="overlap"]')).toBeNull();
});
it("keeps the selected companion through topic detail and keyboard return, without exposing work pages", async () => {
  api.route = { view: "segno" };
  api.file.mockResolvedValueOnce({ content: "# roo topic\r\nroo body", updatedAt: null });
  await mount();
  await clickEl('[data-nav-value="roo"]');
  expect(host.textContent).not.toContain("segno topic");
  expect(host.textContent).not.toContain("Rules");
  await act(async () => { find("roo topic").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })); });
  expect(host.querySelector("article")?.textContent).toBe("roo body");
  expect(host.textContent).not.toContain(path);
  expect(host.textContent).not.toContain("Topics·");
  await click("Roo");
  expect(document.activeElement).toBe(find("roo topic"));
});
it("searches all companions, distinguishes equal paths and restores the right record", async () => {
  vi.useFakeTimers();
  api.search.mockImplementation(async (_, _query, id) => ({ results: [
    { path, line: 2, text: `description: ${id} tea` },
    { path, line: 4, text: `${id} tea` },
  ] }));
  await mount();
  await clickEl("[data-search-trigger]");
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(host.textContent).toContain("segno tea");
  expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  expect(host.textContent).not.toContain("description:");
  await click("roo tea");
  expect(api.file).toHaveBeenCalledWith("local", path, "roo");
  expect(api.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ search: { view: "segno", companion: "roo", record: path } }));
  expect(host.querySelector("article")?.textContent).toBe("roo body");
});
it("keeps partial search results and retries a failed source", async () => {
  vi.useFakeTimers();
  api.search.mockRejectedValueOnce(new Error("unavailable"));
  await mount();
  await clickEl("[data-search-trigger]");
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(host.textContent).toContain("roo tea");
  await clickEl("p button");
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(host.textContent).toContain("segno tea");
  expect(host.querySelector("p button")).toBeNull();
});

it("does not present busy or not-due as failures and retries an unreadable overview", async () => {
  api.center.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ targets: [
    { kind: "user", lastStatus: "busy", error: "busy", running: true },
    { kind: "docs", companionId: "roo", lastStatus: "not-due", error: "not-due" },
  ] });
  await mount();
  await clickEl("p button");
  expect(host.querySelector('[data-memory-summary="upkeep"] [data-upkeep-state="running"]')).toBeTruthy();
  expect(host.querySelector("p button")).toBeNull();
  expect(host.querySelectorAll('[data-need-kind="upkeep-failed"]')).toHaveLength(1);
});
