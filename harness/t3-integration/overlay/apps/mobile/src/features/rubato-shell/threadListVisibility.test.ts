// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useThreadListVisibility } from "./threadListVisibility";
import type { ListThread } from "./threadListVisibilityModel";

const { post, save } = vi.hoisted(() => ({
  post: vi.fn<(_env: string, _route: string, action: string) => Promise<unknown>>(),
  save: vi.fn(async (_key: string, _text: string) => {}),
}));
vi.mock("expo-sqlite/kv-store", () => ({ default: { getItemSync: () => null, setItemAsync: save } }));
vi.mock("react-native", () => ({ View: "div" }));
vi.mock("../../components/ui/AppText", () => ({}));
vi.mock("../../components/ui/SegmentedControl", () => ({}));
vi.mock("../settings/components/SettingsSection", () => ({}));
vi.mock("../settings/components/SettingsSwitchRow", () => ({}));
vi.mock("./watchLaterCopy", () => ({}));
vi.mock("../../state/preferences", () => ({ mobilePreferencesAtom: {}, saveMobilePreferences: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => () => {} }));
vi.mock("@effect/atom-react", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  return { useAtomValue: () => AsyncResult.success({}) };
});
vi.mock("../../lib/appState", () => ({ useAppActive: () => true }));
vi.mock("../companions/copy", () => ({}));
vi.mock("../companions/rubatoHttp", () => ({ postRubato: post }));
vi.mock("../companions/companionsStore", () => ({
  useCompanions: () => ({
    companions: [{ id: "segno", environmentId: "mac", sessionId: "room" }],
    answered: new Set(["mac"]),
  }),
}));

it("never paints an unclassified import while inventory warms, room history lags, or a new row arrives", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const row = (id: string, source: ListThread["source"] = {}): ListThread =>
    ({ id: `import:pi:${id}`, projectId: "p", environmentId: "mac", source });
  const mine = row("mine");
  const lead = row("lead");
  const moved = row("moved");
  const rows = [mine, lead, moved];
  const frames: string[][] = [];
  function List({ items }: { items: ListThread[] }) {
    const list = useThreadListVisibility(true, items);
    frames.push(list.threads.map((thread) => thread.id));
    return null;
  }
  const render = (items: ListThread[]) => act(async () => root.render(createElement(List, { items })));
  let inventory: string[] | null = null;
  let release!: (result: unknown) => void;
  post.mockImplementation(async (_env, _route, action) => {
    if (action === "lead-sessions") return { sessionIds: inventory };
    if (action === "thread-placements") return { placements: { moved: { mode: "companion", companionId: "segno" } } };
    return new Promise((resolve) => { release = resolve; });
  });
  try {
    await render(rows);
    expect(post).toHaveBeenCalledTimes(3);
    await act(async () => release({ workSessionIds: [] }));
    expect(frames.every((frame) => !frame.length)).toBe(true);
    expect(save).not.toHaveBeenCalled();
    inventory = [];
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(frames.at(-1)).toEqual([]);
    await act(async () => release({ workSessionIds: ["lead"] }));
    expect(frames.at(-1)).toEqual([mine.id]);
    expect(save).toHaveBeenCalledTimes(1);
    await render([...rows, row("new")]);
    expect(frames.at(-1)).toEqual([mine.id]);
    await render([row("mine", { rubatoListRole: "ordinary" }), row("new", { rubatoListRole: "companion" })]);
    expect(frames.every((frame) => frame.every((id) => id === mine.id))).toBe(true);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
