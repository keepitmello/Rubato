// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { entryTitle, useCompanions } from "./companionsStore";
import { renameCompanion } from "./companionNames";

const { catalog, hosts } = vi.hoisted(() => ({ hosts: { ids: ["mac"] }, catalog: vi.fn(async (_env: string, _route: string, _action: string, _body: Record<string, unknown>): Promise<unknown> => ({ companions: [] })) }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, Settings: { get: () => ["en-US"] }, AppState: {
  currentState: "active", addEventListener: () => ({ remove() {} }),
} }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("../../../modules/rubato-call", () => ({ RubatoCall: null }));
vi.mock("./callStore", () => ({ callApi: { companions: async () => [] } }));
vi.mock("./rubatoHttp", () => ({ postRubato: catalog }));
vi.mock("expo-sqlite/kv-store", () => ({ default: { getItemSync: () => null, setItemAsync: async () => {} } }));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: hosts.ids.map(environmentId => ({ environmentId })) }) }));

function List({ visible }: { visible: boolean }) {
  useCompanions(visible);
  return null;
}

it("localizes only the default Segno name, using the app locale even before a Mac answers", () => {
  for (const original of [null, "segno", "Segno", "세뇨"]) {
    expect(entryTitle("segno", original, "ko-KR")).toBe("세뇨");
    expect(entryTitle("segno", original, "en-US")).toBe("Segno");
  }
  expect(entryTitle("other", "Segno", "ko")).toBe("Segno");
  expect(entryTitle("segno", "Muse", "ko")).toBe("Muse");
  try {
    renameCompanion("segno", "Segno");
    expect(entryTitle("segno", "Segno", "ko")).toBe("Segno");
    renameCompanion("segno", "소리");
    expect(entryTitle("segno", "Segno", "en")).toBe("소리");
  } finally {
    renameCompanion("segno", "");
  }
  expect(entryTitle("segno", "Segno", "ko")).toBe("세뇨");
});

it("a covered list stops polling; fast pops reuse fresh data and a later pop refreshes once", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const show = (visible: boolean) => act(async () => root.render(createElement(List, { visible })));
  try {
    await show(true);
    for (let i = 0; i < 10; i++) { await show(false); await show(true); }
    expect(catalog).toHaveBeenCalledTimes(1);
    await show(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    expect(catalog).toHaveBeenCalledTimes(1);
    await show(true);
    expect(catalog).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each([false, true])("uses the slow roster poll while browsing (unfinished first meeting: %s)", async (unfinished) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetModules();
  const { useCompanions: useRoster, useCompanion: useRoom } = await import("./companionsStore");
  let missingThread = false;
  const rooms = [
    { id: "new", title: unfinished ? null : "New", sessionId: "n", onboarding: unfinished ? { items: [] } : null },
    { id: "other", title: "Other", sessionId: "o", onboarding: null },
  ];
  const fallback = catalog.getMockImplementation();
  catalog.mockImplementation(async (_env, _route, action, body) => {
    if (action === "companions") return { companions: rooms };
    if (action === "thread") return { threadId: missingThread && body.companionId === "new" ? null : body.companionId };
    return { avatar: null };
  });
  let refresh!: () => Promise<void>;
  function Room({ id }: { id: string }) {
    useRoom(id, "mac");
    return null;
  }
  function App({ id }: { id: string | null }) {
    refresh = useRoster().refresh;
    return id ? createElement(Room, { id }) : null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (id: string | null) => act(async () => root.render(createElement(App, { id })));
  async function countPolls(ms: number) {
    catalog.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    return catalog.mock.calls.filter(([, , action]) => action === "companions").length;
  }
  try {
    await show(null);
    expect(await countPolls(120_000)).toBe(1);
    await show("other");
    expect(await countPolls(120_000)).toBe(1);
    await show("new");
    expect(await countPolls(10_000)).toBe(unfinished ? 2 : 0);
    await show(null);
    missingThread = true;
    await act(async () => { await refresh(); });
    expect(await countPolls(10_000)).toBe(2);
    missingThread = false;
    await act(async () => { await refresh(); });
    expect(await countPolls(10_000)).toBe(0);
  } finally {
    act(() => root.unmount());
    if (fallback) catalog.mockImplementation(fallback);
    catalog.mockClear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("drops unpaired rooms immediately and does not let an old Mac's refresh replace the new roster", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetModules();
  const { useCompanions: useRoster } = await import("./companionsStore");
  const root = createRoot(document.createElement("div"));
  const fallback = catalog.getMockImplementation();
  let release!: () => void;
  let refreshing!: Promise<void>;
  let refresh!: () => Promise<void>;
  let holdA = false;
  const titles: string[] = [];
  catalog.mockImplementation(async (env, _route, action) => {
    if (action !== "companions") return { avatar: null };
    if (env === "a" && holdA) await new Promise<void>((resolve) => { release = resolve; });
    return { companions: [{ id: "friend", title: env, sessionId: null }] };
  });
  function List() {
    const roster = useRoster();
    refresh = roster.refresh;
    titles.push(roster.companions.map(c => c.title).join(","));
    return null;
  }
  const pair = async (...ids: string[]) => {
    hosts.ids = ids;
    await act(async () => root.render(createElement(List)));
  };
  try {
    await pair("a");
    expect(titles.at(-1)).toBe("a");
    holdA = true;
    refreshing = refresh();
    await pair();
    const afterUnpair = titles.at(-1);
    await pair("b");
    const beforeLateReply = titles.at(-1);
    await act(async () => { release(); await refreshing; });
    expect([afterUnpair, beforeLateReply, titles.at(-1)]).toEqual(["", "b", "b"]);
  } finally {
    act(() => root.unmount());
    hosts.ids = ["mac"];
    if (fallback) catalog.mockImplementation(fallback);
    catalog.mockClear();
    vi.unstubAllGlobals();
  }
});

it("does not treat the previous Mac's answer as an empty roster from the new Mac", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetModules();
  const { useCompanions: useRoster } = await import("./companionsStore");
  const root = createRoot(document.createElement("div"));
  const fallback = catalog.getMockImplementation();
  let online = false;
  let state!: ReturnType<typeof useRoster>;
  catalog.mockImplementation(async (env, _route, action) => {
    if (action !== "companions") return { avatar: null };
    if (env === "b" && !online) throw new Error("Mac is offline");
    return { companions: env === "a" ? [] : [{ id: "friend", title: "Friend", sessionId: null }] };
  });
  function List() { state = useRoster(); return null; }
  const pair = async (id: string) => {
    hosts.ids = [id];
    await act(async () => root.render(createElement(List)));
  };
  try {
    await pair("a");
    expect(state.loaded).toBe(true); // a confirmed empty answer
    await pair("b");
    expect(state.error).toBe("Mac is offline");
    expect(state.loaded).toBe(false);
    online = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(state.companions.map(c => c.title)).toEqual(["Friend"]);
    expect(state.loaded).toBe(true);
  } finally {
    act(() => root.unmount());
    hosts.ids = ["mac"];
    if (fallback) catalog.mockImplementation(fallback);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("shows a responsive Mac's room before a second paired Mac finishes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetModules();
  hosts.ids = ["slow", "fast"];
  catalog.mockClear();
  const { useCompanions: useRoster } = await import("./companionsStore");
  const root = createRoot(document.createElement("div"));
  const fallback = catalog.getMockImplementation();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let roster!: ReturnType<typeof useRoster>;
  catalog.mockImplementation(async (env, _route, action) => {
    if (action === "companions") {
      if (env === "slow") await pending;
      return { companions: [{ id: "friend", title: env, sessionId: env }] };
    }
    return action === "thread" ? { threadId: env + "-room" } : { avatar: null };
  });
  function List() { roster = useRoster(); return null; }
  const rooms = () => roster.companions.map(room => [room.environmentId, room.threadId]);
  try {
    await act(async () => { root.render(createElement(List)); });
    expect(rooms()).toEqual([["fast", "fast-room"]]);
    await act(async () => { release(); });
    expect(rooms()).toEqual([["slow", "slow-room"], ["fast", "fast-room"]]);
    expect(catalog.mock.calls.filter(([, , action]) => action === "companions")).toHaveLength(2);
  } finally {
    await act(async () => { release(); root.unmount(); });
    hosts.ids = ["mac"];
    if (fallback) catalog.mockImplementation(fallback);
    catalog.mockClear();
    vi.unstubAllGlobals();
  }
});
