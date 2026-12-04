// The scheduler as a resident service of the profile engine (pi-server resident-services.mjs).
// It runs in its own thread inside the engine: tasks start as ordinary sessions on this engine's
// socket, and a fault here ends the thread only — the engine starts it again and the next tick
// reconciles the runs it left. The schedule store and its lock are the ones the standalone daemon
// used, so the CLI, the session tool and the app's settings page keep working unchanged.
// A message task reaches its conversation through the engine's own `wake` (session-link), the
// way Segno's heartbeat does, so it starts no session.
import { ScheduleError, createScheduleStore, evaluateCondition, findTask } from '../../../packages/schedule-core/src/index.mjs';
import { createScheduler } from './scheduler.mjs';
import { releaseLock, tryLock } from './lock.mjs';

export const LOCK_RETRY_MS = 30_000;

/** Evaluate an existing task's condition immediately without creating a run or session. */
export async function testTaskCondition(store, taskQuery, { env = process.env, signal } = {}) {
  const task = findTask((await store.list()).tasks, taskQuery);
  if (!task.condition) {
    throw new ScheduleError('invalid', `Task "${task.name}" has no condition configured.`, { field: 'condition' });
  }
  const result = await evaluateCondition(task.condition, {
    cwd: task.cwd ?? undefined,
    env,
    signal,
    previousFingerprint: task.conditionState?.lastTriggeredFingerprint ?? null,
  });
  return { task, result };
}

export async function start(ctx) {
  const { options = {} } = ctx;
  const store = createScheduleStore({ env: ctx.env });
  const log = (event, details) => ctx.log(event, details);
  const root = store.files.root;
  const retryMs = options.lockRetryMs ?? LOCK_RETRY_MS;
  // A scheduler outside the engine (the old launchd job, until the update removes it) keeps the
  // lock; this one waits for it instead of judging the same tasks twice.
  while (!tryLock(root)) {
    if (ctx.signal.aborted) return {};
    log('another scheduler holds this schedule; waiting', { root });
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, retryMs);
      ctx.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  if (ctx.signal.aborted) { releaseLock(root); return {}; }
  const engine = { agentDir: ctx.agentDir, connect: () => ctx.connect(),
    wake: (args) => {
      if (typeof ctx.host?.wake !== 'function') throw new Error('This engine cannot deliver messages to conversations');
      return ctx.host.wake(args);
    } };
  const scheduler = createScheduler({ store, engine, log, env: ctx.env ?? process.env,
    ...(options.tickMs ? { tickMs: Number(options.tickMs) } : {}) });
  log('scheduler started', { root, agentDir: ctx.agentDir });
  await scheduler.start();
  return {
    tick: () => scheduler.tick(),
    testCondition: (taskQuery) => testTaskCondition(store, taskQuery, { env: ctx.env ?? process.env, signal: ctx.signal }),
    async close() {
      try { await scheduler.stop(); } finally { releaseLock(root); }
    },
  };
}
