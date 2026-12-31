import type { RubatoConfig } from "@rubato/config-core"

import type { AgentDefinition } from "../../agents"
import { listTaskAgents } from "./agent-list"
import type { TaskAgentInfo } from "./types"

export const TASK_PROMPT_SNIPPET = "Start one child agent via tier ('standard' default, or 'deep') or an explicit model/preset; use AgentSend to continue an existing child."

export const TASK_PROMPT_GUIDELINES: readonly string[] = [
  "Start one child agent by omitting `model`/`preset` and using `tier` ('standard' default, or 'deep') to pick from Settings › Models, or pass an explicit `model` or `preset` per Skill(model-guide). Omit `effort` normally; the configured model default applies.",
  "Spawns are asynchronous and return an agentId immediately; completion arrives as a notification. Do not wait on the child in this turn.",
  "Continue an existing child with AgentSend(agentId=\"st_...\", message=\"...\"); Agent always spawns.",
  "Completion arrives as a status pointer plus a result file path; read that file instead of peeking the child. Use AgentCancel to end a child.",
  "Pass summary (one line, <=80 chars) on every spawn: the user's footer/widget UI shows it instead of the raw prompt, so it should say WHAT was delegated.",
]

type DescriptionInput = {
  readonly rubatoConfig: RubatoConfig
  readonly agents: Readonly<Record<string, AgentDefinition>>
}

export function buildTaskToolDescription(input: DescriptionInput): string {
  const agents = listTaskAgents(input.agents)
  const contract =
    "Start one child agent by omitting `model`/`preset` and using `tier` ('standard' default, or 'deep') to pick from Settings › Models, or pass an explicit `model` or `preset` per Skill(model-guide). Omit `effort` normally; the configured model default applies."
  return `${contract}

${renderTargetSection(agents)}

Spawns are asynchronous and return an agentId immediately. Completion arrives as a notification.
Pass summary (one line, <=80 chars) so the footer/widget UI shows what was delegated.
AgentSend continues an existing child; Agent always spawns.
Completion arrives as a status pointer plus a result file path; read that file instead of peeking the child. AgentCancel ends a child.
Prompts MUST be in English.`
}

function renderTargetSection(
  agents: readonly TaskAgentInfo[],
): string {
  const modelLine =
    "`model` is a complete provider/model id from the live host registry. The tool schema lists admitted values; missing models fail closed with model_unavailable and there is no fallback."
  const first = agents[0]
  if (first === undefined) {
    return `${modelLine}
No presets are currently loaded; omit \`model\` to auto-pick via \`tier\`, or pass an explicit \`model\`.`
  }
  const presetNames = agents.map((agent) => agent.name).join(", ")
  return `${modelLine}
\`preset\` invokes a loaded named agent. Available presets: ${presetNames}. CORRECT: Agent(preset="${first.name}", prompt="...")`
}
