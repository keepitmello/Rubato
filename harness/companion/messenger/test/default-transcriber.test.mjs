import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultTranscriber } from '../service.mjs';

test('defaultTranscriber uses ElevenLabs scribe_v3 through the gateway by default and reports its engine', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'messenger-stt-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({ url: req.url, method: req.method, bytes: Buffer.concat(chunks).length });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ provider: 'elevenlabs', model: 'scribe_v3', text: '세뇨 확인해줘' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const env = {
    HOME: home,
    RUBATO_VOICE_CONFIG: path.join(home, 'missing-voice.json'),
    RUBATO_AI_GATEWAY_URL: `http://127.0.0.1:${port}`,
    RUBATO_COMPANION_TITLE: 'Segno',
  };
  const transcribe = defaultTranscriber(env);
  const result = await transcribe({ bytes: Buffer.from('fake-ogg'), ext: 'ogg', mime: 'audio/ogg' });
  assert.deepEqual(result, { text: '세뇨 확인해줘', engine: 'elevenlabs/scribe_v3' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/v1/voice/transcribe');

  // When voice.json pins liveProvider: 'openai', gateway receives provider=openai.
  const voiceCfg = path.join(home, 'voice.json');
  writeFileSync(voiceCfg, JSON.stringify({ liveProvider: 'openai' }));
  const openAiTranscribe = defaultTranscriber({ ...env, RUBATO_VOICE_CONFIG: voiceCfg });
  const res2 = await openAiTranscribe({ bytes: Buffer.from('fake-ogg'), ext: 'ogg', mime: 'audio/ogg' });
  assert.equal(res2.text, '세뇨 확인해줘');
});
