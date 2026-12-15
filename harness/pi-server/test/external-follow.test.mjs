import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { externalFollowStore, externalNotice, validExternalOrigin } from '../src/external-follow.mjs';
import { startSessionServer } from '../src/host.mjs';
import { SessionClient } from '../src/client.mjs';

test('external handoff records survive reopening the engine store', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-external-follow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'server', 'external-follow.json');
  assert.deepEqual(externalFollowStore(file).load(), {});
  const records = { child: { companionId: 'parent', originRunId: 'run', messageId: 'handoff',
    base: { final: null, waiting: false, ui: [] }, started: true, since: 1 } };
  externalFollowStore(file).save(records);
  assert.deepEqual(externalFollowStore(file).load(), records);
  externalFollowStore(file).save({});
  assert.deepEqual(externalFollowStore(file).load(), {});
});

test('a replay uses the same event id; questions and completion are distinct bounded reports', () => {
  const event = { originRunId: 'run', messageId: 'handoff', outcome: 'completed', final: 'answer', ui: [] };
  const first = externalNotice('parent', 'child', 'x'.repeat(10_000), event);
  assert.deepEqual(externalNotice('parent', 'child', 'x'.repeat(10_000), structuredClone(event)), first);
  assert.ok(first.text.length < 6500);
  assert.match(first.text, /session_read/);
  const question = { ...event, outcome: 'needs-attention', ui: ['b', 'a'] };
  const asked = externalNotice('parent', 'child', 'Choose', question);
  assert.notEqual(asked.id, first.id);
  assert.equal(externalNotice('parent', 'child', 'Choose', { ...question, ui: ['a', 'b'], final: 'later' }).id, asked.id);
  assert.notEqual(externalNotice('parent', 'child', 'Done', { ...event, originRunId: 'new-run' }).id, first.id);
});

test('only bounded explicit thread and run ids are origins', () => {
  assert.equal(validExternalOrigin({ threadId: 'thread', runId: 'run' }), true);
  for (const origin of [null, undefined, {}, { threadId: 'thread' }, { threadId: '', runId: 'run' },
    { threadId: 'thread', runId: 'r'.repeat(513) }]) assert.equal(validExternalOrigin(origin), false);
});

test('externalLeadNotify queues a durable notify thread request bound to workspace and thread', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-ext-notify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const socketPath = path.join(root, 'pi.sock');
  const workspace = path.join(root, 'ws');
  const server = await startSessionServer({
    socketPath,
    sessionsDir: path.join(root, 'sessions'),
    threadRequestsPath: path.join(root, 'thread-requests.json'),
    pollMs: 0,
  });
  const client = new SessionClient({ socketPath, serverId: server.serverId });
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await client.connect();

  const added = await client.externalLeadNotify(workspace, {
    id: 'agy-bg:1',
    threadId: 'thread-1',
    runId: 'run-1',
    outcome: 'completed',
    summary: 'Background agent completed',
    text: 'Agent a1 completed.',
  });
  assert.equal(added.action, 'notify');
  assert.equal(added.threadId, 'thread-1');
  assert.equal(added.runId, 'run-1');
  assert.equal(added.summary, 'Background agent completed');

  const pending = await client.threadRequests();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, 'agy-bg:1');
  assert.equal(pending[0].summary, 'Background agent completed');

  // Rejects mismatched thread, mismatched workspace, or invalid outcome.
  await assert.rejects(() => client.externalLeadNotify(workspace, {
    id: 'agy-bg:2', threadId: 'thread-2', runId: 'run-1', outcome: 'completed', text: 'wrong thread',
  }));
  await assert.rejects(() => client.externalLeadNotify(path.join(root, 'other'), {
    id: 'agy-bg:3', threadId: 'thread-1', runId: 'run-1', outcome: 'completed', text: 'wrong ws',
  }));
  await assert.rejects(() => client.externalLeadNotify(workspace, {
    id: 'agy-bg:4', threadId: 'thread-1', runId: 'run-1', outcome: 'invalid', text: 'bad outcome',
  }));

  // Cancelling a pending notice drops the unsettled notify immediately and queues cancel-notice.
  const cancelled = await client.externalLeadCancelNotice(workspace, {
    id: 'agy-bg:1',
    threadId: 'thread-1',
    runId: 'run-1',
  });
  assert.equal(cancelled.action, 'cancel-notice');
  assert.equal(cancelled.targetId, 'agy-bg:1');
  const afterCancel = await client.threadRequests();
  assert.equal(afterCancel.length, 1);
  assert.equal(afterCancel[0].action, 'cancel-notice');
  assert.equal(afterCancel[0].targetId, 'agy-bg:1');
});
