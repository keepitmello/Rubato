import assert from 'node:assert/strict';
import test from 'node:test';
import { REQUEST_BYTE_REFUSAL, REQUEST_WIRE_BYTE_LIMIT } from '../../rubato-pi/src/context-notes/request-budget.mjs';
import { COMPANION_AGY_SESSION_ENTRY, COMPANION_MODEL_ENTRY, createCompanionAgyProvider, DRAINED_RESUME_PROMPT, HYDROGEN, transcriptPrompt } from '../src/companion-agy.mjs';
import { ContextNotesController } from '../../rubato-pi/src/context-notes/controller.mjs';
import { fakeSession } from '../../rubato-pi/test/helpers/context-notes-fake.mjs';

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
  const { executeTool } = options;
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
        startedAt: input.now(),
        closed: false,
        close() { this.closed = true; },
        async rewind(keep) {
          rewinds.push({ sessionId: this.sessionId, throughTime: keep.throughTime });
          if (rewindFails) throw new Error('agy did not report its language server');
          return true;
        },
        async prompt(input) {
          prompts.push(input.prompt);
          if (await duringPrompt?.(input) === 'empty') return;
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
        if (executeTool) return executeTool(name, args);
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

for (const ordinary of [true, false]) {
  test(`ACP ordinary=${ordinary}: lean Turn-1 bootstrap names handoff.md without mandatory user.md, never history or live input`, async t => {
    const f = fixture(t, { provider: { ordinary } });
    const pi = fakeSession(t);
    const seenPrompts = [];
    const c = new ContextNotesController(pi.pi, pi.ctx, { requireEngine: false,
      env: { RUBATO_PI_ROLE: ordinary ? 'lead' : 'companion' },
      handoffOptions: {
        loadModels: async () => [{ model: 'agy/gemini-helium', reasoning: 'low' }],
        runAgyTurn: async ({ message }) => {
          seenPrompts.push(message);
          return { code: 0, stdout: '## Confirmed direction & constraints\n- Keep rendering clean\n\n## Discarded paths & failed attempts\n- None\n\n## Verified facts & context\n- rendering checked\n\n## Open threads & next step\n- Continue' };
        },
      } });
    t.after(() => c.close());
    pi.addMessage('user', 'comprehension, not layout', { rubatoOrigin: 'person', rubatoAppText: null });
    c.writeNote({ path: 'now.md', text: 'legacy rendering checked' }, pi.ctx);
    await c.manual(pi.ctx);
    assert.equal(seenPrompts.length, 1);
    assert.match(seenPrompts[0], /legacy rendering checked/);
    const trigger = ordinary ? 'Cold user return' : 'Companion wake';
    if (ordinary) pi.addMessage('user', trigger, { rubatoOrigin: 'person' });
    else pi.append({ type: 'custom_message', customType: 'rubato-session-message', details: { kind: 'wake' }, content: trigger });
    const [carrier] = c.prepareContext({ messages: pi.build().messages }, pi.ctx).messages;
    const [restored, continuation] = transcriptPrompt([carrier]);
    assert.match(restored.text, /^<rubato_context_window_v1>/);
    const hint = JSON.parse(restored.text.slice('<rubato_context_window_v1>\n'.length, -'\n</rubato_context_window_v1>'.length)).hint;
    assert.match(hint, /"handoff\.md"/);
    assert.doesNotMatch(hint, /"user\.md"/);
    assert.match(hint, /notes_read_file/);
    assert.match(hint, /session_search/);
    assert.match(hint, /session_read/);
    assert.doesNotMatch(restored.text, /<rubato_restoration_v1>/);
    assert.doesNotMatch(restored.text, /comprehension, not layout|rendering checked/);
    assert.doesNotMatch(restored.text, /Cold user return|Companion wake/);
    assert.match(continuation.text, /Continue/);
    assert.throws(() => transcriptPrompt([carrier], 1), /No new companion input/);
    // Legacy now.md remains readable, compiled handoff.md is active, and user.md is still passive for old readers.
    assert.match(c.store.noteRead({ path: 'handoff.md' }).text, /rendering checked/);
    assert.equal(c.store.noteRead({ path: 'now.md' }).text, 'legacy rendering checked');
    if (ordinary) f.sessionManager.user(trigger); else f.sessionManager.wake(trigger);
    const messages = [carrier, { role: 'assistant', content: 'noise'.repeat(40_000) }, ...f.messages()];
    assert.equal((await f.stream(messages)).stopReason, 'stop');
    assert.deepEqual(f.prompts[0], [restored, { type: 'text', text: trigger }]);
    assert.doesNotMatch(f.opened[0].systemPrompt, /rendering checked/);
    f.sessionManager.user('Next input');
    assert.equal((await f.stream([carrier, ...f.messages()])).stopReason, 'stop');
    assert.deepEqual(f.prompts[1], [{ type: 'text', text: 'Next input' }]);
  });

  test(`ACP ordinary=${ordinary}: only the outgoing prompt must fit, not the retained video`, async t => {
    const f = fixture(t, { provider: { ordinary } });
    const reply = await f.turn('Inspect the clip');
    assert.equal(reply.stopReason, 'stop');
    const clip = { type: 'image', mimeType: 'video/mp4', data: 'A'.repeat(REQUEST_WIRE_BYTE_LIMIT) };
    f.sessionManager.message(reply);
    f.sessionManager.message({ role: 'toolResult', toolCallId: 'clip', content: [clip] });
    assert.equal((await f.turn('Which frame?')).stopReason, 'stop');
    assert.equal(f.opened.length, 1);
    assert.deepEqual(f.prompts.at(-1), [{ type: 'text', text: 'Which frame?' }]);
    const ready = f.sessionManager.getBranch().at(-1);
    f.sessionManager.user([clip]);
    const rejected = await f.stream(f.messages());
    assert.equal(rejected.stopReason, 'error');
    assert.match(rejected.errorMessage, new RegExp(REQUEST_BYTE_REFUSAL));
    assert.equal(f.prompts.length, 2);
    assert.equal(f.sessionManager.getBranch().at(-2), ready, 'unsent input is not marked submitted');
  });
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
  // Pure ACP never touches AGY's internal language server: a rewind detaches from the old session
  // and bootstraps a fresh official ACP session from Rubato's own transcript.
  assert.equal(restarted.rewinds.length, 0);
  assert.equal(restarted.opened.length, 2, 'rewind opens a fresh ACP session without mutating AGY internals');
  assert.equal(restarted.opened[1].sessionId, undefined);
  assert.equal(restarted.connections[0].closed, true);
  assert.match(restarted.prompts.at(-1)[0].text, /Rubato conversation history/);
  assert.equal(restarted.prompts.at(-1).at(-1).text, 'Different branch');
  // The next turn continues the new native session directly.
  await restarted.turn('And on');
  assert.equal(restarted.opened.length, 2);
  assert.deepEqual(restarted.prompts.at(-1), [{ type: 'text', text: 'And on' }]);

  const afterCold = fixture(t, { sessionManager: f.sessionManager });
  afterCold.sessionManager.rewind(firstCheckpoint);
  await afterCold.turn('Cold rewind branch');
  assert.equal(afterCold.rewinds.length, 0);
  assert.equal(afterCold.opened.length, 1);
  assert.equal(afterCold.opened[0].sessionId, undefined);
  assert.match(afterCold.prompts[0][0].text, /Rubato conversation history/);
  assert.equal(afterCold.prompts[0].at(-1).text, 'Cold rewind branch');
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

test('an old companion keeps the same tools until an empty completion, then resumes just once', async t => {
  let clock = 1_000;
  const f = fixture(t, { provider: { now: () => clock } });
  assert.equal((await f.turn('Start')).stopReason, 'stop');
  clock += 2 * 60 * 60 * 1000;
  assert.equal((await f.turn('Progress?')).stopReason, 'stop');
  assert.equal(f.opened.length, 1);
  assert.equal(f.endpointCount, 1);
  assert.equal(f.endpointClosed, false);

  f.duringPrompt = () => f.opened.length === 1 ? 'empty' : undefined;
  assert.equal((await f.turn('Next')).stopReason, 'stop');
  assert.equal(f.opened.length, 2);
  assert.equal(f.opened[1].sessionId, f.connections[0].sessionId);
  assert.equal(f.connections[0].closed, true);
  assert.equal(f.endpointCount, 2);
  assert.equal(f.calls.length, 3, 'one tool action per completed turn');
  clock += 2 * 60 * 60 * 1000;
  f.duringPrompt = () => 'empty';
  assert.equal((await f.turn('Still there?')).stopReason, 'error');
  assert.equal(f.opened.length, 3, 'a second empty completion does not loop');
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

test('official ACP turn-fork rewinds in place, survives repeated rewinds and cold restarts, and isolates cross-slot thread forks', async t => {
  const sessionManager = manager();
  const opened = [];
  const prompts = [];
  const forks = [];
  const connections = [];
  let forkSeq = 0;
  let msgSeq = 0;
  let clock = 1_000;

  const makeRoute = () => {
    let endpoint;
    const route = createCompanionAgyProvider({
      sessionManager,
      now: () => clock,
      account: { home: '/tmp', profile: '/tmp/test-agy', model: HYDROGEN },
      companionId: 'test',
      markResolved() {},
      getCurrentSystemPrompt: () => 'Stable system',
      createAssistantMessageEventStream: () => {
        let end;
        const result = new Promise(resolve => { end = resolve; });
        return { push() {}, end, result };
      },
      open: async input => {
        opened.push(input);
        let currentSessionId = input.forkSessionId
          ? `fork-${++forkSeq}`
          : (input.sessionId ?? `native-${opened.length}`);
        const conn = {
          get sessionId() { return currentSessionId; },
          startedAt: input.now(),
          supportsFork: true,
          closed: false,
          close() { this.closed = true; },
          async fork(req) {
            forks.push({ via: 'in-process', ...req });
            currentSessionId = `fork-${++forkSeq}`;
            return { sessionId: currentSessionId };
          },
          async prompt(req) {
            prompts.push({ sessionId: currentSessionId, prompt: req.prompt });
            await endpoint.executeTool('reply', { text: 'Delivered' }, {});
            req.onUpdate({
              sessionUpdate: 'agent_message_chunk',
              messageId: `step-${++msgSeq}`,
              content: { type: 'text', text: 'Done' },
            });
          },
        };
        connections.push(conn);
        return conn;
      },
    });
    t.after(() => route.close());
    const turn = async text => {
      sessionManager.user(text);
      const messages = sessionManager.getBranch().flatMap(entry => entry.type === 'message' ? [entry.message] : []);
      const s = route.config.streamSimple(route.config.models[0], { messages }, {
        providerExecCwd: '/tmp',
        providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'Sent' }] }),
        providerOpenSessionMcp: async input => {
          endpoint = input;
          return { url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer fixture' }], close() {} };
        },
      });
      const out = await s.result;
      await new Promise(resolve => setImmediate(resolve));
      return out;
    };
    return { route, turn };
  };

  const live = makeRoute();
  assert.equal((await live.turn('First')).stopReason, 'stop');
  const firstCheckpointLen = sessionManager.getBranch().length;
  const firstEntry = sessionManager.getBranch().at(-1);
  assert.equal(firstEntry.data.phase, 'ready');
  assert.equal(firstEntry.data.forkMessageId, 'step-1');

  assert.equal((await live.turn('Second')).stopReason, 'stop');
  assert.equal(opened.length, 1);

  // 1. In-process rewind back to Turn 1: reuses live process, forks via official ACP, sends only new message.
  clock += 2 * 60 * 60 * 1000;
  sessionManager.rewind(firstCheckpointLen);
  assert.equal((await live.turn('Branch A')).stopReason, 'stop');
  assert.equal(opened.length, 1, 'in-process rewind must keep the live AGY process without respawning');
  assert.equal(connections[0].closed, false);
  assert.equal(forks.length, 1);
  assert.deepEqual({ via: forks[0].via, sessionId: forks[0].sessionId, messageId: forks[0].messageId, effort: forks[0].effort },
    { via: 'in-process', sessionId: 'native-1', messageId: 'step-1', effort: undefined });
  assert.ok(forks[0].signal instanceof AbortSignal);
  assert.equal(prompts.at(-1).sessionId, 'fork-1');
  assert.deepEqual(prompts.at(-1).prompt, [{ type: 'text', text: 'Branch A' }]);

  // Next turn continues the forked session directly.
  assert.equal((await live.turn('Branch A follow-up')).stopReason, 'stop');
  assert.equal(opened.length, 1);
  assert.equal(forks.length, 1);
  assert.equal(prompts.at(-1).sessionId, 'fork-1');
  assert.deepEqual(prompts.at(-1).prompt, [{ type: 'text', text: 'Branch A follow-up' }]);

  // 2. Repeated rewind back to the same Turn 1 checkpoint while connection holds fork-1: still in-process!
  sessionManager.rewind(firstCheckpointLen);
  assert.equal((await live.turn('Branch B')).stopReason, 'stop');
  assert.equal(opened.length, 1, 'second rewind to original checkpoint still reuses live process');
  assert.equal(forks.length, 2);
  assert.equal(forks[1].sessionId, 'native-1');
  assert.equal(forks[1].messageId, 'step-1');
  assert.equal(prompts.at(-1).sessionId, 'fork-2');
  assert.deepEqual(prompts.at(-1).prompt, [{ type: 'text', text: 'Branch B' }]);
  live.route.close();

  // 3. Cold rewind after restart opens directly with forkSessionId + forkMessageId and sends only new input.
  const cold = makeRoute();
  sessionManager.rewind(firstCheckpointLen);
  assert.equal((await cold.turn('Cold branch C')).stopReason, 'stop');
  assert.equal(opened.at(-1).forkSessionId, 'native-1');
  assert.equal(opened.at(-1).forkMessageId, 'step-1');
  assert.equal(opened.at(-1).sessionId, undefined);
  assert.equal(prompts.at(-1).sessionId, 'fork-3');
  assert.deepEqual(prompts.at(-1).prompt, [{ type: 'text', text: 'Cold branch C' }]);

  // 4. Cross-slot thread fork (owner changes) must never call session/fork across slots.
  sessionManager.fork();
  assert.equal((await cold.turn('Separate thread fork')).stopReason, 'stop');
  assert.equal(opened.at(-1).forkSessionId, undefined);
  assert.equal(opened.at(-1).sessionId, undefined);
  assert.match(prompts.at(-1).prompt[0].text, /Rubato conversation history/);
});

test('official ACP turn-fork falls back to fresh session/new on fork error, step-rewind tool cut, or unfinished turn', async t => {
  const sessionManager = manager();
  const opened = [];
  const prompts = [];
  let failFork = false;
  let failPrompt = false;
  let msgSeq = 0;
  let endpoint;

  const route = createCompanionAgyProvider({
    sessionManager,
    account: { home: '/tmp', profile: '/tmp/test-agy', model: HYDROGEN },
    companionId: 'test',
    markResolved() {},
    getCurrentSystemPrompt: () => 'Stable system',
    createAssistantMessageEventStream: () => {
      let end;
      const result = new Promise(resolve => { end = resolve; });
      return { push() {}, end, result };
    },
    open: async input => {
      opened.push(input);
      if (input.forkSessionId && failFork) {
        throw new Error('Session not found: ' + input.forkSessionId);
      }
      let currentSessionId = input.forkSessionId ? `fork-${opened.length}` : (input.sessionId ?? `native-${opened.length}`);
      return {
        get sessionId() { return currentSessionId; },
        closed: false,
        close() { this.closed = true; },
        async fork() {
          if (failFork) throw new Error('Antigravity does not support session/fork');
          currentSessionId = `fork-${opened.length}`;
          return { sessionId: currentSessionId };
        },
        async prompt(req) {
          prompts.push(req.prompt);
          if (failPrompt) throw new Error('Turn failed mid-flight');
          await endpoint.executeTool('reply', { text: 'Delivered' }, {});
          req.onUpdate({
            sessionUpdate: 'agent_message_chunk',
            messageId: `step-${++msgSeq}`,
            content: { type: 'text', text: 'Done' },
          });
        },
      };
    },
  });
  t.after(() => route.close());
  const runTurn = async (text) => {
    if (text !== undefined) sessionManager.user(text);
    const messages = sessionManager.getBranch().flatMap(entry => entry.type === 'message' ? [entry.message] : []);
    const s = route.config.streamSimple(route.config.models[0], { messages }, {
      providerExecCwd: '/tmp',
      providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'Sent' }] }),
      providerOpenSessionMcp: async input => {
        endpoint = input;
        return { url: 'http://127.0.0.1/mcp', headers: [{ value: 'Bearer fixture' }], close() {} };
      },
    });
    const out = await s.result;
    await new Promise(resolve => setImmediate(resolve));
    return out;
  };

  assert.equal((await runTurn('First')).stopReason, 'stop');
  const afterFirst = sessionManager.getBranch().length;
  assert.equal((await runTurn('Second')).stopReason, 'stop');

  // 1. Fork failure falls back cleanly to fresh session/new + transcript bootstrap.
  failFork = true;
  sessionManager.rewind(afterFirst);
  assert.equal((await runTurn('Fallback branch')).stopReason, 'stop');
  assert.equal(opened.at(-1).forkSessionId, undefined);
  assert.equal(opened.at(-1).sessionId, undefined);
  assert.match(prompts.at(-1)[0].text, /Rubato conversation history/);
  assert.equal(prompts.at(-1).at(-1).text, 'Fallback branch');
  failFork = false;

  // 2. Step-rewind Continue (branch ends on toolResult) skips turn-fork and uses transcript bootstrap.
  const afterFallback = sessionManager.getBranch().length;
  assert.equal((await runTurn('Extra turn')).stopReason, 'stop');
  sessionManager.rewind(afterFallback);
  sessionManager.message({ role: 'toolResult', toolCallId: 'tc-1', toolName: 'reply', content: [{ type: 'text', text: 'Sent' }] });
  assert.equal((await runTurn(undefined)).stopReason, 'stop');
  assert.equal(opened.at(-1).forkSessionId, undefined);
  assert.match(prompts.at(-1)[0].text, /Rubato conversation history/);

  // 3. Unfinished turn (phase: pending) strips prior forkMessageId so rewinding onto it never forks stale state.
  failPrompt = true;
  assert.equal((await runTurn('Will fail')).stopReason, 'error');
  const failedCheckpoint = sessionManager.getBranch().at(-1);
  assert.equal(failedCheckpoint.data.phase, 'pending');
  assert.equal(failedCheckpoint.data.forkMessageId, undefined);
  const afterFailed = sessionManager.getBranch().length;
  failPrompt = false;
  assert.equal((await runTurn('After fail')).stopReason, 'stop');
  sessionManager.rewind(afterFailed);
  assert.equal((await runTurn('Retry after fail')).stopReason, 'stop');
  assert.equal(opened.at(-1).forkSessionId, undefined);
  assert.match(prompts.at(-1)[0].text, /Rubato conversation history/);
});


test('ACP sends the real first meeting in the chosen language, delivers reply, then drops the guide in the same room', async t => {
  const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { activateSettlement, settlementRow } = await import('../../companion/presentations.mjs');
  const { wakeSeedText } = await import('../../companion/control-tower.mjs');
  const { replaceSystemPrompt } = await import('../../rubato-pi/src/system-prompt.mjs');
  const { createCompanionHomeFactories } = await import('../../pi-runtime/features/companion-home/index.mjs');
  const HOME = mkdtempSync(path.join(tmpdir(), 'acp-first-week-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const env = { HOME, RUBATO_HOME: HOME, RUBATO_COMPANION_ID: 'segno', RUBATO_PROMPTS_DIR: path.resolve(import.meta.dirname, '../../prompts') };
  writeFileSync(path.join(HOME, 'onboarding.json'), JSON.stringify({ handoff: { language: 'ko', imported: { skills: 1 } } }));
  activateSettlement(env, []);
  const firstMeeting = settlementRow(env, { event: 'open' });
  const seed = wakeSeedText({ mode: 'fresh', now: Date.now(), env, firstMeeting, defaultsDir: path.join(env.RUBATO_PROMPTS_DIR, 'companion') });
  const tools = {};
  createCompanionHomeFactories({ env })[0].factory({ registerTool: tool => { tools[tool.name] = tool; }, on() {}, sendMessage() {} });
  const f = fixture(t, { executeTool: (name, args) => tools[name].execute('acp', args) });
  const prompt = () => replaceSystemPrompt('', 'companion', { env, skillDirs: [] });
  f.system = prompt();
  f.sessionManager.wake(seed);
  assert.equal((await f.stream(f.messages())).stopReason, 'stop');
  assert.match(f.opened[0].systemPrompt, /"companion-first-week"/);
  const firstMeetingText = readFileSync(path.join(env.RUBATO_PROMPTS_DIR, 'companion', 'wake-first-meeting.pi.md'), 'utf8').trim();
  const promptText = f.prompts[0][0].text;
  const meetingIdx = promptText.indexOf(firstMeetingText);
  const langIdx = promptText.indexOf('## User language\nko');
  const dataIdx = promptText.indexOf('## Onboarding (data)');
  assert.ok(meetingIdx >= 0, 'includes wake-first-meeting.pi.md');
  assert.ok(langIdx > meetingIdx, '## User language follows first meeting');
  assert.ok(dataIdx > langIdx, '## Onboarding (data) follows user language');
  assert.equal(f.calls[0].name, 'reply');
  assert.equal(settlementRow(env).state.firstGreetingDelivered, true);
  settlementRow(env, { event: 'patch', patch: { graduate: true } });
  f.system = prompt();
  assert.equal((await f.turn('Next')).stopReason, 'stop');
  assert.doesNotMatch(f.opened.at(-1).systemPrompt, /"companion-first-week"/);
});

test('transcriptPrompt remains backward-compatible with legacy combined context-window + restoration carriers', () => {
  const legacyCarrier = {
    role: 'user',
    content: [
      '<rubato_context_window_v1>',
      JSON.stringify({ v: 1, windowId: '01legacy', firstWindowId: '01first', hint: 'Legacy hint' }),
      '</rubato_context_window_v1>',
      '<rubato_restoration_v1>',
      '{"item_id":"old","text":"old inline dump"}',
      '</rubato_restoration_v1>',
    ].join('\n'),
  };
  const [carrierBlock, inputBlock] = transcriptPrompt([legacyCarrier, { role: 'user', content: 'Actual follow-up' }]);
  assert.match(carrierBlock.text, /^<rubato_context_window_v1>/);
  assert.match(carrierBlock.text, /<\/rubato_restoration_v1>$/);
  assert.equal(inputBlock.text, 'Actual follow-up');
  assert.doesNotMatch(inputBlock.text, /Rubato conversation history/);
});

test('transcriptPrompt neutralizes rollover read-directive on mid-window re-bootstrap after completed assistant turn', () => {
  const rolloverCarrier = {
    role: 'user',
    content: [
      '<rubato_context_window_v1>',
      JSON.stringify({
        firstWindowId: '01first',
        previousWindowId: '01prev',
        windowId: '01curr',
        number: 3,
        hint: 'Fresh context window of an ongoing conversation (previous window 01prev). Before answering, read "now.md" and "user.md" with notes_read_file.',
      }),
      '</rubato_context_window_v1>',
    ].join('\n'),
  };
  // Turn 1 of Window 3 (no assistant turn yet): rollover hint stays intact.
  const turn1 = transcriptPrompt([rolloverCarrier, { role: 'user', content: 'First message in W3' }]);
  assert.match(turn1[0].text, /Before answering, read \\"now\.md\\" and \\"user\.md\\"/);

  // Mid-window re-bootstrap (assistant turn already completed in W3): rollover hint is neutralized.
  const midWindow = transcriptPrompt([
    rolloverCarrier,
    { role: 'user', content: 'First message in W3' },
    { role: 'assistant', content: [{ type: 'text', text: 'Done with turn 1' }] },
    { role: 'user', content: 'Follow-up 1 hour later' },
  ]);
  assert.match(midWindow[0].text, /^<rubato_context_window_v1>/);
  assert.doesNotMatch(midWindow[0].text, /Before answering, read/);
  assert.match(midWindow[0].text, /do not treat this as a fresh window rollover/);
  assert.match(midWindow[1].text, /Done with turn 1/);
  assert.equal(midWindow[2].text, 'Follow-up 1 hour later');
});

for (const ordinary of [true, false]) {
  test(`ACP ordinary=${ordinary}: tool-result continuation after live steer reuses ready session and preserves trailing reminder`, async t => {
    const { BYTE_NUDGE_TEXT, reminderMessage } = await import('../../rubato-pi/src/context-notes/reminder.mjs');
    const f = fixture(t, { provider: { ordinary } });
    const reply = await f.turn('Task');
    assert.equal(reply.stopReason, 'stop');
    const steeredId = f.sessionManager.user('Live steering note');
    f.route.markSteered(steeredId);
    f.sessionManager.message(reply);
    f.sessionManager.message({ role: 'toolResult', toolCallId: 'tc-1', toolName: 'bash', content: [{ type: 'text', text: 'done' }] });
    const byteReminder = reminderMessage({ data: { text: BYTE_NUDGE_TEXT } });
    const resumed = await f.stream([...f.messages(), byteReminder]);
    assert.equal(resumed.stopReason, 'stop');
    assert.equal(f.opened.length, 1, 'keeps the ready live session without resetting');
    assert.equal(f.prompts.length, 2);
    assert.match(f.prompts[1][0].text, /Continue from the latest tool results/);
    assert.equal(f.prompts[1][1]?.text, BYTE_NUDGE_TEXT);
  });
}

test('transcriptPrompt does not neutralize on failed/evicted turns and warns when latest >180K result is omitted', () => {
  const rolloverCarrier = {
    role: 'user',
    content: [
      '<rubato_context_window_v1>',
      JSON.stringify({
        firstWindowId: '01first',
        previousWindowId: '01prev',
        windowId: '01curr',
        number: 1,
        hint: 'Fresh context window of an ongoing conversation (previous window 01prev). Before answering, read "handoff.md" with notes_read_file.',
      }),
      '</rubato_context_window_v1>',
    ].join('\n'),
  };
  // Failed assistant turn must NOT neutralize the rollover carrier.
  const failed = transcriptPrompt([
    rolloverCarrier,
    { role: 'user', content: 'First question' },
    { role: 'assistant', stopReason: 'error', content: [] },
    { role: 'user', content: 'Retry' },
  ]);
  assert.match(failed[0].text, /Before answering, read \\"handoff\.md\\"/);

  // Companion new-window carrier (number=0, previousWindowId=null) DOES neutralize after a completed turn.
  const compCarrier = {
    role: 'user',
    content: [
      '<rubato_context_window_v1>',
      JSON.stringify({
        firstWindowId: '01first',
        previousWindowId: null,
        windowId: '01first',
        number: 0,
        hint: 'Fresh context window of an ongoing conversation. Before answering, read "handoff.md" with notes_read_file.',
      }),
      '</rubato_context_window_v1>',
    ].join('\n'),
  };
  const compResumed = transcriptPrompt([
    compCarrier,
    { role: 'user', content: 'Start' },
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Completed reply' }] },
    { role: 'user', content: 'Next' },
  ]);
  assert.match(compResumed[0].text, /do not treat this as a fresh window rollover/);

  // Single >180K tool result evicted completely must warn to use session_read, not claim it is "above".
  const oversized = transcriptPrompt([
    rolloverCarrier,
    { role: 'user', content: 'Inspect giant output' },
    { role: 'toolResult', toolName: 'bash', content: [{ type: 'text', text: 'Z'.repeat(200_000) }] },
  ]);
  assert.match(oversized.at(-1).text, /exceeded the inline history replay limit/);
  assert.match(oversized.at(-1).text, /session_read/);
});

test('session key ignores instanceId returned by resolveCompanionAgy so existing AGY checkpoints survive rewind', async (t) => {
  const preUpdateAccount = { home: '/tmp/home', profile: '/tmp/profile', isolated: true, command: '/usr/bin/agy', model: 'gemini-helium' };
  const updatedAccount = { instanceId: 'agy-rubato-lead-sub', ...preUpdateAccount };
  const run = async (account, branchEntries, allEntries) => {
    const recorded = [];
    const opened = [];
    const route = createCompanionAgyProvider({
      account,
      ordinary: true,
      companionId: 'owner-1',
      modelId: 'gemini-helium',
      markResolved() {},
      resolveAccount: async () => account,
      createAssistantMessageEventStream: () => {
        let end;
        const result = new Promise(resolve => { end = resolve; });
        return { push() {}, end, result };
      },
      getCurrentSystemPrompt: () => 'SYS',
      sessionManager: {
        getSessionId: () => 'owner-1',
        getBranch: () => branchEntries,
        getEntries: () => allEntries,
        appendCustomEntry: (customType, data) => {
          recorded.push({ id: `cp-${recorded.length}`, type: 'custom', customType, data });
        },
      },
      open: async (opts) => {
        opened.push({ sessionId: opts.sessionId, forkSessionId: opts.forkSessionId, forkMessageId: opts.forkMessageId });
        return {
          sessionId: opts.forkSessionId ? 'forked-sid' : 'orig-sid',
          closed: false,
          prompt: async (input) => {
            input.onUpdate({ sessionUpdate: 'agent_message_chunk', messageId: 'step-2', content: { type: 'text', text: 'ok' } });
            return { stopReason: 'end_turn', messageId: 'step-2' };
          },
          close() {},
        };
      },
    });
    t.after(() => route.close());
    const stream = route.config.streamSimple(
      route.config.models[0],
      { messages: branchEntries.filter(e => e.type === 'message').map(e => e.message), tools: [] },
      {
        providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1:1/mcp', headers: [{ value: 'Bearer fixture' }], close() {} }),
        providerExecuteTool: async () => ({}),
        providerExecCwd: '/tmp/cwd',
        providerNativeReadAllowed: () => true,
      },
    );
    await stream.result;
    return { recorded, opened };
  };

  const entries = [
    { id: 'u1', type: 'message', message: { role: 'user', content: 'turn 1' } },
    { id: 'a1', type: 'message', message: { role: 'assistant', provider: 'rubato-companion-acp-ordinary', model: 'gemini-helium', content: [{ type: 'text', text: 'reply 1' }] } },
    { id: 'u2', type: 'message', message: { role: 'user', content: 'turn 2' } },
  ];
  // First turn using pre-update account shape (without instanceId) writes checkpoint key.
  const first = await run(preUpdateAccount, [entries[0], entries[1]], [entries[0], entries[1]]);
  const cp1 = first.recorded.find(e => e.data?.phase === 'ready');
  assert.ok(cp1, 'expected ready checkpoint from pre-update run');

  // Rewind branch after a later turn exists, now using updated account shape (with instanceId).
  const cpLater = { id: 'cp-later', type: 'custom', customType: 'rubato.companion-agy-session', data: { ...cp1.data, submitted: 'u-later', forkMessageId: 'step-9' } };
  const branchAfterRewind = [entries[0], entries[1], cp1, entries[2]];
  const allEntries = [entries[0], entries[1], cp1, cpLater, entries[2]];
  const second = await run(updatedAccount, branchAfterRewind, allEntries);
  const cp2 = second.recorded.find(e => e.data?.phase === 'ready');
  assert.ok(cp2, 'expected ready checkpoint from updated run');
  assert.equal(cp2.data.key, cp1.data.key, 'checkpoint key must remain identical after adding instanceId');
  assert.equal(second.opened.at(-1)?.forkSessionId, 'orig-sid', 'rewind should fork the existing native session instead of starting fresh');
  assert.equal(second.opened.at(-1)?.forkMessageId, 'step-2');
});
