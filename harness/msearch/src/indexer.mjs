// 마크다운 → 조각 → 임베딩 → SQLite. 바뀐 파일만(incremental) 또는 전부(force).
//
// 색인 대상은 메모리 루트 아래 모든 마크다운이다. 각 저장소의 프로젝트 루트에 있는 합의 기록
// (`intent/<id>/intent.md`)도 같은 실행에서 색인하되 테이블은 따로 둔다 (`intent.mjs`).
//
// 같은 글의 임베딩은 한 번만 받는다: 조각마다 입력의 해시로 캐시해 두니 재색인이나 한 절만 고친
// 파일은 바뀐 조각만 보낸다. 임베딩을 못 받은 파일은 어휘 검색에는 바로 들어가고, 벡터는 잠시
// 뒤 다시 시도한다.

import { readFileSync } from 'node:fs';

import { EMBEDDING_BATCH_CHARS, EMBEDDING_BATCH_SIZE } from './ai.mjs';
import {
  chunkMarkdown, embeddingInput, lexicalTerms, lexicalText, loadMetaOverrides, metaFlag, SYMPTOM_HEADINGS, symptomProbes,
} from './chunk.mjs';
import { corpusFiles, FINGERPRINT_VERSION, fingerprintOf, sha256, statKey } from './corpus.mjs';
import { GitAge } from './git-age.mjs';
import { indexIntents, intentsStale, RETRY_AFTER_MS } from './intent.mjs';

const EMBED_CONCURRENCY = 4;

/** 색인 방식이 바뀌면(지문 판이 다르면) 크기·시각이 같아도 다시 색인한다. */
const currentVersion = (fingerprint) => fingerprint.startsWith(`${FINGERPRINT_VERSION}:`);

/** 입력 여러 개를 캐시·묶음·동시 요청으로 임베딩한다. 결과는 같은 순서의 `{ vector, hash, error }`. */
export function createEmbedder(store, ai, model) {
  return async function embedMany(texts) {
    const results = texts.map((text) => ({ hash: sha256(`${model}\n${text}`), vector: null, error: null }));
    const missing = new Map();
    results.forEach((entry, i) => {
      const cached = store.cachedEmbedding(model, entry.hash);
      if (cached) entry.vector = cached;
      else if (!missing.has(entry.hash)) missing.set(entry.hash, texts[i]);
    });
    const hashes = [...missing.keys()];
    const batches = [];
    let batch = [];
    let chars = 0;
    for (const hash of hashes) {
      const size = missing.get(hash).length;
      if (batch.length && (batch.length >= EMBEDDING_BATCH_SIZE || chars + size > EMBEDDING_BATCH_CHARS)) {
        batches.push(batch);
        batch = [];
        chars = 0;
      }
      batch.push(hash);
      chars += size;
    }
    if (batch.length) batches.push(batch);
    const got = new Map();
    let next = 0;
    async function worker() {
      while (next < batches.length) {
        const batch = batches[next];
        next += 1;
        try {
          const vectors = await ai.embed(batch.map((hash) => missing.get(hash)), { timeoutMs: 30_000 });
          batch.forEach((hash, i) => {
            const vector = Float32Array.from(vectors[i]);
            got.set(hash, vector);
            store.cacheEmbedding(model, hash, vector);
          });
        } catch (error) {
          batch.forEach((hash) => got.set(hash, error));
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(EMBED_CONCURRENCY, batches.length) }, worker));
    for (const entry of results) {
      if (entry.vector) continue;
      const value = got.get(entry.hash);
      if (value instanceof Float32Array) entry.vector = value;
      else entry.error = value ?? new Error('no embedding');
    }
    return results;
  };
}

/** 메모리 쪽이 디스크와 어긋났으면 true. 크기·시각이 같으면 지문을 다시 재지 않는다. */
export function memoryStale(store, config, now = Date.now()) {
  const files = corpusFiles(config);
  const states = store.fileStates();
  const live = new Set(files.map((item) => item.rel));
  // 지운 파일도 뒤처짐이다. 이게 없으면 기억에서 지운 답이 검색에 계속 뜬다.
  for (const rel of states.keys()) if (!live.has(rel)) return true;
  for (const { file, rel } of files) {
    const state = states.get(rel);
    if (!state) return true;
    if (state.retry_after > now) continue;
    if (state.stat && state.stat === statKey(file) && currentVersion(state.fingerprint)) continue;
    let bytes;
    try { bytes = readFileSync(file); } catch { return true; }
    if (state.fingerprint !== fingerprintOf(bytes)) return true;
    store.updateFileStat(rel, statKey(file));
  }
  return false;
}

/** 색인이 실제와 어긋났나. 판단이 안 서면(읽기 실패) false — 재색인을 시작하면 검색만 느려진다. */
export function isStale(store, config) {
  try {
    return memoryStale(store, config) || intentsStale(store, config.memoryRoot);
  } catch {
    return false;
  }
}

/**
 * 색인 한 번. `{ processed, skipped, chunks, intents, failures }`.
 * `log(line)` 은 진행 줄, `warn(line)` 은 실패 줄을 받는다.
 */
export async function runIndex({ config, store, ai, incremental = true, log = () => {}, warn = () => {}, now = Date.now() }) {
  const files = corpusFiles(config);
  const live = new Set(files.map((item) => item.rel));
  log(`memory indexing: ${config.memoryRoot}`);
  log(`db: ${config.dbPath} | channel: ${config.channel} | files: ${files.length}`);

  if (!incremental) store.transaction(() => store.clearMemory());
  let deleted = 0;
  const states = store.fileStates();
  for (const rel of states.keys()) {
    if (live.has(rel)) continue;
    deleted += store.transaction(() => store.removeFile(rel));
  }
  if (deleted) log(`deleted stale chunks: ${deleted}`);

  const gitAge = new GitAge();
  const overrides = loadMetaOverrides(config.memoryRoot);
  const pending = [];
  let skipped = 0;
  const failures = [];
  for (const { file, rel } of files) {
    const state = incremental ? states.get(rel) : undefined;
    const stat = statKey(file);
    if (state && state.retry_after === 0 && state.stat && state.stat === stat && currentVersion(state.fingerprint)) { skipped += 1; continue; }
    let bytes;
    try { bytes = readFileSync(file); } catch (error) { failures.push(`${rel}: ${error.message}`); continue; }
    const fingerprint = fingerprintOf(bytes);
    if (state && state.retry_after === 0 && state.fingerprint === fingerprint) {
      store.updateFileStat(rel, stat);
      skipped += 1;
      continue;
    }
    try {
      const text = bytes.toString('utf8');
      const chunks = chunkMarkdown(text, { file, rel, mtime: gitAge.mtime(file), keyPrefix: config.keyPrefix });
      // 증상 원문은 그 절 조각을, 절이 너무 짧아 조각이 없으면 요약 조각을 가리킨다.
      const parent = chunks.find((chunk) => SYMPTOM_HEADINGS.includes(chunk.section)) ?? chunks.find((chunk) => chunk.chunkIdx === 'summary');
      const probes = parent ? symptomProbes(text).map((line) => ({ parentKey: parent.key, text: line })) : [];
      pending.push({ file, rel, fingerprint, stat, chunks, probes });
    } catch (error) {
      failures.push(`${rel}: ${error.message}`);
    }
  }

  const embedMany = createEmbedder(store, ai, config.embeddingModel);
  const embedded = await embedMany(pending.flatMap((item) => [...item.chunks.map(embeddingInput), ...item.probes.map((probe) => probe.text)]));
  let offset = 0;
  let processed = 0;
  let total = 0;
  for (const item of pending) {
    const own = embedded.slice(offset, offset + item.chunks.length);
    offset += item.chunks.length;
    const probes = item.probes.map((probe, i) => ({ ...probe, vector: embedded[offset + i].vector, inputHash: embedded[offset + i].hash }));
    offset += item.probes.length;
    const failed = own.find((entry) => !entry.vector) ?? embedded.slice(offset - item.probes.length, offset).find((entry) => !entry.vector);
    const rows = item.chunks.map((chunk, i) => ({
      ...chunk,
      filePath: item.file,
      body: lexicalTerms(lexicalText(chunk)),
      meta: metaFlag(chunk.rel, chunk.section, overrides),
      vector: own[i].vector,
      inputHash: own[i].vector ? own[i].hash : null,
    }));
    // 임베딩이 없어도 어휘 검색에는 넣는다. 지문은 비워 두고 잠시 뒤 다시 시도한다.
    store.transaction(() => store.writeFile(item.rel, failed ? '' : item.fingerprint, failed ? '' : item.stat, rows, failed ? now + RETRY_AFTER_MS : 0, probes));
    if (failed) {
      const reason = failed.error?.message ?? 'no embedding';
      failures.push(`${item.rel}: ${reason}`);
      warn(`failed ${item.rel}: ${reason}`);
      continue;
    }
    processed += 1;
    total += rows.length;
    log(`indexed ${item.rel} (${rows.length} chunks)`);
  }

  // 파일이 안 바뀌어도 meta-overrides 에 새로 적힌 절은 따라잡는다.
  let healed = 0;
  store.transaction(() => {
    for (const entry of overrides) {
      const [rel, section] = entry.split('\u0000');
      healed += store.setMeta(rel, section, '1');
    }
  });
  if (healed) log(`healed tags (meta): ${healed}`);

  const intents = await indexIntents(store, {
    agentsDir: config.memoryRoot, keyPrefix: config.intentKeyPrefix, embedMany, incremental, log,
  });
  for (const failure of intents.failures) {
    failures.push(failure);
    warn(`failed intent ${failure}`);
  }
  if (pending.length || intents.processed || !incremental) {
    try { store.pruneEmbeddingCache(); } catch {}
  }
  log(`done: processed=${processed}, skipped=${skipped}, chunks=${total}, intents=${intents.processed}, failures=${failures.length}`);
  return { processed, skipped, chunks: total, intents: intents.processed, failures };
}
