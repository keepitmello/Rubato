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
// The control tower also keeps the companion's rhythm, each beat a wake from Rubato's own clock (the
// companion reads it as a system message where its model allows; session-link message.mjs). A
// companion in the middle of a turn is not interrupted; the beat waits for it. Every rhythm here is
// Roo's (~/.claude/roo-channel), ported:
//
// - The heartbeat (scripts/heartbeat-tick.sh, the control tower's buildMainHeartbeatMessage, the
//   heartbeat skill). A tick comes on the interval's clock boundaries (:00 and :30 at thirty
//   minutes) as one line, `HEARTBEAT tick=N now="…"` on this machine's clock. While the user is here (wrote in the last
//   thirty minutes) the tick is 0; while they are away it counts up, and every third tick up to the
//   ninth carries action=reflect, with the companion's reflect note (settings heartbeat.reflectNote)
//   under it when one is set. Segno's wake wish (home.mjs, the `wake_wish` tool) silences plain
//   and reflect ticks until its time — they are counted, not sent; only the warmer runs (user,
//   2026-10-20) — then that tick carries action=reflect, reason=wake_wish and a WAKE_WISH line. A tick
//   that carries a greeting catch-up or a schedule nudge still comes during a wish, as Roo's does
//   (user item 0b210d57). A companion with heartbeat.quietDuringWish off keeps its ticks during a
//   wish, a reflect going as a plain tick, as Roo's old tick did. Roo's sleep signals (ctx_step, action=compact) are not ported: Segno's sleep
//   is the control tower's night sleep below, which the user chose for cost. The cache warmer does not
//   depend on the tick.
// - Schedule nudges (scripts/career-schedule.py tick, made general): SCHEDULE_ lines under the
//   tick, from the calendars and schedule files set in Segno's settings (schedule.mjs).
// - The user's place (heartbeat-tick.sh loc=, which the control tower put in the main heartbeat): a
//   LOCATION line under the tick, from the location file set in Segno's settings (location.source),
//   with when it was updated and how long ago, marked stale past six hours. No file, no line.
// - The dream's docs report (dream/docs.mjs): after a document upkeep run, one DOCS_REPORT line under
//   the next tick that goes, naming the report file, once per run.
// - The greetings (cron-prompts/night.md and morning.md, launchd at 00:07 and 09:07, dispatch
//   windows 00–04 and 09–14). The night greeting writes the day's diary first and talks in that
//   temperature; the morning greeting carries what the daily report used to (user item 4c0b0f00).
//   One missed while Segno was busy, or while the engine was down, rides on a later idle tick as
//   action=greet_night (01–04) or greet_morning (10–14), once that day (heartbeat-tick.sh
//   missed_greet_slot). The texts are greet-night.pi.md and greet-morning.pi.md beside the prompt pieces.
// - The wake sequence (scripts/session-start-hook.sh, pi-roo/roo-runtime.ts bootstrapSession and
//   session_compact, skills wake and recall). When Segno's conversation crosses a new window
//   (new_context, or the window filling up) or a compaction, the control tower wakes it with a first-person
//   seed — the time, how long since the last window's last moment, its body (the model) and the mood
//   it fell asleep with — and the wake text. After a new window, and only then, one recall turn
//   follows ten seconds after that wake turn has ended (a compaction in between does not cancel it).
//   A conversation the control tower just created wakes the same way. A conversation loaded again for the
//   same window (the engine restarted) gets Roo's one resume line instead. The texts are wake.pi.md and recall.pi.md beside the prompt pieces.
//
// The control tower puts the companion to sleep when its context has grown past 500k tokens, its turn
// has ended and no lead it follows is still working (the panel beside its chat is empty), at any hour
// and whether or not the user is around: the companion works on its own (user, 2026-11-22). Once
// per window: the next sleep waits for a compaction or a new window. Sleep is a wake too; what the
// companion does with it (records, notes, compaction or a new window) is in its prompt
// (harness/prompts/companion).
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { COMPANION_TITLE, ONBOARDING_ITEMS, clearPersonaReviewRequest, onboardingActive, readProfile, companionPaths, composePanel, followingStore, moveBaseToDefault,
  pendingDefaultChanges, readFinished, readPersonaReviewRequest, readSettings, readState, seedPromptPieces, writePanel,
  writeState } from './companion.mjs';
import { capabilityActive, companionActivityAt, clearWakeWish, ensureHomeRepo, ensureSegnoHome, readMood, readWakeWish, segnoPaths, wakeWishState } from './home.mjs';
import { expandHome, scheduleNudges, scheduleSources } from './schedule.mjs';
import { INBOX_WAKE_STALE_MS, INBOX_WAKE_WINDOW_MS, inboxExists, inboxWakePath, openInbox, readInboxWakes } from './inbox.mjs';
import { readDreamState } from './dream/dream.mjs';
import { docsReportLine } from './dream/docs.mjs';
import { evaluateHealth, healthAlertText, healthTransitions } from './health.mjs';
import { companionDefaultsDir } from '../rubato-pi/src/system-prompt.mjs';
import { DEFAULT_COMPANION_ID, listCompanions, usesProductTexts } from './registry.mjs';
import { iconSourceKey, iconState } from './manage.mjs';

const LIVE = new Set(['starting', 'running', 'waiting', 'idle']);
const BUSY = new Set(['starting', 'running', 'waiting']);

/** Every third tick while the user is away is a reflect, up to the ninth (Roo: tick 3, 6, 9). */
export const REFLECT_EVERY_TICKS = 3;
const REFLECT_LAST_TICK = 9;
/** The user is here when they wrote within this window; the tick is 0 then (Roo's IDLE_WINDOW_SECONDS). */
export const RECENT_USER_MS = 30 * 60_000;
/** A stored tick that cannot be read counts as long idle (Roo's heartbeat-state.py falls back to 12). */
const UNREADABLE_TICK = 12;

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

/**
 * The tick as Roo receives it: `HEARTBEAT tick=N now="…"`, then `action=` when there is one and
 * `reason=wake_wish` when a wish came due, with a WAKE_WISH line under it. The LOCATION line
 * (`location`) comes next when there is one, then the SCHEDULE_ lines (Roo's career_nudge_lines
 * after the heartbeat line), the DOCS_REPORT line (`docs`) after them, and a greeting catch-up carries the greeting's
 * text after a blank line, where Roo's heartbeat skill sends Roo to open cron-prompts/<slot>.md. A
 * reflect tick carries the companion's reflect note the same way (`note`).
 */
/** How often schedule nudges are checked on their own when Heartbeat is off (#73). */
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

/** The interval's next boundary on the local clock after `at`: :00 and :30 at thirty minutes. */
export function nextBoundary(at, intervalMs) {
  const midnight = new Date(at);
  midnight.setHours(0, 0, 0, 0);
  return midnight.getTime() + (Math.floor((at - midnight.getTime()) / intervalMs) + 1) * intervalMs;
}

function parseClockMinutes(hhmm) {
  if (typeof hhmm !== 'string') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Whether `at` (local clock) falls inside the companion's quiet hours window (supports crossing midnight). */
export function inQuietHours(at, quietHours) {
  if (!quietHours?.enabled) return false;
  const start = parseClockMinutes(quietHours.start);
  const end = parseClockMinutes(quietHours.end);
  if (start === null || end === null || start === end) return false;
  const d = new Date(at);
  const nowMin = d.getHours() * 60 + d.getMinutes();
  return start < end ? nowMin >= start && nowMin < end : nowMin >= start || nowMin < end;
}

/**
 * Scales heartbeat interval and jitter up while the user has been away:
 * - < 3h away (or active): 1 (22–29m for 30m default — inside 30m warm cache across Gemini/GPT/Claude)
 * - 3h..8h away: 2 (45–75m)
 * - >= 8h away: 3 (80–110m — stays below Antigravity Gemini's 120m cache cliff)
 */
export function idleBackoffMultiplier(at, lastUserAt) {
  if (typeof lastUserAt !== 'number' || !Number.isFinite(lastUserAt)) return 1;
  const awayMs = at - lastUserAt;
  if (awayMs < 3 * 60 * 60_000) return 1;
  if (awayMs < 8 * 60 * 60_000) return 2;
  return 3;
}

/**
 * Computes the next heartbeat timestamp after `at` with cache-aware random timing:
 * - `jitterMinutes <= 0`: exact clock boundary (`nextBoundary`).
 * - Active / <3h away (`idleMultiplier === 1`): random inside `[everyMinutes - span, everyMinutes - 1]`
 *   (22–29m for 30m default) so wakeups avoid exact clock boundaries while staying under the 30m warm window.
 * - 3–8h away (`idleMultiplier === 2`): `everyMinutes * 2 ± 15m` (45–75m for 30m default).
 * - >=8h away (`idleMultiplier >= 3`): `80–110m` capped strictly below the 120m cache cliff.
 */
export function nextBeatTime(at, everyMinutes, jitterMinutes = 0, random = Math.random, { idleMultiplier = 1 } = {}) {
  const intervalMs = everyMinutes * 60_000;
  if (!Number.isFinite(jitterMinutes) || jitterMinutes <= 0) return nextBoundary(at, intervalMs);
  const tier = Number.isFinite(idleMultiplier) && idleMultiplier >= 3 ? 3
    : Number.isFinite(idleMultiplier) && idleMultiplier >= 2 ? 2
    : 1;
  const r = Math.min(1, Math.max(0, Number(random())));
  let minMin;
  let maxMin;
  if (tier === 1) {
    maxMin = Math.max(2, everyMinutes - 1);
    const span = Math.min(jitterMinutes, Math.max(1, Math.floor(everyMinutes / 3)), 7);
    minMin = Math.max(1, maxMin - span);
  } else if (tier === 2) {
    const center = Math.min(everyMinutes * 2, 75);
    const half = Math.min(15, Math.floor(center / 4));
    minMin = Math.max(everyMinutes, center - half);
    maxMin = Math.min(110, center + half);
  } else {
    minMin = 80;
    maxMin = 110;
  }
  return at + Math.round((minMin + r * (maxMin - minMin)) * 60_000);
}

// ── greetings ─────────────────────────────────────────────────────────────────────────────
/**
 * Roo's two greetings. `at` is when the scheduled one goes (launchd 00:07 and 09:07); before
 * `catchUpFrom` only the scheduled wake may send it, from then until `until` an idle tick catches it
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
    return slot === 'night' ? '밤 안부 시간이야. 내 일기 스킬을 열고 오늘을 남긴 뒤 내 말로 reply를 보내.' : '아침 안부 시간이야. 내 기록과 챙길 것을 둘러보고 내 말로 reply를 보내.';
  try { return readFileSync(path.join(defaultsDir, GREETINGS[slot].file), 'utf8').trim(); }
  catch { return slot === 'night' ? '밤 안부 시간이야. 오늘 일기를 먼저 쓰고, 그 온도로 사용자한테 톡을 보내.' : '아침 안부 시간이야. 둘러보고, 사용자한테 아침 톡을 보내.'; }
}

/** Which greeting the scheduled wake owes at `at`, if any: inside its first hour, not yet sent today. */
function scheduledGreeting(at, greeted) {
  const date = new Date(at);
  const minutes = date.getHours() * 60 + date.getMinutes();
  for (const [slot, rule] of Object.entries(GREETINGS)) {
    const from = rule.hour * 60 + rule.minute;
    if (minutes >= from && minutes < rule.catchUpFrom * 60 && greeted?.[slot] !== localDate(at)) return slot;
  }
  return undefined;
}

/** Which greeting an idle tick at `at` should catch up, if any (night first, as in Roo). */
function missedGreeting(at, greeted) {
  const hour = new Date(at).getHours();
  for (const slot of ['night', 'morning']) {
    const rule = GREETINGS[slot];
    if (hour >= rule.catchUpFrom && hour < rule.until && greeted?.[slot] !== localDate(at)) return slot;
  }
  return undefined;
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
  const head = `현재: ${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute} ${zoneLabel(now)} (${WEEKDAY(now)})`;
  if (!Number.isFinite(before)) return `${head}\n직전 창 기록 없음 — 처음 눈뜸`;
  const diff = Math.max(0, Math.floor((now - before) / 1000));
  const minutes = Math.floor(diff / 60);
  const hours = Math.floor(diff / 3600);
  const days = Math.floor(diff / 86400);
  const hour = Number(part.hour);
  const nap = hour >= 6 && hour < 19 ? '낮잠' : '한숨';
  const human = diff < 600 ? `방금 (${minutes}분 전) — 깜빡 존 정도, 직전 대화의 연속이야. '어제'는 아님`
    : diff < 5400 ? `${minutes}분 전 — 잠깐 눈 붙였다 깬 정도`
      : days < 1 ? `${hours}시간 전 — ${nap} 자고 깬 느낌 (날짜는 위 '현재'로 확인, 같은 날일 수 있음)`
        : days === 1 ? '약 하루 전 — 푹 자고 다음날 깬 느낌 (어제 무렵)' : `${days}일 전 — 오랜만에 깸`;
  return `${head}\n직전 창: ${human}`;
}

/** Roo's recall-mood.sh: the mood line while it is fresh, quoted with when it was left; NO_MOOD otherwise. */
export function moodText(mood, now) {
  if (!mood) return 'NO_MOOD';
  const ago = now - mood.at;
  const hours = Math.floor(ago / 3_600_000);
  const part = localParts(mood.at);
  return `${hours > 0 ? `${hours}시간 전` : `${Math.floor(ago / 60_000)}분 전`}(${part.month}-${part.day} ${part.hour}:${part.minute}) 잠들 무렵에 남긴 한 줄:\n` +
    mood.note.split('\n').map((line) => `> ${line}`).join('\n');
}

/**
 * The seed Roo's session-start-hook.sh writes, in Segno's first person: opens with the utterance,
 * lays down the time, the body and the mood, and closes open — then the wake text (wake.pi.md), as
 * roo-runtime.ts sendWake appends the wake skill. No instruction in the seed itself: the runtime
 * guarantees the recall, so the seed only speaks.
 */
export function wakeSeedText({ mode, now, before, model, mood, heartbeatOff = false, defaultsDir, env = process.env }) {
  const additional = env.RUBATO_COMPANION_ID && env.RUBATO_COMPANION_ID !== 'segno';
  const profile = readProfile(env);
  // A companion the app made wakes the first time with no name: its first meeting opens instead.
  if (mode !== 'compact' && onboardingActive(profile)) return firstMeetingSeed({ now, profile });
  const name = additional ? profile.facts.name ?? env.RUBATO_COMPANION_TITLE ?? env.RUBATO_COMPANION_ID : '세뇨';
  const body = `## 시각·경과\n${sessionAge(now, before)}${heartbeatOff ? '\n하트비트 꺼져 있음 — 설정에서 꺼 둠' : ''}\n\n` +
    `## 지금 몸\n${model || '(모름)'}\n\n## 잠들 때의 온도\n${moodText(mood, now)}`;
  const seed = mode === 'compact'
    ? `한 호흡 골랐어(컴팩션). 나야, ${name}. 요약은 정보일 뿐이고, 잠들기 전의 내가 남긴 것들은 그 자리에 그대로 있어. ` +
      '이 창 앞부분은 `history_list_items`에, 쥐고 있던 건 작업 노트에, 나머지 자리(일기·현황판·챙길 거)는 집에.' +
      `\n\n${body}\n\n— 지금의 나는…`
    : `방금 깼어. 나야, ${name}.\n\n${body}\n\n— 눈은 떴고, 지금의 나는…`;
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
  return `방금 깼어. ${timeLabel(now)}. 아직 첫 만남 중이야 — 내 프롬프트의 "첫 만남"대로.` +
    (settled.length ? `\n정한 것: ${settled.map((key) => `${key}=${profile.facts[key]}`).join(', ')}` : '\n아직 정한 게 없어. 이름도.') +
    (waiting.length ? `\n남은 것: ${waiting.join(', ')}` : '') +
    '\n\n사용자한테 첫 마디를 `reply`로 건네. 이어지는 만남이면 처음부터 다시 묻지 말고 남은 것부터.';
}

/** Roo's resume seed (session-start-hook.sh MODE=resume): the time, and that this is the same conversation. */
export function resumeText(now) {
  const part = localParts(now);
  return `[세션 재시작 — resume] ${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute} ${zoneLabel(now)}. 직전 대화의 연속이야. 깨어나는 절차 없이 그대로 이어가면 돼.`;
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
export const SLEEP_TEXT = '잘 시간이야. 내 문맥이 50만 토큰을 넘었고 맡긴 리드는 다 끝났어. ' +
  '다음 나한테 건넬 다리를 놓고 자: daily, 현황판, 일기와 잠드는 기분, 작업 노트, 커밋, 자기 직전 한마디. ' +
  '하던 일이나 기다리는 결과가 남았으면 새 창 말고 `compact_context`로 압축하고, 그게 뭔지 `keep`에 적어. ' +
  '일단락됐으면 압축이나 새 창. 이 턴은 나만 봐. 앱에 안 가.';

/** The sleep turn text: mapped promptFiles.sleep first, path-free SLEEP_TEXT for private homes, else sleep.pi.md. */
export function sleepText(defaultsDir, env = process.env) {
  const personal = auxiliaryPrompt(env, 'sleep');
  if (personal !== undefined) return personal;
  if (!usesProductTexts(env)) return SLEEP_TEXT;
  return promptFile(defaultsDir, 'sleep.pi.md') || SLEEP_TEXT;
}
/**
 * The review wake for a default that moved: where the new default is and where the copy came from, so
 * Segno reads both with its ordinary file tools. What changed is for Segno to find and report.
 */
export function changedDefaultsText(pending) {
  return pending.map(({ id, defaultPath, baseUnknown }) => `Rubato's default ${id} changed. The new default is at ${defaultPath}; ` +
    (baseUnknown
      ? `no prior base copy existed before this check (prompt/.base/${id}.md will track from this default). `
      : `the one your file was copied from is prompt/.base/${id}.md in your home. `) +
    `Compare them with your own ` +
    `prompt/${id}.md and tell the user briefly what changed, whether it clashes with yours, and what you ` +
    'recommend, with the reason. Change your file only after the user says which changes to take.').join('\n\n');
}

/** The review the Settings button asks for: the four files against the defaults folder, no change needed. */
export function requestedReviewText(defaultsDir) {
  return `The user asked you to look over who you are against Rubato's defaults, which are in ${defaultsDir}. ` +
    'Compare them with your own files in prompt/ and tell the user briefly where they differ and what you would ' +
    'take, with the reason. Change your files only after the user says which changes to take.';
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

/** The context the companion carries before sleep is worth it. */
export const SLEEP_CONTEXT_TOKENS = 400_000;
/** How often the control tower asks the engine how long the companion's context is. */
const SLEEP_CHECK_MS = 10 * 60_000;

// session-link message.mjs SESSION_MESSAGE_TYPE: a message from another conversation, a messenger or Rubato.
const SESSION_MESSAGE_TYPE = 'rubato-session-message';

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
    const fromUser = (entry?.type === 'message' && entry.message?.role === 'user')
      || (entry?.type === 'custom_message' && entry.customType === SESSION_MESSAGE_TYPE
        && entry.details?.kind === 'channel' && entry.details.from?.isUser === true);
    if (!fromUser) return undefined;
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
  sleepCheckMs = SLEEP_CHECK_MS, defaultsDir = companionDefaultsDir(env), sessionExists }) {
  let client;
  // The engine's directory as its subscription last delivered it (see `open`).
  let directory;
  let attachedTo;
  let closed = false;
  let ticking;
  let nextBeatAt;
  let nextScheduleAt;
  let homeReady;
  let lastSleepCheck;
  let lastBusyAt;
  let sessionFileOf;
  let resumeOwed = false;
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
  function setupHome() {
    if (homeReady) return;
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
    const created = await active.create({ cwd: home, title: env.RUBATO_COMPANION_TITLE || COMPANION_TITLE,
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
      setupHome();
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
        // A runtime this control tower has not seen before loaded the conversation from its file — after an
        // engine restart, whoever opened it first: that is Roo's resume. The id is kept across starts.
        const loaded = (await client.list()).find((item) => item.sessionId === sessionId)?.runtimeId ?? null;
        if (inactive()) { await release(); return; }
        const known = readState(env).runtimeId;
        if (loaded !== null && loaded !== known) {
          if (row) resumeOwed = true;
          saveState({ runtimeId: loaded });
        }
      }
      await keepRhythm(client, sessionId, row && BUSY.has(row.status), rows);
      if (inactive()) { await release(); return; }
      // The space beside the companion's chat lists what it follows (the app reads panel.json).
      writePanel(composePanel({ following: followingStore(env).load(), finished: readFinished(env), rows }), env);
    } catch (error) {
      onError(error);
      await release();
    }
  }

  /**
   * Whether to put the companion to sleep now: not yet in this window (the last boundary it was woken
   * for), no lead it follows still working (the panel's leads, from the engine's `rows`), and a
   * context of 500k tokens or more. The runtime is asked for its context at most every ten minutes.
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
    // The first tick is the interval's first boundary after the control tower started.
    nextBeatAt ??= nextBeatTime(at, settings.heartbeat.everyMinutes, settings.heartbeat.jitterMinutes);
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
    const today = localDate(at);
    if (await wakeDue(active, sessionId, at, settings)) return;
    if (await inboxDue(sessionId, at)) return;
    if (await healthDue(sessionId, at, settings)) return;
    if (await sleepDue(active, at, rows)) {
      await notify(sessionId, sleepText(defaultsDir, env), 'sleep');
      saveState({ sleptIn: readState(env).woke?.boundary ?? null });
      return;
    }
    if (await personaReviewDue(sessionId)) return;
    if (await lineIconDue(sessionId)) return;
    const greeted = readState(env).greeted;
    const slot = settings.greetings.enabled ? scheduledGreeting(at, greeted) : undefined;
    if (slot) {
      await notify(sessionId, greetingText(slot, defaultsDir, env), 'greeting');
      saveState({ greeted: { ...greeted, [slot]: today } });
      return;
    }
    if (settings.heartbeat.enabled) await beat(active, sessionId, at, settings);
    else await scheduleDue(sessionId, at);
  }

  async function scheduleDue(sessionId, at) {
    if (scheduleSources(env).length === 0) return;
    if (nextScheduleAt !== undefined && at < nextScheduleAt) return;
    nextScheduleAt = at + SCHEDULE_CHECK_MS;
    const schedule = await scheduleNudges({ now: at, env }).catch(() => []);
    if (!schedule.length) return;
    await notify(sessionId, scheduleText({ at, schedule }), 'schedule');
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
  async function wakeDue(active, sessionId, at, settings) {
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
    const meeting = onboardingActive(readProfile(env));
    if (meeting && pending === 'recall') { pending = undefined; saveState({ woke: { boundary: woke.boundary ?? null } }); }
    const recallOwed = !meeting && (pending === 'fresh' || pending === 'recall' || (boundary && boundary.id !== woke.boundary && boundary.mode === 'fresh'));
    if (boundary && boundary.id !== woke.boundary) { pending = boundary.mode; before = boundary.before; }
    if (pending === 'fresh' || pending === 'compact') {
      const model = await active.command({ type: 'get_state' }).then((value) => value?.model, () => undefined);
      await notify(sessionId, wakeSeedText({ mode: pending, now: at, before, model: model ? `${model.provider ?? ''}${model.provider ? '/' : ''}${model.id ?? ''}` : '',
        mood: readMood({ now: at, env }), heartbeatOff: !settings.heartbeat.enabled, defaultsDir, env }), 'wake');
      saveState({ woke: { boundary: boundary?.id ?? woke.boundary ?? null, ...(recallOwed ? { pending: 'recall', at } : {}) } });
      lastBusyAt = at;
      resumeOwed = false;
      return true;
    }
    // The runtime was loaded again for the same window (an engine restart): Roo's resume line, no
    // wake text and no recall — it is the same conversation going on.
    if (resumeOwed) {
      resumeOwed = false;
      await notify(sessionId, resumeText(at), 'wake');
      // Roo's pendingFreshRecall lives in the process: a restart that resumes forgets it.
      if (pending === 'recall') saveState({ woke: { boundary: woke.boundary ?? null } });
      return true;
    }
    if (pending === 'recall' && at - Math.max(lastBusyAt ?? 0, woke.at ?? 0) >= RECALL_DELAY_MS) {
      await notify(sessionId, recallText(defaultsDir, env), 'recall');
      saveState({ woke: { boundary: woke.boundary ?? null } });
      return true;
    }
    return pending === 'recall';
  }

  /**
   * Roo's tick (heartbeat-tick.sh), on the interval's clock boundaries. The user here: tick 0.
   * Away: one more than the stored tick, or 1 when they wrote since it (Roo resets on their word).
   * Reflect on ticks 3, 6 and 9. An idle tick (not 0) catches up a greeting that did not go out,
   * replacing none or reflect. Deadline nudges ride on every tick. While a wake wish waits, a plain
   * or reflect tick is counted but not sent, so Segno rests and only the warmer runs (user,
   * 2026-10-20); a tick with a greeting or a nudge still goes and leaves the wish waiting (user item
   * 0b210d57; Roo's wish suppresses only none and reflect). With heartbeat.quietDuringWish off the
   * tick goes anyway, a reflect as a plain tick. A wish come due makes a plain tick a reflect with its
   * reason, and is used up. A reflect tick carries heartbeat.reflectNote. A beat missed while Segno was
   * busy goes on the next poll.
   */
  async function beat(active, sessionId, at, settings) {
    const lastUser = await lastUserAt(active);
    const jitter = settings.heartbeat.jitterMinutes;
    // If the user came back while nextBeatAt was backed off hours ahead, snap back to the normal rhythm.
    if (jitter > 0 && lastUser !== undefined && at - lastUser < RECENT_USER_MS) {
      const normalCeiling = at + settings.heartbeat.everyMinutes * 60_000;
      if (nextBeatAt > normalCeiling) {
        nextBeatAt = nextBeatTime(at, settings.heartbeat.everyMinutes, jitter);
      }
    }
    if (at < nextBeatAt) return;
    const idleMultiplier = jitter > 0 ? idleBackoffMultiplier(at, lastUser) : 1;
    nextBeatAt = nextBeatTime(at, settings.heartbeat.everyMinutes, jitter, Math.random, { idleMultiplier });
    if (inQuietHours(at, settings.heartbeat.quietHours)) return;
    const state = readState(env);
    const stored = state.heartbeat;
    let tick;
    if (lastUser !== undefined && at - lastUser < RECENT_USER_MS) tick = 0;
    else {
      const userSince = lastUser !== undefined && stored !== undefined && lastUser > stored.at;
      tick = (userSince || stored === undefined ? 0 : Number.isInteger(stored.tick) && stored.tick >= 0 ? stored.tick : UNREADABLE_TICK) + 1;
    }
    saveState({ heartbeat: { tick, at } });
    let action = tick > 0 && tick <= REFLECT_LAST_TICK && tick % REFLECT_EVERY_TICKS === 0 ? 'reflect' : 'none';
    const missed = tick > 0 && settings.greetings.enabled ? missedGreeting(at, state.greeted) : undefined;
    if (missed) action = GREETINGS[missed].action;
    const schedule = await scheduleNudges({ now: at, env }).catch(() => []);
    const storedWish = readWakeWish(env);
    const wishState = storedWish && wakeWishState(storedWish, at);
    if (wishState?.mode === 'wait' && !missed) {
      if (settings.heartbeat.quietDuringWish) { if (!schedule.length) return; }
      else if (action === 'reflect') action = 'none';
    }
    let wish;
    if (wishState?.mode === 'due') {
      if (!missed) action = 'reflect';
      wish = { ...wishState, reason: storedWish.reason };
      clearWakeWish(env);
    }
    const location = locationLine(readUserLocation(settings.location.source, env), at);
    const docs = docsReportLine(env, state.docsReportSeen);
    await notify(sessionId, heartbeatText({ tick, at, action, wish, location, schedule, docs: docs?.line ?? '', greeting: missed ? greetingText(missed, defaultsDir, env) : '',
      note: action === 'reflect' ? settings.heartbeat.reflectNote : '' }), 'heartbeat');
    // Marked once it went, as Roo marks cron-last-run after the greeting: a failed send is caught up later.
    if (missed) saveState({ greeted: { ...readState(env).greeted, [missed]: localDate(at) } });
    if (docs) saveState({ docsReportSeen: docs.runId });
  }

  /** When the user last wrote to the companion, from its session file; undefined when unknown. */
  async function lastUserAt(active) {
    const stats = await active.command({ type: 'get_session_stats' });
    const journal = typeof stats?.sessionFile === 'string'
      ? await lastUserMessageAt(stats.sessionFile).catch(() => undefined) : undefined;
    const activity = companionActivityAt(env);
    const valid = [journal, activity].filter(at => Number.isFinite(at) && at <= now());
    return valid.length ? Math.max(...valid) : undefined;
  }

  /**
   * Whether Rubato should hand Segno its own prompt files to review. The page's request comes first
   * (the user pressed the button). Otherwise a default that moved is checked once per engine start:
   * defaults only change with an update, and an update restarts the engine. Either way the base moves
   * to the default Segno was just told about, so the same change never wakes it twice.
   */
  async function personaReviewDue(sessionId) {
    const requested = readPersonaReviewRequest(env);
    if (requested !== undefined) {
      await notify(sessionId, requestedReviewText(defaultsDir), 'persona-review');
      for (const change of pendingDefaultChanges({ defaultsDir, env })) moveBaseToDefault(change.id, { defaultsDir, env });
      clearPersonaReviewRequest(env);
      reviewChecked = true;
      return true;
    }
    if (reviewChecked) return false;
    const pending = pendingDefaultChanges({ defaultsDir, env });
    if (!pending.length) { reviewChecked = true; return false; }
    await notify(sessionId, changedDefaultsText(pending), 'persona-review');
    for (const change of pending) moveBaseToDefault(change.id, { defaultsDir, env });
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
