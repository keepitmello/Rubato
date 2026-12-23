import { rubatoVoiceDisplay } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { CompanionTimeline, CompanionTimelineDay, CompanionTimelineMatch } from "@t3tools/shared/rubatoCompanionTimeline";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { plainSearchText, searchableThreadCondition } from "./orchestration-v2/messageSearchIndex.ts";
import type { RoomEvent, TimelineBubble } from "./RubatoCompanionEvents.ts";

type Sql = SqlClient.SqlClient;
export const WINDOW_SECONDS = 3_600;

// Index only registered rooms, never the contents of the bubbles. The SQLite projection is the
// common point of live/reattached Native and AGY rooms. An older insert (reconnect) dirties its
// own day. A rewind moves messages onto rolled-back runs; it need not delete a single message.
export function installTimeline(sql: Sql) {
  return sql.withTransaction(Effect.gen(function* () {
    yield* sql`CREATE TABLE IF NOT EXISTS rubato_companion_rooms (
      thread_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, companion_id TEXT NOT NULL
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS rubato_companion_ticks (
      thread_id TEXT NOT NULL, entry_id TEXT NOT NULL, day_key TEXT NOT NULL, created_at TEXT NOT NULL,
      role TEXT NOT NULL, run_id TEXT, voice INTEGER NOT NULL, PRIMARY KEY(thread_id, entry_id)
    ) WITHOUT ROWID`;
    yield* sql`CREATE INDEX IF NOT EXISTS rubato_companion_days
      ON rubato_companion_ticks(thread_id, day_key, created_at, entry_id)`;
    yield* sql`CREATE INDEX IF NOT EXISTS rubato_companion_runs ON rubato_companion_ticks(run_id)`;
    yield* sql`CREATE TABLE IF NOT EXISTS rubato_companion_progress (
      thread_id TEXT NOT NULL, day_key TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, due INTEGER, next_due INTEGER,
      processed INTEGER NOT NULL DEFAULT 0, fingerprint TEXT, retry INTEGER NOT NULL DEFAULT 0,
      rebuild INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(thread_id, day_key)
    ) WITHOUT ROWID`;
    yield* sql`CREATE INDEX IF NOT EXISTS rubato_companion_work ON rubato_companion_progress(due) WHERE due IS NOT NULL`;
    yield* sql`CREATE TABLE IF NOT EXISTS rubato_companion_events (
      thread_id TEXT NOT NULL, day_key TEXT NOT NULL, event_id TEXT NOT NULL, kind TEXT NOT NULL,
      title TEXT NOT NULL, summary TEXT NOT NULL, start_entry_id TEXT NOT NULL, end_entry_id TEXT NOT NULL,
      started_at TEXT NOT NULL, updated_at TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY(thread_id, day_key, event_id)
    ) WITHOUT ROWID`;
    if (!(yield* sql`SELECT 1 FROM pragma_table_info('rubato_companion_progress') WHERE name='next_due'`).length) {
      yield* sql`ALTER TABLE rubato_companion_progress ADD COLUMN next_due INTEGER`;
      // Older workers advanced past failed windows; replay those days on retry.
      yield* sql`UPDATE rubato_companion_progress SET rebuild=1 WHERE retry=1`;
      yield* sql`DELETE FROM rubato_companion_events WHERE source='fallback'`;
      // Existing installs must pick up the fixed-window triggers too.
      for (const name of ["tick_INSERT", "tick_UPDATE", "tick_DELETE", "rollback_INSERT", "rollback_UPDATE"]) {
        yield* sql.unsafe(`DROP TRIGGER IF EXISTS rubato_companion_${name}`);
      }
    }
    yield* sql`CREATE VIEW IF NOT EXISTS rubato_companion_bubbles AS
      SELECT m.thread_id, m.message_id AS entry_id, date(m.created_at, 'localtime') AS day_key,
        m.created_at, m.role, m.run_id,
        CASE WHEN m.role = 'user' AND substr(json_extract(m.payload_json, '$.text'),1,8) = '[voice] ' THEN 1 ELSE 0 END AS voice
      FROM orchestration_v2_projection_messages m
      LEFT JOIN orchestration_v2_projection_runs r ON m.run_id = r.run_id
      WHERE (m.role='assistant' OR (m.role='user' AND coalesce(json_extract(m.payload_json,'$.createdBy'),'user')='user'))
        AND m.streaming = 0 AND r.status IS NOT 'rolled_back'
        AND date(m.created_at, 'localtime') IS NOT NULL
        AND (trim(json_extract(m.payload_json, '$.text')) <> '' OR json_array_length(m.payload_json, '$.attachments') > 0)`;

    // Keep triggers metadata-only. A single durable job per day coalesces repeated echoes and
    // survives an app restart. An append during classification starts the next fixed window.
    // A fingerprint at cursor zero without retry means the first window expired below
    // the seven-bubble threshold. Don't make the seventh bubble wait a second hour.
    const dirty = (rows: string) => `
      INSERT INTO rubato_companion_progress(thread_id,day_key,due)
      SELECT thread_id,day_key,unixepoch()+${WINDOW_SECONDS} FROM rubato_companion_ticks WHERE ${rows}
      ON CONFLICT(thread_id,day_key) DO UPDATE SET
        due=CASE WHEN processed=0 AND fingerprint IS NOT NULL AND retry=0 AND rebuild=0
          THEN unixepoch() ELSE COALESCE(rubato_companion_progress.due, excluded.due) END,
        next_due=CASE WHEN due<=unixepoch() THEN COALESCE(next_due, excluded.due) END;`;
    const invalidate = (rows: string) => `
      DELETE FROM rubato_companion_events WHERE (thread_id,day_key) IN
        (SELECT thread_id,day_key FROM rubato_companion_ticks WHERE ${rows});
      ${dirty(rows)}
      UPDATE rubato_companion_progress SET rebuild=1,revision=revision+1 WHERE (thread_id,day_key) IN
        (SELECT thread_id,day_key FROM rubato_companion_ticks WHERE ${rows});
      DELETE FROM rubato_companion_ticks WHERE ${rows};`;
    for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
      const ref = operation === "DELETE" ? "OLD" : "NEW";
      yield* sql.unsafe(`CREATE TRIGGER IF NOT EXISTS rubato_companion_tick_${operation}
        AFTER ${operation} ON orchestration_v2_projection_messages
        WHEN EXISTS (SELECT 1 FROM rubato_companion_rooms WHERE thread_id=${ref}.thread_id)
        ${operation === "UPDATE" ? `AND (OLD.streaming=0 OR NEW.streaming=0)
          AND (OLD.streaming <> NEW.streaming OR OLD.run_id IS NOT NEW.run_id OR OLD.created_at <> NEW.created_at
            OR OLD.role <> NEW.role OR json_extract(OLD.payload_json,'$.text','$.attachments','$.createdBy')
              IS NOT json_extract(NEW.payload_json,'$.text','$.attachments','$.createdBy'))` : ""}
        BEGIN
          ${operation !== "INSERT" ? invalidate("thread_id=OLD.thread_id AND entry_id=OLD.message_id") : ""}
          ${operation !== "DELETE" ? `INSERT INTO rubato_companion_ticks
            SELECT * FROM rubato_companion_bubbles WHERE entry_id=NEW.message_id;
            ${dirty("thread_id=NEW.thread_id AND entry_id=NEW.message_id")}` : ""}
        END`);
    }
    for (const operation of ["INSERT", "UPDATE"]) {
      yield* sql.unsafe(`CREATE TRIGGER IF NOT EXISTS rubato_companion_rollback_${operation}
        AFTER ${operation} ON orchestration_v2_projection_runs
        WHEN NEW.status='rolled_back' AND EXISTS (SELECT 1 FROM rubato_companion_rooms WHERE thread_id=NEW.thread_id)
        BEGIN ${invalidate("run_id=NEW.run_id")} END`);
    }
    yield* sql`CREATE TRIGGER IF NOT EXISTS rubato_companion_delete
      AFTER UPDATE OF deleted_at ON orchestration_v2_projection_threads
      WHEN NEW.deleted_at IS NOT NULL AND EXISTS (SELECT 1 FROM rubato_companion_rooms WHERE thread_id=NEW.thread_id)
      BEGIN
        DELETE FROM rubato_companion_rooms WHERE thread_id=NEW.thread_id;
        DELETE FROM rubato_companion_progress WHERE thread_id=NEW.thread_id;
        DELETE FROM rubato_companion_events WHERE thread_id=NEW.thread_id;
        DELETE FROM rubato_companion_ticks WHERE thread_id=NEW.thread_id;
      END`;
  }));
}

/** Called once after inventory identifies the session as a companion, not for each message. */
export const registerRoom = Effect.fn("CompanionTimeline.register")(function* (
  sql: Sql, threadId: string, sessionId: string, companionId: string,
) {
  yield* sql.withTransaction(Effect.gen(function* () {
    const added = yield* sql`INSERT INTO rubato_companion_rooms VALUES (${threadId},${sessionId},${companionId})
      ON CONFLICT(thread_id) DO NOTHING RETURNING thread_id`;
    if (added.length === 0) return;
    yield* sql`INSERT INTO rubato_companion_ticks SELECT * FROM rubato_companion_bubbles WHERE thread_id=${threadId}`;
    yield* sql`INSERT INTO rubato_companion_progress(thread_id,day_key,due)
      SELECT thread_id,day_key,unixepoch()+${WINDOW_SECONDS} FROM rubato_companion_ticks
      WHERE thread_id=${threadId} ORDER BY day_key DESC LIMIT 1`;
  }));
});

export interface CallWindow { readonly from: string; readonly to: string }
export interface TimelineRoom {
  readonly threadId: string;
  readonly windows: readonly CallWindow[];
}

const roomTicks = (sql: Sql, room: TimelineRoom) => sql`
  t.thread_id=${room.threadId} AND (t.voice=0 OR NOT EXISTS (
    SELECT 1 FROM json_each(${JSON.stringify(room.windows)}) c
    WHERE t.created_at BETWEEN json_extract(c.value,'$.from') AND json_extract(c.value,'$.to')
  ))`;

export function readEvents(sql: Sql, threadId: string, dayKey: string) {
  return sql<RoomEvent>`SELECT thread_id AS threadId,day_key AS dayKey,event_id AS eventId,kind,title,summary,
    start_entry_id AS startEntryId,end_entry_id AS endEntryId,started_at AS startedAt,updated_at AS updatedAt,source
    FROM rubato_companion_events WHERE thread_id=${threadId} AND day_key=${dayKey} ORDER BY started_at`;
}

const displayText = (row: TimelineBubble) => {
  const text = row.role === "user"
    ? replaceComposerContextReferences(rubatoVoiceDisplay(row.text).text, (ref) => ref.image ? "" : ref.label)
    : row.text;
  return plainSearchText(text).trim();
};

export const readBubbles = Effect.fn("CompanionTimeline.bubbles")(function* (
  sql: Sql, room: TimelineRoom, dayKey: string,
) {
  const rows = yield* sql<TimelineBubble>`
    SELECT t.entry_id AS entryId,t.created_at AS createdAt,t.role,coalesce(json_extract(m.payload_json,'$.text'),'') AS text
    FROM rubato_companion_ticks t JOIN orchestration_v2_projection_messages m ON m.message_id=t.entry_id
    WHERE ${roomTicks(sql, room)} AND t.day_key=${dayKey} ORDER BY t.created_at,t.entry_id`;
  return rows.map((row) => ({ ...row, text: displayText(row) }));
});

const excerpt = (text: string, offset = 0) =>
  text.slice(Math.max(0, offset - 30), Math.max(0, offset - 30) + 120).replace(/\s+/g, " ").trim();

/** Use the existing trigram index for candidates. Short CJK fragments and deployments without
 * FTS still search just this room. Always confirm against the words shown, not a linked target. */
const search = Effect.fn("CompanionTimeline.search")(function* (sql: Sql, room: TimelineRoom, query: string) {
  const matches: CompanionTimelineMatch[] = [];
  if (!query) return matches;
  const needle = query.toLowerCase();
  const indexed = Array.from(query).length >= 3 && !query.includes("\0") && (yield* sql`
    SELECT 1 FROM orchestration_v2_projection_threads threads WHERE thread_id=${room.threadId}
      AND ${searchableThreadCondition(sql)}
      AND EXISTS (SELECT 1 FROM sqlite_master WHERE name='orchestration_v2_message_search')`).length > 0;
  const phrase = `"${query.replaceAll('"', '""').replace(/[’‘]/g, "'")}"`;
  const candidates = indexed
    ? sql`m.rowid IN (SELECT rowid FROM orchestration_v2_message_search WHERE orchestration_v2_message_search MATCH ${phrase})`
    : sql`instr(lower(coalesce(m.search_text,json_extract(m.payload_json,'$.text'))),lower(${query})) > 0`;
  const rows = yield* sql<TimelineBubble & { dayKey: string }>`
    SELECT t.entry_id AS entryId,t.day_key AS dayKey,t.created_at AS createdAt,t.role,
      json_extract(m.payload_json,'$.text') AS text
    FROM rubato_companion_ticks t JOIN orchestration_v2_projection_messages m ON m.message_id=t.entry_id
    WHERE ${roomTicks(sql, room)} AND ${candidates}
    ORDER BY t.day_key,t.created_at,t.entry_id`;
  for (const row of rows) {
    const text = displayText(row);
    const offset = text.toLowerCase().indexOf(needle);
    if (offset >= 0) matches.push({ dayKey: row.dayKey, entryId: row.entryId, messageId: row.entryId,
      createdAt: row.createdAt, preview: excerpt(text, offset) });
  }
  return matches;
});

export const readTimeline = Effect.fn("CompanionTimeline.read")(function* (
  sql: Sql, room: TimelineRoom, request: { dayKey?: string | undefined; query?: string | undefined },
) {
  const rows = yield* sql<Omit<CompanionTimelineDay, "matchCount">>`
    WITH days AS (
      SELECT t.day_key AS dayKey,count(*) AS turnCount,min(t.created_at) AS firstAt,max(t.created_at) AS lastAt,
        count(e.event_id) AS eventCount FROM rubato_companion_ticks t
      LEFT JOIN rubato_companion_events e ON e.thread_id=t.thread_id AND e.day_key=t.day_key AND e.event_id=t.entry_id
      WHERE ${roomTicks(sql, room)} GROUP BY t.day_key
    )
    SELECT days.*,
      (SELECT t.entry_id FROM rubato_companion_ticks t
       WHERE ${roomTicks(sql, room)} AND t.day_key=days.dayKey AND t.created_at=days.firstAt
       ORDER BY t.entry_id LIMIT 1) AS firstEntryId,
      CASE WHEN p.day_key IS NULL THEN 'missing' WHEN p.due IS NOT NULL THEN 'pending'
      WHEN p.retry=1 THEN 'fallback' ELSE 'indexed' END AS indexStatus
    FROM days LEFT JOIN rubato_companion_progress p ON p.thread_id=${room.threadId} AND p.day_key=days.dayKey
    ORDER BY days.dayKey`;
  const dayKey = rows.find((row) => row.dayKey === request.dayKey)?.dayKey ?? rows.at(-1)?.dayKey ?? null;
  const matches = yield* search(sql, room, request.query?.trim() ?? "");
  const counts = new Map<string, number>();
  for (const match of matches) counts.set(match.dayKey, (counts.get(match.dayKey) ?? 0) + 1);
  const days = rows.map((row) => ({ ...row, matchCount: counts.get(row.dayKey) ?? 0 }));
  const events = dayKey ? yield* readEvents(sql, room.threadId, dayKey) : [];
  const bubbles = dayKey ? yield* readBubbles(sql, room, dayKey) : [];
  // Require both boundaries in this view. A missing/hidden end must never claim the rest of the day.
  const position = new Map(bubbles.map((bubble, index) => [bubble.entryId, index]));
  const topics = new Map<number, RoomEvent>();
  for (const event of events) {
    const start = position.get(event.startEntryId);
    const end = position.get(event.endEntryId);
    if (start === undefined || end === undefined || end < start) continue;
    if (event.source === "fallback") {
      // Offline titles and summaries are raw excerpts. Retain provenance only at the anchor.
      topics.set(start, { ...event, title: "", summary: "" });
      continue;
    }
    for (let i = start; i <= end; i++) topics.set(i, event);
  }
  const ticks = bubbles.map(({ entryId, createdAt, role, text }, index) => {
    const event = topics.get(index);
    return { entryId, messageId: entryId, createdAt, role, preview: excerpt(text),
      ...(event ? { event: { ...event, id: event.eventId } } : {}) };
  });
  return { days, dayKey, ticks, matches } satisfies CompanionTimeline;
});
