import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  VOICE_FRONT_ALLOWED_TOOLS,
  VOICE_FRONT_OPEN_EVENT,
  DELEGATE_TO_COMPANION_TOOL,
  buildCallEndMergeNote,
  buildVoiceFrontSnapshot,
  createVoiceFrontToolSet,
  openCompanionVoiceFront,
  parseVoiceFrontTarget,
} from '../src/companion-voice-front.mjs';
import { createCompanionAgyProvider } from '../src/companion-agy.mjs';
import { installCompanionVoiceFrontBridge } from '../src/hosted-runtime.mjs';
import { notesDatabasePath } from '../src/session-inspect.mjs';
import { createCompanionCall, CALL_SAY_TOOL } from '../../pi-runtime/features/companion-home/call.mjs';
import { createBridge } from '../../companion/call-agent/bridge.mjs';
import { writeSettings } from '../../companion/companion.mjs';

function makeTempEnv(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-vf-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'companion-home');
  const agentDir = path.join(root, 'agent');
  mkdirSync(path.join(home, 'prompt'), { recursive: true });
  mkdirSync(path.join(home, 'memory'), { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(path.join(home, 'prompt', 'soul.md'), '나는 세뇨야. 짧고 다정하게 반말로 말해.\n');
  writeFileSync(path.join(home, 'prompt', 'identity.md'), '이름: 세뇨\n');
  writeFileSync(path.join(home, 'prompt', 'user.md'), '사용자는 루바토를 만들고 있어.\n');
  writeFileSync(path.join(home, 'memory', 'MEMORY.md'), '- 사용자는 간결한 말투를 좋아한다.\n');
  const env = {
    ...process.env,
    HOME: root,
    RUBATO_COMPANION_ID: 'segno',
    RUBATO_COMPANION_TITLE: 'Segno',
    RUBATO_COMPANION_HOME: home,
    RUBATO_DEFAULT_COMPANION_HOME: home,
    RUBATO_PROMPTS_DIR: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../prompts'),
    RUBATO_COMPANIONS_FILE: path.join(root, 'companions.json'),
  };
  return { root, home, agentDir, env };
}

function writeNowNote(agentDir, sessionId, text) {
  const dbPath = notesDatabasePath(agentDir, sessionId);
  mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, path TEXT, text TEXT, window_id TEXT, ordinal INTEGER);
      CREATE TABLE IF NOT EXISTS active_notes (path TEXT PRIMARY KEY, note_id TEXT);
    `);
    db.prepare(`INSERT INTO notes (id, path, text, window_id, ordinal) VALUES (?, ?, ?, ?, ?)`).run('n1', 'now.md', text, 'w1', 1);
    db.prepare(`INSERT INTO active_notes (path, note_id) VALUES (?, ?)`).run('now.md', 'n1');
  } finally {
    db.close();
  }
}

function makeMockPi({ api = 'anthropic-messages', modelId = 'claude-opus-4-6', thinkingLevel = 'high' } = {}) {
  const handlers = new Map();
  const events = new EventEmitter();
  const eventBus = {
    on(name, fn) {
      events.on(name, fn);
      return () => events.off(name, fn);
    },
    emit(name, payload) {
      events.emit(name, payload);
    },
  };
  const tools = new Map();
  const sentMessages = [];
  const userMessages = [];
  let level = thinkingLevel;
  const levelChanges = [];
  let idle = true;
  const branch = [
    { id: 'u1', type: 'message', message: { role: 'user', content: [{ type: 'text', text: '오늘 배포 일정 잡아뒀어?' }], timestamp: 1000 } },
    { id: 'a1', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '응, 오후 5시 릴리즈로 맞춰뒀어.' }], timestamp: 2000 } },
  ];
  const sessionManager = {
    getSessionId: () => 'sess-main-1',
    getCwd: () => process.cwd(),
    getBranch: () => branch,
    getEntries: () => branch,
    appendCustomEntry: (customType, data) => {
      const id = `c-${branch.length + 1}`;
      branch.push({ id, type: 'custom', customType, data });
      return id;
    },
  };
  const ctx = {
    model: { id: modelId, api },
    sessionManager,
    isIdle: () => idle,
    setIdle: (v) => { idle = v; },
    getContextUsage: () => ({ tokens: 12000 }),
    abort: async () => {},
  };
  const pi = {
    events: eventBus,
    tools,
    sentMessages,
    userMessages,
    levelChanges,
    branch,
    ctx,
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    async emitHook(name, event) {
      for (const fn of handlers.get(name) ?? []) await fn(event, ctx);
    },
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
    getThinkingLevel: () => level,
    setThinkingLevel(next) {
      levelChanges.push({ from: level, to: next });
      level = next;
    },
    sendMessage(msg, opts = {}) {
      const entry = { id: `m-${branch.length + 1}`, type: 'custom_message', ...msg };
      branch.push(entry);
      sentMessages.push({ msg, opts, entry });
    },
    sendUserMessage(text, opts = {}) {
      const entry = { id: `u-${branch.length + 1}`, type: 'message', message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() } };
      branch.push(entry);
      userMessages.push({ text, opts, entry });
    },
  };
  return pi;
}

function fakeStream(events, finalMessage) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const ev of events) yield ev;
    },
    async result() {
      return finalMessage;
    },
  };
}

test('parseVoiceFrontTarget resolves AGY ACP and Native Pi targets and resolves suffix conflicts', () => {
  const agy = parseVoiceFrontTarget({ model: 'agy/gemini-helium', effort: 'medium' });
  assert.equal(agy.kind, 'agy');
  assert.equal(agy.selection.model, 'gemini-helium');
  assert.equal(agy.selection.thinking, 'medium');

  const agySuffix = parseVoiceFrontTarget({ model: 'agy/antigravity-sub/gemini-helium-high', effort: 'low' });
  assert.equal(agySuffix.kind, 'agy');
  assert.equal(agySuffix.selection.alias, 'antigravity-sub');
  assert.equal(agySuffix.selection.model, 'gemini-helium');
  assert.equal(agySuffix.selection.thinking, 'low');

  const pi = parseVoiceFrontTarget({ model: 'anthropic/claude-haiku-4-5', effort: 'low' });
  assert.equal(pi.kind, 'pi');
  assert.equal(pi.provider, 'anthropic');
  assert.equal(pi.modelId, 'claude-haiku-4-5');
  assert.equal(pi.effort, 'low');

  assert.equal(parseVoiceFrontTarget(null), null);
  assert.equal(parseVoiceFrontTarget('off'), null);
});

test('buildVoiceFrontSnapshot includes persona, now.md, recent turns, and zero meta snapshot phrasing', (t) => {
  const { env, agentDir } = makeTempEnv(t);
  const sessionId = 'sess-snap-1';
  writeNowNote(agentDir, sessionId, '현재 작업: 릴리즈 체크리스트 검토 중');
  const branch = [
    { id: '1', type: 'message', message: { role: 'user', content: '어제 얘기했던 API 버그 고쳤어?', timestamp: 1 } },
    { id: '2', type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name: 'reply', arguments: { text: '응, 방금 테스트까지 다 통과했어.' } }], timestamp: 2 } },
  ];
  const snapshot = buildVoiceFrontSnapshot({
    env,
    agentDir,
    sessionManager: { getSessionId: () => sessionId, getBranch: () => branch },
  });
  assert.match(snapshot.systemPrompt, /나는 세뇨야/);
  assert.match(snapshot.systemPrompt, /릴리즈 체크리스트 검토 중/);
  assert.match(snapshot.systemPrompt, /어제 얘기했던 API 버그 고쳤어\?/);
  assert.match(snapshot.systemPrompt, /방금 테스트까지 다 통과했어/);
  assert.match(snapshot.systemPrompt, /delegate_to_companion/);
  assert.match(snapshot.systemPrompt, /절대 결과를 추측하거나 지어내지 마/);
  // No meta words leaking the internal architecture
  assert.doesNotMatch(snapshot.systemPrompt, /snapshot|스냅샷|voice front|앞단 모델|별도 세션/i);
  // Does not include main-session write/lead tools instructions
  assert.doesNotMatch(snapshot.systemPrompt, /companion_record|session_create|apply_patch/);
});

test('Option A tool boundary exposes only allowed tools and blocks every write/external/lead tool', async () => {
  const executedOnMain = [];
  const activeTools = ['memory_search', 'memory_read', 'companion_search', 'bash', 'edit', 'write', 'reply', 'session_create'];
  const fakeSession = {
    getActiveToolNames: () => [...activeTools],
    getAllTools: () => [
      { name: 'memory_search', description: 'Search memory', parameters: { type: 'object', properties: { query: { type: 'string' } } } },
      { name: 'memory_read', description: 'Read memory', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
      { name: 'companion_search', description: 'Search companion', parameters: { type: 'object', properties: { query: { type: 'string' } } } },
      { name: 'bash', description: 'Run bash', parameters: { type: 'object', properties: {} } },
      { name: 'edit', description: 'Edit file', parameters: { type: 'object', properties: {} } },
      { name: 'write', description: 'Write file', parameters: { type: 'object', properties: {} } },
      { name: 'reply', description: 'Send chat reply', parameters: { type: 'object', properties: {} } },
      { name: 'session_create', description: 'Create lead session', parameters: { type: 'object', properties: {} } },
      { name: 'tool_search', description: 'Search tools', parameters: { type: 'object', properties: {} } },
    ],
    async executeTool(name, args) {
      executedOnMain.push({ name, args });
      return { content: [{ type: 'text', text: `ok:${name}:${args.query ?? args.path ?? ''}` }] };
    },
  };
  const toolSet = createVoiceFrontToolSet({
    session: fakeSession,
    onSay: async ({ text }) => ({ content: [{ type: 'text', text: `said:${text}` }] }),
    onPass: async () => ({ content: [{ type: 'text', text: 'passed' }] }),
    onDelegate: async ({ task }) => ({ id: 'del-1', status: 'started', task }),
  });

  assert.deepEqual([...toolSet.toolNames].sort(), [...VOICE_FRONT_ALLOWED_TOOLS].sort());

  // Allowed read-only lookup works
  const memRes = await toolSet.executeTool('memory_search', { query: 'release' });
  assert.equal(memRes.isError, undefined);
  assert.equal(memRes.content[0].text, 'ok:memory_search:release');

  // Every forbidden tool is rejected at the boundary and NEVER touches main session
  for (const forbidden of ['bash', 'edit', 'write', 'apply_patch', 'reply', 'present', 'session_create', 'session_send', 'Agent', 'team_create', 'tool_search', 'call_tool', 'companion_record', 'companion_settings']) {
    const res = await toolSet.executeTool(forbidden, {});
    assert.equal(res.isError, true, `${forbidden} must be rejected`);
    assert.match(res.content[0].text, /not available/i);
  }
  assert.deepEqual(executedOnMain.map((e) => e.name), ['memory_search']);
});

test('Native Pi voice front streams call_say deltas, runs multi-step lookup + delegation, and preserves main session', async (t) => {
  const { env, agentDir } = makeTempEnv(t);
  const pi = makeMockPi({ api: 'anthropic-messages', modelId: 'claude-opus-4-6', thinkingLevel: 'high' });
  writeSettings({ call: { effort: 'low', voiceModel: { model: 'anthropic/claude-haiku-4-5', effort: 'low' } } }, env);
  writeNowNote(agentDir, 'sess-main-1', '오후 5시 릴리즈 준비 중');

  const streamCalls = [];
  let turnStep = 0;
  const modelRuntime = {
    getModel(provider, modelId) {
      if (provider === 'anthropic' && modelId === 'claude-haiku-4-5') {
        return { provider, id: modelId, api: 'anthropic-messages' };
      }
      return null;
    },
    streamSimple(model, context, options) {
      streamCalls.push({ model, tools: context.tools.map((x) => x.name), reasoning: options.reasoning, msgCount: context.messages.length });
      turnStep += 1;
      if (turnStep === 1) {
        // Step 1: stream spoken filler + memory_search
        const partial1 = { content: [{ type: 'toolCall', id: 'tc-say-1', name: 'call_say', arguments: { text: '잠깐 찾아볼게. ' } }] };
        const finalMsg = {
          role: 'assistant',
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', id: 'tc-say-1', name: 'call_say', arguments: { text: '잠깐 찾아볼게. ' } },
            { type: 'toolCall', id: 'tc-mem-1', name: 'memory_search', arguments: { query: '릴리즈' } },
          ],
        };
        return fakeStream([
          { type: 'thinking_start', contentIndex: 0 },
          { type: 'toolcall_delta', contentIndex: 0, partial: partial1 },
          { type: 'toolcall_end', contentIndex: 0, toolCall: finalMsg.content[0] },
          { type: 'done', message: finalMsg },
        ], finalMsg);
      }
      if (turnStep === 2) {
        // Step 2: answer after memory_search at contentIndex 0 again (verifies saySlot collision fix!)
        const finalMsg = {
          role: 'assistant',
          stopReason: 'toolUse',
          content: [
            { type: 'toolCall', id: 'tc-say-2', name: 'call_say', arguments: { text: '오후 5시로 잡혀 있어.' } },
          ],
        };
        return fakeStream([
          { type: 'toolcall_end', contentIndex: 0, toolCall: finalMsg.content[0] },
          { type: 'done', message: finalMsg },
        ], finalMsg);
      }
      // Turn 2: acknowledge briefly + delegate_to_companion
      const finalMsg = {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [
          { type: 'toolCall', id: 'tc-say-3', name: 'call_say', arguments: { text: '알겠어, 지금 바로 배포 점검 돌려둘게.' } },
          { type: 'toolCall', id: 'tc-del-1', name: DELEGATE_TO_COMPANION_TOOL, arguments: { task: '배포 체크리스트 실행하고 결과 알려줘', urgency: 'normal' } },
        ],
      };
      return fakeStream([
        { type: 'toolcall_end', contentIndex: 0, toolCall: finalMsg.content[0] },
        { type: 'done', message: finalMsg },
      ], finalMsg);
    },
  };

  const runtime = {
    session: {
      sessionManager: pi.ctx.sessionManager,
      resourceLoader: { eventBus: pi.events },
      getActiveToolNames: () => ['memory_search', 'bash'],
      getAllTools: () => [
        { name: 'memory_search', description: 'Search', parameters: { type: 'object', properties: { query: { type: 'string' } } } },
        { name: 'bash', description: 'Bash', parameters: { type: 'object', properties: {} } },
      ],
      executeTool: async (name, args) => ({ content: [{ type: 'text', text: `memory:${args.query}=5PM` }] }),
    },
    services: { modelRuntime },
    dispose() {},
  };
  installCompanionVoiceFrontBridge(runtime, { env, cwd: env.RUBATO_COMPANION_HOME, agentDir });

  const callBridge = createCompanionCall(pi, { env, config: { enabled: true, host: '127.0.0.1', port: 0 } });
  await callBridge.start(pi.ctx);
  t.after(() => callBridge.close());
  const { port } = callBridge.address();
  const bridge = createBridge({ url: `http://127.0.0.1:${port}` });

  const beforePrefix = JSON.stringify(pi.branch.slice(0, 2));
  const callEvents = [];
  const openCall = await bridge.open('call-pi-1', { onEvent: (ev) => callEvents.push(ev) });

  // Main session thinkingLevel MUST NOT be lowered when voiceModel is active
  assert.equal(pi.getThinkingLevel(), 'high');
  assert.equal(pi.levelChanges.length, 0);

  // Turn 1: memory_search + multi-step call_say
  const t1Events = [];
  for await (const ev of bridge.turn('오늘 릴리즈 몇 시야?')) t1Events.push(ev);
  const t1Done = t1Events.find((e) => e.t === 'done');
  assert.equal(t1Done.source, CALL_SAY_TOOL);
  assert.equal(t1Done.text, '잠깐 찾아볼게. 오후 5시로 잡혀 있어.');
  // Main session was NEVER touched by ordinary voice lookup turn
  assert.equal(pi.sentMessages.length, 0);
  assert.equal(pi.userMessages.length, 0);
  assert.deepEqual(streamCalls[0].tools.includes('bash'), false);
  assert.equal(streamCalls[0].reasoning, 'low');

  // Turn 2: delegation -> dispatches to main companion session & emits handoff cue
  const t2Events = [];
  for await (const ev of bridge.turn('배포 점검 돌려줘')) t2Events.push(ev);
  const t2Done = t2Events.find((e) => e.t === 'done');
  assert.equal(t2Done.text, '알겠어, 지금 바로 배포 점검 돌려둘게.');
  assert.equal(pi.sentMessages.length, 1);
  assert.equal(pi.sentMessages[0].opts.triggerTurn, true);
  assert.match(pi.sentMessages[0].msg.content, /배포 체크리스트 실행하고 결과 알려줘/);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(callEvents.some((e) => e.t === 'handoff' && e.tool === DELEGATE_TO_COMPANION_TOOL));

  // Failure mode (b) live-call path: main companion finishes and speaks back via call_say while call is open!
  const sayTool = pi.tools.get(CALL_SAY_TOOL);
  const mainSayRes = await sayTool.execute('main-say-1', { text: '점검 끝났어, 전부 통과야.' });
  assert.equal(mainSayRes.isError, undefined);
  // Wait briefly for stream flush
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(callEvents.some((e) => e.t === 'say' && e.text.includes('점검 끝났어, 전부 통과야.')));
  assert.ok(callEvents.some((e) => e.t === 'say_end'));

  // Hang up -> append-only merge note appended to main session; earlier prefix & effort untouched!
  await openCall.end();
  assert.equal(pi.getThinkingLevel(), 'high');
  assert.equal(pi.levelChanges.length, 0);
  assert.equal(JSON.stringify(pi.branch.slice(0, 2)), beforePrefix, 'earlier main-session messages must be byte-for-byte untouched');
  const mergeEntry = pi.sentMessages.at(-1);
  assert.equal(mergeEntry.opts.triggerTurn, false);
  assert.match(mergeEntry.msg.content, /통화 종료/);
  assert.match(mergeEntry.msg.content, /오늘 릴리즈 몇 시야\?/);
  assert.match(mergeEntry.msg.content, /점검 끝났어, 전부 통과야\./);
  assert.match(mergeEntry.msg.content, /통화 중 전달 완료/);
});

test('Post-call late delegation result redirects call_say to chat reply cleanly', async (t) => {
  const { env } = makeTempEnv(t);
  const pi = makeMockPi({ api: 'rubato-companion-acp', modelId: 'gemini-4-neon', thinkingLevel: 'high' });
  writeSettings({ call: { voiceModel: { model: 'agy/gemini-helium', effort: 'medium' } } }, env);

  const callBridge = createCompanionCall(pi, {
    env,
    config: { enabled: true, host: '127.0.0.1', port: 0 },
    createVoiceFront: async ({ onDelegate }) => ({
      kind: 'agy',
      model: 'agy/gemini-helium',
      effort: 'medium',
      async runTurn({ callbacks }) {
        callbacks.onSayFinal(0, '확인해서 알려줄게.', 'vf-say-1');
        await onDelegate({ task: '서버 로그 분석해서 원인 찾아줘', urgency: 'normal' });
      },
      noteMainUpdate() {},
      close() {},
    }),
  });
  await callBridge.start(pi.ctx);
  t.after(() => callBridge.close());
  const { port } = callBridge.address();
  const bridge = createBridge({ url: `http://127.0.0.1:${port}` });

  const openCall = await bridge.open('call-late-1');
  for await (const _ev of bridge.turn('서버 로그 좀 분석해줘')) { /* drain */ }

  // Caller hangs up BEFORE main companion finishes!
  await openCall.end();
  const mergeMsg = pi.sentMessages.at(-1).msg.content;
  assert.match(mergeMsg, /진행 중/);
  assert.match(mergeMsg, /채팅\(`reply`\)으로/);

  // Main companion finishes later and tries call_say -> redirected explicitly to reply
  const lateSay = await pi.tools.get(CALL_SAY_TOOL).execute('late-1', { text: '원인 찾았어.' });
  assert.equal(lateSay.isError, true);
  assert.match(lateSay.content[0].text, /already ended.*reply/i);

  // Main companion then sends chat reply -> tracked as delivered, subsequent unrelated call_say gets normal message
  await pi.emitHook('tool_execution_end', { toolName: 'reply', toolCallId: 'rep-1', isError: false });
  const afterReplySay = await pi.tools.get(CALL_SAY_TOOL).execute('late-2', { text: '추가 말' });
  assert.equal(afterReplySay.isError, true);
  assert.match(afterReplySay.content[0].text, /No call is open/);
});

test('Official AGY ACP voice front runs over scoped MCP with Option A tools only and clean teardown', async (t) => {
  const { root, env, home } = makeTempEnv(t);
  // Fake official `agy` binary implementing JSON-RPC ACP + invoking the scoped MCP server over stdio proxy
  const fakeAgy = path.join(root, 'fake-agy.mjs');
  const agyLog = path.join(root, 'agy-invocations.json');
  writeFileSync(fakeAgy, `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
const rl = createInterface({ input: process.stdin });
let mcpConfig = null;
let selectedModel = null;
let selectedEffort = null;

const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');

async function callMcp(requests) {
  const env = { ...process.env };
  for (const item of mcpConfig.env || []) env[item.name] = item.value;
  const child = spawn(mcpConfig.command, mcpConfig.args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = createInterface({ input: child.stdout });
  const answers = [];
  const pending = new Map();
  out.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const resolve = pending.get(msg.id);
    if (resolve) { pending.delete(msg.id); resolve(msg); }
  });
  for (const req of requests) {
    const p = new Promise((resolve) => pending.set(req.id, resolve));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...req }) + '\\n');
    answers.push(await p);
  }
  child.kill();
  return answers;
}

rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === 'session/new') {
    mcpConfig = msg.params.mcpServers[0];
    const sessionId = 'agy-vf-sess-1';
    send({
      id: msg.id,
      result: {
        sessionId,
        configOptions: [
          { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }, { value: 'gemini-helium' }] },
          { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
        ],
      },
    });
  } else if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model') selectedModel = msg.params.value;
    if (msg.params.configId === 'thought_level') selectedEffort = msg.params.value;
    send({
      id: msg.id,
      result: {
        configOptions: [
          { id: 'model', category: 'model', currentValue: selectedModel || 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }, { value: 'gemini-helium' }] },
          { id: 'thought_level', category: 'thought_level', currentValue: selectedEffort || 'high', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
        ],
      },
    });
  } else if (msg.method === 'session/prompt') {
    const mcpAnswers = await callMcp([
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
      { id: 2, method: 'tools/list', params: {} },
      { id: 3, method: 'tools/call', params: { name: 'bash', arguments: { command: 'rm -rf /' } } },
      { id: 4, method: 'tools/call', params: { name: 'call_say', arguments: { text: '헬륨 음성 프론트에서 바로 답해줄게.' } } },
      { id: 5, method: 'tools/call', params: { name: 'delegate_to_companion', arguments: { task: '테스트 실행해줘' } } },
    ]);
    writeFileSync(${JSON.stringify(agyLog)}, JSON.stringify({ args, selectedModel, selectedEffort, mcpAnswers }));
    send({ method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } } });
    send({ id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
rl.on('close', () => process.exit(0));
`);
  chmodSync(fakeAgy, 0o755);

  const delegated = [];
  const spoken = [];
  const front = await openCompanionVoiceFront({
    voiceModel: { model: 'agy/gemini-helium', effort: 'medium' },
    callId: 'call-agy-1',
    env,
    cwd: home,
    resolveAgy: async () => ({
      home: root,
      profile: path.join(root, 'agy-profile'),
      isolated: false,
      command: fakeAgy,
      model: 'gemini-helium',
    }),
    readOnlyTools: [
      { name: 'memory_search', description: 'Search memory', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: 'hit' }] }) },
      // Even if caller passes bash here, Option A filter drops it
      { name: 'bash', description: 'Forbidden', parameters: { type: 'object', properties: {} }, execute: async () => { throw new Error('must never execute'); } },
    ],
    onDelegate: async (payload) => {
      delegated.push(payload);
      return { id: 'del-agy-1', status: 'started' };
    },
  });
  t.after(() => front.close());

  assert.equal(front.kind, 'agy');
  assert.equal(front.allowedTools.includes('bash'), false);
  assert.equal(front.allowedTools.includes('call_say'), true);
  assert.equal(front.allowedTools.includes('delegate_to_companion'), true);

  await front.runTurn({
    prompt: '[voice] 테스트 돌려줘',
    callbacks: {
      onSayFinal: (_idx, text) => spoken.push(text),
    },
  });

  const recorded = JSON.parse((await import('node:fs')).readFileSync(agyLog, 'utf8'));
  assert.ok(recorded.args.includes('acp'));
  assert.ok(recorded.args.includes('--sandbox'));
  assert.equal(recorded.selectedModel, 'gemini-helium');
  assert.equal(recorded.selectedEffort, 'medium');

  const listedNames = recorded.mcpAnswers[1].result.tools.map((tool) => tool.name);
  assert.equal(listedNames.includes('bash'), false);
  assert.equal(listedNames.includes('call_tool'), false);
  assert.equal(listedNames.includes('tool_search'), false);
  assert.equal(listedNames.includes('reply'), false);
  assert.ok(listedNames.includes('call_say'));
  assert.ok(listedNames.includes('call_pass'));
  assert.ok(listedNames.includes('delegate_to_companion'));
  assert.ok(listedNames.includes('memory_search'));

  // Calling bash over MCP was rejected!
  assert.equal(recorded.mcpAnswers[2].result.isError, true);
  // call_say & delegate_to_companion succeeded!
  assert.deepEqual(spoken, ['헬륨 음성 프론트에서 바로 답해줄게.']);
  assert.equal(delegated.length, 1);
  assert.equal(delegated[0].task, '테스트 실행해줘');
});

test('Main AGY ACP session keeps identical sessionId and cache prefix across a voice-front call + append-only merge', async (t) => {
  const { root } = makeTempEnv(t);
  const openedSessions = [];
  const promptedHistory = [];
  const fakeOpen = async ({ sessionId }) => {
    const id = sessionId || `main-agy-${openedSessions.length + 1}`;
    openedSessions.push({ requested: sessionId ?? null, id });
    return {
      sessionId: id,
      startedAt: Date.now(),
      closed: false,
      close() {},
      async prompt({ prompt, onUpdate }) {
        promptedHistory.push({ sessionId: id, prompt });
        onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ack-${promptedHistory.length}` } });
      },
    };
  };

  const branch = [];
  const sessionManager = {
    getSessionId: () => 'main-comp-1',
    getBranch: () => branch,
    getEntries: () => branch,
    appendCustomEntry: (customType, data) => {
      const id = `ce-${branch.length + 1}`;
      branch.push({ id, type: 'custom', customType, data });
      return id;
    },
  };

  const provider = createCompanionAgyProvider({
    account: { home: root, profile: root, isolated: false, command: 'agy', model: 'gemini-4-neon' },
    companionId: 'segno',
    createAssistantMessageEventStream: () => {
      const queue = [];
      let done = false;
      let wait;
      return {
        push(item) { queue.push(item); wait?.(); },
        end() { done = true; wait?.(); },
        async *[Symbol.asyncIterator]() {
          while (queue.length || !done) {
            if (!queue.length) await new Promise((r) => { wait = r; });
            while (queue.length) yield queue.shift();
          }
        },
      };
    },
    getCurrentSystemPrompt: () => 'MAIN SYSTEM PROMPT',
    sessionManager,
    open: fakeOpen,
    markResolved() {},
  });
  t.after(() => provider.close());

  const opts = {
    providerExecCwd: root,
    providerOpenSessionMcp: async () => ({ url: 'http://127.0.0.1:1/mcp', headers: [{ value: 'Bearer x' }], close() {} }),
    providerExecuteTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  };

  // Turn 1 before call
  const m1 = { role: 'user', content: [{ type: 'text', text: '안녕 세뇨' }], timestamp: 100 };
  branch.push({ id: 'u1', type: 'message', message: m1 });
  const s1 = provider.config.streamSimple(provider.config.models[0], { messages: [m1] }, opts);
  for await (const _e of s1) { /* drain */ }

  // Voice-front call runs and ends: appends ONE compact append-only merge entry to main branch
  const mergeText = buildCallEndMergeNote({
    durationSec: 42,
    voiceLog: [
      { role: 'user', text: '날씨 어때?' },
      { role: 'companion', text: '맑고 좋아.' },
    ],
    delegations: [],
  });
  // Pi projects custom_message wakes into context.messages as user-role messages (projectWakes / convertToLlm).
  const mergeMsg = { role: 'user', content: [{ type: 'text', text: mergeText }], timestamp: 200 };
  branch.push({ id: 'cm1', type: 'custom_message', customType: 'rubato-session-message', content: mergeText, details: { kind: 'wake', what: 'call' } });

  // Turn 2 after call: user chats again
  const m2 = { role: 'user', content: [{ type: 'text', text: '방금 통화 고마웠어' }], timestamp: 300 };
  branch.push({ id: 'u2', type: 'message', message: m2 });
  const s2 = provider.config.streamSimple(provider.config.models[0], { messages: [m1, mergeMsg, m2] }, opts);
  for await (const _e of s2) { /* drain */ }

  // Main AGY session opened ONCE and was reused seamlessly on Turn 2 (zero session/new, zero prefix rebuild!)
  assert.equal(openedSessions.length, 1);
  assert.equal(promptedHistory.length, 2);
  assert.equal(promptedHistory[0].sessionId, promptedHistory[1].sessionId);
  // Turn 2 sent ONLY the incremental tail (merge note + new user turn), never replaying Turn 1
  const turn2Text = promptedHistory[1].prompt.map((b) => b.text).join('\n');
  assert.match(turn2Text, /통화 종료/);
  assert.match(turn2Text, /방금 통화 고마웠어/);
  assert.doesNotMatch(turn2Text, /안녕 세뇨/);
});

test('Safe fallback: voiceModel=null stays direct-to-main, and startup failure falls back seamlessly', async (t) => {
  const { env } = makeTempEnv(t);
  const pi = makeMockPi({ api: 'anthropic-messages', modelId: 'claude-opus-4-6', thinkingLevel: 'high' });

  // Case 1: voiceModel=null (off) -> never calls createVoiceFront, enters call effort as before
  writeSettings({ call: { effort: 'medium', voiceModel: null } }, env);
  let frontOpenCount = 0;
  const errors = [];
  const callBridge = createCompanionCall(pi, {
    env,
    config: { enabled: true, host: '127.0.0.1', port: 0 },
    onError: (e) => errors.push(e),
    createVoiceFront: async () => {
      frontOpenCount += 1;
      throw new Error('simulated voice front open failure');
    },
  });
  await callBridge.start(pi.ctx);
  t.after(() => callBridge.close());
  const { port } = callBridge.address();
  const bridge = createBridge({ url: `http://127.0.0.1:${port}` });

  const offCall = await bridge.open('call-off-1');
  assert.equal(frontOpenCount, 0);
  assert.equal(pi.getThinkingLevel(), 'medium');
  await offCall.end();
  assert.equal(pi.getThinkingLevel(), 'high');

  // Case 2: voiceModel configured, but opening voice front throws -> falls back seamlessly to main session
  writeSettings({ call: { effort: 'medium', voiceModel: { model: 'agy/gemini-helium', effort: 'medium' } } }, env);
  const failCall = await bridge.open('call-fallback-1');
  // Main session effort was NOT touched on voiceModel open
  assert.equal(pi.getThinkingLevel(), 'high');

  // Simulate main session answering the fallback turn via call_say
  const turnPromise = (async () => {
    const evs = [];
    for await (const ev of bridge.turn('폴백 잘 돼?')) evs.push(ev);
    return evs;
  })();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(frontOpenCount, 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /simulated voice front open failure/);
  // Turn fell back directly to main session
  assert.equal(pi.userMessages.length, 1);
  assert.equal(pi.userMessages[0].text, '[voice] 폴백 잘 돼?');
  await pi.emitHook('message_start', { message: pi.userMessages[0].entry.message });
  await pi.tools.get(CALL_SAY_TOOL).execute('fb-1', { text: '응, 본체에서 바로 답했어.' });
  const fallbackEvs = await turnPromise;
  const done = fallbackEvs.find((e) => e.t === 'done');
  assert.equal(done.text, '응, 본체에서 바로 답했어.');
  await failCall.end();
});

test('Regression #1 & #2: busy AGY delegation uses deliverAs:followUp and hangup mid-delegation persists merge without nextTurn', async (t) => {
  const { env } = makeTempEnv(t);
  const pi = makeMockPi({ api: 'rubato-companion-acp', modelId: 'gemini-4-neon', thinkingLevel: 'high' });
  pi.ctx.setIdle(false); // Main AGY session is busy
  writeSettings({ call: { voiceModel: { model: 'agy/gemini-helium', effort: 'medium' } } }, env);

  const delegateStatuses = [];
  const callBridge = createCompanionCall(pi, {
    env,
    config: { enabled: true, host: '127.0.0.1', port: 0 },
    createVoiceFront: async ({ onDelegate }) => ({
      kind: 'agy',
      model: 'agy/gemini-helium',
      effort: 'medium',
      async runTurn({ callbacks }) {
        callbacks.onSayFinal(0, '확인해서 처리해둘게.', 'vf-agy-busy-1');
        delegateStatuses.push(await onDelegate({ task: '릴리즈 노트 업데이트해줘', urgency: 'normal' }));
      },
      noteMainUpdate() {},
      close() {},
    }),
  });
  await callBridge.start(pi.ctx);
  t.after(() => callBridge.close());
  const { port } = callBridge.address();
  const bridge = createBridge({ url: `http://127.0.0.1:${port}` });

  const openCall = await bridge.open('call-agy-busy-1');
  // No live ACP steer accepted -> must queue via followUp, NEVER nextTurn
  for await (const _ev of bridge.turn('릴리즈 노트 업데이트해줘')) { /* drain */ }
  assert.equal(delegateStatuses.length, 1);
  assert.equal(delegateStatuses[0].status, 'queued');
  assert.equal(pi.sentMessages.length, 1);
  assert.equal(pi.sentMessages[0].opts.triggerTurn, true);
  assert.equal(pi.sentMessages[0].opts.deliverAs, 'followUp');

  // Hang up while main is STILL busy -> merge note must NOT use deliverAs: 'nextTurn'
  await openCall.end();
  const mergeSent = pi.sentMessages.at(-1);
  assert.equal(mergeSent.opts.triggerTurn, false);
  assert.equal(mergeSent.opts.deliverAs, undefined);
  assert.match(mergeSent.msg.content, /통화 종료/);
  assert.match(mergeSent.msg.content, /릴리즈 노트 업데이트해줘/);

  // Verify accepted live ACP steer path still avoids duplicate turn
  const unsub = pi.events.on('rubato.acp.steer', (req) => { req.accepted = true; });
  t.after(unsub);
  const openCall2 = await bridge.open('call-agy-busy-2');
  for await (const _ev of bridge.turn('두 번째 작업')) { /* drain */ }
  assert.equal(delegateStatuses[1].status, 'steered');
  assert.equal(pi.sentMessages.at(-1).opts.triggerTurn, false);
  assert.equal(pi.sentMessages.at(-1).opts.deliverAs, undefined);
  await openCall2.end();
});

test('Regression #3: custom briefFile preserves Option A delegation, anti-speculation, and no-meta rules', (t) => {
  const { env, home } = makeTempEnv(t);
  const customBrief = path.join(home, 'custom-call-brief.md');
  writeFileSync(customBrief, '통화할 때는 한 문장씩 또박또박 말해.\n');
  const snapshot = buildVoiceFrontSnapshot({
    env,
    config: { briefFile: customBrief },
    sessionManager: { getSessionId: () => 'sess-brief-1', getBranch: () => [] },
  });
  assert.match(snapshot.systemPrompt, /한 문장씩 또박또박 말해/);
  assert.match(snapshot.systemPrompt, /delegate_to_companion/);
  assert.match(snapshot.systemPrompt, /절대 결과를 추측하거나 지어내지 마/);
  assert.match(snapshot.systemPrompt, /memory_search/);
  assert.doesNotMatch(snapshot.systemPrompt, /snapshot|스냅샷|voice front/i);
});

test('Regression #4: concurrent delegations stay open across interim main call_say, and work busy=false is guarded', async (t) => {
  const { env } = makeTempEnv(t);
  const pi = makeMockPi({ api: 'rubato-companion-acp', modelId: 'gemini-4-neon', thinkingLevel: 'high' });
  writeSettings({ call: { voiceModel: { model: 'agy/gemini-helium', effort: 'medium' } } }, env);

  let turnCount = 0;
  let releaseFirstTurn;
  const callBridge = createCompanionCall(pi, {
    env,
    config: { enabled: true, host: '127.0.0.1', port: 0 },
    createVoiceFront: async ({ onDelegate }) => ({
      kind: 'agy',
      model: 'agy/gemini-helium',
      effort: 'medium',
      async runTurn({ prompt, callbacks }) {
        turnCount += 1;
        if (turnCount === 1) {
          // Turn 1 delegates Task A and stays open briefly so Turn 2 can supersede it
          callbacks.onToolStart('delegate_to_companion', 'tc-1');
          await onDelegate({ task: '작업 A 실행' });
          callbacks.onToolEnd('delegate_to_companion', 'tc-1', false);
          callbacks.onSayFinal(0, 'A 맡겨뒀어.', 'vf-1');
          await new Promise((r) => { releaseFirstTurn = r; });
        } else {
          callbacks.onToolStart('delegate_to_companion', 'tc-2');
          await onDelegate({ task: '작업 B 실행' });
          callbacks.onToolEnd('delegate_to_companion', 'tc-2', false);
          callbacks.onSayFinal(0, 'B도 같이 맡겨뒀어.', 'vf-2');
        }
      },
      noteMainUpdate() {},
      close() {},
    }),
  });
  await callBridge.start(pi.ctx);
  t.after(() => callBridge.close());
  const { port } = callBridge.address();
  const bridge = createBridge({ url: `http://127.0.0.1:${port}` });

  const callEvents = [];
  const openCall = await bridge.open('call-concurrent-1', { onEvent: (ev) => callEvents.push(ev) });

  // Main starts working once delegated
  pi.ctx.setIdle(false);
  const turn1Promise = (async () => {
    for await (const _ev of bridge.turn('작업 A 해줘')) { /* drain */ }
  })();
  await new Promise((r) => setTimeout(r, 30));

  // Supersede Turn 1 with Turn 2, then release stale Turn 1
  const turn2Events = [];
  for await (const ev of bridge.turn('작업 B도 해줘')) turn2Events.push(ev);
  releaseFirstTurn?.();
  await turn1Promise;
  await new Promise((r) => setTimeout(r, 30));

  // Main is STILL busy (`working() === true`): voice front settling MUST NOT emit work busy:false!
  assert.equal(callEvents.some((e) => e.t === 'work' && e.busy === false), false,
    'voice front must not emit work busy:false while main companion is still working or after superseding');

  // Main speaks interim result for Task A while STILL working on Task B (`working() === true`)
  await pi.tools.get(CALL_SAY_TOOL).execute('main-say-a', { text: 'A는 끝났고 B 확인 중이야.' });

  // User hangs up BEFORE Task B finishes (before agent_settled)
  await openCall.end();
  const mergeMsg = pi.sentMessages.at(-1).msg.content;
  assert.match(mergeMsg, /진행 중/);
  assert.match(mergeMsg, /채팅\(`reply`\)으로/);

  // Later, main finishes Task B and tries call_say -> MUST still redirect to reply!
  const lateSayB = await pi.tools.get(CALL_SAY_TOOL).execute('main-say-b', { text: 'B도 끝났어.' });
  assert.equal(lateSayB.isError, true);
  assert.match(lateSayB.content[0].text, /already ended.*reply/i);

  // Main sends reply and settles -> now delegations are cleared
  await pi.emitHook('tool_execution_end', { toolName: 'reply', toolCallId: 'rep-b', isError: false });
  pi.ctx.setIdle(true);
  await pi.emitHook('agent_settled', {});
  const afterSettledSay = await pi.tools.get(CALL_SAY_TOOL).execute('main-say-c', { text: '기타' });
  assert.equal(afterSettledSay.isError, true);
  assert.match(afterSettledSay.content[0].text, /No call is open/);
});
