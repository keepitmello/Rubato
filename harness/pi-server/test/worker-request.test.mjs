import test from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS } from '../src/contracts.mjs';
import { GOAL_PENDING_REQUEST, GOAL_RESUME_REQUEST, GOAL_START_REQUEST } from '../src/contracts.mjs';
import { GOAL_PENDING_REQUEST as RUNTIME_PENDING, GOAL_RESUME_REQUEST as RUNTIME_RESUME, GOAL_START_REQUEST as RUNTIME_START } from '../../pi-runtime/features/user-commands-agent/goal/extension.mjs';
import { workerRequest, SERVICE_TIER_REQUEST, AWAITED_WAKES_REQUEST, TASK_LIVE_MESSAGE_REQUEST, TASK_SNAPSHOT_REQUEST } from '../src/host.mjs';
import { TERMINAL_AWAITED_WAKES_REQUEST } from '../../pi-runtime/features/terminal/src/host/monitor-state-event.ts';

test('child controls reach the task extension as its own requests', () => {
  assert.ok(COMMANDS.has('task_control'));
  for (const data of [
    { taskId: 'st_a', action: 'state' }, { taskId: 'st_a', action: 'liveMessage' },
    { taskId: 'st_a', action: 'send', message: 'next' }, { taskId: 'st_a', action: 'stop', reason: 'done' },
    { taskId: 'st_a', action: 'setModel', model: 'provider/next', effort: 'high' },
  ]) assert.deepEqual(workerRequest({ type: 'task_control', ...data }),
    { type: 'extension_request', name: 'rubato.task.control', data });
  assert.ok(COMMANDS.has('task_send') && COMMANDS.has('task_cancel'));
  assert.deepEqual(workerRequest({ type: 'task_send', taskId: 'st_a', message: 'focus on Q4' }),
    { type: 'extension_request', name: 'rubato.task.send', data: { to: 'st_a', message: 'focus on Q4' } });
  assert.deepEqual(workerRequest({ type: 'task_cancel', taskId: 'st_a', reason: 'Stopped by the user' }),
    { type: 'extension_request', name: 'rubato.task.cancel', data: { task_id: 'st_a', reason: 'Stopped by the user' } });
  assert.deepEqual(workerRequest({ type: 'task_cancel', taskId: 'st_a' }),
    { type: 'extension_request', name: 'rubato.task.cancel', data: { task_id: 'st_a' } });
  assert.ok(COMMANDS.has('task_live_message'));
  assert.deepEqual(workerRequest({ type: 'task_live_message', taskId: 'st_a' }),
    { type: 'extension_request', name: TASK_LIVE_MESSAGE_REQUEST, data: { task_id: 'st_a' } });
  assert.ok(COMMANDS.has('get_task_snapshot'));
  assert.deepEqual(workerRequest({ type: 'get_task_snapshot' }), { type: 'extension_request', name: TASK_SNAPSHOT_REQUEST });
});

test('Pi commands pass through and the service tier still asks its extension', () => {
  assert.deepEqual(workerRequest({ type: 'abort' }), { type: 'abort' });
  assert.deepEqual(workerRequest({ type: 'get_service_tier' }), { type: 'extension_request', name: SERVICE_TIER_REQUEST });
});

test('an attached client asks the terminal what the idle agent still waits on', () => {
  assert.ok(COMMANDS.has('get_awaited_wakes'));
  assert.equal(AWAITED_WAKES_REQUEST, TERMINAL_AWAITED_WAKES_REQUEST);
  assert.deepEqual(workerRequest({ type: 'get_awaited_wakes' }), { type: 'extension_request', name: TERMINAL_AWAITED_WAKES_REQUEST });
});

test("the engine asks the goal extension under the names the extension answers to", () => {
  assert.deepEqual([GOAL_START_REQUEST, GOAL_RESUME_REQUEST, GOAL_PENDING_REQUEST], [RUNTIME_START, RUNTIME_RESUME, RUNTIME_PENDING]);
});
