// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentId, ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import {
  AGY_CHILD_MODEL_SLUGS, agyChildEffortLevels, type AgentHierarchy, type AgentTranscript,
} from "@t3tools/shared/rubatoAgentTranscript";
import { messageAgent, setAgentModel, stopAgent } from "../state/rubatoAgents";
import { postRubato } from "../state/rubatoHttp";
import { agentModelChoices, agentModelSwitch, RubatoAgentSession } from "./RubatoAgentSession";
import { memberLaunchAgent } from "./rubatoAgentPanelModel";

// The thread's timeline pulls in the diff worker, which a node test cannot load. What it
// draws for an agent is rubatoAgentTimeline.test.ts.
vi.mock("./chat/MessagesTimeline", () => ({ MessagesTimeline: () => null }));
vi.mock("../state/rubatoHttp", async (original) => ({
  ...(await original<typeof import("../state/rubatoHttp")>()),
  postRubato: vi.fn(),
}));

const target = { environmentId: "env" as EnvironmentId, threadId: "thread-1", cwd: "/p", taskId: "st_a" };
const agent = memberLaunchAgent({ id: target.taskId, task: "Review Q1-Q5", model: null, status: "running" });

describe("RubatoAgentSession", () => {
  it("jumps to the parent, wraps siblings and checks the current task in the full work flow", async () => {
    const hierarchy: AgentHierarchy = {
      currentId: "a",
      nodes: [
        { id: "home", parentId: null, kind: "companion", label: "Segno", threadId: "home-thread" },
        { id: "lead", parentId: "home", kind: "lead", label: "Lead" },
        { id: "parent", parentId: "lead", kind: "agent", taskId: "st_owner", label: "Mina", role: "owner" },
        { id: "a", parentId: "parent", kind: "agent", taskId: target.taskId, label: "Review", status: "running" },
        { id: "b", parentId: "parent", kind: "agent", taskId: "st_b", label: "Audit" },
        { id: "deep", parentId: "a", kind: "agent", taskId: "st_deep", label: "Check details" },
      ],
    };
    const answer: AgentTranscript = {
      found: true, version: "v1", controllable: false, hierarchy,
      contextUsage: { usedTokens: 7300, contextWindow: 10000, percent: 73 },
    };
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const select = vi.fn();
    const render = async (updatedAt: string, response: AgentTranscript) => {
      vi.mocked(postRubato).mockResolvedValue(response);
      await act(async () => root.render(
        <RubatoAgentSession target={target} agent={{ ...agent, updatedAt }} onBack={vi.fn()} onSelectNode={select} />,
      ));
    };
    const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    try {
      await render("first", answer);
      expect(host.textContent).toContain("MinaReview");
      expect(host.textContent).toContain("1/2");
      expect(host.textContent).not.toMatch(/context usage|73%|7,?300/i);
      act(() => host.querySelector<HTMLButtonElement>('button[title="Mina"]')!.click());
      expect(select).toHaveBeenLastCalledWith(hierarchy.nodes[2]);
      act(() => button("Previous sibling").click());
      act(() => button("Next sibling").click());
      expect(select.mock.calls.slice(1)).toEqual([[hierarchy.nodes[4]], [hierarchy.nodes[4]]]);
      await act(async () => button("Work flow").click());
      const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[title]')];
      expect(rows.map((row) => row.title)).toEqual(["Segno", "Lead", "Mina", "Review", "Check details", "Audit"]);
      expect(rows.filter((row) => row.getAttribute("aria-current") === "true")).toEqual([rows[3]]);
      expect(rows[3]!.querySelector("svg")).not.toBeNull();
      await act(async () => rows[4]!.click());
      expect(select).toHaveBeenLastCalledWith(hierarchy.nodes[5]);
      expect(button("Work flow").getAttribute("aria-expanded")).not.toBe("true");

      // Tree changes are not tied to file changes. Omission preserves it, explicit null clears it.
      const same = { found: true, version: answer.version, controllable: false, unchanged: true };
      await render("second", same);
      expect(host.textContent).toContain("1/2");
      await render("third", { ...same, hierarchy: { ...hierarchy, nodes: hierarchy.nodes.filter((n) => n.id !== "b") } });
      expect(button("Next sibling")).toBeNull();
      expect(button("Work flow")).not.toBeNull();
      await render("fourth", { ...same, hierarchy: null });
      expect(button("Work flow")).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.mocked(postRubato).mockReset();
      vi.unstubAllGlobals();
    }
  });

  it("opens on the header and a way back, and reads before it offers controls", () => {
    const html = renderToStaticMarkup(
      <RubatoAgentSession
        target={target}
        agent={agent}
        onBack={() => undefined}
      />,
    );
    expect(html).toContain("Back to agents");
    expect(html).toContain("Review Q1-Q5");
    expect(html).toContain("Loading the conversation…");
    expect(html).not.toContain("Message to this agent");
    expect(html).not.toContain("read only");
  });

  it("a thread with no folder says why there is nothing to read", () => {
    const html = renderToStaticMarkup(
      <RubatoAgentSession
        target={null}
        agent={agent}
        onBack={() => undefined}
      />,
    );
    expect(html).toContain("This thread has no folder to read the agent from.");
    expect(html).not.toContain("read only");
  });

  it("routes each operation to the same task in the same workspace", async () => {
    const { environmentId, ...address } = target;
    const model = "openai-codex/gpt-6-astra";
    await messageAgent(target, "go");
    await stopAgent(target);
    await setAgentModel(target, model, "high");
    await setAgentModel(target, model);
    expect(vi.mocked(postRubato).mock.calls.map(([env, route, action, body]) => [env, route, action, body]))
      .toEqual([
        [environmentId, "/rubato/agents", "send", { ...address, message: "go" }],
        [environmentId, "/rubato/agents", "stop", address],
        [environmentId, "/rubato/agents", "setModel", { ...address, model, effort: "high" }],
        [environmentId, "/rubato/agents", "setModel", { ...address, model }],
      ]);
  });

  it("keeps Neon xhigh for Helium and Hydrogen and sends high for Carbon and Argon", () => {
    const [neon, carbon, helium, hydrogen, argon, opus, sonnet] = AGY_CHILD_MODEL_SLUGS;
    const models = agentModelChoices("agy", []);
    const pick = (model: string) => agentModelSwitch(models, "agy", neon, model, "xhigh");
    expect(pick(helium)).toEqual({ model: helium, effort: "xhigh" });
    expect(pick(hydrogen)).toEqual({ model: hydrogen, effort: "xhigh" });
    expect(pick(carbon)).toEqual({ model: carbon, effort: "high" });
    expect(pick(argon)).toEqual({ model: argon, effort: "high" });
    expect(pick(opus)).toEqual({ model: opus, effort: "high" });
    expect(pick(sonnet)).toEqual({ model: sonnet, effort: "high" });
    expect(models.find((item) => item.slug === opus)?.name).toBe("Opus 5.5 (Antigravity)");
    expect(models.find((item) => item.slug === sonnet)?.name).toBe("Sonnet 5.5 (Antigravity)");
    expect(pick(neon)).toBeNull();
    expect(pick("provider/model")).toBeNull();
  });

  it("uses the new Pi model's choices rather than rounding up to a higher level", () => {
    const model = "provider/new";
    const capabilities = createModelCapabilities({
      optionDescriptors: [{
        id: "reasoningEffort", type: "select", role: "reasoning", label: "Reasoning",
        options: ["low", "high"].map((id) => ({ id, label: id })),
      }],
    });
    const models = agentModelChoices("pi", [{ slug: model, name: model, isCustom: false, capabilities }]);
    expect(agentModelSwitch(models, "pi", "provider/old", model, "medium"))
      .toEqual({ model, effort: "low" });
  });

  it("separates Pi from AGY account routes and offers only child-supported effort levels", () => {
    const mixed: ServerProviderModel[] = [
      "anthropic/claude-opus-5-5", "agy/main/gemini-4-neon", "agy/sub/gemini-4-neon",
      "agy/sub/unsupported", "openai-codex/gpt-6-astra",
    ].map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null }));
    expect(agentModelChoices("pi", mixed).map(({ slug }) => slug))
      .toEqual(["anthropic/claude-opus-5-5", "openai-codex/gpt-6-astra"]);
    const agy = agentModelChoices("agy", mixed);
    expect(agy.map(({ slug }) => slug)).toEqual(AGY_CHILD_MODEL_SLUGS);
    for (const choice of agy) {
      const levels = choice.capabilities?.optionDescriptors?.[0];
      expect(levels?.type === "select" && levels.options.map(({ id }) => id))
        .toEqual(agyChildEffortLevels(choice.slug));
    }
  });
});
