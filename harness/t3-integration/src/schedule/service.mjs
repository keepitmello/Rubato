// Settings > Scheduled Tasks, the server half. The T3 server loads this module
// from the Rubato checkout (next to bridge.mjs) and forwards one action per
// request. Tasks, runs and the schedule sentence all come from
// @rubato/schedule-core, the store the session tool, the CLI and the scheduler
// daemon share: this page reads and writes the same file they do, and never
// runs anything itself — "run now" leaves a request the daemon picks up.
//
// The route's `thread` action is not here: finding the T3 thread of a session
// needs the T3 server's own bindings (RubatoSchedule.ts answers it).
import { listCompanions, companionEnv } from '../../../companion/registry.mjs';
import { readState } from '../../../companion/companion.mjs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const coreFile = path.resolve(here, '..', '..', '..', '..', 'packages', 'schedule-core', 'src', 'index.mjs');
// Makes sure the scheduler runs: it registers the Rubato engine with launchd and starts it, and the
// engine runs the scheduler (harness/scheduler service.mjs). `rubato schedule install` calls the same function.
const launchdFile = path.resolve(here, '..', '..', '..', 'scheduler', 'src', 'launchd.mjs');

export function scheduleTargets(env) {
  const targets = [];
  try {
    for (const { id, title } of listCompanions(env)) {
      const scoped = companionEnv(id, env);
      const sessionId = readState(scoped)?.sessionId;
      targets.push({ sendTo: id === 'segno' ? 'companion' : `companion:${id}`, title, sessionId });
    }
  } catch { /* A broken registry must not hide unrelated tasks. */ }
  return targets;
}

export function targetTitle(sendTo, targets) {
  if (!sendTo) return null;
  return targets.find((entry) => entry.sendTo === sendTo || entry.sessionId === sendTo)?.title ?? null;
}

const clock = () => ({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, now: new Date().toISOString() });

export class ScheduleRequestError extends Error {
  constructor(status, code, message, field) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}
const bad = (message, field) => new ScheduleRequestError(400, 'invalid', message, field);

// The store's own codes, and what they mean for HTTP.
const STATUS = {
  invalid: 400,
  'schedule-unsupported': 400,
  'schedule-in-past': 400,
  'not-found': 404,
  'already-running': 409,
  'scheduler-offline': 409,
  busy: 503,
  corrupt: 500,
  'unsupported-platform': 501,
  'scheduler-start-failed': 500,
};

function need(value, name) {
  if (typeof value !== 'string' || value.length === 0) throw bad(`${name} is missing.`, name);
  return value;
}

/**
 * @param {{ core?: object, launchd?: object, env?: NodeJS.ProcessEnv }} [options]
 *   `core` stands in for @rubato/schedule-core and `launchd` for the scheduler's
 *   launchd module; `env.RUBATO_SCHEDULE_HOME` moves the store (tests).
 */
export function createScheduleService(options = {}) {
  const env = options.env ?? process.env;
  const home = env.HOME ?? homedir();
  let loaded;
  const core = () => (loaded ??= options.core
    ? Promise.resolve(options.core)
    : import(pathToFileURL(coreFile).href).catch((error) => {
      loaded = undefined;
      throw new ScheduleRequestError(500, 'schedule-unavailable', `The schedule store could not load: ${error.message}`);
    }));
  const launchd = () => (options.launchd ? Promise.resolve(options.launchd) : import(pathToFileURL(launchdFile).href));
  let store;
  const open = async () => (store ??= (await core()).createScheduleStore({ env }));

  // Task views arrive with the store's own summary and next-run label: the same
  // words the CLI and the session tool print.
  async function handle(action, input) {
    const store = await open();
    switch (action) {
      case 'list': {
        const list = await store.list();
        const targets = scheduleTargets(env);
        return { ...list, home, ...clock(), moveVersion: 1,
          targets: targets.map(({ sendTo, title }) => ({ sendTo, title })),
          tasks: list.tasks.map((task) => ({ ...task, targetTitle: targetTitle(task.sendTo, targets) })) };
      }
      case 'list-prompts': {
        const { listSessionPrompts, sessionPromptPlaces } = await import('../session-prompts.mjs');
        return { prompts: await listSessionPrompts(sessionPromptPlaces({ home })) };
      }
      case 'move-preview':
      case 'move-stage': {
        const { validateTaskFields } = await core();
        const fields = validateTaskFields(input.task);
        if (fields.sendTo && !scheduleTargets(env).some((target) =>
          target.sessionId && (target.sendTo === fields.sendTo || target.sessionId === fields.sendTo))) {
          throw bad('Select a conversation on the destination.', 'sendTo');
        }
        if (fields.systemPrompt?.id) {
          const { prompts } = await handle('list-prompts', {});
          if (!prompts.some((p) => p.id === fields.systemPrompt.id && !p.missing)) throw bad('Select a prompt on the destination.', 'systemPrompt');
        }
        if (action === 'move-stage') return store.stageMove(fields);
        return { ...store.preview(fields.schedule), ...clock() };
      }
      case 'move-release':
        return store.relinquish(need(input.taskId, 'taskId'), need(input.updatedAt, 'updatedAt'), input.enabled,
          need(input.destination, 'destination'), need(input.ticket, 'ticket'));
      case 'move-accept':
        return store.acceptMove(need(input.ticket, 'ticket'));
      case 'revision':
        return { revision: await store.revision() };
      case 'runs':
        return store.runs(need(input.taskId, 'taskId'), typeof input.limit === 'number' ? { limit: input.limit } : {});
      case 'create':
        if (!input.task || typeof input.task !== 'object') throw bad('task is missing.');
        return store.create(input.task);
      case 'update':
        if (!input.patch || typeof input.patch !== 'object') throw bad('patch is missing.');
        return store.update(need(input.taskId, 'taskId'), input.patch);
      case 'set-enabled':
        if (typeof input.enabled !== 'boolean') throw bad('enabled must be true or false.');
        return store.setEnabled(need(input.taskId, 'taskId'), input.enabled);
      case 'delete':
        return store.remove(need(input.taskId, 'taskId'));
      case 'run-now':
        return store.runNow(need(input.taskId, 'taskId'),
          typeof input.fromRunId === 'string' ? { fromRunId: input.fromRunId } : {});
      // The banner's button. Idempotent: an already running scheduler answers at once.
      case 'start-scheduler': {
        const { startScheduler } = await launchd();
        const started = await startScheduler({ env });
        return { scheduler: store.schedulerStatus(), installed: Boolean(started?.installed) };
      }
      case 'preview':
        if (!input.schedule || typeof input.schedule !== 'object') throw bad('schedule is missing.', 'schedule');
        return { ...store.preview(input.schedule), ...clock() };
      case 'test-condition': {
        const { evaluateCondition, validateCondition } = await core();
        let existingTask = null;
        if (typeof input.taskId === 'string' && input.taskId.trim()) {
          existingTask = await store.get(input.taskId.trim());
        }
        let condition;
        if (input.condition !== undefined && input.condition !== null) {
          condition = validateCondition(input.condition);
        } else if (existingTask) {
          if (!existingTask.condition) throw bad('This task has no condition.', 'condition');
          condition = existingTask.condition;
        } else {
          throw bad('Provide taskId or condition.', 'condition');
        }
        const cwd = typeof input.cwd === 'string' && input.cwd.trim()
          ? input.cwd.trim()
          : (existingTask?.cwd ?? home);
        const previousFingerprint = existingTask && existingTask.condition?.command === condition.command
          ? (existingTask.conditionState?.lastTriggeredFingerprint ?? null)
          : null;
        return evaluateCondition(condition, { cwd, env, previousFingerprint });
      }
      default:
        throw new ScheduleRequestError(404, 'unknown-action', `Unknown action: ${action}`);
    }
  }
  return { handle };
}

function errorOf(error) {
  if (error instanceof ScheduleRequestError)
    return { status: error.status, body: { code: error.code, message: error.message, ...(error.field ? { field: error.field } : {}) } };
  // ScheduleError from the store: a code it names, a user-facing message, maybe the field.
  if (error && typeof error === 'object' && typeof error.code === 'string' && error.code in STATUS)
    return {
      status: STATUS[error.code],
      body: {
        ...(typeof error.toJSON === 'function' ? error.toJSON() : { code: error.code, message: error.message }),
        ...(typeof error.detail === 'string' && error.detail ? { detail: error.detail } : {}),
      },
    };
  return { status: 500, body: { code: 'failed', message: error instanceof Error ? error.message : String(error) } };
}

export async function handleScheduleRequest(service, request) {
  if (request.method !== 'POST')
    return Response.json({ error: { code: 'method', message: 'Use POST.' } }, { status: 405 });
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input;
  try { input = await request.json(); } catch {
    return Response.json({ error: { code: 'bad-request', message: 'Request body must be JSON.' } }, { status: 400 });
  }
  try {
    return Response.json(await service.handle(action, input ?? {}));
  } catch (error) {
    const { status, body } = errorOf(error);
    return Response.json({ error: body }, { status });
  }
}

let shared;
/** The instance the T3 server uses. */
export function scheduleService() {
  shared ??= createScheduleService();
  return shared;
}
