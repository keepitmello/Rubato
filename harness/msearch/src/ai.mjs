// Embeddings, query translation, and selective reranking, over three routes:
//   - `gateway`: Rubato AI gateway (RUBATO_AI_GATEWAY_URL), default for zero-config users;
//   - `codex`: user's own Codex subscription OAuth (~/.rubato-pi/agent/auth.json) for translation
//     and reranking, falling back automatically to API key or gateway (embeddings use fallback);
//   - `openai`: user's own OPENAI_API_KEY (env or <state>/.env) → OpenAI directly.
// Only embedding inputs and short queries leave the machine; memory files and the index stay local.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { deviceId } from './config.mjs';
import {
  parseRerankSelection, RERANK_MAX_CANDIDATE_CHARS, RERANK_MAX_CANDIDATES,
  RERANK_MAX_QUERY_CHARS, RERANK_PROMPT, rerankRequest,
} from './rerank-prompt.mjs';
import { frameTranslationQuery, TRANSLATION_MAX_QUERY_CHARS, translationPromptFor, translationRequest } from './translate-prompt.mjs';

export const EMBEDDING_BATCH_SIZE = 64;
/** The gateway refuses a request whose inputs add up to more than 200k characters; stay under it. */
export const EMBEDDING_BATCH_CHARS = 180_000;
export const CODEX_RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses';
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

/** Locate auth.json where Rubato/Pi stores OAuth credentials. */
export function resolveAuthJsonPath(config) {
  const env = config.env ?? {};
  if (env.RUBATO_AUTH_PATH?.trim()) return path.resolve(env.RUBATO_AUTH_PATH.trim());
  const agentDir = env.PI_CODING_AGENT_DIR?.trim()
    || env.RUBATO_PI_CODING_AGENT_DIR?.trim()
    || path.join(config.home, '.rubato-pi', 'agent');
  return path.join(path.resolve(agentDir), 'auth.json');
}

function extractAccountIdFromJwt(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  try {
    const part = token.split('.')[1];
    const padded = part + '='.repeat((4 - (part.length % 4)) % 4);
    const claims = JSON.parse(Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    const id = claims?.['https://api.openai.com/auth']?.chatgpt_account_id;
    return typeof id === 'string' && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

/** Read a usable (non-expired) Codex OAuth credential from auth.json, or null. */
export function readCodexCredential(config, now = Date.now()) {
  let parsed;
  try { parsed = JSON.parse(readFileSync(resolveAuthJsonPath(config), 'utf8')); } catch { return null; }
  const entry = parsed?.['openai-codex'];
  if (!entry || typeof entry !== 'object') return null;
  const list = Array.isArray(entry.accounts) ? entry.accounts : [entry];
  for (const acc of list) {
    if (!acc || typeof acc !== 'object') continue;
    const access = String(acc.access ?? acc.access_token ?? '').trim();
    if (!access) continue;
    const expires = Number(acc.expires);
    if (Number.isFinite(expires) && expires > 0 && expires <= now + 60_000) continue;
    const accountId = String(acc.accountId ?? acc.account_id ?? '').trim() || extractAccountIdFromJwt(access);
    if (!accountId) continue;
    const baseUrl = String(config.env?.MSEARCH_CODEX_URL ?? CODEX_RESPONSES_URL).trim();
    return { access, accountId, baseUrl };
  }
  return null;
}

/** Which route this machine uses. Explicit env key wins; else config.searchRoute (`gateway` | `codex` | `openai`), else `.env` key → gateway. */
export function apiRoute(config) {
  const env = config.env;
  const fileValues = readEnvFile(path.join(config.stateDir, '.env'));
  const envKey = String(env.OPENAI_API_KEY ?? '').trim();
  const fileKey = String(fileValues.OPENAI_API_KEY ?? '').trim();
  const baseUrl = String(env.OPENAI_BASE_URL || fileValues.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const gatewayRoute = config.gatewayUrl ? { mode: 'gateway', url: config.gatewayUrl, deviceId: deviceId(env) } : { mode: 'none' };
  const openaiRoute = (key) => ({ mode: 'openai', key, baseUrl });

  // Explicit OPENAI_API_KEY in process env always wins unless MSEARCH_ROUTE explicitly overrides it.
  if (envKey && !env.MSEARCH_ROUTE) return openaiRoute(envKey);

  const preferred = config.searchRoute ?? null;
  if (preferred === 'gateway') return gatewayRoute;
  if (preferred === 'openai') {
    const key = envKey || fileKey;
    return key ? openaiRoute(key) : gatewayRoute;
  }
  if (preferred === 'codex') {
    const codex = readCodexCredential(config);
    const key = envKey || fileKey;
    const fallback = key ? openaiRoute(key) : gatewayRoute;
    if (!codex) return fallback;
    return { mode: 'codex', codex, fallback };
  }
  if (fileKey) return openaiRoute(fileKey);
  return gatewayRoute;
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

function parseCodexSseText(raw) {
  let out = '';
  let fallback = '';
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice(6).trim();
    if (!payload || payload === '[DONE]') continue;
    let ev;
    try { ev = JSON.parse(payload); } catch { continue; }
    if (ev?.type === 'response.output_text.delta' && typeof ev.delta === 'string') {
      out += ev.delta;
    } else if (ev?.type === 'response.completed') {
      const items = ev?.response?.output ?? [];
      for (const item of items) {
        for (const part of item?.content ?? []) {
          if (typeof part?.text === 'string') fallback += part.text;
        }
      }
    }
  }
  return (out || fallback).trim();
}

async function postCodexResponses({ codex, model, instructions, userText, timeoutMs, fetchImpl }) {
  let response;
  try {
    response = await fetchImpl(codex.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${codex.access}`,
        'chatgpt-account-id': codex.accountId,
        'OpenAI-Beta': 'responses=experimental',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({
        model,
        instructions,
        input: [{ role: 'user', content: userText }],
        store: false,
        stream: true,
        reasoning: { effort: 'none' },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ApiError(`codex unreachable: ${error?.message ?? error}`, { retryable: true });
  }
  const raw = await response.text();
  if (!response.ok) {
    throw new ApiError(`codex ${response.status}: ${raw.slice(0, 160) || response.statusText}`, {
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
    });
  }
  const text = parseCodexSseText(raw);
  if (!text) throw new ApiError('codex returned an empty response', { status: response.status });
  return text;
}

/**
 * The client the indexer and search use. `fetchImpl` is replaceable for tests.
 * `embed(texts)` → number[][] (one call, ≤ EMBEDDING_BATCH_SIZE inputs); `translate(query)` → string.
 */
export function createAiClient(config, { route = apiRoute(config), fetchImpl = globalThis.fetch, retries = 2 } = {}) {
  const model = config.embeddingModel;
  const embedRoute = route.mode === 'codex' ? route.fallback : route;
  const embeddingsUrl = embedRoute.mode === 'openai' ? `${embedRoute.baseUrl}/embeddings` : `${embedRoute.url}/v1/embeddings`;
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
    if (embedRoute.mode === 'none') throw offline();
    if (texts.length > EMBEDDING_BATCH_SIZE) throw new Error(`embed: at most ${EMBEDDING_BATCH_SIZE} inputs per call`);
    const data = await withRetry(() => postJson(embeddingsUrl, embedRoute, { model, input: texts }, timeoutMs, fetchImpl));
    const rows = Array.isArray(data?.data) ? data.data : [];
    const out = new Array(texts.length);
    rows.forEach((row, i) => { out[Number.isInteger(row?.index) ? row.index : i] = row?.embedding; });
    if (out.some((vector) => !Array.isArray(vector) || vector.length === 0)) {
      throw new ApiError(`embedding reply has ${rows.length} vectors for ${texts.length} inputs`);
    }
    return out;
  }

  async function translateVia(activeRoute, text, translateModel, timeoutMs, target = 'en') {
    if (activeRoute.mode === 'none') throw offline();
    if (activeRoute.mode === 'gateway') {
      const payload = target === 'ko'
        ? { query: text, model: translateModel, target: 'ko' }
        : { query: text, model: translateModel };
      const data = await postJson(`${activeRoute.url}/v1/translate-query`, activeRoute, payload, timeoutMs, fetchImpl);
      return String(data?.translation ?? data?.translated ?? '').trim();
    }
    const body = translationRequest(text, translateModel, target);
    let data;
    try {
      data = await postJson(`${activeRoute.baseUrl}/chat/completions`, activeRoute, body, timeoutMs, fetchImpl);
    } catch (error) {
      // An older override model (gpt-4.1-mini) has no reasoning setting; ask again without it.
      if (!(error instanceof ApiError) || error.status !== 400 || !/reasoning/i.test(`${error.code} ${error.message}`)) throw error;
      const plain = { ...body };
      delete plain.reasoning_effort;
      data = await postJson(`${activeRoute.baseUrl}/chat/completions`, activeRoute, plain, timeoutMs, fetchImpl);
    }
    return String(data?.choices?.[0]?.message?.content ?? '').trim();
  }

  async function translate(query, translateModel, { timeoutMs = 10_000, target = 'en' } = {}) {
    const text = Array.from(String(query)).slice(0, TRANSLATION_MAX_QUERY_CHARS).join('');
    if (route.mode === 'none') throw offline();
    if (route.mode === 'codex') {
      try {
        const reply = await postCodexResponses({
          codex: route.codex,
          model: translateModel,
          instructions: translationPromptFor(target),
          userText: frameTranslationQuery(text),
          timeoutMs,
          fetchImpl,
        });
        if (reply) return reply;
      } catch {
        // Fall back to OpenAI API key or gateway on auth expiry, 429, or transient failure.
      }
      return translateVia(route.fallback, text, translateModel, timeoutMs, target);
    }
    return translateVia(route, text, translateModel, timeoutMs, target);
  }

  async function rerankVia(activeRoute, query, candidateLines, rerankModel, timeoutMs) {
    if (activeRoute.mode === 'none') throw offline();
    if (activeRoute.mode === 'gateway') {
      const data = await postJson(`${activeRoute.url}/v1/rerank`, activeRoute, { query, candidates: candidateLines, model: rerankModel }, timeoutMs, fetchImpl);
      return data;
    }
    const body = rerankRequest(query, candidateLines, rerankModel);
    let data;
    try {
      data = await postJson(`${activeRoute.baseUrl}/chat/completions`, activeRoute, body, timeoutMs, fetchImpl);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 400 || !/reasoning/i.test(`${error.code} ${error.message}`)) throw error;
      const plain = { ...body };
      delete plain.reasoning_effort;
      data = await postJson(`${activeRoute.baseUrl}/chat/completions`, activeRoute, plain, timeoutMs, fetchImpl);
    }
    const raw = String(data?.choices?.[0]?.message?.content ?? '').trim();
    const selected = parseRerankSelection(raw, candidateLines.length, candidateLines.length);
    return selected === null ? null : { selected };
  }

  async function rerank(query, candidateLines, rerankModel, { timeoutMs = 12_000 } = {}) {
    if (route.mode === 'none') throw offline();
    if (route.mode === 'codex') {
      try {
        const q = Array.from(String(query ?? '').trim()).slice(0, RERANK_MAX_QUERY_CHARS).join('');
        const lines = candidateLines.slice(0, RERANK_MAX_CANDIDATES).map((l) => String(l).slice(0, RERANK_MAX_CANDIDATE_CHARS));
        const raw = await postCodexResponses({
          codex: route.codex,
          model: rerankModel,
          instructions: RERANK_PROMPT,
          userText: `Q: ${q}\n${lines.join('\n')}`,
          timeoutMs,
          fetchImpl,
        });
        const selected = parseRerankSelection(raw, lines.length, lines.length);
        if (selected !== null) return { selected };
      } catch {
        // Fall back to OpenAI API key or gateway on auth expiry, 429, or transient failure.
      }
      return rerankVia(route.fallback, query, candidateLines, rerankModel, timeoutMs);
    }
    return rerankVia(route, query, candidateLines, rerankModel, timeoutMs);
  }

  return { route, model, embed, translate, rerank };
}
