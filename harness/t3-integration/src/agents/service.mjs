// The Agents panel's server half: `/rubato/agents/<action>` on the T3 server lands here
// (RubatoServiceRoute.ts). `transcript` reads a child's conversation from its session file, and
// for a working child the message it is writing now, which the file gets only when it ends.
// Only the immediate parent can speak for its child. Older leads also have thread-level controls.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { liveBridge } from '../bridge.mjs';
import { readChildTranscript, taskStateDir, TASK_ID, writingItems } from './transcript.mjs';
import { defaultAgentControlDir, postAgentControl, readAgentControlEndpoint } from './control-registry.mjs';
import { defaultAgySpeedStateDir } from '../agy-speed.mjs';
import { createSessionStateService, readAgyControlEndpoint } from '../session-state.mjs';

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

// What the task extension answers when it did not do it. Its reason is meant for a person.
const REFUSED = new Set(['invalid_arguments', 'not_found', 'unavailable', 'scope_denied', 'not_continuable', 'capacity_deferred', 'cold_context', 'incompatible_runner']);
const text = (value) => typeof value === 'string' ? value.trim() : '';

function controlRequest(action, input) {
  const taskId = input.taskId;
  if (typeof taskId !== 'string' || !TASK_ID.test(taskId)) throw fail(400, 'invalid', 'Unknown agent id');
  if (action === 'transcript') return { taskId, action: input.live === true ? 'liveMessage' : 'state' };
  if (action === 'stop') return { taskId, action };
  if (action === 'send') {
    const message = text(input.message);
    if (!message) throw fail(400, 'invalid', 'Write a message first.');
    return { taskId, action, message };
  }
  if (action === 'setModel') {
    const model = text(input.model);
    if (!model) throw fail(400, 'invalid', 'A model is required.');
    const effort = text(input.effort);
    return { taskId, action, model, ...(effort ? { effort } : {}) };
  }
  throw fail(404, 'unknown-action', `Unknown action: ${action}`);
}

function controlResult(request, outcome) {
  if (REFUSED.has(outcome?.kind)) throw fail(409, outcome.kind, outcome.reason ?? 'The agent did not take it.');
  const control = outcome?.state ? { control: outcome.state } : {};
  if (request.action !== 'setModel') return { outcome: outcome?.kind ?? 'done', ...control };
  return {
    outcome: outcome?.kind ?? 'updated', model: outcome?.model ?? request.model,
    ...(outcome?.effort !== undefined ? { effort: outcome.effort } : {}),
    ...(outcome?.pending ? { pending: true } : {}), ...control,
  };
}

async function contextUsageOf(usage, control, cwd, bridge, windows) {
  const usedTokens = usage?.usedTokens;
  if (!Number.isFinite(usedTokens) || usedTokens <= 0) return null;
  let contextWindow = usage.contextWindow;
  if (!(contextWindow > 0)) {
    const model = usage.model?.includes('/') ? usage.model
      : usage.provider && usage.model ? `${usage.provider}/${usage.model}` : control?.model;
    if (!model) return null;
    const key = JSON.stringify([cwd, model]);
    const cached = windows.get(key);
    if (cached?.expires > Date.now()) contextWindow = cached.value;
    else {
      try {
        contextWindow = await bridge()?.resolveUsageWindow?.({ usageModel: model, session: { model, cwd } }, []);
      } catch { contextWindow = undefined; }
      // A missing catalogue may be temporary. Don't retry it on every live poll.
      windows.set(key, { value: contextWindow, expires: Date.now() + (contextWindow > 0 ? 300_000 : 10_000) });
      if (windows.size > 256) windows.delete(windows.keys().next().value);
    }
  }
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return null;
  return { usedTokens, contextWindow, percent: Math.min(100, Math.round((usedTokens / contextWindow) * 1000) / 10) };
}

async function readTaskRecord(stateDir, taskId) {
  if (!stateDir) return null;
  try {
    const record = JSON.parse(await readFile(path.join(stateDir, 'tasks', `${taskId}.json`), 'utf8'));
    return record?.task_id && record.task_id !== taskId ? null : record;
  } catch { return null; }
}

function diskControl(record, controllable = false) {
  const resolved = record?.resolved_model;
  const model = text(record?.model) || text(resolved?.display);
  if (!model) return undefined;
  const effort = text(resolved?.reasoning) || text(resolved?.reasoning_effort) || text(resolved?.variant) || text(record.effort);
  const runner = record.runner === 'agy' || resolved?.provider === 'agy' || /^agy(?:\/|$)/.test(model) ? 'agy' : 'pi';
  return { model, ...(effort ? { effort } : {}), runner, status: text(record.status) || 'unknown', controllable, canSetModel: false };
}

function legacyParent(record, endpoint, threadId, bridge, agyStateDir) {
  if (!threadId || record?.parent_task_id || record?.depth > 1) return null;
  const parent = text(record?.parent_session_id) || text(endpoint?.parentSessionId);
  const root = text(record?.root_session_id);
  if (parent && root && parent !== root) return null;
  // A T3 thread id is not generally the Pi session id. Compare session ids when available.
  const live = bridge();
  const sessionId = live?.agentParentSessionId?.(threadId) || root || threadId;
  if (parent && parent !== sessionId) return null;
  if (live?.controlsAgents?.(threadId)) return { live };
  const agy = readAgyControlEndpoint(agyStateDir, threadId);
  return agy ? { agy } : { providerMissing: !live };
}

async function askParent(endpoint, request) {
  try {
    return await postAgentControl(endpoint, request);
  } catch (error) {
    // These mean the request did not reach a handler. Never replay a timed-out mutation.
    if (error.status === 401 || error.status === 404 || error.cause?.code === 'ECONNREFUSED') return null;
    throw error;
  }
}

export function createAgentsService({
  bridge = liveBridge,
  read = readChildTranscript,
  agyStateDir = defaultAgySpeedStateDir(),
  controlDir = defaultAgentControlDir(),
  resolveStateDir = taskStateDir,
} = {}) {
  const windows = new Map();
  const sessions = createSessionStateService({ bridge, agySpeedDir: agyStateDir });
  return {
    async handle(action, input) {
      const request = controlRequest(action, input);
      const { taskId } = request;
      const threadId = text(input.threadId);
      const cwd = input.cwd;
      if (!cwd && !threadId) throw fail(400, 'invalid', 'cwd or threadId is required.');
      if (cwd && (typeof cwd !== 'string' || !path.isAbsolute(cwd))) throw fail(400, 'invalid', 'cwd must be an absolute path');
      const stateDir = cwd ? await resolveStateDir(cwd) : null;
      // Ask for the writing after reading the file so a finished message cannot appear in both.
      const transcript = action === 'transcript' ? await read({ cwd, taskId, version: input.version, stateDir }) : null;
      const finishTranscript = async (control, message, controllable = Boolean(control?.controllable)) => {
        const { lastUsage, ...body } = transcript;
        const writing = writingItems(message);
        const [contextUsage, hierarchy] = await Promise.all([
          contextUsageOf(lastUsage, control, cwd, bridge, windows),
          sessions.hierarchy(threadId, { cwd, stateDir, currentTaskId: taskId }),
        ]);
        return { ...body, contextUsage, hierarchy, ...(writing.length ? { writing } : {}), controllable, ...(control ? { control } : {}) };
      };
      const endpoint = readAgentControlEndpoint(controlDir, stateDir, taskId, { cwd });
      if (endpoint) {
        const answer = await askParent(endpoint, request);
        if (answer) {
          if (!transcript) return controlResult(request, answer);
          if (answer.state) return finishTranscript(answer.state, input.live === true ? answer.message : null);
          const fallback = await readTaskRecord(stateDir, taskId);
          return finishTranscript(diskControl(fallback), null, false);
        }
      }

      const record = await readTaskRecord(stateDir, taskId);
      const { live, agy, providerMissing } = legacyParent(record, endpoint, threadId, bridge, agyStateDir) ?? {};
      if (!live && !agy) {
        if (transcript) return finishTranscript(diskControl(record));
        if (providerMissing) throw fail(503, 'unavailable', 'The Rubato provider is not running.');
        throw fail(409, 'unavailable', "This agent's parent session is not running.");
      }
      if (transcript) {
        let answer;
        try {
          if (live) answer = await live.taskControl?.(threadId, request);
          else if (input.live === true) answer = await postAgentControl(agy, { taskId }, '/agents/writing');
          else answer = await postAgentControl(agy, request, '/agents/control');
        } catch (error) {
          // Pre-registry engines may only support task_live_message or /agents/writing.
          if (agy && (error.status === 401 || error.status === 403 || error.cause?.code === 'ECONNREFUSED')) {
            return finishTranscript(diskControl(record));
          }
        }
        if (answer?.state) return finishTranscript(answer.state, input.live === true ? answer.message : null);
        if (REFUSED.has(answer?.kind)) return finishTranscript(diskControl(record));
        const message = input.live !== true ? null : live ? await live.childWriting?.(threadId, taskId) : answer?.message;
        return finishTranscript(diskControl(record, true), message, true);
      }
      if (agy) return controlResult(request, await postAgentControl(agy, request, '/agents/control'));
      if (action === 'setModel') {
        if (!live.taskControl) throw fail(409, 'unavailable', 'Model changes are not available for this agent.');
        return controlResult(request, await live.taskControl(threadId, request));
      }
      return controlResult(request, await live.controlAgent(threadId, taskId, action, request.message));
    },
  };
}

export async function handleAgentsRequest(service, request) {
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
    const status = Number.isInteger(error?.status) ? error.status : 500;
    return Response.json({ error: { code: error?.code ?? 'failed', message: String(error?.message ?? error) } }, { status });
  }
}

let shared;
/** The instance the T3 server uses. */
export function agentsService() {
  shared ??= createAgentsService();
  return shared;
}
