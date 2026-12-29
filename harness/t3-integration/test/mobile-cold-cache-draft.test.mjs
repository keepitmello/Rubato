import assert from 'node:assert/strict';
import test from 'node:test';
import { mobileColdCacheEdits } from '../mobile/cold-cache-edits.mjs';

const path = 'apps/mobile/src/state/use-thread-composer-state.ts';
const send = mobileColdCacheEdits[path].find(([anchor]) => anchor.includes('const freshContext'))[1];
const beforeQueue = send.slice(0, send.indexOf('    const metadata = makeQueuedMessageMetadata();'));
const run = new Function('confirmColdCacheBeforeSend', 'appAtomRegistry', 'composerDraftsAtom', 'composerContextImportsAtom', `
  return (async () => {
    const thread = { environmentId: 'mac', id: 'thread' }, threadKey = 'mac:thread';
    const beforeDispatch = undefined, isFreshSessionPending = () => false;
    const activeThreadBusy = false, runlessWorkActive = false, selectedThreadCreation = null, idleStructure = null;
    ${beforeQueue}
    return 'queue';
  })();
`);

test('a mobile send waiting on the Mac never consumes a newer draft or an incoming paste', async () => {
  const key = 'mac:thread';
  for (const change of ['none', 'other thread', 'typed', 'attachment', 'pasting', 'cancel']) {
    const drafts = { [key]: { text: 'original' } };
    const imports = {};
    let reply;
    const pending = run(() => new Promise(resolve => { reply = resolve; }), { get: atom => atom }, drafts, imports);
    if (change === 'other thread') drafts.other = { text: 'another conversation' };
    if (change === 'typed') drafts[key] = { text: 'new unsent text' };
    if (change === 'attachment') drafts[key] = { text: 'original', attachments: [{ id: 'photo' }] };
    if (change === 'pasting') imports[key] = true;
    reply(change !== 'cancel');
    assert.equal(await pending, ['none', 'other thread'].includes(change) ? 'queue' : null, change);
  }
});
