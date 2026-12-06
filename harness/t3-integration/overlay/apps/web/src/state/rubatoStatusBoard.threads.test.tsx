// @vitest-environment jsdom
import type { EnvironmentId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { BoardNode, StatusBoard } from "./rubatoStatusBoard";

// The board asks the environment's server which thread shows each session; here the server is a fake.
vi.mock("./session", () => ({ readPreparedConnection: () => ({}) }));
vi.mock("./rubatoHttp", () => ({
  postRubato: vi.fn(),
  rubatoHttpAccess: async () => ({ baseUrl: "http://board.test", credentials: "omit", headers: {} }),
}));

const { useBoardThreads } = await import("./rubatoStatusBoard");

const ENVIRONMENT = "local" as EnvironmentId;
const lead = (sessionId: string): BoardNode => ({
  id: sessionId, sessionId, role: "lead", task: null, model: null, effort: null, status: null, lifecycle: "live",
  turnOpen: false, pendingTool: null, lastActivityAt: null, startedAt: null, endedAt: null, narration: null, steps: [],
  toolCalls: null, messages: null, parentSessionId: null, open: { hostSessionId: sessionId, agentId: null, history: true },
});
const board = (sessionId: string): StatusBoard => ({
  version: "v",
  clockOffset: 0,
  groups: [{ kind: "team", id: `team:${sessionId}`, name: "past", status: "active", cwd: "/work", startedAt: null,
    lead: lead(sessionId), members: [], board: null, log: [] }],
});

let dispose = () => {};
afterEach(() => {
  dispose();
  vi.unstubAllGlobals();
});

// A board that stops changing (a past team, a quiet project) gets no new answer after the thread
// lookup returns. The card must still move off "Finding its conversation…" once the answer is in.
async function render(sessionId: string, threads: Record<string, string | null>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ threads }), { status: 200 })));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const fixed = board(sessionId);
  function Card() {
    const threadOf = useBoardThreads(ENVIRONMENT, fixed);
    const thread = threadOf(sessionId);
    return <span data-thread={thread === undefined ? "asking" : thread === null ? "none" : thread} />;
  }
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  await act(async () => root.render(<Card />));
  return () => host.querySelector("span")?.dataset.thread;
}

it("a card on an unchanging board shows the thread the server named once it answers", async () => {
  const thread = await render("s-found", { "s-found": "thread-7" });
  await vi.waitFor(() => expect(thread()).toBe("thread-7"));
});

it("a card on an unchanging board says no thread shows it once the server says so", async () => {
  const thread = await render("s-none", { "s-none": null });
  await vi.waitFor(() => expect(thread()).toBe("none"));
});
