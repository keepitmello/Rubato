import assert from 'node:assert/strict';
import test from 'node:test';
import { COMPANION_AGY_SESSION_ENTRY, COMPANION_MODEL_ENTRY, createCompanionAgyProvider, DRAINED_RESUME_PROMPT, HYDROGEN } from '../src/companion-agy.mjs';

// Mirrors the session manager's branch/checkpoint ownership without a model call.
function manager() {
  let id = 'room', entries = [], branch = [], sequence = 0;
  const append = entry => {
    entry = { ...entry, id: `entry-${++sequence}`, timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString() };
    entries.push(entry); branch.push(entry);
    return entry.id;
  };
  return {
    getSessionId: () => id, getEntries: () => entries, getBranch: () => branch,
    appendCustomEntry: (customType, data) => append({ type: 'custom', customType, data }),
    user: text => append({ type: 'message', message: { role: 'user', content: text } }),
    message: message => append({ type: 'message', message }),
    wake: text => append({ type: 'custom_message', customType: 'rubato-session-message', content: text }),
    edit: () => append({ type: 'context_edit', targetId: branch[0]?.id, replacement: { content: 'Edited' } }),
    registerModel: () => append({ type: 'model_change', provider: 'test', modelId: 'test' }),
    fork() { id = 'fork'; },
    rewind(length) { branch = branch.slice(0, length); },
  };
}

function fixture(t, options = {}) {
  const sessionManager = options.sessionManager ?? manager();
  const account = options.account ?? { home: '/tmp', profile: '/tmp/test-agy', model: HYDROGEN };
  const opened = [], prompts = [], calls = [], connections = [];
  const rewinds = [];
  let endpoint, endpointCount = 0, endpointClosed = false, system = 'Stable system', fail = false, rewindFails = false;
  let duringPrompt;
  const route = createCompanionAgyProvider({
    ...options.provider,
    sessionManager, account, companionId: 'test', markResolved() {},
    getCurrentSystemPrompt: () => system,
    createAssistantMessageEventStream: () => {
      let end;
      const result = new Promise(resolve => { end = resolve; });
      return { push() {}, end, result };
    },
    open: async input => {
      opened.push(input);
      const connection = {
        sessionId: input.sessionId ?? `native-${opened.length}`,
        closed: false,
        close() { this.closed = true; },
        async rewind(keep) {
          rewinds.push({ sessionId: this.sessionId, throughTime: keep.throughTime });
          if (rewindFails) throw new Error('agy did not report its language server');
          return true;
        },
        async prompt(input) {
          prompts.push(input.prompt);
          await duringPrompt?.(input);
          if (fail) throw new Error('Transport lost after dispatch');
          await endpoint.executeTool('reply', { text: 'Delivered' }, {});
          input.onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
        },
      };
      connections.push(connection);
      return connection;
    },
  });
  t.after(() => route.close());
  const stream = async (messages, signal) => {
    const stream = route.config.streamSimple(route.config.models[0], { messages }, {
      signal, providerExecCwd: '/tmp',
      providerExecuteTool: async (name, args, options) => {
        options.signal?.throwIfAborted();
        calls.push({ name, args, signal: options.signal });
        return { content: [{ type: 'text', text: 'Sent' }] };
      },
      providerOpenSessionMcp: async input => {
        endpoint = input; endpointCount++;
        return { url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer fixture' }],
          close() { endpointClosed = true; } };
      },
    });
    const output = await stream.result;
    await new Promise(resolve => setImmediate(resolve));
    return output;
  };
  return {
    route, sessionManager, account, opened, prompts, calls, connections, rewinds, stream,
    get endpoint() { return endpoint; }, get endpointCount() { return endpointCount; },
    get endpointClosed() { return endpointClosed; },
    set system(value) { system = value; }, set fail(value) { fail = value; },
    set rewindFails(value) { rewindFails = value; },
    set duringPrompt(value) { duringPrompt = value; },
    messages: () => sessionManager.getBranch().flatMap(entry => entry.type === 'message' ? [entry.message]
      : entry.type === 'custom_message' ? [{ role: 'user', content: entry.content }] : []),
    async turn(text) {
      sessionManager.user(text);
      return stream(this.messages());
    },
  };
}

test('ordinary companion turns and wakes keep one connection and one MCP, sending only new input', async t => {
  const f = fixture(t);
  assert.equal((await f.turn('First')).stopReason, 'stop');
  const firstCheckpoint = f.sessionManager.getBranch().length;
  assert.equal((await f.turn('Second')).stopReason, 'stop');
  f.sessionManager.wake('Scheduled wake');
  assert.equal((await f.stream(f.messages())).stopReason, 'stop');
  assert.equal(f.opened.length, 1);
  assert.equal(f.endpointCount, 1);
  assert.deepEqual(f.prompts, ['First', 'Second', 'Scheduled wake'].map(text => [{ type: 'text', text }]));
  assert.equal(f.calls.length, 3);
  assert.throws(() => f.endpoint.executeTool('reply', {}, {}), /No active/);
  assert.equal(f.endpointClosed, false);
  f.route.close();
  assert.equal(f.endpointClosed, true);
  // A true engine restart resumes the saved native session, not the transcript.
  const restarted = fixture(t, { sessionManager: f.sessionManager });
  await restarted.turn('After restart');
  assert.equal(restarted.opened[0].sessionId, 'native-1');
  assert.deepEqual(restarted.prompts[0], [{ type: 'text', text: 'After restart' }]);
  restarted.sessionManager.rewind(firstCheckpoint);
  const survivingTurnEnd = restarted.sessionManager.getBranch().at(-1);
  assert.equal(survivingTurnEnd.data.phase, 'ready');
  await restarted.turn('Different branch');
  // A rewind reuses the live agy connection in place without spawning a throwaway process.
  assert.deepEqual(restarted.rewinds, [{ sessionId: 'native-1', throughTime: survivingTurnEnd.timestamp }]);
  assert.equal(restarted.opened.length, 1, 'live process is reused for rewind and prompt without restarting');
  assert.equal(restarted.connections[0].closed, false);
  assert.equal(restarted.endpointCount, 1);
  assert.deepEqual(restarted.prompts.at(-1), [{ type: 'text', text: 'Different branch' }]);
  // The next turn continues the cut conversation without cutting again.
  await restarted.turn('And on');
  assert.equal(restarted.rewinds.length, 1);
  assert.equal(restarted.opened.length, 1);
  assert.deepEqual(restarted.prompts.at(-1), [{ type: 'text', text: 'And on' }]);

  // Even when no agy process is open yet (e.g. after a stop/restart), rewinding opens only ONE
  // process and continues on it instead of spawning a throwaway process plus a second one.
  const afterCold = fixture(t, { sessionManager: f.sessionManager });
  afterCold.sessionManager.rewind(firstCheckpoint);
  await afterCold.turn('Cold rewind branch');
  assert.equal(afterCold.rewinds.length, 1);
  assert.equal(afterCold.opened.length, 1, 'cold rewind opens a single process and reuses it');
  assert.equal(afterCold.opened[0].sessionId, 'native-1');
  assert.equal(afterCold.connections[0].closed, false);
  assert.deepEqual(afterCold.prompts[0], [{ type: 'text', text: 'Cold rewind branch' }]);
});

test('a rewind that agy cannot cut starts a new native session from the transcript', async t => {
  const f = fixture(t);
  await f.turn('First');
  const firstCheckpoint = f.sessionManager.getBranch().length;
  await f.turn('Second');
  f.sessionManager.rewind(firstCheckpoint);
  f.rewindFails = true;
  const output = await f.turn('Edited second');
  assert.equal(output.stopReason, 'stop');
  assert.equal(f.rewinds.length, 1);
  assert.equal(f.opened.at(-1).sessionId, undefined, 'never runs on the uncut conversation');
  assert.match(f.prompts.at(-1)[0].text, /Rubato conversation history/);
  assert.equal(f.prompts.at(-1).at(-1).text, 'Edited second');
});

test('a rewind onto a turn that did not finish does not cut a native session', async t => {
  const f = fixture(t);
  await f.turn('First');
  f.fail = true;
  await f.turn('Broken turn');
  const afterBroken = f.sessionManager.getBranch().length;
  f.fail = false;
  await f.turn('Next');
  f.sessionManager.rewind(afterBroken);
  await f.turn('Edited next');
  assert.equal(f.rewinds.length, 0);
  assert.equal(f.opened.at(-1).sessionId, undefined);
  assert.match(f.prompts.at(-1)[0].text, /Rubato conversation history/);
});

test('fork, account, model, context edits and system-prompt changes cannot attach to the old native session', async t => {
  for (const change of ['fork', 'account', 'model', 'prompt', 'edit', 'choice']) {
    const f = fixture(t);
    await f.turn('First');
    if (change === 'fork') f.sessionManager.fork();
    if (change === 'account') f.account.profile = '/tmp/other-account';
    if (change === 'model') f.account.model = 'gemini-4-neon';
    if (change === 'prompt') f.system = 'Changed instructions';
    if (change === 'edit') f.sessionManager.edit();
    if (change === 'choice') f.sessionManager.appendCustomEntry(COMPANION_MODEL_ENTRY, { instanceId: 'another', model: HYDROGEN });
    await f.turn('Next');
    assert.equal(f.opened.length, 2, change);
    assert.equal(f.opened[1].sessionId, undefined, change);
    assert.match(f.prompts[1][0].text, /Rubato conversation history/, change);
  }
});

test('an ambiguous failed turn is never replayed; the next distinct input resumes without duplicate actions', async t => {
  const f = fixture(t);
  await f.turn('First');
  f.fail = true;
  assert.equal((await f.turn('Do something')).stopReason, 'error');
  assert.equal(f.prompts.length, 2);
  const pending = f.sessionManager.getEntries().filter(entry => entry.customType === COMPANION_AGY_SESSION_ENTRY).at(-1);
  assert.equal(pending.data.phase, 'pending');
  const retry = await f.stream(f.messages());
  assert.match(retry.errorMessage, /already sent/);
  assert.equal(f.prompts.length, 2);
  f.fail = false;
  await f.turn('Tell me what happened');
  assert.equal(f.opened.at(-1).sessionId, 'native-1');
  assert.deepEqual(f.prompts.at(-1), [{ type: 'text', text: 'Tell me what happened' }]);
});

test('turn cancellation revokes tool authority without authorizing idle calls', async t => {
  const f = fixture(t);
  const abort = new AbortController();
  f.duringPrompt = async () => {
    abort.abort();
    assert.throws(() => f.endpoint.executeTool('reply', {}, {}), { name: 'AbortError' });
  };
  f.sessionManager.user('Cancel this');
  const output = await f.stream(f.messages(), abort.signal);
  assert.equal(output.stopReason, 'aborted');
  assert.equal(f.calls.length, 0);
  assert.throws(() => f.endpoint.executeTool('reply', {}, {}), /No active/);
  // Clean user cancellation keeps the live AGY process and MCP endpoint reusable for the next turn or rewind.
  assert.equal(f.connections[0].closed, false);
  assert.equal(f.endpointClosed, false);
  f.duringPrompt = undefined;
  const next = await f.turn('Continue without restart');
  assert.equal(next.stopReason, 'stop');
  assert.equal(f.opened.length, 1, 'follow-up after clean stop must reuse the same AGY process');
});

test('multiple new user messages are appended once and survive local context compaction', async t => {
  const f = fixture(t);
  await f.turn('Old');
  f.sessionManager.user('One');
  f.sessionManager.user('Two');
  await f.stream([{ role: 'user', content: 'One' }, { role: 'user', content: 'Two' }]);
  assert.equal(f.opened.length, 1);
  assert.deepEqual(f.prompts.at(-1), [{ type: 'text', text: 'One' }, { type: 'text', text: 'Two' }]);
});

test('an idle process exit resumes the native session and replaces its old tool credential', async t => {
  const f = fixture(t);
  await f.turn('First');
  f.connections[0].close();
  f.sessionManager.registerModel(); // Registration during startup is not a user model change.
  await f.turn('After idle exit');
  assert.equal(f.opened.length, 2);
  assert.equal(f.opened[1].sessionId, f.connections[0].sessionId);
  assert.equal(f.endpointCount, 2);
  assert.equal(f.endpointClosed, true);
  assert.deepEqual(f.prompts[1], [{ type: 'text', text: 'After idle exit' }]);
});

test('a concurrent request cannot clear the active turn executor', async t => {
  const f = fixture(t);
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  f.duringPrompt = async () => { enter(); await held; };
  const first = f.turn('First');
  await entered;
  assert.match((await f.stream(f.messages())).errorMessage, /already has an active/);
  release();
  assert.equal((await first).stopReason, 'stop');
  assert.equal(f.calls.length, 1);
  assert.equal(f.opened.length, 1);
});

test('a restart stops an AGY turn once no tool is running, and the next engine continues that native session', async t => {
  for (const toolsUsed of [true, false]) {
    const gate = { draining: false };
    const f = fixture(t, { provider: { drainGate: () => gate, drainCheckMs: 5 } });
    await f.turn('First');
    f.duringPrompt = async input => {
      if (toolsUsed) await f.endpoint.executeTool('reply', { text: 'Step one done' }, {});
      gate.draining = true;
      await new Promise(resolve => input.signal.addEventListener('abort', resolve, { once: true }));
      throw input.signal.reason;
    };
    const cut = await f.turn('Long task');
    // With a tool done the reply stands (an aborted one would orphan its results); without, it is aborted.
    assert.equal(cut.stopReason, toolsUsed ? 'stop' : 'aborted', `tools used: ${toolsUsed}`);
    const checkpoint = f.sessionManager.getEntries().filter(entry => entry.customType === COMPANION_AGY_SESSION_ENTRY).at(-1);
    assert.equal(checkpoint.data.phase, 'drained');
    // What the agent loop records of the cut turn.
    f.sessionManager.message({ role: 'assistant', stopReason: cut.stopReason, content: cut.content });
    if (toolsUsed) f.sessionManager.message({ role: 'toolResult', toolCallId: 'agy-1', toolName: 'reply', content: [] });

    const next = fixture(t, { sessionManager: f.sessionManager });
    const resumed = await next.stream(next.messages());
    assert.equal(resumed.stopReason, 'stop', `tools used: ${toolsUsed}: ${resumed.errorMessage ?? ''}`);
    assert.equal(next.opened[0].sessionId, 'native-1', 'the same native session');
    assert.deepEqual(next.prompts[0], [{ type: 'text', text: DRAINED_RESUME_PROMPT }]);
  }
});

