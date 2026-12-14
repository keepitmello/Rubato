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

test('transcribeAudio prefers ElevenLabs scribe_v3 when elevenlabsApiKey is set and falls back to OpenAI', async () => {
  const calls = [];
  const audio = Buffer.from('fake-audio-bytes');

  const elRes = await transcribeAudio({
    apiKey: 'sk-openai',
    elevenlabsApiKey: 'sk-eleven',
    model: 'gpt-transcribe',
    audio,
    languages: ['ko', 'en'],
    hints: ['Rubato', '루바토'],
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return Response.json({ text: '루바토 확인해줘' });
    },
  });
  assert.deepEqual(elRes, { text: '루바토 확인해줘', provider: 'elevenlabs', model: 'scribe_v3' });
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/speech-to-text');
  assert.equal(calls[0].init.headers['xi-api-key'], 'sk-eleven');
  assert.equal(calls[0].init.body.get('model_id'), 'scribe_v3');
  assert.equal(calls[0].init.body.get('language_code'), null);
  assert.deepEqual(calls[0].init.body.getAll('keyterms'), ['Rubato', '루바토']);

  // Falls back to OpenAI automatically when ElevenLabs errors in auto mode
  const fbCalls = [];
  const fbRes = await transcribeAudio({
    apiKey: 'sk-openai',
    elevenlabsApiKey: 'sk-eleven',
    model: 'gpt-transcribe',
    audio,
    languages: ['ko', 'en'],
    fetchImpl: async (url, init) => {
      fbCalls.push({ url, init });
      if (url.includes('elevenlabs')) return new Response('quota exceeded', { status: 402 });
      return Response.json({ text: '폴백 성공' });
    },
  });
  assert.equal(fbRes.text, '폴백 성공');
  assert.equal(fbCalls.length, 2);
  assert.ok(fbCalls[1].url.includes('api.openai.com'));

  // Respects explicit provider: 'openai'
  const oaCalls = [];
  await transcribeAudio({
    apiKey: 'sk-openai',
    elevenlabsApiKey: 'sk-eleven',
    provider: 'openai',
    model: 'gpt-transcribe',
    audio,
    fetchImpl: async (url, init) => {
      oaCalls.push({ url, init });
      return Response.json({ text: '오픈에이아이' });
    },
  });
  assert.equal(oaCalls.length, 1);
  assert.ok(oaCalls[0].url.includes('api.openai.com'));
});

test('transcribeAudio prefers ElevenLabs scribe_v3 when elevenlabsApiKey is set and falls back to OpenAI', async () => {
  const calls = [];
  const audio = Buffer.from('fake-audio-bytes');

  const elRes = await transcribeAudio({
    apiKey: 'sk-openai',
    elevenlabsApiKey: 'sk-eleven',
    model: 'gpt-transcribe',
    audio,
    languages: ['ko', 'en'],
    hints: ['Rubato', '루바토'],
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return Response.json({ text: '루바토 확인해줘' });
    },
  });
  assert.deepEqual(elRes, { text: '루바토 확인해줘', provider: 'elevenlabs', model: 'scribe_v3' });
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/speech-to-text');
  assert.equal(calls[0].init.headers['xi-api-key'], 'sk-eleven');
  assert.equal(calls[0].init.body.get('model_id'), 'scribe_v3');
  assert.equal(calls[0].init.body.get('language_code'), null);
  assert.deepEqual(calls[0].init.body.getAll('keyterms'), ['Rubato', '루바토']);

  // Falls back to OpenAI automatically when ElevenLabs errors in auto mode
  const fbCalls = [];
  const fbRes = await transcribeAudio({
    apiKey: 'sk-openai',
    elevenlabsApiKey: 'sk-eleven',
    model: 'gpt-transcribe',
    audio,
    languages: ['ko', 'en'],
    fetchImpl: async (url, init) => {
      fbCalls.push({ url, init });
      if (url.includes('elevenlabs')) return new Response('quota exceeded', { status: 402 });
      return Response.json({ text: '폴백 성공' });
    },
  });
  assert.equal(fbRes.text, '폴백 성공');
  assert.equal(fbCalls.length, 2);
  assert.ok(fbCalls[1].url.includes('api.openai.com'));

  // Respects explicit provider: 'openai'
  const oaCalls = [];
  await transcribeAudio({
    apiKey: 'sk-openai',
    elevenlabsApiKey: 'sk-eleven',
    provider: 'openai',
    model: 'gpt-transcribe',
    audio,
    fetchImpl: async (url, init) => {
      oaCalls.push({ url, init });
      return Response.json({ text: '오픈에이아이' });
    },
  });
  assert.equal(oaCalls.length, 1);
  assert.ok(oaCalls[0].url.includes('api.openai.com'));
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
