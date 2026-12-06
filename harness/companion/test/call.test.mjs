import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CALL_EFFORTS, CALL_SAY_TOOL, CALL_USER_TOOL, DEFAULT_SPOKEN_PER_SECOND, cutAnchor, heardPrefix, spokenPerSecond, CALL_PASS_TOOL, DEFAULT_CALL_EFFORT, createCompanionCall,
  createCompanionCallFactories, stableSentenceCut } from '../../pi-runtime/features/companion-home/call.mjs';
import { createReplyWait } from '../../pi-runtime/features/companion-home/index.mjs';
import { SESSION_MESSAGE_TYPE } from '../../pi-runtime/features/session-link/message.mjs';
import { CALL_EFFORTS as SETTINGS_CALL_EFFORTS, DEFAULT_SETTINGS, readSettings, writeSettings } from '../companion.mjs';
import { capabilityActive } from '../home.mjs';

async function fixture(t, { home, config = {}, script, level = 'high' } = {}) {
  home ??= mkdtempSync(path.join(tmpdir(), 'call-'));
  const env = { HOME: home, RUBATO_COMPANION_HOME: home, RUBATO_PI_ROLE: 'companion',
    RUBATO_COMPANION_ID: 'other', RUBATO_COMPANION_TITLE: 'Other' };
  const handlers = new Map(), tools = new Map(), messages = [], errors = [];
  const thinking = { level, changes: [] };
  let busy = false, aborts = 0;
  const ctx = { sessionManager: { getSessionId: () => 'same-native-conversation' }, model: { id: 'fake-model' },
    isIdle: () => !busy, abort: () => { aborts++; busy = false; }, ui: { notify() {} } };
  const emit = (name, data = {}) => {
    if (name === 'agent_settled') busy = false;
    for (const handler of handlers.get(name) ?? []) handler(data, ctx);
  };
  const pi = {
    on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
    registerTool(tool) { tools.set(tool.name, tool); },
    getThinkingLevel: () => thinking.level,
    setThinkingLevel(next) { thinking.level = next; thinking.changes.push(next); },
    sendMessage(message, options) {
      messages.push({ message, options });
      emit('message_start', { message: { role: 'custom', ...message } });
      if (options.triggerTurn) { busy = true; setImmediate(() => script?.({ pi, emit, tools, machine: true })); }
    },
    sendUserMessage(content, options) {
      messages.push({ message: { role: 'user', content }, options });
      busy = true; emit('message_start', { message: { role: 'user', content } });
      setImmediate(() => script?.({ pi, emit, tools, machine: false }));
    },
  };
  const bridge = createCompanionCall(pi, { env, config: { enabled: true, host: '127.0.0.1', port: 0, turnTimeoutMs: 2000, ...config },
    onError: error => errors.push(error) });
  await bridge.start(ctx);
  t.after(async () => { await bridge.close(); rmSync(home, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${bridge.address().port}`;
  const post = (url, value) => fetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const readBack = messages => (handlers.get('context') ?? []).reduce((current, handler) => handler({ messages: current }, ctx)?.messages ?? current, messages);
  return { pi, bridge, ctx, base, post, home, env, errors, tools, emit, messages, thinking, readBack, aborts: () => aborts };
}
const eventsOf = async response => (await response.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const toolEnd = (emit, name, args, id = 'call-tool') => {
  emit('message_update', { assistantMessageEvent: { type: 'toolcall_end', contentIndex: 0,
    toolCall: { type: 'toolCall', id, name, arguments: args } } });
  emit('agent_settled');
};

test('call is opt-in and no companion gets a listener or tools by default', () => {
  assert.deepEqual(createCompanionCallFactories({ env: {} }), []);
  assert.equal(stableSentenceCut('A decimal 3.14 is not finished.'), -1);
  assert.equal(stableSentenceCut('A sentence. More'), 12);
});

test('the actual HTTP call streams only explicit stable speech from the same native conversation', async t => {
  const box = await fixture(t, { script: ({ emit }) => {
    emit('message_update', { assistantMessageEvent: { type: 'text_end', content: 'PRIVATE MONOLOGUE' } });
    for (const value of ['Hello.', 'Hello. Again', 'Hallo. Again']) emit('message_update', {
      assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 0,
        partial: { content: [{ type: 'toolCall', name: CALL_SAY_TOOL, arguments: { text: value } }] } },
    });
    toolEnd(emit, CALL_SAY_TOOL, { text: 'Hello. Again.' });
  } });
  const health = await (await fetch(`${box.base}/call/health`)).json();
  assert.equal(health.sessionId, 'same-native-conversation');
  const rows = await eventsOf(await box.post('/call/turn', { text: 'heard words', turnId: 'voice-1' }));
  assert.equal(rows.filter(row => row.t === 'delta').map(row => row.text).join(''), 'Hello. Again.');
  assert.deepEqual(rows.at(-1), { t: 'done', text: 'Hello. Again.', source: CALL_SAY_TOOL, toolsBeforeSay: [] });
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE MONOLOGUE|Hallo/);
  const human = box.messages.filter(item => item.message.role === 'user');
  assert.equal(human.length, 1);
  assert.equal(human[0].message.content, '[voice] heard words');
  assert.equal(box.messages[0].message.customType, SESSION_MESSAGE_TYPE);
  assert.equal(box.messages[0].message.details.kind, 'wake', 'the call brief is machine context, not a fabricated user message');
  const executed = await box.tools.get(CALL_SAY_TOOL).execute('call-tool', { text: 'Hello. Again.' });
  assert.equal(executed.terminate, true);
  assert.equal(executed.isError, undefined);
  assert.deepEqual(box.errors, []);
});

test('ordinary assistant text is never a spoken fallback and a successful call reply needs no app echo', async t => {
  const box = await fixture(t, { script: ({ emit }) => {
    emit('message_update', { assistantMessageEvent: { type: 'text_end', content: 'private thoughts, not speech' } });
    emit('agent_settled');
  } });
  const rows = await eventsOf(await box.post('/call/qwen-turn', { text: 'hello', turnId: 'no-mouth' }));
  assert.equal(rows.at(-1).source, 'none');
  assert.equal(rows.at(-1).text, '');
  assert.doesNotMatch(JSON.stringify(rows), /private thoughts/);
  const waiting = createReplyWait();
  waiting.message({ role: 'user', content: '[voice] hello' });
  waiting.toolEnd({ toolName: CALL_SAY_TOOL, isError: false });
  assert.equal(waiting.settled(), false, 'reply reminder does not send the spoken answer into the app or Telegram');
});

test('opportunities and live reply turns accept call_pass silently and emit no speech', async t => {
  const box = await fixture(t, { script: ({ emit, machine }) => {
    toolEnd(emit, CALL_PASS_TOOL, {}, machine ? 'op-pass' : 'reply-pass');
  } });
  const watch = await fetch(`${box.base}/call/health?watch=1&callId=c1`);
  assert.equal(capabilityActive('call', { env: { RUBATO_COMPANION_HOME: box.home } }), true);
  const opRows = await eventsOf(await box.post('/call/opportunity', { turnId: 'opportunity-1', reason: 'look again' }));
  assert.equal(opRows.at(-1).source, CALL_PASS_TOOL);
  assert.equal(opRows.at(-1).text, '');
  assert.equal(box.messages.filter(item => item.message.role === 'user').length, 0);
  const replyRows = await eventsOf(await box.post('/call/turn', { text: '음… 그러니까', turnId: 'reply-pass-1' }));
  assert.equal(replyRows.at(-1).source, CALL_PASS_TOOL);
  assert.equal(replyRows.at(-1).text, '');
  assert.equal(replyRows.some(row => row.t === 'delta'), false);
  const executed = await box.tools.get(CALL_PASS_TOOL).execute('reply-pass', {});
  assert.equal(executed.isError, undefined);
  assert.equal(executed.terminate, true);
  const betweenPass = await box.tools.get(CALL_PASS_TOOL).execute('between-pass', {});
  assert.equal(betweenPass.isError, undefined);
  assert.equal(betweenPass.terminate, true);
  assert.equal((await (await box.post('/call/end', { callId: 'c1' })).json()).ended, true);
  assert.equal(capabilityActive('call', { env: { RUBATO_COMPANION_HOME: box.home } }), false);
  await watch.body.cancel();
  assert.equal(box.messages.at(-1).message.details.kind, 'wake');
  assert.equal(box.messages.at(-1).options.triggerTurn, false);
  const closedPass = await box.tools.get(CALL_PASS_TOOL).execute('closed-pass', {});
  assert.equal(closedPass.isError, true);
});

test('cancelling a pure unspoken ghost turn aborts it, while active tool work is never aborted, and replay after restart never repeats speech', async t => {
  const box = await fixture(t);
  const response = await box.post('/call/turn', { text: 'do not repeat', turnId: 'durable-turn' });
  await new Promise(resolve => setImmediate(resolve));
  const cancelled = await (await box.post('/call/cancel', { turnId: 'durable-turn' })).json();
  assert.equal(cancelled.cancelled, true);
  await eventsOf(response);
  assert.equal(box.aborts(), 1, 'a pure unspoken ghost turn with no tools running is aborted immediately');

  // When a non-call tool is running, cancelling the turn never aborts that tool work.
  const working = await box.post('/call/turn', { text: 'find it', turnId: 'working-turn' });
  await new Promise(resolve => setImmediate(resolve));
  box.emit('tool_execution_start', { toolName: 'bash', toolCallId: 'tool-1' });
  const cancelledWork = await (await box.post('/call/cancel', { turnId: 'working-turn' })).json();
  assert.equal(cancelledWork.cancelled, true);
  await eventsOf(working);
  assert.equal(box.aborts(), 1, 'active tool work is never aborted');
  box.emit('tool_execution_end', { toolName: 'bash', toolCallId: 'tool-1' });
  box.emit('agent_settled');

  await box.bridge.close();
  const again = await fixture(t, { home: box.home });
  const replay = await eventsOf(await again.post('/call/turn', { text: 'do not repeat', turnId: 'durable-turn' }));
  assert.equal(replay.at(-1).duplicate, true);
  assert.equal(replay.at(-1).source, 'none');
  assert.equal(again.messages.length, 0);
  const files = readdirSync(path.join(box.home, 'call/turns'));
  assert.equal(files.length, 2);
  assert.ok(files.every(f => JSON.parse(readFileSync(path.join(box.home, 'call/turns', f), 'utf8')).status === 'interrupted'));
});

test('another real user message cancels the voice turn, so its later tools cannot become speech', async t => {
  const box = await fixture(t);
  const response = await box.post('/call/turn', { text: 'voice first', turnId: 'interleaved' });
  await new Promise(resolve => setImmediate(resolve));
  box.emit('message_start', { message: { role: 'user', content: 'a newer app message' } });
  toolEnd(box.emit, CALL_SAY_TOOL, { text: 'this belongs to the newer app message' });
  const rows = await eventsOf(response);
  assert.equal(rows.some(row => row.t === 'delta'), false);
  assert.equal(rows.at(-1).t, 'error');
  assert.equal((await box.tools.get(CALL_SAY_TOOL).execute('late', { text: 'no listener' })).isError, true);
});

test('a line spoken while another step runs is answered on the call once it enters, not lost to that step', async t => {
  // The 2026-11-14 call: the client cancels the answer to the first line when the person keeps
  // talking, another run starts in the gap, and the newer line is steered in behind that run's step.
  const home = mkdtempSync(path.join(tmpdir(), 'call-'));
  const handlers = new Map(), tools = new Map(), steered = [];
  let busy = false;
  const ctx = { sessionManager: { getSessionId: () => 'gap' }, isIdle: () => !busy, abort: async () => { busy = false; } };
  const emit = (name, data = {}) => { for (const handler of handlers.get(name) ?? []) handler(data, ctx); };
  const pi = { on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
    registerTool(tool) { tools.set(tool.name, tool); }, sendMessage() {},
    sendUserMessage(content) {
      if (busy) { steered.push(content); return; }
      busy = true; emit('message_start', { message: { role: 'user', content } });
    } };
  const bridge = createCompanionCall(pi, { env: { HOME: home, RUBATO_COMPANION_HOME: home },
    config: { enabled: true, host: '127.0.0.1', port: 0, turnTimeoutMs: 5000 } });
  await bridge.start(ctx);
  t.after(async () => { await bridge.close(); rmSync(home, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${bridge.address().port}`;
  const turn = (text, turnId, signal) => fetch(`${base}/call/turn`, { method: 'POST', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, turnId }) });
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));

  const client = new AbortController();
  const first = await turn('어 통화 되네, 신기하다. 아니 이제 앱도 만들었거든.', 'first', client.signal);
  client.abort(); await first.body?.cancel().catch(() => {}); await settle();
  assert.equal(bridge.active, undefined, 'the cancelled answer no longer holds the call');
  busy = true; // a run that something else started in the gap
  const second = turn('모바일 앱.', 'second');
  while (!steered.length) await settle();
  assert.equal(steered[0], '[voice] 모바일 앱.');

  const early = await tools.get(CALL_SAY_TOOL).execute('gap-say', { text: '앱을 만들었다고? 폰이야, 맥이야?' });
  assert.equal(early.isError, true);
  assert.notEqual(early.terminate, true, 'the step goes on, so the steered line enters right after it');
  assert.match(early.content[0].text, /newer line comes in right after this/);

  emit('message_start', { message: { role: 'user', content: steered.shift() } });
  const answer = '모바일 앱! 이제 폰만 있으면 어디서든 나 부를 수 있네.';
  emit('message_update', { assistantMessageEvent: { type: 'toolcall_end', contentIndex: 0,
    toolCall: { type: 'toolCall', id: 'answer', name: CALL_SAY_TOOL, arguments: { text: answer } } } });
  assert.equal((await tools.get(CALL_SAY_TOOL).execute('answer', { text: answer })).content[0].text, 'Delivered on the call.');
  const rows = await eventsOf(await second);
  assert.equal(rows.filter(row => row.t === 'delta').map(row => row.text).join(''), answer);
  assert.equal(rows.at(-1).source, CALL_SAY_TOOL);
  assert.doesNotMatch(JSON.stringify(rows), /폰이야, 맥이야/);
});

test('unauthorized and malformed inputs never open a model turn; a port collision stays a capability failure', async t => {
  const box = await fixture(t, { config: { token: 'isolated-token' } });
  assert.equal((await box.post('/call/turn', { text: 'refuse me' })).status, 401);
  assert.equal((await fetch(`${box.base}/call/turn`, { method: 'POST', headers: { authorization: 'Bearer isolated-token' }, body: 'not JSON' })).status, 400);
  assert.equal(box.messages.length, 0);
  const errors = [];
  const pi = { on() {}, registerTool() {} };
  const other = createCompanionCall(pi, { env: { RUBATO_COMPANION_HOME: box.home }, config: { host: '127.0.0.1', port: box.bridge.address().port },
    onError: error => errors.push(error) });
  await other.start(box.ctx);
  assert.equal(errors[0]?.code, 'EADDRINUSE');
  assert.equal((await fetch(`${box.base}/call/health`, { headers: { authorization: 'Bearer isolated-token' } })).status, 200);
  await other.close();
});

const openCall = async (box, callId) => fetch(`${box.base}/call/health?watch=1&callId=${callId}`);
const endCall = async (box, callId, watch) => { await box.post('/call/end', { callId }); await watch.body.cancel(); };

test('a call lowers the conversation to the call effort and puts the level back when it ends', async t => {
  assert.deepEqual(CALL_EFFORTS, SETTINGS_CALL_EFFORTS, 'the bridge reads the same choices the settings write');
  assert.equal(DEFAULT_CALL_EFFORT, DEFAULT_SETTINGS.call.effort);
  const box = await fixture(t);
  const watch = await openCall(box, 'c1');
  assert.equal(box.thinking.level, 'medium');
  await endCall(box, 'c1', watch);
  assert.equal(box.thinking.level, 'high');
  assert.equal(existsSync(path.join(box.home, 'call/effort.json')), false);
  assert.deepEqual(box.errors, []);
});

test('the call effort follows the settings, and conversation leaves the level alone', async t => {
  const box = await fixture(t);
  assert.equal(readSettings(box.env).call.effort, 'medium');
  writeSettings({ call: { effort: 'low' } }, box.env);
  let watch = await openCall(box, 'c1');
  assert.equal(box.thinking.level, 'low');
  await endCall(box, 'c1', watch);
  assert.equal(box.thinking.level, 'high');
  writeSettings({ call: { effort: 'conversation' } }, box.env);
  const changes = box.thinking.changes.length;
  watch = await openCall(box, 'c2');
  await endCall(box, 'c2', watch);
  assert.equal(box.thinking.changes.length, changes);
  assert.equal(box.thinking.level, 'high');
});

test('a level the person picks during a call stays after it ends', async t => {
  const box = await fixture(t);
  const watch = await openCall(box, 'c1');
  box.pi.setThinkingLevel('xhigh');
  await endCall(box, 'c1', watch);
  assert.equal(box.thinking.level, 'xhigh');
});

test('an engine that stopped mid-call puts the level back when the conversation starts again', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'call-'));
  mkdirSync(path.join(home, 'call'), { recursive: true });
  writeFileSync(path.join(home, 'call/effort.json'), JSON.stringify({ restoreTo: 'high', during: 'medium' }));
  const box = await fixture(t, { home, level: 'medium' });
  assert.equal(box.thinking.level, 'high');
  assert.equal(existsSync(path.join(home, 'call/effort.json')), false);
});

test('how much of a reply was heard is counted in spoken characters and ends on a whole word', () => {
  const reply = '좀 풀리는 중이면 다행이다. [작게] 근데 PCCP 있는 거 알지? 오늘은 좀 자자!';
  assert.equal(heardPrefix(reply, 2, 6), '좀 풀리는 중이면 다행이다.', '"근" of 근데 is out, so 근데 is unheard');
  assert.equal(heardPrefix(reply, 2.5, 6), '좀 풀리는 중이면 다행이다. [작게] 근데', 'the acted tag takes no characters');
  assert.equal(heardPrefix(reply, 0.1, 6), '');
  assert.equal(heardPrefix(reply, 30, 6), null, 'heard to the end');
  assert.equal(spokenPerSecond([]), DEFAULT_SPOKEN_PER_SECOND);
  assert.equal(spokenPerSecond([{ text: '가나다 라마, 바사아자차!', seconds: 2 }]), 5);
  assert.equal(spokenPerSecond([{ text: '가나다', seconds: 1 }]), DEFAULT_SPOKEN_PER_SECOND, 'too short to measure the voice by');
  assert.equal(cutAnchor('좀 풀리는 중이면 다행이다.'), '좀 풀리는 중이면 다행이다.');
  assert.match(cutAnchor('입금 기록은 들어갔는데 잔액 반영이 중간에 실패하면 돈이 반만 들어간 상태가 남습니다. 그래서 둘 다 되거나 둘 다 안 되게 한 트랜잭션으로 묶었습니다.', 30), /^…/);
});

test('a cut-off reply appends a hidden system cut note without mutating past messages or the person\'s words', async t => {
  const reply = '좀 풀리는 중이면 다행이다. 근데 PCCP 있는 거 알지? 오늘은 좀 자자!';
  let lines = 0;
  const script = ({ emit, machine }) => { if (!machine && ++lines === 1) toolEnd(emit, CALL_SAY_TOOL, { text: reply }, 'long'); else if (!machine) emit('agent_settled'); };
  const box = await fixture(t, { script });
  await eventsOf(await box.post('/call/turn', { text: '조금 풀렸어', turnId: 'cut-0' }));
  // LiveKit may keep only part of the cut reply; it played 2 s at this voice's 6 per second.
  const cut = { said: '좀 풀리는 중이면 다행이다. 근데', heardSeconds: 2, pace: [{ text: '가나다라마바사아자차가나', seconds: 2 }] };
  await eventsOf(await box.post('/call/turn', { text: '아까', turnId: 'cut-1', cut }));
  const human = box.messages.filter(item => item.message.role === 'user').map(item => item.message.content);
  assert.deepEqual(human, ['[voice] 조금 풀렸어', '[voice] 아까'], 'the person\'s words arrive as they were said');
  const notes = box.messages.filter(item => item.message.customType === SESSION_MESSAGE_TYPE).map(item => item.message.details.text);
  assert.ok(notes.some(text => text.includes('좀 풀리는 중이면 다행이다.') && text.includes('끼어들어 끊겼어')), 'append-only cut note reports how far the reply was heard');

  // Repeating the same cut on a subsequent turn does not emit a duplicate cut note.
  await eventsOf(await box.post('/call/turn', { text: '그래서', turnId: 'cut-2', cut }));
  const cutNotes = box.messages.filter(item => item.message.details?.text?.includes('끼어들어 끊겼어'));
  assert.equal(cutNotes.length, 1, 'same cut reply is noted once');

  // Past messages are never mutated on context readBack (prompt cache stays intact).
  const said = { role: 'assistant', content: [{ type: 'thinking', thinking: 'plan' },
    { type: 'toolCall', id: 'long', name: CALL_SAY_TOOL, arguments: { text: reply } }] };
  const history = [{ role: 'user', content: '[voice] 조금 풀렸어' }, said, { role: 'user', content: '[voice] 아까' }];
  assert.equal(box.readBack(history), history, 'past assistant toolCalls are never rewritten');

  await box.bridge.close();
  const again = await fixture(t, { home: box.home });
  assert.equal((await box.post('/call/turn', { text: '아까', turnId: 'cut-1', cut: { ...cut, heardSeconds: 3 } }).catch(() => ({ status: 'closed' }))).status, 'closed');
  assert.equal((await again.post('/call/turn', { text: '아까', turnId: 'cut-1', cut: { ...cut, heardSeconds: 3 } })).status, 409,
    'the same turn id with a different cut is different input');
});

test('the call brief explains a cut-in and leaves how to carry the talk to the companion', async t => {
  const box = await fixture(t, { script: ({ emit }) => toolEnd(emit, CALL_SAY_TOOL, { text: 'Hi.' }) });
  await eventsOf(await box.post('/call/turn', { text: 'hello', turnId: 'brief-1' }));
  const brief = box.messages[0].message.details.text;
  assert.doesNotMatch(brief, /공백/, "a quiet line is the companion's own to read (its voice tone file)");
  assert.doesNotMatch(brief, /call_pass/, 'quiet-turn guidance stays in each companion voice tone file, not pushed twice');
  assert.match(brief, /다음 말 위에 어디까지 들렸는지 표시돼/);
  assert.doesNotMatch(brief, /기계가 연 기회/);
});

/** Items the open call's stream carries, collected as they arrive. */
function watchItems(response) {
  const items = [];
  const done = (async () => {
    const decoder = new TextDecoder();
    let buffered = '';
    try {
      for await (const chunk of response.body) {
        buffered += decoder.decode(chunk, { stream: true });
        let newline;
        while ((newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline).trim();
          buffered = buffered.slice(newline + 1);
          if (line) items.push(JSON.parse(line));
        }
      }
    } catch {}
  })();
  const until = async test => {
    for (const end = Date.now() + 2000; !items.some(test);) {
      if (Date.now() > end) assert.fail(`the call stream never carried it; it carried ${JSON.stringify(items)}`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  return { items, done, until };
}
const sayDelta = (emit, index, value) => emit('message_update', { assistantMessageEvent: { type: 'toolcall_delta', contentIndex: index,
  partial: { content: Object.assign([], { [index]: { type: 'toolCall', name: CALL_SAY_TOOL, arguments: { text: value } } }) } } });
const sayEnd = (emit, index, id, value) => emit('message_update', { assistantMessageEvent: { type: 'toolcall_end', contentIndex: index,
  toolCall: { type: 'toolCall', id, name: CALL_SAY_TOOL, arguments: { text: value } } } });

test('after its first words the companion keeps working and speaks again on the open call', async t => {
  // The 2026-11-22 call: Roo said it would look, read the room in 11 seconds, and its next words
  // were refused because the turn had closed; it sat silent for 97 seconds until asked.
  const found = '봤어. 한 줄에 세 단어씩 던지더라.';
  const box = await fixture(t, { script: ({ emit, machine }) => {
    if (machine) return;
    emit('message_start', { message: { role: 'assistant', content: [] } });
    sayEnd(emit, 0, 'first', '응, 잠깐만 볼게.');
    emit('tool_execution_start', { toolName: 'bash', toolCallId: 'look' });
    emit('tool_execution_end', { toolName: 'bash', toolCallId: 'look' });
    emit('message_start', { message: { role: 'assistant', content: [] } });
    for (let end = 1; end <= found.length; end++) sayDelta(emit, 0, found.slice(0, end));
    sayEnd(emit, 0, 'second', found);
    emit('agent_settled');
  } });
  const watch = watchItems(await fetch(`${box.base}/call/health?watch=1&callId=c1`));
  const rows = await eventsOf(await box.post('/call/turn', { text: '개발방 읽어봐', turnId: 'look-1' }));
  assert.equal(rows.filter(row => row.t === 'delta').map(row => row.text).join(''), '응, 잠깐만 볼게.');
  await watch.until(item => item.t === 'say_end');
  const said = watch.items.filter(item => item.t === 'say');
  assert.deepEqual(said.map(item => item.text), ['봤어. ', '한 줄에 세 단어씩 던지더라.'], 'sentence by sentence, as it was written');
  assert.equal(new Set(said.map(item => item.sayId)).size, 1);
  for (const id of ['first', 'second']) {
    const done = await box.tools.get(CALL_SAY_TOOL).execute(id, {});
    assert.deepEqual([done.isError, done.content[0].text], [undefined, 'Delivered on the call.']);
  }
  // A model whose stream showed no tool call still gets its words out while the call is open.
  assert.equal((await box.tools.get(CALL_SAY_TOOL).execute('unstreamed', { text: '하나 더.' })).isError, undefined);
  await watch.until(item => item.t === 'say' && item.text === '하나 더.');
  const transcript = readFileSync(path.join(box.home, 'call/transcripts', readdirSync(path.join(box.home, 'call/transcripts'))[0]), 'utf8');
  assert.match(transcript, /응, 잠깐만 볼게\.[\s\S]*봤어\. 한 줄에 세 단어씩 던지더라\./);
  await endCall(box, 'c1', { body: { cancel: async () => {} } });
  assert.equal((await box.tools.get(CALL_SAY_TOOL).execute('after', { text: '여보세요?' })).content[0].text, 'No call is open, so nothing was spoken.');
  assert.equal(box.aborts(), 0);
  assert.deepEqual(box.errors, []);
});

test('a line heard while the companion works steers into that work and never stops it', async t => {
  let lines = 0;
  const box = await fixture(t, { script: ({ emit, machine }) => {
    // The first line: the companion starts searching before it says anything.
    if (machine || ++lines > 1) return;
    emit('tool_execution_start', { toolName: 'bash', toolCallId: 'search' });
  } });
  const watch = watchItems(await fetch(`${box.base}/call/health?watch=1&callId=c1`));
  const first = box.post('/call/turn', { text: '턴이라는 말 찾아봐', turnId: 'search-1' });
  while (!box.bridge.active) await new Promise(resolve => setTimeout(resolve, 5));
  const second = box.post('/call/turn', { text: '천천히 해도 돼', turnId: 'search-2' });
  assert.equal((await eventsOf(await first)).at(-1).t, 'error', 'the older line stops listening');
  const heard = box.messages.filter(item => item.message.role === 'user');
  assert.deepEqual(heard.map(item => [item.message.content, item.options.deliverAs]),
    [['[voice] 턴이라는 말 찾아봐', 'steer'], ['[voice] 천천히 해도 돼', 'steer']]);
  assert.equal(box.aborts(), 0, 'the search goes on');
  box.emit('tool_execution_end', { toolName: 'bash', toolCallId: 'search' });
  sayEnd(box.emit, 0, 'answer', '다 찾았어.');
  box.emit('agent_settled');
  assert.equal((await eventsOf(await second)).filter(row => row.t === 'delta').map(row => row.text).join(''), '다 찾았어.');
  assert.equal(watch.items.some(item => item.t === 'say'), false, 'an answer to a heard line goes out with that line');
  await endCall(box, 'c1', { body: { cancel: async () => {} } });
  assert.equal(box.aborts(), 0, 'hanging up does not stop the work either');
});

test('live call tools stay direct for low latency while call_user defers to tool_search', async t => {
  const box = await fixture(t);
  for (const name of [CALL_SAY_TOOL, CALL_PASS_TOOL]) {
    assert.equal(box.tools.get(name).exposure, 'direct', `${name} stays direct during live calls`);
  }
  assert.equal(box.tools.has('call_wait'), false, 'unused call_wait tool is removed');
  const ring = box.tools.get(CALL_USER_TOOL);
  assert.equal(ring.exposure, undefined, 'call_user defers to tool_search');
  assert.ok(Array.isArray(ring.searchKeywords) && ring.searchKeywords.length > 0);
});

test('steered voice turn inside an ongoing work run (between tools) and post-message teardown are never aborted', async t => {
  const box = await fixture(t);
  // Ongoing work run: bash ran and finished, model is thinking about its next step (session still busy).
  box.emit('message_start', { message: { role: 'user', content: 'background task' } });
  box.pi.sendUserMessage('background task', {});
  box.emit('tool_execution_start', { toolName: 'bash', toolCallId: 'bg-1' });
  box.emit('tool_execution_end', { toolName: 'bash', toolCallId: 'bg-1' });

  // Voice line A steers into the still-busy work run, arms, and is then superseded by voice line B.
  const first = await box.post('/call/turn', { text: '잠깐만', turnId: 'inter-tool-a' });
  const second = box.post('/call/turn', { text: '천천히 해', turnId: 'inter-tool-b' });
  await eventsOf(first);
  assert.equal(box.aborts(), 0, 'a steered voice turn inside ongoing work never aborts the run');
  while (!box.bridge.active?.armed) await new Promise(resolve => setTimeout(resolve, 5));
  box.emit('agent_settled');
  await eventsOf(await second);

  // Teardown phase: assistant message already finished (message_end); cancel must not mark run aborted.
  const teardown = await box.post('/call/turn', { text: '하나만', turnId: 'teardown-1' });
  while (!box.bridge.active?.armed) await new Promise(resolve => setTimeout(resolve, 5));
  box.emit('message_end', { message: { role: 'assistant', content: [] } });
  await box.post('/call/cancel', { turnId: 'teardown-1' });
  await eventsOf(teardown);
  assert.equal(box.aborts(), 0, 'cancelling after assistant message_end never aborts teardown');
  box.emit('agent_settled');
});

test('a ghost turn cancelled before message_start (before_agent_start window) aborts on entry and suppresses straggling speech', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'call-pending-'));
  const handlers = new Map(), tools = new Map(), queued = [];
  let busy = false, aborts = 0;
  const ctx = {
    sessionManager: { getSessionId: () => 'pending-ghost' },
    isIdle: () => !busy,
    abort: () => { aborts++; setTimeout(() => { busy = false; emit('agent_settled'); }, 15); },
  };
  const emit = (name, data = {}) => { for (const h of handlers.get(name) ?? []) h(data, ctx); };
  const pi = {
    on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
    registerTool(tool) { tools.set(tool.name, tool); },
    sendMessage() {},
    sendUserMessage(content) {
      queued.push(content);
      busy = true;
      // Simulate async before_agent_start hook delaying message_start(user) by 30ms.
      setTimeout(() => emit('message_start', { message: { role: 'user', content } }), 30);
    },
  };
  const bridge = createCompanionCall(pi, { env: { HOME: home, RUBATO_COMPANION_HOME: home },
    config: { enabled: true, host: '127.0.0.1', port: 0, turnTimeoutMs: 5000 } });
  await bridge.start(ctx);
  t.after(async () => { await bridge.close(); rmSync(home, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${bridge.address().port}`;
  const watchRes = await fetch(`${base}/call/health?watch=1&callId=c-pending`);
  const watch = watchItems(watchRes);

  const first = fetch(`${base}/call/turn`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '앞 조각', turnId: 'pre-arm-1' }) });
  await new Promise(resolve => setTimeout(resolve, 5));
  // Cancelled BEFORE message_start(user) fires (still inside before_agent_start).
  const cancelRes = await (await fetch(`${base}/call/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ turnId: 'pre-arm-1' }) })).json();
  assert.equal(cancelRes.cancelled, true);
  await eventsOf(await first);
  // Any straggling call_say delta before agent_settled must not leak onto sayBetween.
  sayEnd(emit, 0, 'straggler', '유령 말이 새면 안 돼.');

  // Second turn arrives immediately and waits cleanly for the pending ghost abort to settle.
  const second = fetch(`${base}/call/turn`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '뒷 조각까지 끝', turnId: 'pre-arm-2' }) });
  // Wait for turn 2 to arm, then answer it.
  for (const end = Date.now() + 2000; !bridge.active?.armed;) {
    if (Date.now() > end) assert.fail('turn 2 never armed after pending ghost abort');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(aborts, 1, 'pre-arm ghost turn was aborted as soon as message_start arrived');
  sayEnd(emit, 0, 'real-say', '잘 들었어.');
  emit('agent_settled');
  const rows = await eventsOf(await second);
  assert.equal(rows.filter(r => r.t === 'delta').map(r => r.text).join(''), '잘 들었어.');
  assert.equal(watch.items.some(item => item.t === 'say'), false, 'straggling ghost speech never leaked to sayBetween');
  await fetch(`${base}/call/end`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ callId: 'c-pending' }) });
  await watchRes.body?.cancel().catch(() => {});
  await watch.done.catch(() => {});
});

test('a pre-arm ghost that never enters times out quickly, and a run stolen before before_agent_start is never aborted', async t => {
  // 1. Pre-arm ghost whose prompt never reaches message_start (e.g. auth/input failure) releases quickly.
  const home = mkdtempSync(path.join(tmpdir(), 'call-never-enters-'));
  const handlers = new Map(), tools = new Map();
  let busy = false, aborts = 0, dropFirst = true;
  const ctx = {
    sessionManager: { getSessionId: () => 'never-enters' },
    isIdle: () => !busy,
    abort: () => { aborts++; busy = false; },
  };
  const emit = (name, data = {}) => { for (const h of handlers.get(name) ?? []) h(data, ctx); };
  const pi = {
    on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
    registerTool(tool) { tools.set(tool.name, tool); },
    sendMessage() {},
    sendUserMessage(content) {
      if (dropFirst) { dropFirst = false; return; }
      busy = true;
      emit('before_agent_start', { prompt: content });
      emit('message_start', { message: { role: 'user', content } });
    },
  };
  const bridge = createCompanionCall(pi, { env: { HOME: home, RUBATO_COMPANION_HOME: home },
    config: { enabled: true, host: '127.0.0.1', port: 0, turnTimeoutMs: 5000, pendingGhostTimeoutMs: 60 } });
  await bridge.start(ctx);
  t.after(async () => { await bridge.close(); rmSync(home, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${bridge.address().port}`;

  const dropped = await fetch(`${base}/call/turn`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '사라진 프롬프트', turnId: 'drop-1' }) });
  await fetch(`${base}/call/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ turnId: 'drop-1' }) });
  await eventsOf(dropped);

  const t0 = Date.now();
  const next = fetch(`${base}/call/turn`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '다음 말', turnId: 'drop-2' }) });
  for (const end = Date.now() + 1000; !bridge.active?.armed;) {
    if (Date.now() > end) assert.fail('next turn stayed blocked past pendingGhostTimeoutMs');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.ok(Date.now() - t0 < 500, 'released on short entry cap instead of full turnTimeoutMs');
  sayEnd(emit, 0, 'ok-say', '응!');
  emit('agent_settled');
  await eventsOf(await next);

  // 2. Run stolen by another trigger during pre-prompt window: before_agent_start has the other prompt.
  const box = await fixture(t);
  box.emit('before_agent_start', { prompt: 'telegram wake' });
  const stolen = await box.post('/call/turn', { text: '목소리', turnId: 'stolen-1' });
  await box.post('/call/cancel', { turnId: 'stolen-1' });
  await eventsOf(stolen);
  assert.equal(box.aborts(), 0, 'a turn whose run was opened by another prompt is never aborted');
});

test('closing the call stack forgets its processes only once they ended; one that will not end stays on record for the next start', async (t) => {
  const { EventEmitter } = await import('node:events');
  const { existsSync, mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { startCallStack } = await import('../call-agent/stack.mjs');
  const { livekitServerPath } = await import('../call-agent/livekit.mjs');
  if (!livekitServerPath(process.env)) { t.skip('livekit-server is not installed'); return; }
  const open = async (endsOnTerm) => {
    const home = mkdtempSync(join(tmpdir(), 'call-close-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const spawn = async () => {
      const child = new EventEmitter();
      Object.assign(child, { pid: 2 ** 22 + Math.floor(Math.random() * 1000), exitCode: null, signalCode: null });
      child.kill = () => { if (endsOnTerm) setTimeout(() => { child.exitCode = 0; child.emit('exit', 0); }, 50); };
      return child;
    };
    const stack = await startCallStack({ spawn, home, port: 0, tailnet: false });
    await stack.close();
    return existsSync(join(home, 'processes.json'));
  };
  assert.equal(await open(true), false, 'ended children: the record is gone');
  assert.equal(await open(false), true, 'a child still running: kept for stopLeftovers');
});
