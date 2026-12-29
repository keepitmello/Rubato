// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { SettingsBrowserAgentRouteScreen } from "./SettingsBrowserAgentRouteScreen";

const mock = vi.hoisted(() => ({
  post: vi.fn(),
  alert: vi.fn(),
  gt: (s: TemplateStringsArray) => s.join(""),
}));
function host({ children }: { children?: ReactNode }) {
  return <div>{children}</div>;
}
vi.mock("react-native", () => ({ View: host }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("gt-react-native", () => ({ useGT: () => mock.gt, useLocale: () => "ko" }));
vi.mock("../../components/ui/Dialog", () => ({ alert: mock.alert }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: host }));
vi.mock("../../components/ui/AppText", () => ({ AppText: host }));
vi.mock("../../components/ui/Button", () => ({ Button: host }));
vi.mock("../../components/ui/ListRowLayout", () => ({ ListRowLayout: host }));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: {
    label: string;
    description: string;
    selected: boolean;
    onPress: () => void;
  }) => (
    <button aria-checked={props.selected} onClick={props.onPress}>
      {props.label} {props.description}
    </button>
  ),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: host }));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: host }));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children, footer }: { children?: ReactNode; footer?: string }) => (
    <div>
      {children}
      {footer}
    </div>
  ),
}));
vi.mock("../settings/components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => null,
}));
vi.mock("../settings/settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({ selectedTargets: [{ environmentId: "mac" }] }),
}));
vi.mock("../companions/rubatoHttp", () => ({ postRubato: mock.post }));
vi.mock("../rubato-models/SettingsModelsRouteScreen", () => ({
  RubatoModelsAllocationSections: (props: { environmentId: string; browserOnly: boolean }) => (
    <div>{props.browserOnly ? props.environmentId : "all"}</div>
  ),
}));

it("keeps the saved engine and same-host model editor until a switch succeeds", async () => {
  const status = {
    backend: "ego",
    asideSupported: true,
    installed: { ego: false, aside: true },
    platform: "darwin",
  };
  mock.post
    .mockResolvedValueOnce(status)
    .mockRejectedValueOnce(new Error("private"))
    .mockResolvedValueOnce({ ...status, backend: "aside" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SettingsBrowserAgentRouteScreen />));
    const buttons = container.querySelectorAll("button");
    expect(container.textContent).toContain("두 엔진 모두 자체 브라우저를 사용합니다.");
    expect(container.textContent?.match(/설치되지 않음/g)).toHaveLength(1);
    expect(container.textContent).toContain("mac");
    await act(async () => buttons[1]!.click());
    expect(buttons[0]!.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("mac");
    expect(mock.alert).toHaveBeenCalledOnce();
    expect(JSON.stringify(mock.alert.mock.calls)).not.toContain("private");
    await act(async () => buttons[1]!.click());
    expect(buttons[1]!.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).not.toContain("mac");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
