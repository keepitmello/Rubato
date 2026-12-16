import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

/** Settings > Models > Computer use, served by src/computer-use/service.mjs. */
const COMPUTER_USE_ROUTE = "/rubato/computer-use";

export type ComputerUseThinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ComputerUseTier = "fast" | "standard" | "deep" | "visual";
export type ComputerUseTierModels = Record<ComputerUseTier, string | null>;
export type ComputerUseTierThinking = Record<ComputerUseTier, ComputerUseThinking | null>;

export interface ComputerUseSettingsStatus {
  readonly supported: boolean;
  readonly models?: ComputerUseTierModels;
  readonly defaultModels?: ComputerUseTierModels;
  readonly resolvedAutoModels?: ComputerUseTierModels;
  readonly thinking?: ComputerUseThinking;
  readonly defaultThinking?: ComputerUseThinking;
  readonly thinkingByTier?: ComputerUseTierThinking;
  readonly defaultThinkingByTier?: ComputerUseTierThinking;
  readonly resolvedAutoThinking?: Record<ComputerUseTier, ComputerUseThinking>;
  readonly configPath: string;
  readonly configError: "invalid" | "unreadable" | null;
  readonly platform: string;
  readonly installed: {
    readonly cuaDriver: boolean;
  };
}

export interface ComputerUseSettingsPatch {
  readonly models?: Partial<ComputerUseTierModels>;
  readonly thinking?: ComputerUseThinking;
  readonly thinkingByTier?: Partial<ComputerUseTierThinking>;
}

function call(environmentId: EnvironmentId | null, action: string, body: Record<string, unknown> = {}) {
  return postRubato<ComputerUseSettingsStatus>(
    environmentId,
    COMPUTER_USE_ROUTE,
    action,
    body,
    "computer use settings",
  );
}

export const rubatoComputerUseSettings = {
  diagnostics: (env: EnvironmentId, health: Record<string, unknown>) =>
    postRubato<Record<string, unknown>>(env, COMPUTER_USE_ROUTE, "diagnostics", health, "computer use diagnostics"),
  status: (env: EnvironmentId | null) => call(env, "status"),
  update: (env: EnvironmentId | null, patch: ComputerUseSettingsPatch) =>
    call(env, "update", patch as Record<string, unknown>),
};
