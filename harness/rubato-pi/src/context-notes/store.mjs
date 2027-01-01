import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, lstatSync, chmodSync, rmSync } from "node:fs";
import { readdir, lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { INSTRUCTIONS, ORIGINS, originOf, userHistoryNote } from "./continuity.mjs";
import { ARCHIVE_ENTRY, CHECKPOINT_NOTE, FRESH_COMPANION_WINDOW_SOURCE, INIT_ENTRY, LEGACY_CHECKPOINT_NOTE, LEGACY_USER_NOTE, NOTE_ENTRY, USER_HISTORY_NOTE, branchWindow,
  codepointSlice, isWindowCompaction, messageText, notePath, notePrefix, validateWindow } from "./protocol.mjs";

export function databasePath(agentDir, sessionId) {
  if (typeof agentDir !== "string" || !agentDir || typeof sessionId !== "string" || !sessionId) {
    throw new Error("문맥 기록을 저장할 세션 위치가 없어요.");
  }
  const key = createHash("sha256").update(sessionId).digest("hex");
  return join(agentDir, "context-notes", `${key}.sqlite`);
}

// 14일 동안 쓰이지 않은 기록은 시작할 때 지운다 (2026-09-30 사용자 결정).
export const DATABASE_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

// 열린 기록은 SQLite 배타 잠금으로 걸러낸다. Windows 에서는 닫기 전에 본체를
// 지울 수 없다. WAL 정리가 끝난 뒤 닫고, 파일이 바뀌었으면 다음 정리로 미룬다.
function discardUnusedDatabase(path, keep = () => false) {
  let db;
  try {
    // 이미 없는 기록을 열면 빈 파일이 새로 생긴다.
    if (!lstatSync(path).isFile()) return false;
    db = new DatabaseSync(path);
    db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
  } catch { try { db?.close(); } catch {} return false; }
  try {
    if (keep(db)) { db.exec("ROLLBACK"); return false; }
    // WAL 을 본체에 합치고 끈 다음 지운다. 그래야 닫을 때 SQLite 가 -wal 을 이름으로 다시
    // 지우지 않아서, 그 사이 같은 이름으로 새로 생긴 기록을 건드리지 않는다.
    db.exec("COMMIT; PRAGMA journal_mode=DELETE");
    // Sidecars belong to the locked database, never unlink them after release.
    for (const file of [`${path}-wal`, `${path}-shm`]) rmSync(file, { force: true });
    if (process.platform === "win32") {
      const before = lstatSync(path, { bigint: true });
      db.close();
      db = undefined;
      const after = lstatSync(path, { bigint: true });
      if (before.ino !== after.ino || before.mtimeNs !== after.mtimeNs || !after.isFile()) return false;
    }
    rmSync(path);
    return true;
  } catch { return false; }
  finally { try { db?.close(); } catch {} }
}

function lastUsedMs(path) {
  let last = 0;
  // -shm 은 읽기만 하려고 열어도 시각이 바뀌니 보지 않는다. 세션은 열 때부터 -wal 에 쓴다.
  for (const file of [path, `${path}-wal`]) {
    try { last = Math.max(last, lstatSync(file).mtimeMs); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return last;
}

/**
 * 본체와 -wal 가운데 늦은 수정 시각이 보존 기간을 넘긴 기록을 지운다. WAL 모드라 본체의
 * 시각은 체크포인트 때만 바뀌므로 둘을 함께 본다. 지금 열린 세션의 기록은 잠금으로 걸러 남긴다.
 * 세션 원본이 기준이라 지운 기록은 세션을 다시 열 때 원본에서 새로 만들어진다.
 */
export async function removeStaleDatabases(agentDir, { now = Date.now(), maxAgeMs = DATABASE_RETENTION_MS } = {}) {
  const directory = join(agentDir, "context-notes");
  let names;
  try { names = await readdir(directory); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  const removed = [];
  for (const name of names) {
    if (!/^[0-9a-f]{64}\.sqlite$/.test(name)) continue;
    const path = join(directory, name);
    try {
      // Yield between databases, including when most records are fresh. Recheck
      // both timestamps synchronously immediately before attempting the lock.
      const info = await lstat(path);
      if (!info.isFile() || now - info.mtimeMs < maxAgeMs || now - lastUsedMs(path) < maxAgeMs) continue;
    } catch { continue; }
    if (discardUnusedDatabase(path)) removed.push(path);
  }
  return removed;
}

function safeInteger(value, fallback, min, max, name) {
  const n = value ?? fallback;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`${name} 값이 범위를 벗어났어요.`);
  return n;
}

function ownAgent(name) {
  if (name != null && !["root", "/root", "."].includes(name)) {
    throw new Error("기록 검색은 현재 세션 범위로 제한돼 있어요. 다른 세션은 해당 세션에서 열어 주세요.");
  }
}

function trimToUtf8Bytes(text, maxBytes) {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(chars.slice(0, mid).join("")) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join("");
}

function resultPage(items, requested, maxChars = 24_000) {
  const result = [];
  let length = 300;
  for (const item of items.slice(0, requested)) {
    const cost = JSON.stringify(item).length;
    if (length + cost > maxChars) break;
    result.push(item);
    length += cost;
  }
  return { items: result, has_more: result.length < items.length,
    next_after_item_id: result.length ? result.at(-1).item_id ?? null : null };
}

// Before eval stopped modifying its input, the journal could contain the original summary
// while the archive held the execution form. Replay that historical transformation in one
// direction only. Never normalize both sides or accept changes to any other field.
function matchesLegacyEval(db, entry, raw, archived) {
  if (entry.type !== "message" || entry.message.role !== "assistant" || !Array.isArray(entry.message.content)) return false;
  const content = entry.message.content.map((block) => {
    const args = block?.arguments;
    if (block?.type !== "toolCall" || block.name !== "eval" || typeof args?.summary !== "string" ||
        args.action === "peek" || args.action === "stop") return block;
    const text = args.summary.trim().replace(/\s+/gu, " ");
    const summary = text.length > 80 ? `${text.slice(0, 77)}...` : text || undefined;
    return { ...block, arguments: { ...args, summary } };
  });
  if (JSON.stringify({ ...entry, message: { ...entry.message, content } }) !== archived.raw) return false;
  // Truncation loses the suffix. Pin the complete journal on first recovery, in the sync
  // transaction, so even a second change beyond character 80 is caught on the next open.
  const digest = createHash("sha256").update(raw).digest("hex");
  if (archived.digest) return archived.digest === digest;
  db.prepare("INSERT INTO legacy_eval_journals VALUES (?, ?)").run(entry.id, digest);
  return true;
}

export class ContextNotesStore {
  constructor(path, { maxNoteBytes = 1_000_000 } = {}) {
    this.path = path;
    this.maxNoteBytes = maxNoteBytes;
    this.noteVersions = new Map();
    this.activeIds = new Set();
    this.branch = [];
    this.current = undefined;
    // Where the last sync ended: its context window and init entry. A branch that only grew past
    // the last one is synced from there (sync).
    this.syncedWindow = undefined;
    this.syncedInit = undefined;
    this.firstBoundaryIndex = -1;
    this.lastBoundaryIndex = -1;
    this.virtualUserNoteCache = null;
    this.closed = false;
    // Branch entries already compared with the archive and stored. A session entry does not
    // change once appended, so the same object needs neither another JSON copy nor another
    // comparison. sync runs on every new entry; without this each tool call in a 140MB
    // conversation copied and compared all 140MB again on the engine's shared thread.
    this.archivedEntries = new WeakSet();
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      if (lstatSync(dirname(path)).isSymbolicLink()) throw new Error("문맥 저장소 디렉터리에 심볼릭 링크를 사용할 수 없어요.");
      chmodSync(dirname(path), 0o700);
      for (const candidate of [path, `${path}-wal`, `${path}-shm`]) {
        try { if (lstatSync(candidate).isSymbolicLink()) throw new Error("문맥 저장소에 심볼릭 링크를 사용할 수 없어요."); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      }
    }
    this.db = new DatabaseSync(path);
    try {
      if (path !== ":memory:") chmodSync(path, 0o600);
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
      const version = this.db.prepare("PRAGMA user_version").get().user_version;
      if (version !== 0 && version !== 1) throw new Error(`지원하지 않는 문맥 저장소 버전이에요: ${version}`);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS windows (
          id TEXT PRIMARY KEY, first_id TEXT NOT NULL, previous_id TEXT, number INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS items (
          id TEXT PRIMARY KEY, window_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
          role TEXT NOT NULL, kind TEXT NOT NULL, tool_name TEXT, content TEXT NOT NULL,
          raw TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS items_window ON items(window_id, ordinal);
        CREATE TABLE IF NOT EXISTS restoration_packets (boundary TEXT PRIMARY KEY, text TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS legacy_eval_range AS SELECT max(rowid) AS last_row FROM items;
        CREATE TABLE IF NOT EXISTS legacy_eval_journals (id TEXT PRIMARY KEY, digest TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS notes (
          id TEXT PRIMARY KEY, path TEXT NOT NULL, text TEXT NOT NULL, window_id TEXT NOT NULL,
          through_user_id TEXT, ordinal INTEGER NOT NULL, operation_id TEXT
        );
        CREATE TABLE IF NOT EXISTS active_notes (
          path TEXT PRIMARY KEY, note_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS diagnostics (
          ordinal INTEGER PRIMARY KEY, created_at TEXT NOT NULL, event TEXT NOT NULL, data TEXT NOT NULL
        );
        CREATE TEMP TABLE active_items (id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, origin TEXT NOT NULL);
        CREATE INDEX active_origin ON active_items(origin, ordinal);
        PRAGMA user_version=1;
      `);
      // Freeze the migration boundary once. New databases keep the original single-index lookup.
      this.legacyEvalEnd = this.db.prepare("SELECT last_row FROM legacy_eval_range").get().last_row ?? 0;
      if (path !== ":memory:") {
        for (const candidate of [path, `${path}-wal`, `${path}-shm`]) {
          try { chmodSync(candidate, 0o600); } catch (error) { if (error.code !== "ENOENT") throw error; }
        }
      }
    } catch (error) { this.db.close(); throw error; }
  }

  initialWindowFromArchive() {
    const row = this.db.prepare("SELECT * FROM windows WHERE number=0 ORDER BY rowid LIMIT 1").get();
    return row ? { firstWindowId: row.first_id, previousWindowId: row.previous_id, windowId: row.id, number: 0 } : undefined;
  }

  isRolloverBoundary(entry) {
    return isWindowCompaction(entry) ||
      (this.receiver?.companion === true && entry?.type === "compaction" && entry.details?.source === FRESH_COMPANION_WINDOW_SOURCE);
  }

  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); this.db.exec("COMMIT"); return result; }
    catch (error) {
      // SQLite rolls the whole transaction back by itself on some errors (a full disk among
      // them). A ROLLBACK then fails with "no transaction is active" and hides the real error.
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // The session journal is authoritative, including note revisions and window
  // boundaries. SQLite is an immutable archive plus a disposable search index.
  // A branch's active set is connection-local: rewinding never imports future
  // messages/notes, even if they remain in the on-disk archive.
  sync(branch) {
    if (this.closed) throw new Error("문맥 저장소가 닫혔어요.");
    if (!Array.isArray(branch)) throw new Error("세션 기록을 읽지 못했어요.");
    const current = branchWindow(branch);
    if (!current) throw new Error("세션에 문맥 창 시작 기록이 없어요.");
    const init = branch.find((e) => e.type === "custom" && e.customType === INIT_ENTRY);
    // A branch that is the last one with entries appended (a turn going on) needs only those
    // entries: the earlier ones are stored, verified and active already. Rewriting the whole
    // active set and checking every note again on each entry took 55-70ms of the engine's
    // thread per step in Segno's 24,000-entry conversation (2026-11-21).
    const previous = this.branch;
    const grown = this.syncedWindow !== undefined && branch !== previous && init === this.syncedInit && branch.length >= previous.length &&
      previous.every((entry, index) => branch[index] === entry);
    const from = grown ? previous.length : 0;
    let window = grown ? this.syncedWindow : init ? validateWindow(init.data.window) : current;
    const notes = grown ? new Map(this.noteVersions) : new Map();
    const activeIds = grown ? this.activeIds : new Set();
    const addedIds = [];
    const putWindow = this.db.prepare("INSERT OR IGNORE INTO windows VALUES (?, ?, ?, ?)");
    const putItem = this.db.prepare("INSERT OR IGNORE INTO items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const getItem = this.legacyEvalEnd
      ? this.db.prepare("SELECT i.raw, i.rowid, j.digest FROM items i LEFT JOIN legacy_eval_journals j ON j.id=i.id WHERE i.id=?")
      : this.db.prepare("SELECT raw FROM items WHERE id=?");
    const putActive = this.db.prepare("INSERT INTO active_items VALUES (?, ?, ?)");
    let parent = grown ? this.parent : undefined;
    const putNote = this.db.prepare("INSERT OR IGNORE INTO notes VALUES (?, ?, ?, ?, ?, ?, ?)");
    const getNote = this.db.prepare("SELECT * FROM notes WHERE id=?");
    const clearActiveNotes = this.db.prepare("DELETE FROM active_notes");
    const putActiveNote = this.db.prepare("INSERT INTO active_notes(path, note_id) VALUES (?, ?)");
    const archivedNow = [];
    let firstBoundaryIndex = grown ? this.firstBoundaryIndex : -1;
    let lastBoundaryIndex = grown ? this.lastBoundaryIndex : -1;
    let carriedWindows = null;
    let nextVirtualCache = null;
    let notesDirty = !grown;
    this.transaction(() => {
      if (!grown) {
        this.db.exec("DELETE FROM active_items");
        putWindow.run(window.windowId, window.firstWindowId, window.previousWindowId, window.number);
      }
      for (let ordinal = from; ordinal < branch.length; ordinal += 1) {
        const entry = branch[ordinal];
        if (!entry || typeof entry.id !== "string") throw new Error("식별자가 없는 세션 항목이 있어요.");
        if (isWindowCompaction(entry)) {
          carriedWindows = null;
          window = validateWindow(entry.details.window);
          putWindow.run(window.windowId, window.firstWindowId, window.previousWindowId, window.number);
        }
        if (entry.type === "custom" && entry.customType === ARCHIVE_ENTRY && entry.data?.carriedWindows && typeof entry.data.carriedWindows === "object") {
          carriedWindows = new Map();
          for (const [wid, win] of Object.entries(entry.data.carriedWindows)) {
            const validated = validateWindow(win);
            if (validated.windowId !== wid) throw new Error("아카이브된 문맥 창 식별자가 일치하지 않아요.");
            putWindow.run(validated.windowId, validated.firstWindowId, validated.previousWindowId, validated.number);
            carriedWindows.set(wid, validated);
          }
        }
        if (entry.type === "custom" && entry.customType === ARCHIVE_ENTRY && entry.data?.lastArchivedWindow) {
          const archived = validateWindow(entry.data.lastArchivedWindow);
          putWindow.run(archived.windowId, archived.firstWindowId, archived.previousWindowId, archived.number);
          window = archived;
        }
        if (this.isRolloverBoundary(entry)) {
          if (firstBoundaryIndex < 0) firstBoundaryIndex = ordinal;
          lastBoundaryIndex = ordinal;
        }
        if (entry.type === "custom" && entry.customType === NOTE_ENTRY) {
          const data = entry.data;
          const path = notePath(data.path);
          if (typeof data.text !== "string" || Buffer.byteLength(data.text) > this.maxNoteBytes) throw new Error("저장된 노트 크기가 올바르지 않아요.");
          if (data.windowId !== window.windowId && !carriedWindows?.has(data.windowId)) throw new Error("노트가 기록된 문맥 창과 노트의 식별자가 달라요.");
          putNote.run(entry.id, path, data.text, data.windowId, data.throughUserId ?? null, ordinal, data.operationId ?? null);
          const saved = getNote.get(entry.id);
          if (saved.text !== data.text || saved.path !== path || saved.window_id !== data.windowId ||
              saved.through_user_id !== (data.throughUserId ?? null) || saved.operation_id !== (data.operationId ?? null)) {
            throw new Error("같은 식별자의 노트가 변경됐어요. 기존 기록은 덮어쓰지 않았어요.");
          }
          // Preserve any legacy user-authored "user.md" under a distinct path so local reads
          // and inspector reads never collide with the system-generated read-only virtual note.
          const exposedPath = path === USER_HISTORY_NOTE ? LEGACY_USER_NOTE : path;
          notes.set(exposedPath, {
            ...data, id: entry.id, path: exposedPath, ordinal,
            createdOrdinal: notes.get(exposedPath)?.createdOrdinal ?? ordinal,
          });
          notesDirty = true;
        }
        let message;
        if (entry.type === "message") message = entry.message;
        else if (entry.type === "custom_message") message = { role: "user", content: entry.content };
        if (!message) continue;
        if (entry.customType === "rubato-session-message" && entry.details?.kind === "create") {
          parent ??= entry.details.from?.sessionId;
        }
        const origin = originOf(entry, { ...this.receiver, parent });
        if (this.archivedEntries.has(entry)) {
          putActive.run(entry.id, ordinal, origin);
          addedIds.push(entry.id);
          continue;
        }
        const raw = JSON.stringify(entry);
        const existing = getItem.get(entry.id);
        if (existing && (existing.raw !== raw || existing.digest)) {
          const legacy = this.legacyEvalEnd > 0 && existing.rowid <= this.legacyEvalEnd;
          if (!legacy || !matchesLegacyEval(this.db, entry, raw, existing)) {
            throw new Error(`기록 항목 ${entry.id}의 원문이 변경됐어요. 덮어쓰지 않고 멈췄어요.`);
          }
        }
        // An original the archive already holds, the same, is not written again (reopening a long conversation).
        if (!existing) {
          const role = message.role === "toolResult" ? "tool" : message.role ?? "unknown";
          putItem.run(entry.id, window.windowId, ordinal, role, entry.type,
            message.toolName ?? null, messageText(message), raw, String(entry.timestamp ?? ""));
        }
        putActive.run(entry.id, ordinal, origin);
        addedIds.push(entry.id);
        archivedNow.push(entry);
      }
      if (lastBoundaryIndex >= 0) {
        const boundary = branch[lastBoundaryIndex];
        const trigger = branch.slice(lastBoundaryIndex + 1).find((e) => e.type === "custom_message" ||
          (e.type === "message" && (e.message?.role === "user" || e.message?.role === "assistant")));
        const cacheKey = `${boundary.id}:${trigger?.id ?? ""}:${this.receiver?.companion ? "c" : "o"}:${this.receiver?.child ? "k" : "l"}:${this.maxNoteBytes}`;
        let virtualNote;
        if (this.virtualUserNoteCache?.key === cacheKey && this.virtualUserNoteCache.windowId === current.windowId) {
          virtualNote = { ...this.virtualUserNoteCache.note, ordinal: lastBoundaryIndex, createdOrdinal: firstBoundaryIndex };
        } else {
          const text = trimToUtf8Bytes(userHistoryNote(branch, lastBoundaryIndex, this.receiver), this.maxNoteBytes);
          const id = `virtual:${USER_HISTORY_NOTE}:${boundary.id}${trigger ? `:${trigger.id}` : ""}`;
          virtualNote = {
            path: USER_HISTORY_NOTE, text, windowId: current.windowId, id,
            ordinal: lastBoundaryIndex, createdOrdinal: firstBoundaryIndex, readOnly: true, virtual: true,
          };
          this.db.prepare("DELETE FROM notes WHERE path=? AND id LIKE 'virtual:%'").run(USER_HISTORY_NOTE);
          putNote.run(id, USER_HISTORY_NOTE, text, current.windowId, null, lastBoundaryIndex, null);
          notesDirty = true;
        }
        notes.set(USER_HISTORY_NOTE, virtualNote);
        nextVirtualCache = { key: cacheKey, windowId: current.windowId, note: virtualNote };
      } else {
        if (notes.get(USER_HISTORY_NOTE)?.virtual) notes.delete(USER_HISTORY_NOTE);
        // Unconditionally clear obsolete virtual rows on non-grown/cold sync too so a
        // cold reopen after rewinding to window 0 cannot leave stale user.md in SQLite.
        if (!grown || this.virtualUserNoteCache) {
          const removed = this.db.prepare("DELETE FROM notes WHERE path=? AND id LIKE 'virtual:%'").run(USER_HISTORY_NOTE);
          if (removed.changes > 0) notesDirty = true;
        }
      }
      if (notesDirty) {
        clearActiveNotes.run();
        for (const [activePath, activeNote] of notes) {
          putActiveNote.run(activePath, activeNote.id);
        }
      }
    });
    for (const entry of archivedNow) this.archivedEntries.add(entry);
    for (const id of addedIds) activeIds.add(id);
    this.branch = branch;
    this.current = current;
    this.noteVersions = notes;
    this.activeIds = activeIds;
    this.syncedWindow = window;
    this.syncedInit = init;
    this.firstBoundaryIndex = firstBoundaryIndex;
    this.lastBoundaryIndex = lastBoundaryIndex;
    this.virtualUserNoteCache = nextVirtualCache;
    this.parent = parent;
    return current;
  }

  /** The checkpoint note, if it was saved in this window after the latest user request. */
  checkpointNote(windowId, userId) {
    const note = this.noteVersions.get(CHECKPOINT_NOTE);
    return note && note.windowId === windowId && note.throughUserId === userId && note.text.trim() ? note : undefined;
  }

  /** Latest seed note for the Dream handoff compiler: prefers handoff.md, falls back to legacy now.md. */
  handoffSeedNote() {
    const current = this.noteVersions.get(CHECKPOINT_NOTE);
    if (current?.text?.trim()) return current;
    const legacy = this.noteVersions.get(LEGACY_CHECKPOINT_NOTE);
    if (legacy?.text?.trim()) return legacy;
    return null;
  }

  noteForOperation(operationId) {
    if (!operationId) return undefined;
    const entry = this.branch.findLast((e) => e.type === "custom" && e.customType === NOTE_ENTRY && e.data?.operationId === operationId);
    return entry ? { ...entry.data, id: entry.id } : undefined;
  }

  noteText(path) { return this.noteVersions.get(notePath(path))?.text; }

  noteRead({ path, start_line, stop_line } = {}) {
    path = notePath(path);
    const note = this.noteVersions.get(path);
    if (!note) throw new Error(`현재 대화 가지에 노트가 없어요: ${path}`);
    const lines = note.text === "" ? [] : note.text.split("\n");
    const resolve = (n, fallback) => {
      if (n == null) return fallback;
      if (!Number.isSafeInteger(n) || n === 0) throw new Error("줄 번호는 0이 아닌 정수여야 해요.");
      return n < 0 ? lines.length + n + 1 : n;
    };
    const first = Math.max(1, resolve(start_line, 1));
    const last = Math.min(lines.length, resolve(stop_line, lines.length));
    let text = "";
    let end = first - 1;
    for (let i = first; i <= last; i += 1) {
      const next = (i === first ? "" : "\n") + lines[i - 1];
      if (Array.from(text).length + Array.from(next).length > 20_000) {
        if (text === "") {
          // Do not get stuck on a single enormous line. Character reads below
          // provide an exact continuation without splitting UTF-16 surrogates.
          return this.noteReadChars({ path, offset_chars: Array.from(lines.slice(0, first - 1).join("\n") + (first > 1 ? "\n" : "")).length });
        }
        break;
      }
      text += next; end = i;
    }
    return { path, text, start_line: first, stop_line: end, total_lines: lines.length,
      truncated: end < last, next_start_line: end < last ? end + 1 : null };
  }

  noteReadChars({ path, offset_chars = 0, limit_chars = 20_000 }) {
    path = notePath(path);
    const text = this.noteText(path);
    if (text === undefined) throw new Error("현재 대화 가지에 해당 노트가 없어요.");
    const offset = safeInteger(offset_chars, 0, 0, Number.MAX_SAFE_INTEGER, "offset_chars");
    const limit = safeInteger(limit_chars, 20_000, 1, 20_000, "limit_chars");
    const total = Array.from(text).length;
    return { path, text: codepointSlice(text, offset, limit), offset_chars: offset, total_chars: total,
      truncated: offset + limit < total, next_offset_chars: offset + limit < total ? offset + limit : null };
  }

  noteList({ prefix = "", max_results = 20, file_order_by = "name", file_order = "ascending", after_path } = {}) {
    prefix = notePrefix(prefix);
    if (!["name", "created_at", "updated_at"].includes(file_order_by) || !["ascending", "descending"].includes(file_order)) throw new Error("노트 정렬 방식이 올바르지 않아요.");
    const limit = safeInteger(max_results, 20, 1, 100, "max_results");
    let notes = [...this.noteVersions.values()].filter((n) => n.path.startsWith(prefix));
    const compareName = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
    notes.sort((a, b) => (file_order_by === "name" ? compareName(a, b) : file_order_by === "created_at" ? a.createdOrdinal - b.createdOrdinal : a.ordinal - b.ordinal) * (file_order === "ascending" ? 1 : -1));
    if (after_path !== undefined) {
      const at = notes.findIndex((n) => n.path === notePath(after_path));
      if (at < 0) throw new Error("현재 노트 목록에 없는 이어보기 위치예요.");
      notes = notes.slice(at + 1);
    }
    const files = []; let size = 300;
    for (const n of notes.slice(0, limit)) {
      const file = { path: n.path, bytes: Buffer.byteLength(n.text),
        lines: n.text === "" ? 0 : n.text.split("\n").length, revision_id: n.id,
        ...(n.readOnly ? { read_only: true } : {}) };
      const length = JSON.stringify(file).length;
      if (size + length > 22000) break;
      files.push(file); size += length;
    }
    return { files, has_more: notes.length > files.length,
      next_after_path: notes.length > files.length ? files.at(-1)?.path ?? null : null };
  }

  noteSearch({ query, path_prefix = "", max_files = 10, max_matches_per_file = 5,
      recent_file_first = true, after_path } = {}) {
    if (typeof query !== "string" || !query || query.length > 2000) throw new Error("검색어는 1~2000자여야 해요.");
    const count = safeInteger(max_files, 10, 1, 50, "max_files");
    const perFile = safeInteger(max_matches_per_file, 5, 1, 50, "max_matches_per_file");
    const prefix = notePrefix(path_prefix);
    let notes = [...this.noteVersions.values()].filter(n => n.path.startsWith(prefix))
      .sort((a, b) => (recent_file_first ? -1 : 1) * (a.ordinal - b.ordinal));
    if (after_path !== undefined) {
      const at = notes.findIndex(n => n.path === notePath(after_path));
      if (at < 0) throw new Error("현재 노트 검색에 없는 이어보기 위치예요.");
      notes = notes.slice(at + 1);
    }
    const result = []; let size = 300;
    for (const note of notes) {
      const matches = []; let matchSize = 0, hasMoreMatches = false;
      const lines = note.text.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const at = lines[i].indexOf(query);
        if (at < 0) continue;
        const before = Array.from(lines[i].slice(0, at)).length;
        const match = { line: i + 1, text: codepointSlice(lines[i], Math.max(0, before - 80), 400) };
        const cost = JSON.stringify(match).length;
        if (matches.length === perFile || matchSize + cost > 16000) { hasMoreMatches = true; break; }
        matches.push(match); matchSize += cost;
      }
      if (!matches.length) continue;
      const item = { path: note.path, matches, has_more_matches: hasMoreMatches,
        next_start_line: hasMoreMatches ? matches.at(-1).line + 1 : null };
      const cost = JSON.stringify(item).length;
      if (size + cost > 22000 || result.length === count) return { files: result, truncated: true,
        next_after_path: result.at(-1)?.path ?? null };
      result.push(item); size += cost;
    }
    return { files: result, truncated: false, next_after_path: null };
  }

  hint({ maxBytes = 4000, maxFiles = 5, previousWindowId = null, companionNewWindow = false, noCheckpoint = false, atOrdinal } = {}) {
    const isRollover = Boolean(previousWindowId || companionNewWindow);
    const noteList = (() => {
      if (atOrdinal == null) return [...this.noteVersions.values()];
      const snapshot = new Map();
      for (let i = 0; i < Math.min(atOrdinal, this.branch.length); i += 1) {
        const entry = this.branch[i];
        if (entry.type === "custom" && entry.customType === NOTE_ENTRY) {
          const path = notePath(entry.data.path);
          const exposedPath = path === USER_HISTORY_NOTE ? LEGACY_USER_NOTE : path;
          snapshot.set(exposedPath, { ...entry.data, id: entry.id, path: exposedPath, ordinal: i });
        }
      }
      return [...snapshot.values()];
    })();
    const hasHandoffMd = noteList.some((n) => n.path === CHECKPOINT_NOTE);
    const hasLegacyNowMd = noteList.some((n) => n.path === LEGACY_CHECKPOINT_NOTE);
    const intro = previousWindowId
      ? `Fresh context window of an ongoing conversation (previous window ${previousWindowId}).`
      : companionNewWindow
        ? "Fresh context window of an ongoing conversation."
        : "";
    const checkpointNotice = isRollover && noCheckpoint
      ? (hasHandoffMd
        ? ` No fresh handoff was compiled in ${JSON.stringify(CHECKPOINT_NOTE)} before rollover.`
        : hasLegacyNowMd
          ? ` No ${JSON.stringify(CHECKPOINT_NOTE)} was compiled before rollover; legacy ${JSON.stringify(LEGACY_CHECKPOINT_NOTE)} is available.`
          : ` No ${JSON.stringify(CHECKPOINT_NOTE)} handoff note was saved before rollover.`)
      : (isRollover && !hasHandoffMd
        ? (hasLegacyNowMd
          ? ` No ${JSON.stringify(CHECKPOINT_NOTE)} exists yet; legacy ${JSON.stringify(LEGACY_CHECKPOINT_NOTE)} is available.`
          : ` No ${JSON.stringify(CHECKPOINT_NOTE)} handoff note exists yet.`)
        : "");
    const readDirective = hasHandoffMd
      ? (noCheckpoint
        ? ` Before answering, read the earlier ${JSON.stringify(CHECKPOINT_NOTE)} with notes_read_file.`
        : ` Before answering, read ${JSON.stringify(CHECKPOINT_NOTE)} with notes_read_file.`)
      : hasLegacyNowMd
        ? ` Before answering, read legacy ${JSON.stringify(LEGACY_CHECKPOINT_NOTE)} with notes_read_file.`
        : "";
    const rolloverLine = isRollover
      ? `${intro}${checkpointNotice}${readDirective} For exact earlier turns, tool outputs, or images, use session_search or session_read with sessionId "current".`
      : "";
    const sorted = noteList.sort((a, b) => b.ordinal - a.ordinal);
    const lines = ["Virtual notes (read with notes_read_file):"];
    let added = 0;
    for (const note of sorted) {
      if (note.path === USER_HISTORY_NOTE) continue;
      if (added >= maxFiles) break;
      const line = `- ${JSON.stringify(note.path)} (${Buffer.byteLength(note.text)} UTF-8 bytes${note.readOnly ? ", read-only" : ""})`;
      const candidate = rolloverLine ? [rolloverLine, ...lines, line] : [...lines, line];
      if (Buffer.byteLength(candidate.join("\n")) > maxBytes) break;
      lines.push(line);
      added += 1;
    }
    if (isRollover) {
      const withNotes = lines.length > 1 ? `${rolloverLine}\n${lines.join("\n")}` : rolloverLine;
      return Buffer.byteLength(withNotes) <= maxBytes ? withNotes : trimToUtf8Bytes(rolloverLine, maxBytes);
    }
    if (lines.length === 1) {
      const fallback = `No notes yet. Rollover automatically compiles ${CHECKPOINT_NOTE} from the closing window and prior handoff.`;
      return fallback;
    }
    return lines.join("\n");
  }

  listWindows({ limit = 20, recent_first = true, agent_name, after_window_id } = {}) {
    ownAgent(agent_name);
    limit = safeInteger(limit, 20, 1, 100, "limit");
    const ids = new Set([this.current.windowId, this.current.firstWindowId]);
    for (const entry of this.branch) if (isWindowCompaction(entry)) ids.add(entry.details.window.windowId);
    let rows = this.db.prepare("SELECT * FROM windows ORDER BY number " + (recent_first ? "DESC" : "ASC")).all().filter((w) => ids.has(w.id));
    if (after_window_id !== undefined) {
      const at = rows.findIndex((w) => w.id === after_window_id);
      if (at < 0) throw new Error("현재 가지에 없는 문맥 창 이어보기 위치예요.");
      rows = rows.slice(at + 1);
    }
    const count = this.db.prepare("SELECT COUNT(*) AS n FROM items i JOIN active_items a ON a.id=i.id WHERE window_id=?");
    return { windows: rows.slice(0, limit).map((w) => ({ window_id: w.id, first_window_id: w.first_id,
      previous_window_id: w.previous_id, number: w.number, item_count: count.get(w.id).n })), has_more: rows.length > limit,
      next_after_window_id: rows.length > limit ? rows[limit - 1].id : null };
  }

  listItems(params = {}, search = false) {
    ownAgent(params.agent_name);
    const limit = safeInteger(params.limit, 20, 1, 100, "limit");
    const chars = safeInteger(params.max_chars_per_item, 300, 1, 2000, "max_chars_per_item");
    const where = []; const values = [];
    if (params.window_id != null) { where.push("i.window_id=?"); values.push(params.window_id); }
    if (params.role != null) { where.push("i.role=?"); values.push(params.role); }
    if (params.origin != null) {
      const origins = params.origin === "instructions" ? INSTRUCTIONS : [params.origin];
      if (!origins.every((origin) => ORIGINS.includes(origin))) throw new Error("알 수 없는 기록 출처예요.");
      where.push(`a.origin IN (${origins.map(() => "?").join(",")})`);
      values.push(...origins);
    }
    if (params.tool_name != null) { where.push("i.tool_name=?"); values.push(params.tool_name); }
    if (params.tool_namespace != null) {
      where.push("i.role='tool' AND substr(i.tool_name, 1, length(?)+1)=? || '.'");
      values.push(params.tool_namespace, params.tool_namespace);
    }
    const recent = params.recent_first !== false;
    if (params.after_item_id != null) {
      const cursor = this.db.prepare("SELECT ordinal FROM active_items WHERE id=?").get(params.after_item_id);
      if (!cursor) throw new Error("현재 가지에 없는 검색 이어보기 위치예요.");
      where.push(`a.ordinal ${recent ? "<" : ">"} ?`); values.push(cursor.ordinal);
    }
    if (search) {
      if (typeof params.query !== "string" || !params.query || params.query.length > 2000) throw new Error("검색어는 1~2000자여야 해요.");
      where.push("instr(i.content, ?) > 0"); values.push(params.query);
    }
    const rows = this.db.prepare(`SELECT i.*, a.ordinal AS active_ordinal, a.origin FROM items i JOIN active_items a ON a.id=i.id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY a.ordinal ${recent ? "DESC" : "ASC"} LIMIT ?`).all(...values, limit + 1);
    const items = rows.map((row) => {
      const matchAt = search ? Array.from(row.content.slice(0, row.content.indexOf(params.query))).length : 0;
      const start = Math.max(0, matchAt - 80);
      return { window_id: row.window_id, item_id: row.id, role: row.role, tool_name: row.tool_name, origin: row.origin,
        ordinal: row.active_ordinal, truncated_content: codepointSlice(row.content, start, chars),
        preview_offset_chars: start, total_chars: Array.from(row.content).length };
    });
    return resultPage(items, limit);
  }

  activeItem(itemId, windowId) {
    const row = this.db.prepare("SELECT i.*, a.origin FROM items i JOIN active_items a ON a.id=i.id WHERE i.id=?").get(itemId);
    if (!row) throw new Error("현재 대화 가지에 해당 기록이 없어요.");
    if (windowId != null && row.window_id !== windowId) {
      throw new Error(`이 항목은 window_id=${row.window_id}에 있어요. 이 값을 쓰거나 window_id를 빼고 다시 읽어 주세요.`);
    }
    return row;
  }

  readItem({ item_id, window_id, agent_name, offset_chars = 0, limit_chars = 20_000, view = "text" } = {}) {
    ownAgent(agent_name);
    if (!["text", "raw"].includes(view)) throw new Error("읽기 형식이 올바르지 않아요.");
    const row = this.activeItem(item_id, window_id);
    const offset = safeInteger(offset_chars, 0, 0, Number.MAX_SAFE_INTEGER, "offset_chars");
    const limit = safeInteger(limit_chars, 20_000, 1, 20_000, "limit_chars");
    const text = view === "raw" ? row.raw : row.content;
    const total = Array.from(text).length;
    return { item_id, window_id: row.window_id, role: row.role, origin: row.origin, tool_name: row.tool_name, view,
      content: codepointSlice(text, offset, limit), offset_chars: offset, total_chars: total,
      truncated: offset + limit < total, next_offset_chars: offset + limit < total ? offset + limit : null };
  }

  readImage({ item_id, window_id, agent_name, image_index = 0 } = {}) {
    ownAgent(agent_name);
    const index = safeInteger(image_index, 0, 0, 1000, "image_index");
    const row = this.activeItem(item_id, window_id);
    const entry = JSON.parse(row.raw);
    const images = (entry.message?.content ?? entry.content ?? []);
    const selected = Array.isArray(images) ? images.filter((part) => part?.type === "image")[index] : undefined;
    if (!selected) throw new Error("해당 순서의 이미지가 원문에 없어요.");
    if (typeof selected.data !== "string" || !selected.data || selected.data.length > 4_000_000 ||
        !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(selected.mimeType)) {
      throw new Error("이 이미지는 자동 재주입 범위를 벗어났어요. 원문 또는 원래 파일을 확인해 주세요.");
    }
    return { type: "image", data: selected.data, mimeType: selected.mimeType };
  }

  record(event, data = {}) {
    // No note text, user message text, prompts or tool arguments in diagnostics.
    this.db.prepare("INSERT INTO diagnostics(created_at,event,data) VALUES (?, ?, ?)")
      .run(new Date().toISOString(), event, JSON.stringify(data));
  }
  diagnostics() { return this.db.prepare("SELECT * FROM diagnostics ORDER BY ordinal").all(); }

  hasConversation(db = this.db) {
    return db.prepare("SELECT EXISTS(SELECT 1 FROM items) OR EXISTS(SELECT 1 FROM notes) AS used").get().used === 1;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    let empty = false;
    try { empty = this.path !== ":memory:" && !this.hasConversation(); } catch { /* 닫기는 계속한다 */ }
    this.db.close();
    // 대화가 한 번도 들어오지 않은 세션은 기록을 남기지 않는다. 같은 세션을 다시 열면
    // 세션 원본에서 새로 만든다. 다른 연결이 이 기록을 열어 두었으면 그쪽에 맡긴다.
    if (empty) discardUnusedDatabase(this.path, (db) => this.hasConversation(db));
  }
}
