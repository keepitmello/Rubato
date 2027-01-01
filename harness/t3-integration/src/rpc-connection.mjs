import { SessionClient } from '../../pi-server/src/client.mjs';
import { isAgyModel } from '../../pi-server/src/companion-agy.mjs';
import { controlCommandFor, rewriteSkillMentions } from './commands.mjs';
import { applySelectionOptions, serviceTierPrompts } from './model-catalog-order.mjs';
import { ROUTE_EFFORT_OPTION, piSelectionOptions } from './engine-route.mjs';
import { messageFingerprint } from '../../pi-runtime/features/conversation-rewind/rewind.mjs';
import { cacheFrom, cacheMoved, readSessionCache } from './session-state.mjs';
import { RESTART_NOTICE, T3_RESTART_CONTINUE_TEXT, isVisibleCustomMessage, sessionMessageFrom, sessionMessageId, textOf } from './events.mjs';
import { sameWords } from './backfill.mjs';
import { isBookkeepingTool } from './activity.mjs';
import { channelItem, createSaidEcho, saidEchoes } from './said-echo.mjs';
import { createCompanionStream } from './companion-thread.mjs';
import { readChildTranscript, TASK_ID } from './agents/transcript.mjs';

/**
 * One Pi RPC stream for upstream T3's Pi adapter (orchestrator V2), served by the shared
 * Rubato engine instead of a `pi --mode rpc` child. Each Rubato session already is a Pi
 * RPC worker behind the engine; this attaches to one and speaks the adapter's side of the
 * protocol (PiRpcConnection in packages/provider-pi/src/server/rpc.ts):
 *
 *   request(record)  correlated command → the engine's Control.command, its data back
 *   send(record)     fire-and-forget; its answer comes back as an id-less `response`
 *                    record on the event stream, in the order Pi would write it
 *   onRecord         every session event the engine publishes after we attached
 *   close()          detaches. The engine keeps the session and any running turn.
 *
 * Two Pi commands do not exist on an attached session and are answered here:
 * `new_session` creates one through the engine's Management service, `switch_session`
 * attaches to an existing one. A `pi --mode rpc` process starts inside a fresh session and
 * the adapter's first registration relies on that (its first command is `get_state`), so
 * the first command with nothing attached opens the thread's session: the one the thread
 * already ran in (`boundSession`, a conversation from before T3's V2 orchestrator or one
 * the inventory imported), or a new one. The native thread id the adapter keeps is the engine's
 * session id: `get_state` reports it as `sessionFile` (the field the adapter reads as
 * the id `switch_session` takes); Pi's real file path rides along as `rubatoSessionFile`.
 *
 * Two Rubato behaviors live in this stream, because the adapter decides from it:
 * - A turn stays open while the idle agent waits on a background completion that will
 *   wake it (decisions/t3-turn-held-on-awaited-wake.md): Pi's `agent_settled` is held while
 *   the engine names an awaited wake, a "Waiting on …" tool row says what for, and the
 *   wake's `agent_start` continues the same turn. A wait that ends without a wake lets the
 *   settle through after a grace; Stop ends it as interrupted.
 * - Rubato's controls typed in the composer (/name, /reload, /rewind N) are not prompts for
 *   Pi (commands.mjs CONTROL). /rewind sends Pi nothing: T3 reverts the turns, which rewinds
 *   the engine through the rollback below and drops the rows on every screen. Upstream's
 *   compact becomes Rubato's own /compact when the engine has it (the notes-mode cut), and
 *   the picker's reasoning effort and Fast reach Pi through `rubato_selection`, a record
 *   the adapter sends after its own model choice (pi-adapter-edits.mjs selectionRecord).
 * - A Stop can strand a steer Pi had not read yet. After the abort it is cleared from Pi's
 *   queue and its text comes back as a warning in the turn instead of surfacing inside an
 *   unrelated later turn (decisions/t3-queued-message-vs-steer.md).
 * - Segno's own conversation is a chat log (companion-thread.mjs): of its turns only the start and
 *   end of one T3 started, and a question waiting for the person, pass here; what Segno says with
 *   reply or say comes in as its own message (said-echo.mjs). A turn T3 did not start passes nothing,
 *   and a prompt sent while it runs waits for it to settle. A turn the person opened that ends with
 *   no reply stays open for the reminder Segno then gets, and ends with that turn.
 * - A restart does not end the turn. The engine says `restarting` on the session state while
 *   it lets running tool calls finish (pi-server drain.mjs); the turn shows a "Restarting
 *   Rubato" row, and when the engine's socket closes this stream attaches to the next engine,
 *   which continues the run, and goes on delivering it as the same turn. A prompt sent in the
 *   meantime goes to the next engine. When the app itself restarted, T3 sends its own
 *   continuation prompt; a session that is still running takes it as "show me the run" and
 *   gets no extra message.
 * - A run the engine started while T3 held no stream on the thread (a lead Segno opened, a
 *   scheduled run, team mail to a thread T3 let go idle) shows as an ordinary turn: the inventory
 *   sends ENGINE_RUN_TEXT (RubatoPiInventory.ts), T3 opens this stream for it as for any turn, and
 *   the prompt adopts the run instead of reaching Pi. From there it is the same turn as one the
 *   person started: thinking, tools and steering included.
 */
/** The active branch of a `get_entries` answer, root first. */
export function activeBranch({ entries, leafId } = {}) {
  const byId = new Map((Array.isArray(entries) ? entries : []).map((entry) => [entry.id, entry]));
  const branch = [];
  const seen = new Set();
  for (let id = leafId ?? null; id !== null && byId.has(id) && !seen.has(id); id = byId.get(id).parentId ?? null) {
    seen.add(id);
    branch.push(byId.get(id));
  }
  return branch.reverse();
}
/**
 * The cut T3 asks for as the engine names it. Upstream's Pi adapter names the first entry a
 * rollback or fork drops: the first user message of the earliest turn that goes. The engine
 * names what stays: the fingerprint of the last reply before that entry
 * (conversation-rewind findRewindTarget, session-link forkedHistory). No reply before it
 * keeps nothing.
 */
export function replyBefore(branch, entryId) {
  const at = branch.findIndex((entry) => entry.id === entryId);
  if (at < 0) throw new Error('That point is not on this conversation\'s current branch');
  const reply = branch.slice(0, at).findLast((entry) => entry.type === 'message' && entry.message?.role === 'assistant');
  // A suffix with a missing parent is not the start of the conversation. An empty keep list
  // tells the engine to rewind all the way to its first input, not just to this suffix.
  if (!reply && branch[0]?.parentId != null) throw new Error('The reply before that point is outside the available history');
  return reply ? messageFingerprint(reply.message) : null;
}

/**
 * The prompt a step rewind's "continue" sends through T3 (RubatoStepRewind.ts). T3 shows it
 * as the user's message; Pi gets no message and runs on from the step's tool results, so
 * every byte the model saw before stays as cached.
 */
export const STEP_CONTINUE_TEXT = 'Continue from the rewound step.';
/** The tool calls answered together with `toolCallId` (one assistant message), on the live branch. */
export function stepBatch(branch, toolCallId) {
  const reply = branch.find((entry) => entry.type === 'message' && entry.message?.role === 'assistant'
    && (entry.message.content ?? []).some((part) => part?.type === 'toolCall' && part.id === toolCallId));
  if (!reply) throw new Error('This step is not on the conversation\'s current branch');
  return reply.message.content.filter((part) => part?.type === 'toolCall' && typeof part.id === 'string').map((part) => part.id);
}

/** The wait that ended starts the agent's next run a moment later; the turn waits that long. */
export const AWAIT_POLL_MS = 2_000;
export const AWAIT_GRACE_MS = 3_000;
/** How long a turn of the person's that ended with no reply waits for the reminder's turn to start. */
export const REMINDER_GRACE_MS = 10_000;
export const AWAIT_TITLE = 'Waiting on background work';
/** The row a turn shows while the engine restarts under it. */
export const RESTART_TITLE = 'Restarting Rubato';
/** How long to keep trying to reach the next engine once the old one closed. */
export const RESTART_RECONNECT_MS = 90_000;
/** After the reattach, how long a run the engine should have continued may stay silent. */
export const RESTART_RESUME_GRACE_MS = 5_000;
export { T3_RESTART_CONTINUE_TEXT };
/** What the inventory sends a thread to show the run the engine started on its session; never reaches Pi. */
export const ENGINE_RUN_TEXT = 'Show the run Rubato started.';

/**
 * The engine session a native thread id names. The id is the session id itself; v0.1.70 and
 * v0.1.71 stored it joined to the thread's cwd (upstream's adapter resolved `sessionFile` against
 * the cwd), and threads that ran then still carry `<cwd>/<id>`. Session ids hold no path separator.
 */
export function engineSessionId(nativeId) {
  if (typeof nativeId !== 'string') return nativeId;
  const last = nativeId.split(/[\\/]/).at(-1);
  return last || nativeId;
}
/**
 * The events of a run to replay into a turn, without the messages the thread already shows (an
 * import or a backfill wrote them, or an earlier turn streamed them): each finished message whose
 * words the thread holds goes, with its start and updates. The message still being written, tool
 * runs and anything without words stay.
 */
export function unshownEvents(events, shownMessages) {
  const shown = new Map();
  for (const message of shownMessages ?? []) {
    const words = sameWords(message?.text);
    if (words) shown.set(words, (shown.get(words) ?? 0) + 1);
  }
  const kept = [];
  let group = null;
  for (const event of events) {
    if (event?.type === 'message_start') { if (group) kept.push(...group); group = [event]; continue; }
    if (event?.type === 'message_update' && group) { group.push(event); continue; }
    if (event?.type === 'message_end') {
      const words = sameWords(textOf(event.message));
      const count = shown.get(words) ?? 0;
      if (words && count > 0) { shown.set(words, count - 1); group = null; continue; }
      kept.push(...(group ?? []), event);
      group = null;
      continue;
    }
    if (group) { kept.push(...group); group = null; }
    kept.push(event);
  }
  if (group) kept.push(...group);
  return kept;
}
// 소켓이 끊기면 pi-client 는 이 문구들로 던진다. Windows named pipe 는 서버 전환 중
// ENOENT/EBUSY 를 던진다. 서버가 다시 떠도 이미 만들어 둔 클라이언트는 되살아나지 않으니,
// 붙잡고 있던 것을 버리고 새 연결로 다시 친다.
const TRANSPORT_FAILURE = /transport closed|not connected|ECONNREFUSED|ECONNRESET|EPIPE|EBUSY|connect ENOENT|\\\\\.\\pipe\\.*ENOENT|ENOENT.*\\\\\.\\pipe\\|socket (?:closed|hang)|DisconnectedError|Client is disconnected|not supported on Windows/i;
export function transportFailure(error) {
  // A server-side ENOENT/EBUSY (e.g. opening a file) is not a broken pipe.
  return error?.name !== 'ServerError' && (error?.name === 'DisconnectedError' ||
    TRANSPORT_FAILURE.test(String(error?.message ?? error)) || error?.message === 'No session is attached');
}
// Never replay input or a service-tier slash prompt: a lost answer does not
// establish that the engine never received it.
const SETUP_COMMANDS = new Set(['get_state', 'get_available_models', 'set_model', 'set_thinking_level', 'get_service_tier']);
/** Inputs that start or extend a run: during a restart they wait for the next engine. */
const RUN_INPUTS = new Set(['prompt', 'steer', 'follow_up', 'continue', 'compact']);
const nonempty = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
/** Pi's queued inputs in the order they were sent (`clear_queue` returns them by kind). */
export function queuedMessagesInOrder(state, cleared) {
  const byDelivery = {
    steer: [...(cleared?.steering ?? [])],
    followUp: [...(cleared?.followUp ?? [])],
  };
  const ordered = [];
  for (const pending of state?.requestTimeline?.pendingInputs ?? []) {
    const queue = byDelivery[pending?.delivery];
    if (queue?.length) ordered.push(queue.shift());
  }
  return [...ordered, ...byDelivery.steer, ...byDelivery.followUp]
    .filter((message) => typeof message === 'string' && message.trim());
}
/** How long a close waits on the engine's teardown before telling T3 the attachment is gone. */
const CLOSE_TEARDOWN_MS = 5_000;
export class RubatoRpcConnection {
  constructor(bridge, { threadId, cwd, onRecord, onClosed = () => {}, log = () => {},
    awaitTimings = { pollMs: AWAIT_POLL_MS, graceMs: AWAIT_GRACE_MS },
    restartTimings = { reconnectMs: RESTART_RECONNECT_MS, retryMs: 500, resumeGraceMs: RESTART_RESUME_GRACE_MS },
    closeTimings = { teardownMs: CLOSE_TEARDOWN_MS } }) {
    Object.assign(this, { bridge, threadId, cwd, onRecord, onClosed, log, awaitTimings, restartTimings, closeTimings });
    this.bound = undefined;
    // Inbound records in order, through the steps that may wait on the engine.
    this.inbound = Promise.resolve();
    // Session messages handed to T3 on this connection (sessionMessage).
    this.sessionMessages = new Set();
    // Last published snapshot per Rubato subagent (for T3's native subagent card & child threads).
    this.publishedSubagents = new Map();
    this.subagentTranscriptVersions = new Map();
    this.hold = null;
    this.waits = 0;
    this.strandedNotices = 0;
    // The engine restart this stream is carried across, if any (see the class comment).
    this.restart = null;
    this.restarts = 0;
    // The run going on now, from its agent_start (noteRun): a turn that adopts it replays it.
    this.run = null;
    // A run this stream asked for, a turn held open, or one carried across an engine restart is T3's.
    this.asked = false;
    // Segno's conversation (companion-thread.mjs); learned when the stream attaches to a session.
    this.companion = false;
    this.companionStream = createCompanionStream({ owned: () => this.asked || this.hold !== null || this.restart !== null });
    // Whether the turn T3 started got a reply, and whether it was already held for the reminder.
    this.turnReplied = false;
    this.turnReminded = false;
    // What Segno says with reply or say (said-echo.mjs).
    this.saidEcho = createSaidEcho({ threadId });
    this.sessionId = null;
    this.closed = false;
  }
  /** A client on the engine that listens now; the bridge's own connection starts one if none does. */
  async connectClient() {
    return this.bridge.viaInventory(() => new SessionClient({ ...this.bridge.descriptor,
      onError: (error) => this.log('client error', error) }).connect());
  }
  async open() {
    this.client = await this.connectClient();
    // A dead engine socket surfaces as `connected` turning false, or as a client that came back to
    // the next engine on the same socket without its attachment. Either way this stream moves to
    // the next engine, as it does after an announced restart: T3 keeps this runtime for the
    // thread's next turn (ProviderSessionManager reuses a live session), so closing it would leave
    // that turn on a dead stream ("No session is attached"). Only a next engine that never comes
    // closes it.
    this.watchdog = setInterval(() => {
      if (this.closed || this.reconnecting || !this.sessionId || this.attaching || !this.engineLost()) return;
      void this.reachNextEngine();
    }, 1000);
    this.watchdog.unref?.();
    return this;
  }
  async attach(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('A Rubato session id is required');
    if (this.sessionId === sessionId && this.unsubscribe) {
      if (this.engineLost()) await this.reachNextEngine();
      if (this.closed) throw new Error('Rubato connection is closed');
      return;
    }
    this.attaching = true;
    try {
      try { await this.bindSession(sessionId); }
      catch (error) {
        if (this.closed || !transportFailure(error)) throw error;
        // Registration can lose its pipe between open, attach and subscribe.
        // Repeat only that binding, never create another conversation.
        await this.client.abandon?.().catch(() => {});
        this.sessionId = null;
        this.unsubscribe = undefined;
        const client = await this.connectClient();
        if (this.closed) {
          await client.close().catch(() => {});
          throw new Error('Rubato connection is closed');
        }
        this.client = client;
        await this.bindSession(sessionId);
      }
    } finally { this.attaching = false; }
  }
  async bindSession(sessionId) {
    await this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.sessionId) await this.client.detach().catch(() => {});
    this.sessionId = null;
    // What the engine ran on this session while no stream watched it reaches the thread first, so it
    // stands before what this attach brings (bridge backfillThread, backfill.mjs).
    await this.bridge.backfillThread?.(this.threadId, sessionId)?.catch?.((error) => this.log('backfill failed', error));
    // Segno's own conversation is a chat log (companion-thread.mjs).
    this.companion = await this.bridge.companionSession?.(sessionId, { waitForMark: false }) === true;
    if (this.companion) this.notePushRoom(sessionId);
    await this.client.attach(sessionId);
    this.sessionId = sessionId;
    this.runtimeId = undefined;
    this.sequence = 0;
    // What Pi runs with is the session's: ask again rather than carry the last one over.
    this.thinkingLevel = undefined;
    this.fastMode = undefined;
    this.compactCommand = undefined;
    this.model = null;
    this.fold = this.bridge.stateFor?.(this.threadId, sessionId);
    try { this.unsubscribe = await this.client.subscribeSession((state) => this.onState(state)); }
    catch (error) {
      this.sessionId = null;
      await this.client.detach().catch(() => {});
      throw error;
    }
    this.bridge.claimed.add(sessionId);
    void this.refreshCache();
    // A name given while T3 was away (the CLI, a turn T3 did not watch) shows on attach.
    this.command({ type: 'get_state' }).then((state) => {
      if (typeof state?.sessionName === 'string' && state.sessionName.trim()) this.mirrorTitle(state.sessionName.trim());
    }, () => {});
  }
  mirrorTitle(name) {
    Promise.resolve(this.bridge.sessionTitle?.(this.threadId, name))
      .catch((error) => this.log('title mirror failed', error));
  }
  /** The prompt cache behind the context ring and the sidebar capsule (session-state.mjs). */
  async refreshCache() {
    if (!this.fold || this.cacheRefresh) return;
    this.cacheRefresh = (async () => {
      try {
        const cache = cacheFrom(await readSessionCache(this, this.sessionId, this.companion));
        if (cache?.sessionId !== this.sessionId) return;
        this.fold?.setCache(cache);
        this.bridge.rememberWarmth?.(this.threadId, cache);
      } catch { /* an engine without the warmer leaves the ring as it was */ }
    })().finally(() => { this.cacheRefresh = undefined; });
  }
  /**
   * The session's agents as the engine holds them now, into the Agents panel's rows. The engine
   * sends them only when one changes, and keeps its last few hundred records: an agent that
   * finished while T3 had let this stream go (after its idle window), or whose change the buffer
   * dropped before this stream attached, would read as working for good.
   */
  async refreshTasks() {
    const asked = this.sessionId;
    if (!this.fold || !asked) return;
    let data;
    try { data = await this.command({ type: 'get_task_snapshot' }); } catch { return; } // an older engine: the next change tells
    if (this.closed || this.sessionId !== asked || !Array.isArray(data?.tasks)) return;
    this.fold?.feed({ type: 'extension_event', name: 'rubato.task.updated', data });
    this.publishSubagents();
  }
  /**
   * Emits `rubato_subagent` records for changed Rubato agents/team members so T3's V2
   * adapter projects them as native subagent cards and clickable child threads on PC & mobile.
   */
  publishSubagents() {
    if (this.closed || !this.fold) return;
    for (const row of this.fold.agents.values()) {
      if (!row || typeof row.taskId !== 'string' || row.taskType === 'local_workflow') continue;
      const progress = nonempty(row.activity) ?? (nonempty(row.lastToolName) ? `▸ ${row.lastToolName.trim()}` : undefined);
      const fingerprint = JSON.stringify([
        row.status, row.title ?? row.label ?? null, row.memberName ?? null, row.model ?? null,
        row.effort ?? null, progress ?? null, row.result ?? null, row.error ?? null, row.completedAt ?? null,
      ]);
      if (this.publishedSubagents.get(row.taskId) === fingerprint) continue;
      this.publishedSubagents.set(row.taskId, fingerprint);
      const record = {
        type: 'rubato_subagent',
        taskId: row.taskId,
        ...(row.spawnToolCallId ? { spawnToolCallId: row.spawnToolCallId } : {}),
        ...(row.title ? { title: row.title } : {}),
        ...(row.label ? { label: row.label } : {}),
        ...(row.memberName ? { memberName: row.memberName } : {}),
        ...(row.role ? { role: row.role } : {}),
        ...(row.parentAgentId ? { parentAgentId: row.parentAgentId } : {}),
        ...(row.workflowName ? { workflowName: row.workflowName } : {}),
        ...(row.model ? { model: row.model } : {}),
        ...(row.effort ? { effort: row.effort } : {}),
        status: row.status ?? 'running',
        ...(progress ? { progress } : {}),
        ...(row.result ? { result: row.result } : {}),
        ...(row.error ? { error: row.error } : {}),
        ...(row.startedAt ? { startedAt: row.startedAt } : {}),
        ...(row.completedAt ? { completedAt: row.completedAt } : {}),
      };
      this.emit(record);
      if (TASK_ID.test(row.taskId)) {
        void this.publishSubagentTranscript(record);
      }
    }
  }
  async publishSubagentTranscript(baseRecord) {
    if (this.closed || !this.cwd) return;
    try {
      const prevVersion = this.subagentTranscriptVersions.get(baseRecord.taskId);
      const data = await readChildTranscript({ cwd: this.cwd, taskId: baseRecord.taskId, version: prevVersion });
      if (this.closed || !data || data.unchanged || !Array.isArray(data.items) || data.items.length === 0) return;
      if (data.version) this.subagentTranscriptVersions.set(baseRecord.taskId, data.version);
      const transcript = [];
      let index = 0;
      for (const item of data.items) {
        const id = `${baseRecord.taskId}:t:${index++}`;
        if (item.kind === 'user' || item.kind === 'assistant') {
          if (typeof item.text === 'string' && item.text.trim()) {
            transcript.push({ kind: item.kind, id, text: item.text });
          }
        } else if (item.kind === 'tool') {
          transcript.push({
            kind: 'tool',
            id: item.callId ? `${baseRecord.taskId}:tool:${item.callId}` : id,
            toolName: item.name ?? item.title ?? 'tool',
            ...(item.input !== undefined ? { input: item.input } : {}),
            ...(typeof item.output === 'string' ? { output: item.output } : {}),
            ...(item.isError ? { isError: true } : {}),
          });
        }
      }
      if (transcript.length > 0 && !this.closed) {
        this.emit({ ...baseRecord, transcript });
      }
    } catch { /* child session file may not exist yet or belong to an in-memory test */ }
  }
  onState(state) {
    if (this.closed || !state) return;
    if (this.runtimeId === undefined) {
      // What the session did before we attached is history, not this stream. The session
      // state still reads it (a GUI restart reattaching keeps its agents and Speed Index).
      this.runtimeId = state.runtimeId;
      this.sequence = state.sequence ?? 0;
      this.run = null;
      // Segno's session running a turn now: not this stream's, so it passes nothing.
      if (this.companion) this.companionStream.attached(state.status === 'running');
      for (const record of state.events ?? []) {
        this.fold?.feed(record.event); this.sessionMessage(record.event); this.saidMessage(record.event);
        if (!this.companion) this.noteRun(record.event);
      }
      // A run whose start the engine no longer holds is still the run going on: what comes next is part of it.
      if (state.status !== 'running') this.run = null;
      else if (!this.companion) this.run ??= [{ type: 'agent_start' }];
      this.runWoke = false;
      if (state.restarting === true) this.beginRestart(state);
      void this.refreshTasks();
      return;
    }
    if (state.runtimeId !== this.runtimeId) {
      // The engine reloaded the session under a new worker; its sequence starts over.
      // After a restart that is the next engine, and everything it published is the run it
      // continued.
      this.runtimeId = state.runtimeId;
      this.sequence = 0;
      void this.refreshTasks();
    }
    const records = (state.events ?? []).filter((record) => record.sequence > this.sequence);
    if (records.length && records[0].sequence !== this.sequence + 1) {
      this.log('events skipped', `${this.sessionId} ${this.sequence}→${records[0].sequence}`);
      void this.refreshTasks();
    }
    for (const record of records) {
      this.sequence = record.sequence;
      if (this.resumeWatch && record.event?.type === 'agent_start') this.resumeWatch.resumed = true;
      // A run that ends during the drain is not one the next engine has to continue.
      if (this.restart && !this.restart.reattached && record.event?.type === 'agent_settled') this.restart.inTurn = false;
      this.deliver(record.event);
    }
    if (state.restarting === true) this.beginRestart(state);
    if (state.status === 'unloaded' || state.status === 'error')
      void this.close(new Error(`Rubato session ${this.sessionId} ${state.status === 'error' ? 'failed' : 'was unloaded'}`));
  }
  /**
   * The engine is restarting (pi-server drain.mjs). A running turn shows a row until the next
   * engine has it; inputs for a new run wait for that engine (command()).
   */
  beginRestart(state) {
    if (this.restart || this.closed) return;
    const restart = this.restart = { id: `rubato-restart:${this.sessionId}:${++this.restarts}`,
      inTurn: state.status === 'running', shown: false, ended: false, resumed: false };
    restart.ready = new Promise((resolve) => { restart.resolve = resolve; });
    this.enqueue(() => {
      // Segno's thread is a chat log (companion-thread.mjs): no restart row there.
      if (this.restart !== restart || !(restart.inTurn || this.hold) || this.companion) return;
      restart.shown = true;
      const row = { toolCallId: restart.id, toolName: RESTART_TITLE, args: {} };
      this.emit({ type: 'tool_execution_start', ...row });
      this.emit({ type: 'tool_execution_update', ...row, partialResult: { content: [{ type: 'text',
        text: 'Rubato is restarting. Running tool calls finish first, then this turn continues on the new engine.' }] } });
    });
  }
  /** Whether the engine this stream attached to is gone: its socket closed, or its attachment lost. */
  engineLost() {
    if (!this.client?.client) return false;
    const client = this.client.client;
    return !client.connected || Boolean(this.sessionId && 'attachment' in client && !client.attachment);
  }
  /** An engine that went away without announcing a restart (a crash, a stop without drain): the same path. */
  reachNextEngine() {
    if (!this.restart) this.beginRestart({ status: this.run ? 'running' : 'idle' });
    return this.reconnect();
  }
  /** The old engine closed: attach this stream's session on the next one, which continues the run. */
  reconnect() {
    if (this.reconnecting) return this.reconnecting;
    const restart = this.restart;
    let failure;
    this.reconnecting = (async () => {
      const stale = this.client;
      this.unsubscribe = undefined;
      await stale?.abandon?.().catch(() => {});
      const deadline = Date.now() + this.restartTimings.reconnectMs;
      while (!this.closed) {
        try {
          const client = await this.connectClient();
          try {
            if (this.closed) throw new Error('Rubato connection is closed');
            await client.attach(this.sessionId);
            // A no from before the restart may have come from an engine too busy to list.
            if (!this.companion && await this.bridge.companionSession?.(this.sessionId, { waitForMark: false }) === true) {
              this.companion = true;
              this.notePushRoom(this.sessionId);
              this.companionStream.attached(false);
            }
            if (this.closed) throw new Error('Rubato connection is closed');
            // From here on, a run the next engine continued shows itself by its agent_start.
            restart.reattached = true;
            if (restart.inTurn) this.resumeWatch = restart;
            this.thinkingLevel = undefined;
            this.fastMode = undefined;
            this.client = client;
            this.unsubscribe = await client.subscribeSession((state) => this.onState(state));
          } catch (error) { await client.close?.().catch(() => {}); throw error; }
          return true;
        } catch (error) {
          failure = error;
          if (this.closed || Date.now() >= deadline) break;
          await new Promise((resolve) => setTimeout(resolve, this.restartTimings.retryMs));
        }
      }
      if (!this.closed) this.log('restart reconnect failed', failure);
      return false;
    })().then(async (reattached) => {
      if (!reattached) {
        await this.close(new Error(`Rubato restarted, but this conversation could not reach the new engine: ${failure?.message ?? 'closed'}`));
        return;
      }
      this.endRestart(restart);
    }).finally(() => { this.reconnecting = undefined; });
    return this.reconnecting;
  }
  /** The next engine has the session: close the row, and make sure the run it took up is moving. */
  endRestart(restart) {
    if (this.restart !== restart) return;
    this.restart = null;
    restart.resolve();
    this.enqueue(() => this.endRestartRow(restart, 'continued'));
    // A turn held on an awaited wake is the hold's to end. A run the engine should have
    // continued must show that it did, or the turn would wait forever.
    if (!restart.inTurn) return;
    const check = setTimeout(() => {
      this.enqueue(async () => {
        if (this.resumeWatch === restart) this.resumeWatch = null;
        if (this.closed || restart.resumed || this.hold) return;
        let state;
        try { state = await this.client.command({ type: 'get_state' }); } catch { state = null; }
        if (state && (state.isStreaming || state.isCompacting || Number(state.pendingMessageCount) > 0)) return;
        await this.close(new Error('Rubato restarted, but the new engine did not pick up this reply'));
      });
    }, this.restartTimings.resumeGraceMs);
    check.unref?.();
  }
  endRestartRow(restart, outcome) {
    if (!restart.shown || restart.ended) return;
    restart.ended = true;
    this.emit({ type: 'tool_execution_end', toolCallId: restart.id, toolName: RESTART_TITLE, args: {}, isError: false,
      result: { content: [{ type: 'text', text: outcome === 'continued'
        ? 'Rubato restarted; this turn continues.' : 'The turn ended before Rubato restarted.' }] } });
  }
  /** Inputs wait while the engine restarts: nothing reaches a closed engine, and a new run starts on the next one. */
  async engineReady(type) {
    if (this.reconnecting) await this.reconnecting;
    if (this.restart && RUN_INPUTS.has(type)) await this.restart.ready;
    if (RUN_INPUTS.has(type)) {
      // A turn of Segno's the person never sees takes their message as a steer (T3 sends every
      // prompt with streamingBehavior steer) and goes on as their turn (companion-thread.mjs).
      // Anything else (a compact, a rewind's continue) waits for that turn to end.
      if (this.companion && !((type === 'prompt' || type === 'steer') && this.joinCompanionTurn())) await this.companionStream.idle();
      this.asked = true;
    }
    if (this.closed) throw new Error('Rubato connection is closed');
  }
  /** The person's message joins Segno's own turn: it opens in the thread the way their own turn does. */
  joinCompanionTurn() {
    if (!this.companionStream.join()) return false;
    this.turnReplied = false; this.turnReminded = false;
    this.enqueue(() => this.process({ type: 'agent_start' }));
    return true;
  }
  /** The run going on now, from its start: what a turn that adopts it shows first. */
  noteRun(event) {
    if (event?.type === 'agent_start') this.run = [event];
    else if (event?.type === 'agent_settled') this.run = null;
    else if (this.run) {
      this.run.push(event);
      // Live text deltas are most of a long run; the replay keeps its start and its latest part.
      if (this.run.length > 2000) this.run.splice(1, this.run.length - 1500);
    }
  }
  /**
   * T3 restarted and sent its continuation prompt. A session still running gets no extra
   * message: the turn adopts the run, starting with what it did while the app was away.
   */
  async adoptRunningRun() {
    let state;
    try { state = await this.client.command({ type: 'get_state' }); } catch { return false; }
    if (!state?.isStreaming) return false;
    // A run that started live with no turn open reached the adapter as a wake, which it keeps
    // and hands to this turn itself; a replay would show it twice.
    const run = this.runWoke ? [] : this.run ?? [];
    this.run = null;
    const shown = run.length ? await Promise.resolve(this.bridge.projectedThread?.(this.threadId)).catch(() => null) : null;
    const replay = unshownEvents(run, shown?.messages);
    if (this.companion) this.companionStream.adopt();
    for (const event of replay) this.enqueue(() => this.process(event));
    return true;
  }
  /**
   * A message another conversation sent into this session shows in the thread as that agent's
   * message (V1 appendSessionMessage). Upstream's Pi adapter would otherwise turn `display: true`
   * custom messages into raw `system_notice` rows carrying the model envelope, so `process` gates
   * custom messages through `isVisibleCustomMessage` while T3 writes the clean bubble here.
   */
  sessionMessage(event) {
    // A companion keeps the person's Telegram messages, but never another agent or a wake.
    const message = event?.type === 'message_end'
      ? event.message
      : event?.type === 'extension_event' && event.name === 'rubato.session-link.steered'
        ? event.data?.message
        : null;
    if (!message) return;
    let item;
    try { item = this.companion ? channelItem(message, this.threadId) : sessionMessageFrom(message, this.threadId); } catch { return; }
    if (!item || this.sessionMessages.has(item.id) || !this.bridge.appendSessionMessage) return;
    this.sessionMessages.add(item.id);
    Promise.resolve(this.bridge.appendSessionMessage(this.threadId, item)).catch((error) => {
      this.sessionMessages.delete(item.id);
      this.log('session message not written', error);
    });
  }
  /**
   * The same from a stored message list (the adapter's backfill, get_messages): what Segno said
   * while no stream watched, under the id the live stream would have used, so a message already in
   * the thread is not written twice.
   */
  backfillSaidEchoes(messages) {
    for (const message of messages ?? []) this.appendEcho(channelItem(message, this.threadId));
    for (const item of saidEchoes(messages, this.threadId).values()) this.appendEcho(item);
  }
  /** What Segno says with reply or say, written into the thread as its own message. */
  saidMessage(event) {
    const item = this.saidEcho.accept(event);
    if (item && this.companionStream.inTurn) this.turnReplied = true;
    this.appendEcho(item);
    // Live words only (a backfill is history): the phone hears them as a message (push/service.mjs).
    if (item && this.companion && this.bridge.push) {
      void Promise.resolve(this.bridge.push.companionSaid({ id: item.id, threadId: this.threadId,
        companionId: this.bridge.companionIdOf?.(this.sessionId) ?? undefined, text: item.text, ...(item.context?.records?.[0]?.payload?.urgency && { urgency: item.context.records[0].payload.urgency }), at: Date.parse(item.createdAt) }))
        .catch((error) => this.log('companion message not pushed', error));
    }
  }
  /** Tells push this thread is a companion's room, so its runs are not thread alerts. */
  notePushRoom(sessionId) {
    try { this.bridge.push?.companionRoom(this.threadId, this.bridge.companionIdOf?.(sessionId) ?? 'segno'); }
    catch (error) { this.log('push room not noted', error); }
  }
  /** One echo into the thread, once per id on this connection. */
  appendEcho(item) {
    if (!item || this.sessionMessages.has(item.id) || !this.bridge.appendSessionMessage) return;
    this.sessionMessages.add(item.id);
    Promise.resolve(this.bridge.appendSessionMessage(this.threadId, item)).catch((error) => {
      this.sessionMessages.delete(item.id);
      this.log('said message not written', error);
    });
  }
  deliver(event) {
    // The Agents panel, Speed Index and cache read the engine's own records, not the
    // rows this stream turns them into.
    this.fold?.feed(event);
    this.publishSubagents();
    this.sessionMessage(event);
    this.saidMessage(event);
    if (cacheMoved(event)) void this.refreshCache();
    // Rubato's title extension names the session from its topic; the thread shows that name
    // (V1 mirrorSessionTitle). A name T3 itself set comes back equal and changes nothing.
    if (event?.type === 'session_info_changed' && typeof event.name === 'string' && event.name.trim())
      this.mirrorTitle(event.name.trim());
    for (const shown of this.companion ? this.companionStream.accept(event) : [event]) {
      // A turn T3 starts fresh (not one held for the reminder) waits for its own reply.
      if (shown?.type === 'agent_start' && this.companion && !this.hold) { this.turnReplied = false; this.turnReminded = false; }
      if (shown?.type === 'agent_start') this.runWoke = !this.asked;
      if (shown?.type === 'agent_settled') this.asked = false;
      this.noteRun(shown);
      this.enqueue(() => this.process(shown));
    }
  }
  enqueue(step) {
    this.inbound = this.inbound.then(step).catch((error) => this.log('inbound step failed', error));
    return this.inbound;
  }
  emit(event) { if (!this.closed) this.onRecord(event); }
  async process(event) {
    if (event?.type === 'message_end' && event?.message?.customType === 'rubato-plain-reply') {
      this.emit({ type: 'rubato_replace_last_assistant' });
      return;
    }
    if (!isVisibleCustomMessage(event?.message)) return;
    if (event?.type === 'agent_start') {
      this.replyFailed = false;
      this.goalBlocked = false;
    }
    if (event?.type === 'message_end' && event.message?.role === 'assistant') {
      this.replyFailed = ['error', 'aborted'].includes(event.message.stopReason);
    }
    if (event?.type === 'tool_execution_end' && event.toolName === 'update_goal' && !event.isError) {
      this.goalBlocked = event.result?.details?.goal?.status === 'blocked';
    }
    // A turn that ends while the engine restarts (it finished, or Stop) closes its restart row first.
    if (event?.type === 'agent_settled' && this.restart?.shown && !this.restart.ended) this.endRestartRow(this.restart, this.restart.reattached ? 'continued' : 'finished');
    if (event?.type === 'agent_settled') {
      // A Stop's cleanup writes into the turn, so it goes ahead of the settle that ends it.
      if (this.aborting) await this.aborting.catch(() => {});
      if (this.hold) return; // already waiting; the newer settle changes nothing
      if (event.aborted === true || this.stopping) { this.emit(event); return; }
      if (this.companion) {
        // The person's turn ended with no reply: Segno is reminded once (companion-home's reply
        // wait) and the reminder's turn goes on as this one, so the reply lands in it and its end is
        // what notifies. A turn that still said nothing to the person ends as stopped, not finished:
        // only Segno's words may buzz the phone (T3 notifies a finished run, not a stopped one).
        if (this.turnReplied || this.closed) { this.emit(event); return; }
        if (this.turnReminded) { this.emit({ ...event, aborted: true }); return; }
        this.turnReminded = true;
        this.hold = { settled: event, id: `rubato-reminder:${this.sessionId}:${++this.waits}`, detail: null, hidden: true };
        this.hold.timer = setTimeout(() => { this.enqueue(() => {
          if (!this.hold?.hidden) return;
          const hold = this.endHold(false);
          if (hold) this.emit({ ...hold.settled, aborted: true });
        }); }, this.awaitTimings.reminderMs ?? REMINDER_GRACE_MS);
        this.hold.timer.unref?.();
        return;
      }
      const labels = await this.awaitedLabels();
      if (labels.length === 0 || this.closed) { this.emit(event); return; }
      this.hold = { settled: event, id: `rubato-wait:${this.sessionId}:${++this.waits}`, detail: null };
      this.showHold(this.hold, labels);
      this.scheduleHoldCheck(this.hold, this.awaitTimings.pollMs);
      return;
    }
    if (event?.type === 'agent_start' && this.hold) this.endHold(false);
    // Surface Rubato's `todo` checklist as a dedicated record so T3 updates its native plan UI
    // while keeping `todo` out of the ordinary tool work log.
    if (event?.type === 'tool_execution_end' && event.toolName === 'todo' && !event.isError && Array.isArray(event.result?.details?.phases)) {
      this.emit({ type: 'rubato_todo', toolCallId: event.toolCallId, result: event.result });
    }
    // The agent's own records (context notes, task list, tool search) are not work the person
    // asked for: the turn's work summary leaves them out, as V1's work log did.
    if (/^tool_execution_(start|update|end)$/.test(event?.type ?? '') && isBookkeepingTool(event.toolName)) return;
    this.emit(event);
  }
  async awaitedLabels() {
    let labels = [];
    try {
      const answer = await this.command({ type: 'get_awaited_wakes' });
      const items = Array.isArray(answer?.items) ? answer.items : [];
      labels = [...new Set(items.map((item) => nonempty(item?.description) || nonempty(item?.id)).filter(Boolean))];
    } catch { /* The terminal extension can be absent. */ }
    if (!this.bridge.isPeerDelegation) return labels;
    // A peer caller follows the original T3 run. Keep it open across Pi's internal
    // turns, including the gap between a child's terminal event and its wake.
    // Idle watches, long-lived servers and cache warming keep a runtime loaded
    // but don't owe the caller another answer.
    try {
      this.peerDelegation ??= await this.bridge.isPeerDelegation(this.threadId);
      if (!this.peerDelegation) return labels;
      if (this.replyFailed || this.goalBlocked) return [];
      if (labels.length) return labels;
      const work = await this.command({ type: 'get_pending_work' });
      if (work?.active > 0 || work?.undelivered > 0 || work?.taskStatusUnknown) return ['background work'];
      if (work?.goal > 0) return ['goal continuation'];
    } catch {
      if (!this.closed && !this.engineLost()) return labels.length ? labels : ['background work'];
    }
    return [];
  }
  showHold(hold, labels) {
    const detail = labels.join(' · ');
    if (hold.detail === detail) return;
    const started = hold.detail === null;
    hold.detail = detail;
    const row = { toolCallId: hold.id, toolName: AWAIT_TITLE, args: { waitingOn: detail } };
    if (started) this.emit({ type: 'tool_execution_start', ...row });
    this.emit({ type: 'tool_execution_update', ...row,
      partialResult: { content: [{ type: 'text', text: `Waiting on ${detail}` }] } });
  }
  scheduleHoldCheck(hold, ms) {
    clearTimeout(hold.timer);
    hold.timer = setTimeout(() => { this.enqueue(() => this.checkHold(hold)); }, ms);
    hold.timer.unref?.();
  }
  async checkHold(hold) {
    if (this.hold !== hold || this.closed) return;
    const labels = await this.awaitedLabels();
    if (this.hold !== hold) return;
    if (labels.length > 0) {
      hold.emptySince = undefined;
      this.showHold(hold, labels);
      this.scheduleHoldCheck(hold, this.awaitTimings.pollMs);
      return;
    }
    if (hold.emptySince === undefined) {
      hold.emptySince = Date.now();
      this.scheduleHoldCheck(hold, this.awaitTimings.graceMs);
      return;
    }
    this.endHold(false);
    this.emit(hold.settled);
  }
  /** Closes the wait row; the turn carries on (a wake) or the caller lets the settle through. */
  endHold(interrupted) {
    const hold = this.hold;
    if (!hold) return null;
    clearTimeout(hold.timer);
    this.hold = null;
    if (hold.hidden) return hold;
    this.emit({ type: 'tool_execution_end', toolCallId: hold.id, toolName: AWAIT_TITLE, args: { waitingOn: hold.detail },
      isError: interrupted, result: { content: [{ type: 'text', text: `${interrupted ? 'Stopped waiting' : 'Waited'} on ${hold.detail}` }] } });
    return hold;
  }
  /** Stop: abort, hand back what Pi never read, and end a held wait as interrupted. */
  async abort(record) {
    this.stopping = true;
    const aborting = (async () => {
      const result = await this.command(record);
      await this.returnStranded();
      return result;
    })();
    this.aborting = aborting;
    try { return await aborting; }
    finally {
      if (this.aborting === aborting) this.aborting = undefined;
      await this.enqueue(() => {
        this.stopping = false;
        const hold = this.endHold(true);
        if (hold) this.emit({ ...hold.settled, aborted: true });
      });
    }
  }
  async returnStranded() {
    let state;
    try { state = await this.command({ type: 'get_state' }); } catch { return; }
    if (!state || state.isStreaming || state.isCompacting || !(Number(state.pendingMessageCount) > 0)) return;
    const cleared = await this.command({ type: 'clear_queue' }).catch(() => null);
    const messages = queuedMessagesInOrder(state, cleared);
    if (messages.length === 0) return;
    // Straight out, not queued: the settle this Stop caused waits in the queue for this step.
    this.emit({ type: 'extension_ui_request', id: `rubato-stranded:${this.sessionId}:${++this.strandedNotices}`,
      method: 'notify', notifyType: 'warning',
      message: `${messages.length} message${messages.length === 1 ? '' : 's'} never reached the model before the turn stopped:\n${
        messages.map((text, index) => `${index + 1}. ${text}`).join('\n')}` });
  }
  /** The session this thread already runs in, asked once per connection; null when none. */
  async boundSession() {
    if (this.bound !== undefined) return this.bound;
    let bound = null;
    try { bound = (await this.bridge.boundSession?.(this.threadId)) ?? null; }
    catch (error) { this.log('binding lookup failed', error); throw error; }
    const serverId = this.bridge.descriptor?.serverId;
    // A cursor from another engine profile names a session this engine does not have.
    if (bound && bound.serverId && serverId && bound.serverId !== serverId) {
      this.log('binding from another engine ignored', `${this.threadId} ${bound.serverId}`);
      bound = null;
    }
    this.bound = bound?.sessionId ?? null;
    return this.bound;
  }
  async createSession() {
    const systemPrompt = this.bridge.pendingPrompts.get(this.threadId);
    const created = await this.bridge.viaInventory((client) => client.create({
      cwd: this.cwd, ...(systemPrompt ? { systemPrompt } : {}) }), { replay: false });
    this.bridge.pendingPrompts.delete(this.threadId);
    return created.sessionId;
  }
  async openThreadSession() {
    this.opening ??= (async () => {
      const bound = await this.boundSession();
      if (bound) {
        try {
          await this.attach(bound);
          // Its history is already in the model's context: T3's handoff of the same
          // messages is answered as delivered (RubatoPiDriver injectHistory).
          this.bridge.resumedSessions?.add(bound);
          return;
        } catch (error) {
          if (error?.code !== 'session_not_found' && !/^(Unknown session|Session was not found)$/i.test(error?.message)) throw error;
          // A conversation the engine no longer has: start over, and T3's handoff
          // carries the history in the first prompt as it does for any provider.
          this.log('bound session unavailable', `${this.threadId} ${bound} ${error?.message ?? error}`);
        }
      }
      await this.attach(await this.createSession());
    })().finally(() => { this.opening = undefined; });
    return this.opening;
  }
  async setupCommand(command) {
    const client = this.client;
    try { return await client.command(command); }
    catch (error) {
      if (this.closed || !this.sessionId || !transportFailure(error)) throw error;
      if (client === this.client) await this.reachNextEngine();
      else if (this.reconnecting) await this.reconnecting;
      if (this.closed) throw error;
      return this.client.command(command);
    }
  }
  async command(record) {
    if (this.closed) throw new Error('Rubato connection is closed');
    await this.engineReady(record?.type);
    // The engine went away since the watchdog last looked: reach the next one before sending.
    if (this.sessionId && this.engineLost()) {
      await this.reachNextEngine();
      if (this.closed) throw new Error('Rubato connection is closed');
    }
    if (!this.sessionId) await this.openThreadSession();
    const { id: _id, rubatoAppText, rubatoAppMessageId, rubatoOrigin, rubatoSessionDelivery, ...command } = record;
    // A queued (or promoted-to-steer) inter-session message held by T3's queue delivers back to Pi
    // through session-link's DELIVER_REQUEST so Pi persists its canonical `rubato-session-message`
    // envelope and messageId instead of a plain user message.
    if ((command.type === 'prompt' || command.type === 'steer') && rubatoSessionDelivery && typeof rubatoSessionDelivery === 'object') {
      const dedupeId = typeof rubatoSessionDelivery.messageId === 'string' && rubatoSessionDelivery.messageId
        ? sessionMessageId(this.threadId, rubatoSessionDelivery.messageId)
        : null;
      if (dedupeId) this.sessionMessages.add(dedupeId);
      const steerMode = command.type === 'steer' || command.streamingBehavior === 'steer';
      const data = {
        ...rubatoSessionDelivery,
        ...(steerMode ? { mode: 'steer' } : {}),
      };
      try {
        const result = await this.client.command({ type: 'deliver_session_message', data });
        return { disposition: result?.duplicate === true ? 'handled' : 'started' };
      } catch (error) {
        if (dedupeId) this.sessionMessages.delete(dedupeId);
        if (RUN_INPUTS.has(command.type)) this.asked = false;
        throw error;
      }
    }
    // The app's id rides along, so the room's rewind finds this prompt by id, not by its words.
    if (this.companion && command.type === 'prompt' && typeof rubatoAppMessageId === 'string')
      command.rubatoAppMessageId = rubatoAppMessageId;
    // Only the step-rewind continue route's own message (it marks the thread right before it
    // sends): the same words typed by hand stay a prompt, and any other prompt drops the mark.
    if (command.type === 'prompt') {
      const continuing = this.bridge.stepContinues?.delete(this.threadId)
        && command.message === STEP_CONTINUE_TEXT && !command.images?.length;
      if (continuing) {
        // Resume / step-rewind continue: pass `resume: true` so interrupted turns (aborted/error/user/unanswered toolCall)
        // continue cleanly instead of failing with "Only a conversation that stops at a tool result can continue without a message".
        const answer = await this.client.command({ type: 'continue', resume: true });
        if (answer?.continued === false) {
          this.asked = false;
          await this.bridge.backfillThread?.(this.threadId, this.sessionId, { everyHole: true })?.catch?.((error) => this.log('backfill failed', error));
          for (const event of [{ type: 'agent_start' }, { type: 'agent_settled' }]) this.enqueue(() => this.process(event));
        }
        return { disposition: 'started' };
      }
      // T3's continuation after an app restart, as the adapter marked it (pi-adapter-edits.mjs), never
      // by its words: a person may type them. A run still going takes it up; an idle session gets it
      // as the app's notice, kept on the stored message, so nobody reads it as the person's approval.
      // An app built before that mark sends it unmarked; the person's own prompts always carry the
      // app original (`rubatoAppText`), so only an unmarked one without it still goes by its opening.
      const restart = rubatoOrigin === 'restart' || (rubatoOrigin === undefined && rubatoAppText === undefined
        && typeof command.message === 'string' && command.message.includes(T3_RESTART_CONTINUE_TEXT));
      if (restart && typeof command.message === 'string') {
        if (!command.images?.length && await this.adoptRunningRun()) return { disposition: 'started' };
        command.message = `${RESTART_NOTICE}\n\n${command.message}`;
        command.rubatoOrigin = 'restart';
      } else if (typeof rubatoAppText === 'string') {
        // Typed by the person in the app: stored as theirs, so later readers need not guess by words.
        command.rubatoOrigin = 'person';
        // Restore the original, not provider-expanded attachments or skills.
        // The input lifecycle stores only a boolean when the text is unchanged.
        command.rubatoAppText = rubatoAppText;
      }
      if (this.bridge.engineRunShows?.delete(this.threadId) && command.message === ENGINE_RUN_TEXT && !command.images?.length) {
        // The engine's run, not a message for Pi. One that ended before the turn opened goes into the
        // thread as stored messages, and its turn ends at once.
        if (await this.adoptRunningRun()) return { disposition: 'started' };
        this.asked = false;
        await this.bridge.backfillThread?.(this.threadId, this.sessionId, { everyHole: true })?.catch?.((error) => this.log('backfill failed', error));
        for (const event of [{ type: 'agent_start' }, { type: 'agent_settled' }]) this.enqueue(() => this.process(event));
        return { disposition: 'started' };
      }
    }
    if ((command.type === 'prompt' || command.type === 'steer') && typeof command.message === 'string') {
      const control = controlCommandFor(command.message);
      if (control) {
        if (command.type === 'steer') throw new Error(`Interrupt the current turn before /${control.name}`);
        return this.control(control);
      }
      command.message = rewriteSkillMentions(command.message, this.bridge.skillNames);
    }
    if (command.type === 'compact' && await this.compactCommandAvailable()) {
      // Rubato's compact picks the cut by mode (notes mode starts a new context window);
      // the cut it makes reports itself through compaction events.
      await this.client.command({ type: 'prompt', message: command.customInstructions ? `/compact ${command.customInstructions}` : '/compact' });
      return {};
    }
    if (command.type === 'set_model') { this.thinkingLevel = undefined; this.fastMode = undefined; }
    try {
      const result = await (SETUP_COMMANDS.has(command.type) ? this.setupCommand(command) : this.client.command(command));
      if (command.type === 'get_state' && result?.model) this.model = result.model;
      else if (command.type === 'set_model') {
        this.model = result?.provider ? result : { provider: command.provider, id: command.modelId };
        void this.refreshCache();
      } else if (command.type === 'set_companion_model' && result?.provider) {
        this.model = result;
        void this.refreshCache();
      }
      return result;
    }
    catch (error) { if (RUN_INPUTS.has(command.type)) this.asked = false; throw error; }
  }
  /** Whether the attached Pi session currently runs on an Antigravity ACP route. */
  get isAgy() {
    return isAgyModel(this.model);
  }
  /** Whether the engine reports pending background work whose wake or watch would be lost on detach. */
  async hasPendingWork() {
    if (this.closed || !this.sessionId) return false;
    try {
      const details = await this.client.command({ type: 'get_pending_work' });
      if (details?.taskStatusUnknown) return true;
      const blocking = Number(details?.streamBlocking);
      if (Number.isFinite(blocking)) return blocking > 0;
      const total = Number(details?.total);
      return Number.isFinite(total) && total > 0;
    } catch {
      // A missed idle probe is not a reason to tear down a live attachment (native or AGY).
      return !this.closed && !this.engineLost();
    }
  }
  /** A control typed as a prompt; the adapter's turn for it settles once Pi reads idle. */
  async control(control) {
    if (control.name === 'rewind') {
      // T3 checks the count first so a refusal reaches the composer, then reverts once
      // this turn has settled (RubatoPiSessions.ts bindRubatoSessionLookup).
      if (!this.bridge.checkRewind) throw new Error('This server cannot rewind the conversation yet');
      await this.bridge.checkRewind(this.threadId, control.rpc.turns);
      void Promise.resolve(this.bridge.rewindConversation(this.threadId, { turns: control.rpc.turns }))
        .catch((error) => this.log('rewind failed', error));
      return { disposition: 'handled' };
    }
    if (control.name === 'compact') return this.command(control.rpc);
    await this.client.command(control.rpc);
    if (control.name === 'name') this.mirrorTitle(control.args);
    return { disposition: 'handled' };
  }
  /** Whether the engine has Rubato's compact command; the command list is fixed for an attach. */
  async compactCommandAvailable() {
    if (this.compactCommand !== undefined) return this.compactCommand;
    try {
      const { commands } = await this.client.command({ type: 'get_commands' });
      this.compactCommand = (commands ?? []).some((entry) => entry?.name === 'compact' && entry.source === 'extension');
    } catch { this.compactCommand = false; }
    return this.compactCommand;
  }
  /**
   * The picker's options upstream Pi has no field for (model-catalog-order.mjs optionDescriptorsFor).
   * T3 sends the Fast toggle on every turn, so the toggle is the answer; Pi remembers fast per
   * model, so compare against what Pi will send rather than the last value (serviceTierPrompts).
   * `model` is the one the adapter just selected; a session on an engine-hosted Antigravity route
   * keeps the route's effort (engine-route.mjs), so that option never becomes a Pi thinking level.
   */
  async applySelection(options, model) {
    let picked = Array.isArray(options) ? options : [];
    if (picked.some((option) => option?.id === ROUTE_EFFORT_OPTION)) {
      if (typeof model !== 'string') {
        const state = await this.setupCommand({ type: 'get_state' });
        model = state?.model?.provider && state?.model?.id ? `${state.model.provider}/${state.model.id}` : undefined;
      }
      picked = piSelectionOptions(model, picked);
    }
    const { thinking, tier } = applySelectionOptions(picked);
    if (thinking !== undefined && thinking !== this.thinkingLevel) {
      await this.setupCommand({ type: 'set_thinking_level', level: thinking });
      this.thinkingLevel = thinking;
    }
    if (tier === undefined) return {};
    let engine;
    try { engine = await this.setupCommand({ type: 'get_service_tier' }); } catch { /* an engine without it */ }
    for (const message of serviceTierPrompts(engine, tier, this.fastMode)) {
      await this.client.command({ type: 'prompt', message });
    }
    this.fastMode = tier === 'priority';
    return {};
  }
  async request(record) {
    try { return await this.dispatch(record); }
    catch (error) {
      this.log(`request ${record?.type} failed`, error);
      throw error;
    }
  }
  async dispatch(record) {
    await this.engineReady(record?.type);
    switch (record?.type) {
      case 'new_session':
        this.bridge.stepContinues?.delete(this.threadId);
        // A thread has one conversation and it is the thread's, whichever path asked: a
        // second registration on an attached connection keeps it. Upstream's recovery from
        // an uncertain delivery registers again to move to a fresh native thread; here that
        // opened a stand-in session holding only a summary (Segno, 2026-11-25) while the real
        // conversation went on unseen. Only a connection with nothing attached opens one.
        if (this.sessionId !== null) return { cancelled: false };
        await this.attach((await this.boundSession()) ?? await this.createSession());
        return { cancelled: false };
      case 'switch_session':
        // Not a new conversation: the adapter reattaches the thread's own session this way, as
        // after a GUI restart, and a Continue on its way must still find its mark.
        await this.attach(engineSessionId(record.sessionPath));
        return { cancelled: false };
      case 'get_state': {
        const state = await this.command(record);
        return state && typeof state === 'object'
          ? { ...state, sessionFile: this.sessionId, rubatoSessionFile: state.sessionFile } : state;
      }
      case 'get_messages': {
        // The adapter builds the thread's backfill from this list. Segno's thread gets only the
        // person's messages from it, as from the history import and the live stream.
        const reply = await this.command({ ...record, view: 'thread' });
        if (!reply || !Array.isArray(reply.messages)) return reply;
        // What Segno said with reply or say belongs in the thread: the same item the live stream
        // appends (said-echo.mjs), under the same id, so a backfill after an engine restart brings it
        // back once and never twice.
        this.backfillSaidEchoes(reply.messages);
        if (!this.companion) return { ...reply, messages: reply.messages.filter(isVisibleCustomMessage) };
        return { ...reply, messages: reply.messages.filter((message) => message?.role === 'user') };
      }
      case 'abort':
        return this.abort(record);
      case 'rubato_selection':
        if (!this.sessionId) await this.openThreadSession();
        return this.applySelection(record.options, record.model);
      case 'fork': {
        // Upstream rolls back with Pi's fork. On the engine a fork re-keys the runtime every
        // attachment shares, so the session other windows hold would move to the copy. The
        // engine rewinds in place instead: same session, its children and teams stay
        // (bridge rollbackThread did the same on V1).
        if (typeof record.entryId !== 'string' || !record.entryId) throw new Error('A rollback must name where it cuts');
        const reply = replyBefore(activeBranch(await this.command({ type: 'get_entries' })), record.entryId);
        const result = await this.command({ type: 'rewind', keep: reply ? [reply] : [], skip: 0 });
        return { cancelled: result?.cancelled === true };
      }
      default:
        return this.command(record);
    }
  }
  send(record) {
    if (record?.type === 'extension_ui_response') {
      const { type: _type, ...response } = record;
      this.client.reply(response).catch((error) => this.log('ui reply failed', error));
      return;
    }
    this.request(record).then(
      (data) => { if (!this.closed) this.onRecord({ type: 'response', command: record.type, success: true, ...(data === undefined ? {} : { data }) }); },
      (error) => { if (!this.closed) this.onRecord({ type: 'response', command: record.type, success: false, error: String(error?.message ?? error) }); },
    );
  }
  async close(error) {
    if (this.closed) return;
    this.closed = true;
    this.restart?.resolve();
    clearInterval(this.watchdog);
    clearTimeout(this.hold?.timer);
    // T3 drops this runtime only once it hears the attachment closed (onClosed). Until then a
    // runtime whose Stop asked for this close stays "ready" and refuses every turn ("Cannot start
    // a Pi turn after session closure"): Segno's room, 2026-11-25, after an unsubscribe waited on
    // the engine with no deadline. The engine's teardown may finish later; T3 does not wait for it.
    const teardown = (async () => {
      try { await this.unsubscribe?.(); } catch { /* the engine may be gone */ }
      if (this.sessionId) await this.client?.detach().catch(() => {});
      await this.client?.close().catch(() => {});
    })();
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(true), this.closeTimings.teardownMs); });
    if (await Promise.race([teardown.then(() => false), late])) {
      this.log('engine teardown still running; closing anyway', this.sessionId);
      teardown.catch(() => {});
    }
    clearTimeout(timer);
    this.onClosed(error);
  }
}
