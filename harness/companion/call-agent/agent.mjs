// The LiveKit worker for companion calls. LiveKit hears the caller, decides when a turn ends and
// plays the companion's voice; the companion's own session decides every word through its call
// bridge. Nothing here composes speech, so the call cannot sound like anyone but the companion.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream, TransformStream } from 'node:stream/web';
import { fileURLToPath } from 'node:url';
import { AgentSessionEventTypes, AudioByteStream, ServerOptions, cli, defineAgent, inference, llm, log, stt, voice } from '@livekit/agents';
import * as elevenlabs from '@livekit/agents-plugin-elevenlabs';
import * as fishaudio from '@livekit/agents-plugin-fishaudio';
import * as openai from '@livekit/agents-plugin-openai';
import { WebSocket } from 'ws';
import { resolveAiGatewayUrl, resolveVoiceDeviceId } from '../../t3-integration/src/voice/gateway.mjs';
import { ELEVENLABS_LIVE_MODEL, LIVE_SECRET_TTL_SECONDS, LIVE_TRANSCRIPTION_MODEL, mintLiveTranscription } from '../../t3-integration/src/voice/live.mjs';
import { createBridge, createSpeechBetween, cutFrom } from './bridge.mjs';
import { readElevenLabsKey, readLiveKitCloud, readOpenAiKey, readSttProvider, readVoiceLanguages, resolveCompanion, voiceChoices } from './companion.mjs';
import { CUE_SAMPLE_RATE, createCues, cuePcm } from './cues.mjs';
import { AGENT_NAME } from './livekit.mjs';
import { MACOS_STT_MODEL, MacOsStt, findMacOsSttBinary, resolveMacOsLocale } from './macos-stt.mjs';
import { GatewayOpenAiStt } from './openai-gateway-stt.mjs';

export function turnDetectorOptions(env = process.env) {
  const personal = readLiveKitCloud(env);
  if (personal) return { version: 'v1', ...personal, localFallback: true };
  const gateway = resolveAiGatewayUrl(env);
  if (!gateway) return { version: 'v1-mini' };
  return {
    version: 'v1', baseURL: `${gateway}/v1/call/turn-detector`,
    apiKey: `rubato-device:${resolveVoiceDeviceId(env)}`, apiSecret: 'rubato-gateway-proxy', localFallback: true,
  };
}

export function createTurnDetector(env = process.env) {
  // Unlike the Fish plugin, LiveKit's turn detector reads baseUrl, not baseURL.
  const { baseURL, ...options } = turnDetectorOptions(env);
  return new inference.TurnDetector({ ...options, baseUrl: baseURL });
}

/** Tells the call service (control.mjs) what was said and when the call ended; best effort. */
function reporter(callId) {
  const base = process.env.RUBATO_CALL_CONTROL;
  return (type, text) => {
    if (!base || !callId) return Promise.resolve();
    return fetch(`${base}/event`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId, type, text }) }).then(() => {}, () => {});
  };
}

/** Pulls bridge events until the first speakable sentence, or null when the turn ends without speech. */
async function waitForFirstSentence(events, { onEnd = () => {} } = {}) {
  for (;;) {
    const { value, done } = await events.next();
    if (done) return null;
    if (value.t === 'delta' && value.text.trim()) return value.text;
    if (value.t === 'timing') continue;
    if (value.t === 'done' || value.t === 'error') { onEnd(value); return null; }
  }
}

/** Sentences of a bridge reply as a text stream; `onSentence` hears each one as it goes out. */
export function sentences(events, { firstSentence = null, onSentence = () => {}, onFirst = () => {}, onEnd = () => {}, onCancel = () => {}, signal } = {}) {
  let pending = firstSentence;
  return new ReadableStream({
    async pull(stream) {
      try {
        if (pending !== null) {
          const text = pending; pending = null;
          onFirst(); onSentence(text); stream.enqueue(text); return;
        }
        for (;;) {
          const { value, done } = await events.next();
          if (done) { stream.close(); return; }
          if (value.t === 'delta' && value.text.trim()) {
            onFirst(); onSentence(value.text); stream.enqueue(value.text); return;
          }
          if (value.t === 'timing') continue;
          if (value.t === 'done' || value.t === 'error') { onEnd(value); stream.close(); return; }
        }
      } catch (error) {
        if (!signal?.aborted) log().error({ error: String(error) }, 'call bridge reply failed');
        stream.close();
      }
    },
    cancel: () => onCancel(),
  });
}
const CALL_HOME = process.env.RUBATO_CALL_HOME ?? path.join(os.homedir(), '.rubato', 'call');
const LATENCY_LOG = path.join(CALL_HOME, 'latency.jsonl');
/** Each pause the turn detector judged: how sure it was the person had finished, and what they had said. */
const TURN_END_LOG = path.join(CALL_HOME, 'turn-ends.jsonl');

function lastUserText(chatCtx) {
  for (let at = chatCtx.items.length - 1; at >= 0; at--) {
    const item = chatCtx.items[at];
    if (item.type === 'message' && item.role === 'user') return item.textContent?.trim() ?? '';
  }
  return '';
}

function record(entry, file = LATENCY_LOG) {
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 });
  } catch {}
}

/**
 * The session skips replying when it has no LLM, so the companion holds that slot. It is never
 * asked to chat: CompanionVoice.llmNode replaces the step that would call it.
 */
class CompanionSlot extends llm.LLM {
  label() { return 'rubato.companion'; }
  get model() { return 'companion-session'; }
  chat() { throw new Error('a companion answers through its call bridge, not chat()'); }
}

/** The engine this call speaks with: the one the caller picked, else the voice-reply setting. */
export function voiceEngine(companion, picked) {
  const choices = voiceChoices(companion);
  const choice = choices.find(item => item.id === picked) ?? choices[0];
  if (!choice.ready) throw new Error(choice.reason);
  if (choice.provider === 'elevenlabs')
    return { choice, tts: new elevenlabs.TTS({ apiKey: readElevenLabsKey(), model: choice.model, voiceId: choice.voiceId, language: 'ko' }) };
  return { choice, tts: new fishaudio.TTS({ apiKey: companion.fishKey, baseURL: companion.fishBaseURL, model: choice.model, voiceId: choice.voiceId,
    temperature: companion.voice.temperature, latencyMode: 'balanced' }) };
}

const ELEVENLABS_MAX_KEYTERMS = 50;
const ELEVENLABS_MAX_KEYTERM_CHARS = 20;

/** ElevenLabs realtime rejects keyterms longer than 20 chars or more than 50 entries. */
export function sanitizeElevenLabsKeyterms(keywords = []) {
  return [...new Set((keywords ?? [])
    .filter(word => typeof word === 'string')
    .map(word => word.trim())
    .filter(word => word.length > 0 && word.length <= ELEVENLABS_MAX_KEYTERM_CHARS))]
    .slice(0, ELEVENLABS_MAX_KEYTERMS);
}

/**
 * Enables Korean/English code-switching (`multilang_mode=true`) and silence hallucination filtering
 * (`filter_background_audio=true`) on ElevenLabs Scribe v3 Live WebSocket URLs.
 */
export function scribeV3LiveUrl(wsUrl) {
  const parsed = new URL(wsUrl);
  if (!parsed.searchParams.has('multilang_mode')) parsed.searchParams.set('multilang_mode', 'true');
  if (!parsed.searchParams.has('filter_background_audio')) parsed.searchParams.set('filter_background_audio', 'true');
  return parsed.toString();
}

/** Connects to ElevenLabs Scribe v3 Live with Rubato's multilingual and background-filter flags. */
export async function scribeV3LiveWsConnect(wsUrl, { headers, signal, timeoutMs = 10000 } = {}) {
  if (signal?.aborted) throw new Error('aborted');
  const ws = new WebSocket(scribeV3LiveUrl(wsUrl), { headers });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { reject(new Error('connect timeout')); ws.close(); }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      ws.off('open', onOpen);
      ws.off('error', onError);
      ws.off('close', onClose);
    };
    const onOpen = () => { cleanup(); resolve(); };
    const onError = error => { cleanup(); reject(error); };
    const onClose = code => { cleanup(); reject(new Error(`WebSocket returned ${code}`)); };
    // Closing a pending ws handshake emits 'error'. Let that listener clean up.
    const onAbort = () => { reject(new Error('aborted')); ws.close(); };
    ws.once('open', onOpen);
    ws.once('error', onError);
    ws.once('close', onClose);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  return ws;
}

// The plugin supplies an xi-api-key header. Single-use credentials instead belong in the URL,
// and every reconnect (including after a failed handshake) spends a new token.
function tokenConnector(first, mint, connect) {
  return async (wsUrl, { signal, timeoutMs } = {}) => {
    signal?.throwIfAborted();
    const token = first ?? await mint('elevenlabs');
    first = null;
    if (token.provider !== 'elevenlabs') throw new Error('Expected an ElevenLabs live token');
    const url = new URL(wsUrl);
    url.searchParams.set('token', token.clientSecret);
    return connect(url.toString(), { signal, timeoutMs });
  };
}

/** Prefer eligible personal keys, with LiveKit failover when both exist. Otherwise use live dictation's gateway. */
export async function transcriptionEngine(companion, { vad, env = process.env, wsConnect = scribeV3LiveWsConnect, fetchImpl,
  openAiBaseURL, macOsSttOptions } = {}) {
  const provider = readSttProvider(env);
  if (provider === 'macos') {
    const platform = macOsSttOptions?.platform ?? process.platform;
    if (platform !== 'darwin') {
      throw new Error('macOS on-device speech recognition is only supported on macOS');
    }
    const binary = macOsSttOptions?.binary ?? findMacOsSttBinary(env, { platform });
    if (!binary) {
      throw new Error('macOS speech helper binary not found (build harness/companion/call-agent/macos-stt or set RUBATO_MACOS_STT_BIN)');
    }
    const languages = readVoiceLanguages(env);
    const locale = macOsSttOptions?.locale ?? resolveMacOsLocale(languages, env);
    const macStt = new MacOsStt({
      env,
      platform,
      binary,
      locale,
      keywords: companion.keywords,
      ...(vad ? { vad } : {}),
      ...macOsSttOptions,
    });
    return { id: `macos:${MACOS_STT_MODEL}`, fallback: null, stt: macStt };
  }
  let elevenLabsKey = provider !== 'openai' && readElevenLabsKey(env);
  const openAiKey = provider !== 'elevenlabs' && readOpenAiKey(env);
  const openAiOptions = { model: LIVE_TRANSCRIPTION_MODEL, useRealtime: true, language: 'ko', keywords: companion.keywords,
    ...(openAiBaseURL ? { baseURL: openAiBaseURL } : {}) };
  let openAiStt = openAiKey ? new openai.STT({ ...openAiOptions, apiKey: openAiKey }) : null;
  let keyterms = sanitizeElevenLabsKeyterms(companion.keywords);
  if (!elevenLabsKey && !openAiKey) {
    const gatewayUrl = resolveAiGatewayUrl(env);
    if (!gatewayUrl) throw new Error('no ElevenLabs or OpenAI key for transcription and the AI gateway is disabled');
    const mint = (preferred, signal) => mintLiveTranscription({
      fetchImpl: signal ? (url, init) => (fetchImpl ?? fetch)(url, { ...init, signal: AbortSignal.any([signal, init.signal]) }) : fetchImpl,
      gatewayUrl, deviceId: resolveVoiceDeviceId(env), provider: preferred,
      supportedProviders: ['elevenlabs', 'openai'], languages: ['ko', 'en'], hints: keyterms,
    });
    const token = await mint(provider);
    if (token.provider === 'elevenlabs') {
      elevenLabsKey = 'single-use-token'; // required by the SDK, discarded by tokenConnector
      keyterms = sanitizeElevenLabsKeyterms(token.keyterms);
      wsConnect = tokenConnector(token, mint, wsConnect);
    } else {
      let first = token;
      const firstExpiresAt = token.expiresAt ?? Date.now() + LIVE_SECRET_TTL_SECONDS * 1000;
      openAiStt = new GatewayOpenAiStt({ ...openAiOptions, vad: vad ?? new inference.VAD() }, async signal => {
        const cached = first;
        first = null;
        const fresh = cached && firstExpiresAt > Date.now() ? cached : await mint('openai', signal);
        if (fresh.provider === 'elevenlabs') throw new Error('Expected an OpenAI live token');
        return fresh.clientSecret;
      });
    }
  }

  const elevenStt = elevenLabsKey
    ? new elevenlabs.STT({
      apiKey: elevenLabsKey,
      model: ELEVENLABS_LIVE_MODEL,
      commitStrategy: 'vad',
      ...(vad ? { vad } : {}),
      ...(keyterms.length ? { keyterms } : {}),
      httpSession: { wsConnect },
    })
    : null;

  if (elevenStt && openAiStt) {
    return {
      id: `elevenlabs:${ELEVENLABS_LIVE_MODEL}`,
      fallback: `openai:${LIVE_TRANSCRIPTION_MODEL}`,
      stt: new stt.FallbackAdapter({ sttInstances: [elevenStt, openAiStt], ...(vad ? { vad } : {}) }),
    };
  }
  if (elevenStt) return { id: `elevenlabs:${ELEVENLABS_LIVE_MODEL}`, fallback: null, stt: elevenStt };
  return { id: `openai:${LIVE_TRANSCRIPTION_MODEL}`, fallback: null, stt: openAiStt };
}

export class CompanionVoice extends voice.Agent {
  constructor({ companion, bridge, callId, timings, report, cues, onTurnStart = () => {} }) {
    super({ instructions: '' });
    this.companion = companion; this.bridge = bridge; this.callId = callId; this.timings = timings; this.report = report;
    this.cues = cues;
    this.onTurnStart = onTurnStart;
  }

  async llmNode(chatCtx) {
    const heard = lastUserText(chatCtx);
    const logger = log();
    logger.info({ heard }, 'turn to companion');
    if (!heard) return null;
    if (process.env.RUBATO_CALL_ECHO === "1") return new ReadableStream({ start(s) { s.enqueue(`${heard}라고 했지?`); s.close(); } });
    const turnId = randomUUID();
    const controller = new AbortController();
    const timing = { callId: this.callId, companion: this.companion.id, turnId, heard, turnAt: Date.now() };
    this.timings.current = timing;
    this.cues?.heard();
    this.onTurnStart();
    // The companion wrote its whole reply before it played; when the person cut in, its words read
    // back only as far as they were heard.
    const cut = cutFrom(chatCtx.items);
    if (cut) logger.info({ said: cut.said, heardSeconds: cut.heardSeconds }, 'cut in');
    const events = this.bridge.turn(heard, { turnId, signal: controller.signal, cut });
    const stream = sentences(events, { signal: controller.signal,
      onFirst: () => { timing.firstSentenceAt ??= Date.now(); },
      onSentence: text => void this.report('said', text),
      onEnd: value => {
        timing.endedAt = Date.now();
        timing.result = value.t === 'done' ? value.source : value.message;
        if (value.t === 'error') logger.warn({ heard, error: value.message }, 'companion bridge turn failed');
        else if (value.t === 'done' && !timing.firstSentenceAt && value.source === 'none') {
          logger.warn({ heard, source: value.source }, 'companion turn ended without speech');
        }
        this.cues?.turnEnded();
      },
      onCancel: () => { timing.cancelled = true; this.cues?.turnEnded(); controller.abort(); void this.bridge.cancel(turnId); } });
    return stream;
  }

  async ttsNode(text, modelSettings) {
    const speakable = this.companion.speakable;
    const spoken = text.pipeThrough(new TransformStream({
      transform(part, controller) { controller.enqueue(speakable(part)); },
    }));
    return voice.Agent.default.ttsNode(this, spoken, modelSettings);
  }
}

/**
 * Opens the call with the companion's own first words. The bridge refuses while the companion is
 * still busy (finishing the turn that placed the call, or anything else), so this asks again until
 * it is free, unless the person spoke first.
 *
 * Waits for the first speakable sentence before calling `session.say` so LiveKit's TTS idle
 * timeout cannot expire while the companion is still thinking (e.g. cold-starting an AGY ACP
 * turn), and aborts the opportunity request cleanly if the person speaks first.
 */
export async function speakFirst({ session, bridge, report, why, logger, stillFirst = () => true, signal, callSignal, retryMs = 500, tries = 40 }) {
  if (process.env.RUBATO_CALL_ECHO === '1') { session.say('여보세요?'); return; }
  for (let attempt = 0; attempt < tries; attempt++) {
    // Once the person has spoken, a late hello would answer nothing.
    if (signal?.aborted || callSignal?.aborted || !stillFirst()) return;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    callSignal?.addEventListener('abort', onAbort, { once: true });
    const answer = await bridge.opportunity(why, { signal: controller.signal }).catch(error => ({ error }));
    if (answer.events) {
      try {
        const first = await waitForFirstSentence(answer.events, {
          onEnd: value => {
            if (value.t === 'error') logger.warn({ error: value.message }, 'could not open the call');
          },
        });
        signal?.removeEventListener('abort', onAbort);
        if (!first || controller.signal.aborted || callSignal?.aborted || !stillFirst()) {
          callSignal?.removeEventListener('abort', onAbort);
          controller.abort();
          void answer.events.return?.().catch(() => {});
          return;
        }
        const cleanup = () => callSignal?.removeEventListener('abort', onAbort);
        session.say(sentences(answer.events, {
          firstSentence: first,
          signal: controller.signal,
          onSentence: text => void report('said', text),
          onEnd: value => {
            cleanup();
            if (value.t === 'error') logger.warn({ error: value.message }, 'opening reply failed');
          },
          onCancel: () => { cleanup(); controller.abort(); },
        }));
      } catch (error) {
        signal?.removeEventListener('abort', onAbort);
        callSignal?.removeEventListener('abort', onAbort);
        controller.abort();
        if (!controller.signal.aborted) logger.warn({ error: String(error) }, 'could not open the call');
      }
      return;
    }
    signal?.removeEventListener('abort', onAbort);
    callSignal?.removeEventListener('abort', onAbort);
    if (controller.signal.aborted || callSignal?.aborted || !stillFirst()) return;
    if (answer.status !== 409) { logger.warn({ error: String(answer.error ?? answer.status) }, 'could not open the call'); return; }
    await new Promise(resolve => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', done);
        callSignal?.removeEventListener('abort', done);
        resolve();
      }, retryMs);
      const done = () => { clearTimeout(timer); resolve(); };
      signal?.addEventListener('abort', done, { once: true });
      callSignal?.addEventListener('abort', done, { once: true });
    });
  }
}

// Fish's socket can deliver a last frame after a call ended and its queue closed; the plugin throws
// that from a socket callback, which would end the worker and every call on it. Only that one is let go.
process.on('uncaughtException', error => {
  if (error?.message === 'Queue is closed') { log().warn({ error: error.message }, 'late voice frame after the call ended'); return; }
  throw error;
});

const CUE_FRAMES = new Map();
/** A cue as 100 ms audio frames for the background player's mixer, padded to whole frames. */
export async function* cueFrames(kind) {
  const block = CUE_SAMPLE_RATE / 10;
  if (!CUE_FRAMES.has(kind)) {
    const pcm = cuePcm(kind);
    const padded = new Int16Array(Math.ceil(pcm.length / block) * block);
    padded.set(pcm);
    const bytes = new AudioByteStream(CUE_SAMPLE_RATE, 1, block);
    CUE_FRAMES.set(kind, [...bytes.write(padded), ...bytes.flush()]);
  }
  yield* CUE_FRAMES.get(kind);
}

/**
 * Endless silence under the cues. LiveKit's mixer ends for good once every stream it carries has
 * finished, so without a stream that never ends only the first cue of a call would play.
 */
export async function* cueBed() {
  const block = CUE_SAMPLE_RATE / 10;
  const [quiet] = new AudioByteStream(CUE_SAMPLE_RATE, 1, block).write(new Int16Array(block));
  for (;;) yield quiet;
}

export default defineAgent({
  entry: async ctx => {
    const logger = log();
    const job = JSON.parse(ctx.job.metadata || '{}');
    const { companion: id, voice: picked } = job;
    const companion = resolveCompanion(id);
    const engine = voiceEngine(companion, picked);
    const vad = new inference.VAD();
    const sttEngine = await transcriptionEngine(companion, { vad });
    const bridge = createBridge(companion.bridge);
    const callId = job.callId ?? ctx.room.name ?? randomUUID();
    const report = reporter(job.callId);
    // Small sounds for the companion's silences (cues.mjs), on their own track next to its voice.
    let background = null, callOver = false;
    const callAbort = new AbortController();
    const openingAbort = new AbortController();
    const cues = createCues({ play: kind => {
      if (!background) return;
      try { background.play(cueFrames(kind)); } catch (error) { logger.warn({ error: String(error), kind }, 'could not play a call cue'); }
    } });
    // What the companion says while it works, between heard lines; it plays once the session runs.
    let session, sessionStarted;
    const started = new Promise(resolve => { sessionStarted = resolve; });
    const between = createSpeechBetween({
      speak: async stream => { await started; session.say(stream, { allowInterruptions: true }); },
      onSentence: text => void report('said', text),
      onError: error => logger.warn({ error: String(error) }, 'could not speak between turns'),
    });
    // Echo mode tests the audio path without reaching the companion's conversation at all.
    const opened = process.env.RUBATO_CALL_ECHO === '1' ? { health: {}, end: async () => {} }
      : await bridge.open(callId, { onEvent: event => {
        logger.debug({ event }, 'bridge');
        between.event(event);
        if (event?.t === 'work') cues.work(event.busy);
        else if (event?.t === 'handoff') cues.handoff();
      } });
    cues.work(opened.health.busy);
    ctx.addShutdownCallback(async () => {
      callOver = true; callAbort.abort(); openingAbort.abort(); cues.close(); between.close();
      await background?.close().catch(() => {});
      await opened.end(); await report('ended');
    });
    const timings = { current: null };
    logger.info({ voice: engine.choice.id, stt: sttEngine.id, sttFallback: sttEngine.fallback }, 'call voice');

    const turnDetector = createTurnDetector();
    logger.info({ detector: turnDetector.model }, 'turn detector');
    session = new voice.AgentSession({
      vad,
      llm: new CompanionSlot(),
      // The markdown and emoji filters hold each sentence back until the next one arrives. call_say
      // already forbids markdown, so sentences go straight to the voice.
      ttsTextTransforms: null,
      stt: sttEngine.stt,
      tts: engine.tts,
      turnHandling: {
        turnDetection: turnDetector,
        // Keep minDelay high enough to avoid mid-thought splits (and OpenAI fallback's ~1.05s commit)
        // while capping maxDelay so low-confidence pauses do not stall for 3s.
        endpointing: { mode: 'dynamic', minDelay: 1100, maxDelay: 1900 },
        interruption: { mode: 'vad', resumeFalseInterruption: true, falseInterruptionTimeout: 1000 },
        // A speculative turn would reach the companion's real conversation. Turns go out only once.
        preemptiveGeneration: { enabled: false },
      },
    });

    session.on(AgentSessionEventTypes.UserStateChanged, ev => {
      logger.debug({ from: ev.oldState, to: ev.newState }, 'user state');
      if (ev.newState === 'listening' && ev.oldState === 'speaking') timings.speechEndedAt = Date.now();
      between.personSpeaking(ev.newState === 'speaking');
      cues.person(ev.newState === 'speaking');
    });
    session.on(AgentSessionEventTypes.AgentStateChanged, ev => {
      logger.debug({ from: ev.oldState, to: ev.newState }, 'agent state');
      cues.companion(ev.newState === 'speaking');
      const timing = timings.current;
      if (!timing || ev.newState !== 'speaking' || timing.speakingAt) return;
      timing.speakingAt = Date.now();
      timing.speechEndedAt = timings.speechEndedAt;
      const span = (from, to) => from && to ? to - from : null;
      const summary = {
        endToVoiceMs: span(timing.speechEndedAt, timing.speakingAt),
        endToTurnMs: span(timing.speechEndedAt, timing.turnAt),
        turnToSentenceMs: span(timing.turnAt, timing.firstSentenceAt),
        sentenceToVoiceMs: span(timing.firstSentenceAt, timing.speakingAt),
      };
      logger.info(summary, 'call latency');
      record({ ...timing, voice: engine.choice.id, ...summary });
    });
    // What the person had said when the detector judged a pause; it reads the audio, this shows the words.
    let wordsSoFar = '';
    session.on(AgentSessionEventTypes.UserInputTranscribed, ev => {
      wordsSoFar = ev.transcript;
      if (!ev.isFinal) return;
      if (ev.transcript?.trim()) openingAbort.abort();
      logger.info({ transcript: ev.transcript }, 'heard');
      void report('heard', ev.transcript);
    });

    session.on(AgentSessionEventTypes.EotPrediction, ev => record({ callId, companion: companion.id, at: Date.now(),
      detector: turnDetector.model, probability: ev.probability, threshold: ev.threshold, waitMs: ev.delayMs, words: wordsSoFar }, TURN_END_LOG));

    await session.start({ agent: new CompanionVoice({ companion, bridge, callId, timings, report, cues,
      onTurnStart: () => openingAbort.abort() }), room: ctx.room });
    sessionStarted();
    logger.info({ companion: companion.id, callId, session: opened.health.sessionId }, 'call open');
    // The cue track publishes alongside the hello; a cue before it is ready is simply not played.
    const player = new voice.BackgroundAudioPlayer({ ambientSound: cueBed() });
    void player.start({ room: ctx.room }).then(() => {
      if (callOver) { void player.close().catch(() => {}); return; }
      background = player; cues.start();
    },
      error => logger.warn({ error: String(error) }, 'call cues unavailable'));
    // Whoever placed the call, the companion speaks first: it picks up the person's call with its
    // own hello, or opens the one it placed. Its own words each time, read by its own voice.
    void speakFirst({ session, bridge, report, logger, stillFirst: () => timings.current === null, signal: openingAbort.signal, callSignal: callAbort.signal, why: job.calledBy === 'companion'
      ? ['네가 건 전화를 받았어. 먼저 말해.', job.reason ? `건 이유: ${job.reason}` : ''].filter(Boolean).join(' ')
      : '사용자가 너한테 전화를 걸었고 방금 연결됐어. 전화 받는 사람으로서 먼저 한마디 해.' });
  },
});

export function isAgentEntrypoint(argv1 = process.argv[1], selfUrl = import.meta.url, platform = process.platform) {
  if (!argv1) return false;
  const selfPath = fileURLToPath(selfUrl, { windows: platform === 'win32' });
  if (platform === 'win32') {
    return path.win32.resolve(argv1).toLowerCase() === path.win32.resolve(selfPath).toLowerCase();
  }
  return path.resolve(argv1) === path.resolve(selfPath);
}

if (isAgentEntrypoint())
  cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), agentName: AGENT_NAME,
    host: '127.0.0.1', port: Number(process.env.RUBATO_CALL_AGENT_PORT ?? 18791),
    // One person's calls on their own Mac: a busy Mac must not refuse the call.
    loadFunc: async () => 0, numIdleProcesses: 1 }));
