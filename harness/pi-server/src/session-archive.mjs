// Archives older context windows out of long-lived session JSONL files into immutable
// read-only segment files (`<sessionBase>-archive/0001.jsonl`, `0002.jsonl`, ...), keeping
// the newest `keepWindows` windows hot in the active file while preserving scrolling,
// search, metadata counts, context notes, and rewind within the hot windows.
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { ARCHIVE_ENTRY, INIT_ENTRY, MODE_ENTRY, NOTE_ENTRY, PREPARE_ENTRY, REMINDER_ENTRY, isWindowCompaction } from '../../rubato-pi/src/context-notes/protocol.mjs';
import { COMPANION_ENTRY } from '../../companion/companion.mjs';
import { COMPANION_MODEL_ENTRY } from './companion-agy.mjs';
import { SIDE_CHAT_ENTRY } from '../../pi-runtime/features/session-link/side-chat.mjs';
import { SESSION_MESSAGE_TYPE } from '../../pi-runtime/features/session-link/message.mjs';
import { SYSTEM_PROMPT_REPLACEMENT_ENTRY } from '../../pi-runtime/features/session-prompt/patches.mjs';
import { TITLE_ENTRY } from '../../pi-runtime/features/session-title/session-title.mjs';
import { LEAD_ROLE_ENTRY_TYPE } from '../../pi-runtime/features/prompt-rules/role-prompt.mjs';
import { SCHEDULED_AGY_ENTRY } from './scheduled-agy.mjs';

export { ARCHIVE_ENTRY };
export const ARCHIVE_SUFFIX = '-archive';
export const DEFAULT_KEEP_WINDOWS = 10;
/** Runtime hysteresis: archive two windows at a time so every rollover does not rewrite the active file. */
export const DEFAULT_TRIGGER_WINDOWS = DEFAULT_KEEP_WINDOWS + 2;

const SEGMENT_FILE_RE = /^(\d{4,})\.jsonl$/;
const AGY_SESSION_ENTRY = 'rubato.companion-agy-session';

const SINGLETON_CUSTOM_TYPES = new Set([
  COMPANION_ENTRY,
  SIDE_CHAT_ENTRY,
  SYSTEM_PROMPT_REPLACEMENT_ENTRY,
  SCHEDULED_AGY_ENTRY,
  LEAD_ROLE_ENTRY_TYPE,
  TITLE_ENTRY,
  INIT_ENTRY,
  MODE_ENTRY,
  COMPANION_MODEL_ENTRY,
  REMINDER_ENTRY,
]);

export function archiveDirFor(sessionFile) {
  if (typeof sessionFile !== 'string' || !sessionFile.endsWith('.jsonl')) return null;
  return `${sessionFile.slice(0, -'.jsonl'.length)}${ARCHIVE_SUFFIX}`;
}

export function isValidSegmentName(name) {
  return typeof name === 'string' && SEGMENT_FILE_RE.test(name);
}

export function archiveSegmentPath(sessionFile, segmentName) {
  const dir = archiveDirFor(sessionFile);
  if (!dir || !isValidSegmentName(segmentName)) return null;
  return path.join(dir, segmentName);
}

/** Synchronous list of immutable archive segment paths for `sessionFile`, oldest first. */
export function archiveSegmentFilesSync(sessionFile) {
  const dir = archiveDirFor(sessionFile);
  if (!dir || !existsSync(dir)) return [];
  let items;
  try { items = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return items
    .filter((entry) => entry.isFile() && SEGMENT_FILE_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => Number(a.slice(0, -6)) - Number(b.slice(0, -6)))
    .map((name) => path.join(dir, name));
}

/** Async list of immutable archive segment paths for `sessionFile`, oldest first. */
export async function archiveSegmentFiles(sessionFile) {
  const dir = archiveDirFor(sessionFile);
  if (!dir) return [];
  let items;
  try { items = await readdir(dir, { withFileTypes: true }); } catch { return []; }
  return items
    .filter((entry) => entry.isFile() && SEGMENT_FILE_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => Number(a.slice(0, -6)) - Number(b.slice(0, -6)))
    .map((name) => path.join(dir, name));
}

/** Streams JSONL records line-by-line in 256 KiB chunks so multi-hundred-MB files never hit string limits. */
export function streamJsonlRecordsSync(file, onRecord) {
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(256 * 1024);
    let parts = [];
    let pos = 0;
    const emit = (buf) => {
      if (!buf.length) return;
      const raw = buf.toString('utf8');
      const trimmed = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (!trimmed.trim()) return;
      let parsed;
      try { parsed = JSON.parse(trimmed); } catch { return; }
      if (parsed && typeof parsed === 'object') onRecord(parsed, trimmed);
    };
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, pos)) > 0; ) {
      const data = chunk.subarray(0, n);
      let start = 0;
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
        const slice = data.subarray(start, end);
        emit(parts.length ? Buffer.concat([...parts, slice]) : slice);
        parts = [];
        start = end + 1;
      }
      if (start < n) parts.push(Buffer.from(data.subarray(start)));
      pos += n;
    }
    if (parts.length) emit(Buffer.concat(parts));
  } finally {
    closeSync(fd);
  }
}

function freshEntryId(usedIds) {
  for (let i = 0; i < 64; i += 1) {
    const id = randomBytes(4).toString('hex');
    if (!usedIds.has(id)) {
      usedIds.add(id);
      return id;
    }
  }
  const fallback = randomBytes(8).toString('hex');
  usedIds.add(fallback);
  return fallback;
}

function userFirstMessageText(message) {
  if (!message || message.role !== 'user') return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join(' ');
  }
  return '';
}

function companionCreatorOf(entry) {
  if (entry?.type !== 'custom_message' || entry.customType !== SESSION_MESSAGE_TYPE) return null;
  if (entry.details?.kind !== 'create' || entry.details.from?.companion !== true) return null;
  const from = entry.details.from;
  return {
    companionLead: true,
    companionId: (typeof from.companionId === 'string' && from.companionId) || 'segno',
    ...(typeof from.sessionId === 'string' && from.sessionId ? { companionSessionId: from.sessionId } : {}),
    ...(typeof from.title === 'string' && from.title ? { companionTitle: from.title } : {}),
  };
}

function fsyncFileSync(filePath) {
  const fd = openSync(filePath, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function fsyncDirSync(dirPath) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = openSync(dirPath, 'r');
    fsyncSync(fd);
  } catch { /* ignore unsupported dir fsync */ } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function nextSegmentName(archiveDir) {
  let max = 0;
  try {
    for (const entry of readdirSync(archiveDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const match = SEGMENT_FILE_RE.exec(entry.name);
      if (match) max = Math.max(max, Number(match[1]));
    }
  } catch { /* directory not yet created */ }
  return `${String(max + 1).padStart(4, '0')}.jsonl`;
}

/**
 * Plans and writes an archive rollover for `sessionFile`, keeping the newest `keepWindows`
 * context windows in the active file.
 *
 * If `commitGuard` is provided, it runs synchronously right before the atomic rename over
 * `sessionFile`: returning false aborts cleanly without touching `sessionFile` and deletes
 * the newly written temp/segment files.
 */
export function archiveSessionFile(sessionFile, {
  keepWindows = DEFAULT_KEEP_WINDOWS,
  triggerWindows = keepWindows + 1,
  commitGuard,
} = {}) {
  if (typeof sessionFile !== 'string' || !sessionFile.endsWith('.jsonl') || !existsSync(sessionFile)) {
    return { archived: false, reason: 'missing' };
  }
  const beforeStat = statSync(sessionFile);
  if (beforeStat.size === 0) return { archived: false, reason: 'empty' };

  // Pass 1: Lightweight metadata scan — build tree links & find window boundaries without keeping
  // large raw payloads in RAM. Only compact descriptors stay in memory during planning.
  let header = null;
  let headerRaw = null;
  const metaById = new Map();
  const order = [];
  let lineCount = 0;
  streamJsonlRecordsSync(sessionFile, (entry, raw) => {
    const idx = lineCount++;
    if (idx === 0) {
      if (entry.type === 'session') { header = entry; headerRaw = raw; }
      return;
    }
    if (entry.type === 'session' || typeof entry.id !== 'string' || !entry.id) return;
    const node = {
      idx,
      id: entry.id,
      parentId: entry.parentId ?? null,
      type: entry.type,
      customType: entry.customType ?? null,
      firstKeptEntryId: entry.type === 'compaction' ? (entry.firstKeptEntryId ?? null) : null,
      isWindowBoundary: isWindowCompaction(entry),
      timestamp: entry.timestamp ?? null,
    };
    metaById.set(entry.id, node);
    order.push(node);
  });

  if (!header || order.length === 0) return { archived: false, reason: 'invalid' };

  // Active branch root-to-leaf from the last entry in file order.
  const activeBranch = [];
  const activeSet = new Set();
  for (let cur = order.at(-1); cur && !activeSet.has(cur.id); cur = cur.parentId ? metaById.get(cur.parentId) : null) {
    activeSet.add(cur.id);
    activeBranch.push(cur);
  }
  activeBranch.reverse();

  const compactions = activeBranch.filter((node) => node.type === 'compaction');
  if (compactions.length < triggerWindows) {
    return { archived: false, reason: 'below-threshold', windows: compactions.length };
  }

  // Choose the cut point keeping `keepWindows` windows hot, ensuring the stitched cut entry
  // is NEVER a `message` or `custom_message` (context-notes SQLite hashes raw message JSON).
  const targetStart = Math.max(0, compactions.length - keepWindows);
  let cutNode = null;
  for (let i = targetStart; i < compactions.length; i += 1) {
    const comp = compactions[i];
    const fk = comp.firstKeptEntryId ? metaById.get(comp.firstKeptEntryId) : null;
    if (fk && activeSet.has(fk.id) && fk.type === 'custom' && fk.idx <= comp.idx) {
      cutNode = fk;
      break;
    }
    if (comp.firstKeptEntryId === comp.id || !comp.firstKeptEntryId) {
      cutNode = comp;
      break;
    }
  }
  if (!cutNode) return { archived: false, reason: 'no-safe-cut' };

  // Partition: `hotIds` = cutNode + every entry at/after cutNode.idx whose parent is in hotIds.
  // Preserves all recent branches/rewinds inside the hot windows; everything else archives verbatim.
  const hotIds = new Set([cutNode.id]);
  for (const node of order) {
    if (node.idx <= cutNode.idx) continue;
    if (node.parentId && hotIds.has(node.parentId)) hotIds.add(node.id);
  }
  const archivedCount = order.length - hotIds.size;
  if (archivedCount <= 0) return { archived: false, reason: 'nothing-to-archive' };

  const archiveDir = archiveDirFor(sessionFile);
  mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
  const segmentName = nextSegmentName(archiveDir);
  const segmentPath = path.join(archiveDir, segmentName);
  const segmentTmp = path.join(archiveDir, `.${segmentName}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  const activeTmp = path.join(path.dirname(sessionFile), `.${path.basename(sessionFile)}.${process.pid}.${randomBytes(4).toString('hex')}.archive.tmp`);

  // Pass 2: Stream original file once more, writing archived lines verbatim to segmentTmp and
  // collecting the tiny preamble + hot lines for activeTmp.
  const usedIds = new Set(metaById.keys());
  const latestSingleton = new Map();
  let latestSessionInfo = null;
  let latestModelChange = null;
  let latestThinkingChange = null;
  let latestAgyPreCut = null;
  let hasAgyInHot = false;
  let priorArchiveMessages = 0;
  let priorArchiveEntries = 0;
  let newlyArchivedMessages = 0;
  let firstMessage = '';
  let creator = null;

  // Track active-branch windows & latest note per path before cutNode.
  const branchPos = new Map(activeBranch.map((node, i) => [node.id, i]));
  const cutBranchPos = branchPos.get(cutNode.id);
  let currentWindow = null;
  const windowsById = new Map();
  const preCutNotesByPath = new Map();

  const segFd = openSync(segmentTmp, 'wx', 0o600);
  const hotLines = [];
  let cutRawEntry = null;
  try {
    writeFileSync(segFd, `${headerRaw}\n`);
    let idx = 0;
    streamJsonlRecordsSync(sessionFile, (entry, raw) => {
      const curIdx = idx++;
      if (curIdx === 0) return;
      if (entry.type === 'session' || typeof entry.id !== 'string' || !entry.id) return;

      if (hotIds.has(entry.id)) {
        if (entry.type === 'custom' && entry.customType === AGY_SESSION_ENTRY) hasAgyInHot = true;
        if (entry.id === cutNode.id) cutRawEntry = entry;
        else hotLines.push(raw);
        return;
      }

      // Archived entry: write verbatim to immutable segment.
      writeFileSync(segFd, `${raw}\n`);
      if (entry.type === 'message') {
        newlyArchivedMessages += 1;
        if (!firstMessage && entry.message?.role === 'user') {
          firstMessage = userFirstMessageText(entry.message);
        }
      }
      if (!creator) {
        const found = companionCreatorOf(entry);
        if (found) creator = found;
      }
      if (entry.type === 'custom' && entry.customType === ARCHIVE_ENTRY && entry.data) {
        priorArchiveMessages = Math.max(priorArchiveMessages, Number(entry.data.archivedMessages) || 0);
        priorArchiveEntries = Math.max(priorArchiveEntries, Number(entry.data.archivedEntries) || 0);
        if (!firstMessage && typeof entry.data.firstMessage === 'string') firstMessage = entry.data.firstMessage;
        if (!creator && entry.data.creator) creator = entry.data.creator;
        if (entry.data.carriedWindows && typeof entry.data.carriedWindows === 'object') {
          for (const [wid, win] of Object.entries(entry.data.carriedWindows)) windowsById.set(wid, win);
        }
        if (entry.data.lastArchivedWindow) {
          currentWindow = entry.data.lastArchivedWindow;
          windowsById.set(currentWindow.windowId, currentWindow);
        }
      }

      // Only active-branch pre-cut entries contribute to preamble state (never rewound branches).
      const pos = branchPos.get(entry.id);
      if (pos === undefined || pos >= cutBranchPos) return;

      if (entry.type === 'session_info') latestSessionInfo = entry;
      else if (entry.type === 'model_change') latestModelChange = entry;
      else if (entry.type === 'thinking_level_change') latestThinkingChange = entry;
      else if (entry.type === 'custom') {
        if (entry.customType === INIT_ENTRY && entry.data?.window) {
          currentWindow = entry.data.window;
          windowsById.set(currentWindow.windowId, currentWindow);
        }
        if (SINGLETON_CUSTOM_TYPES.has(entry.customType)) latestSingleton.set(entry.customType, entry);
        if (entry.customType === AGY_SESSION_ENTRY) latestAgyPreCut = entry;
        if (entry.customType === NOTE_ENTRY && typeof entry.data?.path === 'string') {
          preCutNotesByPath.set(entry.data.path, entry);
        }
      } else if (isWindowCompaction(entry)) {
        currentWindow = entry.details.window;
        windowsById.set(currentWindow.windowId, currentWindow);
      }
    });
    fsyncSync(segFd);
  } catch (error) {
    try { closeSync(segFd); } catch {}
    rmSync(segmentTmp, { force: true });
    throw error;
  }
  closeSync(segFd);

  if (!cutRawEntry) {
    rmSync(segmentTmp, { force: true });
    return { archived: false, reason: 'missing-cut-entry' };
  }

  // Assemble preamble chain rooted at parentId: null.
  const preamble = [];
  let prevId = null;
  const pushPreamble = (entry, { keepId = false } = {}) => {
    const id = keepId ? entry.id : freshEntryId(usedIds);
    const next = { ...entry, id, parentId: prevId };
    preamble.push(next);
    prevId = id;
    return next;
  };

  // Identity / configuration entries first (journalHeader reads the first 64 KiB for COMPANION_ENTRY).
  for (const type of [
    COMPANION_ENTRY,
    SIDE_CHAT_ENTRY,
    SYSTEM_PROMPT_REPLACEMENT_ENTRY,
    SCHEDULED_AGY_ENTRY,
    LEAD_ROLE_ENTRY_TYPE,
    TITLE_ENTRY,
    INIT_ENTRY,
    MODE_ENTRY,
    COMPANION_MODEL_ENTRY,
    REMINDER_ENTRY,
  ]) {
    const entry = latestSingleton.get(type);
    if (entry) pushPreamble(entry);
  }
  if (latestSessionInfo) pushPreamble(latestSessionInfo);
  if (latestModelChange) pushPreamble(latestModelChange);
  if (latestThinkingChange) pushPreamble(latestThinkingChange);
  if (!hasAgyInHot && latestAgyPreCut) pushPreamble(latestAgyPreCut);

  // Collect carried-over note windows needed for store.mjs validation.
  const carriedNotes = [...preCutNotesByPath.values()];
  const carriedWindows = {};
  for (const note of carriedNotes) {
    const wid = note.data?.windowId;
    if (typeof wid === 'string' && windowsById.has(wid)) {
      carriedWindows[wid] = windowsById.get(wid);
    }
  }

  // Archive link entry sits right before carried-over notes and cutEntry.
  // Walking backwards skips `custom` carried-over notes and jumps via `previousParentId` into `segment`.
  const archiveMarker = pushPreamble({
    type: 'custom',
    customType: ARCHIVE_ENTRY,
    timestamp: cutRawEntry.timestamp ?? new Date().toISOString(),
    data: {
      v: 1,
      segment: segmentName,
      previousParentId: cutRawEntry.parentId ?? null,
      archivedBeforeId: cutRawEntry.id,
      archivedEntries: priorArchiveEntries + archivedCount,
      archivedMessages: priorArchiveMessages + newlyArchivedMessages,
      ...(firstMessage ? { firstMessage } : {}),
      ...(creator ? { creator } : {}),
      ...(currentWindow ? { lastArchivedWindow: currentWindow } : {}),
      ...(Object.keys(carriedWindows).length ? { carriedWindows } : {}),
    },
  });

  // Carried-over notes keep their EXACT original `id` and `data` (required by context-notes SQLite).
  for (const note of carriedNotes) {
    pushPreamble(note, { keepId: true });
  }

  const stitchedCut = { ...cutRawEntry, parentId: prevId };

  const actFd = openSync(activeTmp, 'wx', 0o600);
  try {
    writeFileSync(actFd, `${headerRaw}\n`);
    for (const entry of preamble) writeFileSync(actFd, `${JSON.stringify(entry)}\n`);
    writeFileSync(actFd, `${JSON.stringify(stitchedCut)}\n`);
    for (const line of hotLines) writeFileSync(actFd, `${line}\n`);
    fsyncSync(actFd);
  } catch (error) {
    try { closeSync(actFd); } catch {}
    rmSync(activeTmp, { force: true });
    rmSync(segmentTmp, { force: true });
    throw error;
  }
  closeSync(actFd);

  // Synchronous commit phase: verify no concurrent writer touched sessionFile.
  const latestStat = statSync(sessionFile);
  const unchanged = latestStat.size === beforeStat.size && latestStat.mtimeMs === beforeStat.mtimeMs;
  if (!unchanged || (typeof commitGuard === 'function' && !commitGuard())) {
    rmSync(activeTmp, { force: true });
    rmSync(segmentTmp, { force: true });
    return { archived: false, reason: 'concurrent-write' };
  }

  // Commit archive segment first so the active file never points to a missing segment on crash.
  renameSync(segmentTmp, segmentPath);
  fsyncDirSync(archiveDir);
  renameSync(activeTmp, sessionFile);
  fsyncDirSync(path.dirname(sessionFile));

  const afterStat = statSync(sessionFile);
  return {
    archived: true,
    segment: segmentName,
    archiveMarkerId: archiveMarker.id,
    archivedCount,
    hotCount: hotIds.size,
    beforeBytes: beforeStat.size,
    afterBytes: afterStat.size,
  };
}

/** Finds the archive link record on a branch (if the file was rolled over). */
export function archiveLinkOf(entries) {
  for (const entry of entries ?? []) {
    if (entry?.type === 'custom' && entry.customType === ARCHIVE_ENTRY
        && isValidSegmentName(entry.data?.segment)
        && typeof entry.data?.previousParentId === 'string') {
      return { segment: entry.data.segment, previousParentId: entry.data.previousParentId };
    }
  }
  return null;
}

/** Reads an archive segment's active branch ending at `leafId` (root-first) and its own parent archive link. */
export function readSegmentBranchSync(segmentFile, leafId) {
  const byId = new Map();
  let lastEntry = null;
  streamJsonlRecordsSync(segmentFile, (entry) => {
    if (entry.type === 'session' || typeof entry.id !== 'string') return;
    byId.set(entry.id, entry);
    lastEntry = entry;
  });
  const branch = [];
  const seen = new Set();
  for (let cur = leafId ? byId.get(leafId) : lastEntry; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : null) {
    seen.add(cur.id);
    branch.push(cur);
  }
  branch.reverse();
  return { branch, archive: archiveLinkOf(branch) };
}

/**
 * Walks backwards across archive segments starting from `link` ({ segment, previousParentId }),
 * invoking `onBranch(branch)` (each branch oldest-first, segments visited newest-first) until
 * `onBranch` returns true or no older segments remain.
 */
export function walkArchiveBranchesSync(sessionFile, link, onBranch) {
  const visited = new Set();
  let current = link;
  while (current && !visited.has(current.segment)) {
    visited.add(current.segment);
    const segPath = archiveSegmentPath(sessionFile, current.segment);
    if (!segPath || !existsSync(segPath)) break;
    const { branch, archive } = readSegmentBranchSync(segPath, current.previousParentId);
    if (onBranch(branch, segPath) === true) break;
    current = archive;
  }
}

/** Reads the latest archive link from a file without reading the whole file (checks first 256 KiB). */
export async function readArchiveLinkHead(file) {
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    const buf = Buffer.allocUnsafe(Math.min(size, 256 * 1024));
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const lines = buf.toString('utf8', 0, bytesRead).split('\n');
    for (const line of lines) {
      if (!line.includes(ARCHIVE_ENTRY)) continue;
      try {
        const entry = JSON.parse(line);
        if (entry?.type === 'custom' && entry.customType === ARCHIVE_ENTRY
            && isValidSegmentName(entry.data?.segment)
            && typeof entry.data?.previousParentId === 'string') {
          return { segment: entry.data.segment, previousParentId: entry.data.previousParentId };
        }
      } catch {}
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}
