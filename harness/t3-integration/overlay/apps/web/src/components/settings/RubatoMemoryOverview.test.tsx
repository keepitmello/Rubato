// @vitest-environment jsdom
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { RubatoMemoryPage } from "./RubatoMemoryPage";

const api = vi.hoisted(() => ({
  navigate: vi.fn(), route: {} as Record<string, string>, send: vi.fn(), summary: vi.fn(),
  center: vi.fn(), file: vi.fn(), memory: vi.fn(), search: vi.fn(), pages: vi.fn(),
}));
vi.mock("gt-react", async (importOriginal) => ({ ...(await importOriginal<typeof import("gt-react")>()), useGT: () => (text: string) => text }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => api.navigate, useSearch: () => useSyncExternalStore((notify) => { window.addEventListener("test-route", notify); return () => window.removeEventListener("test-route", notify); }, () => api.route) }));
vi.mock("../../state/entities", () => ({ useProjects: () => [] }));
vi.mock("../../state/rubatoCompanion", () => ({ useRubatoCompanion: () => ({ companions: [] }) }));
vi.mock("../ui/input", () => ({ Input: ({ onChange }: { onChange: (event: unknown) => void }) => <button data-search-trigger="" onClick={() => onChange({target:{value:"tea"}})}>Search</button> }));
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
vi.mock("./RubatoMemoryDream", () => ({ DreamView: () => <div>Dream opened</div>, ProposalsView: () => <div>Proposals opened</div> }));
vi.mock("./RubatoMemoryProjects", () => ({}));
vi.mock("./RubatoUserMemory", () => ({
  UserMemoryPanel: ({ highlight }: { highlight: string }) => <div>Selected: {highlight}</div>,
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
  api.navigate.mockImplementation(({ search }) => { api.route = search; window.dispatchEvent(new Event("test-route")); });
  api.summary.mockReturnValue({ pendingCount: 2 });
  api.memory.mockImplementation(async (_, id = "segno") => ({
    id, title: id === "segno" ? "Segno" : "Roo", records: [], weekly: [], entities: [],
    about: [{ id: "note", kind: "user", text: "A memory" }],
    status: { sections: [{ title: "Work", items: [{ id: "item", text: "Open task" }] }] },
    questions: { items: id === "segno" ? [{ id: "ask", text: "Tea?" }] : [] },
  }));
  api.center.mockResolvedValue({ targets: [
    { kind: "user", title: "Me", error: "host unavailable" },
    { kind: "companion", companionId: "segno", title: "Segno", lastStatus: "failed" },
    { kind: "docs", companionId: "roo", title: "Roo", lastStatus: "crashed", lastAt: new Date().toISOString() },
  ] });
  api.pages.mockResolvedValue({ companions: ["segno", "roo"].map((id) => ({ id, title: id, pages: [
    { path: "memory/user.md", title: `${id} bio`, text: "Biography", revision: "1" },
    { path, title: `${id} topic`, text: "tea", description: "Brewing tea" }, { path: "memory/work/rules.md", title: "Rules", text: "work" },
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

it("opens each subject from a single rail and counts only unanswered questions", async () => {
  await mount();
  expect(find("About me").getAttribute("aria-current")).toBe("page");
  expect(find("Segno").textContent).toContain("1");
  expect(find("Improvement proposals").textContent).toContain("2");
  expect(host.querySelector('[aria-label="Dream failed"]')).toBeTruthy();
  expect(host.textContent).not.toContain("host unavailable");
  await click("Memory (Dream)");
  expect(host.textContent).toContain("Dream opened");
  await click("Improvement proposals");
  expect(host.textContent).toContain("Proposals opened");
  await click("Segno");
  await click("Answer");
  expect(document.activeElement).toBe(host.querySelector("textarea"));
});
it("keeps the selected companion through topic detail and keyboard return, without exposing work pages", async () => {
  api.route = { view: "segno" };
  api.file.mockResolvedValueOnce({ content: "# roo topic\r\nroo body", updatedAt: null });
  await mount();
  await click("Roo");
  expect(host.textContent).not.toContain("segno topic");
  expect(host.textContent).not.toContain("Needs your reply");
  expect(host.textContent).toContain("What it remembers");
  expect(host.textContent).toContain("roo bio");
  expect(host.textContent).not.toContain("Between the two of you");
  expect(host.querySelectorAll("[data-topic]")).toHaveLength(1);
  expect(host.querySelector('[data-topic="memory/work/rules.md"]')).toBeNull();
  await act(async () => { find("roo topic", "[data-topic]").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })); });
  expect(host.querySelector("article")?.textContent).toBe("roo body");
  expect(host.textContent).not.toContain(path);
  expect(host.textContent).not.toContain("Topics·");
  await click("Roo", "[data-rubato-memory-page] nav + div button");
  expect(document.activeElement).toBe(find("roo topic", "[data-topic]"));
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
