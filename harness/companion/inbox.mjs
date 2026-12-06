// Segno's inbox: the issues the user's work brings in — a bug report from another Telegram chat, a
// note Segno sets aside — kept in one SQLite file the way a Linear list would, so a state change is
// a row, not a rewrite.
//
//   <companion home>/inbox/inbox.sqlite
//
// One item is: id, number, title, body, source (telegram / user / lead / note), the source's own
// reference, the reporter, status (open / in-progress / waiting / done / dropped), the lead
// conversation it was handed to, and timestamps. Every change appends a note row, so the list
// keeps what happened without a second log.
//
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

export const INBOX_STATUSES = Object.freeze(['open', 'in-progress', 'waiting', 'done', 'dropped']);
export const INBOX_ALL_STATUSES = Object.freeze(['needs-triage', 'open', 'in-progress', 'waiting', 'done', 'dropped', 'expired']);
export const OPEN_STATUSES = Object.freeze(['open', 'in-progress', 'waiting']);
const CLOSED_STATUSES = new Set(['done', 'dropped', 'expired']);
export const INBOX_CLASSES = Object.freeze(['info', 'act', 'urgent']);
export const INBOX_SOURCES = Object.freeze(['telegram', 'user', 'lead', 'agent', 'note', 'channel']);
const CHANNEL_SOURCE_RE = /^channel:[a-z0-9][a-z0-9._:-]{0,63}$/i;

export function isValidInboxSource(source) {
  return typeof source === 'string' && (INBOX_SOURCES.includes(source) || CHANNEL_SOURCE_RE.test(source));
}

export function isValidInboxStatus(status) {
  return typeof status === 'string' && INBOX_ALL_STATUSES.includes(status);
}

export function isValidInboxClass(value) {
  return typeof value === 'string' && INBOX_CLASSES.includes(value);
}

/** The same rule as `companionHome` in companion.mjs; repeated because this file is also staged. */
export function companionHomeFor(env = process.env) {
  if (env.RUBATO_COMPANION_HOME) return path.resolve(env.RUBATO_COMPANION_HOME);
  return path.join(env.HOME || homedir(), '.rubato', 'companion');
}

export function inboxPath(env = process.env) {
  return path.join(companionHomeFor(env), 'inbox', 'inbox.sqlite');
}

/**
 * The wake line file (user item 5b32e195): the user's Telegram listener (tgd) appends one JSON line
 * per message Segno should wake for — one that tags the user or answers the user's own message —
 * `{"v":1,"at":ISO,"marker":"b-…","itemIds":["…"],"text":"…"}`, after writing the items to the
 * inbox. Everything else only lands in the inbox and Segno sees it on its heartbeat. The control tower
 * reads the file forward by bytes and wakes Segno (control-tower.mjs).
 */
export function inboxWakePath(env = process.env) {
  return path.join(companionHomeFor(env), 'inbox', 'wake.jsonl');
}

/**
 * Wake lines that come within this long of the first unread one go to Segno in one wake: long enough
 * for a message and the tag line right after it, short enough that a tag is not left waiting (user,
 * 2026-10-30: a 5-minute window let the ops team's approval request wait 5 minutes).
 */
export const INBOX_WAKE_WINDOW_MS = 30_000;
/** A line older than this when the control tower reads it is not woken for: the item waits in the inbox. */
export const INBOX_WAKE_STALE_MS = 60 * 60_000;

/**
 * The complete wake lines after byte `offset`: `records` in file order, `end` the byte after the
 * last complete line (an unfinished last line waits for its newline), `size` the file's size
 * (undefined when there is no file), `skipped` lines that are not a wake record.
 */
export function readInboxWakes(offset, env = process.env) {
  const file = inboxWakePath(env);
  let size;
  try { size = statSync(file).size; } catch { return { records: [], end: offset, size: undefined, skipped: 0 }; }
  if (size <= offset) return { records: [], end: offset, size, skipped: 0 };
  const buffer = Buffer.alloc(size - offset);
  const fd = openSync(file, 'r');
  try { readSync(fd, buffer, 0, buffer.length, offset); } finally { closeSync(fd); }
  const last = buffer.lastIndexOf(0x0a);
  if (last < 0) return { records: [], end: offset, size, skipped: 0 };
  const records = [];
  let skipped = 0;
  for (const line of buffer.subarray(0, last).toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line);
      const itemIds = Array.isArray(record?.itemIds) ? record.itemIds.filter((id) => typeof id === 'string' && id) : [];
      if (typeof record?.text !== 'string' && !itemIds.length) { skipped += 1; continue; }
      records.push({
        at: typeof record.at === 'string' ? record.at : undefined,
        marker: typeof record.marker === 'string' ? record.marker : undefined,
        itemIds,
        text: typeof record.text === 'string' ? record.text : '',
        ...(typeof record.urgent === 'boolean' ? { urgent: record.urgent } : {}),
        ...(typeof record.priority === 'string' && record.priority ? { priority: record.priority } : {}),
        ...(typeof record.class === 'string' && record.class ? { class: record.class } : {}),
        ...(Number.isInteger(record.rev) && record.rev > 0 ? { rev: record.rev } : {}),
      });
    } catch { skipped += 1; }
  }
  return { records, end: offset + last + 1, size, skipped };
}

const ITEMS_V2_COLUMNS = Object.freeze([
  ['channel', 'TEXT'],
  ['room_id', 'TEXT'],
  ['thread_key', 'TEXT'],
  ['class', 'TEXT'],
  ['done_condition', 'TEXT'],
  ['waiting_on', 'TEXT'],
  ['revisit_at', 'TEXT'],
  ['expires_at', 'TEXT'],
  ['protected', 'INTEGER NOT NULL DEFAULT 0'],
  ['rev', 'INTEGER NOT NULL DEFAULT 1'],
  ['last_event_at', 'TEXT'],
]);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  source_ref TEXT UNIQUE,
  reporter TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  lead_session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  channel TEXT,
  room_id TEXT,
  thread_key TEXT,
  class TEXT,
  done_condition TEXT,
  waiting_on TEXT,
  revisit_at TEXT,
  expires_at TEXT,
  protected INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 1,
  last_event_at TEXT
);
CREATE TABLE IF NOT EXISTS item_notes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES items(id),
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT
);
CREATE TABLE IF NOT EXISTS item_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_key TEXT UNIQUE,
  item_id TEXT REFERENCES items(id),
  kind TEXT NOT NULL,
  actor TEXT,
  excerpt TEXT,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
  outbox_id TEXT PRIMARY KEY,
  item_id TEXT REFERENCES items(id),
  channel TEXT,
  room_id TEXT,
  alias TEXT,
  op TEXT,
  content_hash TEXT,
  payload_json TEXT,
  approval_state TEXT,
  delivery_state TEXT NOT NULL DEFAULT 'queued',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS items_status ON items(status, seq DESC);
CREATE INDEX IF NOT EXISTS notes_item ON item_notes(item_id, seq);
CREATE INDEX IF NOT EXISTS item_events_item ON item_events(item_id, seq);
CREATE INDEX IF NOT EXISTS outbox_state ON outbox(delivery_state, created_at);
`;

const POST_MIGRATE_INDEXES = `
CREATE INDEX IF NOT EXISTS items_room_thread ON items(channel, room_id, thread_key);
`;

const toItem = (row) => row && {
  id: row.id,
  number: row.seq,
  title: row.title,
  body: row.body,
  source: row.source,
  ...(row.source_ref ? { sourceRef: row.source_ref } : {}),
  ...(row.reporter ? { reporter: row.reporter } : {}),
  status: row.status,
  ...(row.lead_session_id ? { leadSessionId: row.lead_session_id } : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...(row.closed_at ? { closedAt: row.closed_at } : {}),
  ...(row.channel ? { channel: row.channel } : {}),
  ...(row.room_id ? { roomId: row.room_id } : {}),
  ...(row.thread_key ? { threadKey: row.thread_key } : {}),
  ...(row.class ? { class: row.class } : {}),
  ...(row.done_condition ? { doneCondition: row.done_condition } : {}),
  ...(row.waiting_on ? { waitingOn: row.waiting_on } : {}),
  ...(row.revisit_at ? { revisitAt: row.revisit_at } : {}),
  ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
  protected: Boolean(row.protected),
  rev: Number.isInteger(row.rev) ? row.rev : 1,
  ...(row.last_event_at ? { lastEventAt: row.last_event_at } : {}),
};

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const optionalText = (value) => (value === undefined || value === null || value === '' ? null : String(value));

function withImmediate(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    if (db.isTransaction) db.exec('COMMIT');
    return value;
  } catch (error) {
    // SQLite already rolled back on some errors (a full disk); a second ROLLBACK would hide it.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

const INBOX_SCHEMA_VERSION = 2;

function migrateSchema(db) {
  // Avoid taking a BEGIN IMMEDIATE write lock on every open once the DB is already at v2.
  const currentVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (currentVersion >= INBOX_SCHEMA_VERSION) return;
  withImmediate(db, () => {
    const rechecked = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (rechecked >= INBOX_SCHEMA_VERSION) return;
    db.exec(SCHEMA);
    const existing = new Set(db.prepare('PRAGMA table_info(items)').all().map((column) => column.name));
    for (const [name, ddl] of ITEMS_V2_COLUMNS) {
      if (!existing.has(name)) db.exec(`ALTER TABLE items ADD COLUMN ${name} ${ddl}`);
    }
    db.exec(POST_MIGRATE_INDEXES);
    db.exec(`PRAGMA user_version = ${INBOX_SCHEMA_VERSION}`);
  });
}

function revisionConflict(itemId, expectedRev, actualRev) {
  return Object.assign(
    new Error(`inbox item ${itemId} revision conflict: expected ${expectedRev}, actual ${actualRev}`),
    { code: 'REVISION_CONFLICT', itemId, expectedRev, actualRev },
  );
}

/**
 * Opens (and on first use creates) Segno's inbox. Safe across processes: WAL and a busy timeout, so
 * the engine writing a report and a tool reading the list never lock each other out.
 */
export function openInbox({ env = process.env, now = Date.now } = {}) {
  const file = inboxPath(env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  migrateSchema(db);
  const at = () => new Date(now()).toISOString();
  const note = (itemId, kind, text, when) =>
    db.prepare('INSERT INTO item_notes (item_id, at, kind, text) VALUES (?, ?, ?, ?)').run(itemId, when, kind, text ?? null);
  const byId = (id) => toItem(db.prepare('SELECT * FROM items WHERE id = ?').get(id));

  function add({
    title,
    body = '',
    source = 'user',
    sourceRef,
    reporter,
    status = 'open',
    leadSessionId,
    channel,
    roomId,
    threadKey,
    class: itemClass,
    doneCondition,
    waitingOn,
    revisitAt,
    expiresAt,
    protected: isProtected = false,
    lastEventAt,
    eventKey,
  } = {}) {
    const cleanTitle = oneLine(title);
    if (!cleanTitle) throw new TypeError('an inbox item needs a title');
    if (!isValidInboxSource(source)) throw new TypeError(`source must be one of ${INBOX_SOURCES.join(', ')} or channel:<id>`);
    if (!isValidInboxStatus(status)) throw new TypeError(`status must be one of ${INBOX_ALL_STATUSES.join(', ')}`);
    if (itemClass !== undefined && itemClass !== null && !isValidInboxClass(itemClass)) {
      throw new TypeError(`class must be one of ${INBOX_CLASSES.join(', ')}`);
    }
    const when = at();
    const ref = optionalText(sourceRef);
    const evKey = optionalText(eventKey);
    const closedAt = CLOSED_STATUSES.has(status) ? when : null;
    return withImmediate(db, () => {
      if (ref) {
        // Deduplicate source_ref inside BEGIN IMMEDIATE so concurrent writers cannot race.
        const existing = db.prepare('SELECT * FROM items WHERE source_ref = ?').get(ref);
        if (existing) return { item: toItem(existing), duplicate: true };
      }
      if (evKey) {
        const existingEvent = db.prepare('SELECT item_id FROM item_events WHERE event_key = ?').get(evKey);
        if (existingEvent?.item_id) {
          const existingItem = byId(existingEvent.item_id);
          if (existingItem) return { item: existingItem, duplicate: true };
        }
      }
      const pendingId = `__pending__:${randomUUID()}`;
      const inserted = db.prepare(`INSERT INTO items (
        id, title, body, source, source_ref, reporter, status, lead_session_id,
        created_at, updated_at, closed_at,
        channel, room_id, thread_key, class, done_condition, waiting_on,
        revisit_at, expires_at, protected, rev, last_event_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`).run(
        pendingId,
        cleanTitle,
        String(body ?? ''),
        source,
        ref,
        optionalText(reporter),
        status,
        optionalText(leadSessionId),
        when,
        when,
        closedAt,
        optionalText(channel),
        optionalText(roomId),
        optionalText(threadKey),
        optionalText(itemClass),
        optionalText(doneCondition),
        optionalText(waitingOn),
        optionalText(revisitAt),
        optionalText(expiresAt),
        isProtected ? 1 : 0,
        optionalText(lastEventAt) ?? when,
      );
      const seq = Number(inserted.lastInsertRowid);
      const id = `S-${seq}`;
      db.prepare('UPDATE items SET id = ? WHERE seq = ?').run(id, seq);
      note(id, 'created', `from ${source}`, when);
      if (evKey) {
        db.prepare('INSERT INTO item_events (event_key, item_id, kind, actor, excerpt, at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(evKey, id, 'created', optionalText(reporter), cleanTitle, when);
      }
      return { item: byId(id), duplicate: false };
    });
  }

  function list({ status, source, unlinked, limit = 30 } = {}) {
    const capped = Math.min(200, Math.max(1, Math.floor(limit)));
    const where = [];
    const values = [];
    // A row no lead holds yet: what the person still has to hand to someone.
    if (unlinked === true) where.push('lead_session_id IS NULL');
    if (status === 'open') { where.push(`status IN (${OPEN_STATUSES.map(() => '?').join(', ')})`); values.push(...OPEN_STATUSES); }
    else if (status !== undefined) {
      if (!isValidInboxStatus(status)) throw new TypeError(`status must be one of ${INBOX_ALL_STATUSES.join(', ')}`);
      where.push('status = ?'); values.push(status);
    }
    if (source !== undefined) { where.push('source = ?'); values.push(String(source)); }
    const sql = `SELECT * FROM items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`;
    return db.prepare(sql).all(...values, capped).map(toItem);
  }

  function get(id) {
    const item = byId(String(id));
    if (!item) return undefined;
    return { ...item, notes: db.prepare('SELECT at, kind, text FROM item_notes WHERE item_id = ? ORDER BY seq').all(item.id) };
  }

  function appendEvent(itemId, { eventKey, kind = 'message', actor, excerpt, at: eventAt } = {}) {
    const evKey = optionalText(eventKey);
    const when = eventAt ? String(eventAt) : at();
    return withImmediate(db, () => {
      if (evKey) {
        const existing = db.prepare('SELECT seq, event_key, item_id, kind, actor, excerpt, at FROM item_events WHERE event_key = ?').get(evKey);
        if (existing) return { event: existing, duplicate: true };
      }
      const targetId = optionalText(itemId);
      if (targetId && !db.prepare('SELECT 1 FROM items WHERE id = ?').get(targetId)) {
        throw new TypeError(`no inbox item ${targetId}`);
      }
      const res = db.prepare('INSERT INTO item_events (event_key, item_id, kind, actor, excerpt, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(evKey, targetId, String(kind || 'message'), optionalText(actor), excerpt === undefined || excerpt === null ? null : String(excerpt), when);
      if (targetId) {
        db.prepare('UPDATE items SET last_event_at = ?, updated_at = ?, rev = rev + 1 WHERE id = ?').run(when, when, targetId);
      }
      const event = db.prepare('SELECT seq, event_key, item_id, kind, actor, excerpt, at FROM item_events WHERE seq = ?').get(Number(res.lastInsertRowid));
      return { event, duplicate: false };
    });
  }

  function update(id, patch = {}) {
    const {
      status,
      title,
      body,
      leadSessionId,
      note: text,
      expectedRev,
      channel,
      roomId,
      threadKey,
      class: itemClass,
      doneCondition,
      waitingOn,
      revisitAt,
      expiresAt,
      protected: isProtected,
      lastEventAt,
    } = patch;
    if (status !== undefined && !isValidInboxStatus(status)) throw new TypeError(`status must be one of ${INBOX_ALL_STATUSES.join(', ')}`);
    if (itemClass !== undefined && itemClass !== null && !isValidInboxClass(itemClass)) {
      throw new TypeError(`class must be one of ${INBOX_CLASSES.join(', ')}`);
    }
    if (expectedRev !== undefined && (!Number.isInteger(expectedRev) || expectedRev < 1)) {
      throw new TypeError('expectedRev must be a positive integer');
    }
    const when = at();
    const closed = status !== undefined && CLOSED_STATUSES.has(status);
    return withImmediate(db, () => {
      const current = byId(String(id));
      if (!current) throw new TypeError(`no inbox item ${String(id)}`);
      if (expectedRev !== undefined && current.rev !== expectedRev) {
        throw revisionConflict(current.id, expectedRev, current.rev);
      }
      const res = db.prepare(`UPDATE items SET
        title = ?, body = ?, status = ?, lead_session_id = ?, updated_at = ?, closed_at = ?,
        channel = ?, room_id = ?, thread_key = ?, class = ?, done_condition = ?, waiting_on = ?,
        revisit_at = ?, expires_at = ?, protected = ?, last_event_at = ?, rev = rev + 1
        WHERE id = ? AND rev = ?`).run(
        title === undefined ? current.title : oneLine(title),
        body === undefined ? current.body : String(body),
        status === undefined ? current.status : status,
        leadSessionId === undefined ? current.leadSessionId ?? null : leadSessionId ? String(leadSessionId) : null,
        when,
        closed ? when : status === undefined ? current.closedAt ?? null : null,
        channel === undefined ? current.channel ?? null : optionalText(channel),
        roomId === undefined ? current.roomId ?? null : optionalText(roomId),
        threadKey === undefined ? current.threadKey ?? null : optionalText(threadKey),
        itemClass === undefined ? current.class ?? null : optionalText(itemClass),
        doneCondition === undefined ? current.doneCondition ?? null : optionalText(doneCondition),
        waitingOn === undefined ? current.waitingOn ?? null : optionalText(waitingOn),
        revisitAt === undefined ? current.revisitAt ?? null : optionalText(revisitAt),
        expiresAt === undefined ? current.expiresAt ?? null : optionalText(expiresAt),
        isProtected === undefined ? (current.protected ? 1 : 0) : (isProtected ? 1 : 0),
        lastEventAt === undefined ? current.lastEventAt ?? null : optionalText(lastEventAt),
        current.id,
        current.rev,
      );
      if (res.changes !== 1) throw revisionConflict(current.id, expectedRev ?? current.rev, current.rev);
      if (status !== undefined && status !== current.status) note(current.id, 'status', `${current.status} → ${status}`, when);
      if (leadSessionId !== undefined && leadSessionId !== (current.leadSessionId ?? null) && leadSessionId)
        note(current.id, 'linked', String(leadSessionId), when);
      if (text) note(current.id, 'note', String(text), when);
      return byId(current.id);
    });
  }

  /** How many items are still someone's work: the number the Segno space and the day's report read. */
  function counts() {
    const rows = db.prepare('SELECT status, COUNT(*) AS n FROM items GROUP BY status').all();
    const by = Object.fromEntries(rows.map((row) => [row.status, row.n]));
    const openRow = db.prepare(
      `SELECT COUNT(*) AS n FROM items WHERE status IN (${OPEN_STATUSES.map(() => '?').join(', ')}) AND (class IS NULL OR class != 'info')`,
    ).get(...OPEN_STATUSES);
    return { ...by, open: openRow?.n ?? 0 };
  }

  return {
    path: file,
    add,
    list,
    get,
    appendEvent,
    update,
    counts,
    /** SQLite keeps the last connection; closing lets a test remove the folder. */
    close() { db.close(); },
  };
}

/** Whether the inbox file exists yet (the settings page and the space show it without creating it). */
export function inboxExists(env = process.env) {
  return existsSync(inboxPath(env));
}

