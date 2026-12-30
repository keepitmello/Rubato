// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { SettingsRubatoScheduleRouteScreen } from "./SettingsRubatoScheduleRouteScreen";

const state = vi.hoisted(() => ({
  focused: true, list: vi.fn(), revision: vi.fn(),
  machines: ["A", "B"].map(environmentId => ({ environmentId, label: environmentId, connection: { phase: "connected" } })),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => state.focused }));
vi.mock("gt-react-native", () => ({ useLocale: () => "en" }));
vi.mock("react-native", () => ({ AppState: { currentState: "active" }, StyleSheet: { hairlineWidth: 1 }, View: "div" }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: state.machines }) }));
vi.mock("../../state/entities", () => ({ useProjects: () => [], useEnvironmentServerConfig: () => null }));
vi.mock("../settings/settings-environment-filter", () => ({ useSettingsEnvironmentFilter: () => ({ availableTargets: state.machines, selectedTargets: state.machines }) }));
vi.mock("../settings/components/SettingsEnvironmentFilterHeader", () => ({ useSettingsEnvironmentMenu: () => ({}) }));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: () => null }));
vi.mock("../../lib/modelOptions", () => ({ buildModelOptions: vi.fn() }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/RowPressable", () => ({ RowPressable: () => null }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: () => null }));
vi.mock("../../components/ui/SearchField", () => ({ SearchField: () => null }));
vi.mock("./TaskDetailSheet", () => ({ TaskDetailSheet: () => null }));
vi.mock("./TaskEditorSheet", () => ({ TaskEditorSheet: () => null }));
vi.mock("./ScheduleStatusTag", () => ({ ScheduleStatusTag: () => null }));
vi.mock("./scheduleApi", () => ({ scheduleApi: { list: state.list, revision: state.revision } }));

it("stops requesting schedules from paired computers while another route covers the mounted list", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.focused = true;
  state.list.mockResolvedValue({ revision: 1, tasks: [], scheduler: { running: true } });
  state.revision.mockResolvedValue({ revision: 1 });
  const root = createRoot(document.createElement("div"));
  const render = () => act(async () => { root.render(createElement(SettingsRubatoScheduleRouteScreen)); });
  try {
    await render();
    expect(state.list.mock.calls).toEqual([["A"], ["B"]]);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(state.revision.mock.calls).toEqual([["A"], ["B"]]);
    state.list.mockClear();
    state.revision.mockClear();
    state.focused = false;
    await render();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(state.list.mock.calls.length + state.revision.mock.calls.length).toBe(0);
    state.focused = true;
    await render();
    expect(state.list.mock.calls).toEqual([["A"], ["B"]]);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
