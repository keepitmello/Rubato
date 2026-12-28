// Coordinates companion call audio with T3's expo-audio session manager (lib/audioSession.ts).
// LiveKit owns the device audio session (Android MODE_IN_COMMUNICATION + CommDeviceAudioSwitch,
// iOS AVAudioSession) for the duration of a call. Entering the gate cancels any active playback
// or voice-input recording and drains pending expo-audio mode transitions before LiveKit starts,
// then blocks expo-audio from calling setAudioModeAsync / setIsAudioActiveAsync until the call ends.

type CallAudioSuspender = () => Promise<void> | void;
type CallAudioRestorer = () => Promise<void> | void;

let activeCallAudioCount = 0;
let suspender: CallAudioSuspender | null = null;
let restorer: CallAudioRestorer | null = null;

/**
 * Registers the audioSession.ts hooks: `fn` pauses active media/recording, holds shared iOS
 * ownership so expo-audio cannot deactivate AVAudioSession mid-call, and drains its queue;
 * `onRestore` releases that ownership once the last active call finishes.
 */
export function registerCallAudioSuspender(fn: CallAudioSuspender, onRestore?: CallAudioRestorer): void {
  suspender = fn;
  restorer = onRestore ?? null;
}

/** True while a LiveKit companion call owns device audio and expo-audio must stay hands-off. */
export function isCallAudioActive(): boolean {
  return activeCallAudioCount > 0;
}

/**
 * Claims exclusive call audio ownership. Cancels active expo-audio playback/recording and waits
 * for any in-flight expo-audio mode change to settle. Returns an idempotent release callback.
 */
export async function enterCallAudioSession(): Promise<() => void> {
  activeCallAudioCount += 1;
  try {
    await suspender?.();
  } catch {
    // Never block a call from connecting if an old audio player failed while pausing.
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeCallAudioCount = Math.max(0, activeCallAudioCount - 1);
    if (activeCallAudioCount === 0) {
      try {
        void restorer?.();
      } catch {
        // Never throw from call teardown if audio session release fails.
      }
    }
  };
}

/** Resets active count for unit tests without clearing the registered suspender. */
export function resetCallAudioGateForTests(): void {
  activeCallAudioCount = 0;
}
