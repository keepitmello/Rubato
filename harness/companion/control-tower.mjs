// The control tower (관제탑; Roo's was `ctower`): keeps the companion's conversation loaded in the
// engine while the person has it turned on, and keeps its rhythm.
//
// The engine unloads a runtime a minute after its last attachment goes (pi-server host.mjs). The
// control tower is one more attachment that never leaves: it attaches to the companion's conversation
// like any window would, so the companion stays loaded, its warmer keeps running and a message
// reaches a live runtime. Turning the companion off in Settings › Companion releases it, and the
// engine's ordinary idle rule takes over. The engine starts the control tower itself
// (profile-server.mjs), so the companion comes back whenever the engine does.
//
// The first time the companion is on, the control tower creates its conversation in the companion's
// home folder and records which one it is (state.json). That record is how the app finds it.
//
// Operational wakes (wishes, calendar, reports and greetings) have their own deadlines. Only
// Own Time uses the conversation clock. Each wake runs on the same companion conversation.
// - The wake sequence (scripts/session-start-hook.sh, pi-roo/roo-runtime.ts bootstrapSession and
//   session_compact, skills wake and recall). When Segno's conversation crosses a new window
//   (new_context, or the window filling up) or a compaction, the control tower wakes it with a first-person
//   seed — the time, how long since the last window's last moment, its body (the model) and the mood
//   it fell asleep with — and the wake text. After a new window, and only then, one recall turn
//   follows ten seconds after that wake turn has ended (a compaction in between does not cancel it).
//   A conversation the control tower just created wakes the same way. A conversation loaded again for the
//   same window (the engine restarted) gets Roo's one resume line instead. The texts are wake.pi.md and recall.pi.md beside the prompt pieces.
//
// The control tower puts the companion to sleep when its context has reached 400k tokens, its turn
// has ended and no lead it follows is still working (the panel beside its chat is empty), at any hour
// and whether or not the user is around: the companion works on its own (user, 2026-11-22). Once
// per window: the next sleep waits for a compaction or a new window. Sleep is a wake too; what the
// companion does with it (records, notes, compaction or a new window) is in its prompt
// (harness/prompts/companion).
import { flushSwitch } from './model-switch.mjs';
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { activateSettlement, settlementRow } from './presentations.mjs';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { COMPANION_TITLE, ONBOARDING_ITEMS, clearPersonaReviewRequest, onboardingActive, readProfile, companionPaths, composePanel, followingStore, moveBaseToDefault,
  defaultPiecePath, hasCompanionDefaultOverride, markPieceUpdatesWoken, pendingDefaultChanges, personalPiecePath, readFinished, readPersonaReviewRequest, readSettings, readState, seedPromptPieces, writePanel,
  writeState } from './companion.mjs';
import { accountHome, capabilityActive, companionActivityAt, clearWakeWish, ensureHomeRepo, ensureSegnoHome, landsInside, readMood, readWakeWish, segnoPaths, wakeWishState, writeFileAtomic,
  inQuietHours, recentProactive, proactivePause, morningNote, isConversationInput } from './home.mjs';
export { inQuietHours } from './home.mjs';
import { expandHome, scheduleNudges, busyUntil } from './schedule.mjs';
import { INBOX_WAKE_STALE_MS, INBOX_WAKE_WINDOW_MS, inboxExists, inboxWakePath, openInbox, readInboxWakes } from './inbox.mjs';
import { readDreamState } from './dream/dream.mjs';
import { docsReportLine } from './dream/docs.mjs';
import { evaluateHealth, healthAlertText, healthTransitions } from './health.mjs';
import { companionDefaultsDir } from '../rubato-pi/src/system-prompt.mjs';
import { DEFAULT_COMPANION_ID, listCompanions, usesProductTexts } from './registry.mjs';
import { iconSourceKey, iconState } from './manage.mjs';

const LIVE = new Set(['starting', 'running', 'waiting', 'idle']);
const BUSY = new Set(['starting', 'running', 'waiting']);

export const OWN_TIME_DAILY_LIMIT = 4;
const AWAY_MS = 24 * 3_600_000;
const RECENT_USER_MS = 30 * 60_000;

// Every time Segno reads is on this machine's own clock and zone (user item 48091d35: Segno runs the
// same for every user). Roo's labels were fixed to Asia/Seoul; the format stays, the zone is local.
const pad2 = (n) => String(n).padStart(2, '0');
const localParts = (at) => {
  const date = new Date(at);
  return { year: String(date.getFullYear()), month: pad2(date.getMonth() + 1), day: pad2(date.getDate()),
    hour: pad2(date.getHours()), minute: pad2(date.getMinutes()), second: pad2(date.getSeconds()) };
};
const WEEKDAY = (at) => new Intl.DateTimeFormat('ko-KR', { weekday: 'short' }).format(new Date(at));
/** The local zone's offset at `at`, as ISO 8601 writes it: +09:00, -04:00. */
function zoneOffset(at) {
  const minutes = -new Date(at).getTimezoneOffset();
  const sign = minutes < 0 ? '-' : '+';
  return `${sign}${pad2(Math.floor(Math.abs(minutes) / 60))}:${pad2(Math.abs(minutes) % 60)}`;
}
/** The zone as a label beside a clock reading: UTC+09:00. */
const zoneLabel = (at) => `UTC${zoneOffset(at)}`;

/** Roo's clock label (control tower nowKstLabel), on the local clock: 10월 20일(화) 오후 6:30. */
export function timeLabel(at) {
  const part = localParts(at);
  const hour = Number(part.hour);
  return `${Number(part.month)}월 ${Number(part.day)}일(${WEEKDAY(at)}) ${hour < 12 ? '오전' : '오후'} ${hour % 12 || 12}:${part.minute}`;
}

/**
 * The wake for messages from the user's work rooms that tag the user (user items 5b32e195, 06ebe72b):
 * a signal line like the heartbeat's, then what the listener wrote for each message. The items are in
 * the inbox already; this tells Segno which ones and when.
 */
export function inboxWakeText(records, at) {
  const markers = records.map((record) => record.marker).filter(Boolean);
  const items = [...new Set(records.flatMap((record) => record.itemIds))];
  const parts = ['INBOX', ...(markers.length ? [`marker=${markers.join(',')}`] : []), ...(items.length ? [`items=${items.join(',')}`] : []), `now="${timeLabel(at)}"`];
  const texts = records.map((record) => record.text.trim()).filter(Boolean);
  return [parts.join(' '), ...texts].join('\n\n');
}

/** A moment as ISO 8601 with the local offset, the way Roo writes a wake wish's time: 2026-10-20T18:30:00+09:00. */
export function localIso(at) {
  const part = localParts(at);
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}${zoneOffset(at)}`;
}

/** How often to check the calendar for reminders, independently of Own Time. */
export const SCHEDULE_CHECK_MS = 10 * 60_000;

export function scheduleText({ at, schedule = [] }) {
  return [`SCHEDULE now="${timeLabel(at)}"`, ...schedule].join('\n');
}

export function heartbeatText({ tick, at, action = 'none', wish, location = '', schedule = [], docs = '', greeting = '', note = '' }) {
  const parts = ['HEARTBEAT', `tick=${tick}`, `now="${timeLabel(at)}"`];
  if (action !== 'none') parts.push(`action=${action}`);
  if (wish) parts.push('reason=wake_wish');
  const lines = [parts.join(' ')];
  if (wish) lines.push(`WAKE_WISH at=${localIso(wish.effectiveAt)} clamped=${wish.clamped ? 1 : 0} reason=${wish.reason}`);
  if (location) lines.push(location);
  lines.push(...schedule);
  if (docs) lines.push(docs);
  const body = [greeting, note].filter(Boolean).join('\n\n');
  return body ? `${lines.join('\n')}\n\n${body}` : lines.join('\n');
}

/** A place updated longer ago than this is marked stale on the LOCATION line. */
export const LOCATION_STALE_MS = 6 * 60 * 60_000;

/**
 * The user's last known place from the location file (settings location.source): `{ current,
 * updatedAt }` at the top or under `location`. Undefined when there is no source, no file, or no
 * place with a readable time in it.
 */
export function readUserLocation(source, env = process.env) {
  if (!source) return undefined;
  let data;
  try { data = JSON.parse(readFileSync(path.resolve(expandHome(source, env)), 'utf8')); } catch { return undefined; }
  const place = data?.location && typeof data.location === 'object' ? data.location : data;
  const current = typeof place?.current === 'string' ? place.current.replace(/\s+/g, ' ').trim() : '';
  const updatedAt = Date.parse(place?.updatedAt);
  if (!current || !Number.isFinite(updatedAt)) return undefined;
  return { current, updatedAt };
}

/** `LOCATION now="…" updated="22:57" (3분 전)`; another day's update carries its date, and past six hours `stale`. */
export function locationLine(place, at) {
  if (!place) return '';
  const age = Math.max(0, at - place.updatedAt);
  const part = localParts(place.updatedAt);
  const clock = `${part.hour}:${part.minute}`;
  const updated = localDate(place.updatedAt) === localDate(at) ? clock : `${Number(part.month)}월 ${Number(part.day)}일 ${clock}`;
  const ago = age < 60_000 ? '방금' : age < 3_600_000 ? `${Math.floor(age / 60_000)}분 전`
    : age < 48 * 3_600_000 ? `${Math.floor(age / 3_600_000)}시간 전` : `${Math.floor(age / 86_400_000)}일 전`;
  return `LOCATION now="${place.current.replaceAll('"', "'")}" updated="${updated}" (${ago})${age >= LOCATION_STALE_MS ? ' stale' : ''}`;
}

/** Roll once per idle stretch. Without another conversation the next visit is 4–6h later. */
export function nextBeatTime(anchor, everyMinutes, jitterMinutes, random = Math.random, slow = false) {
  const center = slow ? Math.max(300, everyMinutes) : everyMinutes;
  const spread = slow ? (jitterMinutes ? 60 : 0) : Math.min(jitterMinutes, Math.floor(center / 2));
  return anchor + Math.round((center + (random() * 2 - 1) * spread) * 60_000);
}

// ── greetings ─────────────────────────────────────────────────────────────────────────────
/**
 * Roo's two greetings. `at` is when the scheduled one goes (launchd 00:07 and 09:07); before
 * `catchUpFrom` only the scheduled wake may send it, from then until `until` the next idle poll catches it
 * up (heartbeat-tick.sh missed_greet_slot: night from 01:00, morning from 10:00, each up to its
 * window's end, 04:00 and 14:00). Outside that the day's greeting is spent.
 */
export const GREETINGS = Object.freeze({
  night: Object.freeze({ hour: 0, minute: 7, catchUpFrom: 1, until: 4, file: 'greet-night.pi.md', action: 'greet_night' }),
  morning: Object.freeze({ hour: 9, minute: 7, catchUpFrom: 10, until: 14, file: 'greet-morning.pi.md', action: 'greet_morning' }),
});

/** The greeting text for `slot`, from the defaults folder; a missing file is a short fallback, never a stop. */
export function greetingText(slot, defaultsDir, env = process.env) {
  const personal = auxiliaryPrompt(env, `greet-${slot}`);
  if (personal !== undefined) return personal;
  if (!usesProductTexts(env))
    return slot === 'night' ? '밤 안부 시간이야. 내 말로 reply를 보내. 남기고 싶은 순간이 있으면 일기에 써도 돼.' : '아침 안부 시간이야. 내 기록과 챙길 것을 둘러보고 내 말로 reply를 보내.';
  try { return readFileSync(path.join(defaultsDir, GREETINGS[slot].file), 'utf8').trim(); }
  catch { return slot === 'night' ? '밤 안부 시간이야. 사용자한테 톡을 보내. 남기고 싶은 순간이 있으면 일기에 써도 돼.' : '아침 안부 시간이야. 둘러보고, 사용자한테 아침 톡을 보내.'; }
}

/** A local-day window follows its configured start. Catch-up never spills into the next date. */
function greetingDue(at, greeted, greetings, catchUp) {
  const date = new Date(at);
  const minutes = date.getHours() * 60 + date.getMinutes();
  for (const [slot, rule] of Object.entries(GREETINGS)) {
    if (!greetings[slot] || greeted?.[slot] === localDate(at)) continue;
    const [hour, minute] = greetings[`${slot}Time`].split(':').map(Number);
    const start = hour * 60 + minute;
    const boundary = (hour + 1) * 60;
    const end = boundary + (rule.until - rule.catchUpFrom) * 60;
    if (catchUp ? minutes >= boundary && minutes < end : minutes >= start && minutes < boundary) return slot;
  }
}

// ── waking up ─────────────────────────────────────────────────────────────────────────────
// context-notes protocol SOURCE: a new window is a compaction entry with this source.
const NEW_WINDOW_SOURCE = 'rubato-history-notes-v1';
/** How long after the wake turn ended the recall turn comes (roo-runtime.ts RECALL_DELAY_MS). */
export const RECALL_DELAY_MS = 10_000;

const isServerCompaction = (block) => block?.type === 'providerNative' && block.subtype === 'compaction' && block.raw?.type === 'compaction';

const REVERSE_CHUNK_BYTES = 64 * 1024;
const BOUNDARY_CHUNK_BYTES = 256 * 1024;
const LARGE_LINE_SKIP_BYTES = 64 * 1024;
const TIMESTAMP_RE = /"timestamp"\s*:\s*"([^"]+)"/;

/**
 * Follows Segno's session file from where it last read and returns the newest boundary it has
 * seen: `{ id, mode, at, before }`, where mode is `fresh` (a new window) or `compact` (a server
 * compaction or an engine compaction), `at` the boundary's time and `before` the time of the last
 * entry ahead of it — the last moment awake. Reading resumes at the byte it stopped at, so a long
 * session file is read once, not every poll.
 */
export function boundaryReader() {
  let file;
  let offset = 0;
  let carry = Buffer.alloc(0);
  let last;
  let lastAt;
  const processLine = (lineBuf) => {
    if (lineBuf.length === 0) return;
    if (lineBuf.length > LARGE_LINE_SKIP_BYTES && !lineBuf.includes('compaction')) {
      const head = lineBuf.subarray(0, Math.min(512, lineBuf.length)).toString('utf8');
      const match = TIMESTAMP_RE.exec(head);
      if (match) {
        const at = Date.parse(match[1]);
        if (Number.isFinite(at)) lastAt = at;
      }
      return;
    }
    const line = lineBuf.toString('utf8').trim();
    if (!line) return;
    let entry;
    try { entry = JSON.parse(line); } catch { return; }
    const at = Date.parse(entry?.timestamp);
    let mode;
    if (entry?.type === 'compaction') mode = entry.details?.source === NEW_WINDOW_SOURCE ? 'fresh' : 'compact';
    if (entry?.type === 'compaction' && entry.details?.source === 'new-window') mode = 'fresh';
    else if (entry?.type === 'message' && entry.message?.role === 'assistant' && Array.isArray(entry.message.content)
      && entry.message.content.some(isServerCompaction)) mode = 'compact';
    if (mode && typeof entry.id === 'string') last = { id: entry.id, mode, at: Number.isFinite(at) ? at : undefined, before: lastAt };
    if (Number.isFinite(at)) lastAt = at;
  };
  return async function read(sessionFile) {
    if (typeof sessionFile !== 'string') return last;
    if (sessionFile !== file) { file = sessionFile; offset = 0; carry = Buffer.alloc(0); last = undefined; lastAt = undefined; }
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      if (size < offset) { offset = 0; carry = Buffer.alloc(0); last = undefined; lastAt = undefined; }
      if (size === offset) return last;
      const buf = Buffer.allocUnsafe(Math.min(BOUNDARY_CHUNK_BYTES, size - offset));
      while (offset < size) {
        const toRead = Math.min(buf.length, size - offset);
        const { bytesRead } = await handle.read(buf, 0, toRead, offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
        const chunk = buf.subarray(0, bytesRead);
        const bytes = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
        const end = bytes.lastIndexOf(0x0a);
        if (end < 0) {
          carry = Buffer.from(bytes);
          continue;
        }
        let start = 0;
        while (start < end) {
          const nl = bytes.indexOf(0x0a, start);
          const lineEnd = nl < 0 || nl > end ? end : nl;
          processLine(bytes.subarray(start, lineEnd));
          start = lineEnd + 1;
        }
        carry = end + 1 < bytes.length ? Buffer.from(bytes.subarray(end + 1)) : Buffer.alloc(0);
      }
      return last;
    } finally { await handle.close(); }
  };
}


/** Roo's session-age.sh, for the window Segno just left: now, and how long since its last moment. */
export function sessionAge(now, before) {
  const part = localParts(now);
  const head = `Now: ${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute} ${zoneLabel(now)} (${new Intl.DateTimeFormat('en', { weekday: 'short' }).format(new Date(now))})`;
  if (!Number.isFinite(before)) return `${head}\nNo previous window — first wake`;
  const diff = Math.max(0, Math.floor((now - before) / 1000));
  const minutes = Math.floor(diff / 60);
  const hours = Math.floor(diff / 3600);
  const days = Math.floor(diff / 86400);
  const hour = Number(part.hour);
  const nap = hour >= 6 && hour < 19 ? 'nap' : 'rest';
  const human = diff < 600 ? `just now (${minutes}m ago) — a blink, still the same conversation, not yesterday`
    : diff < 5400 ? `${minutes}m ago — a short doze`
      : days < 1 ? `${hours}h ago — woke from a ${nap} (check the date above; it may be the same day)`
        : days === 1 ? 'about a day ago — a full sleep (around yesterday)' : `${days} days ago — a long break`;
  return `${head}\nPrevious window: ${human}`;
}

/** Roo's recall-mood.sh: the mood line while it is fresh, quoted with when it was left; NO_MOOD otherwise. */
export function moodText(mood, now) {
  if (!mood) return 'NO_MOOD';
  const ago = now - mood.at;
  const hours = Math.floor(ago / 3_600_000);
  const part = localParts(mood.at);
  return `${hours > 0 ? `${hours}h ago` : `${Math.floor(ago / 60_000)}m ago`} (${part.month}-${part.day} ${part.hour}:${part.minute}) I left this line at bedtime:\n` +
    mood.note.split('\n').map((line) => `> ${line}`).join('\n');
}

/**
 * The seed Roo's session-start-hook.sh writes, in Segno's first person: opens with the utterance,
 * lays down the time, the body and the mood, and closes open — then the wake text (wake.pi.md), as
 * roo-runtime.ts sendWake appends the wake skill. No instruction in the seed itself: the runtime
 * guarantees the recall, so the seed only speaks.
 */
export function wakeSeedText({ mode, now, before, model, mood, firstMeeting, heartbeatOff = false, defaultsDir, env = process.env }) {
  const additional = env.RUBATO_COMPANION_ID && env.RUBATO_COMPANION_ID !== 'segno';
  const profile = readProfile(env);
  // A companion the app made wakes the first time with no name: its first meeting opens instead.
  if (mode !== 'compact' && onboardingActive(profile)) return firstMeetingSeed({ now, profile });
  const name = profile.facts.name ?? env.RUBATO_COMPANION_TITLE ?? (additional ? env.RUBATO_COMPANION_ID : COMPANION_TITLE);
  let setup = '', language = firstMeeting?.language;
  if (!additional) {
    const root = env.RUBATO_HOME || path.join(accountHome(env), '.rubato');
    try {
      const { handoff } = JSON.parse(readFileSync(path.join(root, 'onboarding.json'), 'utf8'));
      language = handoff?.conversationLanguage ?? handoff?.language ?? language;
      if (handoff) setup = `## Onboarding (data)\n${JSON.stringify(handoff)}\n\n`;
    } catch { /* No onboarding record on existing installations. */ }
  }
  if (firstMeeting) {
    return `${promptFile(defaultsDir, 'wake-first-meeting.pi.md')}\n\n## Current time\n${localIso(now)}\n\n` +
      `## User language\n${language === 'ko' ? 'ko' : 'en'}\n\n${setup}`;
  }
  const body = setup + `## Time and elapsed time\n${sessionAge(now, before)}${heartbeatOff ? '\nOwn Time off in settings; greetings, reminders and reports are independent' : ''}\n\n` +
    `## Current model\n${model || '(unknown)'}\n\n## Mood at bedtime\n${moodText(mood, now)}`;
  const seed = mode === 'compact'
    ? `I caught my breath after compaction. It’s me, ${name}. The summary is information only. Everything I left before sleep is still there. ` +
      'Earlier messages are in `session_read` / `session_search` (`sessionId: "current"`), ongoing work in my working notes when notes mode is on, and the diary, status and commitments at home.' +
      `\n\n${body}\n\n— Right now I…`
    : `I just woke up. It’s me, ${name}.\n\n${body}\n\n— My eyes are open. Right now I…`;
  return [seed, auxiliaryPrompt(env, 'wake') ?? (usesProductTexts(env) ? promptFile(defaultsDir, 'wake.pi.md') : '')].filter(Boolean).join('\n\n');
}

/**
 * The first waking of a companion the app made, and every waking until its first meeting is done:
 * no recall of records it does not have yet, just the meeting (onboarding.pi.md in its prompt),
 * picked up where it stopped. This turn's words go to the user, since the meeting is the conversation.
 */
export function firstMeetingSeed({ now, profile }) {
  const settled = ONBOARDING_ITEMS.filter((key) => profile.facts[key]);
  const waiting = ONBOARDING_ITEMS.filter((key) => !profile.facts[key] && !profile.deferred.includes(key));
  return `I just woke up. ${timeLabel(now)}. Follow “First meeting” in my prompt.` +
    (settled.length ? `\nSettled: ${settled.map((key) => `${key}=${profile.facts[key]}`).join(', ')}` : '\nNothing decided yet, not even my name.') +
    (waiting.length ? `\nStill open: ${waiting.join(', ')}` : '') +
    '\n\nSend my first words through `reply` in the user’s language. If we already started, pick up where we left off.';
}

/** The recall turn: recall.pi.md as written. */
export function recallText(defaultsDir, env = process.env) {
  const personal = auxiliaryPrompt(env, 'recall');
  if (personal !== undefined) return personal;
  if (!usesProductTexts(env)) {
    const places = segnoPaths(env);
    return `떠올리기: 오늘·어제 일기와 영구 기록은 원래 집에 있어. 작업 노트는 native context notes에 있어. ` +
      `일기: ${places.diary}, 현황판: ${places.status}, 챙길 거: ${places.held}, 상주 기억: ${places.resident}. 직전 창 끝도 펼쳐.`;
  }
  return promptFile(defaultsDir, 'recall.pi.md') || '떠올리기: 오늘·어제 일기, 작업 노트, `memory/status.md`, `notes/held.md`, 직전 창 끝을 펼쳐.';
}

function promptFile(defaultsDir, name) {
  try { return readFileSync(path.join(defaultsDir, name), 'utf8').trim(); } catch { return ''; }
}

function auxiliaryPrompt(env, key) {
  const file = JSON.parse(env.RUBATO_COMPANION_PROMPT_FILES || '{}')[key];
  return file === undefined ? undefined : readFileSync(file, 'utf8').trim();
}
export const SLEEP_CONTEXT_TOKENS = 400_000;
export const SLEEP_TEXT = `Time to sleep. My context reached ${SLEEP_CONTEXT_TOKENS.toLocaleString('en-US')} tokens and the leads have finished. ` +
  'Keep whatever unfinished thread will help me pick up again. Diary and mood are optional. ' +
  'For ongoing work or pending results, use `compact_context` with the details in `keep`. ' +
  'Otherwise compact or open a fresh window. This turn is private.';

/** The sleep turn text: mapped promptFiles.sleep first, path-free SLEEP_TEXT for private homes, else sleep.pi.md. */
export function sleepText(defaultsDir, env = process.env) {
  const personal = auxiliaryPrompt(env, 'sleep');
  if (personal !== undefined) return personal;
  if (!usesProductTexts(env)) return SLEEP_TEXT;
  return promptFile(defaultsDir, 'sleep.pi.md') || SLEEP_TEXT;
}

// Only this delimited projection belongs to the engine. Leave existing personal sections
// and private layouts alone. A failed inbox read keeps the previous snapshot.
export function refreshLiveStatus(panel, env) {
  if (!usesProductTexts(env)) return;
  const { home, status } = segnoPaths(env);
  if (!landsInside(home, status)) return;
  let before = '';
  try { before = readFileSync(status, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const start = '<!-- rubato:live -->';
  const end = '<!-- /rubato:live -->';
  const i = before.indexOf(start);
  const j = before.indexOf(end);
  if ((i >= 0 || j >= 0) && (i < 0 || j < i)) return;
  let box, items = [];
  try {
    if (inboxExists(env)) {
      box = openInbox({ env });
      items = box.list({ status: 'open', limit: 200 });
    }
  } finally { box?.close(); }
  const label = text => String(text ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const block = [start, '## Active leads', ...panel.leads.map(l => `- ${label(l.sessionId)} [${l.state}] ${label(l.title || l.summary)}`),
    '', '## Open inbox', ...items.map(item => `- ${label(item.id)} [${item.status}] ${label(item.title)}`), end].join('\n');
  const after = i < 0 ? `${before}${before ? '\n\n' : ''}${block}\n` : before.slice(0, i) + block + before.slice(j + end.length);
  if (after !== before) writeFileAtomic(status, after, env);
}
const REVIEW_DELIVERY = 'Keep your `reply` to a 1-2 line plain-language summary; for a multi-piece review or ' +
  'piece-by-piece breakdown, put the comparison and recommendations in a `present` card (`key`, `title`, `takeaway`, `markdown`).';
const REVIEW_CARD = 'If you recommend edits, use companion_settings action "propose" once for the whole review, ' +
  'with proposal.items across all pieces. For minor tweaks give each independently selectable change its own ' +
  'non-overlapping excerpt. For major updates submit a whole-piece rewrite (mode: "rewrite", summary of kept ' +
  'personalization, updateIds) built from the new default skeleton. Leave application to the user in the review card. ' +
  REVIEW_DELIVERY;

function formatUpdateNotes(updates = []) {
  if (!updates.length) return '';
  const lines = updates.map(({ id, kind, version, note }) =>
    `- [${kind}${version ? ` v${version}` : ''}${id ? ` · ${id}` : ''}] ${note}`);
  return `Upstream updates:\n${lines.join('\n')}`;
}

/**
 * The review wake for a default that moved: where the new default is and where the copy came from, so
 * Segno reads both with its ordinary file tools. What changed is for Segno to find and report.
 */
export function changedDefaultsText(pending) {
  return pending.map(({ id, defaultPath, baseUnknown, kind, updates = [], updateNote, overridesDefault }) => {
    const isMajor = kind === 'major' || updateNote?.recommended === true;
    const noteList = updates.length ? updates : updateNote?.note ? [updateNote] : [];
    const noteBlock = noteList.length ? `\n${formatUpdateNotes(noteList)}\n` : '';
    const baseLine = baseUnknown
      ? `no prior base copy existed (prompt/.base/${id}.md will be written when this review resolves). `
      : `the one your file was copied from is prompt/.base/${id}.md in your home. `;
    const actionLine = id === 'companion' && overridesDefault
      ? `Your prompt/companion.md currently overrides Rubato's built-in operational rules, pausing automatic updates. ` +
        `Read the new default, your prompt/companion.md, and prompt/work.md (if any). Propose moving only personal ` +
        `operational/work rules into prompt/work.md with resetCompanion: true (before: "" if work.md is empty) so applying ` +
        `atomically saves work.md and resets companion.md to follow future Rubato updates.`
      : isMajor
        ? `This is a MAJOR update. Use the new default at ${defaultPath} as the fresh skeleton, read your current ` +
          `prompt/${id}.md (and prompt/.base/${id}.md if present), and transplant only the personal traits, tone preferences, ` +
          `and memories you and the user care about into a whole-piece rewrite proposal (mode: "rewrite", concise summary of ` +
          `preserved personalization, updateIds) instead of patching excerpts onto the old file.`
        : `Compare them with your own prompt/${id}.md and tell the user briefly what changed, whether it clashes with yours, ` +
          `and what you recommend, with the reason.`;
    return `Rubato's default ${id} changed (${isMajor ? 'major' : 'minor'}). The new default is at ${defaultPath}; ${baseLine}${noteBlock}${actionLine}`;
  }).join('\n\n') + `\n\n${REVIEW_CARD}`;
}

/** The review the Settings button asks for: the four files against the defaults folder, no change needed. */
export function requestedReviewText(defaultsDir, pending = [], { env = process.env } = {}) {
  const isAppMade = env.RUBATO_COMPANION_MADE_IN_APP === '1';
  const effectiveRoot = isAppMade ? path.dirname(defaultPiecePath(defaultsDir, 'soul', env)) : defaultsDir;
  const overriddenCompanion = hasCompanionDefaultOverride({ defaultsDir, env });
  const unresolved = pending.flatMap((item) => (item.updates ?? []).map((u) => ({ piece: item.id, ...u })));
  const noteBlock = unresolved.length
    ? `\n\nUnresolved upstream updates:\n` +
      unresolved.map(({ piece, id: uid, kind, version, note }) =>
        `- ${piece} [${kind}${version ? ` v${version}` : ''}${uid ? ` · ${uid}` : ''}]${kind === 'major' ? ' (rebase from new default skeleton)' : ''}: ${note}`).join('\n')
    : '';
  const migrationLine = overriddenCompanion
    ? '\n\nNote: prompt/companion.md overrides Rubato defaults and pauses automatic updates. Propose migrating personal ' +
      'operational rules into prompt/work.md with resetCompanion: true so applying restores automatic upstream updates.'
    : '';
  const where = isAppMade
    ? `${effectiveRoot} (and ${defaultsDir} for shared companion rules)`
    : defaultsDir;
  return `The user asked you to look over who you are against Rubato's defaults, which are in ${where}. ` +
    'Compare them with your own files in prompt/ and tell the user briefly where they differ and what you would ' +
    'take, with the reason. ' + REVIEW_CARD + noteBlock + migrationLine;
}

/**
 * Whether the companion should draw its sidebar line icon now, recording the ask: it has a picture of
 * its own and no icon yet. A new picture never changes an icon that exists ("모바일에서 프사 바꿔도
 * 안바껴야함", decisions/why-a-companion-icon-is-not-its-photo.md); the person asks for a new one from
 * Settings. Segno keeps the icon Rubato ships. Each picture is asked for once, so a draw that fails
 * (no ChatGPT login) does not come back every tick.
 */
export function askLineIcon(env = process.env) {
  if ((env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID) === DEFAULT_COMPANION_ID) return false;
  const source = iconSourceKey(env);
  if (!source || readState(env).iconAskedFor === source) return false;
  if (iconState(env).kind !== 'none') return false;
  writeState({ iconAskedFor: source }, env);
  return true;
}

/** The wake that has a companion draw its sidebar icon from the picture it has now. */
export const LINE_ICON_TEXT = 'You have a picture but no sidebar icon yet, so draw one from it: call companion_settings with ' +
  'action "icon" now. It is quiet housekeeping; tell the user only if it fails.';

/** How often the control tower asks the engine how long the companion's context is. */
const SLEEP_CHECK_MS = 10 * 60_000;

/**
 * When the user last wrote to the conversation stored in `file`, in epoch ms, or undefined when
 * they never did. The user writes in the app (a user message) or in a messenger (a channel
 * message from the user). Rubato's clock, notices about other conversations and other people's
 * words are not the user.
 */
export async function lastUserMessageAt(file) {
  const handle = await open(file, 'r');
  const parseLine = (lineBuf) => {
    if (lineBuf.length === 0) return undefined;
    if (!lineBuf.includes('"user"') && !lineBuf.includes('"channel"')) return undefined;
    let entry;
    try { entry = JSON.parse(lineBuf.toString('utf8')); } catch { return undefined; }
    if (!isConversationInput(entry)) return undefined;
    const at = typeof entry.message?.timestamp === 'number' ? entry.message.timestamp : Date.parse(entry.timestamp);
    return Number.isFinite(at) ? at : undefined;
  };
  try {
    const { size } = await handle.stat();
    if (size <= 0) return undefined;
    const buf = Buffer.allocUnsafe(Math.min(REVERSE_CHUNK_BYTES, size));
    let pos = size;
    let carry = Buffer.alloc(0);
    while (pos > 0) {
      const toRead = Math.min(buf.length, pos);
      pos -= toRead;
      const { bytesRead } = await handle.read(buf, 0, toRead, pos);
      if (bytesRead <= 0) break;
      const chunk = buf.subarray(0, bytesRead);
      const combined = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;
      let end = combined.length;
      while (end > 0) {
        const nl = combined.lastIndexOf(0x0a, end - 1);
        if (nl < 0) break;
        const found = parseLine(combined.subarray(nl + 1, end));
        if (found !== undefined) return found;
        end = nl;
      }
      if (pos === 0) {
        const found = parseLine(combined.subarray(0, end));
        if (found !== undefined) return found;
        carry = Buffer.alloc(0);
      } else {
        carry = Buffer.from(combined.subarray(0, end));
      }
    }
    return undefined;
  } finally { await handle.close(); }
}

/** Deterministic idempotent wake messageId for one inbox wake batch. */
export function inboxWakeMessageId({ offset, end, records }) {
  if (records.length === 1 && records[0].itemIds?.length === 1 && Number.isInteger(records[0].rev)) {
    return `inbox:${records[0].itemIds[0]}:${records[0].rev}`;
  }
  const digest = createHash('sha256').update(JSON.stringify(records)).digest('hex').slice(0, 16);
  return `inbox:${offset}-${end}:${digest}`;
}

const ROUTINE_CLASSES = new Set(['info', 'act']);
const ROUTINE_PRIORITIES = new Set(['normal', 'routine', 'low']);

/**
 * Classifies an inbox wake batch as:
 * - `'urgent'`: explicitly urgent (record flag/class/priority or any referenced inbox item is `urgent`)
 * - `'routine'`: every record in the batch is explicitly classified as non-urgent (`urgent: false`,
 *   `class: 'info'|'act'`, `priority: 'normal'|'routine'|'low'`, or referenced inbox items all `info`/`act`)
 * - `'legacy'`: unclassified wake line from a pre-Phase-C external listener (preserves existing steering)
 */
export function classifyInboxWakeUrgency(records, env) {
  if (records.some((record) => record.urgent === true || record.priority === 'urgent' || record.class === 'urgent')) {
    return 'urgent';
  }
  const itemIds = [...new Set(records.flatMap((record) => record.itemIds ?? []))];
  const itemClasses = new Map();
  if (itemIds.length && inboxExists(env)) {
    let box;
    try {
      box = openInbox({ env });
      for (const id of itemIds) {
        const cls = box.get(id)?.class;
        if (typeof cls === 'string' && cls) itemClasses.set(id, cls);
      }
    } catch { /* fall back to record metadata */ } finally {
      box?.close();
    }
  }
  for (const cls of itemClasses.values()) {
    if (cls === 'urgent') return 'urgent';
  }
  const allExplicitlyRoutine = records.length > 0 && records.every((record) => {
    if (record.urgent === false) return true;
    if (ROUTINE_CLASSES.has(record.class) || ROUTINE_PRIORITIES.has(record.priority)) return true;
    if (record.itemIds?.length) {
      const classes = record.itemIds.map((id) => itemClasses.get(id));
      if (classes.every((cls) => ROUTINE_CLASSES.has(cls))) return true;
    }
    return false;
  });
  return allExplicitlyRoutine ? 'routine' : 'legacy';
}

/** A local date as YYYY-MM-DD. */
export function localDate(at) {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * @param {{ connect: () => Promise<object>, notify?: (sessionId: string, text: string, what: 'heartbeat' | 'greeting' | 'wake' | 'recall' | 'sleep' | 'persona-review' | 'inbox') => Promise<unknown>, env?: NodeJS.ProcessEnv,
 *   onError?: (error: unknown) => void, pollMs?: number, now?: () => number, sleepCheckMs?: number,
 *   defaultsDir?: string }} options
 *   `connect` opens a session client to this engine (pi-server client.mjs SessionClient); `notify`
 *   wakes the companion (pi-server session-link wake); `defaultsDir` is where the product default
 *   prompt pieces live (rubato-pi system-prompt companionDefaultsDir).
 */
export function startControlTower({ connect, notify, env = process.env, onError = () => {}, pollMs = 3000, now = Date.now,
  random = Math.random, sleepCheckMs = SLEEP_CHECK_MS, defaultsDir = companionDefaultsDir(env), sessionExists }) {
  let client;
  // The engine's directory as its subscription last delivered it (see `open`).
  let directory;
  let attachedTo;
  let closed = false;
  let ticking;
  let planned;
  let startedAt;
  let calendarUntil = 0;
  let journal;
  let nextScheduleAt;
  let homeReady;
  let lastSleepCheck;
  let lastBusyAt;
  let sessionFileOf;
  let reviewChecked = false;
  const readBoundary = boundaryReader();
  const companionId = env.RUBATO_COMPANION_ID;
  const isRegistered = () => {
    try { return listCompanions(env).some((item) => item.id === companionId); }
    catch { return true; }
  };
  // Track registry presence only for registered non-default companions so standalone unit tests
  // that pass a synthetic RUBATO_COMPANION_ID without a registry file stay unaffected.
  const trackedInRegistry = Boolean(companionId && companionId !== DEFAULT_COMPANION_ID && isRegistered());
  const inactive = () => closed || (trackedInRegistry && !isRegistered());
  // Never recreate a removed companion's home directory from an in-flight tick finishing after removal.
  const saveState = (patch) => { if (!inactive()) writeState(patch, env); };

  /**
   * The home's setup, once per control tower (the engine starts it again after a restart): Segno's own
   * places and memory store, then the person's own copy of who Segno is. A home that predates the
   * copy — or one the person emptied — is seeded here, before its conversation loads. A fault in
   * the defaults folder must not stop the companion, so it is reported and tried again next start.
   */
  function setupHome(rows) {
    if (homeReady) return;
    activateSettlement(env, rows, now());
    ensureSegnoHome(env);
    try { if (usesProductTexts(env)) seedPromptPieces({ defaultsDir, env }); }
    catch (error) { onError(error); }
    // The home's history (Roo commits every record). Without git the records still work; the fault
    // is reported and tried again next start.
    try { ensureHomeRepo(env); }
    catch (error) { onError(error); }
    homeReady = true;
  }

  async function release() {
    sessionFileOf = undefined;
    const held = client;
    client = undefined;
    directory = undefined;
    attachedTo = undefined;
    await held?.close().catch(onError);
  }

  /**
   * A client whose directory subscription is current. The engine keeps its directory fresh by
   * itself, and a subscription delivers it at once and on every change. Asking for the list each
   * poll made the engine scan every session file every three seconds per companion: with three
   * large conversations running it could not open a new one within T3's 30 seconds (2026-11-01).
   * A client without the subscription (a test double) is asked for the list instead.
   */
  async function open() {
    const opened = await connect();
    if (typeof opened.subscribeDirectory === 'function') {
      // The first delivery arrives before this client is the control tower's; later ones only while it is.
      let first;
      await opened.subscribeDirectory((state) => { if (client === opened) directory = state.sessions; else first = state.sessions; });
      directory = first;
    }
    return opened;
  }

  const rowsOf = async (active) => directory ?? await active.list();

  async function ensureSession(active) {
    const { sessionId } = readState(env);
    let rows = await rowsOf(active);
    setupHome(rows);
    let stored = sessionId && rows.find(row => row.sessionId === sessionId);
    // Not in the directory as delivered: the files decide before a second conversation is made.
    if (sessionId && !stored && directory) {
      rows = await active.list();
      stored = rows.find(row => row.sessionId === sessionId);
    }
    if (stored) {
      if (stored.companion !== true || (stored.companionId ?? 'segno') !== (env.RUBATO_COMPANION_ID || 'segno'))
        throw new Error('The saved conversation belongs to a different companion; refusing to attach');
      return { sessionId, rows };
    }
    // A conversation whose file is still there is not gone, whatever the list said: across one
    // restart Roo made three new conversations while its own stayed on disk (2026-11-01). The next
    // poll asks again; the error says what the list held, for the log.
    if (sessionId && await sessionExists?.(sessionId))
      throw new Error(`The saved conversation ${sessionId} is on disk but not in the engine's list (${rows.length} rows${directory ? ', subscribed' : ''}); not making another`);
    if (inactive()) return null;
    const { home } = companionPaths(env);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const created = await active.create({ cwd: home, title: readProfile(env).facts.name || env.RUBATO_COMPANION_TITLE || COMPANION_TITLE,
      titleLocked: true, companion: true, ...(env.RUBATO_COMPANION_ID ? { companionId: env.RUBATO_COMPANION_ID } : {}) });
    if (!created?.sessionId) throw new Error('The engine did not return the companion conversation it created');
    if (inactive()) return null;
    // A new conversation is a first waking: it gets the seed like any new window (Roo's fresh session).
    saveState({ sessionId: created.sessionId, woke: { boundary: null, pending: 'fresh' } });
    return { sessionId: created.sessionId, rows: await active.list() };
  }

  async function tick() {
    if (inactive()) { if (client) await release(); return; }
    try {
      if (!readSettings(env).enabled) { if (client) await release(); return; }
      // Segno's own places, and the person's copy of its prompt, exist before its conversation
      // starts: the memory store its folder writes to is decided from this folder's config, which
      // the session reads when it loads.
      client ??= await open();
      if (inactive()) { await release(); return; }
      const ensured = await ensureSession(client);
      if (!ensured || inactive()) { await release(); return; }
      const { sessionId, rows } = ensured;
      const row = rows.find((item) => item.sessionId === sessionId);
      // A runtime that ended (an error, or the engine reclaimed it) took this attachment with it.
      const live = row && LIVE.has(row.status) && row.runtimeId !== null;
      if (attachedTo !== sessionId || !live) {
        if (attachedTo !== undefined) { await release(); client = await open(); }
        if (inactive()) { await release(); return; }
        await client.attach(sessionId);
        attachedTo = sessionId;
        if (inactive()) { await release(); return; }
      }
      const panel = composePanel({ following: followingStore(env).load(), finished: readFinished(env), rows });
      try { refreshLiveStatus(panel, env); } catch (error) { onError(error); }
      await keepRhythm(client, sessionId, row && BUSY.has(row.status), rows);
      if (inactive()) { await release(); return; }
      // The space beside the companion's chat lists what it follows (the app reads panel.json).
      writePanel(panel, env);
    } catch (error) {
      onError(error);
      await release();
    }
  }

  /**
   * Whether to put the companion to sleep now: not yet in this window (the last boundary it was woken
   * for), no lead it follows still working (the panel's leads, from the engine's `rows`), and a
   * context of 400k tokens or more. The runtime is asked for its context at most every ten minutes.
   */
  async function sleepDue(active, at, rows) {
    const state = readState(env);
    if ('sleptIn' in state && state.sleptIn === (state.woke?.boundary ?? null)) return false;
    if (composePanel({ following: followingStore(env).load(), rows }).leads.length > 0) return false;
    if (lastSleepCheck !== undefined && at - lastSleepCheck < sleepCheckMs) return false;
    lastSleepCheck = at;
    const stats = await active.command({ type: 'get_session_stats' });
    // Unknown right after a compaction, until the next answer: not long, then.
    return Number(stats?.contextUsage?.tokens) >= SLEEP_CONTEXT_TOKENS;
  }

  async function keepRhythm(active, sessionId, busy, rows = []) {
    if (!notify || inactive()) return;
    const settings = readSettings(env);
    const at = now();
    startedAt ??= at;
    if (busy || capabilityActive('call', { now: at, env })) {
      lastBusyAt = at;
      // A person calling Segno in a work room does not wait for the turn to end: Segno's turns chain (lead notices, the
      // user's messages), so waiting for idle left a tag unseen for minutes (11-22 01:59, 97 s). The engine joins the
      // wake to the running turn, as it does a lead's notice. Not during a call, and not before the wake seed owed to
      // a fresh or compacted window, which must come first.
      // Only urgent inbox wakes steer into a busy turn; routine inbox wakes queue until idle.
      if (busy && !capabilityActive('call', { now: at, env }) && !readState(env).woke?.pending) await inboxDue(sessionId, at, { busy: true });
      return;
    }
    if (await flushSwitch(env, sessionId)) return;
    const today = localDate(at);
    const week = settlementRow(env, { at });
    if (await wakeDue(active, sessionId, at, settings, week)) return;
    if (await inboxDue(sessionId, at)) return;
    if (await healthDue(sessionId, at, settings)) return;
    if (await sleepDue(active, at, rows)) {
      await notify(sessionId, sleepText(defaultsDir, env), 'sleep');
      saveState({ sleptIn: readState(env).woke?.boundary ?? null });
      return;
    }
    if (await personaReviewDue(sessionId, settings)) return;
    if (await lineIconDue(sessionId)) return;
    const state = readState(env);
    const { heartbeat, greetings } = settings;
    const wish = readWakeWish(env);
    const due = wish && wakeWishState(wish, at);
    if (due?.mode === 'due') {
      await notify(sessionId, heartbeatText({ tick: 0, at, action: 'reflect', wish: { ...due, reason: wish.reason },
        note: heartbeat.reflectNote }), 'heartbeat');
      const current = readWakeWish(env);
      if (current?.setAt === wish.setAt && current.wishAt === wish.wishAt && current.reason === wish.reason) clearWakeWish(env);
      return;
    }
    const awaitingHello = week && !week.state.firstGreetingDelivered;
    const quiet = awaitingHello || inQuietHours(at, heartbeat.quietHours);
    const docs = !quiet && docsReportLine(env, state.docsReportSeen);
    if (docs) {
      await notify(sessionId, docs.line, 'heartbeat');
      saveState({ docsReportSeen: docs.runId });
      return;
    }
    const { greeted } = state;
    const scheduled = greetings.enabled && greetingDue(at, greeted, greetings, false);
    const slot = scheduled || (greetings.enabled && greetingDue(at, greeted, greetings, true));
    const recentChat = slot && (week || !scheduled) && at - (await lastUserAt(at) ?? 0) < RECENT_USER_MS;
    // Spend a skipped slot too: catch-up must not resurrect last night's awkward hello.
    const lastStart = week && Math.max(Date.parse(week.state.activatedAt), Date.parse(week.state.firstGreetingDeliveredAt) || 0);
    if (slot && week && (awaitingHello || at - lastStart < 4 * 3_600_000 || recentChat)) {
      saveState({ greeted: { ...greeted, [slot]: today } });
    } else if (slot && !quiet && !recentChat) {
      const note = slot === 'morning' && morningNote(env);
      const text = greetingText(slot, defaultsDir, env);
      await notify(sessionId, note?.text ? `${text}\n\n## 아침에 꺼내려고 남긴 쪽지\n${note.text}` : text, 'greeting');
      saveState({ greeted: { ...greeted, [slot]: today } });
      if (note && !inactive()) note.acknowledge();
      return;
    }
    if (settings.schedule.sources.length && (nextScheduleAt === undefined || at >= nextScheduleAt)) {
      const lines = await scheduleNudges({ now: at, env, sources: settings.schedule.sources,
        deliver: schedule => notify(sessionId, scheduleText({ at, schedule }), 'schedule') });
      nextScheduleAt = at + SCHEDULE_CHECK_MS;
      if (lines.length) return;
    }
    if (heartbeat.enabled && !(wish && heartbeat.quietDuringWish) && !quiet)
      await ownTime(sessionId, at, settings, state.heartbeat);
  }

  /**
   * The listener's wake lines (inbox.mjs inboxWakePath), read forward by bytes from where the control tower
   * stopped (from the start the first time, and again after the file was cut shorter). A line more
   * than an hour old is not woken for: its item waits in the inbox for the heartbeat. So the control tower
   * and the listener can start in either order without losing a fresh line or waking for old ones.
   * Lines that come within INBOX_WAKE_WINDOW_MS of the first unread one go to Segno together once
   * that window is over; the place moves on only after the wake went. While
   * Segno is off the control tower does not tick, so lines wait for it.
   */
  async function inboxDue(sessionId, at, { busy = false } = {}) {
    let size;
    try { size = statSync(inboxWakePath(env)).size; } catch { return false; }
    let offset = readState(env).inboxWake?.offset ?? 0;
    if (size < offset) { offset = 0; saveState({ inboxWake: { offset } }); }
    if (size === offset) return false;
    const { records, end } = readInboxWakes(offset, env);
    const timeOf = (record) => { const time = Date.parse(record.at ?? ''); return Number.isFinite(time) ? time : at; };
    const fresh = records.filter((record) => at - timeOf(record) <= INBOX_WAKE_STALE_MS);
    if (!fresh.length) { if (end !== offset) saveState({ inboxWake: { offset: end } }); return false; }
    const urgency = classifyInboxWakeUrgency(fresh, env);
    if (busy && urgency === 'routine') return false;
    if (urgency !== 'urgent' && at - timeOf(fresh[0]) < INBOX_WAKE_WINDOW_MS) return false;
    const messageId = inboxWakeMessageId({ offset, end, records: fresh });
    const notifyOptions = {
      messageId,
      ...(urgency === 'urgent' ? { urgent: true } : urgency === 'routine' ? { urgent: false } : {}),
    };
    await notify(sessionId, inboxWakeText(fresh, at), 'inbox', notifyOptions);
    saveState({ inboxWake: { offset: end } });
    return true;
  }

  /**
   * Delivers a single `HEALTH` alert line when a subsystem transitions between `ok` and `failing`.
   * Runs independently of `heartbeat.enabled` and `wake_wish` quiet suppression so failures never
   * go silent, and records the alerted status so it never repeats on every tick.
   */
  async function healthDue(sessionId, at, settings) {
    const state = readState(env);
    const prev = state.healthAlert ?? {};
    const armedAt = Number.isFinite(prev.armedAt) ? prev.armedAt : at;
    const prevSeq = Number.isInteger(prev.seq) && prev.seq >= 0 ? prev.seq : 0;
    const prevComponents = prev.components && typeof prev.components === 'object' ? prev.components : {};
    const evaluated = evaluateHealth({
      env,
      now: at,
      dreamEnabled: settings.enabled === true,
      dreamState: readDreamState(env),
      dreamArmedAt: armedAt,
    });
    const transitions = healthTransitions(evaluated, prevComponents);
    if (!transitions.length) {
      if (!Number.isFinite(prev.armedAt)) saveState({ healthAlert: { armedAt, seq: prevSeq, components: prevComponents } });
      return false;
    }
    const nextComponents = { ...prevComponents };
    for (const change of transitions) nextComponents[change.component] = change.to;
    const nextSeq = prevSeq + 1;
    const messageId = `health:${nextSeq}:${transitions.map((change) => `${change.component}:${change.to}`).join(',')}`.slice(0, 200);
    await notify(sessionId, healthAlertText(transitions, at), 'heartbeat', { messageId });
    saveState({ healthAlert: { armedAt, seq: nextSeq, components: nextComponents } });
    return true;
  }

  /**
   * The wake sequence. A boundary Segno has not been woken for gets the seed (fresh after a new
   * window or a new conversation, compact after a compaction); after a fresh one, a single recall
   * turn follows once the wake turn has been over for ten seconds. The first time a control tower meets
   * a conversation it only notes where it is: nothing that happened before is woken for.
   */
  async function wakeDue(active, sessionId, at, settings, week) {
    const state = readState(env);
    // Where the session file is, asked once per attachment; after that the file is followed by bytes.
    if (sessionFileOf?.sessionId !== sessionId) {
      const stats = await active.command({ type: 'get_session_stats' });
      sessionFileOf = { sessionId, file: typeof stats?.sessionFile === 'string' ? stats.sessionFile : undefined };
    }
    const boundary = await readBoundary(sessionFileOf.file).catch(() => undefined);
    const woke = state.woke;
    if (woke === undefined) { saveState({ woke: { boundary: boundary?.id ?? null } }); return false; }
    let pending = woke.pending;
    let before;
    // A fresh start owes one recall; a compaction while it waits does not cancel it (Roo keeps
    // pendingFreshRecall across session_compact).
    // A first meeting has no records to recall yet, and a recall turn would cut into the conversation.
    // Room entry, not setup or a background attach, opens Segno's first turn.
    // A person who starts with work wins the race; never greet over their request.
    const firstMeeting = week && !week.state.firstChatAt && !week.state.firstGreetingDelivered;
    if (week && !woke.boundary && pending === 'fresh' && !firstMeeting && !boundary) {
      saveState({ woke: { boundary: null } });
      return false;
    }
    if (firstMeeting && !week.opened) return false;
    // Publication is the reply tool's job. A wake accepted by the engine can still abort.
    // After a stable idle interval, retire only the waiting indicator, never fake a reply.
    if (firstMeeting && !pending && woke.at !== undefined && at - Math.max(lastBusyAt ?? 0, woke.at) >= RECALL_DELAY_MS)
      saveState({ woke: { boundary: woke.boundary } });
    const meeting = firstMeeting || onboardingActive(readProfile(env));
    if (meeting && pending === 'recall') { pending = undefined; saveState({ woke: { boundary: woke.boundary ?? null } }); }
    const recallOwed = !meeting && (pending === 'fresh' || pending === 'recall' || (boundary && boundary.id !== woke.boundary && boundary.mode === 'fresh'));
    if (boundary && boundary.id !== woke.boundary) { pending = boundary.mode; before = boundary.before; }
    if (pending === 'fresh' || pending === 'compact') {
      const current = await active.command({ type: 'get_state' });
      const model = current?.model;
      // Pi's Agent substitutes unknown/unknown when findInitialModel has no authenticated provider.
      // Keep the seed pending and skip the rest of this tick until a real model is selected.
      if (!model?.provider || !model.id || model.provider === 'unknown' || current.companionModelError) return true;
      if (firstMeeting && settlementRow(env, { at })?.state.firstChatAt) return true;
      await notify(sessionId, wakeSeedText({ firstMeeting: firstMeeting ? week : undefined, mode: pending, now: at, before, model: `${model.provider}/${model.id}`,
        mood: readMood({ now: at, env }), heartbeatOff: !settings.heartbeat.enabled, defaultsDir, env }), 'wake');
      saveState({ woke: { boundary: boundary?.id ?? woke.boundary ?? null, ...(recallOwed ? { pending: 'recall', at } : firstMeeting ? { at } : {}) } });
      lastBusyAt = at;
      return true;
    }
    if (pending === 'recall' && at - Math.max(lastBusyAt ?? 0, woke.at ?? 0) >= RECALL_DELAY_MS) {
      await notify(sessionId, recallText(defaultsDir, env), 'recall');
      saveState({ woke: { boundary: woke.boundary ?? null } });
      return true;
    }
    return pending === 'recall';
  }

  async function ownTime(sessionId, at, settings, previous) {
    const { heartbeat, schedule } = settings;
    const count = previous?.since !== undefined && Number.isInteger(previous.tick) && localDate(previous.at) === localDate(at) ? previous.tick : 0;
    if (count >= OWN_TIME_DAILY_LIMIT) return;
    const lastUser = await lastUserAt(at);
    const since = lastUser ?? previous?.since ?? startedAt;
    if (at - since >= AWAY_MS) return; // Only the independently scheduled greetings remain.
    const rows = recentProactive(at, env);
    const pause = proactivePause(rows, at, lastUser, heartbeat.dailyCap);
    const lastVisit = Math.max(previous?.at ?? 0, rows.at(-1)?.at ?? 0);
    const anchor = Math.max(since, lastVisit);
    const slow = lastVisit >= since || Boolean(pause);
    const key = [anchor, slow, heartbeat.everyMinutes, heartbeat.jitterMinutes].join(':');
    if (planned?.key !== key) {
      planned = { key, at: nextBeatTime(anchor, heartbeat.everyMinutes, heartbeat.jitterMinutes, random, slow) };
    }
    if (at < planned.at || at < calendarUntil) return;
    if (schedule.sources.length) {
      calendarUntil = await busyUntil({ now: at, env, sources: schedule.sources });
      if (calendarUntil > at || inactive() || capabilityActive('call', { now: now(), env }) ||
        inQuietHours(now(), heartbeat.quietHours) || await lastUserAt(now()) !== lastUser) return;
    }
    const tick = count + 1;
    const location = locationLine(readUserLocation(settings.location.source, env), at);
    const note = [pause && '오늘은 내 책상에서 이어가. 건넬 이야기는 아침 쪽지에.', heartbeat.reflectNote].filter(Boolean).join('\n');
    await notify(sessionId, heartbeatText({ tick, at, action: 'own_time', location, note }), 'heartbeat');
    saveState({ heartbeat: { tick, at, since } });
  }

  /** Re-read the transcript tail only when the session file changes, not every three seconds. */
  async function lastUserAt(at) {
    const file = sessionFileOf?.file;
    if (file) {
      const stat = statSync(file, { throwIfNoEntry: false });
      const key = `${file}:${stat?.size}:${stat?.mtimeMs}`;
      if (journal?.key !== key) journal = { key, at: stat && await lastUserMessageAt(file) };
    }
    const valid = [file && journal?.at, companionActivityAt(env)].filter(time => Number.isFinite(time) && time <= at);
    return valid.length ? Math.max(...valid) : undefined;
  }

  /**
   * Whether Rubato should hand Segno its own prompt files to review. The page's request comes first
   * (the user pressed the button). Otherwise a default that moved is checked once per engine start.
   * Waking records `wokenFor` / `wokenHash` in `prompt/.base/updates.json` without advancing
   * `prompt/.base/<id>.md`, so pending updates remain visible until applied, declined, saved, or acknowledged.
   */
  async function personaReviewDue(sessionId, settings = readSettings(env)) {
    if (!usesProductTexts(env)) {
      clearPersonaReviewRequest(env);
      reviewChecked = true;
      return false;
    }
    const requested = readPersonaReviewRequest(env);
    if (requested !== undefined) {
      const pending = pendingDefaultChanges({ defaultsDir, env, includeWoken: true });
      await notify(sessionId, requestedReviewText(defaultsDir, pending, { env }), 'persona-review');
      markPieceUpdatesWoken(pending, { env });
      clearPersonaReviewRequest(env);
      reviewChecked = true;
      return true;
    }
    if (settings.prompts?.autoProposeUpdates === false) return false;
    if (reviewChecked) return false;
    const pending = pendingDefaultChanges({ defaultsDir, env });
    if (!pending.length) { reviewChecked = true; return false; }
    await notify(sessionId, changedDefaultsText(pending), 'persona-review');
    markPieceUpdatesWoken(pending, { env });
    reviewChecked = true;
    return true;
  }

  async function lineIconDue(sessionId) {
    if (!askLineIcon(env)) return false;
    await notify(sessionId, LINE_ICON_TEXT, 'line-icon');
    return true;
  }

  const run = () => ticking ??= tick().finally(() => { ticking = undefined; });
  const timer = setInterval(() => { void run(); }, pollMs);
  timer.unref?.();
  const ready = run();
  return {
    ready,
    /** Checks now instead of at the next poll (settings were just saved). */
    poke: run,
    get sessionId() { return attachedTo; },
    async close() {
      closed = true;
      clearInterval(timer);
      await ticking;
      await release();
    },
  };
}
