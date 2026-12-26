import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { createTaskLifecycle } from "../lifecycle"
import type { ResidencyRegistry, ResidentHandle } from "../lifecycle/port"
import { createAgyManagedRunner } from "../runners/agy"
import { AGY_TRANSCRIPT_FILE } from "../runners/agy/agy-transcript"
import type { ChildTurnFacts } from "../runners/types"
import { createTaskRecordStore } from "../store"
import { runTaskSend } from "../tools/control/send"
import { makeHandle, settings, type FakeHandle } from "./__fixtures__/manager-fakes"
import type { ManagedChildHandle } from "./child-handle"
import {
  createTaskManager,
  DEFAULT_SUBAGENT_IDLE_DISPOSE_MS,
  resolveSubagentIdleDisposeMs,
  SUBAGENT_IDLE_DISPOSE_ENV,
} from "./manager"
import type { ManagedRunner, TaskManager } from "./types"

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000, stepMs = 10): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`waitUntil timed out after ${timeoutMs}ms`)
    await wait(stepMs)
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM"
  }
}

function toResidentHandle(handle: ManagedChildHandle | undefined): ResidentHandle | undefined {
  if (handle === undefined) return undefined
  const kind = handle.pid === undefined ? "in-process" : "rpc"
  return {
    task_id: handle.task_id,
    kind,
    pid: handle.pid,
    abort: () => handle.abort(),
    dispose: () => handle.dispose(),
    terminate: () => {
      if (kind === "in-process") return Promise.resolve()
      if (handle.terminate === undefined) {
        return Promise.reject(new TypeError(`rpc resident ${handle.task_id} has no terminate port`))
      }
      return handle.terminate()
    },
  }
}

function createLifecycleRegistry(getManager: () => TaskManager): ResidencyRegistry {
  return {
    get: (taskId) => toResidentHandle(getManager().getResidentHandle(taskId)),
    entries: () =>
      getManager()
        .residentTaskIds()
        .map((taskId) => toResidentHandle(getManager().getResidentHandle(taskId)))
        .filter((handle): handle is ResidentHandle => handle !== undefined),
    forget: (taskId) => getManager().forget(taskId),
    hasPendingSends: () => false,
  }
}

function writeAgyTranscript(stateDir: string, taskId: string, sessionId = "sess-1", nowMs = Date.now()): string {
  const dir = path.join(stateDir, "children", taskId)
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, AGY_TRANSCRIPT_FILE)
  const ts = new Date(nowMs).toISOString()
  writeFileSync(
    file,
    [
      JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: ts, cwd: stateDir }),
      JSON.stringify({
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: ts,
        message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop", timestamp: nowMs },
      }),
    ].join("\n") + "\n",
    "utf8",
  )
  return file
}

function makeFakeAgyBinary() {
  const root = mkdtempSync(path.join(tmpdir(), "rb-idle-agy-bin-"))
  tempDirs.push(root)
  const home = path.join(root, "home")
  const cwd = path.join(root, "work")
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  const logFile = path.join(root, "rpc.jsonl")
  const scriptPath = path.join(root, "fake-agy.mjs")
  const binPath = path.join(root, "agy")

  writeFileSync(
    scriptPath,
    `
import { appendFileSync } from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "agents") {
  process.stdout.write("Available agents:\\nrubato-lead\\nrubato-teammate\\nrubato-agent\\n");
  process.exit(0);
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
let promptCount = 0;

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...msg }) + "\\n");
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
      },
    });
  } else if (msg.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "sess-agy-idle-1",
        configOptions: [
          { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }] },
          { id: "thought_level", category: "thought_level", currentValue: "high", options: [{ value: "high" }] },
        ],
      },
    });
  } else if (msg.method === "session/resume") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: msg.params.sessionId,
        configOptions: [
          { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }] },
          { id: "thought_level", category: "thought_level", currentValue: "high", options: [{ value: "high" }] },
        ],
      },
    });
  } else if (msg.method === "session/set_config_option") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        configOptions: [
          { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }] },
          { id: "thought_level", category: "thought_level", currentValue: "high", options: [{ value: "high" }] },
        ],
      },
    });
  } else if (msg.method === "session/prompt") {
    promptCount += 1;
    const text = msg.params?.prompt?.[0]?.text ?? "";
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "reply:" + text } },
      },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
    "utf8",
  )
  writeFileSync(binPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8")
  chmodSync(binPath, 0o755)

  return { root, home, cwd, binPath, logFile }
}

function makeUnitHarness(options: {
  idleDisposeMs?: number | null
  model?: string
  pid?: number
  turnFacts?: () => ChildTurnFacts
  destroyDelayMs?: number
} = {}) {
  const projectDir = mkdtempSync(path.join(tmpdir(), "rb-idle-dispose-"))
  tempDirs.push(projectDir)
  const store = createTaskRecordStore({ project_dir: projectDir })
  const handles: FakeHandle[] = []
  const resumedHandles: FakeHandle[] = []
  const terminated: string[] = []
  const disposed: string[] = []
  const destroyedCauses: Array<{ taskId: string; cause: string }> = []

  const wrapFake = (fake: FakeHandle): ManagedChildHandle => {
    const origDispose = fake.handle.dispose
    return {
      ...fake.handle,
      ...(options.pid !== undefined ? { pid: options.pid } : {}),
      ...(options.turnFacts !== undefined ? { readTurnFacts: async () => options.turnFacts!() } : {}),
      terminate: async () => {
        terminated.push(fake.handle.task_id)
      },
      dispose: async () => {
        disposed.push(fake.handle.task_id)
        await origDispose()
      },
    }
  }

  const runner: ManagedRunner = {
    start: async (spec) => {
      const fake = makeHandle(spec.taskId)
      handles.push(fake)
      if ((spec.model ?? "").startsWith("agy/")) {
        writeAgyTranscript(store.stateDir, spec.taskId)
      }
      return wrapFake(fake)
    },
    resume: async (spec) => {
      const fake = makeHandle(spec.taskId)
      resumedHandles.push(fake)
      return wrapFake(fake)
    },
  }

  let managerRef: TaskManager | undefined
  const registry = createLifecycleRegistry(() => managerRef!)
  const lifecycle = createTaskLifecycle({
    store,
    registry,
    config: settings({ default_concurrency: 4 }),
  })

  const manager = createTaskManager({
    store,
    cwd: projectDir,
    config: settings({ default_concurrency: 4 }),
    planner: () => ({ kind: "resolved", plan: { model: options.model ?? "agy/gemini-4-neon" } }),
    runners: { "in-process": runner, process: runner },
    idleDisposeMs: options.idleDisposeMs ?? 50,
    destruction: {
      destroyResidentTask: async (taskId, cause) => {
        destroyedCauses.push({ taskId, cause })
        if (options.destroyDelayMs !== undefined && options.destroyDelayMs > 0) {
          await wait(options.destroyDelayMs)
        }
        await lifecycle.destroyResidentTask(taskId, cause)
      },
    },
  })
  managerRef = manager

  return { projectDir, store, manager, lifecycle, handles, resumedHandles, terminated, disposed, destroyedCauses }
}

describe("subagent idle auto-dispose", () => {
  test("resolveSubagentIdleDisposeMs defaults to 5 minutes and honors RUBATO_SUBAGENT_IDLE_DISPOSE_MS", () => {
    expect(DEFAULT_SUBAGENT_IDLE_DISPOSE_MS).toBe(5 * 60 * 1000)
    expect(resolveSubagentIdleDisposeMs({})).toBe(DEFAULT_SUBAGENT_IDLE_DISPOSE_MS)
    expect(resolveSubagentIdleDisposeMs({ [SUBAGENT_IDLE_DISPOSE_ENV]: "" })).toBe(DEFAULT_SUBAGENT_IDLE_DISPOSE_MS)
    expect(resolveSubagentIdleDisposeMs({ [SUBAGENT_IDLE_DISPOSE_ENV]: "-10" })).toBe(DEFAULT_SUBAGENT_IDLE_DISPOSE_MS)
    expect(resolveSubagentIdleDisposeMs({ [SUBAGENT_IDLE_DISPOSE_ENV]: "abc" })).toBe(DEFAULT_SUBAGENT_IDLE_DISPOSE_MS)
    expect(resolveSubagentIdleDisposeMs({ [SUBAGENT_IDLE_DISPOSE_ENV]: "0" })).toBeNull()
    expect(resolveSubagentIdleDisposeMs({ [SUBAGENT_IDLE_DISPOSE_ENV]: "off" })).toBeNull()
    expect(resolveSubagentIdleDisposeMs({ [SUBAGENT_IDLE_DISPOSE_ENV]: "false" })).toBeNull()
    expect(resolveSubagentIdleDisposeMs({ [SUBAGENT_IDLE_DISPOSE_ENV]: "disabled" })).toBeNull()
    expect(resolveSubagentIdleDisposeMs({ [SUBAGENT_IDLE_DISPOSE_ENV]: "2500" })).toBe(2500)
  })

  test("disposes a settled completed or failed AGY subagent after the idle grace period and updates residency_state", async () => {
    const h = makeUnitHarness({ idleDisposeMs: 40, model: "agy/gemini-4-neon", pid: 999_991 })
    const s1 = await h.manager.start({ parent_session_id: "p1", depth: 1, prompt: "task 1" })
    const s2 = await h.manager.start({ parent_session_id: "p1", depth: 1, prompt: "task 2" })
    if (s1.kind !== "started" || s2.kind !== "started") throw new Error("expected started")

    // While running, neither child is disposed even past the grace period.
    await wait(80)
    expect(h.destroyedCauses).toHaveLength(0)
    expect(h.manager.residentTaskIds()).toEqual([s1.task_id, s2.task_id])

    h.handles[0]!.settle({ status: "completed", finalResponse: "answer 1" })
    h.handles[1]!.settle({ status: "error", failure: { kind: "child-turn-failed", message: "boom" } })
    await Promise.all([h.manager.waitFor(s1.task_id), h.manager.waitFor(s2.task_id)])

    await waitUntil(() => h.manager.residentTaskIds().length === 0)

    const r1 = h.manager.get(s1.task_id)!
    const r2 = h.manager.get(s2.task_id)!
    expect(r1.status).toBe("completed")
    expect(r1.final_response).toBe("answer 1")
    expect(r1.residency_state).toBe("disposed")
    expect(r2.status).toBe("error")
    expect(r2.error_message).toBe("boom")
    expect(r2.residency_state).toBe("disposed")
    expect(h.terminated).toEqual(expect.arrayContaining([s1.task_id, s2.task_id]))
    expect(h.disposed).toEqual(expect.arrayContaining([s1.task_id, s2.task_id]))
  })

  test("cancels the idle timer when AgentSend arrives before the deadline and re-arms after the next turn settles", async () => {
    const h = makeUnitHarness({ idleDisposeMs: 90, model: "agy/gemini-4-neon", pid: 999_992 })
    const started = await h.manager.start({ parent_session_id: "p1", depth: 1, prompt: "initial" })
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id

    h.handles[0]!.settle({ status: "completed", finalResponse: "first answer" })
    await h.manager.waitFor(taskId)

    await wait(30)
    const sent = await runTaskSend(h.manager, { agentId: taskId, message: "follow up before idle" }, "p1")
    expect(sent.details.kind).toBe("revived")
    expect(h.destroyedCauses).toHaveLength(0)
    expect(h.resumedHandles).toHaveLength(0)
    expect(h.handles[0]!.followUpCalls).toEqual(["follow up before idle"])

    // Wait past the original 90ms deadline while epoch 2 is still running.
    await wait(110)
    expect(h.destroyedCauses).toHaveLength(0)
    expect(h.manager.get(taskId)?.status).toBe("running")
    expect(h.manager.get(taskId)?.residency_state).toBe("resident")

    // Settle epoch 2 -> now the fresh idle timer fires and disposes the child.
    h.handles[0]!.settle({ status: "completed", finalResponse: "second answer" })
    await h.manager.waitFor(taskId)
    await waitUntil(() => h.manager.get(taskId)?.residency_state === "disposed")
    expect(h.manager.get(taskId)?.final_response).toBe("second answer")
    expect(h.manager.residentTaskIds()).toEqual([])
  })

  test("AgentSend arriving during in-flight idle disposal waits for teardown and revives cleanly via persisted resume", async () => {
    const h = makeUnitHarness({ idleDisposeMs: 30, model: "agy/gemini-4-neon", pid: 999_993, destroyDelayMs: 80 })
    const started = await h.manager.start({ parent_session_id: "p1", depth: 1, prompt: "initial" })
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id

    h.handles[0]!.settle({ status: "completed", finalResponse: "first" })
    await h.manager.waitFor(taskId)

    // Wait until idle disposal has started (destroyResidentTask entered) but before its 80ms delay finishes.
    await waitUntil(() => h.destroyedCauses.length === 1)
    expect(h.manager.get(taskId)?.residency_state).toBe("resident")

    const sent = await runTaskSend(h.manager, { agentId: taskId, message: "resume right during teardown" }, "p1")
    expect(sent.details.kind).toBe("revived")
    expect(h.resumedHandles).toHaveLength(1)
    expect(h.resumedHandles[0]!.followUpCalls).toEqual(["resume right during teardown"])
    expect(h.manager.get(taskId)?.status).toBe("running")
    expect(h.manager.get(taskId)?.residency_state).toBe("resident")

    h.resumedHandles[0]!.settle({ status: "completed", finalResponse: "resumed answer" })
    await h.manager.waitFor(taskId)
    expect(h.manager.get(taskId)?.final_response).toBe("resumed answer")
  })

  test("does not prematurely dispose live team members, in-process non-AGY children, or children holding active watches", async () => {
    let watching = 1
    const h = makeUnitHarness({
      idleDisposeMs: 35,
      model: "agy/gemini-4-neon",
      pid: 999_994,
      turnFacts: () => ({ streaming: false, watching }),
    })

    // 1. Settled team member must NEVER be idle-disposed while resident.
    const member = await h.manager.start({
      parent_session_id: "p1",
      depth: 1,
      name: "team:run-1:alpha",
      prompt: "teammate task",
    })
    if (member.kind !== "started") throw new Error("expected member started")
    h.handles[0]!.settle({ status: "completed", finalResponse: "teammate done" })
    await h.manager.waitFor(member.task_id)

    // 2. Non-team AGY child holding an active monitor watch (watching > 0) must defer disposal.
    const watcher = await h.manager.start({ parent_session_id: "p1", depth: 1, prompt: "watching task" })
    if (watcher.kind !== "started") throw new Error("expected watcher started")
    h.handles[1]!.settle({ status: "completed", finalResponse: "waiting on monitor" })
    await h.manager.waitFor(watcher.task_id)

    await wait(110)
    expect(h.manager.get(member.task_id)?.residency_state).toBe("resident")
    expect(h.manager.get(watcher.task_id)?.residency_state).toBe("resident")
    expect(h.destroyedCauses).toHaveLength(0)

    // Once the watch clears, the non-team watcher disposes on the next grace window while the teammate stays resident.
    watching = 0
    await waitUntil(() => h.manager.get(watcher.task_id)?.residency_state === "disposed")
    expect(h.manager.get(member.task_id)?.residency_state).toBe("resident")

    // 3. In-process non-AGY Pi child (no OS process) stays resident without idle disposal.
    const piHarness = makeUnitHarness({ idleDisposeMs: 35, model: "anthropic/claude-opus-5-5" })
    const piChild = await piHarness.manager.start({ parent_session_id: "p1", depth: 1, prompt: "pi task" })
    if (piChild.kind !== "started") throw new Error("expected pi child started")
    piHarness.handles[0]!.settle({ status: "completed", finalResponse: "pi done" })
    await piHarness.manager.waitFor(piChild.task_id)
    await wait(100)
    expect(piHarness.manager.get(piChild.task_id)?.residency_state).toBe("resident")
    expect(piHarness.destroyedCauses).toHaveLength(0)
  })

  test("end-to-end: idle-disposed real agy acp child exits cleanly and AgentSend revives it via session/resume", async () => {
    const fake = makeFakeAgyBinary()
    const projectDir = mkdtempSync(path.join(tmpdir(), "rb-idle-agy-e2e-"))
    tempDirs.push(projectDir)
    const store = createTaskRecordStore({ project_dir: projectDir })
    const agyRunner = createAgyManagedRunner({
      env: { HOME: fake.home },
      findBinary: () => fake.binPath,
      terminateGraceMs: 200,
    })

    let managerRef: TaskManager | undefined
    const registry = createLifecycleRegistry(() => managerRef!)
    const lifecycle = createTaskLifecycle({
      store,
      registry,
      config: settings({ default_concurrency: 2 }),
    })
    const manager = createTaskManager({
      store,
      cwd: fake.cwd,
      config: settings({ default_concurrency: 2 }),
      planner: () => ({ kind: "resolved", plan: { model: "agy/gemini-4-neon" } }),
      runners: { "in-process": agyRunner, process: agyRunner },
      idleDisposeMs: 60,
      destruction: {
        destroyResidentTask: (taskId, cause) => lifecycle.destroyResidentTask(taskId, cause),
      },
    })
    managerRef = manager

    const started = await manager.start({ parent_session_id: "p1", depth: 1, prompt: "first pass" })
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    const settled1 = await manager.waitFor(taskId)
    expect(settled1.status).toBe("completed")
    expect(settled1.final_response).toBe("reply:first pass")
    const pid1 = settled1.pid
    expect(pid1).toBeDefined()

    // Wait for idle auto-dispose to terminate the real agy acp OS child.
    await waitUntil(() => manager.get(taskId)?.residency_state === "disposed", 3_000)
    expect(manager.residentTaskIds()).toEqual([])
    expect(isPidAlive(pid1!)).toBe(false)

    // AgentSend after idle disposal must spawn a fresh agy acp process and resume via session/resume.
    const sent = await runTaskSend(manager, { agentId: taskId, message: "second pass" }, "p1")
    expect(sent.details.kind).toBe("revived")
    const settled2 = await manager.waitFor(taskId)
    expect(settled2.status).toBe("completed")
    expect(settled2.final_response).toBe("reply:second pass")
    const pid2 = settled2.pid
    expect(pid2).toBeDefined()
    expect(pid2).not.toBe(pid1)

    // Second settled turn also auto-disposes cleanly.
    await waitUntil(() => manager.get(taskId)?.residency_state === "disposed", 3_000)
    expect(isPidAlive(pid2!)).toBe(false)
  })
})
