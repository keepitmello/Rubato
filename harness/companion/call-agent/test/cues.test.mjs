import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CALL_HANDOFF_TOOLS, createCompanionCall } from '../../../pi-runtime/features/companion-home/call.mjs';
import { createBridge } from '../bridge.mjs';
import { CUE_SAMPLE_RATE, FIRST_PULSE_MS, PULSE_EVERY_MS, createCues, cuePcm } from '../cues.mjs';

// A fake clock: `at(ms)` moves time and ticks the cue timer every 250 ms on the way.
function clocked() {
  let time = 0;
  const played = [];
  const cues = createCues({ play: kind => played.push([time, kind]), now: () => time });
  const at = ms => { while (time < ms) { time = Math.min(ms, time + 250); cues.tick(); } };
  return { cues, played, at };
}

test('a heard turn gets one note, and a silent wait pulses strong-soft-soft at 3.5 s and then every 4 s until the companion speaks', () => {
  const { cues, played, at } = clocked();
  cues.heard();
  at(FIRST_PULSE_MS + PULSE_EVERY_MS * 3 + 100);
  cues.companion(true);
  at(20_000);
  assert.deepEqual(played, [[0, 'heard'], [FIRST_PULSE_MS, 'pulse'], [FIRST_PULSE_MS + PULSE_EVERY_MS, 'pulse-soft'],
    [FIRST_PULSE_MS + PULSE_EVERY_MS * 2, 'pulse-soft'], [FIRST_PULSE_MS + PULSE_EVERY_MS * 3, 'pulse']]);
});

test('a quick answer hears only the first note, and nothing ever plays over either voice', () => {
  const { cues, played, at } = clocked();
  cues.heard();
  at(3_000); cues.companion(true);
  at(9_000); cues.companion(false); cues.turnEnded();
  at(20_000);
  assert.deepEqual(played.map(([, kind]) => kind), ['heard']);

  const talking = clocked();
  talking.cues.person(true);
  talking.cues.heard();
  talking.cues.work(true);
  talking.at(10_000);
  assert.deepEqual(talking.played, []);
});

test('while the companion keeps working after it spoke, the pulse counts from the end of its words', () => {
  const { cues, played, at } = clocked();
  cues.heard(); cues.work(true);
  at(1_000); cues.companion(true);
  at(4_000); cues.companion(false); cues.turnEnded();
  at(4_000 + FIRST_PULSE_MS + PULSE_EVERY_MS + 100);
  cues.work(false);
  at(30_000);
  assert.deepEqual(played, [[0, 'heard'], [4_000 + FIRST_PULSE_MS, 'pulse'], [4_000 + FIRST_PULSE_MS + PULSE_EVERY_MS, 'pulse-soft']]);
});

test('the pattern starts over from strong after the companion speaks', () => {
  const { cues, played, at } = clocked();
  cues.work(true);
  at(FIRST_PULSE_MS + PULSE_EVERY_MS + 100);
  cues.companion(true); cues.companion(false);
  const back = FIRST_PULSE_MS + PULSE_EVERY_MS + 100;
  at(back + FIRST_PULSE_MS + 100);
  assert.deepEqual(played.map(([, kind]) => kind), ['pulse', 'pulse-soft', 'pulse']);
});

test('a handoff waits for the companion to stop talking, and a passed turn leaves the line quiet', () => {
  const { cues, played, at } = clocked();
  cues.companion(true);
  cues.handoff();
  at(2_000);
  assert.deepEqual(played, []);
  cues.companion(false);
  at(2_250);
  assert.deepEqual(played, [[2_250, 'handoff']]);

  const passed = clocked();
  passed.cues.heard(); passed.cues.turnEnded();
  passed.at(20_000);
  assert.deepEqual(passed.played.map(([, kind]) => kind), ['heard']);
});

// The pitch of a stretch of PCM, from its upward zero crossings.
function pitch(pcm, from, to) {
  let crossings = 0;
  for (let i = Math.max(1, from); i < to; i++) if (pcm[i - 1] < 0 && pcm[i] >= 0) crossings++;
  return crossings / ((to - from) / CUE_SAMPLE_RATE);
}

test('the cues are short, quiet, low tones: one note for heard, one note for pulse, three falling for handoff', () => {
  const at = seconds => Math.round(seconds * CUE_SAMPLE_RATE);
  const heard = cuePcm('heard'), pulse = cuePcm('pulse'), handoff = cuePcm('handoff');
  for (const pcm of [heard, pulse, handoff]) {
    assert.ok(pcm.length / CUE_SAMPLE_RATE < 0.6);
    assert.ok(Math.max(...pcm.map(Math.abs)) <= 0.25 * 32767);
  }
  assert.ok(Math.abs(pitch(heard, 0, at(0.1)) - 330) < 15);
  assert.ok(Math.abs(pitch(pulse, 0, at(0.12)) - 294) < 15);
  const soft = cuePcm('pulse-soft'), top = pcm => Math.max(...pcm.map(Math.abs));
  assert.equal(soft.length, pulse.length);
  assert.ok(Math.abs(top(soft) / top(pulse) - 0.6) < 0.01);
  assert.ok(Math.abs(pitch(soft, 0, at(0.12)) - 294) < 15);
  const falling = [pitch(handoff, 0, at(0.09)), pitch(handoff, at(0.1), at(0.19)), pitch(handoff, at(0.2), at(0.35))];
  assert.ok(falling[0] > falling[1] && falling[1] > falling[2] && falling[2] < 300, String(falling));
  assert.throws(() => cuePcm('chime'), /unknown call cue/);
});

test('the companion bridge tells an open call when its companion works, rests and hands work off', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'call-cues-'));
  const env = { HOME: home, RUBATO_COMPANION_HOME: home, RUBATO_PI_ROLE: 'companion', RUBATO_COMPANION_ID: 'other' };
  const handlers = new Map();
  const ctx = { sessionManager: { getSessionId: () => 'native' }, model: { id: 'fake' }, isIdle: () => true, ui: { notify() {} } };
  const emit = (name, data = {}) => { for (const handler of handlers.get(name) ?? []) handler(data, ctx); };
  const pi = { on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); }, registerTool() {},
    sendMessage() {}, sendUserMessage() {} };
  const companion = createCompanionCall(pi, { env, config: { enabled: true, host: '127.0.0.1', port: 0 } });
  await companion.start(ctx);
  t.after(async () => { await companion.close(); rmSync(home, { recursive: true, force: true }); });

  const events = [];
  const call = await createBridge({ url: `http://127.0.0.1:${companion.address().port}` })
    .open('room-cues', { onEvent: event => { if (event.t !== 'heartbeat') events.push(event); } });
  assert.equal(call.health.busy, false);
  emit('agent_start');
  emit('tool_execution_end', { toolName: 'bash', toolCallId: 'a' });
  emit('tool_execution_end', { toolName: 'browser_agent', toolCallId: 'b', isError: true });
  emit('tool_execution_end', { toolName: 'session_create', toolCallId: 'c' });
  emit('agent_settled');
  await new Promise(resolve => setTimeout(resolve, 50));
  await call.end();
  assert.deepEqual(events, [{ t: 'work', busy: true }, { t: 'handoff', tool: 'session_create' }, { t: 'work', busy: false }]);
  assert.ok(CALL_HANDOFF_TOOLS.includes('browser_agent'));
  assert.ok(CALL_HANDOFF_TOOLS.includes('computer_use'));
});
