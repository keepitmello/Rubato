// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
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
  FlatList: ({ data, renderItem, ListHeaderComponent }: { data: {key: string}[]; renderItem: (entry: unknown) => ReactNode; ListHeaderComponent?: ReactNode }) =>
    createElement("div", null, ListHeaderComponent, data.map((item, index) => createElement("div", { key: item.key }, renderItem({ item, index })))),
}));
vi.mock("../settings/components/SettingsEnvironmentFilterHeader", () => ({ useSettingsEnvironmentMenu: () => ({}) }));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: ({ children }: { children: ReactNode }) => children }));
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
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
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
