// Segno's own home: the two records it keeps and the notes it works in.
//
//   <companion home>/                      ~/.rubato/companion unless RUBATO_COMPANION_HOME moves it
//     settings.json state.json following.json messenger/ prompt/   Rubato's own files (unchanged)
//     notes/<name>.md                    Segno's working notes, no expiry
//     memory/YYYY-MM-DD.md               daily: facts, events, decisions, unfinished work
//     memory/diary/YYYY-MM-DD.md         diary: feelings, temperature, memorable exchanges, in its voice
//     memory/MEMORY.md                   the resident memory piece (the dream keeps it; companion.mjs reads it)
//     memory/status.md                   what Segno is tending now (Roo memory/현황.md)
//     memory/{user,self,us}.md, work/, entities/   canonical memory, raised by the dream (harness/companion/dream)
//     notes/held.md                      what the user handed over, held until its day
//     wake-wish.json                     when Segno wants to look in next, and why (Roo's wake wish)
//     mood.json                          the mood Segno fell asleep with (Roo state/last-mood.json)
//     seed-history.json                  the old-memory seeds already given out, so one does not come back soon
//     .gitignore, .git                   the home's history: memory/, notes/ and prompt/ only (Roo commit-owned.sh)
//     .rubato/rubato.jsonc               memory.agent = "segno": this folder's own memory store
//
// The method is Roo's (~/.claude/roo-channel/docs/architecture/memory.md, skills daily-logging and
// memory-map): conversation → daily/diary raw → canonical → resident. Only the method travels here;
// the persona and Roo's infrastructure do not.
//
// This file has no local imports on purpose. The same file is staged into the runtime build
// (pi-runtime/features/companion-home) so the companion's tools can write these records, where
// harness/companion is out of reach; anything it imported from beside itself would not follow.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, renameSync, appendFileSync, copyFileSync, unlinkSync, utimesSync } from 'node:fs';
import { readdir as readdirAsync, readFile as readFileAsync, stat as statAsync } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const HOME_HERE = path.dirname(fileURLToPath(import.meta.url));

export const SEARCH_SCOPES = Object.freeze(['own', 'rubato', 'user', 'all']);

export function normalizeSearchScope(scope) {
  const clean = typeof scope === 'string' ? scope.trim().toLowerCase() : '';
  return SEARCH_SCOPES.includes(clean) ? clean : 'own';
}

export function rubatoGlobalSearchEnv(env = process.env) {
  const next = { ...env, PYTHONUTF8: '1' };
  for (const key of ['MSEARCH_ROOT', 'MSEARCH_INCLUDE', 'MSEARCH_EXCLUDE', 'MSEARCH_CHANNEL', 'MSEARCH_INDEX']) {
    delete next[key];
  }
  return next;
}

function resolveSegnoMsearchInvocation(args, env, { platform = process.platform, globalMemory = false } = {}) {
  const searchEnv = globalMemory ? rubatoGlobalSearchEnv(env) : { ...segnoSearchEnv(env), PYTHONUTF8: '1' };
  const rawBin = (env.MSEARCH_BIN || env.RUBATO_MSEARCH_CLI || 'msearch').trim();
  const runNode = (script) => ({
    command: process.execPath,
    args: [script, ...args],
    env: process.versions?.electron ? { ...searchEnv, ELECTRON_RUN_AS_NODE: '1' } : searchEnv,
    shell: false,
  });
  if (/\.mjs$/i.test(rawBin)) return runNode(rawBin);
  if (rawBin === 'msearch') {
    const bundled = path.resolve(HOME_HERE, '..', 'msearch', 'msearch.mjs');
    if (existsSync(bundled)) return runNode(bundled);
  } else if (!/\.(exe|cmd|bat|com|ps1)$/i.test(rawBin) && existsSync(`${rawBin}.mjs`)) {
    return runNode(`${rawBin}.mjs`);
  }
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(rawBin)) {
    return { command: rawBin, args, env: searchEnv, shell: true };
  }
  return { command: rawBin, args, env: searchEnv, shell: false };
}

/** The store this folder writes to (memory.agent); the leads keep their own "rubato" store. */
export const SEGNO_MEMORY_AGENT = 'segno';

export const RECORD_KINDS = Object.freeze(['daily', 'diary', 'note', 'mood']);
export const NOTE_NAME = /^[a-z0-9][a-z0-9-]{0,60}$/;

// A Unix-style MSYS HOME is not the Windows profile seen by the desktop.
export function accountHome(env = process.env, platform = process.platform) {
  const home = env.HOME;
  if (home?.trim() && (platform !== 'win32' || /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(home))) return home;
  return env.USERPROFILE?.trim() ? env.USERPROFILE : homedir();
}

export function companionHomeFor(env = process.env) {
  if (env.RUBATO_COMPANION_HOME) return path.resolve(env.RUBATO_COMPANION_HOME);
  return path.join(accountHome(env), '.rubato', 'companion');
}

export function segnoPaths(env = process.env) {
  const home = companionHomeFor(env);
  const layout = JSON.parse(env.RUBATO_COMPANION_LAYOUT || '{}');
  const at = (key, fallback) => {
    const relative = layout[key] ?? fallback;
    if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..'))
      throw new TypeError(`Invalid companion layout: ${key}`);
    return path.join(home, relative);
  };
  const memory = at('memory', 'memory');
  return {
    home,
    notes: path.join(home, 'notes'),
    memory,
    diary: at('diary', path.relative(home, path.join(memory, 'diary'))),
    wake: path.join(home, 'wake-wish.json'),
    proactivePreferences: path.join(home, 'proactive-preferences.md'),
    proactiveHistory: path.join(home, 'recent-proactive.json'),
    morning: path.join(home, 'notes', 'for-morning.md'),
    mood: at('mood', 'mood.json'),
    held: at('held', 'notes/held.md'),
    status: at('status', path.relative(home, path.join(memory, 'status.md'))),
    resident: at('resident', 'memory/MEMORY.md'),
    seedHistory: path.join(home, 'seed-history.json'),
    messengerSent: path.join(home, 'messenger', 'sent.jsonl'),
    projectConfig: path.join(home, '.rubato', 'rubato.jsonc'),
    projectConfigDir: path.join(home, '.rubato'),
  };
}

/**
 * Whether writing `file` lands inside `home`. Segno links repository documents into its memory
 * (memory/ref/) to read them; a write at a linked path would go through the link into the
 * repository. The dream checks what it brings home with this, and Segno's own write tools check
 * every write (companion-home index.mjs). Every part of the path below the home is checked as it is on
 * disk: a link whose real place is outside the home refuses the write, and so does a link that points
 * nowhere yet (a dangling link would create its target wherever it points).
 */
export function landsInside(home, file) {
  const real = (target) => { try { return realpathSync(target); } catch { return path.resolve(target); } };
  const root = real(home);
  const rel = path.relative(home, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let current = home;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try { stat = lstatSync(current); } catch { return true; }
    if (!stat.isSymbolicLink()) continue;
    let target;
    try { target = realpathSync(current); } catch { return false; }
    if (target !== root && !target.startsWith(root + path.sep)) return false;
  }
  return true;
}

/** A local date as YYYY-MM-DD. */
export function localDate(at = Date.now()) {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** A local clock reading as HH:MM, the heading each entry carries. */
export function localTime(at = Date.now()) {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * Every file Segno's own code writes in its home goes through here: a path that would leave the home
 * through a link inside it (memory/ref links repository documents in; a record file someone replaced
 * with a link) is refused, so Segno's records never land in another store or repository.
 */
function assertInHome(file, env) {
  if (!landsInside(segnoPaths(env).home, file)) {
    throw new Error(`refusing to write ${file}: it leads outside Segno's home through a link`);
  }
}

export function writeFileAtomic(file, text, env = process.env) {
  assertInHome(file, env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, file);
}

// Capability presence is a renewable lease, not a durable "busy" flag. A dead transport must
// not keep its companion awake forever, and an old connection must not erase a newer lease.
export const CAPABILITY_LEASE_MS = 90_000;
const capabilityPath = (name, env) => {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new TypeError('invalid capability name');
  return path.join(companionHomeFor(env), 'capabilities', `${name}.json`);
};
export function renewCapability(name, owner, { now = Date.now(), env = process.env } = {}) {
  writeFileAtomic(capabilityPath(name, env), JSON.stringify({ owner, at: now }) + '\n', env);
}
export function clearCapability(name, owner, env = process.env) {
  const file = capabilityPath(name, env);
  try {
    if (JSON.parse(readFileSync(file, 'utf8')).owner === owner) {
      assertInHome(file, env);
      rmSync(file, { force: true });
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
export function capabilityActive(name, { now = Date.now(), env = process.env } = {}) {
  try {
    const { at } = JSON.parse(readFileSync(capabilityPath(name, env), 'utf8'));
    return Number.isFinite(at) && now >= at && now - at < CAPABILITY_LEASE_MS;
  } catch { return false; }
}
export function noteCompanionActivity({ now = Date.now(), env = process.env } = {}) {
  writeFileAtomic(path.join(companionHomeFor(env), 'capabilities', 'user-activity.json'),
    JSON.stringify({ at: now }) + '\n', env);
}
export function companionActivityAt(env = process.env) {
  try {
    const { at } = JSON.parse(readFileSync(path.join(companionHomeFor(env), 'capabilities', 'user-activity.json'), 'utf8'));
    return Number.isFinite(at) ? at : undefined;
  } catch { return undefined; }
}

// Shared by the clock and the staged reply implementation. Only ordinary Own Time
// uses this budget; an answer, a greeting and a promised reminder have their own cause.
export const DEFAULT_QUIET_HOURS = Object.freeze({ enabled: true, start: '01:00', end: '09:00' });
export const DEFAULT_PROACTIVE_CAP = 3;
export const MAX_PROACTIVE_CAP = 12;
export const PREFERENCES_LIMIT = 2000;
const RECENT_MS = 14 * 24 * 3_600_000;

export function inQuietHours(at, quietHours) {
  if (!quietHours?.enabled) return false;
  const { start, end } = quietHours;
  const time = localTime(at);
  return start < end ? time >= start && time < end : start > end && (time >= start || time < end);
}

function homeText(file, env) {
  assertInHome(file, env);
  try { return readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

export function proactivePreferences(env = process.env) {
  return homeText(segnoPaths(env).proactivePreferences, env).trim().slice(0, PREFERENCES_LIMIT);
}

export function writeProactivePreferences(text, env = process.env) {
  if (typeof text !== 'string' || text.trim().length > PREFERENCES_LIMIT)
    throw new TypeError(`proactivePreferences must be text up to ${PREFERENCES_LIMIT} characters`);
  writeFileAtomic(segnoPaths(env).proactivePreferences, text.trim() + '\n', env);
}

/** Consume only the note actually handed over, never a newer draft written during delivery. */
export function morningNote(env = process.env) {
  const file = segnoPaths(env).morning;
  const original = homeText(file, env);
  return { text: original.slice(0, 2000).trim(), acknowledge() {
    if (!original || homeText(file, env) !== original) return;
    if (original.length > 2000) writeFileAtomic(file, original.slice(2000), env);
    else rmSync(file, { force: true });
  } };
}

export function recentProactive(at, env = process.env) {
  const raw = homeText(segnoPaths(env).proactiveHistory, env);
  if (!raw) return [];
  const rows = JSON.parse(raw);
  return rows.filter(row => Number.isFinite(row?.at) && row.at > at - RECENT_MS && row.at <= at && typeof row.topic === 'string');
}

export function proactivePause(rows, at, lastUser, cap) {
  if (rows.filter(row => localDate(row.at) === localDate(at)).length >= cap) return 'daily cap';
  if (rows.length && rows.at(-1).at >= (lastUser ?? 0)) return 'waiting for a reply';
}

export function isConversationInput(entry) {
  if (entry?.type === 'message' && entry.message?.role === 'user') {
    const { rubatoOrigin, rubatoAppText } = entry.message;
    return rubatoOrigin === 'person' || (rubatoOrigin !== 'restart' && rubatoAppText !== null);
  }
  return entry?.type === 'custom_message' && entry.customType === 'rubato-session-message'
    && entry.details?.kind === 'channel' && entry.details.from?.isUser === true;
}

// Both runtimes keep the original session-link envelope on the branch. Inspect that
// envelope, not the model's projection (or a user quoting a clock line).
function ownTimeTurn(branch) {
  let own = false, wakeId;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    const details = entry.type === 'custom_message' && entry.customType === 'rubato-session-message' && entry.details;
    if (isConversationInput(entry)) {
      return own ? { wakeId, userAt: entry.message?.timestamp ?? Date.parse(entry.timestamp) } : undefined;
    }
    if (!own && details) {
      if (details.kind === 'wake' && (details.what === 'greeting' ||
        (details.what === 'heartbeat' && /^DOCS_REPORT(?: |$)/.test(details.text)))) return { quietOnly: true };
      if (details.kind !== 'wake' || details.what !== 'heartbeat' ||
        !/^HEARTBEAT tick=\d+ now="[^"]+" action=own_time(?:\n|$)/.test(details.text)) return;
      own = true;
      wakeId = entry.id;
    }
  }
  return own ? { wakeId } : undefined;
}

const topicOf = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 160);
function sameTopic(a, b) {
  if (a === b) return true;
  const singleHangul = word => /^[가-힣]$/.test(word);
  const words = text => new Set(text.split(' ').filter(word => word.length > 1 || singleHangul(word)));
  const left = words(a), right = words(b);
  // A swapped one-syllable subject (책 → 곡) can carry the whole difference in a longer sentence.
  const distinctSubject = (from, to) => [...from].some(word => singleHangul(word) && !to.has(word));
  if (distinctSubject(left, right) && distinctSubject(right, left)) return false;
  const shared = [...left].filter(word => right.has(word)).length;
  return shared >= 4 && shared >= 0.8 * Math.max(left.size, right.size);
}

/** A claim spans async media delivery. Failed sends release it without spending the day's budget. */
const delivering = new Set();
export async function deliverReply({ branch = [], card = false, text, env = process.env, busyUntil, now = Date.now }, send) {
  const turn = ownTimeTurn(branch);
  if (!turn) return send();
  const { home, proactiveHistory } = segnoPaths(env);
  if (turn.quietOnly) {
    const { heartbeat = {} } = JSON.parse(homeText(path.join(home, 'settings.json'), env) || '{}');
    if (inQuietHours(now(), { ...DEFAULT_QUIET_HOURS, ...heartbeat.quietHours })) throw new Error('Quiet hours: delivery paused.');
    return send();
  }
  if (delivering.has(home)) throw new Error('An Own Time reply is already on its way.');
  delivering.add(home);
  try {
    const until = await busyUntil({ now: now(), env });
    const at = now();
    const { heartbeat = {} } = JSON.parse(homeText(path.join(home, 'settings.json'), env) || '{}');
    const lastUser = Math.max(Number.isFinite(turn.userAt) ? turn.userAt : 0, companionActivityAt(env) ?? 0);
    const rows = recentProactive(at, env);
    const topic = topicOf(text);
    const last = rows.at(-1);
    const paired = card && turn.wakeId && last?.intro === turn.wakeId;
    const pause = !paired && proactivePause(rows, at, lastUser, heartbeat.dailyCap ?? DEFAULT_PROACTIVE_CAP);
    if (heartbeat.enabled === false || pause || at < until || capabilityActive('call', { now: at, env }) ||
        inQuietHours(at, { ...DEFAULT_QUIET_HOURS, ...heartbeat.quietHours }))
      throw new Error('Own Time delivery paused. Keep the idea for the morning in notes/for-morning.md.');
    if (!paired && topic && rows.some(row => sameTopic(row.topic, topic)))
      throw new Error('This topic already reached the user in the past 14 days.');
    const result = await send({ ownTime: true });
    if (paired) delete last.intro;
    else rows.push({ at, topic, ...(!card && turn.wakeId && { intro: turn.wakeId }) });
    writeFileAtomic(proactiveHistory, JSON.stringify(rows) + '\n', env);
    return result;
  } finally {
    delivering.delete(home);
  }
}

// ── wake wish ──────────────────────────────────────────────────────────────────────────────
// The control tower checks a wish independently of Own Time. A wish further than six hours from
// when it was set is cut to six.

/** How far a wish reaches from when it was set; beyond this it is cut (clamped). */
export const WAKE_WISH_CAP_MS = 6 * 60 * 60_000;
const CLOCK = /^(\d{1,2}):(\d{2})$/;

/**
 * When a wish for `target` falls: whole minutes from `now`, HH:MM on the local clock (the next one;
 * a time already past today is tomorrow), or an ISO 8601 moment.
 */
export function wakeWishAt(target, now = Date.now()) {
  const raw = String(target ?? '').trim();
  if (/^\d+$/.test(raw)) return now + Number(raw) * 60_000;
  const clock = CLOCK.exec(raw);
  if (clock) {
    const hour = Number(clock[1]);
    const minute = Number(clock[2]);
    if (hour > 23 || minute > 59) throw new RangeError(`invalid HH:MM: ${raw}`);
    const date = new Date(now);
    date.setHours(hour, minute, 0, 0);
    if (date.getTime() < now) date.setDate(date.getDate() + 1);
    return date.getTime();
  }
  const at = Date.parse(raw);
  if (!raw || !Number.isFinite(at)) throw new TypeError('give minutes, HH:MM or an ISO 8601 time');
  return at;
}

/** Records Segno's wake wish; a later one replaces it. The reason is one line of at most 200 characters. */
export function setWakeWish({ target, reason = '' }, { now = Date.now(), env = process.env } = {}) {
  const wish = { schemaVersion: 1, wishAt: new Date(wakeWishAt(target, now)).toISOString(),
    reason: String(reason).split(/\s+/).filter(Boolean).join(' ').slice(0, 200), setAt: new Date(now).toISOString() };
  writeFileAtomic(segnoPaths(env).wake, JSON.stringify(wish, null, 2) + '\n', env);
  return wish;
}

/** Segno's wake wish as stored, or undefined when there is none or it cannot be read. */
export function readWakeWish(env = process.env) {
  try {
    const wish = JSON.parse(readFileSync(segnoPaths(env).wake, 'utf8'));
    const wishAt = Date.parse(wish?.wishAt);
    const setAt = Date.parse(wish?.setAt);
    if (!Number.isFinite(wishAt) || !Number.isFinite(setAt)) return undefined;
    return { wishAt, setAt, reason: typeof wish.reason === 'string' ? wish.reason : '' };
  } catch { return undefined; }
}

export function clearWakeWish(env = process.env) {
  rmSync(segnoPaths(env).wake, { force: true });
}

/**
 * What a wish means for the tick at `at`: `wait` until its time (cut to six hours after it was
 * set), then `due` with that time and whether it was cut.
 */
export function wakeWishState(wish, at) {
  const effectiveAt = Math.min(wish.wishAt, wish.setAt + WAKE_WISH_CAP_MS);
  return at < effectiveAt ? { mode: 'wait' } : { mode: 'due', effectiveAt, clamped: wish.wishAt > effectiveAt };
}

/**
 * Makes Segno's places and points this folder at its own memory store. A `rubato.jsonc` the person
 * already wrote is left alone: their file is the answer, not ours to overwrite.
 */
export function ensureSegnoHome(env = process.env) {
  const paths = segnoPaths(env);
  mkdirSync(paths.notes, { recursive: true, mode: 0o700 });
  mkdirSync(paths.diary, { recursive: true, mode: 0o700 });
  mkdirSync(path.join(paths.memory, 'work'), { recursive: true, mode: 0o700 });
  let config = 'existing';
  if (!existsSync(paths.projectConfig)) {
    writeFileAtomic(paths.projectConfig, JSON.stringify({ memory: { agent: env.RUBATO_COMPANION_MEMORY_AGENT || SEGNO_MEMORY_AGENT,
      ...(env.RUBATO_COMPANION_RECORDS_ONLY === '1' ? { enabled: false } : {}) } }, null, 2) + '\n', env);
    config = 'written';
  }
  // The held list starts with its two places; a list Segno already keeps is its own.
  if (!existsSync(paths.held)) writeFileAtomic(paths.held, HELD_TEMPLATE, env);
  if (!existsSync(paths.proactivePreferences)) writeFileAtomic(paths.proactivePreferences, '', env);
  return { ...paths, config };
}

/**
 * What the user handed over —
 * a deadline, a thing to do, a thought to hold — kept until its day or until they have a breath,
 * then brought up first. What is done is deleted.
 */
export const HELD_TEMPLATE = `# Held

Keep tasks and thoughts the user handed over here. Bring them back on the right day or when the user has room for them. Remove completed items.

## Dated

## Handed over

Undated tasks and thoughts to keep.
`;

// ── mood ──────────────────────────────────────────────────────────────────────────────────
// Roo's leave-mood.sh and recall-mood.sh: one line, in Segno's words, about the mood it closes the
// day or the window with. Not a state variable — no numbers — and the next wake reads it as a fact
// ("this is how I fell asleep"), only while it is fresh: six hours.

/** How long the mood Segno fell asleep with still colours the next wake (Roo MOOD_MAX_AGE_SECONDS). */
export const MOOD_FRESH_MS = 6 * 60 * 60_000;

export function leaveMood(note, { now = Date.now(), env = process.env } = {}) {
  const line = String(note ?? '').trim();
  if (!line) throw new TypeError('a mood needs one line');
  const mood = { note: line, at: new Date(now).toISOString() };
  writeFileAtomic(segnoPaths(env).mood, JSON.stringify(mood, null, 2) + '\n', env);
  return mood;
}

/** The mood Segno fell asleep with, while it is under six hours old; undefined otherwise. */
export function readMood({ now = Date.now(), env = process.env } = {}) {
  try {
    const mood = JSON.parse(readFileSync(segnoPaths(env).mood, 'utf8'));
    const at = Date.parse(mood?.at);
    if (typeof mood?.note !== 'string' || !mood.note.trim() || !Number.isFinite(at)) return undefined;
    if (now - at < 0 || now - at > MOOD_FRESH_MS) return undefined;
    return { note: mood.note, at };
  } catch { return undefined; }
}

// ── history ───────────────────────────────────────────────────────────────────────────────
// Roo's home is a git repository and every record is committed by path (scripts/commit-owned.sh):
// a wrong line can be rewritten without losing what it said, and the dream reads what changed. The
// home here also holds Rubato's own files (settings, state, the messenger's secret), so its history
// is an allowlist: memory/, notes/ and prompt/ only. Nothing outside those can enter it.

export const HOME_GITIGNORE = `# Segno's history keeps its records, its notes and its prompt only (harness/companion/home.mjs).
/*
!/.gitignore
!/memory/
!/notes/
!/prompt/
`;
const GIT_IDENTITY = ['-c', 'user.name=Segno', '-c', 'user.email=segno@rubato.local', '-c', 'commit.gpgsign=false'];

function git(home, args) {
  try {
    return execFileSync('git', [...GIT_IDENTITY, ...args], { cwd: home, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    if (error.code !== 'ENOENT' && !/xcode-select:|invalid active developer path/i.test(String(error.stderr))) throw error;
    throw new Error('Git is unavailable. Install Git during Rubato onboarding and restart Rubato to enable companion history and Dream.', { cause: error });
  }
}

/**
 * Makes the home a git repository with the allowlist above and a first commit of what is already
 * there. A home that already is one keeps its history; a .gitignore the person wrote stays theirs.
 */
export function ensureHomeRepo(env = process.env) {
  const { home } = segnoPaths(env);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (existsSync(path.join(home, '.git'))) {
    git(home, ['--version']); // Fail before a dream writes anything if Git was removed.
    return { created: false };
  }
  const ignore = path.join(home, '.gitignore');
  if (!existsSync(ignore)) writeFileAtomic(ignore, HOME_GITIGNORE, env);
  git(home, ['init', '--quiet']);
  git(home, ['add', '--all']);
  git(home, ['commit', '--quiet', '--allow-empty', '-m', 'home: 세뇨의 기록이 여기서부터 이력을 가진다']);
  return { created: true };
}

/**
 * Commits exactly the named files, the way Roo's commit-owned.sh does: other conversations (the
 * dream, a lead) write into the same home, so a directory is never taken whole — a folder, `.`, or
 * a path with `..` is refused, and a path is matched literally, never as a pattern. A file that is
 * gone is committed as deleted only when exactly it was tracked. A named file someone else already
 * staged is left alone (it may be theirs). Paths are relative to the home and must sit in memory/,
 * notes/ or prompt/. Nothing changed → nothing committed.
 */
export function commitOwned(paths, message, { env = process.env } = {}) {
  const { home } = segnoPaths(env);
  const subject = oneLine(message);
  if (!subject) throw new TypeError('a commit needs a one-line message');
  const named = (Array.isArray(paths) ? paths : [paths]).map((item) => String(item ?? ''));
  if (!named.length) throw new TypeError('name the files you changed');
  ensureHomeRepo(env);
  const owned = [];
  for (const item of named) {
    const relative = path.relative(home, path.resolve(home, item)).split(path.sep).join('/');
    if (!item || !relative || relative.startsWith('..') || path.isAbsolute(relative) || item.split(/[\\/]/).includes('..')) throw new TypeError(`not inside the home: ${item}`);
    if (/\/$/.test(item) || (existsSync(path.join(home, relative)) && statSync(path.join(home, relative)).isDirectory()))
      throw new TypeError(`a folder is not a file: ${item} — name each file you changed`);
    const extra = JSON.parse(env.RUBATO_COMPANION_HISTORY_PATHS || '[]');
    if (!/^(memory|notes|prompt)\//.test(relative) && !extra.some((entry) => entry.endsWith('/') ? relative.startsWith(entry) : relative === entry))
      throw new TypeError(`outside the history (the companion's record paths): ${item}`);
    assertInHome(path.join(home, relative), env);
    const tracked = git(home, ['--literal-pathspecs', 'ls-files', '-z', '--', relative]).split('\0').filter(Boolean);
    if (existsSync(path.join(home, relative)) || (tracked.length === 1 && tracked[0] === relative)) owned.push(relative);
  }
  if (!owned.length) return { committed: false, files: [] };
  const literal = ['--literal-pathspecs'];
  if (git(home, [...literal, 'diff', '--cached', '--name-only', '--', ...owned]).trim()) return { committed: false, files: [], staged: true };
  git(home, [...literal, 'add', '--', ...owned]);
  const staged = git(home, [...literal, 'diff', '--cached', '--name-only', '--', ...owned]).split('\n').filter(Boolean);
  if (!staged.length) return { committed: false, files: [] };
  git(home, [...literal, 'commit', '--quiet', '--only', '-m', subject, '--', ...owned]);
  return { committed: true, files: staged, commit: git(home, ['rev-parse', '--short', 'HEAD']).trim() };
}

// ── old-memory seed ───────────────────────────────────────────────────────────────────────
// Roo's random-memory.sh: the complement of search. Search brings what is related and recent; a
// seed ignores relevance and favours the old. One time in three a tick's look gets a seed (the dice
// are the code's, not Segno's — a model does not roll true dice); a walk is Segno choosing to start
// from an old memory, so it has no dice. A seed given out stays out for thirty days, and when the
// pool is that small, at least the last three are skipped. [메타] sections are never seeds.
//
// Segno's old memories are its records older than thirty days (Roo's third bucket) and the story
// half of its canonical pages (Roo's legacy/archive buckets, which Segno has no copy of).

export const SEED = Object.freeze({ dice: 3, maxLength: 600, cooldownDays: 30, recentFloor: 3, oldDays: 30, tries: 8 });

function listFiles(dir, { recursive = false } = {}) {
  let names;
  try { names = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of names) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (recursive) out.push(...listFiles(full, { recursive })); }
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

/** `## ` sections of a file, without [메타] ones; a file without sections is one untitled section. */
function sectionsOf(text, title) {
  const lines = text.replace(/^---\n[\s\S]*?\n---\n/, '').split('\n');
  const sections = [];
  let current;
  for (const line of lines) {
    if (line.startsWith('## ')) { current = { title: line.slice(3).trim(), body: [] }; sections.push(current); continue; }
    current?.body.push(line);
  }
  if (!sections.length) {
    const body = lines.filter((line) => line.trim() && !line.startsWith('#') && line.trim() !== '---');
    return body.length ? [{ title, body: body.join('\n') }] : [];
  }
  return sections.filter((section) => !section.title.includes('[메타]'))
    .map((section) => ({ title: section.title, body: section.body.filter((line) => line.trim() && line.trim() !== '---').join('\n') }))
    .filter((section) => section.body);
}

/** The story half (`## 이야기` and what follows it) of a canonical page. */
function storySections(text) {
  const at = text.search(/^## (?:Story|이야기)\s*$/m);
  if (at < 0) return [];
  const rest = text.slice(at).split('\n').slice(1).join('\n');
  const inner = rest.split(/^### /m);
  if (inner.length > 1) {
    return inner.slice(1).map((chunk) => { const [head, ...body] = chunk.split('\n'); return { title: head.trim(), body: body.join('\n').trim() }; })
      .filter((section) => section.body && !section.title.includes('[메타]'));
  }
  const body = rest.split(/^## /m)[0].trim();
  return body ? [{ title: text.slice(at).split('\n')[0].slice(3).trim(), body }] : [];
}

function seedPools(env, now) {
  const { memory, diary } = segnoPaths(env);
  const cutoff = localDate(now - SEED.oldDays * 24 * 60 * 60_000);
  const dated = [...listFiles(memory), ...listFiles(diary)].filter((file) => {
    const day = path.basename(file).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && day < cutoff;
  });
  const canonical = ['user.md', 'self.md', 'us.md'].map((name) => path.join(memory, name))
    .concat(listFiles(path.join(memory, 'work'), { recursive: true }), listFiles(path.join(memory, 'entities'), { recursive: true }))
    .filter((file) => existsSync(file));
  return { dated, canonical };
}

function readSeedHistory(env) {
  try { const value = JSON.parse(readFileSync(segnoPaths(env).seedHistory, 'utf8')); return Array.isArray(value) ? value : []; }
  catch { return []; }
}

/**
 * One old memory, or undefined (Roo's NO_SEED). `random` is the dice and the draw (0 ≤ x < 1).
 * Returns `{ src, date, section, text }` with `src` relative to the home.
 */
export function oldMemorySeed({ walk = false, now = Date.now(), env = process.env, random = Math.random } = {}) {
  const roll = (limit) => Math.floor(random() * limit);
  if (!walk && roll(SEED.dice) !== 0) return undefined;
  const { home } = segnoPaths(env);
  const pools = seedPools(env, now);
  const draw = () => {
    const order = roll(2) === 0 ? ['canonical', 'dated'] : ['dated', 'canonical'];
    for (const pool of order) {
      const files = pools[pool];
      if (!files.length) continue;
      const file = files[roll(files.length)];
      let text;
      try { text = readFileSync(file, 'utf8'); } catch { continue; }
      const name = path.basename(file, '.md');
      const sections = pool === 'canonical' ? storySections(text) : sectionsOf(text, name);
      if (!sections.length) continue;
      const section = sections[roll(sections.length)];
      const src = path.relative(home, file).split(path.sep).join('/');
      const date = /^\d{4}-\d{2}-\d{2}/.exec(name)?.[0] ?? '?';
      return { src, date, section: section.title, text: section.body.slice(0, SEED.maxLength), key: `${src}|${section.title}` };
    }
    return undefined;
  };
  const history = readSeedHistory(env);
  const windowStart = now - SEED.cooldownDays * 24 * 60 * 60_000;
  const inWindow = new Set(history.filter((row) => row.at >= windowStart).map((row) => row.key));
  const lastFew = new Set(history.slice(-SEED.recentFloor).map((row) => row.key));
  let chosen;
  for (const excluded of [inWindow, lastFew]) {
    for (let attempt = 0; attempt < SEED.tries && !chosen; attempt += 1) {
      const candidate = draw();
      if (!candidate) break;
      if (!excluded.has(candidate.key)) chosen = candidate;
    }
    if (chosen) break;
  }
  if (!chosen) return undefined;
  const kept = [...history.filter((row) => row.at >= windowStart), { key: chosen.key, at: now }].slice(-500);
  writeFileAtomic(segnoPaths(env).seedHistory, JSON.stringify(kept) + '\n', env);
  const { key: _key, ...seed } = chosen;
  return seed;
}

/** Roo's seed output: `SEED src=… date=… section=…`, a rule, then the section. */
export function seedText(seed) {
  return seed ? `SEED src=${seed.src} date=${seed.date} section=${seed.section}\n---\n${seed.text}` : 'NO_SEED';
}

// ── searching Segno's own memory ──────────────────────────────────────────────────────────
// Roo's msearch.sh searches Roo's own memory/ (daily, diary, canonical) with the same hybrid search
// Rubato ships as `msearch`. Segno's records live in its home, not under Rubato's memory root, so its
// search points msearch at <home>/memory under a channel and index of its own; msearch follows the
// files on every search (only changed files are re-indexed), so a record written a moment ago is
// found. The state folder stays Rubato's, where the API key and the translation cache are.

export const SEGNO_SEARCH = Object.freeze({ channel: 'segno', index: 'segno_idx' });

/**
 * The environment `msearch` needs to search Segno's memory instead of Rubato's. The one Redis on the
 * Mac holds every index, and msearch drops what its root no longer has, so any home other than this
 * account's ~/.rubato/companion (a sandbox, a test, one that only moved HOME) gets a channel and an
 * index of its own, named from its path: it can never re-sync the live Segno's index to its files.
 */
export function segnoSearchEnv(env = process.env) {
  const home = accountHome(env);
  const own = companionHomeFor(env);
  // The account's own home from the user database, not $HOME: a sandbox that only moves HOME is a
  // sandbox too.
  const live = path.join(userInfo().homedir, '.rubato', 'companion');
  const suffix = own === live ? '' : `_${createHash('sha256').update(own).digest('hex').slice(0, 10)}`;
  const channel = env.RUBATO_COMPANION_ID || SEGNO_SEARCH.channel;
  return { ...env, MSEARCH_ROOT: env.RUBATO_COMPANION_SEARCH_PATHS ? own : segnoPaths(env).memory,
    ...(env.RUBATO_COMPANION_SEARCH_PATHS ? { MSEARCH_INCLUDE: env.RUBATO_COMPANION_SEARCH_PATHS } : {}),
    ...(env.RUBATO_COMPANION_SEARCH_EXCLUDE ? { MSEARCH_EXCLUDE: env.RUBATO_COMPANION_SEARCH_EXCLUDE } : {}),
    MSEARCH_CHANNEL: `${channel}${suffix}`,
    MSEARCH_INDEX: `${channel}${suffix}_idx`,
    MSEARCH_STATE_DIR: env.MSEARCH_STATE_DIR || path.join(home, '.rubato', 'memory', 'msearch-state') };
}

// ── cross-platform canonical references (canon.jsonc / canon.json) ────────────────────────
// Replaces POSIX symlinks under memory/ref/ with a declarative manifest (<home>/canon.jsonc or
// <home>/canon.json) of read-only reference entries: { id, path, title, purpose, readOnly }.
// `companion_search` searches these targets read-only and returns `path:line` pointers so the
// companion reads originals with the existing `read` tool while writeRefusal blocks writes.

const CANON_SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.build', '.cache', 'coverage', '__pycache__']);
const CANON_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const CANON_MAX_SEARCH_FILES = 64;
export const CANON_MAX_SEARCH_BYTES = 2 * 1024 * 1024;

/** Strips `//` and `/* * /` comments and trailing commas outside quoted JSON strings. */
function parseJsonc(raw) {
  const text = String(raw ?? '');
  const out = [];
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out.push(ch);
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') { inString = true; out.push(ch); i += 1; continue; }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === ',') {
      // Strip trailing commas only outside strings (looking ahead past whitespace and comments).
      let j = i + 1;
      while (j < text.length) {
        const c = text[j];
        if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { j += 1; continue; }
        if (c === '/' && text[j + 1] === '/') {
          j += 2;
          while (j < text.length && text[j] !== '\n') j += 1;
          continue;
        }
        if (c === '/' && text[j + 1] === '*') {
          j += 2;
          while (j < text.length && !(text[j] === '*' && text[j + 1] === '/')) j += 1;
          j += 2;
          continue;
        }
        break;
      }
      if (text[j] === '}' || text[j] === ']') { i += 1; continue; }
    }
    out.push(ch);
    i += 1;
  }
  return JSON.parse(out.join(''));
}

function resolveCanonPath(rawPath, env) {
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed || /[\u0000-\u001f]/.test(trimmed)) return undefined;
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(path.join(accountHome(env), trimmed.slice(2)));
  }
  if (path.isAbsolute(trimmed)) return path.resolve(trimmed);
  return path.resolve(companionHomeFor(env), trimmed);
}

/** Path to the companion's canonical reference manifest (`canon.jsonc` preferred, else `canon.json`). */
export function canonManifestPath(env = process.env) {
  const home = companionHomeFor(env);
  const jsonc = path.join(home, 'canon.jsonc');
  if (existsSync(jsonc)) return jsonc;
  const json = path.join(home, 'canon.json');
  if (existsSync(json)) return json;
  return jsonc;
}

/**
 * Reads and normalizes `<home>/canon.jsonc` (or `canon.json`). Accepts either a JSON array of
 * entries or `{ entries: [...] }` / `{ canon: [...] }`. Malformed files or entries are skipped safely.
 */
function normalizeCanonManifest(parsed, env) {
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.entries)
      ? parsed.entries
      : Array.isArray(parsed?.canon)
        ? parsed.canon
        : [];
  const entries = [];
  const seenIds = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const resolved = resolveCanonPath(item.path, env);
    if (!id || !resolved || seenIds.has(id)) continue;
    seenIds.add(id);
    entries.push({
      id,
      path: resolved,
      rawPath: String(item.path).trim(),
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : path.basename(resolved),
      purpose: typeof item.purpose === 'string' ? item.purpose.trim() : '',
      readOnly: item.readOnly !== false,
    });
  }
  return entries;
}

export function readCanonManifest(env = process.env) {
  const file = canonManifestPath(env);
  if (!existsSync(file)) return [];
  let parsed;
  try { parsed = parseJsonc(readFileSync(file, 'utf8')); } catch { return []; }
  return normalizeCanonManifest(parsed, env);
}

async function readCanonManifestAsync(env = process.env) {
  const home = companionHomeFor(env);
  for (const name of ['canon.jsonc', 'canon.json']) {
    const file = path.join(home, name);
    let raw;
    try { raw = await readFileAsync(file, 'utf8'); } catch { continue; }
    try { return normalizeCanonManifest(parseJsonc(raw), env); } catch { return []; }
  }
  return [];
}

function pathWithinTarget(candidate, target) {
  const rel = path.relative(target, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Whether `filePath` targets or lies inside a `readOnly` canon manifest entry. */
export function isReadOnlyCanonPath(filePath, env = process.env) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  const resolved = path.resolve(filePath);
  let real;
  try { real = realpathSync(resolved); } catch { real = resolved; }
  for (const entry of readCanonManifest(env)) {
    if (!entry.readOnly) continue;
    const target = entry.path;
    let realTarget;
    try { realTarget = realpathSync(target); } catch { realTarget = target; }
    if (pathWithinTarget(resolved, target) || pathWithinTarget(real, realTarget)) return true;
  }
  return false;
}

function looksTextBuffer(buf) {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  return !sample.includes(0);
}

function collectCanonFiles(target, maxFiles) {
  let info;
  try { info = statSync(target); } catch { return []; }
  if (info.isFile()) return info.size <= CANON_MAX_FILE_BYTES ? [target] : [];
  if (!info.isDirectory()) return [];
  const files = [];
  const stack = [target];
  while (stack.length && files.length < maxFiles) {
    const dir = stack.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!CANON_SKIP_DIRS.has(entry.name)) stack.push(full);
      } else if (entry.isFile()) {
        try {
          if (statSync(full).size <= CANON_MAX_FILE_BYTES) files.push(full);
        } catch { /* skip unreadable */ }
      }
    }
  }
  return files;
}

async function collectCanonFilesAsync(target, maxFiles) {
  let info;
  try { info = await statAsync(target); } catch { return []; }
  if (info.isFile()) return info.size <= CANON_MAX_FILE_BYTES ? [target] : [];
  if (!info.isDirectory()) return [];
  const files = [];
  const stack = [target];
  while (stack.length && files.length < maxFiles) {
    const dir = stack.pop();
    let entries;
    try { entries = await readdirAsync(dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!CANON_SKIP_DIRS.has(entry.name)) stack.push(full);
      } else if (entry.isFile()) {
        try {
          if ((await statAsync(full)).size <= CANON_MAX_FILE_BYTES) files.push(full);
        } catch { /* skip unreadable */ }
      }
    }
  }
  return files;
}

function queryTerms(query) {
  return [...new Set(String(query ?? '').toLowerCase().split(/[\s,.;:!?()[\]{}"'`/\\|<>+=*~@#$%^&]+/).filter((t) => t.length >= 2 || /[\uac00-\ud7a3\u4e00-\u9fff]/.test(t)))];
}

function scoreCanonFile(entry, file, raw, terms, phrase, metaBonus, hits) {
  if (!looksTextBuffer(raw)) return;
  const lines = raw.toString('utf8').split(/\r?\n/);
  let fileHits = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const lower = line.toLowerCase();
    let matched = 0;
    for (const term of terms) if (lower.includes(term)) matched += 1;
    if (matched === 0) continue;
    const score = matched * 3 + (lower.includes(phrase) ? 5 : 0) + metaBonus;
    hits.push({
      id: entry.id,
      title: entry.title,
      purpose: entry.purpose,
      path: file,
      line: i + 1,
      snippet: line.trim().slice(0, 180),
      score,
    });
    fileHits += 1;
    if (fileHits >= 3) break;
  }
  if (fileHits === 0 && metaBonus > 0 && lines.length > 0) {
    const firstLine = lines.findIndex((line) => line.trim().length > 0);
    if (firstLine >= 0) {
      hits.push({
        id: entry.id,
        title: entry.title,
        purpose: entry.purpose,
        path: file,
        line: firstLine + 1,
        snippet: lines[firstLine].trim().slice(0, 180),
        score: metaBonus,
      });
    }
  }
}

/**
 * Read-only search over `<home>/canon.jsonc` entries. Returns top matches with `path:line`
 * pointers so `companion_search` can surface canonical references on macOS, Windows, and Linux
 * without symlinks or new tools.
 */
export function searchCanonManifest(query, { env = process.env, limit = 8, maxFiles = CANON_MAX_SEARCH_FILES, maxBytes = CANON_MAX_SEARCH_BYTES } = {}) {
  const cleanQuery = String(query ?? '').trim();
  if (!cleanQuery) return [];
  const entries = readCanonManifest(env);
  if (!entries.length) return [];
  const terms = queryTerms(cleanQuery);
  const phrase = cleanQuery.toLowerCase();
  if (!terms.length) return [];
  const hits = [];
  let filesScanned = 0;
  let bytesRead = 0;
  for (const entry of entries) {
    if (filesScanned >= maxFiles || bytesRead >= maxBytes) break;
    const metaText = `${entry.id} ${entry.title} ${entry.purpose}`.toLowerCase();
    let metaBonus = 0;
    for (const term of terms) if (metaText.includes(term)) metaBonus += 1;
    for (const file of collectCanonFiles(entry.path, maxFiles - filesScanned)) {
      if (filesScanned >= maxFiles || bytesRead >= maxBytes) break;
      let size;
      try { size = statSync(file).size; } catch { continue; }
      if (bytesRead + size > maxBytes && filesScanned > 0) continue;
      let raw;
      try { raw = readFileSync(file); } catch { continue; }
      filesScanned += 1;
      bytesRead += raw.length;
      scoreCanonFile(entry, file, raw, terms, phrase, metaBonus, hits);
    }
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line);
  return hits.slice(0, Math.max(1, limit));
}

/** Non-blocking async version of `searchCanonManifest` with bounded file and byte budgets. */
export async function searchCanonManifestAsync(query, { env = process.env, limit = 8, maxFiles = CANON_MAX_SEARCH_FILES, maxBytes = CANON_MAX_SEARCH_BYTES } = {}) {
  const cleanQuery = String(query ?? '').trim();
  if (!cleanQuery) return [];
  const entries = await readCanonManifestAsync(env);
  if (!entries.length) return [];
  const terms = queryTerms(cleanQuery);
  const phrase = cleanQuery.toLowerCase();
  if (!terms.length) return [];
  const hits = [];
  let filesScanned = 0;
  let bytesRead = 0;
  for (const entry of entries) {
    if (filesScanned >= maxFiles || bytesRead >= maxBytes) break;
    const metaText = `${entry.id} ${entry.title} ${entry.purpose}`.toLowerCase();
    let metaBonus = 0;
    for (const term of terms) if (metaText.includes(term)) metaBonus += 1;
    for (const file of await collectCanonFilesAsync(entry.path, maxFiles - filesScanned)) {
      if (filesScanned >= maxFiles || bytesRead >= maxBytes) break;
      let size;
      try { size = (await statAsync(file)).size; } catch { continue; }
      if (bytesRead + size > maxBytes && filesScanned > 0) continue;
      let raw;
      try { raw = await readFileAsync(file); } catch { continue; }
      filesScanned += 1;
      bytesRead += raw.length;
      scoreCanonFile(entry, file, raw, terms, phrase, metaBonus, hits);
    }
  }
  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line);
  return hits.slice(0, Math.max(1, limit));
}

function formatCanonHits(hits) {
  if (!hits.length) return '';
  return hits.map((hit) => `[canon:${hit.id}] ${hit.title} (${hit.path}:${hit.line}) — ${hit.snippet}`).join('\n');
}

function mergeMemoryAndCanonHits(memoryOut, memoryOk, canonHits) {
  if (!canonHits.length) return memoryOut;
  const canonBlock = formatCanonHits(canonHits);
  if (!memoryOk) {
    return memoryOut ? `${canonBlock}\n\n[주의] ${memoryOut}` : canonBlock;
  }
  if (!memoryOut || memoryOut === 'NO RELEVANT MEMORY') return canonBlock;
  return `${memoryOut}\n\n${canonBlock}`;
}

/**
 * Searches Segno's memory with msearch (`MSEARCH_BIN`, else `msearch` on the PATH). `index` re-indexes
 * instead (the dream's step after it rewrote canonical pages). Returns msearch's own output; a missing
 * msearch or a failure is said in words, never thrown, so a search never breaks a turn.
 */
function formatMsearchError(error) {
  return error?.code === 'ENOENT'
    ? '기억 검색(msearch)이 이 기계에 없어. 설치는 Rubato install.sh, 상태는 `msearch --doctor`.'
    : (`${error?.stdout ?? ''}`.trim()
      || `기억 검색이 실패했어: ${String(error?.stderr ?? error?.message ?? error).trim().split('\n').slice(-3).join(' / ')}`);
}

function mergeOwnAndGlobalResults(ownOut, globalOut) {
  const hasOwn = Boolean(ownOut && ownOut !== 'NO RELEVANT MEMORY');
  const hasGlobal = Boolean(globalOut && globalOut !== 'NO RELEVANT MEMORY');
  if (!hasOwn && !hasGlobal) return 'NO RELEVANT MEMORY';
  if (!hasGlobal) return ownOut;
  const globalBlock = `[rubato-memory]\n${globalOut}`;
  if (!hasOwn) return globalBlock;
  return `${ownOut}\n\n${globalBlock}`;
}

export function searchSegnoMemory(query, { index = false, scope = 'own', env = process.env, run = execFileSync } = {}) {
  const cleanQuery = String(query ?? '').trim();
  if (!index && !cleanQuery) return '무엇을 찾을지 한두 마디로 줘.';
  const mode = index ? 'own' : normalizeSearchScope(scope);
  const runOnce = (args, globalMemory) => {
    const spec = resolveSegnoMsearchInvocation(args, env, { globalMemory });
    return String(run(spec.command, spec.args, { cwd: globalMemory ? accountHome(env) : segnoPaths(env).memory, env: spec.env, encoding: 'utf8',
      timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...(spec.shell ? { shell: true } : {}) })).trim() || 'NO RELEVANT MEMORY';
  };
  const runOwn = () => {
    const args = index ? ['--index'] : ['-a', cleanQuery];
    try {
      const out = runOnce(args, false);
      return index ? out : mergeMemoryAndCanonHits(out, true, searchCanonManifest(cleanQuery, { env }));
    } catch (error) {
      const fallback = formatMsearchError(error);
      return index ? fallback : mergeMemoryAndCanonHits(fallback, false, searchCanonManifest(cleanQuery, { env }));
    }
  };
  const runGlobal = (flag) => {
    try {
      return runOnce([flag, cleanQuery], true);
    } catch (error) {
      return formatMsearchError(error);
    }
  };
  if (mode === 'own') return runOwn();
  if (mode === 'user') {
    const out = runGlobal('-u');
    return out === 'NO RELEVANT MEMORY' ? out : `[rubato-user-memory]\n${out}`;
  }
  if (mode === 'rubato') {
    const out = runGlobal('-a');
    return out === 'NO RELEVANT MEMORY' ? out : `[rubato-memory]\n${out}`;
  }
  return mergeOwnAndGlobalResults(runOwn(), runGlobal('-a'));
}

/**
 * Non-blocking version of `searchSegnoMemory` for async tool execution so slow msearch
 * runs do not stall the session server event loop.
 */
export async function searchSegnoMemoryAsync(query, { index = false, scope = 'own', env = process.env, run = execFileAsync } = {}) {
  const cleanQuery = String(query ?? '').trim();
  if (!index && !cleanQuery) return '무엇을 찾을지 한두 마디로 줘.';
  const mode = index ? 'own' : normalizeSearchScope(scope);
  const runOnce = async (args, globalMemory) => {
    const spec = resolveSegnoMsearchInvocation(args, env, { globalMemory });
    const result = await run(spec.command, spec.args, { cwd: globalMemory ? accountHome(env) : segnoPaths(env).memory, env: spec.env, encoding: 'utf8',
      timeout: 120_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...(spec.shell ? { shell: true } : {}) });
    const raw = typeof result === 'string' ? result : result?.stdout ?? '';
    return String(raw).trim() || 'NO RELEVANT MEMORY';
  };
  const runOwn = async () => {
    const args = index ? ['--index'] : ['-a', cleanQuery];
    try {
      const out = await runOnce(args, false);
      return index ? out : mergeMemoryAndCanonHits(out, true, await searchCanonManifestAsync(cleanQuery, { env }));
    } catch (error) {
      const fallback = formatMsearchError(error);
      return index ? fallback : mergeMemoryAndCanonHits(fallback, false, await searchCanonManifestAsync(cleanQuery, { env }));
    }
  };
  const runGlobal = async (flag) => {
    try {
      return await runOnce([flag, cleanQuery], true);
    } catch (error) {
      return formatMsearchError(error);
    }
  };
  if (mode === 'own') return runOwn();
  if (mode === 'user') {
    const out = await runGlobal('-u');
    return out === 'NO RELEVANT MEMORY' ? out : `[rubato-user-memory]\n${out}`;
  }
  if (mode === 'rubato') {
    const out = await runGlobal('-a');
    return out === 'NO RELEVANT MEMORY' ? out : `[rubato-memory]\n${out}`;
  }
  const [ownOut, globalOut] = await Promise.all([runOwn(), runGlobal('-a')]);
  return mergeOwnAndGlobalResults(ownOut, globalOut);
}

// ── what reached the user ─────────────────────────────────────────────────────────────────
// Roo's sent.sh: memory gets "did I already tell them?" wrong often, in both directions, and only
// the record outside it settles that. Each message that reached the user is one line of
// <home>/messenger/sent.jsonl ({ at, toUser, text, via }): `reply` and `say` write it now, and the
// Telegram messenger wrote it (with chatId) while the product ran Telegram, so those lines count too.

/** Segno's mouth (Roo's telegram_reply): the only words of Segno's that reach its thread and the user's phone. */
export const REPLY_TOOL = 'reply';
/** The same as a voice reply (Roo's voice=true); offered only once a voice is set. */
export const SAY_TOOL = 'say';

/** Files the app draws in the message itself, as an ordinary thread does (T3 ChatMarkdown: image or video). */
export const INLINE_MEDIA_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.avif',
  '.mp4', '.m4v', '.mov', '.webm']);

/**
 * One markdown line per file for the app: a picture or a video drawn where it stands, any other file
 * (a document, an HTML page) as a link that opens it in the side panel. Absolute paths only.
 */
export function filesMarkdown(files) {
  return (Array.isArray(files) ? files : []).filter(file => typeof file === 'string' && path.isAbsolute(file.trim()))
    .map(file => {
      const name = path.basename(file.trim()).replace(/[[\]\\]/g, '_');
      return `${INLINE_MEDIA_EXTS.has(path.extname(file.trim()).toLowerCase()) ? '!' : ''}[${name}](<${file.trim()}>)`;
    });
}

/** The same visible words in the app and the sent-message record, including media-only replies. */
export function replyDisplayText({ text, voice_text, files } = {}) {
  return [typeof text === 'string' && text.trim() ? text.trim() : String(voice_text ?? '').trim(),
    ...filesMarkdown(files)].filter(Boolean).join('\n\n');
}

// ── one reply, several bubbles ───────────────────────────────────────────────────────────
// A reply reads like a messenger chat, not a letter (user, 2026-11-22: "카톡처럼 여러개로 끊어서"):
// the companion calls reply once, and each paragraph — words between blank lines — reaches the
// person as its own bubble on Telegram. What only makes sense
// whole stays whole: a fenced code block, a list whose items are spread over blank lines, a line
// that leads into what follows (ends with ':'), a heading, an indented continuation, and the file
// lines (filesMarkdown), which ride with the last words. The app groups structured and longer
// replies more tightly in overlay/packages/shared/src/rubatoReplyBubbles.ts.

/** At most this many bubbles; what is left joins the last one. */
export const REPLY_BUBBLES_MAX = 8;
const FENCE = /^\s*(```|~~~)/;
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)])\s/;
const HEADING = /^#{1,6}\s/;
const INDENTED = /^(?: {2,}|\t)\S/;
const FILE_BLOCK = /^!?\[[^\]\n]*\]\(<\/[^>\n]+>\)$/;

/** The paragraphs of a text, a fenced code block always one of them. */
function paragraphs(text) {
  const blocks = [];
  let lines = [];
  let fence = null;
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').trim().split('\n')) {
    if (fence) {
      lines.push(line);
      if (line.trim().startsWith(fence)) fence = null;
    } else if (FENCE.test(line)) {
      fence = line.match(FENCE)[1];
      lines.push(line);
    } else if (!line.trim()) {
      if (lines.length) blocks.push(lines.join('\n'));
      lines = [];
    } else lines.push(line);
  }
  if (lines.length) blocks.push(lines.join('\n'));
  return blocks;
}

/** Whether `block` belongs with the bubble that ends in `previous` instead of starting its own. */
function joinsPrevious(previous, block) {
  const last = previous.split('\n').at(-1);
  const first = block.split('\n')[0];
  return FILE_BLOCK.test(block.trim())
    || (LIST_ITEM.test(last) && LIST_ITEM.test(first))
    || INDENTED.test(first)
    || last.trimEnd().endsWith(':')
    || (previous.split('\n').length === 1 && HEADING.test(previous));
}

/**
 * The bubbles one reply's text arrives as, in order. One paragraph is one bubble, as before;
 * an empty text is none.
 */
export function replyBubbles(text, { max = REPLY_BUBBLES_MAX } = {}) {
  const bubbles = [];
  for (const block of paragraphs(text)) {
    if (bubbles.length && joinsPrevious(bubbles.at(-1), block)) bubbles[bubbles.length - 1] += `\n\n${block}`;
    else bubbles.push(block);
  }
  return bubbles.length > max ? [...bubbles.slice(0, max - 1), bubbles.slice(max - 1).join('\n\n')] : bubbles;
}

/** The pause before the next bubble shows, as if it were being typed: longer for more words, never long. */
export function replyBubbleGapMs(next) {
  return Math.min(2200, 600 + 20 * String(next ?? '').length);
}

/**
 * The files a reply may attach: absolute paths to regular files that exist. Throws naming the first
 * that is not, so a broken attachment never reaches the person.
 */
export function attachableFiles(files) {
  return (Array.isArray(files) ? files : []).map(file => {
    const value = typeof file === 'string' ? file.trim() : '';
    if (!value || !path.isAbsolute(value)) throw new Error(`files take absolute paths: ${JSON.stringify(file)}`);
    let stats;
    try { stats = statSync(value); } catch { throw new Error(`no such file: ${value}`); }
    if (!stats.isFile()) throw new Error(`not a file: ${value}`);
    return value;
  });
}

// ── retained media cache (shared with T3 server RubatoMediaRetain.ts) ────────────────────
// Copies media files from transient locations (.aside sessions, /tmp) into
// ~/.rubato/cache/retained-media/<sha256(normalizedPath)><ext> so chat images stay readable
// after their original directory is cleaned up. Vacuum removes copies older than 7 days.
export const RETAINED_MEDIA_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const RETAINED_MEDIA_MAX_BYTES = 50 * 1024 * 1024;
const RETAINED_VACUUM_INTERVAL_MS = 60 * 60 * 1000;
const RETAINABLE_MEDIA_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.avif',
  '.mp4', '.mov', '.webm', '.mkv', '.m4v',
]);
const MARKDOWN_IMAGE_RE = /!\[[^\]\n]*\]\((?:<(\/[^>\n]+)>|(\/[^\s)"'\n]+)(?:\s+["'][^"'\n]*["'])?)\)/g;
let lastRetainedVacuumAt = 0;

export function retainedMediaDir(env = process.env) {
  const root = env?.RUBATO_HOME?.trim() || path.join(accountHome(env), '.rubato');
  return path.join(root, 'cache', 'retained-media');
}

export function retainedMediaPath(sourcePath, dir = retainedMediaDir()) {
  const normalized = path.resolve(sourcePath);
  const ext = path.extname(normalized).toLowerCase();
  const digest = createHash('sha256').update(normalized).digest('hex').slice(0, 32);
  return path.join(dir, `${digest}${ext}`);
}

export function vacuumRetainedMedia({ dir = retainedMediaDir(), maxAgeMs = RETAINED_MEDIA_MAX_AGE_MS, now = Date.now(), force = false } = {}) {
  if (!force && now - lastRetainedVacuumAt < RETAINED_VACUUM_INTERVAL_MS) return 0;
  lastRetainedVacuumAt = now;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(dir, entry.name);
    try {
      const info = statSync(full);
      if (now - info.mtimeMs > maxAgeMs) { unlinkSync(full); removed += 1; }
    } catch { /* ignore concurrent deletion */ }
  }
  return removed;
}

export function retainMediaFile(sourcePath, { dir, env = process.env, maxAgeMs = RETAINED_MEDIA_MAX_AGE_MS, maxBytes = RETAINED_MEDIA_MAX_BYTES, now = Date.now() } = {}) {
  if (typeof sourcePath !== 'string') return null;
  const trimmed = sourcePath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) return null;
  const normalized = path.resolve(trimmed);
  if (!RETAINABLE_MEDIA_EXTS.has(path.extname(normalized).toLowerCase())) return null;
  const resolvedDir = path.resolve(dir ?? retainedMediaDir(env));
  if (normalized.startsWith(`${resolvedDir}${path.sep}`)) return normalized;
  let srcStat;
  try { srcStat = statSync(normalized); } catch { return null; }
  if (!srcStat.isFile() || srcStat.size > maxBytes) return null;
  const dest = retainedMediaPath(normalized, resolvedDir);
  try {
    mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
    let needCopy = true;
    try {
      const dstStat = statSync(dest);
      if (dstStat.isFile() && dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs) {
        needCopy = false;
        const stamp = new Date(now);
        utimesSync(dest, stamp, stamp);
      }
    } catch { /* not cached yet */ }
    if (needCopy) {
      const tmp = `${dest}.${process.pid}.${now}.tmp`;
      copyFileSync(normalized, tmp);
      const stamp = new Date(now);
      try { utimesSync(tmp, stamp, stamp); } catch { /* best-effort */ }
      renameSync(tmp, dest);
    }
    vacuumRetainedMedia({ dir: resolvedDir, maxAgeMs, now });
    return dest;
  } catch {
    return null;
  }
}

export function retainMarkdownMedia(text, options = {}) {
  if (typeof text !== 'string' || !text.includes('![')) return [];
  const seen = new Set();
  const kept = [];
  for (const match of text.matchAll(MARKDOWN_IMAGE_RE)) {
    const raw = (match[1] ?? match[2] ?? '').trim();
    if (!raw || !path.isAbsolute(raw) || seen.has(raw)) continue;
    seen.add(raw);
    const dest = retainMediaFile(raw, options);
    if (dest) kept.push(dest);
  }
  return kept;
}

export function retainReplyMedia({ text, files, env = process.env, dir, now = Date.now() } = {}) {
  const opts = { env, ...(dir ? { dir } : {}), now };
  const kept = [];
  for (const file of Array.isArray(files) ? files : []) {
    const dest = retainMediaFile(file, opts);
    if (dest) kept.push(dest);
  }
  kept.push(...retainMarkdownMedia(text, opts));
  return kept;
}

/** Records one message `reply` or `say` showed the user, for `sentMessages`. */
export function recordTold(text, { at = Date.now(), via = REPLY_TOOL, toUser = true, to, chatId, env = process.env } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new TypeError(`${via} needs some text`);
  const file = segnoPaths(env).messengerSent;
  const row = {
    at: new Date(at).toISOString(),
    toUser: toUser !== false,
    ...(to ? { to } : {}),
    ...(chatId ? { chatId } : {}),
    text,
    via,
  };
  assertInHome(file, env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
  return row;
}

/** Messages that reached the user in the last `days` days, oldest first; `keyword` filters. */
export function sentMessages({ days = 2, keyword = '', now = Date.now(), env = process.env } = {}) {
  let raw;
  try { raw = readFileSync(segnoPaths(env).messengerSent, 'utf8'); } catch { return []; }
  const since = now - days * 24 * 60 * 60_000;
  const needle = String(keyword ?? '').trim().toLowerCase();
  const rows = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const at = Date.parse(row?.at);
    if (!Number.isFinite(at) || at < since || row.toUser === false || row.via === 'app-user') continue;
    const text = typeof row.text === 'string' ? row.text : '';
    if (needle && !text.toLowerCase().includes(needle)) continue;
    rows.push({ at, text, via: row.via ?? null, ...(row.media ? { media: row.media } : {}) });
  }
  return rows.sort((a, b) => a.at - b.at);
}

/** Roo's sent.sh output: one line each, or every message in full when a keyword was given. */
export function sentText(rows, { days = 2, keyword = '' } = {}) {
  const stamp = (at) => { const d = new Date(at); return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${localTime(at)}`; };
  const body = rows.map((row) => (keyword
    ? `===== ${stamp(row.at)}${row.media ? ` [${row.media}]` : ''}\n${row.text}\n`
    : `${stamp(row.at)}${row.media ? ` [${row.media}]` : ''} ${row.text.trim().split('\n')[0].slice(0, 80)}`));
  const head = rows.length ? '' : `(최근 ${days}일 보낸 톡 없음${keyword ? ` / 키워드 ${keyword}` : ''})\n`;
  return `${head}${body.join('\n')}\n\n-- ${rows.length}통 / 최근 ${days}일`.trim();
}

/** The memory store this folder resolves to, when its config names one. */
export function memoryAgentOf(env = process.env) {
  const { projectConfig } = segnoPaths(env);
  try {
    const raw = readFileSync(projectConfig, 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const config = JSON.parse(raw);
    return typeof config?.memory?.agent === 'string' ? config.memory.agent : undefined;
  } catch { return undefined; }
}

function fileOf(kind, date, env) {
  const paths = segnoPaths(env);
  if (kind === 'daily') return path.join(paths.memory, `${date}.md`);
  if (kind === 'diary') return path.join(paths.diary, `${date}.md`);
  throw new TypeError(`kind must be daily or diary, not ${String(kind)}`);
}

function noteFileOf(name, env) {
  if (typeof name !== 'string' || !NOTE_NAME.test(name)) throw new TypeError('a note needs a name of lowercase letters, digits and dashes');
  return path.join(segnoPaths(env).notes, `${name}.md`);
}

/** What one record holds today, or an empty string before its first entry. */
export function readRecord(kind, { date, env = process.env } = {}) {
  const file = fileOf(kind, date ?? localDate(), env);
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}

/** What one note holds, or an empty string. */
export function readNote(name, { env = process.env } = {}) {
  try { return readFileSync(noteFileOf(name, env), 'utf8'); } catch { return ''; }
}

/**
 * Appends one entry, the way Roo's live method keeps them.
 *
 * - daily: `## HH:MM` and a few lines. Written when one stretch of talk closes, so it reads as the
 *   day's skeleton: what was decided, what the user said in their own words, what is still open.
 * - diary: `## <scene>` — a named scene, not a clock time — and a `---` between two entries of the
 *   same day, so one day can be written twice without either part being rewritten.
 * - note: `## HH:MM` under `notes/<name>.md`, Segno's own working land.
 * - mood: the one line Segno falls asleep with (leaveMood), not appended anywhere.
 *
 * This only appends. A wrong line is not corrected by appending a correction: Segno rewrites that
 * line in the file itself (Roo daily-logging: "틀린 줄을 발견하면 그 줄을 맞는 줄로 바꿔"), and the
 * home's history keeps what it said before.
 */
export function record(kind, text, { at = Date.now(), date, name, heading, env = process.env } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new TypeError('a record needs some text');
  if (!RECORD_KINDS.includes(kind)) throw new TypeError(`kind must be one of ${RECORD_KINDS.join(', ')}`);
  if (kind === 'mood') {
    const mood = leaveMood(text, { now: at, env });
    return { kind, file: segnoPaths(env).mood, date: localDate(at), at: mood.at };
  }
  const day = date ?? localDate(at);
  const file = kind === 'note' ? noteFileOf(name, env) : fileOf(kind, day, env);
  const body = text.trim();
  const title = typeof heading === 'string' && heading.trim() ? oneLine(heading) : localTime(at);
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const separator = kind === 'diary' && existing.trim() ? '\n---\n' : '';
  const entry = `${separator}\n## ${title}\n${body}\n`;
  assertInHome(file, env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, entry, { mode: 0o600 });
  return { kind, file, date: day, at: new Date(at).toISOString() };
}

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** Removes one record file; used by tests and by nothing the companion does. */
export function forgetRecord(kind, { date, env = process.env } = {}) {
  rmSync(fileOf(kind, date ?? localDate(), env), { force: true });
}

