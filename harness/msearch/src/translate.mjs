// Records are written in English; a query with Hangul also runs as its English rendering, so a
// Korean question finds an English record. The original still runs: `## Symptom` and quotes keep
// the user's own words. One small model call per new query, cached; without it, the original alone.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { sha256 } from './corpus.mjs';
import { TRANSLATION_MODEL_DEFAULT, TRANSLATION_PROMPT } from './translate-prompt.mjs';

export const HANGUL_RE = /[\u1100-\u11FF\u3131-\u318E\uAC00-\uD7A3]/;

export function translationModel(env = process.env) {
  return String(env.MSEARCH_TRANSLATE_MODEL ?? '').trim() || TRANSLATION_MODEL_DEFAULT;
}

/** The cache belongs to one model and prompt; a change starts it over. */
export function cacheVersion(model) {
  return sha256(`${model}\n${TRANSLATION_PROMPT}`).slice(0, 12);
}

/**
 * The English rendering of a query with Hangul, or null (no Hangul, turned off, or it failed).
 * `translate(query, model)` does the network call; `cachePath` is `<state>/query-translations.json`.
 */
export async function englishQuery(query, { env = process.env, cachePath, translate }) {
  if (!HANGUL_RE.test(query) || env.MSEARCH_TRANSLATE === '0') return null;
  const model = translationModel(env);
  const version = cacheVersion(model);
  let stored = {};
  try { stored = JSON.parse(readFileSync(cachePath, 'utf8')); } catch {}
  let cache = stored && typeof stored === 'object' && stored.version === version ? stored.entries : null;
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) cache = {};
  let found = Object.hasOwn(cache, query) ? cache[query] : null;
  if (typeof found !== 'string') {
    try {
      found = String(await translate(query, model) ?? '').trim().replace(/^"+|"+$/g, '').trim();
    } catch {
      return null;
    }
    if (!found) return null;
    cache[query] = found;
    try {
      mkdirSync(path.dirname(cachePath), { recursive: true });
      const temp = `${cachePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version, entries: cache }, null, 1), 'utf8');
      renameSync(temp, cachePath);
    } catch {}
  }
  return found.trim() && found.trim() !== query.trim() ? found : null;
}
