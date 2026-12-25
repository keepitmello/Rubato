import { describe, expect, test } from "bun:test"

import {
  MANUAL_OVERRIDE_EFFORT_SOURCE,
  MODEL_DEFAULT_EFFORT_SOURCE,
  configuredModelEffort,
  resolveModelEffort,
} from "./model-effort-defaults"
import { PRODUCT_MODEL_ORDER } from "./product-model-catalog"

const VERTEX_ARGON = PRODUCT_MODEL_ORDER["google-vertex"][0]

describe("configuredModelEffort", () => {
  test.each([
    ["openai-codex/gpt-5.6-sol", "medium"],
    ["openai-codex/gpt-5.6-sol-fast", "medium"],
    ["kiro/gpt-5.6-sol", "medium"],
    ["anthropic/claude-opus-5", "high"],
    ["anthropic/claude-opus-5-6", "medium"],
    ["anthropic/claude-opus-5-6-sub", "medium"],
    ["anthropic/claude-opus-5-6-sub2", "medium"],
    ["anthropic/claude-sonnet-5-6", "medium"],
    ["anthropic/claude-sonnet-5-6-sub", "medium"],
    ["anthropic/claude-sonnet-5-6-sub2", "medium"],
    ["anthropic/claude-fable-5-1", "high"],
    ["xai/grok-4.7", "high"],
    ["cursor/grok-4.7-high-fast", "high"],
    ["google-antigravity/gemini-3.8-flash", "medium"],
    ["google-antigravity/gemini-4-neon", "high"],
    ["google-antigravity/gemini-4-carbon", "medium"],
    ["google-antigravity/gemini-4-argon", "medium"],
    ["google-antigravity/gemini-helium", "high"],
    ["google-antigravity/gemini-4-hydrogen", "medium"],
    ["agy/gemini-4-neon", "high"],
    ["agy/gemini-4-carbon", "medium"],
    ["agy/gemini-helium", "high"],
    ["agy/gemini-4-hydrogen", "medium"],
    ["agy/gemini-4-argon", "medium"],
    ["agy/main/gemini-4-neon", "high"],
    ["agy/main/gemini-4-carbon", "medium"],
    ["agy/main/gemini-helium", "high"],
    ["agy/sub/gemini-4-hydrogen", "medium"],
    ["agy/sub2/gemini-4-argon", "medium"],
    ["agy/claude-opus-5-5", "high"],
    ["agy/claude-sonnet-5-5", "high"],
    ["agy/main/claude-opus-5-5", "high"],
    ["agy/sub/claude-sonnet-5-5", "high"],
    ["google-antigravity/claude-opus-5-5", "high"],
    ["google-antigravity/claude-sonnet-5-5", "high"],
    [`google-vertex/${VERTEX_ARGON}`, "medium"],
  ] as const)("#given %s #then the seeded default is %s", (model, effort) => {
    expect(configuredModelEffort(model)).toBe(effort)
  })

  test("#given models outside the seeded families #then no default is invented", () => {
    expect(configuredModelEffort("openai-codex/gpt-5.6-luna-fast")).toBeUndefined()
    expect(configuredModelEffort("google/gemini-3.1-pro")).toBeUndefined()
    expect(configuredModelEffort("cursor/gemini-3.8-flash")).toBeUndefined()
    expect(configuredModelEffort("openai/gpt-5.5")).toBeUndefined()
  })
})

describe("resolveModelEffort", () => {
  test("#given an omitted override #then the source is model-default", () => {
    expect(resolveModelEffort("openai-codex/gpt-5.6-sol")).toEqual({
      effort: "medium",
      effortSource: MODEL_DEFAULT_EFFORT_SOURCE,
    })
  })

  test("#given an explicit override #then it wins over the seeded default", () => {
    expect(resolveModelEffort("openai-codex/gpt-5.6-sol", "xhigh")).toEqual({
      effort: "xhigh",
      effortSource: MANUAL_OVERRIDE_EFFORT_SOURCE,
    })
  })

  test("#given an empty override #then the model default still applies", () => {
    expect(resolveModelEffort("anthropic/claude-opus-5", "")).toEqual({
      effort: "high",
      effortSource: MODEL_DEFAULT_EFFORT_SOURCE,
    })
  })
})
