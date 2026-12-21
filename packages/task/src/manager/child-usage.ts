import type { UsageRecord } from "@earendil-works/pi-coding-agent"
import { log } from "@rubato/utils"

import { readUsage } from "../run-stats"
import type { TaskRecord } from "../state"
import type { ManagedChildEvent, ManagedChildListener } from "./child-handle"
import type { TaskManagerOptions } from "./types"

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function amount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

// Mirror the live sources behind AgentSession.getSessionStats. Never replay agent_end.messages,
// the child's saved transcript or cumulative run_stats when a resident child wakes or resumes.
function billedSource(event: ManagedChildEvent) {
  if (event.type === "message_end" && object(event.message)) {
    if (event.message.role === "assistant" || event.message.role === "toolResult") return event.message
  } else if (event.type === "entry_appended" && object(event.entry)) {
    // Includes a team member's subagents, cache warms and boundary compactions.
    const { type } = event.entry
    if (type === "usage" || type === "compaction" || type === "branch_summary") return event.entry
  } else if (event.type === "compaction_end" && object(event.result)) {
    return event.result
  }
  return undefined
}

// Pi sums the four buckets and cost.total directly. Fill missing buckets, not missing prices:
// no estimate from the selected model (which can differ from the responding model).
function normalizedUsage(source: Record<string, unknown>): UsageRecord["usage"] | undefined {
  const raw = source.usage
  if (!object(raw)) return undefined
  const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0, total } = readUsage(source)
  const tokens = input + output + cacheRead + cacheWrite
  if (!Number.isFinite(tokens) || (!tokens && !cost)) return undefined
  const prices = object(raw.cost) ? raw.cost : {}
  return {
    input, output, cacheRead, cacheWrite, totalTokens: total ?? tokens,
    ...(raw.cacheWrite1h !== undefined && { cacheWrite1h: amount(raw.cacheWrite1h) }),
    ...(raw.reasoning !== undefined && { reasoning: amount(raw.reasoning) }),
    ...(raw.imageOutput !== undefined && { imageOutput: amount(raw.imageOutput) }),
    cost: {
      input: amount(prices.input), output: amount(prices.output),
      cacheRead: amount(prices.cacheRead), cacheWrite: amount(prices.cacheWrite), total: cost,
      ...(prices.totalFromProvider === true && { totalFromProvider: true }),
    },
  }
}

export function createChildUsageListener(
  { task_id, parent_session_id, resolved_model }: Pick<TaskRecord, "task_id" | "parent_session_id" | "resolved_model">,
  append: TaskManagerOptions["onChildUsage"],
): ManagedChildListener | undefined {
  if (!append) return undefined
  const seen = new Set<string>()
  return (event) => {
    const source = billedSource(event)
    if (!source) return
    const usage = normalizedUsage(source)
    if (!usage) return
    const auxiliary = source.role === "toolResult" || event.type === "compaction_end" ||
      source.type === "compaction" || source.type === "branch_summary"
    const provider = auxiliary ? "Tools" : text(source.provider) ?? resolved_model?.provider
    const model = auxiliary ? "summaries" : text(source.responseModel) ?? text(source.model) ?? resolved_model?.model_id
    if (!provider || !model) return
    // Distinct calls can have identical token counts and timestamps. Only deduplicate stable IDs.
    const id = event.type === "entry_appended" ? text(source.id) : text(source.responseId)
    if (id) {
      const key = [event.type, provider, model, id].join(":")
      if (seen.has(key)) return
      seen.add(key)
    }
    try {
      append(parent_session_id, { kind: "subagent", provider, model, usage, note: task_id })
    } catch (error) {
      // A closing parent must not turn the child's successful generation into a failed run.
      log("rubato task usage append failed", { taskId: task_id, error: String(error) })
    }
  }
}
