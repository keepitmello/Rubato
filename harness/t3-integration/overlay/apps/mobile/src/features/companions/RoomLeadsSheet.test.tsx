// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";
import { RoomWorkList } from "./RoomLeadsSheet";

const state = vi.hoisted(() => ({
  shells: [] as EnvironmentThreadShell[], open: vi.fn(), settle: vi.fn(),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => state.shells }));
vi.mock("../../state/threads", () => ({ steadyNavigationThreadShellsAtom: {} }));
vi.mock("gt-react-native", () => ({ useGT: () => (text: string) => text }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../home/useThreadListActions", () => ({ useThreadListActions: () => ({ settleThread: state.settle }) }));
vi.mock("../home/ThreadUndoNotice", () => ({ ThreadUndoNotice: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: ({ children, renderLeftActions }: {
    children: ReactNode; renderLeftActions: (progress: null, drag: null, methods: { close: () => void }) => ReactNode;
  }) => <div>{children}{renderLeftActions(null, null, { close() {} })}</div>,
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
    modelSelection: { model: "test-model" },
    archivedAt: null, deletedAt: null, settledOverride: null, updatedAt: "2026-11-23T10:00:00Z",
  } as EnvironmentThreadShell;
  const launches = ["current", "historic"].map((sessionId) => ({
    id: sessionId, title: sessionId, sessionId, at: 0, done: 1, error: null,
  }));
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => root.render(<RoomWorkList environmentId={environmentId}
    sessions={new Set(launches.map(({ sessionId }) => sessionId))} header={<h1>Context</h1>} onOpen={state.open} />);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    state.shells = [row];
    await act(async () => render());
    expect(host.querySelector("h1")?.textContent).toBe("Context");
    expect(host.textContent).toContain(formatModelSlugName(row.modelSelection.model));
    expect(host.textContent).not.toMatch(/historic|Starting/);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Current task, Idle work"]')!.click());
    expect(state.open).toHaveBeenCalledWith(row.id);
    act(() => Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "Settle")!.click());
    expect(state.settle).toHaveBeenCalledWith(row);
    state.shells = [{ ...row, settledOverride: "settled" }];
    await act(async () => render());
    expect(host.textContent).toContain("No work to pick up");
    expect(host.textContent).not.toContain("Current task");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
