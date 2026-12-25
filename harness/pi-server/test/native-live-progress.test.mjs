import assert from 'node:assert/strict';
import test from 'node:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installNativeLiveProgress } from '../src/native-live-progress.mjs';
import { createInnerReader } from '../../t3-integration/src/companion/inner.mjs';

function createMockNativeRuntime(sessionFile, { initialLeafId = null } = {}) {
  const listeners = new Set();
  let leafId = initialLeafId;
  let nextId = 1;
  let aborted = 0;
  let disposed = 0;

  const sessionManager = {
    getSessionFile: () => sessionFile,
    getLeafId: () => leafId,
    setLeafId: (id) => { leafId = id; },
    appendMessage: (message) => {
      const id = `e${nextId++}`;
      const entry = { id, parentId: leafId, type: 'message', timestamp: new Date(message.timestamp ?? Date.now()).toISOString(), message };
      appendFileSync(sessionFile, `${JSON.stringify(entry)}\n`);
      leafId = id;
      return id;
    },
  };

  const session = {
    sessionManager,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit(event) {
      for (const fn of [...listeners]) fn(event);
      // Mirror Pi AgentSession._handleAgentEvent: message_end commits right after listeners run.
      if (event.type === 'message_end' && event.message) {
        sessionManager.appendMessage(event.message);
      }
    },
    async abort() {
      aborted += 1;
    },
  };

  const runtime = {
    session,
    dispose() {
      disposed += 1;
    },
  };

  return {
    runtime,
    session,
    sessionManager,
    stats: () => ({ aborted, disposed, listeners: listeners.size }),
  };
}

test('native session writes debounced thinking, immediate tool start/end, and cleans up .live.json on agent_end', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-native-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessionFile = path.join(dir, '2026-12-25T00-00-00-000Z_native-1.jsonl');
  const liveFile = `${sessionFile}.live.json`;
  writeFileSync(sessionFile, '');

  const mock = createMockNativeRuntime(sessionFile);
  const u1 = mock.sessionManager.appendMessage({ role: 'user', content: 'check status', timestamp: 1000 });

  let clock = 2000;
  const handle = installNativeLiveProgress(mock.runtime, { debounceMs: 25, now: () => clock });

  // 1. Streaming thinking_delta writes debounced .live.json matching AGY ACP schema.
  mock.session.emit({ type: 'agent_start' });
  mock.session.emit({ type: 'turn_start' });
  const partial = { role: 'assistant', timestamp: 2000, content: [{ type: 'thinking', thinking: 'Checking ' }] };
  mock.session.emit({ type: 'message_start', message: { role: 'assistant', timestamp: 2000, content: [] } });
  mock.session.emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', delta: 'Checking ', partial },
    message: partial,
  });
  // Still within debounce window: next delta coalesces into one write.
  const partial2 = { role: 'assistant', timestamp: 2000, content: [{ type: 'thinking', thinking: 'Checking files...' }] };
  clock = 2010;
  mock.session.emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', delta: 'files...', partial: partial2 },
    message: partial2,
  });

  await new Promise((r) => setTimeout(r, 50));
  await handle.whenIdle();

  const thinkingSnap = JSON.parse(await readFile(liveFile, 'utf8'));
  assert.equal(thinkingSnap.branchLeafId, u1);
  assert.equal(thinkingSnap.updatedAt, 2010);
  assert.equal(thinkingSnap.entries.length, 1);
  assert.match(thinkingSnap.entries[0].id, /^live-[0-9a-f]{8}-a$/);
  assert.equal(thinkingSnap.entries[0].message.role, 'assistant');
  assert.equal(thinkingSnap.entries[0].message.timestamp, 2000);
  assert.deepEqual(thinkingSnap.entries[0].message.content, [{ type: 'thinking', thinking: 'Checking files...' }]);

  // 2. Assistant message ends with a tool call (committed to .jsonl), then tool_execution_start writes immediately.
  const assistantWithTool = {
    role: 'assistant',
    timestamp: 2000,
    content: [
      { type: 'thinking', thinking: 'Checking files...' },
      { type: 'toolCall', id: 'tc-1', name: 'read', arguments: { path: 'src/app.mjs' } },
    ],
  };
  mock.session.emit({ type: 'message_end', message: assistantWithTool });
  const a1 = mock.sessionManager.getLeafId();
  assert.notEqual(a1, u1);

  clock = 2100;
  mock.session.emit({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'read', args: { path: 'src/app.mjs' } });
  await handle.whenIdle();

  const toolStartSnap = JSON.parse(await readFile(liveFile, 'utf8'));
  assert.equal(toolStartSnap.branchLeafId, a1);
  assert.equal(toolStartSnap.updatedAt, 2100);
  assert.ok(toolStartSnap.entries[0].message.content.some((b) => b.type === 'toolCall' && b.id === 'tc-1' && b.name === 'read'));

  // 3. tool_execution_end appends live toolResult immediately.
  clock = 2200;
  mock.session.emit({
    type: 'tool_execution_end',
    toolCallId: 'tc-1',
    toolName: 'read',
    result: { content: [{ type: 'text', text: 'export const ok = true;' }] },
    isError: false,
  });
  await handle.whenIdle();

  const toolEndSnap = JSON.parse(await readFile(liveFile, 'utf8'));
  assert.equal(toolEndSnap.entries.length, 2);
  assert.match(toolEndSnap.entries[1].id, /^live-[0-9a-f]{8}-t0$/);
  assert.equal(toolEndSnap.entries[1].message.role, 'toolResult');
  assert.equal(toolEndSnap.entries[1].message.toolCallId, 'tc-1');
  assert.equal(toolEndSnap.entries[1].message.isError, false);

  // 4. agent_end cleans up .live.json and leaves no stray .tmp files.
  mock.session.emit({ type: 'agent_end', messages: [] });
  await handle.whenIdle();
  await assert.rejects(readFile(liveFile, 'utf8'), { code: 'ENOENT' });
  const files = await readdir(dir);
  assert.deepEqual(files.filter((f) => f.endsWith('.tmp') || f.endsWith('.live.json')), []);
});

test('native live progress integrates end-to-end with companion inner.live across parallel tools and multi-turn without duplicates', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-native-inner-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessionsDir = path.join(dir, 'agent', 'sessions');
  mkdirSync(sessionsDir, { recursive: true });
  const sessionId = 'segno-native';
  const sessionFile = path.join(sessionsDir, `2026-12-25T00-00-00-000Z_${sessionId}.jsonl`);
  const liveFile = `${sessionFile}.live.json`;
  writeFileSync(sessionFile, '');

  const mock = createMockNativeRuntime(sessionFile);
  const baseNow = Date.now();
  const userTs = baseNow - 5000;
  mock.sessionManager.appendMessage({ role: 'user', content: 'run tests and read config', timestamp: userTs });

  let clock = baseNow - 4000;
  const handle = installNativeLiveProgress(mock.runtime, { debounceMs: 15, now: () => clock });
  const inner = createInnerReader({ env: { RUBATO_PI_CODING_AGENT_DIR: path.join(dir, 'agent') } });

  // Phase 1: Thinking before any tool call.
  mock.session.emit({ type: 'agent_start' });
  mock.session.emit({ type: 'turn_start' });
  mock.session.emit({ type: 'message_start', message: { role: 'assistant', timestamp: clock, content: [] } });
  mock.session.emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', delta: 'Planning reads and bash' },
    message: { role: 'assistant', timestamp: clock, content: [{ type: 'thinking', thinking: 'Planning reads and bash' }] },
  });
  await new Promise((r) => setTimeout(r, 35));
  await handle.whenIdle();

  const duringThinking = await inner.live(sessionId, userTs);
  assert.equal(duringThinking.work, null);
  assert.deepEqual(duringThinking.steps, []);

  // Phase 2: Assistant commits 2 parallel tools (read + bash) to .jsonl and starts executing both.
  const assistantTs = clock;
  mock.session.emit({
    type: 'message_end',
    message: {
      role: 'assistant',
      timestamp: assistantTs,
      content: [
        { type: 'thinking', thinking: 'Planning reads and bash' },
        { type: 'toolCall', id: 'tc-read', name: 'read', arguments: { path: 'harness/config.json' } },
        { type: 'toolCall', id: 'tc-bash', name: 'bash', arguments: { command: 'npm test', description: 'Run suite' } },
      ],
    },
  });
  clock += 100;
  mock.session.emit({ type: 'tool_execution_start', toolCallId: 'tc-read', toolName: 'read', args: { path: 'harness/config.json' } });
  mock.session.emit({ type: 'tool_execution_start', toolCallId: 'tc-bash', toolName: 'bash', args: { command: 'npm test', description: 'Run suite' } });
  await handle.whenIdle();

  const bothRunning = await inner.live(sessionId, userTs);
  assert.equal(bothRunning.work, 'terminal');
  assert.deepEqual(
    bothRunning.steps.map(({ kind, act, label, running }) => ({ kind, act, label, running })),
    [
      { kind: 'file', act: 'read', label: 'config.json', running: true },
      { kind: 'terminal', act: 'run', label: 'Run suite', running: true },
    ],
  );

  // Phase 3: First tool ends while second tool is still running (parallel Pi loop has not written toolResult to .jsonl yet).
  clock += 150;
  mock.session.emit({
    type: 'tool_execution_end',
    toolCallId: 'tc-read',
    toolName: 'read',
    result: { content: [{ type: 'text', text: '{"ok":true}' }] },
    isError: false,
  });
  await handle.whenIdle();

  const oneFinished = await inner.live(sessionId, userTs);
  assert.equal(oneFinished.work, 'terminal');
  assert.deepEqual(
    oneFinished.steps.map(({ kind, act, label, running }) => ({ kind, act, label, running })),
    [
      { kind: 'file', act: 'read', label: 'config.json', running: false },
      { kind: 'terminal', act: 'run', label: 'Run suite', running: true },
    ],
  );

  // Phase 4: Second tool ends, toolResults commit to .jsonl, turn_end cleans up .live.json.
  clock += 200;
  mock.session.emit({
    type: 'tool_execution_end',
    toolCallId: 'tc-bash',
    toolName: 'bash',
    result: { content: [{ type: 'text', text: 'ok' }] },
    isError: false,
  });
  await handle.whenIdle();

  const bothFinishedMidTurn = await inner.live(sessionId, userTs);
  assert.equal(bothFinishedMidTurn.work, null);
  assert.deepEqual(
    bothFinishedMidTurn.steps.map(({ label, running }) => [label, running]),
    [['config.json', false], ['Run suite', false]],
  );

  mock.session.emit({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'tc-read', toolName: 'read', content: [{ type: 'text', text: '{"ok":true}' }], isError: false, timestamp: clock - 200 } });
  mock.session.emit({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'tc-bash', toolName: 'bash', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: clock } });
  mock.session.emit({ type: 'turn_end', message: {}, toolResults: [] });
  await handle.whenIdle();
  await assert.rejects(readFile(liveFile, 'utf8'), { code: 'ENOENT' });

  // Phase 5: Turn 2 thinking + reply tool, then agent_end.
  clock += 100;
  mock.session.emit({ type: 'turn_start' });
  mock.session.emit({ type: 'message_start', message: { role: 'assistant', timestamp: clock, content: [] } });
  mock.session.emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', delta: 'Ready to answer' },
    message: { role: 'assistant', timestamp: clock, content: [{ type: 'thinking', thinking: 'Ready to answer' }] },
  });
  await new Promise((r) => setTimeout(r, 35));
  await handle.whenIdle();

  const turn2Thinking = await inner.live(sessionId, userTs);
  assert.equal(turn2Thinking.work, null);
  assert.deepEqual(
    turn2Thinking.steps.map(({ label, running }) => [label, running]),
    [['config.json', false], ['Run suite', false]],
  );

  mock.session.emit({ type: 'agent_end', messages: [] });
  await handle.whenIdle();
  await assert.rejects(readFile(liveFile, 'utf8'), { code: 'ENOENT' });
});

test('abort and dispose remove .live.json even when agent_end never fires', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-native-abort-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessionFile = path.join(dir, '2026-12-25T00-00-00-000Z_abort.jsonl');
  const liveFile = `${sessionFile}.live.json`;
  writeFileSync(sessionFile, '');

  const mock = createMockNativeRuntime(sessionFile);
  const handle = installNativeLiveProgress(mock.runtime, { debounceMs: 10 });

  mock.session.emit({ type: 'tool_execution_start', toolCallId: 'tc-a', toolName: 'bash', args: { command: 'sleep 10' } });
  await handle.whenIdle();
  assert.ok(JSON.parse(await readFile(liveFile, 'utf8')).entries.length === 1);

  await mock.session.abort();
  await assert.rejects(readFile(liveFile, 'utf8'), { code: 'ENOENT' });
  assert.equal(mock.stats().aborted, 1);

  // Second in-flight turn torn down by dispose()
  mock.session.emit({ type: 'tool_execution_start', toolCallId: 'tc-b', toolName: 'bash', args: { command: 'sleep 10' } });
  await handle.whenIdle();
  assert.ok(JSON.parse(await readFile(liveFile, 'utf8')).entries.length === 1);

  mock.runtime.dispose();
  await handle.whenIdle();
  await assert.rejects(readFile(liveFile, 'utf8'), { code: 'ENOENT' });
  assert.equal(mock.stats().disposed, 1);
  assert.equal(mock.stats().listeners, 0);
});

test('AGY ACP path is never clobbered or unlinked while managed externally, and switching back to native resumes recording', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-native-agy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sessionFile = path.join(dir, '2026-12-25T00-00-00-000Z_switch.jsonl');
  const liveFile = `${sessionFile}.live.json`;
  writeFileSync(sessionFile, '');

  const mock = createMockNativeRuntime(sessionFile);
  let agyActive = true;
  const handle = installNativeLiveProgress(mock.runtime, {
    isManagedExternally: () => agyActive,
    debounceMs: 10,
  });

  const agyPayload = { updatedAt: Date.now(), branchLeafId: null, entries: [{ id: 'live-agy-a', type: 'message', timestamp: 5000, message: { role: 'assistant', timestamp: 5000, content: [{ type: 'thinking', thinking: 'AGY owns this' }] } }] };
  await writeFile(liveFile, JSON.stringify(agyPayload), 'utf8');

  // Emit every native lifecycle event while AGY ACP is active: AGY's .live.json must remain untouched.
  mock.session.emit({ type: 'message_start', message: { role: 'assistant', timestamp: 6000, content: [] } });
  mock.session.emit({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', delta: 'native should stay quiet' },
    message: { role: 'assistant', timestamp: 6000, content: [{ type: 'thinking', thinking: 'native should stay quiet' }] },
  });
  mock.session.emit({ type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'bash', args: { command: 'echo hi' } });
  mock.session.emit({ type: 'tool_execution_end', toolCallId: 'tc-1', toolName: 'bash', result: { content: [] }, isError: false });
  mock.session.emit({ type: 'agent_end', messages: [] });
  await mock.session.abort();
  await new Promise((r) => setTimeout(r, 30));
  await handle.whenIdle();

  const preserved = JSON.parse(await readFile(liveFile, 'utf8'));
  assert.equal(preserved.entries[0].id, 'live-agy-a');
  assert.equal(preserved.entries[0].message.content[0].thinking, 'AGY owns this');

  // Even if AGY route closes before native dispose runs, native cleanup never unlinks a sidecar it did not write.
  const mock2 = createMockNativeRuntime(sessionFile);
  let agyActive2 = true;
  const handle2 = installNativeLiveProgress(mock2.runtime, { isManagedExternally: () => agyActive2, debounceMs: 10 });
  agyActive2 = false;
  mock2.runtime.dispose();
  await handle2.whenIdle();
  assert.equal(JSON.parse(await readFile(liveFile, 'utf8')).entries[0].id, 'live-agy-a');

  // Switch back to a native model: native live progress now records and cleans up cleanly.
  agyActive = false;
  mock.session.emit({ type: 'tool_execution_start', toolCallId: 'tc-native', toolName: 'read', args: { path: 'README.md' } });
  await handle.whenIdle();

  const nativeSnap = JSON.parse(await readFile(liveFile, 'utf8'));
  assert.ok(nativeSnap.entries[0].message.content.some((b) => b.type === 'toolCall' && b.id === 'tc-native'));

  mock.session.emit({ type: 'agent_end', messages: [] });
  await handle.whenIdle();
  await assert.rejects(readFile(liveFile, 'utf8'), { code: 'ENOENT' });
});
