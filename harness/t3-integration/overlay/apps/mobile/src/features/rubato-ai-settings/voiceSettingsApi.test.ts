import type { EnvironmentId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const postRubato = vi.hoisted(() => vi.fn());
vi.mock("../companions/rubatoHttp", () => ({
  postRubato,
}));

import {
  fetchVoiceSettingsStatus,
  formatVoiceLanguagesValue,
  normalizeVoiceLanguagesDraft,
  rotateVoiceShortcutToken,
  saveVoiceElevenLabsKey,
  saveVoiceLanguages,
  saveVoiceLiveProvider,
  saveVoiceModel,
  saveVoiceOpenAiKey,
  toMicrophonePermission,
  voiceKeySummary,
  voiceProviderLabel,
  voiceStatusBadge,
  voiceStatusDescription,
} from "./voiceSettingsApi";

const envId = "mac-1" as EnvironmentId;

describe("voiceSettingsApi", () => {
  beforeEach(() => {
    postRubato.mockReset();
    postRubato.mockResolvedValue({});
  });

  it("maps microphone permissions and voice status formatting", () => {
    expect(toMicrophonePermission({ granted: true, canAskAgain: false })).toBe("granted");
    expect(toMicrophonePermission({ granted: false, canAskAgain: true })).toBe("ask");
    expect(toMicrophonePermission({ granted: false, canAskAgain: false })).toBe("denied");

    expect(voiceProviderLabel("auto")).toBe("Auto");
    expect(voiceProviderLabel("elevenlabs")).toBe("ElevenLabs");
    expect(voiceProviderLabel("openai")).toBe("OpenAI");
    expect(voiceProviderLabel("macos")).toBe("macOS (On-Device)");

    expect(
      voiceStatusBadge({ mode: "gateway", ready: true, apiKey: { source: null, preview: null } }),
    ).toEqual({ label: "Built-in", tone: "success" });
    expect(
      voiceStatusBadge({
        mode: "custom-key",
        ready: true,
        apiKey: { source: "settings", preview: "sk-…abcd" },
      }),
    ).toEqual({ label: "Ready", tone: "success" });
    expect(
      voiceStatusBadge({
        mode: "unavailable",
        ready: false,
        apiKey: { source: null, preview: null },
      }),
    ).toEqual({ label: "Needs setup", tone: "warning" });

    expect(voiceStatusDescription({ mode: "gateway" })).toContain("Built-in");
    expect(voiceStatusDescription({ mode: "custom-key", effectiveLiveProvider: "openai" })).toContain(
      "OpenAI",
    );
    expect(
      voiceStatusDescription({ mode: "custom-key", effectiveLiveProvider: "elevenlabs" }),
    ).toContain("ElevenLabs");
    expect(
      voiceStatusDescription({ mode: "gateway", effectiveLiveProvider: "macos" }),
    ).toContain("macOS on-device");

    expect(voiceKeySummary(undefined)).toBe("Not set");
    expect(voiceKeySummary({ source: "settings", preview: "sk-…1234" })).toBe("Saved · sk-…1234");
    expect(voiceKeySummary({ source: "environment", preview: "sk-…env" })).toBe(
      "Environment · sk-…env",
    );
    expect(voiceKeySummary({ source: "config-file", preview: "sk_…file" })).toBe("Local key file");

    expect(normalizeVoiceLanguagesDraft("   ")).toBeNull();
    expect(normalizeVoiceLanguagesDraft(" ko, en ")).toBe("ko, en");
    expect(
      formatVoiceLanguagesValue({
        languages: ["ko", "en"],
        languagesSaved: true,
        defaultLanguages: ["en"],
      }),
    ).toBe("ko, en");
    expect(
      formatVoiceLanguagesValue({
        languages: ["ko", "en"],
        languagesSaved: false,
        defaultLanguages: ["ko", "en"],
      }),
    ).toBe("ko, en (Auto)");
  });

  it("calls /rubato/voice/settings actions with expected payloads", async () => {
    await fetchVoiceSettingsStatus(envId);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/voice/settings",
      "status",
      {},
      expect.objectContaining({ waitForConnectionMs: 15_000 }),
    );

    await saveVoiceLiveProvider(envId, "elevenlabs");
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/voice/settings",
      "save",
      { liveProvider: "elevenlabs" },
      expect.any(Object),
    );

    await saveVoiceLanguages(envId, null);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/voice/settings",
      "save",
      { languages: null },
      expect.any(Object),
    );

    await saveVoiceModel(envId, "gpt-transcribe");
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/voice/settings",
      "save",
      { model: "gpt-transcribe" },
      expect.any(Object),
    );

    await saveVoiceOpenAiKey(envId, null);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/voice/settings",
      "save",
      { openaiApiKey: null },
      expect.any(Object),
    );

    await saveVoiceElevenLabsKey(envId, "sk_test_12345678901234567890");
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/voice/settings",
      "save",
      { elevenlabsApiKey: "sk_test_12345678901234567890" },
      expect.any(Object),
    );

    await rotateVoiceShortcutToken(envId);
    expect(postRubato).toHaveBeenLastCalledWith(
      envId,
      "/rubato/voice/settings",
      "rotate-token",
      {},
      expect.any(Object),
    );
  });
});
