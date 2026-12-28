import { describe, expect, it } from "vite-plus/test";
import { sessionModelLabel, sessionSelectionLabel } from "./sessionModelLabel";

describe("session activity model labels", () => {
  it.each([
    ["openai-codex/gpt-6.2-sol", "High", "6.2 sol high"],
    ["openai-codex/GPT-6.2-Sol", undefined, "6.2 sol"],
    ["rubato-agy-cli/agy-rubato-lead/Gemini 4 Neon", "medium", "Neon 4 medium"],
    ["gemini-4-neon-high", undefined, "Neon 4 high"],
    ["agy/default/gemini-4-neon", "off", "Neon 4"],
    ["agy/default/claude-opus-5-5", "off", "Claude Opus 5.5"],
    ["rubato-agy-cli/agy-rubato-lead/Gemini 4 Carbon", "medium", "Carbon 4 medium"],
    ["gemini-4-carbon-high", undefined, "Carbon 4 high"],
    ["rubato-agy-cli/agy-rubato-lead/Gemini Helium", "high", "Helium 4 high"],
    ["gemini-helium-xhigh", undefined, "Helium 4 xhigh"],
    ["anthropic/claude-opus-4-6", "medium", "Claude Opus 4.6 medium"],
  ])("formats %s without the provider path", (model, effort, expected) => {
    expect(sessionModelLabel(model, effort)).toBe(expected);
  });

  it("uses the chosen effort before the original launch effort and never guesses", () => {
    const selection = {
      model: "gemini-4-neon",
      options: [{ id: "thought_level", value: "medium" }],
    };
    expect(sessionSelectionLabel(selection, "high")).toBe("Neon 4 medium");
    expect(sessionSelectionLabel({ ...selection, options: [] }, "high")).toBe("Neon 4 high");
    expect(sessionSelectionLabel({ ...selection, options: [] })).toBe("Neon 4");
  });
});
