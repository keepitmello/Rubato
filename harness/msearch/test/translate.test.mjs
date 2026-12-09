// A Korean query also runs as English: translated once, cached per model and prompt, off on failure.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { mergeRanked } from '../src/search.mjs';
import { TRANSLATION_MODEL_DEFAULT, translationRequest } from '../src/translate-prompt.mjs';
import { englishQuery, translationModel } from '../src/translate.mjs';
import { tempDir } from './helpers.mjs';

describe('englishQuery', () => {
  let tmp;
  let cachePath;
  beforeEach(() => { tmp = tempDir('msearch-translate-'); cachePath = path.join(tmp.dir, 'query-translations.json'); });
  afterEach(() => tmp.cleanup());
  const run = (query, translate, env = {}) => englishQuery(query, { env, cachePath, translate });

  test('an English query is not translated', async () => {
    assert.equal(await run('prompt cache prefix', () => { throw new Error('no call'); }), null);
  });
  test('a Korean query is translated once and cached', async () => {
    let calls = 0;
    const translate = async () => { calls += 1; return 'prompt cache hit target'; };
    assert.equal(await run('프롬프트 캐시 히트 목표', translate), 'prompt cache hit target');
    assert.equal(await run('프롬프트 캐시 히트 목표', translate), 'prompt cache hit target');
    assert.equal(calls, 1);
    assert.deepEqual(JSON.parse(readFileSync(cachePath, 'utf8')).entries, { '프롬프트 캐시 히트 목표': 'prompt cache hit target' });
  });
  test('a cache from another model or prompt is not reused', async () => {
    writeFileSync(cachePath, JSON.stringify({ version: 'old', entries: { '사고 설정': 'accident settings' } }));
    let calls = 0;
    assert.equal(await run('사고 설정', async () => { calls += 1; return 'thinking settings'; }), 'thinking settings');
    assert.equal(calls, 1);
  });
  test('the model passed to the translator is gpt-6-luna unless overridden', async () => {
    const seen = [];
    await run('캐시 조건', async (_q, model) => { seen.push(model); return 'cache condition'; });
    await run('다른 질의', async (_q, model) => { seen.push(model); return 'another query'; }, { MSEARCH_TRANSLATE_MODEL: 'gpt-4.1-mini' });
    assert.deepEqual(seen, ['gpt-6-luna', 'gpt-4.1-mini']);
    assert.equal(translationModel({}), TRANSLATION_MODEL_DEFAULT);
  });
  test('failure or switch-off means the original alone', async () => {
    assert.equal(await run('캐시 98% 조건', async () => { throw new Error('offline'); }), null);
    assert.equal(await run('캐시 98% 조건 꺼짐', () => { throw new Error('no call'); }, { MSEARCH_TRANSLATE: '0' }), null);
  });
});

test('the request has no temperature (gpt-6-luna rejects 0) and turns reasoning off', () => {
  const body = translationRequest('사고 설정');
  assert.equal(body.model, 'gpt-6-luna');
  assert.equal(body.reasoning_effort, 'none');
  assert.equal('temperature' in body, false);
  assert.equal(body.messages.at(-1).content, '<query>사고 설정</query>');
  assert.match(body.messages[0].content, /사고 = thinking/);
});

test('merge keeps each file once with its best score, preferring a rendering that passed the gate', () => {
  const merged = mergeRanked(
    [{ rel_path: 'a.md', rank_score: 15.0 }, { rel_path: 'b.md', rank_score: 9.0 }],
    [{ rel_path: 'b.md', rank_score: 12.0 }, { rel_path: 'c.md', rank_score: 3.0 }],
  );
  assert.deepEqual(merged.map((m) => [m.rel_path, m.rank_score]), [['a.md', 15.0], ['b.md', 12.0], ['c.md', 3.0]]);
  const worthy = { rel_path: 'd.md', rank_score: 13.4, rank_reasons: [], _semantic_distance: 0.47, _vector_checked: true };
  const [kept] = mergeRanked([{ rel_path: 'd.md', rank_score: 13.6, rank_reasons: ['token_overlap=1/5'], _vector_checked: true }], [worthy]);
  assert.equal(kept, worthy);
});
