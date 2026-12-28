import { propose } from '../../companion/manage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanionService, handleCompanionRequest } from '../src/companion/service.mjs';
import { DEFAULT_SETTINGS, PIECES, defaultPiecePath, readPersonaReviewRequest, seedPromptPieces, writeState } from '../../companion/companion.mjs';

const defaultsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'prompts', 'companion');

/** `telegram` is the product switch (companion/messenger/store.mjs TELEGRAM_ENABLED); these tests keep the Telegram code covered. */
async function setup(t, { telegram = true, withEngine } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'rubato-companion-service-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'home') };
  const service = createCompanionService({ env, defaultsDir, telegram, withEngine });
  const post = async (action, body = {}) => {
    const response = await handleCompanionRequest(service, new Request(`http://local/rubato/companion/${action}`,
      { method: 'POST', body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  return { env, post };
}

test('status starts off with no conversation, and turning it on is a saved setting', async (t) => {
  const { env, post } = await setup(t);
  const first = await post('status');
  assert.equal(first.status, 200);
  assert.equal(first.body.settings.enabled, false);
  assert.equal(first.body.sessionId, null);
  assert.equal(first.body.home, env.RUBATO_COMPANION_HOME);
  const saved = await post('save-settings', { patch: { enabled: true } });
  assert.deepEqual(saved.body.settings.heartbeat, DEFAULT_SETTINGS.heartbeat);
  assert.equal(saved.body.settings.enabled, true);
  writeState({ sessionId: 'segno' }, env);
  assert.equal((await post('status')).body.sessionId, 'segno', 'the conversation the control tower recorded');
  assert.equal('heartbeatMinutes' in saved.body, false);
  assert.equal('heartbeatJitterMinutes' in saved.body, false);
});

test('the page can toggle Reach out but cannot tune the rhythm, even in a mixed patch', async t => {
  const { post } = await setup(t);
  for (const enabled of [false, true]) {
    const saved = await post('save-settings', { patch: { heartbeat: { enabled } } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.settings.heartbeat, { ...DEFAULT_SETTINGS.heartbeat, enabled });
  }
  for (const patch of [
    ...[null, [], {}, true, { enabled: 'false' }, { enabled: 1 }, { everyMinutes: 30 }, { jitterMinutes: 0 },
      { quietHours: { enabled: false } }, { enabled: false, dailyCap: 1 }, { enabled: true, unknown: true }]
      .map(heartbeat => ({ heartbeat })),
    { greetings: { enabled: false } }, { dailyReport: { enabled: true } }, { proactivePreferences: 'text' },
  ]) {
    const refused = await post('save-settings', { patch });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error.code, 'invalid');
  }
  assert.deepEqual((await post('status')).body.settings.heartbeat, DEFAULT_SETTINGS.heartbeat);
});

test('additional companions have separately selected app settings without changing Segno', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-companion-ui-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, RUBATO_COMPANIONS_FILE: path.join(root, 'companions.json') };
  const other = path.join(root, 'original-repo');
  mkdirSync(other);
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [
    { id: 'other', title: 'Other', home: other, memoryAgent: 'other', telegram: true },
  ] }));
  const service = createCompanionService({ env, defaultsDir });
  await service.handle('save-settings', { patch: { enabled: true } });
  const segnoFile = path.join(root, '.rubato/companion/settings.json');
  const before = readFileSync(segnoFile);
  const status = await service.handle('save-settings', { companionId: 'other',
    patch: { enabled: true, heartbeat: { enabled: false }, call: { effort: 'low' } } });
  assert.equal(status.id, 'other');
  assert.equal(status.title, 'Other');
  assert.equal(status.home, other);
  assert.equal(status.settings.call.effort, 'low');
  assert.equal(status.settings.heartbeat.enabled, false);
  assert.deepEqual(readFileSync(segnoFile), before);
  const list = await service.handle('companions', {});
  assert.deepEqual(list.companions.map(item => [item.id, item.title]), [['segno', 'Segno'], ['other', 'Other']]);
  assert.equal((await service.handle('telegram', { companionId: 'segno' })).telegram, null);
  assert.notEqual((await service.handle('telegram', { companionId: 'other' })).telegram, null);
  await assert.rejects(service.handle('save-settings', { companionId: 'missing', patch: { enabled: false } }), /Unknown companion/);
});

test('pieces list every piece with its default, and a saved piece is the person\'s until cleared', async (t) => {
  const { post } = await setup(t);
  const { body } = await post('pieces');
  assert.deepEqual(body.pieces.map((piece) => piece.id), ['preamble', 'soul', 'identity', 'user', 'companion', 'work', 'tools', 'delivery', 'memory', 'coda']);
  assert.ok(body.pieces.every((piece) => piece.optional || piece.defaultText.length > 0));
  assert.equal(body.pieces.find((piece) => piece.id === 'work').defaultText, '');
  const saved = await post('save-piece', { id: 'user', text: 'I sell shoes.' });
  assert.equal(saved.body.pieces.find((piece) => piece.id === 'user').personalText, 'I sell shoes.');
  const cleared = await post('save-piece', { id: 'user', text: '' });
  assert.equal(cleared.body.pieces.find((piece) => piece.id === 'user').personalText, undefined);
  const tools = await post('save-piece', { id: 'tools', text: 'mine' });
  assert.equal(tools.status, 400);
  assert.equal((await post('nope')).status, 404);
});

test('a home set up for the first time shows who Segno is as the person\'s own version', async (t) => {
  const { env, post } = await setup(t);
  seedPromptPieces({ defaultsDir, env });
  const { body } = await post('pieces');
  // Settings › Companion marks a piece "Yours" when it has a personal text and lets it be edited;
  // all four seeded pieces read that way from the first day, with no edit by the person.
  for (const id of ['preamble', 'soul', 'identity', 'user']) {
    const piece = body.pieces.find((entry) => entry.id === id);
    assert.equal(piece.personalText, piece.defaultText, `${id} is the person's copy`);
    assert.equal(piece.baseText, piece.defaultText, `${id} remembers the default it was copied from`);
    assert.equal(piece.editable, true);
  }
  for (const id of ['companion', 'tools']) {
    const piece = body.pieces.find((entry) => entry.id === id);
    assert.equal(piece.personalText, undefined, `${id} still follows Rubato`);
    assert.equal(piece.baseText, undefined);
  }
});

test('the Telegram page reads the token as it is and asks the engine for a pairing code', async (t) => {
  const { env, post } = await setup(t);
  const store = await import('../../companion/messenger/store.mjs');
  const empty = await post('telegram');
  assert.equal(empty.status, 200);
  assert.equal(empty.body.telegram.bot.token, null);
  assert.equal(empty.body.telegram.pairing.status, 'unpaired');

  store.writeSecret('123456789:AAaaBBbbCCccDDddEEeeFFffGGhh', env);
  const withBot = await post('telegram');
  assert.equal(withBot.body.telegram.bot.token, '123456789:AAaaBBbbCCccDDddEEeeFFffGGhh');

  await post('telegram-pair');
  assert.deepEqual(store.readIntent(env).action, 'pair', 'the page asks; the messenger answers a second later');
  await post('telegram-settings', { patch: { enabled: false } });
  assert.equal(store.readMessengerSettings(env).enabled, false);
  await post('telegram-settings', { patch: { enabled: 'yes' } }).then((answer) => {
    assert.equal(answer.status, 400, 'a field the page cannot offer is refused');
  });
});

test('a held message is approved from the page, and the decision is a file the messenger reads', async (t) => {
  const { env, post } = await setup(t);
  const store = await import('../../companion/messenger/store.mjs');
  const row = store.enqueueMessage({ text: '고칠게요.', target: { chatId: '-1001', name: '버그 리포트' } }, env);
  const shown = await post('telegram');
  assert.deepEqual(shown.body.telegram.waiting.map((message) => message.id), [row.id]);
  assert.deepEqual(shown.body.telegram.waiting[0].target, { chatId: '-1001', name: '버그 리포트' });

  const decided = await post('telegram-decide', { id: row.id, decision: 'approve' });
  assert.equal(decided.status, 200);
  assert.equal(store.readDecision(row.id, env).decision, 'approve');
  const refused = await post('telegram-decide', { id: row.id, decision: 'maybe' });
  assert.equal(refused.status, 400);
});

test("the task panel beside Segno's chat: followed leads, recent endings and held messages, and an edited approval", async (t) => {
  const { env, post } = await setup(t);
  const { writePanel } = await import('../../companion/companion.mjs');
  const { enqueueMessage, listOutbox, updateOutboxRow, readDecision } = await import('../../companion/messenger/store.mjs');
  writePanel({ leads: [{ sessionId: 'run', title: 'Login timeout', cwd: '/w/demo-site', state: 'running', since: 1, summary: 'Testing retries' }],
    finished: [{ sessionId: 'done', title: 'Payments', cwd: '/w/pay', outcome: 'completed', at: 2, summary: 'Refunds restored' }] }, env);
  const held = enqueueMessage({ text: 'Hi Alex, fixed today.', target: { chatId: '-100', name: 'SampleApp' } }, env);
  updateOutboxRow(held.id, { state: 'held' }, env);
  enqueueMessage({ text: 'to me', target: 'user' }, env);
  const panel = await post('panel');
  assert.equal(panel.status, 200);
  assert.deepEqual(panel.body.leads.map((lead) => lead.title), ['Login timeout']);
  assert.deepEqual(panel.body.finished.map((entry) => entry.outcome), ['completed']);
  assert.deepEqual([...panel.body.leads, ...panel.body.finished].map(item => item.summary), ['Testing retries', 'Refunds restored']);
  assert.deepEqual(panel.body.held.map((row) => [row.id, row.text, row.to.name]), [[held.id, 'Hi Alex, fixed today.', 'SampleApp']]);
  const decided = await post('telegram-decide', { id: held.id, decision: 'approve', text: 'Hi Alex — fixed in today’s release.' });
  assert.equal(decided.status, 200);
  assert.deepEqual(readDecision(held.id, env), { ...readDecision(held.id, env), decision: 'approve', text: 'Hi Alex — fixed in today’s release.' });
  assert.equal((await post('telegram-decide', { id: held.id, decision: 'reject', text: 'x' })).status, 400);
  assert.equal(listOutbox(env).length, 2);
  // Once the person has answered, the row leaves the panel; the messenger sends or drops it later.
  assert.equal(listOutbox(env).find((row) => row.id === held.id).state, 'held');
  assert.deepEqual((await post('panel')).body.held, []);
  const art = await post('art');
  assert.match(art.body.art.url, /^data:image\/webp;base64,/);
  const working = await post('art', { state: 'working' });
  assert.notEqual(working.body.art.url, art.body.art.url, 'each expression is its own picture');
  assert.equal((await post('art', { state: 'dancing' })).status, 400);
  // The phone's face for Segno is its idle stage until it has an avatar of its own.
  assert.equal((await post('avatar')).body.avatar.url, art.body.art.url);
  mkdirSync(path.join(env.RUBATO_COMPANION_HOME, 'art'), { recursive: true });
  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'art', 'avatar.jpg'), Buffer.from([0xff, 0xd8, 0xff]));
  assert.equal((await post('avatar')).body.avatar.url, 'data:image/jpeg;base64,/9j/');
  assert.equal((await post('art')).body.art.url, art.body.art.url, 'the desktop space keeps its stage');
  // Segno's inbox is its own worklist: the panel shows the work handed to leads, not the inbox.
  const { openInbox } = await import('../../companion/inbox.mjs');
  const box = openInbox({ env });
  box.add({ title: '앱이 자꾸 죽어요', source: 'telegram', sourceRef: 'telegram:-1:7', reporter: 'Gildong' });
  box.close();
  const withInbox = await post('panel');
  assert.equal(withInbox.body.inbox, undefined);
  assert.deepEqual(withInbox.body.leads.map((lead) => lead.title), ['Login timeout']);
});

test('the person closes finished work in the panel and it stays closed; the leads stay', async (t) => {
  const { env, post } = await setup(t);
  const { writePanel, readDismissed } = await import('../../companion/companion.mjs');
  const at = Date.now() - 60_000;
  writePanel({ leads: [{ sessionId: 'run', title: 'Login timeout', cwd: '/w/demo-site', state: 'running', since: 1 }],
    finished: [{ sessionId: 'done', title: 'Payments', cwd: '/w/pay', outcome: 'completed', at },
      { sessionId: 'gone', title: 'Docs', cwd: '/w/docs', outcome: 'stopped', at: at + 1 }] }, env);
  const closed = await post('dismiss', { endings: [{ sessionId: 'done', at }] });
  assert.equal(closed.status, 200);
  assert.deepEqual(closed.body.finished.map((entry) => entry.sessionId), ['gone']);
  assert.deepEqual(closed.body.dismissed.map((entry) => entry.sessionId), ['done']);
  assert.deepEqual(closed.body.leads.map((lead) => lead.sessionId), ['run']);
  const afterClose = await post('panel');
  assert.deepEqual(afterClose.body.finished.map((entry) => entry.sessionId), ['gone']);
  assert.deepEqual(afterClose.body.dismissed.map((entry) => entry.sessionId), ['done']);
  assert.equal(readDismissed(env).length, 1);
  const restored = await post('restore', { endings: [{ sessionId: 'done', at }] });
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.body.finished.map((entry) => entry.sessionId), ['done', 'gone']);
  assert.deepEqual(restored.body.dismissed, []);
  assert.equal(readDismissed(env).length, 0);
  assert.equal((await post('dismiss', { endings: [{ sessionId: 'done' }] })).status, 400);
  assert.equal((await post('dismiss', {})).status, 400);
  assert.equal((await post('restore', { endings: [{ sessionId: 'done' }] })).status, 400);
});

test('the Segno space asks the server for the inbox and gets the open work with counts', async (t) => {
  const { env, post } = await setup(t);
  const { openInbox } = await import('../../companion/inbox.mjs');
  const box = openInbox({ env });
  box.add({ title: '로그인이 안 돼요', source: 'telegram', sourceRef: 'telegram:-1:1', reporter: 'Gildong' });
  box.add({ title: '끝난 일', source: 'user' });
  box.update('S-2', { status: 'done' });
  box.close();
  const { status, body } = await post('inbox');
  assert.equal(status, 200);
  assert.deepEqual(body.inbox.items.map((item) => item.title), ['로그인이 안 돼요']);
  assert.equal(body.inbox.counts.open, 1);
  assert.ok(body.inbox.counts.done >= 1);
  assert.equal((await post('inbox', { status: 'done' })).body.inbox.items[0].title, '끝난 일');
  // The Segno space shows the rows no lead holds yet.
  assert.deepEqual((await post('inbox', { unlinked: true })).body.inbox.items.map((item) => item.title), ['로그인이 안 돼요']);
});

test('a pasted token is handed to the messenger, and the page learns whether a tg client can make one', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rubato-companion-service-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { RUBATO_COMPANION_HOME: path.join(dir, 'home') };
  const service = createCompanionService({ env, defaultsDir, telegram: true,
    tg: { probeTg: async () => ({ available: false, reason: 'no tg client on this Mac' }) } });
  const post = async (action, body = {}) => {
    const response = await handleCompanionRequest(service, new Request(`http://local/rubato/companion/${action}`,
      { method: 'POST', body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  const store = await import('../../companion/messenger/store.mjs');

  const status = await post('telegram');
  assert.deepEqual(status.body.telegram.botCreation, { available: false, reason: 'no tg client on this Mac' },
    'the make-it-for-me button knows there is no tg here');

  const saved = await post('telegram-set-token', { token: '123456789:AAaaBBbbCCccDDddEEeeFFffGGhh' });
  assert.equal(saved.status, 200);
  assert.equal(store.readIntent(env).action, 'set-token');
  assert.equal(store.readIntent(env).token, '123456789:AAaaBBbbCCccDDddEEeeFFffGGhh',
    'the service checks it and stores it; the page never keeps it');
  assert.equal((await post('telegram-set-token', { token: '  ' })).status, 400);
});

test('the page marks a default that moved and asks Segno to look at it', async (t) => {
  const { env, post } = await setup(t);
  seedPromptPieces({ defaultsDir, env });
  // The defaults folder an update would leave behind: one piece moved.
  // Laid out as shipped: the companion's pieces in companion/, a shared piece beside that folder.
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-companion-defaults-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const after = path.join(root, 'companion');
  mkdirSync(after);
  for (const { id } of PIECES) copyFileSync(defaultPiecePath(defaultsDir, id), defaultPiecePath(after, id));
  writeFileSync(path.join(after, 'soul.pi.md'), '# A new default soul\n');
  const service = createCompanionService({ env, defaultsDir: after });
  const ask = async (action, body = {}) => {
    const response = await handleCompanionRequest(service, new Request(`http://local/rubato/companion/${action}`,
      { method: 'POST', body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };

  const pieces = (await ask('pieces')).body.pieces;
  const soul = pieces.find((piece) => piece.id === 'soul');
  assert.equal(soul.defaultChanged, true);
  assert.equal(soul.defaultChanged, true, 'the page shows the mark');
  assert.equal(soul.baseText, soul.personalText, 'the copy came from the default it is compared with');
  assert.equal(pieces.find((piece) => piece.id === 'identity').defaultChanged, undefined);

  const asked = await ask('review-persona');
  assert.equal(asked.status, 200);
  assert.ok(asked.body.reviewRequested, 'the control tower has something to read');
  assert.equal(readPersonaReviewRequest(env), asked.body.reviewRequested);
  assert.equal(asked.body.pieces.find((piece) => piece.id === 'soul').defaultChanged, true,
    'the mark stays until the engine moves the base under it');
  const acked = await ask('acknowledge-update', { id: 'soul' });
  assert.equal(acked.status, 200);
  assert.equal(acked.body.acknowledged.outcome, 'acknowledged');
  assert.equal(acked.body.pieces.find((piece) => piece.id === 'soul').defaultChanged, undefined);
});

test('service rejects review-persona/acknowledge for private companions and passes defaultsDir on decline-proposal', async (t) => {
  const { env } = await setup(t);
  const privateEnv = { ...env, RUBATO_COMPANION_ID: 'roo', RUBATO_COMPANION_RECORDS_ONLY: '1' };
  const privateService = createCompanionService({ env: privateEnv, defaultsDir });
  const call = async (svc, action, body = {}) => {
    const res = await handleCompanionRequest(svc, new Request(`http://local/rubato/companion/${action}`,
      { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const rev = await call(privateService, 'review-persona');
  assert.equal(rev.status, 400);
  assert.equal(readPersonaReviewRequest(privateEnv), undefined);
  const ack = await call(privateService, 'acknowledge-update', { id: 'soul' });
  assert.equal(ack.status, 400);

  // #9: decline-proposal passes defaultsDir so .base/ advances when all pending updates are declined.
  const prodService = createCompanionService({ env, defaultsDir });
  const { mkdirSync: mk, writeFileSync: wf, readFileSync: rf } = await import('node:fs');
  const { companionPaths, personalPiecePath, basePiecePath, readDefaultUpdateNotes } = await import('../../companion/companion.mjs');
  const { propose: createFlatProposal } = await import('../../companion/manage.mjs');
  const noteIds = readDefaultUpdateNotes(defaultsDir).pieces.soul.map((entry) => entry.id);
  mk(path.dirname(basePiecePath(env, 'soul')), { recursive: true });
  wf(personalPiecePath(env, 'soul'), 'Personal soul text\n');
  wf(basePiecePath(env, 'soul'), 'Old soul base\n');
  const flat = createFlatProposal({ piece: 'soul', label: 'soul review', before: 'Personal soul text', after: 'New soul text', updateIds: noteIds }, { env, defaultsDir });
  const declined = await call(prodService, 'decline-proposal', { proposalId: flat.id, reason: 'keep' });
  assert.equal(declined.status, 200);
  assert.equal(rf(basePiecePath(env, 'soul'), 'utf8').trim(), rf(path.join(defaultsDir, 'soul.pi.md'), 'utf8').trim());
  void companionPaths;
});

test('the Fish Audio key is kept 0600 and shown as it is, like the bot token', async (t) => {
  const { env, post } = await setup(t);
  assert.equal((await post('telegram')).body.telegram.fishKey, null);
  const saved = await post('voice-key', { key: 'fishfishfishfish1234' });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.telegram.fishKey, 'fishfishfishfish1234');
  const { statSync } = await import('node:fs');
  const { messengerPaths } = await import('../../companion/messenger/store.mjs');
  assert.equal(statSync(messengerPaths(env).fishKey).mode & 0o777, 0o600);
  assert.equal((await post('voice-key', { key: 'no' })).status, 400);
  assert.equal((await post('voice-key', { key: null })).body.telegram.fishKey, null);
});

test('with Telegram off in the product, the page gets no Telegram status, every Telegram action is refused, and nothing waits for approval', async (t) => {
  const { env, post } = await setup(t, { telegram: false });
  const store = await import('../../companion/messenger/store.mjs');
  assert.equal(store.TELEGRAM_ENABLED, false);
  // A message held before Telegram went off does not come back as a row to approve.
  const held = store.enqueueMessage({ text: '그룹에 보낼 말', target: { chatId: '-100', name: '버그' } }, env);
  store.updateOutboxRow(held.id, { state: 'held' }, env);
  assert.deepEqual((await post('telegram')).body, { telegram: null });
  for (const action of ['telegram-settings', 'telegram-pair', 'telegram-unpair', 'telegram-set-token', 'telegram-create-bot', 'telegram-decide', 'voice-key']) {
    const answer = await post(action, { patch: { enabled: true }, token: '123456789:AAaaBBbbCCccDDddEEeeFFffGGhh', key: 'k', id: held.id, decision: 'approve' });
    assert.equal(answer.status, 404, action);
  }
  assert.equal(store.readIntent(env), undefined, 'nothing was handed to a messenger');
  assert.deepEqual((await post('panel')).body.held, []);
});

test('the companion list names every conversation with each companion\'s mark, so none of them is a sidebar thread', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-companion-conversations-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, RUBATO_COMPANIONS_FILE: path.join(root, 'companions.json') };
  const roo = path.join(root, 'roo-home');
  mkdirSync(roo);
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [{ id: 'roo', title: 'Roo', home: roo, memoryAgent: 'roo' }] }));
  const rows = [
    { sessionId: 'segno-now', companion: true, companionId: 'segno' },
    { sessionId: 'segno-before', companion: true },
    { sessionId: 'roo-now', companion: true, companionId: 'roo' },
    { sessionId: 'roo-before', companion: true, companionId: 'roo' },
    { sessionId: 'lead', title: 'a lead Segno opened' },
  ];
  const listed = await createCompanionService({ env, defaultsDir, listSessions: async () => rows }).handle('companions', {});
  assert.deepEqual(listed.companions.map(item => [item.id, item.conversations]),
    [['segno', ['segno-now', 'segno-before']], ['roo', ['roo-now', 'roo-before']]]);
  const unanswered = await createCompanionService({ env, defaultsDir, listSessions: async () => { throw new Error('engine down'); } })
    .handle('companions', {});
  assert.deepEqual(unanswered.companions.map(item => item.conversations), [null, null], 'no engine answer is not an empty list');
});

test('a companion that takes calls says so, and its thinking on calls is a saved setting', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-companion-call-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, RUBATO_COMPANIONS_FILE: path.join(root, 'companions.json') };
  const other = path.join(root, 'original-repo');
  mkdirSync(other);
  writeFileSync(env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [
    { id: 'other', title: 'Other', home: other, memoryAgent: 'other', call: { enabled: true, port: 18799 } },
  ] }));
  const service = createCompanionService({ env, defaultsDir });
  const { companions } = await service.handle('companions', {});
  const byId = Object.fromEntries(companions.map(item => [item.id, item]));
  assert.equal(byId.other.calls, true);
  assert.equal(byId.segno.calls, true, 'the built-in Segno registry enables calls by default');
  assert.equal(byId.other.settings.call.effort, 'medium');
  assert.equal(byId.other.settings.call.voiceModel, null);
  assert.deepEqual(byId.other.callEfforts, ['conversation', 'low', 'medium', 'high']);
  assert.deepEqual(byId.other.voiceModelEfforts, ['low', 'medium', 'high']);
  assert.ok(Array.isArray(byId.other.callVoiceModels));
  const saved = await service.handle('save-settings', { companionId: 'other', patch: { call: { effort: 'high' } } });
  assert.equal(saved.settings.call.effort, 'high');
  assert.equal(JSON.parse(readFileSync(path.join(other, 'settings.json'), 'utf8')).call.effort, 'high',
    'the file the call bridge reads in the companion home');
  const savedVoice = await service.handle('save-settings', {
    companionId: 'other',
    patch: { call: { voiceModel: { model: 'agy/gemini-helium', effort: 'medium' } } },
  });
  assert.deepEqual(savedVoice.settings.call.voiceModel, { model: 'agy/gemini-helium', effort: 'medium' });
  assert.deepEqual(JSON.parse(readFileSync(path.join(other, 'settings.json'), 'utf8')).call.voiceModel,
    { model: 'agy/gemini-helium', effort: 'medium' });
  const clearedVoice = await service.handle('save-settings', { companionId: 'other', patch: { call: { voiceModel: null } } });
  assert.equal(clearedVoice.settings.call.voiceModel, null);
  assert.equal(clearedVoice.settings.call.effort, 'high');
  await assert.rejects(service.handle('save-settings', { companionId: 'other', patch: { call: { effort: 'max' } } }), /call\.effort/);
  await assert.rejects(service.handle('save-settings', { companionId: 'other', patch: { call: { voiceModel: { model: 'agy/gemini-helium', effort: 'xhigh' } } } }), /call\.voiceModel/);
  await assert.rejects(service.handle('save-settings', { companionId: 'other', patch: { call: { voiceModel: 'rubato-companion-acp/gemini-helium' } } }), /call\.voiceModel/);
});

test('availableVoiceModels returns primary AGY, isolated AGY accounts, and connected native Pi models', async t => {
  const { availableVoiceModels } = await import('../src/companion/voice-models.mjs');
  const root = mkdtempSync(path.join(tmpdir(), 'rb-voice-models-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, 't3-userdata');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(path.join(stateDir, 'settings.json'), JSON.stringify({
    providerInstances: {
      'agy-main': {
        driver: 'antigravity',
        enabled: true,
        displayName: 'Antigravity',
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [{ name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' }],
      },
      'agy-sub': {
        driver: 'antigravity',
        enabled: true,
        displayName: 'Work [sub]',
        config: { binaryPath: '/usr/local/bin/agy', authMethod: 'oauth-personal' },
        environment: [
          { name: 'RUBATO_LOCAL_AGY_AGENT', value: 'rubato-lead' },
          { name: 'RUBATO_LOCAL_AGY_ISOLATED', value: '1' },
        ],
      },
    },
  }));
  const env = { HOME: root, RUBATO_T3_STATE_DIR: stateDir };
  const models = availableVoiceModels(env, {
    agySignedIn: () => true,
    detectConnectedAuth: () => ({ all: new Set(['anthropic', 'agy']) }),
  });
  assert.ok(models.some(m => m.model === 'agy/gemini-helium' && m.group === 'Antigravity'));
  assert.ok(models.some(m => m.model === 'agy/agy-sub/gemini-helium' && m.group === 'Antigravity · sub'));
  assert.ok(models.some(m => m.model === 'agy/claude-opus-5-5' && m.name === 'Opus 5.5 (Antigravity)' && m.group === 'Antigravity'));
  assert.ok(models.some(m => m.model === 'agy/agy-sub/claude-sonnet-5-5' && m.name === 'Sonnet 5.5 (Antigravity)' && m.group === 'Antigravity · sub'));
  assert.ok(models.some(m => m.model === 'anthropic/claude-haiku-5-5' && m.group === 'Anthropic'));
  assert.ok(!models.some(m => m.provider === 'xai'), 'disconnected providers are excluded');

  const service = createCompanionService({
    env,
    defaultsDir,
    listVoiceModels: () => [{ model: 'agy/gemini-helium', name: 'Helium', provider: 'agy', group: 'Antigravity' }],
  });
  const st = await service.handle('status', {});
  assert.deepEqual(st.callVoiceModels, [{ model: 'agy/gemini-helium', name: 'Helium', provider: 'agy', group: 'Antigravity' }]);
});

// intent companion-manage: create, the list's profile part, the picture and proposals, as both apps call them.
test('a companion made from the app: create, its nameless row with chips, a picture, and a proposal applied only on apply', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-companion-manage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: root, RUBATO_COMPANIONS_FILE: path.join(root, '.rubato', 'companions.json') };
  const service = createCompanionService({ env, defaultsDir, telegram: false, listSessions: async () => [] });
  const post = async (action, body = {}) => {
    const response = await handleCompanionRequest(service, new Request(`http://local/rubato/companion/${action}`,
      { method: 'POST', body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  const made = await post('create');
  assert.equal(made.status, 200);
  const { id } = made.body.companion;
  assert.match(id, /^companion-[0-9a-f]{8}$/);
  assert.equal(made.body.companion.sessionId, null);
  const rows = (await post('companions')).body.companions;
  assert.deepEqual(rows.map((row) => row.id), ['segno', id]);
  const row = rows[1];
  assert.equal(row.title, null, 'nameless until its first meeting names it');
  assert.equal(row.madeInApp, true);
  assert.equal(row.telegram, false);
  assert.equal(row.settings.enabled, true);
  assert.deepEqual(row.onboarding.items.map((item) => item.key), ['name', 'callsUser', 'work', 'relationship', 'look', 'speech', 'closeness']);
  assert.ok(row.profile.since);
  assert.equal(row.profile.callsUser, null);
  assert.equal(row.avatarVersion, null);
  assert.equal(rows[0].title, 'Segno');
  const { changeOnboarding } = await import('../../companion/manage.mjs');
  const { companionEnv: scoped } = await import('../../companion/registry.mjs');
  changeOnboarding({ set: { name: '미루' } }, { env: scoped(id, env), defaultsDir });
  assert.equal((await post('companions')).body.companions[1].title, '미루', 'named as soon as it is said, before the meeting ends');
  assert.equal(rows[0].onboarding, null);

  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==';
  const pictured = await post('set-avatar', { companionId: id, image: `data:image/png;base64,${png}` });
  assert.equal(pictured.status, 200);
  assert.equal(pictured.body.avatar.url, `data:image/png;base64,${png}`);
  const after = (await post('companions')).body.companions[1];
  assert.equal(after.avatarVersion, pictured.body.avatar.version);
  const iconImage = 'data:image/jpeg;base64,/9j/7g==';
  assert.equal((await post('icon', { companionId: id })).body.icon, null);
  const icon = (await post('set-icon', { companionId: id, image: iconImage })).body.icon;
  assert.equal(icon.url, iconImage);
  assert.equal((await post('companions')).body.companions.find((item) => item.id === id).iconVersion, icon.version);
  assert.equal((await post('set-avatar', { companionId: id, image: null })).status, 200);
  assert.equal((await post('icon', { companionId: id })).body.icon.url, iconImage);
  await post('set-avatar', { companionId: id, image: pictured.body.avatar.url });
  assert.equal((await post('set-icon', { companionId: id, image: null })).body.icon, null);
  assert.equal((await post('avatar', { companionId: id })).body.avatar.url, pictured.body.avatar.url);
  assert.equal(after.pictureSet, true);
  assert.equal(rows[0].pictureSet, false, "Segno's stage art is not a picture set in the app");
  assert.equal((await post('set-avatar', { companionId: id, image: 'data:image/png;base64,AAAA' })).status, 400);

  const { propose } = await import('../../companion/manage.mjs');
  const { companionEnv } = await import('../../companion/registry.mjs');
  const own = companionEnv(id, env);
  const soul = path.join(own.RUBATO_COMPANION_HOME, 'prompt', 'soul.md');
  const before = readFileSync(soul);
  const first = propose({ piece: 'soul', label: '말투', before: 'When I work I am short and exact;', after: 'When I work I say one line;' }, { env: own, defaultsDir });
  const listed = (await post('proposals', { companionId: id })).body.proposals;
  assert.deepEqual(listed.map((item) => [item.id, item.status, item.label, item.piece]), [[first.id, 'open', '말투', 'soul']]);
  assert.equal(listed[0].before, 'When I work I am short and exact;');
  assert.equal((await post('decline-proposal', { companionId: id, proposalId: first.id })).body.proposal.status, 'declined');
  assert.deepEqual(readFileSync(soul), before, 'declining leaves the piece byte-identical');
  const again = await post('apply-proposal', { companionId: id, proposalId: first.id });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'closed');
  const second = propose({ piece: 'soul', label: '말투', before: 'When I work I am short and exact;', after: 'When I work I say one line;' }, { env: own, defaultsDir });
  const applied = await post('apply-proposal', { companionId: id, proposalId: second.id });
  assert.equal(applied.body.proposal.status, 'applied');
  assert.match(readFileSync(soul, 'utf8'), /When I work I say one line;/);
  assert.equal((await post('apply-proposal', { companionId: id, proposalId: 'nope' })).status, 400);

  const drawing = path.join(own.RUBATO_COMPANION_HOME, 'icon.png');
  writeFileSync(drawing, Buffer.from(png, 'base64'));
  const proposedAvatar = propose({ image: drawing, label: '새 프로필 사진' }, { env: own, defaultsDir });
  const avatarBeforeIcon = (await post('avatar', { companionId: id })).body.avatar;
  const proposedIcon = propose({ target: 'icon', image: drawing, label: '새 사이드바 아이콘' }, { env: own, defaultsDir });
  const byId = new Map((await post('proposals', { companionId: id })).body.proposals.map((item) => [item.id, item]));
  assert.equal(byId.get(proposedAvatar.id).status, 'open');
  assert.equal(byId.get(proposedIcon.id).kind, 'icon');
  assert.equal((await post('icon', { companionId: id })).body.icon, null, 'proposing cannot change the icon');
  assert.equal((await post('apply-proposal', { companionId: id, proposalId: proposedIcon.id })).body.proposal.status, 'applied');
  assert.equal((await post('icon', { companionId: id })).body.icon.url, `data:image/png;base64,${png}`);
  assert.deepEqual((await post('avatar', { companionId: id })).body.avatar, avatarBeforeIcon);
  assert.deepEqual((await post('summaries', { companionId: id })).body, { who: null, me: null, updatedAt: null });

  // Deleting the default companion is refused; deleting an app-made companion removes it from list & disk.
  assert.equal((await post('delete', { companionId: 'segno' })).status, 400);
  const del = await post('delete', { companionId: id });
  assert.equal(del.status, 200);
  assert.deepEqual(del.body, { ok: true, id, removedHome: true });
  assert.equal((await post('companions')).body.companions.some((item) => item.id === id), false);
});

test('thread placements promote a companion work thread to ordinary and move it between companions', async (t) => {
  const { env, post } = await setup(t);
  const created = await post('create');
  assert.equal(created.status, 200);
  const otherId = created.body.companion.id;

  const { writePanel } = await import('../../companion/companion.mjs');
  writePanel({
    leads: [{ sessionId: 'S1', title: '원화 출금 오류 조사', cwd: '/tmp/work', state: 'running', since: 1000 }],
    finished: [],
  }, env);

  // Initially empty placements; S1 lives on segno's panel.
  assert.deepEqual((await post('thread-placements')).body, { placements: {}, workingDismissed: {} });
  assert.deepEqual((await post('panel', { companionId: 'segno' })).body.leads.map((l) => l.sessionId), ['S1']);
  assert.deepEqual((await post('panel', { companionId: otherId })).body.leads.map((l) => l.sessionId), []);

  // Promote S1 to ordinary: stays in placements as ordinary and remembers segno.
  const promoted = await post('promote-thread', { sessionId: 'S1', companionId: 'segno' });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.placements.S1.mode, 'ordinary');
  assert.equal(promoted.body.placements.S1.companionId, 'segno');

  // Move S1 to the second companion: leaves segno's panel and appears on the target companion's panel.
  const moved = await post('move-thread-to-companion', { sessionId: 'S1', companionId: otherId });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.placements.S1.mode, 'companion');
  assert.equal(moved.body.placements.S1.companionId, otherId);
  assert.deepEqual((await post('panel', { companionId: 'segno' })).body.leads.map((l) => l.sessionId), []);
  assert.deepEqual((await post('panel', { companionId: otherId })).body.leads.map((l) => l.sessionId), ['S1']);

  // Moving to an unknown companion is refused with 400.
  const bad = await post('move-thread-to-companion', { sessionId: 'S1', companionId: 'does-not-exist' });
  assert.equal(bad.status, 400);
});

test('work moved to a deleted companion remains reachable in ordinary threads', async (t) => {
  const { env, post } = await setup(t);
  const created = await post('create');
  assert.equal(created.status, 200);
  const otherId = created.body.companion.id;
  const { writePanel } = await import('../../companion/companion.mjs');
  writePanel({
    leads: [{ sessionId: 'S1', title: 'Work', cwd: '/tmp/work', state: 'running', since: 1000 }],
    finished: [],
  }, env);
  assert.equal((await post('move-thread-to-companion', { sessionId: 'S1', companionId: otherId })).status, 200);
  assert.deepEqual((await post('panel', { companionId: 'segno' })).body.leads, []);
  assert.deepEqual((await post('panel', { companionId: otherId })).body.leads.map((l) => l.sessionId), ['S1']);

  assert.equal((await post('delete', { companionId: otherId })).status, 200);
  const { placements } = (await post('thread-placements')).body;
  assert.equal(placements.S1.mode, 'ordinary');
  assert.equal(placements.S1.companionId, null);
  assert.deepEqual((await post('panel', { companionId: 'segno' })).body.leads.map((l) => l.sessionId), ['S1']);
});

test('dismiss-working-leads and restore-working-leads round-trip through thread-placements', async (t) => {
  const { post } = await setup(t);
  const dismissed = await post('dismiss-working-leads', { sessionIds: ['S1', 'S2'], minTimestamp: 1_900_000_000_000 });
  assert.equal(dismissed.status, 200);
  assert.ok(dismissed.body.workingDismissed.S1 >= 1_900_000_000_000);
  assert.ok(dismissed.body.workingDismissed.S2 >= 1_900_000_000_000);

  const readBack = await post('thread-placements');
  assert.equal(readBack.status, 200);
  assert.equal(readBack.body.workingDismissed.S1, dismissed.body.workingDismissed.S1);
  assert.equal(readBack.body.workingDismissed.S2, dismissed.body.workingDismissed.S2);

  const restored = await post('restore-working-leads', { sessionIds: ['S1'] });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.workingDismissed.S1, undefined);
  assert.equal(restored.body.workingDismissed.S2, dismissed.body.workingDismissed.S2);

  const bad = await post('dismiss-working-leads', { sessionIds: [] });
  assert.equal(bad.status, 400);
});

test('HTTP confirms exactly the displayed revision and sends one user follow-up for actually declined notes only', async t => {
  const calls = [];
  const { env, post } = await setup(t, { withEngine: (_env, run) => run({
    list: async () => [{ companion: true, sessionId: 'S' }],
    attach: async id => calls.push(id), command: async command => calls.push(command),
  }) });
  writeState({ sessionId: 'S' }, env);
  const edit = (piece, before) => ({ piece, before, label: before, after: 'new' });
  const { pieces } = (await post('pieces')).body;
  const items = ['soul', 'coda'].map(id => edit(id, pieces.find(piece => piece.id === id).defaultText.slice(0, 48)));
  items[1].label = 'end';
  const first = (await post('propose', { reviewId: 'one', items: items.slice(0, 1) })).body.proposal;
  const second = (await post('propose', { reviewId: 'one', items: items.slice(1) })).body.proposal;
  assert.equal(second.id, first.id);
  const [a, b] = second.items.map(item => item.id);
  const decision = { proposalId: second.id, applyIds: [a], declineIds: [b], reasons: { [a]: 'hidden', [b]: '  이대로 좋아  ' }, language: 'ko' };
  assert.equal((await post('decide-proposal', { ...decision, declineIds: [] })).status, 409);
  assert.deepEqual(calls, []);
  const result = await post('decide-proposal', decision);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.proposal.items.map(item => [item.status, item.reason]), [['applied', undefined], ['declined', '이대로 좋아']]);
  assert.equal((await post('decide-proposal', decision)).status, 409);
  assert.deepEqual(calls, ['S', { type: 'prompt', message: `이 부분은 그대로 둘게.\n• coda · ${items[1].label}: 이대로 좋아`, streamingBehavior: 'followUp' }]);
  const legacy = propose(items[1], { env, defaultsDir });
  const declined = await post('decline-proposal', { proposalId: legacy.id, reason: '  keep it ' });
  assert.equal(declined.body.proposal.reason, 'keep it');
  assert.match(calls.at(-1).message, /keep it$/);
});

test('empty or re-checked feedback never opens a connection; a failed delivery cannot undo a choice', async t => {
  let wakes = 0;
  const { env, post } = await setup(t, { withEngine: () => { wakes++; throw new Error('offline'); } });
  writeState({ sessionId: 'S' }, env);
  const item = { piece: 'coda', label: 'end', before: "I am on the user's side.", after: 'new' };
  for (const reason of [undefined, '  \n', ' keep ']) {
    const card = propose(item, { env, defaultsDir });
    const answer = await post('decline-proposal', { proposalId: card.id, reason });
    assert.equal(answer.body.proposal.status, 'declined');
    assert.equal(answer.body.feedbackFailed, reason?.trim() ? true : undefined);
    assert.equal(wakes, reason?.trim() ? 1 : 0);
  }
  const card = propose({ items: [item] }, { env, defaultsDir });
  const id = card.items[0].id;
  assert.equal((await post('decide-proposal', { proposalId: card.id, applyIds: [id], declineIds: [], reasons: { [id]: 'forgotten' } })).status, 200);
  assert.equal(wakes, 1);
});

test('save-settings persists prompts.autoProposeUpdates and rejects invalid values', async (t) => {
  const { post } = await setup(t);
  assert.equal((await post('status')).body.settings.prompts.autoProposeUpdates, true);
  const off = await post('save-settings', { patch: { prompts: { autoProposeUpdates: false } } });
  assert.equal(off.status, 200);
  assert.equal(off.body.settings.prompts.autoProposeUpdates, false);
  const bad = await post('save-settings', { patch: { prompts: { autoProposeUpdates: 'no' } } });
  assert.equal(bad.status, 400);
});

test('versioned proposals omit superseded pictures, preserve open images and opt back into full history', async t => {
  const { env, post } = await setup(t);
  const image = path.join(env.HOME, 'portrait.jpg');
  writeFileSync(image, Buffer.from('/9j/7g==', 'base64'));
  const poll = async body => (await post('proposals', body)).body;
  const empty = await poll({ versioned: true });
  propose({ image, label: 'Portrait' }, { env, defaultsDir, now: () => 1 });
  propose({ image, label: 'Portrait' }, { env, defaultsDir, now: () => 2 });
  const legacy = await poll({});
  assert.deepEqual(Object.keys(legacy), ['proposals']);
  assert.ok(legacy.proposals.every(item => item.image.url.startsWith('data:image/')));
  const { proposals, revision } = await poll({ versioned: true, revision: empty.revision });
  assert.deepEqual(proposals, [{ ...legacy.proposals[0], image: null }, legacy.proposals[1]]);
  assert.deepEqual(await poll({ versioned: true, revision }), { unchanged: true, revision });
  const full = await poll({ versioned: true, revision, includeClosedImages: true });
  assert.notEqual(full.revision, revision);
  assert.deepEqual(full.proposals, legacy.proposals);
});

test('opening the room still settles a matching proposal poll and waking invalidates its revision', async t => {
  const { activateSettlement, settlementRow } = await import('../../companion/presentations.mjs');
  const { env, post } = await setup(t);
  activateSettlement(env, []);
  const { revision } = (await post('proposals', { versioned: true })).body;
  const body = { versioned: true, revision, roomOpen: true, language: 'en' };
  assert.deepEqual((await post('proposals', body)).body, { unchanged: true, revision });
  assert.ok(settlementRow(env).opened);
  writeState({ woke: { boundary: null, pending: 'fresh' } }, env);
  const awake = (await post('proposals', body)).body;
  assert.equal(awake.waking, true);
  assert.notEqual(awake.revision, revision);
  assert.deepEqual((await post('proposals', { ...body, revision: awake.revision })).body,
    { unchanged: true, revision: awake.revision, waking: true });
});

test('inner-items keeps the legacy shape and versions even an empty room', async t => {
  const { post } = await setup(t);
  const poll = async body => (await post('inner-items', body)).body;
  assert.deepEqual(await poll({}), { items: [] });
  const { items, revision } = await poll({ versioned: true });
  assert.deepEqual(items, []);
  assert.equal(typeof revision, 'string');
  assert.deepEqual(await poll({ versioned: true, revision }), { unchanged: true, revision });
  assert.notEqual((await poll({ versioned: true, revision, after: 5 })).revision, revision);
});
