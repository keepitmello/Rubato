// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AGY_CHILD_MODEL_SLUGS, type AgentControlState, type AgentTranscript } from "@t3tools/shared/rubatoAgentTranscript";
import { formatModelSlugName } from "@t3tools/shared/model";
import { AgentConversationScreen, type AgentConversationParams } from "./AgentConversationScreen";

const state = vi.hoisted(() => ({
  post: vi.fn(), alert: vi.fn(), dispatch: vi.fn(), feed: vi.fn(), composer: vi.fn(),
  poll: vi.fn(), inset: 0, locale: "en", params: {} as AgentConversationParams,
}));
vi.mock("@react-navigation/native", () => ({
  useRoute: () => ({ params: state.params }),
  useIsFocused: () => true,
  useNavigation: () => ({ dispatch: state.dispatch }),
  StackActions: { push: (name: string, params: object) => ({ name, params }) },
}));
vi.mock("react-native", () => ({
  Keyboard: { dismiss: vi.fn() },
  StyleSheet: { hairlineWidth: 0.5 },
  View: ({ children, onLayout, style }: {
    children: ReactNode; onLayout?: (event: unknown) => void; style?: object;
  }) => (
    <div style={style} data-bottom={onLayout ? "" : undefined}
      onClick={onLayout ? (event) => {
        if (event.target === event.currentTarget) onLayout({ nativeEvent: { layout: { height: event.detail } } });
      } : undefined}>
      {children}
    </div>
  ),
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) =>
    <button type="button" onClick={onPress}>{children}</button>,
}));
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
vi.mock("../../components/ui/AppBar", () => ({ AppBar: ({ subtitle }: { subtitle: string }) => <header>{subtitle}</header> }));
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
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../../native/native-glass", () => ({ NATIVE_LIQUID_GLASS_SUPPORTED: true }));
vi.mock("../../state/entities", () => ({ useThreadShell: () => lead }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: () => ({ text: " hello " }), setComposerDraftText: vi.fn(), insertComposerDraftText: vi.fn(),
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
vi.mock("./rubatoHttp", () => ({ postRubato: state.post }));
vi.mock("./roomPoll", () => ({ startRoomPoll: (delay: number, poll: () => void) => { state.poll.mockImplementation(poll); } }));

const pi = "openai-codex/gpt-6.2-sol";
const other = "anthropic/claude-opus-4-6";
const [neon, carbon, hydrogen, argon] = AGY_CHILD_MODEL_SLUGS;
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
const notice = "The conversation that started this agent has ended; read only.";
let host: HTMLDivElement;
let root: Root;
const feed = () => state.feed.mock.lastCall![0];
const composer = () => state.composer.mock.lastCall![0];
const header = () => host.querySelector("header")!.textContent;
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
  state.inset = 0;
  state.locale = "en";
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe.each([0, 34])("bottom safe area %ipt", (inset) => {
  it.each([false, true])("reserves the larger of chrome and safe area through each transition (empty: %s)", async (empty) => {
    state.inset = inset;
    act(render);
    expectBottom(inset + 12);
    expect(host.querySelector("[data-bottom]")).toBeNull();
    expect(host.textContent).not.toContain(notice);
    await poll({ items: empty ? [] : [{ kind: "user", text: "work" }] });
    expect(feed().feed.length === 0).toBe(empty);
    expect(host.textContent).toContain("Settings");
    expectBottom(inset + 12);
    measure(8);
    expectBottom(Math.max(inset, 8) + 12);
    measure(96);
    expectBottom(108);
    await poll({ unchanged: true, controllable: false, control: undefined });
    expect(host.textContent).not.toContain("Settings");
    expect(host.textContent).toContain(notice);
    const footer = host.querySelector<HTMLElement>("[data-bottom]")!;
    expect(footer.style.paddingBottom).toBe(`${Math.max(inset, 12)}px`);
    expect(footer.style.paddingTop).toBe("12px");
    expect(footer.querySelector("span")?.className).toContain("text-[13px]");
    expectBottom(inset + 12);
    measure(68);
    expectBottom(80);
    await poll({ unchanged: true });
    expectBottom(inset + 12);
    expect(host.textContent).not.toContain(notice);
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
  expect(header()).toBe("6.2 sol high · Mac · Working");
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

it("keeps Pi and AGY account routes separate, applies Pi effort and model without changing the lead", async () => {
  act(render);
  expect(header()).toBe("Claude Opus 4.6 · Mac");
  await poll();
  expect(header()).toBe("6.2 sol high · Mac · Working");
  await click("Settings");
  expect(rows("Model")).toEqual(["GPT-6.2-Sol", "Claude Opus 4.6"]);
  expect(rows("Reasoning")).toEqual(["Medium", "High"]);
  state.post.mockResolvedValueOnce({ model: pi, effort: "medium", control: { ...running, effort: "medium" } });
  await click("Medium");
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model: pi, effort: "medium" });
  expect(header()).toBe("6.2 sol medium · Mac · Working");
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
  expect(header()).toBe("Claude Opus 4.6 high · Mac · Working");
});

it.each([
  { model: hydrogen, effort: "xhigh" },
  { model: carbon, effort: "high" },
  { model: argon, effort: "high" },
])("sends $effort when switching from Neon xhigh to $model", async ({ model, effort }) => {
  act(render);
  await poll({ control: { ...running, runner: "agy", model: neon, effort: "xhigh" } });
  await click("Settings");
  state.post.mockResolvedValueOnce({ model, effort });
  await click(formatModelSlugName(model.slice("agy/".length)));
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model, effort });
});

it("offers each AGY child model once, clamps incompatible effort, and keeps pending or failed changes off the live pill", async () => {
  act(render);
  const agy = { ...running, runner: "agy", model: neon, effort: "xhigh" } as const;
  await poll({ control: agy });
  await click("Settings");
  expect(rows("Model")).toEqual(["Gemini 4 Neon", "Gemini 4 Carbon", "Gemini 4 Hydrogen", "Gemini 4 Argon"]);
  expect(rows("Reasoning")).toEqual(["Low", "Medium", "High", "Extra High"]);
  state.post.mockResolvedValueOnce({ model: carbon, effort: "high", pending: true });
  await click("Gemini 4 Carbon");
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model: carbon, effort: "high" });
  expect(state.alert).toHaveBeenCalledWith("Model change pending", "4 carbon high");
  expect(composer().selectedThread.modelSelection.model).toBe(neon);
  expect(header()).toBe("4 neon xhigh · Mac · Working");
  expect(rows("Reasoning")).toEqual(["Low", "Medium", "High"]);
  await poll({ unchanged: true, control: { ...agy, model: carbon, effort: "high" } });
  expect(header()).toBe("4 carbon high · Mac · Working");
  state.post.mockRejectedValueOnce(new Error("busy"));
  await click("Medium");
  expect(state.alert).toHaveBeenCalledWith("Could not change model", "busy");
  expect(header()).toBe("4 carbon high · Mac · Working");
  state.post.mockResolvedValueOnce({ model: hydrogen, effort: "high" });
  await click("Gemini 4 Hydrogen");
  expect(rows("Reasoning")).toContain("Extra High");
  state.post.mockResolvedValueOnce({ model: hydrogen, effort: "xhigh" });
  await click("Extra High");
  expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/agents", "setModel", { ...target, model: hydrogen, effort: "xhigh" });
  state.post.mockResolvedValueOnce({ model: argon, effort: "high" });
  await click("Gemini 4 Argon");
  expect(rows("Reasoning")).not.toContain("Extra High");
  state.locale = "ko";
  await poll({ unchanged: true, controllable: false, control: undefined });
  expect(host.textContent).toContain("이 에이전트를 시작한 대화가 종료돼 기록만 볼 수 있어.");
  expect(host.querySelector("section")).toBeNull();
});
