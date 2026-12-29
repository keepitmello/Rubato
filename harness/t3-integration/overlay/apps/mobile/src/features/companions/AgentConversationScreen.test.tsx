// @vitest-environment jsdom
import { inflateSync } from "node:zlib";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AGY_CHILD_MODEL_SLUGS, agyChildModelLabel, type AgentControlState, type AgentHierarchy, type AgentTranscript } from "@t3tools/shared/rubatoAgentTranscript";
import { formatModelSlugName } from "@t3tools/shared/model";
import type { AppBarProps } from "../../components/ui/AppBar.types";
import { getContextRingImageSource } from "../rubato-cache/contextRingImage";
import type { ContextRingNativeIcon } from "../rubato-cache/RubatoContextRingButton";
import { AgentConversationScreen, type AgentConversationParams } from "./AgentConversationScreen";
import { SessionActivityScreen } from "./SessionActivityScreen";
import type { SessionActivityParams } from "./sessionActivityNavigation";

const state = vi.hoisted(() => ({
  draft: " hello ", post: vi.fn(), alert: vi.fn(), dispatch: vi.fn(), feed: vi.fn(), composer: vi.fn(),
  appBar: vi.fn(), thread: vi.fn(), cache: vi.fn(), fetch: vi.fn(), platform: "ios",
  nativeIcon: vi.fn(), focused: true, active: true, launches: vi.fn(), workList: vi.fn(), startPoll: vi.fn(), stopPoll: vi.fn(),
  theme: { "--color-foreground": "black", "--color-border": "white", "--color-primary": "rgb(23, 75, 119)" },
  shells: [] as unknown[],
  sheet: null as SessionActivityParams | null,
  routes: [] as { name: string; params?: object }[],
  poll: vi.fn(), inset: 0, locale: "en", params: {} as AgentConversationParams,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => state.shells }));
vi.mock("../../state/threads", () => ({ environmentThreadShells: { quietThreadShellsAtom: {} } }));
vi.mock("@react-navigation/native", () => ({
  useRoute: () => ({ params: state.sheet ?? state.params }),
  useIsFocused: () => state.focused,
  useNavigation: () => ({
    dispatch: state.dispatch,
    getState: () => ({ index: state.routes.length - 1, routes: state.routes }),
  }),
  StackActions: {
    push: (name: string, params: object) => ({ type: "PUSH", name, params }),
    replace: (name: string, params: object) => ({ type: "REPLACE", name, params }),
    pop: (count: number) => ({ type: "POP", count }),
  },
}));
vi.mock("../../lib/appState", () => ({ useAppActive: () => state.active }));
vi.mock("react-native", () => ({
  Platform: { get OS() { return state.platform; } },
  ScrollView: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  Switch: () => <input type="checkbox" />,
  Keyboard: { dismiss: vi.fn() },
  StyleSheet: { hairlineWidth: 0.5 },
  View: ({ children, onLayout, style, className }: {
    children: ReactNode; onLayout?: (event: unknown) => void; style?: object; className?: string;
  }) => (
    <div style={style} className={className} data-bottom={onLayout ? "" : undefined}
      onClick={onLayout ? (event) => {
        if (event.target === event.currentTarget) onLayout({ nativeEvent: { layout: { height: event.detail } } });
      } : undefined}>
      {children}
    </div>
  ),
  Pressable: ({ children, onPress, accessibilityLabel }: { children: ReactNode; onPress: () => void; accessibilityLabel?: string }) =>
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>{children}</button>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("react-native-svg", () => ({ default: "svg", Circle: () => <circle /> }));
vi.mock("../../state/use-thread-detail", () => ({
  useQuietThreadStructure: (ref: unknown) => { state.thread(ref); return null; },
  useQuietVisibleTurnItems: () => [],
}));
vi.mock("@t3tools/client-runtime/state/context-window", () => ({
  deriveLatestContextWindowSnapshot: () => ({ usedTokens: 190_000, maxTokens: 200_000, usedPercentage: 95 }),
  latestProviderTurnTokenUsage: () => null,
}));
vi.mock("../rubato-cache/coldCacheGuard", async (importOriginal) => ({
  ...await importOriginal<typeof import("../rubato-cache/coldCacheGuard")>(), readMobileThreadCache: state.cache,
}));
vi.mock("../../lib/mobileTheme", () => ({ themeColorWithAlpha: () => "" }));
vi.mock("../../components/ui/ScreenContent", () => ({ ScreenContent: "section" }));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({ startOpeningDetail: vi.fn() }));
vi.mock("./RoomLeadsSheet", () => ({ RoomWorkList: ({ header, visible }: { header: ReactNode; visible?: boolean }) => {
  state.workList(visible);
  return header;
} }));
vi.mock("./roomLaunches", () => ({ useRoomLaunches: (...args: unknown[]) => {
  state.launches(...args);
  return { ids: new Set(), launches: [] };
} }));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardStickyView: "div" }));
vi.mock("react-native-reanimated", async () => {
  const { useState } = await import("react");
  return {
    useSharedValue: (initial: number) => useState(() => {
      let value = initial;
      return { get: () => value, set: (next: number) => { value = next; } };
    })[0],
  };
});
vi.mock("../../components/ComposerSurface", () => ({ useComposerBottomInset: () => state.inset }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className }: { children: ReactNode; className: string }) => <span className={className}>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: AppBarProps) => {
    state.appBar(props);
    return <><h1>{props.title}</h1><header>{props.subtitle}</header>{props.trailing}</>;
  },
}));
vi.mock("../../components/ui/Toolbar", () => ({ Toolbar: {
  Button: ({ accessibilityLabel, onPress, icon }: {
    accessibilityLabel: string; onPress: () => void; icon: ContextRingNativeIcon;
  }) => {
    state.nativeIcon(icon);
    return <button type="button" data-native-ring="" aria-label={accessibilityLabel} onClick={onPress} />;
  },
} }));
vi.mock("../../components/ui/Dialog", () => ({ alert: state.alert }));
vi.mock("../../components/ui/Sheet", () => ({ Sheet: ({ children }: { children: ReactNode }) => <section>{children}</section> }));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ListSection", () => ({ ListSection: ({ children, title }: { children: ReactNode; title: string }) =>
  <fieldset aria-label={title}>{children}</fieldset> }));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: ({ label, disabled, selected, onPress }: {
    label: string; disabled: boolean; selected: boolean; onPress: () => void;
  }) => <button type="button" aria-pressed={selected} disabled={disabled} onClick={onPress}>{label}</button>,
}));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => state.theme }));
vi.mock("../../native/native-glass", () => ({ NATIVE_LIQUID_GLASS_SUPPORTED: true }));
vi.mock("../../state/entities", () => ({ useThreadShell: () => lead }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: () => ({ text: state.draft }),
  setComposerDraftText: (_key: string, value: string) => { state.draft = value; },
  insertComposerDraftText: vi.fn(),
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useRemoteEnvironmentRuntime: () => ({ serverConfig: config }),
}));
vi.mock("../threads/use-visible-second-clock", () => ({ useVisibleElapsedClock: () => 0 }));
vi.mock("../threads/ComposerPopoverHost", () => ({ ComposerPopoverHost: ({ children }: { children: ReactNode }) => children }));
vi.mock("../threads/ThreadComposer", () => ({
  ThreadComposer: (props: { onOpenSettings: (() => void) | null }) => {
    state.composer(props);
    return <button type="button" disabled={!props.onOpenSettings} onClick={props.onOpenSettings ?? undefined}>Settings</button>;
  },
}));
vi.mock("../threads/rubatoSubagentOpen", async () => ({
  NestedAgentCardContext: (await import("react")).createContext(null),
}));
vi.mock("@t3tools/client-runtime/work-log/thread-feed", () => ({
  buildThreadFeed: (items: unknown) => items, createThreadFeedCache: () => ({}),
}));
vi.mock("../threads/ThreadFeed", async () => {
  const { useContext } = await import("react");
  const { NestedAgentCardContext } = await import("../threads/rubatoSubagentOpen");
  return { ThreadFeed: (props: unknown) => {
    state.feed(props);
    return useContext(NestedAgentCardContext)?.("grandchild");
  } };
});
vi.mock("./AgentModelMark", () => ({ AgentModelMark: () => null }));
vi.mock("./copy", () => ({ phoneLocale: () => state.locale }));
vi.mock("./rubatoHttp", () => ({
  postRubato: state.post, awaitPrepared: async () => ({ httpBaseUrl: "http://test" }), rubatoFetch: state.fetch,
}));
vi.mock("./roomPoll", () => ({ startRoomPoll: (delay: number, poll: () => void) => {
  state.startPoll(delay);
  state.poll.mockImplementation(poll);
  return state.stopPoll;
} }));

const pi = "openai-codex/gpt-6.2-sol";
const other = "anthropic/claude-opus-4-6";
const [neon, carbon, helium, hydrogen, argon, opus, sonnet] = AGY_CHILD_MODEL_SLUGS;
const lead = { id: "lead", projectId: "project", modelSelection: { instanceId: "rubato", model: other } };
const config = {
  environment: { label: "Mac" },
  providers: [{
    instanceId: "rubato", driver: "rubato-pi", installed: true, enabled: true, auth: { status: "authenticated" },
    models: [pi, other, ...AGY_CHILD_MODEL_SLUGS.map((id) => id.replace("agy/", "agy/main/")),
      neon.replace("agy/", "agy/work/"), "agy/main/unsupported"].map((slug) => ({
      slug, name: formatModelSlugName(slug.split("/").at(-1)!), isCustom: false,
      capabilities: { optionDescriptors: [
        { id: "reasoningEffort", type: "select", label: "Reasoning",
          options: ["medium", "high"].map((id) => ({ id, label: id })) },
        { id: "serviceTier", type: "select", label: "Speed", options: [{ id: "fast", label: "Fast" }] },
      ] },
    })),
  }],
};
const running: AgentControlState = {
  runner: "pi", model: pi, effort: "high", status: "running", controllable: true, canSetModel: true,
};
const target = { threadId: "lead", cwd: "/project", taskId: "child" };
let host: HTMLDivElement;
let root: Root;
const feed = () => state.feed.mock.lastCall![0];
const composer = () => state.composer.mock.lastCall![0];
const header = () => host.querySelector("header")!.textContent;
const bottomNotice = () => host.querySelector<HTMLElement>("[data-bottom]");
const hasComposer = () => host.querySelector("button")?.textContent === "Settings" || [...host.querySelectorAll("button")].some((el) => el.textContent === "Settings");
const rows = (section: string) => Array.from(host.querySelectorAll(`fieldset[aria-label="${section}"] button`), (row) => row.textContent);
const render = () => root.render(<AgentConversationScreen key={state.params.taskId} route={{ params: state.params }} />);
const click = async (text: string) => {
  const button = [...host.querySelectorAll("button")].find((el) => el.textContent?.startsWith(text));
  expect(button).toBeDefined();
  await act(async () => button!.click());
};
async function poll(result: Partial<AgentTranscript> = {}) {
  state.post.mockResolvedValueOnce({ version: "1", found: true, controllable: true, control: running, items: [], ...result });
  await act(async () => { await state.poll(new AbortController().signal); });
}
function measure(height: number) {
  act(() => { host.querySelector("[data-bottom]")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: height })); });
}
function expectBottom(inset: number) {
  expect(feed().contentBottomInset).toBe(inset);
  expect(feed().contentInsetEndAdjustment.get()).toBe(inset);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.params = { environmentId: "mac", ...target, title: "Child", model: other, live: false };
  state.routes = [{ name: "RubatoAgentConversation", params: state.params }];
  state.platform = "ios";
  state.sheet = null;
  state.shells = [];
  state.draft = " hello ";
  state.active = true;
  state.focused = true;
  state.cache.mockResolvedValue(null);
  state.inset = 0;
  state.locale = "en";
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const contextUsage = { usedTokens: 84_000, contextWindow: 200_000, percent: 42 };
const hierarchy: AgentHierarchy = {
  currentId: "agent:child",
  nodes: [
    { id: "room", parentId: null, kind: "companion", label: "Segno", companionId: "segno", threadId: "room-thread" },
    { id: "lead", parentId: "room", kind: "lead", label: "Project", threadId: target.threadId },
    { id: "agent:child", parentId: "lead", kind: "agent", label: "Child", taskId: "child", role: "owner", status: "running" },
    { id: "agent:peer", parentId: "lead", kind: "agent", label: "Peer", taskId: "peer", status: "running" },
    { id: "agent:one", parentId: "agent:child", kind: "agent", label: "Research", taskId: "one", model: pi, effort: "high", status: "pending" },
    { id: "agent:two", parentId: "agent:child", kind: "agent", label: "Design", taskId: "two", status: "completed" },
    { id: "agent:three", parentId: "agent:one", kind: "agent", label: "Notes", taskId: "three", status: "running" },
  ],
};
const bar = () => state.appBar.mock.lastCall![0] as AppBarProps;
async function renderSheet(params: SessionActivityParams) {
  state.sheet = params;
  await act(async () => root.render(<SessionActivityScreen route={{ params }} />));
}

it("pauses companion work until the sheet is focused and the app is active", async () => {
  const params = { environmentId: "mac", companionId: "segno", threadId: "room-thread" };
  for (const [focused, active, expected] of [[true, true, true], [true, false, false],
    [false, false, false], [false, true, false], [true, true, true]] as const) {
    state.focused = focused;
    state.active = active;
    await renderSheet(params);
    expect(state.launches.mock.lastCall?.[3]).toBe(expected);
    expect(state.workList).toHaveBeenLastCalledWith(expected);
  }
});

it.each([undefined, "child"])("stops and immediately resumes the visible agent poll (%s)", async (taskId) => {
  const params = { environmentId: "mac", threadId: "lead", ...(taskId ? { taskId } : {}) };
  await renderSheet(params);
  expect(state.startPoll).toHaveBeenCalledTimes(1);
  state.active = false;
  await renderSheet(params);
  expect(state.stopPoll).toHaveBeenCalledTimes(1);
  state.focused = false;
  state.active = true;
  await renderSheet(params);
  expect(state.startPoll).toHaveBeenCalledTimes(1);
  state.focused = true;
  await renderSheet(params);
  expect(state.startPoll).toHaveBeenCalledTimes(2);
});

it("keeps the title clean and offers a single native, checked work flow menu across every depth", async () => {
  state.locale = "ko";
  act(render);
  expect(bar().menus).toBeUndefined();
  await poll({ hierarchy });
  expect(host.querySelector("h1")?.textContent).toBe("Child");
  expect(bar().titleContent).toBeUndefined();
  expect(header()).toContain("6.2 sol high · Mac");
  const menu = bar().menus![0]!;
  expect(menu).toMatchObject({ id: "rubato-workflow", icon: "flowchart", separateBackground: true });
  expect(menu.items.map((item) => item.title)).toEqual([
    "Segno", "↳ Project", "  ↳ Child", "    ↳ Research", "      ↳ Notes", "    ↳ Design", "  ↳ Peer",
  ]);
  expect(menu.items.filter((item) => "selected" in item && item.selected))
    .toMatchObject([{ id: hierarchy.currentId }]);
  const jump = (id: string) => {
    const row = menu.items.find((item) => item.id === id);
    if (!row || !("onPress" in row)) throw new Error("Expected a direct action");
    row.onPress();
    return state.dispatch.mock.lastCall?.[0];
  };
  expect(jump(hierarchy.currentId)).toBeUndefined();
  expect(jump("room")).toMatchObject({ name: "CompanionRoom", params: { environmentId: "mac", companionId: "segno", threadId: "room-thread" } });
  expect(jump("lead")).toMatchObject({ name: "Thread", params: { environmentId: "mac", threadId: "lead" } });
  expect(jump("agent:peer")).toMatchObject({ type: "REPLACE", name: "RubatoAgentConversation", params: { ...target, taskId: "peer" } });
  expect(jump("agent:three")).toMatchObject({ type: "PUSH", name: "RubatoAgentConversation", params: { ...target, taskId: "three" } });
});

function ringImage(count?: number) {
  return getContextRingImageSource(contextUsage.percent, state.theme["--color-foreground"],
    state.theme["--color-border"], count, state.theme["--color-primary"]);
}

it("adds visible, antialiased count pixels to the right of the unchanged native ring", () => {
  const bare = ringImage();
  expect(bare).toMatchObject({ width: 20, height: 20, scale: 3 });
  expect(ringImage(0)).toBe(bare);
  const counted = ringImage(2);
  expect(counted.width).toBeGreaterThan(bare.width);
  expect(counted.height).toBe(bare.height);
  expect(counted.scale).toBe(bare.scale);
  expect(ringImage(12).width).toBeGreaterThan(counted.width);
  expect(ringImage(100).width).toBeGreaterThan(ringImage(99).width);
  expect(ringImage(101)).toBe(ringImage(100));

  const decode = ({ uri, width, height, scale }: typeof bare) => {
    const png = Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
    expect(png.readUInt32BE(16)).toBe(width * scale);
    expect(png.readUInt32BE(20)).toBe(height * scale);
    // The ring encoder writes one IDAT immediately after IHDR and unfiltered RGBA rows.
    expect(png.toString("ascii", 37, 41)).toBe("IDAT");
    const data = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    const stride = width * scale * 4 + 1;
    return Array.from({ length: height * scale }, (_, row) => data.subarray(row * stride + 1, (row + 1) * stride));
  };
  const pixels = decode(counted);
  const ringBytes = bare.width * bare.scale * 4;
  expect(pixels.map((row) => row.subarray(0, ringBytes))).toEqual(decode(bare));
  const extra = Buffer.concat(pixels.map((row) => row.subarray(ringBytes)));
  expect(extra.some((alpha, i) => i % 4 === 3 && alpha === 255)).toBe(true);
  expect(extra.some((alpha, i) => i % 4 === 3 && alpha > 0 && alpha < 255)).toBe(true);
});

it.each(["ios", "android"])("shows two active children beside the ring on %s and removes the count at zero", async (platform) => {
  state.platform = platform;
  act(render);
  const nodes = hierarchy.nodes.map((node) => node.taskId === "two" ? { ...node, status: "running" } : node);
  await poll({ contextUsage, hierarchy: { ...hierarchy, nodes } });
  const ring = host.querySelector('[aria-label="Activity, 2, 42%"]');
  expect(ring).not.toBeNull();
  if (platform === "android") {
    expect(ring?.querySelector("svg + .tabular-nums")?.textContent).toBe("2");
  } else {
    expect(state.nativeIcon.mock.lastCall![0].source).toBe(ringImage(2));
  }
  await poll({ unchanged: true, hierarchy: { ...hierarchy, nodes: nodes.filter((node) => node.parentId !== hierarchy.currentId) } });
  const empty = host.querySelector('[aria-label="Activity, 42%"]');
  expect(empty).not.toBeNull();
  if (platform === "android") {
    expect(empty?.querySelector("svg")).not.toBeNull();
    expect(empty?.textContent).toBe("");
  } else {
    expect(state.nativeIcon.mock.lastCall![0].source).toBe(ringImage(0));
  }
});

it.each(["ios", "android"])("uses the agent's reading and direct work count on %s, including unchanged polls", async (platform) => {
  state.platform = platform;
  state.locale = "ko";
  act(render);
  expect(host.querySelector('[aria-label="활동"]')).not.toBeNull();
  await poll({ hierarchy, contextUsage: { ...contextUsage, percent: 12 } });
  await poll({ unchanged: true, contextUsage });
  await poll({ unchanged: true });
  expect(state.thread.mock.calls.every(([ref]) => ref === null)).toBe(true);
  const ring = host.querySelector<HTMLButtonElement>('[aria-label="활동, 1, 42%"]')!;
  expect(ring.hasAttribute("data-native-ring")).toBe(platform === "ios");
  expect(ring.querySelectorAll("circle")).toHaveLength(platform === "android" ? 2 : 0);
  await act(async () => ring.click());
  const action = state.dispatch.mock.lastCall![0];
  expect(action).toEqual({ type: "PUSH", name: "RubatoSessionActivity", params: {
    environmentId: "mac", ...target, title: "Child", contextUsage, hierarchy,
  } });
  await renderSheet(action.params);
  const line = host.querySelector("main .tabular-nums");
  expect(line?.textContent).toContain("42% · 84,000 / 200,000");
  expect(host.querySelector(".bg-grouped-card, .h-1")).toBeNull();
  expect(host.textContent).toMatch(/Research.*Design/);
  expect(host.textContent).not.toMatch(/Peer|Notes|Project|Segno/);
  const updated = { ...hierarchy, nodes: hierarchy.nodes.filter((node) => node.taskId !== "two") };
  await poll({ unchanged: true, contextUsage: null, hierarchy: updated });
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "transcript", { ...target, live: true }, expect.anything());
  expect(host.querySelector("main .tabular-nums")?.textContent).not.toContain("%");
  expect(host.textContent).not.toContain("Design");
  expect(state.fetch).not.toHaveBeenCalled();
  expect(state.cache).not.toHaveBeenCalled();
  await click("Research");
  expect(state.dispatch.mock.lastCall![0]).toEqual({ type: "REPLACE", name: "RubatoAgentConversation", params: {
    environmentId: "mac", ...target, taskId: "one", title: "Research", model: pi, effort: "high", live: true,
  } });
});

it("shows only the lead's direct reports above capability-gated controls and uses the lead's reading", async () => {
  state.cache.mockResolvedValue({ sessionId: "s", state: "unknown", autoCompact: { enabled: true } });
  await renderSheet({ environmentId: "mac", threadId: "lead", cwd: target.cwd });
  state.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({
    hierarchy: { ...hierarchy, currentId: "lead" },
    agents: [
      { taskId: "child", label: "Owner", status: "running", activity: "Reading files" },
      { taskId: "one", label: "Research", status: "running" },
    ],
  }) });
  await act(async () => { await state.poll(new AbortController().signal); });
  expect(state.fetch.mock.lastCall![1]).toContain("threadId=lead&cwd=%2Fproject");
  expect(host.textContent).toContain("95% · 190,000 / 200,000");
  expect(host.textContent).toMatch(/Owner.*Reading files/);
  expect(host.querySelectorAll("input[type='checkbox']")).toHaveLength(1);
  expect(host.textContent).toContain("Peer");
  expect(host.textContent).not.toMatch(/Research|Session cache|Prompt Cache/);
  expect(host.querySelectorAll(".bg-grouped-card")).toHaveLength(1);
  state.routes = [
    { name: "Working" },
    { name: "RubatoAgentConversation", params: state.params },
    { name: "Thread", params: { environmentId: "mac", threadId: target.threadId } },
    { name: "RubatoSessionActivity", params: state.sheet! },
  ];
  await click("Owner");
  expect(state.dispatch.mock.lastCall![0]).toEqual({ type: "POP", count: 2 });
  await click("Peer");
  expect(state.dispatch.mock.lastCall![0]).toMatchObject({
    type: "REPLACE", name: "RubatoAgentConversation", params: { ...target, taskId: "peer" },
  });
});

it("leaves no empty context card or controls in a companion without cache capabilities", async () => {
  state.cache.mockResolvedValue({ sessionId: "s", state: "unknown", warming: { supported: false },
    autoCompact: { enabled: false, supported: false } });
  await renderSheet({ environmentId: "mac", threadId: "room-thread", companionId: "segno" });
  expect(host.textContent).toContain("95% · 190,000 / 200,000");
  expect(host.querySelector(".bg-grouped-card, .h-1, input")).toBeNull();
});

describe.each([0, 34])("bottom safe area %ipt", (inset) => {
  it.each([false, true])("reserves the larger of chrome and safe area through each transition (empty: %s)", async (empty) => {
    state.inset = inset;
    act(render);
    expectBottom(inset + 12);
    expect(host.querySelector("[data-bottom]")).toBeNull();
    expect(hasComposer()).toBe(false);
    await poll({ items: empty ? [] : [{ kind: "user", text: "work" }] });
    expect(feed().feed.length === 0).toBe(empty);
    expect(hasComposer()).toBe(true);
    expectBottom(inset + 12);
    measure(8);
    expectBottom(Math.max(inset, 8) + 12);
    measure(96);
    expectBottom(108);
    await poll({ unchanged: true, controllable: false, control: undefined });
    expect(hasComposer()).toBe(false);
    const footer = bottomNotice()!;
    expect(footer).not.toBeNull();
    expect(footer.textContent?.trim()).toBeTruthy();
    expect(footer.style.paddingBottom).toBe(`${Math.max(inset, 12)}px`);
    expect(footer.style.paddingTop).toBe("12px");
    expect(footer.querySelector("span")?.className).toContain("text-[13px]");
    expectBottom(inset + 12);
    measure(68);
    expectBottom(80);
    await poll({ unchanged: true });
    expectBottom(inset + 12);
    expect(hasComposer()).toBe(true);
    state.inset = 48;
    act(render);
    expectBottom(60);
  });
});

it("opens a nested launch with its own draft and routes live send and stop to its project", async () => {
  act(render);
  await poll({ items: [{
    kind: "tool", id: "launch", name: "Agent", itemType: "command_execution", title: "Agent", message: 1, input: "",
    child: { id: "grandchild", model: pi, task: "Research", status: "running" },
  }] });
  await click("Research");
  const { name, params } = state.dispatch.mock.lastCall![0];
  expect(name).toBe("RubatoAgentConversation");
  expect(params).not.toHaveProperty("nested");
  const child = { ...target, taskId: "grandchild" };
  expect(params).toMatchObject(child);
  state.params = params;
  act(render);
  await poll({ items: [{ kind: "assistant", text: "done", message: 0 }] });
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "transcript", { ...child, live: true }, expect.anything());
  expect(header()).toContain("6.2 sol high · Mac");
  expect(composer()).toMatchObject({ draftKey: "rubato-agent:mac:grandchild", canStopThread: true });
  state.post.mockResolvedValueOnce({ control: { ...running, status: "stopped" } });
  await act(async () => composer().onStopThread());
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "stop", child);
  expect(composer().canStopThread).toBe(false);
  expect(header()).toBe("6.2 sol high · Mac");
  state.post.mockResolvedValueOnce({ control: running });
  await act(async () => { await composer().onSendMessage(); });
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "send", { ...child, message: "hello" });
  expect(composer().canStopThread).toBe(true);
});

it("does not erase text typed while the Mac acknowledges the previous message", async () => {
  act(render);
  await poll();
  let accept!: () => void;
  state.post.mockImplementationOnce(() => new Promise(resolve => { accept = () => resolve({}); }));
  const first = composer().onSendMessage();
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "send", { ...target, message: "hello" });
  composer().onChangeDraftMessage("my next message");
  await act(async () => { accept(); await first; });
  expect(state.draft).toBe("my next message");
  state.post.mockResolvedValueOnce({});
  await act(async () => { await composer().onSendMessage(); });
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "send", { ...target, message: "my next message" });
  expect(state.draft).toBe("");
});

it("keeps a failed agent message in the composer to retry", async () => {
  act(render);
  await poll();
  state.post.mockRejectedValueOnce(new Error("offline"));
  await act(async () => { expect(await composer().onSendMessage()).toBeNull(); });
  expect(state.draft).toBe(" hello ");
});

it("keeps Pi and AGY account routes separate, applies Pi effort and model without changing the lead", async () => {
  act(render);
  expect(header()).toBe("Claude Opus 4.6 · Mac");
  await poll();
  expect(header()).toContain("6.2 sol high · Mac");
  await click("Settings");
  expect(rows("Model")).toEqual(["GPT-6.2-Sol", "Claude Opus 4.6"]);
  expect(rows("Reasoning")).toEqual(["Medium", "High"]);
  state.post.mockResolvedValueOnce({ model: pi, effort: "medium", control: { ...running, effort: "medium" } });
  await click("Medium");
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model: pi, effort: "medium" });
  expect(header()).toContain("6.2 sol medium · Mac");
  state.post.mockResolvedValueOnce({ model: other, effort: "medium" });
  await click("Claude Opus 4.6");
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model: other, effort: "medium" });
  expect(composer().selectedThread.modelSelection).toEqual({ instanceId: "rubato", model: other, options: [{ id: "reasoningEffort", value: "medium" }] });
  expect(lead.modelSelection).toEqual({ instanceId: "rubato", model: other });
  await poll({ unchanged: true, control: { ...running, canSetModel: false } });
  expect(host.querySelector("section")).toBeNull();
  expect(composer().onOpenSettings).toBeNull();
});

it("clamps a Pi switch to the target model's highest supported level", async () => {
  act(render);
  await poll({ control: { ...running, effort: "xhigh" } });
  await click("Settings");
  state.post.mockResolvedValueOnce({ model: other, effort: "high" });
  await click("Claude Opus 4.6");
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model: other, effort: "high" });
});

it("accepts streaming text from an older poll without undoing a newer model change", async () => {
  act(render);
  await poll();
  await click("Settings");
  let finish!: (result: AgentTranscript) => void;
  state.post.mockImplementationOnce(() => new Promise<AgentTranscript>((resolve) => { finish = resolve; }));
  const inFlight = state.poll(new AbortController().signal);
  state.post.mockResolvedValueOnce({ model: other, control: { ...running, model: other } });
  await click("Claude Opus 4.6");
  await act(async () => {
    finish({
      version: "1", found: true, unchanged: true, controllable: true, control: running,
      writing: [{ kind: "assistant", text: "writing", message: 1, writing: true }],
    });
    await inFlight;
  });
  expect(feed().feed.length).toBeGreaterThan(0);
  expect(header()).toContain("Claude Opus 4.6 high · Mac");
});

it.each([
  { model: hydrogen, effort: "xhigh" },
  { model: carbon, effort: "high" },
  { model: argon, effort: "high" },
  { model: opus, effort: "high" },
  { model: sonnet, effort: "high" },
])("sends $effort when switching from Neon xhigh to $model", async ({ model, effort }) => {
  act(render);
  await poll({ control: { ...running, runner: "agy", model: neon, effort: "xhigh" } });
  await click("Settings");
  state.post.mockResolvedValueOnce({ model, effort });
  await click(agyChildModelLabel(model) ?? formatModelSlugName(model.slice("agy/".length)));
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model, effort });
});

it("offers each AGY child model once, clamps incompatible effort, and keeps pending or failed changes off the live pill", async () => {
  act(render);
  const agy = { ...running, runner: "agy", model: neon, effort: "xhigh" } as const;
  await poll({ control: agy });
  await click("Settings");
  expect(rows("Model")).toEqual([
    "Neon 4",
    "Carbon 4",
    "Helium 4",
    "Hydrogen 4",
    "Argon 4",
    "Opus 5.5 (Antigravity)",
    "Sonnet 5.5 (Antigravity)",
  ]);
  expect(rows("Reasoning")).toEqual(["Low", "Medium", "High", "Extra High"]);
  state.post.mockResolvedValueOnce({ model: carbon, effort: "high", pending: true });
  await click("Carbon 4");
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model: carbon, effort: "high" });
  expect(state.alert).toHaveBeenCalledWith("Model change pending", "Carbon 4 high");
  expect(composer().selectedThread.modelSelection.model).toBe(neon);
  expect(header()).toContain("Neon 4 xhigh · Mac");
  expect(rows("Reasoning")).toEqual(["Low", "Medium", "High"]);
  await poll({ unchanged: true, control: { ...agy, model: carbon, effort: "high" } });
  expect(header()).toContain("Carbon 4 high · Mac");
  state.post.mockRejectedValueOnce(new Error("busy"));
  await click("Medium");
  expect(state.alert).toHaveBeenLastCalledWith("Could not change model", expect.any(String));
  expect(state.alert.mock.lastCall![1]).not.toContain("busy");
  expect(header()).toContain("Carbon 4 high · Mac");
  state.post.mockResolvedValueOnce({ model: hydrogen, effort: "high" });
  await click("Hydrogen 4");
  expect(rows("Reasoning")).toContain("Extra High");
  state.post.mockResolvedValueOnce({ model: hydrogen, effort: "xhigh" });
  await click("Extra High");
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model: hydrogen, effort: "xhigh" });
  state.post.mockResolvedValueOnce({ model: argon, effort: "high" });
  await click("Argon 4");
  expect(rows("Reasoning")).not.toContain("Extra High");
  state.locale = "ko";
  await poll({ unchanged: true, controllable: false, control: undefined });
  expect(bottomNotice()?.textContent).toMatch(/[가-힣]/);
  expect(host.querySelector("section")).toBeNull();
});

it("cancels transcript polling while the active agent conversation is backgrounded", () => {
  act(render);
  expect(state.startPoll).toHaveBeenCalledTimes(1);
  state.active = false;
  act(render);
  expect(state.stopPoll).toHaveBeenCalledTimes(1);
  state.focused = false;
  state.active = true;
  act(render);
  expect(state.startPoll).toHaveBeenCalledTimes(1);
  state.focused = true;
  act(render);
  expect(state.startPoll).toHaveBeenCalledTimes(2);
});


it.each(["openai-codex/gpt-6.2-sol", "agy/agy-rubato-lead/gemini-4-neon"])("opens a %s peer from a regular lead sheet as a thread, not a local subagent", async (model) => {
  const params = { environmentId: "mac", threadId: "lead" };
  state.shells = [{ id: "mcp:launch:peer", environmentId: "vm", delegatedFrom: params, modelSelection: { model },
    title: "Remote work", runtime: { status: "running" }, latestRun: null, archivedAt: null, deletedAt: null }];
  await renderSheet(params);
  await click("Remote work");
  expect(state.dispatch).toHaveBeenLastCalledWith({ type: "REPLACE", name: "Thread",
    params: { environmentId: "vm", threadId: "mcp:launch:peer" } });
});
