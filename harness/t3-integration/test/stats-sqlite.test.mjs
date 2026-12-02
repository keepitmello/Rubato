import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { aggregateStats } from '../src/stats/aggregate.mjs';
import { scanAntigravitySessions } from '../src/stats/scan-sqlite.mjs';

function createFixtureDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY,
      workspace_root TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_provider_sessions (
      provider_session_id TEXT PRIMARY KEY,
      thread_id TEXT,
      provider TEXT NOT NULL,
      driver TEXT,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_runs (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_provider_turns (
      provider_turn_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
  `);

  db.prepare(`INSERT INTO projection_projects VALUES (?, ?)`).run('proj-1', '/Users/me/rubato-lab');

  // 1. Antigravity ACP thread (should be scanned)
  db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, NULL, ?)`).run(
    'thr-agy',
    'proj-1',
    'Fix stats for AGY',
    '2026-12-01T10:00:00.000Z',
    '2026-12-01T10:05:00.000Z',
    JSON.stringify({
      modelSelection: { model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'medium' }] },
    }),
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_provider_sessions VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    'ps-agy', 'thr-agy', 'agy-rubato-lead', 'antigravity', 'idle', '2026-12-01T10:05:00.000Z', '{}',
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?)`).run(
    'run-1',
    'thr-agy',
    JSON.stringify({
      id: 'run-1',
      rootNodeId: 'node-1',
      modelSelection: { model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }] },
    }),
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)`).run(
    'msg-1',
    'thr-agy',
    'user',
    '2026-12-01T10:00:05.000Z',
    JSON.stringify({ createdBy: 'user', runId: 'run-1', text: 'check AGY stats' }),
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'pt-1',
    'thr-agy',
    'node-1',
    1,
    'completed',
    '2026-12-01T10:00:06.000Z',
    '2026-12-01T10:01:06.000Z',
    JSON.stringify({
      turnTokenUsage: {
        inputTokens: 10000,
        cachedInputTokens: 8000,
        cacheCreationTokens: 0,
        outputTokens: 500,
        reasoningTokens: 100,
      },
    }),
  );

  // 2. Native rubato-pi thread (must NOT be scanned here so it is never double-counted with JSONL)
  db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, NULL, ?)`).run(
    'thr-pi',
    'proj-1',
    'Pi session',
    '2026-12-01T11:00:00.000Z',
    '2026-12-01T11:05:00.000Z',
    JSON.stringify({ modelSelection: { model: 'claude-sonnet-5-5' } }),
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_provider_sessions VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    'ps-pi', 'thr-pi', 'rubato', 'rubato-pi', 'idle', '2026-12-01T11:05:00.000Z', '{}',
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'pt-pi',
    'thr-pi',
    'node-pi',
    1,
    'completed',
    '2026-12-01T11:00:06.000Z',
    '2026-12-01T11:01:06.000Z',
    JSON.stringify({ turnTokenUsage: { inputTokens: 99999, cachedInputTokens: 0, outputTokens: 999 } }),
  );

  db.close();
}

test('scanAntigravitySessions aggregates AGY ACP models, non-double-counted cache tokens, effort, and excludes rubato-pi', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rb-stats-agy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'statev2.sqlite');
  createFixtureDb(dbPath);

  const sessions = scanAntigravitySessions(dbPath);
  assert.deepEqual(Object.keys(sessions), ['acp:thr-agy']);

  const agg = aggregateStats(sessions, [], { now: Date.parse('2026-12-02T00:00:00.000Z'), home: '/Users/me' });
  const all = agg.periods.all;
  assert.equal(all.sessions, 1);
  assert.equal(all.turns, 1);
  assert.equal(all.calls, 1);
  assert.equal(all.tokens.input, 2000);
  assert.equal(all.tokens.cacheRead, 8000);
  assert.equal(all.tokens.output, 500);
  assert.equal(all.levels.high, 1);
  assert.equal(all.models.length, 1);
  assert.equal(all.models[0].model, 'gemini-4-neon');
  assert.equal(all.projects[0].name, 'rubato-lab');
});

test('scanAntigravitySessions returns empty object when sqlite file is missing', () => {
  assert.deepEqual(scanAntigravitySessions('/nonexistent/statev2.sqlite'), {});
});

test('aggregateStats splits work intervals across hour boundaries into hourlyByDay', () => {
  const t0 = new Date('2026-12-01T14:30:00').getTime();
  const t1 = new Date('2026-12-01T15:20:00').getTime();
  const agg = aggregateStats(
    {
      s1: {
        v: 4,
        cwd: '/Users/me/project',
        title: 't',
        start: t0,
        end: t1,
        turns: [t0, t1],
        levels: ['high', 'high'],
        usage: {},
        agents: [],
        teams: [],
        minds: {},
        costs: {},
        outages: {},
        runs: {},
        firstText: 'hi',
        work: [[t0, t1]],
      },
    },
    [],
    { now: t1 + 1000, home: '/Users/me' },
  );
  const buckets = agg.periods.all.hourlyByDay['2026-12-01'];
  assert.ok(Array.isArray(buckets) && buckets.length === 24);
  assert.deepEqual(buckets[14], [1800, 1]); // 14:30~15:00 = 30m (1800s), 1 message
  assert.deepEqual(buckets[15], [1200, 1]); // 15:00~15:20 = 20m (1200s), 1 message
  assert.deepEqual(buckets[16], [0, 0]);
});

test('aggregateStats shifts week window cleanly when week offset is given', () => {
  const oldDay = new Date('2026-11-20T10:00:00').getTime();
  const recentDay = new Date('2026-12-01T10:00:00').getTime();
  const now = new Date('2026-12-02T12:00:00').getTime();
  const mk = (at) => ({
    v: 4, cwd: '/Users/me/project', title: 't', start: at, end: at + 60_000,
    turns: [at], levels: ['medium'], usage: {}, agents: [], teams: [],
    minds: {}, costs: {}, outages: {}, runs: {}, firstText: 'hi', work: [[at, at + 60_000]],
  });
  const current = aggregateStats({ a: mk(oldDay), b: mk(recentDay) }, [], { now, home: '/Users/me' });
  assert.equal(current.periods.week.turns, 1);
  assert.equal(current.periods.week.startDay, '2026-11-26');
  assert.equal(current.periods.week.endDay, '2026-12-02');

  const prev = aggregateStats({ a: mk(oldDay), b: mk(recentDay) }, [], { now, home: '/Users/me', offsets: { week: 1 } });
  assert.equal(prev.periods.week.turns, 1);
  assert.equal(prev.periods.week.startDay, '2026-11-19');
  assert.equal(prev.periods.week.endDay, '2026-11-25');
});
