import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

const MODELS_ROUTE = "/rubato/models";

export type ImageDefaultModel = "gpt" | "nano-banana-3";
export type ImageKeySource = "settings" | "auth" | "voice" | "memory" | "environment" | null;

export interface ImageKeyStatus {
  readonly configured: boolean;
  readonly source: ImageKeySource;
  readonly preview: string | null;
}

export interface ImageSettingsStatus {
  readonly configPath: string;
  readonly defaultModel: ImageDefaultModel;
  readonly openaiApiKey: ImageKeyStatus;
  readonly geminiApiKey: ImageKeyStatus;
  readonly codexFallbackReady: boolean;
}

function call(environmentId: EnvironmentId | null, action: string, body: Record<string, unknown> = {}) {
  return postRubato<ImageSettingsStatus>(environmentId, MODELS_ROUTE, action, body, "image settings");
}

export const rubatoImageSettings = {
  status: (env: EnvironmentId | null) => call(env, "images-status"),
  save: (
    env: EnvironmentId | null,
    patch: {
      readonly defaultModel?: ImageDefaultModel;
      readonly openaiApiKey?: string | null;
      readonly geminiApiKey?: string | null;
    },
  ) => call(env, "images-save", patch),
};
