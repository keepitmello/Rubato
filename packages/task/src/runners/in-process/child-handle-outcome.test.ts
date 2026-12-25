import { describe, expect, test } from "bun:test"

import { createChildHandle, type ChildSession, type ChildSessionEvent, type ChildSessionListener } from "./child-handle"

type EmittingSessionControls = {
  readonly session: ChildSession
  readonly lastText: { value: string | undefined }
  emit(event: ChildSessionEvent): void
  resolvePrompt(): void
}

// Controllable ChildSession that also emits subscribed events, so turn outcomes can be driven the
// way a real senpi AgentSession drives them: message_end events first, then prompt() resolution.
function createEmittingSession(sessionId = "child-session-1"): EmittingSessionControls {
  const listeners = new Set<ChildSessionListener>()
  const lastText = { value: undefined as string | undefined }
  let settle: (() => void) | undefined
  const session: ChildSession = {
    sessionId,
    prompt() {
      return new Promise<void>((resolve) => {
        settle = resolve
      })
    },
    async steer() {},
    async followUp() {},
    async abort() {},
    subscribe(listener: ChildSessionListener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getLastAssistantText() {
      return lastText.value
    },
    dispose() {},
  }
  return {
    session,
    lastText,
    emit: (event) => {
      for (const listener of listeners) listener(event)
    },
    resolvePrompt: () => settle?.(),
  }
}

function assistantEnd(text: string, stopReason: string, errorMessage?: string): ChildSessionEvent {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: text.length > 0 ? [{ type: "text", text }] : [],
      stopReason,
      ...(errorMessage === undefined ? {} : { errorMessage }),
    },
  } as ChildSessionEvent
}

describe("createChildHandle turn outcomes", () => {
  test("#given a turn ending with a stopReason error message #when the prompt resolves #then the outcome is an error carrying the provider message", async () => {
    // given a child whose provider request failed; senpi surfaces this as an event, prompt() resolves cleanly
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "review this" })

    // when the failed turn settles
    fake.emit(assistantEnd("", "error", "upstream gateway timeout"))
    fake.resolvePrompt()
    const outcome = await handle.waitForIdle()

    // then the failure is NOT recorded as a silent empty completion
    expect(outcome.status).toBe("error")
    if (outcome.status !== "error") throw new Error("expected error outcome")
    expect(outcome.failure.message).toContain("upstream gateway timeout")
  })

  test("#given a turn that produces no assistant output at all #when the prompt resolves #then the outcome is an error, never completed with empty text", async () => {
    // given a child that hung and settled without a single assistant message
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "review this" })

    // when the silent turn settles
    fake.resolvePrompt()
    const outcome = await handle.waitForIdle()

    // then
    expect(outcome.status).toBe("error")
    if (outcome.status !== "error") throw new Error("expected error outcome")
    expect(outcome.failure.message).toContain("no assistant output")
  })

  test("#given a turn whose last assistant message stopped normally without text #when the prompt resolves #then it completes with no final message", async () => {
    // given a child that thought and then ended its turn without writing (a teammate parking to wait)
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "review this" })

    // when the textless turn settles
    fake.emit(assistantEnd("working", "toolUse"))
    fake.emit(assistantEnd("", "stop"))
    fake.resolvePrompt()
    const outcome = await handle.waitForIdle()

    // then
    expect(outcome).toEqual({ status: "completed", finalResponse: "" })
  })

  test("preserves partial text and signals output truncation", async () => {
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "review this" })
    fake.emit(assistantEnd("partial", "length"))
    fake.resolvePrompt()
    expect(await handle.waitForIdle()).toEqual({ status: "completed", finalResponse: "partial", incomplete: "length" })
  })

  test("#given a turn cut off at the length limit without text #when the prompt resolves #then it stays an error", async () => {
    // given
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "review this" })

    // when
    fake.emit(assistantEnd("", "length"))
    fake.resolvePrompt()
    const outcome = await handle.waitForIdle()

    // then
    expect(outcome.status).toBe("error")
  })

  test("#given a revived child whose new turn produces nothing #when the revive turn resolves #then the stale previous response is NOT reused as a fresh completion", async () => {
    // given a first turn that completed with real output
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "first run" })
    fake.emit(assistantEnd("first verdict", "stop"))
    fake.lastText.value = "first verdict"
    fake.resolvePrompt()
    expect(await handle.waitForIdle()).toEqual({ status: "completed", finalResponse: "first verdict" })

    // when a revive turn produces no new output
    await handle.followUp("re-emit your verdict")
    fake.resolvePrompt()
    const outcome = await handle.waitForIdle()

    // then the previous run's text must not masquerade as the revive result
    expect(outcome.status).toBe("error")
  })

  test("#given a healthy turn with assistant text #when the prompt resolves #then the outcome completes with this turn's text", async () => {
    // given
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "do the work" })

    // when
    fake.emit(assistantEnd("all done", "stop"))
    fake.resolvePrompt()

    // then
    expect(await handle.waitForIdle()).toEqual({ status: "completed", finalResponse: "all done" })
  })

  test("#given a 1st draft bounced by the handoff-return gate #when attempt 2 completes #then finalResponse contains only attempt 2", async () => {
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "audit module" })

    fake.emit(assistantEnd("x".repeat(900), "stop"))
    fake.emit({
      type: "entry_appended",
      entry: { type: "custom", customType: "rubato.handoff-return-bounce", data: { chars: 900, lines: 1 } },
    } as ChildSessionEvent)
    fake.emit({
      type: "message_end",
      message: { role: "custom", customType: "rubato-handoff-return-gate", content: "shorten" },
    } as ChildSessionEvent)
    fake.emit(assistantEnd("Fixed timeout bug. Details: checks/audit.md", "stop"))
    fake.resolvePrompt()

    expect(await handle.waitForIdle()).toEqual({
      status: "completed",
      finalResponse: "Fixed timeout bug. Details: checks/audit.md",
    })
  })

  test("#given a 1st draft bounced by the handoff-return gate #when attempt 2 settles without emitting a new assistant message #then rejected draft 1 does not leak from getLastAssistantText", async () => {
    const fake = createEmittingSession()
    const handle = createChildHandle({ taskId: "task-1", session: fake.session, promptText: "audit module" })
    const draft1 = "x".repeat(900)

    fake.emit(assistantEnd(draft1, "stop"))
    fake.lastText.value = draft1
    fake.emit({
      type: "entry_appended",
      entry: { type: "custom", customType: "rubato.handoff-return-bounce", data: { chars: 900, lines: 1 } },
    } as ChildSessionEvent)
    fake.emit({
      type: "message_end",
      message: { role: "custom", customType: "rubato-handoff-return-gate", content: "shorten" },
    } as ChildSessionEvent)
    fake.resolvePrompt()

    const outcome = await handle.waitForIdle()
    expect(outcome.status).toBe("error")
    if (outcome.status !== "error") throw new Error("expected error outcome")
    expect(outcome.failure.kind).toBe("child-turn-failed")
    expect(outcome.failure.message).toContain("no assistant output")
  })
})
