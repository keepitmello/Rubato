// Which route embeddings and translation take: the user's own key wins; without it, the gateway.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { apiRoute, createAiClient, readEnvFile } from '../src/ai.mjs';
import { DEFAULT_GATEWAY_URL, loadConfig } from '../src/config.mjs';
import { rerankEnabled } from '../src/rerank.mjs';
import { fakeFetch, tempDir, write } from './helpers.mjs';

test('readEnvFile reads export lines, quotes and trailing comments like python-dotenv', () => {
  const tmp = tempDir();
  try {
    const file = write(path.join(tmp.dir, '.env'), '# comment\nexport OPENAI_API_KEY="sk-a"\nOTHER=plain # note\nQUOTED=\'x y\'\n');
    assert.deepEqual(readEnvFile(file), { OPENAI_API_KEY: 'sk-a', OTHER: 'plain', QUOTED: 'x y' });
    assert.deepEqual(readEnvFile(path.join(tmp.dir, 'missing')), {});
  } finally {
    tmp.cleanup();
  }
});

test('route: env key, then <state>/.env key, then the gateway (default URL)', () => {
  const tmp = tempDir();
  try {
    const base = { HOME: tmp.dir, MSEARCH_STATE_DIR: path.join(tmp.dir, 'state') };
    const route = apiRoute(loadConfig(base));
    assert.equal(route.mode, 'gateway');
    assert.equal(route.url, DEFAULT_GATEWAY_URL);
    assert.match(route.deviceId, /^rubato-[0-9a-f]{24}$/);
    assert.deepEqual(apiRoute(loadConfig({ ...base, RUBATO_AI_GATEWAY_URL: 'off' })), { mode: 'none' });
    write(path.join(tmp.dir, 'state', '.env'), 'OPENAI_API_KEY=sk-file\n');
    assert.equal(apiRoute(loadConfig(base)).key, 'sk-file');
    assert.equal(apiRoute(loadConfig({ ...base, OPENAI_API_KEY: 'sk-env' })).key, 'sk-env');
    const custom = apiRoute(loadConfig({ HOME: tmp.dir, RUBATO_AI_GATEWAY_URL: 'https://gw.example/', RUBATO_DEVICE_ID: 'device-0001' }));
    assert.deepEqual(custom, { mode: 'gateway', url: 'https://gw.example', deviceId: 'device-0001' });
  } finally {
    tmp.cleanup();
  }
});

test('the gateway gets the device id and the exact request shapes; failures surface as errors', async () => {
  const fake = fakeFetch({ translations: { '사고 설정': 'thinking settings' } });
  const config = loadConfig({ HOME: '/nonexistent', RUBATO_AI_GATEWAY_URL: 'http://gw.test', RUBATO_DEVICE_ID: 'device-0009' });
  const ai = createAiClient(config, { fetchImpl: fake.impl });
  const [vector] = await ai.embed(['hello world']);
  assert.equal(vector.length, 256);
  assert.equal(await ai.translate('사고 설정', 'gpt-6-luna'), 'thinking settings');
  assert.deepEqual(fake.calls.map((c) => [c.url, c.headers['X-Rubato-Device-Id']]), [
    ['http://gw.test/v1/embeddings', 'device-0009'], ['http://gw.test/v1/translate-query', 'device-0009'],
  ]);
  assert.deepEqual(fake.calls[0].body, { model: 'text-embedding-3-small', input: ['hello world'] });
  const down = createAiClient(config, { fetchImpl: fakeFetch({ failEmbeddings: true }).impl, retries: 0 });
  await assert.rejects(down.embed(['x']), /gateway 503/);
  const off = createAiClient(loadConfig({ HOME: '/nonexistent', RUBATO_AI_GATEWAY_URL: '' }), { fetchImpl: fake.impl });
  await assert.rejects(off.embed(['x']), /no embedding route/);
});

test('big inputs are split so no gateway request carries more than its character cap', async () => {
  const { createEmbedder } = await import('../src/indexer.mjs');
  const { openStore } = await import('../src/store.mjs');
  const tmp = tempDir();
  try {
    const fake = fakeFetch();
    const config = loadConfig({ HOME: tmp.dir, MSEARCH_STATE_DIR: tmp.dir, RUBATO_AI_GATEWAY_URL: 'http://gw.test' });
    const store = await openStore(config);
    const embedMany = createEmbedder(store, createAiClient(config, { fetchImpl: fake.impl }), config.embeddingModel);
    const texts = Array.from({ length: 70 }, (_, i) => `${i} ${'word '.repeat(1500)}`);
    const out = await embedMany(texts);
    assert.ok(out.every((entry) => entry.vector));
    for (const call of fake.calls) {
      assert.ok(call.body.input.length <= 64);
      assert.ok(call.body.input.join('').length <= 200_000);
    }
    const again = await embedMany(texts);
    assert.ok(again.every((entry) => entry.vector));
    assert.equal(fake.calls.length > 1, true);
    const before = fake.calls.length;
    await embedMany(texts);
    assert.equal(fake.calls.length, before, 'cached inputs are not sent again');
    store.close();
  } finally {
    tmp.cleanup();
  }
});

test('direct OpenAI translation drops reasoning_effort for an older override model that rejects it', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    if ('reasoning_effort' in body) {
      return new Response(JSON.stringify({ error: { message: "Unrecognized request argument supplied: reasoning_effort", param: 'reasoning_effort' } }), { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'thinking settings' } }] }), { status: 200 });
  };
  const ai = createAiClient(loadConfig({ HOME: '/nonexistent', OPENAI_API_KEY: 'sk-x' }), { fetchImpl });
  assert.equal(await ai.translate('사고 설정', 'gpt-4.1-mini'), 'thinking settings');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].model, 'gpt-4.1-mini');
});

test('rubato.jsonc memory.search.route switches between gateway, codex subscription, and openai key', () => {
  const tmp = tempDir();
  try {
    const stateDir = path.join(tmp.dir, 'state');
    const authPath = path.join(tmp.dir, 'auth.json');
    const cfgPath = path.join(tmp.dir, '.rubato', 'rubato.jsonc');
    write(path.join(stateDir, '.env'), 'OPENAI_API_KEY=sk-from-env-file\n');
    write(authPath, JSON.stringify({
      'openai-codex': { access: 'tok-codex', accountId: 'acct-1', expires: Date.now() + 3_600_000 },
    }));
    const baseEnv = {
      HOME: tmp.dir,
      MSEARCH_STATE_DIR: stateDir,
      RUBATO_AUTH_PATH: authPath,
      RUBATO_AI_GATEWAY_URL: 'http://gw.test',
    };

    // Explicit gateway ignores legacy key in state/.env
    write(cfgPath, '// comment\n{\n  "memory": { "search": { "route": "gateway", "rerank": false, } },\n}\n');
    const gwCfg = loadConfig(baseEnv);
    assert.equal(apiRoute(gwCfg).mode, 'gateway');
    assert.equal(rerankEnabled(baseEnv, gwCfg), false);
    assert.equal(rerankEnabled({ ...baseEnv, MSEARCH_RERANK: '1' }, gwCfg), true);

    // Codex route uses Codex OAuth for translate/rerank and keeps fallback for embeddings
    write(cfgPath, '{"memory":{"search":{"route":"codex","rerank":true}}}\n');
    const codexCfg = loadConfig(baseEnv);
    const codexRoute = apiRoute(codexCfg);
    assert.equal(codexRoute.mode, 'codex');
    assert.equal(codexRoute.codex.accountId, 'acct-1');
    assert.equal(codexRoute.fallback.mode, 'openai');

    // MSEARCH_ROUTE env overrides rubato.jsonc
    assert.equal(apiRoute(loadConfig({ ...baseEnv, MSEARCH_ROUTE: 'openai' })).mode, 'openai');
  } finally {
    tmp.cleanup();
  }
});

test('codex subscription calls responses SSE for translate & rerank and falls back to gateway on error', async () => {
  const tmp = tempDir();
  try {
    const authPath = path.join(tmp.dir, 'auth.json');
    write(authPath, JSON.stringify({
      'openai-codex': { access: 'tok-codex', accountId: 'acct-99', expires: Date.now() + 3_600_000 },
    }));
    const calls = [];
    let failCodex = false;
    const fetchImpl = async (url, init = {}) => {
      const u = String(url);
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ url: u, headers: init.headers ?? {}, body });
      if (u === 'http://codex.test/responses') {
        if (failCodex) return new Response('rate limited', { status: 429 });
        const reply = body.input[0].content.startsWith('Q: ') ? '{"selected":[{"id":1,"grade":3}]}' : 'memory search';
        const sse = `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: reply })}\n\ndata: [DONE]\n`;
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (u === 'http://gw.test/v1/embeddings') {
        return Response.json({ data: [{ index: 0, embedding: [0.1, 0.2] }] });
      }
      if (u === 'http://gw.test/v1/translate-query') {
        return Response.json({ translation: 'gateway fallback translation' });
      }
      if (u === 'http://gw.test/v1/rerank') {
        return Response.json({ selected: [{ id: 2, grade: 3 }] });
      }
      return new Response('not found', { status: 404 });
    };
    const cfg = loadConfig({
      HOME: tmp.dir,
      MSEARCH_STATE_DIR: path.join(tmp.dir, 'state'),
      MSEARCH_ROUTE: 'codex',
      MSEARCH_CODEX_URL: 'http://codex.test/responses',
      RUBATO_AUTH_PATH: authPath,
      RUBATO_AI_GATEWAY_URL: 'http://gw.test',
    });
    const ai = createAiClient(cfg, { fetchImpl, retries: 0 });

    // Embeddings go to gateway; translate & rerank go to Codex subscription
    const [vec] = await ai.embed(['hello']);
    assert.deepEqual(vec, [0.1, 0.2]);
    assert.equal(await ai.translate('기억 검색', 'gpt-6-luna'), 'memory search');
    assert.deepEqual((await ai.rerank('q', ['[1] a', '[2] b'], 'gpt-6-luna')).selected, [{ id: 1, grade: 3 }]);
    assert.equal(calls[0].url, 'http://gw.test/v1/embeddings');
    assert.equal(calls[1].url, 'http://codex.test/responses');
    assert.equal(calls[1].headers['chatgpt-account-id'], 'acct-99');
    assert.equal(calls[2].url, 'http://codex.test/responses');

    // When Codex fails with 429, translate & rerank fall back cleanly to gateway
    failCodex = true;
    assert.equal(await ai.translate('기억 검색', 'gpt-6-luna'), 'gateway fallback translation');
    assert.deepEqual((await ai.rerank('q', ['[1] a', '[2] b'], 'gpt-6-luna')).selected, [{ id: 2, grade: 3 }]);
    assert.equal(calls.at(-2).url, 'http://codex.test/responses');
    assert.equal(calls.at(-1).url, 'http://gw.test/v1/rerank');
  } finally {
    tmp.cleanup();
  }
});
