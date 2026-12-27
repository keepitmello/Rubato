import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAppThreadStore } from '../src/app-threads.mjs';
import { FOLLOW_PREVIEW_CHARS } from '../src/companion-follow.mjs';
import { createSessionLink, LIMITS } from '../src/session-link.mjs';
import { LEAD_ACK } from '../../pi-runtime/features/session-link/message.mjs';
import { createThreadRequests } from '../src/thread-requests.mjs';

function makeFixtureDb(dbPath, workspaceDir) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      default_provider TEXT NOT NULL,
      provider_instance_id TEXT NOT NULL,
      active_provider_thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      deleted_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_provider_threads (
      provider_thread_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      driver TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_provider_sessions (
      provider_session_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      driver TEXT NOT NULL,
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_runtime_requests (
      runtime_request_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      role TEXT NOT NULL,
      streaming INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
  `);

  db.prepare(`INSERT INTO projection_projects VALUES (?, ?, ?, NULL)`).run(
    'proj-1', 'Rubato Lab', workspaceDir,
  );

  db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, 'antigravity', ?, ?, ?, ?, NULL, NULL, ?)`).run(
    'thread-agy-1', 'proj-1', 'AGY Auth Migration', 'agy-rubato-lead',
    'pt-agy-1', '2026-11-29T10:00:00.000Z', '2026-11-29T10:05:00.000Z',
    JSON.stringify({ modelSelection: { instanceId: 'agy-rubato-lead', model: 'gemini-4-pro' } }),
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, 'antigravity', 'idle', ?, ?)`).run(
    'pt-agy-1', 'thread-agy-1', '2026-11-29T10:05:00.000Z',
    JSON.stringify({ nativeThreadRef: { driver: 'antigravity', nativeId: 'acp-native-777' } }),
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, 1, 'completed', ?, ?, ?, '{}')`).run(
    'run-agy-1', 'thread-agy-1', '2026-11-29T10:00:00.000Z', '2026-11-29T10:00:01.000Z', '2026-11-29T10:05:00.000Z',
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, 'user', 0, ?, ?, ?)`).run(
    'msg-1', 'thread-agy-1', 'run-agy-1', '2026-11-29T10:00:00.000Z', '2026-11-29T10:00:00.000Z',
    JSON.stringify({ text: 'Migrate OAuth token refresh to PKCE flow' }),
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, ?, 1, 'file_change', 'completed', ?, ?, ?)`).run(
    'ti-1', 'thread-agy-1', 'run-agy-1', '2026-11-29T10:02:00.000Z', '2026-11-29T10:02:05.000Z',
    JSON.stringify({ fileName: 'src/oauth.ts', diffStr: '+ pkceVerifier()' }),
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, 'assistant', 0, ?, ?, ?)`).run(
    'msg-2', 'thread-agy-1', 'run-agy-1', '2026-11-29T10:05:00.000Z', '2026-11-29T10:05:00.000Z',
    JSON.stringify({ text: 'PKCE OAuth migration is complete and verified.' }),
  );

  db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, 'rubato-pi', ?, ?, ?, ?, NULL, NULL, '{}')`).run(
    'thread-pi-1', 'proj-1', 'Pi Thread', 'rubato-pi-default',
    'pt-pi-1', '2026-11-29T09:00:00.000Z', '2026-11-29T09:05:00.000Z',
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, 'rubato-pi', 'idle', ?, ?)`).run(
    'pt-pi-1', 'thread-pi-1', '2026-11-29T09:05:00.000Z',
    JSON.stringify({ nativeThreadRef: { driver: 'rubato-pi', nativeId: 'pi-session-1' } }),
  );
  db.close();
}

test('listing app threads respects worktrees and keeps the detailed status precedence', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-app-list-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, 'state.sqlite');
  const cwd = path.join(root, 'worktree');
  makeFixtureDb(dbPath, root);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  const store = createAppThreadStore({ dbPath });
  const id = 'thread-agy-1';
  const updatePayload = db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = ?');
  updatePayload.run(JSON.stringify({ worktreePath: cwd }), id);
  assert.deepEqual(await store.list({ cwd: root }), []);
  const check = async (status) => {
    const [item, ...rest] = await store.list({ cwd, query: 'AgY AuTh' });
    assert.equal(rest.length, 0);
    assert.equal(item?.sessionId, id);
    const detailed = await store.describe(id);
    for (const key of ['cwd', 'status', 'live', 'updatedAt', 'messageCount']) assert.equal(item[key], detailed[key], key);
    assert.equal(item.status, status);
    assert.equal(item.messageCount, 2);
  };
  await check('stored');
  db.exec("INSERT INTO orchestration_v2_projection_provider_sessions VALUES ('ps', 'thread-agy-1', 'antigravity', 'ready', 'now', '{}')");
  await check('idle');
  db.exec("UPDATE orchestration_v2_projection_runs SET status = 'queued'");
  await check('running');
  db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('req','thread-agy-1','run-agy-1','pending','now',NULL,'{}')");
  await check('waiting');
  db.exec("UPDATE orchestration_v2_projection_runtime_requests SET status = 'resolved'");
  db.exec("UPDATE orchestration_v2_projection_runs SET status = 'waiting'");
  await check('waiting');
  updatePayload.run(JSON.stringify({ worktreePath: cwd, lineage: { sideChat: true } }), id);
  assert.deepEqual(await store.list({ cwd }), []);
});

test('a description returns the newest non-rolled-back run but takes its status from any active run', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-app-description-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, 'state.sqlite');
  makeFixtureDb(dbPath, root);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  const store = createAppThreadStore({ dbPath });
  const describe = () => store.describe('thread-agy-1');
  db.exec(`
    UPDATE orchestration_v2_projection_runs SET status = 'running';
    INSERT INTO orchestration_v2_projection_runs VALUES
      ('r2', 'thread-agy-1', 2, 'completed', 'now', 'now', 'end', '{"test":true}'),
      ('r3', 'thread-agy-1', 3, 'rolled_back', 'now', NULL, NULL, '{}');
  `);
  const summary = await describe();
  assert.deepEqual({ ...summary.latestRun }, { run_id: 'r2', ordinal: 2, status: 'completed', completed_at: 'end', payload_json: '{"test":true}' });
  assert.equal(summary.status, 'running');
  db.exec("UPDATE orchestration_v2_projection_runs SET status = 'waiting' WHERE ordinal = 1");
  assert.equal((await describe()).status, 'waiting');
  db.exec("UPDATE orchestration_v2_projection_runs SET status = 'rolled_back'");
  assert.equal((await describe()).latestRun, null);
  assert.equal((await describe()).status, 'stored');
});

test('ACP app progress selects the reply from merged content, without making tool work a bare ack', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-agy-progress-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, 'state.sqlite');
  makeFixtureDb(dbPath, root);
  const threads = createAppThreadStore({ dbPath });
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  const progress = () => threads.progress('thread-agy-1', {
    following: true, charsDefault: LIMITS.charsDefault, textCharsLimit: LIMITS.textChars,
  });
  const setMessage = db.prepare('UPDATE orchestration_v2_projection_messages SET payload_json = ? WHERE message_id = ?');
  const otherText = 'Checking… '.repeat(LIMITS.charsDefault);
  const tool = { type: 'toolCall', name: 'edit' };
  const prefix = 'x'.repeat(LIMITS.followPreviewChars);
  const answer = `${prefix}\nRisks: quota.\nDetails: evidence/report.md`;
  const runStatus = db.prepare("UPDATE orchestration_v2_projection_runs SET status = ? WHERE run_id = 'run-agy-1'");
  const project = (text) => setMessage.run(JSON.stringify({ text: otherText + text, content: [
    { type: 'text', text: otherText }, tool, { type: 'text', text },
  ] }), 'msg-2');
  project(answer);
  const complete = await progress();
  assert.equal(LIMITS.followPreviewChars, FOLLOW_PREVIEW_CHARS);
  assert.equal(LIMITS.charsDefault, 1200);
  assert.deepEqual(complete.final, { entryId: 'msg-2', text: `${prefix}…`, fullText: answer });
  assert.deepEqual(complete.repeatOf, { steps: ['msg-2'], text: answer });
  assert.ok(complete.latestAssistant.text.startsWith('Checking…'));
  assert.equal(complete.latestAssistant.text.length, LIMITS.followPreviewChars + 1);
  // Non-following callers (e.g. session_wait / session_read) keep the 1200-char default cap.
  const nonFollowing = () => threads.progress('thread-agy-1', {
    following: false, charsDefault: LIMITS.charsDefault, textCharsLimit: LIMITS.textChars,
  });
  const atLimit = 'a'.repeat(LIMITS.charsDefault - 1) + '!';
  project(atLimit);
  assert.deepEqual((await nonFollowing()).final, { entryId: 'msg-2', text: atLimit });
  project(atLimit + '?');
  assert.deepEqual((await nonFollowing()).final, { entryId: 'msg-2', text: atLimit + '…' });

  // The inline tool block counts even when a separate tool projection is unavailable.
  db.exec('DELETE FROM orchestration_v2_projection_turn_items');
  setMessage.run(JSON.stringify({ text: 'Work', context: {
    records: [{ kind: 'rubato-session', payload: { kind: 'create', messageId: 'handoff' } }],
  } }), 'msg-1');
  project(LEAD_ACK);
  assert.equal((await progress()).handoffAck, false);
  assert.equal((await progress()).final.text, LEAD_ACK);
  setMessage.run(JSON.stringify({ text: LEAD_ACK }), 'msg-2');
  assert.equal((await progress()).handoffAck, true);

  project('');
  for (const [status, stopReason] of [['interrupted', 'aborted'], ['failed', 'error']]) {
    runStatus.run(status);
    const partial = await progress();
    assert.equal(partial.final.stopReason, stopReason);
    assert.equal(partial.final.fullText, otherText);
    assert.equal(partial.repeatOf, undefined);
  }
  runStatus.run('running');
  assert.equal((await progress()).final, undefined);
});

test('AGY ACP threads interoperate across session_list, session_read, session_search, session_send, session_wait, and companion controls', async (t) => {
  const root = mkdtempSync('/tmp/rubato-agy-threads-');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const agyOnlyWorkspace = path.join(root, 'agy-only-workspace');
  const piWorkspace = path.join(root, 'pi-workspace');
  const sessionsDir = path.join(root, 'sessions');
  const requestsFile = path.join(root, 'thread-requests.json');
  const dbPath = path.join(root, 'state.sqlite');
  mkdirSync(agyOnlyWorkspace, { recursive: true });
  mkdirSync(piWorkspace, { recursive: true });
  mkdirSync(sessionsDir, { recursive: true });
  makeFixtureDb(dbPath, agyOnlyWorkspace);

  writeFileSync(path.join(sessionsDir, '2026-11-29T09-00-00-000Z_pi-session-1.jsonl'), [
    JSON.stringify({ type: 'session', id: 'pi-session-1', cwd: piWorkspace, timestamp: '2026-11-29T09:00:00.000Z' }),
    JSON.stringify({ type: 'session_info', id: 'si-1', timestamp: '2026-11-29T09:00:01.000Z', name: 'Pi Frontend Session' }),
    JSON.stringify({ type: 'message', id: 'pm-1', timestamp: '2026-11-29T09:05:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'UI ready.' }] } }),
  ].join('\n') + '\n');

  const subagentStateDir = path.join(agyOnlyWorkspace, '.rubato', 'task');
  const subagentTasksDir = path.join(subagentStateDir, 'tasks');
  const subSessionDir = path.join(subagentStateDir, 'children', 'st_pkce01', 'sessions', 'st_pkce01');
  mkdirSync(subagentTasksDir, { recursive: true });
  mkdirSync(subSessionDir, { recursive: true });
  const subSessionFile = path.join(subSessionDir, 'sub-session.jsonl');
  writeFileSync(subSessionFile, [
    JSON.stringify({ type: 'session', id: 'sub-sess-1', cwd: agyOnlyWorkspace, timestamp: '2026-11-29T10:03:00.000Z' }),
    JSON.stringify({ type: 'message', id: 'm1', timestamp: '2026-11-29T10:03:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Checked PKCE edge cases in Safari.' }] } }),
  ].join('\n') + '\n');
  writeFileSync(path.join(subagentTasksDir, 'st_pkce01.json'), JSON.stringify({
    task_id: 'st_pkce01',
    title: 'Verify Safari PKCE callback',
    prompt: 'Check PKCE callback handling in Safari',
    status: 'completed',
    parent_session_id: 'thread-agy-1',
    session_file: subSessionFile,
    created_at: Date.parse('2026-11-29T10:03:00.000Z'),
    updated_at: Date.parse('2026-11-29T10:04:00.000Z'),
  }));

  const appThreads = createAppThreadStore({ dbPath });
  const threadRequests = createThreadRequests({ filePath: requestsFile });
  const directoryRows = [
    {
      sessionId: 'pi-session-1',
      cwd: piWorkspace,
      title: 'Pi Frontend Session',
      status: 'idle',
      runtimeId: null,
      createdAt: Date.parse('2026-11-29T09:00:00.000Z'),
      modifiedAt: Date.parse('2026-11-29T09:05:00.000Z'),
      messageCount: 1,
    },
    {
      sessionId: 'segno-1',
      cwd: piWorkspace,
      title: 'Segno',
      status: 'idle',
      runtimeId: 'rt-segno',
      companion: true,
      companionId: 'segno',
      createdAt: Date.parse('2026-11-29T08:00:00.000Z'),
      modifiedAt: Date.parse('2026-11-29T08:05:00.000Z'),
      messageCount: 1,
    },
  ];
  const fakeHost = {
    directory: { value: { sessions: directoryRows } },
    threadRequests,
    getSessionWorker: () => null,
    resolveSession: async (id) => {
      if (id === 'pi-session-1') return { file: path.join(sessionsDir, '2026-11-29T09-00-00-000Z_pi-session-1.jsonl'), title: 'Pi Frontend Session', cwd: piWorkspace };
      throw new Error('not found');
    },
    pendingQuestions: () => [],
  };

  const link = createSessionLink();
  link.bind({
    socketPath: path.join(root, 'unused.sock'),
    serverId: 'srv-1',
    sessionsDir,
    host: fakeHost,
    appThreads,
  });
  t.after(() => link.close());

  const listed = await link.list({});
  assert.equal(listed.sessions.some((s) => s.sessionId === 'thread-agy-1' && s.title === 'AGY Auth Migration'), true);
  assert.equal(listed.sessions.some((s) => s.sessionId === 'thread-pi-1'), false);

  const readByThread = await link.read({ sessionId: 'thread-agy-1', includeTools: true });
  assert.equal(readByThread.session.title, 'AGY Auth Migration');
  assert.ok(readByThread.messages.some((m) => /PKCE OAuth migration is complete/.test(m.text ?? '')));
  assert.ok(readByThread.messages.some((m) => m.role === 'tool' && m.name === 'edit'));

  const readByNative = await link.read({ sessionId: 'acp-native-777' });
  assert.equal(readByNative.session.sessionId, 'thread-agy-1');

  const found = await link.search({ query: 'PKCE' });
  assert.equal(found.results.some((h) => (h.sessionId ?? h.id) === 'thread-agy-1'), true);
  assert.equal(found.results.some((h) => (h.agentId ?? h.id) === 'st_pkce01'), true);

  const selfExcluded = await link.fromExternalLead(
    { sessionId: 'thread-agy-1', threadId: 'thread-agy-1', cwd: agyOnlyWorkspace, title: 'Antigravity' },
    'search',
    { query: 'PKCE' },
  );
  assert.equal(selfExcluded.results.some((h) => (h.sessionId ?? h.id) === 'thread-agy-1'), false);

  await assert.rejects(
    () => link.fromExternalLead(
      { sessionId: 'thread-agy-1', threadId: 'thread-agy-1', cwd: agyOnlyWorkspace, title: 'Antigravity' },
      'send',
      { to: 'acp-native-777', text: 'loop' },
    ),
    /itself/,
  );

  const pendingSend = link.send({
    from: 'pi-session-1',
    to: 'acp-native-777',
    text: 'UI is wired! Can you check token expiry?',
    messageId: 'msg-dedup-1',
  });
  await new Promise((r) => setTimeout(r, 20));
  const queued = (await threadRequests.pending());
  assert.equal(queued.length, 1);
  assert.equal(queued[0].action, 'send');
  assert.equal(queued[0].sessionId, 'thread-agy-1');
  assert.equal(queued[0].data.from.sessionId, 'pi-session-1');
  assert.equal(queued[0].data.from.title, 'Pi Frontend Session');
  await threadRequests.settle([{
    id: queued[0].id,
    ok: true,
    result: { duplicate: false, state: 'written', delivery: 'started' },
  }]);
  const sendOutcome = await pendingSend;
  assert.equal(sendOutcome.to.sessionId, 'thread-agy-1');
  assert.equal(sendOutcome.delivery, 'started');
  assert.equal(sendOutcome.state, 'written');

  const db2 = new DatabaseSync(dbPath);
  db2.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, 'antigravity', ?, ?, ?, ?, NULL, NULL, '{}')`).run(
    'thread-agy-2', 'proj-1', 'AGY Docs Thread', 'agy-rubato-lead',
    'pt-agy-2', '2026-11-29T10:10:00.000Z', '2026-11-29T10:10:00.000Z',
  );
  db2.prepare(`INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, 'antigravity', 'idle', ?, '{}')`).run(
    'pt-agy-2', 'thread-agy-2', '2026-11-29T10:10:00.000Z',
  );
  db2.close();

  const agyToAgy = link.fromExternalLead(
    { sessionId: 'thread-agy-1', threadId: 'thread-agy-1', cwd: agyOnlyWorkspace, title: 'Antigravity', origin: { threadId: 'thread-agy-1', runId: 'run-agy-1' } },
    'send',
    { to: 'thread-agy-2', text: 'Please document the new PKCE flow.' },
  );
  await new Promise((r) => setTimeout(r, 20));
  const agySendReq = (await threadRequests.pending()).find((r) => r.sessionId === 'thread-agy-2');
  assert.ok(agySendReq);
  assert.deepEqual(agySendReq.data.from, {
    sessionId: 'thread-agy-1',
    title: 'AGY Auth Migration',
    cwd: agyOnlyWorkspace,
  });
  await threadRequests.settle([{
    id: agySendReq.id,
    ok: true,
    result: { duplicate: false, state: 'written', delivery: 'started' },
  }]);
  const agySendRes = await agyToAgy;
  assert.equal(agySendRes.background, true);

  const waited = await link.wait({ targets: [{ sessionId: 'thread-agy-1' }], timeoutMs: 200 });
  assert.equal(waited.timedOut, false);
  assert.equal(waited.wake?.sessionId, 'thread-agy-1');
  assert.equal(waited.wake?.reason, 'completed');

  // Queue mode (`mode: 'queue'`) to an ACP thread preserves mode='queue' (never silently steered),
  // and queued runs keep thread status 'running' until finished; session_stop returns unread queued items.
  const db3 = new DatabaseSync(dbPath);
  db3.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, 2, 'queued', ?, NULL, NULL, '{}')`).run(
    'run-agy-queued', 'thread-agy-2', '2026-11-29T10:11:00.000Z',
  );
  db3.close();

  const listWhileQueued = await link.list({});
  assert.equal(listWhileQueued.sessions.find((s) => s.sessionId === 'thread-agy-2')?.status, 'running');

  const pendingQueueSend = link.send({
    from: 'segno-1',
    to: 'thread-agy-2',
    text: 'After documenting PKCE, check rate limits.',
    mode: 'queue',
  });
  await new Promise((r) => setTimeout(r, 20));
  const queueReq = (await threadRequests.pending()).find((r) => r.action === 'send' && r.sessionId === 'thread-agy-2');
  assert.ok(queueReq);
  assert.equal(queueReq.mode, 'queue');
  await threadRequests.settle([{
    id: queueReq.id,
    ok: true,
    result: { duplicate: false, state: 'queued', delivery: 'queued' },
  }]);
  const queueRes = await pendingQueueSend;
  assert.equal(queueRes.delivery, 'queued');
  assert.equal(queueRes.state, 'queued');

  const pendingStop = link.stop({ from: 'segno-1', sessionId: 'thread-agy-2' });
  await new Promise((r) => setTimeout(r, 20));
  const stopReq = (await threadRequests.pending()).find((r) => r.action === 'stop' && r.sessionId === 'thread-agy-2');
  assert.ok(stopReq);
  await threadRequests.settle([{
    id: stopReq.id,
    ok: true,
    result: { stopped: true, unread: ['After documenting PKCE, check rate limits.'] },
  }]);
  const stopRes = await pendingStop;
  assert.equal(stopRes.stopped, true);
  assert.deepEqual(stopRes.unread, ['After documenting PKCE, check rate limits.']);

  await assert.rejects(() => link.cacheWarming({ sessionId: 'thread-agy-1', enabled: true }), /Antigravity ACP/);
  await assert.rejects(() => link.fork({ sessionId: 'thread-agy-1' }), /Antigravity ACP/);

  const renamed = await link.rename({ from: 'segno-1', sessionId: 'thread-agy-1', title: 'AGY OAuth PKCE' });
  assert.equal(renamed.title, 'AGY OAuth PKCE');
  assert.equal((await threadRequests.pending()).some((r) => r.action === 'rename' && r.sessionId === 'thread-agy-1'), true);
});

test('statev2 wins over empty legacy DB; archived ACP and Pi share the index; deletes drop out', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-app-search-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessionsDir = path.join(root, 'sessions');
  const state = path.join(root, 'userdata');
  mkdirSync(state);
  mkdirSync(sessionsDir);
  writeFileSync(path.join(state, 'state.sqlite'), '');
  const dbPath = path.join(state, 'statev2.sqlite');
  makeFixtureDb(dbPath, root);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  db.exec("UPDATE orchestration_v2_projection_threads SET archived_at='2026-12-01' WHERE thread_id='thread-agy-1'");
  db.prepare("UPDATE orchestration_v2_projection_messages SET payload_json=? WHERE message_id='msg-2'")
    .run(JSON.stringify({ content: [{ type: 'toolCall', name: 'edit', arguments: { file: 'inlineCallOnly' } },
      { type: 'text', text: 'PKCE ready' }] }));
  const appThreads = createAppThreadStore({ env: { T3CODE_HOME: root } });
  assert.equal(appThreads.resolveDb(), dbPath);
  assert.deepEqual(await appThreads.list(), []);
  writeFileSync(path.join(sessionsDir, 'pi.jsonl'), [
    { type: 'session', id: 'pi-search', cwd: root },
    { type: 'message', id: 'first', message: { role: 'user', content: 'PKCE 설계' } },
  ].map(e => JSON.stringify(e)).join('\n'));
  const { createInspector } = await import('../src/session-inspect.mjs');
  const { search } = createInspector({ agentDir: root, sessionsDir, cwds: () => [root], appThreads });
  const ids = async (query, tools = false) => (await search({ query, tools })).results.map(s => s.sessionId).sort();
  assert.deepEqual(await ids('PKCE'), ['pi-search', 'thread-agy-1']);
  assert.deepEqual(await ids('pkceVerifier'), []);
  assert.deepEqual(await ids('pkceVerifier', true), ['thread-agy-1']);
  assert.deepEqual(await ids('inlineCallOnly', true), ['thread-agy-1']);
  assert.deepEqual(await ids('inlineCallOnly'), []);
  assert.deepEqual(await ids('pkceVerifier'), []);
  assert.deepEqual(await ids('AGY'), ['thread-agy-1']);
  const index = new DatabaseSync(path.join(root, 'server', 'session-search.sqlite'));
  t.after(() => index.close());
  index.exec('CREATE TABLE writes(key); CREATE TRIGGER watch AFTER INSERT ON sources BEGIN INSERT INTO writes VALUES(new.key); END;');
  await ids('PKCE');
  assert.equal(index.prepare('SELECT COUNT(*) n FROM writes').get().n, 0);
  db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES ('msg-new','thread-agy-1','run-agy-1','user',0,?,?,?)`)
    .run('2026-12-02', '2026-12-02', JSON.stringify({ text: '맥 미니' }));
  const found = await search({ query: '맥미니' });
  const entryId = found.results[0].hits[0].entryId;
  assert.equal(entryId, 'msg-new');
  assert.equal((await appThreads.read('thread-agy-1', { entryId, count: 2, chars: 200 })).around, entryId);
  const page1 = await appThreads.read('thread-agy-1', { entryId: 'msg-1', count: 2, chars: 5, offsetChars: 0, tools: false });
  assert.equal(page1.nextOffsetChars, 5);
  assert.equal(page1.messages[0].offsetChars, 0);
  assert.ok(page1.messages[0].totalChars > 5);
  const page2 = await appThreads.read('thread-agy-1', { entryId: 'msg-1', count: 2, chars: 5, offsetChars: page1.nextOffsetChars, tools: false });
  assert.equal(page2.messages[0].offsetChars, 5);
  assert.equal(index.prepare('SELECT COUNT(*) n FROM writes').get().n, 1);
  db.exec("UPDATE orchestration_v2_projection_threads SET deleted_at='2026-12-03'");
  assert.deepEqual(await ids('PKCE'), ['pi-search']);
  assert.deepEqual(await ids('맥미니'), []);
});

for (const failure of ['missing table', 'corrupt database', 'missing timeline table', 'locked database']) {
  test(`native search survives app ${failure}`, async t => {
    const root = mkdtempSync(path.join(tmpdir(), 'rb-app-failure-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const sessionsDir = path.join(root, 'sessions');
    mkdirSync(sessionsDir);
    writeFileSync(path.join(sessionsDir, 'native.jsonl'), [
      { type: 'session', id: 'native', cwd: root },
      { type: 'message', id: 'u', message: { role: 'user', content: 'nativeProbe' } },
    ].map(e => JSON.stringify(e)).join('\n'));
    const dbPath = path.join(root, 'statev2.sqlite');
    if (failure === 'corrupt database') writeFileSync(dbPath, 'not a sqlite db');
    else {
      makeFixtureDb(dbPath, root);
      const db = new DatabaseSync(dbPath);
      t.after(() => db.close());
      if (failure === 'missing table') db.exec('DROP TABLE projection_projects');
      if (failure === 'missing timeline table') db.exec('DROP TABLE orchestration_v2_projection_runs');
      if (failure === 'locked database') db.exec('BEGIN EXCLUSIVE');
    }
    const { createInspector } = await import('../src/session-inspect.mjs');
    const { search } = createInspector({ agentDir: root, sessionsDir, cwds: () => [root], appThreads: createAppThreadStore({ dbPath }) });
    const { results } = await search({ query: 'nativeProbe', tools: true });
    assert.deepEqual(results.map(r => r.sessionId), ['native']);
  });
}

test('a session-specific search visits only that app thread and preserves the rest of the index', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-specific-app-search-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sessionsDir = path.join(root, 'sessions');
  mkdirSync(sessionsDir);
  const dbPath = path.join(root, 'statev2.sqlite');
  makeFixtureDb(dbPath, root);
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  db.exec(`
    INSERT INTO orchestration_v2_projection_threads
      VALUES ('other','proj-1','Recording session','antigravity','fixture',NULL,'2026-01-01','2026-01-01',NULL,NULL,'{}');
    INSERT INTO orchestration_v2_projection_messages
      VALUES ('note','other',NULL,'user',0,'2026-01-01','2026-01-01','{"text":"Review the recording"}');
  `);
  const store = createAppThreadStore({ dbPath });
  const visited = [];
  const appThreads = { ...store, indexThreads(visit, ...args) {
    return store.indexThreads((source, load) => { visited.push(source.id); return visit(source, load); }, ...args);
  } };
  const { createInspector } = await import('../src/session-inspect.mjs');
  const { search } = createInspector({ agentDir: root, sessionsDir, cwds: () => [], appThreads });
  assert.deepEqual((await search({ query: 'recording' })).results.map(r => r.sessionId), ['other']);
  assert.deepEqual(visited.splice(0).sort(), ['other', 'thread-agy-1']);
  assert.deepEqual((await search({ query: 'PKCE', sessionId: 'thread-agy-1' })).results.map(r => r.sessionId), ['thread-agy-1']);
  assert.deepEqual(visited.splice(0), ['thread-agy-1']);
  const index = new DatabaseSync(path.join(root, 'server', 'session-search.sqlite'));
  t.after(() => index.close());
  assert.ok(index.prepare('SELECT 1 FROM sources WHERE key=?').get('app:other'));
  db.exec("UPDATE orchestration_v2_projection_threads SET deleted_at='2026-01-03' WHERE thread_id='thread-agy-1'");
  assert.deepEqual((await search({ query: 'PKCE', sessionId: 'thread-agy-1' })).results, []);
  assert.deepEqual(visited, []);
  assert.deepEqual(index.prepare('SELECT id FROM sources').all().map(row => row.id), ['other']);
});
