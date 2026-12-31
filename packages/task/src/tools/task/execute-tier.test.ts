import { describe, expect, test } from "bun:test"

import type { AgentHost, ResolvedAgentSpec } from "@rubato/agent-core"

import { normalizeTaskToolArguments } from "./argument-normalization"
import { buildTaskExecute } from "./execute"

describe("Agent tier auto-pick", () => {
  test("#given resolveSeatModel #when tier is light or main without explicit model #then auto-picks from seat and explicit model/effort overrides win", async () => {
    const spawned: ResolvedAgentSpec[] = []
    const host: AgentHost = {
      spawn: async (spec: ResolvedAgentSpec) => {
        spawned.push(spec)
        return {
          agentId: `st_${spawned.length}`,
          send: async () => {},
          output: async () => "",
          cancel: async () => {},
          subscribe: () => () => {},
        } as never
      },
    } as never
    const execute = buildTaskExecute({
      manager: { get: () => undefined } as never,
      rubatoConfig: {} as never,
      agents: {},
      models: {
        has: (id) => ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5", "xai/grok-4.7"].includes(id),
        list: () => ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5", "xai/grok-4.7"],
      },
      host,
      resolveSeatModel: ({ seat }) =>
        seat === "subagentLight"
          ? { model: "anthropic/claude-sonnet-5-5", effort: "high" }
          : { model: "anthropic/claude-opus-5-5", effort: "high" },
    })
    const ctx = { cwd: "/tmp", sessionManager: { getSessionId: () => "parent-1" } }

    const rLight = await execute("c1", { prompt: "quick check", tier: "standard" }, undefined, undefined, ctx)
    expect(rLight.details.status).toBe("running")
    expect(spawned[0]).toMatchObject({ model: "anthropic/claude-sonnet-5-5", effort: "high" })

    const rMain = await execute("c2", { prompt: "build feature", tier: "deep" }, undefined, undefined, ctx)
    expect(rMain.details.status).toBe("running")
    expect(spawned[1]).toMatchObject({ model: "anthropic/claude-opus-5-5", effort: "high" })

    const rOverride = await execute(
      "c3",
      { prompt: "explicit", tier: "standard", model: "xai/grok-4.7", effort: "low" },
      undefined,
      undefined,
      ctx,
    )
    expect(rOverride.details.status).toBe("running")
    expect(spawned[2]).toMatchObject({ model: "xai/grok-4.7", effort: "low" })

    const rDefault = await execute("c4", { prompt: "default light task" }, undefined, undefined, ctx)
    expect(rDefault.details.status).toBe("running")
    expect(spawned[3]).toMatchObject({ model: "anthropic/claude-sonnet-5-5", effort: "high" })
  })

  test("#given prepareArguments normalization #when tier light is passed #then tier survives normalization and routes to subagentLight", async () => {
    const spawned: ResolvedAgentSpec[] = []
    const host: AgentHost = {
      spawn: async (spec: ResolvedAgentSpec) => {
        spawned.push(spec)
        return {
          agentId: `st_norm_${spawned.length}`,
          send: async () => {},
          output: async () => "",
          cancel: async () => {},
          subscribe: () => () => {},
        } as never
      },
    } as never
    const execute = buildTaskExecute({
      manager: { get: () => undefined } as never,
      rubatoConfig: {} as never,
      agents: {},
      models: {
        has: (id) => ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5"].includes(id),
        list: () => ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5"],
      },
      host,
      resolveSeatModel: ({ seat }) =>
        seat === "subagentLight"
          ? { model: "anthropic/claude-sonnet-5-5", effort: "high" }
          : { model: "anthropic/claude-opus-5-5", effort: "high" },
    })
    const ctx = { cwd: "/tmp", sessionManager: { getSessionId: () => "parent-norm" } }

    const normalized = normalizeTaskToolArguments({ prompt: "quick check", tier: "light", summary: "Quick check" })
    expect(normalized.tier).toBe("standard")
    const res = await execute("c-norm", normalized, undefined, undefined, ctx)
    expect(res.details.status).toBe("running")
    expect(spawned[0]).toMatchObject({ model: "anthropic/claude-sonnet-5-5", effort: "high" })

    const normalizedDeep = normalizeTaskToolArguments({ prompt: "deep task", tier: "main", summary: "Deep task" })
    expect(normalizedDeep.tier).toBe("deep")
    const resDeep = await execute("c-norm-deep", normalizedDeep, undefined, undefined, ctx)
    expect(resDeep.details.status).toBe("running")
    expect(spawned[1]).toMatchObject({ model: "anthropic/claude-opus-5-5", effort: "high" })
  })
})
