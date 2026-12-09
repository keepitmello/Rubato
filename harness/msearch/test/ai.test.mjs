// Which route embeddings and translation take: the user's own key wins; without it, the gateway.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { apiRoute, createAiClient, readEnvFile } from '../src/ai.mjs';
import { DEFAULT_GATEWAY_URL, loadConfig } from '../src/config.mjs';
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
