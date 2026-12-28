import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { forwardDictationTerms } from '../../companion/dream/dream.mjs';
import { residentServices } from '../src/resident-services.mjs';
import { SessionClient } from '../src/client.mjs';
import { serveProfile } from '../src/profile-server.mjs';
import { RpcWorker } from '../src/rpc-worker.mjs';
import { gardenerClock, inboxStamp, maintainProposals, start } from '../src/gardener-service.mjs';
import { readProposals, writeProposal } from '../../companion/proposal-store.mjs';
import { readPresentation, listPresentations } from '../../companion/presentations.mjs';
import { reviewProposals } from '../../companion/proposal-review.mjs';
import { createMemoryService, handleMemoryRequest } from '../../t3-integration/src/memory/service.mjs';
import { control } from '../../scripts/control/index.mjs';

test('improvement sweeps do not inherit an editor cursor, failure or long-running home job', async () => {
  const slow = Promise.withResolvers();
  const failures = [], runs = [], checked = [];
  let stamp = '/', now = Date.now();
  const clock = gardenerClock({
    companions: () => [
      ['companion-dream', () => { checked.push('slow'); return slow.promise; }],
      ['companion-dream:other', () => { checked.push('other'); }],
      ['companion-dream:broken', () => { throw new Error('unavailable'); }],
    ],
    stamp: () => stamp, now: () => now, run: (...args) => runs.push(args), onError: e => failures.push(e.message),
  });
  await clock.check();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(checked.includes('other'));
  assert.deepEqual(failures, ['unavailable']);
  assert.ok(runs.some(args => args[0] === '--due'));
  const improved = () => runs.filter(args => args[0] === '--companion-improvement').map(args => args.slice(1));
  assert.deepEqual(improved(), [['segno'], ['other'], ['broken']]);
  stamp = 'new/';
  await clock.check();
  slow.resolve();
  await clock.idle();
  assert.equal(checked.filter(name => name === 'slow').length, 1);
  assert.equal(runs.filter(([arg]) => arg === '--due').length, 1);
  assert.equal(runs.filter(([arg]) => arg === '--user-due').length, 1);
  assert.equal(improved().length, 3);
  now += 2 * 3_600_000;
  await clock.check();
  await clock.idle();
  assert.equal(runs.filter(([arg]) => arg === '--due').length, 2);
  assert.equal(improved().length, 6);
  assert.equal(runs.filter(([arg]) => arg === '--user-due').length, 1);
  clock.close();
});

test('only an enabled authoritative clock can publish; the room, HTTP and agent share a decision', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-clock-proposals-'));
  const memoryRoot = path.join(home, 'isolated');
  const env = { HOME: home, USERPROFILE: home, RUBATO_MEMORY_HOME: memoryRoot, RUBATO_ENVIRONMENT_ID: 'fixture' };
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(home)}` : path.join(home, 'pi.sock');
  const cliPath = path.resolve(import.meta.dirname, '../../scheduler/test/fixtures/agent.mjs');
  const engine = await serveProfile({ socketPath, agentDir: path.join(home, 'agent'),
    workerFactory: metadata => new RpcWorker(metadata, { cliPath, env }) });
  const connect = options => new SessionClient({ socketPath, serverId: engine.serverId, ...options }).connect();
  const client = await connect();
  t.after(async () => {
    await client.close();
    await engine.close();
    await rm(home, { recursive: true, force: true });
  });
  const ctx = { env, connect, signal: new AbortController().signal };
  const service = createMemoryService({ env });
  const http = async (route, { body = {} } = {}) => {
    const response = await handleMemoryRequest(service, new Request(`http://localhost${route}`,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const result = await response.json();
    if (!response.ok) throw new Error(`${response.status} ${result.error.message}`);
    return result;
  };
  const summary = () => http('/rubato/memory/skill-proposals-summary');
  const show = id => control({ action: 'show', domain: 'proposals', input: { id } }, { env, request: http });
  const room = path.join(home, '.rubato', 'companion');
  await mkdir(room, { recursive: true });
  await writeFile(path.join(room, 'settings.json'), '{"enabled":true}');
  const { sessionId } = await client.create({ cwd: room, companion: true });
  await client.attach(sessionId);
  await writeFile(path.join(room, 'state.json'), JSON.stringify({ sessionId }));
  const id = 'use-checklist';
  const evidence = [{ kind: 'verifier_pass', sessionId: 's', verdict: 'PASS', excerpt: 'Independent verifier verdict: PASS', timestamp: new Date().toISOString() }];
  const draft = { version: 2, revision: 1, id, createdAt: new Date().toISOString(), fingerprint: id,
    state: 'drafted', kind: 'skill', skillName: id, operation: 'create', evidence,
    origin: { environment: 'fixture', store: 'demo', runIds: ['one'], evidenceRefs: ['s'] },
    target: { type: 'user-skill', owner: 'user', stableId: id, baseRevision: null, relevantHashes: {}, checkSpec: 'Check each order.' },
    brief: { locale: 'en', problem: 'Orders get lost.', action: 'Check the list.', effect: 'No missing orders.', scope: 'Sales' },
    details: { draft: `---\nname: ${id}\ndescription: Check list\n---\nReview open orders.`,
      change: 'Check the list.', guarantees: 'Keep the approval check.', evidenceRefs: ['s'] },
    publication: {}, action: {}, decision: {}, review: {} };
  await writeProposal(memoryRoot, draft);
  let calls = 0;
  const review = opts => reviewProposals({ ...opts, review: async ({ model }) => {
    calls++;
    assert.equal(model, 'fixture/good');
    assert.equal((await summary()).pendingCount, 0);
    await assert.rejects(show(id), /404/);
    return { verdict: 'ready_for_user', summary: 'Check the list.', recommendation: 'Catch missing orders.', basis: 'Two omissions.' };
  } });
  const run = () => maintainProposals(ctx, { review });
  const config = path.join(home, '.rubato', 'rubato.jsonc');
  await writeFile(config, '{"memory":{"dream":{"self_improvement":{"enabled":false}}}}');
  await run();
  await writeFile(config, '{}');
  env.RUBATO_DISABLE_SKILL_PROPOSALS = '1';
  await run();
  delete env.RUBATO_DISABLE_SKILL_PROPOSALS;
  const share = path.join(memoryRoot, 'sharing');
  await mkdir(share);
  await writeFile(path.join(share, 'authority.json'), JSON.stringify({ version: 1, mode: 'client',
    grants: [{ id: 'a'.repeat(36), key: 'a'.repeat(64), projects: [{ cwd: home, store: 'demo' }] }] }));
  await run();
  assert.equal(calls, 0);
  assert.equal(readProposals(memoryRoot)[0].state, 'drafted');
  assert.equal((await summary()).newest, null);
  assert.equal(listPresentations(env).presentations.length, 0);
  await rm(path.join(share, 'authority.json'));
  await Promise.all([run(), run()]);
  await run();
  assert.equal(calls, 1);
  assert.deepEqual((await client.command({ type: 'get_messages' })).messages, []);
  assert.equal((await client.list()).length, 1);
  const { values } = await show(id);
  assert.equal(values.state, 'ready_for_user');
  assert.equal(values.publication.chatDeliveryId, `${id}:${values.publication.revision}`);
  assert.equal((await summary()).newest.id, id);
  const { presentations } = listPresentations(env);
  assert.equal(presentations.length, 1);
  const { key } = presentations[0];
  assert.match(readPresentation(key, env).html, new RegExp(values.review.recommendation));
  const choice = { action: 'change', domain: 'proposals', operation: 'reject',
    input: { id, revision: values.revision, reason: 'Already covered' } };
  const companion = { env: { ...env, RUBATO_PI_ROLE: 'companion' }, request: http };
  await assert.rejects(control(choice, companion), /Only the user/);
  const { result } = await control(choice, { ...companion,
    getBranch: () => [{ type: 'message', message: { role: 'user', content: 'Reject it.' } }] });
  assert.equal(result.decision.reason, 'Already covered');
  assert.equal((await show(id)).values.state, 'rejected');
  assert.equal((await summary()).pendingCount, 0);
  assert.ok(readPresentation(key, env).resolved);
  await run();
  assert.equal(listPresentations(env).presentations.length, 1);
});

test('without Segno or a coding UI, the resident runs the real due CLI and consumes a companion-only inbox once', { timeout: 30_000 }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-garden-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = path.join(home, 'isolated');
  const runtime = path.join(root, 'agents', 'user.shared', 'runtime');
  const engine = path.join(home, 'engine');
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, RUBATO_MEMORY_HOME: root,
    RUBATO_PI_ENGINE_DIR: engine, RUBATO_DREAM_NO_SEARCH: '1' };
  async function put(file, text) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  await put(path.join(home, '.rubato/rubato.jsonc'), JSON.stringify({ memory: { dream: { models: ['fake/fixture'] } } }));
  await put(path.join(engine, 'rubato-features/child-runtime/provider-extension.mjs'), '');
  await put(path.join(engine, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js'), `
    const fs = require('node:fs'), path = require('node:path');
    const input = fs.readFileSync(path.join(process.env.INPUTS_DIR, 'observations.md'), 'utf8');
    if (!input.includes('Metrum') || input.includes('PRIVATE')) process.exit(5);
    fs.appendFileSync(path.join(process.env.HOME, 'calls'), '1');
  `);
  const services = residentServices(env).map(service => service.name);
  assert.ok(services.includes('gardener'));
  assert.ok(!services.includes('companion-dream'));
  const failures = [], jobs = [];
  const spawned = Promise.withResolvers();
  const service = start({
    env, agentDir: path.join(home, 'agent'), signal: new AbortController().signal,
    host: { dreamHomes: () => [] }, onError: error => { failures.push(error.message); spawned.reject(error); },
    spawn(command, args, options) {
      const child = spawn(command, args, { ...options, cwd: home, stdio: ['ignore', 'ignore', 'pipe'] });
      let error = '';
      child.stderr.on('data', text => { error += text; });
      jobs.push({ flag: args.at(-1), done: new Promise(resolve => child.once('close', code => resolve({ code, error }))) });
      spawned.resolve();
      return child;
    },
  });
  t.after(() => service.close());
  assert.equal(jobs.length, 0);
  await service.check(); // An explicit check bypasses the automatic startup delay.
  await spawned.promise;
  assert.equal(jobs[0].flag, '--due');
  const project = await jobs[0].done;
  assert.equal(project.code, 0, project.error);
  const terms = path.join(home, 'typed.jsonl');
  const quote = 'PRIVATE: only use short replies with me. Metrum';
  await put(terms, JSON.stringify({ term: 'Metrum', quote }));
  assert.equal(forwardDictationTerms(terms, { env, runId: 'night', typedTurns: [quote] }), 1);
  await service.check();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(jobs[1].flag, '--user-due');
  const user = await jobs[1].done;
  assert.equal(user.code, 0, user.error);
  const ledger = JSON.parse(await readFile(path.join(runtime, 'dream/inputs.json'), 'utf8'));
  assert.ok(ledger.consumed['inbox:segno-night.json']);
  assert.equal(ledger.lastStatus, 'noop');
  await service.check();
  assert.equal(jobs.length, 2);
  assert.deepEqual(failures, []);
  assert.equal(await readFile(path.join(home, 'calls'), 'utf8'), '1');
  const previous = await inboxStamp(env);
  await put(path.join(runtime, 'dictation-corrections.jsonl'), '{"from":"x","to":"y"}\n');
  assert.notEqual(await inboxStamp(env), previous);
});

test('automatic maintenance waits for the profile delay and never overlaps memory CLI children', async t => {
  const { EventEmitter } = await import('node:events');
  const { perfProfile } = await import('../../rubato-pi/src/perf-profile.mjs');
  const home = await mkdtemp(path.join(tmpdir(), 'rb-garden-start-'));
  const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, RUBATO_PERF_PROFILE: 'constrained' };
  const children = [], failures = [];
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const service = start({ env, agentDir: home, signal: new AbortController().signal,
    host: { dreamHomes: () => ['companion-dream', 'companion-dream:other'], checkDreamHome: () => {} },
    onError: error => failures.push(error),
    spawn: () => { const child = new EventEmitter(); children.push(child); return child; } });
  t.after(async () => { service.close(); await rm(home, { recursive: true, force: true }); });
  const drain = async () => { for (let n = 0; n < 5; n++) await new Promise(resolve => setImmediate(resolve)); };
  t.mock.timers.tick(perfProfile({ env }).gardenerDelayMs - 1);
  await drain(); assert.equal(children.length, 0);
  t.mock.timers.tick(1);
  await drain(); assert.deepEqual(failures, []); assert.equal(children.length, 1);
  await service.check(); await drain(); assert.equal(children.length, 1);
  children[0].emit('exit', 0);
  await drain(); assert.equal(children.length, 2);
  children[1].emit('exit', 0);
  await drain(); assert.equal(children.length, 3);
  children[2].emit('exit', 0);
  await drain(); assert.deepEqual(failures, []);
});
