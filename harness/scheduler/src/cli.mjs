#!/usr/bin/env node
// `rubato schedule` — the small CLI. Registering and editing belong to the settings page and
// the session tool; this lists tasks, starts one now, shows a task's history and makes sure the
// scheduler runs (inside the profile engine, which launchd keeps). `send` is for scripts: one
// message into a conversation now (an alert, a finished job), delivered by the scheduler with no
// session started.
import { homedir } from 'node:os';
import path from 'node:path';
import { COMPANION_TARGET, createScheduleStore, findTask, formatNextRun, ScheduleError } from '../../../packages/schedule-core/src/index.mjs';
import { listSessionPrompts, sessionPromptPlaces } from '../../t3-integration/src/session-prompts.mjs';
import { engineLaunchAgentLoaded, startScheduler } from './launchd.mjs';
import { testTaskCondition } from './service.mjs';

const USAGE = `usage: rubato schedule [list] [--json]
       rubato schedule run <task>          start a task now (name, id or id prefix)
       rubato schedule test <task> [--json] test a task's pre-run condition without launching it
       rubato schedule runs <task> [--json] a task's recent runs
       rubato schedule send <to> <text…>   send a message now to "companion" (the default companion), "companion:<id>" or a conversation id
       rubato schedule status              is the scheduler running on this Mac
       rubato schedule install             make sure it runs: the Rubato engine, kept by launchd, runs it`;

const SKIP_LABEL = {
  sleep: 'Mac was asleep',
  'not-running': "didn't run (Mac off or scheduler not running)",
  overlap: 'previous run still going',
  'condition-unmet': 'condition not met',
  'condition-unchanged': 'condition unchanged',
};
const pad = (value) => String(value).padStart(2, '0');
const stamp = (iso) => { const at = new Date(iso); return `${at.getMonth() + 1}/${at.getDate()} ${pad(at.getHours())}:${pad(at.getMinutes())}`; };

export function describeRun(run) {
  if (!run) return 'never ran';
  const when = run.scheduledFor ? stamp(run.scheduledFor) : `manual ${stamp(run.startedAt ?? run.finishedAt)}`;
  if (run.status === 'skipped') {
    const span = run.skipCount > 1 ? ` ×${run.skipCount} · ${stamp(run.scheduledFor)}–${stamp(run.lastScheduledFor).split(' ')[1]}` : ` · ${when}`;
    return `skipped${span} (${SKIP_LABEL[run.reason] ?? run.reason})`;
  }
  if (run.status === 'failed') return `failed · ${when} (${run.reason}${run.detail ? `: ${run.detail}` : ''})`;
  return `${run.status} · ${when}`;
}

const targetLabel = (sendTo) => (sendTo === COMPANION_TARGET ? 'companion segno (the default)'
  : sendTo.startsWith(`${COMPANION_TARGET}:`) ? `companion ${sendTo.slice(COMPANION_TARGET.length + 1)}` : `conversation ${sendTo}`);

function describeSystemPrompt(systemPrompt, promptsById) {
  if (!systemPrompt) return null;
  if ('id' in systemPrompt) {
    const entry = promptsById.get(systemPrompt.id);
    if (entry) return `${entry.label} (${systemPrompt.id}${entry.missing ? ', missing' : ''})`;
    const raw = systemPrompt.id.startsWith('file:') ? systemPrompt.id.slice('file:'.length) : systemPrompt.id;
    const stem = path.basename(raw).replace(/\.(md|markdown|txt)$/i, '');
    return `${stem || systemPrompt.id} (${systemPrompt.id}, unregistered)`;
  }
  return `${systemPrompt.label ?? 'custom inline'} (${systemPrompt.text.length} chars)`;
}

export async function main(argv, { env = process.env, out = (text) => process.stdout.write(text), store = createScheduleStore({ env }) } = {}) {
  const args = argv.filter((arg) => arg !== '--json');
  const json = argv.includes('--json');
  const [command = 'list', target] = args;
  const print = (value, text) => out(json ? `${JSON.stringify(value, null, 2)}\n` : text);
  switch (command) {
    case 'list': {
      const listing = await store.list();
      const promptsById = new Map();
      if (listing.tasks.some((task) => !task.sendTo && task.systemPrompt && 'id' in task.systemPrompt)) {
        const home = env?.HOME ?? env?.USERPROFILE ?? homedir();
        const prompts = await listSessionPrompts(sessionPromptPlaces({ home }), { initialize: false }).catch(() => []);
        for (const entry of prompts) promptsById.set(entry.id, entry);
      }
      const lines = listing.tasks.map((task) => [
        `${task.enabled ? '●' : '○'} ${task.name}  [${task.id.slice(0, 8)}]`,
        `    ${task.summary} · ${task.enabled ? `next: ${task.nextRunLabel ?? '—'}` : 'off'} · ${task.sendTo ? 'message, no session' : task.model ?? 'default model'}`,
        `    ${task.sendTo ? `→ ${targetLabel(task.sendTo)}` : task.cwd}`,
        ...(!task.sendTo && task.systemPrompt ? [`    system prompt: ${describeSystemPrompt(task.systemPrompt, promptsById)}`] : []),
        ...(task.condition ? [`    condition: ${task.condition.summary ?? task.condition.command} (${task.condition.mode}${task.conditionState?.lastCheckedAt ? `, checked ${stamp(task.conditionState.lastCheckedAt)}: ${task.conditionState.lastError ? `error: ${task.conditionState.lastError}` : task.conditionState.lastMatched ? 'matched' : 'unmet'}` : ''})`] : []),
        `    last: ${task.running ? 'running now' : describeRun(task.lastRun)}`,
      ].join('\n'));
      const banner = listing.scheduler.running ? '' : '\nThe scheduler is not running on this Mac — tasks will not run. Start it: rubato schedule install\n';
      print(listing, `${lines.length ? lines.join('\n\n') : 'No scheduled tasks. Ask any Rubato session, or use Settings > Scheduled tasks in the app.'}\n${banner}`);
      return 0;
    }
    case 'test': {
      const { task, result } = await testTaskCondition(store, target, { env });
      const status = result.error ? `error (${result.error})` : result.matched
        ? (result.wouldTrigger ? 'matched (would run)' : 'matched (unchanged, would skip)')
        : `not met (exit ${result.exitCode})`;
      const lines = [
        `${task.name}: ${status} · ${result.durationMs}ms`,
        ...(result.output ? [`output:\n${result.output}`] : []),
        ...(!result.output && result.stderr ? [`stderr:\n${result.stderr}`] : []),
      ];
      print({ taskId: task.id, ...result }, `${lines.join('\n')}\n`);
      return 0;
    }
    case 'run': {
      const task = findTask((await store.list()).tasks, target);
      const result = await store.runNow(task.id);
      print({ taskId: task.id, ...result }, task.sendTo ? `Sending "${task.name}" to ${targetLabel(task.sendTo)}.\n`
        : `Started "${task.name}". It appears as a new session in ${task.cwd}.\n`);
      return 0;
    }
    case 'runs': {
      const task = findTask((await store.list()).tasks, target);
      const { runs } = await store.runs(task.id, { limit: 20 });
      print({ taskId: task.id, runs }, `${task.name}\n${runs.map((run) => `  ${describeRun(run)}${run.sessionId ? `  session ${run.sessionId}` : ''}`).join('\n') || '  no runs yet'}\n`);
      return 0;
    }
    case 'send': {
      const text = args.slice(2).join(' ');
      const result = await store.send({ to: target, text });
      print(result, `Queued for ${targetLabel(target.trim())}; the scheduler delivers it in a moment.\n`);
      return 0;
    }
    case 'status': {
      const status = store.schedulerStatus();
      const loaded = await engineLaunchAgentLoaded({ env }).catch(() => false);
      print({ ...status, launchAgent: loaded, root: store.files.root },
        `${status.running ? `running in the engine (pid ${status.pid}, last check ${status.lastTickAt ? formatNextRun(new Date(status.lastTickAt), new Date()) : '—'})` : 'not running'}`
        + ` · engine launchd job ${loaded ? 'registered' : 'not registered'} · ${store.files.root}\n`);
      return 0;
    }
    case 'install': {
      const result = await startScheduler({ env });
      print(result, result.installed ? `The Rubato engine is registered with launchd and runs the scheduler (pid ${result.pid}); both come back after login.\n`
        : `The scheduler is running in the Rubato engine (pid ${result.pid}).\n`);
      return 0;
    }
    case '-h': case '--help': case 'help':
      out(`${USAGE}\n`);
      return 0;
    default:
      process.stderr.write(`${USAGE}\n`);
      return 2;
  }
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) {
    process.stderr.write(`rubato schedule: ${error instanceof ScheduleError ? error.message : error?.stack ?? error}\n`);
    process.exitCode = 1;
  }
}
