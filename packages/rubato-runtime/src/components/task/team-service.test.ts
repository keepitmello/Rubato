import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, test } from "bun:test"
import { loadRubatoConfig } from "@rubato/config-core"
import { createRuntimeState, transitionRuntimeState } from "@rubato/team-core/team-state-store"
import {
  COLD_SEND_TOKENS,
  createTaskRecordStore,
  liveMemberNames,
  normalizeSenpiTeamSpec,
  resolveMemberExtensionEntryPath,
  resolveStateDir,
  resolveTeamMemberInboxDir,
  resolveTeamRuntimeDirs,
  TeamColdCacheError,
  teamStorageBaseDir,
  toTeamCoreConfig,
  type ManagedChildHandle,
  type ManagedRunner,
  type ManagedStartSpec,
  type RunnerOutcome,
} from "@rubato/task"

import { FakeExtensionAPI } from "../../../test-support/fake-extension-api"
import { composeTaskEngine } from "./engine"
import { createTeamService } from "./team-service"
import { PRODUCT_MODEL_ORDER } from "@rubato/model-core"
import { createTeamServiceTestModelRegistry } from "./team-service-test-model-registry"

const MEMBER_TASK_ID = "st_00000001"
const MESSAGE_ID = "77777777-7777-4777-8777-777777777777"
// 테스트용 모델 registry 는 현재 xai 피커 행을 등록한다. 값은 제품 카탈로그가 소유한다.
const TEST_MODEL = `xai/${PRODUCT_MODEL_ORDER.xai[0]}`
const TEST_MODELS = { has: (model: string) => model === TEST_MODEL, list: () => [TEST_MODEL] }
const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function activeTeamHarness(sessionId?: string) {
  const cwd = mkdtempSync(join(tmpdir(), "rubato-runtime-team-service-"))
  tempRoots.push(cwd)
  const pi = new FakeExtensionAPI()
  const rubatoConfig = loadRubatoConfig({ cwd }).config
  const engine = composeTaskEngine({ pi, rubatoConfig, cwd, sharedParentTools: () => [] })
  if (sessionId !== undefined) {
    engine.runtime.captureFrom({ sessionManager: { getSessionId: () => sessionId } })
  }
  const stateDir = {
    project_dir: cwd,
    ...(engine.settings.state_dir !== undefined ? { task: { state_dir: engine.settings.state_dir } } : {}),
  }
  const config = toTeamCoreConfig(engine.settings, teamStorageBaseDir(stateDir))
  const spec = normalizeSenpiTeamSpec(
    { members: [{ name: "beta", kind: "owner", model: TEST_MODEL, prompt: "work" }] },
    "squad",
  )
  const creating = await createRuntimeState(spec, "lead-session", "project", config)
  const runtimeState = await transitionRuntimeState(
    creating.teamRunId,
    (state) => ({
      ...state,
      status: "active",
      members: state.members.map((member) => ({ ...member, status: "running" })),
    }),
    config,
  )
  const service = createTeamService({
    manager: engine.manager,
    destruction: engine.lifecycle,
    runtime: engine.runtime,
    settings: engine.settings,
    rubatoConfig,
    models: TEST_MODELS,
    cwd,
    newMessageId: () => MESSAGE_ID,
  })
  return { runtimeState, service, stateDir }
}

function extensionOrderHarness(beforeStart?: (spec: ManagedStartSpec) => Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), "rubato-runtime-team-service-extensions-"))
  tempRoots.push(cwd)
  mkdirSync(join(cwd, ".rubato"), { recursive: true })
  writeFileSync(join(cwd, ".rubato", "rubato.json"), "{}\n")
  const started: ManagedStartSpec[] = []
  const runner: ManagedRunner = {
    start: async (spec) => {
      started.push(spec)
      await beforeStart?.(spec)
      return fakeManagedHandle(spec)
    },
  }
  const rubatoConfig = loadRubatoConfig({ cwd }).config
  const engine = composeTaskEngine({
    pi: new FakeExtensionAPI(),
    rubatoConfig,
    cwd,
    sharedParentTools: () => [],
    runnerFactories: { inProcess: () => runner, process: () => runner },
  })
  const modelRegistry = createTeamServiceTestModelRegistry()
  engine.runtime.captureFrom({
    modelRegistry,
    sessionManager: { getSessionId: () => "lead-session" },
  })
  const service = createTeamService({
    manager: engine.manager,
    destruction: engine.lifecycle,
    runtime: engine.runtime,
    settings: engine.settings,
    rubatoConfig,
    models: TEST_MODELS,
    cwd,
  })
  const store = createTaskRecordStore({ project_dir: cwd, task: { state_dir: engine.stateDir } })
  return { service, started, engine, store }
}

function fakeManagedHandle(spec: ManagedStartSpec): ManagedChildHandle {
  return {
    task_id: spec.taskId,
    pid: undefined,
    sessionId: undefined,
    steer: () => Promise.resolve(),
    followUp: () => Promise.resolve(),
    abort: () => Promise.resolve(),
    subscribe: () => () => undefined,
    waitForOutcome: () => new Promise<RunnerOutcome>(() => undefined),
    lastAssistantText: () => undefined,
    dispose: () => Promise.resolve(),
  }
}

describe("createTeamService model validation", () => {
  test("#given one unavailable model in a multi-member team #when validated #then zero members start", async () => {
    const { service, started } = extensionOrderHarness()

    await expect(
      service.createTeam({
        inlineSpec: {
          name: "atomic-validation",
          members: [
            { name: "alpha", kind: "owner", model: TEST_MODEL, prompt: "work" },
            { name: "beta", kind: "owner", model: "missing/model", prompt: "work" },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" })
    expect(started).toEqual([])
  })
})

describe("createTeamService member recovery", () => {
  test("real manager keeps the peer identity across repeated replacements without execution-name collisions", async () => {
    const { service, started, engine, store } = extensionOrderHarness()
    const created = await service.createTeam({
      inlineSpec: { name: "recovery", members: [{ name: "beta", kind: "verifier", model: TEST_MODEL, prompt: "Verify." }] },
    })
    const teamRunId = created.runtimeState.teamRunId
    const oldId = created.memberTaskIds.beta!
    store.mutate(oldId, (record) => ({ ...record, status: "error", error_message: "auth unavailable" }))
    const input = { teamRunId, member: "beta", expectedTaskId: oldId, model: TEST_MODEL, prompt: "Recheck evidence.md revision B." }
    await expect(service.replaceMember({ ...input, model: "missing/model" })).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" })
    expect(started).toHaveLength(1)
    expect(engine.manager.get(oldId)?.residency_state).toBe("resident")
    const first = await service.replaceMember(input)
    expect(engine.manager.get(oldId)?.residency_state).toBe("disposed")
    expect(started.at(-1)?.memberEnv?.RUBATO_TASK_MEMBER).toBe(`${teamRunId}::beta`)
    expect(started.at(-1)?.memberEnv?.RUBATO_PI_ROLE).toBe("verifier")
    await expect(service.replaceMember(input)).rejects.toMatchObject({ code: "stale_member" })
    store.mutate(first.member.taskId, (record) => ({ ...record, status: "error" }))
    const second = await service.replaceMember({ ...input, expectedTaskId: first.member.taskId })
    expect(new Set(started.map((spec) => spec.taskId)).size).toBe(3)
    expect(engine.manager.get(second.member.taskId)?.name).not.toBe(engine.manager.get(first.member.taskId)?.name)
    await service.deleteTeam({ teamRunId, force: true })
    expect(engine.manager.get(second.member.taskId)?.status).toBe("cancelled")
  })

  test("shutdown requested during launch waits for publication and stops the replacement, not the stale attempt", async () => {
    let blockReplacement = false
    let entered!: () => void
    let release!: () => void
    const launching = new Promise<void>((resolve) => { entered = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { service, engine, store } = extensionOrderHarness(async () => {
      if (blockReplacement) { entered(); await gate }
    })
    const created = await service.createTeam({
      inlineSpec: { name: "recovery-shutdown", members: [{ name: "beta", kind: "verifier", model: TEST_MODEL, prompt: "Verify." }] },
    })
    const teamRunId = created.runtimeState.teamRunId
    const oldId = created.memberTaskIds.beta!
    store.mutate(oldId, (record) => ({ ...record, status: "error" }))
    blockReplacement = true
    const replacing = service.replaceMember({
      teamRunId, member: "beta", expectedTaskId: oldId, model: TEST_MODEL, prompt: "Recheck evidence.md revision B.",
    })
    await launching
    const shuttingDown = service.requestShutdown(teamRunId, "beta")
    release()
    const replacement = await replacing
    await shuttingDown
    await service.approveShutdown(teamRunId, "beta")
    expect(engine.manager.get(replacement.member.taskId)?.status).toBe("cancelled")
    expect(engine.manager.get(oldId)?.status).toBe("error")
    await service.deleteTeam({ teamRunId, force: true })
  })
})

describe("createTeamService roster changes", () => {
  test("add, message, and remove an idle member on the real manager", async () => {
    const { service, started, engine, store } = extensionOrderHarness()
    const created = await service.createTeam({
      inlineSpec: { name: "roster", members: [{ name: "alpha", kind: "owner", model: TEST_MODEL, prompt: "Build." }] },
    })
    const teamRunId = created.runtimeState.teamRunId
    await expect(service.addMember({ teamRunId, name: "beta", kind: "verifier", model: "missing/model", prompt: "Verify." }))
      .rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" })
    expect(started).toHaveLength(1)
    const added = await service.addMember({ teamRunId, name: "beta", kind: "verifier", model: TEST_MODEL, prompt: "Verify." })
    expect(started.at(-1)?.memberEnv?.RUBATO_TASK_MEMBER).toBe(`${teamRunId}::beta`)
    expect(await service.sendMessage(teamRunId, { from: "lead", to: "beta", body: "start" }))
      .toMatchObject({ kind: "to_members", recipients: ["beta"] })

    // An idle resident member: a bare cancel is a noop for it, so removal must tear it down.
    store.mutate(added.member.taskId, (record) => ({ ...record, status: "completed" }))
    await service.requestShutdown(teamRunId, "beta")
    await service.approveShutdown(teamRunId, "beta")
    expect(engine.manager.get(added.member.taskId)?.residency_state).toBe("disposed")
    await expect(service.sendMessage(teamRunId, { from: "lead", to: "beta", body: "again" })).rejects.toThrow("unknown or inactive")
    await service.deleteTeam({ teamRunId, force: true })
  })
})

describe("createTeamService lead messaging", () => {
  test("#given a mapped recipient task #when the lead sends #then the correlation event is persisted on the recipient task", async () => {
    // given
    const { runtimeState, service, stateDir } = await activeTeamHarness()
    const runtimeDir = resolveTeamRuntimeDirs(stateDir, runtimeState.teamRunId).runtimeDir
    writeFileSync(
      join(runtimeDir, "senpi-task-members.json"),
      `${JSON.stringify({ beta: MEMBER_TASK_ID }, null, 2)}\n`,
      "utf8",
    )

    // when
    await service.sendMessage(runtimeState.teamRunId, { from: "lead", to: "beta", body: "continue" })

    // then
    const store = createTaskRecordStore(stateDir)
    const eventLog = readFileSync(join(store.stateDir, "logs", `${MEMBER_TASK_ID}.jsonl`), "utf8")
    expect(eventLog).toBe(`${JSON.stringify({
      type: "team_message_sent",
      payload: { message_id: MESSAGE_ID, from: "lead", to: "beta", kind: "message" },
    })}\n`)
  })

  test("#given an active runtime member without a sidecar entry #when the lead sends #then delivery succeeds without a correlation event", async () => {
    // given
    const { runtimeState, service, stateDir } = await activeTeamHarness()

    // when
    const result = await service.sendMessage(
      runtimeState.teamRunId,
      { from: "lead", to: "beta", body: "continue" },
    )

    // then
    expect(result).toEqual({ kind: "to_members", messageId: MESSAGE_ID, recipients: ["beta"] })
    expect(existsSync(join(resolveTeamMemberInboxDir(stateDir, runtimeState.teamRunId, "beta"), `${MESSAGE_ID}.json`))).toBe(true)
    expect(existsSync(join(createTaskRecordStore(stateDir).stateDir, "logs", `${MEMBER_TASK_ID}.jsonl`))).toBe(false)
  })

  test("#given main and provider extensions #when a team member starts #then member tools load before inherited extensions", async () => {
    // given
    const originalArgv = process.argv
    process.argv = ["node", "senpi", "-e", "/tmp/rubato.js", "--extension", "/tmp/mock-provider.ts"]
    try {
      const { service, started } = extensionOrderHarness()

      // when
      await service.createTeam({
        inlineSpec: {
          name: "extension-order",
          members: [{ name: "beta", kind: "verifier", model: TEST_MODEL, prompt: "work" }],
        },
      })

      // then
      expect(started[0]?.extensions).toEqual([
        resolveMemberExtensionEntryPath(),
        "/tmp/rubato.js",
        "/tmp/mock-provider.ts",
      ])
      expect(started[0]?.memberEnv?.RUBATO_PI_ROLE).toBe("verifier")
    } finally {
      process.argv = originalArgv
    }
  })
})

describe("createTeamService named-team lookup", () => {
  test("#given an unknown team_name with declared teams #when createTeam runs #then the error lists the declared teams", async () => {
    // given
    const cwd = mkdtempSync(join(tmpdir(), "rubato-runtime-team-named-"))
    tempRoots.push(cwd)
    mkdirSync(join(cwd, ".rubato"), { recursive: true })
    writeFileSync(join(cwd, ".rubato", "rubato.json"), `${JSON.stringify({
      teams: {
        "declared-a": { members: [{ name: "alpha", kind: "owner", model: TEST_MODEL, prompt: "work" }] },
        "declared-b": { members: [{ name: "beta", kind: "verifier", model: TEST_MODEL, prompt: "work" }] },
      },
    })}\n`)
    const pi = new FakeExtensionAPI()
    const rubatoConfig = loadRubatoConfig({ cwd }).config
    const engine = composeTaskEngine({ pi, rubatoConfig, cwd, sharedParentTools: () => [] })
    engine.runtime.captureFrom({ sessionManager: { getSessionId: () => "lead-session" } })
    const service = createTeamService({
      manager: engine.manager,
      destruction: engine.lifecycle,
      runtime: engine.runtime,
      settings: engine.settings,
      rubatoConfig,
      models: TEST_MODELS,
      cwd,
    })

    // when / then
    await expect(service.createTeam({ teamName: "missing-team" })).rejects.toThrow(/missing-team[\s\S]*declared-a[\s\S]*declared-b/)
  })
})

describe("createTeamService ownership guard", () => {
  test("#given a team owned by another session #when scoped service methods are called #then they reject with an ownership error", async () => {
    // given: the runtime state lead is 'lead-session' but the current session is a stranger
    const { runtimeState, service } = await activeTeamHarness("other-session")

    // when / then: every scoped surface rejects instead of answering with misleading data
    await expect(service.listTasks(runtimeState.teamRunId, {})).rejects.toThrow("is not owned by the current session")
    await expect(service.getTask(runtimeState.teamRunId, "1")).rejects.toThrow("is not owned by the current session")
    await expect(
      service.createTask(runtimeState.teamRunId, { subject: "s", description: "d", status: "pending" }),
    ).rejects.toThrow("is not owned by the current session")
    await expect(
      service.updateTask({ teamRunId: runtimeState.teamRunId, taskId: "1", status: "completed" }),
    ).rejects.toThrow("is not owned by the current session")
    await expect(
      service.sendMessage(runtimeState.teamRunId, { from: "lead", to: "beta", body: "x" }),
    ).rejects.toThrow("is not owned by the current session")
    await expect(service.status(runtimeState.teamRunId)).rejects.toThrow("is not owned by the current session")
    await expect(service.deleteTeam({ teamRunId: runtimeState.teamRunId })).rejects.toThrow("is not owned by the current session")
    await expect(service.requestShutdown(runtimeState.teamRunId, "beta")).rejects.toThrow("is not owned by the current session")
    await expect(service.approveShutdown(runtimeState.teamRunId, "beta")).rejects.toThrow("is not owned by the current session")
    await expect(service.rejectShutdown(runtimeState.teamRunId, "beta", "keep going")).rejects.toThrow("is not owned by the current session")
  })

  test("#given the owning session #when scoped service methods are called #then they proceed", async () => {
    // given
    const { runtimeState, service } = await activeTeamHarness("lead-session")

    // when
    const tasks = await service.listTasks(runtimeState.teamRunId, {})

    // then
    expect(tasks).toEqual([])
  })
})

describe("createTeamService cold-cache guard and completed-member shutdown", () => {
  function writeColdAnthropicSession(stateDir: { project_dir: string }, taskId: string, sentAtMs: number, tokens = COLD_SEND_TOKENS + 60_000) {
    const dir = join(resolveStateDir(stateDir), "children", taskId, "sessions", taskId)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, "2026-04-19T00-00-00.jsonl"),
      `${JSON.stringify({
        type: "message",
        timestamp: new Date(sentAtMs).toISOString(),
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          stopReason: "stop",
          usage: { input: 1000, cacheRead: tokens - 1000, cacheWrite: 0, totalTokens: tokens },
          timing: { sentAt: sentAtMs },
        },
      })}\n`,
    )
  }

  async function liveMemberServiceHarness() {
    const cwd = mkdtempSync(join(tmpdir(), "rubato-runtime-team-cold-"))
    tempRoots.push(cwd)
    const pi = new FakeExtensionAPI()
    const rubatoConfig = loadRubatoConfig({ cwd }).config
    const handles = new Map<
      string,
      {
        steerCalls: string[]
        followUpCalls: string[]
        destroyed: boolean
        settle: (o: RunnerOutcome) => void
      }
    >()
    const runner: ManagedRunner = {
      start: async (spec) => {
        let resolveOutcome!: (o: RunnerOutcome) => void
        const outcomePromise = new Promise<RunnerOutcome>((resolve) => { resolveOutcome = resolve })
        const rec = {
          steerCalls: [] as string[],
          followUpCalls: [] as string[],
          destroyed: false,
          settle: (o: RunnerOutcome) => resolveOutcome(o),
        }
        handles.set(spec.taskId, rec)
        const handle: ManagedChildHandle = {
          task_id: spec.taskId,
          pid: undefined,
          sessionId: `sess-${spec.taskId}`,
          steer: async (text) => { rec.steerCalls.push(text) },
          followUp: async (text) => { rec.followUpCalls.push(text) },
          abort: async () => {},
          subscribe: () => () => undefined,
          waitForOutcome: () => outcomePromise,
          lastAssistantText: () => undefined,
          dispose: async () => { rec.destroyed = true },
        }
        return handle
      },
    }
    const engine = composeTaskEngine({
      pi,
      rubatoConfig,
      cwd,
      sharedParentTools: () => [],
      runnerFactories: { inProcess: () => runner, process: () => runner },
    })
    const modelRegistry = createTeamServiceTestModelRegistry()
    engine.runtime.captureFrom({ sessionManager: { getSessionId: () => "lead-session" }, modelRegistry })
    const stateDir = { project_dir: cwd }
    const config = toTeamCoreConfig(engine.settings, teamStorageBaseDir(stateDir))
    const spec = normalizeSenpiTeamSpec(
      { members: [{ name: "beta", kind: "owner", model: TEST_MODEL, prompt: "work" }] },
      "squad",
    )
    const creating = await createRuntimeState(spec, "lead-session", "project", config)
    const runtimeState = await transitionRuntimeState(
      creating.teamRunId,
      (state) => ({
        ...state,
        status: "active",
        // Deliberately stale "running" status to verify requestShutdown refreshes live status first.
        members: state.members.map((member) => ({ ...member, status: "running" })),
      }),
      config,
    )
    const started = await engine.manager.start({
      name: "beta",
      prompt: "work",
      model: TEST_MODEL,
      cwd,
      depth: 1,
      parent_session_id: "lead-session",
      root_session_id: "lead-session",
      execution_mode: "in-process",
      run_in_background: true,
    })
    if (started.kind !== "started") throw new Error("expected started")
    const runtimeDir = resolveTeamRuntimeDirs(stateDir, runtimeState.teamRunId).runtimeDir
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(join(runtimeDir, "senpi-task-members.json"), `${JSON.stringify({ beta: started.task_id })}\n`)

    const service = createTeamService({
      manager: engine.manager,
      destruction: engine.lifecycle,
      runtime: engine.runtime,
      settings: engine.settings,
      rubatoConfig,
      models: TEST_MODELS,
      cwd,
      newMessageId: () => MESSAGE_ID,
    })
    return {
      cwd,
      stateDir,
      config,
      engine,
      service,
      teamRunId: runtimeState.teamRunId,
      taskId: started.task_id,
      handle: handles.get(started.task_id)!,
    }
  }

  test("#given a completed idle-resident member with a cold >100k cache and stale RuntimeState #when requestShutdown then approveShutdown runs #then it is removed without waking", async () => {
    const h = await liveMemberServiceHarness()
    const settled = h.engine.manager.waitFor(h.taskId)
    h.handle.settle({ status: "completed", finalResponse: "done" })
    await settled
    writeColdAnthropicSession(h.stateDir, h.taskId, Date.now() - 95 * 60_000)

    const requested = await h.service.requestShutdown(h.teamRunId, "beta")
    expect(requested.members.find((m) => m.name === "beta")?.status).toBe("completed")
    expect(h.handle.followUpCalls).toEqual([])
    expect(h.handle.steerCalls).toEqual([])

    const approved = await h.service.approveShutdown(h.teamRunId, "beta")
    expect(approved.members.find((m) => m.name === "beta")?.status).toBe("completed")
    expect(liveMemberNames(approved)).toEqual([])
    expect(h.handle.followUpCalls).toEqual([])
    expect(h.handle.steerCalls).toEqual([])
    expect(h.handle.destroyed).toBe(true)
  })

  test("#given a completed member with a cold >100k cache #when sendMessage runs #then it blocks without writing inbox until allowCold: true", async () => {
    const h = await liveMemberServiceHarness()
    const settled = h.engine.manager.waitFor(h.taskId)
    h.handle.settle({ status: "completed", finalResponse: "done" })
    await settled
    writeColdAnthropicSession(h.stateDir, h.taskId, Date.now() - 95 * 60_000)

    await expect(
      h.service.sendMessage(h.teamRunId, { from: "lead", to: "beta", body: "follow up", delivery: "queue" }),
    ).rejects.toBeInstanceOf(TeamColdCacheError)

    const inboxDir = resolveTeamMemberInboxDir(h.stateDir, h.teamRunId, "beta")
    expect(existsSync(join(inboxDir, `${MESSAGE_ID}.json`))).toBe(false)

    const sent = await h.service.sendMessage(h.teamRunId, {
      from: "lead",
      to: "beta",
      body: "follow up",
      delivery: "queue",
      allowCold: true,
    })
    expect(sent.kind).toBe("to_members")
    expect(existsSync(join(inboxDir, `${MESSAGE_ID}.json`))).toBe(true)
  })

  test("#given an interrupted (idle) member with a cold >100k cache #when requestShutdown runs #then it blocks until allowCold: true", async () => {
    const h = await liveMemberServiceHarness()
    const settled = h.engine.manager.waitFor(h.taskId)
    await h.engine.manager.interruptTask(h.taskId)
    h.handle.settle({ status: "cancelled" })
    await settled
    writeColdAnthropicSession(h.stateDir, h.taskId, Date.now() - 95 * 60_000)

    await expect(h.service.requestShutdown(h.teamRunId, "beta")).rejects.toBeInstanceOf(TeamColdCacheError)
    expect(h.handle.followUpCalls).toEqual([])
    expect(h.handle.steerCalls).toEqual([])

    const requested = await h.service.requestShutdown(h.teamRunId, "beta", { allowCold: true })
    expect(requested.shutdownRequests).toHaveLength(1)
    expect(h.handle.followUpCalls).toHaveLength(1)
  })

  test("#given lead team-service board operations #when createTask, claim, in_progress, and same-status metadata patch run #then metadata persists and merges across readback", async () => {
    const h = await liveMemberServiceHarness()
    const created = await h.service.createTask(h.teamRunId, {
      subject: "Verify board metadata",
      description: "Lead creates a task with intent metadata",
      status: "pending",
      metadata: { intent_ref: "intent/high-ceiling/intent.md#rev-1" },
    })
    expect(created.metadata).toEqual({ intent_ref: "intent/high-ceiling/intent.md#rev-1" })

    const claimed = await h.service.updateTask({
      teamRunId: h.teamRunId,
      taskId: created.id,
      status: "claimed",
      owner: "beta",
      metadata: { claimed_note: "owner accepted" },
    })
    expect(claimed.metadata).toEqual({
      intent_ref: "intent/high-ceiling/intent.md#rev-1",
      claimed_note: "owner accepted",
    })

    const inProgress = await h.service.updateTask({
      teamRunId: h.teamRunId,
      taskId: created.id,
      status: "in_progress",
      owner: "beta",
      metadata: { stage: "running" },
    })
    expect(inProgress.status).toBe("in_progress")

    const patched = await h.service.updateTask({
      teamRunId: h.teamRunId,
      taskId: created.id,
      status: "in_progress",
      owner: "beta",
      metadata: { evidence: "checks/board.md" },
    })
    expect(patched.metadata).toEqual({
      intent_ref: "intent/high-ceiling/intent.md#rev-1",
      claimed_note: "owner accepted",
      stage: "running",
      evidence: "checks/board.md",
    })

    const readBack = await h.service.getTask(h.teamRunId, created.id)
    expect(readBack.metadata).toEqual(patched.metadata)
  })

  test("#given a suspended running team member #when lead sends team_send via createTeamService #then reviveSuspendedTask runs and clears notLive", async () => {
    const h = await liveMemberServiceHarness()
    // Park the member as running/rpc_detached to simulate a deferred post-restart member.
    h.engine.store.mutate(h.taskId, (fresh) => ({
      ...fresh,
      status: "running",
      residency_state: "rpc_detached",
    }))
    const revivedCalls: Array<{ parentSessionId: string; taskId: string }> = []
    const serviceWithRevive = createTeamService({
      manager: h.engine.manager,
      destruction: h.engine.lifecycle,
      reviveSuspendedTask: async (parentSessionId, taskId) => {
        revivedCalls.push({ parentSessionId, taskId })
        h.engine.store.mutate(taskId, (fresh) => ({
          ...fresh,
          residency_state: "resident",
          host_pid: process.pid,
        }))
        return { task_id: taskId, kind: "resumed", reason: "respawned and reattached" }
      },
      runtime: h.engine.runtime,
      settings: h.engine.settings,
      rubatoConfig: h.engine.rubatoConfig,
      models: TEST_MODELS,
      cwd: h.stateDir.project_dir,
    })

    const sent = await serviceWithRevive.sendMessage(h.teamRunId, {
      from: "lead",
      to: "beta",
      body: "resume and reattach watch",
      delivery: "steer",
    })

    expect(revivedCalls).toEqual([{ parentSessionId: "lead-session", taskId: h.taskId }])
    expect(sent.kind).toBe("to_members")
    if (sent.kind === "to_members") {
      expect(sent.notLive).toBeUndefined()
    }
  })
})
