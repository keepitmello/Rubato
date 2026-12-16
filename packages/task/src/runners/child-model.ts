import { launchProductModel } from "@rubato/model-core"
import { asSenpiThinkingLevel } from "../senpi/thinking-level"
import { agyModelSlug, isAgyAgentModel, isAgyEffort } from "./agy/agy-models"
import type { ChildModelControl, ChildSetModelInput } from "./types"
import type { TaskRecord } from "../state"

export class ChildModelError extends Error {
  constructor(message: string, readonly kind: "invalid_arguments" | "incompatible_runner" = "invalid_arguments") {
    super(message)
  }
}

export function childRunnerFamily(model: string): "pi" | "agy" {
  return /^agy\//i.test(model.trim()) ? "agy" : "pi"
}

export function canSetChildModel(record: TaskRecord, handle?: ChildModelControl): boolean {
  if (record.killed || record.status === "cancelled" || record.status === "lost") return false
  if (handle) return typeof handle.setModel === "function"
  return childRunnerFamily(record.model) === "pi" && record.status !== "pending" && record.status !== "running"
}

// Split Pi references on the first slash only: model ids can contain further slashes.
export function childModel(input: ChildSetModelInput, runner: "pi" | "agy"): ChildSetModelInput {
  const model = typeof input?.model === "string" ? input.model.trim() : ""
  if (!/^[\w.-]+\/[^\s/]+(?:\/[^\s/]+)*$/u.test(model) || model.startsWith("-")) {
    throw new ChildModelError("Expected a provider/model id.")
  }
  if (childRunnerFamily(model) !== runner) {
    throw new ChildModelError("Cannot change runner family on a live child.", "incompatible_runner")
  }
  const effort = input.effort
  const normalized = runner === "agy" ? `agy/${agyModelSlug(model)}` : model
  if (runner === "agy" && !isAgyAgentModel(normalized)) throw new ChildModelError("Unknown AGY model.")
  if (effort === undefined) return { model: normalized }
  if (typeof effort !== "string" || (runner === "agy" ? !isAgyEffort(normalized, effort) : asSenpiThinkingLevel(effort) !== effort)) {
    throw new ChildModelError("Unsupported thinking level.")
  }
  return { model: normalized, effort }
}

export function piModelTarget(input: ChildSetModelInput) {
  const target = childModel(input, "pi")
  const launched = launchProductModel(target.model)
  const slash = launched.indexOf("/")
  return {
    target,
    provider: launched.slice(0, slash),
    modelId: launched.slice(slash + 1),
    level: asSenpiThinkingLevel(target.effort),
  }
}
