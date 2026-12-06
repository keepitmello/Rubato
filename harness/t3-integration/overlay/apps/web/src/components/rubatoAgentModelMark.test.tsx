import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { AgentModelMark } from "./rubatoAgentModelMark";
import { AGENT_STATE_VISUALS } from "./rubatoAgentStatus";

const render = (model: string | null, state?: Parameters<typeof AgentModelMark>[0]["state"]) =>
  renderToStaticMarkup(<AgentModelMark model={model} state={state} />);

describe("AgentModelMark", () => {
  it("draws the model maker's logo whatever road the model takes", () => {
    expect(render("anthropic/claude-opus-5-5")).toContain("d97757");
    expect(render("agy/gemini-4-neon")).toContain("linearGradient");
    expect(render("openai-codex/gpt-6.2-sol")).toContain('data-rubato-model-mark="logo"');
  });

  it("draws a quiet bot glyph for a model of no known maker or no model", () => {
    expect(render("acme/mystery")).toContain('data-rubato-model-mark="generic"');
    expect(render(null)).toContain('data-rubato-model-mark="generic"');
  });

  it("puts the state on the logo's corner as the lists' own dot", () => {
    expect(render("anthropic/claude-opus-5-5", "working")).toContain(AGENT_STATE_VISUALS.working.dotClass);
    expect(render("anthropic/claude-opus-5-5", "failed")).toContain(AGENT_STATE_VISUALS.failed.dotClass);
    expect(render("anthropic/claude-opus-5-5")).not.toContain("rounded-full");
  });
});
