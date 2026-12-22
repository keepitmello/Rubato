import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Pair } from './websocket.mjs';
import { setImmediate } from 'node:timers/promises';
import { decode, encode } from '@msgpack/msgpack';
import { createGateway, MODELS } from '../src/gateway.mjs';
import { DEFAULT_DAILY_LIMITS, DEFAULT_GLOBAL_DAILY_LIMITS } from '../src/quota.mjs';
import { TTS_MAX_BYTES, TTS_MAX_CHARS } from '../src/tts.mjs';
import { createTestD1 } from './d1.mjs';

const secret = 'test-fish-key-never-echo';
const device = { 'x-rubato-device-id': 'device-1234' };
const bearer = { authorization: 'Bearer rubato-device:device-1234' };
const other = { 'x-rubato-device-id': 'device-5678', 'cf-connecting-ip': '192.0.2.5' };
const audio = Uint8Array.of(0, 255, 29);
const start = { event: 'start', request: { text: '', format: 'pcm' } };

function gateway(env = {}, upstream) {
  const calls = [];
  const fish = new Pair();
  const received = [];
  fish[0].addEventListener('message', ({ data }) => received.push(decode(data)));
  const handle = createGateway({ DB: createTestD1(), FISH_API_KEY: secret, ...env }, {
    now: () => Date.UTC(2026, 11, 22),
    async fetch(url, init) {
      calls.push({ url, ...init });
      if (upstream) return upstream();
      if (url.endsWith('/live')) return { status: 101, webSocket: fish[1] };
      return new Response(audio, { headers: { 'content-type': 'audio/ogg', 'x-private': secret } });
    },
  });
  function post(input, headers = device, type = 'application/json') {
    return handle(new Request('https://gateway/v1/tts', {
      method: 'POST', headers: { 'content-type': type, ...headers },
      body: type === 'application/json' ? JSON.stringify(input) : input,
    }));
  }
  function live(headers = bearer) {
    return handle(new Request('https://gateway/v1/tts/live', { headers: { upgrade: 'websocket', ...headers } }));
  }
  return { calls, post, live, fish: fish[0], received, handle };
}

it('proxies JSON voice notes and LiveKit MessagePack without forwarding client credentials or upstream headers', async () => {
  const { post, calls } = gateway();
  const input = { text: '안녕!', reference_id: 'voice', format: 'opus' };
  const res = await post(input, { ...device, authorization: 'Bearer user-key', cookie: 'private' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/ogg');
  assert.equal(res.headers.get('x-private'), null);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), audio);
  assert.equal(calls[0].url, 'https://api.fish.audio/v1/tts');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].redirect, 'manual');
  assert.deepEqual(calls[0].headers, {
    authorization: `Bearer ${secret}`, model: MODELS.voiceTts, 'content-type': 'application/json',
  });
  assert.equal(MODELS.voiceTts, 'drama-3');
  assert.deepEqual(JSON.parse(calls[0].body), input);
  const packed = await post(encode(input), { ...bearer, model: 's2.1-pro' }, 'application/msgpack');
  assert.equal(packed.status, 200);
  assert.deepEqual(calls[1].headers, {
    authorization: `Bearer ${secret}`, model: 's2.1-pro', 'content-type': 'application/msgpack',
  });
  assert.deepEqual(decode(calls[1].body), input);
});

it('rejects invalid models, formats, large bodies and non-upgrades before proxying', async () => {
  const { post, live, calls } = gateway();
  assert.equal((await post({ text: 'a' }, { model: 'other' })).status, 400);
  assert.equal((await post({ text: 'a', model: 'other' })).status, 400);
  assert.equal((await live({ model: 'other' })).status, 400);
  assert.equal((await live({ upgrade: 'none' })).status, 426);
  assert.equal((await post({ text: 'x'.repeat(TTS_MAX_CHARS + 1) })).status, 413);
  assert.equal((await post('bad', device, 'text/plain')).status, 415);
  assert.equal((await post(Uint8Array.of(0xc1), device, 'application/msgpack')).status, 400);
  assert.equal((await post(new Uint8Array(TTS_MAX_BYTES + 1), device, 'application/msgpack')).status, 413);
  assert.equal(calls.length, 0);
});

it('fails closed without a key or D1 and never echoes upstream diagnostics', async () => {
  for (const config of [{ FISH_API_KEY: '' }, { DB: null }]) {
    const { post, live, calls } = gateway(config);
    assert.equal((await post({ text: 'hi' })).status, 503);
    assert.equal((await live()).status, 503);
    assert.equal(calls.length, 0);
  }
  for (const fail of [() => new Response(secret, { status: 401 }), () => { throw new Error(secret); }]) {
    const { post, live, handle } = gateway({}, fail);
    for (const res of [await post({ text: 'hi' }), await live()]) {
      assert.equal(res.status, 502);
      assert.ok(!(await res.text()).includes(secret));
    }
    assert.ok(!(await (await handle(new Request('https://gateway/health'))).text()).includes(secret));
  }
});

it('upgrades and relays ordered binary messages both ways, filtering upstream diagnostics', async () => {
  const { live, fish, calls, received } = gateway();
  const res = await live({ ...bearer, model: 's2.1-pro-free' });
  assert.equal(res.status, 101);
  assert.equal(calls[0].url, 'https://api.fish.audio/v1/tts/live');
  assert.equal(calls[0].method, 'GET');
  assert.deepEqual(calls[0].headers, { authorization: `Bearer ${secret}`, model: 's2.1-pro-free', upgrade: 'websocket' });
  const client = res.webSocket;
  for (const socket of [fish.peer, client.peer]) {
    assert.equal(socket.accepted, true);
    assert.equal(socket.binaryType, 'arraybuffer');
  }
  const events = [start, { event: 'text', text: 'hello' }, { event: 'flush' }, { event: 'stop' }];
  for (const event of events) client.send(encode(event).slice().buffer);
  await setImmediate();
  assert.deepEqual(received, events);
  const replies = [];
  client.addEventListener('message', ({ data }) => replies.push(decode(data)));
  fish.send(encode({ event: 'audio', audio }));
  fish.send(encode({ event: 'finish', reason: 'error', message: secret }));
  assert.deepEqual(replies, [{ event: 'audio', audio }, { event: 'finish', reason: 'error' }]);
  fish.close(1000, secret);
  assert.equal(client.code, 1000);
  assert.ok(!client.reason?.includes(secret));
});

it('shares daily device and global character budgets across both HTTP formats and upgrades', async () => {
  assert.equal(DEFAULT_DAILY_LIMITS.voice_tts_chars, 50_000);
  assert.equal(DEFAULT_GLOBAL_DAILY_LIMITS.voice_tts_chars, 500_000);
  const { post, live, calls } = gateway({ DAILY_VOICE_TTS_CHARS_LIMIT: 3, GLOBAL_DAILY_VOICE_TTS_CHARS_LIMIT: 4 });
  assert.equal((await post({ text: '한🎵' })).status, 200);
  assert.equal((await post(encode({ text: 'a' }), bearer, 'application/msgpack')).status, 200);
  assert.equal((await live({ ...bearer, 'cf-connecting-ip': '192.0.2.2' })).status, 429);
  assert.equal((await post({ text: 'a' }, other)).status, 200);
  assert.equal((await post({ text: 'b' }, other)).status, 429);
  assert.equal((await live(other)).status, 429);
  assert.equal(calls.length, 3);
});

for (const global of [false, true]) {
  const prefix = global ? 'GLOBAL_' : '';
  const label = global ? 'global' : 'per-device';
  it(`returns 429 for ${label} session and request limits`, async () => {
    const { live, post, calls } = gateway({
      [`${prefix}DAILY_VOICE_TTS_SESSIONS_LIMIT`]: 1, [`${prefix}DAILY_VOICE_TTS_REQUESTS_LIMIT`]: 1,
    });
    const first = await live();
    assert.equal(first.status, 101);
    first.webSocket.close(1000);
    assert.equal((await live(global ? other : device)).status, 429);
    assert.equal((await post({ text: 'a' })).status, 200);
    assert.equal((await post({ text: 'a' }, global ? other : bearer)).status, 429);
    assert.equal(calls.length, 2);
  });
  it(`charges start and streamed text before forwarding and closes at the ${label} limit`, async () => {
    const { live, received, post } = gateway({ [`${prefix}DAILY_VOICE_TTS_CHARS_LIMIT`]: 4 });
    const { webSocket } = await live();
    const frames = [{ event: 'start', request: { text: 'ab' } }, { event: 'text', text: 'cd' }];
    for (const frame of [...frames, { event: 'text', text: 'e' }, { event: 'stop' }]) webSocket.send(encode(frame));
    await setImmediate();
    assert.deepEqual(received, frames);
    assert.equal(webSocket.code, 1008);
    assert.equal((await post({ text: 'x' }, global ? other : device)).status, 429);
  });
}

it('limits repeated starts on pooled sockets and applies burst limits to both routes', async () => {
  const { live, received } = gateway({ DAILY_VOICE_TTS_REQUESTS_LIMIT: 1 });
  const { webSocket } = await live();
  for (const frame of [start, { event: 'stop' }, start]) webSocket.send(encode(frame));
  await setImmediate();
  assert.equal(webSocket.code, 1008);
  assert.equal(received.length, 2);
  const limited = gateway({ VOICE_TTS_LIMIT: { limit: async () => ({ success: false }) } });
  assert.equal((await limited.post({ text: 'x' })).status, 429);
  assert.equal((await limited.live()).status, 429);
  assert.equal(limited.calls.length, 0);
});
