import { randomUUID } from 'node:crypto';
import { SCHEDULED_AGY_ENTRY, scheduledAgy } from './scheduled-agy.mjs';
import { watch } from 'node:fs';
import { link, mkdir, open, readdir, realpath, rename, rm, stat, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { SessionNotFoundError, SessionAmbiguousError } from '@earendil-works/pi-server';
import { readSessionMetadataFrom, SESSION_METADATA_VERSION } from './session-metadata.mjs';
import { TITLE_ENTRY } from '../../pi-runtime/features/session-title/session-title.mjs';
import { SYSTEM_PROMPT_REPLACEMENT_ENTRY } from '../../pi-runtime/features/session-prompt/patches.mjs';
import { receivedRow, threadMessage, threadPage } from './thread-history.mjs';
import { PayloadTooLargeError } from './wire.mjs';
import { COMPANION_ENTRY } from '../../companion/companion.mjs';
import { readLeadRole, SYSTEM_PROMPT_LIMIT } from '../../rubato-pi/src/prompt-sources.mjs';
import { LEAD_ROLE_ENTRY_TYPE } from '../../pi-runtime/features/prompt-rules/role-prompt.mjs';
import { ARCHIVE_SUFFIX } from './session-archive.mjs';

const fingerprint = (stats) => [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs, stats.mode].join(':');
const newestFirst = (a, b) => b.modifiedAt - a.modifiedAt;
/** The live branch ending at the last of `entries`: each entry's parent, back to the first one `entries` lacks. */
const activeBranch = (entries) => {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch = [];
  const seen = new Set();
  let entry = entries.at(-1);
  while (entry && !seen.has(entry.id)) {
    seen.add(entry.id); branch.push(entry); entry = byId.get(entry.parentId);
  }
  return branch.reverse();
};
const branchMessages = (branch) => branch.flatMap((entry) => {
  if (entry.type === 'message') return [{ entryId: entry.id, ...entry.message }];
  const received = receivedRow(entry);
  return received ? [received] : [];
});
/** How much of a conversation file one read from its end takes. */
const TAIL_CHUNK = 1024 * 1024;
/**
 * The entries of `file` written at or after `since` (epoch ms), in file order, read from the end
 * back to the first older one: the file only grows, so they are its last lines. Null when the file
 * is not in Pi's `version` format, whose entries need its migration, which works on the whole file.
 */
async function entriesSince(file, since, version) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const entries = [];
    let end = size;
    let rest = Buffer.alloc(0);
    let header;
    // A line is whole once the newline before it is read; a newline byte never sits inside a UTF-8 character.
    const take = (bytes) => {
      const line = bytes.toString('utf8').trim();
      if (!line) return true;
      let entry;
      try { entry = JSON.parse(line); } catch { return true; } // Pi's reader skips a malformed line too
      if (entry.type === 'session') { header = entry; return false; }
      if (Date.parse(entry.timestamp) < since) return false;
      entries.push(entry);
      return true;
    };
    let going = true;
    while (going && end > 0) {
      const start = Math.max(0, end - TAIL_CHUNK);
      const chunk = Buffer.alloc(end - start);
      await handle.read(chunk, 0, chunk.length, start);
      let buffer = Buffer.concat([chunk, rest]);
      end = start;
      let cut;
      while (going && (cut = buffer.lastIndexOf(0x0a)) >= 0) {
        going = take(buffer.subarray(cut + 1));
        buffer = buffer.subarray(0, cut);
      }
      rest = buffer;
    }
    if (going) take(rest);
    if (!header) {
      // The window reached back past the header's line only when the read stopped early; read the first line.
      const first = Buffer.alloc(Math.min(size, 4096));
      await handle.read(first, 0, first.length, 0);
      try { header = JSON.parse(first.toString('utf8').split('\n')[0]); } catch { header = undefined; }
    }
    if (header?.type !== 'session' || header.version !== version) return null;
    return entries.reverse();
  } finally { await handle.close(); }
}
// One cap across all cwd folders, rather than Pi's per-folder cap multiplied
// by the number of folders. Concurrent list/resolve calls share the same scan.
async function mapFiles(items, read) {
  const result = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(10, items.length) }, async () => {
    while (next < items.length) { const i = next++; result[i] = await read(items[i]); }
  }));
  return result;
}

/** The folder beside a conversation file that holds its tool output and other artifacts. */
const ARTIFACTS_SUFFIX = '-artifacts';

/** A replacement prompt larger than this is refused rather than sent on every request. */
export { SYSTEM_PROMPT_LIMIT };
const shortText = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit ? value.trim() : undefined;

function replacementEntry(input) {
  const text = typeof input === 'object' ? input.text : undefined;
  if (typeof text !== 'string' || !text.trim()) throw new TypeError('systemPrompt.text must be a non-empty string');
  if (text.length > SYSTEM_PROMPT_LIMIT) throw new TypeError(`systemPrompt.text exceeds ${SYSTEM_PROMPT_LIMIT} characters`);
  const label = shortText(input.label, 200);
  const source = shortText(input.source, 4096);
  return { value: text, ...(label ? { label } : {}), ...(source ? { source } : {}), createdAt: new Date().toISOString() };
}

const INDEX_FORMAT = 1;
// JSON has no NaN, Infinity or -0, and legacy sessions do produce NaN dates. A listing read
// back from the index must sort exactly like a fresh parse. The two date fields are always
// numbers in parsed metadata, so in the index a string there is one of those values spelled
// out. Every other field is copied as parsed; a header may hold any JSON at all.
const DATE_FIELDS = ['createdAt', 'modifiedAt'];
const SPECIAL_NUMBERS = new Set(['NaN', 'Infinity', '-Infinity', '-0']);
const encodeDates = (metadata) => {
  if (!metadata) return metadata;
  const copy = { ...metadata };
  for (const field of DATE_FIELDS) {
    const value = copy[field];
    if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) copy[field] = Object.is(value, -0) ? '-0' : String(value);
  }
  return copy;
};
// Undefined when a field holds anything that encodeDates could not have written.
const decodeDates = (metadata) => {
  if (!metadata) return metadata;
  const copy = { ...metadata };
  for (const field of DATE_FIELDS) {
    const value = copy[field];
    if (typeof value === 'string' && SPECIAL_NUMBERS.has(value)) copy[field] = Number(value);
    else if (typeof value !== 'number') return undefined;
  }
  return copy;
};

/** A view of existing Pi JSONL files, not a second conversation database.
 *
 * Reading every file's metadata means parsing every line of every session (2.1 GB on the
 * maintainer's machine, six seconds), and an engine restart used to pay that before its
 * socket opened. With `indexPath` the per-file results are saved and the next process starts
 * from them. A saved entry is used only while its file keeps the exact fingerprint it was
 * parsed at — the same rule the in-memory cache follows — so the index can be old but never
 * wrong: a changed, new or missing file is parsed or dropped as if there were no index. An
 * index that is absent, unreadable or from another reader version is ignored.
 */
export class SessionFiles {
  #cache = new Map();
  // How far each file was read in this process, so a file that grew is read from there
  // (session-metadata.mjs readSessionMetadataFrom). Not saved: a restart reads a changed file once.
  #progress = new Map();
  #touched = new Map();
  #refreshing;
  #index;
  #indexLoad;
  #dirty = false;
  #savedOnce = false;
  #saveTimer;
  #saving = Promise.resolve();
  #closed = false;
  #canonicalRoot;
  #watcher;
  #watching = false;
  #dirtyFiles = new Set();
  #needsFullScan = true;
  #lastFullScanAt = 0;
  #fullScanIntervalMs;
  #rootMtimeNs = null;
  #rootFiles = new Set();
  #recordsByFile = new Map();
  #byId = new Map();
  #lastRecords;
  #listingRevision = 0;
  constructor(root, { SessionManager, indexPath, saveIntervalMs = 30000, fullScanIntervalMs = 600000, onError = () => {} } = {}) {
    if (!path.isAbsolute(root)) throw new TypeError('sessionsDir must be absolute');
    if (indexPath !== undefined && !path.isAbsolute(indexPath)) throw new TypeError('indexPath must be absolute');
    this.root = path.resolve(root);
    this.SessionManager = SessionManager;
    this.#fullScanIntervalMs = fullScanIntervalMs;
    this.#index = indexPath ? { path: indexPath, saveIntervalMs, onError } : undefined;
  }
  #stopWatch() {
    this.#watching = false;
    if (!this.#watcher) return;
    try { this.#watcher.close(); } catch { /* closing */ }
    this.#watcher = undefined;
  }
  /**
   * Watches the sessions root so background polling (`poll()`) only stats files that changed,
   * rather than re-reading every folder and statting thousands of untouched JSONL files every 2 s.
   * Falls back to full scans on platforms or filesystems where recursive watch is unavailable.
   */
  async startWatch() {
    if (this.#closed || this.#watcher) return this.#watching;
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const canonicalRoot = await realpath(this.root);
      this.#canonicalRoot = canonicalRoot;
      const watcher = watch(canonicalRoot, { recursive: true }, (_eventType, filename) => {
        if (!filename || typeof filename !== 'string') { this.#needsFullScan = true; return; }
        const parts = filename.split(path.sep);
        const first = parts[0];
        if (first && first.endsWith(ARTIFACTS_SUFFIX)) return;
        if (parts.length > 2) return;
        // Rotated segments share the live session ID; only the sibling live file belongs in the directory.
        if (parts.length === 2 && first.endsWith(ARCHIVE_SUFFIX) &&
            this.#rootFiles.has(path.join(canonicalRoot, first.slice(0, -ARCHIVE_SUFFIX.length) + '.jsonl'))) return;
        const base = parts[parts.length - 1];
        if (base && base.startsWith('.')) return;
        if (filename.endsWith('.jsonl')) {
          this.#dirtyFiles.add(path.join(canonicalRoot, filename));
          if (this.#dirtyFiles.size > 200) this.#needsFullScan = true;
          return;
        }
        // An AGY turn's live sidecar (companion-agy.mjs) is rewritten many times a turn and is no session.
        if (filename.endsWith('.tmp') || filename.endsWith('.live.json')) return;
        this.#needsFullScan = true;
      });
      watcher.on('error', () => { this.#stopWatch(); this.#needsFullScan = true; });
      watcher.unref?.();
      this.#watcher = watcher;
      this.#watching = true;
    } catch {
      this.#stopWatch();
    }
    return this.#watching;
  }
  #remember(file, entry) { this.#cache.set(file, entry); this.#dirty = true; }
  #forget(file) { this.#progress.delete(file); if (this.#cache.delete(file)) this.#dirty = true; }
  async #loadIndex(canonicalRoot) {
    if (!this.#index) return;
    let saved;
    try { saved = JSON.parse(await readFile(this.#index.path, 'utf8')); }
    catch { return; } // Missing or corrupt: this scan parses everything, as without an index.
    if (saved?.format !== INDEX_FORMAT || saved.metadataVersion !== SESSION_METADATA_VERSION ||
        saved.root !== canonicalRoot || !Array.isArray(saved.entries)) return;
    const entries = [];
    for (const entry of saved.entries) {
      const [file, key, stored] = Array.isArray(entry) ? entry : [];
      const shaped = Array.isArray(entry) && entry.length === 3 && typeof file === 'string' && file.startsWith(canonicalRoot + path.sep) &&
        typeof key === 'string' && (stored === null || (typeof stored === 'object' && !Array.isArray(stored) && stored.file === file));
      const metadata = shaped ? decodeDates(stored) : undefined;
      if (metadata === undefined) return; // One malformed entry means the file is not what we wrote; trust none of it.
      entries.push([file, key, metadata]);
    }
    for (const [file, key, metadata] of entries) if (!this.#cache.has(file)) this.#cache.set(file, { key, metadata });
  }
  // The first save follows the first scan, so a crash soon after start still leaves an index.
  // Later changes (a live conversation appends every turn) are saved at most once per interval;
  // whatever the last save missed is only parsed again, never misreported.
  #scheduleSave() {
    if (!this.#index || !this.#dirty || this.#saveTimer || this.#closed) return;
    if (!this.#savedOnce) { void this.#save(); return; }
    this.#saveTimer = setTimeout(() => { this.#saveTimer = undefined; void this.#save(); }, this.#index.saveIntervalMs);
    this.#saveTimer.unref?.();
  }
  #save() {
    this.#saving = this.#saving.then(async () => {
      if (!this.#index || !this.#dirty) return;
      this.#dirty = false;
      this.#savedOnce = true;
      const temporary = `${this.#index.path}.${randomUUID()}.tmp`;
      try {
        const body = JSON.stringify({ format: INDEX_FORMAT, metadataVersion: SESSION_METADATA_VERSION, root: await realpath(this.root),
          entries: [...this.#cache].map(([file, { key, metadata }]) => [file, key, encodeDates(metadata)]) });
        await mkdir(path.dirname(this.#index.path), { recursive: true, mode: 0o700 });
        // Written beside the index and renamed over it: a reader sees the old index or the new one.
        await writeFile(temporary, body, { mode: 0o600, flag: 'wx' });
        await rename(temporary, this.#index.path);
      } catch (error) {
        this.#dirty = true;
        await rm(temporary, { force: true }).catch(() => {});
        try { this.#index.onError(error); } catch { /* reporting must not break listing */ }
      }
    });
    return this.#saving;
  }
  /** Writes the index now if anything changed since the last save. */
  flush() {
    clearTimeout(this.#saveTimer); this.#saveTimer = undefined;
    return this.#save();
  }
  /** Saves the index one last time; later scans no longer schedule saves. */
  async close() {
    this.#closed = true;
    this.#stopWatch();
    await this.flush();
  }
  #fullScan() {
    return this.#refreshing ??= this.#scan().finally(() => { this.#refreshing = undefined; });
  }
  async list() {
    const records = await this.#fullScan();
    // Callers must not mutate cached metadata or a concurrent caller's result.
    return records.map((record) => ({ ...record }));
  }
  /**
   * Background poll used by the host timer. When `startWatch()` is active and no files changed
   * since the last scan, returns `{ changed: false }` with zero filesystem calls. When specific
   * `.jsonl` files changed, stats only those files. Falls back to a full scan on structural
   * changes or after `fullScanIntervalMs`.
   */
  async poll({ full = false, copy = true } = {}) {
    // A resolve/transcript call can consume watcher changes without publishing them.
    // Return the revision of the actual rows, not just whether this poll did work.
    const result = changed => ({ changed, revision: this.#listingRevision, records: copy ? this.#lastRecords.map(r => ({ ...r })) : undefined });
    if (this.#refreshing) {
      await this.#refreshing;
      return result(true);
    }
    const canIncremental = this.#watching && this.#lastRecords !== undefined && !this.#needsFullScan
      && (Date.now() - this.#lastFullScanAt) < this.#fullScanIntervalMs;
    if (full || !canIncremental) {
      await this.#fullScan();
      return result(true);
    }
    // Single stat on the root dir catches hardlink unlinks / creations even if macOS FSEvents drops them.
    if (this.#canonicalRoot) {
      const rootInfo = await stat(this.#canonicalRoot, { bigint: true }).catch(() => undefined);
      if (!rootInfo) {
        await this.#fullScan();
        return result(true);
      }
      if (rootInfo.mtimeNs !== this.#rootMtimeNs) {
        this.#rootMtimeNs = rootInfo.mtimeNs;
        const entries = await readdir(this.#canonicalRoot, { withFileTypes: true }).catch(() => undefined);
        if (!entries) {
          await this.#fullScan();
          return result(true);
        }
        const currentRootFiles = new Set();
        for (const entry of entries) {
          if (entry.name.endsWith('.jsonl')) {
            const full = path.join(this.#canonicalRoot, entry.name);
            currentRootFiles.add(full);
            if (!this.#rootFiles.has(full)) this.#dirtyFiles.add(full);
          }
        }
        for (const prev of this.#rootFiles) {
          if (!currentRootFiles.has(prev)) this.#dirtyFiles.add(prev);
        }
        this.#rootFiles = currentRootFiles;
      }
    }
    if (this.#dirtyFiles.size === 0) {
      return result(false);
    }
    let changed = false;
    await (this.#refreshing ??= this.#incrementalScan().then((res) => {
      changed = res.changed;
      return res.records;
    }).finally(() => { this.#refreshing = undefined; }));
    return result(changed);
  }
  /**
   * When the file was last written, as the latest scan saw it (epoch ms). Pi's listing has
   * no such field, so it stays beside the metadata: a warmer's cache refresh writes the file
   * without adding a message, which `modifiedAt` does not count.
   */
  touchedAt(file) { return this.#touched.get(file); }
  async #read(file, canonicalRoot, seen, canonical = false) {
    try {
      // A plain file listed in a folder already given by its real path needs no realpath(), which
      // walks every component of the path and was most of a scan's cost.
      if (!canonical) file = await realpath(file);
      if (!file.startsWith(canonicalRoot + path.sep)) return null;
      const before = await stat(file, { bigint: true });
      if (!before.isFile()) return null;
      seen?.add(file);
      this.#touched.set(file, Number(before.mtimeMs));
      const key = fingerprint(before);
      const cached = this.#cache.get(file);
      if (cached?.key === key) return cached.metadata;
      const known = this.#progress.get(file);
      const { metadata, progress } = await readSessionMetadataFrom(file, before,
        known?.dev === before.dev && known.ino === before.ino ? known : undefined);
      const after = await stat(file, { bigint: true });
      // Bound the read at its starting size. An append/replace during parsing
      // must never validate a cache entry for bytes we did not actually parse.
      const unchangedPath = await realpath(file) === file;
      if (key === fingerprint(after) && unchangedPath) this.#remember(file, { key, metadata });
      else this.#forget(file);
      if (before.dev !== after.dev || before.ino !== after.ino || !unchangedPath) return null;
      // What was read stays read even when the file grew meanwhile: the next scan continues from it.
      if (progress) this.#progress.set(file, { ...progress, dev: before.dev, ino: before.ino });
      else this.#progress.delete(file);
      return metadata;
    } catch {
      this.#forget(file);
      return null; // Same per-file error isolation as Pi discovery; retry next scan.
    }
  }
  async #incrementalScan() {
    const dirty = [...this.#dirtyFiles];
    this.#dirtyFiles.clear();
    const canonicalRoot = this.#canonicalRoot ?? await realpath(this.root);
    await (this.#indexLoad ??= this.#loadIndex(canonicalRoot));
    let changed = false;
    await mapFiles(dirty, async (file) => {
      const prevKey = this.#cache.get(file)?.key;
      const hadRecord = this.#recordsByFile.has(file);
      const metadata = await this.#read(file, canonicalRoot, undefined, false);
      if (metadata) {
        const nextKey = this.#cache.get(metadata.file)?.key;
        if (!hadRecord || prevKey !== nextKey) changed = true;
        this.#recordsByFile.set(metadata.file, metadata);
      } else if (hadRecord) {
        changed = true;
        this.#recordsByFile.delete(file);
        this.#touched.delete(file);
      }
    });
    if (!changed) return { changed: false, records: this.#lastRecords };
    this.#scheduleSave();
    const sorted = [...this.#recordsByFile.values()].sort(newestFirst);
    this.#listingRevision++;
    this.#indexRecords(sorted);
    return { changed: true, records: sorted };
  }
  #indexRecords(sorted) {
    this.#lastRecords = sorted;
    this.#byId.clear();
    for (const row of sorted) this.#byId.set(row.id, this.#byId.has(row.id) ? null : row);
  }
  async #scan() {
    // Events arriving while this pass awaits disk must survive for the next poll.
    this.#dirtyFiles.clear();
    this.#needsFullScan = false;
    try { return await this.#scanRoot(); }
    catch (error) { this.#needsFullScan = true; throw error; }
  }
  async #scanRoot() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const entries = await readdir(this.root, { withFileTypes: true });
    // A conversation's artifacts folder (`<name>-artifacts` beside `<name>.jsonl`) never holds a
    // conversation. Listing every one of them on each scan (about 1,500, every 2 s) was most of
    // the engine's CPU; only Pi's older per-cwd folders hold conversations.
    const names = new Set(entries.map((entry) => entry.name));
    const artifacts = (name) => name.endsWith(ARTIFACTS_SUFFIX) && names.has(`${name.slice(0, -ARTIFACTS_SUFFIX.length)}.jsonl`);
    const archives = (name) => name.endsWith(ARCHIVE_SUFFIX) && names.has(`${name.slice(0, -ARCHIVE_SUFFIX.length)}.jsonl`);
    const canonicalRoot = await realpath(this.root);
    this.#canonicalRoot = canonicalRoot;
    this.#rootMtimeNs = (await stat(canonicalRoot, { bigint: true }).catch(() => undefined))?.mtimeNs ?? null;
    const rootGroup = entries.filter((entry) => entry.name.endsWith('.jsonl'))
      .sort((x, y) => y.name.localeCompare(x.name))
      .map((entry) => ({ file: path.join(canonicalRoot, entry.name), canonical: entry.isFile() }));
    this.#rootFiles = new Set(rootGroup.map((item) => item.file));
    // Folders by real path: only subfolders (root entries were already read above).
    const subfolders = entries
      .filter((entry) => entry.isDirectory() && !artifacts(entry.name) && !archives(entry.name))
      .map((entry) => path.join(canonicalRoot, entry.name));
    await (this.#indexLoad ??= this.#loadIndex(canonicalRoot));
    const subGroups = await mapFiles(subfolders, async (dir) => {
      try { return (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.name.endsWith('.jsonl'))
        // Pi 1.0 lists each folder newest-name-first before its stable date sort, which decides ties.
        .sort((x, y) => y.name.localeCompare(x.name)).map((entry) => ({ file: path.join(dir, entry.name), canonical: entry.isFile() })); }
      catch { return []; }
    });
    const groups = [rootGroup, ...subGroups];
    const present = new Set();
    const loaded = await mapFiles(groups.flat(), ({ file, canonical }) => this.#read(file, canonicalRoot, present, canonical));
    // Preserve Pi's per-folder sort followed by the aggregate sort, including
    // legacy invalid dates (NaN comparisons) and ties; do not reorder history.
    let offset = 0;
    const result = groups.flatMap((group) => {
      const items = loaded.slice(offset, offset += group.length);
      return items.filter(Boolean).sort(newestFirst);
    });
    // Discard deleted entries and failed discovery; no cache of full history.
    for (const file of [...this.#cache.keys()]) if (!present.has(file)) this.#forget(file);
    for (const file of [...this.#progress.keys()]) if (!present.has(file)) this.#progress.delete(file);
    for (const file of [...this.#touched.keys()]) if (!present.has(file)) this.#touched.delete(file);
    this.#scheduleSave();
    const sorted = result.sort(newestFirst);
    this.#recordsByFile = new Map(sorted.map((item) => [item.file, item]));
    if (sorted.length !== this.#lastRecords?.length || sorted.some((row, i) => row !== this.#lastRecords[i])) this.#listingRevision++;
    this.#indexRecords(sorted);
    this.#lastFullScanAt = Date.now();
    return sorted;
  }
  async resolve(id) {
    if (typeof id !== 'string' || !id) throw new SessionNotFoundError();
    if (this.#watching) {
      await this.poll({ copy: false });
      const known = this.#byId.get(id);
      if (known) {
        const info = await stat(known.file, { bigint: true }).catch(() => null);
        if (info && this.#cache.get(known.file)?.key === fingerprint(info) &&
            await realpath(known.file).catch(() => null) === known.file) return { ...known };
      }
    }
    const matches = (await this.list()).filter((session) => session.id === id);
    if (!matches.length) throw new SessionNotFoundError();
    if (matches.length !== 1) throw new SessionAmbiguousError();
    return matches[0];
  }
  /**
   * The live branch's messages. With `since` (epoch ms) only those written from then on, read from
   * the file's end, and no `model`: a reader that keeps a thread up to date needs only the newest
   * messages, and Segno's whole conversation (100 MB, 22,000 messages) took the engine's thread for
   * over a second and was larger than one reply can carry (2026-11-20).
   * With `maxBytes`, a whole read of a file larger than that is refused from its size alone
   * (`PayloadTooLargeError`): parsing Segno's 249 MB file held the engine's thread for up to 92 s
   * (2026-12-04), for an answer that could not cross anyway.
   */
  async transcript(id, { since, maxBytes, view, cursor } = {}) {
    const metadata = await this.resolve(id);
    // Read-only: opening a SessionManager can migrate old files. Never rewrite
    // a transcript simply because a presentation client wants to display it.
    const { parseSessionEntries, CURRENT_SESSION_VERSION } = await import('@earendil-works/pi-coding-agent');
    if (view === 'thread') {
      const page = await threadPage({ file: metadata.file, id, version: CURRENT_SESSION_VERSION, since, maxBytes, cursor });
      if (page) return page;
    } else if (Number.isFinite(since)) {
      const recent = await entriesSince(metadata.file, since, CURRENT_SESSION_VERSION);
      if (recent) return { sessionId: id, since, messages: branchMessages(activeBranch(recent)) };
    }
    if (Number.isFinite(maxBytes)) {
      const { size } = await stat(metadata.file);
      if (size > maxBytes) throw new PayloadTooLargeError(size, maxBytes);
    }
    const entries = parseSessionEntries(await readFile(metadata.file, 'utf8'))
      .filter((entry) => entry.type !== 'session');
    const branch = activeBranch(entries);
    const selected = branch.findLast((entry) => entry.type === 'model_change');
    const messages = branchMessages(branch);
    return { sessionId: id, model: selected ? `${selected.provider}/${selected.modelId}` : null,
      messages: view === 'thread' ? messages.map(threadMessage).filter(Boolean) : messages };
  }
  /**
   * `titleLocked` marks the title as chosen, so the session-title feature never replaces it
   * (its lock entry, read at session start). Scheduled runs use it for their "⏰ name" titles.
   * `systemPrompt` (`{ text, label?, source? }`) opens the session on that text as its whole
   * system prompt (session-prompt's replacement entry); forks copy it with the history.
   * `companion` marks the conversation as the companion (harness/companion): the engine runs it
   * under the companion role.
   */
  async create({ cwd, title, titleLocked = false, systemPrompt, leadRole, companion = false, companionId, agy } = {}) {
    if (agy !== undefined && (companion || !scheduledAgy(agy?.model, agy?.thinking))) throw new TypeError('Invalid scheduled Antigravity selection');
    if (typeof companion !== 'boolean') throw new TypeError('companion must be a boolean');
    if (companionId !== undefined && (!companion || !/^[a-z][a-z0-9-]{0,47}$/.test(companionId)))
      throw new TypeError('companionId needs a companion and a valid id');
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new TypeError('cwd must be absolute');
    if (title !== undefined && (typeof title !== 'string' || title.length > 512)) throw new TypeError('Invalid title');
    const replacement = systemPrompt === undefined || systemPrompt === null ? undefined : replacementEntry(systemPrompt);
    if (leadRole !== undefined && (companion || replacement)) throw new TypeError('leadRole needs an ordinary lead prompt');
    const role = leadRole === undefined ? undefined : await readLeadRole(leadRole);
    cwd = await realpath(cwd);
    if (!(await stat(cwd)).isDirectory()) throw new TypeError('cwd must be a directory');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    // Inventory-only servers do not need the agent/TUI/provider module graph.
    // Keep the public Pi writer API, and load it only for an actual write.
    const SessionManager = this.SessionManager ?? (await import('@earendil-works/pi-coding-agent')).SessionManager;
    const manager = SessionManager.create(cwd, this.root);
    const file = manager.getSessionFile();
    // Pi deliberately delays initial writes until the first assistant message.
    // Persist its PUBLIC header, exclusively, so an empty created session can be
    // discovered after restart. No fake conversation entry or private SDK call.
    // The header and the entries that say what the session is are written beside it and the
    // finished file is linked in at once: a scan between the header and the companion mark
    // listed a companion conversation as an ordinary one, and the app showed it as one for
    // good (2026-11-01). The `.tmp` name is not a session file to any scan.
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(manager.getHeader()) + '\n', { flag: 'wx', mode: 0o600 });
      if (title || replacement || role || companion || agy) {
        const opened = SessionManager.open(temporary, this.root);
        if (agy) opened.appendCustomEntry(SCHEDULED_AGY_ENTRY, { model: agy.model, thinking: agy.thinking ?? null });
        if (role) opened.appendCustomEntry(LEAD_ROLE_ENTRY_TYPE, role);
        if (companion) opened.appendCustomEntry(COMPANION_ENTRY, { since: new Date().toISOString(), ...(companionId ? { id: companionId } : {}) });
        if (replacement) opened.appendCustomEntry(SYSTEM_PROMPT_REPLACEMENT_ENTRY, replacement);
        if (title) opened.appendSessionInfo(title);
        if (title && titleLocked === true) opened.appendCustomEntry(TITLE_ENTRY, { locked: true });
      }
      await link(temporary, file); // exclusive, as `wx` was: an existing file is never replaced
    } finally { await rm(temporary, { force: true }); }
    const metadata = await this.#read(file, await realpath(this.root));
    if (!metadata) throw new SessionNotFoundError();
    return { ...metadata };
  }
}
