// Selective lightweight listwise reranking over top hybrid candidates.
// Skips unambiguous exact/symptom hits so clear lookups stay fast (~60ms, $0); triggers on
// paraphrases, multi-part queries and borderline hits. Any API/network error returns `null` so
// search falls back cleanly to 1st-stage hybrid results.

import {
  formatRerankCandidate, parseRerankSelection, RERANK_MAX_CANDIDATES, RERANK_MODEL_DEFAULT,
} from './rerank-prompt.mjs';
import { classifyEpistemic, classifyRecordKind, memoryAgeDays } from './search.mjs';

const OFF_VALUES = new Set(['0', 'off', 'false', 'none', 'disabled']);
const MULTI_PART_HINT_RE = /이랑|랑\s|하고\s|그리고|\band\b|\bboth\b|함께|및\s/i;

export function rerankEnabled(env = process.env, config = null) {
  const raw = String(env.MSEARCH_RERANK ?? '').trim().toLowerCase();
  if (raw) return !OFF_VALUES.has(raw);
  if (typeof config?.searchRerank === 'boolean') return config.searchRerank;
  return true;
}

export function rerankModel(env = process.env) {
  return String(env.MSEARCH_RERANK_MODEL ?? '').trim() || RERANK_MODEL_DEFAULT;
}

/**
 * Decide whether the 1st-stage hybrid pool needs listwise reranking.
 * Unambiguous verbatim or symptom hits with a wide score margin skip the network call.
 */
export function shouldRerank(pool, query) {
  if (!Array.isArray(pool) || !pool.length) return false;
  const top = pool[0];
  const reasons = (top.rank_reasons ?? []).map(String);
  const topScore = Number(top.rank_score ?? 0);
  const secondScore = pool.length > 1 ? Number(pool[1].rank_score ?? 0) : -Infinity;
  const gap = topScore - secondScore;
  const isClearMatch = reasons.includes('exact_phrase') || reasons.includes('symptom_match');
  if (!MULTI_PART_HINT_RE.test(String(query ?? '')) && isClearMatch && topScore >= 15 && gap >= 3.5) {
    return false;
  }
  return true;
}

/**
 * Run selective reranking.
 * - Returns `null` when skipped, disabled, or failed (caller falls back to 1st-stage selection).
 * - Returns `[]` when the reranker explicitly abstained (no candidate genuinely answers the query).
 * - Returns selected memories (up to `limit`) in best-first order otherwise.
 */
export async function rerankCandidates(query, pool, {
  env = process.env,
  config = null,
  now = Date.now(),
  limit = 3,
  maxCandidates = RERANK_MAX_CANDIDATES,
  rerank,
} = {}) {
  if (limit <= 0 || !rerankEnabled(env, config) || typeof rerank !== 'function') return null;
  if (!shouldRerank(pool, query)) return null;
  const topCands = pool.slice(0, maxCandidates);
  const lines = topCands.map((memory, idx) => formatRerankCandidate({
    rel_path: memory.rel_path,
    title: memory.title,
    description: memory.description,
    content: memory.content,
    record_kind: memory.record_kind ?? classifyRecordKind(memory),
    epistemic: memory.epistemic ?? classifyEpistemic(memory),
    age_days: memoryAgeDays(memory, now),
  }, idx));
  let response;
  try {
    response = await rerank(query, lines, rerankModel(env));
  } catch {
    return null;
  }
  const selected = parseRerankSelection(response, topCands.length, limit);
  if (selected === null) return null;
  return selected.map(({ id, grade }) => ({ ...topCands[id - 1], _rerank_grade: grade }));
}
