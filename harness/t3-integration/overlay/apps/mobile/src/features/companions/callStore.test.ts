import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The call store with LiveKit, CallKit and the Mac faked: what it does to the app around a call.
const native = vi.hoisted(() => ({
  os: "ios" as "ios" | "android",
  hasRubatoCall: true,
  hasAndroidCall: true,
  environmentIds: ["mac"],
  calls: [] as { uuid: string; state: string }[],
  voipToken: "tok-123" as string | null,
  endCall: vi.fn(),
  requestEnd: vi.fn(),
  onNativeEnd: vi.fn(),
  onNativeAnswer: vi.fn(),
  setSpeaker: vi.fn(),
  refuseCallKit: true,
  history: vi.fn(),
  stream: vi.fn(),
  hangup: vi.fn(),
  dial: vi.fn(),
  answer: vi.fn(),
  live: vi.fn(),
  events: [] as string[],
  connectImpl: async () => {},
  disconnectImpl: async () => {},
  setMicImpl: async () => {},
  permissionCheck: vi.fn(async (_permission: string) => false),
  permissionRequest: vi.fn(async (_permission: string) => "granted"),
  configureAudio: vi.fn(async (_config: unknown) => {}),
  setDefaultRemoteAudioTrackVolume: vi.fn(async (_volume: number) => {}),
  startAudioSession: vi.fn(async () => {}),
  stopAudioSession: vi.fn(async () => {}),
  getAudioOutputs: vi.fn(async () => ["earpiece", "speaker"]),
  selectAudioOutput: vi.fn(async (_deviceId: string) => {}),
  startCallService: vi.fn((_title: string) => {
    return true;
  }),
  stopCallService: vi.fn(),
  setCallAudioControl: vi.fn((_active: boolean) => {}),
  setKeepScreenOn: vi.fn((_active: boolean) => {}),
  getAudioDiagnostics: vi.fn(() => ({
    mode: 3,
    isSpeakerphoneOn: true,
    isMicrophoneMute: false,
    communicationDeviceType: 2,
    communicationDeviceName: "Speaker",
    voiceCallVolume: 5,
    voiceCallMaxVolume: 7,
    musicVolume: 8,
    musicMaxVolume: 15,
    sdkInt: 35,
  })),
  roomListeners: new Map<string, ((...args: unknown[]) => void)[]>(),
  startAudio: vi.fn(async () => {}),
  setupIOSAudioManagement: vi.fn((_preferSpeaker?: boolean, _policy?: unknown) => () => {}),
}));

const ANDROID_COMM_PRESET = {
  manageAudioFocus: true,
  audioMode: "inCommunication",
  audioFocusMode: "gain",
  audioStreamType: "voiceCall",
  audioAttributesUsageType: "voiceCommunication",
  audioAttributesContentType: "speech",
};

vi.mock("@livekit/react-native", () => ({
  registerGlobals: () => {},
  setupIOSAudioManagement: (preferSpeaker?: boolean, policy?: unknown) => {
    native.events.push(policy ? "setupIOSAudio:call" : "setupIOSAudio:default");
    return native.setupIOSAudioManagement(preferSpeaker, policy);
  },
  AndroidAudioTypePresets: { communication: ANDROID_COMM_PRESET, media: {} },
  AudioSession: {
    configureAudio: (config: unknown) => {
      native.events.push("configureAudio");
      return native.configureAudio(config);
    },
    setDefaultRemoteAudioTrackVolume: (volume: number) => {
      native.events.push(`setVolume:${volume}`);
      return native.setDefaultRemoteAudioTrackVolume(volume);
    },
    startAudioSession: () => {
      native.events.push("startAudioSession");
      return native.startAudioSession();
    },
    stopAudioSession: () => {
      native.events.push("stopAudioSession");
      return native.stopAudioSession();
    },
    getAudioOutputs: () => {
      native.events.push("getAudioOutputs");
      return native.getAudioOutputs();
    },
    selectAudioOutput: (deviceId: string) => native.selectAudioOutput(deviceId),
  },
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return native.os;
    },
  },
  Settings: { get: () => undefined },
  PermissionsAndroid: {
    PERMISSIONS: { RECORD_AUDIO: "android.permission.RECORD_AUDIO" },
    RESULTS: { GRANTED: "granted", DENIED: "denied", NEVER_ASK_AGAIN: "never_ask_again" },
    check: (permission: string) => native.permissionCheck(permission),
    request: (permission: string) => native.permissionRequest(permission),
  },
}));
vi.mock("livekit-client", () => {
  class Room {
    canPlaybackAudio = true;
    localParticipant = {
      identity: "me",
      setMicrophoneEnabled: async (enabled: boolean) => {
        native.events.push(`setMic:${enabled}`);
        return native.setMicImpl();
      },
    };
    remoteParticipants = new Map();
    on(event: string, listener: (...args: unknown[]) => void) {
      const list = native.roomListeners.get(event) ?? [];
      list.push(listener);
      native.roomListeners.set(event, list);
      return this;
    }
    registerTextStreamHandler(_name: string, handler: unknown) { native.stream(handler); }
    async startAudio() {
      return native.startAudio();
    }
    async connect() {
      native.events.push("connect");
      return native.connectImpl();
    }
    async disconnect() {
      native.events.push("disconnect");
      return native.disconnectImpl();
    }
  }
  return {
    Room,
    RoomEvent: {
      ParticipantAttributesChanged: "a",
      ParticipantConnected: "c",
      Disconnected: "d",
      TrackSubscribed: "ts",
      TrackUnsubscribed: "tu",
      TrackMuted: "tm",
      TrackUnmuted: "tn",
      TrackSubscriptionFailed: "tf",
      MediaDevicesError: "me",
      AudioPlaybackStatusChanged: "ap",
    },
  };
});
vi.mock("../../../modules/rubato-call", () => ({
  get RubatoCall() {
    if (!native.hasRubatoCall) return null;
    return {
    getVoipToken: () => native.voipToken,
    activeCalls: () => native.calls,
    addListener: (name: string, handler: unknown) => {
      if (name === "answer") native.onNativeAnswer.mockImplementation(handler as () => void);
      if (name === "end") native.onNativeEnd.mockImplementation(handler as () => void);
      return { remove() {} };
    },
    endCall: native.endCall,
    requestEnd: native.requestEnd,
    setSpeaker: native.setSpeaker,
    reportConnected: () => {},
    startOutgoingCall: async () => {
      native.events.push("startOutgoingCall");
      if (native.refuseCallKit) throw new Error("another call is on");
    },
    reportIncomingCall: async () => true,
    };
  },
  get RubatoAndroidCall() {
    if (!native.hasAndroidCall) return null;
    return {
      startCallService: (title: string) => {
        native.events.push(`startCallService:${title}`);
        return native.startCallService(title);
      },
      stopCallService: () => {
        native.events.push("stopCallService");
        native.stopCallService();
      },
      setCallAudioControl: (active: boolean) => {
        native.events.push(`setCallAudioControl:${active}`);
        native.setCallAudioControl(active);
      },
      setKeepScreenOn: (active: boolean) => native.setKeepScreenOn(active),
      getAudioDiagnostics: () => native.getAudioDiagnostics(),
    };
  },
}));
vi.mock("./rubatoHttp", () => ({
  pairedEnvironmentIds: () => native.environmentIds,
  isRubatoRequestError: () => false,
  postRubato: async (_env: string, _route: string, action: string, ...args: unknown[]) => {
    if (action === "calls") return native.history(...args);
    if (action === "dial") return native.dial(...args);
    if (action === "hangup") return native.hangup(...args);
    if (action === "answer") return native.answer(...args);
    if (action === "live") return native.live(_env, ...args);
    return {};
  },
}));

async function store() {
  vi.resetModules();
  const handoff = await import("../../lib/foreground-handoff");
  const gate = await import("./callAudioGate");
  const calls = await import("./callStore");
  return { ...calls, handoff, gate };
}

beforeEach(() => {
  native.os = "ios";
  native.hasRubatoCall = true;
  native.hasAndroidCall = true;
  native.environmentIds = ["mac"];
  native.calls = [];
  native.events = [];
  native.roomListeners.clear();
  native.voipToken = "tok-123";
  native.refuseCallKit = true;
  native.connectImpl = async () => {};
  native.disconnectImpl = async () => {};
  native.setMicImpl = async () => {};
  native.hangup.mockReset();
  native.endCall.mockClear();
  native.requestEnd.mockClear();
  native.setSpeaker.mockClear();
  native.setupIOSAudioManagement.mockClear();
  native.history.mockReset();
  native.dial.mockReset().mockResolvedValue({
    call: { id: "c1", uuid: "u1", companion: "roo", status: "active" },
    url: "wss://mac",
    token: "t",
  });
  native.answer.mockReset().mockResolvedValue({
    call: { id: "r1", companion: "roo", status: "active" },
    url: "wss://mac",
    token: "t",
  });
  native.live.mockReset().mockResolvedValue([]);
  native.permissionCheck.mockReset().mockResolvedValue(false);
  native.permissionRequest.mockReset().mockResolvedValue("granted");
  native.configureAudio.mockReset().mockResolvedValue(undefined);
  native.setDefaultRemoteAudioTrackVolume.mockReset().mockResolvedValue(undefined);
  native.startAudioSession.mockReset().mockResolvedValue(undefined);
  native.stopAudioSession.mockReset().mockResolvedValue(undefined);
  native.getAudioOutputs.mockReset().mockResolvedValue(["earpiece", "speaker"]);
  native.selectAudioOutput.mockReset().mockResolvedValue(undefined);
  native.startCallService.mockReset().mockReturnValue(true);
  native.stopCallService.mockReset();
  native.setCallAudioControl.mockReset();
  native.setKeepScreenOn.mockReset();
  native.startAudio.mockReset().mockResolvedValue(undefined);
  native.getAudioDiagnostics.mockReset().mockReturnValue({
    mode: 3,
    isSpeakerphoneOn: true,
    isMicrophoneMute: false,
    communicationDeviceType: 2,
    communicationDeviceName: "Speaker",
    voiceCallVolume: 5,
    voiceCallMaxVolume: 7,
    musicVolume: 8,
    musicMaxVolume: 15,
    sdkInt: 35,
  });
});

describe("a call on the phone", () => {
  it("keeps transcript updates out of room subscriptions and retains only the last line per speaker", async () => {
    const { callActions, readCallView, subscribeRoomCalls } = await store();
    const notify = vi.fn();
    const unsubscribe = subscribeRoomCalls(notify);
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(notify).toHaveBeenCalledOnce();
    const handler = native.stream.mock.lastCall![0];
    for (const id of ["first", "next", "last"]) {
      await handler({ info: {id}, async *[Symbol.asyncIterator]() { yield id; yield "!"; } }, {identity: id === "next" ? "me" : "other"});
    }
    expect(readCallView().current?.lines.map(line => line.text)).toEqual(["last!", "next!"]);
    expect(notify).toHaveBeenCalledOnce();
    unsubscribe();
    callActions.hangUp();
  });
  it("asks for summaries and shares the snapshot on an unchanged revision", async () => {
    const {callApi} = await store();
    native.history.mockResolvedValueOnce({calls: [{id:"1"}], revision:"a"}).mockResolvedValueOnce({unchanged:true, revision:"a"});
    const first = await callApi.calls("mac" as never, "roo");
    expect(await callApi.calls("mac" as never, "roo", first)).toBe(first);
    expect(native.history.mock.lastCall![0]).toMatchObject({versioned:true,summaryOnly:true,revision:"a"});
  });
  it("asks for just one call and still picks the right one if an older Mac answers with history", async () => {
    const { callApi } = await store();
    const wanted = { id: "picked", companion: "roo" };
    native.history.mockResolvedValue([{ id: "older", companion: "roo" }, { ...wanted, companion: "segno" }, wanted]);
    const signal = new AbortController().signal;
    expect(await callApi.call("mac" as never, "roo", "picked", signal)).toEqual(wanted);
    expect(native.history).toHaveBeenCalledWith({ companion: "roo", callId: "picked" }, { signal });
    expect(await callApi.call("mac" as never, "roo", "gone")).toBeNull();
  });
  it("holds off the app-update restart while it is on, which would drop its audio", async () => {
    const { callActions, readCallView, handoff } = await store();
    expect(handoff.isForegroundHandoffActive()).toBe(false);
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(readCallView().current?.connectedAt).not.toBeNull();
    expect(handoff.isForegroundHandoffActive()).toBe(true);
    callActions.hangUp();
    await vi.waitFor(() => expect(readCallView().current).toBeNull());
    expect(handoff.isForegroundHandoffActive()).toBe(false);
  });

  it("puts its screen away and brings it back while the call goes on", async () => {
    const { callActions, readCallView } = await store();
    callActions.minimize();
    expect(readCallView().minimized).toBe(false);
    await callActions.dial("mac" as never, "roo", "Roo");
    callActions.minimize();
    expect(readCallView()).toMatchObject({ minimized: true, current: { call: { id: "c1" } } });
    callActions.restore();
    expect(readCallView().minimized).toBe(false);
    callActions.minimize();
    callActions.hangUp();
    await vi.waitFor(() => expect(readCallView().current).toBeNull());
    expect(readCallView().minimized).toBe(false);
  });

  it("ends a call the system still shows when the app's JavaScript starts under it", async () => {
    native.calls = [{ uuid: "left", state: "active" }, { uuid: "dialing", state: "connecting" }, { uuid: "ring", state: "ringing" }];
    const { startCallBridge } = await store();
    startCallBridge();
    expect(native.endCall.mock.calls).toEqual([["left", "failed"], ["dialing", "failed"]]);
  });

  it("reports whether PushKit VoIP push is active so foreground idle polling can stay off", async () => {
    native.voipToken = "voip-token-abc";
    const { hasVoipPush } = await store();
    expect(hasVoipPush()).toBe(true);
    native.voipToken = null;
    expect(hasVoipPush()).toBe(false);
  });

  it("keeps iOS CallKit speaker delegation and skips Android permission/AudioSession calls", async () => {
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    callActions.setSpeaker(true);
    expect(native.setSpeaker).toHaveBeenCalledWith(true);
    expect(readCallView().current?.speaker).toBe(true);
    callActions.setSpeaker(false);
    expect(native.setSpeaker).toHaveBeenCalledWith(false);
    expect(native.permissionCheck).not.toHaveBeenCalled();
    expect(native.permissionRequest).not.toHaveBeenCalled();
    expect(native.configureAudio).not.toHaveBeenCalled();
    expect(native.setDefaultRemoteAudioTrackVolume).not.toHaveBeenCalled();
    expect(native.startAudioSession).not.toHaveBeenCalled();
    expect(native.selectAudioOutput).not.toHaveBeenCalled();
    expect(native.startCallService).not.toHaveBeenCalled();
    expect(native.setCallAudioControl).not.toHaveBeenCalled();
    expect(native.setKeepScreenOn).not.toHaveBeenCalled();
    callActions.hangUp();
    await vi.waitFor(() => expect(native.events).toContain("disconnect"));
    await Promise.resolve();
    expect(native.stopAudioSession).not.toHaveBeenCalled();
    expect(native.stopCallService).not.toHaveBeenCalled();
  });
});

describe("Android calls", () => {
  beforeEach(() => {
    native.os = "android";
    native.hasRubatoCall = false;
  });

  it("requests RECORD_AUDIO, manages AudioSession around connect/disconnect, and defaults speaker on when no headset is connected", async () => {
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(native.permissionCheck).toHaveBeenCalledWith("android.permission.RECORD_AUDIO");
    expect(native.permissionRequest).toHaveBeenCalledWith("android.permission.RECORD_AUDIO");
    expect(native.configureAudio).toHaveBeenCalledWith({
      android: {
        preferredOutputList: ["bluetooth", "headset", "speaker", "earpiece"],
        audioTypeOptions: ANDROID_COMM_PRESET,
      },
    });
    expect(native.setDefaultRemoteAudioTrackVolume).toHaveBeenCalledWith(1);
    expect(native.events).toEqual([
      "startCallService:roo",
      "setCallAudioControl:true",
      "configureAudio",
      "setVolume:1",
      "startAudioSession",
      "getAudioOutputs",
      "connect",
      "setMic:true",
    ]);
    expect(native.setKeepScreenOn).toHaveBeenLastCalledWith(true);
    expect(readCallView().current?.speaker).toBe(true);
    // Does not pin speaker via selectAudioOutput so Bluetooth/headset hot-plug still auto-routes.
    expect(native.selectAudioOutput).not.toHaveBeenCalled();
    expect(readCallView().current?.connectedAt).not.toBeNull();

    native.events = [];
    callActions.hangUp();
    await vi.waitFor(() => expect(readCallView().current).toBeNull());
    await vi.waitFor(() =>
      expect(native.events).toEqual([
        "disconnect",
        "stopAudioSession",
        "setCallAudioControl:false",
        "stopCallService",
      ]),
    );
    expect(native.setKeepScreenOn).toHaveBeenLastCalledWith(false);
  });

  it.each([
    [["bluetooth", "earpiece", "speaker"]],
    [["headset", "earpiece", "speaker"]],
  ])("keeps speaker off by default when %j is connected", async (outputs) => {
    native.getAudioOutputs.mockResolvedValue(outputs);
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(readCallView().current?.speaker).toBe(false);
    expect(native.selectAudioOutput).not.toHaveBeenCalled();
  });

  it("waits for Android AudioSwitch outputs before connecting without re-calling startAudioSession", async () => {
    native.getAudioOutputs
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue(["earpiece", "speaker"]);
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(native.startAudioSession).toHaveBeenCalledTimes(1);
    expect(native.getAudioOutputs).toHaveBeenCalledTimes(3);
    expect(native.events.indexOf("connect")).toBeGreaterThan(native.events.lastIndexOf("getAudioOutputs"));
    expect(readCallView().current?.speaker).toBe(true);
  });

  it("redials the same companion after hanging up while the old room is disconnecting", async () => {
    // Like the Mac's call log, a companion is busy until its previous hangup is acknowledged.
    let active = false;
    let count = 0;
    native.dial.mockImplementation(async ({ companion }: { companion: string }) => {
      if (active) throw new Error("already on a call");
      active = true;
      return { call: { id: String(++count), companion, status: "active" }, url: "wss://mac", token: "t" };
    });
    native.hangup.mockImplementationOnce(async () => { active = false; });
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    const first = readCallView().current!.call.id;
    let finishDisconnect!: () => void;
    native.disconnectImpl = () => new Promise<void>(resolve => { finishDisconnect = resolve; });
    callActions.hangUp();
    expect(readCallView().current).toBeNull();
    const redial = callActions.dial("mac" as never, "roo", "Roo");
    await vi.waitFor(() => expect(native.permissionCheck).toHaveBeenCalledTimes(2));
    finishDisconnect();
    await redial;
    expect(readCallView().error).toBeNull();
    expect(readCallView().current?.call.id).toBeTruthy();
    expect(readCallView().current?.call.id).not.toBe(first);
    expect(native.hangup).toHaveBeenCalledWith({ callId: first });
  });

  it("finishes Android teardown before giving another companion the audio service", async () => {
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    let finishDisconnect!: () => void;
    native.disconnectImpl = () => new Promise<void>((resolve) => { finishDisconnect = resolve; });
    callActions.hangUp();
    expect(readCallView().current).toBeNull();

    native.dial.mockResolvedValue({ call: { id: "c2", companion: "segno", status: "active" }, url: "wss://mac", token: "t" });
    const redial = callActions.dial("mac" as never, "segno", "Segno");
    await vi.waitFor(() => expect(readCallView().current?.call.id).toBe("c2"));
    finishDisconnect();
    await redial;
    await vi.waitFor(() => expect(native.stopCallService).toHaveBeenCalledTimes(1));

    expect(native.events.indexOf("stopCallService")).toBeLessThan(native.events.indexOf("startCallService:segno"));
    expect(native.events.lastIndexOf("stopAudioSession")).toBeLessThan(native.events.lastIndexOf("startAudioSession"));
    expect(native.setCallAudioControl).toHaveBeenLastCalledWith(true);
    expect(readCallView().current?.connectedAt).not.toBeNull();
  });

  it("settles after stopAudioSession before starting a rapid follow-up call", async () => {
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    callActions.hangUp();
    await vi.waitFor(() => expect(native.stopAudioSession).toHaveBeenCalledTimes(1));

    native.events = [];
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(native.events).toEqual([
      "startCallService:roo",
      "setCallAudioControl:true",
      "configureAudio",
      "setVolume:1",
      "startAudioSession",
      "getAudioOutputs",
      "connect",
      "setMic:true",
    ]);
    expect(readCallView().current?.speaker).toBe(true);
  });

  it("skips permission prompt when RECORD_AUDIO is already granted", async () => {
    native.permissionCheck.mockResolvedValue(true);
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(native.permissionRequest).not.toHaveBeenCalled();
    expect(readCallView().current?.connectedAt).not.toBeNull();
  });

  it.each(["denied", "never_ask_again"])(
    "aborts dial with a clear error when RECORD_AUDIO is %s",
    async (result) => {
      native.permissionRequest.mockResolvedValue(result);
      const { callActions, readCallView } = await store();
      const { copy } = await import("./copy");
      await callActions.dial("mac" as never, "roo", "Roo");
      expect(readCallView().current).toBeNull();
      expect(readCallView().error).toBe(copy.micPermissionDenied);
      expect(native.dial).not.toHaveBeenCalled();
      expect(native.startAudioSession).not.toHaveBeenCalled();
      expect(native.events).toEqual([]);
    },
  );

  it.each([["mac", "other"], ["other", "mac"]])(
    "keeps the incoming call when polling %s then %s, until it ends",
    async (first, second) => {
      native.environmentIds = [first, second];
      const ring = { id: "r1", companion: "roo", status: "ringing", direction: "incoming" };
      native.live.mockImplementation(async (env: string) => env === "mac" ? [ring] : []);
      const { pollLiveRings, readCallView } = await store();

      await pollLiveRings();
      expect(readCallView().ringing).toMatchObject({ id: "r1", environmentId: "mac" });
      native.live.mockResolvedValue([]);
      await pollLiveRings();
      expect(readCallView().ringing).toBeNull();
    },
  );

  it.each([{ environmentIds: ["caller"] }, { environmentIds: ["caller", "idle"] }])(
    "keeps the ring until the caller's deadline when disconnected ($environmentIds)",
    async ({ environmentIds }) => {
      native.environmentIds = environmentIds;
      const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
      const ring = { id: "r1", companion: "roo", status: "ringing", direction: "incoming", ringUntil: 41_000 };
      try {
        native.live.mockImplementation(async (env: string) => env === "caller" ? [ring] : []);
        const { pollLiveRings, readCallView } = await store();
        await pollLiveRings();
        native.live.mockImplementation(async (env: string) => {
          if (env === "caller") throw new Error("temporarily unavailable");
          return [];
        });
        now.mockReturnValue(16_000);
        await pollLiveRings();
        expect(readCallView().ringing?.id).toBe("r1");
        now.mockReturnValue(46_000);
        await pollLiveRings();
        expect(readCallView().ringing).toBeNull();
      } finally {
        now.mockRestore();
      }
    },
  );

  it("aborts answer without clearing the ring or calling Mac when RECORD_AUDIO is denied", async () => {
    native.permissionRequest.mockResolvedValue("denied");
    native.live.mockResolvedValue([
      { id: "r1", companion: "roo", status: "ringing", direction: "incoming" },
    ]);
    const { callActions, pollLiveRings, readCallView } = await store();
    const { copy } = await import("./copy");
    await pollLiveRings();
    expect(readCallView().ringing?.id).toBe("r1");

    await callActions.answer();
    expect(readCallView().ringing?.id).toBe("r1");
    expect(readCallView().error).toBe(copy.micPermissionDenied);
    expect(native.answer).not.toHaveBeenCalled();
    expect(native.startAudioSession).not.toHaveBeenCalled();
  });

  it("stops AudioSession when room.connect fails", async () => {
    native.connectImpl = async () => { throw new Error("ICE failed"); };
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(readCallView().current).toBeNull();
    expect(readCallView().error).toBe("ICE failed");
    expect(native.stopAudioSession).toHaveBeenCalledTimes(1);
  });

  it("stops AudioSession when setMicrophoneEnabled fails", async () => {
    native.setMicImpl = async () => { throw new Error("mic unavailable"); };
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(readCallView().current).toBeNull();
    expect(readCallView().error).toBe("mic unavailable");
    expect(native.stopAudioSession).toHaveBeenCalledTimes(1);
  });

  it("does not call stopAudioSession when configureAudio fails before start", async () => {
    native.configureAudio.mockRejectedValue(new Error("audio config failed"));
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(readCallView().current).toBeNull();
    expect(readCallView().error).toBe("audio config failed");
    expect(native.startAudioSession).not.toHaveBeenCalled();
    expect(native.stopAudioSession).not.toHaveBeenCalled();
    expect(native.setCallAudioControl).toHaveBeenLastCalledWith(false);
    expect(native.stopCallService).toHaveBeenCalledTimes(1);
  });

  it("cleans up when startAudioSession rejects", async () => {
    native.startAudioSession.mockRejectedValue(new Error("focus denied"));
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(readCallView().current).toBeNull();
    expect(readCallView().error).toBe("focus denied");
    expect(native.stopAudioSession).toHaveBeenCalledTimes(1);
  });

  it("toggles speakerphone via AudioSession.selectAudioOutput and prefers headset/bluetooth when turning speaker off", async () => {
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");

    callActions.setSpeaker(true);
    await vi.waitFor(() => expect(native.selectAudioOutput).toHaveBeenLastCalledWith("speaker"));
    expect(readCallView().current?.speaker).toBe(true);

    native.getAudioOutputs.mockResolvedValue(["earpiece", "speaker"]);
    callActions.setSpeaker(false);
    await vi.waitFor(() => expect(native.selectAudioOutput).toHaveBeenLastCalledWith("earpiece"));
    expect(readCallView().current?.speaker).toBe(false);

    native.getAudioOutputs.mockResolvedValue(["earpiece", "headset", "speaker"]);
    callActions.setSpeaker(false);
    await vi.waitFor(() => expect(native.selectAudioOutput).toHaveBeenLastCalledWith("headset"));

    native.getAudioOutputs.mockResolvedValue(["earpiece", "headset", "bluetooth", "speaker"]);
    callActions.setSpeaker(false);
    await vi.waitFor(() => expect(native.selectAudioOutput).toHaveBeenLastCalledWith("bluetooth"));
  });

  it("reverts speaker state when turning speaker off on a speaker-only Android device", async () => {
    native.getAudioOutputs.mockResolvedValue(["speaker"]);
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(readCallView().current?.speaker).toBe(true);

    callActions.setSpeaker(false);
    await vi.waitFor(() => expect(readCallView().current?.speaker).toBe(true));
    expect(native.selectAudioOutput).not.toHaveBeenCalled();
  });

  it("reverts speaker state if Android selectAudioOutput fails", async () => {
    const { callActions, readCallView } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(readCallView().current?.speaker).toBe(true);
    native.selectAudioOutput.mockRejectedValueOnce(new Error("route failed"));
    callActions.setSpeaker(false);
    await vi.waitFor(() => expect(readCallView().current?.speaker).toBe(true));
  });

  it("applies an early speaker toggle made before AudioSwitch outputs are ready", async () => {
    let releaseConfigure!: () => void;
    native.configureAudio.mockImplementationOnce(
      () => new Promise<void>((resolve) => { releaseConfigure = resolve; }),
    );
    const { callActions, readCallView } = await store();
    const dialPromise = callActions.dial("mac" as never, "roo", "Roo");
    await vi.waitFor(() => expect(readCallView().current).not.toBeNull());
    callActions.setSpeaker(false);
    expect(native.selectAudioOutput).not.toHaveBeenCalled();
    releaseConfigure();
    await dialPromise;
    await vi.waitFor(() => expect(native.selectAudioOutput).toHaveBeenCalledWith("earpiece"));
    expect(readCallView().current?.speaker).toBe(false);
  });

  it("suspends expo-audio via callAudioGate for the full call and releases it only after stopAudioSession", async () => {
    const { callActions, gate } = await store();
    const order: string[] = [];
    gate.registerCallAudioSuspender(() => {
      order.push("suspendExpoAudio");
    });
    native.configureAudio.mockImplementationOnce(async () => {
      order.push(`configureAudio:gateActive=${gate.isCallAudioActive()}`);
    });
    native.stopAudioSession.mockImplementationOnce(async () => {
      order.push(`stopAudioSession:gateActive=${gate.isCallAudioActive()}`);
    });

    await callActions.dial("mac" as never, "roo", "Roo");
    expect(gate.isCallAudioActive()).toBe(true);
    expect(order).toEqual(["suspendExpoAudio", "configureAudio:gateActive=true"]);

    callActions.hangUp();
    await vi.waitFor(() => expect(gate.isCallAudioActive()).toBe(false));
    expect(order).toEqual([
      "suspendExpoAudio",
      "configureAudio:gateActive=true",
      "stopAudioSession:gateActive=true",
    ]);
  });

  it("releases keep-screen-on while minimized to the call pill and restores it when returning", async () => {
    const { callActions } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");
    expect(native.setKeepScreenOn.mock.calls).toEqual([[true]]);
    callActions.minimize();
    expect(native.setKeepScreenOn.mock.calls).toEqual([[true], [false]]);
    callActions.restore();
    expect(native.setKeepScreenOn.mock.calls).toEqual([[true], [false], [true]]);
    callActions.hangUp();
    await vi.waitFor(() => expect(native.setKeepScreenOn.mock.calls).toEqual([[true], [false], [true], [false]]));
  });

  it("explicitly sets volume=1 on subscribed remote audio tracks and collects diagnostics", async () => {
    const { callActions, readCallAudioDiagnostics, collectCallAudioDiagnostics } = await store();
    await callActions.dial("mac" as never, "roo", "Roo");

    const setVolume = vi.fn();
    const remoteTrack = {
      kind: "audio",
      isMuted: false,
      setVolume,
      getRTCStatsReport: async () =>
        new Map([
          ["audio-in", { type: "inbound-rtp", kind: "audio", bytesReceived: 12_345, packetsReceived: 98 }],
        ]),
    };
    for (const fn of native.roomListeners.get("ts") ?? []) fn(remoteTrack);
    expect(setVolume).toHaveBeenCalledWith(1);
    expect(readCallAudioDiagnostics()).toMatchObject({
      remoteAudioTracks: 1,
      remoteAudioMuted: false,
      audioPlaybackAllowed: true,
    });

    const collected = await collectCallAudioDiagnostics();
    expect(collected.inboundAudioBytes).toBe(12_345);
    expect(collected.inboundAudioPackets).toBe(98);
    expect(collected.androidAudio?.mode).toBe(3);

    for (const fn of native.roomListeners.get("tf") ?? []) fn("TR_1", {}, "timeout");
    for (const fn of native.roomListeners.get("me") ?? []) fn(new Error("mic busy"));
    for (const fn of native.roomListeners.get("ap") ?? []) fn(false);
    expect(readCallAudioDiagnostics()).toMatchObject({
      lastTrackSubscriptionError: "TR_1:timeout",
      lastMediaDeviceError: "mic busy",
      audioPlaybackAllowed: false,
    });
    expect(native.startAudio).toHaveBeenCalledTimes(1);

    for (const fn of native.roomListeners.get("tu") ?? []) fn(remoteTrack);
    expect(readCallAudioDiagnostics().remoteAudioTracks).toBe(0);
  });
});

describe("iOS CallKit audio coordination", () => {
  it("does not join a call ended in CallKit while the Mac was answering", async () => {
    const { startCallBridge, readCallView } = await store();
    let deliver!: (joined: unknown) => void;
    native.answer.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    startCallBridge();
    const info = { uuid: "incoming-1", callId: "r1", companion: "roo", state: "answering" };
    native.onNativeAnswer(info);
    await vi.waitFor(() => expect(native.answer).toHaveBeenCalledOnce());
    native.onNativeEnd({ ...info, by: "person" });
    deliver({ call: { id: "r1", companion: "roo", status: "active" }, url: "wss://mac", token: "t" });
    await vi.waitFor(() => expect(native.hangup.mock.calls.length || native.events.includes("connect")).toBeTruthy());
    expect(readCallView().current).toBeNull();
    expect(native.events).not.toContain("connect");
    expect(native.hangup).toHaveBeenCalledWith({ callId: "r1" });
  });

  it("keeps the new call's audio policy when an earlier CallKit hangup finishes late", async () => {
    native.refuseCallKit = false;
    const { callActions, startCallBridge, readCallView, gate } = await store();
    startCallBridge();
    await callActions.dial("mac" as never, "roo", "Roo");
    let finishDisconnect!: () => void;
    native.disconnectImpl = () => new Promise<void>(resolve => { finishDisconnect = resolve; });
    native.onNativeEnd({ uuid: "u1", by: "person" });
    expect(readCallView().current).toBeNull();

    native.dial.mockResolvedValue({
      call: { id: "c2", uuid: "u2", companion: "segno", status: "active" }, url: "wss://mac", token: "t",
    });
    await callActions.dial("mac" as never, "segno", "Segno");
    expect(readCallView().current?.call.id).toBe("c2");
    finishDisconnect();
    await vi.waitFor(() => expect(native.hangup).toHaveBeenCalledWith({ callId: "c1" }));
    expect(gate.isCallAudioActive()).toBe(true);
    expect(native.events.filter(event => event.startsWith("setupIOSAudio:"))).toEqual([
      "setupIOSAudio:call", "setupIOSAudio:call",
    ]);

    native.disconnectImpl = async () => {};
    native.onNativeEnd({ uuid: "u2", by: "person" });
    await vi.waitFor(() => expect(native.hangup).toHaveBeenCalledWith({ callId: "c2" }));
    expect(native.events.filter(event => event === "setupIOSAudio:default")).toHaveLength(1);
    expect(gate.isCallAudioActive()).toBe(false);
  });

  it("can call the same companion back before the Mac acknowledges the CallKit hangup", async () => {
    native.refuseCallKit = false;
    let active = false;
    let sequence = 0;
    native.dial.mockImplementation(async ({ companion }: { companion: string }) => {
      if (active) throw new Error("already on a call");
      active = true;
      const id = String(++sequence);
      return { call: { id, uuid: "uuid-" + id, companion, status: "active" }, url: "wss://mac", token: "t" };
    });
    let acknowledge!: () => void;
    native.hangup.mockImplementationOnce(() => new Promise<void>(resolve => {
      acknowledge = () => { active = false; resolve(); };
    }));
    const { startCallBridge, callActions, readCallView } = await store();
    startCallBridge();
    await callActions.dial("mac" as never, "roo", "Roo");
    native.onNativeEnd({ uuid: "uuid-1", by: "person" });
    await vi.waitFor(() => expect(native.hangup).toHaveBeenCalledOnce());
    expect(readCallView().current).toBeNull();
    const redial = callActions.dial("mac" as never, "roo", "Roo");
    await new Promise(resolve => setTimeout(resolve, 0));
    acknowledge();
    await redial;
    expect(readCallView().error).toBeNull();
    expect(readCallView().current?.call.id).toBe("2");
    expect(native.dial).toHaveBeenCalledTimes(2);
  });

  it("claims callAudioGate before CallKit starts and configures playAndRecord/voiceChat policy before connect", async () => {
    native.os = "ios";
    native.refuseCallKit = false;
    const { callActions, gate } = await store();
    gate.registerCallAudioSuspender(
      () => {
        native.events.push("suspendExpoAudio");
      },
      () => {
        native.events.push("restoreExpoAudio");
      },
    );

    await callActions.dial("mac" as never, "segno", "Segno");
    expect(gate.isCallAudioActive()).toBe(true);
    expect(native.events.indexOf("suspendExpoAudio")).toBeLessThan(native.events.indexOf("startOutgoingCall"));
    expect(native.events.indexOf("setupIOSAudio:call")).toBeLessThan(native.events.indexOf("connect"));
    expect(native.setupIOSAudioManagement).toHaveBeenCalledWith(false, {
      recording: {
        audioCategory: "playAndRecord",
        audioCategoryOptions: ["allowBluetooth", "allowBluetoothA2DP", "allowAirPlay"],
        audioMode: "voiceChat",
      },
      recordingWithoutVoiceProcessing: {
        audioCategory: "playAndRecord",
        audioCategoryOptions: ["allowBluetooth", "allowBluetoothA2DP", "allowAirPlay"],
        audioMode: "voiceChat",
      },
      playout: {
        audioCategory: "playAndRecord",
        audioCategoryOptions: ["allowBluetooth", "allowBluetoothA2DP", "allowAirPlay"],
        audioMode: "voiceChat",
      },
      deactivateOnStop: false,
    });

    // Ending the call restores default iOS audio management and releases expo-audio ownership.
    for (const fn of native.roomListeners.get("d") ?? []) fn();
    await vi.waitFor(() => expect(gate.isCallAudioActive()).toBe(false));
    expect(native.events.indexOf("disconnect")).toBeLessThan(native.events.indexOf("setupIOSAudio:default"));
    expect(native.events.indexOf("setupIOSAudio:default")).toBeLessThan(native.events.indexOf("restoreExpoAudio"));
  });
});
