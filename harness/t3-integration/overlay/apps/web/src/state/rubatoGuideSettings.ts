import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

/** Settings > Models > Rubato Guide, served by src/models/service.mjs. */
const MODELS_ROUTE = "/rubato/models";

export interface RubatoGuideModelStatus {
  readonly model: string | null;
  readonly effectiveModel: string | null;
  readonly defaultModel: string;
  readonly configPath: string;
  readonly configError: "invalid" | "unreadable" | null;
}

function call(environmentId: EnvironmentId | null, action: string, body: Record<string, unknown> = {}) {
  return postRubato<RubatoGuideModelStatus>(environmentId, MODELS_ROUTE, action, body, "guide model settings");
}

export const rubatoGuideSettings = {
  status: (env: EnvironmentId | null) => call(env, "guide-status"),
  update: (env: EnvironmentId | null, model: string | null) => call(env, "guide-update", { model }),
};
