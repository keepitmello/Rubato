import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile, writeFile, appendFile, realpath, readdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionFiles } from '../src/session-files.mjs';
import { RpcWorker } from '../src/rpc-worker.mjs';
import { startSessionServer } from '../src/host.mjs';
import { SessionClient } from '../src/client.mjs';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createSessionLink, leadAllocationLine, COLD_SEND_TOKENS, DELIVER_REQUEST, LIMITS, TAIL_BYTES } from '../src/session-link.mjs';
import { FOLLOW_PREVIEW_CHARS } from '../src/companion-follow.mjs';
import { SCHEDULED_AGY_ENTRY } from '../src/scheduled-agy.mjs';
import { LEAD_ACK } from '../../pi-runtime/features/session-link/message.mjs';
import { LEAD_ROLE_ENTRY_TYPE } from '../../pi-runtime/features/prompt-rules/role-prompt.mjs';
import { AGY_CACHE_EXPIRY_MS, SESSION_AUTO_COMPACT_ENTRY } from '../../pi-runtime/features/compaction/auto-compact.mjs';
import { CHECKPOINT_NOTE, INIT_ENTRY, MODE_ENTRY, NOTE_ENTRY, initialWindow } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { askFirstText, readSettings } from '../../companion/companion.mjs';
import { companionEnv, companionProfile } from '../../companion/registry.mjs';
import { markRead, readPresence, recordDelivery } from '../../companion/presentations.mjs';
import { buildSessionMessage, parseDelivery, projectWakes } from '../../pi-runtime/features/session-link/message.mjs';
import { installDispatchReminder } from '../../pi-runtime/features/companion-home/dispatch-reminder.mjs';
import { createSessionTools } from '../../pi-runtime/features/session-link/tools.mjs';

const fixture = fileURLToPath(new URL('./fixtures/rpc.mjs', import.meta.url));
const until = async (predicate, message = 'Condition did not settle') => {
  for (let i = 0; i < 400; i++) { if (await predicate()) return; await delay(10); }
  throw new Error(message);
};
const keys = (value) => Object.keys(value).sort();

async function setup(t, { now, startDelayMs = 0, readQuota = async () => '', readAllocationLine = () => '', profile = {}, peerBridge } = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'rb-link-')));
  const sessionsDir = path.join(root, 'sessions');
  const socketPath = path.join(root, 'pi.sock');
  const errors = [];
  const link = createSessionLink({ pollMs: 20, followPollMs: 20, now, readQuota, readAllocationLine, peerBridge });
  const service = await startSessionServer({ socketPath, sessionsDir, idleMs: 5000, pollMs: 50, sessionLink: link,
    workerFactory: (metadata) => {
      const worker = new RpcWorker(metadata, { cliPath: fixture });
      // A slow load, to hold an attach in flight deliberately.
      if (startDelayMs) { const start = worker.start.bind(worker); worker.start = async () => { await delay(startDelayMs); return start(); }; }
      return worker;
    }, onError: (error) => errors.push(error) });
  // Automatic companion picks must use the test worker's catalog, not the developer's accounts.
  const allocation = path.join(root, 'agent-allocation.json');
  await writeFile(allocation, JSON.stringify({ version: 1, seats: {
    leadMain: { models: [{ model: 'fixture/deep', effort: 'high' }] },
    leadLight: { models: [{ model: 'fixture/local', effort: 'off' }] },
  } }));
  link.bind({ host: service.host, sessionsDir, socketPath, serverId: service.serverId,
    env: { ...process.env, RUBATO_T3_BRIDGE_PATH: path.join(root, 'bridge.json'), ...profile, RUBATO_AGENT_ALLOCATION_CONFIG: allocation,
      get RUBATO_COMPANIONS_FILE() { return process.env.RUBATO_COMPANIONS_FILE; } } });
  const clients = [];
  t.after(async () => {
    link.close();
    await Promise.all(clients.map((client) => client.close()));
    await service.close();
    // A worker can land its last session write just after close; retry instead of failing on ENOTEMPTY.
    await rm(root, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  });
  const files = new SessionFiles(sessionsDir);
  const row = (id) => service.host.directory.value.sessions.find((item) => item.sessionId === id);
  const listed = (id) => until(() => row(id), `session ${id} never reached the directory`);
  const make = async (title, options = {}) => { const created = await files.create({ cwd: root, title, ...options }); await listed(created.id); return created; };
  const client = async () => {
    const instance = await new SessionClient({ socketPath, serverId: service.serverId }).connect();
    clients.push(instance); return instance;
  };
  const deliveries = (id) => service.host.getSessionWorker(id)
    .request({ type: 'extension_request', name: 'fixture.session-link.deliveries' });
  return { root, sessionsDir, socketPath, service, host: service.host, link, api: link.api, row, listed, make, client, deliveries, errors };
}

const stamp = () => new Date().toISOString();

async function peerSetup(t) {
  const calls = [];
  const local = { environmentId: 'here', projectId: 'local' };
  const preferred = { environmentId: 'there', projectId: 'remote' };
  const peer = { environmentId: preferred.environmentId, label: 'oci-rubato', canDelegate: true, status: 'reachable',
    providers: [{ providerInstanceId: 'other', models: ['fixture/deep'] },
      { providerInstanceId: 'rubato', models: ['provider/default', 'fixture/deep', 'agy/agy-rubato-lead/gemini-4-neon'] }] };
  const location = { members: [local, preferred], preferred };
  const directory = { primaryEnvironmentId: local.environmentId, environments: [peer], projects: [], workLocations: [location] };
  const results = { projects: directory, delegate: { taskId: 'first', remoteChild: { ...preferred, threadId: 'thread' }, status: 'running' },
    status: { status: 'running' }, read_thread: { items: [{ itemId: 'reply', type: 'assistant_message', text: 'Verified.' }] },
    send_thread: { taskId: 'second', delivery: 'started', status: 'running', messageId: 'sent' }, cancel: { status: 'cancel_requested' } };
  const peerBridge = async (action, body) => {
    calls.push({ action, body });
    return { ok: true, data: results[action] };
  };
  const env = await setup(t, { peerBridge });
  directory.projects.push({ ...local, workspaceRoot: env.root }, { ...preferred, workspaceRoot: '/remote/repo' });
  return { ...env, peerBridge, directory, location, results, calls, peer };
}

test('preferred work location: companion role, goal, AGY alias, durable handle and follow-up task ownership', async t => {
  const { api, root, service, sessionsDir, socketPath, make, calls, results, peerBridge } = await peerSetup(t);
  const previous = process.env.RUBATO_COMPANIONS_FILE;
  process.env.RUBATO_COMPANIONS_FILE = path.join(root, 'companions.json');
  t.after(() => { if (previous === undefined) delete process.env.RUBATO_COMPANIONS_FILE; else process.env.RUBATO_COMPANIONS_FILE = previous; });
  await writeFile(process.env.RUBATO_COMPANIONS_FILE, JSON.stringify({ companions: [{ id: 'roo', home: root, title: 'Roo', memoryAgent: 'roo' }] }));
  await mkdir(path.join(root, 'prompt', 'lead-roles'), { recursive: true });
  await writeFile(path.join(root, 'prompt', 'lead-roles', 'ops.md'), 'Operations duties.');
  const { id: from } = await make('Roo', { companion: true, companionId: 'roo' });
  const { sessionId } = await api.create({ from, cwd: `${root}/./prompt/`, title: 'Deploy', text: 'Check deployment.',
    role: 'ops', goal: true, model: 'agy/gemini-4-neon' });
  assert.deepEqual(calls.map(c => c.action), ['projects', 'delegate']);
  const { task, ...body } = calls[1].body;
  assert.deepEqual(body, { sessionId: from, projectId: 'remote', environmentId: 'there', title: 'Deploy',
    model: 'agy/agy-rubato-lead/gemini-4-neon', providerInstanceId: 'rubato', background: true });
  assert.match(task, /^Operations duties\.\n\n.*autonomously.*blocked.*\n\n.*"prompt".*\n\nCheck deployment\.$/);
  assert.equal(service.host.directory.value.sessions.length, 1);
  assert.equal((await api.list({ query: 'oci', cwd: path.join(root, 'prompt') })).sessions[0].sessionId, sessionId);
  assert.ok(!calls.some(c => c.action === 'status'), 'listing must not acknowledge the parent completion wake');
  const read = await api.read({ sessionId });
  assert.equal(read.messages[0].text, 'Verified.');
  assert.deepEqual(calls.at(-1).body, { remoteThreadId: 'thread', environmentId: 'there', limit: LIMITS.readDefault });
  const running = await api.wait({ targets: [{ sessionId }], timeoutMs: 0 });
  assert.equal(running.timedOut, true);
  results.status = { status: 'completed', summary: 'Verified.' };
  const done = await api.wait({ targets: [{ sessionId, afterCursor: running.polls[0].cursor }], timeoutMs: 0 });
  assert.equal(done.wake.latestAssistant.text, 'Verified.');
  assert.equal((await api.wait({ targets: [{ sessionId, afterCursor: done.wake.cursor }], timeoutMs: 0 })).timedOut, true);
  const sent = await api.send({ from, to: sessionId, text: 'Check again.' });
  assert.equal(sent.to.sessionId, sessionId);
  assert.deepEqual(calls.at(-1).body, { sessionId: from, remoteThreadId: 'thread', environmentId: 'there', message: 'Check again.' });
  const restarted = createSessionLink({ peerBridge });
  restarted.bind({ host: service.host, sessionsDir, socketPath, serverId: service.serverId });
  t.after(() => restarted.close());
  results.status = { status: 'waiting', hasPendingQuestion: true };
  assert.equal((await restarted.wait({ targets: [{ sessionId, afterCursor: sent.cursor }], timeoutMs: 0 })).wake.reason, 'needs-attention');
  assert.deepEqual(calls.at(-1), { action: 'status', body: { sessionId: from, taskId: 'second' } });
  assert.equal((await restarted.stop({ from, sessionId })).stopped, true);
  assert.deepEqual(calls.at(-1), { action: 'cancel', body: { sessionId: from, taskId: 'second' } });
});

test('preferred work location: exact project, tier, remote-only model, missing model and external lead', async t => {
  const { root, api, link, calls, make } = await peerSetup(t);
  const { id: from } = await make('Lead');
  await api.create({ from, cwd: root, text: 'tier', tier: 'main' });
  assert.equal(calls.at(-1).body.model, 'fixture/deep');
  assert.equal(calls.at(-1).body.providerInstanceId, 'rubato');
  const tool = createSessionTools(() => api).find(t => t.name === 'session_create');
  const ctx = { cwd: root, sessionManager: { getSessionId: () => from }, modelRegistry: { getAvailable: () => [] } };
  await tool.execute('id', { text: 'remote only', model: 'fixture/deep' }, undefined, undefined, ctx);
  assert.equal(calls.at(-1).body.model, 'fixture/deep');
  const actor = { threadId: 'acp', sessionId: 'acp', cwd: root };
  await link.fromExternalLead(actor, 'create', { cwd: root, text: 'missing', model: 'other/missing' });
  assert.equal(calls.at(-1).body.model, 'provider/default');
  assert.equal(calls.at(-1).body.sessionId, actor.threadId);
});

test('preferred work location: local override skips discovery, unrelated prefix, nested project and local preference stay local', async t => {
  const { root, api, directory, location, calls, make, row } = await peerSetup(t);
  const { id: from } = await make('Lead');
  const local = async (cwd, text, options) => assert.ok(row((await api.create({ from, cwd, text, ...options })).sessionId));
  await local(root, 'override', { local: true });
  assert.equal(calls.length, 0);
  directory.projects[0].workspaceRoot = root.slice(0, -1);
  await local(root, 'prefix');
  directory.projects[0].workspaceRoot = root;
  directory.projects.push({ environmentId: 'here', projectId: 'inner', workspaceRoot: path.join(root, 'sessions') });
  await local(path.join(root, 'sessions'), 'nested');
  location.preferred = location.members[0];
  await local(root, 'local preferred');
  assert.ok(calls.every(c => c.action === 'projects'));
  const tool = createSessionTools(() => api).find(t => t.name === 'session_create');
  await assert.rejects(tool.execute('id', { text: 'wrong', model: 'fixture/unknown' }, undefined, undefined,
    { cwd: root, sessionManager: { getSessionId: () => from }, modelRegistry: { getAvailable: () => [] } }), /not available/);
});

test('preferred work location refuses offline, read-only or missing target without a local fork', async t => {
  const { root, api, directory, peer, make, calls, host } = await peerSetup(t);
  const { id: from } = await make('Lead');
  for (const state of [{ status: 'offline' }, { status: 'reachable', canDelegate: false }, { canDelegate: true }]) {
    Object.assign(peer, state);
    if (peer.canDelegate && peer.status === 'reachable') directory.projects.pop();
    await assert.rejects(api.create({ from, cwd: root, text: 'no fork' }), /oci-rubato.*local: true/);
  }
  assert.equal(host.directory.value.sessions.length, 1);
  assert.ok(calls.every(c => c.action === 'projects'));
});

test('a rejected peer launch never retries locally and releases duplicate admission for a deliberate retry', async t => {
  const { root, api, results, make, host } = await peerSetup(t);
  const { id: from } = await make('Lead');
  const request = { from, cwd: root, text: 'check' };
  const started = results.delegate;
  results.delegate = {};
  await assert.rejects(api.create(request), /oci-rubato.*no thread or task ID/);
  assert.equal(host.directory.value.sessions.length, 1);
  results.delegate = started;
  assert.equal((await api.create(request)).machine, 'oci-rubato');
});
const user = (text) => ({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() } });
const assistant = (text, { stopReason = 'stop', tools = [] } = {}) => ({ type: 'message', message: { role: 'assistant',
  content: [...(text ? [{ type: 'text', text }] : []), ...tools.map((name, i) => ({ type: 'toolCall', id: `call-${i}`, name, arguments: {} }))],
  stopReason, provider: 'fixture', model: 'local', timestamp: Date.now() } });
const toolResult = (text) => ({ type: 'message', message: { role: 'toolResult', toolCallId: 'call-0', toolName: 'read',
  content: [{ type: 'text', text }], isError: false, timestamp: Date.now() } });

/** A transcript written the way Pi writes one: header, then entries chained by parentId. */
async function writeSession(dir, cwd, entries) {
  const id = randomUUID();
  const timestamp = stamp();
  const file = path.join(dir, `${timestamp.replace(/[:.]/g, '-')}_${id}.jsonl`);
  let parentId = null;
  const chained = entries.map((entry, index) => {
    const value = { id: `e${index}`, parentId, timestamp, ...entry };
    parentId = value.id;
    return value;
  });
  await writeFile(file, [{ type: 'session', version: 3, id, timestamp, cwd }, ...chained].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  return { id, file, entries: chained };
}

test('clock, scheduler and lead notices preserve the receiving room’s read cursor on both routes; ordinary sessions stay private', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-presence-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const profile = { HOME: home, RUBATO_DEFAULT_COMPANION_HOME: home, RUBATO_COMPANION_HOME: home };
  const { link, make, deliveries } = await setup(t, { profile });
  const { id: to } = await make('Segno', { companion: true });
  const lead = await make('Lead');
  recordDelivery(profile);
  for (const what of ['heartbeat', 'schedule']) await link.wake({ to, what, text: 'clock' });
  await link.wake({ to: lead.id, what: 'schedule', text: 'plain' });
  assert.equal((await deliveries(lead.id))[0].data.text, 'plain');
  const read = markRead(readPresence(profile).asOf, profile);
  await link.notice({ to, text: 'Finished its turn.\n\nIts answer:\n빌드 성공' });
  const received = await deliveries(to);
  assert.equal(received.length, 3, 'markRead must not send a message');
  for (const native of [false, true]) {
    const projected = received.map(({ data }) => {
      const message = { role: 'custom', timestamp: Date.now(), ...buildSessionMessage(parseDelivery(data), { companion: true }) };
      const { content } = projectWakes([message], { native, companion: true }).at(-1);
      return Array.isArray(content) ? content[0].text : content;
    });
    for (const wake of projected.slice(0, 2)) assert.match(wake, /lastReadAt=0 lastUserMessageAt=0 unread=1 asOf=\d+/);
    assert.match(projected[2], new RegExp(`빌드 성공[\\s\\S]+lastReadAt=${read.lastReadAt} lastUserMessageAt=0 unread=0`));
    assert.doesNotMatch(projected[2], /reply|notify|push/i);
  }
});

test('the extension-facing object has exactly its fourteen methods and refuses until the engine binds it', async () => {
  const link = createSessionLink();
  assert.deepEqual(keys(link.api), ['cacheWarming', 'channel', 'companionSettings', 'create', 'fork', 'list', 'read', 'remove', 'rename', 'search', 'send', 'stop', 'telegramSend', 'wait']);
  assert.ok(Object.isFrozen(link.api));
  for (const name of Object.keys(link.api)) {
    await assert.rejects(link.api[name]({}), /session link is not available in this process/);
  }
});

test('list: frozen row shape, live sessions first, query and cwd filters, limit with truncation', async (t) => {
  const env = await setup(t);
  const alpha = await env.make('Alpha report');
  const beta = await env.make('Beta notes');
  const gamma = await env.make('Gamma');
  const other = path.join(env.root, 'other');
  await (await import('node:fs/promises')).mkdir(other);
  const elsewhere = await new SessionFiles(env.sessionsDir).create({ cwd: other, title: 'Elsewhere' });
  await env.listed(elsewhere.id);
  const client = await env.client();
  await client.attach(alpha.id);
  await until(() => env.row(alpha.id).runtimeId);

  const all = await env.api.list();
  assert.deepEqual(keys(all), ['sessions', 'truncated']);
  assert.equal(all.truncated, false);
  assert.deepEqual(keys(all.sessions[0]), ['cache', 'contextTokens', 'cwd', 'live', 'messageCount', 'sessionId', 'status', 'title', 'updatedAt']);
  assert.equal(all.sessions[0].sessionId, alpha.id, 'the loaded session comes first');
  assert.equal(all.sessions[0].live, true);
  assert.equal(all.sessions.find((item) => item.sessionId === beta.id).live, false);
  assert.equal(all.sessions.find((item) => item.sessionId === beta.id).status, 'stored');

  assert.deepEqual((await env.api.list({ query: 'beta NOTES' })).sessions.map((item) => item.sessionId), [beta.id]);
  assert.deepEqual((await env.api.list({ query: gamma.id.slice(0, 13) })).sessions.map((item) => item.sessionId), [gamma.id]);
  assert.deepEqual((await env.api.list({ cwd: other })).sessions.map((item) => item.sessionId), [elsewhere.id]);
  const limited = await env.api.list({ limit: 2 });
  assert.equal(limited.sessions.length, 2);
  assert.equal(limited.truncated, true);
  assert.equal((await env.api.list({ limit: 500 })).sessions.length, 4, 'limit is capped, not refused');
});

test('list: a companion conversation answers to its names and to "companion", so a lead told about 세뇨 finds it', async (t) => {
  const previous = process.env.RUBATO_COMPANIONS_FILE;
  process.env.RUBATO_COMPANIONS_FILE = path.join(tmpdir(), `rb-no-registry-${randomUUID()}.json`);
  t.after(() => { if (previous === undefined) delete process.env.RUBATO_COMPANIONS_FILE; else process.env.RUBATO_COMPANIONS_FILE = previous; });
  const env = await setup(t);
  // Search includes cwd. Keep the checkout name out of both candidates.
  const cwd = path.parse(env.root).root;
  const segno = await env.make('Chats', { companion: true, cwd });
  const lead = await env.make('Lead', { cwd });
  const { title, aliases } = companionProfile('segno');
  assert.ok(aliases.length > 0);
  for (const query of [...aliases, title.toLowerCase(), 'Companion'])
    assert.deepEqual((await env.api.list({ query })).sessions.map((item) => item.sessionId), [segno.id], query);
  const rows = (await env.api.list()).sessions;
  assert.equal(rows.find((item) => item.sessionId === segno.id).companion, [title, ...aliases].join(' / '));
  assert.equal('companion' in rows.find((item) => item.sessionId === lead.id), false, 'other rows keep their shape');
});

test('read: frozen shape, visible roles only, tool names without tool output, bounded and truncated text', async (t) => {
  const env = await setup(t);
  const session = await writeSession(env.sessionsDir, env.root, [
    { type: 'session_info', name: 'Readable' },
    user('first question'),
    assistant('let me look', { stopReason: 'toolUse', tools: ['read', 'bash'] }),
    toolResult('SECRET TOOL OUTPUT'),
    assistant('x'.repeat(50)),
    { type: 'custom_message', customType: 'rubato-session-message', content: 'model-facing envelope', display: true,
      details: { v: 1, messageId: 'm1', kind: 'message', from: { sessionId: 'a', title: 'A', cwd: '/' }, text: 'hello from A' } },
    { type: 'custom_message', customType: 'rubato-runtime:wake', content: 'wake', display: false },
  ]);
  await env.listed(session.id);
  const result = await env.api.read({ sessionId: session.id, maxCharsPerMessage: 12 });
  assert.deepEqual(keys(result), ['messages', 'session', 'truncated']);
  assert.deepEqual(keys(result.session), ['cache', 'contextTokens', 'cwd', 'messageCount', 'model', 'sessionId', 'status', 'title', 'updatedAt']);
  assert.equal(result.session.title, 'Readable');
  assert.equal(result.session.model, 'fixture/local');
  assert.equal(result.session.status, 'stored');
  assert.equal(result.truncated, false);
  assert.deepEqual(result.messages.map((message) => message.role), ['user', 'assistant', 'assistant', 'session-message']);
  assert.deepEqual(keys(result.messages[0]), ['at', 'entryId', 'isFinal', 'role', 'text', 'toolCalls']);
  assert.deepEqual(result.messages[1].toolCalls, ['read', 'bash']);
  assert.equal(result.messages[1].isFinal, false);
  assert.equal(result.messages[2].isFinal, true);
  assert.equal(result.messages[2].text, 'x'.repeat(12) + '…');
  assert.equal(result.messages[3].text, 'hello from A', 'a session message reads as what its sender wrote');
  assert.ok(!JSON.stringify(result).includes('SECRET TOOL OUTPUT'));
  assert.equal(env.host.metrics.runtimeStarts, 0, 'reading never loads the target');

  const recent = await env.api.read({ sessionId: session.id, messages: 2 });
  assert.deepEqual(recent.messages.map((message) => message.entryId), ['e4', 'e5'], 'oldest first, newest kept');
  assert.equal(recent.truncated, true);
  await assert.rejects(env.api.read({ sessionId: 'missing' }), { code: 'unknown_session' });
});

test('send loads a stored target through the router and delivers the frozen data exactly once', async (t) => {
  const env = await setup(t);
  const a = await env.make('Sender A');
  const b = await env.make('Target B');
  assert.equal(env.host.metrics.runtimeStarts, 0);
  const result = await env.api.send({ from: a.id, to: b.id, text: 'please check the build', messageId: 'msg-1' });
  assert.deepEqual(keys(result), ['cursor', 'delivery', 'duplicate', 'messageId', 'state', 'to']);
  assert.deepEqual(keys(result.to), ['sessionId', 'status', 'title']);
  assert.equal(result.messageId, 'msg-1');
  assert.equal(result.to.sessionId, b.id);
  assert.equal(result.to.title, 'Target B');
  assert.equal(env.host.metrics.runtimeStarts, 1, 'only the target was loaded');
  assert.equal(env.host.getSessionWorker(a.id), undefined, 'the sender is not loaded to resolve its name');
  assert.deepEqual(await env.deliveries(b.id), [{ mode: 'turn', data: { v: 1, messageId: 'msg-1', kind: 'message',
    from: { sessionId: a.id, title: 'Sender A', cwd: env.root }, text: 'please check the build', mode: 'steer' } }]);
  await until(() => env.row(b.id).attachments === 0, 'the delivery attachment was not released');

  const second = await env.api.send({ from: a.id, to: b.id, text: 'another' });
  assert.match(second.messageId, /^[0-9a-f-]{36}$/, 'a message id is generated when omitted');
  assert.notEqual(second.messageId, 'msg-1');
});

test('a running target is steered in its existing runtime, not woken again or loaded twice', async (t) => {
  const env = await setup(t);
  const a = await env.make('A');
  const b = await env.make('B');
  const client = await env.client();
  await client.attach(b.id);
  const before = await client.snapshot();
  await client.command({ type: 'prompt', message: 'background' });
  await until(() => env.row(b.id).status === 'running');
  const result = await env.api.send({ from: a.id, to: b.id, text: 'mid-turn note' });
  assert.equal(result.to.status, 'running');
  const delivered = await env.deliveries(b.id);
  assert.deepEqual(delivered.map((item) => item.mode), ['steer']);
  assert.equal(env.host.metrics.runtimeStarts, 1);
  assert.equal((await client.snapshot()).runtimeId, before.runtimeId);
  await client.command({ type: 'abort' });
});

test('wait: frozen shape, wakes on a completed turn, ignores the same turn after its cursor', async (t) => {
  const env = await setup(t);
  const a = await env.make('A');
  const b = await env.make('B');
  await env.api.send({ from: a.id, to: b.id, text: 'do the thing' });
  const woke = await env.api.wait({ targets: [{ sessionId: b.id }], timeoutMs: 10000 });
  assert.deepEqual(keys(woke), ['polls', 'timedOut', 'wake']);
  assert.equal(woke.timedOut, false);
  assert.deepEqual(keys(woke.wake), ['cursor', 'latestAssistant', 'reason', 'sessionId', 'status']);
  assert.equal(woke.wake.reason, 'completed');
  assert.equal(woke.wake.status, 'idle');
  assert.equal(woke.wake.latestAssistant.text, 'reply: do the thing');
  assert.equal(woke.polls.length, 1);
  assert.equal(woke.polls[0].changed, true);
  assert.equal(woke.polls[0].cursor, woke.wake.cursor);

  const again = await env.api.wait({ targets: [{ sessionId: b.id, afterCursor: woke.wake.cursor }], timeoutMs: 0 });
  assert.deepEqual(again, { timedOut: true, wake: null, polls: [{ sessionId: b.id, cursor: woke.wake.cursor, changed: false, status: 'idle',
    latestAssistant: woke.wake.latestAssistant }] });

  await assert.rejects(env.api.wait({ targets: [] }), { code: 'invalid' });
  await assert.rejects(env.api.wait({ targets: Array.from({ length: 9 }, () => ({ sessionId: b.id })) }), { code: 'invalid' });
  await assert.rejects(env.api.wait({ targets: [{ sessionId: b.id, afterCursor: 'garbage' }], timeoutMs: 0 }), { code: 'invalid' });
});

test('wait: streaming commentary does not wake, a question asked while it waits does, once per question', async (t) => {
  const env = await setup(t);
  const b = await env.make('B');
  const client = await env.client();
  await client.attach(b.id);
  await client.command({ type: 'prompt', message: 'background' });
  await until(() => env.row(b.id).status === 'running');
  const file = (await env.host.resolveSession(b.id)).file;
  const last = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).at(-1);
  await appendFile(file, JSON.stringify({ id: 'commentary', parentId: last.id, timestamp: stamp(), ...assistant('still reading files') }) + '\n');
  const quiet = await env.api.wait({ targets: [{ sessionId: b.id }], timeoutMs: 300 });
  assert.equal(quiet.timedOut, true);
  assert.equal(quiet.wake, null);
  assert.equal(quiet.polls[0].status, 'running');
  assert.deepEqual(quiet.polls[0].latestAssistant, { entryId: 'commentary', text: 'still reading files' });
  await client.command({ type: 'abort' });
  await until(() => env.row(b.id).status === 'idle');

  const worker = env.host.getSessionWorker(b.id);
  const listening = worker.listenerCount('event');
  // The commentary above is now this idle target's latest answer; the cursor says it was seen.
  const asking = env.api.wait({ targets: [{ sessionId: b.id, afterCursor: quiet.polls[0].cursor }], timeoutMs: 5000 });
  await until(() => worker.listenerCount('event') > listening, 'the wait never listened to the live worker');
  await client.command({ type: 'prompt', message: 'question' });
  const asked = await asking;
  assert.equal(asked.wake?.reason, 'needs-attention');
  assert.equal(env.row(b.id).status, 'running', 'the directory alone cannot see the question');
  assert.equal(env.row(b.id).attachments, 1, 'only the test client is attached: the waiter never attaches');
  const same = await env.api.wait({ targets: [{ sessionId: b.id, afterCursor: asked.wake.cursor }], timeoutMs: 200 });
  assert.equal(same.timedOut, true, 'the same question does not wake twice');
  assert.equal(worker.listenerCount('event'), listening, 'each wait lets go of the worker');
  await client.reply({ id: 'question-1', value: 'yes' });
});

test('fork copies only completed history next to its source; a running turn and its partial answer stay behind', async (t) => {
  const env = await setup(t);
  const source = await writeSession(env.sessionsDir, env.root, [
    user('first'),
    assistant('first answer'),
    { type: 'session_info', name: 'Source title' },
    user('second, still running'),
    assistant('working on it', { stopReason: 'toolUse', tools: ['bash'] }),
    toolResult('partial output'),
  ]);
  await env.listed(source.id);
  const original = await readFile(source.file, 'utf8');
  const forked = await env.api.fork({ sessionId: source.id });
  assert.deepEqual(keys(forked), ['copiedMessages', 'cwd', 'sessionId', 'title']);
  assert.equal(forked.copiedMessages, 2);
  assert.equal(forked.title, 'Source title');
  assert.equal(forked.cwd, env.root);
  assert.equal(await readFile(source.file, 'utf8'), original, 'the source is never rewritten');
  const name = (await readdir(env.sessionsDir)).find((file) => file.endsWith(`_${forked.sessionId}.jsonl`));
  assert.match(name, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_/, "Pi's own file naming");
  const [header, ...entries] = (await readFile(path.join(env.sessionsDir, name), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(header.type, 'session');
  assert.equal(header.id, forked.sessionId);
  assert.equal(header.parentSession, source.file);
  assert.deepEqual(entries.map((entry) => entry.id), ['e0', 'e1', 'e2']);
  assert.deepEqual(entries.map((entry) => entry.parentId), [null, 'e0', 'e1']);
  assert.equal(env.host.metrics.runtimeStarts, 0, 'forking without a message loads nothing');
  await until(() => env.row(forked.sessionId), 'the fork is published in the directory');

  const withText = await env.api.fork({ sessionId: source.id, text: 'continue from here' });
  const delivered = await env.deliveries(withText.sessionId);
  assert.deepEqual(delivered.map((item) => [item.mode, item.data.kind, item.data.from.sessionId, item.data.text]),
    [['turn', 'message', source.id, 'continue from here']]);
});

test('create makes a conversation in the folder and delivers its first message as kind create', async (t) => {
  const env = await setup(t);
  const a = await env.make('Maker');
  const created = await env.api.create({ from: a.id, cwd: env.root, title: 'Made for you', text: 'start here' });
  assert.deepEqual(keys(created), ['cwd', 'sessionId', 'status', 'title']);
  assert.equal(created.title, 'Made for you');
  assert.equal(created.cwd, env.root);
  const delivered = await env.deliveries(created.sessionId);
  assert.deepEqual(delivered.map((item) => [item.data.kind, item.data.from.title, item.data.text]), [['create', 'Maker', 'start here']]);
  assert.ok(env.row(created.sessionId), 'published without waiting for a directory poll');
  await assert.rejects(env.api.create({ from: a.id, cwd: env.root, text: 'start here' }), { code: 'duplicate' });
  await assert.rejects(env.api.create({ from: a.id, cwd: 'relative', text: 'x' }), { code: 'invalid' });
});

test('an external lead gets one automatic report for create, send and fork, bound outside model arguments', async (t) => {
  const env = await setup(t);
  const client = await env.client();
  const origin = { threadId: 'app-parent', runId: 'app-run' };
  const call = (name, args, from = origin) => client.externalLeadTool(env.root, name, args, 10_000, from);
  const created = await call('create', { cwd: env.root, text: 'instant first', from: 'forged',
    origin: { threadId: 'wrong-parent', runId: 'wrong-run' } });
  assert.equal(created.background, true);
  assert.match(created.next, /Do not wait or poll/);
  await until(async () => (await env.host.threadRequests.pending()).length === 1);
  let requests = await env.host.threadRequests.pending();
  assert.equal(requests[0].threadId, origin.threadId);
  assert.equal(requests[0].runId, origin.runId);
  assert.equal(requests[0].sessionId, created.sessionId);
  assert.match(requests[0].text, /reply: instant first/);
  await delay(80);
  assert.equal((await env.host.threadRequests.pending()).length, 1);
  await env.host.threadRequests.settle(requests.map(item => item.id));
  const nextOrigin = { ...origin, runId: 'next-run' };
  // Regular app leads receive the result in this notice, without a companion's full-answer file.
  const nextAnswer = 'instant ' + 'Build step passed. '.repeat(45) + 'Release remains blocked.';
  assert.ok(nextAnswer.length > 700 && nextAnswer.length < LIMITS.charsDefault);
  assert.equal((await call('send', { to: created.sessionId, text: nextAnswer }, nextOrigin)).background, true);
  await until(async () => (await env.host.threadRequests.pending()).length === 1);
  requests = await env.host.threadRequests.pending();
  assert.equal(requests[0].runId, nextOrigin.runId);
  assert.ok(requests[0].text.includes('reply: ' + nextAnswer), requests[0].text);
  await env.host.threadRequests.settle(requests.map(item => item.id));
  const forked = await call('fork', { sessionId: created.sessionId, text: 'instant fork' });
  assert.equal(forked.background, true);
  await until(async () => (await env.host.threadRequests.pending()).length === 1);
  assert.equal((await env.host.threadRequests.pending())[0].sessionId, forked.sessionId);
  await assert.rejects(call('send', { to: created.sessionId, text: 'wrong' },
    { threadId: 'another-parent', runId: 'run' }), /another thread/);
  await assert.rejects(call('send', { to: created.sessionId, text: 'bad origin' },
    { threadId: origin.threadId, runId: '' }), /Invalid external origin/);
  await env.host.threadRequests.settle((await env.host.threadRequests.pending()).map(item => item.id));
  const unbound = await call('create', { cwd: env.root, text: 'instant unbound',
    origin: { threadId: origin.threadId, runId: 'forged' } }, null);
  assert.equal(unbound.background, false);
  await delay(100);
  assert.deepEqual(await env.host.threadRequests.pending(), [], 'model arguments do not install a wake');
});

test('create selects the model and effort before the first message, and reports what took effect', async (t) => {
  const env = await setup(t);
  const a = await env.make('Maker');
  const created = await env.api.create({ from: a.id, cwd: env.root, title: 'Deep', text: 'think hard', model: 'fixture/deep', thinking: 'max' });
  assert.deepEqual(keys(created), ['cwd', 'model', 'sessionId', 'status', 'thinking', 'title']);
  assert.equal(created.model, 'fixture/deep');
  assert.equal(created.thinking, 'high', 'an effort the model lacks drops to its nearest one, and the answer says so');
  const worker = env.host.getSessionWorker(created.sessionId);
  assert.deepEqual((await worker.request({ type: 'get_state' })).model, { provider: 'fixture', id: 'deep' }, 'the runtime that got the first message runs on it');
  assert.deepEqual((await env.deliveries(created.sessionId)).map((item) => item.data.text), ['think hard']);

  const effortOnly = await env.api.create({ from: a.id, cwd: env.root, text: 'default model', thinking: 'low' });
  assert.equal(effortOnly.model, 'fixture/local');
  assert.equal(effortOnly.thinking, 'off');

  await assert.rejects(env.api.create({ from: a.id, cwd: env.root, text: 'x', model: 'deep' }), { code: 'invalid', message: /provider\/model-id/ });
  await assert.rejects(env.api.create({ from: a.id, cwd: env.root, text: 'y', thinking: 'huge' }), { code: 'invalid', message: /thinking must be one of/ });
  const filesBeforeCompanionRoute = (await readdir(env.sessionsDir)).length;
  await assert.rejects(
    env.api.create({ from: a.id, cwd: env.root, text: 'companion route', model: 'rubato-companion-acp-roo/gemini-4-neon-medium' }),
    { code: 'invalid', message: /companion-only internal route/ },
  );
  assert.equal((await readdir(env.sessionsDir)).length, filesBeforeCompanionRoute, 'refusing a companion-only internal route creates no empty conversation');
  await assert.rejects(env.api.create({ from: a.id, cwd: env.root, text: 'z', model: 'fixture/missing' }),
    { code: 'invalid', message: /but its first message was not delivered: could not select fixture\/missing: Model not found/ });
  // Failed delivery releases the duplicate guard so retrying immediately with a valid model succeeds.
  const retried = await env.api.create({ from: a.id, cwd: env.root, text: 'z', model: 'fixture/deep' });
  assert.equal(retried.model, 'fixture/deep');
  assert.deepEqual((await env.deliveries(retried.sessionId)).map((item) => item.data.text), ['z']);

  // Presented catalog aliases (e.g. cursor/grok-4.7) resolve to their live launch model (cursor/grok-4.7-high-fast).
  const cursorGrok = await env.api.create({ from: a.id, cwd: env.root, text: 'fast grok', model: 'cursor/grok-4.7' });
  assert.equal(cursorGrok.model, 'cursor/grok-4.7-high-fast');
});

test('safety: oversized text, self-send, unknown target, duplicate and rate limits are refused before delivery', async (t) => {
  let clock = 1_000_000;
  const env = await setup(t, { now: () => clock });
  const a = await env.make('A');
  const targets = [await env.make('T0'), await env.make('T1'), await env.make('T2'), await env.make('T3')];
  const b = targets[0];
  await assert.rejects(env.api.send({ from: a.id, to: b.id, text: 'x'.repeat(LIMITS.textChars + 1) }), { code: 'too_long' });
  await assert.rejects(env.api.send({ from: a.id, to: b.id, text: '   ' }), { code: 'invalid' });
  await assert.rejects(env.api.send({ from: a.id, to: a.id, text: 'me' }), { code: 'self_send' });
  await assert.rejects(env.api.send({ from: a.id, to: 'no-such-session', text: 'hi' }), { code: 'unknown_session' });
  assert.equal(env.host.metrics.runtimeStarts, 0, 'refusals load nothing');

  await env.api.send({ from: a.id, to: b.id, text: 'x'.repeat(LIMITS.textChars) });
  await env.api.send({ from: a.id, to: b.id, text: 'same' });
  await assert.rejects(env.api.send({ from: a.id, to: b.id, text: 'same' }), { code: 'duplicate' });
  clock += LIMITS.duplicateMs;
  await env.api.send({ from: a.id, to: b.id, text: 'same' });
  for (let i = 3; i < LIMITS.pairPerMinute; i++) await env.api.send({ from: a.id, to: b.id, text: `pair ${i}` });
  await assert.rejects(env.api.send({ from: a.id, to: b.id, text: 'one too many' }), { code: 'rate_limited' });
  assert.equal((await env.deliveries(b.id)).length, LIMITS.pairPerMinute);

  let sent = LIMITS.pairPerMinute;
  for (const target of targets.slice(1)) {
    for (let i = 0; i < LIMITS.pairPerMinute && sent < LIMITS.senderPerMinute; i++, sent++)
      await env.api.send({ from: a.id, to: target.id, text: `spread ${i}` });
  }
  await assert.rejects(env.api.send({ from: a.id, to: targets[3].id, text: 'over the sender limit' }), { code: 'rate_limited' });
  clock += LIMITS.windowMs;
  await env.api.send({ from: a.id, to: b.id, text: 'a minute later' });
});

// ── Review fixes ────────────────────────────────────────────────────────────────

const sessionMessage = (messageId, text, display = true) => ({ type: 'custom_message', customType: 'rubato-session-message',
  content: `envelope for ${text}`, display, details: { v: 1, messageId, kind: 'message', from: { sessionId: 'a', title: 'A', cwd: '/' }, text } });

test('the read-only transcript keeps received session messages in the live shape; Pi\'s own custom messages come hidden', async (t) => {
  const env = await setup(t);
  const session = await writeSession(env.sessionsDir, env.root, [
    user('hi'),
    sessionMessage('m1', 'hello from A'),
    { type: 'custom_message', customType: 'rubato-runtime:wake', content: 'wake', display: true },
    sessionMessage('m2', 'hidden', false),
    assistant('answer'),
  ]);
  await env.listed(session.id);
  const client = await env.client();
  const { messages } = await client.transcript(session.id);
  assert.deepEqual(messages.map((message) => [message.role, message.customType ?? null, message.display ?? null]),
    [['user', null, null], ['custom', 'rubato-session-message', true], ['custom', 'rubato-runtime:wake', false], ['assistant', null, null]],
    'a hidden session message stays out; Pi\'s own message comes hidden, as in Pi\'s live list');
  const stored = session.entries[1];
  assert.deepEqual(messages[1], { entryId: 'e1', role: 'custom', customType: 'rubato-session-message', content: stored.content,
    display: true, details: stored.details, timestamp: Date.parse(stored.timestamp) });
  assert.equal(env.host.metrics.runtimeStarts, 0, 'reading history loads nothing');
});

test("the read-only transcript carries Rubato's clock (a hidden wake) as Pi's live list does", async (t) => {
  const env = await setup(t);
  const wake = { type: 'custom_message', customType: 'rubato-session-message', content: '<rubato_wake what="heartbeat">…</rubato_wake>',
    display: false, details: { v: 1, messageId: 'w1', kind: 'wake', what: 'heartbeat', from: { sessionId: 'rubato', title: 'Rubato', cwd: '' },
      text: 'Heartbeat.' } };
  const session = await writeSession(env.sessionsDir, env.root, [user('hi'), assistant('hello'), wake, assistant('nothing new'),
    sessionMessage('m2', 'hidden', false)]);
  await env.listed(session.id);
  const client = await env.client();
  const { messages } = await client.transcript(session.id);
  assert.deepEqual(messages.map((message) => message.role), ['user', 'assistant', 'custom', 'assistant']);
  assert.equal(messages[2].display, false);
  assert.equal(messages[2].details.kind, 'wake');
});

test('wait without a cursor wakes at once on a target that already finished', async (t) => {
  const env = await setup(t);
  const stored = await writeSession(env.sessionsDir, env.root, [user('question'), assistant('old answer')]);
  await env.listed(stored.id);
  const began = Date.now();
  const woke = await env.api.wait({ targets: [{ sessionId: stored.id }], timeoutMs: 5000 });
  assert.equal(woke.wake?.reason, 'completed');
  assert.equal(woke.wake.latestAssistant.text, 'old answer');
  assert.ok(Date.now() - began < 2000, 'it did not sit out the timeout');

  // The race itself: the target's whole turn is written before send even returns.
  const a = await env.make('A');
  const b = await env.make('B');
  await env.api.send({ from: a.id, to: b.id, text: 'instant please' });
  await until(() => env.row(b.id).status === 'idle');
  const late = await env.api.wait({ targets: [{ sessionId: b.id }], timeoutMs: 5000 });
  assert.equal(late.wake?.reason, 'completed');
  assert.equal(late.wake.latestAssistant.text, 'reply: instant please');
});

test('send returns the cursor from before delivery, so a reply written before send returns still wakes that wait', async (t) => {
  const env = await setup(t);
  const a = await env.make('A');
  const b = await writeSession(env.sessionsDir, env.root, [user('earlier'), assistant('earlier answer')]);
  await env.listed(b.id);
  const sent = await env.api.send({ from: a.id, to: b.id, text: 'instant reply' });
  assert.equal(typeof sent.cursor, 'string');
  await until(() => env.row(b.id).status === 'idle');
  const woke = await env.api.wait({ targets: [{ sessionId: b.id, afterCursor: sent.cursor }], timeoutMs: 2000 });
  assert.equal(woke.wake?.reason, 'completed', 'the reply counts as news after the send cursor');
  assert.equal(woke.wake.latestAssistant.text, 'reply: instant reply');
});

test('wait without a cursor on a running target still waits for its next answer, not the one before', async (t) => {
  const env = await setup(t);
  const b = await writeSession(env.sessionsDir, env.root, [user('earlier'), assistant('old answer')]);
  await env.listed(b.id);
  const client = await env.client();
  await client.attach(b.id);
  await client.command({ type: 'prompt', message: 'background' });
  await until(() => env.row(b.id).status === 'running');
  const waiting = env.api.wait({ targets: [{ sessionId: b.id }], timeoutMs: 1000 });
  await delay(200);
  await client.command({ type: 'abort' });
  const result = await waiting;
  assert.equal(result.wake, null, 'an aborted turn with no new answer does not replay the old one');
  assert.equal(result.polls[0].status, 'idle');
});

test('the tail read grows past an entry larger than its first read, and says so when even the ceiling holds none', async (t) => {
  const env = await setup(t);
  const huge = (bytes) => ({ type: 'message', message: { role: 'toolResult', toolCallId: 'call-0', toolName: 'read',
    content: [{ type: 'text', text: 'x'.repeat(bytes) }], isError: false, timestamp: Date.now() } });
  const large = await writeSession(env.sessionsDir, env.root, [user('question'), assistant('answer'),
    user('look at this'), assistant('', { stopReason: 'toolUse', tools: ['read'] }), huge(TAIL_BYTES[0] + 44 * 1024)]);
  await env.listed(large.id);
  const read = await env.api.read({ sessionId: large.id });
  assert.deepEqual(read.messages.map((message) => message.text), ['question', 'answer', 'look at this', '']);
  assert.equal(read.session.model, 'fixture/local');
  assert.equal(read.truncated, false);
  const woke = await env.api.wait({ targets: [{ sessionId: large.id }], timeoutMs: 2000 });
  assert.equal(woke.wake?.latestAssistant.text, 'answer', 'wait judges progress through the same read');

  const empty = await env.make('Empty');
  assert.deepEqual(await env.api.read({ sessionId: empty.id }), { session: (await env.api.read({ sessionId: empty.id })).session,
    messages: [], truncated: false });

  const beyond = await writeSession(env.sessionsDir, env.root, [user('question'), huge(TAIL_BYTES.at(-1) + 1024)]);
  await env.listed(beyond.id);
  await assert.rejects(env.api.read({ sessionId: beyond.id }), { code: 'unreadable' });
});

test('a fork refused by the send limits leaves no file behind', async (t) => {
  let clock = 1_000_000;
  const env = await setup(t, { now: () => clock });
  const a = await env.make('A');
  const targets = [await env.make('T0'), await env.make('T1'), await env.make('T2')];
  for (let sent = 0; sent < LIMITS.senderPerMinute; sent++)
    await env.api.send({ from: a.id, to: targets[Math.floor(sent / LIMITS.pairPerMinute)].id, text: `note ${sent}` });
  const source = await writeSession(env.sessionsDir, env.root, [user('first'), assistant('first answer')]);
  await env.listed(source.id);
  const before = (await readdir(env.sessionsDir)).sort();
  await assert.rejects(env.api.fork({ sessionId: source.id, from: a.id, text: 'continue' }), { code: 'rate_limited' });
  assert.deepEqual((await readdir(env.sessionsDir)).sort(), before, 'no forked file was written');
  clock += LIMITS.windowMs;
  const forked = await env.api.fork({ sessionId: source.id, from: a.id, text: 'continue' });
  assert.ok((await readdir(env.sessionsDir)).some((name) => name.endsWith(`_${forked.sessionId}.jsonl`)));
});

test('one conversation receives at most the inbound count and characters per minute, across all senders', async (t) => {
  let clock = 1_000_000;
  const env = await setup(t, { now: () => clock });
  const [a, b, c] = [await env.make('A'), await env.make('B'), await env.make('C')];
  const target = await env.make('Target');
  // One short of the limit, so the per-minute characters never divide evenly and leave room for a last message.
  const full = LIMITS.textChars - 1;
  const whole = Math.floor(LIMITS.inboundCharsPerMinute / full);
  for (let i = 0; i < whole; i++) await env.api.send({ from: a.id, to: target.id, text: `${i}`.padEnd(full, '.') });
  const rest = LIMITS.inboundCharsPerMinute - whole * full;
  await assert.rejects(env.api.send({ from: b.id, to: target.id, text: 'b'.repeat(rest + 1) }), { code: 'rate_limited' });
  await env.api.send({ from: b.id, to: target.id, text: 'b'.repeat(rest) });

  clock += LIMITS.windowMs;
  const senders = [a, b, c];
  for (let i = 0; i < LIMITS.inboundPerMinute; i++)
    await env.api.send({ from: senders[Math.floor(i / LIMITS.pairPerMinute)].id, to: target.id, text: `short ${i}` });
  const quiet = await env.make('D');
  await assert.rejects(env.api.send({ from: quiet.id, to: target.id, text: 'one more' }), { code: 'rate_limited' });
  assert.equal((await env.deliveries(target.id)).length, whole + 1 + LIMITS.inboundPerMinute);
});

test('messageId is trimmed; an explicit id is a retry the handler judges, only an unnamed repeat is refused by text', async (t) => {
  const env = await setup(t);
  const a = await env.make('A');
  const b = await env.make('B');
  await assert.rejects(env.api.send({ from: a.id, to: b.id, text: 'x', messageId: '   ' }), { code: 'invalid' });
  const sent = await env.api.send({ from: a.id, to: b.id, text: 'same words', messageId: '  m-7 ' });
  assert.equal(sent.messageId, 'm-7');
  await env.api.send({ from: a.id, to: b.id, text: 'same words', messageId: 'm-7' });
  assert.deepEqual((await env.deliveries(b.id)).map((item) => item.data.messageId), ['m-7', 'm-7'], 'the retry reached the handler');
  await env.api.send({ from: a.id, to: b.id, text: 'plain words' });
  await assert.rejects(env.api.send({ from: a.id, to: b.id, text: 'plain words' }), { code: 'duplicate' });
});

/** The same engine seen through a directory that still says `running` for `id`. */
function staleHost(host, id, getSessionWorker = (key) => host.getSessionWorker(key)) {
  return Object.create(host, {
    directory: { value: { get value() {
      const value = host.directory.value;
      return { ...value, sessions: value.sessions.map((item) => item.sessionId === id ? { ...item, status: 'running' } : item) };
    } } },
    getSessionWorker: { value: getSessionWorker },
  });
}

test('observing never starts a runtime: not for a stale running row, not when the target unloads mid-wait', async (t) => {
  const env = await setup(t);
  // The directory still says running, but the runtime is already gone.
  const stale = await env.make('Stale');
  const link = createSessionLink({ pollMs: 20 });
  t.after(() => link.close());
  link.bind({ host: staleHost(env.host, stale.id), sessionsDir: env.sessionsDir, socketPath: path.join(env.root, 'pi.sock'), serverId: env.service.serverId });
  assert.equal((await link.wait({ targets: [{ sessionId: stale.id }], timeoutMs: 600 })).timedOut, true);

  // A running target that stops and unloads while it is watched (the review's race). If the
  // wait attaches at all, the target unloads just before that attach lands; if it never does,
  // the target unloads mid-wait anyway. Either way the wait must not bring it back.
  const b = await env.make('B');
  const client = await env.client();
  await client.attach(b.id);
  await client.command({ type: 'prompt', message: 'background' });
  await until(() => env.row(b.id).status === 'running');
  const starts = env.host.metrics.runtimeStarts;
  let unloaded;
  const unload = () => unloaded ??= (async () => {
    await client.command({ type: 'abort' });
    await client.detach();
    await until(() => env.row(b.id).status === 'idle' && env.row(b.id).attachments === 0);
    await client.unload(b.id);
  })();
  const attach = SessionClient.prototype.attach;
  SessionClient.prototype.attach = async function (id) { if (id === b.id) await unload(); return attach.call(this, id); };
  t.after(() => { SessionClient.prototype.attach = attach; });
  const worker = env.host.getSessionWorker(b.id);
  const listening = worker.listenerCount('event');
  const waiting = env.api.wait({ targets: [{ sessionId: b.id }], timeoutMs: 1200 });
  await until(() => Boolean(unloaded) || worker.listenerCount('event') > listening, 'the wait neither listened nor attached');
  await unload();
  await waiting;
  SessionClient.prototype.attach = attach;
  await delay(300);
  assert.equal(env.host.metrics.runtimeStarts - starts, 0, 'observation-only runtime starts');
  assert.equal(env.host.getSessionWorker(b.id), undefined, 'the target stays unloaded');
});

test('a wait ends at its deadline and on its abort', async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'rb-link-abort-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const session = await writeSession(root, root, [user('q')]);
  const row = { sessionId: session.id, title: 'Busy', cwd: root, status: 'running', runtimeId: 'r', messageCount: 1 };
  const host = { directory: { value: { sessions: [row] } }, getSessionWorker: () => undefined,
    resolveSession: async () => ({ file: session.file }) };
  const link = createSessionLink({ pollMs: 20 });
  link.bind({ host, sessionsDir: root, socketPath: path.join(root, 'none.sock'), serverId: randomUUID() });
  t.after(() => link.close());
  const within = (promise, ms) => Promise.race([promise, delay(ms).then(() => 'hung')]);
  const timed = await within(link.wait({ targets: [{ sessionId: session.id }], timeoutMs: 200 }), 3000);
  assert.equal(timed.timedOut, true);
  const controller = new AbortController();
  const waiting = link.wait({ targets: [{ sessionId: session.id }], timeoutMs: 120000, signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  assert.notEqual(await within(waiting, 3000), 'hung', 'the abort ended the wait');
});

test("a created conversation's first message counts against its pair and inbound caps, once against its sender", async (t) => {
  let clock = 1_000_000;
  const env = await setup(t, { now: () => clock });
  const [a, b, c] = [await env.make('A'), await env.make('B'), await env.make('C')];
  const full = LIMITS.textChars;
  // Characters: the first message plus what others send stays under the inbound cap.
  const byChars = await env.api.create({ from: a.id, cwd: env.root, text: 'first'.padEnd(full, '.') });
  const fit = Math.floor(LIMITS.inboundCharsPerMinute / full) - 1;
  for (let i = 0; i < fit; i++) await env.api.send({ from: b.id, to: byChars.sessionId, text: `${i}`.padEnd(full, '.') });
  const room = LIMITS.inboundCharsPerMinute - (fit + 1) * full;
  await assert.rejects(env.api.send({ from: c.id, to: byChars.sessionId, text: 'c'.repeat(room + 1) }), { code: 'rate_limited' });

  // Count, and the creator's pair: the first message is one of its messages to that conversation.
  clock += LIMITS.windowMs;
  const byCount = await env.api.create({ from: a.id, cwd: env.root, text: 'first message' });
  for (let i = 1; i < LIMITS.pairPerMinute; i++) await env.api.send({ from: a.id, to: byCount.sessionId, text: `from creator ${i}` });
  await assert.rejects(env.api.send({ from: a.id, to: byCount.sessionId, text: 'creator over its pair' }), { code: 'rate_limited' });
  const others = [b, c];
  for (let i = LIMITS.pairPerMinute; i < LIMITS.inboundPerMinute; i++)
    await env.api.send({ from: others[Math.floor((i - LIMITS.pairPerMinute) / LIMITS.pairPerMinute)].id, to: byCount.sessionId, text: `other ${i}` });
  const d = await env.make('D');
  await assert.rejects(env.api.send({ from: d.id, to: byCount.sessionId, text: 'one past the inbound count' }), { code: 'rate_limited' });

  // The sender pays for a create once: one create and 19 sends reach its 20.
  clock += LIMITS.windowMs;
  await env.api.create({ from: a.id, cwd: env.root, text: 'counted once' });
  const spread = [b, c, d];
  for (let i = 1; i < LIMITS.senderPerMinute; i++)
    await env.api.send({ from: a.id, to: spread[Math.floor((i - 1) / LIMITS.pairPerMinute)].id, text: `spread ${i}` });
  await assert.rejects(env.api.send({ from: a.id, to: d.id, text: 'over the sender limit' }), { code: 'rate_limited' });
});

test("send reports the target handler's answer, and null where the handler said nothing", async (t) => {
  const env = await setup(t);
  const a = await env.make('A');
  const b = await env.make('B');
  // The fixture's own answer is an older runtime's: no duplicate, no state.
  const older = await env.api.send({ from: a.id, to: b.id, text: 'first', messageId: 'm-1' });
  assert.deepEqual([older.duplicate, older.state], [null, null], 'nothing is invented');
  const script = (answer) => env.host.getSessionWorker(b.id)
    .request({ type: 'extension_request', name: 'fixture.session-link.answer', data: answer });
  await script({ messageId: 'm-1', duplicate: true, state: 'queued' });
  const queued = await env.api.send({ from: a.id, to: b.id, text: 'first', messageId: 'm-1' });
  assert.deepEqual([queued.messageId, queued.duplicate, queued.state], ['m-1', true, 'queued']);
  await script({ messageId: 'm-2', duplicate: false, state: 'written' });
  const written = await env.api.send({ from: a.id, to: b.id, text: 'second', messageId: 'm-2' });
  assert.deepEqual([written.duplicate, written.state], [false, 'written']);
  await script({ messageId: 'm-3', duplicate: false, state: 'delivered-ish' });
  assert.equal((await env.api.send({ from: a.id, to: b.id, text: 'third', messageId: 'm-3' })).state, null, 'an unknown state is not passed on');
  assert.equal(older.delivery, null, 'an older runtime names no delivery');
  await script({ messageId: 'm-4', duplicate: false, state: 'queued', delivery: 'steered' });
  assert.equal((await env.api.send({ from: a.id, to: b.id, text: 'fourth', messageId: 'm-4', mode: 'steer' })).delivery, 'steered');
  await script({ messageId: 'm-5', duplicate: false, state: 'queued', delivery: 'somehow' });
  assert.equal((await env.api.send({ from: a.id, to: b.id, text: 'fifth', messageId: 'm-5' })).delivery, null, 'an unknown delivery is not passed on');
});

test('send steers by default and passes steer beside the message; queue sends no mode; an unknown mode is refused before anything is sent', async (t) => {
  const env = await setup(t);
  const a = await env.make('A');
  const b = await env.make('B');
  await env.api.send({ from: a.id, to: b.id, text: 'the account details arrived', messageId: 's-1' });
  await env.api.send({ from: a.id, to: b.id, text: 'next task', messageId: 'q-1', mode: 'queue' });
  const delivered = (await env.deliveries(b.id)).map((item) => item.data);
  assert.equal(delivered[0].mode, 'steer', 'steer is the default');
  assert.equal(delivered[0].text, 'the account details arrived');
  assert.equal('mode' in delivered[1], false, 'queue is the target\'s own default and sends no mode');
  await assert.rejects(env.api.send({ from: a.id, to: b.id, text: 'x', mode: 'now' }), { code: 'invalid' });
  assert.equal((await env.deliveries(b.id)).length, 2);
});

// What a subagent, a team run and context notes leave on disk, in the task store's own layout.
async function writeAgent(stateDir, agentId, { parent, root = parent, summary, status = 'completed', entries = [], result } = {}) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(path.join(stateDir, 'tasks'), { recursive: true });
  await writeFile(path.join(stateDir, 'tasks', `${agentId}.json`), JSON.stringify({ task_id: agentId, status, parent_session_id: parent,
    root_session_id: root, name: agentId, task_summary: summary, model: 'fixture/local',
    resolved_model: { provider: 'fixture', model_id: 'local', display: 'fixture/local', reasoning_effort: 'high' },
    created_at: new Date().toISOString(), updated_at: new Date().toISOString() }));
  const dir = path.join(stateDir, 'children', agentId, 'sessions', agentId);
  await mkdir(dir, { recursive: true });
  const session = await writeSession(dir, path.dirname(path.dirname(stateDir)), entries);
  if (result !== undefined) {
    await mkdir(path.join(stateDir, 'completion-results', agentId), { recursive: true });
    await writeFile(path.join(stateDir, 'completion-results', agentId, '1.txt'), result);
  }
  return session;
}

async function writeTeam(stateDir, runId, { lead, name, members, tasks = [], messages = [] }) {
  const { mkdir } = await import('node:fs/promises');
  const dir = path.join(stateDir, 'teams', 'runtime', runId);
  await mkdir(path.join(dir, 'tasks'), { recursive: true });
  await writeFile(path.join(dir, 'state.json'), JSON.stringify({ version: 1, teamRunId: runId, teamName: name, status: 'active', leadSessionId: lead,
    createdAt: Date.now(), members: Object.keys(members).map((member) => ({ name: member, kind: member === 'verifier' ? 'verifier' : 'owner', status: 'running' })) }));
  await writeFile(path.join(dir, 'task-members.json'), JSON.stringify(members));
  for (const task of tasks) {
    await writeFile(path.join(dir, 'tasks', `${task.id}.json`), JSON.stringify({ version: 1, blocks: [], blockedBy: [], createdAt: Date.now(), updatedAt: Date.now(), ...task }));
  }
  for (const message of messages) {
    const box = path.join(dir, 'inboxes', message.to, 'processed');
    await mkdir(box, { recursive: true });
    await writeFile(path.join(box, `${message.messageId}.json`), JSON.stringify({ version: 1, kind: 'message', ...message }));
  }
}

const idOf = (result) => result.sessionId ?? result.agentId;

test('search: every term in one message, grouped per conversation and subagent, tool output only when asked', async (t) => {
  const env = await setup(t);
  const stateDir = path.join(env.root, '.rubato', 'task');
  const lead = await writeSession(env.sessionsDir, env.root, [
    { type: 'session_info', name: 'Lead' },
    user('the rewind bug eats edits'),
    assistant('checking', { stopReason: 'toolUse', tools: ['bash'] }),
    toolResult('rewind stacktrace in tool output'),
    assistant('found the rewind cause in the edit path'),
  ]);
  const other = await writeSession(env.sessionsDir, env.root, [user('unrelated rewind talk'), assistant('ok')]);
  await env.listed(lead.id);
  await env.listed(other.id);
  await writeAgent(stateDir, 'st_aaa1', { parent: lead.id, summary: 'diagnose rewind',
    entries: [user('brief: find the rewind bug'), assistant('the edit is dropped by rewind')] });
  await writeTeam(stateDir, 'run-1', { lead: lead.id, name: 'fixers', members: { server: 'st_aaa1' } });

  const found = await env.api.search({ query: 'REWIND edit' });
  assert.deepEqual(keys(found), ['results', 'truncated']);
  assert.deepEqual(new Set(found.results.map(idOf)), new Set([lead.id, 'st_aaa1']), 'only messages holding every term');
  const conversation = found.results.find((result) => result.sessionId === lead.id);
  assert.deepEqual([conversation.kind, conversation.title, conversation.cwd, conversation.matches], ['conversation', 'Lead', env.root, 2]);
  assert.deepEqual(conversation.hits.map((hit) => hit.entryId).sort(), ['e1', 'e4']);
  assert.deepEqual(keys(conversation.hits[0]), ['at', 'entryId', 'role', 'snippet']);
  const member = found.results.find((result) => result.agentId === 'st_aaa1');
  assert.deepEqual([member.kind, member.name, member.parentSessionId], ['team-member', 'diagnose rewind', lead.id]);
  assert.deepEqual(member.team, { teamRunId: 'run-1', teamName: 'fixers', member: 'server' });
  assert.deepEqual(member.hits.map((hit) => hit.entryId), ['e1'], 'the brief lacks "edit"; the answer has both');

  assert.equal((await env.api.search({ query: 'stacktrace' })).results.length, 0, 'tool output is not searched by default');
  const withTools = await env.api.search({ query: 'stacktrace', includeTools: true });
  assert.deepEqual(withTools.results.map((result) => [result.sessionId, result.hits[0].role, result.hits[0].name]), [[lead.id, 'tool', 'read']]);

  assert.deepEqual((await env.api.search({ query: 'rewind', exclude: lead.id })).results.map(idOf).sort(), [other.id, 'st_aaa1'].sort());
  assert.deepEqual((await env.api.search({ query: 'rewind', sessionId: lead.id })).results.map(idOf).sort(), [lead.id, 'st_aaa1'].sort(),
    'a conversation is searched with its subagents');
  assert.deepEqual((await env.api.search({ query: 'rewind', sessionId: 'st_aaa1' })).results.map(idOf), ['st_aaa1']);
  assert.equal((await env.api.search({ query: 'rewind', cwd: path.join(env.root, 'elsewhere') })).results.length, 0);
  const limited = await env.api.search({ query: 'rewind', limit: 1 });
  assert.deepEqual([limited.results.length, limited.truncated], [1, true]);
  await assert.rejects(env.api.search({ query: '   ' }), { code: 'invalid' });
  await assert.rejects(env.api.search({ query: 'x'.repeat(201) }), { code: 'too_long' });
  await assert.rejects(env.api.search({ query: 'x', sessionId: 'st_nope' }), { code: 'unknown_session' });
  await assert.rejects(env.api.search({ query: 'x', sessionId: 'missing' }), { code: 'unknown_session' });
  assert.equal(env.host.metrics.runtimeStarts, 0, 'searching never loads a conversation');
});

test('read: entryId reads the turn holding it, includeTools adds clipped tool input and output', async (t) => {
  const env = await setup(t);
  const session = await writeSession(env.sessionsDir, env.root, [
    user('first question'),
    assistant('first answer'),
    user('second question'),
    assistant('looking', { stopReason: 'toolUse', tools: ['bash'] }),
    toolResult('TOOL OUTPUT ' + 'y'.repeat(100)),
    assistant('second answer'),
    user('third question'),
    assistant('third answer'),
  ]);
  await env.listed(session.id);
  const turn = await env.api.read({ sessionId: session.id, entryId: 'e3' });
  assert.deepEqual(keys(turn), ['around', 'messages', 'session', 'truncated']);
  assert.deepEqual(turn.messages.map((message) => message.entryId), ['e2', 'e3', 'e5'], 'from its input to its answer');
  assert.equal(turn.truncated, false);

  const targetedTool = await env.api.read({ sessionId: session.id, entryId: 'e4' });
  assert.deepEqual(targetedTool.messages.map((message) => message.entryId), ['e2', 'e3', 'e4', 'e5'], 'targeted tool entry is returned cleanly');
  assert.equal(targetedTool.messages[2].role, 'tool');

  const tools = await env.api.read({ sessionId: session.id, entryId: 'e5', includeTools: true, maxCharsPerMessage: 20 });
  assert.deepEqual(tools.messages.map((message) => message.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.deepEqual(tools.messages[1].toolCalls, [{ name: 'bash', input: '{}' }]);
  assert.deepEqual([tools.messages[2].name, tools.messages[2].text], ['read', 'TOOL OUTPUT ' + 'y'.repeat(8) + '…']);

  const narrow = await env.api.read({ sessionId: session.id, entryId: 'e3', includeTools: true, messages: 3 });
  assert.deepEqual([narrow.messages.map((message) => message.entryId), narrow.truncated], [['e2', 'e3', 'e5'], true],
    'a long turn keeps its input, the entry and its answer');
  const recent = await env.api.read({ sessionId: session.id, messages: 3, includeTools: true });
  assert.deepEqual(recent.messages.map((message) => message.entryId), ['e5', 'e6', 'e7']);
  await assert.rejects(env.api.read({ sessionId: session.id, entryId: 'nope' }), { code: 'invalid' });
  await assert.rejects(env.api.read({ sessionId: session.id, view: 'other' }), { code: 'invalid' });
  await assert.rejects(env.api.read({ sessionId: session.id, includeTools: 'yes' }), { code: 'invalid' });
});

test('read: a conversation lists its subagents and team runs; an st_ id reads the subagent and its team board', async (t) => {
  const env = await setup(t);
  const stateDir = path.join(env.root, '.rubato', 'senpi-task');
  const lead = await writeSession(env.sessionsDir, env.root, [user('start the team'), assistant('started')]);
  await env.listed(lead.id);
  const child = await writeAgent(stateDir, 'st_b1', { parent: lead.id, summary: 'server work', status: 'running',
    entries: [user('brief'), assistant('working on it')], result: 'done: server' });
  await writeAgent(stateDir, 'st_b2', { parent: child.id, root: lead.id, summary: 'nested helper', entries: [user('help'), assistant('helped')] });
  await writeAgent(stateDir, 'st_c9', { parent: 'someone-else', summary: 'not ours', entries: [user('x')] });
  await writeTeam(stateDir, 'run-7', { lead: lead.id, name: 'porters', members: { server: 'st_b1' },
    tasks: [{ id: '1', subject: 'port server', status: 'in_progress', owner: 'server', description: 'long '.repeat(200) }],
    messages: [{ messageId: 'm1', from: 'server', to: 'lead', body: 'disk is nearly full', summary: 'disk', timestamp: 1 }] });

  const overview = await env.api.read({ sessionId: lead.id });
  assert.deepEqual(overview.agents.map((agent) => agent.agentId), ['st_b1', 'st_b2']);
  assert.deepEqual(overview.agents[0].team, { teamRunId: 'run-7', teamName: 'porters', member: 'server' });
  assert.equal(overview.agents[0].parentSessionId, undefined, 'a direct subagent does not repeat its parent');
  assert.equal(overview.agents[1].parentSessionId, child.id, 'a nested subagent names the subagent that started it');
  assert.deepEqual(overview.teams.map((team) => [team.teamRunId, team.teamName, team.members]),
    [['run-7', 'porters', [{ name: 'server', kind: 'owner', status: 'running', agentId: 'st_b1' }]]]);

  const agent = await env.api.read({ sessionId: 'st_b1' });
  assert.deepEqual(keys(agent), ['agent', 'messages', 'truncated']);
  assert.deepEqual([agent.agent.name, agent.agent.status, agent.agent.parentSessionId, agent.agent.cwd], ['server work', 'running', lead.id, env.root]);
  assert.equal(agent.agent.model, 'fixture/local:high', 'the model reads as team_create prints it');
  assert.equal(typeof agent.agent.createdAt, 'number', 'record times read as milliseconds like every other time here');
  assert.ok(agent.agent.resultFile.endsWith(path.join('completion-results', 'st_b1', '1.txt')));
  assert.deepEqual(agent.messages.map((message) => message.text), ['brief', 'working on it']);
  assert.deepEqual((await env.api.read({ sessionId: 'st_b1', entryId: 'e1' })).messages.map((message) => message.entryId), ['e0', 'e1']);

  const board = await env.api.read({ sessionId: 'st_b1', view: 'board' });
  assert.equal(board.teams.length, 1);
  assert.deepEqual(board.teams[0].tasks.map((task) => [task.id, task.subject, task.status, task.owner]), [['1', 'port server', 'in_progress', 'server']]);
  assert.ok(board.teams[0].tasks[0].description.length <= 401, 'board text is clipped');
  assert.deepEqual(board.teams[0].messages.map((message) => [message.from, message.to, message.summary, message.text]),
    [['server', 'lead', 'disk', 'disk is nearly full']]);
  assert.deepEqual((await env.api.read({ sessionId: lead.id, view: 'board' })).teams.map((team) => team.teamRunId), ['run-7']);
  assert.deepEqual((await env.api.read({ sessionId: 'st_b2', view: 'board' })).teams, [], 'a subagent outside any team has no board');
  await assert.rejects(env.api.read({ sessionId: 'st_missing' }), { code: 'unknown_session' });
  assert.equal(env.host.metrics.runtimeStarts, 0);
});

test('read: a subagent shows when its transcript last grew, apart from when its record last changed', async (t) => {
  const env = await setup(t);
  const { utimes } = await import('node:fs/promises');
  const stateDir = path.join(env.root, '.rubato', 'senpi-task');
  const lead = await writeSession(env.sessionsDir, env.root, [user('measure it'), assistant('started')]);
  await env.listed(lead.id);
  const child = await writeAgent(stateDir, 'st_d1', { parent: lead.id, summary: 'measure', status: 'running',
    entries: [user('brief'), assistant('measuring in the background; I will pick it up')] });
  const quietSince = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(child.file, quietSince, quietSince);

  const overview = await env.api.read({ sessionId: lead.id });
  const row = overview.agents.find((agent) => agent.agentId === 'st_d1');
  assert.equal(row.status, 'running');
  assert.equal(row.lastActivityAt, quietSince.getTime(), 'the overview row carries the last transcript write');
  assert.ok(row.updatedAt - row.lastActivityAt > 60 * 60 * 1000, 'a fresh record does not hide two quiet hours');

  const agent = await env.api.read({ sessionId: 'st_d1' });
  assert.equal(agent.agent.lastActivityAt, quietSince.getTime());
});

test('read view notes: the current version of each context note, one note by path, none when it kept none', async (t) => {
  const env = await setup(t);
  const { mkdir } = await import('node:fs/promises');
  const { DatabaseSync } = await import('node:sqlite');
  const { notesDatabasePath } = await import('../src/session-inspect.mjs');
  const session = await writeSession(env.sessionsDir, env.root, [user('q'), assistant('a')]);
  await env.listed(session.id);
  const empty = await env.api.read({ sessionId: session.id, view: 'notes' });
  assert.deepEqual([empty.available, empty.notes, empty.session.sessionId], [false, [], session.id]);

  const file = notesDatabasePath(env.root, session.id);
  await mkdir(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE notes (id TEXT PRIMARY KEY, path TEXT NOT NULL, text TEXT NOT NULL, window_id TEXT NOT NULL, through_user_id TEXT, ordinal INTEGER NOT NULL, operation_id TEXT)');
  const put = db.prepare('INSERT INTO notes VALUES (?, ?, ?, ?, NULL, ?, NULL)');
  put.run('n1', 'now.md', 'old goal', 'w1', 1);
  put.run('n2', 'log.md', 'tried X', 'w1', 2);
  put.run('n3', 'now.md', 'new goal', 'w2', 3);
  db.close();
  const notes = await env.api.read({ sessionId: session.id, view: 'notes' });
  assert.equal(notes.available, true);
  assert.deepEqual(notes.notes.map((note) => [note.path, note.text, note.windowId]), [['log.md', 'tried X', 'w1'], ['now.md', 'new goal', 'w2']]);
  const one = await env.api.read({ sessionId: session.id, view: 'notes', notePath: 'now.md' });
  assert.deepEqual([one.notes.map((note) => note.text), one.paths], [['new goal'], ['log.md', 'now.md']]);
});

test('a named role comes only from the sending companion home and is saved apart from the task', async (t) => {
  const env = await setup(t);
  const home = path.join(env.root, 'other-companion');
  const registry = path.join(env.root, 'companions.json');
  const previous = process.env.RUBATO_COMPANIONS_FILE;
  process.env.RUBATO_COMPANIONS_FILE = registry;
  t.after(() => { if (previous === undefined) delete process.env.RUBATO_COMPANIONS_FILE; else process.env.RUBATO_COMPANIONS_FILE = previous; });
  const roles = path.join(home, 'prompt', 'lead-roles');
  await mkdir(roles, { recursive: true });
  await writeFile(registry, JSON.stringify({ companions: [{ id: 'test-peer', title: 'Peer', home, memoryAgent: 'test-peer' }] }));
  const file = path.join(roles, 'ops.md');
  await writeFile(file, 'Operations duties.');
  const peer = await env.make('Peer', { companion: true, companionId: 'test-peer' });
  const plain = await env.make('Plain');
  const create = (from, role) => env.api.create({ from, role, cwd: env.root, text: 'first task' });
  await assert.rejects(create(plain.id, 'ops'), { code: 'not_companion' });
  await symlink(registry, path.join(roles, 'link.md'));
  for (const role of ['../other', 'missing', 'link']) await assert.rejects(create(peer.id, role), { code: 'invalid' });
  const { sessionId } = await create(peer.id, 'ops');
  await rm(file);
  const saved = await new SessionFiles(env.sessionsDir).resolve(sessionId);
  const entries = (await readFile(saved.file, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(entries.find(e => e.customType === LEAD_ROLE_ENTRY_TYPE)?.data, { name: 'ops', companionId: 'test-peer', value: 'Operations duties.' });
  assert.equal((await env.deliveries(sessionId))[0].data.text, 'first task');
});

test("what Segno creates or sends is marked as Segno's, so the lead reads it as work Segno leads and assigned; a lead's is not", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const lead = await env.make('Lead');
  const brief = '세뇨(컴패니언)야. 사용자 프로젝트 지도를 만들어줘.';
  const created = await env.api.create({ from: segno.id, cwd: env.root, title: 'Map', text: brief });
  await env.api.send({ from: segno.id, to: created.sessionId, text: 'also list the stacks' });
  const fromSegno = await env.deliveries(created.sessionId);
  assert.deepEqual(fromSegno.map((item) => [item.data.kind, item.data.from.companion]), [['create', true], ['message', true]]);
  assert.equal(fromSegno[0].data.text, brief, 'the words stay as Segno wrote them; the frame is the receiver\'s to add');
  const plain = await env.api.create({ from: lead.id, cwd: env.root, title: 'Plain', text: 'start here' });
  const fromLead = await env.deliveries(plain.sessionId);
  assert.equal(fromLead[0].data.from.companion, undefined);
  const report = await env.api.send({ from: lead.id, to: segno.id, text: '동기화 오류 0건' });
  assert.equal(report.to.companion, true, 'the lead can finish without paraphrasing its report to the companion');
});

test("the companion hears once when a lead it started or sent work to ends its turn; other creators do not", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const lead = await env.make('Lead');
  const notices = async () => (await env.deliveries(segno.id)).filter((item) => item.data.kind === 'notice');

  const created = await env.api.create({ from: segno.id, cwd: env.root, title: 'Fix login', text: 'fix the login bug' });
  await until(async () => env.host.getSessionWorker(segno.id) && (await notices()).length === 1, 'no notice for the created lead');
  const [first] = await notices();
  assert.equal(first.data.from.sessionId, created.sessionId);
  assert.equal(first.data.from.title, 'Fix login');
  assert.match(first.data.text, /^Finished its turn\.\n\nIts answer:\nreply: fix the login bug/);

  await env.api.send({ from: segno.id, to: created.sessionId, text: 'also check signup' });
  await until(async () => (await notices()).length === 2, 'no notice for the follow-up');
  assert.match((await notices())[1].data.text, /reply: also check signup/);
  await delay(100);
  assert.equal((await notices()).length, 2, 'one notice per handoff');

  const plain = await env.api.create({ from: lead.id, cwd: env.root, title: 'Not followed', text: 'something' });
  await until(async () => env.row(plain.sessionId)?.status === 'idle');
  await delay(100);
  assert.equal(env.host.getSessionWorker(lead.id), undefined, 'nothing was delivered to a lead that created a conversation');
});

test("the follower folds bare handoff acks and identifies only the current turn's steps for a possible repeat", async (t) => {
  const env = await setup(t);
  const companion = await env.make('Chief', { companion: true });
  const handoff = { type: 'custom_message', customType: 'rubato-session-message',
    details: { kind: 'message', from: { sessionId: companion.id, companion: true }, text: '여기서 손 떼 줘' } };
  const peer = { ...handoff, details: { ...handoff.details, from: { sessionId: randomUUID() } } };
  const channel = { ...handoff, details: { kind: 'channel', from: { isUser: true }, text: 'Return this literal' } };
  const call = assistant('', { stopReason: 'toolUse', tools: ['session_send'] });
  const request = '배포를 승인할까?';
  assert.equal(LIMITS.followPreviewChars, FOLLOW_PREVIEW_CHARS);
  assert.equal(LIMITS.charsDefault, 1200);
  const prefix = 'x'.repeat(LIMITS.followPreviewChars);
  const merged = (reply, stopReason = 'stop') => {
    const entry = assistant('Working… '.repeat(LIMITS.charsDefault), { tools: ['read'], stopReason });
    if (reply !== undefined) entry.message.content.push({ type: 'text', text: reply });
    return entry;
  };
  const preview = (text) => `Finished its turn.\n\nIts answer:\n${text}`;
  const detail = `${prefix}${'x'.repeat(LIMITS.textChars)}\nRisks: quota.\nDetails: evidence/report.md`;
  const compliantCard = 'c'.repeat(1100); // <= 1200 handoff return cap, arrives intact without truncation
  const midLength = 'm'.repeat(LIMITS.followPreviewChars + 150); // > 1200 follow preview cap, spills to report file
  const quota = assistant('', { stopReason: 'error' });
  quota.message.errorMessage = '429: provider quota exceeded';
  const tool = toolResult('permission denied');
  tool.message.isError = true;
  const records = {}, expected = new Map(), finished = [];
  for (const [entries, notice, exact, report] of [
    [[handoff, assistant(LEAD_ACK)], null],
    [[peer, assistant(LEAD_ACK)], null],
    [[{ ...peer, details: { ...peer.details, kind: 'create' } }, assistant(LEAD_ACK)], null],
    [[peer, assistant(`${LEAD_ACK} ${request}`)], request],
    [[peer, assistant(LEAD_ACK), peer, assistant('The tests passed.')], 'The tests passed.'],
    [[peer, call, assistant(LEAD_ACK)], LEAD_ACK, LEAD_ACK],
    [[user('Return this literal'), assistant(LEAD_ACK)], LEAD_ACK],
    [[channel, assistant(LEAD_ACK)], LEAD_ACK],
    [[peer, assistant(LEAD_ACK, { stopReason: 'aborted' })], 'Was stopped before finishing.'],
    [[peer, assistant(LEAD_ACK, { stopReason: 'error' })], 'Ended with an error.'],
    [[handoff, call, assistant(request)], request, request],
    [[handoff, merged(LEAD_ACK)], preview(LEAD_ACK), LEAD_ACK],
    [[handoff, merged(request)], preview(request), request],
    [[handoff, merged(undefined, 'aborted')], 'Was stopped before finishing.\n\nIts last words:\nWorking…'],
    [[handoff, call, assistant('first'), user('again?'), assistant(request)], request],
    [[handoff, call, assistant(prefix + request)], prefix + '…', prefix + request],
    [[handoff, merged(prefix)], preview(prefix), prefix, null],
    [[handoff, merged(compliantCard)], preview(compliantCard), compliantCard, null],
    [[handoff, merged(midLength)], preview(`${midLength.slice(0, LIMITS.followPreviewChars)}…`), midLength, midLength],
    [[handoff, merged(detail)], preview(prefix + '…'), undefined, detail],
    [[handoff, call, quota], quota.message.errorMessage],
    [[handoff, call, tool, assistant('', { stopReason: 'error' })], 'Earlier tool error: read: permission denied'],
  ]) {
    const lead = await writeSession(env.sessionsDir, env.root, entries);
    await env.listed(lead.id);
    records[lead.id] = { companionId: companion.id, base: { final: null, ui: [] } };
    if (notice) expected.set(lead.id, { notice, report, file: lead.file,
      repeatOf: exact ? { steps: [lead.entries[1].id], text: exact } : undefined });
  }
  // An app-backed source has no local JSONL. The same overflow lands beside the companion's transcript.
  const appId = 'agy-app-lead';
  const appReportFile = path.join(companion.file.replace(/\.jsonl$/, '-artifacts'), 'follow-reports');
  records[appId] = { companionId: companion.id, base: { final: null, ui: [] } };
  const appThreads = {
    describe: async id => id === appId ? { sessionId: id, title: 'AGY App Lead', cwd: env.root, status: 'idle' } : null,
    progress: async id => id === appId ? { status: 'idle', final: { entryId: 'app-final', text: `${prefix}…`, fullText: detail } } : null,
  };
  // Restore the follower, so nothing in the sender's memory can stand in for delivery.
  const follower = createSessionLink({ followPollMs: 20 });
  follower.bind({ host: env.host, sessionsDir: env.sessionsDir, socketPath: env.socketPath, serverId: env.service.serverId,
    appThreads,
    followStore: { load: () => records, save() {}, finished: (entry) => finished.push(entry) } });
  t.after(() => follower.close());
  await until(() => finished.length === Object.keys(records).length);
  const notices = (await env.deliveries(companion.id)).filter((item) => item.data.kind === 'notice');
  assert.equal(notices.length, expected.size + 1);
  for (const [id, { notice, repeatOf, report, file }] of expected) {
    const data = notices.find((n) => n.data.from.sessionId === id)?.data;
    assert.ok(data?.text.includes(notice), notice);
    assert.deepEqual(data.repeatOf, repeatOf);
    const body = data.text.split('\n\nChat read state (')[0];
    const dir = path.join(file.replace(/\.jsonl$/, '-artifacts'), 'follow-reports');
    if (report) {
      const files = await readdir(dir);
      assert.equal(files.length, 1);
      const reportFile = path.join(dir, files[0]);
      assert.equal(body, `${notice}\n\nFull answer: ${reportFile}`);
      assert.equal(await readFile(reportFile, 'utf8'), report);
    } else if (report === null) {
      assert.equal(body, notice);
      await assert.rejects(readdir(dir), { code: 'ENOENT' });
    }
  }
  const appFiles = await readdir(appReportFile);
  assert.equal(appFiles.length, 1);
  const appReport = path.join(appReportFile, appFiles[0]);
  const appBody = notices.find((n) => n.data.from.sessionId === appId).data.text.split('\n\nChat read state (')[0];
  assert.equal(appBody, `${preview(prefix + '…')}\n\nFull answer: ${appReport}`);
  assert.equal(await readFile(appReport, 'utf8'), detail);
  // session_read still defaults to 1200 chars: over-limit replies truncate, while compliant cards pass intact.
  const midLeadId = [...expected.entries()].find(([, item]) => item.report === midLength)?.[0];
  assert.ok(midLeadId);
  const readBack = await env.api.read({ sessionId: midLeadId });
  const readAssistant = readBack.messages.findLast((m) => m.role === 'assistant');
  assert.equal(readAssistant.text.length, LIMITS.charsDefault + 1, 'session_read still defaults to 1200 chars');
  const pureCompliantLead = await writeSession(env.sessionsDir, env.root, [handoff, assistant(compliantCard)]);
  await env.listed(pureCompliantLead.id);
  const pureRead = await env.api.read({ sessionId: pureCompliantLead.id });
  assert.equal(pureRead.messages.findLast((m) => m.role === 'assistant').text, compliantCard, `${compliantCard.length}-char reply is not truncated by session_read`);
});

test("two companions that each sent the other a message hear each answer once and do not wake each other with every later end", async (t) => {
  const env = await setup(t);
  // Completion notices read the recipient's settings, so the second companion needs a profile.
  const registry = path.join(env.root, 'companions.json');
  await writeFile(registry, JSON.stringify({ companions: [
    { id: 'roo', title: 'Roo', home: path.join(env.root, 'roo'), memoryAgent: 'roo' },
  ] }));
  const previous = process.env.RUBATO_COMPANIONS_FILE;
  process.env.RUBATO_COMPANIONS_FILE = registry;
  t.after(() => { if (previous === undefined) delete process.env.RUBATO_COMPANIONS_FILE; else process.env.RUBATO_COMPANIONS_FILE = previous; });
  const segno = await env.make('Segno', { companion: true });
  const roo = await env.make('Roo', { companion: true, companionId: 'roo' });
  const notices = async (id) => env.host.getSessionWorker(id) ? (await env.deliveries(id)).filter((item) => item.data.kind === 'notice') : [];
  await env.api.send({ from: segno.id, to: roo.id, text: 'hello Roo' });
  await env.api.send({ from: roo.id, to: segno.id, text: 'hello Segno' });
  await until(async () => (await notices(segno.id)).length >= 1 && (await notices(roo.id)).length >= 1, 'each hears the answer');
  // Each notice starts a turn of its own; under the old follow-on those ends were told back and forth.
  await delay(1500);
  assert.deepEqual((await notices(segno.id)).map((item) => item.data.text), ['Finished its turn.\n\nIts answer:\nreply: hello Roo']);
  assert.deepEqual((await notices(roo.id)).map((item) => item.data.text), ['Finished its turn.\n\nIts answer:\nreply: hello Segno']);
});

test("a companion's session_send to a non-owned user session notifies once then stops following until sent again, while owned leads keep following", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const userChat = await env.make('User chat');
  const notices = async () => env.host.getSessionWorker(segno.id)
    ? (await env.deliveries(segno.id)).filter((item) => item.data.kind === 'notice') : [];

  // 1. Non-owned user session: 1 notice for session_send, then silent on later user turns.
  await env.api.send({ from: segno.id, to: userChat.id, text: 'check deploy status' });
  await until(async () => (await notices()).length === 1, 'companion hears answer to first session_send');
  assert.match((await notices())[0].data.text, /reply: check deploy status/);

  const client = await env.client();
  await client.attach(userChat.id);
  await client.command({ type: 'prompt', message: 'reply:user follow-up 1' });
  await until(async () => env.row(userChat.id)?.status === 'idle'
    && (await env.api.read({ sessionId: userChat.id })).messages.some((m) => m.text === 'answer to user follow-up 1'));
  await delay(250);
  assert.equal((await notices()).length, 1, 'later user turn on non-owned session must not wake companion');

  await client.command({ type: 'prompt', message: 'reply:user follow-up 2' });
  await until(async () => env.row(userChat.id)?.status === 'idle'
    && (await env.api.read({ sessionId: userChat.id })).messages.some((m) => m.text === 'answer to user follow-up 2'));
  await delay(250);
  assert.equal((await notices()).length, 1, 'second later user turn still must not wake companion');
  await client.detach();

  // 2. Resending from companion attaches a fresh 1-shot follow, then drops again.
  await env.api.send({ from: segno.id, to: userChat.id, text: 'second ops ping' });
  await until(async () => (await notices()).length === 2, 'companion hears answer to second session_send');
  assert.match((await notices())[1].data.text, /reply: second ops ping/);

  await client.attach(userChat.id);
  await client.command({ type: 'prompt', message: 'reply:user follow-up 3' });
  await until(async () => env.row(userChat.id)?.status === 'idle'
    && (await env.api.read({ sessionId: userChat.id })).messages.some((m) => m.text === 'answer to user follow-up 3'));
  await delay(250);
  assert.equal((await notices()).length, 2, 'user turn after second session_send still must not wake companion');
  await client.detach();

  // 3. Owned lead (created via session_create, including fast/instant first turn): stays followed across later turns.
  const owned = await env.api.create({ from: segno.id, cwd: env.root, title: 'Owned lead', text: 'instant initial task' });
  await until(async () => (await notices()).length === 3, 'companion hears owned lead first turn');
  assert.match((await notices())[2].data.text, /reply: instant initial task/);

  await client.attach(owned.sessionId);
  await client.command({ type: 'prompt', message: 'reply:owned lead next turn' });
  await until(async () => (await notices()).length === 4, 'owned lead still notifies companion on subsequent turns while loaded');
  assert.match((await notices())[3].data.text, /answer to owned lead next turn/);
  await client.detach();

  // 4. After owned lead unloads idle and companion sends to it again, ownership from transcript metadata keeps follow-on active.
  await until(() => env.row(owned.sessionId)?.companionLead === true, 'directory marks owned lead');
  await client.unload(owned.sessionId);
  await until(() => env.row(owned.sessionId)?.status === 'stored', 'owned lead unloaded');
  await env.api.send({ from: segno.id, to: owned.sessionId, text: 'reopen owned lead' });
  await until(async () => (await notices()).length === 5, 'companion hears answer after reopening owned lead');
  assert.match((await notices())[4].data.text, /reply: reopen owned lead/);

  await client.attach(owned.sessionId);
  await client.command({ type: 'prompt', message: 'reply:owned lead post-unload turn' });
  await until(async () => (await notices()).length === 6, 'reopened owned lead keeps following subsequent turns');
  assert.match((await notices())[5].data.text, /answer to owned lead post-unload turn/);
  await client.detach();
});

test("restored follow records drop stale non-owned sessions, keep owned leads, and scope ownership per companion", async (t) => {
  const env = await setup(t);
  const registry = path.join(env.root, 'companions.json');
  await writeFile(registry, JSON.stringify({ companions: [
    { id: 'roo', title: 'Roo', home: path.join(env.root, 'roo'), memoryAgent: 'roo' },
  ] }));
  const previous = process.env.RUBATO_COMPANIONS_FILE;
  process.env.RUBATO_COMPANIONS_FILE = registry;
  t.after(() => { if (previous === undefined) delete process.env.RUBATO_COMPANIONS_FILE; else process.env.RUBATO_COMPANIONS_FILE = previous; });

  const segno = await env.make('Segno', { companion: true });
  const roo = await env.make('Roo', { companion: true, companionId: 'roo' });
  const userChat = await env.make('Legacy user chat');
  const segnoLead = await env.api.create({ from: segno.id, cwd: env.root, title: 'Segno lead', text: 'initial work' });
  await until(() => env.row(segnoLead.sessionId)?.companionLead === true && env.row(segnoLead.sessionId)?.status === 'idle');

  const client = await env.client();
  // Give userChat an initial assistant reply so we have a base final entryId.
  await client.attach(userChat.id);
  await client.command({ type: 'prompt', message: 'reply:baseline' });
  await until(async () => env.row(userChat.id)?.status === 'idle'
    && (await env.api.read({ sessionId: userChat.id })).messages.some((m) => m.text === 'answer to baseline'));
  await client.detach();

  const userBaseline = (await env.api.read({ sessionId: userChat.id })).messages.findLast((m) => m.role === 'assistant').entryId;
  const leadBaseline = (await env.api.read({ sessionId: segnoLead.sessionId })).messages.findLast((m) => m.role === 'assistant').entryId;

  // Simulate engine restart with legacy persisted records (no `owned` field) for Segno and a separate store for Roo.
  let segnoSaved = {
    [userChat.id]: { companionId: segno.id, base: { final: userBaseline, waiting: false, ui: [] }, started: false, since: 1, ended: true, skip: 0 },
    [segnoLead.sessionId]: { companionId: segno.id, base: { final: leadBaseline, waiting: false, ui: [] }, started: false, since: 1, ended: true, skip: 0 },
  };
  let rooSaved = {};
  const appThreadId = 'app-user-thread';
  let appFinal = { entryId: 'a0', text: 'old' };
  let appHandoff = 'after';
  const appThreads = {
    describe: async (id) => id === appThreadId ? { sessionId: id, title: 'App User Thread', cwd: env.root, status: 'idle', live: true } : null,
    progress: async (id) => id === appThreadId ? { status: 'idle', final: appFinal } : null,
    handoffOrder: async () => appHandoff,
  };
  const restarted = createSessionLink({ followPollMs: 20 });
  restarted.bind({
    host: env.host, sessionsDir: env.sessionsDir, socketPath: env.socketPath, serverId: env.service.serverId,
    appThreads,
    followStores: {
      segno: { load: () => segnoSaved, save: (records) => { segnoSaved = structuredClone(records); } },
      roo: { load: () => rooSaved, save: (records) => { rooSaved = structuredClone(records); } },
    },
  });
  t.after(() => restarted.close());

  // Legacy ended non-owned user session is pruned on restart; legacy ended owned lead is kept.
  await until(() => !(userChat.id in segnoSaved), 'stale non-owned ended record should be dropped on restart');
  assert.ok(segnoLead.sessionId in segnoSaved, 'owned lead record must remain across restart');

  const noticesOf = async (id) => env.host.getSessionWorker(id)
    ? (await env.deliveries(id)).filter((item) => item.data.kind === 'notice') : [];
  const segnoCountBefore = (await noticesOf(segno.id)).length;

  // Subsequent turn on userChat must not notify Segno.
  await client.attach(userChat.id);
  await client.command({ type: 'prompt', message: 'reply:post-restart user turn' });
  await until(async () => env.row(userChat.id)?.status === 'idle'
    && (await env.api.read({ sessionId: userChat.id })).messages.some((m) => m.text === 'answer to post-restart user turn'));
  await delay(250);
  assert.equal((await noticesOf(segno.id)).length, segnoCountBefore);
  await client.detach();

  // Subsequent turn on Segno's owned lead still notifies Segno after restart.
  await client.attach(segnoLead.sessionId);
  await client.command({ type: 'prompt', message: 'reply:post-restart owned turn' });
  await until(async () => (await noticesOf(segno.id)).length >= segnoCountBefore + 1, 'owned lead notifies Segno after restart');
  assert.match((await noticesOf(segno.id)).at(-1).data.text, /answer to post-restart owned turn/);
  await client.detach();

  // Another companion (Roo) sending to Segno's lead gets 1 notice only, then drops.
  await restarted.api.send({ from: roo.id, to: segnoLead.sessionId, text: 'roo one-off check' });
  await until(async () => (await noticesOf(roo.id)).length === 1, 'Roo hears answer to its own send');
  assert.match((await noticesOf(roo.id))[0].data.text, /reply: roo one-off check/);
  await until(() => !(segnoLead.sessionId in rooSaved), 'Roo drops follow on Segno-owned lead after 1 notice');
  await client.attach(segnoLead.sessionId);
  await client.command({ type: 'prompt', message: 'reply:segno lead later turn' });
  await until(async () => env.row(segnoLead.sessionId)?.status === 'idle'
    && (await env.api.read({ sessionId: segnoLead.sessionId })).messages.some((m) => m.text === 'answer to segno lead later turn'));
  await delay(250);
  assert.equal((await noticesOf(roo.id)).length, 1, 'Roo must not be woken by later turns on Segno-owned lead');
  await client.detach();

  // Non-owned app thread (ACP): 1 notice on handoff completion, then dropped and ignores later turns.
  const rooCountBeforeApp = (await noticesOf(roo.id)).length;
  const appFollow = createSessionLink({ followPollMs: 20 });
  let appSaved = {
    [appThreadId]: { companionId: roo.id, base: { final: 'a0', waiting: false, ui: [] }, messageId: 'app-m1', started: true, since: 1 },
  };
  appFollow.bind({
    host: env.host, sessionsDir: env.sessionsDir, socketPath: env.socketPath, serverId: env.service.serverId,
    appThreads,
    followStores: { roo: { load: () => appSaved, save: (records) => { appSaved = structuredClone(records); } } },
  });
  t.after(() => appFollow.close());
  appFinal = { entryId: 'a1', text: 'app reply 1' };
  appHandoff = 'before';
  await until(async () => (await noticesOf(roo.id)).length === rooCountBeforeApp + 1, 'companion hears app thread answer once');
  assert.match((await noticesOf(roo.id)).at(-1).data.text, /app reply 1/);
  await until(() => !(appThreadId in appSaved), 'non-owned app thread follow drops after 1 notice');
  appFinal = { entryId: 'a2', text: 'later app user turn' };
  await delay(250);
  assert.equal((await noticesOf(roo.id)).length, rooCountBeforeApp + 1, 'later app thread turns do not wake companion');
});

const goalCalls = (env, id) => env.host.getSessionWorker(id).request({ type: 'extension_request', name: 'fixture.goal.calls' });
const writeGoal = async (env, id, goal) => {
  const { file } = await new SessionFiles(env.sessionsDir).resolve(id);
  const dir = path.join(path.dirname(file), 'extensions', 'goal');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${encodeURIComponent(id)}.json`), JSON.stringify({ version: 1, goal }));
};

test('a lead the companion starts with goal true gets its goal set from the first message before that message starts a turn; only a companion can ask, and without it nothing changes', async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const lead = await env.make('Lead');
  const brief = 'ship the importer end to end';
  await assert.rejects(env.api.create({ from: lead.id, cwd: env.root, text: brief, goal: true }), { code: 'not_companion' });
  await assert.rejects(env.api.create({ from: segno.id, cwd: env.root, text: brief, goal: 'yes' }), { code: 'invalid' });
  const created = await env.api.create({ from: segno.id, cwd: env.root, title: 'Importer', text: brief, goal: true });
  const calls = await goalCalls(env, created.sessionId);
  assert.deepEqual(calls, [{ name: 'start', data: { objective: brief }, deliveriesBefore: 0 }], 'the goal starts first, with the first message as its objective');
  const [first] = await env.deliveries(created.sessionId);
  assert.equal(first.data.goal, true, 'the lead is told its work is a goal');
  assert.equal(first.data.askFirst, askFirstText(readSettings(companionEnv('segno'))), 'a companion\'s lead carries its ask-first list (intent segno-lead-depth)');
  const plain = await env.api.create({ from: segno.id, cwd: env.root, title: 'Check', text: 'read only check' });
  assert.deepEqual(await goalCalls(env, plain.sessionId), [], 'no goal option: no goal');
  assert.equal((await env.deliveries(plain.sessionId))[0].data.goal, undefined);
  const byLead = await env.api.create({ from: lead.id, cwd: env.root, title: 'Other', text: 'x' });
  assert.equal((await env.deliveries(byLead.sessionId))[0].data.askFirst, undefined, 'an ordinary conversation\'s create carries none');
});

test("a companion's message to a lead asks its goal to resume; a lead's message to the companion or one companion's to another does not", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const roo = await env.make('Roo', { companion: true, companionId: 'roo' });
  const lead = await env.make('Lead');
  await env.api.send({ from: segno.id, to: lead.id, text: 'go on' });
  assert.deepEqual(await goalCalls(env, lead.id), [{ name: 'resume' }]);
  await env.api.send({ from: lead.id, to: segno.id, text: 'done' });
  await env.api.send({ from: segno.id, to: roo.id, text: 'hi' });
  assert.deepEqual(await goalCalls(env, segno.id), []);
  assert.deepEqual(await goalCalls(env, roo.id), []);
});

test('a lead whose goal is active is not reported finished at each turn end; the companion hears once when the goal ends, with how it ended', async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const notices = async () => env.host.getSessionWorker(segno.id) ? (await env.deliveries(segno.id)).filter((item) => item.data.kind === 'notice') : [];
  const created = await env.api.create({ from: segno.id, cwd: env.root, title: 'Importer', text: 'ship it', goal: true });
  await until(async () => env.row(created.sessionId)?.status === 'idle' && (await env.deliveries(created.sessionId)).length === 1);
  await delay(600);
  assert.deepEqual(await notices(), [], 'the goal is active: its next turn is coming, so this end is not the work\'s end');
  await writeGoal(env, created.sessionId, { status: 'blocked', blockedReason: 'the registry is down' });
  await env.host.getSessionWorker(created.sessionId).request({ type: 'extension_request', name: 'fixture.goal.pending', data: false });
  for (let i = 0; i < 200 && (await notices()).length === 0; i++) await delay(50);
  const [notice] = await notices();
  assert.match(notice.data.text, /^Finished its turn\.\n\nIts answer:\nreply: ship it\n\nGoal blocked: the registry is down\.$/);
  await delay(200);
  assert.equal((await notices()).length, 1, 'told once');
});

test("a message is not sent when the lead's goal could not be resumed for it; a runtime without the goal extension just gets the message", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const lead = await env.make('Lead');
  await env.api.send({ from: segno.id, to: lead.id, text: 'first' });
  const worker = env.host.getSessionWorker(lead.id);
  await worker.request({ type: 'extension_request', name: 'fixture.goal.resume-error', data: 'disk full' });
  await assert.rejects(env.api.send({ from: segno.id, to: lead.id, text: 'second' }), { code: 'delivery_failed', message: /Could not resume the goal/ });
  assert.deepEqual((await env.deliveries(lead.id)).map((item) => item.data.text), ['first'], 'the refused message was not delivered');
  await worker.request({ type: 'extension_request', name: 'fixture.goal.resume-error', data: 'Unknown extension RPC request' });
  await env.api.send({ from: segno.id, to: lead.id, text: 'third' });
  assert.deepEqual((await env.deliveries(lead.id)).map((item) => item.data.text), ['first', 'third']);
});

test('a runtime that does not answer whether its goal continues is not read as nothing coming: the stored active goal holds the notice', async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const notices = async () => env.host.getSessionWorker(segno.id) ? (await env.deliveries(segno.id)).filter((item) => item.data.kind === 'notice') : [];
  const created = await env.api.create({ from: segno.id, cwd: env.root, title: 'Importer', text: 'ship it', goal: true });
  const worker = env.host.getSessionWorker(created.sessionId);
  await worker.request({ type: 'extension_request', name: 'fixture.goal.pending', data: 'unavailable' });
  await writeGoal(env, created.sessionId, { status: 'active' });
  await until(async () => env.row(created.sessionId)?.status === 'idle' && (await env.deliveries(created.sessionId)).length === 1);
  await delay(600);
  assert.deepEqual(await notices(), []);
  await writeGoal(env, created.sessionId, { status: 'complete' });
  for (let i = 0; i < 200 && (await notices()).length === 0; i++) await delay(50);
  assert.match((await notices())[0].data.text, /Goal complete/);
});

test("a lead that ends its turn with a subagent still running is told only once that work is done, with its newest answer", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const notices = async () => env.host.getSessionWorker(segno.id) ? (await env.deliveries(segno.id)).filter((item) => item.data.kind === 'notice') : [];
  const created = await env.api.create({ from: segno.id, cwd: env.root, title: 'Build', text: 'busy-children' });
  await until(async () => env.row(created.sessionId)?.status === 'idle' && (await env.deliveries(created.sessionId)).length === 1);
  await delay(300);
  assert.deepEqual(await notices(), [], 'ended on a wait: not the end');
  await env.host.getSessionWorker(created.sessionId).request({ type: 'extension_request', name: 'fixture.pending-work', data: 0 });
  // Told after the grace a wait's wake gets to start the next turn (companion-follow AWAIT_GRACE_MS).
  for (let i = 0; i < 200 && (await notices()).length === 0; i++) await delay(50);
  assert.match((await notices())[0].data.text, /^Finished its turn\.\n\nIts answer:\nreply: busy-children/);
  await delay(200);
  assert.equal((await notices()).length, 1, 'told once');
});

test("Rubato's own notice wakes a conversation as a notice from Rubato", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  await env.link.notice({ to: segno.id, text: 'Something to look at.' });
  const delivered = await env.deliveries(segno.id);
  assert.deepEqual(delivered.map((item) => [item.data.kind, item.data.from.title, item.data.text]), [['notice', 'Rubato', 'Something to look at.']]);
  await assert.rejects(env.link.notice({ to: segno.id, text: '' }), { code: 'invalid' });
});

test("Rubato's clock (the companion's heartbeat, daily report and sleep) wakes a conversation as a wake", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  await env.link.wake({ to: segno.id, what: 'heartbeat', text: 'Heartbeat.' });
  await env.link.wake({ to: segno.id, what: 'daily-report', text: 'Daily report time.' });
  await env.link.wake({ to: segno.id, what: 'sleep', text: 'Time to sleep.' });
  const delivered = await env.deliveries(segno.id);
  assert.deepEqual(delivered.map((item) => [item.data.kind, item.data.what, item.data.from.sessionId, item.data.text]),
    [['wake', 'heartbeat', 'rubato', 'Heartbeat.'], ['wake', 'daily-report', 'rubato', 'Daily report time.'], ['wake', 'sleep', 'rubato', 'Time to sleep.']]);
  await assert.rejects(env.link.wake({ to: segno.id, what: 'lunch', text: 'x' }), { code: 'invalid' });
  await assert.rejects(env.link.wake({ to: segno.id, what: 'heartbeat', text: '' }), { code: 'invalid' });
});

test("a scheduled message wakes any conversation under the caller's message id", async (t) => {
  const env = await setup(t);
  const lead = await env.make('Lead');
  await env.link.wake({ to: lead.id, what: 'schedule', text: 'Scheduled message "Ping":\nping', messageId: 'schedule:run-1' });
  const delivered = await env.deliveries(lead.id);
  assert.deepEqual(delivered.map((item) => [item.data.kind, item.data.what, item.data.messageId, item.data.text]),
    [['wake', 'schedule', 'schedule:run-1', 'Scheduled message "Ping":\nping']]);
  await assert.rejects(env.link.wake({ to: lead.id, what: 'schedule', text: 'x', messageId: ' ' }), { code: 'invalid' });
});

test("a window cannot rename the companion's conversation; any other conversation it can", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true, titleLocked: true });
  const lead = await env.make('Lead');
  const client = await env.client();
  for (const [id, expected] of [[segno.id, 'Segno'], [lead.id, 'first message as title']]) {
    await client.attach(id);
    await client.command({ type: 'set_session_name', name: 'first message as title' });
    await client.detach();
    await until(() => env.row(id)?.title === expected, `title of ${id}`);
  }
  assert.equal(env.row(segno.id).title, 'Segno');
});

test('a user-approved profile rename updates both the protected companion session and its app thread', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-rename-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const profile = { HOME: home, RUBATO_DEFAULT_COMPANION_HOME: home, RUBATO_COMPANION_HOME: home };
  const env = await setup(t, { profile });
  const room = await env.make('Segno', { companion: true, titleLocked: true });
  const { writeState } = await import('../../companion/companion.mjs');
  writeState({ sessionId: room.id }, profile);
  const client = await env.client();
  await client.attach(room.id);
  await client.command({ type: 'prompt', message: 'use the name River' });
  await until(() => env.row(room.id)?.status === 'idle');
  await env.api.companionSettings({ sessionId: room.id, action: 'onboarding', onboarding: { set: { name: 'River' } } });
  await until(() => env.row(room.id)?.title === 'River', 'the session takes the name');
  const [request] = await env.host.threadRequests.pending();
  assert.equal(request.title, 'River');
  assert.equal(request.action, 'rename');
});

test('a question asked mid-turn reads running in the directory, and the host names it as pending until it is answered', async (t) => {
  const env = await setup(t);
  const lead = await env.make('Lead');
  const client = await env.client();
  await client.attach(lead.id);
  await client.command({ type: 'prompt', message: 'question' });
  await until(() => env.host.pendingQuestions(lead.id).length === 1, 'the question is pending');
  assert.equal(env.row(lead.id).status, 'running', 'the directory still says running');
  assert.deepEqual(env.host.pendingQuestions(lead.id), ['question-1']);
  await client.reply({ id: 'question-1', value: 'yes' });
  await until(() => env.host.pendingQuestions(lead.id).length === 0, 'answered');
  assert.deepEqual(env.host.pendingQuestions('unknown'), []);
});

test("a messenger's message carries the files it saved from Telegram to the conversation", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const photo = { kind: 'photo', path: path.join(env.root, 'photo.jpg'), mime: 'image/jpeg' };
  await env.link.channel({ to: segno.id, from: { channel: 'telegram', chatId: '777', isUser: true, messageId: 41 },
    text: '(photo)', attachments: [photo] });
  await env.link.channel({ to: segno.id, from: { channel: 'telegram', chatId: '777', isUser: true, messageId: 42 }, text: '글만' });
  const delivered = await env.deliveries(segno.id);
  assert.deepEqual(delivered.map((item) => item.data.attachments), [[photo], undefined], 'a message without files carries none');
  assert.equal(delivered[0].data.from.messageId, 41);
  await assert.rejects(env.link.channel({ to: segno.id, from: { channel: 'telegram' }, text: 'x', attachments: 'nope' }), { code: 'invalid' });

  // Caller-supplied idempotent messageId on channel() is preserved (matching wake()).
  await env.link.channel({ to: segno.id, from: { channel: 'telegram', chatId: '777', isUser: true }, text: 'idempotent msg', messageId: 'chan:tg:777:99' });
  const after = await env.deliveries(segno.id);
  assert.equal(after.at(-1).data.messageId, 'chan:tg:777:99');
  await assert.rejects(env.link.channel({ to: segno.id, from: { channel: 'telegram' }, text: 'bad id', messageId: '   ' }), { code: 'invalid' });
});

test("the companion's Telegram tools reach the messenger through the facade the runtime holds, with their whole request", async (t) => {
  const env = await setup(t);
  const companion = await env.make('Companion', { companion: true });
  const sessionId = companion.id;
  const asked = [];
  env.link.attachTelegram(async (request) => { asked.push(request); return { id: 'm1' }; });
  await env.link.api.telegramSend({ sessionId, text: '사진 보낼게', files: ['/tmp/a.jpg'], voice: 'only' });
  await env.link.api.telegramSend({ sessionId, op: 'react', emoji: '👍', to: '', name: '  ' });
  await env.link.api.telegramSend({ sessionId, op: 'edit', messageId: 5, text: '고침', to: '-100', name: ' 그룹 ' });
  assert.deepEqual(asked, [
    { sessionId, text: '사진 보낼게', files: ['/tmp/a.jpg'], voice: 'only', to: 'user' },
    { sessionId, op: 'react', emoji: '👍', to: 'user' },
    { sessionId, op: 'edit', messageId: 5, text: '고침', to: '-100', name: '그룹' },
  ]);
  const lead = await env.make('Lead');
  await assert.rejects(env.link.api.telegramSend({ sessionId: lead.id, text: 'no' }), { code: 'not_companion' });
  await assert.rejects(env.link.api.telegramSend({ text: 'missing owner' }), { code: 'not_companion' });
  await assert.rejects(env.link.api.telegramSend([]), { code: 'invalid' });
});

test("only the companion's conversation reaches the settings, through the facade the runtime holds", async (t) => {
  const env = await setup(t);
  const lead = await env.make('Lead');
  await assert.rejects(env.link.api.companionSettings({ sessionId: lead.id, action: 'show' }), { code: 'not_companion' });
  await assert.rejects(env.link.api.companionSettings({ action: 'show' }), { code: 'invalid' });
});

const answered = (provider, usage, { at = Date.now(), api, stopReason = 'stop' } = {}) => ({ type: 'message', message: { role: 'assistant',
  content: [{ type: 'text', text: 'done' }], stopReason, provider, model: `${provider}-model`, ...(api ? { api } : {}), usage, timestamp: at } });
const MINUTE = 60_000;

test('list and read tell a warm cache from a cold one, and how big the context is, from a stored transcript', async (t) => {
  const env = await setup(t);
  const usage = { input: 200, output: 300, cacheRead: 90_000, cacheWrite: 500, totalTokens: 91_000 };
  const warm = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', usage, { at: Date.now() - 10 * MINUTE })]);
  const cold = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', usage, { at: Date.now() - 2 * 60 * MINUTE })]);
  // A warmer refresh 50 minutes after the answer moves the lifetime with it.
  const refreshed = await writeSession(env.sessionsDir, env.root, [user('go'), answered('openai-codex', usage, { at: Date.now() - 50 * MINUTE }),
    { type: 'usage', kind: 'cache_warm', usage: { input: 0, output: 0, cacheRead: 90_000, cacheWrite: 0 }, timestamp: new Date(Date.now() - 5 * MINUTE).toISOString() }]);
  const opaque = await writeSession(env.sessionsDir, env.root, [user('go'), answered('xai', { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 })]);
  const compacted = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', usage),
    { type: 'compaction', summary: 'earlier work', firstKeptEntryId: 'e0', tokensBefore: 91_000 }]);
  const fresh = await writeSession(env.sessionsDir, env.root, [user('nothing answered yet')]);
  for (const session of [warm, cold, refreshed, opaque, compacted, fresh]) await env.listed(session.id);

  const rows = new Map((await env.api.list({ limit: 50 })).sessions.map((row) => [row.sessionId, row]));
  const warmRow = rows.get(warm.id);
  assert.equal(warmRow.cache.state, 'warm');
  assert.equal(warmRow.cache.expiresAt, warm.entries[1].message.timestamp + 60 * MINUTE, "Anthropic's 1h lifetime from the answer");
  assert.ok(warmRow.cache.minutesLeft >= 49 && warmRow.cache.minutesLeft <= 50, `${warmRow.cache.minutesLeft} minutes left`);
  assert.equal(warmRow.contextTokens, 91_000, "the newest answer's total");
  assert.deepEqual(rows.get(cold.id).cache, { state: 'cold' });
  assert.equal(rows.get(cold.id).contextTokens, 91_000, 'a cold conversation still says what it would re-read');
  assert.equal(rows.get(refreshed.id).cache.state, 'warm', 'a refresh restarts the 30-minute Codex lifetime');
  assert.equal(rows.get(refreshed.id).cache.expiresAt, Date.parse(refreshed.entries[2].timestamp) + 30 * MINUTE);
  assert.deepEqual(rows.get(opaque.id).cache, { state: 'unknown' }, 'a provider without a lifetime is not guessed');
  assert.equal(rows.get(opaque.id).contextTokens, 15);
  assert.equal(rows.get(compacted.id).contextTokens, null, 'after a compaction the next request is smaller than the last answer said');
  assert.deepEqual(rows.get(fresh.id).cache, { state: 'unknown' });
  assert.equal(rows.get(fresh.id).contextTokens, null);

  const read = await env.api.read({ sessionId: warm.id });
  assert.deepEqual(read.session.cache, warmRow.cache);
  assert.equal(read.session.contextTokens, 91_000);
  assert.equal(env.row(warm.id).runtimeId, null, 'looking at the cache loads no runtime');
});

test('a companion is refused a send to a cold, large conversation unless it says allowCold; warm, small and other senders go through', async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const lead = await env.make('Lead');
  const big = { input: 200, output: 300, cacheRead: 290_000, cacheWrite: 500, totalTokens: 291_000 };
  const small = { input: 200, output: 300, cacheRead: 40_000, cacheWrite: 500, totalTokens: 41_000 };
  const longAgo = Date.now() - 5 * 60 * MINUTE;
  const cold = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', big, { at: longAgo })]);
  const warm = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', big, { at: Date.now() - 10 * MINUTE })]);
  const coldSmall = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', small, { at: longAgo })]);
  const unknownBig = await writeSession(env.sessionsDir, env.root, [user('go'), answered('xai', big, { at: longAgo })]);
  const unknownEmpty = await writeSession(env.sessionsDir, env.root, [user('nothing answered yet')]);
  const edge = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', { ...big, totalTokens: COLD_SEND_TOKENS }, { at: longAgo })]);
  for (const session of [cold, warm, coldSmall, unknownBig, unknownEmpty, edge]) await env.listed(session.id);

  assert.equal(COLD_SEND_TOKENS, 100_000);
  for (const mode of [undefined, 'steer']) {
    await assert.rejects(env.api.send({ from: segno.id, to: cold.id, text: 'quick check', ...(mode ? { mode } : {}) }),
      (error) => error.code === 'cold_context' && /cold/.test(error.message) && /291000 tokens/.test(error.message)
        && /session_create/.test(error.message) && /allowCold: true/.test(error.message));
  }
  await assert.rejects(env.api.send({ from: segno.id, to: unknownBig.id, text: 'quick check' }), { code: 'cold_context' }, 'an unknown cache is as costly as a cold one');
  assert.equal(env.row(cold.id).runtimeId, null, 'a refusal delivers nothing and loads no runtime');

  for (const target of [warm, coldSmall, unknownEmpty, edge]) {
    const result = await env.api.send({ from: segno.id, to: target.id, text: 'still goes through' });
    assert.equal(result.to.sessionId, target.id);
  }
  const forced = await env.api.send({ from: segno.id, to: cold.id, text: 'needs that context', allowCold: true });
  assert.equal(forced.to.sessionId, cold.id);
  const steered = await env.api.send({ from: segno.id, to: unknownBig.id, text: 'stop', mode: 'steer', allowCold: true });
  assert.equal(steered.to.sessionId, unknownBig.id);
  const other = await env.api.send({ from: lead.id, to: cold.id, text: 'a lead is not guarded' });
  assert.ok(other.messageId);
});

test('Antigravity leads use the 90m cache window and cold leads with a fresh roll-on-return checkpoint bypass cold_context', async (t) => {
  const nowMs = Date.parse('2026-12-26T04:00:00Z');
  const env = await setup(t, { now: () => nowMs });
  const segno = await env.make('Segno', { companion: true });
  const agyBig = { input: 290_000, output: 1_000, cacheRead: 0, cacheWrite: 0, totalTokens: 291_000 };
  const agyMid = { input: 180_000, output: 1_000, cacheRead: 0, cacheWrite: 0, totalTokens: 181_000 };
  const anthBig = { input: 200, output: 300, cacheRead: 290_000, cacheWrite: 500, totalTokens: 291_000 };
  const makeWindow = () => initialWindow();
  const agyAnswered = (usage, at) => ({
    timestamp: new Date(at).toISOString(),
    ...answered('agy', usage, { at, api: 'rubato-ordinary-acp' }),
  });
  const anthAnswered = (usage, at) => ({
    timestamp: new Date(at).toISOString(),
    ...answered('anthropic', usage, { at }),
  });

  // 1) AGY within 90m -> warm (no cold_context warning).
  const agyWarmAt = nowMs - 20 * MINUTE;
  const agyWarm = await writeSession(env.sessionsDir, env.root, [
    { id: 'u1', ...user('go'), timestamp: new Date(agyWarmAt - MINUTE).toISOString() },
    agyAnswered(agyBig, agyWarmAt),
  ]);

  // 2) AGY past 90m with NO checkpoint (e.g., 100k-250k band) -> cold and refused.
  const agyColdAt = nowMs - AGY_CACHE_EXPIRY_MS - 5 * MINUTE;
  const agyColdNoNote = await writeSession(env.sessionsDir, env.root, [
    { id: 'u1', ...user('go'), timestamp: new Date(agyColdAt - MINUTE).toISOString() },
    agyAnswered(agyMid, agyColdAt),
  ]);

  // 3) AGY past 90m WITH a fresh saveOnly checkpoint -> roll-on-return guaranteed, bypasses cold_context.
  const wAgy = makeWindow();
  const saveAt = nowMs - AGY_CACHE_EXPIRY_MS - 5 * MINUTE;
  const agyColdWithCheckpoint = await writeSession(env.sessionsDir, env.root, [
    { type: 'custom', customType: INIT_ENTRY, data: { window: wAgy, hint: 'No notes yet.' }, timestamp: new Date(saveAt - 30 * MINUTE).toISOString() },
    { id: 'u1', ...user('ship it'), timestamp: new Date(saveAt - 26 * MINUTE).toISOString() },
    agyAnswered(agyBig, saveAt - 25 * MINUTE),
    { type: 'custom_message', customType: 'rubato-context-checkpoint-request', content: 'save checkpoint', details: { saveOnly: true }, timestamp: new Date(saveAt - 10_000).toISOString() },
    { type: 'custom', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'Goal done; ready for follow-up.', windowId: wAgy.windowId, throughUserId: 'u1' }, timestamp: new Date(saveAt - 5_000).toISOString() },
    agyAnswered(agyBig, saveAt),
  ]);

  // 4) Sliding-TTL Anthropic past 1h WITH a fresh saveOnly checkpoint -> bypasses cold_context.
  const wAnth = makeWindow();
  const anthSaveAt = nowMs - 90 * MINUTE;
  const anthColdWithCheckpoint = await writeSession(env.sessionsDir, env.root, [
    { type: 'custom', customType: INIT_ENTRY, data: { window: wAnth, hint: 'No notes yet.' }, timestamp: new Date(anthSaveAt - 30 * MINUTE).toISOString() },
    { id: 'u1', ...user('ship it'), timestamp: new Date(anthSaveAt - 26 * MINUTE).toISOString() },
    anthAnswered(anthBig, anthSaveAt - 25 * MINUTE),
    { type: 'custom_message', customType: 'rubato-context-checkpoint-request', content: 'save checkpoint', details: { saveOnly: true }, timestamp: new Date(anthSaveAt - 10_000).toISOString() },
    { type: 'custom', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'Anthropic checkpoint ready.', windowId: wAnth.windowId, throughUserId: 'u1' }, timestamp: new Date(anthSaveAt - 5_000).toISOString() },
    anthAnswered(anthBig, anthSaveAt),
  ]);

  // 5) AGY past 90m with STALE note (work reply happened after now.md, not a saveOnly turn) -> still refused.
  const wStale = makeWindow();
  const agyStaleNote = await writeSession(env.sessionsDir, env.root, [
    { type: 'custom', customType: INIT_ENTRY, data: { window: wStale, hint: 'No notes yet.' }, timestamp: new Date(saveAt - 30 * MINUTE).toISOString() },
    { id: 'u1', ...user('ship it'), timestamp: new Date(saveAt - 26 * MINUTE).toISOString() },
    { type: 'custom', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'Mid-work draft.', windowId: wStale.windowId, throughUserId: 'u1' }, timestamp: new Date(saveAt - 25 * MINUTE).toISOString() },
    agyAnswered(agyBig, saveAt),
  ]);

  // 6) AGY past 90m with fresh checkpoint BUT auto-compact disabled on branch -> still refused.
  const wOff = makeWindow();
  const agyAutoCompactOff = await writeSession(env.sessionsDir, env.root, [
    { type: 'custom', customType: INIT_ENTRY, data: { window: wOff, hint: 'No notes yet.' }, timestamp: new Date(saveAt - 30 * MINUTE).toISOString() },
    { type: 'custom', customType: SESSION_AUTO_COMPACT_ENTRY, data: { enabled: false }, timestamp: new Date(saveAt - 29 * MINUTE).toISOString() },
    { id: 'u1', ...user('ship it'), timestamp: new Date(saveAt - 26 * MINUTE).toISOString() },
    agyAnswered(agyBig, saveAt - 25 * MINUTE),
    { type: 'custom_message', customType: 'rubato-context-checkpoint-request', content: 'save checkpoint', details: { saveOnly: true }, timestamp: new Date(saveAt - 10_000).toISOString() },
    { type: 'custom', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'Fresh but auto-compact off.', windowId: wOff.windowId, throughUserId: 'u1' }, timestamp: new Date(saveAt - 5_000).toISOString() },
    agyAnswered(agyBig, saveAt),
  ]);

  // 7) AGY past 90m with fresh checkpoint BUT summary mode -> still refused.
  const wSummary = makeWindow();
  const agySummaryMode = await writeSession(env.sessionsDir, env.root, [
    { type: 'custom', customType: MODE_ENTRY, data: { mode: 'summary' }, timestamp: new Date(saveAt - 31 * MINUTE).toISOString() },
    { type: 'custom', customType: INIT_ENTRY, data: { window: wSummary, hint: 'No notes yet.' }, timestamp: new Date(saveAt - 30 * MINUTE).toISOString() },
    { id: 'u1', ...user('ship it'), timestamp: new Date(saveAt - 26 * MINUTE).toISOString() },
    agyAnswered(agyBig, saveAt - 25 * MINUTE),
    { type: 'custom_message', customType: 'rubato-context-checkpoint-request', content: 'save checkpoint', details: { saveOnly: true }, timestamp: new Date(saveAt - 10_000).toISOString() },
    { type: 'custom', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'Summary mode.', windowId: wSummary.windowId, throughUserId: 'u1' }, timestamp: new Date(saveAt - 5_000).toISOString() },
    agyAnswered(agyBig, saveAt),
  ]);

  for (const s of [agyWarm, agyColdNoNote, agyColdWithCheckpoint, anthColdWithCheckpoint, agyStaleNote, agyAutoCompactOff, agySummaryMode]) {
    await env.listed(s.id);
  }

  const rows = new Map((await env.api.list({ limit: 50 })).sessions.map((row) => [row.sessionId, row]));
  assert.equal(rows.get(agyWarm.id).cache.state, 'warm');
  assert.equal(rows.get(agyWarm.id).cache.expiresAt, agyWarmAt + AGY_CACHE_EXPIRY_MS);
  assert.equal(rows.get(agyColdNoNote.id).cache.state, 'cold');

  for (const allowed of [agyWarm, agyColdWithCheckpoint, anthColdWithCheckpoint]) {
    const sent = await env.api.send({ from: segno.id, to: allowed.id, text: 'follow up' });
    assert.equal(sent.to.sessionId, allowed.id);
  }
  for (const blocked of [agyColdNoNote, agyStaleNote, agyAutoCompactOff, agySummaryMode]) {
    await assert.rejects(env.api.send({ from: segno.id, to: blocked.id, text: 'follow up' }), { code: 'cold_context' });
  }

  // Global settings.json disabling autoCompactEnabled also prevents roll-on-return exemption.
  await writeFile(path.join(env.root, 'settings.json'), JSON.stringify({ compaction: { autoCompactEnabled: false } }));
  const wGlobalOff = makeWindow();
  const agyGlobalOff = await writeSession(env.sessionsDir, env.root, [
    { type: 'custom', customType: INIT_ENTRY, data: { window: wGlobalOff, hint: 'No notes yet.' }, timestamp: new Date(saveAt - 30 * MINUTE).toISOString() },
    { id: 'u1', ...user('ship it'), timestamp: new Date(saveAt - 26 * MINUTE).toISOString() },
    agyAnswered(agyBig, saveAt - 25 * MINUTE),
    { type: 'custom_message', customType: 'rubato-context-checkpoint-request', content: 'save checkpoint', details: { saveOnly: true }, timestamp: new Date(saveAt - 10_000).toISOString() },
    { type: 'custom', customType: NOTE_ENTRY, data: { path: CHECKPOINT_NOTE, text: 'Fresh but global off.', windowId: wGlobalOff.windowId, throughUserId: 'u1' }, timestamp: new Date(saveAt - 5_000).toISOString() },
    agyAnswered(agyBig, saveAt),
  ]);
  await env.listed(agyGlobalOff.id);
  await assert.rejects(env.api.send({ from: segno.id, to: agyGlobalOff.id, text: 'follow up' }), { code: 'cold_context' });
});

test("a loaded conversation's cache comes from its warmer, with the end of the refreshes it will still send", async (t) => {
  const env = await setup(t, { now: () => 1_789_999_000_000 });
  const session = await env.make('Warm lead');
  const client = await env.client();
  await client.attach(session.id);
  await client.command({ type: 'prompt', message: 'warm-cache' });
  await until(async () => !(await client.snapshot()).state.isStreaming);
  const row = (await env.api.list()).sessions.find((item) => item.sessionId === session.id);
  // The fixture's warmer: warm until 1_790_000_000_000, scheduled through its two-hour session end.
  assert.deepEqual(row.cache, { state: 'warm', expiresAt: 1_790_000_000_000, minutesLeft: 16, warmingUntil: 1_790_000_000_000 + 2 * 3_600_000 });
});

test('cacheWarming sets one conversation\'s warmer the way the context ring does, and refuses what the ring would', async (t) => {
  const env = await setup(t, { now: () => 1_789_999_000_000 });
  const session = await env.make('Long lead');
  const longer = await env.api.cacheWarming({ sessionId: session.id, hours: 6 });
  assert.deepEqual(longer, { sessionId: session.id, title: 'Long lead',
    warming: { mode: 'idle', enabled: true, until: 1_790_000_000_000 + 6 * 3_600_000 },
    cache: { state: 'warm', expiresAt: 1_790_000_000_000, minutesLeft: 16 } });
  const off = await env.api.cacheWarming({ sessionId: session.id, enabled: false });
  assert.equal(off.warming.enabled, false);
  assert.equal(off.cache.warmingUntil, undefined);
  await assert.rejects(env.api.cacheWarming({ sessionId: session.id }), { code: 'invalid' });
  await assert.rejects(env.api.cacheWarming({ sessionId: session.id, hours: 1.5 }), { code: 'invalid' });
  await assert.rejects(env.api.cacheWarming({ sessionId: session.id, enabled: 'yes' }), { code: 'invalid' });
  await assert.rejects(env.api.cacheWarming({ sessionId: randomUUID(), hours: 3 }), { code: 'unknown_session' });
});

test("stop ends a running turn with the app's Stop abort; an idle conversation is left as it is", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true, titleLocked: true });
  const lead = await env.make('Lead');
  const client = await env.client();
  await client.attach(lead.id);
  await client.command({ type: 'prompt', message: 'background' });
  await until(() => env.row(lead.id).status === 'running');
  const stopped = await env.api.stop({ from: segno.id, sessionId: lead.id });
  assert.equal(stopped.stopped, true);
  assert.deepEqual(stopped.unread, []);
  assert.equal(stopped.title, 'Lead');
  assert.equal((await client.snapshot()).state.isStreaming, false, 'the run itself ended, not just the call');
  await until(() => env.row(lead.id).status === 'idle');
  const again = await env.api.stop({ from: segno.id, sessionId: lead.id });
  assert.deepEqual(again, { sessionId: lead.id, title: 'Lead', stopped: false, status: 'idle', unread: [] });
});

test("only a companion stops, renames, archives or deletes another conversation, never its own or another companion's", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true, titleLocked: true });
  const roo = await env.make('Roo', { companion: true, companionId: 'roo', titleLocked: true });
  const lead = await env.make('Lead');
  const other = await env.make('Other lead');
  const calls = {
    stop: (from, sessionId) => env.api.stop({ from, sessionId }),
    rename: (from, sessionId) => env.api.rename({ from, sessionId, title: 'New name' }),
    archive: (from, sessionId) => env.api.remove({ from, sessionId }),
    delete: (from, sessionId) => env.api.remove({ from, sessionId, permanent: true }),
  };
  for (const [name, call] of Object.entries(calls)) {
    await assert.rejects(call(segno.id, segno.id), { code: 'self' }, name);
    await assert.rejects(call(segno.id, roo.id), { code: 'companion' }, name);
    await assert.rejects(call(lead.id, other.id), { code: 'not_companion' }, name);
    await assert.rejects(call(segno.id, randomUUID()), { code: 'unknown_session' }, name);
  }
  assert.equal(env.row(segno.id).title, 'Segno');
  assert.deepEqual(await env.host.threadRequests.pending(), [], 'a refused call asks the app for nothing');
});

test("rename names the session, which the app's thread then shows, and refuses an empty title", async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true, titleLocked: true });
  const lead = await env.make('Lead');
  assert.deepEqual(await env.api.rename({ from: segno.id, sessionId: lead.id, title: '  Parser fix  ' }), { sessionId: lead.id, title: 'Parser fix' });
  await until(() => env.row(lead.id)?.title === 'Parser fix', 'the session name');
  const client = await env.client();
  assert.deepEqual((await client.threadRequests()).map(({ sessionId, action, title }) => ({ sessionId, action, title })),
    [{ sessionId: lead.id, action: 'rename', title: 'Parser fix' }]);
  await assert.rejects(env.api.rename({ from: segno.id, sessionId: lead.id, title: '  ' }), { code: 'invalid' });
  await assert.rejects(env.api.rename({ from: segno.id, sessionId: lead.id, title: 'x'.repeat(513) }), { code: 'invalid' });
});

test('remove archives an idle thread, refuses to archive a running one, and deletes a running one after stopping it', async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true, titleLocked: true });
  const idle = await env.make('Idle lead');
  const busy = await env.make('Busy lead');
  assert.deepEqual(await env.api.remove({ from: segno.id, sessionId: idle.id }),
    { sessionId: idle.id, title: 'Idle lead', action: 'archive', stopped: false, unread: [] });
  const client = await env.client();
  await client.attach(busy.id);
  await client.command({ type: 'prompt', message: 'background' });
  await until(() => env.row(busy.id).status === 'running');
  await assert.rejects(env.api.remove({ from: segno.id, sessionId: busy.id }), { code: 'busy' });
  await assert.rejects(env.api.remove({ from: segno.id, sessionId: busy.id, permanent: 'yes' }), { code: 'invalid' });
  const deleted = await env.api.remove({ from: segno.id, sessionId: busy.id, permanent: true });
  assert.equal(deleted.action, 'delete');
  assert.equal(deleted.stopped, true);
  assert.equal((await client.snapshot()).state.isStreaming, false, 'the app stops a running thread before deleting it');
  // The app takes the requests over the engine's own connection and settles what it applied.
  const app = await env.client();
  const requests = await app.threadRequests();
  assert.deepEqual(requests.map(({ sessionId, action }) => ({ sessionId, action })),
    [{ sessionId: idle.id, action: 'archive' }, { sessionId: busy.id, action: 'delete' }]);
  assert.equal(await app.settleThreadRequests([requests[0].id]), 1);
  assert.deepEqual((await app.threadRequests()).map(({ action }) => action), ['delete']);
  // The conversation's transcript stays, as when the app archives or deletes its thread.
  assert.ok(env.row(idle.id) && env.row(busy.id));
});

test('create writes SCHEDULED_AGY_ENTRY for Antigravity Neon models and returns quota and the lead seats for companions', async (t) => {
  const env = await setup(t, { readQuota: async () => 'Anthropic main 50% | Codex 88% | Neon wk 51%',
    readAllocationLine: () => 'Lead main → agy/main/gemini-4-neon (medium) > anthropic/claude-opus-5-5 (high)' });
  const segno = await env.make('Segno', { companion: true, titleLocked: true });
  const created = await env.api.create({
    from: segno.id,
    cwd: env.root,
    title: 'Neon worker',
    text: 'check status',
    model: 'rubato-agy-cli/agy-rubato-lead/gemini-4-neon',
    thinking: 'high',
  });
  assert.equal(created.thinking, 'high');
  assert.equal(created.quota, 'Anthropic main 50% | Codex 88% | Neon wk 51%');
  assert.equal(created.allocation, 'Lead main → agy/main/gemini-4-neon (medium) > anthropic/claude-opus-5-5 (high)');
  const resolved = await env.host.resolveSession(created.sessionId);
  const raw = await readFile(resolved.file, 'utf8');
  const entries = raw.trim().split('\n').map((line) => JSON.parse(line));
  const agyEntry = entries.find((entry) => entry.type === 'custom' && entry.customType === SCHEDULED_AGY_ENTRY);
  assert.deepEqual(agyEntry?.data, { model: 'rubato-agy-cli/agy-rubato-lead/gemini-4-neon', thinking: 'high' });

  await assert.rejects(
    env.api.create({ from: segno.id, cwd: env.root, text: 'bad', model: 'rubato-agy-cli/bad-slug' }),
    { code: 'invalid' },
  );
  await assert.rejects(
    env.api.create({ from: segno.id, cwd: env.root, text: 'bad claude effort', model: 'agy/main/claude-opus-5-5', thinking: 'xhigh' }),
    { code: 'invalid' },
  );
  const createdClaude = await env.api.create({
    from: segno.id,
    cwd: env.root,
    title: 'Claude worker',
    text: 'check claude',
    model: 'agy/main/claude-opus-5-5',
    thinking: 'high',
  });
  assert.equal(createdClaude.thinking, 'high');

  // Omitting effort on an AGY lead uses the model's real default (never Pi's dummy "off").
  const createdDefaultNeon = await env.api.create({
    from: segno.id,
    cwd: env.root,
    title: 'Neon default effort',
    text: 'check default neon effort',
    model: 'agy/gemini-4-neon',
  });
  assert.equal(createdDefaultNeon.thinking, 'high');
  const defaultNeonRaw = await readFile((await env.host.resolveSession(createdDefaultNeon.sessionId)).file, 'utf8');
  const defaultNeonEntry = defaultNeonRaw.trim().split('\n').map((line) => JSON.parse(line))
    .find((entry) => entry.type === 'custom' && entry.customType === SCHEDULED_AGY_ENTRY);
  assert.deepEqual(defaultNeonEntry?.data, { model: 'agy/gemini-4-neon', thinking: 'high' });

  const createdDefaultCarbon = await env.api.create({
    from: segno.id,
    cwd: env.root,
    title: 'Carbon default effort',
    text: 'check default carbon effort',
    model: 'agy/gemini-4-carbon',
  });
  assert.equal(createdDefaultCarbon.thinking, 'medium');
});

test('read and list include in-flight .live.json progress while a session is running and ignore it once idle', async (t) => {
  const env = await setup(t);
  const lead = await env.make('Neon lead');
  const client = await env.client();
  await client.attach(lead.id);
  await client.command({ type: 'prompt', message: 'background' });
  await until(() => env.row(lead.id).status === 'running');

  const resolved = await env.host.resolveSession(lead.id);
  const beforeRead = await env.api.read({ sessionId: lead.id });
  const baseCount = beforeRead.session.messageCount;
  const turnTs = Date.now();
  const liveSnapshot = {
    updatedAt: turnTs,
    entries: [
      {
        type: 'message',
        timestamp: turnTs,
        message: {
          role: 'assistant',
          timestamp: turnTs,
          content: [
            { type: 'text', text: 'Checking Flex88 account status now.' },
            { type: 'toolCall', id: 'agy-call-1', name: 'bash', arguments: { command: 'vo-account stop-deposits Flex88' } },
          ],
        },
      },
      {
        type: 'message',
        timestamp: turnTs + 50,
        message: {
          role: 'toolResult',
          toolCallId: 'agy-call-1',
          toolName: 'bash',
          content: [{ type: 'text', text: 'status=withdrawn' }],
          isError: false,
          timestamp: turnTs + 50,
        },
      },
    ],
  };
  await writeFile(`${resolved.file}.live.json`, JSON.stringify(liveSnapshot), 'utf8');

  const liveRead = await env.api.read({ sessionId: lead.id });
  assert.equal(liveRead.session.status, 'running');
  assert.equal(liveRead.session.messageCount, baseCount + 2);
  const liveAssistant = liveRead.messages.at(-1);
  assert.equal(liveAssistant.role, 'assistant');
  assert.equal(liveAssistant.isFinal, false);
  assert.match(liveAssistant.text, /Checking Flex88 account status now/);
  assert.deepEqual(liveAssistant.toolCalls, ['bash']);

  const liveWithTools = await env.api.read({ sessionId: lead.id, includeTools: true });
  const liveTool = liveWithTools.messages.at(-1);
  assert.equal(liveTool.role, 'tool');
  assert.equal(liveTool.name, 'bash');
  assert.match(liveTool.text, /status=withdrawn/);

  const listed = await env.api.list({ query: 'Neon lead' });
  const listedLead = listed.sessions.find((s) => s.sessionId === lead.id);
  assert.equal(listedLead.messageCount, baseCount + 2);

  // Stale live files (older than 20 min) are ignored even while running.
  await writeFile(`${resolved.file}.live.json`, JSON.stringify({ ...liveSnapshot, updatedAt: Date.now() - 25 * 60_000 }), 'utf8');
  const staleRead = await env.api.read({ sessionId: lead.id });
  assert.equal(staleRead.session.messageCount, baseCount);
  assert.ok(!staleRead.messages.some((m) => /Checking Flex88/.test(m.text ?? '')));

  // Restore fresh live file, then stop the turn: idle sessions must not show leftover .live.json.
  await writeFile(`${resolved.file}.live.json`, JSON.stringify(liveSnapshot), 'utf8');
  await client.command({ type: 'abort' });
  await until(() => env.row(lead.id).status === 'idle');
  const idleRead = await env.api.read({ sessionId: lead.id });
  assert.ok(!idleRead.messages.some((m) => /Checking Flex88/.test(m.text ?? '')));
});

test('the lead seats returned to a companion follow the stored setting and the quota behind the line', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-seats-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = path.join(dir, 'agent-allocation.json');
  await writeFile(config, JSON.stringify({ version: 1, considerQuota: true,
    seats: {
      leadMain: { usual: [{ model: 'anthropic/claude-opus-5-5', effort: 'high' }, { model: 'agy/main/gemini-4-neon', effort: 'medium' }],
        reserve: [{ model: 'anthropic/claude-opus-5-5-sub', effort: 'high' }] },
      leadLight: { usual: [{ model: 'anthropic/claude-sonnet-5-5', effort: 'high' }], reserve: [] },
    },
    rules: [{ kind: 'fixed', work: 'video, design', model: 'anthropic/claude-opus-5-5', effort: 'high' }] }));
  const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: config };
  const usage = { accounts: [
    { provider: 'anthropic', account: 'main', modelSuffix: '', usageLimits: { windows: [{ label: 'Weekly', kind: 'weekly', usedPercent: 100 }] } },
    { provider: 'google-antigravity', account: 'agy', accountLabel: 'main', usageLimits: { windows: [{ label: 'Gemini · Weekly', kind: 'weekly', usedPercent: 40 }] } },
  ] };
  assert.equal(leadAllocationLine({ usage, env }),
    'Lead deep → agy/gemini-4-neon (medium) > anthropic/claude-opus-5-5-sub (high) | Lead standard → every model is out | video, design, in any seat: anthropic/claude-opus-5-5 (high)');
  assert.equal(leadAllocationLine({ usage: null, env }),
    'Lead deep → anthropic/claude-opus-5-5 (high) > agy/gemini-4-neon (medium) > anthropic/claude-opus-5-5-sub (high) | Lead standard → anthropic/claude-sonnet-5-5 (high) | video, design, in any seat: anthropic/claude-opus-5-5 (high)');
});

test('session_create accepts fresh: true for companions only and rejects non-boolean fresh', async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const lead = await env.make('Lead');

  const created = await env.api.create({ from: segno.id, cwd: env.root, title: 'Fresh topic', text: 'start fresh work', fresh: true });
  assert.ok(created.sessionId);
  await assert.rejects(env.api.create({ from: segno.id, cwd: env.root, text: 'bad type', fresh: 'yes' }), { code: 'invalid' });
  await assert.rejects(env.api.create({ from: lead.id, cwd: env.root, text: 'lead fresh', fresh: true }), { code: 'not_companion' });
});

test('dispatch-reminder uses real sessionLink.list cache facts: cold >100k leads refused by session_send do not block session_create, warm leads do', async (t) => {
  const env = await setup(t);
  const segno = await env.make('Segno', { companion: true });
  const big = { input: 200, output: 300, cacheRead: 290_000, cacheWrite: 500, totalTokens: 291_000 };
  const nowMs = Date.now();
  const coldBig = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', big, { at: nowMs - 5 * 60 * MINUTE })]);
  const warmBig = await writeSession(env.sessionsDir, env.root, [user('go'), answered('anthropic', big, { at: nowMs - 10 * MINUTE })]);
  await env.listed(coldBig.id);
  await env.listed(warmBig.id);

  // Confirm session_send refuses coldBig with cold_context.
  await assert.rejects(env.api.send({ from: segno.id, to: coldBig.id, text: 'follow up' }), { code: 'cold_context' });

  const makeGuard = (finished) => {
    const handlers = {};
    installDispatchReminder(
      { on: (name, handler) => (handlers[name] ??= []).push(handler) },
      { sessionLink: env.api, readPanel: () => ({ leads: [], finished }), now: () => nowMs },
    );
    const ctx = { cwd: env.root, sessionManager: { getBranch: () => [] } };
    let seq = 0;
    const call = async (toolName, input) => {
      const event = { toolCallId: `e${++seq}`, toolName, input };
      for (const h of handlers.tool_call ?? []) {
        const verdict = await h(event, ctx);
        if (verdict?.block) return verdict.reason;
      }
      for (const h of handlers.tool_result ?? []) await h({ ...event, content: [], isError: false }, ctx);
      return undefined;
    };
    return { call };
  };

  const coldOnly = makeGuard([{ sessionId: coldBig.id, title: 'Cold Big', cwd: env.root, outcome: 'completed', at: nowMs - 2 * 60 * MINUTE }]);
  await coldOnly.call('read', { path: '/Users/x/.agents/skills/dispatching/SKILL.md' });
  await coldOnly.call('read', { path: '/Users/x/.agents/skills/model-guide/SKILL.md' });
  assert.equal(await coldOnly.call('session_create', { cwd: env.root, text: 'new topic' }), undefined,
    'cold >100k finished lead does not block session_create');

  const withWarm = makeGuard([
    { sessionId: coldBig.id, title: 'Cold Big', cwd: env.root, outcome: 'completed', at: nowMs - 2 * 60 * MINUTE },
    { sessionId: warmBig.id, title: 'Warm Big', cwd: env.root, outcome: 'completed', at: nowMs - 10 * MINUTE },
  ]);
  await withWarm.call('read', { path: '/Users/x/.agents/skills/dispatching/SKILL.md' });
  await withWarm.call('read', { path: '/Users/x/.agents/skills/model-guide/SKILL.md' });
  assert.equal(await withWarm.call('session_create', { cwd: env.root, text: 'separate topic', fresh: true }), undefined,
    'fresh: true bypasses even when a warm lead exists');
  const reason = await withWarm.call('session_create', { cwd: env.root, text: 'same folder without fresh' });
  assert.match(reason, new RegExp(warmBig.id));
  assert.doesNotMatch(reason, new RegExp(coldBig.id));
  assert.match(reason, /fresh: true/);
});

test('session tools resolve companion aliases for default and user-registered companions across native and external leads', async (t) => {
  const env = await setup(t);
  const rooHome = path.join(env.root, 'roo-home');
  const appHome = path.join(env.root, 'haneul-home');
  const idleHome = path.join(env.root, 'idle-home');
  const dupHome = path.join(env.root, 'dup-home');
  await Promise.all([rooHome, appHome, idleHome, dupHome].map((dir) => mkdir(dir, { recursive: true })));
  const registry = path.join(env.root, 'companions.json');
  const previous = process.env.RUBATO_COMPANIONS_FILE;
  process.env.RUBATO_COMPANIONS_FILE = registry;
  t.after(() => { if (previous === undefined) delete process.env.RUBATO_COMPANIONS_FILE; else process.env.RUBATO_COMPANIONS_FILE = previous; });
  await writeFile(registry, JSON.stringify({
    companions: [
      { id: 'roo', title: 'Roo', aliases: ['루'], home: rooHome, memoryAgent: 'roo' },
      { id: 'companion-a1b2c3d4', title: '하늘', home: appHome, memoryAgent: 'companion-a1b2c3d4', madeInApp: true },
      { id: 'companion-idle0001', title: '미시작', home: idleHome, memoryAgent: 'companion-idle0001', madeInApp: true },
    ],
  }));

  const segno = await env.make('Segno', { companion: true });
  const rooOld = await env.make('Roo old', { companion: true, companionId: 'roo' });
  const rooActive = await env.make('Roo active', { companion: true, companionId: 'roo' });
  const haneul = await env.make('하늘', { companion: true, companionId: 'companion-a1b2c3d4' });
  const lead = await env.make('Lead');
  // state.json marks the active conversation after rotation, overriding older companion rows.
  await writeFile(path.join(rooHome, 'state.json'), JSON.stringify({ sessionId: rooActive.id }));
  await Promise.all([segno, rooOld, rooActive, haneul, lead].map((s) => env.listed(s.id)));

  // Native lead sends to default companion via "companion" and Korean alias without looking up UUID.
  const sentDefault = await env.api.send({ from: lead.id, to: 'companion', text: '세뇨한테 바로 보냄' });
  assert.equal(sentDefault.to.sessionId, segno.id);
  assert.equal(sentDefault.to.companion, true);
  const sentKorean = await env.api.send({ from: lead.id, to: '세뇨', text: '별칭으로 보냄' });
  assert.equal(sentKorean.to.sessionId, segno.id);

  // User-registered companion resolves via companion:<id>, title, and alias, honoring active state.json.
  const sentRooById = await env.api.send({ from: lead.id, to: 'companion:roo', text: '루한테 보냄' });
  assert.equal(sentRooById.to.sessionId, rooActive.id);
  assert.equal(sentRooById.to.companion, true);
  const sentRooByAlias = await env.api.send({ from: lead.id, to: '루', text: '루 별칭으로 보냄' });
  assert.equal(sentRooByAlias.to.sessionId, rooActive.id);

  // App-created companion (generated companion-<hex> id) resolves by title as well as companion:<id>.
  const sentHaneul = await env.api.send({ from: lead.id, to: '하늘', text: '하늘아 안녕' });
  assert.equal(sentHaneul.to.sessionId, haneul.id);
  assert.equal(sentHaneul.to.companion, true);

  // External (AGY ACP) ordinary lead uses the exact same companion alias resolution.
  const agySent = await env.link.fromExternalLead(
    { sessionId: 'agy-thread-1', threadId: 'agy-thread-1', title: 'AGY Lead', cwd: env.root, origin: null },
    'send',
    { to: 'companion:하늘', text: 'AGY 일반 세션에서 보냄' },
  );
  assert.equal(agySent.to.sessionId, haneul.id);
  assert.equal(agySent.to.companion, true);

  // Companion-to-companion messaging works via aliases, while self-send and management stay blocked.
  const peerMsg = await env.api.send({ from: segno.id, to: 'companion:roo', text: '세뇨가 루한테' });
  assert.equal(peerMsg.to.sessionId, rooActive.id);
  await assert.rejects(env.api.send({ from: segno.id, to: 'companion', text: 'self' }), { code: 'self_send' });
  await assert.rejects(env.api.stop({ from: segno.id, sessionId: 'companion' }), { code: 'self' });
  await assert.rejects(env.api.stop({ from: segno.id, sessionId: 'companion:roo' }), { code: 'companion' });
  await assert.rejects(env.api.rename({ from: segno.id, sessionId: '루', title: 'Nope' }), { code: 'companion' });
  await assert.rejects(env.api.remove({ from: segno.id, sessionId: '하늘' }), { code: 'companion' });

  // read, search, wait, and list all work with companion aliases.
  const appendUser = async (file, id, text) => {
    const lines = (await readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
    const leaf = lines.at(-1)?.id ?? null;
    await appendFile(file, `${JSON.stringify({ ...user(text), id, parentId: leaf, timestamp: stamp() })}\n`);
  };
  await appendUser(segno.file, 'p1', 'alias-probe in segno');
  await appendUser(rooActive.file, 'p2', 'alias-probe in roo');
  const readRoo = await env.api.read({ sessionId: '루' });
  assert.equal(readRoo.session.sessionId, rooActive.id);
  const waited = await env.api.wait({ targets: [{ sessionId: 'companion' }, { sessionId: 'companion:roo' }], timeoutMs: 0 });
  assert.deepEqual(waited.polls.map((p) => p.sessionId), [segno.id, rooActive.id]);
  const searchedSegno = await env.api.search({ query: 'alias-probe', sessionId: 'companion' });
  assert.deepEqual(searchedSegno.results.map(idOf), [segno.id]);
  const searchedRoo = await env.api.search({ query: 'alias-probe', sessionId: '루' });
  assert.deepEqual(searchedRoo.results.map(idOf), [rooActive.id]);
  const listedById = await env.api.list({ query: 'companion:roo' });
  assert.ok(listedById.sessions.some((s) => s.sessionId === rooActive.id));

  // Clear runtime errors for companions with no conversation yet, unknown aliases, and duplicate titles.
  await assert.rejects(env.api.send({ from: lead.id, to: '미시작', text: 'hi' }), (err) => {
    assert.equal(err.code, 'unknown_session');
    assert.match(err.message, /has no conversation yet/);
    return true;
  });
  await assert.rejects(env.api.send({ from: lead.id, to: 'companion:ghost', text: 'hi' }), (err) => {
    assert.equal(err.code, 'unknown_session');
    assert.match(err.message, /companion:roo/);
    assert.match(err.message, /companion:companion-a1b2c3d4/);
    return true;
  });
  await writeFile(registry, JSON.stringify({
    companions: [
      { id: 'roo', title: 'Roo', aliases: ['루'], home: rooHome, memoryAgent: 'roo' },
      { id: 'companion-a1b2c3d4', title: '하늘', home: appHome, memoryAgent: 'companion-a1b2c3d4', madeInApp: true },
      { id: 'companion-deadbeef', title: '하늘', home: dupHome, memoryAgent: 'companion-deadbeef', madeInApp: true },
    ],
  }));
  await assert.rejects(env.api.read({ sessionId: '하늘' }), (err) => {
    assert.equal(err.code, 'invalid');
    assert.match(err.message, /companion:companion-a1b2c3d4/);
    assert.match(err.message, /companion:companion-deadbeef/);
    return true;
  });
  const disambiguated = await env.api.read({ sessionId: 'companion:companion-a1b2c3d4' });
  assert.equal(disambiguated.session.sessionId, haneul.id);
});

test('session_read and session_search support sessionId "current", live active-branch accuracy after rewind, beforeEntryId paging, noise filtering, and includeImage', async (t) => {
  const env = await setup(t);
  const pngA = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2c4AAAAASUVORK5CYII=';
  const pngB = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const session = await writeSession(env.sessionsDir, env.root, [
    { type: 'session_info', name: 'History Unification' },
    user('window-1 opening requirement with alpha-token'),
    assistant('window-1 reply discussing alpha-token'),
    { type: 'custom_message', customType: 'rubato-context-checkpoint-request', content: 'checkpoint noise', display: true },
    { type: 'message', message: { role: 'user', rubatoOrigin: 'restart', content: [{ type: 'text', text: 'synthetic restart noise' }], timestamp: Date.now() } },
    { type: 'compaction', firstKeptEntryId: 'e2', summary: '<rubato_context_window_v1>\n{}\n</rubato_context_window_v1>', details: { source: 'rubato-history-notes-v1' } },
    { type: 'message', message: { role: 'user', content: [
      { type: 'text', text: 'window-2 screenshot check\n\n<t3_context version="1">\nwrapper noise\n</t3_context>' },
      { type: 'image', data: pngA, mimeType: 'image/png' },
      { type: 'image', data: pngB, mimeType: 'image/png' },
    ], timestamp: Date.now() } },
    assistant('window-2 analyzed screenshot', { stopReason: 'toolUse', tools: ['read'] }),
    toolResult('tool-secret-payload'),
    assistant('window-2 final answer'),
  ]);
  // Append a rewound-away branch on disk, then branch off e2 (a real tree rewind).
  const rewoundUser = { id: 'e_abandoned_u', parentId: 'e9', timestamp: new Date().toISOString(), type: 'message',
    message: { role: 'user', content: [{ type: 'text', text: 'abandoned-branch-unicorn' }], timestamp: Date.now() } };
  const rewoundAssistant = { id: 'e_abandoned_a', parentId: 'e_abandoned_u', timestamp: new Date().toISOString(), type: 'message',
    message: { role: 'assistant', content: [{ type: 'text', text: 'abandoned reply' }], stopReason: 'stop', timestamp: Date.now() } };
  const activeUser = { id: 'e_active_u', parentId: 'e9', timestamp: new Date().toISOString(), type: 'message',
    message: { role: 'user', content: [{ type: 'text', text: 'active-branch-phoenix' }], timestamp: Date.now() } };
  const activeAssistant = { id: 'e_active_a', parentId: 'e_active_u', timestamp: new Date().toISOString(), type: 'message',
    message: { role: 'assistant', content: [{ type: 'text', text: 'active reply for phoenix' }], stopReason: 'stop', timestamp: Date.now() } };
  await appendFile(session.file, [rewoundUser, rewoundAssistant, activeUser, activeAssistant].map((e) => JSON.stringify(e)).join('\n') + '\n');
  await env.listed(session.id);

  // 1. sessionId: "current" via callerSessionId and fromExternalLead; noise excluded by default.
  await assert.rejects(env.api.read({ sessionId: 'current' }), { code: 'invalid' });
  await assert.rejects(env.api.search({ query: 'phoenix', sessionId: 'current' }), { code: 'invalid' });
  const recent = await env.api.read({ sessionId: 'current', callerSessionId: session.id, messages: 2 });
  assert.deepEqual(recent.messages.map((m) => m.entryId), ['e_active_u', 'e_active_a']);
  assert.equal(recent.truncated, true);

  // 2. Backwards pagination with beforeEntryId steps cleanly across prior windows without noise.
  const page2 = await env.api.read({ sessionId: 'current', callerSessionId: session.id, beforeEntryId: 'e_active_u', messages: 3 });
  assert.equal(page2.before, 'e_active_u');
  assert.deepEqual(page2.messages.map((m) => m.entryId), ['e6', 'e7', 'e9']);
  assert.equal(page2.messages[0].text, 'window-2 screenshot check', 'strips <t3_context> wrapper');
  assert.equal(page2.messages[0].images, 2);
  assert.ok(!JSON.stringify(page2).includes('tool-secret-payload'));
  assert.ok(!JSON.stringify(page2).includes('checkpoint noise'));
  assert.ok(!JSON.stringify(page2).includes('synthetic restart noise'));
  assert.equal(page2.truncated, true);

  const page3 = await env.api.read({ sessionId: 'current', callerSessionId: session.id, beforeEntryId: 'e6', messages: 5 });
  assert.deepEqual(page3.messages.map((m) => m.entryId), ['e1', 'e2']);
  assert.equal(page3.truncated, false);
  await assert.rejects(env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'e6', beforeEntryId: 'e9' }), { code: 'invalid' });

  // 3. Rewound-away entries are excluded from "current" on both session_read and session_search.
  await assert.rejects(env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'e_abandoned_u' }), { code: 'invalid' });
  const abandonedSearch = await env.api.search({ query: 'abandoned-branch-unicorn', sessionId: 'current', callerSessionId: session.id });
  assert.equal(abandonedSearch.results.length, 0, 'off-branch entry is excluded from current search');
  const activeSearch = await env.api.search({ query: 'active-branch-phoenix', sessionId: 'current', callerSessionId: session.id });
  assert.equal(activeSearch.results.length, 1);
  assert.equal(activeSearch.results[0].sessionId, session.id);
  const extSearch = await env.link.fromExternalLead({ sessionId: session.id, title: 'History Unification', cwd: env.root }, 'search', { query: 'alpha-token', sessionId: 'current' });
  assert.equal(extSearch.results.length, 1);
  assert.equal(extSearch.results[0].sessionId, session.id);

  // 4. Live in-memory rewind (before disk flush) is immediately respected by "current".
  const liveEntries = [
    ...session.entries,
    rewoundUser, rewoundAssistant, activeUser, activeAssistant,
    { id: 'e_live_unflushed', parentId: 'e2', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'user', content: [{ type: 'text', text: 'live-memory-rewind-comet' }], timestamp: Date.now() } },
  ];
  const origGetWorker = env.host.getSessionWorker.bind(env.host);
  env.host.getSessionWorker = (id) => id === session.id ? {
    metadata: { file: session.file, cwd: env.root },
    request: async () => undefined,
    runtime: { session: { sessionManager: { getEntries: () => liveEntries, getLeafId: () => 'e_live_unflushed', getSessionName: () => 'History Unification' } } },
  } : origGetWorker(id);
  try {
    const liveRead = await env.api.read({ sessionId: 'current', callerSessionId: session.id, messages: 5 });
    assert.deepEqual(liveRead.messages.map((m) => m.entryId), ['e1', 'e2', 'e_live_unflushed']);
    const liveSearchFound = await env.api.search({ query: 'live-memory-rewind-comet', sessionId: 'current', callerSessionId: session.id });
    assert.equal(liveSearchFound.results.length, 1);
    const liveSearchRewound = await env.api.search({ query: 'active-branch-phoenix', sessionId: 'current', callerSessionId: session.id });
    assert.equal(liveSearchRewound.results.length, 0, 'in-memory rewind drops entries from the old branch immediately');
  } finally {
    env.host.getSessionWorker = origGetWorker;
  }

  // 5. Image re-injection via includeImage + imageIndex with MIME and 4M base64 size guards.
  await assert.rejects(env.api.read({ sessionId: session.id, includeImage: true }), { code: 'invalid' });
  const img0 = await env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'e6', includeImage: true });
  assert.deepEqual(img0.image, { type: 'image', data: pngA, mimeType: 'image/png' });
  const img1 = await env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'e6', includeImage: true, imageIndex: 1 });
  assert.deepEqual(img1.image, { type: 'image', data: pngB, mimeType: 'image/png' });
  await assert.rejects(env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'e6', includeImage: true, imageIndex: 2 }), { code: 'invalid' });

  // Unsupported MIME and oversized (>4,000,000 base64 chars) image are rejected.
  const badImages = [
    { id: 'e_bad_mime', parentId: 'e_active_a', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'user', content: [{ type: 'image', data: pngA, mimeType: 'image/svg+xml' }], timestamp: Date.now() } },
    { id: 'e_too_big', parentId: 'e_bad_mime', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'user', content: [{ type: 'image', data: 'A'.repeat(4_000_001), mimeType: 'image/png' }], timestamp: Date.now() } },
  ];
  await appendFile(session.file, badImages.map((e) => JSON.stringify(e)).join('\n') + '\n');
  await assert.rejects(env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'e_bad_mime', includeImage: true }), { code: 'invalid' });
  await assert.rejects(env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'e_too_big', includeImage: true }), { code: 'invalid' });
});

test('follow-up regressions: fail-closed unreadable live branch, branch-bound .live.json, offsetChars, terminal t3_context, provenance, and folded cursor', async (t) => {
  const env = await setup(t);
  const longPayload = '🍋'.repeat(12_000) + 'MIDDLE_MARKER' + '가'.repeat(12_000) + 'FINAL_MARKER';
  const entries = [
    { id: 'u1', parentId: null, timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'user', content: [{ type: 'text', text: '<t3_context version="1">\nexample\n</t3_context>\nKeep literal example\n\n<t3_context version="1">\napp-envelope-meta\n</t3_context>' }], timestamp: Date.now() } },
    { id: 'a1', parentId: 'u1', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: {} }], stopReason: 'toolUse', timestamp: Date.now() } },
    { id: 'a2', parentId: 'a1', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc2', name: 'bash', arguments: {} }], stopReason: 'toolUse', timestamp: Date.now() } },
    { id: 'a3', parentId: 'a2', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc3', name: 'grep', arguments: {} }], stopReason: 'toolUse', timestamp: Date.now() } },
    { id: 't3', parentId: 'a3', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'toolResult', toolCallId: 'tc3', toolName: 'grep', content: [{ type: 'text', text: longPayload }], isError: false, timestamp: Date.now() } },
    { id: 'a4', parentId: 't3', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: 'disk-only-answer' }], stopReason: 'stop', timestamp: Date.now() } },
    { id: 'w1', parentId: 'a4', timestamp: new Date().toISOString(), type: 'custom_message', customType: 'rubato-session-message', display: false,
      content: 'wake noise body', details: { kind: 'wake', from: { sessionId: 'clock', title: 'Clock' }, text: 'wake noise body' } },
    { id: 'n1', parentId: 'w1', timestamp: new Date().toISOString(), type: 'custom_message', customType: 'rubato-session-message', display: false,
      content: 'notice noise body', details: { kind: 'notice', from: { sessionId: 'rubato', title: 'Rubato' }, text: 'notice noise body' } },
    { id: 'c1', parentId: 'n1', timestamp: new Date().toISOString(), type: 'custom_message', customType: 'rubato-session-message', display: true,
      content: 'telegram hello', details: { kind: 'channel', from: { channel: 'telegram', name: 'Alice', isUser: false }, text: 'telegram hello' } },
    { id: 'x1', parentId: 'c1', timestamp: new Date().toISOString(), type: 'custom_message', customType: 'rubato-custom-note', display: true,
      content: 'custom note payload', details: { text: 'custom note payload' } },
    { id: 'a5', parentId: 'x1', timestamp: new Date().toISOString(), type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: 'final reply' }], stopReason: 'stop', timestamp: Date.now() } },
  ];
  const session = await writeSession(env.sessionsDir, env.root, []);
  await appendFile(session.file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  await env.listed(session.id);

  // 1. Terminal-only <t3_context> stripping preserves literal inline examples while stripping terminal envelope.
  const firstMsg = await env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'u1' });
  assert.match(firstMsg.messages[0].text, /<t3_context version="1">\nexample\n<\/t3_context>\nKeep literal example/);
  assert.doesNotMatch(firstMsg.messages[0].text, /app-envelope-meta/);

  // 2. Folded empty tool-step cursor uses earliest ID (a1), so beforeEntryId: 'a1' steps cleanly to [u1] without repeating a1/a2.
  const foldPage1 = await env.api.read({ sessionId: 'current', callerSessionId: session.id, beforeEntryId: 'c1', messages: 2 });
  assert.deepEqual(foldPage1.messages.map((m) => m.entryId), ['a1', 'a4']);
  assert.deepEqual(foldPage1.messages[0].toolCalls, ['read', 'bash', 'grep']);
  const foldPage2 = await env.api.read({ sessionId: 'current', callerSessionId: session.id, beforeEntryId: 'a1', messages: 2 });
  assert.deepEqual(foldPage2.messages.map((m) => m.entryId), ['u1']);

  // 3. Provenance + default noise filtering: wake/notice/custom_message excluded by default, included with includeTools, and readable via targeted entryId.
  const defaultRecent = await env.api.read({ sessionId: 'current', callerSessionId: session.id, messages: 10 });
  assert.ok(!defaultRecent.messages.some((m) => ['w1', 'n1', 'x1', 't3'].includes(m.entryId)));
  const channelMsg = defaultRecent.messages.find((m) => m.entryId === 'c1');
  assert.equal(channelMsg.kind, 'channel');
  assert.equal(channelMsg.from, 'telegram:Alice (external)');
  const withTools = await env.api.read({ sessionId: 'current', callerSessionId: session.id, messages: 15, includeTools: true });
  assert.ok(withTools.messages.some((m) => m.entryId === 'w1' && m.kind === 'wake'));
  assert.ok(withTools.messages.some((m) => m.entryId === 'n1' && m.kind === 'notice'));
  assert.ok(withTools.messages.some((m) => m.entryId === 'x1' && m.role === 'custom' && m.name === 'rubato-custom-note'));
  const targetCustom = await env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'x1' });
  assert.ok(targetCustom.messages.some((m) => m.entryId === 'x1' && m.text === 'custom note payload'));
  const targetWake = await env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 'w1' });
  assert.ok(targetWake.messages.some((m) => m.entryId === 'w1' && m.text === 'wake noise body'));

  // 4. Long-entry character paging (offsetChars + nextOffsetChars) reconstructs full Unicode text across pages.
  await assert.rejects(env.api.read({ sessionId: 'current', callerSessionId: session.id, offsetChars: 10 }), { code: 'invalid' });
  let offset = 0;
  let rebuilt = '';
  while (offset !== undefined) {
    const page = await env.api.read({ sessionId: 'current', callerSessionId: session.id, entryId: 't3', offsetChars: offset, maxCharsPerMessage: 8_000 });
    const entry = page.messages.find((m) => m.entryId === 't3');
    assert.ok(entry);
    rebuilt += entry.text.replace(/…$/, '');
    offset = page.nextOffsetChars;
  }
  assert.equal(rebuilt, longPayload);

  // 5. Fail closed when live worker active branch is unreadable (never fall back to disk JSONL).
  const origGetWorker = env.host.getSessionWorker.bind(env.host);
  env.host.getSessionWorker = (id) => id === session.id ? {
    metadata: { file: session.file, cwd: env.root },
    request: async () => undefined,
    runtime: { session: { sessionManager: { getEntries: () => { throw new Error('corrupt live leaf'); }, getLeafId: () => 'a5' } } },
  } : origGetWorker(id);
  try {
    await assert.rejects(env.api.read({ sessionId: 'current', callerSessionId: session.id }), { code: 'unreadable' });
    await assert.rejects(env.api.search({ query: 'disk-only-answer', sessionId: 'current', callerSessionId: session.id }), { code: 'unreadable' });
  } finally {
    env.host.getSessionWorker = origGetWorker;
  }

  // 6. Branch-bound .live.json visible to "current" read + search when branchLeafId matches, ignored after rewind.
  let leafId = 'a5';
  const liveSidecar = {
    updatedAt: Date.now(),
    branchLeafId: 'a5',
    entries: [{
      type: 'message',
      id: 'live-turn-a',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: 'streaming-banana-progress' }], stopReason: 'toolUse', timestamp: Date.now() },
    }],
  };
  await writeFile(`${session.file}.live.json`, JSON.stringify(liveSidecar), 'utf8');
  env.host.getSessionWorker = (id) => id === session.id ? {
    metadata: { file: session.file, cwd: env.root },
    request: async () => undefined,
    isBusy: true,
    runtime: { session: { isStreaming: true, sessionManager: { getEntries: () => entries, getLeafId: () => leafId, getSessionName: () => 'Live Test' } } },
  } : origGetWorker(id);
  try {
    const liveRead = await env.api.read({ sessionId: 'current', callerSessionId: session.id, messages: 3 });
    assert.ok(liveRead.messages.some((m) => m.entryId === 'live-turn-a' && m.text.includes('streaming-banana-progress')));
    const liveSearch = await env.api.search({ query: 'streaming-banana-progress', sessionId: 'current', callerSessionId: session.id });
    assert.equal(liveSearch.results.length, 1);
    assert.equal(liveSearch.results[0].hits[0].entryId, 'live-turn-a');

    // Rewind active branch leaf so branchLeafId ('a5') no longer matches ('a4'): stale sidecar must be ignored.
    leafId = 'a4';
    const afterRewindRead = await env.api.read({ sessionId: 'current', callerSessionId: session.id, messages: 5 });
    assert.ok(!afterRewindRead.messages.some((m) => m.text.includes('streaming-banana-progress')));
    const afterRewindSearch = await env.api.search({ query: 'streaming-banana-progress', sessionId: 'current', callerSessionId: session.id });
    assert.equal(afterRewindSearch.results.length, 0);

    // A hosted live worker whose runtime lacks a readable sessionManager must fail closed, never fall back to disk.
    env.host.getSessionWorker = (id) => id === session.id ? {
      request: async () => undefined,
      isBusy: false,
      runtime: { session: {} },
    } : origGetWorker(id);
    await assert.rejects(() => env.api.read({ sessionId: 'current', callerSessionId: session.id, messages: 3 }), { code: 'unreadable' });
    await assert.rejects(() => env.api.search({ query: 'streaming-banana-progress', sessionId: 'current', callerSessionId: session.id }), { code: 'unreadable' });
  } finally {
    env.host.getSessionWorker = origGetWorker;
    await rm(`${session.file}.live.json`, { force: true });
  }
});

test('session_send mode queue on a running Pi session routes to T3 queue when app polls threadRequests and falls back cleanly otherwise', async (t) => {
  const env = await setup(t);
  const sender = await env.make('Sender');
  const target = await env.make('Running Target');

  // Simulate target running in the directory.
  const targetClient = await env.client();
  await targetClient.attach(target.id);
  const worker = env.host.getSessionWorker(target.id);
  const origRequest = worker.request.bind(worker);
  const piDeliveries = [];
  worker.request = async (req) => {
    if (req?.type === 'extension_request' && req.name === DELIVER_REQUEST) {
      piDeliveries.push(req.data);
      return { messageId: req.data.messageId, duplicate: false, state: 'queued', delivery: 'queued' };
    }
    return origRequest(req);
  };
  env.host.directory.change(BACKGROUND_CONTEXT, (draft) => {
    const entry = draft.sessions.find((s) => s.sessionId === target.id);
    if (entry) entry.status = 'running';
  });

  // 1. With an active app consumer polling threadRequests, mode: 'queue' goes through threadRequests with requireActiveRun: true.
  const appClient = await env.client();
  await appClient.threadRequests(); // marks app consumer active
  const sendPromise = env.api.send({ from: sender.id, to: target.id, text: 'Queue me in T3', mode: 'queue', messageId: 'q-app-1' });
  // Wait for the live thread request to arrive and settle it as queued.
  let pending = [];
  for (let i = 0; i < 40; i++) {
    pending = await appClient.threadRequests();
    if (pending.some((r) => r.action === 'send' && r.sessionId === target.id)) break;
    await delay(10);
  }
  const req = pending.find((r) => r.action === 'send' && r.sessionId === target.id);
  assert.ok(req, 'expected live send request in threadRequests');
  assert.equal(req.mode, 'queue');
  assert.equal(req.requireActiveRun, true);
  assert.equal(req.data.messageId, 'q-app-1');
  await appClient.settleThreadRequests([{ id: req.id, ok: true, result: { duplicate: false, state: 'queued', delivery: 'queued' } }]);
  const appAnswer = await sendPromise;
  assert.equal(appAnswer.delivery, 'queued');
  assert.equal(appAnswer.state, 'queued');
  assert.equal(piDeliveries.length, 0, 'T3 queue owns it; Pi extension was not called directly');

  // 2. If the app declines (e.g. thread has no active run yet), session_send falls back cleanly to Pi's DELIVER_REQUEST.
  const fallbackPromise = env.api.send({ from: sender.id, to: target.id, text: 'Fallback queue', mode: 'queue', messageId: 'q-fallback-1' });
  let pending2 = [];
  for (let i = 0; i < 40; i++) {
    pending2 = await appClient.threadRequests();
    if (pending2.some((r) => r.action === 'send' && r.data?.messageId === 'q-fallback-1')) break;
    await delay(10);
  }
  const req2 = pending2.find((r) => r.action === 'send' && r.data?.messageId === 'q-fallback-1');
  assert.ok(req2);
  await appClient.settleThreadRequests([{ id: req2.id, ok: false, error: 'No active run on thread', code: 'no_active_run' }]);
  const fallbackAnswer = await fallbackPromise;
  assert.equal(fallbackAnswer.delivery, 'queued');
  assert.equal(piDeliveries.length, 1);
  assert.equal(piDeliveries[0].messageId, 'q-fallback-1');
  assert.equal(piDeliveries[0].mode, undefined);
});

test('companion session_create defaults to leadLight (standard) when tier is omitted and escalates to leadMain on tier deep or legacy main', async t => {
  const { api, root, make } = await setup(t);
  const companion = await make('Segno', { companion: true });

  const lightLead = await api.create({ from: companion.id, cwd: root, title: 'Default light', text: 'Run routine check.' });
  assert.equal(lightLead.model, 'fixture/local');

  const deepLead = await api.create({ from: companion.id, cwd: root, title: 'Escalated deep', text: 'Deep work.', tier: 'deep' });
  assert.equal(deepLead.model, 'fixture/deep');

  const legacyMainLead = await api.create({ from: companion.id, cwd: root, title: 'Legacy main', text: 'Legacy escalation.', tier: 'main' });
  assert.equal(legacyMainLead.model, 'fixture/deep');
});

test('idle pre-expiry auto-compact timer does not hold companion completion notice', async (t) => {
  const { api, root, make, client } = await setup(t, { followPollMs: 25 });
  const companion = await make('Roo', { companion: true, companionId: 'roo' });
  const created = await api.create({ from: companion.id, cwd: root, title: 'Pre-expiry timer lead', text: 'schedule-auto-compact' });

  // The lead finishes its turn with an idle pre-expiry auto-compact timer armed (`scheduled: 1, active: 0`).
  // Companion follow must notify the companion immediately instead of holding the notice for the timer duration.
  await until(async () => {
    const messages = (await api.read({ from: created.sessionId, sessionId: companion.id, messages: 10 })).messages;
    return messages.some((m) => /Finished its turn\./.test(m.text ?? ''));
  }, 5_000);

  const c = await client();
  await c.attach(created.sessionId);
  const pending = await c.command({ type: 'get_pending_work' });
  assert.equal(pending.streamBlocking, 0);
  assert.equal(pending.autoCompactScheduled, 1);
  assert.equal(pending.total, 1);
  await c.close();
});
