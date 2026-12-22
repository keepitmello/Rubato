import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { writeState } from '../../companion/companion.mjs';
import { choosePresentation, recordDelivery, recordUserMessage, savePresentation } from '../../companion/presentations.mjs';
import { startSessionServer } from '../../pi-server/src/host.mjs';
import { RpcWorker } from '../../pi-server/src/rpc-worker.mjs';
import { createSessionLink } from '../../pi-server/src/session-link.mjs';
import { SessionFiles } from '../../pi-server/src/session-files.mjs';
import { channelItem } from '../src/said-echo.mjs';
import { createCompanionService, handleCompanionRequest } from '../src/companion/service.mjs';

const card = { key: 'review', title: '배포', takeaway: '지금 배포할 수 있어.', html: '<section>상세</section>',
  actions: [{ id: 'yes', kind: 'choose', label: '진행', replyText: '이 버전으로 배포해.' },
    { id: 'no', kind: 'choose', label: '보류' }, { id: 'docs', kind: 'open', label: '자료', target: 'https://example.org' }] };

async function room(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-room-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const env = { HOME: root, RUBATO_PI_CODING_AGENT_DIR: root };
  const post = async (action, body = {}, expected = 200) => {
    // Each request reopens the store in a new server instance.
    const response = await handleCompanionRequest(createCompanionService({ env }),
      new Request(`http://local/rubato/companion/${action}`,
        { method: 'POST', body: JSON.stringify({ companionId: 'segno', ...body }) }));
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  };
  return { root, env, post };
}

test('one compact timeline item per key survives reload; asynchronous read cursors never clear newer messages', async t => {
  const { env, post } = await room(t);
  const first = savePresentation(card, 'chat', env);
  const seen = await post('presentations');
  assert.deepEqual(seen.presentations, [first]);
  assert.equal(seen.unreadCount, 1);
  assert.equal('html' in first || 'actions' in first, false);
  const update = savePresentation({ ...card, html: '<svg/>', title: '수정' }, 'chat', env);
  assert.equal(update.createdAt, first.createdAt);
  assert.ok(update.updatedAt > seen.asOf);
  assert.deepEqual((await post('presentations')).presentations, [update]);
  assert.equal((await post('presentation', { key: card.key })).presentation.html, '<svg/>');
  assert.equal((await post('markRead', { at: seen.asOf })).unreadCount, 1);
  recordDelivery(env);
  const newer = await post('presence');
  assert.equal(newer.unreadCount, 2);
  const read = await post('markRead', { at: newer.asOf });
  assert.equal(read.unreadCount, 0);
  assert.equal((await post('markRead', { at: first.createdAt })).lastReadAt, read.lastReadAt);
  recordDelivery(env);
  recordUserMessage(env);
  const active = await post('presence');
  assert.equal(active.unreadCount, 0);
  assert.ok(active.lastUserMessageAt > read.lastReadAt);
  assert.equal((await post('presentation', { key: card.key })).presentation.resolved, null);
  await post('presentation', { key: 'missing' }, 404);
  await post('markRead', { at: 'now' }, 400);
  await post('choose', { key: card.key, actionId: 'yes' }, 400);
});

test('a native choice travels from HTTP through engine IPC into only its own companion conversation, once', async t => {
  const { root, env, post } = await room(t);
  const sessionsDir = path.join(root, 'sessions');
  const socketPath = path.join(root, 'pi.sock');
  const link = createSessionLink();
  const session = await new SessionFiles(sessionsDir).create({ cwd: root, title: 'Segno', companion: true });
  const service = await startSessionServer({ sessionsDir, socketPath, sessionLink: link, pollMs: 0,
    workerFactory: metadata => new RpcWorker(metadata, { cliPath: path.resolve(import.meta.dirname, '../../pi-server/test/fixtures/rpc.mjs') }) });
  link.bind({ host: service.host, sessionsDir, socketPath, serverId: service.serverId, env });
  t.after(async () => { link.close(); await service.close(); });
  await mkdir(path.join(root, 'server'), { recursive: true });
  await writeFile(path.join(root, 'server/connection.json'), JSON.stringify({ version: 1, socketPath, serverId: service.serverId }));
  writeState({ sessionId: session.id }, env);
  const first = savePresentation(card, session.id, env);
  const { updatedAt, key } = savePresentation(card, session.id, env);
  await post('presentation', { key });
  await post('markRead', { at: updatedAt });
  await post('choose', { key, actionId: 'docs', updatedAt }, 409);
  await post('choose', { key, actionId: 'yes', updatedAt: first.updatedAt }, 409);
  assert.ok(!service.host.getSessionWorker(session.id), 'reading, opening and stale choices never wake the companion');
  const choice = { key, updatedAt, actionId: 'yes', replyText: 'untrusted', sessionId: 'other' };
  const { presentation } = await post('choose', choice);
  assert.equal(presentation.resolved.replyText, card.actions[0].replyText);
  assert.deepEqual((await post('choose', choice)).presentation, presentation);
  await post('choose', { ...choice, actionId: 'no' }, 409);
  const deliveries = await service.host.getSessionWorker(session.id)
    .request({ type: 'extension_request', name: 'fixture.session-link.deliveries' });
  assert.equal(deliveries.length, 1);
  const { data } = deliveries[0];
  const item = channelItem({ role: 'custom', customType: 'rubato-session-message', details: data }, 'thread');
  assert.equal(item.text, card.actions[0].replyText);
  assert.equal(item.context.records[0].payload.role, 'user');
  assert.equal((await post('presentations')).presentations[0].resolved.actionId, 'yes');
});

test('a failing choice can be retried; concurrent changes cannot replace the reviewed revision mid-send', async t => {
  const { env } = await room(t);
  const { key, updatedAt } = savePresentation(card, 'chat', env);
  const choose = send => choosePresentation({ key, updatedAt, actionId: 'no' }, 'chat', send, env);
  let sent;
  await assert.rejects(choose(({ messageId }) => { sent = messageId; throw new Error('offline'); }), /offline/);
  assert.equal(await choosePresentation({ key, updatedAt, actionId: 'yes' }, 'chat', () => assert.fail(), env), null);
  assert.equal(await choosePresentation({ key, updatedAt, actionId: 'no' }, 'other', () => assert.fail(), env), null);
  const done = await choose(async ({ text, messageId }) => {
    assert.equal(messageId, sent, 'a lost acknowledgement cannot deliver a second answer');
    assert.equal(text, '보류');
    assert.throws(() => savePresentation(card, 'chat', env), /choice/);
    assert.equal(await choose(() => assert.fail()), null);
  });
  assert.equal(done.resolved.actionId, 'no');
  assert.equal(savePresentation(card, 'chat', env).resolved, null);
});

test('bad actions cannot replace an existing card or increment unread', async t => {
  const { env, post } = await room(t);
  const original = savePresentation(card, 'chat', env);
  const [choose, , open] = card.actions;
  for (const actions of [[choose, choose], [{ ...choose, target: open.target }], [{ ...choose, primary: 'true' }],
    [{ ...open, replyText: 'yes' }], [{ ...open, target: 'https://person:password@example.org' }]]) {
    assert.throws(() => savePresentation({ ...card, actions }, 'chat', env), TypeError);
  }
  const { presentations, unreadCount } = await post('presentations');
  assert.deepEqual(presentations, [original]);
  assert.equal(unreadCount, 1);
});
