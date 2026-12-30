import assert from 'node:assert/strict';
import test from 'node:test';
import { createCompanionHomeFactories } from '../../pi-runtime/features/companion-home/index.mjs';
import { DISPATCH_BLOCK, MODEL_GUIDE_REFRESH_BLOCK, PRESCRIPTION_BLOCK, PRESCRIPTIVE_LONG_BRIEF, SEND_DISPATCH_BLOCK, SHORT_SEND, installDispatchReminder, isWarmCache, prescriptiveBriefSignal } from '../../pi-runtime/features/companion-home/dispatch-reminder.mjs';
import { createSessionTools } from '../../pi-runtime/features/session-link/tools.mjs';

const DISPATCHING = '/Users/x/.agents/skills/dispatching/SKILL.md';
const MODEL_GUIDE = '/Users/x/.agents/skills/model-guide/SKILL.md';

/** The check as the runtime installs it: Pi's call and result events. Returns the block reason, or undefined when the call goes through. */
function session({ branch = [] } = {}) {
  const handlers = {};
  installDispatchReminder({ on: (name, handler) => (handlers[name] ??= []).push(handler) });
  let id = 0;
  const ctx = { sessionManager: { getBranch: () => branch } };
  const emit = async (name, event) => {
    for (const handler of handlers[name] ?? []) {
      const res = await handler(event, ctx);
      if (res) return res;
    }
    return undefined;
  };
  return {
    branch,
    agentStart: () => { void emit('agent_start', {}); },
    emit,
    async call(toolName, input, { isError = false } = {}) {
      const event = { toolCallId: `c${++id}`, toolName, input };
      const verdict = await emit('tool_call', event);
      if (verdict?.block) return verdict.reason;
      await emit('tool_result', { ...event, content: [{ type: 'text', text: 'ok' }], isError });
      return undefined;
    },
  };
}
const long = 'x'.repeat(SHORT_SEND);
const send = (text = long) => ['session_send', { sessionId: 's', text }];

test('without the required skills read, session_create needs dispatching + model-guide while brief-sized session_send needs only dispatching', async () => {
  const run = session();
  assert.equal(await run.call('session_create', { text: 'a' }), DISPATCH_BLOCK);
  assert.equal(await run.call(...send()), SEND_DISPATCH_BLOCK);
  assert.equal(DISPATCH_BLOCK.includes('\n'), false);
  assert.equal(SEND_DISPATCH_BLOCK.includes('\n'), false);
  assert.match(DISPATCH_BLOCK, /skill\(dispatching\).*skill\(model-guide\)/);
  assert.match(SEND_DISPATCH_BLOCK, /skill\(dispatching\)/);
  assert.doesNotMatch(SEND_DISPATCH_BLOCK, /model-guide/);
});

test('dispatching alone unblocks brief-sized session_send; session_create also requires model-guide', async () => {
  const run = session();
  assert.equal(await run.call('read', { path: DISPATCHING }), undefined);
  assert.equal(await run.call(...send()), undefined, 'session_send cannot choose a model and must not block on model-guide');
  assert.equal(await run.call('session_create', { text: long }), DISPATCH_BLOCK, 'session_create still needs model-guide');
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
function sessionWithPanel(panel, { cwd = '/Users/x/.rubato/companion', now = Date.parse('2026-12-06T12:00:00Z'), sessions = [], sessionLink } = {}) {
  const handlers = {};
  const link = sessionLink ?? { list: async () => ({ sessions }) };
  installDispatchReminder(
    { on: (name, handler) => (handlers[name] ??= []).push(handler) },
    { readPanel: () => panel, sessionLink: link, now: () => now },
  );
  let id = 0;
  const ctx = { cwd, sessionManager: { getBranch: () => [] } };
  const emit = async (name, event) => {
    for (const handler of handlers[name] ?? []) {
      const res = await handler(event, ctx);
      if (res) return res;
    }
    return undefined;
  };
  return {
    async call(toolName, input) {
      const event = { toolCallId: `c${++id}`, toolName, input };
      const verdict = await emit('tool_call', event);
      if (verdict?.block) return verdict.reason;
      await emit('tool_result', { ...event, content: [{ type: 'text', text: 'ok' }], isError: false });
      return undefined;
    },
    emit,
  };
}
const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const NOW = Date.parse('2026-12-06T12:00:00Z');
const panel = {
  leads: [{ sessionId: 'L-run', title: 'Portal CMS 연동 오픈', cwd: '/repo/demo-site', state: 'running', since: NOW - 3 * HOUR }],
  finished: [
    { sessionId: 'L-audit', title: 'Portal CMS 요율 대조', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - HOUR },
    { sessionId: 'L-cold-big', title: '식은 대형 리드', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - 2 * HOUR },
    { sessionId: 'L-cold-small', title: '식은 소형 리드', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - 2 * HOUR },
    { sessionId: 'L-unknown-big', title: '미상 대형 리드', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - 2 * HOUR },
    { sessionId: 'L-expired', title: '방금 만료된 리드', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - HOUR },
    { sessionId: 'L-old', title: '지난주 일', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - 72 * HOUR },
    { sessionId: 'L-other', title: '다른 폴더', cwd: '/repo/sampleapp', outcome: 'completed', at: NOW - HOUR },
  ],
};
const sessionCacheRows = [
  { sessionId: 'L-audit', status: 'idle', cache: { state: 'warm', expiresAt: NOW + 25 * MIN, minutesLeft: 25 }, contextTokens: 140_000 },
  { sessionId: 'L-cold-big', status: 'stored', cache: { state: 'cold' }, contextTokens: 150_000 },
  { sessionId: 'L-cold-small', status: 'stored', cache: { state: 'cold' }, contextTokens: 30_000 },
  { sessionId: 'L-unknown-big', status: 'stored', cache: { state: 'unknown' }, contextTokens: 120_000 },
  { sessionId: 'L-expired', status: 'idle', cache: { state: 'warm', expiresAt: NOW - 1000, minutesLeft: 0 }, contextTokens: 50_000 },
  { sessionId: 'L-old', status: 'stored', cache: { state: 'warm', expiresAt: NOW + 10 * MIN, minutesLeft: 10 }, contextTokens: 20_000 },
  { sessionId: 'L-other', status: 'idle', cache: { state: 'warm', expiresAt: NOW + 10 * MIN, minutesLeft: 10 }, contextTokens: 20_000 },
];
async function readBoth(run) {
  await run.call('read', { path: DISPATCHING });
  await run.call('read', { path: MODEL_GUIDE });
}

test('a new lead in a folder where Segno already has active or warm leads is stopped once; cold, unknown, expired and old leads are excluded', async () => {
  const run = sessionWithPanel(panel, { now: NOW, sessions: sessionCacheRows });
  await readBoth(run);
  const reason = await run.call('session_create', { cwd: '/repo/demo-site', text: long });
  assert.match(reason, /^이 폴더엔 내가 맡긴 리드가 이미 있어:\n· Portal CMS 연동 오픈 \(작업 중, L-run\)\n· Portal CMS 요율 대조 \(끝남 .*캐시 25m, L-audit\)/);
  assert.match(reason, /session_send로 그 리드에 보내/);
  assert.match(reason, /fresh: true/);
  assert.doesNotMatch(reason, /L-cold-big|L-cold-small|L-unknown-big|L-expired|L-old|L-other/,
    'cold, unknown-cache, expired, older-than-window and other-folder leads are excluded');
  assert.equal(await run.call('session_create', { cwd: '/repo/demo-site', text: long }), undefined, 'the next try in that folder goes through');
});

test('a folder with only cold or unknown-cache finished leads is never blocked on the first call', async () => {
  const coldOnlyPanel = {
    leads: [],
    finished: [
      { sessionId: 'L-cold-big', title: '식은 대형 리드', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - 2 * HOUR },
      { sessionId: 'L-cold-small', title: '식은 소형 리드', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - 2 * HOUR },
      { sessionId: 'L-unknown-big', title: '미상 대형 리드', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - 2 * HOUR },
    ],
  };
  const run = sessionWithPanel(coldOnlyPanel, { now: NOW, sessions: sessionCacheRows });
  await readBoth(run);
  assert.equal(await run.call('session_create', { cwd: '/repo/demo-site', text: long }), undefined);
});

test('a finished lead that became active again in session_list is treated as running and blocks once', async () => {
  const reopenedPanel = {
    leads: [],
    finished: [{ sessionId: 'L-woke', title: '다시 깨어난 리드', cwd: '/repo/demo-site', outcome: 'completed', at: NOW - HOUR }],
  };
  const run = sessionWithPanel(reopenedPanel, {
    now: NOW,
    sessions: [{ sessionId: 'L-woke', status: 'running', cache: { state: 'cold' }, contextTokens: 150_000 }],
  });
  await readBoth(run);
  const reason = await run.call('session_create', { cwd: '/repo/demo-site', text: long });
  assert.match(reason, /다시 깨어난 리드 \(작업 중, L-woke\)/);
});

test('fresh: true skips the duplicate-lead pause from the first call, while still requiring skill reads and preserving the guard for later non-fresh calls', async () => {
  const run = sessionWithPanel(panel, { now: NOW, sessions: sessionCacheRows });
  assert.equal(await run.call('session_create', { cwd: '/repo/demo-site', text: long, fresh: true }), DISPATCH_BLOCK,
    'fresh: true never skips skill reads');
  await readBoth(run);
  assert.equal(await run.call('session_create', { cwd: '/repo/demo-site', text: long, fresh: true }), undefined,
    'fresh: true goes through immediately even with active and warm leads in that folder');
  const reason = await run.call('session_create', { cwd: '/repo/demo-site', text: long });
  assert.match(reason, /L-run/, 'a later non-fresh call still sees the active/warm leads once');
  assert.match(reason, /L-audit/);
  assert.equal(await run.call('session_create', { cwd: '/repo/demo-site', text: long, fresh: false }), undefined,
    'after the folder was shown once, the retry passes');
});

test('sessionLink.list failures degrade safely to active panel leads only and empty finished skips list()', async () => {
  let listCalls = 0;
  const failingRun = sessionWithPanel(panel, {
    now: NOW,
    sessionLink: { list: async () => { listCalls += 1; throw new Error('engine busy'); } },
  });
  await readBoth(failingRun);
  const reason = await failingRun.call('session_create', { cwd: '/repo/demo-site', text: long });
  assert.equal(listCalls, 1);
  assert.match(reason, /L-run/);
  assert.doesNotMatch(reason, /L-audit/, 'when cache cannot be confirmed warm, finished leads are not listed');

  let emptyCalls = 0;
  const noFinishedRun = sessionWithPanel({ leads: panel.leads, finished: [] }, {
    now: NOW,
    sessionLink: { list: async () => { emptyCalls += 1; return { sessions: [] }; } },
  });
  await readBoth(noFinishedRun);
  assert.match(await noFinishedRun.call('session_create', { cwd: '/repo/demo-site', text: long }), /L-run/);
  assert.equal(emptyCalls, 0, 'no session_list lookup when there are no recent finished leads in that folder');
});

test('isWarmCache matches warm unexpired cache states only', () => {
  assert.equal(isWarmCache({ state: 'warm', expiresAt: NOW + 1000 }, NOW), true);
  assert.equal(isWarmCache({ state: 'warm' }, NOW), true);
  assert.equal(isWarmCache({ state: 'warm', expiresAt: NOW }, NOW), false);
  assert.equal(isWarmCache({ state: 'cold' }, NOW), false);
  assert.equal(isWarmCache({ state: 'unknown' }, NOW), false);
  assert.equal(isWarmCache(null, NOW), false);
});

test('the holder check comes after the reads, only for session_create, and never for a folder with no leads', async () => {
  const run = sessionWithPanel(panel, { now: NOW, sessions: sessionCacheRows });
  assert.equal(await run.call('session_create', { cwd: '/repo/demo-site', text: long }), DISPATCH_BLOCK, 'reads first');
  await readBoth(run);
  assert.equal(await run.call(...send()), undefined, 'a brief to an existing lead is the wanted path');
  assert.equal(await run.call('session_create', { cwd: '/repo/empty', text: long }), undefined);
  assert.equal(await run.call('session_create', { cwd: 'demo-site', text: long }), undefined, 'relative to the companion home, not the repo');
});

test('editing agent-allocation.json mid-window requires re-reading only model-guide before companion session_create', async (t) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'rubato-dispatch-refresh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, 'agent-allocation.json');
  const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: configPath };

  const handlers = {};
  installDispatchReminder({ on: (name, handler) => (handlers[name] ??= []).push(handler) }, {
    env,
    readPanel: () => ({ leads: [], finished: [] }),
  });
  const call = (toolName, input, id = 'c1') => handlers.tool_call.map((h) => h({ toolName, input, toolCallId: id }, {})).find(Boolean)?.reason;
  const done = (id = 'c1') => handlers.tool_result.forEach((h) => h({ toolCallId: id, isError: false }));

  // Read both skills once.
  call('read', { path: '~/.agents/skills/dispatching/SKILL.md' }, 'r1'); done('r1');
  call('read', { path: '~/.agents/skills/model-guide/SKILL.md' }, 'r2'); done('r2');
  assert.equal(call('session_create', { cwd: '/repo/empty', text: long }, 's1'), undefined);

  // Edit allocation config mid-window -> blocked with MODEL_GUIDE_REFRESH_BLOCK.
  writeFileSync(configPath, JSON.stringify({ version: 1, seats: {}, rules: [{ kind: 'note', text: 'Updated mid-window.' }] }));
  assert.equal(call('session_create', { cwd: '/repo/empty', text: long }, 's2'), MODEL_GUIDE_REFRESH_BLOCK);
  // session_send never selects a model and must not be blocked by stale model-guide.
  assert.equal(call('session_send', { sessionId: 's', text: long }, 's2-send'), undefined);

  // Re-read ONLY model-guide -> unblocks without re-reading dispatching.
  call('read', { path: '~/.agents/skills/model-guide/SKILL.md' }, 'r3'); done('r3');
  assert.equal(call('session_create', { cwd: '/repo/empty', text: long }, 's3'), undefined);
});

test('a relative folder resolves against the session folder, and a new context window shows the leads again', async () => {
  const run = sessionWithPanel(panel, { cwd: '/repo', now: NOW, sessions: sessionCacheRows });
  await readBoth(run);
  assert.match(await run.call('session_create', { cwd: 'demo-site', text: long }), /L-audit/);
  assert.equal(await run.call('session_create', { cwd: 'demo-site', text: long }), undefined);
  await run.emit('session_compact', {});
  await readBoth(run);
  assert.match(await run.call('session_create', { cwd: '/repo/demo-site', text: long }), /L-run/);
});

test('a single multi-line or chained bash read of both dispatching and model-guide unblocks session_create and injects live allocation', async (t) => {
  const { mkdtempSync, rmSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { installModelGuideRuntime } = await import('../../pi-runtime/features/session-link/model-guide-runtime.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'rubato-multi-skill-bash-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configPath = join(dir, 'agent-allocation.json');
  const env = { HOME: dir, RUBATO_AGENT_ALLOCATION_CONFIG: configPath };
  const rawGuide = readFileSync(new URL('../../skills/model-guide/SKILL.md', import.meta.url), 'utf8');

  const buildCombo = () => {
    const handlers = {};
    const pi = { on: (name, handler) => (handlers[name] ??= []).push(handler), registerTool() {} };
    installModelGuideRuntime(pi, { env, configPath, companion: true });
    installDispatchReminder(pi, { env, readPanel: () => ({ leads: [], finished: [] }) });
    const ctx = { sessionManager: { getBranch: () => [] } };
    for (const h of handlers.agent_start ?? []) h({}, ctx);
    let seq = 0;
    const runCall = async (toolName, input, text = 'ok') => {
      const id = `c${++seq}`;
      for (const h of handlers.tool_call ?? []) {
        const verdict = await h({ toolCallId: id, toolName, input }, ctx);
        if (verdict?.block) return { blocked: verdict.reason };
      }
      let details = {};
      let content = [{ type: 'text', text }];
      for (const h of handlers.tool_result ?? []) {
        const patch = h({ toolCallId: id, toolName, input, isError: false, content, details }, ctx);
        if (patch?.content) content = patch.content;
        if (patch?.details) details = { ...details, ...patch.details };
      }
      return { blocked: undefined, content, details };
    };
    return { runCall };
  };

  // Exact multiline pattern Segno ran: cat dispatching \n echo ... \n cat model-guide
  const multiline = buildCombo();
  const res1 = await multiline.runCall(
    'bash',
    { command: `cat ${DISPATCHING}\necho "=== MODEL GUIDE ==="\ncat ${MODEL_GUIDE}` },
    `dispatching text\n=== MODEL GUIDE ===\n${rawGuide}`,
  );
  assert.ok(res1.details.modelGuideAllocationStamp, 'model-guide allocation stamp must be recorded');
  assert.equal((await multiline.runCall('session_create', { cwd: '/repo/empty', text: long })).blocked, undefined);

  // Chained && pattern with truncated output still appends live allocation and unblocks.
  const chained = buildCombo();
  const res2 = await chained.runCall(
    'bash',
    { command: `cat ${DISPATCHING} && cat ${MODEL_GUIDE}` },
    'short truncated output without markers',
  );
  assert.ok(res2.details.modelGuideAllocationStamp);
  assert.ok(res2.content.length >= 2, 'live allocation appended when bash output lacked markers');
  assert.equal((await chained.runCall('session_create', { cwd: '/repo/empty', text: long })).blocked, undefined);

  // Non-reader echo after a benign cat must NOT count as reading the skill.
  const fake = buildCombo();
  await fake.runCall('bash', { command: `cat /tmp/other.txt\necho ${DISPATCHING}\necho ${MODEL_GUIDE}` }, 'fake');
  assert.equal((await fake.runCall('session_create', { cwd: '/repo/empty', text: long })).blocked, DISPATCH_BLOCK);
});

test('peer_delegate requires dispatching + model-guide; brief-sized peer_thread_send requires dispatching', async () => {
  const run = session();
  assert.equal(await run.call('peer_delegate', { environmentId: 'e1', projectId: 'p1', task: long }), DISPATCH_BLOCK);
  assert.equal(await run.call('peer_thread_send', { environmentId: 'e1', remoteThreadId: 't1', message: long }), SEND_DISPATCH_BLOCK);
  assert.equal(await run.call('peer_thread_send', { environmentId: 'e1', remoteThreadId: 't1', message: 'short ok' }), undefined);

  await run.call('read', { path: DISPATCHING });
  assert.equal(await run.call('peer_thread_send', { environmentId: 'e1', remoteThreadId: 't1', message: long }), undefined);
  assert.equal(await run.call('peer_delegate', { environmentId: 'e1', projectId: 'p1', task: long }), DISPATCH_BLOCK);

  await run.call('read', { path: MODEL_GUIDE });
  assert.equal(await run.call('peer_delegate', { environmentId: 'e1', projectId: 'p1', task: long }), undefined);
});

test('prescriptive briefs trigger a 1-time soft stop per turn and pass on retry or revision', async () => {
  const run = session();
  await run.call('read', { path: DISPATCHING });
  await run.call('read', { path: MODEL_GUIDE });

  const lineRefBrief = `${long} Fix txgame-be/src/slot-suite/public.ts:79-87 by appending a version query.`;
  assert.equal(prescriptiveBriefSignal(lineRefBrief), 'line-ref');
  assert.equal(await run.call('session_create', { cwd: '/repo/a', text: lineRefBrief }), PRESCRIPTION_BLOCK);
  // Retrying the same target in the same turn passes (soft stop, not permanent block).
  assert.equal(await run.call('session_create', { cwd: '/repo/a', text: lineRefBrief }), undefined);

  // New turn resets the soft stop.
  run.agentStart();
  const lRangeBrief = `${long} Remove OfflineServer at L2977~L3012 and patch the loader.`;
  assert.equal(prescriptiveBriefSignal(lRangeBrief), 'line-ref');
  assert.equal(await run.call('peer_delegate', { environmentId: 'e1', projectId: 'p1', task: lRangeBrief }), PRESCRIPTION_BLOCK);
  // Revising to a clean goal/boundary brief passes immediately.
  assert.equal(await run.call('peer_delegate', { environmentId: 'e1', projectId: 'p1', task: `${long} Goal: fix stale thumbnail caching on all three sites.` }), undefined);

  // Long brief packed with 3+ distinct code file paths triggers once; clean long brief passes.
  run.agentStart();
  const cleanLong = 'Goal and verified user constraints only. '.repeat(Math.ceil(PRESCRIPTIVE_LONG_BRIEF / 35));
  assert.equal(prescriptiveBriefSignal(cleanLong), null);
  assert.equal(await run.call('session_send', { sessionId: 's1', text: cleanLong }), undefined);

  const heavyCodeLong = `${cleanLong} Touch src/a.ts, src/b.mjs, and server/c.py directly.`;
  assert.equal(prescriptiveBriefSignal(heavyCodeLong), 'heavy-code-brief');
  assert.equal(await run.call('session_send', { sessionId: 's2', text: heavyCodeLong }), PRESCRIPTION_BLOCK);
  assert.equal(await run.call('session_send', { sessionId: 's2', text: heavyCodeLong }), undefined);
});
