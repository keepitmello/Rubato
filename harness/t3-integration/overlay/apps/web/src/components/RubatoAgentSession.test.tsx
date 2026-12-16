import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import type { EnvironmentId, ServerProviderModel } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { AGY_CHILD_MODEL_SLUGS, agyChildEffortLevels } from "@t3tools/shared/rubatoAgentTranscript";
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

  it("keeps Neon xhigh for Hydrogen and sends high for Carbon and Argon", () => {
    const [neon, carbon, hydrogen, argon] = AGY_CHILD_MODEL_SLUGS;
    const models = agentModelChoices("agy", []);
    const pick = (model: string) => agentModelSwitch(models, "agy", neon, model, "xhigh");
    expect(pick(hydrogen)).toEqual({ model: hydrogen, effort: "xhigh" });
    expect(pick(carbon)).toEqual({ model: carbon, effort: "high" });
    expect(pick(argon)).toEqual({ model: argon, effort: "high" });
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
