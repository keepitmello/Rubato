// msearch 설정 한 군데. 다른 파일은 경로·이름을 여기서만 읽는다.
//
// 코드는 이 레포에, 색인 대상은 사용자의 메모리 저장소에 있다. 그래서 경로는 상수가 아니라
// 환경변수로 주입받고, 기본값은 rubato 의 메모리 레이아웃을 가리킨다.
//
// 환경변수 (전부 선택):
//   MSEARCH_ROOT              색인 대상 루트. 기본 ~/.rubato/memory/agents
//   MSEARCH_INCLUDE           검색할 상대 파일·폴더 경로의 JSON 배열. 기본 루트 전체
//   MSEARCH_EXCLUDE           추가로 제외할 상대경로 조각의 JSON 배열
//   MSEARCH_STATE_DIR         회상 로그·.env·색인 DB. 기본 <root>/../msearch-state
//   MSEARCH_DB                색인 SQLite 파일. 기본 <state>/msearch-<channel>.sqlite (채널마다 한 파일)
//   MSEARCH_INDEX             기본 msearch_idx (진단에 보이는 이름)
//   MSEARCH_CHANNEL           논리적 이름공간. 기본 rubato. 한 DB 에 여러 코퍼스를 나눠 담는다
//   MSEARCH_EMBEDDING_MODEL   기본 text-embedding-3-small
//   MSEARCH_TRANSLATE_MODEL   기본 gpt-6-luna
//   MSEARCH_ROUTE             검색 경로 (gateway | codex | openai). 미지정 시 ~/.rubato/rubato.jsonc 의 memory.search.route
//   MSEARCH_RERANK            기본 1 (선택적 경량 리랭킹). 0/off/false/none 이면 끈다
//   MSEARCH_RERANK_MODEL      기본 gpt-6-luna
//   OPENAI_API_KEY            있으면 OpenAI 를 직접 부른다. 없으면 Rubato AI 게이트웨이
//   RUBATO_AI_GATEWAY_URL     기본 https://rubato-ai-gateway.keepitmello.workers.dev. off/0/none/빈 값이면 끈다
//
// `ROO_MEMORY_*` 도 계속 읽는다. roo-channel 에서 넘어온 사람의 기존 설정이 그대로 살아야
// 하기 때문이다. 새 이름이 있으면 새 이름이 이긴다.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';

export const DEFAULT_GATEWAY_URL = 'https://rubato-ai-gateway.keepitmello.workers.dev';
export const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';
export const VALID_SEARCH_ROUTES = Object.freeze(['gateway', 'codex', 'openai']);
export const BASE_EXCLUDE_FRAGMENTS = Object.freeze([
  '_tech-notes/', '/backups/', '/backup/', '/.git/', '/runtime/',
]);

function pick(env, name, legacy, fallback) {
  const value = env[name];
  if (typeof value === 'string' && value.trim() !== '') return value;
  const old = legacy ? env[legacy] : undefined;
  if (typeof old === 'string' && old.trim() !== '') return old;
  return fallback;
}

export function homeOf(env = process.env) {
  return env.HOME || env.USERPROFILE || homedir();
}

function expandUser(value, home) {
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(home, value.slice(2));
  return value;
}

/** A JSON list of relative paths, or null when the variable is unset. */
export function relativePaths(env, name) {
  const raw = env[name];
  if (raw === undefined) return null;
  const value = JSON.parse(raw);
  const bad = (item) => typeof item !== 'string' || !item || path.isAbsolute(item) || /^[A-Za-z]:/.test(item)
    || item.split(/[\\/]/).includes('..');
  if (!Array.isArray(value) || value.some(bad)) throw new Error(`${name} must be a JSON list of relative paths`);
  return value;
}

const GATEWAY_OFF = new Set(['', '0', 'off', 'none', 'false', 'disabled']);

/** The gateway base URL, or null when RUBATO_AI_GATEWAY_URL turns it off (same rule as voice). */
export function resolveGatewayUrl(env) {
  if (!Object.hasOwn(env, 'RUBATO_AI_GATEWAY_URL')) return DEFAULT_GATEWAY_URL;
  const raw = String(env.RUBATO_AI_GATEWAY_URL ?? '').trim();
  return GATEWAY_OFF.has(raw.toLowerCase()) ? null : raw.replace(/\/+$/, '');
}

/**
 * The opaque id the gateway counts daily limits by — the same one voice sends: RUBATO_DEVICE_ID when it is
 * well formed, else a hash of this machine's host name and home folder.
 */
export function deviceId(env) {
  const explicit = String(env.RUBATO_DEVICE_ID ?? '').trim();
  if (/^[A-Za-z0-9._:-]{8,64}$/.test(explicit)) return explicit;
  const seed = `${hostname()}:${env.HOME ?? env.USERPROFILE ?? homedir()}`;
  return `rubato-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;
}

export function channelKey(channel) {
  return String(channel).replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || 'default';
}

/** Strip // and /* comments and trailing commas from JSONC so we stay zero-dependency. */
export function parseJsoncLite(raw) {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  const cleaned = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(cleaned);
}

export function normalizeSearchRoute(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (VALID_SEARCH_ROUTES.includes(v)) return v;
  return null;
}

/** Read `memory.search.{route, rerank}` from `~/.rubato/rubato.jsonc`, or defaults if missing/invalid. */
export function readRubatoSearchConfig(home, env = process.env) {
  const configFile = env.RUBATO_CONFIG_PATH?.trim()
    ? path.resolve(expandUser(env.RUBATO_CONFIG_PATH.trim(), home))
    : path.join(home, '.rubato', 'rubato.jsonc');
  try {
    const parsed = parseJsoncLite(readFileSync(configFile, 'utf8'));
    const search = parsed?.memory?.search;
    if (!search || typeof search !== 'object') return { route: null, rerank: null };
    return {
      route: normalizeSearchRoute(search.route),
      rerank: typeof search.rerank === 'boolean' ? search.rerank : null,
    };
  } catch {
    return { route: null, rerank: null };
  }
}

/** Every path and name msearch uses, resolved once from the environment. */
export function loadConfig(env = process.env) {
  const home = homeOf(env);
  const explicitRoot = pick(env, 'MSEARCH_ROOT', 'ROO_MEMORY_ROOT', null);
  const explicitMemoryHome = typeof env.RUBATO_MEMORY_HOME === 'string' && env.RUBATO_MEMORY_HOME.trim() !== ''
    ? path.resolve(expandUser(env.RUBATO_MEMORY_HOME.trim(), home))
    : null;
  const memoryRoot = explicitRoot !== null
    ? path.resolve(expandUser(explicitRoot, home))
    : path.join(explicitMemoryHome ?? path.join(home, '.rubato', 'memory'), 'agents');
  const sharingRoot = explicitRoot !== null
    ? path.dirname(memoryRoot)
    : (explicitMemoryHome ?? path.join(home, '.rubato', 'memory'));
  const stateDir = path.resolve(expandUser(pick(env, 'MSEARCH_STATE_DIR', 'ROO_STATE_DIR', path.join(path.dirname(memoryRoot), 'msearch-state')), home));
  const include = relativePaths(env, 'MSEARCH_INCLUDE');
  const channel = pick(env, 'MSEARCH_CHANNEL', 'ROO_MEMORY_CHANNEL', 'rubato');
  const key = channelKey(channel);
  const indexName = pick(env, 'MSEARCH_INDEX', 'ROO_MEMORY_INDEX', 'msearch_idx');
  const gateway = resolveGatewayUrl(env);
  const fileSearch = readRubatoSearchConfig(home, env);
  const searchRoute = normalizeSearchRoute(env.MSEARCH_ROUTE) ?? fileSearch.route;
  const searchRerank = fileSearch.rerank;
  return {
    env,
    home,
    memoryRoot,
    sharingRoot,
    stateDir,
    dbPath: path.resolve(expandUser(pick(env, 'MSEARCH_DB', null, path.join(stateDir, `msearch-${key}.sqlite`)), home)),
    include,
    excludeFragments: [...BASE_EXCLUDE_FRAGMENTS, ...(relativePaths(env, 'MSEARCH_EXCLUDE') ?? [])],
    channel,
    channelKey: key,
    indexName,
    intentIndexName: env.MSEARCH_INTENT_INDEX || `${indexName}_intent`,
    keyPrefix: pick(env, 'MSEARCH_KEY_PREFIX', 'ROO_MEMORY_KEY_PREFIX', `msearch:memory:channel:${key}:`),
    intentKeyPrefix: `msearch:intent:channel:${key}:`,
    embeddingModel: pick(env, 'MSEARCH_EMBEDDING_MODEL', 'ROO_MEMORY_EMBEDDING_MODEL', DEFAULT_EMBEDDING_MODEL),
    topK: Number.parseInt(pick(env, 'MSEARCH_TOP_K', 'ROO_MEMORY_TOP_K', '30'), 10),
    returnK: Number.parseInt(pick(env, 'MSEARCH_RETURN_K', 'ROO_MEMORY_RETURN_K', '3'), 10),
    maxVectorDistance: Number.parseFloat(pick(env, 'MSEARCH_MAX_VECTOR_DISTANCE', 'ROO_MEMORY_MAX_VECTOR_DISTANCE', '0.62')),
    gatewayUrl: gateway,
    searchRoute,
    searchRerank,
  };
}

export function statePath(config, name) {
  return path.join(config.stateDir, name);
}

/** What `--doctor` shows as the resolved configuration. */
export function describe(config, api) {
  return [
    `  root      ${config.memoryRoot}`,
    `  state     ${config.stateDir}`,
    `  db        ${config.dbPath}`,
    `  index     ${config.indexName}`,
    `  intent    ${config.intentIndexName}`,
    `  channel   ${config.channel}`,
    `  embedding ${config.embeddingModel}`,
    ...(api ? [`  api       ${api.mode === 'codex'
      ? `Codex 구독 우선 (번역·리랭킹) → ${api.fallbackMode === 'openai' ? 'OpenAI 키' : api.fallbackMode === 'gateway' ? `게이트웨이 (${config.gatewayUrl})` : '없음'}`
      : api.mode === 'openai'
        ? 'OpenAI (OPENAI_API_KEY)'
        : api.mode === 'gateway'
          ? `Rubato AI gateway (${config.gatewayUrl})`
          : '없음 (키 없음, 게이트웨이 꺼짐)'}`] : []),
    ...(api && 'rerank' in api ? [`  rerank    ${api.rerank ? `${api.rerankModel} (선택적)` : '꺼짐 (MSEARCH_RERANK=0)'}`] : []),
  ].join('\n');
}
