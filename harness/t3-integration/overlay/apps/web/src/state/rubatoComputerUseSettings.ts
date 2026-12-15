import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

/** Settings > Models > Computer use, served by src/computer-use/service.mjs. */
const COMPUTER_USE_ROUTE = "/rubato/computer-use";

export interface ComputerUseSettingsStatus {
  readonly allowVisualCrops: boolean;
  readonly supported: boolean;
  readonly desktopModels: Record<"main" | "light", readonly string[]>;
  readonly agyOnly: readonly string[];
  readonly configPath: string;
  readonly configError: "invalid" | "unreadable" | null;
  readonly platform: string;
  readonly installed: {
    readonly cuaDriver: boolean;
  };
}

export interface ComputerUseSettingsPatch {
  readonly allowVisualCrops?: boolean;
}

export function desktopModelSummary(status: ComputerUseSettingsStatus) {
  const names = (["main", "light"] as const).map(tier => `${tier}: ${status.desktopModels[tier].join(", ") || "—"}`);
  if (status.agyOnly.length) names.push(`${status.agyOnly.join(", ")}: Agy only. Add a Pi model to Browser & Computer use. Agy cannot enforce the desktop tool allowlist and remains available for browser and lead work.`);
  return names.join(" · ");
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
  diagnostics: (env: EnvironmentId, fields: Record<string, unknown>) =>
    postRubato<Record<string, unknown>>(env, COMPUTER_USE_ROUTE, "diagnostics", fields, "desktop diagnostics"),
  status: (env: EnvironmentId | null) => call(env, "status"),
  update: (env: EnvironmentId | null, patch: ComputerUseSettingsPatch) =>
    call(env, "update", patch as Record<string, unknown>),
};
