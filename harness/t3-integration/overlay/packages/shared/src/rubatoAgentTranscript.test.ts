import { describe, expect, it } from "vite-plus/test";

import {
  AGY_CHILD_MODEL_SLUGS,
  agentModelRunner,
  agentTurnItems,
  agentTurnOpen,
  agyChildEffortLevels,
  agyChildModelLabel,
  clampAgentEffortForModel,
  flattenAgentHierarchy,
  hierarchyAncestors,
  hierarchyChildren,
  hierarchySiblings,
  isAgentControlWorking,
  isAgyAgentModelSlug,
  normalizeAgentModelForRunner,
  type AgentHierarchy,
  type AgentTranscriptItem,
} from "./rubatoAgentTranscript.ts";
import { workingAgentsBySession, workingMember } from "./rubatoWorkingAgents.ts";

describe("conversation hierarchy", () => {
  const flow: AgentHierarchy = {
    currentId: "agent:a",
    nodes: [
      { id: "companion:c", parentId: null, kind: "companion", label: "C" },
      { id: "lead:l", parentId: "companion:c", kind: "lead", label: "L" },
      { id: "agent:a", parentId: "lead:l", kind: "agent", label: "A" },
      { id: "agent:b", parentId: "lead:l", kind: "agent", label: "B" },
      { id: "agent:d", parentId: "agent:a", kind: "agent", label: "D" },
    ],
  };
  it("includes the target and preserves sibling order while traversing depth first", () => {
    const [c, l, a, b, d] = flow.nodes;
    expect(hierarchyAncestors(flow)).toEqual([c, l, a]);
    expect(hierarchyAncestors(flow, "agent:d")).toEqual([c, l, a, d]);
    expect(hierarchyChildren(flow, "lead:l")).toEqual([a, b]);
    expect(hierarchySiblings(flow)).toEqual([a, b]);
    expect(hierarchySiblings(flow, "companion:c")).toEqual([c]);
    expect(flattenAgentHierarchy(flow).map(({ node, depth, isCurrent }) => [node.label, depth, isCurrent])).toEqual([
      ["C", 0, false], ["L", 1, false], ["A", 2, true], ["D", 3, false], ["B", 2, false],
    ]);
  });
  it("stops on missing links and cycles", () => {
    const cycle: AgentHierarchy = {
      ...flow,
      nodes: [...flow.nodes, { id: "agent:a", parentId: "agent:d", kind: "agent", label: "A" }],
    };
    expect(hierarchyAncestors(cycle).map((node) => node.label)).toEqual(["D", "A"]);
    expect(flattenAgentHierarchy(cycle)).toEqual(flattenAgentHierarchy(flow));
    expect(hierarchyAncestors(flow, "missing")).toEqual([]);
    expect(hierarchyChildren(null, "missing")).toEqual([]);
    expect(hierarchySiblings(flow, "missing")).toEqual([]);
    expect(flattenAgentHierarchy(undefined)).toEqual([]);
  });
});

describe("agent controls", () => {
  it("normalizes only supported models within the running family", () => {
    expect(agentModelRunner(null)).toBeNull();
    expect(agentModelRunner(" ")).toBeNull();
    expect(agentModelRunner("provider/model")).toBe("pi");
    expect(isAgyAgentModelSlug(" agy ")).toBe(true);
    expect(isAgyAgentModelSlug("agy-other/model")).toBe(false);
    for (const model of AGY_CHILD_MODEL_SLUGS) {
      const scoped = model.replace("agy/", "agy/account/");
      expect(agentModelRunner(scoped)).toBe("agy");
      expect(normalizeAgentModelForRunner(` ${scoped} `, "agy")).toBe(model);
      expect(normalizeAgentModelForRunner(model, "agy")).toBe(model);
      expect(normalizeAgentModelForRunner(scoped, "pi")).toBeNull();
    }
    for (const value of ["agy", "agy/unknown", "agy/a/b/gemini-4-neon", "agy//gemini-4-neon", "provider/model"]) {
      expect(normalizeAgentModelForRunner(value, "agy")).toBeNull();
    }
    expect(normalizeAgentModelForRunner(" provider/org/model ", "pi")).toBe("provider/org/model");
    expect(normalizeAgentModelForRunner("model", "pi")).toBeNull();
  });

  it("offers xhigh only on neon, helium, and hydrogen, including account-qualified ids", () => {
    for (const model of ["agy/gemini-4-neon", "agy/account/gemini-helium", "agy/account/gemini-4-hydrogen"]) {
      expect(agyChildEffortLevels(model)).toEqual(["low", "medium", "high", "xhigh"]);
    }
    for (const model of ["gemini-4-carbon", "agy/gemini-4-argon", "agy/claude-opus-5-5", "agy/claude-sonnet-5-5", "unknown"]) {
      expect(agyChildEffortLevels(model)).toEqual(["low", "medium", "high"]);
    }
    expect(agyChildModelLabel("agy/claude-opus-5-5")).toBe("Opus 5.5 (Antigravity)");
    expect(agyChildModelLabel("agy/claude-sonnet-5-5")).toBe("Sonnet 5.5 (Antigravity)");
    expect(agyChildModelLabel("agy/gemini-4-neon")).toBe("Neon 4");
    expect(agyChildModelLabel("agy/gemini-helium")).toBe("Helium 4");
  });

  it("carries Neon xhigh to Helium and Hydrogen but steps down to high for Carbon and Argon", () => {
    const [neon, carbon, helium, hydrogen, argon, opus, sonnet] = AGY_CHILD_MODEL_SLUGS;
    const effort = clampAgentEffortForModel(neon, "xhigh");
    expect(effort).toBe("xhigh");
    expect(clampAgentEffortForModel(helium, effort)).toBe("xhigh");
    expect(clampAgentEffortForModel(hydrogen, effort)).toBe("xhigh");
    expect(clampAgentEffortForModel(carbon, effort, [])).toBe("high");
    expect(clampAgentEffortForModel(argon, effort)).toBe("high");
    expect(clampAgentEffortForModel(opus, effort)).toBe("high");
    expect(clampAgentEffortForModel(sonnet, effort)).toBe("high");
    expect(clampAgentEffortForModel(neon, effort, ["low", "medium"])).toBe("medium");
  });

  it("prefers a lower available level without inventing a missing effort or Pi catalog", () => {
    expect(clampAgentEffortForModel("provider/model", "medium", ["low", "high"])).toBe("low");
    expect(clampAgentEffortForModel("provider/model", "off", ["low", "high"])).toBe("low");
    expect(clampAgentEffortForModel("provider/model", "custom", [])).toBe("custom");
    expect(clampAgentEffortForModel("provider/model", undefined, ["high"])).toBeUndefined();
  });

  it("distinguishes an active, resting or finished child from a missing state", () => {
    const state = { model: "provider/model", runner: "pi", controllable: true, canSetModel: true } as const;
    for (const status of ["running", "pending"]) expect(isAgentControlWorking({ ...state, status })).toBe(true);
    for (const status of ["idle", "completed", "error", "cancelled", "lost", "stopped"]) {
      expect(isAgentControlWorking({ ...state, status })).toBe(false);
    }
    expect(isAgentControlWorking(null)).toBeNull();
    expect(isAgentControlWorking(undefined)).toBeNull();
  });
});

it("links deeper session and explicit task parents out of order, without duplicate or cyclic descendants", () => {
  const agent = (agentId: string, hostSessionId: string | null) => ({
    lifecycle: "live", turnOpen: true, model: null, task: agentId, narration: null, pendingTool: null,
    open: { agentId, hostSessionId }, sessionId: `session:${agentId}`,
  });
  const owner = agent("st_owner", "lead");
  const child = agent("st_child", null);
  const grandchild = agent("st_grandchild", "session:st_child");
  const leaf = agent("st_leaf", null);
  const tree = workingAgentsBySession({ groups: [
    { kind: "agents", lead: { open: leaf.open }, members: [child] },
    { kind: "agents", lead: { open: grandchild.open }, members: [leaf, leaf] },
    { kind: "agents", members: [grandchild] },
    { kind: "agents", lead: { role: "member", open: owner.open }, members: [child] },
    { kind: "team", members: [owner, owner] },
    { kind: "agents", members: [agent("st_direct", "lead")] },
  ] });
  expect([...tree.keys()]).toEqual(["lead"]);
  const roots = tree.get("lead")!;
  expect(roots.map((row) => row.id)).toEqual(["st_owner", "st_direct"]);
  expect(roots[0]?.children?.[0]?.children?.[0]?.id).toBe("st_grandchild");
  const children = workingMember(roots, "st_grandchild")?.children;
  expect(children).toHaveLength(1);
  expect(children?.[0]).toMatchObject({ id: "st_leaf", hostSessionId: "lead" });
  expect(children?.[0]?.children).toBeUndefined();
});

const brief: AgentTranscriptItem = { kind: "user", text: "Build the installer", at: 1 };
const call = (output?: string): AgentTranscriptItem => ({
  kind: "tool", id: "c1", name: "bash", itemType: "command_execution", title: "bash",
  input: JSON.stringify({ command: "make" }), ...(output === undefined ? {} : { output }), message: 0, at: 2,
});
const answer: AgentTranscriptItem = { kind: "assistant", text: "Done.", message: 1, at: 3 };

describe("agentTurnOpen", () => {
  it("is open from the brief until the agent answers", () => {
    expect(agentTurnOpen([])).toBe(true);
    expect(agentTurnOpen([brief])).toBe(true);
    expect(agentTurnOpen([brief, call()])).toBe(true);
    expect(agentTurnOpen([brief, call("ok")])).toBe(true);
    expect(agentTurnOpen([brief, call("ok"), answer])).toBe(false);
    expect(agentTurnOpen([brief, call("ok"), { ...answer, writing: true }])).toBe(true);
    expect(agentTurnOpen([brief, { kind: "error", text: "quota", message: 1 }])).toBe(false);
  });
});

describe("agentTurnItems", () => {
  it("draws one run per brief, a command for bash, and names the thread it is given", () => {
    const { visibleTurnItems, runs } = agentTurnItems([brief, call("ok"), answer], { taskId: "st_1", threadId: "lead-1" });
    expect(runs).toHaveLength(1);
    expect(visibleTurnItems.map((row) => row.item.type)).toEqual(["user_message", "command_execution", "assistant_message"]);
    expect(visibleTurnItems.every((row) => row.sourceThreadId === "lead-1" && row.item.runId === runs[0]!.id)).toBe(true);
    expect(agentTurnItems([brief], { taskId: "st_1" }).threadId).toBe("agent:st_1");
  });
});

it('keeps a member launch between its messages as an addressable resource, not a finished tool', () => {
  const child = { id: 'st_b', model: 'provider/model', task: 'Reproduce on Android', status: 'running', startedAt: 3 } as const;
  const launch = { ...call('started'), name: 'Agent', child } as AgentTranscriptItem;
  const feed = agentTurnItems([brief, launch, answer], { taskId: 'st_a', threadId: 'lead' });
  expect(feed.visibleTurnItems.map(({item}) => item.type)).toEqual(['user_message','subagent','assistant_message']);
  expect(feed.visibleTurnItems[1]?.item).toMatchObject({ subagentId: child.id, title: child.task, status: 'running', completedAt: null, childThreadId: null });
  expect(feed.launches.get(child.id)).toEqual(child);
});
