import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { steerToolImages } from '../pi-server/src/companion-agy.mjs';
import { readDescriptor } from '../pi-server/src/descriptor.mjs';
import { SessionClient } from '../pi-server/src/client.mjs';
import { ORDINARY_SESSION_LINK_METHODS } from '../pi-server/src/session-link.mjs';
import { validExternalOrigin } from '../pi-server/src/external-follow.mjs';
import { clearCompanionEnv } from '../companion/registry.mjs';
import { AGY_CONTEXT_WINDOW } from '../rubato-pi/src/context-budget.mjs';
import { stockPiSupportEnv } from '../rubato-pi/src/launch.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { RESEARCH_COMPLETION } from '../pi-runtime/features/media-tools/src/research/jobs.mjs';
import { backgroundKeys, createBackgroundGate, isBackgroundReport } from '../pi-runtime/features/terminal/src/background-wakes.mjs';
import { defaultAgySpeedStateDir } from './src/agy-speed.mjs';
import {
  SessionStateFold,
  readAgySessionStateRecord,
  removeAgyControlEndpoint,
  writeAgyControlEndpoint,
  writeAgySessionState,
} from './src/session-state.mjs';
import {
  createSessionMcpTools,
  listDirectSessionMcpTools,
  listSessionMcpTools,
  nativeReadAllowed,
} from '../pi-runtime/features/provider-execution/session-mcp.mjs';
import { hasToolHook } from '../pi-runtime/features/tool-policy/hooks.mjs';
import { slimToolDescription } from '../pi-runtime/features/parity-gaps/slim.mjs';
import {
  BROKEN_ENV_FACTORY_NAME,
  REPORT_BROKEN_ENV_TOOL,
  createBrokenEnvExtension,
  isUnattendedEnv,
} from '../pi-runtime/features/prompt-rules/broken-env.mjs';

const EXTENSION_RPC_CHANNEL = 'rubato.extension-rpc.event';
const AGY_SESSION_STATE_TOOLS = new Set([
  'Agent',
  'task',
  'team_create',
  'team_add_member',
  'team_replace_member',
  'team_delete',
  'AgentCancel',
]);
const AGY_BACKGROUND_ADMISSION_TOOLS = new Set([
  'Agent',
  'AgentSend',
  'task',
  'team_create',
  'team_add_member',
  'team_replace_member',
  'deep_research',
  'monitor',
  'eval',
]);
function isBackgroundAdmissionTool(name, args) {
  if (AGY_BACKGROUND_ADMISSION_TOOLS.has(name)) return true;
  return name === 'bash' && args?.run_in_background === true;
}
const TEAM_MEMBER_DIRECT_TOOLS = Object.freeze([
  'team_send',
  'team_task_create',
  'team_task_list',
  'team_task_get',
  'team_task_update',
  REPORT_BROKEN_ENV_TOOL,
]);
const MEMBER_SCOPED_ENV_KEYS = Object.freeze([
  'RUBATO_MEMBER_TOOLS_ONLY',
  'RUBATO_TASK_MEMBER',
  'SENPI_TASK_MEMBER',
  'RUBATO_TASK_MEMBER_TASK_ID',
  'RUBATO_TASK_TEAM_CONFIG',
  'SENPI_TASK_TEAM_CONFIG',
]);
const DETACHED_EVAL_MESSAGE_TYPE = 'senpi-codemode:detached-eval';

/**
 * Temporarily apply overrides to `process.env` ONLY for the synchronous invocation of `fn()`,
 * restoring every touched key in `finally` before returning to the event loop.
 * Used to isolate extensions whose registration reads `process.env` synchronously (such as
 * `rubato-member.js` with `RUBATO_MEMBER_TOOLS_ONLY=1`) so concurrent sessions inside a shared
 * daemon never observe another session's member/lead env.
 */
export function withScopedProcessEnvSync(overrides, fn) {
  const saved = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, Object.hasOwn(process.env, key) ? process.env[key] : undefined);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, prev] of saved) {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  }
}

const runtimeBundleCache = new Map();
async function loadAgyRuntimeBundle(root, agentDir) {
  const key = `${root}\0${agentDir}`;
  let pending = runtimeBundleCache.get(key);
  if (!pending) {
    pending = (async () => {
      const load = file => import(pathToFileURL(path.join(root, file)).href);
      const { prepareRubatoCandidate } = await load('rubato-features/rubato-components/candidate-main.mjs');
      const { createRubatoExtensionFactories } = await prepareRubatoCandidate(agentDir);
      const sdk = await load('node_modules/@earendil-works/pi-coding-agent/dist/index.js');
      const { emitSessionShutdownEvent } = await load('node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/runner.js');
      let memberPromise = null;
      const loadMemberExtension = () => memberPromise ??= load('rubato-features/rubato-components/extensions/rubato-member.js')
        .then(mod => (typeof mod?.default === 'function' ? mod.default : null))
        .catch(error => {
          memberPromise = null;
          throw error;
        });
      return { createRubatoExtensionFactories, sdk, emitSessionShutdownEvent, loadMemberExtension };
    })().catch(error => {
      runtimeBundleCache.delete(key);
      throw error;
    });
    runtimeBundleCache.set(key, pending);
  }
  return await pending;
}

export function isAgyTeamMemberEnv(env = process.env) {
  return Boolean(
    (typeof env?.RUBATO_TASK_MEMBER === 'string' && env.RUBATO_TASK_MEMBER.trim())
    || (typeof env?.SENPI_TASK_MEMBER === 'string' && env.SENPI_TASK_MEMBER.trim()),
  );
}

export function readAgyChildWakeConfig(env = process.env) {
  const wakeUrl = typeof env?.RUBATO_AGY_CHILD_WAKE_URL === 'string' ? env.RUBATO_AGY_CHILD_WAKE_URL.trim() : '';
  const token = typeof env?.RUBATO_AGY_CHILD_WAKE_TOKEN === 'string' ? env.RUBATO_AGY_CHILD_WAKE_TOKEN.trim() : '';
  const noteUrl = typeof env?.RUBATO_AGY_CHILD_NOTE_URL === 'string' ? env.RUBATO_AGY_CHILD_NOTE_URL.trim() : '';
  const awaitingUrl = typeof env?.RUBATO_AGY_CHILD_AWAITING_URL === 'string'
    ? env.RUBATO_AGY_CHILD_AWAITING_URL.trim()
    : '';
  if (!/^http:\/\/127\.0\.0\.1:\d+\/wake$/.test(wakeUrl) || !token) return null;
  return {
    wakeUrl,
    token,
    ...(/^http:\/\/127\.0\.0\.1:\d+\/note$/.test(noteUrl) ? { noteUrl } : {}),
    awaitingUrl: /^http:\/\/127\.0\.0\.1:\d+\/awaiting$/.test(awaitingUrl) ? awaitingUrl : null,
  };
}

const USER_CHILD_MESSAGE_TYPE = 'rubato.task.user-message';

async function postChildNote(url, token, content, threadId) {
  const text = typeof content === 'string' ? content : extractCustomMessageText(content);
  if (!text) return;
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization: token, 'content-type': 'application/json' },
    body: JSON.stringify({ text, customType: USER_CHILD_MESSAGE_TYPE, ...(threadId ? { threadId } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Child note HTTP ${response.status}`);
}

export function formatAgyChildWakePayload(message, { id = stableBackgroundNoticeId(message) } = {}) {
  const raw = extractCustomMessageText(message?.content);
  if (!raw) return null;
  const body = raw.length > MAX_BACKGROUND_NOTICE_CHARS
    ? `${raw.slice(0, MAX_BACKGROUND_NOTICE_CHARS)}\n[Notification truncated]`
    : raw;
  const text = /not a new user instruction/i.test(body)
    ? body
    : `${body}\n\nThis is a background tool notification, not a new user instruction.`;
  const customType = typeof message?.customType === 'string' && message.customType.trim()
    ? message.customType.trim()
    : 'rubato.background';
  return { id, customType, text };
}

async function invokeSessionRpc(session, method, payload) {
  const extensions = session?.extensionRunner?.extensions;
  if (!Array.isArray(extensions)) return undefined;
  for (const ext of extensions) {
    const handler = ext?.rpcHandlers?.get?.(method);
    if (typeof handler === 'function') {
      return await handler(payload);
    }
  }
  return undefined;
}

export async function collectSessionPendingWork(session, { detachedEvalIds } = {}) {
  const extensions = session?.extensionRunner?.extensions;
  const items = [];
  let active = 0;
  let undelivered = 0;
  // Live watches do not hold a turn open, but sleeping the thread would kill them.
  let watching = 0;
  // Live background bash sessions (including unbounded ones past the 30m one-shot cap) also die on sleep.
  let runningBackgrounds = 0;
  if (Array.isArray(extensions)) for (const ext of extensions) {
    const handlers = ext?.rpcHandlers;
    if (!handlers || typeof handlers.entries !== 'function') continue;
    const awaitedHandler = handlers.get('rubato.terminal.awaited-wakes');
    if (typeof awaitedHandler === 'function') {
      try {
        const res = await awaitedHandler(undefined);
        const list = Array.isArray(res?.items) ? res.items : [];
        for (const entry of list) {
          if (entry && typeof entry.id === 'string' && entry.id.trim()) {
            items.push({
              id: entry.id.trim(),
              description: typeof entry.description === 'string' && entry.description.trim()
                ? entry.description.trim()
                : entry.id.trim(),
            });
          }
        }
      } catch { /* best-effort */ }
    }
    for (const [method, handler] of handlers.entries()) {
      if (typeof method !== 'string' || !method.endsWith('.pending-work') || typeof handler !== 'function') continue;
      try {
        const res = await handler(undefined);
        if (typeof res?.active === 'number' && Number.isFinite(res.active) && res.active > 0) {
          active += Math.floor(res.active);
        }
        if (typeof res?.undelivered === 'number' && Number.isFinite(res.undelivered) && res.undelivered > 0) {
          undelivered += Math.floor(res.undelivered);
        }
        if (typeof res?.watching === 'number' && Number.isFinite(res.watching) && res.watching > 0) {
          watching += Math.floor(res.watching);
        }
        if (typeof res?.runningBackgrounds === 'number' && Number.isFinite(res.runningBackgrounds) && res.runningBackgrounds > 0) {
          runningBackgrounds += Math.floor(res.runningBackgrounds);
        }
      } catch { /* best-effort */ }
    }
  }
  if (detachedEvalIds && detachedEvalIds.size > 0) {
    for (const cellId of detachedEvalIds) {
      active += 1;
      items.push({ id: `eval:${cellId}`, description: `Detached eval cell ${cellId}` });
    }
  }
  return { items, active, undelivered, watching, runningBackgrounds };
}

function trackEvalDetachment(activeDetachedEvals, args, result) {
  const text = extractCustomMessageText(result?.content);
  const cells = Array.isArray(result?.details?.cells) ? result.details.cells : [];
  const cellStatus = cells[0]?.status;
  const matchDetach = /Eval cell (\S+) detached\b/.exec(text);
  if (cellStatus === 'detached' || matchDetach) {
    const id = typeof result?.details?.detachedCell?.cellId === 'string' && result.details.detachedCell.cellId.trim()
      ? result.details.detachedCell.cellId.trim()
      : matchDetach?.[1]?.trim();
    if (id) activeDetachedEvals.add(id);
    return;
  }
  if (args?.action === 'stop' || args?.action === 'peek') {
    const id = typeof args?.cell_id === 'string' ? args.cell_id.trim() : '';
    if (id && (cellStatus === 'completed' || cellStatus === 'failed' || cellStatus === 'aborted' || cellStatus === 'cancelled'
      || /\bis (?:completed|failed|cancelled|aborted)\b/.test(text))) {
      activeDetachedEvals.delete(id);
    }
  }
}

function clearDetachedEvalFromNotice(activeDetachedEvals, message) {
  if (message?.customType !== DETACHED_EVAL_MESSAGE_TYPE) return;
  const directId = typeof message?.details?.cellId === 'string' ? message.details.cellId.trim() : '';
  if (directId) {
    activeDetachedEvals.delete(directId);
    return;
  }
  const text = extractCustomMessageText(message?.content);
  const match = /\b(?:Eval cell|cell_id[:=\s]+|cell)\s+([A-Za-z0-9_.-]+)/i.exec(text);
  if (match?.[1] && activeDetachedEvals.has(match[1])) {
    activeDetachedEvals.delete(match[1]);
    return;
  }
  if (activeDetachedEvals.size === 1) activeDetachedEvals.clear();
}

async function readControlJson(req, maxBytes = 64 * 1024) {
  let body = '';
  for await (const chunk of req) {
    body += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (Buffer.byteLength(body, 'utf8') > maxBytes) throw new Error('payload_too_large');
  }
  return body.trim() ? JSON.parse(body) : {};
}

export async function handleAgyLeadControlRequest(session, req, res, { getPendingWork } = {}) {
  const pathname = typeof req.url === 'string' ? req.url.split('?')[0] : '';
  if (pathname === '/pending-work' && (req.method === 'GET' || req.method === 'POST')) {
    const work = getPendingWork ? await getPendingWork() : await collectSessionPendingWork(session);
    // `pending` keeps the thread awake (RubatoAgyIdle.ts); a live watch or background session dies if it sleeps.
    const watching = work.watching ?? 0;
    const runningBackgrounds = work.runningBackgrounds ?? 0;
    const pending = work.active > 0 || work.undelivered > 0 || work.items.length > 0 || watching > 0 || runningBackgrounds > 0;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ pending, active: work.active, undelivered: work.undelivered, watching, runningBackgrounds, items: work.items }));
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(403);
    res.end();
    return;
  }
  try {
    const payload = await readControlJson(req);
    if (pathname === '/agents/writing') {
      const taskId = typeof payload?.taskId === 'string' ? payload.taskId.trim() : '';
      const control = taskId ? await invokeSessionRpc(session, 'rubato.task.control', { taskId, action: 'liveMessage' }) : null;
      const legacy = !control && taskId ? await invokeSessionRpc(session, 'rubato.task.live-message', { task_id: taskId }) : null;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(control ?? { message: legacy?.message && typeof legacy.message === 'object' ? legacy.message : null }));
      return;
    }
    if (pathname === '/agents/control') {
      const taskId = typeof payload?.taskId === 'string' ? payload.taskId.trim() : '';
      const action = payload?.action;
      let outcome;
      if (action === 'stop') {
        outcome = await invokeSessionRpc(session, 'rubato.task.cancel', {
          task_id: taskId,
          reason: 'Stopped by the user from the Agents panel',
        });
      } else if (action === 'send') {
        const message = typeof payload?.message === 'string' ? payload.message : '';
        outcome = await invokeSessionRpc(session, 'rubato.task.send', { to: taskId, message });
      } else if (action === 'setModel' || action === 'state') {
        outcome = await invokeSessionRpc(session, 'rubato.task.control', payload);
        if (action === 'state' && !outcome) outcome = {}; // The old extension only supports send/stop.
      } else {
        res.writeHead(400);
        res.end('Unknown action');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(outcome ?? { kind: 'unavailable', reason: 'Task control is unavailable.' }));
      return;
    }
    res.writeHead(404);
    res.end();
  } catch (error) {
    res.writeHead(error?.message === 'payload_too_large' ? 413 : 500);
    res.end(String(error?.message ?? error));
  }
}

export async function createAgyLeadControlServer(session, { getPendingWork } = {}) {
  const token = `Bearer ${randomUUID()}${randomUUID()}`;
  const expected = Buffer.from(token);
  const server = createServer(async (req, res) => {
    const auth = req.headers.authorization ?? '';
    const candidate = Buffer.from(auth);
    if (
      req.headers.origin
      || candidate.length !== expected.length
      || !timingSafeEqual(candidate, expected)
    ) {
      res.writeHead(403);
      res.end();
      return;
    }
    await handleAgyLeadControlRequest(session, req, res, { getPendingWork });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not bind AGY lead control server');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    pid: process.pid,
    close() {
      server.close();
      server.closeAllConnections?.();
    },
  };
}

// This bridge session lives in memory, with no transcript, so tools that read or write a
// session's saved notes and history window can only refuse or return nothing. agy keeps
// its own conversation record.
export const isSessionRecordTool = name => /^notes_/.test(name) ||
  name === 'new_context' || name === 'get_context_remaining';

/**
 * Apply the canonical slim tool descriptions from parity-gaps/slim.mjs so AGY ACP exposes the
 * exact same fixed descriptions as native Pi (live allocation is injected on model-guide read).
 */
export function withSlimToolDescription(tool) {
  if (!tool || typeof tool.name !== 'string') return tool;
  const slimmed = slimToolDescription(tool.name, tool.description);
  return typeof slimmed === 'string' && slimmed !== tool.description
    ? { ...tool, description: slimmed }
    : tool;
}

/** Match Rubato's own direct lead tool surface for agy's always-loaded prefix. */
export const agyLeadAlwaysLoadTools = (session, env = process.env, { nativeRead = false } = {}) => {
  const names = listDirectSessionMcpTools(session)
    .filter(tool => !isSessionRecordTool(tool.name))
    .map(tool => (nativeRead && tool.name === 'read' ? 'media_plan' : tool.name));
  if (isUnattendedEnv(env) && !names.includes(REPORT_BROKEN_ENV_TOOL)) {
    const available = listSessionMcpTools(session).some(tool => tool.name === REPORT_BROKEN_ENV_TOOL);
    if (available) names.push(REPORT_BROKEN_ENV_TOOL);
  }
  return names;
};

/** Direct tool surface for AGY team members: workspace tools plus shared board and team_send. */
export const agyMemberAlwaysLoadTools = (session, { nativeRead = false } = {}) => {
  const names = new Set(agyLeadAlwaysLoadTools(session, process.env, { nativeRead }));
  const available = new Set(listSessionMcpTools(session, { nativeRead }).map(tool => tool.name));
  for (const name of TEAM_MEMBER_DIRECT_TOOLS) {
    if (available.has(name)) names.add(name);
  }
  return [...names];
};

const MAX_BACKGROUND_NOTICE_CHARS = 12_000;

export function extractCustomMessageText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map(part => (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

function inferNoticeOutcome(message) {
  const customType = typeof message?.customType === 'string' ? message.customType : '';
  if (customType === 'rubato.task.completion' && Array.isArray(message.details) && message.details.length > 0) {
    const statuses = message.details.map(item => item?.status);
    if (statuses.every(status => status === 'failed' || status === 'error' || status === 'lost')) return 'failed';
    if (statuses.every(status => status === 'cancelled' || status === 'interrupted')) return 'stopped';
    return 'completed';
  }
  if (customType === 'team-member-liveness') return 'failed';
  if (customType === RESEARCH_COMPLETION && message?.details?.stopped) return 'stopped';
  if (customType === RESEARCH_COMPLETION && message?.details?.ok === false) return 'failed';
  return 'completed';
}

function inferNoticeSummary(customType, outcome) {
  if (customType === 'rubato.task.completion') return `Background agent ${outcome}`;
  if (customType === RESEARCH_COMPLETION) return `Background research ${outcome}`;
  if (customType === 'senpi-terminal:notification') return 'Background terminal finished';
  if (customType === 'senpi-codemode:detached-eval') return 'Background eval finished';
  if (typeof customType === 'string' && /team/i.test(customType)) return 'Team update';
  return `Background task ${outcome}`;
}

export function formatAgyBackgroundNotice(message, origin, { id = `agy-bg:${randomUUID()}` } = {}) {
  const raw = extractCustomMessageText(message?.content);
  if (!raw || !validExternalOrigin(origin)) return null;
  const body = raw.length > MAX_BACKGROUND_NOTICE_CHARS
    ? `${raw.slice(0, MAX_BACKGROUND_NOTICE_CHARS)}\n[Notification truncated]`
    : raw;
  const text = /not a new user instruction/i.test(body)
    ? body
    : `${body}\n\nThis is a background tool notification, not a new user instruction.`;
  const outcome = inferNoticeOutcome(message);
  const summary = inferNoticeSummary(message?.customType, outcome);
  return { id, threadId: origin.threadId, runId: origin.runId, outcome, summary, text };
}

export const BACKGROUND_WAIT_TOOL_NAME = 'background_wait';
const MAX_MAILBOX_NOTICES = 50;
// Gemini.app abandons an MCP tool call after 20 seconds, so one wait stays under that.
const DEFAULT_BACKGROUND_WAIT_SECONDS = 15;
const MAX_BACKGROUND_WAIT_SECONDS = 18;
const AGENT_POLL_MS = 500;
const TERMINAL_AGENT_STATUSES = new Set(['completed', 'failed', 'error', 'lost', 'cancelled', 'interrupted']);

export const BACKGROUND_WAIT_TOOL_DEFINITION = {
  name: BACKGROUND_WAIT_TOOL_NAME,
  description: 'Wait for background work you started to finish and get its result. You do not receive completion '
    + 'notifications, so use this instead of polling with read, bash or session tools. '
    + 'For agents started with Agent, pass their ids (e.g. "st_...") in `agent_ids`: it returns each finished '
    + 'agent\'s final result text, even if this server was restarted since the Agent call. '
    + 'Without `agent_ids` it returns any other completion notices (browser_agent, deep_research, background bash or eval) '
    + 'that arrived while this server stayed running. '
    + `Each call waits at most \`timeout_seconds\` (default ${DEFAULT_BACKGROUND_WAIT_SECONDS}); `
    + 'if it reports work still running, call it again.',
  inputSchema: {
    type: 'object',
    properties: {
      agent_ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Agent ids returned by Agent (e.g. "st_01a232bc").',
      },
      timeout_seconds: {
        type: 'number',
        description: `Seconds to wait in this call (default ${DEFAULT_BACKGROUND_WAIT_SECONDS}, max ${MAX_BACKGROUND_WAIT_SECONDS}).`,
      },
    },
  },
};

// The runtime batches wakes into one `rubato-runtime:wake` message whose details are the
// original messages, so agent completions can sit one level down.
function taskCompletionDetails(message, depth = 0) {
  const details = Array.isArray(message?.details) ? message.details : [];
  if (message?.customType === 'rubato.task.completion') return details;
  if (depth > 2) return [];
  return details.flatMap(inner => (inner && typeof inner === 'object' && typeof inner.customType === 'string'
    ? taskCompletionDetails(inner, depth + 1)
    : []));
}

/** Text for a client that polls: the notice body plus each finished agent's result inline. */
export function formatMailboxNotice(message) {
  const raw = extractCustomMessageText(message?.content);
  const results = taskCompletionDetails(message)
    .filter(detail => typeof detail?.final_response === 'string' && detail.final_response.trim())
    .map(detail => [
      `--- Result of ${detail.agentId ?? 'agent'} ---`,
      detail.final_response.trim(),
      ...(detail.final_response_file ? [`(full text: ${detail.final_response_file})`] : []),
    ].join('\n'));
  const text = [raw, ...results].filter(Boolean).join('\n\n');
  if (!text) return null;
  return text.length > MAX_BACKGROUND_NOTICE_CHARS
    ? `${text.slice(0, MAX_BACKGROUND_NOTICE_CHARS)}\n[Notice truncated]`
    : text;
}

/** Holds background notices for a client without a push channel until it asks for them. */
export function createBackgroundMailbox({ limit = MAX_MAILBOX_NOTICES } = {}) {
  const notices = [];
  const waiters = new Set();
  return {
    push(text) {
      notices.push(text);
      if (notices.length > limit) notices.splice(0, notices.length - limit);
      for (const wake of waiters) wake();
    },
    async wait({ timeoutMs, signal } = {}) {
      if (!notices.length) {
        await new Promise(resolve => {
          const done = () => {
            clearTimeout(timer);
            waiters.delete(done);
            signal?.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, Math.max(0, timeoutMs ?? 0));
          waiters.add(done);
          signal?.addEventListener('abort', done, { once: true });
        });
      }
      return notices.splice(0, notices.length);
    },
  };
}

/** The task store's state dir for a workspace, matching the task package's own resolution. */
export function resolveTaskStateDir(workspace) {
  const next = path.join(workspace, '.rubato', 'task');
  const legacy = path.join(workspace, '.rubato', 'senpi-task');
  return existsSync(legacy) && !existsSync(next) ? legacy : next;
}

function readAgentRecord(taskStateDir, id) {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(id)) return { id, status: 'unknown', error: 'not an agent id' };
  try {
    const record = JSON.parse(readFileSync(path.join(taskStateDir, 'tasks', `${id}.json`), 'utf8'));
    return { id, status: String(record?.status ?? 'unknown'), record };
  } catch {
    return { id, status: 'unknown', error: 'no such agent in this workspace' };
  }
}

function formatAgentRecord({ id, status, record, error }) {
  if (error) return `--- ${id}: ${error} ---`;
  if (!TERMINAL_AGENT_STATUSES.has(status)) return `--- ${id}: still ${status} ---`;
  const body = String(record?.final_response ?? record?.error_message ?? '').trim();
  const text = body.length > MAX_BACKGROUND_NOTICE_CHARS
    ? `${body.slice(0, MAX_BACKGROUND_NOTICE_CHARS)}\n[Result truncated]`
    : body;
  return [`--- ${id}: ${status} ---`, text || '(no result text)'].join('\n');
}

/** Poll the on-disk task records until every listed agent is terminal or the time is up. */
export async function waitForAgents(taskStateDir, ids, { timeoutMs, signal, pollMs = AGENT_POLL_MS } = {}) {
  const deadline = Date.now() + Math.max(0, timeoutMs ?? 0);
  while (true) {
    const records = ids.map(id => readAgentRecord(taskStateDir, id));
    const settled = records.every(item => item.error || TERMINAL_AGENT_STATUSES.has(item.status));
    if (settled || signal?.aborted || Date.now() >= deadline) return records;
    await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
  }
}

// Tools that only look things up. A plain MCP client such as Gemini.app treats an unannotated
// tool as destructive and asks the user before every new one; these say they change nothing.
export const READ_ONLY_TOOL_NAMES = new Set([
  BACKGROUND_WAIT_TOOL_NAME, 'tool_search', 'rubato_guide', 'memory_search', 'memory_read', 'read', 'look_at', 'webfetch',
  'lsp_diagnostics', 'lsp_find_references', 'lsp_goto_definition', 'lsp_prepare_rename', 'lsp_symbols',
  'session_list', 'session_read', 'session_search', 'session_wait', 'bash_output',
  'team_task_get', 'team_task_list', 'device_list',
]);
const withReadOnlyHint = tool => (READ_ONLY_TOOL_NAMES.has(tool.name)
  ? { ...tool, annotations: { ...tool.annotations, readOnlyHint: true, destructiveHint: false } }
  : tool);

/**
 * Add `background_wait` to a session MCP tool set for clients that cannot receive notifications.
 * Agent results come from the task store on disk because Gemini.app starts a fresh server for
 * calls and stops it between turns; the in-memory mailbox only serves a server that stays up.
 */
export function withBackgroundWait(tools, mailbox, { taskStateDir } = {}) {
  return {
    ...tools,
    list: () => [...tools.list(), BACKGROUND_WAIT_TOOL_DEFINITION].map(withReadOnlyHint),
    async call(name, args = {}, options = {}) {
      if (name === 'Agent' || name === 'AgentSend') {
        // The runtime's reply promises a completion notification this client never gets.
        const result = await tools.call(name, args, options);
        const ids = [...new Set(result?.content?.flatMap(item => (item?.type === 'text'
          ? item.text.match(/\bst_[A-Za-z0-9]+\b/g) ?? []
          : [])) ?? [])];
        if (result?.isError || !ids.length) return result;
        return { ...result, content: [...result.content, { type: 'text',
          text: `To get the result, call ${BACKGROUND_WAIT_TOOL_NAME} with agent_ids ${JSON.stringify(ids)}.` }] };
      }
      if (name !== BACKGROUND_WAIT_TOOL_NAME) return await tools.call(name, args, options);
      const requested = Number(args?.timeout_seconds);
      const seconds = Number.isFinite(requested) && requested >= 0
        ? Math.min(requested, MAX_BACKGROUND_WAIT_SECONDS)
        : DEFAULT_BACKGROUND_WAIT_SECONDS;
      const ids = Array.isArray(args?.agent_ids)
        ? [...new Set(args.agent_ids.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))]
        : [];
      if (ids.length && taskStateDir) {
        const records = await waitForAgents(taskStateDir, ids, { timeoutMs: seconds * 1000, signal: options.signal });
        const running = records.some(item => !item.error && !TERMINAL_AGENT_STATUSES.has(item.status));
        const text = [
          ...records.map(formatAgentRecord),
          ...(running ? [`Some agents are still running; call ${BACKGROUND_WAIT_TOOL_NAME} again with their ids.`] : []),
        ].join('\n\n');
        return { content: [{ type: 'text', text }] };
      }
      const notices = await mailbox.wait({ timeoutMs: seconds * 1000, signal: options.signal });
      const text = notices.length
        ? notices.join('\n\n')
        : `Nothing finished in the last ${seconds}s. Background work is still running; call ${BACKGROUND_WAIT_TOOL_NAME} again.`;
      return { content: [{ type: 'text', text }] };
    },
  };
}

export function extractTeamMessageIds(message) {
  const ids = [];
  const seen = new Set();
  const push = value => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    ids.push(trimmed);
  };
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    push(node.messageId);
    if (Array.isArray(node.messageIds)) {
      for (const id of node.messageIds) push(id);
    }
    if (node.details && typeof node.details === 'object') {
      visit(node.details);
    }
  };
  visit(message?.details);
  return ids;
}

function extractResearchNoticeId(message) {
  if (message?.customType === RESEARCH_COMPLETION) {
    return typeof message.details?.id === 'string' && message.details.id.trim()
      ? message.details.id.trim()
      : null;
  }
  if (Array.isArray(message?.details)) {
    for (const entry of message.details) {
      if (entry?.customType === RESEARCH_COMPLETION && typeof entry?.details?.id === 'string' && entry.details.id.trim()) {
        return entry.details.id.trim();
      }
    }
  }
  return null;
}

function isResearchNotice(message) {
  if (message?.customType === RESEARCH_COMPLETION) return true;
  return Array.isArray(message?.details) && message.details.some(entry => entry?.customType === RESEARCH_COMPLETION);
}

export function extractBackgroundNoticeKeys(message) {
  const details = message?.details;
  if (!details || typeof details !== 'object') return [];
  if (Array.isArray(details.backgroundNoticeKeys)) {
    const keys = details.backgroundNoticeKeys
      .filter(item => typeof item === 'string' && item.trim())
      .map(item => item.trim());
    if (keys.length > 0) return [...new Set(keys)];
  }
  if (typeof details.backgroundNoticeKey === 'string' && details.backgroundNoticeKey.trim()) {
    return [details.backgroundNoticeKey.trim()];
  }
  return [];
}

export function stableBackgroundNoticeId(message, { sessionNonce } = {}) {
  if (isResearchNotice(message)) {
    return `agy-research:${extractResearchNoticeId(message) ?? randomUUID()}`;
  }
  const teamIds = extractTeamMessageIds(message);
  if (teamIds.length > 0) {
    return `agy-team:${[...teamIds].sort().join(',')}`;
  }
  const noticeKeys = extractBackgroundNoticeKeys(message);
  if (noticeKeys.length > 0) {
    const joined = [...noticeKeys].sort().join(',');
    return sessionNonce ? `agy-bg:${sessionNonce}:${joined}` : `agy-bg:${joined}`;
  }
  const taskItems = [];
  const collectTaskItems = (customType, details) => {
    if (customType === 'rubato.task.completion' && Array.isArray(details)) {
      for (const item of details) taskItems.push(item);
    }
  };
  collectTaskItems(message?.customType, message?.details);
  if (Array.isArray(message?.details)) {
    for (const entry of message.details) {
      collectTaskItems(entry?.customType, entry?.details);
    }
  }
  if (taskItems.length > 0) {
    const keys = taskItems
      .map(item => {
        const agentId = typeof item?.agentId === 'string' ? item.agentId.trim() : typeof item?.task_id === 'string' ? item.task_id.trim() : '';
        if (!agentId) return '';
        const epoch = Number.isInteger(item?.runEpoch) ? item.runEpoch : Number.isInteger(item?.run_epoch) ? item.run_epoch : null;
        return epoch !== null ? `${agentId}@${epoch}` : agentId;
      })
      .filter(Boolean)
      .sort();
    if (keys.length > 0) {
      const deterministic = keys.every(key => key.includes('@'));
      return deterministic ? `agy-task:${keys.join(',')}` : `agy-task:${keys.join(',')}:${randomUUID().slice(0, 8)}`;
    }
  }
  return `agy-bg:${randomUUID()}`;
}

/**
 * Route background tool wake messages from the model-less in-memory bridge session into the
 * active AGY app thread instead of trying to run an in-memory model turn.
 * With no AGY thread to route to, `onUnrouted` receives the message instead.
 */
export function installAgyBackgroundNotifier({
  session,
  childWake,
  env = process.env,
  getKnownThreadId = () => env.T3CODE_THREAD_ID?.trim(),
  getOrigin,
  getStartOrigin = getOrigin,
  notify,
  cancelNotice,
  onUnrouted,
  signal,
  onError = () => {},
  retryMs = 2_000,
  maxRetries = 60,
}) {
  const originalSendCustomMessage = typeof session.sendCustomMessage === 'function'
    ? session.sendCustomMessage.bind(session)
    : null;
  const sessionNonce = randomUUID().slice(0, 8);
  const MAX_TRACKED_KEYS = 512;
  const sentById = new Map();
  const idsByKey = new Map();
  // Preserve each durable queue id: T3 coalesces envelopes at dispatch, AFTER
  // individual cancellations. Joining their text here would make that impossible.
  const gate = createBackgroundGate({
    current: () => !signal?.aborted,
    deliver: batch => batch.map(({ message, live, origin }) => deliver(message, live, origin)),
    retract: key => { void retractSentKey(key); },
  });
  const allKeysConsumed = keys => keys.length > 0 && keys.every(gate.consumed);
  const unlinkNoticeId = (id, keys) => {
    sentById.delete(id);
    for (const key of keys) {
      const set = idsByKey.get(key);
      if (!set) continue;
      set.delete(id);
      if (set.size === 0) idsByKey.delete(key);
    }
  };
  const trackSentNotice = (entry) => {
    sentById.set(entry.id, entry);
    for (const key of entry.keys) {
      let set = idsByKey.get(key);
      if (!set) { set = new Set(); idsByKey.set(key, set); }
      set.add(entry.id);
    }
    if (sentById.size > MAX_TRACKED_KEYS) {
      const oldest = sentById.values().next().value;
      if (oldest) unlinkNoticeId(oldest.id, oldest.keys);
    }
  };
  const retractNoticeId = async (id) => {
    if (typeof cancelNotice !== 'function') return;
    const sent = sentById.get(id);
    if (!sent || !allKeysConsumed(sent.keys)) return;
    try {
      await cancelNotice({ id: sent.id, threadId: sent.threadId, runId: sent.runId });
      unlinkNoticeId(sent.id, sent.keys);
    } catch (error) {
      onError(error);
    }
  };
  const retractSentKey = async (key) => {
    if (typeof cancelNotice !== 'function') return;
    const ids = new Set(idsByKey.get(key) ?? []);
    for (const id of ids) {
      await retractNoticeId(id);
    }
  };
  const bus = session.resourceLoader?.eventBus;
  const capture = async () => {
    try { return await getStartOrigin(); }
    catch (error) { onError(error); return null; }
  };
  const unsubscribeStarted = bus?.on?.('rubato.background.started', payload => gate.started(payload?.key, capture));
  const unsubscribeConsumed = bus?.on?.('rubato.background.consumed', payload => gate.consume(payload?.key));
  // A model-less MCP session has no agent_end. Retire at the same user Stop
  // boundary as Pi, including for child and mailbox transports without T3.
  if (typeof session.abort === 'function') {
    const abort = session.abort.bind(session);
    session.abort = (source = 'user') => {
      if (source === 'user') gate.retire();
      return abort(source);
    };
  }
  if (signal) {
    const close = () => { gate.close(); unsubscribeStarted?.(); unsubscribeConsumed?.(); };
    if (signal.aborted) close();
    else signal.addEventListener('abort', close, { once: true });
  }
  session.sendCustomMessage = async (message, options) => {
    if (options?.triggerTurn === true) {
      return isBackgroundReport(message) ? gate.submit(message, options) : deliver(message, () => !signal?.aborted);
    }
    // The MCP session is not the parent's ACP conversation. Never fall back to a wake.
    if (!signal?.aborted && options?.triggerTurn === false && message?.customType === USER_CHILD_MESSAGE_TYPE) {
      if (childWake) {
        const url = childWake.noteUrl ?? childWake.wakeUrl.replace(/\/wake$/, '/note');
        await postChildNote(url, childWake.token, message.content).catch(onError);
      } else if (env.RUBATO_AGY_APPROVAL_URL && env.RUBATO_AGY_APPROVAL_TOKEN) {
        const url = env.RUBATO_AGY_APPROVAL_URL.replace(/\/form$/, '/note');
        await postChildNote(url, env.RUBATO_AGY_APPROVAL_TOKEN, message.content, getKnownThreadId()).catch(onError);
      }
    }
    if (originalSendCustomMessage) {
      return await originalSendCustomMessage(message, { ...options, triggerTurn: false });
    }
  };
  async function deliver(message, live, captured) {
      const noticeKeys = backgroundKeys(message);
      const isResearch = isResearchNotice(message);
      const hasTeamMessageId = extractTeamMessageIds(message).length > 0;
      const isDurable = isResearch || hasTeamMessageId;
      // Persist the transcript marker ONLY after durable delivery succeeds so lead-poller
      // and research recovery never ack an undelivered wake.
      const id = stableBackgroundNoticeId(message, { sessionNonce });
      let origin;
      let attempts = 0;
      while (!signal?.aborted) {
        if (!live()) return;
        try {
          // T3 checks this run under its thread lock, even after a new prompt.
          origin ??= await (captured ?? getOrigin());
          if (!live()) return;
          if (origin) {
            const notice = formatAgyBackgroundNotice(message, origin, { id });
            if (!notice) {
              if (isResearch) throw new Error('Invalid research completion notice');
              return;
            }
            await notify(notice, message);
            if (noticeKeys.length > 0) {
              trackSentNotice({ id, threadId: origin.threadId, runId: origin.runId, keys: noticeKeys });
              if (allKeysConsumed(noticeKeys)) await retractNoticeId(id);
            }
          } else if (onUnrouted) {
            await onUnrouted(message);
          } else if (isDurable) {
            // Keep retrying durable wakes (research + team mail) instead of returning without a
            // persistence marker, which would leave lead-poller stuck in awaiting_persistence.
            throw new Error(isResearch ? 'No destination for the research completion' : 'No active AGY origin for team notification');
          } else if (noticeKeys.length) {
            // No destination is not an acknowledgement. A producer retry must
            // be able to deliver this key once the thread becomes routable.
            return false;
          } else {
            try {
              session.sessionManager?.appendCustomMessageEntry?.(
                message?.customType ?? 'rubato.background',
                message?.content ?? [],
                message?.display ?? false,
                message?.details,
              );
            } catch { /* in-memory session record is best-effort */ }
            return;
          }
          if (!live()) return false;
          try {
            session.sessionManager?.appendCustomMessageEntry?.(
              message?.customType ?? 'rubato.background',
              message?.content ?? [],
              message?.display ?? false,
              message?.details,
            );
          } catch { /* in-memory session record is best-effort */ }
          return;
        } catch (error) {
          onError(error);
          attempts += 1;
          if (!isDurable && attempts >= maxRetries) throw error;
          const baseDelay = isResearch ? Math.max(retryMs, 5_000) : retryMs;
          const delayMs = isDurable
            ? Math.min(baseDelay * (2 ** Math.min(attempts - 1, 4)), 30_000)
            : retryMs;
          try { await sleep(delayMs, undefined, { signal }); }
          catch { return; } // Shutdown leaves disk wakes unannounced for recovery.
        }
      }
      return;
  }
}

function isReconnectableLinkError(error, client) {
  if (client && client.client && !client.client.connected) return true;
  const message = String(error?.message ?? error ?? '');
  if (/aborted|invalid|another (thread|workspace)|no such conversation|not available/i.test(message)) return false;
  return /disconnect|closed|econnrefused|enoent|epipe|econnreset|socket|not connected|serverid|unknown server|transport/i.test(message);
}

/**
 * Re-read `connection.json` when the Rubato engine restarts (new serverId / socket),
 * retrying one transport failure transparently without wedging a long-lived AGY session.
 */
export function createReconnectableLinkClient({
  descriptorPath,
  initialDescriptor,
  readDescriptorFn = readDescriptor,
  createClient = desc => new SessionClient(desc),
}) {
  let currentDescriptor = initialDescriptor ?? null;
  let client = null;
  async function ensure({ forceRefresh = false } = {}) {
    if (forceRefresh) {
      const prev = client;
      client = null;
      await prev?.close?.().catch(() => {});
      currentDescriptor = await readDescriptorFn(descriptorPath);
    }
    if (!client) {
      currentDescriptor ??= await readDescriptorFn(descriptorPath);
      client = createClient(currentDescriptor);
    }
    if (!client.client?.connected) {
      try {
        await client.connect();
      } catch (error) {
        if (forceRefresh) throw error;
        return await ensure({ forceRefresh: true });
      }
    }
    return client;
  }
  async function run(fn) {
    const activeClient = await ensure();
    try {
      return await fn(activeClient);
    } catch (error) {
      if (!isReconnectableLinkError(error, activeClient)) throw error;
      const refreshed = await ensure({ forceRefresh: true });
      return await fn(refreshed);
    }
  }
  async function close() {
    const prev = client;
    client = null;
    await prev?.close?.().catch(() => {});
  }
  return { ensure, run, close };
}

/**
 * Persist bridge-only state (todos, async research jobs) in a private directory outside
 * `sessions/` so resuming an AGY thread keeps its state without polluting Rubato's sidebar.
 */
export function openAgyBridgeSessionManager({ sdk, agentDir, workspace, threadId }) {
  if (!threadId) return sdk.SessionManager.inMemory(workspace);
  try {
    const bridgeDir = path.join(agentDir, 'agy-bridge-sessions');
    const safeId = threadId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'default';
    const bridgeFile = path.join(bridgeDir, `${safeId}.jsonl`);
    if (!existsSync(bridgeFile)) {
      mkdirSync(bridgeDir, { recursive: true, mode: 0o700 });
      const header = { type: 'session', version: 3, id: threadId, timestamp: new Date().toISOString(), cwd: workspace };
      writeFileSync(bridgeFile, `${JSON.stringify(header)}\n`, { mode: 0o600 });
    }
    return sdk.SessionManager.open(bridgeFile, bridgeDir, workspace);
  } catch {
    return sdk.SessionManager.inMemory(workspace);
  }
}

/**
 * Notify extensions when AGY advances to a new app run so loop-guard counters and
 * monitor wake budgets reset on turn boundaries without firing UserPromptSubmit hooks.
 */
export async function syncAgyTurnBoundary(session, previousRunId, nextRunId) {
  if (!nextRunId || nextRunId === previousRunId) return previousRunId;
  const runner = session?.extensionRunner;
  if (!runner || typeof runner.emit !== 'function') return nextRunId;
  if (previousRunId) {
    await runner.emit({
      type: 'turn_end',
      turnIndex: 0,
      message: { role: 'assistant', content: [], timestamp: Date.now() },
      toolResults: [],
    }).catch(() => {});
  }
  await runner.emit({ type: 'input', text: '', source: 'external-boundary' }).catch(() => {});
  await runner.emit({ type: 'agent_start' }).catch(() => {});
  return nextRunId;
}

/** The ACP bridge supplies the active app run. Tool arguments cannot choose the wake destination. */
export async function readAgyOrigin(env) {
  if (!env.RUBATO_AGY_APPROVAL_URL) return null;
  const response = await fetch(new URL('/origin', env.RUBATO_AGY_APPROVAL_URL), {
    headers: { authorization: env.RUBATO_AGY_APPROVAL_TOKEN ?? '' }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`No active AGY origin (${response.status}); work was not submitted`);
  const origin = await response.json();
  if (origin === null) return null;
  if (!validExternalOrigin(origin)) throw new Error('The AGY bridge returned an invalid background origin');
  return { threadId: origin.threadId, runId: origin.runId };
}

function persistedOriginFile(agentDir, threadId) {
  if (!agentDir || typeof threadId !== 'string' || !threadId.trim()) return null;
  const safeId = threadId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'default';
  return path.join(agentDir, 'agy-bridge-sessions', `${safeId}.origin.json`);
}

export function savePersistedAgyOrigin(agentDir, origin) {
  if (!validExternalOrigin(origin)) return false;
  const file = persistedOriginFile(agentDir, origin.threadId);
  if (!file) return false;
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ threadId: origin.threadId, runId: origin.runId }), { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

export function readPersistedAgyOrigin(agentDir, threadId) {
  const file = persistedOriginFile(agentDir, threadId);
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return validExternalOrigin(parsed) ? { threadId: parsed.threadId, runId: parsed.runId } : null;
  } catch {
    return null;
  }
}

/**
 * The environment the AGY tools hand to Agent and team children. The T3 server starts this
 * process without the agent dir, so it is carried explicitly: Rubato's provider extension reads
 * RUBATO_PI_CODING_AGENT_DIR, and stock Pi reads auth.json and models.json from PI_CODING_AGENT_DIR.
 */
export function normalizeAgyToolEnv(env, home, agentDir) {
  const member = isAgyTeamMemberEnv(env);
  const child = Boolean(readAgyChildWakeConfig(env));
  const explicitRole = typeof env?.RUBATO_PI_ROLE === 'string' && env.RUBATO_PI_ROLE.trim()
    ? env.RUBATO_PI_ROLE.trim()
    : null;
  const safeExplicitRole = (member || child) && explicitRole === 'lead' ? null : explicitRole;
  const role = safeExplicitRole ?? (member ? 'owner' : child ? 'agent' : 'lead');
  const base = {
    ...clearCompanionEnv(env),
    ...stockPiSupportEnv(),
    RUBATO_PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_DIR: agentDir,
    RUBATO_PI_ROLE: role,
    RUBATO_EXTERNAL_WAKE: '1',
    PI_OFFLINE: '1',
    ...(member ? { RUBATO_MEMBER_TOOLS_ONLY: '1' } : {}),
  };
  if (process.platform !== 'win32') {
    if (!base.TMPDIR || !existsSync(base.TMPDIR)) base.TMPDIR = '/tmp';
    const extraDirs = [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
    const current = (base.PATH ?? '').split(':').filter(Boolean);
    for (const dir of extraDirs) {
      if (!current.includes(dir)) current.push(dir);
    }
    base.PATH = current.join(':');
  }
  return base;
}

/** The official AGY MCP process owns one ordinary Rubato workspace session.
 * No model is run by this session. Tools resolve through its live registry and policies.
 */
export function createAgyToolUi(base, elicit, sessionSignal) {
  async function field(message, schema, opts) {
    const signal = opts?.signal ? AbortSignal.any([sessionSignal, opts.signal]) : sessionSignal;
    const answer = await elicit(message, { type: 'object', properties: { answer: schema }, required: ['answer'] }, signal);
    return answer?.action === 'accept' ? answer.content?.answer : undefined;
  }
  return {
    ...base,
    async select(title, options, opts) {
      if (!options?.length) return undefined;
      const answer = await field(title, { type: 'string', title: 'Choose an option', enum: options }, opts);
      return options.includes(answer) ? answer : undefined;
    },
    async confirm(title, message, opts) {
      return await field(`${title}\n\n${message}`, { type: 'boolean', title: 'Approve this request?', default: false }, opts) === true;
    },
    async input(title, placeholder, opts) {
      const answer = await field(title, { type: 'string', title: placeholder || 'Answer' }, opts);
      return typeof answer === 'string' ? answer : undefined;
    },
    async editor(title, prefill) {
      const answer = await field(title, { type: 'string', title: 'Answer', default: prefill ?? '' });
      return typeof answer === 'string' ? answer : undefined;
    },
  };
}

// AGY offloads large MCP results to a local file without showing the model the bytes.
// Use the same live ACP attachment channel as ordinary and companion sessions.
export async function deliverAgyChildMedia(result, childWake, signal) {
  let prompt;
  const delivered = steerToolImages('read', result, blocks => { prompt = blocks; return true; });
  if (!prompt) return result;
  const response = await fetch(new URL('/media', childWake.wakeUrl), {
    method: 'POST', headers: { authorization: childWake.token, 'content-type': 'application/json' },
    body: JSON.stringify(prompt), signal,
  });
  if (!response.ok) throw new Error(`Could not attach read result to the active AGY turn (${response.status})`);
  return delivered;
}

// Capture this connection's endpoints, never the shared daemon's process.env.
export function bindAgySkillReads(sessionManager, env, childWake = readAgyChildWakeConfig(env)) {
  const endpoint = childWake?.wakeUrl ?? env.RUBATO_AGY_APPROVAL_URL;
  const token = childWake?.token ?? env.RUBATO_AGY_APPROVAL_TOKEN;
  if (!endpoint) return;
  sessionManager[Symbol.for('rubato.agy.syncSkillReads')] = async () => {
    if (!token || !/^http:\/\/127\.0\.0\.1:\d+\/(?:wake|form)$/.test(endpoint)) return null;
    const response = await fetch(new URL('/skill-reads', endpoint), {
      headers: { authorization: token }, redirect: 'error', signal: AbortSignal.timeout(1500),
    });
    return response.ok ? response.json() : null;
  };
}

export async function openAgyNativeTools({ cwd = process.cwd(), env = process.env, elicit, registerControlEndpoint } = {}) {
  process.env.RUBATO_EXTERNAL_WAKE = '1';
  const isMember = isAgyTeamMemberEnv(env);
  const childWake = readAgyChildWakeConfig(env);
  const home = env.HOME || homedir();
  const agentDir = await realpath(env.RUBATO_PI_CODING_AGENT_DIR || path.join(home, '.rubato-pi', 'agent'));
  const descriptorPath = path.join(agentDir, 'server', 'connection.json');
  const descriptor = await readDescriptor(descriptorPath);
  if (!descriptor.runtimeRoot) throw new Error('The Rubato engine does not advertise its installed runtime');
  const root = await realpath(descriptor.runtimeRoot);
  const workspace = await realpath(env.RUBATO_AGY_WORKSPACE || cwd);
  const envThreadId = typeof env.T3CODE_THREAD_ID === 'string' && env.T3CODE_THREAD_ID.trim()
    ? env.T3CODE_THREAD_ID.trim()
    : null;
  const toolEnv = normalizeAgyToolEnv(env, home, agentDir);
  const { createRubatoExtensionFactories, sdk, emitSessionShutdownEvent, loadMemberExtension } =
    await loadAgyRuntimeBundle(root, agentDir);
  const settingsManager = sdk.SettingsManager.create(workspace, agentDir);
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: path.join(agentDir, 'auth.json'),
    modelsPath: path.join(agentDir, 'models.json') });
  let knownThreadId = envThreadId;
  let lastOrigin = null;
  let lastOriginFetchedAt = 0;
  let pendingOrigin = Promise.resolve(null);
  let inFlightOrigin = null;
  let activeRunId = null;
  const toolOrigin = new AsyncLocalStorage();
  let boundaryChain = Promise.resolve();
  let sessionRef = null;
  let leadControlServer = null;
  let publishedControlThreadId = null;
  const activeDetachedEvals = new Set();
  const agyStateDir = defaultAgySpeedStateDir(env);
  let sessionStateFold = null;
  let stateFlushTimer = null;
  const flushSessionState = () => {
    if (stateFlushTimer !== null) {
      clearTimeout(stateFlushTimer);
      stateFlushTimer = null;
    }
    if (sessionStateFold && knownThreadId) {
      writeAgySessionState(agyStateDir, knownThreadId, sessionStateFold);
    }
  };
  const scheduleSessionStateFlush = () => {
    if (!sessionStateFold || !knownThreadId) return;
    if (stateFlushTimer !== null) return;
    stateFlushTimer = setTimeout(flushSessionState, 50);
    stateFlushTimer.unref?.();
  };
  const ensureSessionStateFold = () => {
    if (isMember || !knownThreadId) return null;
    if (sessionStateFold && sessionStateFold.threadId === knownThreadId) return sessionStateFold;
    const persisted = readAgySessionStateRecord(agyStateDir, knownThreadId);
    sessionStateFold = persisted?.saved
      ? SessionStateFold.restore(persisted.saved, { threadId: knownThreadId, changed: scheduleSessionStateFlush })
      : new SessionStateFold({ threadId: knownThreadId, sessionId: knownThreadId, changed: scheduleSessionStateFlush });
    return sessionStateFold;
  };
  const feedSessionState = event => {
    const fold = ensureSessionStateFold();
    if (!fold) return;
    fold.feed(event);
    scheduleSessionStateFlush();
  };
  const link = createReconnectableLinkClient({ descriptorPath, initialDescriptor: descriptor });
  const noteOrigin = origin => {
    if (!origin) return;
    lastOrigin = origin;
    knownThreadId = origin.threadId;
    savePersistedAgyOrigin(agentDir, origin);
    ensureSessionStateFold();
    if (leadControlServer && knownThreadId && publishedControlThreadId !== knownThreadId) {
      if (publishedControlThreadId) {
        removeAgyControlEndpoint(agyStateDir, publishedControlThreadId, process.pid, leadControlServer.token);
      }
      writeAgyControlEndpoint(agyStateDir, knownThreadId, leadControlServer);
      publishedControlThreadId = knownThreadId;
    }
    if (origin.runId && origin.runId !== activeRunId) {
      const prev = activeRunId;
      activeRunId = origin.runId;
      boundaryChain = boundaryChain.then(() => syncAgyTurnBoundary(sessionRef, prev, origin.runId)).catch(() => {});
    }
  };
  const refreshLiveOrigin = ({ force = false } = {}) => {
    if (!env.RUBATO_AGY_APPROVAL_URL) return Promise.resolve(lastOrigin);
    if (!force && inFlightOrigin) return inFlightOrigin;
    if (!force && lastOrigin && Date.now() - lastOriginFetchedAt < 150) return Promise.resolve(lastOrigin);
    const request = readAgyOrigin(env)
      .then(origin => {
        lastOriginFetchedAt = Date.now();
        if (origin) {
          noteOrigin(origin);
          return origin;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => { if (inFlightOrigin === request) inFlightOrigin = null; });
    inFlightOrigin = request;
    pendingOrigin = request;
    return request;
  };
  const captureOrigin = (force = false) => {
    if (!env.RUBATO_AGY_APPROVAL_URL) return Promise.resolve(lastOrigin);
    const previous = lastOrigin;
    return refreshLiveOrigin({ force }).then(origin => origin ?? previous);
  };
  const requireLiveOrigin = async () => {
    if (isMember || childWake || !env.RUBATO_AGY_APPROVAL_URL) return lastOrigin;
    const origin = await refreshLiveOrigin({ force: true });
    if (!origin) {
      throw new Error('Cannot start background work because the current AGY turn origin is unavailable.');
    }
    return origin;
  };
  const getBackgroundOrigin = async () => {
    await pendingOrigin;
    const liveOrigin = await refreshLiveOrigin();
    if (liveOrigin) return liveOrigin;
    if (lastOrigin) return lastOrigin;
    return knownThreadId ? readPersistedAgyOrigin(agentDir, knownThreadId) : null;
  };
  const sessionLink = !isMember && descriptor.externalLeadTools === true
    ? Object.fromEntries(ORDINARY_SESSION_LINK_METHODS.map(name => [name, async (args = {}) => {
      const { signal, ...wireArgs } = args;
      signal?.throwIfAborted();
      const startsWork = name === 'create' || name === 'send' || (name === 'fork' && wireArgs.text !== undefined);
      const origin = startsWork
        ? await readAgyOrigin(env)
        : (!knownThreadId && env.RUBATO_AGY_APPROVAL_URL ? await readAgyOrigin(env).catch(() => null) : null);
      if (origin) noteOrigin(origin);
      return await link.run(client => client.externalLeadTool(workspace, name, wireArgs, 135000, origin, knownThreadId));
    }])) : undefined;
  const { extensionFactories } = createRubatoExtensionFactories({
    cwd: workspace, agentDir, settingsManager, modelRuntime, env: toolEnv, sessionLink, externalBridge: true,
  });
  // `externalBridge: true` skips prompt-rules extensions, so register the unattended
  // broken-environment report tool directly for AGY ACP parity (direct on teammates /
  // unattended runs, searchable via tool_search on interactive leads).
  extensionFactories.push({
    name: BROKEN_ENV_FACTORY_NAME,
    factory: createBrokenEnvExtension({ env: toolEnv }),
  });
  if (isMember) {
    const registerMember = await loadMemberExtension();
    if (typeof registerMember === 'function') {
      const memberScopedEnv = { RUBATO_MEMBER_TOOLS_ONLY: '1' };
      for (const key of MEMBER_SCOPED_ENV_KEYS) {
        if (key === 'RUBATO_MEMBER_TOOLS_ONLY') continue;
        memberScopedEnv[key] = typeof env[key] === 'string' ? env[key] : undefined;
      }
      // registerMemberExtension reads process.env synchronously before any await when
      // RUBATO_MEMBER_TOOLS_ONLY=1, so scoped synchronous env binding isolates concurrent
      // sessions inside a shared daemon without ever leaking member env across ticks.
      extensionFactories.push({
        name: 'rubato-member',
        factory: (pi) => withScopedProcessEnvSync(memberScopedEnv, () => registerMember(pi)),
      });
    }
  }
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd: workspace, agentDir, settingsManager, noExtensions: true, noSkills: true,
    noPromptTemplates: true, noContextFiles: true, noThemes: true, extensionFactories,
  });
  await resourceLoader.reload();
  const sessionManager = openAgyBridgeSessionManager({ sdk, agentDir, workspace, threadId: envThreadId });
  bindAgySkillReads(sessionManager, env, childWake);
  if (envThreadId && typeof sessionManager?.sessionId === 'string') {
    try { sessionManager.sessionId = envThreadId; } catch { /* read-only in some SDK versions */ }
  }
  // This tool-only session never streams. Bind its media capabilities to the external
  // consumer, not the user's default Pi model. Managed AGY leads only offer Gemini.
  const id = env.RUBATO_AGY_MODEL?.trim() || (env.RUBATO_AGY_APPROVAL_URL || isMember || childWake ? 'gemini' : null);
  const { session, extensionsResult } = await sdk.createAgentSession({
    model: id ? {
      provider: 'agy', api: 'rubato-ordinary-acp', id, name: id, input: ['text', 'image'],
      reasoning: true, contextWindow: AGY_CONTEXT_WINDOW, maxTokens: 65_536,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    } : undefined,
    cwd: workspace, agentDir, settingsManager, modelRuntime, resourceLoader,
    sessionManager,
  });
  sessionRef = session;
  const active = new AbortController();
  let awaitingRetryTimer = null;
  let awaitingChain = Promise.resolve();
  let lastAwaitingJson = '';
  let awaitingFailureCount = 0;
  const scheduleAwaitingRetry = () => {
    if (!childWake?.awaitingUrl || active.signal.aborted || awaitingRetryTimer !== null) return;
    const delay = Math.min(500 * (2 ** Math.min(awaitingFailureCount, 4)), 5_000);
    awaitingRetryTimer = setTimeout(() => {
      awaitingRetryTimer = null;
      void syncChildAwaiting();
    }, delay);
    awaitingRetryTimer.unref?.();
  };
  const syncChildAwaiting = () => {
    if (!childWake?.awaitingUrl || active.signal.aborted) return Promise.resolve();
    const step = async () => {
      if (active.signal.aborted) return;
      try {
        const pending = await collectSessionPendingWork(session, { detachedEvalIds: activeDetachedEvals });
        const serialized = JSON.stringify(pending);
        if (serialized === lastAwaitingJson) return;
        const response = await fetch(childWake.awaitingUrl, {
          method: 'POST',
          redirect: 'error',
          headers: { authorization: childWake.token, 'content-type': 'application/json' },
          body: serialized,
          signal: AbortSignal.any([active.signal, AbortSignal.timeout(3_000)]),
        });
        if (!response.ok) throw new Error(`Child awaiting HTTP ${response.status}`);
        lastAwaitingJson = serialized;
        awaitingFailureCount = 0;
      } catch {
        awaitingFailureCount += 1;
        scheduleAwaitingRetry();
      }
    };
    awaitingChain = awaitingChain.then(step, step);
    return awaitingChain;
  };
  const unsubscribeExtensionRpc = typeof session.resourceLoader?.eventBus?.on === 'function'
    ? session.resourceLoader.eventBus.on(EXTENSION_RPC_CHANNEL, ({ name, data } = {}) => {
      if (!isMember && (name === 'rubato.task.updated' || name === 'rubato.team.board.updated')) {
        feedSessionState({ type: 'extension_event', name, data });
      }
      if (childWake && typeof name === 'string' && (
        name === 'rubato.task.updated'
        || name.startsWith('rubato.terminal.')
        || name.startsWith('rubato.codemode.')
      )) {
        void syncChildAwaiting();
      }
    })
    : null;
  // Wrap session.executeTool BEFORE bindExtensions so both outer MCP tool calls and nested
  // tool calls inside `eval` share origin validation, SessionStateFold observation, and
  // child `/awaiting` synchronization without double-recording.
  if (typeof session.executeTool === 'function') {
    const rawExecuteTool = session.executeTool.bind(session);
    session.executeTool = async (name, args, options) => {
      // Even a foreground shell can detach later. Bind its origin to this
      // invocation, not to whichever run is current when the timer fires.
      const origin = isBackgroundAdmissionTool(name, args) ? await requireLiveOrigin() : captureOrigin(name === 'bash');
      const trackState = !isMember && AGY_SESSION_STATE_TOOLS.has(name);
      const toolCallId = trackState ? (options?.toolCallId || `agy-call-${randomUUID()}`) : null;
      if (trackState) {
        feedSessionState({ type: 'tool_execution_start', toolCallId, toolName: name, args });
      }
      try {
        const result = await toolOrigin.run(origin, () => rawExecuteTool(name, args, options));
        if (name === 'eval') trackEvalDetachment(activeDetachedEvals, args, result);
        if (trackState) {
          feedSessionState({
            type: 'tool_execution_end',
            toolCallId,
            toolName: name,
            args,
            result,
            isError: Boolean(result?.isError),
          });
          flushSessionState();
        }
        return result;
      } catch (error) {
        if (trackState) {
          feedSessionState({
            type: 'tool_execution_end',
            toolCallId,
            toolName: name,
            args,
            result: { content: [{ type: 'text', text: error?.message ?? String(error) }] },
            isError: true,
          });
          flushSessionState();
        }
        throw error;
      } finally {
        if (childWake) await syncChildAwaiting();
      }
    };
  }
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    active.abort();
    if (awaitingRetryTimer !== null) {
      clearTimeout(awaitingRetryTimer);
      awaitingRetryTimer = null;
    }
    if (publishedControlThreadId) {
      removeAgyControlEndpoint(agyStateDir, publishedControlThreadId, process.pid, leadControlServer?.token);
      publishedControlThreadId = null;
    }
    leadControlServer?.close();
    leadControlServer = null;
    const audioClips = sessionManager?.[Symbol.for('rubato.agy.audioClips')];
    if (audioClips instanceof Set) {
      delete sessionManager[Symbol.for('rubato.agy.audioClips')];
      for (const cleanup of audioClips) await cleanup().catch(() => {});
    }
    unsubscribeExtensionRpc?.();
    flushSessionState();
    try { await emitSessionShutdownEvent(session.extensionRunner, { type: 'session_shutdown', reason: 'unload' }); }
    finally { session.dispose(); await link.close(); }
  }
  try {
    const errors = extensionsResult.errors ?? [];
    if (errors.length) throw new Error(`Rubato tools did not load: ${errors.map(error => error.error ?? error.message).join('; ')}`);
    // Without AGY's approval channel there is no app thread to push wakes into (Gemini.app and
    // other plain MCP clients), so completions wait in a mailbox that `background_wait` drains.
    const mailbox = (isMember || childWake || env.RUBATO_AGY_APPROVAL_URL) ? null : createBackgroundMailbox();
    const getPendingWork = () => collectSessionPendingWork(session, { detachedEvalIds: activeDetachedEvals });
    installAgyBackgroundNotifier({
      session,
      childWake,
      env,
      getKnownThreadId: () => knownThreadId,
      signal: active.signal,
      getOrigin: childWake
        ? async () => ({ threadId: 'agy-child', runId: 'agy-child' })
        : getBackgroundOrigin,
      getStartOrigin: childWake ? undefined : () => toolOrigin.getStore() ?? getBackgroundOrigin(),
      notify: async (notice, message) => {
        clearDetachedEvalFromNotice(activeDetachedEvals, message);
        if (childWake) {
          const response = await fetch(childWake.wakeUrl, {
            method: 'POST',
            redirect: 'error',
            headers: { authorization: childWake.token, 'content-type': 'application/json' },
            body: JSON.stringify({
              id: notice.id,
              customType: typeof message?.customType === 'string' && message.customType.trim()
                ? message.customType.trim()
                : 'rubato.background',
              text: notice.text,
            }),
            signal: AbortSignal.timeout(10_000),
          });
          if (!response.ok) throw new Error(`Child wake HTTP ${response.status}`);
          await syncChildAwaiting();
          return;
        }
        await link.run(client => client.externalLeadNotify(workspace, notice));
      },
      cancelNotice: childWake ? undefined : async (notice) => {
        await link.run(client => client.externalLeadCancelNotice(workspace, notice));
      },
      onUnrouted: mailbox ? message => {
        clearDetachedEvalFromNotice(activeDetachedEvals, message);
        const text = formatMailboxNotice(message);
        if (text) mailbox.push(text);
      } : undefined,
      onError: error => process.stderr.write(`rubato-tools background notify: ${error?.message ?? error}\n`),
    });
    await session.bindExtensions({
      ...(elicit ? { uiContext: createAgyToolUi(session.extensionRunner.getUIContext(), elicit, active.signal) } : {}),
      onError: error => process.stderr.write(`rubato-tools: ${error.error ?? error.message}\n`),
    });
    if (!isMember && !childWake) {
      leadControlServer = registerControlEndpoint
        ? await Promise.resolve(registerControlEndpoint(session, { getPendingWork })).catch(() => null)
        : await createAgyLeadControlServer(session, { getPendingWork }).catch(() => null);
      if (leadControlServer && knownThreadId) {
        writeAgyControlEndpoint(agyStateDir, knownThreadId, leadControlServer);
        publishedControlThreadId = knownThreadId;
      }
    }
    const nativeRead = Boolean(id && nativeReadAllowed(session) && !await hasToolHook(agentDir, 'read'));
    if (nativeRead && sessionManager) {
      sessionManager[Symbol.for('rubato.agy.nativeRead')] = true;
      sessionManager[Symbol.for('rubato.agy.audioClips')] = new Set();
    }
    const tools = createSessionMcpTools({
      signal: active.signal,
      listTools: () => listSessionMcpTools(session, { nativeRead }).filter(tool => !isSessionRecordTool(tool.name)).map(tool => withSlimToolDescription(tool)),
      executeTool: async (name, args, options) => {
        let effectiveArgs = args;
        if (name === 'bash' && args && typeof args === 'object' && !Array.isArray(args) && args.wait_for_exit) {
          const { wait_for_exit: _ignored, ...rest } = args;
          effectiveArgs = rest;
        }
        const result = await session.executeTool(name, effectiveArgs, options);
        return childWake && name === 'read' && !result.isError
          ? deliverAgyChildMedia(result, childWake, options.signal) : result;
      },
      alwaysLoad: isMember
        ? agyMemberAlwaysLoadTools(session, { nativeRead })
        : agyLeadAlwaysLoadTools(session, toolEnv, { nativeRead }),
    });
    return {
      ...(mailbox ? withBackgroundWait(tools, mailbox, { taskStateDir: resolveTaskStateDir(workspace) }) : tools),
      getPendingWork,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
