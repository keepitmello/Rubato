// @vitest-environment jsdom
import type { ParamListBase, StackNavigationState } from "@react-navigation/native";
import { act, createContext, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Stack as NativeStack } from "react-native-screens";
import { expect, it, vi } from "vite-plus/test";

type ScreenProps = ComponentProps<typeof NativeStack.Screen>;
const screens = vi.hoisted(() => new Map<string, ScreenProps>());

vi.mock("react-native", () => ({
  StyleSheet: { flatten: (style: unknown) => style },
  View: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native-screens", () => ({
  Stack: {
    Host: ({ children }: { children?: ReactNode }) => children,
    Screen: (props: ScreenProps) => {
      screens.set(props.screenKey, props);
      return null;
    },
  },
}));
vi.mock("@react-navigation/native", () => ({
  NavigationContext: createContext(undefined),
  NavigationRouteContext: createContext(undefined),
  usePreventRemoveContext: () => ({ preventedRoutes: {} }),
}));
vi.mock("@react-navigation/native-stack", () => ({ NativeStackView: () => null }));
vi.mock("./V5StackHeader.ios", () => ({ V5StackHeader: () => null }));
vi.mock("./NativeColumnContent.ios", () => ({ NativeColumnContent: () => null }));
vi.mock("./NativeScrollViewMarker", () => ({
  NativeScrollEdgeEffectsContext: createContext(undefined),
}));

import { V5CardStackView, type V5StackViewProps } from "./createV5StackNavigator.ios";
import { NativeWorkspaceTabActivityContext } from "./v5-workspace-context";
import { createDeferredNavigation } from "../features/layout/deferred-navigation";

const home = { key: "home", name: "Home" };
const thread = { key: "thread", name: "Thread" };

function fire(
  key: string,
  event: "onWillAppear" | "onDidAppear" | "onWillDisappear" | "onDidDisappear",
) {
  const handler = screens.get(key)?.[event] as ((screenKey: string) => void) | undefined;
  if (!handler) throw new Error(`No ${event} for ${key}`);
  act(() => handler(key));
}

function renderTabStack(followNativePop: (key: string | null) => void) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  screens.clear();
  let active = true;
  let state: StackNavigationState<ParamListBase> = {
    key: "stack",
    type: "stack",
    stale: false,
    index: 1,
    routeNames: ["Home", "Thread"],
    routes: [home, thread],
    preloadedRoutes: [],
  };
  const navigation = { getState: () => state, emit: vi.fn(), dispatch: vi.fn() };
  const descriptor = (route: typeof home) => ({
    route,
    navigation,
    options: {},
    render: () => null,
  });
  const onNativePopChange = vi.fn(followNativePop);
  const root = createRoot(document.createElement("div"));
  const render = () => {
    const stack = (
      <V5CardStackView
        {...({
          state,
          navigation,
          descriptors: Object.fromEntries(
            state.routes.map((route) => [route.key, descriptor(route)]),
          ),
          describe: () => descriptor(home),
        } as unknown as V5StackViewProps)}
        onNativePopChange={onNativePopChange}
      />
    );
    act(() =>
      root.render(
        <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active }}>
          {stack}
        </NativeWorkspaceTabActivityContext>,
      ),
    );
  };
  render();
  return {
    onNativePopChange,
    setTabActive(next: boolean) {
      active = next;
      render();
    },
    resetRouterState(routes: (typeof home)[]) {
      state = { ...state, index: routes.length - 1, routes };
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("releases the shared thread-selection deferral when switching to another tab mid-pop", async () => {
  const selection = createDeferredNavigation();
  using stack = renderTabStack((key) => selection.hold(key !== null));
  const opened: string[] = [];

  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith("thread");

  // Switching to Usage or Companions hides this retained slot without unmounting it.
  stack.setTabActive(false);
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith(null);

  await Promise.resolve();
  selection.run(() => opened.push("thread-2"));
  expect(opened).toEqual(["thread-2"]);
});

it("releases the shared thread-selection deferral when Home appears after a tab reset already dropped the popping card", async () => {
  const selection = createDeferredNavigation();
  using stack = renderTabStack((key) => selection.hold(key !== null));
  const opened: string[] = [];

  fire("thread", "onWillDisappear");
  fire("home", "onWillAppear");
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith("thread");

  // openWorkspaceTab already reset root navigation to [home] before Home's onDidAppear arrived.
  stack.resetRouterState([home]);
  fire("home", "onDidAppear");
  expect(stack.onNativePopChange).toHaveBeenLastCalledWith(null);

  await Promise.resolve();
  selection.run(() => opened.push("thread-3"));
  expect(opened).toEqual(["thread-3"]);
});
