import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeLogger } from '@livekit/agents';
import { WebSocketServer } from 'ws';
import { DEFAULT_SEGNO_VOICE_ID, DEFAULT_VOICE_MODEL } from '../../messenger/store.mjs';
import { resolveCompanion } from '../companion.mjs';
import { createTurnDetector, scribeV3LiveWsConnect, transcriptionEngine, turnDetectorOptions, voiceEngine } from '../agent.mjs';

initializeLogger({ pretty: false, level: 'silent' });

async function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'call-gateway-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.after(() => {
    for (const client of server.clients) client.terminate();
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  const env = { HOME: home, RUBATO_AI_GATEWAY_URL: `http://127.0.0.1:${server.address().port}`, RUBATO_DEVICE_ID: 'call-device' };
  return { env, server, companion: resolveCompanion('segno', env) };
}

test('a fresh Segno call opens the Fish plugin socket against the gateway', { timeout: 5000 }, async t => {
  const { env, server, companion } = await fixture(t);
  const { choice, tts } = voiceEngine(companion);
  t.after(() => tts.close());
  assert.equal(choice.voiceId, DEFAULT_SEGNO_VOICE_ID);
  const ready = once(server, 'connection');
  tts.prewarm();
  const [, request] = await ready;
  assert.equal(request.url, '/v1/tts/live');
  assert.equal(request.headers.authorization, `Bearer rubato-device:${env.RUBATO_DEVICE_ID}`);
  assert.equal(request.headers.model, DEFAULT_VOICE_MODEL);
  const direct = resolveCompanion('segno', { ...env, FISH_API_KEY: 'personal' });
  assert.equal(direct.fishKey, 'personal');
  assert.equal(direct.fishBaseURL, undefined);
  assert.throws(() => resolveCompanion('segno', { ...env, RUBATO_AI_GATEWAY_URL: 'off' }), /Fish Audio key.*gateway is disabled/);
});

test('each ElevenLabs socket spends a distinct live token, never an API key', { timeout: 5000 }, async t => {
  const { env, server, companion } = await fixture(t);
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, ...init });
    return Response.json({ provider: 'elevenlabs', clientSecret: `single+use/${requests.length}`, keyterms: ['세뇨'] });
  };
  const wsConnect = (url, options) => {
    const local = new URL(url);
    local.protocol = 'ws:';
    local.host = new URL(env.RUBATO_AI_GATEWAY_URL).host;
    return scribeV3LiveWsConnect(local, options);
  };
  const { stt, id } = await transcriptionEngine(companion, { env, fetchImpl, wsConnect });
  assert.equal(id, 'elevenlabs:scribe_v3_live');
  for (const index of [1, 2]) {
    const ready = once(server, 'connection');
    const stream = stt.stream();
    try {
      const [, request] = await ready;
      const params = new URL(request.url, env.RUBATO_AI_GATEWAY_URL).searchParams;
      assert.equal(params.get('token'), `single+use/${index}`);
      assert.equal(params.get('keyterms'), '세뇨');
      assert.equal(request.headers['xi-api-key'], undefined);
      assert.equal(requests.length, index);
      assert.equal(requests.at(-1).url, `${env.RUBATO_AI_GATEWAY_URL}/v1/voice/live-token`);
      assert.equal(requests.at(-1).method, 'POST');
      assert.equal(requests.at(-1).headers['x-rubato-device-id'], env.RUBATO_DEVICE_ID);
    } finally { stream.close(); }
  }
});

test('gateway OpenAI fallback starts without a personal key', async t => {
  const { env, companion } = await fixture(t);
  const engine = await transcriptionEngine(companion, { env, fetchImpl: async () =>
    Response.json({ provider: 'openai', clientSecret: 'ek_gateway' }) });
  assert.equal(engine.id, 'openai:gpt-live-transcribe');
  assert.equal(engine.stt.model, 'gpt-live-transcribe');
});

test('personal LiveKit credentials bypass the gateway, with env ahead of the saved pair', async t => {
  const { env } = await fixture(t);
  env.RUBATO_CALL_HOME = env.HOME;
  const saved = { apiKey: 'saved-key', apiSecret: 'saved-secret' };
  writeFileSync(path.join(env.HOME, 'livekit-cloud.json'), JSON.stringify(saved));
  assert.deepEqual(turnDetectorOptions(env), { version: 'v1', ...saved, localFallback: true });
  assert.deepEqual(turnDetectorOptions({ ...env, LIVEKIT_INFERENCE_API_KEY: 'personal-key', LIVEKIT_INFERENCE_API_SECRET: 'personal-secret' }),
    { version: 'v1', apiKey: 'personal-key', apiSecret: 'personal-secret', localFallback: true });
});

test('the full turn detector opens the gateway EOT socket with a device issuer', { timeout: 5000 }, async t => {
  const { env, server } = await fixture(t);
  const options = turnDetectorOptions(env);
  assert.deepEqual(options, { version: 'v1', baseURL: `${env.RUBATO_AI_GATEWAY_URL}/v1/call/turn-detector`,
    apiKey: `rubato-device:${env.RUBATO_DEVICE_ID}`, apiSecret: 'rubato-gateway-proxy', localFallback: true });
  const detector = createTurnDetector(env);
  const ready = once(server, 'connection');
  try {
    detector.stream();
    const [, request] = await ready;
    assert.equal(request.url, '/v1/call/turn-detector/eot');
    assert.match(request.headers.authorization, /^Bearer /);
    const payload = JSON.parse(Buffer.from(request.headers.authorization.split('.')[1], 'base64url'));
    assert.equal(payload.iss, options.apiKey);
  } finally { await detector.aclose(); }
});

test('without personal credentials or gateway, the turn detector starts locally', async t => {
  const { env } = await fixture(t);
  env.RUBATO_AI_GATEWAY_URL = 'off';
  assert.deepEqual(turnDetectorOptions(env), { version: 'v1-mini' });
  assert.equal(createTurnDetector(env).model, 'turn-detector-v1-mini');
});
