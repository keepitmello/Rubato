import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { ClaudeAI, OpenAI } from "../Icons";
import { GeminiIcon } from "../GeminiIcon";
import { DeepSeekIcon } from "../DeepSeekIcon";
import { threadModelIcon } from "./rubatoThreadModelIcon";

const rubato = ProviderDriverKind.make("rubato-pi");
const antigravity = ProviderDriverKind.make("antigravity");

describe("threadModelIcon", () => {
  it("gives a Rubato thread the icon of its model's company", () => {
    expect(threadModelIcon(rubato, "anthropic/claude-opus-5-5")).toBe(ClaudeAI);
    expect(threadModelIcon(rubato, "openai-codex/gpt-5.5")).toBe(OpenAI);
    expect(threadModelIcon(rubato, "google-vertex/gemini-3-pro")).toBe(GeminiIcon);
    expect(threadModelIcon(rubato, "opengateway/deepseek/deepseek-v4.1-flash-eco")).toBe(DeepSeekIcon);
  });

  it("gives an Antigravity thread the icon of its selected model instead of the harness logo", () => {
    expect(threadModelIcon(antigravity, "gemini-4-neon")).toBe(GeminiIcon);
    expect(threadModelIcon(antigravity, "claude-sonnet-4-6")).toBe(ClaudeAI);
    expect(threadModelIcon(antigravity, "gpt-oss-120b")).toBe(OpenAI);
  });

  it("returns null for an unknown model so the card keeps the instance icon", () => {
    expect(threadModelIcon(rubato, "mystery/model-1")).toBeNull();
    expect(threadModelIcon(rubato, "bare-slug")).toBeNull();
    expect(threadModelIcon(antigravity, "antigravity-default")).toBeNull();
  });

  it("returns null while the thread's provider is not loaded yet", () => {
    expect(threadModelIcon(null, "anthropic/claude-opus-5-5")).toBeNull();
  });
});
