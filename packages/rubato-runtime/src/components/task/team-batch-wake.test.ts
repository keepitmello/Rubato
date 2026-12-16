import { afterEach, expect, test } from "bun:test"
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TeamModeConfigSchema } from "@rubato/team-core/config"
import { ackMessages, listUnreadMessages, sendMessage } from "@rubato/team-core/team-mailbox"
import { createRuntimeState, listActiveTeams, transitionRuntimeState } from "@rubato/team-core/team-state-store"
import { TeamSpecSchema } from "@rubato/team-core/types"
import {
  createTaskRecord,
  createTaskRecordStore,
  createTeamTask,
  resolveTeamRuntimeDirs,
  teamStorageBaseDir,
} from "@rubato/task"
import { writeMemberTaskMap } from "../../../../task/src/team/member-map"
import { IdleInjectionCoordinator } from "../../extension/idle-injection-coordinator"
import type { TaskEngine } from "./engine"
import { createLeadPollerLifecycle } from "./lead-poller-lifecycle"
import { createRuntimeTeamBatchWake } from "./team-batch-wake"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "rubato-team-batch-runtime-"))
  roots.push(root)
  const stateDir = { project_dir: root }
  const config = TeamModeConfigSchema.parse({ base_dir: teamStorageBaseDir(stateDir) })
  const spec = TeamSpecSchema.parse({
    name: "batch-recovery",
    members: [
      { name: "owner", kind: "owner", model: "xai/grok-4.7", prompt: "fixture" },
      { name: "verifier", kind: "verifier", model: "xai/grok-4.7", prompt: "fixture" },
    ],
  })
  const state = await createRuntimeState(spec, "lead-session", "project", config)
  const teamRunId = state.teamRunId
  await transitionRuntimeState(teamRunId, (current) => ({ ...current, status: "active" }), config)
  const runtimeDir = resolveTeamRuntimeDirs(stateDir, teamRunId).runtimeDir
  const map = { owner: "st_00000001", verifier: "st_00000002" }
  await writeMemberTaskMap(runtimeDir, map)
  const store = createTaskRecordStore(stateDir)
  for (const [name, taskId] of Object.entries(map)) {
    store.save({
      ...createTaskRecord({
        parent_session_id: "lead-session",
        root_session_id: "lead-session",
        depth: 1,
        name: `team:${teamRunId}:${name}`,
        execution_mode: "process",
        model: "xai/grok-4.7",
        notify_on_terminal: true,
      }),
      task_id: taskId,
      status: "completed",
      final_response: `${name} result body`,
    })
    await createTeamTask({ teamRunId, config }, {
      subject: name, description: "fixture assignment", status: "completed", owner: name,
    })
  }
  const sessionFile = join(root, "lead.jsonl")
  const makeWake = (mutate = store.mutate) => {
    // Fresh store, as after a restart; no process-local record cache is the evidence.
    const freshStore = createTaskRecordStore(stateDir)
    const engine = {
      stateDir: freshStore.stateDir,
      store: { ...freshStore, mutate },
      manager: { get: (id: string) => freshStore.load(id) ?? undefined },
    } as unknown as TaskEngine
    return createRuntimeTeamBatchWake({
      engine, stateDir, config,
      sessionId: () => "lead-session",
      listTeams: () => listActiveTeams(config),
    })
  }
  const delivery = () => {
    const sent: string[] = []
    const coordinator = new IdleInjectionCoordinator((message) => {
      sent.push(message.content)
      appendFileSync(sessionFile, `${JSON.stringify({ type: "custom_message", ...message })}\n`)
    }, { scheduleFlush: () => {} })
    const lifecycle = createLeadPollerLifecycle({
      config, coordinator,
      runtime: {
        sessionId: () => "lead-session",
        sessionFile: () => sessionFile,
        parentState: () => ({ kind: "streaming" }),
      },
      listTeams: () => listActiveTeams(config),
      runtimeDir: () => runtimeDir,
      appendTaskEvent: () => {},
      pi: { sendMessage: () => { throw new Error("Expected coordinator delivery") } },
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      scheduleInterval: () => () => {},
    })
    const poller = { pollOnce: () => lifecycle.tick(), shutdown: () => lifecycle.shutdown() }
    return { sent, coordinator, poller }
  }
  return { root, stateDir, config, store, teamRunId, runtimeDir, map, makeWake, delivery }
}

test("a crash before the deferred flush recovers exactly one body-free aggregate", async () => {
  const h = await fixture()
  expect((await h.makeWake().evaluate())[0]?.kind).toBe("delivered")
  const beforeCrash = h.delivery()
  await beforeCrash.poller.pollOnce()
  expect(beforeCrash.coordinator.pendingCount()).toBe(1)
  expect(beforeCrash.sent).toEqual([])
  beforeCrash.poller.shutdown() // Simulate losing the in-memory queue.

  expect((await h.makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "already-woken" })
  const afterCrash = h.delivery()
  await afterCrash.poller.pollOnce()
  afterCrash.coordinator.flushOnIdle()
  await afterCrash.poller.pollOnce() // Persistence acknowledgment.
  expect(afterCrash.sent).toHaveLength(1)
  expect(afterCrash.sent[0]).toContain("Team batch complete")
  expect(afterCrash.sent[0]).not.toContain("owner result body")
  const paths = [...afterCrash.sent[0]!.matchAll(/^result (.+)$/gm)].map((match) => match[1]!)
  expect(paths).toHaveLength(2)
  expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(["owner result body", "verifier result body"])
  afterCrash.poller.shutdown()
  const anotherRestart = h.delivery()
  await anotherRestart.poller.pollOnce()
  anotherRestart.coordinator.flushOnIdle()
  expect(anotherRestart.sent).toEqual([])
})

test("a crash after persistence but before acknowledgment cannot repeat the wake", async () => {
  const h = await fixture()
  await h.makeWake().evaluate()
  const first = h.delivery()
  await first.poller.pollOnce()
  first.coordinator.flushOnIdle() // JSONL written, reservation not acknowledged yet.
  expect(first.sent).toHaveLength(1)
  first.poller.shutdown()
  const restarted = h.delivery()
  await restarted.poller.pollOnce()
  restarted.coordinator.flushOnIdle()
  expect(restarted.sent).toEqual([])
})

test("a crash between durable publication and record stamping reuses the batch message id", async () => {
  const h = await fixture()
  const failed = h.makeWake(() => { throw new Error("crash before mark") })
  expect((await failed.evaluate())[0]?.kind).toBe("failed")
  const first = await listUnreadMessages(h.teamRunId, "lead", h.config)
  expect(first).toHaveLength(1)
  expect((await h.makeWake().evaluate())[0]?.kind).toBe("delivered")
  expect(await listUnreadMessages(h.teamRunId, "lead", h.config)).toEqual(first)

  const delivery = h.delivery()
  await delivery.poller.pollOnce()
  delivery.coordinator.flushOnIdle()
  await delivery.poller.pollOnce()
  // Even if a record marker is lost, the consumed mailbox identity prevents a second wake.
  for (const id of Object.values(h.map)) {
    h.store.mutate(id, (record) => ({
      ...record, notification: { ...record.notification, aggregate_woken_epoch: -1 },
    }))
  }
  await h.makeWake().evaluate()
  expect(await listUnreadMessages(h.teamRunId, "lead", h.config)).toEqual([])
  expect(delivery.sent).toHaveLength(1)
})

test("a resumed batch gets new result paths without changing the first run's files", async () => {
  const h = await fixture()
  await h.makeWake().evaluate()
  const first = (await listUnreadMessages(h.teamRunId, "lead", h.config))[0]!
  const firstPaths = [...first.body.matchAll(/^result (.+)$/gm)].map((match) => match[1]!)
  for (const id of Object.values(h.map)) {
    h.store.mutate(id, (record) => ({
      ...record,
      final_response: "resumed result",
      notification: { ...record.notification, run_epoch: record.notification.run_epoch + 1 },
    }))
  }
  await h.makeWake().evaluate()
  const messages = await listUnreadMessages(h.teamRunId, "lead", h.config)
  expect(messages).toHaveLength(2)
  expect(new Set(messages.map((message) => message.messageId)).size).toBe(2)
  expect(firstPaths.map((path) => readFileSync(path, "utf8"))).toEqual(["owner result body", "verifier result body"])
})

test("an unmapped roster member cannot disappear from all-members completion", async () => {
  const h = await fixture()
  await writeMemberTaskMap(h.runtimeDir, { owner: h.map.owner })
  expect((await h.makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "member-unmapped:verifier" })
  expect(await listUnreadMessages(h.teamRunId, "lead", h.config)).toEqual([])
})

test("a removed member's stopped task does not hold the batch, whatever status approval left it", async () => {
  const h = await fixture()
  h.store.mutate(h.map.verifier, (record) => ({ ...record, status: "error" }))
  expect((await h.makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "member-unfinished:verifier:error" })
  // Approving an errored member keeps its status; only the approved request records the removal.
  await transitionRuntimeState(h.teamRunId, (state) => ({
    ...state,
    members: state.members.map((member) => member.name === "verifier" ? { ...member, status: "errored" } : member),
    shutdownRequests: [{ memberId: "verifier", requesterName: "lead", requestedAt: 1, approvedAt: 2 }],
  }), h.config)
  expect((await h.makeWake().evaluate())[0]).toEqual({ kind: "delivered", teamRunId: h.teamRunId, members: ["owner"] })
})

test("undelivered peer work prevents the aggregate", async () => {
  const h = await fixture()
  await sendMessage({
    version: 1, messageId: crypto.randomUUID(), from: "owner", to: "verifier",
    kind: "message", body: "please recheck", timestamp: Date.now(),
  }, h.teamRunId, h.config, { isLead: false, activeMembers: ["owner", "verifier"] })
  expect((await h.makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "member-has-queued-work:verifier" })
  expect(await listUnreadMessages(h.teamRunId, "lead", h.config)).toEqual([])
})

test("quiescent team with open task on stopped member wakes lead once when the other finishes", async () => {
  const root = mkdtempSync(join(tmpdir(), "rubato-team-batch-quiescent-"))
  roots.push(root)
  const stateDir = { project_dir: root }
  const config = TeamModeConfigSchema.parse({ base_dir: teamStorageBaseDir(stateDir) })
  const spec = TeamSpecSchema.parse({
    name: "quiescent-recovery",
    members: [
      { name: "gateway-owner", kind: "owner", model: "xai/grok-4.7", prompt: "fixture" },
      { name: "ui-owner", kind: "owner", model: "xai/grok-4.7", prompt: "fixture" },
    ],
  })
  const state = await createRuntimeState(spec, "lead-session", "project", config)
  const teamRunId = state.teamRunId
  await transitionRuntimeState(teamRunId, (current) => ({ ...current, status: "active" }), config)
  const runtimeDir = resolveTeamRuntimeDirs(stateDir, teamRunId).runtimeDir
  const map = { "gateway-owner": "st_00000011", "ui-owner": "st_00000012" }
  await writeMemberTaskMap(runtimeDir, map)
  const store = createTaskRecordStore(stateDir)
  // gateway-owner stopped with Task 1 still in_progress; ui-owner is still running on Task 2.
  store.save({
    ...createTaskRecord({
      parent_session_id: "lead-session",
      root_session_id: "lead-session",
      depth: 1,
      name: `team:${teamRunId}:gateway-owner`,
      execution_mode: "process",
      model: "xai/grok-4.7",
      notify_on_terminal: true,
    }),
    task_id: map["gateway-owner"],
    status: "error",
    error_message: "quota exceeded",
  })
  store.save({
    ...createTaskRecord({
      parent_session_id: "lead-session",
      root_session_id: "lead-session",
      depth: 1,
      name: `team:${teamRunId}:ui-owner`,
      execution_mode: "process",
      model: "xai/grok-4.7",
      notify_on_terminal: true,
    }),
    task_id: map["ui-owner"],
    status: "running",
  })
  await createTeamTask({ teamRunId, config }, {
    subject: "Fix gateway auth", description: "task 1", status: "in_progress", owner: "gateway-owner",
  })
  await createTeamTask({ teamRunId, config }, {
    subject: "Fix UI drawer", description: "task 2", status: "completed", owner: "ui-owner",
  })
  const makeWake = () => {
    const freshStore = createTaskRecordStore(stateDir)
    const engine = {
      stateDir: freshStore.stateDir,
      store: freshStore,
      manager: { get: (id: string) => freshStore.load(id) ?? undefined },
    } as unknown as TaskEngine
    return createRuntimeTeamBatchWake({
      engine, stateDir, config,
      sessionId: () => "lead-session",
      listTeams: () => listActiveTeams(config),
    })
  }

  // While ui-owner is still running, do not wake the lead.
  expect((await makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "member-unfinished:ui-owner:running" })
  expect(await listUnreadMessages(teamRunId, "lead", config)).toEqual([])

  // ui-owner finishes and parks, but has queued unread mail -> still do not wake prematurely.
  store.mutate(map["ui-owner"], (record) => ({
    ...record, status: "completed", final_response: "ui-owner result body",
  }))
  await sendMessage({
    version: 1, messageId: crypto.randomUUID(), from: "gateway-owner", to: "ui-owner",
    kind: "message", body: "follow up", timestamp: Date.now(),
  }, teamRunId, config, { isLead: false, activeMembers: ["gateway-owner", "ui-owner"] })
  expect((await makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "member-has-queued-work:ui-owner" })

  // Once ui-owner has no queued mail, team reaches quiescence -> lead wakes once.
  const uiUnread = await listUnreadMessages(teamRunId, "ui-owner", config)
  await ackMessages(teamRunId, "ui-owner", uiUnread.map((m) => m.messageId), config)

  expect((await makeWake().evaluate())[0]).toEqual({
    kind: "blocked", teamRunId, members: ["gateway-owner", "ui-owner"],
  })
  const leadMessages = await listUnreadMessages(teamRunId, "lead", config)
  expect(leadMessages).toHaveLength(1)
  expect(leadMessages[0]!.body).toContain("Team batch quiescent")
  expect(leadMessages[0]!.body).toContain("completed ui-owner st_00000012")
  expect(leadMessages[0]!.body).not.toContain("ui-owner result body")
  expect(leadMessages[0]!.body).toContain("inactive gateway-owner st_00000011 (error)")
  expect(leadMessages[0]!.body).toContain("Fix gateway auth")
  expect(leadMessages[0]!.body).toContain("owner: gateway-owner")

  // Re-evaluating the same quiescent state (even on a fresh store) must not send a second wake.
  expect((await makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "already-woken" })
  expect(await listUnreadMessages(teamRunId, "lead", config)).toHaveLength(1)
})

test("all resident members completing with open board tasks wakes lead once with open task status", async () => {
  const root = mkdtempSync(join(tmpdir(), "rubato-team-batch-open-board-"))
  roots.push(root)
  const stateDir = { project_dir: root }
  const config = TeamModeConfigSchema.parse({ base_dir: teamStorageBaseDir(stateDir) })
  const spec = TeamSpecSchema.parse({
    name: "dynamic-model-guide",
    members: [
      { name: "engine-owner", kind: "owner", model: "agy/gemini-4-neon", prompt: "fixture" },
      { name: "ui-owner", kind: "owner", model: "agy/gemini-4-neon", prompt: "fixture" },
    ],
  })
  const state = await createRuntimeState(spec, "lead-session", "project", config)
  const teamRunId = state.teamRunId
  await transitionRuntimeState(teamRunId, (current) => ({ ...current, status: "active" }), config)
  const runtimeDir = resolveTeamRuntimeDirs(stateDir, teamRunId).runtimeDir
  const map = { "engine-owner": "st_00000021", "ui-owner": "st_00000022" }
  await writeMemberTaskMap(runtimeDir, map)
  const store = createTaskRecordStore(stateDir)
  store.save({
    ...createTaskRecord({
      parent_session_id: "lead-session",
      root_session_id: "lead-session",
      depth: 1,
      name: `team:${teamRunId}:engine-owner`,
      execution_mode: "process",
      model: "agy/gemini-4-neon",
      notify_on_terminal: true,
    }),
    task_id: map["engine-owner"],
    status: "completed",
    residency_state: "resident",
    final_response: "engine-owner finished",
  })
  store.save({
    ...createTaskRecord({
      parent_session_id: "lead-session",
      root_session_id: "lead-session",
      depth: 1,
      name: `team:${teamRunId}:ui-owner`,
      execution_mode: "process",
      model: "agy/gemini-4-neon",
      notify_on_terminal: true,
    }),
    task_id: map["ui-owner"],
    status: "running",
    residency_state: "resident",
  })
  await createTeamTask({ teamRunId, config }, {
    subject: "Engine runtime work", description: "task 1", status: "pending",
  })
  await createTeamTask({ teamRunId, config }, {
    subject: "Settings UI work", description: "task 2", status: "in_progress", owner: "ui-owner",
  })
  const makeWake = () => {
    const freshStore = createTaskRecordStore(stateDir)
    const engine = {
      stateDir: freshStore.stateDir,
      store: freshStore,
      manager: { get: (id: string) => freshStore.load(id) ?? undefined },
    } as unknown as TaskEngine
    return createRuntimeTeamBatchWake({
      engine, stateDir, config,
      sessionId: () => "lead-session",
      listTeams: () => listActiveTeams(config),
    })
  }

  // While ui-owner is still running, do not wake the lead prematurely.
  expect((await makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "member-unfinished:ui-owner:running" })
  expect(await listUnreadMessages(teamRunId, "lead", config)).toEqual([])

  // Once ui-owner also completes and parks with open board tasks remaining, wake lead once.
  store.mutate(map["ui-owner"], (record) => ({
    ...record, status: "completed", residency_state: "resident", final_response: "ui-owner finished",
  }))
  expect((await makeWake().evaluate())[0]).toEqual({
    kind: "blocked", teamRunId, members: ["engine-owner", "ui-owner"],
  })
  const leadMessages = await listUnreadMessages(teamRunId, "lead", config)
  expect(leadMessages).toHaveLength(1)
  expect(leadMessages[0]!.body).toContain("Team batch quiescent · dynamic-model-guide · 0 running, 2 open board task(s) remaining")
  expect(leadMessages[0]!.body).toContain("completed engine-owner st_00000021")
  expect(leadMessages[0]!.body).toContain("completed ui-owner st_00000022")
  expect(leadMessages[0]!.body).toContain("open task #1 [pending] Engine runtime work (owner: unassigned)")
  expect(leadMessages[0]!.body).toContain("open task #2 [in_progress] Settings UI work (owner: ui-owner)")
  expect(leadMessages[0]!.body).not.toContain("engine-owner finished")
  expect(leadMessages[0]!.body).not.toContain("ui-owner finished")

  // Re-evaluating the same quiescent state must not send a second wake.
  expect((await makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "already-woken" })
  expect(await listUnreadMessages(teamRunId, "lead", config)).toHaveLength(1)
})

test("live watching resident or direct user chat turn does not trigger blocked lead wake while board task is open", async () => {
  const root = mkdtempSync(join(tmpdir(), "rubato-team-batch-watching-"))
  roots.push(root)
  const stateDir = { project_dir: root }
  const config = TeamModeConfigSchema.parse({ base_dir: teamStorageBaseDir(stateDir) })
  const spec = TeamSpecSchema.parse({
    name: "single-owner-watch",
    members: [{ name: "v5-owner", kind: "owner", model: "agy/gemini-4-neon", prompt: "fixture" }],
  })
  const state = await createRuntimeState(spec, "lead-session", "project", config)
  const teamRunId = state.teamRunId
  await transitionRuntimeState(teamRunId, (current) => ({ ...current, status: "active" }), config)
  const runtimeDir = resolveTeamRuntimeDirs(stateDir, teamRunId).runtimeDir
  const map = { "v5-owner": "st_00000031" }
  await writeMemberTaskMap(runtimeDir, map)
  const store = createTaskRecordStore(stateDir)
  store.save({
    ...createTaskRecord({
      parent_session_id: "lead-session",
      root_session_id: "lead-session",
      depth: 1,
      name: `team:${teamRunId}:v5-owner`,
      execution_mode: "process",
      model: "agy/gemini-4-neon",
      notify_on_terminal: true,
    }),
    task_id: map["v5-owner"],
    status: "completed",
    residency_state: "resident",
    final_response: "answered user question",
    notification: { run_epoch: 1, notified_epoch: 1 },
  })
  await createTeamTask({ teamRunId, config }, {
    subject: "Phase 4-C", description: "long GPU run", status: "in_progress", owner: "v5-owner",
  })

  let watching = 1
  const makeWake = () => {
    const freshStore = createTaskRecordStore(stateDir)
    const engine = {
      stateDir: freshStore.stateDir,
      store: freshStore,
      manager: {
        get: (id: string) => freshStore.load(id) ?? undefined,
        getResidentHandle: (id: string) => id === map["v5-owner"]
          ? { readTurnFacts: async () => (watching > 0 ? { watching } : {}) }
          : undefined,
      },
    } as unknown as TaskEngine
    return createRuntimeTeamBatchWake({
      engine, stateDir, config,
      sessionId: () => "lead-session",
      listTeams: () => listActiveTeams(config),
    })
  }

  // Active monitor watch keeps the lead quiet even while the owner is parked between turns.
  expect((await makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "member-watching:v5-owner" })
  expect(await listUnreadMessages(teamRunId, "lead", config)).toEqual([])

  // Direct user chat turn on the same epoch also keeps the lead quiet even after watch drops.
  watching = 0
  store.mutate(map["v5-owner"], (record) => ({
    ...record,
    notification: { ...record.notification, user_direct_epoch: record.notification.run_epoch },
  }))
  expect((await makeWake().evaluate())[0]).toEqual({ kind: "wait", reason: "user-direct-turn:v5-owner" })
  expect(await listUnreadMessages(teamRunId, "lead", config)).toEqual([])

  // A subsequent non-user epoch that parks without a watch and leaves board work open wakes the lead.
  store.mutate(map["v5-owner"], (record) => ({
    ...record,
    notification: { ...record.notification, run_epoch: record.notification.run_epoch + 1 },
  }))
  expect((await makeWake().evaluate())[0]).toEqual({ kind: "blocked", teamRunId, members: ["v5-owner"] })
  expect(await listUnreadMessages(teamRunId, "lead", config)).toHaveLength(1)
})
