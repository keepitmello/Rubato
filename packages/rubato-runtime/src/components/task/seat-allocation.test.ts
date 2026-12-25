import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createRuntimeSeatModelResolver, modelPool, providerFamily } from "./seat-allocation"

describe("createRuntimeSeatModelResolver", () => {
  test("#given connected catalog and no stored file #when resolving subagentMain/Light and cross-family verifier #then maps agy/main to catalog agy slug and prefers different family", () => {
    expect(modelPool("agy/gemini-4-neon")).toBe("Neon")
    expect(modelPool("agy/main/gemini-4-neon")).toBe("Neon")
    expect(modelPool("agy/claude-opus-5-5")).toBeNull()
    expect(modelPool("agy/main/claude-opus-5-5")).toBeNull()
    expect(modelPool("agy/default/claude-sonnet-5-5")).toBeNull()
    expect(modelPool("agy/sub/claude-opus-5-5")).toBeNull()
    expect(providerFamily("agy/claude-opus-5-5")).toBe("anthropic")
    expect(providerFamily("agy/main/claude-sonnet-5-5")).toBe("anthropic")
    expect(providerFamily("agy/main/gemini-4-neon")).toBe("google")
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-alloc-"))
    try {
      const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: join(dir, "agent-allocation.json") }
      const resolver = createRuntimeSeatModelResolver(env)
      const catalog = [
        "anthropic/claude-opus-5-6",
        "anthropic/claude-sonnet-5-6",
        "agy/gemini-4-neon",
        "openai-codex/gpt-6.3-astra",
        "openai-codex/gpt-6.2-sol",
      ]

      expect(resolver({ seat: "subagentMain", availableModels: catalog })).toEqual({
        model: "anthropic/claude-opus-5-6",
        effort: "high",
      })
      expect(resolver({ seat: "subagentLight", availableModels: catalog })).toEqual({
        model: "anthropic/claude-sonnet-5-6",
        effort: "high",
      })
      expect(
        resolver({
          seat: "verifier",
          availableModels: catalog,
          preferDifferentFamilyFrom: ["anthropic/claude-opus-5-6"],
        }),
      ).toEqual({
        model: "agy/gemini-4-neon",
        effort: "high",
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given stored allocation with avoid rule and unavailable primary #when resolving #then respects avoid rule and falls back to reserve", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-alloc-avoid-"))
    try {
      const configPath = join(dir, "agent-allocation.json")
      writeFileSync(configPath, JSON.stringify({
        version: 1,
        seats: {
          leadMain: {
            usual: [{ model: "anthropic/claude-opus-5-5", effort: "high" }],
            reserve: [{ model: "openai-codex/gpt-6.3-astra", effort: "high" }],
          },
        },
        rules: [{ kind: "avoid", seat: "verifier", models: ["anthropic/claude-opus-5-5"] }],
      }))
      const resolver = createRuntimeSeatModelResolver({ HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: configPath })
      expect(
        resolver({
          seat: "verifier",
          availableModels: ["anthropic/claude-opus-5-5", "openai-codex/gpt-6.3-astra"],
        }),
      ).toEqual({
        model: "openai-codex/gpt-6.3-astra",
        effort: "high",
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("legacy primary Antigravity exclusions still apply to a verifier without excluding the secondary account", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-legacy-avoid-"))
    try {
      const configPath = join(dir, "agent-allocation.json")
      const primary = "agy/gemini-4-neon"
      const secondary = "agy/sub/gemini-4-neon"
      const resolver = createRuntimeSeatModelResolver({ HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: configPath })
      for (const account of ["main", "default"]) {
        const legacy = `agy/${account}/gemini-4-neon`
        writeFileSync(configPath, JSON.stringify({
          seats: { leadMain: { models: [legacy, secondary] } },
          rules: [{ kind: "avoid", seat: "verifier", models: [legacy] }],
        }))
        expect(resolver({ seat: "verifier", availableModels: [primary, secondary] })?.model).toBe(secondary)
        expect(resolver({ seat: "verifier", availableModels: [primary] })).toBeUndefined()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given live quota pools #when resolving from a seat pool #then picks by quota headroom, skips exhausted pools, and falls back to remaining pool models", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-alloc-quota-"))
    const catalog = [
      "anthropic/claude-opus-5-5",
      "agy/gemini-4-neon",
      "openai-codex/gpt-6.3-astra",
    ]
    try {
      const configPath = join(dir, "agent-allocation.json")
      const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: configPath }

      writeFileSync(configPath, JSON.stringify({
        version: 1,
        considerQuota: true,
        seats: {
          leadMain: {
            models: [
              { model: "anthropic/claude-opus-5-5", effort: "high" },
              { model: "agy/main/gemini-4-neon", effort: "high" },
              { model: "openai-codex/gpt-6.3-astra", effort: "high" },
            ],
          },
        },
        rules: [],
      }))
      const spreadResolver = createRuntimeSeatModelResolver(env, {
        readPools: () => [
          { label: "Claude", tier: 0, score: 15, out: false },
          { label: "Neon", tier: 0, score: 88, out: false },
        ],
      })
      expect(spreadResolver({ seat: "subagentMain", availableModels: catalog })).toEqual({
        model: "agy/gemini-4-neon",
        effort: "high",
      })

      // When both Claude & AGY are exhausted -> falls back to remaining model (GPT-6.3 Astra)
      const exhaustedResolver = createRuntimeSeatModelResolver(env, {
        readPools: () => [
          { label: "Claude", tier: 3, score: Number.NEGATIVE_INFINITY, out: true },
          { label: "Neon", tier: 3, score: Number.NEGATIVE_INFINITY, out: true },
        ],
      })
      expect(exhaustedResolver({ seat: "subagentMain", availableModels: catalog })).toEqual({
        model: "openai-codex/gpt-6.3-astra",
        effort: "high",
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given quota-cache.json and exhausted pools #when resolving #then reads cached pools and returns undefined when every model in the pool is out", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-alloc-modes-"))
    const catalog = [
      "anthropic/claude-opus-5-5",
      "agy/gemini-4-neon",
    ]
    try {
      const configPath = join(dir, "agent-allocation.json")
      const cachePath = join(dir, "quota-cache.json")
      const env = {
        HOME: dir,
        RUBATO_AGENT_ALLOCATION_CONFIG: configPath,
        RUBATO_QUOTA_CACHE_PATH: cachePath,
      }

      writeFileSync(configPath, JSON.stringify({
        version: 1,
        considerQuota: true,
        seats: {
          leadMain: {
            models: [
              { model: "anthropic/claude-opus-5-5", effort: "high" },
              { model: "agy/main/gemini-4-neon", effort: "high" },
            ],
            selectionMode: "random",
          },
        },
        rules: [],
      }))
      writeFileSync(cachePath, JSON.stringify({
        version: 1,
        line: "Claude 10% | Neon 90%",
        checkedAt: Date.now(),
        pools: [
          { label: "Claude", tier: 0, score: 10, out: false },
          { label: "Neon", tier: 0, score: 90, out: false },
        ],
      }))
      const cachedResolver = createRuntimeSeatModelResolver(env)
      expect(cachedResolver({ seat: "subagentMain", availableModels: catalog })?.model).toBe("agy/gemini-4-neon")

      const allOutResolver = createRuntimeSeatModelResolver(env, {
        readPools: () => [
          { label: "Claude", tier: 3, score: Number.NEGATIVE_INFINITY, out: true },
          { label: "Neon", tier: 3, score: Number.NEGATIVE_INFINITY, out: true },
        ],
      })
      expect(allOutResolver({ seat: "subagentMain", availableModels: catalog })).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given considerQuota is false #when resolving #then ignores quota pools and rotates evenly across the pool", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-alloc-no-quota-"))
    const catalog = [
      "agy/gemini-4-neon",
      "openai-codex/gpt-6.3-astra",
    ]
    try {
      const configPath = join(dir, "agent-allocation.json")
      const env = {
        HOME: dir,
        RUBATO_AGENT_ALLOCATION_CONFIG: configPath,
      }
      writeFileSync(configPath, JSON.stringify({
        version: 1,
        considerQuota: false,
        seats: {
          leadMain: {
            models: [
              { model: "agy/main/gemini-4-neon", effort: "high" },
              { model: "openai-codex/gpt-6.3-astra", effort: "high" },
            ],
          },
        },
        rules: [],
      }))
      const resolver = createRuntimeSeatModelResolver(env, {
        readPools: () => [
          { label: "Neon", tier: 0, score: 95, out: false },
        ],
      })
      const pick1 = resolver({ seat: "subagentMain", availableModels: catalog })
      const pick2 = resolver({ seat: "subagentMain", availableModels: catalog })
      const pick3 = resolver({ seat: "subagentMain", availableModels: catalog })
      expect(pick1).toEqual({ model: "agy/gemini-4-neon", effort: "high" })
      expect(pick2).toEqual({ model: "openai-codex/gpt-6.3-astra", effort: "high" })
      expect(pick3).toEqual({ model: "agy/gemini-4-neon", effort: "high" })

      // Cross-family preference still works when considerQuota is false.
      expect(resolver({
        seat: "verifier",
        availableModels: catalog,
        preferDifferentFamilyFrom: ["agy/gemini-4-neon"],
      })).toEqual({ model: "openai-codex/gpt-6.3-astra", effort: "high" })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("#given team tier light #when owner or verifier has no custom seat #then it inherits leadLight and preserves cross-family preference", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-team-light-"))
    const fullCatalog = [
      "agy/gemini-4-neon",
      "openai-codex/gpt-6.3-astra",
      "agy/gemini-helium",
      "openai-codex/gpt-6.2-sol",
    ]
    try {
      const configPath = join(dir, "agent-allocation.json")
      const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: configPath }
      writeFileSync(configPath, JSON.stringify({
        version: 1,
        considerQuota: false,
        seats: {
          leadMain: {
            models: [
              { model: "agy/main/gemini-4-neon", effort: "high" },
              { model: "openai-codex/gpt-6.3-astra", effort: "high" },
            ],
          },
          leadLight: {
            models: [
              { model: "agy/main/gemini-helium", effort: "high" },
              { model: "openai-codex/gpt-6.2-sol", effort: "medium" },
            ],
          },
        },
        rules: [],
      }))
      const resolver = createRuntimeSeatModelResolver(env, { readPools: () => [] })

      const ownerLight = resolver({ seat: "owner", availableModels: fullCatalog, tier: "light" })
      expect(ownerLight).toEqual({ model: "agy/gemini-helium", effort: "high" })
      expect(resolver({
        seat: "verifier",
        availableModels: fullCatalog,
        tier: "light",
        preferDifferentFamilyFrom: [ownerLight!.model],
      })).toEqual({ model: "openai-codex/gpt-6.2-sol", effort: "medium" })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
