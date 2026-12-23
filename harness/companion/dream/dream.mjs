// Dream reads the active conversation into broad canonical pages and dated timelines.
// Only selected scenes or an over-budget resident page need a second, voice-focused pass.
// Hand-registered homes keep their private one-job plan unless they opt into Gardener.
//
// Nothing here reaches Segno's conversation (intent companion-segno, user item bfe3d27d): the dream is
// a print-mode engine process with its own session folder under dream/runs, it gets file tools only,
// and no code path here calls the engine's wake or notice. Segno meets the result through these files
// and its resident memory piece on its next prompt. Segno's session files are only read.
//
// The child works on a copy of the home's memory/, notes/ and prompt/ under dream/runs/<id>/home and
// never commits. When it is done, only its own places (memory/ and notes/held.md) come back to the
// live home, merged three ways with whatever Segno or the user wrote meanwhile, and the runner commits
// exactly those files (home.mjs commitOwned), the way Roo's dream hands its own paths to
// commit-owned.sh. The user's prompt/ is never written: a child that edits it changes only its copy,
// and the run counts as partial. A child that fails brings nothing home.
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, closeSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cp, rm } from 'node:fs/promises';
import { defaultDreamModels } from '../providers.mjs';
import { isAgyModelId, runAgyAcpTurn } from '../../../packages/model-core/src/agy-acp-run.mjs';
import { resolveStandaloneNodeForChild } from '../../rubato-pi/src/select-node.mjs';
import { StringDecoder } from 'node:string_decoder';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SESSION_MESSAGE_TYPE as SESSION_MESSAGE, SYSTEM_ANCHOR } from '../../pi-runtime/features/session-link/message.mjs';
import { originOf, sourceText } from '../../rubato-pi/src/context-notes/continuity.mjs';
import { NOTE_ENTRY } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { companionDefaultsDir } from '../../rubato-pi/src/system-prompt.mjs';
import { isRestartContinuation } from '../answer-check.mjs';
import { COMPANION_ENTRY, memoryPiecePath, readPieces, readProfile, readState, renderProfile } from '../companion.mjs';
import { field, frontmatter } from '../canonicals.mjs';
import { usesGardener, usesProductTexts } from '../registry.mjs';
import { continuityTurns, freshManual, gardenerPlan, recordHash, retainedGarden, timelines, writeChunks } from './gardener.mjs';
import { REPLY_TOOL, SAY_TOOL, accountHome, commitOwned, landsInside, ensureHomeRepo, localDate, searchSegnoMemory, segnoPaths, segnoSearchEnv } from '../home.mjs';
import { recordComponentHealth } from '../health.mjs';
import { resolveMsearchExec } from '../../msearch/msearch.mjs';
import { requestSharedMemory, shareRoute } from '../../msearch/src/authority.mjs';

/** Re-indexes Segno's memory for its search (home.mjs searchSegnoMemory); the engine's service passes it. */
export const reindexSegnoMemory = (env) => searchSegnoMemory('', { index: true, env });

/** Where the questions Segno's search must keep answering live (Roo tests/memory-search-golden.json). */
export const SEARCH_CASES = 'memory/search-golden.json';
const searchCasesPath = env => JSON.parse(env.RUBATO_COMPANION_LAYOUT || '{}').searchCases || SEARCH_CASES;

/**
 * One search for the weekly check: msearch's structured results on Segno's channel, logged nowhere
 * (Roo's golden check sets ROO_RECALL_LOG=0: a test is not a recall).
 */
export function searchSegnoJson(query, limit, env) {
  const spec = resolveMsearchExec(env.MSEARCH_BIN || 'msearch', ['--json', '-a', '-k', String(limit), query], {
    env: { ...segnoSearchEnv(env), ROO_RECALL_LOG: '0' },
  });
  const out = execFileSync(spec.command, spec.args, {
    cwd: segnoPaths(env).memory, env: spec.env, encoding: 'utf8', timeout: 120_000,
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...(spec.shell ? { shell: true } : {}) });
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [];
}

/** Roo's eval default: five results per case unless the case says otherwise (memory-search-eval.py --limit). */
export const SEARCH_CHECK_LIMIT = 5;

/** Roo's result_matches: every expected field is a substring of the result's field. */
const searchMatches = (result, expected) => Object.entries(expected ?? {}).every(([key, value]) => String(result?.[key] ?? '').includes(String(value)));
const list = (value) => (Array.isArray(value) ? value : []);

/**
 * One case as Roo's evaluate_cases judges it: `expected_empty`, `expected_any` in the top `top_k`,
 * `expected_first` and `forbidden_first` on the first result, `forbidden` in the top `top_k`,
 * `min_results` and `max_results`, over `result_limit` results.
 */
export function judgeSearchCase(item, results) {
  const topK = Number.isInteger(item?.top_k) ? item.top_k : SEARCH_CHECK_LIMIT;
  const top = results.slice(0, topK);
  let passed = true;
  if (item?.expected_empty) passed = results.length === 0;
  if (list(item?.expected_any).length) passed = passed && top.some((result) => item.expected_any.some((want) => searchMatches(result, want)));
  if (list(item?.expected_first).length) passed = passed && results.length > 0 && item.expected_first.some((want) => searchMatches(results[0], want));
  if (list(item?.forbidden_first).length) passed = passed && (results.length === 0 || !item.forbidden_first.some((want) => searchMatches(results[0], want)));
  if (list(item?.forbidden).length) passed = passed && !top.some((result) => item.forbidden.some((want) => searchMatches(result, want)));
  if (item && 'min_results' in item) passed = passed && results.length >= Number(item.min_results);
  if (item && 'max_results' in item) passed = passed && results.length <= Number(item.max_results);
  return passed;
}

// Older entity cases also check the source, section kind and canonical name.
// The current index returns the path and heading instead. Restore metadata from
// the hit itself, never from the expected answer or by relaxing the comparison.
function entityHit(home, hit) {
  const rel = hit?.rel_path;
  if (typeof rel !== 'string' || !/^memory\/entities\/(?!aliases\.md$)[^/\\]+\.md$/.test(rel)) return hit;
  const file = path.join(home, rel);
  if (!landsInside(home, file)) return hit;
  const text = readRaw(file);
  if (!text) return hit;
  const canonical = field(frontmatter(text), 'canonical') || path.basename(rel, '.md');
  const heading = String(hit.section ?? '').split(' › ', 1)[0].trim();
  const subtype = ['지금', '사실', '사실 / 프로필', '프로필', 'Now'].includes(heading) ? 'entity_current'
    : ['이야기', '결', 'Story'].includes(heading) ? 'entity_story' : undefined;
  return { source: 'memory/entity', subtype, canonical, ...hit };
}

/**
 * Roo's Sunday search check (scripts/memory-golden-check.sh, memory-search-eval.py), judged as Roo
 * judges (judgeSearchCase). Segno's cases are its own, in memory/search-golden.json (Roo's format,
 * paths as the search reports them, under memory/). With no cases the check says so; without the live
 * search (a sandbox) it says it was not run.
 */
export function weeklySearchCheck(home, search, env = process.env) {
  const casesPath = searchCasesPath(env);
  let cases;
  try { cases = JSON.parse(readFileSync(path.join(home, casesPath), 'utf8')).cases; } catch { cases = undefined; }
  if (!Array.isArray(cases) || cases.length === 0) return { status: 'no-cases' };
  if (!search) return { status: 'not-run', reason: 'not the live home', total: cases.length };
  const failures = [];
  for (const item of cases) {
    const topK = Number.isInteger(item?.top_k) ? item.top_k : SEARCH_CHECK_LIMIT;
    const resultLimit = Number.isInteger(item?.result_limit) ? item.result_limit : Math.max(SEARCH_CHECK_LIMIT, topK);
    let results;
    try {
      results = search(String(item?.query ?? ''), resultLimit);
      if (Array.isArray(results) && usesGardener(env) && !usesProductTexts(env))
        results = results.map(hit => entityHit(home, hit));
    }
    catch (error) { return { status: 'error', reason: String(error?.message ?? error).split('\n')[0], total: cases.length }; }
    if (!judgeSearchCase(item, Array.isArray(results) ? results : [])) failures.push(item?.name ?? item?.query);
  }
  return { status: failures.length ? 'failed' : 'passed', passed: cases.length - failures.length, total: cases.length,
    ...(failures.length ? { failures } : {}) };
}

/** Roo's dream runs at 04:07 (launchd com.roo.cron.memory); Segno's starts at or after it, once a day. */
export const DREAM_AT = Object.freeze({ hour: 4, minute: 7 });
/**
 * The models a companion dream runs on: the dream ladder the user set (`memory.dream.models` in
 * ~/.rubato/rubato.jsonc, which Settings › Memory writes; the file's `[senpi]` section wins, as it does
 * for the engine's own dream), else no override. `config` is that file as written, so the schema's
 * default ladder never stands in for the user's choice; `ladder` turns entries into rungs
 * (packages/rubato-runtime src/dream/ladder.ts dreamLadder); a reasoning level outside `levels`
 * (config-core REASONING_LEVELS) leaves the rung on the model's own level.
 */
export function companionDreamModels(config, ladder, levels = []) {
  const models = config?.['[senpi]']?.memory?.dream?.models ?? config?.memory?.dream?.models;
  const entries = (Array.isArray(models) ? models : [])
    .filter((entry) => typeof entry === 'string' || typeof entry?.model === 'string')
    .map((entry) => (typeof entry === 'string' || levels.includes(entry.reasoning) ? entry : { model: entry.model }));
  return entries.length ? ladder(entries) : [];
}
/**
 * How often each part of the dream comes due (Roo maintainer_preflight.py): a little under 24, 48 and
 * 168 hours, so a dream that starts a few minutes earlier than yesterday's does not skip a day.
 */
export const CADENCE_HOURS = Object.freeze({ distill: 20, selfReview: 44, cleanup: 160 });
/** What a first dream reads back, and how far the mistake sweep walks into the past per dream. */
const FIRST_LOOKBACK_DAYS = 7;
const BACKLOG_DAYS = 7;
export const TRANSCRIPT_BUDGET_CHARS = 250_000;
/** Roo's dream run gives the model an hour and a half (scripts/dream-run.sh). */
export const CHILD_TIMEOUT_MS = 90 * 60_000;
/** A lock older than this belongs to a dream that died without cleaning up. */
const STALE_LOCK_MS = 2 * 60 * 60_000;
/** Supervised extraction/snapshot child timeout. */
export const WORKER_CHILD_TIMEOUT_MS = 5 * 60_000;
/** Reduced lookback window (hours) used for the single same-day retry after a worker crash. */
export const REDUCED_LOOKBACK_HOURS = 24;
export const DREAM_PHASES = Object.freeze(['export', 'plan', 'child', 'bring-home', 'index']);
const WORKER_CHILD_SCRIPT = fileURLToPath(new URL('./worker-child.mjs', import.meta.url));
const LIVE_LOCK_TOKENS = new Set();
const LOCK_TOKENS_BY_KEY = new Map();
/** Explicit allowlist of non-secret env keys safe to pass to worker-child.mjs. */
const WORKER_ENV_ALLOWLIST = new Set([
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'TMPDIR', 'TEMP', 'TMP',
  'PATH', 'Path', 'PATHEXT', 'LANG', 'LC_ALL', 'TZ',
  'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC', 'WINDIR', 'APPDATA', 'LOCALAPPDATA',
  'MSEARCH_STATE_DIR',
  'RUBATO_HOME',
  'RUBATO_COMPANION_HOME',
  'RUBATO_COMPANION_ID',
  'RUBATO_COMPANION_LAYOUT',
  'RUBATO_COMPANION_PROMPT_FILES',
  'RUBATO_COMPANION_SEARCH_PATHS',
  'RUBATO_COMPANION_SEARCH_EXCLUDE',
  'RUBATO_PI_CODING_AGENT_DIR',
  'PI_CODING_AGENT_DIR',
]);

export function sanitizeWorkerEnv(env = {}) {
  const clean = {};
  if (!env || typeof env !== 'object') return clean;
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string') continue;
    if (WORKER_ENV_ALLOWLIST.has(key) || key.startsWith('RUBATO_COMPANION_DREAM_')) {
      clean[key] = value;
    }
  }
  return clean;
}
const DAY_MS = 24 * 60 * 60_000;
const INSTRUCTIONS = path.join(import.meta.dirname, 'dream.md');
/**
 * What the dream may change: its memory, and Segno's notes (Roo's dream sweeps notes/당김.md and
 * notes/now.md for self-diagnosis and adds to the held list). The user's prompt/ never comes home.
 */
export const WRITABLE = (rel) => rel.startsWith('memory/') || rel.startsWith('notes/');
/** The resident memory piece and Roo's guard over it (scripts/memory-core-guard.py). */
const RESIDENT = 'memory/MEMORY.md';
const PROTECTED_SECTIONS = new Set(['Words to remember', '잊으면 안 되는 말들']);
const QUOTE = /"[^"\n]+"|“[^”\n]+”/g;
/** Count Unicode code points, including newlines, independent of any earlier size. */
export const MEMORY_GUARD = Object.freeze({ targetChars: 5_000 });
const DATE_FILE = /^(\d{4}-\d{2}-\d{2})\.md$/;
/**
 * On macOS and Linux the engine may run from launchd or a service manager with a bare PATH; the
 * dream's shell still needs git, rg, himalaya and khal. Windows keeps its own Path as it is.
 */
export const FALLBACK_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
/** Counts characters like the guard, for the dream to run with the engine's own node on any machine. */
const COUNT_CHARS = path.join(import.meta.dirname, 'count-chars.mjs');

/** The environment's PATH key: Windows spells it Path, and a copied env object is case-sensitive. */
function pathKey(env, platform) {
  if (platform !== 'win32') return 'PATH';
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'Path';
}

/** The directories the dream's shell searches for commands. */
export function searchPath(env, platform = process.platform) {
  const value = env[pathKey(env, platform)];
  return value || (platform === 'win32' ? '' : FALLBACK_PATH);
}

export function dreamPaths(env = process.env) {
  const dir = path.join(segnoPaths(env).home, 'dream');
  return { dir, state: path.join(dir, 'state.json'), lock: path.join(dir, 'dream.lock'), runs: path.join(dir, 'runs'),
    log: path.join(dir, 'log'), checks: path.join(dir, 'checks.json') };
}

export function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return undefined; }
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, file);
}

/** Roo's state/maintenance.json: when each part of the dream last covered its ground. */
export function readDreamState(env = process.env) {
  const value = readJson(dreamPaths(env).state);
  return value && typeof value === 'object' ? value : {};
}

/** A moment on the local clock with its offset: 2026-10-21T04:07:00+09:00, the way Roo writes RUN_AT. */
export function localIso(at) {
  const date = new Date(at);
  const pad = (value) => String(Math.trunc(Math.abs(value))).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  return `${localDate(at)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${offset >= 0 ? '+' : '-'}${pad(offset / 60)}:${pad(offset % 60)}`;
}

const hm = (at) => { const date = new Date(at); return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`; };

/** ISO week label, YYYY-WNN, for the Sunday look back. */
export function isoWeek(at) {
  const date = new Date(at);
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((day - yearStart) / DAY_MS + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function addDays(date, days) {
  const [year, month, day] = date.split('-').map(Number);
  return localDate(new Date(year, month - 1, day + days, 12).getTime());
}

function dreamTimeOn(at) {
  const date = new Date(at);
  date.setHours(DREAM_AT.hour, DREAM_AT.minute, 0, 0);
  return date.getTime();
}

/**
 * Whether the dream should start now. Once a local day, from 04:07 on (a Mac asleep at 04:07 dreams
 * when the engine next runs that day, as launchd catches up a missed calendar job), only while the
 * companion is on, and never while Segno's conversation is in a turn: its sleep is a turn, and so is
 * any answer it is writing. A busy Segno only delays the dream; the dream never waits on it.
 */
export function dreamDue({ at, state = {}, enabled, busy }) {
  if (!enabled) return { due: false, reason: 'the companion is off' };
  if (at < dreamTimeOn(at)) return { due: false, reason: `before ${String(DREAM_AT.hour).padStart(2, '0')}:${String(DREAM_AT.minute).padStart(2, '0')}` };
  const today = localDate(at);
  const retryPending = state.crashRetryPending?.date === today && state.crashRetryDate !== today;
  if (state.lastAttemptDate === today && !retryPending) return { due: false, reason: 'already dreamed today' };
  if (busy) return { due: false, reason: 'Segno is in a turn' };
  return retryPending ? { due: true, retry: true } : { due: true };
}

function blockDue(lastAt, hours, at, manual) {
  const last = Date.parse(lastAt ?? '');
  if (manual || !Number.isFinite(last)) return { lastAt: lastAt ?? null, due: true, elapsedH: Number.isFinite(last) ? round1((at - last) / 3_600_000) : null };
  const elapsed = (at - last) / 3_600_000;
  return { lastAt, due: elapsed >= hours, elapsedH: round1(elapsed) };
}
const round1 = (value) => Math.round(value * 10) / 10;

/** The dated record files in one folder: { date, file, mtimeMs }, oldest first. */
function datedFiles(dir) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  return names.map((name) => DATE_FILE.exec(name)?.[1]).filter(Boolean).sort()
    .map((date) => { const file = path.join(dir, `${date}.md`); return { date, file, mtimeMs: statSync(file).mtimeMs }; });
}

/**
 * Weekly storytelling and the rolling record sweep are independent of structural
 * maintenance. Private plans retain their original block contract unless opted in.
 */
export function planDream({ at, state = {}, env = process.env, manual = false }) {
  const paths = segnoPaths(env);
  const blocks = state.blocks ?? {};
  const today = localDate(at);
  const since = Date.parse(blocks.distill?.lastAt ?? '');
  const firstDay = addDays(today, -FIRST_LOOKBACK_DAYS);
  const fresh = (entry) => (Number.isFinite(since) ? entry.mtimeMs > since : entry.date >= firstDay) && entry.date <= today;
  const daily = datedFiles(paths.memory);
  const diary = datedFiles(paths.diary);
  const relative = (file) => path.relative(paths.home, file).split(path.sep).join('/');
  const garden = usesGardener(env);
  const handwritten = entry => {
    if (!fresh(entry) || !landsInside(paths.home, entry.file)) return false;
    if (!garden) return true;
    const text = readRaw(entry.file);
    return state.gardener?.editedRecords?.[relative(entry.file)] !== recordHash(text) && Boolean(freshManual(text).trim());
  };
  const common = {
    runAt: localIso(at), runDate: today, runHm: hm(at), manual,
    raw: { daily: daily.filter(handwritten).map(entry => relative(entry.file)), diary: diary.filter(handwritten).map(entry => relative(entry.file)) },
    transcript: null,
    previous: { lastRunAt: state.lastRunAt ?? null, lastStatus: state.lastStatus ?? null, lastRunId: state.lastRunId ?? null },
  };
  const distill = blockDue(blocks.distill?.lastAt, CADENCE_HOURS.distill, at, manual);
  const selfReview = blockDue(blocks.selfReview?.lastAt, CADENCE_HOURS.selfReview, at, manual);
  const cleanup = blockDue(blocks.cleanup?.lastAt, CADENCE_HOURS.cleanup, at, manual);
  const days = [...new Set([...daily, ...diary].map((entry) => entry.date))].sort();

  // Roo's sweep: the days since the last sweep through yesterday, then a week further into the past.
  const yesterday = addDays(today, -1);
  const cleanedThrough = blocks.cleanup?.cleanedThrough;
  const newFrom = cleanedThrough ? addDays(cleanedThrough, 1) : addDays(yesterday, -(BACKLOG_DAYS - 1));
  const newRange = days.filter((date) => date >= newFrom && date <= yesterday);
  const backlogTop = blocks.cleanup?.cleanedBacklogThrough ? addDays(blocks.cleanup.cleanedBacklogThrough, -1) : addDays(newFrom, -1);
  // Walk recorded days in a sparse home so a week with no diary never stalls
  // the historical sweep. Private plans retain their calendar-week ranges.
  const backlog = garden ? days.filter(date => date <= backlogTop).slice(-BACKLOG_DAYS)
    : days.filter((date) => date <= backlogTop && date >= addDays(backlogTop, -(BACKLOG_DAYS - 1)));
  const ranges = { cleanedThrough: cleanedThrough ?? null, cleanedBacklogThrough: blocks.cleanup?.cleanedBacklogThrough ?? null, newRange, backlog };
  const week = isoWeek(at);
  const sunday = new Date(at).getDay() === 0;
  if (garden) {
    const dated = [...daily, ...diary].filter(entry => landsInside(paths.home, entry.file));
    const sweepDays = new Set([...newRange, ...backlog]);
    const files = cleanup.due ? dated.filter(entry => sweepDays.has(entry.date)).map(entry => relative(entry.file)) : [];
    const due = sunday && blocks.weekly?.week !== week;
    const weekFiles = due ? dated.filter(entry => entry.date >= addDays(today, -6) && entry.date <= today)
      .map(entry => relative(entry.file)) : [];
    return { ...common, job: 'evidence', maintenance: gardenerPlan(env, state), isoWeek: week,
      weekly: { due, file: relative(path.join(paths.memory, 'weekly', `${week}.md`)), files: weekFiles },
      cleanup: { ...ranges, due: cleanup.due, files } };
  }

  return {
    ...common,
    sunday, isoWeek: week,
    blocks: { distill, selfReview, cleanup },
    cleanup: ranges,
  };
}

// ── Segno's conversation, read only ─────────────────────────────────────────────────────────────

function agentDirOf(env) {
  const pinned = env.RUBATO_PI_CODING_AGENT_DIR;
  return pinned && pinned.trim() ? pinned : path.join(accountHome(env), '.rubato-pi', 'agent');
}

const real = (file) => { try { return realpathSync(file); } catch { return path.resolve(file); } };

/** Whether a session file carries the companion marker; it is written right after the header. */
function isSegno(file, id = 'segno') {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, read).toString('utf8').split('\n').slice(1, 40).some((line) => {
      try {
        const entry = JSON.parse(line);
        return entry?.type === 'custom' && entry.customType === COMPANION_ENTRY && (entry.data?.id ?? 'segno') === id;
      } catch { return false; }
    });
  } finally { closeSync(fd); }
}

function firstLine(file) {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, read).toString('utf8').split('\n', 1)[0];
  } finally { closeSync(fd); }
}

/**
 * Segno's session files: the conversations the engine keeps in Segno's home that are Segno itself
 * (marked as the companion when created, companion.mjs COMPANION_ENTRY), flat or in a per-folder
 * directory. Another conversation opened in the same folder (a helper, a lead started there) is not
 * Segno and is not read: its words would be heard as Segno's. The dream's own session lives under
 * dream/runs, outside the engine's sessions, so a dream never reads itself.
 */
export function segnoSessionFiles(env = process.env) {
  const root = path.join(agentDirOf(env), 'sessions');
  const home = real(segnoPaths(env).home);
  const files = [];
  const consider = (file) => {
    try {
      const header = JSON.parse(firstLine(file));
      if (header?.type === 'session' && typeof header.cwd === 'string' && real(header.cwd) === home
        && isSegno(file, env.RUBATO_COMPANION_ID || 'segno')) files.push(file);
    } catch { /* not a session file */ }
  };
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return files; }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isFile() && entry.name.endsWith('.jsonl')) consider(full);
    else if (entry.isDirectory()) {
      for (const nested of readdirSync(full)) if (nested.endsWith('.jsonl')) consider(path.join(full, nested));
    }
  }
  return files.sort();
}

/**
 * What Segno said to the user, as the dream hears it. Everything Segno writes in a turn is its own
 * monologue; the user hears only what it sends with `reply` or says aloud with `say` (home.mjs
 * REPLY_TOOL, SAY_TOOL; Roo's telegram_reply and its voice), so those words exist only as the calls'
 * arguments. Older sessions said it with
 * tell_user or the telegram_* tools, read the same way.
 */
const LEGACY_SAYING = 'tell_user';
const isSaying = (name) => name === REPLY_TOOL || name === SAY_TOOL || name === LEGACY_SAYING || name.startsWith('telegram_');

/**
 * What Segno said to the user through tool calls. In a turn Rubato's clock opened these calls are the
 * only place its words to the user exist, so the dream hears them as Segno's own words.
 */
function sentOf(content, outcomes = new Map(), deliveredOnly = false) {
  if (!Array.isArray(content)) return '';
  return content.filter((block) => block?.type === 'toolCall' && typeof block.name === 'string' && isSaying(block.name))
    .map((block) => {
      const args = block.arguments ?? {};
      const said = [args.text, args.voice_text && args.voice_text !== args.text ? `(음성) ${args.voice_text}` : '']
        .filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim());
      if (Array.isArray(args.files) && args.files.length) said.push(`(파일) ${args.files.map((file) => path.basename(String(file))).join(', ')}`);
      if (typeof args.emoji === 'string') said.push(`(반응) ${args.emoji}`);
      if (!said.length) return '';
      const to = typeof args.to === 'string' || typeof args.to === 'number' ? ` → ${args.name ?? args.to}` : '';
      // Only a call the tool answered without error reached the user; the rest are attempts.
      const outcome = outcomes.get(block.id);
      if (deliveredOnly && (!outcome || outcome.isError)) return '';
      const mark = outcome === undefined ? ' 확인 안 됨' : outcome.isError ? ' 안 감' : '';
      return `[${block.name}${to}${mark}] ${said.join('\n')}`;
    }).filter(Boolean).join('\n\n');
}
const textOf = (content) => typeof content === 'string' ? content.trim()
  : Array.isArray(content) ? content.filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text.trim()).filter(Boolean).join('\n\n') : '';

/**
 * What was said in Segno's conversation after `sinceMs`, oldest first, as the dream reads it: the
 * user's words (app or messenger), Segno's own words, what other conversations and people sent, and a
 * one-line mark where Rubato's clock woke it. Tool calls, tool output and thinking are left out. The
 * files are only read. Returns the text, how many lines of talk it holds, and the newest moment it
 * covers; when the budget runs out the rest waits for the next dream.
 */
/** Streams a JSONL file line-by-line in fixed chunks so huge session logs do not OOM the worker heap. */
function forEachJsonlLine(file, visit, chunkBytes = 512 * 1024) {
  const fd = openSync(file, 'r');
  const buf = Buffer.allocUnsafe(chunkBytes);
  const decoder = new StringDecoder('utf8');
  let carry = '';
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, chunkBytes, null);
      if (n <= 0) break;
      carry += decoder.write(buf.subarray(0, n));
      let start = 0;
      for (;;) {
        const nl = carry.indexOf('\n', start);
        if (nl === -1) break;
        const line = carry.slice(start, nl);
        if (line.trim()) visit(line);
        start = nl + 1;
      }
      carry = start > 0 ? carry.slice(start) : carry;
    }
    carry += decoder.end();
    if (carry.trim()) visit(carry);
  } finally { closeSync(fd); }
}

// Walk from the last journal entry, not the last *message*. Keep links even across old,
// filtered or custom entries, but never retain the full journal (often 250MB+).
function activeBranch(file, project) {
  const nodes = new Map();
  const linear = [];
  let leaf;
  forEachJsonlLine(file, line => {
    let entry;
    try { entry = JSON.parse(line); } catch { return; }
    if (!entry || entry.type === 'session') return;
    const value = project(entry);
    if (typeof entry.id === 'string') {
      nodes.set(entry.id, { parentId: entry.parentId, value });
      if (entry.parentId !== undefined) leaf = entry.id;
    }
    if (leaf === undefined && value) linear.push(value);
  });
  if (leaf === undefined) return linear; // Legacy journals without parent links.
  const branch = [];
  while (nodes.has(leaf)) {
    const { parentId, value } = nodes.get(leaf);
    nodes.delete(leaf); // A corrupt cycle must not hang the export.
    if (value) branch.push(value);
    leaf = parentId;
  }
  return branch.reverse();
}

/** Keeps only the fields `describe()` reads so retained candidates stay tiny even on 250MB+ journals. */
function slimTranscriptEntry(entry) {
  if (entry?.type === 'message') {
    const role = entry.message?.role;
    if (role === 'user') {
      const { rubatoOrigin, rubatoAppText } = entry.message;
      const legacy = rubatoOrigin === undefined && rubatoAppText === undefined;
      if ((!legacy && originOf(entry, { companion: true }) !== 'human') || isRestartContinuation(entry.message)) return;
      const text = sourceText(entry).trim();
      if (!text || text === SYSTEM_ANCHOR) return;
      // Direct clients explicitly mark a person but have no original app input to verify.
      return { type: 'message', message: { role, content: text, direct: rubatoAppText === null } };
    }
    if (role === 'assistant') {
      const content = entry.message?.content;
      if (typeof content === 'string') {
        const text = content.trim();
        return text ? { type: 'message', message: { role: 'assistant', content: text } } : undefined;
      }
      if (!Array.isArray(content)) return undefined;
      const kept = content.filter((b) => (b?.type === 'text' && typeof b.text === 'string' && b.text.trim())
        || (b?.type === 'toolCall' && typeof b.name === 'string' && isSaying(b.name)));
      return kept.length ? { type: 'message', message: { role: 'assistant', content: kept } } : undefined;
    }
    return undefined;
  }
  if (entry?.type === 'custom_message' && entry.customType === SESSION_MESSAGE) {
    return { type: entry.type, customType: entry.customType, details: entry.details, content: entry.content };
  }
  return undefined;
}

export function exportTranscript(files, sinceMs, { budgetChars = TRANSCRIPT_BUDGET_CHARS, garden = false, untilMs = Infinity } = {}) {
  const items = [];
  for (const file of files) {
    // How each tool call ended (its toolResult), so a reply that failed is not heard as said.
    let sequence = 0;
    const branch = activeBranch(file, entry => {
      sequence++;
      const message = entry?.message;
      if (entry?.type === 'message' && message?.role === 'toolResult' && typeof message.toolCallId === 'string') {
        return { toolCallId: message.toolCallId, isError: message.isError === true };
      }
      const at = typeof message?.timestamp === 'number' ? message.timestamp : Date.parse(entry?.timestamp ?? '');
      if (!Number.isFinite(at) || at <= sinceMs || at > untilMs) return;
      const slim = slimTranscriptEntry(entry);
      if (slim) return { at, entry: slim, origin: `${path.basename(file)}#${entry.id ?? sequence}` };
    });
    const outcomes = new Map();
    for (const row of branch) if (row.toolCallId !== undefined) outcomes.set(row.toolCallId, row);
    for (const { at, entry, origin } of branch) {
      if (!entry) continue;
      const item = describe(entry, outcomes, garden);
      if (item && (!garden || item.text)) items.push({ at, origin, ...item });
    }
  }
  items.sort((a, b) => a.at - b.at);
  const heading = '# 깨어 있던 대화\n';
  const typedRanges = [];
  const turns = [];
  const parts = [];
  let used = 0;
  let messages = 0;
  let coveredThrough;
  let truncated = false;
  for (const item of items) {
    const day = localDate(item.at);
    const text = item.mark ? `\n— ${day} ${hm(item.at)} ${item.mark}\n` : `\n### ${day} ${hm(item.at)} ${item.who}\n\n${item.text}\n`;
    // The mark is a moment, so lines sharing the moment of the last one read go together even past
    // the budget: a cut between them would either lose the rest or read the same lines forever.
    if (parts.length && used + text.length > budgetChars && item.at !== coveredThrough) { truncated = true; break; }
    if (garden) turns.push({ id: `t${turns.length + 1}`, origin: item.origin, date: day, time: hm(item.at),
      at: item.at, speaker: item.speaker ?? 'other', who: item.who, text: item.text });
    // Preserve provenance before rendering. A quote alone can omit the turn's voice marker.
    if (item.user && !/\[voice\]|\u2063/i.test(item.text)) {
      const end = heading.length + used + text.length - 1;
      typedRanges.push([end - item.text.length, end]);
    }
    parts.push(text);
    used += text.length;
    if (!item.mark) messages += 1;
    coveredThrough = item.at;
  }
  return { markdown: heading + parts.join(''), typedRanges, messages, coveredThrough, truncated, ...(garden ? { turns } : {}) };
}

function describe(entry, outcomes, garden) {
  if (entry?.type === 'message') {
    const role = entry.message?.role;
    const text = role === 'assistant' ? [!garden && textOf(entry.message?.content), sentOf(entry.message?.content, outcomes, garden)].filter(Boolean).join('\n\n')
      : textOf(entry.message?.content);
    if (!text) return undefined;
    if (role === 'user') return { who: entry.message.direct ? '사용자' : '사용자 (앱)', text, speaker: 'user', user: !entry.message.direct };
    if (role === 'assistant') return { who: '나', text, speaker: 'assistant' };
    return undefined;
  }
  if (entry?.type !== 'custom_message' || entry.customType !== SESSION_MESSAGE) return undefined;
  const details = entry.details ?? {};
  const text = typeof details.text === 'string' ? details.text.trim() : textOf(entry.content);
  if (details.kind === 'wake') return { mark: `Rubato 시계가 깨움 (${details.what ?? 'wake'})` };
  if (details.kind === 'channel') {
    const from = details.from ?? {};
    const user = originOf(entry, { companion: true }) === 'messenger';
    return { who: user ? `사용자 (${from.channel})` : `${from.name ?? '다른 사람'} (${from.channel ?? '메신저'})`, text,
      speaker: user ? 'user' : 'other', user: user && typeof details.text === 'string' };
  }
  if (!text) return undefined;
  const from = details.from?.title ?? details.from?.sessionId ?? '다른 대화';
  return { who: `${details.kind === 'notice' ? '알림' : '메시지'} · ${from}`, speaker: 'other',
    text: !garden && text.length > 1200 ? `${text.slice(0, 1200)} …` : text };
}

// ── the run ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The dream's system prompt: who Segno is (its pieces as the user keeps them, without the tools piece:
 * the dream has none of those tools), its resident memory when the composer does not already carry it,
 * then the dream's own instructions. Roo's dream likewise carries SOUL, IDENTITY, USER, MEMORY and
 * COMPANION above its instruction.
 */
/**
 * The terms the dream noticed in the user's own words (dream.md, after the dream) go to the shared
 * user memory's inbox (`<memory root>/agents/user.shared/runtime/inbox/<companion>-<run>.json`), in
 * the shape a project dream's observations take; the user dream keeps them in its dictation
 * vocabulary (packages/rubato-runtime src/user-memory). The local write stays synchronous;
 * a shared write resolves only after the host has received it.
 */
export function forwardDictationTerms(file, { env = process.env, runId, at = new Date(), typedTurns = [] } = {}) {
  const text = readText(file);
  if (!text) return 0;
  const companion = env.RUBATO_COMPANION_ID || 'segno';
  const seenAt = new Date(at).toISOString();
  const found = [];
  for (const line of text.split('\n')) {
    let value;
    try { value = JSON.parse(line); } catch { continue; }
    const term = typeof value?.term === 'string' ? value.term.replace(/\s+/g, ' ').trim() : '';
    if (!term || term.length > 60 || /[<>]/.test(term) || found.some((entry) => entry.term === term)) continue;
    const quote = typeof value.quote === 'string' && value.quote.trim() ? value.quote.trim() : undefined;
    if (!quote?.includes(term) || !typedTurns.some(turn => turn.includes(quote))) continue;
    found.push({ claim: `The user says "${term}"`, term, typed: true, quote, project: companion, runId, seenAt, kind: 'session' });
    if (found.length >= 30) break;
  }
  if (!found.length) return 0;
  const home = accountHome(env);
  const root = env.RUBATO_MEMORY_HOME?.trim() ? path.resolve(home, env.RUBATO_MEMORY_HOME) : path.join(home, '.rubato', 'memory');
  if (shareRoute(root, root)?.mode === 'client') {
    // Only vocabulary leaves the companion. Not the quote from its conversation,
    // profile name, run path, resident memory, private journal or any of its files.
    return requestSharedMemory(root, root, { op: 'dream-terms', terms: found.map(({ term }) => ({ term, typed: true })) })
      .then(result => result.count);
  }
  const inbox = path.join(root, 'agents', 'user.shared', 'runtime', 'inbox');
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(inbox, `${companion}-${runId}.json`), JSON.stringify(found, null, 2) + '\n', { mode: 0o600 });
  return found.length;
}

export function composeDreamPrompt({ env = process.env, defaultsDir = companionDefaultsDir(env), instructions, job } = {}) {
  const garden = !instructions && usesGardener(env);
  const pieces = readPieces({ defaultsDir, env }).filter(piece => garden
    ? ['soul', 'identity', 'user', 'memory'].includes(piece.id)
    : piece.id !== 'tools' && piece.id !== 'delivery');
  const profile = readProfile(env);
  const parts = pieces.map((piece) => renderProfile(piece.personalText ?? piece.defaultText, profile, env, piece.id)).filter((text) => text?.length > 0);
  if (!pieces.some((piece) => piece.id === 'memory')) {
    const memory = readText(memoryPiecePath(env));
    if (memory) parts.push(memory);
  }
  // A job's own instructions (the docs job's dream/docs.md) are the product's for every companion.
  if (instructions) { parts.push(readFileSync(instructions, 'utf8').trim()); return parts.join('\n\n'); }
  if (garden) {
    // A private single-pass result (blocks) cannot drive timeline or scene validation.
    const contract = job === 'continuity' ? path.join(import.meta.dirname, 'continuity.md') : INSTRUCTIONS;
    parts.push(readFileSync(contract, 'utf8').trim()
      .replaceAll('{{searchPrefix}}', () => env.RUBATO_COMPANION_SEARCH_PATHS ? 'memory/' : '')
      .replace('{{searchCases}}', () => searchCasesPath(env)));
  } else {
    if (!env.RUBATO_COMPANION_DREAM_INSTRUCTIONS)
      throw new TypeError('A registered companion needs its own dream instructions');
    parts.push(readFileSync(env.RUBATO_COMPANION_DREAM_INSTRUCTIONS, 'utf8').trim());
  }
  return parts.join('\n\n');
}

/** A file's text exactly as the guard counts it (readText trims). */
function readRaw(file) {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}

export function readText(file) {
  try { return readFileSync(file, 'utf8').trim(); } catch { return ''; }
}

/** The resident memory piece starts from Rubato's default frame the first time the dream needs it. */
export function seedResidentMemory({ env = process.env, defaultsDir = companionDefaultsDir(env) } = {}) {
  const file = memoryPiecePath(env);
  if (existsSync(file)) return false;
  if (!usesProductTexts(env))
    throw new TypeError('The registered resident memory is missing; refusing another companion’s seed');
  const frame = readText(path.join(defaultsDir, 'memory.pi.md'));
  if (!frame) return false;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, frame + '\n', { flag: 'wx', mode: 0o600 });
  return true;
}

/** The parts of the home the dream works on, copied for it: its memory, its notes and who it is. */
const COPIED = Object.freeze(['memory', 'notes', 'prompt']);

/** The bytes git reads to tell a binary file from text: a NUL among them means binary. */
const TEXT_SNIFF_BYTES = 8000;

/**
 * Whether `file` is text. The dream reads and writes words; screenshots, PDFs and other binaries
 * under notes/ ran to hundreds of MB a night (2026-11-13: 534MB for Segno, 190MB for Roo), so they
 * are neither copied nor brought home, and the live file stays as it is.
 */
function isText(file) {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(TEXT_SNIFF_BYTES);
    return !head.subarray(0, readSync(fd, head, 0, TEXT_SNIFF_BYTES, 0)).includes(0);
  } finally { closeSync(fd); }
}

/** Bytes of every text file under the copied parts of `root`, keyed by home-relative path. */
export function snapshot(root, env = process.env) {
  const out = new Map();
  const walk = (current) => {
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && isText(full)) out.set(path.relative(root, full).split(path.sep).join('/'), readFileSync(full));
    }
  };
  const resident = path.relative(segnoPaths(env).home, memoryPiecePath(env)).split(path.sep).join('/');
  const parts = [...COPIED, resident, ...JSON.parse(env.RUBATO_COMPANION_DREAM_READ_PATHS || '[]'),
    ...JSON.parse(env.RUBATO_COMPANION_DREAM_WRITE_PATHS || '[]')];
  for (const part of new Set(parts)) {
    const full = path.join(root, part);
    if (!landsInside(root, full)) continue;
    try {
      if (statSync(full).isFile()) { if (isText(full)) out.set(part, readFileSync(full)); }
      else walk(full);
    } catch { /* a configured optional read path may not exist yet */ }
  }
  return out;
}

/** Writes `files` (a snapshot) under `root`. */
export function materialize(root, files) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const [rel, bytes] of files) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(root, rel), bytes, { mode: 0o600 });
  }
}

const same = (a, b) => (a === undefined && b === undefined) || (a !== undefined && b !== undefined && Buffer.compare(a, b) === 0);

/** A three-way text merge (git merge-file): what is live now, what the dream started from, what it wrote. */
function mergeText(live, base, dream, scratch) {
  const files = ['live', 'base', 'dream'].map((name) => path.join(scratch, name));
  writeFileSync(files[0], live);
  writeFileSync(files[1], base ?? Buffer.alloc(0));
  writeFileSync(files[2], dream);
  try { return execFileSync('git', ['merge-file', '-p', ...files], { stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return undefined; }
  finally { for (const file of files) rmSync(file, { force: true }); }
}

/**
 * Brings the dream's work home. Only the dream's own places (memory/ and notes/held.md) come back;
 * a change anywhere else (the user's prompt/, Segno's other notes) is reported and dropped. A file
 * nobody touched while the dream ran takes the dream's version; one Segno or the user wrote to
 * meanwhile is merged three ways, and a merge that conflicts keeps the live file and is reported.
 * A live file that cannot be written (locked with chflags uchg, or read-only) stays as it is and is
 * reported as guarded; it does not fail the run.
 */
export function bringHome({ home, base, dreamed, scratch, guard = () => undefined, writable = WRITABLE, mergedInto = {} }) {
  const applied = [];
  const refused = [];
  const conflicts = [];
  const guarded = [];
  const files = [...new Set([...base.keys(), ...dreamed.keys()])].sort();
  // Retire a page only after its successor has actually landed, including on a live conflict.
  files.sort((a, b) => Number(dreamed.has(b)) - Number(dreamed.has(a)));
  for (const rel of files) {
    const before = base.get(rel);
    const after = dreamed.get(rel);
    if (same(before, after)) continue;
    const file = path.join(home, rel);
    if (!writable(rel) || !landsInside(home, file)) { refused.push(rel); continue; }
    const live = existsSync(file) ? readFileSync(file) : undefined;
    if (same(live, after)) continue;
    if (!after && mergedInto[rel] && !applied.includes(mergedInto[rel])) { conflicts.push(rel); continue; }
    let next = after;
    if (!same(live, before)) {
      next = live !== undefined && after !== undefined ? mergeText(live, before, after, scratch) : undefined;
      if (next === undefined) { conflicts.push(rel); continue; }
    }
    const refusal = guard(rel, live, next);
    if (refusal) { guarded.push({ path: rel, ...refusal }); continue; }
    try {
      if (next === undefined) rmSync(file, { force: true });
      else { mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, next, { mode: 0o600 }); }
    } catch (error) {
      if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
      guarded.push({ path: rel, reason: 'locked: the live file cannot be written' });
      continue;
    }
    applied.push(rel);
  }
  return { applied, refused, conflicts, guarded };
}

/** Protect both the shipped heading and older homes, even during a partial migration. */
function protectedQuotes(text) {
  const counts = new Map();
  let protect = false;
  for (const line of text.split('\n')) {
    if (/^##\s+/.test(line)) protect = PROTECTED_SECTIONS.has(line.slice(2).trim());
    else if (protect) for (const quote of line.match(QUOTE) ?? []) counts.set(quote, (counts.get(quote) ?? 0) + 1);
  }
  return counts;
}

/** Refuse deletion, lost quotes, or a change that does not fit the resident budget. */
export function guardResidentMemory(before, after) {
  if (after === undefined) return { reason: 'MEMORY.md would be deleted' };
  const beforeText = before?.toString('utf8') ?? '';
  const afterText = after.toString('utf8');
  const kept = protectedQuotes(afterText);
  const missing = [...protectedQuotes(beforeText)].filter(([quote, count]) => (kept.get(quote) ?? 0) < count).map(([quote]) => quote);
  const allowedMaxChars = MEMORY_GUARD.targetChars;
  const afterChars = [...afterText].length;
  if (missing.length) return { reason: 'protected quote missing', missing };
  if (afterChars > allowedMaxChars) return { reason: `MEMORY.md exceeds its ${allowedMaxChars.toLocaleString('en-US')}-character budget`, afterChars, allowedMaxChars };
  return undefined;
}

/** Whether a process with this id is running (one owned by another user counts). */
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

function isLockOwnerAlive(held) {
  if (!held || typeof held !== 'object') return false;
  if (typeof held.token === 'string' && LIVE_LOCK_TOKENS.has(held.token)) return true;
  if (held.pid === process.pid) {
    // A lock carrying a token from the same PID that is absent from LIVE_LOCK_TOKENS belongs to a dead worker thread.
    return typeof held.token !== 'string';
  }
  return processAlive(held.pid);
}

/**
 * Takes the dream lock for a run that started at `at`. A lock is taken over only when it is old and
 * the process that holds it is gone, OR immediately when a v2 worker token / runId proves the
 * owning thread or process died.
 */
export function takeLock(file, at, { runId, token } = {}) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lockToken = typeof token === 'string' && token ? token : randomBytes(8).toString('hex');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const payload = { pid: process.pid, at, token: lockToken, ...(runId ? { runId } : {}) };
      writeFileSync(file, JSON.stringify(payload) + '\n', { flag: 'wx', mode: 0o600 });
      LIVE_LOCK_TOKENS.add(lockToken);
      LOCK_TOKENS_BY_KEY.set(`${file}\0${at}`, lockToken);
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const held = readJson(file);
      const hasV2Identity = typeof held?.token === 'string' || typeof held?.runId === 'string';
      const ownerAlive = isLockOwnerAlive(held);
      const staleByAge = Number.isFinite(held?.at) && at - held.at > STALE_LOCK_MS;
      const reclaimable = !ownerAlive && (hasV2Identity || staleByAge);
      if (!reclaimable) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}

/** Lets go of the lock this process took for the run that started at `at`, and of no one else's. */
export function releaseLock(file, at) {
  const key = `${file}\0${at}`;
  const token = LOCK_TOKENS_BY_KEY.get(key);
  if (token) {
    LIVE_LOCK_TOKENS.delete(token);
    LOCK_TOKENS_BY_KEY.delete(key);
  }
  const held = readJson(file);
  if (held?.pid === process.pid && held.at === at && (!token || !held.token || held.token === token)) {
    rmSync(file, { force: true });
  }
}

/**
 * Scans `<home>/dream/runs/<id>/run.json` for abandoned `running` runs whose owning thread or
 * process died. Marks each `crashed` at its last recorded phase, releases any matching stale lock
 * immediately (instead of waiting 2h STALE_LOCK_MS), schedules at most one reduced-lookback
 * same-day retry, and records the failure in `<home>/health.json`.
 */
export function recoverCrashedDreams({ env = process.env, now = Date.now } = {}) {
  const at = now();
  const paths = dreamPaths(env);
  let entries;
  try { entries = readdirSync(paths.runs, { withFileTypes: true }); } catch { return []; }
  const recovered = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const runDir = path.join(paths.runs, entry.name);
    const runFile = path.join(runDir, 'run.json');
    const run = readJson(runFile);
    if (!run || run.status !== 'running') continue;
    const ownerAlive = isLockOwnerAlive({ pid: run.pid, token: run.lockToken });
    if (ownerAlive) continue;
    const phase = typeof run.phase === 'string' && run.phase ? run.phase : 'unknown';
    const reason = `dream worker crashed during phase ${phase}`;
    const crashed = {
      ...run,
      status: 'crashed',
      crashedPhase: phase,
      finishedAt: localIso(at),
      reason,
    };
    writeJson(runFile, crashed);
    rmSync(path.join(runDir, 'home'), { recursive: true, force: true });
    rmSync(path.join(runDir, 'snapshot-base'), { recursive: true, force: true });
    for (const mode of ['export', 'snapshot', 'bring-home']) {
      rmSync(path.join(runDir, `worker-${mode}-req.json`), { force: true });
      rmSync(path.join(runDir, `worker-${mode}-res.json`), { force: true });
    }
    const held = readJson(paths.lock);
    if (held && (held.runId === run.runId || (run.lockToken && held.token === run.lockToken) || !isLockOwnerAlive(held))) {
      rmSync(paths.lock, { force: true });
    }
    recovered.push(crashed);
  }
  if (recovered.length) {
    recovered.sort((a, b) => String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')));
    const latest = recovered.at(-1);
    const today = localDate(at);
    const runDay = typeof latest.startedAt === 'string' ? latest.startedAt.slice(0, 10) : today;
    const state = readDreamState(env);
    const allowRetry = runDay === today && state.crashRetryDate !== today;
    writeJson(paths.state, {
      ...state,
      activeRunId: null,
      lastRunId: latest.runId,
      lastRunAt: latest.startedAt ?? state.lastRunAt,
      lastStatus: 'crashed',
      lastCrashedPhase: latest.crashedPhase,
      crashRetryPending: allowRetry
        ? { date: today, lookbackHours: REDUCED_LOOKBACK_HOURS, crashedRunId: latest.runId, phase: latest.crashedPhase }
        : null,
    });
    recordComponentHealth('dream', {
      ok: false,
      error: latest.reason,
      at,
      details: { runId: latest.runId, phase: latest.crashedPhase, status: 'crashed' },
    }, env);
  }
  return recovered;
}

export const DREAM_MESSAGE = 'Open the plan in DREAM_RUN_DIR/plan.json and carry out tonight’s dream.';

/** The child's argv: a print-mode engine run with file tools only and no extensions (Rubato's dream childArgs). */
export function childArgs(launch, { promptPath, sessionDir, rung, launchModel = (model) => model }) {
  return [...launch.prefixArgs, '-p', '--system-prompt', promptPath, '--tools', 'read,bash,edit,write', '--no-extensions',
    '--no-skills', '--no-prompt-templates', '--no-context-files', '--session-dir', sessionDir, '--model', launchModel(rung.model),
    ...(rung.thinking ? ['--thinking', rung.thinking] : []), DREAM_MESSAGE];
}

/** Runs the child with its output in a log; resolves to its exit code (null when it was stopped). */
export const spawnLogged = ({ command, args, cwd, env, logPath, timeoutMs }) => new Promise((resolve) => {
  const log = createWriteStream(logPath);
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
  child.on('error', (error) => log.write(`\nspawn error: ${String(error)}\n`));
  child.on('close', (code) => { clearTimeout(timer); log.end(); resolve({ code }); });
});

/** Default supervised child runner for worker-child.mjs (extraction / snapshot / bring-home). */
export const spawnWorkerChild = ({ command, args, cwd, env, logPath, timeoutMs = WORKER_CHILD_TIMEOUT_MS }) => new Promise((resolve) => {
  const log = createWriteStream(logPath, { flags: 'a' });
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
  child.on('error', (error) => log.write(`\nworker spawn error: ${String(error)}\n`));
  child.on('close', (code) => { clearTimeout(timer); log.end(); resolve({ code }); });
});

async function runWorkerTask({ mode, req, runDir, env, spawnWorker, timeoutMs }) {
  const reqPath = path.join(runDir, `worker-${mode}-req.json`);
  const resPath = path.join(runDir, `worker-${mode}-res.json`);
  const logPath = path.join(runDir, `worker-${mode}.log`);
  const safeReq = req && typeof req === 'object' && 'env' in req
    ? { ...req, env: sanitizeWorkerEnv(req.env) }
    : req;
  writeJson(reqPath, safeReq);
  rmSync(resPath, { force: true });
  const childEnvironment = {
    ...sanitizeWorkerEnv(process.env),
    ...(process.versions?.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  };
  try {
    const exit = await spawnWorker({
      command: process.execPath,
      args: [WORKER_CHILD_SCRIPT, mode, reqPath, resPath],
      cwd: runDir,
      env: childEnvironment,
      logPath,
      timeoutMs,
    });
    const res = readJson(resPath);
    if (exit?.code !== 0 || !res) {
      throw new Error(`dream worker-child (${mode}) failed: ${lastLine(logPath, exit?.code ?? null, res)}`);
    }
    return res;
  } finally {
    rmSync(reqPath, { force: true });
    rmSync(resPath, { force: true });
  }
}

/**
 * One dream over Segno's home. `launch` is how to start an engine child ({ command, prefixArgs, env });
 * `spawnChild` runs it (tests pass a fake that edits files the way a model would); `sessionFiles` lists
 * Segno's conversation files (a sandbox passes copies); `reindex` refreshes Segno's search index after
 * files came home. Search has one index per Mac, so only the live service passes it: a sandbox that
 * re-indexed would replace Segno's index with the sandbox's files. Returns the run
 * record, also kept at dream/runs/<runId>/run.json.
 *
 * The watermarks move only for what the dream covered: a part the child reports as done moves to this
 * run's time (the conversation to the newest moment it read), a skipped or failed part keeps its old
 * mark so the next dream reads the same ground again.
 */
export async function runCompanionDream({ env = process.env, launch, spawnChild = spawnLogged, models = defaultDreamModels(env),
  now = Date.now, manual = false, launchModel, childEnv = (value) => value, timeoutMs = CHILD_TIMEOUT_MS,
  workerTimeoutMs = WORKER_CHILD_TIMEOUT_MS, spawnWorker = spawnWorkerChild, runAgyChild, onPhase,
  defaultsDir = companionDefaultsDir(env), sessionFiles = () => segnoSessionFiles(env), reindex, search } = {}) {
  const at = now();
  const paths = dreamPaths(env);
  const home = segnoPaths(env).home;
  const resident = path.relative(home, memoryPiecePath(env)).split(path.sep).join('/');
  const garden = usesGardener(env);
  // Recover any abandoned running dream from a crashed worker before checking locks or state.
  recoverCrashedDreams({ env, now });
  const state = readDreamState(env);
  // Everything the dream writes for itself (state, lock, ledger, log, runs and the copy of the home)
  // stays inside the home too: a link anywhere on those paths runs nothing.
  const outward = [paths.state, paths.lock, paths.checks, path.join(paths.log, `${localDate(at)}.md`), path.join(paths.runs, 'run')]
    .find((target) => !landsInside(home, target));
  if (outward) return { status: 'failed', reason: `${outward} leads outside Segno's home through a link` };
  const runId = `dream-${localIso(at).replace(/[:+]/g, '-')}-${randomBytes(3).toString('hex')}`;
  const lockToken = randomBytes(8).toString('hex');
  if (!takeLock(paths.lock, at, { runId, token: lockToken })) return { status: 'busy', reason: 'another dream is running' };
  const runDir = path.join(paths.runs, runId);
  const outDir = path.join(runDir, 'out');
  const runFile = path.join(runDir, 'run.json');
  const today = localDate(at);
  const retryInfo = state.crashRetryPending?.date === today && state.crashRetryDate !== today ? state.crashRetryPending : null;
  const base = { runId, startedAt: localIso(at), manual, ...(retryInfo ? { retry: true, lookbackHours: retryInfo.lookbackHours ?? REDUCED_LOOKBACK_HOURS } : {}) };
  let record;
  let currentPhase = 'export';
  const markPhase = async (phase) => {
    currentPhase = phase;
    writeJson(runFile, { ...base, status: 'running', phase, pid: process.pid, lockToken, updatedAt: localIso(now()) });
    if (onPhase) await onPhase(phase, { runId, runDir, runFile });
  };
  try {
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    // Write pre-work running ledger BEFORE heavy work or state mutations so crashes are observable.
    await markPhase('export');
    // Today counts as tried from here on: a failure does not start the model again every minute.
    writeJson(paths.state, {
      ...state,
      activeRunId: runId,
      lastAttemptDate: today,
      ...(retryInfo ? { crashRetryDate: today, crashRetryPending: null } : {}),
    });
    ensureHomeRepo(env);
    seedResidentMemory({ env, defaultsDir });

    const plan = planDream({ at, state, env, manual });
    // Never pull the transcript cursor past unread turns, even on a reduced-budget crash retry.
    const markOf = (block) => Date.parse(state.blocks?.[block]?.lastAt ?? '');
    const since = garden ? state.gardener?.through ?? markOf('distill') : markOf(plan.blocks.selfReview.due ? 'selfReview' : 'distill');
    const defaultSince = Number.isFinite(since) ? since : at - FIRST_LOOKBACK_DAYS * DAY_MS;
    const lookbackHours = retryInfo?.lookbackHours ?? REDUCED_LOOKBACK_HOURS;
    const sinceMs = retryInfo && !garden ? Math.max(defaultSince, at - lookbackHours * 3_600_000) : defaultSince;
    const budgetChars = retryInfo ? Math.floor(TRANSCRIPT_BUDGET_CHARS / 2) : TRANSCRIPT_BUDGET_CHARS;
    const files = sessionFiles();
    const transcriptPath = path.join(runDir, 'transcript.md');
    const workNotesPath = path.join(runDir, 'work-notes.md');
    const exported = await runWorkerTask({
      mode: 'export',
      req: { env, files, sinceMs, budgetChars, transcriptPath, workNotesPath, garden, untilMs: garden ? at : undefined },
      runDir,
      env,
      spawnWorker,
      timeoutMs: workerTimeoutMs,
    });
    const transcript = exported.transcript;
    const original = transcript.typedRanges?.length ? readFileSync(transcriptPath, 'utf8') : '';
    const typedTurns = (transcript.typedRanges ?? []).map(([start, end]) => original.slice(start, end));
    if (transcript.messages > 0) {
      plan.transcript = transcriptPath;
      plan.transcriptFor = garden ? 'evidence' : plan.blocks.selfReview.due ? 'selfReview' : 'voice';
    }

    await markPhase('plan');
    // The seen-mail ledger is the run's copy; it comes home only with the held list it feeds (Roo
    // writes both in one run), so a dream that fails or cannot bring held.md home sees the mail again.
    const checksFile = path.join(runDir, 'checks.json');
    const initialChecks = existsSync(paths.checks) ? readFileSync(paths.checks) : undefined;
    plan.checks = { mail: commandExists('himalaya', env), calendar: commandExists('khal', env), file: checksFile };
    plan.workNotes = exported.workNotes;
    plan.layout = Object.fromEntries(['resident', 'held', 'status', 'diary', 'memory'].map(key =>
      [key, path.relative(home, segnoPaths(env)[key]).split(path.sep).join('/')]));
    if (garden) plan.layout.searchCases = searchCasesPath(env);
    plan.dated = hasDatedItems(home, env);
    plan.recall = recallCandidates(env, at);
    const countNodeBin = await resolveStandaloneNodeForChild(env).catch(() => null);
    plan.memoryGuard = residentGuardPlan(readRaw(memoryPiecePath(env)), resident, { nodeBin: countNodeBin });
    const legacySweep = !garden && (plan.sunday || (plan.blocks.cleanup.due &&
      (plan.cleanup.newRange.length > 0 || plan.cleanup.backlog.length > 0)));
    // A blank first week has no story to tell. A quiet Sunday after an active week still does.
    if (garden && !plan.weekly.files.length && !plan.transcript) plan.weekly.due = false;
    const evidenceDue = manual || plan.raw.daily.length || plan.raw.diary.length || plan.transcript || legacySweep ||
      plan.maintenance?.due || plan.weekly?.due || plan.cleanup.files?.length || plan.dated || plan.checks.mail || plan.checks.calendar;
    function checkSearch() {
      if (new Date(at).getDay() !== 0) return;
      const health = weeklySearchCheck(home, search && ((query, limit) => search(query, limit, env)), env);
      writeJson(paths.state, { ...readDreamState(env), weeklySearch: { at: localIso(at), ...health } });
      return health;
    }
    const nothingToDo = !evidenceDue && !plan.memoryGuard.overTarget;
    if (nothingToDo) {
      record = { ...base, status: 'noop', reason: 'nothing to do tonight' };
      if (garden && new Date(at).getDay() === 0 && !state.weeklySearch?.at?.startsWith(today)) {
        record.searchHealth = checkSearch();
      }
      return record;
    }
    // The dream works on its own copy of the home, so nothing it does lands in the live home until
    // the run is over, and then only its own places do (bringHome). Heavy snapshot/copy runs in
    // a supervised child process so the 512MB resident worker thread stays thin.
    const workHome = path.join(runDir, 'home');
    const baseDir = path.join(runDir, 'snapshot-base');
    await runWorkerTask({
      mode: 'snapshot',
      req: { env, home, workHome, baseDir },
      runDir,
      env,
      spawnWorker,
      timeoutMs: workerTimeoutMs,
    });

    await markPhase('child');
    const attempts = [];
    let lastLog;
    const turns = transcript.turns ?? [];
    const manualFiles = [...plan.raw.daily, ...plan.raw.diary];
    async function runJob(jobDir, jobPlan, rows, validate) {
      const runDir = jobDir;
      const workHome = path.join(runDir, 'home');
      const outDir = path.join(runDir, 'out');
      const checksFile = path.join(runDir, 'checks.json');
      const promptPath = path.join(runDir, 'system-prompt.md');
      const prompt = composeDreamPrompt({ env, defaultsDir, job: jobPlan.job });
      const attempt = model => ({ model, ...(garden ? { job: jobPlan.job } : {}) });
      mkdirSync(outDir, { recursive: true, mode: 0o700 });
      for (const [index, rung] of models.entries()) {
        // bringHome diffs the entire workbench, not result.changed. Never inherit a failed
        // attempt's edits, deletions, ledger or side outputs. Live edits still merge against base.
        if (index > 0) {
          await rm(workHome, { recursive: true, force: true });
          await cp(baseDir, workHome, { recursive: true });
          await rm(outDir, { recursive: true, force: true });
          mkdirSync(outDir, { mode: 0o700 });
          rmSync(checksFile, { force: true });
        }
        if (jobPlan.checks && initialChecks) writeFileSync(checksFile, initialChecks, { mode: 0o600 });
        if (garden) {
          jobPlan.chunks = writeChunks(runDir, rows);
          // Handwritten additions to a generated daily remain evidence in their own right.
          for (const file of jobPlan.raw?.daily ?? []) {
            const text = freshManual(readRaw(path.join(baseDir, file)));
            writeFileSync(path.join(workHome, file), text, { mode: 0o600 });
          }
        }
        writeFileSync(promptPath, prompt, { mode: 0o600 });
        writeJson(path.join(runDir, 'plan.json'), jobPlan);
        const logPath = path.join(runDir, `child-${index + 1}.log`);
        lastLog = logPath;
        let exit;
        if (isAgyModelId(rung.model)) {
          exit = await (runAgyChild ?? runAgyAcpTurn)({
            model: rung.model,
            thinking: rung.thinking,
            systemPrompt: readFileSync(promptPath, 'utf8'),
            message: DREAM_MESSAGE,
            cwd: workHome,
            env: childEnv(env),
            extraEnv: { SEGNO_HOME: workHome, COMPANION_HOME: workHome, DREAM_RUN_DIR: runDir, DREAM_OUT_DIR: outDir },
            addDirs: [workHome, runDir, outDir],
            tools: true,
            logPath,
            timeoutMs,
            clientName: 'rubato-companion-dream',
          });
        } else {
          let resolvedLaunch;
          try {
            resolvedLaunch = typeof launch === 'function' ? await launch() : launch;
          } catch (error) {
            attempts.push({ ...attempt(rung.model), ok: false, error: error instanceof Error ? error.message : String(error) });
            continue;
          }
          exit = await spawnChild({
            command: resolvedLaunch.command,
            args: childArgs(resolvedLaunch, { promptPath, sessionDir: path.join(runDir, `session-${index + 1}`), rung, launchModel }),
            cwd: workHome,
            env: workEnv(childEnv(env), { ...resolvedLaunch.env, SEGNO_HOME: workHome, COMPANION_HOME: workHome, DREAM_RUN_DIR: runDir, DREAM_OUT_DIR: outDir }),
            logPath, timeoutMs,
          });
        }
        const reported = readJson(path.join(outDir, 'result.json'));
        let invalid;
        if (exit.code === 0 && reported) {
          try {
            if (garden && reported.status !== 'done') throw new Error('Incomplete garden job');
            validate?.(reported);
            attempts.push({ ...attempt(rung.model), ok: true });
            return reported;
          } catch (error) { invalid = error.message; }
        }
        const errorText = exit.code === 0 && !reported
          ? 'child exited 0 without writing out/result.json'
          : (exit.error || lastLine(logPath, exit.code, reported));
        attempts.push({ ...attempt(rung.model), ok: false, error: invalid || errorText });
        rmSync(path.join(outDir, 'result.json'), { force: true });
      }
    }
    let rows = [], scenes = [], continuityHome;
    const result = garden && !evidenceDue ? { status: 'done' } : await runJob(runDir, plan, turns, garden ? report => {
      rows = timelines(turns, report, plan.layout);
      scenes = continuityTurns(turns, report);
      if (plan.maintenance.due && report.maintenance !== 'done') throw new Error('Missing maintenance report');
    } : undefined);
    let continuity;
    if (garden && result && (scenes.length || plan.memoryGuard.overTarget || result.tendResident === true)) {
      const dir = path.join(runDir, 'continuity');
      continuityHome = path.join(dir, 'home');
      await cp(baseDir, continuityHome, { recursive: true });
      continuity = await runJob(dir, { job: 'continuity', runAt: plan.runAt, runDate: plan.runDate,
        layout: plan.layout, memoryGuard: plan.memoryGuard, recall: result.tendResident === true ? plan.recall : [] }, scenes);
    }
    if (!result || (continuityHome && !continuity)) {
      record = { ...base, status: 'failed', reason: models.length ? 'every model failed; see child-*.log' : 'No connected Dream model. Connect a provider or configure Dream models.', attempts };
      return record;
    }

    await markPhase('bring-home');
    const { applied, refused, conflicts, guarded, audit, edits, editedRecords } = await runWorkerTask({
      mode: 'bring-home',
      req: { env, home, baseDir, workHome, runDir, resident, continuityHome,
        garden: garden ? { layout: plan.layout, turns, scenes, result, rows, maintenance: plan.maintenance, manual: manualFiles,
          workNotes: Boolean(plan.workNotes), recall: plan.recall, weekly: plan.weekly, cleanup: plan.cleanup } : undefined },
      runDir,
      env,
      spawnWorker,
      timeoutMs: workerTimeoutMs,
    });
    const message = oneLine(result.message) || `${plan.runDate} 꿈`;
    const commit = applied.length ? commitOwned(applied, `dream: ${message}`, { env }) : undefined;
    const blocks = garden ? { distill: 'done', continuity: continuity ? 'done' : 'skipped',
      weekly: plan.weekly.due ? 'done' : 'skipped', cleanup: evidenceDue && plan.cleanup.due ? 'done' : 'skipped',
      maintenance: plan.maintenance.due ? 'done' : 'skipped' } : result.blocks && typeof result.blocks === 'object' ? result.blocks : {};
    // An unchanged file never passes through the write guard. Don't report a
    // successful trim when the model left a legacy oversized file untouched.
    if (plan.memoryGuard.overTarget && !applied.includes(resident) && !guarded.some(item => item.path === resident)) {
      const afterChars = [...readRaw(memoryPiecePath(env))].length;
      const allowedMaxChars = plan.memoryGuard.allowedMaxChars;
      if (afterChars > allowedMaxChars) guarded.push({ path: resident, reason: 'MEMORY.md still needs trimming', afterChars, allowedMaxChars });
    }
    const partial = result.status !== 'done' || refused.length > 0 || conflicts.length > 0 || guarded.length > 0;
    // What did not come home (a conflict, or a change outside the dream's places) is not done: the
    // next dream reads the same ground again.
    // What did not come home is read again next night. A MEMORY.md the guard turned back is Roo's
    // failed compaction instead: the night counts, the piece stays as it was, and the run says why.
    // A file the dream wrote but the home could not take (locked) is not done either.
    const locked = guarded.filter((item) => String(item.reason).startsWith('locked')).map((item) => item.path);
    let terms = 0, sharedError;
    try {
      terms = await forwardDictationTerms(path.join(outDir, 'dictation-terms.jsonl'), { env, runId, at, typedTurns });
    } catch (error) {
      // Private work is home, but leave this input unread for the next dream.
      // Never substitute a local user inbox for the selected host.
      sharedError = String(error?.message ?? error);
    }
    const held = conflicts.length > 0 || refused.length > 0 || locked.length > 0 || Boolean(sharedError) ||
      (garden && guarded.some(item => item.path !== resident));
    if (!held) advance(env, { at, plan, blocks, result, edits, editedRecords,
      transcript: garden || plan.transcriptFor === 'selfReview' ? transcript : undefined });
    if (existsSync(checksFile) && ![...conflicts, ...refused, ...guarded.map(item => item.path)].includes(plan.layout.held)) {
      writeFileSync(paths.checks, readFileSync(checksFile), { mode: 0o600 });
    }

    await markPhase('index');
    // Roo's first step, done last here: what the dream wrote is searchable for Segno from now on.
    const index = applied.length && reindex ? firstLineOf(reindex(env)) : undefined;
    // Sunday: Roo's search check, recorded whether or not there was anything to check.
    const searchHealth = checkSearch();
    appendLog(paths.log, plan.runDate, [readText(path.join(outDir, 'log.md')), ...guarded.map(item => `- Not applied: ${item.path} (${item.reason})`), searchHealth && `- 검색 점검: ${describeSearchHealth(searchHealth, env)}`]
      .filter(Boolean).join('\n'), runId);
    record = { ...base, status: partial || held ? 'partial' : 'done', model: attempts.at(-1).model, attempts, blocks, changed: applied,
      ...(garden ? { edits, maintenance: plan.maintenance.reasons, audit } : {}),
      ...(sharedError ? { reason: sharedError } : {}),
      ...(refused.length ? { refused } : {}), ...(conflicts.length ? { conflicts } : {}), ...(guarded.length ? { guarded } : {}),
      ...(held ? { watermarks: 'held' } : {}), ...(index === undefined ? {} : { index }), ...(searchHealth ? { searchHealth } : {}),
      ...(terms ? { dictationTerms: terms } : {}),
      commit: commit ?? null,
      marker: lastLine(lastLog, 0) };
    return record;
  } catch (error) {
    record = { ...base, status: 'failed', phase: currentPhase, reason: String(error?.message ?? error) };
    return record;
  } finally {
    const finishedAt = now();
    record = { ...record, finishedAt: localIso(finishedAt) };
    try {
      mkdirSync(runDir, { recursive: true });
      // The copy of the home was the dream's workbench; what it wrote is home or reported by now, and
      // nothing reads it after the run. Left behind, it grew by a whole home every night.
      rmSync(path.join(runDir, 'home'), { recursive: true, force: true });
      rmSync(path.join(runDir, 'continuity', 'home'), { recursive: true, force: true });
      rmSync(path.join(runDir, 'snapshot-base'), { recursive: true, force: true });
      writeJson(runFile, record);
      writeJson(paths.state, {
        ...readDreamState(env),
        memoryGuard: undefined, // Retire the legacy baseline without touching any resident text.
        activeRunId: null,
        lastRunAt: base.startedAt,
        lastRunId: runId,
        lastStatus: record.status,
        lastAttemptDate: today,
      });
      const okStatus = record.status === 'done' || record.status === 'noop' || record.status === 'partial';
      recordComponentHealth('dream', {
        ok: okStatus,
        degraded: record.status === 'partial',
        error: okStatus ? (record.status === 'partial' ? 'dream completed partially' : null) : (record.reason || 'dream failed'),
        at: finishedAt,
        details: { runId, status: record.status },
      }, env);
    } finally { releaseLock(paths.lock, at); }
  }
}

/**
 * The home-relative paths a dream may bring home: memory/, notes/, the resident piece, and what a
 * registered companion lists as its dream's own (RUBATO_COMPANION_DREAM_WRITE_PATHS).
 */
export function dreamWritable(env = process.env) {
  const resident = path.relative(segnoPaths(env).home, memoryPiecePath(env)).split(path.sep).join('/');
  const extraWrites = JSON.parse(env.RUBATO_COMPANION_DREAM_WRITE_PATHS || '[]');
  return (rel) => WRITABLE(rel) || rel === resident || extraWrites.some((entry) => entry.endsWith('/') ? rel.startsWith(entry) : rel === entry);
}

/** What the guard will hold MEMORY.md to tonight, for the dream to see before it writes (plan.memoryGuard). */
export function residentGuardPlan(beforeText, resident = RESIDENT, { nodeBin, platform = process.platform, electron = process.versions?.electron } = {}) {
  const currentChars = [...beforeText].length;
  const execBin = nodeBin || process.execPath;
  const needsNodeMode = !nodeBin && Boolean(electron);
  const windows = platform === 'win32';
  const quote = value => `'${value.replaceAll("'", windows ? "''" : "'\\''")}'`;
  const prefix = windows ? `${needsNodeMode ? "$env:ELECTRON_RUN_AS_NODE='1'; " : ''}& ` : needsNodeMode ? 'ELECTRON_RUN_AS_NODE=1 ' : '';
  const countCommand = prefix + [execBin, COUNT_CHARS, resident].map(quote).join(' ');
  return { currentChars, allowedMaxChars: MEMORY_GUARD.targetChars,
    targetChars: MEMORY_GUARD.targetChars, overTarget: currentChars > MEMORY_GUARD.targetChars,
    countCommand,
    protectedQuotes: [...protectedQuotes(beforeText).keys()] };
}

function describeSearchHealth(health, env) {
  if (health.status === 'no-cases') return `검사할 사례 없음 (${searchCasesPath(env)})`;
  if (health.status === 'not-run') return `사례 ${health.total}개, 살아 있는 집이 아니라 안 돌림`;
  if (health.status === 'error') return `실패: ${health.reason}`;
  return `${health.passed}/${health.total} 통과${health.failures ? ` (놓침: ${health.failures.join(', ')})` : ''}`;
}

const firstLineOf = (text) => String(text ?? '').split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? '';

/**
 * What Segno looked up often in the last week (Roo maintainer_preflight.py recall_stats). msearch logs
 * every search in one recall log shared by every channel; each hit's key starts with its channel's
 * prefix (msearch_config.py KEY_PREFIX, `msearch:memory:channel:<id>:`), and Segno's channel is the
 * one its search runs on (home.mjs segnoSearchEnv). As in Roo: searches from the command line only,
 * one search counts a section once however many of its pieces came back, and a section is a
 * candidate when it was found on three different days; most days first, then most searches.
 */
export function recallCandidates(env, at) {
  const search = segnoSearchEnv(env);
  // A custom search corpus is rooted at home, so its hits already carry the folder.
  const prefixPath = usesGardener(env) && env.RUBATO_COMPANION_SEARCH_PATHS ? '' : 'memory/';
  const channel = String(search.MSEARCH_CHANNEL).replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || 'default';
  const prefix = search.MSEARCH_KEY_PREFIX || `msearch:memory:channel:${channel}:`;
  let raw;
  try { raw = readFileSync(path.join(search.MSEARCH_STATE_DIR, 'recall-log.jsonl'), 'utf8'); } catch { return []; }
  const grouped = new Map();
  for (const line of raw.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.caller !== 'cli') continue;
    const ts = Date.parse(entry.ts ?? '');
    if (!(at - ts <= 7 * DAY_MS)) continue;
    const found = new Set();
    for (const hit of Array.isArray(entry.hits) ? entry.hits : []) {
      if (!String(hit?.key ?? '').startsWith(prefix) || typeof hit.rel_path !== 'string' || typeof hit.section !== 'string') continue;
      found.add(`${hit.rel_path}\u0000${hit.section}`);
    }
    for (const key of found) {
      const stats = grouped.get(key) ?? { count: 0, days: new Set(), last: 0 };
      stats.count += 1;
      stats.days.add(localDate(ts));
      stats.last = Math.max(stats.last, ts);
      grouped.set(key, stats);
    }
  }
  return [...grouped].filter(([, stats]) => stats.days.size >= 3)
    .sort(([a, x], [b, y]) => y.days.size - x.days.size || y.count - x.count || a.localeCompare(b))
    .map(([key, stats]) => {
      const [relPath, section] = key.split('\u0000');
      return { path: prefixPath + relPath, section, count: stats.count, distinctDays: stats.days.size, lastHit: localIso(stats.last) };
    });
}

/** Whether a command is on the PATH the dream's shell will have. */
export function commandExists(name, env, platform = process.platform) {
  const delimiter = platform === 'win32' ? ';' : ':';
  const extensions = platform === 'win32'
    ? ['', ...String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  return searchPath(env, platform).split(delimiter).filter(Boolean).some((dir) => extensions.some((extension) => {
    try { return statSync(path.join(dir, `${name}${extension}`)).isFile(); } catch { return false; }
  }));
}

/** Something dated that may have passed: a line under the held list's dated part or the user's 예약된 것. */
function hasDatedItems(home, env = process.env) {
  const held = readText(segnoPaths(env).held);
  const dated = /^##\s+(?:Dated|날짜 있는 거)\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(held)?.[1] ?? '';
  if (dated.split('\n').some((line) => /^\s*[-*]\s+\S/.test(line))) return true;
  const booked = /예약된 것:?\s*(.*)$/m.exec(readText(path.join(home, 'memory', 'user.md')))?.[1]?.trim() ?? '';
  return booked !== '' && !/^없음/.test(booked);
}

/**
 * Segno's work notes (Roo's q, user item bfe3d27d), read-only for the dream: the latest text of each
 * note on the branch Segno's conversation is on now. The session journal is where notes live (the
 * engine's notes database is an archive that keeps a rewound branch's notes too), so the branch is
 * walked from the newest entry back to the start. Undefined when there are none.
 */
export function exportWorkNotes(env, target, files = segnoSessionFiles(env)) {
  const { sessionId } = readState(env);
  const file = files.find((candidate) => { try { return JSON.parse(firstLine(candidate))?.id === sessionId; } catch { return false; } });
  if (!file) return undefined;
  const branch = activeBranch(file, entry => {
    if (entry.type === 'custom' && entry.customType === NOTE_ENTRY) return { name: entry.data?.path, text: entry.data?.text };
  });
  const notes = new Map();
  for (const { name, text } of branch) {
    if (typeof name === 'string' && typeof text === 'string') notes.set(name, text);
  }
  const kept = [...notes].filter(([, text]) => text.trim()).sort(([a], [b]) => a.localeCompare(b));
  if (!kept.length) return undefined;
  writeFileSync(target, kept.map(([name, text]) => `## ${name}\n\n${text}\n`).join('\n'), { mode: 0o600 });
  return target;
}

/** The child's environment: its copy is its home, so the live home's override does not follow it. */
export function workEnv(env, extra, platform = process.platform) {
  // launchd starts the engine without a locale, and then a shell counts Korean in bytes.
  const locale = platform === 'win32' || env.LC_ALL || env.LC_CTYPE || env.LANG ? {} : { LANG: 'en_US.UTF-8' };
  const out = { ...env, [pathKey(env, platform)]: searchPath(env, platform), ...locale, ...extra };
  delete out.RUBATO_COMPANION_HOME;
  return out;
}

/** Moves each watermark the child covered. */
function advance(env, { at, plan, blocks, result, transcript, edits, editedRecords }) {
  const state = readDreamState(env);
  const next = { ...(state.blocks ?? {}) };
  const runAt = localIso(at);
  if (plan.maintenance) {
    // Transcript pagination needs milliseconds. Keep the handwritten-file watermark independent.
    state.gardener = { through: transcript.truncated ? transcript.coveredThrough : at,
      retained: plan.maintenance.due ? retainedGarden(env) : state.gardener?.retained, editedRecords,
      edits: plan.maintenance.due ? 0 : plan.maintenance.edits + edits };
  }
  if (blocks.distill === 'done') next.distill = { lastAt: runAt };
  if (blocks.selfReview === 'done') {
    const covered = transcript?.truncated && Number.isFinite(transcript.coveredThrough) ? localIso(transcript.coveredThrough) : runAt;
    next.selfReview = { lastAt: covered };
  }
  if (blocks.cleanup === 'done') {
    next.cleanup = { lastAt: runAt,
      cleanedThrough: !plan.maintenance && isDate(result.cleanedThrough) ? result.cleanedThrough : plan.cleanup.newRange.at(-1) ?? plan.cleanup.cleanedThrough,
      cleanedBacklogThrough: !plan.maintenance && isDate(result.cleanedBacklogThrough) ? result.cleanedBacklogThrough
        : plan.cleanup.backlog[0] ?? plan.cleanup.cleanedBacklogThrough };
  }
  if (blocks.weekly === 'done') next.weekly = { lastAt: runAt, week: plan.isoWeek };
  writeJson(dreamPaths(env).state, { ...state, blocks: next });
}

const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

function appendLog(dir, date, text, runId) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  appendFileSync(path.join(dir, `${date}.md`), `${text ? text : `## 꿈\n- 기록 없음 (${runId})`}\n\n`, { mode: 0o600 });
}

export function lastLine(file, code, result) {
  const text = readText(file);
  const line = text.split('\n').map((value) => value.trim()).filter(Boolean).at(-1);
  if (line) return line.length > 240 ? `${line.slice(0, 240)}…` : line;
  if (code === 0 && !result) return 'finished without writing result.json';
  return code === null ? 'stopped without output (timed out or killed)' : `exited with code ${code} and no output`;
}
