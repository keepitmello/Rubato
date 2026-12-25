import { randomUUID } from 'node:crypto';
import { mkdirSync, watch, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import {
  EMPTY_CONDITION_FINGERPRINT,
  appendConditionOutput,
  evaluateCondition,
  judgeTask,
  recordSkip,
} from '../../../packages/schedule-core/src/index.mjs';
import { deliverMessage, executeMessageRun, executeRun, reconcileRun, RESUME_GRACE_MS, runTitle } from './runner.mjs';

export const TICK_MS = 15_000;

/**
 * The only executor. Each tick judges every enabled task against the clock (run, or record a
 * skip — never catch up), takes queued run-now requests, and starts their sessions. Store
 * changes wake it at once so "Run now" does not wait for the next tick.
 * A message task (`sendTo`) sends its text through `engine.wake` instead of starting a session;
 * a queued one-off message (store `send`) goes the same way without a task or a run row.
 */
export function createScheduler({ store, engine, now = () => new Date(), tickMs = TICK_MS, log = () => {}, runOptions = {},
  reconcileWaitMs = 20_000, env = process.env, checkCondition = evaluateCondition }) {
  const startedAt = now();
  const inflight = new Map();
  const controller = new AbortController();
  let timer;
  let watcher;
  let ticking;
  let again = false;
  let stopped = false;

  const update = (runId) => (patch) => store.mutate((state) => {
    const row = state.runs.find((run) => run.id === runId);
    if (row) Object.assign(row, patch);
  }).catch((error) => log('run update failed', { runId, error: String(error?.message ?? error) }));

  function writeHeartbeat(at) {
    const file = store.files.scheduler;
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ pid: process.pid, startedAt: startedAt.toISOString(), lastTickAt: at.toISOString() }) + '\n', { mode: 0o600 });
    renameSync(temporary, file);
  }

  function launch(task, row, work, { kind = 'run', onFinally } = {}) {
    const promise = work().catch((error) => log('run crashed', { runId: row.id, error: String(error?.message ?? error) }))
      .finally(() => {
        inflight.delete(row.id);
        onFinally?.();
      });
    inflight.set(row.id, { taskId: task?.id ?? row.taskId, kind, promise });
  }

  const newRow = (task, { id = randomUUID(), trigger, scheduledFor, rerunOf = null, at }) => ({
    id, taskId: task.id, trigger, scheduledFor: scheduledFor?.toISOString() ?? null,
    lastScheduledFor: scheduledFor?.toISOString() ?? null, skipCount: 0, status: 'running', reason: null, detail: null,
    startedAt: at.toISOString(), finishedAt: null, model: task.model ?? null, thinking: task.thinking ?? null, cwd: task.cwd ?? null,
    ...(task.sendTo ? { kind: 'message' } : {}),
    sessionId: null, serverId: null, title: runTitle(task.name, scheduledFor ?? at), rerunOf,
  });

  async function executeConditionThenRun({ id, task, scheduledFor, at, disableAfterCheck }) {
    let result;
    try {
      result = await checkCondition(task.condition, {
        cwd: task.cwd ?? undefined,
        env,
        signal: controller.signal,
        previousFingerprint: task.conditionState?.lastTriggeredFingerprint ?? null,
      });
    } catch (error) {
      result = {
        matched: false,
        exitCode: null,
        output: '',
        outputPreview: null,
        stderr: '',
        truncated: false,
        fingerprint: EMPTY_CONDITION_FINGERPRINT,
        changed: false,
        wouldTrigger: false,
        timedOut: false,
        aborted: false,
        error: String(error?.message ?? error).split('\n')[0].slice(0, 300),
        durationMs: 0,
      };
    }
    if (result.aborted || controller.signal.aborted) return;

    let discarded = false;
    const ready = await store.mutate((state) => {
      const liveTask = state.tasks.find((item) => item.id === task.id);
      if (!liveTask || !liveTask.enabled || liveTask.condition?.command !== task.condition?.command
          || (liveTask.cwd ?? null) !== (task.cwd ?? null)) {
        discarded = true;
        return null;
      }
      if (disableAfterCheck) {
        const { schedule } = liveTask;
        if (schedule.kind !== 'once' || schedule.date !== task.schedule.date || schedule.time !== task.schedule.time) {
          discarded = true;
          return null;
        }
        liveTask.evaluatedThrough = at.toISOString();
        liveTask.enabled = false;
      }
      const checkedAt = now();
      const checkedAtIso = checkedAt.toISOString();
      const prev = liveTask.conditionState ?? null;

      if (result.error) {
        liveTask.conditionState = {
          lastCheckedAt: checkedAtIso,
          lastMatched: false,
          lastFingerprint: prev?.lastFingerprint ?? null,
          lastTriggeredFingerprint: prev?.lastTriggeredFingerprint ?? null,
          lastOutputPreview: result.outputPreview,
          lastError: result.error,
          unmetCount: (prev?.unmetCount ?? 0) + 1,
        };
        state.runs.push({
          id,
          taskId: liveTask.id,
          trigger: 'schedule',
          scheduledFor: scheduledFor.toISOString(),
          lastScheduledFor: scheduledFor.toISOString(),
          skipCount: 0,
          status: 'failed',
          reason: 'condition-error',
          detail: result.error,
          startedAt: at.toISOString(),
          finishedAt: checkedAtIso,
          model: liveTask.model ?? null,
          thinking: liveTask.thinking ?? null,
          cwd: liveTask.cwd ?? null,
          ...(liveTask.sendTo ? { kind: 'message' } : {}),
          sessionId: null,
          serverId: null,
          title: runTitle(liveTask.name, scheduledFor),
          rerunOf: null,
        });
        return null;
      }

      if (!result.matched) {
        liveTask.conditionState = {
          lastCheckedAt: checkedAtIso,
          lastMatched: false,
          lastFingerprint: result.fingerprint,
          // Clear empty-output trigger fingerprint on unmet so exit-code-only predicates re-fire on false->true.
          lastTriggeredFingerprint: prev?.lastTriggeredFingerprint === EMPTY_CONDITION_FINGERPRINT
            ? null
            : (prev?.lastTriggeredFingerprint ?? null),
          lastOutputPreview: result.outputPreview,
          lastError: null,
          unmetCount: (prev?.unmetCount ?? 0) + 1,
        };
        recordSkip(state.runs, {
          taskId: liveTask.id,
          scheduledFor,
          reason: 'condition-unmet',
          cwd: liveTask.cwd,
          newId: randomUUID,
          now: checkedAt,
        });
        return null;
      }

      const mode = liveTask.condition?.mode ?? task.condition?.mode ?? 'on_change';
      const unchanged = mode !== 'every_match'
        && prev?.lastTriggeredFingerprint !== null
        && prev?.lastTriggeredFingerprint !== undefined
        && result.fingerprint === prev.lastTriggeredFingerprint;
      if (unchanged) {
        liveTask.conditionState = {
          lastCheckedAt: checkedAtIso,
          lastMatched: true,
          lastFingerprint: result.fingerprint,
          lastTriggeredFingerprint: prev.lastTriggeredFingerprint,
          lastOutputPreview: result.outputPreview,
          lastError: null,
          unmetCount: 0,
        };
        recordSkip(state.runs, {
          taskId: liveTask.id,
          scheduledFor,
          reason: 'condition-unchanged',
          cwd: liveTask.cwd,
          newId: randomUUID,
          now: checkedAt,
        });
        return null;
      }

      const previousTriggeredFingerprint = prev?.lastTriggeredFingerprint ?? null;
      liveTask.conditionState = {
        lastCheckedAt: checkedAtIso,
        lastMatched: true,
        lastFingerprint: result.fingerprint,
        lastTriggeredFingerprint: result.fingerprint,
        lastOutputPreview: result.outputPreview,
        lastError: null,
        unmetCount: 0,
      };
      const row = newRow(liveTask, { id, trigger: 'schedule', scheduledFor, at: checkedAt });
      state.runs.push(row);
      // The scheduled run is starting now, so absorb any pending manual run_now for this task
      // (consistent with non-conditional tasks and independent of whether an intervening tick runs).
      state.requests = state.requests.filter((request) => request.taskId !== liveTask.id);
      return { liveTask: { ...liveTask }, row, previousTriggeredFingerprint, appliedFingerprint: result.fingerprint };
    });

    if (!ready) {
      log(discarded ? 'condition discarded' : result.error ? 'condition error' : 'condition skipped', {
        taskId: task.id,
        matched: result.matched,
        exitCode: result.exitCode,
        ...(result.error ? { error: result.error } : {}),
      });
      return;
    }

    const entry = inflight.get(id);
    if (entry) entry.kind = 'run';
    const { liveTask, row, previousTriggeredFingerprint, appliedFingerprint } = ready;
    const passOutput = liveTask.condition?.passOutput !== false && Boolean(result.output);
    log('run due', { runId: row.id, taskId: liveTask.id, trigger: row.trigger, scheduledFor: row.scheduledFor });
    let runThrew = false;
    try {
      if (liveTask.sendTo) {
        await executeMessageRun({
          task: liveTask,
          row,
          engine,
          update: update(row.id),
          log,
          env,
          ...(passOutput ? { conditionOutput: result.output, conditionTruncated: result.truncated } : {}),
        });
      } else {
        const taskToRun = passOutput
          ? { ...liveTask, prompt: appendConditionOutput(liveTask.prompt, result.output, { truncated: result.truncated }) }
          : liveTask;
        await executeRun({
          task: taskToRun,
          row,
          engine,
          update: update(row.id),
          log,
          signal: controller.signal,
          env,
          ...runOptions,
        });
      }
    } catch (error) {
      runThrew = true;
      throw error;
    } finally {
      if (!controller.signal.aborted) {
        await store.mutate((state) => {
          const persistedRow = state.runs.find((item) => item.id === row.id);
          const failed = runThrew || (persistedRow && persistedRow.status !== 'success' && persistedRow.status !== 'running');
          if (!failed) return;
          const currentTask = state.tasks.find((item) => item.id === liveTask.id);
          if (!currentTask || currentTask.condition?.command !== task.condition?.command
              || (currentTask.cwd ?? null) !== (task.cwd ?? null)) return;
          if (currentTask.conditionState?.lastTriggeredFingerprint !== appliedFingerprint) return;
          currentTask.conditionState.lastTriggeredFingerprint = previousTriggeredFingerprint;
        }).catch((error) => log('condition fingerprint rollback failed', { taskId: liveTask.id, error: String(error?.message ?? error) }));
      }
    }
  }

  async function tickOnce() {
    // Settle unwatched `running` rows before judging, so a row whose session ended while no one
    // watched it does not turn this tick's due time into an overlap skip. Bounded: a session
    // that is genuinely still going keeps its row running, and the task stays busy.
    await settleUnwatched();
    const at = now();
    const starts = [];
    const conditionChecks = [];
    const messages = [];
    await store.mutate((state) => {
      const busyRun = (taskId) => state.runs.some((run) => run.taskId === taskId && run.status === 'running')
        || [...inflight.values()].some((item) => item.taskId === taskId && item.kind !== 'condition');
      const busyCondition = (taskId) => [...inflight.values()].some((item) => item.taskId === taskId && item.kind === 'condition');
      const busy = (taskId) => busyRun(taskId) || busyCondition(taskId);
      for (const task of state.tasks) {
        // The condition owns this one-off until it settles; another tick must not consume it as an overlap.
        if (!task.enabled || (task.schedule.kind === 'once' && busyCondition(task.id))) continue;
        const verdict = judgeTask(task, { now: at, schedulerStartedAt: startedAt, running: busy(task.id) });
        for (const skip of verdict.skips) {
          recordSkip(state.runs, { taskId: task.id, scheduledFor: skip.scheduledFor, reason: skip.reason, cwd: task.cwd, newId: randomUUID, now: at });
        }
        // Commit the cursor and disable with the accepted result, not before starting the check.
        // A restart can then apply the usual grace period if the check never settled.
        const disableAfterCheck = verdict.disable && Boolean(verdict.fire && task.condition);
        if (!disableAfterCheck) task.evaluatedThrough = verdict.evaluatedThrough.toISOString();
        if (verdict.disable && !disableAfterCheck) task.enabled = false;
        if (verdict.fire) {
          if (task.condition) {
            conditionChecks.push({ id: randomUUID(), task: { ...task }, scheduledFor: verdict.fire, at, disableAfterCheck });
          } else {
            const row = newRow(task, { trigger: 'schedule', scheduledFor: verdict.fire, at });
            state.runs.push(row);
            starts.push({ task: { ...task }, row });
          }
        }
      }
      const checkingThisTick = new Set(conditionChecks.map(({ task }) => task.id));
      const deferred = [];
      for (const request of state.requests.splice(0)) {
        if (request.message) { messages.push(request); continue; }
        const task = state.tasks.find((item) => item.id === request.taskId);
        if (!task) continue;
        if ((checkingThisTick.has(task.id) || busyCondition(task.id)) && !busyRun(task.id)) {
          deferred.push(request);
          continue;
        }
        if (busyRun(task.id)) continue;
        const row = newRow(task, { trigger: 'manual', scheduledFor: null, rerunOf: request.fromRunId ?? null, at });
        state.runs.push(row);
        starts.push({ task: { ...task }, row });
      }
      if (deferred.length) state.requests.push(...deferred);
    });
    for (const { task, row } of starts) {
      log('run due', { runId: row.id, taskId: task.id, trigger: row.trigger, scheduledFor: row.scheduledFor });
      launch(task, row, task.sendTo
        ? () => executeMessageRun({ task, row, engine, update: update(row.id), log, env })
        : () => executeRun({ task, row, engine, update: update(row.id), log, signal: controller.signal, env, ...runOptions }));
    }
    for (const check of conditionChecks) {
      launch(check.task, { id: check.id, taskId: check.task.id }, () => executeConditionThenRun(check), {
        kind: 'condition',
        onFinally: () => {
          if (stopped) return;
          try {
            if (store.read().requests.some((request) => request.taskId === check.task.id)) void tick();
          } catch {}
        },
      });
    }
    for (const request of messages) {
      const { message } = request;
      const sent = deliverMessage({ to: message.to, text: message.text, messageId: `send:${request.id}`, engine, env })
        .then(({ target, status, detail }) => log('message sent', { requestId: request.id, to: target ?? message.to, status, ...(detail ? { detail } : {}) }));
      launch(null, { id: request.id, taskId: null }, () => sent);
    }
    writeHeartbeat(at);
  }

  /** Serialized: a wake during a tick runs one more tick after it. */
  function tick() {
    if (stopped) return Promise.resolve();
    if (ticking) { again = true; return ticking; }
    ticking = (async () => {
      do { again = false; await tickOnce().catch((error) => log('tick failed', { error: String(error?.message ?? error) })); }
      while (again && !stopped);
    })().finally(() => { ticking = undefined; });
    return ticking;
  }

  /**
   * Every tick, a `running` row nobody here is watching (left by a previous scheduler process,
   * or deferred because the engine was unreachable) is picked up again. Checking once at start
   * left such a row blocking its task — overlap skips, run-now refused — until a restart.
   */
  async function settleUnwatched() {
    if (stopped) return;
    const launched = [];
    for (const row of store.read().runs.filter((run) => run.status === 'running' && !inflight.has(run.id))) {
      log('reconciling run', { runId: row.id, sessionId: row.sessionId });
      launch(null, row, () => reconcileRun({ row, engine, update: update(row.id), log, signal: controller.signal,
        resumeGraceUntil: startedAt.getTime() + RESUME_GRACE_MS, now: () => now().getTime(), ...runOptions }));
      launched.push(inflight.get(row.id).promise);
    }
    if (!launched.length) return;
    let timer;
    await Promise.race([Promise.allSettled(launched), new Promise((resolve) => { timer = setTimeout(resolve, reconcileWaitMs); timer.unref?.(); })]);
    clearTimeout(timer);
  }

  return {
    startedAt,
    inflight,
    tick,
    async start() {
      mkdirSync(store.files.root, { recursive: true, mode: 0o700 });
      writeHeartbeat(startedAt);
      await tick();
      const loop = () => { timer = setTimeout(async () => { await tick(); if (!stopped) loop(); }, tickMs); };
      loop();
      let debounce;
      watcher = watch(store.files.root, (_event, name) => {
        if (name !== path.basename(store.files.state)) return;
        clearTimeout(debounce);
        debounce = setTimeout(() => { void tick(); }, 100);
      });
    },
    /** Stops ticking. Runs in flight are left to the engine; the next start reconciles them. */
    async stop() {
      stopped = true;
      clearTimeout(timer);
      watcher?.close();
      controller.abort();
      await ticking;
      await Promise.allSettled([...inflight.values()].map((item) => item.promise));
    },
  };
}
