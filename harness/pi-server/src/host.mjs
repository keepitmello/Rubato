import { mkdtemp, rm, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RemoteServiceProvider, createRemoteServiceEndpoint, replicatedState, RemoteServiceError } from '@earendil-works/chord';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createUnixServer } from '@earendil-works/pi-server/unix';
import { Server } from '@earendil-works/pi-server';
import { Directory, Management, Control, COMMANDS, INPUT_COMMANDS, UI_METHODS, PiCommandRejected, json,
  AUTO_COMPACT_GET_REQUEST, AUTO_COMPACT_PENDING_WORK_REQUEST, AUTO_COMPACT_SET_REQUEST,
  AWAITED_WAKES_REQUEST, CODEMODE_PENDING_WORK_REQUEST, GOAL_PENDING_REQUEST,
  PENDING_WORK_REQUEST, RESEARCH_PENDING_WORK_REQUEST, TERMINAL_CLEAR_PERSISTED_REQUEST,
  TERMINAL_PENDING_WORK_REQUEST } from './contracts.mjs';

export { AWAITED_WAKES_REQUEST, CODEMODE_PENDING_WORK_REQUEST, PENDING_WORK_REQUEST,
  RESEARCH_PENDING_WORK_REQUEST, TERMINAL_CLEAR_PERSISTED_REQUEST, TERMINAL_PENDING_WORK_REQUEST };
import { SessionFiles } from './session-files.mjs';
import { readSessionMetadata } from './session-metadata.mjs';
import { DELIVER_REQUEST, forkSessionFile } from './session-link.mjs';
import { RpcWorker } from './rpc-worker.mjs';
import { SLOW_OPEN_MS, labelRequests, withOperation } from './perf-log.mjs';
import { wire, measure, EVENT_BUDGET, EVENTS_BUDGET, FRAME_BUDGET } from './wire.mjs';
import { createThreadRequests } from './thread-requests.mjs';
import { validExternalOrigin } from './external-follow.mjs';
import { isAgyModel, resolveAgyIdleTimeoutMs, t3StateDirOf } from './companion-agy.mjs';
import { ARCHIVE_SUFFIX } from './session-archive.mjs';
import { claudeSetupTokenPath } from '../../rubato-pi/src/anthropic-setup-token.mjs';

const sameFields = (left, right) => {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.is(left[key], right[key]));
};

/**
 * `wire` for the session list, remembering each session's wired row while its listing is the
 * same. The list is rescanned every two seconds and holds every stored conversation (1,600+ on
 * 2026-11-02), and wiring all of it each time held the engine's one thread 100-280 ms per scan.
 * A list larger than one frame is wired whole, as before, so its largest strings give way first.
 */
export function directoryWire() {
  let rows = new Map();
  return (items) => {
    const next = new Map();
    let bytes = 2;
    const wired = items.map((item) => {
      const known = rows.get(item.file);
      const row = known && sameFields(known.item, item) ? known : { item, ...measure(item) };
      next.set(item.file, row);
      bytes += row.bytes + 1;
      return row.value;
    });
    rows = next;
    return bytes > FRAME_BUDGET ? measure(items).value : wired;
  };
}

const invalid = (message) => new RemoteServiceError('service_invalid_value', message);
// `get_service_tier` is not a Pi RPC command; it reads the service-tier extension's
// live state so a presentation can see what the next request will carry.
export const SERVICE_TIER_REQUEST = 'rubato.service-tier.status';
/** Answered by the task extension: the message one of the session's children is writing now. */
export const TASK_LIVE_MESSAGE_REQUEST = 'rubato.task.live-message';
export const TASK_CONTROL_REQUEST = 'rubato.task.control';
/** Answered by the task extension: the session's children as `rubato.task.updated` carries them, now. */
export const TASK_SNAPSHOT_REQUEST = 'rubato.task.snapshot';
/**
 * The Pi request an attached command becomes. `get_service_tier`, `get_awaited_wakes`,
 * `task_control`, `task_send`, `task_cancel`, `task_live_message` and `get_task_snapshot` are not Pi RPC commands: they ask the
 * extensions that own them. The task ones reach the session's own children only (the task extension checks the parent).
 */
export function workerRequest(command) {
  if (command.type === 'get_service_tier') return { type: 'extension_request', name: SERVICE_TIER_REQUEST };
  if (command.type === 'get_awaited_wakes') return { type: 'extension_request', name: AWAITED_WAKES_REQUEST };
  if (command.type === 'task_control') {
    const { type, ...data } = command;
    return { type: 'extension_request', name: TASK_CONTROL_REQUEST, data };
  }
  if (command.type === 'task_send')
    return { type: 'extension_request', name: 'rubato.task.send', data: { to: command.taskId, message: command.message } };
  if (command.type === 'get_task_snapshot') return { type: 'extension_request', name: TASK_SNAPSHOT_REQUEST };
  if (command.type === 'task_live_message')
    return { type: 'extension_request', name: TASK_LIVE_MESSAGE_REQUEST, data: { task_id: command.taskId } };
  if (command.type === 'task_cancel')
    return { type: 'extension_request', name: 'rubato.task.cancel',
      data: { task_id: command.taskId, ...(command.reason ? { reason: command.reason } : {}) } };
  if (command.type === 'get_session_auto_compact')
    return { type: 'extension_request', name: AUTO_COMPACT_GET_REQUEST };
  if (command.type === 'set_session_auto_compact')
    return { type: 'extension_request', name: AUTO_COMPACT_SET_REQUEST, data: { enabled: Boolean(command.enabled) } };
  if (command.type === 'deliver_session_message')
    return { type: 'extension_request', name: DELIVER_REQUEST, data: command.data };
  return json(command);
}
function endpoint(entries) {
  const provider = new RemoteServiceProvider(entries.map(([service]) => service));
  for (const [service, implementation] of entries) provider.provide(service, implementation);
  const routed = createRemoteServiceEndpoint(provider);
  return { invokeService: routed.invoke.bind(routed), release() { routed.dispose(); provider.dispose(); } };
}

/**
 * pi-server answers any error it does not know with "Internal server error", which told neither the
 * person nor a screenshot why the engine failed. Only the person's own app (and their phone through
 * it) reaches this socket, so the reason crosses as well; pi-server still logs the error first.
 */
export function surfaceErrorReasons(ServerClass) {
  const original = ServerClass?.prototype?.toProtocolError;
  if (typeof original !== 'function' || original.surfaced) return false;
  const toProtocolError = function (error) {
    const result = original.call(this, error);
    const reason = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    return result?.code === 'internal_error' && reason ? { ...result, message: reason } : result;
  };
  toProtocolError.surfaced = true;
  ServerClass.prototype.toProtocolError = toProtocolError;
  return true;
}

/** Owns ONE runtime handle acquired by the official SessionRouter. */
class RuntimeHandle {
  constructor(metadata, worker, { idleMs, agyIdleMs = null, now = Date.now, changed, adopt, log = () => {} }) {
    this.metadata = metadata;
    this.worker = worker;
    this.idleMs = idleMs;
    this.agyIdleMs = agyIdleMs;
    this.now = now;
    this.changed = changed;
    this.adopt = adopt;
    this.log = log;
    this.attachments = 0;
    this.calls = 0;
    this.running = true;
    this.lastActiveAt = now();
    this.pendingUi = new Map();
    this.uiTimers = new Map();
    this.eventBytes = [];
    this.eventTotal = 0;
    this.closed = false;
    this.state = replicatedState({ sessionId: metadata.id, runtimeId: worker.id, status: 'starting',
      sequence: 0, events: [], pendingUi: [] });
    this.terminated = new Promise((resolve) => { this.finish = resolve; });
    worker.on('event', (event) => this.onEvent(event));
    worker.terminated.then((error) => {
      this.closed = true;
      clearTimeout(this.timer);
      for (const timer of this.uiTimers.values()) clearTimeout(timer);
      this.uiTimers.clear();
      this.state.change(BACKGROUND_CONTEXT, (draft) => { draft.status = error ? 'error' : 'unloaded'; });
      this.finish(error);
      this.changed();
    });
  }
  async start() { this.acceptState(await this.worker.start()); return this; }
  // One revision per call: status, pending UI and any caller edit commit together,
  // so a subscriber never sees an event without the status it caused.
  publish(edit) {
    const previousStatus = this.state.value.status;
    const pendingUi = [...this.pendingUi.values()].map((request) => measure(request, EVENT_BUDGET).value);
    this.state.change(BACKGROUND_CONTEXT, (draft) => {
      edit?.(draft);
      draft.status = this.closed ? 'unloaded' : this.running ? 'running' : this.pendingUi.size ? 'waiting' : 'idle';
      draft.pendingUi = pendingUi;
    });
    // Text deltas belong to the session stream, not the stored directory.
    if (previousStatus !== this.state.value.status) this.changed();
  }
  acceptState(value) {
    if (value.sessionId !== this.metadata.id) {
      // fork/clone/new/switch replace the JSONL behind this worker. Re-key the
      // route so attach/snapshot/inventory follow the live session, instead of
      // treating a legitimate Pi identity change as a bug.
      if (typeof value.sessionId !== 'string' || !value.sessionId || !this.adopt)
        throw new Error('A runtime cannot switch the persisted session behind its route');
      this.adopt(this, { id: value.sessionId, file: value.sessionFile });
    }
    if (value.sessionId !== this.metadata.id) throw new Error('A runtime cannot switch the persisted session behind its route');
    this.running = Boolean(value.isStreaming || value.isCompacting || value.pendingMessageCount);
    this.latestState = json(value);
    this.publish((draft) => { draft.sessionId = this.metadata.id; });
    this.scheduleUnload();
  }
  onEvent(event) {
    if (this.closed) return;
    const framed = measure(event, EVENT_BUDGET);
    this.eventBytes.push(framed.bytes);
    this.eventTotal += framed.bytes;
    if (event.type === 'agent_start' || event.type === 'auto_compaction_start' || event.type === 'auto_retry_start') {
      this.running = true;
      this.lastActiveAt = this.now();
    }
    if (event.type === 'extension_ui_request' && UI_METHODS.has(event.method)) {
      this.pendingUi.set(event.id, event);
      if (Number.isFinite(event.timeout) && event.timeout > 0) {
        const timer = setTimeout(() => { this.pendingUi.delete(event.id); this.uiTimers.delete(event.id); this.publish(); this.scheduleUnload(); }, event.timeout);
        this.uiTimers.set(event.id, timer);
      }
    }
    this.publish((draft) => {
      const sequence = draft.sequence + 1;
      draft.sequence = sequence;
      draft.events.push({ sequence, event: framed.value });
      // Bounded by bytes as well as by count: one screenshot-heavy turn would
      // otherwise grow the published state past anything a frame can carry, and
      // the transport answers that by closing the connection.
      while (draft.events.length > 256 || (this.eventTotal > EVENTS_BUDGET && draft.events.length > 1)) {
        draft.events.shift();
        this.eventTotal -= this.eventBytes.shift();
      }
    });
    if (event.type === 'agent_settled' || event.type === 'auto_compaction_end' || event.type === 'auto_retry_end') {
      this.lastActiveAt = this.now();
      void this.refresh().catch((error) => { this.lastError = error; });
    }
  }
  async refresh() {
    this.calls++;
    try { this.acceptState(await this.worker.request({ type: 'get_state' })); }
    finally { this.calls--; this.scheduleUnload(); }
  }
  scheduleUnload() {
    clearTimeout(this.timer);
    // A companion's runtime stays resident until explicit stop or engine shutdown.
    if (this.metadata?.companion === true) return;
    if (this.closed || this.attachments || this.calls || this.running || this.pendingUi.size || this.idleMs === null) return;
    let delay = this.idleMs;
    if (isAgyModel(this.latestState?.model) && this.agyIdleMs !== null) {
      const remaining = this.agyIdleMs - Math.max(0, this.now() - this.lastActiveAt);
      if (remaining > delay) delay = remaining;
    }
    this.timer = setTimeout(() => { void this.unloadWhenIdle(); }, delay);
    this.timer.unref?.();
  }
  /**
   * Idle means "nothing to do", not merely "no window and no lead turn". A lead whose
   * approved children are still executing keeps its runtime: unloading would suspend
   * the children with it. So does a lead that ended its turn on a background command or
   * monitor: their completion wakes it with the turn that carries its result, and an
   * unloaded runtime takes that wake with it. Any live watch keeps it too, even one that
   * already reported or never ends by itself (a chat room watched with `persistent`):
   * unloading kills the watch, and its next event would never come. A missing task extension
   * owns no children; a failed lookup cannot establish that. Retry on the normal idle timer.
   */
  async unloadWhenIdle() {
    if (this.metadata?.companion === true) return;
    if (this.closed || this.attachments || this.calls || this.running || this.pendingUi.size) return;
    const timer = this.timer;
    const { total, taskStatusUnknown } = await this.pendingWorkDetails();
    // An attach/turn/detach during the probe may have armed a new idle window.
    if (timer !== this.timer || this.closed || this.attachments || this.calls || this.running || this.pendingUi.size) return;
    if (total > 0 || taskStatusUnknown) { this.deferredUnloads = (this.deferredUnloads ?? 0) + 1; this.scheduleUnload(); return; }
    this.log(`session ${this.metadata.id} unloaded after idle`);
    void this.close();
  }
  /**
   * A due cache refresh is pending work too. A presentation detaching (T3 stops a
   * provider session after 30 idle minutes) must not take the warmer with it: its
   * first refresh is 40 minutes after the turn, so unloading on detach meant no
   * refresh was ever sent from the app. The warmer stops on its own at its window's
   * end (two hours after the latest user input, or the end the person set), and the
   * next idle check then unloads the runtime.
   */
  async pendingWorkDetails() {
    let taskStatusUnknown = false;
    const [tasks, terminal, research, codemode, goal, warming, autoCompact] = await Promise.all([
      this.worker.request({ type: 'extension_request', name: PENDING_WORK_REQUEST }).catch(error => {
        taskStatusUnknown = !/Unknown extension RPC request/.test(error?.message);
      }),
      this.worker.request({ type: 'extension_request', name: TERMINAL_PENDING_WORK_REQUEST }).catch(() => undefined),
      this.worker.request({ type: 'extension_request', name: RESEARCH_PENDING_WORK_REQUEST }).catch(() => undefined),
      this.worker.request({ type: 'extension_request', name: CODEMODE_PENDING_WORK_REQUEST }).catch(() => undefined),
      this.worker.request({ type: 'extension_request', name: GOAL_PENDING_REQUEST }).catch(() => undefined),
      this.worker.request({ type: 'get_cache_warming' }).catch(() => undefined),
      this.worker.request({ type: 'extension_request', name: AUTO_COMPACT_PENDING_WORK_REQUEST }).catch(() => undefined),
    ]);
    const count = (value) => { const number = Number(value); return Number.isFinite(number) && number > 0 ? number : 0; };
    const active = count(tasks?.active) + count(terminal?.active) + count(research?.active) + count(codemode?.active);
    const undelivered = count(tasks?.undelivered) + count(terminal?.undelivered)
      + count(research?.undelivered) + count(codemode?.undelivered);
    const watching = count(terminal?.watching);
    const runningBackgrounds = count(terminal?.runningBackgrounds);
    const goalActive = goal?.pending === true ? 1 : 0;
    const autoCompactActive = count(autoCompact?.active);
    const autoCompactScheduled = count(autoCompact?.scheduled);
    const warmingDue = ['scheduled', 'refreshing'].includes(warming?.status?.state) ? 1 : 0;
    const streamBlocking = active + undelivered + watching + runningBackgrounds + goalActive + autoCompactActive;
    return {
      ...(taskStatusUnknown ? { taskStatusUnknown: true } : {}),
      active,
      undelivered,
      watching,
      runningBackgrounds,
      goal: goalActive,
      autoCompact: autoCompactActive + autoCompactScheduled,
      autoCompactScheduled,
      warming: warmingDue,
      streamBlocking,
      total: streamBlocking + warmingDue + autoCompactScheduled,
    };
  }
  async pendingWork() {
    return (await this.pendingWorkDetails()).total;
  }
  async command(command) {
    if (!command || !COMMANDS.has(command.type)) throw invalid('Unsupported command for an attached session');
    if (this.closed) throw invalid('Runtime is unloading; attach again');
    if (this.worker.presentationOwner && !command.type.startsWith('get_')) throw invalid('This conversation is controlled by a CLI terminal; detach it before controlling it from another window');
    // The companion's conversation keeps its name: a window mirroring its own thread title (the
    // T3 Pi adapter does on every turn) must not rename it (harness/companion).
    if (command.type === 'set_session_name' && this.metadata?.companion === true) return wire(null);
    if (command.type === 'get_pending_work') {
      this.calls++;
      clearTimeout(this.timer);
      try { return wire(await this.pendingWorkDetails()); }
      finally { this.calls--; this.scheduleUnload(); }
    }
    this.calls++;
    clearTimeout(this.timer);
    if (!command.type.startsWith('get_')) this.lastActiveAt = this.now();
    if (INPUT_COMMANDS.has(command.type) || command.type === 'compact' || command.type === 'continue' || command.type === 'deliver_session_message') { this.running = true; this.publish(); }
    try {
      const response = await this.worker.request(workerRequest(command));
      if (command.type === 'get_state') this.acceptState(response);
      else if (!command.type.startsWith('get_')) await this.refresh();
      return wire(response);
    } catch (error) {
      await this.refresh().catch(() => {});
      // A refusal carries Pi's reason ("Interrupt the current turn…") as a refusal; left as a
      // plain error it would cross as an internal error.
      throw error instanceof PiCommandRejected ? invalid(error.message) : error;
    } finally { this.calls--; this.scheduleUnload(); }
  }
  async snapshot(options) {
    this.calls++;
    try {
      const before = this.state.value.sequence;
      const history = options?.view === 'thread' ? { type: 'get_messages', view: 'thread' } : { type: 'get_messages' };
      const [state, messages] = await Promise.all([this.worker.request({ type: 'get_state' }), this.worker.request(history, { withBoundary: true })]);
      this.acceptState(state);
      return wire({ sessionId: this.metadata.id, runtimeId: this.worker.id, state, messages: messages.data.messages ?? messages.data,
        before, sequence: messages.eventSequence, pendingUi: [...this.pendingUi.values()] });
    } finally { this.calls--; this.scheduleUnload(); }
  }
  async reply(response) {
    const request = response && this.pendingUi.get(response.id);
    if (!request) throw invalid('UI request is absent, expired, or already answered');
    const cancelled = response.cancelled === true;
    if (!cancelled && request.method === 'confirm' && typeof response.confirmed !== 'boolean') throw invalid('Confirmation requires a boolean');
    if (!cancelled && request.method !== 'confirm' && typeof response.value !== 'string') throw invalid('Question requires a string');
    if (!cancelled && request.method === 'select' && !request.options.includes(response.value)) throw invalid('Answer is not one of the offered options');
    this.worker.reply(cancelled ? { id: request.id, cancelled: true } : request.method === 'confirm'
      ? { id: request.id, confirmed: response.confirmed } : { id: request.id, value: response.value });
    this.pendingUi.delete(request.id);
    clearTimeout(this.uiTimers.get(request.id)); this.uiTimers.delete(request.id);
    this.lastActiveAt = this.now();
    this.publish();
    await this.refresh();
    return null;
  }
  attachClient() {
    if (this.closed) throw invalid('Runtime is unloading; attach again');
    this.attachments++;
    clearTimeout(this.timer);
    const routed = endpoint([[Control, { state: this.state,
      command: async (command) => this.command(command), snapshot: async (options) => this.snapshot(options), reply: async (value) => this.reply(value) }]]);
    let released = false;
    this.changed();
    return { invokeService: routed.invokeService, release: () => {
      if (released) return;
      released = true; routed.release(); this.attachments--; this.changed(); this.scheduleUnload();
    } };
  }
  close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    clearTimeout(this.timer);
    this.closePromise = this.worker.stop();
    return this.closePromise;
  }
}

const sameItem = (a, b) => Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every((key) => Object.is(a[key], b[key]));

/**
 * Each model with `startThinkingLevel`: the effort a new conversation runs at once it moves to that
 * model, so the GUI picker shows what the engine will use. Same order as Pi's model switch: the
 * level remembered for the model, then the profile default, then the level a new conversation
 * opens at (`openLevel`). Without `settings` (a worker in another process) the models go as they
 * are, and the picker keeps its own default.
 */
export function withStartThinkingLevels(models, settings, openLevel) {
  if (typeof settings?.getModelThinkingLevel !== 'function') return models;
  return models.map((model) => {
    const perModel = settings.getModelThinkingLevel(model.provider, model.id);
    const level = perModel
      ?? (model.provider === 'agy' && typeof model.startThinkingLevel === 'string' && model.startThinkingLevel ? model.startThinkingLevel : undefined)
      ?? settings.getDefaultThinkingLevel?.()
      ?? openLevel;
    return typeof level === 'string' && level ? { ...model, startThinkingLevel: level } : model;
  });
}

/**
 * Turns the replicated list `draft`, which holds `previous`, into `next` with the few edits between
 * them, keyed by sessionId. Assigning the new array sent every stored conversation (about 300KB for
 * 2000) to each presentation whenever one of them changed status; an edit sends that one entry.
 * @returns {boolean} whether anything changed
 */
export function editSessionList(draft, previous, next) {
  const current = previous.slice();
  const wanted = new Set(next.map((item) => item.sessionId));
  let changed = false;
  for (let i = 0; i < next.length; i += 1) {
    while (i < current.length && !wanted.has(current[i].sessionId)) { draft.splice(i, 1); current.splice(i, 1); changed = true; }
    const item = next[i];
    if (current[i]?.sessionId === item.sessionId) {
      if (!sameItem(current[i], item)) { draft[i] = item; current[i] = item; changed = true; }
      continue;
    }
    const from = current.findIndex((entry, at) => at > i && entry.sessionId === item.sessionId);
    if (from >= 0) { draft.splice(from, 1); current.splice(from, 1); }
    draft.splice(i, 0, item); current.splice(i, 0, item); changed = true;
  }
  if (current.length > next.length) { draft.length = next.length; changed = true; }
  return changed;
}

/** Official SessionRouter alone deduplicates runtime acquisition. */
/**
 * The files a folder's model list is made from: sign-ins (the Claude setup-token is its own file,
 * and it adds the `[sub]` rows), model definitions, engine and folder settings, and the app's
 * Antigravity accounts. A change to any of them makes a cached list stale.
 */
export function catalogueInputs(sessionsDir, cwd, env = process.env) {
  const agentDir = path.dirname(sessionsDir);
  const { home, state } = t3StateDirOf(env);
  return [...['auth.json', 'settings.json', 'models.json', 'models-store.json'].map((name) => path.join(agentDir, name)),
    claudeSetupTokenPath(env, home),
    path.join(state, 'settings.json'), path.join(home, '.rubato', 'rubato.jsonc'), path.join(home, '.rubato', 'rubato.json'), path.join(cwd, '.pi', 'settings.json')];
}
/** A cached model list older than this is still answered at once, and rebuilt behind it. */
export const CATALOGUE_REFRESH_MS = 60_000;

export function createSessionHost({ sessionsDir, serverId, idleMs = 60000, agyIdleMs,
  workerFactory = (metadata) => new RpcWorker(metadata), pollMs = 2000, onError = () => {}, sessionIndexPath, threadRequestsPath, sessionLink, log = () => {},
  SessionManager, readCatalogue, catalogueTimeoutMs = 60_000,
  inputsOf = (cwd) => catalogueInputs(sessionsDir, cwd), now = Date.now,
  onStopCompanionServices = async () => [], onBeforeCatalogueProbe = async () => {} } = {}) {
  if (idleMs !== null && (!Number.isFinite(idleMs) || idleMs < 0)) throw new TypeError('Invalid idleMs');
  const resolvedAgyIdleMs = agyIdleMs !== undefined ? agyIdleMs : (idleMs === null ? null : resolveAgyIdleTimeoutMs());
  if (resolvedAgyIdleMs !== null && (!Number.isFinite(resolvedAgyIdleMs) || resolvedAgyIdleMs < 0)) throw new TypeError('Invalid agyIdleMs');
  // `sessionIndexPath` keeps parsed session metadata across engine restarts (session-files.mjs).
  const files = new SessionFiles(sessionsDir, { SessionManager, indexPath: sessionIndexPath, onError });
  const directory = replicatedState({ serverId, revision: 0, threadRequestsRevision: 0, sessions: [] });
  // What the app should do with a conversation's thread (thread-requests.mjs); kept across restarts
  // in `threadRequestsPath` so a closed app still applies them when it next runs.
  const threadRequests = createThreadRequests({ file: threadRequestsPath, onError,
    onAdded: () => directory.change(BACKGROUND_CONTEXT, (draft) => { draft.threadRequestsRevision += 1; }) });
  const handles = new Map();
  // Sessions the engine is still taking back up from `server/resume.json` after a restart.
  const resuming = new Set();
  // Prepared SDK inputs are in-process handoffs, never another catalogue or
  // router. The official SessionRouter still owns acquisition and deduplication.
  const prepared = new Map();
  const presentations = new Map();
  const probes = new Map();
  let records = [];
  let published = [];
  let publishedListingRevision;
  let refreshing;
  let stopped = false;
  let lastThreadRequestsPollAt = -Infinity;
  const metrics = { runtimeStarts: 0, lists: 0, totalOpenMs: 0 };
  const wireDirectory = directoryWire();
  const publish = () => {
    const sessions = records.map(({ file: _file, id, ...item }) => {
      const handle = handles.get(id);
      const live = handle && !handle.closed;
      return { ...item, sessionId: id, serverId, runtimeId: live ? handle.worker.id : null,
        status: !handle ? 'stored' : handle.closed ? 'unloading' : handle.state.value.status ?? 'stored',
        ...(resuming.has(id) ? { resuming: true } : {}),
        attachments: handle?.attachments ?? 0 };
    });
    if (sessions.length === published.length && sessions.every((item, i) => sameItem(item, published[i]))) return;
    const previous = published;
    published = sessions;
    directory.change(BACKGROUND_CONTEXT, (draft) => { editSessionList(draft.sessions, previous, sessions); draft.revision += 1; });
  };
  // `touchedAt` tells a presentation how long a stored session's prompt cache can still live.
  const refresh = ({ incremental = false } = {}) => refreshing ??= (async () => {
    const polled = await files.poll({ full: !incremental });
    if (incremental && !polled.changed && polled.revision === publishedListingRevision) return directory.value;
    metrics.lists++;
    records = wireDirectory(polled.records.map((item) => ({ ...item, touchedAt: files.touchedAt(item.file) ?? null })));
    publishedListingRevision = polled.revision;
    publish(); return directory.value;
  })()
    .finally(() => { refreshing = undefined; });
  // Even registration alone can be expensive for a large workspace, so
  // the last list per folder is kept: answered at once while its input files are unchanged and
  // rebuilt behind the answer once a minute old; a sign-in or settings change waits for a new one.
  const catalogues = new Map();
  const stampOf = async (cwd) => (await Promise.all(inputsOf(cwd).map((file) =>
    stat(file).then((info) => `${info.mtimeMs}:${info.size}`, () => '-')))).join('|');
  const catalogue = async (cwd) => {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw invalid('Catalogue cwd must be absolute');
    const stamp = await stampOf(cwd);
    const cached = catalogues.get(cwd);
    if (cached?.stamp === stamp) {
      if (now() - cached.at >= CATALOGUE_REFRESH_MS && !stopped) probe(cwd, stamp).catch(onError);
      return cached.value;
    }
    await onBeforeCatalogueProbe(cwd);
    return probe(cwd, await stampOf(cwd));
  };
  // Standalone RPC workers lack a hosted SDK. Only that compatibility path
  // needs a temporary conversation to discover what its CLI registered.
  const workerCatalogue = async (cwd, signal) => {
    const root = await mkdtemp(path.join(tmpdir(), 'rubato-pi-catalogue-'));
    let worker, cleanup;
    // Abort can leave start/request pending forever. Both exits own the same
    // cleanup, and Windows needs all worker handles closed before removal.
    const dispose = () => cleanup ??= (async () => {
      try { await worker?.stop(); }
      finally { await rm(root, { force: true, recursive: true }); }
    })();
    const abort = () => { void dispose().catch(onError); };
    try {
      const metadata = await new SessionFiles(root).create({ cwd });
      signal.throwIfAborted();
      worker = workerFactory(metadata);
      signal.addEventListener('abort', abort, { once: true });
      const state = await worker.start();
      const [models, commands] = await Promise.all([
        worker.request({ type: 'get_available_models' }), worker.request({ type: 'get_commands' }),
      ]);
      return { models: models.models ?? [], commands: commands.commands ?? [], model: state.model ?? null,
        settings: worker.runtime?.session?.settingsManager, thinkingLevel: state.thinkingLevel };
    } finally {
      signal.removeEventListener('abort', abort);
      await dispose();
    }
  };
  const probe = (cwd, stamp) => {
    const key = `${cwd}\0${stamp}`;
    const existing = probes.get(key);
    if (existing) return existing;
    const began = performance.now();
    const controller = new AbortController();
    const deadline = Promise.withResolvers();
    const timer = setTimeout(() => {
      const error = new Error(`Catalogue registration timed out after ${catalogueTimeoutMs}ms`);
      deadline.reject(error);
      controller.abort(error);
    }, catalogueTimeoutMs);
    // Only the race winner may publish: a late, expired probe must never
    // overwrite the result of the retry that replaced it.
    const read = Promise.resolve().then(() => (readCatalogue ?? workerCatalogue)(cwd, controller.signal));
    const operation = Promise.race([read, deadline.promise]).then(({ models, commands, model, settings, thinkingLevel }) => {
      const value = { models: withStartThinkingLevels(models, settings, thinkingLevel), commands, model };
      catalogues.set(cwd, { stamp, at: now(), value });
      return value;
    }).finally(() => {
      clearTimeout(timer);
      probes.delete(key);
      const ms = performance.now() - began;
      if (ms >= SLOW_OPEN_MS) log(`catalogue ${cwd} in ${Math.round(ms)}ms`);
    });
    probes.set(key, operation);
    return operation;
  };
  const host = {
    metrics, directory, threadRequests,
    hasThreadRequestConsumer: () => now() - lastThreadRequestsPollAt < 30_000,
    async resolveImport(file) {
      const source = await realpath(file);
      const metadata = await readSessionMetadata(source, await stat(source, { bigint: true }));
      if (!metadata) throw new Error('Import source is not a valid Pi session');
      const filesWithId = (await files.list()).filter(item => item.id === metadata.id).map(item => item.file);
      const activeFile = handles.get(metadata.id)?.metadata.file;
      if (activeFile) filesWithId.push(activeFile);
      if (filesWithId.some(file => file !== source)) throw new Error('Import would duplicate an existing conversation ID; use /fork or select the existing conversation');
      return filesWithId.length ? source : undefined;
    },
    claimPresentation(id, owner) {
      if (presentations.has(id) && presentations.get(id) !== owner) throw new Error('This conversation is already controlled by another CLI terminal');
      const worker = handles.get(id)?.worker;
      if (worker && (handles.get(id).running || handles.get(id).pendingUi.size)) throw new Error('Conversation is busy; wait for it to finish before attaching a CLI terminal');
      presentations.set(id, owner);
      if (worker) worker.presentationOwner = owner;
      return () => {
        if (presentations.get(id) !== owner) return;
        presentations.delete(id);
        const current = handles.get(id)?.worker;
        if (current?.presentationOwner === owner) current.presentationOwner = undefined;
      };
    },
    async prepareSession(metadata, creation) {
      const previous = prepared.get(metadata.id);
      if (previous) throw new Error('Session acquisition already in progress');
      const active = handles.get(metadata.id);
      if (active && active.metadata.file !== metadata.file) throw new Error('Session ID already belongs to a different file');
      const record = { metadata, creation };
      prepared.set(metadata.id, record);
      record.ready = (async () => {
        const stored = (await files.list()).filter(item => item.id === metadata.id);
        if (stored.some(item => item.file !== metadata.file)) throw new Error('Session ID already belongs to a different persisted file; fork it instead of importing a duplicate');
      })();
      try { await record.ready; }
      catch (error) { if (prepared.get(metadata.id) === record) prepared.delete(metadata.id); throw error; }
      return () => { if (prepared.get(metadata.id) === record) prepared.delete(metadata.id); };
    },
    getSessionWorker(id) { return handles.get(id)?.worker; },
    /** The questions a live runtime asked and nobody answered yet (a running turn can have one). */
    pendingQuestions(id) {
      const handle = handles.get(id);
      return handle && !handle.closed ? [...handle.pendingUi.keys()].map(String) : [];
    },
    async resolveSession(id) {
      const record = prepared.get(id);
      if (record) { await record.ready; return record.metadata; }
      return files.resolve(id);
    },
    async openSession(metadata) {
      const began = performance.now();
      const adopt = (target, next) => {
        if (typeof next.id !== 'string' || !next.id)
          throw new Error('A runtime cannot switch the persisted session behind its route');
        const previous = target.metadata.id;
        if (previous === next.id) return;
        if (handles.get(previous) === target) handles.delete(previous);
        target.metadata.id = next.id;
        if (typeof next.file === 'string') target.metadata.file = next.file;
        if (target.worker.metadata && target.worker.metadata !== target.metadata) {
          target.worker.metadata.id = next.id;
          if (typeof next.file === 'string') target.worker.metadata.file = next.file;
        }
        handles.set(next.id, target);
        const owner = presentations.get(previous);
        if (owner !== undefined) { presentations.delete(previous); presentations.set(next.id, owner); }
        publish();
        void refresh().catch(onError);
      };
      const handle = new RuntimeHandle(metadata, workerFactory(metadata, prepared.get(metadata.id)?.creation), {
        idleMs, agyIdleMs: resolvedAgyIdleMs, now, changed: publish, adopt, log,
      });
      handle.worker.presentationOwner = presentations.get(metadata.id);
      try { await handle.start(); } catch (error) { await handle.close(); throw error; }
      const openMs = performance.now() - began;
      metrics.runtimeStarts++; metrics.totalOpenMs += openMs;
      if (openMs >= SLOW_OPEN_MS) log(`session ${metadata.id} opened in ${Math.round(openMs)}ms`);
      handles.set(handle.metadata.id, handle);
      handle.terminated.then(() => { if (handles.get(handle.metadata.id) === handle) handles.delete(handle.metadata.id); publish(); });
      publish();
      return handle;
    },
    serverServices: {
      attachClient(presentation) {
        let externalLead;
        return endpoint([
          [Directory, { state: directory, list: async (options) => {
            // A forced repair must not piggyback on a clean watcher poll already in flight.
            if (options?.fresh === true && refreshing) await refreshing;
            return (await refresh({ incremental: options?.fresh !== true })).sessions;
          },
            // One hovered thread needs an exact timestamp even before the filesystem event arrives.
            lookup: async (id) => {
              const row = await files.resolve(id);
              return { sessionId: id, touchedAt: files.touchedAt(row.file), runtimeId: handles.get(id)?.worker.id ?? null };
            },
            transcript: async (id, options) => wire(await files.transcript(id, options ?? {})), catalogue: async (cwd) => wire(await catalogue(cwd)) }],
          [Management, {
            choosePresentation: async choice => {
              if (!sessionLink) throw invalid('Native session links are unavailable');
              return sessionLink.choosePresentation(choice);
            },
            externalLeadTool: async (...callArgs) => {
              // Chord appends its Context as the trailing argument; drop it so optional threadId stays undefined.
              const [cwd, name, args, origin, threadId] = callArgs.slice(0, -1);
              if (!sessionLink) throw invalid('Native session links are unavailable');
              if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw invalid('Workspace must be absolute');
              if (!externalLead) externalLead = { sessionId: randomUUID(), title: 'Antigravity', cwd };
              if (externalLead.cwd !== cwd) throw invalid('This tool connection already belongs to another workspace');
              if (threadId != null) {
                if (typeof threadId !== 'string' || !threadId.trim() || threadId.length > 200) throw invalid('Invalid external thread');
                const tid = threadId.trim();
                if (externalLead.threadId && externalLead.threadId !== tid)
                  throw invalid('This tool connection already belongs to another thread');
                externalLead.threadId = tid;
                externalLead.sessionId = tid;
              }
              if (origin != null) {
                if (!validExternalOrigin(origin)) throw invalid('Invalid external origin');
                if (externalLead.threadId && externalLead.threadId !== origin.threadId)
                  throw invalid('This tool connection already belongs to another thread');
                externalLead.threadId = origin.threadId;
                externalLead.sessionId = origin.threadId;
              }
              try { return wire(await sessionLink.fromExternalLead({ ...externalLead,
                origin: origin == null ? null : { threadId: origin.threadId, runId: origin.runId } }, name, args)); }
              catch (error) { throw invalid(error.message); }
            },
            externalLeadNotify: async (cwd, notice) => {
              if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw invalid('Workspace must be absolute');
              if (!notice || typeof notice !== 'object') throw invalid('Invalid external notice');
              const { id, threadId, runId, text, outcome, summary } = notice;
              if (typeof id !== 'string' || !id.trim() || id.length > 200) throw invalid('Invalid notice id');
              if (!validExternalOrigin({ threadId, runId })) throw invalid('Invalid external origin');
              if (typeof text !== 'string' || !text.trim() || text.length > 24000) throw invalid('Invalid notice text');
              if (!['completed', 'failed', 'stopped', 'needs-attention'].includes(outcome)) throw invalid('Invalid notice outcome');
              if (summary !== undefined && (typeof summary !== 'string' || !summary.trim() || summary.length > 200))
                throw invalid('Invalid notice summary');
              if (!externalLead) externalLead = { sessionId: threadId, title: 'Antigravity', cwd, threadId };
              if (externalLead.cwd !== cwd) throw invalid('This tool connection already belongs to another workspace');
              if (externalLead.threadId && externalLead.threadId !== threadId)
                throw invalid('This tool connection already belongs to another thread');
              externalLead.threadId = threadId;
              externalLead.sessionId = threadId;
              return wire(await threadRequests.add({
                id: id.trim(),
                sessionId: externalLead.sessionId,
                action: 'notify',
                threadId,
                runId,
                text,
                outcome,
                ...(summary !== undefined ? { summary: summary.trim() } : {}),
              }));
            },
            externalLeadCancelNotice: async (cwd, notice) => {
              if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw invalid('Workspace must be absolute');
              if (!notice || typeof notice !== 'object') throw invalid('Invalid external cancel notice');
              const { id, threadId, runId } = notice;
              if (typeof id !== 'string' || !id.trim() || id.length > 200) throw invalid('Invalid notice id');
              if (!validExternalOrigin({ threadId, runId })) throw invalid('Invalid external origin');
              if (!externalLead) externalLead = { sessionId: threadId, title: 'Antigravity', cwd, threadId };
              if (externalLead.cwd !== cwd) throw invalid('This tool connection already belongs to another workspace');
              if (externalLead.threadId && externalLead.threadId !== threadId)
                throw invalid('This tool connection already belongs to another thread');
              externalLead.threadId = threadId;
              externalLead.sessionId = threadId;
              const targetId = id.trim();
              return wire(await threadRequests.add({
                id: `cancel:${targetId}`,
                sessionId: externalLead.sessionId,
                action: 'cancel-notice',
                targetId,
                threadId,
                runId,
              }));
            },
            create: async (options) => {
              const created = await files.create(options);
              if (refreshing) await refreshing;
              await refresh();
              return directory.value.sessions.find((item) => item.sessionId === created.id);
            },
            // A new conversation from the completed history of `id`'s live branch (a
            // running turn stays behind), idle or running. `title` names the copy; `side`
            // makes it a side chat (pi-runtime session-link/side-chat.mjs); `at`, a reply's
            // fingerprint, ends the copy at that reply's turn (session-link forkedHistory).
            fork: async (id, { title, side = false, at } = {}) => {
              if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.length > 512)) throw invalid('Invalid title');
              if (typeof side !== 'boolean') throw invalid('Invalid side');
              if (at !== undefined && (typeof at !== 'string' || !/^[0-9a-f]{24}$/.test(at))) throw invalid('Invalid at');
              const source = handles.get(id)?.metadata.file ?? (await host.resolveSession(id)).file;
              const { metadata } = await forkSessionFile({ source, sessionsDir, title: title?.trim(), side, at }).catch((error) => {
                throw error?.code === 'invalid' ? invalid(error.message) : error;
              });
              if (refreshing) await refreshing;
              await refresh();
              return directory.value.sessions.find((item) => item.sessionId === metadata.id);
            },
            attach: async (id, context) => {
              try { await presentation.attachSession(id, context); return null; }
              catch (error) {
                // Idle unload keeps the router lease until the child is physically
                // gone. Retry once after exit so attach does not fail in that window.
                if (!/unloading/i.test(`${error?.message ?? ''} ${error}`)) throw error;
                await handles.get(id)?.terminated.catch(() => {});
                await presentation.attachSession(id, context); return null;
              }
            },
            detach: async (context) => { await presentation.detachSession(context); return null; },
            // Throws a side chat away: its runtime stops, wherever it was, and its file and
            // artifacts go. Any other conversation is refused, so a wrong id deletes nothing.
            // The context-notes index of it ages out on its own (14 days, store.mjs).
            discard: async (id) => {
              const metadata = (await files.list()).find((item) => item.id === id);
              if (!metadata) throw invalid('No such conversation');
              if (!metadata.sideChatOf) throw invalid('Only a side chat can be discarded');
              await handles.get(id)?.close();
              await rm(metadata.file, { force: true });
              await rm(metadata.file.replace(/\.jsonl$/, '-artifacts'), { force: true, recursive: true });
              await rm(metadata.file.replace(/\.jsonl$/, ARCHIVE_SUFFIX), { force: true, recursive: true });
              if (refreshing) await refreshing;
              await refresh();
              return null;
            },
            unload: async (id, options) => {
              const handle = handles.get(id);
              if (!handle) { await files.resolve(id); return null; }
              if (handle.metadata?.companion === true) throw invalid('Companion sessions cannot be unloaded');
              if (handle.running || handle.calls || handle.attachments || handle.pendingUi.size) throw invalid('Only idle, unattached sessions may be unloaded');
              if (options?.clearTerminal === true) {
                await handle.worker.request({ type: 'extension_request', name: TERMINAL_CLEAR_PERSISTED_REQUEST }).catch(() => {});
              }
              await handle.close(); return null;
            },
            // The app takes what it should do with conversations' threads and settles each request it
            // applied (T3 bridge.mjs applyThreadRequests).
            threadRequests: async () => {
              lastThreadRequestsPollAt = now();
              return wire(await threadRequests.pending());
            },
            settleThreadRequests: async (ids) => {
              try { return await threadRequests.settle(ids); }
              catch (error) { throw invalid(error?.message ?? String(error)); }
            },
            stopCompanionServices: async (companionId) => {
              if (typeof companionId !== 'string' || !companionId.trim()) throw invalid('Invalid companionId');
              const stopped = await onStopCompanionServices(companionId.trim());
              return { stopped: Array.isArray(stopped) ? stopped : [] };
            },
          }],
        ]);
      },
    },
    async start() {
      await refresh();
      if (pollMs > 0) {
        await files.startWatch();
        this.poller = setInterval(() => { if (!stopped) void withOperation({ op: 'directory scan' }, () => refresh({ incremental: true })).catch(onError); }, pollMs);
        this.poller.unref?.();
      }
    },
    /** The loaded runtimes: a restart tells from them which runs the next engine takes up (drain.mjs). */
    liveRuntimes() { return [...handles.values()].filter((handle) => !handle.closed); },
    /** Mark sessions queued for post-restart resume so observers (scheduler) wait before judging them. */
    setResuming(sessionIds) {
      resuming.clear();
      for (const id of sessionIds) if (typeof id === 'string' && id) resuming.add(id);
      publish();
    },
    /** Clear a session's post-restart resume marker once resumeAfterRestart finishes with it. */
    clearResuming(sessionId) {
      if (resuming.delete(sessionId)) publish();
    },
    async close() {
      stopped = true; clearInterval(this.poller);
      await Promise.allSettled([...probes.values()]);
      try { await Promise.all([...handles.values()].map((handle) => handle.close())); }
      finally { await files.close(); }
    },
  };
  return host;
}

export async function startSessionServer(options) {
  const serverId = options.serverId ?? randomUUID();
  // Each app request runs under its own label, for the stall log (perf-log.mjs).
  labelRequests(Server);
  surfaceErrorReasons(Server);
  const host = createSessionHost({ ...options, serverId });
  const server = createUnixServer(host, { path: options.socketPath, serverId, mode: 0o600, onError: options.onError,
    maxFrameLength: 32 * 1024 * 1024 });
  try { await host.start(); await server.start(); }
  catch (error) { await server.close().catch(() => {}); await host.close(); throw error; }
  let closing;
  let closingStep;
  return { host, server, serverId, get closingStep() { return closingStep; }, close: () => closing ??= (async () => {
    closingStep = 'socket server'; await server.close();
    closingStep = 'conversations'; await host.close();
  })() };
}
