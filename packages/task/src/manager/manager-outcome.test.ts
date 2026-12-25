import { afterEach, describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import type { ChildProcess } from "node:child_process"

import { buildCompletionDetails, buildCompletionMessage } from "../completion/notification"
import { agentEndOutcome } from "../runners/rpc/turn-outcome"
import { createRpcChildHandle } from "../runners/rpc/handle"
import type { RpcProtocolClient } from "../runners/rpc/protocol-client"
import type { TaskRecord } from "../state"
import { createTaskRecordStore, type TaskRecordStore } from "../store"
import { adaptRpcHandle, type ManagedChildHandle } from "./child-handle"
import {
  baseSpec,
  cleanupProjects,
  flush,
  makeManager,
} from "./__fixtures__/manager-fakes"
import type { ManagedRunner, ManagedStartSpec } from "./types"

afterEach(cleanupProjects)

const iso = (): string => new Date().toISOString()

// The record write of one transition type throws, the way a full disk makes it throw.
function failWrites(store: TaskRecordStore, type: string, times: number): { readonly attempts: () => number } {
  const transition = store.transition.bind(store)
  let attempts = 0
  Object.assign(store, {
    transition: ((taskId, event) => {
      if (event.type === type) {
        attempts += 1
        if (attempts <= times) throw new Error("ENOSPC: no space left on device")
      }
      return transition(taskId, event)
    }) satisfies TaskRecordStore["transition"],
  })
  return { attempts: () => attempts }
}

describe("TaskManager outcome guards", () => {
  for (const scenario of [
    { name: "team:11111111-1111-4111-8111-111111111111:owner", reason: "stop", text: "", response: "" },
    { name: "agent", reason: "stop", text: "", response: "[Incomplete return: no final message]" },
    { name: "agent", reason: "length", text: "partial", response: "[Incomplete return: output limit reached]\n\npartial" },
  ]) {
    test(`${scenario.name} ${scenario.reason}: distinguish silent parking from incomplete returns`, async () => {
      const { manager, store, inProcess } = makeManager({})
      const started = await manager.start(baseSpec({ name: scenario.name }))
      if (started.kind !== "started") throw new Error("expected started")
      const event = { type: "agent_end", messages: [{ role: "assistant", stopReason: scenario.reason,
        content: [{ type: "text", text: scenario.text }] }] } as unknown as Parameters<typeof agentEndOutcome>[0]
      const outcome = agentEndOutcome(event, undefined, "pre-tool progress")
      inProcess.handles.get(started.task_id)!.settle(outcome)
      await manager.waitFor(started.task_id)
      const record = store.load(started.task_id)!
      expect(record.status).toBe("completed")
      expect(record.final_response).toBe(scenario.response)
      const notice = buildCompletionMessage([buildCompletionDetails(record)])
      expect(notice.content.startsWith("incomplete return")).toBe(scenario.name === "agent")
    })
  }

  test("#given a running resident child #when suspension forgets its handle and the abort settles cancelled #then the record stays running+persisted_only and no waiter settles with a terminal", async () => {
    // given
    const { manager, store, inProcess } = makeManager({})
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    let settled: TaskRecord | undefined
    void manager.waitFor(taskId).then((record) => {
      settled = record
    })

    // when - suspension order: forget the handle, persist the record, THEN the abort settles
    manager.forget(taskId)
    store.transition(taskId, { type: "persist_only", timestamp: iso() })
    inProcess.handles.get(taskId)?.settle({ status: "cancelled" })
    await flush()

    // then
    const record = store.load(taskId)
    expect(record?.status).toBe("running")
    expect(record?.residency_state).toBe("persisted_only")
    expect(settled).toBeUndefined()
    expect(manager.waiterKeyCount()).toBe(1)
  })

  test("#given a suspended child #when the abort settles as an error outcome #then no error terminal lands on the record", async () => {
    // given
    const { manager, store, inProcess } = makeManager({})
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    manager.forget(taskId)
    store.transition(taskId, { type: "persist_only", timestamp: iso() })

    // when
    inProcess.handles.get(taskId)?.settle({
      status: "error",
      failure: { kind: "child-turn-failed", message: "aborted" },
    })
    await flush()

    // then
    const record = store.load(taskId)
    expect(record?.status).toBe("running")
    expect(record?.residency_state).toBe("persisted_only")
    expect(record?.error_message).toBeUndefined()
  })

  test("#given a suspended child #when a misleading success outcome settles late #then the record keeps running with no final response", async () => {
    // given
    const { manager, store, inProcess } = makeManager({})
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    manager.forget(taskId)
    store.transition(taskId, { type: "persist_only", timestamp: iso() })

    // when
    inProcess.handles.get(taskId)?.settle({ status: "completed", finalResponse: "done" })
    await flush()

    // then
    const record = store.load(taskId)
    expect(record?.status).toBe("running")
    expect(record?.residency_state).toBe("persisted_only")
    expect(record?.final_response).toBeUndefined()
  })

  test("#given a running child #when its outcome settles in the gap after forget but before persist_only lands #then the record is still untouched", async () => {
    // given
    const { manager, store, inProcess } = makeManager({})
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id

    // when - the tightest abort-during-suspend race: ownership is gone, residency not yet updated
    manager.forget(taskId)
    inProcess.handles.get(taskId)?.settle({ status: "cancelled" })
    await flush()

    // then
    const record = store.load(taskId)
    expect(record?.status).toBe("running")
    expect(record?.residency_state).toBe("resident")
  })

  test("#given a record disposed while running with its handle still mapped #when the abort settles cancelled #then the late outcome terminalizes the drained record", async () => {
    // given - the old shutdown-dispose shape: residency flips to disposed, status stays running,
    // and the abort's late outcome is the contracted terminalization path (chaos inv3)
    const { manager, store, inProcess } = makeManager({})
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    store.transition(taskId, { type: "dispose", timestamp: iso() })

    // when
    inProcess.handles.get(taskId)?.settle({ status: "cancelled" })
    await flush()

    // then
    const record = store.load(taskId)
    expect(record?.status).toBe("cancelled")
    expect(record?.residency_state).toBe("disposed")
  })

  test("#given a running resident child #when it completes normally #then the record completes and the waiter settles with the terminal record", async () => {
    // given
    const { manager, store, inProcess } = makeManager({})
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    const waiter = manager.waitFor(taskId)

    // when
    inProcess.handles.get(taskId)?.settle({ status: "completed", finalResponse: "done" })
    await flush()

    // then
    const record = await waiter
    expect(record.status).toBe("completed")
    expect(record.final_response).toBe("done")
    expect(store.load(taskId)?.status).toBe("completed")
  })
})

describe("TaskManager background intent", () => {
  test("#given a foreground child #when promoted to background #then notify_on_terminal round-trips through a store reload", async () => {
    // given
    const { manager, store, project } = makeManager({})
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    expect(store.load(taskId)?.notify_on_terminal).toBe(false)

    // when
    const promoted = manager.promoteToBackground(taskId)

    // then
    expect(promoted).toBe(true)
    const reloaded = createTaskRecordStore({ project_dir: project })
    expect(reloaded.load(taskId)?.notify_on_terminal).toBe(true)
    expect(manager.wasBackground(taskId)).toBe(true)
    expect(manager.promoteToBackground(taskId)).toBe(false)
  })

  test("#given a persisted background record #when a fresh manager over the same store is asked #then wasBackground reads the record alone", async () => {
    // given
    const first = makeManager({})
    const started = await first.manager.start(baseSpec({ run_in_background: true }))
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id

    // when
    const second = makeManager({ project: first.project })

    // then - the fresh manager never saw the spawn; only the persisted record can answer
    expect(second.manager.wasBackground(taskId)).toBe(true)
  })

  test("#given an unknown task id promoted in memory only #when queried #then wasBackground falls back to the in-memory set", () => {
    // given
    const { manager } = makeManager({})

    // when
    const promoted = manager.promoteToBackground("st_0000ffff")

    // then
    expect(promoted).toBe(true)
    expect(manager.wasBackground("st_0000ffff")).toBe(true)
  })

})

describe("TaskManager settled-run record writes", () => {
  test("#given the record cannot be written for a while (full disk) #when the run fails #then the fail write is retried until the record leaves running", async () => {
    // given
    const delays: number[] = []
    const { manager, store, inProcess } = makeManager({
      outcomeRetrySleep: async (ms) => {
        delays.push(ms)
      },
    })
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    const waiter = manager.waitFor(taskId)
    failWrites(store, "fail", 2)

    // when
    inProcess.handles.get(taskId)?.settle({
      status: "error",
      failure: { kind: "child-turn-failed", message: "database or disk is full" },
    })
    const record = await waiter

    // then
    expect(delays).toEqual([1_000, 2_000])
    expect(record.status).toBe("error")
    expect(store.load(taskId)?.error_message).toBe("database or disk is full")
  })

  test("#given the record cannot be written for a while #when the run completes #then the completion is retried and the answer is kept", async () => {
    // given
    const { manager, store, inProcess } = makeManager({ outcomeRetrySleep: async () => {} })
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    const waiter = manager.waitFor(taskId)
    failWrites(store, "complete", 1)

    // when
    inProcess.handles.get(taskId)?.settle({ status: "completed", finalResponse: "done" })
    const record = await waiter

    // then
    expect(record.status).toBe("completed")
    expect(record.final_response).toBe("done")
  })

  test("#given a fail write is being retried #when the manager stops owning the run #then the retry stops and leaves the record alone", async () => {
    // given
    let release: () => void = () => {}
    const { manager, store, inProcess } = makeManager({
      outcomeRetrySleep: () => new Promise<void>((resolve) => { release = resolve }),
    })
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    const writes = failWrites(store, "fail", Number.POSITIVE_INFINITY)
    inProcess.handles.get(taskId)?.settle({
      status: "error",
      failure: { kind: "child-turn-failed", message: "boom" },
    })
    await flush()

    // when
    manager.forget(taskId)
    release()
    await flush()

    // then
    expect(writes.attempts()).toBe(1)
    expect(store.load(taskId)?.status).toBe("running")
  })
})

describe("TaskManager self-woken turns", () => {
  test("#given a completed in-process child #when its own monitor wakes a turn #then the record runs again and the waiter gets that turn's report", async () => {
    // given
    const { manager, store, inProcess } = makeManager({})
    const started = await manager.start(baseSpec())
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    const fake = inProcess.handles.get(taskId)
    if (fake === undefined) throw new Error("expected handle")
    let active = true
    Object.assign(fake.handle, { isRunActive: () => active, adoptRun: () => { active = true } })
    fake.emit({ type: "agent_start" })
    expect(store.load(taskId)?.notification.run_epoch).toBe(0)
    active = false
    fake.settle({ status: "completed", finalResponse: "First export done; waiting for the rest." })
    await flush()
    expect(store.load(taskId)?.status).toBe("completed")

    // when
    fake.emit({ type: "agent_start" })

    // then
    const reopened = store.load(taskId)
    expect(reopened?.status).toBe("running")
    expect(reopened?.notification.run_epoch).toBe(1)
    const waiter = manager.waitFor(taskId)
    active = false
    fake.settle({ status: "completed", finalResponse: "All five exports done." })
    const record = await waiter
    expect(record.status).toBe("completed")
    expect(record.final_response).toBe("All five exports done.")
  })

  // A team member runs as its own process and wakes on its own inbox. Unadopted, its record kept the
  // first run's `completed` and answer all day, so the team's completion wake read it as already woken.
  test("#given a completed process child #when a team message wakes a turn #then the record runs again and closes with that turn's answer", async () => {
    // given
    const emitters = new Map<string, (event: unknown) => void>()
    const rpcRunner: ManagedRunner = {
      start: async (spec: ManagedStartSpec): Promise<ManagedChildHandle> => {
        const listeners = new Set<(event: unknown) => void>()
        const client = {
          stderrTail: "",
          send: () => Promise.resolve({ success: true }),
          onEvent: (listener: (event: unknown) => void) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          detach: () => listeners.clear(),
        } as unknown as RpcProtocolClient
        const child = Object.assign(new EventEmitter(), { pid: 4242 }) as unknown as ChildProcess
        const handle = createRpcChildHandle({ client, child, taskId: spec.taskId, heartbeatIntervalMs: 60_000, now: Date.now })
        await handle.startInitialPrompt(spec.prompt)
        emitters.set(spec.taskId, (event) => { for (const listener of listeners) listener(event) })
        return adaptRpcHandle(handle)
      },
    }
    const { manager, store } = makeManager({ process: rpcRunner as never })
    const started = await manager.start(baseSpec({ execution_mode: "process" }))
    if (started.kind !== "started") throw new Error("expected started")
    const taskId = started.task_id
    const emit = emitters.get(taskId)
    if (emit === undefined) throw new Error("expected rpc child")
    const turn = (text: string) => {
      emit({ type: "agent_start" })
      emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } })
      emit({ type: "agent_end", willRetry: false, messages: [] })
    }
    turn("Board item claimed; waiting on the verifier.")
    await flush()
    expect(store.load(taskId)?.status).toBe("completed")
    expect(store.load(taskId)?.notification.run_epoch).toBe(0)

    // when
    emit({ type: "agent_start" })

    // then
    const reopened = store.load(taskId)
    expect(reopened?.status).toBe("running")
    expect(reopened?.notification.run_epoch).toBe(1)
    const waiter = manager.waitFor(taskId)
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Defect fixed; board item closed." }], stopReason: "stop" } })
    emit({ type: "agent_end", willRetry: false, messages: [] })
    const record = await waiter
    expect(record.status).toBe("completed")
    expect(record.final_response).toBe("Defect fixed; board item closed.")
  })
})
