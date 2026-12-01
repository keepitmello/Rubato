import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LEGACY_TOOL_NAMES, REPLY_REMINDER, REPLY_REMINDER_TYPE, createCompanionHomeFactories, createReplyWait } from '../../pi-runtime/features/companion-home/index.mjs';
import { openInbox } from '../inbox.mjs';
import { REPLY_TOOL, SAY_TOOL, readRecord, readWakeWish, sentMessages } from '../home.mjs';
import { TGD_SEND_CMD } from '../reply-targets.mjs';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';

function sandbox(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-segno-tools-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'companion') };
}

/** The tools as the runtime registers them, and Pi's events and messages around them. */
function toolsOf(options) {
  const tools = new Map();
  const handlers = new Map();
  const sent = [];
  const [feature] = createCompanionHomeFactories(options);
  feature.factory({ registerTool: (tool) => tools.set(tool.name, tool), on: (name, handler) => handlers.set(name, handler),
    sendMessage: (message, delivery) => sent.push([message, delivery]) });
  tools.emit = (name, event) => handlers.get(name)?.(event);
  tools.sent = sent;
  return tools;
}

test('the companion writes a daily and a diary with its own tools', async (t) => {
  const env = sandbox(t);
  const before = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { process.env = before; });
  const tools = toolsOf();
  assert.deepEqual([...tools.keys()].sort(), ['companion_commit', 'companion_record', 'companion_search', 'inbox_add', 'inbox_list',
    'inbox_update', 'memory_seed', 'reply', 'segno_commit', 'segno_record', 'segno_search', 'sent_messages', 'user_schedule',
    'wake_wish', 'world_fragment']);
  const direct = new Set(['reply', 'companion_search']);
  for (const [name, tool] of tools) {
    assert.equal(tool.exposure, direct.has(name) ? 'direct' : undefined,
      `${name} should be ${direct.has(name) ? 'direct' : 'catalogued for tool_search'}`);
  }
  await tools.get('companion_record').execute('c1', { kind: 'daily', text: '리드 하나 시작했어. 우용이 말 그대로 옮겼어.' });
  await tools.get('companion_record').execute('c2', { kind: 'diary', heading: '버그 리포트가 들어온 오후', text: '오랜만에 판이 살아 있는 느낌이었어.' });
  // A former name still answers, as the same tool, and says which name to call.
  for (const [old, name] of Object.entries(LEGACY_TOOL_NAMES)) {
    assert.equal(tools.get(old).execute, tools.get(name).execute, old);
    assert.match(tools.get(old).description, new RegExp(`Call ${name}\\.$`));
  }
  await tools.get('segno_record').execute('c3', { kind: 'daily', text: '옛 이름으로도 남아.' });
  const daily = readRecord('daily', { env });
  const diary = readRecord('diary', { env });
  assert.match(daily, /리드 하나 시작했어/);
  assert.match(daily, /옛 이름으로도 남아/);
  assert.match(diary, /## 버그 리포트가 들어온 오후/);
});

test('two hosted companion tool factories write only to their explicit home, never the shared process home', async t => {
  const a = sandbox(t), b = sandbox(t);
  const toolsA = toolsOf({ env: a }), toolsB = toolsOf({ env: b });
  await toolsA.get('companion_record').execute('a', { kind: 'daily', text: 'Only companion A' });
  await toolsB.get('companion_record').execute('b', { kind: 'daily', text: 'Only companion B' });
  assert.match(readRecord('daily', { env: a }), /Only companion A/);
  assert.doesNotMatch(readRecord('daily', { env: a }), /Only companion B/);
  assert.match(readRecord('daily', { env: b }), /Only companion B/);
  await toolsA.get('reply').execute('ra', { text: 'Reply from A' });
  await toolsB.get('reply').execute('rb', { text: 'Reply from B' });
  assert.deepEqual(sentMessages({ env: a }).map(row => row.text), ['Reply from A']);
  assert.deepEqual(sentMessages({ env: b }).map(row => row.text), ['Reply from B']);
  await toolsA.get('inbox_add').execute('ia', { title: 'Issue A' });
  assert.equal((await toolsB.get('inbox_list').execute('ib', {})).details.items.length, 0);
  await toolsB.get('wake_wish').execute('wb', { when: '30', reason: 'B only' });
  assert.equal(readWakeWish(a), undefined);
  assert.equal(readWakeWish(b).reason, 'B only');
});

test('the companion lists, adds, links and closes inbox items with its tools', async (t) => {
  const env = sandbox(t);
  const before = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { process.env = before; });
  const tools = toolsOf();
  const added = await tools.get('inbox_add').execute('c1', { title: '로그인이 안 돼요', body: '로그인 화면에서 멈춥니다.', reporter: 'Gildong' });
  assert.match(added.content[0].text, /Added: S-1 \[open\]/);
  assert.equal(added.details.item.reporter, 'Gildong');

  const listed = await tools.get('inbox_list').execute('c2', {});
  assert.match(listed.content[0].text, /S-1 \[open\] 로그인이 안 돼요/);

  const linked = await tools.get('inbox_update').execute('c3', { id: 'S-1', status: 'in-progress', leadSessionId: 'lead-9', note: '리드에 넘겼어.' });
  assert.match(linked.content[0].text, /in-progress/);
  assert.equal(linked.details.item.leadSessionId, 'lead-9');
  await tools.get('inbox_update').execute('c4', { id: 'S-1', status: 'done' });

  const box = openInbox({ env });
  t.after(() => box.close());
  const closed = box.get('S-1');
  assert.equal(closed.status, 'done');
  assert.deepEqual(closed.notes.map((note) => note.kind), ['created', 'status', 'linked', 'note', 'status']);
  assert.equal(box.counts().open, 0);
});

test('a tool that is handed a bad id says so instead of writing', async (t) => {
  const env = sandbox(t);
  const before = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { process.env = before; });
  const tools = toolsOf();
  await assert.rejects(tools.get('inbox_update').execute('c1', { id: 'S-99', status: 'done' }), /no inbox item/);
});

test('the companion sets its wake wish with its tool, the way Roo runs wake-wish.sh', async (t) => {
  const env = sandbox(t);
  const before = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { process.env = before; });
  const tools = toolsOf();
  const start = Date.now();
  const result = await tools.get('wake_wish').execute('w1', { when: '120', reason: '리드 둘 다\n끝날 즈음 본다' });
  const wish = readWakeWish(env);
  assert.equal(wish.reason, '리드 둘 다 끝날 즈음 본다', 'one line');
  assert.ok(wish.wishAt >= start + 120 * 60_000 && wish.wishAt <= Date.now() + 120 * 60_000);
  assert.match(result.content[0].text, /^WAKE_WISH_SET wishAt=\S+$/);
  await assert.rejects(tools.get('wake_wish').execute('w2', { when: 'soon', reason: 'x' }), /minutes, HH:MM or an ISO 8601 time/);
  assert.equal(readWakeWish(env).reason, '리드 둘 다 끝날 즈음 본다', 'a refused wish leaves the earlier one');
});

test('reply records what Segno said, and sent_messages preserves historical transport replies', async (t) => {
  const env = sandbox(t);
  const before = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { process.env = before; });
  // A line the Telegram messenger wrote while the product ran it still counts.
  const sent = path.join(env.RUBATO_COMPANION_HOME, 'messenger', 'sent.jsonl');
  mkdirSync(path.dirname(sent), { recursive: true });
  appendFileSync(sent, `${JSON.stringify({ at: new Date(Date.now() - 60_000).toISOString(), chatId: '1', toUser: true, text: '어제 그 버그 고쳤어', via: 'telegram_send' })}\n`);
  const tools = toolsOf();
  assert.equal(tools.has(SAY_TOOL), false, 'no voice is set, so Segno does not see say');
  const reply = tools.get(REPLY_TOOL);
  assert.equal(reply.parameters.required, undefined, 'files alone are a reply too');
  assert.deepEqual(Object.keys(reply.parameters.properties).sort(), ['files', 'text', 'to'], 'no messenger: files and optional destination, no voice');
  assert.doesNotMatch(reply.description, /telegram/i);
  const answer = await reply.execute('c1', { text: '좋은 아침! 오늘 마감 하나 있어.' });
  assert.deepEqual(Object.keys(answer.details).sort(), ['at', 'text', 'toUser', 'via']);
  assert.equal(answer.details.via, REPLY_TOOL);
  const rows = sentMessages({ env });
  assert.deepEqual(rows.map((row) => [row.text, row.via]), [['어제 그 버그 고쳤어', 'telegram_send'], ['좋은 아침! 오늘 마감 하나 있어.', 'reply']]);
  const listed = await tools.get('sent_messages').execute('c2', { keyword: '마감' });
  assert.match(listed.content[0].text, /오늘 마감 하나 있어/);
  await assert.rejects(async () => reply.execute('c3', { text: '  ' }), /needs some text/);
  assert.equal(toolsOf({ voice: true }).has(SAY_TOOL), false, 'voice is a reply option, not a second mouth');
});

test('reply preserves text, files and voice through one mouth and records only successful or queued delivery', async t => {
  const env = { ...sandbox(t), RUBATO_COMPANION_TELEGRAM: '1' };
  const requests = [];
  const sessionLink = { telegramSend: async request => { requests.push(request); return { state: 'sent', messageIds: [7] }; } };
  const reply = toolsOf({ env, sessionLink }).get(REPLY_TOOL);
  const ctx = { sessionManager: { getSessionId: () => 'own-session' } };
  const picture = path.join(env.HOME, 'picture.png');
  writeFileSync(picture, 'png');
  await assert.rejects(reply.execute('missing', { files: [path.join(env.HOME, 'gone.png')] }, undefined, undefined, ctx), /no such file/);
  assert.equal(requests.length, 0, 'a missing file stops the reply before anything goes out');
  const answer = await reply.execute('rich', { text: '사진이야', files: [picture], voice: true,
    voice_text: '사진 보냈어' }, undefined, undefined, ctx);
  assert.deepEqual(requests[0], { text: '사진이야', files: [picture], voice: true, voiceText: '사진 보냈어',
    sanitize: undefined, to: 'user', source: 'reply', sessionId: 'own-session' });
  assert.equal(answer.details.telegram.state, 'sent');
  assert.match(answer.details.text, /picture.png/);
  assert.equal(sentMessages({ env }).length, 1);
  await reply.execute('file', { files: [picture] }, undefined, undefined, ctx);
  await reply.execute('voice', { voice: 'only', voice_text: '목소리야' }, undefined, undefined, ctx);
  assert.equal(sentMessages({ env }).length, 3);
  sessionLink.telegramSend = async () => { throw new Error('delivery failed'); };
  await assert.rejects(reply.execute('failed', { files: [picture] }, undefined, undefined, ctx), /delivery failed/);
  assert.equal(sentMessages({ env }).length, 3, 'a failed media delivery is not recorded as sent');
  await assert.rejects(toolsOf({ env: sandbox(t) }).get(REPLY_TOOL).execute('off', { text: '들어 봐', voice: 'only' }), /No media messenger/);
});

test('with no messenger, reply still attaches files: the app shows them, nothing is sent elsewhere', async t => {
  const env = sandbox(t);
  const reply = toolsOf({ env, sessionLink: { telegramSend: async () => { throw new Error('must not be called'); } } }).get(REPLY_TOOL);
  const picture = path.join(env.HOME, 'shot.png');
  const page = path.join(env.HOME, 'report.html');
  writeFileSync(picture, 'png');
  writeFileSync(page, '<p>hi</p>');
  const answer = await reply.execute('app', { text: '만들었어', files: [picture, page] });
  assert.equal(answer.content[0].text, 'Sent to the user.');
  assert.equal(answer.details.text, `만들었어\n\n![shot.png](<${picture}>)\n\n[report.html](<${page}>)`);
  const filesOnly = await reply.execute('only', { files: [picture] });
  assert.equal(filesOnly.details.text, `![shot.png](<${picture}>)`);
  await assert.rejects(reply.execute('rel', { text: 'x', files: ['shot.png'] }), /absolute paths/);
  await assert.rejects(reply.execute('dir', { text: 'x', files: [env.HOME] }), /not a file/);
  assert.equal(sentMessages({ env }).length, 2, 'refused replies are not recorded as said');
});

test('Telegram messages from the paired person wait for a reply just like app messages; groups and wakes do not', () => {
  const wait = createReplyWait();
  wait.message({ role: 'custom', customType: 'rubato-session-message', details: { kind: 'channel', from: { isUser: true } } });
  assert.equal(wait.settled(), true);
  wait.toolEnd({ toolName: REPLY_TOOL, isError: false });
  assert.equal(wait.settled(), false);
  for (const details of [{ kind: 'channel', from: { isUser: false } }, { kind: 'wake' }]) {
    const other = createReplyWait();
    other.message({ role: 'custom', customType: 'rubato-session-message', details });
    assert.equal(other.settled(), false);
  }
});

test("Roo's reminder: a turn the user opened that settles without a reply is reminded once, by a hidden turn of its own", () => {
  const tools = toolsOf();
  tools.emit('message_start', { message: { role: 'user', content: '오늘 뭐 있어?' } });
  tools.emit('message_start', { message: { role: 'custom', customType: 'rubato-session-message' } });
  tools.emit('tool_execution_end', { toolName: 'bash', isError: false });
  tools.emit('agent_settled', {});
  assert.deepEqual(tools.sent, [[{ customType: REPLY_REMINDER_TYPE, content: REPLY_REMINDER, display: false }, { deliverAs: 'followUp', triggerTurn: true }]]);
  tools.emit('agent_settled', {});
  assert.equal(tools.sent.length, 1, 'once: the reminder turn that still says nothing ends the wait');

  const wait = createReplyWait();
  wait.message({ role: 'user' }); wait.toolEnd({ toolName: REPLY_TOOL, isError: false });
  assert.equal(wait.settled(), false, 'a reply answered it');
  wait.message({ role: 'user' }); wait.toolEnd({ toolName: REPLY_TOOL, isError: true });
  assert.equal(wait.settled(), true, 'a reply that failed did not');
  wait.toolEnd({ toolName: SAY_TOOL, isError: false });
  assert.equal(wait.settled(), false, 'the reminder turn replied');
  assert.equal(createReplyWait().settled(), false, 'a turn the user did not open waits for nothing');
  wait.message({ role: 'user' }); assert.equal(wait.settled(), true, 'a new message from the user starts a new wait');
  const other = createReplyWait();
  other.message({ role: 'custom', customType: 'rubato-session-message' });
  assert.equal(other.settled(), false, 'a lead\'s message is not the user\'s');
});

test('a line heard on a call is answered on the call, so it never asks for a reply or a reminder', () => {
  const wait = createReplyWait();
  wait.message({ role: 'user', content: '[voice] 어 통화 되네' });
  assert.equal(wait.settled(), false);
  // A typed message waits; a call line arriving after it ends that wait instead of reminding mid-call.
  wait.message({ role: 'user', content: [{ type: 'text', text: '오늘 뭐 있어?' }] });
  wait.message({ role: 'user', content: [{ type: 'text', text: '[voice] 양치나 하고 와야겠다.' }] });
  assert.equal(wait.settled(), false);
});

test('a reply whose media Telegram holds back (delivery off, or a call is up) is still a reply in the app', async (t) => {
  const env = { ...sandbox(t), RUBATO_COMPANION_TELEGRAM: '1' };
  const sends = [];
  const reply = toolsOf({ env, sessionLink: { telegramSend: async (request) => { sends.push(request); return { state: 'off', note: 'Not sent to Telegram.' }; } } }).get(REPLY_TOOL);
  const file = path.join(env.HOME, 'shot.png');
  writeFileSync(file, 'png');
  const result = await reply.execute('r1', { text: '사진이야', files: [file] }, undefined, undefined, {});
  assert.match(result.content[0].text, /Reply recorded in the app/);
  assert.equal(result.details.telegram.state, 'off');
  assert.equal(sends.length, 1);
  assert.equal(sentMessages({ env }).length, 1, 'recorded as said: the app has it');
});

async function startStubTgdServer(t, handler) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tgd-sock-'));
  const socketPath = path.join(dir, 'tgd.sock');
  const server = net.createServer((socket) => {
    let buf = '';
    socket.setEncoding('utf8');
    socket.on('data', async (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      const res = await handler(req);
      socket.end(`${JSON.stringify(res)}\n`);
    });
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return socketPath;
}

test('reply with configured external destination sends through tgd socket with prefix, files, and no user echo', async (t) => {
  const env = sandbox(t);
  const received = [];
  const socketPath = await startStubTgdServer(t, (req) => {
    received.push(req);
    return { ok: true, result: { chatId: req.args.chat, chatTitle: 'LBT 업무방(세뇨)', msgId: 900 + received.length, msgIds: [900 + received.length] } };
  });
  mkdirSync(env.RUBATO_COMPANION_HOME, { recursive: true });
  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'settings.json'), JSON.stringify({
    reply: {
      targets: {
        'lbt-work': {
          transport: 'tgd',
          chatId: '-5305863852',
          prefix: '[세뇨]',
          label: 'LBT 업무방(세뇨)',
          socketPath,
        },
      },
    },
  }));
  const reply = toolsOf({ env }).get(REPLY_TOOL);
  assert.match(reply.parameters.properties.to.description, /lbt-work \(LBT 업무방\(세뇨\)\)/);

  // 1. Text gets `[세뇨] ` prepended automatically.
  const first = await reply.execute('w1', { to: 'lbt-work', text: '수찬아 이거 확인해줘' });
  assert.equal(received.length, 1);
  assert.equal(received[0].cmd, TGD_SEND_CMD);
  assert.deepEqual(received[0].args, {
    chat: '-5305863852',
    text: '[세뇨] 수찬아 이거 확인해줘',
    files: [],
    silent: false,
    source: 'companion-reply',
    alias: 'lbt-work',
  });
  assert.equal(first.details.toUser, false);
  assert.equal(first.details.to, 'lbt-work');
  assert.equal(first.details.chatId, '-5305863852');
  assert.equal(first.details.destination.msgId, 901);
  assert.match(first.content[0].text, /LBT 업무방\(세뇨\).*msgId=901/);

  // 2. Existing `[세뇨]` prefix is not duplicated.
  await reply.execute('w2', { to: 'lbt-work', text: '[세뇨] 이미 말머리 붙었어' });
  assert.equal(received[1].args.text, '[세뇨] 이미 말머리 붙었어');

  // 3. Files are validated and passed through; file-only uses prefix as caption.
  const shot = path.join(env.HOME, 'evidence.png');
  writeFileSync(shot, 'png');
  await reply.execute('w3', { to: 'lbt-work', files: [shot] });
  assert.deepEqual(received[2].args.files, [shot]);
  assert.equal(received[2].args.text, '[세뇨]');

  // 4. External sends do not pollute direct user sentMessages, while `to: "user"` keeps default behavior.
  assert.equal(sentMessages({ env }).length, 0);
  const direct = await reply.execute('u1', { to: 'user', text: '정우용한테 직접 보낸 말' });
  assert.equal(direct.details.toUser, true);
  assert.equal(sentMessages({ env }).length, 1);
  assert.equal(received.length, 3, 'to: "user" never hits the external tgd socket');

  // 5. External reply does not satisfy createReplyWait for a user-opened turn.
  const wait = createReplyWait();
  wait.message({ role: 'user', content: '수찬이한테 물어봐줘' });
  wait.toolEnd({ toolName: REPLY_TOOL, isError: false, result: { details: first.details } });
  assert.equal(wait.settled(), true, 'replying to an external room does not answer the user turn');
});

test('reply external destination validates alias, files, voice, and tgd socket errors', async (t) => {
  const env = sandbox(t);
  const errSocket = await startStubTgdServer(t, () => ({ ok: false, error: 'chat not allowed' }));
  mkdirSync(env.RUBATO_COMPANION_HOME, { recursive: true });
  writeFileSync(path.join(env.RUBATO_COMPANION_HOME, 'settings.json'), JSON.stringify({
    reply: {
      targets: {
        'lbt-work': { transport: 'tgd', chatId: '-5305863852', prefix: '[세뇨]', socketPath: errSocket },
        'down-room': { transport: 'tgd', chatId: '-1', prefix: '', socketPath: path.join(env.HOME, 'missing.sock') },
      },
    },
  }));
  const reply = toolsOf({ env }).get(REPLY_TOOL);
  await assert.rejects(() => reply.execute('e1', { to: 'unknown-room', text: 'hi' }), /Unknown reply destination "unknown-room".*lbt-work/);
  await assert.rejects(() => reply.execute('e2', { to: 'lbt-work', text: 'hi', voice: true }), /Voice replies are only supported/);
  await assert.rejects(() => reply.execute('e3', { to: 'lbt-work', text: '  ' }), /needs text or files/);
  await assert.rejects(() => reply.execute('e4', { to: 'lbt-work', files: [path.join(env.HOME, 'nope.png')] }), /no such file/);
  await assert.rejects(() => reply.execute('e5', { to: 'lbt-work', text: 'hi' }), /tgd companion-send failed: chat not allowed/);
  await assert.rejects(() => reply.execute('e6', { to: 'down-room', text: 'hi' }), /tgd daemon is not listening/);
});
