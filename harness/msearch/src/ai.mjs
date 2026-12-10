// Embeddings and query translation, over one of two routes:
//   - the user's own OPENAI_API_KEY (env or <state>/.env) → OpenAI directly, as before;
//   - no key → the Rubato AI gateway (RUBATO_AI_GATEWAY_URL), which holds a shared key.
// Only embedding inputs and short queries leave the machine; memory files and the index stay local.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { deviceId } from './config.mjs';
import { parseRerankSelection, rerankRequest } from './rerank-prompt.mjs';
import { TRANSLATION_MAX_QUERY_CHARS, translationRequest } from './translate-prompt.mjs';

export const EMBEDDING_BATCH_SIZE = 64;
/** The gateway refuses a request whose inputs add up to more than 200k characters; stay under it. */
export const EMBEDDING_BATCH_CHARS = 180_000;
const USER_AGENT = 'rubato-msearch/1';

/** python-dotenv's reading of one `.env` line we care about: `export `, quotes, trailing comments. */
export function readEnvFile(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return {}; }
  const values = {};
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    line = line.replace(/^export\s+/, '');
    const cut = line.indexOf('=');
    if (cut <= 0) continue;
    const name = line.slice(0, cut).trim();
    let value = line.slice(cut + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.indexOf(quote, 1) > 0) {
      value = value.slice(1, value.indexOf(quote, 1));
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    values[name] = value;
  }
  return values;
}

/** Which route this machine uses. The user's own key always wins. */
export function apiRoute(config) {
  const env = config.env;
  const fileValues = readEnvFile(path.join(config.stateDir, '.env'));
  const key = String(env.OPENAI_API_KEY ?? '').trim() || String(fileValues.OPENAI_API_KEY ?? '').trim();
  if (key) {
    const base = String(env.OPENAI_BASE_URL || fileValues.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    return { mode: 'openai', key, baseUrl: base };
  }
  if (!config.gatewayUrl) return { mode: 'none' };
  return { mode: 'gateway', url: config.gatewayUrl, deviceId: deviceId(env) };
}

export class ApiError extends Error {
  constructor(message, { status = 0, code = '', retryable = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

function headers(route) {
  const out = { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT };
  if (route.mode === 'openai') out.Authorization = `Bearer ${route.key}`;
  else if (route.deviceId) out['X-Rubato-Device-Id'] = route.deviceId;
  return out;
}

async function postJson(url, route, body, timeoutMs, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, { method: 'POST', headers: headers(route), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new ApiError(`${route.mode === 'openai' ? 'OpenAI' : 'gateway'} unreachable: ${error?.message ?? error}`, { retryable: true });
  }
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  if (!response.ok) {
    // OpenAI: { error: { message, code } }. Gateway: { error: "<code>", message }.
    const gatewayCode = typeof data?.error === 'string' ? data.error : '';
    const message = data?.error?.message || data?.message || text.slice(0, 200) || response.statusText;
    throw new ApiError(`${route.mode === 'openai' ? 'OpenAI' : 'gateway'} ${response.status}: ${message}`, {
      status: response.status,
      code: String(data?.error?.code ?? data?.error?.param ?? gatewayCode),
      retryable: response.status === 429 || response.status >= 500,
    });
  }
  if (data === null) throw new ApiError(`${route.mode} returned a non-JSON reply`, { status: response.status });
  return data;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The client the indexer and search use. `fetchImpl` is replaceable for tests.
 * `embed(texts)` → number[][] (one call, ≤ EMBEDDING_BATCH_SIZE inputs); `translate(query)` → string.
 */
export function createAiClient(config, { route = apiRoute(config), fetchImpl = globalThis.fetch, retries = 2 } = {}) {
  const model = config.embeddingModel;
  const embeddingsUrl = route.mode === 'openai' ? `${route.baseUrl}/embeddings` : `${route.url}/v1/embeddings`;
  const offline = () => new ApiError('no embedding route: no OPENAI_API_KEY and RUBATO_AI_GATEWAY_URL is off');

  async function withRetry(run) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await run();
      } catch (error) {
        if (!(error instanceof ApiError) || !error.retryable || attempt >= retries) throw error;
        await sleep(500 * 2 ** attempt);
      }
    }
  }

  async function embed(texts, { timeoutMs = 60_000 } = {}) {
    if (texts.length === 0) return [];
    if (route.mode === 'none') throw offline();
    if (texts.length > EMBEDDING_BATCH_SIZE) throw new Error(`embed: at most ${EMBEDDING_BATCH_SIZE} inputs per call`);
    const data = await withRetry(() => postJson(embeddingsUrl, route, { model, input: texts }, timeoutMs, fetchImpl));
    const rows = Array.isArray(data?.data) ? data.data : [];
    const out = new Array(texts.length);
    rows.forEach((row, i) => { out[Number.isInteger(row?.index) ? row.index : i] = row?.embedding; });
    if (out.some((vector) => !Array.isArray(vector) || vector.length === 0)) {
      throw new ApiError(`embedding reply has ${rows.length} vectors for ${texts.length} inputs`);
    }
    return out;
  }

  async function translate(query, translateModel, { timeoutMs = 10_000 } = {}) {
    const text = Array.from(String(query)).slice(0, TRANSLATION_MAX_QUERY_CHARS).join('');
    if (route.mode === 'none') throw offline();
    if (route.mode === 'gateway') {
      const data = await postJson(`${route.url}/v1/translate-query`, route, { query: text, model: translateModel }, timeoutMs, fetchImpl);
      return String(data?.translation ?? data?.translated ?? '').trim();
    }
    const body = translationRequest(text, translateModel);
    let data;
    try {
      data = await postJson(`${route.baseUrl}/chat/completions`, route, body, timeoutMs, fetchImpl);
    } catch (error) {
      // An older override model (gpt-4.1-mini) has no reasoning setting; ask again without it.
      if (!(error instanceof ApiError) || error.status !== 400 || !/reasoning/i.test(`${error.code} ${error.message}`)) throw error;
      const plain = { ...body };
      delete plain.reasoning_effort;
      data = await postJson(`${route.baseUrl}/chat/completions`, route, plain, timeoutMs, fetchImpl);
    }
    return String(data?.choices?.[0]?.message?.content ?? '').trim();
  }

  async function rerank(query, candidateLines, rerankModel, { timeoutMs = 12_000 } = {}) {
    if (route.mode === 'none') throw offline();
    if (route.mode === 'gateway') {
      const data = await postJson(`${route.url}/v1/rerank`, route, { query, candidates: candidateLines, model: rerankModel }, timeoutMs, fetchImpl);
      return data;
    }
    const body = rerankRequest(query, candidateLines, rerankModel);
    let data;
    try {
      data = await postJson(`${route.baseUrl}/chat/completions`, route, body, timeoutMs, fetchImpl);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 400 || !/reasoning/i.test(`${error.code} ${error.message}`)) throw error;
      const plain = { ...body };
      delete plain.reasoning_effort;
      data = await postJson(`${route.baseUrl}/chat/completions`, route, plain, timeoutMs, fetchImpl);
    }
    const raw = String(data?.choices?.[0]?.message?.content ?? '').trim();
    const selected = parseRerankSelection(raw, candidateLines.length, candidateLines.length);
    return selected === null ? null : { selected };
  }

  return { route, model, embed, translate, rerank };
}
