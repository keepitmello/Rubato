import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';

import { createScheduleService, handleScheduleRequest } from '../src/schedule/service.mjs';
import { createScheduleStore, describeSchedule } from '../../../packages/schedule-core/src/index.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-schedule-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { HOME: root, RUBATO_SCHEDULE_HOME: path.join(root, 'schedule') };
  const service = createScheduleService({ env });
  const call = async (action, body = {}, method = 'POST') => {
    const response = await handleScheduleRequest(service, new Request(`http://mac/rubato/schedule/${action}`, {
      method,
      ...(method === 'POST' ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
    }));
    return { status: response.status, body: await response.json() };
  };
  return { root, env, call };
}

const daily = { kind: 'daily', time: '09:00' };

test('the page and the other clients share one store', async (t) => {
  const { root, env, call } = await fixture(t);
  const created = await call('create', { task: { name: 'Digest', cwd: root, prompt: 'Summarize', schedule: daily } });
  assert.equal(created.status, 200);
  assert.equal(created.body.summary, describeSchedule(daily));
  assert.equal(created.body.enabled, true);
  assert.equal(typeof created.body.nextRunLabel, 'string');

  // What the page wrote, the session tool and the CLI read (same store module).
  const other = createScheduleStore({ env });
  assert.deepEqual((await other.list()).tasks.map((task) => task.name), ['Digest']);
  // And what they write, the page lists.
  await other.create({ name: 'From a session', cwd: root, prompt: 'Check deps', schedule: { kind: 'weekdays', time: '08:30' } });
  const list = await call('list');
  assert.deepEqual(list.body.tasks.map((task) => task.name).toSorted(), ['Digest', 'From a session']);
  assert.equal(list.body.home, root);
  assert.equal(list.body.scheduler.running, false);

  const revision = (await call('revision')).body.revision;
  const off = await call('set-enabled', { taskId: created.body.id, enabled: false });
  assert.equal(off.body.enabled, false);
  assert.ok((await call('revision')).body.revision > revision);

  const weekly = { kind: 'weekly', days: ['mon', 'fri'], time: '07:00' };
  const updated = await call('update', { taskId: created.body.id, patch: { schedule: weekly } });
  assert.equal(updated.body.summary, describeSchedule(weekly));

  assert.deepEqual((await call('runs', { taskId: created.body.id })).body.runs, []);
  assert.deepEqual((await call('delete', { taskId: created.body.id })).body, { deleted: true });
  assert.deepEqual((await call('list')).body.tasks.map((task) => task.name), ['From a session']);
});

test('errors name the input they belong to', async (t) => {
  const { root, call } = await fixture(t);
  const noFolder = await call('create', { task: { name: 'X', cwd: path.join(root, 'missing'), prompt: 'p', schedule: daily } });
  assert.equal(noFolder.status, 400);
  assert.equal(noFolder.body.error.field, 'cwd');
  assert.equal(typeof noFolder.body.error.message, 'string');

  const badTime = await call('preview', { schedule: { kind: 'daily', time: '25:00' } });
  assert.equal(badTime.status, 400);
  assert.match(badTime.body.error.field, /^schedule/);

  const past = await call('create', { task: { name: 'X', cwd: root, prompt: 'p', schedule: { kind: 'once', date: '2020-01-01', time: '09:00' } } });
  assert.equal(past.body.error.code, 'schedule-in-past');

  assert.equal((await call('update', { taskId: 'nope', patch: { name: 'y' } })).status, 404);
  assert.equal((await call('frobnicate')).status, 404);
  assert.equal((await call('list', {}, 'GET')).status, 405);
});

test('preview speaks the shared sentence; run now needs the scheduler', async (t) => {
  const { root, call } = await fixture(t);
  const interval = { kind: 'interval', everyHours: 2, window: { start: '09:00', end: '18:00' } };
  const preview = await call('preview', { schedule: interval });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.summary, describeSchedule(interval));
  assert.equal(typeof preview.body.nextRunLabel, 'string');

  const task = (await call('create', { task: { name: 'Digest', cwd: root, prompt: 'p', schedule: daily } })).body;
  const refused = await call('run-now', { taskId: task.id });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'scheduler-offline');
});

test('the banner button starts the scheduler through the launchd module, and reports why it could not', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-schedule-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { HOME: root, RUBATO_SCHEDULE_HOME: path.join(root, 'schedule') };
  const calls = [];
  const post = (service) => handleScheduleRequest(service, new Request('http://mac/rubato/schedule/start-scheduler', {
    method: 'POST', body: '{}', headers: { 'content-type': 'application/json' },
  }));

  const started = createScheduleService({ env, launchd: { startScheduler: async (options) => { calls.push(options.env); return { running: true, pid: 4242, installed: true }; } } });
  const ok = await post(started);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.installed, true);
  assert.equal(typeof body.scheduler.running, 'boolean');
  // The store location travels with the call, so the agent serves the same store.
  assert.equal(calls[0].RUBATO_SCHEDULE_HOME, env.RUBATO_SCHEDULE_HOME);

  const failure = Object.assign(new Error('The scheduler did not start.'), { code: 'scheduler-start-failed', detail: 'launchctl: bootstrap failed: 5' });
  const failing = createScheduleService({ env, launchd: { startScheduler: async () => { throw failure; } } });
  const bad = await post(failing);
  assert.equal(bad.status, 500);
  assert.deepEqual((await bad.json()).error, { code: 'scheduler-start-failed', message: 'The scheduler did not start.', detail: 'launchctl: bootstrap failed: 5' });
});

test('everyMinutes, conditions, and test-condition work through the schedule service', async (t) => {
  const { root, call } = await fixture(t);
  const interval = { kind: 'interval', everyMinutes: 15, window: { start: '09:00', end: '18:00' } };
  const preview = await call('preview', { schedule: interval });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.summary, 'Every 15 minutes (09:00–18:00)');

  const created = await call('create', {
    task: {
      name: 'PR Gate',
      cwd: root,
      prompt: 'Review PRs',
      schedule: interval,
      condition: { command: 'echo "PR #42"', summary: '3+ open PRs', mode: 'on_change', timeoutSec: 20 },
    },
  });
  assert.equal(created.status, 200);
  assert.deepEqual(created.body.condition, {
    command: 'echo "PR #42"',
    summary: '3+ open PRs',
    mode: 'on_change',
    timeoutSec: 20,
    passOutput: true,
  });

  const testedTask = await call('test-condition', { taskId: created.body.id });
  assert.equal(testedTask.status, 200);
  assert.equal(testedTask.body.matched, true);
  assert.equal(testedTask.body.exitCode, 0);
  assert.equal(testedTask.body.output, 'PR #42');
  assert.equal(testedTask.body.wouldTrigger, true);

  const testedInline = await call('test-condition', {
    condition: { command: 'echo "nope" >&2; exit 1', mode: 'on_change' },
    cwd: root,
  });
  assert.equal(testedInline.status, 200);
  assert.equal(testedInline.body.matched, false);
  assert.equal(testedInline.body.exitCode, 1);
  assert.equal(testedInline.body.stderr, 'nope');

  const invalidCond = await call('test-condition', { condition: { command: '   ' } });
  assert.equal(invalidCond.status, 400);
  assert.equal(invalidCond.body.error.field, 'condition.command');

  const cleared = await call('update', { taskId: created.body.id, patch: { condition: null } });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.condition, null);

  const noCond = await call('test-condition', { taskId: created.body.id });
  assert.equal(noCond.status, 400);
  assert.equal(noCond.body.error.field, 'condition');
});

test('systemPrompt round-trips through the schedule service and surfaces field errors', async (t) => {
  const { root, call } = await fixture(t);
  const created = await call('create', {
    task: {
      name: 'Prompted Digest',
      cwd: root,
      prompt: 'Summarize changes',
      systemPrompt: { id: 'file:/Users/wy/.rubato/prompts/helena.md' },
      schedule: daily,
    },
  });
  assert.equal(created.status, 200);
  assert.deepEqual(created.body.systemPrompt, { id: 'file:/Users/wy/.rubato/prompts/helena.md' });

  const inline = await call('update', {
    taskId: created.body.id,
    patch: { systemPrompt: { text: 'Be brief.', label: 'Brief' } },
  });
  assert.equal(inline.status, 200);
  assert.deepEqual(inline.body.systemPrompt, { text: 'Be brief.', label: 'Brief' });

  const cleared = await call('update', {
    taskId: created.body.id,
    patch: { systemPrompt: null },
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.systemPrompt, null);

  const badEmpty = await call('update', {
    taskId: created.body.id,
    patch: { systemPrompt: { text: '   ' } },
  });
  assert.equal(badEmpty.status, 400);
  assert.equal(badEmpty.body.error.field, 'systemPrompt.text');

  const badMsg = await call('create', {
    task: {
      name: 'Bad Msg',
      sendTo: 'companion',
      prompt: 'Hi',
      systemPrompt: { text: 'Not allowed on message tasks' },
      schedule: daily,
    },
  });
  assert.equal(badMsg.status, 400);
  assert.equal(badMsg.body.error.field, 'systemPrompt');
});

test('scheduler clock, named companion and historical thread labels do not guess from an id', async (t) => {
  const { call } = await fixture(t);
  const { targetTitle } = await import('../src/schedule/service.mjs');
  const targets = [{ sendTo: 'companion:roo', sessionId: 'conversation-id', title: 'Roo' }];
  assert.equal(targetTitle('conversation-id', targets), 'Roo');
  assert.equal(targetTitle('companion:roo', targets), 'Roo');
  assert.equal(targetTitle('unresolved', targets), null);
  for (const {body} of [await call('list'), await call('preview', { schedule: daily })]) {
    assert.equal(body.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.ok(Number.isFinite(Date.parse(body.now)));
  }
});

test('a move stages invisibly, refuses queued work and leaves exactly one runnable task across retries', async (t) => {
  const source = await fixture(t), target = await fixture(t);
  const task = { name: 'Digest', cwd: source.root, prompt: 'Summarize', schedule: daily };
  const {body:original} = await source.call('create', {task});
  const draft = { ...task, cwd: target.root };
  assert.equal((await target.call('move-preview',{task:draft})).status,200);
  const { body: {ticket} } = await target.call('move-stage', {task:draft});
  assert.equal((await target.call('list')).body.tasks.length,0);
  const release = { taskId:original.id, updatedAt:original.updatedAt, enabled:true, destination:'remote', ticket };
  const store = createScheduleStore({env:source.env});
  await store.mutate(state => state.requests.push({taskId:original.id}));
  assert.equal((await source.call('move-release',release)).status,400);
  await store.mutate(state => state.requests.pop());
  assert.equal((await source.call('move-release',{...release,updatedAt:'stale'})).status,400);
  assert.equal((await source.call('move-release',release)).status,200);
  assert.equal((await source.call('move-release',release)).status,200);
  assert.equal((await source.call('set-enabled',{taskId:original.id,enabled:true})).status,400);
  assert.equal((await source.call('run-now',{taskId:original.id})).status,400);
  const results = await Promise.all([1,2].map(() => target.call('move-accept',{ticket})));
  assert.equal(results[0].body.id,results[1].body.id);
  assert.equal((await target.call('list')).body.tasks.length,1);
  assert.equal((await source.call('list')).body.tasks[0].enabled,false);
});
