import assert from 'node:assert/strict';
import test from 'node:test';
import { mobileMessageEditEdits } from '../mobile/message-edit-edits.mjs';

const edits = mobileMessageEditEdits['apps/mobile/src/state/use-thread-composer-state.ts'];
// Mirror the upstream outbox seam; apply the same overlay that runs in ordinary and Companion threads.
const upstream = [
  '    onWillEnqueue?.();',
  '    enqueue(draft);',
  '    clearComposerDraftContent(threadKey, { deferAttachmentCleanup: true });',
  '    if (freshContext) setFreshSessionPending(threadKey, false);',
  '',
].join('\n');
const body = edits.reduce((s, [anchor, addition, mode]) =>
  s.replace(anchor, mode === 'replace' ? addition : addition + anchor), upstream);
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const send = new AsyncFunction('draft','getComposerDraftSnapshot','rewindBeforeSend','enqueue','clearComposerDraftContent',
  'const threadKey = "mac:thread", thread = { id: "thread", environmentId: "mac" }, activeThreadBusy = false, freshContext = false, onWillEnqueue = undefined;\n' + body);

test('finishing a sent-message rewind clears only the draft actually sent', async () => {
  for (const change of ['unchanged', 'text', 'attachment', 'context']) {
    const original = { text: 'replacement', attachments: [], context: undefined };
    let current = original;
    const queued = [];
    const mac = Promise.withResolvers();
    const pending = send(original, () => current, () => mac.promise, d => queued.push(d), () => { current = undefined; });
    if (change === 'text') current = { ...original, text: 'my next message' };
    if (change === 'attachment') current = { ...original, attachments: [{ id: 'new-photo' }] };
    if (change === 'context') current = { ...original, context: { records: [{ id: 'new-file' }] } };
    const expected = change === 'unchanged' ? undefined : current;
    mac.resolve();
    await pending;
    assert.deepEqual(queued, [original], change);
    assert.equal(current, expected, change);
  }
});
