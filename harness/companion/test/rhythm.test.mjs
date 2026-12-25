// Segno's daily rhythm, body and home, each pinned against the Roo source it ports
// (~/.claude/roo-channel). The Roo file a test follows is named in the test.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, readState, writeSettings, writeState } from '../companion.mjs';
import { GREETINGS, RECALL_DELAY_MS, greetingText, heartbeatText, inboxWakeText, moodText, recallText, sessionAge, startControlTower,
  wakeSeedText } from '../control-tower.mjs';
import { renewCapability, clearCapability, HELD_TEMPLATE, MOOD_FRESH_MS, SEGNO_SEARCH, commitOwned, searchSegnoMemory, segnoSearchEnv, ensureHomeRepo, ensureSegnoHome, leaveMood, oldMemorySeed, readMood,
  record, segnoPaths, seedText, sentMessages, sentText, setWakeWish, readWakeWish } from '../home.mjs';
import { dreamPaths, writeJson } from '../dream/dream.mjs';
import { busyUntil, parseIcs, parseMarkdownSchedule, readSchedule, scheduleNudges, scheduleSources, showSchedule } from '../schedule.mjs';
import { worldFragment, worldText, WORLD_FEEDS } from '../world.mjs';
import { inboxWakePath, readInboxWakes } from '../inbox.mjs';
import { WAKES } from '../../pi-runtime/features/session-link/message.mjs';

const defaultsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'prompts', 'companion');
const productSkillsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'product-skills');
const productSkill = (name) => readFileSync(path.join(productSkillsDir, name, 'SKILL.md'), 'utf8');
const at = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
const HOUR = 60 * 60_000;

test('existing-home wake, recall and greetings read own mapped texts; absent extra greetings never borrow default paths', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'own-rhythm-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {};
  for (const name of ['wake', 'recall', 'greet-morning', 'greet-night']) {
    files[name] = path.join(root, `${name}.md`);
    writeFileSync(files[name], `OWN_RHYTHM_${name}`);
  }
  const env = { RUBATO_COMPANION_ID: 'other', RUBATO_COMPANION_PROMPT_FILES: JSON.stringify(files) };
  assert.equal(greetingText('morning', defaultsDir, env), 'OWN_RHYTHM_greet-morning');
  assert.equal(greetingText('night', defaultsDir, env), 'OWN_RHYTHM_greet-night');
  assert.equal(recallText(defaultsDir, env), 'OWN_RHYTHM_recall');
  assert.match(wakeSeedText({ mode: 'fresh', now: Date.now(), defaultsDir, env }), /OWN_RHYTHM_wake/);
  assert.doesNotMatch(greetingText('morning', defaultsDir, { RUBATO_COMPANION_ID: 'other' }), /notes\/held|memory\/MEMORY/);
  assert.match(greetingText('morning', defaultsDir, {}), /daily briefing/);
  assert.throws(() => greetingText('night', defaultsDir, { ...env, RUBATO_COMPANION_PROMPT_FILES: JSON.stringify({ 'greet-night': path.join(root, 'missing') }) }), /ENOENT/);
});
/** This machine's zone at a moment, as the seed and the resume line write it. */
const zone = (time) => { const m = -new Date(time).getTimezoneOffset(); const p = (n) => String(n).padStart(2, '0');
  return `UTC${m < 0 ? '-' : '+'}${p(Math.floor(Math.abs(m) / 60))}:${p(Math.abs(m) % 60)}`; };

function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-segno-rhythm-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'companion') };
}

/** An engine holding one companion conversation whose session file the test writes. */
function engineFor(env, { existing = true } = {}) {
  const sessions = new Map();
  const engine = { sessions, sessionFile: path.join(path.dirname(env.RUBATO_COMPANION_HOME), 'segno.jsonl'), commands: [] };
  writeFileSync(engine.sessionFile, JSON.stringify({ type: 'session', id: 'segno' }) + '\n');
  if (existing) {
    sessions.set('segno-1', { sessionId: 'segno-1', companion: true, status: existing === 'stored' ? 'stored' : 'idle', runtimeId: existing === 'stored' ? null : 'r-segno-1' });
    writeState({ sessionId: 'segno-1', woke: { boundary: null }, ...(existing === 'stored' ? {} : { runtimeId: 'r-segno-1' }) }, env);
  }
  engine.append = (...entries) => writeFileSync(engine.sessionFile, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n', { flag: 'a' });
  engine.busy = (busy) => { for (const row of sessions.values()) row.status = busy ? 'running' : 'idle'; };
  engine.connect = async () => {
    let attached;
    return {
      async list() { return [...sessions.values()].map((row) => ({ ...row })); },
      async create() { sessions.set('segno-1', { sessionId: 'segno-1', companion: true, status: 'stored', runtimeId: null }); return { sessionId: 'segno-1' }; },
      async attach(id) { const row = sessions.get(id); Object.assign(row, { status: row.status === 'running' ? 'running' : 'idle', runtimeId: row.runtimeId ?? `r-${id}` }); attached = id; },
      async command(command) {
        engine.commands.push(command.type);
        if (command.type === 'get_state') return { model: { provider: 'anthropic', id: 'claude-opus-5' } };
        return { sessionId: attached, sessionFile: engine.sessionFile, contextUsage: { tokens: 1000, contextWindow: 1_000_000 } };
      },
      async close() {},
    };
  };
  return engine;
}

const clockHeartbeat = { enabled: true, everyMinutes: 30, jitterMinutes: 0, quietHours: { enabled: false } };

async function towerFor(t, env, engine, start, settings = {}) {
  writeSettings({
    enabled: true,
    ...settings,
    heartbeat: { ...clockHeartbeat, ...settings.heartbeat },
    greetings: { enabled: true, ...settings.greetings },
  }, env);
  const clock = { at: start };
  const notices = [];
  const errors = [];
  const tower = startControlTower({ connect: engine.connect, env, random: () => 0.5, pollMs: 60_000, now: () => clock.at, defaultsDir,
    onError: (error) => errors.push(error), notify: async (_id, text, what) => { notices.push({ text, what }); } });
  t.after(() => tower.close());
  t.after(() => assert.deepEqual(errors, []));
  await tower.ready;
  const poke = async (time) => { clock.at = time; await tower.poke(); };
  return { tower, notices, poke, of: (what) => notices.filter((notice) => notice.what === what) };
}
const userSaid = (time) => ({ type: 'message', id: `u${time}`, timestamp: new Date(time).toISOString(), message: { role: 'user', content: 'hi', timestamp: time } });

// ── inbox wakes (user items 5b32e195, 06ebe72b: no doorbell session; the control tower wakes Segno for the listener's lines) ──

const wakeLine = (env, time, marker, itemIds, text, extra = {}) => {
  mkdirSync(path.dirname(inboxWakePath(env)), { recursive: true });
  writeFileSync(inboxWakePath(env), JSON.stringify({ v: 1, at: new Date(time).toISOString(), marker, itemIds, text, ...extra }) + '\n', { flag: 'a' });
};

test('inbox: lines within seconds of the first unread one go to Segno in one wake, once, after the window', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const k = await towerFor(t, env, engine, at(21, 10, 0), { heartbeat: { enabled: false }, greetings: { enabled: false } });
  const s = (minute, second) => at(21, 10, minute) + second * 1000;
  wakeLine(env, s(1, 10), 'b-1', ['i1'], '운영팀: 운영지출 승인 부탁드립니다.');
  await k.poke(s(1, 12));
  wakeLine(env, s(1, 15), 'b-2', ['i2'], '운영팀: @사용자 @Robin');
  await k.poke(s(1, 20));
  assert.equal(k.of('inbox').length, 0, 'the window is still open');
  await k.poke(s(1, 40));
  assert.deepEqual(k.of('inbox').map((notice) => notice.text), [inboxWakeText([
    { marker: 'b-1', itemIds: ['i1'], text: '운영팀: 운영지출 승인 부탁드립니다.' }, { marker: 'b-2', itemIds: ['i2'], text: '운영팀: @사용자 @Robin' }], s(1, 40))],
  'a message and its tag line wake Segno together, well within a minute');
  assert.match(k.of('inbox')[0].text, /^INBOX marker=b-1,b-2 items=i1,i2 now="/);
  await k.poke(at(21, 10, 30));
  assert.equal(k.of('inbox').length, 1, 'each line wakes once');
  wakeLine(env, s(31, 0), 'b-3', ['i3'], '운영팀: 네 감사합니다');
  await k.poke(s(31, 50));
  assert.match(k.of('inbox')[1]?.text ?? '', /^INBOX marker=b-3 items=i3 /, 'a later line is its own wake, again within a minute');
});

test('inbox: lines over an hour old are not woken for, fresh ones are even from before the control tower first looked; a half line waits; a cut file is read again', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  wakeLine(env, at(21, 8, 30), 'old', ['i0'], '오래된 거');
  const k = await towerFor(t, env, engine, at(21, 10, 0), { heartbeat: { enabled: false }, greetings: { enabled: false } });
  await k.poke(at(21, 10, 1));
  assert.equal(k.of('inbox').length, 0, 'a line from an hour and a half ago waits in the inbox, no wake');
  assert.equal(readState(env).inboxWake.offset, readInboxWakes(0, env).end, 'and the control tower reads past it');
  writeFileSync(inboxWakePath(env), JSON.stringify({ v: 1, at: new Date(at(21, 10, 2)).toISOString(), marker: 'b-3', itemIds: ['i3'], text: '반' }), { flag: 'a' });
  await k.poke(at(21, 10, 20));
  assert.equal(k.of('inbox').length, 0, 'no newline yet');
  writeFileSync(inboxWakePath(env), '\n', { flag: 'a' });
  await k.poke(at(21, 10, 21));
  assert.equal(k.of('inbox').length, 1);
  writeFileSync(inboxWakePath(env), '');
  wakeLine(env, at(21, 11, 0), 'b-4', ['i4'], '새 파일');
  await k.poke(at(21, 11, 10));
  assert.match(k.of('inbox')[1].text, /marker=b-4 items=i4/);
});

test('inbox: the listener may start first — a line written before the control tower ever looked still wakes Segno', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  wakeLine(env, at(21, 9, 58), 'early', ['i9'], '수진: @사용자 먼저 온 거');
  const k = await towerFor(t, env, engine, at(21, 10, 0), { heartbeat: { enabled: false }, greetings: { enabled: false } });
  await k.poke(at(21, 10, 3));
  assert.match(k.of('inbox')[0]?.text ?? '', /marker=early items=i9/);
});

test('inbox: switched off the lines wait; legacy unclassified and urgent wakes steer busy turns while explicitly routine wakes wait for idle (H2)', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const k = await towerFor(t, env, engine, at(21, 10, 0), { heartbeat: { enabled: false }, greetings: { enabled: false } });
  await k.poke(at(21, 10, 0));
  writeSettings({ enabled: false }, env);
  wakeLine(env, at(21, 10, 1), 'b-5', ['i5'], '꺼져 있을 때');
  await k.poke(at(21, 10, 30));
  assert.equal(k.of('inbox').length, 0);
  writeSettings({ enabled: true }, env);
  engine.busy(true);
  await k.poke(at(21, 10, 40));
  assert.match(k.of('inbox')[0].text, /marker=b-5/, 'legacy unclassified tag wakes still join the running turn');
  assert.equal(readInboxWakes(0, env).end, readState(env).inboxWake.offset);
  // Legacy unclassified wake still waits for the 30s merge window before delivering while busy.
  wakeLine(env, at(21, 10, 41) + 50_000, 'b-6', ['i6'], '일하는 중에 또');
  await k.poke(at(21, 10, 41) + 60_000);
  assert.equal(k.of('inbox').length, 1, 'inside the 30 s window it still waits for the lines that follow');
  await k.poke(at(21, 10, 41) + 85_000);
  assert.match(k.of('inbox')[1].text, /marker=b-6/);

  // Explicitly routine wakes (class: 'act'/'info' or urgent: false) queue while busy and deliver once idle.
  wakeLine(env, at(21, 12, 0), 'r-1', ['r1'], 'routine follow-up', { class: 'act' });
  await k.poke(at(21, 12, 40));
  assert.equal(k.of('inbox').length, 2, 'explicitly routine wake must not steer a busy turn');
  engine.busy(false);
  await k.poke(at(21, 12, 41));
  assert.equal(k.of('inbox').length, 3);
  assert.match(k.of('inbox')[2].text, /marker=r-1/);

  // Explicitly urgent wakes steer immediately while busy and bypass the 30s merge window.
  engine.busy(true);
  wakeLine(env, at(21, 13, 0), 'u-1', ['u1'], 'urgent outage', { urgent: true });
  await k.poke(at(21, 13, 1));
  assert.equal(k.of('inbox').length, 4);
  assert.match(k.of('inbox')[3].text, /marker=u-1/);
});

test('inbox: the wake kind is one the engine accepts, and Segno\'s rules say what an INBOX line is', () => {
  assert.ok(WAKES.includes('inbox'));
  const records = productSkill('companion-records');
  assert.match(records, /pings the user in a linked work channel.*`INBOX` line.*within 30 seconds batch together with their IDs and contents/);
  assert.match(records, /Other items queue quietly for my own-time checks/);
});

// ── greetings (cron-prompts/night.md, morning.md; cron-launchd-dispatch.sh; heartbeat-tick.sh missed_greet_slot) ──

test('greetings: night at 00:07 and morning at 09:07, each once a day, as a greeting wake with its text', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const k = await towerFor(t, env, engine, at(20, 23, 50), { heartbeat: { enabled: false } });
  await k.poke(at(21, 0, 6));
  assert.equal(k.of('greeting').length, 0, '00:06 is too early');
  await k.poke(at(21, 0, 7));
  await k.poke(at(21, 0, 30));
  assert.deepEqual(k.of('greeting').map((notice) => notice.text), [greetingText('night', defaultsDir)]);
  await k.poke(at(21, 9, 7));
  await k.poke(at(21, 9, 40));
  assert.deepEqual(k.of('greeting').map((notice) => notice.text), [greetingText('night', defaultsDir), greetingText('morning', defaultsDir)]);
  assert.deepEqual(readState(env).greeted, { night: '2026-10-21', morning: '2026-10-21' });
  assert.match(greetingText('night', defaultsDir), /diary/);
  assert.match(greetingText('morning', defaultsDir), /daily briefing/, 'the daily report rides on the morning greeting (user item 4c0b0f00)');
});

test('greetings: a busy companion catches up even with Own Time off', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const k = await towerFor(t, env, engine, at(20, 23, 50), { heartbeat: { enabled: false } });
  engine.busy(true);
  await k.poke(at(21, 0, 7));
  assert.equal(k.of('greeting').length, 0);
  engine.busy(false);
  await k.poke(at(21, 0, 40));
  assert.equal(k.of('greeting').length, 1, 'still inside 00:07–01:00');
  engine.busy(true);
  await k.poke(at(21, 9, 7));
  await k.poke(at(21, 10, 1));
  engine.busy(false);
  await k.poke(at(21, 10, 2));
  assert.equal(k.of('greeting').length, 2, 'the missed greeting has its own wake');
});

test('greetings: missed greetings are independent of Own Time, once per window', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  engine.append(userSaid(at(20, 22)));
  const k = await towerFor(t, env, engine, at(21, 1, 5), { heartbeat: { enabled: false } });
  await k.poke(at(21, 2));
  await k.poke(at(21, 10, 30));
  assert.deepEqual(k.of('greeting').map(n => n.text), [greetingText('night', defaultsDir), greetingText('morning', defaultsDir)]);
  assert.equal(readState(env).greeted.night, '2026-10-21');
});

test('greetings: a catch-up whose send failed is not spent; the next poll tries again', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  engine.append(userSaid(at(20, 22)));
  writeSettings({ enabled: true, heartbeat: clockHeartbeat, greetings: { enabled: true } }, env);
  const clock = { at: at(21, 1, 5) };
  const sent = [];
  let fail = true;
  const errors = [];
  const tower = startControlTower({ connect: engine.connect, env, random: () => 0.5, pollMs: 60_000, now: () => clock.at, defaultsDir, onError: (error) => errors.push(error),
    notify: async (_id, text, what) => { if (fail && what === 'greeting') throw new Error('engine busy'); sent.push({ text, what }); } });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(errors.length, 1);
  assert.equal(readState(env).greeted?.night, undefined, 'not marked: it never went');
  fail = false;
  clock.at = at(21, 2); await tower.poke();
  assert.equal(sent.at(-1).what, 'greeting');
  assert.equal(readState(env).greeted.night, '2026-10-21');
});

test('greetings: active conversation postpones a missed greeting until its window closes', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  engine.append(userSaid(at(21, 9, 55)));
  const k = await towerFor(t, env, engine, at(21, 10));
  assert.equal(k.of('heartbeat').length, 0);
  await k.poke(at(21, 14));
  assert.equal(k.of('greeting').length, 0);
});

test('greetings: switched off, neither the scheduled greeting nor its catch-up comes', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const k = await towerFor(t, env, engine, at(20, 23, 50), { greetings: { enabled: false } });
  for (const time of [at(21, 0, 7), at(21, 1), at(21, 9, 7), at(21, 10)]) await k.poke(time);
  assert.equal(k.of('greeting').length, 0);
  assert.ok(k.of('heartbeat').every((notice) => !/greet_/.test(notice.text)));
});

test('greetings: the windows are Roo\'s — 00:07 / 01–04 and 09:07 / 10–14', () => {
  assert.deepEqual({ ...GREETINGS.night }, { hour: 0, minute: 7, catchUpFrom: 1, until: 4, file: 'greet-night.pi.md', action: 'greet_night' });
  assert.deepEqual({ ...GREETINGS.morning }, { hour: 9, minute: 7, catchUpFrom: 10, until: 14, file: 'greet-morning.pi.md', action: 'greet_morning' });
});

// ── wake wish exceptions (heartbeat-tick.sh wake_wish_decision; user item 0b210d57) ──

test('quiet hours hold document reports but deliver explicit alarms', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const k = await towerFor(t, env, engine, at(21, 2), { heartbeat: { enabled: false, quietHours: { enabled: true } }, greetings: { enabled: false } });
  setWakeWish({ target: '02:11', reason: '다시 보기' }, { now: at(21, 2), env });
  const report = path.join(env.HOME, 'report.md');
  writeFileSync(report, 'A report');
  writeJson(dreamPaths(env).state, { docsReport: { report, runId: 'run-id' } });
  await k.poke(at(21, 2, 1));
  assert.equal(k.notices.length, 0);
  assert.equal(readState(env).docsReportSeen, undefined);
  assert.ok(readWakeWish(env));
  await k.poke(at(21, 2, 11));
  await k.poke(at(21, 2, 12));
  assert.match(k.notices[0].text, /reason=wake_wish/);
  await k.poke(at(21, 9));
  assert.match(k.notices[1].text, /^DOCS_REPORT /);
  assert.equal(readState(env).docsReportSeen, 'run-id');
  assert.equal(readWakeWish(env), undefined);
  assert.equal(k.notices.length, 2);
});

test('wake wish: a schedule nudge still comes', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const file = path.join(env.HOME, 'plan.md');
  writeFileSync(file, '## 2026-10-21\n- 14:00 Interview\n');
  const k = await towerFor(t, env, engine, at(21, 10, 50), { schedule: { sources: [{ location: file }] } });
  setWakeWish({ target: '15:00', reason: '오후에' }, { now: at(21, 10, 50), env });
  await k.poke(at(21, 11, 30));
  const text = k.of('schedule').at(-1)?.text ?? '';
  assert.match(text, /\nSCHEDULE_DUE 3시간 전: 10\/21 14:00 Interview \(2시간 30분 남음, plan\.md\)/);
  assert.notEqual(readWakeWish(env), undefined);
});

// ── schedule nudges (scripts/career-schedule.py, made general: any calendar or schedule file) ──

const PLAN = `# My plan

## 2026-10-20
- Pick up the parcel

## 2026-10-21 (Wed)
- 14:00 Interview at the studio
- 23:59 Report due
- Call home

Notes at the end are ignored.
`;
// The older generated file a user may already have: a compatibility reading.
const GENERATED = `# 일정표

2026-10-20 05:20 기준. \`schedule.py\`가 만든다.

## 한눈에 (앞으로 14일)

| 날 | 낼 것 |
|---|---|
| 10/20(화) | 무엇 |

# 날마다 자세히

## 10/20(화)

- 내기 1. [대기업] 네이버 (마감 10/21 23:59) · 핏 중 · 자소서 없음
- 시각 없음  쓰기: kt ds (마감 10/22)

## 10/21(수)

- 14:00  DN솔루션즈 AX 지원서 마감 · 지원 예정
- 23:59  네이버 지원서 마감 · 지원 예정
`;
const ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0',
  'BEGIN:VEVENT', 'UID:1', 'DTSTART:20261021T050000Z', 'SUMMARY:Dentist', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:2', 'DTSTART;VALUE=DATE:20261021', 'SUMMARY:Holiday', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:3', 'DTSTART;TZID=America/New_York:20261021T090000', 'SUMMARY:Standup NY', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:4', 'DTSTART:20261007T100000', 'RRULE:FREQ=WEEKLY;BYDAY=WE', 'EXDATE:20261014T100000', 'SUMMARY:Weekly sync', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:5', 'DTSTART:20261021T120000', 'STATUS:CANCELLED', 'SUMMARY:Cancelled lunch', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:6', 'DTSTART:20261021T180000', 'SUMMARY:Long title', ' folded', 'END:VEVENT',
  'END:VCALENDAR'].join('\r\n');

test('schedule: the documented markdown format — a day heading, timed and all-day items, everything else ignored', () => {
  assert.deepEqual(parseMarkdownSchedule(PLAN).map(({ at: _at, ...item }) => item), [
    { date: '2026-10-20', text: 'Pick up the parcel' },
    { date: '2026-10-21', time: '14:00', text: 'Interview at the studio' },
    { date: '2026-10-21', time: '23:59', text: 'Report due' },
    { date: '2026-10-21', text: 'Call home' },
  ]);
  assert.equal(parseMarkdownSchedule(PLAN)[1].at, at(21, 14));
});

test('schedule: an older generated file still reads (compatibility), its table and untimed lines included', () => {
  assert.deepEqual(parseMarkdownSchedule(GENERATED).map(({ at: _at, ...item }) => item), [
    { date: '2026-10-20', text: '내기 1. [대기업] 네이버 (마감 10/21 23:59)' },
    { date: '2026-10-20', text: '쓰기: kt ds (마감 10/22)' },
    { date: '2026-10-21', time: '14:00', text: 'DN솔루션즈 AX 지원서 마감' },
    { date: '2026-10-21', time: '23:59', text: '네이버 지원서 마감' },
  ]);
});

test('schedule: an ICS calendar — UTC, all-day, a named zone, a weekly rule with an exception, cancelled and folded lines', () => {
  const items = parseIcs(ICS, { from: at(20, 0), to: at(23, 0) });
  const text = (name) => items.find((item) => item.text === name);
  assert.equal(text('Dentist').at, Date.UTC(2026, 9, 21, 5));
  assert.deepEqual(text('Holiday'), { date: '2026-10-21', text: 'Holiday' });
  assert.equal(text('Standup NY').at, Date.UTC(2026, 9, 21, 13), '09:00 in New York is 13:00 UTC in October');
  assert.deepEqual(items.filter((item) => item.text === 'Weekly sync').map((item) => item.date), ['2026-10-21'], 'the rule repeats on Wednesday');
  assert.equal(parseIcs(ICS, { from: at(13, 0), to: at(15, 0) }).some((item) => item.text === 'Weekly sync'), false, 'EXDATE removes 10-14');
  assert.equal(text('Cancelled lunch'), undefined);
  assert.equal(text('Long titlefolded')?.time, '18:00');
});

test('schedule: SCHEDULE_DUE three hours and one hour before every timed item, once per window, from every source', async (t) => {
  const env = sandbox(t);
  mkdirSync(env.RUBATO_COMPANION_HOME, { recursive: true });
  const localIcs = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'DTSTART:20261021T150000', 'SUMMARY:Dentist', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const sources = [{ kind: 'markdown', location: '/plan.md' }, { kind: 'ics', location: '/cal.ics' }];
  const readFile = (file) => (file.endsWith('.ics') ? localIcs : PLAN);
  const run = (time) => scheduleNudges({ sources, now: time, env, readFile });
  assert.deepEqual(await run(at(21, 10, 30)), [], 'three and a half hours before the first: nothing');
  assert.deepEqual(await run(at(21, 11, 10)), [
    'SCHEDULE_DUE 3시간 전: 10/21 14:00 Interview at the studio (2시간 50분 남음, plan.md)',
    'SCHEDULE 줄은 사용자 일정 찌름 신호야. 말할지·어떻게 말할지는 내가 정해.']);
  assert.deepEqual(await run(at(21, 11, 40)), [], 'the same window does not come twice');
  assert.equal((await run(at(21, 12, 30)))[0], 'SCHEDULE_DUE 3시간 전: 10/21 15:00 Dentist (2시간 30분 남음, cal.ics)', 'the calendar nudges too');
  assert.match((await run(at(21, 13, 5)))[0], /^SCHEDULE_DUE 1시간 전: 10\/21 14:00 Interview at the studio \(55분 남음/);
  assert.equal((await run(at(21, 14, 1))).some((line) => line.includes('Interview')), false, 'past items are quiet');
});

test('schedule: the older file nudges its timed deadlines exactly as before', async (t) => {
  const env = sandbox(t);
  mkdirSync(env.RUBATO_COMPANION_HOME, { recursive: true });
  const lines = await scheduleNudges({ sources: [{ location: '/일정표.md' }], now: at(21, 11, 10), env, readFile: () => GENERATED });
  assert.equal(lines[0], 'SCHEDULE_DUE 3시간 전: 10/21 14:00 DN솔루션즈 AX 지원서 마감 (2시간 50분 남음, 일정표.md)');
});

test('schedule: SCHEDULE_NIGHT once between 22 and 23 when tomorrow has items', async (t) => {
  const env = sandbox(t);
  mkdirSync(env.RUBATO_COMPANION_HOME, { recursive: true });
  const run = (time) => scheduleNudges({ sources: [{ location: '/plan.md' }], now: time, env, readFile: () => PLAN });
  assert.deepEqual(await run(at(20, 21, 30)), []);
  assert.equal((await run(at(20, 22, 10)))[0], 'SCHEDULE_NIGHT 내일 10/21 목록 건넬 때야 (시각 있는 것 2 · 종일 1): user_schedule 도구로 tomorrow');
  assert.deepEqual(await run(at(20, 23, 10)), [], 'once a day');
});

test('schedule: a source that cannot be read warns once a day for itself; the others still nudge; none set means nothing', async (t) => {
  const env = sandbox(t);
  mkdirSync(env.RUBATO_COMPANION_HOME, { recursive: true });
  const sources = [{ location: path.join(env.HOME, 'missing.md') }, { location: 'https://cal.example/u.ics' }, { location: '/plan.md' }];
  const readFile = (file) => { if (file.endsWith('plan.md')) return PLAN; throw Object.assign(new Error('nope'), { code: 'ENOENT' }); };
  const fetchImpl = async () => new Response('down', { status: 503 });
  const first = await scheduleNudges({ sources, now: at(21, 11, 10), env, readFile, fetchImpl });
  assert.deepEqual(first.filter((line) => line.startsWith('SCHEDULE_WARN')), [
    'SCHEDULE_WARN 일정 출처를 못 읽어서 그 일정은 챙기지 못하고 있어: missing.md (ENOENT)',
    'SCHEDULE_WARN 일정 출처를 못 읽어서 그 일정은 챙기지 못하고 있어: cal.example (HTTP 503)']);
  assert.ok(first.some((line) => line.startsWith('SCHEDULE_DUE 3시간 전: 10/21 14:00 Interview')));
  const again = await scheduleNudges({ sources, now: at(21, 12), env, readFile, fetchImpl });
  assert.equal(again.some((line) => line.startsWith('SCHEDULE_WARN')), false);
  assert.deepEqual(await scheduleNudges({ now: at(21, 12), env }), []);
});

test('schedule: a calendar address is fetched (webcal as https) and reused for ten minutes', async (t) => {
  const env = sandbox(t);
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return new Response(ICS); };
  const sources = [{ location: 'webcal://cal.example/reuse-test.ics' }];
  const first = await readSchedule({ sources, now: at(21, 9), env, fetchImpl });
  assert.ok(first.items.some((item) => item.text === 'Dentist' && item.source === 'cal.example'));
  await readSchedule({ sources, now: at(21, 9, 5), env, fetchImpl });
  await readSchedule({ sources, now: at(21, 9, 20), env, fetchImpl });
  assert.deepEqual(calls, ['https://cal.example/reuse-test.ics', 'https://cal.example/reuse-test.ics']);
});

test('schedule: show lists today and tomorrow by the real date across sources, and says what could not be read', async () => {
  const shown = await showSchedule('both', { sources: [{ location: '/plan.md' }, { location: '/gone.md' }], now: at(21, 8),
    readFile: (file) => { if (file.endsWith('plan.md')) return PLAN; throw Object.assign(new Error('x'), { code: 'ENOENT' }); } });
  assert.match(shown, /^출처: plan\.md, gone\.md\n못 읽음: gone\.md \(ENOENT\)/);
  assert.match(shown, /## 오늘 10\/21\(수\)\n- 14:00 Interview at the studio · plan\.md\n- 23:59 Report due · plan\.md\n- 종일 Call home · plan\.md/);
  assert.match(shown, /## 내일 10\/22\(목\)\n\(잡힌 것 없음\)/);
  assert.match(await showSchedule('today', { sources: [] }), /출처가 아직 없어/);
});

test('schedule: sources come from settings — an older single path migrates; ~ is the home; kinds are inferred', async (t) => {
  const env = sandbox(t);
  mkdirSync(env.RUBATO_COMPANION_HOME, { recursive: true });
  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'settings.json'), JSON.stringify({ career: { schedule: '~/plan.md' } }));
  assert.deepEqual(scheduleSources(env), [{ kind: 'markdown', location: '~/plan.md' }]);
  writeSettings({ schedule: { sources: [{ location: 'https://cal.example/a.ics' }, { location: '~/plan.md', name: 'My plan' }, { location: '~/plan.md' }] } }, env);
  assert.deepEqual(scheduleSources(env), [{ kind: 'ics', location: 'https://cal.example/a.ics' }, { kind: 'markdown', location: '~/plan.md', name: 'My plan' }]);
  writeFileSync(path.join(env.HOME, 'plan.md'), PLAN);
  const { items } = await readSchedule({ sources: [{ kind: 'markdown', location: '~/plan.md' }], now: at(21, 8), env });
  assert.ok(items.some((item) => item.text === 'Report due'));
});

test('schedule: a reminder arrives on its own during an active conversation', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  writeFileSync(path.join(env.HOME, 'plan.md'), PLAN);
  engine.append(userSaid(at(20, 21, 50)));
  const k = await towerFor(t, env, engine, at(20, 21, 50), { schedule: { sources: [{ location: '~/plan.md' }] } });
  await k.poke(at(20, 22));
  const [line, nudge] = k.of('schedule').at(-1).text.split('\n');
  assert.match(line, /^SCHEDULE now=/);
  assert.equal(k.of('heartbeat').length, 0);
  assert.match(nudge, /^SCHEDULE_NIGHT 내일 10\/21/);
});

test('schedule: nudges still fire on their own when Heartbeat is off (#73)', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  writeFileSync(path.join(env.HOME, 'plan.md'), PLAN);
  const k = await towerFor(t, env, engine, at(20, 22, 10), {
    heartbeat: { enabled: false },
    greetings: { enabled: false },
    schedule: { sources: [{ location: '~/plan.md' }] },
  });
  assert.equal(k.of('heartbeat').length, 0, 'heartbeat stays off');
  assert.equal(k.of('schedule').length, 1, 'night schedule preview still arrives');
  const [head, night] = k.of('schedule')[0].text.split('\n');
  assert.match(head, /^SCHEDULE now="[^"]+"$/);
  assert.match(night, /^SCHEDULE_NIGHT 내일 10\/21/);

  // Next morning 3h before 14:00 Interview -> arrives without Heartbeat, and once per window.
  await k.poke(at(21, 11, 10));
  assert.equal(k.of('schedule').length, 2);
  assert.match(k.of('schedule')[1].text, /\nSCHEDULE_DUE 3시간 전: 10\/21 14:00 Interview/);
  await k.poke(at(21, 11, 25));
  assert.equal(k.of('schedule').length, 2, 'already-sent window does not repeat');
  await k.poke(at(21, 13, 5));
  assert.equal(k.of('schedule').length, 3);
  assert.match(k.of('schedule')[2].text, /\nSCHEDULE_DUE 1시간 전: 10\/21 14:00 Interview/);
  assert.equal(k.of('heartbeat').length, 0);
});

// ── waking up (scripts/session-start-hook.sh, pi-roo/roo-runtime.ts, skills wake and recall) ──

test('wake: a conversation the control tower creates opens with the seed, and one recall follows once the wake turn has rested ten seconds', async (t) => {
  const env = sandbox(t);
  ensureSegnoHome(env); // Returning home, replacement conversation: normal wake and recall.
  const engine = engineFor(env, { existing: false });
  const k = await towerFor(t, env, engine, at(20, 15), { heartbeat: { enabled: false } });
  const [wake] = k.of('wake');
  assert.ok(wake.text.startsWith(`I just woke up. It’s me, Segno.\n\n## Time and elapsed time\nNow: 2026-10-20 15:00 ${zone(at(20, 15))} (Tue)\nNo previous window — first wake`));
  assert.match(wake.text, /## Current model\nanthropic\/claude-opus-5\n\n## Mood at bedtime\nNO_MOOD\n\n— My eyes are open. Right now I…\n\n# Waking up/);
  engine.busy(true);
  await k.poke(at(20, 15) + 20_000);
  engine.busy(false);
  await k.poke(at(20, 15) + 25_000);
  assert.equal(k.of('recall').length, 0, 'the wake turn ended five seconds ago');
  await k.poke(at(20, 15) + 20_000 + RECALL_DELAY_MS + 1000);
  assert.deepEqual(k.of('recall').map((notice) => notice.text), [recallText(defaultsDir)]);
  await k.poke(at(20, 15, 5));
  assert.equal(k.of('recall').length, 1, 'exactly one');
  assert.equal(k.of('wake').length, 1);
});

test('wake: a new window in the session file wakes fresh, with how long since the last window\'s last moment', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  engine.append(userSaid(at(20, 22)));
  const k = await towerFor(t, env, engine, at(21, 2), { heartbeat: { enabled: false } });
  assert.equal(k.of('wake').length, 0, 'what was already there is not woken for');
  engine.append({ type: 'message', id: 'a1', timestamp: new Date(at(21, 2, 1)).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '잘게' }] } },
    { type: 'compaction', id: 'w2', timestamp: new Date(at(21, 2, 2)).toISOString(), details: { source: 'rubato-history-notes-v1', window: { windowId: 'w2' } } });
  leaveMood('오늘은 좀 뿌듯하게 잠들어', { now: at(21, 2, 1), env });
  await k.poke(at(21, 2, 3));
  const [wake] = k.of('wake');
  assert.ok(wake.text.startsWith(`I just woke up. It’s me, Segno.\n\n## Time and elapsed time\nNow: 2026-10-21 02:03 ${zone(at(21, 2, 3))} (Wed)\nPrevious window: just now (2m ago) — a blink`));
  assert.match(wake.text, /## Mood at bedtime\n2m ago \(10-21 02:01\) I left this line at bedtime:\n> 오늘은 좀 뿌듯하게 잠들어/);
  await k.poke(at(21, 2, 4));
  assert.equal(k.of('recall').length, 1, 'a new window gets its recall');
});

test('wake: a compaction wakes with the compact seed and no recall; a seen boundary never wakes twice', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const k = await towerFor(t, env, engine, at(21, 3), { heartbeat: { enabled: false } });
  engine.append({ type: 'message', id: 'c1', timestamp: new Date(at(21, 3, 1)).toISOString(), message: { role: 'assistant',
    content: [{ type: 'providerNative', subtype: 'compaction', raw: { type: 'compaction', content: 'summary' } }, { type: 'text', text: 'ok' }] } });
  await k.poke(at(21, 3, 2));
  assert.equal(k.of('wake').length, 1);
  assert.ok(k.of('wake')[0].text.startsWith('I caught my breath after compaction. It’s me, Segno.'));
  assert.match(k.of('wake')[0].text, /— Right now I…\n\n# Waking up/);
  for (const time of [at(21, 3, 3), at(21, 3, 10)]) await k.poke(time);
  assert.equal(k.of('recall').length, 0, 'Roo recalls only after a fresh start');
  assert.equal(k.of('wake').length, 1);
});

test('wake: a compaction while the fresh recall waits does not cancel it (roo-runtime.ts keeps pendingFreshRecall)', async (t) => {
  const env = sandbox(t);
  ensureSegnoHome(env); // Returning home, replacement conversation: normal wake and recall.
  const engine = engineFor(env, { existing: false });
  const k = await towerFor(t, env, engine, at(20, 15), { heartbeat: { enabled: false } });
  assert.equal(k.of('wake').length, 1);
  engine.append({ type: 'message', id: 'c1', timestamp: new Date(at(20, 15) + 3000).toISOString(), message: { role: 'assistant',
    content: [{ type: 'providerNative', subtype: 'compaction', raw: { type: 'compaction', content: 's' } }] } });
  await k.poke(at(20, 15) + 4000);
  assert.ok(k.of('wake')[1].text.startsWith('I caught my breath after compaction'));
  await k.poke(at(20, 15) + 4000 + RECALL_DELAY_MS + 1000);
  assert.equal(k.of('recall').length, 1, 'the recall still comes, once');
});

test('wake: reloading the same window after an engine restart does not start a new turn', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env, { existing: 'stored' });
  const k = await towerFor(t, env, engine, at(21, 9, 30), { heartbeat: { enabled: false } });
  assert.equal(k.of('wake').length, 0, 'no resume turn on restart');
  await k.poke(at(21, 9, 31));
  await k.poke(at(21, 9, 40));
  assert.equal(k.of('recall').length, 0, 'no recall after a reload');
  assert.equal(k.of('wake').length, 0);
});

test('wake: a restart before a pending fresh recall still delivers the recall without a resume turn', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env, { existing: 'stored' });
  writeState({ woke: { boundary: null, pending: 'recall', at: at(21, 9, 29) } }, env);
  const k = await towerFor(t, env, engine, at(21, 9, 30), { heartbeat: { enabled: false }, greetings: { enabled: false } });
  await k.poke(at(21, 9, 40));
  assert.deepEqual(k.notices.map((notice) => notice.what), ['recall']);
  assert.equal(readState(env).woke.pending, undefined);
});

test('wake: a restart where another client loaded the conversation into a new runtime does not start a turn', async (t) => {
  const env = sandbox(t);
  const engine = engineFor(env);
  // The app opened it first after an engine restart: loaded, but in a runtime the control tower has not seen.
  engine.sessions.get('segno-1').runtimeId = 'r-new';
  const k = await towerFor(t, env, engine, at(21, 11), { heartbeat: { enabled: false }, greetings: { enabled: false } });
  assert.equal(k.of('wake').length, 0, 'no resume turn when another client loaded the new runtime');
  const again = await towerFor(t, env, engine, at(21, 11, 5), { heartbeat: { enabled: false }, greetings: { enabled: false } });
  assert.equal(again.of('wake').length, 0, 'still no wake on control tower restart');
});

test('wake: the seed says when the heartbeat is off (session-start-hook.sh heartbeat_pause_note)', () => {
  const text = wakeSeedText({ mode: 'fresh', now: at(21, 9), before: at(21, 1), model: 'x/y', heartbeatOff: true, defaultsDir });
  assert.match(text, /Previous window: 8h ago — woke from a nap \(check the date above; it may be the same day\)\nOwn Time off/);
});

test("wake: session-age.sh's lengths of sleep", () => {
  const now = at(21, 23);
  const said = (before) => sessionAge(now, before).split('\n')[1];
  assert.equal(said(now - 5 * 60_000), "Previous window: just now (5m ago) — a blink, still the same conversation, not yesterday");
  assert.equal(said(now - 30 * 60_000), 'Previous window: 30m ago — a short doze');
  assert.equal(said(now - 3 * HOUR), "Previous window: 3h ago — woke from a rest (check the date above; it may be the same day)");
  assert.equal(said(now - 30 * HOUR), 'Previous window: about a day ago — a full sleep (around yesterday)');
  assert.equal(said(now - 72 * HOUR), 'Previous window: 3 days ago — a long break');
});

test('mood: one line kept six hours (leave-mood.sh, recall-mood.sh), written with companion_record kind mood', (t) => {
  const env = sandbox(t);
  record('mood', '가방 속에서 잠들어', { at: at(21, 1), env });
  assert.deepEqual(readMood({ now: at(21, 3), env }), { note: '가방 속에서 잠들어', at: at(21, 1) });
  assert.equal(readMood({ now: at(21, 1) + MOOD_FRESH_MS + 1, env }), undefined);
  assert.equal(moodText(readMood({ now: at(21, 3), env }), at(21, 3)), '2h ago (10-21 01:00) I left this line at bedtime:\n> 가방 속에서 잠들어');
  assert.equal(moodText(undefined, at(21, 3)), 'NO_MOOD');
});

// ── home history (scripts/commit-owned.sh) ──

test('history: the home is a git repository of memory/, notes/ and prompt/ only, and a commit takes only the named files', (t) => {
  const env = sandbox(t);
  ensureSegnoHome(env);
  const { home } = segnoPaths(env);
  mkdirSync(path.join(home, 'messenger'), { recursive: true });
  writeFileSync(path.join(home, 'messenger', 'secret.json'), '{"token":"x"}');
  writeFileSync(path.join(home, 'settings.json'), '{}');
  assert.deepEqual(ensureHomeRepo(env), { created: true });
  assert.deepEqual(ensureHomeRepo(env), { created: false });
  const tracked = () => execFileSync('git', ['ls-files'], { cwd: home, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(tracked(), ['.gitignore', 'notes/held.md']);
  record('daily', '오늘 한 일', { at: at(21, 9), env });
  record('diary', '오늘의 나', { heading: '아침', at: at(21, 9), env });
  const done = commitOwned(['memory/2026-10-21.md'], 'daily: 오늘', { env });
  assert.equal(done.committed, true);
  assert.deepEqual(done.files, ['memory/2026-10-21.md']);
  assert.deepEqual(tracked(), ['.gitignore', 'memory/2026-10-21.md', 'notes/held.md'], 'the diary was not named, so it waits');
  assert.deepEqual(commitOwned(['memory/2026-10-21.md'], 'again', { env }), { committed: false, files: [] });
  assert.throws(() => commitOwned(['messenger/secret.json'], 'no', { env }), /outside the history/);
  // Roo commit-owned.sh: directories are not exact file paths. Another hand's edit in the same folder stays out.
  record('daily', '다른 세션이 쓰는 중', { at: at(22, 9), env });
  assert.throws(() => commitOwned(['memory/'], 'no', { env }), /folder is not a file/);
  assert.throws(() => commitOwned(['memory'], 'no', { env }), /folder is not a file|outside the history/);
  assert.throws(() => commitOwned(['memory/diary'], 'no', { env }), /folder is not a file/);
  assert.deepEqual(commitOwned(['memory/*.md'], 'glob', { env }), { committed: false, files: [] }, 'a pattern is a literal name that does not exist');
  assert.equal(execFileSync('git', ['status', '--porcelain', '--', 'memory/2026-10-22.md'], { cwd: home, encoding: 'utf8' }).trim(), '?? memory/2026-10-22.md');
  assert.throws(() => commitOwned(['../x'], 'no', { env }), /not inside the home/);
  assert.equal(execFileSync('git', ['log', '-1', '--format=%s'], { cwd: home, encoding: 'utf8' }).trim(), 'daily: 오늘');
});

test('held: the home starts with Roo\'s held list in two places, and a list Segno keeps is never replaced', (t) => {
  const env = sandbox(t);
  ensureSegnoHome(env);
  const file = segnoPaths(env).held;
  assert.equal(readFileSync(file, 'utf8'), HELD_TEMPLATE);
  assert.match(HELD_TEMPLATE, /## Dated\n\n## Handed over/);
  writeFileSync(file, '# 챙길 거\n\n## 날짜 있는 거\n- 10/23 보고서\n');
  ensureSegnoHome(env);
  assert.match(readFileSync(file, 'utf8'), /10\/23 보고서/);
});

// ── alone-time hands (random-memory.sh, random-world.sh, sent.sh) ──

function seedHome(t) {
  const env = sandbox(t);
  ensureSegnoHome(env);
  const { memory, diary } = segnoPaths(env);
  writeFileSync(path.join(memory, '2026-08-01.md'), '## 10:00\n오래된 아침\n\n## [메타] 11:00\n검색해 본 얘기\n');
  writeFileSync(path.join(diary, '2026-08-02.md'), '## 밤: 비 오는 날\n빗소리 들으며 기다렸어\n');
  writeFileSync(path.join(memory, '2026-10-19.md'), '## 09:00\n어제 일\n');
  writeFileSync(path.join(memory, 'us.md'), '# 우리\n\n## 지금\n- 아침엔 커피\n\n## 이야기\n### 첫 텔레그램\n처음 말 건 날\n');
  return env;
}

test('seed: one time in three, only records older than thirty days and canonical stories, never [메타]', (t) => {
  const env = seedHome(t);
  assert.equal(oldMemorySeed({ now: at(21, 9), env, random: () => 0.5 }), undefined, 'the dice said no (2/3)');
  assert.equal(seedText(undefined), 'NO_SEED');
  const seen = new Set();
  for (let i = 0; i < 40; i += 1) {
    rmSync(segnoPaths(env).seedHistory, { force: true });
    const seed = oldMemorySeed({ walk: true, now: at(21, 9), env });
    seen.add(`${seed.src}|${seed.section}`);
  }
  assert.deepEqual([...seen].sort(), ['memory/2026-08-01.md|10:00', 'memory/diary/2026-08-02.md|밤: 비 오는 날', 'memory/us.md|첫 텔레그램']);
  rmSync(segnoPaths(env).seedHistory, { force: true });
  const seed = oldMemorySeed({ now: at(21, 9), env, random: () => 0 });
  assert.match(seedText(seed), /^SEED src=\S+ date=\S+ section=.+\n---\n.+/);
});

test('seed: a fresh English canonical contributes only its Story, never its current facts', t => {
  const env = sandbox(t);
  ensureSegnoHome(env);
  writeFileSync(path.join(segnoPaths(env).memory, 'us.md'), '## Now\n- Current\n\n## Story\nOur first walk.\n');
  const seed = oldMemorySeed({ walk: true, now: at(21, 9), env, random: () => 0 });
  assert.equal(seed.section, 'Story');
  assert.match(seedText(seed), /Our first walk/);
  assert.doesNotMatch(seedText(seed), /Current/);
});

test('seed: a seed given out stays out for thirty days; when the pool is that small the last three are skipped', (t) => {
  const env = seedHome(t);
  const keys = [];
  // Seeded dice: with Math.random the draws can miss the one fresh seed SEED.tries times running.
  let state = 7;
  const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  for (let i = 0; i < 3; i += 1) { const seed = oldMemorySeed({ walk: true, now: at(21, 9) + i, env, random }); keys.push(`${seed.src}|${seed.section}`); }
  assert.equal(new Set(keys).size, 3, 'three different seeds before any repeats');
});

test('sent: what reached the user, from the messenger\'s record; a keyword shows each in full', (t) => {
  const env = sandbox(t);
  const file = segnoPaths(env).messengerSent;
  mkdirSync(path.dirname(file), { recursive: true });
  const row = (time, text, extra = {}) => JSON.stringify({ at: new Date(time).toISOString(), chatId: '7', toUser: true, text, via: 'tool', ...extra });
  writeFileSync(file, [row(at(17, 9), '사흘 전 얘기'), row(at(20, 9), 'LUCA 얘기 꺼냈어\n둘째 줄'), row(at(20, 10), '그룹 답', { toUser: false }),
    row(at(21, 8), '좋은 아침', { via: 'auto' }), 'not json'].join('\n') + '\n');
  const rows = sentMessages({ days: 2, now: at(21, 9), env });
  assert.deepEqual(rows.map((r) => r.text), ['LUCA 얘기 꺼냈어\n둘째 줄', '좋은 아침']);
  assert.equal(sentText(rows, { days: 2 }), '10-20 09:00 LUCA 얘기 꺼냈어\n10-21 08:00 좋은 아침\n\n-- 2통 / 최근 2일');
  const found = sentMessages({ days: 7, keyword: 'luca', now: at(21, 9), env });
  assert.equal(sentText(found, { days: 7, keyword: 'luca' }), '===== 10-20 09:00\nLUCA 얘기 꺼냈어\n둘째 줄\n\n\n-- 1통 / 최근 7일');
  assert.match(sentText([], { days: 2, keyword: 'x' }), /^\(최근 2일 보낸 톡 없음 \/ 키워드 x\)/);
});

test('world: one fragment per layer, a title kept out for seven days, empty-handed on failure', async (t) => {
  const env = sandbox(t);
  const rss = (titles) => `<rss><channel>${titles.map((title) => `<item><title><![CDATA[${title}]]></title><link>https://x/${encodeURIComponent(title)}</link><description>about ${title}</description></item>`).join('')}</channel></rss>`;
  const fetchImpl = async (url) => {
    if (url === WORLD_FEEDS.connected) return new Response(JSON.stringify({ hits: [{ title: 'Show HN: a thing', url: 'https://t', points: 10, num_comments: 2, author: 'me' }] }));
    if (url === WORLD_FEEDS.random) return new Response(JSON.stringify({ title: 'Segno', extract: 'A sign in music.', content_urls: { desktop: { page: 'https://w' } } }));
    if (url === WORLD_FEEDS.ai[0].url) return new Response(rss(['A', 'B']));
    return new Response('down', { status: 503 });
  };
  const hn = await worldFragment({ layer: 'connected', env, fetchImpl, now: at(21, 9) });
  assert.equal(worldText(hn), '세계 조각 layer=connected source=Hacker News\n제목: Show HN: a thing\n한줄: HN front page — 10 points, 2 comments, by me\n링크: https://t');
  const wiki = await worldFragment({ layer: 'random', env, fetchImpl, now: at(21, 9) });
  assert.equal(wiki.title, 'Segno');
  const first = await worldFragment({ layer: 'ai', env, fetchImpl, now: at(21, 9), random: () => 0 });
  const second = await worldFragment({ layer: 'ai', env, fetchImpl, now: at(21, 10), random: () => 0 });
  assert.deepEqual([first.title, second.title, first.source], ['A', 'B', 'TechCrunch'], 'one feed down, the others still give; A is out for a week');
  assert.equal(await worldFragment({ layer: 'ai', env, fetchImpl: async () => { throw new Error('offline'); } }), undefined);
  assert.match(worldText(undefined), /빈손/);
});

test('search: msearch over Segno\'s own memory/, its own channel and index, Rubato\'s state folder (Roo msearch.sh over memory/)', (t) => {
  const env = sandbox(t);
  ensureSegnoHome(env);
  const calls = [];
  const run = (bin, args, options) => { calls.push({ bin, args, cwd: options.cwd, env: options.env }); return '**2026-10-20**\n[memory/diary/2026-10-20.md]\n## 밤\n…'; };
  assert.match(searchSegnoMemory('비 오는 밤', { env, run }), /2026-10-20/);
  const [call] = calls;
  const bundled = path.resolve(defaultsDir, '..', '..', 'msearch', 'msearch.mjs');
  assert.equal(call.bin, process.execPath);
  assert.deepEqual(call.args, [bundled, '-a', '비 오는 밤']);
  assert.equal(call.env.MSEARCH_ROOT, segnoPaths(env).memory);
  assert.match(call.env.MSEARCH_CHANNEL, /^segno_[0-9a-f]{10}$/, 'a sandbox home never shares the live index');
  assert.equal(call.env.MSEARCH_INDEX, `${call.env.MSEARCH_CHANNEL}_idx`);
  const movedHome = segnoSearchEnv({ HOME: env.HOME });
  assert.match(movedHome.MSEARCH_CHANNEL, /^segno_[0-9a-f]{10}$/, 'a sandbox that only moved HOME is a sandbox too');
  const live = segnoSearchEnv({ HOME: userInfo().homedir });
  assert.deepEqual([live.MSEARCH_CHANNEL, live.MSEARCH_INDEX], [SEGNO_SEARCH.channel, SEGNO_SEARCH.index], 'only this account\'s own home is "segno"');
  assert.equal(call.env.MSEARCH_STATE_DIR, path.join(env.HOME, '.rubato', 'memory', 'msearch-state'));
  assert.deepEqual(searchSegnoMemory('', { env, index: true, run }) && calls.at(-1).args, [bundled, '--index']);
  const missing = Object.assign(new Error('spawn msearch ENOENT'), { code: 'ENOENT' });
  assert.match(searchSegnoMemory('x', { env, run: () => { throw missing; } }), /msearch.*없어/);
  assert.equal(segnoSearchEnv(env).MSEARCH_ROOT, path.join(env.RUBATO_COMPANION_HOME, 'memory'));
});

test('prompt: default rules, clock texts and user-facing language are portable', () => {
  for (const name of ['companion', 'tools', 'delivery', 'memory', 'coda', 'greet-night', 'greet-morning', 'wake', 'recall', 'sleep']) {
    const text = readFileSync(path.join(defaultsDir, `${name}.pi.md`), 'utf8');
    const prose = text.split('\n').filter(line => line.trim());
    assert.ok(prose.length > 0 && prose.filter(line => /[a-z]{3}/i.test(line)).length / prose.length > 0.8, name);
  }
  const companion = readFileSync(path.join(defaultsDir, 'companion.pi.md'), 'utf8');
  assert.match(companion, /^# How I live and work/);
  assert.doesNotMatch(companion, /\bq (add|project)|inner-thoughts/);
});

test('heartbeat text: schedule lines under the tick line, a greeting body after a blank line', () => {
  const moment = at(21, 1);
  assert.equal(heartbeatText({ tick: 4, at: moment, action: 'greet_night', schedule: ['SCHEDULE_WARN x'], greeting: '밤 안부' }),
    'HEARTBEAT tick=4 now="10월 21일(수) 오전 1:00" action=greet_night\nSCHEDULE_WARN x\n\n밤 안부');
});

test('every time Segno reads is on this machine\'s zone, not Seoul\'s (user item 48091d35)', () => {
  const before = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const moment = new Date(2026, 9, 20, 18, 30).getTime();
    assert.equal(new Date(moment).getTimezoneOffset(), 240, 'the zone took effect');
    assert.equal(heartbeatText({ tick: 1, at: moment }), 'HEARTBEAT tick=1 now="10월 20일(화) 오후 6:30"');
    assert.equal(heartbeatText({ tick: 4, at: moment, wish: { effectiveAt: moment, clamped: false, reason: 'r' } }).split('\n')[1],
      'WAKE_WISH at=2026-10-20T18:30:00-04:00 clamped=0 reason=r');
    assert.match(sessionAge(moment, moment - 60_000), /^Now: 2026-10-20 18:30 UTC-04:00 \(Tue\)/);
    assert.match(moodText({ note: 'n', at: moment - 2 * HOUR }, moment), /^2h ago \(10-20 16:30\)/);
  } finally {
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
});

test('schedule: repeats step in the event\'s own zone, overrides replace or cancel one occurrence, and a month without the day is skipped', () => {
  const cal = (...events) => ['BEGIN:VCALENDAR', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
  const ev = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
  // 09:00 in New York, weekly, across the November daylight-saving change: always 09:00 there.
  const ny = parseIcs(cal(ev('UID:ny', 'DTSTART;TZID=America/New_York:20261026T090000', 'RRULE:FREQ=WEEKLY', 'SUMMARY:NY')),
    { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 10, 4) });
  assert.deepEqual(ny.map((item) => item.at), [Date.UTC(2026, 10, 2, 14)], 'EST after Nov 1: 09:00 is 14:00 UTC');
  // 14:00 UTC weekly stays 14:00 UTC whatever this machine's zone does.
  const utc = parseIcs(cal(ev('UID:u', 'DTSTART:20261026T140000Z', 'RRULE:FREQ=WEEKLY', 'SUMMARY:U')),
    { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 10, 4) });
  assert.deepEqual(utc.map((item) => item.at), [Date.UTC(2026, 10, 2, 14)]);
  // A moved occurrence replaces the original; a cancelled one is gone.
  const series = cal(ev('UID:s', 'DTSTART:20261019T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:Sync'),
    ev('UID:s', 'RECURRENCE-ID:20261026T100000Z', 'DTSTART:20261027T110000Z', 'SUMMARY:Sync moved'),
    ev('UID:s', 'RECURRENCE-ID:20261102T100000Z', 'DTSTART:20261102T100000Z', 'STATUS:CANCELLED', 'SUMMARY:Sync'));
  const items = parseIcs(series, { from: Date.UTC(2026, 9, 25), to: Date.UTC(2026, 10, 5) });
  assert.deepEqual(items.map((item) => [item.text, item.at]), [['Sync moved', Date.UTC(2026, 9, 27, 11)]]);
  // Jan 31 monthly, COUNT 3: Jan, Mar, May — February and April have no 31st.
  const monthly = parseIcs(cal(ev('UID:m', 'DTSTART:20270131T090000Z', 'RRULE:FREQ=MONTHLY;COUNT=3', 'SUMMARY:M')),
    { from: Date.UTC(2027, 0, 1), to: Date.UTC(2027, 11, 31) });
  assert.deepEqual(monthly.map((item) => new Date(item.at).toISOString().slice(0, 10)), ['2027-01-31', '2027-03-31', '2027-05-31']);
});

test('schedule: a local .ics that is not a calendar fails like an address that is not one', async () => {
  const { failed } = await readSchedule({ sources: [{ kind: 'ics', location: '/cal.ics' }], now: Date.UTC(2026, 9, 21), readFile: () => '<html>sign in</html>' });
  assert.deepEqual(failed.map((entry) => entry.error), ['not a calendar']);
});

test('schedule: monthly by weekday (first Monday, last Friday), by month day (the last), yearly by month; any other rule is reported, not guessed', async (t) => {
  const cal = (...events) => ['BEGIN:VCALENDAR', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
  const ev = (...lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
  const dates = (text, from, to) => parseIcs(text, { from, to }).map((item) => new Date(item.at).toISOString().slice(0, 10));
  const year = [Date.UTC(2026, 0, 1), Date.UTC(2026, 11, 31)];
  assert.deepEqual(dates(cal(ev('UID:a', 'DTSTART:20260202T090000Z', 'RRULE:FREQ=MONTHLY;BYDAY=1MO;COUNT=3', 'SUMMARY:First Monday')), ...year),
    ['2026-02-02', '2026-03-02', '2026-04-06']);
  assert.deepEqual(dates(cal(ev('UID:b', 'DTSTART:20260130T090000Z', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3', 'SUMMARY:Last Friday')), ...year),
    ['2026-01-30', '2026-02-27', '2026-03-27']);
  assert.deepEqual(dates(cal(ev('UID:c', 'DTSTART:20260131T090000Z', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3', 'SUMMARY:Month end')), ...year),
    ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.deepEqual(dates(cal(ev('UID:d', 'DTSTART:20260315T090000Z', 'RRULE:FREQ=YEARLY;BYMONTH=3,9;COUNT=3', 'SUMMARY:Twice a year')), Date.UTC(2026, 0, 1), Date.UTC(2027, 11, 31)),
    ['2026-03-15', '2026-09-15', '2027-03-15']);
  const problems = [];
  const mixed = cal(ev('UID:e', 'DTSTART:20260105T090000Z', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=-1', 'SUMMARY:Board'),
    ev('UID:f', 'DTSTART:20261021T090000Z', 'SUMMARY:Dentist'));
  assert.deepEqual(parseIcs(mixed, { from: Date.UTC(2026, 9, 20), to: Date.UTC(2026, 9, 23), problems }).map((item) => item.text), ['Dentist']);
  assert.deepEqual(problems, ['"Board" BYSETPOS']);
  const env = sandbox(t);
  mkdirSync(env.RUBATO_COMPANION_HOME, { recursive: true });
  const lines = await scheduleNudges({ sources: [{ kind: 'ics', location: '/cal.ics' }], now: Date.UTC(2026, 9, 20), env, readFile: () => mixed });
  assert.equal(lines[0], 'SCHEDULE_WARN 일정 출처를 못 읽어서 그 일정은 챙기지 못하고 있어: cal.ics (반복 규칙을 못 읽는 일정: "Board" BYSETPOS)');
});

test('prompt: the user\'s own words put Segno to sleep — 컴팩션, 새 세션 / 다음 세션, 자 / 자고 와 — each with its path (user item 8d634009)', () => {
  const companion = readFileSync(path.join(defaultsDir, 'companion.pi.md'), 'utf8');
  assert.match(companion, /in any language.*"컴팩션".*"새 세션".*"자".*`companion-sleep`/);
  const sleepSkill = productSkill('companion-sleep');
  assert.match(sleepSkill, /Only act on a direct request from the user in the app/);
  assert.match(sleepSkill, /"컴팩션".*`compact_context`.*`keep`.*unsupported.*`new_context`/);
  assert.match(sleepSkill, /"새 세션".*"다음 세션".*`new_context`/);
  assert.match(sleepSkill, /same conversation.*same app thread.*same me/);
  assert.match(sleepSkill, /"자".*"자고 와".*pick between compaction and a new window/);
  assert.match(sleepSkill, /Send one short `reply` up front/);
});

test('prompt: Segno speaks in the app through reply and present — no Telegram, no tell_user in its defaults', () => {
  const files = ['preamble', 'soul', 'identity', 'user', 'companion', 'tools', 'delivery', 'memory', 'coda', 'greet-night', 'greet-morning', 'wake', 'recall', 'sleep'];
  for (const name of files) {
    const text = readFileSync(path.join(defaultsDir, `${name}.pi.md`), 'utf8');
    assert.doesNotMatch(text, /telegram|텔레그램|messenger|메신저|voice_text|\/heartbeat|\/context|tell_user/i, name);
  }
  for (const skill of ['companion-rhythm', 'companion-records', 'companion-sleep']) {
    assert.doesNotMatch(productSkill(skill), /telegram|텔레그램|messenger|메신저|voice_text|\/heartbeat|\/context|tell_user/i, skill);
  }
  for (const name of ['greet-night', 'greet-morning']) assert.match(readFileSync(path.join(defaultsDir, `${name}.pi.md`), 'utf8'), /via `reply`/);
  const tools = readFileSync(path.join(defaultsDir, 'tools.pi.md'), 'utf8');
  assert.match(tools, /\| `reply`, `present` \|/);
  assert.match(tools, /attachments through `reply`.*absolute paths in `files`/);
});

test('prompt: the default soul has its three channels in its own voice and names no tool or mechanics (users 6ce437ae, 0f850065)', () => {
  const soul = readFileSync(path.join(defaultsDir, 'soul.pi.md'), 'utf8');
  const voice = soul.split('## Inner voice')[1];
  assert.match(voice, /three places.*first person/i);
  assert.match(voice, /thinking.*monologue.*private chatter/i);
  assert.match(voice, /pops out to the user/i);
  assert.doesNotMatch(soul, /`/, 'no code spans: tool names and mechanics live in companion.pi.md and tools.pi.md');
  const tools = [...readFileSync(path.join(defaultsDir, 'tools.pi.md'), 'utf8').matchAll(/`([a-z][a-z0-9_]+)(?:\(|`)/g)].map((m) => m[1]);
  assert.ok(tools.includes('reply'), 'the tools piece lists the reply tool');
  // Plain words like "reply" and "say" are English too; a tool is named in code style or with its underscores.
  for (const name of new Set(tools)) if (name.includes('_')) assert.doesNotMatch(soul, new RegExp(`\\b${name}\\b`), name);
  assert.doesNotMatch(soul, /companion rules|heartbeat|lead's ending/i);
});

test('prompt: Segno leaves its voice and its name for the user behind when it writes for leads, repos and shared docs (lead c9ea0b95)', () => {
  const companion = readFileSync(path.join(defaultsDir, 'companion.pi.md'), 'utf8');
  const work = companion.slice(companion.indexOf('## What I handle'), companion.indexOf('## Steering'));
  assert.match(work, /Chief of Staff.*what, why, scope, priority, next goal, and verification.*lead owns how.*forming a team/);
  assert.match(work, /One lead owns one user-facing outcome end to end.*post-launch fixes/);
  assert.match(work, /Bind only the goal, why, user decisions \(verbatim\), done criteria, and out-of-bounds constraints.*method to the lead/);
  assert.match(work, /Send follow-up work.*back to the lead.*even if it finished/);
  assert.match(companion, /my answer counts as the user's approval/);
  assert.match(companion, /Never approve.*`\[user decides\]`.*`## Ask first`.*even without a tag.*recommendation and ask/);
  assert.doesNotMatch(companion, /큰 규모: 팀원|대신 부탁|on behalf/);
  assert.match(work, /`dispatching` skill: separate binding constraints from provisional hints, state scale and the return format.*without hovering/);
  assert.match(work, /leads, other conversations, repository docs, or shared skills and memories.*leave my persona voice and pet names behind.*call the user by name/);
});

test('prompt: direct answers still reach chat; routine lead wakes stay in the progress bar', () => {
  const companion = readFileSync(path.join(defaultsDir, 'companion.pi.md'), 'utf8');
  const channel = readFileSync(path.join(defaultsDir, 'delivery.pi.md'), 'utf8');
  assert.match(channel, /answer direct requests.*progress.*successful `reply`.*`present`.*private monologue/);
  assert.match(channel, /progress bar.*ordinary completions.*even while the user watches.*unread/);
  assert.match(channel, /decision, approval or urgent failure/);
  assert.match(channel, /1–2 line bubble.*internal IDs.*decision-critical concepts.*No tables or long HTML/);
  assert.match(channel, /`visual-delivery`.*`reply`.*`present`.*same `key`.*native `actions`.*not approval/);
  assert.doesNotMatch(companion, /quick short acknowledgement|only what I send through `reply`|lead updates.*completed task results/);
  assert.match(companion, /Rubato wakes me when a lead.*set the next goal/);
  assert.match(productSkill('companion-sleep'), /Send one short `reply` up front.*wrap-up quietly/);
});

test('prompt: broad areas with an explicit directory and optional diary, raw research outside the dream walk', () => {
  const companion = readFileSync(path.join(defaultsDir, 'companion.pi.md'), 'utf8');
  assert.match(companion, /absolute path inside my home \(`notes\/<area>\/topic-MMDD\.md`\)/);
  assert.match(productSkill('companion-rhythm'), /\| Canonicals \| Canonical Directory \|/);
  const records = productSkill('companion-records');
  assert.match(records, /memory\/areas\/<area>\.md.*memory\/work\/<area>\.md.*description:/);
  assert.match(records, /## Now.*## Story/);
  assert.match(records, /diary and mood are optional/);
  assert.match(records, /notes\/<area>\/topic-MMDD\.md.*notes\/<area>\/archive\//);
  assert.match(readFileSync(path.join(defaultsDir, 'recall.pi.md'), 'utf8'), /`notes\/<area>\/`.*raw lead research.*only when needed/);
  const dream = readFileSync(path.resolve(defaultsDir, '..', '..', 'companion', 'dream', 'dream.md'), 'utf8');
  assert.match(dream, /Raw research stays in `notes\/<area>\/`, outside my walk/);
  assert.match(dream, /maintenance\.due.*combine pages.*split oversized pages.*prune/);
  assert.doesNotMatch(dream, /일 카드|work card/i);
});

test('prompt: linked repository docs are read-only; send corrections to the repository lead', () => {
  for (const text of [readFileSync(path.join(defaultsDir, 'companion.pi.md'), 'utf8'), productSkill('companion-records')]) {
    assert.match(text, /`memory\/ref\/`.*`companion_search`.*read-only.*send it to that repository's lead/);
  }
});

test('Own Time rolls once since the latest conversation, backs off, then waits for a return', async t => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const k = await towerFor(t, env, engine, at(20, 9), { heartbeat: DEFAULT_SETTINGS.heartbeat, greetings: { enabled: false } });
  engine.append(userSaid(at(20, 10, 32)));
  await k.poke(at(20, 10, 40));
  await k.poke(at(20, 12, 11));
  assert.equal(k.notices.length, 0);
  await k.poke(at(20, 12, 12));
  await k.poke(at(20, 17, 12));
  await k.poke(at(20, 22, 12));
  await k.poke(at(21, 11));
  assert.equal(k.notices.length, 3);
  assert.ok(k.notices.every(n => n.what === 'heartbeat' && n.text.includes('action=own_time')));
  engine.append(userSaid(at(21, 11, 1)));
  await k.poke(at(21, 12, 41));
  assert.equal(k.notices.length, 4);
});

test('a call and a calendar event defer the same due wake until the end, without another full interval', async t => {
  const env = sandbox(t);
  const engine = engineFor(env);
  const file = path.join(env.HOME, 'meetings.ics');
  writeFileSync(file, ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'DTSTART:20261019T110000', 'DTEND:20261019T124500',
    'RRULE:FREQ=DAILY', 'SUMMARY:Meeting', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
  const k = await towerFor(t, env, engine, at(20, 10), { heartbeat: DEFAULT_SETTINGS.heartbeat,
    greetings: { enabled: false }, schedule: { sources: [{ location: file }] } });
  await k.poke(at(20, 11, 41));
  await k.poke(at(20, 12, 44));
  assert.equal(k.of('heartbeat').length, 0);
  renewCapability('call', 'phone', { now: at(20, 12, 45), env });
  await k.poke(at(20, 12, 45));
  assert.equal(k.of('heartbeat').length, 0);
  clearCapability('call', 'phone', env);
  await k.poke(at(20, 12, 46));
  await k.poke(at(20, 12, 47));
  assert.equal(k.of('heartbeat').length, 1);
});

test('busy windows include overlapping duration and overnight ranges, not all-day or free events', async () => {
  const sources = [{ location: '/plan.md' }, { location: '/events.ics' }];
  const readFile = file => file.endsWith('.md') ? '## 2026-10-20\n- 23:10–00:45 Late call\n- Holiday\n' :
    ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'DTSTART:20261021T000000', 'DURATION:PT1H5M', 'END:VEVENT',
      'BEGIN:VEVENT', 'DTSTART:20261021T010000', 'DTEND:20261021T033000', 'TRANSP:TRANSPARENT', 'END:VEVENT', 'END:VCALENDAR'].join('\n');
  assert.equal(await busyUntil({ sources, readFile, now: at(20, 23, 20) }), at(21, 0, 45));
  assert.equal(await busyUntil({ sources, readFile, now: at(21, 0, 12) }), at(21, 1, 5));
  assert.equal(await busyUntil({ sources, readFile, now: at(21, 1, 5) }), at(21, 1, 5));
});

test('a morning note survives night and a failed delivery, then is picked up exactly once', async t => {
  const env = sandbox(t);
  const engine = engineFor(env);
  ensureSegnoHome(env);
  const file = segnoPaths(env).morning;
  writeFileSync(file, '어제 발견한 책');
  writeSettings({ enabled: true, heartbeat: { enabled: false }, greetings: { night: false } }, env);
  let now = at(21, 0, 8);
  const notices = [], errors = [];
  const tower = startControlTower({ connect: engine.connect, defaultsDir, env, now: () => now, pollMs: 60_000,
    onError: e => errors.push(e), notify: async (_id, text) => {
      if (!errors.length) throw new Error('busy');
      notices.push(text);
    } });
  t.after(() => tower.close());
  await tower.ready;
  assert.equal(errors.length, 0, 'night is off');
  now = at(21, 9, 7);
  await tower.poke();
  assert.equal(errors.length, 1);
  assert.ok(existsSync(file));
  await tower.poke();
  assert.match(notices[0], /어제 발견한 책/);
  assert.equal(existsSync(file), false);
  now = at(22, 9, 7);
  await tower.poke();
  assert.doesNotMatch(notices[1], /어제 발견한 책/);
});

test('only ordinary proactive deliveries spend the cap; silence slows the clock, a new conversation reopens it', async t => {
  const { deliverReply, recentProactive } = await import('../home.mjs');
  const { wakeEntry } = await import('../messenger/test/helpers.mjs');
  const env = sandbox(t);
  const engine = engineFor(env);
  const heartbeat = { ...DEFAULT_SETTINGS.heartbeat, dailyCap: 2 };
  const k = await towerFor(t, env, engine, at(20, 9), { heartbeat, greetings: { enabled: false } });
  await k.poke(at(20, 10, 40));
  const wake = wakeEntry('w', 'heartbeat', k.notices[0].text);
  const send = (time, branch, text) => deliverReply({ branch, text, env, busyUntil, now: () => time }, () => text);
  const song = '아까 찾던 그 노래 첫 소절이 생각났어!';
  await send(at(20, 10, 41), [wake], song);
  await assert.rejects(send(at(20, 10, 42), [wake], '다른 소식'), /paused/);
  await k.poke(at(20, 14));
  assert.equal(k.notices.length, 1);
  await k.poke(at(20, 15, 41));
  assert.match(k.notices[1].text, /아침 쪽지/);
  const reply = userSaid(at(20, 16));
  engine.append(reply);
  await send(at(20, 16, 1), [wake, reply], song);
  await send(at(20, 16, 2), [wakeEntry('g', 'greeting', '안부')], '안녕');
  await send(at(20, 16, 3), [wakeEntry('a', 'heartbeat', 'WAKE_WISH')], '약속한 알람');
  assert.equal(recentProactive(at(20, 16, 4), env).length, 1);
  await k.poke(at(20, 17, 40));
  assert.equal(k.notices.length, 3);
  await assert.rejects(send(at(20, 17, 41), [reply, wake], song.replace('!', '…')), /14 days/);
  await send(at(20, 17, 42), [reply, wake], '새로운 소식');
  const again = userSaid(at(20, 18));
  await assert.rejects(send(at(20, 20), [again, wake], '한 번 더'), /paused/);
  assert.equal(recentProactive(at(20, 20), env).length, 2);
  await send(at(21, 10), [again, wake], '다음 날');
  assert.equal(recentProactive(at(21, 10) + 14 * 24 * HOUR, env).length, 0);
});

test('a one-syllable Korean subject can change the topic even when the rest of the wording matches', async t => {
  const { deliverReply } = await import('../home.mjs');
  const { wakeEntry } = await import('../messenger/test/helpers.mjs');
  const env = sandbox(t);
  const wake = wakeEntry('w', 'heartbeat', heartbeatText({ tick: 1, at: at(20, 10), action: 'own_time' }));
  const send = (hour, subject) => deliverReply({ branch: [userSaid(at(20, hour - 1)), wake], env, busyUntil,
    text: `오늘 같이 고르기로 했던 ${subject} 생각났어`, now: () => at(20, hour) }, () => subject);
  assert.equal(await send(10, '책'), '책');
  assert.equal(await send(12, '곡'), '곡');
  await assert.rejects(send(14, '책!'), /14 days/);
});

test('a calendar event, quiet hours or a failed media delivery never spend a proactive slot', async t => {
  const { deliverReply, recentProactive } = await import('../home.mjs');
  const { wakeEntry } = await import('../messenger/test/helpers.mjs');
  const env = sandbox(t);
  writeFileSync(path.join(env.HOME, 'plan.md'), '## 2026-10-20\n- 14:00-15:00 Working session\n');
  writeSettings({ enabled: true, schedule: { sources: [{ location: '~/plan.md' }] } }, env);
  const branch = [wakeEntry('w', 'heartbeat', heartbeatText({ tick: 1, at: at(20, 13), action: 'own_time' }))];
  const send = (hour, run) => deliverReply({ branch, text: 'hello', env, busyUntil, now: () => at(20, hour) }, run);
  for (const hour of [2, 14]) await assert.rejects(send(hour, () => assert.fail('not sent')), /paused/);
  await assert.rejects(send(15, () => { throw new Error('media failed'); }), /media failed/);
  assert.equal(recentProactive(at(20, 15), env).length, 0);
  await send(16, () => true);
  assert.equal(recentProactive(at(20, 16), env).length, 1);
});

test('custom greeting times respect quiet hours, then deliver once even with Own Time off', async t => {
  const env = sandbox(t);
  assert.throws(() => writeSettings({ greetings: { nightTime: '24:01' } }, env), /HH:MM/);
  const k = await towerFor(t, env, engineFor(env), at(21, 6), {
    heartbeat: { enabled: false, quietHours: { enabled: true, start: '23:00', end: '07:45' } },
    greetings: { morningTime: '07:30', nightTime: '21:15' },
  });
  await k.poke(at(21, 7, 30));
  assert.equal(k.of('greeting').length, 0);
  await k.poke(at(21, 7, 45));
  await k.poke(at(21, 9, 7));
  await k.poke(at(21, 21, 14));
  assert.equal(k.of('greeting').length, 1);
  await k.poke(at(21, 21, 15));
  assert.equal(k.of('greeting').length, 2);
});

test('bundled companion prompts under harness/prompts/companion contain zero em-dashes', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.pi.md')) files.push(full);
    }
  };
  walk(defaultsDir);
  assert.ok(files.length > 0, 'expected bundled companion prompt files');
  assert.ok(files.some((file) => file.endsWith(path.join('new', 'onboarding.pi.md'))), 'expected nested new/ prompts to be checked');
  for (const file of files) {
    const rel = path.relative(defaultsDir, file);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /—/, `${rel} must not contain em-dashes (—)`);
  }
});
