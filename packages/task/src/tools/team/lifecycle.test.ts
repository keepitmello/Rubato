import { describe, expect, test } from "bun:test"
import { Value } from "typebox/value"

import { SenpiTeamRuntimeError, SenpiTeamSpecError } from "../../team"
import { createFakeTeamService, fakeCreateResult, fakeCreatedMember, fakeDeleteResult } from "./__fixtures__/team-tool-fakes"
import { type TeamCreateInput, TeamCreateParams, buildTeamCreateParams, createTeamCreateTool, createTeamDeleteTool, runTeamCreate, runTeamDelete } from "./lifecycle"

describe("team_create tool", () => {
  test("inline members accept only supported allocation tiers", () => {
    const valid = (tier: string) => Value.Check(TeamCreateParams, {
      inline_spec: { members: [{ kind: "owner", prompt: "Review", tier }] },
    })
    expect(valid("light")).toBe(true)
    expect(valid("main")).toBe(true)
    expect(valid("other")).toBe(false)
  })

  test("#given the team_create schema #when inspected #then it exposes no model-supplied lead_session_id override", () => {
    // then: the lead is always the current session; the spoofable override must not exist
    expect(Object.keys(TeamCreateParams.properties)).not.toContain("lead_session_id")
  })

  test("#given an inline spec #when team_create runs #then it reports the created run and members", async () => {
    // given
    const service = createFakeTeamService({ createTeam: async () => fakeCreateResult() })

    // when
    const result = await runTeamCreate(service, { inline_spec: { name: "demo", members: [] } })

    // then
    expect(result.details).toMatchObject({ kind: "created", team_name: "demo" })
    if (result.details.kind !== "created") throw new Error("expected created")
    expect(result.details.members.map((member) => member.name).sort()).toEqual(["alpha", "beta"])
    expect(service.calls[0]).toMatchObject({ method: "createTeam", args: [{ inlineSpec: { name: "demo", members: [] } }] })
  })

  test("#given members with roles, models, and prompts #when team_create runs #then the text lists every member informatively and keeps the first line stable", async () => {
    // given
    const service = createFakeTeamService({
      createTeam: async () =>
        fakeCreateResult({
          members: [
            fakeCreatedMember({
              name: "alpha",
              status: "running",
              role: { kind: "owner", model: "rubato-mock/mock-1" },
              model: {
                provider: "anthropic",
                model_id: "claude-opus-4-7",
                display: "Claude Opus 4.7",
                reasoning_effort: "high",
                source: "explicit",
              },
              promptExcerpt: "Refactor the auth module",
            }),
            fakeCreatedMember({ name: "beta", status: "idle", taskId: "st_b", role: { kind: "verifier", model: "rubato-mock/mock-1" } }),
          ],
        }),
    })

    // when
    const result = await runTeamCreate(service, { inline_spec: { name: "demo", members: [] } })

    // then
    const text = result.content[0]?.type === "text" ? result.content[0].text : ""
    const [firstLine = ""] = text.split("\n")
    expect(firstLine).toBe("Created team 'demo' (00000000-0000-4000-8000-000000000000) with 2 members.")
    expect(text).toContain("- alpha [running] owner model:anthropic/claude-opus-4-7:high task:st_a")
    expect(text).not.toContain("Refactor the auth module")
    expect(text).toContain("- beta [idle] verifier model:rubato-mock/mock-1 task:st_b")
    if (result.details.kind !== "created") throw new Error("expected created")
    expect(result.details.members[0]).toMatchObject({
      name: "alpha",
      status: "running",
      role: "owner",
      task_id: "st_a",
      prompt_excerpt: "Refactor the auth module",
    })
    expect(result.details.members[1]).toMatchObject({ name: "beta", role: "verifier", task_id: "st_b" })
  })

  test("#given the inline member schema #when inspected #then task_summary sits right after prompt with the length limit", () => {
    // given
    const memberSchema = TeamCreateParams.properties.inline_spec.anyOf[0].properties.members.items
    const keys = Object.keys(memberSchema.properties)

    // then
    expect(keys.indexOf("task_summary")).toBe(keys.indexOf("prompt") + 1)
    expect(memberSchema.properties.task_summary).toMatchObject({ maxLength: 80 })
  })

  test("#given a member task_summary over the limit #when the tool prepares arguments #then validation passes with a truncated summary", () => {
    // given: the 83-char summary that rejected a whole team before prepareArguments existed
    const tool = createTeamCreateTool({ service: createFakeTeamService() })
    const summary = "Scheduler core: hub timer, skip detection, session launch, run log, agent tool, CLI"
    const raw = { inline_spec: { name: "demo", members: [{ name: "a", kind: "owner", model: "m/x", prompt: "p", task_summary: summary }] } }
    expect(Value.Check(tool.parameters, raw)).toBe(false)

    // when
    const prepared = tool.prepareArguments!(raw) as TeamCreateInput

    // then
    expect(Value.Check(tool.parameters, prepared)).toBe(true)
    const member = (prepared.inline_spec as { members: Array<{ task_summary: string }> }).members[0]!
    expect(member.task_summary.length).toBeLessThanOrEqual(80)
    expect(summary.startsWith(member.task_summary.replace(/\.\.\.$/u, ""))).toBe(true)
  })

  test("#given a member with a taskSummary #when team_create runs #then the member view carries task_summary", async () => {
    // given
    const service = createFakeTeamService({
      createTeam: async () =>
        fakeCreateResult({
          members: [
            fakeCreatedMember({
              name: "alpha",
              status: "running",
              role: { kind: "owner", model: "rubato-mock/mock-1" },
              taskSummary: "Refactor the auth module boundary",
            }),
          ],
        }),
    })

    // when
    const result = await runTeamCreate(service, { inline_spec: { name: "demo", members: [] } })

    // then
    if (result.details.kind !== "created") throw new Error("expected created")
    expect(result.details.members[0]).toMatchObject({ name: "alpha", task_summary: "Refactor the auth module boundary" })
  })

  test("#given member model metadata variants and reasoning efforts #when team_create runs #then reasoning is labeled and reasoning effort wins over variant", async () => {
    // given
    const service = createFakeTeamService({
      createTeam: async () =>
        fakeCreateResult({
          members: [
            fakeCreatedMember({
              name: "alpha",
              status: "running",
              role: { kind: "owner", model: "rubato-mock/mock-1" },
              model: {
                provider: "anthropic",
                model_id: "claude-opus-4-7",
                display: "Claude Opus 4.7",
                reasoning_effort: "high",
                variant: "xhigh",
                source: "explicit",
              },
            }),
            fakeCreatedMember({
              name: "beta",
              status: "running",
              role: { kind: "owner", model: "rubato-mock/mock-1" },
              model: {
                provider: "openai",
                model_id: "gpt-5.6-luna-fast",
                display: "gpt-5.6-luna-fast",
                variant: "max",
                source: "explicit",
              },
            }),
          ],
        }),
    })

    // when
    const result = await runTeamCreate(service, { inline_spec: { name: "demo", members: [] } })

    // then
    const text = result.content[0]?.type === "text" ? result.content[0].text : ""
    expect(text).toContain("model:anthropic/claude-opus-4-7:high")
    expect(text).toContain("model:openai/gpt-5.6-luna-fast:max")
    expect(text).not.toContain("variant:")
    expect(text).not.toContain("undefined")
  })

  test("#given neither team_name nor inline_spec #when team_create runs #then it rejects with invalid_arguments", async () => {
    const service = createFakeTeamService()
    const result = await runTeamCreate(service, {})
    expect(result.details.kind).toBe("invalid_arguments")
  })

  test("#given a spec error #when team_create runs #then it surfaces spec_error with the code", async () => {
    // given
    const service = createFakeTeamService({
      createTeam: async () => {
        throw new SenpiTeamSpecError("bad member", "MODEL_UNAVAILABLE", "demo")
      },
    })

    // when
    const result = await runTeamCreate(service, { team_name: "demo" })

    // then
    expect(result.details).toMatchObject({ kind: "spec_error", code: "MODEL_UNAVAILABLE" })
  })

  test("#given a bounds runtime error #when team_create runs #then it surfaces runtime_error with the code", async () => {
    const service = createFakeTeamService({
      createTeam: async () => {
        throw new SenpiTeamRuntimeError("too many", "bounds_exceeded", "demo")
      },
    })
    const result = await runTeamCreate(service, { team_name: "demo" })
    expect(result.details).toMatchObject({ kind: "runtime_error", code: "bounds_exceeded" })
  })

  test("#given the factory #when built #then it names the tool team_create", () => {
    const tool = createTeamCreateTool({ service: createFakeTeamService() })
    expect(tool.name).toBe("team_create")
  })
})

describe("team_delete tool", () => {
  test("#given an active run #when team_delete runs #then it reports the deleted run + cancelled tasks", async () => {
    // given
    const service = createFakeTeamService({ deleteTeam: async () => fakeDeleteResult() })

    // when
    const result = await runTeamDelete(service, { team_run_id: "run-1" })

    // then
    expect(result.details).toMatchObject({ kind: "deleted", cancelled_task_ids: ["st_a"] })
    expect(service.calls[0]).toMatchObject({ method: "deleteTeam", args: [{ teamRunId: "run-1", force: undefined }] })
  })

  test("#given cancelled member tasks #when team_delete runs #then the text names the cancelled task ids", async () => {
    // given
    const service = createFakeTeamService({ deleteTeam: async () => fakeDeleteResult({ cancelledTaskIds: ["st_a", "st_b"] }) })

    // when
    const result = await runTeamDelete(service, { team_run_id: "run-1" })

    // then
    const text = result.content[0]?.type === "text" ? result.content[0].text : ""
    expect(text).toContain("Deleted team")
    expect(text).toContain("st_a")
    expect(text).toContain("st_b")
  })

  test("#given force #when team_delete runs #then it forwards force=true", async () => {
    const service = createFakeTeamService({ deleteTeam: async () => fakeDeleteResult() })
    await runTeamDelete(service, { team_run_id: "run-1", force: true })
    expect(service.calls[0]?.args[0]).toMatchObject({ teamRunId: "run-1", force: true })
  })

  test("#given an illegal delete state #when team_delete runs #then it surfaces invalid_state", async () => {
    const service = createFakeTeamService({
      deleteTeam: async () => {
        throw new SenpiTeamRuntimeError("cannot delete", "invalid_delete_state", "run-1")
      },
    })
    const result = await runTeamDelete(service, { team_run_id: "run-1" })
    expect(result.details).toMatchObject({ kind: "invalid_state", team_run_id: "run-1" })
  })

  test("#given the factory #when built #then it names the tool team_delete", () => {
    const tool = createTeamDeleteTool({ service: createFakeTeamService() })
    expect(tool.name).toBe("team_delete")
  })
})

describe("team_create inline_spec schema shape", () => {
  test("#given the team_create schema #when inline_spec is inspected #then it exposes an object shape with members (no bare Unknown)", () => {
    // when: strip the prose description so only the structural schema remains
    const structural = { ...TeamCreateParams.properties.inline_spec, description: undefined }
    const serialized = JSON.stringify(structural)

    // then: the model must see the spec shape in the schema structure, not an empty {} that invites stringified JSON
    expect(serialized).not.toBe("{}")
    expect(serialized).toContain("members")
    expect(serialized).toContain("provider/model id")
    expect(serialized).not.toContain("category")
    expect(serialized).not.toContain("preset")
    expect(serialized).toContain('"kind"')
    expect(serialized).toContain('"owner"')
    expect(serialized).toContain('"verifier"')
  })

  test("#given inline members without model #when resolveSeatModel is wired #then owner and verifier auto-pick with cross-family preference and explicit overrides win", async () => {
    const seenCalls: Array<{ seat: string; tier?: "standard" | "deep" | "main" | "light"; preferDifferentFamilyFrom?: readonly string[] }> = []
    const service = createFakeTeamService({ createTeam: async () => fakeCreateResult() })
    const result = await runTeamCreate(
      service,
      {
        inline_spec: {
          name: "auto-team",
          members: [
            { name: "builder", kind: "owner", prompt: "build it" },
            { name: "checker", kind: "verifier", prompt: "verify it" },
            { name: "explicit", kind: "owner", model: "xai/grok-4.7", effort: "low", prompt: "keep explicit" },
          ],
        },
      },
      {
        models: { has: () => true, list: () => ["anthropic/claude-opus-5-5", "agy/gemini-4-neon", "xai/grok-4.7"] },
        resolveSeatModel: ({ seat, tier, preferDifferentFamilyFrom }) => {
          seenCalls.push({ seat, tier, preferDifferentFamilyFrom })
          if (seat === "owner") return { model: "anthropic/claude-opus-5-5", effort: "high" }
          if (preferDifferentFamilyFrom?.includes("anthropic/claude-opus-5-5")) {
            return { model: "agy/gemini-4-neon", effort: "high" }
          }
          return { model: "anthropic/claude-opus-5-5", effort: "high" }
        },
      },
    )
    expect(result.details).toMatchObject({ kind: "created" })
    const sentSpec = (service.calls[0]?.args[0] as { inlineSpec: { members: Array<Record<string, unknown>> } }).inlineSpec
    expect(sentSpec.members[0]).toMatchObject({ name: "builder", model: "anthropic/claude-opus-5-5", effort: "high" })
    expect(sentSpec.members[1]).toMatchObject({ name: "checker", model: "agy/gemini-4-neon", effort: "high" })
    expect(sentSpec.members[2]).toMatchObject({ name: "explicit", model: "xai/grok-4.7", effort: "low" })
    expect(seenCalls[1]?.preferDifferentFamilyFrom).toEqual(["anthropic/claude-opus-5-5", "xai/grok-4.7"])
    expect(seenCalls[0]?.tier).toBe("standard")
    expect(seenCalls[1]?.tier).toBe("standard")
  })

  test("#given inline members with explicit deep tier #when team_create runs #then passes tier deep only for escalated members and defaults others to standard", async () => {
    const service = createFakeTeamService({ createTeam: async () => fakeCreateResult() })
    const seenCalls: Array<{ seat: string; tier?: "standard" | "deep" | "main" | "light" }> = []
    const result = await runTeamCreate(
      service,
      {
        inline_spec: {
          name: "tiered",
          members: [
            { name: "default-owner", kind: "owner", prompt: "routine work" },
            { name: "deep-owner", kind: "owner", tier: "deep", prompt: "architecture" },
            { name: "default-verifier", kind: "verifier", prompt: "check" },
          ],
        },
      },
      {
        models: { has: () => true, list: () => ["agy/gemini-helium", "agy/gemini-4-neon", "openai-codex/gpt-6.2-sol"] },
        resolveSeatModel: ({ seat, tier }) => {
          seenCalls.push({ seat, tier })
          return tier === "deep" || tier === "main"
            ? { model: "agy/gemini-4-neon", effort: "high" }
            : seat === "verifier"
              ? { model: "openai-codex/gpt-6.2-sol", effort: "medium" }
              : { model: "agy/gemini-helium", effort: "high" }
        },
      },
    )
    expect(result.details.kind).toBe("created")
    expect(seenCalls).toEqual([
      { seat: "owner", tier: "standard" },
      { seat: "owner", tier: "deep" },
      { seat: "verifier", tier: "standard" },
    ])
    const sentSpec = (service.calls[0]?.args[0] as { inlineSpec: { members: Array<Record<string, unknown>> } }).inlineSpec
    expect(sentSpec.members[0]).toMatchObject({ name: "default-owner", model: "agy/gemini-helium" })
    expect(sentSpec.members[1]).toMatchObject({ name: "deep-owner", model: "agy/gemini-4-neon" })
    expect(sentSpec.members[2]).toMatchObject({ name: "default-verifier", model: "openai-codex/gpt-6.2-sol" })
  })

  test("#given a JSON-stringified inline spec #when team_create runs #then the parsed object reaches the service", async () => {
    // given
    const service = createFakeTeamService({ createTeam: async () => fakeCreateResult() })
    const payload = JSON.stringify({ name: "demo", members: [{ name: "alpha", kind: "owner", model: "xai/grok-4.7", prompt: "work" }] })

    // when
    const result = await runTeamCreate(service, { inline_spec: payload })

    // then
    expect(result.details).toMatchObject({ kind: "created", team_name: "demo" })
    expect(service.calls[0]).toMatchObject({
      method: "createTeam",
      args: [{ inlineSpec: { name: "demo", members: [{ name: "alpha", kind: "owner", model: "xai/grok-4.7", prompt: "work" }] } }],
    })
  })

  test("#given inline members #when schema validation runs #then owner or verifier kind is required independently from model", () => {
    const verifier = {
      inline_spec: {
        name: "demo",
        members: [{ name: "reviewer", kind: "verifier", model: "xai/grok-4.7", prompt: "review" }],
      },
    }
    const missingKind = {
      inline_spec: {
        name: "demo",
        members: [{ name: "reviewer", model: "xai/grok-4.7", prompt: "review" }],
      },
    }

    expect(Value.Check(TeamCreateParams, verifier)).toBe(true)
    expect(Value.Check(TeamCreateParams, missingKind)).toBe(false)
    expect(Value.Check(TeamCreateParams, {
      inline_spec: {
        name: "demo",
        members: [{ name: "reviewer", kind: "verifier", model: "xai/grok-4.7", prompt: "review", category: "deep" }],
      },
    })).toBe(false)
  })

  test("#given inline members #when schema validation runs #then owner or verifier kind is required independently from model", () => {
    const verifier = {
      inline_spec: {
        name: "demo",
        members: [{ name: "reviewer", kind: "verifier", model: "xai/grok-4.7", prompt: "review" }],
      },
    }
    const missingKind = {
      inline_spec: {
        name: "demo",
        members: [{ name: "reviewer", model: "xai/grok-4.7", prompt: "review" }],
      },
    }

    expect(Value.Check(TeamCreateParams, verifier)).toBe(true)
    expect(Value.Check(TeamCreateParams, missingKind)).toBe(false)
    expect(Value.Check(TeamCreateParams, {
      inline_spec: {
        name: "demo",
        members: [{ name: "reviewer", kind: "verifier", model: "xai/grok-4.7", prompt: "review", category: "deep" }],
      },
    })).toBe(false)
  })

  test("#given the team_create schema #when a single-member-object inline spec is validated #then it fails closed", () => {
    expect(
      Value.Check(TeamCreateParams, {
        inline_spec: { name: "demo", members: { name: "alpha", kind: "owner", model: "xai/grok-4.7", prompt: "work" } },
      }),
    ).toBe(false)
  })

  test("#given live models #when the schema is built #then members share Agent's model enum", () => {
    const schema = buildTeamCreateParams(["xai/grok-4.7", "openai/gpt-5.6-sol"])
    const memberSchema = schema.properties.inline_spec.anyOf[0].properties.members.items
    expect(Reflect.get(memberSchema.properties.model, "enum")).toEqual(["openai/gpt-5.6-sol", "xai/grok-4.7"])
  })

  test("#given a late live registry #when the team schema is read #then its model enum updates", () => {
    let models: readonly string[] = []
    const schema = buildTeamCreateParams(() => models)
    const memberSchema = schema.properties.inline_spec.anyOf[0].properties.members.items
    expect(Reflect.get(memberSchema.properties.model, "enum")).toBeUndefined()

    models = ["xai/grok-4.7"]
    expect(Reflect.get(memberSchema.properties.model, "enum")).toEqual(["xai/grok-4.7"])
  })

  test("#given a malformed JSON string inline spec #when team_create runs #then it rejects without calling the service", async () => {
    // given
    const service = createFakeTeamService()

    // when
    const result = await runTeamCreate(service, { inline_spec: "{not json" })

    // then
    const text = result.content[0]?.type === "text" ? result.content[0].text : ""
    expect(text).toContain("inline_spec")
    expect(text).toContain("JSON")
    expect(service.calls).toHaveLength(0)
  })
})
