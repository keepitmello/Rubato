import assert from 'node:assert/strict';
import test from 'node:test';
import { createCompanionHomeFactories } from '../../pi-runtime/features/companion-home/index.mjs';
import { DISPATCH_BLOCK, SHORT_SEND, installDispatchReminder } from '../../pi-runtime/features/companion-home/dispatch-reminder.mjs';
import { createSessionTools } from '../../pi-runtime/features/session-link/tools.mjs';

const DISPATCHING = '/Users/x/.agents/skills/dispatching/SKILL.md';
const MODEL_GUIDE = '/Users/x/.agents/skills/model-guide/SKILL.md';

/** The check as the runtime installs it: Pi's call and result events. Returns the block reason, or undefined when the call goes through. */
function session({ branch = [] } = {}) {
  const handlers = {};
  installDispatchReminder({ on: (name, handler) => (handlers[name] ??= []).push(handler) });
  let id = 0;
  const ctx = { sessionManager: { getBranch: () => branch } };
  const emit = (name, event) => (handlers[name] ?? []).map((handler) => handler(event, ctx)).find(Boolean);
  return {
    branch,
    agentStart: () => emit('agent_start', {}),
    emit,
    async call(toolName, input, { isError = false } = {}) {
      const event = { toolCallId: `c${++id}`, toolName, input };
      const verdict = emit('tool_call', event);
      if (verdict?.block) return verdict.reason;
      emit('tool_result', { ...event, content: [{ type: 'text', text: 'ok' }], isError });
      return undefined;
    },
  };
}
const long = 'x'.repeat(SHORT_SEND);
const send = (text = long) => ['session_send', { sessionId: 's', text }];

test('without the two skills read, session_create and a brief-sized session_send are stopped with one line; the call does not run', async () => {
  const run = session();
  assert.equal(await run.call('session_create', { text: 'a' }), DISPATCH_BLOCK);
  assert.equal(await run.call(...send()), DISPATCH_BLOCK);
  assert.equal(DISPATCH_BLOCK.includes('\n'), false);
  assert.match(DISPATCH_BLOCK, /skill\(dispatching\).*skill\(model-guide\)/);
});

test('both skills read this turn: the same calls go through, with nothing added', async () => {
  const run = session();
  assert.equal(await run.call('read', { path: DISPATCHING }), undefined);
  assert.equal(await run.call('session_create', { text: long }), DISPATCH_BLOCK, 'one skill is not enough');
  assert.equal(await run.call('bash', { command: `cat ${MODEL_GUIDE}` }), undefined);
  assert.equal(await run.call('session_create', { text: long }), undefined);
  assert.equal(await run.call(...send()), undefined);
});

test('the only way through is the reading: a repeated call is stopped again, and a failed or merely named read does not count', async () => {
  const run = session();
  assert.equal(await run.call('session_create', { text: long }), DISPATCH_BLOCK);
  assert.equal(await run.call('session_create', { text: long }), DISPATCH_BLOCK);
  assert.equal(await run.call('read', { path: DISPATCHING }, { isError: true }), undefined);
  assert.equal(await run.call('read', { path: MODEL_GUIDE }), undefined);
  assert.equal(await run.call('bash', { command: 'echo dispatching/SKILL.md' }), undefined);
  assert.equal(await run.call('session_create', { text: long }), DISPATCH_BLOCK);
});

test('a short session_send and the other session tools are never stopped', async () => {
  const run = session();
  assert.equal(await run.call(...send(long.slice(1))), undefined);
  assert.equal(await run.call(...send('  ' + long.slice(2) + '  ')), undefined, 'padding does not make it a brief');
  assert.equal(await run.call('session_list', {}), undefined);
  assert.equal(await run.call('session_read', { sessionId: 's' }), undefined);
  assert.equal(await run.call('bash', { command: 'ls' }), undefined);
});

test('reads persist across turns in the same context window and reset on compaction or a new window', async () => {
  const run = session();
  await run.call('read', { path: DISPATCHING });
  await run.call('read', { path: MODEL_GUIDE });
  assert.equal(await run.call('session_create', { text: long }), undefined);
  run.agentStart();
  assert.equal(await run.call('session_create', { text: long }), undefined, 'same window reuses earlier reads');
  assert.equal(await run.call(...send()), undefined, 'brief-sized send also reuses earlier reads');

  // Explicit compaction event resets the window.
  run.emit('session_compact', {});
  assert.equal(await run.call('session_create', { text: long }), DISPATCH_BLOCK, 'compaction requires re-reading');
  await run.call('read', { path: MODEL_GUIDE });
  await run.call('read', { path: DISPATCHING });
  assert.equal(await run.call('session_create', { text: long }), undefined);

  // A new-context / compaction entry on the branch resets even without session_compact.
  run.branch.push({ id: 'cut-1', type: 'compaction', summary: 'new window' });
  assert.equal(await run.call('session_create', { text: long }), DISPATCH_BLOCK, 'new context window requires re-reading');
  await run.call('read', { path: MODEL_GUIDE });
  await run.call('read', { path: DISPATCHING });
  assert.equal(await run.call('session_create', { text: long }), undefined);

  // Session restart or branch tree jump resets as well.
  run.emit('session_tree', {});
  assert.equal(await run.call('session_create', { text: long }), DISPATCH_BLOCK);
});

test('a skill read through its bundle path counts: the agents folder links to it', async () => {
  const run = session();
  await run.call('read', { path: '/Users/x/Github-repos/rubato-lab/rubato/harness/skills/dispatching/SKILL.md' });
  await run.call('read', { path: '/Users/x/Github-repos/rubato-lab/rubato/harness/skills/model-guide/SKILL.md' });
  assert.equal(await run.call('session_create', { text: long }), undefined);
});

/** A tool call and its result as the transcript stores them. */
const recorded = (id, name, args, { isError = false } = {}) => [
  { id: `a-${id}`, type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] } },
  { id: `r-${id}`, type: 'message', message: { role: 'toolResult', toolCallId: id, toolName: name, isError, content: [] } },
];

test('after a restart, reads the transcript shows in this window still count; reads before a cut or failed ones do not', async () => {
  const restarted = session({ branch: [
    ...recorded('old', 'read', { path: DISPATCHING }),
    { id: 'cut', type: 'compaction', summary: 'new window' },
    ...recorded('d', 'read', { path: DISPATCHING }),
    ...recorded('m', 'bash', { command: `cat ${MODEL_GUIDE}` }),
  ] });
  restarted.emit('session_start', {});
  assert.equal(await restarted.call('session_create', { text: long }), undefined);

  const beforeCut = session({ branch: [
    ...recorded('d', 'read', { path: DISPATCHING }),
    ...recorded('m', 'read', { path: MODEL_GUIDE }),
    { id: 'cut', type: 'compaction', summary: 'new window' },
  ] });
  beforeCut.emit('session_start', {});
  assert.equal(await beforeCut.call('session_create', { text: long }), DISPATCH_BLOCK, 'a new window needs its own reads');

  const failed = session({ branch: [
    ...recorded('d', 'read', { path: DISPATCHING }),
    ...recorded('m', 'read', { path: MODEL_GUIDE }, { isError: true }),
  ] });
  failed.emit('session_start', {});
  assert.equal(await failed.call('session_create', { text: long }), DISPATCH_BLOCK, 'a failed read did not open the skill');
});

test('the companion descriptions say it before the call, and a lead or other conversation has none', () => {
  const describe = (companion) => Object.fromEntries(createSessionTools(() => ({}), { companion })
    .filter((tool) => ['session_create', 'session_send'].includes(tool.name)).map((tool) => [tool.name, tool.description]));
  const companion = describe(true);
  const lead = describe(false);
  for (const name of ['session_create', 'session_send']) {
    assert.match(companion[name], /dispatching skill \(~\/\.agents\/skills\/dispatching\/SKILL\.md\)/);
    assert.match(companion[name], /model-guide skill/);
    assert.doesNotMatch(lead[name], /dispatching|model-guide/);
  }
});

test('the check is installed in the companion extension, which only a companion session loads', () => {
  const seen = [];
  const [feature] = createCompanionHomeFactories({ env: {} });
  feature.factory({ registerTool() {}, on: (name) => seen.push(name), sendMessage() {} });
  assert.ok(seen.filter((name) => name === 'tool_call').length >= 3);
});

// Leads already holding work in the folder (intent segno-lead-depth): the panel the control tower writes.
function sessionWithPanel(panel, { cwd = '/Users/x/.rubato/companion', now = Date.parse('2026-12-06T12:00:00Z') } = {}) {
  const handlers = {};
  installDispatchReminder({ on: (name, handler) => (handlers[name] ??= []).push(handler) }, { readPanel: () => panel, now: () => now });
  let id = 0;
  const ctx = { cwd, sessionManager: { getBranch: () => [] } };
  const emit = (name, event) => (handlers[name] ?? []).map((handler) => handler(event, ctx)).find(Boolean);
  return {
    async call(toolName, input) {
      const event = { toolCallId: `c${++id}`, toolName, input };
      const verdict = emit('tool_call', event);
      if (verdict?.block) return verdict.reason;
      emit('tool_result', { ...event, content: [{ type: 'text', text: 'ok' }], isError: false });
      return undefined;
    },
    emit,
  };
}
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-06T12:00:00Z');
const panel = {
  leads: [{ sessionId: 'L-run', title: 'Jeju CMS 연동 오픈', cwd: '/repo/hash-game', state: 'running', since: NOW - 3 * HOUR }],
  finished: [
    { sessionId: 'L-audit', title: 'Jeju CMS 요율 대조', cwd: '/repo/hash-game', outcome: 'completed', at: NOW - HOUR },
    { sessionId: 'L-old', title: '지난주 일', cwd: '/repo/hash-game', outcome: 'completed', at: NOW - 72 * HOUR },
    { sessionId: 'L-other', title: '다른 폴더', cwd: '/repo/vaultone', outcome: 'completed', at: NOW - HOUR },
  ],
};
async function readBoth(run) {
  await run.call('read', { path: DISPATCHING });
  await run.call('read', { path: MODEL_GUIDE });
}

test('a new lead in a folder where Segno already has leads is stopped once with them listed: running first, then finished within 48 hours', async () => {
  const run = sessionWithPanel(panel, { now: NOW });
  await readBoth(run);
  const reason = await run.call('session_create', { cwd: '/repo/hash-game', text: long });
  assert.match(reason, /^이 폴더엔 내가 맡긴 리드가 이미 있어:\n· Jeju CMS 연동 오픈 \(작업 중, L-run\)\n· Jeju CMS 요율 대조 \(끝남 /);
  assert.match(reason, /session_send로 그 리드에 보내/);
  assert.doesNotMatch(reason, /L-old|L-other/, 'older than the window or another folder is not listed');
  assert.equal(await run.call('session_create', { cwd: '/repo/hash-game', text: long }), undefined, 'the next try in that folder goes through');
});

test('the holder check comes after the reads, only for session_create, and never for a folder with no leads', async () => {
  const run = sessionWithPanel(panel, { now: NOW });
  assert.equal(await run.call('session_create', { cwd: '/repo/hash-game', text: long }), DISPATCH_BLOCK, 'reads first');
  await readBoth(run);
  assert.equal(await run.call(...send()), undefined, 'a brief to an existing lead is the wanted path');
  assert.equal(await run.call('session_create', { cwd: '/repo/empty', text: long }), undefined);
  assert.equal(await run.call('session_create', { cwd: 'hash-game', text: long }), undefined, 'relative to the companion home, not the repo');
});

test('a relative folder resolves against the session folder, and a new context window shows the leads again', async () => {
  const run = sessionWithPanel(panel, { cwd: '/repo', now: NOW });
  await readBoth(run);
  assert.match(await run.call('session_create', { cwd: 'hash-game', text: long }), /L-audit/);
  assert.equal(await run.call('session_create', { cwd: 'hash-game', text: long }), undefined);
  run.emit('session_compact', {});
  await readBoth(run);
  assert.match(await run.call('session_create', { cwd: '/repo/hash-game', text: long }), /L-run/);
});
