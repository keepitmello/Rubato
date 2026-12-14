import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

/** Settings > General > Browser agent, served by src/browser-agent/service.mjs. */
const BROWSER_AGENT_ROUTE = "/rubato/browser-agent";

export type BrowserAgentBackend = "aside" | "ego";
export type BrowserAgentThinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type BrowserAgentTier = "fast" | "standard" | "deep" | "visual";

export type BrowserAgentTierModels = Record<BrowserAgentTier, string | null>;
export type BrowserAgentTierThinking = Record<BrowserAgentTier, BrowserAgentThinking | null>;

export interface BrowserAgentSettingsStatus {
  readonly backend: BrowserAgentBackend;
  readonly savedBackend?: BrowserAgentBackend | null;
  readonly effectiveBackend: BrowserAgentBackend;
  readonly defaultBackend: BrowserAgentBackend;
  readonly asideSupported: boolean;
  readonly validBackends?: readonly BrowserAgentBackend[];
  readonly egoModel?: string | null;
  readonly defaultEgoModel?: string | null;
  readonly egoModels?: BrowserAgentTierModels;
  readonly defaultEgoModels?: BrowserAgentTierModels;
  readonly resolvedAutoModels?: BrowserAgentTierModels;
  readonly egoThinking?: BrowserAgentThinking;
  readonly defaultEgoThinking?: BrowserAgentThinking;
  readonly egoThinkingByTier?: BrowserAgentTierThinking;
  readonly defaultEgoThinkingByTier?: BrowserAgentTierThinking;
  readonly resolvedAutoThinking?: Record<BrowserAgentTier, BrowserAgentThinking>;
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
  readonly egoModels?: Partial<BrowserAgentTierModels>;
  readonly egoThinking?: BrowserAgentThinking;
  readonly egoThinkingByTier?: Partial<BrowserAgentTierThinking>;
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
