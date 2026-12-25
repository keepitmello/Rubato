// The companion (Segno): one always-on conversation above the leads. This module is the one
// place that knows where its files live and what they hold; the engine control tower, the role prompt
// and the app's Companion settings page all read and write through it.
//
//   ~/.rubato/companion/                 the companion's home and its conversation's folder
//     settings.json                      what the person chose in Settings › Companion
//     state.json                         which conversation is the companion (written by the control tower)
//     prompt/<piece>.md                  the person's version of one prompt piece
//     prompt/.base/<piece>.md            the product default that version was copied from
//     memory/MEMORY.md                   the resident memory piece (Roo MEMORY.md), kept by the dream
//
// The order is Roo's build.sh: preamble, soul, identity, user, companion, tools, then the resident
// memory in the last recency slot, and the closing piece (coda) at the very end of the whole system
// prompt, after whatever Rubato appends (system-prompt.mjs codaLast): "시작도 SOUL, 끝도 SOUL".
//
// Each prompt piece has a product default (harness/prompts/companion/<piece>.pi.md). A piece the
// person rewrote is read from prompt/<piece>.md; every other piece keeps following the default,
// so an update to Rubato still reaches the pieces nobody touched. The tools piece describes the
// real tools and moves with the code, so it has no personal version.
//
// A new home starts with the person's own copy of who Segno is (SEEDED_PIECES): setup copies the
// default into prompt/<piece>.md when that file is absent, and keeps the text it copied in
// prompt/.base/<piece>.md. The base is outside what the prompt composer reads, so it never joins
// the prompt; it lets a later compare tell what Rubato changed from what the person changed.
// The companion and tools pieces are Rubato's work rules and are never copied: they keep following
// updates. A personal file without a base was not seeded (an older home), so its base is unknown.
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { canonicalDirectory } from './canonicals.mjs';
import { accountHome, companionHomeFor, DEFAULT_QUIET_HOURS, DEFAULT_PROACTIVE_CAP, MAX_PROACTIVE_CAP } from './home.mjs';
import { PIECES } from './pieces.mjs';
import { SCHEDULE_SOURCE_LIMIT, normalizeSource } from './schedule.mjs';
import { appDataDir, DEFAULT_COMPANION_ID, listCompanions, registryPath, usesGardener, usesProductTexts } from './registry.mjs';
import { normalizeReplyTargets, validateReplyTargetsPatch } from './reply-targets.mjs';

export { PIECES };

/** The session entry that marks a conversation as the companion (pi-server session-files create). */
export const COMPANION_ENTRY = 'rubato.companion';
/** The role the engine gives the companion's runtime (rubato-pi role-contract). */
export const COMPANION_ROLE = 'companion';
export const COMPANION_TITLE = 'Segno';

/** The pieces a home starts with as the person's own copy: who Segno is, and who they are. */
export const SEEDED_PIECES = Object.freeze(['preamble', 'soul', 'identity', 'user']);
const PIECE_IDS = new Set(PIECES.map((piece) => piece.id));
/**
 * A companion the app made starts from these instead of Segno's: the same temperament (a young
 * wolf, a puppy with the user), but nameless. Their slots (`{{name}}` …) are filled from the
 * companion's profile when the prompt is composed (renderProfile), so a name never has to be
 * written into a person's own text. The other pieces are Rubato's own and shared with Segno.
 */
export const NEW_COMPANION_DEFAULTS = 'new';
const NEW_COMPANION_PIECES = new Set(SEEDED_PIECES);
/** A personal piece larger than this is refused: it rides on every request. */
export const PIECE_LIMIT = 64 * 1024;

// Preserve the short intervals selected in existing homes as well as longer idle stretches.
export const HEARTBEAT_MINUTES = Object.freeze([15, 30, 45, 60, 90, 100, 120, 180, 240, 360]);
export const HEARTBEAT_JITTER_MINUTES = Object.freeze([0, 5, 10, 15]);
export const QUIET_HOUR_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export { DEFAULT_QUIET_HOURS };
const validCap = cap => Number.isInteger(cap) && cap >= 0 && cap <= MAX_PROACTIVE_CAP;
/** A personal note on Own Time and wake wishes. */
export const REFLECT_NOTE_LIMIT = 2000;
/**
 * What a companion takes to the user instead of approving a lead's plan itself (settings
 * `approval.askFirst`, written by the person). Null keeps this default; an empty text means nothing
 * beyond what goes outside, which is asked every time and is not part of this text. The person's own
 * text is used as written. It reaches the companion's prompt (composeCompanionPrompt) and every lead
 * it starts (pi-server session-link, message.mjs), so the two read one list (intent segno-lead-depth).
 */
export const DEFAULT_ASK_FIRST = [
  'Screens and design: screens, wording, anything customers or merchants see',
  'Hard-to-reverse changes: money and ledger rules, database structure, APIs promised outside',
  'Forks with a large difference in cost or time',
  "Conflicts with the user's standing principles, as the companion remembers them",
  'Four or more team members, or work that runs past a day',
].map((line) => `- ${line}`).join('\n');
export const ASK_FIRST_LIMIT = 4000;
/** The text the companion and its leads go by: the person's own, else the default. */
export function askFirstText(settings) {
  const own = settings?.approval?.askFirst;
  return typeof own === 'string' ? own : DEFAULT_ASK_FIRST;
}
/**
 * `call.effort` is the companion conversation's effort while a voice call is open (call bridge
 * pi-runtime companion-home/call.mjs); `conversation` leaves the conversation's own level alone.
 * Medium by default: a call waits on each turn, and high made thinking turns 1.5–2 s slower (user 2026-11-14).
 */
export const CALL_EFFORTS = Object.freeze(['conversation', 'low', 'medium', 'high']);
/**
 * `call.voiceModel` names an optional dedicated fast model for live voice calls (intent
 * companion-call-voice-front). Null keeps the call on the main companion session as before.
 * Normalized stored shape when enabled: `{ model: "<provider>/<id>", effort: "low" | "medium" | "high" }`.
 */
export const VOICE_MODEL_EFFORTS = Object.freeze(['low', 'medium', 'high']);
export const DEFAULT_VOICE_MODEL_EFFORT = 'medium';
const VOICE_MODEL_ID = /^[A-Za-z0-9][\w.-]*\/[^\s]{1,200}$/;
const INTERNAL_AGY_PREFIX = 'rubato-companion-acp';

function validVoiceModelId(raw) {
  const model = typeof raw === 'string' ? raw.trim() : '';
  if (!VOICE_MODEL_ID.test(model)) return null;
  const provider = model.slice(0, model.indexOf('/'));
  if (provider.startsWith(INTERNAL_AGY_PREFIX)) return null;
  return model;
}

export function normalizeVoiceModel(value) {
  if (value == null || value === '' || value === 'off') return null;
  if (typeof value === 'string') {
    const model = validVoiceModelId(value);
    return model ? { model, effort: DEFAULT_VOICE_MODEL_EFFORT } : null;
  }
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).some((key) => key !== 'model' && key !== 'effort')) return null;
  const model = validVoiceModelId(value.model);
  if (!model) return null;
  if (value.effort !== undefined && !VOICE_MODEL_EFFORTS.includes(value.effort)) return null;
  return { model, effort: value.effort ?? DEFAULT_VOICE_MODEL_EFFORT };
}
/**
 * `dream.docs` is the dream's second job, document upkeep (dream/docs.mjs, dream/docs.md): how often
 * it comes (`cadence`) and the folders or files it tends (`roots`). Each root is `{ path, mode }`:
 * `edit` changes it in place and is only for a place inside the companion's home; `branch` works in
 * a git worktree of the root's repository and leaves its commits on a `dream/docs-YYYYMMDD` branch for
 * review; `report` only reads. Explicitly clearing the roots disables upkeep.
 */
export const DOCS_CADENCES = Object.freeze(['off', 'daily', 'weekly', 'monthly']);
export const DOCS_ROOT_MODES = Object.freeze(['edit', 'branch', 'report']);
export const DOCS_ROOT_LIMIT = 20;
/**
 * Notification/wake kinds a companion can whitelist to steer straight into a running turn
 * instead of waiting in the batch queue until the turn ends. Applies identically on Claude (Pi)
 * and Antigravity ACP.
 */
export const STEER_ALLOW_KINDS = Object.freeze([
  'inbox',
  'channel',
  'notice',
  'schedule',
  'heartbeat',
  'greeting',
  'wake',
  'recall',
  'sleep',
  'persona-review',
  'call',
  'game',
]);

/** Which steering-whitelist entry a session-link delivery matches, or undefined if none. */
export function steerKeyForDelivery(data) {
  if (!data || typeof data !== 'object') return undefined;
  if (data.kind === 'wake' && typeof data.what === 'string') {
    // Explicitly routine inbox wakes queue until idle; urgent and legacy unclassified inbox wakes may steer.
    if (data.what === 'inbox' && (
      data.urgent === false
      || data.class === 'info'
      || data.class === 'act'
      || data.priority === 'normal'
      || data.priority === 'routine'
      || data.priority === 'low'
    )) {
      return undefined;
    }
    return data.what;
  }
  if (data.kind === 'notice' || data.kind === 'channel') return data.kind;
  return undefined;
}
/**
 * `dream.models` is this companion's own dream ladder: the models its memory dream and its docs job
 * run on, in fallback order, each `{ model: "<provider>/<id>", reasoning? }` as in the global
 * `memory.dream.models`. Empty (the default) means the global ladder, then connected providers
 * (dream/service.mjs resolveModels).
 */
export const DREAM_MODEL_LIMIT = 8;
/** The reasoning levels a rung may name: config-core REASONING_LEVELS (a test keeps the two the same). */
export const DREAM_REASONING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const DREAM_MODEL_ID = /^[A-Za-z0-9][\w.-]*\/[^\s]{1,200}$/;

/** One rung as stored, `{ model, reasoning? }`, from a string or an object; undefined when it is not one. */
function dreamRung(entry) {
  const value = typeof entry === 'string' ? { model: entry } : entry;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (Object.keys(value).some((key) => key !== 'model' && key !== 'reasoning')) return undefined;
  const model = typeof value.model === 'string' ? value.model.trim() : '';
  if (!DREAM_MODEL_ID.test(model)) return undefined;
  if (value.reasoning !== undefined && !DREAM_REASONING_LEVELS.includes(value.reasoning)) return undefined;
  return value.reasoning === undefined ? { model } : { model, reasoning: value.reasoning };
}

function normalizeDreamModels(value) {
  const seen = new Set();
  return (Array.isArray(value) ? value : []).map(dreamRung)
    .filter((rung) => rung && !seen.has(rung.model) && seen.add(rung.model)).slice(0, DREAM_MODEL_LIMIT);
}
export const DEFAULT_SETTINGS = Object.freeze({
  enabled: false,
  heartbeat: Object.freeze({
    enabled: true,
    everyMinutes: 100,
    dailyCap: DEFAULT_PROACTIVE_CAP,
    jitterMinutes: 10,
    quietHours: DEFAULT_QUIET_HOURS,
    quietDuringWish: true,
    reflectNote: '',
  }),
  greetings: Object.freeze({ enabled: true, morning: true, night: true, morningTime: '09:07', nightTime: '00:07' }),
  schedule: Object.freeze({ sources: Object.freeze([]) }),
  location: Object.freeze({ source: '' }),
  call: Object.freeze({ effort: 'medium', voiceModel: null }),
  dream: Object.freeze({ models: Object.freeze([]), docs: Object.freeze({ cadence: 'weekly', roots: Object.freeze([
    Object.freeze({ path: './memory/work', mode: 'edit' }),
    Object.freeze({ path: './prompt', mode: 'report' }),
  ]) }) }),
  reply: Object.freeze({ targets: Object.freeze({}) }),
  steer: Object.freeze({ allow: Object.freeze([]) }),
  approval: Object.freeze({ askFirst: null }),
  prompts: Object.freeze({ autoProposeUpdates: true }),
});
/** A location source longer than this is not a path. */
const LOCATION_SOURCE_LIMIT = 2048;

/** `./` names this companion's home (never process.cwd); `~/` names the account home. */
export function docsRootPath(value, env = process.env) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > LOCATION_SOURCE_LIMIT || /[\u0000-\u001f]/.test(text)) return undefined;
  if (/^~(?:[\\/]|$)/.test(text)) return path.join(accountHome(env), ...text.slice(2).split(/[\\/]/));
  if (/^\.[\\/]/.test(text)) {
    const parts = text.slice(2).split(/[\\/]/);
    if (parts.includes('..')) return undefined;
    return path.join(companionHome(env), ...parts);
  }
  return path.isAbsolute(text) ? path.resolve(text) : undefined;
}

const insideOf = (root, target) => { const rel = path.relative(root, target); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

/**
 * Why a docs root cannot be kept, or undefined when it can: an explicit base is required,
 * `edit` only inside the companion's home (anywhere else a change would have no review), and a
 * place inside the home is never a `branch` (the home keeps its own history).
 */
export function docsRootProblem(root, env = process.env) {
  if (!root || typeof root !== 'object' || Array.isArray(root)) return 'each docs root is { path, mode }';
  const full = docsRootPath(root.path, env);
  if (!full) return 'a docs root path is absolute or starts with ~/ or ./';
  if (!DOCS_ROOT_MODES.includes(root.mode)) return `a docs root's mode is one of ${DOCS_ROOT_MODES.join(', ')}`;
  const inHome = insideOf(companionHome(env), full);
  if (root.mode === 'edit' && !inHome) return "edit is only for a place inside the companion's home; a repository is a branch root, anything else a report root";
  if (root.mode === 'branch' && inHome) return "the companion's home is an edit or report root, never a branch";
  return undefined;
}

function normalizeDocs(value, env) {
  const input = value && typeof value === 'object' ? value : {};
  const seen = new Set();
  // Hand-registered homes may have a different layout. Never opt them in implicitly.
  const defaults = input.roots === undefined && usesProductTexts(env) ? DEFAULT_SETTINGS.dream.docs.roots : [];
  const roots = (Array.isArray(input.roots) ? input.roots : defaults)
    .filter((root) => !docsRootProblem(root, env))
    .map((root) => ({ path: root.path.trim(), mode: root.mode }))
    .filter((root) => !seen.has(root.path) && seen.add(root.path))
    .slice(0, DOCS_ROOT_LIMIT);
  return { cadence: DOCS_CADENCES.includes(input.cadence) ? input.cadence : DEFAULT_SETTINGS.dream.docs.cadence, roots };
}

export const companionHome = companionHomeFor;

export function companionPaths(env = process.env) {
  const home = companionHome(env);
  return { home, settings: path.join(home, 'settings.json'), state: path.join(home, 'state.json'),
    following: path.join(home, 'following.json'), finished: path.join(home, 'finished.json'),
    panel: path.join(home, 'panel.json'), dismissed: path.join(home, 'dismissed.json'), art: path.join(home, 'art'), prompt: path.join(home, 'prompt'),
    // What the app keeps about a companion lives outside its home (appDataDir), so a registered
    // existing home's records and history stay exactly as they were.
    profile: path.join(appDataDir(env), 'profile.json'), proposals: path.join(appDataDir(env), 'proposals') };
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error?.code === 'ENOENT') return undefined; if (error instanceof SyntaxError) return undefined; throw error; }
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, file);
}

/** Settings as stored, with every missing or malformed field at its default. */
export function normalizeSettings(value, env = process.env) {
  const input = value && typeof value === 'object' ? value : {};
  const heartbeat = input.heartbeat && typeof input.heartbeat === 'object' ? input.heartbeat : {};
  const quietHours = heartbeat.quietHours && typeof heartbeat.quietHours === 'object' ? heartbeat.quietHours : {};
  // A home from before the greetings kept `dailyReport`; its switch is the greetings' switch now.
  const greetings = input.greetings && typeof input.greetings === 'object' ? input.greetings
    : input.dailyReport && typeof input.dailyReport === 'object' ? input.dailyReport : {};
  const call = input.call && typeof input.call === 'object' ? input.call : {};
  const location = input.location && typeof input.location === 'object' ? input.location : {};
  const prompts = input.prompts && typeof input.prompts === 'object' ? input.prompts : {};
  const steerSeen = new Set();
  const steerAllow = (Array.isArray(input.steer?.allow) ? input.steer.allow : [])
    .filter((kind) => typeof kind === 'string' && STEER_ALLOW_KINDS.includes(kind) && !steerSeen.has(kind) && steerSeen.add(kind));
  // An older home kept one schedule path as `career.schedule`; it reads as one markdown source.
  const listed = Array.isArray(input.schedule?.sources) ? input.schedule.sources
    : typeof input.career?.schedule === 'string' && input.career.schedule.trim() ? [{ kind: 'markdown', location: input.career.schedule }] : [];
  const seen = new Set();
  const sources = listed.map(normalizeSource).filter((source) => source && !seen.has(source.location) && seen.add(source.location))
    .slice(0, SCHEDULE_SOURCE_LIMIT);
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_SETTINGS.enabled,
    heartbeat: {
      enabled: typeof heartbeat.enabled === 'boolean' ? heartbeat.enabled : DEFAULT_SETTINGS.heartbeat.enabled,
      dailyCap: validCap(heartbeat.dailyCap) ? heartbeat.dailyCap : DEFAULT_PROACTIVE_CAP,
      everyMinutes: HEARTBEAT_MINUTES.includes(heartbeat.everyMinutes) ? heartbeat.everyMinutes : DEFAULT_SETTINGS.heartbeat.everyMinutes,
      jitterMinutes: HEARTBEAT_JITTER_MINUTES.includes(heartbeat.jitterMinutes)
        ? heartbeat.jitterMinutes
        : DEFAULT_SETTINGS.heartbeat.jitterMinutes,
      quietHours: {
        enabled: typeof quietHours.enabled === 'boolean' ? quietHours.enabled : DEFAULT_QUIET_HOURS.enabled,
        start: typeof quietHours.start === 'string' && QUIET_HOUR_RE.test(quietHours.start.trim())
          ? quietHours.start.trim() : DEFAULT_QUIET_HOURS.start,
        end: typeof quietHours.end === 'string' && QUIET_HOUR_RE.test(quietHours.end.trim())
          ? quietHours.end.trim() : DEFAULT_QUIET_HOURS.end,
      },
      quietDuringWish: typeof heartbeat.quietDuringWish === 'boolean' ? heartbeat.quietDuringWish : DEFAULT_SETTINGS.heartbeat.quietDuringWish,
      reflectNote: typeof heartbeat.reflectNote === 'string' ? heartbeat.reflectNote.trim().slice(0, REFLECT_NOTE_LIMIT) : DEFAULT_SETTINGS.heartbeat.reflectNote,
    },
    greetings: Object.fromEntries(Object.entries(DEFAULT_SETTINGS.greetings).map(([key, fallback]) =>
      [key, typeof fallback === 'string'
        ? (typeof greetings[key] === 'string' && QUIET_HOUR_RE.test(greetings[key]) ? greetings[key] : fallback)
        : typeof greetings[key] === 'boolean' ? greetings[key] : fallback])),
    schedule: { sources },
    location: { source: typeof location.source === 'string' && location.source.trim().length <= LOCATION_SOURCE_LIMIT
      ? location.source.trim() : DEFAULT_SETTINGS.location.source },
    call: {
      effort: CALL_EFFORTS.includes(call.effort) ? call.effort : DEFAULT_SETTINGS.call.effort,
      voiceModel: normalizeVoiceModel(call.voiceModel),
    },
    dream: { models: normalizeDreamModels(input.dream?.models), docs: normalizeDocs(input.dream?.docs, env) },
    reply: { targets: normalizeReplyTargets(input.reply?.targets) },
    steer: { allow: steerAllow },
    approval: { askFirst: typeof input.approval?.askFirst === 'string' && input.approval.askFirst.trim().length <= ASK_FIRST_LIMIT
      ? input.approval.askFirst.trim() : DEFAULT_SETTINGS.approval.askFirst },
    prompts: {
      autoProposeUpdates: typeof prompts.autoProposeUpdates === 'boolean'
        ? prompts.autoProposeUpdates
        : DEFAULT_SETTINGS.prompts.autoProposeUpdates,
    },
  };
}

export function readSettings(env = process.env) {
  return normalizeSettings(readJson(companionPaths(env).settings), env);
}

/** Applies `patch` over the stored settings; a field outside the schema is refused. */
export function writeSettings(patch, env = process.env) {
  if (!patch || typeof patch !== 'object') throw new TypeError('settings patch must be an object');
  const current = readSettings(env);
  if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') throw new TypeError('enabled must be true or false');
  const heartbeat = patch.heartbeat;
  if (heartbeat !== undefined) {
    if (!heartbeat || typeof heartbeat !== 'object') throw new TypeError('heartbeat must be an object');
    if (heartbeat.enabled !== undefined && typeof heartbeat.enabled !== 'boolean') throw new TypeError('heartbeat.enabled must be true or false');
    if (heartbeat.dailyCap !== undefined && !validCap(heartbeat.dailyCap))
      throw new TypeError(`heartbeat.dailyCap must be an integer between 0 and ${MAX_PROACTIVE_CAP}`);
    if (heartbeat.everyMinutes !== undefined && !HEARTBEAT_MINUTES.includes(heartbeat.everyMinutes))
      throw new TypeError(`heartbeat.everyMinutes must be one of ${HEARTBEAT_MINUTES.join(', ')}`);
    if (heartbeat.jitterMinutes !== undefined && !HEARTBEAT_JITTER_MINUTES.includes(heartbeat.jitterMinutes))
      throw new TypeError(`heartbeat.jitterMinutes must be one of ${HEARTBEAT_JITTER_MINUTES.join(', ')}`);
    if (heartbeat.quietHours !== undefined) {
      const qh = heartbeat.quietHours;
      if (!qh || typeof qh !== 'object' || Array.isArray(qh)) throw new TypeError('heartbeat.quietHours must be an object');
      if (qh.enabled !== undefined && typeof qh.enabled !== 'boolean') throw new TypeError('heartbeat.quietHours.enabled must be true or false');
      if (qh.start !== undefined && (typeof qh.start !== 'string' || !QUIET_HOUR_RE.test(qh.start.trim())))
        throw new TypeError('heartbeat.quietHours.start must be HH:MM');
      if (qh.end !== undefined && (typeof qh.end !== 'string' || !QUIET_HOUR_RE.test(qh.end.trim())))
        throw new TypeError('heartbeat.quietHours.end must be HH:MM');
    }
    if (heartbeat.quietDuringWish !== undefined && typeof heartbeat.quietDuringWish !== 'boolean') throw new TypeError('heartbeat.quietDuringWish must be true or false');
    if (heartbeat.reflectNote !== undefined && typeof heartbeat.reflectNote !== 'string') throw new TypeError('heartbeat.reflectNote must be text');
    if (typeof heartbeat.reflectNote === 'string' && heartbeat.reflectNote.trim().length > REFLECT_NOTE_LIMIT)
      throw new TypeError(`heartbeat.reflectNote holds at most ${REFLECT_NOTE_LIMIT} characters`);
  }
  const greetings = patch.greetings;
  if (greetings !== undefined) {
    if (!greetings || typeof greetings !== 'object') throw new TypeError('greetings must be an object');
    for (const key of Object.keys(DEFAULT_SETTINGS.greetings)) {
      if (key.endsWith('Time')) {
        if (greetings[key] !== undefined && (typeof greetings[key] !== 'string' || !QUIET_HOUR_RE.test(greetings[key])))
          throw new TypeError(`greetings.${key} must be HH:MM`);
        continue;
      }
      if (greetings[key] !== undefined && typeof greetings[key] !== 'boolean') throw new TypeError(`greetings.${key} must be true or false`);
    }
  }
  const call = patch.call;
  let nextVoiceModel = current.call.voiceModel;
  if (call !== undefined) {
    if (!call || typeof call !== 'object' || Array.isArray(call)) throw new TypeError('call must be an object');
    if (call.effort !== undefined && !CALL_EFFORTS.includes(call.effort))
      throw new TypeError(`call.effort must be one of ${CALL_EFFORTS.join(', ')}`);
    if (call.voiceModel !== undefined) {
      const vm = call.voiceModel;
      if (vm === null || vm === '' || vm === 'off') {
        nextVoiceModel = null;
      } else if (typeof vm === 'string') {
        const model = validVoiceModelId(vm);
        if (!model) {
          throw new TypeError('call.voiceModel must be null, "off", "<provider>/<id>", or { model, effort }');
        }
        nextVoiceModel = { model, effort: DEFAULT_VOICE_MODEL_EFFORT };
      } else if (vm && typeof vm === 'object' && !Array.isArray(vm)) {
        const extra = Object.keys(vm).filter((key) => key !== 'model' && key !== 'effort');
        if (extra.length) {
          throw new TypeError(`call.voiceModel takes only model and effort, not ${extra.join(', ')}`);
        }
        if (vm.effort !== undefined && !VOICE_MODEL_EFFORTS.includes(vm.effort)) {
          throw new TypeError(`call.voiceModel.effort must be one of ${VOICE_MODEL_EFFORTS.join(', ')}`);
        }
        if (vm.model !== undefined) {
          const model = validVoiceModelId(vm.model);
          if (!model) {
            throw new TypeError('call.voiceModel.model must be "<provider>/<id>"');
          }
          nextVoiceModel = { model, effort: vm.effort ?? DEFAULT_VOICE_MODEL_EFFORT };
        } else {
          if (!current.call.voiceModel?.model) {
            throw new TypeError('call.voiceModel.model must be "<provider>/<id>"');
          }
          if (vm.effort === undefined) {
            throw new TypeError('call.voiceModel must specify model or effort');
          }
          nextVoiceModel = { model: current.call.voiceModel.model, effort: vm.effort };
        }
      } else {
        throw new TypeError('call.voiceModel must be null, "off", "<provider>/<id>", or { model, effort }');
      }
    }
  }
  const location = patch.location;
  if (location !== undefined) {
    if (!location || typeof location !== 'object') throw new TypeError('location must be an object');
    if (location.source !== undefined && (typeof location.source !== 'string' || location.source.trim().length > LOCATION_SOURCE_LIMIT))
      throw new TypeError('location.source is the path of a location file, or empty for none');
  }
  const schedule = patch.schedule;
  if (schedule !== undefined) {
    if (!schedule || typeof schedule !== 'object') throw new TypeError('schedule must be an object');
    if (schedule.sources !== undefined) {
      if (!Array.isArray(schedule.sources)) throw new TypeError('schedule.sources must be a list');
      if (schedule.sources.length > SCHEDULE_SOURCE_LIMIT) throw new TypeError(`schedule.sources holds at most ${SCHEDULE_SOURCE_LIMIT} sources`);
      for (const source of schedule.sources) {
        if (!normalizeSource(source)) throw new TypeError('each schedule source needs a location: an ICS address, an .ics file or a schedule file');
        if (source?.kind !== undefined && source.kind !== 'ics' && source.kind !== 'markdown') throw new TypeError("a schedule source's kind is 'ics' or 'markdown'");
      }
    }
  }
  const dream = patch.dream;
  if (dream !== undefined) {
    if (!dream || typeof dream !== 'object' || Array.isArray(dream)) throw new TypeError('dream must be an object');
    if (dream.models !== undefined) {
      if (!Array.isArray(dream.models)) throw new TypeError('dream.models must be a list');
      if (dream.models.length > DREAM_MODEL_LIMIT) throw new TypeError(`dream.models holds at most ${DREAM_MODEL_LIMIT} models`);
      const seen = new Set();
      for (const entry of dream.models) {
        const rung = dreamRung(entry);
        if (!rung) throw new TypeError(`each dream model is "<provider>/<id>" or { model, reasoning } with reasoning one of ${DREAM_REASONING_LEVELS.join(', ')}`);
        if (seen.has(rung.model)) throw new TypeError(`dream.models names ${rung.model} twice`);
        seen.add(rung.model);
      }
    }
    const docs = dream.docs;
    if (docs !== undefined) {
      if (!docs || typeof docs !== 'object' || Array.isArray(docs)) throw new TypeError('dream.docs must be an object');
      if (docs.cadence !== undefined && !DOCS_CADENCES.includes(docs.cadence))
        throw new TypeError(`dream.docs.cadence must be one of ${DOCS_CADENCES.join(', ')}`);
      if (docs.roots !== undefined) {
        if (!Array.isArray(docs.roots)) throw new TypeError('dream.docs.roots must be a list');
        if (docs.roots.length > DOCS_ROOT_LIMIT) throw new TypeError(`dream.docs.roots holds at most ${DOCS_ROOT_LIMIT} roots`);
        const seen = new Set();
        for (const root of docs.roots) {
          const problem = docsRootProblem(root, env);
          if (problem) throw new TypeError(problem);
          // One place, one mode: a second entry for the same place would be dropped on reading.
          const full = docsRootPath(root.path, env);
          if (seen.has(full)) throw new TypeError(`dream.docs.roots names ${root.path.trim()} twice; keep one entry with one mode`);
          seen.add(full);
        }
      }
    }
  }
  const reply = patch.reply;
  if (reply !== undefined) {
    if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new TypeError('reply must be an object');
    if (reply.targets !== undefined) validateReplyTargetsPatch(reply.targets);
  }
  const steer = patch.steer;
  if (steer !== undefined) {
    if (!steer || typeof steer !== 'object' || Array.isArray(steer)) throw new TypeError('steer must be an object');
    if (steer.allow !== undefined) {
      if (!Array.isArray(steer.allow)) throw new TypeError('steer.allow must be a list');
      for (const kind of steer.allow) {
        if (typeof kind !== 'string' || !STEER_ALLOW_KINDS.includes(kind)) {
          throw new TypeError(`steer.allow entries must be one of ${STEER_ALLOW_KINDS.join(', ')}`);
        }
      }
    }
  }
  let mergedReplyTargets = current.reply.targets;
  if (reply?.targets !== undefined) {
    mergedReplyTargets = { ...current.reply.targets };
    for (const [rawAlias, entry] of Object.entries(reply.targets)) {
      const alias = rawAlias.trim();
      if (entry === null) delete mergedReplyTargets[alias];
      else mergedReplyTargets[alias] = entry;
    }
  }
  const approval = patch.approval;
  if (approval !== undefined) {
    if (!approval || typeof approval !== 'object' || Array.isArray(approval)) throw new TypeError('approval must be an object');
    if (approval.askFirst !== undefined && approval.askFirst !== null && typeof approval.askFirst !== 'string')
      throw new TypeError('approval.askFirst must be text, or null for the default');
    if (typeof approval.askFirst === 'string' && approval.askFirst.trim().length > ASK_FIRST_LIMIT)
      throw new TypeError(`approval.askFirst holds at most ${ASK_FIRST_LIMIT} characters`);
  }
  const prompts = patch.prompts;
  if (prompts !== undefined) {
    if (!prompts || typeof prompts !== 'object' || Array.isArray(prompts)) throw new TypeError('prompts must be an object');
    if (prompts.autoProposeUpdates !== undefined && typeof prompts.autoProposeUpdates !== 'boolean')
      throw new TypeError('prompts.autoProposeUpdates must be true or false');
  }
  const { dailyReport: _old, career: _career, ...rest } = patch;
  const next = normalizeSettings({ ...current, ...rest,
    heartbeat: {
      ...current.heartbeat,
      ...heartbeat,
      quietHours: { ...current.heartbeat.quietHours, ...(heartbeat?.quietHours ?? {}) },
    },
    greetings: { ...current.greetings, ...greetings }, schedule: { ...current.schedule, ...schedule },
    location: { ...current.location, ...location }, call: { ...current.call, ...call, voiceModel: nextVoiceModel },
    dream: { ...current.dream, ...dream, docs: { ...current.dream.docs, ...dream?.docs } },
    reply: { targets: mergedReplyTargets },
    steer: { allow: steer?.allow !== undefined ? steer.allow : current.steer.allow },
    approval: { ...current.approval, ...approval },
    prompts: { ...current.prompts, ...prompts } }, env);
  const file = companionPaths(env).settings;
  const stored = { ...next };
  if (patch.enabled === undefined && typeof readJson(file)?.enabled !== 'boolean') delete stored.enabled;
  writeJson(file, stored);
  return next;
}

/**
 * What the control tower keeps: `greeted` is the local date (YYYY-MM-DD) each greeting last went out (Roo's
 * state/cron-last-run.json), `heartbeat` the last tick, `woke` the last boundary Segno was woken for
 * and what is still owed (a seed, or the recall that follows a fresh one), `sleptIn` the window
 * (that boundary, null before the first) the companion was last put to sleep in,
 * `inboxWake` how far the listener's wake lines were read.
 */
export function readState(env = process.env) {
  const state = readJson(companionPaths(env).state);
  const greeted = state?.greeted && typeof state.greeted === 'object' ? Object.fromEntries(['night', 'morning']
    .filter((slot) => typeof state.greeted[slot] === 'string').map((slot) => [slot, state.greeted[slot]])) : undefined;
  const woke = state?.woke && typeof state.woke === 'object' && (typeof state.woke.boundary === 'string' || state.woke.boundary === null)
    ? { boundary: state.woke.boundary,
      ...(['fresh', 'compact', 'recall'].includes(state.woke.pending) ? { pending: state.woke.pending } : {}),
      ...(Number.isFinite(state.woke.at) ? { at: state.woke.at } : {}) } : undefined;
  const healthAlert = state?.healthAlert && typeof state.healthAlert === 'object' && !Array.isArray(state.healthAlert)
    ? {
      ...(Number.isFinite(state.healthAlert.armedAt) ? { armedAt: state.healthAlert.armedAt } : {}),
      ...(Number.isInteger(state.healthAlert.seq) && state.healthAlert.seq >= 0 ? { seq: state.healthAlert.seq } : {}),
      components: state.healthAlert.components && typeof state.healthAlert.components === 'object' && !Array.isArray(state.healthAlert.components)
        ? Object.fromEntries(Object.entries(state.healthAlert.components).filter(([k, v]) => typeof k === 'string' && typeof v === 'string'))
        : {},
    } : undefined;
  return {
    ...(typeof state?.sessionId === 'string' && state.sessionId ? { sessionId: state.sessionId } : {}),
    ...(greeted ? { greeted } : {}),
    ...(typeof state?.sleptIn === 'string' || state?.sleptIn === null ? { sleptIn: state.sleptIn } : {}),
    // Own Time count for this local date; since anchors absence even before a first user message.
    ...(state?.heartbeat && Number.isFinite(state.heartbeat.at) ? { heartbeat: { tick: state.heartbeat.tick, at: state.heartbeat.at,
      ...(Number.isFinite(state.heartbeat.since) ? { since: state.heartbeat.since } : {}) } } : {}),
    ...(woke ? { woke } : {}),
    // How far the control tower has read the listener's wake lines (inbox.mjs inboxWakePath), in bytes.
    ...(Number.isInteger(state?.inboxWake?.offset) && state.inboxWake.offset >= 0 ? { inboxWake: { offset: state.inboxWake.offset } } : {}),
    // The last docs report the control tower delivered (dream/docs.mjs docsReportLine), by run id.
    ...(typeof state?.docsReportSeen === 'string' && state.docsReportSeen ? { docsReportSeen: state.docsReportSeen } : {}),
    // The picture (manage.mjs iconSourceKey) the control tower last asked a line icon for, asked once each.
    ...(typeof state?.iconAskedFor === 'string' && state.iconAskedFor ? { iconAskedFor: state.iconAskedFor } : {}),
    // Last alerted health status per subsystem so HEALTH lines fire once per transition (control-tower.mjs healthDue).
    ...(healthAlert ? { healthAlert } : {}),
  };
}

/** Merges `patch` over the stored state. */
export function writeState(patch, env = process.env) {
  writeJson(companionPaths(env).state, { ...readState(env), ...patch });
}

/**
 * The conversations the engine follows for the companion while their handed work can still go on
 * (pi-server companion-follow.mjs), kept across engine restarts.
 */
export function followingStore(env = process.env) {
  const file = companionPaths(env).following;
  return {
    load: () => { const value = readJson(file); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; },
    save: (records) => writeJson(file, records),
    /** A followed conversation's handed work ended and the companion was told. */
    finished: (entry) => writeFinished(entry, env),
    /** While the companion is turned off, its notices wait: a lead's end does not wake it. */
    paused: () => !readSettings(env).enabled,
  };
}

/** How many recently finished handoffs the companion's space keeps, and for how long. */
export const FINISHED_LIMITS = Object.freeze({ count: 100, ageMs: 7 * 24 * 60 * 60_000 });

/** Recently finished handoffs, newest first. */
export function readFinished(env = process.env, { now = Date.now() } = {}) {
  const value = readJson(companionPaths(env).finished);
  return (Array.isArray(value) ? value : [])
    .filter((entry) => typeof entry?.sessionId === 'string' && Number.isFinite(entry.at) && now - entry.at <= FINISHED_LIMITS.ageMs)
    .sort((a, b) => b.at - a.at).slice(0, FINISHED_LIMITS.count);
}

function writeFinished(entry, env) {
  const at = Number.isFinite(entry?.at) ? entry.at : Date.now();
  const rest = readFinished(env, { now: at }).filter((item) => item.sessionId !== entry.sessionId);
  writeJson(companionPaths(env).finished, [{ ...entry, at }, ...rest].slice(0, FINISHED_LIMITS.count));
}

/** One ending of handed work: the same conversation can finish again later, and that ending shows anew. */
const endingKey = (entry) => `${entry.sessionId}@${entry.at}`;

/** The endings the person closed in the companion's space; kept as long as the endings themselves. */
export function readDismissed(env = process.env, { now = Date.now() } = {}) {
  const value = readJson(companionPaths(env).dismissed);
  return (Array.isArray(value) ? value : [])
    .filter((entry) => typeof entry?.sessionId === 'string' && Number.isFinite(entry.at) && now - entry.at <= FINISHED_LIMITS.ageMs);
}

/**
 * Closes endings in the companion's space: they leave the panel and do not come back. Only the
 * panel forgets them; the conversations and the companion's own record of the ending stay.
 */
export function dismissFinished(entries, env = process.env, { now = Date.now() } = {}) {
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry?.sessionId !== 'string' || !entry.sessionId || !Number.isFinite(entry?.at)))
    throw new TypeError('Each ending to close needs its sessionId and at.');
  const kept = readDismissed(env, { now });
  const known = new Set(kept.map(endingKey));
  const added = entries.filter((entry) => !known.has(endingKey(entry))).map(({ sessionId, at }) => ({ sessionId, at }));
  if (added.length > 0) writeJson(companionPaths(env).dismissed, [...kept, ...added]);
}

/** Restores previously closed endings so they show in the companion's space again. */
export function restoreFinished(entries, env = process.env, { now = Date.now() } = {}) {
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry?.sessionId !== 'string' || !entry.sessionId || !Number.isFinite(entry?.at)))
    throw new TypeError('Each ending to restore needs its sessionId and at.');
  const kept = readDismissed(env, { now });
  const toRestore = new Set(entries.map(endingKey));
  const next = kept.filter((entry) => !toRestore.has(endingKey(entry)));
  if (next.length !== kept.length) writeJson(companionPaths(env).dismissed, next);
}

/** Splits `finished` into open endings and the ones the person closed. */
export function splitDismissed(finished, env = process.env, { now = Date.now() } = {}) {
  const closed = new Set(readDismissed(env, { now }).map(endingKey));
  if (closed.size === 0) return { open: finished, dismissed: [] };
  const open = [];
  const dismissed = [];
  for (const entry of finished) (closed.has(endingKey(entry)) ? dismissed : open).push(entry);
  return { open, dismissed };
}

/** `finished` without the endings the person closed. */
export function withoutDismissed(finished, env = process.env) {
  const closed = new Set(readDismissed(env).map(endingKey));
  return closed.size === 0 ? finished : finished.filter((entry) => !closed.has(endingKey(entry)));
}

const LEAD_BUSY = new Set(['starting', 'running', 'waiting']);

/**
 * What the companion's space shows beside its chat (the app's task panel): the conversations it
 * follows, each running or waiting on the user, and the ones that recently finished. `rows` is the
 * engine's session list; `following` the follower's records.
 */
export function composePanel({ following = {}, finished = [], rows = [] }) {
  const byId = new Map(rows.map((row) => [row.sessionId, row]));
  const describe = (id) => { const row = byId.get(id); return row ? { title: row.title ?? null, cwd: row.cwd ?? null } : {}; };
  const leads = Object.entries(following).flatMap(([sessionId, record]) => {
    const row = byId.get(sessionId);
    const asked = record?.asked === true || row?.status === 'waiting';
    const busy = LEAD_BUSY.has(row?.status);
    // A lead whose handed turn ended is still followed for what its background work wakes; it is
    // listed as working again only while such a turn runs, and stays among the finished meanwhile.
    if (record?.ended === true && !asked && !busy) return [];
    return [{ sessionId, ...describe(sessionId), summary: record?.summary ?? '', state: asked ? 'asked' : busy ? 'running' : 'queued',
      since: Number.isFinite(record?.since) ? record.since : null }];
  }).sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
  const followed = new Set(leads.map((lead) => lead.sessionId));
  const done = finished.filter((entry) => !followed.has(entry.sessionId))
    .map((entry) => ({ sessionId: entry.sessionId, title: byId.get(entry.sessionId)?.title ?? entry.title ?? null,
      cwd: byId.get(entry.sessionId)?.cwd ?? entry.cwd ?? null, summary: entry.summary ?? '', outcome: entry.outcome, at: entry.at,
      ...(Number.isFinite(entry.since) ? { since: entry.since } : {}) }));
  return { leads, finished: done };
}

/** Segno's expressions in its space: resting, a lead it follows is running, something waits for the
 * person, and the quiet hours of the night. */
export const STAGE_STATES = Object.freeze(['idle', 'working', 'waiting', 'night']);

/**
 * The art Segno's space shows for `state`, swappable per file: the person's own
 * `art/stage-<state>.webp|png` in the companion's folder, else their single `art/stage.webp|png` for
 * every state, else the default that ships here (art/stage-<state>.webp).
 */
export function stageArtFile(env = process.env, state = 'idle') {
  if (!STAGE_STATES.includes(state)) throw new TypeError(`Unknown stage state: ${state}`);
  const own = companionPaths(env).art;
  for (const name of [`stage-${state}.webp`, `stage-${state}.png`, 'stage.webp', 'stage.png']) {
    if (existsSync(path.join(own, name))) return path.join(own, name);
  }
  if (env.RUBATO_COMPANION_ID && env.RUBATO_COMPANION_ID !== DEFAULT_COMPANION_ID)
    throw Object.assign(new Error('No personal companion art is configured'), { code: 'ENOENT' });
  return path.join(import.meta.dirname, 'art', `stage-${state}.webp`);
}

/**
 * What the app keeps about one companion: its picture, its profile (profile.json) and the changes it
 * proposed (proposals/). Beside the registry, one folder per companion id, outside every home, so
 * giving a companion a face or a card never touches its records.
 */
export { appDataDir };
export const pictureDir = (env = process.env) => appDataDir(env);
export const PICTURE_TYPES = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });

/** The picture set in the app, if any. The sidebar icon may also be an SVG line drawing (line-icon/). */
export function pictureFile(env = process.env, slot = 'avatar') {
  const dir = pictureDir(env);
  for (const ext of slot === 'icon' ? ['svg', ...Object.values(PICTURE_TYPES)] : Object.values(PICTURE_TYPES)) {
    if (existsSync(path.join(dir, `${slot}.${ext}`))) return path.join(dir, `${slot}.${ext}`);
  }
  return null;
}

/**
 * The picture a line icon is drawn from: one the person gave this companion (set in the app, or
 * `art/avatar.*` in its home), never the shared stage art a companion falls back to.
 */
export function iconSourcePicture(env = process.env) {
  const set = pictureFile(env);
  if (set) return set;
  const own = companionPaths(env).art;
  for (const name of ['avatar.webp', 'avatar.png', 'avatar.jpg', 'avatar.jpeg']) {
    if (existsSync(path.join(own, name))) return path.join(own, name);
  }
  return null;
}

/**
 * The companion's face for the lists, the room header and the profile: the picture set in the app,
 * else `art/avatar.{webp,png,jpg}` in its own home, else its idle stage art, else null.
 */
export function avatarFile(env = process.env) {
  const set = pictureFile(env);
  if (set) return set;
  const own = companionPaths(env).art;
  for (const name of ['avatar.webp', 'avatar.png', 'avatar.jpg', 'avatar.jpeg']) {
    if (existsSync(path.join(own, name))) return path.join(own, name);
  }
  try { return stageArtFile(env, 'idle'); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

export function readPanel(env = process.env) {
  const value = readJson(companionPaths(env).panel);
  return value && Array.isArray(value.leads) && Array.isArray(value.finished) ? value : { leads: [], finished: [] };
}

/** Writes the panel when it changed; returns whether it did. */
export function writePanel(panel, env = process.env) {
  const current = readJson(companionPaths(env).panel);
  const { updatedAt: _ignored, ...before } = current ?? {};
  if (JSON.stringify(before) === JSON.stringify(panel)) return false;
  writeJson(companionPaths(env).panel, { ...panel, updatedAt: new Date().toISOString() });
  return true;
}

/** Shared across all companions: user overrides that promote a companion work thread to ordinary or move it to a chosen companion. */
export function threadPlacementsPath(env = process.env) {
  return path.join(path.dirname(registryPath(env)), 'companion-thread-placements.json');
}

const WORKING_DISMISSED_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function validSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new TypeError('sessionId is required.');
  return sessionId.trim();
}

function validSessionIds(input) {
  const list = Array.isArray(input) ? input : [input];
  const ids = [...new Set(list.map((value) => validSessionId(value)))];
  if (ids.length === 0) throw new TypeError('sessionId is required.');
  return ids;
}

function normalizePlacement(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const mode = raw.mode === 'ordinary' || raw.mode === 'companion' ? raw.mode : null;
  if (!mode) return null;
  const companionId = typeof raw.companionId === 'string' && raw.companionId.trim() ? raw.companionId.trim() : null;
  if (mode === 'companion' && !companionId) return null;
  const updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
  return { mode, companionId, updatedAt };
}

function normalizeWorkingDismissed(raw, now) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [sessionId, at] of Object.entries(raw)) {
    if (!sessionId || typeof at !== 'number' || !Number.isFinite(at) || at <= 0) continue;
    if (now - at > WORKING_DISMISSED_TTL_MS) continue;
    out[sessionId] = at;
  }
  return out;
}

function writePlacementsFile(placements, workingDismissed, env) {
  writeJson(threadPlacementsPath(env), { placements, workingDismissed });
}

export function readThreadPlacements(env = process.env) {
  const data = readJson(threadPlacementsPath(env));
  const raw = data && typeof data === 'object' && data.placements && typeof data.placements === 'object' ? data.placements : {};
  const out = {};
  let registered;
  for (const [sessionId, entry] of Object.entries(raw)) {
    if (!sessionId) continue;
    const normalized = normalizePlacement(entry);
    if (!normalized) continue;
    if (normalized.mode === 'companion') {
      registered ??= new Set(listCompanions(env).map(({ id }) => id));
      // A removed companion no longer has a room; keep its work in the ordinary list.
      if (!registered.has(normalized.companionId)) {
        out[sessionId] = { ...normalized, mode: 'ordinary', companionId: null };
        continue;
      }
    }
    out[sessionId] = normalized;
  }
  return out;
}

export function readWorkingDismissed(env = process.env, { now = Date.now() } = {}) {
  const data = readJson(threadPlacementsPath(env));
  const raw = data && typeof data === 'object' ? data.workingDismissed : null;
  return normalizeWorkingDismissed(raw, now);
}

export function promoteThreadToOrdinary(sessionId, { companionId = null, now = Date.now() } = {}, env = process.env) {
  const id = validSessionId(sessionId);
  const current = readThreadPlacements(env);
  const workingDismissed = readWorkingDismissed(env, { now });
  const prev = current[id];
  const rememberedCompanion =
    typeof companionId === 'string' && companionId.trim()
      ? companionId.trim()
      : prev?.companionId ?? null;
  const next = {
    ...current,
    [id]: { mode: 'ordinary', companionId: rememberedCompanion, updatedAt: now },
  };
  writePlacementsFile(next, workingDismissed, env);
  return next;
}

export function moveThreadToCompanion(sessionId, companionId, { now = Date.now() } = {}, env = process.env) {
  const id = validSessionId(sessionId);
  if (typeof companionId !== 'string' || !companionId.trim()) throw new TypeError('companionId is required.');
  const current = readThreadPlacements(env);
  const workingDismissed = readWorkingDismissed(env, { now });
  const next = {
    ...current,
    [id]: { mode: 'companion', companionId: companionId.trim(), updatedAt: now },
  };
  writePlacementsFile(next, workingDismissed, env);
  return next;
}

export function dismissWorkingLeads(sessionIds, { now = Date.now(), minTimestamp = 0 } = {}, env = process.env) {
  const ids = validSessionIds(sessionIds);
  const placements = readThreadPlacements(env);
  const current = readWorkingDismissed(env, { now });
  const mark = Math.max(now, Number.isFinite(minTimestamp) ? minTimestamp : 0);
  const workingDismissed = { ...current };
  for (const id of ids) workingDismissed[id] = Math.max(workingDismissed[id] ?? 0, mark);
  writePlacementsFile(placements, workingDismissed, env);
  return { placements, workingDismissed };
}

export function restoreWorkingLeads(sessionIds, { now = Date.now() } = {}, env = process.env) {
  const ids = validSessionIds(sessionIds);
  const placements = readThreadPlacements(env);
  const workingDismissed = { ...readWorkingDismissed(env, { now }) };
  for (const id of ids) delete workingDismissed[id];
  writePlacementsFile(placements, workingDismissed, env);
  return { placements, workingDismissed };
}

function pieceOf(id) {
  if (!PIECE_IDS.has(id)) throw new TypeError(`Unknown prompt piece: ${id}`);
  return PIECES.find((piece) => piece.id === id);
}

/** The product default of one piece: a companion the app made reads the nameless new-companion texts. */
export const defaultPiecePath = (defaultsDir, id, env = {}) => path.join(
  env.RUBATO_COMPANION_MADE_IN_APP === '1' && NEW_COMPANION_PIECES.has(id) ? path.join(defaultsDir, NEW_COMPANION_DEFAULTS) : defaultsDir,
  `${pieceOf(id).id}.pi.md`);
/** The resident memory piece lives with Segno's memory, where the dream keeps it, not under prompt/. */
export const memoryPiecePath = (env = process.env) => path.join(companionHome(env),
  JSON.parse(env.RUBATO_COMPANION_LAYOUT || '{}').resident || 'memory/MEMORY.md');
export const personalPiecePath = (env, id) => {
  pieceOf(id);
  const mapped = JSON.parse(env.RUBATO_COMPANION_PROMPT_FILES || '{}')[id];
  return mapped || (id === 'memory' ? memoryPiecePath(env) : path.join(companionPaths(env).prompt, `${id}.md`));
};
/** Where the default text a personal copy was seeded from is kept; never read by the composer. */
export const basePiecePath = (env, id) => path.join(companionPaths(env).prompt, '.base', `${pieceOf(id).id}.md`);
/** Tracks which upstream prompt update IDs were woken for and resolved per device. */
export const updatesStatePath = (env) => path.join(companionPaths(env).prompt, '.base', 'updates.json');
/** Crash-recovery journal for active multi-file commits (removed before `.bak` cleanup). */
export const commitJournalPath = (env) => path.join(companionPaths(env).proposals, 'commit-journal.json');
/** The settings page's "have Segno look at it" request; the control tower reads it and wakes Segno. */
const reviewRequestPath = (env) => path.join(companionPaths(env).home, 'persona-review.json');
const TRACKED_DEFAULT_IDS = new Set([...SEEDED_PIECES, 'companion']);
const activePromptLocks = new Set();
const activeRecoveryLocks = new Set();

function recoverPendingCommitLocked(env) {
  const journalFile = path.resolve(commitJournalPath(env));
  if (activeRecoveryLocks.has(journalFile) || !existsSync(journalFile)) return false;
  activeRecoveryLocks.add(journalFile);
  try {
    let parsed;
    try { parsed = JSON.parse(readFileSync(journalFile, 'utf8')); }
    catch (error) {
      if (error?.code === 'ENOENT') return false;
      rmSync(journalFile, { force: true });
      return false;
    }
    const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
    const restoreErrors = [];
    for (const entry of [...entries].reverse()) {
      if (!entry || typeof entry.file !== 'string') continue;
      try {
        if (entry.bak && existsSync(entry.bak)) {
          renameSync(entry.bak, entry.file);
        } else if (!entry.existed && !entry.isDelete && existsSync(entry.file)) {
          rmSync(entry.file, { force: true });
        }
      } catch (error) {
        restoreErrors.push(error);
      }
      if (entry.tmp) {
        try { rmSync(entry.tmp, { force: true }); } catch {}
      }
    }
    if (restoreErrors.length > 0) {
      throw new AggregateError(restoreErrors, `Crash recovery encountered ${restoreErrors.length} restore error(s)`);
    }
    rmSync(journalFile, { force: true });
    return true;
  } finally {
    activeRecoveryLocks.delete(journalFile);
  }
}

/** Recovers any interrupted multi-file commit under the home's shared lock. */
export function recoverPendingCommit(env = process.env) {
  if (!existsSync(commitJournalPath(env))) return false;
  return withPromptLock(env, () => recoverPendingCommitLocked(env), { skipRecovery: true });
}

function ensureRecovered(env) {
  try {
    if (existsSync(commitJournalPath(env))) recoverPendingCommit(env);
  } catch (error) {
    if (error instanceof AggregateError) throw error;
    /* ignore nonexistent/unreadable companion homes in read-only lookups */
  }
}

/**
 * Serializes prompt pieces, `.base/`, `updates.json`, and proposal commits per companion home.
 * Reentrant within the same call stack so nested helpers share one transaction boundary.
 * Stored under `proposals/lock.sqlite` (outside `prompt/.base` so read-only base dirs cannot stall it).
 */
export function withPromptLock(env, work, { skipRecovery = false } = {}) {
  const dir = companionPaths(env).proposals;
  const lockFile = path.resolve(dir, 'lock.sqlite');
  if (activePromptLocks.has(lockFile)) return work();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(lockFile);
  activePromptLocks.add(lockFile);
  try {
    lock.exec('PRAGMA busy_timeout = 3000; BEGIN IMMEDIATE;');
    if (!skipRecovery) recoverPendingCommitLocked(env);
    return work();
  } finally {
    activePromptLocks.delete(lockFile);
    lock.close();
  }
}

/**
 * Two-phase atomic commit across multiple files in the same home (ENOSPC-safe):
 * 1. Write ALL new `.tmp` files first (before touching or deleting any existing file).
 *    If `env` or `journalFile` is provided, persist `commit-journal.json` before any live mutation.
 *    If any write fails, unlink the `.tmp` files and rethrow — live files stay untouched.
 * 2. Overwrites back up via same-directory `linkSync` (falling back to `renameSync` on EXDEV/EPERM/ENOTSUP)
 *    and replace atomically via `renameSync` so existing files never temporarily disappear.
 * 3. Deletions run AFTER all writes/replacements via `renameSync(file, bak)`.
 *    On any error, restore every `.bak` via `renameSync`, remove newly created targets, and surface
 *    an AggregateError if a restore itself fails instead of swallowing it.
 * 4. Unlink `commit-journal.json` immediately after all commits succeed, then unlink `.bak` files.
 *
 * Optional `io` overrides are for fault-injection tests only.
 */
export function commitFileOps(ops, io = {}, { env, journalFile } = {}) {
  const fs = {
    existsSync: io.existsSync ?? existsSync,
    mkdirSync: io.mkdirSync ?? mkdirSync,
    writeFileSync: io.writeFileSync ?? writeFileSync,
    renameSync: io.renameSync ?? renameSync,
    linkSync: io.linkSync ?? linkSync,
    rmSync: io.rmSync ?? rmSync,
  };
  const deduped = [...new Map(ops.map((op) => [path.resolve(op.file), { file: path.resolve(op.file), content: op.content }])).values()];
  if (!deduped.length) return;
  const journalPath = journalFile ?? (env ? commitJournalPath(env) : null);
  const tag = randomUUID();
  const staged = [];
  let journalTmp = null;
  // Phase 1: write every temp file before altering any live path.
  try {
    for (const op of deduped) {
      const existed = fs.existsSync(op.file);
      const bak = existed ? `${op.file}.${tag}.bak` : null;
      if (op.content === null) {
        staged.push({ file: op.file, tmp: null, bak, existed, isDelete: true });
        continue;
      }
      fs.mkdirSync(path.dirname(op.file), { recursive: true, mode: 0o700 });
      const tmp = `${op.file}.${tag}.tmp`;
      try {
        fs.writeFileSync(tmp, op.content, { mode: 0o600 });
      } catch (error) {
        try { fs.rmSync(tmp, { force: true }); } catch {}
        throw error;
      }
      staged.push({ file: op.file, tmp, bak, existed, isDelete: false });
    }
    if (journalPath) {
      fs.mkdirSync(path.dirname(journalPath), { recursive: true, mode: 0o700 });
      journalTmp = `${journalPath}.${tag}.tmp`;
      try {
        fs.writeFileSync(journalTmp, JSON.stringify({ tag, entries: staged }, null, 2) + '\n', { mode: 0o600 });
      } catch (error) {
        try { fs.rmSync(journalTmp, { force: true }); } catch {}
        journalTmp = null;
        throw error;
      }
      fs.renameSync(journalTmp, journalPath);
      journalTmp = null;
    }
  } catch (error) {
    if (journalTmp) try { fs.rmSync(journalTmp, { force: true }); } catch {}
    for (const entry of staged) {
      if (entry.tmp) try { fs.rmSync(entry.tmp, { force: true }); } catch {}
    }
    throw error;
  }
  // Phase 2: writes/replacements first (hardlink backup so existing files never vanish).
  // Phase 3: deletions last (rename to .bak).
  const backedUp = [];
  const placed = [];
  const writes = staged.filter((entry) => !entry.isDelete);
  const deletes = staged.filter((entry) => entry.isDelete);
  try {
    for (const entry of writes) {
      if (entry.existed) {
        try {
          fs.linkSync(entry.file, entry.bak);
        } catch (error) {
          if (!['EXDEV', 'EPERM', 'ENOTSUP'].includes(error?.code)) throw error;
          fs.renameSync(entry.file, entry.bak);
        }
        backedUp.push(entry);
      }
      fs.renameSync(entry.tmp, entry.file);
      placed.push(entry);
    }
    for (const entry of deletes) {
      if (entry.existed) {
        fs.renameSync(entry.file, entry.bak);
        backedUp.push(entry);
      }
    }
    // Commit point: removing the journal finalizes the commit. If journal removal
    // fails, roll back while backups are still intact instead of unlinking backups.
    if (journalPath) {
      fs.rmSync(journalPath, { force: true });
    }
  } catch (error) {
    const restoreErrors = [];
    for (const entry of [...placed].reverse()) {
      if (!entry.existed) {
        try { fs.rmSync(entry.file, { force: true }); } catch (restoreErr) { restoreErrors.push(restoreErr); }
      }
    }
    for (const entry of [...backedUp].reverse()) {
      try { fs.renameSync(entry.bak, entry.file); } catch (restoreErr) { restoreErrors.push(restoreErr); }
    }
    for (const entry of staged) {
      if (entry.tmp) try { fs.rmSync(entry.tmp, { force: true }); } catch {}
    }
    if (journalPath && restoreErrors.length === 0) {
      try { fs.rmSync(journalPath, { force: true }); } catch {}
    }
    if (restoreErrors.length > 0) {
      throw new AggregateError([error, ...restoreErrors], `Commit failed and rollback encountered ${restoreErrors.length} restore error(s)`);
    }
    throw error;
  }
  // Phase 4: unlink backups only after the journal has been removed.
  for (const entry of backedUp) {
    try {
      fs.rmSync(entry.bak, { force: true });
    } catch {
      /* committed data is live; leftover .bak is harmless cleanup */
    }
  }
}

/** Stable hash of trimmed default text for comparing against woken/resolved markers. */
export const defaultTextHash = (text) => createHash('sha256').update(String(text ?? '').trim()).digest('hex');

export function readUpdatesState(env = process.env) {
  ensureRecovered(env);
  const parsed = readJson(updatesStatePath(env));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed;
}

function writeUpdatesState(state, env = process.env) {
  const file = updatesStatePath(env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, file);
  return state;
}

/** Writes text as a new file, refusing to replace one already there. */
function writeTextNew(file, text) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    // `wx` is the never-overwrite rule itself, so two setups racing still leave one file.
    writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

/**
 * Gives a home the person's own copy of who Segno is: each seeded piece is copied from the product
 * default into prompt/<piece>.md, and the default it was copied from into prompt/.base/<piece>.md.
 *
 * - A file already at either place is never overwritten: the person's version is the answer, and a
 *   base already recorded describes the copy the person holds.
 * - A copy the person deleted (or one that was never seeded) comes back on the next setup; a home
 *   set up before this ran gets seeded at its next engine start.
 * - The companion and tools pieces are not copied: they are Rubato's work rules and keep following
 *   updates.
 *
 * Returns which pieces were copied and which were left alone.
 */
export function seedPromptPieces({ defaultsDir, env = process.env } = {}) {
  if (!defaultsDir) throw new TypeError('seeding needs the folder the default pieces live in');
  return withPromptLock(env, () => {
    const seeded = [];
    const kept = [];
    const notes = usesProductTexts(env) ? readDefaultUpdateNotes(defaultsDir) : { pieces: {} };
    for (const id of SEEDED_PIECES) {
      if (existsSync(personalPiecePath(env, id))) { kept.push(id); continue; }
      let text;
      try { text = readFileSync(defaultPiecePath(defaultsDir, id, env), 'utf8').trim(); }
      catch (error) { if (error?.code === 'ENOENT') { kept.push(id); continue; } throw error; }
      if (!text) { kept.push(id); continue; }
      if (!writeTextNew(personalPiecePath(env, id), text + '\n')) { kept.push(id); continue; }
      // The base follows the copy that was just made, so it always names the default this version
      // started from even when an older base was left behind by a deleted copy.
      mkdirSync(path.dirname(basePiecePath(env, id)), { recursive: true, mode: 0o700 });
      writeFileSync(basePiecePath(env, id), text + '\n', { mode: 0o600 });
      if (usesProductTexts(env)) {
        const includedIds = notesForPiece(notes, id, env).map((entry) => entry.id);
        recordResolvedUpdates(id, 'seeded', { defaultsDir, env, updateIds: includedIds, defaultText: text });
      }
      seeded.push(id);
    }
    // Clean up a redundant prompt/companion.md whose trimmed text matches the bundled default,
    // so future upstream updates to companion.pi.md are never falsely blocked. Private companions
    // (usesProductTexts === false) and explicitly mapped files are never touched.
    if (usesProductTexts(env) && !JSON.parse(env.RUBATO_COMPANION_PROMPT_FILES || '{}').companion) {
      const compFile = personalPiecePath(env, 'companion');
      const compDefaultPath = defaultPiecePath(defaultsDir, 'companion', env);
      const compPersonal = readOptional(compFile, (file) => readFileSync(file, 'utf8'));
      const compDefault = readOptional(compDefaultPath, (file) => readFileSync(file, 'utf8'));
      if (compPersonal !== undefined && compDefault !== undefined && compPersonal === compDefault) {
        const compBaseFile = basePiecePath(env, 'companion');
        const compBaseBefore = readOptional(compBaseFile, (file) => readFileSync(file, 'utf8'));
        const ops = [{ file: compFile, content: null }];
        if (existsSync(compBaseFile)) ops.push({ file: compBaseFile, content: null });
        const { state: nextState } = applyResolvedUpdatesToState(readUpdatesState(env), 'companion', 'acknowledged', {
          defaultsDir,
          env,
          defaultText: compDefault,
          baseText: compBaseBefore,
          recordHash: true,
        });
        ops.push({ file: updatesStatePath(env), content: JSON.stringify(nextState, null, 2) + '\n' });
        commitFileOps(ops, {}, { env });
      }
    }
    return { seeded, kept };
  });
}

/**
 * Optional upstream release notes shipped alongside bundled prompt defaults
 * (`default-update-notes.json`). Supports cumulative append-only per-piece arrays
 * (`{ pieces: { [id]: [{ id, kind: 'major' | 'minor', version?, note }] } }`) as well
 * as legacy flat `{ version, pieces: { [id]: { recommended, note } } }` fixtures.
 */
export function readDefaultUpdateNotes(defaultsDir) {
  if (!defaultsDir) return { version: undefined, pieces: {} };
  const file = path.join(defaultsDir, 'default-update-notes.json');
  const raw = readOptional(file, (p) => readFileSync(p, 'utf8'));
  if (!raw) return { version: undefined, pieces: {} };
  try {
    const parsed = JSON.parse(raw);
    const topVersion = typeof parsed?.version === 'string' && parsed.version.trim() ? parsed.version.trim() : undefined;
    const pieces = {};
    if (parsed?.pieces && typeof parsed.pieces === 'object') {
      for (const [id, entry] of Object.entries(parsed.pieces)) {
        if (Array.isArray(entry)) {
          const list = entry.flatMap((item) => {
            if (!item || typeof item !== 'object') return [];
            const note = typeof item.note === 'string' ? item.note.trim() : '';
            const updateId = typeof item.id === 'string' ? item.id.trim() : '';
            if (!note || !updateId) return [];
            const kind = item.kind === 'major' ? 'major' : 'minor';
            const version = typeof item.version === 'string' && item.version.trim() ? item.version.trim() : topVersion;
            const defaultHash = typeof item.defaultHash === 'string' && item.defaultHash.trim() ? item.defaultHash.trim() : undefined;
            return [{ id: updateId, kind, ...(version ? { version } : {}), ...(defaultHash ? { defaultHash } : {}), note }];
          });
          if (list.length) pieces[id] = list;
        } else if (typeof entry?.note === 'string' && entry.note.trim()) {
          const kind = entry.kind === 'major' || entry.recommended === true ? 'major' : 'minor';
          const updateId = typeof entry.id === 'string' && entry.id.trim()
            ? entry.id.trim()
            : `${id}-legacy-${topVersion || 'unversioned'}`;
          const defaultHash = typeof entry.defaultHash === 'string' && entry.defaultHash.trim() ? entry.defaultHash.trim() : undefined;
          pieces[id] = [{
            id: updateId,
            kind,
            ...(topVersion ? { version: topVersion } : {}),
            ...(defaultHash ? { defaultHash } : {}),
            note: entry.note.trim(),
          }];
        }
      }
    }
    return { version: topVersion, pieces };
  } catch {
    return { version: undefined, pieces: {} };
  }
}

/**
 * Upstream notes applicable to `id` in this companion environment:
 * - Private/hand-registered companions receive none.
 * - `companion.pi.md` is shared across product companions (Segno and app-made).
 * - `SEEDED_PIECES` notes apply only to default Segno (app-made companions use `new/`).
 */
export function notesForPiece(notes, id, env = process.env) {
  if (!usesProductTexts(env)) return [];
  const isDefaultSegno = env.RUBATO_COMPANION_MADE_IN_APP !== '1';
  if (id === 'companion' || isDefaultSegno) return notes.pieces[id] ?? [];
  return [];
}

function unresolvedEntries(notes, id, state, env, baseText) {
  const resolved = state[id]?.resolved ?? {};
  const all = notesForPiece(notes, id, env);
  // For pre-ledger homes whose `.base/<id>.md` matches a release's known defaultHash,
  // skip that release and everything earlier in the cumulative list.
  let coveredThrough = -1;
  if (typeof baseText === 'string') {
    const baseHash = defaultTextHash(baseText);
    for (let i = 0; i < all.length; i += 1) {
      if (all[i].defaultHash && all[i].defaultHash === baseHash) coveredThrough = i;
    }
  }
  return all.filter((entry, index) => index > coveredThrough && !(entry.id in resolved));
}

function alreadyWoken(pieceState, pendingUpdates, hash) {
  if (!pieceState || typeof pieceState !== 'object') return false;
  const woken = new Set(Array.isArray(pieceState.wokenFor) ? pieceState.wokenFor : []);
  if (pendingUpdates.length > 0) {
    return pendingUpdates.every((entry) => woken.has(entry.id)) && pieceState.wokenHash === hash;
  }
  return pieceState.wokenHash === hash;
}

function primaryNote(updates, hasMajor) {
  if (!updates.length) return undefined;
  const latest = hasMajor ? [...updates].reverse().find((u) => u.kind === 'major') ?? updates.at(-1) : updates.at(-1);
  return { ...latest, recommended: hasMajor };
}

/**
 * The product defaults that moved away from the base a person's copy was seeded from, or carry
 * unresolved upstream updates. Private/hand-registered companions are excluded completely.
 * A copy with no `.base/` wakes once when an unresolved `major` entry exists (or for a shadowed
 * `prompt/companion.md` differing from the bundled default) so `.base/` is healed on resolution.
 */
export function pendingDefaultChanges({ defaultsDir, env = process.env, includeWoken = false } = {}) {
  if (!defaultsDir) throw new TypeError('a review needs the folder the default pieces live in');
  if (!usesProductTexts(env)) return [];
  const notes = readDefaultUpdateNotes(defaultsDir);
  const state = readUpdatesState(env);
  const pending = [];
  for (const id of [...SEEDED_PIECES, 'companion']) {
    const personal = readOptional(personalPiecePath(env, id), (file) => readFileSync(file, 'utf8'));
    if (id === 'companion' && personal === undefined) continue;
    const defaultPath = defaultPiecePath(defaultsDir, id, env);
    if (!existsSync(defaultPath)) continue;
    const defaultText = readFileSync(defaultPath, 'utf8').trim();
    if (id === 'companion' && personal === defaultText) continue;
    const defaultHash = defaultTextHash(defaultText);
    const base = readOptional(basePiecePath(env, id), (file) => readFileSync(file, 'utf8'));
    const updates = unresolvedEntries(notes, id, state, env, base);
    const hasMajor = updates.some((entry) => entry.kind === 'major');
    if (base === undefined) {
      if (personal === undefined) continue;
      if (id !== 'companion' && !hasMajor) continue;
      if (personal === defaultText) continue;
    } else if (defaultText === base) {
      continue;
    }
    if (!includeWoken && alreadyWoken(state[id], updates, defaultHash)) continue;
    const updateNote = primaryNote(updates, hasMajor);
    pending.push({
      id,
      ...(base === undefined ? { baseUnknown: true } : { baseText: base }),
      defaultText,
      defaultPath,
      defaultHash,
      kind: hasMajor ? 'major' : 'minor',
      updates,
      ...(updateNote ? { updateNote } : {}),
      ...(id === 'companion' ? { overridesDefault: true } : {}),
    });
  }
  return pending;
}

/** Marks pending updates as notified without advancing `.base/<id>.md`. */
export function markPieceUpdatesWoken(changes, { env = process.env } = {}) {
  if (!Array.isArray(changes) || !changes.length) return;
  withPromptLock(env, () => {
    const state = readUpdatesState(env);
    let dirty = false;
    for (const change of changes) {
      if (!change?.id || !PIECE_IDS.has(change.id)) continue;
      const entry = { ...(state[change.id] ?? {}) };
      const woken = new Set(Array.isArray(entry.wokenFor) ? entry.wokenFor : []);
      for (const update of change.updates ?? []) {
        if (typeof update?.id === 'string' && update.id) woken.add(update.id);
      }
      entry.wokenFor = [...woken];
      if (typeof change.defaultHash === 'string' && change.defaultHash) entry.wokenHash = change.defaultHash;
      state[change.id] = entry;
      dirty = true;
    }
    if (dirty) writeUpdatesState(state, env);
  });
}

export function applyResolvedUpdatesToState(state, id, outcome, { defaultsDir, env = process.env, updateIds, defaultText, baseText, recordHash = true } = {}) {
  if (!TRACKED_DEFAULT_IDS.has(id) || !usesProductTexts(env)) return { state, resolvedIds: [] };
  const nextState = { ...state };
  const entry = { ...(nextState[id] ?? {}) };
  const resolved = { ...(entry.resolved && typeof entry.resolved === 'object' ? entry.resolved : {}) };
  const base = baseText !== undefined ? baseText : readOptional(basePiecePath(env, id), (file) => readFileSync(file, 'utf8'));
  const ids = Array.isArray(updateIds)
    ? updateIds.filter((item) => typeof item === 'string' && item.trim())
    : unresolvedEntries(readDefaultUpdateNotes(defaultsDir), id, nextState, env, base).map((item) => item.id);
  const resolvedIds = [];
  for (const uid of ids) {
    // Partial adoption counts as `applied`; never downgrade an already-applied ID to `declined`.
    if (outcome === 'declined' && resolved[uid] === 'applied') continue;
    if (!(uid in resolved) || resolved[uid] !== outcome) {
      resolved[uid] = outcome;
      resolvedIds.push(uid);
    }
  }
  entry.resolved = resolved;
  if (recordHash && typeof defaultText === 'string') {
    const hash = defaultTextHash(defaultText);
    entry.resolvedHash = hash;
    entry.wokenHash = hash;
  }
  if (ids.length > 0) {
    const woken = new Set(Array.isArray(entry.wokenFor) ? entry.wokenFor : []);
    for (const uid of ids) woken.add(uid);
    entry.wokenFor = [...woken];
  }
  nextState[id] = entry;
  return { state: nextState, resolvedIds };
}

export function planResolveUpdate(state, id, outcome, { defaultsDir, env = process.env, updateIds, expectedDefaultHash, advanceBase = true, baseText } = {}) {
  pieceOf(id);
  if (!['applied', 'declined', 'acknowledged', 'seeded'].includes(outcome)) {
    throw new TypeError(`Unknown update outcome: ${outcome}`);
  }
  if (!TRACKED_DEFAULT_IDS.has(id) || !usesProductTexts(env)) {
    return { state, resolvedIds: [], advancedBase: false, baseFile: null, baseContent: null };
  }
  const defaultPath = defaultsDir ? defaultPiecePath(defaultsDir, id, env) : undefined;
  const defaultText = defaultPath && existsSync(defaultPath) ? readFileSync(defaultPath, 'utf8').trim() : undefined;
  const currentHash = defaultText !== undefined ? defaultTextHash(defaultText) : undefined;
  const hashMatches = expectedDefaultHash === undefined || (currentHash !== undefined && currentHash === expectedDefaultHash);
  const baseNow = baseText !== undefined ? baseText : readOptional(basePiecePath(env, id), (file) => readFileSync(file, 'utf8'));
  const { state: nextState, resolvedIds } = applyResolvedUpdatesToState(state, id, outcome, {
    defaultsDir,
    env,
    updateIds,
    defaultText,
    baseText: baseNow,
    recordHash: false,
  });
  const stillUnresolved = defaultsDir
    ? unresolvedEntries(readDefaultUpdateNotes(defaultsDir), id, nextState, env, baseNow)
    : [];
  const canAdvance = advanceBase && hashMatches && stillUnresolved.length === 0 && defaultText !== undefined &&
    (SEEDED_PIECES.includes(id) || existsSync(personalPiecePath(env, id)));
  if (canAdvance && defaultText !== undefined) {
    nextState[id] = { ...(nextState[id] ?? {}), resolvedHash: currentHash, wokenHash: currentHash };
  }
  return {
    state: nextState,
    resolvedIds,
    advancedBase: canAdvance,
    baseFile: canAdvance ? basePiecePath(env, id) : null,
    baseContent: canAdvance ? defaultText + '\n' : null,
  };
}

export function recordResolvedUpdates(id, outcome, options = {}) {
  const { env = process.env } = options;
  if (!TRACKED_DEFAULT_IDS.has(id) || !usesProductTexts(env)) return [];
  const { state: nextState, resolvedIds } = applyResolvedUpdatesToState(readUpdatesState(env), id, outcome, options);
  writeUpdatesState(nextState, env);
  return resolvedIds;
}

/**
 * Records that a piece's pending upstream update was resolved (`applied`, `declined`, or
 * `acknowledged`) and advances `.base/<id>.md` when a personal copy still exists and the
 * current default matches `expectedDefaultHash` (when supplied).
 */
export function resolvePieceUpdate(id, outcome, { defaultsDir, env = process.env, updateIds, expectedDefaultHash, advanceBase = true } = {}) {
  pieceOf(id);
  if (!['applied', 'declined', 'acknowledged', 'seeded'].includes(outcome)) {
    throw new TypeError(`Unknown update outcome: ${outcome}`);
  }
  if (!TRACKED_DEFAULT_IDS.has(id) || !usesProductTexts(env)) return { id, outcome, resolvedIds: [] };
  return withPromptLock(env, () => {
    const planned = planResolveUpdate(readUpdatesState(env), id, outcome, {
      defaultsDir,
      env,
      updateIds,
      expectedDefaultHash,
      advanceBase,
    });
    const ops = [{ file: updatesStatePath(env), content: JSON.stringify(planned.state, null, 2) + '\n' }];
    if (planned.baseFile && planned.baseContent !== null) {
      ops.push({ file: planned.baseFile, content: planned.baseContent });
    }
    commitFileOps(ops, {}, { env });
    return { id, outcome, resolvedIds: planned.resolvedIds, advancedBase: planned.advancedBase };
  });
}

/** Explicitly acknowledges ("keep mine") a pending default update without editing the file. */
export function acknowledgePieceUpdate(id, { defaultsDir, env = process.env } = {}) {
  const piece = pieceOf(id);
  if (!piece.editable) throw new TypeError(`The ${id} piece follows the product and has no personal version`);
  if (!usesProductTexts(env)) throw new TypeError(`Default update acknowledgment is only available for product companions`);
  return resolvePieceUpdate(id, 'acknowledged', { defaultsDir, env });
}

/**
 * The base moves to the default Segno was just told about, whether or not the person takes anything:
 * one default change wakes Segno once, and the next update compares from this default.
 */
export function moveBaseToDefault(id, { defaultsDir, env = process.env } = {}) {
  const defaultText = readFileSync(defaultPiecePath(defaultsDir, pieceOf(id).id, env), 'utf8').trim();
  mkdirSync(path.dirname(basePiecePath(env, id)), { recursive: true, mode: 0o700 });
  writeFileSync(basePiecePath(env, id), defaultText + '\n', { mode: 0o600 });
  return { id: pieceOf(id).id, baseText: defaultText };
}

/** The page's on-demand review: a request file the control tower picks up on its next pass. */
export function requestPersonaReview(env = process.env, { at = Date.now() } = {}) {
  writeJson(reviewRequestPath(env), { at: new Date(at).toISOString() });
}

/** The waiting request's time, or undefined when nobody asked. */
export function readPersonaReviewRequest(env = process.env) {
  const value = readJson(reviewRequestPath(env));
  return typeof value?.at === 'string' && value.at ? value.at : undefined;
}

export function clearPersonaReviewRequest(env = process.env) {
  rmSync(reviewRequestPath(env), { force: true });
}

/**
 * Whether a product companion has a personal `prompt/companion.md` that actually differs from the
 * bundled default (ignoring redundant byte-identical copies and never flagging private companions).
 */
export function hasCompanionDefaultOverride({ defaultsDir, env = process.env } = {}) {
  if (!usesProductTexts(env)) return false;
  const personal = readOptional(personalPiecePath(env, 'companion'), (file) => readFileSync(file, 'utf8'));
  if (personal === undefined) return false;
  if (!defaultsDir) return true;
  const defaultText = readOptional(defaultPiecePath(defaultsDir, 'companion', env), (file) => readFileSync(file, 'utf8'));
  return defaultText === undefined ? true : personal !== defaultText;
}

/**
 * Every piece for the settings page: its default text, the person's version if any, whether it can
 * have one, and for a copy that exists, the default it was seeded from (`baseText`) or
 * `baseUnknown` when the file predates seeding.
 */
export function readPieces({ defaultsDir, env = process.env, readFile = (file) => readFileSync(file, 'utf8'), includeUpdates = true } = {}) {
  ensureRecovered(env);
  const product = usesProductTexts(env);
  const notes = includeUpdates && product ? readDefaultUpdateNotes(defaultsDir) : { pieces: {} };
  const updatesState = includeUpdates && product ? readUpdatesState(env) : {};
  return PIECES.map(({ id, editable, shared, optional }) => {
    const mapped = JSON.parse(env.RUBATO_COMPANION_PROMPT_FILES || '{}')[id];
    const personal = editable || mapped ? readOptional(personalPiecePath(env, id), readFile) : undefined;
    // A shared piece is Rubato's own wording for every companion, a private persona's too.
    if (!product && personal === undefined && !shared) {
      if (optional) return { id, editable, optional: true, defaultText: '' };
      throw new TypeError(`Companion ${env.RUBATO_COMPANION_ID} has no private ${id} piece; refusing another persona's default`);
    }
    const defaultText = optional
      ? (readOptional(defaultPiecePath(defaultsDir, id, env), readFile) ?? '')
      : readFile(defaultPiecePath(defaultsDir, id, env)).trim();
    if (personal === undefined || (product && id === 'companion' && personal === defaultText)) {
      return { id, editable, ...(optional ? { optional: true } : {}), defaultText };
    }
    const base = readOptional(basePiecePath(env, id), readFile);
    const overridesDefault = product && id === 'companion';
    const defaultHash = includeUpdates && product && TRACKED_DEFAULT_IDS.has(id) ? defaultTextHash(defaultText) : undefined;
    const rawPending = includeUpdates && product && TRACKED_DEFAULT_IDS.has(id)
      ? unresolvedEntries(notes, id, updatesState, env, base)
      : [];
    const baseDiffers = base !== undefined && base !== defaultText;
    const legacyMajor = base === undefined && rawPending.some((entry) => entry.kind === 'major') && personal !== defaultText;
    const legacyCompanionDrift = base === undefined && id === 'companion' && product && personal !== defaultText &&
      updatesState[id]?.resolvedHash !== defaultHash;
    const changed = baseDiffers || legacyMajor || legacyCompanionDrift;
    const pendingUpdates = changed ? rawPending : [];
    const majorUpdate = pendingUpdates.some((entry) => entry.kind === 'major');
    return {
      id,
      editable,
      ...(optional ? { optional: true } : {}),
      defaultText,
      personalText: personal,
      ...(overridesDefault ? { overridesDefault: true } : {}),
      ...(base === undefined ? { baseUnknown: true } : { baseText: base }),
      ...(changed ? { defaultChanged: true } : {}),
      ...(majorUpdate ? { majorUpdate: true } : {}),
      ...(pendingUpdates.length ? { pendingUpdates } : {}),
    };
  });
}

function readOptional(file, readFile) {
  try { return readFile(file).trim(); }
  catch (error) { if (error?.code === 'ENOENT') return undefined; throw error; }
}

/** Saves the person's version of one piece; an empty text or the default itself removes it. */
export function writePiece(id, text, { defaultsDir, env = process.env, resolveUpdates = true, io } = {}) {
  const piece = pieceOf(id);
  if (!piece.editable) throw new TypeError(`The ${id} piece follows the product and has no personal version`);
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  if (text.length > PIECE_LIMIT) throw new TypeError(`A piece holds at most ${PIECE_LIMIT} characters`);
  const product = usesProductTexts(env);
  const file = personalPiecePath(env, id);
  const trimmed = text.trim();
  const defaultText = defaultsDir && existsSync(defaultPiecePath(defaultsDir, id, env))
    ? readFileSync(defaultPiecePath(defaultsDir, id, env), 'utf8').trim() : undefined;
  // Never delete a required private companion file because it is empty or matches a product default.
  if (!product && !piece.optional && !trimmed) {
    throw new TypeError(`Companion ${env.RUBATO_COMPANION_ID} requires a non-empty ${id} piece`);
  }
  const shouldRemove = !trimmed || (product && trimmed === defaultText);
  return withPromptLock(env, () => {
    const baseFile = basePiecePath(env, id);
    const baseBefore = readOptional(baseFile, (target) => readFileSync(target, 'utf8'));
    const updateTracked = resolveUpdates && defaultsDir && defaultText !== undefined && TRACKED_DEFAULT_IDS.has(id) && product;
    if (shouldRemove) {
      const ops = [
        { file, content: null },
        { file: baseFile, content: null },
      ];
      if (updateTracked) {
        // Compute resolved IDs against the pre-removal base BEFORE touching any file.
        const { state: nextState } = applyResolvedUpdatesToState(readUpdatesState(env), id, 'acknowledged', {
          defaultsDir,
          env,
          defaultText,
          baseText: baseBefore,
          recordHash: true,
        });
        ops.push({ file: updatesStatePath(env), content: JSON.stringify(nextState, null, 2) + '\n' });
      }
      commitFileOps(ops, io, { env });
      return { personal: false };
    }
    const ops = [{ file, content: trimmed + '\n' }];
    if (updateTracked) {
      // Compute resolved IDs against the pre-save base BEFORE updating `.base/` or the personal file.
      const { state: nextState } = applyResolvedUpdatesToState(readUpdatesState(env), id, 'applied', {
        defaultsDir,
        env,
        defaultText,
        baseText: baseBefore,
        recordHash: true,
      });
      ops.push({ file: baseFile, content: defaultText + '\n' });
      ops.push({ file: updatesStatePath(env), content: JSON.stringify(nextState, null, 2) + '\n' });
    }
    commitFileOps(ops, io, { env });
    return { personal: true };
  });
}

/**
 * Marks the resident memory and the closing piece inside the composed role prompt, so the system
 * prompt can carry both to its very end, after everything Rubato adds behind the role prompt
 * (codaLast): the memory in the last recency slot, then the coda (Roo build.sh).
 */
export const MEMORY_OPEN = '<!-- segno:memory -->';
export const MEMORY_CLOSE = '<!-- /segno:memory -->';
export const CODA_OPEN = '<!-- segno:coda -->';
export const CODA_CLOSE = '<!-- /segno:coda -->';

/** The companion's whole role prompt: each piece, the person's version first, in order; memory and coda marked. */
export function composeCompanionPrompt({ defaultsDir, env = process.env, pinResident = read => read(),
  readFile = (file) => readFileSync(file, 'utf8') } = {}) {
  const profile = readProfile(env);
  const pieces = readPieces({ defaultsDir, env, readFile, includeUpdates: false })
    .map((piece) => ({ id: piece.id, text: renderProfile(piece.personalText ?? piece.defaultText, profile, env, piece.id) }));
  const memory = pieces.find(piece => piece.id === 'memory');
  if (memory && (usesProductTexts(env) || usesGardener(env))) {
    memory.text = pinResident(() => [memory.text, canonicalDirectory(env)].filter(Boolean).join('\n\n'));
  }
  // While a companion the app made is still being met, its first-meeting text rides after who the user is.
  if (onboardingActive(profile)) {
    const at = pieces.findIndex((piece) => piece.id === 'user') + 1;
    pieces.splice(at, 0, { id: 'onboarding', text: readFile(path.join(defaultsDir, NEW_COMPANION_DEFAULTS, 'onboarding.pi.md')).trim() });
  }
  // The person's own list of what goes to them instead of being approved here, right after the work
  // rules that say what to do with it; read from settings, so a personal companion piece gets it too.
  const askFirst = askFirstText(readSettings(env));
  pieces.splice(pieces.findIndex((piece) => piece.id === 'companion') + 1, 0, { id: 'ask-first', text: [
    '## Ask first',
    'I ask the user to decide these parts of a lead’s plan instead of approving them myself. I always ask before sending, deploying, paying or deleting, regardless of this list.',
    askFirst || 'No additional criteria.',
  ].join('\n\n') });
  const marked = { memory: [MEMORY_OPEN, MEMORY_CLOSE], coda: [CODA_OPEN, CODA_CLOSE] };
  return pieces.filter((piece) => piece.text.length > 0)
    .map((piece) => (marked[piece.id] ? `${marked[piece.id][0]}\n${piece.text}\n${marked[piece.id][1]}` : piece.text)).join('\n\n');
}

/** Cuts the block between `open` and `close` out of `prompt`; returns the rest and the block's text. */
function cut(prompt, open, close) {
  const start = prompt.indexOf(open);
  const end = start < 0 ? -1 : prompt.indexOf(close, start);
  if (end < 0) return { rest: prompt, text: undefined };
  return { rest: (prompt.slice(0, start).trimEnd() + '\n\n' + prompt.slice(end + close.length).trimStart()).trim(),
    text: prompt.slice(start + open.length, end).trim() };
}

/**
 * Moves the marked resident memory and coda to the very end of `prompt`: the memory, then a rule
 * and the coda, as Roo's build.sh closes its system prompt — "MEMORY는 마지막 recency 슬롯", and the
 * last tokens in Segno's own voice. A prompt without the marks is returned as it is.
 */
export function codaLast(prompt) {
  if (typeof prompt !== 'string') return prompt;
  const memory = cut(prompt, MEMORY_OPEN, MEMORY_CLOSE);
  const coda = cut(memory.rest, CODA_OPEN, CODA_CLOSE);
  if (memory.text === undefined && coda.text === undefined) return prompt;
  return [coda.rest, memory.text || '', coda.text ? `---\n\n${coda.text}` : ''].filter(Boolean).join('\n\n');
}

/** Whether a session's entries carry the companion marker. */
export function isCompanionEntries(entries) {
  return Array.isArray(entries) && entries.some((entry) => entry?.type === 'custom' && entry.customType === COMPANION_ENTRY);
}

// What a companion is to the person, in plain facts: its name, how it calls them, what they do,
// what they are to each other and the rest the first meeting settles (profile.json in its app folder, appDataDir).
// The app shows these on the profile and as the first meeting's chips; the new-companion pieces
// read them through their slots. `cards` are the two readable summaries the companion keeps of
// itself and of the person ("who it is", "what it knows about me").
//
//   profile.json  { facts: { name?, callsUser?, … }, deferred: [key…],
//                   onboarding?: { startedAt, finishedAt? }, cards?: { who?, me?, updatedAt } }
export const ONBOARDING_ITEMS = Object.freeze(['name', 'callsUser', 'work', 'relationship', 'look', 'speech', 'closeness']);
/** The first meeting settles these four; the rest may wait and be filled while living. */
export const ONBOARDING_CORE = Object.freeze(['name', 'callsUser', 'work', 'relationship']);
export const FACT_LIMIT = 300;
export const CARD_KEYS = Object.freeze({ who: Object.freeze(['line', 'nature', 'speech', 'bond']), me: Object.freeze(['work', 'now', 'talk', 'trust']) });
export const CARD_LIMIT = 400;
const UNSET = '(not chosen yet)';

const textOr = (value, limit) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : undefined);

/** The profile as stored, with anything malformed left out. */
export function readProfile(env = process.env) {
  const value = readJson(companionPaths(env).profile);
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const facts = {};
  for (const key of ONBOARDING_ITEMS) { const text = textOr(input.facts?.[key], FACT_LIMIT); if (text) facts[key] = text; }
  const deferred = Array.isArray(input.deferred) ? ONBOARDING_ITEMS.filter((key) => input.deferred.includes(key) && !facts[key]) : [];
  const onboarding = input.onboarding && typeof input.onboarding === 'object' && typeof input.onboarding.startedAt === 'string'
    ? { startedAt: input.onboarding.startedAt, ...(typeof input.onboarding.finishedAt === 'string' ? { finishedAt: input.onboarding.finishedAt } : {}) }
    : undefined;
  const cards = {};
  for (const [card, keys] of Object.entries(CARD_KEYS)) {
    const rows = keys.flatMap((key) => { const text = textOr(input.cards?.[card]?.[key], CARD_LIMIT); return text ? [[key, text]] : []; });
    if (rows.length) cards[card] = Object.fromEntries(rows);
  }
  if (Object.keys(cards).length && typeof input.cards?.updatedAt === 'string') cards.updatedAt = input.cards.updatedAt;
  return { facts, deferred, ...(onboarding ? { onboarding } : {}), ...(Object.keys(cards).length ? { cards } : {}) };
}

export function writeProfile(profile, env = process.env) {
  writeJson(companionPaths(env).profile, profile);
  return readProfile(env);
}

/** Whether the companion is still in its first meeting. */
export const onboardingActive = (profile) => Boolean(profile?.onboarding && !profile.onboarding.finishedAt);

/**
 * Fills the new-companion pieces' slots from the profile. Only a companion the app made has slots:
 * A built-in rename changes display identity at render time, never personal files or memory.
 */
export function renderProfile(text, profile, env = process.env, piece) {
  if ((!env.RUBATO_COMPANION_ID || env.RUBATO_COMPANION_ID === DEFAULT_COMPANION_ID) && profile.facts.name &&
      ['preamble', 'identity', 'soul'].includes(piece) && profile.facts.name !== COMPANION_TITLE) {
    return text.replace(/^Segno is the sign in a score.*$/m, '')
      .replace(/^- Name: Segno, from the segno sign.*$/m, '- Name: Segno')
      .replace(/\bSegno\b/g, () => profile.facts.name);
  }
  if (env.RUBATO_COMPANION_MADE_IN_APP !== '1' || typeof text !== 'string') return text;
  return text.replace(/\{\{(\w+)\}\}/g, (whole, key) => (ONBOARDING_ITEMS.includes(key) ? profile.facts[key] ?? UNSET : whole));
}
