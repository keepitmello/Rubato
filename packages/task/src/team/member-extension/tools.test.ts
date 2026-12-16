import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, test } from "bun:test"
import { TeamModeConfigSchema, type TeamModeConfig } from "@rubato/team-core/config"
import { listUnreadMessages } from "@rubato/team-core/team-mailbox"

import type { PersistedTaskEvent } from "../../store"
import { MemberExtensionConfigError, parseMemberExtensionEnv } from "./index"
import { MemberTaskSendParams, createMemberTaskSendTool, runMemberTaskSend } from "./tools"

const TEAM_RUN_ID = "66666666-6666-4666-8666-666666666666"
const roots: string[] = []

type Harness = {
  readonly config: TeamModeConfig
  readonly events: PersistedTaskEvent[]
}

function createHarness(): Harness {
  const root = mkdtempSync(join(tmpdir(), "senpi-member-tools-"))
  roots.push(root)
  const baseDir = join(root, "teams")
  const sessionDir = join(root, "sessions")
  mkdirSync(sessionDir, { recursive: true })
  return {
    config: TeamModeConfigSchema.parse({ base_dir: baseDir }),
    events: [],
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("member extension tools", () => {
  test("#given the factory #when built #then it names the tool team_send", () => {
    const harness = createHarness()
    const tool = createMemberTaskSendTool({
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      taskId: "st_00000001",
      config: harness.config,
      members: ["alice", "bob"],
    })
    expect(tool.name).toBe("team_send")
    expect(MemberTaskSendParams.required).toContain("delivery")
    const deliveryProp = MemberTaskSendParams.properties.delivery as { anyOf?: Array<{ const?: string }>; default?: unknown }
    expect(deliveryProp.default).toBeUndefined()
    expect(deliveryProp.anyOf?.map((v) => v.const)).toEqual(["queue", "steer"])
  })

  test("#given member and lead recipients #when team_send runs #then each durable inbox receives its unchanged message", async () => {
    // given
    const harness = createHarness()
    const ids = [
      "99999999-9999-4999-8999-999999999999",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    ]
    const deps = {
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      taskId: "st_00000001",
      config: harness.config,
      members: ["alice", "bob"],
      appendEvent: (_taskId: string, event: PersistedTaskEvent) => harness.events.push(event),
      newMessageId: () => ids.shift() ?? "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      now: () => 1,
    }

    // when
    const memberResult = await runMemberTaskSend(deps, { to: "bob", message: "member note", delivery: "queue" })
    const leadResult = await runMemberTaskSend(deps, { to: "lead", message: "lead note", delivery: "steer" })

    // then
    expect(memberResult.details).toEqual({ kind: "team_message", message_id: "99999999-9999-4999-8999-999999999999", to: "bob" })
    expect(leadResult.details).toEqual({ kind: "team_message", message_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", to: "lead" })
    const bobUnread = await listUnreadMessages(TEAM_RUN_ID, "bob", harness.config)
    const leadUnread = await listUnreadMessages(TEAM_RUN_ID, "lead", harness.config)
    expect(bobUnread.map((entry) => ({ body: entry.body, delivery: entry.delivery }))).toEqual([{ body: "member note", delivery: "queue" }])
    expect(leadUnread.map((entry) => ({ body: entry.body, delivery: entry.delivery }))).toEqual([{ body: "lead note", delivery: "steer" }])
    expect(harness.events.map((event) => event.type)).toEqual(["team_message_sent", "team_message_sent"])
  })

  test("#given an unknown recipient #when team_send runs #then it rejects without writing mail", async () => {
    // given
    const harness = createHarness()
    const deps = {
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      taskId: "st_00000001",
      config: harness.config,
      members: ["alice", "bob"],
    }

    // when / then
    await expect(runMemberTaskSend(deps, { to: "nobody", message: "nope", delivery: "queue" })).rejects.toThrow("Unknown team recipient")
  })

  test("#given an unknown recipient #when team_send runs #then the error lists the valid recipients", async () => {
    // given
    const harness = createHarness()
    const deps = {
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      taskId: "st_00000001" as const,
      config: harness.config,
      members: ["alice", "bob"],
    }

    // when
    let caught: unknown
    try {
      await runMemberTaskSend(deps, { to: "ghost", message: "hello", delivery: "queue" })
    } catch (error) {
      caught = error
    }

    // then
    const message = String(caught)
    expect(message).toContain("ghost")
    expect(message).toContain("alice")
    expect(message).toContain("bob")
    expect(message).toContain("lead")
  })

  test("#given malformed member identity env #when parsed #then typed configuration errors reject malformed values", () => {
    // given
    const baseEnv: NodeJS.ProcessEnv = {
      SENPI_TASK_MEMBER: `${TEAM_RUN_ID}::alice`,
      RUBATO_TASK_MEMBER_TASK_ID: "st_00000001",
      RUBATO_TASK_TEAM_CONFIG: JSON.stringify({
        stateDir: "/tmp/state",
        base_dir: "/tmp/state/teams",
        members: ["alice", "bob"],
      }),
      SENPI_CODING_AGENT_SESSION_DIR: "/tmp/state/sessions/st_00000001/",
    }

    // when / then
    expect(parseMemberExtensionEnv(baseEnv).memberName).toBe("alice")
    for (const identity of ["", "alice", `${TEAM_RUN_ID}::`, `::alice`, `${TEAM_RUN_ID}::alice::extra`]) {
      expect(() => parseMemberExtensionEnv({ ...baseEnv, SENPI_TASK_MEMBER: identity })).toThrow(MemberExtensionConfigError)
    }
    expect(() => parseMemberExtensionEnv({ ...baseEnv, RUBATO_TASK_MEMBER_TASK_ID: "st_bad" })).toThrow(MemberExtensionConfigError)
  })

  test("#given a cold >100k peer #when member team_send runs without allowCold #then warns without writing inbox and allows retry with allowCold: true", async () => {
    const harness = createHarness()
    const deps = {
      teamRunId: TEAM_RUN_ID,
      memberName: "alice",
      taskId: "st_00000001",
      config: harness.config,
      members: ["alice", "bob"],
      inspectColdCache: (recipient: string) =>
        recipient === "bob" ? { member: "bob", taskId: "st_00000002", cacheState: "cold" as const, contextTokens: 140_000 } : undefined,
      appendEvent: (_taskId: string, event: PersistedTaskEvent) => harness.events.push(event),
    }

    const blocked = await runMemberTaskSend(deps, { to: "bob", message: "ping", delivery: "queue" })
    expect(blocked.details).toMatchObject({
      kind: "cold_context",
      to: "bob",
      cache_state: "cold",
      context_tokens: 140_000,
    })
    expect(await listUnreadMessages(TEAM_RUN_ID, "bob", harness.config)).toEqual([])
    expect(harness.events).toHaveLength(0)

    const allowed = await runMemberTaskSend(deps, { to: "bob", message: "ping", delivery: "queue", allowCold: true })
    expect(allowed.details.kind).toBe("team_message")
    expect(await listUnreadMessages(TEAM_RUN_ID, "bob", harness.config)).toHaveLength(1)
    expect(harness.events).toHaveLength(1)
  })
})
