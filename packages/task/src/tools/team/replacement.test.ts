import { describe, expect, test } from "bun:test"
import { Value } from "typebox/value"
import { TeamMemberReplacementError } from "../../team"
import { createFakeTeamService, fakeCreatedMember } from "./__fixtures__/team-tool-fakes"
import { type TeamReplaceMemberInput, createTeamReplaceMemberTool, runTeamReplaceMember, TeamReplaceMemberParams } from "./replacement"

const input = {
  team_run_id: "00000000-0000-4000-8000-000000000000",
  member: "beta", expected_task_id: "st_old", model: "rubato-mock/mock-1",
  prompt: "Recheck evidence.md revision B. The earlier PASS covers revision A only.",
}

describe("team_replace_member tool", () => {
  test("maps the explicit recovery request without allowing a lead or role override", async () => {
    const service = createFakeTeamService({
      replaceMember: async () => ({
        teamRunId: input.team_run_id, previousTaskId: input.expected_task_id, reason: "recovery",
        member: fakeCreatedMember({ name: "beta", taskId: "st_new", role: { kind: "verifier", model: input.model } }),
      }),
    })
    const result = await runTeamReplaceMember(service, { ...input, effort: "high", task_summary: "Recheck B" })
    expect(service.calls).toEqual([{
      method: "replaceMember",
      args: [{
        teamRunId: input.team_run_id, member: "beta", expectedTaskId: "st_old", model: input.model,
        prompt: input.prompt, effort: "high", taskSummary: "Recheck B",
      }],
    }])
    expect(result.details).toMatchObject({ kind: "replaced", previous_task_id: "st_old", member: { task_id: "st_new" } })
    expect(JSON.stringify(result.content)).toContain("not a completed verification")
    expect(TeamReplaceMemberParams.properties).not.toHaveProperty("lead_session_id")
    expect(TeamReplaceMemberParams.properties).not.toHaveProperty("kind")
  })

  test("passes the idle reset reason without manufacturing approval", async () => {
    const service = createFakeTeamService({
      replaceMember: async () => ({
        teamRunId: input.team_run_id, previousTaskId: input.expected_task_id, reason: "context_reset",
        member: fakeCreatedMember({ name: "beta", taskId: "st_new", role: { kind: "verifier", model: input.model } }),
      }),
    })
    const reason = "Prior scaffold anchors the design"
    expect(Value.Check(TeamReplaceMemberParams, { ...input, reason })).toBe(true)
    const result = await runTeamReplaceMember(service, { ...input, reason })
    expect(service.calls[0]!.args[0]).toMatchObject({ reason })
    expect(service.calls[0]!.args[0]).not.toHaveProperty("userApprovalRef")
    expect(result.details).toMatchObject({ reason: "context_reset" })
  })

  test("passes the user's approval reference for a model change and reports that reason", async () => {
    const service = createFakeTeamService({
      replaceMember: async () => ({
        teamRunId: input.team_run_id, previousTaskId: input.expected_task_id, reason: "user_approved_change",
        member: fakeCreatedMember({ name: "beta", taskId: "st_new", role: { kind: "verifier", model: input.model } }),
      }),
    })
    const result = await runTeamReplaceMember(service, { ...input, user_approval_ref: "user: switch beta to mock-1" })
    expect(service.calls[0]!.args[0]).toMatchObject({ userApprovalRef: "user: switch beta to mock-1" })
    expect(result.details).toMatchObject({ kind: "replaced", reason: "user_approved_change" })
    expect(JSON.stringify(result.content)).toContain("User-approved model change")
    const tool = createTeamReplaceMemberTool({ service, models: { has: () => true, list: () => [input.model] } })
    expect(Value.Check(tool.parameters, { ...input, user_approval_ref: "" })).toBe(false)
    expect(tool.description).toContain("user_approval_ref")
  })

  test("requires a handoff and exposes a model catalog that only grows", () => {
    let models = ["rubato-mock/mock-1"]
    const tool = createTeamReplaceMemberTool({
      service: createFakeTeamService(), models: { has: (model) => models.includes(model), list: () => models },
    })
    expect(Value.Check(tool.parameters, input)).toBe(true)
    expect(Value.Check(tool.parameters, { ...input, prompt: "" })).toBe(false)
    expect(Value.Check(tool.parameters, { ...input, model: "missing/model" })).toBe(false)
    expect(Value.Check(tool.parameters, { ...input, kind: "owner" })).toBe(false)
    // The schema heads the cached prefix, so a catalog change must not drop a listed model;
    // availability is checked when the tool runs.
    models = ["other/model"]
    expect(Value.Check(tool.parameters, input)).toBe(true)
    expect(Value.Check(tool.parameters, { ...input, model: "other/model" })).toBe(true)
    expect(tool.description).toContain("user approval")
  })

  test("truncates an over-long task_summary instead of rejecting the recovery", () => {
    const tool = createTeamReplaceMemberTool({
      service: createFakeTeamService(), models: { has: () => true, list: () => ["rubato-mock/mock-1"] },
    })
    const raw = { ...input, task_summary: "x".repeat(120) }
    expect(Value.Check(tool.parameters, raw)).toBe(false)
    const prepared = tool.prepareArguments!(raw) as TeamReplaceMemberInput
    expect(Value.Check(tool.parameters, prepared)).toBe(true)
    expect(prepared.task_summary!.length).toBeLessThanOrEqual(80)
  })

  test("reports rejected recovery without converting it into another team or model", async () => {
    const service = createFakeTeamService({
      replaceMember: async () => { throw new TeamMemberReplacementError("stale_member", "The current task changed.") },
    })
    const result = await runTeamReplaceMember(service, input)
    expect(result.details).toEqual({ kind: "replacement_rejected", code: "stale_member", reason: "The current task changed." })
    expect(service.calls).toHaveLength(1)
  })
})
