// Narrow Cloudflare Worker AI gateway for Rubato.
// Holds provider keys as Worker secrets and proxies ONLY Rubato's narrow, pinned operations:
//   GET  /health (and /v1/health)
//   POST /v1/embeddings      -> text-embedding-3-small
//   POST /v1/translate-query -> gpt-6-luna (server-pinned query translation prompt)
//   POST /v1/rerank          -> gpt-6-luna (server-pinned listwise memory rerank prompt)
//   POST /v1/voice/transcribe -> scribe_v3 (default) | gpt-transcribe (fallback)
//   POST /v1/voice/live-token -> scribe_v3_live (default) | gpt-live-transcribe (fallback)
//   POST /v1/voice/cleanup    -> gpt-6-luna (server-pinned STT cleanup prompt)
//   POST /v1/tts and GET /v1/tts/live -> Fish Audio speech synthesis
//   GET /v1/call/turn-detector/eot -> LiveKit Inference end-of-turn detection
//   POST /v1/title -> gpt-6-luna (server-pinned session title prompt)
import { bridgeSockets } from './websocket.mjs';
import { issuerDeviceId, inferenceToken, relayTurnDetector } from './turn-detector.mjs';
import { TITLE_SYSTEM_PROMPT, buildTitlePrompt, parseTitle } from './title.mjs';
import { encode } from '@msgpack/msgpack';
import { relayTts, TTS_MAX_BYTES, TTS_MAX_CHARS, unpack, validTtsRequest } from './tts.mjs';
import { QuotaError, enforceBurstLimit, enforceDailyQuota, extractSubjects } from './quota.mjs';
import { frameTranslationQuery, TRANSLATION_KO_PROMPT, TRANSLATION_PROMPT, translationPromptFor } from '../../msearch/src/translate-prompt.mjs';
import {
  parseRerankSelection,
  RERANK_MAX_CANDIDATE_CHARS,
  RERANK_MAX_CANDIDATES,
  RERANK_MAX_COMPLETION_TOKENS,
  RERANK_MAX_QUERY_CHARS,
  RERANK_PROMPT,
  rerankRequest,
} from '../../msearch/src/rerank-prompt.mjs';

export { TRANSLATION_KO_PROMPT, TRANSLATION_PROMPT, RERANK_PROMPT };

export const MODELS = Object.freeze({
  embeddings: 'text-embedding-3-small',
  translateQuery: 'gpt-6-luna',
  rerank: 'gpt-6-luna',
  voiceTranscribe: 'gpt-transcribe',
  voiceTranscribeElevenLabs: 'scribe_v3',
  voiceLive: 'gpt-live-transcribe',
  voiceLiveElevenLabs: 'scribe_v3_live',
  voiceCleanup: 'gpt-6-luna',
  voiceTts: 'drama-3',
  title: 'gpt-6-luna',
});

const ALLOWED_TTS_MODELS = new Set([MODELS.voiceTts, 's2.1-pro', 's2.1-pro-free']);
const ALLOWED_TRANSCRIBE_MODELS = new Set([MODELS.voiceTranscribe, MODELS.voiceTranscribeElevenLabs]);
const ALLOWED_LIVE_MODELS = new Set([MODELS.voiceLive, MODELS.voiceTranscribe, MODELS.voiceLiveElevenLabs]);
const ALLOWED_LIVE_DELAYS = new Set(['minimal', 'low', 'medium', 'high']);
const ALLOWED_LIVE_PROVIDERS = new Set(['elevenlabs', 'openai']);
const ALLOWED_TRANSCRIBE_PROVIDERS = new Set(['auto', 'elevenlabs', 'openai']);
const LIVE_SECRET_TTL_SECONDS = 60;
const ELEVENLABS_TOKEN_TTL_SECONDS = 900;
const LIVE_CALLS_URL = 'https://api.openai.com/v1/realtime/calls';

const OPENAI_BASE_DEFAULT = 'https://api.openai.com/v1';
const ELEVENLABS_BASE_DEFAULT = 'https://api.elevenlabs.io/v1';

export const LIMITS = Object.freeze({
  embeddingsBodyBytes: 1_048_576, // 1 MB
  embeddingsMaxItems: 64,
  embeddingsMaxItemChars: 8_192,
  embeddingsMaxTotalChars: 200_000,

  titleBodyBytes: 16_384,
  titleMaxPicks: 16,
  titleMaxPickChars: 400,
  titleMaxCompletionTokens: 128,

  translateBodyBytes: 4_096,
  translateMaxQueryChars: 500,
  translateMaxCompletionTokens: 160,

  rerankBodyBytes: 32_768,
  rerankMaxQueryChars: RERANK_MAX_QUERY_CHARS,
  rerankMaxCandidates: RERANK_MAX_CANDIDATES,
  rerankMaxCandidateChars: RERANK_MAX_CANDIDATE_CHARS,
  rerankMaxCompletionTokens: RERANK_MAX_COMPLETION_TOKENS,

  transcribeBodyBytes: 10 * 1024 * 1024 + 512 * 1024, // 10 MB audio + multipart overhead
  transcribeMaxAudioBytes: 10 * 1024 * 1024,
  transcribeMaxPromptChars: 1_000,
  transcribeMaxKeywords: 100,
  transcribeMaxKeywordChars: 64,

  liveTokenBodyBytes: 8_192,
  cleanupBodyBytes: 16_384,
  cleanupMaxTranscriptChars: 4_000,
  cleanupMaxDraftChars: 400,
  cleanupMaxTerms: 40,
  cleanupMaxCorrections: 30,
});

// Canonical Rubato Korean->English search query translation prompt (mirrors msearch).
class HttpError extends Error {
  constructor(status, code, message, headers = undefined) {
    super(message ?? code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const ROUTES = Object.freeze({
  '/health': { methods: ['GET'] },
  '/v1/health': { methods: ['GET'] },
  '/v1/embeddings': { methods: ['POST'] },
  '/v1/translate-query': { methods: ['POST'] },
  '/v1/rerank': { methods: ['POST'] },
  '/v1/voice/transcribe': { methods: ['POST'] },
  '/v1/voice/live-token': { methods: ['POST'] },
  '/v1/title': { methods: ['POST'] },
  '/v1/call/turn-detector/eot': { methods: ['GET'] },
  '/v1/tts': { methods: ['POST'] },
  '/v1/tts/live': { methods: ['GET'] },
  '/v1/voice/cleanup': { methods: ['POST'] },
});

const LOCAL_ORIGIN_RE = /^(?:https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?|tauri:\/\/localhost|app:\/\/-|rubato:\/\/[a-z0-9._-]+)$/i;

function parseAllowedOrigins(env) {
  return new Set(
    String(env?.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function resolveCorsHeaders(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  const extra = parseAllowedOrigins(env);
  if (!LOCAL_ORIGIN_RE.test(origin) && !extra.has(origin)) {
    throw new HttpError(403, 'origin-not-allowed', 'Origin is not permitted by this gateway.');
  }
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, model, x-rubato-device-id, x-rubato-device',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

async function readBytesBounded(request, maxBytes) {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const parsed = Number(declared);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      throw new HttpError(413, 'payload-too-large', `Request body exceeds ${maxBytes} bytes.`);
    }
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new HttpError(413, 'payload-too-large', `Request body exceeds ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readJsonBounded(request, maxBytes) {
  const bytes = await readBytesBounded(request, maxBytes);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  let parsed;
  try {
    parsed = text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid-json', 'Request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'invalid-json', 'Request body must be a JSON object.');
  }
  return parsed;
}

function assertOnlyKeys(obj, allowedKeys) {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new HttpError(400, 'invalid-input', `Field "${key}" is not allowed on this endpoint.`);
    }
  }
}

function normalizeLanguages(raw, defaultValue = ['en']) {
  if (raw === undefined || raw === null) return defaultValue;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null;
  if (!list) throw new HttpError(400, 'invalid-input', 'languages must be an array of ISO-639 codes.');
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') throw new HttpError(400, 'invalid-input', 'Each language code must be a string.');
    const code = item.trim().toLowerCase().split(/[-_]/)[0];
    if (!/^[a-z]{2,3}$/.test(code)) {
      throw new HttpError(400, 'invalid-input', `Invalid language code "${item.slice(0, 16)}".`);
    }
    if (!out.includes(code)) out.push(code);
  }
  if (out.length > 4) throw new HttpError(400, 'invalid-input', 'At most 4 languages are allowed.');
  return out.length ? out : defaultValue;
}

function normalizeKeywords(raw, maxItems = LIMITS.transcribeMaxKeywords, maxChars = LIMITS.transcribeMaxKeywordChars) {
  if (raw === undefined || raw === null) return [];
  const list = Array.isArray(raw) ? raw : null;
  if (!list) throw new HttpError(400, 'invalid-input', 'keywords/hints must be an array of strings.');
  if (list.length > maxItems * 2) {
    throw new HttpError(400, 'invalid-input', `Too many keywords/hints (max ${maxItems}).`);
  }
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const word = item.trim();
    if (!word || word.length > maxChars || /[<>\r\n]/.test(word)) continue;
    if (!out.includes(word)) out.push(word);
    if (out.length >= maxItems) break;
  }
  return out;
}

function languageNames(languages) {
  let names = null;
  try { names = new Intl.DisplayNames(['en'], { type: 'language' }); } catch { names = null; }
  const list = (languages.length ? languages : ['en']).map((code) => names?.of(code) ?? code);
  return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

function transcriptionInstructions(languages = ['en']) {
  return [
    'The speaker is dictating a work message in a chat with a coding agent.',
    'Write what was said. Do not summarize, translate, reorder or polish it.',
    `They speak ${languageNames(languages)}. Keep technical terms, product names, model names and file names in their original spelling.`,
  ].join(' ');
}

function buildCleanupSystemPrompt({ languages = ['ko', 'en'], terms = [], corrections = [] } = {}) {
  const lines = [
    'You fix obvious speech-to-text recognition errors in a voice message dictated to a coding assistant.',
    `The speaker speaks ${languageNames(languages)}.`,
    'Rules:',
    '- Fix ONLY clear speech recognition mistakes: misheard Korean/English words, garbled code-switching, and wrong spellings of names or technical terms.',
    '- Keep the speaker\'s exact tone, casualness, word order, sentence structure, and meaning. Do NOT summarize, translate, polish style, add new content, or copy surrounding draft text.',
    '- Use the surrounding draft and known terms/corrections to resolve ambiguity. Only apply a correction pair when it fits the context; never blindly replace a valid word.',
    '- If nothing is clearly misheard, return the transcript unchanged.',
    '- Output ONLY the cleaned transcript text, with no quotes, tags, or explanation.',
  ];
  if (terms.length > 0) {
    lines.push(`Known names and technical terms (prefer these spellings when heard): ${terms.join(', ')}`);
  }
  if (corrections.length > 0) {
    const pairs = corrections.map(({ from, to }) => `"${from}" -> "${to}"`).join('; ');
    lines.push(`Frequent past misrecognitions for this speaker (apply only when context matches): ${pairs}`);
  }
  return lines.join('\n');
}

function isPlausibleCleanup(raw, cleaned) {
  if (!cleaned) return false;
  const rawLen = raw.trim().length;
  const cleanLen = cleaned.length;
  if (cleanLen > rawLen * 2.2 + 24) return false;
  if (rawLen >= 40 && cleanLen < rawLen * 0.65) return false;
  if (rawLen >= 12 && cleanLen < rawLen * 0.45) return false;
  return true;
}

function sanitizeAudioFilename(name, contentType) {
  const clean = typeof name === 'string' ? name.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) : '';
  if (clean && /\.(m4a|mp3|mp4|mpeg|mpga|ogg|oga|wav|webm|flac)$/i.test(clean)) return clean;
  const type = String(contentType ?? '').toLowerCase();
  if (type.includes('webm')) return 'voice.webm';
  if (type.includes('ogg')) return 'voice.ogg';
  if (type.includes('wav')) return 'voice.wav';
  if (type.includes('mpeg') || type.includes('mp3')) return 'voice.mp3';
  if (type.includes('flac')) return 'voice.flac';
  return 'voice.m4a';
}

export function createGateway(env, { fetch: send = globalThis.fetch, now = Date.now } = {}) {
  const apiKey = typeof env?.OPENAI_API_KEY === 'string' ? env.OPENAI_API_KEY.trim() : '';
  const inferenceKey = env?.LIVEKIT_INFERENCE_API_KEY?.trim();
  const inferenceSecret = env?.LIVEKIT_INFERENCE_API_SECRET?.trim();
  const inferenceConfigured = Boolean(inferenceKey && inferenceSecret);
  const fishKey = typeof env?.FISH_API_KEY === 'string' ? env.FISH_API_KEY.trim() : '';
  const elevenlabsApiKey = typeof env?.ELEVENLABS_API_KEY === 'string' ? env.ELEVENLABS_API_KEY.trim() : '';
  const openaiBase = String(env?.OPENAI_BASE_URL || OPENAI_BASE_DEFAULT).replace(/\/+$/, '');
  const elevenlabsBase = String(env?.ELEVENLABS_BASE_URL || ELEVENLABS_BASE_DEFAULT).replace(/\/+$/, '');

  function requireConfigured() {
    if (!apiKey) {
      throw new HttpError(503, 'gateway-not-configured', 'Gateway OpenAI credential is not configured.');
    }
  }

  async function callElevenLabsLiveToken() {
    let response;
    try {
      response = await send(`${elevenlabsBase}/single-use-token/realtime_scribe`, {
        method: 'POST',
        headers: { 'xi-api-key': elevenlabsApiKey },
      });
    } catch {
      throw new HttpError(502, 'upstream-unreachable', 'Could not reach upstream ElevenLabs service.');
    }
    if (!response.ok) {
      await response.text().catch(() => '');
      if (response.status === 429) {
        throw new HttpError(429, 'upstream-rate-limited', 'Upstream service is temporarily busy; try again shortly.', {
          'retry-after': '30',
        });
      }
      throw new HttpError(502, 'upstream-error', `Upstream ElevenLabs request failed (${response.status}).`);
    }
    const payload = await response.json().catch(() => null);
    if (typeof payload?.token !== 'string' || !payload.token) {
      throw new HttpError(502, 'upstream-error', 'Upstream returned no ElevenLabs single-use token.');
    }
    return payload.token;
  }

  async function callElevenLabsTranscribe({ audioBytes, mimeType, filename, languages, keywords }) {
    const elForm = new FormData();
    elForm.append('file', new Blob([audioBytes], { type: mimeType }), filename);
    elForm.append('model_id', MODELS.voiceTranscribeElevenLabs);
    elForm.append('tag_audio_events', 'false');
    if (languages.length === 1 && languages[0]) {
      elForm.append('language_code', languages[0]);
    }
    for (const word of keywords) {
      if (word.length <= 50) elForm.append('keyterms', word);
    }
    let response;
    try {
      response = await send(`${elevenlabsBase}/speech-to-text`, {
        method: 'POST',
        headers: { 'xi-api-key': elevenlabsApiKey },
        body: elForm,
      });
    } catch {
      throw new HttpError(502, 'upstream-unreachable', 'Could not reach upstream ElevenLabs service.');
    }
    if (!response.ok) {
      if (response.status === 429) {
        throw new HttpError(429, 'upstream-rate-limited', 'Upstream service is temporarily busy; try again shortly.', {
          'retry-after': '30',
        });
      }
      throw new HttpError(502, 'upstream-error', `Upstream ElevenLabs request failed (${response.status}).`);
    }
    const rawBody = await response.text();
    let text = rawBody;
    try {
      const parsed = JSON.parse(rawBody);
      if (typeof parsed?.text === 'string') text = parsed.text;
    } catch { /* plain text response */ }
    text = text.trim();
    if (!text) {
      throw new HttpError(502, 'empty-transcription', 'Upstream transcription returned empty text.');
    }
    return text;
  }

  async function callOpenAi(pathname, init) {
    let response;
    try {
      response = await send(`${openaiBase}${pathname}`, {
        ...init,
        headers: {
          authorization: `Bearer ${apiKey}`,
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new HttpError(502, 'upstream-unreachable', 'Could not reach upstream AI service.');
    }
    if (!response.ok) {
      await response.text().catch(() => '');
      if (response.status === 429) {
        throw new HttpError(429, 'upstream-rate-limited', 'Upstream service is temporarily busy; try again shortly.', {
          'retry-after': '30',
        });
      }
      throw new HttpError(502, 'upstream-error', `Upstream AI request failed (${response.status}).`);
    }
    return response;
  }

  async function handleEmbeddings(request, cors) {
    requireConfigured();
    const body = await readJsonBounded(request, LIMITS.embeddingsBodyBytes);
    assertOnlyKeys(body, ['input', 'model']);
    if (body.model !== undefined && body.model !== MODELS.embeddings) {
      throw new HttpError(400, 'model-not-allowed', `Only "${MODELS.embeddings}" is allowed on /v1/embeddings.`);
    }

    const rawInput = body.input;
    const inputs = typeof rawInput === 'string'
      ? [rawInput]
      : Array.isArray(rawInput)
        ? rawInput
        : null;
    if (!inputs || inputs.length === 0) {
      throw new HttpError(400, 'invalid-input', 'input must be a non-empty string or array of strings.');
    }
    if (inputs.length > LIMITS.embeddingsMaxItems) {
      throw new HttpError(413, 'payload-too-large', `At most ${LIMITS.embeddingsMaxItems} inputs are allowed per request.`);
    }

    let totalChars = 0;
    const cleaned = [];
    for (let i = 0; i < inputs.length; i++) {
      const item = inputs[i];
      if (typeof item !== 'string' || item.trim().length === 0) {
        throw new HttpError(400, 'invalid-input', `input[${i}] must be a non-empty string.`);
      }
      if (item.length > LIMITS.embeddingsMaxItemChars) {
        throw new HttpError(413, 'payload-too-large', `input[${i}] exceeds ${LIMITS.embeddingsMaxItemChars} characters.`);
      }
      totalChars += item.length;
      cleaned.push(item);
    }
    if (totalChars > LIMITS.embeddingsMaxTotalChars) {
      throw new HttpError(413, 'payload-too-large', `Total input length exceeds ${LIMITS.embeddingsMaxTotalChars} characters.`);
    }

    const subjects = await extractSubjects(request);
    await enforceBurstLimit(env?.EMBED_LIMIT, subjects);
    await enforceDailyQuota(env?.DB, env, subjects, [
      { metric: 'embeddings_requests', amount: 1 },
      { metric: 'embeddings_chars', amount: totalChars },
    ], now());

    const upstream = await callOpenAi('/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODELS.embeddings,
        input: cleaned,
      }),
    });
    const payload = await upstream.json().catch(() => null);
    if (!Array.isArray(payload?.data)) {
      throw new HttpError(502, 'upstream-error', 'Upstream returned malformed embeddings payload.');
    }
    const data = payload.data.map((entry, idx) => ({
      object: 'embedding',
      index: typeof entry?.index === 'number' ? entry.index : idx,
      embedding: entry?.embedding,
    }));
    return json({
      object: 'list',
      model: MODELS.embeddings,
      data,
      ...(payload.usage ? {
        usage: {
          prompt_tokens: Number(payload.usage.prompt_tokens ?? 0),
          total_tokens: Number(payload.usage.total_tokens ?? 0),
        },
      } : {}),
    }, 200, cors);
  }

  async function handleTranslateQuery(request, cors) {
    requireConfigured();
    const body = await readJsonBounded(request, LIMITS.translateBodyBytes);
    assertOnlyKeys(body, ['query', 'model', 'target']);
    if (body.model !== undefined && body.model !== MODELS.translateQuery) {
      throw new HttpError(400, 'model-not-allowed', `Only "${MODELS.translateQuery}" is allowed on /v1/translate-query.`);
    }
    const target = body.target === undefined ? 'en' : body.target;
    if (target !== 'en' && target !== 'ko') {
      throw new HttpError(400, 'invalid-input', 'target must be "en" or "ko".');
    }
    if (typeof body.query !== 'string') {
      throw new HttpError(400, 'invalid-input', 'query must be a string.');
    }
    const query = body.query.trim();
    if (!query) {
      throw new HttpError(400, 'invalid-input', 'query must not be empty.');
    }
    if (query.length > LIMITS.translateMaxQueryChars) {
      throw new HttpError(413, 'payload-too-large', `query exceeds ${LIMITS.translateMaxQueryChars} characters.`);
    }

    const subjects = await extractSubjects(request);
    await enforceBurstLimit(env?.TRANSLATE_LIMIT, subjects);
    await enforceDailyQuota(env?.DB, env, subjects, [
      { metric: 'translate_requests', amount: 1 },
    ], now());

    const upstream = await callOpenAi('/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODELS.translateQuery,
        reasoning_effort: 'none',
        max_completion_tokens: LIMITS.translateMaxCompletionTokens,
        messages: [
          { role: 'system', content: translationPromptFor(target) },
          { role: 'user', content: frameTranslationQuery(query) },
        ],
      }),
    });
    const payload = await upstream.json().catch(() => null);
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new HttpError(502, 'upstream-error', 'Upstream returned malformed translation response.');
    }
    const firstLine = content.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
    const translated = firstLine.replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim();
    return json({ model: MODELS.translateQuery, translated, translation: translated }, 200, cors);
  }

  async function handleRerank(request, cors) {
    requireConfigured();
    const body = await readJsonBounded(request, LIMITS.rerankBodyBytes);
    assertOnlyKeys(body, ['query', 'candidates', 'model']);
    if (body.model !== undefined && body.model !== MODELS.rerank) {
      throw new HttpError(400, 'model-not-allowed', `Only "${MODELS.rerank}" is allowed on /v1/rerank.`);
    }
    if (typeof body.query !== 'string') {
      throw new HttpError(400, 'invalid-input', 'query must be a string.');
    }
    const query = body.query.trim();
    if (!query) {
      throw new HttpError(400, 'invalid-input', 'query must not be empty.');
    }
    if (query.length > LIMITS.rerankMaxQueryChars) {
      throw new HttpError(413, 'payload-too-large', `query exceeds ${LIMITS.rerankMaxQueryChars} characters.`);
    }
    if (!Array.isArray(body.candidates) || body.candidates.length === 0) {
      throw new HttpError(400, 'invalid-input', 'candidates must be a non-empty array of strings.');
    }
    if (body.candidates.length > LIMITS.rerankMaxCandidates) {
      throw new HttpError(413, 'payload-too-large', `At most ${LIMITS.rerankMaxCandidates} candidates are allowed.`);
    }
    const candidates = [];
    for (let i = 0; i < body.candidates.length; i++) {
      const item = body.candidates[i];
      if (typeof item !== 'string' || item.trim().length === 0) {
        throw new HttpError(400, 'invalid-input', `candidates[${i}] must be a non-empty string.`);
      }
      if (item.length > LIMITS.rerankMaxCandidateChars) {
        throw new HttpError(413, 'payload-too-large', `candidates[${i}] exceeds ${LIMITS.rerankMaxCandidateChars} characters.`);
      }
      candidates.push(item.trim());
    }

    const subjects = await extractSubjects(request);
    await enforceBurstLimit(env?.RERANK_LIMIT, subjects);
    await enforceDailyQuota(env?.DB, env, subjects, [
      { metric: 'rerank_requests', amount: 1 },
    ], now());

    const upstream = await callOpenAi('/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(rerankRequest(query, candidates, MODELS.rerank)),
    });
    const payload = await upstream.json().catch(() => null);
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new HttpError(502, 'upstream-error', 'Upstream returned malformed rerank response.');
    }
    const selected = parseRerankSelection(content.trim(), candidates.length, candidates.length);
    if (selected === null) {
      throw new HttpError(502, 'upstream-error', 'Upstream returned malformed rerank JSON.');
    }
    return json({ model: MODELS.rerank, selected }, 200, cors);
  }

  async function handleVoiceTranscribe(request, cors) {
    if (!apiKey && !elevenlabsApiKey) {
      throw new HttpError(503, 'gateway-not-configured', 'Gateway voice credentials are not configured.');
    }
    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
      throw new HttpError(400, 'invalid-audio', 'Content-Type must be multipart/form-data.');
    }
    const rawBytes = await readBytesBounded(request, LIMITS.transcribeBodyBytes);
    let form;
    try {
      form = await new Response(rawBytes, { headers: { 'content-type': contentType } }).formData();
    } catch {
      throw new HttpError(400, 'invalid-audio', 'Malformed multipart/form-data payload.');
    }

    const allowedFields = new Set(['file', 'model', 'provider', 'prompt', 'languages[]', 'languages', 'keywords[]', 'keywords']);
    for (const key of form.keys()) {
      if (!allowedFields.has(key)) {
        throw new HttpError(400, 'invalid-input', `Field "${key}" is not allowed on /v1/voice/transcribe.`);
      }
    }

    const requestedModel = form.get('model');
    if (requestedModel !== null && requestedModel !== '' && !ALLOWED_TRANSCRIBE_MODELS.has(String(requestedModel))) {
      throw new HttpError(400, 'model-not-allowed', `Only ${[...ALLOWED_TRANSCRIBE_MODELS].join(' or ')} is allowed on /v1/voice/transcribe.`);
    }

    const requestedProvider = form.get('provider');
    if (requestedProvider !== null && requestedProvider !== '' && !ALLOWED_TRANSCRIBE_PROVIDERS.has(String(requestedProvider))) {
      throw new HttpError(400, 'invalid-input', 'provider must be auto, elevenlabs, or openai.');
    }

    const file = form.get('file');
    if (!(file instanceof Blob)) {
      throw new HttpError(400, 'invalid-audio', 'file field is required.');
    }
    if (file.size === 0) {
      throw new HttpError(400, 'invalid-audio', 'Uploaded audio file is empty.');
    }
    if (file.size > LIMITS.transcribeMaxAudioBytes) {
      throw new HttpError(413, 'payload-too-large', `Audio exceeds ${LIMITS.transcribeMaxAudioBytes} bytes.`);
    }

    const rawLangs = [...form.getAll('languages[]'), ...form.getAll('languages')].filter((v) => typeof v === 'string');
    const languages = normalizeLanguages(rawLangs.length ? rawLangs : undefined, ['en']);
    const rawKeywords = [...form.getAll('keywords[]'), ...form.getAll('keywords')].filter((v) => typeof v === 'string');
    const keywords = normalizeKeywords(rawKeywords);

    const rawPrompt = form.get('prompt');
    if (rawPrompt !== null && typeof rawPrompt !== 'string') {
      throw new HttpError(400, 'invalid-input', 'prompt must be a string.');
    }
    if (typeof rawPrompt === 'string' && rawPrompt.length > LIMITS.transcribeMaxPromptChars) {
      throw new HttpError(413, 'payload-too-large', `prompt exceeds ${LIMITS.transcribeMaxPromptChars} characters.`);
    }
    const prompt = (typeof rawPrompt === 'string' && rawPrompt.trim())
      ? rawPrompt.trim()
      : transcriptionInstructions(languages);

    // 128kbps m4a is ~16KB/s; cap per-file estimate at 600s so a valid <=10MB upload never
    // self-rejects against the 1,200s daily budget on its first request.
    const estimatedSeconds = Math.min(600, Math.max(10, Math.ceil(file.size / 16_000)));
    const subjects = await extractSubjects(request);
    await enforceBurstLimit(env?.VOICE_TRANSCRIBE_LIMIT, subjects);
    await enforceDailyQuota(env?.DB, env, subjects, [
      { metric: 'voice_transcribe_requests', amount: 1 },
      { metric: 'voice_transcribe_sec', amount: estimatedSeconds },
    ], now());

    const audioBytes = await file.arrayBuffer();
    const mimeType = file.type && /^audio\/|^video\/(mp4|webm)$/i.test(file.type) ? file.type : 'audio/mp4';
    const filename = sanitizeAudioFilename(file.name, mimeType);

    const providerChoice = typeof requestedProvider === 'string' && requestedProvider !== '' ? requestedProvider : 'auto';
    const wantsElevenLabs = providerChoice !== 'openai';
    if (wantsElevenLabs && elevenlabsApiKey) {
      try {
        const text = await callElevenLabsTranscribe({ audioBytes, mimeType, filename, languages, keywords });
        return json({ provider: 'elevenlabs', model: MODELS.voiceTranscribeElevenLabs, text }, 200, cors);
      } catch (error) {
        if (providerChoice === 'elevenlabs' || !apiKey) throw error;
      }
    }

    const upstreamForm = new FormData();
    upstreamForm.append('file', new Blob([audioBytes], { type: mimeType }), filename);
    upstreamForm.append('model', MODELS.voiceTranscribe);
    upstreamForm.append('prompt', prompt);
    for (const tag of languages) upstreamForm.append('languages[]', tag);
    for (const word of keywords) upstreamForm.append('keywords[]', word);

    const upstream = await callOpenAi('/audio/transcriptions', {
      method: 'POST',
      body: upstreamForm,
    });
    const rawBody = await upstream.text();
    let text = rawBody;
    try {
      const parsed = JSON.parse(rawBody);
      if (typeof parsed?.text === 'string') text = parsed.text;
    } catch { /* plain text response */ }
    text = text.trim();
    if (!text) {
      throw new HttpError(502, 'empty-transcription', 'Upstream transcription returned empty text.');
    }
    return json({ model: MODELS.voiceTranscribe, text }, 200, cors);
  }

  async function handleVoiceLiveToken(request, cors) {
    if (!apiKey && !elevenlabsApiKey) {
      throw new HttpError(503, 'gateway-not-configured', 'Gateway voice credentials are not configured.');
    }
    const body = await readJsonBounded(request, LIMITS.liveTokenBodyBytes);
    assertOnlyKeys(body, ['model', 'languages', 'hints', 'keywords', 'delay', 'provider', 'providers']);

    if (body.provider !== undefined) {
      if (typeof body.provider !== 'string' || !ALLOWED_LIVE_PROVIDERS.has(body.provider)) {
        throw new HttpError(400, 'invalid-input', 'provider must be elevenlabs or openai.');
      }
    }
    if (body.providers !== undefined) {
      if (!Array.isArray(body.providers) || body.providers.some((p) => typeof p !== 'string' || !ALLOWED_LIVE_PROVIDERS.has(p))) {
        throw new HttpError(400, 'invalid-input', 'providers must be an array of elevenlabs/openai.');
      }
    }

    const model = body.model ?? MODELS.voiceLive;
    if (typeof model !== 'string' || !ALLOWED_LIVE_MODELS.has(model)) {
      throw new HttpError(
        400,
        'model-not-allowed',
        `Only ${[...ALLOWED_LIVE_MODELS].join(' or ')} is allowed on /v1/voice/live-token.`,
      );
    }
    const languages = normalizeLanguages(body.languages, ['en']);
    const keywords = normalizeKeywords(body.keywords ?? body.hints ?? []);
    const delay = body.delay ?? 'low';
    if (typeof delay !== 'string' || !ALLOWED_LIVE_DELAYS.has(delay)) {
      throw new HttpError(400, 'invalid-input', 'delay must be one of minimal, low, medium, high.');
    }

    const clientSupportsElevenLabs = Array.isArray(body.providers)
      ? body.providers.includes('elevenlabs')
      : (body.provider === 'elevenlabs' || model === MODELS.voiceLiveElevenLabs);
    const wantsElevenLabs = body.provider !== 'openai' && clientSupportsElevenLabs;

    const subjects = await extractSubjects(request);
    await enforceBurstLimit(env?.VOICE_LIVE_LIMIT, subjects);
    // Charge a realistic 30s estimate per live-token mint (warm() pre-connects spend 0 audio
    // if unused, and average dictation turns are ~10-40s) while keeping a combined anti-abuse cap.
    await enforceDailyQuota(env?.DB, env, subjects, [
      { metric: 'voice_live_sessions', amount: 1 },
      { metric: 'voice_transcribe_sec', amount: 30 },
    ], now());

    if (wantsElevenLabs && elevenlabsApiKey) {
      try {
        const token = await callElevenLabsLiveToken();
        return json({
          provider: 'elevenlabs',
          clientSecret: token,
          expiresAt: now() + ELEVENLABS_TOKEN_TTL_SECONDS * 1000,
          model: MODELS.voiceLiveElevenLabs,
          keyterms: keywords.filter((word) => word.length <= 50).slice(0, 100),
        }, 200, cors);
      } catch (error) {
        // Automatically fall back to OpenAI when ElevenLabs is unavailable or out of quota unless strictly forced.
        if (body.provider === 'elevenlabs' || !apiKey) throw error;
      }
    }

    requireConfigured();
    const openaiModel = model === MODELS.voiceLiveElevenLabs ? MODELS.voiceLive : model;
    const transcriptionConfig = {
      model: openaiModel,
      prompt: transcriptionInstructions(languages),
      keywords: keywords.slice(0, 40),
      languages,
      ...(openaiModel === MODELS.voiceLive ? { delay } : {}),
    };
    const session = {
      type: 'transcription',
      audio: {
        input: {
          transcription: transcriptionConfig,
        },
      },
    };

    const upstream = await callOpenAi('/realtime/client_secrets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: LIVE_SECRET_TTL_SECONDS },
        session,
      }),
    });
    const payload = await upstream.json().catch(() => null);
    if (typeof payload?.value !== 'string' || !payload.value) {
      throw new HttpError(502, 'upstream-error', 'Upstream returned no ephemeral client secret.');
    }
    return json({
      provider: 'openai',
      clientSecret: payload.value,
      expiresAt: typeof payload.expires_at === 'number' ? payload.expires_at * 1000 : null,
      model: payload.session?.audio?.input?.transcription?.model ?? openaiModel,
      callsUrl: LIVE_CALLS_URL,
    }, 200, cors);
  }

  async function handleVoiceCleanup(request, cors) {
    requireConfigured();
    const body = await readJsonBounded(request, LIMITS.cleanupBodyBytes);
    assertOnlyKeys(body, ['transcript', 'draft', 'terms', 'corrections', 'languages', 'model']);
    if (body.model !== undefined && body.model !== MODELS.voiceCleanup) {
      throw new HttpError(400, 'model-not-allowed', `Only "${MODELS.voiceCleanup}" is allowed on /v1/voice/cleanup.`);
    }
    if (typeof body.transcript !== 'string') {
      throw new HttpError(400, 'invalid-input', 'transcript must be a string.');
    }
    const raw = body.transcript;
    if (raw.trim().length === 0) {
      throw new HttpError(400, 'invalid-input', 'transcript must not be empty.');
    }
    if (raw.length > LIMITS.cleanupMaxTranscriptChars) {
      throw new HttpError(413, 'payload-too-large', `transcript exceeds ${LIMITS.cleanupMaxTranscriptChars} characters.`);
    }
    if (raw.trim().length <= 1) {
      return json({ model: MODELS.voiceCleanup, text: raw, changed: false }, 200, cors);
    }

    const languages = normalizeLanguages(body.languages, ['ko', 'en']);
    const terms = normalizeKeywords(body.terms ?? [], LIMITS.cleanupMaxTerms, 64);
    const corrections = [];
    if (body.corrections !== undefined && body.corrections !== null) {
      if (!Array.isArray(body.corrections)) {
        throw new HttpError(400, 'invalid-input', 'corrections must be an array.');
      }
      for (const pair of body.corrections.slice(0, LIMITS.cleanupMaxCorrections)) {
        if (pair && typeof pair === 'object' && typeof pair.from === 'string' && typeof pair.to === 'string') {
          const from = pair.from.trim().slice(0, 64);
          const to = pair.to.trim().slice(0, 64);
          if (from && to && !/[\r\n]/.test(from) && !/[\r\n]/.test(to)) {
            corrections.push({ from, to });
          }
        }
      }
    }
    let before = '';
    let after = '';
    if (body.draft !== undefined && body.draft !== null) {
      if (typeof body.draft !== 'object' || Array.isArray(body.draft)) {
        throw new HttpError(400, 'invalid-input', 'draft must be an object.');
      }
      if (typeof body.draft.before === 'string') before = body.draft.before.slice(-LIMITS.cleanupMaxDraftChars);
      if (typeof body.draft.after === 'string') after = body.draft.after.slice(0, LIMITS.cleanupMaxDraftChars);
    }

    const subjects = await extractSubjects(request);
    await enforceBurstLimit(env?.VOICE_CLEANUP_LIMIT, subjects);
    await enforceDailyQuota(env?.DB, env, subjects, [
      { metric: 'voice_cleanup_requests', amount: 1 },
    ], now());

    const systemPrompt = buildCleanupSystemPrompt({ languages, terms, corrections });
    const userParts = [];
    if (before) userParts.push(`<draft_before>\n${before}\n</draft_before>`);
    if (after) userParts.push(`<draft_after>\n${after}\n</draft_after>`);
    userParts.push(`<transcript>\n${raw}\n</transcript>`);
    const maxTokens = Math.min(2_048, Math.max(256, Math.ceil(raw.length * 2.5)));

    const upstream = await callOpenAi('/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODELS.voiceCleanup,
        reasoning_effort: 'none',
        max_completion_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userParts.join('\n') },
        ],
      }),
    });
    const payload = await upstream.json().catch(() => null);
    const choice = payload?.choices?.[0];
    if (choice?.finish_reason && choice.finish_reason !== 'stop') {
      return json({ model: MODELS.voiceCleanup, text: raw, changed: false }, 200, cors);
    }
    const content = choice?.message?.content;
    if (typeof content !== 'string') {
      return json({ model: MODELS.voiceCleanup, text: raw, changed: false }, 200, cors);
    }
    const cleaned = content.trim();
    if (!isPlausibleCleanup(raw, cleaned)) {
      return json({ model: MODELS.voiceCleanup, text: raw, changed: false }, 200, cors);
    }
    return json({ model: MODELS.voiceCleanup, text: cleaned, changed: cleaned !== raw.trim() }, 200, cors);
  }

  async function handleTitle(request, cors) {
    requireConfigured();
    if (!env.DB) throw new HttpError(503, 'gateway-not-configured', 'Title quota is not configured.');
    const body = await readJsonBounded(request, LIMITS.titleBodyBytes);
    assertOnlyKeys(body, ['picks', 'current', 'language']);
    const { picks, current, language } = body;
    if (!Array.isArray(picks) || !picks.length || (current !== undefined && typeof current !== 'string')
        || (language !== undefined && typeof language !== 'string')) {
      throw new HttpError(400, 'invalid-input', 'Expected non-empty picks and optional current and language strings.');
    }
    if (picks.length > LIMITS.titleMaxPicks) throw new HttpError(413, 'payload-too-large', 'Too many title samples.');
    for (const pick of picks) {
      if (!Number.isSafeInteger(pick?.n) || pick.n < 1 || typeof pick.text !== 'string' || !pick.text.trim()) {
        throw new HttpError(400, 'invalid-input', 'Each title sample needs a positive integer n and non-empty text.');
      }
      assertOnlyKeys(pick, ['n', 'text']);
      if ([...pick.text].length > LIMITS.titleMaxPickChars) {
        throw new HttpError(413, 'payload-too-large', 'Title sample is too long.');
      }
    }
    const subjects = await extractSubjects(request);
    await enforceBurstLimit(env.TITLE_LIMIT, subjects);
    await enforceDailyQuota(env.DB, env, subjects, [{ metric: 'title_requests', amount: 1 }], now());
    const upstream = await callOpenAi('/chat/completions', {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODELS.title,
        reasoning_effort: 'none',
        max_completion_tokens: LIMITS.titleMaxCompletionTokens,
        messages: [
          { role: 'system', content: TITLE_SYSTEM_PROMPT },
          { role: 'user', content: buildTitlePrompt(picks, current, language) },
        ],
      }),
    });
    const payload = await upstream.json().catch(() => null);
    const title = parseTitle(payload?.choices?.[0]?.message?.content) ?? null;
    return json({ model: MODELS.title, title }, 200, cors);
  }

  function requireUpgrade(request) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      throw new HttpError(426, 'upgrade-required', 'WebSocket upgrade required.', { upgrade: 'websocket' });
    }
  }

  async function handleTurnDetector(request) {
    if (!inferenceConfigured || !env.DB) {
      throw new HttpError(503, 'gateway-not-configured', 'LiveKit Inference is not configured.');
    }
    requireUpgrade(request);
    const base = String(env.LIVEKIT_INFERENCE_URL || 'https://agent-gateway.livekit.cloud/v1')
      .replace(/^wss:/i, 'https:').replace(/\/+$/, '');
    if (!base.startsWith('https://')) throw new HttpError(503, 'gateway-not-configured', 'Invalid inference URL.');
    const subjects = await extractSubjects(request, issuerDeviceId(request.headers.get('authorization')));
    await enforceBurstLimit(env.CALL_TURN_DETECTOR_LIMIT, subjects);
    const timestamp = now();
    await enforceDailyQuota(env.DB, env, subjects, [{ metric: 'call_turn_detector_sessions', amount: 1 }], timestamp);
    const token = await inferenceToken(inferenceKey, inferenceSecret, timestamp);
    const failed = new HttpError(502, 'upstream-error', 'Turn detection unavailable.');
    let upstream;
    try {
      upstream = await send(`${base}/eot`, {
        method: 'GET', redirect: 'manual', headers: { upgrade: 'websocket', authorization: `Bearer ${token}` },
      });
    } catch { throw failed; }
    if (upstream.status !== 101 || !upstream.webSocket) throw failed;
    return bridgeSockets(upstream.webSocket, relayTurnDetector);
  }

  async function handleTts(request, cors, live) {
    if (!fishKey || !env.DB) {
      throw new HttpError(503, 'gateway-not-configured', 'Fish Audio is not configured.');
    }
    const model = request.headers.get('model') ?? MODELS.voiceTts;
    if (!ALLOWED_TTS_MODELS.has(model)) {
      throw new HttpError(400, 'model-not-allowed', 'Unsupported speech model.');
    }
    const device = /^Bearer +rubato-device:(.+)$/i.exec(request.headers.get('authorization'))?.[1];
    const subjects = await extractSubjects(request, device);
    const headers = { authorization: `Bearer ${fishKey}`, model };
    const charges = [];
    let body;
    if (live) {
      requireUpgrade(request);
      headers.upgrade = 'websocket';
      charges.push({ metric: 'voice_tts_sessions', amount: 1 }, { metric: 'voice_tts_chars', amount: 1 });
    } else {
      const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      let input;
      if (type === 'application/json') {
        input = await readJsonBounded(request, TTS_MAX_BYTES);
      } else if (type === 'application/msgpack') {
        const bytes = await readBytesBounded(request, TTS_MAX_BYTES);
        try { input = unpack(bytes); } catch {
          throw new HttpError(400, 'invalid-msgpack', 'Invalid MessagePack request.');
        }
      } else {
        throw new HttpError(415, 'unsupported-media-type', 'Expected JSON or MessagePack.');
      }
      if (!validTtsRequest(input, model) || !input.text.trim()) {
        throw new HttpError(400, 'invalid-input', 'Expected speech text and matching model.');
      }
      const chars = [...input.text].length;
      if (chars > TTS_MAX_CHARS) throw new HttpError(413, 'payload-too-large', 'Speech text too long.');
      headers['content-type'] = type;
      body = type === 'application/json' ? JSON.stringify(input) : encode(input);
      charges.push({ metric: 'voice_tts_requests', amount: 1 }, { metric: 'voice_tts_chars', amount: chars });
    }
    await enforceBurstLimit(env.VOICE_TTS_LIMIT, subjects);
    const openedAt = now();
    await enforceDailyQuota(env.DB, env, subjects, charges, openedAt);
    const failed = new HttpError(502, 'upstream-error', 'Speech synthesis unavailable.');
    let upstream;
    try {
      upstream = await send(`https://api.fish.audio/v1/tts${live ? '/live' : ''}`, {
        method: request.method, headers, body, redirect: 'manual',
      });
    } catch { throw failed; }
    if (live) {
      if (upstream.status !== 101 || !upstream.webSocket) throw failed;
      return bridgeSockets(upstream.webSocket, sockets => relayTts(sockets, { env, subjects, model, now, openedAt }));
    }
    const type = upstream.headers.get('content-type') ?? 'application/octet-stream';
    if (!upstream.ok || !/^(audio\/[\w.+-]+|application\/octet-stream)(?:;|$)/i.test(type)) throw failed;
    return new Response(upstream.body, {
      headers: { ...cors, 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
  }

  return async function handle(request) {
    let cors = {};
    try {
      const { pathname } = new URL(request.url);
      const route = ROUTES[pathname];
      if (!route) {
        throw new HttpError(404, 'not-found', 'Endpoint not found.');
      }
      cors = resolveCorsHeaders(request, env);
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            ...cors,
            allow: [...route.methods, 'OPTIONS'].join(', '),
          },
        });
      }
      if (!route.methods.includes(request.method)) {
        throw new HttpError(405, 'method-not-allowed', `Method ${request.method} is not allowed on ${pathname}.`, {
          allow: [...route.methods, 'OPTIONS'].join(', '),
        });
      }

      if (pathname === '/health' || pathname === '/v1/health') {
        return json({
          ok: true,
          configured: Boolean(apiKey || elevenlabsApiKey || fishKey || inferenceConfigured),
          providers: {
            fish: Boolean(fishKey),
            livekitInference: inferenceConfigured,
            elevenlabs: Boolean(elevenlabsApiKey),
            openai: Boolean(apiKey),
          },
          models: {
            embeddings: MODELS.embeddings,
            translateQuery: MODELS.translateQuery,
            rerank: MODELS.rerank,
            voiceTranscribe: MODELS.voiceTranscribe,
            voiceLive: elevenlabsApiKey ? MODELS.voiceLiveElevenLabs : MODELS.voiceLive,
          },
        }, 200, cors);
      }
      if (pathname === '/v1/title') return await handleTitle(request, cors);
      if (pathname === '/v1/call/turn-detector/eot') return await handleTurnDetector(request);
      if (pathname === '/v1/tts' || pathname === '/v1/tts/live') {
        return await handleTts(request, cors, pathname === '/v1/tts/live');
      }
      if (pathname === '/v1/embeddings') return await handleEmbeddings(request, cors);
      if (pathname === '/v1/translate-query') return await handleTranslateQuery(request, cors);
      if (pathname === '/v1/rerank') return await handleRerank(request, cors);
      if (pathname === '/v1/voice/transcribe') return await handleVoiceTranscribe(request, cors);
      if (pathname === '/v1/voice/live-token') return await handleVoiceLiveToken(request, cors);
      if (pathname === '/v1/voice/cleanup') return await handleVoiceCleanup(request, cors);
      throw new HttpError(404, 'not-found', 'Endpoint not found.');
    } catch (error) {
      if (error instanceof QuotaError) {
        return json(
          { error: error.code, message: error.message },
          error.status,
          { ...cors, 'retry-after': String(error.retryAfter) },
        );
      }
      if (error instanceof HttpError) {
        return json(
          { error: error.code, message: error.message },
          error.status,
          { ...cors, ...(error.headers ?? {}) },
        );
      }
      console.error('ai-gateway error', error?.name ?? 'Error');
      return json({ error: 'internal', message: 'Internal gateway error.' }, 500, cors);
    }
  };
}
