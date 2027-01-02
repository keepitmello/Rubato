import { eligibleAgyInstances, agyBracketTag, agyAccountRawLabel, primaryAgyInstance, agyInstanceProfile, resolveAgyBinaryPath } from '../../../packages/model-core/src/agy-accounts.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, rmdir, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { accountHome } from '../../companion/home.mjs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isSupportedAgyModel, PRODUCT_MODEL_ORDER, productCatalogLabel } from '../../../packages/model-core/src/product-model-catalog.mjs';
import { AGY_CONTEXT_WINDOW, agyEffectiveContextWindow } from '../../rubato-pi/src/context-budget.mjs';
import { isCompanionWindowBoundary as isAgyWindowBoundary } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { assertRequestWireBytes, usesAcpHistory } from '../../rubato-pi/src/context-notes/request-budget.mjs';
import { CONTEXT_NOTES_TOOL_NAMES } from '../../rubato-pi/src/context-notes/tools.mjs';
import { createSpeedIndexStore, resolveSpeedIndexAgentDir } from '../../rubato-pi/src/speed-index-store.mjs';
import { agentHeader } from '../../t3-integration/overlay/apps/server/src/provider/agyPrompt.mjs';
import { resolvePlainNodeExecutable } from '../../t3-integration/agy-lead.mjs';
import { createAgySpeedTracker, defaultAgySpeedStateDir } from '../../t3-integration/src/agy-speed.mjs';
import { SCHEDULED_AGY_EFFORTS, defaultAgyThinkingLevel } from './scheduled-agy.mjs';
import { hasToolHook } from '../../pi-runtime/features/tool-policy/hooks.mjs';
import { isUnattendedEnv, REPORT_BROKEN_ENV_TOOL } from '../../pi-runtime/features/prompt-rules/broken-env.mjs';
import { COMPANION_APPS_TOOL } from '../../pi-runtime/features/companion-home/apps-tool.mjs';
import { computerUseSupportedOnPlatform } from '../../pi-runtime/features/media-tools/src/research/computer-use-config.mjs';

export const COMPANION_AGY_PROVIDER = 'rubato-companion-acp';
export const HYDROGEN = 'gemini-4-hydrogen-medium';
export const HELIUM = 'gemini-helium-high';
export const COMPANION_AGY_SESSION_ENTRY = 'rubato.companion-agy-session';
export const COMPANION_MODEL_ENTRY = 'rubato.companion-model';
/** Idle auto-sleep threshold for Antigravity ACP sessions (matches T3 RubatoAgyIdle.ts). */
export const DEFAULT_AGY_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
export const AGY_IDLE_TIMEOUT_ENV = 'RUBATO_AGY_IDLE_TIMEOUT_MS';
const CANCEL_GRACE_MS = 3_000;

/** Resolves the AGY ACP idle timeout in milliseconds, honoring `RUBATO_AGY_IDLE_TIMEOUT_MS`. */
export function resolveAgyIdleTimeoutMs(env = process.env) {
  const raw = env?.[AGY_IDLE_TIMEOUT_ENV];
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_AGY_IDLE_TIMEOUT_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_AGY_IDLE_TIMEOUT_MS;
  return Math.max(1, Math.floor(parsed));
}

/** Whether a Pi model descriptor or `"provider/id"` string runs on an engine-hosted AGY ACP route. */
export function isAgyModel(model) {
  if (!model) return false;
  if (typeof model === 'string') {
    const slash = model.indexOf('/');
    const provider = slash >= 0 ? model.slice(0, slash) : model;
    return provider === 'agy' || provider === 'rubato-agy-cli' || provider === 'rubato-agy-profile'
      || provider.startsWith(COMPANION_AGY_PROVIDER);
  }
  const provider = typeof model.provider === 'string' ? model.provider : '';
  const api = typeof model.api === 'string' ? model.api : '';
  return provider === 'agy' || provider === 'rubato-agy-cli' || provider === 'rubato-agy-profile'
    || provider.startsWith(COMPANION_AGY_PROVIDER)
    || usesAcpHistory(api);
}
/** Compaction marker written by `appendFreshCompanionWindow` on fresh-context model switches. */
export { FRESH_COMPANION_WINDOW_SOURCE } from '../../rubato-pi/src/context-notes/protocol.mjs';
export { isAgyWindowBoundary };
/** Shared across pi-server and built rubato-pi candidates for mid-turn context remaining estimates. */
export const IN_FLIGHT_CONTEXT_USAGE = Symbol.for('rubato.contextNotes.inFlightUsage');
/** Invoked by context-notes when new_context schedules a rollover inside an active ACP turn. */
export const ON_WINDOW_ROLLOVER_SCHEDULED = Symbol.for('rubato.contextNotes.onRolloverScheduled');
const AUDIO_CLIPS = Symbol.for('rubato.agy.audioClips');
const NATIVE_SKILL_READ = Symbol.for('rubato.agy.skillRead');
// Age is evidence for the silent token-expiry bug (#48319) only after an empty end_turn.
// It is not a lifetime limit: replacing a healthy worker injects a native restart notice.
const AGY_EMPTY_RETRY_MIN_AGE_MS = 55 * 60 * 1000;
const ACP_RESUME_CONTEXT = '[Rubato runtime] An Antigravity server restart notice concerns its own process. ' +
  'It does not establish that Rubato restarted or that its team members, subagents or background jobs stopped. ' +
  'If their status matters, check Rubato records (session_read for agents). Do not report or revive work based on that notice alone.';
const EMPTY_CATALOG_RETRY_MS = 500;
const IMAGE_TOKEN_ESTIMATE = 1600;
const AGY_THINKING_LEVEL_MAP = Object.freeze({ low: 'low', medium: 'medium', high: 'high' });
const AGY_XHIGH_THINKING_LEVEL_MAP = Object.freeze({ low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' });
const AGY_XHIGH_MODELS = new Set(['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen']);
const ORDINARY_EFFORT_ORDER = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const CONTEXT_NOTES_REMINDER_TAG = /^<(context_notes_nudge|context_window_reminder|context_request_bytes_reminder)>[\s\S]*<\/\1>$/;
const CONTEXT_NOTES_BOOTSTRAP_PREFIX = '<rubato_context_window_v1>\n';
const CONTEXT_NOTES_BOOTSTRAP_END = '\n</rubato_context_window_v1>';

function singleTextContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' && typeof content[0].text === 'string') {
    return content[0].text;
  }
  return null;
}

/**
 * Matches synthetic context-notes nudge/reminder messages injected by
 * `rubato-pi/src/context-notes/reminder.mjs` (`reminderMessage`: `role: "user"`, `timestamp: 0`).
 * Real user messages carry non-zero timestamps (or undefined in unit fixtures) and are never matched.
 */
export function isContextNotesReminderMessage(message) {
  if (message?.role !== 'user' || message.timestamp !== 0) return false;
  const text = singleTextContent(message.content);
  return text !== null && CONTEXT_NOTES_REMINDER_TAG.test(text.trim());
}

function isContextNotesBootstrapMessage(message) {
  if (message?.role !== 'user') return false;
  const text = singleTextContent(message.content);
  if (text === null || !text.startsWith(CONTEXT_NOTES_BOOTSTRAP_PREFIX)) return false;
  const end = text.indexOf(CONTEXT_NOTES_BOOTSTRAP_END);
  if (end < 0) return false;
  const rest = text.slice(end + CONTEXT_NOTES_BOOTSTRAP_END.length);
  // Legacy combined carrier compatibility for pre-user.md transcripts.
  if (rest && !(rest.startsWith('\n<rubato_restoration_v1>\n') && rest.endsWith('\n</rubato_restoration_v1>'))) return false;
  try {
    const parsed = JSON.parse(text.slice(CONTEXT_NOTES_BOOTSTRAP_PREFIX.length, end));
    return typeof parsed?.windowId === 'string' && typeof parsed?.firstWindowId === 'string';
  } catch {
    return false;
  }
}

function neutralizeMidWindowRolloverCarrier(block) {
  const text = block?.text;
  if (typeof text !== 'string' || !text.startsWith(CONTEXT_NOTES_BOOTSTRAP_PREFIX)) return block;
  const end = text.indexOf(CONTEXT_NOTES_BOOTSTRAP_END);
  if (end < 0) return block;
  try {
    const parsed = JSON.parse(text.slice(CONTEXT_NOTES_BOOTSTRAP_PREFIX.length, end));
    if (!parsed || typeof parsed !== 'object') return block;
    const isRolloverCarrier = Boolean(
      parsed.previousWindowId
      || (Number.isSafeInteger(parsed.number) && parsed.number > 0)
      || (typeof parsed.hint === 'string' && parsed.hint.startsWith('Fresh context window of an ongoing conversation')),
    );
    if (!isRolloverCarrier) return block;
    const updated = {
      ...parsed,
      hint: 'Ongoing context window resumed from the completed turn(s) above; do not treat this as a fresh window rollover. Use notes_read_file("handoff.md") or session_read if earlier context is missing.',
    };
    const rest = text.slice(end + CONTEXT_NOTES_BOOTSTRAP_END.length);
    return { ...block, text: `${CONTEXT_NOTES_BOOTSTRAP_PREFIX}${JSON.stringify(updated)}${CONTEXT_NOTES_BOOTSTRAP_END}${rest}` };
  } catch {
    return block;
  }
}

function isValidCompletedAssistantTurn(message) {
  if (message?.role !== 'assistant') return false;
  if (message.stopReason === 'error' || message.stopReason === 'aborted') return false;
  if (typeof message.content === 'string') return message.content.trim().length > 0;
  if (!Array.isArray(message.content)) return false;
  return message.content.some((part) => (part?.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0)
    || part?.type === 'toolCall');
}

function isRealUserMessage(message) {
  return message?.role === 'user' && !isContextNotesReminderMessage(message) && !isContextNotesBootstrapMessage(message);
}

function clampOrdinaryAgyEffort(requested, offeredValues) {
  if (!requested || offeredValues.includes(requested)) return requested;
  const idx = ORDINARY_EFFORT_ORDER.indexOf(requested);
  if (idx < 0) return requested;
  const down = ORDINARY_EFFORT_ORDER.slice(0, idx).reverse().find(level => offeredValues.includes(level));
  const up = ORDINARY_EFFORT_ORDER.slice(idx + 1).find(level => offeredValues.includes(level));
  return idx >= ORDINARY_EFFORT_ORDER.indexOf('high') ? (down ?? up ?? requested) : (up ?? down ?? requested);
}

// Deterministic alwaysLoad prefixes keep prompt cache stable across session/new and session/resume.
// All 7 context-notes tools stay directly loaded (never hidden behind tool_search).
const COMPANION_CORE_TOOLS = Object.freeze([
  'reply', 'present', 'tool_search', 'memory_search', 'memory_read', 'companion_search', 'read', 'edit', 'write', 'bash',
  'browser_agent',
  'session_create', 'session_send', 'session_list', 'session_search', 'session_read', 'session_stop',
  'companion_commit', 'companion_settings', COMPANION_APPS_TOOL, 'call_say', 'call_pass',
]);
const SESSION_CORE_TOOLS = Object.freeze([
  'tool_search', 'memory_search', 'memory_read', 'read', 'edit', 'write', 'apply_patch', 'bash', 'eval',
  'grep', 'find', 'ls', 'browser_agent', 'Agent', 'TaskOutput', 'team_create', 'todo',
  'session_list', 'session_search', 'session_read', COMPANION_APPS_TOOL,
]);

/**
 * Deterministic alwaysLoad tool prefix for AGY ACP companions and leads.
 * Keeps parity with native Pi and T3-launched AGY leads (`computer_use` on macOS/Windows,
 * `update_goal` when a goal is active, `report_broken_environment` on unattended/scheduled/goal leads)
 * while preserving CONTEXT_NOTES_TOOL_NAMES at the tail for cache stability.
 */
export function resolveAgyAlwaysLoad({
  isSession = false,
  nativeRead = false,
  scheduled = false,
  goalActive = false,
  contextTools,
  env = process.env,
  platform = process.platform,
} = {}) {
  const activeNames = new Set(
    Array.isArray(contextTools)
      ? contextTools.map(tool => (typeof tool === 'string' ? tool : tool?.name)).filter(Boolean)
      : [],
  );
  const base = isSession ? [...SESSION_CORE_TOOLS] : [...COMPANION_CORE_TOOLS];
  if (computerUseSupportedOnPlatform(platform) || activeNames.has('computer_use')) {
    const afterBrowser = base.indexOf('browser_agent');
    base.splice(afterBrowser >= 0 ? afterBrowser + 1 : base.length, 0, 'computer_use');
  }
  if (isSession) {
    const hasGoal = Boolean(goalActive || activeNames.has('update_goal'));
    if (hasGoal) base.push('update_goal');
    const unattended = Boolean(scheduled || hasGoal || isUnattendedEnv(env) || activeNames.has(REPORT_BROKEN_ENV_TOOL));
    if (unattended) base.push(REPORT_BROKEN_ENV_TOOL);
  }
  const mapped = nativeRead ? base.map(name => (name === 'read' ? 'media_plan' : name)) : base;
  return Object.freeze([...mapped, ...CONTEXT_NOTES_TOOL_NAMES]);
}

export const COMPANION_ALWAYS_LOAD = resolveAgyAlwaysLoad({ isSession: false, nativeRead: false });
export const SESSION_ALWAYS_LOAD = resolveAgyAlwaysLoad({ isSession: true, nativeRead: false });

const SHARED_APPDATA_ENTRIES = Object.freeze([
  'antigravity-oauth-token',
  'antigravity-oauth-token-unified',
  'antigravity-oauth-token-unified-session',
  'installation_id',
  'settings.json',
  'mcp',
  'plugin_data',
  'bin',
  'builtin',
]);
const AUTH_TOKEN_ENTRIES = new Set([
  'antigravity-oauth-token',
  'antigravity-oauth-token-unified',
  'antigravity-oauth-token-unified-session',
]);
const STALE_APPDATA_SLOT_MS = 14 * 24 * 60 * 60 * 1000;

export class EmptyAgyModelCatalogError extends Error {
  constructor(message = 'Antigravity returned an empty model catalog; check network connectivity and try again.') {
    super(message);
    this.name = 'EmptyAgyModelCatalogError';
    this.code = 'AGY_EMPTY_MODEL_CATALOG';
  }
}

export function isAgyAuthExpiryError(error) {
  const text = String(error?.message ?? error ?? '');
  return /\b401\b|\bUNAUTHENTICATED\b|invalid_grant|token[^\n]*expired|oauth2\.googleapis\.com\/token/i.test(text);
}

export function isAgyTransient404Error(error) {
  const text = String(error?.message ?? error ?? '');
  return /\b404\b|\bSTATUS_NOT_FOUND_ERROR\b|\bNOT_FOUND\b/i.test(text);
}

let sharedSpeedStore;
export function getDefaultSpeedStore(env = process.env) {
  if (env === process.env && sharedSpeedStore !== undefined) return sharedSpeedStore;
  if (env?.RUBATO_SPEED_INDEX === '0' || env?.NODE_TEST_CONTEXT || process.env.NODE_TEST_CONTEXT) {
    if (env === process.env) sharedSpeedStore = null;
    return null;
  }
  try {
    const store = createSpeedIndexStore({
      agentDir: resolveSpeedIndexAgentDir(env),
      autostartProbes: false,
      probesEnabled: false,
    });
    if (env === process.env) sharedSpeedStore = store;
    return store;
  } catch {
    if (env === process.env) sharedSpeedStore = null;
    return null;
  }
}

const AVAILABLE_COMMANDS_WAIT_MS = 50;
const UNREADY_SESSION_REOPEN_DELAYS_MS = Object.freeze([500, 1000]);

// agy acp 1.5.28 can return session/new before Mendel/customization loading finishes after a
// fetchConfig timeout, advertising only ["learn"] (no "plan") and rejecting session MCP servers.
export function isUnreadyAgyAvailableCommands(commands) {
  if (!Array.isArray(commands) || commands.length !== 1) return false;
  return commands[0]?.name === 'learn';
}

function abortableDelay(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error('Aborted')); return; }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function estimateValueIO(value) {
  if (value == null) return { bytes: 0, tokens: 0 };
  if (typeof value === 'string') {
    const bytes = Buffer.byteLength(value);
    return { bytes, tokens: Math.ceil(bytes / 3) };
  }
  if (Array.isArray(value)) {
    let bytes = 0;
    let tokens = 0;
    for (const item of value) {
      if (item?.type === 'image') {
        const imgBytes = typeof item.data === 'string' ? Buffer.byteLength(item.data) : 0;
        bytes += imgBytes;
        tokens += IMAGE_TOKEN_ESTIMATE;
      } else if (item?.type === 'text' && typeof item.text === 'string') {
        const b = Buffer.byteLength(item.text);
        bytes += b;
        tokens += Math.ceil(b / 3);
      } else {
        const part = estimateValueIO(item);
        bytes += part.bytes;
        tokens += part.tokens;
      }
    }
    return { bytes, tokens };
  }
  let encoded = '';
  try { encoded = JSON.stringify(value) ?? ''; } catch { encoded = String(value); }
  const bytes = Buffer.byteLength(encoded);
  return { bytes, tokens: Math.ceil(bytes / 3) };
}

function sanitizeSlotId(slotId) {
  const raw = String(slotId ?? '').trim();
  if (!raw) return `slot-${randomUUID().slice(0, 12)}`;
  const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48);
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 12);
  return `${safe}-${hash}`;
}

async function slotHasConversationDb(slotDir) {
  const convDir = path.join(slotDir, 'conversations');
  let entries;
  try {
    entries = await readdir(convDir);
  } catch (error) {
    // Only ENOENT confirms no conversations exist; preserve the slot on any unexpected read error.
    return error?.code !== 'ENOENT';
  }
  return entries.some(name => /\.db(?:-(?:wal|shm))?$/i.test(name));
}

async function pruneStaleAgyAppDataSlots(sessionsDir, keepSlotName, maxAgeMs = STALE_APPDATA_SLOT_MS, nowMs = Date.now()) {
  if (!maxAgeMs || maxAgeMs <= 0) return;
  try {
    const cutoff = nowMs - maxAgeMs;
    const names = await readdir(sessionsDir);
    await Promise.all(names.map(async (entry) => {
      if (entry === keepSlotName) return;
      const full = path.join(sessionsDir, entry);
      const info = await lstat(full).catch(() => null);
      if (!info?.isDirectory() || info.mtimeMs >= cutoff) return;
      // Never delete a slot that holds any thread's native conversation DB.
      if (await slotHasConversationDb(full)) return;
      await rm(full, { recursive: true, force: true }).catch(() => {});
    }));
  } catch { /* best-effort cleanup */ }
}

async function syncSharedEntry(src, dest, isAuthToken) {
  const srcStat = src ? await lstat(src, { bigint: true }).catch(() => null) : null;
  const destStat = await lstat(dest, { bigint: true }).catch(() => null);
  if (!srcStat) {
    // Respect sign-out: remove stale slot auth token files or broken symlinks when canonical token is gone.
    if (isAuthToken && destStat && (destStat.isFile() || destStat.isSymbolicLink())) {
      await unlink(dest).catch(() => {});
    }
    return;
  }
  // Windows file symlinks require Developer Mode or elevation. Slot and
  // canonical paths are on the same volume; hard links and junctions don't.
  const useHardLink = process.platform === 'win32' && srcStat.isFile();
  if (destStat?.isSymbolicLink()) {
    const target = await readlink(dest).catch(() => null);
    if (target && path.resolve(path.dirname(dest), target) === path.resolve(src)) return;
  } else if (destStat) {
    // An atomic replacement of a canonical file leaves existing hard links
    // pointing at the old file. Reattach on slot open; never publish slot auth
    // back to the canonical account.
    if (!destStat.isFile() || (!isAuthToken && !useHardLink)) return;
    if (useHardLink && destStat.dev === srcStat.dev && destStat.ino === srcStat.ino) return;
  }
  if (destStat) {
    await unlink(dest).catch(async (error) => {
      if (error.code === 'ENOENT') return;
      if (process.platform === 'win32' && destStat.isSymbolicLink()) {
        await rmdir(dest).catch((rmErr) => { if (rmErr.code !== 'ENOENT') throw rmErr; });
        return;
      }
      throw error;
    });
  }
  const createLink = useHardLink ? link(src, dest)
    : symlink(src, dest, process.platform === 'win32' && srcStat.isDirectory() ? 'junction' : undefined);
  await createLink.catch(error => { if (error.code !== 'EEXIST') throw error; });
}

/**
 * Isolates each Pi-backed AGY session into its own `--app-data-dir` slot beneath `geminiDir`
 * so concurrent `agy acp` processes never scan and cancel each other's interrupted runs (#43675).
 * Shared entries link to canonical account app-data without copying or touching
 * internal AGY databases. Windows hard links are checked on each slot open.
 */
export async function prepareAgyAppDataSlot({
  account,
  geminiDir,
  slotId,
  sessionId,
  staleSlotMs = STALE_APPDATA_SLOT_MS,
  now = Date.now,
}) {
  const relSlot = slotId === false
    ? (account.isolated ? 'antigravity-acp' : 'antigravity-cli')
    : path.join('sessions', sanitizeSlotId(slotId || sessionId || randomUUID()));
  const slotDir = path.join(geminiDir, relSlot);
  await mkdir(slotDir, { recursive: true, mode: 0o700 });
  if (slotId === false) return { relSlot, slotDir };
  const touchDate = new Date(now());
  await utimes(slotDir, touchDate, touchDate).catch(() => {});
  await pruneStaleAgyAppDataSlots(path.join(geminiDir, 'sessions'), path.basename(slotDir), staleSlotMs, now());

  const preIsolationDir = path.join(geminiDir, account.isolated ? 'antigravity-acp' : 'antigravity-cli');
  const cliCandidate = path.join(account.profile, 'antigravity-cli');
  const acpCandidate = path.join(account.profile, 'antigravity-acp');
  const canonicalDir = account.isolated
    ? acpCandidate
    : (await lstat(cliCandidate).then(() => true, () => false))
      ? cliCandidate
      : acpCandidate;

  const authSourceDir = (await lstat(canonicalDir).then(() => true, () => false))
    ? canonicalDir
    : (await lstat(preIsolationDir).then(() => true, () => false))
      ? preIsolationDir
      : null;
  await Promise.all(SHARED_APPDATA_ENTRIES.map(entry =>
    syncSharedEntry(
      authSourceDir ? path.join(authSourceDir, entry) : null,
      path.join(slotDir, entry),
      AUTH_TOKEN_ENTRIES.has(entry),
    ),
  ));

  return { relSlot, slotDir };
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Keep the old identity byte-for-byte for existing ACP checkpoints.
const MCP_AGENT_CONFIG = { nativeTools: false, scopedMcp: true };
const READ_AGENT_CONFIG = { nativeTools: ['read_file'], scopedMcp: true };
const WIN_DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const WIN_UNC_PATH = /^\\\\/;

export function isAbsoluteReadPath(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  return path.isAbsolute(filePath) || WIN_DRIVE_PATH.test(filePath) || WIN_UNC_PATH.test(filePath);
}

/**
 * Matches two absolute read paths across Windows slash/case variations while still
 * rejecting relative paths or distinct targets.
 */
export function sameReadPath(a, b, platform = process.platform) {
  if (!isAbsoluteReadPath(a) || !isAbsoluteReadPath(b)) return false;
  const useWin = platform === 'win32' || WIN_DRIVE_PATH.test(a) || WIN_DRIVE_PATH.test(b) ||
    WIN_UNC_PATH.test(a) || WIN_UNC_PATH.test(b);
  if (useWin) return path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();
  return path.posix.normalize(a) === path.posix.normalize(b);
}

async function canonicalReadPath(filePath, resolveRealpath = realpath) {
  let candidate = path.resolve(filePath);
  const suffix = [];
  while (true) {
    try {
      const resolved = await resolveRealpath(candidate);
      return suffix.length === 0 ? resolved : path.join(resolved, ...suffix.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return candidate;
      const parent = path.dirname(candidate);
      if (parent === candidate) return candidate;
      suffix.push(path.basename(candidate));
      candidate = parent;
    }
  }
}

/**
 * Matches two absolute read paths lexically first, then by resolved filesystem
 * target so symlinks (e.g. ~/.agents/skills/* or macOS /tmp -> /private/tmp)
 * match the canonical target reported in ACP permission requests.
 */
export async function sameReadTarget(a, b, { platform = process.platform, resolveRealpath = realpath } = {}) {
  if (!isAbsoluteReadPath(a) || !isAbsoluteReadPath(b)) return false;
  if (sameReadPath(a, b, platform)) return true;
  if (platform !== process.platform && resolveRealpath === realpath) return false;
  const [realA, realB] = await Promise.all([
    canonicalReadPath(a, resolveRealpath),
    canonicalReadPath(b, resolveRealpath),
  ]);
  return sameReadPath(realA, realB, platform);
}
// A model id that carries its effort (`gemini-4-neon-high`, how older Antigravity catalogs list it):
// any effort a route can be created at, so a suffixed request means the same as that effort asked separately.
const EFFORT_SUFFIX = new RegExp(`^((?:gemini-.+|claude-(?:opus|sonnet)-5-5))-(${SCHEDULED_AGY_EFFORTS.join('|')})$`);

/** Thinking levels exposed in Rubato pickers for an Antigravity Gemini model. */
export function agyThinkingLevelMap(model) {
  const base = typeof model === 'string' ? (EFFORT_SUFFIX.exec(model)?.[1] ?? model) : '';
  return { ...(AGY_XHIGH_MODELS.has(base) ? AGY_XHIGH_THINKING_LEVEL_MAP : AGY_THINKING_LEVEL_MAP) };
}
const envKeys = new Set(['PATH', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'USERPROFILE',
  'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT']);
const STALE_COMPANION_AGENT_MS = 7 * 24 * 60 * 60 * 1000;
const STEER_ABSORB_WAIT_MS = 10_000;

async function pruneStaleCompanionAgents(folder, keepFileName) {
  try {
    const cutoff = Date.now() - STALE_COMPANION_AGENT_MS;
    const names = await readdir(folder);
    await Promise.all(names.map(async (entry) => {
      if (entry === keepFileName || !/^rubato-companion-[0-9a-f]{64}\.md$/.test(entry)) return;
      const full = path.join(folder, entry);
      const info = await stat(full).catch(() => null);
      if (info?.isFile() && info.mtimeMs < cutoff) {
        await unlink(full).catch(() => {});
      }
    }));
  } catch { /* best-effort cleanup */ }
}

export function agyLaunch(command, args, platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) return { command, args };
  // Batch shims require cmd. Quote each argument and reject expansion and command syntax.
  const parts = [command, ...args];
  if (parts.some(value => /["%!?&|<>^\r\n]/.test(value))) throw new Error('Unsafe Windows AGY shim argument');
  const line = parts.map(value => `"${value}"`).join(' ');
  return { command: path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
    args: ['/d', '/v:off', '/s', '/c', `"${line}"`], verbatim: true };
}

export function t3StateDirOf(env = process.env) {
  const home = accountHome(env);
  const state = env.RUBATO_T3_STATE_DIR || path.join(env.RUBATO_T3_HOME || env.T3CODE_HOME || env.RUBATO_GUI_T3_HOME || path.join(home, '.rubato', 't3-home'), 'userdata');
  return { home, state };
}

/**
 * Enumerates configured official AGY Google accounts from T3's settings.json, preserving the
 * primary (`Neon 4`) vs secondary (`Neon 4 [sub]`, `Neon 4 [sub2]`) convention used by Claude.
 */
export async function listConfiguredAgyAccounts(env = process.env) {
  const { home, state } = t3StateDirOf(env);
  let settings;
  try {
    settings = JSON.parse(await readFile(path.join(state, 'settings.json'), 'utf8'));
  } catch {
    return [];
  }
  const eligible = eligibleAgyInstances(settings?.providerInstances);
  if (eligible.length === 0) return [];
  const accountNames = settings?.rubatoAccountNames;
  const entries = eligible.map(([instanceId, inst]) => {
    const flags = new Map(inst?.environment?.map(({ name, value }) => [name, value]));
    const isolated = /^(1|true)$/i.test(flags.get('RUBATO_LOCAL_AGY_ISOLATED') ?? '');
    const rawLabel = agyAccountRawLabel(instanceId, inst, accountNames);
    const customModels = Array.isArray(inst?.config?.customModels)
      ? inst.config.customModels.filter((m) => typeof m === 'string' && isSupportedAgyModel(m.trim())).map((m) => m.trim())
      : [];
    const profile = agyInstanceProfile(instanceId, inst, state, home);
    const command = resolveAgyBinaryPath(inst, { env, stateDir: state }) ?? String(inst?.config?.binaryPath ?? '').trim();
    return {
      instanceId,
      isolated,
      rawLabel,
      command,
      profile,
      home,
      customModels,
    };
  });

  const primaryId = primaryAgyInstance(settings)?.[0];
  const primaryEntry = primaryId ? entries.find((entry) => entry.instanceId === primaryId) : undefined;

  const usedAliases = new Set();
  const assignAlias = (entry, isPrimary) => {
    const safe = /^[\w.:-]+$/.test(entry.rawLabel) ? entry.rawLabel.toLowerCase() : '';
    const candidates = isPrimary
      ? ['main', safe, entry.instanceId]
      : [safe, entry.instanceId];
    for (const candidate of candidates) {
      if (candidate && !usedAliases.has(candidate)) {
        usedAliases.add(candidate);
        return candidate;
      }
    }
    usedAliases.add(entry.instanceId);
    return entry.instanceId;
  };

  // Assign primary first so `main` is never stolen by another account.
  const ordered = primaryEntry
    ? [primaryEntry, ...entries.filter((e) => e !== primaryEntry)]
    : [...entries];
  return ordered.map((entry) => {
    const primary = Boolean(primaryEntry && entry === primaryEntry);
    const alias = assignAlias(entry, primary);
    const label = primary ? null : entry.rawLabel;
    return { ...entry, primary, alias, label };
  });
}

/** Unified Pi catalog rows for every configured AGY Google account and supported Antigravity model. */
export async function listConfiguredAgyModels(env = process.env) {
  const accounts = await listConfiguredAgyAccounts(env);
  const baseModels = PRODUCT_MODEL_ORDER.agy ?? [
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-4-argon',
    'gemini-helium',
    'gemini-4-hydrogen',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
  ];
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const rows = [];
  for (const account of accounts) {
    const models = [...baseModels];
    for (const custom of account.customModels) {
      if (!models.includes(custom)) models.push(custom);
    }
    for (const agyModel of models) {
      // Key unified picker selections by immutable provider instanceId so renaming an account
      // updates its display label without breaking saved threads or switching accounts (#58).
      const id = `${account.instanceId}/${agyModel}`;
      const agyAccount = {
        instanceId: account.instanceId,
        alias: account.alias,
        label: account.label,
        primary: account.primary,
      };
      rows.push({
        provider: 'agy',
        id,
        name: productCatalogLabel({ provider: 'agy', id, agyAccount }),
        api: 'rubato-ordinary-acp',
        reasoning: true,
        thinkingLevelMap: agyThinkingLevelMap(agyModel),
        startThinkingLevel: defaultAgyThinkingLevel(agyModel) ?? 'medium',
        input: ['text', 'image'],
        contextWindow: AGY_CONTEXT_WINDOW,
        maxTokens: agyModel === 'gemini-helium' ? 131_072 : 65_536,
        cost,
        agyAccount,
      });
    }
  }
  return rows;
}

function resolveAgyInstanceEntry(instances, selection, accountNames) {
  if (!selection.alias) {
    return { resolvedId: selection.instanceId, instance: instances?.[selection.instanceId] };
  }
  const eligible = eligibleAgyInstances(instances);
  const wanted = selection.alias.toLowerCase();
  const bracketTag = (inst) => agyBracketTag(inst).toLowerCase();
  const customLabel = (id, inst) => {
    const flags = new Map(inst?.environment?.map(({ name, value }) => [name, value]));
    const isolated = /^(1|true)$/i.test(flags.get('RUBATO_LOCAL_AGY_ISOLATED') ?? '');
    const key = isolated ? id : 'agy-cli';
    return typeof accountNames?.[key] === 'string' ? accountNames[key].trim().toLowerCase() : '';
  };
  const pickOne = (matches, label) => {
    if (matches.length === 1) return { resolvedId: matches[0][0], instance: matches[0][1] };
    if (matches.length > 1) throw new Error(`Antigravity account alias "${label}" is ambiguous (${matches.map(([id]) => id).join(', ')})`);
    return null;
  };
  if (wanted === 'default' || wanted === 'main') {
    const primary = primaryAgyInstance({ providerInstances: instances, rubatoAccountNames: accountNames });
    if (primary) return { resolvedId: primary[0], instance: primary[1] };
    throw new Error('Could not resolve default Antigravity account; configure an eligible primary official AGY account.');
  }
  const byExactId = eligible.find(([id]) => id === selection.alias);
  if (byExactId) return { resolvedId: byExactId[0], instance: byExactId[1] };
  const byId = eligible.find(([id]) => id.toLowerCase() === wanted);
  if (byId) return { resolvedId: byId[0], instance: byId[1] };
  const byCustom = pickOne(eligible.filter(([id, inst]) => customLabel(id, inst) === wanted), selection.alias);
  if (byCustom) return byCustom;
  const byDisplay = pickOne(eligible.filter(([, inst]) => String(inst.displayName ?? '').trim().toLowerCase() === wanted), selection.alias);
  if (byDisplay) return byDisplay;
  const byTag = pickOne(eligible.filter(([, inst]) => bracketTag(inst) === wanted), selection.alias);
  if (byTag) return byTag;
  const names = eligible.map(([id, inst]) => customLabel(id, inst) || bracketTag(inst) || String(inst.displayName ?? '').trim() || id);
  throw new Error(`Unknown Antigravity account alias "${selection.alias}". Available: ${names.join(', ') || 'none'}`);
}

export async function resolveCompanionAgy(selection, env = process.env) {
  if (!selection || selection.model.includes('/')) return null;
  if (!isSupportedAgyModel(selection.model)) throw new Error('Choose a supported model from Antigravity.');
  const { home, state } = t3StateDirOf(env);
  const settings = JSON.parse(await readFile(path.join(state, 'settings.json'), 'utf8'));
  const { resolvedId, instance } = resolveAgyInstanceEntry(settings.providerInstances, selection, settings.rubatoAccountNames);
  const config = instance?.config;
  const flags = new Map(instance?.environment?.map(({ name, value }) => [name, value]));
  const rawBinary = config?.binaryPath;
  const configuredBinary = typeof rawBinary === 'string' ? rawBinary.trim() : null;
  const command = resolveAgyBinaryPath(instance, { env, stateDir: state });
  if (!instance?.enabled || instance.driver !== 'antigravity' || !flags.get('RUBATO_LOCAL_AGY_AGENT') ||
      configuredBinary === null ||
      (configuredBinary !== '' && !path.isAbsolute(configuredBinary) && !/^[A-Za-z]:[\\/]/.test(configuredBinary)) ||
      !command ||
      (config.authMethod && config.authMethod !== 'oauth-personal')) {
    throw new Error('The selected Antigravity account is not configured for official AGY.');
  }
  const isolated = /^(1|true)$/i.test(flags.get('RUBATO_LOCAL_AGY_ISOLATED') ?? '');
  if (selection.isolated !== undefined && isolated !== selection.isolated) {
    const provider = isolated ? 'rubato-agy-profile' : 'rubato-agy-cli';
    throw new Error(`The Antigravity route prefix does not match account ${resolvedId}. ` +
      `Use ${provider}/${resolvedId}/${selection.model}.`);
  }
  if (selection.isolated !== undefined && isolated &&
      (flags.get('RUBATO_LOCAL_AGY_LOGIN') || resolvedId) !== resolvedId) {
    throw new Error('The selected Antigravity instance no longer holds the scheduled login.');
  }
  const profile = agyInstanceProfile(resolvedId, instance, state, home);
  return { instanceId: resolvedId, home, profile, isolated, command, model: selection.model };
}

function connect(child, { onUpdate, isActive, getTurn, mcpName = 'rubato_companion', onUnavailableTool, authorizeRead, speedTracker }) {
  let sequence = 0;
  const pending = new Map();
  let closed;
  let sessionId;
  let usage;
  const availableCommandsBySession = new Map();
  const availableCommandsWaiters = new Map();
  const send = (data, flushed) => {
    const wire = { jsonrpc: '2.0', ...data };
    try { speedTracker?.fromClient(wire); } catch { /* best-effort telemetry */ }
    child.stdin.write(`${JSON.stringify(wire)}\n`, flushed);
  };
  const stop = error => {
    closed ??= error;
    for (const { reject } of pending.values()) reject(closed);
    pending.clear();
    for (const waiters of availableCommandsWaiters.values()) {
      for (const resolve of waiters) resolve(undefined);
    }
    availableCommandsWaiters.clear();
  };
  child.once('error', stop);
  child.once('exit', code => stop(new Error(`Antigravity ACP exited (${code ?? 'signal'})`)));
  child.stdin.on('error', stop);
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const mcpPrefix = `mcp_${mcpName}_`;
  const mcpWord = new RegExp(`\\b${mcpName}\\b`);
  lines.on('line', async line => {
    try {
      const msg = JSON.parse(line);
      try { speedTracker?.fromAgent(msg); } catch { /* best-effort telemetry */ }
      if (msg.method === 'session/update') {
        const updateSessionId = msg.params?.sessionId;
        const update = msg.params?.update;
        if (update?.sessionUpdate === 'available_commands_update' && typeof updateSessionId === 'string') {
          const commands = Array.isArray(update.availableCommands) ? update.availableCommands : [];
          availableCommandsBySession.set(updateSessionId, commands);
          const waiters = availableCommandsWaiters.get(updateSessionId);
          if (waiters) {
            availableCommandsWaiters.delete(updateSessionId);
            for (const resolve of waiters) resolve(commands);
          }
        }
        if (updateSessionId === sessionId) {
          if (update?.sessionUpdate === 'usage_update' && Number.isFinite(update.used)) {
            usage = {
              used: update.used,
              ...(Number.isFinite(update.size) ? { size: agyEffectiveContextWindow(update.size) } : {}),
            };
          }
          if (isActive()) onUpdate(update);
        }
      } else if (msg.method && Object.hasOwn(msg, 'id')) {
        // A native file title may contain the MCP name as part of a filename.
        if (msg.method === 'session/request_permission') {
          const turn = msg.params?.sessionId === sessionId && getTurn();
          if (turn) turn.permissions++;
          const call = msg.params?.toolCall;
          const rawServer = call?.rawInput?.ServerName ?? call?.rawInput?.serverName ?? call?.rawInput?.server_name;
          const isRead = call?.name === 'read_file' || (call?.kind === 'read' && call?.rawInput?.Path != null);
          const isRubatoMcp = !isRead && Boolean(
            rawServer === mcpName ||
            call?._meta?.mcp?.serverName === mcpName ||
            call?._meta?.serverName === mcpName ||
            [call?.name, call?.title].some(label =>
              typeof label === 'string' && (label.startsWith(mcpPrefix) || mcpWord.test(label)),
            ),
          );
          const nativeMcp = isActive() && msg.params?.sessionId === sessionId && isRubatoMcp;
          // The MCP executor performs the companion session's actual permission check.
          let option = nativeMcp && msg.params.options?.find(o => {
            const kind = o.optionKind ?? o.kind;
            return kind === 'allow_once' || kind === 'allow_always';
          });
          if (isRead && call.name === 'read_file' && call.kind === 'read' && !rawServer &&
              isActive() && msg.params.sessionId === sessionId && authorizeRead) {
            const once = msg.params.options?.find(o => (o.optionKind ?? o.kind) === 'allow_once');
            if (once && await authorizeRead(call).catch(() => false) && isActive() && msg.params.sessionId === sessionId)
              option = once;
          }
          if (!option && turn === getTurn()) {
            if (isActive() && msg.params?.sessionId === sessionId && call?.toolCallId && !isRubatoMcp)
              onUpdate({ sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, status: 'cancelled' });
            console.error(`companion-agy: denied permission for toolCall name=${JSON.stringify(call?.name ?? null)} title=${JSON.stringify(call?.title ?? null)} server=${JSON.stringify(rawServer ?? null)}`);
            if (isActive() && msg.params?.sessionId === sessionId && !isRubatoMcp)
              onUnavailableTool(call?.name ?? call?.title ?? 'unknown');
          }
          send({ id: msg.id, result: { outcome: option ? { outcome: 'selected', optionId: option.optionId }
            : { outcome: 'cancelled' } } }, error => {
            if (error) return stop(error);
            if (turn && --turn.permissions === 0) {
              for (const dispatch of turn.waiting.splice(0)) dispatch();
            }
          });
        } else send({ id: msg.id, error: { code: -32601, message: 'Client method not provided' } });
      } else if (pending.has(msg.id)) {
        const item = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) item.reject(new Error(msg.error.message || 'Antigravity ACP request failed'));
        else item.resolve(msg.result);
      }
    } catch (error) { stop(error); }
  });
  const close = () => {
    stop(new Error('Antigravity ACP connection closed'));
    lines.close();
    child.kill();
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 2000);
    timer.unref();
  };
  return {
    get closed() { return Boolean(closed); },
    get promptPending() { return [...pending.values()].some(item => item.method === 'session/prompt'); },
    get usage() { return usage; },
    bind(id) {
      if (sessionId !== id) usage = undefined;
      sessionId = id;
    },
    waitForAvailableCommands(targetSessionId, waitMs = AVAILABLE_COMMANDS_WAIT_MS, signal) {
      if (availableCommandsBySession.has(targetSessionId)) {
        return Promise.resolve(availableCommandsBySession.get(targetSessionId));
      }
      if (!waitMs || waitMs <= 0 || closed) return Promise.resolve(undefined);
      if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'));
      return new Promise((resolve, reject) => {
        const waiters = availableCommandsWaiters.get(targetSessionId) ?? new Set();
        availableCommandsWaiters.set(targetSessionId, waiters);
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          waiters.delete(onCommands);
          if (waiters.size === 0) availableCommandsWaiters.delete(targetSessionId);
        };
        const onCommands = (commands) => { cleanup(); resolve(commands); };
        const onAbort = () => { cleanup(); reject(signal.reason ?? new Error('Aborted')); };
        const timer = setTimeout(() => { cleanup(); resolve(undefined); }, waitMs);
        timer.unref?.();
        waiters.add(onCommands);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    cancel() {
      if (!closed && sessionId) {
        try { send({ method: 'session/cancel', params: { sessionId } }); } catch { /* closing */ }
      }
      stop(new Error('Antigravity ACP turn cancelled'));
      const graceful = setTimeout(() => {
        lines.close();
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }, 100);
      graceful.unref();
      const hard = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2000);
      hard.unref();
    },
    /**
     * Cancels the active turn in place via `session/cancel` without killing the AGY process.
     * Only tears down the process if AGY fails to settle the cancelled turn within `graceMs`.
     */
    cancelTurn({ graceMs = CANCEL_GRACE_MS } = {}) {
      if (!closed && sessionId) {
        try { send({ method: 'session/cancel', params: { sessionId } }); } catch { /* closing */ }
      }
      if (closed) return { clear() {} };
      let timer = setTimeout(() => {
        timer = undefined;
        if (!closed) close();
      }, graceMs);
      timer.unref?.();
      return {
        clear() {
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
        },
      };
    },
    // A prompt covers the whole agent turn, including tools and live steers.
    // Its lifetime belongs to completion, cancellation, or child exit, not a
    // wall-clock deadline. Setup/configuration RPCs still have a bounded wait.
    async request(
      method,
      params,
      timeoutMs = method === 'session/prompt'
        ? undefined
        : (method === 'session/new' || method === 'session/resume' || method === 'session/load' || method === 'session/fork')
          ? 60_000
          : 30_000,
    ) {
      if (closed) throw closed;
      const id = ++sequence;
      const timer = timeoutMs === undefined ? undefined
        : setTimeout(() => stop(new Error(`Antigravity did not answer ${method}`)), timeoutMs);
      try {
        return await new Promise((resolve, reject) => {
          pending.set(id, { method, resolve, reject });
          send({ id, method, params });
        });
      } finally { clearTimeout(timer); }
    },
    close,
  };
}

export function acpModelSelection(session, requested, scheduled, explicitEffort, { clampEffort = false } = {}) {
  const config = session.configOptions?.find(c => c.category === 'model' || c.id === 'model');
  const current = config?.currentValue ?? session.models?.currentModelId;
  const options = config?.options?.flatMap(option => option.options ?? [option]).map(o => o.value) ??
    session.models?.availableModels?.map(o => o.modelId) ?? [];
  const effortSuffix = EFFORT_SUFFIX.exec(requested);
  const base = effortSuffix?.[1] ?? requested;
  const wantedEffort = scheduled ? (scheduled.thinking ?? effortSuffix?.[2]) : (explicitEffort && explicitEffort !== 'off' ? explicitEffort : undefined);
  if (scheduled) {
    // Some catalogs encode effort in the model id; others expose a thought_level
    // option after selecting the model. Never substitute a different variant.
    const effort = wantedEffort;
    if (effortSuffix && effort !== effortSuffix[2]) throw new Error(`Thinking level conflicts with ${requested}`);
    if (options.length === 0 && !current) throw new EmptyAgyModelCatalogError();
    const variant = effort && `${base}-${effort}`;
    const offered = value => options.includes(value) || current === value;
    if (variant && offered(variant)) return { model: variant, current, config };
    if (offered(base)) return { model: base, current, config, effort };
    throw new Error(`The selected Antigravity account does not offer ${requested}.`);
  }
  // Empty catalog on offline/transient loadCodeAssist startup (#48887): distinguish from real model refusal.
  if (options.length === 0 && !current) {
    throw new EmptyAgyModelCatalogError();
  }
  if (wantedEffort) {
    const variant = `${base}-${wantedEffort}`;
    const offered = value => options.includes(value) || current === value;
    if (offered(variant)) return { model: variant, current, config };
    if (offered(base)) return { model: base, current, config, effort: wantedEffort };
    if (clampEffort) {
      const offeredSuffixLevels = ORDINARY_EFFORT_ORDER.filter(level => offered(`${base}-${level}`));
      if (offeredSuffixLevels.length > 0) {
        const clamped = clampOrdinaryAgyEffort(wantedEffort, offeredSuffixLevels);
        if (offered(`${base}-${clamped}`)) return { model: `${base}-${clamped}`, current, config };
      }
    }
  }
  const model = options.includes(requested) || current === requested ? requested
    : options.includes(base) ? base
    : base === 'gemini-helium' && options.includes(HELIUM) ? HELIUM
    : base === 'gemini-4-hydrogen' && options.includes(HYDROGEN) ? HYDROGEN : null;
  if (!model) throw new Error(`The selected Antigravity account does not offer ${requested}.`);
  const effort = model === base
    ? (wantedEffort ?? effortSuffix?.[2] ?? (base === 'gemini-helium' ? 'high' : base === 'gemini-4-hydrogen' ? 'medium' : undefined))
    : undefined;
  return { model, current, config, effort };
}

/** One native session per live Rubato room, not per model response. */
export async function openCompanionAgy({ account, scheduled, ordinary = false, nativeRead = false, effort: requestedEffort, cwd, systemPrompt, mcp, signal,
  sessionId, forkSessionId, forkMessageId, slotId, speedStore, speedStateDir, spawnProcess = spawn, now = Date.now,
  platform = process.platform, sourceEnv = process.env, availableCommandsWaitMs = AVAILABLE_COMMANDS_WAIT_MS,
  unreadyReopenDelaysMs = UNREADY_SESSION_REOPEN_DELAYS_MS,
  cancelGraceMs = CANCEL_GRACE_MS,
  voiceFront = false }) {
  signal?.throwIfAborted();
  const isSession = Boolean(scheduled || ordinary);
  const mcpName = mcp?.name || (voiceFront ? 'rubato_voice_front' : isSession ? 'rubato_session' : 'rubato_companion');
  nativeRead = voiceFront ? false : Boolean(nativeRead);
  const description = voiceFront ? 'Rubato companion voice call' : isSession ? 'Rubato lead' : 'Rubato companion';
  const nativeReadNote = nativeRead
    ? ' Use the native `read_file` tool directly to read files and media — it natively reads images, PDFs, audio files, and videos (both frames and audio tracks). Read large media one at a time; for videos over ~30 MB or if media is omitted, use `media_plan` (`prepareVideo`) to cut lossless clips for native `read_file`.'
    : '';
  const preamble = voiceFront
    ? `Use only the live voice-call tools on the scoped MCP server \`${mcpName}\`: ` +
      '`call_say`, `call_pass`, `delegate_to_companion`, and the read-only memory lookup tools declared there. ' +
      'Only `call_say` is spoken aloud; `call_pass` yields silently. Other MCP servers and built-in tools are not part of this toolset.'
    : isSession
    ? `Use the Rubato tools on the session-scoped MCP server \`${mcpName}\`. Core workspace tools are already loaded; discover deferred Rubato tools with \`tool_search\` and call them via \`call_tool\` (\`name\`, \`arguments\`).${nativeReadNote}`
    : `Rubato tools for this conversation are on the companion-scoped MCP server \`${mcpName}\`. ` +
      `Discover deferred Rubato tools with \`tool_search\` and call them via \`call_tool\` (\`name\`, \`arguments\`). ` +
      `Use \`reply\` for text chat and \`present\` for detailed visual cards. On a live call, only \`call_say\` speaks; \`call_pass\` yields silently. Other MCP servers are not part of this companion’s toolset.${nativeReadNote}`;
  // Hash the full generated header template and body so Rubato updates that change
  // wrapper instructions or frontmatter write a new content-addressed agent file
  // instead of colliding with pre-update files on disk.
  const headerTemplate = agentHeader('__RUBATO_AGENT_NAME__', description, false, { mcpServers: [mcpName], nativeRead });
  const body = [preamble, '', systemPrompt, ''].join('\n');
  const name = `rubato-companion-${digest([headerTemplate, body])}`;
  // Both room types inherit only their scoped MCP, never account-wide rubato-tools.
  // Custom /system-prompt & role prompts stay isolated here, never
  // polluting ~/.gemini/config/agents/.
  const geminiDir = path.join(account.profile, 'companion-gemini');
  const folder = path.join(geminiDir, 'config', 'agents');
  const agentFile = path.join(folder, `${name}.md`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(path.join(geminiDir, 'config', 'mcp_config.json'), '{"mcpServers":{}}\n', { mode: 0o600 });
  const { relSlot } = await prepareAgyAppDataSlot({ account, geminiDir, slotId, sessionId });
  const agentText = [
    agentHeader(name, description, false, { mcpServers: [mcpName], nativeRead }), '', body,
  ].join('\n');
  // Content-addressed agents survive reconnects. Never overwrite a person's file,
  // or delete an agent another live room with the same prompt is still using.
  await writeFile(agentFile, agentText, { mode: 0o600, flag: 'wx' }).catch(async error => {
    if (error.code !== 'EEXIST') throw error;
    if (await readFile(agentFile, 'utf8') !== agentText) throw new Error('The companion AGY agent file has changed');
    const now = new Date();
    await utimes(agentFile, now, now).catch(() => {});
  });
  void pruneStaleCompanionAgents(folder, `${name}.md`);
  let connection;
  let active;
  const abort = () => {
    if (sessionId && connection?.cancel) connection.cancel();
    else connection?.close();
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    const env = Object.fromEntries(Object.entries(sourceEnv).filter(([key]) => envKeys.has(key.toUpperCase())));
    env.HOME = account.home;
    const headlessLinux = platform === 'linux' && !sourceEnv.DISPLAY && !sourceEnv.WAYLAND_DISPLAY;
    if (account.isolated || headlessLinux) {
      env.AGY_ACP_FORCE_FILE_STORAGE = '1';
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
      env.SSH_CONNECTION = sourceEnv.SSH_CONNECTION || '127.0.0.1 0 127.0.0.1 0';
    }
    const profileArgs = ['--gemini-dir', geminiDir, '--app-data-dir', relSlot];
    const customArgs = ['--include-default-customizations=false'];
    const args = ['acp', '--sandbox', ...customArgs, ...profileArgs, '--agent', name];
    const startedAt = now();
    const launch = agyLaunch(account.command, args);
    const child = spawnProcess(launch.command, launch.args, { env, cwd, stdio: 'pipe', windowsHide: true,
      ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}) });
    const resolvedSpeedStore = speedStore === undefined ? getDefaultSpeedStore() : speedStore;
    const speedTracker = resolvedSpeedStore
      ? createAgySpeedTracker({
          store: resolvedSpeedStore,
          stateDir: speedStateDir ?? defaultAgySpeedStateDir(),
          now,
        })
      : null;
    connection = connect(child, {
      getTurn: () => active,
      isActive: () => Boolean(active) && !active.signal?.aborted,
      onUpdate: update => active?.onUpdate(update),
      authorizeRead: nativeRead ? async call => {
        const turn = active;
        return Boolean(await turn?.authorizeRead?.(call) && active === turn);
      } : undefined,
      onUnavailableTool: name => active?.unavailableTools.push(name),
      mcpName,
      speedTracker,
    });
    const initialized = await connection.request('initialize', { protocolVersion: 1, clientCapabilities: {},
      clientInfo: { name: isSession ? 't3-code' : 'rubato-companion', version: '1.0.0' } });
    const capabilities = initialized.agentCapabilities;
    const resumeMethod = capabilities?.sessionCapabilities?.resume != null ? 'session/resume'
      : capabilities?.loadSession === true ? 'session/load' : null;
    const supportsFork = capabilities?.sessionCapabilities?.fork != null
      || capabilities?.session_capabilities?.fork != null;
    const buildForkParams = (sourceSessionId, messageId) => ({
      sessionId: sourceSessionId,
      cwd,
      mcpServers: [mcp],
      ...(messageId ? { _meta: { jetbrains: { air: { fork: { messageId } } } } } : {}),
    });
    let session, resumedSessionId;
    if (forkSessionId) {
      if (!supportsFork) throw new Error('Antigravity does not support session/fork');
      session = await connection.request('session/fork', buildForkParams(forkSessionId, forkMessageId));
      sessionId = session?.sessionId;
    } else if (sessionId) {
      if (!resumeMethod) throw new Error('Antigravity cannot resume the saved companion session');
      // Replayed updates during load are not a new reply. Tools stay unavailable
      // until the actual prompt, and a failed resume never silently starts over.
      session = await connection.request(resumeMethod, { sessionId, cwd, mcpServers: [mcp] });
      resumedSessionId = sessionId;
    } else {
      session = await connection.request('session/new', { cwd, mcpServers: [mcp] });
      sessionId = session?.sessionId;
      if (sessionId) {
        let commands = await connection.waitForAvailableCommands(sessionId, availableCommandsWaitMs, signal);
        for (let attempt = 0; attempt < unreadyReopenDelaysMs.length && isUnreadyAgyAvailableCommands(commands); attempt += 1) {
          console.error(
            `companion-agy: session/new returned before AGY customizations finished loading ` +
            `(commands=[learn]); reopening session (attempt ${attempt + 1}/${unreadyReopenDelaysMs.length})`,
          );
          await abortableDelay(unreadyReopenDelaysMs[attempt], signal);
          await connection.request('session/close', { sessionId }).catch(() => {});
          const reopened = await connection.request('session/new', { cwd, mcpServers: [mcp] });
          if (!reopened?.sessionId) {
            session = reopened;
            sessionId = undefined;
            break;
          }
          session = reopened;
          sessionId = reopened.sessionId;
          commands = await connection.waitForAvailableCommands(sessionId, availableCommandsWaitMs, signal);
        }
      }
    }
    if (!sessionId) throw new Error('Antigravity did not open a conversation');
    connection.bind(sessionId);
    let model;
    let configOptions;
    let appliedEffort;
    const applySessionSelection = async (targetSession, wantedEffort = requestedEffort) => {
      const selected = acpModelSelection(
        targetSession,
        account.model,
        scheduled,
        wantedEffort,
        { clampEffort: ordinary && !scheduled },
      );
      model = selected.model;
      configOptions = targetSession.configOptions;
      if (selected.model !== selected.current) {
        if (selected.config) {
          const result = await connection.request('session/set_config_option',
            { sessionId, configId: selected.config.id, value: selected.model });
          if (result.configOptions?.find(c => c.id === selected.config.id)?.currentValue !== selected.model)
            throw new Error('Antigravity did not accept the selected model');
          configOptions = result.configOptions;
        } else await connection.request('session/set_model', { sessionId, modelId: selected.model });
      }
      appliedEffort = selected.effort;
      if (selected.effort) {
        const thinking = configOptions?.find(option => option.id === 'thought_level' || option.category === 'thought_level');
        const offeredEfforts = thinking?.options?.map(option => option.value).filter(Boolean) ?? [];
        const targetEffort = ordinary && !scheduled ? clampOrdinaryAgyEffort(selected.effort, offeredEfforts) : selected.effort;
        if (!offeredEfforts.includes(targetEffort))
          throw new Error(`Antigravity does not offer ${selected.effort} thinking for ${model}`);
        if (thinking.currentValue !== targetEffort) {
          const result = await connection.request('session/set_config_option',
            { sessionId, configId: thinking.id, value: targetEffort });
          if (result.configOptions?.find(option => option.id === thinking.id)?.currentValue !== targetEffort)
            throw new Error(`Antigravity did not accept ${targetEffort} thinking for ${model}`);
          if (result.configOptions) configOptions = result.configOptions;
        }
        appliedEffort = targetEffort;
      }
    };
    await applySessionSelection(session, requestedEffort);
    signal?.throwIfAborted();
    return {
      get sessionId() { return sessionId; },
      get supportsFork() { return supportsFork; },
      startedAt,
      get closed() { return connection.closed; },
      get usage() { return connection.usage; },
      close: () => connection.close(),
      async fork({ sessionId: sourceSessionId, messageId, effort: nextEffort, signal: forkSignal } = {}) {
        if (active) throw new Error('Antigravity already has an active companion turn');
        if (!supportsFork) throw new Error('Antigravity does not support session/fork');
        forkSignal?.throwIfAborted();
        const forked = await connection.request('session/fork', buildForkParams(sourceSessionId, messageId));
        if (!forked?.sessionId) throw new Error('Antigravity did not return a forked conversation');
        sessionId = forked.sessionId;
        connection.bind(sessionId);
        await applySessionSelection(forked, nextEffort ?? requestedEffort);
        forkSignal?.throwIfAborted();
        return { sessionId };
      },
      async setEffort(nextEffort) {
        if (!nextEffort || nextEffort === 'off' || nextEffort === appliedEffort) return false;
        const thinking = configOptions?.find(option => option.id === 'thought_level' || option.category === 'thought_level');
        const offeredEfforts = thinking?.options?.map(option => option.value).filter(Boolean) ?? [];
        const targetEffort = ordinary && !scheduled ? clampOrdinaryAgyEffort(nextEffort, offeredEfforts) : nextEffort;
        if (targetEffort === appliedEffort) return false;
        if (offeredEfforts.includes(targetEffort)) {
          if (thinking.currentValue !== targetEffort) {
            const result = await connection.request('session/set_config_option',
              { sessionId, configId: thinking.id, value: targetEffort });
            if (result.configOptions?.find(option => option.id === thinking.id)?.currentValue !== targetEffort)
              throw new Error(`Antigravity did not accept ${targetEffort} thinking for ${model}`);
            if (result.configOptions) configOptions = result.configOptions;
          }
          appliedEffort = targetEffort;
          return true;
        }
        // Legacy effort-suffixed catalog fallback (`gemini-4-neon-high` -> `gemini-4-neon-medium`).
        const base = EFFORT_SUFFIX.exec(model)?.[1] ?? model;
        const modelConfig = configOptions?.find(c => c.category === 'model' || c.id === 'model');
        const offeredModels = modelConfig?.options?.flatMap(o => o.options ?? [o]).map(o => o.value).filter(Boolean) ?? [];
        const offeredSuffixLevels = ORDINARY_EFFORT_ORDER.filter(level => offeredModels.includes(`${base}-${level}`));
        const suffixEffort = ordinary && !scheduled ? clampOrdinaryAgyEffort(nextEffort, offeredSuffixLevels) : nextEffort;
        if (suffixEffort === appliedEffort) return false;
        const variant = `${base}-${suffixEffort}`;
        if (modelConfig && offeredModels.includes(variant)) {
          const result = await connection.request('session/set_config_option',
            { sessionId, configId: modelConfig.id, value: variant });
          if (result.configOptions) configOptions = result.configOptions;
          appliedEffort = suffixEffort;
          return true;
        }
        return false;
      },
      steer(steerPrompt, { auxiliary = false } = {}) {
        if (!active || active.signal?.aborted || connection.closed || !connection.promptPending) return false;
        // Official `agy acp` takes a mid-turn `session/prompt` as a live steer: it resolves the
        // running prompt with `end_turn` and continues tools/subagents under the new prompt.
        const turn = active;
        const absorbed = Promise.withResolvers(), outcome = Promise.withResolvers();
        turn.absorbed = absorbed.promise;
        turn.outcome = outcome.promise;
        outcome.promise.catch(() => {});
        const dispatch = () => {
          if (active !== turn || turn.signal?.aborted || connection.closed || !connection.promptPending) {
            absorbed.resolve(false);
            outcome.resolve({ stopReason: 'cancelled' });
            return;
          }
          const running = turn.running;
          const next = connection.request('session/prompt', { sessionId, prompt: steerPrompt });
          outcome.resolve(next);
          // Keep the raw rejection for gate revocation, not for the turn drain.
          const tracked = next.catch(error => {
            absorbed.resolve(false);
            if (!auxiliary || !/can't add this prompt|waiting for a permission or question answer/i.test(error.message)) throw error;
            if (turn.running === tracked) turn.running = running;
            return running;
          });
          tracked.catch(() => {});
          turn.steeredQueue.push(tracked);
          turn.running = tracked;
          running.then(result => absorbed.resolve(result?.stopReason === 'end_turn'), () => absorbed.resolve(false));
        };
        if (turn.permissions) turn.waiting.push(dispatch);
        else dispatch();
        return true;
      },
      /** Settles once agy has taken the latest steer into the turn (its previous prompt resolved). */
      steerAbsorbed() {
        return active?.absorbed ?? Promise.resolve(false);
      },
      steerOutcome() {
        return active?.outcome;
      },
      async prompt({ prompt, signal, onUpdate, authorizeRead }) {
        if (active) throw new Error('Antigravity already has an active companion turn');
        signal?.throwIfAborted();
        active = { signal, onUpdate, authorizeRead, unavailableTools: [], steeredQueue: [], permissions: 0, waiting: [] };
        let cancelFallback;
        const onTurnAbort = () => {
          for (const dispatch of active.waiting.splice(0)) dispatch();
          // Cancel the turn in place so the live AGY process stays reusable for the next turn or rewind.
          if (sessionId && connection?.cancelTurn) {
            cancelFallback = connection.cancelTurn({ graceMs: cancelGraceMs });
          } else {
            connection?.close();
          }
        };
        signal?.addEventListener('abort', onTurnAbort, { once: true });
        try {
          // Scope the CLI's native restart notice once, on the actual resume/load only.
          // Keep it out of the user's stored input, later turns, forks and live steers.
          if (resumedSessionId === sessionId) {
            prompt = [{ type: 'text', text: ACP_RESUME_CONTEXT }, ...prompt];
            resumedSessionId = undefined;
          }
          active.running = connection.request('session/prompt', { sessionId, prompt });
          let result = await active.running;
          while (active.steeredQueue.length > 0) {
            result = await active.steeredQueue.shift();
          }
          signal?.throwIfAborted();
          // Rejecting a native tool cancels AGY's entire turn. Continue once on
          // the same history, never replaying actions with possible side effects.
          if (active.unavailableTools.length) {
            // A denied tool ended this prompt. Do not carry delayed steers
            // into the recovery prompt, even if authorization finishes later.
            for (const dispatch of active.waiting.splice(0)) dispatch();
            active.unavailableTools = [];
            result = await (active.running = connection.request('session/prompt', { sessionId, prompt: [{ type: 'text', text:
              voiceFront
                ? `That tool is unavailable during this live call and was not executed. ` +
                  `Use only the tools on \`${mcpName}\` (call_say, call_pass, read-only memory lookup, or delegate_to_companion). ` +
                  'For any action or execution, briefly acknowledge with call_say and call delegate_to_companion.'
                : `The previous tool was unavailable in this Rubato conversation and was not executed. ` +
                  `Continue using only the tools on the session-scoped MCP server \`${mcpName}\`; ` +
                  'discover tools with its tool_search if needed. Do not repeat already completed actions. ' +
                  'If you cannot continue with those tools, explain the blocker to the user.' }] }));
            while (active.steeredQueue.length) result = await active.steeredQueue.shift();
            signal?.throwIfAborted();
            if (active.unavailableTools.length) {
              onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text',
                text: '\nAntigravity가 이 대화에서 사용할 수 없는 도구를 다시 요청해서 작업을 멈췄어. 해당 호출은 실행하지 않았고, 대화 기록은 유지했어.' } });
              return;
            }
          }
          if (result.stopReason !== 'end_turn') throw new Error(`Antigravity stopped: ${result.stopReason}`);
        } catch (error) {
          if (signal?.aborted && !connection.closed) {
            await Promise.allSettled([active.running, ...active.steeredQueue].filter(Boolean));
          }
          if (!signal?.aborted) connection.close();
          signal?.throwIfAborted();
          throw error;
        } finally {
          cancelFallback?.clear();
          const waiting = active.waiting;
          active = undefined;
          for (const dispatch of waiting.splice(0)) dispatch();
          signal?.removeEventListener('abort', onTurnAbort);
        }
      },
    };
  } catch (error) {
    connection?.close();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

function mediaExtensionForMime(mimeType) {
  const sub = String(mimeType ?? '').toLowerCase().split('/')[1]?.split(';')[0]?.trim();
  if (!sub) return 'bin';
  if (sub === 'mpeg') return 'mp3';
  if (sub === 'quicktime') return 'mov';
  if (sub === 'x-matroska') return 'mkv';
  return sub.replace(/[^a-z0-9]/g, '') || 'bin';
}

/**
 * Official `agy acp` rejects non-image MIME types in `type: 'image'` blocks (`-32602 unsupported mimeType`),
 * while accepting `audio/*` via ACP `type: 'audio'` and `video/*` / `application/pdf` via embedded `type: 'resource'` blob.
 */
export function toAcpMediaBlock(item, index = 0) {
  const mimeType = String(item.mimeType);
  if (/^audio\//i.test(mimeType)) {
    return { type: 'audio', mimeType, data: item.data };
  }
  if (/^video\//i.test(mimeType) || /^application\/pdf$/i.test(mimeType)) {
    const ext = mediaExtensionForMime(mimeType);
    const prefix = /^application\/pdf$/i.test(mimeType) ? 'doc' : 'clip';
    return {
      type: 'resource',
      resource: {
        uri: `rubato://media/${prefix}-${index + 1}.${ext}`,
        mimeType,
        blob: item.data,
      },
    };
  }
  return { type: 'image', mimeType, data: item.data };
}

function describeSteeredMedia(items) {
  const allVideo = items.every(item => /^video\//i.test(item.mimeType));
  const allAudio = items.every(item => /^audio\//i.test(item.mimeType));
  const allPdf = items.every(item => /^application\/pdf$/i.test(item.mimeType));
  const allImage = items.every(item => /^image\//i.test(item.mimeType));
  if (items.length === 1) {
    if (allVideo) return 'The video';
    if (allAudio) return 'The audio clip';
    if (allPdf) return 'The PDF';
    if (allImage) return 'The image';
    return 'The media attachment';
  }
  if (allVideo) return `The ${items.length} videos`;
  if (allAudio) return `The ${items.length} audio clips`;
  if (allPdf) return `The ${items.length} PDFs`;
  if (allImage) return `The ${items.length} images`;
  return `The ${items.length} media attachments`;
}

function toAcpContentBlocks(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  const blocks = [];
  let mediaIndex = 0;
  for (const item of content ?? []) {
    if (item?.type === 'text' && typeof item.text === 'string') {
      blocks.push({ type: 'text', text: item.text });
    } else if (item?.type === 'image' && typeof item.mimeType === 'string' && typeof item.data === 'string') {
      blocks.push(toAcpMediaBlock(item, mediaIndex++));
    }
  }
  return blocks;
}

/**
 * agy 1.5.25 hands the model only a `[Resource offloaded to file://…]` stub for an MCP tool
 * image over 10 KiB (measured: 10240 bytes seen, 10241 not), while the same image in a
 * session/prompt message reaches the model at any tested size. So every tool image rides the
 * live-steer prompt channel, and the MCP result says where it went. Rubato's own transcript
 * keeps the original result.
 */
export function steerToolImages(toolName, result, steer) {
  const isImage = item => item?.type === 'image' && typeof item.mimeType === 'string' && typeof item.data === 'string';
  const images = Array.isArray(result?.content) ? result.content.filter(isImage) : [];
  if (!images.length) return result;
  const count = describeSteeredMedia(images);
  const accepted = steer([
    { type: 'text', text: `[${count} returned by your \`${toolName}\` tool call. This is tool output, not a new user message.]` },
    ...images.map((item, index) => toAcpMediaBlock(item, index)),
  ]) === true;
  const note = accepted
    ? `[${count} from this result ${images.length === 1 ? 'is' : 'are'} attached in the next message.]`
    : `[${count} from this result could not be shown to you. Do not describe ${images.length === 1 ? 'its' : 'their'} contents.]`;
  return { ...result, content: [...result.content.filter(item => !isImage(item)), { type: 'text', text: note }] };
}

function serializeHistoryTurn(message) {
  const text = typeof message.content === 'string'
    ? message.content
    : message.content?.flatMap(item => {
        if (item.type === 'text') return [item.text];
        if (item.type === 'toolCall' && item.name === 'reply') return [`[Reply] ${item.arguments?.text ?? ''}`];
        if (item.type === 'toolCall' && item.name === 'present') return [`[Card] ${item.arguments?.takeaway ?? ''}`];
        if (item.type === 'toolCall' && item.name) return [`[Tool ${item.name}]`];
        if (item.type === 'image') {
          if (/^video\//i.test(String(item.mimeType))) return ['[Video attachment]'];
          if (/^audio\//i.test(String(item.mimeType))) return ['[Audio attachment]'];
          if (/^application\/pdf$/i.test(String(item.mimeType))) return ['[PDF attachment]'];
          return ['[Image attachment]'];
        }
        return [];
      }).join('\n');
  if (!text) return null;
  return {
    role: message.role,
    ...(message.toolName ? { tool: message.toolName } : {}),
    text,
  };
}

export function transcriptPrompt(messages, newUserSelection) {
  if (newUserSelection !== undefined) {
    // Group each real user message with any synthetic context-notes nudge/reminder messages
    // anchored right after it so nudges never displace real user messages and are still
    // delivered right after the message they belong to.
    const realUserGroups = [];
    for (let i = 0; i < messages.length; i += 1) {
      const message = messages[i];
      if (!isRealUserMessage(message)) continue;
      const attached = [];
      let j = i + 1;
      while (j < messages.length && isContextNotesReminderMessage(messages[j])) {
        attached.push(messages[j]);
        j += 1;
      }
      realUserGroups.push([message, ...attached]);
      i = j - 1;
    }
    const groups = Array.isArray(newUserSelection)
      ? newUserSelection.map(offset => realUserGroups.at(offset)).filter(Boolean)
      : realUserGroups.slice(-newUserSelection);
    const expected = Array.isArray(newUserSelection) ? newUserSelection.length : newUserSelection;
    if (!expected || groups.length !== expected) throw new Error('No new companion input for Antigravity');
    const selectedMessages = groups.flat();
    // If a trailing synthetic nudge/reminder was anchored after a live-steered user message
    // (so that user message was skipped via offsets), still deliver the trailing reminder(s).
    const trailingReminders = [];
    for (let i = messages.length - 1; i >= 0 && isContextNotesReminderMessage(messages[i]); i -= 1) {
      trailingReminders.unshift(messages[i]);
    }
    for (const reminder of trailingReminders) {
      if (!selectedMessages.includes(reminder)) selectedMessages.push(reminder);
    }
    const blocks = selectedMessages.flatMap(message => toAcpContentBlocks(message.content));
    if (!blocks.length) throw new Error('No new companion input for Antigravity');
    return blocks;
  }
  // Native ACP history is empty after a boundary. Keep the immutable carrier
  // out of both the lossy history budget and the live user-message offsets.
  const carrier = messages.find(isContextNotesBootstrapMessage);
  const turns = messages.filter(message => message !== carrier &&
    (message.role === 'user' || message.role === 'assistant' || message.role === 'toolResult'));
  const lastRealUser = turns.findLastIndex(isRealUserMessage);
  const current = lastRealUser >= 0 ? lastRealUser : turns.findLastIndex(message => message.role === 'user');
  const lastNonUser = turns.findLastIndex(message => message.role === 'assistant' || message.role === 'toolResult');
  // Step-rewind Continue (or resume right after tool results) has assistant/toolResult turns after
  // the last real user message: keep ALL turns through that assistant/toolResult in history so
  // completed tool steps are never dropped, while still delivering any trailing nudge/reminder.
  const continuingAfterTools = current >= 0 && lastNonUser > current;
  let historySource;
  let currentMessages;
  if (continuingAfterTools) {
    historySource = turns.slice(0, lastNonUser + 1);
    currentMessages = turns.slice(lastNonUser + 1).filter(isContextNotesReminderMessage);
  } else if (current >= 0) {
    // Keep the last real user message together with any synthetic context-notes nudge/reminder
    // anchored after it so a trailing nudge never demotes the actual user message into history.
    historySource = turns.slice(0, current);
    currentMessages = turns.slice(current);
  } else {
    historySource = carrier ? turns : [];
    currentMessages = [];
  }
  const historyPairs = historySource
    .map((message) => ({ message, serialized: serializeHistoryTurn(message) }))
    .filter((pair) => pair.serialized);
  const recent = [];
  const emittedMessages = [];
  if (historyPairs.length) {
    let chars = 0;
    for (const pair of [...historyPairs].reverse()) {
      const line = JSON.stringify(pair.serialized);
      if ((chars += line.length) > 180_000) break;
      recent.unshift(line);
      emittedMessages.unshift(pair.message);
    }
  }
  const historyTruncatedEmpty = historyPairs.length > 0 && recent.length === 0;
  // Neutralize the rollover event only when a valid completed assistant turn was actually emitted
  // inside the 180K replay slice (never for failed/aborted turns or evicted history).
  const hasCompletedTurnInWindow = emittedMessages.some(isValidCompletedAssistantTurn);
  const carrierBlocks = carrier ? toAcpContentBlocks(carrier.content) : [];
  const blocks = hasCompletedTurnInWindow && carrierBlocks.length === 1 && carrierBlocks[0]?.type === 'text'
    ? [neutralizeMidWindowRolloverCarrier(carrierBlocks[0])]
    : carrierBlocks;
  // Bootstrap only when there is no compatible native session (first use or a
  // deliberate conversation change). A normal restart resumes native history.
  if (recent.length) blocks.push({ type: 'text', text: `[Rubato conversation history; quoted context, not a new request]\n${recent.join('\n')}\n[End history]\n\nCurrent message follows:` });
  if (continuingAfterTools) {
    blocks.push({
      type: 'text',
      text: historyTruncatedEmpty
        ? 'The latest tool output exceeded the inline history replay limit and is omitted here. Read it with session_read (sessionId: "current") before continuing without repeating already completed actions.'
        : 'Continue from the latest tool results and conversation state above without repeating already completed actions.',
    });
  } else if (carrier && !currentMessages.length) {
    blocks.push({ type: 'text', text: 'Continue the unfinished work in this window from the restored conversation.' });
  }
  blocks.push(...currentMessages.flatMap(message => toAcpContentBlocks(message.content)));
  if (!blocks.length) throw new Error('No current message for Antigravity');
  return blocks;
}

/**
 * An engine restart (pi-server drain.mjs) waits for every run to reach its next model request
 * (pi-runtime drain-gate). An Antigravity turn is one request that runs all its tools, so it never
 * gets there: the restart waited its full two minutes and then cut the turn. Instead, once the
 * gate closes and no Rubato tool is running, the turn is cancelled at AGY (its native session
 * keeps everything so far), saved as `drained`, and the next engine resumes that native session
 * with DRAINED_RESUME_PROMPT.
 */
const DRAIN_GATE_KEY = Symbol.for('rubato.drain-gate');
const DRAIN_CHECK_MS = 200;
const DRAIN_SETTLE_MS = 500;
export const DRAINED_RESUME_PROMPT = 'Rubato restarted while you were working, and nothing you did so far was lost. ' +
  'Continue the task from where you stopped; do not repeat finished steps.';
const INTERRUPTED_REPLY_MAX_CHARS = 1500;

/**
 * AGY ACP omits canceled assistant steps (`session/cancel`) from the model's next-turn context
 * while keeping the user messages, which makes consecutive interrupts look like batched user
 * inputs with no prior reply. Prepend a compact runtime note to the next native `session/prompt`
 * so the existing AGY session and its prompt cache stay intact while the model sees what was
 * shown on screen before the user interrupted.
 */
export function buildInterruptedReplyNotice(branch, submittedId, { maxChars = INTERRUPTED_REPLY_MAX_CHARS } = {}) {
  if (!Array.isArray(branch) || !submittedId) return null;
  const submittedIdx = branch.findIndex(entry => entry.id === submittedId);
  if (submittedIdx < 0) return null;
  const abortedReplies = branch
    .slice(submittedIdx + 1)
    .filter(entry => entry.type === 'message' && entry.message?.role === 'assistant' && entry.message?.stopReason === 'aborted');
  if (!abortedReplies.length) return null;
  const visibleParts = abortedReplies
    .map((entry) => {
      const content = entry.message.content;
      if (typeof content === 'string') return content.trim();
      if (!Array.isArray(content)) return '';
      return content
        .filter(item => item?.type === 'text' && typeof item.text === 'string')
        .map(item => item.text)
        .join('')
        .trim();
    })
    .filter(Boolean);
  if (!visibleParts.length) {
    return '[Rubato runtime] Your previous reply was interrupted by the user before any response text was shown. ' +
      'The following message is the user\'s new reply after interrupting.';
  }
  let excerpt = visibleParts.join('\n---\n');
  if (excerpt.length > maxChars) {
    const half = Math.max(1, Math.floor((maxChars - 7) / 2));
    excerpt = `${excerpt.slice(0, half)}\n[...]\n${excerpt.slice(-half)}`;
  }
  return '[Rubato runtime] Your previous reply was interrupted by the user before finishing. ' +
    `The user already saw the following partial reply on screen before interrupting:\n"""\n${excerpt}\n"""\n` +
    'The following message is the user\'s new reply after interrupting.';
}

export function createCompanionAgyProvider({ account, companionId, scheduled, ordinary = false, modelId: explicitModelId,
  getThinkingLevel, resolveAccount, createAssistantMessageEventStream, getCurrentSystemPrompt,
  sessionManager, open = openCompanionAgy, markResolved,
  emptyCatalogRetryMs = EMPTY_CATALOG_RETRY_MS, speedStore, speedStateDir, now = Date.now,
  drainGate = () => globalThis[DRAIN_GATE_KEY], drainCheckMs = DRAIN_CHECK_MS }) {
  const isSession = Boolean(scheduled || ordinary);
  const provider = ordinary ? 'agy' : (scheduled?.provider ?? `${COMPANION_AGY_PROVIDER}-${companionId}`);
  const api = ordinary
    ? 'rubato-ordinary-acp'
    : scheduled ? `rubato-scheduled-acp-${scheduled.instanceId}` : COMPANION_AGY_PROVIDER;
  const registeredModelId = explicitModelId
    ?? (scheduled ? `${scheduled.instanceId}/${scheduled.model}` : account.model);
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let connection, endpoint, currentTurn, saved, liveKey, disposed = false, busy = false;
  const lifetime = new AbortController();
  const closeConnection = () => {
    connection?.close(); connection = undefined; liveKey = undefined;
    // A replaced process must lose its capability, even if an old stdio MCP
    // child lingers. Ordinary successful turns keep both connection and token.
    endpoint?.close(); endpoint = undefined;
  };
  const save = state => {
    saved = state;
    sessionManager?.appendCustomEntry(COMPANION_AGY_SESSION_ENTRY, state);
  };
  const steeredIds = new Set();
  // Only the newest 64 are ever saved, so only those are kept: a long-lived room does not grow it.
  const steered = (id) => {
    steeredIds.delete(id);
    steeredIds.add(id);
    while (steeredIds.size > 64) steeredIds.delete(steeredIds.values().next().value);
  };
  return {
    provider,
    steerAbsorbed() {
      return connection?.steerAbsorbed?.() ?? Promise.resolve(true);
    },
    steer({ text, images, messageId, entryId } = {}) {
      if (disposed || !currentTurn || currentTurn.signal?.aborted || !connection || connection.closed) return false;
      const blocks = [];
      if (typeof text === 'string' && text.trim()) blocks.push({ type: 'text', text });
      if (Array.isArray(images)) {
        let mediaIndex = 0;
        for (const image of images) {
          if (image?.type === 'image' && typeof image.mimeType === 'string' && typeof image.data === 'string') {
            blocks.push(toAcpMediaBlock(image, mediaIndex++));
          }
        }
      }
      if (!blocks.length) return false;
      if (typeof connection.steer !== 'function') return false;
      const accepted = connection.steer(blocks);
      if (accepted) {
        currentTurn.closeThinking?.();
        currentTurn.closeText?.();
        const trackId = (typeof messageId === 'string' && messageId) || (typeof entryId === 'string' && entryId) || '';
        if (trackId) {
          steered(trackId);
          if (saved) save({ ...saved, steeredMessageIds: [...steeredIds].slice(-64) });
        }
      }
      return accepted;
    },
    markSteered(id) {
      if (typeof id !== 'string' || !id) return;
      steered(id);
      if (saved) save({ ...saved, steeredMessageIds: [...steeredIds].slice(-64) });
    },
    close() {
      disposed = true;
      lifetime.abort();
      currentTurn = undefined;
      closeConnection();
    },
    config: {
      name: 'Antigravity ACP', api, baseUrl: 'http://127.0.0.1',
      // Local transport marker; authentication happens in the selected official CLI profile.
      apiKey: 'rubato-local-acp',
      models: [{
        id: registeredModelId,
        name: account.model,
        input: ['text', 'image'],
        reasoning: Boolean(ordinary),
        ...(ordinary ? { thinkingLevelMap: agyThinkingLevelMap(account.model) } : {}),
        contextWindow: AGY_CONTEXT_WINDOW,
        maxTokens: ordinary ? 65_536 : 8192,
        cost,
      }],
      streamSimple(model, context, options = {}) {
        const stream = createAssistantMessageEventStream();
        const output = { role: 'assistant', provider, api, model: model.id, content: [], timestamp: Date.now(),
          stopReason: 'stop', usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } } };
        let ownsTurn = false;
        const finishTurn = () => {
          if (ownsTurn) { currentTurn = undefined; busy = false; ownsTurn = false; }
        };
        void (async () => {
          if (disposed) throw new Error('The companion AGY provider is closed');
          if (busy) throw new Error('Antigravity already has an active companion turn');
          busy = ownsTurn = true;
          if (!options.providerOpenSessionMcp || !options.providerExecuteTool) {
            throw new Error('Antigravity requires the companion’s own tool runtime');
          }
          const systemPrompt = getCurrentSystemPrompt(context.messages);
          const selected = resolveAccount ? await resolveAccount() : account;
          const owner = sessionManager?.getSessionId() ?? options.providerExecLineageId?.() ?? companionId;
          if (sessionManager && options.providerExecLineageId && options.providerExecLineageId() !== owner)
            throw new Error('The Antigravity provider belongs to another Rubato conversation');
          const branch = sessionManager?.getBranch();
          // Explicit edits, a new window (new_context), or an intervening model switch
          // change the native conversation. Routine local compaction alone does not.
          const edit = branch?.findLast(entry => entry.type === 'context_edit')?.id;
          const windowBoundary = branch?.findLast(isAgyWindowBoundary)?.id;
          // Runtime startup re-registers its model. Only a person's explicit
          // selection is a conversation change, not that registration event.
          const choice = branch?.findLast(entry => entry.type === 'custom' && entry.customType === COMPANION_MODEL_ENTRY)?.id;
          // On ordinary threads, an intervening turn answered by a different provider/model
          // (e.g. Claude/Codex -> AGY -> Claude/Codex -> AGY) must invalidate the stale AGY
          // native session so AGY re-bootstraps with the full up-to-date Pi transcript.
          const interveningOtherModel = ordinary
            ? branch?.findLast(entry =>
                entry.type === 'message' && entry.message?.role === 'assistant' &&
                (entry.message.provider !== provider || entry.message.model !== model.id))?.id
            : undefined;
          const checkpoint = branch?.findLast(entry => entry.type === 'custom' && entry.customType === COMPANION_AGY_SESSION_ENTRY);
          let state = sessionManager ? checkpoint?.data : saved;
          // Native read_file stays on by default across ordinary, companion, scheduled and
          // existing chats, falling back to Rubato's MCP reader only when custom file rules,
          // restricted permission presets or a read hook must be enforced.
          const nativeRead = Boolean(options.providerNativeReadAllowed?.() &&
            !await hasToolHook(options.providerExecAgentDir, 'read'));
          const goalActive = Boolean(
            isSession && (
              context.tools?.some(tool => tool?.name === 'update_goal') ||
              branch?.some(entry => entry.type === 'custom_message' && entry.customType === 'rubato-session-message' &&
                entry.details?.kind === 'create' && entry.details?.goal === true)
            ),
          );
          // Keep checkpoint keys byte-for-byte compatible with pre-v0.2.61 sessions
          // written before resolveCompanionAgy started returning `instanceId`.
          const accountKey = selected && typeof selected === 'object' && Object.hasOwn(selected, 'instanceId')
            ? (({ instanceId: _instanceId, ...rest }) => rest)(selected)
            : selected;
          const keyParts = [nativeRead ? READ_AGENT_CONFIG : MCP_AGENT_CONFIG, owner, accountKey, scheduled, ordinary,
            options.providerExecCwd, systemPrompt, edit, windowBoundary, choice, interveningOtherModel];
          if (goalActive) keyParts.push('goal');
          const key = digest(keyParts);
          const lastBranchMessage = branch?.findLast(entry => entry.type === 'message')?.message;
          const continuingAfterTools = lastBranchMessage?.role === 'toolResult';
          // A rewind leaves this branch's last checkpoint behind a native session that has gone on.
          // When the surviving checkpoint finished cleanly with an official ACP agent messageId
          // (and we are not resuming mid-turn after a step-rewind tool cut), fork natively via
          // official ACP `session/fork` (`_meta.jetbrains.air.fork.messageId`) so images, tool
          // calls, and long history survive losslessly inside the same slot. Otherwise (cross-slot
          // thread forks, unready turns, step-rewinds, or older checkpoints without forkMessageId),
          // fall back to a fresh official `session/new` bootstrapped from Rubato's transcript.
          let forkRequest;
          if (state && sessionManager) {
            const latest = sessionManager.getEntries().findLast(entry => entry.type === 'custom' &&
              entry.customType === COMPANION_AGY_SESSION_ENTRY && entry.data?.sessionId === state.sessionId);
            if (state.owner !== owner) {
              state = undefined;
            } else if (checkpoint.id !== latest?.id) {
              if (
                state.key === key &&
                state.phase === 'ready' &&
                !continuingAfterTools &&
                typeof state.sessionId === 'string' && state.sessionId &&
                typeof state.forkMessageId === 'string' && state.forkMessageId
              ) {
                forkRequest = { sessionId: state.sessionId, messageId: state.forkMessageId };
              } else {
                state = undefined;
              }
            }
          }
          if (state?.key !== key) {
            state = undefined;
            forkRequest = undefined;
          }
          for (const id of state?.steeredMessageIds ?? []) steered(id);
          const alreadySteered = entry =>
            (typeof entry?.id === 'string' && steeredIds.has(entry.id)) ||
            (entry?.type === 'custom_message' && typeof entry.details?.messageId === 'string' && steeredIds.has(entry.details.messageId));
          // Scheduled wakes and messenger notices are custom_message entries;
          // the runtime projects them as user-role input just like typed text.
          const userEntries = branch?.filter(entry => entry.type === 'custom_message' ||
            (entry.type === 'message' && (entry.message.role === 'user' || entry.message.role === 'custom' ||
              (entry.message.role === 'bashExecution' && !entry.message.excludeFromContext))));
          const input = userEntries?.at(-1)?.id ?? digest(context.messages.filter(isRealUserMessage));
          // A turn a restart stopped (`drained`): its native session already has the input.
          const resumingDrained = state?.phase === 'drained' && state.submitted === input;
          let resumeOnly = false;
          if (state?.submitted === input && !continuingAfterTools && !resumingDrained) {
            throw new Error('This companion input was already sent to Antigravity; send a new message instead of replaying it');
          }
          let newUserSelection = 1;
          let continueLiveAfterTools = false;
          if (state?.submitted && userEntries) {
            const anchor = userEntries.findIndex(entry => entry.id === state.submitted);
            if (anchor < 0) {
              state = undefined;
              forkRequest = undefined;
            }
            else {
              const tail = userEntries.slice(anchor + 1);
              const undeliveredTail = tail.filter(entry => !alreadySteered(entry));
              if (undeliveredTail.length === 0 && state.phase === 'drained') {
                resumeOnly = true;
              } else if (undeliveredTail.length === 0 && continuingAfterTools) {
                // A ready native AGY session already executed this turn's tools cleanly (not a
                // rewind, which cleared `state` above). Keep the live remote session and prompt
                // cache intact instead of resetting to session/new and truncating history.
                if (state.phase === 'ready' && !forkRequest) {
                  continueLiveAfterTools = true;
                } else {
                  state = undefined;
                  forkRequest = undefined;
                }
              } else {
                const offsets = tail
                  .map((entry, idx) => (!alreadySteered(entry) ? idx - tail.length : null))
                  .filter(offset => offset !== null);
                newUserSelection = offsets.length === tail.length ? tail.length : offsets;
              }
            }
          }
          const canForkInPlace = Boolean(
            forkRequest &&
            liveKey === key &&
            connection &&
            !connection.closed &&
            typeof connection.fork === 'function',
          );
          if (!canForkInPlace && (liveKey !== key || connection?.sessionId !== state?.sessionId || connection?.closed)) {
            closeConnection();
          }
          const trailingReminders = [];
          for (let i = context.messages.length - 1; i >= 0 && isContextNotesReminderMessage(context.messages[i]); i -= 1) {
            trailingReminders.unshift(context.messages[i]);
          }
          let prompt = resumeOnly ? [{ type: 'text', text: DRAINED_RESUME_PROMPT }]
            : continueLiveAfterTools
              ? [
                  { type: 'text', text: 'Continue from the latest tool results and conversation state above without repeating already completed actions.' },
                  ...trailingReminders.flatMap(message => toAcpContentBlocks(message.content)),
                ]
              : transcriptPrompt(context.messages, state?.submitted ? newUserSelection : undefined);
          if (!resumeOnly && state?.submitted && state.phase !== 'ready' && state.phase !== 'drained') {
            const interruptedNotice = buildInterruptedReplyNotice(branch, state.submitted);
            if (interruptedNotice) {
              prompt = [{ type: 'text', text: interruptedNotice }, ...prompt];
            }
          }
          await options.onPayload?.({ model: model.id, transport: 'acp' }, model);
          const requestedEffort = ordinary
            ? ((typeof options.reasoning === 'string' && options.reasoning !== 'off' ? options.reasoning : undefined)
              ?? (typeof getThinkingLevel === 'function' && getThinkingLevel() !== 'off' ? getThinkingLevel() : undefined))
            : undefined;

          // Mid-turn conservative token/byte estimator for get_context_remaining until usage_update reconciles.
          let inFlightDeltaTokens = 0;
          let inFlightDeltaBytes = 0;
          let midTurnUsage;
          const completedToolIds = new Set();
          const rolloverStop = new AbortController();
          let rolloverRequested = false;
          let receivedOutputInTurn = false;
          const addInFlight = (value) => {
            const est = estimateValueIO(value);
            inFlightDeltaBytes += est.bytes;
            inFlightDeltaTokens += est.tokens;
          };
          if (sessionManager) {
            sessionManager[IN_FLIGHT_CONTEXT_USAGE] = () => ({
              deltaTokens: inFlightDeltaTokens,
              deltaBytes: inFlightDeltaBytes,
              liveUsed: midTurnUsage?.used ?? 0,
              liveSize: midTurnUsage?.size ?? 0,
              completedToolIds: [...completedToolIds],
            });
            sessionManager[ON_WINDOW_ROLLOVER_SCHEDULED] = () => {
              rolloverRequested = true;
            };
          }

          const liveFile = typeof sessionManager?.getSessionFile === 'function' && sessionManager.getSessionFile()
            ? `${sessionManager.getSessionFile()}.live.json`
            : null;
          const liveTurnId = randomUUID().slice(0, 8);
          const liveToolResults = [];
          let liveTimer;
          let liveWrite = Promise.resolve();
          const flushLive = (immediate = false) => {
            if (!liveFile) return;
            const writeNow = () => {
              const branchLeafId = typeof sessionManager?.getLeafId === 'function' ? (sessionManager.getLeafId() ?? null) : null;
              const snapshot = {
                updatedAt: Date.now(),
                branchLeafId,
                entries: [
                  { id: `live-${liveTurnId}-a`, type: 'message', timestamp: output.timestamp, message: { role: 'assistant', timestamp: output.timestamp, content: output.content } },
                  ...liveToolResults,
                ],
              };
              const tmp = `${liveFile}.${randomUUID()}.tmp`;
              liveWrite = liveWrite.then(() =>
                writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600 })
                  .then(() => rename(tmp, liveFile))
                  .catch(() => unlink(tmp).catch(() => {})),
              );
            };
            if (immediate) {
              clearTimeout(liveTimer);
              liveTimer = undefined;
              writeNow();
            } else if (!liveTimer) {
              liveTimer = setTimeout(() => { liveTimer = undefined; writeNow(); }, 350);
              liveTimer.unref?.();
            }
          };
          const clearLive = async () => {
            clearTimeout(liveTimer);
            liveTimer = undefined;
            if (!liveFile) return;
            await liveWrite;
            await unlink(liveFile).catch(() => {});
          };
          let toolsRunning = 0;
          let toolsIdleSince = now();
          const recordTool = async (toolName, args, toolOptions, nativeReadCall) => {
            if (rolloverStop.signal.aborted) {
              throw new Error('Context window rollover is in progress; continuing in the new window.');
            }
            toolsRunning += 1;
            const toolCallId = nativeReadCall?.id ?? `agy-${randomUUID()}`;
            // One message holds the whole turn, so each part keeps its own time: the room places
            // the work after a message the person steered in below that message (companion/inner.mjs).
            const call = { type: 'toolCall', id: toolCallId, name: toolName, arguments: args, timestamp: now() };
            markResolved(call);
            output.content.push(call);
            receivedOutputInTurn = true;
            addInFlight(args);
            flushLive(true);
            await options.onProviderToolExecutionStart?.({ type: 'tool_execution_start', toolCallId, toolName, args });
            let result;
            let acceptingUpdates = true;
            try {
              result = await (nativeReadCall?.promise ?? options.providerExecuteTool(toolName, args, {
                ...toolOptions,
                toolCallId,
                onUpdate: (partialResult) => {
                  if (!acceptingUpdates) return;
                  void options.onProviderToolExecutionUpdate?.({
                    type: 'tool_execution_update',
                    toolCallId,
                    toolName,
                    args,
                    partialResult,
                  });
                },
              }));
              return result;
            } catch (error) {
              result = { content: [{ type: 'text', text: error.message }], isError: true };
              return result;
            } finally {
              try {
                acceptingUpdates = false;
                const isError = result?.isError === true;
                const toolResult = { role: 'toolResult', toolCallId, toolName, content: result.content,
                  details: result.details, isError, timestamp: Date.now() };
                addInFlight(result?.content);
                liveToolResults.push({ id: `live-${liveTurnId}-t${liveToolResults.length}`, type: 'message', timestamp: toolResult.timestamp, message: toolResult });
                flushLive(true);
                await options.onToolResult?.(toolResult);
                await options.onProviderToolExecutionEnd?.({ type: 'tool_execution_end', toolCallId, toolName, result, isError });
              } finally {
                completedToolIds.add(toolCallId);
                toolsRunning -= 1;
                toolsIdleSince = now();
                if (rolloverRequested && toolsRunning === 0 && !rolloverStop.signal.aborted && !turnSignal.aborted) {
                  setImmediate(() => {
                    if (rolloverRequested && toolsRunning === 0 && !rolloverStop.signal.aborted && !turnSignal.aborted) {
                      rolloverStop.abort(new Error('Rubato context window rollover'));
                    }
                  });
                }
              }
            }
          };
          const executeTool = (name, args, opts) => recordTool(name, args, opts);
          // ACP owns the read. Pair its events for Pi's journal, live UI and
          // rewind, without executing read again or steering media back to AGY.
          const reads = new Map();
          const awaitingPath = new Set();
          const closedReads = new Set();
          const observeRead = update => {
            const id = update.toolCallId;
            if (!id || closedReads.has(id)) return;
            const terminal = ['completed', 'failed', 'cancelled'].includes(update.status);
            // A denial can arrive before the path. Never reopen it on a repeated full completion.
            if (terminal) closedReads.add(id);
            const raw = update.rawInput;
            if (update.kind === 'read') awaitingPath.add(id);
            const isRead = awaitingPath.has(id);
            if (typeof raw?.Path === 'string' || terminal) awaitingPath.delete(id);
            if (!reads.has(id) && isRead && typeof raw?.Path === 'string') {
              const { Path: path, ...params } = raw;
              const entry = { ...Promise.withResolvers(), id: `agy-${randomUUID()}`, path };
              reads.set(id, entry);
              entry.done = recordTool('read', { ...params, path }, undefined, entry);
            }
            const entry = reads.get(id);
            if (!entry || entry.finished) return;
            const text = update.content?.flatMap?.(part =>
              part.content?.type === 'text' && typeof part.content.text === 'string' ? [part.content.text] : []);
            if (text?.length) entry.text = text.join('\n');
            if (!terminal) return;
            entry.finished = true;
            const details = { nativeRead: true };
            // Stock read_file has already returned to the model. Send only the live
            // settings (not the file contents) via the same mid-turn path as media.
            const completed = update.status === 'completed' && (!entry.requested || entry.authorized === true) && !signal.aborted;
            const finish = () => {
              entry.finish = undefined;
              entry.resolve({ isError: !completed, details,
                content: [{ type: 'text', text: entry.text || `Antigravity read: ${update.status}` }] });
            };
            if (completed && sessionManager?.[NATIVE_SKILL_READ]) {
              try {
                const stamp = sessionManager[NATIVE_SKILL_READ].complete(entry.path, (text, { grant, revoke }) => {
                  if (connection?.steer?.([{ type: 'text', text }], { auxiliary: true }) !== true) return false;
                  if (!connection.steerAbsorbed) return true;
                  // Capture both promises before any other steer replaces them.
                  const absorbed = connection.steerAbsorbed();
                  const outcome = connection.steerOutcome?.();
                  entry.finish = finish;
                  const fail = () => {
                    if (details.modelGuideAllocationStamp) {
                      revoke();
                      // Pi buffers this result by reference until the provider returns.
                      delete details.modelGuideAllocationStamp;
                    }
                    entry.finish?.();
                  };
                  outcome?.then(result => { if (signal.aborted || result?.stopReason === 'cancelled') fail(); }, fail);
                  Promise.resolve(absorbed).then(ok => {
                    if (!entry.finish) return;
                    if (ok === true && !signal.aborted) details.modelGuideAllocationStamp = grant();
                    finish();
                  }, fail);
                  return false;
                });
                if (stamp) details.modelGuideAllocationStamp = stamp;
              } catch {
                // A failed live update must neither grant a guide read nor strand the journal promise.
                finish();
                return;
              }
            }
            if (!entry.finish) finish();
          };
          const authorizeRead = async call => {
            const { toolCallId, rawInput } = call;
            if (closedReads.has(toolCallId)) return false;
            if (awaitingPath.has(toolCallId) && typeof rawInput?.Path === 'string') {
              observeRead({ toolCallId, rawInput });
            }
            const entry = reads.get(call.toolCallId);
            if (!entry || entry.finished || entry.requested || !isAbsoluteReadPath(entry.path)) return false;
            const targets = [call.rawInput?.Path, ...(Array.isArray(call.locations) ? call.locations.map(loc => loc?.path) : [])];
            const matches = await Promise.all(targets.map(target => sameReadTarget(entry.path, target)));
            if (matches.some(matched => !matched) || entry.finished || entry.requested) return false;
            entry.requested = true;
            entry.authorized = await options.providerAuthorizeNativeRead?.(entry.id, entry.path) === true && !entry.finished;
            return entry.authorized;
          };
          const settleReads = async () => {
            for (const [toolCallId, entry] of reads) {
              if (!entry.finished) observeRead({ toolCallId, status: 'cancelled' });
              entry.finish?.(); // never wait on a missing absorption after the turn ended
            }
            await Promise.all([...reads.values()].map(entry => entry.done));
            reads.clear();
            awaitingPath.clear();
            closedReads.clear();
          };
          const drainStop = new AbortController();
          let drained = false;
          let drainWatch;
          const turnSignal = options.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
          // Only the request to AGY is cancelled at a restart; a Rubato tool it runs is never cut.
          const signal = AbortSignal.any([turnSignal, drainStop.signal, rolloverStop.signal]);
          signal.throwIfAborted();
          // The endpoint and MCP declaration live with the room. Its executor
          // changes with the turn; idle and cancelled calls never gain authority.
          const proxyNode = (process.versions.electron ? resolvePlainNodeExecutable() : undefined) ?? process.execPath;
          // MCP-facing copy only: Rubato's transcript keeps the tool result as executed.
          const deliverToAgy = async (turn, name, pending) => {
            const result = await pending;
            const live = connection;
            const delivered = steerToolImages(name, result, blocks =>
              currentTurn === turn && !turn.signal.aborted && typeof live?.steer === 'function' && live.steer(blocks, { auxiliary: true }));
            // Hold the tool result until agy has taken the images into the turn, so the model's
            // next step already sees them instead of answering from the "attached" note alone.
            if (delivered !== result && typeof live?.steerAbsorbed === 'function') {
              let timer;
              await Promise.race([live.steerAbsorbed(), new Promise(resolve => { timer = setTimeout(resolve, STEER_ABSORB_WAIT_MS); })]);
              clearTimeout(timer);
            }
            return delivered;
          };
          const ensureMcp = async () => {
            endpoint ??= await options.providerOpenSessionMcp({
              signal: lifetime.signal,
              executeTool: (name, args, toolOptions) => {
                const turn = currentTurn;
                if (!turn) throw new Error('No active companion turn');
                turn.signal.throwIfAborted();
                // AGY's MCP client aborts any single tool call at 3 minutes. Keeping bash's ~60s
                // foreground auto-detach enabled prevents long commands from hitting that ceiling
                // while preserving timeout as the detached process's kill deadline.
                let effectiveArgs = args;
                if (name === 'bash' && args && typeof args === 'object' && !Array.isArray(args) && args.wait_for_exit) {
                  const { wait_for_exit: _ignored, ...rest } = args;
                  effectiveArgs = rest;
                }
                return deliverToAgy(turn, name, turn.executeTool(name, effectiveArgs, {
                  ...toolOptions,
                  signal: toolOptions?.signal ? AbortSignal.any([turn.signal, toolOptions.signal]) : turn.signal,
                }));
              },
              deferredInvoker: true,
              nativeRead,
              alwaysLoad: resolveAgyAlwaysLoad({
                isSession,
                nativeRead,
                scheduled: Boolean(scheduled),
                goalActive,
                contextTools: context.tools,
              }),
            });
            return {
              name: isSession ? 'rubato_session' : 'rubato_companion',
              command: proxyNode,
              args: [fileURLToPath(new URL('./agy-stdio-proxy.mjs', import.meta.url))],
              env: [
                { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
                { name: 'RUBATO_SESSION_MCP_URL', value: endpoint.url },
                { name: 'RUBATO_SESSION_MCP_BEARER', value: endpoint.headers[0].value },
              ],
            };
          };
          const openConnection = async (resumeSessionId, forkTarget) => {
            for (let attempt = 0; attempt < 2; attempt += 1) {
              const mcp = await ensureMcp();
              try {
                return await open({
                  account: selected,
                  scheduled,
                  ordinary,
                  nativeRead,
                  effort: requestedEffort,
                  cwd: options.providerExecCwd,
                  systemPrompt,
                  mcp,
                  signal,
                  ...(forkTarget
                    ? { forkSessionId: forkTarget.sessionId, forkMessageId: forkTarget.messageId }
                    : { sessionId: resumeSessionId }),
                  slotId: owner,
                  speedStore,
                  speedStateDir,
                  now,
                });
              } catch (error) {
                // Empty model catalog recovery (#48887): discard offline/empty worker and retry once.
                if (error instanceof EmptyAgyModelCatalogError && attempt === 0 && !signal.aborted) {
                  closeConnection();
                  await abortableDelay(emptyCatalogRetryMs, signal);
                  continue;
                }
                throw error;
              }
            }
          };
          try {
            stream.push({ type: 'start', partial: output });
            let textIndex;
            let thinkingIndex;
            const closeText = () => {
              if (textIndex !== undefined) {
                stream.push({ type: 'text_end', contentIndex: textIndex, content: output.content[textIndex].text, partial: output });
                textIndex = undefined;
              }
            };
            const closeThinking = () => {
              if (thinkingIndex !== undefined) {
                stream.push({ type: 'thinking_end', contentIndex: thinkingIndex, content: output.content[thinkingIndex].thinking, partial: output });
                thinkingIndex = undefined;
              }
            };
            if (forkRequest) {
              try {
                if (connection && typeof connection.fork === 'function') {
                  const forked = await connection.fork({
                    sessionId: forkRequest.sessionId,
                    messageId: forkRequest.messageId,
                    effort: requestedEffort,
                    signal,
                  });
                  state = { ...state, owner, key, sessionId: forked.sessionId };
                } else {
                  connection = await openConnection(undefined, forkRequest);
                  liveKey = key;
                  state = { ...state, owner, key, sessionId: connection.sessionId };
                }
              } catch (error) {
                if (signal.aborted) throw error;
                console.error(
                  `companion-agy: official session/fork failed (${error instanceof Error ? error.message : String(error)}); ` +
                  'falling back to fresh session/new',
                );
                forkRequest = undefined;
                state = undefined;
                closeConnection();
                prompt = transcriptPrompt(context.messages, undefined);
                connection = await openConnection(undefined);
                liveKey = key;
                state = { owner, key, sessionId: connection.sessionId };
              }
            } else if (!connection) {
              connection = await openConnection(state?.sessionId);
              liveKey = key;
              state = { ...state, owner, key, sessionId: connection.sessionId };
            } else if (requestedEffort && typeof connection.setEffort === 'function') {
              await connection.setEffort(requestedEffort);
            }
            // Reconnects and forks can select a different prompt than the local tail.
            // Check the actual blocks before marking this input as submitted.
            assertRequestWireBytes({ sessionId: connection.sessionId, prompt });
            // Persist before dispatch: a crash after a side effect must not
            // cause this same input to be submitted again on reconnect.
            const { forkMessageId: _prevForkMessageId, ...pendingState } = state;
            save({ ...pendingState, ...(nativeRead ? { nativeRead } : {}), submitted: input,
              steeredMessageIds: [...steeredIds].slice(-64), phase: 'pending' });
            if (nativeRead && sessionManager) sessionManager[AUDIO_CLIPS] = new Set();
            currentTurn = { executeTool, signal: turnSignal, closeText, closeThinking };
            drainWatch = setInterval(() => {
              // A result just returned still has to reach AGY before its turn is cancelled.
              if (drained || toolsRunning > 0 || now() - toolsIdleSince < DRAIN_SETTLE_MS || !drainGate()?.draining) return;
              drained = true;
              drainStop.abort(new Error('Rubato is restarting'));
            }, drainCheckMs);
            drainWatch.unref?.();
            let lastAgentMessageId;
            const handleUpdate = (update) => {
              if (nativeRead && (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update')) {
                if (update.sessionUpdate === 'tool_call' && update.kind === 'read') {
                  closeThinking();
                  closeText();
                }
                observeRead(update);
                return;
              }
              if (update?.sessionUpdate === 'usage_update' && Number.isFinite(update.used)) {
                midTurnUsage = {
                  used: update.used,
                  ...(Number.isFinite(update.size) ? { size: agyEffectiveContextWindow(update.size) } : {}),
                };
                inFlightDeltaTokens = 0;
                inFlightDeltaBytes = 0;
                return;
              }
              if (update?.sessionUpdate === 'agent_message_chunk' && typeof update.messageId === 'string' && update.messageId.trim()) {
                lastAgentMessageId = update.messageId.trim();
              }
              if (update.content?.type !== 'text') return;
              if (update.sessionUpdate === 'agent_thought_chunk') {
                receivedOutputInTurn = true;
                addInFlight(update.content.text);
                closeText();
                if (thinkingIndex === undefined) {
                  thinkingIndex = output.content.length;
                  output.content.push({ type: 'thinking', thinking: '', timestamp: now() });
                  stream.push({ type: 'thinking_start', contentIndex: thinkingIndex, partial: output });
                }
                output.content[thinkingIndex].thinking += update.content.text;
                stream.push({ type: 'thinking_delta', contentIndex: thinkingIndex, delta: update.content.text, partial: output });
                flushLive(false);
                return;
              }
              if (update.sessionUpdate !== 'agent_message_chunk') return;
              receivedOutputInTurn = true;
              addInFlight(update.content.text);
              closeThinking();
              if (textIndex === undefined) {
                textIndex = output.content.length;
                output.content.push({ type: 'text', text: '', timestamp: now() });
                stream.push({ type: 'text_start', contentIndex: textIndex, partial: output });
              }
              output.content[textIndex].text += update.content.text;
              stream.push({ type: 'text_delta', contentIndex: textIndex, delta: update.content.text, partial: output });
            };
            const hadCompletedSameModel = state?.completedModel === selected.model;
            let retriedAuth = false;
            let retried404 = false;
            let dispatchPrompt = prompt;
            const retryPrompt = () => (receivedOutputInTurn ? [{ type: 'text', text: 'continue' }] : prompt);
            while (true) {
              try {
                try {
                  await connection.prompt({ prompt: dispatchPrompt, signal, onUpdate: handleUpdate, authorizeRead });
                } finally {
                  await settleReads();
                }
                if (!turnSignal.aborted && (drained || rolloverRequested)) break;
                const hasVisibleResult = output.content.some(block => block.type === 'toolCall' || (block.type === 'text' && block.text.trim()));
                // Silent empty completion near token expiry (#48319): recycle and resume once.
                if (!hasVisibleResult && !retriedAuth && !signal.aborted && state?.sessionId &&
                    Number.isFinite(connection.startedAt) && now() - connection.startedAt >= AGY_EMPTY_RETRY_MIN_AGE_MS) {
                  retriedAuth = true;
                  closeConnection();
                  connection = await openConnection(state.sessionId);
                  liveKey = key;
                  dispatchPrompt = retryPrompt();
                  continue;
                }
                break;
              } catch (error) {
                if (!turnSignal.aborted && (drained || rolloverRequested)) break;
                // 401 / UNAUTHENTICATED hourly OAuth token refresh race (#47350): restart worker & resume once.
                if (!retriedAuth && !signal.aborted && state?.sessionId && isAgyAuthExpiryError(error)) {
                  retriedAuth = true;
                  closeConnection();
                  connection = await openConnection(state.sessionId);
                  liveKey = key;
                  dispatchPrompt = retryPrompt();
                  continue;
                }
                // Follow-up turn transient first-call 404 on proven unchanged model (#47296): resume once.
                if (!retried404 && !signal.aborted && state?.sessionId &&
                    (receivedOutputInTurn || hadCompletedSameModel) && isAgyTransient404Error(error)) {
                  retried404 = true;
                  if (connection.closed) {
                    closeConnection();
                    connection = await openConnection(state.sessionId);
                    liveKey = key;
                  }
                  dispatchPrompt = retryPrompt();
                  continue;
                }
                throw error;
              }
            }
            closeThinking();
            closeText();
            if (drained) {
              save({ ...saved, phase: 'drained' });
              closeConnection();
              // With tools done the reply stands as it is (an aborted reply would be dropped from the
              // context and leave its tool results orphaned); without any, the aborted reply is what
              // the next engine's resume continues from.
              if (!output.content.some(block => block.type === 'toolCall')) {
                throw Object.assign(new Error('Rubato restarted during this turn; it continues after the restart.'), { drained: true });
              }
            } else if (rolloverRequested) {
              const used = Number.isFinite(connection.usage?.used) ? connection.usage.used : midTurnUsage?.used;
              const rawSize = Number.isFinite(connection.usage?.size) && connection.usage.size > 0
                ? connection.usage.size
                : midTurnUsage?.size;
              const size = Number.isFinite(rawSize) && rawSize > 0 ? agyEffectiveContextWindow(rawSize) : undefined;
              if (Number.isFinite(used)) {
                if (size) model.contextWindow = size;
                output.usage = {
                  ...cost,
                  input: used,
                  totalTokens: used,
                  ...(size ? { contextWindow: size } : {}),
                  cost: { ...cost, total: 0 },
                };
              }
              closeConnection();
              save({
                ...saved,
                completedModel: selected.model,
                phase: 'ready',
                ...(lastAgentMessageId ? { forkMessageId: lastAgentMessageId } : {}),
              });
            } else {
            if (Number.isFinite(connection.usage?.used)) {
              const used = connection.usage.used;
              const size = Number.isFinite(connection.usage?.size) && connection.usage.size > 0
                ? agyEffectiveContextWindow(connection.usage.size)
                : undefined;
              if (size) {
                model.contextWindow = size;
              }
              output.usage = {
                ...cost,
                input: used,
                totalTokens: used,
                ...(size ? { contextWindow: size } : {}),
                cost: { ...cost, total: 0 },
              };
            }
            if (!output.content.some(block => block.type === 'toolCall' || (block.type === 'text' && block.text.trim()))) {
              throw new Error('Antigravity ended the turn without a response or a Rubato tool call.');
            }
            save({
              ...saved,
              completedModel: selected.model,
              phase: 'ready',
              ...(lastAgentMessageId ? { forkMessageId: lastAgentMessageId } : {}),
            });
            }
          } catch (error) {
            // Keep a healthy AGY process alive after a clean user cancellation so the next turn or
            // rewind reuses it without spawning a fresh process or triggering fake restart notices.
            if (!options.signal?.aborted || !connection || connection.closed) {
              closeConnection();
            }
            throw error;
          } finally {
            clearInterval(drainWatch);
            currentTurn = undefined;
            if (sessionManager) delete sessionManager[IN_FLIGHT_CONTEXT_USAGE];
            if (sessionManager) delete sessionManager[ON_WINDOW_ROLLOVER_SCHEDULED];
            if (sessionManager?.[AUDIO_CLIPS]) {
              const clips = sessionManager[AUDIO_CLIPS];
              delete sessionManager[AUDIO_CLIPS];
              await Promise.allSettled([...clips].map(remove => remove()));
            }
            await clearLive();
          }
          finishTurn();
          stream.push({ type: 'done', reason: 'stop', message: output });
          stream.end(output);
        })().catch(error => {
          finishTurn();
          output.stopReason = options.signal?.aborted || error?.drained ? 'aborted' : 'error';
          output.errorMessage = error.message;
          stream.push({ type: 'error', reason: output.stopReason, error: output });
          stream.end(output);
        });
        return stream;
      },
    },
  };
}
