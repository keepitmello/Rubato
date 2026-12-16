import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { appendFile, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { briefOf, readChildTranscript, taskStateDir, transcriptItems } from '../src/agents/transcript.mjs';
import { buildAgentHierarchy } from '../src/agents/hierarchy.mjs';
import { buildEnvelope } from '../../pi-runtime/features/session-link/message.mjs';
import { createAgentsService, handleAgentsRequest } from '../src/agents/service.mjs';
import { defaultAgentControlDir, readAgentControlEndpoint } from '../src/agents/control-registry.mjs';
import { toolPresentation } from '../src/events.mjs';
import { createSessionStateService, handleSessionStateRequest, writeAgyControlEndpoint } from '../src/session-state.mjs';
import { RubatoPiBridge } from '../src/bridge.mjs';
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
  assert.deepEqual(again, { found: true, version: first.version, unchanged: true, lastUsage: null });
  assert.deepEqual(await readChildTranscript({ cwd: root, taskId: 'st_missing', home }), { found: false, version: '', items: [] });
  await assert.rejects(readChildTranscript({ cwd: root, taskId: '../../etc', home }), /Unknown agent id/);
  await assert.rejects(readChildTranscript({ cwd: 'relative', taskId: 'st_a', home }), /absolute/);
});

function request(action, body) {
  return new Request(`http://t3/rubato/agents/${action}`, { method: 'POST', body: JSON.stringify(body) });
}

async function controlFixture(t, taskDir = 'task') {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-control-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'project');
  const controlDir = path.join(root, 'private');
  const stateDir = path.join(cwd, '.rubato', taskDir);
  await mkdir(controlDir, { mode: 0o700 });
  await mkdir(path.join(stateDir, 'tasks'), { recursive: true });
  const canonical = await realpath(stateDir);
  const prefix = createHash('sha256').update(canonical).digest('hex').slice(0, 16);
  const writeRecord = (taskId, record) => writeFile(path.join(stateDir, 'tasks', `${taskId}.json`),
    line({ task_id: taskId, ...record }));
  const register = async (taskId, endpoint, dir = controlDir) => {
    const file = path.join(dir, `${prefix}-${taskId}.json`);
    await writeFile(file, line({ version: 1, taskId, stateDir: canonical, pid: process.pid, ...endpoint }), { mode: 0o600 });
    return file;
  };
  return { cwd, controlDir, stateDir, writeRecord, register };
}

async function conversation(stateDir, id, session, entries, agy = false) {
  const dir = path.join(stateDir, 'children', id, ...(agy ? [] : ['sessions', id]));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, agy ? 'acp-transcript.jsonl' : `${session}.jsonl`);
  await writeFile(file, [{ type: 'session', id: session }, ...entries].map(line).join('\n') + '\n');
  return file;
}

test('Pi context is the last successful response, retained on unchanged polls and cleared at compaction', async (t) => {
  const { cwd, stateDir, controlDir, writeRecord } = await controlFixture(t);
  const taskId = 'st_usage';
  const target = { cwd, taskId, threadId: 't' };
  await writeRecord(taskId, { model: 'provider/other', run_stats: { total_tokens: 999999 } });
  const answer = (usage, stopReason = 'stop') => ({ type: 'message',
    message: { role: 'assistant', provider: 'catalog', model: 'small', content: [], stopReason, usage } });
  const file = await conversation(stateDir, taskId, 'pi', [
    answer({ totalTokens: 101 }), answer({ input: 200, output: 67, cacheRead: 20, cacheWrite: 2 }),
    answer({ totalTokens: 444 }, 'aborted'), answer({ totalTokens: 333 }, 'error'),
  ]);
  const asked = [];
  const service = createAgentsService({ controlDir, resolveStateDir: () => stateDir, bridge: () => ({
    resolveUsageWindow: async (context) => { asked.push(context); return 1024; },
  }) });
  const first = await service.handle('transcript', target);
  assert.deepEqual(first.contextUsage, { usedTokens: 289, contextWindow: 1024, percent: 28.2 });
  assert.equal('lastUsage' in first, false);
  const again = await service.handle('transcript', { ...target, version: first.version });
  assert.equal(again.unchanged, true);
  assert.deepEqual(again.contextUsage, first.contextUsage);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].usageModel, 'catalog/small');
  assert.equal(asked[0].session.cwd, cwd);
  await appendFile(file, line({ type: 'compaction', summary: 'summary' }) + '\n');
  const compacted = await service.handle('transcript', { ...target, version: first.version });
  assert.equal(compacted.contextUsage, null);
  assert.equal((await service.handle('transcript', { ...target, version: compacted.version })).contextUsage, null);
  await appendFile(file, line(answer({ totalTokens: 1536, contextWindow: 1500 })) + '\n');
  assert.deepEqual((await service.handle('transcript', target)).contextUsage,
    { usedTokens: 1536, contextWindow: 1500, percent: 100 });
  assert.equal(asked.length, 1);
});

test('ACP context uses the latest usage update, never billed totals, and tolerates a missing catalogue', async (t) => {
  const { cwd, stateDir, controlDir, writeRecord } = await controlFixture(t);
  const taskId = 'st_acp';
  await writeRecord(taskId, { model: 'agy/example', run_stats: { total_tokens: 12000 } });
  const file = await conversation(stateDir, taskId, 'acp', [{ type: 'usage', used: 123.9, size: 1000.2 }], true);
  const make = (resolveUsageWindow) => createAgentsService({ controlDir, resolveStateDir: () => stateDir,
    bridge: () => ({ resolveUsageWindow }) });
  const service = make(() => { throw new Error('offline'); });
  const read = async (api, version) => (await handleAgentsRequest(api, request('transcript', {
    cwd, taskId, threadId: 't', version,
  }))).json();
  const first = await read(service);
  assert.deepEqual(first.contextUsage, { usedTokens: 123, contextWindow: 1000, percent: 12.3 });
  const again = await read(service, first.version);
  assert.equal(again.unchanged, true);
  assert.deepEqual(again.contextUsage, first.contextUsage);
  await appendFile(file, line({ type: 'usage', used: 200 }) + '\n');
  const missing = await read(service, first.version);
  assert.equal(missing.contextUsage, null);
  assert.equal((await read(make(), missing.version)).contextUsage, null);
  const resolved = await read(make(({ usageModel }) => usageModel === 'agy/example' ? 500 : undefined), missing.version);
  assert.equal(resolved.unchanged, true);
  assert.deepEqual(resolved.contextUsage, { usedTokens: 200, contextWindow: 500, percent: 40 });
});

test('a restarted ACP session clears context on changed and unchanged polls until new positive usage', async (t) => {
  const { cwd, stateDir, controlDir } = await controlFixture(t);
  const taskId = 'st_restart';
  const file = await conversation(stateDir, taskId, 'old', [{ type: 'usage', used: 990, size: 1000 }], true);
  const service = createAgentsService({ controlDir, resolveStateDir: () => stateDir, bridge: () => null });
  const read = (version) => service.handle('transcript', { cwd, taskId, threadId: 't', version });
  const first = await read();
  assert.equal(first.contextUsage.percent, 99);
  await appendFile(file, line({ type: 'session', version: 3, id: 'fresh', timestamp: at, cwd }) + '\n');
  const fresh = await read(first.version);
  assert.equal(fresh.contextUsage, null);
  const again = await read(fresh.version);
  assert.equal(again.unchanged, true);
  assert.equal(again.contextUsage, null);
  await appendFile(file, line({ type: 'usage', used: 0, size: 1000 }) + '\n');
  assert.equal((await read(again.version)).contextUsage, null);
  await appendFile(file, line({ type: 'usage', used: 12, size: 1000 }) + '\n');
  assert.deepEqual((await read()).contextUsage, { usedTokens: 12, contextWindow: 1000, percent: 1.2 });
});

test('the same lead tree joins team, Pi and private MCP spawns, excluding other leads and cycles', async (t) => {
  const { cwd, stateDir, controlDir, writeRecord } = await controlFixture(t);
  const threadId = 'lead-thread';
  const live = new RubatoPiBridge({ descriptorPath: '/unreachable', instanceId: 'rubato' });
  t.after(() => live.close());
  live.directorySessions = [{ sessionId: 'lead-pi', serverId: 'host', cwd, title: 'Explore',
    companionLead: true, companionId: 'roo', companionTitle: 'Roo', companionSessionId: 'roo-session' }];
  const fold = live.stateFor(threadId, 'lead-pi');
  fold.fold({ type: 'task.started', payload: { taskId: 'local-team', taskType: 'local_workflow', workflowName: 'App' } });
  fold.fold({ type: 'task.started', payload: {
    taskId: 'st_owner', parentAgentId: 'local-team', label: 'Owner', role: 'owner', model: 'pi/one', effort: 'high',
  } });
  const team = path.join(stateDir, 'teams/runtime/team');
  await mkdir(team, { recursive: true });
  await writeFile(path.join(team, 'state.json'), line({ teamRunId: 'team', teamName: 'App', leadSessionId: 'lead-pi',
    members: [{ name: 'reviewer', kind: 'verifier' }] }));
  await writeFile(path.join(team, 'task-members.json'), line({ reviewer: 'st_verify' }));
  await writeRecord('st_owner', { parent_session_id: 'lead-pi', child_session_id: 'owner-runtime' });
  await writeRecord('st_two', { parent_session_id: 'owner-uuid', child_session_id: 'not-the-mcp-session' });
  await writeRecord('st_alt', { parent_session_id: 'owner-runtime' });
  await writeRecord('st_three', { depth: 1, parent_session_id: 'private-mcp', root_session_id: 'private-mcp' });
  await writeRecord('st_four', { depth: 1, parent_session_id: 'private-two', model: 'agy/example' });
  await writeRecord('st_outside', { parent_session_id: 'other-lead' });
  await writeRecord('st_orphan', { parent_session_id: 'unknown', root_session_id: 'lead-pi', depth: 3 });
  const spawn = (id, acp) => [
    { type: 'message', message: { role: 'assistant', content: [
      { type: 'toolCall', id: 'call', name: acp ? 'mcp_rubato-tools_Agent' : 'Agent', arguments: {} },
    ] } },
    { type: 'message', message: { role: 'toolResult', toolCallId: 'call',
      ...(acp ? { content: [{ type: 'text', text: `Started agent Review (${id}, running)` }] } : { details: { agentId: id } }) } },
  ];
  await conversation(stateDir, 'st_owner', 'owner-uuid', []);
  await conversation(stateDir, 'st_two', 'acp-uuid', spawn('st_three', true), true);
  await conversation(stateDir, 'st_three', 'uuid3', spawn('st_four', false));
  await conversation(stateDir, 'st_four', 'uuid4', spawn('st_owner', true), true);
  const bridge = () => live;
  const api = createAgentsService({ bridge, controlDir, resolveStateDir: () => stateDir });
  const target = { cwd, taskId: 'st_four', threadId };
  const first = await (await handleAgentsRequest(api, request('transcript', target))).json();
  const { nodes, currentId } = first.hierarchy;
  assert.equal(currentId, 'agent:st_four');
  assert.deepEqual(nodes.map((node) => [node.id, node.parentId]), [
    ['companion:roo', null], ['lead:lead-thread', 'companion:roo'],
    ['agent:st_owner', 'lead:lead-thread'], ['agent:st_verify', 'lead:lead-thread'],
    ['agent:st_alt', 'agent:st_owner'], ['agent:st_two', 'agent:st_owner'],
    ['agent:st_three', 'agent:st_two'], ['agent:st_four', 'agent:st_three'],
  ]);
  assert.equal(nodes[0].threadId, 'import:rubato:host:roo-session');
  assert.equal(nodes[1].label, 'Explore');
  assert.equal(nodes[2].team, 'App');
  assert.equal(nodes[2].role, 'owner');
  assert.equal(nodes[3].role, 'verifier');
  const again = await (await handleAgentsRequest(api, request('transcript', { ...target, version: first.version }))).json();
  assert.equal(again.unchanged, true);
  assert.deepEqual(again.hierarchy, first.hierarchy);
  const state = createSessionStateService({ bridge });
  const response = await handleSessionStateRequest(state, new Request(`http://t3/rubato/session-state?threadId=${threadId}`));
  assert.deepEqual((await response.json()).hierarchy, { currentId: 'lead:lead-thread', nodes });
});

test('a task opened from an unrelated or empty lead shows only its own branch', async (t) => {
  const { cwd, stateDir, controlDir, writeRecord } = await controlFixture(t);
  await writeRecord('st_a', { parent_session_id: 'lead-a', child_session_id: 'session-a' });
  await writeRecord('st_sibling', { parent_session_id: 'lead-a' });
  await writeRecord('st_child', { parent_session_id: 'session-a' });
  await writeRecord('st_b', { parent_session_id: 'lead-b' });
  await conversation(stateDir, 'st_a', 'session-a', []);
  await conversation(stateDir, 'st_child', 'private', [
    { type: 'message', message: { role: 'toolResult', toolName: 'Agent', details: { agentId: 'st_grandchild' } } },
  ]);
  const service = createAgentsService({ controlDir, resolveStateDir: () => stateDir,
    bridge: () => ({ agentThreadMetadata: () => ({ companionLead: true }) }) });
  for (const threadId of ['lead-b', 'empty-lead']) {
    const { hierarchy } = await service.handle('transcript', { cwd, taskId: 'st_a', threadId });
    assert.equal(hierarchy.currentId, 'agent:st_a');
    assert.deepEqual(hierarchy.nodes.map(({ id, parentId }) => [id, parentId]), [
      ['agent:st_a', null], ['agent:st_child', 'agent:st_a'], ['agent:st_grandchild', 'agent:st_child'],
    ]);
    assert.ok(hierarchy.nodes.every((node) => !node.threadId));
  }
});

test('polling a large workspace checks only live tasks and the current task, reading only changed JSON', async (t) => {
  const { stateDir, writeRecord } = await controlFixture(t);
  const record = { parent_session_id: 'lead', status: 'completed' };
  const count = 4150;
  for (let i = 0; i < count; i += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, n) => writeRecord(`st_history_${i + n}`, record)));
  }
  const running = { ...record, status: 'running' };
  await writeRecord('st_running', running);
  await writeRecord('st_other', running);
  const currentTaskId = 'st_history_0';
  const poll = () => buildAgentHierarchy({ stateDir, threadId: 'lead', currentTaskId });
  assert.equal((await poll()).nodes.length, count + 3);

  // Count real filesystem calls, including transcript discovery for reachable completed tasks.
  const stats = t.mock.method(fs, 'stat').mock;
  const reads = t.mock.method(fs, 'readFile').mock;
  const lists = t.mock.method(fs, 'readdir').mock;
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.equal((await poll()).nodes.length, count + 3);
  t.diagnostic(`unchanged: stat=${stats.callCount()} readdir=${lists.callCount()} readFile=${reads.callCount()}`);
  assert.equal(reads.callCount(), 0);
  assert.ok(stats.callCount() <= 10);
  assert.ok(lists.callCount() <= 3);
  assert.ok(!lists.calls.some(({ arguments: [dir] }) => dir === path.join(stateDir, 'tasks')));

  await writeRecord('st_running', { ...running, task_summary: 'updated in place' });
  assert.equal((await poll()).nodes.find((node) => node.taskId === 'st_running').label, 'updated in place');
  assert.deepEqual(reads.calls.map(({ arguments: [file] }) => path.basename(file)), ['st_running.json']);
  reads.resetCalls();
  await writeRecord(currentTaskId, { ...record, task_summary: 'opened history' });
  assert.equal((await poll()).nodes.find((node) => node.taskId === currentTaskId).label, 'opened history');
  assert.equal(reads.callCount(), 1);
  reads.resetCalls();
  await rm(path.join(stateDir, 'tasks', 'st_other.json'));
  await writeRecord('st_added', { parent_task_id: 'st_running', status: 'pending' });
  const updated = await poll();
  assert.equal(updated.nodes.some((node) => node.taskId === 'st_other'), false);
  assert.equal(updated.nodes.find((node) => node.taskId === 'st_added').parentId, 'agent:st_running');
  assert.deepEqual(reads.calls.map(({ arguments: [file] }) => path.basename(file)), ['st_added.json']);
});

test('workspace indexes follow team roster replacements without retaining per-thread snapshot links', async (t) => {
  const { stateDir, writeRecord } = await controlFixture(t);
  const team = path.join(stateDir, 'teams/runtime/team');
  await mkdir(team, { recursive: true });
  await writeFile(path.join(team, 'state.json'), line({ leadSessionId: 'lead' }));
  const roster = path.join(team, 'task-members.json');
  await writeFile(roster, line({ owner: 'st_first' }));
  await writeRecord('st_parent', { parent_session_id: 'lead', status: 'running' });
  const poll = (snapshot) => buildAgentHierarchy({ stateDir, threadId: 'lead', snapshot });
  const first = await poll({ agents: [{ taskId: 'st_parent' }, { taskId: 'st_live', parentAgentId: 'st_parent' }] });
  assert.equal(first.nodes.find((node) => node.taskId === 'st_live').parentId, 'agent:st_parent');
  assert.ok(first.nodes.some((node) => node.taskId === 'st_first'));
  await writeFile(`${roster}.tmp`, line({ owner: 'st_next' }));
  await fs.rename(`${roster}.tmp`, roster);
  assert.deepEqual((await poll()).nodes.map((node) => node.id), ['lead:lead', 'agent:st_parent', 'agent:st_next']);
  await rm(team, { recursive: true });
  assert.deepEqual((await poll()).nodes.map((node) => node.id), ['lead:lead', 'agent:st_parent']);
});

test('a new parent acknowledgement corrects a flat row on an unchanged child poll without forming a cycle', async (t) => {
  const { cwd, stateDir, controlDir } = await controlFixture(t);
  const target = { cwd, taskId: 'st_child', threadId: 't' };
  const agents = [{ taskId: 'st_parent' }, { taskId: 'st_child' }];
  const service = createAgentsService({ controlDir, resolveStateDir: () => stateDir,
    bridge: () => ({ sessionState: () => ({ agents, teams: [] }) }) });
  const launch = (agentId) => line({ type: 'message', message: { role: 'toolResult', toolName: 'Agent', details: { agentId } } });
  const parent = await conversation(stateDir, 'st_parent', 'parent', []);
  await conversation(stateDir, 'st_child', 'child', []);
  const first = await service.handle('transcript', target);
  assert.deepEqual(first.hierarchy.nodes.map((node) => node.parentId), [null, 'lead:t', 'lead:t']);
  await appendFile(parent, launch('st_child') + '\n' + launch('st_parent') + '\n');
  const again = await service.handle('transcript', { ...target, version: first.version });
  assert.equal(again.unchanged, true);
  assert.deepEqual(again.hierarchy.nodes.map((node) => node.parentId), [null, 'lead:t', 'agent:st_parent']);
});

async function loopback(t, handle) {
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const answer = handle(JSON.parse(raw), req);
    res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
    res.end(line(answer.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('the private registry scopes credentials to the canonical project and a live loopback parent', async (t) => {
  const { cwd, stateDir, controlDir, register } = await controlFixture(t);
  const speed = path.join(cwd, 'speed');
  assert.equal(defaultAgentControlDir({ RUBATO_AGENT_CONTROL_DIR: ` ${controlDir} `, RUBATO_AGY_SPEED_DIR: speed }), controlDir);
  assert.equal(defaultAgentControlDir({ RUBATO_AGY_SPEED_DIR: ` ${speed} ` }), path.join(speed, 'agent-control'));
  assert.equal(defaultAgentControlDir({ T3CODE_HOME: ` ${cwd} ` }), path.join(cwd, 'userdata/rubato-session-state/agent-control'));
  assert.equal(defaultAgentControlDir({}, cwd), path.join(cwd, '.rubato/t3-home/userdata/rubato-session-state/agent-control'));
  const taskId = 'st_private';
  const endpoint = { url: 'http://127.0.0.1:45678', token: 'Bearer private', parentSessionId: 'parent', pid: process.pid };
  const lookup = () => readAgentControlEndpoint(controlDir, stateDir, taskId);
  const projectFile = await register(taskId, endpoint, stateDir);
  assert.equal(lookup(), null, 'a project-local credential must not be read');
  if (process.platform !== 'win32') {
    const link = path.join(controlDir, path.basename(projectFile));
    await symlink(projectFile, link);
    assert.equal(lookup(), null, 'the registry must not follow links into a project');
    await rm(link);
  }
  for (const invalid of [
    { version: 2 }, { taskId: 'st_other' }, { stateDir: cwd }, { url: 'http://example.org:45678' },
    { url: `${endpoint.url}/path` }, { token: ' ' }, { pid: -1 }, { pid: 2 ** 31 - 1 },
  ]) {
    await register(taskId, { ...endpoint, ...invalid });
    assert.equal(lookup(), null);
  }
  await register(taskId, endpoint);
  assert.deepEqual(lookup(), endpoint);
  assert.equal(readAgentControlEndpoint(controlDir, cwd, taskId), null);
});

test('relative and home-prefixed task.state_dir reach the same live parent outside the server cwd', async (t) => {
  const { cwd, controlDir, stateDir, register } = await controlFixture(t, 'custom-tasks');
  const home = path.dirname(cwd);
  assert.notEqual(process.cwd(), cwd);
  const taskId = 'st_custom';
  const token = 'Bearer custom';
  const messages = [];
  const url = await loopback(t, (body, req) => {
    if (req.url !== '/control' || req.headers.authorization !== token) return { status: 401 };
    messages.push(body);
    return { body: { kind: 'steered' } };
  });
  const endpoint = { url, token, pid: process.pid, parentSessionId: 'owner' };
  await register(taskId, endpoint);
  const service = createAgentsService({ controlDir, resolveStateDir: project => taskStateDir(project, { home }) });
  const paths = ['.rubato/custom-tasks', '~/project/.rubato/custom-tasks'];
  for (const configured of paths) {
    await writeFile(path.join(cwd, '.rubato', 'rubato.jsonc'), line({ task: { state_dir: configured } }));
    assert.equal(await taskStateDir(cwd, { home }), stateDir);
    assert.deepEqual(readAgentControlEndpoint(controlDir, configured, taskId, { cwd, home }), endpoint);
    assert.deepEqual(await service.handle('send', { taskId, cwd, message: configured }), { outcome: 'steered' });
  }
  assert.deepEqual(messages, paths.map(message => ({ action: 'send', taskId, message })));
});

for (const runner of ['pi', 'agy']) {
  test(`${runner} ordinary and companion tasks at depths 1–3 use their own live parent for every action`, async (t) => {
    const { cwd, controlDir, stateDir, writeRecord, register } = await controlFixture(t);
    const service = createAgentsService({ controlDir, resolveStateDir: () => stateDir,
      bridge: () => ({ controlsAgents: () => assert.fail('never ask the lead for control while the parent endpoint is live') }) });
    const model = runner === 'agy' ? 'agy/gemini-4-carbon' : 'provider/first';
    const next = runner === 'agy' ? 'agy/gemini-4-neon' : 'provider/second';
    const other = runner === 'agy' ? 'provider/second' : 'agy/gemini-4-neon';
    for (const root of ['ordinary', 'companion']) {
      for (const depth of [1, 2, 3]) {
        const taskId = `st_${root}_${depth}`;
        const parentSessionId = depth === 1 ? root : `${root}-owner-${depth - 1}`;
        const token = `Bearer ${taskId}`;
        const calls = [];
        const state = { runner, model, effort: 'low', status: 'running', controllable: true, canSetModel: true };
        const url = await loopback(t, (body, req) => {
          calls.push(body);
          if (req.method !== 'POST' || req.url !== '/control' || req.headers.authorization !== token
              || req.headers['content-type'] !== 'application/json' || body.taskId !== taskId) return { status: 401 };
          if (body.action === 'liveMessage') return { body: { state,
            message: { role: 'assistant', content: [{ type: 'text', text: `${taskId} writing` }] } } };
          if (body.action === 'setModel') {
            if (body.model === other) return { body: { kind: 'incompatible_runner', reason: 'Wrong runner.' } };
            state.pendingModel = body.model;
            state.pendingEffort = body.effort;
            return { body: { state, model: body.model, effort: body.effort, pending: true } };
          }
          return { body: { state, kind: { send: 'steered', stop: 'cancelled' }[body.action] } };
        });
        await register(taskId, { url, token, parentSessionId });
        await writeRecord(taskId, { depth, root_session_id: root, parent_session_id: parentSessionId, model, status: 'idle' });
        const target = { taskId, cwd };
        const first = await service.handle('transcript', { ...target, threadId: root, live: true });
        assert.equal(first.controllable, true);
        assert.deepEqual(first.control, state);
        assert.equal(first.writing?.[0].text, `${taskId} writing`);
        assert.deepEqual(await service.handle('send', { ...target, message: '  Look here ' }), { outcome: 'steered', control: state });
        assert.deepEqual(await service.handle('setModel', { ...target, model: ` ${next} `, effort: 'high' }),
          { outcome: 'updated', model: next, effort: 'high', pending: true, control: state });
        const again = await service.handle('transcript', { ...target, version: first.version });
        assert.equal(again.unchanged, true);
        assert.equal(again.writing, undefined);
        assert.deepEqual(again.control, state);
        const refused = await handleAgentsRequest(service, request('setModel', { ...target, model: other }));
        assert.equal(refused.status, 409);
        assert.deepEqual(await refused.json(), { error: { code: 'incompatible_runner', message: 'Wrong runner.' } });
        assert.deepEqual(await service.handle('stop', target), { outcome: 'cancelled', control: state });
        assert.deepEqual(calls, [
          { taskId, action: 'liveMessage' }, { taskId, action: 'send', message: 'Look here' },
          { taskId, action: 'setModel', model: next, effort: 'high' }, { taskId, action: 'state' },
          { taskId, action: 'setModel', model: other }, { taskId, action: 'stop' },
        ]);
      }
    }
  });
}

test('a live lead never controls children of a dead or stale nested owner', async (t) => {
  const { cwd, controlDir, stateDir, register, writeRecord } = await controlFixture(t);
  const bridge = {
    controlsAgents: () => true,
    agentParentSessionId: () => 'lead-session',
    controlAgent: () => assert.fail('not the lead’s child'),
    taskControl: () => assert.fail('not the lead’s child'),
  };
  const service = createAgentsService({ controlDir, resolveStateDir: () => stateDir, bridge: () => bridge });
  for (const [index, record] of [
    { depth: 2 }, { parent_task_id: 'st_owner' }, { parent_session_id: 'owner-session' },
    { parent_session_id: 'owner-session', root_session_id: 'lead-session' },
  ].entries()) {
    const taskId = `st_nested_${index}`;
    const target = { taskId, cwd, threadId: 'lead-thread' };
    await writeRecord(taskId, { ...record, model: 'agy/gemini-4-neon', resolved_model: { reasoning: 'high' }, status: 'idle' });
    if (index > 0) {
      const url = await loopback(t, () => ({ status: index === 1 ? 401 : 404 }));
      await register(taskId, { url, token: 'stale', ...(index === 3 ? { pid: -1 } : {}) });
    }
    const result = await service.handle('transcript', { ...target, live: true });
    assert.equal(result.controllable, false);
    assert.deepEqual(result.control, { model: 'agy/gemini-4-neon', runner: 'agy', status: 'idle', effort: 'high',
      controllable: false, canSetModel: false });
    for (const action of ['send', 'stop', 'setModel']) {
      const response = await handleAgentsRequest(service, request(action, { ...target, message: 'hello', model: 'agy/gemini-4-carbon' }));
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error.code, 'unavailable');
    }
  }
});

test('connection refused on a stale owner does not route to the lead even when its task record is missing', async (t) => {
  const { cwd, controlDir, stateDir, register } = await controlFixture(t);
  const taskId = 'st_gone';
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  await new Promise((resolve) => server.close(resolve));
  await register(taskId, { url, token: 'stale', parentSessionId: 'owner' });
  const service = createAgentsService({ controlDir, resolveStateDir: () => stateDir,
    bridge: () => ({ controlsAgents: () => true, agentParentSessionId: () => 'lead' }) });
  const result = await service.handle('transcript', { taskId, cwd, threadId: 'thread' });
  assert.equal(result.controllable, false);
});

test('setModel validates the target and model and uses task_control for a legacy direct Pi child', async (t) => {
  const { RubatoPiBridge } = await import('../src/bridge.mjs');
  const bridge = new RubatoPiBridge({ descriptorPath: '/nonexistent/connection.json', instanceId: 'rubato' });
  t.after(async () => { bridge.rpcConnections.clear(); await bridge.close(); });
  const commands = [];
  bridge.rpcConnections.add({ threadId: 't', sessionId: 's', closed: false,
    async command(command) { commands.push(command); return { kind: 'updated', model: command.model }; } });
  const service = createAgentsService({ bridge: () => bridge });
  for (const invalid of [{ model: 'test/target' }, { threadId: 't', model: ' ' }, { threadId: 't', model: 2 }]) {
    const response = await handleAgentsRequest(service, request('setModel', { taskId: 'st_x', ...invalid }));
    assert.equal(response.status, 400);
  }
  assert.deepEqual(await service.handle('setModel', { taskId: 'st_x', threadId: 't', model: 'test/target' }),
    { outcome: 'updated', model: 'test/target' });
  assert.deepEqual(commands, [{ type: 'task_control', taskId: 'st_x', action: 'setModel', model: 'test/target' }]);
});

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
  const { hierarchy, ...body } = await read.json();
  assert.deepEqual(body, { found: true, version: 'v', items: [], controllable: false, contextUsage: null });
  assert.equal(hierarchy.currentId, 'agent:st_a');
  assert.deepEqual(hierarchy.nodes.map(({ id, parentId }) => [id, parentId]), [['agent:st_a', null]]);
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

test('an AGY lead without a registry entry can still expose its child state and model control', async (t) => {
  const { createAgyLeadControlServer } = await import('../agy-native-tools.mjs');
  const { controlDir, stateDir, cwd } = await controlFixture(t);
  const state = { model: 'agy/gemini-4-carbon', runner: 'agy', status: 'running', controllable: true, canSetModel: true };
  const actions = [];
  const rpcHandlers = new Map([['rubato.task.control', (body) => {
    actions.push(body.action);
    if (body.action === 'setModel') return { kind: 'updated', model: body.model, state: { ...state, model: body.model } };
    return { state, message: { role: 'assistant', content: [{ type: 'text', text: 'Working' }] } };
  }]]);
  const server = await createAgyLeadControlServer({ extensionRunner: { extensions: [{ rpcHandlers }] } });
  t.after(() => server.close());
  const target = { threadId: 'agy-lead', taskId: 'st_direct', cwd };
  writeAgyControlEndpoint(controlDir, target.threadId, server);
  const service = createAgentsService({ bridge: () => undefined, controlDir, agyStateDir: controlDir, resolveStateDir: () => stateDir });
  const read = await service.handle('transcript', target);
  assert.deepEqual(read.control, state);
  assert.equal(read.writing, undefined);
  const live = await service.handle('transcript', { ...target, live: true });
  assert.deepEqual(live.control, state);
  assert.equal(live.writing[0].text, 'Working');
  const model = 'agy/gemini-4-argon';
  assert.deepEqual(await service.handle('setModel', { ...target, model }), { outcome: 'updated', model, control: { ...state, model } });
  assert.deepEqual(actions, ['state', 'liveMessage', 'setModel']);
  rpcHandlers.clear();
  assert.equal((await service.handle('transcript', target)).controllable, true, 'an older extension still supports send/stop');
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
