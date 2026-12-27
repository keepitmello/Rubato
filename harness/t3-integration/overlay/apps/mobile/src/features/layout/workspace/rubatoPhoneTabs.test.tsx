// @vitest-environment jsdom
import { createRequire } from "node:module";
import { act, useLayoutEffect, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Tabs, TabSelectedEvent } from "react-native-screens";
import type { usePanGesture } from "react-native-gesture-handler";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { WorkspaceTabsProvider, useWorkspaceTabControls } from "./WorkspaceTabsContext";
import { NATIVE_WORKSPACE_TAB_SLOTS } from "./workspace-tabs-state";
import { enabledNavigationTabs } from "./navigation-tab-order";
import { WorkspaceTabSwipe } from "../../rubato-shell/WorkspaceTabSwipe";
import { TAB_SWIPE } from "../../rubato-shell/tabSwipe";
import { NativeWorkspaceTabActivityContext } from "../../../native/v5-workspace-context";
import { workspaceTabNavigationState } from "./workspace-tab-navigation";

const phone = vi.hoisted(() => ({
  host: null as ComponentProps<typeof Tabs.Host> | null,
  pan: null as Parameters<typeof usePanGesture>[0] | null,
  reset: vi.fn(),
  queued: [] as Array<() => void>,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Keyboard: { dismiss() {} },
  View: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("react-native-screens", () => ({
  Tabs: {
    Host: (props: ComponentProps<typeof Tabs.Host>) => {
      phone.host = props;
      return props.children;
    },
    Screen: ({ children }: { children: ReactNode }) => children,
  },
}));
vi.mock("react-native-gesture-handler", () => ({
  usePanGesture: (config: typeof phone.pan) => (phone.pan = config),
  GestureDetector: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: { children: ReactNode }) => children },
  useAnimatedStyle: () => ({}),
  useSharedValue: () => ({ set() {} }),
  withTiming: (value: number) => value,
  runOnJS: (fn: (step: number) => void) => (step: number) => phone.queued.push(() => fn(step)),
}));
vi.mock("../../../state/preferences", async () => ({
  mobilePreferencesAtom: (await import("effect/reactivity/Atom")).make(
    (await import("effect/reactivity/AsyncResult")).success({}),
  ),
  saveMobilePreferences: {},
}));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => () => {} }));
vi.mock("../../pull-requests/pullRequestGlyphs", () => ({ PullRequestGlyph: {} }));
vi.mock("./useWorkspaceCompose", () => ({ useWorkspaceCompose: () => null }));
vi.mock("./useSystemWorkspaceTabBar", () => ({
  useSystemWorkspaceTabBar: () => true,
  useCompactWorkspaceTabs: () => false,
}));
vi.mock("../../../components/ui/useControlTheme", () => ({ useControlTheme: () => ({ colors: {} }) }));
vi.mock("../../../native/native-layout-metrics", () => ({ useDeviceType: () => "phone" }));
vi.mock("./WorkspaceTabDock", () => ({ WorkspaceTabDock: () => null }));
vi.mock("../AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { variant: "compact" } }),
  useWorkspacePaneState: () => ({ panes: {} }),
}));
vi.mock("../adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ openWorkspaceTab: phone.reset }),
}));

// Metro resolves the two icon requires in the native tab module.
const extensions = createRequire(import.meta.url).extensions;
const png = extensions[".png"];
const { WorkspaceNativeTabs } = await (async () => {
  extensions[".png"] = () => {};
  try {
    return await import("./WorkspaceNativeTabs.ios");
  } finally {
    if (png) extensions[".png"] = png;
    else delete extensions[".png"];
  }
})();

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestIdleCallback", () => 1);
  vi.stubGlobal("cancelIdleCallback", () => {});
  const root = createRoot(document.createElement("div"));
  return {
    show: (node: ReactNode) => act(() => root.render(node)),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

afterEach(() => {
  phone.queued.length = 0;
  phone.reset.mockReset();
  vi.unstubAllGlobals();
});

it.each(["usage", "companions"] as const)(
  "a late tab notification after returning from %s does not reset the selected thread",
  (other) => {
    using root = mount();
    const home = { key: "home", name: "Home" };
    const thread = { key: "chosen", name: "Thread" };
    let routes: readonly { name: string; key?: string }[] = [home];
    phone.reset.mockImplementation((tab) => {
      routes = workspaceTabNavigationState(
        { routes }, tab, {},
        { columns: false, check: { thread: () => true, issue: () => true, pullRequest: () => true } },
      ).routes;
    });
    let openThread: () => void;
    function ThreadList() {
      const controls = useWorkspaceTabControls()!;
      useLayoutEffect(() => {
        openThread = () => {
          controls.dispatch({ type: "select", tab: "threads" });
          routes = [home, thread];
        };
      }, [controls]);
      return null;
    }
    root.show(
      <WorkspaceTabsProvider initialTab="threads">
        <WorkspaceNativeTabs hidden={false}>
          {(workspace) => workspace.state.selectedTab === "threads" ? <ThreadList /> : null}
        </WorkspaceNativeTabs>
      </WorkspaceTabsProvider>,
    );
    let provenance = 0;
    const select = (tab: "threads" | typeof other, origin: TabSelectedEvent["actionOrigin"], repeated = false) => {
      const selectedScreenKey = NATIVE_WORKSPACE_TAB_SLOTS[enabledNavigationTabs().indexOf(tab)]!;
      const onSelected = phone.host!.onTabSelected!;
      act(() => onSelected({
        nativeEvent: { selectedScreenKey, actionOrigin: origin, provenance: ++provenance, isRepeated: repeated },
      } as Parameters<typeof onSelected>[0]));
    };
    select(other, "user");
    select("threads", "user");
    expect(phone.reset.mock.calls).toEqual([[other], ["threads"]]);
    act(() => openThread());
    select("threads", "implicit");
    expect(routes).toEqual([home, thread]);
    expect(phone.host!.navStateRequest?.baseProvenance).toBe(provenance);
    select("threads", "user", true);
    expect(routes).toEqual([home]);

    // UIKit already shows the retained list, but its selection event reaches JS last.
    select(other, "user");
    act(() => openThread());
    select("threads", "user");
    expect(routes).toEqual([home, thread]);
  },
);

it("a canceled or outgoing swipe cannot change the tab after a switch", () => {
  using root = mount();
  const select = vi.fn();
  let active = true;
  const render = () => root.show(
    <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active }}>
      <WorkspaceTabSwipe tab="threads" enabled onSelect={select}>{null}</WorkspaceTabSwipe>
    </NativeWorkspaceTabActivityContext>,
  );
  const finish = (canceled: boolean) => {
    const end = phone.pan!.onDeactivate!;
    end({ canceled, translationX: TAB_SWIPE.commitDistance, velocityX: 0 } as Parameters<typeof end>[0]);
  };
  render();
  finish(true);
  expect(phone.queued).toHaveLength(0);
  finish(false);
  active = false;
  render();
  expect(phone.pan!.enabled).toBe(false);
  phone.queued.shift()!();
  expect(select).not.toHaveBeenCalled();
  active = true;
  render();
  expect(phone.pan!.enabled).toBe(true);
  finish(false);
  phone.queued.shift()!();
  expect(select).toHaveBeenCalledExactlyOnceWith("companions");
});
