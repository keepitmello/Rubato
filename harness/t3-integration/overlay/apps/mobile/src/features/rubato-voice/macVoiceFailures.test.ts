import { describe, expect, it } from "vite-plus/test";

import { MAC_VOICE_SETUP_HINT, MAC_VOICE_SETUP_HINT_KO, macVoiceFailureMessage } from "./macVoiceFailures";

describe("macVoiceFailureMessage", () => {
  it("sends every setup problem to the Mac's voice settings", () => {
    for (const [status, code] of [
      [400, "missing-api-key"],
      [401, "api-key-rejected"],
      [404, "model-not-found"],
      [503, "voice-not-configured"],
      [503, ""],
    ] as const) {
      expect(macVoiceFailureMessage(status, code, "en")).toContain(MAC_VOICE_SETUP_HINT);
      expect(macVoiceFailureMessage(status, code, "ko")).toContain(MAC_VOICE_SETUP_HINT_KO);
    }
  });

  it("tells an unreachable Mac apart from a refused phone", () => {
    const unreachable = macVoiceFailureMessage(null, "", "en");
    const refused = macVoiceFailureMessage(401, "", "en");
    const fallback = macVoiceFailureMessage(500, "voice-failed", "en");
    expect(unreachable).toBeTruthy();
    expect(refused).toBeTruthy();
    expect(fallback).toBeTruthy();
    expect(new Set([unreachable, refused, fallback]).size).toBe(3);
    expect(unreachable).not.toContain(MAC_VOICE_SETUP_HINT);
    expect(refused).not.toContain(MAC_VOICE_SETUP_HINT);
    expect(fallback).not.toContain(MAC_VOICE_SETUP_HINT);
    expect(macVoiceFailureMessage(500, "voice-failed", "ko")).toMatch(/[가-힣]/);
  });
});
