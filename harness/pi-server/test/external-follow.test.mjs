import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { externalFollowStore, externalNotice, validExternalOrigin } from '../src/external-follow.mjs';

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
