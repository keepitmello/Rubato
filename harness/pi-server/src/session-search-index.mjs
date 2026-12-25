// Derived data only. One source per transcript file or app thread, one FTS row per
// readable entry. Keep tool content out of both default MATCH and embedding inputs.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { blobToVector } from '../../msearch/src/store.mjs';

const INT8_TAG = 0xa8;
const HEADER = 5; // tag, then little-endian float32 scale
const BLOCK = 32;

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

function migrate(db) {
  if (db.prepare('PRAGMA user_version').get().user_version >= 3) return;
  let rewritten = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    // v0 predates NFC; v1 had one sample per source. v2 is already turn
    // based and only needs the vector representation changed.
    if (version < 2) db.exec("UPDATE sources SET stamp=''");
    if (version < 3) {
      db.function('pack_vector', blob => {
        if (!(blob instanceof Uint8Array) || blob.byteLength === 0 || blob.byteLength % 4 !== 0) return null;
        try {
          const vector = blobToVector(blob);
          return vector && packVector(vector);
        } catch { return null; }
      });
      rewritten = db.prepare('UPDATE embeddings SET vector=pack_vector(vector)').run().changes;
      db.exec('DELETE FROM embeddings WHERE vector IS NULL; PRAGMA user_version=3');
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  // Reclaim the overflow pages left by the old float32 blobs. A concurrent
  // reader may prevent compaction; the format upgrade is already durable.
  if (rewritten) {
    try { db.exec('VACUUM'); } catch (error) { if (error.errcode !== 5) throw error; }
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
  const db = new DatabaseSync(path.join(dir, 'session-search.sqlite'));
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS sources (
      key TEXT PRIMARY KEY, id TEXT NOT NULL, stamp TEXT NOT NULL, tools INTEGER NOT NULL,
      info TEXT NOT NULL, sample TEXT, hash TEXT, updated INTEGER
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
    END;`);
  try { migrate(db); } catch (error) { db.close(); throw error; }
  return db;
}

function list(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}
function transcripts(dir, items = list(dir)) {
  return items.filter(item => item.isFile() && item.name.endsWith('.jsonl')).map(item => path.join(dir, item.name));
}
// Match SessionFiles: root plus legacy cwd folders. Artifacts may themselves be JSONL.
function sessionFiles(dir) {
  const items = list(dir);
  const files = transcripts(dir, items);
  const names = new Set(files);
  for (const item of items) {
    if (!item.isDirectory()) continue;
    const folder = path.join(dir, item.name);
    if (folder.endsWith('-artifacts') && names.has(folder.replace(/-artifacts$/, '.jsonl'))) continue;
    files.push(...transcripts(folder));
  }
  return files;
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
    return { stamp: [st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':'), updatedAt: Number(st.mtimeMs) };
  } catch { return null; }
}

export async function refresh(db, { sessionsDir, stateDirs, appThreads, titleOf, readTranscript, readRecord, tools, liveSession }) {
  const old = new Map(db.prepare('SELECT key,id,stamp,tools FROM sources').all().map(s => [s.key, s]));
  const remove = db.prepare('DELETE FROM sources WHERE key=?');
  const add = db.prepare('INSERT INTO sources(key,id,stamp,tools,info,updated) VALUES(?,?,?,?,?,?)');
  const turn = db.prepare('INSERT INTO turns(source,first,last,sample,hash) VALUES(?,?,?,?,?)');
  const link = db.prepare('INSERT INTO entries(source,original,toolText,metadata) VALUES(?,?,?,?)');
  const insert = db.prepare('INSERT INTO messages(rowid,title,body,calls) VALUES(?,?,?,?)');
  let dirty = false;
  function changed(key, stamp) {
    const previous = old.get(key);
    if (previous?.stamp !== stamp || (tools && !previous.tools)) return true;
    old.delete(key);
    return false;
  }
  function replace(key, stamp, info, entries) {
    const { id, updatedAt, agent } = info;
    if (!id) return;
    dirty = true;
    if (old.delete(key)) remove.run(key);
    info.title = short(info.title).slice(0, 240) || null;
    const anchor = entries.find(e => e.role === 'user' && e.text) ?? entries.find(e => e.text);
    if (anchor) info.anchor = { entryId: anchor.entryId, role: anchor.role, at: anchor.at, snippet: short(anchor.text).slice(0, 240) };
    add.run(key, id, stamp, Number(tools), JSON.stringify(info), updatedAt);
    function index(title, text, calls, metadata) {
      const rowid = link.run(key, text || title, calls, JSON.stringify(metadata)).lastInsertRowid;
      insert.run(rowid, tokenize(title), tokenize(text), tokenize(calls));
      return rowid;
    }
    if (info.title && anchor) index(info.title, '', '', { ...info.anchor, role: 'title' });
    let title = info.title, question, answer;
    function flush() {
      if (!question && !answer) return;
      const sample = descriptor(title, question?.text, answer?.text);
      if (sample) turn.run(key, (question ?? answer).rowid, (answer ?? question).rowid, sample,
        createHash('sha256').update(sample).digest('hex'));
      title = question = answer = undefined;
    }
    for (const { text = '', calls = '', entryId, role, name, at } of entries) {
      if (!entryId || !(text || calls)) continue;
      const rowid = index('', text, calls, { entryId, role, name, at });
      if (agent || info.listed === false || !text) continue;
      if (role === 'user') { flush(); question = { rowid, text }; }
      if (role === 'assistant') answer = { rowid, text };
    }
    flush();
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    let liveApplied = false;
    for (const key of sessionFiles(sessionsDir)) {
      if (liveSession && key === liveSession.key) {
        liveApplied = true;
        if (!changed(key, liveSession.stamp)) continue;
        replace(key, liveSession.stamp, { id: liveSession.id, cwd: liveSession.cwd, title: liveSession.title, updatedAt: liveSession.updatedAt }, liveSession.entries);
        continue;
      }
      const file = stats(key);
      if (!file) continue;
      const previous = old.get(key);
      if (previous && !changed(key, JSON.stringify([file.stamp, titleOf(previous.id)]))) continue;
      const { id, cwd, title, entries } = readTranscript(key, tools);
      if (!id) continue;
      const name = titleOf(id);
      replace(key, JSON.stringify([file.stamp, name]), { id, cwd, title: name || title, updatedAt: file.updatedAt }, entries);
    }
    if (liveSession && !liveApplied) {
      if (changed(liveSession.key, liveSession.stamp)) {
        replace(liveSession.key, liveSession.stamp, { id: liveSession.id, cwd: liveSession.cwd, title: liveSession.title, updatedAt: liveSession.updatedAt }, liveSession.entries);
      }
    }
    for (const dir of stateDirs) {
      for (const { id, key } of agentFiles(dir)) {
        const file = stats(key);
        if (!file) continue;
        const recordFile = path.join(dir, 'tasks', `${id}.json`);
        const stamp = JSON.stringify([file.stamp, stats(recordFile)?.stamp]);
        if (!changed(key, stamp)) continue;
        const record = await readRecord(recordFile);
        if (record?.task_id !== id) continue;
        const { entries } = readTranscript(key, tools);
        replace(key, stamp, { id, agent: true, dir, cwd: path.dirname(path.dirname(dir)), title: record.task_summary || record.name || id,
          parent: record.parent_session_id, root: record.root_session_id, updatedAt: file.updatedAt }, entries);
      }
    }
    await appThreads?.indexThreads?.(({ key, ...info }, load) => {
      const stamp = JSON.stringify(info);
      if (!changed(key, stamp)) return;
      const entries = load();
      if (entries) replace(key, stamp, info, entries);
    }, tools);
    for (const key of old.keys()) remove.run(key);
    if (old.size || dirty) {
      db.exec('DELETE FROM embeddings WHERE hash NOT IN (SELECT hash FROM turns)');
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
