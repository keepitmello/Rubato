import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createTaskRecord } from "../state"
import { createTaskRecordStore } from "../store"
import { runTaskSend } from "../tools/control/send"
import type { ChildSetModelInput, RpcChildHandle, RpcRunnerSpec } from "../runners/types"
import { makeHandle, settings, type FakeHandle } from "./__fixtures__/manager-fakes"
import { createTaskManager } from "./manager"
import type { ManagedRunner, ManagedStartSpec } from "./types"

const MINUTE = 60_000

function writeChildSession(
  stateDir: string,
  taskId: string,
  opts: { at: number; provider: string; model: string; cacheRead: number },
): string {
  const dir = join(stateDir, "children", taskId, "sessions", taskId)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, "2026-12-06T07-00-00_child.jsonl")
  const line = JSON.stringify({
    type: "message",
    timestamp: new Date(opts.at).toISOString(),
    message: {
      role: "assistant",
      provider: opts.provider,
      model: opts.model,
      stopReason: "stop",
      timestamp: opts.at,
      usage: { input: 500, output: 500, cacheRead: opts.cacheRead, cacheWrite: 0 },
    },
  })
  writeFileSync(file, `${line}\n`, "utf8")
  return file
}

function makeManagerHarness(nowMs: number, rpcRespawnRunner?: { start(spec: RpcRunnerSpec): Promise<RpcChildHandle> }) {
  const projectDir = mkdtempSync(join(tmpdir(), "rb-persisted-revive-"))
  const store = createTaskRecordStore({ project_dir: projectDir })
  const stateDir = store.stateDir
  const resumedPaths: string[] = []
  const resumedSpecs: ManagedStartSpec[] = []
  const followUps: string[] = []
  const handles: FakeHandle[] = []
  const inProcessRunner: ManagedRunner = {
    start: async (spec) => {
      const fake = makeHandle(spec.taskId)
      handles.push(fake)
      return fake.handle
    },
    resume: async (spec, sessionPath) => {
      resumedPaths.push(sessionPath)
      resumedSpecs.push(spec)
      const fake = makeHandle(spec.taskId)
      const origFollowUp = fake.handle.followUp
      const wrapped = {
        ...fake.handle,
        followUp: async (msg: string) => {
          followUps.push(msg)
          await origFollowUp(msg)
        },
      }
      handles.push(fake)
      return wrapped
    },
  }
  const manager = createTaskManager({
    store,
    cwd: projectDir,
    config: settings({ default_concurrency: 2 }),
    now: () => nowMs,
    planner: () => ({
      kind: "resolved",
      plan: {
        model: "anthropic/claude-opus-5-5",
        resolved_model: { provider: "anthropic", model_id: "claude-opus-5-5", display: "anthropic/claude-opus-5-5", source: "explicit" },
        cwd: projectDir,
        instructions: "",
      },
    }),
    runners: { "in-process": inProcessRunner, process: inProcessRunner },
    rpcRespawnRunner,
  })
  return {
    projectDir,
    stateDir,
    store,
    manager,
    resumedPaths,
    resumedSpecs,
    followUps,
    handles,
    cleanup: () => rmSync(projectDir, { recursive: true, force: true }),
  }
}

describe("AgentSend resume for cancelled, idle/disposed, and suspended children with cold-cache guard", () => {
  test("the saved RPC selection is restored after switch_session and before AgentSend", async () => {
    const calls: unknown[] = []
    const target = { model: "openai/new", effort: "medium" }
    const now = Date.now()
    const h = makeManagerHarness(now, {
      async start(spec) {
        calls.push({ model: spec.model, effort: spec.variant })
        return {
          ...makeHandle(spec.task_id).handle,
          async switchSession() { calls.push("switch"); return { cancelled: false } },
          async setModel(input: ChildSetModelInput) { calls.push(input); return input },
          async followUp(message: string) { calls.push(message) },
          async waitForIdle() {}, async terminate() {}, lastSeen: () => undefined,
          exitOutcome: () => undefined, waitForExit: () => new Promise(() => {}),
        } as RpcChildHandle
      },
    })
    try {
      const base = createTaskRecord({
        parent_session_id: "owner", root_session_id: "lead", depth: 2, execution_mode: "process",
        model: "anthropic/old", notify_on_terminal: false,
      })
      h.store.save({
        ...base, status: "completed", residency_state: "evicted",
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "original review" },
      })
      writeChildSession(h.stateDir, base.task_id, { at: now, provider: "anthropic", model: "old", cacheRead: 0 })
      expect((await h.manager.setChildModel(base.task_id, target, "owner")).kind).toBe("updated")
      const sent = await runTaskSend(h.manager, { agentId: base.task_id, message: "continue" }, "owner")
      expect(sent.details.kind).toBe("revived")
      expect(calls).toEqual([target, "switch", target, "continue"])
    } finally { h.cleanup() }
  })

  test("an evicted Pi child's updated model and effort survive reload and reach the next AgentSend", async () => {
    const now = Date.now()
    const h = makeManagerHarness(now)
    try {
      const base = createTaskRecord({
        parent_session_id: "owner", root_session_id: "lead", depth: 2, execution_mode: "in-process",
        model: "anthropic/old", notify_on_terminal: false,
      })
      h.store.save({
        ...base, status: "completed", residency_state: "evicted",
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "original review" },
      })
      writeChildSession(h.stateDir, base.task_id, { at: now, provider: "anthropic", model: "old", cacheRead: 0 })
      const target = { model: "openai/new", effort: "high" }
      expect((await h.manager.setChildModel(base.task_id, target, "lead")).kind).toBe("not_found")
      expect((await h.manager.setChildModel(base.task_id, { model: "agy/main/gemini-4-neon" }, "owner")).kind).toBe("incompatible_runner")
      expect(await h.manager.setChildModel(base.task_id, target, "owner")).toEqual({ kind: "updated", task_id: base.task_id, ...target })
      expect(h.resumedSpecs).toHaveLength(0)
      const resolved = {
        provider: "openai", model_id: "new", display: target.model, source: "explicit", effortSource: "explicit",
        reasoning: target.effort, reasoning_effort: target.effort, variant: target.effort,
      } as const
      expect(h.store.load(base.task_id)?.resolved_model).toEqual(resolved)
      const sent = await runTaskSend(h.manager, { agentId: base.task_id, message: "continue" }, "owner")
      expect(sent.details.kind).toBe("revived")
      expect(h.resumedSpecs[0]).toMatchObject({ model: target.model, resolvedModel: resolved, variant: target.effort })
      expect(h.followUps).toEqual(["continue"])
    } finally { h.cleanup() }
  })

  test("a live handle serializes changes and a nonresident AGY child cannot be retargeted", async () => {
    const h = makeManagerHarness(Date.now())
    try {
      const started = await h.manager.start({ parent_session_id: "owner", depth: 1, prompt: "work" })
      if (started.kind !== "started") throw new Error("child missing")
      const taskId = started.task_id
      const handle = h.manager.getResidentHandle(taskId)!
      const calls: string[] = []
      handle.setModel = async (input) => {
        calls.push(`start:${input.model}`)
        await Promise.resolve()
        calls.push(`end:${input.model}`)
        return input
      }
      await Promise.all(["test/one", "test/two"].map((model) => h.manager.setChildModel(taskId, { model }, "owner")))
      expect(calls).toEqual(["start:test/one", "end:test/one", "start:test/two", "end:test/two"])
      expect(h.manager.get(taskId)?.model).toBe("test/two")
      h.manager.forget(taskId)
      h.store.mutate(taskId, (record) => ({ ...record, status: "completed", residency_state: "evicted", model: "agy/gemini-4-neon" }))
      expect((await h.manager.setChildModel(taskId, { model: "agy/gemini-4-carbon" }, "owner")).kind).toBe("unavailable")
      expect((await h.manager.setChildModel(taskId, { model: "test/one" }, "owner")).kind).toBe("incompatible_runner")
    } finally { h.cleanup() }
  })

  test("#given a cancelled disposed child with a warm persisted session #when AgentSend is called #then it resumes immediately without warning", async () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const h = makeManagerHarness(now)
    try {
      const base = createTaskRecord({
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "in-process",
        model: "anthropic/claude-opus-5-5",
        notify_on_terminal: true,
      }, now - 10 * MINUTE)
      h.store.save({
        ...base,
        status: "cancelled",
        residency_state: "disposed",
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "original review" },
      })
      const sessionPath = writeChildSession(h.stateDir, base.task_id, {
        at: now - 10 * MINUTE,
        provider: "anthropic",
        model: "claude-opus-5-5",
        cacheRead: 200_000,
      })

      const result = await runTaskSend(h.manager, { agentId: base.task_id, message: "finish the review" }, "p1")
      expect(result.details.kind).toBe("revived")
      expect(h.resumedPaths).toEqual([sessionPath])
      expect(h.followUps).toEqual(["finish the review"])
      const updated = h.store.load(base.task_id)
      expect(updated?.status).toBe("running")
      expect(updated?.residency_state).toBe("resident")
      expect(updated?.killed).toBeUndefined()
      expect(updated?.notification.run_epoch).toBe(1)
    } finally {
      h.cleanup()
    }
  })

  test("#given a cancelled disposed child with a cold >100k session #when AgentSend is called #then warns once and resumes on allowCold: true", async () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const h = makeManagerHarness(now)
    try {
      const base = createTaskRecord({
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "in-process",
        model: "anthropic/claude-opus-5-5",
        notify_on_terminal: true,
      }, now - 90 * MINUTE)
      h.store.save({
        ...base,
        status: "cancelled",
        residency_state: "disposed",
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "original review" },
      })
      const sessionPath = writeChildSession(h.stateDir, base.task_id, {
        at: now - 90 * MINUTE,
        provider: "anthropic",
        model: "claude-opus-5-5",
        cacheRead: 180_000,
      })

      const first = await runTaskSend(h.manager, { agentId: base.task_id, message: "continue please" }, "p1")
      expect(first.details.kind).toBe("cold_context")
      if (first.details.kind !== "cold_context") throw new Error("expected cold_context")
      expect(first.details.cache_state).toBe("cold")
      expect(first.details.context_tokens).toBe(181_000)
      expect(h.resumedPaths).toEqual([])
      expect(h.followUps).toEqual([])
      expect(h.store.load(base.task_id)?.status).toBe("cancelled")

      const second = await runTaskSend(
        h.manager,
        { agentId: base.task_id, message: "continue please", allowCold: true },
        "p1",
      )
      expect(second.details.kind).toBe("revived")
      expect(h.resumedPaths).toEqual([sessionPath])
      expect(h.followUps).toEqual(["continue please"])
      expect(h.store.load(base.task_id)?.status).toBe("running")
    } finally {
      h.cleanup()
    }
  })

  test("#given a suspended (persisted_only) child after server restart #when AgentSend is called #then it resumes from disk", async () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const h = makeManagerHarness(now)
    try {
      const base = createTaskRecord({
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "in-process",
        model: "anthropic/claude-opus-5-5",
        notify_on_terminal: true,
      }, now - 5 * MINUTE)
      h.store.save({
        ...base,
        status: "running",
        residency_state: "persisted_only",
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "work" },
      })
      writeChildSession(h.stateDir, base.task_id, {
        at: now - 5 * MINUTE,
        provider: "anthropic",
        model: "claude-opus-5-5",
        cacheRead: 50_000,
      })

      const result = await runTaskSend(h.manager, { agentId: base.task_id, message: "keep going" }, "p1")
      expect(result.details.kind).toBe("revived")
      expect(h.followUps).toEqual(["keep going"])
      expect(h.store.load(base.task_id)?.residency_state).toBe("resident")
    } finally {
      h.cleanup()
    }
  })

  test("#given a cancelled child with NO saved session file #when AgentSend is called #then returns not_continuable", async () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const h = makeManagerHarness(now)
    try {
      const base = createTaskRecord({
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "in-process",
        model: "anthropic/claude-opus-5-5",
        notify_on_terminal: true,
      }, now - 2 * MINUTE)
      h.store.save({
        ...base,
        status: "cancelled",
        residency_state: "disposed",
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "never started" },
      })

      const result = await runTaskSend(h.manager, { agentId: base.task_id, message: "hello?" }, "p1")
      expect(result.details.kind).toBe("not_continuable")
      expect(h.resumedPaths).toEqual([])
    } finally {
      h.cleanup()
    }
  })

  test("#given an idle completed resident child whose cache is cold >100k #when AgentSend is called #then warns once and revives on allowCold: true", async () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const h = makeManagerHarness(now)
    try {
      const started = await h.manager.start({
        prompt: "initial",
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "in-process",
        model: "anthropic/claude-opus-5-5",
        run_in_background: true,
      })
      if (started.kind !== "started") throw new Error("expected started")
      const fake = h.handles[0]!
      const done = h.manager.waitFor(started.task_id)
      fake.settle({ status: "completed", finalResponse: "done" })
      await done
      writeChildSession(h.stateDir, started.task_id, {
        at: now - 90 * MINUTE,
        provider: "anthropic",
        model: "claude-opus-5-5",
        cacheRead: 160_000,
      })

      const first = await runTaskSend(h.manager, { agentId: started.task_id, message: "follow up" }, "p1")
      expect(first.details.kind).toBe("cold_context")
      expect(fake.followUpCalls).toEqual([])

      const second = await runTaskSend(
        h.manager,
        { agentId: started.task_id, message: "follow up", allowCold: true },
        "p1",
      )
      expect(second.details.kind).toBe("revived")
      expect(fake.followUpCalls).toEqual(["follow up"])
    } finally {
      h.cleanup()
    }
  })

  test("#given a cancelled child #when internal sendToTask omits resumePersisted (e.g. team shutdown_approved notice) #then it is NOT revived", async () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const h = makeManagerHarness(now)
    try {
      const base = createTaskRecord({
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "in-process",
        model: "anthropic/claude-opus-5-5",
        notify_on_terminal: true,
      }, now - 5 * MINUTE)
      h.store.save({
        ...base,
        status: "cancelled",
        residency_state: "disposed",
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "member work" },
      })
      writeChildSession(h.stateDir, base.task_id, {
        at: now - 5 * MINUTE,
        provider: "anthropic",
        model: "claude-opus-5-5",
        cacheRead: 20_000,
      })

      // Internal caller (like team approveShutdown messenger) does NOT set resumePersisted: true.
      const outcome = await h.manager.sendToTask({
        idOrName: base.task_id,
        message: "[team shutdown_approved] owner-1",
        deliverAs: "steer",
      })
      expect(outcome.kind).toBe("not_continuable")
      expect(h.resumedPaths).toEqual([])
      expect(h.store.load(base.task_id)?.status).toBe("cancelled")
    } finally {
      h.cleanup()
    }
  })

  test("#given a killed child or a team member task #when AgentSend calls with resumePersisted #then it refuses resume", async () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const h = makeManagerHarness(now)
    try {
      const killedRec = createTaskRecord({
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "in-process",
        model: "anthropic/claude-opus-5-5",
        notify_on_terminal: true,
      }, now - 5 * MINUTE)
      h.store.save({
        ...killedRec,
        status: "error",
        residency_state: "disposed",
        killed: true,
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "killed work" },
      })
      writeChildSession(h.stateDir, killedRec.task_id, {
        at: now - 5 * MINUTE,
        provider: "anthropic",
        model: "claude-opus-5-5",
        cacheRead: 20_000,
      })

      const killedRes = await runTaskSend(h.manager, { agentId: killedRec.task_id, message: "wake?" }, "p1")
      expect(killedRes.details.kind).toBe("not_continuable")

      const teamRec = createTaskRecord({
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "process",
        model: "anthropic/claude-opus-5-5",
        name: "team:run-1:owner",
        notify_on_terminal: true,
      }, now - 5 * MINUTE)
      h.store.save({
        ...teamRec,
        status: "cancelled",
        residency_state: "disposed",
        spawn_spec: { cwd: h.projectDir },
      })
      writeChildSession(h.stateDir, teamRec.task_id, {
        at: now - 5 * MINUTE,
        provider: "anthropic",
        model: "claude-opus-5-5",
        cacheRead: 20_000,
      })

      const teamRes = await runTaskSend(h.manager, { agentId: teamRec.task_id, message: "wake?" }, "p1")
      expect(teamRes.details.kind).toBe("not_continuable")
      const teamByNameRes = await runTaskSend(h.manager, { agentId: "team:run-1:owner", message: "wake?" }, "p1")
      expect(teamByNameRes.details.kind).toBe("not_continuable")
      expect(h.resumedPaths).toEqual([])
    } finally {
      h.cleanup()
    }
  })

  test("#given a resident record owned by another live host process #when AgentSend attempts persisted resume #then it refuses without launching a duplicate", async () => {
    const now = Date.parse("2026-12-06T08:00:00Z")
    const h = makeManagerHarness(now)
    try {
      const base = createTaskRecord({
        parent_session_id: "p1",
        root_session_id: "p1",
        depth: 1,
        execution_mode: "in-process",
        model: "anthropic/claude-opus-5-5",
        notify_on_terminal: true,
      }, now - 5 * MINUTE)
      // Use parent pid (process.ppid) as a guaranteed-live foreign host pid != process.pid.
      const foreignLivePid = process.ppid > 0 && process.ppid !== process.pid ? process.ppid : 1
      h.store.save({
        ...base,
        status: "running",
        residency_state: "resident",
        host_pid: foreignLivePid,
        spawn_spec: { version: 1, cwd: h.projectDir, prompt: "live elsewhere" },
      })
      writeChildSession(h.stateDir, base.task_id, {
        at: now - 5 * MINUTE,
        provider: "anthropic",
        model: "claude-opus-5-5",
        cacheRead: 20_000,
      })

      const res = await runTaskSend(h.manager, { agentId: base.task_id, message: "dup?" }, "p1")
      expect(res.details.kind).toBe("not_continuable")
      expect(h.resumedPaths).toEqual([])
    } finally {
      h.cleanup()
    }
  })
})
