import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "./rubatoHttp";

/** Settings › Chat › Voice input, served by the voice module (src/voice/settings.mjs). */
const VOICE_SETTINGS_ROUTE = "/rubato/voice/settings";

export interface VoiceSettingsStatus {
  readonly configPath: string;
  /** voice.json exists but is not JSON this page can merge into. */
  readonly configError: "invalid" | "unreadable" | null;
  /** Built-in gateway or a personal OpenAI key is ready: the composer microphone works. */
  readonly ready: boolean;
  /** "custom-key": personal OpenAI key; "gateway": built-in Rubato voice; "unavailable": neither configured. */
  readonly mode?: "custom-key" | "gateway" | "unavailable";
  readonly gatewayUrl?: string | null;
  readonly model: string | null;
  readonly defaultModel: string;
  readonly apiKey: {
    /** "settings": saved here. "environment": OPENAI_API_KEY of the app. */
    readonly source: "settings" | "environment" | null;
    /** First and last characters only. */
    readonly preview: string | null;
  };
  readonly shortcutToken: string | null;
  /** What dictation listens for now (language codes), whether they were saved here, and the Mac's own. */
  readonly languages: ReadonlyArray<string>;
  readonly languagesSaved: boolean;
  readonly defaultLanguages: ReadonlyArray<string>;
}

function call(environmentId: EnvironmentId | null, action: string, body: Record<string, unknown> = {}) {
  return postRubato<VoiceSettingsStatus>(environmentId, VOICE_SETTINGS_ROUTE, action, body, "voice settings");
}

export const rubatoVoiceSettings = {
  status: (env: EnvironmentId | null) => call(env, "status"),
  saveApiKey: (env: EnvironmentId | null, openaiApiKey: string | null) => call(env, "save", { openaiApiKey }),
  saveModel: (env: EnvironmentId | null, model: string) => call(env, "save", { model }),
  /** `null` goes back to this Mac's languages. */
  saveLanguages: (env: EnvironmentId | null, languages: string | null) => call(env, "save", { languages }),
  rotateToken: (env: EnvironmentId | null) => call(env, "rotate-token"),
};
