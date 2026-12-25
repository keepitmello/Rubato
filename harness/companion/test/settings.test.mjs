// Settings by talking to Segno (intent companion-segno rev 8, user item c5ba3d77): read and changed
// through the Settings page's own code, changed only in a turn the user opened, secrets never.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCompanionService } from '../../t3-integration/src/companion/service.mjs';
import { companionSettings, isUserOrigin } from '../settings.mjs';
import { DEFAULT_SETTINGS, HEARTBEAT_MINUTES, readSettings, writeState } from '../companion.mjs';
import { readMessengerSettings, writePairing, writeSecret } from '../messenger/store.mjs';
import { answerEntry, appEntry, channelEntry, noticeEntry, wakeEntry } from '../messenger/test/helpers.mjs';
import { WAKES } from '../../pi-runtime/features/session-link/message.mjs';

const defaultsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'prompts', 'companion');
const TOKEN = '123456789:AAaaBBbbCCccDDddEEeeFFffGGhh';

/** `telegram` is the product switch (messenger/store.mjs TELEGRAM_ENABLED); most tests here keep the Telegram code covered. */
function setup(t, { telegram = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-settings-talk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { RUBATO_COMPANION_HOME: path.join(dir, 'home'), HOME: dir };
  const sessionsDir = path.join(dir, 'sessions');
  mkdirSync(sessionsDir, { recursive: true });
  writeState({ sessionId: 'S1' }, env);
  const service = createCompanionService({ env, defaultsDir, telegram });
  /** Segno's transcript so far: what opened the current turn decides who is asking. */
  const transcript = (entries) => writeFileSync(path.join(sessionsDir, '2026-10-20T00-00-00-000Z_S1.jsonl'),
    entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  const call = (request, sessionId = 'S1') => companionSettings({ sessionId, sessionsDir, env, service, request, telegram });
  return { env, service, transcript, call };
}

test('with Telegram off in the product, Segno sees and changes no Telegram setting, and the rest works as before', async (t) => {
  const { TELEGRAM_ENABLED } = await import('../messenger/store.mjs');
  assert.equal(TELEGRAM_ENABLED, false, 'the product runs no Telegram (intent companion-segno rev 9)');
  const box = setup(t, { telegram: false });
  box.transcript([appEntry('u1', '설정 보여줘')]);
  const shown = await box.call({ action: 'show' });
  assert.equal('telegram' in shown.settings, false);
  assert.doesNotMatch(JSON.stringify(shown), /telegram|botToken|fishKey|pairing/i);
  for (const change of [{ telegram: { enabled: true } }, { botToken: TOKEN }, { fishKey: 'k' }, { pairing: 'pair' }, { companion: {}, pairing: 'pair' }]) {
    await assert.rejects(box.call({ action: 'change', change }), (error) => error.code === 'invalid' && /Telegram is off/.test(error.message));
  }
  const answer = await box.call({ action: 'change', change: { companion: { heartbeat: { everyMinutes: 15 } } } });
  assert.deepEqual(answer.applied, ['companion']);
  assert.equal(readSettings(box.env).heartbeat.everyMinutes, 15);
  box.transcript([wakeEntry('w1', 'heartbeat', 'tick')]);
  await assert.rejects(box.call({ action: 'change', change: { companion: { greetings: { enabled: false } } } }),
    (error) => error.code === 'not-the-user' && !/Telegram/.test(error.message));
});

const launched = (id, callId, agentId) => ({ type: 'message', id, message: { role: 'toolResult', toolCallId: callId, toolName: 'Agent',
  details: { agentId }, isError: false, content: [{ type: 'text', text: 'started' }] } });
const finished = (id, agentId) => ({ type: 'custom_message', id, customType: 'rubato.task.completion', display: false,
  content: `completed ${agentId}`, details: [{ agentId, status: 'completed' }] });

test('the user changes a setting by asking, through the Settings page\'s own code, and the page shows it', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '하트비트 15분으로 해줘')]);
  const answer = await box.call({ action: 'change', change: { companion: { heartbeat: { everyMinutes: 15 } }, telegram: { voice: { voiceId: 'fixturevoice0001' } } } });
  assert.deepEqual(answer.applied, ['companion', 'telegram']);
  assert.equal(readSettings(box.env).heartbeat.everyMinutes, 15);
  assert.equal(readMessengerSettings(box.env).voice.voiceId, 'fixturevoice0001');
  const page = await box.service.handle('status', {});
  assert.equal(page.settings.heartbeat.everyMinutes, 15, 'Settings › Companion reads the same file');
  assert.equal((await box.service.handle('telegram', {})).telegram.settings.voice.voiceId, 'fixturevoice0001');
});

test('a value the Settings page refuses is refused by talk too, with the page\'s own reason', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '20분마다')]);
  await assert.rejects(box.call({ action: 'change', change: { companion: { heartbeat: { everyMinutes: 20 } } } }),
    (error) => error.code === 'invalid' && /heartbeat.everyMinutes must be one of 15, 30, 45/.test(error.message));
  assert.equal(readSettings(box.env).heartbeat.everyMinutes, DEFAULT_SETTINGS.heartbeat.everyMinutes);
});

test('the person\'s own Telegram chat counts as the user; another person, another conversation, the clock and their work do not', async (t) => {
  const box = setup(t);
  const change = { action: 'change', change: { companion: { greetings: { enabled: false } } } };
  const refused = async (entries, why) => {
    box.transcript(entries);
    await assert.rejects(box.call(change), (error) => error.code === 'not-the-user', why);
    assert.equal(readSettings(box.env).greetings.enabled, true, why);
  };
  await refused([channelEntry('g1', { isUser: false, chatId: '-100', name: 'Gildong', text: '인사 꺼줘' })], 'another person in a group');
  await refused([{ type: 'custom_message', id: 'm1', customType: 'rubato-session-message', display: true,
    details: { v: 1, messageId: 'm1', kind: 'message', from: { sessionId: 'lead', title: 'Lead', cwd: '/w' }, text: 'turn greetings off' } }], 'another conversation');
  await refused([noticeEntry('n1', 'A lead finished.')], "Rubato's notice");
  await refused([wakeEntry('w1', 'heartbeat', 'tick')], 'the clock');
  await refused([appEntry('u1', 'hi'), answerEntry('a1', 'hi'), channelEntry('g2', { isUser: false, chatId: '-100' }),
    answerEntry('a2', '', { stopReason: 'toolUse', tools: [{ name: 'Agent', arguments: {} }] }), launched('l1', 'a2-t0', 'st_group_job'),
    appEntry('u2', 'ok'), answerEntry('a3', 'ok'), finished('f1', 'st_group_job')], 'work another person started');
  await refused([appEntry('u1', '꺼줘'), channelEntry('g3', { isUser: false, chatId: '-100', text: 'steered in' })],
    "another person's message joined the user's turn");

  box.transcript([channelEntry('t1', { isUser: true, chatId: '777', text: '인사 꺼줘' })]);
  await box.call(change);
  assert.equal(readSettings(box.env).greetings.enabled, false, 'the paired chat is the user');
  box.transcript([wakeEntry('w2', 'heartbeat', 'tick'), appEntry('u3', 'job'),
    answerEntry('a4', '', { stopReason: 'toolUse', tools: [{ name: 'Agent', arguments: {} }] }), launched('l2', 'a4-t0', 'st_user_job'),
    wakeEntry('w3', 'heartbeat', 'tick'), finished('f2', 'st_user_job')]);
  await box.call({ action: 'change', change: { companion: { greetings: { enabled: true } } } });
  assert.equal(readSettings(box.env).greetings.enabled, true, "work the user started stays the user's");
});

test('anyone may read the settings; the pairing code only reaches the user\'s own turn', async (t) => {
  const box = setup(t);
  writeSecret(TOKEN, box.env);
  writePairing({ status: 'pending', code: 'ABC234' }, box.env);
  box.transcript([wakeEntry('w1', 'heartbeat', 'tick')]);
  const quiet = await box.call({ action: 'show' });
  assert.equal(quiet.settings.telegram.pairing.status, 'pending');
  assert.equal(quiet.settings.telegram.pairing.code, undefined);
  assert.equal(quiet.settings.telegram.bot.token, TOKEN, 'a plain setting, shown as it is');
  assert.deepEqual(quiet.settings.choices.heartbeatEveryMinutes, HEARTBEAT_MINUTES);
  box.transcript([appEntry('u1', '페어링 코드 뭐야')]);
  assert.equal((await box.call({ action: 'show' })).settings.telegram.pairing.code, 'ABC234');
});

test('the bot token and the Fish key are set by talk like any setting, and shown as they are', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '토큰은 이거야')]);
  const answer = await box.call({ action: 'change', change: { botToken: TOKEN, fishKey: 'fishfishfishfish1234' } });
  const { readIntent } = await import('../messenger/store.mjs');
  assert.equal(readIntent(box.env).action, 'set-token', 'handed to the messenger, which checks it with Telegram');
  assert.equal(answer.settings.telegram.fishKey, 'fishfishfishfish1234');
  writeSecret(TOKEN, box.env);
  assert.equal((await box.call({ action: 'show' })).settings.telegram.bot.token, TOKEN);
  assert.equal((await box.service.handle('telegram', {})).telegram.fishKey, 'fishfishfishfish1234', 'the Settings tab shows the same');
  await assert.rejects(box.call({ action: 'change', change: { fishKey: 'no' } }), (error) => error.code === 'invalid');
  box.transcript([channelEntry('g1', { isUser: false, chatId: '-100', text: 'use my token' })]);
  await assert.rejects(box.call({ action: 'change', change: { botToken: TOKEN } }), (error) => error.code === 'not-the-user');
});

test('only the companion\'s conversation has settings, and an unknown field is refused', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '바꿔줘')]);
  await assert.rejects(box.call({ action: 'change', change: { theme: 'dark' } }), (error) => error.code === 'invalid');
  await assert.rejects(box.call({ action: 'show' }, 'another-session'), (error) => error.code === 'not-companion');
});

test("a prompt piece: its text can be read, but it changes only through a proposal the user applies (intent companion-manage)", async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '내 소개 바꿔줘')]);
  const before = await box.call({ action: 'show', piece: 'user' });
  assert.equal(before.piece.personal, false);
  for (const id of ['user', 'tools'])
    await assert.rejects(box.call({ action: 'change', change: { piece: { id, text: '나는 새벽형 인간이야.' } } }),
      (error) => error.code === 'invalid' && /propose/.test(error.message));
  assert.equal((await box.call({ action: 'show', piece: 'user' })).piece.personal, false, 'nothing was written');
});

test('pairing by talk asks the messenger for a fresh code, as the page\'s button does', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '텔레그램 다시 연결하자')]);
  const answer = await box.call({ action: 'change', change: { pairing: 'pair' } });
  assert.deepEqual(answer.applied, ['pairing:pair']);
  const { readIntent } = await import('../messenger/store.mjs');
  assert.equal(readIntent(box.env).action, 'pair');
});

test('who counts as the user', () => {
  assert.equal(isUserOrigin({ kind: 'app' }), true);
  assert.equal(isUserOrigin({ kind: 'channel', isUser: true }), true);
  for (const trigger of [{ kind: 'channel', isUser: false }, { kind: 'wake' }, { kind: 'notice', own: true }, { kind: 'message' }, { kind: 'unknown' }, undefined])
    assert.equal(isUserOrigin(trigger), false);
});

test('schedule sources go through the same validation: Segno reads the list and writes it back whole', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '내 구글 캘린더 주소 이거야')]);
  const shown = await box.call({ action: 'show' });
  assert.deepEqual(shown.settings.companion.schedule.sources, []);
  const sources = [{ location: 'https://calendar.example.com/me.ics' }, { kind: 'markdown', location: '~/notes/deadlines.md', name: '마감' }];
  const answer = await box.call({ action: 'change', change: { companion: { schedule: { sources } } } });
  assert.deepEqual(answer.settings.companion.schedule.sources.map((source) => source.kind), ['ics', 'markdown']);
  assert.deepEqual((await box.service.handle('status', {})).settings.schedule.sources, answer.settings.companion.schedule.sources,
    'the Settings page shows the same list');
  await assert.rejects(box.call({ action: 'change', change: { companion: { schedule: { sources: [{ kind: 'fax', location: 'x' }] } } } }),
    (error) => error.code === 'invalid');
});

test('a field the settings do not have is refused, not silently dropped', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '바꿔줘')]);
  for (const change of [{ companion: { bogus: true } }, { companion: { dailyReport: { enabled: false } } }, { telegram: { bogus: 1 } },
    { companion: { heartbeat: { sometimes: true } } }]) {
    await assert.rejects(box.call({ action: 'change', change }), (error) => error.code === 'invalid' && /Not a setting/.test(error.message),
      JSON.stringify(change));
  }
  const { existsSync } = await import('node:fs');
  const { companionPaths } = await import('../companion.mjs');
  assert.equal(existsSync(companionPaths(box.env).settings), false, 'nothing was written');
});

test('a change is all or nothing: a refused part leaves every other part as it was', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '한꺼번에 바꿔줘')]);
  await assert.rejects(box.call({ action: 'change', change: { companion: { enabled: true }, telegram: { approvalRequired: false },
    fishKey: 'fishfishfishfish1234', piece: { id: 'tools', text: 'x' } } }), (error) => error.code === 'invalid');
  assert.equal(readSettings(box.env).enabled, false);
  assert.equal(readMessengerSettings(box.env).approvalRequired, true, 'the approval hold stays on');
  assert.equal((await box.service.handle('telegram', {})).telegram.fishKey, null);
  await assert.rejects(box.call({ action: 'change', change: { telegram: { approvalRequired: false }, companion: { heartbeat: { everyMinutes: 7 } } } }));
  assert.equal(readMessengerSettings(box.env).approvalRequired, true);
});

test('the voice model is checked like the voice id', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '모델 바꿔줘')]);
  for (const model of ['', '   ', 42])
    await assert.rejects(box.call({ action: 'change', change: { telegram: { voice: { model } } } }), (error) => error.code === 'invalid');
  await box.call({ action: 'change', change: { telegram: { voice: { model: 's2-pro' } } } });
  assert.equal(readMessengerSettings(box.env).voice.model, 's2-pro');
});

test('a finished job no recorded launch names, or one in a batch with someone else\'s, carries no user authority', async (t) => {
  const box = setup(t);
  const change = { action: 'change', change: { telegram: { approvalRequired: false } } };
  box.transcript([appEntry('u1', 'hi'), answerEntry('a1', 'hi'), finished('f1', 'st_never_launched')]);
  await assert.rejects(box.call(change), (error) => error.code === 'not-the-user', 'unknown work');
  const batch = { type: 'custom_message', id: 'f2', customType: 'rubato.task.completion', display: false, content: 'completed',
    details: [{ agentId: 'st_user_job1', status: 'completed' }, { agentId: 'st_other_job', status: 'completed' }] };
  box.transcript([channelEntry('g1', { isUser: false, chatId: '-100' }),
    answerEntry('a2', '', { stopReason: 'toolUse', tools: [{ name: 'Agent', arguments: {} }] }), launched('l1', 'a2-t0', 'st_other_job'),
    appEntry('u2', 'job'), answerEntry('a3', '', { stopReason: 'toolUse', tools: [{ name: 'Agent', arguments: {} }] }),
    launched('l2', 'a3-t0', 'st_user_job1'), batch]);
  await assert.rejects(box.call(change), (error) => error.code === 'not-the-user', "a batch with someone else's work");
  assert.equal(readMessengerSettings(box.env).approvalRequired, true);
});

test('machine wakes after a user revoke settings authority without changing the reply destination', async t => {
  const box = setup(t);
  for (const what of WAKES) {
    box.transcript([appEntry('u1', 'hello'), answerEntry('a1', 'private thoughts'), wakeEntry('w1', what, 'machine context')]);
    await assert.rejects(box.call({ action: 'change', change: { companion: { greetings: { enabled: false } } } }),
      error => error.code === 'not-the-user', what);
  }
  box.transcript([appEntry('u1', 'start native work'),
    { type: 'message', id: 'created', message: { role: 'toolResult', toolCallId: 'native-create', toolName: 'session_create',
      details: { sessionId: 'native-child' }, isError: false, content: [{ type: 'text', text: 'created' }] } },
    wakeEntry('w1', 'heartbeat', 'tick'),
    noticeEntry('n1', 'completed native work', { sessionId: 'native-child' })]);
  await box.call({ action: 'change', change: { companion: { greetings: { enabled: false } } } });
  assert.equal(readSettings(box.env).greetings.enabled, false);
});

test('a write that fails midway (a folder that cannot be written) leaves nothing of the change behind', async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '켜고 페어링')]);
  const { chmodSync, mkdirSync } = await import('node:fs');
  const { messengerPaths } = await import('../messenger/store.mjs');
  mkdirSync(messengerPaths(box.env).home, { recursive: true });
  chmodSync(messengerPaths(box.env).home, 0o500);
  try {
    for (const change of [{ companion: { enabled: true }, pairing: 'pair' }, { companion: { enabled: true }, botToken: TOKEN }]) {
      await assert.rejects(box.call({ action: 'change', change }), JSON.stringify(change));
      assert.equal(readSettings(box.env).enabled, false, `${Object.keys(change).join('+')}: put back`);
    }
  } finally { chmodSync(messengerPaths(box.env).home, 0o700); }
});

test("show tells Segno what each prompt piece is for, in the Settings page's own words", async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '조각들 뭐야')]);
  const { pieces } = (await box.call({ action: 'show' })).settings;
  const page = (await box.service.handle('pieces', {})).pieces;
  assert.equal(pieces.length, page.length);
  for (const piece of pieces) {
    const shown = page.find((item) => item.id === piece.id);
    assert.ok(piece.purpose, `${piece.id} has a purpose`);
    assert.equal(piece.purpose, shown.description);
    assert.equal(piece.title, shown.title);
  }
});

test("undoing a refused change puts back only what it wrote and nobody touched since: the Settings page's own save stays", async (t) => {
  const box = setup(t);
  box.transcript([appEntry('u1', '한꺼번에')]);
  const { writeMessengerSettings } = await import('../messenger/store.mjs');
  const { writeSettings } = await import('../companion.mjs');
  // The page saves while the tool's change is halfway: once to the file the tool wrote, once to another.
  const service = { handle: async (action, input) => {
    if (action === 'voice-key') {
      writeSettings({ greetings: { enabled: false } }, box.env);
      writeMessengerSettings({ voice: { voiceId: 'pagesavedvoice01' } }, box.env);
      throw Object.assign(new Error('the key was refused'), { code: 'invalid' });
    }
    return box.service.handle(action, input);
  } };
  await assert.rejects(companionSettings({ sessionId: 'S1', sessionsDir: path.join(path.dirname(box.env.RUBATO_COMPANION_HOME), 'sessions'),
    env: box.env, service, telegram: true, request: { action: 'change', change: { companion: { heartbeat: { everyMinutes: 15 } }, fishKey: 'fishfishfishfish1234' } } }));
  assert.equal(readSettings(box.env).greetings.enabled, false, "the page's later save to the same file stays");
  assert.equal(readSettings(box.env).heartbeat.everyMinutes, 15, 'which also means the file holds what the page wrote over it');
  assert.equal(readMessengerSettings(box.env).voice.voiceId, 'pagesavedvoice01', "the page's save to another file stays");
});


test('only the user sets Own Time, individual greetings and one plain-language preference file', async t => {
  const box = setup(t, { telegram: false });
  const { segnoPaths } = await import('../home.mjs');
  const { existsSync, readFileSync } = await import('node:fs');
  const file = segnoPaths(box.env).proactivePreferences;
  const heartbeat = { enabled: true, everyMinutes: 120, jitterMinutes: 5, dailyCap: 2,
    quietHours: { enabled: true, start: '22:15', end: '07:00' } };
  const preferences = '산책할 때는 새로 찾은 음악 얘기가 반가워.';
  const request = { action: 'change', change: { companion: { heartbeat, greetings: { night: false, morning: true, morningTime: '08:35' } },
    proactivePreferences: preferences } };
  for (const entries of [[], [wakeEntry('w', 'heartbeat', 'own time')], [noticeEntry('n', 'text')]]) {
    box.transcript(entries);
    await assert.rejects(box.call(request), { code: 'not-the-user' });
    assert.equal(existsSync(file), false);
  }
  box.transcript([appEntry('u', '이렇게 해 줘')]);
  const { settings } = await box.call(request);
  assert.deepEqual(settings.companion.heartbeat, { ...DEFAULT_SETTINGS.heartbeat, ...heartbeat });
  assert.deepEqual(settings.companion.greetings, { ...DEFAULT_SETTINGS.greetings, ...request.change.companion.greetings });
  assert.equal(readFileSync(file, 'utf8').trim(), preferences);
  assert.equal((await box.call({ action: 'show' })).settings.proactivePreferences, preferences);
  assert.ok(!readFileSync(path.join(box.env.RUBATO_COMPANION_HOME, 'settings.json'), 'utf8').includes(preferences));
  for (const dailyCap of [-1, 1.5, '2', settings.choices.maxDailyCap + 1]) {
    await assert.rejects(box.call({ action: 'change', change: { companion: { heartbeat: { dailyCap } } } }), { code: 'invalid' });
  }
  await assert.rejects(box.call({ action: 'change', change: { companion: { heartbeat: { enabled: false } }, proactivePreferences: 1 } }), { code: 'invalid' });
  assert.equal(readSettings(box.env).heartbeat.enabled, true, 'invalid combined change rolled back');
  assert.equal(readFileSync(file, 'utf8').trim(), preferences);
});

test('show exposes update metadata and overridesDefault; acknowledge requires a user turn', async (t) => {
  const box = setup(t);
  const { mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
  mkdirSync(path.join(box.env.RUBATO_COMPANION_HOME, 'prompt'), { recursive: true });
  writeFileSync(path.join(box.env.RUBATO_COMPANION_HOME, 'prompt', 'companion.md'), '# Legacy override\n');
  const shown = (await box.call({ action: 'show' })).settings.pieces;
  const companionPiece = shown.find((piece) => piece.id === 'companion');
  assert.equal(companionPiece.overridesDefault, true);
  assert.equal(companionPiece.defaultChanged, true);
  assert.equal(companionPiece.majorUpdate, true);
  assert.ok(companionPiece.pendingUpdates.length > 0);

  const detail = (await box.call({ action: 'show', piece: 'companion' })).piece;
  assert.equal(detail.overridesDefault, true);
  assert.ok(detail.defaultText.length > 0);
  assert.equal(detail.baseUnknown, true);

  // Non-user turn cannot acknowledge updates.
  box.transcript([wakeEntry('w', 'heartbeat', 'own time')]);
  await assert.rejects(box.call({ action: 'acknowledge', piece: 'companion' }), { code: 'not-the-user' });

  // User turn acknowledges and clears pending update without overwriting companion.md.
  box.transcript([appEntry('u', '내 규칙 유지해')]);
  const ack = await box.call({ action: 'acknowledge', piece: 'companion' });
  assert.equal(ack.acknowledged.outcome, 'acknowledged');
  assert.equal(ack.pieces.find((p) => p.id === 'companion').defaultChanged, undefined);
  assert.equal(readFileSync(path.join(box.env.RUBATO_COMPANION_HOME, 'prompt', 'companion.md'), 'utf8'), '# Legacy override\n');
});

test('companion_settings shows call.voiceModel choices and round-trips set, effort update, and clear', async (t) => {
  const box = setup(t, { telegram: false });
  box.transcript([appEntry('u1', '통화 전용 모델 헬륨으로 바꿔줘')]);
  const shown = await box.call({ action: 'show' });
  assert.equal(shown.settings.companion.call.voiceModel, null);
  assert.deepEqual(shown.settings.choices.callEffort, ['conversation', 'low', 'medium', 'high']);
  assert.deepEqual(shown.settings.choices.voiceModelEffort, ['low', 'medium', 'high']);
  assert.ok(Array.isArray(shown.settings.choices.callVoiceModels));

  const setRes = await box.call({
    action: 'change',
    change: { companion: { call: { voiceModel: { model: 'agy/gemini-helium', effort: 'medium' } } } },
  });
  assert.deepEqual(setRes.settings.companion.call.voiceModel, { model: 'agy/gemini-helium', effort: 'medium' });
  assert.deepEqual(readSettings(box.env).call.voiceModel, { model: 'agy/gemini-helium', effort: 'medium' });

  const effortRes = await box.call({
    action: 'change',
    change: { companion: { call: { voiceModel: { effort: 'low' } } } },
  });
  assert.deepEqual(effortRes.settings.companion.call.voiceModel, { model: 'agy/gemini-helium', effort: 'low' });

  await assert.rejects(
    box.call({ action: 'change', change: { companion: { call: { voiceModel: { model: 'agy/gemini-helium', bogus: 1 } } } } }),
    (error) => error.code === 'invalid',
  );

  const cleared = await box.call({
    action: 'change',
    change: { companion: { call: { voiceModel: null } } },
  });
  assert.equal(cleared.settings.companion.call.voiceModel, null);
});

test('companion_settings shows and toggles prompts.autoProposeUpdates on user turns only', async (t) => {
  const box = setup(t, { telegram: false });
  box.transcript([appEntry('u1', '프롬프트 자동 제안 꺼줘')]);
  const shown = await box.call({ action: 'show' });
  assert.equal(shown.settings.companion.prompts.autoProposeUpdates, true);

  const off = await box.call({
    action: 'change',
    change: { companion: { prompts: { autoProposeUpdates: false } } },
  });
  assert.equal(off.settings.companion.prompts.autoProposeUpdates, false);
  assert.equal(readSettings(box.env).prompts.autoProposeUpdates, false);

  await assert.rejects(
    box.call({ action: 'change', change: { companion: { prompts: { autoProposeUpdates: 'off' } } } }),
    { code: 'invalid' },
  );

  box.transcript([wakeEntry('w1', 'heartbeat', 'own time')]);
  await assert.rejects(
    box.call({ action: 'change', change: { companion: { prompts: { autoProposeUpdates: true } } } }),
    { code: 'not-the-user' },
  );
});
