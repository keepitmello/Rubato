import { describe, expect, it } from "vitest";

import { findAllocationModel, resolveAllocationModelName } from "./RubatoAgentAllocation.logic";

describe("resolveAllocationModelName", () => {
  const catalogue = [
    { slug: "agy/agy-rubato-lead-main/gemini-4-neon", name: "Gemini 4 Neon" },
    { slug: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5" },
  ];

  it("matches exact catalogue slugs", () => {
    expect(resolveAllocationModelName("anthropic/claude-opus-5-5", catalogue)).toBe("Claude Opus 5.5");
  });

  it("matches canonical AGY /main/ and -sub slugs against the catalogue", () => {
    expect(resolveAllocationModelName("agy/main/gemini-4-neon", catalogue)).toBe("Gemini 4 Neon");
    expect(resolveAllocationModelName("anthropic/claude-opus-5-5-sub", catalogue)).toBe("Claude Opus 5.5");
    expect(findAllocationModel("agy/main/gemini-4-neon", catalogue)?.slug).toBe(
      "agy/agy-rubato-lead-main/gemini-4-neon",
    );
  });

  it("humanizes unknown slugs instead of leaking raw provider paths", () => {
    expect(resolveAllocationModelName("openai-codex/gpt-6-3-astra", [])).toBe("GPT 6.3 Astra");
    expect(resolveAllocationModelName("anthropic/claude-fable-5-2", [])).toBe("Claude Fable 5.2");
  });
});
