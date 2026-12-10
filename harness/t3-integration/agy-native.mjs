// Rubato's rewind and fork on official agy, on agy's own conversation store.
//
// `agy acp` has no ACP method for either, but the language server every `agy acp` process runs
// (it logs "Language server listening on random port at N for HTTP") answers agy's own
// RevertToCascadeStep, ForkConversation and GetCascadeTrajectorySteps over connect-JSON, the
// calls agy's own `/rewind` uses. A cascade id is the ACP session id; RevertToCascadeStep keeps
// steps 0..stepIndex and ForkConversation copies steps 0..forkAtStepIndex.
//
// The GUI never holds a live agy to call: a rewind leaves a cut for the session here (`writeCut`),
// and the approval bridge (agy-acp-approval.mjs) lands it before that session next loads,
// resumes, forks or takes a prompt. Before agy's end of a reply reaches the GUI, the bridge writes
// which tool calls one model response made together (`batches`), so the GUI cuts after the same
// whole batch agy keeps.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const AGY_NATIVE_DIR_ENV = 'RUBATO_AGY_NATIVE_DIR';
const SERVICE = 'exa.language_server_pb.LanguageServerService';
const SESSION_ID = /^[0-9A-Za-z][0-9A-Za-z._-]{0,127}$/;

function sessionFile(dir, kind, sessionId) {
  if (!SESSION_ID.test(sessionId)) throw new Error(`Not an agy session id: ${sessionId}`);
  return path.join(dir, kind, `${sessionId}.json`);
}
function cutFolder(dir, sessionId) {
  if (!SESSION_ID.test(sessionId)) throw new Error(`Not an agy session id: ${sessionId}`);
  return path.join(dir, 'cuts', sessionId);
}
/**
 * A cut's file name: later writes from one process sort after earlier ones, even within one
 * millisecond (`sequence` counts this process's writes).
 */
export const cutFileName = (now, sequence, id) =>
  `${String(now).padStart(15, '0')}-${String(sequence).padStart(9, '0')}-${id}.json`;
let cutSequence = 0;

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

/**
 * A cut keeps the session up to one point: `{ throughTime }` keeps every step made by then (the end
 * of a turn that stays), `{ throughToolCallId, batchEnd }` keeps through the batch that tool call
 * is in, which must end at `batchEnd`, the call the GUI cut after. Each write is its own file in
 * the session's folder and the latest one counts, so landing one clears only the files it saw
 * and never a cut written meanwhile.
 */
export async function writeCut(dir, sessionId, keep) {
  if (typeof keep?.throughTime !== 'string' && typeof keep?.throughToolCallId !== 'string')
    throw new Error('A cut keeps through a time or a tool call.');
  const id = randomUUID();
  return writeJson(path.join(cutFolder(dir, sessionId), cutFileName(Date.now(), ++cutSequence, id)),
    { sessionId, keep, id, writtenAt: new Date().toISOString() });
}
/**
 * The session's latest cut and the cut files that stood when it was read; null when none waits.
 * A latest cut that cannot be read fails, rather than letting the session run on uncut.
 */
export async function readCut(dir, sessionId) {
  const folder = cutFolder(dir, sessionId);
  // Only a folder that is not there means no cut; any other failure to look must not read as none.
  const listed = await readdir(folder).catch((error) => {
    if (error?.code === 'ENOENT') return [];
    throw new Error(`The rewinds waiting for this conversation could not be read: ${error?.message ?? error}`);
  });
  const names = listed.filter((name) => name.endsWith('.json')).toSorted();
  if (!names.length) return null;
  let cut;
  try { cut = await readJson(path.join(folder, names.at(-1))); } catch {}
  if (!cut?.keep) throw new Error(`The rewind waiting for this conversation could not be read (${names.at(-1)}).`);
  return { ...cut, files: names };
}
/** Clears the files a landed cut was read with; a cut written since then stays. */
export async function clearCut(dir, sessionId, landed) {
  const folder = cutFolder(dir, sessionId);
  await Promise.all((landed?.files ?? []).map((name) => rm(path.join(folder, name), { force: true })));
  await rmdir(folder).catch(() => {});
}

export const writeBatches = async (dir, sessionId, batches) =>
  writeJson(sessionFile(dir, 'batches', sessionId), { sessionId, batches, writtenAt: new Date().toISOString() });
/** The last tool call in `toolCallId`'s batch, as the bridge last saw the session; undefined when unknown. */
export async function batchEnd(dir, sessionId, toolCallId) {
  const saved = await readJson(sessionFile(dir, 'batches', sessionId)).catch(() => null);
  const end = saved?.batches?.[toolCallId];
  return typeof end === 'string' ? end : undefined;
}

/** Where `agy` writes its logs for the given arguments: `--gemini-dir` and `--app-data-dir`, else its defaults. */
export function agyLogDirectory(args, home) {
  const flag = (name) => {
    const at = args.indexOf(name);
    if (at >= 0 && typeof args[at + 1] === 'string') return args[at + 1];
    const inline = args.find((arg) => arg.startsWith(`${name}=`));
    return inline?.slice(name.length + 1);
  };
  const geminiDir = flag('--gemini-dir') ?? path.join(home, '.gemini');
  // agy joins the app data folder beneath gemini-dir even when it is absolute.
  const appData = (flag('--app-data-dir') ?? 'antigravity-cli').replace(/^[/\\]+/, '');
  return path.join(geminiDir, appData, 'log');
}

export function languageServerPort(logText) {
  const match = /Language server listening on random port at (\d+) for HTTP\r?\n/.exec(logText);
  return match ? Number(match[1]) : undefined;
}

/** The HTTP port of the language server in agy process `pid`, once its log names one. */
export async function findLanguageServerPort(logDir, pid) {
  const names = await readdir(logDir).catch(() => []);
  const own = names.filter((name) => name.startsWith('acp-server-') && name.endsWith(`-${pid}.log`));
  for (const name of own) {
    const port = languageServerPort(await readFile(path.join(logDir, name), 'utf8').catch(() => ''));
    if (port) return port;
  }
  return undefined;
}

export function languageServerClient(port, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const call = async (method, body) => {
    const response = await fetchImpl(`http://127.0.0.1:${port}/${SERVICE}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`agy ${method} answered ${response.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  };
  return {
    steps: async (cascadeId) => (await call('GetCascadeTrajectorySteps', { cascadeId })).steps ?? [],
    revert: (cascadeId, stepIndex) => call('RevertToCascadeStep', { cascadeId, stepIndex }),
    pendingAgentMessages: async (cascadeId, { streamTimeoutMs = 2_000 } = {}) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), streamTimeoutMs);
      timer.unref?.();
      try {
        const payload = Buffer.from(JSON.stringify({ conversationId: cascadeId }), 'utf8');
        const envelope = Buffer.alloc(5 + payload.length);
        envelope.writeUInt8(0, 0);
        envelope.writeUInt32BE(payload.length, 1);
        payload.copy(envelope, 5);
        const response = await fetchImpl(`http://127.0.0.1:${port}/${SERVICE}/StreamAgentStateUpdates`, {
          method: 'POST',
          headers: { 'content-type': 'application/connect+json', 'connect-protocol-version': '1' },
          body: envelope,
          signal: controller.signal,
        });
        if (!response.ok || !response.body) return [];
        const reader = response.body.getReader();
        let buffer = Buffer.alloc(0);
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return [];
          buffer = Buffer.concat([buffer, Buffer.from(value)]);
          while (buffer.length >= 5) {
            const length = buffer.readUInt32BE(1);
            if (buffer.length < 5 + length) break;
            const flags = buffer.readUInt8(0);
            const chunk = buffer.subarray(5, 5 + length).toString('utf8');
            buffer = buffer.subarray(5 + length);
            if (flags !== 0) continue;
            let parsed;
            try { parsed = JSON.parse(chunk); } catch { continue; }
            const update = parsed?.update;
            if (update && (update.pendingAgentMessagesUpdate || update.status)) {
              controller.abort();
              return Array.isArray(update.pendingAgentMessagesUpdate?.pendingAgentMessages)
                ? update.pendingAgentMessagesUpdate.pendingAgentMessages
                : [];
            }
          }
        }
      } catch {
        return [];
      } finally {
        clearTimeout(timer);
      }
    },
    deleteAgentMessage: (recipient, messageId) => call('DeleteAgentMessage', { recipient, messageId }),
    fork: async (cascadeId, stepIndex) => {
      const answer = await call('ForkConversation', { sourceCascadeId: cascadeId, forkAtStepIndex: stepIndex });
      if (typeof answer.newCascadeId !== 'string') throw new Error('agy did not name the forked conversation.');
      return answer.newCascadeId;
    },
    compact: (cascadeId, cascadeConfig, keep = '') =>
      call('SendUserCascadeMessage', {
        cascadeId,
        items: [
          { item: { slashCommand: { info: { name: 'compact', type: 'SLASH_COMMAND_TYPE_SYSTEM' } } } },
          { text: typeof keep === 'string' && keep.trim() ? ` ${keep.trim()}` : '' },
        ],
        ...(cascadeConfig ? { cascadeConfig } : {}),
      }),
    cancel: (cascadeId) => call('CancelCascadeInvocation', { cascadeId }),
  };
}

const PLANNER = 'CORTEX_STEP_TYPE_PLANNER_RESPONSE';
const USER_INPUT = 'CORTEX_STEP_TYPE_USER_INPUT';
const CHECKPOINT = 'CORTEX_STEP_TYPE_CHECKPOINT';
const ERROR_MESSAGE = 'CORTEX_STEP_TYPE_ERROR_MESSAGE';
const STEP_DONE = 'CORTEX_STEP_STATUS_DONE';
const STEP_ERROR = 'CORTEX_STEP_STATUS_ERROR';
const STEP_CANCELED = new Set(['CORTEX_STEP_STATUS_CANCELED', 'CORTEX_STEP_STATUS_CANCELLED']);
const SERVER_RESTART_NOTICE_RE = /\[Notice\] All your (?:subagents and )?background tasks have been stopped due to server restart\b/i;
const COMPACT_COMMAND = Object.freeze({
  name: 'compact',
  description: 'Compact the conversation now (summarize history to free up the context window).',
});

/** True when a pending agy system message is its synthetic server-restart notice. */
export function isServerRestartNotice(message) {
  return message?.sender === 'system'
    && typeof message?.id === 'string'
    && message.id.length > 0
    && typeof message?.content === 'string'
    && SERVER_RESTART_NOTICE_RE.test(message.content);
}

/**
 * Removes agy's synthetic "stopped due to server restart" notices queued when a freshly opened
 * language server activates or reverts a cascade, so models do not falsely think Rubato subagents
 * or teams were killed.
 */
export async function clearServerRestartNotices(server, sessionId) {
  if (typeof server?.pendingAgentMessages !== 'function' || typeof server?.deleteAgentMessage !== 'function') return 0;
  let cleared = 0;
  try {
    const messages = await server.pendingAgentMessages(sessionId);
    for (const message of Array.isArray(messages) ? messages : []) {
      if (!isServerRestartNotice(message)) continue;
      await server.deleteAgentMessage(sessionId, message.id);
      cleared += 1;
    }
  } catch { /* best-effort: older agy versions or test stubs may not expose pending-message RPCs */ }
  return cleared;
}

const hasCompactCommand = (commands) =>
  Array.isArray(commands) && commands.some((command) => typeof command?.name === 'string' && command.name.trim().toLowerCase() === 'compact');

/** True when a `session/prompt` sends bare `/compact` with no attachments. */
export function isBareCompactPrompt(params) {
  const blocks = params?.prompt;
  return Array.isArray(blocks) && blocks.length === 1 && blocks[0]?.type === 'text' &&
    typeof blocks[0]?.text === 'string' && blocks[0].text.trim() === '/compact';
}

const lastUserConfig = (steps) => {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i]?.type === USER_INPUT && steps[i]?.userInput?.userConfig) return steps[i].userInput.userConfig;
  }
  return undefined;
};

const stepErrorMessage = (step) =>
  step?.errorMessage?.error?.userErrorMessage ||
  step?.errorMessage?.error?.shortError ||
  step?.metadata?.error?.userErrorMessage ||
  step?.metadata?.error?.shortError ||
  'Antigravity failed to compact the conversation.';

/**
 * Runs agy's own system `/compact` through its language server and waits for the checkpoint step.
 * Shared by ordinary threads (via `createAgyNative`) and companion AGY sessions.
 */
export async function compactConversationViaLanguageServer({
  server,
  sessionId,
  keep = '',
  signal,
  pollMs = 250,
  timeoutMs = 180_000,
}) {
  let wake;
  const onAbort = () => {
    wake?.();
    server?.cancel?.(sessionId)?.catch?.(() => {});
  };
  if (signal?.aborted) {
    onAbort();
    return { stopReason: 'cancelled' };
  }
  signal?.addEventListener('abort', onAbort, { once: true });
  const wait = (ms) => new Promise((resolve) => {
    const timer = setTimeout(() => { wake = undefined; resolve(); }, ms);
    wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
  });
  try {
    const before = await server.steps(sessionId);
    if (signal?.aborted) return { stopReason: 'cancelled' };
    if (!before.length) return { stopReason: 'end_turn' };
    const beforeCount = before.length;
    await server.compact(sessionId, lastUserConfig(before), keep);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (signal?.aborted) return { stopReason: 'cancelled' };
      const steps = await server.steps(sessionId);
      const tail = steps.slice(beforeCount);
      const checkpoint = tail.findLast((step) => step?.type === CHECKPOINT);
      if (checkpoint?.status === STEP_DONE) return { stopReason: 'end_turn' };
      if (checkpoint && STEP_CANCELED.has(checkpoint.status)) return { stopReason: 'cancelled' };
      if (checkpoint?.status === STEP_ERROR) throw new Error(stepErrorMessage(checkpoint));
      const errorStep = !checkpoint
        ? tail.findLast((step) => step?.type === ERROR_MESSAGE && step?.status === STEP_DONE)
        : undefined;
      if (errorStep) throw new Error(stepErrorMessage(errorStep));
      if (Date.now() > deadline) throw new Error('Timed out waiting for Antigravity compaction to finish.');
      await wait(pollMs);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
const toolCallOf = (step) => (step?.type !== PLANNER ? step?.metadata?.toolCall?.id : undefined);

/** Each tool call → the last tool call its model response made with it, by agy's own steps. */
export function toolBatches(steps) {
  const batches = {};
  let group = null;
  for (const step of steps) {
    if (step?.type === PLANNER) {
      const ids = (step.plannerResponse?.toolCalls ?? []).map((call) => call?.id).filter((id) => typeof id === 'string');
      group = ids.length ? { ids: new Set(ids), last: undefined } : null;
      continue;
    }
    const id = toolCallOf(step);
    if (id === undefined) continue;
    if (group?.ids.has(id)) {
      group.last = id;
      for (const member of group.ids) if (member in batches || member === id) batches[member] = id;
    } else batches[id] = id;
  }
  return batches;
}

/**
 * The last step a cut keeps, or `undefined` when it keeps everything. A time keeps the steps
 * agy made by then; a tool call keeps through the last tool step of its batch.
 */
export function keptThrough(steps, keep) {
  if (typeof keep?.throughTime === 'string') {
    const limit = Date.parse(keep.throughTime);
    if (!Number.isFinite(limit)) throw new Error(`Not a time: ${keep.throughTime}`);
    const first = steps.findIndex((step) => Date.parse(step?.metadata?.createdAt ?? '') > limit);
    if (first < 0) return undefined;
    if (first === 0) throw new Error('The cut keeps none of the conversation.');
    return first - 1;
  }
  const at = steps.findIndex((step) => toolCallOf(step) === keep?.throughToolCallId);
  if (at < 0) throw new Error(`agy has no step for tool call ${keep?.throughToolCallId}.`);
  const end = toolBatches(steps)[keep.throughToolCallId] ?? keep.throughToolCallId;
  if (typeof keep.batchEnd === 'string' && keep.batchEnd !== end)
    throw new Error(`agy's batch for ${keep.throughToolCallId} ends at ${end}, not at ${keep.batchEnd} where the thread was cut.`);
  let last = at;
  steps.forEach((step, index) => { if (toolCallOf(step) === end && index > last) last = index; });
  return last < steps.length - 1 ? last : undefined;
}

/**
 * Reverts `sessionId` to the end of the turn that finished by `throughTime`, as a turn rewind on a
 * Rubato session does. The first step dropped must be the next turn's user input, so a time that
 * falls inside a turn never cuts it in half. Answers whether anything was cut.
 */
export async function revertToTurnEnd(server, sessionId, throughTime) {
  const steps = await server.steps(sessionId);
  const last = keptThrough(steps, { throughTime });
  if (last === undefined) {
    await clearServerRestartNotices(server, sessionId);
    return false;
  }
  if (steps[last + 1]?.type !== USER_INPUT)
    throw new Error(`agy's step ${last + 1} after ${throughTime} does not start a turn.`);
  await server.revert(sessionId, last);
  await clearServerRestartNotices(server, sessionId);
  const kept = (await server.steps(sessionId)).length;
  if (kept !== last + 1) throw new Error(`agy kept ${kept} steps, not the ${last + 1} the rewind asked for.`);
  return true;
}

const SETTINGS = new Set(['session/set_model', 'session/set_mode', 'session/set_config_option']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The bridge's side of rewind and fork, between the ACP client (T3) and one `agy acp` child.
 * `fromClient` sees each client message before it reaches agy and answers what to send on
 * (the message, a replacement, or null when it was answered here); `fromAgent` sees each agy
 * message and answers what reaches the client (null drops it).
 *
 * - `initialize`: the answer advertises ACP `session/fork` and `_meta.rubato.nativeRewind`.
 * - A cut for a session lands before that session's next load, resume, prompt or fork: agy
 *   reverts it, and an open session is closed and resumed with the client's last model, mode
 *   and options, since a live session keeps the old conversation in memory.
 * - `session/fork` copies the source conversation (to `_meta.rubato.keepThroughTime`, else all
 *   of it) and resumes the copy under the client's request id.
 * - Before agy's usage report or prompt answer reaches the client, and when a session opens, the
 *   tool batches are saved for the GUI.
 * The bridge's own requests to agy, and the updates they cause, never reach the client.
 */
export function createAgyNative({ dir, logDir, pid, toAgent, toClient, prefix,
  languageServer = languageServerClient, languageServerWaitMs = 15_000,
  compactPollMs = 250, compactTimeoutMs = 180_000 }) {
  let sequence = 0, server;
  let rewindingActive = 0, rewindingUntil = 0;
  const ownRequests = new Map(), quiet = new Map(), clientRequests = new Map();
  const open = new Set(), sessionParams = new Map(), sessionSettings = new Map();
  const nativeCompact = new Set(), advertisedSessions = new Set(), activeCompactions = new Map();

  const languageServerReady = async () => {
    if (server) return server;
    const deadline = Date.now() + languageServerWaitMs;
    for (;;) {
      const port = await findLanguageServerPort(logDir, pid);
      if (port) return (server = languageServer(port));
      if (Date.now() > deadline) throw new Error('agy did not report its language server.');
      await sleep(100);
    }
  };
  const ask = (method, params) => new Promise((resolve, reject) => {
    const id = `${prefix}native-${++sequence}`;
    ownRequests.set(id, { resolve, reject, method });
    toAgent({ jsonrpc: '2.0', id, method, params });
  });
  const hush = async (sessionId, work) => {
    quiet.set(sessionId, (quiet.get(sessionId) ?? 0) + 1);
    try { return await work(); }
    finally {
      const left = quiet.get(sessionId) - 1;
      if (left) quiet.set(sessionId, left); else quiet.delete(sessionId);
    }
  };
  const resumeParams = (sessionId, fallback) => {
    const known = sessionParams.get(sessionId);
    return { sessionId, cwd: known?.cwd ?? fallback?.cwd ?? process.cwd(), mcpServers: known?.mcpServers ?? [],
      ...(known?.additionalDirectories ? { additionalDirectories: known.additionalDirectories } : {}) };
  };
  const replaySettings = async (sessionId) => {
    for (const setting of sessionSettings.get(sessionId)?.values() ?? []) await ask(setting.method, setting.params);
  };

  /** Lands the waiting cuts for `sessionId`, a newer one written meanwhile too; `request` is the client message they precede. */
  const landCut = (sessionId, request) => hush(sessionId, async () => {
    for (let cut = await readCut(dir, sessionId); cut; cut = await readCut(dir, sessionId)) {
      const wasOpen = open.has(sessionId);
      // The language server comes up with agy's first session; a closed one opens without replay.
      if (!wasOpen) await ask('session/resume', { ...resumeParams(sessionId, request?.params), mcpServers: [] });
      const steps = await (await languageServerReady()).steps(sessionId);
      const last = keptThrough(steps, cut.keep);
      if (last !== undefined) await server.revert(sessionId, last);
      await clearServerRestartNotices(server, sessionId);
      if (wasOpen) rewindingActive += 1;
      try {
        await ask('session/close', { sessionId });
        open.delete(sessionId);
        if (wasOpen) {
          await ask('session/resume', resumeParams(sessionId));
          open.add(sessionId);
          await replaySettings(sessionId);
        }
      } finally {
        if (wasOpen) {
          rewindingActive -= 1;
          rewindingUntil = Date.now() + 2_000;
        }
      }
      await clearCut(dir, sessionId, cut);
    }
  });

  const fork = async (wire) => {
    const { sessionId, cwd, mcpServers = [], _meta } = wire.params ?? {};
    await landCut(sessionId, wire);
    const forkedId = await hush(sessionId, async () => {
      const wasOpen = open.has(sessionId);
      if (!wasOpen) await ask('session/resume', { ...resumeParams(sessionId, wire.params), mcpServers: [] });
      try {
        const steps = await (await languageServerReady()).steps(sessionId);
        if (!steps.length) throw new Error('The conversation has nothing to fork.');
        const through = typeof _meta?.rubato?.keepThroughTime === 'string'
          ? keptThrough(steps, { throughTime: _meta.rubato.keepThroughTime }) : undefined;
        return await server.fork(sessionId, through ?? steps.length - 1);
      } finally {
        if (!wasOpen) await ask('session/close', { sessionId }).catch(() => {});
      }
    });
    const params = { sessionId: forkedId, cwd, mcpServers };
    clientRequests.set(wire.id, { method: 'session/resume', params });
    return { ...wire, method: 'session/resume', params };
  };

  /** Saves the session's batches as agy holds them now; never fails the stream it runs in. */
  const saveBatches = async (sessionId) => {
    if (typeof sessionId !== 'string') return;
    try {
      // An open session means agy has logged its port; look once rather than wait on the stream.
      if (!server) {
        const port = await findLanguageServerPort(logDir, pid);
        if (!port) return;
        server = languageServer(port);
      }
      await writeBatches(dir, sessionId, toolBatches(await server.steps(sessionId)));
    } catch {}
  };

  let closed = false;

  const fail = (wire, error, action = 'rewind or fork') => {
    toClient({ jsonrpc: '2.0', id: wire.id, error: { code: -32603,
      message: `Rubato could not ${action} the Antigravity conversation: ${error?.message ?? error}` } });
    return null;
  };

  /**
   * Custom `--agent` sessions omit `/compact` from agy's slash command handler and send it as chat.
   * Run agy's own system `/compact` through its language server and wait for the checkpoint step.
   */
  const startCompact = (wire, sessionId) => {
    let cancelled = false, wake;
    const wait = (ms) => new Promise((resolve) => {
      const timer = setTimeout(() => { wake = undefined; resolve(); }, ms);
      wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
    });
    const entry = {
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        wake?.();
        server?.cancel?.(sessionId)?.catch?.(() => {});
      },
      done: null,
    };
    entry.done = (async () => {
      try {
        const ls = await languageServerReady();
        const before = await ls.steps(sessionId);
        if (cancelled) {
          if (!closed) toClient({ jsonrpc: '2.0', id: wire.id, result: { stopReason: 'cancelled' } });
          return;
        }
        if (!before.length) {
          if (!closed) toClient({ jsonrpc: '2.0', id: wire.id, result: { stopReason: 'end_turn' } });
          return;
        }
        const beforeCount = before.length;
        await ls.compact(sessionId, lastUserConfig(before));
        const deadline = Date.now() + compactTimeoutMs;
        for (;;) {
          if (cancelled) {
            if (!closed) toClient({ jsonrpc: '2.0', id: wire.id, result: { stopReason: 'cancelled' } });
            return;
          }
          const steps = await ls.steps(sessionId);
          const tail = steps.slice(beforeCount);
          const checkpoint = tail.findLast((step) => step?.type === CHECKPOINT);
          if (checkpoint?.status === STEP_DONE) {
            await saveBatches(sessionId);
            if (!closed) toClient({ jsonrpc: '2.0', id: wire.id, result: { stopReason: 'end_turn' } });
            return;
          }
          if (checkpoint && STEP_CANCELED.has(checkpoint.status)) {
            if (!closed) toClient({ jsonrpc: '2.0', id: wire.id, result: { stopReason: 'cancelled' } });
            return;
          }
          if (checkpoint?.status === STEP_ERROR) throw new Error(stepErrorMessage(checkpoint));
          const errorStep = !checkpoint ? tail.findLast((step) => step?.type === ERROR_MESSAGE && step?.status === STEP_DONE) : undefined;
          if (errorStep) throw new Error(stepErrorMessage(errorStep));
          if (Date.now() > deadline) throw new Error('Timed out waiting for Antigravity compaction to finish.');
          await wait(compactPollMs);
        }
      } catch (error) {
        if (closed) return;
        if (cancelled) toClient({ jsonrpc: '2.0', id: wire.id, result: { stopReason: 'cancelled' } });
        else fail(wire, error, 'compact');
      } finally {
        if (activeCompactions.get(sessionId) === entry) activeCompactions.delete(sessionId);
      }
    })();
    activeCompactions.set(sessionId, entry);
  };

  return {
    async fromClient(wire) {
      const method = wire?.method;
      const sessionId = wire?.params?.sessionId;
      if (method === 'session/cancel' && typeof sessionId === 'string') {
        const running = activeCompactions.get(sessionId);
        if (running) {
          running.cancel();
          return null;
        }
      }
      if (!method || wire.id === undefined) return wire;
      if (typeof sessionId === 'string' && activeCompactions.has(sessionId)) {
        await activeCompactions.get(sessionId).done;
      }
      try {
        if (method === 'session/fork') return await fork(wire);
        if ((method === 'session/load' || method === 'session/resume' || method === 'session/prompt') &&
            typeof sessionId === 'string') await landCut(sessionId, wire);
      } catch (error) { return fail(wire, error); }
      if (method === 'session/prompt' && typeof sessionId === 'string' &&
          !nativeCompact.has(sessionId) && isBareCompactPrompt(wire.params)) {
        startCompact(wire, sessionId);
        return null;
      }
      if (['initialize', 'session/new', 'session/load', 'session/resume', 'session/prompt', 'session/close'].includes(method) ||
          SETTINGS.has(method))
        clientRequests.set(wire.id, { method, params: wire.params });
      return wire;
    },
    /** What reaches the client for one agy message; a reply's end waits until its batches are saved. */
    async fromAgent(wire) {
      if (wire?.id !== undefined && !wire.method && ownRequests.has(wire.id)) {
        const own = ownRequests.get(wire.id);
        ownRequests.delete(wire.id);
        if (wire.error) own.reject(new Error(`agy ${own.method}: ${wire.error.message ?? JSON.stringify(wire.error)}`));
        else own.resolve(wire.result);
        return null;
      }
      const sessionId = wire?.params?.sessionId;
      if (wire?.method === 'session/update' && typeof sessionId === 'string') {
        if (quiet.has(sessionId)) return null;
        const update = wire.params.update;
        if (update?.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) {
          advertisedSessions.add(sessionId);
          if (hasCompactCommand(update.availableCommands)) {
            nativeCompact.add(sessionId);
            return wire;
          }
          nativeCompact.delete(sessionId);
          return {
            ...wire,
            params: {
              ...wire.params,
              update: { ...update, availableCommands: [...update.availableCommands, COMPACT_COMMAND] },
            },
          };
        }
        // The GUI may end the turn on this update, so the batches it reads must already be there.
        if (update?.sessionUpdate === 'usage_update') await saveBatches(sessionId);
        return wire;
      }
      if (wire?.id === undefined || wire.method || !clientRequests.has(wire.id)) return wire;
      const { method, params } = clientRequests.get(wire.id);
      clientRequests.delete(wire.id);
      if (wire.error) return wire;
      if (SETTINGS.has(method) && typeof params?.sessionId === 'string') {
        // Only what agy took is restored after a cut; a value it refused stays refused.
        const key = method === 'session/set_config_option' ? `${method}:${params.configId}` : method;
        const settings = sessionSettings.get(params.sessionId) ?? new Map();
        settings.set(key, { method, params });
        sessionSettings.set(params.sessionId, settings);
        return wire;
      }
      if (method === 'initialize') {
        const capabilities = wire.result?.agentCapabilities ?? {};
        return { ...wire, result: { ...wire.result, agentCapabilities: { ...capabilities,
          sessionCapabilities: { ...capabilities.sessionCapabilities, fork: {} },
          _meta: { ...capabilities._meta, rubato: { ...capabilities._meta?.rubato, nativeRewind: true } } } } };
      }
      const opened = method === 'session/new' ? wire.result?.sessionId : params?.sessionId;
      if (method === 'session/close') {
        open.delete(params?.sessionId);
        nativeCompact.delete(params?.sessionId);
        advertisedSessions.delete(params?.sessionId);
        return wire;
      }
      if (method === 'session/prompt') { await saveBatches(params?.sessionId); return wire; }
      if (typeof opened === 'string') {
        open.add(opened);
        // agy sends available_commands_update a few ms after session/resume returns; advertise
        // compact ahead of the response so an immediate /compact after restart is not rejected.
        if (!advertisedSessions.has(opened)) {
          advertisedSessions.add(opened);
          toClient({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: opened,
              update: { sessionUpdate: 'available_commands_update', availableCommands: [COMPACT_COMMAND] },
            },
          });
        }
        // A session opened before the bridge kept batches gets them now; the GUI reads them later.
        languageServerReady().then(() => saveBatches(opened), () => {});
        sessionParams.set(opened, { cwd: params?.cwd, mcpServers: params?.mcpServers ?? [],
          ...(params?.additionalDirectories ? { additionalDirectories: params.additionalDirectories } : {}) });
      }
      return wire;
    },
    close() {
      closed = true;
      for (const running of activeCompactions.values()) running.cancel();
      activeCompactions.clear();
      for (const own of ownRequests.values()) own.reject(new Error('agy stopped.'));
      ownRequests.clear();
    },
    /** True while an open session is being closed and resumed in place to land a rewind. */
    isRewinding() {
      return rewindingActive > 0 || Date.now() < rewindingUntil;
    },
  };
}
