import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, test } from "bun:test"
import { TeamModeConfigSchema } from "@rubato/team-core/config"
import { createRuntimeState } from "@rubato/team-core/team-state-store"

import { Value } from "typebox/value"
import { runTeamTaskCreate, runTeamTaskUpdate, runTeamTaskGet, TeamTaskCreateParams, TeamTaskUpdateParams } from "../../tools/team/tasks"
import { createMemberBoardService, type ParsedMemberExtensionEnv } from "./index"

const STATE_LESS_TEAM_RUN_ID = "55555555-5555-4555-8555-555555555555"
const OTHER_TEAM_RUN_ID = "66666666-6666-4666-8666-666666666666"
const TEAM_NAME = "pi-1-0"
const OTHER_TEAM_NAME = "memory-english-2"
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

type GuardFixture = {
  readonly parsed: ParsedMemberExtensionEnv
}

/**
 * Builds a member board whose own run is the only team on disk. The team name lives in the run's own
 * state.json, the same file the runtime writes, so these cases exercise the real lookup — not a stub.
 */
async function createGuardFixture(withState: boolean): Promise<GuardFixture> {
  const root = mkdtempSync(join(tmpdir(), "senpi-member-board-guard-"))
  roots.push(root)
  const stateDir = join(root, "state")
  const sessionDir = join(root, "sessions")
  const baseDir = join(stateDir, "teams")
  const config = { ...TeamModeConfigSchema.parse({ base_dir: baseDir }), base_dir: baseDir }
  let teamRunId = STATE_LESS_TEAM_RUN_ID
  if (withState) {
    const runtimeState = await createRuntimeState({
      version: 1,
      name: TEAM_NAME,
      createdAt: 1,
      members: [{ kind: "owner", name: "alice", model: "test/model", prompt: "work", backendType: "in-process", isActive: true }],
    }, undefined, "user", config)
    teamRunId = runtimeState.teamRunId
  }
  return {
    parsed: {
      teamRunId,
      memberName: "alice",
      taskId: "st_00000001",
      stateDir,
      sessionDir,
      config,
      members: ["alice"],
    },
  }
}

describe("member board team guard", () => {
  test("board tools persist and merge metadata without bypassing ownership", async () => {
    const { parsed } = await createGuardFixture(true)
    const service = createMemberBoardService(parsed)
    const input = { team_run_id: parsed.teamRunId, subject: "s", description: "d", metadata: { intent_ref: "rev1" } }
    expect(Value.Check(TeamTaskCreateParams, input)).toBe(true)
    expect(Value.Check(TeamTaskCreateParams, { ...input, metadata: [] })).toBe(false)
    const created = await runTeamTaskCreate(service, input)
    const ref = { team_run_id: parsed.teamRunId, task_id: created.details.task.id }
    const claim = { ...ref, status: "claimed" as const, metadata: { evidence: ["result"] } }
    expect(Value.Check(TeamTaskUpdateParams, claim)).toBe(true)
    expect(Value.Check(TeamTaskUpdateParams, { ...claim, metadata: "text" })).toBe(false)
    expect((await runTeamTaskUpdate(service, claim)).details.kind).toBe("updated")
    // A claim reserves the work. Record a handoff while it is still claimed, not started.
    expect((await runTeamTaskUpdate(service, { ...claim, metadata: { handoff: "ready" } })).details)
      .toMatchObject({ kind: "updated", task: { status: "claimed", metadata: { ...input.metadata, ...claim.metadata, handoff: "ready" } } })
    expect((await runTeamTaskUpdate(service, { ...claim, owner: "bob" })).details.kind).toBe("already_claimed")
    await runTeamTaskUpdate(service, { ...ref, status: "in_progress" })
    const patch = { ...ref, status: "in_progress" as const, metadata: { reason: "review" } }
    expect((await runTeamTaskUpdate(service, patch)).details.kind).toBe("updated")
    expect((await runTeamTaskUpdate(service, { ...patch, owner: "bob", metadata: { reason: "other" } })).details.kind).toBe("cross_owner")
    const read = await runTeamTaskGet(service, ref)
    expect(read.details).toMatchObject({ task: { metadata: { ...input.metadata, ...claim.metadata, ...patch.metadata } } })
    expect(read.content[0]).toMatchObject({ text: expect.stringContaining("rev1") })
  })

  test("#given the member's own run id #when it uses the board #then the task is created", async () => {
    const { parsed } = await createGuardFixture(true)
    const service = createMemberBoardService(parsed)

    const task = await service.createTask(parsed.teamRunId, { subject: "s", description: "d", status: "pending" })

    expect(task.subject).toBe("s")
    expect(await service.listTasks(parsed.teamRunId)).toHaveLength(1)
  })

  test("#given the member's own team name #when it uses the board #then the task is created", async () => {
    const { parsed } = await createGuardFixture(true)
    const service = createMemberBoardService(parsed)

    const task = await service.createTask(TEAM_NAME, { subject: "s", description: "d", status: "pending" })

    expect(task.subject).toBe("s")
    expect(await service.listTasks(TEAM_NAME)).toHaveLength(1)
  })

  test("#given another team's run id #when it uses the board #then it is refused with this member's run id", async () => {
    const { parsed } = await createGuardFixture(true)
    const service = createMemberBoardService(parsed)

    const caught = await service.createTask(OTHER_TEAM_RUN_ID, { subject: "s", description: "d", status: "pending" })
      .then(() => undefined, (error: unknown) => error)

    expect(caught).toBeInstanceOf(Error)
    expect(String(caught)).toContain(OTHER_TEAM_RUN_ID)
    expect(String(caught)).toContain(parsed.teamRunId)
    expect(String(caught)).toContain(TEAM_NAME)
    expect(await service.listTasks(parsed.teamRunId)).toHaveLength(0)
  })

  test("#given another team's name #when it uses the board #then it is refused with this member's run id", async () => {
    const { parsed } = await createGuardFixture(true)
    const service = createMemberBoardService(parsed)

    const caught = await service.listTasks(OTHER_TEAM_NAME).then(() => undefined, (error: unknown) => error)

    expect(caught).toBeInstanceOf(Error)
    expect(String(caught)).toContain(OTHER_TEAM_NAME)
    expect(String(caught)).toContain(parsed.teamRunId)
    expect(String(caught)).toContain(TEAM_NAME)
  })

  test("#given no readable team state #when it uses the board #then the run id still works and a foreign value names the run id", async () => {
    const { parsed } = await createGuardFixture(false)
    const service = createMemberBoardService(parsed)

    expect((await service.createTask(parsed.teamRunId, { subject: "s", description: "d", status: "pending" })).subject).toBe("s")
    const caught = await service.getTask(OTHER_TEAM_NAME, "1").then(() => undefined, (error: unknown) => error)

    expect(caught).toBeInstanceOf(Error)
    expect(String(caught)).toContain(OTHER_TEAM_NAME)
    expect(String(caught)).toContain(parsed.teamRunId)
  })
})
