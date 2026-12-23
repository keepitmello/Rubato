import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ASK_FIRST_LIMIT, DEFAULT_ASK_FIRST, DEFAULT_SETTINGS, HEARTBEAT_MINUTES, askFirstText, PIECES, defaultPiecePath, REFLECT_NOTE_LIMIT, SEEDED_PIECES, basePiecePath, clearPersonaReviewRequest, composeCompanionPrompt,
  companionPaths, dismissWorkingLeads, moveBaseToDefault, pendingDefaultChanges, personalPiecePath, promoteThreadToOrdinary,
  readPersonaReviewRequest, readPieces, readSettings, readThreadPlacements, readWorkingDismissed, requestPersonaReview,
  restoreWorkingLeads, seedPromptPieces, writePiece, writeSettings,
} from '../companion.mjs';

const defaultsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'prompts', 'companion');

function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-companion-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'home') };
}

/** Rubato's defaults, copied so a test can change one the way an update would. */
function defaultsSandbox(t, edits = {}) {
  // Laid out as shipped: all companion pieces live in companion/.
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-defaults-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'companion');
  mkdirSync(dir);
  for (const { id } of PIECES) copyFileSync(defaultPiecePath(defaultsDir, id), defaultPiecePath(dir, id));
  for (const [id, text] of Object.entries(edits)) writeFileSync(path.join(dir, `${id}.pi.md`), text);
  return dir;
}

test('every piece has a product default; tools and the shared delivery piece have no personal version', () => {
  for (const { id } of PIECES) assert.ok(existsSync(defaultPiecePath(defaultsDir, id)), id);
  assert.deepEqual(PIECES.filter((piece) => !piece.editable).map((piece) => piece.id), ['tools', 'delivery']);
  for (const env of [{}, { RUBATO_COMPANION_MADE_IN_APP: '1' }]) {
    assert.equal(defaultPiecePath(defaultsDir, 'delivery', env), path.join(defaultsDir, 'delivery.pi.md'));
  }
});

test('a private persona with no copy of the shared delivery piece still gets it', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'rubato-private-'));
  try {
    const promptFiles = {};
    for (const { id } of PIECES.filter((piece) => !piece.shared)) {
      promptFiles[id] = path.join(home, `${id}.md`);
      writeFileSync(promptFiles[id], `private-${id}`);
    }
    // Roo's registration: its own file for every piece of its persona (registry promptFiles).
    const env = { RUBATO_COMPANION_HOME: home, RUBATO_COMPANION_ID: 'roo', RUBATO_COMPANION_PROMPT_FILES: JSON.stringify(promptFiles) };
    const prompt = composeCompanionPrompt({ defaultsDir, env });
    assert.ok(prompt.includes(`private-tools\n\n${readFileSync(defaultPiecePath(defaultsDir, 'delivery'), 'utf8').trim()}`));
    assert.doesNotMatch(prompt, /reach for a table or inline visual/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the shipped defaults name Segno and never hand the companion a waiting tool', () => {
  const prompt = composeCompanionPrompt({ defaultsDir, env: { RUBATO_COMPANION_HOME: '/nonexistent' } });
  assert.match(prompt, /Segno/);
  assert.doesNotMatch(prompt, /session_wait/);
});

test('a new home starts with the person\'s own copy of who Segno is, and the default it came from', (t) => {
  const env = sandbox(t);
  assert.deepEqual([...SEEDED_PIECES], ['preamble', 'soul', 'identity', 'user']);
  const result = seedPromptPieces({ defaultsDir, env });
  assert.deepEqual(result, { seeded: ['preamble', 'soul', 'identity', 'user'], kept: [] });
  for (const id of SEEDED_PIECES) {
    const defaultText = readFileSync(path.join(defaultsDir, `${id}.pi.md`), 'utf8').trim();
    assert.equal(readFileSync(personalPiecePath(env, id), 'utf8').trim(), defaultText, `${id} is copied`);
    assert.equal(readFileSync(basePiecePath(env, id), 'utf8').trim(), defaultText, `${id} remembers what it was copied from`);
  }
  for (const id of ['companion', 'tools']) {
    assert.equal(existsSync(personalPiecePath(env, id)), false, `${id} is Rubato's work rules and is not copied`);
    assert.equal(existsSync(basePiecePath(env, id)), false);
  }
  // A second setup leaves the copy alone; nothing in the prompt composer reads the base.
  assert.deepEqual(seedPromptPieces({ defaultsDir, env }), { seeded: [], kept: [...SEEDED_PIECES] });
  assert.equal(composeCompanionPrompt({ defaultsDir, env }),
    composeCompanionPrompt({ defaultsDir, env: { RUBATO_COMPANION_HOME: '/nonexistent' } }),
    'a copy of the default reads as the default, once');
});

test('seeding never rewrites a file the person wrote, and records no base for it', (t) => {
  const env = sandbox(t);
  seedPromptPieces({ defaultsDir, env });
  writeFileSync(personalPiecePath(env, 'soul'), 'my own soul\n');
  const result = seedPromptPieces({ defaultsDir, env });
  assert.deepEqual(result.seeded, [], 'nothing was copied over');
  assert.ok(result.kept.includes('soul'));
  assert.equal(readFileSync(personalPiecePath(env, 'soul'), 'utf8'), 'my own soul\n', 'their words stay exactly');
  // The base still names the default this copy started from: they edited a seeded copy.
  assert.equal(readFileSync(basePiecePath(env, 'soul'), 'utf8').trim(),
    readFileSync(path.join(defaultsDir, 'soul.pi.md'), 'utf8').trim());
  const unseeded = sandbox(t);
  mkdirSync(companionPaths(unseeded).prompt, { recursive: true });
  writeFileSync(personalPiecePath(unseeded, 'user'), 'about me\n');
  seedPromptPieces({ defaultsDir, env: unseeded });
  const user = readPieces({ defaultsDir, env: unseeded }).find((piece) => piece.id === 'user');
  assert.equal(user.personalText, 'about me');
  assert.equal(user.baseText, undefined);
  assert.equal(user.baseUnknown, true, 'an older home has no base, and we do not invent one');
});

test('a copy the person deleted comes back at the next setup, and the work rules never appear', (t) => {
  const env = sandbox(t);
  seedPromptPieces({ defaultsDir, env });
  rmSync(personalPiecePath(env, 'identity'));
  assert.deepEqual(seedPromptPieces({ defaultsDir, env }), { seeded: ['identity'], kept: ['preamble', 'soul', 'user'] });
  assert.deepEqual(readFileSync(personalPiecePath(env, 'identity'), 'utf8').trim(),
    readFileSync(path.join(defaultsDir, 'identity.pi.md'), 'utf8').trim());
  for (const id of ['companion', 'tools']) assert.equal(existsSync(personalPiecePath(env, id)), false);
});

test('a seeded copy reads as the person\'s own text, keeps its base through their edit, and loses it on reset', (t) => {
  const env = sandbox(t);
  seedPromptPieces({ defaultsDir, env });
  const pieces = readPieces({ defaultsDir, env });
  for (const id of SEEDED_PIECES) {
    const piece = pieces.find((entry) => entry.id === id);
    assert.equal(piece.personalText, piece.defaultText, `${id} is their copy from the start`);
    assert.equal(piece.baseText, piece.defaultText);
    assert.equal(piece.baseUnknown, undefined);
  }
  for (const id of ['companion', 'tools']) assert.equal(pieces.find((piece) => piece.id === id).personalText, undefined);
  const seededSoul = pieces.find((piece) => piece.id === 'soul').baseText;
  writePiece('soul', 'mine now', { defaultsDir, env });
  const edited = readPieces({ defaultsDir, env }).find((piece) => piece.id === 'soul');
  assert.equal(edited.personalText, 'mine now');
  assert.equal(edited.baseText, seededSoul, 'what it started from is still known after their edit');
  writePiece('soul', '', { defaultsDir, env });
  assert.equal(existsSync(basePiecePath(env, 'soul')), false, 'back to default leaves no stale base');
});

test('the companion is off until the person turns it on, then Own Time is on by default', (t) => {
  const env = sandbox(t);
  assert.deepEqual(readSettings(env), DEFAULT_SETTINGS);
  assert.equal(readSettings(env).enabled, false);
  assert.equal(readSettings(env).heartbeat.enabled, true);
});

test('saved settings merge over what is stored and refuse what the page cannot offer', (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  writeSettings({ heartbeat: { everyMinutes: 45 } }, env);
  writeSettings({ greetings: { enabled: false } }, env);
  writeSettings({ schedule: { sources: [{ location: 'https://cal.example/me.ics' }, { kind: 'markdown', location: '~/plan.md' }] } }, env);
  writeSettings({ call: { effort: 'low' } }, env);
  writeSettings({ location: { source: ' ~/.claude/roo-channel/state/user.json ' } }, env);
  assert.deepEqual(readSettings(env), { enabled: true, heartbeat: { ...DEFAULT_SETTINGS.heartbeat, everyMinutes: 45 }, greetings: { ...DEFAULT_SETTINGS.greetings, enabled: false },
    schedule: { sources: [{ kind: 'ics', location: 'https://cal.example/me.ics' }, { kind: 'markdown', location: '~/plan.md' }] }, location: { source: '~/.claude/roo-channel/state/user.json' }, call: { effort: 'low' },
    dream: DEFAULT_SETTINGS.dream,
    reply: { targets: {} },
    steer: { allow: [] },
    approval: { askFirst: null } });
  writeSettings({
    reply: {
      targets: {
        'team-work': { transport: 'tgd', chatId: '-1000000001', prefix: '[세뇨]', label: 'API 업무방(세뇨)' },
      },
    },
  }, env);
  writeSettings({ heartbeat: { everyMinutes: 30 } }, env);
  assert.deepEqual(readSettings(env).reply.targets, {
    'team-work': { transport: 'tgd', chatId: '-1000000001', prefix: '[세뇨]', label: 'API 업무방(세뇨)' },
  }, 'updating another setting preserves reply.targets');
  writeSettings({ reply: { targets: { 'team-work': null } } }, env);
  assert.deepEqual(readSettings(env).reply.targets, {}, 'null removes a configured target');
  assert.throws(() => writeSettings({ reply: { targets: { user: { chatId: '-1' } } } }, env), /invalid reply target alias/);
  assert.throws(() => writeSettings({ reply: { targets: { 'bad-room': { chatId: '' } } } }, env), /chatId/);
  assert.throws(() => writeSettings({ reply: { targets: { 'bad-room': { transport: 'sms', chatId: '-1' } } } }, env), /transport/);
  assert.throws(() => writeSettings({ greetings: { enabled: 'no' } }, env), /greetings\.enabled/);
  assert.throws(() => writeSettings({ schedule: { sources: 'x' } }, env), /schedule\.sources/);
  assert.throws(() => writeSettings({ schedule: { sources: [{ location: '' }] } }, env), /location/);
  assert.throws(() => writeSettings({ schedule: { sources: [{ kind: 'pdf', location: 'a' }] } }, env), /kind/);
  assert.throws(() => writeSettings({ schedule: { sources: Array.from({ length: 11 }, (_, i) => ({ location: `/s${i}.md` })) } }, env), /at most 10/);
  assert.throws(() => writeSettings({ heartbeat: { everyMinutes: 7 } }, env), /everyMinutes/);
  assert.throws(() => writeSettings({ enabled: 'yes' }, env), /enabled/);
  assert.throws(() => writeSettings({ call: { effort: 'max' } }, env), /call\.effort/);
  assert.throws(() => writeSettings({ location: 'here' }, env), /location must be an object/);
  writeFileSync(companionPaths(env).settings, '{ broken');
  assert.deepEqual(readSettings(env), DEFAULT_SETTINGS, 'an unreadable file reads as the defaults');
});

test('a home from before the greetings keeps its daily-report switch as the greetings switch', (t) => {
  const env = sandbox(t);
  mkdirSync(companionPaths(env).home, { recursive: true });
  writeFileSync(companionPaths(env).settings, JSON.stringify({ enabled: true, dailyReport: { enabled: false, time: '09:00' } }));
  assert.deepEqual(readSettings(env).greetings, { ...DEFAULT_SETTINGS.greetings, enabled: false });
  assert.equal('dailyReport' in readSettings(env), false);
});

test('explicit intervals and switches in older homes survive a read and an unrelated save', (t) => {
  const env = sandbox(t);
  writeSettings({ enabled: true }, env);
  for (const everyMinutes of [15, 30, 45, 60, 120, 240]) {
    const heartbeat = { enabled: false, everyMinutes, jitterMinutes: 0, quietHours: { enabled: false, start: '22:00', end: '05:10' } };
    writeFileSync(companionPaths(env).settings, JSON.stringify({ enabled: true, heartbeat }));
    assert.ok(HEARTBEAT_MINUTES.includes(everyMinutes));
    writeSettings({ greetings: { morning: false } }, env);
    assert.deepEqual(readSettings(env).heartbeat, { ...DEFAULT_SETTINGS.heartbeat, ...heartbeat });
  }
});

test('a pending wish quiets the heartbeat and no reflect note is set until the companion sets them otherwise', (t) => {
  const env = sandbox(t);
  assert.equal(readSettings(env).heartbeat.quietDuringWish, true);
  assert.equal(readSettings(env).heartbeat.reflectNote, '');
  writeSettings({ heartbeat: { quietDuringWish: false, reflectNote: '  heartbeat 스킬을 열어.\n' } }, env);
  assert.deepEqual(readSettings(env).heartbeat, { ...DEFAULT_SETTINGS.heartbeat, quietDuringWish: false, reflectNote: 'heartbeat 스킬을 열어.' });
  writeSettings({ heartbeat: { everyMinutes: 15 } }, env);
  assert.equal(readSettings(env).heartbeat.reflectNote, 'heartbeat 스킬을 열어.', 'another heartbeat field leaves the note');
  assert.throws(() => writeSettings({ heartbeat: { quietDuringWish: 'no' } }, env), /quietDuringWish/);
  assert.throws(() => writeSettings({ heartbeat: { reflectNote: 3 } }, env), /reflectNote/);
  assert.throws(() => writeSettings({ heartbeat: { reflectNote: 'x'.repeat(REFLECT_NOTE_LIMIT + 1) } }, env), /at most/);
  writeSettings({ heartbeat: { reflectNote: '' } }, env);
  assert.equal(readSettings(env).heartbeat.reflectNote, '');
  writeSettings({ heartbeat: { jitterMinutes: 15, quietHours: { start: '23:00', end: '08:00' } } }, env);
  assert.equal(readSettings(env).heartbeat.jitterMinutes, 15);
  assert.deepEqual(readSettings(env).heartbeat.quietHours, { enabled: true, start: '23:00', end: '08:00' });
  assert.throws(() => writeSettings({ heartbeat: { jitterMinutes: 7 } }, env), /jitterMinutes/);
  assert.throws(() => writeSettings({ heartbeat: { quietHours: { start: '25:00' } } }, env), /HH:MM/);
});

test('a personal piece replaces only that piece, and saving the default or nothing removes it', (t) => {
  const env = sandbox(t);
  writePiece('user', 'I run a small studio.', { defaultsDir, env });
  const pieces = readPieces({ defaultsDir, env });
  assert.equal(pieces.find((piece) => piece.id === 'user').personalText, 'I run a small studio.');
  assert.equal(pieces.find((piece) => piece.id === 'soul').personalText, undefined);
  const prompt = composeCompanionPrompt({ defaultsDir, env });
  assert.match(prompt, /I run a small studio\./);
  assert.ok(prompt.includes(readFileSync(path.join(defaultsDir, 'soul.pi.md'), 'utf8').trim()));

  const userDefault = readFileSync(path.join(defaultsDir, 'user.pi.md'), 'utf8');
  writePiece('user', `${userDefault}\n`, { defaultsDir, env });
  assert.equal(existsSync(path.join(companionPaths(env).prompt, 'user.md')), false);
  writePiece('soul', 'mine', { defaultsDir, env });
  writePiece('soul', '   ', { defaultsDir, env });
  assert.equal(existsSync(path.join(companionPaths(env).prompt, 'soul.md')), false);
});

test('a personal file left for the tools piece is never read', (t) => {
  const env = sandbox(t);
  mkdirSync(companionPaths(env).prompt, { recursive: true });
  writeFileSync(path.join(companionPaths(env).prompt, 'tools.md'), 'invented tools');
  assert.doesNotMatch(composeCompanionPrompt({ defaultsDir, env }), /invented tools/);
  assert.throws(() => writePiece('nope', 'x', { defaultsDir, env }), /Unknown prompt piece/);
});

test("the space beside Segno's chat lists what it follows and what recently finished", async (t) => {
  const { composePanel, followingStore, readFinished, readPanel, writePanel, FINISHED_LIMITS } = await import('../companion.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-companion-panel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { RUBATO_COMPANION_HOME: dir };
  const store = followingStore(env);
  const now = Date.now();
  store.finished({ sessionId: 'old', outcome: 'completed', at: now - FINISHED_LIMITS.ageMs - 1, title: 'Old' });
  store.finished({ sessionId: 'done', outcome: 'completed', at: now - 1000, title: 'Fix login', cwd: '/w/app' });
  store.finished({ sessionId: 'again', outcome: 'stopped', at: now - 500, title: 'Payments' });
  assert.deepEqual(readFinished(env, { now }).map((entry) => entry.sessionId), ['again', 'done'], 'newest first, older than a day dropped');
  const rows = [
    { sessionId: 'run', title: 'Login timeout', cwd: '/w/demo-site', status: 'running' },
    { sessionId: 'ask', title: 'Deploy', cwd: '/w/ops', status: 'waiting' },
    { sessionId: 'answered', title: 'Docs', cwd: '/w/docs', status: 'idle' },
    { sessionId: 'again', title: 'Payments v2', cwd: '/w/pay', status: 'running' },
    { sessionId: 'done', title: 'Fix login', cwd: '/w/app', status: 'idle' },
  ];
  // 'done' ended and is still followed for what its background work wakes: idle, it stays finished.
  const following = { run: { since: now - 60_000 }, ask: { since: now - 30_000 }, answered: { since: now - 90_000, asked: true }, again: { since: now - 10 },
    done: { since: now - 2000, ended: true } };
  const panel = composePanel({ following, finished: readFinished(env, { now }), rows });
  assert.deepEqual(panel.leads.map((lead) => [lead.sessionId, lead.state, lead.title]), [
    ['answered', 'asked', 'Docs'], ['run', 'running', 'Login timeout'], ['ask', 'asked', 'Deploy'], ['again', 'running', 'Payments v2']]);
  assert.equal(panel.leads[1].cwd, '/w/demo-site');
  assert.equal(panel.leads[1].since, now - 60_000);
  // A conversation followed again is not also listed as finished.
  assert.deepEqual(panel.finished.map((entry) => [entry.sessionId, entry.outcome, entry.title]), [['done', 'completed', 'Fix login']]);
  assert.equal(writePanel(panel, env), true);
  assert.equal(writePanel(panel, env), false, 'an unchanged panel is not rewritten');
  assert.deepEqual(readPanel(env).leads, panel.leads);
  // Woken again by its own work, it is listed as working, not as finished.
  const woken = composePanel({ following, finished: readFinished(env, { now }),
    rows: rows.map((row) => row.sessionId === 'done' ? { ...row, status: 'running' } : row) });
  assert.equal(woken.leads.find((lead) => lead.sessionId === 'done')?.state, 'running');
  assert.deepEqual(woken.finished, []);
});

test("an ending the person closed leaves the space for good; the same conversation finishing again shows anew", async (t) => {
  const { dismissFinished, restoreFinished, splitDismissed, followingStore, readDismissed, readFinished, withoutDismissed, FINISHED_LIMITS } = await import('../companion.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-companion-dismiss-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { RUBATO_COMPANION_HOME: dir };
  const now = Date.now();
  const store = followingStore(env);
  store.finished({ sessionId: 'a', outcome: 'completed', at: now - 2000, title: 'Fix login' });
  store.finished({ sessionId: 'b', outcome: 'failed', at: now - 1000, title: 'Payments' });
  dismissFinished([{ sessionId: 'a', at: now - 2000 }], env, { now });
  dismissFinished([{ sessionId: 'a', at: now - 2000 }], env, { now });
  assert.equal(readDismissed(env, { now }).length, 1, 'closing twice keeps one record');
  assert.deepEqual(withoutDismissed(readFinished(env, { now }), env).map((entry) => entry.sessionId), ['b']);
  const split = splitDismissed(readFinished(env, { now }), env, { now });
  assert.deepEqual(split.open.map((entry) => entry.sessionId), ['b']);
  assert.deepEqual(split.dismissed.map((entry) => entry.sessionId), ['a']);
  restoreFinished([{ sessionId: 'a', at: now - 2000 }], env, { now });
  assert.deepEqual(splitDismissed(readFinished(env, { now }), env, { now }).open.map((entry) => entry.sessionId), ['b', 'a']);
  assert.deepEqual(splitDismissed(readFinished(env, { now }), env, { now }).dismissed, []);
  dismissFinished([{ sessionId: 'a', at: now - 2000 }], env, { now });
  assert.deepEqual(readFinished(env, { now }).map((entry) => entry.sessionId), ['b', 'a'], "the companion's own record stays");
  // Handed work again, the conversation finishes again: that ending is new and shows.
  store.finished({ sessionId: 'a', outcome: 'completed', at: now - 10, title: 'Fix login again' });
  assert.deepEqual(withoutDismissed(readFinished(env, { now }), env).map((entry) => entry.sessionId), ['a', 'b']);
  // Records go when the endings themselves would have.
  assert.deepEqual(readDismissed(env, { now: now + FINISHED_LIMITS.ageMs }), []);
  assert.throws(() => dismissFinished([{ sessionId: 'a' }], env), TypeError);
  assert.throws(() => dismissFinished('a', env), TypeError);
  assert.throws(() => restoreFinished([{ sessionId: 'a' }], env), TypeError);
});

test("Segno's art is one swappable file per expression: the person's own, else the default that ships", async (t) => {
  const { stageArtFile, companionPaths, STAGE_STATES } = await import('../companion.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-companion-art-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { RUBATO_COMPANION_HOME: dir };
  for (const state of STAGE_STATES) {
    assert.match(stageArtFile(env, state), new RegExp(`harness/companion/art/stage-${state}\\.webp$`));
    assert.ok(existsSync(stageArtFile(env, state)), state);
  }
  assert.throws(() => stageArtFile(env, 'dancing'), /Unknown stage state/);
  mkdirSync(companionPaths(env).art, { recursive: true });
  writeFileSync(path.join(companionPaths(env).art, 'stage.png'), 'png');
  assert.equal(stageArtFile(env, 'working'), path.join(dir, 'art', 'stage.png'), 'one file of their own stands for every state');
  writeFileSync(path.join(companionPaths(env).art, 'stage-night.webp'), 'webp');
  assert.equal(stageArtFile(env, 'night'), path.join(dir, 'art', 'stage-night.webp'));
  assert.equal(stageArtFile(env, 'idle'), path.join(dir, 'art', 'stage.png'));
});

test("a companion's face for the phone: its own avatar, else its idle stage, else none", async (t) => {
  const { avatarFile, companionPaths } = await import('../companion.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-companion-avatar-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const roo = { HOME: dir, RUBATO_COMPANION_HOME: dir, RUBATO_COMPANION_ID: 'roo' };
  assert.equal(avatarFile(roo), null, 'no art of its own and no shipped default');
  mkdirSync(companionPaths(roo).art, { recursive: true });
  writeFileSync(path.join(companionPaths(roo).art, 'stage.png'), 'png');
  assert.equal(avatarFile(roo), path.join(dir, 'art', 'stage.png'));
  writeFileSync(path.join(companionPaths(roo).art, 'avatar.jpg'), 'jpg');
  assert.equal(avatarFile(roo), path.join(dir, 'art', 'avatar.jpg'));
});

test('a default that moved away from the base is a review; moving the base settles it', (t) => {
  const env = sandbox(t);
  const before = defaultsSandbox(t);
  seedPromptPieces({ defaultsDir: before, env });
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: before, env }), [], 'nothing moved yet');
  const after = defaultsSandbox(t, { soul: '# I am Segno\n\nA new default voice.\n' });
  const pending = pendingDefaultChanges({ defaultsDir: after, env });
  assert.deepEqual(pending.map((change) => change.id), ['soul']);
  assert.equal(pending[0].defaultPath, path.join(after, 'soul.pi.md'), 'the wake names the file Segno reads');
  const piece = readPieces({ defaultsDir: after, env }).find((entry) => entry.id === 'soul');
  assert.equal(piece.defaultChanged, true, 'the page marks it');
  assert.ok(piece.baseText.length > 0);
  moveBaseToDefault('soul', { defaultsDir: after, env });
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: after, env }), [], 'the same change does not wake again');
  assert.equal(readFileSync(basePiecePath(env, 'soul'), 'utf8').trim(), '# I am Segno\n\nA new default voice.');
  assert.equal(readPieces({ defaultsDir: after, env }).find((entry) => entry.id === 'soul').defaultChanged, undefined);
  const later = defaultsSandbox(t, { soul: '# I am Segno\n\nA third default voice.\n' });
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: later, env }).map((change) => change.id), ['soul'],
    'a newer default is a new review');
});

test('a copy with no base is compared but never reviewed on its own', (t) => {
  const env = sandbox(t);
  const after = defaultsSandbox(t);
  mkdirSync(companionPaths(env).prompt, { recursive: true });
  writeFileSync(personalPiecePath(env, 'soul'), 'my own soul\n');
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: after, env }), [], 'no base, nothing to compare with');
  const piece = readPieces({ defaultsDir: after, env }).find((entry) => entry.id === 'soul');
  assert.equal(piece.baseUnknown, true);
  assert.equal(piece.defaultChanged, undefined);
});

test('a legacy Segno copy with no base still gets a one-time review when upstream marks it recommended', (t) => {
  const env = sandbox(t);
  const updated = defaultsSandbox(t, {
    soul: '# I am Segno\n\nMajor voice overhaul.\n',
    identity: '# Identity\n\nMinor wording tweak.\n',
  });
  writeFileSync(path.join(updated, 'default-update-notes.json'), JSON.stringify({
    version: '0.2.22',
    pieces: {
      soul: { recommended: true, note: 'Major selfhood and FDE upgrade.' },
      identity: { recommended: false, note: 'Minor wording tweak.' },
    },
  }));
  mkdirSync(companionPaths(env).prompt, { recursive: true });
  writeFileSync(personalPiecePath(env, 'soul'), 'my legacy soul\n');
  writeFileSync(personalPiecePath(env, 'identity'), 'my legacy identity\n');

  const pending = pendingDefaultChanges({ defaultsDir: updated, env });
  assert.deepEqual(pending.map((change) => change.id), ['soul']);
  assert.equal(pending[0].baseUnknown, true);
  assert.equal(pending[0].updateNote?.recommended, true);
  assert.equal(pending[0].updateNote?.version, '0.2.22');

  // Private hand-registered companions and app-made companions are untouched by Segno's default notes.
  const privateEnv = { ...env, RUBATO_COMPANION_ID: 'roo', RUBATO_COMPANION_RECORDS_ONLY: '1' };
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: updated, env: privateEnv }), []);
  const appMadeEnv = { ...env, RUBATO_COMPANION_ID: 'milo', RUBATO_COMPANION_MADE_IN_APP: '1' };
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: updated, env: appMadeEnv }), []);

  // Healing .base/ via moveBaseToDefault settles the legacy copy so it does not wake twice.
  moveBaseToDefault('soul', { defaultsDir: updated, env });
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: updated, env }), []);
  assert.equal(readFileSync(basePiecePath(env, 'soul'), 'utf8').trim(), '# I am Segno\n\nMajor voice overhaul.');
});

test('a copy the person already edited is still reviewed from the base it was seeded from', (t) => {
  const env = sandbox(t);
  const before = defaultsSandbox(t);
  seedPromptPieces({ defaultsDir: before, env });
  writePiece('soul', 'my own soul', { defaultsDir: before, env });
  const after = defaultsSandbox(t, { soul: '# A new default soul\n' });
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: after, env }).map((change) => change.id), ['soul']);
  assert.equal(readFileSync(personalPiecePath(env, 'soul'), 'utf8').trim(), 'my own soul', 'their file is not touched');
});

test('the page asks for a review with a request the control tower can read and clear', (t) => {
  const env = sandbox(t);
  assert.equal(readPersonaReviewRequest(env), undefined);
  requestPersonaReview(env, { at: Date.parse('2026-10-20T05:00:00.000Z') });
  assert.equal(readPersonaReviewRequest(env), '2026-10-20T05:00:00.000Z');
  clearPersonaReviewRequest(env);
  assert.equal(readPersonaReviewRequest(env), undefined);
});

test('resetting a piece is one step: when its base cannot be removed, the person\'s file stays', (t) => {
  if (process.getuid?.() === 0) return;
  const env = sandbox(t);
  writePiece('user', 'I run a studio.', { defaultsDir, env });
  const base = basePiecePath(env, 'user');
  mkdirSync(path.dirname(base), { recursive: true });
  writeFileSync(base, 'old default\n');
  chmodSync(path.dirname(base), 0o500);
  try {
    assert.throws(() => writePiece('user', '', { defaultsDir, env }));
    assert.equal(readFileSync(personalPiecePath(env, 'user'), 'utf8'), 'I run a studio.\n');
    assert.equal(readFileSync(base, 'utf8'), 'old default\n');
  } finally { chmodSync(path.dirname(base), 0o700); }
  assert.deepEqual(writePiece('user', '', { defaultsDir, env }), { personal: false });
  assert.equal(existsSync(personalPiecePath(env, 'user')), false);
  assert.deepEqual(readdirSync(companionPaths(env).prompt).filter((name) => name.includes('.removing')), []);
});

test('pendingDefaultChanges detects bundled companion.pi.md updates for personalized prompt/companion.md without overwriting', (t) => {
  const env = sandbox(t);
  const v1 = defaultsSandbox(t, { companion: '# Companion Rules v1\n\nOriginal bundled wording.\n' });
  const v2 = defaultsSandbox(t, { companion: '# Companion Rules v2\n\nUpdated bundled wording.\n' });

  // Without a personal prompt/companion.md, the home follows bundled defaults directly (no review card).
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: v2, env }), []);

  // Legacy personalized prompt/companion.md with no .base/companion.md triggers a one-time review card.
  mkdirSync(companionPaths(env).prompt, { recursive: true });
  writeFileSync(personalPiecePath(env, 'companion'), '# My Personalized Companion Rules\n');
  const first = pendingDefaultChanges({ defaultsDir: v1, env });
  assert.deepEqual(first.map((change) => change.id), ['companion']);
  assert.equal(first[0].baseUnknown, true);
  assert.equal(readFileSync(personalPiecePath(env, 'companion'), 'utf8'), '# My Personalized Companion Rules\n', 'must never overwrite personal file');

  // Moving base to v1 clears the review until v2 arrives.
  moveBaseToDefault('companion', { defaultsDir: v1, env });
  assert.deepEqual(pendingDefaultChanges({ defaultsDir: v1, env }), []);
  const second = pendingDefaultChanges({ defaultsDir: v2, env });
  assert.deepEqual(second.map((change) => change.id), ['companion']);
  assert.equal(second[0].baseText, '# Companion Rules v1\n\nOriginal bundled wording.');
  assert.equal(readFileSync(personalPiecePath(env, 'companion'), 'utf8'), '# My Personalized Companion Rules\n', 'personal file stays untouched');
});

test('bundled companion.pi.md no longer contradicts external reply capability', () => {
  const text = readFileSync(path.join(defaultsDir, 'companion.pi.md'), 'utf8');
  assert.doesNotMatch(text, /내 손으로 다른 사람한테 바로 보내는 길은 없어/);
  assert.match(text, /configured external target via `reply`.*scope.*ask first/);
});

test('what the companion asks first: the person writes it; null keeps the default, an empty text means nothing beyond what goes outside (intent segno-lead-depth)', (t) => {
  const env = sandbox(t);
  assert.equal(readSettings(env).approval.askFirst, null);
  assert.equal(askFirstText(readSettings(env)), DEFAULT_ASK_FIRST);
  assert.match(DEFAULT_ASK_FIRST, /^- Screens and design/m);
  assert.match(DEFAULT_ASK_FIRST, /^- Four or more team members, or work that runs past a day$/m);
  writeSettings({ approval: { askFirst: '  - DB 마이그레이션은 묻고, 새 테이블 추가는 알아서 해\n- 화면  ' } }, env);
  assert.equal(askFirstText(readSettings(env)), '- DB 마이그레이션은 묻고, 새 테이블 추가는 알아서 해\n- 화면', 'the person\'s text is used as written, trimmed');
  writeSettings({ heartbeat: { everyMinutes: 45 } }, env);
  assert.match(readSettings(env).approval.askFirst, /DB 마이그레이션/, 'another field\'s save keeps it');
  writeSettings({ approval: { askFirst: '' } }, env);
  assert.equal(askFirstText(readSettings(env)), '');
  writeSettings({ approval: { askFirst: null } }, env);
  assert.equal(askFirstText(readSettings(env)), DEFAULT_ASK_FIRST, 'null goes back to the default');
  assert.throws(() => writeSettings({ approval: { askFirst: 3 } }, env), /approval.askFirst must be text/);
  assert.throws(() => writeSettings({ approval: [] }, env), /approval must be an object/);
  assert.throws(() => writeSettings({ approval: { askFirst: 'x'.repeat(ASK_FIRST_LIMIT + 1) } }, env), /at most/);
});

test('the composed prompt carries the person\'s ask-first list right after the companion piece, a personal companion piece too', (t) => {
  const env = sandbox(t);
  const prompt = composeCompanionPrompt({ defaultsDir, env });
  const work = prompt.indexOf(readFileSync(path.join(defaultsDir, 'companion.pi.md'), 'utf8').trim());
  const list = prompt.indexOf('## Ask first');
  assert.ok(work >= 0 && list > work, 'after the work rules');
  assert.ok(prompt.includes(DEFAULT_ASK_FIRST));
  writePiece('companion', '# 내가 사는 법\n\n내 방식.', { defaultsDir, env });
  writeSettings({ approval: { askFirst: '- 화면만 물어봐' } }, env);
  const own = composeCompanionPrompt({ defaultsDir, env });
  assert.match(own, /내 방식\.\n\n## Ask first\n\n[^\n]+\n\n- 화면만 물어봐/);
  assert.ok(!own.includes(DEFAULT_ASK_FIRST));
  writeSettings({ approval: { askFirst: '' } }, env);
  assert.match(composeCompanionPrompt({ defaultsDir, env }), /## Ask first\n\n[^\n]+\n\nNo additional criteria\./);
});

test('working lead dismissals persist beside placements, prune past 7d, and restore on undo', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-dismiss-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { RUBATO_COMPANIONS_FILE: path.join(dir, 'companions.json'), RUBATO_COMPANION_HOME: path.join(dir, 'home') };
  const t0 = 1_700_000_000_000;
  promoteThreadToOrdinary('sess-ordinary', { companionId: 'segno', now: t0 }, env);
  const afterDismiss = dismissWorkingLeads(['sess-a', 'sess-b'], { now: t0, minTimestamp: t0 + 500 }, env);
  assert.equal(afterDismiss.workingDismissed['sess-a'], t0 + 500);
  assert.equal(afterDismiss.workingDismissed['sess-b'], t0 + 500);
  assert.equal(readThreadPlacements(env)['sess-ordinary']?.mode, 'ordinary', 'dismiss keeps existing placements');
  promoteThreadToOrdinary('sess-ordinary-2', { companionId: 'segno', now: t0 + 1000 }, env);
  assert.equal(readWorkingDismissed(env, { now: t0 + 1000 })['sess-a'], t0 + 500, 'promote keeps existing dismissals');
  const afterRestore = restoreWorkingLeads(['sess-a'], { now: t0 + 2000 }, env);
  assert.equal(afterRestore.workingDismissed['sess-a'], undefined);
  assert.equal(afterRestore.workingDismissed['sess-b'], t0 + 500);
  const eightDaysLater = t0 + 8 * 24 * 60 * 60 * 1000;
  assert.deepEqual(readWorkingDismissed(env, { now: eightDaysLater }), {});
});
