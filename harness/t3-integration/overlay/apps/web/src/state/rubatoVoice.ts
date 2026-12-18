import type { EnvironmentId } from "@t3tools/contracts";
import {
  VoiceTranscriptionError,
  type PreparedVoiceTranscription,
  type VoiceRecorderStatus,
  type VoiceTranscriber,
  type VoiceTranscriptionOptions,
} from "@t3tools/client-runtime/voice-input";
import {
  createLiveDictation,
  LIVE_SAMPLE_RATE,
  type LiveDictationKey,
  type LiveDictationProvider,
  type LiveAudioSink,
  type LiveMicrophone,
  type LiveMicrophoneEvents,
} from "@t3tools/shared/rubatoLiveDictation";
import * as Schema from "effect/Schema";

import { rubatoHttpAccess, type RubatoHttpAccess } from "./rubatoHttp";
import { readPreparedConnection } from "./session";

// The shared voice controller (written for the phone app) uses Promise.withResolvers.
// Electron's Chromium has it; the web project's ES2023 lib does not declare it yet.
declare global {
  interface PromiseConstructor {
    withResolvers<T>(): {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  }
}

/** The route on this Mac that mints the one-time key for live dictation (src/voice/live.mjs). */
const LIVE_ROUTE = "/rubato/voice/live";
/** Where a composer cleans up obvious misrecognitions after stop (src/voice/cleanup.mjs). */
const CLEANUP_ROUTE = "/rubato/voice/cleanup";
/** Where a composer reports a dictation the person changed before sending (src/voice/vocabulary.mjs). */
const CORRECTIONS_ROUTE = "/rubato/voice/corrections";

async function resolveVoiceConnection(environmentId: EnvironmentId | null): Promise<RubatoHttpAccess> {
  const prepared = environmentId === null ? null : readPreparedConnection(environmentId);
  if (!prepared) {
    throw new VoiceTranscriptionError({ code: "unavailable", message: "This Mac is not connected." });
  }
  const access = await rubatoHttpAccess(prepared);
  if (!access) {
    // A relay connection signs every request with a DPoP proof. The voice route
    // is not part of that signed surface, so refuse rather than post the
    // recording somewhere it cannot be accepted.
    throw new VoiceTranscriptionError({
      code: "unavailable",
      message: "Voice input is not available on this connection yet.",
    });
  }
  return access;
}

/**
 * Why the last step failed, for the composer. T3's shared controller shows only a
 * generic line for every failure, so the hook puts this back in its place.
 */
export interface RubatoVoiceFailure {
  readonly message: string;
  /** Settings › Chat › Voice input can fix it (key, model, not set up). */
  readonly fixInSettings: boolean;
}

const SETTINGS_FAILURES = new WeakSet<object>();
const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

/** Server codes mapped to something a person can act on. Never the raw body. */
async function failureFrom(
  response: Response,
  kind: "preparation-failed" | "transcription-failed",
): Promise<VoiceTranscriptionError> {
  const payload = (await response.json().catch(() => null)) as {
    readonly error?: { readonly code?: unknown };
  } | null;
  const code = typeof payload?.error?.code === "string" ? payload.error.code : "";
  const inSettings = (message: string) => {
    const error = new VoiceTranscriptionError({ code: kind, message });
    SETTINGS_FAILURES.add(error);
    return error;
  };
  if (code === "missing-api-key") return inSettings("Add an OpenAI API key for voice input.");
  if (code === "api-key-rejected") return inSettings("OpenAI did not accept the voice input API key.");
  if (code === "model-not-found") return inSettings("OpenAI does not know the voice input model.");
  if (response.status === 429 || code === "rate-limited") {
    return inSettings("Daily built-in voice limit reached. Add your own OpenAI API key in Settings for unlimited voice input.");
  }
  if (response.status === 503 || code === "voice-not-configured" || code === "missing-model") {
    return inSettings("Voice input is not set up yet.");
  }
  if (response.status === 401 || response.status === 403) {
    return new VoiceTranscriptionError({ code: kind, message: "This window is not allowed to use voice input." });
  }
  return new VoiceTranscriptionError({ code: kind, message: "The Mac could not start dictation." });
}

/** Reports a failure the person should read, then lets it go on to the controller. */
function reporting<T>(
  onFailure: ((failure: RubatoVoiceFailure) => void) | undefined,
  signal: AbortSignal | undefined,
  run: () => Promise<T>,
): Promise<T> {
  return run().catch((error: unknown) => {
    if (isVoiceTranscriptionError(error) && signal?.aborted !== true) {
      onFailure?.({ message: error.message, fixInSettings: SETTINGS_FAILURES.has(error) });
    }
    throw error;
  });
}

/**
 * The microphone through Web Audio: every captured buffer goes to `sink` from the moment it opens,
 * so what is said while the dictation connects is kept (@t3tools/shared/rubatoLiveDictation).
 * A ScriptProcessor rather than an AudioWorklet: the worklet needs a module URL, the processor none.
 */
async function openWebMicrophone(sink: LiveAudioSink, events?: LiveMicrophoneEvents): Promise<LiveMicrophone> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Dictation has no speaker playback; disabling browser DSP preserves Korean consonant transients.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  let context: AudioContext;
  try {
    context = new AudioContext({ sampleRate: LIVE_SAMPLE_RATE });
  } catch {
    context = new AudioContext();
  }
  const source = context.createMediaStreamSource(stream);
  const bufferSize = context.sampleRate <= LIVE_SAMPLE_RATE ? 1024 : 2048;
  const processor = context.createScriptProcessor(bufferSize, 1, 1);
  const muted = context.createGain();
  muted.gain.value = 0;
  let stopped = false;
  const track = stream.getAudioTracks()[0] as
    | { onended?: (() => void) | null; stop(): void }
    | undefined;
  if (track && "onended" in track) {
    track.onended = () => {
      if (!stopped) events?.onEnded?.("The microphone was disconnected.");
    };
  }
  if ("onstatechange" in context) {
    context.onstatechange = () => {
      if (!stopped && context.state !== "running" && context.state !== "closed") {
        void context.resume().catch(() => {});
      }
    };
  }
  processor.onaudioprocess = (event) => {
    if (stopped) return;
    const input = event.inputBuffer.getChannelData(0);
    const samples = new Float32Array(input.length);
    for (let index = 0; index < input.length; index += 1) samples[index] = input[index]! * 32767;
    sink(samples, context.sampleRate);
  };
  // A processor runs only while connected to the output; the zero gain keeps it silent.
  source.connect(processor);
  processor.connect(muted);
  muted.connect(context.destination);
  await context.resume().catch(() => {});
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      processor.onaudioprocess = null;
      if (track && "onended" in track) track.onended = null;
      if ("onstatechange" in context) context.onstatechange = null;
      source.disconnect();
      processor.disconnect();
      muted.disconnect();
      for (const track of stream.getTracks()) track.stop();
      void context.close().catch(() => {});
    },
  };
}

/**
 * Live dictation for one composer: the Mac mints a one-time key, the microphone streams to
 * OpenAI with it over a WebSocket, and the words come back while the person talks
 * (@t3tools/shared/rubatoLiveDictation). Returns the recorder and transcriber T3's controller
 * takes, and the `deleteRecording` that closes the connection once the dictation is over.
 */
export function createRubatoLiveDictation(
  readEnvironmentId: () => EnvironmentId | null,
  onFailure: (failure: RubatoVoiceFailure) => void,
  onRecorderStatus: (status: VoiceRecorderStatus) => void,
  onDictated?: (text: string) => void,
  readContext?: () => string,
  readKeyterms?: () => ReadonlyArray<string>,
) {
  const live = createLiveDictation(
    {
      readContext,
      readKeyterms,
      mint: async (signal) => {
        const connection = await resolveVoiceConnection(readEnvironmentId());
        const response = await fetch(`${connection.baseUrl}${LIVE_ROUTE}`, {
          method: "POST",
          credentials: connection.credentials,
          // Only headers T3's CORS allows.
          headers: { ...connection.headers, "content-type": "application/json" },
          body: JSON.stringify({ providers: ["elevenlabs", "openai"] }),
          signal,
        }).catch((cause: unknown) => {
          throw new VoiceTranscriptionError({
            code: "preparation-failed",
            message: "This Mac could not be reached.",
            cause,
          });
        });
        if (!response.ok) throw await failureFrom(response, "preparation-failed");
        const payload = (await response.json().catch(() => null)) as {
          readonly clientSecret?: unknown;
          readonly provider?: unknown;
          readonly model?: unknown;
          readonly keyterms?: unknown;
        } | null;
        if (typeof payload?.clientSecret !== "string") {
          throw new VoiceTranscriptionError({ code: "preparation-failed", message: "This Mac did not open a dictation." });
        }
        const provider: LiveDictationProvider = payload.provider === "elevenlabs" ? "elevenlabs" : "openai";
        const key: LiveDictationKey = {
          clientSecret: payload.clientSecret,
          provider,
          ...(typeof payload.model === "string" ? { model: payload.model } : {}),
          ...(Array.isArray(payload.keyterms)
            ? { keyterms: payload.keyterms.filter((word): word is string => typeof word === "string") }
            : {}),
        };
        return key;
      },
      openMicrophone: openWebMicrophone,
      connectionFailed: (message) => new VoiceTranscriptionError({ code: "preparation-failed", message }),
      isRetryableError: (error) => !(typeof error === "object" && error !== null && SETTINGS_FAILURES.has(error)),
    },
    onRecorderStatus,
    onDictated,
  );
  const transcriber: VoiceTranscriber = {
    prepare: ({ signal }) =>
      reporting(onFailure, signal, async (): Promise<PreparedVoiceTranscription> => {
        const prepared = await live.transcriber.prepare({ signal });
        return {
          get locale(): string {
            return prepared.locale;
          },
          transcribe: (uri: string, options: VoiceTranscriptionOptions) =>
            reporting(onFailure, options.signal, () => prepared.transcribe(uri, options)),
        };
      }),
  };
  return {
    recorder: live.recorder,
    transcriber,
    deleteRecording: live.deleteRecording,
    warm: live.warm,
    invalidateWarm: live.invalidateWarm,
  };
}

/**
 * What the person dictated and what they sent instead, so the Mac keeps the words they fixed and the
 * user dream can teach dictation those words. Nothing leaves the Mac; a failure here only loses the hint.
 */
export async function cleanupDictationTranscript(
  environmentId: EnvironmentId | null,
  input: {
    readonly transcript: string;
    readonly draft?: { readonly before: string; readonly after: string };
  },
  signal?: AbortSignal,
): Promise<string> {
  if (input.transcript.trim().length <= 1) return input.transcript;
  try {
    const connection = await resolveVoiceConnection(environmentId);
    const response = await fetch(`${connection.baseUrl}${CLEANUP_ROUTE}`, {
      method: "POST",
      credentials: connection.credentials,
      // Only headers T3's CORS allows.
      headers: { ...connection.headers, "content-type": "application/json" },
      body: JSON.stringify(input),
      signal: signal ?? null,
    });
    if (!response.ok) return input.transcript;
    const payload = (await response.json().catch(() => null)) as { readonly text?: unknown } | null;
    return typeof payload?.text === "string" && payload.text.trim().length > 0 ? payload.text : input.transcript;
  } catch {
    return input.transcript;
  }
}

export function reportDictationEdits(
  environmentId: EnvironmentId | null,
  edits: { readonly heard: ReadonlyArray<string>; readonly sent: string },
): void {
  void (async () => {
    const connection = await resolveVoiceConnection(environmentId);
    await fetch(`${connection.baseUrl}${CORRECTIONS_ROUTE}`, {
      method: "POST",
      credentials: connection.credentials,
      headers: { ...connection.headers, "content-type": "application/json" },
      body: JSON.stringify(edits),
    });
  })().catch(() => {});
}
