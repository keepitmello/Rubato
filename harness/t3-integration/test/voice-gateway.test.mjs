import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AI_GATEWAY_URL, resolveAiGatewayUrl, resolveVoiceDeviceId } from '../src/voice/gateway.mjs';
import { transcribeAudio } from '../src/voice/transcribe.mjs';
import { LIVE_CALLS_URL, LIVE_TRANSCRIPTION_MODEL, mintLiveTranscription } from '../src/voice/live.mjs';
import { cleanupTranscript } from '../src/voice/cleanup.mjs';
import { handleVoiceRequest } from '../src/voice/http.mjs';
import { fixture } from './voice-fixture.mjs';

test('resolveAiGatewayUrl defaults to Rubato gateway, honors overrides, and disables on off/empty', () => {
  assert.equal(resolveAiGatewayUrl({}), DEFAULT_AI_GATEWAY_URL);
  assert.equal(resolveAiGatewayUrl({ RUBATO_AI_GATEWAY_URL: 'https://gw.example.com/' }), 'https://gw.example.com');
  assert.equal(resolveAiGatewayUrl({ RUBATO_AI_GATEWAY_URL: '' }), null);
  assert.equal(resolveAiGatewayUrl({ RUBATO_AI_GATEWAY_URL: 'off' }), null);
  assert.match(resolveVoiceDeviceId({ HOME: '/tmp/test-home' }), /^rubato-[a-f0-9]{24}$/);
});

test('transcribeAudio uses gateway when no apiKey is set and talks directly to OpenAI when apiKey is set', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return Response.json({ text: 'transcribed text' });
  };
  const audio = Buffer.from('fake-audio-bytes');

  const gw = await transcribeAudio({
    apiKey: null,
    gatewayUrl: 'https://gw.example.com',
    deviceId: 'rubato-device-1234',
    audio,
    languages: ['ko', 'en'],
    hints: ['Rubato'],
    fetchImpl: fakeFetch,
  });
  assert.deepEqual(gw, { text: 'transcribed text' });
  assert.equal(calls[0].url, 'https://gw.example.com/v1/voice/transcribe');
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(calls[0].init.headers['x-rubato-device-id'], 'rubato-device-1234');

  await transcribeAudio({
    apiKey: 'sk-personal',
    gatewayUrl: 'https://gw.example.com',
    model: 'gpt-transcribe',
    audio,
    fetchImpl: fakeFetch,
  });
  assert.equal(calls[1].url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(calls[1].init.headers.authorization, 'Bearer sk-personal');
});

test('mintLiveTranscription uses gateway /v1/voice/live-token when no apiKey is set and maps 429 to rate-limited', async (t) => {
  const calls = [];
  const minted = await mintLiveTranscription({
    apiKey: null,
    gatewayUrl: 'https://gw.example.com',
    deviceId: 'rubato-device-1234',
    languages: ['ko', 'en'],
    hints: ['Rubato'],
    fetchImpl: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return Response.json({
        clientSecret: 'ek_gateway_token',
        expiresAt: 1_800_000_000_000,
        model: LIVE_TRANSCRIPTION_MODEL,
        callsUrl: LIVE_CALLS_URL,
      });
    },
  });
  assert.equal(minted.clientSecret, 'ek_gateway_token');
  assert.equal(calls[0].url, 'https://gw.example.com/v1/voice/live-token');
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.equal(calls[0].init.headers['x-rubato-device-id'], 'rubato-device-1234');
  assert.deepEqual(calls[0].body.languages, ['ko', 'en']);

  const f = fixture();
  t.after(() => f.service.close());
  const limitedRes = await handleVoiceRequest(new Request('http://local/rubato/voice/live', { method: 'POST' }), {
    service: f.service,
    token: 'x'.repeat(32),
    desktopAuthenticated: true,
    live: () => mintLiveTranscription({
      apiKey: null,
      gatewayUrl: 'https://gw.example.com',
      fetchImpl: async () => Response.json({ error: 'rate-limited' }, { status: 429 }),
    }),
  });
  assert.equal(limitedRes.status, 429);
  assert.equal((await limitedRes.json()).error.code, 'rate-limited');
});

test('cleanupTranscript falls back to gateway /v1/voice/cleanup when no apiKey is configured', async () => {
  const calls = [];
  const res = await cleanupTranscript({
    apiKey: null,
    gatewayUrl: 'https://gw.example.com',
    deviceId: 'rubato-device-1234',
    transcript: '루바또 테스트',
    terms: ['루바토'],
    languages: ['ko', 'en'],
    fetchImpl: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      return Response.json({ model: 'gpt-6-luna', text: '루바토 테스트', changed: true });
    },
  });
  assert.deepEqual(res, { text: '루바토 테스트', changed: true });
  assert.equal(calls[0].url, 'https://gw.example.com/v1/voice/cleanup');
  assert.equal(calls[0].init.headers['x-rubato-device-id'], 'rubato-device-1234');
  assert.equal(calls[0].body.transcript, '루바또 테스트');
});
