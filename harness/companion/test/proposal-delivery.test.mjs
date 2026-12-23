import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import test from 'node:test';
import { writeSettings, writeState } from '../companion.mjs';
import { choosePresentation, listPresentations, markRead, readPresentation } from '../presentations.mjs';
import { deliverProposals, syncProposalDecision } from '../proposal-delivery.mjs';
import { reviewProposals } from '../proposal-review.mjs';
import { mutateProposal, readProposals, writeProposal } from '../proposal-store.mjs';
import { enqueueMessage, listOutbox, writeMessengerSettings, writePairing, writeSecret } from '../messenger/store.mjs';
import { fakeTelegram } from '../messenger/test/fake-telegram.mjs';
import { sandbox, settle, start, TOKEN, USER_CHAT } from '../messenger/test/helpers.mjs';

function fixture(t) {
  const { env, dir } = sandbox(t);
  env.RUBATO_COMPANION_ID = 'segno';
  env.RUBATO_ENVIRONMENT_ID = 'local';
  env.RUBATO_COMPANION_TELEGRAM = '1';
  writeState({ sessionId: 'room' }, env);
  writeSecret(TOKEN, env);
  writePairing({ status: 'paired', chat: { chatId: USER_CHAT } }, env);
  return { env, memoryRoot: path.join(dir, 'memory'), home: dir, repoRoot: path.join(dir, 'product') };
}

async function seed({ memoryRoot }, id, patch = {}) {
  await writeProposal(memoryRoot, {
    version: 2, id, state: 'drafted', fingerprint: id, kind: 'skill', operation: 'create',
    origin: { environment: 'local' }, target: { owner: 'user', type: 'user-skill' }, skillName: 'note-taking',
    brief: { locale: 'ko', action: '저장 전에 한 번 묻기' }, details: { draft: 'private' },
    evidence: [{ excerpt: 'private' }], decision: {}, action: {}, review: {}, publication: {},
  });
  await mutateProposal(memoryRoot, id, p => ({ ...p, state: 'ready_for_user',
    review: { reviewer: 'segno', verdict: 'ready_for_user', summary: '저장 전에 <확인>을 받아.', recommendation: '실수를 줄일 수 있어.', basis: 'private' },
    publication: { revision: 1, chatDeliveryId: `${id}:1` }, ...patch }));
}

async function drain(t, { env }, fake = fakeTelegram()) {
  const { service, errors, delivered } = start({ env, fake });
  t.after(() => service.close());
  await settle(service);
  assert.deepEqual(errors, []);
  assert.deepEqual(delivered, []);
  return fake.sent;
}

test('private, automatic, decided, author-only, unqueued and wrong-generation records never reach either sink', async t => {
  const box = fixture(t);
  for (const state of ['drafted', 'reviewing', 'auto_resolved', 'auto_dismissed', 'approved', 'rejected', 'in_progress'])
    await seed(box, state, { state });
  await seed(box, 'engine', { review: { reviewer: 'engine' } });
  await seed(box, 'unqueued', { publication: { revision: 1 } });
  await seed(box, 'wrong', { publication: { revision: 2, chatDeliveryId: 'wrong:1' } });
  await seed(box, 'author', { target: { type: 'rubato-internal', owner: 'author' } });
  await seed(box, 'decided', { decision: { kind: 'approved' } });
  await seed(box, 'remote', { origin: { environment: 'another-machine' } });
  assert.deepEqual(await deliverProposals(box), { sent: 0, failed: 0 });
  assert.deepEqual(listPresentations(box.env).presentations, []);
  assert.deepEqual(listOutbox(box.env), []);
});

test('a real private review commit flushes the same id immediately and delivery never invokes review', async t => {
  const box = fixture(t);
  await seed(box, 'reviewed', { state: 'drafted', review: {}, publication: {},
    target: { type: 'user-skill', owner: 'user', stableId: 'note-taking', baseRevision: null },
    details: { draft: '---\nname: note-taking\ndescription: Take notes\n---\nAsk before saving.\n' } });
  let calls = 0;
  await reviewProposals({ ...box, getModel: async () => 'fixture',
    review: async () => {
      calls++;
      assert.equal((await deliverProposals(box)).sent, 0);
      assert.deepEqual(listOutbox(box.env), []);
      return { verdict: 'ready_for_user', summary: '저장 전에 한 번 물어봐.', recommendation: '실수를 줄일 수 있어.', basis: 'private' };
    },
    onPublished: async row => {
      assert.equal(row.id, 'reviewed');
      assert.equal((await deliverProposals(box)).sent, 1);
    },
  });
  assert.equal(calls, 1);
  assert.equal((await deliverProposals(box)).sent, 0);
  const [record] = readProposals(box.memoryRoot);
  assert.ok(record.publication.sentAt);
  assert.ok(listPresentations(box.env).presentations[0].key.endsWith(record.publication.chatDeliveryId));
  assert.equal(listOutbox(box.env)[0].proposal.id, record.id);
});

test('an absent, disabled or additional companion cannot receive a queued publication', async t => {
  const box = fixture(t);
  await seed(box, 'queued');
  assert.equal((await deliverProposals({ ...box, env: { ...box.env, RUBATO_COMPANION_ID: 'other' } })).sent, 0);
  writeSettings({ enabled: false }, box.env);
  assert.equal((await deliverProposals(box)).sent, 0);
  writeSettings({ enabled: true }, box.env);
  writeState({ sessionId: null }, box.env);
  assert.equal((await deliverProposals(box)).sent, 0);
  assert.equal(readProposals(box.memoryRoot)[0].publication.sentAt, undefined);
  assert.deepEqual(listOutbox(box.env), []);
});

test('two resident processes and a restart yield one room card and one paired reply for the same id', async t => {
  const box = fixture(t);
  await seed(box, 'visible');
  const module = new URL('../proposal-delivery.mjs', import.meta.url);
  const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `import {deliverProposals} from ${JSON.stringify(module.href)}; await deliverProposals(${JSON.stringify(box)})`]);
  await Promise.all([run(), run()]);
  assert.equal((await deliverProposals(box)).sent, 0);
  const [record] = readProposals(box.memoryRoot);
  assert.ok(Date.parse(record.publication.sentAt));
  assert.equal(record.publication.chatDeliveryId, 'visible:1');
  const { presentations, unreadCount } = listPresentations(box.env);
  assert.equal(unreadCount, 1);
  assert.equal(presentations.length, 1);
  const card = readPresentation(presentations[0].key, box.env);
  assert.equal(card.sessionId, 'room');
  assert.match(card.html, /&lt;확인&gt;/);
  assert.doesNotMatch(JSON.stringify(card), /private/);
  assert.deepEqual(card.actions.map(a => a.id), ['approve', 'reject']);
  const sent = [];
  for (const actionId of ['approve', 'reject']) {
    const preview = await choosePresentation({ key: card.key, updatedAt: card.updatedAt, actionId }, 'room',
      item => sent.push(item), box.env);
    assert.equal(preview.resolved, null);
  }
  assert.notEqual(sent[0].messageId, sent[1].messageId);
  assert.match(sent[0].text, /visible.*확인.*\n.*rubato_control proposals show.*approve.*preview only/);
  assert.equal(readProposals(box.memoryRoot)[0].state, 'ready_for_user');
  const fake = fakeTelegram();
  await Promise.all([drain(t, box, fake), drain(t, box, fake)]);
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0].chatId, USER_CHAT);
  assert.match(fake.sent[0].text, /visible/);
  assert.doesNotMatch(fake.sent[0].text, /private/);
  assert.deepEqual(listOutbox(box.env).map(r => r.state), ['sent']);
});

test('lost acknowledgement after local publication preserves the original card, read cursor and Telegram row', async t => {
  const box = fixture(t);
  await seed(box, 'retry');
  const result = await deliverProposals({ ...box, enqueue(...args) { enqueueMessage(...args); throw new Error('lost receipt'); } });
  assert.equal(result.failed, 1);
  const { presentations: before, asOf } = listPresentations(box.env);
  markRead(asOf, box.env);
  assert.equal((await deliverProposals(box)).sent, 1);
  assert.deepEqual(listPresentations(box.env).presentations, before);
  assert.equal(listPresentations(box.env).unreadCount, 0);
  assert.equal(listOutbox(box.env).length, 1);
  assert.equal((await drain(t, box)).length, 1);
});

test('an app decision closes structural actions without a second alert and cancels a pending mirror', async t => {
  const box = fixture(t);
  await seed(box, 'fix', { kind: 'structural', operation: 'note', target: { type: 'workspace', owner: 'user' } });
  await deliverProposals(box);
  const [card] = listPresentations(box.env).presentations;
  const { actions } = readPresentation(card.key, box.env);
  assert.deepEqual(actions.map(a => a.id), ['dispatch', 'mark-fixed', 'reject']);
  assert.match(actions[0].replyText, /완료 조건/);
  for (const state of ['in_progress', 'approved']) {
    const record = await mutateProposal(box.memoryRoot, 'fix', p => ({ ...p, state }));
    syncProposalDecision(record, box.env);
    const room = listPresentations(box.env);
    assert.equal(room.unreadCount, 0);
    assert.equal(room.presentations[0].resolved.replyText, state === 'approved' ? '해결됨' : '수정 중');
  }
  assert.equal(await choosePresentation({ ...card, actionId: 'dispatch' }, 'room', assert.fail, box.env), null);
  assert.deepEqual(await drain(t, box), []);
});

test('a temporary launch reservation does not close the room choice or lose the mirror on rollback', async t => {
  const box = fixture(t);
  await seed(box, 'retry-launch', { kind: 'structural', operation: 'note', target: { type: 'workspace', owner: 'user' } });
  await deliverProposals(box);
  const save = (state, result) => mutateProposal(box.memoryRoot, 'retry-launch', p => ({ ...p, state, action: { result } }));
  await save('in_progress', 'starting');
  await deliverProposals(box);
  assert.equal(listPresentations(box.env).presentations[0].resolved, null);
  assert.deepEqual(await drain(t, box), []);
  assert.equal(listOutbox(box.env)[0].state, 'queued');
  await save('ready_for_user', 'retry');
  assert.equal((await drain(t, box)).length, 1);
  assert.equal(listPresentations(box.env).presentations.length, 1);
});

test('outbound opt-out and changed pairing never send to a new account', async t => {
  const box = fixture(t);
  writeMessengerSettings({ outbound: false }, box.env);
  await seed(box, 'local');
  assert.equal((await deliverProposals(box)).sent, 1);
  assert.deepEqual(listOutbox(box.env), []);
  writeMessengerSettings({ outbound: true }, box.env);
  await seed(box, 'old');
  await deliverProposals(box);
  assert.equal(listOutbox(box.env).length, 1);
  writePairing({ status: 'paired', chat: { chatId: '999' } }, box.env);
  assert.deepEqual(await drain(t, box), []);
});

test('a crash after decision but before room sync cannot reopen a card or roll back completion', async t => {
  const box = fixture(t);
  await seed(box, 'recovery');
  await deliverProposals({ ...box, enqueue(...args) { enqueueMessage(...args); throw new Error('interrupted'); } });
  const [before] = listPresentations(box.env).presentations;
  const stale = await mutateProposal(box.memoryRoot, 'recovery', p => ({ ...p, state: 'in_progress' }));
  const final = await mutateProposal(box.memoryRoot, 'recovery', p => ({ ...p, state: 'approved' }));
  assert.equal(before.resolved, null);
  assert.deepEqual(await deliverProposals(box), { sent: 0, failed: 0 });
  const after = listPresentations(box.env);
  assert.equal(after.presentations[0].resolved.replyText, '적용됨');
  assert.equal(after.presentations[0].updatedAt, before.updatedAt);
  assert.equal(after.unreadCount, 0);
  syncProposalDecision(final, box.env);
  syncProposalDecision(stale, box.env);
  await deliverProposals(box);
  assert.deepEqual(listPresentations(box.env).presentations, after.presentations);
  assert.deepEqual(await drain(t, box), []);
});

test('a Telegram reply references the delivered id, not quote text or an unrelated proposal', async t => {
  const box = fixture(t);
  await seed(box, 'quoted');
  await deliverProposals(box);
  const fake = fakeTelegram();
  const { service, delivered } = start({ env: box.env, fake });
  t.after(() => service.close());
  await settle(service);
  fake.raw({ chatId: USER_CHAT, text: '자세히 알려줘', reply_to_message: { message_id: fake.sent[0].message_id, text: 'wrong' } });
  fake.raw({ chatId: USER_CHAT, text: '안녕', reply_to_message: { message_id: 321, text: 'quoted' } });
  await settle(service);
  assert.match(delivered[0].text, /rubato_control proposals show quoted.*confirm before/);
  assert.equal(delivered[1].text, '안녕');
  assert.equal(readProposals(box.memoryRoot)[0].state, 'ready_for_user');
});
