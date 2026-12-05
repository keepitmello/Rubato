import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  cleanupTranscript, DEFAULT_CLEANUP_MODEL,
} from '../src/voice/cleanup.mjs';
import { handleVoiceRequest } from '../src/voice/http.mjs';
import { LIVE_TRANSCRIPTION_DELAY } from '../src/voice/live.mjs';
import {
  correctionsPath, DICTATION_HINTS_MAX, dictationHints, dictationTermsPath, frequentCorrections, recentTermsPath,
} from '../src/voice/vocabulary.mjs';
import { fixture } from './voice-fixture.mjs';

function memoryHome(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-voice-cleanup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, env: { ...process.env, RUBATO_MEMORY_HOME: dir } };
}

test('live transcription uses low delay and caps hints at DICTATION_HINTS_MAX with personal terms first', (t) => {
  assert.equal(LIVE_TRANSCRIPTION_DELAY, 'low');
  const { env } = memoryHome(t);
  mkdirSync(path.dirname(dictationTermsPath(env)), { recursive: true });
  const many = Array.from({ length: 60 }, (_, i) => `Term${i}`);
  writeFileSync(dictationTermsPath(env), `## Conclusion\n${many.map((w) => `- ${w}`).join('\n')}\n`);
  mkdirSync(path.dirname(recentTermsPath(env)), { recursive: true });
  const now = Date.parse('2026-12-03T01:00:00Z');
  writeFileSync(recentTermsPath(env), JSON.stringify({
    terms: [{ term: 'FDE', heard: 'FD라고', at: '2026-12-02T15:00:00Z' }],
  }));
  const hints = dictationHints(env, ['Rubato', 'Term0', 'DefaultOnly'], () => now);
  assert.equal(hints.length, DICTATION_HINTS_MAX);
  assert.equal(hints[0], 'FDE');
  assert.equal(hints[1], 'Term0');
  assert.equal(hints.includes('DefaultOnly'), false);
});

test('frequentCorrections aggregates repeated and recent misrecognition pairs while deduping bursts', (t) => {
  const { env } = memoryHome(t);
  const now = Date.parse('2026-12-03T01:00:00Z');
  mkdirSync(path.dirname(correctionsPath(env)), { recursive: true });
  const rows = [
    // Old single occurrence -> excluded
    { at: '2026-11-01T00:00:00Z', from: '옛날말', to: '다른말' },
    // Old repeated occurrence -> included
    { at: '2026-11-01T00:00:00Z', from: '오픈소스로', to: '오푸스로' },
    { at: '2026-11-10T00:00:00Z', from: '오픈소스로', to: '오푸스로' },
    // Burst duplicate within 5s -> counted once
    { at: '2026-12-02T10:00:00Z', from: '1억서', to: '이력서' },
    { at: '2026-12-02T10:00:02Z', from: '1억서', to: '이력서' },
  ];
  writeFileSync(correctionsPath(env), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  writeFileSync(recentTermsPath(env), JSON.stringify({
    terms: [{ term: '소프티어', heard: '소프트웨어는', at: '2026-12-02T15:00:00Z' }],
  }));

  const pairs = frequentCorrections(env, { now: () => now });
  assert.deepEqual(pairs.map((p) => `${p.from}->${p.to}`), [
    '소프트웨어는->소프티어',
    '오픈소스로->오푸스로',
    '1억서->이력서',
  ]);
  assert.equal(pairs.find((p) => p.from === '1억서')?.count, 1);
});

test('cleanupTranscript sends draft context, terms, and correction pairs and returns cleaned text', async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url, options, body: JSON.parse(options.body) });
    return Response.json({
      choices: [{ message: { content: '소프티어 이력서 면접 준비해 줘' } }],
    });
  };
  const result = await cleanupTranscript({
    apiKey: 'sk-test',
    transcript: '소프트웨어는 1억서 변드면서 준비해 줘',
    draft: { before: '취업 준비: ', after: '' },
    terms: ['소프티어', '오푸스'],
    corrections: [{ from: '소프트웨어는', to: '소프티어는' }],
    languages: ['ko', 'en'],
    fetchImpl,
  });
  assert.deepEqual(result, { text: '소프티어 이력서 면접 준비해 줘', changed: true });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(seen[0].body.model, DEFAULT_CLEANUP_MODEL);
  assert.equal(seen[0].body.reasoning_effort, 'none');
  assert.match(seen[0].body.messages[0].content, /소프티어, 오푸스/);
  assert.match(seen[0].body.messages[0].content, /"소프트웨어는" -> "소프티어는"/);
  assert.match(seen[0].body.messages[1].content, /<draft_before>\n취업 준비: \n<\/draft_before>/);
});

test('cleanupTranscript falls back safely on errors, hallucinations, or tiny input', async () => {
  let called = 0;
  const tiny = await cleanupTranscript({
    apiKey: 'sk-test',
    transcript: '응',
    fetchImpl: async () => { called += 1; return Response.json({}); },
  });
  assert.deepEqual(tiny, { text: '응', changed: false });
  assert.equal(called, 0);

  const failed = await cleanupTranscript({
    apiKey: 'sk-test',
    transcript: '이거 그대로 나와야 해',
    fetchImpl: async () => new Response('err', { status: 500 }),
  });
  assert.deepEqual(failed, { text: '이거 그대로 나와야 해', changed: false });

  const bloated = await cleanupTranscript({
    apiKey: 'sk-test',
    transcript: '짧은 문장이야',
    fetchImpl: async () => Response.json({
      choices: [{ message: { content: '이건 모델이 멋대로 설명을 잔뜩 덧붙여서 원문보다 훨씬 길어져 버린 비정상적인 응답입니다. 절대 그대로 들어가면 안 됩니다.' } }],
    }),
  });
  assert.deepEqual(bloated, { text: '짧은 문장이야', changed: false });

  const truncated = await cleanupTranscript({
    apiKey: 'sk-test',
    transcript: '이 문장은 꽤 길어서 모델이 요약하면 안 되는 음성 받아쓰기 원문이야',
    fetchImpl: async () => Response.json({
      choices: [{ message: { content: '요약함' } }],
    }),
  });
  assert.deepEqual(truncated, { text: '이 문장은 꽤 길어서 모델이 요약하면 안 되는 음성 받아쓰기 원문이야', changed: false });

  const longTranscript = '길게 얘기하는 음성 전사 테스트 문장입니다. '.repeat(60).trim();
  let seenMaxTokens = 0;
  const hitLengthLimit = await cleanupTranscript({
    apiKey: 'sk-test',
    transcript: longTranscript,
    fetchImpl: async (_url, options) => {
      seenMaxTokens = JSON.parse(options.body).max_completion_tokens;
      return Response.json({
        choices: [{ finish_reason: 'length', message: { content: longTranscript.slice(0, Math.floor(longTranscript.length * 0.8)) } }],
      });
    },
  });
  assert.ok(seenMaxTokens > 2048, `expected >2048 max_completion_tokens for long transcript, got ${seenMaxTokens}`);
  assert.deepEqual(hitLengthLimit, { text: longTranscript, changed: false });

  const droppedTail = await cleanupTranscript({
    apiKey: 'sk-test',
    transcript: '이 문장은 충분히 길어서 뒷부분을 날려버리면 절반 넘게 남더라도 원문을 지켜야 한다',
    fetchImpl: async () => Response.json({
      choices: [{ finish_reason: 'stop', message: { content: '이 문장은 충분히 길어서 뒷부분을' } }],
    }),
  });
  assert.deepEqual(droppedTail, {
    text: '이 문장은 충분히 길어서 뒷부분을 날려버리면 절반 넘게 남더라도 원문을 지켜야 한다',
    changed: false,
  });
});

test('POST /rubato/voice/cleanup answers desktop and mobile callers and rejects unauthenticated requests', async (t) => {
  const f = fixture(); t.after(() => f.service.close());
  const token = 'x'.repeat(32);
  const unauth = await handleVoiceRequest(new Request('http://local/rubato/voice/cleanup', {
    method: 'POST', body: JSON.stringify({ transcript: '테스트' }), headers: { 'content-type': 'application/json' },
  }), { service: f.service, token, cleanup: async () => ({ text: '테스트', changed: false }) });
  assert.equal(unauth.status, 401);

  const ok = await handleVoiceRequest(new Request('http://local/rubato/voice/cleanup', {
    method: 'POST',
    body: JSON.stringify({ transcript: '1억서 봐줘', draft: { before: '', after: '' } }),
    headers: { 'content-type': 'application/json' },
  }), {
    service: f.service,
    token,
    desktopAuthenticated: true,
    cleanup: async ({ transcript }) => ({ text: transcript.replace('1억서', '이력서'), changed: true }),
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { text: '이력서 봐줘', changed: true });
});
