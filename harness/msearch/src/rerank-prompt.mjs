// The one copy of the listwise reranking prompt and request shape. msearch sends it to OpenAI
// directly when the user has their own key; the Rubato AI gateway imports this file so the
// shared-key `/v1/rerank` route answers the same way.

export const RERANK_MODEL_DEFAULT = 'gpt-6-luna';
export const RERANK_MAX_CANDIDATES = 15;
export const RERANK_SNIPPET_CHARS = 120;
export const RERANK_MAX_QUERY_CHARS = 500;
export const RERANK_MAX_CANDIDATE_CHARS = 420;
export const RERANK_MAX_COMPLETION_TOKENS = 120;

export const RERANK_PROMPT = [
  'Strict memory retrieval reranker for a coding agent.',
  'Select ONLY candidates that genuinely answer or provide required evidence for the query.',
  '- Grade 3 = direct answer/rule, 2 = needed companion doc for multi-part query. Omit irrelevant or keyword-only overlaps.',
  '- Return {"selected":[]} if nothing genuinely answers the query (out-of-domain or incidental word overlap).',
  '- Prefer current explicit decision/rule over older general notes or [inferred] observations. Keep [archived] only if query asks about past/deprecated context.',
  '- Max 3 items, best-first JSON: {"selected":[{"id":1,"grade":3}]}',
].join('\n');

const clip = (text, max) => {
  const s = String(text ?? '');
  return /[\uD800-\uDFFF]/.test(s) ? Array.from(s).slice(0, max).join('') : s.slice(0, max);
};

/** Format one candidate summary line for listwise reranking. */
export function formatRerankCandidate(candidate, index) {
  const flags = [
    candidate.record_kind || 'general',
    candidate.epistemic || 'observed',
    candidate.age_days === null || candidate.age_days === undefined ? '?' : `${candidate.age_days}d`,
  ].join(',');
  const snippet = clip(String(candidate.content ?? '').replace(/\s+/g, ' ').trim(), RERANK_SNIPPET_CHARS);
  const title = String(candidate.title ?? '').replace(/\s+/g, ' ').trim();
  const description = String(candidate.description ?? '').replace(/\s+/g, ' ').trim();
  const header = description ? `${title} — ${description}` : title;
  const line = `[${index + 1}](${flags}) ${candidate.rel_path} | ${header} | ${snippet}`;
  return clip(line, RERANK_MAX_CANDIDATE_CHARS);
}

/** The chat.completions body both OpenAI-direct and gateway routes send. */
export function rerankRequest(query, candidateLines, model = RERANK_MODEL_DEFAULT) {
  const q = clip(String(query ?? '').trim(), RERANK_MAX_QUERY_CHARS);
  const lines = candidateLines.slice(0, RERANK_MAX_CANDIDATES).map((line) => clip(line, RERANK_MAX_CANDIDATE_CHARS));
  return {
    model,
    reasoning_effort: 'none',
    response_format: { type: 'json_object' },
    max_completion_tokens: RERANK_MAX_COMPLETION_TOKENS,
    messages: [
      { role: 'system', content: RERANK_PROMPT },
      { role: 'user', content: `Q: ${q}\n${lines.join('\n')}` },
    ],
  };
}

/**
 * Parse listwise rerank JSON output.
 * Returns an array of `{ id, grade }` (1-based ids, grade >= 2, deduped) when valid JSON with a
 * `selected` array is present; returns `null` on malformed output so the caller can fall back.
 */
export function parseRerankSelection(raw, maxId, limit = 3) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { return null; }
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.selected)) return null;
  const out = [];
  const seen = new Set();
  for (const item of parsed.selected) {
    const id = Number(item && typeof item === 'object' ? item.id : item);
    const grade = Number(item && typeof item === 'object' && item.grade !== undefined ? item.grade : 2);
    if (!Number.isInteger(id) || id < 1 || id > maxId || seen.has(id) || grade < 2) continue;
    seen.add(id);
    out.push({ id, grade });
    if (out.length >= limit) break;
  }
  return out;
}
