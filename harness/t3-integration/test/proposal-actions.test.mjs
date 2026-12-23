import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { writeSettings, writeState } from '../../companion/companion.mjs';
import { listPresentations } from '../../companion/presentations.mjs';
import { deliverProposals, syncProposalDecision } from '../../companion/proposal-delivery.mjs';
import { hashContent, mutateProposal, readProposals, readRejectedFingerprints, writeProposal } from '../../companion/proposal-store.mjs';
import { companionEnv } from '../../companion/registry.mjs';
import { serveProfile } from '../../pi-server/src/profile-server.mjs';
import { RpcWorker } from '../../pi-server/src/rpc-worker.mjs';
import { RubatoPiBridge } from '../src/bridge.mjs';
import { createProposalActions } from '../src/memory/proposal-actions.mjs';
import { createMemoryService, handleMemoryRequest } from '../src/memory/service.mjs';

async function setup(t, { inventory = false } = {}) {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'rb-lead-')));
  // The T3 bridge logger resolves os.homedir() independently of the engine env.
  t.mock.method(os, 'homedir', () => home);
  // The app deliberately suppresses ordinary *stored* sessions in the OS temp
  // root. Give this one disposable workspace the same location policy as a repo.
  const cwd = inventory ? await realpath(await mkdtemp(path.join(import.meta.dirname, '.rb-workspace-')))
    : path.join(home, 'workspace');
  let service;
  let bridge;
  t.after(async () => {
    await bridge?.close();
    await service?.close();
    if (inventory) await rm(cwd, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });
  const agent = path.join(home, 'agent');
  const memoryRoot = path.join(home, 'memory');
  const env = { HOME: home, RUBATO_ENVIRONMENT_ID: 'local-fixture', RUBATO_PI_CODING_AGENT_DIR: agent };
  const options = { home, env, memoryRoot, repoRoot: path.join(home, 'rubato') };
  if (inventory) {
    // The disposable workspace below this test is itself inside Rubato.
    await mkdir(path.join(options.repoRoot, '.git'), { recursive: true });
    await mkdir(path.join(options.repoRoot, 'harness', 'skills'), { recursive: true });
  }
  await mkdir(cwd, { recursive: true });
  await writeFile(path.join(cwd, 'app.js'), 'before');
  const relevantHashes = { 'app.js': hashContent('before') };
  const id = 'sp-test';
  await writeProposal(memoryRoot, {
    version: 2, id, state: 'drafted', kind: 'structural', operation: 'note', fingerprint: 'fixture', skillName: 'double-click',
    origin: { workspacePath: cwd, environment: env.RUBATO_ENVIRONMENT_ID },
    target: { owner: inventory ? 'author' : 'user', type: inventory ? 'rubato-internal' : 'workspace',
      relevantHashes, baseRevision: hashContent(JSON.stringify(relevantHashes)),
      stableId: 'double-click', checkSpec: '두 번 눌러도 주문은 한 건만 생겨.' },
    brief: { action: '중복 주문을 막아 줘.' }, action: {}, details: { draft: 'PRIVATE_RAW_DRAFT' },
  });
  const edit = fn => mutateProposal(memoryRoot, id, fn);
  const proposal = await edit(p => ({ ...p, state: 'ready_for_user', publication: { revision: p.revision + 1 } }));
  const input = { id, revision: proposal.revision, requestId: 'clicked-once' };
  async function engine() {
    const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(home)}` : path.join(home, 'pi.sock');
    const cliPath = path.resolve(import.meta.dirname, '../../scheduler/test/fixtures/agent.mjs');
    service = await serveProfile({ socketPath, agentDir: agent,
      workerFactory: metadata => new RpcWorker(metadata, { cliPath, env }) });
    if (inventory) bridge = new RubatoPiBridge({ descriptorPath: service.descriptorPath,
      instanceId: 'rubato-test', findEngine: async () => service.descriptor });
    return service.host;
  }
  async function transcript(host, sessionId) {
    const row = await host.resolveSession(sessionId);
    assert.equal(row.cwd, cwd);
    assert.ok(!row.companion && !row.sideChatOf && !row.systemPrompt);
    assert.equal((await readdir(path.join(agent, 'sessions'))).filter(f => f.endsWith('.jsonl')).length, 1);
    const records = (await readFile(row.file, 'utf8')).trim().split('\n').map(s => JSON.parse(s));
    const users = records.filter(r => r.message?.role === 'user');
    assert.equal(users.length, 1);
    if (bridge) {
      const offered = await bridge.inventory();
      assert.deepEqual(offered.map(s => s.sessionId), [sessionId]);
      assert.equal(offered[0].cwd, cwd);
      assert.equal(bridge.ownsSession(sessionId), false);
      const snapshot = await bridge.transcript(sessionId);
      const messages = bridge.importedMessages(sessionId, snapshot.messages, 'test-thread');
      assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.text), [users[0].message.content]);
    }
    return users[0].message.content;
  }
  return { options, cwd, edit, input, proposal, engine, transcript, read: () => readProposals(memoryRoot)[0] };
}

test('two confirmed clicks, real profile socket and lead, restart, explicit resolution', async t => {
  const { engine, transcript, options, input, proposal, read } = await setup(t, { inventory: true });
  const host = await engine();
  const first = createProposalActions(options);
  const second = createProposalActions(options);
  const [a, b] = await Promise.all([
    first.dispatch({ ...input, workspacePath: '/', goal: 'BODY_OVERRIDE', command: 'BODY_OVERRIDE' }),
    second.dispatch({ ...input, requestId: 'second' }),
  ]);
  assert.deepEqual(a.proposal.action, b.proposal.action);
  assert.equal(a.proposal.state, 'in_progress');
  const { sessionId, requestId } = a.proposal.action;
  assert.ok(['clicked-once', 'second'].includes(requestId));
  assert.deepEqual(await createProposalActions(options).dispatch(input), a);
  const text = await transcript(host, sessionId);
  assert.ok(text.includes(proposal.brief.action) && text.includes(proposal.target.checkSpec));
  assert.doesNotMatch(text, /PRIVATE_RAW_DRAFT|BODY_OVERRIDE/);
  assert.equal(read().state, 'in_progress');
  await assert.rejects(first.markFixed(input), { status: 409 });
  const result = await first.markFixed({ id: input.id, revision: read().revision });
  assert.equal(result.proposal.state, 'approved');
  assert.equal(read().decision.kind, 'fixed');
  assert.equal(read().action.sessionId, sessionId);
  await assert.rejects(second.dispatch(input), { status: 409 });
});

test('HTTP confirmation, progress lookup and mark-fixed refer to one ordinary lead', async t => {
  const { options, input, engine, transcript, read, edit } = await setup(t);
  const host = await engine();
  const service = createMemoryService({ env: { ...options.env, RUBATO_MEMORY_HOME: options.memoryRoot },
    skillProposals: { repoRoot: options.repoRoot } });
  const post = async (action, body, expected = 200) => {
    const response = await handleMemoryRequest(service, new Request(`http://localhost/rubato/memory/skill-proposal-${action}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result.error));
    return result;
  };
  const { proposal: started } = await post('dispatch', input);
  assert.equal(started.status, 'pending');
  assert.equal(started.draftContent, started.details.draft);
  const progress = await post('show', { id: input.id });
  assert.equal(progress.state, 'in_progress');
  assert.equal(progress.action.sessionId, started.action.sessionId);
  await transcript(host, progress.action.sessionId);
  const { proposal: fixed } = await post('mark-fixed', { id: input.id, revision: progress.revision });
  assert.equal(fixed.status, 'approved');
  assert.equal(fixed.decidedAt, fixed.decision.at);
  assert.equal(read().decision.kind, 'fixed');
  await edit(p => ({ ...p, state: 'ready_for_user', target: { ...p.target, type: 'rubato-internal', owner: 'author' } }));
  for (const action of ['dispatch', 'mark-fixed']) await post(action, { id: input.id }, 403);
});

test('reject after dispatch closes the room card, suppresses repeats and preserves the original lead', async t => {
  const { options, input, engine, transcript, read, edit } = await setup(t);
  const host = await engine();
  const env = { ...options.env, RUBATO_MEMORY_HOME: options.memoryRoot };
  const room = companionEnv('segno', env);
  writeSettings({ enabled: true }, room);
  writeState({ sessionId: 'room' }, room);
  await edit(p => ({ ...p, brief: { ...p.brief, locale: 'ko' },
    review: { reviewer: 'segno', verdict: 'ready_for_user', summary: '중복 주문을 막아요.' },
    publication: { ...p.publication, chatDeliveryId: `${p.id}:${p.publication.revision}` } }));
  assert.deepEqual(await deliverProposals(options), { sent: 1, failed: 0 });
  const service = createMemoryService({ env, skillProposals: { repoRoot: options.repoRoot } });
  const { proposal: started } = await service.handle('skill-proposal-dispatch', { ...input, revision: read().revision });
  const message = await transcript(host, started.action.sessionId);
  const card = () => listPresentations(room).presentations[0].resolved;
  assert.equal(card().actionId, 'in_progress');
  const reject = revision => service.handle('skill-proposal-reject', {
    id: input.id, revision, reason: '  별도로 검토  ', requestId: 'reject-not-dispatch',
  });
  await assert.rejects(reject(input.revision), { status: 409, code: 'stale-revision' });
  await assert.rejects(service.handle('skill-proposal-approve', { id: input.id }), { status: 409 });
  assert.equal(readRejectedFingerprints(options.memoryRoot).length, 0);
  const { proposal: rejected } = await reject(started.revision);
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.rejectReason, '별도로 검토');
  assert.deepEqual(read().action, started.action);
  assert.equal(read().decision.kind, 'rejected');
  assert.equal(card().replyText, '거절됨');
  syncProposalDecision(started, env);
  assert.equal(card().actionId, 'rejected');
  assert.equal(listPresentations(room).unreadCount, 0);
  assert.deepEqual(readRejectedFingerprints(options.memoryRoot).map(r => r.fingerprint), [started.fingerprint]);
  assert.equal(await writeProposal(options.memoryRoot, { ...read(), id: 'sp-repeat', state: 'drafted' }), undefined);
  assert.equal((await service.handle('skill-proposals', { status: 'pending' })).proposals.length, 0);
  await assert.rejects(reject(rejected.revision), { status: 409, code: 'already-decided' });
  await assert.rejects(service.handle('skill-proposal-dispatch', input), { status: 409 });
  assert.equal(await transcript(host, started.action.sessionId), message);
});

test('reject cannot interrupt a live launch reservation or close an in-progress skill', async t => {
  const { options, input, edit, read } = await setup(t);
  const service = createMemoryService({ env: { ...options.env, RUBATO_MEMORY_HOME: options.memoryRoot },
    skillProposals: { repoRoot: options.repoRoot } });
  const reject = () => service.handle('skill-proposal-reject', { id: input.id, revision: read().revision });
  await edit(p => ({ ...p, state: 'in_progress', action: { result: 'starting', pid: process.pid } }));
  await assert.rejects(reject(), { status: 409, code: 'stale-revision' });
  await edit(p => ({ ...p, kind: 'skill', operation: 'create', action: {}, target: { type: 'user-skill', owner: 'user' } }));
  await assert.rejects(reject(), { status: 409, code: 'already-decided' });
  assert.equal(read().state, 'in_progress');
  assert.equal(readRejectedFingerprints(options.memoryRoot).length, 0);
});

test('a process dying after delivery but before recording success reuses its session and first turn', async t => {
  const { options, input, engine, transcript, read, cwd } = await setup(t);
  const host = await engine();
  const url = file => new URL(`../src/memory/${file}.mjs`, import.meta.url).href;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { createProposalActions } from '${url('proposal-actions')}';
    import { proposalLead } from '${url('proposal-lead')}';
    const opts = ${JSON.stringify(options)};
    const real = proposalLead(opts);
    opts.lead = { ...real, async start(...args) { await real.start(...args); process.exit(0); } };
    await createProposalActions(opts).dispatch(${JSON.stringify(input)});
    process.exit(1);
  `], { env: { ...process.env, ...options.env } });
  const receipt = read().action;
  assert.equal(receipt.result, 'starting');
  await writeFile(path.join(cwd, 'app.js'), 'a change from the running lead');
  const { proposal } = await createProposalActions(options).dispatch(input);
  assert.equal(proposal.action.sessionId, receipt.sessionId);
  assert.equal(proposal.action.result, 'started');
  await transcript(host, receipt.sessionId);
});

test('offline engine leaves a retryable, unlisted reservation; restart publishes it exactly once', async t => {
  const { options, input, engine, transcript, read } = await setup(t);
  await assert.rejects(createProposalActions(options).dispatch(input), { status: 503 });
  assert.equal(read().state, 'ready_for_user');
  const receipt = read().action;
  const host = await engine();
  const { proposal } = await createProposalActions(options).dispatch(input);
  assert.equal(proposal.action.sessionId, receipt.sessionId);
  await transcript(host, receipt.sessionId);
});

test('a stale offline reservation never prompts a lead before the snapshot matches again', async t => {
  const { options, input, engine, transcript, read, cwd } = await setup(t);
  const actions = createProposalActions(options);
  await assert.rejects(actions.dispatch(input), { status: 503 });
  const { sessionId } = read().action;
  await writeFile(path.join(cwd, 'app.js'), 'changed');
  const host = await engine();
  await assert.rejects(actions.dispatch(input), { status: 409 });
  assert.equal((await host.resolveSession(sessionId)).messageCount, 0);
  await writeFile(path.join(cwd, 'app.js'), 'before');
  const { proposal } = await actions.dispatch(input);
  assert.equal(proposal.action.sessionId, sessionId);
  await transcript(host, sessionId);
});

test('both direct actions refuse private, terminal, skill and author-only records, including disguised paths', async t => {
  const { options, input, edit, proposal } = await setup(t);
  const { dispatch, markFixed } = createProposalActions(options);
  const deny = async (change, status) => {
    await edit(() => ({ ...proposal, ...change }));
    for (const act of [dispatch, markFixed]) await assert.rejects(act({ id: input.id }), { status });
  };
  for (const state of ['drafted', 'reviewing', 'auto_resolved', 'auto_dismissed']) await deny({ state }, 404);
  for (const state of ['rejected', 'approved']) await deny({ state }, 409);
  await deny({ kind: 'skill' }, 400);
  await deny({ target: { ...proposal.target, type: 'rubato-internal' } }, 403);
  await deny({ target: { ...proposal.target, owner: 'author', type: 'rubato-internal' } }, 403);
  await deny({ origin: { ...proposal.origin, workspacePath: options.repoRoot } }, 403);
  await deny({ target: { ...proposal.target, stableId: 'rubato-internal:abc' } }, 403);
});

test('stale, private or missing workspace, changed sources, unbounded text and stale confirmation never start', async t => {
  const { options, input, edit, proposal, cwd } = await setup(t);
  const { dispatch } = createProposalActions(options);
  await assert.rejects(dispatch({ ...input, revision: 1 }), { status: 409 });
  await assert.rejects(dispatch({ ...input, requestId: 'x'.repeat(129) }), { status: 400 });
  const deny = async (change, status = 409) => {
    await edit(() => ({ ...proposal, ...change }));
    await assert.rejects(dispatch({ id: input.id }), { status });
  };
  await deny({ origin: { ...proposal.origin, environment: 'remote' } }, 403);
  const privateHome = path.join(options.home, '.rubato', 'companion');
  await mkdir(privateHome, { recursive: true });
  await deny({ origin: { ...proposal.origin, workspacePath: privateHome } }, 403);
  const alias = path.join(options.home, 'redirect');
  await symlink(cwd, alias, 'junction');
  for (const workspacePath of [alias, 'relative', path.join(cwd, 'missing')]) {
    await deny({ origin: { ...proposal.origin, workspacePath } });
  }
  await deny({ target: { ...proposal.target, checkSpec: 'x'.repeat(801) } });
  await deny({ brief: { action: '' } });
  await writeFile(path.join(cwd, 'app.js'), 'after');
  await deny({});
  const { proposal: fixed } = await createProposalActions(options).markFixed({ id: input.id });
  assert.equal(fixed.decision.kind, 'fixed');
});
