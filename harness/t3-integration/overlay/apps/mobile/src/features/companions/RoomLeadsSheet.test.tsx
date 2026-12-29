// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { RoomLaunchCard } from "./RoomLaunchCard";
import { RoomWorkList } from "./RoomLeadsSheet";

const state = vi.hoisted(() => ({
  focused: true, shells: [] as EnvironmentThreadShell[], open: vi.fn(), post: vi.fn(), select: vi.fn(), settle: vi.fn(), promote: vi.fn(), move: vi.fn(),
}));
vi.mock("@react-navigation/native", async () => {
  const { useEffect } = await import("react");
  return { useFocusEffect: (effect: () => () => void) =>
    useEffect(() => state.focused ? effect() : undefined, [effect, state.focused]) };
});
vi.mock("./rubatoHttp", () => ({ postRubato: state.post }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({ useSelectWorkspaceDetail: () => state.select }));
vi.mock("./AgentModelMark", () => ({ AgentModelMark: () => null }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => state.shells }));
vi.mock("../../state/threads", () => ({ environmentThreadShells: { quietThreadShellsAtom: {} } }));
vi.mock("@t3tools/client-runtime/state/thread-list", () => ({ resolveThreadListStatus: () => "idle" }));
vi.mock("gt-react-native", () => ({ useGT: () => (text: string) => text }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../home/useThreadListActions", () => ({ useThreadListActions: () => ({ settleThread: state.settle }) }));
vi.mock("../home/ThreadUndoNotice", () => ({ ThreadUndoNotice: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("./companionsStore", () => ({ useCompanions: () => ({ companions: [{ id: "segno", title: "Segno", environmentId: "mac" }] }) }));
vi.mock("../rubato-shell/threadListVisibility", () => ({
  useCompanionThreadPlacements: () => ({}),
  promoteCompanionThread: (...args: unknown[]) => state.promote(...args),
  moveThreadToCompanion: (...args: unknown[]) => state.move(...args),
}));
vi.mock("@react-native-menu/menu", () => ({
  MenuView: ({ children, actions, onPressAction }: {
    children: ReactNode;
    actions: readonly { id: string; title: string }[];
    onPressAction: (e: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {children}
      {actions.map((a) => (
        <button key={a.id} type="button" data-menu={a.id} onClick={() => onPressAction({ nativeEvent: { event: a.id } })}>
          {a.title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: ({ children, renderRightActions }: {
    children: ReactNode; renderRightActions: (progress: null, drag: null, methods: { close: () => void }) => ReactNode;
  }) => <div>{children}{renderRightActions(null, null, { close() {} })}</div>,
}));
vi.mock("react-native", () => ({
  StyleSheet: { hairlineWidth: 1 },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children, onPress, accessibilityLabel }: {
    children: ReactNode; onPress: () => void; accessibilityLabel?: string;
  }) => <button type="button" onClick={onPress} aria-label={accessibilityLabel}>{children}</button>,
  FlatList: ({ data, renderItem, ListEmptyComponent, ListHeaderComponent }: {
    data: EnvironmentThreadShell[]; renderItem: (row: { item: EnvironmentThreadShell; index: number }) => ReactNode;
    ListEmptyComponent: ReactNode; ListHeaderComponent: ReactNode;
  }) => <>{ListHeaderComponent}{data.length ? data.map((item, index) => <div key={item.id}>{renderItem({ item, index })}</div>) : ListEmptyComponent}</>,
}));

it("opens, settles and removes real work instead of showing historical launches as Starting", async () => {
  const environmentId = "mac" as EnvironmentId;
  const row = {
    id: "import:pi:mac:current", environmentId, title: "Current task", runtime: { status: "idle" }, latestRun: null,
    modelSelection: { model: "openai-codex/gpt-6.2-sol" },
    archivedAt: null, deletedAt: null, settledOverride: null, updatedAt: "2026-11-23T10:00:00Z",
  } as EnvironmentThreadShell;
  const launches = ["current", "historic"].map((sessionId) => ({
    id: sessionId, title: sessionId, sessionId, at: 0, done: 1, error: null, effort: "high",
  }));
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => root.render(<RoomWorkList environmentId={environmentId}
    sessions={new Set(launches.map(({ sessionId }) => sessionId))} launches={launches} header={<h1>Context</h1>} onOpen={state.open} />);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    state.shells = [row];
    await act(async () => render());
    expect(host.querySelector("h1")?.textContent).toBe("Context");
    expect(host.textContent).toContain("6.2 sol high");
    expect(host.textContent).not.toContain("historic");
    const rowButton = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
      button.getAttribute("aria-label")?.startsWith("Current task"),
    );
    expect(rowButton).toBeDefined();
    act(() => rowButton!.click());
    expect(state.open).toHaveBeenCalledWith({ environmentId, threadId: row.id });
    act(() => host.querySelector<HTMLButtonElement>('button[data-menu="promote"]')!.click());
    expect(state.promote).toHaveBeenCalledWith(environmentId, "current", null);
    const settleButton = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => !button.hasAttribute("data-menu") && !button.getAttribute("aria-label")?.startsWith("Current task"),
    );
    expect(settleButton).toBeDefined();
    act(() => settleButton!.click());
    expect(state.settle).toHaveBeenCalledWith(row);
    state.shells = [{ ...row, settledOverride: "settled" }];
    await act(async () => render());
    expect(host.querySelectorAll("button")).toHaveLength(0);
    expect(host.textContent).not.toContain("Current task");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});


it.each(["rubato-pi", "agy/agy-rubato-lead/neon"])("opens a %s delegate from the correct room and machine", async (model) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const peer = { environmentId: "vm", threadId: "mcp:launch:child" };
  const delegatedFrom = { environmentId: "mac", threadId: "room" };
  const row = { id: peer.threadId, environmentId: peer.environmentId, delegatedFrom, title: "VM task", modelSelection: { model },
    archivedAt: null, deletedAt: null, settledOverride: null, runtime: null, latestRun: null, updatedAt: "2026-12-01" };
  state.shells = [row, { ...row, delegatedFrom: { ...delegatedFrom, environmentId: "another" } },
    { ...row, delegatedFrom: { ...delegatedFrom, threadId: "regular" } }] as unknown as EnvironmentThreadShell[];
  const launch = { id: "call", at: 0, done: 1, title: "VM task", sessionId: "peer:handle", error: null };
  try {
    await act(async () => root.render(<RoomWorkList environmentId={"mac" as EnvironmentId} roomThreadId="room"
      sessions={new Set([launch.sessionId])} header={<h1>Context</h1>} onOpen={state.open} />));
    expect(host.querySelectorAll("button[aria-label]")).toHaveLength(1);
    expect(host.querySelector('[data-menu="promote"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>("button[aria-label]")!.click());
    expect(state.open).toHaveBeenLastCalledWith(peer);
    for (const answer of [{ threadId: null, peer }, { threadId: "import:local:child", peer: null }]) {
      state.post.mockResolvedValueOnce(answer);
      const sessionId = answer.peer ? launch.sessionId : "child";
      await act(async () => root.render(<RoomLaunchCard environmentId={"mac" as EnvironmentId} launch={{ ...launch, sessionId }} />));
      await act(async () => host.querySelector("button")!.click());
      expect(state.post).toHaveBeenLastCalledWith("mac", "/rubato/companion", "thread", { sessionId });
      expect(state.select).toHaveBeenLastCalledWith({ name: "Thread", params: answer.peer ?? { environmentId: "mac", threadId: answer.threadId } });
    }
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("does not reopen a task after leaving the room while its PC is answering", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const launch = { id: "call", at: 0, done: 1, title: "Task", sessionId: "old", error: null };
  const render = () => root.render(<RoomLaunchCard environmentId={"mac" as EnvironmentId} launch={launch} />);
  const answer = Promise.withResolvers<{ threadId: string }>();
  state.select.mockClear();
  state.post.mockReturnValueOnce(answer.promise);
  try {
    state.focused = true;
    await act(async () => render());
    act(() => host.querySelector("button")!.click());
    state.focused = false;
    await act(async () => render());
    // Returning to the same room must not revive its earlier tap.
    state.focused = true;
    await act(async () => render());
    await act(async () => answer.resolve({ threadId: "stale" }));
    expect(state.select).not.toHaveBeenCalled();
    state.post.mockResolvedValueOnce({ threadId: "fresh" });
    await act(async () => host.querySelector("button")!.click());
    expect(state.select).toHaveBeenCalledExactlyOnceWith({ name: "Thread", params: { environmentId: "mac", threadId: "fresh" } });
  } finally {
    state.focused = true;
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
