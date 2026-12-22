import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createGateway, LIMITS, MODELS } from '../src/gateway.mjs';
import { TITLE_SYSTEM_PROMPT, buildTitlePrompt, parseTitle, sanitizeTitle, textOfContent } from '../src/title.mjs';
import { issuerDeviceId } from '../src/turn-detector.mjs';
import { createTestD1 } from './d1.mjs';
import { Pair } from './websocket.mjs';

const nowMs = Date.UTC(2026, 11, 22, 12, 30, 5, 789);
const key = 'local-inference-key';
const secret = 'local-inference-test-secret';
const device = 'device-1234';
const other = { 'cf-connecting-ip': '192.0.2.8', 'x-rubato-device-id': 'device-5678' };
const picks = [{ n: 1, text: '제목 만들어 줘' }, { n: 25, text: '기존 문구와 맞춰 줘' }];
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = iss => `Bearer ${b64({ alg: 'HS256' })}.${b64({ iss })}.client`;

function setup(env = {}, content = '<title>Title</title>') {
  const calls = [];
  const handle = createGateway({
    DB: createTestD1(), LIVEKIT_INFERENCE_API_KEY: key, LIVEKIT_INFERENCE_API_SECRET: secret,
    OPENAI_API_KEY: 'test-openai', ...env,
  }, {
    now: () => nowMs,
    async fetch(url, init) {
      const call = { url, ...init };
      calls.push(call);
      if (url.endsWith('/chat/completions')) return Response.json({ choices: [{ message: { content } }] });
      const pair = new Pair();
      call.peer = pair[0];
      return { status: 101, webSocket: pair[1] };
    },
  });
  const live = (headers = {}) => handle(new Request('https://gateway/v1/call/turn-detector/eot', {
    headers: { upgrade: 'websocket', authorization: jwt(`rubato-device:${device}`), ...headers },
  }));
  const title = (input = { picks }, headers = {}) => handle(new Request('https://gateway/v1/title', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-rubato-device-id': device, ...headers },
    body: JSON.stringify(input),
  }));
  return { calls, live, title };
}

it('signs an inference-only HS256 JWT with a ten-minute lifetime and relays protobuf both ways', async () => {
  const { calls, live } = setup();
  const result = await live({ cookie: 'private', 'x-livekit-worker-token': 'private' });
  assert.equal(result.status, 101);
  const [{ url, headers, redirect, method, peer }] = calls;
  assert.equal(url, 'https://agent-gateway.livekit.cloud/v1/eot');
  assert.equal(redirect, 'manual');
  assert.equal(method, 'GET');
  assert.deepEqual(Object.keys(headers).sort(), ['authorization', 'upgrade']);
  assert.equal(headers.upgrade, 'websocket');
  assert.match(headers.authorization, /^Bearer /);
  const [header, payload, signature] = headers.authorization.slice(7).split('.');
  assert.equal(signature, createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url'));
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'HS256', typ: 'JWT' });
  const iat = Math.floor(nowMs / 1000);
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), {
    iss: key, sub: 'agent', iat, nbf: iat, exp: iat + 600, inference: { perform: true },
  });
  const client = result.webSocket;
  const messages = [];
  for (const socket of [client, peer]) {
    assert.equal(socket.peer.accepted, true);
    assert.equal(socket.peer.binaryType, 'arraybuffer');
    socket.addEventListener('message', ({ data }) => messages.push([socket === client, ...new Uint8Array(data)]));
  }
  client.send(Uint8Array.of(0, 1, 255).buffer);
  peer.send(Uint8Array.of(3, 4).buffer);
  assert.deepEqual(messages, [[false, 0, 1, 255], [true, 3, 4]]);
  peer.close(1000, secret);
  assert.equal(client.code, 1000);
  assert.ok(!client.reason?.includes(secret));
});

it('treats the unverified issuer as a validated device ID only and shares quota with the header', async () => {
  assert.equal(issuerDeviceId(jwt(`rubato-device:${device}`)), device);
  for (const auth of [null, 'Bearer bad', 'Bearer a.b.c', jwt(42), jwt(device), jwt('rubato-device:short'),
    jwt('rubato-device:not/a/device'), jwt(`rubato-device:${'x'.repeat(65)}`)]) {
    assert.equal(issuerDeviceId(auth), null);
  }
  const { calls, live } = setup({ DAILY_CALL_TURN_DETECTOR_SESSIONS_LIMIT: 1, LIVEKIT_INFERENCE_URL: 'wss://test.local/v1/' });
  (await live()).webSocket.close(1000);
  assert.equal(calls[0].url, 'https://test.local/v1/eot');
  const denied = await live({ authorization: 'Bearer malformed', 'cf-connecting-ip': '192.0.2.4', 'x-rubato-device-id': device });
  assert.equal(denied.status, 429);
  assert.equal(calls.length, 1);
  (await live(other)).webSocket.close(1000);
});

it('requires both inference secrets and a WebSocket upgrade', async () => {
  for (const name of ['LIVEKIT_INFERENCE_API_KEY', 'LIVEKIT_INFERENCE_API_SECRET']) {
    const { calls, live } = setup({ [name]: '' });
    const result = await live();
    assert.equal(result.status, 503);
    assert.equal((await result.json()).error, 'gateway-not-configured');
    assert.equal(calls.length, 0);
  }
  assert.equal((await setup().live({ upgrade: 'other' })).status, 426);
});

it('pins the original session-title prompt and parsing rules without importing the Node runtime', async () => {
  const source = readFileSync(new URL('../../pi-runtime/features/session-title/session-title.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('export const TITLE_SYSTEM_PROMPT = `' + TITLE_SYSTEM_PROMPT + '`;'));
  for (const fn of [buildTitlePrompt, parseTitle, sanitizeTitle, textOfContent]) assert.ok(source.includes(fn.toString()));
  const { title, calls } = setup({}, '<title>"세션 제목!"</title>');
  const input = { picks, current: '초안', language: 'Korean' };
  const res = await title(input);
  assert.equal(res.status, 200);
  assert.equal(MODELS.title, 'gpt-6-luna');
  assert.deepEqual(await res.json(), { model: MODELS.title, title: '세션 제목' });
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].headers.authorization, 'Bearer test-openai');
  const body = JSON.parse(calls[0].body);
  assert.equal(body.model, MODELS.title);
  assert.equal(body.max_completion_tokens, LIMITS.titleMaxCompletionTokens);
  assert.deepEqual(body.messages, [
    { role: 'system', content: TITLE_SYSTEM_PROMPT },
    { role: 'user', content: buildTitlePrompt(picks, input.current, input.language) },
  ]);
});

it('returns null for none or unparseable model output', async () => {
  for (const content of ['<title>none</title>', 'No tags', null]) {
    assert.deepEqual(await (await setup({}, content).title()).json(), { model: MODELS.title, title: null });
  }
});

it('enforces title input shape and size before upstream calls', async () => {
  const { calls, title } = setup();
  for (const input of [{}, { picks: [] }, { picks: [null] }, { picks: [{ n: 1, text: ' ' }] },
    { picks: [{ n: -1, text: 'a' }] }, { picks: [{ ...picks[0], role: 'system' }] },
    { picks, language: [] }, { picks, current: false }, { picks, model: 'other' }, { picks, system: 'override' }]) {
    assert.equal((await title(input)).status, 400);
  }
  for (const input of [{ picks: Array(LIMITS.titleMaxPicks + 1).fill(picks[0]) },
    { picks: [{ n: 1, text: 'x'.repeat(LIMITS.titleMaxPickChars + 1) }] },
    { picks, current: 'x'.repeat(LIMITS.titleBodyBytes) }]) {
    assert.equal((await title(input)).status, 413);
  }
  assert.equal(calls.length, 0);
  assert.equal((await title({ picks: Array.from({ length: 16 }, (_, i) => ({ n: i + 1, text: 'x'.repeat(400) })) })).status, 200);
});

it('limits title requests per device and enforces independent daily global caps for both routes', async () => {
  const { title, live, calls } = setup({
    DAILY_TITLE_REQUESTS_LIMIT: 1, GLOBAL_DAILY_TITLE_REQUESTS_LIMIT: 2, GLOBAL_DAILY_CALL_TURN_DETECTOR_SESSIONS_LIMIT: 1,
  });
  assert.equal((await title()).status, 200);
  assert.equal((await title()).status, 429);
  assert.equal((await title({ picks }, other)).status, 200);
  assert.equal((await title({ picks }, { 'x-rubato-device-id': 'third-device' })).status, 429);
  (await live()).webSocket.close(1000);
  assert.equal((await live(other)).status, 429);
  assert.equal(calls.length, 3);
});

it('checks both burst limits before making requests', async () => {
  const limiter = { limit: async () => ({ success: false }) };
  const { title, live, calls } = setup({ TITLE_LIMIT: limiter, CALL_TURN_DETECTOR_LIMIT: limiter });
  assert.equal((await title()).status, 429);
  assert.equal((await live()).status, 429);
  assert.equal(calls.length, 0);
});
