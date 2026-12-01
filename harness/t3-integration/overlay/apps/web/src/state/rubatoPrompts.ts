import type { EnvironmentId } from "@t3tools/contracts";
import { postRubato } from "./rubatoHttp";

export interface UserAgentsPromptState {
  readonly path: string;
  readonly text: string;
  readonly exists: boolean;
}

export interface LeadSystemPromptState {
  readonly path: string;
  readonly text: string;
  readonly defaultText: string;
  readonly isCustom: boolean;
}

export interface RubatoPromptsState {
  readonly agents: UserAgentsPromptState;
  readonly lead: LeadSystemPromptState;
}

function call<T>(
  environmentId: EnvironmentId | null,
  action: string,
  body: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  return postRubato<T>(environmentId, "/rubato/prompts", action, body, "prompt settings", signal);
}

export const rubatoPrompts = {
  state: (environmentId: EnvironmentId | null, signal?: AbortSignal) =>
    call<RubatoPromptsState>(environmentId, "state", {}, signal),
  saveAgents: (environmentId: EnvironmentId | null, text: string) =>
    call<RubatoPromptsState>(environmentId, "save-agents", { text }),
  saveLead: (environmentId: EnvironmentId | null, text: string) =>
    call<RubatoPromptsState>(environmentId, "save-lead", { text }),
  resetLead: (environmentId: EnvironmentId | null) =>
    call<RubatoPromptsState>(environmentId, "reset-lead"),
  openAgents: (environmentId: EnvironmentId | null) =>
    call<{ readonly path: string }>(environmentId, "open-agents"),
};
