import type { RpcCommand } from "@earendil-works/pi-coding-agent"
import { log } from "@rubato/utils"
import { ChildModelError, piModelTarget } from "../child-model"
import type { ChildSetModelInput, ChildSetModelResult } from "../types"
import { isBusyChildRejection } from "./delivery-semantics"
import { RpcCommandError } from "./errors"
import type { RpcProtocolClient } from "./protocol-client"

export function rpcModelControl(client: RpcProtocolClient, taskId: string) {
  const listeners = new Set<(result: ChildSetModelResult) => void>()
  let pending: ChildSetModelInput | undefined
  let boundary = 0
  let tail: Promise<void> | undefined
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = (tail ?? Promise.resolve()).then(operation)
    const done = result.then(() => {}, () => {})
    tail = done
    void done.then(() => { if (tail === done) tail = undefined })
    return result
  }

  const request = async (command: RpcCommand) => {
    const response = await client.send(command)
    if (!response.success) {
      if (command.type === "get_available_thinking_levels" && /unknown|unsupported|not supported|not implemented/i.test(response.error)) return
      if (/model not found|invalid thinking level/i.test(response.error)) throw new ChildModelError(response.error)
      throw new RpcCommandError(command.type, response.error)
    }
    return response
  }
  const state = async () => {
    const response = await request({ type: "get_state" })
    if (response?.command !== "get_state") throw new Error("Could not verify child model.")
    return response.data
  }

  const apply = async (input: ChildSetModelInput): Promise<ChildSetModelResult> => {
    const { target, provider, modelId, level } = piModelTarget(input)
    const before = await state()
    await request({ type: "set_model", provider, modelId })
    try {
      if (level !== undefined) {
        const levels = await request({ type: "get_available_thinking_levels" })
        if (levels?.command === "get_available_thinking_levels" && !levels.data.levels.includes(level)) {
          throw new ChildModelError("Unsupported thinking level for this model.")
        }
        await request({ type: "set_thinking_level", level })
      }
      const applied = await state()
      if (applied.model?.provider !== provider || applied.model.id !== modelId ||
        (level !== undefined && applied.thinkingLevel !== level)) {
        throw new Error("Child did not apply the requested model and thinking level.")
      }
      return { ...target, ...(applied.thinkingLevel && { effort: applied.thinkingLevel }) }
    } catch (error) {
      // Levels are model-dependent. Restore the previous selection if the second step fails.
      if (before.model) {
        await request({ type: "set_model", provider: before.model.provider, modelId: before.model.id })
        if (before.thinkingLevel) await request({ type: "set_thinking_level", level: before.thinkingLevel })
      }
      throw error
    }
  }

  const retry = () => serialize(async () => {
    if (!pending) return
    try {
      const applied = await apply(pending)
      pending = undefined
      for (const notify of listeners) notify(applied)
    } catch (error) {
      if (isBusyChildRejection(error)) return
      pending = undefined
      log("senpi-task deferred child model change failed", { taskId, error: String(error) })
    }
  })

  return {
    setModel: (input: ChildSetModelInput) => serialize(async () => {
      const { target } = piModelTarget(input)
      const startedAt = boundary
      try {
        const applied = await apply(target)
        pending = undefined
        return applied
      } catch (error) {
        if (!isBusyChildRejection(error)) throw error
        pending = target
        // agent_end may have crossed the busy response on the wire.
        if (startedAt !== boundary) void retry()
        return { ...target, pending: true }
      }
    }),
    onDeferredModelApplied(listener: (result: ChildSetModelResult) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    pendingModel: () => pending,
    onIdle() {
      boundary++
      if (pending) void retry()
    },
    settling: () => tail,
  }
}
