import { open } from 'node:fs/promises';
import { REPLY_TOOL, SAY_TOOL } from '../../companion/home.mjs';
import { SESSION_MESSAGE_TYPE } from '../../pi-runtime/features/session-link/message.mjs';
import { FRAME_BUDGET, PayloadTooLargeError } from './wire.mjs';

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
  const origin = role === 'user' ? { rubatoOrigin: message.rubatoOrigin,
    rubatoAppText: typeof message.rubatoAppText === 'string' || message.rubatoAppText === true || undefined } : {};
  return { entryId, role, timestamp, model, stopReason, ...origin, content: Array.isArray(content)
    ? content.flatMap(part => part.type === 'text' ? [{ type: 'text', text: part.text }]
      : part.type === 'toolCall' && deliveries.has(part.name) ? [part] : [])
    : content };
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
async function* backwards(handle, end) {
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
      yield { start: start + cut + 1, line: pieces.length === 1 ? pieces[0] : Buffer.concat(pieces.reverse()) };
      pieces = [];
      right = cut;
    }
    end = start;
  }
  if (pieces.length) yield { start: 0, line: Buffer.concat(pieces.reverse()) };
}

export const PAGE_BYTES = 2 * 1024 * 1024;
export async function threadPage({ file, id, version, since, cursor }) {
  const handle = await open(file, 'r');
  try {
    const { size, dev, ino } = await handle.stat();
    const identity = `${dev}:${ino}`;
    if (cursor && (cursor.identity !== identity || !Number.isSafeInteger(cursor.end) ||
      cursor.end <= 0 || cursor.end > size || typeof cursor.parent !== 'string')) throw new Error('Invalid history cursor');
    const header = Buffer.alloc(Math.min(4096, size));
    await handle.read(header, 0, header.length, 0);
    let first;
    try { first = JSON.parse(header.toString().split('\n', 1)[0]); } catch { return null; }
    if (first.type !== 'session' || first.version !== version) return null; // Pi migrates legacy entries as a unit.
    if (first.id !== id) throw new Error('Session changed while reading history');
    const messages = [];
    let parent = cursor?.parent;
    let model = null;
    let bytes = 0;
    let next;
    for await (const { start, line } of backwards(handle, cursor?.end ?? size)) {
      if (!line.length) continue;
      let entry;
      try { entry = JSON.parse(line.toString()); } catch { continue; }
      if (!entry || entry.type === 'session' || (parent !== undefined && entry.id !== parent)) continue;
      if (Number.isFinite(since) && Date.parse(entry.timestamp) < since) break;
      if (!model && entry.type === 'model_change') model = `${entry.provider}/${entry.modelId}`;
      const raw = entry.type === 'message' ? { entryId: entry.id, ...entry.message } : receivedRow(entry);
      const message = raw && threadMessage(raw);
      if (message) {
        const cost = Buffer.byteLength(JSON.stringify(message)) + 1;
        if (cost > FRAME_BUDGET - 4096) throw new PayloadTooLargeError(cost, FRAME_BUDGET);
        if (bytes && bytes + cost > PAGE_BYTES) {
          next = { identity, end: start + line.length, parent: entry.id };
          break;
        }
        messages.push(message);
        bytes += cost;
      }
      parent = entry.parentId;
      if (parent == null) break;
    }
    return { sessionId: id, ...(Number.isFinite(since) ? { since } : { model }),
      messages: messages.reverse(), ...(next ? { next } : {}) };
  } finally { await handle.close(); }
}
