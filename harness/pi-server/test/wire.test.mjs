import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionFiles } from '../src/session-files.mjs';
import { RpcWorker } from '../src/rpc-worker.mjs';
import { startSessionServer } from '../src/host.mjs';
import { SessionClient } from '../src/client.mjs';
import { PAGE_BYTES } from '../src/thread-history.mjs';
import { wire, measure, FRAME_BUDGET, EVENTS_BUDGET, PayloadTooLargeError } from '../src/wire.mjs';

const fixture = fileURLToPath(new URL('./fixtures/rpc.mjs', import.meta.url));
const until = async (predicate) => { for (let i = 0; i < 400; i++) { if (await predicate()) return; await delay(10); } throw new Error('Condition did not settle'); };

async function setup(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-wire-'));
  const sessionsDir = path.join(root, 'sessions');
  const socketPath = path.join(root, 'pi.sock');
  const errors = [];
  const service = await startSessionServer({ socketPath, sessionsDir, idleMs: null, pollMs: 50,
    workerFactory: (metadata) => new RpcWorker(metadata, { cliPath: fixture }), onError: (error) => errors.push(error), ...options });
  const clients = [];
  t.after(async () => { await Promise.all(clients.map((client) => client.close())); await service.close(); await rm(root, { force: true, recursive: true }); });
  const client = async () => { const instance = await new SessionClient({ socketPath, serverId: service.serverId, timeoutMs: 60000, onError: (error) => errors.push(error) }).connect(); clients.push(instance); return instance; };
  return { ...service, root, sessionsDir, socketPath, client, errors };
}

test('text the protocol cannot encode is repaired, not dropped on the floor', () => {
  const framed = wire({ note: 'a pair 😀 survives, half of one \uD83D does not' });
  assert.equal(framed.note, 'a pair 😀 survives, half of one \uFFFD does not');
});

test('a payload inside the budget crosses unchanged', () => {
  const payload = { title: '세션', entries: [1, 2, { text: 'unchanged' }], empty: null };
  assert.deepEqual(wire(payload), payload);
});

test('an oversized payload loses its largest strings, never its small ones', () => {
  const framed = measure({ keep: 'a sentence', blob: 'A'.repeat(40 * 1024 * 1024), tail: 'also kept' });
  assert.ok(framed.bytes <= FRAME_BUDGET, `${framed.bytes} bytes still exceeds the budget`);
  assert.equal(framed.value.keep, 'a sentence');
  assert.equal(framed.value.tail, 'also kept');
  assert.match(framed.value.blob, /rubato: elided \d+ bytes/);
});

test('an elided string is cut beside an emoji, never through it', () => {
  const framed = measure({ blob: `${'가'.repeat(511)}😀${'x'.repeat(4096)}` }, 1024);
  assert.match(framed.value.blob, /rubato: elided/);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(framed.value.blob), 'a lone surrogate was left at the cut');
});

test('a payload of many small strings is not grown by eliding, and wire refuses it', () => {
  const many = Array.from({ length: 2000 }, (_, index) => ({ role: 'user', text: `message ${index} ${'y'.repeat(60)}` }));
  const before = Buffer.byteLength(JSON.stringify(many));
  const framed = measure(many, 4096);
  assert.ok(framed.bytes <= before, `${framed.bytes} bytes grew from ${before}`);
  assert.deepEqual(framed.value, many);
  assert.throws(() => wire(many, 4096), PayloadTooLargeError);
});

test('a transcript larger than one frame opens, and the connection survives it', async (t) => {
  const env = await setup(t);
  const files = new SessionFiles(env.sessionsDir);
  const created = await files.create({ cwd: env.root, title: 'Screenshots' });
  const manager = SessionManager.open(created.file, env.sessionsDir);
  manager.appendMessage({ role: 'assistant', timestamp: Date.now(), content: [
    { type: 'text', text: 'the sentence a person wants to read again' },
    { type: 'image', mimeType: 'image/png', data: 'A'.repeat(40 * 1024 * 1024) },
  ] });
  const client = await env.client();
  const transcript = await client.transcript(created.id);
  const content = transcript.messages.at(-1).content;
  assert.equal(content[0].text, 'the sentence a person wants to read again');
  assert.match(content[1].data, /rubato: elided \d+ bytes/);
  // The same connection still answers: nothing was torn down to deliver this.
  assert.ok((await client.list()).some((session) => session.sessionId === created.id));
  assert.deepEqual(env.errors.map((error) => error.message), []);
});

test('thread pages follow the live branch across equal timestamps without forwarding media or losing delivery receipts', async t => {
  const env = await setup(t);
  const created = await new SessionFiles(env.sessionsDir).create({ cwd: env.root });
  const manager = SessionManager.open(created.file, env.sessionsDir);
  const timestamp = Date.now();
  const pixels = { type: 'image', mimeType: 'image/jpeg', data: 'A'.repeat(PAGE_BYTES + 1) };
  const text = '가'.repeat(Math.floor(PAGE_BYTES / 5));
  const first = manager.appendMessage({ role: 'user', timestamp, rubatoOrigin: 'person', rubatoAppText: text,
    content: [{ type: 'text', text }, pixels] });
  manager.appendMessage({ role: 'assistant', timestamp, content: [{ type: 'text', text: 'discarded' }] });
  manager.branch(first);
  manager.appendMessage({ role: 'toolResult', timestamp, toolName: 'read', content: [pixels] });
  manager.appendMessage({ role: 'assistant', timestamp, content: [{ type: 'text', text },
    { type: 'toolCall', id: 'sent', name: 'reply', arguments: { text: 'delivered' } }] });
  manager.appendMessage({ role: 'toolResult', timestamp, toolName: 'reply', toolCallId: 'sent', content: [] });
  const client = await env.client();
  const page = await client.transcript(created.id, { view: 'thread' });
  assert.ok(page.next);
  const result = await client.threadTranscript(created.id);
  assert.deepEqual(result.messages.map(m => m.role), ['user', 'assistant', 'toolResult']);
  assert.deepEqual(result.messages[0].content, [{ type: 'text', text }]);
  assert.equal(result.messages[0].rubatoOrigin, 'person');
  assert.equal(result.messages[0].rubatoAppText, true);
  assert.equal(result.messages[1].content[1].arguments.text, 'delivered');
  assert.equal(result.messages[2].toolCallId, 'sent');
  assert.equal(JSON.stringify(result).includes('image/jpeg'), false);
  assert.equal(SessionManager.open(created.file, env.sessionsDir).getBranch().find(e => e.id === first).message.content[1].data.length, pixels.data.length);
});

test('a live turn with unencodable text and screenshot-sized events keeps its subscription', async (t) => {
  const env = await setup(t);
  const client = await env.client();
  const session = await client.create({ cwd: env.root, title: 'Live' });
  await client.attach(session.sessionId);
  const states = [];
  const unsubscribe = await client.subscribeSession((state) => states.push(state));
  await client.command({ type: 'prompt', message: 'lone' });
  await until(() => states.some((state) => JSON.stringify(state.events).includes('\uFFFD')));
  await client.command({ type: 'prompt', message: 'screenshots' });
  await until(() => states.some((state) => JSON.stringify(state.events).includes('rubato: elided')));
  const latest = states.at(-1);
  assert.ok(Buffer.byteLength(JSON.stringify(latest.events)) <= EVENTS_BUDGET + 1024 * 1024,
    'the published event window outgrew its budget');
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(JSON.stringify(latest.events)));
  // Still the same attachment, still answering.
  assert.equal((await client.snapshot()).sessionId, session.sessionId);
  await unsubscribe();
  assert.deepEqual(env.errors.map((error) => error.message), []);
});

test('a transcript too large for one reply fails alone, and the connection survives it', async (t) => {
  const env = await setup(t);
  const files = new SessionFiles(env.sessionsDir);
  const created = await files.create({ cwd: env.root, title: 'Long chat' });
  const manager = SessionManager.open(created.file, env.sessionsDir);
  // Over the frame budget in short messages only, as Roo's 68 MB conversation was (2026-12-06).
  const text = 'z'.repeat(400);
  for (let index = 0; index < Math.ceil(FRAME_BUDGET / 400) + 500; index++) {
    manager.appendMessage({ role: index % 2 ? 'assistant' : 'user', timestamp: Date.now(), content: [{ type: 'text', text }] });
  }
  const client = await env.client();
  await assert.rejects(client.transcript(created.id));
  assert.ok((await client.list()).some((session) => session.sessionId === created.id), 'the same connection still answers');
});

test('session control RPCs do not inherit the directory AbortSignal timeout', async () => {
  const signals = [];
  const serverId = '00000000-0000-4000-8000-000000000001';
  const client = new SessionClient({ socketPath: '/tmp/rb-unused.sock', serverId, timeoutMs: 40 });
  client.client = {
    attachment: { serverId, sessionId: 's', attachmentId: 'a' },
    serverId,
    request(_target, _call, signal) { signals.push(signal); return Promise.resolve(null); },
  };
  await client.command({ type: 'get_state' });
  await client.list();
  assert.equal(signals[0], undefined);
  assert.ok(signals[1] instanceof AbortSignal);
});

test('the session list rewires only the rows whose listing changed, and stays what wire gives', async () => {
  const { directoryWire } = await import('../src/host.mjs');
  const wireDirectory = directoryWire();
  const meta = { tags: ['a'] };
  const a = { file: '/s/a.jsonl', id: 'a', name: 'bad \uD800 text', meta, touchedAt: 1 };
  const b = { file: '/s/b.jsonl', id: 'b', name: 'plain', meta, touchedAt: 1 };
  const first = wireDirectory([a, b]);
  assert.deepEqual(first, wire([a, b]));
  const second = wireDirectory([{ ...a }, { ...b, touchedAt: 2 }]);
  assert.equal(second[0], first[0], 'an unchanged listing keeps its wired row');
  assert.notEqual(second[1], first[1]);
  assert.equal(second[1].touchedAt, 2);
  assert.deepEqual(wireDirectory([{ ...b, touchedAt: 2 }]), wire([{ ...b, touchedAt: 2 }]), 'a removed session leaves the list');
});

test('a whole transcript larger than the asker allows is refused from its size, and from `since` it still comes', async (t) => {
  const env = await setup(t);
  const files = new SessionFiles(env.sessionsDir);
  const created = await files.create({ cwd: env.root, title: 'Big' });
  const manager = SessionManager.open(created.file, env.sessionsDir);
  manager.appendMessage({ role: 'user', timestamp: Date.now(), content: [{ type: 'text', text: 'q'.repeat(8192) }] });
  manager.appendMessage({ role: 'assistant', timestamp: Date.now(), content: [{ type: 'text', text: 'newest' }],
    provider: 'anthropic', model: 'claude', stopReason: 'stop' });
  await assert.rejects(files.transcript(created.id, { maxBytes: 4096 }), PayloadTooLargeError);
  assert.equal((await files.transcript(created.id, { maxBytes: 1024 * 1024 })).messages.length, 2, 'under the limit it comes whole');
  const client = await env.client();
  await assert.rejects(client.transcript(created.id, { maxBytes: 4096 }));
  const recent = await client.transcript(created.id, { since: Date.now() - 60_000, maxBytes: 4096 });
  assert.equal(recent.messages.at(-1).content[0].text, 'newest');
  await assert.rejects(client.threadTranscript(created.id, { maxBytes: 4096 }));
  const whole = await client.threadTranscript(created.id);
  const tail = await client.threadTranscript(created.id, { since: recent.since, maxBytes: 4096 });
  assert.deepEqual(tail.messages, whole.messages);
  assert.deepEqual(tail.messages.map(row => row.entryId), recent.messages.map(row => row.entryId));
  assert.equal(tail.messages.at(-1).content[0].text, 'newest');
});
