import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MESSAGE_CHARS, SYSTEM_PROMPT_LABEL_LIMIT, SYSTEM_PROMPT_LIMIT, createScheduleStore, validateSystemPrompt } from '../src/index.mjs';

let root;
let project;
let now;
const store = () => createScheduleStore({ root, now: () => now });
const refusal = async (promise) => { try { await promise; } catch (error) { return error; } throw new Error('expected a refusal'); };
const input = (extra = {}) => ({ name: 'Morning research', cwd: project, prompt: 'Summarize overnight issues',
  schedule: { kind: 'daily', time: '09:00' }, ...extra });
const markSchedulerAlive = () => writeFileSync(path.join(root, 'scheduler.json'),
  JSON.stringify({ pid: process.pid, startedAt: now.toISOString(), lastTickAt: now.toISOString() }));

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'schedule-store-'));
  project = mkdtempSync(path.join(tmpdir(), 'schedule-project-'));
  now = new Date('2026-09-29T01:00:00Z');
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true }); });

describe('tasks', () => {
  test('a new task is on, has no model by default, and shows its sentence and next run', async () => {
    const task = await store().create(input());
    expect(task).toMatchObject({ name: 'Morning research', cwd: project, model: null, thinking: null, enabled: true,
      summary: expect.stringContaining('Every day at'), running: false, lastRun: null });
    expect(task.nextRunAt).not.toBeNull();
    expect(task).not.toHaveProperty('evaluatedThrough');
    const listed = await store().list();
    expect(listed.revision).toBe(1);
    expect(listed.tasks.map((item) => item.id)).toEqual([task.id]);
    expect(listed.scheduler.running).toBe(false);
  });

  test('invalid fields are refused with the field they belong to', async () => {
    expect((await refusal(store().create(input({ name: ' ' })))).field).toBe('name');
    expect((await refusal(store().create(input({ cwd: path.join(project, 'missing') })))).field).toBe('cwd');
    expect((await refusal(store().create(input({ cwd: 'relative/path' })))).field).toBe('cwd');
    expect((await refusal(store().create(input({ prompt: '' })))).field).toBe('prompt');
    expect((await refusal(store().create(input({ model: 'not a model' })))).field).toBe('model');
    expect((await refusal(store().create(input({ model: 'opengateway/deepseek/' })))).field).toBe('model');
    expect((await refusal(store().create(input({ thinking: 'extreme' })))).field).toBe('thinking');
    expect((await refusal(store().create(input({ schedule: '0 9 * * *' })))).code).toBe('schedule-unsupported');
    expect((await store().list()).tasks).toEqual([]);
  });

  test('a model id whose own part holds slashes is accepted', async () => {
    const task = await store().create(input({ model: 'opengateway/deepseek/deepseek-v4.1-flash-ultrafast' }));
    expect(task.model).toBe('opengateway/deepseek/deepseek-v4.1-flash-ultrafast');
  });

  test('editing the schedule or switching a task back on restarts judging from now', async () => {
    const task = await store().create(input());
    await store().setEnabled(task.id, false);
    now = new Date('2026-09-30T05:00:00Z');
    await store().setEnabled(task.id, true);
    expect(store().read().tasks[0].evaluatedThrough).toBe(now.toISOString());
    now = new Date('2026-10-01T05:00:00Z');
    await store().update(task.id, { prompt: 'Only the prompt' });
    expect(store().read().tasks[0].evaluatedThrough).toBe('2026-09-30T05:00:00.000Z');
    await store().update(task.id, { schedule: { kind: 'weekdays', time: '10:00' } });
    expect(store().read().tasks[0].evaluatedThrough).toBe(now.toISOString());
  });

  test('saving a form that repeats the same schedule is not a schedule edit: judging is not restarted', async () => {
    const task = await store().create(input());
    const cursor = store().read().tasks[0].evaluatedThrough;
    now = new Date('2026-09-29T00:00:03Z'); // 09:00:03 Seoul, a slot just due
    // The settings form sends every field, the unchanged schedule included (key order and all).
    await store().update(task.id, { ...input(), name: 'Renamed', schedule: { time: '09:00', kind: 'daily' } });
    expect(store().read().tasks[0]).toMatchObject({ name: 'Renamed', evaluatedThrough: cursor });
    await store().update(task.id, { schedule: { kind: 'daily', time: '10:00' } });
    expect(store().read().tasks[0].evaluatedThrough).toBe(now.toISOString());
  });

  test('a finished once-task can be renamed through a form that resends its past schedule', async () => {
    const once = { kind: 'once', date: '2026-09-29', time: '15:00' };
    const task = await store().create(input({ schedule: once }));
    await store().mutate((state) => { state.tasks[0].enabled = false; });
    now = new Date('2026-09-30T00:00:00Z');
    expect((await store().update(task.id, { ...input(), name: 'Renamed', schedule: once, enabled: false })).name).toBe('Renamed');
    expect((await refusal(store().update(task.id, { schedule: once, enabled: true }))).code).toBe('schedule-in-past');
  });

  test('a finished once-task keeps its fields editable but cannot be switched on at a past time', async () => {
    const task = await store().create(input({ schedule: { kind: 'once', date: '2026-09-29', time: '15:00' } }));
    await store().mutate((state) => { state.tasks[0].enabled = false; });
    now = new Date('2026-09-30T00:00:00Z');
    expect((await store().update(task.id, { name: 'Renamed' })).name).toBe('Renamed');
    expect((await refusal(store().setEnabled(task.id, true))).code).toBe('schedule-in-past');
    const moved = await store().update(task.id, { enabled: true, schedule: { kind: 'once', date: '2026-10-02', time: '15:00' } });
    expect(moved.enabled).toBe(true);
  });

  test('deleting a task removes its history and pending requests only', async () => {
    const keep = await store().create(input({ name: 'Keep' }));
    const drop = await store().create(input({ name: 'Drop' }));
    await store().mutate((state) => {
      state.runs.push({ id: 'a', taskId: keep.id, status: 'success', sessionId: 's1' }, { id: 'b', taskId: drop.id, status: 'success', sessionId: 's2' });
    });
    expect(await store().remove(drop.id)).toEqual({ deleted: true });
    const state = store().read();
    expect(state.tasks.map((task) => task.name)).toEqual(['Keep']);
    expect(state.runs.map((run) => run.id)).toEqual(['a']);
    expect((await refusal(store().runs(drop.id))).code).toBe('not-found');
  });
});

describe('run now', () => {
  test('is refused when no scheduler is running', async () => {
    const task = await store().create(input());
    expect((await refusal(store().runNow(task.id))).code).toBe('scheduler-offline');
  });

  test('queues a request for the scheduler, once at a time per task', async () => {
    const task = await store().create(input());
    markSchedulerAlive();
    const { requestId } = await store().runNow(task.id);
    expect(store().read().requests).toEqual([expect.objectContaining({ id: requestId, taskId: task.id, fromRunId: null })]);
    expect((await store().list()).tasks[0].running).toBe(true);
    expect((await refusal(store().runNow(task.id))).code).toBe('already-running');
  });

  test('a rerun names a row of the same task', async () => {
    const task = await store().create(input());
    markSchedulerAlive();
    expect((await refusal(store().runNow(task.id, { fromRunId: 'nope' }))).code).toBe('not-found');
    await store().mutate((state) => { state.runs.push({ id: 'skip1', taskId: task.id, status: 'skipped', reason: 'sleep' }); });
    await store().runNow(task.id, { fromRunId: 'skip1' });
    expect(store().read().requests[0].fromRunId).toBe('skip1');
  });
});

const SESSION = '01a154ba-8c2a-74f0-9359-98add9931ab8';
const message = (extra = {}) => ({ name: 'Evening report', sendTo: 'companion', prompt: 'Time for the evening report.',
  schedule: { kind: 'daily', time: '20:00' }, ...extra });

describe('message tasks', () => {
  test('a task that sends to a conversation needs no folder or model and keeps none', async () => {
    const toSegno = await store().create(message());
    expect(toSegno).toMatchObject({ sendTo: 'companion', cwd: null, model: null, thinking: null, prompt: 'Time for the evening report.' });
    const toSession = await store().create(message({ name: 'Ping', sendTo: ` ${SESSION} ` }));
    expect(toSession.sendTo).toBe(SESSION);
  });

  test('a task without sendTo still starts a session and lists sendTo as null', async () => {
    const task = await store().create(input());
    expect(task).toMatchObject({ sendTo: null, cwd: project });
    await store().mutate((state) => { delete state.tasks[0].sendTo; });
    expect((await store().get(task.id)).sendTo).toBeNull();
  });

  test('conditions work on both session tasks and message tasks, and stay backward-compatible', async () => {
    const sessionTask = await store().create(input({
      schedule: { kind: 'interval', everyMinutes: 15 },
      condition: { command: 'echo ready', summary: 'Ready check' },
    }));
    expect(sessionTask.condition).toEqual({
      command: 'echo ready',
      summary: 'Ready check',
      mode: 'on_change',
      timeoutSec: 15,
      passOutput: true,
    });
    expect(sessionTask.conditionState).toBeNull();
    expect(sessionTask.summary).toBe('Every 15 minutes');

    const msgTask = await store().create(message({
      condition: { command: 'test -f /tmp/x', mode: 'every_match', timeoutSec: 30, passOutput: false },
    }));
    expect(msgTask.condition).toEqual({
      command: 'test -f /tmp/x',
      summary: null,
      mode: 'every_match',
      timeoutSec: 30,
      passOutput: false,
    });

    // Simulate conditionState stored by scheduler; changing summary keeps conditionState, changing command resets it.
    await store().mutate((state) => {
      state.tasks[0].conditionState = {
        lastCheckedAt: now.toISOString(),
        lastMatched: true,
        lastFingerprint: 'abc',
        lastTriggeredFingerprint: 'abc',
        lastOutputPreview: 'ready',
        lastError: null,
        unmetCount: 0,
      };
    });
    const sameCmd = await store().update(sessionTask.id, { condition: { command: 'echo ready', summary: 'Updated summary' } });
    expect(sameCmd.conditionState?.lastTriggeredFingerprint).toBe('abc');

    const newCmd = await store().update(sessionTask.id, { condition: { command: 'echo different', summary: 'New cmd' } });
    expect(newCmd.conditionState).toBeNull();

    // Clearing condition with null removes condition and conditionState.
    const cleared = await store().update(sessionTask.id, { condition: null });
    expect(cleared.condition).toBeNull();
    expect(cleared.conditionState).toBeNull();

    // Legacy tasks.json without condition / conditionState fields still read cleanly as null.
    await store().mutate((state) => {
      delete state.tasks[0].condition;
      delete state.tasks[0].conditionState;
    });
    const legacy = await store().get(sessionTask.id);
    expect(legacy.condition).toBeNull();
    expect(legacy.conditionState).toBeNull();
  });

  test('a folder, model or thinking level on a message task is refused, as is a bad target or a long message', async () => {
    expect((await refusal(store().create(message({ cwd: project })))).field).toBe('cwd');
    expect((await refusal(store().create(message({ model: 'xai/grok-4.7' })))).field).toBe('model');
    expect((await refusal(store().create(message({ thinking: 'high' })))).field).toBe('thinking');
    expect((await refusal(store().create(message({ systemPrompt: { id: 'file:/tmp/p.md' } })))).field).toBe('systemPrompt');
    expect((await refusal(store().create(message({ systemPrompt: { text: 'Be brief.' } })))).field).toBe('systemPrompt');
    expect((await refusal(store().create(message({ sendTo: 'not a session' })))).field).toBe('sendTo');
    expect((await refusal(store().create(message({ prompt: 'x'.repeat(MESSAGE_CHARS + 1) })))).field).toBe('prompt');
    // Empty folder and model fields, as a form sends them, are not a folder or a model.
    const cleanMessage = await store().create(message({ cwd: '', model: null, thinking: null, systemPrompt: null }));
    expect(cleanMessage).toMatchObject({ cwd: null, systemPrompt: null });
  });

  test('switching a session task to a message drops its folder and model; switching back needs a folder', async () => {
    const task = await store().create(input({ model: 'xai/grok-4.7', thinking: 'high', systemPrompt: { text: 'Act as a reviewer.', label: 'Reviewer' } }));
    const toMessage = await store().update(task.id, { sendTo: 'companion' });
    expect(toMessage).toMatchObject({ sendTo: 'companion', cwd: null, model: null, thinking: null, systemPrompt: null });
    expect((await refusal(store().update(task.id, { sendTo: null }))).field).toBe('cwd');
    const back = await store().update(task.id, { sendTo: null, cwd: project });
    expect(back).toMatchObject({ sendTo: null, cwd: project, model: null, systemPrompt: null });
    // Renaming a message task touches nothing else.
    await store().update(task.id, { sendTo: SESSION, cwd: null });
    expect(await store().update(task.id, { name: 'Renamed' })).toMatchObject({ name: 'Renamed', sendTo: SESSION, cwd: null });
  });

  test('a session prompt too long for a message cannot become one', async () => {
    const task = await store().create(input({ prompt: 'x'.repeat(MESSAGE_CHARS + 1) }));
    expect((await refusal(store().update(task.id, { sendTo: 'companion' }))).field).toBe('prompt');
  });
});

describe('systemPrompt', () => {
  test('supports registered id, inline text with optional label, clearing, and backward compatibility', async () => {
    const defaultTask = await store().create(input());
    expect(defaultTask.systemPrompt).toBeNull();

    const registered = await store().create(input({ systemPrompt: { id: '  file:/Users/wy/.rubato/prompts/helena.md  ' } }));
    expect(registered.systemPrompt).toEqual({ id: 'file:/Users/wy/.rubato/prompts/helena.md' });

    const inlineWithLabel = await store().update(registered.id, { systemPrompt: { text: 'Be concise.\nUse bullets.', label: '  Concise  ' } });
    expect(inlineWithLabel.systemPrompt).toEqual({ text: 'Be concise.\nUse bullets.', label: 'Concise' });

    const inlinePlain = await store().update(registered.id, { systemPrompt: 'Just raw text.' });
    expect(inlinePlain.systemPrompt).toEqual({ text: 'Just raw text.' });

    const blankLabel = await store().update(registered.id, { systemPrompt: { text: 'No label.', label: '   ' } });
    expect(blankLabel.systemPrompt).toEqual({ text: 'No label.' });

    const clearedByNull = await store().update(registered.id, { systemPrompt: null });
    expect(clearedByNull.systemPrompt).toBeNull();

    await store().update(registered.id, { systemPrompt: { text: 'Temp' } });
    const clearedByEmpty = await store().update(registered.id, { systemPrompt: '' });
    expect(clearedByEmpty.systemPrompt).toBeNull();

    // Legacy state.json without systemPrompt reads cleanly as null.
    await store().mutate((state) => { delete state.tasks[0].systemPrompt; });
    expect((await store().get(defaultTask.id)).systemPrompt).toBeNull();
  });

  test('rejects invalid systemPrompt shapes and oversize text or labels', async () => {
    expect(validateSystemPrompt(null)).toBeNull();
    expect(validateSystemPrompt(undefined)).toBeNull();
    expect(validateSystemPrompt('')).toBeNull();
    expect((await refusal(store().create(input({ systemPrompt: '   ' })))).field).toBe('systemPrompt.text');
    expect((await refusal(store().create(input({ systemPrompt: { id: 'file:/a.md', text: 'both' } })))).field).toBe('systemPrompt');
    expect((await refusal(store().create(input({ systemPrompt: { id: '  ' } })))).field).toBe('systemPrompt.id');
    expect((await refusal(store().create(input({ systemPrompt: { text: '  ' } })))).field).toBe('systemPrompt.text');
    expect((await refusal(store().create(input({ systemPrompt: { text: 'x'.repeat(SYSTEM_PROMPT_LIMIT + 1) } })))).field).toBe('systemPrompt.text');
    expect((await refusal(store().create(input({ systemPrompt: { text: 'ok', label: 'a'.repeat(SYSTEM_PROMPT_LABEL_LIMIT + 1) } })))).field).toBe('systemPrompt.label');
    expect((await refusal(store().create(input({ systemPrompt: {} })))).field).toBe('systemPrompt');
    expect((await refusal(store().create(input({ systemPrompt: 123 })))).field).toBe('systemPrompt');
  });
});

describe('send', () => {
  test('queues one message outside any task while the scheduler runs', async () => {
    expect((await refusal(store().send({ to: 'companion', text: 'Deploy finished' }))).code).toBe('scheduler-offline');
    markSchedulerAlive();
    expect((await refusal(store().send({ to: '', text: 'Deploy finished' }))).field).toBe('sendTo');
    expect((await refusal(store().send({ to: 'companion', text: ' ' }))).field).toBe('prompt');
    const { requestId } = await store().send({ to: SESSION, text: ' Deploy finished ' });
    expect(store().read().requests).toEqual([{ id: requestId, message: { to: SESSION, text: 'Deploy finished' }, requestedAt: now.toISOString() }]);
  });
});

describe('concurrent writers', () => {
  test('no update is lost when many processes-worth of writers race', async () => {
    const writers = Array.from({ length: 25 }, (_, i) => createScheduleStore({ root, now: () => now }).create(input({ name: `Task ${i}` })));
    await Promise.all(writers);
    const state = store().read();
    expect(state.tasks).toHaveLength(25);
    expect(state.revision).toBe(25);
  });

  test('a lock left by a dead process is taken over', async () => {
    writeFileSync(path.join(root, 'state.lock'), `999999 ${Date.now()}\n`);
    await store().create(input());
    expect(store().read().tasks).toHaveLength(1);
  });

  test('an old empty or partial lock from a failed disk write is taken over', async () => {
    for (const text of ['', `${process.pid} `]) {
      const lock = path.join(root, 'state.lock');
      writeFileSync(lock, text);
      const old = new Date(Date.now() - 60_000);
      utimesSync(lock, old, old);
      await store().create(input());
    }
    expect(store().read().tasks).toHaveLength(2);
  });
});
