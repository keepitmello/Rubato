// Derived data only. One source per transcript file or app thread, one FTS row per
// readable entry. Keep tool content out of both default MATCH and embedding inputs.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { blobToVector } from '../../msearch/src/store.mjs';
import { ARCHIVE_SUFFIX, archiveSegmentFilesSync } from './session-archive.mjs';

export const INDEX_VERSION = 4;
export const TOOL_TEXT_MAX_CHARS = 2048;
const INT8_TAG = 0xa8;
const HEADER = 5; // tag, then little-endian float32 scale
const BLOCK = 32;
const BATCH_SIZE = 20;
const INCREMENTAL_VACUUM_PAGES = 500;
const SESSION_FILE = /_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const AGENT_ID_RE = /^st_[0-9a-z]+$/i;
const DATA_URI_BASE64_RE = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+)*;base64,[A-Za-z0-9+/=_-]{64,}/gi;
const RAW_BASE64_RE = /[A-Za-z0-9+/=]{256,}/g;
const LONG_OPAQUE_RE = /[A-Za-z0-9+/_=-]{512,}/g;

export function capToolText(text, maxChars = TOOL_TEXT_MAX_CHARS) {
  if (typeof text !== 'string' || !text) return '';
  const cleaned = text
    .replace(DATA_URI_BASE64_RE, '[base64]')
    .replace(RAW_BASE64_RE, '[blob]')
    .replace(LONG_OPAQUE_RE, '[blob]');
  if (cleaned.length <= maxChars) return cleaned;
  const marker = '\n…\n';
  const budget = Math.max(0, maxChars - marker.length);
  let head = Math.ceil(budget / 2);
  const tail = budget - head;
  if (head > 0 && cleaned.charCodeAt(head - 1) >= 0xd800 && cleaned.charCodeAt(head - 1) <= 0xdbff) head -= 1;
  let tailStart = cleaned.length - tail;
  if (tailStart < cleaned.length && cleaned.charCodeAt(tailStart) >= 0xdc00 && cleaned.charCodeAt(tailStart) <= 0xdfff) tailStart += 1;
  return cleaned.slice(0, head) + marker + (tailStart < cleaned.length ? cleaned.slice(tailStart) : '');
}

export function packVector(vector) {
  let peak = 0;
  for (const x of vector) peak = Math.max(peak, Math.abs(x));
  const scale = Math.fround(peak / 127);
  if (!scale || !Number.isFinite(scale) || scale <= 0) return null;
  // One high-magnitude coordinate shouldn't set the precision of all 1536.
  // Each complete block adds a single scale byte relative to the vector peak.
  const blocks = Math.floor(vector.length / BLOCK);
  const blob = Buffer.allocUnsafe(HEADER + vector.length + blocks);
  blob[0] = INT8_TAG;
  blob.writeFloatLE(scale, 1);
  const bytes = new Int8Array(blob.buffer, blob.byteOffset + HEADER + blocks, vector.length);
  for (let start = 0; start < vector.length; start += BLOCK) {
    const end = Math.min(start + BLOCK, vector.length);
    let factor = 255;
    if (end - start === BLOCK) {
      let max = 0;
      for (let i = start; i < end; i++) max = Math.max(max, Math.abs(vector[i]));
      factor = Math.max(1, Math.ceil(255 * (max / peak)));
      blob[HEADER + start / BLOCK] = factor;
    }
    const step = scale * (factor / 255);
    for (let i = start; i < end; i++) bytes[i] = Math.round(vector[i] / step);
  }
  return blob;
}

// Reuse one buffer throughout a scan, including when there are two queries.
export function unpackVector(blob, out) {
  const blocks = Math.floor(out.length / BLOCK);
  if (!(blob instanceof Uint8Array) || blob[0] !== INT8_TAG || blob.byteLength !== HEADER + blocks + out.length) return null;
  const scale = new DataView(blob.buffer, blob.byteOffset).getFloat32(1, true);
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const bytes = new Int8Array(blob.buffer, blob.byteOffset + HEADER + blocks, out.length);
  for (let start = 0; start < out.length; start += BLOCK) {
    const end = Math.min(start + BLOCK, out.length);
    const step = end - start === BLOCK ? scale * (blob[HEADER + start / BLOCK] / 255) : scale;
    for (let i = start; i < end; i++) out[i] = bytes[i] * step;
  }
  return out;
}

function isValidPackedVector(blob) {
  if (!(blob instanceof Uint8Array) || blob.byteLength <= HEADER || blob[0] !== INT8_TAG) return false;
  const scale = new DataView(blob.buffer, blob.byteOffset).getFloat32(1, true);
  return Number.isFinite(scale) && scale > 0;
}

function legacyPack(blob) {
  if (!(blob instanceof Uint8Array) || blob.byteLength === 0 || blob.byteLength % 4 !== 0) return null;
  try {
    const vector = blobToVector(blob);
    return vector && packVector(vector);
  } catch { return null; }
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS sources (
    key TEXT PRIMARY KEY, id TEXT NOT NULL, stamp TEXT NOT NULL, tools INTEGER NOT NULL,
    info TEXT NOT NULL, updated INTEGER, ino TEXT, offset INTEGER, tail TEXT
  );
  CREATE TABLE IF NOT EXISTS embeddings (model TEXT, hash TEXT, vector BLOB, PRIMARY KEY(model,hash));
  CREATE TABLE IF NOT EXISTS translations (
    version TEXT NOT NULL, query TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(version,query)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS entries (
    rowid INTEGER PRIMARY KEY, source TEXT REFERENCES sources(key) ON DELETE CASCADE,
    original TEXT, toolText TEXT, metadata TEXT
  );
  CREATE INDEX IF NOT EXISTS entries_source ON entries(source);
  CREATE TABLE IF NOT EXISTS turns (
    source TEXT NOT NULL REFERENCES sources(key) ON DELETE CASCADE,
    first INTEGER NOT NULL, last INTEGER NOT NULL, sample TEXT NOT NULL, hash TEXT NOT NULL,
    PRIMARY KEY(source,first)
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(
    title, body, calls, content='', contentless_delete=1,
    tokenize="unicode61 remove_diacritics 0 tokenchars '_'"
  );
  CREATE TRIGGER IF NOT EXISTS remove_message AFTER DELETE ON entries BEGIN
    DELETE FROM messages WHERE rowid=old.rowid;
  END;
`;

const CONNECTION_PRAGMAS = 'PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;';

function tableSet(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
}

function ensureSourceColumns(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(sources)').all().map(c => c.name));
  if (!cols.has('ino')) db.exec('ALTER TABLE sources ADD COLUMN ino TEXT');
  if (!cols.has('offset')) db.exec('ALTER TABLE sources ADD COLUMN offset INTEGER');
  if (!cols.has('tail')) db.exec('ALTER TABLE sources ADD COLUMN tail TEXT');
}

function upgradeInPlace(db) {
  db.exec(CONNECTION_PRAGMAS);
  db.exec(SCHEMA_SQL);
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version < INDEX_VERSION) {
      ensureSourceColumns(db);
      if (version < 3) {
        db.function('pack_vector', legacyPack);
        db.prepare('UPDATE embeddings SET vector=pack_vector(vector)').run();
        db.exec('DELETE FROM embeddings WHERE vector IS NULL');
      } else {
        db.function('valid_packed', blob => isValidPackedVector(blob) ? 1 : 0);
        db.exec('DELETE FROM embeddings WHERE NOT valid_packed(vector)');
      }
      // Purge pre-v4 sources/entries/messages/turns so bounded toolText and
      // byte-offset append metadata rebuild cleanly while keeping embeddings & translations.
      db.exec(`DELETE FROM sources; PRAGMA user_version=${INDEX_VERSION}`);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  try {
    db.exec('PRAGMA auto_vacuum=INCREMENTAL; VACUUM');
  } catch (error) {
    if (error.errcode !== 5) throw error;
  }
}

// Build a clean compact v4 database preserving valid embeddings & translations,
// then atomically swap it into place to shed gigabytes of pre-v4 bloat without
// a multi-minute in-place VACUUM. Falls back to in-place upgrade if locked.
function swapUpgradeToV4(db, dbPath, version) {
  let canSwap = false;
  try {
    db.exec('PRAGMA busy_timeout=100');
    const mode = db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode;
    canSwap = String(mode).toLowerCase() === 'delete';
  } catch (error) {
    if (error.errcode !== 5) throw error;
  } finally {
    try { db.exec('PRAGMA busy_timeout=3000'); } catch {}
  }
  if (!canSwap) {
    upgradeInPlace(db);
    return db;
  }
  const tmpPath = `${dbPath}.v4.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const existing = tableSet(db);
  let tmp;
  try {
    tmp = new DatabaseSync(tmpPath);
    tmp.exec(`PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=DELETE; PRAGMA synchronous=OFF; PRAGMA foreign_keys=ON;
      ${SCHEMA_SQL}
      PRAGMA user_version=${INDEX_VERSION};`);
    tmp.exec('BEGIN IMMEDIATE');
    if (existing.has('embeddings')) {
      const putEmb = tmp.prepare('INSERT OR IGNORE INTO embeddings(model,hash,vector) VALUES(?,?,?)');
      for (const row of db.prepare('SELECT model,hash,vector FROM embeddings').iterate()) {
        if (typeof row.model !== 'string' || typeof row.hash !== 'string') continue;
        const packed = version < 3 ? legacyPack(row.vector) : (isValidPackedVector(row.vector) ? row.vector : null);
        if (packed) putEmb.run(row.model, row.hash, packed);
      }
    }
    if (existing.has('translations')) {
      const putTr = tmp.prepare('INSERT OR IGNORE INTO translations(version,query,text) VALUES(?,?,?)');
      for (const row of db.prepare('SELECT version,query,text FROM translations').iterate()) {
        if (typeof row.version === 'string' && typeof row.query === 'string' && typeof row.text === 'string') {
          putTr.run(row.version, row.query, row.text);
        }
      }
    }
    tmp.exec('COMMIT; PRAGMA synchronous=NORMAL;');
    tmp.close();
    tmp = undefined;
  } catch (error) {
    try { tmp?.close(); } catch {}
    rmSync(tmpPath, { force: true });
    throw error;
  }
  db.close();
  try {
    renameSync(tmpPath, dbPath);
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  } catch {
    rmSync(tmpPath, { force: true });
    const reopened = new DatabaseSync(dbPath);
    try {
      upgradeInPlace(reopened);
      return reopened;
    } catch (error) {
      reopened.close();
      throw error;
    }
  }
  const fresh = new DatabaseSync(dbPath);
  try {
    fresh.exec(CONNECTION_PRAGMAS);
    return fresh;
  } catch (error) {
    fresh.close();
    throw error;
  }
}

// FTS only finds candidate syllable sequences. Verify word boundaries against
// the original spacing, not against the lossy syllable stream.
export const tokenize = text => text.normalize('NFC').replace(/[가-힣]/gu, ' $& ');
const short = text => typeof text === 'string' ? text.normalize('NFC').replace(/\s+/g, ' ').trim() : '';

// Keep the request and the final reply, not assistant progress chatter between
// tool calls. A title describes the opening, not every later change of topic.
export const TURN_CHARS = 768;
function descriptor(title, question, answer) {
  const prefix = title ? `${title.slice(0, 128)}\n` : '';
  const room = TURN_CHARS - prefix.length;
  const ask = short(question), reply = short(answer);
  const user = ask.slice(0, room - Math.min(Math.floor(room / 2), reply.length));
  return prefix + [user, reply].filter(Boolean).join('\n').slice(0, room);
}

export function openIndex(agentDir) {
  const dir = path.join(agentDir, 'server');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dbPath = path.join(dir, 'session-search.sqlite');
  let db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
    const tables = tableSet(db);
    if (tables.size === 0) {
      db.exec(`PRAGMA auto_vacuum=INCREMENTAL; ${CONNECTION_PRAGMAS} ${SCHEMA_SQL} PRAGMA user_version=${INDEX_VERSION};`);
      return db;
    }
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version < INDEX_VERSION) {
      return swapUpgradeToV4(db, dbPath, version);
    }
    db.exec(CONNECTION_PRAGMAS);
    db.exec(SCHEMA_SQL);
    ensureSourceColumns(db);
    return db;
  } catch (error) {
    try { db.close(); } catch {}
    throw error;
  }
}

function list(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}
function transcripts(dir, items = list(dir)) {
  return items.filter(item => item.isFile() && item.name.endsWith('.jsonl')).map(item => path.join(dir, item.name));
}
// Match SessionFiles: root plus legacy cwd folders, plus immutable window-archive segments.
// Artifacts may themselves be JSONL and are excluded.
function sessionFiles(dir) {
  const items = list(dir);
  const files = transcripts(dir, items);
  const names = new Set(files);
  for (const item of items) {
    if (!item.isDirectory()) continue;
    const folder = path.join(dir, item.name);
    if (folder.endsWith('-artifacts') && names.has(folder.replace(/-artifacts$/, '.jsonl'))) continue;
    if (folder.endsWith(ARCHIVE_SUFFIX) && names.has(folder.replace(new RegExp(`${ARCHIVE_SUFFIX}$`), '.jsonl'))) continue;
    files.push(...transcripts(folder));
  }
  const all = [...files];
  for (const file of files) {
    for (const seg of archiveSegmentFilesSync(file)) all.push(seg);
  }
  return all;
}

function* agentFiles(dir) {
  const root = path.join(dir, 'children');
  for (const { name: id } of list(root).filter(item => item.isDirectory() && /^st_[a-z0-9]+$/i.test(item.name))) {
    const files = transcripts(path.join(root, id, 'sessions', id));
    if (!files.length) files.push(path.join(root, id, 'acp-transcript.jsonl'));
    for (const key of files) yield { id, key };
  }
}

function stats(file) {
  try {
    const st = statSync(file, { bigint: true });
    return {
      stamp: [st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':'),
      updatedAt: Number(st.mtimeMs),
      ino: String(st.ino),
      size: Number(st.size),
    };
  } catch { return null; }
}

function parseJsonSafe(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function writeEntriesAndTurns(key, info, entries, initialTail, { index, turn, deleteTurn }) {
  const turnsEnabled = !info.agent && info.listed !== false;
  let useTitle = initialTail ? Boolean(initialTail.useTitle) : true;
  let question = initialTail?.question ?? null;
  let answer = initialTail?.answer ?? null;
  let persistedFirst = typeof initialTail?.persistedFirst === 'number' ? initialTail.persistedFirst : null;
  let tailDirty = false;

  function flush(closing) {
    if (!question && !answer) return;
    if (tailDirty) {
      if (persistedFirst !== null) deleteTurn.run(key, persistedFirst);
      const firstRowid = (question ?? answer).rowid;
      const lastRowid = (answer ?? question).rowid;
      const sample = descriptor(useTitle ? info.title : undefined, question?.text, answer?.text);
      if (sample) {
        turn.run(key, firstRowid, lastRowid, sample, createHash('sha256').update(sample).digest('hex'));
        persistedFirst = firstRowid;
      } else {
        persistedFirst = null;
      }
      tailDirty = false;
    }
    if (closing) {
      useTitle = false;
      question = null;
      answer = null;
      persistedFirst = null;
    }
  }

  for (const { text = '', calls = '', entryId, role, name, at } of entries) {
    const cappedCalls = capToolText(calls);
    if (!entryId || !(text || cappedCalls)) continue;
    const rowid = index('', text, cappedCalls, { entryId, role, name, at });
    if (!turnsEnabled || !text) continue;
    if (role === 'user') {
      flush(true);
      question = { rowid, text: short(text).slice(0, TURN_CHARS) };
      tailDirty = true;
    } else if (role === 'assistant') {
      answer = { rowid, text: short(text).slice(0, TURN_CHARS) };
      tailDirty = true;
    }
  }
  flush(false);
  return turnsEnabled ? { useTitle, question, answer, persistedFirst } : null;
}

export async function refresh(db, {
  sessionsDir, stateDirs, appThreads, titleOf, readTranscript, readHeader, readActiveBranch, readRecord,
  tools, liveSession, sessionId, cwd,
}) {
  const old = new Map(db.prepare('SELECT key,id,stamp,tools,info,ino,offset,tail FROM sources').all().map(s => [
    s.key,
    { ...s, parsedInfo: parseJsonSafe(s.info), parsedTail: parseJsonSafe(s.tail) },
  ]));
  const remove = db.prepare('DELETE FROM sources WHERE key=?');
  const add = db.prepare('INSERT INTO sources(key,id,stamp,tools,info,updated,ino,offset,tail) VALUES(?,?,?,?,?,?,?,?,?)');
  const updateSource = db.prepare('UPDATE sources SET stamp=?, tools=?, info=?, updated=?, ino=?, offset=?, tail=? WHERE key=?');
  const turn = db.prepare('INSERT INTO turns(source,first,last,sample,hash) VALUES(?,?,?,?,?)');
  const deleteTurn = db.prepare('DELETE FROM turns WHERE source=? AND first=?');
  const link = db.prepare('INSERT INTO entries(source,original,toolText,metadata) VALUES(?,?,?,?)');
  const insert = db.prepare('INSERT INTO messages(rowid,title,body,calls) VALUES(?,?,?,?)');
  const isScoped = sessionId !== undefined || cwd !== undefined;
  const matchesScope = (info) => {
    if (!info) return true;
    if (cwd !== undefined && info.cwd !== cwd) return false;
    if (sessionId !== undefined && ![info.id, info.root, info.parent].includes(sessionId)) return false;
    return true;
  };

  let dirty = false;
  let inTx = false;
  let batchWrites = 0;
  const ensureTx = () => {
    if (!inTx) { db.exec('BEGIN IMMEDIATE'); inTx = true; }
  };
  const flushTx = (force = false) => {
    if (inTx && (force || batchWrites >= BATCH_SIZE)) {
      db.exec('COMMIT');
      inTx = false;
      batchWrites = 0;
    }
  };

  function changed(key, stamp) {
    const previous = old.get(key);
    if (previous?.stamp !== stamp || (tools && !previous.tools)) return true;
    old.delete(key);
    return false;
  }

  function indexRow(key, title, text, calls, metadata) {
    const rowid = Number(link.run(key, text || title, calls, JSON.stringify(metadata)).lastInsertRowid);
    insert.run(rowid, tokenize(title), tokenize(text), tokenize(calls));
    return rowid;
  }

  function replace(key, stamp, info, entries, { ino = null, offset = null, effectiveTools = Boolean(tools) } = {}) {
    const { id, updatedAt } = info;
    if (!id) return;
    ensureTx();
    dirty = true;
    if (old.delete(key)) remove.run(key);
    info.title = short(info.title).slice(0, 240) || null;
    const anchor = entries.find(e => e.role === 'user' && e.text) ?? entries.find(e => e.text);
    if (anchor) info.anchor = { entryId: anchor.entryId, role: anchor.role, at: anchor.at, snippet: short(anchor.text).slice(0, 240) };
    add.run(key, id, stamp, Number(effectiveTools), JSON.stringify(info), updatedAt, ino, offset, null);
    const index = (title, text, calls, metadata) => indexRow(key, title, text, calls, metadata);
    if (info.title && anchor) index(info.title, '', '', { ...info.anchor, role: 'title' });
    const tail = writeEntriesAndTurns(key, info, entries, null, { index, turn, deleteTurn });
    if (tail) {
      updateSource.run(stamp, Number(effectiveTools), JSON.stringify(info), updatedAt, ino, offset, JSON.stringify(tail), key);
    }
    batchWrites += 1;
    flushTx();
  }

  function append(key, stamp, previous, newEntries, { ino, offset, updatedAt, effectiveTools }) {
    ensureTx();
    dirty = true;
    old.delete(key);
    const info = { ...previous.parsedInfo, updatedAt };
    const index = (title, text, calls, metadata) => indexRow(key, title, text, calls, metadata);
    const tail = writeEntriesAndTurns(key, info, newEntries, previous.parsedTail, { index, turn, deleteTurn });
    updateSource.run(stamp, Number(effectiveTools), JSON.stringify(info), updatedAt, ino, offset, tail ? JSON.stringify(tail) : null, key);
    batchWrites += 1;
    flushTx();
  }

  function canIncrementalAppend(previous, file, prevExternalTitle) {
    if (!previous || (tools && !previous.tools)) return false;
    if (!previous.parsedInfo || previous.ino === null || previous.ino !== file.ino) return false;
    if (typeof previous.offset !== 'number' || previous.offset <= 0 || file.size <= previous.offset) return false;
    if (prevExternalTitle !== undefined) {
      const prevStampParts = parseJsonSafe(previous.stamp);
      const oldExternalTitle = Array.isArray(prevStampParts) ? (prevStampParts[1] ?? null) : null;
      if (oldExternalTitle !== (prevExternalTitle ?? null)) return false;
    }
    return true;
  }

  async function applyLiveSession() {
    const key = liveSession.key;
    if (liveSession.fromFile && readActiveBranch) {
      const file = stats(key);
      if (!file) return;
      const sidecarStat = liveSession.includeLive ? stats(`${key}.live.json`) : null;
      const sidecarStamp = sidecarStat ? `${sidecarStat.stamp}:${Math.floor((liveSession.nowMs ?? Date.now()) / 60_000)}` : null;
      const stamp = JSON.stringify(['active-file', file.stamp, sidecarStamp, liveSession.title ?? '']);
      if (!changed(key, stamp)) return;
      const previous = old.get(key);
      const effectiveTools = Boolean(tools || previous?.tools);
      flushTx(true);
      const { entries } = await readActiveBranch(key, {
        tools: effectiveTools,
        includeLive: Boolean(liveSession.includeLive),
        nowMs: liveSession.nowMs,
      });
      replace(key, stamp, {
        id: liveSession.id, cwd: liveSession.cwd, title: liveSession.title, updatedAt: liveSession.updatedAt,
      }, entries, { effectiveTools });
      return;
    }
    if (!changed(key, liveSession.stamp)) return;
    replace(key, liveSession.stamp, {
      id: liveSession.id, cwd: liveSession.cwd, title: liveSession.title, updatedAt: liveSession.updatedAt,
    }, liveSession.entries, { effectiveTools: Boolean(tools) });
  }

  try {
    let liveApplied = false;
    for (const key of sessionFiles(sessionsDir)) {
      if (liveSession && key === liveSession.key) {
        liveApplied = true;
        await applyLiveSession();
        continue;
      }
      const previous = old.get(key);
      if (isScoped) {
        if (previous) {
          if (!matchesScope(previous.parsedInfo)) { old.delete(key); continue; }
        } else {
          const nameId = SESSION_FILE.exec(key)?.[1];
          if (sessionId !== undefined && nameId && nameId !== sessionId) continue;
          const header = readHeader?.(key);
          if (sessionId !== undefined && header?.id && header.id !== sessionId) continue;
          if (cwd !== undefined && header && (header.cwd ?? null) !== cwd) continue;
        }
      }
      const file = stats(key);
      if (!file) continue;
      const prevName = previous ? titleOf(previous.id) : undefined;
      const prevStamp = previous ? JSON.stringify([file.stamp, prevName]) : null;
      if (previous && !changed(key, prevStamp)) continue;
      const effectiveTools = Boolean(tools || previous?.tools);
      if (canIncrementalAppend(previous, file, prevName)) {
        const delta = readTranscript(key, effectiveTools, previous.offset);
        if (delta.offset !== null && !delta.hasHeader && !delta.hasTitle
            && (previous.parsedInfo.anchor || !delta.entries.some(e => e.text))) {
          append(key, prevStamp, previous, delta.entries, {
            ino: file.ino, offset: delta.offset, updatedAt: file.updatedAt, effectiveTools,
          });
          continue;
        }
      }
      const { id, cwd: fileCwd, title, entries, offset = null } = readTranscript(key, effectiveTools, 0);
      if (!id) continue;
      const name = titleOf(id);
      if (isScoped && !matchesScope({ id, cwd: fileCwd })) continue;
      replace(key, JSON.stringify([file.stamp, name]), { id, cwd: fileCwd, title: name || title, updatedAt: file.updatedAt }, entries, {
        ino: file.ino, offset, effectiveTools,
      });
    }
    if (liveSession && !liveApplied) {
      await applyLiveSession();
    }
    for (const dir of stateDirs) {
      const agentCwd = path.dirname(path.dirname(dir));
      if (cwd !== undefined && agentCwd !== cwd) continue;
      for (const { id, key } of agentFiles(dir)) {
        const previous = old.get(key);
        if (isScoped) {
          if (previous) {
            if (!matchesScope(previous.parsedInfo)) { old.delete(key); continue; }
          } else if (sessionId !== undefined && AGENT_ID_RE.test(sessionId) && id !== sessionId) {
            continue;
          }
        }
        const file = stats(key);
        if (!file) continue;
        const recordFile = path.join(dir, 'tasks', `${id}.json`);
        const stamp = JSON.stringify([file.stamp, stats(recordFile)?.stamp]);
        if (previous && !changed(key, stamp)) continue;
        flushTx(true);
        const record = await readRecord(recordFile);
        if (record?.task_id !== id) continue;
        const info = {
          id, agent: true, dir, cwd: agentCwd, title: record.task_summary || record.name || id,
          parent: record.parent_session_id, root: record.root_session_id, updatedAt: file.updatedAt,
        };
        if (isScoped && !matchesScope(info)) { old.delete(key); continue; }
        const effectiveTools = Boolean(tools || previous?.tools);
        const nextNormTitle = short(info.title).slice(0, 240) || null;
        if (canIncrementalAppend(previous, file, undefined)
            && previous.parsedInfo.title === nextNormTitle
            && previous.parsedInfo.parent === info.parent
            && previous.parsedInfo.root === info.root) {
          const delta = readTranscript(key, effectiveTools, previous.offset);
          if (delta.offset !== null && !delta.hasHeader && !delta.hasTitle
              && (previous.parsedInfo.anchor || !delta.entries.some(e => e.text))) {
            append(key, stamp, previous, delta.entries, {
              ino: file.ino, offset: delta.offset, updatedAt: file.updatedAt, effectiveTools,
            });
            continue;
          }
        }
        const { entries, offset = null } = readTranscript(key, effectiveTools, 0);
        replace(key, stamp, info, entries, { ino: file.ino, offset, effectiveTools });
      }
    }
    flushTx(true);
    await appThreads?.indexThreads?.(({ key, ...info }, load) => {
      if (isScoped && !matchesScope(info)) { old.delete(key); return; }
      const stamp = JSON.stringify(info);
      if (!changed(key, stamp)) return;
      const entries = load();
      if (entries) replace(key, stamp, info, entries, { effectiveTools: Boolean(tools) });
    }, tools, sessionId);
    let removed = false;
    for (const [key, prev] of old.entries()) {
      if (isScoped && !matchesScope(prev.parsedInfo)) continue;
      ensureTx();
      remove.run(key);
      removed = true;
      dirty = true;
      batchWrites += 1;
      flushTx();
    }
    if (!isScoped && (removed || dirty)) {
      ensureTx();
      db.exec('DELETE FROM embeddings WHERE hash NOT IN (SELECT hash FROM turns)');
      flushTx(true);
    } else {
      flushTx(true);
    }
  } catch (error) {
    if (inTx) try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  if (dirty) {
    try { db.exec(`PRAGMA incremental_vacuum(${INCREMENTAL_VACUUM_PAGES})`); }
    catch (error) { if (error.errcode !== 5) throw error; }
  }
}
