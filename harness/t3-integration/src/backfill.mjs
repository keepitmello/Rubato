// Turns the engine runs while T3 holds no stream on a thread reach that thread anyway. T3 stops an
// idle thread's provider session after 30 minutes (upstream ProviderSessionManager) and its Pi
// adapter brings nothing back when the session starts again; but the engine keeps running the
// conversation — team mail, a lead ending, Segno's greetings — so without this those turns never show.
//
// The thread is compared with the session itself, so a hole is found wherever it is, after a GUI
// restart too: the thread's messages are paired with the session's by their words, in order, and a
// message of the session left over — and newer than the thread's first message, so a side chat's
// copied history is never one — is missing. A reply the engine saved as one message with several
// texts (an Antigravity turn) is compared text by text, as T3 shows them. Where T3's own log says when the thread had no stream
// (RubatoPiSessions.ts streamGaps), only messages from those times count. Missing are: Segno's or the agent's words, a
// message another conversation or a messenger sent, what Segno said to the person (said-echo.mjs). The
// session is projected the way a history import projects it (bridge importedMessages: Segno's
// thread gets only the person's messages and reply/say). A missing message that continues the turn
// of the message it followed goes into that message's run — T3 orders a thread by run, then within a
// run by when an item arrived — under an id made from it, so writing it again changes nothing. One
// from a turn that began after that turn ended (a background job's end or team mail woke the
// engine) goes into a run of its own, with the rest of its turn after it: T3 shows a run's last
// message as its answer, so in the run before it would hide that turn's answer under "Worked for".
// What Segno said with reply or say also goes into a run of its own, or the person's turn
// (RubatoThreadImporter.ts appendOwnRun), so the phone hears of it.
import { sessionMessageId } from './events.mjs';

/** The context record of a message the backfill wrote; RubatoThreadImporter.ts writes it as `role`. */
export const BACKFILL_KIND = 'rubato-backfill';

/** The words of a message as both sides hold them: T3 writes an attached image and its context records differently. */
export const sameWords = (text) => String(text ?? '')
  .replace(/<t3_context[\s\S]*?<\/t3_context>/g, '')
  .replace(/!\[[^\]]*\]\(t3-context:[^)]*\)/g, '')
  .replace(/\[Image:[^\]]*\]/g, '')
  .replace(/\s+/g, '');

/** The id an item is written under: a session message keeps its own; a plain message gets one from its key. */
export function writtenId(item, threadId) {
  return item.context !== undefined ? item.id : sessionMessageId(threadId, `backfill:${item.id}`);
}

const inGap = (gaps, createdAt) => {
  if (gaps === undefined) return true;
  const at = Date.parse(createdAt);
  return Number.isFinite(at) && gaps.some((gap) => at >= gap.from && at <= gap.to);
};

/** The margin a companion's backfill reads its conversation from before the moment it starts at. */
export const COMPANION_WINDOW_MS = 10 * 60_000;

/**
 * From when (epoch ms) a companion's backfill reads its conversation, or undefined for all of it.
 * Segno's conversation grew to 100 MB; read whole on every pass while it worked, it held the
 * engine's thread over a second, then failed as larger than one reply can carry and came again
 * five seconds later (2026-11-20). What the room lacks was written after its newest bubble, and
 * after `compared`, the moment the last finished pass had read up to; the window starts a margin
 * before the later of the two. With neither the conversation is read whole.
 */
export function companionSince(threadMessages, compared) {
  const times = (threadMessages ?? []).map((message) => Date.parse(message.createdAt)).filter(Number.isFinite);
  if (Number.isFinite(compared)) times.push(compared);
  return times.length ? Math.max(...times) - COMPANION_WINDOW_MS : undefined;
}

/**
 * The room's messages a conversation read from `since` is compared with: from a margin further
 * back, so a bubble whose copy in the conversation sits just inside the window still finds it and
 * is never written twice. All of them when the conversation came whole (`since` undefined, or an
 * engine that reads only whole conversations).
 */
export function shownSince(threadMessages, since) {
  if (!Number.isFinite(since)) return threadMessages ?? [];
  return (threadMessages ?? []).filter((message) => !(Date.parse(message.createdAt) < since - COMPANION_WINDOW_MS));
}

/** A reply saved with several texts, one item per text as T3 shows them; the first keeps the turn start. */
const textByText = (item) => (Array.isArray(item.parts) && item.parts.length > 1
  ? item.parts.map((text, index) => ({ ...item, id: `${item.id}#${index}`, text, parts: undefined,
    turnStart: index === 0 ? item.turnStart : undefined }))
  : [item]);

// Read back to a known bubble before the first unchecked gap. It supplies both
// the run id and the preceding turn boundary, even after a long idle period.
export function gapAnchor(messages, gaps, compared) {
  if (!Array.isArray(gaps)) return;
  const gap = gaps.find(({ to }) => !Number.isFinite(compared) || to >= compared);
  if (!gap) return;
  const before = Math.max(gap.from, compared ?? -Infinity);
  let anchor;
  // Usually the last bubble wins. Older bubbles need no text normalization.
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const message = messages[i];
    const at = Date.parse(message.createdAt);
    if (at <= before && (!anchor || at > anchor.at) && sameWords(message.text)) anchor = { at, text: message.text };
  }
  return anchor;
}

export function containsAnchor(items, anchor) {
  const words = sameWords(anchor.text);
  return items.some(item => Math.abs(Date.parse(item.createdAt) - anchor.at) <= COMPANION_WINDOW_MS &&
    (item.parts?.length > 1 ? item.parts.some(text => sameWords(text) === words) : sameWords(item.text) === words));
}

/**
 * The projected session items the thread is missing, each with the run it goes into. Each thread
 * message is paired with the session message of the same words nearest to it in time; one left over is missing
 * when it is newer than the thread's first message, falls in one of `gaps` when T3's log gives them
 * (`{ from, to }` in ms), and is not the person's own words (the app writes those). One that
 * continues the turn of the last item before it the thread holds in a run goes into that run; one
 * from a turn that began after it (`turnStart`, bridge importedMessages) carries `turn`, the first
 * missing item of that turn, and no run: the caller gives the turn a run of its own. One with
 * nothing before it is left alone. `openTurn`: the engine is still running the session's last
 * turn, which the inventory shows as a turn of its own (RubatoPiInventory.ts showEngineRun), so
 * a last turn the thread lacks is left to it.
 */
export function missingItems(items, threadMessages, { gaps, chatLog = false, openTurn = false } = {}) {
  const projected = (items ?? []).flatMap(textByText).filter((item) => sameWords(item.text));
  const shown = (threadMessages ?? []).filter((message) => sameWords(message.text));
  const starts = shown.map((message) => Date.parse(message.createdAt)).filter(Number.isFinite);
  const threadStart = starts.length ? Math.min(...starts) : Infinity;
  // Each shown message pairs with the session message of the same words nearest to it in time: the
  // same words said twice ("Done.") are two messages, and the one the thread lacks is the other one.
  const byWords = new Map();
  projected.forEach((item, index) => {
    const words = sameWords(item.text);
    if (!byWords.has(words)) byWords.set(words, []);
    byWords.get(words).push(index);
  });
  const pairedWith = new Map(); // projected index -> shown message
  for (const message of shown) {
    const candidates = (byWords.get(sameWords(message.text)) ?? []).filter((index) => !pairedWith.has(index));
    if (!candidates.length) continue;
    const at = Date.parse(message.createdAt);
    const distance = (index) => Math.abs((Date.parse(projected[index].createdAt) || 0) - (Number.isFinite(at) ? at : 0));
    const nearest = candidates.reduce((best, index) => (distance(index) < distance(best) ? index : best));
    pairedWith.set(nearest, message);
  }
  const missing = [];
  let anchored = false;
  let runId = null;
  // The turn the thread does not show, from the item that began it: `null` while the items continue
  // the run of the last shown one, `true` once a new turn began and none of it was written yet.
  let turn = null;
  projected.forEach((item, index) => {
    const paired = pairedWith.get(index);
    if (paired) {
      anchored = true;
      const run = paired.runId ?? paired.turnId ?? null;
      // A message T3 shows outside any run (a session message's bubble) keeps the run before it, and
      // when it began a turn, what follows is that turn's.
      if (run !== null) { runId = run; turn = null; } else if (item.turnStart && !chatLog) turn = true;
      return;
    }
    // A companion's projection is already only the person's conversation, not a copied work
    // thread. Restore holes from any transport, even before the app first opened or while its
    // stream was connected but an older filter discarded Telegram messages.
    if (chatLog) { missing.push({ item, runId }); return; }
    if (item.turnStart) turn = true;
    const theirs = item.role === 'assistant' || item.context !== undefined;
    const since = Date.parse(item.createdAt) >= threadStart;
    if (!theirs || !since || !inGap(gaps, item.createdAt) || !anchored) return;
    if (turn === true) turn = item.id;
    missing.push(turn === null ? { item, runId } : { item, runId: null, turn });
  });
  if (!openTurn || turn === null) return missing;
  // The session's last turn, still running: none of it is the thread's to write yet.
  return missing.filter((entry) => entry.turn === undefined || entry.turn !== turn);
}

/**
 * One item as the thread writes it (bridge appendSessionMessage), in `runId`. A session message or
 * an echo of Segno's words already carries its record (and reply's its own run); a plain user
 * or assistant message carries a backfill record that says which it was, so T3 writes it in that role.
 */
export function backfillItem(item, threadId, runId = null) {
  const run = runId && item.ownRun !== true ? { runId } : {};
  if (item.context !== undefined) return { ...item, ...run };
  return {
    id: writtenId(item, threadId),
    role: 'user',
    text: item.text,
    createdAt: item.createdAt,
    ...run,
    ...(item.ownRun === true ? { ownRun: true } : {}),
    context: { version: 1, records: [{ version: 1, contextId: BACKFILL_KIND, kind: BACKFILL_KIND, label: item.role,
      payload: { v: 1, role: item.role === 'assistant' ? 'assistant' : 'user' } }] },
  };
}
