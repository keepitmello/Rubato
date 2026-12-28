// Rubato: the phone dictates live, the way the desktop composer does (overlay apps/web/src/state/
// rubatoVoice.ts). The paired Mac mints a one-time key (POST /rubato/voice/live); the microphone
// then streams straight to OpenAI's live transcription over a WebSocket opened with it, and words
// come back while the person talks (@t3tools/shared/rubatoLiveDictation). The OpenAI key and its
// settings stay on the Mac. It replaces Apple's on-device transcriber for every composer (threads,
// new tasks, companion rooms, scheduled tasks), since all run through VoiceInputProvider.
import { AudioDeviceModule, RTCPeerConnection, mediaDevices } from "@livekit/react-native-webrtc";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  VoiceTranscriptionError,
  type VoiceRecorderStatus,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import {
  createLiveDictation,
  type LiveAudioSink,
  type LiveDictationKey,
  type LiveDictationProvider,
  type LiveMicrophone,
} from "@t3tools/shared/rubatoLiveDictation";
import { fetch } from "expo/fetch";
import { NativeEventEmitter, NativeModules, Platform } from "react-native";

import type { SavedRemoteConnection } from "../../lib/connection";
import { readPrepared, savedMacHeaders } from "../companions/rubatoHttp";
import { macFetch } from "../rubato-push/sync";
import { macVoiceFailureMessage, macVoiceUnpairedMessage } from "./macVoiceFailures";

const LIVE_ROUTE = "/rubato/voice/live";
/** Where a composer reports a dictation the person changed before sending (src/voice/vocabulary.mjs). */
const CORRECTIONS_ROUTE = "/rubato/voice/corrections";

/** The paired Macs, as the voice provider last handed them over; reports go to the same Mac. */
let connectionsReader: (() => ReadonlyArray<SavedRemoteConnection>) | null = null;
const dictatedListeners = new Set<(text: string) => void>();
let lastReportedEditsKey = "";
let lastReportedEditsAt = 0;
/** The app's one dictation, once the voice provider made it. */
let warmCurrent: (() => void) | null = null;
let invalidateWarmCurrent: (() => void) | null = null;

/**
 * Opens the Mac's dictation connection ahead: a composer opened or took focus, or the app came
 * back, so the microphone's first words go up at once (shared rubatoLiveDictation warm).
 */
export function warmMacDictation(): void {
  if (connectionsReader && pickMac(connectionsReader())) warmCurrent?.();
}

/** Drops any pre-opened connection so resuming from background never reuses a half-open socket. */
export function invalidateMacDictationWarm(): void {
  invalidateWarmCurrent?.();
}

/** Hears the final text of each dictation, before it goes into the draft. */
export function onDictated(listener: (text: string) => void): () => void {
  dictatedListeners.add(listener);
  return () => dictatedListeners.delete(listener);
}

/**
 * What the person dictated and what they sent instead, so the Mac keeps the words they fixed and the
 * user dream can teach dictation those words. A failure here only loses the hint.
 */
export function reportDictationEdits(edits: { readonly heard: ReadonlyArray<string>; readonly sent: string }): void {
  const mac = connectionsReader ? pickMac(connectionsReader()) : null;
  if (!mac) return;
  const key = JSON.stringify(edits);
  const now = Date.now();
  if (key === lastReportedEditsKey && now - lastReportedEditsAt < 5_000) return;
  lastReportedEditsKey = key;
  lastReportedEditsAt = now;
  void macFetch(fetch, mac.access, `${mac.baseUrl}${CORRECTIONS_ROUTE}`, {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(edits),
  }).catch(() => {});
}

type MacConnection = {
  readonly baseUrl: string;
  readonly access: { readonly authorize: (method: "POST", url: string, rejected?: string) => Promise<Record<string, string>> };
};

/**
 * The host to dictate through: prefer an actively connected paired host (using its resolved
 * httpBaseUrl), falling back to the first saved connection.
 */
function pickMac(connections: ReadonlyArray<SavedRemoteConnection>): MacConnection | null {
  if (connections.length === 0) return null;
  let chosen: SavedRemoteConnection | null = null;
  let preparedUrl: string | null = null;
  for (const candidate of connections) {
    const prepared = readPrepared(candidate.environmentId as EnvironmentId);
    if (prepared) {
      chosen = candidate;
      preparedUrl = prepared.httpBaseUrl;
      break;
    }
  }
  const connection = chosen ?? connections[0]!;
  return {
    baseUrl: (preparedUrl ?? connection.httpBaseUrl).replace(/\/+$/, ""),
    access: { authorize: (method, url, rejected) => savedMacHeaders(connection, method, url, rejected) },
  };
}

/** T3's controller shows a transcription error's own message, so the Mac's reason reaches the composer. */
function failed(message: string): VoiceTranscriptionError {
  return new VoiceTranscriptionError({ code: "preparation-failed", message });
}
const NON_RETRYABLE_FAILURES = new WeakSet<object>();
function nonRetryableFailed(message: string): VoiceTranscriptionError {
  const error = failed(message);
  NON_RETRYABLE_FAILURES.add(error);
  return error;
}

/** LiveKit's native module (@livekit/react-native, set up at launch by its Expo plugin). */
type LiveKitAudioSinks = {
  createAudioSinkListener(peerConnectionId: number, trackId: string): string;
  deleteAudioSinkListener(tag: string, peerConnectionId: number, trackId: string): unknown;
};
let liveKitEvents: { readonly module: unknown; readonly emitter: NativeEventEmitter } | null = null;
function getLiveKitEvents(nativeModule: unknown): NativeEventEmitter {
  if (!liveKitEvents || liveKitEvents.module !== nativeModule) {
    liveKitEvents = { module: nativeModule, emitter: new NativeEventEmitter(nativeModule as never) };
  }
  return liveKitEvents.emitter;
}

/**
 * The microphone through WebRTC on iOS and Android: LiveKit's audio sink hands every 10 ms of
 * captured audio to JS as 16-bit PCM. Nothing waits for transcription to connect, so what is said
 * while dictation connects is kept.
 *
 * Local recording alone runs the engine but feeds no sink: on a real iPhone the microphone ran for
 * 9 s and not one piece reached JS, so OpenAI got an empty buffer (2026-11-22). WebRTC processes
 * captured audio for a track that is being sent, so the track is sent to a second connection on the
 * phone itself, which is up in a fraction of a second over the device's own addresses. Both the
 * microphone's sink and the received copy (silenced, so it is not played) are heard; the first that
 * delivers is used, so no piece arrives twice.
 *
 * Platform split: @livekit/react-native-webrtc's AudioDeviceModule is iOS/macOS-only and throws on
 * Android. On iOS, startLocalRecording() kicks off AVAudioEngine immediately; on Android,
 * JavaAudioDeviceModule (configured by @livekit/react-native-expo-plugin) starts WebRtcAudioRecord
 * automatically once the loopback RTCPeerConnection negotiates and begins sending the audio track.
 * Everything here is in the native build already (@livekit/react-native-webrtc 150,
 * @livekit/react-native 3).
 */
export async function openPhoneMicrophone(sink: LiveAudioSink): Promise<LiveMicrophone> {
  const sinks = NativeModules.LivekitReactNativeModule as LiveKitAudioSinks | undefined;
  if (!sinks) throw failed("Dictation needs the app's audio module. Update the app.");
  // Dictation has no speaker playback; disabling WebRTC AEC/NS/AGC preserves Korean consonant transients.
  // Both iOS (WebRTCModule+RTCMediaStream.m) and Android (GetUserMediaImpl.java) read these keys even though the .d.ts omits them.
  const stream = await mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } as never,
  });
  const track = stream.getAudioTracks()[0];
  if (!track) {
    for (const each of stream.getTracks()) each.stop();
    try {
      (stream as { release?: () => void }).release?.();
    } catch {}
    throw failed("No microphone is available.");
  }
  const isAndroid = Platform.OS === "android";
  const listeners: Array<{ readonly tag: string; readonly pcId: number; readonly trackId: string }> = [];
  let source: string | null = null;
  let sourceLastAt = 0;
  let sending: RTCPeerConnection | null = null;
  let receiving: RTCPeerConnection | null = null;
  let localRecordingStarted = false;
  let stopped = false;
  const listen = (pcId: number, trackId: string) => {
    listeners.push({ tag: sinks.createAudioSinkListener(pcId, trackId), pcId, trackId });
  };
  const events = getLiveKitEvents(NativeModules.LivekitReactNativeModule);
  const subscription = events.addListener("LK_AUDIO_DATA", (event: { readonly id?: string; readonly data?: string }) => {
    if (typeof event.data !== "string" || !listeners.some((each) => each.tag === event.id)) return;
    const now = Date.now();
    if (source === null || (event.id !== source && now - sourceLastAt > 500)) {
      source = event.id ?? null;
    }
    if (event.id !== source) return;
    sourceLastAt = now;
    const samples = decodeAudioFrame(event.data);
    if (samples.length === 0) return;
    // Each piece is 10 ms, so its length gives the rate.
    sink(samples, samples.length * 100);
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    subscription.remove();
    for (const each of listeners) {
      try {
        sinks.deleteAudioSinkListener(each.tag, each.pcId, each.trackId);
      } catch {}
    }
    try {
      sending?.close();
    } catch {}
    try {
      receiving?.close();
    } catch {}
    if (localRecordingStarted && !isAndroid) {
      void AudioDeviceModule.stopLocalRecording().catch(() => {});
    }
    for (const each of stream.getTracks()) {
      try {
        each.stop();
      } catch {}
    }
    try {
      (stream as { release?: () => void }).release?.();
    } catch {}
  };
  try {
    // -1: the microphone's own track, after processing (AudioRecordSamplesDispatcher on Android,
    // local audio renderer on iOS).
    listen(-1, track.id);

    const sendPeer = new RTCPeerConnection();
    const recvPeer = new RTCPeerConnection();
    sending = sendPeer;
    receiving = recvPeer;

    if (!isAndroid) {
      await AudioDeviceModule.startLocalRecording();
      localRecordingStarted = true;
    }
    // Queue ICE candidates until each peer finishes setRemoteDescription so host candidates are never dropped.
    let receivingRemoteReady = false;
    let sendingRemoteReady = false;
    const pendingForReceiving: Array<unknown> = [];
    const pendingForSending: Array<unknown> = [];
    sendPeer.addEventListener("icecandidate", (event) => {
      if (!event.candidate || stopped) return;
      if (receivingRemoteReady) {
        recvPeer.addIceCandidate(event.candidate).catch(() => {});
      } else {
        pendingForReceiving.push(event.candidate);
      }
    });
    recvPeer.addEventListener("icecandidate", (event) => {
      if (!event.candidate || stopped) return;
      if (sendingRemoteReady) {
        sendPeer.addIceCandidate(event.candidate).catch(() => {});
      } else {
        pendingForSending.push(event.candidate);
      }
    });
    recvPeer.addEventListener("track", (event) => {
      const received = event.track;
      if (stopped || !received || received.kind !== "audio") return;
      try {
        received._setVolume(0);
      } catch {}
      try {
        listen(received._peerConnectionId, received.id);
      } catch {}
    });
    sendPeer.addTrack(track, stream);
    const negotiateLoopback = async () => {
      const offer = await sendPeer.createOffer({});
      if (stopped) return;
      await sendPeer.setLocalDescription(offer);
      if (stopped) return;
      await recvPeer.setRemoteDescription(offer);
      if (stopped) return;
      receivingRemoteReady = true;
      for (const candidate of pendingForReceiving.splice(0)) {
        if (!stopped) recvPeer.addIceCandidate(candidate as never).catch(() => {});
      }
      const answer = await recvPeer.createAnswer();
      if (stopped) return;
      await recvPeer.setLocalDescription(answer);
      if (stopped) return;
      await sendPeer.setRemoteDescription(answer);
      if (stopped) return;
      sendingRemoteReady = true;
      for (const candidate of pendingForSending.splice(0)) {
        if (!stopped) sendPeer.addIceCandidate(candidate as never).catch(() => {});
      }
    };
    if (isAndroid) {
      // On Android, negotiating the loopback peer is what starts WebRtcAudioRecord; await it so
      // negotiation failures surface immediately instead of stalling silently.
      await negotiateLoopback();
    } else {
      // Not awaited on iOS: the microphone is already started via AudioDeviceModule.startLocalRecording().
      void negotiateLoopback().catch(() => {});
    }
    return { stop };
  } catch (error) {
    stop();
    throw failed(error instanceof Error ? error.message : "The microphone could not start.");
  }
}

/**
 * The recorder and transcriber the phone's voice session takes, and the `deleteRecording` that
 * closes the connection once a dictation is over.
 */
export function createMacLiveDictation(
  readConnections: () => ReadonlyArray<SavedRemoteConnection>,
  onRecorderStatus: (status: VoiceRecorderStatus) => void,
  readContext: () => string,
  readKeyterms?: () => ReadonlyArray<string>,
) {
  connectionsReader = readConnections;
  const live = createLiveDictation(
    {
      readContext,
      readKeyterms,
      mint: async (signal) => {
        const mac = pickMac(readConnections());
        if (!mac) throw nonRetryableFailed(macVoiceUnpairedMessage());
        const response = await macFetch(fetch, mac.access, `${mac.baseUrl}${LIVE_ROUTE}`, {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ providers: ["elevenlabs", "openai"] }),
          signal,
        }).catch(() => null);
        if (!response || !response.ok) {
          const payload = response
            ? ((await response.json().catch(() => null)) as { readonly error?: { readonly code?: unknown } } | null)
            : null;
          const code = typeof payload?.error?.code === "string" ? payload.error.code : "";
          const message = macVoiceFailureMessage(response?.status ?? null, code);
          const permanent =
            response !== null &&
            (response.status === 401 ||
              response.status === 403 ||
              response.status === 503 ||
              code === "missing-api-key" ||
              code === "api-key-rejected" ||
              code === "model-not-found" ||
              code === "voice-not-configured" ||
              code === "missing-model" ||
              code === "voice-unavailable");
          throw permanent ? nonRetryableFailed(message) : failed(message);
        }
        const payload = (await response.json().catch(() => null)) as {
          readonly clientSecret?: unknown;
          readonly provider?: unknown;
          readonly model?: unknown;
          readonly keyterms?: unknown;
        } | null;
        if (typeof payload?.clientSecret !== "string") {
          throw failed("Your Mac did not open a dictation. Try again.");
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
      openMicrophone: openPhoneMicrophone,
      connectionFailed: (message) => failed(message),
      isRetryableError: (error) => !(typeof error === "object" && error !== null && NON_RETRYABLE_FAILURES.has(error)),
    },
    onRecorderStatus,
  );
  const transcriber: VoiceTranscriber = {
    prepare: async (options) => {
      const prepared = await live.transcriber.prepare(options);
      return {
        get locale() {
          return prepared.locale;
        },
        transcribe: async (uri, transcribeOptions) => {
          const raw = await prepared.transcribe(uri, transcribeOptions);
          for (const listener of dictatedListeners) listener(raw);
          return raw;
        },
      };
    },
  };
  warmCurrent = live.warm;
  invalidateWarmCurrent = live.invalidateWarm;
  return {
    recorder: live.recorder,
    transcriber,
    deleteRecording: live.deleteRecording,
    warm: live.warm,
    invalidateWarm: live.invalidateWarm,
  };
}

export interface UpstreamVoiceRecorder<S> {
  readonly uri: string | null;
  prepareToRecordAsync(signal?: AbortSignal): Promise<void>;
  record(): void;
  stop(): Promise<void>;
  getStatus(): S | null;
  release(): void;
}

export function createRubatoVoiceRouting<S>(input: {
  readonly upstreamRecorder: UpstreamVoiceRecorder<S>;
  readonly routed: () => boolean;
  readonly getConnections: () => ReadonlyArray<SavedRemoteConnection>;
  readonly onRecorderStatus: (status: VoiceRecorderStatus) => void;
  readonly getDictationContext: () => string;
  readonly getDictationKeyterms: () => ReadonlyArray<string>;
}) {
  const live = createMacLiveDictation(
    input.getConnections,
    input.onRecorderStatus,
    input.getDictationContext,
    input.getDictationKeyterms,
  );
  const recorder = {
    get uri() {
      return input.routed() ? input.upstreamRecorder.uri : live.recorder.uri;
    },
    prepareToRecordAsync: (signal?: AbortSignal) =>
      input.routed()
        ? input.upstreamRecorder.prepareToRecordAsync(signal)
        : live.recorder.prepareToRecordAsync(),
    record: () =>
      input.routed() ? input.upstreamRecorder.record() : live.recorder.record({ forDuration: 600 }),
    stop: () => (input.routed() ? input.upstreamRecorder.stop() : live.recorder.stop()),
    getStatus: () => (input.routed() ? input.upstreamRecorder.getStatus() : live.recorder.getStatus()),
    release: () => {
      input.upstreamRecorder.release();
      live.recorder.release();
    },
  };
  return { live, recorder };
}

// Hermes versions with typed-array base64 can decode straight into the PCM backing store.
// Otherwise combine one sample at a time without materializing an intermediate byte array.
export function decodeAudioFrame(data: string): Int16Array {
  const bytes = (Uint8Array as {fromBase64?: (value: string) => Uint8Array}).fromBase64?.(data);
  if (bytes) return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1);
  const raw = atob(data);
  const samples = new Int16Array(raw.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = raw.charCodeAt(2 * i) | (raw.charCodeAt(2 * i + 1) << 8);
  return samples;
}
