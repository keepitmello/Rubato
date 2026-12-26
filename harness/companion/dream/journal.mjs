// Read-only journal source shared by the project, companion and evidence passes. Never open a
// SessionManager: it can migrate or repair the live file while a conversation is still writing.
import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { scheduleHome } from '../../../packages/schedule-core/src/store.mjs';
import { SESSION_MESSAGE_TYPE, SYSTEM_ANCHOR } from '../../pi-runtime/features/session-link/message.mjs';
import { originOf, sourceText } from '../../rubato-pi/src/context-notes/continuity.mjs';
import { COMPANION_ENTRY } from '../companion.mjs';
import { isRestartContinuation } from '../answer-check.mjs';
import { ARCHIVE_SUFFIX } from '../../rubato-pi/src/context-notes/protocol.mjs';

export function scheduledSessionIds(env = process.env) {
  const ids = new Set();
  try {
    const { runs } = JSON.parse(readFileSync(path.join(scheduleHome(env), 'state.json'), 'utf8'));
    for (const run of Array.isArray(runs) ? runs : []) {
      if (run?.kind !== 'message' && typeof run?.sessionId === 'string') ids.add(run.sessionId);
    }
  } catch { /* no scheduler */ }
  return ids;
}

export function journalRoots(agent) {
  return ['sessions', 'agy-sessions', 'agy-bridge-sessions'].map(dir => path.join(agent, dir));
}

function* files(dir, nested = false) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isFile() && file.endsWith('.jsonl')) yield file;
    if (!nested && entry.isDirectory() && !entry.name.endsWith('-artifacts') && !entry.name.endsWith(ARCHIVE_SUFFIX)) {
      yield* files(file, true);
    }
  }
}

// The engine writes the identity marker immediately after the header. An absent id on old
// markers means Segno, not the current profile. Never fall back to cwd alone for a private read.
export function journalHeader(file, { notesOnly = false } = {}) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    const lines = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0)).split('\n');
    const head = JSON.parse(lines.shift());
    if (notesOnly) return head; // Already selected journal; old work-note archives may lack cwd.
    if (head?.type !== 'session' || typeof head.id !== 'string' || !head.id || typeof head.cwd !== 'string' || !head.cwd) return;
    let companion;
    let body = false;
    for (const line of lines) {
      if (!line.includes(COMPANION_ENTRY)) {
        if (line.trim()) body = true;
        continue;
      }
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry?.type !== 'custom' || entry.customType !== COMPANION_ENTRY) { body = true; continue; }
      const id = entry.data?.id === undefined ? 'segno' : entry.data.id;
      if (typeof id !== 'string' || !id || (companion && id !== companion)) return;
      companion = id;
    }
    if (!body) return; // A bridge may exist solely to own sidecar state.
    return { id: head.id, cwd: head.cwd, startedAt: head.timestamp ?? '', companion };
  } catch { return; } finally { closeSync(fd); }
}

export function* journals(roots, { profile, skipSession } = {}) {
  const seen = new Set();
  for (const root of roots) for (const file of files(root)) {
    let header, mtimeMs;
    try {
      header = journalHeader(file);
      if (!header || header.companion !== profile?.id || seen.has(header.id) || skipSession?.(header.id)) continue;
      if (profile && realpathSync(header.cwd) !== realpathSync(profile.home)) continue;
      mtimeMs = statSync(file).mtimeMs;
    } catch { continue; } // A journal or checkout disappeared during discovery.
    seen.add(header.id);
    yield { ...header, path: file, mtimeMs };
  }
}

export function entryTime(entry) {
  // ACP may stamp a reply at turn start. The journal entry is appended at settlement.
  const time = value => typeof value === 'number' ? value : Date.parse(value ?? '');
  const written = time(entry.timestamp);
  const sent = time(entry.message?.timestamp);
  return Number.isFinite(written) ? (Number.isFinite(sent) ? Math.max(written, sent) : written) : sent;
}

export function humanText(entry) {
  const message = entry.message;
  if (message?.role !== 'user' || isRestartContinuation(message)) return;
  if (message.rubatoOrigin !== undefined && message.rubatoOrigin !== 'person') return;
  if ((message.rubatoOrigin !== undefined || message.rubatoAppText !== undefined) && originOf(entry) !== 'human') return;
  const text = sourceText(entry).trim();
  return text && text !== SYSTEM_ANCHOR ? text : undefined;
}

// Suppress the answer too, even when the trigger falls before the cursor. Decide on the
// active branch, not file order: an abandoned review must not silence a real conversation.
export function conversationBranch(file, project, { companion = false } = {}) {
  const rows = activeBranch(file, entry => {
    let muted;
    if (entry.type === 'message' && entry.message?.role === 'user') muted = !humanText(entry);
    if (entry.type === 'custom_message' && entry.customType === SESSION_MESSAGE_TYPE) {
      const { kind, what } = entry.details ?? {};
      muted = !companion || /^(schedule|scheduled|persona-review|review|dream|self-review|self-summary|daily-report)$/.test(what ?? kind);
    }
    const value = project(entry);
    return muted !== undefined || value ? { muted, value } : undefined;
  });
  let muted = false;
  const out = [];
  for (const row of rows) {
    muted = row.muted ?? muted;
    if (!muted && row.value) out.push(row.value);
  }
  return out;
}

/** Streams a JSONL file line-by-line in fixed chunks so huge session logs do not OOM the worker heap. */
function forEachJsonlLine(file, visit, chunkBytes = 512 * 1024) {
  const fd = openSync(file, 'r');
  const buf = Buffer.allocUnsafe(chunkBytes);
  const decoder = new StringDecoder('utf8');
  let carry = '';
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, chunkBytes, null);
      if (n <= 0) break;
      carry += decoder.write(buf.subarray(0, n));
      let start = 0;
      for (;;) {
        const nl = carry.indexOf('\n', start);
        if (nl === -1) break;
        const line = carry.slice(start, nl);
        if (line.trim()) visit(line);
        start = nl + 1;
      }
      carry = start > 0 ? carry.slice(start) : carry;
    }
    carry += decoder.end();
    if (carry.trim()) visit(carry);
  } finally { closeSync(fd); }
}

// Walk from the last journal entry, not the last *message*. Keep links even across old,
// filtered or custom entries, but never retain the full journal (often 250MB+).
export function activeBranch(file, project) {
  const nodes = new Map();
  const linear = [];
  let leaf;
  forEachJsonlLine(file, line => {
    let entry;
    try { entry = JSON.parse(line); } catch { return; }
    if (!entry || entry.type === 'session') return;
    const value = project(entry);
    if (typeof entry.id === 'string') {
      nodes.set(entry.id, { parentId: entry.parentId, value });
      if (entry.parentId !== undefined) leaf = entry.id;
    }
    if (leaf === undefined && value) linear.push(value);
  });
  if (leaf === undefined) return linear; // Legacy journals without parent links.
  const branch = [];
  while (nodes.has(leaf)) {
    const { parentId, value } = nodes.get(leaf);
    nodes.delete(leaf); // A corrupt cycle must not hang the export.
    if (value) branch.push(value);
    leaf = parentId;
  }
  return branch.reverse();
}

