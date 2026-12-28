// What a companion did between the bubbles of its room, read from its session file
// (src/companion/inner.mjs, user item f8828a9f).
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitResult, createInnerReader, createSessionReader, launchResult, liveSteps, liveWork, splitSpans, spanSummary, toolSummary, workKind, workStep } from '../src/companion/inner.mjs';
import { createCompanionService, handleCompanionRequest } from '../src/companion/service.mjs';
import { writeState } from '../../companion/companion.mjs';

const defaultsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'prompts', 'companion');

let ids = 0;
const line = (entry) => `${JSON.stringify(entry)}\n`;
function entry(parentId, fields) { return { id: `e${++ids}`, parentId, ...fields }; }
const person = (parentId, text, at) => entry(parentId, { type: 'message', message: { role: 'user', content: text, timestamp: at } });
const said = (parentId, at, parts) => entry(parentId, { type: 'message', message: { role: 'assistant', content: parts, timestamp: at } });
const result = (parentId, at, toolCallId, text, isError = false) =>
  entry(parentId, { type: 'message', message: { role: 'toolResult', toolCallId, content: [{ type: 'text', text }], isError, timestamp: at } });
const wake = (parentId, at, what, text) => entry(parentId, { type: 'custom_message', customType: 'rubato-session-message',
  content: `<rubato_wake what="${what}">${text}</rubato_wake>`, details: { kind: 'wake', what, text }, timestamp: new Date(at).toISOString() });

function sessionDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-inner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'agent', 'sessions'), { recursive: true });
  return dir;
}

test('a turn reads as its thinking, its words to itself and its tools with their results; the person\'s words are bubbles', async (t) => {
  const dir = sessionDir(t);
  const file = path.join(dir, 'agent', 'sessions', '2026-10-31T00-00-00-000Z_S1.jsonl');
  const a = person(null, '면접 질문 보여줘', 1000);
  const b = said(a.id, 2000, [{ type: 'thinking', thinking: '어제 정리했지.' }, { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'notes/q.md' } }]);
  const c = result(b.id, 2500, 'c1', '1. 자기소개');
  const d = said(c.id, 3000, [{ type: 'text', text: '순서만 바꿔서 보여주자.' }, { type: 'toolCall', id: 'c2', name: 'reply', arguments: { text: '응, 7개야' } }]);
  const e = result(d.id, 3100, 'c2', 'sent');
  writeFileSync(file, [a, b, c, d, e].map(line).join(''));
  const items = await createSessionReader(file).items();
  assert.deepEqual(items.map((item) => item.kind), ['thinking', 'tool', 'text', 'tool']);
  assert.deepEqual(items[1], { kind: 'tool', id: 'c1', name: 'read', summary: 'notes/q.md', input: '{\n  "path": "notes/q.md"\n}', at: 2000,
    output: '1. 자기소개', done: 2500 });
  assert.equal(items[3].summary, '응, 7개야');
});

test('only the branch that ends at the file\'s last entry counts: a rewind leaves its old branch behind', async (t) => {
  const dir = sessionDir(t);
  const file = path.join(dir, 'agent', 'sessions', 'x_S1.jsonl');
  const a = person(null, 'first', 1000);
  const b = said(a.id, 1100, [{ type: 'thinking', thinking: 'kept' }]);
  const dropped = person(b.id, 'dropped', 2000);
  const gone = said(dropped.id, 2100, [{ type: 'thinking', thinking: 'gone' }]);
  const mark = entry(b.id, { type: 'custom', customType: 'rubato.rewind', data: {}, timestamp: new Date(2200).toISOString() });
  const after = said(mark.id, 2300, [{ type: 'thinking', thinking: 'after the rewind' }]);
  writeFileSync(file, [a, b, dropped, gone, mark, after].map(line).join(''));
  const items = await createSessionReader(file).items();
  assert.deepEqual(items.map((item) => item.text), ['kept', 'after the rewind']);
});

test('the file is read as it grows, a line cut mid-character included', async (t) => {
  const dir = sessionDir(t);
  const file = path.join(dir, 'agent', 'sessions', 'x_S1.jsonl');
  const a = said(null, 1000, [{ type: 'thinking', thinking: '하나' }]);
  const b = said(a.id, 2000, [{ type: 'thinking', thinking: '둘' }]);
  writeFileSync(file, line(a));
  const reader = createSessionReader(file);
  assert.equal((await reader.items()).length, 1);
  const bytes = Buffer.from(line(b));
  const cut = bytes.indexOf(Buffer.from('둘')) + 1; // inside the character
  appendFileSync(file, bytes.subarray(0, cut));
  assert.deepEqual((await reader.items()).map((item) => item.text), ['하나'], 'a line still being written waits');
  appendFileSync(file, bytes.subarray(cut));
  assert.deepEqual((await reader.items()).map((item) => item.text), ['하나', '둘']);
});

test('speaking between bubbles contributes neither tools nor elapsed work', () => {
  const answers = ['reply', 'say', 'present', 'call_say', 'mcp_rubato_companion_reply']
    .map((name, at) => ({ kind: 'tool', name, at, done: at + 10 }));
  assert.deepEqual(spanSummary(answers), spanSummary([]));
  const read = { kind: 'tool', name: 'read', at: 2, done: 3 };
  assert.deepEqual(spanSummary([...answers, read]), spanSummary([read]));
});

test('spans split at the bubble times: a reply\'s own call lands before its bubble, and one span runs on after the last', () => {
  const items = [{ kind: 'wake', at: 5 }, { kind: 'thinking', at: 12 }, { kind: 'tool', at: 20, done: 26 }, { kind: 'text', at: 31 }];
  const spans = splitSpans(items, [10, 20, 30]);
  assert.deepEqual(spans.map((span) => span.map((item) => item.at)), [[5], [12, 20], [], [31]]);
  assert.deepEqual(splitSpans(items, [10, 20], 10).map((span) => span.length), [0, 2, 1], 'nothing before `after`');
  assert.deepEqual(spanSummary(spans[1]), { thinking: 1, text: 0, tools: 1, wakes: 0, wakeKinds: {}, messages: 0, from: 12, to: 26, launches: [], commits: [] });
  assert.deepEqual(spanSummary([]), { thinking: 0, text: 0, tools: 0, wakes: 0, wakeKinds: {}, messages: 0, from: null, to: null, launches: [], commits: [] });
});

test('a span names the conversations the companion started or forked and the records it committed', async (t) => {
  const dir = sessionDir(t);
  const file = path.join(dir, 'agent', 'sessions', 'x_S1.jsonl');
  const json = (value) => JSON.stringify(value, null, 2);
  const a = person(null, '리드 하나 띄워줘', 1000);
  const b = said(a.id, 2000, [{ type: 'toolCall', id: 'k1', name: 'session_create',
    arguments: { cwd: '/w', title: '원화 출금 설계', model: 'anthropic/claude-opus-5-5-sub', text: 'x'.repeat(2000) } }]);
  const c = result(b.id, 2100, 'k1', `Created "원화 출금 설계" (S2) in /w; it is running.\n${json({ sessionId: 'S2', title: '원화 출금 설계', cwd: '/w', status: 'running', model: 'anthropic/claude-opus-5-5-sub' })}`);
  const d = said(c.id, 2200, [{ type: 'toolCall', id: 'k2', name: 'session_fork', arguments: {} }]);
  const e = result(d.id, 2300, 'k2', `Forked into "Fork of it" (S3) with 4 messages.\n${json({ sessionId: 'S3', title: 'Fork of it', cwd: '/w', copiedMessages: 4 })}`);
  const f = said(e.id, 2400, [{ type: 'toolCall', id: 'k3', name: 'session_create', arguments: { text: 'y' } }]);
  const g = result(f.id, 2500, 'k3', 'Could not create a conversation in /nope', true);
  const h = said(g.id, 2600, [{ type: 'toolCall', id: 'k4', name: 'companion_commit', arguments: { paths: ['memory/status.md'], message: '공방 셀러 컨택은 도윤 전화 먼저' } }]);
  const i = result(h.id, 2700, 'k4', 'Committed 5f8e228: memory/status.md');
  const j = said(i.id, 2800, [{ type: 'toolCall', id: 'k5', name: 'segno_commit', arguments: { paths: ['memory/us.md'], message: 'nothing' } }]);
  const k = result(j.id, 2900, 'k5', 'Nothing changed; nothing committed.');
  // An older transcript carries the tool's former name.
  const l = said(k.id, 3000, [{ type: 'toolCall', id: 'k6', name: 'segno_commit', arguments: { paths: ['memory/diary/x.md'], message: '밤안부: 일기' } }]);
  const m = result(l.id, 3100, 'k6', 'Committed 9a1b2c3: memory/diary/x.md');
  writeFileSync(file, [a, b, c, d, e, f, g, h, i, j, k, l, m].map(line).join(''));
  const items = await createSessionReader(file).items();
  const summary = spanSummary(items);
  assert.deepEqual(summary.launches, [
    { id: 'k1', tool: 'create', title: '원화 출금 설계', model: 'anthropic/claude-opus-5-5-sub', sessionId: 'S2', startsWork: true, at: 2000, done: 2100, error: null },
    { id: 'k2', tool: 'fork', title: 'Fork of it', model: null, sessionId: 'S3', startsWork: false, at: 2200, done: 2300, error: null },
  ]);
  assert.equal(items.some((item) => item.id === 'k3' && item.isError === true), true, 'a failed launch stays in the opened tool log');
  assert.deepEqual(summary.commits, [{ id: 'k4', message: '공방 셀러 컨택은 도윤 전화 먼저', files: ['memory/status.md'], sha: '5f8e228', at: 2700 },
    { id: 'k6', message: '밤안부: 일기', files: ['memory/diary/x.md'], sha: '9a1b2c3', at: 3100 }],
    'a commit that changed nothing leaves no line');
  assert.equal(items[0].launch.sessionId, 'S2');
  assert.equal(Object.keys(items[0]).includes('launch'), false, 'the opened span\'s pieces stay as they were');
});

test('a launch result names its conversation even when the JSON is cut short', () => {
  assert.deepEqual(launchResult('Created "a (b)" (S9) in /w; it is running.\n{"sessionId": "S9", "ti'), { sessionId: 'S9', title: 'a (b)', model: null });
  assert.equal(launchResult('something else'), null);
  assert.equal(launchResult('Created "a" (S9) in /w; it is running.\n{"sessionId":"S9","thinking":"medium"}').effort, 'medium');
  assert.equal(launchResult('Created "a" (S9) in /w; it is running. It runs on gemini-4-neon at high effort.').effort, 'high');
  assert.equal(launchResult('Created "a" (S9) in /w; it is running. It runs on agy/default/gemini-4-neon at off effort.\n{"sessionId":"S9","model":"agy/default/gemini-4-neon","thinking":"off"}').effort, undefined);
  assert.equal(launchResult('Created "a" (S9) in /w; it is running. It runs on agy/default/gemini-4-neon at off effort.').effort, undefined);
  assert.equal(commitResult('Nothing changed; nothing committed.'), null);
});

test('a tool row names what the call was about', () => {
  assert.equal(toolSummary('bash', { command: 'git status\n  --short' }), 'git status --short');
  assert.equal(toolSummary('wake_wish', { when: '08:30', reason: '안부' }), '08:30');
  assert.equal(toolSummary('x', {}), '');
});

test('the room asks the companion service for span summaries and one span\'s pieces', async (t) => {
  const dir = sessionDir(t);
  const env = { RUBATO_COMPANION_HOME: path.join(dir, 'home'), RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent') };
  const file = path.join(dir, 'agent', 'sessions', '2026-10-31T00-00-00-000Z_S9.jsonl');
  const a = wake(null, 500, 'heartbeat', 'HEARTBEAT tick=1');
  const b = said(a.id, 600, [{ type: 'thinking', thinking: '조용하네' }]);
  const c = person(b.id, 'hi', 1000);
  const d = said(c.id, 1200, [{ type: 'toolCall', id: 'r', name: 'reply', arguments: { text: 'hey' } }]);
  writeFileSync(file, [a, b, c, d].map(line).join(''));
  const service = createCompanionService({ env, defaultsDir, inner: createInnerReader({ env }) });
  const post = async (action, body) => (await handleCompanionRequest(service,
    new Request(`http://local/rubato/companion/${action}`, { method: 'POST', body: JSON.stringify(body) }))).json();
  assert.deepEqual(await post('inner', { boundaries: [1000] }), { spans: [null, null] }, 'no conversation yet');
  writeState({ sessionId: 'S9' }, env);
  const { spans } = await post('inner', { boundaries: [1000, 1300] });
  assert.deepEqual(spans.map((span) => span && [span.wakes, span.thinking, span.tools]), [[1, 1, 0], [0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(spans[1], spanSummary([]), 'the reply is in the full log only');
  assert.deepEqual(spans[0].wakeKinds, { heartbeat: 1 });
  const { items } = await post('inner-items', { after: 1000, until: 1300 });
  assert.deepEqual(items.map((item) => item.name), ['reply']);
  assert.deepEqual((await post('inner-items', { until: 1000 })).items.map((item) => item.kind), ['wake', 'thinking']);
  assert.equal((await post('inner', {})).error.code, 'invalid');
});

test('the typing bubble learns the kind of work the companion runs right now, and nothing once it is done', async (t) => {
  const dir = sessionDir(t);
  const env = { RUBATO_COMPANION_HOME: path.join(dir, 'home'), RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent') };
  const file = path.join(dir, 'agent', 'sessions', '2026-10-31T00-00-00-000Z_S7.jsonl');
  const service = createCompanionService({ env, defaultsDir, inner: createInnerReader({ env }) });
  const live = async () => (await (await handleCompanionRequest(service,
    new Request('http://local/rubato/companion/live', { method: 'POST', body: '{}' }))).json()).work;
  assert.equal(await live(), null, 'no conversation yet');
  writeState({ sessionId: 'S7' }, env);
  const a = person(null, '어제 거 찾아봐', 1000);
  const b = said(a.id, 1100, [{ type: 'thinking', thinking: '찾아보자' }, { type: 'toolCall', id: 'g', name: 'grep', arguments: { pattern: 'x' } }]);
  writeFileSync(file, [a, b].map(line).join(''));
  assert.equal(await live(), 'file', 'a call without its result runs');
  const c = result(b.id, 1200, 'g', 'found');
  const d = said(c.id, 1300, [{ type: 'toolCall', id: 'w', name: 'web_search', arguments: { query: 'y' } }, { type: 'toolCall', id: 'b', name: 'bash', arguments: { command: 'ls' } }]);
  const e = result(d.id, 1400, 'b', 'ok');
  appendFileSync(file, [c, d, e].map(line).join(''));
  assert.equal(await live(), 'search', 'one call of a step still runs while another is done');
  const f = result(e.id, 1500, 'w', 'ok');
  const g = said(f.id, 1600, [{ type: 'toolCall', id: 'r', name: 'reply', arguments: { text: '찾았어' } }]);
  appendFileSync(file, [f, g].map(line).join(''));
  assert.equal(await live(), null, 'the reply is the answer, not work');
  const opened = async (after) => (await (await handleCompanionRequest(service,
    new Request('http://local/rubato/companion/live', { method: 'POST', body: JSON.stringify({ after }) }))).json()).steps;
  assert.deepEqual((await opened(1000)).map(({ kind, act, label, running }) => [kind, act, label, running]),
    [['file', 'read', 'x', false], ['search', 'search', 'y', false], ['terminal', 'run', 'ls', false]],
    'the opened bubble lists the steps since the person spoke, the reply not among them');
  assert.deepEqual(await opened(1300), [], 'nothing from before the person spoke');
  const h = said(g.id, 1700, [{ type: 'toolCall', id: 'p', name: 'apply_patch', arguments: { input: '*** Begin Patch\n*** Update File: src/a/notes.md\n@@' } }]);
  appendFileSync(file, line(h));
  assert.deepEqual((await opened(1000)).map(({ act, label, running }) => [act, label, running]),
    [['read', 'x', false], ['search', 'y', false], ['run', 'ls', false], ['write', 'notes.md', true]], 'the step running now is marked');
});

test('a step of work reads in a few words of what it is about', () => {
  assert.deepEqual(workStep('bash', { command: 'cd x && rg -n foo', description: '정산 합계 계산' }), { act: 'run', label: '정산 합계 계산' });
  assert.deepEqual(workStep('read', { path: '/Users/me/notes/intent.md' }), { act: 'read', label: 'intent.md' });
  assert.deepEqual(workStep('edit', { path: 'a/b.ts' }), { act: 'write', label: 'b.ts' });
  assert.deepEqual(workStep('web_fetch', { url: 'https://news.example.com/a?b=1' }), { act: 'search', label: 'news.example.com' });
  assert.deepEqual(workStep('memory_search', { query: '정산 메일' }), { act: 'search', label: '정산 메일' });
  assert.deepEqual(workStep('session_create', { title: '리포트 정리' }), { act: 'other', label: '리포트 정리' });
  assert.deepEqual(workStep('todo', {}), { act: 'other', label: 'todo' });
  assert.equal(workStep('reply', { text: 'hi' }), null);
  assert.equal(workStep('bash', { command: 'x'.repeat(200) }).label.length, 61);
});

test('the inventory shares room launches including forks, unchanged revisions and rewinds', async (t) => {
  const dir = sessionDir(t);
  const env = { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'home'), RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent') };
  const file = path.join(dir, 'agent', 'sessions', 'session_S1.jsonl');
  writeState({ sessionId: 'S1' }, env);
  const service = createCompanionService({ env });
  const call = said(null, 100, [{ type: 'toolCall', id: 'fork', name: 'session_fork', arguments: {} }]);
  const fork = result(call.id, 200, 'fork', 'Forked into "Fork of it" (S3) with 4 messages.');
  writeFileSync(file, line(call) + line(fork));
  assert.deepEqual(await service.launchedSessions(), ['S3']);
  assert.deepEqual(await service.launchedSessions(), ['S3']);
  appendFileSync(file, line(entry(call.id, { type: 'custom', customType: 'rewind' })));
  assert.deepEqual(await service.launchedSessions(), []);
});

test('versioned room views skip unchanged history, keep work attribution outside the window, and invalidate on rewind', async (t) => {
  const dir = sessionDir(t);
  const env = { HOME: dir, RUBATO_COMPANION_HOME: path.join(dir, 'home'), RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent') };
  const file = path.join(dir, 'agent', 'sessions', 'session_S1.jsonl');
  writeState({ sessionId: 'S1' }, env);
  const service = createCompanionService({ env, defaultsDir });
  const ask = async (body) => (await handleCompanionRequest(service, new Request('http://local/rubato/companion/inner', {
    method: 'POST', body: JSON.stringify({ boundaries: [], versioned: true, ...body }),
  }))).json();
  const a = said(null, 100, [{ type: 'toolCall', id: 'old', name: 'session_create', arguments: {} }]);
  const b = result(a.id, 200, 'old', 'Created "Earlier" (Earlier)');
  const c = said(b.id, 300, [{ type: 'toolCall', id: 'new', name: 'session_create', arguments: {} }]);
  writeFileSync(file, [a, b, c].map(line).join(''));
  const args = { after: 250, view: 'launches' };
  const [first, concurrent] = await Promise.all([ask(args), ask(args)]);
  assert.deepEqual(concurrent, first);
  assert.deepEqual(first.launches, [], 'an unconfirmed launch call does not appear as a card yet');
  assert.deepEqual(first.workSessionIds, ['Earlier']);
  assert.deepEqual(await ask({ ...args, revision: first.revision }), { revision: first.revision, unchanged: true });
  assert.deepEqual((await ask({ ...args, after: 0, revision: first.revision })).launches.map(({ id }) => id), ['old']);
  const summary = await ask({ boundaries: [150, 300] });
  assert.deepEqual(summary.spans.map((span) => span.launches.length), [1, 0, 0]);
  assert.deepEqual(await ask({ boundaries: [150, 300], revision: summary.revision }), { revision: summary.revision, unchanged: true });
  const d = result(c.id, 400, 'new', 'Created "Current" (Current)');
  appendFileSync(file, line(d));
  const updated = await ask({ ...args, revision: first.revision });
  assert.deepEqual(updated.workSessionIds, ['Earlier', 'Current']);
  assert.equal(updated.launches[0].done, 400);
  assert.equal(updated.launches[0].sessionId, 'Current');
  const rewind = entry(c.id, { type: 'custom', customType: 'rewind' });
  appendFileSync(file, line(rewind));
  const rewound = await ask({ ...args, revision: updated.revision });
  assert.deepEqual(rewound.workSessionIds, ['Earlier']);
  assert.deepEqual(rewound.launches, [], 'an abandoned result must not stick to a surviving call');
  const replaced = said(null, 310, [{ type: 'toolCall', id: 'one', name: 'session_create', arguments: {} }]);
  const replacedResult = result(replaced.id, 320, 'one', 'Created "One" (One)');
  writeFileSync(file, line(replaced) + line(replacedResult));
  assert.deepEqual((await ask({ ...args, revision: rewound.revision })).launches.map(({ id }) => id), ['one']);
});

test('a tool reads as the kind of work it does; an old call left without a result is over', () => {
  assert.deepEqual(['bash', 'read', 'edit', 'notes_append_to_file', 'segno_record', 'web_fetch', 'memory_search', 'session_create', 'reply', 'say', 'call_say'].map(workKind),
    ['terminal', 'file', 'file', 'file', 'file', 'search', 'search', 'other', null, null, null]);
  const call = (name, done) => ({ kind: 'tool', name, at: 1, ...(done ? { done } : {}) });
  assert.equal(liveWork([call('bash'), { kind: 'thinking', at: 2 }, call('read', 3)]), null);
  assert.equal(liveWork([{ kind: 'text', at: 1 }]), null);
});

test('createSessionReader merges live sidecar thoughts and running tools and drops them when removed', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-inner-live-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, '2026-11-29_segno.jsonl');
  writeFileSync(file, `${JSON.stringify({ id: 'u1', parentId: null, type: 'message', timestamp: 1000, message: { role: 'user', content: 'hi', timestamp: 1000 } })}\n`);
  const reader = createSessionReader(file);
  const before = await reader.snapshot();
  assert.deepEqual(before.items, []);

  const liveFile = `${file}.live.json`;
  writeFileSync(liveFile, JSON.stringify({
    updatedAt: Date.now(),
    entries: [{
      type: 'message',
      timestamp: 2000,
      message: {
        role: 'assistant',
        timestamp: 2000,
        content: [
          { type: 'thinking', thinking: 'searching memory' },
          { type: 'toolCall', id: 'agy-1', name: 'msearch', arguments: { query: 'hello' } },
        ],
      },
    }],
  }));
  const mid = await reader.snapshot();
  assert.notEqual(mid.revision, before.revision);
  assert.equal(mid.items.length, 2);
  assert.equal(mid.items[0].kind, 'thinking');
  assert.equal(mid.items[1].kind, 'tool');
  assert.equal(liveWork(mid.items), 'search');
  assert.deepEqual(liveSteps(mid.items).map(({ act, label, running }) => [act, label, running]), [['search', 'hello', true]]);

  rmSync(liveFile);
  const after = await reader.snapshot();
  assert.notEqual(after.revision, mid.revision);
  assert.deepEqual(after.items, []);
});

test('AGY MCP prefixes and structured summaries work cleanly in companion bubble steps and tool rows', () => {
  assert.equal(workKind('mcp_rubato-tools_eval'), 'terminal');
  assert.equal(workKind('mcp_rubato-tools_read'), 'file');
  assert.equal(workKind('mcp_rubato-tools_apply_patch'), 'file');
  assert.equal(workKind('mcp_rubato-tools_memory_search'), 'search');
  assert.equal(workKind('mcp_rubato_companion_reply'), null);

  assert.deepEqual(
    workStep('mcp_rubato-tools_eval', { code: 'const x = 1;', summary: '어댑터 구조 확인' }),
    { act: 'run', label: '어댑터 구조 확인' },
  );
  assert.equal(
    toolSummary('mcp_rubato-tools_eval', { code: 'const x = 1;', summary: '어댑터 구조 확인' }),
    '어댑터 구조 확인',
  );
  assert.equal(
    toolSummary('apply_patch', { input: '*** Begin Patch\n*** Update File: src/a.ts\n*** Add File: src/b.ts\n*** End Patch' }),
    'a.ts +1',
  );
  assert.equal(
    toolSummary('todo', { op: 'done', task: '컴패니언 도구 폴리싱' }),
    '완료 · 컴패니언 도구 폴리싱',
  );
});

test('a turn Antigravity writes as one message splits at a message the person steered in: later work lands after it', async (t) => {
  const dir = sessionDir(t);
  const file = path.join(dir, 'agent', 'sessions', '2026-10-31T00-00-00-000Z_S9.jsonl');
  // companion-agy.mjs writes the whole turn at its end, stamped with when it began; each part keeps its own time.
  const a = person(null, '근황 정리해줘', 1000);
  const steer = person(a.id, '리드 띄워도 되고', 5000);
  const b = said(steer.id, 1100, [
    { type: 'thinking', thinking: '현황부터 보자.', timestamp: 1200 },
    { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'memory/status.md' }, timestamp: 1300 },
    { type: 'thinking', thinking: '리드를 띄우자.', timestamp: 5200 },
    { type: 'toolCall', id: 'c2', name: 'bash', arguments: { command: 'ls' }, timestamp: 5300 },
  ]);
  const c = result(b.id, 1400, 'c1', '# 현황');
  const d = result(c.id, 5400, 'c2', 'ok');
  writeFileSync(file, [a, steer, b, c, d].map(line).join(''));
  const items = await createSessionReader(file).items();
  const [, before, after] = splitSpans(items, [1000, 5000]).map(spanSummary);
  assert.deepEqual([before.thinking, before.tools], [1, 1]);
  assert.deepEqual([after.thinking, after.tools, after.from], [1, 1, 5200]);
  assert.deepEqual(liveSteps(items, 5000).map((step) => step.label), ['ls']);
});

test('createSessionReader deduplicates committed native assistant blocks and joins in-flight live toolResults onto committed tools', async (t) => {
  const dir = sessionDir(t);
  const sessionId = 'S10';
  const file = path.join(dir, 'agent', 'sessions', `2026-12-25T00-00-00-000Z_${sessionId}.jsonl`);
  const liveFile = `${file}.live.json`;
  const now = Date.now();
  const u1 = person(null, 'check files and run tests', now - 4000);
  const a1 = said(u1.id, now - 3000, [
    { type: 'thinking', thinking: 'Checking config and running tests' },
    { type: 'toolCall', id: 'tc-1', name: 'read', arguments: { path: 'src/config.mjs' } },
    { type: 'toolCall', id: 'tc-2', name: 'bash', arguments: { command: 'npm test', description: 'Run unit tests' } },
  ]);
  writeFileSync(file, [u1, a1].map(line).join(''));

  // Race window: assistant message already committed to .jsonl while Stage-1 thinking sidecar is still on disk.
  writeFileSync(liveFile, JSON.stringify({
    updatedAt: now,
    branchLeafId: u1.id,
    entries: [{
      id: 'live-abcd1234-a',
      type: 'message',
      timestamp: now - 3000,
      message: {
        role: 'assistant',
        timestamp: now - 3000,
        content: [{ type: 'thinking', thinking: 'Checking config and running tests' }],
      },
    }],
  }));
  const inner = createInnerReader({ env: { RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent') } });
  const raceLive = await inner.live(sessionId, now - 4000);
  assert.equal(raceLive.work, 'terminal', 'committed assistant thinking in stale .live.json must not hide running committed tools');
  assert.deepEqual(
    raceLive.steps.map(({ label, running }) => [label, running]),
    [['config.mjs', true], ['Run unit tests', true]],
  );

  // Parallel execution: tc-1 finishes in .live.json while tc-2 is still running (neither toolResult is in .jsonl yet).
  writeFileSync(liveFile, JSON.stringify({
    updatedAt: now + 100,
    branchLeafId: a1.id,
    entries: [
      {
        id: 'live-abcd1234-a',
        type: 'message',
        timestamp: now - 3000,
        message: {
          role: 'assistant',
          timestamp: now - 3000,
          content: [
            { type: 'thinking', thinking: 'Checking config and running tests' },
            { type: 'toolCall', id: 'tc-1', name: 'read', arguments: { path: 'src/config.mjs' } },
            { type: 'toolCall', id: 'tc-2', name: 'bash', arguments: { command: 'npm test', description: 'Run unit tests' } },
          ],
        },
      },
      {
        id: 'live-abcd1234-t0',
        type: 'message',
        timestamp: now - 2500,
        message: {
          role: 'toolResult',
          toolCallId: 'tc-1',
          toolName: 'read',
          content: [{ type: 'text', text: 'export default {};' }],
          isError: false,
          timestamp: now - 2500,
        },
      },
    ],
  }));
  const midLive = await inner.live(sessionId, now - 4000);
  assert.equal(midLive.work, 'terminal');
  assert.deepEqual(
    midLive.steps.map(({ kind, act, label, running }) => ({ kind, act, label, running })),
    [
      { kind: 'file', act: 'read', label: 'config.mjs', running: false },
      { kind: 'terminal', act: 'run', label: 'Run unit tests', running: true },
    ],
  );

  // Stale sidecar from a rewound branch (branchLeafId not on active branch) is ignored.
  writeFileSync(liveFile, JSON.stringify({
    updatedAt: now + 200,
    branchLeafId: 'rewound-old-leaf',
    entries: [{
      id: 'live-old-a',
      type: 'message',
      timestamp: now - 1000,
      message: {
        role: 'assistant',
        timestamp: now - 1000,
        content: [{ type: 'toolCall', id: 'tc-ghost', name: 'web_search', arguments: { query: 'ghost' } }],
      },
    }],
  }));
  const afterRewind = await inner.live(sessionId, now - 4000);
  assert.equal(afterRewind.steps.some((step) => step.label === 'ghost'), false);
});

test('live updates reuse completed history without changing committed or previously returned results', async (t) => {
  const file = path.join(sessionDir(t), 'agent', 'sessions', 'x_room.jsonl');
  const call = (id) => ({ type: 'toolCall', id, name: 'read', arguments: { path: id } });
  const one = said(null, 1000, [call('first')]);
  const finished = result(one.id, 1100, 'first', 'done');
  const two = said(finished.id, 2000, [call('second')]);
  writeFileSync(file, [one, finished, two].map(line).join(''));
  const reader = createSessionReader(file);
  const base = await reader.items();

  const live = (body) => writeFileSync(`${file}.live.json`, JSON.stringify({
    branchLeafId: two.id, entries: [result(two.id, 2100, 'second', body)],
  }));
  live('provisional');
  const during = await reader.items();
  live('updated provisional');
  const updated = await reader.items();
  assert.strictEqual(during[0], base[0], 'a live revision must not rejoin old completed tools');
  assert.strictEqual(updated[0], base[0]);
  assert.equal(base[1].done, undefined);
  assert.equal(during[1].output, 'provisional');
  assert.equal(updated[1].output, 'updated provisional');

  rmSync(`${file}.live.json`);
  assert.equal((await reader.items())[1].done, undefined);
  appendFileSync(file, line(result(two.id, 2200, 'second', 'committed')));
  assert.equal((await reader.items())[1].output, 'committed');
});

test('live steps stop at four matches and only mark the trailing tool group as running', () => {
  const tool = at => ({ kind: 'tool', name: 'bash', step: { label: String(at) }, at });
  const items = [null, tool(1), tool(2), { kind: 'text' }, tool(3), { ...tool(4), done: true }];
  Object.defineProperty(items, '0', { get() { assert.fail('visited older history'); } });
  assert.deepEqual(liveSteps(items).map(({ at, running }) => [at, running]), [[1, false], [2, false], [3, true], [4, false]]);
  assert.deepEqual(liveSteps(items, 2, 2).map(item => item.at), [3, 4]);
});

test('span revisions include both boundaries and invalidate when a tool completes in place', async t => {
  const dir = sessionDir(t);
  const env = { HOME: dir, RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent') };
  const file = path.join(dir, 'agent', 'sessions', 'session_S1.jsonl');
  const row = said(null, 100, [{ type: 'toolCall', id: 'old', name: 'bash', arguments: {} }]);
  writeFileSync(file, line(row));
  const reader = createInnerReader({ env });
  const { items, revision } = await reader.versionedSpan('S1', 0, 100);
  assert.equal(items.length, 1);
  assert.deepEqual(items, await reader.span('S1', 0, 100));
  assert.deepEqual(await reader.versionedSpan('S1', 0, 100, revision), { unchanged: true, revision });
  assert.deepEqual((await reader.versionedSpan('S1', 100, 100, revision)).items, []);
  assert.deepEqual((await reader.versionedSpan('S1', 0, 99, revision)).items, []);
  appendFileSync(file, line(result(row.id, 200, 'old', 'done')));
  const next = await reader.versionedSpan('S1', 0, 100, revision);
  assert.notEqual(next.revision, revision);
  assert.notDeepEqual(next.items, items);
});
