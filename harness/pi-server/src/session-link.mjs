import { AsyncLocalStorage } from 'node:async_hooks';
import { open, readFile, stat, writeFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { COMPANION_ENTRY, askFirstText, readSettings, readState as readCompanionState, steerKeyForDelivery } from '../../companion/companion.mjs';
import { readQuotaLine as defaultReadQuotaLine } from '../../companion/quota.mjs';
import { choosePresentation } from '../../companion/presentations.mjs';
import { withReadAwareness } from '../../companion/wake-presence.mjs';
import { TOOL_SEATS, WORKER_TIERS, formatRules, formatSeatPicks, readAllocation, resolveSeatCandidates } from '../../pi-runtime/features/session-link/agent-allocation.mjs';
import { leadPoolStates } from '../../scripts/rubato-usage.mjs';
import { DEFAULT_COMPANION_ID, companionAliases, companionEnv, companionProfile, formatCompanionTarget, resolveCompanionProfile } from '../../companion/registry.mjs';
import { createAppThreadStore, finalTextOf, textOf } from './app-threads.mjs';
import { SessionClient } from './client.mjs';
import { FOLLOW_PREVIEW_CHARS, createFollower, writeFollowReport } from './companion-follow.mjs';
import { externalNotice } from './external-follow.mjs';
import { remoteLeads } from './remote-leads.mjs';
import { defaultAgyThinkingLevel, scheduledAgy } from './scheduled-agy.mjs';
import { launchProductModel, productCatalogAliases } from '../../../packages/model-core/src/product-model-catalog.mjs';
import { readSessionMetadata } from './session-metadata.mjs';
import {
  AUTO_COMPACT_PENDING_WORK_REQUEST,
  AWAITED_WAKES_REQUEST,
  CODEMODE_PENDING_WORK_REQUEST,
  GOAL_PENDING_REQUEST,
  GOAL_RESUME_REQUEST,
  GOAL_START_REQUEST,
  PENDING_WORK_REQUEST,
  RESEARCH_PENDING_WORK_REQUEST,
  TERMINAL_PENDING_WORK_REQUEST,
  UI_METHODS,
} from './contracts.mjs';
import { sideChatEntries } from '../../pi-runtime/features/session-link/side-chat.mjs';
import { LEAD_ACK, TEXT_CHARS, WAKES } from '../../pi-runtime/features/session-link/message.mjs';
import { EFFORT_LEVELS } from '../../pi-runtime/features/session-link/tools.mjs';
import { findRewindTarget } from '../../pi-runtime/features/conversation-rewind/rewind.mjs';
import { cacheSnapshot, resolveCachePolicy } from '../../pi-runtime/features/statusline/statusline.mjs';
import {
  AGY_CACHE_EXPIRY_MS,
  inspectPreExpiryState,
  isAgyPreExpiryModel,
  normalizeAutoCompactSettings,
  sessionAutoCompactEnabled,
} from '../../pi-runtime/features/compaction/auto-compact.mjs';
import { assertCheckpointFresh } from '../../rubato-pi/src/context-notes/checkpoint.mjs';
import { SUMMARY_MODE, historyNotesEnabled } from '../../rubato-pi/src/context-notes/config.mjs';
import { defaultContextModeForModel, recordedModeFromBranch } from '../../rubato-pi/src/context-notes/mode-policy.mjs';
import { CHECKPOINT_NOTE, LEGACY_CHECKPOINT_NOTE, NOTE_ENTRY, branchWindow, lastUserId, notePath } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { readAuthoritativeBranch } from '../../rubato-pi/src/context-notes/history-source.mjs';
import { stripTerminalT3Context } from '../../rubato-pi/src/context-notes/continuity.mjs';
import { branchOf, createInspector, isAgentId, mergeLiveEntries, projectEntriesForSearch, readEntries, readLiveEntries, turnAround, windowTurn, INSPECT_LIMITS } from './session-inspect.mjs';
import { archiveLinkOf, archiveSegmentFiles, readArchiveLinkHead, walkArchiveBranchesSync } from './session-archive.mjs';

/** Answered by the session-link extension inside the target runtime. */
export const DELIVER_REQUEST = 'rubato.session-link.deliver';
/** How a running target takes a sent message (the runtime's DELIVERY_MODES, session-link message.mjs). */
export const SEND_MODES = Object.freeze(['queue', 'steer']);
/** What the target's handler reports it did with a message. */
const DELIVERIES = Object.freeze(['started', 'steered', 'queued']);
export const SESSION_MESSAGE = 'rubato-session-message';
export const LIMITS = Object.freeze({ textChars: TEXT_CHARS, pairPerMinute: 8, senderPerMinute: 20, duplicateMs: 30000,
  // Receiver side, across all senders.
  inboundPerMinute: 20, inboundCharsPerMinute: 60000,
  windowMs: 60000, listDefault: 20, listMax: 50, readDefault: 12, readMax: 40, charsDefault: 1200, charsMax: 20000,
  followPreviewChars: FOLLOW_PREVIEW_CHARS,
  waitTargets: 8, waitMaxMs: 120000, queryChars: 200 });
/**
 * A companion's message to a conversation whose cache is not warm is refused above this many
 * context tokens (the same `contextTokens` session_list reports) unless it passes `allowCold`:
 * the whole context would be read again at full price for what is often a one-line check.
 */
export const COLD_SEND_TOKENS = 100_000;
export const ORDINARY_SESSION_LINK_METHODS = Object.freeze(['list', 'read', 'search', 'wait', 'send', 'create', 'fork', 'cacheWarming']);
const METHODS = [...ORDINARY_SESSION_LINK_METHODS, 'stop', 'rename', 'remove', 'channel', 'telegramSend', 'companionSettings'];
const VIEWS = new Set(['messages', 'notes', 'board']);
// A transcript is append-only (a branch appends too), so its newest lines are the
// live branch. Bounded tails keep one screenshot-heavy session from costing a full read.
// The last size is the ceiling: an entry larger than it is never parsed from a tail.
export const TAIL_BYTES = Object.freeze([256 * 1024, 4 * 1024 * 1024, 16 * 1024 * 1024]);
const BUSY = new Set(['running', 'starting', 'waiting']);
const POLL_MS = 250;
/** How long a live runtime gets to report its warmer before the transcript answers instead. */
const WARMING_ASK_MS = 1500;

const fail = (code, message) => Object.assign(new Error(message), { code });
const clamp = (value, fallback, min, max, name) => {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw fail('invalid', `${name} must be a number`);
  return Math.min(max, Math.max(min, Math.floor(value)));
};
const requireId = (value, name) => {
  if (typeof value !== 'string' || !value) throw fail('invalid', `${name} must be a session id`);
  return value;
};
const requireText = (text) => {
  if (typeof text !== 'string' || !text.trim()) throw fail('invalid', 'text must be a non-empty string');
  if (text.length > LIMITS.textChars) throw fail('too_long', `text is ${text.length} characters; the limit is ${LIMITS.textChars}`);
  return text;
};
const clip = (text, max) => text.length > max ? text.slice(0, max) + '…' : text;
const timeOf = (entry) => typeof entry.message?.timestamp === 'number' ? entry.message.timestamp
  : Number.isFinite(Date.parse(entry.timestamp)) ? Date.parse(entry.timestamp) : null;
const isAssistant = (entry) => entry?.type === 'message' && entry.message?.role === 'assistant';
/** A turn has ended at an assistant message that does not hand over to tools. */
const isFinal = (entry) => isAssistant(entry) && !entry._live && entry.message.stopReason !== 'toolUse';
const isSessionMessage = (entry) => entry?.type === 'custom_message' && entry.customType === SESSION_MESSAGE;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGE_BASE64_CHARS = 4_000_000;

function cleanUserText(message) {
  if (typeof message?.rubatoAppText === 'string') return message.rubatoAppText;
  return stripTerminalT3Context(textOf(message?.content));
}

function imageCountOf(content) {
  return Array.isArray(content) ? content.filter((part) => part?.type === 'image').length : 0;
}

function sessionMessageMeta(details) {
  const kind = typeof details?.kind === 'string' && details.kind ? details.kind : undefined;
  const from = details?.from;
  let sender;
  if (kind === 'channel' && from?.channel) {
    const who = from.isUser === true ? 'user' : from.isUser === false ? 'external' : 'unknown';
    sender = `${from.channel}${from.name ? `:${from.name}` : ''} (${who})`;
  } else if (kind === 'wake') {
    sender = typeof details?.what === 'string' && details.what ? details.what : 'wake';
  } else if (from?.title || from?.sessionId) {
    sender = String(from.title || from.sessionId);
  }
  return { ...(kind ? { kind } : {}), ...(sender ? { from: sender } : {}) };
}

function slicePagedText(raw, maxChars, offsetChars = 0, includePageMeta = false) {
  if (!includePageMeta && offsetChars === 0) return { text: clip(raw, maxChars) };
  const chars = Array.from(raw);
  const totalChars = chars.length;
  const offset = Math.max(0, offsetChars);
  const sliced = chars.slice(offset, offset + maxChars).join('');
  const hasMore = offset + maxChars < totalChars;
  if (offset > 0 || hasMore) {
    return {
      text: hasMore ? `${sliced}…` : sliced,
      offsetChars: offset,
      totalChars,
      ...(hasMore ? { nextOffsetChars: offset + maxChars } : {}),
    };
  }
  return { text: sliced };
}

function extractEntryImage(entry, entryId, imageIndex = 0) {
  const parts = entry?.message?.content ?? entry?.content ?? [];
  const images = Array.isArray(parts) ? parts.filter((part) => part?.type === 'image') : [];
  const selected = images[imageIndex];
  if (!selected) throw fail('invalid', `No image at index ${imageIndex} on entry ${entryId}`);
  if (typeof selected.data !== 'string' || !selected.data || selected.data.length > MAX_IMAGE_BASE64_CHARS ||
      !ALLOWED_IMAGE_MIMES.has(selected.mimeType)) {
    throw fail('invalid', `Image at index ${imageIndex} on entry ${entryId} cannot be re-injected (unsupported type or exceeds ${MAX_IMAGE_BASE64_CHARS} base64 characters)`);
  }
  return { type: 'image', data: selected.data, mimeType: selected.mimeType };
}

/** Newest `bytes` of a JSONL file, whole lines only. Read-only: never a SessionManager. */
async function readTail(file, bytes) {
  let handle;
  try { handle = await open(file, 'r'); }
  catch (error) { if (error.code === 'ENOENT') return { entries: [], whole: true }; throw error; }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    let text = buffer.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    const entries = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { const entry = JSON.parse(line); if (entry && typeof entry === 'object') entries.push(entry); } catch {}
    }
    return { entries, whole: start === 0 };
  } finally { await handle.close(); }
}

/**
 * Grows the tail until the branch holds what the caller needs or reaches the root. A tail
 * with no complete line (one entry larger than the read) says nothing about the history,
 * so it grows too; `unreadable` means even the ceiling held no whole entry.
 */
async function readBranch(file, enough) {
  let result;
  for (const bytes of TAIL_BYTES) {
    const tail = await readTail(file, bytes);
    result = branchOf(tail.entries);
    result.rooted = tail.whole || (result.branch.length > 0 && !result.branch[0].parentId);
    result.unreadable = !tail.whole && !result.branch.length;
    if (result.rooted || (result.branch.length && enough(result.branch))) return result;
  }
  return result;
}

/** One entry as a reader sees it. `tools` adds each call's input and the tool results. */
function summarize(entry, maxChars, { tools = false, offsetChars = 0, forceInclude = false } = {}) {
  const at = timeOf(entry);
  const page = (raw) => slicePagedText(raw, maxChars, offsetChars, forceInclude);
  if (isSessionMessage(entry)) {
    const kind = entry.details?.kind;
    if (!tools && !forceInclude && (kind === 'wake' || kind === 'notice')) return;
    const raw = typeof entry.details?.text === 'string' ? entry.details.text : textOf(entry.content);
    const images = imageCountOf(entry.content);
    return {
      entryId: entry.id, role: 'session-message', ...sessionMessageMeta(entry.details),
      ...page(raw), at, toolCalls: [], isFinal: false,
      ...(images > 0 ? { images } : {}),
    };
  }
  if (entry?.type === 'custom_message') {
    if (!tools && !forceInclude) return;
    const raw = typeof entry.details?.text === 'string' ? entry.details.text : textOf(entry.content);
    const images = imageCountOf(entry.content);
    return {
      entryId: entry.id, role: 'custom', name: entry.customType ?? null,
      ...page(raw), at, toolCalls: [], isFinal: false,
      ...(images > 0 ? { images } : {}),
    };
  }
  if (entry.type !== 'message') return;
  const { role, content } = entry.message ?? {};
  if (role === 'user') {
    if (!tools && !forceInclude && entry.message?.rubatoOrigin === 'restart') return;
    const images = imageCountOf(content);
    return {
      entryId: entry.id, role, ...page(cleanUserText(entry.message)), at, toolCalls: [], isFinal: false,
      ...(images > 0 ? { images } : {}),
    };
  }
  if ((tools || forceInclude) && role === 'toolResult') {
    const images = imageCountOf(content);
    return { entryId: entry.id, role: 'tool', name: entry.message.toolName ?? null, ...page(textOf(content)), at,
      toolCalls: [], isFinal: false, ...(entry.message.isError ? { isError: true } : {}),
      ...(images > 0 ? { images } : {}) };
  }
  if ((tools || forceInclude) && role === 'bashExecution') {
    return { entryId: entry.id, role: 'tool', name: 'bash', ...page(`${entry.message.command ?? ''}\n${entry.message.output ?? ''}`), at,
      toolCalls: [], isFinal: false };
  }
  if (role !== 'assistant') return;
  const calls = Array.isArray(content) ? content.filter((part) => part?.type === 'toolCall') : [];
  const toolCalls = tools ? calls.map((part) => ({ name: part.name, input: clip(JSON.stringify(part.arguments ?? {}), maxChars) }))
    : calls.map((part) => part.name);
  const text = textOf(content);
  if (!text && !toolCalls.length && !forceInclude) return;
  return { entryId: entry.id, role, ...page(text), at, toolCalls, isFinal: isFinal(entry) };
}

/** What a waiter compares: the newest completed answer, and whether the user is needed. */
function progressOf(branch, followPreviewChars) {
  const following = followPreviewChars !== undefined;
  const final = branch.findLast(isFinal);
  const latest = branch.findLast((entry) => isAssistant(entry) && textOf(entry.message.content));
  const tool = branch.findLast((entry) => isAssistant(entry) && entry.message.content?.some?.((part) => part?.type === 'toolCall'));
  const toolName = tool?.message.content.findLast((part) => part?.type === 'toolCall')?.name;
  const before = following && final ? branch.slice(0, branch.indexOf(final)) : [];
  const boundary = before.findLastIndex((entry) => isFinal(entry) || entry.type === 'custom_message' || entry.message?.role === 'user');
  const steps = before.slice(boundary + 1);
  const input = before[boundary];
  const failedTool = final?.message.stopReason === 'error' && steps.findLast((e) => e.message?.role === 'toolResult' && e.message.isError)?.message;
  const error = final?.message.errorMessage || (failedTool && `No cause was recorded. Earlier tool error: ${failedTool.toolName}: ${textOf(failedTool.content)}`);
  const finalContent = final?.message.content;
  const finalText = finalTextOf(finalContent);
  const inlineTool = Array.isArray(finalContent) && finalContent.some((part) => part?.type === 'toolCall');
  const previewChars = followPreviewChars ?? LIMITS.charsDefault;
  return {
    ...(following && final?.message.stopReason === 'stop' ? {
      // Only tool steps on this branch since the last input/end can vouch for a send in this turn.
      ...(finalText.length && finalText.length <= LIMITS.textChars ? { repeatOf: { text: finalText, steps: [
        ...steps.filter(isAssistant).map((e) => e.id), ...(inlineTool ? [final.id] : []),
      ] } } : {}),
      // A lead can reuse the acknowledgment its companion taught it on a peer's handoff.
      // Fold just the bare reply to an agent handoff, not a user reply or a turn that did work.
      handoffAck: finalText === LEAD_ACK && !inlineTool && isSessionMessage(input) && ['message', 'create'].includes(input.details?.kind) &&
        !steps.some((e) => e.type === 'message' && e.message?.role !== 'system'),
    } : {}),
    final: final ? { entryId: final.id, text: clip(finalText, previewChars),
      ...(following && finalText.length > previewChars ? { fullText: finalText } : {}),
      ...(following && final.message.stopReason === 'error' && typeof error === 'string' && error.trim()
        ? { error: clip(error.trim(), LIMITS.charsDefault) } : {}),
      ...(final.message.stopReason === 'aborted' || final.message.stopReason === 'error' ? { stopReason: final.message.stopReason } : {}) } : undefined,
    latestAssistant: latest ? { entryId: latest.id, text: clip(textOf(latest.message.content), previewChars) } : undefined,
    latestTool: tool ? { entryId: tool.id, name: toolName } : undefined,
  };
}

/** The model a transcript last used: its newest model change, else its newest answer's model. */
function modelOf(entries) {
  const selected = entries.findLast((entry) => entry.type === 'model_change');
  const answer = entries.findLast((entry) => isAssistant(entry) && entry.message.model);
  return selected ? `${selected.provider}/${selected.modelId}`
    : answer ? [answer.message.provider, answer.message.model].filter(Boolean).join('/') : null;
}

const hasUsage = (entry) => isAssistant(entry) && entry.message.usage && typeof entry.message.usage === 'object';
/** An answer whose request reached the cache (statusline latestCacheObservation skips the others). */
const touchedCache = (entry) => hasUsage(entry)
  && ['input', 'cacheRead', 'cacheWrite'].some((key) => Number(entry.message.usage[key]) > 0);
/** Pi's context size of one answer (compaction.js calculateContextTokens): what its request held plus what it wrote. */
const contextTokensOf = (usage) => Number(usage.totalTokens)
  || ['input', 'output', 'cacheRead', 'cacheWrite'].reduce((sum, key) => sum + (Number(usage[key]) || 0), 0);

function parseEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function latestAgyActivityAt(branch) {
  let latest = null;
  for (let i = branch.length - 1; i >= 0; i -= 1) {
    const entry = branch[i];
    if (entry?.type === 'session' || entry?.type === 'compaction') break;
    if (entry?.type === 'usage' && entry.kind !== 'cache_warm' && Number(entry.used) > 0) {
      const ts = parseEpochMs(entry.timestamp);
      if (ts !== null && (latest === null || ts > latest)) latest = ts;
      continue;
    }
    if (!isAssistant(entry)) continue;
    if (entry.message.stopReason === 'aborted' || entry.message.stopReason === 'error') continue;
    const candidates = [
      parseEpochMs(entry.message.timing?.sentAt),
      parseEpochMs(entry.message.timestamp),
      parseEpochMs(entry.timestamp),
    ].filter((value) => value !== null);
    if (!candidates.length) continue;
    const ts = Math.max(...candidates);
    if (latest === null || ts > latest) latest = ts;
  }
  return latest;
}

function agyCacheView(activityAt, nowMs) {
  if (!Number.isFinite(activityAt)) return { state: 'unknown' };
  const expiresAt = activityAt + AGY_CACHE_EXPIRY_MS;
  if (expiresAt > nowMs) {
    return { state: 'warm', expiresAt, minutesLeft: Math.max(0, Math.floor((expiresAt - nowMs) / 60000)) };
  }
  return { state: 'cold' };
}

function isCheckpointNoteEntry(entry) {
  if (entry?.type !== 'custom' || entry.customType !== NOTE_ENTRY) return false;
  try {
    const resolved = notePath(entry.data?.path);
    return resolved === CHECKPOINT_NOTE || resolved === LEGACY_CHECKPOINT_NOTE;
  }
  catch { return false; }
}

/**
 * Mirrors auto-compact.mjs `before_agent_start` + ContextNotesController `rollOnReturn`:
 * returns true only when delivering a message right now will deterministically switch to
 * a fresh context window at zero model cost using an already-fresh `handoff.md` checkpoint.
 */
export function willRollOnReturnForBranch(branch, model, { env = process.env, compactionSettings, cache, warmingUntil, nowMs = Date.now() } = {}) {
  if (!Array.isArray(branch) || branch.length === 0 || !model) return false;
  if (!historyNotesEnabled(env)) return false;
  const recordedMode = recordedModeFromBranch(branch);
  if (recordedMode === SUMMARY_MODE) return false;
  if (recordedMode === undefined && defaultContextModeForModel(model) === SUMMARY_MODE) return false;
  const globalEnabled = normalizeAutoCompactSettings(compactionSettings).enabled;
  if (!sessionAutoCompactEnabled(branch, globalEnabled)) return false;

  const { lastWorkAssistantAt, lastCacheActivityAt } = inspectPreExpiryState(branch);
  if (lastWorkAssistantAt === null) return false;
  if (isAgyPreExpiryModel(model)) {
    if (nowMs - (lastCacheActivityAt ?? lastWorkAssistantAt) < AGY_CACHE_EXPIRY_MS) return false;
  } else {
    const policy = resolveCachePolicy(model);
    if (policy?.kind !== 'sliding' || !Number.isFinite(policy.ttlSeconds) || policy.ttlSeconds <= 0) return false;
    if (Number.isFinite(warmingUntil) && warmingUntil > nowMs) return false;
    if (cache?.state !== 'cold' && !(Number.isFinite(cache?.expiresAt) && cache.expiresAt <= nowMs)) return false;
  }

  const window = branchWindow(branch);
  const userId = lastUserId(branch);
  if (!window?.windowId) return false;
  const noteEntry = branch.findLast(isCheckpointNoteEntry);
  if (!noteEntry) return false;
  if (noteEntry.data?.windowId !== window.windowId) return false;
  if ((noteEntry.data?.throughUserId ?? null) !== userId) return false;
  if (!String(noteEntry.data?.text ?? '').trim()) return false;
  try {
    assertCheckpointFresh(branch, { id: noteEntry.id });
    return true;
  } catch {
    return false;
  }
}

/**
 * What a transcript says about its prompt cache: the model whose cache it is, the entries from
 * its newest answer on (the warmer's `cache_warm` refreshes follow it), cut to what the
 * statusline's cache judgment reads, and roughly how many tokens the next request carries.
 * A compaction after the newest answer leaves the size unknown until the next answer.
 */
export function transcriptCache(branch) {
  const last = branch.findLastIndex(touchedCache);
  const valid = branch.findLast((entry) => hasUsage(entry) && entry.message.stopReason !== 'aborted'
    && entry.message.stopReason !== 'error' && contextTokensOf(entry.message.usage) > 0);
  const compacted = valid && branch.slice(branch.indexOf(valid) + 1).some((entry) => entry.type === 'compaction');
  const contextTokens = valid && !compacted ? contextTokensOf(valid.message.usage) : null;
  if (last < 0) return { model: undefined, recent: [], contextTokens, agyActivityAt: null };
  const { provider, api, model } = branch[last].message;
  const modelInfo = { provider, api, id: model };
  const recent = branch.slice(last).flatMap((entry) => entry.type === 'usage'
    ? [{ type: entry.type, kind: entry.kind, usage: entry.usage, note: entry.note, timestamp: entry.timestamp }]
    : isAssistant(entry) ? [{ type: entry.type, message: { role: 'assistant', usage: entry.message.usage,
      timing: entry.message.timing, timestamp: entry.message.timestamp }, timestamp: entry.timestamp }] : []);
  const agyActivityAt = isAgyPreExpiryModel(modelInfo) ? latestAgyActivityAt(branch) : null;
  return { model: modelInfo, recent, contextTokens, agyActivityAt };
}

/**
 * The cache as a sender reads it: `warm` (the next message reads the context from cache) until
 * `expiresAt`, `cold` (it is read again at full price) or `unknown` (the provider names no lifetime,
 * or nothing was sent yet). `warmingUntil` is when an active warmer stops refreshing it.
 */
export function cacheView(snapshot, nowMs, warmingUntil) {
  const state = snapshot?.state === 'warm' && Number.isFinite(snapshot.expiresAt) && snapshot.expiresAt <= nowMs ? 'cold'
    : snapshot?.state === 'warm' || snapshot?.state === 'cold' ? snapshot.state : 'unknown';
  return { state,
    ...(state === 'warm' && Number.isFinite(snapshot.expiresAt)
      ? { expiresAt: snapshot.expiresAt, minutesLeft: Math.max(0, Math.floor((snapshot.expiresAt - nowMs) / 60000)) } : {}),
    ...(Number.isFinite(warmingUntil) ? { warmingUntil } : {}) };
}

/** The warmer's end as `get_cache_warming` reports it, when it is still going to refresh. */
function warmingEnd(value) {
  if (!['scheduled', 'refreshing'].includes(value?.status?.state)) return undefined;
  return Number.isFinite(value.status.until) ? value.status.until
    : Number.isFinite(value.sessionUntil) ? value.sessionUntil : undefined;
}

/** The newest `count` readable messages of a transcript's live branch, oldest first. */
function collapseEmptyToolSteps(summaries) {
  const out = [];
  for (const item of summaries) {
    const emptyToolStep = item.role === 'assistant' && !item.text && item.toolCalls?.length > 0 && !item.isFinal;
    const prev = out.at(-1);
    const prevEmptyToolStep = prev && prev.role === 'assistant' && !prev.text && prev.toolCalls?.length > 0 && !prev.isFinal;
    if (emptyToolStep && prevEmptyToolStep) {
      // Preserve the earliest represented entryId so beforeEntryId steps cleanly before the whole run.
      out[out.length - 1] = {
        ...item,
        entryId: prev.entryId,
        at: prev.at,
        toolCalls: [...prev.toolCalls, ...item.toolCalls],
      };
    } else {
      out.push(item);
    }
  }
  return out;
}

async function recentMessages(file, id, { count, chars, tools, includeLive = false, nowMs = Date.now() }) {
  const visible = (entry) => summarize(entry, chars, { tools });
  const project = (entries) => {
    const list = entries.map(visible).filter(Boolean);
    return tools ? list : collapseEmptyToolSteps(list);
  };
  const { branch, rooted, unreadable } = await readBranch(file, (entries) => project(entries).length > count);
  if (unreadable) throw fail('unreadable', `The newest entry of conversation ${id} is larger than ${TAIL_BYTES.at(-1) / 1024 / 1024} MiB, so its recent messages cannot be read`);
  const live = includeLive ? await readLiveEntries(file, nowMs) : null;
  const merged = mergeLiveEntries(branch, live);
  let summaries = project(merged.entries);
  const archiveLink = archiveLinkOf(branch) ?? (rooted ? null : await readArchiveLinkHead(file));
  let hasOlderArchive = Boolean(archiveLink);
  if (summaries.length <= count && archiveLink) {
    const prefix = [];
    hasOlderArchive = false;
    walkArchiveBranchesSync(file, archiveLink, (segBranch) => {
      const segSummaries = project(segBranch);
      prefix.unshift(...segSummaries);
      if (prefix.length + summaries.length > count) {
        hasOlderArchive = true;
        return true;
      }
      if (archiveLinkOf(segBranch)) hasOlderArchive = true;
      return false;
    });
    summaries = [...prefix, ...summaries];
  }
  return {
    model: modelOf(branch),
    messages: summaries.slice(-count),
    truncated: summaries.length > count || !rooted || hasOlderArchive,
    liveCount: merged.liveCount,
    liveUpdatedAt: merged.liveUpdatedAt,
  };
}

/** The turn holding `entryId`, from the newest transcript file that has it. */
function turnMessagesFromEntries(entries, entryId, { count, chars, tools, offsetChars = 0, includeImage = false, imageIndex = 0 }) {
  const turn = turnAround(entries, entryId);
  if (!turn) return null;
  const targetEntry = turn.entries[turn.targetIndex];
  const image = includeImage ? extractEntryImage(targetEntry, entryId, imageIndex) : undefined;
  const pairs = turn.entries.map((entry, index) => {
    const isTarget = entry.id === entryId;
    return { index, summary: summarize(entry, chars, { tools, offsetChars: isTarget ? offsetChars : 0, forceInclude: isTarget }) };
  }).filter((pair) => pair.summary);
  const target = Math.max(0, pairs.findLastIndex((pair) => pair.index <= turn.targetIndex));
  const targetSummary = pairs[target]?.summary;
  const { messages, truncated } = windowTurn(pairs.map((pair) => pair.summary), target, count);
  return {
    model: modelOf(entries),
    messages,
    truncated,
    around: entryId,
    ...(targetSummary?.nextOffsetChars !== undefined ? { nextOffsetChars: targetSummary.nextOffsetChars } : {}),
    ...(image ? { image } : {}),
  };
}

function beforeMessagesFromBranch(branch, id, beforeEntryId, { count, chars, tools }) {
  const cursorIdx = branch.findIndex((entry) => entry.id === beforeEntryId);
  if (cursorIdx < 0) {
    throw fail('invalid', `No entry ${beforeEntryId} in ${id}; pass an entryId that session_read or session_search returned for it`);
  }
  const list = branch.slice(0, cursorIdx).map((entry) => summarize(entry, chars, { tools })).filter(Boolean);
  const summaries = tools ? list : collapseEmptyToolSteps(list);
  return {
    model: modelOf(branch),
    messages: summaries.slice(-count),
    truncated: summaries.length > count,
    before: beforeEntryId,
  };
}

function beforeMessagesWithArchives(branch, file, id, beforeEntryId, { count, chars, tools }) {
  const project = (entries) => {
    const list = entries.map((entry) => summarize(entry, chars, { tools })).filter(Boolean);
    return tools ? list : collapseEmptyToolSteps(list);
  };
  const link = file ? archiveLinkOf(branch) : null;
  const cursorIdx = branch.findIndex((entry) => entry.id === beforeEntryId);
  if (cursorIdx >= 0) {
    let summaries = project(branch.slice(0, cursorIdx));
    if (!link || summaries.length > count) {
      return {
        model: modelOf(branch),
        messages: summaries.slice(-count),
        truncated: summaries.length > count || Boolean(link),
        before: beforeEntryId,
      };
    }
    let more = false;
    const prefix = [];
    walkArchiveBranchesSync(file, link, (segBranch) => {
      const segSummaries = project(segBranch);
      prefix.unshift(...segSummaries);
      if (prefix.length + summaries.length > count) {
        more = true;
        return true;
      }
      return false;
    });
    summaries = [...prefix, ...summaries];
    return {
      model: modelOf(branch),
      messages: summaries.slice(-count),
      truncated: summaries.length > count || more,
      before: beforeEntryId,
    };
  }
  if (!link) {
    throw fail('invalid', `No entry ${beforeEntryId} in ${id}; pass an entryId that session_read or session_search returned for it`);
  }
  let found = false;
  let more = false;
  const collected = [];
  walkArchiveBranchesSync(file, link, (segBranch) => {
    if (!found) {
      const idx = segBranch.findIndex((entry) => entry.id === beforeEntryId);
      if (idx < 0) return false;
      found = true;
      const segSummaries = project(segBranch.slice(0, idx));
      collected.unshift(...segSummaries);
      if (collected.length > count) {
        more = true;
        return true;
      }
      return false;
    }
    const segSummaries = project(segBranch);
    collected.unshift(...segSummaries);
    if (collected.length > count) {
      more = true;
      return true;
    }
    return false;
  });
  if (!found) {
    throw fail('invalid', `No entry ${beforeEntryId} in ${id}; pass an entryId that session_read or session_search returned for it`);
  }
  return {
    model: modelOf(branch),
    messages: collected.slice(-count),
    truncated: collected.length > count || more,
    before: beforeEntryId,
  };
}

async function turnMessages(files, id, entryId, { count, chars, tools, offsetChars = 0, includeImage = false, imageIndex = 0 }) {
  for (const file of [...files].reverse()) {
    const entries = await readEntries(file);
    const found = turnMessagesFromEntries(entries, entryId, { count, chars, tools, offsetChars, includeImage, imageIndex });
    if (found) return found;
  }
  throw fail('invalid', `No entry ${entryId} in ${id}; pass an entryId that session_read or session_search returned for it`);
}

async function beforeMessagesAcrossFiles(files, id, beforeEntryId, { count, chars, tools }) {
  for (const file of [...files].reverse()) {
    const branch = branchOf(await readEntries(file)).branch;
    if (branch.some((entry) => entry.id === beforeEntryId)) {
      return beforeMessagesFromBranch(branch, id, beforeEntryId, { count, chars, tools });
    }
  }
  throw fail('invalid', `No entry ${beforeEntryId} in ${id}; pass an entryId that session_read or session_search returned for it`);
}

const encodeCursor = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function decodeCursor(cursor) {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (value?.v === 1) return value;
  } catch {}
  throw fail('invalid', 'afterCursor is not a cursor returned by session wait');
}

/**
 * Everything up to the last completed assistant answer, plus the bookkeeping that
 * follows it (title, labels, model changes, compaction) until the next message: the
 * message that starts a turn and everything the unfinished turn produced stay behind.
 */
export function completedHistory(branch) {
  let end = branch.findLastIndex(isFinal) + 1;
  while (end < branch.length && branch[end].type !== 'message' && branch[end].type !== 'custom_message') end++;
  let parentId = null;
  return branch.slice(0, end).map((entry) => { const copy = { ...entry, parentId }; parentId = entry.id; return copy; });
}

/**
 * Whether the handoff message `messageId` was delivered before the assistant final `finalId`.
 * Normally the `custom_message` carrying `"messageId"` precedes the final entry, but a message
 * steered into a running AGY turn is recorded in `steeredMessageIds` before the final while its
 * `custom_message` entry is flushed right after the turn ends.
 */
export function handoffOrderInTranscript(text, messageId, finalId) {
  const final = text.indexOf(`"id":${JSON.stringify(finalId)}`);
  if (final < 0) return 'after';
  const beforeFinal = text.slice(0, final);
  const quoted = JSON.stringify(messageId);
  if (beforeFinal.includes(`"messageId":${quoted}`)) return 'before';
  for (let from = 0; ;) {
    const start = beforeFinal.indexOf('"steeredMessageIds":[', from);
    if (start < 0) break;
    const end = beforeFinal.indexOf(']', start);
    if (end < 0) break;
    if (beforeFinal.slice(start, end + 1).includes(quoted)) return 'before';
    from = end + 1;
  }
  return 'after';
}

/**
 * What a fork copies. Without `at`, the completed history. With `at` (the fingerprint of an
 * assistant message, as the app names a reply), the conversation up to the end of that
 * reply's turn: everything before the first input after it, the same point an app rewind
 * to that reply lands on (conversation-rewind findRewindTarget).
 */
export function forkedHistory(branch, at) {
  if (at === undefined) return completedHistory(branch);
  let drop;
  try { drop = findRewindTarget(branch, { keep: [at] }); }
  catch { throw fail('invalid', 'That reply is not on this conversation\'s current branch'); }
  return completedHistory(drop === null ? branch : branch.slice(0, branch.findIndex((entry) => entry.id === drop)));
}

/**
 * Writes a new conversation holding the completed history of `source`'s live branch, next to
 * it with Pi's own header and file naming (`parentSession` names the source). The source is
 * never rewritten. `title` names the copy; without one it keeps the source's title.
 * `at` ends the copy at a reply instead (forkedHistory).
 * `admit(sessionId)` runs before the file exists and returns a release; it may refuse by
 * throwing, so a refused fork leaves nothing behind. The session link's fork and the
 * engine's Management fork (host.mjs) both copy through here.
 * `side` makes the copy a side chat: the history is followed by the marker and the hidden
 * notice of side-chat.mjs, so the model knows where it is and the copied bytes stay as cached.
 */
export async function forkSessionFile({ source, sessionsDir, title, side = false, at, admit = () => () => {} }) {
  const { parseSessionEntries, migrateSessionEntries, SessionManager } = await import('@earendil-works/pi-coding-agent');
  const entries = parseSessionEntries(await readFile(source, 'utf8'));
  const header = entries.find((entry) => entry.type === 'session');
  if (!header) throw fail('invalid', `Conversation ${source} has no session header`);
  migrateSessionEntries(entries);
  // There is one companion: a copy of its conversation is an ordinary one (harness/companion).
  const copied = forkedHistory(branchOf(entries).branch.filter((entry) => !(entry.type === 'custom' && entry.customType === COMPANION_ENTRY)), at);
  if (side) {
    const taken = new Set(entries.map((entry) => entry.id));
    const newId = () => { let id; do id = randomBytes(4).toString('hex'); while (taken.has(id)); taken.add(id); return id; };
    copied.push(...sideChatEntries({ parentSessionId: header.id, parentId: copied.at(-1)?.id ?? null, newId }));
  }
  const dir = path.dirname(source);
  const root = await realpath(sessionsDir);
  if (dir !== root && !dir.startsWith(root + path.sep)) throw fail('invalid', 'Source conversation is outside this profile');
  const manager = SessionManager.create(header.cwd, dir, { parentSession: source });
  const file = manager.getSessionFile();
  const release = admit(manager.getSessionId());
  try {
    await writeFile(file, [manager.getHeader(), ...copied].map((entry) => JSON.stringify(entry)).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  } catch (error) { release(); throw error; }
  if (title) SessionManager.open(file, dir).appendSessionInfo(title);
  const metadata = await readSessionMetadata(file, await stat(file, { bigint: true }));
  return { metadata, release, copiedMessages: copied.filter((entry) => entry.type === 'message').length };
}

/**
 * One engine-wide link between the conversations of this profile. The holder exists
 * before the host does (extension factories receive it at runtime creation) and is
 * bound once the server listens; until then every method refuses.
 */
/**
 * The lead seats from Settings › Models in the order to use them now, returned beside the quota
 * line when a companion starts a lead (agent-allocation.mjs is the setting; this only renders it).
 */
export function leadAllocationLine({ usage = null, env = process.env } = {}) {
  const { allocation } = readAllocation({ env });
  const pools = usage ? leadPoolStates(usage) : [];
  return [formatSeatPicks(allocation, TOOL_SEATS.session_create, pools), formatRules(allocation)].filter(Boolean).join(' | ');
}

export function createSessionLink({ now = Date.now, pollMs = POLL_MS, followPollMs = 2000, readQuota = defaultReadQuotaLine, peerBridge,
  readAllocationLine = () => leadAllocationLine({ usage: readQuota.lastUsage?.() ?? null }), appThreads: defaultAppThreads } = {}) {
  const externalLead = new AsyncLocalStorage();
  let bound;
  const files = new Map();
  const recent = [];
  const waiters = new Set();
  const need = () => {
    if (!bound) throw fail('unavailable', 'session link is not available in this process');
    return bound;
  };
  const rows = () => need().host.directory.value.sessions ?? [];
  const row = (id) => rows().find((item) => item.sessionId === id);
  async function locate(id) {
    const { host } = need();
    const live = host.getSessionWorker(id)?.metadata?.file;
    if (live) return live;
    const cached = files.get(id);
    if (cached) {
      try { await stat(cached); return cached; } catch { files.delete(id); }
    }
    let metadata;
    try { metadata = await host.resolveSession(id); }
    catch { throw fail('unknown_session', `No conversation with id ${id}`); }
    files.set(id, metadata.file);
    return metadata.file;
  }
  async function describeExact(id) {
    const item = row(id);
    if (item) return { sessionId: id, title: item.title, cwd: item.cwd, status: item.status,
      updatedAt: item.modifiedAt ?? null, messageCount: item.messageCount ?? 0, live: item.runtimeId !== null,
      ...(item.companion === true ? { companion: true, companionId: item.companionId ?? DEFAULT_COMPANION_ID } : {}) };
    let metadata;
    try { metadata = await need().host.resolveSession(id); }
    catch {
      const app = await need().appThreads?.describe(id);
      if (app) return { sessionId: app.sessionId, title: app.title, cwd: app.cwd, status: app.status,
        updatedAt: app.updatedAt ?? null, messageCount: app.messageCount ?? 0, live: app.live, appThread: true };
      const worker = need().host.getSessionWorker(id);
      if (worker) {
        const title = worker.runtime?.session?.sessionManager?.getSessionName?.() ?? '';
        return { sessionId: id, title, cwd: worker.metadata?.cwd ?? '', status: 'idle',
          updatedAt: now(), messageCount: 0, live: true };
      }
      return null;
    }
    files.set(id, metadata.file);
    const live = Boolean(need().host.getSessionWorker(id));
    return { sessionId: id, title: metadata.title ?? '', cwd: metadata.cwd ?? '', status: live ? 'idle' : 'stored',
      updatedAt: metadata.modifiedAt ?? null, messageCount: metadata.messageCount ?? 0, live,
      ...(metadata.companion === true ? { companion: true, companionId: metadata.companionId ?? DEFAULT_COMPANION_ID } : {}) };
  }
  function readLiveBranch(id) {
    const worker = need().host.getSessionWorker(id);
    if (!worker || worker.runtime === undefined) return null;
    const sm = worker?.runtime?.session?.sessionManager;
    if (!sm) {
      throw fail('unreadable', `Live conversation ${id} exposes no readable sessionManager`);
    }
    try {
      if (typeof sm.getEntries === 'function' && typeof sm.getLeafId === 'function') {
        const branch = readAuthoritativeBranch(sm);
        return { branch, leafId: sm.getLeafId() ?? null };
      }
      if (typeof sm.getBranch === 'function') {
        const branch = sm.getBranch();
        if (!Array.isArray(branch)) throw new Error('getBranch() did not return an array');
        return { branch, leafId: sm.getLeafId?.() ?? branch.at(-1)?.id ?? null };
      }
    } catch (error) {
      // Fail closed when a live session's active branch cannot be read; never silently fall
      // back to the disk JSONL where rewound-away entries may sit at the tail.
      throw fail('unreadable', `Could not read the active branch of live conversation ${id}: ${error?.message ?? error}`);
    }
    throw fail('unreadable', `Live conversation ${id} exposes no readable session branch interface`);
  }
  function isWorkerRunning(id, describedStatus) {
    if (describedStatus === 'running') return true;
    const worker = need().host.getSessionWorker(id);
    return Boolean(worker?.runtime?.session?.isStreaming);
  }
  async function resolveCompanionTarget(ref) {
    const env = need().env;
    let resolved;
    try { resolved = resolveCompanionProfile(ref, env); }
    catch (error) { throw fail('unavailable', `Could not read companion registry: ${error?.message ?? error}`); }
    if (resolved.kind === 'none') return null;
    if (resolved.kind === 'ambiguous')
      throw fail('invalid', `Multiple companions match "${resolved.query}": ${resolved.matches.map(formatCompanionTarget).join(', ')}. Use companion:<id>.`);
    if (resolved.kind === 'unknown')
      throw fail('unknown_session', `Unknown companion "${resolved.query}". Registered companions: ${resolved.profiles.map(formatCompanionTarget).join(', ')}`);
    const { profile } = resolved;
    let stateId;
    try { stateId = readCompanionState(companionEnv(profile.id, env))?.sessionId; } catch { stateId = undefined; }
    if (typeof stateId === 'string' && stateId.trim()) {
      const stateDesc = await describeExact(stateId.trim());
      if (stateDesc) return stateDesc;
    }
    const matches = rows()
      .filter((item) => item.companion === true && (item.companionId ?? DEFAULT_COMPANION_ID) === profile.id)
      .sort((a, b) => Number(b.runtimeId !== null && b.runtimeId !== undefined) - Number(a.runtimeId !== null && a.runtimeId !== undefined)
        || ((b.modifiedAt ?? 0) - (a.modifiedAt ?? 0)));
    if (matches.length) return describeExact(matches[0].sessionId);
    throw fail('unknown_session', `${profile.title} (companion:${profile.id}) has no conversation yet (turn the companion on in Settings › Companion).`);
  }
  async function describe(id) {
    const exact = await describeExact(id);
    if (exact) return exact;
    const companion = await resolveCompanionTarget(id);
    if (companion) return companion;
    throw fail('unknown_session', `No conversation with id ${id}`);
  }
  /** The transcript's cache facts, parsed again only when the file changed. */
  const transcripts = new Map();
  async function transcriptFacts(id) {
    const file = await locate(id);
    const stats = await stat(file).catch(() => undefined);
    const key = stats ? `${stats.size}:${stats.mtimeMs}` : 'absent';
    const known = transcripts.get(file);
    if (known?.key === key) return known.facts;
    const { branch } = await readBranch(file, (entries) => entries.some(touchedCache));
    const facts = transcriptCache(branch);
    transcripts.set(file, { key, facts });
    return facts;
  }
  /**
   * Whether a conversation's prompt cache is warm and how big its context is, so a sender can
   * tell a cheap follow-up from one that re-reads the whole context. A loaded runtime answers
   * from its warmer (the refreshes it will still send count); a stored one runs no warmer, so its
   * transcript answers. Never attaches: looking must not load a runtime.
   */
  async function cacheFacts(id) {
    const facts = await transcriptFacts(id).catch(() => ({ recent: [], contextTokens: null, agyActivityAt: null }));
    const worker = need().host.getSessionWorker(id);
    let timer;
    const live = typeof worker?.request === 'function' ? await Promise.race([
      worker.request({ type: 'get_cache_warming' }).catch(() => undefined),
      new Promise((done) => { timer = setTimeout(done, WARMING_ASK_MS); }),
    ]).finally(() => clearTimeout(timer)) : undefined;
    const at = now();
    const warmingUntil = warmingEnd(live);
    const cache = isAgyPreExpiryModel(facts.model)
      ? agyCacheView(facts.agyActivityAt, at)
      : live?.cache ? cacheView(live.cache, at, warmingUntil)
      : cacheView(facts.model ? cacheSnapshot(facts.recent, facts.model, at) : undefined, at);
    return { cache, contextTokens: facts.contextTokens };
  }
  async function readCompactionSettings(worker) {
    const liveSettings = worker?.runtime?.session?.settingsManager?.getGlobalSettings?.()?.compaction;
    if (liveSettings && typeof liveSettings === 'object') return liveSettings;
    try {
      const raw = await readFile(path.join(path.dirname(need().sessionsDir), 'settings.json'), 'utf8');
      return JSON.parse(raw)?.compaction;
    } catch {
      return undefined;
    }
  }
  async function targetWillRollOnReturn(id, { cache, nowMs }) {
    let branch;
    try {
      const live = readLiveBranch(id);
      if (live) {
        branch = live.branch;
      } else {
        const file = await locate(id);
        branch = branchOf(await readEntries(file)).branch;
      }
    } catch {
      return false;
    }
    const facts = transcriptCache(branch);
    if (!facts.model) return false;
    const worker = need().host.getSessionWorker(id);
    const compactionSettings = await readCompactionSettings(worker);
    const warmingUntil = Number.isFinite(cache?.warmingUntil) ? cache.warmingUntil : undefined;
    return willRollOnReturnForBranch(branch, facts.model, {
      env: need().env,
      compactionSettings,
      cache,
      warmingUntil,
      nowMs,
    });
  }
  /**
   * The sender's own name and folder, and whether it is a companion (its words then reach a lead
   * framed as work that companion leads and assigned, and another companion as a peer's (message.mjs)); callers pass ids only.
   */
  async function sender(id) {
    const external = externalLead.getStore();
    if (external?.sessionId === id) {
      const app = await need().appThreads?.describe(id).catch(() => null);
      return app ? { sessionId: app.sessionId, title: app.title || external.title, cwd: app.cwd || external.cwd } : external;
    }
    const known = row(id);
    if (known) return { sessionId: id, title: known.title, cwd: known.cwd,
      ...(known.companion === true ? { companion: true, companionId: known.companionId ?? 'segno' } : {}) };
    const worker = need().host.getSessionWorker(id);
    // A new CLI conversation has no file until its first answer, but it is live.
    if (worker) {
      const title = worker.runtime?.session?.sessionManager?.getSessionName?.() ?? '';
      return { sessionId: id, title: title || id, cwd: worker.metadata?.cwd ?? '' };
    }
    const described = await describe(id).catch(() => undefined);
    if (!described) throw fail('unknown_session', `The sending conversation ${id} is not known to this engine`);
    return { sessionId: id, title: described.title, cwd: described.cwd };
  }
  /** Refuses floods and repeats before anything is delivered; returns a release for failed delivery. */
  function admit(from, to, text, { retry = false, inbound = true } = {}) {
    const at = now();
    while (recent.length && at - recent[0].at >= LIMITS.windowMs) recent.shift();
    // An explicit messageId is a retry the receiver judges by id (in its transcript or
    // still queued), so only an unnamed repeat is refused here by its text.
    if (!retry && recent.some((item) => item.from === from && item.to === to && item.text === text && at - item.at < LIMITS.duplicateMs))
      throw fail('duplicate', 'The same message was just sent to this conversation; wait for its answer instead of resending');
    if (recent.filter((item) => item.from === from && item.to === to).length >= LIMITS.pairPerMinute)
      throw fail('rate_limited', `At most ${LIMITS.pairPerMinute} messages per minute to one conversation`);
    if (recent.filter((item) => item.from === from && !item.alias).length >= LIMITS.senderPerMinute)
      throw fail('rate_limited', `At most ${LIMITS.senderPerMinute} messages per minute from one conversation`);
    if (inbound) {
      const received = recent.filter((item) => item.to === to);
      if (received.length >= LIMITS.inboundPerMinute)
        throw fail('rate_limited', `This conversation already received ${LIMITS.inboundPerMinute} messages in the last minute; try again later`);
      if (received.reduce((sum, item) => sum + item.text.length, 0) + text.length > LIMITS.inboundCharsPerMinute)
        throw fail('rate_limited', `This conversation already received close to ${LIMITS.inboundCharsPerMinute} characters in the last minute; try again later`);
    }
    const record = { from, to, text, at };
    recent.push(record);
    return () => { const index = recent.indexOf(record); if (index >= 0) recent.splice(index, 1); };
  }
  /**
   * A created conversation's first message was admitted under its folder, before the
   * conversation had an id. Once it has one, the same message also counts as received
   * there (pair and inbound caps), without counting twice against its sender.
   */
  function received(from, to, text) {
    const record = { from, to, text, at: now(), alias: true };
    recent.push(record);
    return () => { const index = recent.indexOf(record); if (index >= 0) recent.splice(index, 1); };
  }
  async function withClient(work) {
    const { socketPath, serverId, onError } = need();
    const client = new SessionClient({ socketPath, serverId, onError });
    try { await client.connect(); return await work(client); }
    finally { await client.close().catch(() => {}); }
  }
  /**
   * A short attachment to one conversation, the way the app's controls reach it (the context ring,
   * Stop, a rename): `work(client)` sends its commands, then the attachment goes. It loads a stored
   * conversation; the runtime idles out again on its own.
   */
  async function control(id, work) {
    return withClient(async (client) => {
      try { await client.attach(id); }
      catch (error) { throw fail(/not found/i.test(error?.message) ? 'unknown_session' : 'delivery_failed', `Could not open conversation ${id}: ${error?.message ?? error}`); }
      try { return await work(client); }
      finally { await client.detach().catch(() => {}); }
    });
  }
  /**
   * Who may stop, rename, archive or delete another conversation: a companion, never its own
   * conversation or any companion's (a companion's room keeps its name and its thread).
   */
  function manageable(from, id, verb) {
    requireId(from, 'from'); requireId(id, 'sessionId');
    if (!fromCompanion(from)) throw fail('not_companion', `Only a companion conversation can ${verb} another conversation`);
    if (from === id) throw fail('self', `A conversation cannot ${verb} itself`);
    if (row(id)?.companion === true) throw fail('companion', `A companion's conversation cannot be managed from another conversation`);
  }
  /**
   * The app's Stop (T3 bridge rpc-connection.mjs abort): Pi's abort, then the messages queued in
   * that run that the model never read are taken out and handed back, oldest first.
   */
  async function abortRun(client) {
    await client.command({ type: 'abort' });
    const state = await client.command({ type: 'get_state' }).catch(() => undefined);
    if (!state || state.isStreaming || state.isCompacting || !(Number(state.pendingMessageCount) > 0)) return [];
    const cleared = await client.command({ type: 'clear_queue' }).catch(() => null);
    return [...(cleared?.steering ?? []), ...(cleared?.followUp ?? [])].filter((text) => typeof text === 'string' && text.trim());
  }
  /**
   * Attach exactly like a GUI does, so the official router loads (or reuses) the one
   * runtime for this session file, then hand the message to that runtime's extension.
   * The attachment also keeps the runtime from idling out during the call.
   * `prepare(worker)` runs in that runtime before the message goes in. Resolves to the handler's answer.
   */
  async function deliver(to, data, prepare) {
    // The clock, scheduler and follower converge here. Use the receiving room's
    // cursor, never the sender's, and keep the user's own words untouched.
    if (fromCompanion(to) && (data.kind === 'wake' || data.kind === 'notice')) {
      const env = companionEnv(row(to).companionId ?? DEFAULT_COMPANION_ID, need().env);
      data = { ...data, text: withReadAwareness(data.text, env) };
    }
    if (data && data.mode === undefined && fromCompanion(to)) {
      const steerKey = steerKeyForDelivery(data);
      if (steerKey) {
        const companionId = row(to)?.companionId ?? 'segno';
        const allow = readSettings(companionEnv(companionId, need().env)).steer?.allow ?? [];
        if (allow.includes(steerKey)) data = { ...data, mode: 'steer' };
      }
    }
    return withClient(async (client) => {
      try { await client.attach(to); }
      catch (error) { throw fail(/not found/i.test(error?.message) ? 'unknown_session' : 'delivery_failed', `Could not open conversation ${to}: ${error?.message ?? error}`); }
      try {
        const worker = need().host.getSessionWorker(to);
        if (!worker) throw fail('delivery_failed', `Conversation ${to} has no running engine after attach`);
        if (prepare) await prepare(worker);
        try { return await worker.request({ type: 'extension_request', name: DELIVER_REQUEST, data }); }
        catch (error) {
          throw fail('delivery_failed', /Unknown extension RPC request/.test(error?.message)
            ? `Conversation ${to} cannot receive session messages (its runtime has no session-link extension)`
            : `Delivery to ${to} failed: ${error?.message ?? error}`);
        }
      } finally { await client.detach().catch(() => {}); }
    });
  }
  function envelope({ messageId, kind, from, text, attachments }) {
    // A channel delivery names where it came from instead of another conversation: the messenger,
    // the chat, who wrote and whether that is the user (harness/companion/messenger), and the
    // files it saved from that message; the receiving runtime checks them (message.mjs).
    if (kind === 'channel')
      return { v: 1, messageId, kind, from: { channel: from.channel, chatId: from.chatId, isUser: from.isUser === true,
        ...(from.name ? { name: from.name } : {}), ...(from.messageId === undefined ? {} : { messageId: from.messageId }) }, text,
        ...(attachments === undefined ? {} : { attachments }) };
    return { v: 1, messageId, kind, from: { sessionId: from.sessionId, title: from.title, cwd: from.cwd,
      ...(from.companion === true ? { companion: true, companionId: from.companionId ?? 'segno' } : {}) }, text };
  }
  const messageIdOf = (value) => {
    if (value === undefined) return randomUUID();
    const id = typeof value === 'string' ? value.trim() : '';
    if (!id || id.length > 200) throw fail('invalid', 'messageId must be a non-empty string of at most 200 characters');
    return id;
  };
  /**
   * A turn that stopped on a question to the user still reads `running` in the
   * directory. The wait listens to the target's live worker for questions asked while it
   * waits, and never attaches: observing must not start a runtime, and an attach can
   * load one. A target with no live worker is judged by its directory row and transcript.
   * `asked` keeps the questions seen per target across a worker that unloads or changes.
   */
  function listen(id, listeners, asked) {
    const worker = need().host.getSessionWorker(id);
    const current = listeners.get(id);
    if (current?.worker === worker) return;
    current?.stop();
    listeners.delete(id);
    if (typeof worker?.on !== 'function') return;
    const ids = asked.get(id) ?? asked.set(id, []).get(id);
    const onEvent = (event) => {
      if (event?.type === 'extension_ui_request' && UI_METHODS.has(event.method) && event.id !== undefined) ids.push(String(event.id));
    };
    worker.on('event', onEvent);
    listeners.set(id, { worker, stop: () => worker.off('event', onEvent) });
  }
  /** `seen` carries the last parse per file, so an unchanged transcript is not read again. */
  async function progress(id, seen, followPreviewChars) {
    let file;
    try { file = await locate(id); }
    catch (error) {
      const appProg = await need().appThreads?.progress(id, {
        following: followPreviewChars !== undefined, charsDefault: LIMITS.charsDefault, followPreviewChars, textCharsLimit: LIMITS.textChars,
      });
      if (!appProg) throw error;
      const { status: appStatus, pending: appPending, ...rest } = appProg;
      return { ...rest, appStatus, appPending };
    }
    const stats = await stat(file).catch(() => undefined);
    const isRunning = row(id)?.status === 'running';
    const liveStats = isRunning ? await stat(`${file}.live.json`).catch(() => undefined) : undefined;
    const key = `${stats ? `${file}:${stats.size}:${stats.mtimeMs}` : `${file}:absent`}|${liveStats ? `${liveStats.size}:${liveStats.mtimeMs}` : 'nolive'}`;
    let parsed = seen.get(id)?.key === key ? seen.get(id).progress : undefined;
    if (!parsed) {
      const { branch } = await readBranch(file, (entries) => entries.some(isFinal));
      const live = isRunning ? await readLiveEntries(file, now()) : null;
      const merged = mergeLiveEntries(branch, live);
      parsed = { leaf: branch.at(-1)?.id ?? null, ...progressOf(merged.entries, followPreviewChars) };
      seen.set(id, { key, progress: parsed });
    }
    return parsed;
  }
  async function snapshot(id, seen, listeners, asked, followPreviewChars) {
    const prog = await progress(id, seen, followPreviewChars);
    if (prog.appStatus !== undefined) {
      const { appStatus, appPending = [], ...rest } = prog;
      const ids = asked.get(id) ?? asked.set(id, []).get(id);
      for (const reqId of appPending) if (!ids.includes(String(reqId))) ids.push(String(reqId));
      return { status: appStatus, ui: [...new Set(ids)], pending: appPending, ...rest };
    }
    const status = row(id)?.status ?? (need().host.getSessionWorker(id) ? 'idle' : 'stored');
    listen(id, listeners, asked);
    return { status, ui: [...new Set(asked.get(id) ?? [])], pending: need().host.pendingQuestions?.(id) ?? [], ...prog };
  }
  /**
   * Whether the handoff message was written before the final `finalId` ('before'), after it or not
   * at all ('after'). The transcript is append-only, so file order is write order.
   */
  async function handoffOrder(id, messageId, finalId, cache) {
    let file;
    try { file = await locate(id); }
    catch {
      return (await need().appThreads?.handoffOrder(id, messageId, finalId)) ?? 'after';
    }
    // The transcript only grows, and the final is already in it, so the order of the two never
    // changes: keyed without size, a running lead's appends do not re-read the whole file each poll.
    const key = `${file}:${messageId}:${finalId}`;
    if (cache.get(id)?.key === key) return cache.get(id).order;
    const text = await readFile(file, 'utf8').catch(() => '');
    const order = handoffOrderInTranscript(text, messageId, finalId);
    cache.set(id, { key, order });
    return order;
  }
  const cursorOf = (state) => encodeCursor({ v: 1, final: state.final?.entryId ?? null, leaf: state.leaf,
    waiting: state.status === 'waiting', ui: [...state.ui].sort() });

  /**
   * The waits a lead's last turn left that will wake it again: the terminal's awaited wakes (the
   * ones the app keeps a turn open for), background bash/monitor/research/eval/auto-compact work
   * and undelivered wakes, subagents still running or owing their completion, and an active goal
   * that continues the lead by itself.
   * null when no runtime holds the conversation; a source that cannot answer holds nothing.
   */
  async function awaitedWork(id) {
    const worker = need().host.getSessionWorker(id);
    if (!worker) return null;
    let taskStatusUnknown = false;
    const ask = (name, onError) => {
      let timer;
      return Promise.race([worker.request({ type: 'extension_request', name }).catch((error) => {
        onError?.(error);
        return undefined;
      }),
        new Promise((done) => { timer = setTimeout(done, WARMING_ASK_MS); })]).finally(() => clearTimeout(timer));
    };
    const [wakes, tasks, terminal, research, codemode, autoCompact, goal] = await Promise.all([
      ask(AWAITED_WAKES_REQUEST),
      ask(PENDING_WORK_REQUEST, (error) => {
        taskStatusUnknown = !/Unknown extension RPC request/.test(error?.message);
      }),
      ask(TERMINAL_PENDING_WORK_REQUEST),
      ask(RESEARCH_PENDING_WORK_REQUEST),
      ask(CODEMODE_PENDING_WORK_REQUEST),
      ask(AUTO_COMPACT_PENDING_WORK_REQUEST),
      ask(GOAL_PENDING_REQUEST),
    ]);
    const count = (value) => { const number = Number(value); return Number.isFinite(number) && number > 0 ? number : 0; };
    const pendingCount = (entry) => count(entry?.active) + count(entry?.undelivered);
    // An active goal starts the lead's next turn itself, so the end of this one is not the end of the work.
    // A runtime that did not answer (slow, or without the goal extension) is no "nothing is coming": the stored goal decides.
    const goalComing = goal === undefined ? (await goalOf(id))?.status === 'active' : goal.pending === true;
    const total = (Array.isArray(wakes?.items) ? wakes.items.length : 0)
      + pendingCount(tasks)
      + pendingCount(terminal)
      + pendingCount(research)
      + pendingCount(codemode)
      // Only in-flight wrap-up/compaction/checkpoint (`active`) holds a finished lead; an idle pre-expiry timer (`scheduled`) must not delay companion notices.
      + count(autoCompact?.active)
      + (goalComing ? 1 : 0);
    return total > 0 ? total : taskStatusUnknown ? 1 : 0;
  }
  /**
   * The lead's goal as its goal extension stores it beside the transcript (pi-runtime
   * user-commands-agent goal/store.mjs goalStoreRef): status and, when blocked, why. Read from the
   * file so a lead whose runtime unloaded still tells how its goal ended.
   */
  async function goalOf(id) {
    try {
      const file = await locate(id);
      const stored = JSON.parse(await readFile(path.join(path.dirname(file), 'extensions', 'goal', `${encodeURIComponent(id)}.json`), 'utf8'));
      const goal = stored?.goal;
      if (!goal || typeof goal.status !== 'string') return undefined;
      return { status: goal.status, ...(typeof goal.blockedReason === 'string' && goal.blockedReason ? { reason: goal.blockedReason } : {}) };
    } catch { return undefined; }
  }
  /** The companion's handoffs are followed while they can still go on (companion-follow.mjs). */
  const fromCompanion = (id) => row(id)?.companion === true;
  const companionProfileId = (sessionId) => row(sessionId)?.companionId ?? DEFAULT_COMPANION_ID;
  const isOwnedLead = (targetId, ownerCompanionId) => {
    const item = row(targetId);
    if (!item || item.companion === true || item.companionLead !== true || item.sideChatOf) return false;
    return (item.companionId ?? DEFAULT_COMPANION_ID) === ownerCompanionId;
  };
  function createCompanionFollower({ store, onError, external = false, companionId }) {
    const seen = new Map();
    const listeners = new Map();
    const asked = new Map();
    const orders = new Map();
    return createFollower({ store, onError, pollMs: followPollMs, awaiting: awaitedWork,
      // A worker listened to keeps its whole runtime reachable: let go of it with the follow.
      release: (id) => {
        listeners.get(id)?.stop();
        for (const map of [listeners, seen, asked, orders]) map.delete(id);
      },
      ...(external ? { noticeTries: Infinity, strictStore: true } : {}),
      // Only leads created by this companion stay followed after their handed turn ends.
      // Another companion or a session the companion only messaged is told once and let go.
      followsOn: (id, record) => !external && !fromCompanion(id)
        && (record?.owned === true || isOwnedLead(id, companionId ?? companionProfileId(record?.companionId))),
      inspect: async (id, record) => {
        const described = await describe(id);
        // Only companions get a separate full-answer file; keep ordinary app leads' report window.
        const current = await snapshot(id, seen, listeners, asked, external ? LIMITS.charsDefault : LIMITS.followPreviewChars);
        const handoff = record?.messageId && current.final ? await handoffOrder(id, record.messageId, current.final.entryId, orders) : undefined;
        const goal = await goalOf(id);
        return { ...current, title: described.title, cwd: described.cwd, ...(handoff ? { handoff } : {}), ...(goal ? { goal } : {}) };
      },
      ...(!external ? { saveReport: async (companionId, targetId, final) => {
        if (fromCompanion(targetId)) return;
        // App-backed conversations have no Pi transcript; store their report beside
        // the receiving transcript so it still belongs to a conversation's artifacts.
        const file = await locate(targetId).catch(() => locate(companionId));
        const dir = `${file.replace(/\.jsonl$/, '')}-artifacts`;
        return writeFollowReport(path.join(dir, 'follow-reports'), targetId, final);
      } } : {}),
      notify: async (companionId, targetId, text, completed, event) => {
        if (external) return need().host.threadRequests.add(externalNotice(companionId, targetId, text, event));
        const lead = completed && !fromCompanion(targetId);
        if (lead && completed.handoffAck) return;
        const about = await describe(targetId);
        const data = envelope({ messageId: randomUUID(), kind: 'notice', from: { sessionId: targetId, title: about.title, cwd: about.cwd }, text });
        if (lead && completed.repeatOf?.steps.length) data.repeatOf = completed.repeatOf;
        return deliver(companionId, data);
      },
    });
  }

  function followExternal(targetId, options) {
    const origin = externalLead.getStore()?.origin;
    if (!origin) return {};
    try {
      need().externalFollower.follow(targetId, origin.threadId, { ...options, originRunId: origin.runId,
        key: JSON.stringify([origin.threadId, origin.runId, targetId]) });
    } catch (error) {
      throw fail('delivery_failed', `Work was sent to ${targetId}, but its completion notice could not be saved: ${error.message}`);
    }
    return { background: true, next: 'Completion, failure or a question wakes this thread automatically. Do not wait or poll. Continue other work; end your turn when none remains.' };
  }

  const api = {
    async list({ cwd, query, limit } = {}) {
      need();
      const max = clamp(limit, LIMITS.listDefault, 1, LIMITS.listMax, 'limit');
      let cwds;
      if (cwd !== undefined) {
        if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw fail('invalid', 'cwd must be an absolute path');
        cwds = new Set([path.resolve(cwd), await realpath(cwd).catch(() => path.resolve(cwd))]);
      }
      if (query !== undefined && typeof query !== 'string') throw fail('invalid', 'query must be a string');
      const needle = query?.trim().toLowerCase();
      // A companion's conversation answers to the names people call it by (registry title and
      // aliases) and to "companion": a lead told "세뇨가 한 거" found Segno's only by guessing its folder.
      const names = new Map();
      const companionNames = (item) => {
        if (item.companion !== true) return null;
        const id = item.companionId ?? DEFAULT_COMPANION_ID;
        if (!names.has(id)) {
          try { const profile = companionProfile(id, need().env); names.set(id, [profile.title, ...companionAliases(profile)]); }
          catch { names.set(id, [id]); }
        }
        return names.get(id);
      };
      const matches = rows().filter((item) => (!cwds || cwds.has(item.cwd)) && (!needle ||
        [item.title, item.cwd, item.sessionId, ...(companionNames(item)
          ? ['companion', `companion:${item.companionId ?? DEFAULT_COMPANION_ID}`, item.companionId ?? DEFAULT_COMPANION_ID, ...companionNames(item)]
          : [])]
          .some((value) => String(value ?? '').toLowerCase().includes(needle))));
      const live = (item) => item.runtimeId !== null && item.runtimeId !== undefined;
      const appList = [...((await need().appThreads?.list({ cwd, query })) ?? []), ...await need().remote.list(cwds, needle, max)];
      const piIds = new Set(matches.map((item) => item.sessionId));
      const combined = [
        ...matches.map((item, index) => ({ kind: 'pi', item, isLive: live(item), updatedAt: item.modifiedAt ?? 0, index })),
        ...appList.filter((item) => !piIds.has(item.sessionId))
          .map((item, idx) => ({ kind: 'app', item, isLive: Boolean(item.live), updatedAt: item.updatedAt ?? 0, index: matches.length + idx })),
      ].sort((a, b) => (Number(b.isLive) - Number(a.isLive)) || (b.updatedAt - a.updatedAt) || (a.index - b.index));
      return { sessions: await Promise.all(combined.slice(0, max).map(async (entry) => {
        if (entry.kind === 'app') return entry.item;
        let liveCount = 0;
        let liveUpdatedAt = null;
        if (entry.item.status === 'running') {
          const file = await locate(entry.item.sessionId).catch(() => null);
          const live = file ? await readLiveEntries(file, now()) : null;
          if (live) { liveCount = live.entries.length; liveUpdatedAt = live.updatedAt; }
        }
        const modifiedAt = entry.item.modifiedAt ?? null;
        const companion = companionNames(entry.item);
        return {
          sessionId: entry.item.sessionId, title: entry.item.title, cwd: entry.item.cwd,
          ...(companion ? { companion: companion.join(' / ') } : {}),
          status: entry.item.status, live: entry.isLive,
          updatedAt: liveUpdatedAt ? Math.max(modifiedAt ?? 0, liveUpdatedAt) : modifiedAt,
          messageCount: (entry.item.messageCount ?? 0) + liveCount,
          ...await cacheFacts(entry.item.sessionId),
        };
      })),
      truncated: combined.length > max };
    },
    /**
     * One conversation, or one subagent or team member by its st_ id. `view` picks what to read:
     * its messages (the recent ones, or with `entryId` the turn holding that entry), its context
     * notes, or the shared board of its team runs. The messages overview also lists the subagents
     * and team runs a conversation started, when it has any.
     */
    async read({ sessionId, messages, maxCharsPerMessage, entryId, beforeEntryId, offsetChars, includeTools, includeImage, imageIndex, view, notePath, callerSessionId, activeBranch } = {}) {
      requireId(sessionId, 'sessionId');
      if (sessionId === 'current') {
        if (typeof callerSessionId !== 'string' || !callerSessionId) {
          throw fail('invalid', 'sessionId "current" requires an active conversation');
        }
        sessionId = callerSessionId;
        activeBranch = true;
      }
      const shown = view ?? 'messages';
      if (!VIEWS.has(shown)) throw fail('invalid', 'view must be messages, notes or board');
      if (includeTools !== undefined && typeof includeTools !== 'boolean') throw fail('invalid', 'includeTools must be a boolean');
      if (includeImage !== undefined && typeof includeImage !== 'boolean') throw fail('invalid', 'includeImage must be a boolean');
      if (imageIndex !== undefined && (!Number.isSafeInteger(imageIndex) || imageIndex < 0 || imageIndex > 1000)) {
        throw fail('invalid', 'imageIndex must be an integer between 0 and 1000');
      }
      if (offsetChars !== undefined && (!Number.isSafeInteger(offsetChars) || offsetChars < 0)) {
        throw fail('invalid', 'offsetChars must be a non-negative integer');
      }
      if (entryId !== undefined && (typeof entryId !== 'string' || !entryId)) throw fail('invalid', 'entryId must be an entry id from session_read or session_search');
      if (beforeEntryId !== undefined && (typeof beforeEntryId !== 'string' || !beforeEntryId)) throw fail('invalid', 'beforeEntryId must be an entry id from session_read or session_search');
      if (entryId !== undefined && beforeEntryId !== undefined) throw fail('invalid', 'Pass either entryId or beforeEntryId, not both');
      if (beforeEntryId !== undefined && shown !== 'messages') throw fail('invalid', 'beforeEntryId is only supported with view "messages"');
      if (offsetChars !== undefined && offsetChars > 0 && entryId === undefined) throw fail('invalid', 'offsetChars requires entryId');
      if (includeImage === true && entryId === undefined) throw fail('invalid', 'includeImage requires entryId');
      if (includeImage === true && shown !== 'messages') throw fail('invalid', 'includeImage is only supported with view "messages"');
      if (notePath !== undefined && (typeof notePath !== 'string' || !notePath)) throw fail('invalid', 'notePath must be a note path');
      const count = clamp(messages, entryId === undefined ? LIMITS.readDefault : LIMITS.readMax, 1, LIMITS.readMax, 'messages');
      const chars = clamp(maxCharsPerMessage, LIMITS.charsDefault, 1, LIMITS.charsMax, 'maxCharsPerMessage');
      const offset = offsetChars ?? 0;
      const tools = includeTools === true;
      const wantImage = includeImage === true;
      const imgIndex = imageIndex ?? 0;
      const { inspector } = need();
      if (need().remote.has(sessionId)) {
        if (shown !== 'messages' || wantImage) throw fail('unavailable', 'Peer threads expose text messages only');
        return need().remote.read(sessionId, { count, chars, entryId, beforeEntryId, offset, tools });
      }

      if (isAgentId(sessionId)) {
        const found = await inspector.agent(sessionId);
        if (!found) throw fail('unknown_session', `No conversation or subagent with id ${sessionId}`);
        const head = { agent: found.info };
        if (shown === 'notes') return { ...head, ...(found.sessionUuid ? await inspector.notes(found.sessionUuid, { chars, notePath }) : { available: false, notes: [] }) };
        if (shown === 'board') return { ...head, teams: await inspector.boards({ agentId: sessionId }) };
        if (!found.files.length) {
          if (entryId !== undefined) throw fail('invalid', `No entry ${entryId} in ${sessionId}; pass an entryId that session_read or session_search returned for it`);
          if (beforeEntryId !== undefined) throw fail('invalid', `No entry ${beforeEntryId} in ${sessionId}; pass an entryId that session_read or session_search returned for it`);
          return { ...head, messages: [], truncated: false };
        }
        let read;
        if (entryId !== undefined) {
          read = await turnMessages(found.files, sessionId, entryId, { count, chars, tools, offsetChars: offset, includeImage: wantImage, imageIndex: imgIndex });
        } else if (beforeEntryId !== undefined) {
          read = await beforeMessagesAcrossFiles(found.files, sessionId, beforeEntryId, { count, chars, tools });
        } else {
          read = await recentMessages(found.files.at(-1), sessionId, { count, chars, tools });
        }
        return {
          ...head,
          messages: read.messages,
          ...(read.around ? { around: read.around } : {}),
          ...(read.before ? { before: read.before } : {}),
          ...(read.nextOffsetChars !== undefined ? { nextOffsetChars: read.nextOffsetChars } : {}),
          ...(read.image ? { image: read.image } : {}),
          truncated: read.truncated,
        };
      }

      const described = await describe(sessionId);
      const resolvedId = described.sessionId;
      const session = { sessionId: resolvedId, title: described.title, cwd: described.cwd, status: described.status };
      if (shown === 'notes') return { session, ...await inspector.notes(resolvedId, { chars, notePath }) };
      if (shown === 'board') return { session, teams: await inspector.boards({ sessionId: resolvedId, cwd: described.cwd }) };
      let read;
      let cacheInfo;
      if (described.appThread) {
        if (wantImage) throw fail('invalid', 'includeImage is only supported for Rubato session transcripts');
        read = await need().appThreads.read(resolvedId, { count, chars, tools, entryId, beforeEntryId, offsetChars: offset });
        if (!read) throw fail('unknown_session', `No conversation with id ${sessionId}`);
        cacheInfo = { cache: { state: 'unknown' }, contextTokens: null };
      } else {
        const liveBranch = readLiveBranch(resolvedId);
        const file = await locate(resolvedId).catch((error) => {
          if (liveBranch) return null;
          throw error;
        });
        const activeOnly = activeBranch === true;
        const loadActiveEntries = async () => {
          const base = liveBranch ? liveBranch.branch : branchOf(await readEntries(file)).branch;
          if (file && isWorkerRunning(resolvedId, described.status)) {
            const live = await readLiveEntries(file, now());
            return mergeLiveEntries(base, live, { requireBranchMatch: activeOnly });
          }
          return { entries: base, liveCount: 0, liveUpdatedAt: null };
        };
        if (entryId !== undefined) {
          if (activeOnly) {
            const merged = await loadActiveEntries();
            read = turnMessagesFromEntries(merged.entries, entryId, { count, chars, tools, offsetChars: offset, includeImage: wantImage, imageIndex: imgIndex });
            if (!read && file) {
              const link = archiveLinkOf(merged.entries);
              if (link) {
                walkArchiveBranchesSync(file, link, (segBranch) => {
                  const hit = turnMessagesFromEntries(segBranch, entryId, { count, chars, tools, offsetChars: offset, includeImage: wantImage, imageIndex: imgIndex });
                  if (hit) { read = { ...hit, model: modelOf(merged.entries) ?? hit.model }; return true; }
                  return false;
                });
              }
            }
            if (!read) throw fail('invalid', `No entry ${entryId} on the active branch of ${resolvedId}; pass an entryId from the current branch`);
          } else {
            const mergedLive = liveBranch ? await loadActiveEntries() : null;
            const fromLive = mergedLive ? turnMessagesFromEntries(mergedLive.entries, entryId, { count, chars, tools, offsetChars: offset, includeImage: wantImage, imageIndex: imgIndex }) : null;
            const filesToSearch = file ? [...await archiveSegmentFiles(file), file] : [];
            read = fromLive ?? await turnMessages(filesToSearch, resolvedId, entryId, { count, chars, tools, offsetChars: offset, includeImage: wantImage, imageIndex: imgIndex });
          }
        } else if (beforeEntryId !== undefined) {
          const merged = await loadActiveEntries();
          read = beforeMessagesWithArchives(merged.entries, file, resolvedId, beforeEntryId, { count, chars, tools });
        } else if (liveBranch) {
          const merged = await loadActiveEntries();
          const list = merged.entries.map((entry) => summarize(entry, chars, { tools })).filter(Boolean);
          let summaries = tools ? list : collapseEmptyToolSteps(list);
          const link = file ? archiveLinkOf(merged.entries) : null;
          let hasOlderArchive = Boolean(link);
          if (summaries.length <= count && link) {
            const prefix = [];
            hasOlderArchive = false;
            walkArchiveBranchesSync(file, link, (segBranch) => {
              const segList = segBranch.map((entry) => summarize(entry, chars, { tools })).filter(Boolean);
              const segSummaries = tools ? segList : collapseEmptyToolSteps(segList);
              prefix.unshift(...segSummaries);
              if (prefix.length + summaries.length > count) {
                hasOlderArchive = true;
                return true;
              }
              if (archiveLinkOf(segBranch)) hasOlderArchive = true;
              return false;
            });
            summaries = [...prefix, ...summaries];
          }
          read = {
            model: modelOf(liveBranch.branch),
            messages: summaries.slice(-count),
            truncated: summaries.length > count || hasOlderArchive,
            liveCount: merged.liveCount,
            liveUpdatedAt: merged.liveUpdatedAt,
          };
        } else {
          read = await recentMessages(file, resolvedId, { count, chars, tools, includeLive: described.status === 'running', nowMs: now() });
        }
        cacheInfo = file ? await cacheFacts(resolvedId) : { cache: { state: 'unknown' }, contextTokens: null };
      }
      const result = {
        session: {
          ...session,
          model: read.model,
          updatedAt: read.liveUpdatedAt ? Math.max(described.updatedAt ?? 0, read.liveUpdatedAt) : described.updatedAt,
          messageCount: described.messageCount + (read.liveCount ?? 0),
          ...cacheInfo },
        messages: read.messages,
        ...(read.around ? { around: read.around } : {}),
        ...(read.before ? { before: read.before } : {}),
        ...(read.nextOffsetChars !== undefined ? { nextOffsetChars: read.nextOffsetChars } : {}),
        ...(read.image ? { image: read.image } : {}),
        truncated: read.truncated,
      };
      if (entryId === undefined && beforeEntryId === undefined) {
        // Only what exists: a conversation that started no subagent or team reads exactly as before.
        const { agents, agentsTruncated, teams } = await inspector.related(resolvedId, described.cwd);
        if (agents.length) result.agents = agents;
        if (agentsTruncated) result.agentsTruncated = true;
        if (teams.length) result.teams = teams;
      }
      return result;
    },
    /**
     * Full-text search over conversations and the transcripts of their subagents and team members.
     * Rank titles and entries across stores; tool calls and output count only
     * with `includeTools`. `exclude` drops one conversation (the caller's own) from a broad search.
     */
    async search({ query, cwd, sessionId, includeTools, limit, exclude, callerSessionId, activeBranch } = {}) {
      const { inspector } = need();
      if (typeof query !== 'string' || !query.trim()) throw fail('invalid', 'query must be a non-empty string');
      if (query.length > LIMITS.queryChars) throw fail('too_long', `query is ${query.length} characters; the limit is ${LIMITS.queryChars}`);
      if (cwd !== undefined && (typeof cwd !== 'string' || !path.isAbsolute(cwd))) throw fail('invalid', 'cwd must be an absolute path');
      if (includeTools !== undefined && typeof includeTools !== 'boolean') throw fail('invalid', 'includeTools must be a boolean');
      if (exclude !== undefined) requireId(exclude, 'exclude');
      if (sessionId === 'current') {
        if (typeof callerSessionId !== 'string' || !callerSessionId) {
          throw fail('invalid', 'sessionId "current" requires an active conversation');
        }
        sessionId = callerSessionId;
        activeBranch = true;
      }
      let targetId = sessionId;
      let targetDesc;
      if (sessionId !== undefined) {
        requireId(sessionId, 'sessionId');
        if (!isAgentId(sessionId)) {
          targetDesc = await describe(sessionId);
          targetId = targetDesc.sessionId;
        }
      }
      let liveSession;
      if (activeBranch === true && targetId && !isAgentId(targetId) && !targetDesc?.appThread) {
        const liveBranch = readLiveBranch(targetId);
        const file = await locate(targetId).catch(() => null);
        const running = isWorkerRunning(targetId, targetDesc?.status);
        if (!liveBranch) {
          if (!file) {
            throw fail('unreadable', `Could not read the active branch of conversation ${targetId}`);
          }
          // Defer disk transcript parsing and branch resolution into inspector/search worker
          // so large stored transcripts never parse on pi-server's main event loop.
          liveSession = {
            id: targetId,
            key: file,
            cwd: targetDesc?.cwd ?? '',
            title: targetDesc?.title ?? '',
            updatedAt: targetDesc?.updatedAt ?? now(),
            fromFile: true,
            includeLive: running,
            nowMs: now(),
          };
        } else {
          const branch = liveBranch.branch;
          if (!branch) {
            throw fail('unreadable', `Could not read the active branch of conversation ${targetId}`);
          }
          let effectiveEntries = branch;
          let liveStamp = null;
          if (file && running) {
            const live = await readLiveEntries(file, now());
            const merged = mergeLiveEntries(branch, live, { requireBranchMatch: true });
            if (merged.liveCount > 0) {
              effectiveEntries = merged.entries;
              liveStamp = `${merged.liveUpdatedAt ?? ''}:${merged.liveCount}`;
            }
          }
          const leafId = liveBranch.leafId;
          const tools = includeTools === true;
          liveSession = {
            id: targetId,
            key: file ?? `live:${targetId}`,
            cwd: targetDesc?.cwd ?? '',
            title: targetDesc?.title ?? '',
            updatedAt: targetDesc?.updatedAt ?? now(),
            stamp: JSON.stringify(['live', leafId, effectiveEntries.length, liveStamp]),
            entries: projectEntriesForSearch(effectiveEntries, tools),
          };
        }
      }
      const max = clamp(limit, INSPECT_LIMITS.searchDefault, 1, INSPECT_LIMITS.searchMax, 'limit');
      const result = await inspector.search({ query, ...(cwd === undefined ? {} : { cwd: path.resolve(cwd) }), sessionId: targetId,
        tools: includeTools === true, limit: max, exclude, ...(liveSession ? { liveSession } : {}) });
      if (result.unknown) throw fail('unknown_session', `No conversation or subagent with id ${sessionId}`);
      delete result.unknown;
      return result;
    },
    async wait({ targets, timeoutMs, signal } = {}) {
      need();
      if (!Array.isArray(targets) || !targets.length) throw fail('invalid', 'targets must list at least one conversation');
      if (targets.length > LIMITS.waitTargets) throw fail('invalid', `At most ${LIMITS.waitTargets} targets`);
      const timeout = clamp(timeoutMs, LIMITS.waitMaxMs, 0, LIMITS.waitMaxMs, 'timeoutMs');
      const deadline = now() + timeout;
      const stop = new AbortController();
      const ended = new Promise((resolve) => stop.signal.addEventListener('abort', () => resolve(undefined), { once: true }));
      const end = () => stop.abort();
      const budget = setTimeout(end, timeout);
      signal?.addEventListener('abort', end, { once: true });
      if (signal?.aborted) end();
      const watched = [];
      const seen = new Map();
      const listeners = new Map();
      const asked = new Map();
      let wake = null;
      const waiter = { stop: end };
      waiters.add(waiter);
      try {
        for (const target of targets) {
          const rawId = requireId(target?.sessionId, 'targets[].sessionId');
          const remote = need().remote;
          const id = remote.has(rawId) ? rawId : (await describe(rawId)).sessionId;
          const poll = remote.has(id)
            ? () => remote.snapshot(id, timeout ? stop.signal : signal)
            : () => snapshot(id, seen, listeners, asked);
          const current = await poll();
          // Without a cursor the caller has seen nothing since it sent: a pending question
          // wakes at once, and so does the answer of a target that already finished. Only
          // a running target's latest answer counts as seen, so the wait is for its next one.
          const base = target.afterCursor === undefined
            ? { ...decodeCursor(cursorOf(current)), waiting: false, ui: [], ...(BUSY.has(current.status) ? {} : { final: null }) }
            : decodeCursor(requireId(target.afterCursor, 'afterCursor'));
          watched.push({ id, base, baseCursor: encodeCursor(base), current, poll });
        }
        const judge = ({ id, base, current }) => {
          if ((current.status === 'waiting' && !base.waiting) || current.ui.some((request) => !base.ui?.includes(request)))
            return { sessionId: id, cursor: cursorOf(current), reason: 'needs-attention', status: current.status,
              ...(current.latestAssistant ? { latestAssistant: current.latestAssistant } : {}) };
          // Commentary and tool steps stream while the target is busy; only a finished turn counts.
          if (!BUSY.has(current.status) && current.final && current.final.entryId !== base.final)
            return { sessionId: id, cursor: cursorOf(current), reason: 'completed', status: current.status, latestAssistant: current.final };
        };
        for (;;) {
          for (const item of watched) { wake = judge(item); if (wake) break; }
          if (wake || now() >= deadline || !bound || stop.signal.aborted) break;
          let timer;
          await Promise.race([ended, new Promise((resolve) => { timer = setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - now()))); })]);
          clearTimeout(timer);
          if (!bound || stop.signal.aborted) break;
          for (const item of watched) item.current = await item.poll();
        }
      } catch (error) {
        if (!stop.signal.aborted || error.name !== 'AbortError') throw error;
      } finally {
        waiters.delete(waiter);
        clearTimeout(budget);
        signal?.removeEventListener('abort', end);
        end();
        for (const listener of listeners.values()) listener.stop();
      }
      return {
        timedOut: !wake,
        wake: wake ?? null,
        polls: watched.map(({ id, baseCursor, current }) => {
          const cursor = cursorOf(current);
          return { sessionId: id, cursor, changed: cursor !== baseCursor, status: current.status,
            ...(current.latestAssistant ? { latestAssistant: current.latestAssistant } : {}),
            ...(current.latestTool ? { latestTool: current.latestTool } : {}) };
        }),
      };
    },
    /**
     * `mode` is how a running target takes it: `steer` (default) inside that run at its next step,
     * `queue` after its current run. An idle target starts a turn either way. The answer's
     * `delivery` is what the target's handler did (`started`, `steered`, `queued`).
     */
    async send({ from, to, text, messageId, sourceEntryId, mode = 'steer', allowCold = false } = {}) {
      requireId(from, 'from'); requireId(to, 'to'); requireText(text);
      if (!SEND_MODES.includes(mode)) throw fail('invalid', `mode must be one of ${SEND_MODES.join(', ')}`);
      const id = messageIdOf(messageId);
      if (from === to) throw fail('self_send', 'A conversation cannot send a message to itself');
      const origin = await sender(from);
      if (need().remote.has(to)) {
        const release = admit(from, to, text);
        try {
          const sent = await need().remote.send(to, text);
          return { ...sent, cursor: cursorOf({ status: 'running', ui: [] }) };
        }
        catch (error) { release(); throw error; }
      }
      const targetDesc = await describe(to);
      const targetId = targetDesc.sessionId;
      if (from === targetId || origin.sessionId === targetId)
        throw fail('self_send', 'A conversation cannot send a message to itself');
      const targetIsCompanion = targetDesc.companion === true || fromCompanion(targetId);
      // Looked at before the rate limiter counts it: a refused message costs nothing and can be sent again.
      if (!targetDesc.appThread && fromCompanion(from) && allowCold !== true) {
        const { cache, contextTokens } = await cacheFacts(targetId);
        if (cache.state !== 'warm' && Number.isFinite(contextTokens) && contextTokens > COLD_SEND_TOKENS) {
          const rollsOnReturn = !targetIsCompanion && await targetWillRollOnReturn(targetId, { cache, nowMs: now() });
          if (!rollsOnReturn) {
            throw fail('cold_context', `That conversation's prompt cache is ${cache.state} and it holds about ${contextTokens} tokens ` +
              `(the limit is ${COLD_SEND_TOKENS}), so this message would read all of it again at full price. Nothing was sent. ` +
              'For a small check, start a new lead with session_create (a cheap model is fine for read-only checks). ' +
              'If the context there is really needed, send again with allowCold: true.');
          }
        }
      }
      const release = admit(from, targetId, text, { retry: messageId !== undefined });
      // Read before delivering, so an answer written before this call returns is still after it.
      let cursor, before;
      const busy = BUSY.has(targetDesc.appThread ? targetDesc.status : row(targetId)?.status);
      try {
        before = await progress(targetId, new Map());
        cursor = encodeCursor({ v: 1, final: before.final?.entryId ?? null, leaf: before.leaf, waiting: false, ui: [] });
      } catch (error) { release(); throw error; }
      let answer;
      const data = envelope({ messageId: id, kind: 'message', from: origin, text });
      if (targetIsCompanion && typeof sourceEntryId === 'string') data.sourceEntryId = sourceEntryId;
      if (targetDesc.appThread) {
        try {
          answer = await need().host.threadRequests.dispatch({
            sessionId: targetId, threadId: targetId, action: 'send', data, mode,
          });
        } catch (error) { release(); throw fail(error.code ?? 'delivery_failed', error.message ?? String(error)); }
      } else {
        // A companion's word to a lead whose goal is paused or blocked restarts the goal (the goal extension decides whether it was).
        const resumeGoal = fromCompanion(from) && !targetIsCompanion
          ? async (worker) => {
            try { await worker.request({ type: 'extension_request', name: GOAL_RESUME_REQUEST }); }
            // A runtime without the goal extension has no goal to resume; any other failure leaves the goal as it was, so the message is not sent.
            catch (error) { if (!/Unknown extension RPC request/.test(error?.message)) throw fail('delivery_failed', `Could not resume the goal of ${targetId}: ${error?.message ?? error}`); }
          } : undefined;
        // When a running non-companion Pi session is watched by the app, route `mode: "queue"`
        // through T3's own queue so PC and mobile show the queued message immediately (and allow
        // steering or cancelling it). Fall back to Pi's in-runtime queue when no app is polling
        // or the thread has no active run yet.
        let queuedInApp = null;
        if (mode === 'queue' && busy && !targetIsCompanion && need().host.hasThreadRequestConsumer?.()) {
          try {
            queuedInApp = await need().host.threadRequests.dispatch(
              { sessionId: targetId, action: 'send', data, mode: 'queue', requireActiveRun: true },
              { timeoutMs: 3000 },
            );
          } catch {
            queuedInApp = null;
          }
        }
        if (queuedInApp) {
          answer = queuedInApp;
        } else {
          try { answer = await deliver(targetId, mode === 'steer' ? { ...data, mode } : data, resumeGoal); }
          catch (error) { release(); throw error; }
        }
      }
      if (fromCompanion(from)) need().followerFor(from).follow(targetId, from, {
        final: before.final?.entryId ?? null, busy, messageId: id,
        ...(isOwnedLead(targetId, companionProfileId(from)) ? { owned: true } : {}),
      });
      const background = followExternal(targetId, { final: before.final?.entryId ?? null, busy, messageId: id });
      const target = await describe(targetId);
      // What the target's handler said, never more: an older runtime answers without these.
      return { ...background, messageId: id, cursor, to: { sessionId: targetId, title: target.title, status: target.status,
        ...(targetIsCompanion ? { companion: true } : {}) },
        duplicate: typeof answer?.duplicate === 'boolean' ? answer.duplicate : null,
        state: answer?.state === 'queued' || answer?.state === 'written' ? answer.state : null,
        delivery: DELIVERIES.includes(answer?.delivery) ? answer.delivery : null };
    },
    /**
     * `model` ("provider/model-id") and `thinking` (an effort level) are selected in the new
     * runtime before its first message, so the first turn already runs on them. The model clamps
     * an unsupported level to its nearest one; the answer reports what took effect.
     */
    async create({ from, cwd, title, text, model, thinking, tier, role, goal, fresh, local, localModelError } = {}) {
      requireId(from, 'from'); requireText(text);
      if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw fail('invalid', 'cwd must be an absolute path');
      if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.length > 512)) throw fail('invalid', 'title must be a non-empty string of at most 512 characters');
      if (model !== undefined && (typeof model !== 'string' || !/^\S+$/.test(model))) throw fail('invalid', 'model must be "provider/model-id"');
      if (local !== undefined && typeof local !== 'boolean') throw fail('invalid', 'local must be a boolean');
      if (thinking !== undefined && !EFFORT_LEVELS.includes(thinking)) throw fail('invalid', `thinking must be one of ${EFFORT_LEVELS.join(', ')}`);
      const SESSION_TIERS = ['standard', 'deep', 'light', 'main'];
      if (tier !== undefined && !SESSION_TIERS.includes(tier)) throw fail('invalid', `tier must be one of standard, deep`);
      if (goal !== undefined && typeof goal !== 'boolean') throw fail('invalid', 'goal must be a boolean');
      if (fresh !== undefined && typeof fresh !== 'boolean') throw fail('invalid', 'fresh must be a boolean');
      const origin = await sender(from);
      if (role !== undefined && !origin.companion) throw fail('not_companion', 'Only a companion conversation can select a lead role');
      if (goal === true && !origin.companion) throw fail('not_companion', 'Only a companion conversation can start a lead with a goal');
      if (fresh === true && !origin.companion) throw fail('not_companion', 'Only a companion conversation can pass fresh');
      const remote = need().remote;
      const target = local === true ? undefined : await remote.target(cwd);
      if (!target && localModelError) throw fail('invalid', localModelError);
      if (!target && model !== undefined && !/^[^/\s]+\/\S+$/.test(model)) throw fail('invalid', 'model must be "provider/model-id"');
      let models = model === undefined ? [] : [model];
      if (model === undefined && (target || tier !== undefined || origin.companion === true)) {
        try {
          const seatId = tier === 'deep' || tier === 'main' ? 'leadMain' : 'leadLight';
          const { allocation } = readAllocation({ env: need().env });
          const usage = readQuota.lastUsage?.() ?? null;
          const pools = usage ? leadPoolStates(usage) : [];
          const candidates = resolveSeatCandidates({ seatId, allocation, pools });
          models = candidates.map(c => c.model);
          const [pick] = candidates;
          if (pick) {
            model = pick.model;
            if (thinking === undefined && pick.effort && EFFORT_LEVELS.includes(pick.effort)) {
              thinking = pick.effort;
            }
          }
        } catch { /* fall back to default model if allocation cannot be read */ }
      }
      if (model !== undefined && /^rubato-companion-acp(?:[-/]|$)/i.test(model)) {
        throw fail('invalid', `model "${model}" is a companion-only internal route and cannot be used for a new conversation; pass an Antigravity alias such as agy/gemini-4-neon or agy/gemini-helium instead`);
      }
      if (target) {
        const release = admit(from, `create:${cwd}`, text, { inbound: false });
        try {
          const created = await remote.create(target, { from, cwd, title, text, models, goal, role, companionId: origin.companionId });
          received(from, created.sessionId, text);
          return created;
        } catch (error) {
          release();
          throw fail(error.code === 'unavailable' ? 'unavailable' : 'invalid',
            `Could not start on ${target.machine}: ${error.message}. Pass local: true to run on this machine instead.`);
        }
      }
      let agy;
      if (model !== undefined) {
        try { agy = scheduledAgy(model, thinking); }
        catch (error) { throw fail('invalid', error?.message ?? String(error)); }
        if (agy && agy.thinking == null) {
          const fallback = defaultAgyThinkingLevel(agy.model);
          if (fallback) {
            thinking = fallback;
            agy = scheduledAgy(model, thinking);
          }
        }
      }
      // A repeated create is a second conversation, so it counts as a duplicate per folder.
      const release = admit(from, `create:${cwd}`, text, { inbound: false });
      let created;
      try {
        created = await withClient(async (client) => client.create({ cwd, title: title?.trim(), titleLocked: title !== undefined,
          ...(role === undefined ? {} : { leadRole: { name: role, companionId: origin.companionId } }),
          ...(agy ? { agy: { model, thinking: thinking ?? null } } : {}) }));
      } catch (error) {
        release();
        throw fail('invalid', `Could not create a conversation in ${cwd}: ${error?.message ?? error}`);
      }
      const releaseReceived = received(from, created.sessionId, text);
      let selected;
      const select = model === undefined && thinking === undefined ? undefined : async (worker) => {
        try {
          if (agy) {
            const state = await worker.request({ type: 'get_state' });
            // Scheduled AGY routes register with reasoning: false in Pi so state.thinkingLevel
            // is always Pi's dummy "off"; never report that as the route's real effort.
            selected = { model: state?.model?.provider && state?.model?.id ? `${state.model.provider}/${state.model.id}` : model,
              thinking: agy.thinking ?? null };
            return;
          }
          if (model !== undefined) {
            const candidates = [...new Set([launchProductModel(model), ...productCatalogAliases(model)])];
            let lastError;
            let selectedModel = false;
            for (const candidate of candidates) {
              const split = candidate.indexOf('/');
              try {
                await worker.request({ type: 'set_model', provider: candidate.slice(0, split), modelId: candidate.slice(split + 1) });
                selectedModel = true;
                break;
              } catch (error) {
                lastError = error;
                if (!/model not found/i.test(String(error?.message ?? error))) throw error;
              }
            }
            if (!selectedModel && lastError) throw lastError;
          }
          if (thinking !== undefined) await worker.request({ type: 'set_thinking_level', level: thinking });
          const state = await worker.request({ type: 'get_state' });
          selected = { model: state?.model?.provider && state?.model?.id ? `${state.model.provider}/${state.model.id}` : null,
            thinking: state?.thinkingLevel ?? null };
        } catch (error) {
          throw fail('invalid', `could not select ${[model, thinking && `effort ${thinking}`].filter(Boolean).join(' at ')}: ${error?.message ?? error}`);
        }
      };
      // The goal is set before the first message starts the first turn, so no turn runs without it.
      const start = goal !== true ? select : async (worker) => {
        await select?.(worker);
        try { await worker.request({ type: 'extension_request', name: GOAL_START_REQUEST, data: { objective: text } }); }
        catch (error) { throw fail('invalid', `could not start the goal: ${error?.message ?? error}`); }
      };
      const first = envelope({ messageId: randomUUID(), kind: 'create', from: origin, text });
      if (goal === true) first.goal = true;
      // A lead a companion starts carries that companion's list of what goes to the user (its settings),
      // so the lead marks those parts of its plan (message.mjs).
      if (origin.companion === true) first.askFirst = askFirstText(readSettings(companionEnv(origin.companionId, need().env)));
      try { await deliver(created.sessionId, first, start); }
      catch (error) {
        release();
        releaseReceived();
        throw fail(error.code ?? 'delivery_failed', `Created conversation ${created.sessionId}, but its first message was not delivered: ${error.message}`);
      }
      if (fromCompanion(from)) need().followerFor(from).follow(created.sessionId, from, { owned: true });
      const background = followExternal(created.sessionId, { messageId: first.messageId });
      const described = await describe(created.sessionId);
      const quota = fromCompanion(from) ? await readQuota().catch(() => '') : '';
      let allocation = '';
      if (fromCompanion(from)) { try { allocation = readAllocationLine(); } catch { /* the lead already started */ } }
      return { ...background, sessionId: created.sessionId, title: described.title, cwd: described.cwd, status: described.status, ...selected,
        ...(quota ? { quota } : {}), ...(allocation ? { allocation } : {}) };
    },
    /** `from` is optional and additive: the first message's sender defaults to the forked conversation. */
    async fork({ sessionId, text, from } = {}) {
      requireId(sessionId, 'sessionId');
      if (text !== undefined) requireText(text);
      if (from !== undefined) requireId(from, 'from');
      const { sessionsDir } = need();
      const sourceDesc = await describe(sessionId);
      const sourceId = sourceDesc.sessionId;
      if (sourceDesc.appThread)
        throw fail('unavailable', 'session_fork only forks native Rubato session transcripts; for an Antigravity ACP thread, fork from the app timeline or start a new conversation with session_create');
      const source = await locate(sourceId);
      const origin = text === undefined ? undefined : await sender(from ?? sourceId);
      const { metadata, release, copiedMessages } = await forkSessionFile({ source, sessionsDir,
        admit: (id) => text === undefined ? () => {} : admit(origin.sessionId, id, text) });
      files.set(metadata.id, metadata.file);
      // Publish it now rather than at the next directory poll.
      await withClient((client) => client.list()).catch(() => {});
      let background = {};
      if (text !== undefined) {
        const first = envelope({ messageId: randomUUID(), kind: 'message', from: origin, text });
        try { await deliver(metadata.id, first); }
        catch (error) {
          release();
          throw fail(error.code ?? 'delivery_failed', `Forked conversation ${metadata.id}, but its first message was not delivered: ${error.message}`);
        }
        background = followExternal(metadata.id, { messageId: first.messageId });
      }
      return { ...background, sessionId: metadata.id, title: metadata.title, cwd: metadata.cwd, copiedMessages };
    },
    /**
     * One conversation's cache warmer, the switch the app's context ring has: `enabled` turns it
     * on or off for that conversation, `hours` ends it that many hours from now (the runtime
     * checks the range). Like the ring, it goes through a short-lived attachment, which loads a
     * stored conversation for the switch; the engine keeps a runtime loaded while its warmer is due.
     */
    async cacheWarming({ sessionId, enabled, hours } = {}) {
      requireId(sessionId, 'sessionId');
      if (enabled !== undefined && typeof enabled !== 'boolean') throw fail('invalid', 'enabled must be a boolean');
      if (hours !== undefined && !Number.isInteger(hours)) throw fail('invalid', 'hours must be a whole number of hours from now');
      if (enabled === undefined && hours === undefined) throw fail('invalid', 'pass enabled, hours or both');
      const described = await describe(sessionId);
      const targetId = described.sessionId;
      if (described.appThread)
        throw fail('unavailable', 'Prompt cache warming is managed automatically on Antigravity ACP threads');
      const command = { type: 'set_session_cache_warming', ...(enabled === undefined ? {} : { enabled }), ...(hours === undefined ? {} : { hours }) };
      const value = await withClient(async (client) => {
        try { await client.attach(targetId); }
        catch (error) { throw fail(/not found/i.test(error?.message) ? 'unknown_session' : 'delivery_failed', `Could not open conversation ${targetId}: ${error?.message ?? error}`); }
        try { return await client.command(command); }
        catch (error) { throw fail(/must be/.test(error?.message) ? 'invalid' : 'unavailable', error?.message ?? String(error)); }
        finally { await client.detach().catch(() => {}); }
      });
      const at = now();
      return { sessionId: targetId, title: described.title,
        warming: { mode: value?.mode ?? null, enabled: value?.sessionEnabled === true,
          until: Number.isFinite(value?.sessionUntil) ? value.sessionUntil : null },
        cache: cacheView(value?.cache, at, warmingEnd(value)) };
    },
    /**
     * Stops the turn a conversation is running, as the app's Stop button does: the same abort, so
     * its runtime ends its subagents and team the way it does for that Stop. Messages queued in that
     * run that its model never read come back in `unread` instead of starting the next turn. An idle
     * or stored conversation is left as it is (`stopped` false).
     */
    async stop({ from, sessionId } = {}) {
      manageable(from, sessionId, 'stop');
      if (need().remote.has(sessionId)) return need().remote.stop(sessionId);
      const described = await describe(sessionId);
      const targetId = described.sessionId;
      if (from === targetId) throw fail('self', 'A conversation cannot stop itself');
      if (described.companion === true || fromCompanion(targetId))
        throw fail('companion', `A companion's conversation cannot be managed from another conversation`);
      if (!BUSY.has(described.status)) return { sessionId: targetId, title: described.title, stopped: false, status: described.status, unread: [] };
      let unread = [];
      if (described.appThread) {
        const stopped = await need().host.threadRequests.dispatch({ sessionId: targetId, threadId: targetId, action: 'stop' }).catch((error) => {
          throw fail(error.code ?? 'unavailable', `Could not stop ${targetId}: ${error?.message ?? error}`);
        });
        if (Array.isArray(stopped?.unread)) unread = stopped.unread;
      } else {
        unread = await control(targetId, (client) => abortRun(client).catch((error) => {
          throw fail('unavailable', `Could not stop ${targetId}: ${error?.message ?? error}`);
        }));
      }
      const after = await describe(targetId);
      return { sessionId: targetId, title: after.title, stopped: true, status: after.status, unread };
    },
    /**
     * Renames a conversation as the app's rename does: its session name, which the conversation's
     * auto title then keeps (session-title), and the title of the app thread showing it.
     */
    async rename({ from, sessionId, title } = {}) {
      manageable(from, sessionId, 'rename');
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 512) throw fail('invalid', 'title must be a non-empty string of at most 512 characters');
      const name = title.trim();
      const described = await describe(sessionId);
      const targetId = described.sessionId;
      if (from === targetId) throw fail('self', 'A conversation cannot rename itself');
      if (described.companion === true || fromCompanion(targetId))
        throw fail('companion', `A companion's conversation cannot be managed from another conversation`);
      if (!described.appThread) {
        await control(targetId, async (client) => {
          try { await client.command({ type: 'set_session_name', name }); }
          catch (error) { throw fail('unavailable', `Could not rename ${targetId}: ${error?.message ?? error}`); }
        });
      }
      await need().host.threadRequests.add({ sessionId: targetId, action: 'rename', title: name });
      return { sessionId: targetId, title: name };
    },
    /**
     * Takes a conversation out of the app the way the app does. By default its thread is archived
     * (the app's Archive, undone from the app's archived threads), which the app refuses while it
     * runs, so a running one is refused here too. `permanent` deletes the thread like the app's
     * Delete, which first stops a running turn. Either way the app applies it at its next pass
     * (thread-requests.mjs); the conversation's own transcript stays on disk, as with the app.
     */
    async remove({ from, sessionId, permanent = false } = {}) {
      manageable(from, sessionId, permanent === true ? 'delete' : 'archive');
      if (typeof permanent !== 'boolean') throw fail('invalid', 'permanent must be a boolean');
      const described = await describe(sessionId);
      const targetId = described.sessionId;
      if (from === targetId) throw fail('self', `A conversation cannot ${permanent ? 'delete' : 'archive'} itself`);
      if (described.companion === true || fromCompanion(targetId))
        throw fail('companion', `A companion's conversation cannot be managed from another conversation`);
      const running = BUSY.has(described.status);
      if (running && !permanent) throw fail('busy', `"${described.title}" is running; stop it before archiving it`);
      let unread = [];
      if (running) {
        if (described.appThread) {
          const stopped = await need().host.threadRequests.dispatch({ sessionId: targetId, threadId: targetId, action: 'stop' }).catch((error) => {
            throw fail(error.code ?? 'unavailable', `Could not stop ${targetId} before deleting it: ${error?.message ?? error}`);
          });
          if (Array.isArray(stopped?.unread)) unread = stopped.unread;
        } else {
          unread = await control(targetId, (client) => abortRun(client).catch((error) => {
            throw fail('unavailable', `Could not stop ${targetId} before deleting it: ${error?.message ?? error}`);
          }));
        }
      }
      const action = permanent ? 'delete' : 'archive';
      await need().host.threadRequests.add({ sessionId: targetId, action });
      return { sessionId: targetId, title: described.title, action, stopped: running, unread };
    },
    /**
     * The companion's settings, read or changed by talking to it (harness/companion/settings.mjs):
     * through the Settings page's own code, and a change only in a run the user opened.
     */
    async companionSettings({ sessionId, reviewId, action, piece, change, proposal, summary, onboarding, settlement, icon } = {}) {
      requireId(sessionId, 'sessionId');
      const { sessionsDir } = need();
      if (row(sessionId) && row(sessionId).companion !== true) throw fail('not_companion', "Only a companion's own conversation has settings");
      const { companionSettings } = await import('../../companion/settings.mjs');
      // The first meeting named the companion: its conversation and thread take the name too.
      const retitle = async (title) => {
        // An attached window may not rename a companion. Only this user-authorized
        // profile change reaches the worker that owns the conversation.
        const worker = need().host.getSessionWorker(sessionId);
        if (!worker) throw fail('unavailable', 'The companion room is no longer running.');
        await worker.request({ type: 'set_session_name', name: title });
        await need().host.threadRequests.add({ sessionId, action: 'rename', title });
      };
      try { return await companionSettings({ sessionId, sessionsDir, reviewId, request: { action, piece, change, proposal, summary, onboarding, settlement, icon },
        env: companionEnv(row(sessionId)?.companionId, need().env), retitle }); }
      catch (error) { throw error?.name === 'SettingsRefused' ? fail(error.code, error.message) : error; }
    },
    /**
     * What the companion's Telegram tools ask for (harness/companion/messenger): a message it wrote,
     * a reaction or an edit (`op`). The resident messenger checks the request and decides what
     * goes out at once and what waits for the person, so the tools never reach Telegram themselves.
     * It lives on `api`, so the facade the runtime gets reaches it.
     */
    async telegramSend(request = {}) {
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw fail('invalid', 'telegramSend takes one request object');
      if (!bound) throw fail('unavailable', 'This engine has no messenger');
      if (!fromCompanion(request.sessionId)) throw fail('not_companion', 'Only a companion conversation can send through its messenger');
      const send = bound.telegramSend;
      if (typeof send !== 'function') throw fail('unavailable', 'The messenger is not running in this engine');
      const { to, name, ...rest } = request;
      return send({ ...rest, to: to === undefined || to === null || to === '' ? 'user' : String(to),
        ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}) });
    },
  };
  // Availability is checked before arguments, so an unbound engine answers the same way to every call.
  const facade = Object.freeze(Object.fromEntries(METHODS.map((name) => [name, async (args) => { need(); return api[name](args); }])));
  return {
    api: facade,
    ...facade,
    // Management RPC only, never an extension or MCP tool. The room and the
    // words come from persisted state, not from a caller-supplied prompt.
    async choosePresentation({ companionId, key, actionId, updatedAt }) {
      const env = companionEnv(companionId, need().env);
      const { sessionId } = readCompanionState(env);
      const target = row(sessionId);
      if (!target?.companion || (target.companionId ?? DEFAULT_COMPANION_ID) !== companionId) return null;
      return choosePresentation({ key, actionId, updatedAt }, sessionId, request => this.channel(request), env);
    },
    /** The local engine supplies this ordinary identity; MCP arguments never provide it. */
    async fromExternalLead(actor, name, args) {
      if (!ORDINARY_SESSION_LINK_METHODS.includes(name)) throw fail('not_companion', 'Tool is unavailable to an ordinary conversation');
      const { from: _from, role: _role, origin: _origin, ...input } = args ?? {};
      if ((name === 'read' || name === 'search') && input.sessionId === 'current') {
        if (!actor?.sessionId) throw fail('invalid', 'sessionId "current" requires an active conversation');
        input.sessionId = actor.sessionId;
        input.activeBranch = true;
      } else if ((name === 'read' || name === 'search') && actor?.sessionId && input.sessionId === actor.sessionId) {
        input.activeBranch = true;
      }
      if (name === 'search' && input.sessionId === undefined && actor?.threadId) input.exclude = actor.sessionId;
      const startsWork = ['create', 'send'].includes(name) || (name === 'fork' && input.text !== undefined);
      const result = await externalLead.run(actor, () => facade[name]({ ...input, ...(startsWork ? { from: actor.sessionId } : {}) }));
      return startsWork && !actor.origin ? { ...result, background: false,
        next: 'This client has no app thread bound for automatic completion notices. Use session_wait if the result is needed here.' } : result;
    },
    /** `followStore` keeps the companion's followed handoffs across restarts (harness/companion followingStore). */
    bind({ host, sessionsDir, socketPath, serverId, onError = () => {}, followStore, followStores, followStoreFor, externalFollowStore, appThreads: boundAppThreads, stateDbPath, env, hostedSearch = false }) {
      if (bound) throw new Error('session link is already bound');
      if (!host?.directory || typeof host.getSessionWorker !== 'function') throw new TypeError('session link requires a session host');
      if (!path.isAbsolute(sessionsDir ?? '') || !socketPath || !serverId) throw new TypeError('session link requires sessionsDir, socketPath and serverId');
      const agentDir = path.dirname(sessionsDir);
      const runtimeEnv = env ?? process.env;
      const defaultProfile = path.join(runtimeEnv.HOME || homedir(), '.rubato-pi', 'agent');
      const useHostStateDb = stateDbPath !== undefined || runtimeEnv.RUBATO_T3_STATE_DB !== undefined
        || Boolean(runtimeEnv.T3CODE_HOME?.trim()) || path.resolve(agentDir) === path.resolve(defaultProfile);
      const appThreads = boundAppThreads ?? defaultAppThreads ?? (useHostStateDb
        ? createAppThreadStore({ ...(stateDbPath === undefined ? {} : { dbPath: stateDbPath }), env: runtimeEnv })
        : undefined);
      // Context notes and the runtime's own tools live next to the sessions folder (agentDir).
      const inspector = createInspector({ agentDir, sessionsDir,
        cwds: () => rows().map((item) => item.cwd).filter(Boolean), titleOf: (id) => row(id)?.title, locate, appThreads });
      if (hostedSearch) {
        // Never parse a cold profile or build FTS segments on the engine event loop.
        // One writer per profile, including during an embedding request.
        let tail = Promise.resolve();
        inspector.search = input => {
          const run = tail.then(async () => {
            const { Worker } = await import('node:worker_threads');
            const sessions = rows().map(({ sessionId, title, cwd }) => ({ sessionId, title: title?.slice(0, 240), cwd }));
            const worker = new Worker(new URL('./session-search-worker.mjs', import.meta.url), {
              env: runtimeEnv, workerData: { input, sessions, agentDir, sessionsDir, dbPath: appThreads?.resolveDb?.() ?? null },
            });
            return new Promise((resolve, reject) => {
              worker.once('message', resolve);
              worker.once('error', reject);
              worker.once('exit', code => reject(new Error(`Session search exited without results (${code})`)));
            });
          });
          tail = run.catch(() => {});
          return run;
        };
      }
      const remote = remoteLeads({ agentDir, env: runtimeEnv, now, peerBridge, slicePagedText });
      bound = { host, sessionsDir, socketPath, serverId, onError, inspector, appThreads, env: runtimeEnv, remote };
      bound.follower = createCompanionFollower({ store: followStore, onError });
      bound.externalFollower = createCompanionFollower({ store: externalFollowStore, onError, external: true });
      bound.followers = new Map(Object.entries(followStores ?? {}).map(([id, store]) =>
        [id, createCompanionFollower({ store, onError, companionId: id })]));
      bound.followerFor = (sessionId) => {
        const id = row(sessionId)?.companionId ?? DEFAULT_COMPANION_ID;
        if (!bound.followers.has(id) && typeof followStoreFor === 'function') {
          const store = followStoreFor(id);
          if (store) bound.followers.set(id, createCompanionFollower({ store, onError, companionId: id }));
        }
        return bound.followers.get(id) ?? bound.follower;
      };
    },
    /** Rubato's own word to a conversation (`kind: 'notice'`); it wakes the conversation like any delivery. */
    async notice({ to, about, text } = {}) {
      requireId(to, 'to'); requireText(text);
      const from = about ?? { sessionId: 'rubato', title: 'Rubato', cwd: '' };
      return deliver(to, envelope({ messageId: randomUUID(), kind: 'notice', from, text }));
    },
    /**
     * Rubato's own clock (`kind: 'wake'`): the companion's heartbeat and daily report (harness/companion
     * control-tower.mjs) and scheduled messages (harness/scheduler). The conversation takes it as a system
     * message where its model allows, and it draws no bubble; only the turn it starts shows. A caller
     * that may deliver again (a restarted scheduler) passes its own `messageId`, so the conversation
     * takes it once.
     */
    async wake({ to, what, text, messageId, urgent } = {}) {
      requireId(to, 'to'); requireText(text);
      if (!WAKES.includes(what)) throw fail('invalid', `what must be one of ${WAKES.join(', ')}`);
      return deliver(to, { v: 1, messageId: messageIdOf(messageId), kind: 'wake', what,
        ...(typeof urgent === 'boolean' ? { urgent } : {}),
        from: { sessionId: 'rubato', title: 'Rubato', cwd: '' }, text });
    },
    /**
     * A person's words from a messenger into a conversation (harness/companion/messenger): the
     * companion's Telegram chat. `from.isUser` says whether it is the person the conversation
     * belongs to; anyone else's words arrive without the user's authority.
     */
    async channel({ to, from, text, attachments, messageId } = {}) {
      requireId(to, 'to'); requireText(text);
      if (!from || typeof from !== 'object' || typeof from.channel !== 'string' || !from.channel.trim())
        throw fail('invalid', 'from.channel must name the messenger');
      if (attachments !== undefined && !Array.isArray(attachments)) throw fail('invalid', 'attachments must be a list');
      return deliver(to, envelope({ messageId: messageIdOf(messageId), kind: 'channel',
        from: { channel: from.channel.trim(), chatId: from.chatId === undefined || from.chatId === null ? '' : String(from.chatId),
          isUser: from.isUser === true,
          ...(typeof from.name === 'string' && from.name.trim() ? { name: from.name.trim() } : {}),
          ...(from.messageId === undefined ? {} : { messageId: from.messageId }) }, text,
        ...(attachments?.length ? { attachments } : {}) }));
    },
    /**
     * Connects the messenger's queue to the tools (`telegramSend`). The resident messenger passes a
     * function that queues one message; the engine's service supervisor owns the service itself.
     */
    attachTelegram(send) {
      if (typeof send !== 'function') throw new TypeError('attachTelegram needs a function');
      if (!bound) throw new Error('session link is not bound yet');
      bound.telegramSend = send;
    },
    /** Unbinds: waits return, later calls refuse, and a restarted engine may bind again. */
    close() {
      void bound?.follower.close();
      void bound?.externalFollower.close();
      for (const follower of bound?.followers?.values() ?? []) void follower.close();
      bound = undefined; for (const waiter of waiters) waiter.stop?.();
    },
  };
}
