import { describe, expect, it } from "vite-plus/test";

import { resolveRubatoGlyph } from "./rubatoModelGlyph";

describe("resolveRubatoGlyph", () => {
  it("returns null when no driver is present or when a non-Rubato model is unknown", () => {
    expect(resolveRubatoGlyph(undefined, "xai/grok-4.7")).toBeNull();
    expect(resolveRubatoGlyph("antigravity", "antigravity-default")).toBeNull();
    expect(resolveRubatoGlyph("antigravity", null)).toBeNull();
  });

  it("draws a vendor T3 knows with that vendor's driver glyph", () => {
    expect(resolveRubatoGlyph("rubato-pi", "openai-codex/gpt-6.1-sol")).toEqual({
      kind: "driver",
      driver: "codex",
    });
    expect(resolveRubatoGlyph("rubato-pi", "anthropic/claude-opus-5-5-sub")).toEqual({
      kind: "driver",
      driver: "claudeAgent",
    });
    expect(resolveRubatoGlyph("rubato-pi", "xai/grok-4.7")).toEqual({
      kind: "driver",
      driver: "grok",
    });
    expect(resolveRubatoGlyph("rubato-pi", "cursor/claude-opus-5")).toEqual({
      kind: "driver",
      driver: "claudeAgent",
    });
    expect(resolveRubatoGlyph("rubato-pi", "cursor/composer-1")).toEqual({
      kind: "driver",
      driver: "cursor",
    });
  });

  it("uses the selected model's maker on Antigravity instead of the harness logo", () => {
    expect(resolveRubatoGlyph("antigravity", "gemini-4-neon")).toEqual({
      kind: "mark",
      mark: "gemini",
    });
    expect(resolveRubatoGlyph("antigravity", "claude-sonnet-4-6")).toEqual({
      kind: "driver",
      driver: "claudeAgent",
    });
    expect(resolveRubatoGlyph("antigravity", "gpt-oss-120b")).toEqual({
      kind: "driver",
      driver: "codex",
    });
  });

  it("keeps the model maker's mark through a gateway", () => {
    expect(resolveRubatoGlyph("rubato-pi", "opengateway/deepseek/deepseek-v4.1-flash-eco")).toEqual(
      { kind: "mark", mark: "deepseek" },
    );
    expect(resolveRubatoGlyph("rubato-pi", "cursor/gemini-3.8-flash")).toEqual({
      kind: "mark",
      mark: "gemini",
    });
    expect(resolveRubatoGlyph("rubato-pi", "google-vertex/gemini-4-argon")).toEqual({
      kind: "mark",
      mark: "gemini",
    });
    expect(resolveRubatoGlyph("rubato-pi", "nanogpt/z-ai/glm-5.3-uncensored")).toEqual({
      kind: "mark",
      mark: "zhipu",
    });
  });

  it("falls back to the Rubato mark, never to OpenAI", () => {
    expect(resolveRubatoGlyph("rubato-pi", "mystery/model-1")).toEqual({
      kind: "mark",
      mark: "rubato",
    });
    expect(resolveRubatoGlyph("rubato-pi", null)).toEqual({ kind: "mark", mark: "rubato" });
  });
});
