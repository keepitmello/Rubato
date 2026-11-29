import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createThreadRequests } from '../src/thread-requests.mjs';

test('thread requests wait across an engine restart until the app settles them; a newer one of the same kind replaces the older', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-thread-requests-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const file = path.join(root, 'server', 'thread-requests.json');
  const store = createThreadRequests({ file, now: () => 1 });
  await store.add({ sessionId: 'a', action: 'rename', title: 'First' });
  const renamed = await store.add({ sessionId: 'a', action: 'rename', title: ' Second ' });
  const archived = await store.add({ sessionId: 'b', action: 'archive' });
  assert.deepEqual((await store.pending()).map(({ sessionId, action, title }) => ({ sessionId, action, title })),
    [{ sessionId: 'a', action: 'rename', title: 'Second' }, { sessionId: 'b', action: 'archive', title: undefined }]);
  const restarted = createThreadRequests({ file });
  assert.deepEqual(await restarted.pending(), await store.pending());
  assert.equal(await restarted.settle([renamed.id, 'unknown']), 1);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).map((item) => item.id), [archived.id]);
  await assert.rejects(store.add({ sessionId: 'c', action: 'erase' }), TypeError);
  await assert.rejects(store.add({ sessionId: 'c', action: 'rename', title: ' ' }), TypeError);
  await assert.rejects(store.settle('all'), TypeError);
});

test('background notices retain their origin and distinct events, and replay the same event once', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-thread-notices-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const file = path.join(root, 'requests.json');
  const store = createThreadRequests({ file });
  const notice = { id: 'event-1', sessionId: 'child', action: 'notify', threadId: 'parent', runId: 'run',
    text: 'Finished', outcome: 'completed' };
  await store.add(notice);
  await store.add(notice);
  await store.add({ ...notice, id: 'event-2', outcome: 'needs-attention' });
  const restarted = createThreadRequests({ file });
  assert.deepEqual((await restarted.pending()).map(({ at, ...item }) => item),
    [notice, { ...notice, id: 'event-2', outcome: 'needs-attention' }]);
  await assert.rejects(store.add({ ...notice, runId: '' }), /origin/);
  await restarted.settle(['event-1']);
  assert.deepEqual((await restarted.pending()).map(item => item.id), ['event-2']);
});

test('a failed durable write rejects delivery and can be retried', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-thread-write-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const store = createThreadRequests({ file: root });
  await assert.rejects(store.add({ id: 'event', sessionId: 'child', action: 'notify',
    threadId: 'parent', runId: 'run', text: 'Finished', outcome: 'completed' }));
  await assert.rejects(store.add({ id: 'event', sessionId: 'child', action: 'notify',
    threadId: 'parent', runId: 'run', text: 'Finished', outcome: 'completed' }));
});
