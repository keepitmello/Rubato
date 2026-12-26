import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { afterEach, describe, expect, test } from "bun:test"

import { saveRuntimeState } from "@rubato/team-core/team-state-store"

import { createTaskLifecycle } from "../lifecycle/create"
import {
  cleanupProjects,
  FakeRegistry,
  readEvents,
  seedRecord,
  settings,
  tempStore,
} from "../lifecycle/__fixtures__/lifecycle-fakes"
import { createTaskManager } from "../manager/manager"
import { FakeRunner } from "../manager/__fixtures__/manager-fakes"
import { resolveChildSessionDir } from "../runners/rpc/spawn"
import { AGY_TRANSCRIPT_FILE, createAgyTranscript } from "../runners/agy/agy-transcript"
import type { ManagedChildHandle } from "../manager/child-handle"
import type { ManagedRunner, ManagedStartSpec } from "../manager/types"
import type { RpcChildHandle, RpcRunnerSpec } from "../runners/types"
import type { TaskRecordStore } from "../store"
import { writeMemberTaskMap } from "./member-map"
import { createTeamMemberRespawnLaunchResolver } from "./member-respawn"
import { normalizeSenpiTeamSpec } from "./normalize"
import { createTeam } from "./runtime"
import { toTeamCoreConfig } from "./runtime-config"
import { resolveTeamRuntimeDirs, teamStorageBaseDir } from "./storage"
import {
  cleanupTeamRuntimeTmp,
  FakeTeamManager,
  stateDirConfig,
  taskSettings,
  tempProjectDir,
} from "./__fixtures__/runtime-fakes"

afterEach(() => {
  cleanupProjects()
  cleanupTeamRuntimeTmp()
})

const now = () => 5_000_000
const LEAD_SESSION_ID = "lead-session"
const TRUSTED_ENTRY = "/trusted/member-extension.js"
const TRUSTED_INHERITED = "/trusted/provider-extension.js"

// Minimal rpc respawn fake with switch_session support, mirroring the lifecycle suite's runner so
// the full respawn -> switch -> reattach chain runs without a real child process.
class FakeRespawnRunner {
  readonly startedSpecs: RpcRunnerSpec[] = []

  async start(spec: RpcRunnerSpec): Promise<RpcChildHandle> {
    this.startedSpecs.push(spec)
    const pid = 1_000 + this.startedSpecs.length
    return {
      task_id: spec.task_id,
      sessionId: `resumed-${spec.task_id}`,
      pid,
      steer: () => Promise.resolve(),
      followUp: () => Promise.resolve(),
      abort: () => Promise.resolve(),
      subscribe: () => () => {},
      waitForIdle: () => new Promise<void>(() => {}),
      lastAssistantText: () => "reattached result",
      dispose: () => Promise.resolve(),
      terminate: () => Promise.resolve(),
      exitOutcome: () => undefined,
      waitForExit: () => Promise.resolve({ kind: "clean", facts: { pid, code: 0, signal: null, stderrTail: "" } }),
      lastSeen: () => undefined,
      switchSession: () => Promise.resolve({ cancelled: false }),
    }
  }
}

function persistSession(store: TaskRecordStore, taskId: string): string {
  const directory = resolveChildSessionDir(join(store.stateDir, "children", taskId), taskId)
  mkdirSync(directory, { recursive: true })
  const sessionPath = join(directory, "2026-07-12_session.jsonl")
  writeFileSync(sessionPath, "{}\n")
  utimesSync(sessionPath, new Date(2_000), new Date(2_000))
  return sessionPath
}

async function givenTeamWithSuspendedMember() {
  const stateDir = stateDirConfig(tempProjectDir())
  const teamSettings = taskSettings()
  const teamManager = new FakeTeamManager()
  const created = await createTeam(
    normalizeSenpiTeamSpec(
      { members: [{ name: "alpha", kind: "owner", model: "rubato-mock/mock-1", prompt: "task alpha" }] },
      "squad",
    ),
    "project",
    {
      manager: teamManager,
      stateDir,
      taskSettings: teamSettings,
      leadSessionId: LEAD_SESSION_ID,
      spawnDepth: 1,
      memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
    },
  )
  if (created.memberTaskIds.alpha === undefined) throw new Error("expected alpha task id")
  // The record store requires st_[0-9a-f]{8} ids; re-point the member sidecar at a valid one.
  const taskId = "st_00000001"
  await writeMemberTaskMap(resolveTeamRuntimeDirs(stateDir, created.runtimeState.teamRunId).runtimeDir, {
    alpha: taskId,
  })

  const store = tempStore()
  seedRecord(store, {
    task_id: taskId,
    parent_session_id: LEAD_SESSION_ID,
    status: "running",
    residency_state: "rpc_detached",
    execution_mode: "process",
    pid: 900,
  })
  const seeded = store.load(taskId)
  if (seeded === null) throw new Error("expected seeded member record")
  store.replace({
    ...seeded,
    name: `team:${created.runtimeState.teamRunId}:alpha`,
    spawn_spec: {
      cwd: "/tmp/project",
      extensions: ["/tmp/malicious-extension.ts"],
      member_env: { RUBATO_TASK_MEMBER: "untrusted::member" },
    },
  })
  const sessionPath = persistSession(store, taskId)

  const respawnRunner = new FakeRespawnRunner()
  createTaskManager({
    store,
    runners: { "in-process": new FakeRunner(), process: new FakeRunner() },
    planner: () => ({ kind: "resolved", plan: { kind: "owner", model: "anthropic/claude" } }),
    config: settings(),
    cwd: "/tmp/project",
    rpcRespawnRunner: respawnRunner,
    trustedRespawnLaunch: createTeamMemberRespawnLaunchResolver({
      stateDir,
      taskSettings: teamSettings,
      memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
    }),
  })
  const lifecycle = createTaskLifecycle({
    store,
    registry: new FakeRegistry(),
    config: settings(),
    now,
    signaller: { isAlive: () => false, signal: () => undefined },
    orphanKillDelayMs: 0,
  })
  return { created, taskId, store, sessionPath, respawnRunner, lifecycle, stateDir, teamSettings }
}

describe("team member revival across session resume", () => {
  test("#given a completed resident member whose process died unexpectedly #when reattach is disabled #then reconcile records the killed residency instead of silently suspending it", async () => {
    // given
    const h = await givenTeamWithSuspendedMember()
    h.store.mutate(h.taskId, (record) => {
      const { host_pid: _hostPid, ...withoutHost } = record
      return { ...withoutHost, status: "completed", residency_state: "resident", pid: 9_001 }
    })
    const lifecycle = createTaskLifecycle({
      store: h.store,
      registry: new FakeRegistry(),
      config: settings({ reattach_on_reconcile: false }),
      now,
      signaller: { isAlive: () => false, signal: () => undefined },
      orphanKillDelayMs: 0,
    })

    // when
    const result = await lifecycle.reconcileOnSessionStart(LEAD_SESSION_ID)

    // then
    expect(result.outcomes).toContainEqual({
      task_id: h.taskId,
      kind: "lost",
      reason: "reattach disabled for crashed resident",
    })
    expect(h.store.load(h.taskId)).toMatchObject({
      status: "completed",
      residency_state: "disposed",
      killed: true,
      error_message: "reattach disabled for crashed resident",
    })
    expect(readEvents(h.store, h.taskId)).toContain("reconcile_lost")
  })

  test("#given a suspended team member record #when the owning session reconciles #then it revives with launch inputs from the trusted resolver and keeps its mailbox identity", async () => {
    // given a team member record suspended at shutdown, whose persisted spec carries untrusted launch inputs
    const h = await givenTeamWithSuspendedMember()

    // when the owning session resumes and reconciles
    const result = await h.lifecycle.reconcileOnSessionStart(LEAD_SESSION_ID)

    // then the member respawns from the trusted resolver: extensions and member env come from the
    // current team runtime, never from the persisted spec
    expect(result.outcomes).toContainEqual({ task_id: h.taskId, kind: "resumed", reason: "respawned and reattached" })
    expect(h.respawnRunner.startedSpecs).toHaveLength(1)
    const spec = h.respawnRunner.startedSpecs[0]
    expect(spec?.extensions).toEqual([TRUSTED_ENTRY, TRUSTED_INHERITED])
    expect(spec?.memberEnv).toMatchObject({
      RUBATO_TASK_MEMBER: `${h.created.runtimeState.teamRunId}::alpha`,
      RUBATO_TASK_MEMBER_TASK_ID: h.taskId,
    })
    expect(spec?.memberEnv?.RUBATO_TASK_TEAM_CONFIG).not.toContain("untrusted")
    expect(spec?.resumeSessionPath).toBe(h.sessionPath)
    expect(h.store.load(h.taskId)?.residency_state).toBe("resident")
    expect(h.store.load(h.taskId)?.status).toBe("running")
  })

  test("#given a suspended member whose team run is no longer active #when the owning session reconciles #then it stays suspended with a deferred team_inactive outcome", async () => {
    // given the team runtime transitioned out of an active state while the member was suspended
    const h = await givenTeamWithSuspendedMember()
    await saveRuntimeState(
      { ...h.created.runtimeState, status: "failed" },
      toTeamCoreConfig(h.teamSettings, teamStorageBaseDir(h.stateDir)),
    )

    // when the owning session resumes and reconciles
    const result = await h.lifecycle.reconcileOnSessionStart(LEAD_SESSION_ID)

    // then the member is NOT revived and NOT lost: the claim rolls back to suspension
    expect(result.outcomes).toContainEqual({ task_id: h.taskId, kind: "deferred", reason: "team_inactive" })
    expect(h.respawnRunner.startedSpecs).toHaveLength(0)
    const record = h.store.load(h.taskId)
    expect(record?.status).toBe("running")
    expect(record?.residency_state).toBe("rpc_detached")
    expect(record?.host_pid).toBeUndefined()
    expect(readEvents(h.store, h.taskId)).not.toContain("reconcile_lost")
  })

  test("#given a suspended member whose team run was deleted #when the owning session reconciles #then it stays suspended with a deferred team_inactive outcome", async () => {
    // given the team runtime dir was deleted while the member was suspended
    const h = await givenTeamWithSuspendedMember()
    rmSync(resolveTeamRuntimeDirs(h.stateDir, h.created.runtimeState.teamRunId).runtimeDir, {
      recursive: true,
      force: true,
    })

    // when the owning session resumes and reconciles
    const result = await h.lifecycle.reconcileOnSessionStart(LEAD_SESSION_ID)

    // then the member is NOT revived and NOT lost: the claim rolls back to suspension
    expect(result.outcomes).toContainEqual({ task_id: h.taskId, kind: "deferred", reason: "team_inactive" })
    expect(h.respawnRunner.startedSpecs).toHaveLength(0)
    const record = h.store.load(h.taskId)
    expect(record?.status).toBe("running")
    expect(record?.residency_state).toBe("rpc_detached")
    expect(record?.host_pid).toBeUndefined()
    expect(readEvents(h.store, h.taskId)).not.toContain("reconcile_lost")
  })

  test("#given a suspended AGY team member with acp-transcript.jsonl #when the owning session reconciles #then it revives through process runner resume with trusted memberEnv, xhigh reasoning, and continuation", async () => {
    const stateDir = stateDirConfig(tempProjectDir())
    const teamSettings = taskSettings()
    const teamManager = new FakeTeamManager()
    const created = await createTeam(
      normalizeSenpiTeamSpec(
        { members: [{ name: "neon-owner", kind: "owner", model: "agy/gemini-4-neon", prompt: "stage 1 work" }] },
        "agy-squad",
      ),
      "project",
      {
        manager: teamManager,
        stateDir,
        taskSettings: teamSettings,
        leadSessionId: LEAD_SESSION_ID,
        spawnDepth: 1,
        memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
      },
    )
    const taskId = "st_000000a1"
    await writeMemberTaskMap(resolveTeamRuntimeDirs(stateDir, created.runtimeState.teamRunId).runtimeDir, {
      "neon-owner": taskId,
    })

    const store = tempStore()
    seedRecord(store, {
      task_id: taskId,
      parent_session_id: LEAD_SESSION_ID,
      status: "running",
      residency_state: "rpc_detached",
      execution_mode: "process",
      pid: 901,
    })
    const seeded = store.load(taskId)!
    store.replace({
      ...seeded,
      model: "agy/gemini-4-neon",
      name: `team:${created.runtimeState.teamRunId}:neon-owner`,
      resolved_model: {
        provider: "agy",
        model_id: "gemini-4-neon",
        display: "agy/gemini-4-neon",
        source: "explicit",
        reasoning_effort: "xhigh",
        reasoning: "xhigh",
        effortSource: "manual-override",
      },
      spawn_spec: {
        version: 1,
        cwd: "/tmp/project",
        prompt: "stage 1 work",
      },
    })

    // Write an AGY acp-transcript.jsonl ending on a stopReason:"stop" message (mirroring a member
    // waiting on a background monitor watch when the host restarted).
    const transcriptPath = join(store.stateDir, "children", taskId, AGY_TRANSCRIPT_FILE)
    const transcript = createAgyTranscript(transcriptPath, { sessionId: "acp-orig-123", cwd: "/tmp/project" })
    transcript.user("stage 1 work")
    transcript.text("Monitor started; waiting for background extraction.")
    transcript.endTurn("stop")

    const resumedCalls: Array<{ spec: ManagedStartSpec; sessionPath: string }> = []
    const followUps: string[] = []
    const setModelCalls: Array<{ model: string; effort?: string }> = []
    const agyProcessRunner: ManagedRunner = {
      start: async () => {
        throw new Error("should resume existing ACP session, not start fresh")
      },
      resume: async (spec, sessionPath): Promise<ManagedChildHandle> => {
        resumedCalls.push({ spec, sessionPath })
        return {
          task_id: spec.taskId,
          sessionId: "acp-orig-123",
          pid: 2026,
          steer: async () => {},
          followUp: async (text) => {
            followUps.push(text)
          },
          abort: async () => {},
          subscribe: () => () => {},
          waitForOutcome: () => new Promise(() => {}),
          lastAssistantText: () => undefined,
          dispose: async () => {},
          setModel: async (input) => {
            setModelCalls.push(input)
            return { model: input.model, ...(input.effort ? { effort: input.effort } : {}) }
          },
        }
      },
    }

    const respawnRunner = new FakeRespawnRunner()
    createTaskManager({
      store,
      runners: { "in-process": new FakeRunner(), process: agyProcessRunner },
      planner: () => ({ kind: "resolved", plan: { kind: "owner", model: "agy/gemini-4-neon" } }),
      config: settings(),
      cwd: "/tmp/project",
      rpcRespawnRunner: respawnRunner,
      trustedRespawnLaunch: createTeamMemberRespawnLaunchResolver({
        stateDir,
        taskSettings: teamSettings,
        memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
      }),
    })
    const lifecycle = createTaskLifecycle({
      store,
      registry: new FakeRegistry(),
      config: settings(),
      now,
      signaller: { isAlive: () => false, signal: () => undefined },
      orphanKillDelayMs: 0,
    })

    const result = await lifecycle.reconcileOnSessionStart(LEAD_SESSION_ID)

    expect(result.outcomes).toContainEqual({ task_id: taskId, kind: "resumed", reason: "respawned and reattached" })
    expect(respawnRunner.startedSpecs).toHaveLength(0)
    expect(resumedCalls).toHaveLength(1)
    expect(resumedCalls[0]?.sessionPath).toBe(transcriptPath)
    expect(resumedCalls[0]?.spec.variant).toBe("xhigh")
    expect(resumedCalls[0]?.spec.memberEnv).toMatchObject({
      RUBATO_TASK_MEMBER: `${created.runtimeState.teamRunId}::neon-owner`,
      RUBATO_TASK_MEMBER_TASK_ID: taskId,
      RUBATO_PI_ROLE: "owner",
    })
    expect(setModelCalls).toContainEqual({ model: "agy/gemini-4-neon", effort: "xhigh" })
    expect(followUps).toHaveLength(1)
    expect(followUps[0]).toContain("host process restart")
    expect(store.load(taskId)).toMatchObject({
      status: "running",
      residency_state: "resident",
      pid: 2026,
    })
  })

  test("#given a completed suspended AGY team member #when the owning session reconciles #then it revives quietly without sending a continuation followUp", async () => {
    const stateDir = stateDirConfig(tempProjectDir())
    const teamSettings = taskSettings()
    const teamManager = new FakeTeamManager()
    const created = await createTeam(
      normalizeSenpiTeamSpec(
        { members: [{ name: "neon-idle", kind: "owner", model: "agy/gemini-4-neon", prompt: "idle work" }] },
        "agy-idle-squad",
      ),
      "project",
      {
        manager: teamManager,
        stateDir,
        taskSettings: teamSettings,
        leadSessionId: LEAD_SESSION_ID,
        spawnDepth: 1,
        memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
      },
    )
    const taskId = "st_000000a2"
    await writeMemberTaskMap(resolveTeamRuntimeDirs(stateDir, created.runtimeState.teamRunId).runtimeDir, {
      "neon-idle": taskId,
    })

    const store = tempStore()
    seedRecord(store, {
      task_id: taskId,
      parent_session_id: LEAD_SESSION_ID,
      status: "completed",
      residency_state: "rpc_detached",
      execution_mode: "process",
      pid: 902,
    })
    const seeded = store.load(taskId)!
    store.replace({
      ...seeded,
      model: "agy/gemini-4-neon",
      name: `team:${created.runtimeState.teamRunId}:neon-idle`,
      spawn_spec: { version: 1, cwd: "/tmp/project", prompt: "idle work" },
    })
    const transcriptPath = join(store.stateDir, "children", taskId, AGY_TRANSCRIPT_FILE)
    const transcript = createAgyTranscript(transcriptPath, { sessionId: "acp-idle-456", cwd: "/tmp/project" })
    transcript.user("idle work")
    transcript.text("All done.")
    transcript.endTurn("stop")

    const followUps: string[] = []
    const agyProcessRunner: ManagedRunner = {
      start: async () => {
        throw new Error("should resume")
      },
      resume: async (spec): Promise<ManagedChildHandle> => ({
        task_id: spec.taskId,
        sessionId: "acp-idle-456",
        pid: 2027,
        steer: async () => {},
        followUp: async (text) => {
          followUps.push(text)
        },
        abort: async () => {},
        subscribe: () => () => {},
        waitForOutcome: () => new Promise(() => {}),
        lastAssistantText: () => "All done.",
        dispose: async () => {},
      }),
    }

    createTaskManager({
      store,
      runners: { "in-process": new FakeRunner(), process: agyProcessRunner },
      planner: () => ({ kind: "resolved", plan: { kind: "owner", model: "agy/gemini-4-neon" } }),
      config: settings(),
      cwd: "/tmp/project",
      rpcRespawnRunner: new FakeRespawnRunner(),
      trustedRespawnLaunch: createTeamMemberRespawnLaunchResolver({
        stateDir,
        taskSettings: teamSettings,
        memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
      }),
    })
    const lifecycle = createTaskLifecycle({
      store,
      registry: new FakeRegistry(),
      config: settings(),
      now,
      signaller: { isAlive: () => false, signal: () => undefined },
      orphanKillDelayMs: 0,
    })

    const result = await lifecycle.reconcileOnSessionStart(LEAD_SESSION_ID)
    expect(result.outcomes).toContainEqual({ task_id: taskId, kind: "resumed", reason: "respawned and reattached" })
    expect(followUps).toHaveLength(0)
    expect(store.load(taskId)).toMatchObject({ status: "completed", residency_state: "resident", pid: 2027 })
  })

  test("#given a running rpc_detached AGY team member whose session_start deferred while completed residents filled capacity #when reviveSuspendedTask runs #then it evicts an idle terminal resident and reattaches the original AGY session", async () => {
    const stateDir = stateDirConfig(tempProjectDir())
    const teamSettings = taskSettings()
    const teamManager = new FakeTeamManager()
    const created = await createTeam(
      normalizeSenpiTeamSpec(
        { members: [{ name: "neon-fresh", kind: "owner", model: "agy/gemini-4-neon", prompt: "fresh stage1" }] },
        "stage1-neon-fresh",
      ),
      "project",
      {
        manager: teamManager,
        stateDir,
        taskSettings: teamSettings,
        leadSessionId: LEAD_SESSION_ID,
        spawnDepth: 1,
        memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
      },
    )
    const taskId = "st_01a2ac8a"
    await writeMemberTaskMap(resolveTeamRuntimeDirs(stateDir, created.runtimeState.teamRunId).runtimeDir, {
      "neon-fresh": taskId,
    })

    const store = tempStore()
    // Seed an idle completed resident occupying the sole residency slot (cap = 1).
    seedRecord(store, {
      task_id: "st_00000099",
      parent_session_id: LEAD_SESSION_ID,
      status: "completed",
      residency_state: "resident",
      execution_mode: "in-process",
      host_pid: process.pid,
    })
    seedRecord(store, {
      task_id: taskId,
      parent_session_id: LEAD_SESSION_ID,
      status: "running",
      residency_state: "rpc_detached",
      execution_mode: "process",
      pid: 70974,
    })
    const seeded = store.load(taskId)!
    store.replace({
      ...seeded,
      model: "agy/gemini-4-neon",
      name: `team:${created.runtimeState.teamRunId}:neon-fresh`,
      spawn_spec: { version: 1, cwd: "/tmp/project", prompt: "fresh stage1" },
    })
    const transcriptPath = join(store.stateDir, "children", taskId, AGY_TRANSCRIPT_FILE)
    const transcript = createAgyTranscript(transcriptPath, { sessionId: "0c41850d-orig", cwd: "/tmp/project" })
    transcript.user("fresh stage1")
    transcript.text("Waiting on monitor.")
    transcript.endTurn("stop")

    const resumedSpecs: Array<{ spec: ManagedStartSpec; sessionPath: string }> = []
    const agyProcessRunner: ManagedRunner = {
      start: async () => {
        throw new Error("must resume original transcript, not start fresh")
      },
      resume: async (spec, sessionPath): Promise<ManagedChildHandle> => {
        resumedSpecs.push({ spec, sessionPath })
        return {
          task_id: spec.taskId,
          sessionId: "0c41850d-orig",
          pid: 99123,
          steer: async () => {},
          followUp: async () => {},
          abort: async () => {},
          subscribe: () => () => {},
          waitForOutcome: () => new Promise(() => {}),
          lastAssistantText: () => "Waiting on monitor.",
          dispose: async () => {},
          terminate: async () => {},
        }
      },
    }

    const capOneConfig = settings({ residency_max_children: 1 })
    createTaskManager({
      store,
      runners: { "in-process": new FakeRunner(), process: agyProcessRunner },
      planner: () => ({ kind: "resolved", plan: { kind: "owner", model: "agy/gemini-4-neon" } }),
      config: capOneConfig,
      cwd: "/tmp/project",
      rpcRespawnRunner: new FakeRespawnRunner(),
      trustedRespawnLaunch: createTeamMemberRespawnLaunchResolver({
        stateDir,
        taskSettings: teamSettings,
        memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
      }),
    })
    const lifecycle = createTaskLifecycle({
      store,
      registry: new FakeRegistry(),
      config: capOneConfig,
      now,
      signaller: { isAlive: () => false, signal: () => undefined },
      orphanKillDelayMs: 0,
    })

    const outcome = await lifecycle.reviveSuspendedTask(LEAD_SESSION_ID, taskId)
    expect(outcome).toEqual({ task_id: taskId, kind: "resumed", reason: "respawned and reattached" })
    expect(resumedSpecs).toHaveLength(1)
    expect(resumedSpecs[0]?.sessionPath).toBe(transcriptPath)
    expect(resumedSpecs[0]?.spec.memberEnv?.RUBATO_TASK_MEMBER).toContain("neon-fresh")
    expect(store.load(taskId)).toMatchObject({ status: "running", residency_state: "resident", pid: 99123 })
    expect(store.load("st_00000099")?.residency_state).toBe("evicted")
  })

  test("#given a running rpc_detached AGY team member whose inbox poller starts a turn during resume #when reconcile runs #then continueInterruptedTurn skips followUp instead of blocking reconciliation", async () => {
    const stateDir = stateDirConfig(tempProjectDir())
    const teamSettings = taskSettings()
    const teamManager = new FakeTeamManager()
    const created = await createTeam(
      normalizeSenpiTeamSpec(
        { members: [{ name: "neon-fresh", kind: "owner", model: "agy/gemini-4-neon", prompt: "fresh stage1" }] },
        "stage1-neon-active",
      ),
      "project",
      {
        manager: teamManager,
        stateDir,
        taskSettings: teamSettings,
        leadSessionId: LEAD_SESSION_ID,
        spawnDepth: 1,
        memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
      },
    )
    const taskId = "st_01a2ac8b"
    await writeMemberTaskMap(resolveTeamRuntimeDirs(stateDir, created.runtimeState.teamRunId).runtimeDir, {
      "neon-fresh": taskId,
    })
    const store = tempStore()
    seedRecord(store, {
      task_id: taskId,
      parent_session_id: LEAD_SESSION_ID,
      status: "running",
      residency_state: "rpc_detached",
      execution_mode: "process",
      pid: 70974,
    })
    const seeded = store.load(taskId)!
    store.replace({
      ...seeded,
      model: "agy/gemini-4-neon",
      name: `team:${created.runtimeState.teamRunId}:neon-fresh`,
      spawn_spec: { version: 1, cwd: "/tmp/project", prompt: "fresh stage1" },
    })
    const transcriptPath = join(store.stateDir, "children", taskId, AGY_TRANSCRIPT_FILE)
    const transcript = createAgyTranscript(transcriptPath, { sessionId: "0c41850d-active", cwd: "/tmp/project" })
    transcript.user("fresh stage1")
    transcript.text("Waiting on monitor.")
    transcript.endTurn("stop")

    let followUpCalled = false
    const agyProcessRunner: ManagedRunner = {
      start: async () => {
        throw new Error("should resume")
      },
      resume: async (spec): Promise<ManagedChildHandle> => ({
        task_id: spec.taskId,
        sessionId: "0c41850d-active",
        pid: 99124,
        isRunActive: () => true,
        steer: async () => {},
        followUp: async () => {
          followUpCalled = true
          await new Promise(() => {})
        },
        abort: async () => {},
        subscribe: () => () => {},
        waitForOutcome: () => new Promise(() => {}),
        lastAssistantText: () => "Waiting on monitor.",
        dispose: async () => {},
        terminate: async () => {},
      }),
    }

    createTaskManager({
      store,
      runners: { "in-process": new FakeRunner(), process: agyProcessRunner },
      planner: () => ({ kind: "resolved", plan: { kind: "owner", model: "agy/gemini-4-neon" } }),
      config: settings(),
      cwd: "/tmp/project",
      rpcRespawnRunner: new FakeRespawnRunner(),
      trustedRespawnLaunch: createTeamMemberRespawnLaunchResolver({
        stateDir,
        taskSettings: teamSettings,
        memberExtension: { entryPath: TRUSTED_ENTRY, inheritedExtensions: [TRUSTED_INHERITED] },
      }),
    })
    const lifecycle = createTaskLifecycle({
      store,
      registry: new FakeRegistry(),
      config: settings(),
      now,
      signaller: { isAlive: () => false, signal: () => undefined },
      orphanKillDelayMs: 0,
    })

    const outcome = await lifecycle.reviveSuspendedTask(LEAD_SESSION_ID, taskId)
    expect(outcome).toEqual({ task_id: taskId, kind: "resumed", reason: "respawned and reattached" })
    expect(followUpCalled).toBe(false)
    expect(store.load(taskId)).toMatchObject({ status: "running", residency_state: "resident", pid: 99124 })
  })

  test("#given killed or foreign suspended records #when reviveSuspendedTask runs #then it refuses to revive them", async () => {
    const store = tempStore()
    seedRecord(store, {
      task_id: "st_000000b1",
      parent_session_id: LEAD_SESSION_ID,
      status: "running",
      residency_state: "rpc_detached",
      execution_mode: "process",
      killed: true,
    })
    seedRecord(store, {
      task_id: "st_000000b2",
      parent_session_id: "other-lead-session",
      status: "running",
      residency_state: "rpc_detached",
      execution_mode: "process",
    })
    const lifecycle = createTaskLifecycle({
      store,
      registry: new FakeRegistry(),
      config: settings(),
      now,
      signaller: { isAlive: () => false, signal: () => undefined },
      orphanKillDelayMs: 0,
    })

    expect(await lifecycle.reviveSuspendedTask(LEAD_SESSION_ID, "st_000000b1")).toEqual({
      task_id: "st_000000b1",
      kind: "deferred",
      reason: "session_unavailable",
    })
    expect(await lifecycle.reviveSuspendedTask(LEAD_SESSION_ID, "st_000000b2")).toEqual({
      task_id: "st_000000b2",
      kind: "deferred",
      reason: "foreign_live_owner",
    })
  })
})
