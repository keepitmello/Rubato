import { describe, expect, it } from "@effect/vitest";

import {
  addedContent,
  applyRecommendedSkillModel,
  chatPrompt,
  filterDefaultLadderToCatalogue,
  projectForStore,
  recommendedSkillModels,
  resolveDreamCatalogueSlug,
} from "./RubatoMemorySettings.logic";

describe("addedContent", () => {
  it("reads a new file out of its diff without the front matter", () => {
    const diff = [
      "diff --git a/decisions/a.md b/decisions/a.md",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/decisions/a.md",
      "@@ -0,0 +1,5 @@",
      "+---",
      "+description: why a",
      "+---",
      "+",
      "+## 결론",
    ].join("\n");
    expect(addedContent(diff)).toBe("## 결론");
  });
});

describe("projectForStore", () => {
  const projects = [
    { title: "deep", workspaceRoot: "/code/lab/rubato/packages" },
    { title: "inner", workspaceRoot: "/code/lab/rubato" },
    { title: "other", workspaceRoot: "/code/other" },
  ];

  it("takes the project opened at one of the store's folders", () => {
    expect(projectForStore(projects, ["/code/lab", "/code/lab/rubato"])?.title).toBe("inner");
  });

  it("falls back to the shallowest project inside a store folder", () => {
    expect(projectForStore(projects, ["/code/lab"])?.title).toBe("inner");
  });

  it("does not take a folder that only shares a name prefix", () => {
    expect(projectForStore(projects, ["/code/oth"])).toBeNull();
  });

  it("has no project for a store whose folders are unknown", () => {
    expect(projectForStore(projects, null)).toBeNull();
    expect(projectForStore(projects, [])).toBeNull();
  });
});

describe("chatPrompt", () => {
  const store = { store: "rubato", repo: "/m/agents/rubato/repo" };

  it("names the memory and how to change it, and leaves the question to the user", () => {
    const prompt = chatPrompt(store);
    expect(prompt).toContain("`/m/agents/rubato/repo`");
    expect(prompt).toContain("memory tools");
    expect(prompt.endsWith("\n\n")).toBe(true);
  });

  it("names the file or the dream run asked about", () => {
    expect(chatPrompt(store, { file: "decisions/a.md" })).toContain("`decisions/a.md`");
    const run = { runId: "dream-1", sources: { report: "/m/runs/dream-1/out/report.md", range: { base: "abc123", head: "def456" } } };
    const prompt = chatPrompt(store, { run });
    expect(prompt).toContain("/m/runs/dream-1/out/report.md");
    expect(prompt).toContain("git -C /m/agents/rubato/repo diff abc123 def456");
    expect(chatPrompt({ store: "shared.rubato", repo: "" }, { run })).not.toContain("git -C");
  });
});

describe("recommendedSkillModels", () => {
  const catalogue = [
    { slug: "agy/sub/gemini-4-hydrogen", name: "Hydrogen 4 [sub]" },
    { slug: "agy/main/gemini-4-hydrogen", name: "Hydrogen 4" },
    { slug: "agy/sub/gemini-helium", name: "Helium [sub]" },
    { slug: "agy/main/gemini-helium", name: "Helium" },
    { slug: "agy/main/gemini-4-neon", name: "Neon 4" },
    { slug: "openai-codex/gpt-6-luna", name: "GPT-6 Luna" },
    { slug: "openai-codex/gpt-6.2-sol", name: "GPT-6.2 Sol" },
    { slug: "anthropic/claude-haiku-5-5", name: "Claude Haiku 5.5" },
    { slug: "anthropic/claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
    { slug: "anthropic/claude-opus-5-6", name: "Claude Opus 5.6" },
  ];

  it("picks Helium/Luna/Haiku for finding and Neon/Sol/Opus for drafting per connected provider", () => {
    expect(recommendedSkillModels(catalogue, "find")).toEqual([
      { providerLabel: "Gemini", model: "agy/main/gemini-helium", name: "Helium", reasoning: "low" },
      { providerLabel: "GPT", model: "openai-codex/gpt-6-luna", name: "GPT-6 Luna", reasoning: "low" },
      { providerLabel: "Claude", model: "anthropic/claude-haiku-5-5", name: "Claude Haiku 5.5", reasoning: "low" },
    ]);
    expect(recommendedSkillModels(catalogue, "draft")).toEqual([
      { providerLabel: "Gemini", model: "agy/main/gemini-4-neon", name: "Neon 4", reasoning: "medium" },
      { providerLabel: "GPT", model: "openai-codex/gpt-6.2-sol", name: "GPT-6.2 Sol", reasoning: "medium" },
      { providerLabel: "Claude", model: "anthropic/claude-opus-5-6", name: "Claude Opus 5.6", reasoning: "high" },
    ]);
  });

  it("only returns providers present in the catalogue and puts picked model first without duplicates", () => {
    const onlyGpt = [{ slug: "openai-codex/gpt-6.1-sol", name: "GPT-6.1 Sol" }];
    const recs = recommendedSkillModels(onlyGpt, "draft");
    expect(recs).toEqual([
      { providerLabel: "GPT", model: "openai-codex/gpt-6.1-sol", name: "GPT-6.1 Sol", reasoning: "medium" },
    ]);
    expect(
      applyRecommendedSkillModel(
        [
          { model: "anthropic/claude-sonnet-5-5", reasoning: "high" },
          { model: "openai-codex/gpt-6.1-sol", reasoning: "low" },
        ],
        recs[0]!,
      ),
    ).toEqual([
      { model: "openai-codex/gpt-6.1-sol", reasoning: "medium" },
      { model: "anthropic/claude-sonnet-5-5", reasoning: "high" },
    ]);
  });
});

describe("filterDefaultLadderToCatalogue", () => {
  const catalogue = [
    { slug: "agy/gemini-4-neon" },
    { slug: "xai/grok-4.7" },
    { slug: "openai-codex/gpt-6.2-sol" },
  ];

  it("keeps the current Dream fallback rather than the retired Sonnet in the default ladder", () => {
    const sonnet = { model: "anthropic/claude-sonnet-5-6", reasoning: "high" as const };
    expect(filterDefaultLadderToCatalogue(
      [{ model: "anthropic/claude-sonnet-5-5", reasoning: "high" }, sonnet],
      [...catalogue, { slug: sonnet.model }],
    )).toEqual([sonnet]);
  });

  it("keeps only models in the live catalogue and maps canonical AGY aliases to the live slug", () => {
    expect(resolveDreamCatalogueSlug("agy/main/gemini-4-neon", catalogue)).toBe("agy/gemini-4-neon");
    expect(resolveDreamCatalogueSlug("anthropic/claude-haiku-5-5", catalogue)).toBeNull();
    expect(
      filterDefaultLadderToCatalogue(
        [
          { model: "b-ai/deepseek-v4.1-flash", reasoning: "medium" },
          { model: "xai/grok-4.7", reasoning: "medium" },
          { model: "agy/main/gemini-4-neon", reasoning: "low" },
          { model: "anthropic/claude-haiku-5-5", reasoning: "off" },
        ],
        catalogue,
      ),
    ).toEqual([
      { model: "xai/grok-4.7", reasoning: "medium" },
      { model: "agy/gemini-4-neon", reasoning: "low" },
    ]);
  });

  it("falls back to the first available catalogue model when no default matches", () => {
    expect(
      filterDefaultLadderToCatalogue(
        [{ model: "anthropic/claude-haiku-5-5", reasoning: "off" }],
        catalogue,
      ),
    ).toEqual([{ model: "agy/gemini-4-neon", reasoning: null }]);
  });
});

