import test from 'node:test';
import assert from 'node:assert/strict';
import { RubatoRpcConnection } from '../src/rpc-connection.mjs';
import { RESTART_NOTICE, runOpener } from '../src/events.mjs';
import { SCHEDULED_AGY_EFFORTS } from '../../pi-server/src/scheduled-agy.mjs';

/** An engine attachment: commands answer from `answers`, state goes to the subscriber. */
function fakeClient(answers = {}) {
  const client = { client: { connected: true }, commands: [], replies: [], attached: [], listener: null,
    async attach(id) { client.attached.push(id); },
    async detach() { client.attached.push('detach'); },
    async subscribeSession(listener) { client.listener = listener; return async () => { client.listener = null; }; },
    async command(command) {
      client.commands.push(command);
      const answer = answers[command.type];
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? answer(command) : answer;
    },
    async reply(response) { client.replies.push(response); },
    async close() {},
  };
  return client;
}
function connection(client, bridge = {}, options = {}) {
  const records = [];
  const closed = [];
  const conn = new RubatoRpcConnection({ claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(),
    viaInventory: async (call) => call({ create: async () => ({ sessionId: 'created-1' }) }), ...bridge },
  { threadId: 't1', cwd: '/work', onRecord: (record) => records.push(record), onClosed: (error) => closed.push(error),
    awaitTimings: { pollMs: 5, graceMs: 5 }, ...options });
  conn.client = client;
  return { conn, records, closed };
}

test('all custom messages stay hidden from upstream T3 while session messages still use their dedicated bubble', async () => {
  const sessionMsg = {
    role: 'custom',
    customType: 'rubato-session-message',
    display: true,
    content: '<session_message from="Roo" session="s-roo">\nYou are a lead...\nActual brief\n</session_message>',
    details: { v: 1, messageId: 'm-1', kind: 'create', text: 'Actual brief', from: { sessionId: 's-roo', title: 'Roo' } },
    timestamp: 1000,
  };
  const hidden = [
    sessionMsg,
    { role: 'custom', customType: 'loop-guard:notice', display: true },
    { role: 'custom', customType: 'loop-guard:notice', display: false },
    { role: 'custom', customType: 'loop-guard:escalation', display: true, content: 'already sent via ui.notify' },
    { role: 'custom', customType: 'rubato-context-continue', display: true, content: 'internal' },
    { role: 'custom', customType: 'senpi-task:team-message', display: false, content: '<peer_message from="lead">hi</peer_message>' },
    { role: 'custom', customType: 'senpi-terminal:notification', display: false, content: 'done' },
    { role: 'custom', customType: 'future-extension:unknown', display: true, content: 'must not leak' },
  ];
  const shown = [{ role: 'user', content: 'start' }];
  const messages = [...hidden, ...shown];
  const appended = [];
  const { conn, records } = connection(fakeClient({ get_messages: { messages } }), {
    appendSessionMessage: async (_threadId, item) => { appended.push(item); },
  });
  await conn.attach('s1');
  for (const message of messages) {
    for (const type of ['message_start', 'message_end']) conn.deliver({ type, message });
  }
  await conn.inbound;
  assert.equal(appended.length, 1, 'session message still arrives once through its dedicated bubble');
  assert.equal(appended[0].text, 'Actual brief');
  assert.deepEqual(records.map(record => record.message), shown.flatMap(message => [message, message]));
  assert.deepEqual((await conn.request({ type: 'get_messages' })).messages, shown);
  conn.companion = true;
  assert.deepEqual((await conn.request({ type: 'get_messages' })).messages, [shown[0]]);
  await conn.close();
});

test('ordinary and companion prompts retain the app original separately from provider text', async () => {
  for (const companion of [true, false]) {
    const client = fakeClient();
    const { conn } = connection(client);
    await conn.attach('s1');
    conn.companion = companion;
    const prompt = { type: 'prompt', message: 'edited for the provider', streamingBehavior: 'steer' };
    const original = ' 앞뒤 공백도 그대로.\n두 줄째. ';
    await conn.command({ ...prompt, rubatoAppText: original });
    assert.deepEqual(client.commands.at(-1), { ...prompt, rubatoOrigin: 'person', rubatoAppText: original });
    await conn.close();
  }
});

test('a close tells T3 the attachment is gone even when the engine never finishes tearing it down', async () => {
  const client = fakeClient();
  const { conn, closed } = connection(client, {}, { closeTimings: { teardownMs: 20 } });
  await conn.attach('s1');
  // Seen in Segno's room: the unsubscribe waited on the engine with no deadline, T3 never heard
  // the close, and the runtime Stop had closed refused every turn while it still read "ready".
  conn.unsubscribe = () => new Promise(() => {});
  const started = Date.now();
  await conn.close();
  assert.equal(closed.length, 1);
  assert.ok(Date.now() - started < 1_000);
  // A teardown that finishes in time still runs in full before the close is told.
  const quick = fakeClient();
  const done = connection(quick, {}, { closeTimings: { teardownMs: 1_000 } });
  await done.conn.attach('s2');
  await done.conn.close();
  assert.deepEqual(quick.attached, ['s2', 'detach']);
  assert.equal(done.closed.length, 1);
});

test('events before the attach are history; later ones arrive once, in order', async () => {
  const client = fakeClient();
  const { conn, records } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  assert.deepEqual(client.attached, ['s1']);
  client.listener({ runtimeId: 'r1', sequence: 2, status: 'idle', events: [{ sequence: 1, event: { type: 'old' } }, { sequence: 2, event: { type: 'old' } }] });
  client.listener({ runtimeId: 'r1', sequence: 4, status: 'running', events: [{ sequence: 2, event: { type: 'old' } }, { sequence: 3, event: { type: 'agent_start' } }, { sequence: 4, event: { type: 'message_start' } }] });
  client.listener({ runtimeId: 'r1', sequence: 4, status: 'running', events: [{ sequence: 4, event: { type: 'message_start' } }] });
  await conn.inbound;
  assert.deepEqual(records.map((record) => record.type), ['agent_start', 'message_start']);
});

test('a reloaded runtime starts its sequence over', async () => {
  const client = fakeClient();
  const { conn, records } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 9, status: 'idle', events: [] });
  client.listener({ runtimeId: 'r2', sequence: 2, status: 'running', events: [{ sequence: 1, event: { type: 'agent_start' } },
    { sequence: 2, event: { type: 'message_start', message: { role: 'user', content: 'hi', timestamp: 1 } } }] });
  await conn.inbound;
  assert.deepEqual(records.map((record) => record.type), ['agent_start', 'message_start']);
});

test('new_session creates through the engine and the native id is the session id', async () => {
  const client = fakeClient({ get_state: { sessionId: 'created-1', sessionFile: '/sessions/x_created-1.jsonl', isStreaming: false } });
  const prompt = { label: 'p', text: 'You are p' };
  let createdWith;
  const { conn } = connection(client, { pendingPrompts: new Map([['t1', prompt]]),
    viaInventory: async (call) => call({ create: async (options) => { createdWith = options; return { sessionId: 'created-1' }; } }) });
  assert.deepEqual(await conn.request({ type: 'new_session' }), { cancelled: false });
  assert.deepEqual(createdWith, { cwd: '/work', systemPrompt: prompt });
  assert.deepEqual(client.attached, ['created-1']);
  const state = await conn.request({ type: 'get_state', id: 'x' });
  assert.equal(state.sessionFile, 'created-1');
  assert.equal(state.rubatoSessionFile, '/sessions/x_created-1.jsonl');
  assert.ok(client.commands.every((command) => command.type === 'get_state' && command.id === undefined));
});

test('the session get_state names is the one switch_session attaches, also from a cwd-joined native id', async () => {
  const client = fakeClient({ get_state: { sessionId: 'created-1', sessionFile: '/sessions/x_created-1.jsonl' } });
  const { conn } = connection(client);
  await conn.request({ type: 'new_session' });
  const { sessionFile } = await conn.request({ type: 'get_state' });
  await conn.close();
  for (const sessionPath of [sessionFile, `/work/${sessionFile}`, `C:\\work\\${sessionFile}`]) {
    const next = fakeClient();
    const reopened = connection(next);
    await reopened.conn.request({ type: 'switch_session', sessionPath });
    assert.deepEqual(next.attached, ['created-1'], sessionPath);
    await reopened.conn.close();
  }
});

test('send answers on the event stream as an id-less response', async () => {
  const client = fakeClient({ prompt: { disposition: 'started' }, steer: new Error('Interrupt the current turn') });
  const { conn, records } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  conn.send({ type: 'prompt', message: 'hi', streamingBehavior: 'steer' });
  conn.send({ type: 'steer', message: 'more' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(records, [
    { type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } },
    { type: 'response', command: 'steer', success: false, error: 'Interrupt the current turn' },
  ]);
});

test('a dialog answer goes to the engine reply, not a command', async () => {
  const client = fakeClient();
  const { conn } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  conn.send({ type: 'extension_ui_response', id: 'q1', confirmed: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(client.replies, [{ id: 'q1', confirmed: true }]);
  assert.equal(client.commands.some((command) => command.type === 'extension_ui_response'), false);
});

test('an unloaded session closes the stream with a reason', async () => {
  const client = fakeClient();
  const { conn, closed } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'unloaded', events: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed.length, 1);
  assert.match(closed[0].message, /was unloaded/);
});

// The adapter's first registration sends get_state before any lifecycle command: a
// `pi --mode rpc` process starts inside a fresh session (provider-pi adapter registerThread).
test('the first command with nothing attached opens a new session', async () => {
  const client = fakeClient({ get_state: { sessionId: 'created-1', sessionFile: '/s/created-1.jsonl' } });
  const { conn } = connection(client);
  const state = await conn.request({ type: 'get_state' });
  assert.equal(state.sessionFile, 'created-1');
  assert.deepEqual(client.attached, ['created-1']);
});

test('a thread that already ran in a session reattaches to it instead of starting over', async () => {
  const client = fakeClient({ get_state: { sessionId: 'old-1', sessionFile: '/s/old-1.jsonl' } });
  let created = 0;
  const { conn } = connection(client, { descriptor: { serverId: 'engine-a' },
    boundSession: async (threadId) => (threadId === 't1' ? { sessionId: 'old-1', serverId: 'engine-a' } : null),
    viaInventory: async (call) => call({ create: async () => { created += 1; return { sessionId: 'created-1' }; } }) });
  assert.equal((await conn.request({ type: 'get_state' })).sessionFile, 'old-1');
  assert.deepEqual(client.attached, ['old-1']);
  assert.equal(created, 0);
  // A later registration on the same connection keeps the thread's conversation: a fresh one
  // would be a stand-in holding only a summary.
  assert.deepEqual(await conn.request({ type: 'new_session' }), { cancelled: false });
  assert.deepEqual(client.attached, ['old-1']);
  assert.equal(created, 0);
  assert.equal((await conn.request({ type: 'get_state' })).sessionFile, 'old-1');
});

test('a binding from another engine profile is not followed', async () => {
  const client = fakeClient({ get_state: { sessionId: 'created-1' } });
  const { conn } = connection(client, { descriptor: { serverId: 'engine-b' },
    boundSession: async () => ({ sessionId: 'old-1', serverId: 'engine-a' }) });
  await conn.request({ type: 'get_state' });
  assert.deepEqual(client.attached, ['created-1']);
});

test('a reattached session is recorded; one the engine lost falls back to a new session', async () => {
  const resumed = new Set();
  const client = fakeClient({ get_state: { sessionId: 'x' } });
  const attach = client.attach;
  client.attach = async (id) => { if (id === 'gone-1') throw new Error('Unknown session'); return attach(id); };
  const kept = connection(client, { resumedSessions: resumed, boundSession: async () => ({ sessionId: 'old-1', serverId: null }) });
  await kept.conn.request({ type: 'get_state' });
  assert.deepEqual([...resumed], ['old-1']);
  const lost = connection(fakeClient({ get_state: { sessionId: 'x' } }), { resumedSessions: resumed,
    boundSession: async () => ({ sessionId: 'gone-1', serverId: null }) });
  lost.conn.client.attach = client.attach;
  await lost.conn.request({ type: 'get_state' });
  assert.deepEqual([...resumed], ['old-1']);
  assert.deepEqual(client.attached, ['old-1', 'created-1']);
});

const settle = (conn, client, sequence, event) => {
  client.listener({ runtimeId: 'r1', sequence, status: 'idle', events: [{ sequence, event }] });
  return conn.inbound;
};
const until = async (predicate, ms = 1000) => {
  const end = Date.now() + ms;
  while (!predicate()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((resolve) => setTimeout(resolve, 2)); }
};
async function attached(answers, bridge) {
  const client = fakeClient(answers);
  const made = connection(client, bridge);
  await made.conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  return { client, ...made };
}

test('a peer lead reports only the answer after its child, delivery and goal wakes', async (t) => {
  let pending = { active: 1 };
  const { client, conn, records } = await attached({
    get_awaited_wakes: { items: [] },
    get_pending_work: () => pending,
  }, { isPeerDelegation: async (id) => id === 't1' });
  t.after(() => conn.close());
  const send = (event) => settle(conn, client, conn.sequence + 1, event);
  const reply = (content) => send({ type: 'message_end', message: { role: 'assistant', content, stopReason: 'stop' } });
  const finishes = () => records.filter(record => record.type === 'agent_settled');
  await send({ type: 'agent_start' });
  await reply('조사가 끝나면 정리해서 넘길게.');
  await send({ type: 'agent_settled' });
  assert.equal(finishes().length, 0);
  pending = { taskStatusUnknown: true, active: 0 };
  await conn.checkHold(conn.hold);
  assert.equal(conn.hold.emptySince, undefined, 'a failed child probe is not a completion');
  pending = { active: 0, undelivered: 1 };
  await conn.checkHold(conn.hold);
  assert.equal(conn.hold.emptySince, undefined, 'terminal child still owes its notification');
  pending = { active: 0, undelivered: 0 };
  await conn.checkHold(conn.hold);
  await send({ type: 'agent_start' });
  await reply('검증 중이야.');
  pending = { goal: 1 };
  await send({ type: 'agent_settled' });
  assert.equal(finishes().length, 0);
  await send({ type: 'agent_start' });
  pending = { active: 0, undelivered: 0, goal: 0, watching: 1, runningBackgrounds: 1, warming: 1, streamBlocking: 2 };
  await reply('최종 조사 결과');
  await send({ type: 'agent_settled' });
  assert.equal(finishes().length, 1);
  assert.equal(records.findLast(record => record.type === 'message_end').message.content, '최종 조사 결과');
  assert.equal(records.at(-1).type, 'agent_settled');
});

test('peer wait does not swallow a failure, goal block or Stop, or hold non-peer turns', async (t) => {
  for (const kind of ['failure', 'blocked', 'stop', 'local', 'companion']) {
    const { client, conn, records } = await attached({
      get_pending_work: { active: 1 },
      get_awaited_wakes: { items: [] },
      abort: {}, get_state: { isStreaming: false, pendingMessageCount: 0 },
    }, { isPeerDelegation: async () => kind !== 'local', companionSession: async () => kind === 'companion' });
    t.after(() => conn.close());
    if (kind === 'companion') {
      conn.asked = true;
      await settle(conn, client, 1, { type: 'agent_start' });
      conn.turnReplied = true;
    }
    if (kind === 'failure') await settle(conn, client, 1, { type: 'message_end', message: { role: 'assistant', stopReason: 'error' } });
    if (kind === 'blocked') await settle(conn, client, 1, { type: 'tool_execution_end', toolName: 'update_goal', result: { details: { goal: { status: 'blocked' } } } });
    await settle(conn, client, 2, { type: 'agent_settled' });
    if (kind === 'stop') {
      assert.ok(conn.hold);
      await conn.request({ type: 'abort' });
      assert.equal(records.at(-1).aborted, true);
    }
    assert.equal(records.at(-1)?.type, 'agent_settled', kind);
  }
});

// decisions/t3-turn-held-on-awaited-wake.md
test('a settle while a wake is awaited is held behind a wait row; the wake continues the turn', async () => {
  let waits = [{ id: 'bash_3', description: 'the unittest run' }];
  const { client, conn, records } = await attached({ get_awaited_wakes: () => ({ items: waits }) });
  await settle(conn, client, 1, { type: 'agent_settled' });
  assert.deepEqual(records.map((record) => record.type), ['tool_execution_start', 'tool_execution_update']);
  assert.equal(records[0].toolName, 'Waiting on background work');
  assert.match(records[1].partialResult.content[0].text, /Waiting on the unittest run/);
  waits = [];
  await settle(conn, client, 2, { type: 'agent_start' });
  assert.deepEqual(records.slice(2).map((record) => [record.type, record.isError ?? null]), [['tool_execution_end', false], ['agent_start', null]]);
  assert.equal(records.some((record) => record.type === 'agent_settled'), false);
});

test('a follow-up can steer the held turn without stopping its background work', async () => {
  const waits = [{ id: 'bash_1', description: 'the build' }];
  const { client, conn, records } = await attached({
    get_awaited_wakes: () => ({ items: waits }),
    prompt: { disposition: 'started' },
  });
  await settle(conn, client, 1, { type: 'agent_settled' });
  const followUp = { type: 'prompt', message: 'check the logs too', streamingBehavior: 'steer' };
  assert.deepEqual(await conn.request(followUp), { disposition: 'started' });
  await settle(conn, client, 2, { type: 'agent_start' });
  assert.deepEqual(client.commands.filter(({ type }) => type === 'prompt'), [followUp]);
  assert.equal(client.commands.some(({ type }) => type === 'abort' || type === 'clear_queue'), false);
  assert.deepEqual(records.map(({ type }) => type),
    ['tool_execution_start', 'tool_execution_update', 'tool_execution_end', 'agent_start']);
  // The resumed reply can wait on the same background work again.
  await settle(conn, client, 3, { type: 'agent_settled' });
  assert.equal(records.at(-1).type, 'tool_execution_update');
  await conn.close();
});

test('a wait that ends without a wake lets the held settle through after the grace', async () => {
  let waits = [{ id: 'monitor_1' }];
  const { client, conn, records } = await attached({ get_awaited_wakes: () => ({ items: waits }) });
  await settle(conn, client, 1, { type: 'agent_settled' });
  waits = [];
  await until(() => records.some((record) => record.type === 'agent_settled'));
  assert.deepEqual(records.map((record) => record.type),
    ['tool_execution_start', 'tool_execution_update', 'tool_execution_end', 'agent_settled']);
});

test('nothing awaited, the settle passes at once', async () => {
  const { client, conn, records } = await attached({ get_awaited_wakes: () => ({ items: [] }) });
  await settle(conn, client, 1, { type: 'agent_settled' });
  assert.deepEqual(records.map((record) => record.type), ['agent_settled']);
});

test('Stop during a held wait ends the turn as interrupted', async () => {
  const { client, conn, records } = await attached({ get_awaited_wakes: () => ({ items: [{ id: 'bash_1', description: 'the build' }] }),
    abort: {}, get_state: { isStreaming: false, pendingMessageCount: 0 } });
  await settle(conn, client, 1, { type: 'agent_settled' });
  await conn.request({ type: 'abort' });
  const tail = records.slice(-2);
  assert.equal(tail[0].type, 'tool_execution_end');
  assert.equal(tail[0].isError, true);
  assert.deepEqual(tail[1], { type: 'agent_settled', aborted: true });
});

// decisions/t3-queued-message-vs-steer.md
test('a steer Pi never read comes back as a warning before the stopped turn settles', async () => {
  const { client, conn, records } = await attached({
    abort: {},
    get_state: { isStreaming: false, pendingMessageCount: 1, requestTimeline: { pendingInputs: [{ delivery: 'steer' }] } },
    clear_queue: { steering: ['also check the logs'], followUp: [] },
  });
  const stopping = conn.request({ type: 'abort' });
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'idle', events: [{ sequence: 1, event: { type: 'agent_settled', aborted: true } }] });
  await stopping;
  await conn.inbound;
  assert.deepEqual(records.map((record) => record.type), ['extension_ui_request', 'agent_settled']);
  assert.equal(records[0].method, 'notify');
  assert.match(records[0].message, /1 message never reached the model[\s\S]*1\. also check the logs/);
  assert.ok(client.commands.some((command) => command.type === 'clear_queue'));
});

import { activeBranch, replyBefore, stepBatch } from '../src/rpc-connection.mjs';
import { messageFingerprint } from '../../pi-runtime/features/conversation-rewind/rewind.mjs';
import { outlineEntry } from '../../pi-server/src/session-worker.mjs';
// Root → leaf: u1 a1 u2 a2 (a dropped side branch hangs off a1).
const tree = { leafId: 'a2', entries: [
  { id: 'u1', parentId: null, type: 'message', message: { role: 'user', timestamp: 1 } },
  { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', timestamp: 2, model: 'm' } },
  { id: 'x1', parentId: 'a1', type: 'message', message: { role: 'user', timestamp: 3 } },
  { id: 'u2', parentId: 'a1', type: 'message', message: { role: 'user', timestamp: 4 } },
  { id: 'a2', parentId: 'u2', type: 'message', message: { role: 'assistant', timestamp: 5, model: 'm' } },
] };

test('the cut T3 names by its first dropped entry is the reply before it, on the live branch', () => {
  const branch = activeBranch(tree);
  assert.deepEqual(branch.map((entry) => entry.id), ['u1', 'a1', 'u2', 'a2']);
  assert.equal(replyBefore(branch, 'u2'), messageFingerprint(tree.entries[1].message));
  assert.equal(replyBefore(branch, 'u1'), null);
  assert.throws(() => replyBefore(branch, 'x1'), /not on this conversation's current branch/);
});

test('the engine\'s outline of a long session still names the rollback cut and the step batch', () => {
  const instructions = [{ type: 'thinking', thinking: 'x'.repeat(4096) }];
  const full = { leafId: tree.leafId, entries: tree.entries.map((entry) => entry.message?.role === 'assistant'
    ? { ...entry, message: { ...entry.message, content: [...instructions,
      { type: 'toolCall', id: `${entry.id}-call`, name: 'bash', arguments: { command: 'y'.repeat(4096) } }] } }
    : { ...entry }) };
  const outlined = { leafId: full.leafId, entries: full.entries.map(outlineEntry) };
  assert.equal(replyBefore(activeBranch(outlined), 'u2'), replyBefore(activeBranch(full), 'u2'));
  assert.deepEqual(stepBatch(activeBranch(outlined), 'a2-call'), ['a2-call']);
  assert.ok(JSON.stringify(outlined).length < JSON.stringify(full).length / 4);
});

test('a rollback rewinds the attached session in place instead of forking it', async () => {
  const { client, conn } = await attached({ get_entries: tree, rewind: {} });
  assert.deepEqual(await conn.request({ type: 'fork', entryId: 'u2' }), { cancelled: false });
  assert.deepEqual(client.commands.at(-1), { type: 'rewind', keep: [messageFingerprint(tree.entries[1].message)], skip: 0 });
  await conn.request({ type: 'fork', entryId: 'u1' });
  assert.deepEqual(client.commands.at(-1), { type: 'rewind', keep: [], skip: 0 });
  assert.equal(client.commands.some((command) => command.type === 'fork'), false);
});

test('the session name Rubato gives a conversation becomes the thread title', async () => {
  const titles = [];
  const client = fakeClient({ get_state: { sessionName: 'Port the work log' } });
  const { conn } = connection(client, { sessionTitle: async (threadId, title) => { titles.push([threadId, title]); } });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  await new Promise((resolve) => setImmediate(resolve));
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'idle', events: [{ sequence: 1, event: { type: 'session_info_changed', name: ' Renamed by topic ' } }] });
  await conn.inbound;
  assert.deepEqual(titles, [['t1', 'Port the work log'], ['t1', 'Renamed by topic']]);
});

test('the agent\'s own record keeping does not reach T3 as work', async () => {
  const { client, conn, records } = await attached({});
  client.listener({ runtimeId: 'r1', sequence: 2, status: 'running', events: [
    { sequence: 1, event: { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'notes_write_file', args: { path: 'now.md' } } },
    { sequence: 2, event: { type: 'tool_execution_start', toolCallId: 'c2', toolName: 'bash', args: { command: 'ls' } } },
  ] });
  await conn.inbound;
  assert.deepEqual(records.map((record) => record.toolCallId), ['c2']);
});

test('the continue words are Pi\'s continue only when the continue route marked the thread', async () => {
  const stepContinues = new Set();
  const { client, conn } = await attached({ prompt: { disposition: 'started' }, continue: {} });
  conn.bridge.stepContinues = stepContinues;
  const { STEP_CONTINUE_TEXT } = await import('../src/rpc-connection.mjs');
  await conn.request({ type: 'prompt', message: STEP_CONTINUE_TEXT });
  assert.deepEqual(client.commands.at(-1), { type: 'prompt', message: STEP_CONTINUE_TEXT });
  stepContinues.add('t1');
  await conn.request({ type: 'prompt', message: STEP_CONTINUE_TEXT });
  assert.deepEqual(client.commands.at(-1), { type: 'continue', resume: true });
  assert.equal(stepContinues.has('t1'), false);
});

test('any other prompt or a new conversation drops the continue mark', async () => {
  const stepContinues = new Set(['t1']);
  const { client, conn } = await attached({ prompt: { disposition: 'started' }, continue: {} });
  conn.bridge.stepContinues = stepContinues;
  const { STEP_CONTINUE_TEXT } = await import('../src/rpc-connection.mjs');
  await conn.request({ type: 'prompt', message: 'something else' });
  await conn.request({ type: 'prompt', message: STEP_CONTINUE_TEXT });
  assert.deepEqual(client.commands.at(-1), { type: 'prompt', message: STEP_CONTINUE_TEXT });
  stepContinues.add('t1');
  await conn.request({ type: 'new_session' });
  assert.equal(stepContinues.has('t1'), false);
});

test('reattaching the thread\'s session keeps a Continue on its way', async () => {
  const stepContinues = new Set(['t1']);
  const { client, conn } = await attached({ prompt: { disposition: 'started' }, continue: {} });
  conn.bridge.stepContinues = stepContinues;
  const { STEP_CONTINUE_TEXT } = await import('../src/rpc-connection.mjs');
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  await conn.request({ type: 'prompt', message: STEP_CONTINUE_TEXT });
  assert.deepEqual(client.commands.at(-1), { type: 'continue', resume: true });
});

test('a marked Continue whose session has nothing left to resume settles cleanly instead of hanging', async () => {
  const stepContinues = new Set(['t1']);
  const { client, conn, records } = await attached({ continue: { continued: false }, get_messages: { messages: [] } });
  conn.bridge.stepContinues = stepContinues;
  const { STEP_CONTINUE_TEXT } = await import('../src/rpc-connection.mjs');
  await conn.request({ type: 'prompt', message: STEP_CONTINUE_TEXT });
  await conn.inbound;
  assert.ok(client.commands.some((command) => command.type === 'continue' && command.resume === true));
  const types = records.map((record) => record.type);
  assert.ok(types.includes('agent_start'), `expected agent_start in ${JSON.stringify(types)}`);
  assert.ok(types.includes('agent_settled'), `expected agent_settled in ${JSON.stringify(types)}`);
});

test('reattaching to a session restores its agents and speed from the records the engine still holds', async () => {
  const { SessionStateFold } = await import('../src/session-state.mjs');
  const folds = new Map();
  const stateFor = (threadId, sessionId) => { if (!folds.has(threadId)) folds.set(threadId, new SessionStateFold({ threadId, sessionId })); return folds.get(threadId); };
  const client = fakeClient();
  const { conn } = connection(client, { stateFor });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 2, status: 'idle', events: [
    { sequence: 1, event: { type: 'extension_event', name: 'rubato.task.updated', data: { tasks: [{ task_id: 'st_a', status: 'completed', final_response: 'done' }] } } },
    { sequence: 2, event: { type: 'extension_event', name: 'rubato.speed.updated', data: { speed: 73 } } },
  ] });
  await conn.inbound;
  const state = folds.get('t1').snapshot();
  assert.equal(state.speedIndex, 73);
  assert.equal(state.agents[0].result, 'done');
});

test('the picker\'s reasoning effort and Fast reach Pi; an unchanged choice sends nothing again', async () => {
  const { client, conn } = await attached({ set_thinking_level: {}, get_service_tier: { supported: true, active: false }, prompt: { disposition: 'handled' } });
  const options = [{ id: 'reasoningEffort', value: 'high' }, { id: 'fastMode', value: true }];
  await conn.request({ type: 'rubato_selection', options });
  const sent = () => client.commands.filter((command) => !['get_service_tier', 'get_state', 'get_cache_warming', 'get_session_auto_compact'].includes(command.type));
  assert.deepEqual(sent(), [{ type: 'set_thinking_level', level: 'high' }, { type: 'prompt', message: '/fast on' }]);
  client.commands.length = 0;
  await conn.request({ type: 'rubato_selection', options: [{ id: 'reasoningEffort', value: 'high' }] });
  assert.deepEqual(sent(), []);
});

// 2026-11-30 05:51: a Neon lead Segno opened (engine-hosted Antigravity route) carries the route's
// effort as `thought_level`; the adapter's `rubato_selection` failed every turn with
// "Unsupported Pi option: thought_level". The route keeps its effort; Pi gets no thinking change.
test('a thread on an engine-hosted Antigravity route sends its route effort without failing or touching Pi', async () => {
  const route = { get_state: { model: { provider: 'agy', id: 'sub/gemini-4-neon' }, thinkingLevel: 'off' },
    set_thinking_level: new Error('a route has no Pi thinking level') };
  const sent = (client) => client.commands.filter((command) => !['get_state', 'get_service_tier', 'get_cache_warming', 'get_session_auto_compact'].includes(command.type));
  for (const effort of SCHEDULED_AGY_EFFORTS) {
    const options = [{ id: 'thought_level', value: effort }];
    // The record names the model the adapter just selected.
    const named = await attached(route);
    named.conn.send({ type: 'rubato_selection', model: 'agy/sub/gemini-4-neon', options });
    await until(() => named.records.some((record) => record.command === 'rubato_selection'));
    assert.deepEqual(named.records.filter((record) => record.command === 'rubato_selection'),
      [{ type: 'response', command: 'rubato_selection', success: true, data: {} }], effort);
    assert.deepEqual(sent(named.client), [], effort);
    // A record without the model reads it from the session.
    const unnamed = await attached(route);
    assert.deepEqual(await unnamed.conn.request({ type: 'rubato_selection', options }), {}, effort);
    assert.deepEqual(sent(unnamed.client), [], effort);
  }
  const options = [{ id: 'thought_level', value: 'medium' }];
  // Any other model still refuses the option, as before.
  const plain = await attached({ get_state: { model: { provider: 'anthropic', id: 'claude-opus-5-5' } } });
  await assert.rejects(plain.conn.request({ type: 'rubato_selection', model: 'anthropic/claude-opus-5-5', options }),
    /Unsupported Pi option: thought_level/);
});

test('compact is Rubato\'s own /compact when the engine has it, upstream compact otherwise', async () => {
  const { client, conn } = await attached({
    get_commands: { commands: [{ name: 'compact', source: 'extension' }] }, prompt: { disposition: 'handled' } });
  await conn.request({ type: 'compact', customInstructions: 'keep the plan' });
  assert.deepEqual(client.commands.at(-1), { type: 'prompt', message: '/compact keep the plan' });
  assert.equal(client.commands.some((command) => command.type === 'compact'), false);
  const plain = await attached({ get_commands: { commands: [] }, compact: {} });
  await plain.conn.request({ type: 'compact' });
  assert.deepEqual(plain.client.commands.at(-1), { type: 'compact' });
});

test('a typed /rewind sends Pi nothing: T3 checks the count, then reverts the turns', async () => {
  const calls = [];
  const client = fakeClient({ prompt: { disposition: 'started' } });
  const { conn } = connection(client, {
    checkRewind: async (threadId, turns) => { calls.push(['check', threadId, turns]); if (turns > 2) throw new Error('This conversation has only 2 turns to rewind'); },
    rewindConversation: async (threadId, request) => { calls.push(['rewind', threadId, request.turns]); },
  });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  assert.deepEqual(await conn.request({ type: 'prompt', message: '/rewind 2' }), { disposition: 'handled' });
  await assert.rejects(conn.request({ type: 'prompt', message: '/rewind 3' }), /only 2 turns/);
  await assert.rejects(conn.request({ type: 'steer', message: '/rewind' }), /Interrupt the current turn/);
  assert.deepEqual(calls, [['check', 't1', 2], ['rewind', 't1', 2], ['check', 't1', 3]]);
  assert.equal(client.commands.some((command) => command.type === 'prompt' || command.type === 'steer'), false);
});

test('/name names the session and the thread; /reload reloads, neither is a prompt', async () => {
  const titles = [];
  const client = fakeClient({ set_session_name: {}, reload: {} });
  const { conn } = connection(client, { sessionTitle: async (threadId, title) => { titles.push([threadId, title]); } });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  await conn.request({ type: 'prompt', message: '/name Port review' });
  await conn.request({ type: 'prompt', message: '/reload' });
  assert.deepEqual(client.commands.filter((command) => !['get_state', 'get_cache_warming', 'get_session_auto_compact'].includes(command.type)),
    [{ type: 'set_session_name', name: 'Port review' }, { type: 'reload' }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(titles, [['t1', 'Port review']]);
});

test('a message another conversation sent reaches the thread once, from the attach history or live', async () => {
  const { SESSION_MESSAGE_TYPE } = await import('../src/events.mjs');
  const written = [];
  const client = fakeClient();
  const { conn } = connection(client, { appendSessionMessage: async (threadId, item) => { written.push([threadId, item]); } });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  const sent = (messageId, text) => ({ type: 'message_end', message: { role: 'custom', customType: SESSION_MESSAGE_TYPE, display: true,
    timestamp: 5, content: text, details: { messageId, text, kind: 'message', from: { sessionId: 'sender', title: 'Planner' } } } });
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'idle', events: [{ sequence: 1, event: sent('m1', 'from history') }] });
  client.listener({ runtimeId: 'r1', sequence: 3, status: 'running', events: [
    { sequence: 2, event: sent('m1', 'from history') }, { sequence: 3, event: sent('m2', 'live one') }] });
  await conn.inbound;
  assert.deepEqual(written.map(([threadId, item]) => [threadId, item.text, item.role]), [['t1', 'from history', 'user'], ['t1', 'live one', 'user']]);
  assert.equal(written[1][1].context.records[0].payload.from.sessionId, 'sender');
});

// pi-server drain.mjs: the engine says `restarting`, lets running tool calls finish, closes; the
// next engine continues the run and this stream carries the same turn across.
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
const restartTimings = { reconnectMs: 1000, retryMs: 5, resumeGraceMs: 30 };
async function runningStream(answers = {}) {
  const client = fakeClient(answers);
  const harness = connection(client, {}, { restartTimings });
  await harness.conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  // A turn the person started: the run's first input is their message.
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'running', events: [{ sequence: 1, event: { type: 'agent_start' } },
    { sequence: 1.5, event: { type: 'message_start', message: { role: 'user', content: 'go', timestamp: 1 } } }] });
  await harness.conn.inbound;
  return { client, ...harness };
}

test('a restart keeps the turn open and carries it to the next engine', async () => {
  const { client, conn, records, closed } = await runningStream();
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'running', restarting: true, events: [] });
  await conn.inbound;
  const row = records.find((record) => record.type === 'tool_execution_start' && record.toolName === 'Restarting Rubato');
  assert.ok(row, 'the turn says Rubato is restarting');
  // A message sent now waits for the next engine instead of reaching the closing one.
  conn.send({ type: 'prompt', message: 'later', streamingBehavior: 'steer' });
  await pause();
  assert.equal(client.commands.some((command) => command.type === 'prompt'), false);

  const next = fakeClient({ prompt: { disposition: 'started' } });
  conn.connectClient = async () => next;
  client.client.connected = false;
  await conn.reconnect();
  assert.deepEqual(next.attached, ['s1']);
  // The next engine continued the run: everything its new runtime published is this turn.
  next.listener({ runtimeId: 'r2', sequence: 2, status: 'running', events: [
    { sequence: 1, event: { type: 'agent_start' } }, { sequence: 2, event: { type: 'message_start' } }] });
  await pause();
  await conn.inbound;
  const types = records.map((record) => record.type);
  const end = records.findIndex((record) => record.type === 'tool_execution_end' && record.toolCallId === row.toolCallId);
  assert.ok(end > 0, 'the restart row closes');
  assert.match(records[end].result.content[0].text, /continues/);
  // The row closes, then the continued run arrives in the same turn.
  assert.deepEqual(types.slice(end).filter((type) => type !== 'response'), ['tool_execution_end', 'agent_start', 'message_start']);
  assert.ok(next.commands.some((command) => command.type === 'prompt' && command.message === 'later'), 'the waiting message went to the next engine');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(closed, []);
});

test('a run the next engine did not continue ends the turn with a reason', async () => {
  const { client, conn, closed } = await runningStream();
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'running', restarting: true, events: [] });
  const next = fakeClient({ get_state: { isStreaming: false, isCompacting: false, pendingMessageCount: 0 } });
  conn.connectClient = async () => next;
  await conn.reconnect();
  next.listener({ runtimeId: 'r2', sequence: 0, status: 'idle', events: [] });
  await new Promise((resolve) => setTimeout(resolve, 80));
  await conn.inbound;
  assert.equal(closed.length, 1);
  assert.match(closed[0].message, /did not pick up this reply/);
});

test('a turn that ends during the drain closes its row and is not waited on', async () => {
  const { client, conn, records, closed } = await runningStream();
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'running', restarting: true, events: [] });
  client.listener({ runtimeId: 'r1', sequence: 2, status: 'idle', restarting: true, events: [{ sequence: 2, event: { type: 'agent_settled' } }] });
  await conn.inbound;
  const types = records.map((record) => record.type);
  assert.ok(types.indexOf('tool_execution_end') < types.indexOf('agent_settled'), 'the row closes before the turn does');
  const next = fakeClient({ get_state: { isStreaming: false } });
  conn.connectClient = async () => next;
  await conn.reconnect();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(closed, []);
});

test('the next engine not answering in time closes the stream with the reason', async () => {
  const { client, conn, closed } = await runningStream();
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'running', restarting: true, events: [] });
  conn.restartTimings = { ...restartTimings, reconnectMs: 30 };
  conn.connectClient = async () => { throw new Error('engine did not start'); };
  await conn.reconnect();
  assert.equal(closed.length, 1);
  assert.match(closed[0].message, /could not reach the new engine: engine did not start/);
});

test('T3\'s continuation after an app restart adopts a run still going instead of adding a message', async () => {
  const client = fakeClient({ get_state: { isStreaming: true }, prompt: { disposition: 'started' } });
  const { conn, records } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 3, status: 'running', events: [
    { sequence: 1, event: { type: 'agent_start' } },
    { sequence: 2, event: { type: 'message_start', message: { role: 'assistant' } } },
    { sequence: 3, event: { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: {} } }] });
  conn.send({ type: 'prompt', message: 'Continue where you left off.', rubatoOrigin: 'restart', streamingBehavior: 'steer' });
  await pause();
  await conn.inbound;
  assert.equal(client.commands.some((command) => command.type === 'prompt'), false, 'no extra message reaches the model');
  assert.deepEqual(records.filter((record) => record.type !== 'response').map((record) => record.type),
    ['agent_start', 'message_start', 'tool_execution_start']);
  assert.deepEqual(records.find((record) => record.type === 'response'), { type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
});

test('T3\'s continuation on a session that is not running reaches the model as the app\'s notice, marked on the message', async () => {
  const client = fakeClient({ get_state: { isStreaming: false }, prompt: { disposition: 'started' } });
  const { conn } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  conn.send({ type: 'prompt', message: 'Continue where you left off.', rubatoOrigin: 'restart', streamingBehavior: 'steer' });
  await pause();
  const prompt = client.commands.find((command) => command.type === 'prompt');
  assert.equal(prompt.message, `${RESTART_NOTICE}\n\nContinue where you left off.`, 'the turn still continues, told it is not the person');
  assert.equal(prompt.rubatoOrigin, 'restart', 'the engine stores who made it');
});

for (const isStreaming of [true, false]) {
  test(`the same words typed by the person stay the person's prompt (session ${isStreaming ? 'running' : 'idle'})`, async () => {
    const client = fakeClient({ get_state: { isStreaming }, prompt: { disposition: 'started' } });
    const { conn } = connection(client);
    await conn.request({ type: 'switch_session', sessionPath: 's1' });
    client.listener({ runtimeId: 'r1', sequence: 0, status: isStreaming ? 'running' : 'idle', events: [] });
    conn.send({ type: 'prompt', message: 'Continue where you left off.', rubatoAppText: 'Continue where you left off.', streamingBehavior: 'steer' });
    await pause();
    const prompt = client.commands.find((command) => command.type === 'prompt');
    assert.equal(prompt?.message, 'Continue where you left off.', 'delivered as typed, not adopted or relabelled');
    assert.equal(prompt.rubatoOrigin, 'person', 'stored as the person\'s, so readers of the session need not guess');
  });
}

test('an app built before the mark: its unmarked continuation (no app original) is still the app\'s', async () => {
  const client = fakeClient({ get_state: { isStreaming: false }, prompt: { disposition: 'started' } });
  const { conn } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  conn.send({ type: 'prompt', message: 'Continue where you left off. Your last turn was cut short.', streamingBehavior: 'steer' });
  await pause();
  const prompt = client.commands.find((command) => command.type === 'prompt');
  assert.equal(prompt.rubatoOrigin, 'restart');
  assert.ok(prompt.message.startsWith(RESTART_NOTICE));
});

test('a run the app\'s restart continuation opened is not the person\'s; the same words typed in the app are', () => {
  const said = (text, extra = {}) => ({ role: 'user', content: [{ type: 'text', text }], timestamp: 1, ...extra });
  const asked = said('배포해 줘', { rubatoAppText: true });
  assert.equal(runOpener([asked, said(`${RESTART_NOTICE}\n\nContinue where you left off.`, { rubatoOrigin: 'restart', rubatoAppText: null })]).kind, 'person',
    'passed over to the person who asked before it');
  assert.equal(runOpener([said('Continue where you left off. Your last turn was cut short.', { rubatoAppText: null })]), null, 'an older unmarked one');
  assert.equal(runOpener([said('Continue where you left off.', { rubatoAppText: true })]).kind, 'person');
  assert.equal(runOpener([said('Continue where you left off.', { rubatoOrigin: 'person', rubatoAppText: null })]).kind, 'person',
    'a lead session stores no app original, only who typed it');
  assert.equal(runOpener([said('T3 Code restarted and stopped background work: …\n\nContinue where you left off.', { rubatoAppText: null })]), null,
    'an older one with the background-work note before the words');
});

// An engine that goes away without announcing a restart (killed, stopped without drain): T3 keeps
// this stream for the thread's next turn (ProviderSessionManager reuses a live session), so the
// stream must reach the next engine itself instead of failing "No session is attached".
test('an engine gone without a restart notice: the next message reaches the next engine on the same stream', async () => {
  const client = fakeClient();
  const { conn, closed } = connection(client, {}, { restartTimings });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  await conn.inbound;
  client.client.connected = false; // the socket closed; no `restarting` was published
  const next = fakeClient({ prompt: { disposition: 'started' } });
  conn.connectClient = async () => next;
  const answer = await conn.request({ type: 'prompt', message: '다음 말' });
  assert.deepEqual(answer, { disposition: 'started' });
  assert.deepEqual(next.attached, ['s1'], 'reattached on the next engine');
  assert.ok(next.commands.some((command) => command.type === 'prompt' && command.message === '다음 말'));
  assert.equal(client.commands.some((command) => command.type === 'prompt'), false, 'nothing went to the dead engine');
  assert.deepEqual(closed, []);
});

test('a client that came back to the next engine without its attachment is reattached before anything is sent', async () => {
  const client = fakeClient();
  client.client = { connected: true, attachment: { sessionId: 's1' } };
  const { conn, closed } = connection(client, {}, { restartTimings });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  client.client.attachment = undefined; // reconnected on the same socket path, attachment lost
  const next = fakeClient({ prompt: { disposition: 'started' } });
  next.client = { connected: true, attachment: { sessionId: 's1' } };
  conn.connectClient = async () => next;
  await conn.request({ type: 'prompt', message: 'hi' });
  assert.deepEqual(next.attached, ['s1']);
  assert.deepEqual(closed, []);
});

test('the watchdog also moves an idle stream to the next engine; one that never comes closes it with the reason', async () => {
  const client = fakeClient();
  const { conn, closed } = connection(client, {}, { restartTimings: { ...restartTimings, reconnectMs: 50 } });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  conn.watchdog = setInterval(() => { if (!conn.closed && !conn.reconnecting && conn.engineLost()) void conn.reachNextEngine(); }, 10);
  conn.connectClient = async () => { throw new Error('connect ENOENT'); };
  client.client.connected = false;
  for (let i = 0; i < 100 && closed.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  clearInterval(conn.watchdog);
  assert.equal(closed.length, 1);
  assert.match(String(closed[0]?.message ?? closed[0]), /could not reach the new engine/);
});

// The Agents panel's rows (session-state.mjs) hear an agent only through this stream, and the engine
// tells a change once. Seen 2026-10-25: T3 let an idle lead's stream go while its agent worked, the
// agent finished unheard, and the change had left the engine's buffer by the next attach, so the
// panel said "working · quiet 50m" for good.
import { SessionStateFold } from '../src/session-state.mjs';
import { RubatoPiBridge } from '../src/bridge.mjs';

const taskTick = (task) => ({ type: 'extension_event', name: 'rubato.task.updated', data: { parent_session_id: 's1', tasks: [task] } });
const working = { task_id: 'st_a', task_summary: 'Run the A/B', status: 'running', live_progress: { last_assistant_line: 'While that runs…' } };
const finished = { task_id: 'st_a', task_summary: 'Run the A/B', status: 'completed', residency_state: 'resident', final_response: 'Round 2 is done.' };
const answered = () => new Promise((resolve) => setTimeout(resolve, 5));
function foldedConnection(answers) {
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's1' });
  const client = fakeClient(answers);
  const { conn } = connection(client, { stateFor: () => fold });
  return { fold, client, conn, status: () => fold.snapshot().agents.find((agent) => agent.taskId === 'st_a')?.status };
}

test('an agent that finished while no stream watched reads finished once a stream attaches', async () => {
  const { client, conn, status } = foldedConnection({ get_task_snapshot: { parent_session_id: 's1', tasks: [finished] } });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  // All the buffer still holds is the agent at work.
  client.listener({ runtimeId: 'r1', sequence: 7, status: 'idle', events: [{ sequence: 7, event: taskTick(working) }] });
  await answered();
  assert.equal(status(), 'completed');
  assert.equal(client.commands.filter((command) => command.type === 'get_task_snapshot').length, 1);
});

test('a stretch of records the stream missed is made up by asking again; an engine that cannot answer changes nothing', async () => {
  const { client, conn, status } = foldedConnection({ get_task_snapshot: new Error('unknown extension request') });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'idle', events: [{ sequence: 1, event: taskTick(working) }] });
  await answered();
  assert.equal(status(), 'running');
  client.answers = { get_task_snapshot: { parent_session_id: 's1', tasks: [finished] } };
  client.command = async (command) => { client.commands.push(command); return client.answers[command.type]; };
  client.listener({ runtimeId: 'r1', sequence: 400, status: 'idle', events: [{ sequence: 400, event: { type: 'message_end', message: { role: 'user', content: 'hi' } } }] });
  await answered();
  assert.equal(status(), 'completed');
});

test("T3 keeps a lead's stream while its agents work, and lets it go once they are done or only wait for mail", async (t) => {
  const bridge = new RubatoPiBridge({ descriptorPath: '/nonexistent/rubato-test.json', instanceId: 'rubato-test', backfillMs: 60_000 });
  t.after(() => bridge.close());
  const { fold, client, conn } = foldedConnection({ get_task_snapshot: { parent_session_id: 's1', tasks: [] } });
  client.detach = async () => {};
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  conn.fold = fold;
  bridge.rpcConnections.add(conn);
  fold.feed(taskTick(working));
  assert.equal(bridge.keepsStream('t1'), true);
  fold.feed(taskTick({ ...finished, member_turn: { state: 'resting', awaiting: [{ id: 'bg1', description: 'the wave' }] } }));
  assert.equal(bridge.keepsStream('t1'), true, 'resting on work of its own that will wake it');
  fold.feed(taskTick(finished));
  assert.equal(bridge.keepsStream('t1'), false);
});

// A run the engine started while T3 held no stream (a lead Segno opened, a scheduled run): the
// inventory sends ENGINE_RUN_TEXT (RubatoPiInventory.ts) and the turn T3 opens for it is that run,
// shown as live as a turn the person started (user item a8508a74).
import { ENGINE_RUN_TEXT, unshownEvents } from '../src/rpc-connection.mjs';

const assistant = (text, extra = {}) => ({ role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text }], ...extra });
const brief = { role: 'user', content: 'Build the parser.' };

test("the inventory's words adopt the engine's run: Pi gets no prompt, and what the thread already shows is not shown again", async () => {
  const client = fakeClient({ get_state: { isStreaming: true }, steer: { disposition: 'steered' } });
  const { conn, records } = connection(client, { engineRunShows: new Set(['t1']),
    projectedThread: async () => ({ messages: [{ text: 'Build the parser.' }, { text: 'Reading the grammar first.' }] }) });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 8, status: 'running', events: [
    { sequence: 1, event: { type: 'agent_start' } },
    { sequence: 2, event: { type: 'message_start', message: brief } },
    { sequence: 3, event: { type: 'message_end', message: brief } },
    { sequence: 4, event: { type: 'message_start', message: assistant('') } },
    { sequence: 5, event: { type: 'message_end', message: assistant('Reading the grammar first.') } },
    { sequence: 6, event: { type: 'tool_execution_start', toolCallId: 'c1', toolName: 'bash', args: {} } },
    { sequence: 7, event: { type: 'message_start', message: assistant('') } },
    { sequence: 8, event: { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'the lexer' } } }] });
  conn.send({ type: 'prompt', message: ENGINE_RUN_TEXT, streamingBehavior: 'steer' });
  await pause();
  await conn.inbound;
  assert.equal(client.commands.some((command) => command.type === 'prompt'), false, 'the words never reach the model');
  assert.deepEqual(records.filter((record) => record.type !== 'response').map((record) => record.type),
    ['agent_start', 'tool_execution_start', 'message_start', 'message_update']);
  assert.equal(records.find((record) => record.type === 'message_update').assistantMessageEvent.type, 'thinking_delta', 'thinking shows');
  assert.equal(conn.bridge.engineRunShows.has('t1'), false, 'the mark is used once');
  // From here the turn is T3's like any other: a message the person sends while it runs steers it.
  conn.send({ type: 'steer', message: 'Use the existing tokenizer.' });
  await pause();
  assert.ok(client.commands.some((command) => command.type === 'steer' && command.message === 'Use the existing tokenizer.'));
});

test('the same words without the inventory\'s mark are an ordinary prompt', async () => {
  const client = fakeClient({ get_state: { isStreaming: true }, prompt: { disposition: 'started' } });
  const { conn } = connection(client, { engineRunShows: new Set() });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 1, status: 'running', events: [{ sequence: 1, event: { type: 'agent_start' } }] });
  conn.send({ type: 'prompt', message: ENGINE_RUN_TEXT, streamingBehavior: 'steer' });
  await pause();
  assert.ok(client.commands.some((command) => command.type === 'prompt' && command.message === ENGINE_RUN_TEXT));
});

test('a run that ended before its turn opened goes into the thread as stored messages, and the turn ends at once', async () => {
  const backfills = [];
  const client = fakeClient({ get_state: { isStreaming: false } });
  const { conn, records } = connection(client, { engineRunShows: new Set(['t1']),
    backfillThread: async (...args) => { backfills.push(args); return true; } });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  backfills.length = 0;
  conn.send({ type: 'prompt', message: ENGINE_RUN_TEXT, streamingBehavior: 'steer' });
  await pause();
  await conn.inbound;
  assert.equal(client.commands.some((command) => command.type === 'prompt'), false);
  assert.deepEqual(backfills, [['t1', 's1', { everyHole: true }]]);
  assert.deepEqual(records.filter((record) => record.type !== 'response').map((record) => record.type), ['agent_start', 'agent_settled']);
});

test('a run whose start the engine no longer holds still opens the turn and shows what came after the attach', async () => {
  const client = fakeClient({ get_state: { isStreaming: true } });
  const { conn, records } = connection(client, { engineRunShows: new Set(['t1']) });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 900, status: 'running', events: [{ sequence: 900, event: { type: 'tool_execution_update', toolCallId: 'c9' } }] });
  client.listener({ runtimeId: 'r1', sequence: 901, status: 'running', events: [{ sequence: 901, event: { type: 'message_start', message: assistant('') } }] });
  await conn.inbound;
  records.length = 0;
  conn.send({ type: 'prompt', message: ENGINE_RUN_TEXT, streamingBehavior: 'steer' });
  await pause();
  await conn.inbound;
  assert.deepEqual(records.filter((record) => record.type !== 'response').map((record) => record.type), ['agent_start', 'message_start']);
});

test('a run that started live with no turn open is the adapter\'s wake, not replayed into the turn again', async () => {
  const client = fakeClient({ get_state: { isStreaming: true } });
  const { conn, records } = connection(client, { engineRunShows: new Set(['t1']) });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  client.listener({ runtimeId: 'r1', sequence: 0, status: 'idle', events: [] });
  client.listener({ runtimeId: 'r1', sequence: 2, status: 'running', events: [
    { sequence: 1, event: { type: 'agent_start' } }, { sequence: 2, event: { type: 'message_start', message: assistant('') } }] });
  conn.send({ type: 'prompt', message: ENGINE_RUN_TEXT, streamingBehavior: 'steer' });
  await pause();
  await conn.inbound;
  assert.deepEqual(records.filter((record) => record.type !== 'response').map((record) => record.type), ['agent_start', 'message_start']);
});

test('a replay leaves out each finished message the thread shows, once per time it shows it', () => {
  const said = (text) => [{ type: 'message_start', message: assistant('') }, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } },
    { type: 'message_end', message: assistant(text) }];
  const events = [{ type: 'agent_start' }, ...said('Done.'), { type: 'tool_execution_start', toolCallId: 'c1' }, ...said('Done.'),
    { type: 'message_start', message: assistant('') }];
  const kept = unshownEvents(events, [{ text: 'Done.' }]);
  assert.deepEqual(kept.map((event) => event.type),
    ['agent_start', 'tool_execution_start', 'message_start', 'message_update', 'message_end', 'message_start']);
  assert.deepEqual(unshownEvents(events, undefined), events);
});

test('rubato-plain-reply hidden follow-up emits rubato_replace_last_assistant instead of leaking the custom message', async () => {
  const client = fakeClient({ get_state: { isStreaming: false } });
  const { conn, records } = connection(client);
  await conn.process({ type: 'message_start', message: { role: 'custom', customType: 'rubato-plain-reply', display: false, content: 'Restate...' } });
  await conn.process({ type: 'message_end', message: { role: 'custom', customType: 'rubato-plain-reply', display: false, content: 'Restate...' } });
  assert.deepEqual(records, [{ type: 'rubato_replace_last_assistant' }]);
});

test('RpcConnection tracks live AGY model state across get_state/set_model and queries get_pending_work', async () => {
  let pendingResponse = { active: 1, undelivered: 0, watching: 0, warming: 0, streamBlocking: 1, total: 1 };
  const client = fakeClient({
    get_state: { isStreaming: false, model: { provider: 'agy', id: 'main/gemini-4-neon', api: 'rubato-ordinary-acp' } },
    set_model: { provider: 'anthropic', id: 'claude-sonnet-5-5' },
    get_pending_work: () => {
      if (pendingResponse instanceof Error) throw pendingResponse;
      return pendingResponse;
    },
  });
  const { conn } = connection(client);
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  await pause();
  assert.equal(conn.isAgy, true, 'ordinary AGY model from get_state marks stream as AGY');
  assert.equal(await conn.hasPendingWork(), true, 'streamBlocking > 0 reports pending work');
  pendingResponse = { taskStatusUnknown: true, streamBlocking: 0, total: 0 };
  assert.equal(await conn.hasPendingWork(), true, 'an unavailable child count must not detach the lead');
  pendingResponse = new Error('probe timed out');
  assert.equal(await conn.hasPendingWork(), true, 'a failed probe keeps the live AGY stream until the next check');
  client.client.connected = false;
  assert.equal(await conn.hasPendingWork(), false, 'a lost engine is not a live attachment');
  client.client.connected = true;

  // Cache warming alone (streamBlocking: 0, warming: 1) must not pin the presentation stream.
  pendingResponse = { active: 0, undelivered: 0, watching: 0, warming: 1, streamBlocking: 0, total: 1 };
  assert.equal(await conn.hasPendingWork(), false, 'cache warming alone does not block stream detach');

  // Switching mid-thread to a non-AGY model clears isAgy; switching back restores it.
  await conn.request({ type: 'set_model', provider: 'anthropic', modelId: 'claude-sonnet-5-5' });
  assert.equal(conn.isAgy, false);
  pendingResponse = new Error('transient probe failure');
  assert.equal(await conn.hasPendingWork(), true, 'a failed probe keeps a live native stream until the next check too');
  await conn.request({ type: 'set_model', provider: 'agy', modelId: 'main/gemini-4-neon' });
  // fakeClient returns the canned set_model result unless provider matches; test direct state update via get_state.
  client.replies.get_state = { isStreaming: false, model: { provider: 'rubato-companion-acp-segno', id: 'gemini-4-neon', api: 'rubato-companion-acp' } };
  await conn.request({ type: 'get_state' });
  assert.equal(conn.isAgy, true, 'companion AGY route also marks stream as AGY');
});

test('V2 refreshCache loads autoCompact, companion, and unsupported warming flags and refreshes on set_model', async () => {
  const { SessionStateFold } = await import('../src/session-state.mjs');
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's1' });
  const answers = {
    get_cache_warming: {
      mode: 'idle',
      supported: false,
      companion: false,
      indefinite: false,
      sessionEnabled: false,
      sessionUntil: null,
      cache: { state: 'unknown' },
      status: { state: 'idle' },
    },
    get_session_auto_compact: { enabled: true, supported: true },
    set_model: { provider: 'anthropic', id: 'claude-opus-5-5' },
  };
  const client = fakeClient(answers);
  const { conn } = connection(client, { stateFor: () => fold });
  await conn.request({ type: 'switch_session', sessionPath: 's1' });
  await until(() => fold.snapshot().cache !== null);
  assert.deepEqual(fold.snapshot().cache, {
    state: 'unknown',
    sessionId: 's1',
    autoCompact: { enabled: true, supported: true },
    warming: { mode: 'idle', supported: false, enabled: false, active: false },
  });

  answers.get_cache_warming = {
    mode: 'idle',
    supported: true,
    companion: true,
    indefinite: true,
    sessionEnabled: true,
    sessionUntil: null,
    cache: { state: 'warm', hitPercent: 95, expiresAt: 1_900_000_000_000 },
    status: { state: 'scheduled' },
  };
  answers.get_session_auto_compact = { enabled: false, supported: true };
  await conn.request({ type: 'set_model', provider: 'anthropic', modelId: 'claude-opus-5-5' });
  await until(() => fold.snapshot().cache?.state === 'warm');
  assert.deepEqual(fold.snapshot().cache, {
    state: 'warm',
    sessionId: 's1',
    companion: true,
    hitPercent: 95,
    expiresAt: 1_900_000_000_000,
    autoCompact: { enabled: false, supported: true },
    warming: { mode: 'idle', enabled: true, indefinite: true, active: true },
  });
  answers.get_cache_warming = { mode: 'idle', companion: true, supported: false, cache: { state: 'unknown' } };
  answers.get_session_auto_compact = { enabled: true, supported: true };
  await conn.request({ type: 'set_model', provider: 'rubato-companion-acp-roo', modelId: 'gemini-4-neon' });
  await until(() => fold.snapshot().cache?.state === 'unknown');
  assert.deepEqual(fold.snapshot().cache, {
    state: 'unknown', sessionId: 's1', companion: true,
    autoCompact: { enabled: true, supported: true },
    warming: { mode: 'idle', supported: false, enabled: false, active: false },
  });
  await conn.close();
});

test('a dropped registration pipe rebinds the original session, not a new thread', async () => {
  for (const method of ['attach', 'subscribeSession']) {
    const stale = fakeClient();
    stale[method] = async () => { throw new Error('read ECONNRESET'); };
    const next = fakeClient({ get_state: { sessionId: 'existing' } });
    const { conn } = connection(stale, { boundSession: async () => ({ sessionId: 'existing' }),
      viaInventory: () => assert.fail('must not create a replacement') });
    conn.connectClient = async () => next;
    assert.equal((await conn.request({ type: 'get_state' })).sessionId, 'existing');
    assert.deepEqual(next.attached, ['existing']);
    await conn.close();
  }
});

test('a rejected bound runtime does not silently replace the conversation', async () => {
  const client = fakeClient();
  client.attach = async () => { throw new Error('model unavailable'); };
  const { conn } = connection(client, { boundSession: async () => ({ sessionId: 'existing' }),
    viaInventory: () => assert.fail('must not create a replacement') });
  await assert.rejects(conn.request({ type: 'get_state' }), /model unavailable/);
  assert.equal(conn.sessionId, null);
});

test('an unannounced pipe failure retries model setup only; never replay an uncertain prompt', async () => {
  const client = fakeClient({ set_model: new Error('write EPIPE') });
  const { conn } = connection(client, {}, { restartTimings });
  await conn.attach('s');
  const model = { provider: 'agy', id: 'account/test' };
  const next = fakeClient({ set_model: model, prompt: new Error('read ECONNRESET') });
  let connects = 0;
  conn.connectClient = async () => { connects++; return next; };
  assert.deepEqual(await conn.request({ type: 'set_model', provider: model.provider, modelId: model.id }), model);
  await assert.rejects(conn.request({ type: 'prompt', message: 'once' }), /ECONNRESET/);
  assert.equal(connects, 1);
  assert.deepEqual(next.attached, ['s']);
  assert.deepEqual(next.commands.map(command => command.type), ['set_model', 'prompt']);
  await conn.close();
});

test('close wins over an in-flight registration retry or restart connection', async () => {
  for (const restart of [false, true]) {
    const stale = fakeClient();
    const { conn } = connection(stale, {}, { restartTimings });
    if (restart) await conn.attach('s');
    else stale.attach = async () => { throw new Error('read ECONNRESET'); };
    const next = fakeClient();
    let closes = 0;
    next.close = async () => { closes++; };
    const connecting = Promise.withResolvers();
    const ready = Promise.withResolvers();
    conn.connectClient = () => { connecting.resolve(); return ready.promise; };
    const attempt = restart ? conn.reachNextEngine() : assert.rejects(conn.attach('s'), /connection is closed/);
    await connecting.promise;
    await conn.close();
    ready.resolve(next);
    await attempt;
    assert.equal(closes, 1);
    assert.deepEqual(next.attached, []);
    assert.equal(conn.client, stale);
  }
});
