// 하이브리드 검색과 랭킹. BM25(FTS5) 후보와 벡터 이웃(정확한 코사인)을 모아 어휘·의미·최신성
// 증거로 점수를 매기고, 관련성 문턱을 못 넘으면 아무것도 돌려주지 않는다.
//
// 랭킹 규칙과 문턱은 Redis 시절 구현(memory-search.py)에서 그대로 옮겼다. 후보를 모으는 길만
// 바뀌었다: RediSearch 질의 → SQLite FTS5 질의, HNSW KNN → 전수 코사인, FT.HYBRID → 같은 RRF 계산.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cpLength, cpSlice, markdownSection, originalDescription } from './chunk.mjs';
import {
  BM25_INTENT_STOPWORDS, bm25Tokens, extractAnchors, HANGUL_ONLY,
  isConversationalRecall, isIntentOnlyToken, STRONG_ANCHOR_THRESHOLD,
} from './query.mjs';
import { blobToVector, cosineDistance, vectorNorm } from './store.mjs';

export const META_PENALTY = -2.5;
export const ARCHIVED_DECAY_PENALTY = -3.2;
export const GENERAL_DECAY_GRACE_DAYS = 30;
export const GENERAL_DECAY_RATE = 1.4;
export const GENERAL_DECAY_MAX_PENALTY = 3.0;
export const INFERRED_PENALTY = -2.4;

export const RECENT_DAYS_STRONG = 7;
export const RECENT_DAYS_WEAK = 30;
export const MIN_RESULT_RANK_SCORE = 8.0;
export const MIN_PARTIAL_LEXICAL_RANK_SCORE = 10.0;
export const MIN_RESULT_TOKEN_OVERLAP = 0.34;
export const MAX_SEMANTIC_DISTANCE = 0.665;
export const STRONG_SEMANTIC_ABS_DISTANCE = 0.5;
// 가장 가까운 문서가 다음 문서보다 이만큼은 앞서야 의미만으로 믿는다. Redis 시절 0.025 는 근사 이웃(HNSW)
// 위에서 맞춘 값이었고, 전수 거리에서는 "React 리렌더" 같은 남의 분야 질의가 0.026 차이로 넘어왔다.
export const MIN_SEMANTIC_DOCUMENT_GAP = 0.05;
export const MAX_LEXICAL_SEMANTIC_DISTANCE = 0.68;
export const SEMANTIC_RESCUE_WINDOW = 5;
// 기록 파일의 8% 넘게에 나오는 낱말("build" 15%, "fails" 12%, "error" 10%)만 겹쳤으면 어휘 문턱을 넘지 못한다.
// 합의 기록 고르기의 "드문 단어 하나는 걸려야 한다" 와 같은 생각이다. 앞부분 일치로 센다("fail" → "fails").
export const COMMON_TOKEN_SHARE = 0.08;
// 증상 원문 한 줄과 질의가 이만큼 가깝고, 그 문서가 다른 어느 문서의 증상보다도 분명히(GAP) 가까우면
// "전에 같은 말을 했다" 로 본다 — 글자 그대로 일치(exact_phrase)의 의미판이다. 2026-12 벤치마크에서 바꿔 말한
// 증상은 0.38~0.41, 남의 분야 질의의 가장 가까운 증상은 0.57 이상이었다.
export const SYMPTOM_MATCH_DISTANCE = 0.45;
export const SYMPTOM_MATCH_GAP = 0.05;
export const SYMPTOM_MATCH_BONUS = 12;
export const RESULT_NEAR_TIE_DELTA = 1.5;
/** FTS5's bm25() and RediSearch's BM25STD differ by the field weight RediSearch folded into tf (3.0). */
export const BM25_SCALE = 1.6;
export const VECTOR_TOP_K = 40;
const RRF_WINDOW = 20;
const RRF_CONSTANT = 30;
export const VERIFY_CUE = 'Note: Memory records state why and past decisions, not live code state — verify code claims against the repo before acting.';
const DAY_MS = 86_400_000;

// ── FTS5 질의 ────────────────────────────────────────────────────────────────

const quote = (text) => `"${text.replace(/"/g, '""')}"`;
const hasWordChar = (text) => /[\p{L}\p{N}]/u.test(text);

/** 질의 낱말 하나 → FTS5 항. 한글 두 글자 이상은 앞부분 일치(어간 + 조사·어미), 나머지는 낱말 일치. */
export function ftsTerm(token) {
  if (!hasWordChar(token)) return null;
  if (HANGUL_ONLY.test(token) && cpLength(token) >= 2) return `${quote(token)}*`;
  return quote(token);
}

export function ftsOr(tokens) {
  return tokens.map(ftsTerm).filter(Boolean).join(' OR ');
}

export function ftsAnd(tokens) {
  const terms = tokens.map(ftsTerm);
  return terms.some((term) => !term) ? '' : terms.join(' AND ');
}

function editDistanceAtMostOne(a, b) {
  if (a === b) return true;
  const x = Array.from(a);
  const y = Array.from(b);
  if (Math.abs(x.length - y.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (x.length > y.length) i += 1;
    else if (x.length < y.length) j += 1;
    else { i += 1; j += 1; }
  }
  return edits + (x.length - i) + (y.length - j) <= 1;
}

/**
 * 기억난 낱말은 정확하지 않을 때가 많다(외래어 끝소리 등). 한 글자 다른 낱말과, 그 낱말에 조사·어미가
 * 붙은 낱말을 함께 찾는다 — RediSearch 의 `%낱말%` 퍼지 질의가 하던 일이다.
 */
export function fuzzyQuery(store, token) {
  const n = cpLength(token);
  const terms = store.vocabulary(n - 1, n + 8).filter((term) => (cpLength(term) <= n + 1 && editDistanceAtMostOne(term, token)) || term.startsWith(token));
  return terms.length ? terms.slice(0, 64).map(quote).join(' OR ') : '';
}

// ── 후보 ─────────────────────────────────────────────────────────────────────

const pyFloat = (value) => (Number.isInteger(value) ? `${value}.0` : String(value));

function memoryOf(row, score) {
  const content = String(row.content ?? '');
  return {
    title: row.title, description: row.description, section: row.section, content,
    content_preview: cpSlice(content, 0, 700), mtime: pyFloat(Number(row.mtime)), rel_path: row.rel, key: row.key,
    score, meta: row.meta,
  };
}

function runBm25(store, match, limit) {
  if (!match) return [];
  try {
    return store.bm25(match, limit);
  } catch {
    return [];
  }
}

export function searchBm25(context, text, anchors, limit) {
  const { store } = context;
  const tokens = bm25Tokens(text, anchors).filter((token) => cpLength(token) > 1);
  if (!tokens.length) return [];
  const strong = anchors.filter((anchor) => anchor.score >= STRONG_ANCHOR_THRESHOLD).map((anchor) => anchor.token);
  const queries = [];
  if (strong.length) queries.push([ftsAnd(strong), '']);
  for (const token of strong) {
    if (cpLength(token) >= 4 && HANGUL_ONLY.test(token)) queries.push([fuzzyQuery(store, token), token]);
  }
  queries.push([ftsOr(tokens), '']);
  const memories = [];
  const seen = new Set();
  for (const [match, fuzzyToken] of queries) {
    if (!match || seen.has(match)) continue;
    seen.add(match);
    for (const row of runBm25(store, match, limit)) {
      const memory = memoryOf(row, 0.0);
      memory._bm25_score = row.score * BM25_SCALE;
      memory._score_kind = 'bm25';
      if (fuzzyToken) memory._fuzzy_tokens = [fuzzyToken];
      memories.push(memory);
    }
  }
  return dedupeResults(memories, limit * 2, context.keyPrefix);
}

/** 이 채널의 모든 조각 벡터. 한 프로세스에서 한 번만 읽는다. */
function chunkVectors(context) {
  if (!context.vectorRows) {
    context.vectorRows = context.store.vectors().map((row) => ({ ...row, vector: blobToVector(row.vector) }));
  }
  return context.vectorRows;
}

function probeVectors(context) {
  if (!context.probeRows) {
    context.probeRows = context.store.probeVectors().map((row) => ({ ...row, vector: blobToVector(row.vector) }));
  }
  return context.probeRows;
}

/**
 * 정확한 최근접 이웃: 모든 조각과 코사인 거리를 재서 가까운 순으로. 증상 원문 줄은 따로 재고,
 * 그 줄이 조각 전체보다 가까우면 그 거리를 조각의 거리로 쓴다.
 */
export function nearestChunks(context, queryVector, { probes = true } = {}) {
  const qNorm = vectorNorm(queryVector);
  const best = new Map();
  for (const row of chunkVectors(context)) best.set(row.id, { row, distance: cosineDistance(queryVector, qNorm, row.vector, row.norm), probe: null });
  if (probes) {
    for (const probe of probeVectors(context)) {
      const entry = best.get(probe.chunk_id);
      if (!entry) continue;
      const distance = cosineDistance(queryVector, qNorm, probe.vector, probe.norm);
      if (entry.probe === null || distance < entry.probe) entry.probe = distance;
      if (distance < entry.distance) entry.distance = distance;
    }
  }
  return [...best.values()].sort((a, b) => a.distance - b.distance);
}

export function searchVector(nearest, limit) {
  return nearest.slice(0, limit).map(({ row, distance }) => memoryOf(row, distance));
}

/** FT.HYBRID 의 RRF: 어휘 상위 20 과 벡터 상위 20 의 순위로 1/(30+순위) 를 더한다. */
export function searchHybrid(context, text, nearest, anchors, limit) {
  const match = ftsOr(bm25Tokens(text, anchors));
  const lexical = match ? runBm25(context.store, match, RRF_WINDOW) : [];
  const knn = nearest.slice(0, Math.min(limit, RRF_WINDOW));
  const fused = new Map();
  const add = (row, rank) => {
    const entry = fused.get(row.id) ?? { row, score: 0 };
    entry.score += 1 / (RRF_CONSTANT + rank);
    fused.set(row.id, entry);
  };
  lexical.forEach((row, i) => add(row, i + 1));
  knn.forEach(({ row }, i) => add(row, i + 1));
  return [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ row, score }) => ({
      ...memoryOf(row, score), _rrf_score: score, _vector_distance: 0, _text_score: 0, _score_kind: 'hybrid_rrf',
    }));
}

export function highConfidenceVectorResults(memories, maxDistance) {
  return memories.filter((memory) => Number(memory.score ?? 1) <= maxDistance);
}

/** 문서 단위 의미 거리를 모든 후보에 붙인다. 이웃 조각끼리의 차이는 같은 문서라 의미가 없다. */
export function applySemanticEvidence(candidates, vectorResults) {
  const best = new Map();
  for (const memory of vectorResults) {
    const rel = String(memory.rel_path ?? '');
    const distance = Number(memory.score);
    if (!rel || !Number.isFinite(distance)) continue;
    best.set(rel, Math.min(distance, best.get(rel) ?? 1.0));
  }
  const ordered = [...best.entries()].sort((a, b) => a[1] - b[1]);
  if (!ordered.length) return;
  const rankOf = new Map(ordered.map(([rel], i) => [rel, i]));
  for (const memory of candidates) {
    memory._vector_checked = true;
    const rel = String(memory.rel_path ?? '');
    if (!best.has(rel)) continue;
    const rank = rankOf.get(rel);
    const distance = best.get(rel);
    const next = rank + 1 < ordered.length ? ordered[rank + 1][1] : 1.0;
    memory._semantic_distance = distance;
    memory._semantic_rank = rank;
    memory._semantic_document_gap = next - distance;
  }
}

/** 이 문서의 증상 원문 한 줄과 질의의 거리(가장 가까운 줄). */
export function applySymptomEvidence(candidates, nearest) {
  const best = new Map();
  for (const { row, probe } of nearest) {
    if (probe === null || probe === undefined) continue;
    if (!best.has(row.rel) || probe < best.get(row.rel)) best.set(row.rel, probe);
  }
  const ordered = [...best.entries()].sort((a, b) => a[1] - b[1]);
  const rankOf = new Map(ordered.map(([rel], i) => [rel, i]));
  for (const memory of candidates) {
    const rel = String(memory.rel_path ?? '');
    const distance = best.get(rel);
    if (distance === undefined) continue;
    const rank = rankOf.get(rel);
    memory._symptom_distance = distance;
    memory._symptom_rank = rank;
    memory._symptom_gap = (rank + 1 < ordered.length ? ordered[rank + 1][1] : 1) - distance;
  }
}

// ── 점수 ─────────────────────────────────────────────────────────────────────

function memoryText(memory) {
  return ['title', 'description', 'section', 'content', 'rel_path'].map((key) => memory[key]).filter(Boolean).map(String).join('\n');
}

export function memoryDate(memory) {
  const raw = memory.mtime;
  if (raw !== undefined && raw !== null && raw !== '') {
    const ts = Number.parseFloat(raw);
    if (Number.isFinite(ts) && ts > 0) return new Date(ts * 1000);
  }
  for (const key of ['date', 'createdAt']) {
    let value = String(memory[key] ?? '').trim();
    if (!value) continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) value = `${value}T00:00:00+09:00`;
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  const match = /(\d{4}-\d{2}-\d{2})/.exec(String(memory.rel_path ?? ''));
  if (match) {
    const parsed = new Date(`${match[1]}T00:00:00+09:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

export function memoryAgeDays(memory, now = Date.now()) {
  const date = memoryDate(memory);
  return date === null ? null : Math.max(0, Math.floor((now - date.getTime()) / DAY_MS));
}

export function formatAgeStamp(memory, now = Date.now()) {
  const days = memoryAgeDays(memory, now);
  if (days === null) return '';
  return days === 0 ? '(updated today)' : `(updated ${days}d ago)`;
}

export function recencyWeight(memory, now = Date.now()) {
  const date = memoryDate(memory);
  if (date === null) return 0;
  const age = Math.max(0, (now - date.getTime()) / DAY_MS);
  if (age <= RECENT_DAYS_STRONG) return 0.6;
  if (age <= RECENT_DAYS_WEAK) return 0.3;
  if (age <= 120) return 0.1;
  return 0;
}

const DURABLE_PATH_FRAGMENTS = ['/decisions/', '/constraints/', '/working-style/', '/preferences/', '/system/'];
const INFERRED_MARKER_RE = /\(추론\)|\[inferred\]|\(inferred\)|certainty:\s*inferred/i;
const INFERRED_SECTION_RE = /^(?:inferred|추론|소재\s*\/\s*상상)$/i;

/**
 * 기록의 보존 성격:
 * - `archived`: 보관함(`/repo/archive/`, `/archive/`) — 검색에서 빼지 않고 순위를 강하게 감쇠한다.
 * - `durable`: 명시적 결정·규칙(`decisions/`, `constraints/`, `working-style/`, `preferences/`, `system/`) — 나이로 감쇠하지 않는다.
 * - `general`: 일반 참고·노트·일지·임시 메모 — 30일 이후 부드럽게 순위가 감쇠한다.
 */
export function classifyRecordKind(memory) {
  const rel = `/${String(memory.rel_path ?? '').replace(/\\/g, '/').replace(/^\/+/, '')}`;
  if (rel.includes('/repo/archive/') || rel.startsWith('/archive/')) return 'archived';
  if (DURABLE_PATH_FRAGMENTS.some((part) => rel.includes(part))) return 'durable';
  return 'general';
}

/**
 * 관찰 사실·명시적 규칙(`observed`)과 약한 관찰·추론(`inferred`)을 구분한다.
 * 추론 기록은 같은 주제의 사실·규칙보다 아래로 밀리고 출력에 `[inferred]` 표시가 붙는다.
 */
export function classifyEpistemic(memory) {
  const rel = `/${String(memory.rel_path ?? '').replace(/\\/g, '/').replace(/^\/+/, '')}`;
  const section = String(memory.section ?? '').trim();
  const head = `${memory.title ?? ''}\n${section}\n${memory.description ?? ''}\n${cpSlice(String(memory.content ?? ''), 0, 220)}`;
  if (rel.includes('/observations/') || INFERRED_MARKER_RE.test(head) || INFERRED_SECTION_RE.test(section)) {
    return 'inferred';
  }
  return 'observed';
}

/** 오래된 일반 메모와 보관함 기록에 순위 감쇠를 적용한다. 명시적 결정·규칙은 감쇠하지 않는다. */
export function rankDecayAdjustment(memory, now = Date.now()) {
  const kind = classifyRecordKind(memory);
  if (kind === 'archived') return { delta: ARCHIVED_DECAY_PENALTY, kind, reason: 'archived_decay' };
  if (kind === 'durable') return { delta: 0, kind, reason: null };
  const age = memoryAgeDays(memory, now);
  if (age === null || age <= GENERAL_DECAY_GRACE_DAYS) return { delta: 0, kind, reason: null };
  const penalty = -Math.min(
    GENERAL_DECAY_MAX_PENALTY,
    GENERAL_DECAY_RATE * Math.log2(1 + (age - GENERAL_DECAY_GRACE_DAYS) / GENERAL_DECAY_GRACE_DAYS),
  );
  return { delta: Math.round(penalty * 1000) / 1000, kind, reason: 'age_decay' };
}

export function epistemicAdjustment(memory) {
  const epistemic = classifyEpistemic(memory);
  return epistemic === 'inferred' ? { delta: INFERRED_PENALTY, epistemic, reason: 'inferred_penalty' } : { delta: 0, epistemic, reason: null };
}

const compact = (text) => text.replace(/\s+/g, '');

export function exactPhraseHit(query, text) {
  const q = compact(query);
  return cpLength(q) >= 3 && compact(text).includes(q);
}

const pad2 = (n) => String(n).padStart(2, '0');

export function datePhraseHit(query, text) {
  for (const [, month, day] of query.matchAll(/(\d{1,2})월\s*(\d{1,2})일/g)) {
    const m = Number(month);
    const d = Number(day);
    if ([`${m}/${d}`, `${pad2(m)}/${pad2(d)}`, `${m}-${d}`, `${pad2(m)}-${pad2(d)}`].some((form) => text.includes(form))) return true;
  }
  return false;
}

export function monthPhraseHit(query, text) {
  for (const [, month] of query.matchAll(/(?<!\d)(\d{1,2})월/g)) {
    const m = Number(month);
    if ([`${m}월`, `-${pad2(m)}-`, `/${pad2(m)}/`].some((form) => text.includes(form))) return true;
  }
  return false;
}

/** 질의의 내용 낱말이 연달아 나오는가. 회상하는 말투가 주제어를 감싸도 잡는다. */
export function corePhraseHit(query, anchors, text) {
  const compactText = text.replace(/[^A-Za-z0-9가-힣]+/g, '').toLowerCase();
  const content = bm25Tokens(query, anchors).filter((token) => cpLength(token) > 1 && !isIntentOnlyToken(token)).map((token) => token.toLowerCase());
  for (const size of [4, 3, 2]) {
    for (let start = 0; start + size <= content.length; start += 1) {
      const phrase = content.slice(start, start + size).join('');
      if (cpLength(phrase) >= 4 && compactText.includes(phrase)) return true;
    }
  }
  return false;
}

function headingContentHits(query, anchors, memory) {
  const heading = ['title', 'description', 'section'].map((key) => String(memory[key] ?? '')).join('\n').toLowerCase();
  let hits = 0;
  for (const token of bm25Tokens(query, anchors)) {
    const normalized = token.toLowerCase();
    if (cpLength(normalized) <= 1 || isIntentOnlyToken(normalized)) continue;
    if (heading.includes(normalized)) { hits += 1; continue; }
    if (normalized.endsWith('다') && cpLength(normalized) >= 4 && heading.includes(cpSlice(normalized.slice(0, -1), 0, 2))) hits += 1;
  }
  return hits;
}

/**
 * 낱말이 글에 있는가. 한글은 조사가 붙으므로 부분 일치로, 라틴·숫자는 낱말 앞머리에서만 본다 —
 * "rust" 가 "trust" 에, "pi" 가 "api" 에 걸리지 않게. 뒤는 열어 두어 "fail" 이 "fails" 에 걸린다.
 */
export function containsToken(text, token) {
  if (HANGUL_ONLY.test(token)) return text.includes(token);
  let from = 0;
  for (;;) {
    const at = text.indexOf(token, from);
    if (at < 0) return false;
    if (at === 0 || !/[A-Za-z0-9]/.test(text[at - 1])) return true;
    from = at + 1;
  }
}

export function lexicalScore(query, anchors, memory) {
  const text = memoryText(memory);
  const lower = text.toLowerCase();
  let score = 0;
  const reasons = [];
  const fuzzy = (memory._fuzzy_tokens ?? []).map(String).filter(Boolean);
  if (fuzzy.length) {
    score += 4 + Math.min(2, fuzzy.length);
    reasons.push('fuzzy_token');
  }
  const recall = isConversationalRecall(query);
  let hits = [];
  const heading = ['title', 'description', 'section'].map((key) => String(memory[key] ?? '')).join('\n');
  if (exactPhraseHit(query, text)) {
    score += 7; reasons.push('exact_phrase');
  } else if (recall && corePhraseHit(query, anchors, heading)) {
    score += 5.5; reasons.push('heading_core_phrase');
  } else if (recall && corePhraseHit(query, anchors, text)) {
    score += 5; reasons.push('core_phrase');
  } else if (corePhraseHit(query, anchors, text)) {
    score += 2; reasons.push('core_phrase');
  }
  if (datePhraseHit(query, text)) {
    score += 7; reasons.push('date_phrase');
  } else if (monthPhraseHit(query, text)) {
    score += 3; reasons.push('month_phrase');
  }
  if (recall && headingContentHits(query, anchors, memory) >= 2) {
    score += 1.5; reasons.push('heading_content');
  }
  const content = bm25Tokens(query, anchors).filter((token) => !BM25_INTENT_STOPWORDS.has(token) && cpLength(token) > 1);
  if (content.length) {
    hits = content.filter((token) => containsToken(lower, token.toLowerCase()));
    score += (hits.length / content.length) * 5;
    if (hits.length) reasons.push(`token_overlap=${hits.length}/${content.length}`);
    const desc = String(memory.description ?? '').toLowerCase();
    if (desc) {
      const descHits = content.filter((token) => containsToken(desc, token.toLowerCase()));
      if (descHits.length) {
        score += (descHits.length / content.length) * 3.5;
        reasons.push(`description_overlap=${descHits.length}/${content.length}`);
      }
    }
  }
  const strongHits = anchors.filter((anchor) => anchor.score >= STRONG_ANCHOR_THRESHOLD && containsToken(text, anchor.token));
  if (strongHits.length) {
    score += 2 + strongHits.length;
    reasons.push('strong_anchor');
  }
  return { score, reasons, hits };
}

export function tokenOverlapRatio(reasons) {
  for (const reason of reasons) {
    const match = /^token_overlap=(\d+)\/(\d+)$/.exec(reason);
    if (match) return Number(match[1]) / Math.max(Number(match[2]), 1);
  }
  return 0;
}

export function semanticScoreWeight(memory) {
  let raw = memory._semantic_distance;
  if (raw === undefined && !['bm25', 'hybrid_rrf'].includes(memory._score_kind)) raw = memory.score;
  if (raw === undefined || raw === null) return 0;
  const distance = Number(raw);
  if (!Number.isFinite(distance) || distance <= 0) return 0;
  return Math.min(12, Math.max(0, (MAX_LEXICAL_SEMANTIC_DISTANCE - distance) * 22));
}

export function retrievalWeight(memory, reasons = []) {
  const sem = semanticScoreWeight(memory);
  if (memory._score_kind === 'bm25') {
    let overlapHits = 0;
    for (const reason of reasons) {
      const match = /^token_overlap=(\d+)\/\d+$/.exec(reason);
      if (match) { overlapHits = Number(match[1]); break; }
    }
    if (overlapHits < 2 && !['exact_phrase', 'heading_core_phrase', 'fuzzy_token', 'date_phrase'].some((m) => reasons.includes(m))) return sem;
    return Math.min(3, Number(memory._bm25_score ?? 0) * 0.2) + sem;
  }
  if (memory._score_kind === 'hybrid_rrf') return Math.min(4, Number(memory._rrf_score ?? 0) * 60) + sem;
  return sem;
}

const round4 = (value) => Math.round(value * 1e4) / 1e4;

export function rankMemories(query, memories, anchors, limit, keyPrefix, now = Date.now(), common = null) {
  const recall = isConversationalRecall(query);
  const ranked = memories.map((memory) => {
    const { score: lexical, reasons, hits } = lexicalScore(query, anchors, memory);
    // 별칭·태그는 어휘 일치에만 쓴다. 외부 재정렬과 JSON 출력에는 원래 설명만 넘긴다.
    if (memory.description?.includes('\n')) memory = { ...memory, description: originalDescription(memory.description) };
    const extra = common === null ? {} : { _distinctive_hit: hits.some((token) => !common.has(token)) };
    let total = lexical + recencyWeight(memory, now) * (recall ? 0.5 : 1) + retrievalWeight(memory, reasons);
    if (symptomMatch(memory)) {
      total += SYMPTOM_MATCH_BONUS;
      reasons.push('symptom_match');
    }
    if (String(memory.meta ?? '') === '1') {
      total += META_PENALTY;
      reasons.push('meta_record');
    }
    const decay = rankDecayAdjustment(memory, now);
    total += decay.delta;
    if (decay.reason) reasons.push(decay.reason);
    const epistemic = epistemicAdjustment(memory);
    total += epistemic.delta;
    if (epistemic.reason) reasons.push(epistemic.reason);
    return {
      ...memory, ...extra,
      record_kind: decay.kind,
      epistemic: epistemic.epistemic,
      rank_score: round4(total),
      rank_reasons: reasons,
    };
  });
  ranked.sort((a, b) => (b.rank_score - a.rank_score) || (recencyWeight(b, now) - recencyWeight(a, now)));
  return dedupeResults(ranked, limit, keyPrefix);
}

/** 문서마다 한 자리(가장 점수 높은 조각), 같은 내용의 쌍둥이 기록도 한 자리. 백업 경로는 뺀다. */
export function dedupeResults(memories, limit, keyPrefix = null) {
  const seenPaths = new Set();
  const seenContent = new Set();
  const unique = [];
  for (const memory of memories) {
    const rel = String(memory.rel_path ?? '');
    const key = String(memory.key ?? '');
    const normalized = `/${rel.replace(/\\/g, '/').replace(/^\/+/, '')}`;
    if (['/backups/', '/backup/'].some((part) => normalized.includes(part))) continue;
    if (key && keyPrefix && !key.startsWith(keyPrefix)) continue;
    if (!rel || seenPaths.has(rel)) continue;
    const fingerprint = cpSlice(String(memory.content ?? '').replace(/\s+/g, ''), 0, 160);
    const contentKey = `${fingerprint}\u0000${String(memory.section ?? '')}`;
    if (fingerprint && seenContent.has(contentKey)) continue;
    seenPaths.add(rel);
    seenContent.add(contentKey);
    unique.push(memory);
    if (unique.length >= limit) break;
  }
  return unique;
}

export function symptomMatch(memory) {
  const distance = memory._symptom_distance;
  return distance !== undefined && distance <= SYMPTOM_MATCH_DISTANCE
    && memory._symptom_rank === 0 && memory._symptom_gap >= SYMPTOM_MATCH_GAP;
}

export function strongSemanticMatch(memory) {
  const distance = Number(memory._semantic_distance ?? 1);
  const gap = Number(memory._semantic_document_gap ?? 0);
  if (!Number.isFinite(distance) || !Number.isFinite(gap)) return false;
  if (distance <= STRONG_SEMANTIC_ABS_DISTANCE) return true;
  return distance <= MAX_SEMANTIC_DISTANCE && gap >= MIN_SEMANTIC_DOCUMENT_GAP;
}

export function resultWorthy(memory) {
  const reasons = (memory.rank_reasons ?? []).map(String);
  if (strongSemanticMatch(memory)) return true;
  const rank = Number(memory.rank_score ?? 0) || 0;
  if (rank < MIN_RESULT_RANK_SCORE) return false;
  if (reasons.includes('exact_phrase') || reasons.includes('date_phrase') || reasons.includes('symptom_match')) return true;
  const overlap = tokenOverlapRatio(reasons);
  // 겹친 낱말이 전부 흔한 낱말("build", "fails", "error")이면 어휘 증거가 아니다.
  if (memory._distinctive_hit === false) return false;
  // 벡터 검색이 돌았는데 이 문서가 의미상 멀면(또는 벡터 상위에 없으면) 우연한 부분 일치는 버린다.
  if (memory._vector_checked) {
    const distance = memory._semantic_distance === undefined ? 1 : Number(memory._semantic_distance);
    if (distance > MAX_LEXICAL_SEMANTIC_DISTANCE) return rank >= MIN_PARTIAL_LEXICAL_RANK_SCORE && overlap >= 0.67;
  }
  return rank >= MIN_PARTIAL_LEXICAL_RANK_SCORE && overlap >= MIN_RESULT_TOKEN_OVERLAP;
}

export function trustedResults(memories) {
  const trusted = memories.filter(resultWorthy);
  const paths = new Set(trusted.map((m) => String(m.rel_path ?? '')));
  // 0번 자리의 우연한 어휘 일치가 상위 창의 진짜 바꿔 말하기를 밀어내지 않게, 강한 의미 일치를 건진다.
  for (const memory of memories.slice(0, SEMANTIC_RESCUE_WINDOW)) {
    const rel = String(memory.rel_path ?? '');
    if (strongSemanticMatch(memory) && !paths.has(rel)) {
      trusted.push(memory);
      paths.add(rel);
    }
  }
  return trusted.sort((a, b) => (Number(b.rank_score) || 0) - (Number(a.rank_score) || 0));
}

export function lexicalResultDecisive(memories) {
  if (!memories.length || !resultWorthy(memories[0])) return false;
  const top = memories[0];
  if ((Number(top.rank_score) || 0) < 12) return false;
  // 글자 그대로 일치할 때만 벡터 검색을 건너뛴다.
  return (top.rank_reasons ?? []).includes('exact_phrase');
}

export function selectResultAmount(memories, limit) {
  const trusted = trustedResults(memories);
  if (!trusted.length || limit <= 0) return [];
  const selected = [trusted[0]];
  const groupOf = (m) => String(m.rel_path || m.key || '');
  const used = new Set([groupOf(trusted[0])]);
  const top = Number(trusted[0].rank_score) || 0;
  for (const memory of trusted.slice(1)) {
    if (top - (Number(memory.rank_score) || 0) > RESULT_NEAR_TIE_DELTA) break;
    const group = groupOf(memory);
    if (group && used.has(group)) continue;
    selected.push(memory);
    if (group) used.add(group);
    if (selected.length >= limit) break;
  }
  return selected;
}

export function mergeRanked(...lists) {
  const best = new Map();
  // 한 문서가 두 표현에서 다 나오면, 관련성 문턱을 넘은 쪽을 먼저, 그다음 점수가 높은 쪽을 남긴다.
  // 점수만 보면 문턱을 못 넘은 높은 점수가 다른 표현에서 넘은 증거를 가린다.
  const better = (a, b) => {
    const wa = resultWorthy(a);
    const wb = resultWorthy(b);
    if (wa !== wb) return wa;
    return (Number(a.rank_score) || 0) > (Number(b.rank_score) || 0);
  };
  for (const memories of lists) {
    for (const memory of memories) {
      const key = String(memory.rel_path ?? '') || `__nosec__:${memory.section ?? ''}`;
      if (!best.has(key) || better(memory, best.get(key))) best.set(key, memory);
    }
  }
  return [...best.values()].sort((a, b) => (Number(b.rank_score) || 0) - (Number(a.rank_score) || 0));
}

// ── 한 질의 ──────────────────────────────────────────────────────────────────

/**
 * 한 표현(원문 또는 영어)으로 찾는다. `context` = { store, config, keyPrefix, queryVector(text) → Float32Array|null }.
 */
export async function searchMemories(context, query, limit, { original = true } = {}) {
  const anchors = extractAnchors(query);
  const { config } = context;
  const candidates = searchBm25(context, query, anchors, config.topK);
  const rankLimit = Math.max(limit * 4, limit);
  const common = commonTokens(context, bm25Tokens(query, anchors));
  const lexicalRanked = rankMemories(query, candidates, anchors, rankLimit, context.keyPrefix, context.now, common);
  if (lexicalResultDecisive(lexicalRanked)) return lexicalRanked;

  let memories = [];
  try {
    const vector = await context.queryVector(query);
    if (vector) {
      const nearest = nearestChunks(context, vector, { probes: original });
      memories = searchHybrid(context, query, nearest, anchors, config.topK);
      const vectorResults = searchVector(nearest, Math.max(config.topK, VECTOR_TOP_K));
      memories.push(...highConfidenceVectorResults(vectorResults, config.maxVectorDistance));
      // 문서 거리·순위·다음 문서와의 차이는 모든 조각의 정확한 거리로 잰다. 상위 40조각만 보면 그 끝
      // 문서는 "다음 문서" 가 없어 차이가 1.0 에서 빠진 값이 되고, 아무 문서나 의미가 뚜렷한 척한다.
      applySemanticEvidence([...candidates, ...memories], nearest.map(({ row, distance }) => ({ rel_path: row.rel, score: distance })));
      applySymptomEvidence([...candidates, ...memories], nearest);
    }
  } catch {
    memories = [];
  }
  return rankMemories(query, [...candidates, ...memories], anchors, rankLimit, context.keyPrefix, context.now, common);
}

/** 기록 파일의 COMMON_TOKEN_SHARE 넘게에 나오는 질의 낱말. 그런 낱말끼리만 겹친 것은 우연이다. */
export function commonTokens(context, tokens, share = COMMON_TOKEN_SHARE) {
  const files = context.store.fileCount() || 1;
  const common = new Set();
  for (const token of tokens) {
    const term = ftsTerm(token);
    if (!term) continue;
    const match = term.endsWith('*') ? term : `${term}*`;
    let count = 0;
    try { count = context.store.documentFrequency(match); } catch { continue; }
    // 기록이 몇 안 되는 저장소에서는 한 파일에만 나오는 낱말이 그대로 드문 낱말이다.
    if (count > Math.max(1, share * files)) common.add(token);
  }
  return common;
}

// ── 보여주기 ─────────────────────────────────────────────────────────────────

export const SYMPTOM_SECTIONS = ['Symptom', '증상'];
export const ANSWER_SECTIONS = ['Conclusion', '결론'];

/** 증상 절에 걸리면 같은 파일의 결론을 대신 보여준다. 이미 결과에 있는 파일은 한 번만. */
export function answerSymptomHits(memories, memoryRoot) {
  const out = [];
  const seen = new Set();
  for (let memory of memories) {
    const rel = String(memory.rel_path ?? '');
    if (rel && seen.has(rel)) continue;
    if (rel && SYMPTOM_SECTIONS.includes(String(memory.section ?? '').trim())) {
      let text = null;
      try { text = readFileSync(path.join(memoryRoot, rel), 'utf8'); } catch {}
      if (text !== null) {
        for (const heading of ANSWER_SECTIONS) {
          const body = markdownSection(text, heading);
          if (body) {
            memory = { ...memory, section: `${heading} (found by symptom)`, content: body, content_preview: body };
            break;
          }
        }
      }
    }
    if (rel) seen.add(rel);
    out.push(memory);
  }
  return out;
}

export function formatContext(memories, includePaths = false, now = Date.now()) {
  if (!memories.length) return '';
  const parts = memories.map((memory) => {
    const section = memory.section ? ` - ${memory.section}` : '';
    const kind = memory.record_kind ?? classifyRecordKind(memory);
    const epistemic = memory.epistemic ?? classifyEpistemic(memory);
    const badges = [];
    if (epistemic === 'inferred') badges.push('[inferred]');
    if (kind === 'archived') badges.push('[archived]');
    const tagSuffix = badges.length ? ` ${badges.join(' ')}` : '';
    const age = formatAgeStamp(memory, now);
    let where = '';
    if (includePaths && memory.rel_path) where = `\n[${memory.rel_path}]${age ? ` ${age}` : ''}`;
    else if (age) where = `\n${age}`;
    const content = String(memory.content_preview ?? memory.content ?? '');
    return `**${memory.title}**${section}${tagSuffix}${where}\n${content}`;
  });
  return `${VERIFY_CUE}\n\n${parts.join('\n\n---\n\n')}`;
}

function isoUtc(date) {
  const ms = date.getTime();
  const whole = new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, '');
  const micros = Math.round((ms / 1000 - Math.floor(ms / 1000)) * 1e6);
  return `${whole}${micros ? `.${String(micros).padStart(6, '0')}` : ''}+00:00`;
}

export function jsonContext(memories, now = Date.now()) {
  const serialized = memories.map((memory) => {
    // `score` 는 CLI 경계에서 최종 랭킹 점수(클수록 좋음)다. 검색 단계의 값은 retrieval_score 로 남긴다.
    const item = {
      ...memory,
      record_kind: memory.record_kind ?? classifyRecordKind(memory),
      epistemic: memory.epistemic ?? classifyEpistemic(memory),
      retrieval_score: memory.score ?? 0,
      score: memory.rank_score ?? 0,
    };
    const date = memoryDate(memory);
    if (date !== null) {
      item.updated_at = isoUtc(date);
      item.age_days = memoryAgeDays(memory, now);
    }
    return item;
  });
  return JSON.stringify(serialized, null, 2);
}

