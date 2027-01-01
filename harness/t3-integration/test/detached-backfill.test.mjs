// Turns the engine runs while T3 has stopped a thread's provider session (its 30-minute idle stop)
// must still reach that thread: team mail, a lead ending, Segno's greetings. Seen on 2026-10-20:
// four wake-driven turns at 13:12–13:17Z never reached the lead's thread, and the user's next
// message at 14:42Z did not bring them back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RubatoPiBridge } from '../src/bridge.mjs';
import { SESSION_MESSAGE_TYPE } from '../src/events.mjs';

const at = (minute) => Date.parse(`2026-10-20T13:${String(minute).padStart(2, '0')}:00Z`);
const user = (text, minute) => ({ role: 'user', content: [{ type: 'text', text }], timestamp: at(minute) });
const said = (text, minute, stopReason = 'stop') => ({ role: 'assistant', stopReason, content: [{ type: 'text', text }], timestamp: at(minute),
  provider: 'anthropic', model: 'claude' });
const mail = (minute) => ({ role: 'custom', customType: 'rubato-runtime:wake', display: false, content: 'team mail', timestamp: at(minute) });
const clock = (minute) => ({ role: 'custom', customType: SESSION_MESSAGE_TYPE, display: false, content: 'tick', timestamp: at(minute),
  details: { v: 1, messageId: `wake-${minute}`, kind: 'wake', what: 'heartbeat', from: { sessionId: 'rubato', title: 'Rubato', cwd: '' }, text: 'tick' } });

/** A bridge whose engine and T3 thread are fakes: `session` is the engine's message list, `thread` what T3 shows. */
function setup(t, { session, thread, attached = false, gaps, status }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-backfill-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateDir = path.join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  // What the bridge saved for the thread while it was attached; untouched since the idle stop.
  const stateFile = path.join(stateDir, `${encodeURIComponent('T1')}.json`);
  writeFileSync(stateFile, JSON.stringify({ sessionId: 'S1' }));
  utimesSync(stateFile, new Date(at(11)), new Date(at(11)));
  const appended = [];
  const bridge = new RubatoPiBridge({ descriptorPath: path.join(dir, 'none.json'), instanceId: 'rubato-test', sessionStateDir: stateDir,
    backfillMs: 30,
    projectedThread: async (threadId) => (threadId === 'T1' ? { messages: [...thread, ...appended.map(([, item]) => ({ id: item.id,
      role: item.role, text: item.text, runId: placedRun(item), createdAt: item.createdAt }))], checkpoints: [] } : null),
    // As the server answers (RubatoPiSessions.ts appendSessionMessage): a message of its own run is in `said:<id>`.
    appendSessionMessage: async (threadId, item) => { appended.push([threadId, item]); return placedRun(item); } });
  bridge.viaInventory = async (call) => call({
    // The engine's list row (pi-server host.mjs): epoch-ms `modifiedAt` and `touchedAt`; the end-to-end test below reads a real one.
    list: async () => [{ sessionId: 'S1', cwd: '/w', title: 'lead', modifiedAt: session.at(-1).timestamp, touchedAt: session.at(-1).timestamp,
      ...(status ? { status } : {}) }],
    transcript: async (id) => ({ messages: id === 'S1' ? session : [] }),
  });
  if (gaps) bridge.streamGaps = async () => gaps;
  if (attached) bridge.rpcConnections.add({ threadId: 'T1', sessionId: 'S1', closed: false, close: async () => {} });
  t.after(() => bridge.close());
  return { bridge, appended };
}

const placedRun = (item) => (item.ownRun === true ? `said:${item.id}` : item.runId ?? null);

const until = async (predicate, ms = 2000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (predicate()) return true; await new Promise((resolve) => setTimeout(resolve, 20)); }
  return predicate();
};

const before = [user('풀 해도 돼?', 40), said('응, 받아도 돼.', 41)];
const shownThread = [{ id: 'u', role: 'user', text: '풀 해도 돼?', runId: 'run-40', createdAt: new Date(at(40)).toISOString() },
  { id: 'a', role: 'assistant', text: '응, 받아도 돼.', runId: 'run-40', createdAt: new Date(at(41)).toISOString() }];

test('ordinary gap repair reads from the last shown anchor, and falls back if that anchor moved', async t => {
  const { COMPANION_WINDOW_MS } = await import('../src/backfill.mjs');
  for (const moved of [false, true]) {
    const session = [...before, mail(52), said('다시 연결됐어', 53)];
    const { bridge, appended } = setup(t, { session, thread: shownThread, gaps: [{ from: at(50), to: at(59) }] });
    const asked = [];
    bridge.viaInventory = async call => call({
      list: async () => [],
      threadTranscript: async (id, { since } = {}) => {
        asked.push(since);
        return { since, messages: moved && since ? session.slice(2) : session };
      },
    });
    await bridge.backfillThread('T1', 'S1');
    const start = at(41) - COMPANION_WINDOW_MS;
    assert.deepEqual(asked, moved ? [start, undefined] : [start]);
    assert.deepEqual(appended.map(([, item]) => item.text), ['다시 연결됐어']);
  }
});

test('turns the engine ran after T3 stopped the idle session reach the thread on their own, in order, once, each as a turn of its own', async (t) => {
  const session = [...before, mail(52), said('검증 통과를 확인할게.', 52, 'toolUse'), said('본 브랜치에 올라갔어.', 53),
    mail(57), said('세뇨 포팅이 다 끝났어.', 58)];
  const { appended } = setup(t, { session, thread: shownThread });
  assert.ok(await until(() => appended.length >= 3), 'the missed turns arrived without the user writing');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(appended.map(([threadId, item]) => [threadId, item.text]),
    [['T1', '검증 통과를 확인할게.'], ['T1', '본 브랜치에 올라갔어.'], ['T1', '세뇨 포팅이 다 끝났어.']],
    'every text once, in order');
  assert.equal(new Set(appended.map(([, item]) => item.id)).size, appended.length);
  // run-40 ended on its answer; a turn after it in run-40 would become that run's last message and
  // fold the answer under "Worked for". Each later turn opens its own run, the rest of it follows.
  const [first, second, third] = appended.map(([, item]) => item);
  assert.equal(first.ownRun, true);
  assert.equal(second.ownRun, undefined);
  assert.equal(second.runId, `said:${first.id}`, 'the rest of a turn goes into the run its first message opened');
  assert.equal(third.ownRun, true, 'the next turn opens a run of its own');
  assert.ok(appended.every(([, item]) => item.runId !== 'run-40'), 'nothing is written after run-40\'s answer');
});

test("an Antigravity reply saved as one message is matched text by text with the pieces T3 shows, and only a missing piece is written", async (t) => {
  const turn = { role: 'assistant', stopReason: 'stop', timestamp: at(52), provider: 'agy', model: 'gemini-4-neon', content: [
    { type: 'text', text: 'Render 배포가 live 됐어. 검증 돌릴게.' }, { type: 'toolCall', id: 'c1', name: 'bash', arguments: {} },
    { type: 'text', text: '폴링 정상 확인했어.' }, { type: 'toolCall', id: 'c2', name: 'bash', arguments: {} },
    { type: 'text', text: '다 끝났어. 정리하면 이래.' }] };
  const session = [...before, user('배포해줘', 50), turn];
  // T3 showed the turn live, one message per text, until its stream dropped before the last.
  const thread = [...shownThread,
    { id: 'u2', role: 'user', text: '배포해줘', runId: 'run-41', createdAt: new Date(at(50)).toISOString() },
    { id: 'p1', role: 'assistant', text: 'Render 배포가 live 됐어. 검증 돌릴게.', runId: 'run-41', createdAt: new Date(at(52)).toISOString() },
    { id: 'p2', role: 'assistant', text: '\n\n폴링 정상 확인했어.', runId: 'run-41', createdAt: new Date(at(52)).toISOString() }];
  const { appended } = setup(t, { session, thread });
  assert.ok(await until(() => appended.length >= 1));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(appended.map(([, item]) => [item.text, item.runId]), [['다 끝났어. 정리하면 이래.', 'run-41']],
    'the shown pieces are not written again as one long message; the missing last one continues its own run');
});

test('a turn the engine is still running is left to the turn the inventory opens for it', async (t) => {
  const session = [...before, mail(52), said('검증 통과를 확인할게.', 52, 'toolUse')];
  const { bridge, appended } = setup(t, { session, thread: shownThread, status: 'running' });
  await bridge.backfillDetached();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(appended, [], 'written here it would show twice once the inventory adopts the run');
  // The same session at rest: its last turn is the thread's to write.
  const rested = setup(t, { session, thread: shownThread, status: 'idle' });
  await rested.bridge.backfillDetached();
  assert.deepEqual(rested.appended.map(([, item]) => [item.text, item.ownRun]), [['검증 통과를 확인할게.', true]]);
});

test("Segno's thread gets back only what Segno said with reply after a time with no stream, never its monologue", async (t) => {
  const reply = (id, text, minute) => [
    { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: '혼잣말 메모.' }, { type: 'toolCall', id, name: 'reply', arguments: { text } }],
      timestamp: at(minute), provider: 'anthropic', model: 'claude' },
    { role: 'toolResult', toolCallId: id, toolName: 'reply', content: [{ type: 'text', text: 'Sent to the user.' }], isError: false, timestamp: at(minute) }];
  const session = [...before, clock(52), said('하트비트 혼잣말.', 52), ...reply('r1', '점심 먹었어?', 53), mail(57), said('리드 끝남 혼잣말.', 58)];
  const { bridge, appended } = setup(t, { session, thread: shownThread });
  bridge.companionSession = async () => true;
  assert.ok(await until(() => appended.length >= 1));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(appended.map(([, item]) => [item.text, item.ownRun === true]), [['점심 먹었어?', false]], 'old history does not fire a fresh notification');
});

test('a companion restores Telegram history from before the app opened, even with no recorded stream gap', async (t) => {
  const channel = { role: 'custom', customType: SESSION_MESSAGE_TYPE, timestamp: at(10),
    details: { kind: 'channel', messageId: 'telegram:me:1', text: 'old Telegram words', from: { channel: 'telegram', isUser: true } } };
  const { bridge, appended } = setup(t, { session: [channel, user('앱에서 시작', 40)],
    thread: [{ role: 'user', text: '앱에서 시작', createdAt: new Date(at(40)).toISOString() }], gaps: [] });
  bridge.companionSession = async () => true;
  assert.ok(await until(() => appended.length === 1));
  await bridge.backfillThread('T1', 'S1');
  assert.deepEqual(appended.map(([, item]) => item.text), ['old Telegram words']);
  assert.equal(appended[0][1].ownRun, false);
});

test("with T3's record of when the thread had no stream, only messages from those times are written", async (t) => {
  const session = [...before, said('스트림이 있을 때 한 말.', 45), mail(52), said('본 브랜치에 올라갔어.', 53)];
  const { appended } = setup(t, { session, thread: shownThread, gaps: [{ from: at(50), to: at(55) }] });
  assert.ok(await until(() => appended.length >= 1));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(appended.map(([, item]) => item.text), ['본 브랜치에 올라갔어.'],
    'a message from a time the stream was up is not the backfill\'s to write');
});

test('a thread with no gap in its stream is not read at all', async (t) => {
  let reads = 0;
  const session = [...before, said('본 브랜치에 올라갔어.', 53)];
  const { bridge, appended } = setup(t, { session, thread: shownThread, gaps: [] });
  const transcript = bridge.viaInventory;
  bridge.viaInventory = async (call) => transcript((client) => call({ ...client, transcript: async (id) => { reads += 1; return client.transcript(id); } }));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(appended, []);
  assert.equal(reads, 0);
});

test("a side chat's copied history, older than the thread itself, is never written into it", async (t) => {
  const session = [said('부모 대화에서 한 말.', 10), ...before, said('본 브랜치에 올라갔어.', 53)];
  const { appended } = setup(t, { session, thread: shownThread });
  assert.ok(await until(() => appended.length >= 1));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(appended.map(([, item]) => item.text), ['본 브랜치에 올라갔어.']);
});

test('a thread T3 still has attached gets nothing from the backfill: the live stream carries it', async (t) => {
  const session = [...before, mail(52), said('본 브랜치에 올라갔어.', 53)];
  const { appended } = setup(t, { session, thread: shownThread, attached: true });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(appended, []);
});

test('when the thread shows nothing of the session to anchor on, nothing is guessed', async (t) => {
  const session = [...before, mail(52), said('본 브랜치에 올라갔어.', 53)];
  const { appended } = setup(t, { session, thread: [{ id: 'x', role: 'user', text: 'something else', turnId: 'x', createdAt: new Date(at(1)).toISOString() }] });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(appended, []);
});

test('a stream attaching to the thread first writes what it missed, before it takes the session\'s new events', async () => {
  const { RubatoRpcConnection } = await import('../src/rpc-connection.mjs');
  const order = [];
  const client = { client: { connected: true }, async attach(id) { order.push(['attach', id]); }, async detach() {},
    async subscribeSession() { order.push(['subscribe']); return async () => {}; }, async command() { return undefined; }, async close() {} };
  const conn = new RubatoRpcConnection({ claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(),
    backfillThread: async (threadId, sessionId) => { order.push(['backfill', threadId, sessionId]); },
    viaInventory: async () => undefined },
  { threadId: 'T1', cwd: '/w', onRecord: () => {}, onClosed: () => {}, awaitTimings: { pollMs: 5, graceMs: 5 } });
  conn.client = client;
  await conn.request({ type: 'switch_session', sessionPath: 'S1' });
  assert.deepEqual(order.slice(0, 3), [['backfill', 'T1', 'S1'], ['attach', 'S1'], ['subscribe']]);
});

test('a reply the engine sent on its own is never written after the answer of the turn before it, even once the user wrote again', async (t) => {
  const session = [...before, mail(52), said('본 브랜치에 올라갔어.', 53), user('왜 말을 안 해?', 58)];
  // The user's new message is in the thread already, in its own new run, when the backfill writes.
  const thread = [...shownThread, { id: 'u2', role: 'user', text: '왜 말을 안 해?', runId: 'run-41', createdAt: new Date(at(58)).toISOString() }];
  const { appended } = setup(t, { session, thread });
  assert.ok(await until(() => appended.length >= 1));
  // In run-40 it would stand before the new message but hide run-40's answer under "Worked for"; a
  // run of its own (or the user's running turn, RubatoThreadImporter.ts appendOwnRun) keeps both answers.
  assert.deepEqual(appended.map(([, item]) => [item.text, item.ownRun, item.runId]), [['본 브랜치에 올라갔어.', true, undefined]]);
});

test('mail T3 shows as a bubble outside any run begins a turn: the reply to it is that turn, not the end of the run before', async (t) => {
  const bubble = { role: 'custom', customType: SESSION_MESSAGE_TYPE, display: true, content: 'mail', timestamp: at(50),
    details: { v: 1, messageId: 'm-50', kind: 'message', from: { sessionId: 'teammate', title: 'Teammate', cwd: '' }, text: '끝났어요' } };
  const session = [...before, bubble, said('받았어. 정리할게.', 51)];
  const thread = [...shownThread, { id: 'b', role: 'user', text: '끝났어요', runId: null, createdAt: new Date(at(50)).toISOString() }];
  const { appended } = setup(t, { session, thread });
  assert.ok(await until(() => appended.length >= 1));
  assert.deepEqual(appended.map(([, item]) => [item.text, item.ownRun, item.runId]), [['받았어. 정리할게.', true, undefined]]);
});

test('a reply that continues a turn T3 showed until its stream dropped stays in that turn', async (t) => {
  const session = [user('풀 해도 돼?', 40), said('확인해 볼게.', 41, 'toolUse'), said('응, 받아도 돼.', 44)];
  const thread = [shownThread[0], { id: 'a1', role: 'assistant', text: '확인해 볼게.', runId: 'run-40', createdAt: new Date(at(41)).toISOString() }];
  const { appended } = setup(t, { session, thread });
  assert.ok(await until(() => appended.length >= 1));
  assert.deepEqual(appended.map(([, item]) => [item.text, item.runId, item.ownRun]), [['응, 받아도 돼.', 'run-40', undefined]]);
});

test('every thread a stream attaches to is remembered for the backfill, with or without agents or a speed reading', async (t) => {
  const { readFileSync, existsSync } = await import('node:fs');
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-backfill-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bridge = new RubatoPiBridge({ descriptorPath: path.join(dir, 'none.json'), instanceId: 'rubato-test', sessionStateDir: dir, backfillMs: 60_000 });
  t.after(() => bridge.close());
  bridge.stateFor('plain-chat', 'S9');
  const file = path.join(dir, `${encodeURIComponent('plain-chat')}.json`);
  for (let tries = 0; tries < 50 && !existsSync(file); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).sessionId, 'S9');
});

// 2026-10-21 13:25Z: Segno's reply in a turn a messenger alert opened was in its sent record, but
// its thread showed it only at 13:32, when the user wrote "나한테 말을 안했어" and the stream
// attached. The pass that should have brought it read a field the engine's list never had.
test("Segno's reply sent while its thread has no stream reaches the thread through the engine's real list, without the user writing", async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const { SessionFiles } = await import('../../pi-server/src/session-files.mjs');
  const { startSessionServer } = await import('../../pi-server/src/host.mjs');
  const { SessionClient } = await import('../../pi-server/src/client.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'rubato-backfill-engine-'));
  const sessionsDir = path.join(root, 'sessions');
  const socketPath = path.join(root, 'pi.sock');
  const service = await startSessionServer({ socketPath, sessionsDir, idleMs: null, pollMs: 50 });
  const client = await new SessionClient({ socketPath, serverId: service.serverId }).connect();
  t.after(async () => { await client.close(); await service.close(); await rm(root, { recursive: true, force: true }); });

  const created = await new SessionFiles(sessionsDir).create({ cwd: root, companion: true });
  const manager = SessionManager.open(created.file, sessionsDir);
  for (const message of [user('풀 해도 돼?', 40), said('응, 받아도 돼.', 41),
    { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'text', text: '혼잣말.' },
      { type: 'toolCall', id: 'r1', name: 'reply', arguments: { text: '운영방에서 어드민 느리다고 태그 왔어.' } }],
    timestamp: Date.now(), provider: 'anthropic', model: 'claude' },
    { role: 'toolResult', toolCallId: 'r1', toolName: 'reply', content: [{ type: 'text', text: 'Sent to the user.' }], isError: false, timestamp: Date.now() },
    said('리드 띄웠어, 혼잣말.', 54)]) manager.appendMessage(message);

  const stateDir = path.join(root, 'state');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(path.join(stateDir, `${encodeURIComponent('T1')}.json`), JSON.stringify({ sessionId: created.id }));
  const appended = [];
  // Segno's thread shows the person's own message only; the gap is T3's idle stop.
  const thread = [{ id: 'u', role: 'user', text: '풀 해도 돼?', runId: 'run-40', createdAt: new Date(at(40)).toISOString() }];
  const bridge = new RubatoPiBridge({ descriptorPath: path.join(root, 'none.json'), instanceId: 'rubato-test', sessionStateDir: stateDir,
    backfillMs: 30,
    projectedThread: async (threadId) => (threadId === 'T1' ? { messages: thread, checkpoints: [] } : null),
    appendSessionMessage: async (threadId, item) => { appended.push([threadId, item]); } });
  bridge.viaInventory = async (call) => call(client);
  bridge.streamGaps = async () => [{ from: at(45), to: Number.MAX_SAFE_INTEGER }];
  t.after(() => bridge.close());

  assert.ok(await until(() => appended.length >= 1, 5000), 'the reply reached the thread on its own');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(appended.map(([threadId, item]) => [threadId, item.text, item.ownRun === true]),
    [['T1', '운영방에서 어드민 느리다고 태그 왔어.', true]], 'only the reply, once, in a run of its own so the phone hears of it');
});

// 2026-11-01: the control tower moved Segno to a new conversation. Its thread came from the inventory and
// the person had not written to it, so no saved state named it and Segno's replies reached nothing.
for (const fresh of [false, true]) test(`a companion conversation no stream ever opened still gets Segno's replies, in its inventory thread${fresh ? ' (a fresh T3 home with no saved state yet: a companion just made in the app)' : ''}`, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-backfill-fresh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateDir = path.join(dir, 'state');
  if (!fresh) mkdirSync(stateDir, { recursive: true });
  const threadId = 'import:rubato-test:srv:S9';
  const session = [{ role: 'custom', customType: SESSION_MESSAGE_TYPE, display: false, content: 'wake', timestamp: at(10),
      details: { v: 1, messageId: 'wake-10', kind: 'wake', what: 'wake', from: { sessionId: 'rubato', title: 'Rubato', cwd: '' }, text: 'wake' } },
    said('깨어났어, 혼잣말.', 10),
    { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'r1', name: 'reply', arguments: { text: '쇼룸 확인 끝났어.' } }],
      timestamp: at(45), provider: 'anthropic', model: 'claude' },
    { role: 'toolResult', toolCallId: 'r1', toolName: 'reply', content: [{ type: 'text', text: 'Sent to the user.' }], isError: false, timestamp: at(45) }];
  const appended = [];
  const bridge = new RubatoPiBridge({ descriptorPath: path.join(dir, 'none.json'), instanceId: 'rubato-test', sessionStateDir: stateDir,
    backfillMs: 30,
    projectedThread: async (id) => (id === threadId ? { messages: [], checkpoints: [] } : null),
    appendSessionMessage: async (id, item) => { appended.push([id, item]); } });
  bridge.viaInventory = async (call) => call({
    list: async () => [{ sessionId: 'S9', serverId: 'srv', companion: true, companionId: 'segno', modifiedAt: at(45), touchedAt: at(45) },
      { sessionId: 'L1', serverId: 'srv', title: 'a lead', modifiedAt: at(45), touchedAt: at(45) }],
    transcript: async (id) => ({ messages: id === 'S9' ? session : [] }),
  });
  bridge.companionSession = async (id) => id === 'S9';
  // Connected, as the inventory leaves the bridge seconds after startup.
  bridge.inventoryClient = { client: { connected: true }, close: async () => {}, abandon: async () => {} };
  t.after(() => bridge.close());
  assert.ok(await until(() => appended.length >= 1));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(appended.map(([id, item]) => [id, item.text]), [[threadId, '쇼룸 확인 끝났어.']], 'only the reply, once, never the monologue');
});

/** Segno's room after its first pass: the bridge's fakes, the transcripts asked for and what was written. */
function companionRoom(t, { wholeFails = false, stateDir: kept } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-backfill-window-'));
  const stateDir = kept ?? path.join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  const threadId = 'import:rubato-test:srv:S9';
  const reply = (id, text, minute) => [
    { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id, name: 'reply', arguments: { text } }],
      timestamp: at(minute), provider: 'anthropic', model: 'claude' },
    { role: 'toolResult', toolCallId: id, toolName: 'reply', content: [{ type: 'text', text: 'Sent to the user.' }], isError: false, timestamp: at(minute) }];
  // The person's words reach the conversation a minute after the app wrote them, across the window's start.
  const session = [user('예전 얘기', 1), ...reply('r0', '예전 답', 2),
    { ...user('오늘 뭐 해?', 0), timestamp: at(20) + 30_000 }, ...reply('r1', '산책 가자', 30)];
  const room = [{ id: 'old', role: 'user', text: '예전 얘기', createdAt: new Date(at(1)).toISOString() },
    { id: 's0', role: 'user', text: '예전 답', createdAt: new Date(at(2)).toISOString() },
    { id: 'u', role: 'user', text: '오늘 뭐 해?', createdAt: new Date(at(19) + 30_000).toISOString() },
    { id: 's1', role: 'user', text: '산책 가자', createdAt: new Date(at(30)).toISOString() }];
  const appended = [];
  const asked = [];
  const wholeLimits = [];
  const bridge = new RubatoPiBridge({ descriptorPath: path.join(dir, 'none.json'), instanceId: 'rubato-test', sessionStateDir: stateDir,
    backfillMs: 30,
    projectedThread: async (id) => (id === threadId ? { messages: [...room, ...appended.map(([, item]) => ({ id: item.id, role: item.role,
      text: item.text, createdAt: item.createdAt }))], checkpoints: [] } : null),
    appendSessionMessage: async (id, item) => { appended.push([id, item]); } });
  bridge.viaInventory = async (call) => call({
    list: async () => [{ sessionId: 'S9', serverId: 'srv', companion: true, companionId: 'segno',
      modifiedAt: session.at(-1).timestamp, touchedAt: session.at(-1).timestamp }],
    // The engine reads from `since` on and says so (pi-server session-files.mjs transcript).
    transcript: async (id, options) => {
      const whole = !Number.isFinite(options?.since);
      asked.push(whole ? undefined : options);
      if (whole) wholeLimits.push(options?.maxBytes);
      if (whole && wholeFails) throw new Error('Reply of 249000000 bytes exceeds the 16777216-byte frame budget');
      const messages = (id === 'S9' ? session : []).filter((message) => !(message.timestamp < (options?.since ?? -Infinity)));
      return whole ? { sessionId: id, model: null, messages } : { sessionId: id, since: options.since, messages };
    },
  });
  bridge.companionSession = async (id) => id === 'S9';
  bridge.inventoryClient = { client: { connected: true }, close: async () => {}, abandon: async () => {} };
  // Closed before its folder goes: the room's comparison may still be being saved there.
  t.after(async () => { await bridge.close(); rmSync(dir, { recursive: true, force: true }); });
  return { session, appended, asked, reply, bridge, stateDir, wholeLimits };
}

test("after its first pass a companion's backfill reads its conversation only from just before what it already compared", async (t) => {
  const { COMPANION_WINDOW_MS } = await import('../src/backfill.mjs');
  const { session, appended, asked, reply } = companionRoom(t);
  assert.ok(await until(() => asked.length >= 1));
  assert.equal(asked[0], undefined, 'the first pass reads it whole, so an old hole is restored');
  session.push(...reply('r2', '다녀왔어', 45));
  assert.ok(await until(() => appended.length >= 1));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(asked.slice(1), [{ since: at(30) - COMPANION_WINDOW_MS }], 'once, from a margin before the newest bubble and the last pass');
  assert.deepEqual(appended.map(([, item]) => item.text), ['다녀왔어'],
    'the new reply once; the person\'s words whose copy came a minute later are not written again');
});

test("a temporary first history read failure does not skip a companion reply older than the room window", async (t) => {
  const { bridge, session, reply, appended } = companionRoom(t);
  session.splice(3, 0, ...reply('unseen', '예전 답장 복원', 5)); // room already shows through minute 30
  const transcript = bridge.transcript.bind(bridge);
  let attempts = 0;
  bridge.transcript = (...args) => {
    if (++attempts === 1) throw new Error('Session changed while reading history');
    return transcript(...args);
  };

  await bridge.backfillDetached(); // the failed pass must not advance the saved comparison
  await bridge.backfillDetached();
  await bridge.backfillDetached();
  assert.deepEqual(appended.map(([, item]) => item.text), ['예전 답장 복원']);
});

test('a companion conversation too large to come whole is read from its room\'s newest bubble on', async (t) => {
  const { COMPANION_WINDOW_MS } = await import('../src/backfill.mjs');
  const { session, appended, asked, reply, wholeLimits } = companionRoom(t, { wholeFails: true });
  session.push(...reply('r2', '다녀왔어', 45));
  assert.ok(await until(() => appended.length >= 1));
  session.push(...reply('r3', '잘 자', 50));
  assert.ok(await until(() => appended.length >= 2));
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(asked, [undefined, { since: at(30) - COMPANION_WINDOW_MS }, { since: at(45) - COMPANION_WINDOW_MS }],
    'whole once; then from the newest bubble, never whole again');
  const { COMPANION_WHOLE_MAX_BYTES } = await import('../src/bridge.mjs');
  assert.deepEqual(wholeLimits, [COMPANION_WHOLE_MAX_BYTES], 'the whole read says how large a file it can take');
  assert.deepEqual(appended.map(([, item]) => item.text), ['다녀왔어', '잘 자']);
});

test('after a restart a companion\'s first pass reads its conversation from where the last run compared it, not whole', async (t) => {
  const { COMPANION_WINDOW_MS } = await import('../src/backfill.mjs');
  const first = companionRoom(t);
  assert.ok(await until(() => first.asked.length >= 1));
  assert.equal(first.asked[0], undefined, 'a room never compared before is read whole');
  await new Promise((resolve) => setTimeout(resolve, 100));
  await first.bridge.close();
  const second = companionRoom(t, { stateDir: first.stateDir });
  assert.ok(await until(() => second.asked.length >= 1));
  assert.deepEqual(second.asked[0], { since: at(30) - COMPANION_WINDOW_MS }, 'from a margin before the saved comparison');
  assert.ok(!second.asked.includes(undefined), 'never whole');
});

test('detached polling only parses changed folds and follows replacement, removal and retry', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-backfill-bindings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bridge = new RubatoPiBridge({ instanceId: 'fixture', sessionStateDir: dir, backfillMs: 60_000 });
  t.after(() => bridge.close());
  bridge.viaInventory = async call => call({ list: async () => [] });
  let seen;
  bridge.settleLost = async (_rows, threads) => { seen = Object.fromEntries(threads); };
  const first = path.join(dir, 'T1.json'), second = path.join(dir, 'T2.json');
  const save = (file, id) => writeFileSync(file, JSON.stringify({ sessionId: 'fixture-' + id }));
  save(first, 'aa'); save(second, 'bb');
  const parse = JSON.parse;
  let reads = 0;
  t.mock.method(JSON, 'parse', (text, ...rest) => {
    if (typeof text === 'string' && text.includes('fixture-')) reads++;
    return parse(text, ...rest);
  });
  await bridge.backfillDetached();
  assert.deepEqual(seen, { T1: 'fixture-aa', T2: 'fixture-bb' });
  assert.equal(reads, 2);
  await bridge.backfillDetached();
  assert.equal(reads, 2, 'no unchanged fold is read and parsed again');

  // Same-length id, same timestamp, fresh inode, just like writeState's rename.
  const stamp = new Date('2026-01-01T12:00:00Z');
  // Directory change notifications may arrive over several I/O turns (notably FSEvents).
  const observe = async predicate => {
    const end = Date.now() + 3000;
    do {
      await bridge.backfillDetached();
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < end);
    assert.fail(`binding changes did not arrive: ${JSON.stringify(seen)}`);
  };
  const prior = reads;
  utimesSync(first, stamp, stamp);
  await observe(() => reads > prior);
  const before = reads;
  save(first + '.tmp', 'cc'); utimesSync(first + '.tmp', stamp, stamp); renameSync(first + '.tmp', first);
  rmSync(second);
  await observe(() => seen.T1 === 'fixture-cc' && !seen.T2);
  assert.deepEqual(seen, { T1: 'fixture-cc' });
  assert.equal(reads, before + 1);
  writeFileSync(first, '{bad');
  await observe(() => !seen.T1);
  assert.deepEqual(seen, {}, 'a failed read must not reuse the previous id');
  save(first, 'restored'); save(second, 'new');
  await observe(() => seen.T1 === 'fixture-restored' && !!seen.T2);
  assert.deepEqual(seen, { T1: 'fixture-restored', T2: 'fixture-new' });
});

test('5,000 unchanged bindings and inventory share one live directory, no synchronous stats or list RPCs', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rb-index-'));
  const bridge = new RubatoPiBridge({ instanceId: 'fixture', sessionStateDir: dir, backfillMs: 60_000, shows: () => true });
  t.after(async () => { await bridge.close(); rmSync(dir, { recursive: true, force: true }); });
  const sessions = Array.from({ length: 5000 }, (_, i) => ({ sessionId: `S${i}` }));
  for (const row of sessions) writeFileSync(path.join(dir, `${row.sessionId}.json`), JSON.stringify(row));
  const client = { list: t.mock.fn(async () => sessions) };
  bridge.viaInventory = async call => call(client);
  bridge.acceptDirectory(client, { serverId: 'server', revision: 5, sessions });
  await bridge.backfillDetached();
  assert.equal(bridge.backfillBindings.size, sessions.length);
  await bridge.backfillDetached(); // drain notifications already queued while the watcher opened
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const stats = t.mock.method(fs, 'statSync');
  const asyncStats = t.mock.method(fs.promises, 'stat');
  syncBuiltinESMExports();
  try {
    bridge.acceptDirectory(client, { serverId: 'server', revision: 4, sessions: [] });
    await bridge.backfillDetached();
    assert.equal((await bridge.inventory()).length, sessions.length);
    assert.equal(client.list.mock.callCount(), 0);
    assert.equal(stats.mock.calls.filter(call => String(call.arguments[0]).startsWith(dir)).length, 0);
    assert.equal(asyncStats.mock.calls.filter(call => String(call.arguments[0]).startsWith(dir)).length, 0);
    const next = { list: t.mock.fn(async () => []) };
    bridge.directorySnapshot = bridge.directorySessions = undefined;
    bridge.viaInventory = async call => call(next);
    assert.deepEqual(await bridge.inventory(), []);
    assert.deepEqual(bridge.directorySessions, []);
    bridge.acceptDirectory(next, { serverId: 'server', revision: 0, sessions: sessions.slice(0, 1) });
    assert.equal((await bridge.inventory()).length, 1);
    assert.equal(next.list.mock.callCount(), 1);
  } finally { stats.mock.restore(); asyncStats.mock.restore(); syncBuiltinESMExports(); }
});

test('importedMessages drops the superseded draft before rubato-plain-reply when a rewritten reply follows', () => {
  const bridge = new RubatoPiBridge({ instanceId: 'fixture', shows: () => true });
  const rewrite = { role: 'custom', customType: 'rubato-plain-reply', display: false, content: 'Restate...', timestamp: at(42) };
  const messages = [
    user('설명해줘', 40),
    said('`now.md` 파일을 바꿨어.', 41),
    rewrite,
    said('작업 메모 파일을 바꿨어.', 43),
  ];
  const projected = bridge.importedMessages('S1', messages, 'T1', { companion: false });
  assert.deepEqual(projected.map((m) => [m.role, m.text]), [
    ['user', '설명해줘'],
    ['assistant', '작업 메모 파일을 바꿨어.'],
  ]);
  // If the rewrite failed/aborted without producing a replacement, keep the original draft.
  const aborted = bridge.importedMessages('S1', messages.slice(0, 3), 'T1', { companion: false });
  assert.deepEqual(aborted.map((m) => [m.role, m.text]), [
    ['user', '설명해줘'],
    ['assistant', '`now.md` 파일을 바꿨어.'],
  ]);
});
