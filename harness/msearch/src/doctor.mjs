// msearch 가 돌 수 있는 상태인지 보고, 아니면 다음 한 걸음을 알려준다.
//
// 검색은 Node 내장 SQLite(FTS5)와 임베딩 위에서 돈다. 설치할 것은 없다. 임베딩은 사용자의
// OPENAI_API_KEY 가 있으면 OpenAI 로, 없으면 Rubato AI 게이트웨이로 간다. 임베딩 길이 막혀도
// 어휘 검색은 돌지만, 그 사실이 "기억이 없음" 과 구분되게 여기서 따로 말한다.

import { existsSync } from 'node:fs';

import { apiRoute } from './ai.mjs';
import { describe, loadConfig } from './config.mjs';
import { corpusFiles } from './corpus.mjs';
import { corpus as intentCorpus } from './intent.mjs';
import { loadSqlite, openStore } from './store.mjs';
import { rerankEnabled, rerankModel } from './rerank.mjs';
import { translationModel } from './translate.mjs';

export const MIN_NODE = [22, 13];

export function nodeVersionOk(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

async function checkSqlite() {
  if (!nodeVersionOk()) {
    return { id: 'sqlite', status: 'fail', label: `Node ${process.versions.node}`, detail: `Node ${MIN_NODE.join('.')}+ 필요 (node:sqlite). Rubato 앱에 든 Node 를 쓰거나 Node 24 를 깐다.` };
  }
  try {
    const { DatabaseSync } = await loadSqlite();
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE VIRTUAL TABLE t USING fts5(x)');
    const version = db.prepare('SELECT sqlite_version() AS v').get().v;
    db.close();
    return { id: 'sqlite', status: 'ok', label: `Node ${process.versions.node} + SQLite ${version} (FTS5)` };
  } catch (error) {
    return { id: 'sqlite', status: 'fail', label: 'node:sqlite FTS5 를 못 연다', detail: String(error?.message ?? error) };
  }
}

/** 게이트웨이가 응답하는가. 쿼터를 쓰지 않는 상태 확인만 한다. */
export async function probeGateway(url, fetchImpl = globalThis.fetch) {
  try {
    const response = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'rubato-msearch/1' } });
    return { reachable: response.ok, status: response.status };
  } catch (error) {
    return { reachable: false, status: 0, error: String(error?.message ?? error) };
  }
}

async function checkApi(config, fetchImpl) {
  const route = apiRoute(config);
  if (route.mode === 'codex') {
    const fb = route.fallback;
    if (fb.mode === 'openai') {
      return { route, check: { id: 'api', status: 'ok', label: 'Codex 구독 우선 (번역·리랭킹) + OpenAI 키 (임베딩·폴백)' } };
    }
    if (fb.mode === 'gateway') {
      const probe = await probeGateway(config.gatewayUrl, fetchImpl);
      if (probe.reachable) {
        return { route, check: { id: 'api', status: 'ok', label: `Codex 구독 우선 (번역·리랭킹) + 게이트웨이 (${config.gatewayUrl})` } };
      }
      return {
        route,
        check: { id: 'api', status: 'warn', label: `Codex 구독 우선 (게이트웨이 응답 없음: ${config.gatewayUrl})`, detail: '임베딩은 게이트웨이가 열리면 재개된다.' },
      };
    }
    return { route, check: { id: 'api', status: 'warn', label: 'Codex 구독 (임베딩 폴백 없음)', detail: '임베딩은 API 키 또는 게이트웨이가 필요하다.' } };
  }
  if (route.mode === 'openai') {
    return { route, check: { id: 'api', status: 'ok', label: 'OPENAI_API_KEY (OpenAI 직접 호출)' } };
  }
  if (route.mode === 'none') {
    return { route, check: { id: 'api', status: 'warn', label: '임베딩 길 없음 (OPENAI_API_KEY 없음, 게이트웨이 꺼짐)', detail: `어휘 검색만 돈다. export OPENAI_API_KEY=sk-...   또는 RUBATO_AI_GATEWAY_URL 을 지운다` } };
  }
  const probe = await probeGateway(config.gatewayUrl, fetchImpl);
  if (probe.reachable) {
    return { route, check: { id: 'api', status: 'ok', label: `Rubato AI 게이트웨이 (${config.gatewayUrl})`, detail: 'OPENAI_API_KEY 없이 공용 게이트웨이로 임베딩·번역한다.' } };
  }
  const why = probe.status ? ` (HTTP ${probe.status})` : probe.error ? ` (${probe.error})` : '';
  return {
    route,
    check: {
      id: 'api', status: 'warn', label: `Rubato AI 게이트웨이 응답 없음 (${config.gatewayUrl})${why}`,
      detail: `어휘 검색만 돈다. 내 키를 쓰려면 export OPENAI_API_KEY=sk-...   또는\n         echo 'OPENAI_API_KEY=sk-...' >> ${config.stateDir}/.env`,
    },
  };
}

/** 진단 결과 하나. 온보딩 화면·CLI 가 같은 모양을 읽는다. */
export async function doctorReport({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const config = loadConfig(env);
  const checks = [];
  const sqlite = await checkSqlite();
  checks.push(sqlite);
  const { route, check: api } = await checkApi(config, fetchImpl);
  checks.push(api);

  let corpusCount = 0;
  let intentCount = 0;
  if (!existsSync(config.memoryRoot)) {
    checks.push({ id: 'corpus', status: 'warn', label: `색인 대상 없음 (${config.memoryRoot})`, detail: '메모리에 기록이 쌓이면 채워진다. MSEARCH_ROOT 로 다른 경로를 지정할 수 있다.' });
  } else {
    corpusCount = corpusFiles(config).length;
    intentCount = intentCorpus(config.memoryRoot).length;
    checks.push(corpusCount === 0
      ? { id: 'corpus', status: 'warn', label: `색인 대상 0개 (${config.memoryRoot})`, detail: '메모리에 기록이 쌓이면 채워진다.' }
      : { id: 'corpus', status: 'ok', label: `색인 대상 ${corpusCount}개 마크다운 + 합의 기록 ${intentCount}개 (${config.memoryRoot})` });
  }

  const index = { files: 0, chunks: 0, vectors: 0, intents: 0, pending: 0 };
  let indexError = null;
  if (sqlite.status === 'ok' && existsSync(config.dbPath)) {
    try {
      const store = await openStore(config);
      try {
        index.files = store.fileCount();
        index.chunks = store.chunkCount();
        index.vectors = store.get('SELECT count(*) AS n FROM chunks WHERE ns = ? AND vector IS NOT NULL', store.ns).n;
        index.intents = store.get('SELECT count(DISTINCT path) AS n FROM intent_chunks WHERE ns = ?', store.ns).n;
        index.pending = store.get('SELECT count(*) AS n FROM files WHERE ns = ? AND retry_after > 0', store.ns).n;
      } finally {
        store.close();
      }
    } catch (error) {
      indexError = String(error?.message ?? error);
    }
  }
  if (indexError !== null) {
    checks.push({ id: 'index', status: 'fail', label: `색인 DB 를 못 연다 (${config.dbPath})`, detail: indexError });
  } else if (index.chunks === 0) {
    checks.push({ id: 'index', status: 'warn', label: '색인 아직 없음', detail: corpusCount ? '첫 검색이 알아서 만든다. 미리 만들려면: msearch --index' : '색인할 기록이 쌓이면 첫 검색이 만든다.' });
  } else {
    const missing = index.chunks - index.vectors;
    checks.push({
      id: 'index', status: missing ? 'warn' : 'ok',
      label: `색인 파일 ${index.files}개 · 조각 ${index.chunks}개 · 합의 기록 ${index.intents}개 (${config.dbPath})`,
      ...(missing ? { detail: `조각 ${missing}개가 아직 임베딩이 없다 (어휘 검색만). 임베딩 길이 열리면 다음 검색이 채운다.` } : {}),
    });
  }
  return {
    ok: !checks.some((check) => check.status === 'fail'),
    ready: sqlite.status === 'ok',
    semantic: api.status === 'ok',
    api: {
      mode: route.mode,
      ...(route.mode === 'codex' ? { fallbackMode: route.fallback.mode } : {}),
      gatewayUrl: config.gatewayUrl,
      translateModel: translationModel(env),
      rerank: rerankEnabled(env, config),
      rerankModel: rerankModel(env),
      embeddingModel: config.embeddingModel,
    },
    paths: { root: config.memoryRoot, state: config.stateDir, db: config.dbPath },
    index,
    corpus: { files: corpusCount, intents: intentCount },
    checks,
    config,
  };
}

function line(check) {
  const mark = { ok: '  ok  ', warn: ' warn ', fail: ' fail ' }[check.status];
  return `[${mark}] ${check.label}${check.detail ? `\n         ${check.detail}` : ''}`;
}

/** `msearch --doctor [--json]`. 돌 수 없으면 1. */
export async function runDoctorCli(argv = [], { env = process.env, stdout = process.stdout, fetchImpl = globalThis.fetch } = {}) {
  const report = await doctorReport({ env, fetchImpl });
  const { config, ...publicReport } = report;
  if (argv.includes('--json')) {
    stdout.write(`${JSON.stringify(publicReport, null, 2)}\n`);
    return report.ok ? 0 : 1;
  }
  const out = ['msearch 상태', '', describe(config, report.api), ''];
  for (const check of report.checks) out.push(line(check));
  out.push('');
  if (!report.ok) out.push('아직 못 돈다. 위의 fail 부터 처리하면 된다.');
  else if (!report.semantic) out.push("검색은 돈다(어휘만). 의미 검색은 임베딩 길이 열리면 켜진다:  msearch '찾을 내용'");
  else if (report.index.chunks === 0) out.push("준비 끝. 첫 검색이 색인을 만든다:  msearch '찾을 내용'");
  else out.push("준비 끝. 바로 검색하면 된다:  msearch '찾을 내용'");
  stdout.write(`${out.join('\n')}\n`);
  return report.ok ? 0 : 1;
}
