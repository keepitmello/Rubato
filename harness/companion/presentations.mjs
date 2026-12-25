// One room, shared by the engine, its staged companion tools and the app server.
// The compact timeline never reads an HTML body. Read cursors and deliveries live
// here too, not in the control tower's read/modify/write state.json.
import { randomUUID } from 'node:crypto';
import { updateSettlement } from './settlement.mjs';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { companionHomeFor, landsInside } from './home.mjs';
import { MARKDOWN_LIMIT, renderPresentationMarkdown } from './presentation-markdown.mjs';

export const PRESENT_TOOL = 'present';
export const CHOICE_CHANNEL = 'presentation';
export const PROPOSAL_CARD_PREFIX = 'proposal:';
export const HTML_LIMIT = 512_000;
export { MARKDOWN_LIMIT, renderPresentationMarkdown };

const schema = `
  CREATE TABLE IF NOT EXISTS cards (
    key TEXT PRIMARY KEY, sessionId TEXT NOT NULL, title TEXT NOT NULL, takeaway TEXT NOT NULL,
    createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, html TEXT NOT NULL, actions TEXT NOT NULL,
    resolved TEXT, sending TEXT, claimedAt INTEGER
  );
  CREATE TABLE IF NOT EXISTS presence (
    id INTEGER PRIMARY KEY CHECK(id = 1), lastReadAt INTEGER NOT NULL, lastUserMessageAt INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO presence VALUES (1, 0, 0);
  CREATE TABLE IF NOT EXISTS unread (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
`;

function room(env, work) {
  const home = companionHomeFor(env);
  const file = path.join(home, 'room.sqlite');
  if (!landsInside(home, file)) throw new Error('The room database must be inside the companion home.');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 3000; BEGIN IMMEDIATE;');
    if (!db.prepare('PRAGMA user_version').get().user_version) db.exec(`${schema} PRAGMA user_version = 1;`);
    const result = work(db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); } // Rolls back a failed change. No lock held during delivery.
}

const builtIn = env => (env.RUBATO_COMPANION_ID || 'segno') === 'segno';

// Called before creating the first session or seeding any files. Absence of a
// settlement row in a previously used home means graduated, never a migration.
export function activateSettlement(env, rows, at = Date.now()) {
  if (!builtIn(env) || rows.some(row => row.companion && (row.companionId ?? 'segno') === 'segno')) return;
  const home = companionHomeFor(env);
  if (existsSync(home) && readdirSync(home).some(name => !['settings.json', '.engine-claims', '.DS_Store', 'desktop.ini', 'Thumbs.db'].includes(name))) return;
  return room(env, db => updateSettlement(db, { event: 'activate', at }));
}

export function settlementRow(env, options) {
  if (!builtIn(env) || !existsSync(path.join(companionHomeFor(env), 'room.sqlite'))) return;
  const row = room(env, db => updateSettlement(db, options));
  if (row && (!row.state.graduatedAt || options?.event === 'patch')) return row;
}

function presence(db) {
  const { lastReadAt, lastUserMessageAt } = db.prepare('SELECT * FROM presence').get();
  const { unreadCount, latest } = db.prepare('SELECT count(*) AS unreadCount, max(at) AS latest FROM unread').get();
  return { lastReadAt, lastUserMessageAt, unreadCount, asOf: Math.max(Date.now(), latest ?? 0, lastReadAt, lastUserMessageAt) };
}

export function readPresence(env = process.env) {
  if (!existsSync(path.join(companionHomeFor(env), 'room.sqlite')))
    return { lastReadAt: 0, lastUserMessageAt: 0, unreadCount: 0, asOf: Date.now() };
  return room(env, presence);
}

function advance(db, field, at) {
  const { asOf } = presence(db);
  if (!Number.isSafeInteger(at) || at < 0) throw new TypeError('Expected a non-negative epoch timestamp in milliseconds.');
  db.prepare(`UPDATE presence SET ${field} = max(${field}, ?)`).run(Math.min(at, asOf));
  db.exec('DELETE FROM unread WHERE at <= (SELECT max(lastReadAt, lastUserMessageAt) FROM presence)');
  return presence(db);
}

// The caller sends the server timestamp of the snapshot it actually saw, not
// its device clock: a late acknowledgement cannot clear a newer delivery.
export function markRead(at, env = process.env) {
  return room(env, db => advance(db, 'lastReadAt', at ?? presence(db).asOf));
}

export function recordUserMessage(env = process.env, at) {
  return room(env, db => {
    const result = advance(db, 'lastUserMessageAt', at ?? presence(db).asOf);
    if (builtIn(env)) updateSettlement(db, { event: 'user', at: result.lastUserMessageAt });
    return result;
  });
}

function delivered(db, id, previous = 0) {
  // A delivery in the same millisecond as the previous snapshot is still newer.
  const at = Math.max(presence(db).asOf, previous) + 1;
  db.prepare('INSERT OR REPLACE INTO unread VALUES (?, ?)').run(id, at);
  return at;
}

export function recordDelivery(env = process.env, { tip = false } = {}) {
  return room(env, db => {
    const at = delivered(db, `reply:${randomUUID()}`);
    if (builtIn(env)) updateSettlement(db, { event: tip ? 'tip' : 'reply', at });
    return at;
  });
}

function line(value, name, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value))
    throw new TypeError(`${name} must be one non-empty line, at most ${limit} characters.`);
  return value.trim();
}

function buttons(actions = []) {
  if (!Array.isArray(actions) || actions.length > 12) throw new TypeError('Provide at most 12 actions.');
  const seen = new Set();
  return actions.map(action => {
    const id = line(action?.id, 'id', 80);
    if (seen.has(id)) throw new TypeError('Action ids must be unique.');
    seen.add(id);
    const { kind, primary } = action;
    if (primary !== undefined && typeof primary !== 'boolean') throw new TypeError('primary must be a boolean.');
    const button = { id, kind, label: line(action.label, 'label', 100), ...(primary === true ? { primary } : {}) };
    if (kind === 'choose' && action.target === undefined)
      return { ...button, replyText: line(action.replyText ?? button.label, 'replyText', 500) };
    if (kind === 'open' && action.replyText === undefined) {
      const target = line(action.target, 'target', 2048);
      if (/^https:\/\//i.test(target) && URL.canParse(target)) {
        const url = new URL(target);
        if (!url.username && !url.password) return { ...button, target };
      }
    }
    throw new TypeError('Use choose with optional replyText, or open with an HTTPS target.');
  });
}

const fields = 'key, sessionId, title, takeaway, createdAt, updatedAt, resolved';
const card = row => ({ ...row, resolved: JSON.parse(row.resolved) });

export function listPresentations(env = process.env) {
  return room(env, db => ({
    presentations: db.prepare(`SELECT ${fields} FROM cards ORDER BY createdAt, rowid`).all().map(card),
    ...presence(db),
  }));
}

export function readPresentation(key, env = process.env) {
  return room(env, db => {
    const row = db.prepare(`SELECT ${fields}, html, actions FROM cards WHERE key = ?`).get(line(key, 'key', 120));
    return row ? { ...card(row), actions: JSON.parse(row.actions) } : null;
  });
}

export function savePresentation(input, sessionId, env = process.env, { once = false } = {}) {
  const key = line(input.key, 'key', 120);
  if (!once && key.startsWith(PROPOSAL_CARD_PREFIX)) throw new TypeError('Reserved proposal card key.');
  const title = line(input.title, 'title', 160);
  const takeaway = line(input.takeaway, 'takeaway', 400);
  const actions = JSON.stringify(buttons(input.actions));
  const hasHtml = input.html !== undefined;
  const hasMarkdown = input.markdown !== undefined;
  if (hasHtml && hasMarkdown) throw new TypeError('Provide either markdown or html, not both.');
  if (!hasHtml && !hasMarkdown) throw new TypeError('Provide non-empty markdown or html.');
  let html;
  if (hasMarkdown) {
    if (typeof input.markdown !== 'string' || !input.markdown.trim() || input.markdown.length > MARKDOWN_LIMIT)
      throw new TypeError(`Provide non-empty markdown of at most ${MARKDOWN_LIMIT} characters.`);
    html = renderPresentationMarkdown(input.markdown);
    if (html.length > HTML_LIMIT)
      throw new TypeError(`Rendered markdown exceeds the ${HTML_LIMIT}-character card limit.`);
  } else {
    if (typeof input.html !== 'string' || !input.html.trim() || input.html.length > HTML_LIMIT)
      throw new TypeError(`Provide non-empty HTML of at most ${HTML_LIMIT} characters.`);
    html = input.html;
  }
  return room(env, db => {
    const prior = db.prepare(`SELECT ${fields}, claimedAt FROM cards WHERE key = ?`).get(key);
    if (once && prior) return card(prior);
    if (prior?.claimedAt > Date.now() - 30_000) throw new Error('A choice is being delivered. Refresh before updating.');
    const at = delivered(db, `present:${key}`, prior?.updatedAt);
    return card(db.prepare(`INSERT INTO cards (key, sessionId, title, takeaway, createdAt, updatedAt, html, actions)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET
      sessionId=excluded.sessionId, title=excluded.title, takeaway=excluded.takeaway,
      updatedAt=excluded.updatedAt, html=excluded.html, actions=excluded.actions,
      resolved=NULL, sending=NULL, claimedAt=NULL RETURNING ${fields}`)
      .get(key, line(sessionId, 'sessionId', 256), title, takeaway, at, at, html, actions));
  });
}

// Reflect an external decision without creating another delivery or moving the
// original card in the timeline. Old choose requests can no longer be sent.
export function resolveProposalCards(decisions, env = process.env) {
  if (!decisions.length || !existsSync(path.join(companionHomeFor(env), 'room.sqlite'))) return;
  room(env, db => {
    const get = db.prepare('SELECT resolved, updatedAt FROM cards WHERE key=?');
    const set = db.prepare('UPDATE cards SET resolved=?, sending=NULL, claimedAt=NULL WHERE key=?');
    const clear = db.prepare('DELETE FROM unread WHERE id=?');
    for (const { key, state, replyText } of decisions) {
      const row = get.get(key);
      if (!row) continue;
      const prior = JSON.parse(row.resolved);
      // A delayed reconciliation of "in progress" must never roll back a final decision.
      if (prior && (prior.actionId !== 'in_progress' || state === 'in_progress')) continue;
      const resolved = { actionId: state, replyText, at: Math.max(Date.now(), (prior?.at ?? row.updatedAt) + 1) };
      set.run(JSON.stringify(resolved), key);
      clear.run(`present:${key}`);
    }
  });
}

// Only the authenticated app's explicit choice reaches this path. No HTML or
// caller-supplied reply text crosses it. A lost receipt can be retried with the
// same channel message id; session-link deduplicates both queued and written ids.
export async function choosePresentation({ key, actionId, updatedAt }, sessionId, send, env = process.env) {
  key = line(key, 'key', 120);
  const preview = key.startsWith(PROPOSAL_CARD_PREFIX);
  const claim = room(env, db => {
    const row = db.prepare(`SELECT ${fields}, actions, sending, claimedAt FROM cards WHERE key=?`).get(key);
    if (!row || row.sessionId !== sessionId || row.updatedAt !== updatedAt) return;
    const action = JSON.parse(row.actions).find(item => item.kind === 'choose' && item.id === actionId);
    if (!action) return;
    if (row.resolved) return !preview && JSON.parse(row.resolved).actionId === actionId ? { done: true } : undefined;
    if (row.sending && (row.sending !== actionId || row.claimedAt > Date.now() - 30_000)) return;
    const at = Math.max(Date.now(), updatedAt);
    db.prepare('UPDATE cards SET sending=?, claimedAt=? WHERE key=?').run(actionId, at, key);
    return { at, replyText: action.replyText };
  });
  if (!claim) return null;
  if (!claim.done) {
    try {
      await send({ to: sessionId, from: { channel: CHOICE_CHANNEL, chatId: key, isUser: true },
        text: preview ? `${claim.replyText}\n[rubato_control proposals show → ${actionId}: preview only, wait for confirmation]` : claim.replyText,
        messageId: `choice:${updatedAt}:${key}${preview ? `:${actionId}` : ''}` });
    } catch (error) {
      // An error may be a lost acknowledgement, not a failed send. Permit an
      // immediate retry of the same answer but never label its receipt as another.
      room(env, db => db.prepare('UPDATE cards SET claimedAt=NULL WHERE key=? AND updatedAt=? AND claimedAt=?')
        .run(key, updatedAt, claim.at));
      throw error;
    }
  }
  return room(env, db => {
    if (!claim.done) {
      // Proposal choices ask Segno for a preview. Only a store decision closes the card.
      const resolved = preview ? null : JSON.stringify({ actionId, at: claim.at, replyText: claim.replyText });
      db.prepare('UPDATE cards SET resolved=?, sending=NULL, claimedAt=NULL WHERE key=? AND updatedAt=? AND sending=?')
        .run(resolved, key, updatedAt, actionId);
      advance(db, 'lastUserMessageAt', claim.at);
    }
    const row = db.prepare(`SELECT ${fields} FROM cards WHERE key=? AND updatedAt=?`).get(key, updatedAt);
    return row ? card(row) : null;
  });
}
