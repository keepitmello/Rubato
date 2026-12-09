// 합의 기록(intent)을 기억 옆에서 찾는다.
//
// 기억 저장소의 `store.json` 은 그 저장소를 쓰는 프로젝트 루트들(`roots`)을 들고 있고, 각
// 루트의 `intent/<id>/intent.md` 가 그 프로젝트의 합의 기록이다. 형식의 정본은 work-intent
// 스킬(`scripts/intent.mjs`)이고, 여기서는 읽기만 한다.
//
// 기억과 같은 랭킹에 섞지 않는다. 기억은 지금의 답이고 intent 는 한 변경 때의 합의라서,
// 섞으면 옛 합의가 지금 답과 다투는 것처럼 읽힌다. 그래서 테이블·출력 블록을 따로 두고,
// 출력 줄마다 상태와 날짜를 붙여 그 시점의 기록으로 읽히게 한다.

import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { cpLength, cpSlice, dedupe, escapeRegExp } from './chunk.mjs';
import { sha1, sha256, statKey } from './corpus.mjs';
import { byCodePoint, listStoreDirs, STORE_FILE } from './scope.mjs';
import { blobToVector, cosineDistance, vectorNorm, vectorToBlob } from './store.mjs';

/** 임베딩을 못 받은 기록은 이만큼 뒤에 다시 시도한다. */
export const RETRY_AFTER_MS = 15 * 60 * 1000;

export const FINGERPRINT_VERSION = 'intent-node-v1';
export const INTENT_HOME = 'intent';
export const INTENT_FILE = 'intent.md';
export const STATUSES = ['draft', 'active', 'fulfilled', 'abandoned', 'superseded'];
export const PAST_STATUSES = new Set(['fulfilled', 'abandoned', 'superseded']);

const MAX_CHUNK_CHARS = 2000;
const CHUNK_OVERLAP = 200;
const MIN_CHUNK_CHARS = 40;
const MIN_ITEM_CHARS = 20;
/** 이보다 긴 목록 항목은 문장마다 따로 잰다. 조건 하나가 여러 문장이면 그 안에서도 묽어진다. */
const ITEM_SPLIT_CHARS = 120;

// 관련성 문턱. 헛걸린 합의 기록 하나가 아무것도 안 보여주는 것보다 해로워서 어휘와 의미를
// 함께 요구한다. 값은 실제 intent 18건(183조각)에 질의를 돌려 맞췄다: 맞는 기록은 거리
// 0.70~0.73 에 희소도 가중 겹침 0.35 이상, 흔한 단어로 걸린 기록은 거리 0.77 이상이었다.
export const MIN_TOKEN_HITS = 2;
export const MIN_TOKEN_OVERLAP = 0.34;
export const MAX_VECTOR_DISTANCE = 0.5;
export const LEXICAL_MAX_DISTANCE = 0.75;
export const DISTINCTIVE_SHARE = 1 / 3;
export const RETURN_K = 3;
const EXCERPT_CHARS = 220;

export const BLOCK_HEADER = '=== 합의 기록 (intent) — 기억과 따로 찾은 것';
export const BLOCK_NOTE = '한 변경에서 사용자가 원하고 합의한 기록이다. 상태와 날짜가 그 합의의 시점을 말한다.\n'
  + '지금의 답은 기억이다. 지난 기록은 그때의 합의일 뿐, 기억을 고치는 말이 아니다.';

// ── 기록 읽기 ────────────────────────────────────────────────────────────────

/** intent.mjs 의 decode 와 같은 부분집합: 줄마다 스칼라 하나, 값은 JSON 리터럴. 검증은 하지 않는다. */
export function parseFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(normalized);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split('\n')) {
    const pair = /^([a-z_][a-z_0-9]*):\s*(.+)$/.exec(line);
    if (!pair) continue;
    try { meta[pair[1]] = JSON.parse(pair[2]); } catch { meta[pair[1]] = pair[2]; }
  }
  return { meta, body: match[2] };
}

const scalar = (value) => (value === null || value === undefined ? '' : String(value));

export function readMeta(text, file) {
  const { meta, body } = parseFrontmatter(text);
  const titleMatch = /^#\s+(?:Intent:\s*)?(.+)$/m.exec(body);
  const status = scalar(meta.status).trim();
  const dirName = path.basename(path.dirname(file));
  return {
    meta: {
      intentId: scalar(meta.id).trim() || dirName,
      status: STATUSES.includes(status) ? status : 'unknown',
      revision: scalar(meta.revision).trim() || '?',
      updated: scalar(meta.updated || meta.created).trim(),
      supersededBy: scalar(meta.superseded_by).trim(),
      title: titleMatch ? titleMatch[1].trim() : dirName,
    },
    body,
  };
}

// ── 어디서 찾나 ──────────────────────────────────────────────────────────────

function realpath(p) {
  try { return realpathSync(p); } catch { return path.resolve(p); }
}

/** 저장소(없으면 전체)의 store.json `roots`. 아무것도 만들지 않는다. */
export function storeRoots(agentsDir, store = null) {
  const stores = store !== null ? [store] : listStoreDirs(agentsDir);
  const roots = [];
  for (const name of stores) {
    let record;
    try { record = JSON.parse(readFileSync(path.join(agentsDir, name, STORE_FILE), 'utf8')); } catch { continue; }
    const values = record && typeof record === 'object' && Array.isArray(record.roots) ? record.roots : [];
    for (const value of values) {
      if (typeof value !== 'string' || !value) continue;
      const root = realpath(value);
      if (!roots.includes(root)) roots.push(root);
    }
  }
  return roots;
}

function lstat(p) {
  try { return lstatSync(p); } catch { return null; }
}

/** 루트마다 `intent/<id>/intent.md`. 링크는 따라가지 않는다 (intent.mjs 와 같은 규칙). */
export function discover(roots) {
  const found = [];
  for (const root of roots) {
    const home = path.join(root, INTENT_HOME);
    const homeInfo = lstat(home);
    if (!homeInfo || homeInfo.isSymbolicLink() || !homeInfo.isDirectory()) continue;
    let entries;
    try { entries = readdirSync(home).sort(byCodePoint); } catch { continue; }
    for (const name of entries) {
      const entry = path.join(home, name);
      const info = lstat(entry);
      if (name.startsWith('.') || !info || info.isSymbolicLink() || !info.isDirectory()) continue;
      const file = path.join(entry, INTENT_FILE);
      const fileInfo = lstat(file);
      if (fileInfo && fileInfo.isFile() && !found.includes(file)) found.push(file);
    }
  }
  return found;
}

/** 색인 대상: 모든 저장소의 모든 루트의 intent. 검색이 저장소 루트로 좁힌다. */
export function corpus(agentsDir) {
  return discover(storeRoots(agentsDir));
}

export const rootOf = (file) => path.dirname(path.dirname(path.dirname(file)));
export const rootId = (root) => sha1(root).slice(0, 12);
export const intentFileId = (file) => sha1(file).slice(0, 16);
export const fingerprintOf = (bytes) => `${FINGERPRINT_VERSION}:${sha256(bytes)}`;

// ── 조각내기 ─────────────────────────────────────────────────────────────────

function split(content) {
  if (cpLength(content) <= MAX_CHUNK_CHARS) return [content];
  const chars = Array.from(content);
  const pieces = [];
  for (let start = 0; start < chars.length; start += MAX_CHUNK_CHARS - CHUNK_OVERLAP) {
    pieces.push(chars.slice(start, start + MAX_CHUNK_CHARS).join('').trim());
  }
  return pieces.filter((piece) => cpLength(piece) >= MIN_CHUNK_CHARS);
}

/** 긴 항목은 문장으로 나눈다. "…지향한다.** 캐시 가능한…" 처럼 굵게 닫힌 문장 끝도 끝으로 본다. */
export function sentences(item) {
  if (cpLength(item) <= ITEM_SPLIT_CHARS) return [item];
  const parts = item.split(/(?<=[.!?])\s+|(?<=[.!?]\*\*)\s+/).map((part) => (part ?? '').trim()).filter(Boolean);
  return parts.length >= 2 ? parts : [item];
}

/** 절 안의 맨 윗단 목록 항목(들여쓴 이어지는 줄 포함). 항목이 둘 미만이면 빈 목록. */
export function items(content) {
  const groups = [];
  let current = null;
  for (const line of content.split(/\r\n|\r|\n/)) {
    if (/^(?:[-*+]|\d+[.)])\s+/.test(line)) {
      current = [line];
      groups.push(current);
    } else if (current !== null && (line.startsWith(' ') || line.startsWith('\t')) && line.trim()) {
      current.push(line);
    } else if (line.trim()) {
      current = null; // 목록 밖 문단은 어느 항목에도 붙이지 않는다
    }
  }
  const found = [];
  for (const lines of groups) found.push(...sentences(lines.join(' ').replace(/\s+/g, ' ').trim()));
  const kept = found.filter((item) => cpLength(item) >= MIN_ITEM_CHARS);
  return kept.length >= 2 ? kept : [];
}

export function chunkIntent(file, text, keyPrefix) {
  const { meta, body } = readMeta(text, file);
  const id = intentFileId(file);
  const root = rootId(rootOf(file));
  const chunks = [];
  body.split(/\n##\s+/).forEach((section, sectionIdx) => {
    let title;
    let content;
    if (sectionIdx === 0) {
      title = '';
      content = section.replace(/^\s*#\s+.+\n?/, '').trim();
    } else {
      const cut = section.indexOf('\n');
      title = (cut < 0 ? section : section.slice(0, cut)).trim();
      content = cut < 0 ? '' : section.slice(cut + 1).trim();
    }
    if (cpLength(content) < MIN_CHUNK_CHARS) return;
    const pieces = split(content);
    pieces.forEach((piece, partIdx) => {
      const chunkIdx = pieces.length > 1 ? `${sectionIdx}-${partIdx}` : String(sectionIdx);
      chunks.push({ key: `${keyPrefix}${id}:${chunkIdx}`, meta, section: title, content: piece, path: file, rootId: root, chunkIdx, part: '' });
    });
    items(content).forEach((item, itemIdx) => {
      const chunkIdx = `${sectionIdx}.i${itemIdx}`;
      chunks.push({ key: `${keyPrefix}${id}:${chunkIdx}`, meta, section: title, content: item, path: file, rootId: root, chunkIdx, part: 'item' });
    });
  });
  return chunks;
}

export const intentEmbeddingInput = (chunk) => cpSlice(`${chunk.meta.title}\n${chunk.section}\n---\n${chunk.content}`, 0, 8000);

// ── 색인 ─────────────────────────────────────────────────────────────────────

function intentFiles(store) {
  const out = new Map();
  for (const row of store.all('SELECT path, fingerprint, stat, retry_after FROM intent_files WHERE ns = ?', store.ns)) out.set(row.path, row);
  return out;
}

function removeIntent(store, file) {
  store.run('DELETE FROM intent_chunks WHERE ns = ? AND path = ?', store.ns, file);
  store.run('DELETE FROM intent_files WHERE ns = ? AND path = ?', store.ns, file);
}

/**
 * 바뀐 intent 만(incremental) 또는 전부 다시 색인한다. `embedMany(texts)` 는 같은 순서로 `{ vector, hash, error }` 를 돌린다.
 * `{ processed, failures }`.
 */
export async function indexIntents(store, { agentsDir, keyPrefix, embedMany, incremental, log = () => {} }) {
  const files = corpus(agentsDir);
  const live = new Set(files);
  if (!incremental) store.transaction(() => {
    store.run('DELETE FROM intent_chunks WHERE ns = ?', store.ns);
    store.run('DELETE FROM intent_files WHERE ns = ?', store.ns);
  });
  const stored = intentFiles(store);
  for (const gone of stored.keys()) {
    if (live.has(gone)) continue;
    store.transaction(() => removeIntent(store, gone));
    log(`removed intent ${gone}`);
  }
  const pending = [];
  for (const file of files) {
    let bytes;
    try { bytes = readFileSync(file); } catch (error) { pending.push({ file, error }); continue; }
    const fingerprint = fingerprintOf(bytes);
    const previous = stored.get(file);
    if (incremental && previous && previous.fingerprint === fingerprint) {
      const stat = statKey(file);
      if (previous.stat !== stat) store.run('UPDATE intent_files SET stat = ? WHERE ns = ? AND path = ?', stat, store.ns, file);
      continue;
    }
    pending.push({ file, fingerprint, stat: statKey(file), chunks: chunkIntent(file, bytes.toString('utf8'), keyPrefix) });
  }
  const work = pending.filter((item) => !item.error);
  const embedded = await embedMany(work.flatMap((item) => item.chunks.map(intentEmbeddingInput)));
  let offset = 0;
  let processed = 0;
  const failures = pending.filter((item) => item.error).map((item) => `${item.file}: ${item.error.message}`);
  for (const item of work) {
    const own = embedded.slice(offset, offset + item.chunks.length);
    offset += item.chunks.length;
    const failed = own.find((entry) => !entry.vector);
    if (failed) {
      const reason = failed.error?.message ?? 'no embedding';
      failures.push(`${item.file}: ${reason}`);
      // 다시 시도는 잠시 뒤에. 그동안 검색마다 같은 실패를 되풀이하지 않는다.
      store.run('INSERT OR REPLACE INTO intent_files (ns, path, fingerprint, stat, retry_after) VALUES (?, ?, ?, ?, ?)',
        store.ns, item.file, '', '', Date.now() + RETRY_AFTER_MS);
      continue;
    }
    store.transaction(() => {
      store.run('DELETE FROM intent_chunks WHERE ns = ? AND path = ?', store.ns, item.file);
      item.chunks.forEach((chunk, i) => {
        const vector = own[i].vector;
        store.run(
          `INSERT INTO intent_chunks (ns, key, path, root_id, intent_id, status, revision, updated, superseded_by, title, section, content, chunk_idx, part, vector, norm, input_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          store.ns, chunk.key, chunk.path, chunk.rootId, chunk.meta.intentId, chunk.meta.status, chunk.meta.revision,
          chunk.meta.updated, chunk.meta.supersededBy, chunk.meta.title, chunk.section, chunk.content, chunk.chunkIdx, chunk.part,
          vectorToBlob(vector), vectorNorm(vector), own[i].hash,
        );
      });
      store.run('INSERT OR REPLACE INTO intent_files (ns, path, fingerprint, stat, retry_after) VALUES (?, ?, ?, ?, 0)', store.ns, item.file, item.fingerprint, item.stat);
    });
    processed += 1;
    log(`indexed intent ${item.file} (${item.chunks.length} chunks)`);
  }
  return { processed, failures };
}

/** 색인의 intent 가 디스크와 어긋났으면 true. 크기·시각이 같으면 지문을 다시 재지 않는다. */
export function intentsStale(store, agentsDir) {
  const files = corpus(agentsDir);
  const stored = intentFiles(store);
  const live = new Set(files);
  for (const indexed of stored.keys()) if (!live.has(indexed)) return true;
  for (const file of files) {
    const previous = stored.get(file);
    if (!previous) return true;
    if (previous.retry_after > Date.now()) continue;
    if (previous.stat && previous.stat === statKey(file) && previous.fingerprint.startsWith(`${FINGERPRINT_VERSION}:`)) continue;
    let bytes;
    try { bytes = readFileSync(file); } catch { return true; }
    if (previous.fingerprint !== fingerprintOf(bytes)) return true;
  }
  return false;
}

// ── 찾기 ─────────────────────────────────────────────────────────────────────

/** 범위 안의 조각을 전부 읽어 어휘·벡터 증거를 붙이고 `select` 로 고른다. */
export function searchIntents(store, tokens, queryVector, rootIds, limit = RETURN_K) {
  const rows = rootIds === null
    ? store.all('SELECT * FROM intent_chunks WHERE ns = ?', store.ns)
    : rootIds.length === 0 ? [] : store.all(
      `SELECT * FROM intent_chunks WHERE ns = ? AND root_id IN (${rootIds.map(() => '?').join(',')})`, store.ns, ...rootIds,
    );
  const fieldsOf = (row) => ({
    title: row.title, section: row.section, content: row.content, intent_id: row.intent_id, status: row.status,
    revision: row.revision, updated: row.updated, superseded_by: row.superseded_by, path: row.path, part: row.part,
  });
  // 고르기·표시는 절 조각만 한다. 항목 조각은 그 절의 거리를 좁히는 증거로만 쓴다.
  const candidates = rows.filter((row) => row.part !== 'item').map((row) => ({ fields: fieldsOf(row), distance: null, hits: [], overlap: 0, score: 0, focus: '' }));
  const vector = queryVector ? queryVector() : null;
  if (vector && rows.length) {
    let qNorm = 0;
    for (const v of vector) qNorm += v * v;
    qNorm = Math.sqrt(qNorm);
    const nearest = new Map();
    for (const row of rows) {
      const distance = cosineDistance(vector, qNorm, blobToVector(row.vector), row.norm);
      const key = `${row.path}\u0000${row.section}`;
      const focus = row.part === 'item' ? row.content : '';
      if (!nearest.has(key) || distance < nearest.get(key).distance) nearest.set(key, { distance, focus });
    }
    for (const item of candidates) {
      const found = nearest.get(`${item.fields.path}\u0000${item.fields.section}`);
      if (found) { item.distance = found.distance; item.focus = found.focus; }
    }
  }
  return select(candidates, tokens, limit);
}

/** 한글은 조사가 붙으므로 부분 일치로, 라틴·숫자는 단어 경계로 본다 ("pi" 가 "api" 에 걸리지 않게). */
export function tokenIn(token, text) {
  if (/^[가-힣]+$/.test(token)) return text.includes(token);
  return new RegExp(`(?<![a-z0-9])${escapeRegExp(token)}(?![a-z0-9])`).test(text);
}

const isPredicate = (token) => cpLength(token) >= 2 && /^[가-힣]+다$/.test(token);

/** 문턱을 넘은 조각만, intent 하나당 하나, 점수순으로. */
export function select(candidates, tokens, limit = RETURN_K) {
  const lowered = dedupe(tokens.filter((token) => cpLength(token) > 1).map((token) => token.toLowerCase()));
  const textOf = (item) => ['title', 'section', 'content'].map((name) => item.fields[name] ?? '').join('\n').toLowerCase();
  const byIntent = new Map();
  for (const item of candidates) {
    const owner = item.fields.path ?? '';
    byIntent.set(owner, `${byIntent.get(owner) ?? ''}\n${textOf(item)}`);
  }
  const total = Math.max(byIntent.size, 1);
  const spread = new Map(lowered.map((token) => [token, [...byIntent.values()].filter((text) => tokenIn(token, text)).length]));
  const weight = new Map(lowered.map((token) => [token, Math.log((total + 1) / (spread.get(token) + 0.5))]));
  // 걸린 단어 중 하나는 범위 안 intent 의 일부에만 있어야 한다. `-다` 서술어는 그 자격에서 뺀다.
  const distinctive = new Set(lowered.filter((token) => spread.get(token) <= Math.max(1, total * DISTINCTIVE_SHARE) && !isPredicate(token)));
  const whole = [...weight.values()].reduce((a, b) => a + b, 0);
  const best = new Map();
  for (const item of candidates) {
    const text = textOf(item);
    item.hits = lowered.filter((token) => tokenIn(token, text));
    item.overlap = whole > 0 ? item.hits.reduce((sum, token) => sum + weight.get(token), 0) / whole : 0;
    const enoughHits = item.hits.length > 0 && item.hits.length >= Math.min(MIN_TOKEN_HITS, lowered.length);
    const near = item.distance !== null && item.distance <= LEXICAL_MAX_DISTANCE;
    const lexical = enoughHits && item.overlap >= MIN_TOKEN_OVERLAP && near && item.hits.some((token) => distinctive.has(token));
    const semantic = item.distance !== null && item.distance <= MAX_VECTOR_DISTANCE;
    if (!(lexical || semantic)) continue;
    const closeness = item.distance === null ? 0 : Math.max(0, 1 - item.distance);
    item.score = item.overlap * 5 + closeness * 5;
    const owner = item.fields.path ?? '';
    if (!best.has(owner) || item.score > best.get(owner).score) best.set(owner, item);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

// ── 보여주기 ─────────────────────────────────────────────────────────────────

export const isPast = (status) => PAST_STATUSES.has(status);

export function statusLabel(status, supersededBy = '') {
  if (status === 'draft') return 'draft · 승인 전 초안';
  if (status === 'active') return 'active · 진행 중인 합의';
  if (status === 'fulfilled') return '지난 기록 · fulfilled (끝난 합의)';
  if (status === 'abandoned') return '지난 기록 · abandoned (접은 합의)';
  if (status === 'superseded') return `지난 기록 · superseded (대체됨${supersededBy ? ` → ${supersededBy}` : ''})`;
  return '상태 불명';
}

/** 걸린 단어가 가장 많은 줄. 동점이면 질의와 가장 가까운 항목이 든 줄을 고른다. */
export function excerpt(content, hits, focus = '') {
  const lines = content.split(/\r\n|\r|\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return '';
  const anchor = cpSlice(focus.trim().replace(/^[-*+]\s+/, ''), 0, 40);
  const rank = (line) => [hits.filter((token) => line.toLowerCase().includes(token)).length, Boolean(anchor) && line.includes(anchor) ? 1 : 0];
  let best = lines[0];
  let bestRank = rank(best);
  for (const line of lines.slice(1)) {
    const r = rank(line);
    if (r[0] > bestRank[0] || (r[0] === bestRank[0] && r[1] > bestRank[1])) { best = line; bestRank = r; }
  }
  best = best.replace(/^[-*]\s+/, '');
  return cpLength(best) <= EXCERPT_CHARS ? best : `${cpSlice(best, 0, EXCERPT_CHARS).trimEnd()}…`;
}

function displayPath(file, cwd) {
  if (cwd) {
    const rel = path.relative(cwd, file);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  }
  return file;
}

/** 기억 출력 뒤에 붙는 블록. 어떤 줄도 `[` 로 시작하지 않는다 — `[경로]` 줄은 기억 결과의 계약이다. */
export function formatBlock(found, cwd = null) {
  if (!found.length) return '';
  const parts = [`${BLOCK_HEADER}\n${BLOCK_NOTE}`];
  for (const item of found) {
    const f = item.fields;
    const updated = (f.updated ?? '').slice(0, 10) || '날짜 없음';
    const head = `intent ${f.intent_id || '?'} · ${statusLabel(f.status ?? '', f.superseded_by ?? '')} · rev ${f.revision || '?'} · ${updated} 갱신`;
    const section = f.section ?? '';
    const text = excerpt(f.content ?? '', item.hits, item.focus);
    const body = [`  ${f.title ?? ''}`];
    if (text) body.push(`  ${section ? `${section}: ` : ''}${text}`);
    body.push(`  ${displayPath(f.path ?? '', cwd)}`);
    parts.push([head, ...body].join('\n'));
  }
  return parts.join('\n\n');
}

/** 기억 출력이 먼저, intent 블록은 그 뒤에 따로. */
export function render(memoryOutput, found, cwd = null) {
  const block = formatBlock(found, cwd);
  return block ? `${memoryOutput}\n\n${block}` : memoryOutput;
}
