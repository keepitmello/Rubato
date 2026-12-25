import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, COMPANION_TITLE, PIECES, defaultPiecePath, basePiecePath, companionPaths, personalPiecePath, readPersonaReviewRequest,
  readState, readUpdatesState, requestPersonaReview, seedPromptPieces, writeSettings, writeState } from '../companion.mjs';
import { RECALL_DELAY_MS, SLEEP_CONTEXT_TOKENS, SLEEP_TEXT, boundaryReader, changedDefaultsText, heartbeatText, inQuietHours, inboxWakeMessageId, locationLine, readUserLocation, localIso, timeLabel, lastUserMessageAt, localDate, nextBeatTime, requestedReviewText, sleepText, startControlTower } from '../control-tower.mjs';
import { SOURCE as NOTES_WINDOW_SOURCE } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { CAPABILITY_LEASE_MS, capabilityActive, renewCapability, clearCapability, noteCompanionActivity, readWakeWish, setWakeWish } from '../home.mjs';
import { DREAM_STALE_MS, recordComponentHealth } from '../health.mjs';
import { settlementRow, recordDelivery, recordUserMessage } from '../presentations.mjs';
import { createCompanionService } from '../../t3-integration/src/companion/service.mjs';
import { inboxWakePath, openInbox } from '../inbox.mjs';

const defaultsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'prompts', 'companion');
/** A control tower whose default pieces are the ones in this repository, not whatever this Mac has. */
const startTower = (options) => startControlTower({ defaultsDir, ...options });

/** Rubato's defaults, copied so a test can change one the way an update would. */
function defaultsCopy(t, edits = {}) {
  // Laid out as shipped: all companion pieces live in companion/.
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-companion-defaults-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'companion');
  mkdirSync(dir);
  for (const { id } of PIECES) copyFileSync(defaultPiecePath(defaultsDir, id), defaultPiecePath(dir, id));
  for (const [id, text] of Object.entries(edits)) writeFileSync(path.join(dir, `${id}.pi.md`), text);
  return dir;
}

function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-companion-control-tower-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { RUBATO_COMPANION_HOME: path.join(dir, 'home') };
}

/** An engine with sessions and attachments, seen through session clients. */
function fakeEngine() {
  const sessions = new Map();
  const engine = { sessions, created: [], clients: 0, contextTokens: null, sessionFile: undefined,
    attached(id) { return sessions.get(id)?.attachments ?? 0; },
    crash(id) { const row = sessions.get(id); row.status = 'stored'; row.runtimeId = null; row.attachments = 0; },
  };
  engine.connect = async () => {
    engine.clients++;
    let attachedTo;
    return {
      async list() { return [...sessions.values()].map(({ attachments: _a, ...row }) => ({ ...row })); },
      async create(options) {
        const sessionId = `s${sessions.size + 1}`;
        engine.created.push(options);
        sessions.set(sessionId, { sessionId, status: 'stored', runtimeId: null, attachments: 0,
          companion: true, companionId: options.companionId ?? 'segno' });
        return { sessionId };
      },
      async attach(id) {
        const row = sessions.get(id);
        if (!row) throw new Error('unknown session');
        Object.assign(row, { status: 'idle', runtimeId: `r-${id}` });
        row.attachments++;
        attachedTo = id;
      },
      async command(command) {
        if (!attachedTo) throw new Error('No session is attached');
        if (command.type === 'get_state') return engine.state ?? { model: engine.model ?? { provider: 'anthropic', id: 'claude-test' } };
        if (command.type !== 'get_session_stats') throw new Error(`unexpected command ${command.type}`);
        return { sessionId: attachedTo, sessionFile: engine.sessionFile, contextUsage: { tokens: engine.contextTokens, contextWindow: 1_000_000 } };
      },
      async close() {
        const row = attachedTo && sessions.get(attachedTo);
        if (row && row.attachments > 0) row.attachments--;
        attachedTo = undefined;
      },
    };
  };
  /** A companion conversation that already exists and was already woken: the control tower attaches to it. */
  engine.existing = (env) => {
    const sessionId = 'segno-1';
    // Already loaded, as after the control tower's first start: no resume line is owed.
    sessions.set(sessionId, { sessionId, status: 'idle', runtimeId: `r-${sessionId}`, attachments: 0, companion: true, companionId: 'segno' });
    writeState({ sessionId, woke: { boundary: null }, runtimeId: `r-${sessionId}` }, env);
    return sessionId;
  };
  return engine;
}

test('first enable holds the wake until Pi has a usable model, without losing the attachment', async t => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  const engine = fakeEngine();
  engine.state = {};
  const sent = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000,
    notify: async (_id, _text, kind) => sent.push(kind) });
  t.after(() => tower.close());
  await tower.ready;
  settlementRow(env, { event: 'open' });
  engine.state = { model: { provider: 'unknown', id: 'unknown' } };
  await tower.poke();
  engine.state = { model: { provider: 'native', id: 'fallback' }, companionModelError: 'cannot restore' };
  await tower.poke();
  assert.deepEqual(sent, []);
  assert.equal(readState(env).woke.pending, 'fresh');
  engine.state = { model: { provider: 'rubato-companion-acp', id: 'gemini-test' } };
  await tower.poke();
  assert.deepEqual(sent, ['wake']);
  assert.equal(engine.clients, 1);
});

test('turned off, the control tower creates and holds nothing', async (t) => {
  const env = sandbox(t);
  const engine = fakeEngine();
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(engine.clients, 0);
  assert.equal(engine.sessions.size, 0);
});

test('turned on, the control tower creates the companion in its home once and keeps it attached', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  const engine = fakeEngine();
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.deepEqual(engine.created, [{ cwd: companionPaths(env).home, title: COMPANION_TITLE, titleLocked: true, companion: true }]);
  const { sessionId } = readState(env);
  assert.equal(tower.sessionId, sessionId);
  assert.equal(engine.attached(sessionId), 1);
  await tower.poke();
  assert.equal(engine.created.length, 1, 'a known companion is not created again');
  assert.equal(engine.attached(sessionId), 1, 'and is not attached twice');
});

test('the control tower reads the engine directory from its subscription, not by asking for the list each poll', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  const engine = fakeEngine();
  const sessionId = engine.existing(env);
  let lists = 0;
  let listeners = [];
  const connect = engine.connect;
  engine.connect = async () => {
    const client = await connect();
    const list = client.list;
    client.list = async () => { lists++; return list(); };
    client.subscribeDirectory = async (listener) => {
      listeners.push(listener);
      listener({ sessions: await list() });
      return async () => { listeners = listeners.filter((item) => item !== listener); };
    };
    return client;
  };
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(engine.attached(sessionId), 1);
  const afterAttach = lists;
  for (let i = 0; i < 5; i++) await tower.poke();
  assert.equal(lists, afterAttach, 'polls ask the engine for nothing');
  assert.equal(engine.attached(sessionId), 1);
  // The runtime ended; the delivered directory says so and the control tower attaches again.
  engine.crash(sessionId);
  for (const listener of listeners) listener({ sessions: [...engine.sessions.values()].map(({ attachments: _a, ...row }) => ({ ...row })) });
  await tower.poke();
  assert.equal(engine.attached(sessionId), 1);
  assert.equal(engine.created.length, 0);
});

test('a saved conversation missing from the delivered directory is looked up in the files before another is made', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  const engine = fakeEngine();
  const sessionId = engine.existing(env);
  const connect = engine.connect;
  engine.connect = async () => {
    const client = await connect();
    client.subscribeDirectory = async (listener) => { listener({ sessions: [] }); return async () => {}; };
    return client;
  };
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(engine.created.length, 0);
  assert.equal(engine.attached(sessionId), 1);
});

test('a saved conversation still on disk is never replaced, even when the engine list misses it', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  const engine = fakeEngine();
  writeState({ sessionId: 'roo-old', woke: { boundary: null } }, env);
  let onDisk = true;
  const errors = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, sessionExists: async (id) => onDisk && id === 'roo-old',
    onError: (error) => errors.push(String(error?.message ?? error)) });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.equal(engine.created.length, 0, 'no second conversation while the first is on disk');
  assert.equal(readState(env).sessionId, 'roo-old');
  assert.match(errors[0], /roo-old is on disk but not in the engine's list \(0 rows\)/);
  onDisk = false;
  await tower.poke();
  assert.equal(engine.created.length, 1, 'a conversation that is really gone is made again');
});

test('the control tower comes back to the same conversation, and re-attaches when its runtime ended', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  const engine = fakeEngine();
  engine.sessions.set('segno', { sessionId: 'segno', companion: true, status: 'stored', runtimeId: null, attachments: 0 });
  writeState({ sessionId: 'segno' }, env);
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(engine.created.length, 0);
  assert.equal(engine.attached('segno'), 1);
  engine.crash('segno');
  await tower.poke();
  assert.equal(engine.attached('segno'), 1);
  assert.equal(engine.sessions.get('segno').status, 'idle');
});

test('a recorded conversation the engine no longer has is replaced by a new one', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  writeState({ sessionId: 'gone' }, env);
  const engine = fakeEngine();
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(engine.created.length, 1);
  assert.notEqual(readState(env).sessionId, 'gone');
});

test('turning the companion off releases it, and closing the control tower does too', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  const engine = fakeEngine();
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  await tower.ready;
  const { sessionId } = readState(env);
  writeSettings({ enabled: false }, env);
  await tower.poke();
  assert.equal(engine.attached(sessionId), 0);
  assert.equal(tower.sessionId, undefined);
  writeSettings({ enabled: true }, env);
  await tower.poke();
  assert.equal(engine.attached(sessionId), 1);
  await tower.close();
  assert.equal(engine.attached(sessionId), 0);
});

test('an engine error is reported and the next poll tries again', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  const engine = fakeEngine();
  let fail = true;
  const errors = [];
  const connect = async () => { if (fail) throw new Error('engine is starting'); return engine.connect(); };
  const tower = startTower({ connect, env, pollMs: 60_000, onError: (error) => errors.push(error.message) });
  t.after(() => tower.close());
  await tower.ready;
  assert.deepEqual(errors, ['engine is starting']);
  fail = false;
  await tower.poke();
  assert.equal(engine.attached(readState(env).sessionId), 1);
});

test('the heartbeat wakes the companion on its interval, waits while it is busy, and stops when switched off', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: true, everyMinutes: 30, jitterMinutes: 0, quietHours: { enabled: false } }, greetings: { enabled: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  let at = new Date(2026, 9, 20, 12, 0).getTime();
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, now: () => at,
    notify: async (sessionId, text, what) => { notices.push({ sessionId, text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  const { sessionId } = readState(env);
  at += 29 * 60_000;
  await tower.poke();
  assert.deepEqual(notices, []);
  at += 60_000;
  engine.sessions.get(sessionId).status = 'running';
  await tower.poke();
  assert.deepEqual(notices, [], 'a busy companion is not interrupted');
  engine.sessions.get(sessionId).status = 'idle';
  await tower.poke();
  assert.deepEqual(notices, [{ sessionId, text: heartbeatText({ tick: 1, at, action: 'own_time' }), what: 'heartbeat' }]);
  at += 30 * 60_000;
  writeSettings({ heartbeat: { enabled: false } }, env);
  await tower.poke();
  assert.equal(notices.length, 1);
});

test("the control tower keeps the panel beside Segno's chat current from the engine's list", async (t) => {
  const { followingStore, readPanel } = await import('../companion.mjs');
  const env = sandbox(t);
  const engine = fakeEngine();
  engine.sessions.set('lead', { sessionId: 'lead', title: 'Login timeout', cwd: '/w/demo-site', status: 'running', runtimeId: 'r-lead', attachments: 1 });
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  followingStore(env).save({ lead: { companionId: 'x', base: { final: null, waiting: false, ui: [] }, since: 1000 } });
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.deepEqual(readPanel(env).leads, [{ sessionId: 'lead', title: 'Login timeout', cwd: '/w/demo-site', summary: '', state: 'running', since: 1000 }]);
  const store = followingStore(env);
  const records = store.load();
  records.lead.summary = '배포해도 될까?';
  store.save(records);
  engine.sessions.get('lead').status = 'waiting';
  await tower.poke();
  assert.equal(readPanel(env).leads[0].state, 'asked');
  assert.equal(readPanel(env).leads[0].summary, '배포해도 될까?');
  store.finished({ sessionId: 'lead', outcome: 'completed', summary: '로그인 오류를 고쳤어.' });
  store.save({});
  await tower.poke();
  assert.equal(readPanel(env).finished[0].summary, '로그인 오류를 고쳤어.');
});

test('an existing home with an empty prompt folder is seeded when the control tower starts', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  writeState({ sessionId: 'segno' }, env);
  const engine = fakeEngine();
  engine.sessions.set('segno', { sessionId: 'segno', companion: true, status: 'stored', runtimeId: null, attachments: 0 });
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(engine.created.length, 0, 'the home already had its conversation');
  for (const id of ['preamble', 'soul', 'identity', 'user']) assert.ok(existsSync(personalPiecePath(env, id)), id);
  assert.equal(existsSync(personalPiecePath(env, 'companion')), false);
  assert.equal(existsSync(personalPiecePath(env, 'tools')), false);
});

test('the control tower leaves a prompt piece the person already has exactly as it is', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  writeState({ sessionId: 'segno' }, env);
  mkdirSync(companionPaths(env).prompt, { recursive: true });
  writeFileSync(personalPiecePath(env, 'soul'), 'my own soul\n');
  const engine = fakeEngine();
  engine.sessions.set('segno', { sessionId: 'segno', companion: true, status: 'stored', runtimeId: null, attachments: 0 });
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000 });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(readFileSync(personalPiecePath(env, 'soul'), 'utf8'), 'my own soul\n');
  assert.ok(existsSync(personalPiecePath(env, 'preamble')), 'the pieces they have not touched are copied');
});

// ── sleep ─────────────────────────────────────────────────────────────────────────────────

const HOUR = 60 * 60_000;
const at = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
const userMessage = (time) => ({ type: 'message', timestamp: new Date(time).toISOString(), message: { role: 'user', content: 'hi', timestamp: time } });
const assistantMessage = (time) => ({ type: 'message', timestamp: new Date(time).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], timestamp: time } });
const sessionMessage = (time, details) => ({ type: 'custom_message', customType: 'rubato-session-message', display: details.kind !== 'wake',
  content: details.text ?? '', details, timestamp: new Date(time).toISOString() });
const telegram = (time, isUser) => sessionMessage(time, { v: 1, kind: 'channel', from: { channel: 'telegram', chatId: '7', isUser, ...(isUser ? {} : { name: 'Mina' }) }, text: 'hello' });
const wake = (time, what) => sessionMessage(time, { v: 1, kind: 'wake', what, from: { sessionId: 'rubato', title: 'Rubato', cwd: '' }, text: 'tick' });
const leadEnded = (time) => sessionMessage(time, { v: 1, kind: 'notice', from: { sessionId: 'lead-1', title: 'Login bug', cwd: '/w' }, text: 'Finished its turn.' });

/** A long conversation: Segno's context is `tokens` long and its session file holds `entries`. */
async function night(t, { tokens = 600_000, entries = [], start, sleepCheckMs = 0, setup } = {}) {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  engine.contextTokens = tokens;
  engine.sessionFile = path.join(path.dirname(env.RUBATO_COMPANION_HOME), 'segno.jsonl');
  const write = (list) => writeFileSync(engine.sessionFile, [{ type: 'session', id: 'segno' }, ...list].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  write(entries);
  // What holds before the control tower's first look (it checks once as it starts).
  await setup?.({ env, engine });
  const clock = { at: start };
  const notices = [];
  const errors = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, now: () => clock.at, sleepCheckMs,
    onError: (error) => errors.push(error), notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  const poke = async (time) => { clock.at = time; await tower.poke(); };
  t.after(() => assert.deepEqual(errors, []));
  return { env, engine, tower, notices, poke, write, sleeps: () => notices.filter((notice) => notice.what === 'sleep').length };
}

/** A lead Segno follows, as the engine lists it (`status`) and as the follower records it (`ended`). */
async function followLead({ env, engine }, { status = 'running', ended = false } = {}) {
  const { followingStore } = await import('../companion.mjs');
  engine.sessions.set('lead', { sessionId: 'lead', title: 'Login bug', cwd: '/w', status, runtimeId: 'r-lead', attachments: 1 });
  followingStore(env).save({ lead: { companionId: 'segno-1', base: { final: null, waiting: false, ui: [] }, since: 1000, ...(ended ? { ended: true } : {}) } });
}

const compaction = (id, time) => ({ type: 'compaction', id, timestamp: new Date(time).toISOString(), summary: 'earlier', tokensBefore: 600_000 });

test('sleep: a long context puts Segno to sleep at any hour, even right after the user wrote, as a wake', async (t) => {
  const n = await night(t, { start: at(21, 14, 59), entries: [userMessage(at(21, 14, 58)), assistantMessage(at(21, 14, 59))] });
  noteCompanionActivity({ now: at(21, 14, 59), env: n.env });
  await n.poke(at(21, 15));
  assert.deepEqual(n.notices, [{ text: sleepText(defaultsDir, n.env), what: 'sleep' }]);
  assert.equal(n.notices[0].text, readFileSync(path.join(defaultsDir, 'sleep.pi.md'), 'utf8').trim());
  assert.equal(readState(n.env).sleptIn, null, 'slept in the window that has had no boundary yet');
});

test('sleepText: product companions read sleep.pi.md; private registered homes use promptFiles.sleep or path-free SLEEP_TEXT', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-sleep-text-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const custom = path.join(dir, 'sleep.md');
  writeFileSync(custom, 'CUSTOM_ROO_SLEEP');
  const defaultSleep = readFileSync(path.join(defaultsDir, 'sleep.pi.md'), 'utf8').trim();
  assert.equal(sleepText(defaultsDir, {}), defaultSleep);
  for (const text of [sleepText(defaultsDir, {}), SLEEP_TEXT]) {
    assert.ok(text.includes(`${SLEEP_CONTEXT_TOKENS.toLocaleString('en-US')} tokens`));
  }
  assert.equal(sleepText(defaultsDir, { RUBATO_COMPANION_ID: 'nova', RUBATO_COMPANION_MADE_IN_APP: '1' }), defaultSleep);
  assert.equal(sleepText(defaultsDir, { RUBATO_COMPANION_ID: 'roo' }), SLEEP_TEXT);
  assert.equal(sleepText(defaultsDir, { RUBATO_COMPANION_ID: 'roo', RUBATO_COMPANION_PROMPT_FILES: JSON.stringify({ sleep: custom }) }), 'CUSTOM_ROO_SLEEP');
});

test('an active call suppresses the control tower rhythm, but a crashed call expires and cannot hold it awake', async t => {
  const start = at(21, 1);
  const n = await night(t, { tokens: null, entries: [userMessage(at(20, 22))], start: start - 1 });
  renewCapability('call', 'new-connection', { now: start, env: n.env });
  clearCapability('call', 'old-connection', n.env);
  n.engine.contextTokens = 600_000;
  assert.equal(capabilityActive('call', { now: start, env: n.env }), true);
  await n.poke(start);
  assert.equal(n.sleeps(), 0);
  await n.poke(start + CAPABILITY_LEASE_MS);
  assert.equal(n.sleeps(), 1);
});

test('sleep: once per window; a compaction or a new window opens the next', async (t) => {
  const n = await night(t, { start: at(21, 10) });
  await n.poke(at(21, 10, 1));
  await n.poke(at(21, 13));
  await n.poke(at(22, 3));
  assert.equal(n.sleeps(), 1, 'Segno stayed in the window: it is not woken to sleep again');
  n.write([compaction('c1', at(22, 3, 1))]);
  await n.poke(at(22, 3, 2));
  assert.equal(n.notices.at(-1).what, 'wake', 'the compaction is woken for first');
  await n.poke(at(22, 3, 3));
  assert.equal(n.sleeps(), 2, 'still long after the compaction: the new window sleeps once too');
  assert.equal(readState(n.env).sleptIn, 'c1');
});

test('sleep: once per window holds across a control tower restart (the window is stored)', async (t) => {
  const n = await night(t, { start: at(21, 10) });
  await n.poke(at(21, 10, 1));
  await n.tower.close();
  const again = [];
  const tower = startTower({ connect: n.engine.connect, env: n.env, pollMs: 60_000, now: () => at(21, 12), sleepCheckMs: 0,
    notify: async (_sessionId, text, what) => { again.push(what); } });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.deepEqual(again, []);
});

test('cold return: a new notes window waits for the user turn before the usual single wake and recall', async (t) => {
  const start = at(21, 10);
  const n = await night(t, { tokens: null, start });
  const row = n.engine.sessions.get(readState(n.env).sessionId);
  row.status = 'running';
  const boundary = { ...compaction('return', start), details: { source: NOTES_WINDOW_SOURCE, reason: 'cache-expired' } };
  n.write([boundary]);
  await n.poke(start + 1);
  assert.deepEqual(n.notices, []);
  assert.deepEqual(readState(n.env).woke, { boundary: null });
  n.write([boundary, userMessage(start + 2), assistantMessage(start + 3)]);
  row.status = 'idle';
  await n.poke(start + 4);
  assert.deepEqual(n.notices.map(({ what }) => what), ['wake']);
  await n.poke(start + 4 + RECALL_DELAY_MS);
  await n.poke(start + 4 + 2 * RECALL_DELAY_MS);
  assert.deepEqual(n.notices.map(({ what }) => what), ['wake', 'recall']);
  assert.deepEqual(readState(n.env).woke, { boundary: boundary.id });
});

test('sleep: only with a context of 400k tokens or more', async (t) => {
  const short = await night(t, { tokens: SLEEP_CONTEXT_TOKENS - 1, start: at(21, 10) });
  await short.poke(at(21, 11));
  assert.equal(short.sleeps(), 0);
  const unknown = await night(t, { tokens: null, start: at(21, 10) });
  await unknown.poke(at(21, 11));
  assert.equal(unknown.sleeps(), 0, 'right after a compaction the size is unknown: not long');
  const exact = await night(t, { tokens: SLEEP_CONTEXT_TOKENS, start: at(21, 10) });
  await exact.poke(at(21, 11));
  assert.equal(exact.sleeps(), 1);
});

test('sleep: not while Segno is mid-turn; it sleeps once the turn ends', async (t) => {
  const n = await night(t, { tokens: null, start: at(21, 10) });
  const { sessionId } = readState(n.env);
  n.engine.sessions.get(sessionId).status = 'running';
  n.engine.contextTokens = 600_000;
  await n.poke(at(21, 11));
  assert.equal(n.sleeps(), 0);
  n.engine.sessions.get(sessionId).status = 'idle';
  await n.poke(at(21, 11, 5));
  assert.equal(n.sleeps(), 1);
});

test('sleep: not while a lead Segno follows is working or still owes its turn; it sleeps once the lead ends', async (t) => {
  const n = await night(t, { start: at(21, 10), setup: (n) => followLead(n, { status: 'running' }) });
  await n.poke(at(21, 11));
  assert.equal(n.sleeps(), 0, 'the lead is running');
  await followLead(n, { status: 'idle' });
  await n.poke(at(21, 11, 5));
  assert.equal(n.sleeps(), 0, 'the lead is idle but its handed turn has not ended');
  await followLead(n, { status: 'idle', ended: true });
  await n.poke(at(21, 11, 10));
  assert.equal(n.sleeps(), 1);
});

test('sleep: the control tower asks the engine for the context at most every ten minutes, by day too', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  engine.contextTokens = 100_000;
  let asked = 0;
  const connect = async () => { const client = await engine.connect(); const command = client.command; client.command = (c) => { asked++; return command(c); }; return client; };
  let now = at(21, 12);
  const tower = startTower({ connect, env, pollMs: 60_000, now: () => now, notify: async () => {} });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(asked, 2, 'where the session file is (the wake sequence follows it), then the context');
  for (const minute of [3, 9, 10, 15]) { now = at(21, 12, minute); await tower.poke(); }
  assert.equal(asked, 3, 'again at 12:10, not before');
});

test('lastUserMessageAt reads the newest user message, in the app or from Telegram', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-companion-last-user-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 's.jsonl');
  const lines = (list) => writeFileSync(file, list.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  lines([{ type: 'session' }, assistantMessage(1000)]);
  assert.equal(await lastUserMessageAt(file), undefined);
  lines([{ type: 'session' }, userMessage(1000), telegram(5000, true), wake(9000, 'heartbeat'), telegram(9500, false)]);
  assert.equal(await lastUserMessageAt(file), 5000);
  lines([{ type: 'session' }, telegram(5000, true), userMessage(7000), 'not json']);
  assert.equal(await lastUserMessageAt(file), 7000);
  const restart = userMessage(9000);
  Object.assign(restart.message, { rubatoOrigin: 'restart', rubatoAppText: null });
  lines([{ type: 'session' }, userMessage(7000), restart]);
  assert.equal(await lastUserMessageAt(file), 7000, 'restart continuations do not count as an answer');
});

test('a default that moved wakes Segno once at engine start, recording wokenFor without moving the base', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  seedPromptPieces({ defaultsDir, env });
  const initialBase = readFileSync(basePiecePath(env, 'soul'), 'utf8');
  const moved = defaultsCopy(t, { soul: '# I am Segno\n\nA new default voice.\n' });
  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir: moved,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.deepEqual(notices.map((notice) => notice.what), ['persona-review']);
  assert.match(notices[0].text, /Rubato's default soul changed/);
  assert.match(notices[0].text, new RegExp(path.join(moved, 'soul.pi.md').replace(/[.[\]{}()*+?^$|\\]/g, '\\$&')));
  assert.match(notices[0].text, /prompt\/\.base\/soul\.md/);
  assert.doesNotMatch(notices[0].text, /identity/, 'only the piece that moved');
  assert.doesNotMatch(notices[0].text, /A new default voice/, 'the wake does not carry the default text');
  assert.equal(readFileSync(basePiecePath(env, 'soul'), 'utf8'), initialBase,
    'the base must NOT move on wake before resolution');
  assert.ok(readUpdatesState(env).soul?.wokenHash, 'wokenHash prevents duplicate boot wakes');
  await tower.poke();
  assert.equal(notices.length, 1, 'the same default does not wake it twice');
  // Restarting against the same defaults must not spam a second wake either.
  const same = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir: moved,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => same.close());
  await same.ready;
  await same.poke();
  assert.equal(notices.length, 1);
  const again = defaultsCopy(t, { soul: '# I am Segno\n\nA third default voice.\n' });
  const next = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir: again,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => next.close());
  await next.ready;
  await next.poke();
  assert.deepEqual(notices.map((notice) => notice.what), ['persona-review', 'persona-review'],
    'a newer default is a new review');
});

test('a default that changes while the engine runs waits for the next engine start', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  const under = defaultsCopy(t);
  seedPromptPieces({ defaultsDir: under, env });
  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir: under,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.deepEqual(notices, []);
  // The defaults folder changes under a running engine: no polling, so nothing is sent.
  writeFileSync(path.join(under, 'soul.pi.md'), '# changed while running\n');
  await tower.poke();
  assert.deepEqual(notices, []);
});

test('the page can ask Segno to review even when no default moved', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.deepEqual(notices, []);
  requestPersonaReview(env);
  await tower.poke();
  assert.deepEqual(notices.map((notice) => notice.what), ['persona-review']);
  assert.match(notices[0].text, /The user asked you to look over who you are/);
  assert.match(notices[0].text, new RegExp(defaultsDir.replace(/[.[\]{}()*+?^$|\\]/g, '\\$&')));
  assert.equal(readPersonaReviewRequest(env), undefined, 'the request is cleared once Segno is told');
  await tower.poke();
  assert.equal(notices.length, 1, 'a request does not repeat by itself');
});

test('persona review carries cumulative major/minor notes and rebase instructions for major updates', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  const first = defaultsCopy(t);
  seedPromptPieces({ defaultsDir: first, env });
  const moved = defaultsCopy(t, {
    soul: '# I am Segno\n\nMajor voice overhaul.\n',
    identity: '# Identity\n\nMinor wording tweak.\n',
  });
  writeFileSync(path.join(moved, 'default-update-notes.json'), JSON.stringify({
    pieces: {
      soul: [
        { id: 'soul-v22', kind: 'major', version: '0.2.22', note: 'Overhauled selfhood and memory continuity.' },
        { id: 'soul-v23', kind: 'minor', version: '0.2.23', note: 'Removed em-dashes.' },
      ],
      identity: [
        { id: 'id-v22', kind: 'minor', version: '0.2.22', note: 'Minor punctuation cleanup.' },
      ],
    },
  }));
  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir: moved,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /soul changed \(major\)/);
  assert.match(notices[0].text, /\[major v0\.2\.22 · soul-v22\] Overhauled selfhood and memory continuity\./);
  assert.match(notices[0].text, /\[minor v0\.2\.23 · soul-v23\] Removed em-dashes\./);
  assert.match(notices[0].text, /mode: "rewrite"/);
  assert.match(notices[0].text, /identity changed \(minor\)/);
  assert.match(notices[0].text, /\[minor v0\.2\.22 · id-v22\] Minor punctuation cleanup\./);
  // On-demand Settings review also surfaces the upstream notes for older homes without .base copies.
  requestPersonaReview(env);
  await tower.poke();
  assert.equal(notices.length, 2);
  assert.match(notices[1].text, /Unresolved upstream updates:/);
  assert.match(notices[1].text, /- soul \[major v0\.2\.22 · soul-v22\] \(rebase from new default skeleton\): Overhauled selfhood/);
  assert.match(notices[1].text, /- identity \[minor v0\.2\.22 · id-v22\]: Minor punctuation cleanup\./);
});

test('legacy Segno home missing .base/soul.md wakes once for major updates and migrates companion override', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  const moved = defaultsCopy(t, {
    soul: '# I am Segno\n\nMajor voice overhaul.\n',
    companion: '# Companion Rules\n\nPunctuation cleanup.\n',
  });
  writeFileSync(path.join(moved, 'default-update-notes.json'), JSON.stringify({
    version: '0.2.22',
    pieces: {
      soul: { recommended: true, note: 'Overhauled selfhood and memory continuity.' },
      companion: { recommended: false, note: 'Removed em-dashes only.' },
    },
  }));
  mkdirSync(path.join(env.RUBATO_COMPANION_HOME, 'prompt', '.base'), { recursive: true });
  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'prompt', 'soul.md'), 'my legacy customized soul\n');
  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'prompt', 'companion.md'), 'my legacy companion rules\n');
  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'prompt', '.base', 'companion.md'), '# Companion Rules\n\nOld — with em-dash.\n');

  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir: moved,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();

  assert.equal(notices.length, 1);
  assert.equal(notices[0].what, 'persona-review');
  assert.match(notices[0].text, /Rubato's default soul changed \(major\)/);
  assert.match(notices[0].text, /no prior base copy existed \(prompt\/\.base\/soul\.md will be written when this review resolves\)/);
  assert.match(notices[0].text, /MAJOR update/);
  assert.match(notices[0].text, /Rubato's default companion changed/);
  assert.match(notices[0].text, /resetCompanion: true/);
  assert.equal(existsSync(basePiecePath(env, 'soul')), false, 'base stays absent until resolved');

  // Restarting against the same defaults must not wake again thanks to wokenFor / wokenHash.
  const again = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir: moved,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => again.close());
  await again.ready;
  await again.poke();
  assert.equal(notices.length, 1);
});

test('private hand-registered companions are excluded from personaReviewDue auto-wakes', async (t) => {
  const env = { ...sandbox(t), RUBATO_COMPANION_ID: 'roo', RUBATO_COMPANION_RECORDS_ONLY: '1' };
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  mkdirSync(path.join(env.RUBATO_COMPANION_HOME, 'prompt'), { recursive: true });
  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'prompt', 'companion.md'), 'private roo rules\n');
  requestPersonaReview(env);
  const engine = fakeEngine();
  const sessionId = engine.existing(env);
  engine.sessions.get(sessionId).companionId = 'roo';
  const notices = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.deepEqual(notices, []);
  assert.equal(readPersonaReviewRequest(env), undefined, 'stray manual request cleared on private companion');
});

test('app-made companion manual review points to new/ defaults and excludes resolved past majors', async (t) => {
  const env = { ...sandbox(t), RUBATO_COMPANION_ID: 'milo', RUBATO_COMPANION_MADE_IN_APP: '1' };
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  seedPromptPieces({ defaultsDir, env });
  // Add an overridden companion.md whose base is already up to date — manual review still mentions migration.
  writeFileSync(personalPiecePath(env, 'companion'), '# Custom rules\n');
  writeFileSync(basePiecePath(env, 'companion'), readFileSync(defaultPiecePath(defaultsDir, 'companion', env), 'utf8'));
  requestPersonaReview(env);
  const engine = fakeEngine();
  const sessionId = engine.existing(env);
  engine.sessions.get(sessionId).companionId = 'milo';
  const notices = [];
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, defaultsDir,
    notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /prompts\/companion\/new|new \(and/);
  assert.doesNotMatch(notices[0].text, /soul-2026-12-24-voice-v2/, 'already-seeded/Segno major must not appear');
  assert.match(notices[0].text, /resetCompanion: true/, 'overridden companion still gets migration note');
});

// ── heartbeat: Roo's tick, ported ───────────────────────────────────────────────────────────

/** A day with the heartbeat on every 30 minutes and Segno's session file under the test's control. */
async function heartbeatDay(t, { entries = [], start = at(20, 12), env = sandbox(t) } = {}) {
  writeSettings({ enabled: true, heartbeat: { enabled: true, everyMinutes: 30, jitterMinutes: 0, quietHours: { enabled: false } }, greetings: { enabled: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  engine.sessionFile = path.join(path.dirname(env.RUBATO_COMPANION_HOME), 'segno.jsonl');
  const write = (list) => writeFileSync(engine.sessionFile, [{ type: 'session', id: 'segno' }, ...list].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  write(entries);
  const clock = { at: start };
  const notices = [];
  const errors = [];
  const tower = startControlTower({ connect: engine.connect, env, pollMs: 60_000, now: () => clock.at, defaultsDir,
    onError: (error) => errors.push(error), notify: async (_sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  t.after(() => assert.deepEqual(errors, []));
  const poke = async (time) => { clock.at = time; await tower.poke(); };
  const lines = () => notices.filter((notice) => notice.what === 'heartbeat').map((notice) => notice.text);
  return { env, tower, poke, write, lines, notices: () => notices };
}

test("heartbeat: Roo's line — HEARTBEAT tick=N now=\"…\" on this machine's clock, and nothing else on a plain tick", () => {
  const moment = new Date(2026, 9, 20, 18, 30).getTime();
  assert.equal(timeLabel(moment), '10월 20일(화) 오후 6:30');
  assert.equal(heartbeatText({ tick: 2, at: moment }), 'HEARTBEAT tick=2 now="10월 20일(화) 오후 6:30"');
  assert.equal(heartbeatText({ tick: 3, at: moment, action: 'reflect' }), 'HEARTBEAT tick=3 now="10월 20일(화) 오후 6:30" action=reflect');
  assert.equal(timeLabel(new Date(2026, 9, 20, 0, 5).getTime()), '10월 20일(화) 오전 12:05');
});

test('Own Time waits a full interval since the last word, not the next clock boundary', async (t) => {
  const { poke, lines, write } = await heartbeatDay(t, { start: at(20, 12, 10) });
  await poke(at(20, 12, 30));
  write([userMessage(at(20, 12, 36))]);
  await poke(at(20, 13));
  assert.deepEqual(lines(), []);
  await poke(at(20, 13, 6));
  assert.match(lines()[0], /tick=1 .*action=own_time/);
  await poke(at(20, 17));
  assert.equal(lines().length, 1, 'no reason to visit again after just half an hour');
  await poke(at(20, 18, 6));
  assert.equal(lines().length, 2);
});

test('Own Time keeps its daily limit over restarts even when conversation keeps resetting idle', async (t) => {
  const env = sandbox(t);
  const first = await heartbeatDay(t, { env });
  for (const hour of [13, 14, 15, 16, 17]) {
    first.write([userMessage(at(20, hour - 1, 25))]);
    await first.poke(at(20, hour));
  }
  assert.equal(first.lines().length, 4);
  await first.tower.close();
  const second = await heartbeatDay(t, { env, start: at(20, 18), entries: [userMessage(at(20, 17))] });
  assert.equal(second.lines().length, 0);
  await second.poke(at(21, 0, 30));
  assert.match(second.lines()[0], /tick=1 .*action=own_time/);
});

test('a wish is independent of Own Time, right down to its minute', async (t) => {
  const { env, poke, lines } = await heartbeatDay(t);
  setWakeWish({ target: '15:10', reason: '리드 보기' }, { now: at(20, 12, 5), env });
  await poke(at(20, 15, 9));
  assert.equal(lines().length, 0);
  await poke(at(20, 15, 10));
  assert.match(lines()[0], /reason=wake_wish/);
  assert.equal(lines()[0].split('\n')[1], `WAKE_WISH at=${localIso(at(20, 15, 10))} clamped=0 reason=리드 보기`);
  assert.equal(readWakeWish(env), undefined);
});

test('heartbeat: a wake wish keeps the ticks quiet while the user is here too, and does not hold back the morning greeting', async (t) => {
  const { env, poke, write, lines, notices } = await heartbeatDay(t, { start: at(20, 8) });
  writeSettings({ greetings: { enabled: true } }, env);
  setWakeWish({ target: '120', reason: '오전에 다시' }, { now: at(20, 8, 5), env });
  write([userMessage(at(20, 8, 50))]);
  await poke(at(20, 9));
  await poke(at(20, 9, 7));
  assert.deepEqual(notices().map((notice) => notice.what), ['greeting']);
  assert.equal(lines().length, 0);
  assert.notEqual(readWakeWish(env), undefined, 'the wish still waits');
});

test('a companion may keep Own Time during a wish, with the personal note', async (t) => {
  const { env, poke, lines } = await heartbeatDay(t);
  writeSettings({ heartbeat: { quietDuringWish: false, reflectNote: '내 것부터.' } }, env);
  setWakeWish({ target: '14:10' }, { now: at(20, 12, 5), env });
  await poke(at(20, 12, 30));
  assert.match(lines()[0], /action=own_time\n\n내 것부터/);
  assert.ok(readWakeWish(env));
});

test('heartbeat: Segno, with the defaults, rests through a wish even when it has a reflect note', async (t) => {
  const { env, poke, lines } = await heartbeatDay(t);
  writeSettings({ heartbeat: { reflectNote: '내 것부터.' } }, env);
  setWakeWish({ target: '14:10', reason: '다시 본다' }, { now: at(20, 12, 5), env });
  for (const time of [at(20, 12, 30), at(20, 13), at(20, 13, 30), at(20, 14)]) await poke(time);
  assert.equal(lines().length, 0);
  await poke(at(20, 14, 30));
  assert.match(lines().at(-1), /^HEARTBEAT tick=0 now="[^"]*" action=reflect reason=wake_wish\nWAKE_WISH .*\n\n내 것부터\.$/);
});

test('heartbeat: a wish further than six hours from when it was set comes due at six, marked clamped', async (t) => {
  const { env, poke, lines } = await heartbeatDay(t);
  setWakeWish({ target: String(10 * 60), reason: '저녁에' }, { now: at(20, 12), env });
  await poke(at(20, 17, 30));
  assert.equal(lines().length, 0);
  await poke(at(20, 18));
  assert.ok(lines().at(-1).endsWith(`\nWAKE_WISH at=${localIso(at(20, 18))} clamped=1 reason=저녁에`));
});

test("heartbeat: the user's place from the location file in settings rides under the tick, with its age, stale past six hours", async (t) => {
  const env = sandbox(t);
  const file = path.join(path.dirname(env.RUBATO_COMPANION_HOME), 'user.json');
  const now = new Date(2026, 10, 18, 23, 0).getTime();
  const place = (updatedAt, extra = {}) => writeFileSync(file, JSON.stringify({ name: 'u', location: { current: '세븐일레븐, "남현1길", 남현동', updatedAt, source: 'owntracks', ...extra } }));

  assert.equal(readUserLocation('', env), undefined, 'no source, no place');
  assert.equal(readUserLocation(file, env), undefined, 'no file, no place');
  place(new Date(2026, 10, 18, 22, 57).toISOString());
  assert.equal(locationLine(readUserLocation(file, env), now), `LOCATION now="세븐일레븐, '남현1길', 남현동" updated="22:57" (3분 전)`);
  place(new Date(2026, 10, 18, 16, 30).toISOString());
  assert.equal(locationLine(readUserLocation(file, env), now), `LOCATION now="세븐일레븐, '남현1길', 남현동" updated="16:30" (6시간 전) stale`);
  place(new Date(2026, 10, 15, 9, 5).toISOString());
  assert.equal(locationLine(readUserLocation(file, env), now), `LOCATION now="세븐일레븐, '남현1길', 남현동" updated="11월 15일 09:05" (3일 전) stale`);
  writeFileSync(file, JSON.stringify({ current: '남현동', updatedAt: new Date(now).toISOString() }));
  assert.equal(locationLine(readUserLocation(file, env), now), 'LOCATION now="남현동" updated="23:00" (방금)', 'a file that is only the place reads too');
  place('not a time');
  assert.equal(readUserLocation(file, env), undefined, 'a place without a readable time is no place');
  assert.equal(locationLine(undefined, now), '');

  assert.equal(heartbeatText({ tick: 1, at: now, location: 'LOCATION now="x" updated="22:57" (3분 전)', schedule: ['SCHEDULE_DUE y'] }),
    'HEARTBEAT tick=1 now="11월 18일(수) 오후 11:00"\nLOCATION now="x" updated="22:57" (3분 전)\nSCHEDULE_DUE y');

  // A real beat: the control tower reads the file named in settings on each tick.
  place(new Date(2026, 10, 18, 22, 57).toISOString());
  assert.throws(() => writeSettings({ location: { source: 5 } }, env), /location\.source/);
  writeSettings({ enabled: true, heartbeat: { enabled: true, everyMinutes: 30, jitterMinutes: 0, quietHours: { enabled: false } }, greetings: { enabled: false }, location: { source: file } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  let at = new Date(2026, 10, 18, 22, 30).getTime();
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, now: () => at,
    notify: async (sessionId, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  at = now;
  await tower.poke();
  assert.deepEqual(notices.filter((notice) => notice.what === 'heartbeat').map((notice) => notice.text.split('\n')[1]),
    [`LOCATION now="세븐일레븐, '남현1길', 남현동" updated="22:57" (3분 전)`]);
});

test('lastUserMessageAt and boundaryReader stay low-memory on a large synthetic JSONL (64MB+) with Korean across chunks', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-large-jsonl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'large-session.jsonl');

  // Write ~64MB of synthetic filler entries, a compaction boundary near the tail, and a Korean user message at the end.
  const { createWriteStream } = await import('node:fs');
  const out = createWriteStream(file);
  const payload = 'x'.repeat(32_000);
  const baseTs = Date.parse('2026-11-01T00:00:00.000Z');
  const writeChunk = (str) => new Promise((resolve) => (out.write(str) ? resolve() : out.once('drain', resolve)));

  await writeChunk(JSON.stringify({ type: 'session', id: 'large-1', timestamp: new Date(baseTs).toISOString() }) + '\n');
  for (let i = 0; i < 2000; i += 1) {
    const ts = new Date(baseTs + i * 1000).toISOString();
    await writeChunk(JSON.stringify({ type: 'message', id: `m-${i}`, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text: payload }] } }) + '\n');
  }
  const beforeBoundaryTs = baseTs + 2_500_000;
  await writeChunk(JSON.stringify({ type: 'message', id: 'pre-comp', timestamp: new Date(beforeBoundaryTs).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '직전 응답' }] } }) + '\n');
  const boundaryTs = baseTs + 2_600_000;
  await writeChunk(JSON.stringify({ type: 'compaction', id: 'comp-1', timestamp: new Date(boundaryTs).toISOString(), details: { source: 'rubato-history-notes-v1' } }) + '\n');
  const userTs = baseTs + 2_700_000;
  await writeChunk(JSON.stringify({ type: 'message', id: 'u-last', timestamp: new Date(userTs).toISOString(), message: { role: 'user', content: '청크 경계를 넘어도 마지막 한국어 사용자 메시지를 찾는다', timestamp: userTs } }) + '\n');
  await new Promise((resolve) => out.end(resolve));

  const { statSync } = await import('node:fs');
  assert.ok(statSync(file).size > 60 * 1024 * 1024, 'fixture must exceed 60MB');

  const heapBefore = process.memoryUsage().heapUsed;
  const foundUserAt = await lastUserMessageAt(file);
  assert.equal(foundUserAt, userTs);
  const heapAfterUser = process.memoryUsage().heapUsed;
  assert.ok(heapAfterUser - heapBefore < 25 * 1024 * 1024, `lastUserMessageAt heap growth too high: ${heapAfterUser - heapBefore}`);

  const readBoundary = boundaryReader();
  const boundary = await readBoundary(file);
  assert.equal(boundary?.id, 'comp-1');
  assert.equal(boundary?.mode, 'fresh');
  assert.equal(boundary?.before, beforeBoundaryTs);
  const heapAfterBoundary = process.memoryUsage().heapUsed;
  assert.ok(heapAfterBoundary - heapAfterUser < 40 * 1024 * 1024, `boundaryReader heap growth too high: ${heapAfterBoundary - heapAfterUser}`);
});

test('inbox wake passes deterministic idempotent messageId and steers busy turn only for urgent items', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  let now = at(20, 12, 0);
  const sent = [];
  let failNext = false;
  const tower = startTower({
    connect: engine.connect, env, pollMs: 60_000, now: () => now,
    notify: async (_id, text, what, options) => {
      sent.push({ text, what, options });
      if (failNext) { failNext = false; throw new Error('simulated crash before state write'); }
    },
  });
  t.after(() => tower.close());
  await tower.ready;

  // Add an urgent item in inbox.sqlite and write a wake referencing it.
  const box = openInbox({ env, now: () => now });
  const { item: urgentItem } = box.add({ title: 'Outage alert', source: 'channel:ops', class: 'urgent' });
  box.close();

  mkdirSync(path.dirname(inboxWakePath(env)), { recursive: true });
  writeFileSync(inboxWakePath(env), JSON.stringify({ v: 1, at: new Date(now).toISOString(), marker: 'u-1', itemIds: [urgentItem.id], text: 'urgent alert' }) + '\n');

  // Simulate crash after notify() before writeState(): retry produces the exact same messageId.
  failNext = true;
  now += 2_000;
  await tower.poke();
  now += 2_000;
  await tower.poke();
  const inboxSent = sent.filter((s) => s.what === 'inbox');
  assert.equal(inboxSent.length, 2);
  assert.ok(inboxSent[0].options?.messageId?.startsWith('inbox:'));
  assert.equal(inboxSent[0].options.messageId, inboxSent[1].options.messageId, 'idempotent messageId must match across retry');
  assert.equal(inboxSent[0].options.urgent, true, 'urgent inbox item sets urgent: true');

  // Explicit rev produces inbox:<itemId>:<rev>.
  assert.equal(inboxWakeMessageId({ offset: 0, end: 10, records: [{ itemIds: ['S-9'], rev: 4 }] }), 'inbox:S-9:4');
});

test('HEALTH alert stays quiet on a single failure (M3), fires once per failing -> ok -> failing episode with distinct messageIds (H1), and bypasses heartbeat-off and quiet wake_wish', async (t) => {
  const env = sandbox(t);
  // Heartbeat is OFF and a quiet wake_wish is active!
  writeSettings({ enabled: true, heartbeat: { enabled: false, quietDuringWish: true }, greetings: { enabled: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  let now = Date.parse('2026-11-10T10:00:00.000Z');
  setWakeWish({ target: new Date(now + 4 * 3_600_000).toISOString(), reason: 'resting' }, { now, env });
  recordComponentHealth('dream', { ok: true, at: now }, env);

  const notices = [];
  const tower = startTower({
    connect: engine.connect, env, pollMs: 60_000, now: () => now,
    notify: async (_id, text, what, options) => { notices.push({ text, what, options }); },
  });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(notices.length, 0, 'healthy dream emits no alert');

  // A single failure within 36h stays degraded and does NOT immediately page failing (M3).
  now += 60 * 60_000;
  const singleFail = recordComponentHealth('dream', { ok: false, error: 'transient timeout', at: now }, env);
  assert.equal(singleFail.status, 'degraded');
  assert.equal(singleFail.consecutiveFailures, 1);
  await tower.poke();
  assert.equal(notices.length, 0, 'single failure within 36h must not emit a failing HEALTH alert');

  // Advance 37 hours past lastOkAt (> 36h DREAM_STALE_MS).
  now += DREAM_STALE_MS + 60 * 60_000;
  await tower.poke();
  assert.equal(notices.length, 1, 'HEALTH alert bypasses heartbeat-off and quiet wake_wish');
  assert.match(notices[0].text, /^HEALTH component=dream status=failing /);
  assert.ok(notices[0].options?.messageId?.startsWith('health:'));

  // Subsequent ticks while still failing must NOT repeat the alert.
  now += 30 * 60_000;
  await tower.poke();
  now += 30 * 60_000;
  await tower.poke();
  assert.equal(notices.length, 2, 'the overdue wish follows the health alert');
  assert.match(notices.pop().text, /reason=wake_wish/);
  assert.equal(notices.length, 1, 'HEALTH alert never repeats on every tick');

  // Once dream recovers, emit a single recovery HEALTH line, then stay quiet again.
  recordComponentHealth('dream', { ok: true, at: now }, env);
  await tower.poke();
  assert.equal(notices.length, 2);
  assert.match(notices[1].text, /^HEALTH component=dream status=ok recovered=true/);
  now += 30 * 60_000;
  await tower.poke();
  assert.equal(notices.length, 2);

  // Second distinct incident (failing -> ok -> failing) via 2 consecutive failures must deliver with a NEW messageId (H1).
  now += 60 * 60_000;
  recordComponentHealth('dream', { ok: false, error: 'incident 2 first fail', at: now }, env);
  await tower.poke();
  assert.equal(notices.length, 2, 'first failure of second incident stays degraded');
  now += 60 * 60_000;
  const secondFail = recordComponentHealth('dream', { ok: false, error: 'incident 2 second fail', at: now }, env);
  assert.equal(secondFail.status, 'failing');
  await tower.poke();
  assert.equal(notices.length, 3, 'second incident must deliver a fresh failing HEALTH alert');
  assert.match(notices[2].text, /^HEALTH component=dream status=failing /);
  assert.notEqual(notices[2].options.messageId, notices[0].options.messageId, 'each failing episode must have a unique messageId');
  assert.notEqual(notices[2].options.messageId, notices[1].options.messageId);
});

test('inbox wake passes urgent: false for explicitly routine class items and omits urgent for legacy unclassified wakes (H2)', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  let now = at(20, 14, 0);
  const sent = [];
  const tower = startTower({
    connect: engine.connect, env, pollMs: 60_000, now: () => now,
    notify: async (_id, text, what, options) => { sent.push({ text, what, options }); },
  });
  t.after(() => tower.close());
  await tower.ready;

  const box = openInbox({ env, now: () => now });
  const { item: routineItem } = box.add({ title: 'Normal check', source: 'channel:ops', class: 'act' });
  box.close();

  mkdirSync(path.dirname(inboxWakePath(env)), { recursive: true });
  writeFileSync(inboxWakePath(env), JSON.stringify({ v: 1, at: new Date(now).toISOString(), marker: 'act-1', itemIds: [routineItem.id], text: 'routine check' }) + '\n');
  now += 35_000;
  await tower.poke();
  assert.equal(sent.at(-1).options.urgent, false, 'routine inbox item sets urgent: false so steerKeyForDelivery queues it');

  writeFileSync(inboxWakePath(env), JSON.stringify({ v: 1, at: new Date(now).toISOString(), marker: 'legacy-1', itemIds: ['S-999'], text: 'legacy tag' }) + '\n', { flag: 'a' });
  now += 35_000;
  await tower.poke();
  assert.equal('urgent' in sent.at(-1).options, false, 'legacy unclassified wake preserves steering compatibility');
});

test('an in-flight tick finishing after companion removal does not recreate the deleted app-made home (#54)', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'ct-remove-race-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const regEnv = { HOME: root, PATH: process.env.PATH, RUBATO_COMPANIONS_FILE: path.join(root, 'companions.json') };
  const { createCompanion, removeCompanion } = await import('../manage.mjs');
  const created = createCompanion({ env: regEnv, defaultsDir });
  const scoped = created.env;
  writeSettings({ enabled: true, heartbeat: { enabled: true, everyMinutes: 30, jitterMinutes: 0 }, greetings: { enabled: false } }, scoped);
  const engine = fakeEngine();
  const sessionId = `comp-${created.id}`;
  engine.sessions.set(sessionId, { sessionId, status: 'idle', runtimeId: `r-${sessionId}`, attachments: 0, companion: true, companionId: created.id });
  writeState({ sessionId, woke: { boundary: null }, runtimeId: `r-${sessionId}` }, scoped);
  let now = at(20, 12, 0);
  let releaseWake;
  let wakeStarted;
  const wakeEntered = new Promise((resolve) => { wakeStarted = resolve; });
  const tower = startTower({
    connect: engine.connect,
    env: scoped,
    pollMs: 60_000,
    now: () => now,
    notify: async () => {
      wakeStarted();
      await new Promise((resolve) => { releaseWake = resolve; });
    },
  });
  t.after(() => { releaseWake?.(); return tower.close(); });
  await tower.ready;

  // Trigger a heartbeat tick whose notify() stays pending while the companion is removed.
  now = at(20, 12, 30);
  const pendingTick = tower.poke();
  await wakeEntered;

  // Remove companion with service stop wired to tower.close(); release the pending wake mid-removal.
  let removedDuringWake = false;
  const removal = removeCompanion({
    id: created.id,
    env: regEnv,
    stopServices: async () => {
      const closing = tower.close();
      // Release wake while close() awaits the in-flight tick.
      releaseWake();
      await closing;
      removedDuringWake = true;
    },
  });
  const result = await removal;
  await pendingTick;
  assert.equal(removedDuringWake, true);
  assert.equal(result.removedHome, true);
  assert.equal(existsSync(created.home), false, 'deleted app-made home must not be recreated by the finishing tick');
});

test('heartbeat quiet hours pause ticks overnight and nextBeatTime applies bounded random jitter', async (t) => {
  // Quiet hours helper covers daytime, default overnight 01:00-09:00, and midnight-crossing ranges.
  assert.equal(inQuietHours(new Date(2026, 9, 20, 2, 30).getTime(), { enabled: true, start: '01:00', end: '09:00' }), true);
  assert.equal(inQuietHours(new Date(2026, 9, 20, 9, 0).getTime(), { enabled: true, start: '01:00', end: '09:00' }), false);
  assert.equal(inQuietHours(new Date(2026, 9, 20, 23, 30).getTime(), { enabled: true, start: '23:00', end: '07:00' }), true);
  assert.equal(inQuietHours(new Date(2026, 9, 20, 6, 59).getTime(), { enabled: true, start: '23:00', end: '07:00' }), true);
  assert.equal(inQuietHours(new Date(2026, 9, 20, 14, 0).getTime(), { enabled: true, start: '23:00', end: '07:00' }), false);
  assert.equal(inQuietHours(new Date(2026, 9, 20, 2, 30).getTime(), { enabled: false, start: '01:00', end: '09:00' }), false);

  const noon = at(20, 12);
  const { everyMinutes, jitterMinutes } = DEFAULT_SETTINGS.heartbeat;
  const after = (roll, slow) => (nextBeatTime(noon, everyMinutes, jitterMinutes, () => roll, slow) - noon) / 60_000;
  assert.deepEqual([after(0), after(1)], [90, 110]);
  assert.deepEqual([after(0, true), after(1, true)], [240, 360]);

  // Live control tower skips ticks during quiet hours and resumes after end time.
  const env = sandbox(t);
  writeSettings({
    enabled: true,
    heartbeat: { enabled: true, everyMinutes: 30, jitterMinutes: 0, quietHours: { enabled: true, start: '01:00', end: '09:00' } },
    greetings: { enabled: false },
  }, env);
  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  let nowMs = new Date(2026, 9, 20, 2, 10).getTime();
  const tower = startTower({
    connect: engine.connect,
    env,
    pollMs: 60_000,
    now: () => nowMs,
    notify: async (_id, text, what) => { notices.push({ text, what }); },
  });
  t.after(() => tower.close());
  await tower.poke();
  nowMs = new Date(2026, 9, 20, 2, 30).getTime();
  await tower.poke();
  assert.equal(notices.filter((n) => n.what === 'heartbeat').length, 0, 'quiet hours suppress overnight heartbeats');
  nowMs = new Date(2026, 9, 20, 9, 30).getTime();
  await tower.poke();
  assert.equal(notices.filter((n) => n.what === 'heartbeat').length, 1, 'heartbeats resume once quiet hours end');
});

for (const provider of ['native', 'rubato-companion-acp']) {
  test(`${provider}: setup waits for actual room entry, first meeting uses handoff, own work and immediate midnight greeting wait`, async t => {
    const env = sandbox(t);
    env.HOME = path.dirname(env.RUBATO_COMPANION_HOME);
    const engine = fakeEngine();
    engine.model = { provider, id: 'test' };
    const sent = [];
    let time = new Date(2026, 11, 20, 23).getTime();
    writeSettings({ enabled: true }, env);
    const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, now: () => time,
      notify: async (_, text, what) => sent.push({ what, text }) });
    t.after(() => tower.close());
    await tower.ready;
    const room = createCompanionService({ env, defaultsDir });
    assert.equal((await room.handle('proposals', {})).waking, undefined);
    time += 60 * 60_000 + 7 * 60_000;
    await tower.poke();
    assert.deepEqual(sent, []);
    mkdirSync(path.join(env.HOME, '.rubato'), { recursive: true });
    writeFileSync(path.join(env.HOME, '.rubato/onboarding.json'), JSON.stringify({ handoff: { conversationLanguage: 'ko', imported: { projects: 2 } } }));
    assert.equal((await room.handle('proposals', { roomOpen: true, language: 'en' })).waking, true);
    await tower.poke();
    assert.deepEqual(sent.map(x => x.what), ['wake']);
    assert.ok(sent[0].text.includes(readFileSync(path.join(defaultsDir, 'wake-first-meeting.pi.md'), 'utf8').trim()));
    assert.match(sent[0].text, /## User language\nko/);
    assert.match(sent[0].text, /## Onboarding \(data\)\n.*"projects":2/);
    t.mock.timers.enable({ apis: ['Date'], now: time });
    recordDelivery(env);
    assert.equal((await room.handle('proposals', { roomOpen: true })).waking, undefined);
    time += RECALL_DELAY_MS + 1;
    await tower.poke();
    assert.deepEqual(sent.map(x => x.what), ['wake']);
    assert.equal(readState(env).greeted.night, localDate(time));
    time = new Date(2026, 11, 21, 9, 7).getTime();
    await tower.poke();
    assert.equal(sent.at(-1).what, 'greeting');
  });
}

test('a user arriving before the seed gets the floor, not a second hello; recent conversation spends the midnight slot', async t => {
  const env = sandbox(t);
  const engine = fakeEngine();
  let time = new Date(2026, 11, 20, 16).getTime();
  const sent = [];
  writeSettings({ enabled: true }, env);
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, now: () => time,
    notify: async (_, text, what) => sent.push(what) });
  t.after(() => tower.close());
  await tower.ready;
  t.mock.timers.enable({ apis: ['Date'], now: time });
  const room = createCompanionService({ env, defaultsDir });
  const waking = async () => (await room.handle('proposals', { roomOpen: true })).waking;
  assert.equal(await waking(), true);
  recordUserMessage(env, time);
  assert.equal(await waking(), undefined, 'the user takes the floor before a greeting is delivered');
  assert.equal(settlementRow(env).state.firstGreetingDelivered, false);
  await tower.poke();
  assert.deepEqual(sent, []);
  recordDelivery(env);
  time = new Date(2026, 11, 21, 0, 7).getTime();
  noteCompanionActivity({ env, now: time - 10_000 });
  await tower.poke();
  assert.deepEqual(sent, []);
  assert.equal(readState(env).greeted.night, localDate(time));
});

for (const installed of [14, 23]) test(`installed at ${installed}:00, a 23:20 hello spends the 00:07 slot without chat or quiet hours`, async t => {
  const env = sandbox(t);
  const engine = fakeEngine();
  let time = new Date(2026, 11, 20, installed).getTime();
  const sent = [];
  writeSettings({ enabled: true, heartbeat: { enabled: false, quietHours: { enabled: false } } }, env);
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, now: () => time,
    notify: async (_, text, what) => sent.push(what) });
  t.after(() => tower.close());
  await tower.ready;
  time = new Date(2026, 11, 20, 23, 20).getTime();
  t.mock.timers.enable({ apis: ['Date'], now: time });
  settlementRow(env, { event: 'open', language: 'en', at: time });
  await tower.poke();
  const delivered = recordDelivery(env);
  assert.equal(settlementRow(env).state.firstGreetingDeliveredAt, new Date(delivered).toISOString());
  t.mock.timers.tick(1000);
  recordDelivery(env);
  assert.equal(settlementRow(env).state.firstGreetingDeliveredAt, new Date(delivered).toISOString());
  for (const hour of [0, 3]) {
    time = new Date(2026, 11, 21, hour, 7).getTime();
    await tower.poke();
    assert.equal(readState(env).greeted.night, localDate(time));
  }
  assert.deepEqual(sent, ['wake']);
});

test('a first turn returning idle without a reply stops waking without fabricating delivery or repeating the wake', async t => {
  const env = sandbox(t);
  const engine = fakeEngine();
  const sent = [];
  let time = Date.now();
  writeSettings({ enabled: true }, env);
  const tower = startTower({ connect: engine.connect, env, pollMs: 60_000, now: () => time,
    notify: async (_, text, what) => sent.push(what) });
  t.after(() => tower.close());
  await tower.ready;
  const service = createCompanionService({ env, defaultsDir });
  const open = () => service.handle('proposals', { roomOpen: true });
  assert.equal((await open()).waking, true);
  await tower.poke();
  const row = engine.sessions.get(tower.sessionId);
  row.status = 'running';
  time += RECALL_DELAY_MS * 2;
  await tower.poke();
  assert.equal((await open()).waking, true);
  row.status = 'idle';
  time += RECALL_DELAY_MS + 1;
  await tower.poke();
  assert.equal((await open()).waking, undefined);
  assert.equal(settlementRow(env).state.firstGreetingDelivered, false);
  await tower.poke();
  assert.deepEqual(sent, ['wake']);
});

test('persona-review wake text asks for 1-2 line reply + present markdown card and respects identical companion.md', (t) => {
  const env = sandbox(t);
  const v1 = defaultsCopy(t, { companion: '# Companion v1\n' });
  mkdirSync(companionPaths(env).prompt, { recursive: true });
  writeFileSync(personalPiecePath(env, 'companion'), '# Companion v1\n');

  const changed = changedDefaultsText([
    { id: 'soul', defaultPath: path.join(v1, 'soul.pi.md'), kind: 'minor', updates: [] },
  ]);
  assert.match(changed, /1-2 line/);
  assert.match(changed, /`present` card \(`key`, `title`, `takeaway`, `markdown`\)/);

  const requested = requestedReviewText(v1, [], { env });
  assert.match(requested, /1-2 line/);
  assert.match(requested, /`present` card \(`key`, `title`, `takeaway`, `markdown`\)/);
  assert.doesNotMatch(requested, /resetCompanion: true/, 'identical companion.md does not trigger migration warning');
});

test('prompts.autoProposeUpdates=false pauses automatic persona-review wakes while manual personaReview still works', async (t) => {
  const env = sandbox(t);
  seedPromptPieces({ defaultsDir, env });
  const moved = defaultsCopy(t, { soul: '# Updated default soul\n' });
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false }, prompts: { autoProposeUpdates: false } }, env);
  const engine = fakeEngine();
  engine.existing(env);
  const notices = [];
  const tower = startTower({
    connect: engine.connect,
    env,
    pollMs: 60_000,
    defaultsDir: moved,
    notify: async (_id, text, what) => { notices.push({ text, what }); },
  });
  t.after(() => tower.close());
  await tower.ready;
  await tower.poke();
  assert.deepEqual(notices, [], 'automatic upstream prompt update wake is suppressed when autoProposeUpdates is false');

  // Manual personaReview still works even when autoProposeUpdates is false.
  requestPersonaReview(env);
  await tower.poke();
  assert.deepEqual(notices.map((n) => n.what), ['persona-review']);
  assert.match(notices[0].text, /The user asked you to look over who you are/);

  // Turning autoProposeUpdates back on resumes automatic checks in a fresh tower when a newer default arrives.
  const movedAgain = defaultsCopy(t, { soul: '# Even newer default soul\n' });
  const env2 = sandbox(t);
  seedPromptPieces({ defaultsDir, env: env2 });
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { enabled: false }, prompts: { autoProposeUpdates: false } }, env2);
  const engine2 = fakeEngine();
  engine2.existing(env2);
  const notices2 = [];
  const tower2 = startTower({
    connect: engine2.connect,
    env: env2,
    pollMs: 60_000,
    defaultsDir: movedAgain,
    notify: async (_id, text, what) => { notices2.push({ text, what }); },
  });
  t.after(() => tower2.close());
  await tower2.ready;
  await tower2.poke();
  assert.deepEqual(notices2, []);
  writeSettings({ prompts: { autoProposeUpdates: true } }, env2);
  await tower2.poke();
  assert.deepEqual(notices2.map((n) => n.what), ['persona-review']);
});
