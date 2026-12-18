// @effect-diagnostics globalTimers:off globalDate:off - Dictation runs in the web and phone voice controllers, outside an Effect runtime.
// Live dictation: words appear in the composer while the person is still talking.
//
// The Mac mints a one-time key (POST /rubato/voice/live, harness/t3-integration/src/voice/
// live.mjs) and this module streams the microphone straight to ElevenLabs or OpenAI.
// The real key never leaves the Mac or gateway.
//
// The microphone is captured here, from the moment dictation is asked for, not handed to the
// connection: what the person says while the key is minted and the socket opens (about 2 s,
// measured 2026-11-21) is kept and goes up first, so the start of what they said is heard. Over
// WebRTC that audio was lost, and the model wrote the cut-off start as other words ("받아쓰기
// 테스트야" came out as "되기 TypeScript야" with the first second cut).
//
// It plugs into T3's shared voice controller (client-runtime voice-input) as its recorder and
// its transcriber, so the controller's phases, the waveform, the keep-awake and the commit into
// the draft stay T3's: preparing = minting and connecting, recording = the microphone streaming,
// transcribing = waiting for the final text after stop. The words heard so far are published
// separately (`subscribe` / `snapshot`) for the composer to draw while recording.
//
// The desktop captures through Web Audio, the phone through @livekit/react-native-webrtc's local
// recording; both hand over PCM at the rate they have and this module brings it to 24 kHz.

import { RUBATO_VOICE_MARK } from "@t3tools/contracts";

export type LiveDictationProvider = "openai" | "elevenlabs";

type DictationRow = {
  readonly sourceThreadId: string;
  readonly item: {
    readonly type: string;
    readonly text?: string | undefined;
    readonly status?: string | undefined;
    readonly streaming?: boolean | undefined;
    readonly createdBy?: string | undefined;
    readonly senderThreadId?: string | undefined;
    readonly scheduledTaskId?: string | undefined;
    readonly freshContext?: boolean | undefined;
  };
};

// Stop before code, attachments or credentials rather than treating their contents as prose.
const nonProse = /`|~~~|<|https?:\/\/|\]\(|\[Attached |\[Image:|(?:^|\s)(?:~?\/|[a-z]:\\)|(?:api[_ -]?key|password|token|secret)\s*[:=]|[a-z0-9_-]{32,}/i;

function sentences(text: string, limit: number): string[] {
  // Bound work at mic-down. Scribe can invent a completion if the prefix ends mid-sentence.
  const prefix = text.slice(0, 4096).split(nonProse, 1)[0]!;
  const plain = prefix.replaceAll(RUBATO_VOICE_MARK, "").replace(/^\[voice\]\s*/, "")
    .replaceAll("**", "").trim().replace(/\s+/g, " ");
  const complete = plain.replace(/([.!?。！？]) /g, "$1\n").split("\n");
  // Allow a short, standalone utterance without a full stop, but never a truncated tail.
  if (!/[.!?。！？]$/.test(plain)) {
    if (complete.length === 1 && prefix === text && !/[,，:：;；-]$/.test(plain)) {
      complete[0] = `${plain}.`;
    } else {
      complete.pop();
    }
  }
  return complete
    .map(s => s.replace(/^[-*#]+\s+/, ""))
    .filter(s => /\p{L}/u.test(s) && !s.includes("|") && Array.from(s).length <= limit);
}

function userExcerpt(text: string): string {
  const limit = 128;
  let result = "";
  for (const sentence of sentences(text, limit).reverse()) {
    const next = result ? `${sentence} ${result}` : sentence;
    if (Array.from(next).length <= limit) result = next;
  }
  return result;
}

function answerExcerpt(text: string): string {
  // Prefer a vocabulary-rich sentence over a greeting; break ties toward the follow-up.
  let best = "";
  let bestScore = 0;
  for (const sentence of sentences(text, 96)) {
    const words = new Set(sentence.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu));
    const score = Math.min(7, words.size) + (/[A-Z]{2}|[a-z][A-Z]/.test(sentence) ? 2 : 0)
      + (/[?？]$/.test(sentence) ? 1 : 0);
    if (score > 0 && score >= bestScore) {
      best = sentence;
      bestScore = score;
    }
  }
  return best;
}

// Only short excerpts from this composer's visible conversation, never a serialized projection,
// draft, tool result, attachment, or a message inherited from another thread.
export function dictationContext(
  threadId: string,
  projection: {
    readonly thread: { readonly id: string; readonly title: string };
    readonly visibleTurnItems: readonly DictationRow[];
  } | undefined,
): string {
  if (!projection || projection.thread.id !== threadId) return "";
  const rows = projection.visibleTurnItems;
  const parts: string[] = [];
  let sawAnswer = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.sourceThreadId !== threadId) continue;
    const item = row.item;
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    const automated = item.type === "user_message" && (
      item.senderThreadId || item.scheduledTaskId || (item.createdBy && item.createdBy !== "user")
    );
    if (!automated && item.status !== "pending" && item.status !== "cancelled" && !item.streaming && item.text) {
      if (sawAnswer && item.type === "assistant_message") break;
      const text = item.type === "user_message" ? userExcerpt(item.text) : answerExcerpt(item.text);
      if (text) parts.unshift(text);
      if (item.type === "user_message") break;
      sawAnswer = true;
    }
    if (item.freshContext) break;
  }
  // Automatic titles may repeat the first message verbatim.
  const title = sentences(projection.thread.title, 40)[0];
  if (title && !parts.some(part => part.startsWith(title))) parts.unshift(title);
  return parts.join(" ");
}

/** ElevenLabs Scribe v3 realtime `update_keyterms` hard cap (live-verified: 100 accepted, 101 rejected). */
export const ELEVENLABS_LIVE_KEYTERMS_MAX = 100;
/** Per-entry length limit for ElevenLabs keyterms. */
export const ELEVENLABS_LIVE_KEYTERM_MAX_CHARS = 50;
/** Maximum active-thread domain terms prepended to ElevenLabs keyterms. */
export const ELEVENLABS_THREAD_KEYTERMS_MAX = 15;

const KO_PARTICLE_SUFFIX = /(?:에서는|에서도|에서|으로는|으로도|으로서|으로써|으로|에게서|에게|한테서|한테|까지는|까지|부터는|부터|처럼|보다|이랑|하고|이나|이며|이면|이라|라는|라고|들의|들이|들을|들은|들도|들에|들로|들과|들|은|는|이|가|을|를|의|에|로|와|과|도|만|야|요)$/;
const KO_KEYTERM_STOPWORDS = new Set([
  "그냥","지금","여기","저기","거기","이거","저거","그거","이것","저것","그것","무슨","어떤","어떻게","왜냐하면",
  "그래서","그런데","하지만","그리고","그러면","그러나","또는","아니면","때문","경우","정도","부분","내용","기준",
  "방식","결과","상태","문제","이유","가능","필요","확인","진행","작업","사용","설정","변경","추가","수정","삭제",
  "처리","실행","생성","반환","지원","적용","유지","제거","전체","현재","기존","이전","다음","처음","마지막","먼저",
  "바로","계속","다시","이미","아직","거의","매우","조금","많이","전혀","실제","직접","자동","기본","공통","관련",
  "이상","이하","미만","초과","전부","모두","하나","둘","셋","가지","단계","항목","목록","요약","정리","설명","질문",
  "답변","생각","느낌","방향","목표","조건","규칙","원칙","구조","흐름","위치","경로","파일","폴더","코드","문서",
  "기록","정보","시간","날짜","숫자","개수","비율","차이","비교","선택","결정","추천","제안","요청","응답","오늘",
  "내일","어제","가장","나중","후보","출발","통과","실패","원인","내가","너가","우리","본인","그대","채로","이어서",
  "있는","없는","하는","되는","같은","다른","좋은","나쁜","많은","적은","작은","새로운","중요한","필요한","가능한",
  "하면","되면","있으면","없으면","해서","돼서","하고","되고","해야","돼야","할지","될지","인지","건지","거야","거지",
  "같아","같애","맞아","아냐","아니","진짜","솔직히","어쨌든","일단","사실","물론","아마","혹시","결국","대신","따로",
  "함께","같이","서로","각각","자체","위해","대한","통해","따라","관한","대해","없이","있고","없고","했고","됐고",
  "있어","없어","됐어","했어","봐서","보고","와서","가고","주고","받고","넣고","빼고","깔끔하게","정확하게","단순하게",
]);
const EN_KEYTERM_STOPWORDS = new Set([
  "the","and","for","with","from","that","this","have","has","had","not","but","are","was","were","will","can",
  "could","would","should","about","into","only","just","more","most","some","such","than","then","when","where",
  "what","which","while","your","their","there","here","also","been","being","both","each","other","over","under",
  "true","false","null","undefined","string","number","boolean","const","return","async","await","export","import",
  "function","class","type","interface","error","warning","info","debug","default","value","index","item","items",
  "list","name","path","file","line","lines","text","data","json","http","https","localhost","todo","note","done",
]);
const KEYTERM_NOISE_RE = /^(?:[0-9a-f]{7,}|[vV]\d+\.\d+.*|\d{4}[-.]\d{2}.*|\d+(?:[가-힣]{1,2})?|\.[a-z0-9]+|[a-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|md|json|jsonc|yaml|yml|toml|sh|css|html|dylib|so|dll|exe|sql|sqlite|log)|.*\.(?:ts|tsx|jsx|mjs|cjs|py|md|json|jsonc|yaml|yml|toml|sh|css|html|dylib|so|dll|exe|sql|sqlite|log))$/;
const KEYTERM_SECRET_RE = /(?:api[_ -]?key|password|token|secret)\s*[:=]|[a-z0-9_-]{32,}/i;

function isSafeKeyterm(term: string): boolean {
  const trimmed = term.trim();
  const chars = Array.from(trimmed).length;
  return chars >= 2 && chars <= ELEVENLABS_LIVE_KEYTERM_MAX_CHARS && !/[<>\r\n]/.test(trimmed);
}

/**
 * Extracts high-signal domain terms from the active thread's title and recent assistant replies
 * (never from the user's own previous dictated messages, so prior ASR typos do not reinforce
 * themselves). Safe against code blocks, URLs, paths, hashes, and secrets.
 */
export function dictationKeyterms(
  threadId: string,
  projection: {
    readonly thread: { readonly id: string; readonly title: string };
    readonly visibleTurnItems: readonly DictationRow[];
  } | undefined,
  max = ELEVENLABS_THREAD_KEYTERMS_MAX,
): string[] {
  if (!projection || projection.thread.id !== threadId || max <= 0) return [];
  const scores = new Map<string, { term: string; score: number; count: number; fromTitle: boolean }>();
  const bump = (raw: string, weight: number, fromTitle: boolean) => {
    let term = raw.trim().replace(/^["'`(\[{<*#~]+|["'`)\]}>.,!?;:*#~]+$/g, "");
    if (!term || !/\p{L}/u.test(term) || term.length > 32) return;
    if (/^https?:\/\//i.test(term) || /[\/\\<>|\r\n]/.test(term) || KEYTERM_SECRET_RE.test(term)) return;
    if (KEYTERM_NOISE_RE.test(term)) return;
    if (/^[가-힣]+$/.test(term)) {
      const stripped = term.replace(KO_PARTICLE_SUFFIX, "");
      if (Array.from(stripped).length >= 2) term = stripped;
      const len = Array.from(term).length;
      if (len < 2 || len > 10 || KO_KEYTERM_STOPWORDS.has(term)) return;
      if (!fromTitle && /(?:었어|았어|겠어|했어|됐어|해서|돼서|하게|되게)$/.test(term)) return;
    } else if (/^[a-zA-Z0-9._+-]+$/.test(term)) {
      if (term.length < 2 || EN_KEYTERM_STOPWORDS.has(term.toLowerCase())) return;
      // Require technical/proper shape for pure ASCII unless explicitly emphasized or in the title.
      if (/^[a-z]+$/.test(term) && weight < 2.5) return;
    } else if (/[가-힣]/.test(term) && /[a-zA-Z0-9]/.test(term)) {
      const stripped = term.replace(KO_PARTICLE_SUFFIX, "");
      if (Array.from(stripped).length >= 2) term = stripped;
      if (Array.from(term).length < 2 || Array.from(term).length > 20 || KEYTERM_NOISE_RE.test(term)) return;
    } else {
      return;
    }
    if (!isSafeKeyterm(term)) return;
    const key = /^[a-zA-Z0-9._+-]+$/.test(term) ? term.toLowerCase() : term;
    const prev = scores.get(key);
    if (prev) {
      prev.score += weight;
      prev.count += 1;
      prev.fromTitle ||= fromTitle;
      if (/[A-Z]/.test(term) && !/[A-Z]/.test(prev.term)) prev.term = term;
    } else {
      scores.set(key, { term, score: weight, count: 1, fromTitle });
    }
  };

  // Skip verbose auto-generated sentence titles that copy the user's first prompt verbatim.
  const rawTitle = projection.thread.title.trim();
  if (rawTitle && Array.from(rawTitle).length <= 48 && !nonProse.test(rawTitle)) {
    for (const token of rawTitle.split(/[\s,·/|:()\[\]{}"'“”‘’]+/)) bump(token, 6, true);
  }

  const rows = projection.visibleTurnItems;
  const replies: string[] = [];
  for (let i = rows.length - 1; i >= 0 && replies.length < 8; i--) {
    const row = rows[i]!;
    if (row.sourceThreadId !== threadId) continue;
    const item = row.item;
    if (item.type === "assistant_message" && item.status !== "pending" && item.status !== "cancelled" && !item.streaming && item.text) {
      replies.push(item.text);
    }
    if (item.freshContext) break;
  }

  for (const text of replies) {
    const cleaned = text
      .slice(0, 4000)
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/https?:\/\/\S+/g, " ");
    for (const match of cleaned.matchAll(/\*\*([^*\n]{2,24})\*\*/g)) {
      for (const token of match[1]!.split(/[\s,·/|:()]+/)) bump(token, 2.5, false);
    }
    for (const match of cleaned.matchAll(/`([^`\n]{2,24})`/g)) {
      const inner = match[1]!.trim();
      if (!/[\s\/\\=<>()[\]{};,]/.test(inner)) bump(inner, 3, false);
    }
    const prose = cleaned.replace(/`[^`\n]*`/g, " ");
    for (const token of prose.split(/[\s,·/|:()\[\]{}"'“”‘’*#~!?]+/)) bump(token, 1, false);
  }

  return [...scores.values()]
    .filter((entry) => entry.fromTitle || entry.score >= 3)
    .sort((a, b) => (b.score - a.score) || (b.count - a.count))
    .slice(0, max)
    .map((entry) => entry.term);
}

/** Merges active-thread keyterms ahead of server hints within ElevenLabs' 100-term cap. */
export function mergeElevenLabsKeyterms(
  contextTerms: ReadonlyArray<string>,
  baseTerms: ReadonlyArray<string>,
  max = ELEVENLABS_LIVE_KEYTERMS_MAX,
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const list of [contextTerms, baseTerms]) {
    for (const raw of list) {
      if (typeof raw !== "string") continue;
      const term = raw.trim();
      if (!isSafeKeyterm(term)) continue;
      const key = /^[a-zA-Z0-9._+-]+$/.test(term) ? term.toLowerCase() : term;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(term);
      if (merged.length >= max) return merged;
    }
  }
  return merged;
}

export interface LiveDictationKey {
  readonly clientSecret: string;
  readonly provider?: LiveDictationProvider;
  readonly model?: string;
  readonly keyterms?: ReadonlyArray<string>;
}

/** The microphone while it is captured. */
export interface LiveMicrophone {
  /** Stops capturing and lets the microphone go. */
  stop(): void;
}
/** Signals from the platform microphone when the OS/device interrupts capture. */
export interface LiveMicrophoneEvents {
  readonly onEnded?: (reason?: string) => void;
}
/**
 * Captured audio, mono, as 16-bit sample values (−32768…32767, fractional is fine) at the rate the
 * platform captures.
 */
export type LiveAudioSink = (samples: ArrayLike<number>, sampleRate: number) => void;

/** The part of a WebSocket both the browser's and React Native's have. */
export interface LiveSocket {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** Where the socket goes. The key carries the session (model, language, words). */
export const LIVE_SOCKET_URL = "wss://api.openai.com/v1/realtime";
/** ElevenLabs Scribe realtime WebSocket endpoint. */
export const ELEVENLABS_LIVE_SOCKET_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
export const ELEVENLABS_LIVE_MODEL = "scribe_v3_live";
/** The rate OpenAI's realtime input takes (`audio/pcm`). */
export const LIVE_SAMPLE_RATE = 24_000;

export function buildElevenLabsSocketUrl(token: string, model = ELEVENLABS_LIVE_MODEL): string {
  const params = new URLSearchParams({
    model_id: model,
    audio_format: "pcm_24000",
    commit_strategy: "vad",
    multilang_mode: "true",
    filter_background_audio: "true",
    token,
  });
  return `${ELEVENLABS_LIVE_SOCKET_URL}?${params.toString()}`;
}

function providerLabel(provider: LiveDictationProvider): string {
  return provider === "elevenlabs" ? "ElevenLabs" : "OpenAI";
}

/**
 * Opens the socket with the one-time key. Browsers cannot set headers on a WebSocket, so the key
 * goes as a subprotocol, which OpenAI accepts from both (checked against the live API 2026-11-21).
 * For ElevenLabs Scribe realtime, the single-use token is passed in the query string.
 */
export function openLiveSocket(clientSecret: string, key?: LiveDictationKey): LiveSocket {
  if (key?.provider === "elevenlabs") {
    return new WebSocket(buildElevenLabsSocketUrl(clientSecret, key.model)) as never;
  }
  return new WebSocket(LIVE_SOCKET_URL, ["realtime", `openai-insecure-api-key.${clientSecret}`]) as never;
}

type ConnectedSocket = {
  readonly socket: LiveSocket;
  readonly key: LiveDictationKey;
};

/** Opens a socket with the key and resolves once it is open; a failure or timeout closes it. */
function connectLiveSocket(
  platform: LiveDictationPlatform,
  key: LiveDictationKey,
  signal?: AbortSignal,
): Promise<ConnectedSocket> {
  if (signal?.aborted) return Promise.reject(platform.connectionFailed("Dictation was cancelled."));
  const label = providerLabel(key.provider ?? "openai");
  const socket = platform.openSocket
    ? platform.openSocket(key.clientSecret, key)
    : openLiveSocket(key.clientSecret, key);
  return new Promise<ConnectedSocket>((resolve, reject) => {
    const fail = (message: string) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.onopen = socket.onerror = socket.onclose = null;
      try {
        socket.close();
      } catch {}
      reject(platform.connectionFailed(message));
    };
    const onAbort = () => fail("Dictation was cancelled.");
    const timer = setTimeout(() => fail(`${label} did not answer in time.`), CONNECT_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.onopen = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ socket, key });
    };
    socket.onerror = () => fail(`${label} could not be reached.`);
    socket.onclose = () => fail(`The connection to ${label} closed.`);
  });
}

export interface LiveDictationPlatform {
  /** Snapshot for this recording only, never fetched by warm(). */
  readonly readContext?: (() => string) | undefined;
  /** High-signal domain terms from the active thread, never fetched by warm(). */
  readonly readKeyterms?: (() => ReadonlyArray<string>) | undefined;
  /** Asks the Mac for a key. Rejects with the error the composer should show. */
  readonly mint: (signal: AbortSignal) => Promise<LiveDictationKey>;
  /** Starts capturing at once and hands every piece of audio to `sink` as it comes. */
  readonly openMicrophone: (sink: LiveAudioSink, events?: LiveMicrophoneEvents) => Promise<LiveMicrophone>;
  /** Defaults to `openLiveSocket`. */
  readonly openSocket?: (clientSecret: string, key?: LiveDictationKey) => LiveSocket;
  /** The failure the composer shows when OpenAI cannot be reached or refuses the key. */
  readonly connectionFailed: (message: string) => Error;
  /** Whether a mint/connect error is transient and worth retrying on a mid-dictation drop. */
  readonly isRetryableError?: (error: unknown) => boolean;
  readonly now?: () => number;
}

/**
 * How long a connection opened ahead (`warm`) waits for a dictation before it is closed. Opening one
 * takes 1.4–1.9 s from the Mac (key 0.4–0.8 s, socket 1.0–1.35 s, measured 2026-11-24), which is
 * how late the first words came. Kept under 60 s so NAT/Wi-Fi idle timeouts do not leave a
 * half-open socket behind. OpenAI counts the audio, not the time a connection stays open.
 */
export const LIVE_SOCKET_HOLD_MS = 55_000;
/**
 * How a heard word moves, as ChatGPT's iOS dictation draws it (measured frame by frame from the
 * user's screen recording, 2026-11-20): it fades in, light blue to blue, over FADE_IN; stays blue
 * for HOLD after it arrived; then fades to the grey of the rest over FADE_OUT. Each word on its own
 * clock, so the older words go grey first and the last second or so stays blue.
 */
export const LIVE_FADE_IN_MS = 120;
export const LIVE_HOLD_MS = 700;
export const LIVE_FADE_OUT_MS = 400;
/** After this long a word is plain grey and needs no more frames. */
export const LIVE_SETTLE_MS = LIVE_HOLD_MS + LIVE_FADE_OUT_MS;

/** How visible (0…1) and how blue rather than grey (0…1) a word is `age` ms after it arrived. */
export function liveDictationTint(age: number): { readonly visible: number; readonly blue: number } {
  const visible = Math.min(1, 0.25 + (0.75 * Math.max(0, age)) / LIVE_FADE_IN_MS);
  const blue = age <= LIVE_HOLD_MS ? 1 : Math.max(0, 1 - (age - LIVE_HOLD_MS) / LIVE_FADE_OUT_MS);
  return { visible, blue };
}
/** How long stop waits for the final text before keeping the words already shown. */
export const LIVE_FINISH_TIMEOUT_MS = 6_000;
/** Peak level (0…1) above which a chunk counts as speech rather than room quiet. */
export const LIVE_SPEECH_LEVEL = 0.025;
/** Minimum speech-level audio after an ElevenLabs VAD commit before stop forces another commit.
 * Prevents trailing silence or a stop-button click (~15–50 ms) from triggering an empty commit
 * that makes Scribe v3 hallucinate "응." / "음." / "아.". */
export const ELEVENLABS_STOP_COMMIT_MIN_SPEECH_MS = 120;
/** Speech sent without any server transcription event before treating the socket as stalled. */
export const LIVE_STALL_SPEECH_MS = 2_500;
/** Wall-clock silence from OpenAI during active speech before reconnecting automatically. */
export const LIVE_STALL_TIMEOUT_MS = 8_000;
/** Commit an active turn on a natural pause once at least this much audio has accumulated,
 * preventing OpenAI's intermittent mid-item delta stall on long uncommitted items (35–60 s+). */
export const LIVE_PAUSE_COMMIT_MIN_AUDIO_MS = 20_000;
/** Quiet pause required before auto-committing an accumulated turn so words are never split mid-syllable. */
export const LIVE_PAUSE_COMMIT_SILENCE_MS = 800;
/** Absolute duration ceiling even while speaking, so a noisy room cannot run forever. */
export const LIVE_MAX_DURATION_MS = 30 * 60_000;
/** Automatic reconnect attempts per outage before stopping cleanly. */
export const LIVE_MAX_RECONNECT_ATTEMPTS = 3;
const LIVE_RECONNECT_DELAYS_MS = [0, 600, 1_500] as const;
const CONNECT_TIMEOUT_MS = 12_000;
/** Audio goes up in pieces of at least this many samples (50 ms), not every 10 ms the phone hands over. */
const SEND_SAMPLES = LIVE_SAMPLE_RATE / 20;
/** Audio kept while connecting, at most (a connection that slow fails at CONNECT_TIMEOUT_MS anyway). */
const MAX_BACKLOG_SAMPLES = LIVE_SAMPLE_RATE * 15;
/** Unacknowledged audio kept for replay if a socket drops or stalls mid-sentence. */
const MAX_REPLAY_SAMPLES = LIVE_SAMPLE_RATE * 12;
/** Small overlap kept when trimming acknowledged audio so a drop right after a delta loses no syllables. */
const REPLAY_OVERLAP_MS = 1_000;
/** Quiet gap that resets partial stall accumulation from isolated clicks or coughs. */
const STALL_QUIET_RESET_MS = 4_000;
/** Drop waveform level to zero when no audio chunk has arrived for this long. */
const LEVEL_STALE_MS = 350;
/** What a dictation says when the microphone handed over no sound at all. */
export const LIVE_NO_SOUND = "No sound came from the microphone. Try again.";
const NO_SOUND = LIVE_NO_SOUND;
const FATAL_SERVER_ERROR_CODES = new Set([
  "invalid_api_key",
  "authentication_error",
  "model_not_found",
  "insufficient_quota",
  "billing_hard_limit_reached",
  "auth_error",
  "quota_exceeded",
  "unaccepted_terms",
  "invalid_request",
]);

/**
 * Brings audio from the rate the platform captures to 24 kHz, piece after piece without seams:
 * lower rates are interpolated, higher rates are averaged over each output sample's span. Rates
 * are whole hertz.
 */
export function createLiveResampler(outRate = LIVE_SAMPLE_RATE) {
  let rate = 0;
  let previous = 0;
  let position = 0;
  let sum = 0;
  let count = 0;
  return (samples: ArrayLike<number>, sampleRate: number): Int16Array => {
    if (sampleRate <= 0 || samples.length === 0) return new Int16Array(0);
    if (sampleRate !== rate) {
      rate = sampleRate;
      previous = 0;
      position = 0;
      sum = 0;
      count = 0;
    }
    const out: number[] = [];
    // Positions count in 1/(sampleRate·outRate) of a second, whole numbers, so nothing drifts.
    if (sampleRate === outRate) {
      for (let index = 0; index < samples.length; index += 1) out.push(samples[index]!);
    } else if (sampleRate < outRate) {
      // Each output sample sits `position / outRate` of the way from the previous input sample to this one.
      for (let index = 0; index < samples.length; index += 1) {
        const sample = samples[index]!;
        while (position < outRate) {
          out.push(previous + ((sample - previous) * position) / outRate);
          position += sampleRate;
        }
        position -= outRate;
        previous = sample;
      }
    } else {
      // Each input sample adds `outRate` to `position`; an output sample is due at every `sampleRate`.
      for (let index = 0; index < samples.length; index += 1) {
        sum += samples[index]!;
        count += 1;
        position += outRate;
        if (position >= sampleRate) {
          out.push(sum / count);
          position -= sampleRate;
          sum = 0;
          count = 0;
        }
      }
    }
    const pcm = new Int16Array(out.length);
    for (let index = 0; index < out.length; index += 1) {
      pcm[index] = Math.max(-32768, Math.min(32767, Math.round(out[index]!)));
    }
    return pcm;
  };
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** 16-bit little-endian PCM as base64, the way `input_audio_buffer.append` takes it. */
export function pcmToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2);
  for (let index = 0; index < pcm.length; index += 1) {
    const value = pcm[index]! & 0xffff;
    bytes[index * 2] = value & 0xff;
    bytes[index * 2 + 1] = value >> 8;
  }
  const parts: string[] = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]!;
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    const triple = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    parts.push(
      BASE64[(triple >> 18) & 63]! +
        BASE64[(triple >> 12) & 63]! +
        (b === undefined ? "=" : BASE64[(triple >> 6) & 63]!) +
        (c === undefined ? "=" : BASE64[triple & 63]!),
    );
  }
  return parts.join("");
}

/** 0…1, the loudest sample of a piece, as WebRTC's audioLevel reads a microphone. */
function peakLevel(pcm: Int16Array): number {
  let peak = 0;
  for (let index = 0; index < pcm.length; index += 1) peak = Math.max(peak, Math.abs(pcm[index]!));
  return Math.min(1, peak / 32767);
}

type Piece = { readonly text: string; readonly at: number };
type Item = { pieces: Piece[]; final: string | null };

/**
 * Updates cumulative partial text (ElevenLabs `partial_transcript`) into timed pieces while keeping
 * the unchanged leading pieces' original timestamps so older words fade smoothly to grey and new
 * words enter in blue.
 */
function applyPartialPieces(existing: Piece[], nextText: string, at: number): Piece[] {
  let offset = 0;
  const kept: Piece[] = [];
  for (const piece of existing) {
    if (nextText.startsWith(piece.text, offset)) {
      kept.push(piece);
      offset += piece.text.length;
    } else {
      break;
    }
  }
  const added = nextText.slice(offset);
  if (added.length > 0) kept.push({ text: added, at });
  return kept;
}

export type LiveDictationSnapshot = {
  /** Items in the order they were heard: the words so far and, once settled, the final text. */
  readonly items: ReadonlyArray<{ readonly pieces: ReadonlyArray<Piece>; readonly final: string | null }>;
  readonly active: boolean;
};

const EMPTY: LiveDictationSnapshot = { items: [], active: false };

/**
 * The heard text as it arrived: each word piece with when it came, and an item's final text, once
 * it came, with no time (it reads grey). Joined, the pieces are the text the composer shows.
 */
export function liveDictationPieces(
  snapshot: LiveDictationSnapshot,
): ReadonlyArray<{ readonly text: string; readonly at: number | null }> {
  const pieces: Array<{ readonly text: string; readonly at: number | null }> = [];
  for (const item of snapshot.items) {
    if (item.final !== null) {
      const text = pieces.length > 0 && !/^\s/.test(item.final) ? ` ${item.final}` : item.final;
      pieces.push({ text, at: null });
    } else if (item.pieces.length > 0) {
      const first = item.pieces[0]!;
      const needsSpace =
        pieces.length > 0 &&
        !/\s$/.test(pieces[pieces.length - 1]!.text) &&
        !/^\s/.test(first.text);
      pieces.push(needsSpace ? { text: ` ${first.text}`, at: first.at } : first, ...item.pieces.slice(1));
    }
  }
  return pieces;
}

/** The text a stop commits: each item's final text, or its words when no final came. */
export function liveDictationText(snapshot: LiveDictationSnapshot): string {
  return snapshot.items
    .map((item) => (item.final ?? item.pieces.map((piece) => piece.text).join("")).trim())
    .filter((text) => text.length > 0)
    .join(" ");
}

type Listener = () => void;
let current: LiveDictationSnapshot = EMPTY;
const listeners = new Set<Listener>();
function publish(next: LiveDictationSnapshot): void {
  current = next;
  for (const listener of listeners) listener();
}

/** The words of the dictation running now. One runs at a time (T3's controller holds a lock). */
export const liveDictationStore = {
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot(): LiveDictationSnapshot {
    return current;
  },
};

/** One connection: the microphone streaming to OpenAI, words collected as they come. */
class LiveConnection {
  private readonly context: string;
  private readonly contextKeyterms: ReadonlyArray<string>;
  private firstAudio = true;
  private readonly items = new Map<string, Item>();
  private readonly resample = createLiveResampler();
  private microphone: LiveMicrophone | null = null;
  private socket: LiveSocket | null = null;
  private provider: LiveDictationProvider = "openai";
  private keyterms: ReadonlyArray<string> = [];
  /** Incremented on each socket so item ids from a replacement socket never overwrite earlier ones. */
  private generation = 0;
  private syntheticItem = 0;
  /** Audio not sent yet: everything heard while connecting, then less than a piece. */
  private pending: Int16Array[] = [];
  private pendingSamples = 0;
  /** Audio sent to the current socket that has not yet produced a transcription response. */
  private sentAudio: Array<{ readonly pcm: Int16Array; readonly at: number }> = [];
  private sentAudioSamples = 0;
  /** Uncommitted samples sent to the current socket since the last commit (for natural-pause turn commits). */
  private uncommittedSamples = 0;
  private turnHadSpeech = false;
  private turnSpeechMs = 0;
  private quietAudioMs = 0;
  private pauseCommitted = false;
  private unacknowledgedPauseCommits = 0;
  /** Every sample the microphone handed over, sent or not. None means the microphone gave nothing. */
  private heardSamples = 0;
  private listening = true;
  private lastLevel = 0;
  private lastHeardAt = 0;
  private closed = false;
  private finishing = false;
  private committed = false;
  private settledAfterCommit = false;
  private lastCommittedKey: string | null = null;
  private failure: string | null = null;
  private wake: (() => void) | null = null;
  private reconnecting = false;
  private reconnectAttempts = 0;
  private reconnectAbort: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reopeningMic = false;
  private micReopenAttempted = false;
  private unansweredSpeechMs = 0;
  private firstUnansweredSpeechAt: number | null = null;
  private lastSpeechAt: number | null = null;
  private terminalNotified = false;

  private readonly platform: LiveDictationPlatform;
  /** Told about every change; it publishes only while this is the dictation running now. */
  private readonly onChange: (connection: LiveConnection) => void;
  private readonly freshConnect: (signal: AbortSignal) => Promise<ConnectedSocket>;
  private readonly onSpeechActivity: () => void;
  private readonly onTerminalLoss: (connection: LiveConnection, hasTranscript: boolean, reason: string) => void;

  constructor(
    platform: LiveDictationPlatform,
    onChange: (connection: LiveConnection) => void,
    freshConnect: (signal: AbortSignal) => Promise<ConnectedSocket>,
    onSpeechActivity: () => void,
    onTerminalLoss: (connection: LiveConnection, hasTranscript: boolean, reason: string) => void,
  ) {
    this.platform = platform;
    this.context = platform.readContext?.() ?? "";
    this.contextKeyterms = platform.readKeyterms?.() ?? [];
    this.onChange = onChange;
    this.freshConnect = freshConnect;
    this.onSpeechActivity = onSpeechActivity;
    this.onTerminalLoss = onTerminalLoss;
  }

  now(): number {
    return this.platform.now?.() ?? Date.now();
  }

  /** `connect` resolves with an open socket: one opened ahead, or a new key's. */
  async open(connect: Promise<ConnectedSocket>, signal: AbortSignal): Promise<void> {
    const abort = () => this.close();
    signal.addEventListener("abort", abort, { once: true });
    // A connection that fails must not leave the microphone open, nor go unhandled while it opens.
    connect.catch(() => {});
    try {
      // The microphone first and on its own: it hears from now on, while the key is minted and the
      // socket opens, and what it hears waits in `pending`.
      this.microphone = await this.platform.openMicrophone(
        (samples, sampleRate) => this.hear(samples, sampleRate),
        { onEnded: (reason) => this.handleMicrophoneEnded(reason) },
      );
      if (this.closed) {
        this.microphone.stop();
        throw this.platform.connectionFailed("Dictation was cancelled.");
      }
      let connected = await connect;
      if (this.closed) {
        try {
          connected.socket.close();
        } catch {}
        throw this.platform.connectionFailed("Dictation was cancelled.");
      }
      // A warm socket can close while the microphone is opening; replace it rather than binding to a dead one.
      if (connected.socket.readyState !== 1) {
        try {
          connected.socket.close();
        } catch {}
        connected = await this.freshConnect(signal);
        if (this.closed) {
          try {
            connected.socket.close();
          } catch {}
          throw this.platform.connectionFailed("Dictation was cancelled.");
        }
      }
      this.attachSocket(connected);
      // What was said while connecting goes up first, in one piece.
      this.send(true);
    } catch (error) {
      this.close();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  private attachSocket({ socket, key }: ConnectedSocket): void {
    this.generation += 1;
    this.syntheticItem = 0;
    this.socket = socket;
    this.firstAudio = true;
    this.provider = key.provider ?? "openai";
    this.keyterms =
      this.provider === "elevenlabs"
        ? mergeElevenLabsKeyterms(this.contextKeyterms, key.keyterms ?? [])
        : (key.keyterms ?? []);
    this.unansweredSpeechMs = 0;
    this.firstUnansweredSpeechAt = null;
    this.lastSpeechAt = null;
    this.uncommittedSamples = 0;
    this.turnHadSpeech = false;
    this.turnSpeechMs = 0;
    this.quietAudioMs = 0;
    this.pauseCommitted = false;
    this.unacknowledgedPauseCommits = 0;
    const label = providerLabel(this.provider);
    socket.onopen = null;
    socket.onerror = () => {
      if (this.socket === socket) this.handleSocketLoss(`The connection to ${label} failed.`);
    };
    socket.onclose = () => {
      if (this.socket === socket) this.handleSocketLoss(`The connection to ${label} closed.`);
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) this.receive(event.data);
    };
    if (this.provider === "elevenlabs" && this.keyterms.length > 0 && socket.readyState === 1) {
      try {
        socket.send(JSON.stringify({ message_type: "update_keyterms", keyterms: this.keyterms }));
      } catch {}
    }
  }

  private detachSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = socket.onerror = socket.onclose = socket.onmessage = null;
    try {
      socket.close();
    } catch {}
  }

  /** 0…1, the microphone's level, from the audio it captured last. */
  level(): number {
    if (this.closed || !this.listening) return 0;
    if (this.lastHeardAt === 0 || this.now() - this.lastHeardAt > LEVEL_STALE_MS) return 0;
    return this.lastLevel;
  }

  /** Stops taking audio; what was taken still goes up. */
  mute(): void {
    this.listening = false;
  }

  private hear(samples: ArrayLike<number>, sampleRate: number): void {
    if (this.closed || !this.listening) return;
    const pcm = this.resample(samples, sampleRate);
    if (pcm.length === 0) return;
    const ts = this.now();
    this.lastHeardAt = ts;
    const chunkLevel = peakLevel(pcm);
    this.lastLevel = chunkLevel;
    this.heardSamples += pcm.length;
    this.pending.push(pcm);
    this.pendingSamples += pcm.length;
    // Connecting can take long; keep the latest audio, not all of it.
    while (this.pendingSamples > MAX_BACKLOG_SAMPLES && this.pending.length > 1) {
      this.pendingSamples -= this.pending.shift()!.length;
    }
    const chunkMs = (pcm.length / LIVE_SAMPLE_RATE) * 1000;
    if (chunkLevel >= LIVE_SPEECH_LEVEL) {
      this.onSpeechActivity();
      this.lastSpeechAt = ts;
      this.turnHadSpeech = true;
      this.turnSpeechMs += chunkMs;
      this.quietAudioMs = 0;
      if (this.socket?.readyState === 1 && !this.reconnecting && !this.committed) {
        this.firstUnansweredSpeechAt ??= ts;
        this.unansweredSpeechMs += chunkMs;
        if (
          this.unansweredSpeechMs >= LIVE_STALL_SPEECH_MS &&
          ts - this.firstUnansweredSpeechAt >= LIVE_STALL_TIMEOUT_MS
        ) {
          this.handleSocketLoss(`${providerLabel(this.provider)} stopped responding.`);
          return;
        }
      }
    } else {
      this.quietAudioMs += chunkMs;
      if (
        this.lastSpeechAt !== null &&
        ts - this.lastSpeechAt >= STALL_QUIET_RESET_MS &&
        this.unansweredSpeechMs < LIVE_STALL_SPEECH_MS
      ) {
        this.unansweredSpeechMs = 0;
        this.firstUnansweredSpeechAt = null;
      }
    }
    this.send(false);
    // Commit an accumulated turn during a natural quiet pause so uncommitted items stay short.
    // ElevenLabs runs with server VAD (commit_strategy=vad), so only OpenAI needs manual pause commits.
    if (
      this.provider === "openai" &&
      this.turnHadSpeech &&
      this.quietAudioMs >= LIVE_PAUSE_COMMIT_SILENCE_MS &&
      this.socket?.readyState === 1 &&
      !this.reconnecting &&
      !this.committed &&
      ((this.uncommittedSamples + this.pendingSamples) / LIVE_SAMPLE_RATE) * 1000 >= LIVE_PAUSE_COMMIT_MIN_AUDIO_MS
    ) {
      this.send(true);
      if (this.socket?.readyState === 1 && this.uncommittedSamples > 0 && this.sendCommit()) {
        this.uncommittedSamples = 0;
        this.turnHadSpeech = false;
        this.turnSpeechMs = 0;
        this.quietAudioMs = 0;
        this.pauseCommitted = true;
        this.unacknowledgedPauseCommits += 1;
        this.sentAudio = [];
        this.sentAudioSamples = 0;
      }
    }
  }

  /** Sends what waits, once there is a piece's worth (or everything, when `all`). */
  private send(all: boolean): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1 || this.closed || this.committed) return;
    if (this.pendingSamples === 0 || (!all && this.pendingSamples < SEND_SAMPLES)) return;
    const pcm = new Int16Array(this.pendingSamples);
    let offset = 0;
    for (const piece of this.pending) {
      pcm.set(piece, offset);
      offset += piece.length;
    }
    this.pending = [];
    this.pendingSamples = 0;
    try {
      const payload =
        this.provider === "elevenlabs"
          ? {
              message_type: "input_audio_chunk",
              ...(this.firstAudio && this.context ? { previous_text: this.context } : {}),
              audio_base_64: pcmToBase64(pcm),
              commit: false,
              sample_rate: LIVE_SAMPLE_RATE,
            }
          : { type: "input_audio_buffer.append", audio: pcmToBase64(pcm) };
      socket.send(JSON.stringify(payload));
      this.firstAudio = false;
    } catch {
      this.pending.unshift(pcm);
      this.pendingSamples += pcm.length;
      this.handleSocketLoss(`The connection to ${providerLabel(this.provider)} closed.`);
      return;
    }
    this.sentAudio.push({ pcm, at: this.now() });
    this.sentAudioSamples += pcm.length;
    this.uncommittedSamples += pcm.length;
    this.pauseCommitted = false;
    while (this.sentAudioSamples > MAX_REPLAY_SAMPLES && this.sentAudio.length > 1) {
      this.sentAudioSamples -= this.sentAudio.shift()!.pcm.length;
    }
  }

  private sendCommit(): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return false;
    try {
      const payload =
        this.provider === "elevenlabs"
          ? { message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: LIVE_SAMPLE_RATE }
          : { type: "input_audio_buffer.commit" };
      socket.send(JSON.stringify(payload));
      return true;
    } catch {
      this.handleSocketLoss(`The connection to ${providerLabel(this.provider)} closed.`);
      return false;
    }
  }

  private hasTranscript(): boolean {
    return liveDictationText(this.snapshot()).length > 0;
  }

  private shouldSkipElevenLabsStopCommit(): boolean {
    if (this.provider !== "elevenlabs") return false;
    const activeOpenItem = this.items.get(this.itemKey(undefined));
    const hasOpenPartial = Boolean(
      activeOpenItem && activeOpenItem.final === null && activeOpenItem.pieces.length > 0,
    );
    if (hasOpenPartial) return false;
    if (this.uncommittedSamples === 0) return true;
    // After VAD already committed speech, trailing silence or a brief click/tap before Stop
    // must not force an empty commit — Scribe v3 hallucinates "응." / "음." / "아." on it.
    return this.hasTranscript() && this.turnSpeechMs < ELEVENLABS_STOP_COMMIT_MIN_SPEECH_MS;
  }

  private replayUnacknowledged(): void {
    if (this.sentAudio.length === 0) return;
    const replay = this.sentAudio.map((entry) => entry.pcm);
    this.pending = [...replay, ...this.pending];
    this.pendingSamples += this.sentAudioSamples;
    this.sentAudio = [];
    this.sentAudioSamples = 0;
    while (this.pendingSamples > MAX_BACKLOG_SAMPLES && this.pending.length > 1) {
      this.pendingSamples -= this.pending.shift()!.length;
    }
  }

  private handleSocketLoss(reason: string, fatal = false): void {
    if (this.closed) return;
    this.detachSocket();
    if (this.committed) {
      this.failure = this.failure ?? reason;
      this.notify();
      return;
    }
    if (this.reconnecting) return;
    this.replayUnacknowledged();
    this.failure = reason;
    this.unansweredSpeechMs = 0;
    this.firstUnansweredSpeechAt = null;
    this.lastSpeechAt = null;

    if (fatal || !this.listening || this.reconnectAttempts >= LIVE_MAX_RECONNECT_ATTEMPTS) {
      this.notify();
      if (!this.finishing && !this.terminalNotified) {
        this.terminalNotified = true;
        this.onTerminalLoss(this, this.hasTranscript(), reason);
      }
      return;
    }

    this.reconnecting = true;
    const delay = LIVE_RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempts, LIVE_RECONNECT_DELAYS_MS.length - 1)]!;
    this.reconnectAttempts += 1;
    const abort = new AbortController();
    this.reconnectAbort = abort;
    const attempt = async () => {
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          const done = () => {
            this.reconnectTimer = null;
            abort.signal.removeEventListener("abort", done);
            resolve();
          };
          this.reconnectTimer = setTimeout(done, delay);
          abort.signal.addEventListener("abort", done, { once: true });
        });
      }
      if (this.closed || abort.signal.aborted) return;
      const connected = await this.freshConnect(abort.signal);
      if (this.closed || abort.signal.aborted) {
        try {
          connected.socket.close();
        } catch {}
        return;
      }
      this.reconnecting = false;
      this.reconnectAbort = null;
      this.attachSocket(connected);
      if (this.finishing && !this.committed) {
        this.send(true);
        if (this.socket?.readyState === 1) {
          this.committed = true;
          if (this.shouldSkipElevenLabsStopCommit()) {
            this.settledAfterCommit = true;
          } else {
            this.uncommittedSamples = 0;
            this.sendCommit();
          }
        }
      } else {
        this.send(true);
      }
      this.notify();
    };
    void attempt().catch((error: unknown) => {
      if (this.reconnectAbort === abort) {
        this.reconnecting = false;
        this.reconnectAbort = null;
      }
      if (this.closed || abort.signal.aborted) return;
      const message = error instanceof Error && error.message.trim() ? error.message : reason;
      const retryable = this.platform.isRetryableError ? this.platform.isRetryableError(error) : true;
      this.handleSocketLoss(message, !retryable);
    });
  }

  private handleMicrophoneEnded(reason?: string): void {
    if (this.closed || !this.listening || this.finishing || this.reopeningMic) return;
    const message = reason ?? "The microphone was disconnected.";
    if (this.micReopenAttempted) {
      this.failure = message;
      if (!this.terminalNotified) {
        this.terminalNotified = true;
        this.onTerminalLoss(this, this.hasTranscript(), message);
      }
      return;
    }
    this.micReopenAttempted = true;
    this.reopeningMic = true;
    try {
      this.microphone?.stop();
    } catch {}
    this.microphone = null;
    void this.platform
      .openMicrophone(
        (samples, sampleRate) => this.hear(samples, sampleRate),
        { onEnded: (nextReason) => this.handleMicrophoneEnded(nextReason) },
      )
      .then(
        (mic) => {
          this.reopeningMic = false;
          if (this.closed || !this.listening) {
            try {
              mic.stop();
            } catch {}
            return;
          }
          this.microphone = mic;
        },
        () => {
          this.reopeningMic = false;
          if (this.closed || this.finishing) return;
          this.failure = message;
          if (!this.terminalNotified) {
            this.terminalNotified = true;
            this.onTerminalLoss(this, this.hasTranscript(), message);
          }
        },
      );
  }

  /** Stops listening and waits for the final text of everything heard. */
  async finish(signal: AbortSignal): Promise<string> {
    this.finishing = true;
    this.mute();
    this.microphone?.stop();
    this.microphone = null;
    if (!this.committed && this.socket?.readyState === 1) {
      this.send(true);
      if (this.socket?.readyState === 1) {
        this.committed = true;
        if ((this.pauseCommitted && this.uncommittedSamples === 0) || this.shouldSkipElevenLabsStopCommit()) {
          // Everything was already committed on a natural pause or VAD segment.
          this.settledAfterCommit = true;
        } else {
          this.uncommittedSamples = 0;
          this.sendCommit();
        }
      }
    }
    const deadline = this.now() + LIVE_FINISH_TIMEOUT_MS;
    const onAbort = () => this.wake?.();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      while (
        !this.closed &&
        !signal.aborted &&
        !this.settled() &&
        (this.reconnecting || this.socket?.readyState === 1) &&
        this.now() < deadline
      ) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.max(0, deadline - this.now()));
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        this.wake = null;
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    const text = liveDictationText(this.snapshot());
    // A microphone that handed over nothing leaves OpenAI an empty buffer; its error would blame OpenAI.
    if (text.length === 0 && this.heardSamples === 0) throw this.platform.connectionFailed(NO_SOUND);
    if (text.length === 0 && this.failure) throw this.platform.connectionFailed(this.failure);
    return text;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.reconnecting = false;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.reconnectAbort?.abort();
    this.reconnectAbort = null;
    this.pending = [];
    this.pendingSamples = 0;
    this.sentAudio = [];
    this.sentAudioSamples = 0;
    this.detachSocket();
    try {
      this.microphone?.stop();
    } catch {}
    this.microphone = null;
    this.wake?.();
  }

  snapshot(): LiveDictationSnapshot {
    return {
      active: !this.closed,
      items: [...this.items.values()].map((item) => ({ pieces: item.pieces, final: item.final })),
    };
  }

  private settled(): boolean {
    // Everything heard has its final text, and the commit has answered (an empty buffer answers
    // with an error, which also ends the wait).
    if (!this.settledAfterCommit || this.unacknowledgedPauseCommits > 0) return false;
    if (this.lastCommittedKey) {
      const committedItem = this.items.get(this.lastCommittedKey);
      if (committedItem && committedItem.final === null) return false;
    }
    const prefix = `${this.generation}:`;
    for (const [key, item] of this.items.entries()) {
      if (key.startsWith(prefix) && item.final === null) return false;
    }
    return true;
  }

  private itemKey(rawId: unknown): string {
    const id = typeof rawId === "string" && rawId.length > 0 ? rawId : `anon:${this.syntheticItem}`;
    return `${this.generation}:${id}`;
  }

  private item(key: string): Item {
    let item = this.items.get(key);
    if (!item) {
      item = { pieces: [], final: null };
      this.items.set(key, item);
    }
    return item;
  }

  private noteServerProgress(): void {
    this.reconnectAttempts = 0;
    this.unansweredSpeechMs = 0;
    this.firstUnansweredSpeechAt = null;
    this.lastSpeechAt = null;
    const cutoff = this.now() - REPLAY_OVERLAP_MS;
    while (this.sentAudio.length > 0 && this.sentAudio[0]!.at < cutoff) {
      this.sentAudioSamples -= this.sentAudio.shift()!.pcm.length;
    }
  }

  private receive(data: unknown): void {
    if (typeof data !== "string") return;
    if (this.provider === "elevenlabs") {
      this.receiveElevenLabs(data);
      return;
    }
    let event: {
      readonly type?: unknown;
      readonly item_id?: unknown;
      readonly delta?: unknown;
      readonly transcript?: unknown;
      readonly error?: { readonly message?: unknown; readonly code?: unknown };
    };
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    const key = this.itemKey(event.item_id);
    const hasExplicitId = typeof event.item_id === "string" && event.item_id.length > 0;
    switch (event.type) {
      case "input_audio_buffer.committed":
        this.noteServerProgress();
        this.item(key);
        if (this.unacknowledgedPauseCommits > 0) {
          this.unacknowledgedPauseCommits -= 1;
        } else if (this.committed) {
          this.lastCommittedKey = key;
        }
        break;
      case "conversation.item.input_audio_transcription.delta":
        this.noteServerProgress();
        if (typeof event.delta === "string" && event.delta.length > 0) {
          this.item(key).pieces.push({ text: event.delta, at: this.now() });
        }
        break;
      case "conversation.item.input_audio_transcription.completed": {
        this.noteServerProgress();
        const target = this.item(key);
        const transcript = typeof event.transcript === "string" ? event.transcript : "";
        // Never wipe words already shown on screen if OpenAI sends an empty final transcript.
        target.final =
          transcript.trim().length > 0 ? transcript : target.pieces.map((piece) => piece.text).join("");
        if (!hasExplicitId) this.syntheticItem += 1;
        if (this.committed && (!this.lastCommittedKey || this.lastCommittedKey === key)) {
          this.settledAfterCommit = true;
        }
        break;
      }
      case "conversation.item.input_audio_transcription.failed": {
        this.noteServerProgress();
        const target = this.item(key);
        target.final = target.pieces.map((piece) => piece.text).join("");
        if (!hasExplicitId) this.syntheticItem += 1;
        if (this.committed && (!this.lastCommittedKey || this.lastCommittedKey === key)) {
          this.settledAfterCommit = true;
        }
        break;
      }
      case "error": {
        const code = typeof event.error?.code === "string" ? event.error.code : "";
        const message =
          code === "input_audio_buffer_commit_empty"
            ? NO_SOUND
            : typeof event.error?.message === "string"
              ? `OpenAI stopped the dictation: ${event.error.message}`
              : (this.failure ?? "OpenAI stopped the dictation.");
        this.failure = message;
        // A commit with nothing in the buffer answers with an error: nothing more is coming.
        if (this.committed) {
          this.settledAfterCommit = true;
          break;
        }
        // Mid-recording error: recover with a fresh connection unless the error is permanent.
        if (code !== "input_audio_buffer_commit_empty") {
          this.handleSocketLoss(message, FATAL_SERVER_ERROR_CODES.has(code));
          return;
        }
        break;
      }
      default:
        return;
    }
    this.notify();
  }

  private receiveElevenLabs(data: string): void {
    let event: {
      readonly message_type?: unknown;
      readonly text?: unknown;
      readonly error?: unknown;
    };
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    const type = typeof event.message_type === "string" ? event.message_type : "";
    const key = this.itemKey(undefined);
    switch (type) {
      case "session_started":
      case "keyterms_updated":
      case "keyterms_update_rejected":
        this.noteServerProgress();
        return;
      case "partial_transcript":
        this.noteServerProgress();
        if (typeof event.text === "string") {
          if (event.text.trim().length > 0) {
            const target = this.item(key);
            target.pieces = applyPartialPieces(target.pieces, event.text, this.now());
          } else {
            const existing = this.items.get(key);
            if (existing && existing.final === null) {
              this.items.delete(key);
            }
          }
        }
        break;
      case "committed_transcript":
      case "committed_transcript_with_timestamps": {
        this.noteServerProgress();
        const transcript = typeof event.text === "string" ? event.text : "";
        const existing = this.items.get(key);
        if (transcript.trim().length > 0) {
          const target = this.item(key);
          target.final = transcript;
          this.syntheticItem += 1;
        } else if (existing && existing.final === null) {
          // An empty committed transcript means the uncommitted segment had no real speech
          // (e.g. a retracted silence hallucination); drop the stale partial instead of keeping it.
          this.items.delete(key);
        }
        this.uncommittedSamples = 0;
        this.turnHadSpeech = false;
        this.turnSpeechMs = 0;
        if (this.committed) this.settledAfterCommit = true;
        break;
      }
      case "insufficient_audio_activity":
      case "commit_throttled": {
        this.noteServerProgress();
        const existing = this.items.get(key);
        if (existing && existing.final === null) {
          if (type === "insufficient_audio_activity" && !this.turnHadSpeech) {
            this.items.delete(key);
          } else {
            existing.final = existing.pieces.map((piece) => piece.text).join("");
            this.syntheticItem += 1;
          }
        }
        this.uncommittedSamples = 0;
        this.turnHadSpeech = false;
        this.turnSpeechMs = 0;
        if (this.committed) this.settledAfterCommit = true;
        break;
      }
      default: {
        if (!type.includes("error") && !type.includes("exceeded") && !type.includes("unaccepted") && !type.includes("invalid")) {
          return;
        }
        const detail = typeof event.error === "string" && event.error.trim() ? event.error.trim() : type;
        const message = `ElevenLabs stopped the dictation: ${detail}`;
        this.failure = message;
        if (this.committed) {
          this.settledAfterCommit = true;
          break;
        }
        this.handleSocketLoss(message, FATAL_SERVER_ERROR_CODES.has(type));
        return;
      }
    }
    this.notify();
  }

  private notify(): void {
    this.onChange(this);
    this.wake?.();
  }
}

export type LiveRecorderStatus = {
  readonly isFinished: boolean;
  readonly hasError: boolean;
  readonly error: string | null;
  readonly url: string | null;
};

/**
 * The recorder and transcriber T3's controller takes, both driving one live connection.
 * `deleteRecording` belongs in the controller's dependencies: the controller calls it with
 * every recording it owned once a dictation is over, which is when the connection closes.
 */
export function createLiveDictation(
  platform: LiveDictationPlatform,
  onRecorderStatus: (status: LiveRecorderStatus) => void,
  /** Told the final text of each dictation, before the controller puts it in the draft. */
  onDictated?: (text: string) => void,
) {
  let connection: LiveConnection | null = null;
  let serial = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;
  let idleLimitMs = 0;
  let recordingStartedAt: number | null = null;
  let spokenLanguage = "ko";
  const now = () => platform.now?.() ?? Date.now();
  // A connection opened ahead, open or still opening, and the timer that closes it unused.
  let warmSocket: {
    readonly socket: Promise<ConnectedSocket>;
    readonly abort: AbortController;
    readonly at: number;
    readonly timer: ReturnType<typeof setTimeout>;
    claimed: boolean;
  } | null = null;
  const dropWarm = () => {
    const warm = warmSocket;
    warmSocket = null;
    if (!warm) return;
    clearTimeout(warm.timer);
    if (warm.claimed) return;
    warm.abort.abort();
    warm.socket.then(
      ({ socket }) => {
        try {
          socket.close();
        } catch {}
      },
      () => {},
    );
  };
  const fresh = (signal: AbortSignal): Promise<ConnectedSocket> =>
    platform.mint(signal).then((key) => connectLiveSocket(platform, key, signal));
  // The connection opened ahead, if it is young enough and still open; otherwise a new key's.
  const connect = (signal: AbortSignal): Promise<ConnectedSocket> => {
    const warm = warmSocket;
    if (!warm || now() - warm.at >= LIVE_SOCKET_HOLD_MS) {
      dropWarm();
      return fresh(signal);
    }
    warm.claimed = true;
    warmSocket = null;
    clearTimeout(warm.timer);
    return warm.socket.then(
      (connected) => (connected.socket.readyState === 1 ? connected : fresh(signal)),
      () => fresh(signal),
    );
  };

  const clearTimers = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    if (maxTimer !== null) clearTimeout(maxTimer);
    idleTimer = null;
    maxTimer = null;
    idleLimitMs = 0;
  };
  const armIdleTimer = () => {
    if (idleLimitMs <= 0 || recordingStartedAt === null) return;
    if (idleTimer !== null) clearTimeout(idleTimer);
    const uri = recorder.uri;
    idleTimer = setTimeout(
      () => onRecorderStatus({ isFinished: true, hasError: false, error: null, url: uri }),
      idleLimitMs,
    );
  };
  const level = () => (recordingStartedAt === null ? 0 : (connection?.level() ?? 0));
  const end = () => {
    clearTimers();
    recordingStartedAt = null;
    connection?.close();
    connection = null;
    publish(EMPTY);
  };

  const recorder = {
    uri: null as string | null,
    async prepareToRecordAsync(): Promise<void> {
      if (!connection) throw platform.connectionFailed("Dictation is not connected.");
    },
    record({ forDuration }: { readonly forDuration: number }): void {
      const live = connection;
      if (!live) throw platform.connectionFailed("Dictation is not connected.");
      recordingStartedAt = live.now();
      const uri = recorder.uri;
      // Active speech is never cut off at T3's 5-minute file limit: `forDuration` acts as a
      // forgotten-mic silence timeout (reset whenever speech is heard), with a 30-minute ceiling.
      idleLimitMs = forDuration * 1000;
      armIdleTimer();
      maxTimer = setTimeout(
        () => onRecorderStatus({ isFinished: true, hasError: false, error: null, url: uri }),
        Math.max(idleLimitMs, LIVE_MAX_DURATION_MS),
      );
    },
    async stop(): Promise<void> {
      clearTimers();
      connection?.mute();
    },
    /** The phone's waveform and clock read this, as they read expo-audio's recorder. */
    getStatus(): { readonly isRecording: boolean; readonly metering: number; readonly durationMillis: number } {
      const live = connection;
      const recording = live !== null && recordingStartedAt !== null;
      const heard = level();
      return {
        isRecording: recording,
        // expo-audio reports decibels; the capture reports 0…1.
        metering: heard > 0 ? 20 * Math.log10(heard) : -160,
        durationMillis: recording ? live.now() - recordingStartedAt! : 0,
      };
    },
    /** 0…1, for a waveform drawn from levels directly (the desktop). */
    level(): number {
      return level();
    },
    release(): void {
      dropWarm();
      end();
    },
  };

  const transcriber = {
    async prepare({ signal }: { readonly signal: AbortSignal }) {
      end();
      const live = new LiveConnection(
        platform,
        (changed) => {
          if (connection === changed) publish(changed.snapshot());
        },
        fresh,
        () => {
          if (connection === live) armIdleTimer();
        },
        (failed, hasTranscript, reason) => {
          if (connection !== failed || recordingStartedAt === null) return;
          clearTimers();
          const uri = recorder.uri;
          if (hasTranscript) {
            // Preserve everything already heard instead of discarding it on a fatal drop.
            onRecorderStatus({ isFinished: true, hasError: false, error: null, url: uri });
          } else {
            onRecorderStatus({ isFinished: false, hasError: true, error: reason, url: uri });
          }
        },
      );
      connection = live;
      // Named now, not when recording starts: the controller releases whatever uri the recorder
      // holds when it gives up, so a failure between here and recording still closes this.
      serial += 1;
      recorder.uri = `live:${serial}`;
      publish(live.snapshot());
      try {
        await live.open(connect(signal), signal);
      } catch (error) {
        if (connection === live) end();
        throw error;
      }
      return {
        // Known once the text exists: English needs a word boundary, Korean does not.
        get locale(): string {
          return spokenLanguage;
        },
        transcribe: async (_uri: string, options: { readonly signal: AbortSignal }): Promise<string> => {
          const text = await live.finish(options.signal);
          spokenLanguage = /[가-힣]/.test(text) ? "ko" : "en";
          onDictated?.(text);
          return text;
        },
      };
    },
  };

  return {
    recorder,
    transcriber,
    /**
     * Mints the Mac's key and opens the connection before dictation asks for it: when a composer
     * opens or takes focus, and when the microphone is pressed (overlapping the permission check).
     * The microphone's first words then go up at once instead of 1.4–1.9 s later. A connection not
     * used within LIVE_SOCKET_HOLD_MS is closed; one that closes on its own is forgotten.
     */
    warm(): void {
      if (connection !== null) return;
      if (warmSocket && now() - warmSocket.at < LIVE_SOCKET_HOLD_MS) return;
      dropWarm();
      const abort = new AbortController();
      const socket = platform
        .mint(abort.signal)
        .then((key) => connectLiveSocket(platform, key, abort.signal));
      const entry = {
        socket,
        abort,
        at: now(),
        timer: setTimeout(() => entry === warmSocket && dropWarm(), LIVE_SOCKET_HOLD_MS),
        claimed: false,
      };
      warmSocket = entry;
      const forget = () => {
        if (warmSocket !== entry) return;
        clearTimeout(entry.timer);
        warmSocket = null;
      };
      socket.then(({ socket: opened }) => {
        if (entry.claimed) return;
        if (warmSocket !== entry) {
          try {
            opened.close();
          } catch {}
          return;
        }
        if (opened.readyState !== 1) {
          forget();
          return;
        }
        opened.onclose = forget;
        opened.onerror = forget;
        opened.onmessage = (event) => {
          if (typeof event.data !== "string") return;
          try {
            const parsed = JSON.parse(event.data) as { readonly type?: unknown; readonly message_type?: unknown };
            if (
              parsed.type === "error" ||
              (typeof parsed.message_type === "string" && /error|exceeded|unaccepted|invalid/i.test(parsed.message_type))
            ) {
              dropWarm();
            }
          } catch {}
        };
      }, forget);
    },
    /** Drops any pre-opened connection (e.g. after sleep, backgrounding, or a network change). */
    invalidateWarm(): void {
      dropWarm();
    },
    /** For the controller's `deleteRecording`: the dictation is over, close everything. */
    deleteRecording(uri: string): void {
      if (uri === recorder.uri) end();
    },
  };
}

/**
 * What one composer dictated, held until its draft goes out: then the dictated texts the person
 * changed and what was sent, for the Mac to keep the words they fixed (harness/t3-integration
 * src/voice/vocabulary.mjs). A draft that goes out with every dictated text as it was, or a draft
 * emptied after nothing was dictated, reports nothing. Sending is seen as the draft becoming empty.
 */
export function createDictationEdits() {
  let heard: string[] = [];
  let last = "";
  return {
    dictated(text: string): void {
      const trimmed = text.trim();
      if (trimmed !== "") heard.push(trimmed);
    },
    /** The draft as it is now; when it empties, what to report, if anything. */
    draft(text: string): { readonly heard: ReadonlyArray<string>; readonly sent: string } | null {
      if (text.trim() !== "") {
        last = text;
        return null;
      }
      const sent = last;
      const dictated = heard;
      heard = [];
      last = "";
      if (dictated.length === 0 || sent.trim() === "") return null;
      const changed = dictated.filter((entry) => !sent.includes(entry));
      return changed.length > 0 ? { heard: changed, sent } : null;
    },
    reset(): void {
      heard = [];
      last = "";
    },
  };
}

/**
 * Marks a draft that holds dictated text: an invisible mark in front, once
 * (@t3tools/contracts RUBATO_VOICE_MARK). The model reads it as "[voice]" and interprets a misheard
 * word; a person sees the message with a light underline (user, 2026-11-24).
 */
export function withRubatoVoiceMark(draft: {
  readonly text: string;
  readonly selection: { readonly start: number; readonly end: number };
}): { readonly text: string; readonly selection: { readonly start: number; readonly end: number } } {
  if (draft.text.startsWith(RUBATO_VOICE_MARK)) return draft;
  const shift = RUBATO_VOICE_MARK.length;
  return {
    text: RUBATO_VOICE_MARK + draft.text,
    selection: { start: draft.selection.start + shift, end: draft.selection.end + shift },
  };
}
