import { AGENT_EFFORTS } from "@rubato/agent-core"
import type { AgentError, AgentHost, ResolvedAgentSpec } from "@rubato/agent-core"
import { resolveAgentRequest } from "@rubato/agent-core"
import type { AgentToolResult, AgentToolUpdateCallback } from "@earendil-works/pi-coding-agent"

import { createSenpiAgentHost } from "../host/senpi-agent-host"
import { agentPresetCatalog, closedModelCatalog } from "./catalogs"
import type { TaskToolEffort, TaskToolParamsStatic } from "./params"
import { startedDetails } from "./result-details"
import { backgroundStartText } from "./start-presentation"
import type { TaskToolContext, TaskToolDeps, TaskToolDetails } from "./types"

type TaskExecute = (
  toolCallId: string,
  params: TaskToolParamsStatic,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback<TaskToolDetails> | undefined,
  ctx: TaskToolContext,
) => Promise<AgentToolResult<TaskToolDetails>>

function result(text: string, details: TaskToolDetails): AgentToolResult<TaskToolDetails> {
  return { content: [{ type: "text", text }], details }
}

function invalidArguments(message: string, status = "invalid_arguments"): AgentToolResult<TaskToolDetails> {
  return result(message, { agentId: "", status, mode: "spawn", reason: message })
}

export function buildTaskExecute(deps: TaskToolDeps): TaskExecute {
  return async (_toolCallId, params, signal, _onUpdate, ctx) => {
    if (signal?.aborted) {
      const reason = "Parent aborted before spawn"
      return result(reason, { agentId: "", status: "cancelled", mode: "spawn", reason })
    }

    const catalogs = {
      models: deps.models ?? closedModelCatalog(),
      presets: agentPresetCatalog(deps.agents),
    }
    let effectiveModel = params.model
    let effectiveEffort = params.effort
    if (effectiveModel === undefined && params.preset === undefined && deps.resolveSeatModel !== undefined) {
      const rawTier = params.tier as string | undefined
      const seat = rawTier === "deep" || rawTier === "main" ? "subagentMain" : "subagentLight"
      const picked = deps.resolveSeatModel({ seat, availableModels: catalogs.models.list?.() ?? [] })
      if (picked !== undefined) {
        effectiveModel = picked.model
        if (
          effectiveEffort === undefined
          && typeof picked.effort === "string"
          && (AGENT_EFFORTS as readonly string[]).includes(picked.effort)
        ) {
          effectiveEffort = picked.effort as TaskToolEffort
        }
      } else if (params.tier !== undefined) {
        return invalidArguments(
          `No eligible model is configured or available for Agent tier '${params.tier}' in Settings › Models (configured models may all be out of quota). Check your model-guide notes/rules or pass an explicit model override.`,
          "model_unavailable",
        )
      }
    }
    const resolved = resolveAgentRequest({
      prompt: params.prompt,
      ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
      ...(params.preset === undefined ? {} : { preset: params.preset }),
      ...(effectiveEffort === undefined ? {} : { effort: effectiveEffort }),
      ...(params.summary === undefined ? {} : { summary: params.summary }),
    }, catalogs)
    if (!resolved.ok) return invalidArguments(resolved.error.message, resolved.error.code)

    // fast is not an admission input. Attach it only when requested so an omitted or false
    // value leaves the resolved spec byte-identical to today.
    const spec = params.fast === true ? { ...resolved.value, fast: true } : resolved.value

    const host = deps.host ?? hostFromDeps(deps, ctx)
    try {
      const handle = await host.spawn(spec)
      return spawnedResult(deps, spec, handle.agentId)
    } catch (error) {
      return spawnFailure(error)
    }
  }
}

function hostFromDeps(deps: TaskToolDeps, ctx: TaskToolContext): AgentHost {
  const parentSessionId = () => ctx.sessionManager.getSessionId()
  return createSenpiAgentHost({
    manager: deps.manager,
    models: deps.models ?? closedModelCatalog(),
    parentSessionId,
    depth: () => (deps.resolveAncestry?.(parentSessionId())?.depth ?? 0) + 1,
    rootSessionId: () => deps.resolveAncestry?.(parentSessionId())?.rootSessionId ?? parentSessionId(),
    agents: deps.agents,
    rubatoConfig: deps.rubatoConfig,
  })
}

function spawnedResult(
  deps: TaskToolDeps,
  spec: ResolvedAgentSpec,
  agentId: string,
): AgentToolResult<TaskToolDetails> {
  const record = deps.manager.get(agentId)
  const status: "pending" | "running" = record?.status === "pending" ? "pending" : "running"
  const name = record?.name ?? agentId
  const started = {
    kind: "started" as const,
    task_id: agentId,
    status,
    name,
    ...(record?.resolved_model === undefined ? {} : { resolved_model: record.resolved_model }),
  }
  return result(
    backgroundStartText(started, { taskSummary: spec.summary }),
    startedDetails(started, {
      prompt: spec.prompt,
      ...(spec.summary === undefined ? {} : { summary: spec.summary }),
      ...(spec.preset === undefined ? {} : { preset: spec.preset }),
      ...(spec.preset === undefined ? { model: spec.model } : {}),
    }, record?.execution_mode === "process" ? "process" : "in-process"),
  )
}

function spawnFailure(error: unknown): AgentToolResult<TaskToolDetails> {
  const code = isAgentError(error) ? error.code : "invalid_request"
  const message = error instanceof Error ? error.message : "Agent spawn failed"
  return result(message, { agentId: "", status: code, mode: "spawn", reason: message })
}

function isAgentError(error: unknown): error is AgentError & Error {
  return error instanceof Error && "code" in error && (
    error.code === "invalid_request" || error.code === "model_unavailable" || error.code === "preset_unavailable"
  )
}
