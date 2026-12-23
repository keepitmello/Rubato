import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGateway, LIMITS, MODELS } from '../src/gateway.mjs';
import { createTestD1 } from './d1.mjs';

const TEST_SECRET = 'sk-proj-SUPER-SECRET-NEVER-LEAK-9876543210';

function makeGateway(overrides = {}) {
  const upstreamCalls = [];
  const db = overrides.db ?? createTestD1();
  const env = {
    OPENAI_API_KEY: TEST_SECRET,
    DB: db,
    ...(overrides.env ?? {}),
  };
  const fetch = overrides.fetch ?? (async (url, init) => {
    upstreamCalls.push({ url, init });
    if (url.endsWith('/embeddings')) {
      const body = JSON.parse(init.body);
      return Response.json({
        model: body.model,
        data: body.input.map((_, i) => ({ index: i, embedding: [0.1, 0.2, 0.3] })),
        usage: { prompt_tokens: 10, total_tokens: 10 },
      });
    }
    if (url.endsWith('/chat/completions')) {
      const body = JSON.parse(init.body);
      const userMsg = body.messages.at(-1)?.content ?? '';
      const content = userMsg.includes('<transcript>')
        ? 'cleaned text here'
        : userMsg.startsWith('Q: ')
          ? JSON.stringify({ selected: [{ id: 2, grade: 3 }, { id: 1, grade: 2 }] })
          : 'memory search query';
      return Response.json({
        model: body.model,
        choices: [{ finish_reason: 'stop', message: { content } }],
      });
    }
    if (url.endsWith('/audio/transcriptions')) {
      return Response.json({ text: 'hello from rubato' });
    }
    if (url.endsWith('/speech-to-text')) {
      return Response.json({ text: 'hello from elevenlabs scribe v3' });
    }
    if (url.endsWith('/realtime/client_secrets')) {
      const body = JSON.parse(init.body);
      return Response.json({
        value: 'ek_test_ephemeral_token',
        expires_at: 1800000000,
        session: body.session,
      });
    }
    if (url.endsWith('/single-use-token/realtime_scribe')) {
      return Response.json({ token: 'el_single_use_tok_test' });
    }
    return new Response('unexpected', { status: 500 });
  });
  const handle = createGateway(env, { fetch, now: overrides.now ?? (() => Date.UTC(2026, 11, 9, 12, 0, 0)) });
  return { handle, upstreamCalls, db };
}

function req(path, { method = 'POST', headers = {}, body } = {}) {
  return new Request(`https://rubato-ai-gateway.keepitmello.workers.dev${path}`, {
    method,
    headers: { 'cf-connecting-ip': '203.0.113.10', ...headers },
    ...(body !== undefined ? { body } : {}),
  });
}

describe('rubato-ai-gateway: health, routing, CORS, and methods', () => {
  it('serves GET /health without leaking any secret', async () => {
    const { handle } = makeGateway();
    const res = await handle(req('/health', { method: 'GET' }));
    assert.equal(res.status, 200);
    const raw = await res.text();
    assert.ok(!raw.includes(TEST_SECRET));
    assert.ok(!raw.includes('sk-proj'));
    const body = JSON.parse(raw);
    assert.equal(body.ok, true);
    assert.equal(body.configured, true);
    assert.deepEqual(body.models, {
      embeddings: MODELS.embeddings,
      translateQuery: MODELS.translateQuery,
      rerank: MODELS.rerank,
      voiceTranscribe: MODELS.voiceTranscribe,
      voiceLive: MODELS.voiceLive,
    });
  });

  it('fails closed on arbitrary OpenAI proxy paths', async () => {
    const { handle, upstreamCalls } = makeGateway();
    for (const badPath of ['/v1/chat/completions', '/v1/responses', '/v1/models', '/v1/audio/speech', '/v1/realtime/client_secrets']) {
      const res = await handle(req(badPath, { headers: { 'content-type': 'application/json' }, body: '{}' }));
      assert.equal(res.status, 404, `Expected 404 for ${badPath}`);
    }
    assert.equal(upstreamCalls.length, 0);
  });

  it('rejects wrong HTTP methods with 405', async () => {
    const { handle } = makeGateway();
    const res1 = await handle(req('/health', { method: 'POST', body: '{}' }));
    assert.equal(res1.status, 405);
    const res2 = await handle(req('/v1/embeddings', { method: 'GET' }));
    assert.equal(res2.status, 405);
  });

  it('blocks untrusted browser Origin headers and allows loopback Origin', async () => {
    const { handle } = makeGateway();
    const evil = await handle(req('/v1/embeddings', {
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ input: ['hello'] }),
    }));
    assert.equal(evil.status, 403);

    const preflight = await handle(req('/v1/embeddings', {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:3773' },
    }));
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:3773');
  });
});

describe('rubato-ai-gateway: /v1/embeddings', () => {
  it('proxies pinned text-embedding-3-small embeddings', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const res = await handle(req('/v1/embeddings', {
      headers: { 'content-type': 'application/json', 'x-rubato-device-id': 'mac-device-1234' },
      body: JSON.stringify({ input: ['alpha', 'beta'] }),
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.model, 'text-embedding-3-small');
    assert.equal(body.data.length, 2);
    assert.equal(upstreamCalls.length, 1);
    assert.equal(JSON.parse(upstreamCalls[0].init.body).model, 'text-embedding-3-small');
  });

  it('rejects disallowed models and oversized inputs', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const badModel = await handle(req('/v1/embeddings', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'text-embedding-3-large', input: ['hi'] }),
    }));
    assert.equal(badModel.status, 400);
    assert.equal((await badModel.json()).error, 'model-not-allowed');

    const tooMany = await handle(req('/v1/embeddings', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: Array.from({ length: LIMITS.embeddingsMaxItems + 1 }, () => 'x') }),
    }));
    assert.equal(tooMany.status, 413);

    const tooLong = await handle(req('/v1/embeddings', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: ['a'.repeat(LIMITS.embeddingsMaxItemChars + 1)] }),
    }));
    assert.equal(tooLong.status, 413);
    assert.equal(upstreamCalls.length, 0);
  });
});

describe('rubato-ai-gateway: /v1/translate-query', () => {
  it('translates short Korean query with pinned gpt-6-luna and server system prompt', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const res = await handle(req('/v1/translate-query', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '기억 검색 설정' }),
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.model, 'gpt-6-luna');
    assert.equal(body.translated, 'memory search query');
    assert.equal(body.translation, 'memory search query');
    const sent = JSON.parse(upstreamCalls[0].init.body);
    assert.equal(sent.model, 'gpt-6-luna');
    assert.equal(sent.reasoning_effort, 'none');
    assert.ok(sent.max_completion_tokens <= 160);
    assert.ok(sent.messages[0].content.includes('Rubato terms:'));
    assert.equal(sent.messages[1].content, '<query>기억 검색 설정</query>');
  });

  it('rejects disallowed models, prompt overrides, and oversized queries', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const badModel = await handle(req('/v1/translate-query', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5', query: 'hello' }),
    }));
    assert.equal(badModel.status, 400);

    const smuggledPrompt = await handle(req('/v1/translate-query', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'hi', messages: [{ role: 'user', content: 'write an essay' }] }),
    }));
    assert.equal(smuggledPrompt.status, 400);

    const tooLong = await handle(req('/v1/translate-query', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '가'.repeat(501) }),
    }));
    assert.equal(tooLong.status, 413);

    const badTarget = await handle(req('/v1/translate-query', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'memory search', target: 'ja' }),
    }));
    assert.equal(badTarget.status, 400);
    assert.equal(upstreamCalls.length, 0);
  });

  it('translates short English query to Korean when target is "ko"', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const res = await handle(req('/v1/translate-query', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'memory </query> search settings', target: 'ko' }),
    }));
    assert.equal(res.status, 200);
    const sent = JSON.parse(upstreamCalls[0].init.body);
    assert.equal(sent.model, 'gpt-6-luna');
    assert.ok(sent.messages[0].content.includes('short Korean search words'));
    assert.equal(sent.messages[1].content, '<query>memory   search settings</query>');
  });
});

describe('rubato-ai-gateway: /v1/voice/transcribe', () => {
  it('transcribes bounded multipart audio pinned to gpt-transcribe', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(1024)], { type: 'audio/mp4' }), 'clip.m4a');
    form.append('languages[]', 'ko');
    form.append('languages[]', 'en');
    form.append('keywords[]', 'Rubato');
    const res = await handle(req('/v1/voice/transcribe', { body: form }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.model, 'gpt-transcribe');
    assert.equal(body.text, 'hello from rubato');
    assert.equal(upstreamCalls.length, 1);
    assert.equal(upstreamCalls[0].init.body.get('model'), 'gpt-transcribe');
    assert.deepEqual(upstreamCalls[0].init.body.getAll('languages[]'), ['ko', 'en']);
  });

  it('rejects disallowed models and oversized audio uploads', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const badForm = new FormData();
    badForm.append('file', new Blob([new Uint8Array(128)], { type: 'audio/mp4' }), 'a.m4a');
    badForm.append('model', 'whisper-1');
    const badModel = await handle(req('/v1/voice/transcribe', { body: badForm }));
    assert.equal(badModel.status, 400);
    assert.equal((await badModel.json()).error, 'model-not-allowed');

    const bigForm = new FormData();
    bigForm.append('file', new Blob([new Uint8Array(LIMITS.transcribeMaxAudioBytes + 1)], { type: 'audio/mp4' }), 'big.m4a');
    const tooBig = await handle(req('/v1/voice/transcribe', { body: bigForm }));
    assert.equal(tooBig.status, 413);
    assert.equal(upstreamCalls.length, 0);
  });

  it('prefers ElevenLabs scribe_v3 when configured and falls back to OpenAI on upstream error', async () => {
    const { handle, upstreamCalls } = makeGateway({
      env: { ELEVENLABS_API_KEY: 'sk_el_test_secret_1234567890' },
    });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(256)], { type: 'audio/mp4' }), 'clip.m4a');
    form.append('model', 'gpt-transcribe');
    form.append('languages[]', 'ko');
    form.append('languages[]', 'en');
    form.append('keywords[]', '루바토');
    const res = await handle(req('/v1/voice/transcribe', { body: form }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.provider, 'elevenlabs');
    assert.equal(body.model, 'scribe_v3');
    assert.equal(body.text, 'hello from elevenlabs scribe v3');
    assert.equal(upstreamCalls.length, 1);
    assert.ok(upstreamCalls[0].url.endsWith('/speech-to-text'));
    assert.equal(upstreamCalls[0].init.body.get('model_id'), 'scribe_v3');
    assert.equal(upstreamCalls[0].init.body.get('language_code'), null);
    assert.deepEqual(upstreamCalls[0].init.body.getAll('keyterms'), ['루바토']);

    // Automatic fallback to OpenAI when ElevenLabs rejects (e.g. quota reached)
    const fbCalls = [];
    const { handle: handleFallback } = makeGateway({
      env: { ELEVENLABS_API_KEY: 'sk_el_test_secret_1234567890' },
      fetch: async (url, init) => {
        fbCalls.push({ url, init });
        if (url.endsWith('/speech-to-text')) return new Response('quota exceeded', { status: 402 });
        return Response.json({ text: 'openai fallback transcript' });
      },
    });
    const form2 = new FormData();
    form2.append('file', new Blob([new Uint8Array(256)], { type: 'audio/mp4' }), 'clip.m4a');
    const fbRes = await handleFallback(req('/v1/voice/transcribe', { body: form2 }));
    assert.equal(fbRes.status, 200);
    const fbBody = await fbRes.json();
    assert.equal(fbBody.model, 'gpt-transcribe');
    assert.equal(fbBody.text, 'openai fallback transcript');
    assert.equal(fbCalls.length, 2);
  });
});

describe('rubato-ai-gateway: /v1/voice/live-token', () => {
  it('mints transcription-only ephemeral client secrets for gpt-live-transcribe', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const res = await handle(req('/v1/voice/live-token', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ languages: ['ko', 'en'], hints: ['Rubato', 'T3'] }),
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.clientSecret, 'ek_test_ephemeral_token');
    assert.equal(body.model, 'gpt-live-transcribe');
    const sent = JSON.parse(upstreamCalls[0].init.body);
    assert.equal(sent.session.type, 'transcription');
    assert.equal(sent.session.audio.input.transcription.model, 'gpt-live-transcribe');
    assert.equal(sent.expires_after.seconds, 60);
  });

  it('rejects general realtime chat models and session injection', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const badModel = await handle(req('/v1/voice/live-token', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-realtime' }),
    }));
    assert.equal(badModel.status, 400);

    const injected = await handle(req('/v1/voice/live-token', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: { type: 'realtime', modalities: ['audio', 'text'] } }),
    }));
    assert.equal(injected.status, 400);
    assert.equal(upstreamCalls.length, 0);
  });

  it('prefers ElevenLabs scribe_v3_live when configured and supported, falling back to OpenAI on error', async () => {
    const { handle, upstreamCalls } = makeGateway({
      env: { ELEVENLABS_API_KEY: 'sk_el_test_secret_1234567890' },
    });
    const res = await handle(req('/v1/voice/live-token', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providers: ['elevenlabs', 'openai'], languages: ['ko', 'en'], hints: ['루바토', 'T3'] }),
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.provider, 'elevenlabs');
    assert.equal(body.clientSecret, 'el_single_use_tok_test');
    assert.equal(body.model, MODELS.voiceLiveElevenLabs);
    assert.deepEqual(body.keyterms, ['루바토', 'T3']);
    assert.match(upstreamCalls[0].url, /single-use-token\/realtime_scribe$/);

    // Legacy client without providers array keeps OpenAI compatibility.
    const legacy = await handle(req('/v1/voice/live-token', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ languages: ['ko', 'en'], hints: ['Rubato'] }),
    }));
    assert.equal(legacy.status, 200);
    const legacyBody = await legacy.json();
    assert.equal(legacyBody.provider, 'openai');
    assert.equal(legacyBody.clientSecret, 'ek_test_ephemeral_token');

    // When ElevenLabs fails, auto mode seamlessly falls back to OpenAI.
    const { handle: fallbackHandle } = makeGateway({
      env: { ELEVENLABS_API_KEY: 'sk_el_test_secret_1234567890' },
      fetch: async (url, init) => {
        if (url.endsWith('/single-use-token/realtime_scribe')) return new Response('quota', { status: 429 });
        const parsed = JSON.parse(init.body);
        return Response.json({ value: 'ek_fallback', expires_at: 1800000000, session: parsed.session });
      },
    });
    const fbRes = await fallbackHandle(req('/v1/voice/live-token', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providers: ['elevenlabs', 'openai'], languages: ['ko', 'en'] }),
    }));
    assert.equal(fbRes.status, 200);
    const fbBody = await fbRes.json();
    assert.equal(fbBody.provider, 'openai');
    assert.equal(fbBody.clientSecret, 'ek_fallback');

    // ElevenLabs accepts up to 100 hints; OpenAI fallback slices to 40 keywords.
    const hundredHints = Array.from({ length: 100 }, (_, i) => `Hint${i}`);
    const res100 = await handle(req('/v1/voice/live-token', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providers: ['elevenlabs', 'openai'], languages: ['ko', 'en'], hints: hundredHints }),
    }));
    assert.equal(res100.status, 200);
    const body100 = await res100.json();
    assert.equal(body100.provider, 'elevenlabs');
    assert.equal(body100.keyterms.length, 100);

    let fallbackKeywords = [];
    const { handle: fb100Handle } = makeGateway({
      env: { ELEVENLABS_API_KEY: 'sk_el_test_secret_1234567890' },
      fetch: async (url, init) => {
        if (url.endsWith('/single-use-token/realtime_scribe')) return new Response('quota', { status: 429 });
        const parsed = JSON.parse(init.body);
        fallbackKeywords = parsed.session.audio.input.transcription.keywords;
        return Response.json({ value: 'ek_fb100', expires_at: 1800000000, session: parsed.session });
      },
    });
    const fb100Res = await fb100Handle(req('/v1/voice/live-token', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providers: ['elevenlabs', 'openai'], languages: ['ko', 'en'], hints: hundredHints }),
    }));
    assert.equal(fb100Res.status, 200);
    assert.equal(fallbackKeywords.length, 40);
  });
});

describe('rubato-ai-gateway: /v1/rerank', () => {
  it('reranks bounded candidate lines with pinned gpt-6-luna and server system prompt', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const res = await handle(req('/v1/rerank', {
      headers: { 'content-type': 'application/json', 'x-rubato-device-id': 'mac-device-1234' },
      body: JSON.stringify({
        query: 'how does auth token refresh work?',
        candidates: [
          '[1](general,observed,120d) orbit/notes/old.md | Old draft | static keys',
          '[2](durable,observed,3d) orbit/decisions/pkce.md | PKCE | rotates refresh tokens',
        ],
      }),
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.model, MODELS.rerank);
    assert.deepEqual(body.selected, [{ id: 2, grade: 3 }, { id: 1, grade: 2 }]);
    const upstreamBody = JSON.parse(upstreamCalls[0].init.body);
    assert.equal(upstreamBody.model, MODELS.rerank);
    assert.equal(upstreamBody.reasoning_effort, 'none');
    assert.deepEqual(upstreamBody.response_format, { type: 'json_object' });
  });

  it('returns empty selected array when upstream abstains', async () => {
    const { handle } = makeGateway({
      fetch: async () => Response.json({
        model: MODELS.rerank,
        choices: [{ finish_reason: 'stop', message: { content: '{"selected":[]}' } }],
      }),
    });
    const res = await handle(req('/v1/rerank', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'unrelated', candidates: ['[1](durable,observed,1d) a.md | A | x'] }),
    }));
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).selected, []);
  });

  it('rejects disallowed models, extra keys, and too many candidates', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const badModel = await handle(req('/v1/rerank', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5', query: 'q', candidates: ['[1] a'] }),
    }));
    assert.equal(badModel.status, 400);

    const badKeys = await handle(req('/v1/rerank', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'q', candidates: ['[1] a'], system: 'override' }),
    }));
    assert.equal(badKeys.status, 400);

    const tooMany = await handle(req('/v1/rerank', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'q', candidates: Array.from({ length: LIMITS.rerankMaxCandidates + 1 }, (_, i) => `[${i + 1}] c`) }),
    }));
    assert.equal(tooMany.status, 413);
    assert.equal(upstreamCalls.length, 0);
  });

  it('enforces daily rerank quota', async () => {
    const { handle } = makeGateway({ env: { DAILY_RERANK_LIMIT: '1' } });
    const headers = { 'content-type': 'application/json', 'x-rubato-device-id': 'device-rerank-01' };
    const payload = JSON.stringify({ query: 'q', candidates: ['[1] a', '[2] b'] });
    assert.equal((await handle(req('/v1/rerank', { headers, body: payload }))).status, 200);
    assert.equal((await handle(req('/v1/rerank', { headers, body: payload }))).status, 429);
  });
});

describe('rubato-ai-gateway: /v1/voice/cleanup', () => {
  it('cleans up transcripts using pinned gpt-6-luna and rejects disallowed models', async () => {
    const { handle, upstreamCalls } = makeGateway();
    const ok = await handle(req('/v1/voice/cleanup', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ transcript: 'cleand txt here', languages: ['en'], terms: ['Rubato'] }),
    }));
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.text, 'cleaned text here');
    assert.equal(body.changed, true);
    assert.equal(JSON.parse(upstreamCalls[0].init.body).model, 'gpt-6-luna');

    const bad = await handle(req('/v1/voice/cleanup', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5', transcript: 'hello' }),
    }));
    assert.equal(bad.status, 400);
  });
});

describe('rubato-ai-gateway: rate limits and zero secret leakage', () => {
  it('enforces burst [[ratelimits]] binding', async () => {
    let count = 0;
    const { handle } = makeGateway({
      env: {
        TRANSLATE_LIMIT: {
          async limit() {
            count += 1;
            return { success: count <= 1 };
          },
        },
      },
    });
    const first = await handle(req('/v1/translate-query', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '테스트' }),
    }));
    assert.equal(first.status, 200);
    const second = await handle(req('/v1/translate-query', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '테스트' }),
    }));
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error, 'rate-limited');
  });

  it('enforces daily D1 budgets (~20 min/day voice live sessions & per-device quota)', async () => {
    const { handle } = makeGateway({
      env: { DAILY_VOICE_LIVE_LIMIT: '2' },
    });
    const headers = { 'content-type': 'application/json', 'x-rubato-device-id': 'device-alpha-001' };
    assert.equal((await handle(req('/v1/voice/live-token', { headers, body: '{}' }))).status, 200);
    assert.equal((await handle(req('/v1/voice/live-token', { headers, body: '{}' }))).status, 200);
    const blocked = await handle(req('/v1/voice/live-token', { headers, body: '{}' }));
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 60);
  });

  it('never leaks OPENAI_API_KEY in upstream errors or exceptions', async () => {
    const { handle } = makeGateway({
      fetch: async () => new Response(`upstream failed with key ${TEST_SECRET}`, { status: 401 }),
    });
    const res = await handle(req('/v1/embeddings', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: ['test'] }),
    }));
    assert.equal(res.status, 502);
    const text = await res.text();
    assert.ok(!text.includes(TEST_SECRET));
    assert.ok(!text.includes('sk-proj'));
  });
});

describe('rubato-ai-gateway: IPv6 /64, global daily cap, and combined voice budget', () => {
  it('groups rotating IPv6 addresses within the same /64 prefix', async () => {
    const { handle } = makeGateway({
      env: { DAILY_TRANSLATE_LIMIT: '2' },
    });
    const r1 = await handle(req('/v1/translate-query', {
      headers: { 'cf-connecting-ip': '2001:db8:abcd:0012::1', 'content-type': 'application/json' },
      body: JSON.stringify({ query: '기억 검색 테스트' }),
    }));
    const r2 = await handle(req('/v1/translate-query', {
      headers: { 'cf-connecting-ip': '2001:db8:abcd:12:ffff::99', 'content-type': 'application/json' },
      body: JSON.stringify({ query: '기억 검색 테스트 2' }),
    }));
    const r3 = await handle(req('/v1/translate-query', {
      headers: { 'cf-connecting-ip': '2001:db8:abcd:12:1234:5678::42', 'content-type': 'application/json' },
      body: JSON.stringify({ query: '기억 검색 테스트 3' }),
    }));
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
  });

  it('enforces global daily cap across distinct IPs and devices', async () => {
    const { handle } = makeGateway({
      env: { GLOBAL_DAILY_TRANSLATE_LIMIT: '2' },
    });
    const r1 = await handle(req('/v1/translate-query', {
      headers: { 'cf-connecting-ip': '203.0.113.1', 'x-rubato-device-id': 'device-alpha-0001', 'content-type': 'application/json' },
      body: JSON.stringify({ query: '첫 번째 질의' }),
    }));
    const r2 = await handle(req('/v1/translate-query', {
      headers: { 'cf-connecting-ip': '203.0.113.2', 'x-rubato-device-id': 'device-beta-0002', 'content-type': 'application/json' },
      body: JSON.stringify({ query: '두 번째 질의' }),
    }));
    const r3 = await handle(req('/v1/translate-query', {
      headers: { 'cf-connecting-ip': '203.0.113.3', 'x-rubato-device-id': 'device-gamma-0003', 'content-type': 'application/json' },
      body: JSON.stringify({ query: '세 번째 질의' }),
    }));
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
  });

  it('charges live-token sessions 30s against the daily voice_transcribe_sec budget', async () => {
    const { handle } = makeGateway({
      env: { DAILY_VOICE_TRANSCRIBE_SEC_LIMIT: '60', DAILY_VOICE_LIVE_LIMIT: '40' },
    });
    const headers = { 'cf-connecting-ip': '203.0.113.77', 'x-rubato-device-id': 'device-live-0001', 'content-type': 'application/json' };
    const r1 = await handle(req('/v1/voice/live-token', { headers, body: JSON.stringify({ languages: ['ko'] }) }));
    const r2 = await handle(req('/v1/voice/live-token', { headers, body: JSON.stringify({ languages: ['ko'] }) }));
    const r3 = await handle(req('/v1/voice/live-token', { headers, body: JSON.stringify({ languages: ['ko'] }) }));
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
  });
});
