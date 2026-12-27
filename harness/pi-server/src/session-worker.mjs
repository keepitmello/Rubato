import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { PiCommandRejected } from './contracts.mjs';
import { trimHistoryImagePixels } from './history-images.mjs';
import { ARCHIVE_ENTRY } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { FRAME_BUDGET } from './wire.mjs';
import { withOperation } from './perf-log.mjs';

// get_messages carries every image the session ever saw as inline base64, and the
// frame limit below stops the whole session when a response crosses it. A session
// that is far inside its token window can still cross it: 41 screenshots made a
// 36MB history, and the thread could no longer be opened. Readers of the history
// (the T3 bridge) use its text, so the oldest pixels give way first.
const isMedia = part => part?.type === 'image' || part?.type === 'audio' || part?.type === 'video';
function replayMessages(messages) {
  let result = messages;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!Array.isArray(message?.content) || !message.content.some(isMedia)) continue;
    if (result === messages) result = messages.slice();
    result[i] = { ...message, content: message.content.filter(part => !isMedia(part)) };
  }
  return result;
}
const trimHistoryImages = (value, thread) => {
  const data = value.data;
  const messages = Array.isArray(data) ? data : data?.messages;
  if (!Array.isArray(messages)) return value;
  // A live replay also needs usage, tool activity and message positions. Keep
  // those intact, but never encode pixels that the thread would discard.
  const trimmed = thread ? replayMessages(messages) : trimHistoryImagePixels(messages);
  if (trimmed === messages) return value;
  return { ...value, data: Array.isArray(data) ? trimmed : { ...data, messages: trimmed } };
};

/** One frame: what this boundary and the presentation transport carry (host.mjs maxFrameLength). */
const FRAME_LIMIT = 32 * 1024 * 1024;

// turn_end and agent_end repeat all the results already delivered individually.
// A single aggregate can exceed the connection limit even when every result fit.
// Only project the presentation copy, never the provider's blocks or the journal.
function displayMedia(_key, block) {
  if (block?.type === 'image' && typeof block.data === 'string') {
    return { type: 'text', text: `[${block.mimeType ?? 'image'} omitted from display; original retained in session history]` };
  }
  return block;
}

function encodeRecord(answer) {
  // Don't first allocate a JSON string as big as the entire collection of clips.
  const batch = answer?.type === 'turn_end' ? answer.toolResults
    : answer?.type === 'agent_end' ? answer.messages : undefined;
  let bytes = 0;
  if (Array.isArray(batch)) {
    for (const message of batch) {
      if (!Array.isArray(message?.content)) continue;
      for (const part of message.content) {
        if (part?.type === 'image') bytes += part.data?.length ?? 0;
        if (bytes > FRAME_BUDGET) return JSON.stringify(answer, displayMedia);
      }
    }
  }
  const encoded = JSON.stringify(answer);
  return answer?.type !== 'response' && Buffer.byteLength(encoded) > FRAME_BUDGET
    ? JSON.stringify(answer, displayMedia) : encoded;
}

/**
 * A streaming update carries the reply written so far twice: as `message` and again as
 * `assistantMessageEvent.partial`. Every update is copied, measured, published and encoded
 * on the engine's one thread, so a long reply cost every open conversation twice its length
 * per token. Presentations read `message` and the update's kind; the copy stays in-process,
 * where extensions still see it.
 */
export const withoutDuplicatePartial = (value) => {
  const update = value?.type === 'message_update' ? value.assistantMessageEvent : undefined;
  if (!update || typeof update !== 'object' || !('partial' in update)) return value;
  const { partial: _partial, ...rest } = update;
  return { ...value, assistantMessageEvent: rest };
};

// get_entries lists every entry the session file holds: every branch, every tool output and
// image. A 222MB session answered with 222MB, the frame limit stopped the session, and T3's
// Pi adapter asks for that listing whenever it binds a thread, so every turn on it died
// within a second. The listing's readers walk the tree: entry ids, parents and kinds, the
// role, timestamp and model a reply's fingerprint hashes (conversation-rewind
// messageFingerprint), tool call ids (T3 step rewind), and the ids the companion room's rewind
// names a message by (the app's id on a prompt, a delivered message's details.messageId). A
// listing over one frame's budget therefore comes as that outline of every entry, marked
// `rubatoOutlined`. When even that full outline crosses the frame budget (Segno's 87k-entry
// session hit 28.27 MB vs the 24 MiB wire budget on 2026-12-26), it drops unused scalar fields
// into a compact outline, and if that still exceeds the budget, keeps the newest active-branch
// suffix ending at `leafId` (`rubatoTruncated`) so `get_entries` never exceeds `FRAME_BUDGET`.
/** Longest string an outline keeps. Ids measured at most 92 chars; payloads run to megabytes. */
const OUTLINE_STRING = 256;
const shortString = (value) => typeof value === 'string' && value.length <= OUTLINE_STRING;
const scalar = (value) => value === null || typeof value === 'number' || typeof value === 'boolean'
  || shortString(value);
const scalars = (record) => Object.fromEntries(Object.entries(record).filter(([, value]) => scalar(value)));

/** One entry as its tree position, kind, message identity and tool call ids. */
export function outlineEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const outline = scalars(entry);
  const message = entry.message;
  if (message && typeof message === 'object' && !Array.isArray(message)) {
    outline.message = scalars(message);
    if (Array.isArray(message.content)) outline.message.content = message.content
      .filter((part) => part?.type === 'toolCall')
      .map(({ type, id, name }) => ({ type, id, name }));
  }
  // A delivered message's own id (a messenger message's details.messageId), which the room's
  // rewind names it by (t3-integration bridge companionEntry).
  const details = entry.details;
  if (details && typeof details === 'object' && !Array.isArray(details)) outline.details = scalars(details);
  return outline;
}

/** Minimal outline keeping only fields read by tree walkers, rewinds, forks, and T3's adapter. */
export function compactOutlineEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const compact = {};
  if (shortString(entry.id)) compact.id = entry.id;
  if (entry.parentId === null || shortString(entry.parentId)) compact.parentId = entry.parentId;
  if (shortString(entry.type)) compact.type = entry.type;
  if (entry.type === 'custom' && entry.customType === ARCHIVE_ENTRY) compact.customType = ARCHIVE_ENTRY;
  if (shortString(entry.timestamp)) compact.timestamp = entry.timestamp;
  const message = entry.message;
  if (entry.type === 'message' && message && typeof message === 'object' && !Array.isArray(message)) {
    if (message.role === 'user') {
      const user = { role: 'user' };
      if (typeof message.timestamp === 'number') user.timestamp = message.timestamp;
      if (shortString(message.rubatoAppMessageId)) user.rubatoAppMessageId = message.rubatoAppMessageId;
      if (message.rubatoAppText === true || shortString(message.rubatoAppText)) user.rubatoAppText = message.rubatoAppText;
      if (shortString(message.rubatoOrigin)) user.rubatoOrigin = message.rubatoOrigin;
      compact.message = user;
    } else if (message.role === 'assistant') {
      const assistant = { role: 'assistant' };
      if (typeof message.timestamp === 'number') assistant.timestamp = message.timestamp;
      if (shortString(message.model)) assistant.model = message.model;
      if (Array.isArray(message.content)) {
        const calls = message.content
          .filter((part) => part?.type === 'toolCall' && shortString(part.id))
          .map(({ type, id, name }) => (shortString(name) ? { type, id, name } : { type, id }));
        if (calls.length > 0) assistant.content = calls;
      }
      compact.message = assistant;
    }
  } else if (entry.type === 'custom_message' && shortString(entry.details?.messageId)) {
    compact.details = { messageId: entry.details.messageId };
  }
  return compact;
}

const entryBytes = (entry) => Buffer.byteLength(JSON.stringify(entry) ?? 'null') + 1;
const dataShellBytes = (data, extra) => Buffer.byteLength(JSON.stringify({ ...data, entries: [], ...extra }));

/** Collects compact entries backwards from `leafId` (or list end) within `budget`, root-first. */
function tailBranchEntries(entries, leafId, budget) {
  const kept = [];
  let bytes = 0;
  const take = (entry) => {
    const item = compactOutlineEntry(entry);
    const cost = entryBytes(item);
    if (bytes + cost > budget) return false;
    kept.push(item);
    bytes += cost;
    return true;
  };
  if (typeof leafId === 'string') {
    const byId = new Map();
    for (const entry of entries) {
      if (typeof entry?.id === 'string') byId.set(entry.id, entry);
    }
    const seen = new Set();
    for (let id = leafId; id !== null && byId.has(id) && !seen.has(id); ) {
      seen.add(id);
      const entry = byId.get(id);
      if (!take(entry)) break;
      id = typeof entry.parentId === 'string' ? entry.parentId : null;
    }
  }
  if (kept.length === 0) {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (!take(entries[i])) break;
    }
  }
  return kept.reverse();
}

/** The listing whole while it fits `budget`; past it, outlined, compacted, or active-branch-tailed to fit. */
export const outlineEntries = (value, budget = FRAME_BUDGET) => {
  const entries = value.data?.entries;
  if (!Array.isArray(entries)) return value;
  const fit = (mapper, extra) => {
    const limit = budget - dataShellBytes(value.data, extra);
    if (limit < 0) return null;
    const out = mapper ? [] : null;
    let bytes = 0;
    for (const entry of entries) {
      const item = mapper ? mapper(entry) : entry;
      bytes += entryBytes(item);
      if (bytes > limit) return null;
      if (out) out.push(item);
    }
    return out ?? entries;
  };
  if (fit(null, {})) return value;
  const outlined = fit(outlineEntry, { rubatoOutlined: true });
  if (outlined) return { ...value, data: { ...value.data, entries: outlined, rubatoOutlined: true } };
  const compact = fit(compactOutlineEntry, { rubatoOutlined: true });
  if (compact) return { ...value, data: { ...value.data, entries: compact, rubatoOutlined: true } };
  const tailLimit = Math.max(0, budget - dataShellBytes(value.data, { rubatoOutlined: true, rubatoTruncated: true }));
  return { ...value, data: { ...value.data, entries: tailBranchEntries(entries, value.data.leafId, tailLimit), rubatoOutlined: true, rubatoTruncated: true } };
};

/** Same host contract as RpcWorker, but the SDK runtime lives in this process.
 * Bootstrap is injected by the engine owner, never guessed from process cwd.
 */
export class SessionWorker extends EventEmitter {
  // Hosted prompt preflight and large get_messages can exceed 30s (astra notes).
  constructor(metadata, { createRuntime, runRpcMode, timeoutMs = 120000, deferSessionStart = false, disposeContext }) {
    super();
    if (typeof createRuntime !== 'function' || typeof runRpcMode !== 'function') throw new TypeError('A hosted worker requires runtime and RPC factories');
    this.metadata = metadata;
    this.options = { createRuntime, runRpcMode, timeoutMs, deferSessionStart, disposeContext };
    this.id = randomUUID();
    this.pending = new Map();
    this.eventSequence = 0;
    this.closed = false;
    this.terminated = new Promise(resolve => { this.resolveTerminated = resolve; });
  }
  finish(error) {
    if (this.finished) return;
    error ??= this.failure;
    this.finished = true;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error ?? new Error('Pi session stopped'));
    }
    this.pending.clear();
    this.resolveTerminated(error);
  }
  releaseContext() {
    return this.contextReleased ??= Promise.resolve().then(() => this.options.disposeContext?.());
  }
  output(value) {
    if (this.closed) return;
    // Keep the existing RPC value boundary: no shared mutable session objects.
    const pendingCall = value?.type === 'response' ? this.pending.get(value.id) : undefined;
    let record;
    try {
      const answer = !pendingCall || !value.success ? withoutDuplicatePartial(value)
        : pendingCall.type === 'get_messages' ? trimHistoryImages(value, pendingCall.thread)
        : pendingCall.type === 'get_entries' ? outlineEntries(value) : value;
      const encoded = encodeRecord(answer);
      if (Buffer.byteLength(encoded) > FRAME_LIMIT) throw new Error(`Pi RPC frame exceeds limit${pendingCall ? `: ${pendingCall.type}` : ''}`);
      record = JSON.parse(encoded);
      if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.type !== 'string') {
        throw new Error('Invalid Pi RPC frame');
      }
    }
    catch (error) {
      // An answer that cannot cross never left this process, so the session behind it is
      // intact: only the request that asked for it fails. An event cannot be dropped without
      // breaking the stream every presentation replays, so it still stops the session.
      if (pendingCall) { this.pending.delete(value.id); clearTimeout(pendingCall.timer); pendingCall.reject(error); return; }
      void this.stop(error); return;
    }
    if (record.type !== 'response') {
      this.eventSequence++;
      this.emit('event', record);
      return;
    }
    const pending = this.pending.get(record.id);
    if (!pending) return;
    this.pending.delete(record.id);
    clearTimeout(pending.timer);
    if (!record.success) pending.reject(new PiCommandRejected(record.error || 'Pi RPC failed'));
    else pending.resolve(pending.withBoundary
      ? { data: record.data ?? null, eventSequence: this.eventSequence } : record.data ?? null);
  }
  start() {
    if (this.starting || this.closed) return Promise.reject(new Error('Worker already started or closed'));
    // What the conversation does from here on (its turns, its extensions' timers) carries its id
    // in the stall log (perf-log.mjs).
    this.starting = withOperation({ op: 'open', session: this.metadata.id }, async () => {
      this.runtime = await this.options.createRuntime(this.metadata);
      if (this.closed) throw new Error('Session stopped during startup');
      this.controller = await this.options.runRpcMode(this.runtime, {
        deferSessionStart: this.options.deferSessionStart,
        output: value => this.output(value), onClose: error => {
          void this.releaseContext().then(() => this.finish(error), cleanupError => this.finish(error ?? cleanupError));
        },
      });
      if (this.closed) throw new Error('Session stopped during startup');
      const state = await this.request({ type: 'get_state' });
      if (state.sessionId !== this.metadata.id) throw new Error('Pi resumed a different persisted session');
      return state;
    });
    return this.starting.catch(async error => { await this.stop(error); throw error; });
  }
  request(command, { withBoundary = false } = {}) {
    if (this.closed || !this.controller) return Promise.reject(new Error('Pi session is not running'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Pi RPC timed out: ${command.type}; outcome may be unknown`));
      }, this.options.timeoutMs);
      const thread = command.type === 'get_messages' && command.view === 'thread';
      this.pending.set(id, { resolve, reject, timer, withBoundary, type: command.type, thread });
      const request = thread ? { type: command.type } : command;
      withOperation({ op: `pi ${command.type}`, session: this.metadata.id },
        () => Promise.resolve().then(() => this.controller.dispatch({ ...request, id }))).catch(error => {
        if (this.pending.delete(id)) { clearTimeout(timer); reject(error); }
      });
    });
  }
  reply(response) {
    if (this.closed || !this.controller) throw new Error('Pi session is not running');
    void withOperation({ op: 'pi ui answer', session: this.metadata.id },
      () => this.controller.dispatch({ ...response, type: 'extension_ui_response' })).catch(error => this.stop(error));
  }
  stop(error) {
    this.failure ??= error;
    if (this.stopping) return this.stopping;
    this.closed = true;
    // Release callers immediately, but not the router's termination fence: a
    // replacement writer may start only after startup and SDK cleanup finish.
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer); pending.reject(error ?? new Error('Pi session stopped'));
    }
    this.pending.clear();
    return this.stopping = (async () => {
      let failure = error;
      await this.starting?.catch(() => {});
      try {
        if (this.controller) await this.controller.close();
        else if (this.runtime) {
          try { await this.runtime.session.abort(); }
          finally { await this.runtime.dispose(); }
        }
      } catch (caught) { failure ??= caught; }
      try { await this.releaseContext(); } catch (caught) { failure ??= caught; }
      this.finish(failure);
      return this.terminated;
    })();
  }
}
