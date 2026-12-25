import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { createCompanionAgyProvider, openCompanionAgy } from '../src/companion-agy.mjs';
import { scheduledAgy } from '../src/scheduled-agy.mjs';

test('ACP companion and scheduled ACP lead expose full direct tools with deferredInvoker', async () => {
  const seen = {};
  for (const [kind, scheduled] of [['companion', undefined], ['lead', scheduledAgy('agy/main/gemini-4-neon')]]) {
    let finish;
    const done = new Promise(resolve => { finish = resolve; });
    const route = createCompanionAgyProvider({
      companionId: 'segno',
      account: { model: 'gemini-4-neon' },
      scheduled,
      createAssistantMessageEventStream: () => ({ push() {}, end: finish }),
      getCurrentSystemPrompt: () => 'Test',
      markResolved: () => {},
      open: async () => ({
        sessionId: `sid-${kind}`,
        get closed() { return false; },
        close() {},
        steer: () => false,
        prompt: async ({ onUpdate }) => {
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
        },
      }),
    });
    route.config.streamSimple(route.config.models[0], {
      messages: [{ role: 'user', content: 'start' }],
    }, {
      providerExecCwd: '/tmp',
      providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      providerOpenSessionMcp: async (options) => {
        seen[kind] = options;
        return { url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} };
      },
    });
    await done;
    route.close();
  }

  assert.equal(seen.companion.deferredInvoker, true);
  for (const tool of ['session_read', 'session_stop', 'memory_search', 'companion_search', 'browser_agent', 'session_create', 'session_send', 'session_list', 'session_search', 'reply']) {
    assert.equal(seen.companion.alwaysLoad.includes(tool), true, `ACP companion missing ${tool}`);
  }
  assert.equal(seen.companion.alwaysLoad.includes('webfetch'), false, 'ACP companion should keep webfetch deferred');

  assert.equal(seen.lead.deferredInvoker, true);
  for (const tool of ['read', 'edit', 'write', 'apply_patch', 'bash', 'memory_search', 'browser_agent', 'session_list', 'session_search', 'session_read', 'Agent', 'tool_search']) {
    assert.equal(seen.lead.alwaysLoad.includes(tool), true, `ACP lead missing ${tool}`);
  }
  assert.equal(seen.lead.alwaysLoad.includes('webfetch'), false, 'ACP lead should keep webfetch deferred');
});

test('openCompanionAgy steers mid-turn via chained session/prompt and sends session/cancel on abort', async (t) => {
  const cwd = await mkdtemp('/tmp/rb-acp-lead-steer-');
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const peer = path.join(cwd, 'peer.mjs');
  const traceFile = path.join(cwd, 'trace.jsonl');
  await writeFile(peer, `
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const out = data => console.log(JSON.stringify(data));
let firstPromptId = null;
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  appendFileSync(${JSON.stringify(traceFile)}, JSON.stringify(msg) + '\\n');
  if (msg.method === 'initialize') {
    out({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: { sessionCapabilities: { resume: {} } } } });
  } else if (msg.method === 'session/new') {
    out({ jsonrpc: '2.0', id: msg.id, result: {
      sessionId: 'acp-lead-1',
      configOptions: [{ id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }] }],
    } });
  } else if (msg.method === 'session/prompt') {
    const text = msg.params.prompt?.[0]?.text ?? '';
    if (firstPromptId === null) {
      firstPromptId = msg.id;
      out({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: 'acp-lead-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working... ' } },
      } });
      // Hold until steered or cancelled!
    } else {
      // Official agy acp behavior: answer the running prompt end_turn and carry on under the new one.
      out({ jsonrpc: '2.0', id: firstPromptId, result: { stopReason: 'end_turn' } });
      firstPromptId = null;
      out({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: 'acp-lead-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'steered: ' + text } },
      } });
      out({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  }
}
`);

  const chunks = [];
  const conn = await openCompanionAgy({
    account: { home: cwd, profile: path.join(cwd, 'profile'), command: '/official/agy', model: 'gemini-4-neon' },
    scheduled: scheduledAgy('agy/main/gemini-4-neon'),
    cwd,
    systemPrompt: 'Lead prompt',
    mcp: { name: 'rubato_session' },
    spawnProcess: (_cmd, _args, opts) => spawn(process.execPath, [peer], opts),
  });

  const turnPromise = conn.prompt({
    prompt: [{ type: 'text', text: 'Initial task' }],
    onUpdate: (u) => {
      if (u.sessionUpdate === 'agent_message_chunk') chunks.push(u.content.text);
    },
  });

  // Wait until first chunk arrives, then steer mid-turn
  for (let i = 0; i < 50 && chunks.length === 0; i++) await new Promise((r) => setTimeout(r, 15));
  assert.equal(chunks.length, 1);
  assert.equal(conn.steer([{ type: 'text', text: 'Use port 8081 instead' }]), true);

  await turnPromise;
  assert.equal(chunks.join(''), 'working... steered: Use port 8081 instead');

  // Verify session/cancel on abort during a second turn
  const abortController = new AbortController();
  const secondTurn = conn.prompt({
    prompt: [{ type: 'text', text: 'Long running task' }],
    signal: abortController.signal,
    onUpdate: () => {},
  });
  await new Promise((r) => setTimeout(r, 30));
  abortController.abort();
  await assert.rejects(secondTurn);
  await new Promise((r) => setTimeout(r, 40));

  const trace = (await readFile(traceFile, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(trace.some((m) => m.method === 'session/cancel' && m.params?.sessionId === 'acp-lead-1'), true);
});

test('createCompanionAgyProvider does not replay live-steered messages on the next queued turn', async () => {
  const sentPrompts = [];
  const entries = [
    { id: 'u1', type: 'message', message: { role: 'user', content: 'Build login page' } },
  ];
  const sessionManager = {
    getSessionId: () => 'acp-lead-sess',
    getBranch: () => entries,
    getEntries: () => entries,
    appendCustomEntry: (customType, data) => {
      entries.push({ id: `c-${entries.length}`, type: 'custom', customType, data });
    },
  };

  let holdFirst;
  let releaseFirst;
  const firstStarted = new Promise((r) => { holdFirst = r; });
  const firstGate = new Promise((r) => { releaseFirst = r; });

  const route = createCompanionAgyProvider({
    companionId: 'segno',
    scheduled: scheduledAgy('agy/main/gemini-4-neon'),
    account: { model: 'gemini-4-neon' },
    sessionManager,
    createAssistantMessageEventStream: () => {
      let resolveDone;
      const result = new Promise((r) => { resolveDone = r; });
      return { push() {}, end: resolveDone, result };
    },
    getCurrentSystemPrompt: () => 'Lead',
    markResolved: () => {},
    open: async () => {
      const steeredQueue = [];
      return {
        sessionId: 'native-lead-99',
        get closed() { return false; },
        close() {},
        steer(blocks) {
          sentPrompts.push({ kind: 'steer', blocks });
          steeredQueue.push(blocks);
          releaseFirst();
          return true;
        },
        async prompt({ prompt, onUpdate }) {
          sentPrompts.push({ kind: 'prompt', blocks: prompt });
          if (sentPrompts.length === 1) {
            holdFirst();
            await firstGate;
          }
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
        },
      };
    },
  });

  // Turn 1 starts
  const turn1 = route.config.streamSimple(route.config.models[0], {
    messages: [{ role: 'user', content: 'Build login page' }],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
  });

  await firstStarted;
  // Mid-turn steer arrives from companion!
  const steeredOk = route.steer({ text: 'Skip Google SSO for now', messageId: 'msg-steer-1' });
  assert.equal(steeredOk, true);
  await turn1.result;

  // Pi appends the assistant reply, the steered custom_message, AND a queued (`mode: 'queue'`) message for Turn 2
  entries.push(
    { id: 'a1', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } },
    { id: 'cm-steer', type: 'custom_message', customType: 'rubato-session-message', details: { messageId: 'msg-steer-1' } },
    { id: 'cm-queued', type: 'custom_message', customType: 'rubato-session-message', details: { messageId: 'msg-queue-2' } },
  );

  // Turn 2 runs for the queued message -> must ONLY send the queued message, NOT replay msg-steer-1!
  const turn2 = route.config.streamSimple(route.config.models[0], {
    messages: [
      { role: 'user', content: 'Build login page' },
      { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
      { role: 'user', content: 'Skip Google SSO for now' },
      { role: 'user', content: 'Now write unit tests for password login' },
    ],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
  });
  await turn2.result;
  route.close();

  assert.equal(sentPrompts.length, 3);
  assert.deepEqual(sentPrompts[0], { kind: 'prompt', blocks: [{ type: 'text', text: 'Build login page' }] });
  assert.deepEqual(sentPrompts[1], { kind: 'steer', blocks: [{ type: 'text', text: 'Skip Google SSO for now' }] });
  assert.deepEqual(sentPrompts[2], { kind: 'prompt', blocks: [{ type: 'text', text: 'Now write unit tests for password login' }] });
});

import { readFileSync } from 'node:fs';
let canReadInstalledPi = true;
try { readFileSync('/Users/wy/.rubato-pi/pi/node_modules/@earendil-works/pi-coding-agent/package.json', 'utf8'); } catch { canReadInstalledPi = false; }

test('installSessionLink emits ACP_LIVE_STEER_EVENT on mid-turn steer and skips post-settle rerun when accepted', { skip: !canReadInstalledPi }, async () => {
  const { installSessionLink, ACP_LIVE_STEER_EVENT } = await import('../../pi-runtime/features/session-link/extension.mjs');
  const { DELIVER_REQUEST } = await import('../../pi-runtime/features/session-link/message.mjs');

  for (const acceptLive of [true, false]) {
    const handlers = new Map();
    const rpcHandlers = new Map();
    const eventListeners = new Map();
    const sentMessages = [];
    const branch = [];

    const fakePi = {
      on(event, fn) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
      rpc: { handle(name, fn) { rpcHandlers.set(name, fn); } },
      events: {
        on(name, fn) { eventListeners.set(name, [...(eventListeners.get(name) ?? []), fn]); },
        emit(name, payload) {
          if (name === ACP_LIVE_STEER_EVENT && acceptLive) payload.accepted = true;
          for (const fn of eventListeners.get(name) ?? []) fn(payload);
        },
      },
      registerMessageRenderer() {},
      registerTool() {},
      sendMessage(msg, opts) { sentMessages.push({ msg, opts }); },
    };

    installSessionLink(fakePi, { companion: false });
    const ctx = {
      isIdle: () => false,
      sessionManager: {
        getEntries: () => branch,
        getBranch: () => branch,
      },
    };
    for (const fn of handlers.get('session_start') ?? []) fn({}, ctx);
    for (const fn of handlers.get('agent_start') ?? []) fn({}, ctx);

    const deliver = rpcHandlers.get(DELIVER_REQUEST);
    const res = deliver({
      v: 1,
      messageId: 'steer-live-1',
      kind: 'message',
      mode: 'steer',
      from: { sessionId: 'segno-1', title: 'Segno', cwd: '/repo', companion: true, companionId: 'segno' },
      text: 'Switch target branch to staging.',
    });
    assert.equal(res.delivery, 'steered');
    assert.equal(sentMessages.length, 1);
    assert.deepEqual(sentMessages[0].opts, { triggerTurn: false });

    for (const fn of handlers.get('agent_end') ?? []) fn({ messages: [{ role: 'assistant', stopReason: 'stop' }] }, ctx);
    const beforeSettle = (handlers.get('agent_before_settle') ?? []).map((fn) => fn({ outcome: 'completed' }, ctx))[0];
    if (acceptLive) {
      assert.equal(beforeSettle, undefined, 'live-steered ACP turn already answered the steer in-turn');
    } else {
      assert.deepEqual(beforeSettle, { continue: true }, 'non-ACP runtime continues once to read un-answered steer');
    }
  }
});

test('installAgyLiveUserSteer routes mid-turn user steer directly to AGY without duplicate replay, and falls back when idle', async () => {
  const { installAgyLiveUserSteer } = await import('../src/hosted-runtime.mjs');
  const sentPrompts = [];
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let holdFirst;
  const firstStarted = new Promise((resolve) => { holdFirst = resolve; });

  const entries = [
    { id: 'u1', type: 'message', message: { role: 'user', content: 'Check PR #12' } },
  ];
  let nextEntryNum = 2;
  const sessionManager = {
    getSessionId: () => 'companion-segno',
    getBranch: () => entries,
    getEntries: () => entries,
    appendCustomEntry(customType, data) {
      const id = `c${entries.length + 1}`;
      entries.push({ id, type: 'custom', customType, data });
      return id;
    },
    appendMessage(message) {
      const id = `u${nextEntryNum++}`;
      entries.push({ id, type: 'message', message });
      return id;
    },
  };

  const route = createCompanionAgyProvider({
    companionId: 'segno',
    account: { home: '/tmp', profile: '/tmp/.gemini', isolated: false, command: '/bin/true', model: 'gemini-4-neon' },
    sessionManager,
    createAssistantMessageEventStream: () => {
      let resolveDone;
      const result = new Promise((resolve) => { resolveDone = resolve; });
      return { push() {}, end: resolveDone, result };
    },
    getCurrentSystemPrompt: () => 'Segno',
    markResolved: () => {},
    open: async () => {
      const steeredQueue = [];
      return {
        sessionId: 'acp-segno-user-steer',
        closed: false,
        close() {},
        steer(blocks) {
          sentPrompts.push({ kind: 'steer', blocks });
          steeredQueue.push(blocks);
          releaseFirst();
          return true;
        },
        async prompt({ prompt, onUpdate }) {
          sentPrompts.push({ kind: 'prompt', blocks: prompt });
          if (sentPrompts.length === 1) {
            holdFirst();
            await firstGate;
            while (steeredQueue.length > 0) steeredQueue.shift();
          }
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } });
        },
      };
    },
  });

  const fallbackCalls = [];
  const emitted = [];
  const listeners = [];
  let refreshCount = 0;
  const fakeRuntime = {
    session: {
      sessionManager,
      _entryIdsByMessage: new Map(),
      subscribe(fn) {
        listeners.push(fn);
        return () => {};
      },
      _emit(ev) { emitted.push(ev); },
      _refreshFinalizedContext() { refreshCount += 1; },
      async _queueSteer(text, images, inputId) {
        fallbackCalls.push({ text, images, inputId });
      },
    },
  };
  const uninstall = installAgyLiveUserSteer(fakeRuntime, () => route);

  // Before any turn is active, user steer falls back to normal Pi queue.
  const idleResult = await fakeRuntime.session._queueSteer('Wait for turn', undefined, 'in-0');
  assert.equal(idleResult, undefined);
  assert.equal(fallbackCalls.length, 1);
  assert.equal(sentPrompts.length, 0);

  // Start Turn 1 on AGY.
  const turn1 = route.config.streamSimple(route.config.models[0], {
    messages: [{ role: 'user', content: 'Check PR #12' }],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
  });
  await firstStarted;

  // Mid-turn user steer with text + image goes straight to AGY!
  const img = { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' };
  const liveResult = await fakeRuntime.session._queueSteer('Actually check PR #14 instead', [img], 'in-1');
  assert.equal(liveResult, 'started', 'live-steered user message reports started so RPC does not mark it queued');
  assert.equal(fallbackCalls.length, 1, 'live-steered user message must not fall back to Pi queue');
  assert.equal(emitted.map((e) => e.type).join(','), 'message_start,message_end');
  await turn1.result;

  // Simulate Pi turn_end: refreshes finalized context once and appends assistant reply.
  entries.push({ id: 'a1', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } });
  for (const fn of listeners) fn({ type: 'turn_end' });
  assert.equal(refreshCount, 1);

  // Turn 2 arrives with a new user message -> must NOT replay the already-steered user message!
  entries.push({ id: 'u3', type: 'message', message: { role: 'user', content: 'Now summarize both' } });
  const turn2 = route.config.streamSimple(route.config.models[0], {
    messages: [
      { role: 'user', content: 'Check PR #12' },
      { role: 'user', content: [{ type: 'text', text: 'Actually check PR #14 instead' }, img] },
      { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
      { role: 'user', content: 'Now summarize both' },
    ],
  }, {
    providerExecCwd: '/tmp',
    providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
  });
  await turn2.result;

  uninstall();
  route.close();

  assert.equal(sentPrompts.length, 3);
  assert.deepEqual(sentPrompts[0], { kind: 'prompt', blocks: [{ type: 'text', text: 'Check PR #12' }] });
  assert.deepEqual(sentPrompts[1], {
    kind: 'steer',
    blocks: [{ type: 'text', text: 'Actually check PR #14 instead' }, img],
  });
  assert.deepEqual(sentPrompts[2], { kind: 'prompt', blocks: [{ type: 'text', text: 'Now summarize both' }] });
});

test('companion steer.allow whitelist validates kinds, persists via writeSettings, and steers whitelisted wake/notice deliveries', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { readSettings, writeSettings, steerKeyForDelivery, STEER_ALLOW_KINDS } = await import('../../companion/companion.mjs');
  const { parseDeliveryMode } = await import('../../pi-runtime/features/session-link/message.mjs');

  const home = mkdtempSync(path.join(tmpdir(), 'segno-steer-wl-'));
  const env = { RUBATO_COMPANION_HOME: home };
  try {
    assert.deepEqual(readSettings(env).steer, { allow: [] });
    assert.ok(STEER_ALLOW_KINDS.includes('inbox'));
    assert.ok(STEER_ALLOW_KINDS.includes('channel'));
    assert.ok(STEER_ALLOW_KINDS.includes('notice'));

    const saved = writeSettings({ steer: { allow: ['inbox', 'channel', 'inbox'] } }, env);
    assert.deepEqual(saved.steer, { allow: ['inbox', 'channel'] });
    assert.deepEqual(readSettings(env).steer, { allow: ['inbox', 'channel'] });

    assert.throws(() => writeSettings({ steer: { allow: ['bogus'] } }, env), /steer\.allow entries must be one of/);
    assert.throws(() => writeSettings({ steer: { allow: 'inbox' } }, env), /steer\.allow must be a list/);

    assert.equal(steerKeyForDelivery({ kind: 'wake', what: 'inbox' }), 'inbox', 'legacy unclassified inbox wakes preserve steering');
    assert.equal(steerKeyForDelivery({ kind: 'wake', what: 'inbox', urgent: true }), 'inbox', 'urgent inbox wakes may steer');
    assert.equal(steerKeyForDelivery({ kind: 'wake', what: 'inbox', urgent: false }), undefined, 'explicitly routine inbox wakes queue for idle');
    assert.equal(steerKeyForDelivery({ kind: 'wake', what: 'inbox', class: 'act' }), undefined, 'class=act inbox wakes queue for idle');
    assert.equal(steerKeyForDelivery({ kind: 'wake', what: 'inbox', class: 'info' }), undefined, 'class=info inbox wakes queue for idle');
    assert.equal(steerKeyForDelivery({ kind: 'notice' }), 'notice');
    assert.equal(steerKeyForDelivery({ kind: 'channel' }), 'channel');
    assert.equal(steerKeyForDelivery({ kind: 'message' }), undefined);

    assert.equal(parseDeliveryMode({ kind: 'wake', what: 'inbox', mode: 'steer' }), 'steer');
    assert.equal(parseDeliveryMode({ kind: 'notice', mode: 'steer' }), 'steer');
    assert.equal(parseDeliveryMode({ kind: 'channel', mode: 'steer' }), 'steer');
    assert.throws(() => parseDeliveryMode({ kind: 'create', mode: 'steer' }), /cannot steer/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('installAgyLiveSessionSteer persists and emits steered session message immediately, splits open assistant text, and avoids duplicate replay', async () => {
  const { installAgyLiveSessionSteer } = await import('../src/hosted-runtime.mjs');
  const { createCompanionAgyProvider } = await import('../src/companion-agy.mjs');
  const { installSessionLink, SESSION_MESSAGE_STEERED_EVENT } = await import('../../pi-runtime/features/session-link/extension.mjs');
  const { DELIVER_REQUEST } = await import('../../pi-runtime/features/session-link/message.mjs');
  const entries = [];
  const emitted = [];
  const streamEvents = [];
  const sentPrompts = [];
  const sessionListeners = new Set();
  const busListeners = new Map();
  let refreshCount = 0;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let holdFirst;
  const firstStarted = new Promise((resolve) => { holdFirst = resolve; });
  let onUpdateRef;

  const sessionManager = {
    getSessionId: () => 'agy-live-session-steer-1',
    getBranch: () => [...entries],
    getEntries: () => [...entries],
    appendCustomEntry(customType, data) {
      const id = `c-${entries.length + 1}`;
      entries.push({ type: 'custom', id, customType, data });
      return id;
    },
    appendCustomMessageEntry(customType, content, display, details) {
      const id = `cm-${entries.length + 1}`;
      entries.push({ type: 'custom_message', id, customType, content, display, details });
      return id;
    },
  };

  const route = createCompanionAgyProvider({
    ordinary: true,
    companionId: 'agy-live-session-steer-1',
    account: { instanceId: 'agy-main', command: '/bin/true', model: 'gemini-4-neon', home: '/tmp', profile: '/tmp/p', isolated: false },
    modelId: 'gemini-4-neon',
    sessionManager,
    createAssistantMessageEventStream: () => {
      let resolveDone;
      const result = new Promise((resolve) => { resolveDone = resolve; });
      return { push(ev) { streamEvents.push(ev); }, end: resolveDone, result };
    },
    getCurrentSystemPrompt: () => 'system',
    markResolved: () => {},
    open: async () => ({
      sessionId: 'acp-sess-steer-1',
      closed: false,
      startedAt: Date.now(),
      async prompt({ prompt, onUpdate }) {
        sentPrompts.push({ kind: 'prompt', blocks: prompt });
        onUpdateRef = onUpdate;
        if (sentPrompts.length === 1) {
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Before steer.' } });
          holdFirst();
          await firstGate;
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'After steer.' } });
        } else {
          onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Next turn.' } });
        }
        return { stopReason: 'end_turn' };
      },
      steer(blocks) {
        sentPrompts.push({ kind: 'steer', blocks });
        return true;
      },
      close() {},
    }),
  });

  const fakeSession = {
    sessionManager,
    resourceLoader: {
      eventBus: {
        on(name, fn) {
          const list = busListeners.get(name) ?? [];
          list.push(fn);
          busListeners.set(name, list);
          return () => {
            const next = (busListeners.get(name) ?? []).filter((f) => f !== fn);
            busListeners.set(name, next);
          };
        },
        emit(name, payload) {
          for (const fn of busListeners.get(name) ?? []) fn(payload);
        },
      },
    },
    subscribe(fn) {
      sessionListeners.add(fn);
      return () => sessionListeners.delete(fn);
    },
    _emit(event) { emitted.push(event); },
    _refreshFinalizedContext() { refreshCount += 1; },
  };
  const runtime = { session: fakeSession };
  const uninstall = installAgyLiveSessionSteer(runtime, () => route);

  const handlers = new Map();
  const rpcHandlers = new Map();
  const rpcEmits = [];
  const sentCustom = [];
  installSessionLink({
    on(event, fn) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
    rpc: {
      handle(name, fn) { rpcHandlers.set(name, fn); },
      emit(name, data) { rpcEmits.push({ name, data }); },
    },
    events: fakeSession.resourceLoader.eventBus,
    registerMessageRenderer() {},
    registerTool() {},
    sendMessage(msg, opts) { sentCustom.push({ msg, opts }); },
  }, { companion: false });

  const ctx = { isIdle: () => false, sessionManager };
  for (const fn of handlers.get('session_start') ?? []) fn({}, ctx);
  for (const fn of handlers.get('agent_start') ?? []) fn({}, ctx);

  entries.push({ type: 'message', id: 'u-1', message: { role: 'user', content: [{ type: 'text', text: 'Start task' }] } });
  const stream = route.config.streamSimple(
    route.config.models[0],
    { messages: [{ role: 'user', content: [{ type: 'text', text: 'Start task' }] }] },
    {
      providerExecCwd: '/tmp',
      providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
      providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    },
  );

  await firstStarted;

  // Mid-turn steer from another session: must persist and emit immediately BEFORE the turn finishes.
  const deliver = rpcHandlers.get(DELIVER_REQUEST);
  const res = deliver({
    v: 1,
    messageId: 'steer-msg-1',
    kind: 'message',
    mode: 'steer',
    from: { sessionId: 'peer-1', title: 'Peer Session', cwd: '/repo' },
    text: 'Run judge.py in background.',
  });
  assert.equal(res.delivery, 'steered');
  assert.equal(res.state, 'written');
  assert.equal(sentCustom.length, 0, 'AGY live steer already persisted the custom message; Pi must not re-queue it');
  assert.equal(rpcEmits.filter((e) => e.name === SESSION_MESSAGE_STEERED_EVENT).length, 0);
  assert.ok(entries.some((e) => e.type === 'custom_message' && e.details?.messageId === 'steer-msg-1'), 'persisted mid-turn');
  const endEv = emitted.find((e) => e.type === 'message_end' && e.message?.details?.messageId === 'steer-msg-1');
  assert.ok(endEv, 'message_end emitted immediately while turn is still running');
  assert.equal(endEv.message.rubatoDelivery, 'steer');

  // Pre-steer text block was closed on steer, so post-steer text opens a new text block.
  releaseFirst();
  await stream.result;
  for (const fn of sessionListeners) fn({ type: 'turn_end' });
  assert.equal(refreshCount, 1);
  const textStarts = streamEvents.filter((e) => e.type === 'text_start');
  const textEnds = streamEvents.filter((e) => e.type === 'text_end');
  assert.equal(textStarts.length, 2, 'pre-steer and post-steer text are separate content blocks');
  assert.equal(textEnds.length, 2);
  assert.equal(textEnds[0].content, 'Before steer.');
  assert.equal(textEnds[1].content, 'After steer.');

  // Next turn must NOT replay the already-steered session message to AGY.
  entries.push({ type: 'message', id: 'u-2', message: { role: 'user', content: [{ type: 'text', text: 'Follow up' }] } });
  const stream2 = route.config.streamSimple(
    route.config.models[0],
    { messages: [{ role: 'user', content: [{ type: 'text', text: 'Follow up' }] }] },
    {
      providerExecCwd: '/tmp',
      providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
      providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    },
  );
  await stream2.result;
  assert.equal(sentPrompts.length, 3);
  assert.equal(sentPrompts[1].kind, 'steer');
  assert.equal(sentPrompts[2].kind, 'prompt');
  assert.equal(sentPrompts[2].blocks.some((b) => String(b.text ?? '').includes('Run judge.py in background.')), false);

  uninstall();
  route.close();
});

test('installSessionLink announces mid-turn native Pi steer immediately over RPC while keeping deferred sendMessage', { skip: !canReadInstalledPi }, async () => {
  const { installSessionLink, SESSION_MESSAGE_STEERED_EVENT } = await import('../../pi-runtime/features/session-link/extension.mjs');
  const { DELIVER_REQUEST } = await import('../../pi-runtime/features/session-link/message.mjs');
  const handlers = new Map();
  const rpcHandlers = new Map();
  const rpcEmits = [];
  const sentMessages = [];
  installSessionLink({
    on(event, fn) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
    rpc: {
      handle(name, fn) { rpcHandlers.set(name, fn); },
      emit(name, data) { rpcEmits.push({ name, data }); },
    },
    events: { on() {}, emit() {} },
    registerMessageRenderer() {},
    registerTool() {},
    sendMessage(msg, opts) { sentMessages.push({ msg, opts }); },
  }, { companion: false });
  const ctx = { isIdle: () => false, sessionManager: { getEntries: () => [], getBranch: () => [] } };
  for (const fn of handlers.get('session_start') ?? []) fn({}, ctx);
  for (const fn of handlers.get('agent_start') ?? []) fn({}, ctx);
  const res = rpcHandlers.get(DELIVER_REQUEST)({
    v: 1,
    messageId: 'native-steer-1',
    kind: 'message',
    mode: 'steer',
    from: { sessionId: 'peer-2', title: 'Reviewer', cwd: '/repo' },
    text: 'Check edge case 2.',
  });
  assert.equal(res.delivery, 'steered');
  assert.equal(sentMessages.length, 1);
  assert.deepEqual(sentMessages[0].opts, { triggerTurn: false });
  assert.equal(rpcEmits.length, 1);
  assert.equal(rpcEmits[0].name, SESSION_MESSAGE_STEERED_EVENT);
  assert.equal(rpcEmits[0].data.message.rubatoDelivery, 'steer');
  assert.equal(rpcEmits[0].data.message.details.messageId, 'native-steer-1');
});

