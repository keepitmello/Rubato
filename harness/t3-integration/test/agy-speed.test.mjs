import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgySpeedTracker, parseAgyModelEffort, readAgyThreadSpeed } from '../src/agy-speed.mjs';
import { createSessionStateService } from '../src/session-state.mjs';
import { summarizeSpeedSamples } from '../src/stats/scan.mjs';
import * as speedIndex from '../../rubato-pi/src/speed-index.mjs';
import { createSpeedIndexStore } from '../../rubato-pi/src/speed-index-store.mjs';

test('parseAgyModelEffort splits trailing effort suffix from model id', () => {
  assert.deepEqual(parseAgyModelEffort('gemini-4-neon-high'), { model: 'gemini-4-neon', effort: 'high' });
  assert.deepEqual(parseAgyModelEffort('gemini-4-neon-low'), { model: 'gemini-4-neon', effort: 'low' });
  assert.deepEqual(parseAgyModelEffort('gemini-4-neon', 'medium'), { model: 'gemini-4-neon', effort: 'medium' });
  assert.deepEqual(parseAgyModelEffort('gemini-4-neon'), { model: 'gemini-4-neon', effort: 'unknown' });
});

test('createAgySpeedTracker skips cold turn 1, excludes tool execution time, and publishes thread speed', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rb-agy-speed-'));
  try {
    let clock = 1000;
    const recorded = [];
    const store = {
      record(sample) { recorded.push(sample); },
      getCachedScore() { return { status: 'ready', score: 124.6 }; },
    };
    const tracker = createAgySpeedTracker({ store, stateDir: dir, now: () => clock });

    tracker.fromClient({ id: 1, method: 'session/new', params: {} });
    tracker.fromAgent({ id: 1, result: { sessionId: 's1', models: { currentModelId: 'gemini-4-neon-high' } } });

    // Turn 1 (cold cache) is skipped
    tracker.fromClient({ id: 2, method: 'session/prompt', params: { sessionId: 's1', _meta: { rubato: { backgroundOrigin: { threadId: 't-agy-1' } } } } });
    clock += 3000;
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: 20_000, size: 1_048_576 } } });
    tracker.fromAgent({ id: 2, result: { stopReason: 'end_turn' } });
    assert.equal(recorded.length, 0);
    assert.equal(readAgyThreadSpeed(dir, 't-agy-1'), null);

    // Turn 2 with a tool call: 1500ms LLM -> 5000ms tool (excluded) -> 2000ms LLM
    tracker.fromClient({ id: 3, method: 'session/prompt', params: { sessionId: 's1', _meta: { rubato: { backgroundOrigin: { threadId: 't-agy-1' } } } } });
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'a'.repeat(400) } } } });
    clock += 1500;
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 'c1' } } });
    clock += 5000;
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' } } });
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'b'.repeat(800) } } } });
    clock += 2000;
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: 45_000, size: 1_048_576 } } });
    const score = tracker.fromAgent({ id: 3, result: { stopReason: 'end_turn' } });

    assert.equal(score, 125);
    assert.equal(recorded.length, 2);
    assert.deepEqual(recorded.map(r => r.clientDurationMs), [1500, 2000]);
    assert.deepEqual(recorded.map(r => r.outputTokens), [100, 200]);
    assert.equal(recorded[0].provider, 'agy-acp');
    assert.equal(recorded[0].model, 'gemini-4-neon');
    assert.equal(recorded[0].effort, 'high');
    assert.equal(recorded[0].fullInputTokens, 45_000);
    assert.equal(recorded[0].streamKind, 'main');
    assert.equal(readAgyThreadSpeed(dir, 't-agy-1'), 125);

    // Recorded sample is scoreable and picked up directly by the stats page scanner
    const fullSample = {
      schemaVersion: speedIndex.SPEED_INDEX_SCHEMA_VERSION,
      epoch: speedIndex.SPEED_INDEX_EPOCH,
      at: '2026-12-02T09:00:00.000Z',
      networkStatus: 'unknown',
      networkSource: 'undeclared',
      ...recorded[0],
    };
    assert.equal(speedIndex.isScoreableSample(fullSample), true);
    const statsRows = summarizeSpeedSamples([JSON.stringify(fullSample)], speedIndex);
    assert.equal(statsRows.length, 1);
    assert.equal(statsRows[0][1], 'gemini-4-neon');
    assert.ok(statsRows[0][2] > 0);

    // Session state service surfaces agy-acp speed when bridge has no Pi session for the thread
    const service = createSessionStateService({ bridge: () => ({ sessionState: () => null }), agySpeedDir: dir });
    assert.deepEqual(service.read('t-agy-1'), { speedIndex: 125, agents: [], teams: [], cache: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createAgySpeedTracker reads thought_level config option and persists samples with real SpeedIndexStore', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rb-agy-speed-real-'));
  const agentDir = path.join(dir, 'agent');
  const stateDir = path.join(dir, 'state');
  let clock = 1_796_500_000_000;
  const store = createSpeedIndexStore({ agentDir, now: () => clock, autostartProbes: false, probesEnabled: false });
  try {
    const tracker = createAgySpeedTracker({ store, stateDir, now: () => clock });
    tracker.fromClient({ id: 1, method: 'session/new', params: {} });
    tracker.fromAgent({
      id: 1,
      result: {
        sessionId: 's-real',
        configOptions: [
          { id: 'model', currentValue: 'gemini-4-neon' },
          { id: 'thought_level', category: 'thought_level', currentValue: 'high' },
        ],
      },
    });

    // Cold turn 1 skipped
    tracker.fromClient({ id: 2, method: 'session/prompt', params: { sessionId: 's-real', _meta: { rubato: { backgroundOrigin: { threadId: 't-real' } } } } });
    clock += 1000;
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's-real', update: { sessionUpdate: 'usage_update', used: 20_000, size: 1_048_576 } } });
    tracker.fromAgent({ id: 2, result: { stopReason: 'end_turn' } });

    // Warm turn 2 records into real store and activates identity
    tracker.fromClient({ id: 3, method: 'session/prompt', params: { sessionId: 's-real', _meta: { rubato: { backgroundOrigin: { threadId: 't-real' } } } } });
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's-real', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(1200) } } } });
    clock += 2000;
    tracker.fromAgent({ method: 'session/update', params: { sessionId: 's-real', update: { sessionUpdate: 'usage_update', used: 35_000, size: 1_048_576 } } });
    tracker.fromAgent({ id: 3, result: { stopReason: 'end_turn' } });

    assert.equal(store.persistDisabled, false);
    assert.deepEqual(store.activeIdentity(), {
      provider: 'agy-acp',
      model: 'gemini-4-neon',
      effort: 'high',
      effortSource: 'agy-acp',
    });
    const groupSamples = [...store.sessionGroups.values()].flat();
    assert.equal(groupSamples.length, 1);
    assert.equal(groupSamples[0].effort, 'high');
  } finally {
    store.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
