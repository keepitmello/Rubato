import { describe, expect, it } from "vite-plus/test";

import { rubatoSubagentVendor } from "./rubatoSubagentVendor";

describe("rubatoSubagentVendor", () => {
  it("names the company a Rubato subagent's model runs through", () => {
    expect(rubatoSubagentVendor("rubato-pi", [], "anthropic/claude-opus-5-5-sub")).toBe("Anthropic");
    expect(rubatoSubagentVendor("rubato-pi", undefined, "openai-codex/gpt-6-astra")).toBe("OpenAI");
    expect(rubatoSubagentVendor("rubato-pi", null, "agy/gemini-4-argon")).toBe("Antigravity");
  });

  it("reads the catalog's route when the slug carries none", () => {
    expect(
      rubatoSubagentVendor("rubato-pi", [{ slug: "claude-opus-5-5", subProvider: "anthropic" }], "claude-opus-5-5"),
    ).toBe("Anthropic");
  });

  it("keeps the provider's name for other drivers and unknown routes", () => {
    expect(rubatoSubagentVendor("codex", [], "openai-codex/gpt-6-astra")).toBeNull();
    expect(rubatoSubagentVendor("rubato-pi", [], "mystery/model-1")).toBeNull();
    expect(rubatoSubagentVendor("rubato-pi", [], "bare-slug")).toBeNull();
    expect(rubatoSubagentVendor("rubato-pi", [], null)).toBeNull();
  });
});
