import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { SCHEDULED_ACCOUNT_ERROR, scheduledAgy } from '../../pi-server/src/scheduled-agy.mjs';
import { launchProductModel, productCatalogAliases } from '../../../packages/model-core/src/product-model-catalog.mjs';
import { COMPANION_TARGET, appendConditionOutput, evaluateCondition } from '../../../packages/schedule-core/src/index.mjs';
import { readState as readCompanionState } from '../../companion/companion.mjs';
import { companionEnv } from '../../companion/registry.mjs';
import { resolveSessionPrompt, sessionPromptPlaces } from '../../t3-integration/src/session-prompts.mjs';

export { evaluateCondition };

// One run = one ordinary session in the profile engine, created, prompted and watched to the
// end of its first turn. The engine keeps the conversation (JSONL) and T3 projects it into a
// thread like any other; this side only records the outcome on the run row.
// A message task's run starts no session: it hands its text to a conversation that already
// exists (a companion, or one by id) and records whether the conversation took it.
//
// A failure before the session exists leaves `sessionId` null (nothing to open); after it, the
// id stays so the page can still open the thread.

const pad = (value) => String(value).padStart(2, '0');
export function runTitle(taskName, at) {
  return `⏰ ${taskName} · ${at.getMonth() + 1}/${at.getDate()} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** What a message task's conversation reads: which task it is, then the task's text. */
export function messageText(taskName, text) {
  return `Scheduled message "${taskName}":\n${text}`;
}

/**
 * The conversation a message goes to now. `companion` (`companion:<id>`) is whichever conversation
 * is that companion's when the time comes (harness/companion state.json, written by its control tower), so a new conversation for
 * the companion does not leave the task pointing at the old one.
 */
export function resolveTarget(sendTo, { env = process.env } = {}) {
  if (sendTo !== COMPANION_TARGET && !sendTo?.startsWith('companion:')) return sendTo;
  const scoped = sendTo.startsWith('companion:') ? companionEnv(sendTo.slice('companion:'.length), env) : env;
  const sessionId = readCompanionState(scoped)?.sessionId;
  if (typeof sessionId !== 'string' || !sessionId) throw new Error(`${scoped.RUBATO_COMPANION_TITLE || 'The companion'} has no conversation yet (turn the companion on in Settings › Companion).`);
  return sessionId;
}

/**
 * Sends one message into a conversation that already exists, as a wake from Rubato's clock: no
 * session is started and no model is called here; the conversation answers in its own turn. The
 * message id comes from the run, so delivering it again never reaches the conversation twice.
 */
export async function deliverMessage({ to, text, messageId, engine, env }) {
  let target;
  try { target = resolveTarget(to, { env }); }
  catch (error) { return { target: null, ...failure('no-target', message(error)) }; }
  try { await engine.wake({ to: target, what: 'schedule', text, messageId }); }
  catch (error) { return { target, ...failure('delivery-failed', message(error)) }; }
  return { target, status: 'success', reason: null, detail: null };
}

/** A message task's run: the row names the conversation it reached and how the delivery went. */
export async function executeMessageRun({ task, row, engine, update, log = () => {}, env, conditionOutput = null, conditionTruncated = false }) {
  const baseText = messageText(task.name, task.prompt);
  const text = conditionOutput
    ? appendConditionOutput(baseText, conditionOutput, { maxTotalChars: 7600, truncated: conditionTruncated })
    : baseText;
  const { target, ...verdict } = await deliverMessage({ to: task.sendTo, text,
    messageId: `schedule:${row.id}`, engine, env });
  log('message sent', { runId: row.id, taskId: task.id, to: target, status: verdict.status, ...(verdict.detail ? { detail: verdict.detail } : {}) });
  return update({ ...verdict, sessionId: target, finishedAt: new Date().toISOString() });
}

const message = (error) => String(error?.message ?? error ?? 'Unknown error').split('\n')[0].slice(0, 500);
const failure = (reason, detail) => ({ status: 'failed', reason, detail: detail ?? null });
const modelOf = (state) => (state?.model?.provider && state?.model?.id ? `${state.model.provider}/${state.model.id}` : null);
const listOf = (value) => (Array.isArray(value) ? value : Array.isArray(value?.messages) ? value.messages : []);

/** Outcome of a finished first turn from its messages: the last assistant reply decides. */
export function verdictFromMessages(messages, { noReply = 'turn-error' } = {}) {
  const reply = listOf(messages).findLast((item) => item?.role === 'assistant');
  if (!reply) return failure(noReply, noReply === 'interrupted' ? 'The run stopped before the session replied.' : 'The session ended without a reply.');
  if (reply.stopReason === 'error') return failure('turn-error', reply.errorMessage ?? 'The model returned an error.');
  if (reply.stopReason === 'aborted') return failure('aborted', reply.errorMessage ?? 'The turn was stopped.');
  // The last reply handed over to tools whose answers never came back: the turn did not finish.
  if (reply.stopReason === 'toolUse') return failure('interrupted', 'The run stopped mid-turn, before the session finished its reply.');
  return { status: 'success', reason: null, detail: null };
}

async function configure(client, task) {
  if (task.model) {
    const candidates = [...new Set([launchProductModel(task.model), ...productCatalogAliases(task.model)])];
    // Say which model is missing before asking for it, rather than relaying the engine's
    // selection error. "Available" means signed in too.
    const { models } = await client.command({ type: 'get_available_models' }) ?? {};
    let chosen = candidates[0];
    if (Array.isArray(models)) {
      const found = candidates.find((candidate) => {
        const split = candidate.indexOf('/');
        const provider = candidate.slice(0, split);
        const modelId = candidate.slice(split + 1);
        return models.some((model) => model?.provider === provider && model?.id === modelId);
      });
      if (!found) {
        throw new Error(`Model ${task.model} is not available (unknown model, or its provider is not signed in).`);
      }
      chosen = found;
    }
    const split = chosen.indexOf('/');
    const provider = chosen.slice(0, split);
    const modelId = chosen.slice(split + 1);
    try { await client.command({ type: 'set_model', provider, modelId }); }
    catch (error) { throw new Error(`Could not select ${task.model}: ${message(error)}`); }
  }
  if (task.thinking) {
    const { levels } = await client.command({ type: 'get_available_thinking_levels' }) ?? {};
    if (Array.isArray(levels) && !levels.includes(task.thinking)) {
      throw new Error(`Thinking level "${task.thinking}" is not available for this model (${levels.join(', ')}).`);
    }
    await client.command({ type: 'set_thinking_level', level: task.thinking });
  }
}

/**
 * Waits for the turn a prompt started to settle. The prompt's reply arrives after preflight,
 * before the agent loop is necessarily streaming, so state alone could read "idle" too early:
 * the settle event (or, for a prompt handled without a turn, a quiet grace) decides.
 */
export async function waitForTurn(client, { startedSequence = 0, quietMs = 5000, pollMs = 1000, signal } = {}) {
  let seen = startedSequence;
  let started = false;
  let settled = false;
  let wake = () => {};
  const unsubscribe = await client.subscribeSession((state) => {
    for (const item of state?.events ?? []) {
      if (item.sequence <= seen) continue;
      seen = item.sequence;
      if (item.event?.type === 'agent_start') started = true;
      if (item.event?.type === 'agent_settled') settled = true;
    }
    wake();
  });
  const since = Date.now();
  try {
    for (;;) {
      if (signal?.aborted) throw new Error('Scheduler stopped while waiting');
      const state = await client.command({ type: 'get_state' });
      const idle = !state?.isStreaming && !state?.isCompacting && !(Number(state?.pendingMessageCount) > 0);
      if (idle && (settled || (!started && Date.now() - since >= quietMs))) return state;
      if (!idle) settled = false; // an auto-retry or compaction continued the run
      await new Promise((resolve) => { const timer = setTimeout(resolve, pollMs); wake = () => { clearTimeout(timer); resolve(); }; });
    }
  } finally { await unsubscribe().catch(() => {}); }
}

/**
 * Starts and watches one run. `update(patch)` persists fields onto the run row and must not
 * throw when the task was deleted meanwhile. Always resolves; the verdict is on the row.
 */
export async function executeRun({ task, row, engine, update, log = () => {}, signal, quietMs, pollMs, env = process.env }) {
  const finish = (patch) => {
    log('run finished', { runId: row.id, status: patch.status, reason: patch.reason, ...(patch.detail ? { detail: patch.detail } : {}) });
    return update({ ...patch, finishedAt: new Date().toISOString() });
  };
  try { if (!statSync(task.cwd).isDirectory()) throw new Error('not a folder'); }
  catch { return finish(failure('cwd-missing', `Folder not found: ${task.cwd}`)); }
  let resolvedSystemPrompt;
  if (task.systemPrompt != null) {
    const home = env?.HOME ?? env?.USERPROFILE ?? homedir();
    try {
      resolvedSystemPrompt = await resolveSessionPrompt(task.systemPrompt, sessionPromptPlaces({ home }), { initialize: false });
    } catch (error) {
      return finish(failure('system-prompt', message(error)));
    }
  }
  let client;
  try { client = await engine.connect(); }
  catch (error) { return finish(failure('engine-unavailable', message(error))); }
  try {
    let created;
    const selection = scheduledAgy(task.model, task.thinking);
    try { created = await client.create({ cwd: task.cwd, title: row.title, titleLocked: true,
      ...(resolvedSystemPrompt && { systemPrompt: resolvedSystemPrompt }),
      ...(selection && { agy: { model: task.model, thinking: task.thinking } }) }); }
    catch (error) { return await finish(failure('start-failed', message(error))); }
    await update({ sessionId: created.sessionId, serverId: client.serverId ?? created.serverId ?? null });
    log('run started', { runId: row.id, taskId: task.id, sessionId: created.sessionId });
    try { await client.attach(created.sessionId); }
    catch (error) {
      const detail = message(error);
      const accountFailure = selection && error?.code === 'service_invalid_value' && detail.startsWith(SCHEDULED_ACCOUNT_ERROR);
      return await finish(failure(accountFailure ? 'model' : 'start-failed', detail));
    }
    try { if (!selection) await configure(client, task); }
    catch (error) { return await finish(failure('model', message(error))); }
    const state = await client.command({ type: 'get_state' });
    if (selection && modelOf(state) !== task.model)
      return await finish(failure('model', `Engine did not select ${task.model}.`));
    await update({ model: modelOf(state), thinking: selection ? selection.thinking : state?.thinkingLevel ?? null });
    const { sequence = 0 } = await client.snapshot().catch(() => ({}));
    try { await client.command({ type: 'prompt', message: task.prompt }); }
    catch (error) { return await finish(failure(/model|auth|credential|api key|login/i.test(message(error)) ? 'model' : 'turn-error', message(error))); }
    await waitForTurn(client, { startedSequence: sequence, signal, quietMs, pollMs });
    return await finish(verdictFromMessages(await client.command({ type: 'get_messages' })));
  } catch (error) {
    if (signal?.aborted) return undefined; // the next scheduler start reconciles this row
    return await finish(failure('interrupted', message(error)));
  } finally {
    await client.detach().catch(() => {});
    await client.close().catch(() => {});
  }
}

const LIVE = new Set(['running', 'waiting', 'starting']);

/**
 * A row still `running` when the scheduler (re)starts: keep watching the session if the
 * engine still runs it, otherwise judge it from the saved conversation.
 */
/** How long after the scheduler starts a stored, unfinished run is left for the engine to resume. */
export const RESUME_GRACE_MS = 120_000;
const unfinished = (messages) => {
  const reply = listOf(messages).findLast((item) => item?.role === 'assistant');
  return !reply || reply.stopReason === 'toolUse';
};

export async function reconcileRun({ row, engine, update, log = () => {}, signal, quietMs, pollMs, resumeGraceUntil = 0, now = Date.now }) {
  const finish = (patch) => update({ ...patch, finishedAt: new Date().toISOString() });
  // A message has no turn to watch: the scheduler stopped between taking the row and hearing back.
  if (row.kind === 'message') return finish(failure('interrupted', 'The scheduler stopped while sending; the message may have arrived.'));
  if (!row.sessionId) return finish(failure('interrupted', 'The scheduler stopped before the session started.'));
  let client;
  try { client = await engine.connect(); }
  catch (error) {
    log('reconcile deferred: engine unavailable', { runId: row.id, error: message(error) });
    return undefined; // the row stays running; the next tick tries again
  }
  try {
    const entry = (await client.list()).find((item) => item.sessionId === row.sessionId);
    if (!entry) return await finish(failure('interrupted', 'The session is no longer in the engine.'));
    if (entry.runtimeId && LIVE.has(entry.status)) {
      await client.attach(row.sessionId);
      await waitForTurn(client, { signal, quietMs: 0, pollMs });
      return await finish(verdictFromMessages(await client.command({ type: 'get_messages' }), { noReply: 'interrupted' }));
    }
    if (entry.resuming) {
      log('reconcile deferred: the engine is resuming this run', { runId: row.id, sessionId: row.sessionId });
      return undefined;
    }
    const messages = (await client.transcript(row.sessionId))?.messages;
    // Right after an engine restart the engine reopens the runs it drained (drain.mjs), and may
    // not have reached this one yet: a turn cut mid-way is judged once that window has passed.
    if (unfinished(messages) && now() < resumeGraceUntil) {
      log('reconcile deferred: the engine may still resume this run', { runId: row.id, sessionId: row.sessionId });
      return undefined;
    }
    return await finish(verdictFromMessages(messages, { noReply: 'interrupted' }));
  } catch (error) {
    if (signal?.aborted) return undefined;
    return await finish(failure('interrupted', message(error)));
  } finally {
    await client.detach().catch(() => {});
    await client.close().catch(() => {});
  }
}
