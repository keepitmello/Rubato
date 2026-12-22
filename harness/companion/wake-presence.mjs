import { readPresence } from './presentations.mjs';

// Only text survives both native and ACP wake projection. Keep the original first
// line (clock and lead outcome parsers) and separate this snapshot from quoted text.
export function withReadAwareness(text, env) {
  let state;
  try { state = readPresence(env); }
  catch { return text; } // An unavailable room must not block a wake or a lead's outcome.
  const { lastReadAt, lastUserMessageAt, unreadCount, asOf } = state;
  if (!lastReadAt && !lastUserMessageAt && !unreadCount) return text;
  return `${text}\n\nChat read state (epoch ms; 0 time = unknown, not approval): ` +
    `lastReadAt=${lastReadAt} lastUserMessageAt=${lastUserMessageAt} unread=${unreadCount} asOf=${asOf}`;
}
