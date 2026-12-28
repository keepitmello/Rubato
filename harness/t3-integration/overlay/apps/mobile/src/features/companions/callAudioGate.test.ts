import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const expoAudio = vi.hoisted(() => ({
  setAudioModeAsync: vi.fn(async (_mode: unknown) => {}),
  setIsAudioActiveAsync: vi.fn(async (_active: boolean) => {}),
  setAudioSessionOwner: vi.fn((_owned: boolean) => {}),
}));

vi.mock("expo-audio", () => ({
  AudioModule: { setAudioSessionOwner: expoAudio.setAudioSessionOwner },
  setAudioModeAsync: expoAudio.setAudioModeAsync,
  setIsAudioActiveAsync: expoAudio.setIsAudioActiveAsync,
}));

import {
  acquireAudioSession,
  activateAudioSession,
  createAudioPlaybackSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";
import {
  enterCallAudioSession,
  isCallAudioActive,
  resetCallAudioGateForTests,
} from "./callAudioGate";

beforeEach(() => {
  resetCallAudioGateForTests();
  expoAudio.setAudioModeAsync.mockReset().mockResolvedValue(undefined);
  expoAudio.setIsAudioActiveAsync.mockReset().mockResolvedValue(undefined);
  expoAudio.setAudioSessionOwner.mockClear();
});

describe("callAudioGate with audioSession", () => {
  it("cancels the first pending attachment before its URL resolves, even if no audio was activated yet", async () => {
    vi.resetModules();
    const audio = await import("../../lib/audioSession");
    const gate = await import("./callAudioGate");
    // The inline voice message acquires ownership before awaiting the Mac's asset URL.
    const cancel = vi.fn();
    const pending = audio.acquireAudioSession("playback", cancel);
    const release = await gate.enterCallAudioSession();
    try {
      expect(cancel).toHaveBeenCalledOnce();
      expect(audio.isAudioSessionOwner(pending)).toBe(false);
    } finally {
      release();
    }
  });

  it("cancels active playback and suppresses setAudioModeAsync while a call is active", async () => {
    const player = { play: vi.fn(), pause: vi.fn() };
    const playback = createAudioPlaybackSession(player);
    await playback.play();
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(expoAudio.setAudioModeAsync).toHaveBeenCalledTimes(1);
    expoAudio.setAudioModeAsync.mockClear();
    expoAudio.setIsAudioActiveAsync.mockClear();

    const releaseCall = await enterCallAudioSession();
    expect(isCallAudioActive()).toBe(true);
    expect(player.pause).toHaveBeenCalledWith(false);
    expect(expoAudio.setAudioSessionOwner).toHaveBeenCalledWith(true);
    expect(expoAudio.setAudioSessionOwner).not.toHaveBeenCalledWith(false);
    expect(expoAudio.setAudioModeAsync).not.toHaveBeenCalled();
    expect(expoAudio.setIsAudioActiveAsync).not.toHaveBeenCalled();

    // Attempting new playback or recording during a call must not touch expo-audio mode.
    const blockedPlayback = acquireAudioSession("playback");
    expect(isAudioSessionOwner(blockedPlayback)).toBe(false);
    expect(await activateAudioSession(blockedPlayback)).toBe(false);
    const blockedRec = acquireAudioSession("recording");
    expect(isAudioSessionOwner(blockedRec)).toBe(false);
    expect(await activateAudioSession(blockedRec)).toBe(false);
    await releaseAudioSession(blockedRec);
    expect(expoAudio.setAudioModeAsync).not.toHaveBeenCalled();
    expect(expoAudio.setIsAudioActiveAsync).not.toHaveBeenCalled();

    // Releasing is idempotent and restores normal playback afterward.
    releaseCall();
    releaseCall();
    expect(isCallAudioActive()).toBe(false);
    await vi.waitFor(() => expect(expoAudio.setAudioSessionOwner).toHaveBeenCalledWith(false));

    const after = acquireAudioSession("playback");
    expect(isAudioSessionOwner(after)).toBe(true);
    expect(await activateAudioSession(after)).toBe(true);
    expect(expoAudio.setAudioModeAsync).toHaveBeenCalledTimes(1);
    await releaseAudioSession(after);
  });

  it("cancels an active recording without calling setAudioModeAsync({ allowsRecording: false }) during a call", async () => {
    const onCancel = vi.fn();
    const onRelease = vi.fn();
    const rec = acquireAudioSession("recording", onCancel, onRelease);
    expect(await activateAudioSession(rec)).toBe(true);
    expoAudio.setAudioModeAsync.mockClear();
    expoAudio.setIsAudioActiveAsync.mockClear();

    const releaseCall = await enterCallAudioSession();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onRelease).toHaveBeenCalledTimes(1);
    // Late teardown from the cancelled recorder must NOT reset AudioManager.mode to MODE_NORMAL.
    await releaseAudioSession(rec);
    expect(expoAudio.setAudioModeAsync).not.toHaveBeenCalled();
    expect(expoAudio.setIsAudioActiveAsync).not.toHaveBeenCalled();

    releaseCall();
  });
});
