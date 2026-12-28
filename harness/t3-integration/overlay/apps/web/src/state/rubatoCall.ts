import { roomList, type RoomList, retainEqual } from "./rubatoRoomCache";
// Voice calls with companions, the app side (harness/companion/call-agent owns calls; the server's
// /rubato/call route passes the person's actions to it, src/call/service.mjs). Any window of the app
// rings when a companion calls, the first device to answer takes the call, and the others stop.
// Audio goes over LiveKit: its browser client is loaded only when a call starts (public/rubato-livekit-client.mjs).
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { useRubatoRoomVisible } from "../hooks/useRubatoRoomVisible";

import { uiText } from "../rubatoI18n";
import { postRubato } from "./rubatoHttp";
import { useReadyEnvironmentId } from "./rubatoCompanion";

const CALL_ROUTE = "/rubato/call";
/** How often the app asks whether a companion is calling. */
export const RING_POLL_MS = 1500;
/** Backoff when the call service is unavailable; capped at 15s (well under the 40s ring expiry). */
const RING_POLL_BACKOFF_MS = [5_000, 10_000, 15_000] as const;
/** Maximum time a single ring poll request may remain in flight before aborting and retrying. */
export const RING_POLL_TIMEOUT_MS = 8_000;

/** Returns the next ringing-poll delay; backs off when the call service is unavailable (e.g. 503). */
export function nextRingPollDelayMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return RING_POLL_MS;
  const index = Math.min(consecutiveFailures - 1, RING_POLL_BACKOFF_MS.length - 1);
  return RING_POLL_BACKOFF_MS[index]!;
}

export type CallStatus = "ringing" | "active" | "ended" | "missed" | "declined";
export interface CallLine {
  readonly who: "me" | "companion";
  readonly text: string;
  readonly at: number;
}
export interface CallRecord {
  readonly id: string;
  readonly companion: string;
  /** "outgoing": the person called; "incoming": the companion called. */
  readonly direction: "outgoing" | "incoming";
  readonly status: CallStatus;
  readonly reason: string | null;
  readonly createdAt: number;
  readonly answeredAt: number | null;
  readonly endedAt: number | null;
  readonly transcriptCount?: number;
  readonly summaryOnly?: boolean;
  readonly transcript: readonly CallLine[];
}
interface Joined {
  readonly call: CallRecord;
  readonly url: string;
  readonly token: string;
}

const act = <T>(env: EnvironmentId | null, action: string, body: Record<string, unknown> = {}, signal?: AbortSignal) =>
  postRubato<T>(env, CALL_ROUTE, action, body, "voice calls", signal);

export const rubatoCall = {
  live: (env: EnvironmentId | null, signal: AbortSignal, revision?: string) => act<RoomList<CallRecord, "calls">>(env, "live", { versioned: true, summaryOnly: true, revision }, signal),
  calls: (env: EnvironmentId | null, companion: string, signal: AbortSignal, revision?: string, callId?: string) =>
    act<RoomList<CallRecord, "calls">>(env, "calls", { companion, versioned: true, ...(callId ? { callId } : { summaryOnly: true, revision }) }, signal),
  dial: (env: EnvironmentId | null, companion: string) => act<Joined>(env, "dial", { companion }),
  answer: (env: EnvironmentId | null, callId: string) => act<Joined>(env, "answer", { callId }),
  decline: (env: EnvironmentId | null, callId: string) => act<CallRecord>(env, "decline", { callId }),
  hangup: (env: EnvironmentId | null, callId: string) => act<CallRecord>(env, "hangup", { callId }),
};

/** What the companion is doing on a live call, as LiveKit's agent state names it. */
export type CallAgentState = "connecting" | "listening" | "thinking" | "speaking";

export interface CallView {
  /** A companion's call ringing on this device, if any. */
  readonly ringing: CallRecord | null;
  /** The call this device is on. */
  readonly current: { readonly call: CallRecord; readonly state: CallAgentState; readonly muted: boolean;
    readonly lastLine: CallLine | undefined } | null;
  readonly error: string | null;
  /** Bumps whenever a call this device saw ends, so a room redraws its call cards. */
  readonly version: number;
}

let view: CallView = { ringing: null, current: null, error: null, version: 0 };
const listeners = new Set<() => void>();
function publish(next: Partial<CallView>) {
  view = { ...view, ...next };
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// ── ringing ──────────────────────────────────────────────────────────────────────────────────────

let ringer: { stop(): void } | null = null;
function ringtone(on: boolean) {
  if (on && !ringer) {
    const audio = new AudioContext();
    const gain = audio.createGain();
    gain.gain.value = 0;
    gain.connect(audio.destination);
    const tones = [440, 480].map((frequency) => {
      const tone = audio.createOscillator();
      tone.frequency.value = frequency;
      tone.connect(gain);
      tone.start();
      return tone;
    });
    // Two short rings, then a pause.
    let beat = 0;
    const timer = window.setInterval(() => {
      gain.gain.value = [0.08, 0, 0.08, 0, 0, 0, 0, 0, 0][beat++ % 9] ?? 0;
    }, 220);
    ringer = { stop() { window.clearInterval(timer); for (const tone of tones) tone.stop(); void audio.close(); } };
  }
  if (!on && ringer) { ringer.stop(); ringer = null; }
}

let notice: Notification | null = null;
function notify(call: CallRecord | null, title: string | null) {
  if (call && !notice && title && (document.hidden || !document.hasFocus()) && "Notification" in window
    && Notification.permission !== "denied") {
    const show = () => {
      notice = new Notification(title, { ...(call.reason ? { body: call.reason } : {}), tag: call.id, requireInteraction: true });
      notice.onclick = () => { window.focus(); notice?.close(); };
    };
    if (Notification.permission === "granted") show();
    else void Notification.requestPermission().then((permission) => { if (permission === "granted" && view.ringing?.id === call.id) show(); });
  }
  if (!call && notice) { notice.close(); notice = null; }
}

let titleOf: (companion: string) => string = (companion) => companion;
function applyLiveCalls(live: readonly CallRecord[]) {
  const ringing = live.find((call) => call.status === "ringing") ?? null;
  const shown = view.current ? null : ringing;
  if (shown?.id !== view.ringing?.id) publish({ ringing: shown });
  ringtone(shown !== null);
  notify(shown, shown ? `${titleOf(shown.companion)} · ${uiText("is calling")}` : null);
}

export interface RingPollLoopOptions {
  readonly fetchLive: (signal: AbortSignal) => Promise<readonly CallRecord[]>;
  readonly onLive: (calls: readonly CallRecord[]) => void;
  readonly requestTimeoutMs?: number;
  readonly isHidden?: () => boolean;
  readonly subscribeWake?: (wake: () => void) => () => void;
}

/**
 * Single-flight, cancellable ringing poll loop with bounded per-request timeout,
 * sub-expiry failure backoff, and coalesced wake events.
 */
export function startRingPollLoop(options: RingPollLoopOptions): () => void {
  const requestTimeoutMs = options.requestTimeoutMs ?? RING_POLL_TIMEOUT_MS;
  const isHidden = options.isHidden ?? (() => false);
  let stopped = false;
  let failures = 0;
  let wakePending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: AbortController | null = null;

  const clearScheduled = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (delayMs: number) => {
    if (stopped) return;
    clearScheduled();
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, delayMs);
  };

  const run = async () => {
    if (stopped || inFlight !== null) return;
    const controller = new AbortController();
    inFlight = controller;
    const TIMEOUT_SENTINEL = Symbol("ring-poll-timeout");
    let deadline: ReturnType<typeof setTimeout> | null = null;
    let ok = false;
    try {
      const fetchPromise = options.fetchLive(controller.signal);
      // Prevent unhandled rejection if a transport rejects after timeout settles the race.
      fetchPromise.catch(() => undefined);
      const timeoutPromise = new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
        deadline = setTimeout(() => {
          controller.abort();
          resolve(TIMEOUT_SENTINEL);
        }, requestTimeoutMs);
      });
      const settled = await Promise.race([fetchPromise, timeoutPromise]);
      if (stopped) return;
      if (settled !== TIMEOUT_SENTINEL && !controller.signal.aborted) {
        options.onLive(settled);
        ok = true;
      }
    } catch {
      // The call service is not running or timed out: nothing rings.
      ok = false;
    } finally {
      if (deadline !== null) clearTimeout(deadline);
      if (inFlight === controller) inFlight = null;
    }
    if (stopped) return;
    failures = ok ? 0 : failures + 1;
    if (wakePending) {
      wakePending = false;
      if (!ok) {
        failures = 0;
        schedule(0);
        return;
      }
    }
    schedule(nextRingPollDelayMs(failures));
  };

  const wake = () => {
    if (stopped || isHidden()) return;
    if (inFlight !== null) {
      if (failures > 0) wakePending = true;
      return;
    }
    if (failures === 0) return;
    failures = 0;
    schedule(0);
  };

  const unsubWake = options.subscribeWake ? options.subscribeWake(wake) : () => undefined;
  void run();

  return () => {
    stopped = true;
    unsubWake();
    clearScheduled();
    if (inFlight !== null) {
      inFlight.abort();
      inFlight = null;
    }
  };
}

/** Keeps this window listening for a companion's call while the app is connected. */
export function useRubatoCallRinging(companionTitle: (companion: string) => string) {
  const env = useReadyEnvironmentId();
  titleOf = companionTitle;
  useEffect(() => {
    if (env === null) return;
    const cursor = roomList<CallRecord>("calls");
    const stop = startRingPollLoop({
      fetchLive: async (signal) => {
        const answer = await rubatoCall.live(env, signal, cursor.revision);
        return signal.aborted ? [] : cursor.accept(answer);
      },
      onLive: applyLiveCalls,
      isHidden: () => document.hidden,
      subscribeWake: (wake) => {
        document.addEventListener("visibilitychange", wake);
        window.addEventListener("focus", wake);
        return () => {
          document.removeEventListener("visibilitychange", wake);
          window.removeEventListener("focus", wake);
        };
      },
    });
    return () => {
      stop();
      ringtone(false);
      notify(null, null);
    };
  }, [env]);
}

// ── a live call ──────────────────────────────────────────────────────────────────────────────────

interface LiveKitModule {
  Room: new (options?: unknown) => LiveKitRoom;
  RoomEvent: Record<string, string>;
  Track: { Kind: { Audio: string } };
}
interface LiveKitParticipant {
  readonly identity: string;
  readonly attributes: Readonly<Record<string, string>>;
}
interface LiveKitRoom {
  on(event: string, listener: (...args: never[]) => void): LiveKitRoom;
  connect(url: string, token: string): Promise<void>;
  disconnect(): Promise<void>;
  readonly localParticipant: LiveKitParticipant & { setMicrophoneEnabled(on: boolean): Promise<unknown> };
  readonly remoteParticipants: ReadonlyMap<string, LiveKitParticipant>;
  registerTextStreamHandler(topic: string, handler: (reader: AsyncIterable<string> & {
    info: { id: string; attributes?: Record<string, string> } }, participant: { identity: string }) => void): void;
}
let livekit: Promise<LiveKitModule> | null = null;
const loadLiveKit = () => {
  livekit ??= import(/* @vite-ignore */ new URL("/rubato-livekit-client.mjs", window.location.href).href) as Promise<LiveKitModule>;
  return livekit;
};

let room: LiveKitRoom | null = null;
let player: HTMLAudioElement[] = [];
let callEnv: EnvironmentId | null = null;

/** How long a call may stay connecting before it is given up with an error. */
const CONNECT_MS = 20_000;

async function join(env: EnvironmentId, joined: Joined) {
  callEnv = env;
  publish({ ringing: null, error: null, current: { call: joined.call, state: "connecting", muted: false, lastLine: undefined } });
  ringtone(false); notify(null, null);
  // Any failure on the way in ends the call and says why, instead of leaving it connecting.
  const giveUp = window.setTimeout(() => {
    if (view.current?.call.id === joined.call.id && view.current.state === "connecting") void fail("The call did not connect.");
  }, CONNECT_MS);
  try {
    const { Room, RoomEvent, Track } = await loadLiveKit();
    if (typeof Room !== "function") throw new Error("The call client did not load.");
    const next = new Room({ audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    room = next;
    const update = (patch: Partial<NonNullable<CallView["current"]>>) => {
      if (room === next && view.current) publish({ current: { ...view.current, ...patch } });
    };
    const stateOf = (participant: LiveKitParticipant) => {
      const state = participant.attributes["lk.agent.state"];
      if (state === "listening" || state === "thinking" || state === "speaking") update({ state });
    };
    next.on(RoomEvent.TrackSubscribed!, ((track: { kind: string; attach(): HTMLAudioElement }) => {
      if (track.kind !== Track.Kind.Audio) return;
      const element = track.attach();
      element.hidden = true;
      document.body.append(element);
      player.push(element);
    }) as never);
    next.on(RoomEvent.ParticipantAttributesChanged!, ((_changed: unknown, participant: LiveKitParticipant) => stateOf(participant)) as never);
    next.on(RoomEvent.ParticipantConnected!, ((participant: LiveKitParticipant) => stateOf(participant)) as never);
    let latest: string | undefined;
    next.registerTextStreamHandler("lk.transcription", async (reader, participant) => {
      const who = participant.identity === next.localParticipant.identity ? "me" : "companion";
      const segment = reader.info.attributes?.["lk.segment_id"] ?? reader.info.id;
      const at = Date.now();
      latest = segment;
      let text = "";
      for await (const chunk of reader) {
        text += chunk;
        if (segment === latest) update({ lastLine: { who, text, at } });
      }
    });
    next.on(RoomEvent.Disconnected!, (() => void finish()) as never);
    await next.connect(joined.url, joined.token);
    for (const participant of next.remoteParticipants.values()) stateOf(participant);
    await next.localParticipant.setMicrophoneEnabled(true);
  } catch (error) {
    await fail(error instanceof Error ? error.message : String(error));
  } finally {
    window.clearTimeout(giveUp);
  }
}

/** Ends the call this device is on and shows why it ended. */
async function fail(message: string) {
  await finish();
  publish({ error: message });
}

async function finish() {
  const call = view.current?.call;
  const ending = room;
  room = null;
  for (const element of player) element.remove();
  player = [];
  if (view.current) publish({ current: null, version: view.version + 1 });
  await ending?.disconnect().catch(() => undefined);
  if (call && callEnv) await rubatoCall.hangup(callEnv, call.id).catch(() => undefined);
}

export const rubatoCallActions = {
  async dial(env: EnvironmentId | null, companion: string) {
    if (env === null || view.current) return;
    try { await join(env, await rubatoCall.dial(env, companion)); }
    catch (error) { publish({ error: error instanceof Error ? error.message : String(error) }); }
  },
  async answer(env: EnvironmentId | null) {
    const call = view.ringing;
    if (env === null || !call) return;
    publish({ ringing: null });
    ringtone(false); notify(null, null);
    try { await join(env, await rubatoCall.answer(env, call.id)); }
    catch (error) { publish({ error: error instanceof Error ? error.message : String(error) }); }
  },
  async decline(env: EnvironmentId | null) {
    const call = view.ringing;
    if (env === null || !call) return;
    publish({ ringing: null, version: view.version + 1 });
    ringtone(false); notify(null, null);
    await rubatoCall.decline(env, call.id).catch(() => undefined);
  },
  hangup: () => finish(),
  async mute(on: boolean) {
    if (!room || !view.current) return;
    await room.localParticipant.setMicrophoneEnabled(!on);
    publish({ current: { ...view.current, muted: on } });
  },
  dismissError: () => publish({ error: null }),
};

export function useOnCall() {
  return useSyncExternalStore(subscribe, () => view.current !== null);
}

export function useRubatoCall(): CallView {
  return useSyncExternalStore(subscribe, () => view);
}

// ── a room's calls ───────────────────────────────────────────────────────────────────────────────

/** Whether a companion can be called now, and why not (harness/companion/call-agent companion.mjs). */
export interface CallableCompanion {
  readonly id: string;
  readonly ready: boolean;
  readonly reason?: string;
}

/** Whether a companion can be called now, checked every so often while something shows it. */
export function useCallableCompanion(env: EnvironmentId | null, companion: string | undefined) {
  const [callable, setCallable] = useState<CallableCompanion | null>(null);
  const visible = useRubatoRoomVisible(env !== null && !!companion);
  useEffect(() => {
    if (env === null || !companion) { setCallable(null); return; }
    if (!visible) return;
    return startRoomPoll(30_000, async (signal) => {
      const list = await act<CallableCompanion[]>(env, "companions", {}, signal);
      if (!signal.aborted) setCallable((old) => retainEqual(old, list.find((item) => item.id === companion) ?? null));
    });
  }, [env, companion, visible]);
  return callable;
}

/**
 * A companion's calls for its room, fetched again whenever a call this device saw ends and every
 * so often, so a call taken on another device or a missed ring shows up too.
 */
export function useRoomCalls(env: EnvironmentId | null, companion: string | undefined) {
  const version = useSyncExternalStore(subscribe, () => view.version);
  const onCall = useOnCall();
  const visible = useRubatoRoomVisible(env !== null && !!companion);
  const [calls, setCalls] = useState<readonly CallRecord[]>([]);
  useEffect(() => {
    if (!visible || env === null || !companion) return;
    const cursor = roomList<CallRecord>("calls");
    return startRoomPoll(onCall ? 5_000 : 15_000, async (signal) => {
      const list = await rubatoCall.calls(env, companion, signal, cursor.revision);
      if (!signal.aborted) setCalls(cursor.accept(list));
    });
  }, [env, companion, version, onCall, visible]);
  return calls;
}
