// @vitest-environment jsdom
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act, createElement as h, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { usePublishedThreadAgents, useRubatoThreadSessionState } from "./rubatoThreadAgents";

const mock = vi.hoisted(() => ({
  active: true,
  focused: true,
  fetch: vi.fn(async (_host: unknown, url: string, _init: { signal: AbortSignal }) => ({
    ok: true,
    json: async () => ({ agents: [{ taskId: url.split("=").at(-1) }] }),
  })),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => mock.focused }));
vi.mock("../../lib/appState", () => ({ useAppActive: () => mock.active }));
vi.mock("../companions/copy", () => ({ phoneLocale: () => "ko" }));
vi.mock("../companions/rubatoHttp", () => ({
  awaitPrepared: async (environmentId: string) => ({ httpBaseUrl: "https://" + environmentId }),
  rubatoFetch: mock.fetch,
}));

type Props = { room: string; host?: string };
function target({ room, host }: Props) {
  return { environmentId: (host ?? "mac") as EnvironmentId, threadId: room as ThreadId };
}
function Owner(props: Props) {
  const state = useRubatoThreadSessionState(target(props));
  return h("span", null, state?.agents?.[0]?.taskId ?? "-");
}
function Card(props: Props) {
  const state = usePublishedThreadAgents(target(props));
  return h("i", null, state?.agents?.[0]?.taskId ?? "-");
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.active = true;
  mock.focused = true;
  mock.fetch.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("polls once for a visible thread and its inspector, pausing and cancelling only when appropriate", async () => {
  const view = (sheet: boolean) => h(Fragment, null, h(Owner, { key: "detail", room: "a" }), sheet && h(Owner, { key: "sheet", room: "a" }), h(Card, { room: "a" }));
  await act(async () => { root.render(view(true)); });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(mock.fetch).toHaveBeenCalledTimes(16); // immediate, then once per 4 s regardless of number of owners
  expect(host.textContent).toBe("aaa");
  await act(async () => { root.render(view(false)); });
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
  expect(mock.fetch).toHaveBeenCalledTimes(17);
  const lastSignal = mock.fetch.mock.calls.at(-1)![2].signal;
  mock.active = false;
  await act(async () => { root.render(view(true)); });
  expect(lastSignal.aborted).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(mock.fetch).toHaveBeenCalledTimes(17);
  expect(host.textContent).toBe("aaa");
  mock.active = true;
  await act(async () => { root.render(view(true)); });
  expect(mock.fetch).toHaveBeenCalledTimes(18);
});

it("stops polling a covered thread while the app stays active and refreshes on return", async () => {
  await act(async () => { root.render(h(Owner, { room: "a" })); });
  expect(mock.fetch).toHaveBeenCalledTimes(1);
  const signal = mock.fetch.mock.calls[0]![2].signal;

  mock.focused = false;
  await act(async () => { root.render(h(Owner, { room: "a" })); });
  expect(signal.aborted).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(mock.fetch).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("a");

  mock.focused = true;
  await act(async () => { root.render(h(Owner, { room: "a" })); });
  expect(mock.fetch).toHaveBeenCalledTimes(2);
});

it("releases snapshots of closed threads and keeps identical thread IDs on different hosts independent", async () => {
  const rooms = Array.from({ length: 32 }, (_, i) => "thread-" + i);
  for (const room of rooms) {
    await act(async () => { root.render(h(Owner, { room })); });
    expect(host.textContent).toBe(room);
  }
  await act(async () => { root.render(null); });
  await act(async () => { root.render(h(Fragment, null, ...rooms.map(room => h(Card, { key: room, room })))); });
  expect(host.textContent).toBe("-".repeat(rooms.length));
  expect(mock.fetch).toHaveBeenCalledTimes(32);
  await act(async () => { root.render(h(Fragment, null, h(Owner, { host: "one", room: "same" }), h(Owner, { host: "two", room: "same" }))); });
  expect(mock.fetch.mock.calls.slice(32).map(call => call[1])).toEqual([
    "https://one/rubato/session-state?threadId=same", "https://two/rubato/session-state?threadId=same",
  ]);
});
