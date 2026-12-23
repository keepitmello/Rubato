// @vitest-environment jsdom
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { deriveAgentPanelModel, type RubatoSubagent as RuntimeSubagent } from "./rubatoAgentPanelModel";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

// Exercise the panel's real selection store without mounting the timeline or its diff worker.
vi.mock("./RubatoAgentSession", () => ({ RubatoAgentSession: vi.fn(() => null) }));

import { setOpenedInPanel, usePanelViewStore } from "../rubatoPanelViews";
import { RubatoAgentSession } from "./RubatoAgentSession";
import {
  RubatoAgentsPanel,
  AgentSessionHeader,
  agentMetaParts,
  boardTaskStateLabel,
  findPanelAgent,
  memberWork,
  rowLiveness,
  splitAgentsByActivity,
} from "./RubatoAgentsPanel";
import type { BoardGroup, BoardNode } from "../state/rubatoStatusBoard";

const AT = "2026-09-27T03:00:00.000Z";

function agent(overrides: Partial<RuntimeSubagent> & Pick<RuntimeSubagent, "id">): RuntimeSubagent {
  return {
    kind: "subagent",
    title: "opus-5-5 · high · Isolated T3 sandbox for the…",
    label: "Isolated T3 sandbox for the Agents panel redesign",
    modelLabel: "Opus 5.5 · High",
    memberName: null,
    board: null,
    awaiting: [],
    assignment: null,
    role: null,
    model: "anthropic/claude-opus-5-5",
    effort: "high",
    status: "running",
    activationCount: 1,
    usage: { totalTokens: 1200, toolUses: 52, speedIndex: 176, turns: 14 },
    progress: "Now writing the script and helpers.",
    lastToolName: null,
    result: null,
    error: null,
    outputFile: null,
    parentAgentId: null,
    agentIndex: null,
    phaseIndex: null,
    phaseTitle: null,
    attempt: null,
    workflowName: null,
    phases: [],
    runHandles: null,
    childThreadId: null,
    recentActivity: [],
    firstSeenAt: AT,
    startedAt: AT,
    completedAt: null,
    updatedAt: AT,
    ...overrides,
  };
}

function render(agents: RuntimeSubagent[]): string {
  return renderToStaticMarkup(<RubatoAgentsPanel model={deriveAgentPanelModel({ agents })} />);
}

/** What a person reads: counts are split into one element per part for the Korean interface. */
const textOf = (html: string) => html.replace(/<[^>]*>/g, "");

describe("RubatoAgentsPanel", () => {
  it("replaces the open agent across depths and returns to the same list on Lead", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const prevGetAnimations = Element.prototype.getAnimations;
    if (!prevGetAnimations) Element.prototype.getAnimations = () => [];
    const environmentId = EnvironmentId.make("local");
    const threadId = ThreadId.make("lead-thread");
    const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
    const model = deriveAgentPanelModel({ agents: [
      agent({ id: "st_a", label: "First" }), agent({ id: "st_b", label: "Second" }),
    ] });
    const onOpenThread = vi.fn();
    const host = document.createElement("div");
    const root = createRoot(host);
    const current = () => vi.mocked(RubatoAgentSession).mock.lastCall![0];
    const opened = () => usePanelViewStore.getState().opened.agents[key];
    try {
      await act(async () => root.render(
        <RubatoAgentsPanel model={model} environmentId={environmentId} threadId={threadId}
          cwd="/p" onOpenThread={onOpenThread} />,
      ));
      const first = host.querySelector<HTMLButtonElement>('button[aria-label^="First:"]')!;
      act(() => first.click());
      expect(opened()).toBe("st_a");
      act(() => current().onSelectNode!({
        kind: "agent", id: "node-b", parentId: "lead", taskId: "st_b", label: "Old title",
      }));
      expect(opened()).toBe("st_b");
      expect(current().agent.label).toBe("Second");
      act(() => current().onSelectNode!({
        kind: "agent", id: "node-c", parentId: "node-b", taskId: "st_deep",
        label: "Audit links", model: "provider/model", effort: "high", status: "completed",
      }));
      expect(opened()).toBe("st_deep");
      expect(current().target).toMatchObject({ threadId, taskId: "st_deep", cwd: "/p" });
      expect(current().agent).toMatchObject({
        label: "Audit links", model: "provider/model", effort: "high", status: "completed",
      });
      act(() => current().onSelectNode!({
        kind: "companion", id: "home", parentId: null, label: "Segno", threadId: "home-thread",
      }));
      expect(onOpenThread).toHaveBeenCalledWith(ThreadId.make("home-thread"));
      act(() => current().onSelectNode!({ kind: "lead", id: "lead", parentId: "home", label: "Lead" }));
      expect(opened()).toBeUndefined();
      expect(host.contains(first)).toBe(true);
      expect(first.closest(".hidden")).toBeNull();
      expect(host.textContent).not.toContain("Audit links");
    } finally {
      act(() => root.unmount());
      setOpenedInPanel("agents", key, null);
      vi.unstubAllGlobals();
      if (!prevGetAnimations) delete (Element.prototype as { getAnimations?: unknown }).getAnimations;
    }
  });

  it("resolves out-of-order descendants by session or task, excluding other threads and folders", () => {
    const model = deriveAgentPanelModel({ agents: [agent({ id: "st_owner" })] });
    const group = (task: string | null, session: string, child: string, cwd = "/p"): BoardGroup => {
      const node: BoardNode = {
        id: child, sessionId: `${child}-session`, task: child, model: "agy/gemini-4-neon", effort: "xhigh",
        status: "running", lifecycle: "live", turnOpen: true, pendingTool: null, lastActivityAt: null,
        startedAt: null, endedAt: null, narration: null, steps: [], toolCalls: null, messages: null,
        parentSessionId: session,
      };
      return {
        id: session, kind: "agents", cwd, name: null, status: null, startedAt: null, board: null, log: [],
        lead: { ...node, id: session, sessionId: session, open: { hostSessionId: session, agentId: task, history: true } },
        members: [node],
      };
    };
    const { all, working } = memberWork({
      version: "1", clockOffset: 0,
      groups: [
        group(null, "st_child-session", "st_nested"),
        group("st_elsewhere", "another", "st_other"),
        group("st_owner", "owner", "st_child"),
        group("st_nested", "nested", "st_owner"),
        group("st_nested", "nested", "st_wrong", "/other"),
      ],
    }, model, "/p");
    expect([...all.keys()]).toEqual(["st_child", "st_nested"]);
    expect(working.get("st_child")?.[0]).toMatchObject({ id: "st_nested", effort: "xhigh" });
  });

  it("uses the live model, effort and status rather than the original launch label", () => {
    const html = textOf(renderToStaticMarkup(
      <AgentSessionHeader agent={agent({ id: "st_nested", status: "completed" })} inTeam={false}
        control={{ model: "agy/gemini-4-neon", effort: "low", runner: "agy", status: "running", controllable: true, canSetModel: true }} />,
    ));
    expect(html).toContain("gemini-4-neon · low");
    expect(html).toContain("Working");
    expect(html).not.toContain("Opus");
  });

  it("an agent row leads with its task and names the model as the picker does, with turns instead of tools", () => {
    const html = render([agent({ id: "st_a" })]);
    expect(html).toContain("Isolated T3 sandbox for the Agents panel redesign");
    expect(html).not.toContain("opus-5-5 · high ·");
    const meta = agentMetaParts(agent({ id: "st_a" }));
    expect(meta.slice(0, 2)).toEqual(["Anthropic · Opus 5.5 · High", "Speed 176"]);
    expect(meta[2]).toMatch(/14/);
    expect(html).not.toMatch(/tools/);
  });

  it("plain agents alone get no section header; next to a taskforce they are headed Agents", () => {
    const alone = render([agent({ id: "st_a" })]);
    expect(alone).not.toContain("<h3");
    const mixed = render([
      agent({ id: "st_a" }),
      agent({ id: "call_team", kind: "workflow", workflowName: "auth-refactor", label: "auth-refactor" }),
      agent({ id: "st_owner", kind: "workflow_agent", parentAgentId: "call_team", role: "owner" }),
    ]);
    expect(mixed.match(/<h3\b/g)).toHaveLength(2);
  });

  it("a taskforce card counts its members, shows board progress and prefixes the member role", () => {
    const html = render([
      agent({
        id: "call_team",
        kind: "workflow",
        workflowName: "auth-refactor",
        label: "auth-refactor",
        board: {
          tasks: [
            { id: "1", subject: "Refresh path", description: "Rewrite refresh.", descriptionTruncated: false,
              status: "completed", owner: "owner", blockedBy: [], updatedAt: AT },
            { id: "2", subject: "Verify refresh", description: "", descriptionTruncated: false,
              status: "in_progress", owner: "verifier", blockedBy: ["1"], updatedAt: AT },
          ],
        },
      }),
      agent({ id: "st_owner", kind: "workflow_agent", parentAgentId: "call_team", role: "owner", status: "completed" }),
      agent({ id: "st_verifier", kind: "workflow_agent", parentAgentId: "call_team", role: "verifier" }),
    ]);
    expect(html).toContain("auth-refactor");
    expect(textOf(html)).toMatch(/1 .* · 1 /);
    expect(html).toContain("1/2");
    expect(textOf(html)).toContain("Anthropic · Opus 5.5 · High");
    // Each part is its own text for the Korean interface; the model is a name and stays as written.
    expect(html).toContain('<span translate="no">Anthropic · Opus 5.5 · High</span>');
    expect(agentMetaParts(agent({ id: "st_owner", kind: "workflow_agent", parentAgentId: "call_team", role: "owner" }))[0]).toBeTruthy();
    expect(agentMetaParts(agent({ id: "st_verifier", kind: "workflow_agent", parentAgentId: "call_team", role: "verifier" }))[0]).not.toBe(
      agentMetaParts(agent({ id: "st_owner", kind: "workflow_agent", parentAgentId: "call_team", role: "owner" }))[0],
    );
  });

  it("a resting team member reads Waiting for instructions with what it last said, and the members come before the board", () => {
    const html = render([
      agent({
        id: "call_team",
        kind: "workflow",
        workflowName: "scheduled-tasks",
        label: "scheduled-tasks",
        board: {
          tasks: [
            { id: "1", subject: "Scheduler core", description: "Owner: backend. intent_ref {sha256:f993}",
              descriptionTruncated: false, status: "claimed", owner: "backend", blockedBy: [], updatedAt: AT },
            { id: "3", subject: "Independent verdict", description: "", descriptionTruncated: false,
              status: "pending", owner: null, blockedBy: ["1"], updatedAt: AT },
          ],
        },
      }),
      agent({ id: "st_backend", kind: "workflow_agent", parentAgentId: "call_team", role: "owner" }),
      agent({ id: "st_gui", kind: "workflow_agent", parentAgentId: "call_team", role: "owner", status: "idle",
        memberName: "gui", progress: "Waiting on the build." }),
    ]);
    expect(html).toMatch(/>gui<\/span><span[^>]*>Isolated T3 sandbox/);
    expect(textOf(html)).toContain("1 working · 1 waiting");
    expect(textOf(html)).toContain("Waiting for instructions · Waiting on the build.");
    expect(html.indexOf("Waiting on the build.")).toBeLessThan(html.indexOf(">Board<"));
    // The brief is the lead's instruction to the agent: folded until asked for.
    expect(html).not.toContain("intent_ref");
  });

  it("a board row names its state at a glance", () => {
    const task = (status: "pending" | "claimed" | "in_progress" | "completed", owner: string | null) => ({
      id: "2", subject: "s", description: "", descriptionTruncated: false, status, owner, blockedBy: ["1"], updatedAt: AT,
    });
    const inProgress = boardTaskStateLabel(task("in_progress", "gui"), []);
    const completed = boardTaskStateLabel(task("completed", "lead"), []);
    const blocked = boardTaskStateLabel(task("pending", null), ["1", "4"]);
    const open = boardTaskStateLabel(task("pending", null), []);
    expect(inProgress).toContain("· gui");
    expect(completed).toContain("· Lead");
    expect(blocked).toContain("#1, #4");
    expect(new Set([inProgress.split(" · ")[0], completed.split(" · ")[0], blocked, open]).size).toBe(4);
  });

  it("a row takes the status board's liveness: working however long it is silent, lost when its process is gone", () => {
    const start = Date.parse(AT);
    const node = (overrides: Partial<BoardNode>): BoardNode => ({
      id: "st_a", sessionId: null, task: null, model: null, effort: null, status: "running", lifecycle: "live",
      turnOpen: true, pendingTool: null, lastActivityAt: start, startedAt: start, endedAt: null, narration: null,
      steps: [], toolCalls: null, messages: null, parentSessionId: null, ...overrides,
    });
    expect(rowLiveness(undefined, start)).toBeNull();
    expect(rowLiveness(node({}), start + 12_000)).toEqual({ liveness: "working", ago: "12s ago" });
    expect(rowLiveness(node({}), start + 30 * 60_000)).toEqual({ liveness: "working", ago: "30m ago" });
    expect(rowLiveness(node({ lifecycle: "lost" }), start + 1_000)?.liveness).toBe("lost");
    expect(rowLiveness(node({ turnOpen: false }), start + 15 * 60_000)?.liveness).toBe("resting");
  });

  it("working agents stay open on top; finished and idle ones fold below, newest first", () => {
    const agents = [
      agent({ id: "st_old", status: "completed", completedAt: "2026-09-27T03:05:00.000Z" }),
      agent({ id: "st_live" }),
      agent({ id: "st_idle", status: "idle", updatedAt: "2026-09-27T03:20:00.000Z" }),
      agent({ id: "st_new", status: "failed", completedAt: "2026-09-27T03:10:00.000Z" }),
    ];
    const { live, finished } = splitAgentsByActivity(agents);
    expect(live.map((item) => item.id)).toEqual(["st_live"]);
    expect(finished.map((item) => item.id)).toEqual(["st_idle", "st_new", "st_old"]);
    const html = render(agents);
    expect(html).toContain("data-rubato-grouped-card");
    expect(textOf(html)).toContain("1 idle · 1 done · 1 failed");
    expect(html).toContain("Now writing the script and helpers.");
    expect(html.match(/aria-expanded="false"[^>]*>[^]*?Finished/)).not.toBeNull();
    // Folded: only the live row is rendered, and a row opens its conversation.
    expect(html.match(/open conversation/g)?.length).toBe(1);
  });

  it("every row leads with its model's logo and the state on its corner", () => {
    const html = render([
      agent({ id: "st_c" }),
      agent({ id: "st_g", model: "agy/gemini-4-neon", status: "completed" }),
      agent({ id: "st_x", model: "acme/unknown-model" }),
    ]);
    expect(html.match(/data-rubato-model-mark="logo"/g)?.length).toBe(1);
    expect(html).toContain('data-rubato-model-mark="generic"');
    expect(html).toContain("d97757");
    expect(html).not.toContain("font-mono");
  });

  it("a running taskforce is its own card; an ended one folds under Ended taskforces", () => {
    const html = render([
      agent({ id: "team_live", kind: "workflow", workflowName: "live-team", label: "live-team" }),
      agent({ id: "st_l", kind: "workflow_agent", parentAgentId: "team_live", role: "owner", memberName: "builder" }),
      agent({ id: "team_done", kind: "workflow", workflowName: "done-team", label: "done-team", status: "completed" }),
      agent({ id: "st_d", kind: "workflow_agent", parentAgentId: "team_done", role: "owner", status: "completed", memberName: "closer" }),
    ]);
    expect(html).toContain('aria-expanded="false"');
    expect(html.indexOf("live-team")).toBeLessThan(html.indexOf('aria-expanded="false"'));
    expect(html).toContain(">builder<");
    // Folded: the ended team's members are not drawn until it is opened.
    expect(html).not.toContain(">closer<");
  });

  it("a team member's roster key never stands in for its task", () => {
    const html = render([
      agent({ id: "team_1", kind: "workflow", workflowName: "review", label: "review" }),
      agent({ id: "st_m", kind: "workflow_agent", parentAgentId: "team_1", role: "owner", memberName: "critic",
        label: "team:78081165-441c-4a9e" }),
    ]);
    expect(html).toContain(">critic<");
    expect(textOf(html)).not.toContain("team:78081165");
  });

  it("a resumed idle agent moves back to In progress", () => {
    const resumed = splitAgentsByActivity([agent({ id: "st_idle", status: "running" })]);
    expect(resumed.live.map((item) => item.id)).toEqual(["st_idle"]);
    expect(resumed.finished).toEqual([]);
  });

  it("a row opens its agent wherever it sits: plain, a taskforce, or one of its members", () => {
    const team = agent({ id: "team_1", kind: "workflow", workflowName: "review" });
    const member = agent({ id: "st_m", kind: "workflow_agent", parentAgentId: "team_1", memberName: "critic" });
    const model = deriveAgentPanelModel({ agents: [agent({ id: "st_a" }), team, member] });
    expect(findPanelAgent(model, "st_a")).toMatchObject({ agent: { id: "st_a" }, inTeam: false });
    expect(findPanelAgent(model, "team_1")).toMatchObject({ agent: { id: "team_1" }, inTeam: false });
    expect(findPanelAgent(model, "st_m")).toMatchObject({ agent: { id: "st_m" }, inTeam: true });
    expect(findPanelAgent(model, "st_gone")).toBeNull();
  });
});
