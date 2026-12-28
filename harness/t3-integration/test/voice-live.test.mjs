import test from 'node:test';
import assert from 'node:assert/strict';
import { handleVoiceRequest } from '../src/voice/http.mjs';
import {
  ELEVENLABS_LIVE_MAX_KEYTERMS, ELEVENLABS_LIVE_MODEL, LIVE_CALLS_URL, LIVE_SECRET_TTL_SECONDS, LIVE_TRANSCRIPTION_DELAY,
  LIVE_TRANSCRIPTION_MODEL, OPENAI_LIVE_MAX_KEYWORDS,
  mintLiveTranscription,
} from '../src/voice/live.mjs';
import { transcriptionInstructions } from '../src/voice/transcribe.mjs';
import { fixture } from './voice-fixture.mjs';

const okSecret = (seen) => async (url, options) => {
  seen.push({ url, options, body: JSON.parse(options.body) });
  return Response.json({
    value: 'ek_test', expires_at: 1_795_000_000,
    session: { audio: { input: { transcription: { model: LIVE_TRANSCRIPTION_MODEL } } } },
  });
};

test('the Mac asks OpenAI for a short-lived transcription key and hands back only that key', async () => {
  const seen = [];
  const minted = await mintLiveTranscription({ apiKey: 'sk-real', fetchImpl: okSecret(seen), languages: ['ko', 'en'],
    hints: ['Rubato', '루바토', 'ORBITAL'] });
  assert.deepEqual(minted, {
    clientSecret: 'ek_test', expiresAt: 1_795_000_000_000, model: LIVE_TRANSCRIPTION_MODEL, callsUrl: LIVE_CALLS_URL,
  });
  const [{ url, options, body }] = seen;
  assert.equal(url, 'https://api.openai.com/v1/realtime/client_secrets');
  assert.equal(options.headers.authorization, 'Bearer sk-real');
  assert.deepEqual(body.expires_after, { anchor: 'created_at', seconds: LIVE_SECRET_TTL_SECONDS });
  assert.equal(body.session.type, 'transcription');
  const transcription = body.session.audio.input.transcription;
  assert.equal(transcription.model, LIVE_TRANSCRIPTION_MODEL);
  assert.equal(transcription.prompt, transcriptionInstructions(['ko', 'en']));
  assert.match(transcription.prompt, /They speak Korean and English\./);
  assert.deepEqual(transcription.languages, ['ko', 'en']);
  // Low delay gives mixed Korean/English speech a bit more audio context than minimal (live.mjs).
  assert.equal(transcription.delay, LIVE_TRANSCRIPTION_DELAY);
  assert.equal(LIVE_TRANSCRIPTION_DELAY, 'low');
  assert.deepEqual(transcription.keywords, ['Rubato', '루바토', 'ORBITAL']);
  // A live-only model takes no server turn detection; it streams words as they are heard.
  assert.equal(body.session.audio.input.turn_detection, undefined);
  // Avoid server-side noise reduction on top of microphone audio; it clips Korean consonants.
  assert.equal(body.session.audio.input.noise_reduction, undefined);
});

test('POST /rubato/voice/live answers the desktop and the phone, nothing else', async (t) => {
  const f = fixture(); t.after(() => f.service.close());
  const live = () => mintLiveTranscription({ apiKey: 'sk-real', fetchImpl: okSecret([]) });
  const ask = (method, options) => handleVoiceRequest(new Request('http://local/rubato/voice/live', { method }),
    { service: f.service, token: 'x'.repeat(32), live, ...options });
  const desktop = await ask('POST', { desktopAuthenticated: true });
  assert.equal(desktop.status, 200);
  assert.equal((await desktop.json()).clientSecret, 'ek_test');
  assert.equal(desktop.headers.get('cache-control'), 'no-store');
  assert.equal((await ask('POST', {})).status, 401);
  assert.equal((await ask('GET', { desktopAuthenticated: true })).status, 404);
});

test('a missing or rejected key comes back as the code Settings can fix', async (t) => {
  const f = fixture(); t.after(() => f.service.close());
  const ask = async (live) => {
    const response = await handleVoiceRequest(new Request('http://local/rubato/voice/live', { method: 'POST' }),
      { service: f.service, token: 'x'.repeat(32), live, desktopAuthenticated: true });
    return [response.status, (await response.json()).error.code];
  };
  assert.deepEqual(await ask(() => mintLiveTranscription({ apiKey: null })), [503, 'missing-api-key']);
  const rejected = async () => new Response('{"error":{"message":"bad key sk-real"}}', { status: 401 });
  assert.deepEqual(await ask(() => mintLiveTranscription({ apiKey: 'sk-real', fetchImpl: rejected })), [502, 'api-key-rejected']);
});

test('ElevenLabs Scribe v3 Live is preferred when client supports it, with OpenAI fallback on error', async () => {
  const seen = [];
  const elOk = async (url, options) => {
    seen.push({ url, headers: options.headers });
    return Response.json({ token: 'el_tok_123' });
  };
  const minted = await mintLiveTranscription({
    apiKey: 'sk-openai',
    elevenlabsApiKey: 'sk_el_real',
    supportedProviders: ['elevenlabs', 'openai'],
    hints: ['루바토', 'TypeScript'],
    languages: ['ko', 'en'],
    fetchImpl: elOk,
  });
  assert.equal(minted.provider, 'elevenlabs');
  assert.equal(minted.clientSecret, 'el_tok_123');
  assert.equal(minted.model, ELEVENLABS_LIVE_MODEL);
  assert.deepEqual(minted.keyterms, ['루바토', 'TypeScript']);
  assert.equal(seen[0].url, 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe');
  assert.equal(seen[0].headers['xi-api-key'], 'sk_el_real');

  // If ElevenLabs fails (e.g. quota exhausted), auto mode falls back cleanly to OpenAI.
  const fallbackSeen = [];
  const fallbackFetch = async (url, options) => {
    fallbackSeen.push(url);
    if (url.includes('elevenlabs.io')) return new Response('quota exceeded', { status: 429 });
    return okSecret([])(url, options);
  };
  const fallback = await mintLiveTranscription({
    apiKey: 'sk-openai',
    elevenlabsApiKey: 'sk_el_real',
    supportedProviders: ['elevenlabs', 'openai'],
    hints: ['루바토'],
    languages: ['ko', 'en'],
    fetchImpl: fallbackFetch,
  });
  assert.equal(fallback.clientSecret, 'ek_test');
  assert.equal(fallback.model, LIVE_TRANSCRIPTION_MODEL);
  assert.equal(fallbackSeen.length, 2);
});

test('a personal ElevenLabs key does not disable built-in OpenAI dictation', async () => {
  const gatewayUrl = 'https://gateway.example';
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url, body: options.body ? JSON.parse(options.body) : null });
    if (url.includes('elevenlabs.io')) return new Response('quota exceeded', { status: 429 });
    return Response.json({ clientSecret: 'gw-openai', model: LIVE_TRANSCRIPTION_MODEL });
  };
  const opts = { elevenlabsApiKey: 'sk_personal_el', gatewayUrl, fetchImpl };
  for (const selection of [
    { provider: 'openai', supportedProviders: ['elevenlabs', 'openai'] },
    { provider: 'elevenlabs' }, // an older phone cannot use the chosen provider
  ]) {
    seen.length = 0;
    const minted = await mintLiveTranscription({ ...opts, ...selection });
    assert.equal(minted.clientSecret, 'gw-openai');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, `${gatewayUrl}/v1/voice/live-token`);
    assert.equal(seen[0].body.provider, 'openai');
  }

  seen.length = 0;
  const options = { ...opts, supportedProviders: ['elevenlabs', 'openai'] };
  const fallback = await mintLiveTranscription(options);
  assert.equal(fallback.clientSecret, 'gw-openai');
  assert.equal(seen.length, 2);
  assert.match(seen[0].url, /elevenlabs\.io/);
  assert.equal(seen[1].body.provider, 'openai');
  await assert.rejects(mintLiveTranscription({ ...options, provider: 'elevenlabs' }), { code: 'rate-limited' });
  await assert.rejects(mintLiveTranscription({ ...options, gatewayUrl: null }), { code: 'rate-limited' });
});

test('live mint caps ElevenLabs keyterms at 100 (<=50 chars) and OpenAI keywords at 40', async () => {
  const manyHints = [
    ...Array.from({ length: 115 }, (_, i) => `Term${i}`),
    'x'.repeat(55),
  ];
  const elMinted = await mintLiveTranscription({
    elevenlabsApiKey: 'sk_el_test',
    supportedProviders: ['elevenlabs', 'openai'],
    hints: manyHints,
    fetchImpl: async () => Response.json({ token: 'el_tok_100' }),
  });
  assert.equal(elMinted.provider, 'elevenlabs');
  assert.equal(elMinted.keyterms.length, ELEVENLABS_LIVE_MAX_KEYTERMS);
  assert.equal(elMinted.keyterms.every((w) => w.length <= 50), true);

  const openaiSeen = [];
  await mintLiveTranscription({
    apiKey: 'sk_oa_test',
    provider: 'openai',
    supportedProviders: ['elevenlabs', 'openai'],
    hints: manyHints,
    fetchImpl: okSecret(openaiSeen),
  });
  assert.equal(openaiSeen[0].body.session.audio.input.transcription.keywords.length, OPENAI_LIVE_MAX_KEYWORDS);
});

test('liveProvider macos falls back cleanly to auto cloud tokens for browser/mobile composer dictation', async () => {
  const seen = [];
  const minted = await mintLiveTranscription({
    provider: 'macos',
    supportedProviders: ['elevenlabs', 'openai'],
    gatewayUrl: 'https://gateway.example',
    fetchImpl: async (url, options) => {
      seen.push({ url, body: JSON.parse(options.body) });
      return Response.json({ provider: 'elevenlabs', clientSecret: 'gw-el-tok', model: ELEVENLABS_LIVE_MODEL });
    },
  });
  assert.equal(minted.provider, 'elevenlabs');
  assert.equal(minted.clientSecret, 'gw-el-tok');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].body.provider, undefined, 'macos must not be forwarded as a cloud gateway provider');
});
