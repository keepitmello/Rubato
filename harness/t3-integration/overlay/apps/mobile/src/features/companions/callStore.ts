import { pollSnapshot, type PollSnapshot } from "../../lib/rubatoPollSnapshot";
// Calls with companions on the phone. The Mac's call service owns every call
// (harness/companion/call-agent); the phone asks it through /rubato/call (dial, answer, decline,
// hangup, live, calls) and carries the audio over LiveKit, reached on the tailnet
// (call-agent remote.mjs). CallKit shows each call like a phone call: a companion's ring arrives as a
// VoIP push, or from /live while the app is open, and the system call screen answers it
// (modules/rubato-call). The first device to answer takes the call; while a ring shows here the phone
// keeps asking the Mac, and stops ringing once another device took it, it was declined or it ran out.
import {
  AndroidAudioTypePresets,
  AudioSession,
  registerGlobals,
  setupIOSAudioManagement,
  type IOSAudioSessionPolicy,
} from "@livekit/react-native";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  Room,
  RoomEvent,
  type Participant,
  type RemoteTrack,
  type TrackPublication,
} from "livekit-client";
import { useSyncExternalStore } from "react";
import { PermissionsAndroid, Platform } from "react-native";

import {
  RubatoAndroidCall,
  RubatoCall,
  type RubatoAndroidAudioDiagnostics,
  type RubatoCallEndReason,
  type RubatoCallInfo,
} from "../../../modules/rubato-call";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { enterCallAudioSession } from "./callAudioGate";
import type { CallLine, CallRecord } from "./callTypes";
import { copy } from "./copy";
import { ringCheck, type LiveAnswer } from "./ringCheck";
import { pairedEnvironmentIds, postRubato, isRubatoRequestError } from "./rubatoHttp";

export type { CallLine, CallRecord, CallStatus } from "./callTypes";

registerGlobals();

const CALL_ROUTE = "/rubato/call";
/** How often an active ring on the call screen asks the Mac whether it is still ringing. */
export const RING_POLL_MS = 2_000;
/** How often an open app without PushKit VoIP push asks the Mac about incoming rings. */
export const IDLE_RING_POLL_MS = 15_000;
/** How long a call may stay connecting before it is given up with an error. */
export const CONNECT_MS = 20_000;
/** How long an answer from the lock screen waits for the app to reach a Mac. */
const ANSWER_WAIT_MS = 12_000;
/**
 * Android call output order: bluetooth/headset first, otherwise speakerphone (matching
 * @livekit/react-native's default), since Android has no CallKit/proximity-earpiece flow and the
 * person watches CallScreen while talking. Tapping Speaker switches to earpiece when available.
 */
const ANDROID_PREFERRED_OUTPUTS: ("bluetooth" | "headset" | "speaker" | "earpiece")[] = [
  "bluetooth",
  "headset",
  "speaker",
  "earpiece",
];
/**
 * AudioSwitchManager runs CommDeviceAudioSwitch setup asynchronously on its dedicated
 * AudioSwitchManagerThread (livekit/client-sdk-react-native#474). Polling getAudioOutputs waits
 * for AudioSwitch activation and device discovery without re-calling startAudioSession (which
 * would bump the creation generation and drop an in-flight CommDeviceAudioSwitch initialization).
 */
const ANDROID_AUDIO_READY_ATTEMPTS = 12;
const ANDROID_AUDIO_READY_STEP_MS = 50;
const ANDROID_AUDIO_STOP_SETTLE_MS = 60;
/**
 * Keeps LiveKit's native iOS AudioDeviceModule aligned with CallKit's playAndRecord/voiceChat
 * session from the first remote track through mic publish. Without this, LiveKit's default
 * playout policy switches AVAudioSession to playback/spokenAudio when the agent's audio arrives
 * before setMicrophoneEnabled(true), forcing an AVAudioEngine category teardown/restart during
 * synchronous peerConnectionAddTransceiver while fighting CallKit and deactivateOnStop.
 */
const IOS_CALL_AUDIO_CONFIG = {
  audioCategory: "playAndRecord" as const,
  audioCategoryOptions: ["allowBluetooth", "allowBluetoothA2DP", "allowAirPlay"] as const,
  audioMode: "voiceChat" as const,
};
function iosCallAudioPolicy(callKit: boolean): IOSAudioSessionPolicy {
  return {
    recording: {
      audioCategory: IOS_CALL_AUDIO_CONFIG.audioCategory,
      audioCategoryOptions: [...IOS_CALL_AUDIO_CONFIG.audioCategoryOptions],
      audioMode: IOS_CALL_AUDIO_CONFIG.audioMode,
    },
    recordingWithoutVoiceProcessing: {
      audioCategory: IOS_CALL_AUDIO_CONFIG.audioCategory,
      audioCategoryOptions: [...IOS_CALL_AUDIO_CONFIG.audioCategoryOptions],
      audioMode: IOS_CALL_AUDIO_CONFIG.audioMode,
    },
    playout: {
      audioCategory: IOS_CALL_AUDIO_CONFIG.audioCategory,
      audioCategoryOptions: [...IOS_CALL_AUDIO_CONFIG.audioCategoryOptions],
      audioMode: IOS_CALL_AUDIO_CONFIG.audioMode,
    },
    deactivateOnStop: !callKit,
  };
}

async function ensureAndroidMicPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  const permission = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
  try {
    if (await PermissionsAndroid.check(permission)) return true;
    const result = await PermissionsAndroid.request(permission);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

async function waitForAndroidAudioOutputs(isCurrent: () => boolean): Promise<string[]> {
  for (let attempt = 0; attempt < ANDROID_AUDIO_READY_ATTEMPTS; attempt++) {
    if (!isCurrent()) return [];
    let outputs: string[] = [];
    try {
      outputs = await AudioSession.getAudioOutputs();
    } catch {
      outputs = [];
    }
    if (outputs.length > 0) return outputs;
    if (attempt < ANDROID_AUDIO_READY_ATTEMPTS - 1) {
      await wait(ANDROID_AUDIO_READY_STEP_MS);
    }
  }
  return [];
}

async function applyAndroidSpeaker(
  on: boolean,
  knownOutputs?: string[],
  isStillWanted?: () => boolean,
): Promise<void> {
  let outputs = knownOutputs ?? [];
  if (outputs.length === 0) {
    try {
      outputs = await AudioSession.getAudioOutputs();
    } catch {
      outputs = [];
    }
  }
  if (outputs.length === 0) {
    outputs = await waitForAndroidAudioOutputs(() => (isStillWanted ? isStillWanted() : androidAudioSessionActive));
  }
  if (isStillWanted && !isStillWanted()) return;
  if (on) {
    if (outputs.length > 0 && !outputs.includes("speaker")) {
      throw new Error("speaker output unavailable");
    }
    await AudioSession.selectAudioOutput("speaker");
    return;
  }
  const target = outputs.includes("bluetooth")
    ? "bluetooth"
    : outputs.includes("headset")
      ? "headset"
      : outputs.includes("earpiece")
        ? "earpiece"
        : null;
  if (outputs.length > 0 && target === null) {
    throw new Error("non-speaker output unavailable");
  }
  await AudioSession.selectAudioOutput(target ?? "earpiece");
}

/** PushKit delivers incoming rings even while the app is open, so periodic idle polling is unnecessary. */
export function hasVoipPush(): boolean {
  try {
    return Boolean(RubatoCall?.getVoipToken?.());
  } catch {
    return false;
  }
}

interface Joined {
  readonly call: CallRecord;
  readonly url: string;
  readonly token: string;
}

export interface CallableCompanion {
  readonly id: string;
  readonly title?: string;
  readonly ready: boolean;
  readonly reason?: string;
}

const liveByEnv = new Map<EnvironmentId, PollSnapshot<CallRecord>>();
export const callApi = {
  async live(env: EnvironmentId) {
    const previous = liveByEnv.get(env);
    const response = await postRubato<unknown>(env, CALL_ROUTE, "live",
      { versioned: true, summaryOnly: true, revision: previous?.revision }, { timeoutMs: 6_000 });
    const next = pollSnapshot(previous, response, "calls");
    if (liveByEnv.get(env) === previous) {
      liveByEnv.set(env, next);
      if (liveByEnv.size > 16) liveByEnv.delete(liveByEnv.keys().next().value!);
    }
    return next.rows;
  },
  async calls(env: EnvironmentId, companion: string, previous?: PollSnapshot<CallRecord>, signal?: AbortSignal) {
    const response = await postRubato<unknown>(env, CALL_ROUTE, "calls",
      { companion, versioned: true, summaryOnly: true, revision: previous?.revision }, signal ? { signal } : {});
    return pollSnapshot(previous, response, "calls");
  },
  async call(env: EnvironmentId, companion: string, callId: string, signal?: AbortSignal) {
    const records = await postRubato<CallRecord[]>(env, CALL_ROUTE, "calls", { companion, callId }, signal ? { signal } : {});
    // Older paired Macs ignore the id filter and return the room's history.
    return pollSnapshot<CallRecord>(undefined, records, "calls").rows.find((item) => item.id === callId && item.companion === companion) ?? null;
  },
  companions: (env: EnvironmentId, options?: { readonly waitForConnectionMs?: number }) =>
    postRubato<CallableCompanion[]>(env, CALL_ROUTE, "companions", {}, options),
  dial: (env: EnvironmentId, companion: string) => postRubato<Joined>(env, CALL_ROUTE, "dial", { companion }),
  answer: (env: EnvironmentId, callId: string) => postRubato<Joined>(env, CALL_ROUTE, "answer", { callId }),
  decline: (env: EnvironmentId, callId: string) => postRubato<CallRecord>(env, CALL_ROUTE, "decline", { callId }),
  hangup: (env: EnvironmentId, callId: string) => postRubato<CallRecord>(env, CALL_ROUTE, "hangup", { callId }),
};

/** What the companion is doing on a live call, as LiveKit's agent state names it. */
export type CallAgentState = "connecting" | "listening" | "thinking" | "speaking";

export interface CurrentCall {
  readonly call: CallRecord;
  readonly environmentId: EnvironmentId;
  readonly state: CallAgentState;
  readonly muted: boolean;
  readonly speaker: boolean;
  /** When the audio connected; null while connecting. */
  readonly connectedAt: number | null;
  readonly lines: readonly CallLine[];
  /** CallKit shows this call; false when the system refused it (LiveKit runs the audio either way). */
  readonly callKit: boolean;
}

export interface CallView {
  readonly current: CurrentCall | null;
  /** A companion's ring the app shows itself, only where CallKit is not built in. */
  readonly ringing: (CallRecord & { readonly environmentId: EnvironmentId }) | null;
  readonly error: string | null;
  /** Bumps whenever a call this phone saw ends, so a room fetches its call cards again. */
  readonly version: number;
  /** The call screen is put away so the app can be used; the call goes on and a pill brings it back. */
  readonly minimized: boolean;
}

export interface CallAudioDiagnostics {
  readonly remoteAudioTracks: number;
  readonly remoteAudioMuted: boolean;
  readonly audioPlaybackAllowed: boolean;
  readonly audioOutputs: readonly string[];
  readonly lastTrackSubscriptionError: string | null;
  readonly lastMediaDeviceError: string | null;
  readonly androidAudio: RubatoAndroidAudioDiagnostics | null;
  readonly inboundAudioBytes: number | null;
  readonly inboundAudioPackets: number | null;
}

const EMPTY_DIAGNOSTICS: CallAudioDiagnostics = {
  remoteAudioTracks: 0,
  remoteAudioMuted: false,
  audioPlaybackAllowed: true,
  audioOutputs: [],
  lastTrackSubscriptionError: null,
  lastMediaDeviceError: null,
  androidAudio: null,
  inboundAudioBytes: null,
  inboundAudioPackets: null,
};

let diagnostics: CallAudioDiagnostics = EMPTY_DIAGNOSTICS;
export const readCallAudioDiagnostics = (): CallAudioDiagnostics => diagnostics;

function safeAndroidCall<T>(action: (mod: NonNullable<typeof RubatoAndroidCall>) => T): T | undefined {
  if (Platform.OS !== "android" || !RubatoAndroidCall) return undefined;
  try {
    return action(RubatoAndroidCall);
  } catch {
    return undefined;
  }
}

let view: CallView = { current: null, ringing: null, error: null, version: 0, minimized: false };
let androidKeepScreenOn = false;
const listeners = new Set<() => void>();
const roomListeners = new Set<() => void>();
export function subscribeRoomCalls(listener: () => void) {
  roomListeners.add(listener);
  return () => { roomListeners.delete(listener); };
}
function publish(next: Partial<CallView>) {
  const previous = view;
  view = { ...view, ...next };
  const keepScreenOn = Boolean(view.current && !view.minimized);
  if (keepScreenOn !== androidKeepScreenOn) {
    androidKeepScreenOn = keepScreenOn;
    safeAndroidCall((mod) => mod.setKeepScreenOn(keepScreenOn));
  }
  if (previous.version !== view.version || Boolean(previous.current) !== Boolean(view.current)) {
    for (const listener of roomListeners) listener();
  }
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const readCallView = () => view;

const readVersion = () => view.version;
const readOnCall = () => view.current !== null;
const readError = () => view.error;
const readRinging = () => view.ringing !== null;
export const useCallVersion = () => useSyncExternalStore(subscribeRoomCalls, readVersion);
export const useOnCall = () => useSyncExternalStore(subscribeRoomCalls, readOnCall);

export const useCallError = () => useSyncExternalStore(subscribe, readError);
export const useRinging = () => useSyncExternalStore(subscribe, readRinging);

export function useCallView(): CallView {
  return useSyncExternalStore(subscribe, readCallView);
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ── a live call ──────────────────────────────────────────────────────────────────────────────────

let room: Room | null = null;
let dialing = false;
let iosCallAudioPolicyOwner: Room | null = null;
let androidAudioSessionActive = false;
let androidCallServiceActive = false;
let androidAudioReady = false;
let androidSpeakerTouched = false;
let androidLastStoppedAt = 0;
// Android's service, hardware volume stream and AudioSession are shared by every room.
let androidTeardown: Promise<void> | undefined;
// The Mac keeps a companion busy until hangup finishes, even after the phone hides the call.
const androidHangups = new Map<string, Promise<void>>();
const companionKey = (env: EnvironmentId, companion: string) => JSON.stringify([env, companion]);
let releaseCallAudio: (() => void) | null = null;
const remoteAudioTracks = new Set<RemoteTrack>();
/**
 * Holds off T3's deferred app-update restart (it waits out foreground handoffs) while a call is on:
 * a restart reloads the JavaScript, which drops the call's audio while CallKit still shows the call.
 */
let releaseUpdateHold: (() => void) | null = null;

function update(target: Room, patch: Partial<CurrentCall>) {
  if (room === target && view.current) publish({ current: { ...view.current, ...patch } });
}

function refreshRemoteAudioDiagnostics(target: Room, extra?: Partial<CallAudioDiagnostics>) {
  if (room !== target) return;
  const muted = remoteAudioTracks.size > 0 && [...remoteAudioTracks].every((track) => track.isMuted);
  diagnostics = {
    ...diagnostics,
    remoteAudioTracks: remoteAudioTracks.size,
    remoteAudioMuted: muted,
    androidAudio: safeAndroidCall((mod) => mod.getAudioDiagnostics()) ?? diagnostics.androidAudio,
    ...extra,
  };
}

/** Collects live audio routing and inbound-rtp stats for the active call (diagnostics/debugging). */
export async function collectCallAudioDiagnostics(): Promise<CallAudioDiagnostics> {
  let outputs = diagnostics.audioOutputs;
  if (Platform.OS === "android") {
    try {
      outputs = await AudioSession.getAudioOutputs();
    } catch {
      // keep last observed outputs
    }
  }
  const androidAudio = safeAndroidCall((mod) => mod.getAudioDiagnostics()) ?? null;
  let inboundAudioBytes: number | null = null;
  let inboundAudioPackets: number | null = null;
  for (const track of remoteAudioTracks) {
    if (!("getRTCStatsReport" in track) || typeof track.getRTCStatsReport !== "function") continue;
    try {
      const report = await track.getRTCStatsReport();
      report?.forEach((stat: Record<string, unknown>) => {
        if (stat.type === "inbound-rtp" && (stat.kind === "audio" || stat.mediaType === "audio")) {
          if (typeof stat.bytesReceived === "number") {
            inboundAudioBytes = (inboundAudioBytes ?? 0) + stat.bytesReceived;
          }
          if (typeof stat.packetsReceived === "number") {
            inboundAudioPackets = (inboundAudioPackets ?? 0) + stat.packetsReceived;
          }
        }
      });
    } catch {
      // Stats collection is best-effort only.
    }
  }
  diagnostics = {
    ...diagnostics,
    audioOutputs: outputs,
    androidAudio,
    inboundAudioBytes,
    inboundAudioPackets,
  };
  return diagnostics;
}

async function join(
  environmentId: EnvironmentId,
  joined: Joined,
  callKit: boolean,
  preAcquiredAudioGate?: () => void,
) {
  const next = new Room({
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  room = next;
  androidAudioReady = false;
  androidSpeakerTouched = false;
  remoteAudioTracks.clear();
  diagnostics = EMPTY_DIAGNOSTICS;
  releaseUpdateHold ??= beginForegroundHandoff();
  publish({
    error: null,
    ringing: null,
    minimized: false,
    current: {
      call: joined.call,
      environmentId,
      state: "connecting",
      muted: false,
      speaker: false,
      connectedAt: null,
      lines: [],
      callKit,
    },
  });
  // Any failure on the way in ends the call and says why, instead of leaving it connecting.
  const giveUp = setTimeout(() => {
    if (room === next && view.current?.connectedAt === null) void fail(copy.callFailed);
  }, CONNECT_MS);
  const stateOf = (participant: Participant) => {
    const state = participant.attributes["lk.agent.state"];
    if (state === "listening" || state === "thinking" || state === "speaking") update(next, { state });
  };
  next.on(RoomEvent.ParticipantAttributesChanged, (_changed, participant) => stateOf(participant));
  next.on(RoomEvent.ParticipantConnected, (participant) => stateOf(participant));
  if (RoomEvent.TrackSubscribed) {
    next.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (room !== next || track.kind !== "audio") return;
      remoteAudioTracks.add(track);
      if ("setVolume" in track && typeof track.setVolume === "function") {
        try {
          track.setVolume(1);
        } catch {
          // Ignore if track detached concurrently.
        }
      }
      refreshRemoteAudioDiagnostics(next);
      if (Platform.OS === "android") {
        const androidDiag = diagnostics.androidAudio;
        if (androidDiag && (androidDiag.voiceCallVolume === 0 || androidDiag.mode !== 3)) {
          console.warn(
            `[rubato-call] remote audio subscribed with mode=${androidDiag.mode} voiceVol=${androidDiag.voiceCallVolume}/${androidDiag.voiceCallMaxVolume} commDev=${androidDiag.communicationDeviceType ?? "none"}`,
          );
        }
      }
    });
  }
  if (RoomEvent.TrackUnsubscribed) {
    next.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      if (room !== next || track.kind !== "audio") return;
      remoteAudioTracks.delete(track);
      refreshRemoteAudioDiagnostics(next);
    });
  }
  const onTrackMuteChange = (publication: TrackPublication, participant: Participant) => {
    if (room !== next || publication.kind !== "audio" || participant.identity === next.localParticipant.identity) return;
    refreshRemoteAudioDiagnostics(next);
  };
  if (RoomEvent.TrackMuted) next.on(RoomEvent.TrackMuted, onTrackMuteChange);
  if (RoomEvent.TrackUnmuted) next.on(RoomEvent.TrackUnmuted, onTrackMuteChange);
  if (RoomEvent.TrackSubscriptionFailed) {
    next.on(RoomEvent.TrackSubscriptionFailed, (trackSid: string, _participant: Participant, reason?: unknown) => {
      if (room !== next) return;
      const detail = `${trackSid}:${reason ?? "unknown"}`;
      diagnostics = { ...diagnostics, lastTrackSubscriptionError: detail };
      console.warn(`[rubato-call] track subscription failed: ${detail}`);
    });
  }
  if (RoomEvent.MediaDevicesError) {
    next.on(RoomEvent.MediaDevicesError, (error: Error) => {
      if (room !== next) return;
      diagnostics = { ...diagnostics, lastMediaDeviceError: message(error) };
      console.warn(`[rubato-call] media device error: ${message(error)}`);
    });
  }
  if (RoomEvent.AudioPlaybackStatusChanged) {
    next.on(RoomEvent.AudioPlaybackStatusChanged, (playing?: boolean) => {
      if (room !== next) return;
      const allowed = typeof playing === "boolean" ? playing : Boolean(next.canPlaybackAudio);
      diagnostics = { ...diagnostics, audioPlaybackAllowed: allowed };
      if (!allowed) {
        console.warn("[rubato-call] audio playback blocked; requesting startAudio()");
        void next.startAudio?.().catch(() => undefined);
      }
    });
  }
  next.on(RoomEvent.Disconnected, () => {
    if (room === next) void finish("remoteEnded");
  });
  const latest = new Map<CallLine["who"], { id: string; line: CallLine }>();
  next.registerTextStreamHandler("lk.transcription", async (reader, participant) => {
    const who = participant.identity === next.localParticipant.identity ? "me" : "companion";
    const segment = reader.info.attributes?.["lk.segment_id"] ?? reader.info.id;
    const previous = latest.get(who);
    const entry: { id: string; line: CallLine } = previous?.id === segment ? previous : { id: segment, line: { who, text: "", at: Date.now() } };
    let text = "";
    let started = false;
    for await (const chunk of reader) {
      text += chunk;
      if (!started) {
        started = true;
        latest.set(who, entry);
      }
      if (latest.get(who) !== entry) continue;
      entry.line = { who, text, at: entry.line.at };
      update(next, { lines: Array.from(latest.values(), value => value.line) });
    }
  });
  try {
    const releaseGate = preAcquiredAudioGate ?? (await enterCallAudioSession());
    if (room !== next) {
      releaseGate();
      return;
    }
    releaseCallAudio?.();
    releaseCallAudio = releaseGate;
    if (Platform.OS === "ios") {
      setupIOSAudioManagement?.(false, iosCallAudioPolicy(callKit));
      iosCallAudioPolicyOwner = next;
    }
    if (Platform.OS === "android") {
      if (androidTeardown) {
        await androidTeardown;
        if (room !== next) return;
      }
      androidCallServiceActive = true;
      safeAndroidCall((mod) => {
        mod.startCallService(joined.call.title ?? joined.call.companion);
        mod.setCallAudioControl(true);
      });
      const sinceStop = Date.now() - androidLastStoppedAt;
      if (androidLastStoppedAt > 0 && sinceStop < ANDROID_AUDIO_STOP_SETTLE_MS) {
        await wait(ANDROID_AUDIO_STOP_SETTLE_MS - sinceStop);
        if (room !== next) return;
      }
      await AudioSession.configureAudio({
        android: {
          preferredOutputList: ANDROID_PREFERRED_OUTPUTS,
          audioTypeOptions: AndroidAudioTypePresets.communication,
        },
      });
      if (room !== next) return;
      await AudioSession.setDefaultRemoteAudioTrackVolume?.(1);
      if (room !== next) return;
      androidAudioSessionActive = true;
      await AudioSession.startAudioSession();
      if (room !== next) return;
      const outputs = await waitForAndroidAudioOutputs(() => room === next);
      if (room !== next) return;
      androidAudioReady = true;
      refreshRemoteAudioDiagnostics(next, { audioOutputs: outputs });
      if (androidSpeakerTouched && view.current) {
        const wanted = view.current.speaker;
        void applyAndroidSpeaker(wanted, outputs, () => room === next && view.current?.speaker === wanted).catch(() => {
          if (room === next && view.current?.speaker === wanted) {
            publish({ current: { ...view.current, speaker: !wanted } });
          }
        });
      } else if (!outputs.includes("bluetooth") && !outputs.includes("headset") && outputs.includes("speaker")) {
        // Reflect AudioSwitch's speaker default without pinning userSelectedAudioDevice so
        // bluetooth/headset hot-plug continues to auto-route.
        update(next, { speaker: true });
      }
    }
    await next.connect(joined.url, joined.token);
    if (room !== next) return;
    await next.localParticipant.setMicrophoneEnabled(true);
    if (room !== next) return;
    for (const participant of next.remoteParticipants.values()) stateOf(participant);
    refreshRemoteAudioDiagnostics(next);
    update(next, { connectedAt: Date.now(), state: view.current?.state === "connecting" ? "listening" : view.current?.state });
    if (joined.call.uuid) RubatoCall?.reportConnected(joined.call.uuid);
  } catch (error) {
    if (room === next) await fail(message(error));
  } finally {
    clearTimeout(giveUp);
  }
}

async function fail(text: string) {
  await finish("failed");
  publish({ error: text });
}

/** Leaves the call on this phone, tells the Mac and takes it off the system call screen. */
function finish(reason: RubatoCallEndReason): Promise<void> {
  const current = view.current;
  const done = leaveCall(reason);
  if (Platform.OS !== "android" || !current) return done;
  const key = companionKey(current.environmentId, current.call.companion);
  androidHangups.set(key, done);
  return done.finally(() => {
    if (androidHangups.get(key) === done) androidHangups.delete(key);
  });
}

async function leaveCall(reason: RubatoCallEndReason) {
  const current = view.current;
  const ending = room;
  const stopAndroidAudio = androidAudioSessionActive;
  const stopAndroidService = androidCallServiceActive;
  const releaseGate = releaseCallAudio;
  room = null;
  androidAudioSessionActive = false;
  androidCallServiceActive = false;
  androidAudioReady = false;
  androidSpeakerTouched = false;
  releaseCallAudio = null;
  remoteAudioTracks.clear();
  releaseUpdateHold?.();
  releaseUpdateHold = null;
  if (current) publish({ current: null, minimized: false, version: view.version + 1 });
  const disconnected = ending?.disconnect().catch(() => undefined);
  if (stopAndroidAudio || stopAndroidService) {
    androidTeardown = (async () => {
      await disconnected;
      if (stopAndroidAudio) {
        await AudioSession.stopAudioSession().catch(() => undefined);
        androidLastStoppedAt = Date.now();
      }
      if (stopAndroidService) {
        safeAndroidCall((mod) => {
          mod.setCallAudioControl(false);
          mod.stopCallService();
        });
      }
    })();
    await androidTeardown;
  } else {
    await disconnected;
  }
  // A quick redial can install its own policy before the previous disconnect settles.
  if (ending && iosCallAudioPolicyOwner === ending) {
    iosCallAudioPolicyOwner = null;
    setupIOSAudioManagement?.();
  }
  releaseGate?.();
  if (!current) return;
  if (current.call.uuid) RubatoCall?.endCall(current.call.uuid, reason);
  await callApi.hangup(current.environmentId, current.call.id).catch(() => undefined);
}

// ── rings ────────────────────────────────────────────────────────────────────────────────────────

/** Rings the system call screen shows, by CallKit uuid, until they are answered or stop. */
type Ring = RubatoCallInfo & { environmentId?: EnvironmentId };
const rings = new Map<string, Ring>();

/** What every paired Mac says is live now; a Mac that does not answer is marked failed. */
async function liveAnswers(): Promise<LiveAnswer[]> {
  return Promise.all(
    pairedEnvironmentIds().map((environmentId) =>
      callApi.live(environmentId).then(
        (live): LiveAnswer => ({ environmentId, live }),
        (): LiveAnswer => ({ environmentId, failed: true }),
      ),
    ),
  );
}

/** How a ring that is no longer live ended, for CallKit's reason. */
async function endedRingReason(environmentId: EnvironmentId | undefined, ring: RubatoCallInfo): Promise<RubatoCallEndReason> {
  if (environmentId && ring.companion && ring.callId) {
    const call = await callApi.call(environmentId, ring.companion, ring.callId).catch(() => null);
    if (call?.status === "active" || call?.status === "ended") return "answeredElsewhere";
    if (call?.status === "declined") return "declinedElsewhere";
  }
  return "unanswered";
}

let ringWatch: ReturnType<typeof setInterval> | null = null;
let ringPollRunning = false;

/**
 * While the system call screen rings, asks the Macs whether the ring is still for this phone. It
 * ends only on a Mac's word (ringCheck); with no Mac reachable it rings on until ringUntil.
 */
function watchRings() {
  if (ringWatch !== null) return;
  ringWatch = setInterval(() => {
    if (rings.size === 0) {
      if (ringWatch !== null) clearInterval(ringWatch);
      ringWatch = null;
      return;
    }
    // A slow Mac must not stack polls on top of each other.
    if (ringPollRunning) return;
    ringPollRunning = true;
    void (async () => {
      try {
        const answers = await liveAnswers();
        for (const [uuid, ring] of rings) {
          if (ring.state !== "ringing" || !ring.callId) continue;
          const check = ringCheck(ring.callId, ring.environmentId, answers);
          if (check.kind === "unknown") continue;
          if (check.kind === "ringing") {
            rings.set(uuid, { ...ring, environmentId: check.environmentId as EnvironmentId });
            continue;
          }
          rings.delete(uuid);
          RubatoCall?.endCall(
            uuid,
            check.kind === "taken" ? "answeredElsewhere" : await endedRingReason(check.environmentId as EnvironmentId, ring),
          );
        }
      } finally {
        ringPollRunning = false;
      }
    })();
  }, RING_POLL_MS);
}

function onIncoming(info: RubatoCallInfo) {
  rings.set(info.uuid, { ...info, state: "ringing" });
  watchRings();
}

/** The person answered on the system call screen, maybe before the app had reached any Mac. */
async function onAnswer(info: RubatoCallInfo) {
  const existing = rings.get(info.uuid);
  if (existing?.state === "answering") return;
  const ring: Ring = { ...(existing ?? info), state: "answering" };
  rings.set(info.uuid, ring);
  if (!ring.callId) {
    rings.delete(info.uuid);
    RubatoCall?.endCall(info.uuid, "failed");
    return;
  }
  const until = Date.now() + ANSWER_WAIT_MS;
  let lastError: unknown = null;
  while (rings.get(info.uuid) === ring && Date.now() < until) {
    const order = [ring.environmentId, ...pairedEnvironmentIds()].filter(
      (id, index, all): id is EnvironmentId => id !== undefined && all.indexOf(id) === index,
    );
    for (const environmentId of order) {
      try {
        const joined = await callApi.answer(environmentId, ring.callId);
        // CallKit can end the call while the Mac is still returning its answer.
        if (rings.get(info.uuid) !== ring) {
          await callApi.hangup(environmentId, joined.call.id).catch(() => undefined);
          return;
        }
        rings.delete(info.uuid);
        await join(environmentId, { ...joined, call: { ...joined.call, uuid: joined.call.uuid ?? info.uuid } }, true);
        return;
      } catch (error) {
        if (rings.get(info.uuid) !== ring) return;
        lastError = error;
        if (isRubatoRequestError(error) && error.status === 409) {
          // Taken on another device, or over: the ring here ends with that reason.
          rings.delete(info.uuid);
          RubatoCall?.endCall(info.uuid, /elsewhere/.test(error.message) ? "answeredElsewhere" : "unanswered");
          publish({ error: /elsewhere/.test(error.message) ? copy.answeredElsewhere : null });
          return;
        }
        // 404: another Mac's call; anything else: this Mac is not reachable yet.
      }
    }
    await wait(800);
  }
  if (rings.get(info.uuid) !== ring) return;
  rings.delete(info.uuid);
  RubatoCall?.endCall(info.uuid, "failed");
  publish({ error: lastError ? message(lastError) : copy.callFailed });
}

/** The person ended the call or declined the ring on the system call screen. */
async function onEnd(info: RubatoCallInfo & { by: "person" | "system" }) {
  if (view.current?.call.uuid === info.uuid) {
    await finish("remoteEnded");
    return;
  }
  const ring = rings.get(info.uuid);
  rings.delete(info.uuid);
  const callId = ring?.callId ?? info.callId;
  if (!callId || info.by !== "person") return;
  const order = [ring?.environmentId, ...pairedEnvironmentIds()].filter(
    (id, index, all): id is EnvironmentId => id !== undefined && all.indexOf(id) === index,
  );
  for (const environmentId of order) {
    try {
      await callApi.decline(environmentId, callId);
      break;
    } catch {
      // Not this Mac's call, or already over.
    }
  }
  publish({ version: view.version + 1 });
}

async function onMute(event: { uuid: string; muted: boolean }) {
  if (!room || view.current?.call.uuid !== event.uuid) return;
  const target = room;
  await target.localParticipant.setMicrophoneEnabled(!event.muted).catch(() => undefined);
  update(target, { muted: event.muted });
}

let livePollRunning = false;

/**
 * A ring found while the app is open: shown on the system call screen (CallKit lets an app report a
 * call any time), or in the app itself where CallKit is not built in.
 */
export async function pollLiveRings() {
  if (livePollRunning) return;
  livePollRunning = true;
  let ownerEndedRing = false;
  try {
    for (const environmentId of pairedEnvironmentIds()) {
      let live: readonly CallRecord[];
      try {
        live = await callApi.live(environmentId);
      } catch {
        continue;
      }
      const ringing = live.find((call) => call.status === "ringing" && call.direction === "incoming");
      if (!RubatoCall) {
        if (view.current) continue;
        if (!ringing) {
          if (view.ringing?.environmentId === environmentId) ownerEndedRing = true;
          continue;
        }
        if (ringing.id !== view.ringing?.id) publish({ ringing: { ...ringing, environmentId } });
        return; // The in-app screen can show only one call. Another Mac cannot cancel this ring.
      }
      if (!ringing?.uuid || rings.has(ringing.uuid) || view.current?.call.id === ringing.id) continue;
      const info: RubatoCallInfo = {
        uuid: ringing.uuid,
        callId: ringing.id,
        companion: ringing.companion,
        title: ringing.title ?? ringing.companion,
        reason: ringing.reason,
        ringUntil: ringing.ringUntil ?? null,
        direction: "incoming",
      };
      rings.set(info.uuid, { ...info, state: "ringing", environmentId });
      await RubatoCall.reportIncomingCall(info).catch(() => false);
      watchRings();
    }
    const shown = view.ringing;
    // An idle sibling cannot end this ring if its Mac is reconnecting. Use the caller’s deadline
    // when it stays offline, so the fallback screen cannot outlive the call indefinitely.
    if (shown && !view.current && (ownerEndedRing || (shown.ringUntil != null && shown.ringUntil <= Date.now()))) {
      publish({ ringing: null });
    }
  } finally {
    livePollRunning = false;
  }
}

let started = false;

/** Wires the system call screen to this store once; RubatoCallHost calls it as the app starts. */
export function startCallBridge() {
  if (started || !RubatoCall) return;
  started = true;
  RubatoCall.addListener("incoming", onIncoming);
  RubatoCall.addListener("answer", (event) => void onAnswer(event));
  RubatoCall.addListener("end", (event) => void onEnd(event));
  RubatoCall.addListener("mute", (event) => void onMute(event));
  // A ring answered or showing before this ran (the app was launched by the push).
  for (const call of RubatoCall.activeCalls()) {
    if (call.state === "ringing") onIncoming(call);
    if (call.state === "answering") void onAnswer(call);
    // A call CallKit still shows as connecting or on, though this JavaScript has just started and
    // holds no audio for it: the app was reloaded under it. Ending it leaves no silent call behind.
    if (call.state === "connecting" || call.state === "active") RubatoCall.endCall(call.uuid, "failed");
  }
}

// ── the person's actions ─────────────────────────────────────────────────────────────────────────

export const callActions = {
  async dial(environmentId: EnvironmentId, companion: string, title: string) {
    if (dialing || view.current || room) return;
    dialing = true;
    let preAcquiredAudioGate: (() => void) | undefined;
    try {
    if (!(await ensureAndroidMicPermission())) {
      publish({ error: copy.micPermissionDenied });
      return;
    }
    const previous = androidHangups.get(companionKey(environmentId, companion));
    if (previous) await previous;
    if (view.current || room) return;
    let joined: Joined;
    try {
      joined = await callApi.dial(environmentId, companion);
    } catch (error) {
      publish({ error: message(error) });
      return;
    }
    if (Platform.OS === "ios") {
      // Claim the expo-audio gate BEFORE CallKit activates AVAudioSession so delayed
      // expo-audio deactivation can never race with CXStartCallAction / LiveKit.
      preAcquiredAudioGate = await enterCallAudioSession();
    }
    let callKit = false;
    if (RubatoCall && joined.call.uuid) {
      try {
        await RubatoCall.startOutgoingCall({
          uuid: joined.call.uuid,
          callId: joined.call.id,
          companion,
          title,
          direction: "outgoing",
        });
        callKit = true;
      } catch {
        // The system refused (another call is on): the call goes on without the system call screen.
      }
    }
    const handedGate = preAcquiredAudioGate;
    preAcquiredAudioGate = undefined;
    dialing = false;
    await join(environmentId, joined, callKit, handedGate);
    } finally {
      preAcquiredAudioGate?.();
      dialing = false;
    }
  },
  /** Answers the app's own ring (only shown where CallKit is not built in). */
  async answer() {
    const ringing = view.ringing;
    if (!ringing) return;
    if (!(await ensureAndroidMicPermission())) {
      publish({ error: copy.micPermissionDenied });
      return;
    }
    if (view.current || room || view.ringing?.id !== ringing.id) return;
    publish({ ringing: null });
    try {
      const joined = await callApi.answer(ringing.environmentId, ringing.id);
      await join(ringing.environmentId, joined, false);
    } catch (error) {
      publish({ error: message(error) });
    }
  },
  async decline() {
    const ringing = view.ringing;
    if (!ringing) return;
    publish({ ringing: null, version: view.version + 1 });
    await callApi.decline(ringing.environmentId, ringing.id).catch(() => undefined);
  },
  hangUp() {
    const current = view.current;
    if (!current) return;
    // Through CallKit when it shows the call, so the system screen ends with it.
    if (current.callKit && current.call.uuid && RubatoCall) RubatoCall.requestEnd(current.call.uuid);
    else void finish("remoteEnded");
  },
  setMuted(muted: boolean) {
    const current = view.current;
    if (!current || !room) return;
    if (current.callKit && current.call.uuid && RubatoCall) {
      RubatoCall.setMuted(current.call.uuid, muted);
      return;
    }
    const target = room;
    void target.localParticipant.setMicrophoneEnabled(!muted).then(
      () => update(target, { muted }),
      () => undefined,
    );
  },
  setSpeaker(on: boolean) {
    if (!view.current) return;
    publish({ current: { ...view.current, speaker: on } });
    if (Platform.OS === "android" && !RubatoCall) {
      androidSpeakerTouched = true;
      if (!androidAudioReady) return;
      const target = room;
      void applyAndroidSpeaker(on, undefined, () => room === target && view.current?.speaker === on).catch(() => {
        if (room === target && view.current?.speaker === on) {
          publish({ current: { ...view.current, speaker: !on } });
        }
      });
      return;
    }
    RubatoCall?.setSpeaker(on);
  },
  dismissError: () => publish({ error: null }),
  /** Puts the call screen away; the call goes on. */
  minimize() {
    if (view.current && !view.minimized) publish({ minimized: true });
  },
  /** Brings the call screen back. */
  restore() {
    if (view.minimized) publish({ minimized: false });
  },
};
