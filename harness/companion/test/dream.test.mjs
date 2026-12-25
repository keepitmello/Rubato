import assert from 'node:assert/strict';
import { NOTE_ENTRY } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PIECES, memoryPiecePath, writeSettings, writeState } from '../companion.mjs';
import { RESTART_CONTINUE_TEXT } from '../answer-check.mjs';
import { SYSTEM_ANCHOR } from '../../pi-runtime/features/session-link/message.mjs';
import { REPLY_TOOL, SAY_TOOL, segnoPaths, segnoSearchEnv } from '../home.mjs';
import { connectedDreamModels } from '../../../packages/model-core/src/dream-defaults.mjs';
import { CADENCE_HOURS, DREAM_AT, MEMORY_GUARD, SEARCH_CASES, childArgs, guardResidentMemory, judgeSearchCase, weeklySearchCheck, commandExists, composeDreamPrompt, dreamDue, dreamPaths, FALLBACK_PATH, workEnv, exportTranscript, exportWorkNotes, planDream,
  DREAM_PHASES, REDUCED_LOOKBACK_HOURS, readDreamState, recoverCrashedDreams, runCompanionDream, segnoSessionFiles, takeLock } from '../dream/dream.mjs';
import { startDreamLoop } from '../dream/service.mjs';
import { readHealth } from '../health.mjs';

const defaultsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'prompts', 'companion');
const DREAM_MODELS = connectedDreamModels(new Set(['openai-codex', 'anthropic']));
const at = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-segno-dream-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // PATH is a folder of the test's own: whether mail and calendar tools exist is the test's to say.
  const env = { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'companion'), RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent'),
    PATH: path.join(dir, 'bin'), MSEARCH_STATE_DIR: path.join(dir, 'msearch-state') };
  mkdirSync(env.PATH);
  mkdirSync(path.join(env.RUBATO_COMPANION_HOME, 'memory', 'diary'), { recursive: true });
  mkdirSync(path.join(env.RUBATO_COMPANION_HOME, 'prompt'), { recursive: true });
  mkdirSync(path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'sessions'), { recursive: true });
  writeFileSync(path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'auth.json'), JSON.stringify({
    'openai-codex': { type: 'oauth', access: 'fixture' }, anthropic: { type: 'api_key', key: 'fixture' },
  }));
  return env;
}

const write = (env, rel, text, mtimeMs) => {
  const file = path.join(env.RUBATO_COMPANION_HOME, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mtimeMs !== undefined) utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
};

// Private instructions keep the original single-job contract, including selfReview,
// the historical notes sweep, and the option to edit resident memory in the same job.
function privateHome(t) {
  const env = sandbox(t);
  env.RUBATO_COMPANION_DREAM_INSTRUCTIONS = write(env, 'private-dream.md', 'Follow the original nightly plan.');
  return env;
}
const handWritten = (file, extras = {}) => ({
  edits: { [file]: '---\ndescription: 하루\n---\n## 지금\n', ...extras },
  result: { status: 'done', sources: { [file]: ['memory/2026-10-20.md'] } },
});

/** A Segno session file the way the engine writes it: header, a user turn, a tool call, a wake, a reply. */
function segnoSession(env, { cwd = env.RUBATO_COMPANION_HOME, id = '01a154ba-0000-7000-8000-000000000001', name } = {}) {
  const file = path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'sessions', name ?? `2026-10-19T15-14-34-154Z_${id}.jsonl`);
  const lines = [
    { type: 'session', version: 3, id, timestamp: '2026-10-19T15:14:34.154Z', cwd },
    { type: 'custom', customType: 'rubato.companion', data: {}, timestamp: '2026-10-19T15:14:34.199Z' },
    { type: 'message', timestamp: new Date(at(20, 10, 2)).toISOString(), message: { role: 'user', content: [{ type: 'text', text: '세뇨 이번 주 금요일에 면접 있어' }] } },
    { type: 'message', timestamp: new Date(at(20, 10, 3)).toISOString(), message: { role: 'assistant', content: [
      { type: 'thinking', thinking: 'secret thinking' }, { type: 'toolCall', name: 'bash', arguments: { command: 'ls' } }] } },
    { type: 'message', timestamp: new Date(at(20, 10, 3)).toISOString(), message: { role: 'toolResult', content: [{ type: 'text', text: 'TOOL OUTPUT' }] } },
    { type: 'message', timestamp: new Date(at(20, 10, 4)).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '금요일 면접~ 챙겨둘게.' }] } },
    { type: 'message', timestamp: new Date(at(20, 10, 31)).toISOString(), message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'tg', name: 'telegram_send', arguments: { text: '좋은 아침~ 금요일 넥타이 챙겨' } }, { type: 'text', text: '보냈다. 이제 기다리자.' }] } },
    { type: 'message', timestamp: new Date(at(20, 10, 40)).toISOString(), message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'r1', name: REPLY_TOOL, arguments: { text: '면접 준비 다 됐어? 응원할게~' } }] } },
    { type: 'message', timestamp: new Date(at(20, 10, 45)).toISOString(), message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'tu', name: 'tell_user', arguments: { text: '예전 기록의 말' } }, { type: 'toolCall', id: 's1', name: SAY_TOOL, arguments: { text: '목소리로 한 말' } }] } },
    ...['tg', 'r1', 'tu', 's1'].map((id) => ({ type: 'message', timestamp: new Date(at(20, 10, 46)).toISOString(),
      message: { role: 'toolResult', toolCallId: id, isError: false, content: [{ type: 'text', text: 'sent' }] } })),
    { type: 'custom_message', customType: 'rubato-session-message', timestamp: new Date(at(20, 10, 30)).toISOString(),
      content: '<rubato_wake what="heartbeat">…', details: { kind: 'wake', what: 'heartbeat', text: 'HEARTBEAT tick=1' } },
    { type: 'custom_message', customType: 'rubato-session-message', timestamp: new Date(at(20, 11, 0)).toISOString(),
      content: '…', details: { kind: 'channel', text: '밥 먹었어', from: { channel: 'telegram', isUser: true } } },
  ];
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  return file;
}

test('the dream comes once a day from 04:07, only with the companion on and Segno out of a turn', () => {
  assert.deepEqual(DREAM_AT, { hour: 4, minute: 7 });
  assert.equal(dreamDue({ at: at(21, 4, 7), enabled: false }).due, false);
  assert.equal(dreamDue({ at: at(21, 4, 6), enabled: true }).due, false);
  assert.equal(dreamDue({ at: at(21, 4, 7), enabled: true }).due, true);
  assert.equal(dreamDue({ at: at(21, 4, 7), enabled: true, busy: true }).due, false, 'not while Segno sleeps or works');
  assert.equal(dreamDue({ at: at(21, 4, 30), enabled: true, state: { lastAttemptDate: '2026-10-21' } }).due, false);
  // A Mac that slept through 04:07 dreams when the engine next runs that day.
  assert.equal(dreamDue({ at: at(21, 11, 0), enabled: true, state: { lastAttemptDate: '2026-10-20' } }).due, true);
  assert.equal(dreamDue({ at: at(22, 1, 0), enabled: true, state: { lastAttemptDate: '2026-10-21' } }).due, false, 'Segno\'s night sleep hours before 04:07 are left alone');
});

test('the loop runs one dream a night and asks about Segno only when the clock says it is due', async (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  writeState({ sessionId: 'segno' }, env);
  let clock = at(21, 3, 0);
  let busy = true;
  let asked = 0;
  let runs = 0;
  const loop = startDreamLoop({ env, now: () => clock, pollMs: 3_600_000,
    isBusy: async () => { asked += 1; return busy; },
    run: async () => { runs += 1; writeFileSync(dreamPaths(env).state, JSON.stringify({ lastAttemptDate: '2026-10-21' })); return { status: 'done' }; } });
  t.after(() => loop.close());
  mkdirSync(dreamPaths(env).dir, { recursive: true });

  await loop.check();
  assert.equal(asked, 0, 'before 04:07 the engine is not asked');
  clock = at(21, 4, 7);
  await loop.check();
  assert.equal(runs, 0, 'Segno in a turn (its sleep, an answer) holds the dream back');
  busy = false;
  clock = at(21, 4, 8);
  await loop.check();
  assert.equal(runs, 1);
  clock = at(21, 5, 0);
  await loop.check();
  assert.equal(runs, 1, 'once a night');

  writeSettings({ enabled: false }, env);
  clock = at(22, 4, 7);
  await loop.check();
  assert.equal(runs, 1, 'a companion turned off does not dream');
});

test('a private plan reads the records since the last distill and keeps its original cadence', (t) => {
  const env = privateHome(t);
  const lastDistill = at(20, 4, 7);
  write(env, 'memory/2026-10-18.md', '## 10:00\n옛날', at(18, 22));
  write(env, 'memory/2026-10-20.md', '## 21:00\n오늘', at(20, 21));
  write(env, 'memory/diary/2026-10-20.md', '## 밤\n좋았어', at(20, 23));
  write(env, 'memory/user.md', '## 지금\n', at(20, 23));
  const plan = planDream({ at: at(21, 4, 7), env, state: { blocks: {
    distill: { lastAt: new Date(lastDistill).toISOString() },
    selfReview: { lastAt: new Date(at(20, 4, 7)).toISOString() },
    cleanup: { lastAt: new Date(at(14, 4, 7)).toISOString(), cleanedThrough: '2026-10-13' } } } });
  assert.deepEqual(plan.raw, { daily: ['memory/2026-10-20.md'], diary: ['memory/diary/2026-10-20.md'] });
  assert.equal(plan.blocks.distill.due, true);
  assert.equal(plan.blocks.selfReview.due, false, `${CADENCE_HOURS.selfReview}h have not passed`);
  assert.equal(plan.blocks.cleanup.due, true);
  assert.deepEqual(plan.cleanup.newRange, ['2026-10-18', '2026-10-20']);
  assert.equal(plan.runDate, '2026-10-21');
  assert.equal(plan.sunday, false);
  assert.equal(planDream({ at: at(25, 4, 7), env }).sunday, true);
  assert.equal(planDream({ at: at(25, 4, 7), env }).isoWeek, '2026-W43');

  const first = planDream({ at: at(21, 4, 7), env });
  assert.deepEqual(first.raw.daily, ['memory/2026-10-18.md', 'memory/2026-10-20.md'], 'a first dream reads the last week');
  assert.ok(Object.values(first.blocks).every((block) => block.due), 'a first dream does every part');
});

test("the conversation export carries words and wake marks, not tools or thinking, and leaves Segno's file as it was", (t) => {
  const env = sandbox(t);
  const file = segnoSession(env);
  const before = sha(file);
  const out = exportTranscript([file], at(20, 0));
  assert.equal(sha(file), before);
  assert.match(out.markdown, /사용자 \(앱\)\n\n세뇨 이번 주 금요일에 면접 있어/);
  assert.match(out.markdown, /### 2026-10-20 10:04 나\n\n금요일 면접~ 챙겨둘게\./);
  assert.match(out.markdown, /— 2026-10-20 10:30 Rubato 시계가 깨움 \(heartbeat\)/);
  assert.match(out.markdown, /사용자 \(telegram\)\n\n밥 먹었어/);
  assert.doesNotMatch(out.markdown, /TOOL OUTPUT|secret thinking|toolCall|"ls"/);
  // In a turn the clock opened, the words that reached the user exist only as the send call.
  assert.match(out.markdown, /### 2026-10-20 10:31 나\n\n보냈다\. 이제 기다리자\.\n\n\[telegram_send\] 좋은 아침~ 금요일 넥타이 챙겨/);
  // What the user hears is the reply call (Roo's telegram_reply); older sessions said it with tell_user or telegram_*.
  assert.match(out.markdown, /### 2026-10-20 10:40 나\n\n\[reply\] 면접 준비 다 됐어\? 응원할게~/);
  assert.match(out.markdown, /\[tell_user\] 예전 기록의 말\n\n\[say\] 목소리로 한 말/);
  assert.equal(out.markdown.match(/면접 준비 다 됐어/g).length, 1, 'once');
  assert.equal(out.messages, 6);
  assert.equal(exportTranscript([file], at(20, 10, 30)).messages, 4, 'only what came after the mark');
  const small = exportTranscript([file], at(20, 0), { budgetChars: 60 });
  assert.equal(small.truncated, true);
  assert.ok(small.coveredThrough >= at(20, 10, 2) - 1 && small.coveredThrough < at(20, 10, 3), 'the mark moves only as far as was read');
  // Lines at the same moment are never split by the budget: the mark is a moment.
  const twin = path.join(env.HOME, 'twin.jsonl');
  writeFileSync(twin, ['FIRST', 'SECOND', 'THIRD'].map((text, index) => JSON.stringify({ type: 'message',
    timestamp: index < 2 ? '2026-10-20T06:00:00.000Z' : '2026-10-20T06:00:01.000Z',
    message: { role: 'user', content: [{ type: 'text', text }] } })).join('\n') + '\n');
  const cut = exportTranscript([twin], 0, { budgetChars: 1 });
  assert.match(cut.markdown, /FIRST[\s\S]*SECOND/);
  assert.doesNotMatch(cut.markdown, /THIRD/);
  const next = exportTranscript([twin], cut.coveredThrough, { budgetChars: 1 });
  assert.match(next.markdown, /THIRD/);
  assert.doesNotMatch(next.markdown, /FIRST/);
});

test("Segno's conversations are the ones whose folder is its home", (t) => {
  const env = sandbox(t);
  const own = segnoSession(env);
  segnoSession(env, { cwd: '/Users/someone/project', id: 'other', name: 'other.jsonl' });
  mkdirSync(path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'sessions', '--nested--'));
  const nested = segnoSession(env, { id: 'nested', name: path.join('--nested--', 'n.jsonl') });
  // A helper conversation opened in Segno's folder is not Segno: its words are not Segno's.
  const helper = path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'sessions', 'helper.jsonl');
  writeFileSync(helper, [{ type: 'session', version: 3, id: 'helper', timestamp: '2026-10-20T00:00:00.000Z', cwd: env.RUBATO_COMPANION_HOME },
    { type: 'message', timestamp: '2026-10-20T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'ring' }] } }]
    .map((line) => JSON.stringify(line)).join('\n') + '\n');
  assert.deepEqual(segnoSessionFiles(env), [nested, own].sort());
});

test('a companion dream matches persisted identity, not another companion marker at the same path', t => {
  const env = sandbox(t);
  const legacy = segnoSession(env);
  const other = segnoSession(env, { id: 'other', name: 'other.jsonl' });
  writeFileSync(other, readFileSync(other, 'utf8').replace('"customType":"rubato.companion","data":{}',
    '"customType":"rubato.companion","data":{"id":"other"}'));
  assert.deepEqual(segnoSessionFiles(env), [legacy]);
  assert.deepEqual(segnoSessionFiles({ ...env, RUBATO_COMPANION_ID: 'other' }), [other]);
});

test('the child is a print-mode engine run with file tools only and its own session folder', () => {
  const args = childArgs({ prefixArgs: ['cli.js', '-e', 'providers.mjs'] }, { promptPath: '/run/system-prompt.md',
    sessionDir: '/home/dream/runs/r/session', rung: DREAM_MODELS[0] });
  for (const flag of ['-p', '--no-extensions', '--no-skills', '--no-context-files']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--tools') + 1], 'read,bash,edit,write');
  assert.equal(args[args.indexOf('--session-dir') + 1], '/home/dream/runs/r/session');
  assert.equal(args[args.indexOf('--model') + 1], DREAM_MODELS[0].model);
});

test("the dream's prompt is who Segno is, its resident memory and the dream, without the tools it does not have", (t) => {
  const env = sandbox(t);
  write(env, 'prompt/soul.md', '# 내 영혼\n나는 세뇨야.');
  write(env, 'memory/MEMORY.md', '# 기억\n## 잊으면 안 되는 말들\n- "고마워"');
  const prompt = composeDreamPrompt({ env, defaultsDir });
  assert.match(prompt, /나는 세뇨야/);
  assert.match(prompt, /잊으면 안 되는 말들/);
  const dreamBody = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dream', 'dream.md'), 'utf8')
    .trim()
    .replaceAll('{{searchPrefix}}', env.RUBATO_COMPANION_SEARCH_PATHS ? 'memory/' : '')
    .replace('{{searchCases}}', SEARCH_CASES);
  assert.ok(prompt.includes(dreamBody), 'the dream prompt includes dream.md');
  const tools = readFileSync(path.join(defaultsDir, 'tools.pi.md'), 'utf8').trim();
  assert.ok(!prompt.includes(tools), 'the tools piece describes tools the dream does not have');
});

/** A child that dreams the way the instructions ask: reads the plan, edits memory, reports. */
function fakeDreamer({ edits, result, marker = 'MEMORY_DONE memory ok', onRun, code = 0 } = {}) {
  const calls = [];
  const spawnChild = async ({ args, cwd, env, logPath }) => {
    calls.push({ args, cwd, env });
    const plan = JSON.parse(readFileSync(path.join(env.DREAM_RUN_DIR, 'plan.json'), 'utf8'));
    onRun?.({ plan, home: cwd, env });
    if (code !== 0) { writeFileSync(logPath, 'provider error: overloaded\n'); return { code }; }
    for (const [rel, text] of Object.entries(edits ?? {})) {
      mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
      writeFileSync(path.join(cwd, rel), text);
    }
    writeFileSync(path.join(env.DREAM_OUT_DIR, 'result.json'), JSON.stringify(typeof result === 'function' ? result(plan) : result));
    writeFileSync(path.join(env.DREAM_OUT_DIR, 'log.md'), `## 꿈 (${plan.runHm})\n- 간추리기: 2개 읽음`);
    writeFileSync(logPath, `${marker} at=${plan.runAt}\n`);
    return { code: 0 };
  };
  return { spawnChild, calls };
}

const launch = { command: 'node', prefixArgs: ['cli.js'], env: { RUBATO_CONTEXT_MODE: 'summary' } };
const git = (home, ...args) => execFileSync('git', args, { cwd: home, encoding: 'utf8' });

test('a registered dream keeps root-layout records in the existing repository and never reads its sibling', async t => {
  const env = sandbox(t);
  const home = env.RUBATO_COMPANION_HOME;
  env.RUBATO_COMPANION_ID = 'other';
  env.RUBATO_COMPANION_LAYOUT = JSON.stringify({ resident: 'MEMORY.md', held: 'notes/original-held.md', status: 'memory/current.md' });
  env.RUBATO_COMPANION_HISTORY_PATHS = JSON.stringify(['MEMORY.md', 'USER.md']);
  env.RUBATO_COMPANION_DREAM_READ_PATHS = JSON.stringify(['docs/guide.md', 'USER.md']);
  env.RUBATO_COMPANION_DREAM_WRITE_PATHS = JSON.stringify(['USER.md']);
  const mapped = Object.fromEntries(PIECES.map(({ id }) => [id, write(env,
    id === 'memory' ? 'MEMORY.md' : id === 'user' ? 'USER.md' : `private/${id}.md`, `own-${id}`)]));
  env.RUBATO_COMPANION_PROMPT_FILES = JSON.stringify(mapped);
  env.RUBATO_COMPANION_DREAM_INSTRUCTIONS = write(env, 'private/dream.md', 'Maintain my records using the native plan. Do not contact anyone.');
  write(env, 'docs/guide.md', 'original documentation');
  write(env, 'notes/original-held.md', '# Held\n');
  write(env, 'memory/2026-10-20.md', '## 10:05\nown daily', at(20, 10, 5));
  git(home, 'init', '--quiet');
  git(home, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', 'add', '.');
  git(home, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'original');
  const original = git(home, 'rev-parse', 'HEAD').trim();
  write(env, 'untracked.bin', 'keep');
  const dreamer = fakeDreamer({ edits: { 'MEMORY.md': 'own-memory\nnew promise', 'USER.md': 'new current fact' },
    result: { status: 'done', blocks: { distill: 'done' } },
    onRun({ plan, home: copy }) {
      assert.equal(plan.layout.resident, 'MEMORY.md');
      assert.equal(plan.layout.held, 'notes/original-held.md');
      assert.match(plan.memoryGuard.countCommand, / 'MEMORY.md'$/);
      assert.equal(readFileSync(path.join(copy, 'MEMORY.md'), 'utf8'), 'own-memory');
      assert.equal(readFileSync(path.join(copy, 'docs/guide.md'), 'utf8'), 'original documentation');
    } });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7),
    defaultsDir, sessionFiles: () => [], manual: true });
  assert.equal(record.status, 'done');
  assert.equal(readFileSync(path.join(home, 'MEMORY.md'), 'utf8'), 'own-memory\nnew promise');
  assert.equal(readFileSync(path.join(home, 'USER.md'), 'utf8'), 'new current fact');
  assert.equal(existsSync(path.join(home, 'memory/MEMORY.md')), false, 'there is only one resident record');
  assert.equal(git(home, 'rev-parse', 'HEAD^').trim(), original);
  assert.match(git(home, 'status', '--porcelain'), /untracked.bin/);
  const prompt = readFileSync(path.join(dreamPaths(env).runs, record.runId, 'system-prompt.md'), 'utf8');
  assert.doesNotMatch(prompt, /세뇨|Chief of Staff/);
});

test('a private dream turns the night\'s daily and diary into canonical and resident memory, commits only those, and Segno\'s conversation gains nothing', async (t) => {
  const env = privateHome(t);
  const home = env.RUBATO_COMPANION_HOME;
  write(env, 'memory/2026-10-20.md', '## 10:05\n사용자가 금요일 면접이 있대. "이번엔 붙고 싶다"', at(20, 10, 5));
  write(env, 'memory/diary/2026-10-20.md', '## 면접 얘기 들은 아침\n떨리는 목소리였어.', at(20, 23));
  write(env, 'prompt/user.md', '# 사용자\n사용자');
  const session = segnoSession(env);
  const sessionBefore = { sha: sha(session), lines: readFileSync(session, 'utf8').split('\n').length };
  const promptBefore = sha(path.join(home, 'prompt/user.md'));
  let seenPlan;
  const dreamer = fakeDreamer({
    onRun: ({ plan }) => {
      seenPlan = plan;
      // Segno writes its daily while the dream runs: that line is not the dream's to commit.
      appendFileSync(path.join(home, 'memory/2026-10-21.md'), '## 04:10\n깨어 있는 내가 쓴 줄\n');
    },
    edits: {
      'memory/MEMORY.md': '# 기억\n\n## 내가 나였던 말들\n- 금요일 면접~ 챙겨둘게.\n',
      'memory/user.md': '## 지금\n- 예약된 것: 10/23 금요일 면접 (memory/2026-10-20.md)\n\n## 이야기\n',
      'memory/us.md': '## 지금\n\n## 이야기\n- 10/20 아침, 면접 얘기를 나한테 먼저 꺼냈어. "이번엔 붙고 싶다" [확인]\n',
      'memory/status.md': '# 현황\n- 금요일 면접 준비 (daily 10-20)\n',
      'memory/to-ask.md': '- [제안: prompt/user.md] 직장 줄 고칠지 (daily 10-20)\n',
      'notes/held.md': '# 챙길 거\n\n## 날짜 있는 거\n- 10/23 금 면접\n\n## 맡긴 거\n',
    },
    result: () => ({ status: 'done', blocks: { distill: 'done', selfReview: 'done', cleanup: 'done', weekly: 'skipped' },
      changed: ['memory/user.md', 'memory/us.md', 'memory/status.md', 'memory/to-ask.md', 'memory/MEMORY.md', 'notes/held.md'],
      message: '면접 일정과 그날 마음을 정본에' }),
  });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir,
    sessionFiles: () => [session] });

  assert.equal(record.status, 'done', JSON.stringify(record));
  assert.equal(seenPlan.raw.daily[0], 'memory/2026-10-20.md');
  assert.ok(seenPlan.transcript, 'the conversation was exported for the dream');
  assert.match(readFileSync(seenPlan.transcript, 'utf8'), /세뇨 이번 주 금요일에 면접 있어/);
  assert.match(readFileSync(path.join(home, 'memory/user.md'), 'utf8'), /10\/23 금요일 면접/);
  assert.match(readFileSync(memoryPiecePath(env), 'utf8'), /금요일 면접~ 챙겨둘게/);

  // Exactly the dream's files are in its commit; Segno's own line written meanwhile is not.
  const committed = git(home, 'show', '--name-only', '--format=%s', 'HEAD').trim().split('\n');
  assert.equal(committed[0], 'dream: 면접 일정과 그날 마음을 정본에');
  assert.deepEqual(committed.slice(1).filter(Boolean).sort(),
    ['memory/MEMORY.md', 'memory/status.md', 'memory/to-ask.md', 'memory/us.md', 'memory/user.md', 'notes/held.md']);
  assert.match(git(home, 'status', '--porcelain'), /memory\/2026-10-21\.md/);

  // Segno's conversation and the user's persona are untouched.
  assert.equal(sha(session), sessionBefore.sha);
  assert.equal(readFileSync(session, 'utf8').split('\n').length, sessionBefore.lines);
  assert.equal(sha(path.join(home, 'prompt/user.md')), promptBefore);
  // The child ran on its own copy of the home with its own session folder, not the engine's sessions.
  const [call] = dreamer.calls;
  assert.ok(call.cwd.startsWith(dreamPaths(env).runs));
  assert.equal(call.env.SEGNO_HOME, call.cwd);
  // Without a locale (launchd), the shell would count Korean in bytes, not the characters the guard counts.
  assert.equal(call.env.LANG, 'en_US.UTF-8');
  const counted = execFileSync('/bin/sh', ['-c', 'printf 가나다 | wc -m'], { env: { PATH: '/usr/bin:/bin', LANG: call.env.LANG }, encoding: 'utf8' }).trim();
  assert.equal(counted, '3');
  const sessionDir = call.args[call.args.indexOf('--session-dir') + 1];
  assert.ok(sessionDir.startsWith(dreamPaths(env).runs));
  assert.ok(!sessionDir.startsWith(env.RUBATO_PI_CODING_AGENT_DIR));

  const state = readDreamState(env);
  assert.equal(state.lastStatus, 'done');
  assert.equal(state.lastAttemptDate, '2026-10-21');
  assert.ok(state.blocks.distill.lastAt.startsWith('2026-10-21T04:07'));
  assert.ok(state.blocks.selfReview.lastAt.startsWith('2026-10-21T04:07'));
  assert.equal(state.blocks.weekly, undefined);
  assert.match(readFileSync(path.join(dreamPaths(env).log, '2026-10-21.md'), 'utf8'), /## 꿈 \(04:07\)/);
  assert.ok(!existsSync(dreamPaths(env).lock));
  assert.match(git(home, 'check-ignore', 'dream/state.json'), /dream\/state\.json/, "the dream's own state stays out of history");
});

test('a dream that cannot finish moves no watermark and commits nothing; the next model is tried first', async (t) => {
  const env = sandbox(t);
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  const dreamer = fakeDreamer({ code: 1 });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.equal(record.status, 'failed');
  assert.deepEqual(dreamer.calls.map((call) => call.args[call.args.indexOf('--model') + 1]), DREAM_MODELS.map((rung) => rung.model));
  assert.match(record.attempts[0].error, /overloaded/);
  const state = readDreamState(env);
  assert.equal(state.blocks, undefined);
  assert.equal(state.lastAttemptDate, '2026-10-21', 'a failed night is not retried every minute');
  assert.equal(git(env.RUBATO_COMPANION_HOME, 'log', '--format=%s').trim().split('\n').length, 1, 'only the home\'s first commit');
});

test('a fallback starts from the original snapshot and cannot publish failed edits or side outputs', async (t) => {
  const env = sandbox(t);
  const original = write(env, 'memory/user.md', 'original');
  const note = write(env, 'notes/held.md', 'still held');
  const checks = write(env, 'dream/checks.json', '{"seen":[]}');
  const failed = fakeDreamer({ code: 1, onRun({ home, env: child, plan }) {
    writeFileSync(path.join(home, 'memory/user.md'), 'partial rewrite');
    writeFileSync(path.join(home, 'memory/new.md'), 'partial addition');
    rmSync(path.join(home, 'notes/held.md'));
    writeFileSync(plan.checks.file, '{"seen":["unprocessed"]}');
    for (const name of ['dictation-terms.jsonl', 'log.md', 'result.json']) writeFileSync(path.join(child.DREAM_OUT_DIR, name), '{}');
    writeFileSync(original, 'concurrent live edit');
  } });
  let beforeRetry;
  const retry = fakeDreamer({ result: { status: 'done', blocks: {}, changed: [] }, onRun({ home, env: child, plan }) {
    beforeRetry = {
      user: readFileSync(path.join(home, 'memory/user.md'), 'utf8'),
      outputs: ['dictation-terms.jsonl', 'log.md', 'result.json'].filter(name => existsSync(path.join(child.DREAM_OUT_DIR, name))),
      checks: readFileSync(plan.checks.file, 'utf8'),
    };
  } });
  const record = await runCompanionDream({ env, launch, manual: true, defaultsDir, now: () => at(21, 4, 7), sessionFiles: () => [],
    spawnChild: opts => (failed.calls.length ? retry : failed).spawnChild(opts) });
  assert.deepEqual(record.attempts.map(a => a.ok), [false, true]);
  assert.deepEqual(record.changed, []);
  assert.equal(record.status, 'done');
  assert.equal(record.commit, null);
  assert.deepEqual(beforeRetry, { user: 'original', outputs: [], checks: '{"seen":[]}' });
  assert.equal(readFileSync(original, 'utf8'), 'concurrent live edit');
  assert.equal(readFileSync(note, 'utf8'), 'still held');
  assert.equal(readFileSync(checks, 'utf8'), '{"seen":[]}');
  assert.equal(existsSync(path.join(env.RUBATO_COMPANION_HOME, 'memory/new.md')), false);
});

test('a child that touches the persona changes only its copy, and the night is read again; its notes sweep comes home', async (t) => {
  const env = privateHome(t);
  const home = env.RUBATO_COMPANION_HOME;
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  write(env, 'prompt/soul.md', '# 내 영혼\n원래 문장');
  write(env, 'notes/mine.md', '깨어 있는 내 땅');
  const before = sha(path.join(home, 'prompt/soul.md'));
  const dreamer = fakeDreamer({
    edits: { 'memory/self.md': '## 지금\n', 'prompt/soul.md': '# 내 영혼\n꿈이 바꾼 문장', 'prompt/new.md': 'x', 'notes/mine.md': '걷어낸 내 땅' },
    result: { status: 'done', blocks: { distill: 'done', selfReview: 'failed', cleanup: 'skipped' }, changed: ['memory/self.md'], message: '나' },
  });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.equal(record.status, 'partial');
  assert.deepEqual(record.changed, ['memory/self.md', 'notes/mine.md']);
  assert.deepEqual(record.refused, ['prompt/new.md', 'prompt/soul.md']);
  assert.equal(sha(path.join(home, 'prompt/soul.md')), before);
  assert.ok(!existsSync(path.join(home, 'prompt/new.md')));
  assert.equal(readFileSync(path.join(home, 'notes/mine.md'), 'utf8'), '걷어낸 내 땅', "Roo's sweep covers its notes too");
  assert.equal(readDreamState(env).blocks, undefined, 'a refused change holds every mark');
});

test('a dream never writes through a link in memory/: a linked repository folder or file stays as it was, and the write is refused', async (t) => {
  const env = sandbox(t);
  const home = env.RUBATO_COMPANION_HOME;
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  const repo = path.join(env.HOME, 'repo', 'docs');
  mkdirSync(path.join(repo, 'companies'), { recursive: true });
  writeFileSync(path.join(repo, 'companies', 'acme.md'), '# acme\n레포 원문');
  writeFileSync(path.join(repo, 'guide.md'), '# guide\n레포 원문');
  mkdirSync(path.join(home, 'memory', 'ref'), { recursive: true });
  symlinkSync(path.join(repo, 'companies'), path.join(home, 'memory', 'ref', 'companies'), 'dir');
  symlinkSync(path.join(repo, 'guide.md'), path.join(home, 'memory', 'ref', 'guide.md'));
  const dreamer = fakeDreamer(handWritten('memory/self.md', {
    'memory/ref/companies/acme.md': '꿈이 쓴 줄', 'memory/ref/companies/new.md': '꿈이 쓴 새 파일', 'memory/ref/guide.md': '꿈이 쓴 줄',
  }));
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.deepEqual(record.changed, ['memory/self.md']);
  assert.deepEqual(record.refused, ['memory/ref/companies/acme.md', 'memory/ref/companies/new.md', 'memory/ref/guide.md']);
  assert.equal(readFileSync(path.join(repo, 'companies', 'acme.md'), 'utf8'), '# acme\n레포 원문');
  assert.ok(!existsSync(path.join(repo, 'companies', 'new.md')));
  assert.equal(readFileSync(path.join(repo, 'guide.md'), 'utf8'), '# guide\n레포 원문');
  assert.ok(lstatSync(path.join(home, 'memory', 'ref', 'guide.md')).isSymbolicLink(), 'the link itself stays a link');
});

test('a link that points nowhere yet is refused too: nothing is created where it points', async (t) => {
  const env = sandbox(t);
  const home = env.RUBATO_COMPANION_HOME;
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  const outside = path.join(env.HOME, 'repo', 'not-yet.md');
  mkdirSync(path.join(home, 'memory', 'ref'), { recursive: true });
  symlinkSync(outside, path.join(home, 'memory', 'ref', 'linked.md'));
  symlinkSync(path.join(env.HOME, 'repo', 'missing-dir'), path.join(home, 'memory', 'ref', 'gone'), 'dir');
  const dreamer = fakeDreamer(handWritten('memory/self.md', {
    'memory/ref/linked.md': '꿈이 쓴 줄', 'memory/ref/gone/new.md': '꿈이 쓴 새 파일',
  }));
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.deepEqual(record.refused, ['memory/ref/gone/new.md', 'memory/ref/linked.md']);
  assert.ok(!existsSync(outside), 'nothing is created outside the home through a dangling link');
  assert.ok(!existsSync(path.join(env.HOME, 'repo', 'missing-dir')));
  assert.deepEqual(record.changed, ['memory/self.md']);
  assert.ok(lstatSync(path.join(home, 'memory', 'ref', 'linked.md')).isSymbolicLink());
});

test('a part the dream skipped keeps its old mark while the parts it did move', async (t) => {
  const env = privateHome(t);
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  const dreamer = fakeDreamer({ edits: { 'memory/self.md': '## 지금\n' },
    result: { status: 'partial', blocks: { distill: 'done', selfReview: 'failed', cleanup: 'skipped' } } });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.equal(record.status, 'partial');
  const state = readDreamState(env);
  assert.ok(state.blocks.distill.lastAt.startsWith('2026-10-21T04:07'));
  assert.equal(state.blocks.selfReview, undefined);
  assert.equal(state.blocks.cleanup, undefined);
});

test('what the user and Segno write while the dream runs stays: a persona saved in Settings, a daily line, a status edit', async (t) => {
  const env = privateHome(t);
  const home = env.RUBATO_COMPANION_HOME;
  write(env, 'memory/2026-10-20.md', '## 10:05\n첫 줄\n\n## 11:00\n둘째 줄\n\n## 12:00\n셋째 줄\n', at(20, 10, 5));
  write(env, 'memory/status.md', '# 현황\n- 하나\n');
  write(env, 'prompt/user.md', '# 사용자\n옛 선택\n');
  const dreamer = fakeDreamer({
    onRun: () => {
      writeFileSync(path.join(home, 'prompt/user.md'), '# 사용자\n새로 고른 것\n');
      appendFileSync(path.join(home, 'memory/2026-10-20.md'), '\n## 23:59\n깨어 있는 내가 쓴 줄\n');
      writeFileSync(path.join(home, 'memory/status.md'), '# 현황\n- 하나를 내가 고침\n');
    },
    edits: {
      // The sweep rewrites the first section of the day; Segno appended at the end: both stay.
      'memory/2026-10-20.md': '## 10:05\n첫 줄(걷음)\n\n## 11:00\n둘째 줄\n\n## 12:00\n셋째 줄\n',
      // Both rewrote the same line: Segno's stays and the dream's is reported.
      'memory/status.md': '# 현황\n- 하나를 꿈이 고침\n',
    },
    result: { status: 'done', blocks: { distill: 'done' }, changed: [] },
  });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.equal(readFileSync(path.join(home, 'prompt/user.md'), 'utf8'), '# 사용자\n새로 고른 것\n');
  const daily = readFileSync(path.join(home, 'memory/2026-10-20.md'), 'utf8');
  assert.match(daily, /첫 줄\(걷음\)/);
  assert.match(daily, /깨어 있는 내가 쓴 줄/);
  assert.equal(readFileSync(path.join(home, 'memory/status.md'), 'utf8'), '# 현황\n- 하나를 내가 고침\n');
  assert.deepEqual(record.conflicts, ['memory/status.md']);
  assert.deepEqual(record.changed, ['memory/2026-10-20.md']);
  assert.equal(record.status, 'partial');
  assert.equal(readDreamState(env).blocks, undefined, 'what did not come home is read again next night');
});

test('a child that breaks off after writing brings nothing home', async (t) => {
  const env = sandbox(t);
  const home = env.RUBATO_COMPANION_HOME;
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  write(env, 'prompt/user.md', '# 사용자\n원래\n');
  const record = await runCompanionDream({ env, launch, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [],
    spawnChild: async ({ cwd }) => {
      writeFileSync(path.join(cwd, 'prompt/user.md'), '# 사용자\n꿈이 실수로 고침\n');
      writeFileSync(path.join(cwd, 'memory/user.md'), '## 지금\n반쯤 쓴 것\n');
      throw new Error('the engine went away');
    } });
  assert.equal(record.status, 'failed');
  assert.equal(readFileSync(path.join(home, 'prompt/user.md'), 'utf8'), '# 사용자\n원래\n');
  assert.ok(!existsSync(path.join(home, 'memory/user.md')));
  assert.equal(readDreamState(env).blocks, undefined);
  assert.ok(!existsSync(path.join(dreamPaths(env).runs, record.runId, 'home')), 'a failed run leaves no copy of the home behind');
});

test('the dream copies only text and leaves no copy of the home behind; screenshots under notes/ stay where they are', async (t) => {
  const env = sandbox(t);
  const home = env.RUBATO_COMPANION_HOME;
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  write(env, 'notes/work/plan.md', '할 일');
  write(env, 'notes/work/screens/01.png', png);
  let seen;
  const dreamer = fakeDreamer({
    ...handWritten('memory/self.md'),
    onRun: ({ home: workHome }) => { seen = { text: existsSync(path.join(workHome, 'notes/work/plan.md')), png: existsSync(path.join(workHome, 'notes/work/screens/01.png')) }; },
  });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.equal(record.status, 'done', JSON.stringify(record));
  assert.deepEqual(seen, { text: true, png: false }, 'the dream reads the notes, not the screenshots');
  assert.deepEqual(record.changed, ['memory/self.md'], 'a screenshot the dream never saw is not read as deleted');
  assert.ok(readFileSync(path.join(home, 'notes/work/screens/01.png')).equals(png));
  const runDir = path.join(dreamPaths(env).runs, record.runId);
  assert.ok(existsSync(path.join(runDir, 'run.json')), 'the run record stays');
  assert.ok(!existsSync(path.join(runDir, 'home')), 'the copy of the home is gone once the run is over');
});

test('a night with nothing new calls no model, and a second dream waits for the first', async (t) => {
  const env = sandbox(t);
  const dreamer = fakeDreamer({ result: { status: 'done', blocks: {}, changed: [] } });
  // A first dream reads a week back; the week here is empty.
  const quiet = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.equal(quiet.status, 'noop');
  assert.equal(dreamer.calls.length, 0);

  mkdirSync(dreamPaths(env).dir, { recursive: true });
  // A process id no running process has: the dream that held the lock is gone.
  writeFileSync(dreamPaths(env).lock, JSON.stringify({ pid: 999_999_9, at: at(22, 4, 0) }));
  const busy = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(22, 4, 7), defaultsDir });
  assert.equal(busy.status, 'busy');
  // A lock left by a dream that died hours ago does not block the next night.
  write(env, 'memory/2026-10-23.md', '## 10:00\n하루', at(23, 10));
  const after = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(24, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.notEqual(after.status, 'busy');
});

test('the dream starts its home history and resident memory once and leaves the person\'s files', async (t) => {
  const env = sandbox(t);
  const home = env.RUBATO_COMPANION_HOME;
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  write(env, 'memory/MEMORY.md', '# 내가 쓴 상주 기억');
  const dreamer = fakeDreamer({ result: { status: 'done', blocks: { distill: 'done' }, changed: [] } });
  await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.equal(readFileSync(memoryPiecePath(env), 'utf8'), '# 내가 쓴 상주 기억');
  assert.ok(existsSync(path.join(home, '.git')));
  assert.equal(segnoPaths(env).home, home);
});

test('the resident guard preserves quotes across languages and counts Unicode code points, not bytes or UTF-16 units', () => {
  const memory = (quotes, filler = '') => Buffer.from(`# 기억\n\n## 잊으면 안 되는 말들\n${quotes.map((quote) => `- "${quote}"`).join('\n')}\n\n## 내가 나였던 말들\n${filler}\n`);
  assert.equal(guardResidentMemory(memory(['넌 내 편이잖아']), memory(['넌 내 편이잖아', '고마워'])), undefined);
  assert.deepEqual(guardResidentMemory(memory(['넌 내 편이잖아', '고마워']), memory(['고마워'])).missing, ['"넌 내 편이잖아"']);
  const english = Buffer.from('## Words to remember\n- "고마워"\n');
  assert.equal(guardResidentMemory(memory(['고마워']), english), undefined);
  assert.deepEqual(guardResidentMemory(english, memory([])).missing, ['"고마워"']);
  assert.equal(MEMORY_GUARD.targetChars, 5000);
  const full = '🌱'.repeat(MEMORY_GUARD.targetChars);
  assert.equal(guardResidentMemory(memory([]), Buffer.from(full)), undefined);
  assert.deepEqual(guardResidentMemory(memory([]), Buffer.from(full + '\n')), {
    reason: 'MEMORY.md exceeds its 5,000-character budget', afterChars: 5001, allowedMaxChars: 5000,
  });
  assert.equal(guardResidentMemory(memory(['a']), undefined).reason, 'MEMORY.md would be deleted');
});

test('a dream that would drop a protected quote leaves MEMORY.md as it was and brings the rest home; the night counts, as in Roo', async (t) => {
  const env = privateHome(t);
  const home = env.RUBATO_COMPANION_HOME;
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  write(env, 'memory/MEMORY.md', '# 기억\n\n## 잊으면 안 되는 말들\n- "넌 내 편이잖아"\n');
  let plan;
  const dreamer = fakeDreamer({ onRun: (seen) => { plan = seen.plan; },
    edits: { 'memory/MEMORY.md': '# 기억\n\n## 잊으면 안 되는 말들\n', 'memory/us.md': '## 지금\n' },
    result: { status: 'done', blocks: { distill: 'done' } } });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  // The dream saw what the guard would hold it to before it wrote.
  assert.deepEqual(plan.memoryGuard.protectedQuotes, ['"넌 내 편이잖아"']);
  assert.equal(plan.memoryGuard.allowedMaxChars, MEMORY_GUARD.targetChars);
  assert.equal(plan.memoryGuard.overTarget, false);
  assert.equal(record.status, 'partial');
  assert.equal(record.guarded[0].path, 'memory/MEMORY.md');
  assert.match(readFileSync(path.join(home, 'memory/MEMORY.md'), 'utf8'), /넌 내 편이잖아/);
  assert.deepEqual(record.changed, ['memory/us.md']);
  assert.ok(readDreamState(env).blocks.distill.lastAt.startsWith('2026-10-21T04:07'));
});

test('a night without listening still hears the talk for Segno\'s own words, and the listening mark stays', async (t) => {
  const env = privateHome(t);
  const session = segnoSession(env);
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  const state = { blocks: { distill: { lastAt: new Date(at(20, 4, 7)).toISOString() }, selfReview: { lastAt: new Date(at(20, 4, 7)).toISOString() } } };
  mkdirSync(dreamPaths(env).dir, { recursive: true });
  writeFileSync(dreamPaths(env).state, JSON.stringify(state));
  let plan;
  const dreamer = fakeDreamer({ onRun: (seen) => { plan = seen.plan; }, result: { status: 'done', blocks: { distill: 'done', selfReview: 'skipped' } } });
  await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [session] });
  assert.equal(plan.blocks.selfReview.due, false);
  assert.equal(plan.transcriptFor, 'voice');
  assert.match(readFileSync(plan.transcript, 'utf8'), /금요일 면접~ 챙겨둘게/);
  assert.equal(readDreamState(env).blocks.selfReview.lastAt, state.blocks.selfReview.lastAt);
});

test('mail, calendar or dated items can wake a quiet night; the old sweep runs only with private instructions', async (t) => {
  const quietState = (env) => {
    mkdirSync(dreamPaths(env).dir, { recursive: true });
    const recent = new Date(at(20, 4, 7)).toISOString();
    writeFileSync(dreamPaths(env).state, JSON.stringify({ blocks: { distill: { lastAt: recent }, selfReview: { lastAt: recent }, cleanup: { lastAt: recent } } }));
  };
  const run = async (env) => {
    let plan;
    const dreamer = fakeDreamer({ onRun: (seen) => { plan = seen.plan; }, result: { status: 'done', blocks: {} } });
    const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
    return { record, plan };
  };
  const quiet = sandbox(t);
  quietState(quiet);
  assert.equal((await run(quiet)).record.status, 'noop');

  const mail = sandbox(t);
  quietState(mail);
  writeFileSync(path.join(mail.PATH, 'himalaya'), '#!/bin/sh\n', { mode: 0o755 });
  const withMail = await run(mail);
  assert.equal(withMail.record.status, 'done');
  assert.deepEqual([withMail.plan.checks.mail, withMail.plan.checks.calendar], [true, false]);
  assert.ok(withMail.plan.checks.file.startsWith(dreamPaths(mail).runs), "the ledger the dream writes is the run's copy");

  const dated = sandbox(t);
  quietState(dated);
  write(dated, 'notes/held.md', '# 챙길 거\n\n## 날짜 있는 거\n- 10/20 면접\n\n## 맡긴 거\n');
  assert.equal((await run(dated)).record.status, 'done');
  const fresh = sandbox(t);
  quietState(fresh);
  write(fresh, 'notes/held.md', '# Held\n\n## Dated\n- 10/20 Interview\n\n## Handed over\n');
  assert.equal((await run(fresh)).plan.dated, true);

  const sweep = privateHome(t);
  mkdirSync(dreamPaths(sweep).dir, { recursive: true });
  const recent = new Date(at(20, 4, 7)).toISOString();
  writeFileSync(dreamPaths(sweep).state, JSON.stringify({ blocks: { distill: { lastAt: recent }, selfReview: { lastAt: recent },
    cleanup: { lastAt: new Date(at(13, 4, 7)).toISOString() } } }));
  assert.equal((await run(sweep)).record.status, 'noop', 'a sweep with no records to walk is nothing to do');
  write(sweep, 'memory/2026-10-15.md', '## 10:00\n옛날', at(15, 10));
  assert.equal((await run(sweep)).record.status, 'done');
});

test("Segno's work notes are read from the branch its conversation is on, not from a rewound one", async (t) => {
  const env = sandbox(t);
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  const id = '01a154ba-0000-7000-8000-000000000009';
  writeState({ sessionId: id }, env);
  const file = path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'sessions', `x_${id}.jsonl`);
  const note = (entryId, parentId, name, text) => ({ type: 'custom', customType: 'rubato.context-note.v1', id: entryId, parentId,
    timestamp: '2026-10-20T01:00:00.000Z', data: { path: name, text, windowId: 'w' } });
  writeFileSync(file, [
    { type: 'session', version: 3, id, timestamp: '2026-10-20T00:00:00.000Z', cwd: env.RUBATO_COMPANION_HOME },
    note('a', null, 'now.md', '옛 노트'),
    note('b', 'a', 'now.md', '되감기 전 노트'),
    note('c', 'a', 'now.md', '지금 노트: 금요일 면접 따라가는 중'),
    note('d', 'c', 'leads.md', '리드 하나'),
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');
  const before = sha(file);
  let plan;
  const dreamer = fakeDreamer({ onRun: (seen) => { plan = seen.plan; }, result: { status: 'done', blocks: {} } });
  await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [file] });
  const notes = readFileSync(plan.workNotes, 'utf8');
  assert.equal(notes, '## leads.md\n\n리드 하나\n\n## now.md\n\n지금 노트: 금요일 면접 따라가는 중\n');
  assert.equal(sha(file), before);
});

test('what came home is re-indexed for Segno\'s search, and the shared recall log gives the dream its often-recalled places', async (t) => {
  const env = sandbox(t);
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  const stateDir = env.MSEARCH_STATE_DIR;
  mkdirSync(stateDir, { recursive: true });
  // The log is shared by every msearch channel; a hit's key carries its channel (memory-search.py log_recall).
  const own = segnoSearchEnv(env).MSEARCH_CHANNEL;
  const search = (day, hits, { channel = own, caller = 'cli', hour = 12 } = {}) => JSON.stringify({ ts: new Date(at(day, hour)).toISOString(), caller, query: 'q',
    hits: hits.map(([rel, section], index) => ({ key: `msearch:memory:channel:${channel}:${rel}:${index}`, rel_path: rel, section })) });
  const user = ['user.md', '지금'];
  const us = ['us.md', '이야기'];
  writeFileSync(path.join(stateDir, 'recall-log.jsonl'), [
    // user.md on three days, one of them with two pieces in one search: a candidate, counted once per search.
    search(18, [user, user]), search(19, [user]), search(20, [user]), search(20, [user], { hour: 15 }),
    // us.md: twice on one day, once more another day, and on other channels or from a non-CLI caller: not three days of Segno's.
    search(20, [us]), search(20, [us], { hour: 16 }), search(19, [us]), search(18, [us], { channel: 'segno_0123456789' }),
    search(17, [us], { channel: 'rubato' }), search(16, [us], { caller: 'shadow' }),
    // A week and more ago: out of the window.
    search(1, [us]),
  ].join('\n') + '\n');
  const indexed = [];
  let plan;
  const dreamer = fakeDreamer({ onRun: (seen) => { plan = seen.plan; }, ...handWritten('memory/us.md') });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [],
    reindex: (environment) => { indexed.push(environment.RUBATO_COMPANION_HOME); return 'indexed 1 file'; } });
  assert.deepEqual(plan.recall.map(({ path: where, section, count, distinctDays }) => ({ where, section, count, distinctDays })),
    [{ where: 'memory/user.md', section: '지금', count: 4, distinctDays: 3 }]);
  assert.deepEqual(indexed, [env.RUBATO_COMPANION_HOME]);
  assert.equal(record.index, 'indexed 1 file');
  const failed = fakeDreamer({ code: 1 });
  await runCompanionDream({ env, launch, spawnChild: failed.spawnChild, now: () => at(22, 4, 7), defaultsDir, sessionFiles: () => [],
    reindex: () => { indexed.push('again'); return ''; } });
  assert.equal(indexed.length, 1, 'nothing came home, nothing to index');
});

test("the seen-mail ledger comes home only with the held list it feeds", async (t) => {
  const ledgerRun = async ({ code = 0, segnoEditsHeld = false } = {}) => {
    const env = sandbox(t);
    const home = env.RUBATO_COMPANION_HOME;
    write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
    write(env, 'notes/held.md', '# 챙길 거\n\n## 날짜 있는 거\n- 원래 줄\n\n## 맡긴 거\n');
    writeFileSync(path.join(env.PATH, 'himalaya'), '#!/bin/sh\n', { mode: 0o755 });
    mkdirSync(dreamPaths(env).dir, { recursive: true });
    writeFileSync(dreamPaths(env).checks, JSON.stringify({ alertedIds: { old: '2026-10-01' } }));
    const record = await runCompanionDream({ env, launch, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [],
      spawnChild: async (options) => {
        const plan = JSON.parse(readFileSync(path.join(options.env.DREAM_RUN_DIR, 'plan.json'), 'utf8'));
        writeFileSync(plan.checks.file, JSON.stringify({ alertedIds: { old: '2026-10-01', 'mail-42': '2026-10-21' } }));
        writeFileSync(path.join(options.cwd, 'notes/held.md'), '# 챙길 거\n\n## 날짜 있는 거\n- 꿈이 고친 줄: 메일 42 마감\n\n## 맡긴 거\n');
        if (segnoEditsHeld) writeFileSync(path.join(home, 'notes/held.md'), '# 챙길 거\n\n## 날짜 있는 거\n- 세뇨가 고친 줄\n\n## 맡긴 거\n');
        if (code !== 0) return { code };
        writeFileSync(path.join(options.env.DREAM_OUT_DIR, 'result.json'), JSON.stringify({ status: 'done', blocks: {} }));
        writeFileSync(options.logPath, 'MEMORY_DONE\n');
        return { code: 0 };
      } });
    return { record, ledger: JSON.parse(readFileSync(dreamPaths(env).checks, 'utf8')).alertedIds, held: readFileSync(path.join(home, 'notes/held.md'), 'utf8') };
  };
  const ok = await ledgerRun();
  assert.ok(ok.ledger['mail-42']);
  assert.match(ok.held, /메일 42/);
  const failed = await ledgerRun({ code: 1 });
  assert.equal(failed.record.status, 'failed');
  assert.equal(failed.ledger['mail-42'], undefined, 'the next dream sees mail 42 again');
  const conflicted = await ledgerRun({ segnoEditsHeld: true });
  assert.deepEqual(conflicted.record.conflicts, ['notes/held.md']);
  assert.equal(conflicted.ledger['mail-42'], undefined);
});

test("an existing-home search check uses its mapped cases without borrowing the default corpus", t => {
  const env = sandbox(t);
  const own = 'tests/original-golden.json';
  write(env, own, JSON.stringify({ cases: [{ query: "own", expected_any: [{ rel_path: "original.md" }] }] }));
  write(env, SEARCH_CASES, JSON.stringify({ cases: [{ query: "wrong", expected_empty: true }] }));
  const asked = [];
  const result = weeklySearchCheck(env.RUBATO_COMPANION_HOME, query => {
    asked.push(query); return [{ rel_path: "original.md" }];
  }, { ...env, RUBATO_COMPANION_LAYOUT: JSON.stringify({ searchCases: own }) });
  assert.deepEqual(asked, ["own"]);
  assert.deepEqual(result, { status: "passed", passed: 1, total: 1 });
});

test("Sunday's search check: no cases is said as such, a sandbox does not run it, and each case must find one of its places", async (t) => {
  const env = sandbox(t);
  const home = env.RUBATO_COMPANION_HOME;
  assert.deepEqual(weeklySearchCheck(home, () => []), { status: 'no-cases' });
  write(env, SEARCH_CASES, JSON.stringify({ cases: [
    { name: 'interview', query: '면접 언제', top_k: 2, expected_any: [{ rel_path: 'user.md', section: '지금' }] },
    { name: 'promise', query: '약속', expected_any: [{ rel_path: 'us.md', content: '먼저 물어' }] },
  ] }));
  assert.deepEqual(weeklySearchCheck(home, undefined), { status: 'not-run', reason: 'not the live home', total: 2 });
  const results = { '면접 언제': [{ rel_path: 'diary/2026-10-20.md', section: '밤' }, { rel_path: 'user.md', section: '지금' }],
    약속: [{ rel_path: 'us.md', section: '지금', content: '되돌리기 어려운 건 꼭 먼저 물어.' }] };
  assert.deepEqual(weeklySearchCheck(home, (query) => results[query]), { status: 'passed', passed: 2, total: 2 });
  assert.deepEqual(weeklySearchCheck(home, (query) => (query === '약속' ? [] : results[query])),
    { status: 'failed', passed: 1, total: 2, failures: ['promise'] });
  assert.equal(weeklySearchCheck(home, () => { throw new Error('msearch: redis down'); }).status, 'error');

  // On a Sunday the dream records it; the search is the live service's to pass.
  write(env, 'memory/2026-10-24.md', '## 10:05\n하루', at(24, 10, 5));
  const asked = [];
  const dreamer = fakeDreamer({ edits: { 'memory/weekly/2026-W43.md': '## Story\n면접을 준비했다.\n## Watch next week\n면접' },
    result: { status: 'done' } });
  const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(25, 4, 7), defaultsDir, sessionFiles: () => [],
    search: (query, topK, environment) => { asked.push([query, topK, environment.RUBATO_COMPANION_HOME]); return results[query]; } });
  assert.deepEqual(asked, [['면접 언제', 5, home], ['약속', 5, home]], "Roo's eval asks for five results unless a case says more");
  assert.equal(record.searchHealth.status, 'passed');
  assert.equal(readDreamState(env).weeklySearch.status, 'passed');
  assert.match(readFileSync(path.join(dreamPaths(env).log, '2026-10-25.md'), 'utf8'), /- 검색 점검: 2\/2 통과/);
});

test("each search case is judged as Roo's eval judges it", () => {
  const results = [
    { rel_path: 'diary/2026-10-20.md', section: '면접 얘기 들은 아침 [메타]', content: '기억 찾아본 얘기' },
    { rel_path: 'user.md', section: '지금', content: '예약된 것: 10/23 금요일 면접' },
    { rel_path: 'us.md', section: '이야기', content: '먼저 물어' },
  ];
  // Every expected field is a substring of the result's field: part of a section or a path is enough.
  assert.equal(judgeSearchCase({ expected_any: [{ rel_path: 'user', section: '지', content: '금요일 면접' }] }, results), true);
  assert.equal(judgeSearchCase({ top_k: 1, expected_any: [{ rel_path: 'user.md' }] }, results), false);
  assert.equal(judgeSearchCase({ expected_first: [{ rel_path: 'user.md' }] }, results), false);
  assert.equal(judgeSearchCase({ expected_first: [{ rel_path: 'diary/' }] }, results), true);
  assert.equal(judgeSearchCase({ expected_first: [{ rel_path: 'user.md' }] }, []), false);
  assert.equal(judgeSearchCase({ forbidden_first: [{ section: '[메타]' }] }, results), false, 'a memory about memory must not come first');
  assert.equal(judgeSearchCase({ forbidden_first: [{ section: '[메타]' }] }, []), true);
  assert.equal(judgeSearchCase({ forbidden: [{ rel_path: 'us.md' }] }, results), false);
  assert.equal(judgeSearchCase({ top_k: 2, forbidden: [{ rel_path: 'us.md' }] }, results), true);
  assert.equal(judgeSearchCase({ expected_empty: true }, []), true);
  assert.equal(judgeSearchCase({ expected_empty: true }, results), false);
  assert.equal(judgeSearchCase({ min_results: 4 }, results), false);
  assert.equal(judgeSearchCase({ max_results: 2 }, results), false);
  assert.equal(judgeSearchCase({ min_results: 1, max_results: 3, expected_any: [{ section: '이야기' }], forbidden_first: [{ rel_path: 'us.md' }] }, results), true);
});

test('a case that asks for more results than five gets them', (t) => {
  const env = sandbox(t);
  write(env, SEARCH_CASES, JSON.stringify({ cases: [{ name: 'deep', query: 'q', top_k: 8, expected_any: [{ rel_path: 'x' }] },
    { name: 'wide', query: 'r', top_k: 2, result_limit: 12, min_results: 10 }] }));
  const asked = [];
  const health = weeklySearchCheck(env.RUBATO_COMPANION_HOME, (query, limit) => { asked.push([query, limit]);
    return Array.from({ length: limit }, (_, index) => ({ rel_path: index === 7 ? 'x' : 'y' })); });
  assert.deepEqual(asked, [['q', 8], ['r', 12]]);
  assert.equal(health.status, 'passed');
});

test('a legacy 254-character baseline cannot lock out growth, even after shrinking; oversized memory is due on a quiet night', async (t) => {
  const env = privateHome(t);
  const home = env.RUBATO_COMPANION_HOME;
  const frame = '# 기억\n\n## 잊으면 안 되는 말들\n\n## 내가 나였던 말들\n';
  write(env, 'memory/MEMORY.md', frame);
  write(env, 'dream/state.json', JSON.stringify({ memoryGuard: { baselineChars: 254 } }));
  const night = async (day, text) => {
    if (day < 25) write(env, `memory/2026-10-${day - 1}.md`, '## 10:05\n하루', at(day - 1, 10, 5));
    let plan;
    const dreamer = fakeDreamer({ onRun: (seen) => { plan = seen.plan; }, edits: { 'memory/MEMORY.md': text }, result: { status: 'done', blocks: { distill: 'done' } } });
    const record = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(day, 4, 7), defaultsDir, sessionFiles: () => [] });
    return { record, plan };
  };
  const first = await night(21, '가'.repeat(3409));
  assert.equal(first.record.status, 'done');
  assert.equal(first.plan.memoryGuard.allowedMaxChars, 5000);
  assert.equal(readDreamState(env).memoryGuard, undefined);
  assert.equal((await night(22, frame)).record.status, 'done');
  assert.equal((await night(23, '가'.repeat(5000))).record.status, 'done');
  const rejected = await night(24, '나'.repeat(5001));
  assert.equal(rejected.record.status, 'partial');
  assert.equal(rejected.record.guarded[0].afterChars, 5001);
  assert.equal(readFileSync(path.join(home, 'memory/MEMORY.md'), 'utf8'), '가'.repeat(5000));
  write(env, 'memory/MEMORY.md', '다'.repeat(6000));
  const untouched = await night(25, '다'.repeat(6000));
  assert.equal(untouched.record.status, 'partial');
  assert.equal(untouched.record.guarded[0].afterChars, 6000);
  const compacted = await night(26, '라'.repeat(4900));
  assert.equal(compacted.plan.memoryGuard.overTarget, true);
  assert.equal(compacted.record.status, 'done');
  assert.equal(readFileSync(path.join(home, 'memory/MEMORY.md'), 'utf8'), '라'.repeat(4900));
});

test('a missing Git executable fails both dreams clearly before starting any model', t => {
  const env = sandbox(t);
  const script = `
    import { runCompanionDream } from ${JSON.stringify(new URL('../dream/dream.mjs', import.meta.url).href)};
    import { runDocsDream } from ${JSON.stringify(new URL('../dream/docs.mjs', import.meta.url).href)};
    import { readSettings } from ${JSON.stringify(new URL('../companion.mjs', import.meta.url).href)};
    for (const run of [runCompanionDream, runDocsDream]) {
      const record = await run({ manual: true, settings: readSettings() });
      console.log(JSON.stringify({ status: record.status, reason: record.reason }));
    }
  `;
  const results = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...env, USERPROFILE: env.HOME, SystemRoot: process.env.SystemRoot }, encoding: 'utf8',
  }).trim().split('\n').map(JSON.parse);
  assert.equal(results.length, 2);
  for (const record of results) {
    assert.equal(record.status, 'failed');
    assert.match(record.reason, /Git is unavailable.*Install Git/);
  }
});

test('the dream finds mail and calendar tools and keeps its PATH on macOS, Linux and Windows alike', (t) => {
  const env = sandbox(t);
  const dir = path.join(env.HOME, 'tools');
  mkdirSync(dir);
  // Named as PATHEXT spells it: Windows matches the extension in any case, Linux CI's filesystem does not.
  writeFileSync(path.join(dir, 'himalaya.EXE'), '');
  writeFileSync(path.join(dir, 'khal'), '#!/bin/sh\n', { mode: 0o755 });
  // Windows: the variable is Path, the delimiter ';', and the command carries an extension from PATHEXT.
  assert.equal(commandExists('himalaya', { Path: `C:\\nowhere;${dir}`, PATHEXT: '.COM;.EXE' }, 'win32'), true);
  assert.equal(commandExists('himalaya', { Path: dir, PATHEXT: '.CMD' }, 'win32'), false);
  assert.equal(commandExists('khal', { PATH: `/nowhere:${dir}` }, 'darwin'), true);
  assert.equal(commandExists('himalaya', { PATH: dir }, 'linux'), false, 'no .exe guessing off Windows');
  // The child's environment: Windows keeps its own Path and gets no Unix fallback or locale.
  const windows = workEnv({ Path: 'C:\\Tools', PATHEXT: '.EXE' }, { SEGNO_HOME: 'x' }, 'win32');
  assert.equal(windows.Path, 'C:\\Tools');
  assert.equal(windows.PATH, undefined);
  assert.equal(windows.LANG, undefined);
  const bare = workEnv({}, {}, 'darwin');
  assert.equal(bare.PATH, FALLBACK_PATH);
  assert.equal(bare.LANG, 'en_US.UTF-8');
  assert.equal(workEnv({ PATH: '/usr/bin', LANG: 'ko_KR.UTF-8' }, {}, 'linux').LANG, 'ko_KR.UTF-8');
});

test("the dream measures MEMORY.md with the guard's own count, not the shell's", async (t) => {
  const env = sandbox(t);
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  write(env, 'memory/MEMORY.md', '# 기억\n가나다\n');
  let counted;
  const dreamer = fakeDreamer({ onRun: (seen) => {
    counted = execFileSync('/bin/sh', ['-c', seen.plan.memoryGuard.countCommand], { cwd: seen.home, env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' }).trim();
    assert.equal(Number(counted), seen.plan.memoryGuard.currentChars);
  }, result: { status: 'done', blocks: {} } });
  await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => at(21, 4, 7), defaultsDir, sessionFiles: () => [] });
  assert.equal(counted, String([...'# 기억\n가나다\n'].length));
});

test('a reply the tool answered with an error, or never answered, is not heard as said', (t) => {
  const env = sandbox(t);
  const file = path.join(env.HOME, 'replies.jsonl');
  const at0 = at(20, 12);
  const call = (id, text, offset) => ({ type: 'message', timestamp: new Date(at0 + offset).toISOString(), message: { role: 'assistant',
    timestamp: at0 + offset, content: [{ type: 'toolCall', id, name: REPLY_TOOL, arguments: { text } }] } });
  const result = (id, isError, offset) => ({ type: 'message', timestamp: new Date(at0 + offset).toISOString(), message: { role: 'toolResult',
    toolName: REPLY_TOOL, toolCallId: id, timestamp: at0 + offset, isError, content: [{ type: 'text', text: isError ? 'failed' : 'sent' }] } });
  writeFileSync(file, [call('ok', '들은 말', 1), result('ok', false, 2), call('bad', '못 간 말', 3), result('bad', true, 4), call('lost', '모르는 말', 5)]
    .map((line) => JSON.stringify(line)).join('\n') + '\n');
  const out = exportTranscript([file], at0 - 1).markdown;
  assert.match(out, /\[reply\] 들은 말/);
  assert.match(out, /\[reply 안 감\] 못 간 말/);
  assert.match(out, /\[reply 확인 안 됨\] 모르는 말/);
  assert.doesNotMatch(out, /\[reply\] 못 간 말|\[reply\] 모르는 말/);
});

test('Dream follows the active branch through non-message entries, including for reply outcomes and dictation', t => {
  const file = path.join(sandbox(t).HOME, 'branch.jsonl');
  const row = (id, parentId, message) => ({ type: 'message', id, parentId, message });
  writeFileSync(file, [
    row('root', null, { timestamp: 1, role: 'user', content: 'before mark' }),
    row('call', 'root', { timestamp: 3, role: 'assistant', content: [{ type: 'toolCall', id: 'r', name: REPLY_TOOL, arguments: { text: 'sent?' } }] }),
    row('old', 'call', { timestamp: 4, role: 'toolResult', toolCallId: 'r', isError: false }),
    row('gone', 'old', { timestamp: 5, role: 'user', content: 'rewound', rubatoAppText: true }),
    { type: 'custom', id: 'fork', parentId: 'call' },
    row('live', 'fork', { timestamp: 6, role: 'user', content: 'kept', rubatoAppText: true }),
    row('later', 'live', { timestamp: 7, role: 'assistant', content: 'abandoned' }),
    { type: 'custom', id: 'leaf', parentId: 'live' },
  ].map(e => JSON.stringify(e)).join('\n'));
  const tr = exportTranscript([file], 2);
  assert.doesNotMatch(tr.markdown, /rewound|abandoned|before mark/);
  assert.match(tr.markdown, /\[reply 확인 안 됨\] sent\?/);
  assert.equal(tr.coveredThrough, 6);
  assert.deepEqual(tr.typedRanges.map(([a, b]) => tr.markdown.slice(a, b)), ['kept']);
});

test('Dream exports only original app words, never restart, generated, system or provider text as dictation', t => {
  const file = path.join(sandbox(t).HOME, 'origins.jsonl');
  const turns = [
    { content: 'restart', rubatoOrigin: 'restart', rubatoAppText: 'not human' },
    { content: `legacy restart: ${RESTART_CONTINUE_TEXT}` },
    { content: 'generated', rubatoAppText: null },
    { content: 'runtime', rubatoOrigin: 'runtime' },
    { content: 'direct client', rubatoOrigin: 'person', rubatoAppText: null },
    { content: SYSTEM_ANCHOR },
    { content: 'provider envelope', rubatoAppText: 'actual words' },
    { content: 'old words\n\n<t3_context version="1">\nprovider context\n</t3_context>' },
    { content: RESTART_CONTINUE_TEXT, rubatoOrigin: 'person', rubatoAppText: true },
  ];
  writeFileSync(file, turns.map((turn, i) => JSON.stringify({ type: 'message', message: { role: 'user', timestamp: i + 1, ...turn } })).join('\n'));
  const tr = exportTranscript([file], 0);
  assert.deepEqual(tr.typedRanges.map(([a, b]) => tr.markdown.slice(a, b)), ['actual words', 'old words', RESTART_CONTINUE_TEXT]);
  assert.equal(tr.messages, 4);
  assert.match(tr.markdown, /사용자\n\ndirect client/);
  assert.doesNotMatch(tr.markdown, /restart|generated|runtime|<system>|provider/);
});

test("the user's words for dictation go to the shared user memory's inbox, once each", async () => {
  const { forwardDictationTerms } = await import('../dream/dream.mjs');
  const root = mkdtempSync(path.join(tmpdir(), 'segno-dictation-'));
  try {
    const file = path.join(root, 'dictation-terms.jsonl');
    writeFileSync(file, [
      JSON.stringify({ term: 'ORBITAL', quote: 'ORBITAL 입금 화면 0원 표시 봐 줘' }),
      JSON.stringify({ term: 'ORBITAL' }),
      JSON.stringify({ term: '<bad>' }),
      'not json',
      JSON.stringify({ term: '  별구름  ', quote: '별구름' }),
      JSON.stringify({ term: '나무별', quote: '나무별', typed: true }),
      JSON.stringify({ term: '로바토', quote: '로바토' }),
      JSON.stringify({ term: '가짜', quote: '가짜' }),
    ].join('\n'));
    const journal = path.join(root, 'journal.jsonl');
    writeFileSync(journal, ['ORBITAL 입금 화면 0원 표시 봐 줘', '[voice] 나무별', '\u2063로바토', '별구름', '가짜']
      .map((content, i) => JSON.stringify({ type: 'message', message: { timestamp: i + 1, role: i === 4 ? 'assistant' : 'user', content } })).join('\n'));
    const tr = exportTranscript([journal], 0);
    const typedTurns = tr.typedRanges.map(([a, b]) => tr.markdown.slice(a, b));
    assert.deepEqual(typedTurns, ['ORBITAL 입금 화면 0원 표시 봐 줘', '별구름']);
    const env = { RUBATO_MEMORY_HOME: path.join(root, 'memory'), RUBATO_COMPANION_ID: 'segno' };
    assert.equal(forwardDictationTerms(file, { env, runId: 'r1', typedTurns, at: new Date('2026-11-20T04:00:00Z') }), 2);
    const inbox = JSON.parse(readFileSync(path.join(root, 'memory', 'agents', 'user.shared', 'runtime', 'inbox', 'segno-r1.json'), 'utf8'));
    assert.deepEqual(inbox.map((entry) => [entry.term, entry.quote ?? null, entry.project, entry.kind]),
      [['ORBITAL', null, 'segno', 'session'], ['별구름', null, 'segno', 'session']]);
    assert.doesNotMatch(JSON.stringify(inbox), /입금 화면/);
    assert.ok(inbox.every(item => item.typed === true));
    assert.equal(inbox[0].claim, 'The user says "ORBITAL"');
    assert.equal(forwardDictationTerms(path.join(root, 'none.jsonl'), { env, runId: 'r2' }), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('exportTranscript and exportWorkNotes stream multi-chunk JSONL with Korean text across chunk boundaries', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-dream-stream-'));
  try {
    const file = path.join(dir, 'big.jsonl');
    const pad = '가'.repeat(200_000); // ~600KB UTF-8, crosses 512KB chunk boundary mid-line
    const lines = [
      JSON.stringify({ type: 'session', id: 'sess-stream' }),
      JSON.stringify({ id: 'n1', parentId: null, type: 'message', timestamp: '2026-11-20T00:00:00Z', message: { role: 'user', content: pad } }),
      JSON.stringify({ id: 'n2', parentId: 'n1', type: 'custom', customType: NOTE_ENTRY, timestamp: '2026-11-25T00:00:00Z', data: { path: 'now.md', text: '스트리밍 노트 확인' } }),
      JSON.stringify({ id: 'n3', parentId: 'n2', type: 'message', timestamp: '2026-12-05T00:00:00Z', message: { role: 'user', content: '경계 넘어도 한글 안 깨짐' } }),
      JSON.stringify({ id: 'n4', parentId: 'n3', type: 'message', timestamp: '2026-12-05T00:01:00Z', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'reply', arguments: { text: '정상 수신' } }] } }),
      JSON.stringify({ id: 'n5', parentId: 'n4', type: 'message', timestamp: '2026-12-05T00:01:01Z', message: { role: 'toolResult', toolCallId: 'tc1', isError: false, content: 'ok' } }),
    ];
    writeFileSync(file, lines.join('\n') + '\n');
    const tr = exportTranscript([file], Date.parse('2026-12-01T00:00:00Z'));
    assert.equal(tr.messages, 2);
    assert.match(tr.markdown, /경계 넘어도 한글 안 깨짐/);
    assert.match(tr.markdown, /\[reply\] 정상 수신/);
    assert.doesNotMatch(tr.markdown, /가{100}/);
    const home = path.join(dir, 'home');
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, 'state.json'), JSON.stringify({ sessionId: 'sess-stream' }));
    const out = path.join(dir, 'work-notes.md');
    const res = exportWorkNotes({ ...process.env, RUBATO_COMPANION_HOME: home }, out, [file]);
    assert.equal(res, out);
    assert.match(readFileSync(out, 'utf8'), /스트리밍 노트 확인/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('dream writes pre-work running ledger across phases, runs heavy extraction/snapshot in child worker, and updates health.json', async (t) => {
  const env = sandbox(t);
  write(env, 'memory/2026-10-20.md', '## 10:05\n오늘의 기록', at(20, 10, 5));
  const seenPhases = [];
  const workerModes = [];
  const dreamer = fakeDreamer({
    ...handWritten('memory/us.md'),
  });
  const { spawnWorkerChild } = await import('../dream/dream.mjs');
  const record = await runCompanionDream({
    env,
    launch,
    spawnChild: dreamer.spawnChild,
    spawnWorker: async (opts) => {
      workerModes.push(opts.args[1]);
      return spawnWorkerChild(opts);
    },
    onPhase: (phase, { runFile }) => {
      const ledger = JSON.parse(readFileSync(runFile, 'utf8'));
      seenPhases.push({ phase, status: ledger.status, ledgerPhase: ledger.phase });
    },
    now: () => at(21, 4, 7),
    defaultsDir,
    sessionFiles: () => [],
  });
  assert.equal(record.status, 'done');
  assert.deepEqual(seenPhases.map((p) => p.phase), [...DREAM_PHASES]);
  assert.ok(seenPhases.every((p) => p.status === 'running' && p.phase === p.ledgerPhase));
  assert.deepEqual(workerModes, ['export', 'snapshot', 'bring-home'], 'heavy extraction, snapshot, and bring-home run in supervised child process');
  const health = readHealth(env);
  assert.equal(health.components.dream.status, 'ok');
  assert.equal(health.components.dream.consecutiveFailures, 0);
  assert.ok(health.components.dream.lastOkAt);
});

test('mid-phase dream crash marks run crashed, releases stale lock immediately, records health failure, and allows exactly one reduced-lookback same-day retry', async (t) => {
  const env = sandbox(t);
  const paths = dreamPaths(env);
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));

  // Simulate a crashed resident worker thread under the SAME engine PID during phase "child".
  const crashedAt = at(21, 4, 7);
  const crashedRunId = 'dream-2026-10-21T04-07-00-dead01';
  const crashedRunDir = path.join(paths.runs, crashedRunId);
  mkdirSync(crashedRunDir, { recursive: true });
  writeFileSync(path.join(crashedRunDir, 'run.json'), JSON.stringify({
    runId: crashedRunId,
    status: 'running',
    phase: 'child',
    pid: process.pid,
    lockToken: 'dead-thread-token-1',
    startedAt: '2026-10-21T04:07:00+09:00',
  }));
  writeFileSync(paths.lock, JSON.stringify({
    pid: process.pid,
    at: crashedAt,
    token: 'dead-thread-token-1',
    runId: crashedRunId,
  }));
  writeFileSync(paths.state, JSON.stringify({ lastAttemptDate: '2026-10-21', activeRunId: crashedRunId }));

  // Only 60 seconds later (far less than 2-hour STALE_LOCK_MS): recovery must mark crashed and release lock immediately!
  const recoveryAt = at(21, 4, 8);
  const recovered = recoverCrashedDreams({ env, now: () => recoveryAt });
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].status, 'crashed');
  assert.equal(recovered[0].crashedPhase, 'child');
  assert.equal(existsSync(paths.lock), false, 'stale lock must be released immediately without waiting 2 hours');

  const persistedRun = JSON.parse(readFileSync(path.join(crashedRunDir, 'run.json'), 'utf8'));
  assert.equal(persistedRun.status, 'crashed');
  assert.equal(persistedRun.crashedPhase, 'child');

  const healthAfterCrash = readHealth(env);
  assert.equal(healthAfterCrash.components.dream.status, 'degraded', 'single crash records degraded until repeated failure or >36h staleness (M3)');
  assert.equal(healthAfterCrash.components.dream.consecutiveFailures, 1);

  // Same-day reduced-lookback retry is now due!
  const due = dreamDue({ at: recoveryAt, state: readDreamState(env), enabled: true, busy: false });
  assert.equal(due.due, true);
  assert.equal(due.retry, true);

  // Run the retry: it succeeds with reduced lookback and flips health back to ok.
  const dreamer = fakeDreamer({ result: { status: 'done', blocks: { distill: 'done' }, changed: [] } });
  const retryRecord = await runCompanionDream({ env, launch, spawnChild: dreamer.spawnChild, now: () => recoveryAt, defaultsDir, sessionFiles: () => [] });
  assert.equal(retryRecord.status, 'done');
  assert.equal(retryRecord.retry, true);
  assert.equal(retryRecord.lookbackHours, REDUCED_LOOKBACK_HOURS);
  assert.equal(readHealth(env).components.dream.status, 'ok');

  // A second crash on the SAME day must NOT schedule an infinite retry loop.
  const secondRunId = 'dream-2026-10-21T04-20-00-dead02';
  mkdirSync(path.join(paths.runs, secondRunId), { recursive: true });
  writeFileSync(path.join(paths.runs, secondRunId, 'run.json'), JSON.stringify({
    runId: secondRunId, status: 'running', phase: 'export', pid: process.pid, lockToken: 'dead-thread-token-2', startedAt: '2026-10-21T04:20:00+09:00',
  }));
  recoverCrashedDreams({ env, now: () => at(21, 4, 21) });
  assert.equal(dreamDue({ at: at(21, 4, 22), state: readDreamState(env), enabled: true, busy: false }).due, false, 'at most one crash retry per day');
  // Two consecutive crashes without an intervening success escalate health status to failing (M3).
  const thirdRunId = 'dream-2026-10-21T04-22-00-dead03';
  mkdirSync(path.join(paths.runs, thirdRunId), { recursive: true });
  writeFileSync(path.join(paths.runs, thirdRunId, 'run.json'), JSON.stringify({
    runId: thirdRunId, status: 'running', phase: 'child', pid: process.pid, lockToken: 'dead-thread-token-3', startedAt: '2026-10-21T04:22:00+09:00',
  }));
  recoverCrashedDreams({ env, now: () => at(21, 4, 23) });
  assert.equal(readHealth(env).components.dream.status, 'failing');
  assert.equal(readHealth(env).components.dream.consecutiveFailures, 2);

  // Verify takeLock immediately reclaims a dead worker-thread v2 lock even without waiting 2h.
  writeFileSync(paths.lock, JSON.stringify({ pid: process.pid, at: at(21, 4, 25), token: 'orphaned-token' }));
  assert.equal(takeLock(paths.lock, at(21, 4, 26)), true);
});

test('truncated transcript advances selfReview.lastAt to coveredThrough, not runAt (H3)', async (t) => {
  const { TRANSCRIPT_BUDGET_CHARS, localIso } = await import('../dream/dream.mjs');
  const env = privateHome(t);
  const sessionFile = path.join(env.RUBATO_PI_CODING_AGENT_DIR, 'sessions', '2026-10-19T15-14-34-154Z_trunc.jsonl');
  const firstTs = at(20, 10, 0);
  const secondTs = at(20, 11, 0);
  const thirdTs = at(20, 12, 0);
  const halfBudget = 'x'.repeat(Math.floor(TRANSCRIPT_BUDGET_CHARS * 0.6));
  const entries = [
    { type: 'session', version: 3, id: 'trunc', timestamp: new Date(at(19, 15, 0)).toISOString(), cwd: env.RUBATO_COMPANION_HOME },
    { type: 'custom', customType: 'rubato.companion', data: {}, timestamp: new Date(at(19, 15, 1)).toISOString() },
    { type: 'message', timestamp: new Date(firstTs).toISOString(), message: { role: 'user', content: [{ type: 'text', text: halfBudget }] } },
    { type: 'message', timestamp: new Date(secondTs).toISOString(), message: { role: 'user', content: [{ type: 'text', text: halfBudget }] } },
    { type: 'message', timestamp: new Date(thirdTs).toISOString(), message: { role: 'user', content: [{ type: 'text', text: 'later unreviewed message' }] } },
  ];
  writeFileSync(sessionFile, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');

  const runAt = at(21, 4, 7);
  const dreamer = fakeDreamer({ result: { status: 'done', blocks: { distill: 'done', selfReview: 'done' }, changed: [] } });
  const record = await runCompanionDream({
    env,
    launch,
    spawnChild: dreamer.spawnChild,
    now: () => runAt,
    defaultsDir,
    sessionFiles: () => [sessionFile],
  });
  assert.equal(record.status, 'done');
  const state = readDreamState(env);
  assert.equal(state.blocks.selfReview.lastAt, localIso(firstTs), 'truncated selfReview must watermark at coveredThrough, not runAt');
  assert.notEqual(state.blocks.selfReview.lastAt, localIso(runAt));
});

test('dream worker-child never writes secret env vars to disk and cleans up worker req/res files (M2)', async (t) => {
  const { readdirSync } = await import('node:fs');
  const { spawnWorkerChild } = await import('../dream/dream.mjs');
  const env = {
    ...sandbox(t),
    ANTHROPIC_API_KEY: 'sk-test-secret-do-not-leak',
    OPENAI_API_KEY: 'sk-openai-secret-do-not-leak',
  };
  write(env, 'memory/2026-10-20.md', '## 10:05\n하루', at(20, 10, 5));
  const dreamer = fakeDreamer({ result: { status: 'done', blocks: { distill: 'done' }, changed: [] } });
  const seenReqContents = [];

  const record = await runCompanionDream({
    env,
    launch,
    spawnChild: dreamer.spawnChild,
    spawnWorker: async (opts) => {
      seenReqContents.push(readFileSync(opts.args[2], 'utf8'));
      return spawnWorkerChild(opts);
    },
    now: () => at(21, 4, 7),
    defaultsDir,
    sessionFiles: () => [],
  });
  assert.equal(record.status, 'done');
  assert.ok(seenReqContents.length >= 2);
  for (const content of seenReqContents) {
    assert.doesNotMatch(content, /sk-test-secret-do-not-leak|sk-openai-secret-do-not-leak|ANTHROPIC_API_KEY|OPENAI_API_KEY/);
  }

  // Walk every file remaining under dream/runs/ and ensure zero secret leaks and zero leftover worker-*-req/res.json.
  const runsDir = dreamPaths(env).runs;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        assert.doesNotMatch(entry.name, /^worker-.*-(req|res)\.json$/, `temp worker file must be cleaned up: ${entry.name}`);
        const body = readFileSync(full, 'utf8');
        assert.doesNotMatch(body, /sk-test-secret-do-not-leak|sk-openai-secret-do-not-leak/, `secret leaked into ${full}`);
      }
    }
  };
  walk(runsDir);
});

test('resolveModels keeps AGY models and runCompanionDream routes AGY rungs through AGY ACP', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'rb-dream-agy-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const compDir = path.join(home, '.rubato', 'companion');
  mkdirSync(compDir, { recursive: true });
  writeFileSync(path.join(compDir, 'settings.json'), JSON.stringify({
    enabled: true,
    dream: { models: [{ model: 'agy/agy-rubato-lead-sub/gemini-4-neon', reasoning: 'low' }] },
  }));
  writeFileSync(path.join(home, '.rubato', 'rubato.jsonc'), JSON.stringify({
    memory: { dream: { models: [{ model: 'openai-codex/gpt-6-luna', reasoning: 'low' }] } },
  }));

  const { resolveModels } = await import('../dream/service.mjs');
  const rungs = await resolveModels({ HOME: home });
  assert.equal(rungs.length, 1);
  assert.equal(rungs[0].model, 'agy/agy-rubato-lead-sub/gemini-4-neon');

  const env = sandbox(t);
  write(env, 'memory/2026-10-20.md', '## 10:05\nAGY 드림 확인', at(20, 10, 5));
  let agyCall = null;
  let stockCalls = 0;
  const record = await runCompanionDream({
    env,
    launch: async () => { throw new Error('standalone Node missing'); },
    models: [
      { model: 'openai-codex/gpt-6-luna', thinking: 'low' },
      { model: 'agy/agy-rubato-lead-sub/gemini-4-neon', thinking: 'low' },
    ],
    spawnChild: async () => { stockCalls += 1; return { code: 1 }; },
    runAgyChild: async (opts) => {
      agyCall = opts;
      const { edits, result } = handWritten('memory/self.md');
      writeFileSync(path.join(opts.extraEnv.SEGNO_HOME, 'memory', 'self.md'), edits['memory/self.md']);
      writeFileSync(path.join(opts.extraEnv.DREAM_OUT_DIR, 'result.json'), JSON.stringify(result));
      return { code: 0, stdout: 'done', stderr: '', error: null };
    },
    now: () => at(21, 4, 7),
    defaultsDir,
    sessionFiles: () => [],
  });
  assert.equal(record.status, 'done');
  assert.equal(stockCalls, 0, 'lazy stock launch failure falls through to AGY without invoking stock spawnChild');
  assert.equal(agyCall.model, 'agy/agy-rubato-lead-sub/gemini-4-neon');
  assert.equal(agyCall.tools, true);
  assert.ok(agyCall.addDirs.includes(agyCall.extraEnv.DREAM_OUT_DIR));

  const { residentGuardPlan } = await import('../dream/dream.mjs');
  const guardPlan = residentGuardPlan('짧은 글', 'memory/MEMORY.md', { nodeBin: '/opt/homebrew/bin/node' });
  assert.match(guardPlan.countCommand, /^'\/opt\/homebrew\/bin\/node'/);
  const windows = residentGuardPlan('', "Bob's notes/MEMORY.md", { platform: 'win32', electron: 'test' });
  assert.match(windows.countCommand, /^\$env:ELECTRON_RUN_AS_NODE='1'; & '.*' '.*' 'Bob''s notes\/MEMORY.md'$/);
});
