import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { BoardGroup, BoardNode, StatusBoard } from "./rubatoStatusBoard";
import { workingAgentsBySession, workingAgentsByThread } from "./rubatoWorkingAgents";

const NOW = Date.parse("2026-12-06T07:00:00.000Z");
const node = (id: string, overrides: Partial<BoardNode> = {}): BoardNode => ({
  id, sessionId: null, task: null, model: "anthropic/claude-sonnet-5-5", effort: null, status: "running",
  lifecycle: "live", turnOpen: true, pendingTool: null, lastActivityAt: NOW, startedAt: NOW - 60_000,
  endedAt: null, narration: null, steps: [], toolCalls: null, messages: null, parentSessionId: null,
  open: { hostSessionId: "lead-a", agentId: id, history: true }, ...overrides,
});
const group = (overrides: Partial<BoardGroup>): BoardGroup => ({
  kind: "agents", id: "g", name: null, status: null, cwd: "/work", startedAt: NOW - 60_000,
  lead: node("lead-a", { role: "lead", open: { hostSessionId: "lead-a", agentId: null, history: true } }),
  members: [], board: null, log: [], ...overrides,
});
const board = (groups: BoardGroup[]): StatusBoard => ({ version: "v", groups, clockOffset: 0 });

describe("workingAgentsBySession", () => {
  it("lists only agents whose turn is open, under the session that started them", () => {
    const bySession = workingAgentsBySession(board([
      group({ members: [
        node("st_a", { narration: "Comparing screenshots" }),
        node("st_b", { turnOpen: false, narration: "done" }),
        node("st_c", { lifecycle: "lost" }),
        node("st_d", { lifecycle: "ended" }),
      ] }),
    ]));
    expect([...bySession.keys()]).toEqual(["lead-a"]);
    expect(bySession.get("lead-a")?.map((agent) => agent.id)).toEqual(["st_a"]);
    expect(bySession.get("lead-a")?.[0]?.doing).toBe("Comparing screenshots");
    // The folder its conversation lives in, which the phone sends to open it.
    expect(bySession.get("lead-a")?.[0]?.cwd).toBe("/work");
  });

  it("keeps an agent that has been silent for a long time: silence is not judged", () => {
    const bySession = workingAgentsBySession(board([
      group({ members: [node("st_long", { lastActivityAt: NOW - 45 * 60_000, pendingTool: "bash" })] }),
    ]));
    expect(bySession.get("lead-a")?.[0]).toMatchObject({ id: "st_long", doing: "bash" });
  });

  it("names team members, not plain subagents, and merges a lead's groups", () => {
    const bySession = workingAgentsBySession(board([
      group({ kind: "team", id: "t1", name: "imgbox", members: [node("st_v", { name: "verifier", task: "Check uploads" })] }),
      group({ kind: "agents", id: "a1", members: [node("st_s", { name: "Translate files", task: "Translate files" })] }),
    ]));
    expect(bySession.get("lead-a")?.map((agent) => [agent.id, agent.name, agent.team, agent.doing])).toEqual([
      ["st_v", "verifier", "imgbox", "Check uploads"],
      ["st_s", null, null, "Translate files"],
    ]);
  });

  it("keeps live idle members of an active team visible and drops failed/stopped/ended teams and members", () => {
    const bySession = workingAgentsBySession(board([
      group({
        kind: "team",
        id: "t-live",
        name: "updater",
        status: "active",
        members: [
          node("st_owner", { name: "owner", turnOpen: false, lifecycle: "live", status: "completed", narration: "Sent to verifier" }),
          node("st_verifier", { name: "verifier", turnOpen: true, lifecycle: "live", status: "running", narration: "Checking" }),
          node("st_err", { name: "broken", turnOpen: false, lifecycle: "failed", status: "failed" }),
          node("st_err_live", { name: "ghost", turnOpen: true, lifecycle: "live", status: "failed" }),
        ],
      }),
      group({
        kind: "team",
        id: "t-done",
        name: "finished",
        status: "completed",
        members: [node("st_old", { name: "old", turnOpen: false, lifecycle: "live" })],
      }),
      group({
        kind: "team",
        id: "t-failed",
        name: "crashed",
        status: "failed",
        members: [node("st_crash", { name: "crash", turnOpen: true, lifecycle: "live" })],
      }),
    ]));
    expect(bySession.get("lead-a")?.map((agent) => [agent.id, agent.name, agent.team, agent.working])).toEqual([
      ["st_owner", "owner", "updater", false],
      ["st_verifier", "verifier", "updater", true],
    ]);
  });

  it("keeps an active team visible even when every live member is resting (idle)", () => {
    const bySession = workingAgentsBySession(board([
      group({
        kind: "team",
        id: "t-idle",
        name: "release",
        status: "active",
        members: [
          node("st_a", { name: "owner", turnOpen: false, lifecycle: "live", status: "completed" }),
          node("st_b", { name: "verifier", turnOpen: false, lifecycle: "live", status: "completed" }),
        ],
      }),
    ]));
    expect(bySession.get("lead-a")?.map((agent) => [agent.id, agent.working])).toEqual([
      ["st_a", false],
      ["st_b", false],
    ]);
  });

  it.each(["owner", "verifier"])("attaches only working children to their %s, never to another project or the lead", (role) => {
    const member = node("st_member", { name: "staff", role, turnOpen: false });
    const nested = node("st_n", { task: "Check navigation", narration: "Reading", open: { hostSessionId: null, agentId: "st_n", history: true, reason: "nested" } });
    const sub = group({ lead: { ...member, role: "member" }, members: [nested, node("st_closed", { turnOpen: false })] });
    const team = group({ kind: "team", name: "links", members: [member] });
    const rows = workingAgentsBySession(board([sub, team, { ...team, cwd: "/other" }, group({ members: [node("st_direct")] })]));
    expect([...rows.keys()]).toEqual(["lead-a"]);
    const agents = rows.get("lead-a")!;
    expect(agents.map((a) => a.id)).toEqual(["st_member", "st_member", "st_direct"]);
    expect(agents[0]).toMatchObject({ role, working: false, children: [{ id: "st_n", task: "Check navigation", doing: "Reading", cwd: "/work", hostSessionId: "lead-a" }] });
    expect(agents[1]?.children).toBeUndefined();
    expect(workingAgentsBySession(board([team, sub])).get("lead-a")?.[0]).toEqual(agents[0]);
    expect(workingAgentsBySession(board([sub, { ...team, status: "completed" }])).size).toBe(0);
  });

  it("does not turn an orphaned subagent into a direct one", () => {
    const nested = node("st_n", { open: { hostSessionId: null, agentId: "st_n", history: true, reason: "nested" } });
    expect(workingAgentsBySession(board([group({ members: [nested] })])).size).toBe(0);
  });

  it("has nothing before the first answer", () => {
    expect(workingAgentsBySession(null).size).toBe(0);
  });
});

describe("workingAgentsByThread", () => {
  const env = "env-1" as EnvironmentId;
  const key = (thread: string) => scopedThreadKey(scopeThreadRef(env, thread as ThreadId));

  it("keys each session's agents by the thread that shows it, and drops a session no thread shows", () => {
    const bySession = workingAgentsBySession(board([
      group({ members: [node("st_a")] }),
      group({ id: "g2", members: [node("st_b", { open: { hostSessionId: "lead-b", agentId: "st_b", history: true } })] }),
    ]));
    const byThread = workingAgentsByThread(env, bySession, (session) => (session === "lead-a" ? "thread-a" : null));
    expect([...byThread.keys()]).toEqual([key("thread-a")]);
    expect(byThread.get(key("thread-a"))?.map((agent) => agent.id)).toEqual(["st_a"]);
  });

  it("has nothing without an environment", () => {
    expect(workingAgentsByThread(null, workingAgentsBySession(board([group({ members: [node("st_a")] })])), () => "t").size).toBe(0);
  });
});
