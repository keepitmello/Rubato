import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { initializeLogger, stt as lkStt, VADEventType } from '@livekit/agents';
import { AudioFrame } from '@livekit/rtc-node';
import { transcriptionEngine } from '../agent.mjs';
import { readSttProvider, readVoiceLanguages } from '../companion.mjs';
import {
  MACOS_STT_MODEL,
  MACOS_STT_SAMPLE_RATE,
  MacOsStt,
  findMacOsSttBinary,
  frameToMonoInt16Buffer,
  probeMacOsStt,
  resolveMacOsLocale,
  sanitizeMacOsHints,
} from '../macos-stt.mjs';
import { buildMacOsSttHelper, sdkSupportsSpeechAnalyzer } from '../macos-stt/build.mjs';

initializeLogger({ pretty: false, level: 'silent' });

/** Fake child process speaking the rubato-macos-stt NDJSON stdin/stdout protocol. */
function createFakeHelperSpawn(onCommand) {
  const spawns = [];
  const spawnImpl = (binary, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.signalCode = null;
    child.killed = false;
    child.kill = sig => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.killed = true;
      child.signalCode = sig ?? 'SIGTERM';
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('exit', null, child.signalCode));
    };
    const emit = obj => {
      if (!child.stdout.writableEnded) child.stdout.write(`${JSON.stringify(obj)}\n`);
    };
    const finish = (code = 0) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.exitCode = code;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('exit', code, null));
    };
    const received = [];
    let buf = '';
    child.stdin.setEncoding('utf8');
    child.stdin.on('data', chunk => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const cmd = JSON.parse(line);
        received.push(cmd);
        onCommand(cmd, { emit, finish, child, received, args });
      }
    });
    spawns.push({ binary, args, options, child, received, emit, finish });
    setImmediate(() => emit({ type: 'ready', backend: 'speech-analyzer', locale: 'ko-KR', onDevice: true }));
    return child;
  };
  return { spawnImpl, spawns };
}

/** Fake LiveKit VAD that exposes a pushable event queue for testing VAD-driven commits. */
function createFakeVad() {
  const pushedFrames = [];
  const listeners = [];
  const queue = [];
  let closed = false;
  const emit = ev => {
    if (closed) return;
    if (listeners.length) listeners.shift()({ value: ev, done: false });
    else queue.push(ev);
  };
  const close = () => {
    closed = true;
    while (listeners.length) listeners.shift()({ value: undefined, done: true });
  };
  const vad = {
    stream: () => ({
      pushFrame(frame) { pushedFrames.push(frame); },
      flush() {},
      endInput() { close(); },
      close() { close(); },
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
            if (closed) return Promise.resolve({ value: undefined, done: true });
            return new Promise(resolve => listeners.push(resolve));
          },
        };
      },
    }),
  };
  return { vad, emit, close, pushedFrames };
}

test('resolveMacOsLocale, sanitizeMacOsHints, frameToMonoInt16Buffer and findMacOsSttBinary', t => {
  assert.equal(resolveMacOsLocale(['ko', 'en']), 'ko-KR');
  assert.equal(resolveMacOsLocale('en_us'), 'en-US');
  assert.equal(resolveMacOsLocale(['zh-Hans-cn']), 'zh-Hans-CN');
  assert.equal(resolveMacOsLocale([], { LANG: 'ja_JP.UTF-8' }), 'ja-JP');

  assert.deepEqual(
    sanitizeMacOsHints([' 세뇨 ', '루바토', '세뇨', 'line\nbreak', 'x'.repeat(80), 42]),
    ['세뇨', '루바토'],
  );

  // Stereo downmix averages left + right channels into mono Int16LE PCM.
  const stereo = new AudioFrame(new Int16Array([1000, 3000, -2000, 2000]), 16000, 2, 2);
  const monoBuf = frameToMonoInt16Buffer(stereo);
  const mono = new Int16Array(monoBuf.buffer, monoBuf.byteOffset, monoBuf.byteLength / 2);
  assert.deepEqual([...mono], [2000, 0]);

  const dir = mkdtempSync(path.join(tmpdir(), 'macos-stt-bin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'rubato-macos-stt');
  writeFileSync(bin, '#!/bin/sh\nexit 0\n');
  chmodSync(bin, 0o755);

  assert.equal(findMacOsSttBinary({ RUBATO_MACOS_STT_BIN: bin }, { platform: 'linux' }), null);
  assert.equal(findMacOsSttBinary({ RUBATO_MACOS_STT_BIN: bin }, { platform: 'darwin' }), bin);
});

test('probeMacOsStt reports platform, missing binary, and parsed helper capability cleanly', async () => {
  const nonMac = await probeMacOsStt({ platform: 'linux', binary: '/fake/bin' });
  assert.equal(nonMac.available, false);
  assert.match(nonMac.reason, /only supported on macOS/);

  const missing = await probeMacOsStt({ platform: 'darwin', binary: null });
  assert.equal(missing.available, false);
  assert.match(missing.reason, /helper binary not found/);

  const ok = await probeMacOsStt({
    platform: 'darwin',
    binary: '/fake/rubato-macos-stt',
    locale: 'ko-KR',
    execFileImpl: async (_bin, args) => {
      assert.deepEqual(args, ['--probe', '--locale', 'ko-KR']);
      return {
        stdout: JSON.stringify({
          available: true,
          backend: 'speech-analyzer',
          compiledSpeechAnalyzer: true,
          locale: 'ko-KR',
          installedLocales: ['ko-KR', 'en-US'],
          authorizationStatus: 'notDetermined',
          reason: null,
        }),
      };
    },
  });
  assert.equal(ok.available, true);
  assert.equal(ok.backend, 'speech-analyzer');
  assert.equal(ok.compiledSpeechAnalyzer, true);
  assert.deepEqual(ok.installedLocales, ['ko-KR', 'en-US']);
});

test('MacOsStt streams resampled PCM, commits on VAD END_OF_SPEECH and flush, and updates keyterms', async t => {
  let audioBytes = 0;
  let sentInterim = false;
  let segment = 1;
  const { spawnImpl, spawns } = createFakeHelperSpawn((cmd, { emit, finish }) => {
    if (cmd.type === 'audio') {
      audioBytes += Buffer.from(cmd.pcm, 'base64').length;
      if (audioBytes >= 3200 && segment === 1 && !sentInterim) {
        sentInterim = true;
        emit({ type: 'interim', text: '세뇨 들려', segmentId: 1 });
      }
    } else if (cmd.type === 'commit') {
      emit({ type: 'final', text: segment === 1 ? '세뇨 들려?' : '두 번째 문장', segmentId: segment, reason: 'commit' });
      segment += 1;
    } else if (cmd.type === 'finish') {
      emit({ type: 'done' });
      finish(0);
    }
  });

  const fakeVad = createFakeVad();
  const stt = new MacOsStt({
    platform: 'darwin',
    binary: '/fake/rubato-macos-stt',
    locale: 'ko-KR',
    keywords: ['세뇨', '루바토'],
    vad: fakeVad.vad,
    spawnImpl,
  });
  t.after(() => stt.close());

  const stream = stt.stream({ connOptions: { maxRetry: 0, retryIntervalMs: 0, timeoutMs: 2000 } });
  t.after(() => stream.close());

  const events = [];
  const done = (async () => {
    for await (const ev of stream) events.push(ev);
  })();

  // Push stereo 16 kHz frames; MacOsSpeechStream downmixes them to mono Int16 PCM.
  fakeVad.emit({ type: VADEventType.START_OF_SPEECH });
  for (let i = 0; i < 3; i++) {
    stream.pushFrame(new AudioFrame(new Int16Array(3200), MACOS_STT_SAMPLE_RATE, 2, 1600));
  }
  await new Promise(r => setTimeout(r, 30));
  stt._updateSessionKeyterms(['LiveKit']);
  fakeVad.emit({ type: VADEventType.END_OF_SPEECH });
  await new Promise(r => setTimeout(r, 30));

  // Explicit flush triggers another commit on the same helper process.
  stream.pushFrame(new AudioFrame(new Int16Array(1600), MACOS_STT_SAMPLE_RATE, 1, 1600));
  stream.flush();
  await new Promise(r => setTimeout(r, 30));
  stream.endInput();
  await done;

  assert.equal(spawns.length, 1);
  assert.equal(stt.model, 'macos:speech-analyzer');
  assert.ok(audioBytes > 0);
  const cmdTypes = spawns[0].received.map(c => c.type);
  assert.ok(cmdTypes.includes('hints'));
  assert.equal(cmdTypes.filter(type => type === 'commit').length, 2);
  assert.equal(cmdTypes.at(-1), 'finish');
  const lastHints = spawns[0].received.filter(c => c.type === 'hints').at(-1);
  assert.deepEqual(lastHints.terms, ['세뇨', '루바토', 'LiveKit']);

  assert.deepEqual(
    events.filter(e => e.type === lkStt.SpeechEventType.INTERIM_TRANSCRIPT).map(e => e.alternatives[0].text),
    ['세뇨 들려'],
  );
  assert.deepEqual(
    events.filter(e => e.type === lkStt.SpeechEventType.FINAL_TRANSCRIPT).map(e => e.alternatives[0].text),
    ['세뇨 들려?', '두 번째 문장'],
  );
  assert.ok(events.some(e => e.type === lkStt.SpeechEventType.START_OF_SPEECH));
  assert.ok(events.some(e => e.type === lkStt.SpeechEventType.END_OF_SPEECH));
});

test('MacOsStt fails without retry on non-retryable helper errors and supports batch recognize()', async t => {
  const failing = createFakeHelperSpawn((cmd, { emit, finish }) => {
    if (cmd.type === 'audio') {
      emit({ type: 'error', code: 'unsupported-locale', message: 'locale zz-ZZ unsupported', fatal: true });
      finish(1);
    }
  });
  const badStt = new MacOsStt({
    platform: 'darwin',
    binary: '/fake/rubato-macos-stt',
    locale: 'zz-ZZ',
    spawnImpl: failing.spawnImpl,
  });
  badStt.on('error', () => {});
  t.after(() => badStt.close());
  const badStream = badStt.stream({ connOptions: { maxRetry: 3, retryIntervalMs: 0, timeoutMs: 2000 } });
  badStream.pushFrame(new AudioFrame(new Int16Array(1600), 16000, 1, 1600));
  for await (const _ of badStream);
  assert.equal(failing.spawns.length, 1, 'non-retryable error must not retry');
  assert.match(String(badStream.terminalError?.message), /unsupported/);

  const batch = createFakeHelperSpawn((cmd, { emit, finish }) => {
    if (cmd.type === 'finish') {
      emit({ type: 'final', text: '로컬 전사 완료', segmentId: 1, reason: 'finish' });
      emit({ type: 'done' });
      finish(0);
    }
  });
  const okStt = new MacOsStt({
    platform: 'darwin',
    binary: '/fake/rubato-macos-stt',
    locale: 'ko-KR',
    spawnImpl: batch.spawnImpl,
  });
  t.after(() => okStt.close());
  const result = await okStt.recognize(new AudioFrame(new Int16Array(1600), 16000, 1, 1600));
  assert.equal(result.type, lkStt.SpeechEventType.FINAL_TRANSCRIPT);
  assert.equal(result.alternatives[0].text, '로컬 전사 완료');
});

test('transcriptionEngine selects macOS on-device STT without cloud keys or gateway, and rejects off-macOS', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'call-macos-stt-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const voiceDir = path.join(home, '.rubato');
  mkdirSync(voiceDir, { recursive: true });
  writeFileSync(path.join(voiceDir, 'voice.json'), JSON.stringify({ liveProvider: 'macos', languages: ['ko', 'en'] }));

  const fakeBin = path.join(home, 'rubato-macos-stt');
  writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n');
  chmodSync(fakeBin, 0o755);

  const env = { HOME: home, RUBATO_AI_GATEWAY_URL: 'off', RUBATO_MACOS_STT_BIN: fakeBin };
  assert.equal(readSttProvider(env), 'macos');
  assert.deepEqual(readVoiceLanguages(env), ['ko', 'en']);

  const selected = await transcriptionEngine(
    { keywords: ['세뇨'] },
    { env, macOsSttOptions: { platform: 'darwin' }, fetchImpl: () => { throw new Error('must not touch network'); } },
  );
  assert.equal(selected.id, `macos:${MACOS_STT_MODEL}`);
  assert.equal(selected.fallback, null);
  assert.equal(selected.stt.locale, 'ko-KR');
  assert.equal(selected.stt.binary, fakeBin);

  // RUBATO_CALL_STT_PROVIDER overrides voice.json for calls only.
  writeFileSync(path.join(voiceDir, 'voice.json'), JSON.stringify({ liveProvider: 'elevenlabs', languages: ['en'] }));
  const envOverride = await transcriptionEngine(
    { keywords: [] },
    { env: { ...env, RUBATO_CALL_STT_PROVIDER: 'macos' }, macOsSttOptions: { platform: 'darwin' } },
  );
  assert.equal(envOverride.id, `macos:${MACOS_STT_MODEL}`);
  assert.equal(envOverride.stt.locale, 'en-US');

  await assert.rejects(
    transcriptionEngine({ keywords: [] }, { env: { ...env, RUBATO_CALL_STT_PROVIDER: 'macos' }, macOsSttOptions: { platform: 'linux' } }),
    /only supported on macOS/,
  );
  await assert.rejects(
    transcriptionEngine(
      { keywords: [] },
      { env: { HOME: home, RUBATO_CALL_STT_PROVIDER: 'macos', PATH: '' }, macOsSttOptions: { platform: 'darwin', binary: null } },
    ),
    /helper binary not found/,
  );
});

test('macOS host builds official Swift helper cleanly and probes on-device availability', { skip: process.platform !== 'darwin' }, async t => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'macos-stt-build-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const out = path.join(scratch, 'rubato-macos-stt');
  const sdkHasSa = sdkSupportsSpeechAnalyzer();
  const built = buildMacOsSttHelper({ output: out });
  assert.equal(built.binary, out);
  assert.equal(built.speechAnalyzer, sdkHasSa);

  const versionOut = execFileSync(out, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
  assert.match(versionOut, new RegExp(`speech-analyzer=${sdkHasSa ? 'yes' : 'no'}`));

  const probe = await probeMacOsStt({ binary: out, locale: 'en-US' });
  assert.equal(probe.platform, 'darwin');
  assert.equal(probe.compiledSpeechAnalyzer, sdkHasSa);
  assert.equal(typeof probe.available, 'boolean');
  assert.ok(['notDetermined', 'authorized', 'denied', 'restricted'].includes(probe.authorizationStatus));
});
