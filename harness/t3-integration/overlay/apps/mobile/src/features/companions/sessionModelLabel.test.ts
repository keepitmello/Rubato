import { describe, expect, it } from "vite-plus/test";
import { sessionModelLabel, sessionSelectionLabel } from "./sessionModelLabel";

describe("session activity model labels", () => {
  it.each([
    ["openai-codex/gpt-6.2-sol", "High", "6.2 sol high"],
    ["openai-codex/GPT-6.2-Sol", undefined, "6.2 sol"],
    ["rubato-agy-cli/agy-rubato-lead/Gemini 4 Neon", "medium", "4 neon medium"],
    ["gemini-4-neon-high", undefined, "4 neon high"],
    ["rubato-agy-cli/agy-rubato-lead/Gemini 4 Carbon", "medium", "4 carbon medium"],
    ["gemini-4-carbon-high", undefined, "4 carbon high"],
    ["rubato-agy-cli/agy-rubato-lead/Gemini Helium", "high", "helium high"],
    ["gemini-helium-xhigh", undefined, "helium xhigh"],
    ["anthropic/claude-opus-4-6", "medium", "Claude Opus 4.6 medium"],
  ])("formats %s without the provider path", (model, effort, expected) => {
    expect(sessionModelLabel(model, effort)).toBe(expected);
  });

  it("uses the chosen effort before the original launch effort and never guesses", () => {
    const selection = {
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "medium" }],
    };
    expect(sessionSelectionLabel(selection, "high")).toBe("4 neon medium");
    expect(sessionSelectionLabel({ ...selection, options: [] }, "high")).toBe("4 neon high");
    expect(sessionSelectionLabel({ ...selection, options: [] })).toBe("4 neon");
  });
});
