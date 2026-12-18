// 검색 명령: 인자 읽기 → 색인 따라잡기 → 범위 정하기 → 원문·영어로 찾기 → 합의 기록 → 출력.

import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import { createAiClient } from './ai.mjs';
import { requestSharedMemory, shareRoute } from './authority.mjs';
import { cpSlice } from './chunk.mjs';
import { loadConfig, statePath } from './config.mjs';
import { isStale, runIndex } from './indexer.mjs';
import * as intent from './intent.mjs';
import { bm25Tokens, extractAnchors, isIntentOnlyToken } from './query.mjs';
import { EMPTY_PROJECT, inScopes, NO_STORE, resolveStore, searchScopes, USER_STORE } from './scope.mjs';
import { rerankCandidates } from './rerank.mjs';
import {
  answerSymptomHits, formatContext, jsonContext, mergeRanked, searchMemories, selectResultAmount,
} from './search.mjs';
import { openStore } from './store.mjs';
import { englishQuery } from './translate.mjs';

export const SCOPE_NOTICES = {
  [NO_STORE]: '(이 폴더에는 프로젝트 기억 저장소가 없어 사용자에 대한 기억만 찾았다. 모든 프로젝트를 보려면 -a.)',
  [EMPTY_PROJECT]: '(이 프로젝트에는 아직 색인된 기억이 없어 사용자에 대한 기억만 찾았다. 다른 프로젝트까지 보려면 -a.)',
};

const USAGE = 'usage: msearch [-h] [--all] [--scope ID] [--user] [--list-scopes] [--limit LIMIT] [--json] [query ...]';

export class UsageError extends Error {}

/** argparse 와 같은 모양: 옵션은 어디에 와도 되고, `--` 뒤는 전부 질의다. */
export function parseSearchArgs(argv, defaultLimit = 3) {
  const args = { query: [], all: false, scope: null, user: false, listScopes: false, limit: defaultLimit, json: false };
  const takeValue = (name, inline, rest) => {
    if (inline !== undefined) return inline;
    if (!rest.length) throw new UsageError(`argument ${name}: expected one argument`);
    return rest.shift();
  };
  const setLimit = (value) => {
    if (!/^-?\d+$/.test(String(value).trim())) throw new UsageError(`argument --limit/-k: invalid int value: '${value}'`);
    args.limit = Number.parseInt(value, 10);
  };
  const rest = [...argv];
  let onlyQuery = false;
  while (rest.length) {
    const arg = rest.shift();
    if (onlyQuery || arg === '-' || !arg.startsWith('-') || /^-\d/.test(arg)) { args.query.push(arg); continue; }
    if (arg === '--') { onlyQuery = true; continue; }
    if (arg.startsWith('--')) {
      const [name, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
      if (name === '--all') args.all = true;
      else if (name === '--user') args.user = true;
      else if (name === '--json') args.json = true;
      else if (name === '--list-scopes') args.listScopes = true;
      else if (name === '--scope') args.scope = takeValue('--scope', inline, rest);
      else if (name === '--limit') setLimit(takeValue('--limit/-k', inline, rest));
      else throw new UsageError(`unrecognized arguments: ${arg}`);
      continue;
    }
    // 짧은 옵션 묶음: -au, -k5, -k 5
    const letters = arg.slice(1);
    for (let i = 0; i < letters.length; i += 1) {
      const letter = letters[i];
      if (letter === 'a') args.all = true;
      else if (letter === 'u') args.user = true;
      else if (letter === 'k') {
        const inline = letters.slice(i + 1);
        setLimit(takeValue('--limit/-k', inline || undefined, rest));
        break;
      } else throw new UsageError(`unrecognized arguments: ${arg}`);
    }
  }
  return args;
}

export function scopeFilter(memories, scopes) {
  return memories.filter((memory) => inScopes(String(memory.rel_path ?? ''), scopes));
}

/** 합의 기록을 고를 프로젝트 저장소. 전체면 null, 사용자 저장소뿐이면 ''. */
export function projectScope(scopes) {
  if (scopes === null) return null;
  const projects = [...scopes].filter((scope) => scope !== USER_STORE).sort();
  return projects.length ? projects[0] : '';
}

/** CLI 검색 기록 — 무엇을 찾았고 무엇이 돌아왔나. 빈 결과도 남긴다. 실패해도 검색은 막지 않는다. */
export function logRecall(config, query, memories, caller = 'cli') {
  const env = config.env;
  if ((env.MSEARCH_RECALL_LOG ?? '1') === '0' || (env.ROO_RECALL_LOG ?? '1') === '0') return;
  try {
    const entry = {
      ts: localIsoSeconds(new Date()),
      caller,
      query: cpSlice(query, 0, 200),
      hits: memories.map((memory) => ({
        key: String(memory.key ?? ''),
        rel_path: String(memory.rel_path ?? ''),
        section: cpSlice(String(memory.section ?? ''), 0, 80),
        rank_score: memory.rank_score ?? null,
      })),
    };
    mkdirSync(config.stateDir, { recursive: true });
    appendFileSync(statePath(config, 'recall-log.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {}
}

function localIsoSeconds(date) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const local = new Date(date.getTime() + offset * 60_000).toISOString().slice(0, 19);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** 한 검색 실행이 함께 쓰는 것들: 색인, API, 질의 임베딩 캐시. */
export function createSearchContext({ config, store, ai, now = Date.now() }) {
  const pending = new Map();
  return {
    config, store, ai, now,
    keyPrefix: config.keyPrefix,
    /** 한 질의의 임베딩은 한 번만 받는다 — 기억 검색과 intent 검색이 같은 벡터를 쓴다. 디스크에도 둔다. */
    queryVector(text) {
      const input = cpSlice(text, 0, 2000);
      if (!pending.has(input)) {
        pending.set(input, (async () => {
          const model = config.embeddingModel;
          const cached = store.cachedQuery(model, input);
          if (cached) return cached;
          try {
            const [vector] = await ai.embed([input], { timeoutMs: 15_000 });
            const array = Float32Array.from(vector);
            try { store.cacheQuery(model, input, array); } catch {}
            return array;
          } catch {
            return null;
          }
        })());
      }
      return pending.get(input);
    },
  };
}

export async function searchResults(context, query, english, limit, scopes) {
  // 좁힐 때는 후보를 넉넉하게 뽑는다. 랭킹을 끝낸 뒤 걸러내면 다른 저장소가 상위를 차지한 만큼 빈다.
  const fetch = scopes === null ? Math.max(limit * 5, 15) : Math.max(limit * 8, 40);
  const [original, translated] = await Promise.all([
    searchMemories(context, query, fetch),
    english.then((text) => (text === null ? null : searchMemories(context, text, fetch, { original: false }))),
  ]);
  let found = scopeFilter(original, scopes);
  if (translated !== null) found = mergeRanked(found, scopeFilter(translated, scopes));
  if (context.ai && context.ai.route?.mode !== 'none' && typeof context.ai.rerank === 'function') {
    const reranked = await rerankCandidates(query, found, {
      env: context.config.env,
      config: context.config,
      now: context.now,
      limit,
      rerank: (q, candidates, model) => context.ai.rerank(q, candidates, model),
    });
    if (reranked !== null) return reranked;
  }
  return selectResultAmount(found, limit);
}

/** 현재 저장소의 프로젝트 루트들에 있는 합의 기록. 기억 랭킹과 섞지 않는다. 실패는 빈 결과다. */
export async function searchIntents(context, query, scope) {
  try {
    const anchors = extractAnchors(query);
    const tokens = bm25Tokens(query, anchors).filter((token) => [...token].length > 1 && !isIntentOnlyToken(token));
    let rootIds = null;
    if (scope !== null) {
      rootIds = intent.storeRoots(context.config.memoryRoot, scope).map(intent.rootId);
      if (!rootIds.length) return [];
    }
    const vector = await context.queryVector(query);
    return intent.searchIntents(context.store, tokens, () => vector, rootIds);
  } catch {
    return [];
  }
}

export async function searchIntentsAnyLanguage(context, query, english, scope) {
  const [found, translated] = await Promise.all([
    searchIntents(context, query, scope),
    english.then((text) => (text === null ? null : searchIntents(context, text, scope))),
  ]);
  if (translated === null) return found;
  const best = new Map(found.map((item) => [item.fields.path ?? '', item]));
  for (const item of translated) {
    const owner = item.fields.path ?? '';
    if (!best.has(owner) || item.score > best.get(owner).score) best.set(owner, item);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, intent.RETURN_K);
}

/**
 * 검색 직전에 색인이 메모리보다 뒤처졌는지 보고 따라잡는다. 평상시 비용은 수십 ms 다.
 * 갱신이 실패하면 결과는 그대로 주되 경고는 반드시 남긴다 — 숨기면 지운 답이 최신인 척 돌아온다.
 */
export async function ensureIndexFresh({ config, store, ai, stderr, quiet = true }) {
  const flag = String(config.env.MSEARCH_NO_AUTOINDEX ?? '').trim();
  if (flag !== '' && flag !== '0') return false;
  if (!isStale(store, config)) return false;
  if (!quiet) stderr.write('색인이 뒤처져 있어 갱신합니다...\n');
  try {
    const result = await runIndex({ config, store, ai, incremental: true, log: quiet ? () => {} : (line) => stderr.write(`${line}\n`) });
    if (result.failures.length) stderr.write(`msearch: 색인 갱신 실패 — 결과가 낡았을 수 있다: ${result.failures.at(-1)}\n`);
  } catch (error) {
    stderr.write(`msearch: 색인 갱신 실패 — 결과가 낡았을 수 있다: ${error?.message ?? error}\n`);
  }
  return true;
}

/** List currently indexed scopes in the local store (auto-indexing if stale). */
export async function listLocalIndexedScopes({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const config = loadConfig(env);
  const store = await openStore(config);
  try {
    const ai = createAiClient(config, { fetchImpl });
    const warnings = [];
    await ensureIndexFresh({
      config,
      store,
      ai,
      stderr: { write: (line) => warnings.push(String(line).trim()) },
      quiet: true,
    });
    return {
      scopes: store.indexedScopes(),
      ...(warnings.filter(Boolean).length ? { warning: warnings.filter(Boolean).join('\n') } : {}),
    };
  } finally {
    store.close();
  }
}

/**
 * Run a local msearch query restricted to `scopes` (Set<string> | null) and return sanitized
 * structured items plus rendered text. Used by both the CLI and host authority dispatch.
 */
export async function executeLocalSearch({
  query,
  scopes,
  limit,
  json = false,
  includeIntents = false,
  cwd = process.cwd(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  notice = null,
  caller = 'cli',
}) {
  const config = loadConfig(env);
  const effectiveLimit = Number.isInteger(limit) && limit >= 0 ? limit : config.returnK;
  const store = await openStore(config);
  try {
    const ai = createAiClient(config, { fetchImpl });
    const warnings = [];
    await ensureIndexFresh({
      config,
      store,
      ai,
      stderr: { write: (line) => warnings.push(String(line).trim()) },
      quiet: true,
    });
    const indexedScopes = store.indexedScopes();
    const context = createSearchContext({ config, store, ai });
    const english = englishQuery(query, {
      env,
      cachePath: statePath(config, 'query-translations.json'),
      translate: (text, model) => ai.translate(text, model),
    });
    void context.queryVector(query);
    const intentScope = includeIntents ? projectScope(scopes) : '';
    const [memories, intents] = await Promise.all([
      searchResults(context, query, english, effectiveLimit, scopes),
      !includeIntents || json || intentScope === '' ? [] : searchIntentsAnyLanguage(context, query, english, intentScope),
    ]);
    const filtered = scopeFilter(memories, scopes);
    logRecall(config, query, filtered, caller);
    const warning = warnings.filter(Boolean).join('\n') || undefined;
    if (!filtered.length) {
      const empty = notice === null ? 'NO RELEVANT MEMORY' : `NO RELEVANT MEMORY\n\n${SCOPE_NOTICES[notice]}`;
      return {
        text: includeIntents ? intent.render(empty, intents, cwd) : empty,
        items: [],
        intents,
        indexedScopes,
        notice,
        ...(warning ? { warning } : {}),
      };
    }
    const answered = answerSymptomHits(filtered, config.memoryRoot);
    const items = JSON.parse(jsonContext(answered));
    let rendered = formatContext(answered, true);
    if (notice !== null) rendered = `${rendered}\n\n${SCOPE_NOTICES[notice]}`;
    return {
      text: includeIntents ? intent.render(rendered, intents, cwd) : rendered,
      items,
      intents,
      indexedScopes,
      notice,
      ...(warning ? { warning } : {}),
    };
  } finally {
    store.close();
  }
}

function writeRemoteSearchOutput(res, { json, stdout, stderr }) {
  if (typeof res?.warning === 'string' && res.warning.trim()) stderr.write(`${res.warning.trim()}\n`);
  if (json) {
    const items = Array.isArray(res?.items) ? res.items : [];
    stdout.write(`${JSON.stringify(items, null, 2)}\n`);
    return;
  }
  const text = typeof res?.text === 'string' && res.text.trim() ? res.text : 'NO RELEVANT MEMORY';
  stdout.write(`${text}\n`);
}

function mergeClientItems(localItems, remoteItems, limit) {
  const byPath = new Map();
  for (const item of [...localItems, ...remoteItems]) {
    if (!item || typeof item !== 'object') continue;
    const rel = String(item.rel_path ?? '');
    if (!rel) continue;
    const score = Number(item.score ?? item.rank_score ?? 0);
    const prev = byPath.get(rel);
    if (!prev || score > Number(prev.score ?? prev.rank_score ?? 0)) {
      byPath.set(rel, item);
    }
  }
  const sorted = [...byPath.values()].sort((a, b) => Number(b.score ?? b.rank_score ?? 0) - Number(a.score ?? a.rank_score ?? 0));
  return limit >= 0 ? sorted.slice(0, limit) : sorted;
}

/** `msearch [query]` 한 번. 종료 코드를 돌린다. */
export async function runSearchCli(argv, {
  env = process.env, cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr, fetchImpl = globalThis.fetch,
  shareRouteImpl = shareRoute, requestSharedMemoryImpl = requestSharedMemory,
} = {}) {
  const config = loadConfig(env);
  let args;
  try {
    args = parseSearchArgs(argv, config.returnK);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    stderr.write(`${USAGE}\nmsearch: error: ${error.message}\n`);
    return 2;
  }

  let route;
  try {
    route = shareRouteImpl(config.sharingRoot, cwd);
  } catch (error) {
    stderr.write(`msearch: ${error?.message ?? error}\n`);
    return 1;
  }

  if (route?.mode === 'client') {
    const localRaw = route.project ? null : resolveStore(cwd, config.memoryRoot, config.home);
    const localProject = localRaw && localRaw !== USER_STORE ? localRaw : null;

    if (args.listScopes) {
      let remote;
      try {
        remote = await requestSharedMemoryImpl(config.sharingRoot, cwd, { op: 'search', listScopes: true });
      } catch (error) {
        stderr.write(`msearch: ${error?.message ?? error}\n`);
        return 1;
      }
      const remoteScopes = Array.isArray(remote?.scopes) ? remote.scopes.filter((s) => typeof s === 'string') : [];
      let scopes;
      let here;
      if (route.project) {
        const allowed = new Set([route.project, USER_STORE]);
        scopes = remoteScopes.filter((s) => allowed.has(s));
        here = route.project;
      } else {
        let localHasProject = false;
        if (localProject) {
          const localListed = await listLocalIndexedScopes({ env, fetchImpl });
          localHasProject = localListed.scopes.includes(localProject);
        }
        scopes = [...new Set([
          ...(localHasProject && localProject ? [localProject] : []),
          ...remoteScopes.filter((s) => s === USER_STORE),
        ])].sort();
        here = localProject;
      }
      if (!scopes.length) {
        stdout.write('(색인된 저장소 없음 — msearch --index 를 먼저)\n');
        return 1;
      }
      for (const scope of scopes) {
        const note = scope === USER_STORE ? '  (사용자에 대한 기억, 기본 검색에 늘 포함)' : '';
        stdout.write(`${scope === here ? '* ' : '  '}${scope}${note}\n`);
      }
      return 0;
    }

    const query = args.query.join(' ').trim();
    if (!query) {
      stderr.write('query is required\n');
      return 2;
    }

    // Linked client project: route all allowed searches to the host.
    if (route.project) {
      if (args.scope && args.scope !== USER_STORE && args.scope !== route.project) {
        stderr.write(`msearch: access denied: store '${args.scope}' is not granted for this shared memory session\n`);
        return 1;
      }
      let remote;
      try {
        remote = await requestSharedMemoryImpl(config.sharingRoot, cwd, {
          op: 'search',
          query,
          scope: args.user ? 'user' : args.all ? 'all' : 'project',
          limit: args.limit,
          json: args.json,
          ...(args.scope ? { scopeId: args.scope } : {}),
        });
      } catch (error) {
        stderr.write(`msearch: ${error?.message ?? error}\n`);
        return 1;
      }
      writeRemoteSearchOutput(remote, { json: args.json, stdout, stderr });
      return 0;
    }

    // Unlinked client project: user.shared comes from the host; local project stays local;
    // unrelated projects (local or host) are never searched or leaked, even with -a.
    if (args.scope) {
      if (args.scope === USER_STORE) {
        let remote;
        try {
          remote = await requestSharedMemoryImpl(config.sharingRoot, cwd, {
            op: 'search',
            query,
            scope: 'user',
            scopeId: USER_STORE,
            limit: args.limit,
            json: args.json,
          });
        } catch (error) {
          stderr.write(`msearch: ${error?.message ?? error}\n`);
          return 1;
        }
        writeRemoteSearchOutput(remote, { json: args.json, stdout, stderr });
        return 0;
      }
      if (localProject && args.scope === localProject) {
        const localRes = await executeLocalSearch({
          query,
          scopes: new Set([localProject]),
          limit: args.limit,
          json: args.json,
          includeIntents: !args.json,
          cwd,
          env,
          fetchImpl,
        });
        writeRemoteSearchOutput(localRes, { json: args.json, stdout, stderr });
        return 0;
      }
      stderr.write(`msearch: access denied: store '${args.scope}' is not granted for this folder\n`);
      return 1;
    }

    if (args.user) {
      let remote;
      try {
        remote = await requestSharedMemoryImpl(config.sharingRoot, cwd, {
          op: 'search',
          query,
          scope: 'user',
          limit: args.limit,
          json: args.json,
        });
      } catch (error) {
        stderr.write(`msearch: ${error?.message ?? error}\n`);
        return 1;
      }
      writeRemoteSearchOutput(remote, { json: args.json, stdout, stderr });
      return 0;
    }

    // Unlinked default or -a: host user.shared (mandatory — no fallback on failure) + local project only.
    let remote;
    try {
      remote = await requestSharedMemoryImpl(config.sharingRoot, cwd, {
        op: 'search',
        query,
        scope: 'user',
        limit: args.limit,
        json: args.json,
      });
    } catch (error) {
      stderr.write(`msearch: ${error?.message ?? error}\n`);
      return 1;
    }
    const remoteItems = scopeFilter(Array.isArray(remote?.items) ? remote.items : [], new Set([USER_STORE]));
    if (typeof remote?.warning === 'string' && remote.warning.trim()) stderr.write(`${remote.warning.trim()}\n`);

    if (!localProject) {
      if (args.json) {
        stdout.write(`${JSON.stringify(remoteItems, null, 2)}\n`);
        return 0;
      }
      const notice = args.all ? null : NO_STORE;
      let rendered = remoteItems.length ? formatContext(remoteItems, true) : 'NO RELEVANT MEMORY';
      if (notice !== null) rendered = `${rendered}\n\n${SCOPE_NOTICES[notice]}`;
      stdout.write(`${rendered}\n`);
      return 0;
    }

    const hasLocalStoreDir = existsSync(path.join(config.memoryRoot, localProject));
    const localRes = hasLocalStoreDir
      ? await executeLocalSearch({
          query,
          scopes: new Set([localProject]),
          limit: args.limit,
          json: args.json,
          includeIntents: !args.json,
          cwd,
          env,
          fetchImpl,
        })
      : { items: [], intents: [], indexedScopes: [], warning: undefined };
    if (localRes.warning) stderr.write(`${localRes.warning}\n`);
    const merged = mergeClientItems(
      scopeFilter(localRes.items, new Set([localProject])),
      remoteItems,
      args.limit,
    );
    if (args.json) {
      stdout.write(`${JSON.stringify(merged, null, 2)}\n`);
      return 0;
    }
    const notice = args.all || localRes.indexedScopes.includes(localProject) ? null : EMPTY_PROJECT;
    let rendered = merged.length ? formatContext(merged, true) : 'NO RELEVANT MEMORY';
    if (notice !== null) rendered = `${rendered}\n\n${SCOPE_NOTICES[notice]}`;
    stdout.write(`${intent.render(rendered, localRes.intents, cwd)}\n`);
    return 0;
  }

  const store = await openStore(config);
  try {
    const ai = createAiClient(config, { fetchImpl });
    // Host mode never routes back to clients; mapped host roots (including non-git) bind directly.
    const current = () => (route?.mode === 'host' && route.project ? route.project : resolveStore(cwd, config.memoryRoot, config.home));
    if (args.listScopes) {
      const scopes = store.indexedScopes();
      if (!scopes.length) {
        stdout.write('(색인된 저장소 없음 — msearch --index 를 먼저)\n');
        return 1;
      }
      const here = current();
      for (const scope of scopes) {
        const note = scope === USER_STORE ? '  (사용자에 대한 기억, 기본 검색에 늘 포함)' : '';
        stdout.write(`${scope === here ? '* ' : '  '}${scope}${note}\n`);
      }
      return 0;
    }
    const query = args.query.join(' ').trim();
    if (!query) {
      stderr.write('query is required\n');
      return 2;
    }
    await ensureIndexFresh({ config, store, ai, stderr, quiet: args.json });
    const { scopes, notice } = args.all || args.scope || args.user
      ? searchScopes(null, [], { everything: args.all, scope: args.scope, userOnly: args.user })
      : searchScopes(current(), store.indexedScopes());
    const context = createSearchContext({ config, store, ai });
    // 번역과 원문 임베딩을 함께 띄운다. 영어 표현은 번역이 오는 대로 따로 찾는다.
    const english = englishQuery(query, {
      env, cachePath: statePath(config, 'query-translations.json'), translate: (text, model) => ai.translate(text, model),
    });
    void context.queryVector(query);
    const intentScope = projectScope(scopes);
    const [memories, intents] = await Promise.all([
      searchResults(context, query, english, args.limit, scopes),
      args.json || intentScope === '' ? [] : searchIntentsAnyLanguage(context, query, english, intentScope),
    ]);
    if (!memories.length) {
      logRecall(config, query, []);
      const empty = notice === null ? 'NO RELEVANT MEMORY' : `NO RELEVANT MEMORY\n\n${SCOPE_NOTICES[notice]}`;
      stdout.write(`${args.json ? '[]' : intent.render(empty, intents, cwd)}\n`);
      return 0;
    }
    logRecall(config, query, memories);
    const answered = answerSymptomHits(memories, config.memoryRoot);
    if (args.json) {
      stdout.write(`${jsonContext(answered)}\n`);
    } else {
      let rendered = formatContext(answered, true);
      if (notice !== null) rendered = `${rendered}\n\n${SCOPE_NOTICES[notice]}`;
      stdout.write(`${intent.render(rendered, intents, cwd)}\n`);
    }
    return 0;
  } finally {
    store.close();
  }
}

/** `msearch --index` / `--reindex`. */
export async function runIndexCli({ incremental, env = process.env, stdout = process.stdout, stderr = process.stderr, fetchImpl = globalThis.fetch } = {}) {
  const config = loadConfig(env);
  const store = await openStore(config);
  try {
    const ai = createAiClient(config, { fetchImpl });
    if (ai.route.mode === 'gateway') stdout.write(`embedding via Rubato AI gateway (${config.gatewayUrl}) — no OPENAI_API_KEY set\n`);
    const result = await runIndex({
      config, store, ai, incremental,
      log: (line) => stdout.write(`${line}\n`),
      warn: (line) => stderr.write(`${line}\n`),
    });
    return result.failures.length ? 1 : 0;
  } finally {
    store.close();
  }
}

