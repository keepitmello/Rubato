import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";
import { ELEVENLABS_LIVE_SOCKET_URL, pcmToBase64 } from "@t3tools/shared/rubatoLiveDictation";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { SavedRemoteConnection } from "../../lib/connection";

type Listener = (event: any) => void;

interface FakePeer {
  readonly id: number;
  readonly iceCandidates: unknown[];
  localDescription: unknown;
  remoteDescription: unknown;
  closed: boolean;
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readonly protocols?: string | string[];
  readonly sent: string[] = [];
  readyState = 0;
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.closed) return;
      this.readyState = 1;
      this.onopen?.({});
    });
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = 3;
  }
}

const state = vi.hoisted(() => ({
  os: "android" as "ios" | "android",
  nextTag: 0,
  peers: [] as FakePeer[],
  audioListeners: new Map<string, Set<Listener>>(),
  startLocalRecording: vi.fn<() => Promise<void>>(),
  stopLocalRecording: vi.fn<() => Promise<void>>(),
  createAudioSinkListener: vi.fn<(pcId: number, trackId: string) => string>(),
  deleteAudioSinkListener: vi.fn<(tag: string, pcId: number, trackId: string) => boolean>(),
  remoteSetVolume: vi.fn<(volume: number) => void>(),
  trackStop: vi.fn<() => void>(),
  streamRelease: vi.fn<() => void>(),
  getUserMedia: vi.fn(),
  createOfferError: null as Error | null,
  emitCandidateOnLocalDescription: true,
  emitRemoteTrackOnOffer: true,
  preparedByEnv: new Map<string, { readonly httpBaseUrl: string }>(),
  macFetchImpl: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
  NativeModules: {
    LivekitReactNativeModule: {
      createAudioSinkListener: (pcId: number, trackId: string) =>
        state.createAudioSinkListener(pcId, trackId),
      deleteAudioSinkListener: (tag: string, pcId: number, trackId: string) =>
        state.deleteAudioSinkListener(tag, pcId, trackId),
    },
  },
  NativeEventEmitter: class {
    addListener(eventName: string, listener: Listener) {
      let set = state.audioListeners.get(eventName);
      if (!set) {
        set = new Set();
        state.audioListeners.set(eventName, set);
      }
      set.add(listener);
      return {
        remove: () => {
          set?.delete(listener);
        },
      };
    }
  },
}));

vi.mock("@livekit/react-native-webrtc", () => {
  class FakePeerConnection implements FakePeer {
    readonly listeners = new Map<string, Set<Listener>>();
    readonly addedTracks: unknown[] = [];
    readonly iceCandidates: unknown[] = [];
    localDescription: unknown = null;
    remoteDescription: unknown = null;
    closed = false;
    readonly id: number;

    constructor() {
      this.id = state.peers.length + 1;
      state.peers.push(this);
    }

    addEventListener(type: string, listener: Listener) {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(listener);
    }

    emit(type: string, event: unknown) {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }

    addTrack(track: unknown) {
      this.addedTracks.push(track);
    }

    async createOffer() {
      if (state.createOfferError) throw state.createOfferError;
      return { type: "offer", sdp: "v=0-offer" };
    }

    async createAnswer() {
      return { type: "answer", sdp: "v=0-answer" };
    }

    async setLocalDescription(desc: unknown) {
      this.localDescription = desc;
      if (state.emitCandidateOnLocalDescription) {
        this.emit("icecandidate", { candidate: { candidate: `cand-from-${this.id}` } });
      }
    }

    async setRemoteDescription(desc: unknown) {
      this.remoteDescription = desc;
      if (state.emitRemoteTrackOnOffer && (desc as { type?: string })?.type === "offer") {
        const remoteTrack = {
          id: "remote-audio-track",
          kind: "audio",
          _peerConnectionId: this.id,
          _setVolume: state.remoteSetVolume,
        };
        this.emit("track", { track: remoteTrack });
      }
    }

    async addIceCandidate(candidate: unknown) {
      this.iceCandidates.push(candidate);
    }

    close() {
      this.closed = true;
    }
  }
  return {
    AudioDeviceModule: {
      startLocalRecording: () => state.startLocalRecording(),
      stopLocalRecording: () => state.stopLocalRecording(),
    },
    RTCPeerConnection: FakePeerConnection,
    mediaDevices: {
      getUserMedia: (constraints: unknown) => state.getUserMedia(constraints),
    },
  };
});

vi.mock("expo/fetch", () => ({
  fetch: vi.fn(),
}));

vi.mock("../companions/rubatoHttp", () => ({
  readPrepared: (environmentId: string) => state.preparedByEnv.get(environmentId) ?? null,
  savedMacHeaders: vi.fn(async () => ({ authorization: "Bearer test-token" })),
}));

vi.mock("../rubato-push/sync", () => ({
  macFetch: (...args: unknown[]) => state.macFetchImpl(...args),
}));

import { createMacLiveDictation, openPhoneMicrophone } from "./macLiveDictation";

function emitAudioChunk(tag: string, samples: Int16Array) {
  const encoded = pcmToBase64(samples);
  for (const listener of state.audioListeners.get("LK_AUDIO_DATA") ?? []) {
    listener({ id: tag, data: encoded });
  }
}

function makeConnection(id: string, httpBaseUrl: string): SavedRemoteConnection {
  return {
    environmentId: id,
    httpBaseUrl,
  } as unknown as SavedRemoteConnection;
}

describe("openPhoneMicrophone", () => {
  beforeEach(() => {
    state.peers = [];
    FakeWebSocket.instances = [];
    state.os = "android";
    state.nextTag = 0;
    state.audioListeners.clear();
    state.createOfferError = null;
    state.emitCandidateOnLocalDescription = true;
    state.emitRemoteTrackOnOffer = true;
    state.preparedByEnv.clear();
    state.trackStop.mockReset();
    state.streamRelease.mockReset();
    state.remoteSetVolume.mockReset();
    state.macFetchImpl.mockReset();
    state.startLocalRecording.mockReset().mockImplementation(async () => {
      if (state.os === "android") {
        throw new Error("AudioDeviceModule is only available on iOS/macOS");
      }
    });
    state.stopLocalRecording.mockReset().mockImplementation(async () => {
      if (state.os === "android") {
        throw new Error("AudioDeviceModule is only available on iOS/macOS");
      }
    });
    state.createAudioSinkListener.mockReset().mockImplementation(() => `sink-${++state.nextTag}`);
    state.deleteAudioSinkListener.mockReset().mockReturnValue(true);
    const track = { id: "local-audio-1", kind: "audio", stop: state.trackStop };
    state.getUserMedia.mockReset().mockResolvedValue({
      getAudioTracks: () => [track],
      getTracks: () => [track],
      release: state.streamRelease,
    });
  });

  it("skips iOS-only AudioDeviceModule on Android, negotiates loopback, streams PCM, and releases on stop", async () => {
    const received: Array<{ samples: number[]; rate: number }> = [];
    const mic = await openPhoneMicrophone((samples, sampleRate) => {
      received.push({ samples: Array.from(samples), rate: sampleRate });
    });

    expect(state.startLocalRecording).not.toHaveBeenCalled();
    expect(state.createAudioSinkListener).toHaveBeenCalledWith(-1, "local-audio-1");
    expect(state.peers).toHaveLength(2);
    const [sendPeer, recvPeer] = state.peers as [FakePeer, FakePeer];
    expect(sendPeer.localDescription).toEqual({ type: "offer", sdp: "v=0-offer" });
    expect(recvPeer.remoteDescription).toEqual({ type: "offer", sdp: "v=0-offer" });
    expect(recvPeer.localDescription).toEqual({ type: "answer", sdp: "v=0-answer" });
    expect(sendPeer.remoteDescription).toEqual({ type: "answer", sdp: "v=0-answer" });
    expect(recvPeer.iceCandidates).toEqual([{ candidate: "cand-from-1" }]);
    expect(sendPeer.iceCandidates).toEqual([{ candidate: "cand-from-2" }]);
    expect(state.remoteSetVolume).toHaveBeenCalledWith(0);
    expect(state.createAudioSinkListener).toHaveBeenCalledWith(recvPeer.id, "remote-audio-track");

    // 480 samples per 10 ms frame = 48 kHz mono 16-bit PCM.
    const frame = new Int16Array(480);
    frame[0] = 1234;
    frame[1] = -2345;
    emitAudioChunk("sink-1", frame);
    expect(received).toHaveLength(1);
    expect(received[0]!.rate).toBe(48_000);
    expect(received[0]!.samples[0]).toBe(1234);
    expect(received[0]!.samples[1]).toBe(-2345);

    mic.stop();
    expect(state.stopLocalRecording).not.toHaveBeenCalled();
    expect(state.audioListeners.get("LK_AUDIO_DATA")?.size ?? 0).toBe(0);
    expect(state.deleteAudioSinkListener).toHaveBeenCalledWith("sink-1", -1, "local-audio-1");
    expect(state.deleteAudioSinkListener).toHaveBeenCalledWith("sink-2", recvPeer.id, "remote-audio-track");
    expect(sendPeer.closed).toBe(true);
    expect(recvPeer.closed).toBe(true);
    expect(state.trackStop).toHaveBeenCalledTimes(1);
    expect(state.streamRelease).toHaveBeenCalledTimes(1);
  });

  it("cleans up peers, listeners, and stream if Android loopback negotiation fails", async () => {
    state.createOfferError = new Error("loopback SDP failed");

    await expect(openPhoneMicrophone(() => {})).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof VoiceTranscriptionError &&
        error.code === "preparation-failed" &&
        error.message.includes("loopback SDP failed"),
    );

    expect(state.startLocalRecording).not.toHaveBeenCalled();
    expect(state.stopLocalRecording).not.toHaveBeenCalled();
    expect(state.audioListeners.get("LK_AUDIO_DATA")?.size ?? 0).toBe(0);
    expect(state.deleteAudioSinkListener).toHaveBeenCalledWith("sink-1", -1, "local-audio-1");
    expect(state.peers.every((peer) => peer.closed)).toBe(true);
    expect(state.trackStop).toHaveBeenCalledTimes(1);
    expect(state.streamRelease).toHaveBeenCalledTimes(1);
  });

  it("keeps AudioDeviceModule local recording enabled on iOS", async () => {
    state.os = "ios";
    const received: number[] = [];
    const mic = await openPhoneMicrophone((_samples, sampleRate) => {
      received.push(sampleRate);
    });

    expect(state.startLocalRecording).toHaveBeenCalledTimes(1);
    emitAudioChunk("sink-1", new Int16Array(240));
    expect(received).toEqual([24_000]);

    mic.stop();
    expect(state.stopLocalRecording).toHaveBeenCalledTimes(1);
    expect(state.streamRelease).toHaveBeenCalledTimes(1);
  });

  it("routes Android dictation to the actively connected Windows host and streams audio over the gateway token", async () => {
    state.os = "android";
    const previousWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    try {
      const offlineMac = makeConnection("env-mac-offline", "https://offline-mac.ts.net");
      const windowsHost = makeConnection("env-win-online", "http://100.64.0.9:3773");
      state.preparedByEnv.set("env-win-online", { httpBaseUrl: "https://win-pc.tailnet.ts.net/" });

      const fetchedUrls: string[] = [];
      const fetchedBodies: unknown[] = [];
      state.macFetchImpl.mockImplementation(async (_fetchImpl: unknown, _access: unknown, url: string, init?: { body?: string }) => {
        fetchedUrls.push(url);
        fetchedBodies.push(init?.body ? JSON.parse(init.body) : null);
        return new Response(
          JSON.stringify({
            provider: "elevenlabs",
            clientSecret: "gw-scribe-single-use-token",
            model: "scribe_v3_live",
            keyterms: ["Rubato"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });

      const dictation = createMacLiveDictation(
        () => [offlineMac, windowsHost],
        () => {},
        () => "",
        () => [],
      );
      const abort = new AbortController();
      const prepared = await dictation.transcriber.prepare({ signal: abort.signal });
      await dictation.recorder.prepareToRecordAsync();
      dictation.recorder.record({ forDuration: 600 });

      expect(state.startLocalRecording).not.toHaveBeenCalled();
      expect(fetchedUrls).toEqual(["https://win-pc.tailnet.ts.net/rubato/voice/live"]);
      expect(fetchedBodies).toEqual([{ providers: ["elevenlabs", "openai"] }]);
      expect(FakeWebSocket.instances).toHaveLength(1);
      const socket = FakeWebSocket.instances[0]!;
      expect(socket.url).toContain(ELEVENLABS_LIVE_SOCKET_URL);
      expect(socket.url).toContain("token=gw-scribe-single-use-token");

      // Send 60 ms of 24 kHz speech-level audio (6 frames x 240 samples) so a chunk flushes to the socket.
      const tone = new Int16Array(240).fill(4000);
      for (let i = 0; i < 6; i += 1) emitAudioChunk("sink-1", tone);
      expect(socket.sent.some((msg) => JSON.parse(msg).message_type === "input_audio_chunk")).toBe(true);

      socket.onmessage?.({
        data: JSON.stringify({ message_type: "committed_transcript", text: "게이트웨이 테스트 성공" }),
      });
      await dictation.recorder.stop();
      const uri = dictation.recorder.uri!;
      const transcript = await prepared.transcribe(uri, { signal: abort.signal });
      expect(transcript).toBe("게이트웨이 테스트 성공");
      dictation.deleteRecording(uri);
      dictation.recorder.release();
    } finally {
      globalThis.WebSocket = previousWebSocket;
    }
  });
});
