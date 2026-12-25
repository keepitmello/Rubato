import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startSessionServer } from '../../pi-server/src/host.mjs';
import { RpcWorker } from '../../pi-server/src/rpc-worker.mjs';
import { isTitleLocked } from '../../pi-runtime/features/session-title/session-title.mjs';
import { createScheduleStore } from '../../../packages/schedule-core/src/index.mjs';
import { createEngineConnector } from '../src/engine.mjs';
import { createScheduler } from '../src/scheduler.mjs';
import { resolveTarget } from '../src/runner.mjs';
import { main as runCli } from '../src/cli.mjs';

// End to end below the model: a real Pi server on a Unix socket, its session router and
// JSONL files, the real engine connector reading a real descriptor, the real store and
// scheduler. Only the model is the deterministic fixture child.
const fixture = fileURLToPath(new URL('./fixtures/agent.mjs', import.meta.url));

test('a named companion wake resolves its current private conversation without changing the default', async t => {
  const env = await setup(t);
  const scoped = await companionHome(env, 'original-session');
  const other = path.join(env.root, 'other');
  await mkdir(other);
  await writeFile(path.join(other, 'state.json'), JSON.stringify({ sessionId: 'other-first' }));
  const registry = path.join(env.root, 'companions.json');
  await writeFile(registry, JSON.stringify({ companions: [
    { id: 'other', title: 'Other', home: other, memoryAgent: 'other' },
  ] }));
  const input = { ...scoped, HOME: env.root, RUBATO_COMPANIONS_FILE: registry };
  assert.equal(resolveTarget('companion', { env: input }), 'original-session');
  assert.equal(resolveTarget('companion:other', { env: input }), 'other-first');
  await writeFile(path.join(other, 'state.json'), JSON.stringify({ sessionId: 'other-current' }));
  assert.equal(resolveTarget('companion:other', { env: input }), 'other-current');
  assert.equal(resolveTarget('companion', { env: input }), 'original-session');
});
const until = async (predicate, ms = 15000) => {
  const deadline = Date.now() + ms;
  for (;;) { const value = await predicate(); if (value) return value; if (Date.now() > deadline) throw new Error('Condition did not settle'); await delay(25); }
};

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'sched-'));
  const agentDir = path.join(root, 'agent');
  const project = path.join(root, 'project');
  await mkdir(path.join(agentDir, 'server'), { recursive: true });
  await mkdir(project);
  const socketPath = path.join(root, 'pi.sock');
  const service = await startSessionServer({ socketPath, sessionsDir: path.join(agentDir, 'sessions'), idleMs: 200, pollMs: 50,
    workerFactory: (metadata) => new RpcWorker(metadata, { cliPath: fixture }) });
  await writeFile(path.join(agentDir, 'server', 'connection.json'), JSON.stringify({ version: 1, serverId: service.serverId, socketPath }));
  const clock = { value: new Date('2026-09-29T00:00:00Z') }; // 09:00 in Seoul; the tests pin TZ below
  const store = createScheduleStore({ root: path.join(root, 'schedule'), now: () => clock.value });
  const logs = [];
  const engine = createEngineConnector({ agentDir });
  const schedulers = [];
  const scheduler = (options = {}) => {
    const instance = createScheduler({ store, engine, now: () => clock.value, tickMs: 60_000, log: (...entry) => logs.push(entry),
      runOptions: { quietMs: 300, pollMs: 50 }, reconcileWaitMs: 2000, ...options });
    schedulers.push(instance);
    return instance;
  };
  t.after(async () => {
    for (const instance of schedulers) await instance.stop();
    await service.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, agentDir, project, service, store, clock, scheduler, logs, engine };
}
const settled = (store, taskId) => until(async () => {
  const { runs } = await store.runs(taskId);
  return runs.length && runs.every((run) => run.status !== 'running') ? runs : undefined;
}).catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify((await store.runs(taskId)).runs)}`); });
const sessionEntries = async (service, sessionId) => {
  const file = (await service.host.resolveSession(sessionId)).file;
  return (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
};

/** The run's session is mid-turn in the engine (its prompt was sent). */
async function streaming(env, sessionId) {
  const client = await env.engine.connect();
  try {
    const entry = (await client.list()).find((item) => item.sessionId === sessionId);
    if (entry?.status !== 'running') return false;
    await client.attach(sessionId);
    return (await client.command({ type: 'get_state' })).isStreaming === true;
  } finally { await client.close(); }
}

process.env.TZ = 'Asia/Seoul';

test('a due task starts an ordinary saved session with the scheduled title and records success', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-28T23:59:00Z'); // 08:59
  const task = await env.store.create({ name: 'Morning research', cwd: env.project, prompt: 'Summarize issues',
    model: 'fixture/other', schedule: { kind: 'daily', time: '09:00' } });
  const scheduler = env.scheduler();
  await scheduler.start();
  assert.equal((await env.store.runs(task.id)).runs.length, 0, 'nothing is due at 08:59');
  env.clock.value = new Date('2026-09-29T00:00:04Z'); // 09:00:04
  await scheduler.tick();
  const [run] = await settled(env.store, task.id);
  assert.equal(run.status, 'success', JSON.stringify(run));
  assert.equal(run.trigger, 'schedule');
  assert.equal(run.scheduledFor, '2026-09-29T00:00:00.000Z');
  assert.equal(run.model, 'fixture/other');
  assert.equal(run.title, '⏰ Morning research · 9/29 09:00');
  assert.equal(run.serverId, env.service.serverId);
  assert.ok(run.startedAt && run.finishedAt);
  // The session is an ordinary stored conversation with that title, in the task's folder.
  const listed = (await env.service.host.resolveSession(run.sessionId));
  assert.equal(listed.title, '⏰ Morning research · 9/29 09:00');
  assert.equal(listed.cwd, await (await import('node:fs/promises')).realpath(env.project));
  const entries = await sessionEntries(env.service, run.sessionId);
  assert.equal(isTitleLocked(entries), true);
  const texts = entries.filter((entry) => entry.type === 'message').map((entry) => entry.message.role);
  assert.deepEqual(texts, ['user', 'assistant']);
  // The next day's run is next.
  assert.equal((await env.store.get(task.id)).nextRunAt, '2026-09-30T00:00:00.000Z');
});

test('a turn error is a failure that keeps the session link; a missing folder fails before any session', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-28T23:59:00Z');
  const failing = await env.store.create({ name: 'Fails', cwd: env.project, prompt: 'fail', schedule: { kind: 'daily', time: '09:00' } });
  const gone = path.join(env.root, 'gone');
  await mkdir(gone);
  const orphan = await env.store.create({ name: 'Orphan', cwd: gone, prompt: 'hi', schedule: { kind: 'daily', time: '09:00' } });
  const badModel = await env.store.create({ name: 'Bad model', cwd: env.project, prompt: 'hi', model: 'nope/missing', schedule: { kind: 'daily', time: '09:00' } });
  await rm(gone, { recursive: true });
  const scheduler = env.scheduler();
  await scheduler.start();
  env.clock.value = new Date('2026-09-29T00:01:00Z');
  await scheduler.tick();
  const [turn] = await settled(env.store, failing.id);
  assert.deepEqual([turn.status, turn.reason, turn.detail], ['failed', 'turn-error', '401 invalid credentials']);
  assert.ok(turn.sessionId);
  const [missing] = await settled(env.store, orphan.id);
  assert.deepEqual([missing.status, missing.reason, missing.sessionId], ['failed', 'cwd-missing', null]);
  const [model] = await settled(env.store, badModel.id);
  assert.deepEqual([model.status, model.reason], ['failed', 'model']);
  assert.match(model.detail, /nope\/missing/);
  assert.ok(model.sessionId, 'the session existed before the model was refused');
});

test('missed times are recorded as one collapsed skip, never caught up, and can be run now', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-28T15:30:00Z'); // 00:30 Seoul
  const task = await env.store.create({ name: 'Hourly', cwd: env.project, prompt: 'check', schedule: { kind: 'interval', everyHours: 2 } });
  const scheduler = env.scheduler();
  await scheduler.start();
  // The scheduler was alive, and its clock next reads 07:40: the Mac slept through 02:00–06:00.
  env.clock.value = new Date('2026-09-28T22:40:00Z');
  await scheduler.tick();
  let { runs } = await env.store.runs(task.id);
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0].status, runs[0].reason, runs[0].skipCount], ['skipped', 'sleep', 3]);
  assert.equal(new Date(runs[0].scheduledFor).getHours(), 2);
  assert.equal(new Date(runs[0].lastScheduledFor).getHours(), 6);
  assert.equal(runs[0].sessionId, null);
  assert.equal(scheduler.inflight.size, 0, 'nothing was caught up');
  // Run now from the skip row.
  await env.store.runNow(task.id, { fromRunId: runs[0].id });
  await scheduler.tick();
  runs = await settled(env.store, task.id);
  assert.equal(runs.length, 2);
  assert.deepEqual([runs[0].trigger, runs[0].status, runs[0].scheduledFor, runs[0].rerunOf], ['manual', 'success', null, runs[1].id]);
  // A scheduler that started after the missed time cannot tell sleep from power-off.
  await scheduler.stop();
  env.clock.value = new Date('2026-09-29T03:30:00Z'); // 12:30: 08:00, 10:00, 12:00 missed while no scheduler ran
  const cold = env.scheduler();
  await cold.start();
  ({ runs } = await env.store.runs(task.id));
  assert.deepEqual([runs[0].status, runs[0].reason, runs[0].skipCount], ['skipped', 'not-running', 3]);
});

test('a due time while the previous run is still going is skipped as overlap', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-28T22:59:00Z'); // 07:59
  const task = await env.store.create({ name: 'Slow', cwd: env.project, prompt: 'hang', schedule: { kind: 'interval', everyHours: 1 } });
  const scheduler = env.scheduler();
  await scheduler.start();
  env.clock.value = new Date('2026-09-28T23:00:01Z'); // 08:00
  await scheduler.tick();
  await until(async () => {
    const sessionId = (await env.store.runs(task.id)).runs[0]?.sessionId;
    return sessionId && await streaming(env, sessionId);
  });
  env.clock.value = new Date('2026-09-29T00:00:02Z'); // 09:00, still running
  await scheduler.tick();
  env.clock.value = new Date('2026-09-29T01:00:02Z'); // 10:00, still running
  await scheduler.tick();
  const { runs } = await env.store.runs(task.id);
  assert.deepEqual(runs.map((run) => [run.status, run.reason, run.skipCount]), [['skipped', 'overlap', 2], ['running', null, 0]]);
  await assert.rejects(env.store.runNow(task.id), (error) => error.code === 'already-running');
  // Stop the hung turn from another client, as a user in the T3 thread would.
  const client = await env.engine.connect();
  await client.attach(runs[1].sessionId);
  await client.command({ type: 'abort' });
  await client.close();
  const finished = await settled(env.store, task.id);
  assert.deepEqual([finished[1].status, finished[1].reason], ['failed', 'aborted']);
});

test('a once-task runs once and switches itself off', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-29T05:00:00Z'); // 14:00
  const task = await env.store.create({ name: 'Once', cwd: env.project, prompt: 'hi', schedule: { kind: 'once', date: '2026-09-29', time: '15:00' } });
  const scheduler = env.scheduler();
  await scheduler.start();
  env.clock.value = new Date('2026-09-29T06:00:30Z');
  await scheduler.tick();
  const [run] = await settled(env.store, task.id);
  assert.equal(run.status, 'success', JSON.stringify(run));
  const view = await env.store.get(task.id);
  assert.deepEqual([view.enabled, view.nextRunAt], [false, null]);
  env.clock.value = new Date('2026-09-30T06:00:30Z');
  await scheduler.tick();
  assert.equal((await env.store.runs(task.id)).runs.length, 1);
});

test('a conditional one-off records its result once, then switches off', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-29T05:00:00Z');
  const schedule = { kind: 'once', date: '2026-09-29', time: '15:00' };
  const create = (name) => env.store.create({ name, cwd: env.project, prompt: 'hi', schedule, condition: { command: name } });
  const met = await create('match');
  const unmet = await create('no match');
  const scheduler = env.scheduler({
    checkCondition: async ({ command }) => {
      const matched = command === 'match';
      return { matched, exitCode: matched ? 0 : 1, output: '', outputPreview: null, fingerprint: 'fixture' };
    },
  });
  await scheduler.start();
  env.clock.value = new Date('2026-09-29T06:00:30Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  const [success] = await settled(env.store, met.id);
  const [skip] = await settled(env.store, unmet.id);
  assert.equal(success.status, 'success');
  assert.deepEqual([skip.status, skip.reason, skip.sessionId], ['skipped', 'condition-unmet', null]);
  for (const { id } of [met, unmet]) {
    const view = await env.store.get(id);
    assert.deepEqual([view.enabled, view.nextRunAt], [false, null]);
  }
  env.clock.value = new Date('2026-09-30T06:00:30Z');
  await scheduler.tick();
  for (const { id } of [met, unmet]) assert.equal((await env.store.runs(id)).runs.length, 1);
});

test('an interrupted one-off condition is retried within grace or recorded as missed', async (t) => {
  for (const [name, restartTime, status, reason] of [
    ['within grace', '06:02:00', 'success', null],
    ['after grace', '06:07:00', 'skipped', 'not-running'],
  ]) {
    await t.test(name, async (t) => {
      const env = await setup(t);
      env.clock.value = new Date('2026-09-29T05:00:00Z');
      const task = await env.store.create({
        name: 'Once', cwd: env.project, prompt: 'hi',
        schedule: { kind: 'once', date: '2026-09-29', time: '15:00' },
        condition: { command: 'fixture' },
      });
      let checks = 0;
      const before = env.scheduler({
        checkCondition: (_condition, { signal }) => new Promise((resolve) => {
          checks++;
          signal.addEventListener('abort', () => resolve({ aborted: true }), { once: true });
        }),
      });
      env.clock.value = new Date('2026-09-29T06:00:00Z');
      await before.tick();
      await before.tick();
      assert.equal(checks, 1);
      await before.stop();
      assert.deepEqual((await env.store.runs(task.id)).runs, []);

      env.clock.value = new Date(`2026-09-29T${restartTime}Z`);
      const after = env.scheduler({
        checkCondition: async () => {
          checks++;
          return { matched: true, exitCode: 0, output: '', outputPreview: null, fingerprint: 'fixture' };
        },
      });
      await after.tick();
      await until(() => after.inflight.size === 0);
      const { runs } = await env.store.runs(task.id);
      assert.deepEqual(runs.map((row) => [row.status, row.reason]), [[status, reason]]);
      assert.equal(checks, status === 'success' ? 2 : 1);
      assert.equal((await env.store.get(task.id)).enabled, false);
    });
  }
});

test('a restarted scheduler finishes watching a run the previous one started', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-28T23:59:00Z');
  const task = await env.store.create({ name: 'Question', cwd: env.project, prompt: 'question', schedule: { kind: 'daily', time: '09:00' } });
  const first = env.scheduler();
  await first.start();
  env.clock.value = new Date('2026-09-29T00:00:03Z');
  await first.tick();
  const pending = await until(async () => {
    const [run] = (await env.store.runs(task.id)).runs;
    return run?.sessionId && await streaming(env, run.sessionId) ? run : undefined;
  });
  await delay(200); // the fixture asks its question 30 ms after the turn starts
  await first.stop();
  assert.equal((await env.store.runs(task.id)).runs[0].status, 'running', 'a waiting question keeps the run in progress');
  // Rows the old process never got to: one without a session is marked interrupted.
  await env.store.mutate((state) => { state.runs.push({ ...pending, id: 'orphan', sessionId: null }); });
  const second = env.scheduler();
  await second.start();
  const client = await env.engine.connect();
  await client.attach(pending.sessionId);
  await client.reply({ id: 'q1', value: 'a' });
  await client.close();
  const runs = await settled(env.store, task.id);
  const byId = Object.fromEntries(runs.map((run) => [run.id, run]));
  assert.equal(byId[pending.id].status, 'success');
  assert.deepEqual([byId.orphan.status, byId.orphan.reason], ['failed', 'interrupted']);
});

test('an unreachable engine is a failure before any session', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-28T23:59:00Z');
  const task = await env.store.create({ name: 'No engine', cwd: env.project, prompt: 'hi', schedule: { kind: 'daily', time: '09:00' } });
  const scheduler = env.scheduler({ engine: { connect: async () => { throw new Error('connect ECONNREFUSED'); } } });
  await scheduler.start();
  env.clock.value = new Date('2026-09-29T00:00:03Z');
  await scheduler.tick();
  const [run] = await settled(env.store, task.id);
  assert.deepEqual([run.status, run.reason, run.sessionId], ['failed', 'engine-unavailable', null]);
});

test('a running row left while the engine was unreachable is picked up once the engine is back', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-28T23:59:00Z'); // 08:59
  const task = await env.store.create({ name: 'Daily', cwd: env.project, prompt: 'hi', schedule: { kind: 'daily', time: '09:00' } });
  // A row a previous scheduler process left behind, for a session that already finished.
  const client = await env.engine.connect();
  const created = await client.create({ cwd: env.project, title: 'earlier run' });
  await client.attach(created.sessionId);
  await client.command({ type: 'prompt', message: 'earlier' });
  await delay(400);
  await client.close();
  await env.store.mutate((state) => {
    state.runs.push({ id: 'orphan', taskId: task.id, trigger: 'schedule', scheduledFor: '2026-09-28T00:00:00.000Z', lastScheduledFor: null,
      skipCount: 0, status: 'running', reason: null, detail: null, startedAt: '2026-09-28T00:00:01.000Z', finishedAt: null, model: null,
      thinking: null, cwd: env.project, sessionId: created.sessionId, serverId: env.service.serverId, title: null, rerunOf: null });
  });
  // The engine cannot be reached when this scheduler starts (an old engine still up, a slow boot).
  let down = true;
  const scheduler = env.scheduler({ engine: { connect: async () => { if (down) throw new Error('connect ECONNREFUSED'); return env.engine.connect(); } } });
  await scheduler.start();
  await until(() => scheduler.inflight.size === 0);
  assert.equal((await env.store.runs(task.id)).runs.find((run) => run.id === 'orphan').status, 'running');
  // The engine is back and the next tick is the one at the task's time: the row is settled
  // first, so the slot runs instead of being skipped as overlap.
  down = false;
  env.clock.value = new Date('2026-09-29T00:00:04Z');
  await scheduler.tick();
  const runs = await settled(env.store, task.id);
  assert.deepEqual(runs.map((run) => [run.trigger, run.status, run.reason]), [['schedule', 'success', null], ['schedule', 'success', null]]);
});

/** The engine as the scheduler service builds it, with `wake` recording what the conversation would take. */
function wakingEngine(env, { fail } = {}) {
  const woken = [];
  return { woken, engine: { ...env.engine, wake: async (args) => {
    if (fail) throw new Error(fail);
    woken.push(args);
    return { messageId: args.messageId, duplicate: false, state: 'queued' };
  } } };
}
const companionHome = async (env, sessionId) => {
  const home = path.join(env.root, 'companion');
  await mkdir(home, { recursive: true });
  if (sessionId) await writeFile(path.join(home, 'state.json'), JSON.stringify({ sessionId }));
  return { RUBATO_COMPANION_HOME: home };
};

test('a message task sends its text to the conversation and starts no session', async (t) => {
  const env = await setup(t);
  const { engine, woken } = wakingEngine(env);
  env.clock.value = new Date('2026-09-29T10:59:00Z'); // 19:59
  const task = await env.store.create({ name: 'Evening report', sendTo: 'companion', prompt: 'Time for the evening report.',
    schedule: { kind: 'daily', time: '20:00' } });
  const scheduler = env.scheduler({ engine, env: await companionHome(env, 'segno-conversation-1') });
  await scheduler.start();
  env.clock.value = new Date('2026-09-29T11:00:02Z'); // 20:00:02
  await scheduler.tick();
  const [run] = await settled(env.store, task.id);
  assert.deepEqual([run.status, run.kind, run.sessionId, run.cwd, run.model], ['success', 'message', 'segno-conversation-1', null, null]);
  assert.deepEqual(woken, [{ to: 'segno-conversation-1', what: 'schedule', messageId: `schedule:${run.id}`,
    text: 'Scheduled message "Evening report":\nTime for the evening report.' }]);
  const client = await env.engine.connect();
  try { assert.deepEqual(await client.list(), [], 'no session was created'); } finally { await client.close(); }
});

test('"companion" follows Segno to its current conversation; a missing one or a refused delivery is a failure', async (t) => {
  const env = await setup(t);
  const companion = await companionHome(env);
  const task = await env.store.create({ name: 'Ping', sendTo: 'companion', prompt: 'ping', schedule: { kind: 'daily', time: '20:00' } });
  await writeFile(path.join(env.root, 'schedule', 'scheduler.json'), JSON.stringify({ pid: process.pid, startedAt: env.clock.value, lastTickAt: env.clock.value }));
  const { engine, woken } = wakingEngine(env);
  const scheduler = env.scheduler({ engine, env: companion });
  await scheduler.start();
  await env.store.runNow(task.id);
  await scheduler.tick();
  let [run] = await settled(env.store, task.id);
  assert.deepEqual([run.status, run.reason, run.sessionId], ['failed', 'no-target', null]);
  await writeFile(path.join(companion.RUBATO_COMPANION_HOME, 'state.json'), JSON.stringify({ sessionId: 'segno-conversation-2' }));
  await env.store.runNow(task.id);
  await scheduler.tick();
  await until(async () => (await env.store.runs(task.id)).runs.every((item) => item.status !== 'running') && woken.length);
  assert.equal(woken[0].to, 'segno-conversation-2');
  await scheduler.stop();
  const refusing = env.scheduler({ engine: wakingEngine(env, { fail: 'Could not open conversation x: not found' }).engine, env: companion });
  await refusing.start();
  await env.store.runNow(task.id);
  await refusing.tick();
  await until(async () => (await env.store.runs(task.id)).runs.length === 3 && (await env.store.runs(task.id)).runs.every((item) => item.status !== 'running'));
  [run] = (await env.store.runs(task.id)).runs;
  assert.deepEqual([run.status, run.reason, run.sessionId], ['failed', 'delivery-failed', 'segno-conversation-2']);
  assert.match(run.detail, /not found/);
});

test('a one-off message is delivered without a task or a run row; a message row left by a stopped scheduler is interrupted', async (t) => {
  const env = await setup(t);
  const { engine, woken } = wakingEngine(env);
  const task = await env.store.create({ name: 'Ping', sendTo: '01a154ba-8c2a-74f0-9359-98add9931ab8', prompt: 'ping', schedule: { kind: 'daily', time: '20:00' } });
  await env.store.mutate((state) => { state.runs.push({ id: 'left', taskId: task.id, kind: 'message', status: 'running', sessionId: null }); });
  const scheduler = env.scheduler({ engine });
  await scheduler.start();
  const { requestId } = await env.store.send({ to: '01a154ba-8c2a-74f0-9359-98add9931ab8', text: 'Deploy finished' });
  await scheduler.tick();
  await until(() => woken.length === 1);
  assert.deepEqual(woken, [{ to: '01a154ba-8c2a-74f0-9359-98add9931ab8', what: 'schedule', text: 'Deploy finished', messageId: `send:${requestId}` }]);
  assert.deepEqual(env.store.read().requests, []);
  const [left] = await settled(env.store, task.id);
  assert.deepEqual([left.status, left.reason], ['failed', 'interrupted']);
  assert.equal((await env.store.runs(task.id)).runs.length, 1, 'the message made no run row');
});

test('conditional task: unmet skips quietly without a session, met passes output, on_change deduplicates, and manual run_now bypasses', async (t) => {
  const env = await setup(t);
  const flagFile = path.join(env.project, 'prs.txt');
  env.clock.value = new Date('2026-09-29T00:00:00Z'); // 09:00 Seoul
  const task = await env.store.create({
    name: 'PR Watch',
    cwd: env.project,
    prompt: 'Review matching PRs.',
    schedule: { kind: 'interval', everyMinutes: 15 },
    condition: {
      command: `test -s "${flagFile}" && cat "${flagFile}"`,
      summary: 'Matching PRs exist',
      mode: 'on_change',
    },
  });
  const scheduler = env.scheduler();
  await scheduler.start();

  // 09:15 and 09:30: flag missing → exit != 0 → zero sessions, collapsed quiet skip, unmetCount increments.
  env.clock.value = new Date('2026-09-29T00:15:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  env.clock.value = new Date('2026-09-29T00:30:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);

  let runs = (await env.store.runs(task.id)).runs;
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0].status, runs[0].reason, runs[0].skipCount, runs[0].sessionId], ['skipped', 'condition-unmet', 2, null]);
  let view = await env.store.get(task.id);
  assert.deepEqual([view.conditionState.lastMatched, view.conditionState.lastError, view.conditionState.unmetCount], [false, null, 2]);
  const client = await env.engine.connect();
  try { assert.deepEqual(await client.list(), [], 'unmet condition creates zero sessions'); } finally { await client.close(); }

  // Manual run_now bypasses the unmet condition and starts a session directly.
  await env.store.runNow(task.id);
  await scheduler.tick();
  await until(async () => (await env.store.runs(task.id)).runs.length === 2 && (await env.store.runs(task.id)).runs.every((r) => r.status !== 'running'));
  runs = (await env.store.runs(task.id)).runs;
  assert.deepEqual([runs[0].trigger, runs[0].status], ['manual', 'success']);
  assert.ok(runs[0].sessionId);

  // 09:45: flag appears → condition met → launches session with [Condition output] appended.
  await writeFile(flagFile, 'PR #101\nPR #102\nPR #103\n');
  env.clock.value = new Date('2026-09-29T00:45:05Z');
  await scheduler.tick();
  await until(async () => (await env.store.runs(task.id)).runs.length === 3 && (await env.store.runs(task.id)).runs.every((r) => r.status !== 'running'));
  runs = (await env.store.runs(task.id)).runs;
  assert.deepEqual([runs[0].trigger, runs[0].status], ['schedule', 'success']);
  const entries = await sessionEntries(env.service, runs[0].sessionId);
  const userMsg = entries.find((e) => e.type === 'message' && e.message.role === 'user')?.message?.content;
  const promptText = typeof userMsg === 'string' ? userMsg : JSON.stringify(userMsg);
  assert.match(promptText, /Review matching PRs\./);
  assert.match(promptText, /\[Condition output\]/);
  assert.match(promptText, /PR #101/);

  // 10:00: same output → on_change skips quietly as condition-unchanged (no duplicate session).
  env.clock.value = new Date('2026-09-29T01:00:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  runs = (await env.store.runs(task.id)).runs;
  assert.deepEqual([runs[0].status, runs[0].reason, runs[0].skipCount, runs[0].sessionId], ['skipped', 'condition-unchanged', 1, null]);

  // 10:15: output changes → triggers a new session.
  await writeFile(flagFile, 'PR #101\nPR #102\nPR #103\nPR #104\n');
  env.clock.value = new Date('2026-09-29T01:15:05Z');
  await scheduler.tick();
  await until(async () => (await env.store.runs(task.id)).runs.length === 5 && (await env.store.runs(task.id)).runs.every((r) => r.status !== 'running'));
  runs = (await env.store.runs(task.id)).runs;
  assert.deepEqual([runs[0].trigger, runs[0].status], ['schedule', 'success']);
  assert.ok(runs[0].sessionId);
});

test('conditional task: every_match triggers on unchanged output, passOutput:false omits output, and sendTo works with conditions', async (t) => {
  const env = await setup(t);
  const { engine, woken } = wakingEngine(env);
  env.clock.value = new Date('2026-09-29T00:00:00Z');
  const everyTask = await env.store.create({
    name: 'Always Run',
    cwd: env.project,
    prompt: 'Do work.',
    schedule: { kind: 'interval', everyMinutes: 15 },
    condition: { command: 'echo SAME', mode: 'every_match', passOutput: false },
  });
  const msgTask = await env.store.create({
    name: 'Alert Segno',
    sendTo: 'companion',
    prompt: 'Alert fired.',
    schedule: { kind: 'interval', everyMinutes: 15 },
    condition: { command: 'echo "3 items ready"', mode: 'on_change', passOutput: true },
  });
  const scheduler = env.scheduler({ engine, env: await companionHome(env, 'segno-conv-9') });
  await scheduler.start();

  env.clock.value = new Date('2026-09-29T00:15:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0 && woken.length === 1);
  assert.match(woken[0].text, /Alert fired\./);
  assert.match(woken[0].text, /\[Condition output\]\n3 items ready/);

  const firstRun = (await env.store.runs(everyTask.id)).runs[0];
  const firstEntries = await sessionEntries(env.service, firstRun.sessionId);
  const firstPrompt = JSON.stringify(firstEntries.find((e) => e.type === 'message' && e.message.role === 'user')?.message?.content);
  assert.doesNotMatch(firstPrompt, /\[Condition output\]/);

  // Next tick: every_match fires again, while sendTo on_change skips quietly.
  env.clock.value = new Date('2026-09-29T00:30:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  assert.equal((await env.store.runs(everyTask.id)).runs.filter((r) => r.status === 'success').length, 2);
  assert.equal(woken.length, 1, 'unchanged sendTo condition does not resend');
  assert.equal((await env.store.runs(msgTask.id)).runs[0].reason, 'condition-unchanged');
});

test('condition timeout records condition-error without stalling other tasks, and CLI test command works', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-29T00:00:00Z');
  const slow = await env.store.create({
    name: 'Slow Cond',
    cwd: env.project,
    prompt: 'never',
    schedule: { kind: 'interval', everyMinutes: 15 },
    condition: { command: 'sleep 10', summary: 'Slow check', timeoutSec: 1 },
  });
  const fast = await env.store.create({
    name: 'Fast Task',
    cwd: env.project,
    prompt: 'hello',
    schedule: { kind: 'interval', everyMinutes: 15 },
  });
  const scheduler = env.scheduler();
  await scheduler.start();

  env.clock.value = new Date('2026-09-29T00:15:05Z');
  await scheduler.tick();
  // Fast task settles even while slow condition is still timing out.
  const [fastRun] = await settled(env.store, fast.id);
  assert.equal(fastRun.status, 'success');
  await until(() => scheduler.inflight.size === 0);
  const [slowRun] = (await env.store.runs(slow.id)).runs;
  assert.deepEqual([slowRun.status, slowRun.reason, slowRun.sessionId], ['failed', 'condition-error', null]);
  assert.match(slowRun.detail, /timed out/i);
  const slowView = await env.store.get(slow.id);
  assert.match(slowView.conditionState.lastError, /timed out/i);

  // CLI `test` and `list` commands
  const okTask = await env.store.create({
    name: 'CLI Cond',
    cwd: env.project,
    prompt: 'hi',
    schedule: { kind: 'interval', everyMinutes: 10 },
    condition: { command: 'echo "ready-item"', summary: 'Has ready item' },
  });
  let out = '';
  const code = await runCli(['test', okTask.name, '--json'], { store: env.store, out: (s) => { out += s; } });
  assert.equal(code, 0);
  const parsed = JSON.parse(out);
  assert.equal(parsed.matched, true);
  assert.equal(parsed.output, 'ready-item');
  assert.equal(parsed.wouldTrigger, true);

  let listOut = '';
  await runCli(['list'], { store: env.store, out: (s) => { listOut += s; } });
  assert.match(listOut, /condition: Has ready item/);
});

test('failed condition-triggered run rolls back lastTriggeredFingerprint so on_change retries on next tick', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-29T00:00:00Z');
  const task = await env.store.create({
    name: 'Retryable PR Watch',
    cwd: env.project,
    prompt: 'Review PRs',
    schedule: { kind: 'interval', everyMinutes: 5 },
    condition: { command: 'echo "PR #101\nPR #102\nPR #103"', mode: 'on_change' },
  });
  let engineDown = true;
  const scheduler = env.scheduler({
    engine: {
      ...env.engine,
      connect: async () => {
        if (engineDown) throw new Error('connect ECONNREFUSED');
        return env.engine.connect();
      },
    },
  });
  await scheduler.start();

  // 09:05: condition matches, but engine is unavailable -> fails and restores lastTriggeredFingerprint to null.
  env.clock.value = new Date('2026-09-29T00:05:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  let runs = (await env.store.runs(task.id)).runs;
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0].status, runs[0].reason], ['failed', 'engine-unavailable']);
  assert.equal((await env.store.get(task.id)).conditionState.lastTriggeredFingerprint, null);

  // 09:10: engine is back, same condition output -> retries and succeeds instead of skipping as condition-unchanged.
  engineDown = false;
  env.clock.value = new Date('2026-09-29T00:10:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  runs = (await env.store.runs(task.id)).runs;
  assert.equal(runs.length, 2);
  assert.deepEqual([runs[0].status, runs[0].reason], ['success', null]);
  assert.ok((await env.store.get(task.id)).conditionState.lastTriggeredFingerprint);

  // 09:15: now that it succeeded, same output skips quietly as condition-unchanged.
  env.clock.value = new Date('2026-09-29T00:15:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  runs = (await env.store.runs(task.id)).runs;
  assert.deepEqual([runs[0].status, runs[0].reason], ['skipped', 'condition-unchanged']);
});

test('disabling a task or editing its condition command mid-evaluation discards stale results', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-29T00:00:00Z');
  const disabledMidCheck = await env.store.create({
    name: 'Disable Mid Check',
    cwd: env.project,
    prompt: 'should not run',
    schedule: { kind: 'interval', everyMinutes: 15 },
    condition: { command: 'echo old-disabled' },
  });
  const editedMidCheck = await env.store.create({
    name: 'Edit Mid Check',
    cwd: env.project,
    prompt: 'should not run with stale command',
    schedule: { kind: 'interval', everyMinutes: 15 },
    condition: { command: 'echo old-cmd' },
  });
  const gates = new Map();
  const release = (cmd) => gates.get(cmd)?.resolve();
  const scheduler = env.scheduler({
    checkCondition: (cond) => new Promise((resolve) => {
      let done;
      const ready = new Promise((r) => { done = r; });
      gates.set(cond.command, { resolve: done });
      void ready.then(() => resolve({
        matched: true,
        exitCode: 0,
        output: cond.command,
        outputPreview: cond.command,
        stderr: '',
        truncated: false,
        fingerprint: `fp:${cond.command}`,
        changed: true,
        wouldTrigger: true,
        timedOut: false,
        aborted: false,
        error: null,
        durationMs: 10,
      }));
    }),
  });
  await scheduler.start();

  env.clock.value = new Date('2026-09-29T00:15:05Z');
  await scheduler.tick();
  await until(() => gates.has('echo old-disabled') && gates.has('echo old-cmd'));

  // Mutate both tasks while their condition evaluations are still in flight.
  await env.store.setEnabled(disabledMidCheck.id, false);
  await env.store.update(editedMidCheck.id, { condition: { command: 'echo new-cmd' } });

  release('echo old-disabled');
  release('echo old-cmd');
  await until(() => scheduler.inflight.size === 0);

  assert.deepEqual((await env.store.runs(disabledMidCheck.id)).runs, []);
  assert.equal((await env.store.get(disabledMidCheck.id)).conditionState, null);
  assert.deepEqual((await env.store.runs(editedMidCheck.id)).runs, []);
  assert.equal((await env.store.get(editedMidCheck.id)).conditionState, null);
});

test('editing the project folder discards earlier condition output and resets its fingerprint', async (t) => {
  const env = await setup(t);
  const nextProject = path.join(env.root, 'next-project');
  await mkdir(nextProject);
  const task = await env.store.create({
    name: 'Project check', cwd: env.project, prompt: 'Do work',
    schedule: { kind: 'interval', everyMinutes: 15 }, condition: { command: 'same check' },
  });
  const checks = [];
  let release;
  const matched = { matched: true, exitCode: 0, output: 'old or new', outputPreview: 'old or new', fingerprint: 'same' };
  const scheduler = env.scheduler({
    checkCondition: async (_condition, options) => {
      checks.push([options.cwd, options.previousFingerprint]);
      if (checks.length === 2) await new Promise((resolve) => { release = resolve; });
      return matched;
    },
  });
  await scheduler.start();

  env.clock.value = new Date('2026-09-29T00:15:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  assert.equal((await env.store.get(task.id)).conditionState.lastTriggeredFingerprint, 'same');

  env.clock.value = new Date('2026-09-29T00:30:05Z');
  await scheduler.tick();
  await until(() => release);
  try {
    await env.store.update(task.id, { cwd: nextProject });
  } finally {
    release();
  }
  await until(() => scheduler.inflight.size === 0);
  assert.equal((await env.store.runs(task.id)).runs.length, 1);
  assert.equal((await env.store.get(task.id)).conditionState, null);

  env.clock.value = new Date('2026-09-29T00:45:05Z');
  await scheduler.tick();
  await until(() => scheduler.inflight.size === 0);
  const { runs } = await env.store.runs(task.id);
  assert.equal(runs.filter((run) => run.status === 'success').length, 2);
  assert.ok(runs.some((run) => run.cwd === nextProject));
  assert.deepEqual(checks, [[env.project, null], [env.project, 'same'], [nextProject, null]]);
});

test('manual run_now queued during an in-flight condition check is preserved and runs promptly when check finishes', async (t) => {
  const env = await setup(t);
  env.clock.value = new Date('2026-09-29T00:00:00Z');
  const task = await env.store.create({
    name: 'Slow Gate Manual Run',
    cwd: env.project,
    prompt: 'hi',
    schedule: { kind: 'interval', everyMinutes: 15 },
    condition: { command: 'echo slow' },
  });
  let finishCheck;
  let checkStarted = false;
  const scheduler = env.scheduler({
    checkCondition: () => new Promise((resolve) => {
      checkStarted = true;
      finishCheck = () => resolve({
        matched: false,
        exitCode: 1,
        output: '',
        outputPreview: null,
        stderr: '',
        truncated: false,
        fingerprint: 'empty',
        changed: false,
        wouldTrigger: false,
        timedOut: false,
        aborted: false,
        error: null,
        durationMs: 20,
      });
    }),
  });
  await scheduler.start();

  // Start condition check at 09:15.
  env.clock.value = new Date('2026-09-29T00:15:05Z');
  await scheduler.tick();
  await until(() => checkStarted);

  // Queue manual run_now while condition check is still running, and run a tick during the check.
  await env.store.runNow(task.id);
  await scheduler.tick();
  assert.equal(env.store.read().requests.length, 1, 'manual run_now request must be preserved while condition is checking');

  // Release the condition check (unmet); scheduler immediately picks up the preserved manual run_now.
  finishCheck();
  await until(async () => {
    const { runs } = await env.store.runs(task.id);
    return runs.some((r) => r.trigger === 'manual' && r.status === 'success');
  });
  const runs = (await env.store.runs(task.id)).runs;
  assert.equal(runs[0].trigger, 'manual');
  assert.equal(runs[0].status, 'success');
  assert.equal(env.store.read().requests.length, 0);
});

test('a due condition and a queued run_now in the same tick never overlap: met absorbs run_now, unmet runs it once', async (t) => {
  for (const matched of [true, false]) {
    await t.test(matched ? 'condition met absorbs queued run_now' : 'condition unmet falls back to queued run_now', async (t) => {
      const root = await mkdtemp(path.join(tmpdir(), 'sched-condition-manual-'));
      let at = new Date('2026-09-29T05:59:00Z');
      const store = createScheduleStore({ root, now: () => at });
      let finishCheck;
      let finishWake;
      let wakeCount = 0;
      const scheduler = createScheduler({
        store, now: () => at, tickMs: 60_000,
        checkCondition: () => new Promise((resolve) => { finishCheck = resolve; }),
        engine: {
          wake: async () => {
            if (++wakeCount === 1) await new Promise((resolve) => { finishWake = resolve; });
          },
        },
      });
      const result = { matched, exitCode: matched ? 0 : 1, output: '', outputPreview: null, fingerprint: 'fixture' };
      t.after(async () => {
        finishCheck?.(result);
        finishWake?.();
        await scheduler.stop();
        await rm(root, { recursive: true, force: true });
      });
      const task = await store.create({
        name: 'Due with run_now', prompt: 'hello', sendTo: 'conversation-id',
        schedule: { kind: 'once', date: '2026-09-29', time: '15:00' },
        condition: { command: 'fixture' },
      });
      await scheduler.start();
      at = new Date('2026-09-29T06:00:00Z');
      await store.runNow(task.id);
      await scheduler.tick();
      assert.equal(wakeCount, 0, 'queued manual delivery must wait for the due condition check');
      assert.equal(store.read().requests.length, 1);

      finishCheck(result);
      await until(() => finishWake);
      assert.equal(wakeCount, 1);
      assert.equal(store.read().requests.length, 0, 'starting the run must consume the queued request');

      finishWake();
      await until(() => scheduler.inflight.size === 0);
      await scheduler.tick();
      assert.equal(wakeCount, 1, 'task must run exactly once');
      if (matched) {
        assert.deepEqual(store.read().runs.map(({ trigger, status }) => [trigger, status]), [['schedule', 'success']]);
      } else {
        assert.deepEqual(store.read().runs.map(({ trigger, status, reason }) => [trigger, status, reason]),
          [['schedule', 'skipped', 'condition-unmet'], ['manual', 'success', null]]);
      }
      assert.equal(store.read().requests.length, 0);
    });
  }
});

test('rescheduling a conditional one-off while its matched run is still in progress records overlap instead of running twice', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'sched-once-reenable-'));
  let at = new Date('2026-09-29T05:59:00Z');
  const store = createScheduleStore({ root, now: () => at });
  let finishWake;
  let checks = 0;
  let wakes = 0;
  const scheduler = createScheduler({
    store, now: () => at, tickMs: 60_000,
    checkCondition: async () => {
      checks++;
      return { matched: true, exitCode: 0, output: `out-${checks}`, outputPreview: `out-${checks}`, fingerprint: `fp-${checks}` };
    },
    engine: {
      wake: async () => {
        if (++wakes === 1) await new Promise((resolve) => { finishWake = resolve; });
      },
    },
  });
  t.after(async () => {
    finishWake?.();
    await scheduler.stop();
    await rm(root, { recursive: true, force: true });
  });
  const task = await store.create({
    name: 'Once conditional', prompt: 'hello', sendTo: 'conversation-id',
    schedule: { kind: 'once', date: '2026-09-29', time: '15:00' },
    condition: { command: 'fixture' },
  });
  await scheduler.start();
  at = new Date('2026-09-29T06:00:00Z');
  await scheduler.tick();
  await until(() => finishWake);

  // Reschedule and re-enable for 15:01 while the 15:00 run is still executing.
  at = new Date('2026-09-29T06:00:30Z');
  await store.update(task.id, { schedule: { kind: 'once', date: '2026-09-29', time: '15:01' }, enabled: true });
  at = new Date('2026-09-29T06:01:05Z');
  await scheduler.tick();
  assert.equal((await store.get(task.id)).enabled, false);
  assert.deepEqual(store.read().runs.map(({ status, reason }) => [status, reason]),
    [['running', null], ['skipped', 'overlap']]);

  at = new Date('2026-09-29T06:02:00Z');
  finishWake();
  await until(() => scheduler.inflight.size === 0);
  await scheduler.tick();
  assert.equal(checks, 1);
  assert.equal(wakes, 1);
});

test('a run cut mid-turn by an engine restart is left for the engine to resume, then judged interrupted, never a success', async () => {
  const { reconcileRun, verdictFromMessages, RESUME_GRACE_MS } = await import('../src/runner.mjs');
  const messages = [{ role: 'user', content: 'go' }, { role: 'assistant', stopReason: 'toolUse', content: [] }];
  assert.equal(verdictFromMessages(messages).status, 'failed');
  assert.equal(verdictFromMessages(messages).reason, 'interrupted');
  const engine = { connect: async () => ({
    list: async () => [{ sessionId: 's1', runtimeId: null, status: 'stored' }],
    transcript: async () => ({ messages }),
    detach: async () => {}, close: async () => {},
  }) };
  const updates = [];
  const row = { id: 'r1', sessionId: 's1', status: 'running' };
  const startedAt = 1_000_000;
  const run = (at) => reconcileRun({ row, engine, update: async (patch) => updates.push(patch),
    resumeGraceUntil: startedAt + RESUME_GRACE_MS, now: () => at });
  assert.equal(await run(startedAt + 1_000), undefined);
  assert.deepEqual(updates, [], 'inside the grace the row stays running');
  await run(startedAt + RESUME_GRACE_MS + 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].reason, 'interrupted');
});

test('reconcileRun defers AGY runs marked resuming by the engine, even with aborted or stop drained replies (#60)', async () => {
  const { reconcileRun, RESUME_GRACE_MS } = await import('../src/runner.mjs');
  for (const [label, drainedMessages] of [
    ['no tools (aborted)', [{ role: 'user', content: 'go' }, { role: 'assistant', stopReason: 'aborted', content: [] }]],
    ['with tools (stop)', [{ role: 'user', content: 'go' }, { role: 'assistant', stopReason: 'stop', content: [{ type: 'toolCall', id: 'c1', name: 'read', arguments: {} }] }]],
  ]) {
    let entry = { sessionId: 'agy-1', runtimeId: null, status: 'stored', resuming: true };
    const finalMessages = [...drainedMessages, { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'actually done' }] }];
    const engine = {
      connect: async () => ({
        list: async () => [entry],
        transcript: async () => ({ messages: drainedMessages }),
        attach: async () => {},
        subscribeSession: async (fn) => {
          fn({ events: [{ sequence: 1, event: { type: 'agent_settled' } }] });
          return async () => {};
        },
        command: async (cmd) => (cmd.type === 'get_state'
          ? { isStreaming: false, pendingMessageCount: 0 }
          : { messages: finalMessages }),
        detach: async () => {},
        close: async () => {},
      }),
    };
    const updates = [];
    const row = { id: `r-${label}`, sessionId: 'agy-1', status: 'running' };
    const startedAt = 1_000_000;

    // While the engine still lists the session as resuming, reconcileRun must not judge it prematurely.
    assert.equal(
      await reconcileRun({ row, engine, update: async (patch) => updates.push(patch), resumeGraceUntil: startedAt + RESUME_GRACE_MS, now: () => startedAt + 500 }),
      undefined,
      `${label}: deferred while engine is resuming`,
    );
    assert.deepEqual(updates, [], `${label}: no premature status recorded`);

    // Once the engine resumes the session and clears `resuming`, reconcileRun attaches and records the true outcome.
    entry = { sessionId: 'agy-1', runtimeId: 'rt-1', status: 'running' };
    await reconcileRun({ row, engine, update: async (patch) => updates.push(patch), quietMs: 0, pollMs: 5 });
    assert.equal(updates.length, 1, `${label}: records final outcome after resume`);
    assert.equal(updates[0].status, 'success');

    // Without `resuming`, a genuine aborted/completed stored session is judged immediately (not delayed).
    const settledUpdates = [];
    entry = { sessionId: 'agy-1', runtimeId: null, status: 'stored' };
    await reconcileRun({ row, engine, update: async (patch) => settledUpdates.push(patch), resumeGraceUntil: startedAt + RESUME_GRACE_MS, now: () => startedAt + 500 });
    assert.equal(settledUpdates.length, 1, `${label}: non-resuming stored run settles immediately`);
  }
});

test('scheduled runs resolve registered and inline systemPrompt, write rubato.system-prompt, fail cleanly on missing prompt, and list in CLI', async (t) => {
  const env = await setup(t);
  const home = path.join(env.root, 'home');
  const promptsDir = path.join(home, '.rubato', 'prompts');
  await mkdir(promptsDir, { recursive: true });
  const promptFile = path.join(promptsDir, 'helena.md');
  await writeFile(promptFile, '---\nname: 헬레나\n---\nYou are Helena, a careful researcher.\n');
  await writeFile(
    path.join(home, '.rubato', 'session-prompts.json'),
    JSON.stringify({ version: 1, prompts: [{ path: promptFile, label: '헬레나' }] }),
  );
  const promptId = `file:${promptFile}`;

  const registeredTask = await env.store.create({
    name: 'Helena Digest',
    cwd: env.project,
    prompt: 'Summarize overnight updates',
    systemPrompt: { id: promptId },
    schedule: { kind: 'daily', time: '09:00' },
  });
  const inlineTask = await env.store.create({
    name: 'Inline Audit',
    cwd: env.project,
    prompt: 'Audit dependencies',
    systemPrompt: { text: 'Be terse and list only high-severity issues.', label: 'Security auditor' },
    schedule: { kind: 'daily', time: '10:00' },
  });
  const missingTask = await env.store.create({
    name: 'Missing Prompt Task',
    cwd: env.project,
    prompt: 'Should fail before session creation',
    systemPrompt: { id: `file:${path.join(promptsDir, 'gone.md')}` },
    schedule: { kind: 'daily', time: '11:00' },
  });

  // CLI list displays both registered and inline systemPrompt lines.
  let cliOut = '';
  const code = await runCli(['list'], {
    env: { ...process.env, HOME: home },
    store: env.store,
    out: (chunk) => { cliOut += chunk; },
  });
  assert.equal(code, 0);
  assert.match(cliOut, new RegExp(`system prompt: 헬레나 \\(${promptId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`));
  assert.match(cliOut, /system prompt: Security auditor \(44 chars\)/);
  assert.match(cliOut, /system prompt: gone .*unregistered/);

  // Run all three through the real scheduler + real Pi session server.
  const scheduler = env.scheduler({ env: { ...process.env, HOME: home } });
  await scheduler.start();
  await env.store.runNow(registeredTask.id);
  await env.store.runNow(inlineTask.id);
  await env.store.runNow(missingTask.id);
  await scheduler.tick();
  await until(async () => {
    const r1 = (await env.store.runs(registeredTask.id)).runs[0];
    const r2 = (await env.store.runs(inlineTask.id)).runs[0];
    const r3 = (await env.store.runs(missingTask.id)).runs[0];
    return r1 && r1.status !== 'running' && r2 && r2.status !== 'running' && r3 && r3.status !== 'running';
  });

  const [regRun] = (await env.store.runs(registeredTask.id)).runs;
  const [inlineRun] = (await env.store.runs(inlineTask.id)).runs;
  const [missingRun] = (await env.store.runs(missingTask.id)).runs;

  assert.equal(regRun.status, 'success', JSON.stringify(regRun));
  assert.equal(inlineRun.status, 'success', JSON.stringify(inlineRun));
  assert.equal(missingRun.status, 'failed', JSON.stringify(missingRun));
  assert.equal(missingRun.reason, 'system-prompt');
  assert.equal(missingRun.sessionId, null);
  assert.match(missingRun.detail ?? '', /no longer registered/i);

  // Inspect the real session metadata & JSONL written by pi-server.
  const client = await env.engine.connect();
  try {
    const sessions = await client.list();
    const regSession = sessions.find((item) => item.sessionId === regRun.sessionId);
    const inlineSession = sessions.find((item) => item.sessionId === inlineRun.sessionId);
    assert.equal(regSession?.systemPrompt?.label, '헬레나');
    assert.equal(regSession?.systemPrompt?.source, promptFile);
    assert.equal(inlineSession?.systemPrompt?.label, 'Security auditor');
    assert.equal(inlineSession?.systemPrompt?.source, undefined);

    const regEntries = await sessionEntries(env.service, regRun.sessionId);
    const regPromptEntry = regEntries.find((entry) => entry.type === 'custom' && entry.customType === 'rubato.system-prompt');
    assert.equal(regPromptEntry?.data?.value, 'You are Helena, a careful researcher.\n');
    assert.equal(regPromptEntry?.data?.label, '헬레나');
    assert.equal(regPromptEntry?.data?.source, promptFile);

    const inlineEntries = await sessionEntries(env.service, inlineRun.sessionId);
    const inlinePromptEntry = inlineEntries.find((entry) => entry.type === 'custom' && entry.customType === 'rubato.system-prompt');
    assert.equal(inlinePromptEntry?.data?.value, 'Be terse and list only high-severity issues.');
    assert.equal(inlinePromptEntry?.data?.label, 'Security auditor');
    assert.equal(inlinePromptEntry?.data?.source, undefined);
  } finally {
    await client.close();
  }
});
