import { describe, expect, it } from "bun:test"

import type { SessionShutdownEvent } from "@earendil-works/pi-coding-agent"
import type { TaskRunStats } from "@rubato/task"

import { taskRecord } from "./event-bridge.test-fixtures"
import { wireHarness } from "./event-bridge.test-harness"
import { LIVE_MESSAGE_REQUEST, TASK_SNAPSHOT_REQUEST, USER_CHILD_MESSAGE_TYPE } from "./task-rpc-bridge"
import { boundedTaskOutput } from "./task-rpc-codec"

describe("event-bridge native task telemetry and controls", () => {
  it("#given durable and live task facts #when session_start emits a snapshot #then RPC preserves every available fact without inventing fields", async () => {
    const completed = taskRecord({
      task_id: "st_completed",
      status: "completed",
      child_session_id: "child-session-completed",
      final_response: "Completed result",
      run_stats: {
        runtime_ms: 2_500,
        turns: 3,
        tool_calls: 4,
        output_tokens: 200,
        total_tokens: 1_200,
        generation_ms: 1_500,
        tokens_per_second: 133.3,
        cost_usd: 0.12,
        cache_hit_rate_last: 0.5,
        cache_hit_rate_run: 0.4,
      },
    })
    const failed = taskRecord({
      task_id: "st_failed",
      status: "error",
      child_session_id: "child-session-failed",
      error_message: "Child failed",
    })
    const running = taskRecord({
      task_id: "st_running",
      status: "running",
      child_session_id: "child-session-running",
    })
    const liveRunStats: TaskRunStats = {
      runtime_ms: 1_000,
      turns: 1,
      tool_calls: 2,
      output_tokens: 25,
      total_tokens: 125,
      generation_ms: 700,
      tokens_per_second: 35.7,
    }
    const { pi } = wireHarness("parent-session", {
      records: {
        [completed.task_id]: completed,
        [failed.task_id]: failed,
        [running.task_id]: running,
      },
      liveRunStats: { [running.task_id]: liveRunStats },
      withRpc: true,
    })

    await pi.dispatch("session_start", {}, {})

    const event = pi.rpcEvents.find((entry) => entry.name === "rubato.task.updated")
    const tasks = (event?.data as { tasks?: Array<Record<string, unknown>> } | undefined)?.tasks ?? []
    expect(tasks.find((task) => task.task_id === completed.task_id)).toMatchObject({
      child_session_id: "child-session-completed",
      final_response: "Completed result",
      run_stats: completed.run_stats,
    })
    expect(tasks.find((task) => task.task_id === failed.task_id)).toMatchObject({
      child_session_id: "child-session-failed",
      error_message: "Child failed",
    })
    expect(tasks.find((task) => task.task_id === running.task_id)).toMatchObject({
      child_session_id: "child-session-running",
      run_stats: liveRunStats,
    })
  })

  it("#given a live child subscription #when tool progress arrives #then RPC emits one updated live_progress snapshot", async () => {
    const running = taskRecord({ task_id: "st_live", status: "running" })
    const { pi, emitChildEvent } = wireHarness("parent-session", {
      records: { [running.task_id]: running },
      withRpc: true,
    })
    await pi.dispatch("session_start", {}, {})
    const initialCount = pi.rpcEvents.length

    emitChildEvent(running.task_id, {
      type: "tool_execution_start",
      toolName: "read",
      args: { path: "src/task.ts" },
    })

    expect(pi.rpcEvents).toHaveLength(initialCount + 1)
    expect(pi.rpcEvents.at(-1)).toMatchObject({
      name: "rubato.task.updated",
      data: {
        parent_session_id: "parent-session",
        tasks: [
          {
            task_id: "st_live",
            live_progress: {
              current_tool: expect.stringContaining("read"),
              turns: 0,
            },
          },
        ],
      },
    })
  })

  it("#given running, waiting, foreign and suspended children #when the host asks for pending work #then only this session's executing work counts", async () => {
    const running = taskRecord({ task_id: "st_running", status: "running" })
    const queued = taskRecord({ task_id: "st_queued", status: "pending" })
    const waiting = taskRecord({
      task_id: "st_waiting",
      status: "completed",
      notification: { run_epoch: 0, notified_epoch: 0 },
    })
    const suspended = taskRecord({ task_id: "st_suspended", status: "running", residency_state: "rpc_detached" })
    const foreign = taskRecord({
      task_id: "st_foreign",
      status: "running",
      parent_session_id: "other-session",
      root_session_id: "other-session",
    })
    const { pi, invokeRpc } = wireHarness("parent-session", {
      records: {
        [running.task_id]: running,
        [queued.task_id]: queued,
        [waiting.task_id]: waiting,
        [suspended.task_id]: suspended,
        [foreign.task_id]: foreign,
      },
      withRpc: true,
    })
    await pi.dispatch("session_start", {}, {})

    await expect(invokeRpc("rubato.task.pending-work", {})).resolves.toEqual({
      active: 2,
      undelivered: 0,
      tasks: [
        { task_id: "st_running", status: "running" },
        { task_id: "st_queued", status: "pending" },
      ],
    })
  })

  it("#given completions not yet handed to the lead #when pending work is asked #then they count as undelivered until delivered", async () => {
    let queued = 1
    const owed = taskRecord({ task_id: "st_owed", status: "completed", notification: { run_epoch: 1, notified_epoch: 0 } })
    const delivered = taskRecord({ task_id: "st_delivered", status: "error", notification: { run_epoch: 1, notified_epoch: 1 } })
    const failed = taskRecord({
      task_id: "st_failed",
      status: "completed",
      notification: { run_epoch: 1, notified_epoch: 0, notification_failed_epoch: 1 },
    })
    const cancelled = taskRecord({ task_id: "st_cancelled", status: "cancelled", notification: { run_epoch: 1, notified_epoch: 0 } })
    const sync = taskRecord({ task_id: "st_sync", status: "completed", notify_on_terminal: false })
    const { pi, invokeRpc } = wireHarness("parent-session", {
      records: Object.fromEntries([owed, delivered, failed, cancelled, sync].map((record) => [record.task_id, record])),
      withRpc: true,
      queuedInjections: () => queued,
    })
    await pi.dispatch("session_start", {}, {})

    await expect(invokeRpc("rubato.task.pending-work", {})).resolves.toMatchObject({ active: 0, undelivered: 2 })
    queued = 0
    await expect(invokeRpc("rubato.task.pending-work", {})).resolves.toMatchObject({ active: 0, undelivered: 1 })
  })

  it("#given a modern Senpi RPC API #when the bridge wires #then output send and cancel handlers reuse session-scoped task semantics", async () => {
    const current = taskRecord({ task_id: "st_current", status: "running" })
    const foreign = taskRecord({
      task_id: "st_foreign",
      status: "running",
      parent_session_id: "other-session",
      root_session_id: "other-session",
    })
    const { pi, rpcHandlers, invokeRpc, sendCalls, cancelCalls } = wireHarness("parent-session", {
      records: { [current.task_id]: current, [foreign.task_id]: foreign },
      withRpc: true,
    })

    expect([...rpcHandlers.keys()].sort()).toEqual([
      "rubato.task.cancel",
      "rubato.task.control",
      "rubato.task.live-message",
      "rubato.task.output",
      "rubato.task.pending-work",
      "rubato.task.send",
      "rubato.task.snapshot",
    ])
    await pi.dispatch("session_start", {}, {})

    await expect(
      invokeRpc("rubato.task.send", {
        to: current.task_id,
        message: "UI steering received",
      }),
    ).resolves.toMatchObject({
      kind: "steered",
      task_id: current.task_id,
      status: "running",
    })
    expect(sendCalls).toEqual([
      {
        idOrName: current.task_id,
        message: "UI steering received",
        deliverAs: "steer",
        resumePersisted: true,
        callerSessionId: "parent-session",
      },
    ])

    await expect(invokeRpc("rubato.task.send", { to: current.task_id })).resolves.toMatchObject({
      kind: "invalid_arguments",
    })
    await expect(invokeRpc("rubato.task.send", null)).resolves.toMatchObject({
      kind: "invalid_arguments",
    })
    await expect(
      invokeRpc("rubato.task.output", {
        task_id: current.task_id,
        mode: "stream",
      }),
    ).resolves.toMatchObject({
      kind: "invalid_arguments",
    })
    await expect(
      invokeRpc("rubato.task.cancel", {
        task_id: current.task_id,
        reason: 42,
      }),
    ).resolves.toMatchObject({
      kind: "invalid_arguments",
    })
    await expect(
      invokeRpc("rubato.task.cancel", {
        task_id: foreign.task_id,
        reason: "wrong parent",
      }),
    ).resolves.toEqual({ kind: "not_found", reason: "Task not found." })
    expect(cancelCalls).toHaveLength(0)

    await expect(
      invokeRpc("rubato.task.cancel", {
        task_id: current.task_id,
        reason: "Stop from panel",
      }),
    ).resolves.toMatchObject({
      kind: "cancelled",
      task_id: current.task_id,
    })
    expect(cancelCalls).toEqual([{ idOrName: current.task_id, reason: "Stop from panel" }])

    await expect(
      invokeRpc("rubato.task.output", {
        task_id: current.task_id,
        mode: "status",
      }),
    ).resolves.toMatchObject({
      kind: "status",
      snapshot: {
        task_id: current.task_id,
        status: "cancelled",
      },
    })
    const output = await invokeRpc("rubato.task.output", {
      task_id: current.task_id,
      mode: "status",
    }) as { snapshot?: Record<string, unknown> }
    expect(output.snapshot).not.toHaveProperty("agentId")
    expect(JSON.stringify(output)).not.toContain("known_agents")
    expect(JSON.stringify(output)).not.toContain("agentId")
  })

  it("#given a person messages a child from a panel #when the send reaches the child #then the lead gets a note without a turn", async () => {
    const current = taskRecord({ task_id: "st_current", status: "running", task_summary: "Review the draft" })
    const foreign = taskRecord({
      task_id: "st_foreign",
      status: "running",
      parent_session_id: "other-session",
      root_session_id: "other-session",
    })
    const { pi, invokeRpc, records } = wireHarness("parent-session", {
      records: { [current.task_id]: current, [foreign.task_id]: foreign },
      withRpc: true,
    })
    await pi.dispatch("session_start", {}, {})

    await invokeRpc("rubato.task.send", { to: current.task_id, message: "Skip Q3, focus on Q4" })
    await invokeRpc("rubato.task.send", { to: foreign.task_id, message: "not yours" })
    await invokeRpc("rubato.task.send", { to: current.task_id })

    expect(pi.messages).toHaveLength(1)
    expect(pi.messages[0]?.options).toEqual({ triggerTurn: false })
    expect(pi.messages[0]?.message).toMatchObject({
      customType: USER_CHILD_MESSAGE_TYPE,
      display: true,
      details: { task_id: "st_current", kind: "steered" },
    })
    const content = String(pi.messages[0]?.message.content)
    expect(content).toContain("st_current (Review the draft)")
    expect(content).toContain("Skip Q3, focus on Q4")
    expect(records[current.task_id]?.notification.user_direct_epoch).toBe(current.notification.run_epoch)
  })

  it("#given a child writing a message #when a panel asks for it #then it gets the partial message until the message ends", async () => {
    const running = taskRecord({ task_id: "st_writing", status: "running" })
    const foreign = taskRecord({
      task_id: "st_other",
      status: "running",
      parent_session_id: "other-session",
      root_session_id: "other-session",
    })
    const { pi, invokeRpc, emitChildEvent } = wireHarness("parent-session", {
      records: { [running.task_id]: running, [foreign.task_id]: foreign },
      withRpc: true,
    })
    await pi.dispatch("session_start", {}, {})
    const ask = (task_id: string) => invokeRpc(LIVE_MESSAGE_REQUEST, { task_id })

    await expect(ask(running.task_id)).resolves.toMatchObject({ kind: "live-message", message: null })
    const partial = { role: "assistant", content: [{ type: "text", text: "Half a sen" }] }
    emitChildEvent(running.task_id, { type: "message_start", message: { role: "assistant", content: [] } })
    emitChildEvent(running.task_id, { type: "message_update", message: partial })
    await expect(ask(running.task_id)).resolves.toMatchObject({ message: partial })
    // A user message or a tool result is not the child's writing.
    emitChildEvent(running.task_id, { type: "message_start", message: { role: "toolResult", content: [] } })
    await expect(ask(running.task_id)).resolves.toMatchObject({ message: partial })
    emitChildEvent(running.task_id, { type: "message_end", message: partial })
    await expect(ask(running.task_id)).resolves.toMatchObject({ message: null })
    await expect(ask(foreign.task_id)).resolves.toMatchObject({ kind: "not_found" })
  })

  it("#given a child that settled after its change event went out #when a host asks for the snapshot #then it gets the current state of this session's children", async () => {
    const running = taskRecord({ task_id: "st_asked", status: "running" })
    const foreign = taskRecord({
      task_id: "st_foreign",
      status: "running",
      parent_session_id: "other-session",
      root_session_id: "other-session",
    })
    const { pi, records, emitStoreMutation, invokeRpc } = wireHarness("parent-session", {
      records: { [running.task_id]: running, [foreign.task_id]: foreign },
      withRpc: true,
    })
    await pi.dispatch("session_start", {}, {})
    records[running.task_id] = taskRecord({ ...running, status: "completed", final_response: "done" })
    emitStoreMutation()
    const emitted = pi.rpcEvents.filter((entry) => entry.name === "rubato.task.updated").at(-1)?.data

    // Nothing changes from here, so nothing is emitted again; the answer is the state, not a replay.
    const answer = (await invokeRpc(TASK_SNAPSHOT_REQUEST, {})) as { parent_session_id?: string; tasks?: Array<Record<string, unknown>> }
    expect(answer).toEqual(emitted as typeof answer)
    expect(answer.parent_session_id).toBe("parent-session")
    expect(answer.tasks?.map((task) => [task.task_id, task.status])).toEqual([[running.task_id, "completed"]])
  })

  it("#given a live child subscription #when the task settles #then the bridge unsubscribes and ignores later child events", async () => {
    const running = taskRecord({ task_id: "st_settles", status: "running" })
    const { pi, records, emitStoreMutation, emitChildEvent, subscriberCount } = wireHarness("parent-session", {
      records: { [running.task_id]: running },
      withRpc: true,
    })
    await pi.dispatch("session_start", {}, {})
    expect(subscriberCount(running.task_id)).toBe(1)

    records[running.task_id] = taskRecord({
      ...running,
      status: "completed",
      final_response: "done",
    })
    emitStoreMutation()
    const settledEventCount = pi.rpcEvents.length

    expect(subscriberCount(running.task_id)).toBe(0)
    emitChildEvent(running.task_id, {
      type: "tool_execution_start",
      toolName: "read",
    })
    expect(pi.rpcEvents).toHaveLength(settledEventCount)
  })

  it("#given a live child subscription #when the session shuts down #then every task RPC listener is disposed", async () => {
    const running = taskRecord({ task_id: "st_shutdown", status: "running" })
    const { pi, subscriberCount } = wireHarness("parent-session", {
      records: { [running.task_id]: running },
      withRpc: true,
    })
    await pi.dispatch("session_start", {}, {})
    expect(subscriberCount(running.task_id)).toBe(1)

    await pi.dispatch(
      "session_shutdown",
      { type: "session_shutdown", reason: "quit" } as SessionShutdownEvent,
      {},
    )

    expect(subscriberCount(running.task_id)).toBe(0)
  })
})

describe("rubato.task.* adapter field mapping", () => {
  it("#given public Agent output details #when bounded for panel RPC #then the snapshot exposes task_id not agentId", () => {
    const mapped = boundedTaskOutput({
      kind: "status",
      snapshot: {
        agentId: "st_panel",
        status: "running",
        output: "hello",
      },
    })
    expect(mapped).toMatchObject({
      kind: "status",
      snapshot: { task_id: "st_panel", status: "running", output: "hello" },
    })
    expect(JSON.stringify(mapped)).not.toContain("agentId")
    expect(JSON.stringify(mapped)).not.toContain("known_agents")
  })
})
