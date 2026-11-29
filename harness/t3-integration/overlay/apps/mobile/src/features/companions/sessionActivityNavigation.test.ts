import { createRequire } from "node:module";
import { expect, it, vi } from "vite-plus/test";
import { openActivityConversation, openSessionActivity } from "./sessionActivityNavigation";

function navigationRouters(create: typeof createRequire) {
  const load = create(import.meta.url);
  const loadNative = create(load.resolve("@react-navigation/native/package.json"));
  const loadCore = create(loadNative.resolve("@react-navigation/core/package.json"));
  return loadCore("@react-navigation/routers") as Pick<typeof import("@react-navigation/native"), "StackActions" | "StackRouter">;
}
vi.mock("@react-navigation/native", async () => {
  const node = await import("node:module");
  return navigationRouters(node.createRequire);
});
const { StackActions, StackRouter } = navigationRouters(createRequire);

it.each([
  ["CompanionRoom", "Thread"],
  ["Thread", "RubatoAgentConversation"],
] as const)("returns from %s → %s directly to the original conversation", (origin, destination) => {
  const router = StackRouter({});
  const config = {
    routeNames: ["Home", "Thread", "CompanionRoom", "RubatoSessionActivity", "RubatoAgentConversation"],
    routeParamList: {},
    routeGetIdList: {},
  };
  let state = router.getInitialState(config);
  const apply = (action: Parameters<typeof router.getStateForAction>[1]) => {
    const next = router.getStateForAction(state, action, config);
    if (!next) throw new Error("Stack rejected the action");
    state = router.getRehydratedState(next, config);
    return state.routes.map((route) => route.name);
  };
  const params = { environmentId: "mac", threadId: "source-thread" };
  apply(StackActions.push(origin, params));
  const source = state.routes[1];
  expect(apply(openSessionActivity(params))).toEqual(["Home", origin, "RubatoSessionActivity"]);
  expect(apply(openActivityConversation({ name: destination, params: { ...params, threadId: "child" } })))
    .toEqual(["Home", origin, destination]);
  expect(apply(StackActions.pop(1))).toEqual(["Home", origin]);
  expect(state.routes[1]).toEqual(source);
});
