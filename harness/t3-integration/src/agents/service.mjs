// The Agents panel's server half: `/rubato/agents/<action>` on the T3 server lands here
// (RubatoServiceRoute.ts). `transcript` reads a child's conversation from its session file, and
// for a working child the message it is writing now, which the file gets only when it ends;
// `stop` and `send` go to the thread's live session through the provider's bridge. This
// module imports bridge.mjs by its own path, the same module instance the provider runs.
import { liveBridge } from '../bridge.mjs';
import { readChildTranscript, TASK_ID, writingItems } from './transcript.mjs';
import { defaultAgySpeedStateDir } from '../agy-speed.mjs';
import { readAgyControlEndpoint } from '../session-state.mjs';

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

// What the task extension answers when it did not do it. Its reason is meant for a person.
const REFUSED = new Set(['invalid_arguments', 'not_found', 'unavailable', 'scope_denied', 'not_continuable', 'capacity_deferred', 'cold_context']);

async function postAgyControl(endpoint, pathname, body) {
  const response = await fetch(`${endpoint.url}${pathname}`, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization: endpoint.token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw fail(response.status === 404 ? 404 : 502, 'agy-control-failed', detail || `AGY control HTTP ${response.status}`);
  }
  return await response.json();
}

export function createAgentsService({
  bridge = liveBridge,
  read = readChildTranscript,
  agyStateDir = defaultAgySpeedStateDir(),
} = {}) {
  const threadOf = (input) => {
    if (typeof input.threadId !== 'string' || !input.threadId) throw fail(400, 'invalid', 'threadId is required');
    return input.threadId;
  };
  const taskOf = (input) => {
    if (typeof input.taskId !== 'string' || !TASK_ID.test(input.taskId)) throw fail(400, 'invalid', 'Unknown agent id');
    return input.taskId;
  };
  const control = async (input, action, message) => {
    const threadId = threadOf(input);
    const taskId = taskOf(input);
    const live = bridge();
    let outcome;
    if (live?.controlsAgents(threadId)) {
      outcome = await live.controlAgent(threadId, taskId, action, message);
    } else {
      const agyControl = readAgyControlEndpoint(agyStateDir, threadId);
      if (agyControl) {
        outcome = await postAgyControl(agyControl, '/agents/control', { taskId, action, ...(message === undefined ? {} : { message }) });
      } else {
        if (!live) throw fail(503, 'unavailable', 'The Rubato provider is not running.');
        outcome = await live.controlAgent(threadId, taskId, action, message);
      }
    }
    if (REFUSED.has(outcome?.kind)) throw fail(409, outcome.kind, outcome.reason ?? 'The agent did not take it.');
    return { outcome: outcome?.kind ?? 'done' };
  };
  return {
    async handle(action, input) {
      if (action === 'transcript') {
        const taskId = taskOf(input);
        const transcript = await read({ cwd: input.cwd, taskId, version: input.version });
        const threadId = typeof input.threadId === 'string' ? input.threadId : '';
        const live = threadId ? bridge() : undefined;
        const nativeControls = Boolean(threadId && live?.controlsAgents(threadId));
        const agyControl = !nativeControls && threadId ? readAgyControlEndpoint(agyStateDir, threadId) : null;
        // Asked after the file: a message that ends in between is already in the file, never in both.
        let writing = [];
        if (input.live === true) {
          if (nativeControls && live?.childWriting) {
            writing = writingItems(await live.childWriting(threadId, taskId));
          } else if (agyControl) {
            try {
              const answer = await postAgyControl(agyControl, '/agents/writing', { taskId });
              writing = writingItems(answer?.message && typeof answer.message === 'object' ? answer.message : null);
            } catch { /* best-effort live message */ }
          }
        }
        return { ...transcript, ...(writing.length ? { writing } : {}), controllable: nativeControls || Boolean(agyControl) };
      }
      if (action === 'stop') return control(input, 'stop');
      if (action === 'send') {
        const message = typeof input.message === 'string' ? input.message.trim() : '';
        if (!message) throw fail(400, 'invalid', 'Write a message first.');
        return control(input, 'send', message);
      }
      throw fail(404, 'unknown-action', `Unknown action: ${action}`);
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
