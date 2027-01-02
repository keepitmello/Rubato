// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { memoryApi } from "./memoryApi";
import { SettingsRubatoMemoryRouteScreen } from "./SettingsRubatoMemoryRouteScreen";

const state = vi.hoisted(() => ({
  projects: [{ environmentId: "Mac", workspaceRoot: "/work", title: "Project" }],
  environmentId: "Mac", saveFile: vi.fn(), search: vi.fn(),
}));
vi.mock("../../state/entities", () => ({ useProjects: () => state.projects }));
vi.mock("../settings/settings-environment-filter", () => ({ useSettingsEnvironmentFilter: () => ({
  availableTargets: [{ environmentId: state.environmentId }], selectedTargets: [{ environmentId: state.environmentId }],
}) }));
vi.mock("./memoryApi", () => ({ memoryApi: {
  stores: async () => ({ stores: [] }),
  files: async () => ({ files: [{ path: "note.md", title: "Note", kind: "other" }] }),
  file: async () => ({ content: "Previous note", revision: "v1", truncated: false }),
  saveFile: state.saveFile, search: state.search,
} }));
vi.mock("../companions/rubatoHttp", () => ({ isRubatoRequestError: () => false }));
vi.mock("gt-react-native", () => ({ useLocale: () => "en" }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("react-native", () => ({
  StyleSheet: { hairlineWidth: 1 }, Pressable: "button", View: ({ children }: { children: ReactNode }) => children,
  FlatList: ({ data, renderItem, ListHeaderComponent, ListEmptyComponent }: { data: {key: string}[]; renderItem: (entry: unknown) => ReactNode; ListHeaderComponent?: ReactNode; ListEmptyComponent?: ReactNode }) =>
    createElement("div", null, ListHeaderComponent, data.length === 0 ? ListEmptyComponent : null, data.map((item, index) => createElement("div", { key: item.key }, renderItem({ item, index })))),
}));
vi.mock("../settings/components/SettingsEnvironmentFilterHeader", () => ({ useSettingsEnvironmentMenu: () => ({}) }));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: ({ children, refresh }: { children: ReactNode; refresh?: { onPress: () => void } }) =>
  createElement("div", null, refresh && createElement("button", { onClick: refresh.onPress }, "Refresh"), children) }));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: ({ children }: { children: ReactNode }) => children }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: ({ children }: { children: ReactNode }) => children }));
vi.mock("../../components/ui/KeyboardSheetBody", () => ({ KeyboardSheetBody: ({ toolbar, children }: { toolbar: ReactNode; children: ReactNode }) => createElement("div", null, toolbar, children) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => children,
  AppTextInput: ({ value, onChangeText }: { value: string; onChangeText: (text: string) => void }) =>
    createElement("textarea", { value, onChange: () => {}, onInput: (event: { currentTarget: HTMLTextAreaElement }) => onChangeText(event.currentTarget.value) }),
}));
vi.mock("../../components/ui/Button", () => ({ Button: ({ label, onPress }: { label: string; onPress: () => void }) => createElement("button", { onClick: onPress }, label) }));
vi.mock("../../components/ui/RowPressable", () => ({ RowPressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => createElement("button", { onClick: onPress }, children) }));
vi.mock("../../components/ui/Dialog", () => ({ confirm: vi.fn() }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/Notice", () => ({ Notice: ({ message }: { message: string }) => message }));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: ({ title }: { title: string }) => title }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/SearchField", () => ({
  SearchField: ({ value, onChangeText }: { value: string; onChangeText: (text: string) => void }) =>
    createElement("input", { value, onChange: () => {}, onInput: (e: { currentTarget: HTMLInputElement }) => onChangeText(e.currentTarget.value) }),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({ SegmentedControl: () => null }));

it("keeps the actual memory editor draft on a project list update, but closes it when switching computers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.environmentId = "Mac";
  state.saveFile.mockResolvedValue({ content: "Unsaved edit", revision: "v2" });
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => act(async () => { root.render(createElement(SettingsRubatoMemoryRouteScreen)); });
  const choose = (label: string) => act(async () => {
    const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(label));
    expect(button).toBeDefined();
    button!.click();
  });
  try {
    await render();
    await choose("Note");
    await choose("Edit");
    const field = host.querySelector("textarea")!;
    await act(async () => {
      field.value = "Unsaved edit";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    state.projects = [{ ...state.projects[0]!, title: "Renamed project" }];
    await render();
    expect(host.querySelector("textarea")?.value).toBe("Unsaved edit");
    await choose("Save");
    expect(state.saveFile).toHaveBeenCalledWith("Mac", expect.objectContaining({ path: "note.md", content: "Unsaved edit", revision: "v1" }));
    await choose("Edit");
    state.environmentId = "PC";
    await render();
    expect(host.querySelector("textarea")).toBeNull();
    expect(state.saveFile).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(["pending", "visible"] as const)("keeps a %s full-text match when project metadata refreshes on the same computer", async (stage) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.environmentId = "Mac";
  state.projects = [{ environmentId: "Mac", workspaceRoot: "/work", title: "Project" }];
  const response = { results: [{ store: "user.shared", path: "note.md", preview: "A cobalt detail in the body" }] };
  let finish!: (value: typeof response) => void;
  state.search.mockReset().mockImplementationOnce(() => new Promise<typeof response>(resolve => { finish = resolve; }))
    .mockResolvedValue({ results: [] });
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => act(async () => { root.render(createElement(SettingsRubatoMemoryRouteScreen)); });
  const settle = () => act(async () => { finish(response); });
  try {
    await render();
    const field = host.querySelector("input")!;
    await act(async () => {
      field.value = "cobalt";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(state.search).toHaveBeenCalledTimes(1);
    if (stage === "visible") {
      await settle();
      expect(host.textContent).toContain("A cobalt detail in the body");
    }
    state.projects = [{ ...state.projects[0]!, title: "Renamed project" }];
    await render();
    if (stage === "pending") await settle();
    expect(host.querySelector("input")?.value).toBe("cobalt");
    expect(host.textContent).toContain("A cobalt detail in the body");
    expect(state.search).toHaveBeenCalledTimes(1);

    state.environmentId = "PC";
    await render();
    expect(host.textContent).not.toContain("A cobalt detail in the body");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(state.search).toHaveBeenLastCalledWith("PC", "cobalt", expect.anything());
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["cobalt", "note"])("distinguishes a failed full-text search for %s from no matches and retries it", async (query) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.environmentId = "Mac";
  state.search.mockReset().mockRejectedValueOnce(new Error("The Mac did not answer in time."))
    .mockResolvedValueOnce({ results: [{ store: "user.shared", path: "note.md", preview: "The recovered body match" }] });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(SettingsRubatoMemoryRouteScreen)); });
    await act(async () => {
      const input = host.querySelector("input")!;
      input.value = query;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(host.textContent).not.toContain("No matching memories");
    expect(host.textContent).toContain("Could not search memory contents");
    if (query === "note") expect(host.textContent).toContain("Note");
    const retry = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Retry");
    expect(retry).toBeDefined();
    await act(async () => { retry!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(state.search).toHaveBeenCalledTimes(2);
    expect(state.search).toHaveBeenLastCalledWith("Mac", query, expect.anything());
    expect(host.textContent).toContain("The recovered body match");
    expect(host.textContent).not.toContain("Could not search memory contents");

    state.search.mockResolvedValueOnce({ results: [] });
    await act(async () => {
      const input = host.querySelector("input")!;
      input.value = "unknown";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(host.textContent).toContain("No matching memories");
    expect(host.textContent).not.toContain("Could not search memory contents");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["user.shared", false], ["project", false], ["project", true],
] as const)("does not report missing memories as an empty or complete list when %s fails (other rows: %s)", async (failedStore, hasOtherRows) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.environmentId = "Mac";
  const stores = vi.spyOn(memoryApi, "stores").mockResolvedValue({ stores: failedStore === "project" ? [{
    store: "project", empty: false, files: 1, roots: ["/work"], home: false, enabled: true, lastChangeAt: null,
  }] : [] });
  let fail = true;
  const files = vi.spyOn(memoryApi, "files").mockImplementation(async (_env, store) => {
    if (fail && store === failedStore) throw new Error("The Mac did not answer in time.");
    const title = store === failedStore ? "Recovered note" : "Available note";
    return { store, truncated: false, files: store === failedStore || hasOtherRows ? [{
      path: "note.md", title, description: null, kind: "other", changedAt: null, writer: null,
    }] : [] };
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(SettingsRubatoMemoryRouteScreen)); });
    expect(host.textContent).not.toContain("No memories yet");
    expect(host.textContent).toContain("Could not load all memories");
    if (hasOtherRows) expect(host.textContent).toContain("Available note");

    fail = false;
    const refresh = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Refresh")!;
    await act(async () => { refresh.click(); });
    expect(host.textContent).toContain("Recovered note");
    expect(host.textContent).not.toContain("Could not load all memories");
    if (hasOtherRows) expect(host.textContent).toContain("Available note");

    files.mockImplementation(async (_env, store) => ({ store, truncated: false, files: [] }));
    await act(async () => { refresh.click(); });
    expect(host.textContent).toContain("No memories yet");
  } finally {
    act(() => root.unmount());
    stores.mockRestore();
    files.mockRestore();
    vi.unstubAllGlobals();
  }
});
