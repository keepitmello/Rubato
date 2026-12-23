// End to end through the CLI with no Redis, no Python and no OPENAI_API_KEY: the fake gateway answers
// embeddings and translation, so index → search → output contracts run as a user would see them.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { runMsearchCli } from '../msearch.mjs';
import { loadConfig } from '../src/config.mjs';
import { sha256, statKey } from '../src/corpus.mjs';
import { VERIFY_CUE } from '../src/search.mjs';
import { openStore } from '../src/store.mjs';
import { fakeFetch, sink, tempDir, write } from './helpers.mjs';
import { CACHE_BODY, record } from './intent-fixtures.mjs';

const GATEWAY = 'http://gateway.test';

function fixture() {
  const tmp = tempDir('msearch-cli-');
  const home = path.join(tmp.dir, 'home');
  const agents = path.join(home, '.rubato', 'memory', 'agents');
  const project = path.join(tmp.dir, 'work', 'proj');
  write(path.join(project, '.rubato', 'rubato.jsonc'), '{\n  // test\n  "memory": { "agent": "proj" }\n}\n');
  write(path.join(agents, 'proj', 'store.json'), JSON.stringify({ roots: [project] }));
  write(path.join(agents, 'proj', 'repo', 'decisions', 'cache-prefix.md'), [
    '---', 'description: Why the prompt cache prefix stays fixed across turns', '---', '# cache-prefix', '',
    '## Conclusion', '- Keep the cached prompt prefix byte-stable; put per-turn values after it.', '',
    '## Symptom', '> 캐시 히트율이 매 턴 떨어진다', '',
    '## Rationale', 'Changing the system prompt prefix every turn invalidates the provider prompt cache and costs money.', '',
  ].join('\n'));
  write(path.join(agents, 'proj', 'repo', 'decisions', 'release-tags.md'), [
    '---', 'description: Releases ship from version tags only', '---', '# release-tags', '',
    '## Conclusion', '- Desktop builds run when a vX.Y.Z tag is pushed, never on ordinary commits.', '',
  ].join('\n'));
  write(path.join(agents, 'user.shared', 'repo', 'profile.md'), [
    '---', 'description: The user prefers casual Korean replies', '---', '# profile', '',
    '## Conclusion', '- The user prefers casual Korean replies with short sentences.', '',
  ].join('\n'));
  write(path.join(agents, 'elsewhere', 'store.json'), JSON.stringify({ roots: [] }));
  write(path.join(agents, 'elsewhere', 'repo', 'decisions', 'kafka-consumer.md'), [
    '---', 'description: Kafka consumer group rebalancing storms come from slow polls', '---', '# kafka-consumer', '',
    '## Conclusion', '- Raise max.poll.interval for the Kafka consumer group so rebalancing stops repeating.', '',
  ].join('\n'));
  write(path.join(project, 'intent', 'cache-rule', 'intent.md'), record('cache-rule', 'fulfilled', CACHE_BODY));
  const state = path.join(home, '.rubato', 'memory', 'msearch-state');
  const env = { HOME: home, RUBATO_AI_GATEWAY_URL: GATEWAY, PATH: process.env.PATH };
  return { tmp, home, agents, project, state, env };
}

async function run(fx, argv, { env = {}, fetch } = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await runMsearchCli(argv, { env: { ...fx.env, ...env }, cwd: fx.project, stdout, stderr, fetchImpl: fetch ?? fx.fetch.impl });
  return { code, out: stdout.text(), err: stderr.text() };
}

describe('msearch CLI without an OPENAI_API_KEY (gateway route)', () => {
  let fx;
  before(() => {
    fx = fixture();
    fx.fetch = fakeFetch({ translations: { '캐시 히트율 프롬프트 프리픽스': 'prompt cache prefix hit rate' } });
  });
  after(() => fx.tmp.cleanup());

  test('--index builds the local SQLite index through the gateway', async () => {
    const { code, out } = await run(fx, ['--index']);
    assert.equal(code, 0, out);
    assert.match(out, /Rubato AI gateway/);
    assert.match(out, /done: processed=4, skipped=0/);
    assert.ok(existsSync(path.join(fx.state, 'msearch-rubato.sqlite')));
    const embeddingCalls = fx.fetch.calls.filter((c) => c.url === `${GATEWAY}/v1/embeddings`);
    assert.ok(embeddingCalls.length >= 1);
    assert.ok(embeddingCalls.every((c) => c.body.model === 'text-embedding-3-small' && !c.headers.Authorization));
    assert.ok(!fx.fetch.calls.some((c) => c.url.includes('api.openai.com')));
  });

  test('a matching query prints [path] lines, the age stamp, the cue, then the intent block', async () => {
    const { code, out } = await run(fx, ['prompt cache prefix stays fixed across turns'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(code, 0);
    assert.ok(out.startsWith(VERIFY_CUE), out);
    assert.match(out, /^\[proj\/repo\/decisions\/cache-prefix\.md\] \(updated today\)$/m);
    assert.ok(!/^\[elsewhere\//m.test(out));
    const memoryPart = out.split('=== 합의 기록')[0];
    assert.ok(memoryPart.length > 0);
  });

  test('--json keeps the memory-list contract', async () => {
    const { code, out } = await run(fx, ['--json', 'prompt cache prefix stays fixed across turns'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(code, 0);
    const hits = JSON.parse(out);
    assert.equal(hits[0].rel_path, 'proj/repo/decisions/cache-prefix.md');
    assert.equal(typeof hits[0].score, 'number');
    assert.ok(hits[0].key.startsWith('msearch:memory:channel:rubato:'));
  });

  test('an unrelated query says NO RELEVANT MEMORY and --json gives []', async () => {
    const text = await run(fx, ['zebra violin quantum'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(text.code, 0);
    assert.match(text.out, /^NO RELEVANT MEMORY/);
    const json = await run(fx, ['--json', 'zebra violin quantum'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(json.out.trim(), '[]');
  });

  test('-u searches only the user store and -a reaches other stores', async () => {
    const user = await run(fx, ['-u', '--json', 'casual Korean replies short sentences'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.deepEqual(JSON.parse(user.out).map((h) => h.rel_path), ['user.shared/repo/profile.md']);
    const scoped = await run(fx, ['--json', 'Kafka consumer group rebalancing repeating'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.deepEqual(JSON.parse(scoped.out), []);
    const all = await run(fx, ['-a', '--json', 'Kafka consumer group rebalancing repeating'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(JSON.parse(all.out)[0].rel_path, 'elsewhere/repo/decisions/kafka-consumer.md');
    const one = await run(fx, ['--scope', 'elsewhere', '--json', 'Kafka consumer group rebalancing repeating'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(JSON.parse(one.out)[0].rel_path, 'elsewhere/repo/decisions/kafka-consumer.md');
  });

  test('--list-scopes marks the current store', async () => {
    const { code, out } = await run(fx, ['--list-scopes']);
    assert.equal(code, 0);
    assert.match(out, /^\* proj$/m);
    assert.match(out, /^ {2}user\.shared {2}\(사용자에 대한 기억/m);
  });

  test('a Korean query is translated by the gateway once, then served from the cache', async () => {
    const before = fx.fetch.calls.filter((c) => c.url.endsWith('/v1/translate-query')).length;
    const first = await run(fx, ['--json', '캐시 히트율 프롬프트 프리픽스'], { env: { MSEARCH_RECALL_LOG: '0' } });
    await run(fx, ['--json', '캐시 히트율 프롬프트 프리픽스'], { env: { MSEARCH_RECALL_LOG: '0' } });
    const calls = fx.fetch.calls.filter((c) => c.url.endsWith('/v1/translate-query'));
    assert.equal(calls.length - before, 1);
    assert.deepEqual(calls.at(-1).body, { query: '캐시 히트율 프롬프트 프리픽스', model: 'gpt-6-luna' });
    assert.equal(JSON.parse(first.out)[0].rel_path, 'proj/repo/decisions/cache-prefix.md');
    const cache = JSON.parse(readFileSync(path.join(fx.state, 'query-translations.json'), 'utf8'));
    assert.equal(cache.entries['캐시 히트율 프롬프트 프리픽스'], 'prompt cache prefix hit rate');
  });

  test('a symptom hit shows the conclusion instead', async () => {
    const { out } = await run(fx, ['--json', '캐시 히트율이 매 턴 떨어진다'], { env: { MSEARCH_RECALL_LOG: '0', MSEARCH_TRANSLATE: '0' } });
    const [hit] = JSON.parse(out);
    assert.equal(hit.rel_path, 'proj/repo/decisions/cache-prefix.md');
    if (hit.section.endsWith('(found by symptom)')) assert.match(hit.content, /byte-stable/);
  });

  test('every search is recorded unless MSEARCH_RECALL_LOG=0', async () => {
    const log = path.join(fx.state, 'recall-log.jsonl');
    const before = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
    await run(fx, ['prompt cache prefix stays fixed across turns']);
    await run(fx, ['zebra violin quantum']);
    await run(fx, ['zebra violin quantum'], { env: { MSEARCH_RECALL_LOG: '0' } });
    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
    assert.equal(lines.length - before, 2);
    assert.equal(lines.at(-2).caller, 'cli');
    assert.ok(lines.at(-2).hits[0].key.startsWith('msearch:memory:channel:rubato:'));
    assert.deepEqual(lines.at(-1).hits, []);
  });

  test('a changed memory is searched fresh; MSEARCH_NO_AUTOINDEX=1 leaves the index as it was', async () => {
    const file = path.join(fx.agents, 'proj', 'repo', 'decisions', 'release-tags.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace('never on ordinary commits', 'and also from the nightly pelican schedule'));
    const frozen = await run(fx, ['--json', 'nightly pelican schedule'], { env: { MSEARCH_RECALL_LOG: '0', MSEARCH_NO_AUTOINDEX: '1' } });
    assert.deepEqual(JSON.parse(frozen.out), []);
    const fresh = await run(fx, ['--json', 'nightly pelican schedule'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(JSON.parse(fresh.out)[0].rel_path, 'proj/repo/decisions/release-tags.md');
  });

  test('a deleted memory leaves the results', async () => {
    const file = write(path.join(fx.agents, 'proj', 'repo', 'decisions', 'walrus.md'), '# walrus\n\n## Conclusion\n- The walrus migration uses the blue ferry every spring.\n');
    const found = await run(fx, ['--json', 'walrus migration blue ferry spring'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(JSON.parse(found.out)[0].rel_path, 'proj/repo/decisions/walrus.md');
    (await import('node:fs')).unlinkSync(file);
    const gone = await run(fx, ['--json', 'walrus migration blue ferry spring'], { env: { MSEARCH_RECALL_LOG: '0' } });
    assert.deepEqual(JSON.parse(gone.out), []);
  });

  test('--doctor --json reports the gateway route and a ready index', async () => {
    const { code, out } = await run(fx, ['--doctor', '--json']);
    assert.equal(code, 0, out);
    const report = JSON.parse(out);
    assert.equal(report.ok, true);
    assert.equal(report.ready, true);
    assert.equal(report.semantic, true);
    assert.deepEqual(report.api, {
      mode: 'gateway',
      gatewayUrl: GATEWAY,
      translateModel: 'gpt-6-luna',
      rerank: true,
      rerankModel: 'gpt-6-luna',
      embeddingModel: 'text-embedding-3-small',
    });
    assert.ok(report.index.chunks > 0);
    assert.equal(report.index.chunks, report.index.vectors);
    assert.equal(report.index.intents, 1);
    assert.deepEqual(report.checks.map((c) => c.id), ['sqlite', 'api', 'corpus', 'index']);
  });

  test('--doctor text says what runs when the gateway is down', async () => {
    const { code, out } = await run(fx, ['--doctor'], { fetch: fakeFetch({ healthOk: false }).impl });
    assert.equal(code, 0);
    assert.match(out, /\[ warn \] Rubato AI 게이트웨이 응답 없음/);
    assert.match(out, /어휘만/);
  });

  test('help and usage errors', async () => {
    assert.match((await run(fx, ['--help'])).out, /msearch '찾을 내용'/);
    const bad = await run(fx, ['--bogus', 'x']);
    assert.equal(bad.code, 2);
    assert.match(bad.err, /unrecognized arguments: --bogus/);
    assert.equal((await run(fx, ['-k'])).code, 2);
  });
});

test('companion entity summary, aliases and tags are searchable locally without changing embedding inputs', async t => {
  const fx = fixture();
  t.after(() => fx.tmp.cleanup());
  fx.fetch = fakeFetch({ failEmbeddings: true });
  const root = path.join(fx.home, 'companion');
  const env = { MSEARCH_ROOT: root, MSEARCH_CHANNEL: 'segno', MSEARCH_INCLUDE: '["memory"]', MSEARCH_RECALL_LOG: '0' };
  const rel = 'memory/entities/one.md';
  const file = write(path.join(root, rel), [
    '---', 'description: "previous wording"', 'summary: 별무리상담', 'aka: [새벽나무, 별구름]', 'tags:', '  - 마음교실',
    'sources:', '  - ignoredsource', '---', '# One', '', '## Story', 'We first met at the end of a long summer afternoon.',
  ].join('\n'));
  const short = 'memory/entities/two.md';
  write(path.join(root, short), '---\nsummary: >-\n  파란모래\naka:\n  - 달그림자\n---\n# Two\n');
  // The previous index missed the aliases. Neither content nor stat changed on upgrade.
  const store = await openStore(loadConfig({ ...fx.env, ...env }));
  try { store.writeFile(rel, `node-v3:${sha256(readFileSync(file))}`, statKey(file), []); }
  finally { store.close(); }
  const indexed = await run(fx, ['--index'], { env });
  assert.match(indexed.err, /failed memory\/entities\/one\.md/);
  const localTerms = /별무리상담|새벽나무|마음교실|파란모래|달그림자/;
  assert.doesNotMatch(JSON.stringify(fx.fetch.calls), localTerms);
  for (const query of ['별무리상담', '새벽나무', '별구름', '마음교실', 'previous wording', 'ignoredsource']) {
    const result = await run(fx, ['--json', '-a', query], { env });
    const [hit] = JSON.parse(result.out);
    assert.equal(hit?.rel_path, query === 'ignoredsource' ? undefined : rel, query);
    if (hit) assert.equal(hit.description, 'previous wording');
  }
  const [hit] = JSON.parse((await run(fx, ['--json', '-a', '달그림자'], { env })).out);
  assert.equal(hit?.rel_path, short);
  assert.equal(hit.description, '');
  for (const call of fx.fetch.calls.filter(c => c.url.endsWith('/rerank'))) {
    assert.doesNotMatch(JSON.stringify(call.body.candidates), localTerms);
  }
});

describe('msearch CLI with the user’s own key', () => {
  let fx;
  before(() => { fx = fixture(); fx.fetch = fakeFetch(); });
  after(() => fx.tmp.cleanup());

  test('a key in <state>/.env talks to OpenAI directly and never to the gateway', async () => {
    write(path.join(fx.state, '.env'), "export OPENAI_API_KEY='sk-test-123'\nOPENAI_BASE_URL=http://openai.test/v1\n");
    const { code } = await run(fx, ['--index']);
    assert.equal(code, 0);
    const calls = fx.fetch.calls.filter((c) => c.url === 'http://openai.test/v1/embeddings');
    assert.ok(calls.length >= 1);
    assert.equal(calls[0].headers.Authorization, 'Bearer sk-test-123');
    assert.ok(!fx.fetch.calls.some((c) => c.url.startsWith(GATEWAY)));
    const doctor = JSON.parse((await run(fx, ['--doctor', '--json'])).out);
    assert.equal(doctor.api.mode, 'openai');
  });

  test('when embeddings fail the file is still searchable by words and retried later', async () => {
    const broken = fakeFetch({ failEmbeddings: true });
    write(path.join(fx.agents, 'proj', 'repo', 'decisions', 'otter.md'), '# otter\n\n## Conclusion\n- Otters hold hands while sleeping so the raft never drifts apart.\n');
    const { code, err } = await run(fx, ['--index'], { fetch: broken.impl, env: { OPENAI_API_KEY: 'sk-x', OPENAI_BASE_URL: 'http://openai.test/v1' } });
    assert.equal(code, 1);
    assert.match(err, /failed proj\/repo\/decisions\/otter\.md/);
    const found = await run(fx, ['--json', 'otters hold hands while sleeping raft drifts apart'], { fetch: broken.impl, env: { MSEARCH_RECALL_LOG: '0' } });
    assert.equal(JSON.parse(found.out)[0]?.rel_path, 'proj/repo/decisions/otter.md');
    const doctor = JSON.parse((await run(fx, ['--doctor', '--json'])).out);
    assert.equal(doctor.index.pending, 1);
  });
});
