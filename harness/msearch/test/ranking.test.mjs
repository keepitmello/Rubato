// Recency from git history, chunking, per-document dedupe, the relevance gate, and the age stamp.
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { chunkMarkdown, MAX_CHUNKS_PER_FILE } from '../src/chunk.mjs';
import { GitAge, isNoBumpCommit } from '../src/git-age.mjs';
import { bm25Tokens } from '../src/query.mjs';
import {
  corePhraseHit, dedupeResults, formatContext, jsonContext, lexicalScore, selectResultAmount, trustedResults, VERIFY_CUE,
} from '../src/search.mjs';
import { git, gitRepo, tempDir, write } from './helpers.mjs';

describe('git recency', () => {
  let tmp;
  beforeEach(() => { tmp = tempDir('msearch-git-'); });
  afterEach(() => tmp.cleanup());

  test('maintenance and translation commits do not bump the age; a substantive commit does', () => {
    const repo = gitRepo(tmp.dir);
    const doc = path.join(repo, 'decisions', 'cache.md');
    const commit = (text, message, ts) => {
      write(doc, text);
      git(repo, 'add', '.');
      git(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message, '--date', `${ts} +0000`);
    };
    process.env.GIT_COMMITTER_DATE = `${1_700_000_000} +0000`;
    commit('---\ndescription: Cache rule\n---\n\n## Conclusion\n- Keep prefix.\n', 'record cache rule', 1_700_000_000);
    process.env.GIT_COMMITTER_DATE = `${1_710_000_000} +0000`;
    commit('---\ndescription: Cache rule\n---\n\n## Conclusion\n- Keep prefix clean.\n', 'dream: tidy cache rule\n\nRubato-No-Bump-Age: true', 1_710_000_000);
    process.env.GIT_COMMITTER_DATE = `${1_720_000_000} +0000`;
    commit('---\ndescription: Cache rule (en)\n---\n\n## Conclusion\n- Keep prefix clean.\n', 'dream: translate 1 record(s) into English (batch 1/1)', 1_720_000_000);
    assert.equal(Math.trunc(new GitAge().mtime(doc)), 1_700_000_000);
    process.env.GIT_COMMITTER_DATE = `${1_730_000_000} +0000`;
    commit('---\ndescription: Cache rule updated\n---\n\n## Conclusion\n- Keep prefix + model.\n', 'update cache rule after incident', 1_730_000_000);
    delete process.env.GIT_COMMITTER_DATE;
    assert.equal(Math.trunc(new GitAge().mtime(doc)), 1_730_000_000);
  });

  test('an uncommitted file falls back to its modification time', () => {
    const file = write(path.join(tmp.dir, 'loose.md'), '# x\n');
    const age = new GitAge().mtime(file);
    assert.ok(Math.abs(age - Date.now() / 1000) < 120);
  });

  test('the trailer must sit in the last paragraph', () => {
    assert.equal(isNoBumpCommit('fix\n\nRubato-No-Bump-Age: true'), true);
    assert.equal(isNoBumpCommit('Rubato-No-Bump-Age: true\n\nreal change'), false);
  });
});

test('frontmatter description reaches the summary chunk and the per-file cap holds', () => {
  const sections = Array.from({ length: 10 }, (_, i) => `## Section ${i}\n${'word '.repeat(800)}`).join('\n\n');
  const content = `---\ndescription: "Why cache prefix stays fixed"\n---\n\n# Cache Prefix\n\n## Conclusion\n- Keep it fixed.\n\n${sections}`;
  const chunks = chunkMarkdown(content, { file: '/x/huge.md', rel: 'r/huge.md', mtime: 0, keyPrefix: 'k:' });
  assert.ok(chunks.length <= MAX_CHUNKS_PER_FILE);
  assert.equal(chunks[0].chunkIdx, 'summary');
  assert.equal(chunks[0].description, 'Why cache prefix stays fixed');
  assert.ok(chunks[0].content.includes('Why cache prefix stays fixed'));
  assert.equal(chunks[0].key, `k:${chunks[0].key.split(':')[1]}:summary`);
});

test('dedupe keeps one slot per document, drops backup paths, and keeps archive paths for rank decay', () => {
  const out = dedupeResults([
    { rel_path: 'rubato/repo/archive/decisions/old.md', section: 'Summary', content: 'old', key: '' },
    { rel_path: 'rubato/backups/copy.md', section: 'Summary', content: 'backup', key: '' },
    { rel_path: 'rubato/repo/decisions/a.md', section: 'Summary', content: 'first chunk', key: '' },
    { rel_path: 'rubato/repo/decisions/a.md', section: 'Rationale', content: 'second chunk', key: '' },
    { rel_path: 'rubato/repo/decisions/b.md', section: 'Summary', content: 'other doc', key: '' },
  ], 5);
  assert.deepEqual(out.map((m) => m.rel_path), [
    'rubato/repo/archive/decisions/old.md',
    'rubato/repo/decisions/a.md',
    'rubato/repo/decisions/b.md',
  ]);
});

test('a strong semantic match is rescued beyond slot zero', () => {
  const trusted = trustedResults([
    { rel_path: 'a.md', rank_score: 9.0, rank_reasons: ['token_overlap=1/4'], _vector_checked: true, _semantic_distance: 0.75 },
    { rel_path: 'b.md', rank_score: 7.5, rank_reasons: [], _vector_checked: true, _semantic_distance: 0.42, _semantic_document_gap: 0.05 },
  ]);
  assert.deepEqual(trusted.map((m) => m.rel_path), ['b.md']);
});

test('nothing worthy means no results (the caller prints NO RELEVANT MEMORY)', () => {
  assert.deepEqual(selectResultAmount([{ rel_path: 'a.md', rank_score: 6, rank_reasons: ['token_overlap=1/3'] }], 3), []);
});

test('the age stamp and the verification cue', () => {
  const now = Date.now();
  const rendered = formatContext([{
    title: 'cache-key', section: 'Conclusion', rel_path: 'rubato/repo/decisions/cache-key.md',
    mtime: String((now - 10 * 86_400_000) / 1000), content: 'Keep the prefix stable.',
  }], true, now);
  assert.ok(rendered.startsWith(VERIFY_CUE));
  assert.ok(rendered.includes('[rubato/repo/decisions/cache-key.md] (updated 10d ago)'));
});

test('--json reports the final rank as score and keeps the retrieval value', () => {
  const [item] = JSON.parse(jsonContext([{ rel_path: 'a.md', score: 0.41, rank_score: 13.2, mtime: '1700000000.0' }]));
  assert.equal(item.score, 13.2);
  assert.equal(item.retrieval_score, 0.41);
  assert.equal(item.updated_at, '2023-11-14T22:13:20+00:00');
  assert.ok(Number.isInteger(item.age_days));
});

describe('english query words', () => {
  test('function words are not evidence', () => {
    const tokens = bm25Tokens('Postgres index is not used and a sequential scan is performed', []);
    for (const word of ['is', 'not', 'and']) assert.ok(!tokens.includes(word));
    assert.ok(tokens.includes('postgres'));
    assert.ok(tokens.includes('sequential'));
  });
  test('a phrase of function words is not a core phrase', () => {
    assert.equal(corePhraseHit('Postgres index is not used', [], 'this value is not used anywhere'), false);
  });
  test('Korean particles come off before matching', () => {
    const { reasons } = lexicalScore('브리지를 통해서 요청', [], { title: '브리지 연결', content: '요청이 느리다', rel_path: 'a.md' });
    assert.ok(reasons.includes('token_overlap=2/3'));
  });
});

describe('lexical evidence rules added with exact search', () => {
  test('Latin words match at a word start only; Hangul matches inside words', async () => {
    const { containsToken } = await import('../src/search.mjs');
    assert.equal(containsToken('we trust the build', 'rust'), false);
    assert.equal(containsToken('the api endpoint', 'pi'), false);
    assert.equal(containsToken('tests fails often', 'fail'), true);
    assert.equal(containsToken('rust-lang', 'rust'), true);
    assert.equal(containsToken('브리지를 통해서', '브리지'), true);
  });

  test('overlap made only of common words does not pass the lexical gate', async () => {
    const { resultWorthy } = await import('../src/search.mjs');
    const base = { rank_score: 11, rank_reasons: ['token_overlap=3/6'], _vector_checked: true, _semantic_distance: 0.64 };
    assert.equal(resultWorthy({ ...base, _distinctive_hit: true }), true);
    assert.equal(resultWorthy({ ...base, _distinctive_hit: false }), false);
    assert.equal(resultWorthy({ ...base, _distinctive_hit: false, rank_reasons: ['exact_phrase', 'token_overlap=3/6'] }), true);
  });

  test('the last document in a distance list is not a standout just because nothing follows it', async () => {
    const { applySemanticEvidence, strongSemanticMatch } = await import('../src/search.mjs');
    const near = [{ rel_path: 'a.md', score: 0.55 }, { rel_path: 'b.md', score: 0.56 }, { rel_path: 'c.md', score: 0.64 }, { rel_path: 'd.md', score: 0.645 }];
    const top40 = near.slice(0, 3);
    const viaTop = [{ rel_path: 'c.md' }];
    applySemanticEvidence(viaTop, top40);
    assert.equal(strongSemanticMatch(viaTop[0]), true, 'a cut-off list makes its last entry look distinct');
    const viaAll = [{ rel_path: 'c.md' }];
    applySemanticEvidence(viaAll, near);
    assert.equal(strongSemanticMatch(viaAll[0]), false);
  });
});

test('common query words are counted per file with prefix matching', async () => {
  const { loadConfig } = await import('../src/config.mjs');
  const { openStore } = await import('../src/store.mjs');
  const { commonTokens } = await import('../src/search.mjs');
  const tmp = tempDir();
  try {
    const store = await openStore(loadConfig({ HOME: tmp.dir, MSEARCH_STATE_DIR: tmp.dir }));
    for (let i = 0; i < 20; i += 1) {
      const body = i < 5 ? 'the build fails with an error' : `note ${i} about lanterns`;
      store.writeFile(`r/${i}.md`, 'f', 's', [{ key: `k:${i}:0`, filePath: `/x/${i}.md`, title: 't', description: '', section: '', content: body, chunkIdx: '0', mtime: 0, meta: '0', body, vector: null }]);
    }
    const common = commonTokens({ store }, ['build', 'fail', 'lanterns', 'zebra'], 0.3);
    assert.deepEqual([...common].sort(), ['lanterns']);
    assert.deepEqual([...commonTokens({ store }, ['build', 'fail'], 0.2)].sort(), ['build', 'fail']);
    store.close();
  } finally {
    tmp.cleanup();
  }
});
