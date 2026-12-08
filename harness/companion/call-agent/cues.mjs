// Small sounds that fill the companion's silences on a call, so a wait reads as "heard you" or
// "still working" rather than a dropped line. They are low pure tones in the spirit of Rubato's
// completion chime but a different shape, so a call never sounds like a finished thread:
//   heard   one note, when a turn of the person's goes to the companion
//   pulse   one note while the companion works in silence (3.5 s in, then every 4 s), in a
//           strong-soft-soft pattern: `pulse`, `pulse-soft`, `pulse-soft`, again from strong after any sound
//   handoff three falling notes, when the companion hands work to another session or agent
//           (the bridge decides which tools count: CALL_HANDOFF_TOOLS in companion-home/call.mjs)
// Nothing here speaks; every word on the call is still the companion's own.

export const CUE_SAMPLE_RATE = 48_000;
/** Silence before the first pulse, and between pulses after that. */
export const FIRST_PULSE_MS = 3_500;
export const PULSE_EVERY_MS = 4_000;
/** The pulse pattern through one silence; it starts over after any other sound. */
export const PULSE_PATTERN = Object.freeze(['pulse', 'pulse-soft', 'pulse-soft']);

// Each cue is notes of [start seconds, frequency Hz, decay seconds], played at a peak level.
const SHAPES = {
  heard: { peak: 0.24, notes: [[0, 330, 0.05]] },
  pulse: { peak: 0.18, notes: [[0, 294, 0.035]] },
  'pulse-soft': { peak: 0.18 * 0.6, notes: [[0, 294, 0.035]] },
  handoff: { peak: 0.24, notes: [[0, 392, 0.04], [0.1, 330, 0.04], [0.2, 262, 0.07]] },
};

/** A cue as 16-bit mono PCM at CUE_SAMPLE_RATE: soft-onset sine notes that die out quickly. */
export function cuePcm(kind) {
  const shape = SHAPES[kind];
  if (!shape) throw new Error(`unknown call cue: ${kind}`);
  const rate = CUE_SAMPLE_RATE, noteSeconds = 0.35, attack = 0.008;
  const length = Math.ceil((Math.max(...shape.notes.map(([start]) => start)) + noteSeconds) * rate);
  const mixed = new Float64Array(length);
  for (const [start, frequency, decay, gain = 1] of shape.notes) {
    const offset = Math.round(start * rate);
    for (let i = 0; i < noteSeconds * rate && offset + i < length; i++) {
      const t = i / rate;
      const onset = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(t / attack, 1));
      mixed[offset + i] += gain * Math.sin(2 * Math.PI * frequency * t) * onset * Math.exp(-t / decay);
    }
  }
  let top = 0;
  for (const value of mixed) top = Math.max(top, Math.abs(value));
  const pcm = new Int16Array(length);
  for (let i = 0; i < length; i++) pcm[i] = Math.round((mixed[i] / top) * shape.peak * 32767);
  return pcm;
}

/**
 * When to play which cue. Feed it what the call sees; it calls `play(kind)` and never plays over
 * either voice. `tick()` runs on a timer (`start`), or by hand in tests with a fake `now`.
 */
export function createCues({ play, now = Date.now } = {}) {
  let personSpeaking = false, companionSpeaking = false;
  // A heard turn waits for the companion's first words; `busy` is its run, as the bridge reports.
  let waiting = false, busy = false, handoffDue = false;
  let lastSoundAt = now(), pulses = 0;
  let timer = null;
  const sound = () => { lastSoundAt = now(); pulses = 0; };
  const quiet = () => !personSpeaking && !companionSpeaking;
  const emit = kind => { play(kind); sound(); };
  const pulse = () => { play(PULSE_PATTERN[pulses % PULSE_PATTERN.length]); lastSoundAt = now(); pulses++; };
  const cues = {
    /** A turn of the person's just went to the companion. */
    heard() { waiting = true; if (quiet()) emit('heard'); else sound(); },
    /** That turn ended: answered, passed, or cancelled. */
    turnEnded() { waiting = false; },
    person(speaking) { if (personSpeaking && !speaking) sound(); personSpeaking = speaking; },
    companion(speaking) {
      if (speaking) waiting = false;
      if (companionSpeaking !== speaking) sound();
      companionSpeaking = speaking;
    },
    work(running) { busy = Boolean(running); },
    handoff() { handoffDue = true; cues.tick(); },
    tick() {
      if (!quiet()) return;
      if (handoffDue) { handoffDue = false; emit('handoff'); return; }
      if (!waiting && !busy) return;
      if (now() - lastSoundAt >= (pulses ? PULSE_EVERY_MS : FIRST_PULSE_MS)) pulse();
    },
    start(everyMs = 250) { timer ??= setInterval(() => cues.tick(), everyMs); timer.unref?.(); return cues; },
    close() { if (timer) clearInterval(timer); timer = null; },
  };
  return cues;
}
