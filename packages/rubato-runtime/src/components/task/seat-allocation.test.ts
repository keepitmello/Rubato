import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createRuntimeSeatModelResolver } from "./seat-allocation"

describe("createRuntimeSeatModelResolver", () => {
  test("#given connected catalog and no stored file #when resolving subagentMain/Light and cross-family verifier #then maps agy/main to catalog agy slug and prefers different family", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-alloc-"))
    try {
      const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: join(dir, "agent-allocation.json") }
      const resolver = createRuntimeSeatModelResolver(env)
      const catalog = [
        "anthropic/claude-opus-5-5",
        "anthropic/claude-sonnet-5-5",
        "agy/gemini-4-neon",
        "openai-codex/gpt-6.3-astra",
        "openai-codex/gpt-6.2-sol",
      ]

      expect(resolver({ seat: "subagentMain", availableModels: catalog })).toEqual({
        model: "anthropic/claude-opus-5-5",
        effort: "high",
      })
      expect(resolver({ seat: "subagentLight", availableModels: catalog })).toEqual({
        model: "anthropic/claude-sonnet-5-5",
        effort: "high",
      })
      expect(
        resolver({
          seat: "verifier",
          availableModels: catalog,
          preferDifferentFamilyFrom: ["anthropic/claude-opus-5-5"],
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

  test("#given live quota pools #when spreadQuota is true vs false or usual pools are out #then spreads by headroom, honors priority order when false, and falls back to reserve when exhausted", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubato-seat-alloc-quota-"))
    const catalog = [
      "anthropic/claude-opus-5-5",
      "agy/gemini-4-neon",
      "openai-codex/gpt-6.3-astra",
    ]
    try {
      const configPath = join(dir, "agent-allocation.json")
      const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: configPath }

      // (a) spreadQuota: true with AGY outranking Claude -> picks Neon over Opus
      writeFileSync(configPath, JSON.stringify({
        version: 1,
        seats: {
          leadMain: {
            usual: [
              { model: "anthropic/claude-opus-5-5", effort: "high" },
              { model: "agy/main/gemini-4-neon", effort: "high" },
            ],
            reserve: [{ model: "openai-codex/gpt-6.3-astra", effort: "high" }],
            spreadQuota: true,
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

      // (b) spreadQuota: true with both Claude & AGY out -> falls back to reserve (GPT-6.3 Astra)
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

      // (c) spreadQuota: false with AGY outranking Claude -> keeps listed priority (Opus first)
      writeFileSync(configPath, JSON.stringify({
        version: 1,
        seats: {
          leadMain: {
            usual: [
              { model: "anthropic/claude-opus-5-5", effort: "high" },
              { model: "agy/main/gemini-4-neon", effort: "high" },
            ],
            reserve: [{ model: "openai-codex/gpt-6.3-astra", effort: "high" }],
            spreadQuota: false,
          },
        },
        rules: [],
      }))
      const priorityResolver = createRuntimeSeatModelResolver(env, {
        readPools: () => [
          { label: "Claude", tier: 0, score: 15, out: false },
          { label: "Neon", tier: 0, score: 88, out: false },
        ],
      })
      expect(priorityResolver({ seat: "subagentMain", availableModels: catalog })).toEqual({
        model: "anthropic/claude-opus-5-5",
        effort: "high",
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
