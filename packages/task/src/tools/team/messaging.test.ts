import { describe, expect, test } from "bun:test"

import { TEAM_LEAD_SENTINEL, TeamColdCacheError } from "../../team"
import { createFakeTeamService } from "./__fixtures__/team-tool-fakes"
import { TeamSendParams, createTeamSendTool, runTeamSend } from "./messaging"

class NamedError extends Error {
  constructor(name: string, message: string) {
    super(message)
    this.name = name
  }
}

describe("team messaging route", () => {
  test("#given a message to the lead #when it is enqueued #then it reports the lead inbox result", async () => {
    const service = createFakeTeamService({
      sendMessage: async () => ({ kind: "to_lead", messageId: "m1" }),
    })

    const result = await runTeamSend(service, "run-1", TEAM_LEAD_SENTINEL, { to: "lead", body: "hi", delivery: "queue" })

    expect(result.content).toEqual([{ type: "text", text: "Message enqueued to lead (id: m1)." }])
    expect(result.details).toEqual({ kind: "to_lead", message_id: "m1" })
  })

  test("#given a member-direction message #when enqueued #then it reports the recipient list", async () => {
    const service = createFakeTeamService({
      sendMessage: async () => ({
        kind: "to_members",
        messageId: "m2",
        recipients: ["beta"],
      }),
    })
    const result = await runTeamSend(service, "run-1", TEAM_LEAD_SENTINEL, { to: "beta", body: "go", delivery: "queue" })
    expect(result.content).toEqual([{ type: "text", text: "Message enqueued to 1 recipient(s): beta (id: m2)." }])
    expect(result.details).toEqual({ kind: "to_members", message_id: "m2", recipients: ["beta"] })
  })

  test("#given a recipient with no execution #when enqueued #then the text says it will not be read", async () => {
    const service = createFakeTeamService({
      sendMessage: async () => ({
        kind: "to_members",
        messageId: "m3",
        recipients: ["beta"],
        notLive: [{ member: "beta", status: "completed", residency_state: "disposed", state: "disposed" }],
      }),
    })
    const result = await runTeamSend(service, "run-1", TEAM_LEAD_SENTINEL, { to: "beta", body: "go", delivery: "queue" })
    const text = result.content[0]?.type === "text" ? result.content[0].text : ""
    expect(text).toContain("Message enqueued to 1 recipient(s): beta (id: m3).")
    expect(text).toContain("Stored in beta's inbox. Last known execution state: completed/disposed.")
    expect(text).toContain("delivery and resumed work are unconfirmed. Sending did not restart the task.")
    expect(result.details).toEqual({
      kind: "to_members",
      message_id: "m3",
      recipients: ["beta"],
      not_live: [{ member: "beta", status: "completed", residency_state: "disposed", state: "disposed" }],
    })
  })

  test("#given a suspended recipient #when enqueued #then the text says it waits for revival", async () => {
    const service = createFakeTeamService({
      sendMessage: async () => ({
        kind: "to_members",
        messageId: "m4",
        recipients: ["beta"],
        notLive: [{ member: "beta", status: "running", residency_state: "rpc_detached", state: "suspended" }],
      }),
    })
    const result = await runTeamSend(service, "run-1", TEAM_LEAD_SENTINEL, { to: "beta", body: "go", delivery: "queue" })
    const text = result.content[0]?.type === "text" ? result.content[0].text : ""
    expect(text).toContain("Last known execution state: running/rpc_detached.")
    expect(text).toContain("must be successfully resumed before it can process the message")
  })

  test("#given a recipient backpressure error #when send runs #then it surfaces recipient_backpressure", async () => {
    const service = createFakeTeamService({
      sendMessage: async () => {
        throw new NamedError("RecipientBackpressureError", "recipient inbox full (backpressure)")
      },
    })
    const result = await runTeamSend(service, "run-1", TEAM_LEAD_SENTINEL, { to: "beta", body: "x", delivery: "queue" })
    expect(result.details.kind).toBe("recipient_backpressure")
  })

  test("#given a non-lead broadcast #when send runs #then it surfaces broadcast_denied", async () => {
    const service = createFakeTeamService({
      sendMessage: async () => {
        throw new NamedError("BroadcastNotPermittedError", "broadcast requires lead role")
      },
    })
    const result = await runTeamSend(service, "run-1", "alpha", { to: "*", body: "x", delivery: "steer" })
    expect(result.details.kind).toBe("broadcast_denied")
  })
})

describe("lead team_send tool", () => {
  test("#given the factory #when built #then it names the tool team_send under the team_* namespace", () => {
    const tool = createTeamSendTool({ service: createFakeTeamService() })
    expect(tool.name).toBe("team_send")
    expect(tool.parameters).toBe(TeamSendParams)
    expect(tool.description).toContain("AgentSend")
  })

  test("#given TeamSendParams #when inspected #then delivery is required with queue|steer and no default", () => {
    expect(TeamSendParams.required).toContain("delivery")
    const deliveryProp = TeamSendParams.properties.delivery as { anyOf?: Array<{ const?: string }>; default?: unknown }
    expect(deliveryProp.default).toBeUndefined()
    expect(deliveryProp.anyOf?.map((v) => v.const)).toEqual(["queue", "steer"])
  })


  test("#given a lead team_send #when executed #then it writes durable mail from the lead sentinel", async () => {
    const service = createFakeTeamService({
      sendMessage: async () => ({ kind: "to_members", messageId: "msg-lead", recipients: ["beta"] }),
    })
    const tool = createTeamSendTool({ service })

    const result = await tool.execute(
      "call-1",
      { team_run_id: "run-1", to: "beta", message: "please report", delivery: "queue", summary: "report" },
      undefined,
      undefined,
      {} as never,
    )

    expect(result.details).toEqual({ kind: "to_members", message_id: "msg-lead", recipients: ["beta"] })
    expect(service.calls[0]).toMatchObject({
      method: "sendMessage",
      args: ["run-1", { from: TEAM_LEAD_SENTINEL, to: "beta", body: "please report", delivery: "queue", summary: "report" }],
    })
  })
})

describe("member-routed team messaging", () => {
  test("#given a member targeting a non-member #when send runs #then it surfaces invalid_recipient", async () => {
    const service = createFakeTeamService({
      sendMessage: async () => {
        throw new NamedError("InvalidRecipientError", "unknown or inactive team recipient: ghost")
      },
    })
    const result = await runTeamSend(service, "run-2", "alpha", { to: "ghost", body: "x", delivery: "queue" })
    expect(result.details).toMatchObject({ kind: "invalid_recipient", to: "ghost" })
  })

  test("#given a cold >100k member #when team_send runs without allowCold #then it surfaces cold_context and forwards allowCold on retry", async () => {
    const service = createFakeTeamService({
      sendMessage: async (_runId, input) => {
        if (input.allowCold !== true) {
          throw new TeamColdCacheError("team_send", [
            { member: "beta", cacheState: "cold", contextTokens: 145_000 },
          ])
        }
        return { kind: "to_members", messageId: "msg-2", recipients: ["beta"] }
      },
    })
    const tool = createTeamSendTool({ service })

    const blocked = await tool.execute(
      "call-cold-1",
      { team_run_id: "run-1", to: "beta", message: "status?", delivery: "queue" },
      undefined,
      undefined,
      {} as never,
    )
    expect(blocked.details).toMatchObject({
      kind: "cold_context",
      to: "beta",
      members: [{ member: "beta", cache_state: "cold", context_tokens: 145_000 }],
    })
    const blockedText = blocked.content[0]?.type === "text" ? blocked.content[0].text : ""
    expect(blockedText).toContain("Nothing was sent.")
    expect(blockedText).toContain("allowCold: true")

    const allowed = await tool.execute(
      "call-cold-2",
      { team_run_id: "run-1", to: "beta", message: "status?", delivery: "queue", allowCold: true },
      undefined,
      undefined,
      {} as never,
    )
    expect(allowed.details).toMatchObject({ kind: "to_members", message_id: "msg-2", recipients: ["beta"] })
    expect(service.calls[1]).toMatchObject({
      method: "sendMessage",
      args: ["run-1", { from: TEAM_LEAD_SENTINEL, to: "beta", body: "status?", delivery: "queue", allowCold: true }],
    })
  })
})
