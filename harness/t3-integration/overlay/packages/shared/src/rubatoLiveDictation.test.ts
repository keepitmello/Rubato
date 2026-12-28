import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { RUBATO_VOICE_MARK } from "@t3tools/contracts";

import {
  buildElevenLabsSocketUrl,
  createDictationEdits,
  dictationContext,
  dictationKeyterms,
  ELEVENLABS_LIVE_KEYTERMS_MAX,
  mergeElevenLabsKeyterms,
  withRubatoVoiceMark,
  createLiveDictation,
  LIVE_FINISH_TIMEOUT_MS,
  LIVE_HOLD_MS,
  LIVE_SAMPLE_RATE,
  LIVE_MAX_RECONNECT_ATTEMPTS,
  LIVE_NO_SOUND,
  LIVE_PAUSE_COMMIT_MIN_AUDIO_MS,
  LIVE_PAUSE_COMMIT_SILENCE_MS,
  LIVE_SOCKET_HOLD_MS,
  LIVE_STALL_SPEECH_MS,
  LIVE_STALL_TIMEOUT_MS,
  liveDictationPieces,
  liveDictationStore,
  liveDictationTint,
  createLiveResampler,
  pcmToBase64,
  type LiveAudioSink,
  type LiveDictationPlatform,
  type LiveMicrophoneEvents,
} from "./rubatoLiveDictation.ts";

class FakeSocket {
  readyState = 0;
  sent: Array<{ readonly type: string; readonly audio?: string }> = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  event(data: object) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  /** The audio sent so far, decoded back to samples. */
  audio(): number[] {
    return this.sent
      .filter((event) => event.type === "input_audio_buffer.append")
      .flatMap((event) => [...new Int16Array(Uint8Array.from(Buffer.from(event.audio!, "base64")).buffer)]);
  }
}

function harness(options: {
  readonly mintFails?: boolean;
  readonly opensBy?: "test";
  readonly readContext?: () => string;
} = {}) {
  let clock = 1_000;
  const sockets: FakeSocket[] = [];
  const firstSocket = new FakeSocket();
  const microphone = {
    open: false,
    openCount: 0,
    stopped: false,
    sink: null as LiveAudioSink | null,
    events: undefined as LiveMicrophoneEvents | undefined,
    failNextOpen: false,
  };
  const secrets: string[] = [];
  let mints = 0;
  let mintBehavior: (() => Promise<{ clientSecret: string }>) | null = null;
  let isRetryableError: ((error: unknown) => boolean) | undefined;
  const platform: LiveDictationPlatform = {
    readContext: options.readContext,
    mint: async () => {
      mints += 1;
      if (mintBehavior) return mintBehavior();
      if (options.mintFails) throw new Error("Add an OpenAI API key for voice input.");
      return { clientSecret: `ek_${mints}` };
    },
    openMicrophone: async (sink, events) => {
      if (microphone.failNextOpen) throw new Error("No microphone");
      microphone.openCount += 1;
      microphone.open = true;
      microphone.stopped = false;
      microphone.sink = sink;
      microphone.events = events;
      return {
        stop() {
          microphone.stopped = true;
        },
      };
    },
    openSocket: (clientSecret) => {
      secrets.push(clientSecret);
      const next = sockets.length === 0 ? firstSocket : new FakeSocket();
      sockets.push(next);
      if (options.opensBy !== "test") queueMicrotask(() => next.open());
      return next;
    },
    connectionFailed: (message) => new Error(message),
    isRetryableError: (error) => (isRetryableError ? isRetryableError(error) : true),
    now: () => clock,
  };
  const statuses: unknown[] = [];
  const live = createLiveDictation(platform, (status) => statuses.push(status));
  return {
    live,
    socket: firstSocket,
    sockets,
    microphone,
    secrets,
    statuses,
    mints: () => mints,
    setMintBehavior(fn: (() => Promise<{ clientSecret: string }>) | null) {
      mintBehavior = fn;
    },
    setRetryable(fn: ((error: unknown) => boolean) | undefined) {
      isRetryableError = fn;
    },
    /** The microphone hears `samples` at 24 kHz. */
    hear(samples: number[], sampleRate = 24_000) {
      microphone.sink?.(samples, sampleRate);
    },
    advance(ms: number) {
      clock += ms;
    },
    pieces: () => liveDictationPieces(liveDictationStore.snapshot()),
  };
}

const delta = (item: string, text: string) => ({
  type: "conversation.item.input_audio_transcription.delta", item_id: item, delta: text,
});
const completed = (item: string, transcript: string) => ({
  type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript,
});

async function startRecording(h: ReturnType<typeof harness>) {
  const prepared = await h.live.transcriber.prepare({ signal: new AbortController().signal });
  await h.live.recorder.prepareToRecordAsync();
  h.live.recorder.record({ forDuration: 300 });
  return prepared;
}

describe("dictation context", () => {
  const row = (type: string, text: string, extra = {}) => ({
    sourceThreadId: "current", item: { type, text, ...extra },
  });
  const context = (title: string, visibleTurnItems: ReturnType<typeof row>[]) =>
    dictationContext("current", { thread: { id: "current", title }, visibleTurnItems });

  it("rejects voice echoes even when the title and answer both promote the same error", () => {
    for (const mark of [RUBATO_VOICE_MARK, "[voice] "]) {
      const projection = {
        thread: { id: "current", title: "나무별 오인식" },
        visibleTurnItems: [row("user_message", "이전 질문"), row("user_message", `${mark}나무별 나무별`),
          row("assistant_message", "**나무별**이 틀렸어. 나무별 나무별.")],
      };
      expect(dictationContext("current", projection)).toBe("");
      expect(dictationKeyterms("current", projection)).toEqual([]);
    }
    expect(context("새 제목", [])).toBe("");
    expect(dictationContext("current", undefined)).toBe("");
  });

  it("uses one short, complete typed sentence from the recording thread only", () => {
    const rows = [
      row("user_message", "옛 주제. TypeScript하고 채보 얘기야. 다음은,"),
      row("assistant_message", "다른 이야기"),
      row("user_message", "queued", { status: "pending" }),
      row("user_message", "relay", { senderThreadId: "other" }),
      row("user_message", "automation", { createdBy: "system" }),
      row("user_message", "scheduled", { scheduledTaskId: "timer" }),
      { ...row("user_message", "elsewhere"), sourceThreadId: "other" },
    ];
    expect(context("제목", rows)).toBe("TypeScript하고 채보 얘기야.");
    expect(context("제목", [...rows, row("assistant_message", "reset", { freshContext: true })])).toBe("");
    expect(context("", [row("user_message", "가".repeat(49))])).toBe("");
    expect(context("", [row("user_message", "사용자 입력")])).toBe("사용자 입력.");
    expect(dictationContext("other", { thread: { id: "current", title: "제목" }, visibleTurnItems: rows })).toBe("");
  });

  it("stops before embedded code, links, attachments and secrets even after a greeting", () => {
    for (const block of [
      "```sh\n숨은 코드 문장이야.\n```", "~~~\n닫히지 않은 코드야.", "token: hidden.",
      "[파일](/Users/private.txt)", "<t3_context>hidden</t3_context>", "[Attached file: private.txt]",
    ]) {
      expect(context("", [
        row("user_message", `음성 전사. ${block}\n보내지 마.`),
        row("assistant_message", `응. ${block}\n추가 정보가 아주 많이 들어 있어.`),
      ])).toBe("음성 전사.");
    }
  });

  it("does not expose code or later words as keyterms either", () => {
    const projection = { thread: { id: "current", title: "secret" },
      visibleTurnItems: [row("user_message", "짧은 질문. token: TestPrivate SecretProject")] };
    expect(dictationKeyterms("current", projection)).toEqual([]);
  });
});

describe("live dictation", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }));
  afterEach(() => vi.useRealTimers());

  it.each(["elevenlabs", "openai"] as const)("hides idle %s previews without trimming the first quiet syllable", async provider => {
    const h = harness();
    h.setMintBehavior(async () => ({ clientSecret: "token", provider }));
    await startRecording(h);
    const preview = (text: string) => h.socket.event(provider === "elevenlabs"
      ? { message_type: "partial_transcript", text } : delta("a", text));
    const room = Array.from({ length: LIVE_SAMPLE_RATE }, (_, i) => i % 2 ? -24 : 24);
    h.hear(room);
    h.hear(Array.from({ length: LIVE_SAMPLE_RATE / 5 }, (_, i) => Math.round(145 * Math.sin(i * 0.29))));
    preview("가짜 이름");
    expect(h.pieces()).toEqual([]);
    h.hear(new Array(LIVE_SAMPLE_RATE / 20).fill(3000));
    h.hear(room);
    preview("가짜 이름");
    expect(h.pieces()).toEqual([]);
    const quiet = Array.from({ length: LIVE_SAMPLE_RATE / 5 }, (_, i) => Math.round(300 * Math.sin(i * 0.07)));
    h.hear(quiet);
    preview("첫 음절");
    expect(h.pieces().map(p => p.text)).toEqual(["첫 음절"]);
    const sent = h.socket.sent.at(-1) as { audio?: string; audio_base_64?: string };
    expect(Buffer.from(sent.audio ?? sent.audio_base_64!, "base64")).toEqual(Buffer.from(Int16Array.from(quiet).buffer));
    h.live.recorder.release();
  });

  it("ignores nonempty Scribe guesses on digital silence and accepts a very soft final", async () => {
    const h = harness();
    h.setMintBehavior(async () => ({ clientSecret: "token", provider: "elevenlabs" }));
    await startRecording(h);
    const final = (text: string) => h.socket.event({ message_type: "committed_transcript", text });
    h.hear(new Array(LIVE_SAMPLE_RATE).fill(0));
    final("환청");
    expect(h.pieces()).toEqual([]);
    h.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(30));
    final("응.");
    expect(h.pieces()).toEqual([{ text: "응.", at: null }]);
    h.live.recorder.release();
  });

  it("preserves the first incremental syllable only when the tentative sound continues", async () => {
    const h = harness();
    await startRecording(h);
    const frame = new Array(LIVE_SAMPLE_RATE / 20).fill(300);
    h.hear(frame);
    h.socket.event(delta("a", "오류"));
    h.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(0));
    h.hear(frame);
    h.socket.event(delta("a", "루"));
    expect(h.pieces()).toEqual([]);
    h.hear(frame);
    h.socket.event(delta("a", "바토"));
    expect(h.pieces().map(p => p.text).join("")).toBe("루바토");
    h.live.recorder.release();
  });

  it("uses the recording owner's context only on the first audio chunk of each Scribe socket", async () => {
    let current = "before navigation";
    const readContext = vi.fn(() => current);
    const h = harness({ readContext });
    h.setMintBehavior(async () => ({ clientSecret: "token", provider: "elevenlabs" as const }));
    h.live.warm();
    await vi.advanceTimersByTimeAsync(0);
    expect(readContext).not.toHaveBeenCalled();
    expect(h.socket.sent).toEqual([]);
    current = "맥락";
    await startRecording(h);
    current = "another thread";
    const speak = () => h.hear(new Array(2_400).fill(4_000));
    speak();
    speak();
    expect(h.socket.sent[0]).toMatchObject({ message_type: "input_audio_chunk", previous_text: "맥락" });
    expect(h.socket.sent[1]).not.toHaveProperty("previous_text");
    h.socket.readyState = 3;
    h.socket.onclose?.({});
    await vi.advanceTimersByTimeAsync(0);
    speak();
    expect(h.sockets[1]!.sent[0]).toMatchObject({ previous_text: "맥락" });
    expect(h.sockets[1]!.sent[1]).not.toHaveProperty("previous_text");
    expect(readContext).toHaveBeenCalledTimes(1);
    h.live.recorder.release();
  });

  it("does not send context to OpenAI or send an empty Scribe prefix", async () => {
    for (const provider of ["openai", "elevenlabs"] as const) {
      const h = harness({ readContext: () => provider === "openai" ? "not for fallback" : "" });
      h.setMintBehavior(async () => ({ clientSecret: "token", provider }));
      await startRecording(h);
      h.hear(new Array(2_400).fill(4_000));
      expect(h.socket.sent).toHaveLength(1);
      expect(h.socket.sent[0]).not.toHaveProperty("previous_text");
      h.live.recorder.release();
    }
  });

  it("connects with the Mac's one-time key, never another credential", async () => {
    const h = harness();
    await startRecording(h);
    expect(h.secrets).toEqual(["ek_1"]);
  });

  it("what is said while connecting goes up first, before what is said after", async () => {
    const h = harness({ opensBy: "test" });
    const prepared = h.live.transcriber.prepare({ signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.microphone.open).toBe(true);
    // The first words, said while the key is minted and the socket opens.
    h.hear(Array.from({ length: 3_000 }, (_, index) => index));
    expect(h.socket.sent).toEqual([]);
    h.socket.open();
    await prepared;
    expect(h.socket.sent).toHaveLength(1);
    h.hear(Array.from({ length: 1_200 }, () => -7));
    expect(h.socket.audio()).toEqual([
      ...Array.from({ length: 3_000 }, (_, index) => index),
      ...Array.from({ length: 1_200 }, () => -7),
    ]);
  });

  it("audio goes up in pieces of 50 ms, and the rest before the commit", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    for (let piece = 0; piece < 4; piece += 1) h.hear(Array.from({ length: 480 }, () => 100), 48_000);
    expect(h.socket.sent).toEqual([]);
    h.hear(Array.from({ length: 480 }, () => 100), 48_000);
    expect(h.socket.audio()).toHaveLength(1_200);
    h.hear(Array.from({ length: 480 }, () => 100), 48_000);
    await h.live.recorder.stop();
    h.hear(Array.from({ length: 480 }, () => 100), 48_000);
    void prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.socket.audio()).toHaveLength(1_440);
    expect(h.socket.sent.at(-1)).toEqual({ type: "input_audio_buffer.commit" });
  });

  it("keeps each word with when it arrived, and an item's final text once it comes", async () => {
    const h = harness();
    await startRecording(h);
    h.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(4000));
    h.socket.event(delta("a", " 아,"));
    h.advance(400);
    h.socket.event(delta("a", " 음성"));
    expect(h.pieces()).toEqual([{ text: " 아,", at: 1_000 }, { text: " 음성", at: 1_400 }]);
    h.socket.event(completed("a", "아, 음성."));
    h.socket.event(delta("b", " 전사"));
    expect(h.pieces()).toEqual([{ text: "아, 음성.", at: null }, { text: " 전사", at: 1_400 }]);
  });

  it("a word fades in, stays blue, then fades to grey on its own clock", () => {
    expect(liveDictationTint(0)).toEqual({ visible: 0.25, blue: 1 });
    expect(liveDictationTint(LIVE_HOLD_MS)).toEqual({ visible: 1, blue: 1 });
    expect(liveDictationTint(LIVE_HOLD_MS + 200).blue).toBeCloseTo(0.5);
    expect(liveDictationTint(5_000)).toEqual({ visible: 1, blue: 0 });
  });

  it("stop asks for the final text and commits it, then lets the microphone go", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    h.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(4000));
    h.socket.event(delta("a", " 로바토"));
    await h.live.recorder.stop();
    const text = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.microphone.stopped).toBe(true);
    expect(h.socket.sent.map(e => e.type)).toEqual(["input_audio_buffer.append", "input_audio_buffer.commit"]);
    h.socket.event(completed("a", "루바토 입력창 고칠게"));
    await expect(text).resolves.toBe("루바토 입력창 고칠게");
    expect(prepared.locale).toBe("ko");
    h.live.deleteRecording(h.live.recorder.uri!);
    expect(h.socket.readyState).toBe(3);
    expect(liveDictationStore.snapshot().items).toEqual([]);
  });

  it("keeps the words already shown when the final text does not come in time", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    h.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(4000));
    h.socket.event(delta("a", " hello"));
    h.socket.event(delta("a", " world"));
    const text = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    h.advance(LIVE_FINISH_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(LIVE_FINISH_TIMEOUT_MS);
    await expect(text).resolves.toBe("hello world");
    expect(prepared.locale).toBe("en");
  });

  it("an empty buffer ends the wait at once and says the microphone gave no sound", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    const text = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    h.socket.event({
      type: "error",
      error: { code: "input_audio_buffer_commit_empty", message: "buffer too small" },
    });
    await expect(text).rejects.toThrow(LIVE_NO_SOUND);
  });

  it("an error after sound was heard shows OpenAI's own reason", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    h.hear(Array.from({ length: 2_400 }, () => 100));
    const text = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    const rejected = expect(text).rejects.toThrow("OpenAI stopped the dictation: overloaded");
    h.socket.event({ type: "error", error: { code: "server_error", message: "overloaded" } });
    h.advance(LIVE_FINISH_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(LIVE_FINISH_TIMEOUT_MS);
    await rejected;
  });

  it("a key the Mac cannot mint fails the preparation with its reason and frees the microphone", async () => {
    const h = harness({ mintFails: true });
    await expect(h.live.transcriber.prepare({ signal: new AbortController().signal })).rejects.toThrow(
      "Add an OpenAI API key for voice input.",
    );
    expect(liveDictationStore.snapshot().items).toEqual([]);
    expect(liveDictationStore.snapshot().active).toBe(false);
    expect(h.microphone.stopped).toBe(true);
  });

  it("words from a dictation already closed never reach the next one", async () => {
    const first = harness();
    await startRecording(first);
    first.live.deleteRecording(first.live.recorder.uri!);
    const second = harness();
    await startRecording(second);
    second.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(4000));
    first.socket.event(delta("old", " 지난 말"));
    second.socket.event(delta("new", " 새 말"));
    expect(liveDictationStore.snapshot().items.map((item) => item.pieces.map((p) => p.text).join(""))).toEqual([" 새 말"]);
  });

  it("a connection opened ahead is the one the dictation uses, and only once", async () => {
    const h = harness();
    h.live.warm();
    h.live.warm();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.mints()).toBe(1);
    expect(h.secrets).toEqual(["ek_1"]);
    expect(h.socket.readyState).toBe(1);
    await startRecording(h);
    expect(h.secrets).toHaveLength(1);
    // Open already: the first words go up as they are heard, not after a connection opens.
    h.hear(Array.from({ length: 1_200 }, () => 5));
    expect(h.socket.audio()).toHaveLength(1_200);
    h.live.deleteRecording(h.live.recorder.uri!);
    await startRecording(h);
    expect(h.mints()).toBe(2);
  });

  it("a connection opened ahead and left unused is closed, and the dictation opens its own", async () => {
    const h = harness();
    h.live.warm();
    await vi.advanceTimersByTimeAsync(0);
    h.advance(LIVE_SOCKET_HOLD_MS);
    await vi.advanceTimersByTimeAsync(LIVE_SOCKET_HOLD_MS);
    expect(h.socket.readyState).toBe(3);
    await startRecording(h);
    expect(h.mints()).toBe(2);
    expect(h.sockets[1]!.readyState).toBe(1);
  });

  it("a connection opened ahead that OpenAI closed is forgotten", async () => {
    const h = harness();
    h.live.warm();
    await vi.advanceTimersByTimeAsync(0);
    h.socket.readyState = 3;
    h.socket.onclose?.({});
    await startRecording(h);
    expect(h.mints()).toBe(2);
  });

  it("reports the microphone level in decibels for the phone's waveform", async () => {
    const h = harness();
    await startRecording(h);
    h.hear([0, 16_384, -8_000]);
    expect(h.live.recorder.level()).toBeCloseTo(0.5, 3);
    expect(h.live.recorder.getStatus().metering).toBeCloseTo(-6.02, 1);
  });

  it("reconnects automatically when the socket drops mid-recording, replaying unacknowledged speech and keeping prior words", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    h.hear(Array.from({ length: 2_400 }, () => 4_000));
    h.socket.event(delta("item_1", "앞 문장"));
    h.advance(1_000);
    // Unacknowledged speech sent right before the drop.
    h.hear(Array.from({ length: 1_200 }, () => 5_000));
    // Socket closes unexpectedly mid-dictation.
    h.socket.readyState = 3;
    h.socket.onclose?.({});
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sockets).toHaveLength(2);
    expect(h.mints()).toBe(2);
    // The replacement socket received the replayed unacknowledged audio immediately.
    const second = h.sockets[1]!;
    expect(second.audio().length).toBeGreaterThanOrEqual(1_200);
    // Same item_id on the new socket must not overwrite the previous socket's item.
    second.event(delta("item_1", "뒷 문장"));
    expect(h.pieces().map((p) => p.text)).toEqual(["앞 문장", " 뒷 문장"]);

    await h.live.recorder.stop();
    const result = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    second.event({ type: "input_audio_buffer.committed", item_id: "item_1" });
    second.event(completed("item_1", "뒷 문장 확정"));
    await expect(result).resolves.toBe("앞 문장 뒷 문장 확정");
  });

  it("recovers from a mid-recording OpenAI server error by opening a fresh socket", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    h.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(4000));
    h.socket.event(delta("a", "첫 부분"));
    h.socket.event({ type: "error", error: { code: "server_error", message: "temporary overload" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sockets).toHaveLength(2);
    const second = h.sockets[1]!;
    second.event(delta("b", "이어진 부분"));
    await h.live.recorder.stop();
    const result = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    second.event(completed("b", "이어진 부분"));
    await expect(result).resolves.toBe("첫 부분 이어진 부분");
  });

  it("detects a silent stall during active speech and reconnects automatically", async () => {
    const h = harness();
    await startRecording(h);
    // Feed continuous speech chunks well above LIVE_SPEECH_LEVEL with zero server events.
    const chunkMs = 500;
    const samplesPerChunk = (24_000 * chunkMs) / 1000;
    const totalMs = Math.max(LIVE_STALL_TIMEOUT_MS, LIVE_STALL_SPEECH_MS) + 1_000;
    for (let elapsed = 0; elapsed <= totalMs; elapsed += chunkMs) {
      h.hear(Array.from({ length: samplesPerChunk }, () => 8_000));
      h.advance(chunkMs);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sockets).toHaveLength(2);
    expect(h.sockets[0]!.readyState).toBe(3);
    expect(h.sockets[1]!.audio().length).toBeGreaterThan(0);
  });

  it("preserves already-transcribed text when reconnection fails permanently, and errors only when nothing was heard", async () => {
    const h = harness();
    await startRecording(h);
    h.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(4000));
    h.socket.event(delta("a", "이미 받아쓴 내용"));
    h.setMintBehavior(async () => {
      throw new Error("network down");
    });
    h.socket.readyState = 3;
    h.socket.onclose?.({});
    for (let i = 0; i <= LIVE_MAX_RECONNECT_ATTEMPTS; i += 1) {
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(h.statuses).toEqual([
      { isFinished: true, hasError: false, error: null, url: h.live.recorder.uri },
    ]);

    // Without any transcript yet, a fatal drop surfaces the error right away.
    const h2 = harness();
    await startRecording(h2);
    h2.setMintBehavior(async () => {
      throw new Error("OpenAI did not accept the key.");
    });
    h2.setRetryable(() => false);
    h2.socket.readyState = 3;
    h2.socket.onclose?.({});
    await vi.advanceTimersByTimeAsync(0);
    expect(h2.statuses).toEqual([
      { isFinished: false, hasError: true, error: "OpenAI did not accept the key.", url: h2.live.recorder.uri },
    ]);
  });

  it("does not cut off an active speaker at forDuration, but still finishes a forgotten silent mic", async () => {
    const h = harness();
    const prepared = await h.live.transcriber.prepare({ signal: new AbortController().signal });
    await h.live.recorder.prepareToRecordAsync();
    h.live.recorder.record({ forDuration: 10 });
    // Speak every 4 s across 20 s (2x forDuration): must NOT stop.
    for (let step = 0; step < 5; step += 1) {
      h.advance(4_000);
      await vi.advanceTimersByTimeAsync(4_000);
      h.hear(Array.from({ length: 1_200 }, () => 6_000));
    }
    expect(h.statuses).toEqual([]);
    // Now stay silent for forDuration (10 s): forgotten mic finishes cleanly.
    h.advance(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.statuses).toEqual([
      { isFinished: true, hasError: false, error: null, url: h.live.recorder.uri },
    ]);
    expect(prepared).toBeDefined();
  });

  it("replaces a warm socket that closed while the microphone was opening", async () => {
    let resolveMic!: (mic: { stop(): void }) => void;
    const sockets: FakeSocket[] = [];
    let mints = 0;
    const live = createLiveDictation(
      {
        mint: async () => ({ clientSecret: `ek_${++mints}` }),
        openMicrophone: () =>
          new Promise((resolve) => {
            resolveMic = resolve;
          }),
        openSocket: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          queueMicrotask(() => socket.open());
          return socket;
        },
        connectionFailed: (message) => new Error(message),
      },
      () => {},
    );
    live.warm();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.readyState).toBe(1);

    const prep = live.transcriber.prepare({ signal: new AbortController().signal });
    // Warm socket dies before openMicrophone finishes.
    sockets[0]!.readyState = 3;
    resolveMic({ stop() {} });
    await prep;
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.readyState).toBe(1);
    live.deleteRecording(live.recorder.uri!);
  });

  it("invalidateWarm drops a pre-opened socket and warm skips while recording", async () => {
    const h = harness();
    h.live.warm();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sockets[0]!.readyState).toBe(1);
    h.live.invalidateWarm();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sockets[0]!.readyState).toBe(3);

    await startRecording(h);
    const mintsBefore = h.mints();
    h.live.warm();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.mints()).toBe(mintsBefore);
  });

  it("keeps delta words when OpenAI sends an empty completed transcript", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    h.hear(new Array(LIVE_SAMPLE_RATE / 10).fill(4000));
    h.socket.event(delta("a", " 지워지면 안 되는 말"));
    await h.live.recorder.stop();
    const text = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    h.socket.event(completed("a", ""));
    await expect(text).resolves.toBe("지워지면 안 되는 말");
  });

  it("reopens the microphone once when the audio device disconnects mid-recording", async () => {
    const h = harness();
    await startRecording(h);
    expect(h.microphone.openCount).toBe(1);
    h.microphone.events?.onEnded?.("The microphone was disconnected.");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.microphone.openCount).toBe(2);
    expect(h.statuses).toEqual([]);
  });

  it("commits an accumulated turn during a natural pause so long speech never builds a huge uncommitted item", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    const chunkMs = 500;
    const samplesPerChunk = (24_000 * chunkMs) / 1000;
    // Speak for LIVE_PAUSE_COMMIT_MIN_AUDIO_MS while receiving deltas so stall detector stays quiet.
    for (let elapsed = 0; elapsed < LIVE_PAUSE_COMMIT_MIN_AUDIO_MS; elapsed += chunkMs) {
      h.hear(Array.from({ length: samplesPerChunk }, () => 5_000));
      h.socket.event(delta("turn_1", elapsed === 0 ? "첫 번째" : ""));
      h.advance(chunkMs);
    }
    // Still speaking: no commit yet.
    expect(h.socket.sent.filter((event) => event.type === "input_audio_buffer.commit")).toHaveLength(0);
    // Pause quietly for LIVE_PAUSE_COMMIT_SILENCE_MS: auto-commits turn_1 on the same socket.
    for (let quiet = 0; quiet <= LIVE_PAUSE_COMMIT_SILENCE_MS; quiet += chunkMs) {
      h.hear(Array.from({ length: samplesPerChunk }, () => 0));
      h.advance(chunkMs);
    }
    expect(h.socket.sent.filter((event) => event.type === "input_audio_buffer.commit")).toHaveLength(1);
    h.socket.event({ type: "input_audio_buffer.committed", item_id: "turn_1" });
    h.socket.event(completed("turn_1", "첫 번째 문장"));
    // Continuing to speak starts turn_2 seamlessly, with spacing preserved even without leading space.
    h.hear(Array.from({ length: 2_400 }, () => 5_000));
    h.socket.event(delta("turn_2", "두 번째"));
    expect(h.pieces().map((p) => p.text).join("")).toBe("첫 번째 문장 두 번째");
    await h.live.recorder.stop();
    const result = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(0);
    h.socket.event({ type: "input_audio_buffer.committed", item_id: "turn_2" });
    h.socket.event(completed("turn_2", "두 번째 문장"));
    await expect(result).resolves.toBe("첫 번째 문장 두 번째 문장");
  });
  it("waits for a pause commit's first server event when stopped before it is acknowledged", async () => {
    const h = harness();
    const prepared = await startRecording(h);
    const quiet = Array.from({ length: 12_000 }, () => 0);
    for (let elapsed = 0; elapsed < LIVE_PAUSE_COMMIT_MIN_AUDIO_MS; elapsed += 500) {
      h.hear(quiet);
      h.advance(500);
    }
    // Speak after thinking, then stop during the natural pause before a delta or ack arrives.
    h.hear(Array.from({ length: 12_000 }, () => 5_000));
    h.hear(quiet);
    h.hear(quiet);
    expect(h.socket.sent.filter((event) => event.type === "input_audio_buffer.commit")).toHaveLength(1);
    await h.live.recorder.stop();
    let delivered = false;
    const result = prepared.transcribe(h.live.recorder.uri!, { signal: new AbortController().signal })
      .then((text) => { delivered = true; return text; });
    await vi.advanceTimersByTimeAsync(0);
    expect(delivered).toBe(false);

    h.socket.event({ type: "input_audio_buffer.committed", item_id: "last_item" });
    await vi.advanceTimersByTimeAsync(0);
    expect(delivered).toBe(false);
    h.socket.event(completed("last_item", "마지막 문장"));
    await expect(result).resolves.toBe("마지막 문장");
    expect(h.socket.sent.filter((event) => event.type === "input_audio_buffer.commit")).toHaveLength(1);
    h.live.deleteRecording(h.live.recorder.uri!);
  });

});

describe("live audio", () => {
  it("brings 48 kHz to 24 kHz by averaging, across pieces", () => {
    const resample = createLiveResampler();
    expect([...resample([10, 20, 30], 48_000)]).toEqual([15]);
    expect([...resample([40, 50, 60], 48_000)]).toEqual([35, 55]);
  });

  it("brings 16 kHz up to 24 kHz, three samples for every two", () => {
    const resample = createLiveResampler();
    expect(resample(new Array(1_600).fill(1_000), 16_000)).toHaveLength(2_400);
  });

  it("keeps 24 kHz as it is, rounded and clipped to 16 bits", () => {
    const resample = createLiveResampler();
    expect([...resample([1.4, 40_000, -40_000], 24_000)]).toEqual([1, 32_767, -32_768]);
  });

  it("returns empty PCM instead of looping when given a zero sample rate", () => {
    const resample = createLiveResampler();
    expect([...resample([100, 200], 0)]).toEqual([]);
    expect([...resample([], 24_000)]).toEqual([]);
  });

  it("encodes little-endian 16-bit PCM as base64", () => {
    for (const samples of [[1, -2, 300], [32_767, -32_768], [5]]) {
      const pcm = Int16Array.from(samples);
      expect(pcmToBase64(pcm)).toBe(Buffer.from(pcm.buffer).toString("base64"));
      expect(pcmToBase64(pcm.subarray(1))).toBe(Buffer.from(pcm.buffer).subarray(2).toString("base64"));
    }
  });
});

describe("dictation edits", () => {
  it("reports a dictated text the person changed, once the draft goes out", () => {
    const edits = createDictationEdits();
    edits.dictated("출근 한도 올려 줘");
    expect(edits.draft("출근 한도 올려 줘")).toBeNull();
    expect(edits.draft("출금 한도 올려 줘")).toBeNull();
    expect(edits.draft("")).toEqual({ heard: ["출근 한도 올려 줘"], sent: "출금 한도 올려 줘" });
    expect(edits.draft("")).toBeNull();
  });

  it("stays quiet when nothing dictated was changed, or nothing was dictated", () => {
    const edits = createDictationEdits();
    edits.dictated("그대로 보낼 말");
    edits.draft("앞에 더 쓴 말 그대로 보낼 말");
    expect(edits.draft("")).toBeNull();
    edits.draft("손으로만 쓴 말");
    expect(edits.draft("")).toBeNull();
  });
});

describe("the voice mark", () => {
  it("goes in front of a dictated draft once, invisibly, and the caret stays after the dictated words", () => {
    const first = withRubatoVoiceMark({ text: "fix the restart", selection: { start: 15, end: 15 } });
    expect(first).toEqual({ text: `${RUBATO_VOICE_MARK}fix the restart`, selection: { start: 16, end: 16 } });
    const second = withRubatoVoiceMark({ text: `${first.text} and push`, selection: { start: 25, end: 25 } });
    expect(second.text).toBe(`${RUBATO_VOICE_MARK}fix the restart and push`);
    expect(second.selection).toEqual({ start: 25, end: 25 });
  });
});

describe("ElevenLabs Scribe v3 Live streaming", () => {
  it("sends keyterms, streams audio chunks, diffs partial pieces, commits VAD segments, and finishes cleanly", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let activeSocket: {
      readyState: number;
      onopen: ((event: unknown) => void) | null;
      onmessage: ((event: { readonly data: unknown }) => void) | null;
      onclose: ((event: unknown) => void) | null;
      onerror: ((event: unknown) => void) | null;
      send(data: string): void;
      close(): void;
    } | null = null;
    let micSink: LiveAudioSink | null = null;
    let clock = 1_000;
    const live = createLiveDictation(
      {
        mint: async () => ({
          provider: "elevenlabs",
          clientSecret: "el_tok_1",
          model: "scribe_v3_live",
          keyterms: ["루바토", "TypeScript"],
        }),
        openMicrophone: async (sink) => {
          micSink = sink;
          return { stop() {} };
        },
        openSocket: () => {
          const socket = {
            readyState: 0,
            onopen: null as ((event: unknown) => void) | null,
            onmessage: null as ((event: { readonly data: unknown }) => void) | null,
            onclose: null as ((event: unknown) => void) | null,
            onerror: null as ((event: unknown) => void) | null,
            send(data: string) {
              sent.push(JSON.parse(data) as Record<string, unknown>);
            },
            close() {
              socket.readyState = 3;
            },
          };
          activeSocket = socket;
          queueMicrotask(() => {
            socket.readyState = 1;
            socket.onopen?.({});
          });
          return socket;
        },
        connectionFailed: (message) => new Error(message),
        now: () => clock,
      },
      () => {},
    );
    const prepared = await live.transcriber.prepare({ signal: new AbortController().signal });
    live.recorder.record({ forDuration: 60 });
    expect(sent[0]).toEqual({ message_type: "update_keyterms", keyterms: ["루바토", "TypeScript"] });

    micSink!(new Array(2_400).fill(3_000), 24_000);
    expect(sent[1]?.message_type).toBe("input_audio_chunk");
    expect(sent[1]?.sample_rate).toBe(24_000);
    expect(sent[1]?.commit).toBe(false);

    clock = 1_500;
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "루바토" }) });
    clock = 2_000;
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "루바토 TypeScript" }) });
    const pieces = liveDictationPieces(liveDictationStore.snapshot());
    expect(pieces).toEqual([
      { text: "루바토", at: 1_500 },
      { text: " TypeScript", at: 2_000 },
    ]);

    // Mid-dictation VAD commit locks segment 1 and starts segment 2.
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "committed_transcript", text: "루바토 TypeScript" }) });
    micSink!(new Array(2_400).fill(3_000), 24_000);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "좋아" }) });

    await live.recorder.stop();
    const finishPromise = prepared.transcribe(live.recorder.uri!, { signal: new AbortController().signal });
    const commitMsg = sent.find((msg) => msg.message_type === "input_audio_chunk" && msg.commit === true);
    expect(commitMsg).toBeDefined();
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "committed_transcript", text: "좋아." }) });
    expect(await finishPromise).toBe("루바토 TypeScript 좋아.");
    live.deleteRecording(live.recorder.uri!);
  });

  it("enables server background-audio filtering on the ElevenLabs WebSocket URL without timestamps", () => {
    const url = new URL(buildElevenLabsSocketUrl("tok_123"));
    expect(url.searchParams.get("model_id")).toBe("scribe_v3_live");
    expect(url.searchParams.get("audio_format")).toBe("pcm_24000");
    expect(url.searchParams.get("commit_strategy")).toBe("vad");
    expect(url.searchParams.get("multilang_mode")).toBe("true");
    expect(url.searchParams.get("filter_background_audio")).toBe("true");
    expect(url.searchParams.has("include_timestamps")).toBe(false);
    expect(url.searchParams.get("token")).toBe("tok_123");
  });

  it("clears retracted empty partials and drops phantom partials on empty committed_transcript or silent insufficient_audio_activity", async () => {
    let activeSocket: {
      readyState: number;
      onopen: ((event: unknown) => void) | null;
      onmessage: ((event: { readonly data: unknown }) => void) | null;
      onclose: ((event: unknown) => void) | null;
      onerror: ((event: unknown) => void) | null;
      send(data: string): void;
      close(): void;
    } | null = null;
    let micSink: LiveAudioSink | null = null;
    const live = createLiveDictation(
      {
        mint: async () => ({
          provider: "elevenlabs",
          clientSecret: "el_tok_2",
          model: "scribe_v3_live",
          keyterms: ["아스트라", "티엑스"],
        }),
        openMicrophone: async (sink) => {
          micSink = sink;
          return { stop() {} };
        },
        openSocket: () => {
          const socket = {
            readyState: 0,
            onopen: null as ((event: unknown) => void) | null,
            onmessage: null as ((event: { readonly data: unknown }) => void) | null,
            onclose: null as ((event: unknown) => void) | null,
            onerror: null as ((event: unknown) => void) | null,
            send() {},
            close() {
              socket.readyState = 3;
            },
          };
          activeSocket = socket;
          queueMicrotask(() => {
            socket.readyState = 1;
            socket.onopen?.({});
          });
          return socket;
        },
        connectionFailed: (message) => new Error(message),
        now: () => 1_000,
      },
      () => {},
    );
    const prepared = await live.transcriber.prepare({ signal: new AbortController().signal });
    live.recorder.record({ forDuration: 60 });

    // 1. A hallucination never even flashes before the server retracts it.
    micSink!(new Array(2_400).fill(0), 24_000);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "티엑스." }) });
    expect(liveDictationPieces(liveDictationStore.snapshot())).toEqual([]);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "" }) });
    expect(liveDictationPieces(liveDictationStore.snapshot())).toEqual([]);

    // 2. Real speech commits cleanly.
    micSink!(new Array(2_400).fill(4_000), 24_000);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "안녕" }) });
    expect(liveDictationPieces(liveDictationStore.snapshot())).toEqual([{ text: "안녕", at: 1_000 }]);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "" }) });
    expect(liveDictationPieces(liveDictationStore.snapshot())).toEqual([]);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "committed_transcript", text: "안녕." }) });

    // 3. Trailing silence hallucination is dropped when ElevenLabs commits empty text.
    micSink!(new Array(2_400).fill(0), 24_000);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "음." }) });
    expect(liveDictationPieces(liveDictationStore.snapshot())).toEqual([{ text: "안녕.", at: null }]);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "committed_transcript", text: "" }) });
    expect(liveDictationPieces(liveDictationStore.snapshot())).toEqual([{ text: "안녕.", at: null }]);

    // 4. Silent stop receiving insufficient_audio_activity drops phantom partial too.
    micSink!(new Array(2_400).fill(0), 24_000);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "아스트라." }) });
    await live.recorder.stop();
    const finishPromise = prepared.transcribe(live.recorder.uri!, { signal: new AbortController().signal });
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "insufficient_audio_activity" }) });
    expect(await finishPromise).toBe("안녕.");
    live.deleteRecording(live.recorder.uri!);
  });

  it("skips forced stop commit on post-VAD trailing silence or a brief stop click", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let activeSocket: {
      readyState: number;
      onopen: ((event: unknown) => void) | null;
      onmessage: ((event: { readonly data: unknown }) => void) | null;
      onclose: ((event: unknown) => void) | null;
      onerror: ((event: unknown) => void) | null;
      send(data: string): void;
      close(): void;
    } | null = null;
    let micSink: LiveAudioSink | null = null;
    const live = createLiveDictation(
      {
        mint: async () => ({
          provider: "elevenlabs",
          clientSecret: "el_tok_quiet",
          model: "scribe_v3_live",
          keyterms: ["루바토"],
        }),
        openMicrophone: async (sink) => {
          micSink = sink;
          return { stop() {} };
        },
        openSocket: () => {
          const socket = {
            readyState: 0,
            onopen: null as ((event: unknown) => void) | null,
            onmessage: null as ((event: { readonly data: unknown }) => void) | null,
            onclose: null as ((event: unknown) => void) | null,
            onerror: null as ((event: unknown) => void) | null,
            send(data: string) {
              sent.push(JSON.parse(data) as Record<string, unknown>);
            },
            close() {
              socket.readyState = 3;
            },
          };
          activeSocket = socket;
          queueMicrotask(() => {
            socket.readyState = 1;
            socket.onopen?.({});
          });
          return socket;
        },
        connectionFailed: (message) => new Error(message),
        now: () => 1_000,
      },
      () => {},
    );
    const prepared = await live.transcriber.prepare({ signal: new AbortController().signal });
    live.recorder.record({ forDuration: 60 });

    // Real utterance committed cleanly by server VAD.
    micSink!(new Array(4_800).fill(4_000), 24_000);
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "partial_transcript", text: "하네스 맞아?" }) });
    activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "committed_transcript", text: "하네스 맞아?" }) });

    // Trailing room silence + a single 50 ms stop-button click (<120 ms), with zero partials.
    micSink!(new Array(2_400).fill(0), 24_000);
    micSink!(new Array(1_200).fill(3_000), 24_000);
    micSink!(new Array(2_400).fill(0), 24_000);

    await live.recorder.stop();
    const text = await prepared.transcribe(live.recorder.uri!, { signal: new AbortController().signal });
    expect(text).toBe("하네스 맞아?");
    const commitMsgs = sent.filter((msg) => msg.message_type === "input_audio_chunk" && msg.commit === true);
    expect(commitMsgs).toHaveLength(0);
    live.deleteRecording(live.recorder.uri!);
  });

  it("still sends stop commit for quiet first speech or real speech after a VAD commit", async () => {
    const runCase = async (afterVad: boolean) => {
      const sent: Array<Record<string, unknown>> = [];
      let activeSocket: {
        readyState: number;
        onopen: ((event: unknown) => void) | null;
        onmessage: ((event: { readonly data: unknown }) => void) | null;
        onclose: ((event: unknown) => void) | null;
        onerror: ((event: unknown) => void) | null;
        send(data: string): void;
        close(): void;
      } | null = null;
      let micSink: LiveAudioSink | null = null;
      const live = createLiveDictation(
        {
          mint: async () => ({ provider: "elevenlabs", clientSecret: "el_tok_speech", model: "scribe_v3_live" }),
          openMicrophone: async (sink) => {
            micSink = sink;
            return { stop() {} };
          },
          openSocket: () => {
            const socket = {
              readyState: 0,
              onopen: null as ((event: unknown) => void) | null,
              onmessage: null as ((event: { readonly data: unknown }) => void) | null,
              onclose: null as ((event: unknown) => void) | null,
              onerror: null as ((event: unknown) => void) | null,
              send(data: string) {
                sent.push(JSON.parse(data) as Record<string, unknown>);
              },
              close() {
                socket.readyState = 3;
              },
            };
            activeSocket = socket;
            queueMicrotask(() => {
              socket.readyState = 1;
              socket.onopen?.({});
            });
            return socket;
          },
          connectionFailed: (message) => new Error(message),
          now: () => 1_000,
        },
        () => {},
      );
      const prepared = await live.transcriber.prepare({ signal: new AbortController().signal });
      live.recorder.record({ forDuration: 60 });
      if (afterVad) {
        micSink!(new Array(4_800).fill(4_000), 24_000);
        activeSocket!.onmessage?.({ data: JSON.stringify({ message_type: "committed_transcript", text: "첫 문장." }) });
        // 200 ms of real speech after VAD commit before any partial arrives.
        micSink!(new Array(4_800).fill(4_000), 24_000);
      } else {
        // Very quiet night-time whisper (below LIVE_SPEECH_LEVEL) on first utterance.
        micSink!(new Array(4_800).fill(300), 24_000);
      }
      await live.recorder.stop();
      const finishPromise = prepared.transcribe(live.recorder.uri!, { signal: new AbortController().signal });
      const commitMsgs = sent.filter((msg) => msg.message_type === "input_audio_chunk" && msg.commit === true);
      expect(commitMsgs).toHaveLength(1);
      activeSocket!.onmessage?.({
        data: JSON.stringify({ message_type: "committed_transcript", text: afterVad ? "맞아?" : "응, 고쳐줘." }),
      });
      const result = await finishPromise;
      live.deleteRecording(live.recorder.uri!);
      return result;
    };

    expect(await runCase(false)).toBe("응, 고쳐줘.");
    expect(await runCase(true)).toBe("첫 문장. 맞아?");
  });

  it("merges only typed topic terms ahead of server keyterms", async () => {
    const terms = dictationKeyterms("current", {
      thread: { id: "current", title: "자동 제목" },
      visibleTurnItems: [
        { sourceThreadId: "other", item: { type: "user_message", text: "OtherThread" } },
        { sourceThreadId: "current", item: { type: "user_message", text: "채보를 Three.js로 보고 채보 수정해 줘" } },
        { sourceThreadId: "current", item: { type: "assistant_message", text: "체보 체보 체보" } },
      ],
    });
    expect(terms).toEqual(["채보", "Three.js"]);

    const manyBase = Array.from({ length: 120 }, (_, i) => `BaseTerm${i}`);
    const merged = mergeElevenLabsKeyterms(["채보", "Three.js"], ["three.js", ...manyBase]);
    expect(merged.length).toBe(ELEVENLABS_LIVE_KEYTERMS_MAX);
    expect(merged[0]).toBe("채보");
    expect(merged[1]).toBe("Three.js");
    expect(merged.includes("three.js")).toBe(false);

    // LiveConnection reads keyterms only at recording start (never during warm()) and sends merged terms in update_keyterms.
    const sent: Array<Record<string, unknown>> = [];
    let readCalls = 0;
    const live = createLiveDictation(
      {
        readKeyterms: () => {
          readCalls += 1;
          return ["채보", "Arcaea"];
        },
        mint: async () => ({
          provider: "elevenlabs",
          clientSecret: "el_tok_kt",
          model: "scribe_v3_live",
          keyterms: ["루바토", "arcaea"],
        }),
        openMicrophone: async () => ({ stop() {} }),
        openSocket: () => {
          const socket = {
            readyState: 0,
            onopen: null as ((event: unknown) => void) | null,
            onmessage: null as ((event: { readonly data: unknown }) => void) | null,
            onclose: null as ((event: unknown) => void) | null,
            onerror: null as ((event: unknown) => void) | null,
            send(data: string) {
              sent.push(JSON.parse(data) as Record<string, unknown>);
            },
            close() {
              socket.readyState = 3;
            },
          };
          queueMicrotask(() => {
            socket.readyState = 1;
            socket.onopen?.({});
          });
          return socket;
        },
        connectionFailed: (message) => new Error(message),
        now: () => 1_000,
      },
      () => {},
    );
    live.warm();
    await Promise.resolve();
    expect(readCalls).toBe(0);
    await live.transcriber.prepare({ signal: new AbortController().signal });
    expect(readCalls).toBe(1);
    expect(sent[0]).toEqual({ message_type: "update_keyterms", keyterms: ["채보", "Arcaea", "루바토"] });
    live.deleteRecording(live.recorder.uri!);
  });
});
