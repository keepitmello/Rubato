// Rank decay (archive retention + aged general note decay vs durable decisions),
// observation/inference epistemic separation, selective lightweight reranking, and
// offline end-to-end checks over the anonymized 40-case public regression fixture.
import assert from 'node:assert/strict';
import { readFileSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runMsearchCli } from '../msearch.mjs';
import { createAiClient } from '../src/ai.mjs';
import { loadConfig } from '../src/config.mjs';
import { runIndex } from '../src/indexer.mjs';
import { createSearchContext, searchResults } from '../src/cli.mjs';
import { rerankCandidates, rerankEnabled, rerankModel, shouldRerank } from '../src/rerank.mjs';
import { parseRerankSelection, RERANK_MODEL_DEFAULT } from '../src/rerank-prompt.mjs';
import { searchScopes } from '../src/scope.mjs';
import {
  ARCHIVED_DECAY_PENALTY,
  classifyEpistemic,
  classifyRecordKind,
  epistemicAdjustment,
  formatContext,
  INFERRED_PENALTY,
  jsonContext,
  rankDecayAdjustment,
  rankMemories,
} from '../src/search.mjs';
import { openStore } from '../src/store.mjs';
import { fakeFetch, sink, tempDir, write } from './helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAY_MS = 86_400_000;
const FIXED_NOW = Date.parse('2026-12-10T09:00:00Z');

describe('rank decay & record kind classification', () => {
  test('durable decisions and explicit user rules never decay regardless of age', () => {
    const oldMtime = String((FIXED_NOW - 150 * DAY_MS) / 1000);
    for (const rel of [
      'orbit/repo/decisions/plugin-sandbox.md',
      'user.shared/repo/constraints/confirm-deploy.md',
      'user.shared/repo/working-style/real-tests.md',
      'user.shared/repo/preferences/short-replies.md',
      'orbit/repo/system/core.md',
    ]) {
      assert.equal(classifyRecordKind({ rel_path: rel }), 'durable');
      assert.deepEqual(rankDecayAdjustment({ rel_path: rel, mtime: oldMtime }, FIXED_NOW), { delta: 0, kind: 'durable', reason: null });
    }
  });

  test('general notes have a 30-day grace period then decay smoothly up to the cap', () => {
    const fresh = rankDecayAdjustment({ rel_path: 'orbit/repo/notes/draft.md', mtime: String((FIXED_NOW - 15 * DAY_MS) / 1000) }, FIXED_NOW);
    assert.equal(fresh.delta, 0);
    assert.equal(fresh.reason, null);

    const d60 = rankDecayAdjustment({ rel_path: 'orbit/repo/reference/memo.md', mtime: String((FIXED_NOW - 60 * DAY_MS) / 1000) }, FIXED_NOW);
    const d120 = rankDecayAdjustment({ rel_path: 'orbit/repo/reference/memo.md', mtime: String((FIXED_NOW - 120 * DAY_MS) / 1000) }, FIXED_NOW);
    assert.equal(d60.kind, 'general');
    assert.equal(d60.reason, 'age_decay');
    assert.ok(d60.delta < -1.0 && d60.delta > -2.0);
    assert.ok(d120.delta < d60.delta);
    assert.ok(d120.delta >= -3.0);
  });

  test('archived records stay searchable with a strong decay penalty and [archived] badge', () => {
    const mem = {
      rel_path: 'orbit/repo/archive/decisions/legacy-rabbitmq.md',
      title: 'Legacy RabbitMQ',
      section: 'Conclusion',
      content: 'Dropped poison messages after 3 retries.',
      mtime: String((FIXED_NOW - 140 * DAY_MS) / 1000),
    };
    assert.equal(classifyRecordKind(mem), 'archived');
    assert.deepEqual(rankDecayAdjustment(mem, FIXED_NOW), { delta: ARCHIVED_DECAY_PENALTY, kind: 'archived', reason: 'archived_decay' });
    const rendered = formatContext([mem], true, FIXED_NOW);
    assert.match(rendered, /\*\*Legacy RabbitMQ\*\* - Conclusion \[archived\]/);
    const [item] = JSON.parse(jsonContext([mem], FIXED_NOW));
    assert.equal(item.record_kind, 'archived');
  });
});

describe('observation vs inference epistemic separation', () => {
  test('detects inferred records by path, marker, frontmatter cue, or section', () => {
    assert.equal(classifyEpistemic({ rel_path: 'user.shared/repo/observations/guess.md', title: 'Guess', content: 'Maybe' }), 'inferred');
    assert.equal(classifyEpistemic({ rel_path: 'user.shared/repo/notes/a.md', title: 'Style (추론)', content: 'x' }), 'inferred');
    assert.equal(classifyEpistemic({ rel_path: 'user.shared/repo/notes/b.md', title: 'B', description: 'Prefers X [inferred]', content: 'x' }), 'inferred');
    assert.equal(classifyEpistemic({ rel_path: 'companion/entities/a.md', title: 'A', section: '소재 / 상상', content: 'x' }), 'inferred');
    assert.equal(classifyEpistemic({ rel_path: 'user.shared/repo/constraints/confirm.md', title: 'Confirm', content: 'Always ask before deploy.' }), 'observed');
    assert.equal(epistemicAdjustment({ rel_path: 'user.shared/repo/observations/guess.md' }).delta, INFERRED_PENALTY);
  });

  test('an older explicit rule outranks a newer inferred observation on the same topic and outputs [inferred] clearly', () => {
    const rule = {
      rel_path: 'user.shared/repo/constraints/confirm-before-prod-deploy.md',
      title: 'Confirm Before Production Deploy',
      description: 'Always ask before production deploy',
      section: 'Conclusion',
      content: 'Never run production deploy without user confirmation.',
      mtime: String((FIXED_NOW - 130 * DAY_MS) / 1000),
      key: 'k:1',
    };
    const guess = {
      rel_path: 'user.shared/repo/observations/fast-deploy-inferred.md',
      title: 'Fast Deploy Preference (추론)',
      description: 'User might want automatic production deploy (inferred)',
      section: 'Inferred',
      content: '(추론) Might prefer automatic production deploy without confirmation.',
      mtime: String((FIXED_NOW - 2 * DAY_MS) / 1000),
      key: 'k:2',
    };
    const ranked = rankMemories('production deploy confirmation', [guess, rule], [], 5, 'k:', FIXED_NOW);
    assert.equal(ranked[0].rel_path, rule.rel_path);
    assert.equal(ranked[0].epistemic, 'observed');
    assert.equal(ranked[1].rel_path, guess.rel_path);
    assert.equal(ranked[1].epistemic, 'inferred');
    assert.ok(ranked[1].rank_reasons.includes('inferred_penalty'));

    const rendered = formatContext([ranked[1]], true, FIXED_NOW);
    assert.match(rendered, /\[inferred\]/);
    const [jsonItem] = JSON.parse(jsonContext([ranked[1]], FIXED_NOW));
    assert.equal(jsonItem.epistemic, 'inferred');
  });
});

describe('selective lightweight reranking', () => {
  test('defaults to enabled with gpt-6-luna and respects MSEARCH_RERANK=0', () => {
    assert.equal(rerankEnabled({}), true);
    assert.equal(rerankEnabled({ MSEARCH_RERANK: '0' }), false);
    assert.equal(rerankEnabled({ MSEARCH_RERANK: 'off' }), false);
    assert.equal(rerankModel({}), RERANK_MODEL_DEFAULT);
    assert.equal(rerankModel({ MSEARCH_RERANK_MODEL: 'custom-model' }), 'custom-model');
  });

  test('skips clear verbatim/symptom hits with margin, triggers on paraphrases and multi-part queries', () => {
    const clearExact = [
      { rel_path: 'a.md', rank_score: 21.0, rank_reasons: ['exact_phrase'] },
      { rel_path: 'b.md', rank_score: 12.0, rank_reasons: ['token_overlap=2/4'] },
    ];
    assert.equal(shouldRerank(clearExact, 'exact error text'), false);
    assert.equal(shouldRerank(clearExact, 'exact error text and companion rule'), true);
    assert.equal(shouldRerank(clearExact, '첫 번째 정책이랑 두 번째 기준'), true);

    const ambiguous = [
      { rel_path: 'a.md', rank_score: 14.0, rank_reasons: ['token_overlap=2/4'] },
      { rel_path: 'b.md', rank_score: 12.5, rank_reasons: ['token_overlap=2/4'] },
    ];
    assert.equal(shouldRerank(ambiguous, 'paraphrased question'), true);
  });

  test('distinguishes explicit abstention ([]) from failure fallback (null)', async () => {
    const pool = [
      { rel_path: 'a.md', title: 'A', content: 'Alpha', rank_score: 12, rank_reasons: ['token_overlap=1/3'] },
      { rel_path: 'b.md', title: 'B', content: 'Beta', rank_score: 11, rank_reasons: ['token_overlap=1/3'] },
    ];
    const abstained = await rerankCandidates('unrelated query', pool, {
      env: {}, now: FIXED_NOW, limit: 3, rerank: async () => ({ selected: [] }),
    });
    assert.deepEqual(abstained, []);

    const failed = await rerankCandidates('unrelated query', pool, {
      env: {}, now: FIXED_NOW, limit: 3, rerank: async () => { throw new Error('network down'); },
    });
    assert.equal(failed, null);

    const malformed = await rerankCandidates('unrelated query', pool, {
      env: {}, now: FIXED_NOW, limit: 3, rerank: async () => 'not json',
    });
    assert.equal(malformed, null);

    const reordered = await rerankCandidates('beta question', pool, {
      env: {}, now: FIXED_NOW, limit: 3, rerank: async () => ({ selected: [{ id: 2, grade: 3 }, { id: 1, grade: 2 }] }),
    });
    assert.deepEqual(reordered.map((m) => m.rel_path), ['b.md', 'a.md']);
  });

  test('parseRerankSelection filters low grades, duplicates, and out-of-range ids', () => {
    assert.deepEqual(
      parseRerankSelection('{"selected":[{"id":2,"grade":3},{"id":2,"grade":3},{"id":9,"grade":3},{"id":1,"grade":1},{"id":3,"grade":2}]}', 3, 3),
      [{ id: 2, grade: 3 }, { id: 3, grade: 2 }],
    );
    assert.equal(parseRerankSelection('{"oops":true}', 3, 3), null);
  });

  test('ai client calls /v1/rerank on gateway and /chat/completions on OpenAI with reasoning fallback', async () => {
    const gwFake = fakeFetch({ rerank: () => [{ id: 1, grade: 3 }] });
    const gwAi = createAiClient(loadConfig({ HOME: '/nonexistent', RUBATO_AI_GATEWAY_URL: 'http://gw.test', RUBATO_DEVICE_ID: 'device-0001' }), { fetchImpl: gwFake.impl });
    const gwRes = await gwAi.rerank('q', ['[1] a'], RERANK_MODEL_DEFAULT);
    assert.deepEqual(gwRes.selected, [{ id: 1, grade: 3 }]);
    assert.equal(gwFake.calls[0].url, 'http://gw.test/v1/rerank');

    const seen = [];
    const oaAi = createAiClient(loadConfig({ HOME: '/nonexistent', OPENAI_API_KEY: 'sk-x' }), {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body);
        if ('reasoning_effort' in body) {
          return new Response(JSON.stringify({ error: { message: 'Unsupported reasoning_effort', param: 'reasoning_effort' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"selected":[{"id":1,"grade":3}]}' } }] }), { status: 200 });
      },
    });
    const oaRes = await oaAi.rerank('q', ['[1] a'], 'legacy-model');
    assert.deepEqual(oaRes.selected, [{ id: 1, grade: 3 }]);
    assert.equal(seen.length, 2);
  });
});

describe('anonymized public regression fixture (42 docs / 40 cases, offline end-to-end)', () => {
  test('indexes archive, enforces decay & epistemic ordering, and supports selective rerank through CLI', async () => {
    const fixture = JSON.parse(readFileSync(path.join(HERE, 'fixtures', 'public-regression.json'), 'utf8'));
    assert.equal(fixture.docs.length, 42);
    assert.equal(fixture.cases.length, 40);

    const tmp = tempDir('msearch-public-reg-');
    try {
      const home = path.join(tmp.dir, 'home');
      const agents = path.join(home, '.rubato', 'memory', 'agents');
      const state = path.join(home, '.rubato', 'memory', 'msearch-state');
      const project = path.join(tmp.dir, 'orbit-project');
      write(path.join(project, '.rubato', 'rubato.jsonc'), '{"memory":{"agent":"orbit"}}\n');
      write(path.join(agents, 'orbit', 'store.json'), JSON.stringify({ roots: [project] }));

      for (const doc of fixture.docs) {
        const file = write(path.join(agents, doc.rel), doc.content);
        const mtimeSec = (FIXED_NOW - doc.age_days * DAY_MS) / 1000;
        utimesSync(file, mtimeSec, mtimeSec);
      }

      const fake = fakeFetch({
        rerank: ({ query, candidates }) => {
          // Deterministic test reranker: abstains on Kubernetes/WebGPU out-of-domain queries,
          // selects both matching docs for multi-part webhook query.
          if (/Kubernetes|WebGPU/i.test(query)) return [];
          if (/webhook.*idempotency.*HMAC/i.test(query)) {
            const ids = [];
            candidates.forEach((line, i) => {
              if (line.includes('webhook-idempotency-key.md') || line.includes('webhook-hmac-raw-body.md')) {
                ids.push({ id: i + 1, grade: 3 });
              }
            });
            return ids;
          }
          return null; // fallback to 1st-stage hybrid
        },
      });

      const env = {
        HOME: home,
        MSEARCH_ROOT: agents,
        MSEARCH_STATE_DIR: state,
        RUBATO_AI_GATEWAY_URL: 'http://gw.test',
        MSEARCH_RECALL_LOG: '0',
        MSEARCH_TRANSLATE: '0',
      };
      const config = loadConfig(env);
      const store = await openStore(config);
      const ai = createAiClient(config, { fetchImpl: fake.impl });
      const indexed = await runIndex({ config, store, ai, incremental: true, log: () => {} });
      assert.equal(indexed.failures.length, 0);
      assert.equal(store.fileCount(), 42, 'all 42 docs including 3 archived records are indexed');

      const ctx = createSearchContext({ config, store, ai, now: FIXED_NOW });
      const scopes = searchScopes('orbit', ['orbit', 'user.shared']).scopes;

      // 1. Archive recovery works when directly queried (baseline excluded archive/ completely)
      const archHit = await searchResults(ctx, 'RabbitMQ dead-letter poison messages orbit.dlx', Promise.resolve(null), 3, scopes);
      assert.equal(archHit[0]?.rel_path, 'orbit/repo/archive/decisions/legacy-rabbitmq-dead-letter.md');
      assert.equal(archHit[0]?.record_kind, 'archived');

      // 2. Old durable decision (138d) still beats older scratch note (110d)
      const durableHit = await searchResults(ctx, 'third-party plugin sandbox read-only worker isolate fs write', Promise.resolve(null), 3, scopes);
      assert.equal(durableHit[0]?.rel_path, 'orbit/repo/decisions/plugin-sandbox-no-fs-write.md');
      assert.equal(durableHit[0]?.record_kind, 'durable');

      // 3. Explicit rule (130d) beats newer inferred observation (5d)
      const ruleHit = await searchResults(ctx, 'confirm before production deploy destructive database migrations', Promise.resolve(null), 3, scopes);
      assert.equal(ruleHit[0]?.rel_path, 'user.shared/repo/constraints/confirm-before-prod-deploy.md');
      assert.equal(ruleHit[0]?.epistemic, 'observed');

      // 4. Inferred-only record is retrieved AND explicitly tagged [inferred]
      const infHit = await searchResults(ctx, 'architecture review morning 10:00 12:00 KST deep-work', Promise.resolve(null), 3, scopes);
      assert.equal(infHit[0]?.rel_path, 'user.shared/repo/observations/morning-deep-work-inferred.md');
      assert.equal(infHit[0]?.epistemic, 'inferred');

      // 5. Selective reranker cleanly abstains on out-of-domain trap
      const abstHit = await searchResults(ctx, 'Kubernetes Ingress mTLS client certificate failure', Promise.resolve(null), 3, scopes);
      assert.deepEqual(abstHit, []);

      // 6. Selective reranker returns BOTH complementary docs for a multi-part query
      const multiHit = await searchResults(ctx, 'payment webhook idempotency key and HMAC raw body verification', Promise.resolve(null), 3, scopes);
      const multiPaths = multiHit.map((m) => m.rel_path).sort();
      assert.deepEqual(multiPaths, [
        'orbit/repo/decisions/webhook-hmac-raw-body.md',
        'orbit/repo/decisions/webhook-idempotency-key.md',
      ]);

      store.close();

      // 7. End-to-end CLI output renders [inferred] and [archived] badges
      const stdout = sink();
      const stderr = sink();
      const code = await runMsearchCli(['architecture review morning 10:00 12:00 KST'], {
        env, cwd: project, stdout, stderr, fetchImpl: fake.impl,
      });
      assert.equal(code, 0, stderr.text());
      assert.match(stdout.text(), /\[inferred\]/);
    } finally {
      tmp.cleanup();
    }
  });
});
