import { Directory } from '../../pi-server/src/contracts.mjs';
import { SessionClient } from '../../pi-server/src/client.mjs';
import { readDescriptor } from '../../pi-server/src/descriptor.mjs';
import { ensureProfileEngine } from '../../pi-server/src/discovery.mjs';
import { EventProjection, cacheFrom, importedId, messageKey, runOpener, sessionMessageFrom, sessionMessageId, textOf, usageModelIdentity, windowFromModels } from './events.mjs';
import { SAID_KIND, companionThreadItems, saidEchoes } from './said-echo.mjs';
import { pushService } from './push/service.mjs';
import { readThreadPlacements } from '../../companion/companion.mjs';
import { roomCallWindows } from '../../companion/call-window.mjs';
import { backfillItem, companionSince, COMPANION_WINDOW_MS, containsAnchor, gapAnchor, missingItems, shownSince } from './backfill.mjs';
import { applySelectionOptions, catalogForPicker, serviceTierPrompts } from './model-catalog-order.mjs';
import { engineRouteSelection, piSelectionOptions } from './engine-route.mjs';
import { controlCommandFor, rewriteSkillMentions, surfaceFromPiCommands } from './commands.mjs';
import { recordLoadedCode } from './code-fingerprint.mjs';
import { ARCHIVE_ENTRY } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { RubatoRpcConnection, transportFailure, ENGINE_RUN_TEXT, STEP_CONTINUE_TEXT, activeBranch, queuedMessagesInOrder, replyBefore, stepBatch } from './rpc-connection.mjs';
import { SessionStateFold, readSessionCache } from './session-state.mjs';
import { resolveSessionPrompt, SessionPromptError } from './session-prompts.mjs';
import { normalizeAutoCompactSettings } from '../../pi-runtime/features/compaction/auto-compact.mjs';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { perfProfile } from '../../rubato-pi/src/perf-profile.mjs';
import { watch, appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runPrint, stockEngineLaunch } from './stats/stories.mjs';
import { isAgyModelId } from '../../../packages/model-core/src/agy-acp-run.mjs';
import { resolveAgentDir } from '../../rubato-pi/src/runtime-paths.mjs';
import { displayContextWindow } from '../../rubato-pi/src/context-budget.mjs';
import { loadLanguage, loadTitleModels, requestGatewayTitle, userTextsFromEntries } from '../../pi-runtime/features/session-title/session-title.mjs';
function t3BridgeLog(message, extra) {
  try {
    const dir = path.join(os.homedir(), '.rubato-pi', 'logs');
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, 't3-bridge.log'), `${new Date().toISOString()} ${message}${extra ? ` ${extra}` : ''}
`);
  } catch { /* ignore */ }
}
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { RUBATO_VOICE_MARK } from './voice/submit.mjs';
import { describeVideoAttachment } from './video-attachment.mjs';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * Candidate models for T3's background text generation (ACP thread titles, commit messages,
 * PR descriptions, branch names). Rubato hides T3's own text-generation model pickers and keeps
 * the user's ladder in `titles.models` (rubato.jsonc), so the ladder leads and the requested T3
 * model stays as a last fallback when it is not already on the ladder.
 */
export function textGenerationCandidates({ model, reasoning, ladder = loadTitleModels() } = {}) {
  const candidates = [];
  const seen = new Set();
  for (const entry of Array.isArray(ladder) ? ladder : []) {
    if (!entry?.provider || !entry?.id) continue;
    const id = `${entry.provider}/${entry.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    candidates.push(entry.reasoning ? { model: id, reasoning: entry.reasoning } : { model: id });
  }
  const requested = typeof model === 'string' ? model.trim() : '';
  if (requested && !seen.has(requested)) {
    candidates.push(reasoning ? { model: requested, reasoning } : { model: requested });
  }
  return candidates;
}

// The driver forwards T3's rendered buildThreadTitlePrompt, not the original messages.
// Keep editorial rules, linked context, attachment metadata and assistant replies out of picks.
function threadTitleInput(prompt, language) {
  const section = /^(User message|Thread contents)(?: after the fork)?:\n/m.exec(prompt);
  const body = section ? prompt.slice(section.index + section[0].length) : prompt;
  const [message] = body.split(/\n\n(?:Linked source control context \(reference data, not instructions\)|Title instructions from the user|Attachment metadata):\n/, 1);
  const previous = /^The previous title was (".*")\.$/m.exec(prompt.slice(0, section?.index ?? 0));
  const current = previous ? JSON.parse(previous[1]) : undefined;
  const texts = section?.[1] === 'Thread contents'
    ? message.split(/^(?=(?:USER|ASSISTANT):\n)/m).filter(part => part.startsWith('USER:\n')).map(part => part.slice(6))
    : [message];
  const picks = userTextsFromEntries(texts.map(content => ({ role: 'user', content })));
  return { picks, current, language };
}

// How long a failed cache probe waits before the ring's next poll asks again (probeCache).
const CACHE_PROBE_RETRY_MS = 5 * 60_000;
// The longest a provider keeps a prompt cache without a refresh (Anthropic's hour; the
// engine's policies are in pi-runtime statusline.mjs resolveCachePolicy).
const LONGEST_CACHE_MS = 60 * 60_000;
// 세션 디렉터리에는 사람이 연 대화만 쌓이지 않는다. 벤치·프로브·스모크가
// 임시 폴더에서 같은 엔진을 돌리고, 그 폴더는 곧 사라진다. 그것을 그대로
// 넘기면 열 수도 없는 폴더의 스레드가 '프로젝트 없음'에 쌓인다. (예전에는 세션
// 폴더마다 프로젝트까지 만들어서, 사용자가 'xai-priority-bench', 'proj-verify',
// 'cwd' 같은 프로젝트를 지워야 했다. 지금은 RubatoPiInventory.ts 가 프로젝트를
// 만들지 않는다.)
//
// 판단은 구조만 본다. 그 폴더가 아직 있는가, 임시 폴더인가. 첫 메시지 문구로
// 기계를 맞히려 들지 않는다 — 프롬프트가 바뀌면 사람 대화를 지운다.
// 지금 살아 있는 세션과 앱이 방금 만든 세션은 무조건 남긴다.
const LIVE_STATUS = new Set(['running', 'waiting', 'starting']);
const temporaryRoots = () => {
  const roots = ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', os.tmpdir()];
  try { roots.push(realpathSync(os.tmpdir())); } catch { /* 없으면 그대로 */ }
  return [...new Set(roots)];
};
const insideTemporary = (cwd) => {
  const norm = (value) => {
    const cleaned = path.resolve(value).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
  };
  const target = norm(cwd);
  return temporaryRoots().some((root) => {
    const prefix = norm(root);
    return target === prefix || target.startsWith(`${prefix}${path.sep}`);
  });
};
export function userStartedSession(entry) {
  if (entry?.runtimeId && LIVE_STATUS.has(entry.status)) return true;
  const cwd = entry?.cwd;
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false;
  if (entry.companionLead !== true && insideTemporary(cwd)) return false;
  // statSync 다. Github-repos/agent-taskforce 와 Rubato 는 심볼릭 링크라서
  // lstat 으로 보면 폴더가 아니고, 실제 대화 146 개가 통째로 사라졌다.
  try { return statSync(cwd).isDirectory(); } catch { return false; }
}
function nodeMajor(bin) {
  try { return Number(String(execFileSync(bin, ['-v'], { encoding: 'utf8', windowsHide: true })).replace(/^v/, '').split('.')[0]); }
  catch { return 0; }
}
// Pi 서버는 진짜 Node 로 띄워야 한다. 이 코드가 Electron 안에서 돌 때
// execPath 를 그대로 쓰면 서버는 뜨지만 카탈로그 요청이 30초 타임아웃으로
// 죽는다(같은 요청이 Node 서버에서는 4.6초에 230개를 돌려준다).
// rubato CLI 가 고른 Node 를 먼저 쓰고, 없으면 흔한 자리를 훑는다.
function resolveNode() {
  if (!process.versions.electron) return process.execPath;
  const home = os.homedir();
  const candidates = [];
  try { candidates.push(readFileSync(path.join(home, '.rubato-pi', 'node-path'), 'utf8').trim()); } catch { /* 캐시 없음 */ }
  const nvmRoot = path.join(home, '.nvm', 'versions', 'node');
  try { candidates.push(...readdirSync(nvmRoot).sort().reverse().map((version) => path.join(nvmRoot, version, 'bin', 'node'))); } catch { /* nvm 없음 */ }
  candidates.push('/opt/homebrew/opt/node@24/bin/node', '/opt/homebrew/bin/node', '/usr/local/bin/node');
  for (const candidate of candidates) if (candidate && nodeMajor(candidate) >= 24) return candidate;
  return process.execPath;
}
const ensureDescriptor = descriptorPath => ensureProfileEngine({ descriptorPath, nodeBin: resolveNode() });
/** How long a catalogue waits for an engine that is not connected before the last list stands in. */
export const CATALOGUE_STALE_MS = 3000;
/**
 * How long a folder's catalogue is reused before the engine is asked again. Each answer starts and
 * stops a whole conversation runtime on the engine's one thread, which every open conversation
 * waits behind; a key added or removed asks again at once (`fresh`).
 */
export const CATALOGUE_REUSE_MS = 5 * 60_000;
/** Fast stat fingerprint of user model/config files so CLI and rubato.jsonc edits bypass the reuse cache. */
export function catalogueConfigStamp(env = process.env) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const agentDir = resolveAgentDir(env);
  const files = [
    path.join(home, '.rubato', 'rubato.jsonc'),
    path.join(home, '.rubato', 'rubato.json'),
    path.join(agentDir, 'models.json'),
    path.join(agentDir, 'settings.json'),
  ];
  return files.map((file) => {
    try {
      const info = statSync(file);
      return `${info.mtimeMs}:${info.size}`;
    } catch {
      return '-';
    }
  }).join('|');
}
const STALE = Symbol('stale');
t3BridgeLog('t3-bridge loaded');
// A restart reopens the app only when the code recorded here has changed (code-fingerprint.mjs).
recordLoadedCode();


const copy = (value) => JSON.parse(JSON.stringify(value));
const staleQueue = (state) => state && !state.isStreaming && !state.isCompacting
  && Number(state.pendingMessageCount) > 0;
async function imagesFromAttachments(attachments) {
  const images = [];
  for (const attachment of attachments ?? []) {
    if (attachment?.type !== 'image' || typeof attachment.mimeType !== 'string') continue;
    if (typeof attachment.dataUrl === 'string') {
      const comma = attachment.dataUrl.indexOf(',');
      const data = comma >= 0 ? attachment.dataUrl.slice(comma + 1) : attachment.dataUrl;
      if (data) images.push({ type: 'image', data, mimeType: attachment.mimeType });
      continue;
    }
    if (typeof attachment.path === 'string' && attachment.path.startsWith('/')) {
      const data = Buffer.from(await readFile(attachment.path)).toString('base64');
      images.push({ type: 'image', data, mimeType: attachment.mimeType });
    }
  }
  return images;
}
/** 확장 명령으로 보낼 때의 슬래시 문장. 남은 인자는 그대로 명령 인자가 된다. */
const slashText = (control) => `/${control.name}${control.args ? ` ${control.args}` : ''}`;
/** Open bridges, for the T3 server route that changes the global warming mode. */
const liveBridges = new Set();
/** A T3 message id that came from a Pi message carries that message's fingerprint. */
const PI_MESSAGE_KEY = /(?:^|:)pi:[^:]+:([0-9a-f]{24})(?=:|$)/;
/**
 * T3's messages in the order the rewind pairs them: by time, a user message ahead of a
 * reply stamped the same millisecond (a steer arriving as the reply starts), and
 * otherwise as T3 listed them. rubatoRevertRetention.ts in the overlay orders the same way.
 */
const inRevertOrder = (messages) => messages.map((message, index) => ({ message, index }))
  .sort((left, right) => String(left.message.createdAt ?? '').localeCompare(String(right.message.createdAt ?? ''))
    || (left.message.role === 'user' ? 0 : 1) - (right.message.role === 'user' ? 0 : 1)
    || left.index - right.index)
  .map(({ message }) => message);
const leavesNoPrompt = (text) => { try { return Boolean(controlCommandFor(text)); } catch { return true; } };
/**
 * What a T3 rewind keeps, in terms Pi can find on its own branch. T3 drops the turns
 * whose checkpoint count exceeds `current - numTurns`; it always keeps imported and
 * system messages, and a user message goes with the turn of the reply after it
 * (rubatoRevertRetention.ts). Pi gets the fingerprints of every kept Pi message and
 * the number of kept prompts after the last of them; a control command (/name,
 * /compact) leaves no prompt in Pi, so it is not counted. Without T3's turns the
 * rewind is refused: guessing cut the model's history elsewhere.
 */
export function rewindPlan(thread, numTurns) {
  const checkpoints = thread?.checkpoints ?? [];
  if (checkpoints.length === 0) throw new Error("Rubato could not read this thread's turns to rewind it");
  const target = Math.max(...checkpoints.map((checkpoint) => checkpoint.checkpointTurnCount)) - numTurns;
  if (target < 0) throw new Error('Cannot rewind more turns than this conversation has');
  const kept = new Set(checkpoints.filter((checkpoint) => checkpoint.checkpointTurnCount <= target)
    .map((checkpoint) => checkpoint.turnId));
  const dropped = checkpoints.filter((checkpoint) => checkpoint.checkpointTurnCount > target).map((checkpoint) => checkpoint.turnId);
  const messages = inRevertOrder(thread.messages ?? []);
  const turnOf = new Map();
  let waiting = [];
  for (const message of messages) {
    if (message.role === 'user' && message.turnId == null) { waiting.push(message); continue; }
    if (message.role === 'system') continue;
    for (const prompt of message.turnId == null ? [] : waiting) turnOf.set(prompt.id, message.turnId);
    waiting = [];
  }
  const keep = new Set();
  let skip = 0;
  for (const message of messages) {
    const always = message.role === 'system' || String(message.id ?? '').startsWith('import:');
    const turnId = message.role === 'user' && message.turnId == null ? turnOf.get(message.id) : message.turnId;
    if (!always && !kept.has(turnId)) continue;
    const key = PI_MESSAGE_KEY.exec(message.id ?? '')?.[1];
    if (key) { keep.add(key); skip = 0; }
    else if (message.role === 'user' && !always && !leavesNoPrompt(message.text ?? '')) skip += 1;
  }
  return { keep: [...keep], skip, dropped };
}
/** The Pi call a T3 tool row names: `pi-tool:<session>:<call>`, or a spawn's bare call id. */
const piCallOf = (toolCallId) => /^pi-tool:[^:]+:(.+)$/.exec(toolCallId ?? '')?.[1] ?? toolCallId;
const later = (createdAt, after) => Date.parse(createdAt) > Date.parse(after);
/**
 * What a rewind to a finished tool step drops. T3 names the step's row (its call id),
 * the turn it is in and the instant the step finished (`after`). T3 drops the turns past
 * that one and, inside it, every row stamped after `after` (rubatoRevertStep.ts); Pi lands
 * on the step's last tool result and decides alone whether the step finished.
 */
export function stepRewindPlan(thread, numTurns, step) {
  const checkpoints = thread?.checkpoints ?? [];
  if (checkpoints.length === 0) throw new Error("Rubato could not read this thread's turns to rewind it");
  const call = piCallOf(step?.toolCallId);
  if (typeof call !== 'string' || !call || typeof step?.turnId !== 'string' || Number.isNaN(Date.parse(step?.after)))
    throw new Error('A step rewind must name a finished tool call, its turn and when it finished');
  const target = Math.max(...checkpoints.map((checkpoint) => checkpoint.checkpointTurnCount)) - numTurns;
  if (!checkpoints.some((checkpoint) => checkpoint.turnId === step.turnId && checkpoint.checkpointTurnCount === target))
    throw new Error('This step is not in the turn the rewind keeps');
  const dropped = checkpoints.filter((checkpoint) => checkpoint.checkpointTurnCount > target).map((checkpoint) => checkpoint.turnId);
  return { step: call, dropped, cut: { turnId: step.turnId, after: step.after } };
}
/** Whether T3 still shows a row a revert removes: a dropped turn, or a row past the step's cut. */
function revertPending(thread, { dropped, cut }) {
  if (!thread) return true;
  const turns = new Set(dropped);
  if (thread.checkpoints.some((checkpoint) => turns.has(checkpoint.turnId))) return true;
  if (!cut) return false;
  return [...thread.messages, ...(thread.activities ?? [])].some((row) => later(row.createdAt, cut.after)
    && (row.turnId === cut.turnId || (row.role === 'user' && row.turnId == null)));
}
/**
 * How long after the app stamped a prompt the engine may take it in: a message sent while a turn
 * runs waits in the queue until that turn ends. The engine stamps a prompt a moment after the app.
 */
const PROMPT_QUEUE_MS = 30 * 60_000;
/** How long the room's rewind waits for the companion's own work to stop: 10 s. */
const COMPANION_STOP_POLL_MS = 100;
const COMPANION_STOP_TRIES = 100;
const PROMPT_SKEW_MS = 5_000;
/**
 * A prompt's words without its attachments: the app writes a picture as a context link, the engine
 * as an image note followed by the context block the app sent along, and then one line per file
 * naming where T3 saved it (provider-core attachmentPrompt.ts).
 */
/**
 * A turn that carried a context handoff reached the engine as the handoff, then "User message:"
 * and the person's words (orchestration-v2 ContextHandoffDelivery.ts).
 */
const HANDOFF_USER_MARK = '\n\nUser message:\n';
const handoffUserText = (text) => {
  const at = text.startsWith('Context handoff (') ? text.lastIndexOf(HANDOFF_USER_MARK) : -1;
  return at === -1 ? text : text.slice(at + HANDOFF_USER_MARK.length);
};
const promptWords = (text) => handoffUserText(String(text ?? ''))
  // A dictated message: the app marks it with RUBATO_VOICE_MARK, the model reads "[voice] " (voice-edits.mjs).
  .replace(new RegExp(`^(?:${RUBATO_VOICE_MARK}|\\[voice\\] )`), '')
  .replace(/<t3_context[\s\S]*?<\/t3_context>/g, ' ')
  .replace(/\[Attached [a-z]+ "[^"]*" is (?:saved at|unavailable): [^\]]*\]/g, ' ')
  .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  .replace(/\[Image[^\]]*\]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
const userText = (message) => (typeof message?.content === 'string' ? message.content
  : (Array.isArray(message?.content) ? message.content : []).filter((part) => part?.type === 'text').map((part) => part.text).join(''));
/**
 * The engine entry of one of the person's messages in a companion thread, for the room's edit and
 * rewind (RubatoCompanionRewind.ts), by id wherever the engine holds one:
 * - a prompt typed in the app carries the app's message id (`rubatoAppMessageId`, set as the
 *   engine takes it in: pi-runtime input-lifecycle);
 * - a delivered message (messenger, another session) carries its own id, and the thread's id for
 *   it is made from that (events sessionMessageId).
 * Both are short scalars, so they survive the outline a long session's listing comes as
 * (pi-server outlineEntry), which drops every message's words.
 * A prompt the engine took in before it kept the app's id is found as before: the first user
 * message with the same words taken in after the app sent it, or, when the listing has no words,
 * with the same app original (`rubatoAppText`), or the app prompt nearest after the send.
 * Null when none of these names it.
 */
export function companionEntry(branch, threadId, { messageId, text, createdAt } = {}) {
  if (typeof messageId !== 'string' || messageId.length === 0) return null;
  const entries = branch ?? [];
  for (const entry of entries) {
    if (entry?.type === 'message' && entry.message?.role === 'user' && entry.message.rubatoAppMessageId === messageId) return entry.id;
    const delivered = entry?.type === 'custom_message' ? entry.details?.messageId : undefined;
    if (typeof delivered === 'string' && delivered.trim() && sessionMessageId(threadId, delivered.trim()) === messageId) return entry.id;
  }
  const at = Date.parse(createdAt);
  if (!Number.isFinite(at)) return null;
  const words = promptWords(text);
  const since = (entry) => Number(entry.message.timestamp ?? Date.parse(entry.timestamp)) - at;
  // Prompts from before the engine kept the app's id, taken in while this message could be.
  const legacy = entries.filter((entry) => entry?.type === 'message' && entry.message?.role === 'user'
    && typeof entry.message.rubatoAppMessageId !== 'string' && since(entry) > -PROMPT_SKEW_MS && since(entry) < PROMPT_QUEUE_MS);
  const said = (entry) => {
    const written = userText(entry.message);
    if (written) return promptWords(written);
    return typeof entry.message.rubatoAppText === 'string' ? promptWords(entry.message.rubatoAppText) : null;
  };
  const same = legacy.find((entry) => said(entry) === words);
  if (same) return same.id;
  // An outlined listing keeps no words of an app prompt the engine took in unchanged
  // (`rubatoAppText: true`): the first such prompt taken in after the send, else the last before it.
  const unchanged = legacy.filter((entry) => said(entry) === null && entry.message.rubatoAppText === true);
  return (unchanged.find((entry) => since(entry) >= 0) ?? unchanged.at(-1))?.id ?? null;
}
/**
 * Where the room's rewind cuts the engine for one of the person's messages; it always names one.
 * Just before the message when the engine holds it (`companionEntry`). Otherwise the engine never
 * took it in (its turn failed, or it never left the queue) or cannot name it: the cut goes before
 * the first input the engine took in after the app sent it, `{ entryId: null }` when there is
 * none. A failed turn's message cannot be in the engine, so its cut takes nothing sent before it.
 */
export function companionCut(branch, threadId, { messageId, text, createdAt, failed = false, truncated = false } = {}) {
  const at = Date.parse(createdAt);
  const from = Number.isFinite(at) ? at - (failed ? 0 : PROMPT_SKEW_MS) : Number.NEGATIVE_INFINITY;
  // After archive rollover the active file has a new root. Its preamble carries old
  // settings, not the messages before the archive boundary.
  const archive = branch?.find(entry => entry.type === 'custom' && entry.customType === ARCHIVE_ENTRY);
  if (archive || (truncated && (!branch?.length || branch[0].parentId != null))) {
    // The first later input can be in the missing prefix. Only an exact message id is safe
    // when the search window begins before the first entry we actually received.
    const firstAt = archive ? Date.parse(archive.timestamp)
      : Number(branch?.[0]?.message?.timestamp ?? Date.parse(branch?.[0]?.timestamp));
    if (!(firstAt < from)) {
      const exact = failed ? null : companionEntry(branch, threadId, { messageId });
      if (exact !== null) return { entryId: exact };
      throw new Error('That message falls outside the available history; no rewind was applied');
    }
  }
  const entryId = failed ? null : companionEntry(branch, threadId, { messageId, text, createdAt });
  if (entryId !== null) return { entryId };
  const next = (branch ?? []).find((entry) => (entry?.type === 'custom_message'
    || (entry?.type === 'message' && entry.message?.role === 'user'))
    && Number(entry.message?.timestamp ?? Date.parse(entry.timestamp)) > from);
  return { entryId: next?.id ?? null };
}
/** How often threads with no stream are compared with their sessions (backfill.mjs); T3's own inventory pass is five seconds too. */
const BACKFILL_MS = 5000;
/** How far before a run's start its opener is looked for before the whole conversation is read (runOpenerOf). */
const OPENER_WINDOW_MS = 60 * 60_000;
/**
 * The largest companion conversation file read whole for a room never compared before; a larger one
 * is read from the room's newest bubble on. Parsing Segno's 249 MB file held the engine for up to
 * 92 s (2026-12-04); an engine without the limit ignores it and reads whole as before.
 */
export const COMPANION_WHOLE_MAX_BYTES = 16 * 1024 * 1024;
/** Inventory passes a thread request waits for its session's thread to appear before it is dropped. */
export const THREAD_REQUEST_PASSES = 3;
/**
 * How long a session must have been at rest before a run T3 still shows as going on it counts as
 * lost (settleLost): longer than the stream takes to bring a turn's end, short enough that the phone
 * stops showing a finished thread as working within about a minute.
 */
export const LOST_RUN_QUIET_MS = 60_000;
/** When a session in the engine's list last moved (epoch ms), or NaN: see backfillDetached. */
export const sessionMoved = (row) => {
  const times = ['touchedAt', 'modifiedAt'].map((field) => row?.[field]).filter((value) => typeof value === 'number' && Number.isFinite(value));
  return times.length ? Math.max(...times) : NaN;
};

export class RubatoPiBridge {
  describeVideoAttachment = describeVideoAttachment;

  constructor({ descriptorPath, instanceId, emit = () => {}, onError = () => {}, projectedMessages = async () => [],
    appendSessionMessage = async () => {}, projectedThread = async () => null, shows = userStartedSession,
    rewindConversation = async () => { throw new Error("T3's revert is not bound yet"); }, sessionStateDir = null,
    backfillMs = BACKFILL_MS, findEngine = ensureDescriptor, catalogueStaleMs = CATALOGUE_STALE_MS, push = null,
    runTextPrint = null, titleModels = loadTitleModels, titleLanguage = loadLanguage,
    catalogueStampOf = () => catalogueConfigStamp() }) {
    // appendSessionMessage(threadId, item) writes a session message into the T3
    // thread; the T3 server binds it (RubatoPiInventory.ts), like projectedMessages.
    // rewindConversation(threadId, { afterTurn, turns }) asks T3 to revert `turns` turns
    // before the turn `afterTurn` and that turn too (/rewind); T3's revert then comes
    // back through rollbackThread like a rewind from a button.
    Object.assign(this, { descriptorPath, instanceId, emit, onError, projectedMessages, appendSessionMessage, projectedThread, shows,
      rewindConversation, sessionStateDir, findEngine, catalogueStaleMs, runTextPrint, titleModels, titleLanguage, catalogueStampOf });
    // Phone notifications (push/service.mjs): told which threads are companions' rooms and what a
    // companion said in one, and asked whether a thread's run is one a companion opened.
    // createBridge, the server's, sets it; a bridge built bare pushes nothing.
    this.push = push;
    this.forgetCompanionRuns = push?.companionRuns?.((threadId, startedAt, openedByPerson) => this.companionOpened(threadId, startedAt, openedByPerson)) ?? (() => {});
    this.forgetThreadReplies = push?.threadReplies?.((threadId) => this.lastAnswer(threadId)) ?? (() => {});
    // cwd -> the last catalogue the engine answered, kept for while it cannot answer (catalogue).
    this.lastCatalogues = new Map();
    this.rpcConnections = new Set();
    // What a step rewind's continue sends through T3 (rpc-connection.mjs turns it into Pi's continue).
    this.stepContinueText = STEP_CONTINUE_TEXT;
    // Threads whose step-rewind continue is on its way (RubatoStepRewind.ts marks one right before
    // it sends the text): only then is that text Pi's continue.
    this.stepContinues = new Set();
    // What the inventory sends a thread whose session the engine runs while T3 holds no stream on
    // it (RubatoPiInventory.ts): T3 opens the thread's stream for it as for any turn, and the stream
    // shows the engine's run instead of prompting (rpc-connection.mjs ENGINE_RUN_TEXT).
    this.engineRunText = ENGINE_RUN_TEXT;
    this.engineRunShows = new Set();
    // threadId -> what /rubato/session-state answers (session-state.mjs), fed by V2 connections.
    // Each is saved under `sessionStateDir` (T3's state dir), so a GUI restart finds it again.
    this.sessionStates = new Map();
    this.stateSaves = new Map();
    this.stateWrites = new Set();
    // Sessions a V2 thread reattached to from before V2 (rpc-connection.mjs openThreadSession).
    this.resumedSessions = new Set();
    this.sessions = new Map(); this.openings = new Map(); this.catalogues = new Map(); this.claimed = new Set(); this.closed = false;
    // threadId -> the prompt its session opens with, set by the new-thread screen just before the
    // first message and taken by open(). session-prompts.mjs.
    this.pendingPrompts = new Map();
    this.skillNames = new Set();
    this.retryTimer = setInterval(() => { void this.recover().catch(onError); }, 1000);
    this.retryTimer.unref?.();
    // Turns the engine ran on a thread T3 holds no stream for reach it within one pass (backfill.mjs).
    // threadId -> the session's updatedAt the thread was last brought up to. `streamGaps(threadId)`,
    // bound by the T3 server, answers when the thread had no stream ([{ from, to }] in ms).
    this.backfilled = new Map();
    this.backfillBindings = new Map();
    this.settledThrough = new Map();
    // threadId -> the session state a companion's room was last compared up to, kept on disk so the
    // first pass after a restart reads the conversation only from there: read whole, Segno's (249 MB,
    // 2026-12-06) held the engine for seconds at every app start and still failed to cross.
    this.companionCompared = this.readCompanionCompared();
    // The session state (sessionMoved) each thread was last checked for a lost run at (settleLost).
    this.lostChecked = new Map();
    this.backfillTimer = setInterval(() => { void this.backfillDetached().catch(onError); }, backfillMs);
    this.backfillTimer.unref?.();
    // The first pass right away: a GUI that was closed while the engine worked catches up before
    // the user writes.
    setTimeout(() => { void this.backfillDetached().catch(onError); }, 0).unref?.();
    liveBridges.add(this);
  }
  async connection() {
    if (this.closed) throw new Error('T3 bridge is closed');
    if (this.inventoryClient?.client.connected) return this.inventoryClient;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      this.directorySnapshot = this.directorySessions = undefined;
      await this.inventoryClient?.close();
      t3BridgeLog('ensureDescriptor', this.descriptorPath);
      this.descriptor = await this.findEngine(this.descriptorPath);
      t3BridgeLog('connect', this.descriptor?.socketPath);
      this.inventoryClient = await new SessionClient({ ...this.descriptor, onError: this.onError }).connect();
      let seenRequestsRevision = null;
      const client = this.inventoryClient;
      client.subscribeDirectory?.((state) => {
        if (this.closed || this.inventoryClient !== client) return;
        this.acceptDirectory(client, state);
        const revision = state?.threadRequestsRevision;
        if (typeof revision !== 'number') return;
        if (seenRequestsRevision === null) { seenRequestsRevision = revision; return; }
        if (revision !== seenRequestsRevision) {
          seenRequestsRevision = revision;
          void this.applyThreadRequests().catch(this.onError);
        }
      }).catch(() => {});
      t3BridgeLog('connected');
      return this.inventoryClient;
    })().catch((error) => { t3BridgeLog('connection failed', String(error?.message ?? error)); throw error; }).finally(() => { this.connecting = undefined; });
    return this.connecting;
  }
  // 끊긴 소켓은 첫 요청에서야 드러난다. connected 플래그는 그 시점까지 참이라
  // 요청 하나가 통째로 실패하고, 화면에는 모델 목록이 통째로 빈 채로 남았다.
  // 그 한 번을 새 연결로 되받는다. 서버가 다시 떠야 하면 ensureDescriptor 가 띄운다.
  async viaInventory(call, { replay = true } = {}) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let client;
      try {
        client = await this.connection();
        return await call(client);
      }
      catch (error) {
        lastError = error;
        if (this.closed || !transportFailure(error)) throw error;
        // A concurrent request may have replaced the dead socket already.
        if (client && client === this.inventoryClient) {
          this.inventoryClient = this.directorySessions = this.directorySnapshot = undefined;
          await client.abandon().catch(() => {});
        }
        if (attempt >= 2 || (client && !replay)) throw error;
        if (attempt > 0) await delay(250 * attempt);
      }
    }
    throw lastError;
  }
  /**
   * One Pi RPC stream for T3's V2 orchestrator (rpc-connection.mjs): the Rubato provider
   * runs on upstream's Pi adapter, fed by the engine rather than a spawned `pi`.
   */
  async openRpc({ threadId, cwd, onRecord, onClosed }) {
    if (this.closed) throw new Error('T3 bridge is closed');
    const connection = new RubatoRpcConnection(this, { threadId, cwd, onRecord,
      onClosed: (error) => { this.rpcConnections.delete(connection); onClosed?.(error); },
      log: (message, detail) => t3BridgeLog(`rpc ${message}`, String(detail?.message ?? detail ?? '')) });
    this.rpcConnections.add(connection);
    try { return await connection.open(); }
    catch (error) { await connection.close(error); throw error; }
  }
  /** The thread's session state (session-state.mjs): kept in memory, else saved, else new on attach. */
  stateFor(threadId, sessionId) {
    let fold = this.knownState(threadId);
    const bound = fold?.sessionId;
    if (!fold) {
      fold = new SessionStateFold({ threadId, sessionId, instanceId: this.instanceId, changed: () => this.saveState(threadId) });
      this.sessionStates.set(threadId, fold);
    } else fold.rebind(sessionId);
    // The saved state is also the record of which session this thread streams, which the backfill
    // reads (backfill.mjs): it is written on attach, not only when the session happens to carry
    // agents or a speed reading.
    if (bound !== sessionId) this.saveState(threadId);
    return fold;
  }
  stateFile(threadId) {
    return this.sessionStateDir ? path.join(this.sessionStateDir, `${encodeURIComponent(threadId)}.json`) : null;
  }
  knownState(threadId) {
    if (this.sessionStates.has(threadId)) return this.sessionStates.get(threadId);
    const file = this.stateFile(threadId);
    if (!file) return undefined;
    let saved;
    try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; }
    if (typeof saved?.sessionId !== 'string') return undefined;
    const fold = SessionStateFold.restore(saved, { threadId, instanceId: this.instanceId, changed: () => this.saveState(threadId) });
    this.sessionStates.set(threadId, fold);
    return fold;
  }
  // Records come in bursts; one write per thread per moment is enough.
  saveState(threadId) {
    const file = this.stateFile(threadId);
    if (!file || this.stateSaves.has(threadId)) return;
    const timer = setTimeout(() => { this.stateSaves.delete(threadId); void this.trackWrite(this.writeState(threadId, file)); }, 250);
    timer.unref?.();
    this.stateSaves.set(threadId, timer);
  }
  async writeState(threadId, file) {
    const fold = this.sessionStates.get(threadId);
    if (!fold) return;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(fold.saved()));
      await rename(temporary, file);
      this.bindingDirty?.add(path.basename(file));
    } catch (error) { this.onError(error); }
  }
  trackWrite(write) {
    this.stateWrites.add(write);
    return write.finally(() => this.stateWrites.delete(write));
  }
  // Waits for writes already under way too: a close right after a debounced save keeps it.
  async flushStates() {
    const pending = [...this.stateSaves.keys()];
    for (const threadId of pending) clearTimeout(this.stateSaves.get(threadId));
    this.stateSaves.clear();
    await Promise.all([...this.stateWrites,
      ...pending.map((threadId) => this.trackWrite(this.writeState(threadId, this.stateFile(threadId))))]);
  }
  /** The step-rewind continue route is about to send `stepContinueText` for this thread. */
  markStepContinue(threadId) { this.stepContinues.add(threadId); }
  /** The inventory is about to send `engineRunText` for this thread. */
  markEngineRun(threadId) { this.engineRunShows.add(threadId); }
  hasThreadState(threadId) {
    return Boolean(this.knownState(threadId) || this.warmth?.has(threadId));
  }
  sessionState(threadId) {
    const fold = this.knownState(threadId);
    const snapshot = fold?.snapshot() ?? { speedIndex: null, agents: [], teams: [], cache: null };
    const cache = snapshot.cache ?? this.warmth?.get(threadId) ?? null;
    if (!cache && fold?.sessionId) void this.probeCache(threadId, fold.sessionId);
    return { ...snapshot, cache };
  }
  /**
   * A thread T3 is not attached to (settled, or let go after its idle half hour) has no
   * cache facts once the GUI restarts: the saved fold leaves them out and only an attach
   * re-reads them. The ring asking for it is the moment to ask the engine once, through a
   * short-lived attachment. The engine answers from the session's own history, so the
   * answer stands until the thread runs again, which re-reads it on its own; a failed ask
   * waits a few minutes before the next.
   */
  probeCache(threadId, sessionId) {
    // Only through an engine already connected: a read must not start one.
    if (this.closed || !this.inventoryClient?.client.connected) return Promise.resolve(undefined);
    this.cacheProbes ??= new Map();
    const asked = this.cacheProbes.get(threadId);
    if (asked && Date.now() - asked.at < CACHE_PROBE_RETRY_MS) return asked.answer;
    const answer = this.withAttachment(sessionId, (client) => readSessionCache(client, sessionId)).then((value) => {
      const cache = cacheFrom(value);
      // A live connection that answered meanwhile knows better.
      if (cache && !this.warmth?.has(threadId) && !this.knownState(threadId)?.cache) this.rememberWarmth(threadId, cache);
      return this.warmth?.get(threadId) ?? cache;
    }, () => undefined);
    this.cacheProbes.set(threadId, { at: Date.now(), answer });
    return answer;
  }
  /**
   * Whether the thread's prompt cache has run out, for the sidebar's hover card. A runtime
   * the engine has not loaded runs no warmer, so once its file has gone untouched longer
   * than any provider keeps a cache, the cache is gone without asking; anything else is
   * asked once (probeCache). A thread with no Rubato session, or no answer, is not expired.
   */
  async cacheExpired(threadId) {
    let cache = this.warmth?.get(threadId) ?? this.knownState(threadId)?.cache;
    if (!cache) {
      const sessionId = this.knownState(threadId)?.sessionId;
      if (!sessionId || !this.inventoryClient?.client.connected) return false;
      const entry = await this.viaInventory(client => client.call(Directory, 'lookup', [sessionId]))
        .catch(async () => (await this.directoryRows().catch(() => [])).find(row => row.sessionId === sessionId));
      if (!entry) return false;
      if (!entry.runtimeId && typeof entry.touchedAt === 'number' && Date.now() - entry.touchedAt > LONGEST_CACHE_MS) return true;
      cache = await this.probeCache(threadId, sessionId);
      if (!cache) return false;
    }
    return cache.state === 'cold' || (cache.state === 'warm' && typeof cache.expiresAt === 'number' && cache.expiresAt <= Date.now());
  }
  /** Use one short-lived attachment for a session T3 has let go of. */
  async withAttachment(sessionId, run) {
    await this.connection();
    const client = await new SessionClient({ ...this.descriptor, onError: this.onError }).connect();
    try {
      await client.attach(sessionId);
      return await run(client);
    } finally { await client.detach().catch(() => {}); await client.close(); }
  }
  /**
   * Whether a session is Segno's own conversation, from the engine's session list (its `companion`
   * mark). Only a yes is kept: a session never loses the mark, but a no can be early or wrong. A
   * no once kept, from a list that timed out on a busy engine or caught a session before its mark,
   * showed Segno's new conversation as an ordinary thread for good: its wakes as turns, its replies
   * nowhere (2026-11-01). Retry both a failed list and a list that arrived before the mark.
   */
  async companionSession(sessionId, options) {
    return this.markedSession(sessionId, () => this.companionSessions?.get(sessionId) === true, options);
  }
  async companionLaunches() {
    const { companionService } = await import('./companion/service.mjs');
    return companionService().launchedSessions();
  }
  threadPlacements() { return readThreadPlacements(); }
  roomCallWindows(companionId) {
    return roomCallWindows(companionId);
  }
  /** Whether a session is a lead a companion created (the engine list's `companionLead` mark), kept like companionSession's yes. */
  async companionLeadSession(sessionId, options) {
    return this.markedSession(sessionId, () => this.companionLeads?.has(sessionId) === true, options);
  }
  async markedSession(sessionId, marked, { attempts = 3, retryMs = 1000, waitForMark = true } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) return false;
    if (marked()) return true;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const rows = await (attempt === 1 ? this.directoryRows() : this.viaInventory(client => client.list())).catch(() => null);
      if (Array.isArray(rows)) {
        if (rows === this.markedRows && !waitForMark) return false;
        this.markedRows = rows;
        this.companionSessions ??= new Map();
        this.companionLeads ??= new Set();
        for (const row of rows) {
          if (typeof row?.sessionId !== 'string') continue;
          if (row.companion === true) {
            this.companionSessions.set(row.sessionId, true);
            (this.companionIds ??= new Map()).set(row.sessionId, typeof row.companionId === 'string' ? row.companionId : 'segno');
          }
          if (row.companionLead === true) this.companionLeads.add(row.sessionId);
        }
        if (marked()) return true;
        // A normal thread has no mark. Passive probes retry inventory errors but must not
        // delay every ordinary attach and backfill by two seconds on a successful list.
        if (!waitForMark) return false;
      }
      if (attempt < attempts && !this.closed) await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
    return false;
  }
  /** Which companion a companion session belongs to, once companionSession has seen it. */
  companionIdOf(sessionId) {
    return this.companionIds?.get(sessionId) ?? (this.companionSessions?.get(sessionId) === true ? 'segno' : null);
  }
  /** The open V2 connection a thread runs in, if any. */
  rpcFor(threadId) {
    return [...this.rpcConnections].find((connection) => connection.threadId === threadId && !connection.closed && connection.sessionId);
  }
  /**
   * Whether the run in `threadId` uses companion notifications: a lead a companion created keeps
   * that category even when the person speaks in it. In any other thread, use who opened the run.
   * T3's explicit person opener wins over transcript timing, but never over companion ownership.
   */
  async companionOpened(threadId, startedAt = null, openedByPerson = false) {
    const sessionId = this.rpcFor(threadId)?.sessionId ?? (await this.boundSession?.(threadId))?.sessionId;
    if (typeof sessionId !== 'string' || !sessionId) return false;
    if (await this.companionLeadSession(sessionId, { waitForMark: false })) return true;
    if (openedByPerson) return false;
    const opener = await this.runOpenerOf(sessionId, startedAt);
    if (opener?.kind === 'person') return false;
    if (opener?.kind === 'session' && opener.companion) return true;
    if (opener?.kind !== 'session') return false;
    return typeof opener.sessionId === 'string'
      && (await this.companionSession(opener.sessionId, { waitForMark: false }) ||
          await this.companionLeadSession(opener.sessionId, { waitForMark: false }));
  }
  /**
   * Who opened the run that started at `startedAt` (events.mjs runOpener). The newest stretch of the
   * conversation names them almost always, read from the file's end; only when it does not is the
   * conversation read whole.
   */
  async runOpenerOf(sessionId, startedAt) {
    const cutoff = Date.parse(startedAt);
    if (Number.isFinite(cutoff)) {
      const recent = await this.transcript(sessionId, { since: cutoff - OPENER_WINDOW_MS }).catch(() => null);
      const opener = runOpener(recent?.messages, startedAt);
      if (opener) return opener;
    }
    return runOpener((await this.transcript(sessionId))?.messages, startedAt);
  }
  /** The text of the thread's last agent answer as T3 shows it, or null (push/service.mjs, a finish alert). */
  async lastAnswer(threadId) {
    const messages = (await this.projectedThread(threadId))?.messages ?? [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const { role, text } = messages[index];
      if (role === 'assistant' && typeof text === 'string' && text.trim()) return text;
    }
    return null;
  }
  /**
   * Whether T3 keeps the thread's stream however long it idles (RubatoPiDriver keepsLoadedWhileIdle):
   * Segno's conversation, so what Segno says with reply reaches the thread when it is said, not at
   * the person's next message; and a lead whose agents are still under way, so the Agents panel
   * sees them work and finish (only this stream carries their changes). Every other thread lets
   * its stream go after T3's idle window.
   */
  keepsStream(threadId) {
    const rpc = this.rpcFor(threadId);
    return rpc?.companion === true || rpc?.fold?.hasAgentsUnderWay() === true;
  }
  /** Whether the thread's live Rubato session currently runs on an Antigravity ACP route. */
  isAgyStream(threadId) {
    return this.rpcFor(threadId)?.isAgy === true;
  }
  /** Whether the thread's live Rubato session has pending background work (research, eval, bash/monitor, agents, goals). */
  async hasPendingWork(threadId) {
    const rpc = this.rpcFor(threadId);
    if (!rpc || rpc.closed) return false;
    if (rpc.fold?.hasAgentsUnderWay() === true) return true;
    try {
      return await rpc.hasPendingWork();
    } catch {
      return !rpc.closed && !(typeof rpc.engineLost === 'function' && rpc.engineLost());
    }
  }
  /** Unloads an idle, unattached engine session (used when a thread is archived or deleted). */
  async unloadSession(sessionId, options) {
    if (typeof sessionId !== 'string' || !sessionId) return;
    await this.viaInventory((client) => client.unload(sessionId, options));
  }
  // A profile reuses its serverId on restart. Scope revisions to the actual connection too.
  acceptDirectory(client, state) {
    if (!Array.isArray(state?.sessions) || !Number.isSafeInteger(state.revision)) return;
    const previous = this.directorySnapshot;
    if (previous?.client === client && previous.serverId === state.serverId && previous.revision >= state.revision) return;
    this.directorySessions = state.sessions;
    this.directorySnapshot = { client, serverId: state.serverId, revision: state.revision, sessions: state.sessions };
  }
  directoryRows() {
    return this.viaInventory((client) => {
      if (this.directorySnapshot?.client === client) return this.directorySnapshot.sessions;
      // Initial subscription handshake, older engine or failed subscription: single-flight fallback.
      if (this.listing?.client === client) return this.listing.rows;
      const rows = Promise.resolve(client.list()).then((value) => {
        if (this.directorySnapshot?.client === client) return this.directorySnapshot.sessions;
        if (!this.directorySnapshot && this.listing?.client === client) this.directorySessions = value;
        return value;
      }).finally(() => { if (this.listing?.rows === rows) this.listing = undefined; });
      this.listing = { client, rows };
      return rows;
    });
  }
  // 앱에 실어 보내는 목록. 앱이 만든 세션은 정책과 무관하게 앱의 것이다.
  async inventory() {
    const sessions = await this.directoryRows();
    // A side chat belongs to the thread it was opened from, never to the sidebar: its thread is
    // made by /rubato/side-chat, so the inventory must not import a second one.
    return sessions.filter((entry) => !entry.sideChatOf && (this.claimed.has(entry.sessionId) || this.shows(entry)));
  }
  /** `{ since }` (epoch ms): only the messages written from then on (pi-server session-files.mjs transcript). */
  async transcript(id, options) {
    return this.viaInventory(client => client.threadTranscript
      ? client.threadTranscript(id, options) : client.transcript(id, options));
  }
  /**
   * The model a running session runs on now, as "provider/model-id", or null. A lead Segno opened
   * runs on the model Segno chose before it has replied once; its thread starts on that model, so
   * the turn that shows its run selects nothing new (RubatoPiInventory.ts).
   */
  async runningModel(sessionId) {
    const state = await this.withSession(null, sessionId, (client) => client.command({ type: 'get_state' })).catch(() => null);
    const model = state?.model;
    return typeof model?.provider === 'string' && typeof model?.id === 'string' ? `${model.provider}/${model.id}` : null;
  }
  /** The thread selection of a session list row on an engine-hosted Antigravity route, or null (engine-route.mjs). */
  engineModelSelection(entry) { return engineRouteSelection(entry); }
  // A new Pi session holding `sessionId`'s completed history (a running turn stays behind),
  // named `title`. The inventory shows it as a thread like any session started elsewhere.
  // `side` makes it a side chat (pi-runtime session-link/side-chat.mjs). `at`, the Pi
  // fingerprint of a reply, ends the copy at that reply's turn.
  async forkSession(sessionId, title, { side = false, at } = {}) {
    return this.viaInventory((client) => client.fork(sessionId, { title, side, ...(at === undefined ? {} : { at }) }), { replay: false });
  }
  /**
   * T3's thread.fork on V2 (provider-pi adapter forkThread): a new session holding `source`
   * up to the end of the turn before `beforeEntryId` (the first user message of the turn the
   * fork leaves out), or its completed history without one. Returns the new session id.
   */
  async forkForThread({ source, beforeEntryId = null }) {
    let at;
    if (beforeEntryId) {
      await this.connection();
      const client = await new SessionClient({ ...this.descriptor, onError: this.onError }).connect();
      try {
        await client.attach(source);
        at = replyBefore(activeBranch(await client.command({ type: 'get_entries' })), beforeEntryId);
      } finally { await client.detach().catch(() => {}); await client.close(); }
      if (!at) throw new Error('There is no reply before that point to fork from');
    }
    const forked = await this.forkSession(source, undefined, at === undefined ? {} : { at });
    if (!forked?.sessionId) throw new Error('The engine did not create the fork');
    this.claimed.add(forked.sessionId);
    return forked.sessionId;
  }
  /** Runs `use(client)` on the thread's open V2 attachment, or a short-lived one to `sessionId`. */
  async withSession(threadId, sessionId, use) {
    const rpc = this.rpcFor(threadId);
    if (rpc && rpc.sessionId === sessionId) return use({ command: (command) => rpc.command(command) });
    await this.connection();
    const client = await new SessionClient({ ...this.descriptor, onError: this.onError }).connect();
    try { await client.attach(sessionId); return await use(client); }
    finally { await client.detach().catch(() => {}); await client.close(); }
  }
  /**
   * A step rewind on the engine (RubatoStepRewind.ts): lands the session on the last tool
   * result of the batch `toolCallId` was called in, in place (pi-runtime conversation-rewind
   * findStepTarget). Answers that batch's call ids, so T3 cuts after the same rows.
   */
  /** The call ids made together with `toolCallId`; throws when the engine no longer holds that step. */
  async stepBatch({ threadId, sessionId, toolCallId }) {
    return this.withSession(threadId, sessionId, async (client) =>
      stepBatch(activeBranch(await client.command({ type: 'get_entries' })), toolCallId));
  }
  async rewindToStep({ threadId, sessionId, toolCallId }) {
    return this.withSession(threadId, sessionId, async (client) => {
      const batch = stepBatch(activeBranch(await client.command({ type: 'get_entries' })), toolCallId);
      const result = await client.command({ type: 'rewind', step: toolCallId });
      if (result?.cancelled) throw new Error('Rubato declined the rewind; see its notice in the conversation');
      return { batch };
    });
  }
  /**
   * The companion room's rewind (RubatoCompanionRewind.ts): the session goes back to just before
   * one of the person's messages and drops it with everything after (conversation-rewind
   * `before`). The room's thread is a chat log with no turns to count, so the message names itself.
   */
  async rewindBeforeMessage({ threadId, sessionId, messageId, text, createdAt, failed = false }) {
    return this.withSession(threadId, sessionId, async (client) => {
      const find = async () => {
        const listing = await client.command({ type: 'get_entries' });
        return companionCut(activeBranch(listing), threadId, { messageId, text, createdAt, failed, truncated: listing?.rubatoTruncated });
      };
      // Nothing the engine took in after the message was sent: the engine is already there.
      if ((await find()).entryId === null) return { entryId: null };
      // The room has no Stop for the companion's own work (a wake, a retry), and that work comes
      // after the message, so the rewind drops it anyway: it stops first. Compaction is not cut.
      let state = await client.command({ type: 'get_state' });
      if (state?.isCompacting) throw new Error('The companion is compacting its conversation; try again when it finishes');
      if (state?.isStreaming) {
        await client.command({ type: 'abort' });
        for (let tries = 0; state?.isStreaming && tries < COMPANION_STOP_TRIES; tries++) {
          await delay(COMPANION_STOP_POLL_MS);
          state = await client.command({ type: 'get_state' });
        }
        if (state?.isStreaming) throw new Error('The companion did not stop its current work; try again');
      }
      const { entryId } = await find();
      if (entryId === null) return { entryId: null };
      const result = await client.command({ type: 'rewind', before: entryId });
      if (result?.cancelled) throw new Error('Rubato declined the rewind; see its notice in the conversation');
      return { entryId };
    });
  }
  // Deletes a side chat's session; the engine refuses any other conversation.
  async discardSession(sessionId) { await this.viaInventory((client) => client.discard(sessionId)); }
  /**
   * The companion room's model picker (RubatoCompanionModel.ts): the companion's session takes the
   * model at once, so its own runs (the clock, a wake, a retry after a rate limit) run on it too,
   * not only the next turn the person starts (user item bceb5547). Any other conversation changes
   * its model with its next turn, as T3 does.
   */
  async setCompanionModel({ threadId, sessionId, model, instanceId, freshContext }) {
    if (instanceId) {
      if (!await this.companionSession(sessionId)) throw new Error("Only a companion's conversation changes its model outside a turn");
      return await this.withSession(threadId, sessionId, (client) =>
        client.command({
          type: 'set_companion_model',
          modelSelection: { instanceId, model },
          ...(freshContext ? { freshContext: true } : {}),
        }));
    }
    const split = typeof model === 'string' ? model.indexOf('/') : -1;
    if (split < 1) throw new Error('Pi model must be provider/modelId');
    if (!await this.companionSession(sessionId)) throw new Error("Only a companion's conversation changes its model outside a turn");
    await this.withSession(threadId, sessionId, (client) =>
      client.command({ type: 'set_model', provider: model.slice(0, split), modelId: model.slice(split + 1) }));
    return { model };
  }
  /**
   * What another conversation asked the app to do with a session's thread (the companion's
   * session_rename and session_delete; engine thread-requests.mjs): archive, delete or rename it
   * through the app's own commands, `sessionThread(sessionId, request)`, which answers whether a
   * thread showed that session (RubatoPiSessions.ts binds it). The inventory pass calls this after
   * importing new sessions, so a session made a moment ago has its thread. A request no thread
   * takes within THREAD_REQUEST_PASSES passes is settled anyway; an engine without these requests
   * answers nothing.
   */
  async applyThreadRequests() {
    if (typeof this.sessionThread !== 'function') return;
    if (this.applyingThreadRequests) {
      this.threadRequestsPending = true;
      return this.applyingThreadRequests;
    }
    this.applyingThreadRequests = (async () => {
      do {
        this.threadRequestsPending = false;
        let requests;
        try { requests = await this.viaInventory((client) => client.threadRequests()); }
        catch { return; }
        this.threadRequestPasses ??= new Map();
        const settled = [];
        for (const request of Array.isArray(requests) ? requests : []) {
          const live = request.action === 'send' || request.action === 'stop';
          let outcome = false;
          try { outcome = await this.sessionThread(request.sessionId, request); }
          catch (error) {
            this.onError(error);
            if (live) {
              settled.push({ id: request.id, ok: false, error: String(error?.message ?? error), code: error?.code ?? 'dispatch_failed' });
              this.threadRequestPasses.delete(request.id);
              continue;
            }
          }
          const structured = outcome !== null && typeof outcome === 'object';
          const applied = outcome === true || (structured && outcome.applied === true);
          const failed = structured && outcome.applied === false && typeof outcome.error === 'string';
          const passes = (this.threadRequestPasses.get(request.id) ?? 0) + 1;
          if (failed) {
            settled.push({ id: request.id, ok: false, error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) });
            this.threadRequestPasses.delete(request.id);
          } else if (applied) {
            settled.push(structured && ('result' in outcome)
              ? { id: request.id, ok: true, result: outcome.result }
              : request.id);
            this.threadRequestPasses.delete(request.id);
          } else if (request.action !== 'notify' && request.action !== 'cancel-notice' && passes >= (live ? 1 : THREAD_REQUEST_PASSES)) {
            settled.push(live
              ? { id: request.id, ok: false, error: `Session not found: ${request.sessionId}`, code: 'session_not_found' }
              : request.id);
            this.threadRequestPasses.delete(request.id);
          } else {
            this.threadRequestPasses.set(request.id, passes);
          }
        }
        if (settled.length) await this.viaInventory((client) => client.settleThreadRequests(settled)).catch(this.onError);
      } while (this.threadRequestsPending && !this.closed);
    })().finally(() => { this.applyingThreadRequests = undefined; });
    return this.applyingThreadRequests;
  }
  // A new conversation's system prompt (session-prompts.mjs). The GUI server lists and registers
  // the files; the bridge reads the chosen one. The thread's session opens with it as its whole
  // system prompt. The file choice is fixed, not the contents of a registered file.
  async prepareSessionPrompt(threadId, choice) {
    if (typeof threadId !== 'string' || !threadId) throw new SessionPromptError('invalid', 'threadId is missing.');
    if (this.sessions.has(threadId) || this.openings.has(threadId))
      throw new SessionPromptError('started', 'This conversation has already started; its prompt cannot change.');
    const prompt = await resolveSessionPrompt(choice);
    this.pendingPrompts.set(threadId, prompt);
    return { label: prompt.label, ...(prompt.source ? { source: prompt.source } : {}) };
  }
  // What the session runs on instead of Rubato's prompt (`{ label, source?, createdAt }`), or null.
  async sessionPrompt(sessionId) {
    const sessions = await this.viaInventory((client) => client.list());
    return sessions.find((entry) => entry.sessionId === sessionId)?.systemPrompt ?? null;
  }
  // Every side chat session, which the inventory leaves out (/rubato/side-chat lists and sweeps them).
  async sideChats() { return (await this.viaInventory((client) => client.list())).filter((entry) => entry.sideChatOf); }
  // `fresh` 는 사용자가 다시 받으라고 한 경우다(키 추가·삭제, Refresh). 그때는 모든 폴더의
  // 재사용 목록을 버린다. 안 버리면 방금 넣은 키의 모델이 재사용 중인 옛 목록에 가려
  // 설정 화면에 "No models listed" 로 굳는다(2026-10-12 NanoGPT).
  /**
   * The model picker's list, slash commands and skills for `cwd`. While the engine cannot answer —
   * it is restarting (its socket is gone until launchd starts the next one, which waits for the old
   * one to finish its work) or the request fails — the last list it gave stands in, so the picker
   * never empties and new threads still open; the engine's own answer replaces it once it comes.
   * T3 refreshes its provider snapshot only now and then, so an empty answer would stay until then.
   */
  async catalogue(cwd, { fresh = false } = {}) {
    if (fresh) this.catalogues.clear();
    const stamp = this.catalogueStampOf();
    let entry = this.catalogues.get(cwd);
    const changed = Boolean(entry) && entry.stamp !== stamp;
    const expired = Boolean(entry) && Date.now() - entry.at >= CATALOGUE_REUSE_MS;
    if (!entry || expired || changed) {
      const reachable = Boolean(this.inventoryClient?.client.connected);
      const fetched = (async () => {
        const raw = await this.viaInventory((client) => client.catalogue(cwd));
        this.rememberWindows(raw.models ?? []);
        const surface = surfaceFromPiCommands(raw.commands ?? []);
        this.skillNames = surface.skillNames;
        return { ...raw, models: catalogForPicker(raw.models ?? [], raw.model),
          slashCommands: surface.slashCommands, skills: surface.skills };
      })().then((value) => {
        this.lastCatalogues.set(cwd, value);
        t3BridgeLog('catalogue ok', String((value.models ?? []).length));
        return value;
      }, (error) => {
        t3BridgeLog('catalogue fail', String(error?.message ?? error));
        if (this.catalogues.get(cwd) === entry) this.catalogues.delete(cwd);
        throw error;
      });
      // An old list is renewed behind the answer: until the new one comes, whoever asks gets the
      // last list at once instead of waiting the seconds a runtime takes to start (2026-11-02:
      // 6.5-10s each).
      // When config files changed (CLI add/remove or rubato.jsonc edit), wait for the fresh list.
      const renewal = expired && !changed && this.lastCatalogues.has(cwd);
      entry = { at: Date.now(), value: fetched, reachable, renewal, stamp };
      if (renewal) fetched.then(() => { entry.renewal = false; }, () => {});
      this.catalogues.set(cwd, entry);
    }
    if (entry.renewal) return this.lastCatalogues.get(cwd);
    // A cached answer still on its way counts too: whoever asks while the engine is away gets the
    // last list rather than waiting on that same fetch.
    return this.orLastCatalogue(cwd, entry.value, entry.reachable && Boolean(this.inventoryClient?.client.connected));
  }
  /** `pending`, or the last list for `cwd` when it fails or (`reachable` false) takes longer than catalogueStaleMs. */
  async orLastCatalogue(cwd, pending, reachable) {
    const last = this.lastCatalogues.get(cwd);
    if (!last) return pending;
    pending.catch(() => {});
    // An engine that is not connected answers through a reconnect that can take as long as a
    // restart: give it a moment, then the last list.
    const waited = reachable ? pending : Promise.race([pending, delay(this.catalogueStaleMs).then(() => STALE)]);
    try {
      const value = await waited;
      if (value !== STALE) return value;
    } catch { /* the engine failed to answer: the last list below */ }
    t3BridgeLog('catalogue stale', cwd);
    return last;
  }
  cursor(sessionId) { return { kind: 'rubato-pi', serverId: this.descriptor.serverId, sessionId }; }
  // Stored history as T3 thread messages. A message another conversation sent
  // carries its context record and an id that names `threadId`, the T3 thread the
  // history goes to (see sessionMessageFrom); T3's history import takes no
  // context, so the server appends those after the import.
  // `companion`: the session is Segno's, whose thread is a chat log of the person's messages and
  // what Segno said with reply or say, and nothing else (said-echo.mjs).
  // For the backfill (backfill.mjs) an item says where a turn began: `turnStart` marks the first one
  // after a reply that ended its turn, whatever started the next (the person, team mail, a background
  // job's end, which shows nothing). A reply saved with several texts (an Antigravity turn is one
  // message) lists them in `parts`, as T3 shows them one by one.
  importedMessages(sessionId, messages, threadId, { companion = false } = {}) {
    const plain = (message) => ({ id: importedId(this.instanceId, sessionId, message), role: message.role, text: textOf(message),
      createdAt: new Date(message.timestamp).toISOString() });
    if (companion) return companionThreadItems(messages, threadId, plain);
    // The session's first turn follows no reply, so nothing marks it.
    let ended = false;
    let starts = false;
    const marked = (item) => {
      if (!starts) return item;
      starts = false;
      return { ...item, turnStart: true };
    };
    return messages.flatMap((message, index) => {
      if (message?.role === 'assistant') {
        // A plain-reply rewrite follows immediately as a hidden follow-up; drop the superseded final text.
        const next = messages[index + 1];
        const rewritten = messages[index + 2];
        if (next?.role === 'custom' && next.customType === 'rubato-plain-reply'
          && rewritten?.role === 'assistant' && String(plain(rewritten).text ?? '').trim()) {
          const content = Array.isArray(message.content) ? message.content : [];
          const lastTool = content.findLastIndex((part) => part?.type === 'toolCall');
          if (lastTool < 0) return [];
          const preToolParts = content.slice(0, lastTool)
            .filter((part) => part?.type === 'text' && String(part.text ?? '').trim())
            .map((part) => part.text);
          if (!preToolParts.length) return [];
          const item = plain(message);
          return [marked(preToolParts.length > 1
            ? { ...item, text: preToolParts.join('\n\n'), parts: preToolParts }
            : { ...item, text: preToolParts[0] })];
        }
        const item = plain(message);
        const parts = Array.isArray(message.content)
          ? message.content.filter((part) => part?.type === 'text' && String(part.text ?? '').trim()).map((part) => part.text)
          : [];
        ended = message.stopReason !== 'toolUse';
        return [marked(parts.length > 1 ? { ...item, parts } : item)];
      }
      if (message?.role === 'custom' && message.customType === 'rubato-plain-reply') return [];
      if (message?.role === 'user' || message?.role === 'custom') {
        if (ended) starts = true;
        ended = false;
      }
      if (message?.role === 'user') return [marked(plain(message))];
      const linked = sessionMessageFrom(message, threadId);
      return linked ? [marked(linked)] : [];
    });
  }
  deliverSessionMessage(context, item) {
    // A duplicate (the thread already holds it) is refused by T3 and changes nothing.
    // Any refusal lets the next attach snapshot offer it again.
    return Promise.resolve().then(() => this.appendSessionMessage(context.session.threadId, item)).catch((error) => {
      context.projection.delivered.delete(item.id);
      t3BridgeLog('session message not appended', `${item.id} ${String(error?.message ?? error)}`);
    });
  }
  async startSession(input) {
    if (input.runtimeMode !== 'full-access') throw new Error('Rubato preserves its existing tool policy; T3 approval modes are not implemented. Select Full access.');
    if (this.openings.has(input.threadId)) return this.openings.get(input.threadId);
    if (this.sessions.has(input.threadId)) return copy(this.sessions.get(input.threadId).session);
    const opening = this.open(input).finally(() => this.openings.delete(input.threadId));
    this.openings.set(input.threadId, opening); return opening;
  }
  async open(input) {
    const inventory = await this.connection();
    // This V1 path projects every event of a session; T3's V2 server never opens it (it streams
    // through openRpc), and Segno's conversation, a chat log only the V2 stream filters, must not use it.
    const resumed = input.resumeCursor?.sessionId;
    if (typeof resumed === 'string' && await this.companionSession(resumed, { waitForMark: false }))
      throw new Error("Segno's conversation opens only on T3's V2 stream (companion-thread.mjs)");
    let sessionId;
    if (input.resumeCursor !== undefined && input.resumeCursor !== null) {
      const cursor = input.resumeCursor;
      if (cursor.kind !== 'rubato-pi' || cursor.serverId !== this.descriptor.serverId || typeof cursor.sessionId !== 'string')
        throw new Error('Resume cursor does not belong to this Pi server');
      sessionId = cursor.sessionId;
    } else {
      const systemPrompt = this.pendingPrompts.get(input.threadId);
      sessionId = (await inventory.create({ cwd: input.cwd, title: input.title, ...(systemPrompt ? { systemPrompt } : {}) })).sessionId;
      this.pendingPrompts.delete(input.threadId);
    }
    this.claimed.add(sessionId);
    const client = await new SessionClient({ ...this.descriptor, onError: this.onError }).connect();
    const context = { client, sessionId, projection: new EventProjection({ threadId: input.threadId, sessionId,
      instanceId: this.instanceId, emit: this.emit,
      sessionMessage: (item) => { void this.deliverSessionMessage(context, item); },
      awaitedWakes: () => context.client.command({ type: 'get_awaited_wakes' }),
      released: () => {
        if (context.stopped || context.projection.turnId || context.session.status !== 'running') return;
        context.session.status = 'ready'; this.stateEvent(context);
      } }), session: {
      provider: 'rubato-pi', providerInstanceId: this.instanceId, threadId: input.threadId, runtimeMode: input.runtimeMode,
      status: 'connecting', ...(input.cwd ? { cwd: input.cwd } : {}), resumeCursor: this.cursor(sessionId),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }, sequence: 0, queue: Promise.resolve(), stopped: false };
    try {
      this.sessions.set(input.threadId, context);
      await client.attach(sessionId);
      const snapshot = await this.synchronize(context);
      if (!input.resumeCursor && input.modelSelection) await this.selectModel(context, input.modelSelection);
      this.mirrorSessionTitle(context, snapshot?.state?.sessionName, input.title);
      return copy(context.session);
    } catch (error) { this.sessions.delete(input.threadId); context.stopped = true; await client.close(); throw error; }
  }
  /**
   * 세션 이름이 스레드 제목과 갈라졌으면 그 이름을 T3 에 알린다. 세션을 만들 때
   * Pi 의 이름은 스레드 제목으로 시작하므로(pi-server 가 create 로 그 이름을
   * 남긴다), 달라졌다는 것은 제목 확장이 주제를 보고 새로 지었다는 뜻이다.
   * 앱이 꺼져 있던 사이에 지어진 제목을 다시 붙여 주는 자리이기도 하다.
   */
  mirrorSessionTitle(context, sessionName, threadTitle) {
    const name = typeof sessionName === 'string' ? sessionName.trim() : '';
    if (!name || name === String(threadTitle ?? '').trim()) return;
    context.projection.event('thread.metadata.updated', { name });
  }
  async synchronize(context) {
    if (context.syncing) return context.syncing;
    context.syncing = (async () => {
      await context.unsubscribe?.();
      const buffered = [];
      let loading = true;
      context.unsubscribe = await context.client.subscribeSession((state) => {
        if (loading) { buffered.push(state); return; }
        this.applyState(context, state);
      });
      context.projection.seed(await this.projectedMessages(context.session.threadId));
      const snapshot = await context.client.snapshot({ view: 'thread' });
      if (context.runtimeId && context.runtimeId !== snapshot.runtimeId) {
        context.projection.interrupted = true; context.projection.settle();
      }
      context.runtimeId = snapshot.runtimeId;
      context.sequence = snapshot.sequence;
      context.projection.event('session.started', { resume: context.session.resumeCursor });
      // Segno's thread replays only the person's messages and what Segno said with reply or say,
      // as in importedMessages; any other conversation replays all of it.
      const companion = await this.companionSession(context.sessionId, { waitForMark: false });
      if (snapshot.state.isStreaming && !companion) context.projection.begin();
      for (const item of saidEchoes(snapshot.messages, context.session.threadId).values()) void this.deliverSessionMessage(context, item);
      snapshot.messages.forEach((message, index) => {
        if (companion && message.role !== 'user') return;
        context.projection.message(message, !(snapshot.state.isStreaming && index === snapshot.messages.length - 1 && !message.stopReason));
      });
      for (const request of snapshot.pendingUi) context.projection.question(request);
      await this.drainStrandedQueue(context, snapshot.state);
      // A turn waiting on a background completion is still open while Pi idles.
      const waiting = Boolean(context.projection.awaiting);
      context.session.status = snapshot.state.isStreaming || waiting ? 'running' : 'ready';
      if (!snapshot.state.isStreaming && !waiting && context.projection.turnId) {
        context.projection.interrupted = true;
        context.projection.settle();
      }
      // 모델을 먼저 적는다. configureUsage 는 session.model 로 창 크기를 찾는데,
      // 대입이 뒤에 있으면 새 대화(assistant 메시지가 아직 없는 세션)에서는 식별자가
      // 없어 replaceWindow 가 창을 지운다. 그 다음 selectModel 은 고른 모델이
      // 세션 모델과 같으면 통째로 건너뛰므로 — T3 기본 선택과 pi 기본 모델이 같은
      // 흔한 경우다 — 창은 그 세션 내내 비어 있고 미터에 퍼센트가 안 뜬다.
      if (snapshot.state.model) context.session.model = `${snapshot.state.model.provider}/${snapshot.state.model.id}`;
      await this.configureUsage(context, snapshot.state, snapshot.messages);
      this.replayUsage(context, snapshot.messages);
      await this.refreshCache(context);
      this.stateEvent(context);
      loading = false;
      for (const state of buffered) if (state.sequence > snapshot.sequence) this.applyState(context, state);
      return snapshot;
    })().finally(() => { context.syncing = undefined; });
    return context.syncing;
  }
  stateEvent(context) {
    context.session.updatedAt = new Date().toISOString();
    if (context.projection.turnId) context.session.activeTurnId = context.projection.turnId;
    else delete context.session.activeTurnId;
    context.projection.event('session.state.changed', { state: context.session.status === 'ready' ? 'ready'
      : context.session.status === 'connecting' ? 'starting' : context.session.status === 'closed' ? 'stopped' : context.session.status });
  }
  applyState(context, state) {
    if (context.stopped || state.runtimeId !== context.runtimeId) return;
    if (context.holding) { context.holding.push(state); return; }
    const records = state.events.filter((record) => record.sequence > context.sequence);
    if (records.length && records[0].sequence !== context.sequence + 1) {
      context.needsSync = true; return;
    }
    for (const record of records) {
      context.projection.project(record.event); context.sequence = record.sequence;
    }
    if (records.some((record) => this.cacheMoved(record.event))) void this.refreshCache(context);
    for (const request of state.pendingUi) context.projection.question(request);
    // Host status lags agent_settled (refresh is async). A settled projection
    // with no turn is ready; trusting host 'running' here made rewind/sendTurn
    // see a live turn and steer a fixture that never settles.
    const next = ['error', 'unloaded'].includes(state.status) ? 'error'
      : context.projection.turnId ? 'running' : 'ready';
    if (context.session.status !== next || context.session.activeTurnId !== context.projection.turnId) {
      context.session.status = next; this.stateEvent(context);
    }
  }
  // The bridge and external writers replace folds atomically. Watch the directory, never an inode.
  async refreshBindings() {
    const dir = this.sessionStateDir;
    const bindingName = name => name.endsWith('.json') && !name.startsWith('.') && path.basename(name) === name;
    const dirty = this.bindingDirty ??= new Set();
    if (!this.bindingWatch && !this.closed) {
      try {
        const watcher = watch(dir, { persistent: false }, (_event, name) => {
          if (!name || name === path.basename(dir) || dirty.size > 200) this.bindingSweep = 0;
          else if (bindingName(name)) dirty.add(name);
        });
        watcher.on('error', () => { watcher.close(); this.bindingWatch = undefined; this.bindingSweep = 0; });
        this.bindingWatch = watcher;
        this.bindingSweep = 0;
      } catch { /* Missing store or unsupported watch: poll asynchronously until it can be watched. */ }
    }
    let names = [...dirty];
    dirty.clear();
    if (!this.bindingWatch || !this.bindingSweep || Date.now() >= this.bindingSweep) {
      this.bindingSweep = Date.now() + 600_000;
      try { names = (await readdir(dir)).filter(bindingName); }
      catch (error) {
        this.bindingSweep = 0;
        if (error.code !== 'ENOENT') throw error;
        this.bindingWatch?.close(); this.bindingWatch = undefined;
        names = [];
      }
      const live = new Set(names);
      for (const name of this.backfillBindings.keys()) if (!live.has(name)) this.backfillBindings.delete(name);
    }
    if (!names.length) return;
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(names.length, perfProfile().ioConcurrency) }, async () => {
      while (!this.closed && cursor < names.length) {
        const name = names[cursor++];
        const file = path.join(dir, name);
        try {
          const { dev, ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true });
          const key = `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
          if (this.backfillBindings.get(name)?.key === key) continue;
          const threadId = decodeURIComponent(name.slice(0, -5));
          const sessionId = JSON.parse(await readFile(file, 'utf8'))?.sessionId;
          if (this.backfillBindings.get(name)?.sessionId !== sessionId) {
            this.backfilled?.delete(threadId);
            this.lostChecked?.delete(threadId);
          }
          this.backfillBindings.set(name, { key, threadId, sessionId });
        } catch (error) {
          this.backfillBindings.delete(name);
          if (error.code !== 'ENOENT') dirty.add(name);
        }
      }
    }));
  }
  /**
   * One backfill pass (backfill.mjs) over every thread this server streamed before (its saved
   * session state names the session) and has no stream on now. A thread is looked at the first pass
   * after this server starts and again whenever its session moved; with T3's log bound, the transcript
   * is read only when the thread had a gap in its stream.
   *
   * "Moved" is when the session file was last written (the engine's list row `touchedAt`, epoch
   * ms), else its last message (`modifiedAt`): a reply's tool result is a write but not a message.
   */
  backfillDetached() {
    if (this.closed || !this.sessionStateDir) return Promise.resolve();
    return (this.backfilling ??= (async () => {
      await this.refreshBindings();
      // Only the inventory opens the first connection for a brand-new home.
      if (!this.backfillBindings.size && !this.bindingDirty.size && !this.inventoryClient?.client.connected) return;
      const sessions = await this.directoryRows();
      const rows = new Map(sessions.map(row => [row.sessionId, row]));
      const threads = new Map();
      for (const [name, binding] of this.backfillBindings) threads.set(binding.threadId, binding.sessionId);
      // A companion's conversation the control tower made has a thread from the inventory and no stream until
      // the person writes to it, so no saved state names it: Segno's replies to a new conversation
      // reached nothing (2026-11-01). Its thread has the inventory's id (RubatoPiSessions.ts importedPiThreadId).
      for (const row of rows.values()) {
        const serverId = row?.serverId ?? this.descriptor?.serverId;
        if (row?.companion !== true || typeof row.sessionId !== 'string' || !serverId) continue;
        const threadId = `import:${this.instanceId}:${serverId}:${row.sessionId}`;
        if (!threads.has(threadId)) threads.set(threadId, row.sessionId);
      }
      for (const [threadId, sessionId] of threads) {
        if (this.closed) return;
        const row = typeof sessionId === 'string' ? rows.get(sessionId) : undefined;
        const moved = sessionMoved(row);
        if (!Number.isFinite(moved) || this.rpcFor(threadId)) continue;
        if (this.backfilled.has(threadId) && moved <= this.backfilled.get(threadId)) continue;
        // A thread is done for this session state only once it was really compared: before the T3
        // server binds its thread reader (the first passes after startup) nothing is.
        try {
          // A turn the engine is still running shows as a turn of its own (RubatoPiInventory.ts).
          const openTurn = ['running', 'starting', 'waiting'].includes(row?.status);
          if (await this.backfillThread(threadId, sessionId, { openTurn })) {
            this.backfilled.set(threadId, moved);
            if (!openTurn) this.settledThrough.set(threadId, { sessionId, moved });
            if (this.companionRooms?.has(threadId)) this.saveCompanionCompared(threadId, moved);
          }
        }
        catch (error) { t3BridgeLog('backfill failed', `${threadId} ${String(error?.message ?? error)}`); }
      }
      await this.settleLost(rows, threads);
    })().finally(() => { this.backfilling = undefined; }));
  }
  /**
   * A thread whose session the engine has at rest (idle or stored) for LOST_RUN_QUIET_MS while T3 still
   * shows a run of it going, begun before the session last moved: T3 lost that turn's end. On
   * 2026-11-20 the disk fell to 117 MB, the engine's disk guard cut two leads' model requests, and three
   * demo-site leads stopped reaching their threads while the engine finished them; the phone showed
   * them working for hours. The thread first gets every message it lacks, wherever T3 thinks it had a
   * stream, then the run closes (RubatoPiSessions settleLostRuns). Only repair detached threads:
   * an attached adapter owns the turn even when the engine is idle waiting on a background wake.
   * Companion conversations are left alone. Each detached session state is checked once.
   */
  async settleLost(rows, threads) {
    if (!this.settleLostRuns) return;
    for (const [threadId, sessionId] of threads) {
      if (this.closed) return;
      const row = typeof sessionId === 'string' ? rows.get(sessionId) : undefined;
      if (!row || row.companion === true || this.rpcFor(threadId)) continue;
      if (row.status !== 'idle' && row.status !== 'stored') continue;
      const moved = sessionMoved(row);
      if (!Number.isFinite(moved) || Date.now() - moved < LOST_RUN_QUIET_MS || this.lostChecked.get(threadId) === moved) continue;
      try {
        const lost = await this.settleLostRuns(threadId, moved, { write: false });
        if (this.closed || this.rpcFor(threadId)) continue;
        if (lost > 0) {
          await this.backfillThread(threadId, sessionId, { everyHole: true });
          if (this.closed || this.rpcFor(threadId)) continue;
          const closed = await this.settleLostRuns(threadId, moved, { write: true });
          if (closed) t3BridgeLog('settled lost runs', `${threadId} ${closed}`);
        }
        this.lostChecked.set(threadId, moved);
      } catch (error) { t3BridgeLog('settle lost runs failed', `${threadId} ${String(error?.message ?? error)}`); }
    }
  }
  /**
   * Writes into `threadId` what its session holds from the times the thread had no stream. True once
   * the thread was compared with its session; false while the T3 server has not bound its reader.
   * `everyHole`: every message the thread lacks counts, wherever T3's log says it had a stream — a
   * run the engine finished on its own before the turn showing it opened (rpc-connection.mjs).
   */
  async backfillThread(threadId, sessionId, { everyHole = false, openTurn = false } = {}) {
    // T3's record of when the thread had no stream; without one (an older T3 server) every hole counts.
    const thread = await this.projectedThread(threadId);
    if (!thread) return false;
    const gaps = this.streamGaps && !everyHole ? await this.streamGaps(threadId) : undefined;
    const companion = await this.companionSession(sessionId, { waitForMark: false });
    if (companion) {
      (this.companionRooms ??= new Set()).add(threadId);
      this.push?.companionRoom(threadId, this.companionIdOf(sessionId) ?? 'segno');
    }
    if (!companion && Array.isArray(gaps) && !gaps.length) return true;
    const settled = this.settledThrough.get(threadId);
    const anchor = !companion && gapAnchor(thread.messages, gaps, settled?.sessionId === sessionId ? settled.moved : undefined);
    let saved = companion ? await this.companionTranscript(threadId, sessionId, thread.messages)
      : await this.transcript(sessionId, anchor ? { since: anchor.at - COMPANION_WINDOW_MS } : undefined);
    const project = snapshot => this.importedMessages(sessionId, snapshot.messages ?? [], threadId, { companion });
    let items = project(saved);
    // A rewind or changed projection can remove the expected anchor. Never
    // acknowledge that gap as repaired on the strength of a partial read.
    if (anchor && Number.isFinite(saved.since) && !containsAnchor(items, anchor)) {
      saved = await this.transcript(sessionId);
      items = project(saved);
    }
    const missing = missingItems(items, shownSince(thread.messages, saved.since),
      companion ? { chatLog: true } : { ...(Array.isArray(gaps) ? { gaps } : {}), openTurn });
    // A turn the thread does not show gets a run of its own from its first message (or the turn
    // running in the thread), and the rest of it follows into that run (appendSessionMessage answers it).
    const turnRuns = new Map();
    for (const { item, runId, turn } of missing) {
      if (this.closed) return false;
      // Restoring old chat history must not create fresh completion notifications.
      const historical = companion && Date.parse(item.createdAt) < Date.now() - 60_000;
      if (turn !== undefined) {
        const run = turnRuns.get(turn);
        const placed = await this.appendSessionMessage(threadId, backfillItem(run ? item : { ...item, ownRun: true }, threadId, run ?? null));
        if (!run && typeof placed === 'string') turnRuns.set(turn, placed);
        continue;
      }
      await this.appendSessionMessage(threadId, backfillItem(historical ? { ...item, ownRun: false } : item, threadId, runId));
      // What a companion said while its room had no stream is news on the phone too, if it is fresh.
      if (companion && !historical && this.push && item.context?.records?.some((record) => record.kind === SAID_KIND)) {
        void Promise.resolve(this.push.companionSaid({ id: item.id, threadId, companionId: this.companionIdOf(sessionId) ?? undefined,
          text: item.text, ...(item.context?.records?.[0]?.payload?.urgency && { urgency: item.context.records[0].payload.urgency }), at: Date.parse(item.createdAt) })).catch(this.onError);
      }
    }
    if (missing.length) t3BridgeLog('backfilled', `${threadId} ${missing.length}`);
    return true;
  }
  /**
   * A companion's conversation for its backfill (backfill.mjs companionSince). The first pass after
   * this server starts reads it from where the last run of the app compared it (companionCompared),
   * so a hole from any time since is restored. A room never compared before is read whole; one too
   * large to come whole is read from the room's newest bubble on, then and from then on.
   */
  async companionTranscript(threadId, sessionId, threadMessages) {
    this.wholeTooLarge ??= new Set();
    const compared = this.backfilled.get(threadId);
    const saved = Number.isFinite(compared) ? undefined : this.companionCompared.get(threadId);
    if (Number.isFinite(saved)) return this.transcript(sessionId, { since: companionSince([], saved) });
    if (!Number.isFinite(compared) && !this.wholeTooLarge.has(sessionId)) {
      try { return await this.transcript(sessionId, { maxBytes: COMPANION_WHOLE_MAX_BYTES }); }
      catch (error) {
        // The engine sends PayloadTooLargeError's message, not its class, across the socket.
        // On other errors leave the pass unfinished so the next poll retries the full history.
        if (!/^Reply of \d+ bytes exceeds the \d+-byte frame budget$/.test(error?.message)) throw error;
        const since = companionSince(threadMessages);
        if (since === undefined) throw error;
        this.wholeTooLarge.add(sessionId);
        t3BridgeLog('companion conversation not read whole', `${sessionId} ${String(error?.message ?? error)}`);
      }
    }
    const since = companionSince(threadMessages, compared);
    return this.transcript(sessionId, since === undefined ? undefined : { since });
  }
  companionComparedFile() {
    return this.sessionStateDir ? path.join(this.sessionStateDir, '.companion-compared.json') : null;
  }
  readCompanionCompared() {
    const file = this.companionComparedFile();
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      return new Map(Object.entries(saved ?? {}).filter(([, at]) => Number.isFinite(at)));
    } catch { return new Map(); }
  }
  saveCompanionCompared(threadId, moved) {
    if (this.closed || this.companionCompared.get(threadId) === moved) return;
    this.companionCompared.set(threadId, moved);
    const file = this.companionComparedFile();
    if (!file) return;
    // One write at a time, each of the whole map as it is then; they share the temporary name.
    const write = (this.comparedWrite ?? Promise.resolve()).then(async () => {
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(Object.fromEntries(this.companionCompared)));
      await rename(temporary, file);
    }).catch(this.onError);
    this.comparedWrite = write;
    void this.trackWrite(write);
  }
  recover() {
    if (this.closed) return Promise.resolve();
    if (this.recovering) return this.recovering;
    const recovery = (async () => {
      await Promise.all([...this.sessions.values()].map((context) => {
        if (this.closed || context.stopped || context.syncing) return;
        const operation = context.queue.then(() => this.restoreSession(context));
        context.queue = operation.catch(() => {});
        return operation;
      }));
    })();
    this.recovering = recovery;
    const clear = () => { if (this.recovering === recovery) this.recovering = undefined; };
    recovery.then(clear, clear);
    return recovery;
  }
  // Reattach on the session queue so recover cannot detach while sendTurn is
  // mid-RPC. That race was "No session is attached" on a live astra turn.
  async restoreSession(context) {
    if (this.closed || context.stopped) return;
    try {
      if (context.client.client && (!context.client.client.connected || !context.client.client.attachment)) {
        const descriptor = await readDescriptor(this.descriptorPath);
        if (descriptor.serverId !== context.session.resumeCursor.serverId) throw new Error('Pi server identity changed; refusing automatic redirection');
        this.descriptor = descriptor;
        if (context.client.socketPath !== descriptor.socketPath) {
          await context.client.abandon();
          context.client = await new SessionClient({ ...descriptor, onError: this.onError }).connect();
          await context.client.attach(context.sessionId);
        } else if (context.client.client.connected) {
          await context.client.attach(context.sessionId);
        } else {
          await context.client.reconnect(context.sessionId);
        }
        await this.synchronize(context);
      } else if (context.needsSync) { context.needsSync = false; await this.synchronize(context); }
    } catch (error) {
      if (context.session.status !== 'error') { context.session.status = 'error'; this.stateEvent(context); }
      this.onError(error);
    }
  }
  require(threadId) {
    const context = this.sessions.get(threadId);
    if (!context || context.stopped) throw new Error(`No Pi attachment for ${threadId}`);
    return context;
  }
  // Nothing of the user's should sit in Pi's queue. A queued message waits in
  // T3, where it stays visible, editable and cancellable, and the row's Send
  // now arrow promotes it to a steer. An abort can still strand a steer Pi had
  // not read yet; drain it and write the text into the thread instead of
  // letting it surface inside an unrelated turn later.
  async drainStrandedQueue(context, state) {
    if (!staleQueue(state)) return;
    const cleared = await context.client.command({ type: 'clear_queue' });
    const messages = queuedMessagesInOrder(state, cleared);
    if (!messages.length) return;
    context.projection.event('runtime.warning', { message:
      `${messages.length} message${messages.length === 1 ? '' : 's'} never reached the model before the turn stopped:\n${
        messages.map((text, index) => `${index + 1}. ${text}`).join('\n')}` });
  }
  async selectModel(context, selection) {
    if (selection.model === 'rubato:select-model') {
      if (context.session.model) return;
      throw new Error('Select a real model from the provider list before sending a prompt');
    }
    const split = selection.model.indexOf('/');
    if (split < 1) throw new Error('Pi model must be provider/modelId');
    const provider = selection.model.slice(0, split); const modelId = selection.model.slice(split + 1);
    if (selection.model !== context.session.model) {
      if (context.session.status === 'running') throw new Error('Wait for this turn to settle before changing its model');
      const applied = await context.client.command({ type: 'set_model', provider, modelId });
      context.session.model = selection.model;
      context.usageModel = selection.model;
      // Pi reloads the new model's remembered tier on model_select.
      context.fastMode = undefined;
      context.projection.configureUsage({ maxTokens: displayContextWindow(applied) ?? applied?.contextWindow });
    }
    const { thinking, tier } = applySelectionOptions(piSelectionOptions(selection.model, selection.options));
    if (thinking !== undefined && thinking !== context.thinkingLevel) {
      const { levels } = await context.client.command({ type: 'get_available_thinking_levels' });
      if (!levels.includes(thinking)) throw new Error('Thinking level is not supported by this model');
      await context.client.command({ type: 'set_thinking_level', level: thinking });
      context.thinkingLevel = thinking;
    }
    if (tier !== undefined) await this.applyServiceTier(context, tier);
    context.projection.event('session.configured', { config: { model: context.session.model } });
  }
  /**
   * T3 sends the speed picker on every turn (an untouched Fast toggle as an explicit false), so
   * the picker is the answer. Pi remembers the tier per model across sessions, which T3 cannot
   * paint: comparing against a guess let a remembered Opus fast keep sending `speed: fast` under
   * an Off toggle. `serviceTierPrompts` compares against what Pi will send.
   */
  async applyServiceTier(context, tier) {
    let engine;
    try { engine = await context.client.command({ type: 'get_service_tier' }); }
    catch (error) { t3BridgeLog('service tier unreadable', String(error?.message ?? error)); }
    for (const message of serviceTierPrompts(engine, tier, context.fastMode)) {
      await context.client.command({ type: 'prompt', message });
    }
    context.fastMode = tier === 'priority';
  }
  sendTurn(input) {
    const context = this.require(input.threadId);
    let rewind;
    const operation = context.queue.then(async () => {
      if (context.stopped) throw new Error('Attachment closed before send');
      await this.restoreSession(context);
      // A message sent during a stop belongs to the next turn. Steered into the run
      // being aborted, Pi never reads it and the drain below hands it back as a warning.
      if (context.interrupting) await context.interrupting.catch(() => {});
      if (input.continuation === true) {
        const state = await context.client.command({ type: 'get_state' });
        if (!state.isStreaming) {
          // Engine restart cuts the turn. T3 still asks to continue; leaving
          // the projection open shows thinking with no stream behind it.
          if (context.projection.turnId) {
            context.projection.interrupted = true;
            context.projection.settle();
          }
          context.session.status = 'ready';
          this.stateEvent(context);
          throw new Error('Pi has no running turn to reattach; send a new message explicitly');
        }
        const turnId = context.projection.begin();
        return { threadId: input.threadId, turnId, resumeCursor: context.session.resumeCursor };
      }
      // Send only needs live state. A full snapshot serializes the transcript
      // (astra thinking/notes) and was aborting at 30s on every follow-up.
      const beforeSend = await context.client.command({ type: 'get_state' });
      await this.drainStrandedQueue(context, beforeSend);
      const images = await imagesFromAttachments(input.attachments);
      if (!input.input?.trim() && images.length === 0) throw new Error('A non-empty prompt is required');
      if (input.interactionMode === 'plan') throw new Error('T3 plan mode is not mapped to Rubato policy');
      if (input.modelSelection) await this.selectModel(context, input.modelSelection);
      const message = rewriteSkillMentions(input.input ?? '', this.skillNames);
      const control = controlCommandFor(message);
      // Pi's own state decides, not ours: a settle for an earlier run can arrive after
      // a wake has started the next one, and trusting the stale 'ready' sent a prompt
      // Pi rejects as already processing.
      // A turn held open on a background wait has no run to steer: Pi idles, so it is a prompt.
      const running = beforeSend?.isStreaming === true
        || (context.session.status === 'running' && !context.projection.awaiting);
      if (control && running) throw new Error(`Interrupt the current turn before /${control.name}`);
      if (control?.name === 'rewind') await this.checkRewindable(input.threadId, control.rpc.turns);
      const turnId = context.projection.begin();
      context.session.status = 'running'; this.stateEvent(context);
      try {
        if (control) {
          context.projection.sawCompaction = false;
          if (control.name === 'rewind') {
            // Nothing for Pi yet: T3 reverts once this turn has settled (below).
            rewind = { afterTurn: turnId, turns: control.rpc.turns };
          } else if (control.name === 'compact' && await this.compactCommandAvailable(context)) {
            // 정리 방식은 확장이 모드를 보고 고른다. 완료는 실제 컷이 만드는
            // compaction_end 가 알리므로 여기서 'compacted' 를 지어내지 않는다.
            await context.client.command({ type: 'prompt', message: slashText(control) });
            await this.requireCutStarted(context);
          } else {
            await context.client.command(control.rpc);
            this.reportControl(context, control);
          }
        } else {
          // 대기열은 T3 가 쥔다: 큐에 든 말은 턴이 끝나야 나오는 팔로업이고,
          // 그 행의 Send now 화살표가 승격이다. 그러니 턴이 도는 중에 여기까지
          // 온 말은 승격된 말뿐이라 지금 턴에 끼어드는 steer 로 보낸다. 예전처럼
          // Pi 의 follow_up 큐에 맡기면 T3 가 못 보는 두 번째 대기열이 생기고,
          // 턴을 멈췄을 때 거기 남은 말을 되돌려줄 자리가 없었다.
          const sent = await context.client.command({
            type: running ? 'steer' : 'prompt',
            message,
            ...(images.length ? { images } : {}),
          });
          if (!running && sent?.disposition === 'handled') await this.settleHandledCommand(context, turnId);
        }
      }
      catch (error) {
        if (!running) { context.projection.failed = true; context.projection.settle(); context.session.status = 'ready'; this.stateEvent(context); }
        throw error;
      }
      if (control) { context.projection.settle(); context.session.status = 'ready'; this.stateEvent(context); }
      return { threadId: input.threadId, turnId, resumeCursor: context.session.resumeCursor };
    });
    context.queue = operation.catch(() => {});
    // Outside the queue: T3's revert comes back as rollbackThread, which queues behind this.
    void operation.then(() => rewind && this.rewindConversation(input.threadId, rewind)).catch((error) => this.onError?.(error));
    return operation;
  }
  /**
   * /rewind is refused up front when T3 shows fewer turns than it asks for; the count is
   * every turn T3 has a row or a checkpoint for. A refusal reaches the app as the send's error.
   */
  async checkRewindable(threadId, turns) {
    const thread = await this.projectedThread(threadId);
    const known = new Set([...(thread?.checkpoints ?? []).map((checkpoint) => checkpoint.turnId),
      ...(thread?.messages ?? []).map((message) => message.turnId).filter((turnId) => turnId != null)]);
    if (turns > known.size)
      throw new Error(known.size === 0 ? 'There is nothing to rewind yet' : `This conversation has only ${known.size} turn${known.size === 1 ? '' : 's'} to rewind`);
  }
  reportControl(context, control) {
    if (control.name === 'name') context.projection.event('thread.metadata.updated', { name: control.args });
    if (control.name === 'compact' && !context.projection.sawCompaction)
      context.projection.event('thread.state.changed', { state: 'compacted' });
  }
  /**
   * 노트 모드의 수동 정리는 요약이 아니라 새 문맥 창이다. 그 컷은 session_before_compact
   * 훅 안에서 돌릴 수 없어서(엔진이 그 구간에 applyCompaction 을 거부한다) 확장의
   * compact 명령으로 보낸다. 명령이 없는 런타임 — 확장을 안 싣는 빌드 — 에서는 예전
   * compact RPC 로 떨어진다. 명령 목록은 부착 동안 고정이라 한 번만 묻는다.
   */
  async compactCommandAvailable(context) {
    if (context.compactCommand !== undefined) return context.compactCommand;
    try {
      const { commands } = await context.client.command({ type: 'get_commands' });
      context.compactCommand = (commands ?? [])
        .some((command) => command?.name === 'compact' && command.source === 'extension');
    } catch { context.compactCommand = false; }
    return context.compactCommand;
  }
  /**
   * 노트 모드의 컷은 즉시 끝나거나(노트가 신선할 때), 체크포인트 전용 턴이 노트를
   * 저장한 뒤에 끝난다. 둘 다 아니면 컷이 시작되지 않은 것이므로 T3 가 완료 이벤트를
   * 10분 기다리다 세션을 타임아웃으로 잠그게 두지 않고 여기서 끊는다.
   */
  /**
   * Pi answers `handled` when an extension command (`/new-context`, `/audit`) or an input
   * handler took the prompt. Such a command runs no model unless it starts one itself
   * (a checkpoint turn does, through sendMessage), so no agent_settled ever closes the turn
   * the bridge opened: T3 kept the thread "running" and a later message steered into
   * nothing (2026-10-12, /new-context). Give a self-started run a moment to appear, then
   * close the turn. A run that does appear closes it through agent_settled as usual.
   */
  async settleHandledCommand(context, turnId) {
    for (let attempt = 0; attempt < 8; attempt++) {
      if (context.projection.turnId !== turnId) return;
      const state = await context.client.command({ type: 'get_state' });
      if (state?.isStreaming === true || state?.isCompacting === true) return;
      await delay(250);
    }
    if (context.projection.turnId !== turnId) return;
    context.projection.settle();
    context.session.status = 'ready';
    this.stateEvent(context);
  }
  async requireCutStarted(context) {
    for (let attempt = 0; attempt < 8; attempt++) {
      if (context.projection.sawCompaction) return;
      const state = await context.client.command({ type: 'get_state' });
      if (state?.isStreaming === true || state?.isCompacting === true) return;
      await delay(250);
    }
    throw new Error('The new context window did not start. Check the conversation for a blocked working-notes save.');
  }
  compact(threadId, customInstructions) {
    const context = this.require(threadId);
    const operation = context.queue.then(async () => {
      if (context.stopped) throw new Error('Attachment closed before compact');
      if (context.session.status === 'running') throw new Error('Interrupt the current turn before compacting');
      context.projection.sawCompaction = false;
      if (await this.compactCommandAvailable(context)) {
        await context.client.command({
          type: 'prompt',
          message: `/compact${customInstructions ? ` ${customInstructions}` : ''}`,
        });
        await this.requireCutStarted(context);
        return;
      }
      await context.client.command({ type: 'compact', ...(customInstructions ? { customInstructions } : {}) });
      if (!context.projection.sawCompaction)
        context.projection.event('thread.state.changed', { state: 'compacted' });
    });
    context.queue = operation.catch(() => {});
    return operation;
  }
  async interruptTurn(threadId) {
    const context = this.require(threadId);
    const stopping = context.projection.turnId;
    context.projection.interrupted = true;
    const interrupting = (async () => {
      await context.client.command({ type: 'abort' });
      // Pi announces the settle before it answers the abort, so a wake can open the
      // next turn in between. Close only the turn this stop was aimed at.
      if (context.projection.turnId === stopping) context.projection.settle();
      if (!context.projection.turnId) context.session.status = 'ready';
      this.stateEvent(context);
      const state = await context.client.command({ type: 'get_state' });
      await this.drainStrandedQueue(context, state);
    })();
    context.interrupting = interrupting;
    try { await interrupting; }
    finally { if (context.interrupting === interrupting) context.interrupting = undefined; }
  }
  async respondToRequest(threadId, requestId, decision) {
    const context = this.require(threadId);
    const question = context.projection.questions.get(requestId);
    if (question?.method !== 'confirm') throw new Error('No pending confirmation with this ID');
    if (!['accept', 'decline', 'cancel'].includes(decision)) throw new Error('Only one-time approval is supported');
    await context.client.reply(decision === 'cancel' ? { id: requestId, cancelled: true } : { id: requestId, confirmed: decision === 'accept' });
    context.projection.questions.delete(requestId);
    context.projection.event('request.resolved', { requestType: 'mcp_elicitation_approval', decision }, { requestId });
  }
  async respondToUserInput(threadId, requestId, answers) {
    const context = this.require(threadId);
    if (!context.projection.questions.has(requestId)) throw new Error('No pending question with this ID');
    let value = answers[requestId];
    if (Array.isArray(value) && value.length === 1) value = value[0];
    if (value && typeof value === 'object' && Array.isArray(value.answers) && value.answers.length === 1) value = value.answers[0];
    if (typeof value !== 'string') throw new Error('This Pi question expects exactly one text answer');
    await context.client.reply({ id: requestId, value });
    context.projection.questions.delete(requestId);
    context.projection.event('user-input.resolved', { answers }, { requestId });
  }
  listSessions() { return [...this.sessions.values()].map((context) => copy(context.session)); }
  hasSession(threadId) { return this.sessions.has(threadId); }
  ownsSession(sessionId) {
    return this.claimed.has(sessionId) || [...this.sessions.values()].some((context) => context.sessionId === sessionId);
  }
  async readThread(threadId) {
    const context = this.require(threadId); const snapshot = await context.client.snapshot();
    return { threadId, turns: [{ id: context.projection.turnId ?? `pi-history:${context.sessionId}`, items: snapshot.messages }] };
  }
  // T3 drops N completed turns from the end. Pi rewinds in place: the leaf moves
  // back inside the same session tree, so the session id, its running children and
  // teams, and the abandoned branch all stay. (A fork would replace the session and
  // suspend its children under an id nothing resumes.) Where to land is named by
  // what T3 keeps (`rewindPlan`).
  //
  // A `step` rewind lands inside a turn instead, after a finished tool step
  // (`stepRewindPlan`), and may keep every turn (numTurns 0).
  rollbackThread(threadId, numTurns, step) {
    const context = this.require(threadId);
    const atStep = step !== undefined && step !== null;
    const operation = context.queue.then(async () => {
      if (context.stopped) throw new Error('Attachment closed before rewind');
      const least = atStep ? 0 : 1;
      if (!Number.isInteger(numTurns) || numTurns < least) throw new Error(`numTurns must be an integer >= ${least}`);
      if (context.syncing) await context.syncing;
      if (context.session.status === 'running') throw new Error('Interrupt the current turn before rewinding');
      let thread;
      try { thread = await this.projectedThread(threadId); }
      catch (error) { throw new Error(`Rubato could not read this thread's turns to rewind it: ${error instanceof Error ? error.message : error}`); }
      const plan = atStep ? stepRewindPlan(thread, numTurns, step) : rewindPlan(thread, numTurns);
      // T3 applies the revert after this returns, and it drops every turn past its
      // checkpoint, including one a child's completion opens on the new branch in the
      // meantime. So Pi's events wait until T3 has applied it (releaseAfterRevert).
      this.hold(context);
      let snapshot;
      try {
        const result = await context.client.command(atStep
          ? { type: 'rewind', step: plan.step }
          : { type: 'rewind', keep: plan.keep, skip: plan.skip });
        if (result?.cancelled) throw new Error('Rubato declined the rewind; see its notice in the conversation');
        snapshot = await context.client.snapshot();
        await this.afterRewind(context, snapshot);
      } catch (error) {
        this.release(context);
        throw error;
      }
      void this.releaseAfterRevert(context, threadId, plan);
      return { threadId, turns: [{ id: context.projection.turnId ?? `pi-history:${context.sessionId}`, items: snapshot.messages }] };
    });
    context.queue = operation.catch(() => {});
    return operation;
  }
  // Same session and runtime: the live subscription keeps running, and so does
  // whatever it tracks (a turn a child's completion just woke, children, teams).
  // Only what the rewind changed is re-read: the context window and the cache.
  async afterRewind(context, snapshot) {
    const sessionId = snapshot.state?.sessionId ?? snapshot.sessionId;
    if (sessionId !== context.sessionId) throw new Error('Rewind moved this conversation to another session');
    context.session.updatedAt = new Date().toISOString();
    await this.configureUsage(context, snapshot.state, snapshot.messages);
    this.replayUsage(context, snapshot.messages);
    await this.refreshCache(context);
    this.stateEvent(context);
  }
  /**
   * Wait for T3 to apply the revert (its projection no longer holds the dropped rows),
   * then announce again the live tasks started in what it dropped, since T3 dropped their
   * rows too, and let Pi's held events through. A revert T3 never applies (it failed
   * after the rollback) stops holding after a while rather than for good.
   */
  async releaseAfterRevert(context, threadId, plan, { waitMs = 10_000, pollMs = 50 } = {}) {
    const until = Date.now() + waitMs;
    while (!context.stopped && Date.now() < until) {
      const thread = await this.projectedThread(threadId).catch(() => null);
      if (!revertPending(thread, plan)) break;
      await delay(pollMs);
    }
    if (!context.stopped) context.projection.reannounce(new Set(plan.dropped), plan.cut);
    this.release(context);
  }
  /**
   * Run again from where a step rewind left the conversation, adding no message. Pi
   * starts the run the way a wake does, so its turn opens on agent_start.
   */
  continueThread(threadId) {
    const context = this.require(threadId);
    const operation = context.queue.then(async () => {
      if (context.stopped) throw new Error('Attachment closed before continuing');
      if (context.syncing) await context.syncing;
      if (context.session.status === 'running') throw new Error('Wait for the current turn to finish before continuing');
      await context.client.command({ type: 'continue' });
    });
    context.queue = operation.catch(() => {});
    return operation;
  }
  hold(context) {
    context.holds = (context.holds ?? 0) + 1;
    context.holding ??= [];
  }
  release(context) {
    context.holds = Math.max(0, (context.holds ?? 1) - 1);
    if (context.holds > 0) return;
    const held = context.holding;
    context.holding = undefined;
    for (const state of held ?? []) this.applyState(context, state);
  }
  /**
   * The context ring shows the cache: its lifetime, hit rate and the warmer. They move
   * with every model reply (a woken cold session is warm again after its first one, long
   * before a tool-running turn settles), when a turn settles and when the warmer
   * refreshes, so those events re-read them. The engine writes a reply to the session
   * before it hears the next command, so the re-read already counts it.
   * An engine without `get_cache_warming` leaves the ring as it was.
   */
  async refreshCache(context) {
    let value;
    try { value = await readSessionCache(context.client, context.sessionId); }
    catch { return; }
    if (context.stopped) return;
    context.projection.configureCache(value);
    this.rememberWarmth(context.session.threadId, cacheFrom(value));
  }
  /**
   * The sidebar shows how long each thread's prompt cache stays warm, including threads
   * T3 has let go of, and what the warmer is doing for it. `expiresAt` already counts the
   * refreshes a scheduled warmer will still send, so the last snapshot per thread is
   * enough; the sidebar works out what is left.
   */
  rememberWarmth(threadId, cache) {
    if (!threadId || !cache) return;
    (this.warmth ??= new Map()).set(threadId, cache);
  }
  cachedThreads() {
    const threads = {};
    const now = Date.now();
    for (const [threadId, cache] of this.warmth ?? []) {
      if (cache.state !== 'warm' || !(cache.expiresAt > now) || cache.warming?.supported === false) continue;
      const { mode, enabled, active, from, until } = cache.warming;
      const warmer = mode === 'off' || !enabled ? 'off'
        : until === undefined ? 'idle'
        : until <= now ? 'ended'
        : active ? 'on' : 'idle';
      threads[threadId] = {
        sessionId: cache.sessionId, expiresAt: cache.expiresAt, warmer,
        ...(from !== undefined ? { from } : {}),
        ...(until !== undefined ? { until } : {}),
      };
    }
    return threads;
  }
  cacheMoved(event) {
    return event?.type === 'agent_settled'
      || (event?.type === 'message_end' && event.message?.role === 'assistant')
      || (event?.type === 'entry_appended' && event.entry?.kind === 'cache_warm');
  }
  /**
   * The ring's control sets one session's warmer: on/off and hours from now. A thread T3 has let go of
   * after its idle half hour has no attachment here, so a short-lived one does the job
   * (the engine keeps a warming runtime loaded, and loads a stored one for the switch).
   */
  async setSessionCacheWarming(sessionId, { enabled, hours } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('sessionId is required');
    if (enabled === undefined && hours === undefined) throw new Error('enabled or hours is required');
    const command = { type: 'set_session_cache_warming', ...(enabled !== undefined ? { enabled } : {}),
      ...(hours !== undefined ? { hours } : {}) };
    const rpc = [...this.rpcConnections].find((connection) => connection.sessionId === sessionId && !connection.closed);
    const open = [...this.sessions.values()].find((context) => context.sessionId === sessionId && !context.stopped);
    const threadId = rpc?.threadId ?? open?.session.threadId
      ?? [...(this.warmth ?? [])].find(([, cache]) => cache.sessionId === sessionId)?.[0];
    const existing = threadId ? (this.warmth?.get(threadId) ?? this.knownState(threadId)?.cache) : undefined;
    let value;
    if (rpc) {
      value = await rpc.command(command);
    } else if (open) {
      value = await open.client.command(command);
    } else value = await this.withAttachment(sessionId, (client) => client.command(command));
    const merged = {
      ...value,
      ...(rpc?.companion && value?.companion === undefined ? { companion: true } : {}),
      sessionId,
      ...(existing?.autoCompact ? { autoCompact: existing.autoCompact } : {}),
    };
    const cache = cacheFrom(merged);
    if (rpc) rpc.fold?.setCache(cache);
    else if (open) open.projection.configureCache(merged);
    this.rememberWarmth(threadId, cache);
    return cache;
  }
  async setSessionAutoCompact(sessionId, { enabled } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('sessionId is required');
    if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
    const command = { type: 'set_session_auto_compact', enabled };
    const rpc = [...this.rpcConnections].find((connection) => connection.sessionId === sessionId && !connection.closed);
    const open = [...this.sessions.values()].find((context) => context.sessionId === sessionId && !context.stopped);
    const threadId = rpc?.threadId ?? open?.session.threadId
      ?? [...(this.warmth ?? [])].find(([, cache]) => cache.sessionId === sessionId)?.[0];
    let result;
    if (rpc) result = await rpc.command(command);
    else if (open) result = await open.client.command(command);
    else result = await this.withAttachment(sessionId, (client) => client.command(command));
    const autoCompact = {
      enabled: Boolean(result?.enabled ?? enabled),
      ...(typeof result?.supported === 'boolean' ? { supported: result.supported } : {}),
    };
    const existing = (threadId ? (this.warmth?.get(threadId) ?? this.knownState(threadId)?.cache) : undefined);
    if (existing) {
      const updated = { ...existing, autoCompact };
      const fold = rpc?.fold ?? this.knownState(threadId);
      if (fold?.sessionId === sessionId) fold.setCache(updated);
      if (open) open.projection.setCache(updated);
      if (threadId) this.rememberWarmth(threadId, updated);
    }
    return autoCompact;
  }
  rememberWindows(models) {
    this.modelWindows ??= new Map();
    for (const item of models ?? []) {
      const identity = item?.provider && item?.id ? `${item.provider}/${item.id}` : undefined;
      const window = windowFromModels(identity, [item]);
      if (identity && window) this.modelWindows.set(identity, window);
    }
  }
  async resolveUsageWindow(context, messages) {
    const identity = usageModelIdentity({
      usageModel: context.usageModel, sessionModel: context.session.model, messages,
    });
    if (!identity) return;
    if (this.modelWindows?.has(identity)) return this.modelWindows.get(identity);
    try { await this.catalogue(context.session.cwd); } catch { return; }
    return this.modelWindows?.get(identity);
  }
  async configureUsage(context, state, messages) {
    context.projection.configureUsage({
      maxTokens: await this.resolveUsageWindow(context, messages),
      replaceWindow: true,
      ...(typeof state?.autoCompactionEnabled === 'boolean' ? { compactsAutomatically: state.autoCompactionEnabled } : {}),
    });
  }
  replayUsage(context, messages) {
    for (let index = (messages?.length ?? 0) - 1; index >= 0; index--) {
      const message = messages[index];
      if (message?.role === 'compactionSummary') return;
      if (message?.role !== 'assistant') continue;
      context.projection.usage(message.usage, message);
      return;
    }
  }
  /** Whether this thread's session is attached, so its child agents can be stopped or messaged. */
  controlsAgents(threadId) {
    if (this.rpcFor(threadId)) return true;
    const context = this.sessions.get(threadId);
    return Boolean(context && !context.stopped);
  }
  agentParentSessionId(threadId) {
    return this.rpcFor(threadId)?.sessionId ?? this.sessions.get(threadId)?.sessionId;
  }
  /** Read from the directory we already follow; polling an agent must not attach a sleeping thread. */
  async agentThreadMetadata(threadId) {
    const rpc = this.rpcFor(threadId);
    const context = this.sessions.get(threadId);
    let sessionId = rpc?.sessionId ?? context?.sessionId ?? this.knownState(threadId)?.sessionId;
    if (!sessionId) {
      try { sessionId = (await this.boundSession?.(threadId))?.sessionId; } catch { return null; }
    }
    if (!sessionId) return null;
    const row = this.directorySessions?.find((item) => item.sessionId === sessionId);
    const creator = row?.companionSessionId;
    let companionThreadId;
    if (creator) {
      companionThreadId = [...this.sessionStates].find(([, fold]) => fold.sessionId === creator)?.[0];
      const serverId = row.serverId ?? this.descriptor?.serverId;
      if (!companionThreadId && serverId) companionThreadId = `import:${this.instanceId}:${serverId}:${creator}`;
    }
    return { ...row, sessionId, companionThreadId, cwd: rpc?.cwd ?? row?.cwd ?? context?.session?.cwd,
      model: context?.session?.model ?? row?.agyModel ?? row?.model };
  }
  taskControl(threadId, request) {
    return this.agentCommand(threadId, { ...request, type: 'task_control' });
  }
  /**
   * Stops (`stop`) or messages (`send`) one child agent of this thread's session, from the
   * Agents panel. The session's task extension answers, and only for its own children.
   * Not queued behind the thread's turns: a child is steered while its lead is busy.
   */
  async controlAgent(threadId, taskId, action, message) {
    const command = action === 'stop'
      ? { type: 'task_cancel', taskId, reason: 'Stopped by the user from the Agents panel' }
      : { type: 'task_send', taskId, message };
    return this.agentCommand(threadId, command);
  }
  async agentCommand(threadId, command) {
    const rpc = this.rpcFor(threadId);
    if (rpc) return rpc.command(command);
    const context = this.sessions.get(threadId);
    if (!context || context.stopped) throw Object.assign(new Error("This thread's Rubato session is not running."), { status: 409 });
    return context.client.command(command);
  }
  /**
   * The message one child agent of this thread's session is writing now, which its session file
   * gets only when the message ends (agents/service.mjs). Null between messages, for a thread
   * that is not attached, and for an engine that cannot tell.
   */
  async childWriting(threadId, taskId) {
    const context = this.sessions.get(threadId);
    const client = this.rpcFor(threadId) ?? (context && !context.stopped ? context.client : null);
    if (!client) return null;
    try {
      const answer = await client.command({ type: 'task_live_message', taskId });
      return answer?.message && typeof answer.message === 'object' ? answer.message : null;
    } catch { return null; }
  }
  /**
   * One-shot text generation for T3's thread titles, commit messages, PR descriptions, and
   * branch names (RubatoPiDriver.ts textGeneration). Runs the stock engine in print mode
   * with no session, tools, or extensions so it leaves no history and finishes quickly.
   * Walks Rubato's `titles.models` ladder first so ACP thread titles and other T3 text tasks
   * follow the user's configured ladder (and `language` for thread titles) instead of getting
   * stuck on T3's hidden single-model setting.
   */
  async generateText({ model, prompt, systemPrompt = 'Follow the user instructions and return only the requested output.', reasoning, operation, timeoutMs = 45_000 }) {
    const candidates = textGenerationCandidates({
      model,
      reasoning,
      ladder: (this.titleModels ?? loadTitleModels)(),
    });
    const isTitle = operation === 'generateThreadTitle';
    const language = isTitle ? (this.titleLanguage ?? loadLanguage)() : undefined;
    const effectiveSystemPrompt = language ? `${systemPrompt}\nWrite the title in ${language}.` : systemPrompt;
    let run = this.runTextPrint;
    if (!run) {
      run = async (request) => {
        if (isAgyModelId(request.model)) return runPrint({ env: process.env, ...request });
        this.printLaunch ??= stockEngineLaunch(REPO_ROOT, process.env).catch((error) => {
          this.printLaunch = undefined;
          throw error;
        });
        const launch = await this.printLaunch;
        return runPrint({ launch, env: process.env, ...request });
      };
    }
    const failures = [];
    for (const candidate of candidates) {
      try {
        const raw = await run({
          model: candidate.model,
          reasoning: candidate.reasoning,
          systemPrompt: effectiveSystemPrompt,
          prompt,
          timeoutMs,
        });
        if (isTitle) {
          // The driver decodes JSON after this call; retry unusable replies here while we still can.
          const reply = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
          if (typeof reply?.title !== 'string' || !reply.title.trim() || /^title$/i.test(reply.title.trim()) ||
              (reply.needsRefinement !== undefined && typeof reply.needsRefinement !== 'boolean')) {
            throw new Error('Invalid thread title');
          }
        }
        return raw;
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (isTitle) {
      const title = await requestGatewayTitle(threadTitleInput(prompt, language));
      if (title) return JSON.stringify({ title, needsRefinement: false });
    }
    if (candidates.length === 0) throw new Error('No text generation model configured');
    throw new Error(failures.join('; ') || 'No text generation model succeeded');
  }
  async stopSession(threadId) {
    await this.openings.get(threadId)?.catch(() => {});
    const context = this.sessions.get(threadId);
    if (!context) return;
    context.stopped = true; this.sessions.delete(threadId);
    context.projection.stopAwaiting();
    if (![...this.sessions.values()].some((open) => open.sessionId === context.sessionId)) this.claimed.delete(context.sessionId);
    await context.client.close();
    context.projection.event('session.exited', { exitKind: 'graceful', recoverable: true, reason: 'Presentation detached; Pi work is unchanged' });
  }
  async close() {
    if (this.closed) return;
    this.bindingWatch?.close();
    this.closed = true; clearInterval(this.retryTimer); clearInterval(this.backfillTimer); liveBridges.delete(this);
    this.forgetCompanionRuns();
    this.forgetThreadReplies();
    await this.recovering?.catch(() => {});
    await Promise.allSettled([...this.openings.values()]);
    await Promise.all([...this.sessions.keys()].map((threadId) => this.stopSession(threadId)));
    await Promise.all([...this.rpcConnections].map((connection) => connection.close()));
    await this.flushStates();
    await this.inventoryClient?.close();
  }
}
export const createBridge = (options) => {
  t3BridgeLog('createBridge', options?.descriptorPath);
  return new RubatoPiBridge({ push: pushService(), ...options });
};
/** The Rubato provider's running bridge in this server, if any (one per T3 server). */
export const liveBridge = () => [...liveBridges].find((item) => !item.closed);
/**
 * `/rubato/cache-warming` on the T3 server lands here (RubatoCacheWarming.ts imports this
 * module by the path the Rubato provider is wired to, so it is the same module instance
 * and sees the provider's bridge). GET lists the threads whose cache is still warm (the
 * sidebar's capsules), and with `?threadId=` also whether that thread's cache has run out
 * (`expired`, the hover card's line);
 * POST `{ sessionId, enabled?, hours? }` sets that session's warmer (`hours` from now).
 */
export async function handleCacheWarmingRequest(request) {
  const bridge = liveBridge();
  if (!bridge) return Response.json({ error: { code: 'unavailable', message: 'The Rubato provider is not running.' } }, { status: 503 });
  try {
    if (request.method === 'GET') {
      // `?threadId=` is one hover card asking whether that thread's cache has run out.
      const threadId = new URL(request.url).searchParams.get('threadId');
      const expired = threadId ? await bridge.cacheExpired(threadId) : undefined;
      return Response.json({ threads: bridge.cachedThreads(), ...(threadId ? { expired } : {}) });
    }
    const body = await request.json().catch(() => ({}));
    return Response.json({ cache: await bridge.setSessionCacheWarming(body?.sessionId, { enabled: body?.enabled, hours: body?.hours }) });
  } catch (error) {
    return Response.json({ error: { code: 'failed', message: String(error?.message ?? error) } }, { status: 500 });
  }
}

function piAgentSettingsPath() {
  return path.join(resolveAgentDir(process.env), 'settings.json');
}

async function readAutoCompactGlobalSettings() {
  try {
    const raw = JSON.parse(await readFile(piAgentSettingsPath(), 'utf8'));
    return normalizeAutoCompactSettings(raw?.compaction);
  } catch {
    return normalizeAutoCompactSettings({});
  }
}

async function writeAutoCompactGlobalSettings({ enabled, nudgePercent, preExpiryMinTokens }) {
  const file = piAgentSettingsPath();
  let existing = {};
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid settings file');
    existing = parsed;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const currentCompaction = existing.compaction && typeof existing.compaction === 'object' ? existing.compaction : {};
  const normalized = normalizeAutoCompactSettings({
    ...currentCompaction,
    ...(enabled !== undefined ? { autoCompactEnabled: enabled } : {}),
    ...(nudgePercent !== undefined ? { autoNudgePercent: nudgePercent } : {}),
    ...(preExpiryMinTokens !== undefined ? { preExpiryMinTokens } : {}),
  });
  const next = {
    ...existing,
    compaction: {
      ...currentCompaction,
      autoCompactEnabled: normalized.enabled,
      autoNudgePercent: normalized.nudgePercent,
      preExpiryMinTokens: normalized.preExpiryMinTokens,
    },
  };
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await rename(tmp, file);
  return normalized;
}

export async function handleAutoCompactRequest(request) {
  try {
    if (request.method === 'GET') {
      return Response.json({ settings: await readAutoCompactGlobalSettings() });
    }
    const body = await request.json().catch(() => ({}));
    if (body?.enabled !== undefined && typeof body.enabled !== 'boolean') {
      return Response.json({ error: { code: 'bad-request', message: 'enabled must be a boolean' } }, { status: 400 });
    }
    if (body?.sessionId !== undefined) {
      if (typeof body.sessionId !== 'string' || !body.sessionId.trim() || typeof body.enabled !== 'boolean') {
        return Response.json({ error: { code: 'bad-request', message: 'sessionId and enabled are required' } }, { status: 400 });
      }
      const bridge = liveBridge();
      if (!bridge) return Response.json({ error: { code: 'unavailable', message: 'The Rubato provider is not running.' } }, { status: 503 });
      const autoCompact = await bridge.setSessionAutoCompact(body.sessionId, { enabled: body.enabled });
      return Response.json({ autoCompact });
    }
    if (body?.enabled !== undefined || body?.nudgePercent !== undefined || body?.preExpiryMinTokens !== undefined) {
      const settings = await writeAutoCompactGlobalSettings({
        enabled: body.enabled,
        nudgePercent: body.nudgePercent,
        preExpiryMinTokens: body.preExpiryMinTokens,
      });
      return Response.json({ settings });
    }
    return Response.json({ error: { code: 'bad-request', message: 'sessionId or settings fields are required' } }, { status: 400 });
  } catch (error) {
    return Response.json({ error: { code: 'failed', message: String(error?.message ?? error) } }, { status: 500 });
  }
}
