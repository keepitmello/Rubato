// What Segno says with reply or say becomes its own message in the thread, once per call that went
// through, whichever turn it came from (intent companion-segno rev 11).
import test from 'node:test';
import assert from 'node:assert/strict';
import { RubatoRpcConnection } from '../src/rpc-connection.mjs';
import { SESSION_MESSAGE_TYPE, sessionMessageId } from '../src/events.mjs';
import { SAID_KIND, channelItem, companionThreadItems, createSaidEcho, saidEchoes } from '../src/said-echo.mjs';
import { REPLY_TOOL, SAY_TOOL } from '../../companion/home.mjs';

const calling = (id, name, text, timestamp) => ({ role: 'assistant', stopReason: 'toolUse', timestamp,
  content: [{ type: 'text', text: '혼잣말' }, { type: 'toolCall', id, name, arguments: { text } }] });
const result = (id, name, timestamp, isError = false) => ({ role: 'toolResult', toolCallId: id, toolName: name, timestamp,
  content: [{ type: 'text', text: isError ? 'failed' : 'Sent to the user.' }], isError });

test('each reply or say that went through is one item of Segno\'s words; a failed one is none; the monologue around it is none', () => {
  const messages = [
    { role: 'user', content: '오늘 뭐 있어?', timestamp: 1 }, calling('r1', REPLY_TOOL, '3시에 회의 있어.', 2), result('r1', REPLY_TOOL, 3),
    calling('r2', REPLY_TOOL, '실패', 4), result('r2', REPLY_TOOL, 5, true),
    calling('s1', SAY_TOOL, '잘 자', 6), result('s1', SAY_TOOL, 7),
    calling('t1', 'tell_user', '예전 이름', 8), result('t1', 'tell_user', 9),
  ];
  const items = [...saidEchoes(messages, 'thread').values()];
  assert.deepEqual(items.map((item) => [item.text, item.ownRun, item.context.records[0].kind, item.context.records[0].payload.voice === true]),
    [['3시에 회의 있어.', true, SAID_KIND, false], ['잘 자', true, SAID_KIND, true]]);
  assert.equal(items[0].id, sessionMessageId('thread', 'said:r1'));
  assert.equal(items[0].createdAt, new Date(3).toISOString());
});

test('live: one item per call, when its result says it went through', () => {
  const echo = createSaidEcho({ threadId: 't1' });
  assert.equal(echo.accept({ type: 'message_end', message: calling('r1', REPLY_TOOL, '산책 가자', 1) }), undefined);
  const item = echo.accept({ type: 'message_end', message: result('r1', REPLY_TOOL, 2) });
  assert.equal(item.text, '산책 가자');
  assert.equal(echo.accept({ type: 'message_end', message: result('r1', REPLY_TOOL, 2) }), undefined, 'once');
});

test('provider-executed replies arrive before the assistant turn ends, without replaying at turn end', () => {
  for (const name of [REPLY_TOOL, SAY_TOOL]) {
    const echo = createSaidEcho({ threadId: 't1' });
    const args = { text: '먼저 대답하고 계속 작업할게', files: ['/out/plan.html'] };
    const receipt = result('early', name, 2);
    const startedAt = Date.now();
    assert.equal(echo.accept({ type: 'tool_execution_start', toolCallId: 'early', toolName: name, args }), undefined);
    const item = echo.accept({ type: 'tool_execution_end', toolCallId: 'early', toolName: name,
      result: receipt, isError: false });
    assert.ok(item, 'the receipt reaches the room while the provider is still working');
    assert.equal(item.id, sessionMessageId('t1', 'said:early'));
    assert.match(item.text, /^먼저 대답하고 계속 작업할게\n\n\[plan.html\]/);
    assert.ok(Date.parse(item.createdAt) >= startedAt);
    const callingMessage = { ...calling('early', name, args.text, 1),
      content: [{ type: 'toolCall', id: 'early', name, arguments: args }] };
    assert.equal(echo.accept({ type: 'message_end', message: callingMessage }), undefined);
    assert.equal(echo.accept({ type: 'message_end', message: receipt }), undefined, 'no second message or push at turn end');
    assert.equal(echo.accept({ type: 'tool_execution_end', toolCallId: 'early', toolName: name,
      result: receipt, isError: false }), undefined);
    assert.equal([...saidEchoes([callingMessage, receipt], 't1').values()][0].id, item.id, 'history uses the live id');
  }
});

test('live execution receipts keep failed replies and unconfirmed Telegram sends out of the room', () => {
  const echo = createSaidEcho({ threadId: 't1' });
  for (const [id, name, receipt, isError] of [
    ['failed', REPLY_TOOL, { content: [], isError: true }, true],
    ['held', 'telegram_send', { content: [], details: { state: 'held', target: 'user' } }, false],
    ['other', 'telegram_send', { content: [], details: { state: 'sent', target: { chatId: '-123' } } }, false],
    ['bash', 'bash', { content: [{ type: 'text', text: 'not a reply' }] }, false],
  ]) {
    echo.accept({ type: 'tool_execution_start', toolCallId: id, toolName: name, args: { text: 'do not show' } });
    assert.equal(echo.accept({ type: 'tool_execution_end', toolCallId: id, toolName: name, result: receipt, isError }), undefined);
  }
});

test('a provider reply is appended and pushed while the companion turn is still running, exactly once', async () => {
  const written = [], pushed = [];
  const conn = new RubatoRpcConnection({ claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(),
    appendSessionMessage: async (_threadId, item) => { written.push(item); },
    push: { companionSaid: async (item) => { pushed.push(item); } },
    viaInventory: async () => undefined },
  { threadId: 't1', cwd: '/w', onRecord: () => {}, onClosed: () => {} });
  conn.companion = true;
  conn.asked = true;
  conn.companionStream.accept({ type: 'agent_start' });
  conn.saidMessage({ type: 'tool_execution_start', toolCallId: 'early', toolName: REPLY_TOOL, args: { text: '바로 할게', urgency: 'silent' } });
  conn.saidMessage({ type: 'tool_execution_end', toolCallId: 'early', toolName: REPLY_TOOL,
    result: result('early', REPLY_TOOL, 2), isError: false });
  assert.equal(conn.turnReplied, true);
  assert.deepEqual(written.map(item => item.text), ['바로 할게']);
  assert.equal(pushed[0].urgency, 'silent');
  assert.deepEqual(pushed.map(item => item.text), ['바로 할게']);
  conn.saidMessage({ type: 'message_end', message: calling('early', REPLY_TOOL, '바로 할게', 1) });
  conn.saidMessage({ type: 'message_end', message: result('early', REPLY_TOOL, 2) });
  conn.backfillSaidEchoes([calling('early', REPLY_TOOL, '바로 할게', 1), result('early', REPLY_TOOL, 2)]);
  assert.equal(written.length, 1);
  assert.equal(pushed.length, 1);
});

test('Telegram inputs appear as the person in both companions, never a third party or a machine wake', () => {
  const message = { role: 'custom', customType: 'rubato-session-message', timestamp: 5,
    details: { kind: 'channel', messageId: 'telegram:1:2', text: 'from Telegram', from: { channel: 'telegram', isUser: true } } };
  for (const id of ['roo-thread', 'segno-thread']) {
    const item = channelItem(message, id);
    assert.equal(item.id, sessionMessageId(id, 'telegram:1:2'));
    assert.equal(item.context.records[0].payload.role, 'user');
    assert.equal(item.text, 'from Telegram');
    assert.deepEqual(companionThreadItems([message], id, () => { throw Error('not a plain message'); }), [item]);
  }
  assert.equal(channelItem({ ...message, details: { ...message.details, from: { channel: 'telegram', isUser: false } } }, 't'), undefined);
  assert.equal(channelItem({ ...message, details: { ...message.details, kind: 'wake' } }, 't'), undefined);
});

test('a file the person sent on Telegram rides under their words, drawn in the room; the caption placeholder goes', () => {
  const message = (text, attachments) => ({ role: 'custom', customType: SESSION_MESSAGE_TYPE, timestamp: 1,
    details: { kind: 'channel', messageId: 'telegram:1:3', text, attachments, from: { channel: 'telegram', isUser: true } } });
  const photo = { kind: 'photo', path: '/home/received/1-a.jpg', mime: 'image/jpeg' };
  const doc = { kind: 'document', path: '/home/received/2-b.pdf', name: 'b.pdf' };
  assert.equal(channelItem(message('(photo)', [photo]), 't').text, '![1-a.jpg](</home/received/1-a.jpg>)');
  assert.equal(channelItem(message('이거 봐', [photo]), 't').text, '이거 봐\n\n![1-a.jpg](</home/received/1-a.jpg>)');
  assert.equal(channelItem(message('(document: b.pdf)', [doc]), 't').text, '[2-b.pdf](</home/received/2-b.pdf>)');
  assert.equal(channelItem(message('(photo)\n(photo could not be downloaded: gone)', []), 't').text,
    '(photo)\n(photo could not be downloaded: gone)', 'a file that never arrived keeps the words that say so');
});

test('a reply with files shows each one on its own: a picture or video in place, any other file as a link', () => {
  const messages = [
    { role: 'assistant', stopReason: 'toolUse', timestamp: 1, content: [{ type: 'toolCall', id: 'f1', name: REPLY_TOOL,
      arguments: { text: '여기', files: ['/out/a.png', '/out/clip.mp4', '/out/page.html'] } }] },
    result('f1', REPLY_TOOL, 2)];
  assert.deepEqual([...saidEchoes(messages, 't').values()].map(item => item.text),
    ['여기\n\n![a.png](</out/a.png>)\n\n![clip.mp4](</out/clip.mp4>)\n\n[page.html](</out/page.html>)']);
});

test('only confirmed Telegram sends to the person appear in the app; a matching reply is not a duplicate', () => {
  const send = (id, args, state = 'sent', target = 'user') => [
    { ...calling(id, 'telegram_send', args.text, 1), content: [{ type: 'toolCall', id, name: 'telegram_send', arguments: args }] },
    { ...result(id, 'telegram_send', 2), details: { state, target } },
  ];
  const messages = [...send('sent', { text: 'hello' }), calling('reply', 'reply', 'hello', 3), result('reply', 'reply', 4),
    ...send('held', { text: 'do not show' }, 'held'), ...send('queued', { text: 'not sent yet' }, 'queued'),
    ...send('other', { text: 'private group', to: '-123' }, 'sent', { chatId: '-123' }),
    { role: 'user', content: 'again', timestamp: 7 }, calling('again', 'reply', 'hello', 8), result('again', 'reply', 9)];
  assert.deepEqual([...saidEchoes(messages, 't').values()].map(item => item.text), ['hello', 'hello']);
});

test('reply addressed to an external destination does not echo into the user app thread', () => {
  const call = (id, args, ts) => ({ role: 'assistant', content: [{ type: 'toolCall', id, name: REPLY_TOOL, arguments: args }], timestamp: ts });
  const messages = [
    call('ext', { to: 'team-work', text: '도윤아 확인해줘' }, 1), result('ext', REPLY_TOOL, 2),
    call('usr', { to: 'user', text: '직접 답장' }, 3), result('usr', REPLY_TOOL, 4),
    call('def', { text: '기본 답장' }, 5), result('def', REPLY_TOOL, 6),
  ];
  assert.deepEqual([...saidEchoes(messages, 't').values()].map(item => item.text), ['직접 답장', '기본 답장']);
});

test('after a time with no stream, the backfill writes what Segno said, once, under the live id', async () => {
  const written = [];
  const conn = new RubatoRpcConnection({ claimed: new Set(), pendingPrompts: new Map(), skillNames: new Set(),
    appendSessionMessage: async (threadId, item) => { written.push([threadId, item.id, item.text]); },
    viaInventory: async () => undefined },
  { threadId: 't1', cwd: '/w', onRecord: () => {}, onClosed: () => {}, awaitTimings: { pollMs: 5, graceMs: 5 } });
  const messages = [{ role: 'user', content: 'hi', timestamp: 1 }, calling('c1', REPLY_TOOL, '좋은 아침', 4), result('c1', REPLY_TOOL, 5)];
  conn.backfillSaidEchoes(messages);
  conn.backfillSaidEchoes(messages);
  assert.deepEqual(written, [['t1', sessionMessageId('t1', 'said:c1'), '좋은 아침']]);
});
