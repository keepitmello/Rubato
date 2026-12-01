import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

/** Settings > General > Browser agent, served by src/browser-agent/service.mjs. */
const BROWSER_AGENT_ROUTE = "/rubato/browser-agent";

export type BrowserAgentBackend = "aside" | "ego";
export type BrowserAgentThinking = "minimal" | "low" | "medium" | "high";

export interface BrowserAgentSettingsStatus {
  readonly backend: BrowserAgentBackend;
  readonly savedBackend: BrowserAgentBackend | null;
  readonly effectiveBackend: BrowserAgentBackend;
  readonly defaultBackend: BrowserAgentBackend;
  readonly asideSupported: boolean;
  readonly egoModel: string | null;
  readonly defaultEgoModel: string | null;
  readonly egoThinking: BrowserAgentThinking;
  readonly defaultEgoThinking: BrowserAgentThinking;
  readonly configPath: string;
  readonly configError: "invalid" | "unreadable" | null;
  readonly platform: string;
  readonly installed: {
    readonly aside: boolean;
    readonly ego: boolean;
  };
}

export interface BrowserAgentSettingsPatch {
  readonly backend?: BrowserAgentBackend;
  readonly egoModel?: string | null;
  readonly egoThinking?: BrowserAgentThinking;
}

function call(environmentId: EnvironmentId | null, action: string, body: Record<string, unknown> = {}) {
  return postRubato<BrowserAgentSettingsStatus>(
    environmentId,
    BROWSER_AGENT_ROUTE,
    action,
    body,
    "browser agent settings",
  );
}

export const rubatoBrowserAgentSettings = {
  status: (env: EnvironmentId | null) => call(env, "status"),
  update: (env: EnvironmentId | null, patch: BrowserAgentSettingsPatch) =>
    call(env, "update", patch as Record<string, unknown>),
};
