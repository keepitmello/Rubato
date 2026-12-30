import { EventEmitter } from "node:events"
import type { ChildProcess } from "node:child_process"
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent"
import { describe, expect, test } from "bun:test"

import type { RunnerOutcome } from "../in-process/child-handle"
import type { RpcChildHandle } from "../types"
import { createRpcChildHandle } from "./handle"
import type { RpcProtocolClient } from "./protocol-client"

type RpcHandleWithTerminalFacts = RpcChildHandle & {
  terminalAssistantMessage():
    | { readonly text?: string; readonly stopReason?: string; readonly errorMessage?: string }
    | undefined
  wasAbortedByUser(): boolean
  waitForOutcome(): Promise<RunnerOutcome>
}

function createHarness(): {
  readonly handle: RpcHandleWithTerminalFacts
  readonly emit: (event: AgentSessionEvent) => void
  readonly closeChild: (code: number | null, signal?: NodeJS.Signals | null) => void
} {
  const child = Object.assign(new EventEmitter(), { pid: 4242 }) as unknown as ChildProcess
  const listeners = new Set<(event: AgentSessionEvent) => void>()
  const client = {
    stderrTail: "",
    send: () => Promise.resolve({ success: true }),
    onEvent: (listener: (event: AgentSessionEvent) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    detach: () => listeners.clear(),
  } as unknown as RpcProtocolClient
  const handle = createRpcChildHandle({
    client,
    child,
    taskId: "st_00000001",
    heartbeatIntervalMs: 60_000,
    now: () => 1,
  }) as RpcHandleWithTerminalFacts
  return {
    handle,
    emit: (event) => {
      for (const listener of listeners) listener(event)
    },
    closeChild: (code, signal = null) => {
      ;(child as unknown as EventEmitter).emit("close", code, signal)
    },
  }
}

function event(value: unknown): AgentSessionEvent {
  return value as AgentSessionEvent
}

describe("createRpcChildHandle terminal turn observation", () => {
  test("#given an assistant provider error followed by terminal agent_end #when idle settles #then text and failure fields are retained", async () => {
    // given
    const harness = createHarness()

    // when
    harness.emit(event({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "partial" }],
        stopReason: "error",
        errorMessage: "401 unauthorized; re-authenticate",
      },
    }))
    harness.emit(event({ type: "agent_end", willRetry: false }))
    await harness.handle.waitForIdle()

    // then
    expect(harness.handle.terminalAssistantMessage()).toEqual({
      text: "partial",
      stopReason: "error",
      errorMessage: "401 unauthorized; re-authenticate",
    })
    expect(harness.handle.lastAssistantText()).toBe("partial")
    expect(harness.handle.wasAbortedByUser()).toBe(false)
    await harness.handle.dispose()
  })

  test("#given an explicit abort command #when the handle records it #then manager classification can distinguish user cancellation", async () => {
    // given
    const harness = createHarness()

    // when
    await harness.handle.abort()

    // then
    expect(harness.handle.wasAbortedByUser()).toBe(true)
    await harness.handle.dispose()
  })

  test("#given a completed resident turn #when a follow-up revives it #then terminal facts reset for the new turn while last text remains available", async () => {
    // given
    const harness = createHarness()
    harness.emit(event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "first" }], stopReason: "stop" },
    }))
    harness.emit(event({ type: "agent_end", willRetry: false }))
    await harness.handle.waitForIdle()

    // when
    await harness.handle.followUp("second")

    // then
    expect(harness.handle.terminalAssistantMessage()).toBeUndefined()
    expect(harness.handle.lastAssistantText()).toBe("first")
    expect(harness.handle.wasAbortedByUser()).toBe(false)
    await harness.handle.dispose()
  })
})

describe("createRpcChildHandle turns the child starts on its own", () => {
  const turn = (harness: ReturnType<typeof createHarness>, text: string) => {
    harness.emit(event({ type: "agent_start" }))
    harness.emit(event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" },
    }))
    harness.emit(event({ type: "agent_end", willRetry: false, messages: [] }))
  }

  test("#given a settled run #when the child wakes from its inbox and the turn is adopted #then the outcome is that turn's answer", async () => {
    // given
    const harness = createHarness()
    await harness.handle.followUp("start")
    expect(harness.handle.isRunActive?.()).toBe(true)
    turn(harness, "First pass done; waiting for the verifier.")
    await harness.handle.waitForIdle()
    expect(harness.handle.isRunActive?.()).toBe(false)

    // when
    harness.handle.adoptRun?.()
    expect(harness.handle.isRunActive?.()).toBe(true)
    const next = harness.handle.waitForOutcome()
    turn(harness, "Verifier's defect fixed and pushed.")

    // then
    await expect(next).resolves.toMatchObject({ status: "completed", finalResponse: "Verifier's defect fixed and pushed." })
    expect(harness.handle.isRunActive?.()).toBe(false)
    await harness.handle.dispose()
  })

  test("#given a handle reattached to a resting child #when nothing started a turn #then no run is tracked, so its next own turn can be adopted", async () => {
    const harness = createHarness()
    expect(harness.handle.isRunActive?.()).toBe(false)
    await harness.handle.dispose()
  })

  test("#given an RPC child with pending background work #when agent_end arrives #then it stays open until the wake's turn finishes", async () => {
    const child = Object.assign(new EventEmitter(), { pid: 4343 }) as unknown as ChildProcess
    const listeners = new Set<(event: AgentSessionEvent) => void>()
    let terminalPending = { active: 1, undelivered: 0 }
    const client = {
      stderrTail: "",
      exited: false,
      send: (command: { readonly type?: string; readonly name?: string }) => {
        if (command.type === "extension_request" && command.name === "rubato.terminal.pending-work") {
          return Promise.resolve({ success: true, data: terminalPending })
        }
        return Promise.resolve({ success: true, data: { active: 0, undelivered: 0 } })
      },
      onEvent: (listener: (event: AgentSessionEvent) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      detach: () => listeners.clear(),
    } as unknown as RpcProtocolClient
    const handle = createRpcChildHandle({
      client,
      child,
      taskId: "st_00000099",
      heartbeatIntervalMs: 60_000,
      now: () => Date.now(),
      hold: { pollMs: 5, settleMs: 30, stuckDeliveryMs: 500 },
    }) as RpcHandleWithTerminalFacts
    const emit = (ev: unknown) => {
      for (const listener of listeners) listener(ev as AgentSessionEvent)
    }

    await handle.followUp("run probe")
    const outcome = handle.waitForOutcome()
    emit({ type: "agent_start" })
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Waiting on bash_1." }], stopReason: "stop" } })
    emit({ type: "agent_end", willRetry: false, messages: [] })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(handle.isRunActive?.()).toBe(true)

    // Job exits and wakes the child with the real answer before the hold expires.
    terminalPending = { active: 0, undelivered: 0 }
    emit({ type: "agent_start" })
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Probe finished: OK." }], stopReason: "stop" } })
    emit({ type: "agent_end", willRetry: false, messages: [] })
    await expect(outcome).resolves.toMatchObject({ status: "completed", finalResponse: "Probe finished: OK." })
    expect(handle.isRunActive?.()).toBe(false)
    await handle.dispose()
  })

  test("#given an RPC child whose pending work clears without a wake #when settle grace expires #then it settles", async () => {
    const child = Object.assign(new EventEmitter(), { pid: 4344 }) as unknown as ChildProcess
    const listeners = new Set<(event: AgentSessionEvent) => void>()
    let terminalPending = { active: 0, undelivered: 1 }
    const client = {
      stderrTail: "",
      exited: false,
      send: (command: { readonly type?: string; readonly name?: string }) => {
        if (command.type === "extension_request" && command.name === "rubato.terminal.pending-work") {
          return Promise.resolve({ success: true, data: terminalPending })
        }
        return Promise.resolve({ success: true, data: { active: 0, undelivered: 0 } })
      },
      onEvent: (listener: (event: AgentSessionEvent) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      detach: () => listeners.clear(),
    } as unknown as RpcProtocolClient
    const handle = createRpcChildHandle({
      client,
      child,
      taskId: "st_00000100",
      heartbeatIntervalMs: 60_000,
      now: () => Date.now(),
      hold: { pollMs: 5, settleMs: 40, stuckDeliveryMs: 500 },
    }) as RpcHandleWithTerminalFacts
    const emit = (ev: unknown) => {
      for (const listener of listeners) listener(ev as AgentSessionEvent)
    }

    await handle.followUp("run check")
    const outcome = handle.waitForOutcome()
    emit({ type: "agent_start" })
    emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Waiting on bash_2." }], stopReason: "stop" } })
    emit({ type: "agent_end", willRetry: false, messages: [] })
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(handle.isRunActive?.()).toBe(true)
    terminalPending = { active: 0, undelivered: 0 }
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(handle.isRunActive?.()).toBe(true)
    await expect(outcome).resolves.toMatchObject({ status: "completed", finalResponse: "Waiting on bash_2." })
    await handle.dispose()
  })

  test("#given a tracked turn #when adoption is asked again #then the turn already tracked is kept", async () => {
    const harness = createHarness()
    await harness.handle.followUp("go")
    const tracked = harness.handle.waitForOutcome()
    harness.handle.adoptRun?.()
    turn(harness, "Done.")
    await expect(tracked).resolves.toMatchObject({ status: "completed", finalResponse: "Done." })
    await harness.handle.dispose()
  })

  test("#given an RPC child bounced by handoff-return gate #when attempt 1 ends #then handle stays open and settles only on attempt 2", async () => {
    const harness = createHarness()
    await harness.handle.followUp("ship the fix")
    const tracked = harness.handle.waitForOutcome()
    let settled = false
    void tracked.then(() => { settled = true })

    // Attempt 1 emits over-limit draft, then handoff-return gate appends bounce marker BEFORE agent_end
    harness.emit(event({ type: "agent_start" }))
    harness.emit(event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "X".repeat(900) }], stopReason: "stop" },
    }))
    harness.emit(event({
      type: "entry_appended",
      entry: { type: "custom", customType: "rubato.handoff-return-bounce", data: { chars: 900, lines: 1 } },
    }))
    harness.emit(event({ type: "agent_end", willRetry: false, messages: [] }))
    await Promise.resolve()
    expect(settled).toBe(false)
    expect(harness.handle.isRunActive?.()).toBe(true)

    // Attempt 2 emits compact fact card and settles
    harness.emit(event({ type: "agent_start" }))
    harness.emit(event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "Fixed retries. 10/10 tests pass. Details: checks/retries.md" }], stopReason: "stop" },
    }))
    harness.emit(event({ type: "agent_end", willRetry: false, messages: [] }))

    await expect(tracked).resolves.toEqual({
      status: "completed",
      finalResponse: "Fixed retries. 10/10 tests pass. Details: checks/retries.md",
    })
    expect(harness.handle.isRunActive?.()).toBe(false)
    await harness.handle.dispose()
  })

  test("#given an RPC child bounced by handoff-return gate #when child exits cleanly before attempt 2 emits text #then rejected draft 1 does not leak", async () => {
    const harness = createHarness()
    await harness.handle.followUp("ship the fix")
    const tracked = harness.handle.waitForOutcome()

    harness.emit(event({ type: "agent_start" }))
    harness.emit(event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "X".repeat(900) }], stopReason: "stop" },
    }))
    harness.emit(event({
      type: "entry_appended",
      entry: { type: "custom", customType: "rubato.handoff-return-bounce", data: { chars: 900, lines: 1 } },
    }))
    harness.emit(event({ type: "agent_end", willRetry: false, messages: [] }))
    harness.closeChild(0)

    const settled = await tracked
    expect(settled.status).toBe("error")
    if (settled.status !== "error") throw new Error("expected error outcome")
    expect(settled.failure.kind).toBe("child-turn-failed")
    expect(harness.handle.lastAssistantText()).toBeUndefined()
    await harness.handle.dispose()
  })

  test("#given an RPC child bounced by handoff-return gate #when attempt 2 resends draft 1 verbatim with empty agent_end.messages #then attempt 2 completes with the verbatim text", async () => {
    const harness = createHarness()
    const draft1 = "X".repeat(900)
    await harness.handle.followUp("ship the fix")
    const tracked = harness.handle.waitForOutcome()

    harness.emit(event({ type: "agent_start" }))
    harness.emit(event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: draft1 }], stopReason: "stop" },
    }))
    harness.emit(event({
      type: "entry_appended",
      entry: { type: "custom", customType: "rubato.handoff-return-bounce", data: { chars: 900, lines: 1 } },
    }))
    harness.emit(event({ type: "agent_end", willRetry: false, messages: [] }))

    harness.emit(event({ type: "agent_start" }))
    harness.emit(event({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: draft1 }], stopReason: "stop" },
    }))
    harness.emit(event({ type: "agent_end", willRetry: false, messages: [] }))

    await expect(tracked).resolves.toEqual({
      status: "completed",
      finalResponse: draft1,
    })
    expect(harness.handle.isRunActive?.()).toBe(false)
    await harness.handle.dispose()
  })
})
