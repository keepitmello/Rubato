import { describe, expect, test } from "bun:test"
import type { ChildProcess } from "node:child_process"
import { EventEmitter } from "node:events"
import type { RpcCommand } from "@earendil-works/pi-coding-agent"
import { adaptInProcessHandle, adaptRpcHandle } from "../manager/child-handle"
import { createRestoredChildHandle, type ChildSession } from "./in-process/child-handle"
import { createRpcChildHandle } from "./rpc/handle"
import type { RpcProtocolClient } from "./rpc/protocol-client"
import type { ChildSetModelResult } from "./types"

const target = { model: "openrouter/vendor/next", effort: "high" }
function rpcFixture() {
  let busy = false
  let model = { provider: "test", id: "prior" }
  let thinkingLevel = "low"
  const sent: RpcCommand[] = []
  const events = new EventEmitter()
  const client = {
    onEvent: (listener: () => void) => events.on("event", listener),
    detach: () => events.removeAllListeners(),
    async send(command: RpcCommand) {
      sent.push(command)
      const response = (data?: unknown) => ({ success: true, command: command.type, data })
      switch (command.type) {
        case "get_state": return response({ model, thinkingLevel })
        case "get_available_thinking_levels": return response({ levels: ["low", "high"] })
        case "set_model":
          if (busy) return { success: false, error: "Agent is already processing." }
          model = { provider: command.provider, id: command.modelId }
          return response(model)
        case "set_thinking_level": thinkingLevel = command.level; break
      }
      return response()
    },
  }
  const handle = adaptRpcHandle(createRpcChildHandle({
    client: client as unknown as RpcProtocolClient, child: new EventEmitter() as unknown as ChildProcess,
    taskId: "st_00000001", now: Date.now, heartbeatIntervalMs: 60_000,
  }))
  return {
    handle, sent, state: () => ({ model, thinkingLevel }),
    busy: () => { busy = true },
    idle: () => { busy = false; events.emit("event", { type: "agent_end", willRetry: false, messages: [] }) },
  }
}

describe("live Pi child model selection", () => {
  test("RPC verifies the new model and effort without prompting", async () => {
    const { handle, sent } = rpcFixture()
    try {
      expect(await handle.setModel!(target)).toEqual(target)
      expect(sent).toContainEqual({ type: "set_model", provider: "openrouter", modelId: "vendor/next" })
      expect(sent.map(({ type }) => type)).toEqual(["get_state", "set_model", "get_available_thinking_levels", "set_thinking_level", "get_state"])
    } finally { await handle.dispose() }
  })

  test("a busy RPC child defers until agent_end and applies before the next prompt", async () => {
    const { handle, busy, idle, sent } = rpcFixture()
    const applied: ChildSetModelResult[] = []
    handle.onDeferredModelApplied!((result) => applied.push(result))
    try {
      busy()
      expect(await handle.setModel!(target)).toEqual({ ...target, pending: true })
      expect(handle.pendingModel!()).toEqual(target)
      expect(applied).toEqual([])
      idle()
      await handle.followUp("next")
      expect(handle.pendingModel!()).toBeUndefined()
      expect(applied).toEqual([target])
      expect(sent.at(-1)?.type).toBe("prompt")
    } finally { await handle.dispose() }
  })

  test("invalid Pi ids and AGY never reach the child, and an unavailable effort rolls back", async () => {
    const { handle, sent, state } = rpcFixture()
    const before = state()
    try {
      for (const model of ["agy/main/gemini-4-neon", "malformed", "provider//id"]) {
        await expect(handle.setModel!({ model })).rejects.toThrow()
      }
      expect(sent).toHaveLength(0)
      await expect(handle.setModel!({ ...target, effort: "xhigh" })).rejects.toThrow(/thinking level/)
      expect(state()).toEqual(before)
    } finally { await handle.dispose() }
  })

  test("in-process changes use the session's own model registry and level selector", async () => {
    const selection: unknown[] = []
    const session = {
      sessionId: "session", getLastAssistantText: () => "", subscribe: () => () => {}, dispose() {},
      modelRuntime: { getModel: (provider: string, id: string) => ({ provider, id }) },
      setModel: async (value: unknown) => { selection.push(value) },
      setThinkingLevel: (level: string) => { selection.push(level) },
      getAvailableThinkingLevels: () => ["high"],
    } as unknown as ChildSession
    const handle = adaptInProcessHandle(createRestoredChildHandle({ session, taskId: "st_00000002" }))
    try {
      expect(await handle.setModel!(target)).toEqual(target)
      expect(selection).toEqual([{ provider: "openrouter", id: "vendor/next" }, "high"])
    } finally { await handle.dispose() }
  })
})
