// The local index: one SQLite file (Node's built-in node:sqlite) holding the chunks, an FTS5 table
// for BM25, the embedding vectors as float32 blobs, and two caches (chunk embeddings by content
// hash, query embeddings by text). Nothing here talks to the network.

import { mkdirSync } from 'node:fs';
import path from 'node:path';

let sqlite = null;

/** node:sqlite, loaded once. Node 22 printed an ExperimentalWarning on load; keep it off stderr. */
export async function loadSqlite() {
  if (sqlite) return sqlite;
  const original = process.emitWarning;
  process.emitWarning = (warning, ...rest) => {
    const text = typeof warning === 'string' ? warning : warning?.message;
    if (/SQLite/i.test(String(text))) return;
    return original.call(process, warning, ...rest);
  };
  try {
    sqlite = await import('node:sqlite');
  } finally {
    process.emitWarning = original;
  }
  return sqlite;
}

export const SCHEMA_VERSION = '1';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files (
  ns TEXT NOT NULL, rel TEXT NOT NULL, fingerprint TEXT NOT NULL, stat TEXT NOT NULL DEFAULT '',
  retry_after INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ns, rel)
);
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY,
  ns TEXT NOT NULL, key TEXT NOT NULL, rel TEXT NOT NULL, file_path TEXT NOT NULL,
  title TEXT NOT NULL, description TEXT NOT NULL, section TEXT NOT NULL, content TEXT NOT NULL,
  chunk_idx TEXT NOT NULL, mtime REAL NOT NULL, meta TEXT NOT NULL,
  vector BLOB, norm REAL, input_hash TEXT,
  UNIQUE (ns, key)
);
CREATE INDEX IF NOT EXISTS chunks_ns_rel ON chunks (ns, rel);
CREATE TABLE IF NOT EXISTS probes (
  id INTEGER PRIMARY KEY,
  ns TEXT NOT NULL, rel TEXT NOT NULL, chunk_id INTEGER NOT NULL, text TEXT NOT NULL,
  vector BLOB NOT NULL, norm REAL NOT NULL, input_hash TEXT
);
CREATE INDEX IF NOT EXISTS probes_ns_rel ON probes (ns, rel);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5 (body, tokenize = 'unicode61 remove_diacritics 0');
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vocab USING fts5vocab (chunks_fts, 'row');
CREATE TABLE IF NOT EXISTS intent_files (
  ns TEXT NOT NULL, path TEXT NOT NULL, fingerprint TEXT NOT NULL, stat TEXT NOT NULL DEFAULT '',
  retry_after INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ns, path)
);
CREATE TABLE IF NOT EXISTS intent_chunks (
  id INTEGER PRIMARY KEY,
  ns TEXT NOT NULL, key TEXT NOT NULL, path TEXT NOT NULL, root_id TEXT NOT NULL,
  intent_id TEXT NOT NULL, status TEXT NOT NULL, revision TEXT NOT NULL, updated TEXT NOT NULL,
  superseded_by TEXT NOT NULL, title TEXT NOT NULL, section TEXT NOT NULL, content TEXT NOT NULL,
  chunk_idx TEXT NOT NULL, part TEXT NOT NULL, vector BLOB, norm REAL, input_hash TEXT,
  UNIQUE (ns, key)
);
CREATE INDEX IF NOT EXISTS intent_chunks_ns_root ON intent_chunks (ns, root_id);
CREATE TABLE IF NOT EXISTS embedding_cache (
  model TEXT NOT NULL, hash TEXT NOT NULL, vector BLOB NOT NULL, PRIMARY KEY (model, hash)
);
CREATE TABLE IF NOT EXISTS query_cache (
  model TEXT NOT NULL, text TEXT NOT NULL, vector BLOB NOT NULL, used_at INTEGER NOT NULL,
  PRIMARY KEY (model, text)
);
`;

export function vectorToBlob(vector) {
  const array = vector instanceof Float32Array ? vector : Float32Array.from(vector);
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

export function blobToVector(blob) {
  if (!blob || blob.byteLength === 0) return null;
  if (blob.byteOffset % 4 === 0) return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
  return new Float32Array(Uint8Array.from(blob).buffer);
}

export function vectorNorm(vector) {
  let sum = 0;
  for (let i = 0; i < vector.length; i += 1) sum += vector[i] * vector[i];
  return Math.sqrt(sum);
}

/** Cosine distance (1 - cosine similarity), the same number RediSearch's COSINE metric reports. */
export function cosineDistance(a, aNorm, b, bNorm) {
  if (!a || !b || a.length !== b.length || !aNorm || !bNorm) return 1;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  return 1 - dot / (aNorm * bNorm);
}

export class Store {
  constructor(db, ns, file) {
    this.db = db;
    this.ns = ns;
    this.file = file;
    this.statements = new Map();
  }

  prepare(sql) {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  all(sql, ...params) { return this.prepare(sql).all(...params); }
  get(sql, ...params) { return this.prepare(sql).get(...params); }
  run(sql, ...params) { return this.prepare(sql).run(...params); }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  close() {
    this.statements.clear();
    try { this.db.close(); } catch {}
  }

  // ── memory files and chunks ──────────────────────────────────────────────

  fileStates() {
    const out = new Map();
    for (const row of this.all('SELECT rel, fingerprint, stat, retry_after FROM files WHERE ns = ?', this.ns)) out.set(row.rel, row);
    return out;
  }

  removeFile(rel) {
    const ids = this.all('SELECT id FROM chunks WHERE ns = ? AND rel = ?', this.ns, rel).map((row) => row.id);
    for (const id of ids) this.run('DELETE FROM chunks_fts WHERE rowid = ?', id);
    this.run('DELETE FROM chunks WHERE ns = ? AND rel = ?', this.ns, rel);
    this.run('DELETE FROM probes WHERE ns = ? AND rel = ?', this.ns, rel);
    this.run('DELETE FROM files WHERE ns = ? AND rel = ?', this.ns, rel);
    return ids.length;
  }

  /** Replace one file's chunks. `rows` carry their lexical text in `body` and their vector. */
  writeFile(rel, fingerprint, stat, rows, retryAfter = 0, probes = []) {
    this.removeFile(rel);
    const ids = new Map();
    for (const row of rows) {
      const vector = row.vector ? Float32Array.from(row.vector) : null;
      const result = this.run(
        `INSERT INTO chunks (ns, key, rel, file_path, title, description, section, content, chunk_idx, mtime, meta, vector, norm, input_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        this.ns, row.key, rel, row.filePath, row.title, row.description, row.section, row.content, row.chunkIdx,
        row.mtime, row.meta, vector ? vectorToBlob(vector) : null, vector ? vectorNorm(vector) : null, row.inputHash ?? null,
      );
      this.run('INSERT INTO chunks_fts (rowid, body) VALUES (?, ?)', result.lastInsertRowid, row.body);
      ids.set(row.key, result.lastInsertRowid);
    }
    for (const probe of probes) {
      const chunkId = ids.get(probe.parentKey);
      if (chunkId === undefined || !probe.vector) continue;
      const vector = Float32Array.from(probe.vector);
      this.run('INSERT INTO probes (ns, rel, chunk_id, text, vector, norm, input_hash) VALUES (?, ?, ?, ?, ?, ?, ?)',
        this.ns, rel, chunkId, probe.text, vectorToBlob(vector), vectorNorm(vector), probe.inputHash ?? null);
    }
    this.run('INSERT OR REPLACE INTO files (ns, rel, fingerprint, stat, retry_after) VALUES (?, ?, ?, ?, ?)', this.ns, rel, fingerprint, stat, retryAfter);
  }

  updateFileStat(rel, stat) {
    this.run('UPDATE files SET stat = ? WHERE ns = ? AND rel = ?', stat, this.ns, rel);
  }

  clearMemory() {
    for (const { rel } of this.all('SELECT rel FROM files WHERE ns = ?', this.ns)) this.removeFile(rel);
    // Chunks without a file row (an interrupted write) go too.
    for (const { id } of this.all('SELECT id FROM chunks WHERE ns = ?', this.ns)) this.run('DELETE FROM chunks_fts WHERE rowid = ?', id);
    this.run('DELETE FROM chunks WHERE ns = ?', this.ns);
    this.run('DELETE FROM probes WHERE ns = ?', this.ns);
  }

  setMeta(rel, section, flag) {
    return this.run('UPDATE chunks SET meta = ? WHERE ns = ? AND rel = ? AND section = ? AND meta != ?', flag, this.ns, rel, section, flag).changes;
  }

  chunkCount() {
    return this.get('SELECT count(*) AS n FROM chunks WHERE ns = ?', this.ns).n;
  }

  fileCount() {
    return this.get('SELECT count(*) AS n FROM files WHERE ns = ?', this.ns).n;
  }

  /** Store ids (first path segment of rel) that have indexed chunks. */
  indexedScopes() {
    const found = new Set();
    for (const { rel } of this.all('SELECT DISTINCT rel FROM chunks WHERE ns = ?', this.ns)) found.add(rel.split('/', 1)[0]);
    return [...found].sort();
  }

  /** BM25 over the lexical text. Higher is better (FTS5's bm25() is negated). */
  bm25(match, limit) {
    return this.all(
      `SELECT c.id, c.key, c.rel, c.title, c.description, c.section, c.content, c.mtime, c.meta, -bm25(chunks_fts) AS score
       FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid
       WHERE chunks_fts MATCH ? AND c.ns = ?
       ORDER BY bm25(chunks_fts) LIMIT ?`,
      match, this.ns, limit,
    );
  }

  /** How many files (not chunks) in this namespace match an FTS5 expression. */
  documentFrequency(match) {
    return this.get(
      'SELECT count(DISTINCT c.rel) AS n FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid WHERE chunks_fts MATCH ? AND c.ns = ?',
      match, this.ns,
    ).n;
  }

  vocabulary(minLength, maxLength) {
    return this.all('SELECT term FROM chunks_vocab WHERE length(term) BETWEEN ? AND ?', minLength, maxLength).map((row) => row.term);
  }

  /** Every chunk vector in this namespace, for an exact nearest-neighbour scan. */
  vectors() {
    return this.all(
      'SELECT id, key, rel, title, description, section, content, mtime, meta, vector, norm FROM chunks WHERE ns = ? AND vector IS NOT NULL',
      this.ns,
    );
  }

  /** Symptom lines measured on their own; each points at the chunk it stands for. */
  probeVectors() {
    return this.all('SELECT chunk_id, vector, norm FROM probes WHERE ns = ?', this.ns);
  }

  // ── embedding caches ─────────────────────────────────────────────────────

  cachedEmbedding(model, hash) {
    const row = this.get('SELECT vector FROM embedding_cache WHERE model = ? AND hash = ?', model, hash);
    return row ? blobToVector(row.vector) : null;
  }

  cacheEmbedding(model, hash, vector) {
    this.run('INSERT OR REPLACE INTO embedding_cache (model, hash, vector) VALUES (?, ?, ?)', model, hash, vectorToBlob(Float32Array.from(vector)));
  }

  /** Drop cached chunk embeddings no stored chunk (of any channel in this file) uses any more. */
  pruneEmbeddingCache() {
    return this.run(`DELETE FROM embedding_cache WHERE hash NOT IN (
      SELECT input_hash FROM chunks WHERE input_hash IS NOT NULL
      UNION SELECT input_hash FROM probes WHERE input_hash IS NOT NULL
      UNION SELECT input_hash FROM intent_chunks WHERE input_hash IS NOT NULL)`).changes;
  }

  cachedQuery(model, text) {
    const row = this.get('SELECT vector FROM query_cache WHERE model = ? AND text = ?', model, text);
    if (!row) return null;
    try { this.run('UPDATE query_cache SET used_at = ? WHERE model = ? AND text = ?', Date.now(), model, text); } catch {}
    return blobToVector(row.vector);
  }

  cacheQuery(model, text, vector, keep = 2000) {
    this.run('INSERT OR REPLACE INTO query_cache (model, text, vector, used_at) VALUES (?, ?, ?, ?)', model, text, vectorToBlob(Float32Array.from(vector)), Date.now());
    this.run('DELETE FROM query_cache WHERE rowid IN (SELECT rowid FROM query_cache ORDER BY used_at DESC LIMIT -1 OFFSET ?)', keep);
  }
}

/** Open (and create) the index for this channel. */
export async function openStore(config, { readonly = false } = {}) {
  const { DatabaseSync } = await loadSqlite();
  if (!readonly) mkdirSync(path.dirname(config.dbPath), { recursive: true });
  const db = new DatabaseSync(config.dbPath, readonly ? { readOnly: true } : {});
  db.exec('PRAGMA busy_timeout = 15000');
  if (!readonly) {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec(SCHEMA);
    db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('schema', SCHEMA_VERSION);
  }
  return new Store(db, config.channelKey, config.dbPath);
}
