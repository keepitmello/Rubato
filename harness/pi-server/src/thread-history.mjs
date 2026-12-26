import { open } from 'node:fs/promises';
import { REPLY_TOOL, SAY_TOOL } from '../../companion/home.mjs';
import { SESSION_MESSAGE_TYPE } from '../../pi-runtime/features/session-link/message.mjs';
import { FRAME_BUDGET, PayloadTooLargeError } from './wire.mjs';
import { ARCHIVE_ENTRY, archiveSegmentPath, isValidSegmentName } from './session-archive.mjs';

// The app imports words, turn boundaries and delivery receipts, not provider inputs.
// Project each row before retaining it: a single `read` can carry hundreds of frames.
const deliveries = new Set([REPLY_TOOL, SAY_TOOL, 'telegram_send']);
export function threadMessage(message) {
  const { entryId, role, timestamp, model, stopReason, content, toolName, toolCallId, isError, details } = message;
  if (role === 'custom') {
    if (message.customType !== SESSION_MESSAGE_TYPE) return { entryId, role, timestamp };
    const { kind, messageId, text, from, attachments } = details ?? {};
    return { entryId, role, timestamp, customType: message.customType, display: message.display,
      details: { kind, messageId, text, from,
        attachments: Array.isArray(attachments) ? attachments.map(item => ({ path: item?.path })) : undefined } };
  }
  if (role === 'toolResult') {
    if (!deliveries.has(toolName)) return;
    return { entryId, role, timestamp, toolName, toolCallId, isError,
      details: { state: details?.state, target: details?.target },
      content: Array.isArray(content) ? content.filter(part => part.type === 'text') : [] };
  }
  if (role !== 'user' && role !== 'assistant') return;
  // The opener distinguishes app restarts from people typing the same words.
  // Preserve the marker, not a second copy of the person's prompt.
  const visible = Array.isArray(content) ? [] : content;
  if (Array.isArray(content)) for (const part of content) {
    if (part?.type === 'text') visible.push({ type: 'text', text: part.text });
    else if (part?.type === 'toolCall' && deliveries.has(part.name)) visible.push(part);
  }
  if (role === 'assistant') return { entryId, role, timestamp, model, stopReason, content: visible };
  const user = { entryId, role, timestamp, content: visible };
  if (model !== undefined) user.model = model;
  if (message.rubatoOrigin) user.rubatoOrigin = message.rubatoOrigin;
  if (typeof message.rubatoAppText === 'string' || message.rubatoAppText === true) user.rubatoAppText = true;
  return user;
}

export function receivedRow(entry) {
  if (entry.type !== 'custom_message') return;
  const session = entry.customType === SESSION_MESSAGE_TYPE;
  if (session && entry.display === false && entry.details?.kind !== 'wake') return;
  return { entryId: entry.id, role: 'custom', customType: entry.customType, content: entry.content,
    display: session ? entry.display !== false : false, details: entry.details, timestamp: new Date(entry.timestamp).getTime() };
}

// Read backwards from a fixed file position, assembling a long line only once.
// A page ends at a row boundary, not a timestamp (many entries can share one).
// Yield to the file system per chunk, not a promise per message.
async function backwards(handle, end, take) {
  let pieces = [];
  while (end > 0) {
    const start = Math.max(0, end - 256 * 1024);
    const chunk = Buffer.allocUnsafe(end - start);
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, start);
    if (bytesRead !== chunk.length) throw new Error('Session changed while reading history');
    let right = chunk.length;
    while (right > 0) {
      const cut = chunk.lastIndexOf(10, right - 1);
      pieces.push(chunk.subarray(cut + 1, right));
      if (cut < 0) break;
      const line = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces.reverse());
      if (line.length && !take(line.toString(), start + cut + 1 + line.length)) return;
      pieces = [];
      right = cut;
    }
    end = start;
  }
}

export const PAGE_BYTES = 2 * 1024 * 1024;
export async function threadPage({ file, id, version, since, maxBytes, cursor }) {
  const segment = cursor?.segment;
  const targetFile = segment !== undefined ? archiveSegmentPath(file, segment) : file;
  if (!targetFile) throw new Error('Invalid history cursor');
  const handle = await open(targetFile, 'r');
  try {
    const { size, dev, ino } = await handle.stat();
    if (!cursor && !Number.isFinite(since) && Number.isFinite(maxBytes) && size > maxBytes) throw new PayloadTooLargeError(size, maxBytes);
    const identity = `${dev}:${ino}`;
    if (cursor) {
      const sameFileCursor = cursor.identity !== undefined;
      if (sameFileCursor && (cursor.identity !== identity || !Number.isSafeInteger(cursor.end) || cursor.end <= 0 || cursor.end > size)) {
        throw new Error('Invalid history cursor');
      }
      if (typeof cursor.parent !== 'string') throw new Error('Invalid history cursor');
    }
    const startEnd = cursor?.identity !== undefined ? cursor.end : size;
    const whole = !cursor && !Number.isFinite(since) && size <= PAGE_BYTES;
    const header = Buffer.allocUnsafe(whole ? size : Math.min(size, 4096));
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead !== header.length) throw new Error('Session changed while reading history');
    let first;
    const newline = header.indexOf(10);
    try { first = JSON.parse(header.toString('utf8', 0, newline < 0 ? header.length : newline)); } catch { return null; }
    if (first.type !== 'session' || first.version !== version) return null; // Pi migrates legacy entries as a unit.
    if (first.id !== id) throw new Error('Session changed while reading history');
    const messages = [];
    let parent = cursor?.parent;
    let model = null;
    let bytes = 0;
    let next;
    const take = (line, end) => {
      let entry;
      try { entry = JSON.parse(line); } catch { return true; }
      if (!entry || entry.type === 'session' || (parent !== undefined && entry.id !== parent)) return true;
      if (entry.type === 'custom' && entry.customType === ARCHIVE_ENTRY
          && isValidSegmentName(entry.data?.segment) && typeof entry.data?.previousParentId === 'string') {
        next = { segment: entry.data.segment, parent: entry.data.previousParentId };
        return false;
      }
      if (Number.isFinite(since) && Date.parse(entry.timestamp) < since) return false;
      if (!model && entry.type === 'model_change') model = `${entry.provider}/${entry.modelId}`;
      const raw = entry.type === 'message' ? { entryId: entry.id, ...entry.message } : receivedRow(entry);
      const message = raw && threadMessage(raw);
      if (message) {
        const cost = size <= PAGE_BYTES ? 0 : Buffer.byteLength(JSON.stringify(message)) + 1;
        if (cost > FRAME_BUDGET - 4096) throw new PayloadTooLargeError(cost, FRAME_BUDGET);
        if (bytes && bytes + cost > PAGE_BYTES) {
          next = { ...(segment !== undefined ? { segment } : {}), identity, end, parent: entry.id };
          return false;
        }
        messages.push(message);
        bytes += cost;
      }
      parent = entry.parentId;
      return parent != null;
    };
    if (whole) {
      const lines = header.toString().split('\n');
      for (let i = lines.length - 1; i > 0; i--) if (lines[i] && !take(lines[i])) break;
    } else await backwards(handle, startEnd, take);
    return { sessionId: id, ...(Number.isFinite(since) ? { since } : { model }),
      messages: messages.reverse(), ...(next ? { next } : {}) };
  } finally { await handle.close(); }
}
