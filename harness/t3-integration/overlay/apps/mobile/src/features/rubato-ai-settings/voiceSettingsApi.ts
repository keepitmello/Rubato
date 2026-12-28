// Mobile API client and pure helpers for Rubato Mac voice settings (/rubato/voice/settings/*).
import type { EnvironmentId } from "@t3tools/contracts";

import { postRubato } from "../companions/rubatoHttp";

const VOICE_SETTINGS_ROUTE = "/rubato/voice/settings";
const CONNECTION_WAIT_MS = 15_000;

export type VoiceLiveProvider = "auto" | "elevenlabs" | "openai" | "macos";
export const VOICE_LIVE_PROVIDERS: readonly VoiceLiveProvider[] = ["auto", "elevenlabs", "openai", "macos"];

export interface VoiceKeyStatus {
  readonly source: "settings" | "environment" | "config-file" | null;
  readonly preview: string | null;
}

export interface VoiceSettingsStatus {
  readonly configPath: string;
  readonly configError: "invalid" | "unreadable" | null;
  readonly ready: boolean;
  readonly mode?: "custom-key" | "gateway" | "unavailable";
  readonly gatewayUrl?: string | null;
  readonly model: string | null;
  readonly defaultModel: string;
  readonly liveProvider?: VoiceLiveProvider;
  readonly effectiveLiveProvider?: "elevenlabs" | "openai" | "macos";
  readonly macosSpeech?: {
    readonly supported: boolean;
  };
  readonly apiKey: VoiceKeyStatus;
  readonly elevenlabsApiKey?: VoiceKeyStatus;
  readonly shortcutToken: string | null;
  readonly languages: ReadonlyArray<string>;
  readonly languagesSaved: boolean;
  readonly defaultLanguages: ReadonlyArray<string>;
}

export type MicrophonePermission = "checking" | "granted" | "ask" | "denied";

export function toMicrophonePermission(response: {
  readonly granted: boolean;
  readonly canAskAgain: boolean;
}): MicrophonePermission {
  return response.granted ? "granted" : response.canAskAgain ? "ask" : "denied";
}

export function voiceProviderLabel(provider: VoiceLiveProvider | "elevenlabs" | "openai" | "macos"): string {
  if (provider === "elevenlabs") return "ElevenLabs";
  if (provider === "openai") return "OpenAI";
  if (provider === "macos") return "macOS (On-Device)";
  return "Auto";
}

export function voiceStatusBadge(status: Pick<VoiceSettingsStatus, "mode" | "ready" | "apiKey">): {
  readonly label: string;
  readonly tone: "success" | "warning" | "muted";
} {
  if (status.mode === "gateway") return { label: "Built-in", tone: "success" };
  if (status.ready) return { label: "Ready", tone: "success" };
  if (status.apiKey.source === null) return { label: "Needs setup", tone: "warning" };
  return { label: "Not set up", tone: "muted" };
}

export function voiceStatusDescription(
  status: Pick<VoiceSettingsStatus, "mode" | "effectiveLiveProvider">,
): string {
  if (status.effectiveLiveProvider === "macos") {
    return "Companion calls use macOS on-device speech recognition on your paired Mac.";
  }
  if (status.mode === "gateway") {
    return "Built-in Rubato live dictation on your Mac. No personal API key is needed.";
  }
  if (status.effectiveLiveProvider === "openai") {
    return "Live dictation uses OpenAI on your paired Mac.";
  }
  return "Live dictation uses ElevenLabs on your paired Mac.";
}

export function voiceKeySummary(key: VoiceKeyStatus | undefined, fallback = "Not set"): string {
  if (!key || key.source === null) return fallback;
  if (key.source === "settings") return key.preview ? `Saved · ${key.preview}` : "Saved on Mac";
  if (key.source === "environment") return key.preview ? `Environment · ${key.preview}` : "From environment";
  return "Local key file";
}

export function normalizeVoiceLanguagesDraft(draft: string): string | null {
  const trimmed = draft.trim();
  return trimmed === "" ? null : trimmed;
}

export function formatVoiceLanguagesValue(
  status: Pick<VoiceSettingsStatus, "languages" | "languagesSaved" | "defaultLanguages">,
): string {
  if (status.languagesSaved && status.languages.length > 0) return status.languages.join(", ");
  return status.defaultLanguages.length > 0 ? `${status.defaultLanguages.join(", ")} (Auto)` : "Auto";
}

function call(
  environmentId: EnvironmentId,
  action: string,
  body: Record<string, unknown> = {},
  options?: { readonly signal?: AbortSignal },
): Promise<VoiceSettingsStatus> {
  return postRubato<VoiceSettingsStatus>(environmentId, VOICE_SETTINGS_ROUTE, action, body, {
    waitForConnectionMs: CONNECTION_WAIT_MS,
    signal: options?.signal,
  });
}

export function fetchVoiceSettingsStatus(
  environmentId: EnvironmentId,
  options?: { readonly signal?: AbortSignal },
): Promise<VoiceSettingsStatus> {
  return call(environmentId, "status", {}, options);
}

export function saveVoiceLiveProvider(
  environmentId: EnvironmentId,
  liveProvider: VoiceLiveProvider,
): Promise<VoiceSettingsStatus> {
  return call(environmentId, "save", { liveProvider });
}

export function saveVoiceLanguages(
  environmentId: EnvironmentId,
  languages: string | null,
): Promise<VoiceSettingsStatus> {
  return call(environmentId, "save", { languages });
}

export function saveVoiceModel(
  environmentId: EnvironmentId,
  model: string,
): Promise<VoiceSettingsStatus> {
  return call(environmentId, "save", { model });
}

export function saveVoiceOpenAiKey(
  environmentId: EnvironmentId,
  openaiApiKey: string | null,
): Promise<VoiceSettingsStatus> {
  return call(environmentId, "save", { openaiApiKey });
}

export function saveVoiceElevenLabsKey(
  environmentId: EnvironmentId,
  elevenlabsApiKey: string | null,
): Promise<VoiceSettingsStatus> {
  return call(environmentId, "save", { elevenlabsApiKey });
}

export function rotateVoiceShortcutToken(
  environmentId: EnvironmentId,
): Promise<VoiceSettingsStatus> {
  return call(environmentId, "rotate-token");
}
