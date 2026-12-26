import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "bun:test"

import type { PersistedTaskEvent } from "../../store"
import { taskSettings } from "../__fixtures__/runtime-fakes"
import { TeamColdCacheError } from "../cold-cache-guard"
import { writeMemberTaskMap } from "../member-map"
import { toTeamCoreConfig } from "../runtime-config"
import { ensureTeamRuntimeDirs, resolveTeamMemberInboxDir, resolveTeamRuntimeDirs, teamStorageBaseDir } from "../storage"
import { cleanupMessagingTmp, stateDirConfig, tempProjectDir } from "./__fixtures__/messaging-fakes"
import { sendTeamMessage } from "./send"
import type { MemberTaskMap, MessagingEngineDeps, NotLiveRecipient } from "./types"

const TEAM_RUN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"

type AppendedEvent = {
  readonly taskId: string
  readonly event: PersistedTaskEvent
}

afterEach(() => {
  cleanupMessagingTmp()
})

async function setup(memberMap: MemberTaskMap) {
  const stateDir = stateDirConfig(tempProjectDir())
  const config = toTeamCoreConfig(taskSettings(), teamStorageBaseDir(stateDir))
  await ensureTeamRuntimeDirs(stateDir, TEAM_RUN_ID, Object.keys(memberMap))
  const runtimeDir = resolveTeamRuntimeDirs(stateDir, TEAM_RUN_ID).runtimeDir
  await writeMemberTaskMap(runtimeDir, memberMap)
  return { stateDir, config }
}

function deps(
  stateDir: ReturnType<typeof stateDirConfig>,
  config: ReturnType<typeof toTeamCoreConfig>,
  memberMap: MemberTaskMap,
  options: Pick<MessagingEngineDeps, "appendEvent" | "newMessageId" | "inspectMember"> = {},
): MessagingEngineDeps {
  return {
    teamRunId: TEAM_RUN_ID,
    stateDir,
    config,
    activeMembers: Object.keys(memberMap),
    ...options,
  }
}

function unreadPath(stateDir: ReturnType<typeof stateDirConfig>, recipient: string, messageId: string): string {
  return join(resolveTeamMemberInboxDir(stateDir, TEAM_RUN_ID, recipient), `${messageId}.json`)}

describe("sendTeamMessage recipient guidance", () => {
  test("#given an unknown recipient #when the lead sends #then the error names the team members and valid forms", async () => {
    // given
    const memberMap = { alpha: "st_alpha", beta: "st_beta" }
    const { stateDir, config } = await setup(memberMap)

    // when / then
    await expect(
      sendTeamMessage({ from: "lead", to: "ghost", body: "hello" }, deps(stateDir, config, memberMap)),
    ).rejects.toThrow(/ghost[\s\S]*alpha[\s\S]*beta/)
  })

  test("#given an unknown recipient #when the lead sends #then the stable InvalidRecipientError name survives for the tool-layer mapping", async () => {
    // given
    const memberMap = { alpha: "st_alpha" }
    const { stateDir, config } = await setup(memberMap)

    // when
    let caught: unknown
    try {
      await sendTeamMessage({ from: "lead", to: "ghost", body: "hello" }, deps(stateDir, config, memberMap))
    } catch (error) {
      caught = error
    }

    // then
    expect(caught).toBeInstanceOf(Error)
    if (caught instanceof Error) expect(caught.name).toBe("InvalidRecipientError")
  })
})

function processedPath(stateDir: ReturnType<typeof stateDirConfig>, recipient: string, messageId: string): string {
  return join(resolveTeamMemberInboxDir(stateDir, TEAM_RUN_ID, recipient), "processed", `${messageId}.json`)
}

function unreadFiles(stateDir: ReturnType<typeof stateDirConfig>, recipient: string): string[] {
  return readdirSync(resolveTeamMemberInboxDir(stateDir, TEAM_RUN_ID, recipient))
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
}

describe("sendTeamMessage pull-only delivery", () => {
  test("#given a member recipient w2send #when a member sends #then one unread file is written and the send returns enqueued", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a", beta: "st_b" }
    const { stateDir, config } = await setup(map)
    const messageId = "11111111-1111-4111-8111-111111111111"

    // when
    const result = await sendTeamMessage(
      { from: "alpha", to: "beta", body: "ping" },
      deps(stateDir, config, map, { newMessageId: () => messageId }),
    )

    // then
    expect(result).toEqual({ kind: "to_members", messageId, recipients: ["beta"] })
    expect(unreadFiles(stateDir, "beta")).toEqual([`${messageId}.json`])
    expect(existsSync(processedPath(stateDir, "beta", messageId))).toBe(false)
  })

  test("#given the lead sentinel w2send #when a member sends #then the lead inbox receives an unread file", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a" }
    const { stateDir, config } = await setup(map)
    const messageId = "22222222-2222-4222-8222-222222222222"

    // when
    const result = await sendTeamMessage(
      { from: "alpha", to: "lead", body: "need a call" },
      deps(stateDir, config, map, { newMessageId: () => messageId }),
    )

    // then
    expect(result).toEqual({ kind: "to_lead", messageId })
    expect(unreadFiles(stateDir, "lead")).toEqual([`${messageId}.json`])
    expect(existsSync(processedPath(stateDir, "lead", messageId))).toBe(false)
  })

  test("#given three active members w2send #when the lead broadcasts #then every recipient inbox stays unread", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a", beta: "st_b", gamma: "st_g" }
    const { stateDir, config } = await setup(map)
    const messageId = "33333333-3333-4333-8333-333333333333"
    const appended: AppendedEvent[] = []

    // when
    const result = await sendTeamMessage(
      { from: "lead", to: "*", body: "all-hands" },
      deps(stateDir, config, map, {
        newMessageId: () => messageId,
        appendEvent: (taskId, event) => appended.push({ taskId, event }),
      }),
    )

    // then
    expect(result).toEqual({ kind: "to_members", messageId, recipients: ["alpha", "beta", "gamma"] })
    for (const member of ["alpha", "beta", "gamma"]) {
      expect(existsSync(unreadPath(stateDir, member, messageId))).toBe(true)
      expect(existsSync(processedPath(stateDir, member, messageId))).toBe(false)
    }
    expect(appended.map(({ taskId }) => taskId)).toEqual(["st_a", "st_b", "st_g"])
  })

  test("#given a member task mapping w2send #when the member sends #then team_message_sent is anchored to the sender record", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a", beta: "st_b" }
    const { stateDir, config } = await setup(map)
    const messageId = "44444444-4444-4444-8444-444444444444"
    const appended: AppendedEvent[] = []

    // when
    await sendTeamMessage(
      { from: "alpha", to: "beta", body: "status" },
      deps(stateDir, config, map, {
        newMessageId: () => messageId,
        appendEvent: (taskId, event) => appended.push({ taskId, event }),
      }),
    )

    // then
    expect(appended).toEqual([
      {
        taskId: "st_a",
        event: {
          type: "team_message_sent",
          payload: { message_id: messageId, from: "alpha", to: "beta", kind: "message" },
        },
      },
    ])
  })

  test("#given no appendEvent dependency w2send #when the lead sends #then enqueue still succeeds", async () => {
    // given
    const map: MemberTaskMap = { beta: "st_b" }
    const { stateDir, config } = await setup(map)
    const messageId = "55555555-5555-4555-8555-555555555555"

    // when
    const result = await sendTeamMessage(
      { from: "lead", to: "beta", body: "continue" },
      deps(stateDir, config, map, { newMessageId: () => messageId }),
    )

    // then
    expect(result).toEqual({ kind: "to_members", messageId, recipients: ["beta"] })
  })

  test("#given a full recipient inbox w2send #when a member sends #then RecipientBackpressureError still surfaces", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a", beta: "st_b" }
    const { stateDir, config } = await setup(map)
    const constrained = { ...config, recipient_unread_max_bytes: 1 }

    // when
    const attempt = sendTeamMessage(
      { from: "alpha", to: "beta", body: "x" },
      deps(stateDir, constrained, map, { newMessageId: () => "66666666-6666-4666-8666-666666666666" }),
    )

    // then
    expect(attempt).rejects.toMatchObject({ name: "RecipientBackpressureError" })
  })
})

describe("sendTeamMessage execution honesty", () => {
  const messageId = "33333333-3333-4333-8333-333333333333"

  test("#given a resident waiting member #when the lead sends #then the result carries no not-live entry", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a" }
    const { stateDir, config } = await setup(map)

    // when
    const result = await sendTeamMessage(
      { from: "lead", to: "alpha", body: "go" },
      deps(stateDir, config, map, {
        newMessageId: () => messageId,
        inspectMember: () => ({ status: "completed", residency_state: "resident" }),
      }),
    )

    // then
    expect(result).toEqual({ kind: "to_members", messageId, recipients: ["alpha"] })
  })

  test("#given a disposed member and a suspended member #when the lead broadcasts #then each is reported by state", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a", beta: "st_b", gamma: "st_g" }
    const { stateDir, config } = await setup(map)
    const views = {
      st_a: { status: "completed", residency_state: "disposed" },
      st_b: { status: "running", residency_state: "rpc_detached" },
      st_g: { status: "running", residency_state: "resident" },
    } as const

    // when
    const result = await sendTeamMessage(
      { from: "lead", to: "*", body: "status?" },
      deps(stateDir, config, map, {
        newMessageId: () => messageId,
        inspectMember: (taskId) => views[taskId as keyof typeof views],
      }),
    )

    // then
    expect(result.kind).toBe("to_members")
    if (result.kind !== "to_members") return
    expect([...result.recipients].sort()).toEqual(["alpha", "beta", "gamma"])
    const expected: NotLiveRecipient[] = [
      { member: "alpha", status: "completed", residency_state: "disposed", state: "disposed" },
      { member: "beta", status: "running", residency_state: "rpc_detached", state: "suspended" },
    ]
    expect([...(result.notLive ?? [])].sort((a, b) => a.member.localeCompare(b.member))).toEqual(expected)
    // The inbox still accepted every message: honesty is added to the result, not subtracted from delivery.
    expect(unreadFiles(stateDir, "alpha")).toEqual([`${messageId}.json`])
  })

  test("#given a cancelled member whose residency is still suspended #when the lead sends #then the stop wins over revival wording", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a" }
    const { stateDir, config } = await setup(map)

    // when
    const result = await sendTeamMessage(
      { from: "lead", to: "alpha", body: "go" },
      deps(stateDir, config, map, {
        newMessageId: () => messageId,
        inspectMember: () => ({ status: "cancelled", residency_state: "rpc_detached" }),
      }),
    )

    // then
    expect(result.kind === "to_members" && result.notLive?.[0]?.state).toBe("disposed")
  })

  test("#given a killed resident member #when the lead sends #then it is reported as disposed", async () => {
    // given
    const map: MemberTaskMap = { alpha: "st_a" }
    const { stateDir, config } = await setup(map)

    // when
    const result = await sendTeamMessage(
      { from: "lead", to: "alpha", body: "go" },
      deps(stateDir, config, map, {
        newMessageId: () => messageId,
        inspectMember: () => ({ status: "running", residency_state: "resident", killed: true }),
      }),
    )

    // then
    expect(result.kind === "to_members" && result.notLive?.[0]?.state).toBe("disposed")
  })
})

describe("sendTeamMessage cold-cache guard", () => {
  function unreadFiles(stateDir: ReturnType<typeof stateDirConfig>, recipient: string): string[] {
    const dir = resolveTeamMemberInboxDir(stateDir, TEAM_RUN_ID, recipient)
    return existsSync(dir) ? readdirSync(dir) : []
  }

  test("#given a cold >100k member #when lead sends without allowCold #then TeamColdCacheError is thrown and nothing is written to inbox", async () => {
    const memberMap = { alpha: "st_a", beta: "st_b" }
    const { stateDir, config } = await setup(memberMap)
    let rejected: unknown
    try {
      await sendTeamMessage(
        { from: "lead", to: "alpha", body: "wake up", delivery: "queue" },
        {
          ...deps(stateDir, config, memberMap),
          inspectColdCache: (member) =>
            member === "alpha" ? { member: "alpha", taskId: "st_a", cacheState: "cold", contextTokens: 150_000 } : undefined,
        },
      )
    } catch (error) {
      rejected = error
    }

    expect(rejected).toBeInstanceOf(TeamColdCacheError)
    expect(unreadFiles(stateDir, "alpha")).toEqual([])
  })

  test("#given a cold >100k member #when lead sends with allowCold: true #then the message is enqueued", async () => {
    const memberMap = { alpha: "st_a" }
    const { stateDir, config } = await setup(memberMap)

    const result = await sendTeamMessage(
      { from: "lead", to: "alpha", body: "wake up", delivery: "queue", allowCold: true },
      {
        ...deps(stateDir, config, memberMap),
        inspectColdCache: () => ({ member: "alpha", taskId: "st_a", cacheState: "cold", contextTokens: 150_000 }),
      },
    )

    expect(result.kind).toBe("to_members")
    expect(unreadFiles(stateDir, "alpha")).toHaveLength(1)
  })

  test("#given a broadcast with one cold member and one warm member #when lead sends without allowCold #then nothing is written to any inbox", async () => {
    const memberMap = { alpha: "st_a", beta: "st_b" }
    const { stateDir, config } = await setup(memberMap)

    let rejected: unknown
    try {
      await sendTeamMessage(
        { from: "lead", to: "*", body: "all hands", delivery: "queue" },
        {
          ...deps(stateDir, config, memberMap),
          inspectColdCache: (member) =>
            member === "beta" ? { member: "beta", taskId: "st_b", cacheState: "cold", contextTokens: 180_000 } : undefined,
        },
      )
    } catch (error) {
      rejected = error
    }

    expect(rejected).toBeInstanceOf(TeamColdCacheError)
    expect((rejected as TeamColdCacheError).members.map((m) => m.member)).toEqual(["beta"])
    expect(unreadFiles(stateDir, "alpha")).toEqual([])
    expect(unreadFiles(stateDir, "beta")).toEqual([])
  })

  test("#given a message to lead #when sent #then cold-cache inspection is not invoked", async () => {
    const { stateDir, config } = await setup({ alpha: "st_a" })
    let inspected = false

    const result = await sendTeamMessage(
      { from: "alpha", to: "lead", body: "done", delivery: "queue" },
      {
        ...deps(stateDir, config, { alpha: "st_a" }),
        inspectColdCache: () => {
          inspected = true
          return { member: "lead", cacheState: "cold", contextTokens: 200_000 }
        },
      },
    )

    expect(result.kind).toBe("to_lead")
    expect(inspected).toBe(false)
  })
})

describe("sendTeamMessage suspended member auto-revival", () => {
  test("#given a running rpc_detached team member #when lead sends with reviveSuspendedMember #then it wakes the member and clears notLive", async () => {
    const memberMap = { "neon-fresh": "st_01a2ac8a" }
    const { stateDir, config } = await setup(memberMap)
    let residency: "rpc_detached" | "resident" = "rpc_detached"
    const revivedIds: string[] = []

    const result = await sendTeamMessage(
      { from: "lead", to: "neon-fresh", body: "re-attach monitor", delivery: "steer" },
      {
        ...deps(stateDir, config, memberMap),
        inspectMember: () => ({ status: "running", residency_state: residency }),
        reviveSuspendedMember: async (taskId) => {
          revivedIds.push(taskId)
          residency = "resident"
        },
      },
    )

    expect(revivedIds).toEqual(["st_01a2ac8a"])
    expect(result.kind).toBe("to_members")
    if (result.kind === "to_members") {
      expect(result.notLive).toBeUndefined()
    }
    expect(unreadFiles(stateDir, "neon-fresh")).toHaveLength(1)
  })

  test("#given a killed or cancelled member #when lead sends with reviveSuspendedMember #then revival is never attempted and disposed state is reported", async () => {
    const memberMap = { alpha: "st_a" }
    const { stateDir, config } = await setup(memberMap)
    const revivedIds: string[] = []

    const result = await sendTeamMessage(
      { from: "lead", to: "alpha", body: "hello", delivery: "queue" },
      {
        ...deps(stateDir, config, memberMap),
        inspectMember: () => ({ status: "cancelled", residency_state: "rpc_detached", killed: true }),
        reviveSuspendedMember: async (taskId) => {
          revivedIds.push(taskId)
        },
      },
    )

    expect(revivedIds).toEqual([])
    expect(result.kind).toBe("to_members")
    if (result.kind === "to_members") {
      expect(result.notLive).toEqual([
        { member: "alpha", status: "cancelled", residency_state: "rpc_detached", state: "disposed" },
      ])
    }
  })

  test("#given a suspended member whose revival fails #when lead sends #then mail stays durable and suspended status is honestly reported", async () => {
    const memberMap = { alpha: "st_a" }
    const { stateDir, config } = await setup(memberMap)

    const result = await sendTeamMessage(
      { from: "lead", to: "alpha", body: "hello", delivery: "steer" },
      {
        ...deps(stateDir, config, memberMap),
        inspectMember: () => ({ status: "running", residency_state: "rpc_detached" }),
        reviveSuspendedMember: async () => {
          throw new Error("transient failure")
        },
      },
    )

    expect(result.kind).toBe("to_members")
    if (result.kind === "to_members") {
      expect(result.notLive).toEqual([
        { member: "alpha", status: "running", residency_state: "rpc_detached", state: "suspended" },
      ])
    }
    expect(unreadFiles(stateDir, "alpha")).toHaveLength(1)
  })
})
