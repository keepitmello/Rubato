import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionFiles } from '../src/session-files.mjs';
import { RpcWorker } from '../src/rpc-worker.mjs';
import { PENDING_WORK_REQUEST, startSessionServer } from '../src/host.mjs';
import { SessionClient } from '../src/client.mjs';
import { SIDE_CHAT_ENTRY, SIDE_CHAT_NOTICE, SIDE_CHAT_NOTICE_TEXT } from '../../pi-runtime/features/session-link/side-chat.mjs';

const fixture = fileURLToPath(new URL('./fixtures/rpc.mjs', import.meta.url));
const until = async (predicate) => { for (let i = 0; i < 200; i++) { if (await predicate()) return; await delay(10); } throw new Error('Condition did not settle'); };
async function setup(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-'));
  const sessionsDir = path.join(root, 'sessions');
  const socketPath = path.join(root, 'pi.sock');
  const errors = [];
  const service = await startSessionServer({ socketPath, sessionsDir, idleMs: 70, pollMs: 50,
    workerFactory: (metadata) => new RpcWorker(metadata, { cliPath: fixture }), onError: (error) => errors.push(error), ...options });
  const clients = [];
  t.after(async () => { await Promise.all(clients.map((client) => client.close())); await service.close(); await rm(root, { force: true, recursive: true }); });
  const client = async () => { const instance = await new SessionClient({ socketPath, serverId: service.serverId, onError: (error) => errors.push(error) }).connect(); clients.push(instance); return instance; };
  return { ...service, root, sessionsDir, socketPath, client, errors };
}

test('stored list does not hydrate 100 sessions; missing ID never creates a session', async (t) => {
  // Exercise the explicit list, not a poll that began halfway through seeding the files.
  const env = await setup(t, { pollMs: 0 });
  const files = new SessionFiles(env.sessionsDir);
  await Promise.all(Array.from({ length: 100 }, (_, i) => files.create({ cwd: env.root, title: String(i) })));
  const client = await env.client();
  assert.equal((await client.list()).length, 100);
  assert.equal(env.host.metrics.runtimeStarts, 0);
  await assert.rejects(client.attach('absent'), /not found/i);
  assert.equal((await client.list()).length, 100);
});

test('attach waits for startup beyond the management deadline and preserves session deadlines', async (t) => {
  class SlowWorker extends RpcWorker {
    async start() { await delay(180); return super.start(); }
  }
  const env = await setup(t, { workerFactory: (metadata) => new SlowWorker(metadata, { cliPath: fixture }) });
  const inventory = await env.client();
  const first = await inventory.create({ cwd: env.root, title: 'Slow startup' });
  const second = await inventory.create({ cwd: env.root, title: 'Explicit session deadline' });
  const client = await new SessionClient({ socketPath: env.socketPath, serverId: env.serverId,
    timeoutMs: 50 }).connect();
  const bounded = await new SessionClient({ socketPath: env.socketPath, serverId: env.serverId,
    timeoutMs: 50, sessionTimeoutMs: 50 }).connect();
  t.after(async () => { await client.close(); await bounded.close(); });
  await client.attach(first.sessionId);
  assert.equal((await client.snapshot()).sessionId, first.sessionId);
  assert.equal(client.timeoutMs, 50, 'directory/management deadline remains unchanged');
  await assert.rejects(bounded.attach(second.sessionId), /timeout/i);
});

test('running A survives detach, B interaction, concurrent reattach, and reconnect', async (t) => {
  const env = await setup(t);
  const client = await env.client();
  const peer = await env.client();
  const a = await client.create({ cwd: env.root, title: 'A' });
  const b = await client.create({ cwd: env.root, title: 'B' });
  await client.attach(a.sessionId);
  const original = await client.snapshot();
  const states = [];
  const unsubscribe = await client.subscribeSession((state) => states.push(state));
  await client.command({ type: 'prompt', message: 'background' });
  await until(() => states.some((state) => state.status === 'running'));
  await unsubscribe();
  await client.detach();
  await client.attach(b.sessionId);
  await client.command({ type: 'prompt', message: 'parallel' });
  await client.detach();
  await delay(100);
  await Promise.all([client.attach(a.sessionId), peer.attach(a.sessionId)]);
  assert.equal((await client.snapshot()).runtimeId, original.runtimeId);
  assert.equal((await peer.snapshot()).runtimeId, original.runtimeId);
  assert.equal(env.host.metrics.runtimeStarts, 2);
  await assert.rejects(client.unload(a.sessionId), /idle|unattached/i);
  const restored = await client.reconnect(a.sessionId);
  assert.equal(restored.runtimeId, original.runtimeId);
  await client.command({ type: 'abort' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await peer.detach(); await client.detach();
  await until(async () => (await client.list()).every((item) => item.runtimeId === null));
  await client.attach(a.sessionId);
  const cold = await client.snapshot();
  assert.notEqual(cold.runtimeId, original.runtimeId);
  assert.equal(cold.messages[0].content, 'background');
  assert.equal(env.host.metrics.runtimeStarts, 3);
});

test('attach during idle unload waits for the old worker then starts a replacement', async (t) => {
  const env = await setup(t, { idleMs: 30, pollMs: 0 });
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'Unload race' });
  await client.attach(session.sessionId);
  const original = await client.snapshot();
  await client.command({ type: 'prompt', message: 'quick' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  await until(async () => {
    const item = (await client.list()).find((entry) => entry.sessionId === session.sessionId);
    return item?.runtimeId === null;
  });
  await client.attach(session.sessionId);
  const restored = await client.snapshot();
  assert.notEqual(restored.runtimeId, original.runtimeId);
  assert.equal(restored.sessionId, session.sessionId);
  assert.equal(env.host.metrics.runtimeStarts, 2);
});

test('idle unload waits while approved children still have work, then proceeds', async (t) => {
  const env = await setup(t, { idleMs: 30, pollMs: 0 });
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'Busy children' });
  await client.attach(session.sessionId);
  const original = await client.snapshot();
  await client.command({ type: 'prompt', message: 'busy-children' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  await delay(150);
  const held = (await client.list()).find((entry) => entry.sessionId === session.sessionId);
  assert.equal(held.runtimeId, original.runtimeId, 'a lead with executing children is not unloaded on its own idle');
  const handle = env.host.getSessionWorker(session.sessionId);
  assert.ok(handle, 'worker stays resident');
  await client.attach(session.sessionId);
  await client.command({ type: 'prompt', message: 'idle-children' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  await until(async () => {
    const item = (await client.list()).find((entry) => entry.sessionId === session.sessionId);
    return item?.runtimeId === null;
  });
  assert.equal(env.host.metrics.runtimeStarts, 1);
});

test('a quiet AGY lead keeps the same worker across a failed child probe and active work, then unloads on confirmed idle', async t => {
  let clock = 1_000, probes = 0;
  class FlakyProbeWorker extends RpcWorker {
    async request(command, options) {
      if (command.name === PENDING_WORK_REQUEST && ++probes === 1) throw new Error('child status timed out');
      return super.request(command, options);
    }
  }
  const env = await setup(t, { idleMs: 30, pollMs: 0, now: () => clock,
    workerFactory: metadata => new FlakyProbeWorker(metadata, { cliPath: fixture }) });
  const client = await env.client();
  const { sessionId } = await client.create({ cwd: env.root, title: 'Quiet AGY lead' });
  await client.attach(sessionId);
  await client.command({ type: 'set_model', provider: 'agy', modelId: 'main/gemini-4-neon' });
  await client.command({ type: 'prompt', message: 'busy-children' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  const worker = env.host.getSessionWorker(sessionId);
  clock += 2 * 60 * 60 * 1000;
  await client.detach();
  await until(() => probes >= 3 || !env.host.getSessionWorker(sessionId));
  assert.equal(env.host.getSessionWorker(sessionId)?.id, worker.id, 'a probe failure is not a zero child count');
  await client.attach(sessionId);
  assert.equal((await client.command({ type: 'get_pending_work' })).active, 1);
  await worker.request({ type: 'extension_request', name: 'fixture.pending-work', data: 0 });
  await client.detach();
  await until(() => !env.host.getSessionWorker(sessionId));
  assert.equal(env.host.metrics.runtimeStarts, 1);
});

test('an idle probe from before a new child was started cannot close the new attachment window', async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let probes = 0;
  class SlowProbeWorker extends RpcWorker {
    async request(command, options) {
      if (command.name === PENDING_WORK_REQUEST && ++probes === 1) {
        const old = await super.request(command, options);
        started.resolve();
        await release.promise;
        return old;
      }
      return super.request(command, options);
    }
  }
  const env = await setup(t, { idleMs: 30, pollMs: 0,
    workerFactory: metadata => new SlowProbeWorker(metadata, { cliPath: fixture }) });
  const client = await env.client();
  const { sessionId } = await client.create({ cwd: env.root, title: 'Late child' });
  await client.attach(sessionId);
  const worker = env.host.getSessionWorker(sessionId);
  await client.detach();
  await started.promise;
  await client.attach(sessionId);
  await client.command({ type: 'prompt', message: 'busy-children' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  release.resolve();
  await until(() => probes >= 2 || !env.host.getSessionWorker(sessionId));
  assert.equal(env.host.getSessionWorker(sessionId)?.id, worker.id);
});

test('idle unload waits while a background command would still wake the session, then proceeds', async (t) => {
  const env = await setup(t, { idleMs: 30, pollMs: 0 });
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'Waiting on a build' });
  await client.attach(session.sessionId);
  const original = await client.snapshot();
  await client.command({ type: 'prompt', message: 'busy-terminal' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  await delay(150);
  const held = (await client.list()).find((entry) => entry.sessionId === session.sessionId);
  assert.equal(held.runtimeId, original.runtimeId, 'unloading would drop the wake that carries its result');
  await client.attach(session.sessionId);
  await client.command({ type: 'prompt', message: 'idle-terminal' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  await until(async () => {
    const item = (await client.list()).find((entry) => entry.sessionId === session.sessionId);
    return item?.runtimeId === null;
  });
});

test('a live watch keeps a detached runtime and is reopened by the next engine, though it holds no run', async (t) => {
  const { sessionsToResume } = await import('../src/drain.mjs');
  const env = await setup(t, { idleMs: 30, pollMs: 0 });
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'Watching a vendor room' });
  await client.attach(session.sessionId);
  const original = await client.snapshot();
  await client.command({ type: 'prompt', message: 'watching-terminal' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  await delay(150);
  const held = (await client.list()).find((entry) => entry.sessionId === session.sessionId);
  assert.equal(held.runtimeId, original.runtimeId, 'unloading would kill the watch, and its next event would never come');
  assert.deepEqual(await sessionsToResume(env.host), [{ sessionId: session.sessionId, continue: false }],
    'a restart reopens the session so the terminal extension restarts its watch');
  await client.attach(session.sessionId);
  await client.command({ type: 'prompt', message: 'unwatched-terminal' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  await until(async () => {
    const item = (await client.list()).find((entry) => entry.sessionId === session.sessionId);
    return item?.runtimeId === null;
  });
});

test('a scheduled cache refresh keeps a detached runtime; switching a session off lets only that one go', async (t) => {
  const env = await setup(t, { idleMs: 30, pollMs: 0 });
  const client = await env.client();
  const runtimeOf = async (id) => (await client.list()).find((entry) => entry.sessionId === id)?.runtimeId ?? null;
  const warm = async (title) => {
    const session = await client.create({ cwd: env.root, title });
    await client.attach(session.sessionId);
    await client.command({ type: 'prompt', message: 'warm-cache' });
    await until(async () => !(await client.snapshot()).state.isStreaming);
    await client.detach();
    return session.sessionId;
  };
  const a = await warm('Warm A');
  const b = await warm('Warm B');
  await delay(150);
  assert.ok(await runtimeOf(a), 'a detached runtime with a refresh due stays loaded');
  assert.ok(await runtimeOf(b));
  await client.attach(a);
  const off = await client.command({ type: 'set_session_cache_warming', enabled: false });
  assert.equal(off.sessionEnabled, false);
  await client.detach();
  await until(async () => await runtimeOf(a) === null);
  assert.ok(await runtimeOf(b), 'switching one session off leaves the others warming');
});

test('questions survive detach, validate exact offered answers, reject double replies', async (t) => {
  const env = await setup(t);
  const client = await env.client();
  const session = await client.create({ cwd: env.root });
  await client.attach(session.sessionId);
  const before = await client.snapshot();
  await client.command({ type: 'prompt', message: 'question' });
  await client.detach(); await delay(110); await client.attach(session.sessionId);
  const snapshot = await client.snapshot();
  assert.equal(snapshot.runtimeId, before.runtimeId);
  assert.equal(snapshot.pendingUi.length, 1);
  await assert.rejects(client.reply({ id: 'question-1', value: 'invented' }), /offered options/i);
  await client.reply({ id: 'question-1', value: 'yes' });
  await assert.rejects(client.reply({ id: 'question-1', value: 'yes' }), /already answered/i);
  assert.equal((await client.snapshot()).pendingUi.length, 0);
});

test('directory subscriptions receive another client creation without runtime spawn', async (t) => {
  const env = await setup(t);
  const client = await env.client(); const other = await env.client();
  const states = [];
  const unsubscribe = await client.subscribeDirectory((state) => states.push(state));
  const created = await other.create({ cwd: env.root, title: 'External' });
  await until(() => states.some((state) => state.sessions.some((entry) => entry.sessionId === created.sessionId)));
  assert.equal(env.host.metrics.runtimeStarts, 0);
  await unsubscribe();
});

test('management fork publishes a titled copy of the completed history and leaves the source alone', async (t) => {
  const env = await setup(t);
  const client = await env.client();
  await mkdir(env.sessionsDir, { recursive: true });
  const id = '01a10319-8c59-7244-a427-5634c2442bc2';
  const stamp = new Date().toISOString();
  const file = path.join(env.sessionsDir, `${stamp.replace(/[:.]/g, '-')}_${id}.jsonl`);
  const message = (role, text, extra = {}) => ({ type: 'message', message: { role, content: [{ type: 'text', text }], timestamp: Date.now(), ...extra } });
  const entries = [
    message('user', 'question'),
    message('assistant', 'answer', { stopReason: 'stop', provider: 'fixture', model: 'local' }),
    { type: 'session_info', name: 'Source' },
    message('user', 'still running'),
  ].map((entry, index) => ({ id: `e${index}`, parentId: index ? `e${index - 1}` : null, timestamp: stamp, ...entry }));
  const original = [{ type: 'session', version: 3, id, timestamp: stamp, cwd: env.root }, ...entries].map((entry) => JSON.stringify(entry)).join('\n') + '\n';
  await writeFile(file, original);
  await until(async () => (await client.list()).some((entry) => entry.sessionId === id));

  const forked = await client.fork(id, { title: 'Source (fork)' });
  assert.notEqual(forked.sessionId, id);
  assert.equal(forked.title, 'Source (fork)');
  assert.equal(forked.cwd, env.root);
  assert.equal(forked.status, 'stored');
  assert.deepEqual((await client.transcript(forked.sessionId)).messages.map((entry) => [entry.role, entry.content[0].text]),
    [['user', 'question'], ['assistant', 'answer']], 'the running turn stays behind');
  assert.equal(await readFile(file, 'utf8'), original, 'the source is never rewritten');
  assert.equal((await client.fork(id)).title, 'Source', 'without a title the copy keeps the source title');
  assert.equal(env.host.metrics.runtimeStarts, 0, 'forking loads no runtime');
  await assert.rejects(client.fork(id, { title: ' ' }), /Invalid title/);
  await assert.rejects(client.fork('absent'), /not found/i);
});

test('a fork at a reply copies the conversation up to the end of that reply\'s turn', async (t) => {
  const { messageFingerprint } = await import('../../pi-runtime/features/conversation-rewind/rewind.mjs');
  const env = await setup(t);
  const client = await env.client();
  await mkdir(env.sessionsDir, { recursive: true });
  const id = '01a10319-8c59-7244-a427-5634c2442bc3';
  const stamp = new Date().toISOString();
  const file = path.join(env.sessionsDir, `${stamp.replace(/[:.]/g, '-')}_${id}.jsonl`);
  let clock = Date.now();
  const message = (role, text, extra = {}) => ({ type: 'message', message: { role, content: [{ type: 'text', text }], timestamp: clock++, ...extra } });
  const reply = (text, stopReason = 'stop') => message('assistant', text, { stopReason, provider: 'fixture', model: 'local' });
  const entries = [
    message('user', 'first'),
    reply('looking', 'toolUse'),
    message('toolResult', 'found', { toolCallId: 'call-1' }),
    reply('first answer'),
    { type: 'custom_message', customType: 'rubato.note', content: 'recalled', display: false },
    message('user', 'second'),
    reply('second answer'),
  ].map((entry, index) => ({ id: `e${index}`, parentId: index ? `e${index - 1}` : null, timestamp: stamp, ...entry }));
  await writeFile(file, [{ type: 'session', version: 3, id, timestamp: stamp, cwd: env.root }, ...entries].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  await until(async () => (await client.list()).some((entry) => entry.sessionId === id));
  // A hidden custom message comes as Pi's live list carries it (session-files.mjs receivedRow).
  const texts = async (sessionId) => (await client.transcript(sessionId)).messages
    .map((entry) => entry.role === 'custom' ? `(hidden ${entry.customType})` : entry.content[0].text);

  const atFirst = await client.fork(id, { title: 'Source (fork)', at: messageFingerprint(entries[3].message) });
  assert.deepEqual(await texts(atFirst.sessionId), ['first', 'looking', 'found', 'first answer'],
    'the turn ends before the next input, an injected one included');
  const atLast = await client.fork(id, { at: messageFingerprint(entries[6].message) });
  assert.deepEqual(await texts(atLast.sessionId),
    ['first', 'looking', 'found', 'first answer', '(hidden rubato.note)', 'second', 'second answer']);
  await assert.rejects(client.fork(id, { at: 'not-a-fingerprint' }), /Invalid at/);
  await assert.rejects(client.fork(id, { at: '0'.repeat(24) }), /not on this conversation/);
});

test('a side chat fork carries the hidden notice after the copied history and is the only kind discard deletes', async (t) => {
  const env = await setup(t);
  const client = await env.client();
  await mkdir(env.sessionsDir, { recursive: true });
  const id = '01a10319-8c59-7244-a427-5634c2442bc3';
  const stamp = new Date().toISOString();
  const file = path.join(env.sessionsDir, `${stamp.replace(/[:.]/g, '-')}_${id}.jsonl`);
  const message = (role, text, extra = {}) => ({ type: 'message', message: { role, content: [{ type: 'text', text }], timestamp: Date.now(), ...extra } });
  const entries = [
    message('user', 'question'),
    message('assistant', 'answer', { stopReason: 'stop', provider: 'fixture', model: 'local' }),
  ].map((entry, index) => ({ id: `e${index}`, parentId: index ? `e${index - 1}` : null, timestamp: stamp, ...entry }));
  await writeFile(file, [{ type: 'session', version: 3, id, timestamp: stamp, cwd: env.root }, ...entries].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  await until(async () => (await client.list()).some((entry) => entry.sessionId === id));

  const side = await client.fork(id, { title: 'Source (side chat)', side: true });
  assert.equal(side.sideChatOf, id, 'the session list names where a side chat came from');
  const plain = await client.fork(id);
  assert.equal('sideChatOf' in plain, false, 'an ordinary fork carries no side-chat field');

  const sideFile = (await readdir(env.sessionsDir)).find((name) => name.endsWith(`_${side.sessionId}.jsonl`));
  const written = (await readFile(path.join(env.sessionsDir, sideFile), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const body = written.filter((entry) => entry.type !== 'session' && entry.type !== 'session_info');
  // The copied history comes first and unchanged, so the parent's cached prefix is the same bytes.
  assert.deepEqual(body.slice(0, 2).map((entry) => JSON.stringify(entry.message)), entries.map((entry) => JSON.stringify(entry.message)));
  assert.deepEqual(body.slice(2).map((entry) => [entry.type, entry.customType]),
    [['custom', SIDE_CHAT_ENTRY], ['custom_message', SIDE_CHAT_NOTICE]]);
  assert.equal(body[3].display, false, 'the notice is for the model, not the transcript');
  assert.equal(body[3].content[0].text, SIDE_CHAT_NOTICE_TEXT);
  assert.equal(body[2].parentId, 'e1');
  assert.equal(body[3].parentId, body[2].id);
  assert.equal(new Set(written.map((entry) => entry.id)).size, written.length, 'entry ids stay unique');
  // The notice comes hidden, as Pi's live list carries it, so the app shows no row for it.
  assert.deepEqual((await client.transcript(side.sessionId)).messages.map((entry) => [entry.role, entry.display]),
    [['user', undefined], ['assistant', undefined], ['custom', false]], 'the notice is not a visible transcript row');

  await assert.rejects(client.discard(id), /Only a side chat/);
  await assert.rejects(client.discard(plain.sessionId), /Only a side chat/);
  await mkdir(path.join(env.sessionsDir, sideFile.replace(/\.jsonl$/, '-artifacts')));
  await client.discard(side.sessionId);
  const left = await readdir(env.sessionsDir);
  assert.equal(left.some((name) => name.includes(side.sessionId)), false, 'the file and its artifacts are gone');
  assert.equal((await client.list()).some((entry) => entry.sessionId === side.sessionId), false);
  assert.equal((await client.list()).some((entry) => entry.sessionId === id), true, 'the source stays');
  await assert.rejects(client.discard(side.sessionId), /No such conversation/);
});

test('client cleanup is idempotent after an explicit transport disconnect', async (t) => {
  const env = await setup(t);
  const client = await env.client();
  client.client.disconnect();
  await client.close();
  await client.close();
  assert.equal(client.client.disposed, true);
});

test('idle unload waits on active research and detached eval work, and get_pending_work separates streamBlocking from cache warming', async (t) => {
  const env = await setup(t, { idleMs: 30, pollMs: 0 });
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'Background research and eval' });
  await client.attach(session.sessionId);
  const original = await client.snapshot();

  // Active browser_agent / deep_research / computer_use / gemini_task job blocks unload and stream detach.
  await client.command({ type: 'prompt', message: 'busy-research' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  const researchPending = await client.command({ type: 'get_pending_work' });
  assert.equal(researchPending.active, 1);
  assert.equal(researchPending.streamBlocking, 1);
  assert.equal(researchPending.total, 1);
  await client.detach();
  await delay(120);
  assert.equal(
    (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId,
    original.runtimeId,
    'active research job keeps detached runtime resident',
  );

  // Clearing research and starting a detached eval cell still holds the runtime.
  await client.attach(session.sessionId);
  await client.command({ type: 'prompt', message: 'idle-research' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.command({ type: 'prompt', message: 'busy-codemode' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  const evalPending = await client.command({ type: 'get_pending_work' });
  assert.equal(evalPending.active, 1);
  assert.equal(evalPending.streamBlocking, 1);
  await client.detach();
  await delay(120);
  assert.equal(
    (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId,
    original.runtimeId,
    'detached eval cell keeps detached runtime resident',
  );

  // Cache warming alone holds the runtime (total > 0) without blocking presentation stream detach (streamBlocking === 0).
  await client.attach(session.sessionId);
  await client.command({ type: 'prompt', message: 'idle-codemode' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.command({ type: 'prompt', message: 'warm-cache' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  const warmPending = await client.command({ type: 'get_pending_work' });
  assert.equal(warmPending.streamBlocking, 0);
  assert.equal(warmPending.warming, 1);
  assert.equal(warmPending.total, 1);
  await client.command({ type: 'set_session_cache_warming', enabled: false });

  // An idle pre-expiry auto-compact timer also holds the runtime (total > 0) without blocking presentation stream detach (streamBlocking === 0).
  await client.command({ type: 'prompt', message: 'schedule-auto-compact' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  const autoCompactScheduledPending = await client.command({ type: 'get_pending_work' });
  assert.equal(autoCompactScheduledPending.streamBlocking, 0);
  assert.equal(autoCompactScheduledPending.autoCompactScheduled, 1);
  assert.equal(autoCompactScheduledPending.autoCompact, 1);
  assert.equal(autoCompactScheduledPending.total, 1);
  await client.detach();
  await delay(120);
  assert.equal(
    (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId,
    original.runtimeId,
    'scheduled pre-expiry auto-compact timer keeps detached runtime resident',
  );
  await client.attach(session.sessionId);
  await client.command({ type: 'prompt', message: 'clear-auto-compact' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  await client.detach();
  await until(async () => (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId === null);
});

test('AGY model sessions stay resident for agyIdleMs after last activity without double-waiting after late detach', async (t) => {
  let clock = 1_000_000;
  const env = await setup(t, { idleMs: 30, agyIdleMs: 250, pollMs: 0, now: () => clock });
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'AGY idle hold' });
  await client.attach(session.sessionId);
  await client.command({ type: 'set_model', provider: 'agy', modelId: 'main/gemini-4-neon' });
  const original = await client.snapshot();
  await client.detach();
  // Past idleMs (30ms), AGY session must still be alive because agyIdleMs (250ms) has not elapsed.
  await delay(100);
  assert.equal(
    (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId,
    original.runtimeId,
    'AGY session stays resident past standard idleMs',
  );
  // Once clock advances past agyIdleMs and client attaches/detaches without new activity, it unloads at idleMs (not another agyIdleMs).
  await client.attach(session.sessionId);
  clock += 300;
  await client.detach();
  await delay(100);
  assert.equal(
    (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId,
    null,
    'AGY session unloads promptly once agyIdleMs since last activity has elapsed',
  );
});

test('long-running background bash past one-shot cap keeps runtime resident until explicit unload (e.g. thread archive)', async (t) => {
  const logs = [];
  const env = await setup(t, { idleMs: 30, pollMs: 0, log: (msg) => logs.push(msg) });
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'Long background upload' });
  await client.attach(session.sessionId);
  await client.command({ type: 'prompt', message: 'running-bg-terminal' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  const original = await client.snapshot();
  const pending = await client.command({ type: 'get_pending_work' });
  assert.equal(pending.active, 0, 'one-shot active count can be 0 past 30m cap');
  assert.equal(pending.runningBackgrounds, 1);
  assert.equal(pending.streamBlocking, 1);
  assert.equal(pending.total, 1);
  await client.detach();
  await delay(120);
  assert.equal(
    (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId,
    original.runtimeId,
    'running background bash keeps detached runtime resident past idleMs',
  );
  // Explicit unload (used on thread archive/delete) closes it immediately even with runningBackgrounds > 0.
  await client.unload(session.sessionId, { clearTerminal: true });
  await until(async () => (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId === null);
});

test('companion sessions never idle-unload and refuse explicit unload', async (t) => {
  const env = await setup(t, { idleMs: 25, pollMs: 0 });
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'Segno' });
  // Mark session as a companion conversation in its file metadata before attaching.
  const file = (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.sessionFile;
  const handle = env.host.liveRuntimes().find((h) => h.metadata.id === session.sessionId);
  assert.equal(handle, undefined);
  await client.attach(session.sessionId);
  const live = env.host.liveRuntimes().find((h) => h.metadata.id === session.sessionId);
  assert.ok(live);
  live.metadata.companion = true;
  const original = await client.snapshot();
  await client.detach();
  await delay(120);
  assert.equal(
    (await client.list()).find((entry) => entry.sessionId === session.sessionId)?.runtimeId,
    original.runtimeId,
    'companion runtime stays resident even with zero attachments and zero pending work',
  );
  await assert.rejects(() => client.unload(session.sessionId), /Companion sessions cannot be unloaded/);
  // Clean up reference so teardown closes cleanly.
  assert.ok(file === undefined || typeof file === 'string');
});

test('real built Rubato candidate starts and resumes through official server', { skip: !process.env.RUBATO_TEST_CANDIDATE }, async (t) => {
  const profile = await mkdtemp(path.join(tmpdir(), 'rb-profile-'));
  await writeFile(path.join(profile, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', apiKey: 'unused',
    models: [{ id: 'local', contextWindow: 128000, maxTokens: 2048 }],
  } } }));
  const env = await setup(t, { workerFactory: (metadata) => new RpcWorker(metadata, {
    cliPath: path.join(process.env.RUBATO_TEST_CANDIDATE, 'rubato-features/rubato-components/candidate-main.mjs'),
    args: ['--offline', '--provider', 'fixture', '--model', 'local'],
    env: { RUBATO_CANDIDATE_AGENT_DIR: profile, HOME: profile, PI_OFFLINE: '1' } }) });
  // Node runs after hooks in registration order. Stop the RPC writer before deleting its HOME.
  t.after(() => rm(profile, { recursive: true, force: true }));
  const client = await env.client();
  const created = await client.create({ cwd: env.root, title: 'Real Rubato control path' });
  await client.attach(created.sessionId);
  const state = await client.snapshot();
  assert.equal(state.sessionId, created.sessionId);
  assert.equal(state.state.sessionId, created.sessionId);
  assert.ok(Array.isArray(state.messages));
  assert.ok(await client.command({ type: 'get_commands' }));
});
