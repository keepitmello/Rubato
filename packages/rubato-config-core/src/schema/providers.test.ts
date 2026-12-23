import { describe, expect, test } from "bun:test"

import { RubatoConfigLayerSchema, RubatoConfigSchema } from "./config"

describe("providers", () => {
  test("a disabled list parses in the config and in a layer", () => {
    const providers = { disabled: ["cursor", "kiro"] }
    expect(RubatoConfigSchema.parse({ providers }).providers).toEqual(providers)
    expect(RubatoConfigLayerSchema.parse({ providers }).providers).toEqual(providers)
  })

  test("unknown keys under providers still fail", () => {
    expect(() => RubatoConfigSchema.parse({ providers: { off: ["cursor"] } })).toThrow()
  })

  test("Claude account load balancing parses as an opt-in setting", () => {
    const providers = { loadBalancing: ["anthropic"] }
    expect(RubatoConfigSchema.parse({ providers }).providers).toEqual(providers)
    expect(RubatoConfigLayerSchema.parse({ providers }).providers).toEqual(providers)
    expect(() => RubatoConfigSchema.parse({ providers: { loadBalancing: true } })).toThrow()
  })

  test("customModels accepts slash model ids and optional display names", () => {
    const providers = {
      customModels: {
        opengateway: [
          { id: "deepseek/deepseek-v4.1-flash-custom", baseId: "deepseek/deepseek-v4.1-flash-eco", name: "Custom Flash" },
        ],
        nanogpt: [
          { id: "z-ai/glm-5.4-preview:fast", baseId: "z-ai/glm-5.3-uncensored" },
        ],
        "openai-codex": [
          { id: "gpt-6.4-sol", baseId: "gpt-6.2-sol" },
        ],
      },
    }
    expect(RubatoConfigSchema.parse({ providers }).providers).toEqual(providers)
    expect(RubatoConfigLayerSchema.parse({ providers }).providers).toEqual(providers)
  })

  test("customModels rejects unsupported providers, invalid ids, and unknown keys", () => {
    expect(() => RubatoConfigSchema.parse({
      providers: { customModels: { agy: [{ id: "gemini-5", baseId: "gemini-4-neon" }] } },
    })).toThrow()
    expect(() => RubatoConfigSchema.parse({
      providers: { customModels: { "b-ai": [{ id: "deepseek-v5", baseId: "deepseek-v4.1-flash" }] } },
    })).toThrow()
    expect(() => RubatoConfigSchema.parse({
      providers: { customModels: { constructor: [{ id: "x", baseId: "y" }] } },
    })).toThrow()
    expect(RubatoConfigSchema.safeParse({
      providers: { customModels: { "not-a-provider": [{ id: "x", baseId: "y" }] } },
    }).success).toBe(false)
    expect(RubatoConfigSchema.safeParse(
      JSON.parse('{"providers":{"customModels":{"__proto__":[]}}}'),
    ).success).toBe(false)
    expect(RubatoConfigSchema.safeParse({
      providers: { customModels: { prototype: [{ id: "x", baseId: "y" }] } },
    }).success).toBe(false)
    expect(() => RubatoConfigSchema.parse({
      providers: { customModels: { opengateway: [{ id: "deepseek/model-sub", baseId: "deepseek/deepseek-v4.1-flash-eco" }] } },
    })).toThrow()
    expect(() => RubatoConfigSchema.parse({
      providers: { customModels: { opengateway: [{ id: "deepseek//bad", baseId: "deepseek/deepseek-v4.1-flash-eco" }] } },
    })).toThrow()
    expect(() => RubatoConfigSchema.parse({
      providers: { customModels: { opengateway: [{ id: "deepseek/bad/", baseId: "deepseek/deepseek-v4.1-flash-eco" }] } },
    })).toThrow()
    expect(() => RubatoConfigSchema.parse({
      providers: { customModels: { opengateway: [{ id: "deepseek/ok", baseId: "deepseek/deepseek-v4.1-flash-eco", extra: true }] } },
    })).toThrow()
    expect(() => RubatoConfigSchema.parse({
      providers: { customModels: { opengateway: [{ id: "deepseek/ok", baseId: "deepseek/deepseek-v4.1-flash-eco", name: "a".repeat(121) }] } },
    })).toThrow()
  })
})
