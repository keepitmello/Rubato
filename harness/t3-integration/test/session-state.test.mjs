import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { setImmediate as nextTurn } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import {
  SessionStateFold,
  createSessionStateService,
  handleSessionStateRequest,
  readAgySessionStateRecord,
  writeAgySessionState,
} from '../src/session-state.mjs';
import { RubatoPiBridge } from '../src/bridge.mjs';

const members = [
  { name: 'owner', task_id: 'st_owner', role: 'owner', task_summary: 'Implement mobile changes' },
  { name: 'verifier', task_id: 'st_verifier', role: 'verifier', task_summary: 'Verify mobile changes' },
];
const tick = (fold, task) => fold.feed({ type: 'extension_event', name: 'rubato.task.updated', data: { tasks: [task] } });

test('a team and its members fold into rows the Agents panel joins by team id and spawn call', () => {
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's1' });
  fold.feed({ type: 'agent_start' });
  fold.feed({ type: 'tool_execution_start', toolName: 'team_create', toolCallId: 'call_team', args: { team_name: 'mobile-team' } });
  fold.feed({ type: 'tool_execution_end', toolName: 'team_create', toolCallId: 'call_team', isError: false,
    result: { details: { kind: 'created', team_name: 'mobile-team', team_run_id: 'run_team', members } } });
  tick(fold, { task_id: 'st_owner', status: 'running', live_progress: { current_tool: 'read' } });
  fold.feed({ type: 'extension_event', name: 'rubato.team.board.updated', data: { teams: [{ team_run_id: 'run_team', team_name: 'mobile-team',
    tasks: [{ id: '1', subject: 'Port', description: 'Port it', status: 'in_progress', owner: 'owner', blocked_by: [] }] }] } });
  const state = fold.snapshot();
  assert.equal(state.teams.length, 1);
  const [team] = state.teams;
  assert.equal(team.name, 'mobile-team');
  assert.equal(team.spawnToolCallId, 'call_team');
  assert.deepEqual(team.members.sort(), ['st_owner', 'st_verifier']);
  assert.equal(team.board.tasks[0].subject, 'Port');
  const owner = state.agents.find((agent) => agent.taskId === 'st_owner');
  assert.equal(owner.teamRunId, team.teamRunId);
  assert.equal(owner.parentAgentId, team.teamRunId);
  assert.equal(owner.memberName, 'owner');
  assert.equal(owner.status, 'running');
  assert.equal(owner.spawnToolCallId, 'call_team');
});

test('a resident member that ends its turn rests; the team follows its members to the end', () => {
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's1' });
  fold.feed({ type: 'agent_start' });
  fold.feed({ type: 'tool_execution_end', toolName: 'team_create', toolCallId: 'call_team', isError: false,
    result: { details: { kind: 'created', team_name: 'mobile-team', team_run_id: 'run_team', members } } });
  tick(fold, { task_id: 'st_owner', status: 'completed', residency_state: 'resident', final_response: 'Done porting.' });
  // Not `waiting`: T3 reads that as work in progress, and the panel drew a resting member thinking.
  assert.equal(fold.snapshot().agents.find((agent) => agent.taskId === 'st_owner').status, 'idle');
  tick(fold, { task_id: 'st_owner', status: 'completed', final_response: 'Done porting.' });
  tick(fold, { task_id: 'st_verifier', status: 'failed', error: 'Build broke' });
  const state = fold.snapshot();
  assert.equal(state.agents.find((agent) => agent.taskId === 'st_owner').status, 'completed');
  assert.equal(state.teams[0].status, 'failed');
});

test('a team whose members all rest is idle, and a wake makes it and the member run again', () => {
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's1' });
  fold.feed({ type: 'agent_start' });
  fold.feed({ type: 'tool_execution_end', toolName: 'team_create', toolCallId: 'call_team', isError: false,
    result: { details: { kind: 'created', team_name: 'mobile-team', team_run_id: 'run_team', members } } });
  const status = (id) => fold.snapshot().agents.find((agent) => agent.taskId === id).status;
  tick(fold, { task_id: 'st_owner', status: 'completed', residency_state: 'resident', final_response: 'Waiting on review.' });
  tick(fold, { task_id: 'st_verifier', status: 'completed', residency_state: 'resident', final_response: 'Nothing to check yet.' });
  assert.deepEqual([status('st_owner'), status('st_verifier'), fold.snapshot().teams[0].status], ['idle', 'idle', 'idle']);
  tick(fold, { task_id: 'st_owner', status: 'running', residency_state: 'resident' });
  assert.deepEqual([status('st_owner'), fold.snapshot().teams[0].status], ['running', 'running']);
});

// A resident child's record keeps its last tracked run; the engine's `member_turn` says what it
// did since (task-rpc-bridge member-turn-watch.ts).
const teamFold = () => {
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's1' });
  fold.feed({ type: 'agent_start' });
  fold.feed({ type: 'tool_execution_end', toolName: 'team_create', toolCallId: 'call_team', isError: false,
    result: { details: { kind: 'created', team_name: 'mobile-team', team_run_id: 'run_team', members } } });
  return fold;
};
const agentRow = (fold, id) => fold.snapshot().agents.find((agent) => agent.taskId === id);
const firstRun = { task_id: 'st_verifier', status: 'completed', residency_state: 'resident', final_response: 'Baseline checks saved.\nMore.' };

test("a resting member's line follows its latest final message, not the record's first run", () => {
  const fold = teamFold();
  tick(fold, firstRun);
  assert.equal(agentRow(fold, 'st_verifier').activity, 'Baseline checks saved.');
  tick(fold, { ...firstRun, member_turn: { state: 'resting', final_response: 'Verified up to 0e4924c98.\nDetails below.' } });
  const row = agentRow(fold, 'st_verifier');
  assert.equal(row.status, 'idle');
  assert.equal(row.activity, 'Verified up to 0e4924c98.');
  assert.equal(row.result, undefined);
  assert.equal(row.awaiting, undefined);
});

test('a member whose own background work will wake it rests with that work named; nothing pending rests bare', () => {
  const fold = teamFold();
  tick(fold, { ...firstRun, member_turn: { state: 'resting', final_response: 'Suite started.',
    awaiting: [{ id: 'bash_9', description: 'bun test (pi-runtime)' }] } });
  assert.deepEqual(agentRow(fold, 'st_verifier').awaiting, [{ id: 'bash_9', description: 'bun test (pi-runtime)' }]);
  assert.equal(agentRow(fold, 'st_verifier').status, 'idle');
  tick(fold, { ...firstRun, member_turn: { state: 'resting', final_response: 'Suite passed.', awaiting: [] } });
  assert.equal(agentRow(fold, 'st_verifier').awaiting, undefined);
  assert.equal(agentRow(fold, 'st_verifier').activity, 'Suite passed.');
});

test('a member its inbox woke works, with its team, though its record still says completed', () => {
  const fold = teamFold();
  tick(fold, firstRun);
  tick(fold, { task_id: 'st_owner', status: 'completed', residency_state: 'resident', final_response: 'Ported.' });
  assert.equal(fold.snapshot().teams[0].status, 'idle');
  tick(fold, { ...firstRun, live_progress: { current_tool: 'bash npm test' },
    member_turn: { state: 'working', assignment: { from: 'lead', summary: 'Recheck feat/companion' } } });
  const row = agentRow(fold, 'st_verifier');
  assert.equal(row.status, 'running');
  assert.equal(row.activity, 'bash npm test');
  assert.deepEqual(row.assignment, { from: 'lead', summary: 'Recheck feat/companion' });
  assert.equal(fold.snapshot().teams[0].status, 'running');
});

test('an agent outside a team that ended its turn on its own background work waits, then ends with its latest answer', () => {
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's1' });
  const base = { task_id: 'st_solo', status: 'completed', residency_state: 'resident', final_response: 'Kicked off the build.' };
  tick(fold, { ...base, member_turn: { state: 'resting', final_response: 'Kicked off the build.',
    awaiting: [{ id: 'bash_2', description: 'npm run build' }] } });
  assert.equal(agentRow(fold, 'st_solo').status, 'idle');
  assert.deepEqual(agentRow(fold, 'st_solo').awaiting, [{ id: 'bash_2', description: 'npm run build' }]);
  tick(fold, { ...base, member_turn: { state: 'working' } });
  assert.equal(agentRow(fold, 'st_solo').status, 'running');
  tick(fold, { ...base, member_turn: { state: 'resting', final_response: 'Build passed.', awaiting: [] } });
  assert.equal(agentRow(fold, 'st_solo').status, 'completed');
  assert.equal(agentRow(fold, 'st_solo').result, 'Build passed.');
});

test('the session speed score comes from the engine and clears with null', () => {
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's1' });
  fold.feed({ type: 'extension_event', name: 'rubato.speed.updated', data: { speed: 87 } });
  assert.equal(fold.snapshot().speedIndex, 87);
  fold.feed({ type: 'extension_event', name: 'rubato.speed.updated', data: { speed: null } });
  assert.equal(fold.snapshot().speedIndex, null);
});

test('the route answers a thread it has never seen with an empty state', async () => {
  const response = await handleSessionStateRequest({ read: () => null }, new Request('http://x/rubato/session-state?threadId=t9'));
  assert.deepEqual(await response.json(), { speedIndex: null, agents: [], teams: [], cache: null });
  const bad = await handleSessionStateRequest({ read: () => null }, new Request('http://x/rubato/session-state'));
  assert.equal(bad.status, 400);
});

test('roster polls keep agent and team rows without resolving the activity hierarchy', async () => {
  const url = 'http://t3/rubato/session-state?threadId=one';
  const snapshot = { speedIndex: 30, agents: [{ taskId: 'child', status: 'running' }],
    teams: [{ teamRunId: 'team', members: ['child'] }], cache: { warm: true } };
  const hierarchy = { nodes: [{ id: 'lead:one' }, { id: 'agent:child', parentId: 'lead:one' }] };
  let traversals = 0;
  const service = { read: () => snapshot, hierarchy: async () => { traversals++; return hierarchy; } };
  const type = 'application/vnd.rubato.agent-roster+json';
  const roster = await handleSessionStateRequest(service, new Request(url, { headers: { accept: type } }));
  assert.equal(roster.headers.get('content-type'), type);
  assert.equal(roster.headers.get('vary'), 'Accept');
  assert.deepEqual(await roster.json(), { speedIndex: 30, agents: snapshot.agents, teams: snapshot.teams });
  assert.equal(traversals, 0);

  const full = await handleSessionStateRequest(service, new Request(url));
  assert.deepEqual(await full.json(), { ...snapshot, hierarchy });
  assert.equal(traversals, 1);
});

test('the session route includes a creator without agents and omits a lone lead', async (t) => {
  const live = new RubatoPiBridge({ descriptorPath: '/unused', instanceId: 'rubato' });
  t.after(() => live.close());
  live.boundSession = async (threadId) => ({ sessionId: `${threadId}-session` });
  live.stateFor('companion-thread', 'segno-session');
  live.directorySessions = [
    { sessionId: 'assigned-session', title: 'Assigned', companionLead: true, companionSessionId: 'segno-session', companionTitle: 'Segno' },
    { sessionId: 'personal-session', title: 'Personal' },
  ];
  const service = createSessionStateService({ bridge: () => live });
  const read = async (threadId) => (await handleSessionStateRequest(service,
    new Request(`http://t3/rubato/session-state?threadId=${threadId}`))).json();
  assert.deepEqual((await read('assigned')).hierarchy, { currentId: 'lead:assigned', nodes: [
    { id: 'companion:segno', parentId: null, label: 'Segno', kind: 'companion', companionId: 'segno', threadId: 'companion-thread' },
    { id: 'lead:assigned', parentId: 'companion:segno', label: 'Assigned', kind: 'lead', threadId: 'assigned' },
  ] });
  assert.equal('hierarchy' in await read('personal'), false);
});

test('a detached ACP lead finds nested launches in the workspace named by its bridge session', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rb-agy-flow-'));
  const previous = process.env.RUBATO_PI_CODING_AGENT_DIR;
  process.env.RUBATO_PI_CODING_AGENT_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.RUBATO_PI_CODING_AGENT_DIR;
    else process.env.RUBATO_PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const threadId = 'detached';
  const fold = new SessionStateFold({ threadId, sessionId: threadId });
  tick(fold, { task_id: 'st_owner', status: 'running' });
  assert.equal(writeAgySessionState(root, threadId, fold), true);
  const bridgeDir = path.join(root, 'agy-bridge-sessions');
  await mkdir(bridgeDir);
  await writeFile(path.join(bridgeDir, `${threadId}.jsonl`), JSON.stringify({ type: 'session', id: threadId, cwd: root }));
  const child = path.join(root, '.rubato', 'task', 'children', 'st_owner');
  await mkdir(child, { recursive: true });
  await writeFile(path.join(child, 'acp-transcript.jsonl'), JSON.stringify({ type: 'message',
    message: { role: 'toolResult', toolName: 'Agent', content: 'Started agent Check (st_nested, running)' } }));
  const service = createSessionStateService({ bridge: () => null, agySpeedDir: root });
  const response = await handleSessionStateRequest(service, new Request(`http://t3/rubato/session-state?threadId=${threadId}`));
  const { hierarchy } = await response.json();
  assert.deepEqual(hierarchy.nodes.map((node) => [node.id, node.parentId]), [
    ['lead:detached', null], ['agent:st_owner', 'lead:detached'], ['agent:st_nested', 'agent:st_owner'],
  ]);
});

test('a thread bound to another session shows nothing of the previous one', () => {
  const fold = new SessionStateFold({ threadId: 't1', sessionId: 's-before' });
  fold.feed({ type: 'extension_event', name: 'rubato.task.updated', data: { tasks: [{ task_id: 'st_a', status: 'running' }] } });
  fold.feed({ type: 'extension_event', name: 'rubato.speed.updated', data: { speed: 50 } });
  fold.rebind('s-after');
  assert.deepEqual(fold.snapshot().agents, []);
  assert.equal(fold.snapshot().speedIndex, null);
});

test('a GUI restart finds every agent row and the speed again, however long the session ran', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rubato-session-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const threadId = 'import:rubato:server:session-1';
  const before = new RubatoPiBridge({ descriptorPath: '/unused', instanceId: 'rubato', sessionStateDir: dir });
  const fold = before.stateFor(threadId, 's1');
  for (let index = 0; index < 400; index++) tick(fold, { task_id: `st_${index}`, status: 'completed', final_response: `result ${index}` });
  fold.feed({ type: 'extension_event', name: 'rubato.speed.updated', data: { speed: 61 } });
  await before.close();

  const after = new RubatoPiBridge({ descriptorPath: '/unused', instanceId: 'rubato', sessionStateDir: dir });
  t.after(() => after.close());
  const shown = after.sessionState(threadId);
  assert.equal(shown.agents.length, 400);
  assert.equal(shown.agents[0].result, 'result 0');
  assert.equal(shown.speedIndex, 61);
  // The same session reattached keeps them; another session shows nothing of them.
  assert.equal(after.stateFor(threadId, 's1').snapshot().agents.length, 400);
  after.stateFor(threadId, 's2');
  assert.deepEqual(after.sessionState(threadId).agents, []);
  await after.flushStates();
  const third = new RubatoPiBridge({ descriptorPath: '/unused', instanceId: 'rubato', sessionStateDir: dir });
  t.after(() => third.close());
  assert.deepEqual(third.sessionState(threadId).agents, []);
});

const defer = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
test("a graceful GUI close waits for an already-started debounced session-state write", { timeout: 5000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "state-close-"));
  const started = defer();
  const release = defer();
  const bridge = new RubatoPiBridge({ sessionStateDir: dir });
  const originalWrite = bridge.writeState.bind(bridge);
  const writes = [];
  // Delay the disk boundary, without changing save scheduling or close/flush behavior.
  bridge.writeState = (...args) => {
    const write = (async () => { started.resolve(); await release.promise; await originalWrite(...args); })();
    writes.push(write);
    return write;
  };
  let closing;
  try {
    bridge.stateFor("new-v2-thread", "native-session").feed({
      type: "extension_event", name: "rubato.speed.updated", data: { speed: 61 },
    });
    await started.promise;
    let returned = false;
    closing = bridge.close().then(() => { returned = true; });
    await nextTurn();
    assert.equal(returned, false, "close returned while the last state write was still blocked");
  } finally {
    release.resolve();
    await closing;
    await Promise.all(writes);
    await rm(dir, { recursive: true, force: true });
  }
});

test('createSessionStateService serves persisted AGY team/agent/board state when bridge has no native thread', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-session-state-'));
  try {
    const fold = new SessionStateFold({ threadId: 'agy-thread-1', sessionId: 'agy-thread-1' });
    fold.feed({ type: 'tool_execution_start', toolName: 'team_create', toolCallId: 'agy-call-1', args: { team_name: 'win-e2e' } });
    fold.feed({
      type: 'tool_execution_end',
      toolName: 'team_create',
      toolCallId: 'agy-call-1',
      isError: false,
      result: { details: { team_run_id: 'team-agy-1', status: 'active', members } },
    });
    fold.feed({
      type: 'extension_event',
      name: 'rubato.team.board.updated',
      data: {
        teams: [{ team_run_id: 'team-agy-1', tasks: [{ id: '1', subject: 'Audit Windows', description: 'Check msearch', status: 'in_progress', owner: 'owner' }] }],
      },
    });
    assert.equal(writeAgySessionState(dir, 'agy-thread-1', fold), true);
    const service = createSessionStateService({ bridge: () => null, agySpeedDir: dir });
    const state = service.read('agy-thread-1');
    assert.equal(state.teams.length, 1);
    assert.equal(state.teams[0].name, 'win-e2e');
    assert.equal(state.teams[0].runtimeTeamRunId, 'team-agy-1');
    assert.equal(state.teams[0].board.tasks[0].subject, 'Audit Windows');
    assert.equal(state.agents.length, 2);
    const response = await handleSessionStateRequest(service, new Request('http://t3/rubato/session-state?threadId=agy-thread-1'));
    const { hierarchy } = await response.json();
    assert.equal(hierarchy.currentId, 'lead:agy-thread-1');
    assert.deepEqual(hierarchy.nodes.map((node) => [node.kind, node.parentId, node.team]), [
      ['lead', null, undefined], ['agent', hierarchy.currentId, 'win-e2e'], ['agent', hierarchy.currentId, 'win-e2e'],
    ]);

    // Even when a live native RubatoPiBridge is running, it does not own an AGY thread
    // and must fall through to the persisted AGY team/agent/board state.
    const liveBridge = new RubatoPiBridge({ descriptorPath: '/nonexistent/connection.json', instanceId: 'rubato' });
    try {
      const liveService = createSessionStateService({ bridge: () => liveBridge, agySpeedDir: dir });
      const liveState = liveService.read('agy-thread-1');
      assert.equal(liveState.teams.length, 1);
      assert.equal(liveState.teams[0].name, 'win-e2e');
      assert.equal(liveState.teams[0].runtimeTeamRunId, 'team-agy-1');
      assert.equal(liveState.agents.length, 2);
    } finally {
      await liveBridge.close();
    }

    const record = readAgySessionStateRecord(dir, 'agy-thread-1');
    const restored = SessionStateFold.restore(record.saved, { threadId: 'agy-thread-1' });
    assert.equal(restored.snapshot().teams[0].name, 'win-e2e');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('replacing a failed team member drops the old attempt from snapshot and keeps the live team under way while idle', () => {
  const fold = new SessionStateFold({ threadId: 't-replace', sessionId: 's-replace' });
  fold.feed({ type: 'agent_start' });
  fold.feed({
    type: 'tool_execution_end',
    toolName: 'team_create',
    toolCallId: 'call_team',
    isError: false,
    result: { details: { kind: 'created', team_name: 'updater', team_run_id: 'run_u', members } },
  });
  tick(fold, { task_id: 'st_owner', status: 'failed', error: 'token blocked' });
  // Failed member does not linger in live team roster even before replacement.
  assert.deepEqual(fold.snapshot().teams[0].members, ['st_verifier']);
  assert.equal(fold.snapshot().agents.some((a) => a.taskId === 'st_owner'), false);

  fold.feed({
    type: 'tool_execution_end',
    toolName: 'team_replace_member',
    toolCallId: 'call_rep',
    isError: false,
    result: {
      details: {
        kind: 'replaced',
        team_run_id: 'run_u',
        previous_task_id: 'st_owner',
        member: { name: 'owner', task_id: 'st_owner_2', role: 'owner', task_summary: 'Retry owner' },
      },
    },
  });
  tick(fold, { task_id: 'st_owner_2', status: 'completed', residency_state: 'resident', final_response: 'Ready.' });
  tick(fold, { task_id: 'st_verifier', status: 'completed', residency_state: 'resident', final_response: 'Standing by.' });
  const snap = fold.snapshot();
  assert.deepEqual(snap.teams[0].members.sort(), ['st_owner_2', 'st_verifier']);
  assert.equal(snap.agents.some((a) => a.taskId === 'st_owner'), false);
  // Both members are idle, but the team is still alive until deleted/settled.
  assert.equal(fold.hasAgentsUnderWay(), true);

  fold.feed({
    type: 'tool_execution_end',
    toolName: 'team_delete',
    toolCallId: 'call_del',
    isError: false,
    result: { details: { kind: 'deleted', team_run_id: 'run_u' } },
  });
  assert.equal(fold.hasAgentsUnderWay(), false);
});
