import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { briefOf, readChildTranscript, taskStateDir, transcriptItems } from '../src/agents/transcript.mjs';
import { buildEnvelope } from '../../pi-runtime/features/session-link/message.mjs';
import { createAgentsService, handleAgentsRequest } from '../src/agents/service.mjs';
import { defaultAgentControlDir, readAgentControlEndpoint } from '../src/agents/control-registry.mjs';
import { toolPresentation } from '../src/events.mjs';
import { writeAgyControlEndpoint } from '../src/session-state.mjs';
import { createServer } from 'node:http';

const line = (value) => JSON.stringify(value);
const at = '2026-10-02T06:25:49.157Z';
// The shapes a child's session file holds (checked against real children's files).
const SESSION = [
  line({ type: 'session', version: 3, id: 's', timestamp: at, cwd: '/p' }),
  line({ type: 'model_change', id: 'm', provider: 'openai-codex', modelId: 'gpt-6-astra' }),
  line({ type: 'custom', customType: 'rubato.role-prompt', data: {} }),
  line({ type: 'message', timestamp: at, message: { role: 'system', content: 'You are a teammate' } }),
  line({ type: 'message', timestamp: at, message: { role: 'user', content: [{ type: 'text', text: 'Review Q1-Q5' }] } }),
  line({ type: 'message', timestamp: at, message: { role: 'assistant', content: [
    { type: 'thinking', thinking: 'Start with the form' },
    { type: 'text', text: 'Reading the draft.' },
    { type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: 'draft.md' } },
  ] } }),
  line({ type: 'message', timestamp: at, message: { role: 'toolResult', toolCallId: 'call_1', toolName: 'read', isError: false, content: [{ type: 'text', text: '# Draft' }] } }),
  line({ type: 'custom_message', customType: 'senpi-task.usage', display: false, content: 'bookkeeping' }),
  line({ type: 'message', timestamp: at, message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call_2', name: 'bash', arguments: { command: 'false' } }] } }),
  line({ type: 'message', timestamp: at, message: { role: 'toolResult', toolCallId: 'call_2', toolName: 'bash', isError: true, content: [{ type: 'text', text: 'exit 1' }] } }),
  line({ type: 'compaction', timestamp: at, summary: 'Earlier: read the draft' }),
  line({ type: 'message', timestamp: at, message: { role: 'user', content: [{ type: 'text', text: 'Skip Q3' }] } }),
  line({ type: 'message', timestamp: at, message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call_3', name: 'read', arguments: { path: 'q4.md' } }] } }),
  '{not json',
].join('\n');

test('a child conversation keeps what was said, thought and run, and drops the bookkeeping', () => {
  const items = transcriptItems(SESSION);
  assert.deepEqual(items.map((item) => item.kind),
    ['user', 'thinking', 'assistant', 'tool', 'tool', 'compaction', 'user', 'tool']);
  assert.equal(items[0].text, 'Review Q1-Q5');
  assert.deepEqual({ ...items[3], at: undefined },
    { kind: 'tool', id: 'call_1', name: 'read', ...toolPresentation('read', { path: 'draft.md' }),
      input: '{\n  "path": "draft.md"\n}', output: '# Draft', message: 0, at: undefined });
  assert.deepEqual(items.slice(1, 4).map((item) => item.message), [0, 0, 0], 'one model message, one number');
  assert.equal(items[4].message, 1);
  assert.equal(items[4].isError, true);
  assert.equal(items[4].output, 'exit 1');
  assert.equal(items[6].text, 'Skip Q3');
  assert.equal(items[7].output, undefined, 'a call still running has no output yet');
});

test("a tool call reads as the lead's thread reads the same call", () => {
  const items = transcriptItems([
    line({ type: 'message', message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'b', name: 'bash', arguments: { command: 'ls' } },
      { type: 'toolCall', id: 'a', name: 'Agent', arguments: { prompt: 'look around' } },
    ] } }),
    line({ type: 'message', message: { role: 'toolResult', toolCallId: 'a', content: [{ type: 'text', text: 'started' }],
      details: { agentId: 'st_c', task_summary: 'Map the repo' } } }),
  ].join('\n'));
  assert.equal(items[0].itemType, 'command_execution');
  assert.equal(items[0].title, 'bash');
  assert.deepEqual([items[1].itemType, items[1].title, items[1].detail],
    ['collab_agent_tool_call', 'Subagent task', 'Map the repo'], 'a spawn row names the task its result carries');
});

test("the brief is shown without the runner's envelope", () => {
  const envelope = 'You are running as a Rubato task child "reviewer".\nTask id: st_a.\nParent session: p.\nRoot session: p.\nDepth: 1.';
  assert.equal(briefOf(`${envelope}\n\nInstructions:\nBe strict.\n\nTask:\nReview Q1-Q5\n\nTask:\nnot a heading`), 'Review Q1-Q5\n\nTask:\nnot a heading');
  assert.equal(briefOf(`${envelope}\n\nTask:\nReview Q1-Q5`), 'Review Q1-Q5');
  assert.equal(briefOf('Task:\nfrom the lead, no envelope'), 'Task:\nfrom the lead, no envelope');
  assert.equal(
    briefOf('<peer_message from="lead" summary="fix &amp; verify" correlationId="c1">\nCheck the parser.\n</peer_message>'),
    '[lead]\nCheck the parser.',
  );
  assert.equal(
    briefOf('<peer_message from="owner-a">\nFirst.\n</peer_message>\n\n<peer_message from="verifier">\nSecond.\n</peer_message>'),
    '[owner-a]\nFirst.\n\n[verifier]\nSecond.',
  );
  assert.equal(
    briefOf('<peer_message from="lead">\nFix the bug.\n</peer_message>\n\nThis is a background tool notification, not a new user instruction.'),
    '[lead]\nFix the bug.',
  );
  const leadCreate = buildEnvelope({
    v: 1, messageId: 'm1', kind: 'create', text: '- Keep this bullet\n- And this one',
    from: { sessionId: 's-roo', title: 'Roo', companion: true, companionId: 'roo' },
  });
  assert.equal(briefOf(leadCreate), '[Roo]\n- Keep this bullet\n- And this one');
  const peerComp = buildEnvelope({
    v: 1, messageId: 'm2', kind: 'message', text: 'Ping from peer.',
    from: { sessionId: 's-peer', title: 'Luna', companion: true, companionId: 'luna' },
  }, { companion: true });
  assert.equal(briefOf(peerComp), '[Luna]\nPing from peer.');
  const noticeEnv = buildEnvelope({
    v: 1, messageId: 'm3', kind: 'notice', text: 'Finished cleanly.',
    from: { sessionId: 's-2', title: 'Build Lead' },
  });
  assert.equal(briefOf(noticeEnv), '[Build Lead]\nFinished cleanly.');
});

test('a huge tool output is cut, not sent whole', () => {
  const big = 'x'.repeat(10_000);
  const [tool] = transcriptItems([
    line({ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'c', name: 'read', arguments: {} }] } }),
    line({ type: 'message', message: { role: 'toolResult', toolCallId: 'c', content: [{ type: 'text', text: big }] } }),
  ].join('\n'));
  assert.ok(tool.output.length < 4_100);
  assert.match(tool.output, /more characters\)$/);
});

test('the state dir follows the task package: configured, then .rubato/task, then the legacy senpi-task', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-sessions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  await mkdir(path.join(cwd, '.rubato', 'senpi-task'), { recursive: true });
  assert.equal(await taskStateDir(cwd, { home }), path.join(cwd, '.rubato', 'senpi-task'));
  await mkdir(path.join(cwd, '.rubato', 'task'), { recursive: true });
  assert.equal(await taskStateDir(cwd, { home }), path.join(cwd, '.rubato', 'task'));
  await mkdir(path.join(home, '.rubato'), { recursive: true });
  await writeFile(path.join(home, '.rubato', 'rubato.jsonc'), '{ // user\n "task": { "state_dir": "~/state" } }');
  assert.equal(await taskStateDir(cwd, { home }), path.join(home, 'state'));
  await writeFile(path.join(cwd, '.rubato', 'rubato.jsonc'), '{ "task": { "state_dir": "tasks" } }');
  assert.equal(await taskStateDir(cwd, { home }), path.join(cwd, 'tasks'));
});

test('a transcript is read from the child dir and not sent again while unchanged', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-sessions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, '.rubato', 'senpi-task', 'children', 'st_a', 'sessions', 'st_a');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, '2026-10-02T06-25-49-157Z_s.jsonl'), SESSION);
  const home = path.join(root, 'home');
  const first = await readChildTranscript({ cwd: root, taskId: 'st_a', home });
  assert.equal(first.found, true);
  assert.equal(first.items.length, 8);
  const again = await readChildTranscript({ cwd: root, taskId: 'st_a', version: first.version, home });
  assert.deepEqual(again, { found: true, version: first.version, unchanged: true });
  assert.deepEqual(await readChildTranscript({ cwd: root, taskId: 'st_missing', home }), { found: false, version: '', items: [] });
  await assert.rejects(readChildTranscript({ cwd: root, taskId: '../../etc', home }), /Unknown agent id/);
  await assert.rejects(readChildTranscript({ cwd: 'relative', taskId: 'st_a', home }), /absolute/);
});

function request(action, body) {
  return new Request(`http://t3/rubato/agents/${action}`, { method: 'POST', body: JSON.stringify(body) });
}

test('stop and send go to the thread session; a refusal comes back with its reason', async () => {
  const calls = [];
  const bridge = {
    controlsAgents: (threadId) => threadId === 'thread-1',
    async controlAgent(threadId, taskId, action, message) {
      calls.push({ threadId, taskId, action, message });
      return taskId === 'st_gone' ? { kind: 'not_found', reason: 'Task not found.' } : { kind: action === 'stop' ? 'cancelled' : 'steered' };
    },
  };
  const service = createAgentsService({ bridge: () => bridge, read: async () => ({ found: true, version: 'v', items: [] }) });
  const json = async (action, body) => {
    const response = await handleAgentsRequest(service, request(action, body));
    return { status: response.status, body: await response.json() };
  };
  assert.deepEqual(await json('stop', { threadId: 'thread-1', taskId: 'st_a' }), { status: 200, body: { outcome: 'cancelled' } });
  assert.deepEqual(await json('send', { threadId: 'thread-1', taskId: 'st_a', message: '  Skip Q3 ' }), { status: 200, body: { outcome: 'steered' } });
  assert.deepEqual(calls, [
    { threadId: 'thread-1', taskId: 'st_a', action: 'stop', message: undefined },
    { threadId: 'thread-1', taskId: 'st_a', action: 'send', message: 'Skip Q3' },
  ]);
  assert.equal((await json('send', { threadId: 'thread-1', taskId: 'st_a', message: ' ' })).status, 400);
  assert.deepEqual(await json('stop', { threadId: 'thread-1', taskId: 'st_gone' }),
    { status: 409, body: { error: { code: 'not_found', message: 'Task not found.' } } });
  assert.equal((await json('stop', { threadId: 'thread-1', taskId: '../x' })).status, 400);
  assert.equal((await json('transcript', { threadId: 'thread-1', cwd: '/p', taskId: 'st_a' })).body.controllable, true);
  assert.equal((await json('transcript', { threadId: 'thread-2', cwd: '/p', taskId: 'st_a' })).body.controllable, false);
  assert.equal((await handleAgentsRequest(service, new Request('http://t3/rubato/agents/stop'))).status, 405);
});

test('without the provider running, controls say so and reading still works', async () => {
  const service = createAgentsService({ bridge: () => undefined, read: async () => ({ found: true, version: 'v', items: [] }) });
  const stop = await handleAgentsRequest(service, request('stop', { threadId: 't', taskId: 'st_a' }));
  assert.equal(stop.status, 503);
  const read = await handleAgentsRequest(service, request('transcript', { threadId: 't', cwd: '/p', taskId: 'st_a' }));
  assert.deepEqual(await read.json(), { found: true, version: 'v', items: [], controllable: false });
});

test('a working child shows the message it is writing, after the file and numbered by the panel', async () => {
  const writing = { role: 'assistant', timestamp: 1_792_000_000_000, content: [
    { type: 'thinking', thinking: 'Weighing Q2' },
    { type: 'text', text: 'Q2 reads fine, but' },
    { type: 'toolCall', id: 'call_9', name: 'read', arguments: { path: 'q2' } },
  ] };
  const asked = [];
  const order = [];
  const bridge = {
    controlsAgents: () => true,
    async childWriting(threadId, taskId) { order.push('live'); asked.push([threadId, taskId]); return writing; },
  };
  const service = createAgentsService({ bridge: () => bridge,
    read: async () => { order.push('file'); return { found: true, version: 'v', unchanged: true }; } });
  const answer = await service.handle('transcript', { threadId: 'thread-1', cwd: '/p', taskId: 'st_a', version: 'v', live: true });
  assert.deepEqual(order, ['file', 'live']);
  assert.deepEqual(asked, [['thread-1', 'st_a']]);
  assert.equal(answer.unchanged, true);
  assert.deepEqual(answer.writing.map((item) => [item.kind, item.writing, item.at]),
    [['thinking', true, writing.timestamp], ['assistant', true, writing.timestamp], ['tool', true, writing.timestamp]]);
  assert.equal(answer.writing[2].output, undefined);
  // A settled child is not asked: its words are all in the file.
  const settled = await service.handle('transcript', { threadId: 'thread-1', cwd: '/p', taskId: 'st_a' });
  assert.equal(settled.writing, undefined);
  assert.equal(asked.length, 1);
  // Between messages there is nothing being written.
  bridge.childWriting = async () => null;
  assert.equal((await service.handle('transcript', { threadId: 'thread-1', cwd: '/p', taskId: 'st_a', live: true })).writing, undefined);
});

test('the bridge asks the thread\'s attached session for what a child is writing, and stays quiet otherwise', async () => {
  const { RubatoPiBridge } = await import('../src/bridge.mjs');
  const bridge = new RubatoPiBridge({ descriptorPath: '/nonexistent/connection.json', instanceId: 'rubato' });
  try {
    const sent = [];
    const message = { role: 'assistant', content: [{ type: 'text', text: 'Half' }] };
    bridge.rpcConnections.add({ threadId: 'thread-1', closed: false, sessionId: 's1',
      async command(command) { sent.push(command); return { kind: 'live-message', message }; } });
    assert.deepEqual(await bridge.childWriting('thread-1', 'st_a'), message);
    assert.deepEqual(sent, [{ type: 'task_live_message', taskId: 'st_a' }]);
    assert.equal(await bridge.childWriting('thread-2', 'st_a'), null);
    // An engine that does not know the command yet answers with an error: nothing is being written.
    bridge.rpcConnections.add({ threadId: 'thread-3', closed: false, sessionId: 's3',
      async command() { throw new Error('Unsupported command: task_live_message'); } });
    assert.equal(await bridge.childWriting('thread-3', 'st_a'), null);
  } finally {
    bridge.rpcConnections.clear();
    await bridge.close();
  }
});

test('an agy acp child is read from the file its runner writes beside its state dir', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rubato-agy-acp-transcript-'));
  try {
    const stateDir = await taskStateDir(dir);
    const child = path.join(stateDir, 'children', 'st_agyacp');
    await mkdir(child, { recursive: true });
    await writeFile(path.join(child, 'acp-transcript.jsonl'), SESSION + '\n');
    const transcript = await readChildTranscript({ cwd: dir, taskId: 'st_agyacp' });
    assert.equal(transcript.found, true);
    assert.deepEqual(transcript.items, transcriptItems(SESSION));
    assert.equal((await readChildTranscript({ cwd: dir, taskId: 'st_agyacp', version: transcript.version })).unchanged, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a child with no conversation file falls back to its record and the task log the manager writes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rubato-agy-transcript-'));
  try {
    const stateDir = await taskStateDir(dir);
    await mkdir(path.join(stateDir, 'tasks'), { recursive: true });
    await mkdir(path.join(stateDir, 'logs'), { recursive: true });
    await writeFile(
      path.join(stateDir, 'tasks', 'st_agychild.json'),
      JSON.stringify({
        task_id: 'st_agychild',
        spawn_spec: { prompt: 'Audit Windows packaging on wy-desktop' },
        created_at: at,
        updated_at: at,
        final_response: 'Build finished cleanly.',
      }),
    );
    // The shapes packages/task/src/manager/transcript-log.ts appends (store/event-log.ts: no times).
    await writeFile(
      path.join(stateDir, 'logs', 'st_agychild.jsonl'),
      [
        JSON.stringify({ type: 'transition_applied', payload: { status: 'running' } }),
        JSON.stringify({ type: 'tool_execution', payload: { tool: 'bash', is_error: false } }),
        JSON.stringify({ type: 'child_error', payload: { message: 'quota exhausted', stop_reason: 'error' } }),
      ].join('\n') + '\n',
    );
    const transcript = await readChildTranscript({ cwd: dir, taskId: 'st_agychild' });
    assert.equal(transcript.found, true);
    assert.deepEqual(transcript.items.map((item) => item.kind), ['user', 'tool', 'error', 'assistant']);
    assert.equal(transcript.items[0].text, 'Audit Windows packaging on wy-desktop');
    assert.equal(transcript.items[3].text, 'Build finished cleanly.');
    // The panel's shapes: epoch-ms times (the record holds ISO strings), a finished tool row as the
    // lead's thread draws it, and a failure as an error row.
    for (const item of transcript.items) assert.equal(item.at, Date.parse(at), `${item.kind} at`);
    assert.deepEqual(transcript.items[1], { kind: 'tool', id: 'event-1', name: 'bash', ...toolPresentation('bash'), input: '', output: '', message: 0, at: Date.parse(at) });
    assert.deepEqual(transcript.items[2], { kind: 'error', text: 'quota exhausted', message: 0, at: Date.parse(at) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createAgentsService falls back to AGY lead control endpoint for live writing, stop, and send', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rubato-agy-control-'));
  const calls = [];
  const token = 'Bearer test-agy-control-token';
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, token);
    let raw = '';
    for await (const chunk of req) raw += chunk.toString('utf8');
    const body = JSON.parse(raw);
    calls.push({ url: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/agents/writing') {
      res.end(JSON.stringify({ message: { role: 'assistant', content: [{ type: 'text', text: 'Streaming from AGY child...' }] } }));
      return;
    }
    res.end(JSON.stringify({ kind: body.action === 'stop' ? 'cancelled' : 'steered' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    writeAgyControlEndpoint(dir, 'agy-thread-99', { url: `http://127.0.0.1:${port}`, token, pid: process.pid });
    const service = createAgentsService({
      bridge: () => ({ controlsAgents: () => false }),
      read: async () => ({ status: 'ready', version: 'v1', items: [] }),
      agyStateDir: dir,
    });
    const t = await service.handle('transcript', { threadId: 'agy-thread-99', cwd: '/p', taskId: 'st_agychild', live: true });
    assert.equal(t.controllable, true);
    assert.equal(t.writing?.[0]?.text, 'Streaming from AGY child...');
    assert.deepEqual(await service.handle('send', { threadId: 'agy-thread-99', taskId: 'st_agychild', message: 'Check logs' }), { outcome: 'steered' });
    assert.deepEqual(await service.handle('stop', { threadId: 'agy-thread-99', taskId: 'st_agychild' }), { outcome: 'cancelled' });
    assert.equal(calls.length, 3);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a native or ACP launch carries the real child identity; a tool failure or other reference is not a launch', () => {
  const launch = (name, body) => transcriptItems([
    line({ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'x', name, arguments: { summary: 'Read notes' } }] } }),
    line({ type: 'message', message: { role: 'toolResult', toolCallId: 'x', ...body } }),
  ].join('\n'))[0].child;
  assert.equal(launch('Agent', { details: { details: { agentId: 'st_a' } } }).id, 'st_a');
  const ack = { content: 'Started agent Compare st_c (st_b, running)' };
  assert.equal(launch('mcp_rubato-tools_Agent', ack).id, 'st_b');
  assert.equal(launch('Agent', { ...ack, isError: true }), undefined);
  assert.equal(launch('AgentSend', ack), undefined);
  assert.equal(launch('Agent', { content: 'See st_c in the logs' }), undefined);
});

test('a child settling changes its launch card even if its member wrote nothing else', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'rb-nested-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const state = path.join(cwd, '.rubato/task');
  const dir = path.join(state, 'children/st_a');
  await mkdir(dir, { recursive: true });
  await mkdir(path.join(state,'tasks'));
  await writeFile(path.join(dir, 'acp-transcript.jsonl'), [
    line({ type: 'message', timestamp: at, message: {role:'assistant', content:[{type:'toolCall', id:'c', name:'Agent',arguments:{}}]} }),
    line({ type: 'message', message: {role:'toolResult',toolCallId:'c', content:'Started agent Read (st_b, running)'} }),
  ].join('\n'));
  const save = status => writeFile(path.join(state,'tasks/st_b.json'), JSON.stringify({task_id:'st_b',task_summary:'Read files',model:'test/model',status,created_at:at,updated_at:at}));
  await save('running');
  const read = version => readChildTranscript({cwd,home:cwd,taskId:'st_a',version});
  const first = await read();
  assert.equal(first.items[0].child.status,'running');
  assert.equal((await read(first.version)).unchanged,true);
  await save('completed');
  const next = await read(first.version);
  assert.equal(next.items[0].child.status,'completed');
  assert.equal(next.items[0].child.task,'Read files');
});
