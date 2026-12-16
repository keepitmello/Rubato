import { createRequire } from "node:module";
import { expect, it, vi } from "vite-plus/test";
import type { AgentHierarchyNode } from "@t3tools/shared/rubatoAgentTranscript";
import { buildWorkFlowMenu, navigateToHierarchyNode } from "./agentHierarchyMenu";
import { navigateToConversation, openSessionActivity } from "./sessionActivityNavigation";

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
vi.mock("./copy", () => ({ phoneLocale: () => "en" }));
const { StackActions, StackRouter } = navigationRouters(createRequire);

function createStack(initial: string) {
  const router = StackRouter({});
  const config = {
    routeNames: [initial, "Thread", "CompanionRoom", "RubatoSessionActivity", "RubatoAgentConversation"],
    routeParamList: {},
    routeGetIdList: {},
  };
  let state = router.getInitialState(config);
  return {
    getState: () => state,
    dispatch: (action: Parameters<typeof router.getStateForAction>[1]) => {
      const next = router.getStateForAction(state, action, config);
      if (!next) throw new Error("Stack rejected the action");
      state = router.getRehydratedState(next, config);
    },
  };
}

it.each([
  ["CompanionRoom", "Thread"],
  ["Thread", "RubatoAgentConversation"],
  ["RubatoAgentConversation", "RubatoAgentConversation"],
] as const)("returns from %s → %s directly to the original conversation", (origin, destination) => {
  const navigation = createStack("Home");
  const names = () => navigation.getState().routes.map((route) => route.name);
  const params = { environmentId: "mac", threadId: "source-thread" };
  navigation.dispatch(StackActions.push(origin, params));
  const source = navigation.getState().routes[1];
  navigation.dispatch(openSessionActivity(params));
  expect(names()).toEqual(["Home", origin, "RubatoSessionActivity"]);
  navigateToConversation(navigation, destination === "Thread"
    ? { name: destination, params: { ...params, threadId: "child" } }
    : { name: destination, params: { ...params, taskId: "child", title: "Child", model: null } }, { fromSheet: true });
  expect(names()).toEqual(["Home", origin, destination]);
  navigation.dispatch(StackActions.pop(1));
  expect(names()).toEqual(["Home", origin]);
  expect(navigation.getState().routes[1]).toEqual(source);
});

it.each([
  { environmentId: "mac", threadId: "lead", taskId: "a", reuse: true },
  { environmentId: "mac", threadId: "lead", taskId: "b", reuse: false },
  { environmentId: "mac", threadId: "other", taskId: "a", reuse: false },
  { environmentId: "other", threadId: "lead", taskId: "a", reuse: false },
])("from Working → A → Lead → sheet, reuses only a matching $environmentId/$threadId/$taskId", ({ environmentId, threadId, taskId, reuse }) => {
  const navigation = createStack("Working");
  const lead = { environmentId, threadId };
  navigation.dispatch(StackActions.push("RubatoAgentConversation", { environmentId: "mac", threadId: "lead", taskId: "a" }));
  navigation.dispatch(StackActions.push("Thread", lead));
  const before = navigation.getState().routes;
  navigation.dispatch(openSessionActivity(lead));
  navigateToHierarchyNode(navigation, {
    environmentId, rootThreadId: threadId, fromSheet: true,
    node: { kind: "agent", id: `agent:${taskId}`, parentId: "lead", taskId, label: taskId },
  });
  const { routes } = navigation.getState();
  if (reuse) {
    expect(routes).toEqual(before.slice(0, 2));
  } else {
    expect(routes).toEqual([...before, expect.objectContaining({
      name: "RubatoAgentConversation", params: expect.objectContaining({ ...lead, taskId }),
    })]);
  }
});

it("returns to mounted leads and companion rooms from the sheet without confusing different rooms", () => {
  const navigation = createStack("Working");
  const source = { environmentId: "mac", rootThreadId: "lead", fromSheet: true };
  const room = { environmentId: source.environmentId, threadId: "room", companionId: "segno" };
  const lead = { environmentId: source.environmentId, threadId: source.rootThreadId };
  navigation.dispatch(StackActions.push("CompanionRoom", room));
  const inRoom = navigation.getState().routes;
  navigation.dispatch(StackActions.push("Thread", lead));
  const inLead = navigation.getState().routes;
  navigation.dispatch(StackActions.push("CompanionRoom", { ...room, companionId: "other" }));
  navigation.dispatch(openSessionActivity(room));
  navigateToConversation(navigation, { name: "Thread", params: lead }, { fromSheet: true });
  expect(navigation.getState().routes).toEqual(inLead);
  navigation.dispatch(StackActions.push("CompanionRoom", { ...room, companionId: "other" }));
  navigation.dispatch(openSessionActivity(room));
  navigateToHierarchyNode(navigation, { ...source, node: {
    id: "room", kind: "companion", parentId: null, label: "Segno", companionId: room.companionId, threadId: room.threadId,
  } });
  expect(navigation.getState().routes).toEqual(inRoom);
});

it("offers a standalone lead the same one-tap menu and keeps just one copy of each open ancestor", () => {
  const navigation = createStack("Home");
  const source = { environmentId: "mac", rootThreadId: "project", cwd: "/project" };
  const lead: AgentHierarchyNode = { id: "lead", parentId: null, kind: "lead", label: "Project" };
  const owner: AgentHierarchyNode = { id: "agent:a", parentId: lead.id, kind: "agent", taskId: "a", label: "Owner" };
  const child: AgentHierarchyNode = { id: "agent:b", parentId: owner.id, kind: "agent", taskId: "b", label: "Child" };
  const peer: AgentHierarchyNode = { id: "agent:c", parentId: owner.id, kind: "agent", taskId: "c", label: "Peer" };
  const hierarchy = { currentId: lead.id, nodes: [lead, owner, child, peer] };
  navigation.dispatch(StackActions.replace("Thread", { environmentId: source.environmentId, threadId: source.rootThreadId }));
  const initial = navigation.getState().routes[0];
  const onJump = (node: AgentHierarchyNode) => navigateToHierarchyNode(navigation, { ...source, node, hierarchy });
  expect(buildWorkFlowMenu({ ...source, hierarchy: { ...hierarchy, nodes: [lead] }, onJump })).toBeNull();
  const menu = buildWorkFlowMenu({ ...source, hierarchy, onJump });
  expect(menu?.title).toBe("Work flow");
  const item = menu?.items.find((row) => row.id === owner.id);
  if (!item || !("onPress" in item)) throw new Error("Missing owner action");
  item.onPress();
  const openedOwner = navigation.getState().routes[1];
  expect(openedOwner?.params).toMatchObject({ taskId: owner.taskId, cwd: source.cwd, threadId: source.rootThreadId });
  hierarchy.currentId = owner.id;
  onJump(child);
  hierarchy.currentId = child.id;
  onJump(peer);
  expect(navigation.getState().routes).toHaveLength(3);
  expect(navigation.getState().routes[2]?.params).toMatchObject({ taskId: peer.taskId });
  hierarchy.currentId = peer.id;
  onJump(owner);
  expect(navigation.getState().routes).toEqual([initial, openedOwner]);
  hierarchy.currentId = owner.id;
  onJump(lead);
  expect(navigation.getState().routes).toEqual([initial]);
});
