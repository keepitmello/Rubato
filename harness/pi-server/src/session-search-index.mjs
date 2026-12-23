// Derived data only. One source per transcript file or app thread, one FTS row per
// readable entry. Keep tool content out of both default MATCH and embedding inputs.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// FTS only finds candidate syllable sequences. Verify word boundaries against
// the original spacing, not against the lossy syllable stream.
export const tokenize = text => text.normalize('NFC').replace(/[가-힣]/gu, ' $& ');
const short = text => typeof text === 'string' ? text.normalize('NFC').replace(/\s+/g, ' ').trim() : '';

function representation(title, entries) {
  const turns = entries.filter(e => (e.role === 'user' || e.role === 'assistant') && e.text);
  const first = turns.find(e => e.role === 'user');
  const samples = new Set([first, turns[0], turns[Math.floor(turns.length / 2)],
    turns.findLast(e => e.role === 'user'), turns.findLast(e => e.role === 'assistant')]);
  const parts = new Set([title]);
  for (const entry of samples) if (entry) parts.add(short(entry.text).slice(0, entry === first ? 480 : 230));
  return [...parts].filter(Boolean).join('\n').slice(0, 1500);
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
    CREATE TABLE IF NOT EXISTS entries (
      rowid INTEGER PRIMARY KEY, source TEXT REFERENCES sources(key) ON DELETE CASCADE,
      original TEXT, toolText TEXT, metadata TEXT
    );
    CREATE INDEX IF NOT EXISTS entries_source ON entries(source);
    CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(
      title, body, calls, content='', contentless_delete=1,
      tokenize="unicode61 remove_diacritics 0 tokenchars '_'"
    );
    CREATE TRIGGER IF NOT EXISTS remove_message AFTER DELETE ON entries BEGIN
      DELETE FROM messages WHERE rowid=old.rowid;
    END;`);
  // The first prototype indexed decomposed Hangul as unrelated Jamo tokens.
  if (db.prepare('PRAGMA user_version').get().user_version === 0) {
    db.exec("UPDATE sources SET stamp=''; PRAGMA user_version=1");
  }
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

export async function refresh(db, { sessionsDir, stateDirs, appThreads, titleOf, readTranscript, readRecord, tools }) {
  const old = new Map(db.prepare('SELECT key,id,stamp,tools FROM sources').all().map(s => [s.key, s]));
  const remove = db.prepare('DELETE FROM sources WHERE key=?');
  const add = db.prepare('INSERT INTO sources VALUES(?,?,?,?,?,?,?,?)');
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
    const sample = !agent && info.listed !== false && anchor ? representation(info.title, entries) : null;
    const hash = sample ? createHash('sha256').update(sample).digest('hex') : null;
    add.run(key, id, stamp, Number(tools), JSON.stringify(info), sample, hash, updatedAt);
    function index(title, text, calls, metadata) {
      const rowid = link.run(key, text || title, calls, JSON.stringify(metadata)).lastInsertRowid;
      insert.run(rowid, tokenize(title), tokenize(text), tokenize(calls));
    }
    if (info.title && anchor) index(info.title, '', '', { ...info.anchor, role: 'title' });
    for (const { text = '', calls = '', entryId, role, name, at } of entries) {
      if (entryId && (text || calls)) index('', text, calls, { entryId, role, name, at });
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const key of sessionFiles(sessionsDir)) {
      const file = stats(key);
      if (!file) continue;
      const previous = old.get(key);
      if (previous && !changed(key, JSON.stringify([file.stamp, titleOf(previous.id)]))) continue;
      const { id, cwd, title, entries } = readTranscript(key, tools);
      if (!id) continue;
      const name = titleOf(id);
      replace(key, JSON.stringify([file.stamp, name]), { id, cwd, title: name || title, updatedAt: file.updatedAt }, entries);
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
      db.exec('DELETE FROM embeddings WHERE hash NOT IN (SELECT hash FROM sources WHERE hash IS NOT NULL)');
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
