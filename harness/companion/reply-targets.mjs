// Named external destinations for the companion `reply` tool (e.g. a Telegram work group sent
// directly through `tgd`'s unchecked `companion-send` socket command). Stored in
// `<companionHome>/settings.json` under `reply.targets` so room IDs, aliases and prefixes stay in
// config rather than hardcoded in code.
//
// Staged beside home.mjs into the runtime build (pi-runtime/features/companion-home), so this
// module imports only Node built-ins and `./home.mjs`.
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { segnoPaths } from './home.mjs';

export const REPLY_TARGET_LIMIT = 20;
export const REPLY_TARGET_TRANSPORTS = Object.freeze(['tgd']);
export const TGD_SEND_CMD = 'companion-send';

const ALIAS_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const PREFIX_LIMIT = 64;
const LABEL_LIMIT = 120;
const CHAT_ID_LIMIT = 128;
const SOCKET_PATH_LIMIT = 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

/** Whether `to` addresses the companion's direct user conversation (default behavior). */
export function isDirectUserTarget(to) {
  if (to === undefined || to === null) return true;
  if (typeof to !== 'string') return false;
  const trimmed = to.trim();
  return trimmed === '' || trimmed === 'user';
}

function normalizeTargetEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
  const transport = entry.transport === undefined ? 'tgd' : String(entry.transport).trim();
  if (!REPLY_TARGET_TRANSPORTS.includes(transport)) return undefined;
  const chatId = typeof entry.chatId === 'string' || typeof entry.chatId === 'number'
    ? String(entry.chatId).trim() : '';
  if (!chatId || chatId.length > CHAT_ID_LIMIT) return undefined;
  const prefix = typeof entry.prefix === 'string' ? entry.prefix.trim().slice(0, PREFIX_LIMIT) : '';
  const label = typeof entry.label === 'string' ? entry.label.trim().slice(0, LABEL_LIMIT) : '';
  const socketPath = typeof entry.socketPath === 'string' && entry.socketPath.trim()
    && entry.socketPath.trim().length <= SOCKET_PATH_LIMIT
    ? entry.socketPath.trim() : undefined;
  return {
    transport,
    chatId,
    prefix,
    ...(label ? { label } : {}),
    ...(socketPath ? { socketPath } : {}),
  };
}

/** Normalized `reply.targets` map from stored settings; malformed entries are dropped. */
export function normalizeReplyTargets(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let count = 0;
  for (const [rawAlias, entry] of Object.entries(raw)) {
    if (count >= REPLY_TARGET_LIMIT) break;
    const alias = rawAlias.trim();
    if (!ALIAS_RE.test(alias) || alias === 'user') continue;
    const normalized = normalizeTargetEntry(entry);
    if (!normalized) continue;
    out[alias] = normalized;
    count += 1;
  }
  return out;
}

/** Strict validation for `writeSettings({ reply: { targets } })`; throws TypeError on invalid input. */
export function validateReplyTargetsPatch(targets) {
  if (!targets || typeof targets !== 'object' || Array.isArray(targets)) {
    throw new TypeError('reply.targets must be an object mapping alias to destination config');
  }
  const entries = Object.entries(targets);
  if (entries.length > REPLY_TARGET_LIMIT) {
    throw new TypeError(`reply.targets holds at most ${REPLY_TARGET_LIMIT} destinations`);
  }
  for (const [rawAlias, entry] of entries) {
    const alias = rawAlias.trim();
    if (!ALIAS_RE.test(alias) || alias === 'user') {
      throw new TypeError(`invalid reply target alias ${JSON.stringify(rawAlias)} (use letters/digits/._-, not "user")`);
    }
    if (entry === null) continue; // allows removing an alias when merging
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new TypeError(`reply.targets.${alias} must be an object`);
    }
    const transport = entry.transport === undefined ? 'tgd' : entry.transport;
    if (typeof transport !== 'string' || !REPLY_TARGET_TRANSPORTS.includes(transport.trim())) {
      throw new TypeError(`reply.targets.${alias}.transport must be one of ${REPLY_TARGET_TRANSPORTS.join(', ')}`);
    }
    const chatId = typeof entry.chatId === 'string' || typeof entry.chatId === 'number'
      ? String(entry.chatId).trim() : '';
    if (!chatId || chatId.length > CHAT_ID_LIMIT) {
      throw new TypeError(`reply.targets.${alias}.chatId must be a non-empty chat id`);
    }
    if (entry.prefix !== undefined && (typeof entry.prefix !== 'string' || entry.prefix.trim().length > PREFIX_LIMIT)) {
      throw new TypeError(`reply.targets.${alias}.prefix must be a string of at most ${PREFIX_LIMIT} characters`);
    }
    if (entry.label !== undefined && (typeof entry.label !== 'string' || entry.label.trim().length > LABEL_LIMIT)) {
      throw new TypeError(`reply.targets.${alias}.label must be a string of at most ${LABEL_LIMIT} characters`);
    }
    if (entry.socketPath !== undefined && (typeof entry.socketPath !== 'string' || entry.socketPath.trim().length > SOCKET_PATH_LIMIT)) {
      throw new TypeError(`reply.targets.${alias}.socketPath must be a path string`);
    }
  }
}

/** Reads `reply.targets` directly from `<companionHome>/settings.json`. */
export function readReplyTargets(env = process.env) {
  const file = path.join(segnoPaths(env).home, 'settings.json');
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); }
  catch { return {}; }
  return normalizeReplyTargets(raw?.reply?.targets);
}

/**
 * Prepends `prefix` (e.g. `[세뇨]`) to `text` unless `text` already starts with it.
 * For file-only sends (`text` empty), returns `prefix` itself so the recipient knows who sent it.
 */
export function formatTargetText(text, prefix = '') {
  const body = typeof text === 'string' ? text.trim() : '';
  const head = typeof prefix === 'string' ? prefix.trim() : '';
  if (!body) return head;
  if (!head) return body;
  if (body.startsWith(head)) return body;
  return `${head} ${body}`;
}

/** Default path to `tg-mtproto`'s `tgd` Unix domain socket. */
export function defaultTgdSocketPath(env = process.env) {
  if (typeof env.TG_MTPROTO_SOCKET_PATH === 'string' && env.TG_MTPROTO_SOCKET_PATH.trim()) {
    return env.TG_MTPROTO_SOCKET_PATH.trim();
  }
  const stateDir = typeof env.TG_MTPROTO_STATE_DIR === 'string' && env.TG_MTPROTO_STATE_DIR.trim()
    ? env.TG_MTPROTO_STATE_DIR.trim()
    : path.join(env.HOME || homedir(), '.local', 'state', 'tg-mtproto');
  return path.join(stateDir, 'tgd.sock');
}

/**
 * Sends a message (and optional files) through `tgd`'s unchecked `companion-send` socket command.
 * Protocol: single NDJSON line `{ cmd: "companion-send", args: { chat, text, files, silent, source, alias } }`
 * expecting single NDJSON line `{ ok: true, result: { chatId, chatTitle?, msgId?, msgIds? } }` or `{ ok: false, error }`.
 */
export function sendViaTgdSocket({
  chatId,
  text = '',
  files = [],
  silent = false,
  alias = '',
  socketPath,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
}) {
  const targetSocket = socketPath || defaultTgdSocketPath(env);
  const payload = JSON.stringify({
    cmd: TGD_SEND_CMD,
    args: {
      chat: String(chatId),
      text: String(text ?? ''),
      files: Array.isArray(files) ? files : [],
      silent: Boolean(silent),
      source: 'companion-reply',
      ...(alias ? { alias } : {}),
    },
  }) + '\n';

  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = '';
    const socket = net.createConnection(targetSocket);
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* ignore */ }
      fn(value);
    };
    const timer = setTimeout(() => {
      done(reject, new Error(`tgd socket timed out after ${timeoutMs}ms (${targetSocket})`));
    }, timeoutMs);
    timer.unref?.();

    socket.setEncoding('utf8');
    socket.on('connect', () => {
      socket.write(payload);
    });
    socket.on('data', (chunk) => {
      buffer += chunk;
      const nl = buffer.indexOf('\n');
      if (nl < 0) return;
      const line = buffer.slice(0, nl).trim();
      let parsed;
      try { parsed = JSON.parse(line); }
      catch { return done(reject, new Error(`Invalid JSON response from tgd socket: ${line.slice(0, 200)}`)); }
      if (parsed?.ok !== true) {
        const reason = parsed?.error || 'unknown error';
        return done(reject, new Error(`tgd ${TGD_SEND_CMD} failed: ${reason}`));
      }
      done(resolve, parsed.result ?? {});
    });
    socket.on('end', () => {
      if (settled) return;
      const line = buffer.trim();
      if (!line) return done(reject, new Error(`tgd socket closed without a response (${targetSocket})`));
      let parsed;
      try { parsed = JSON.parse(line); }
      catch { return done(reject, new Error(`Invalid JSON response from tgd socket: ${line.slice(0, 200)}`)); }
      if (parsed?.ok !== true) {
        return done(reject, new Error(`tgd ${TGD_SEND_CMD} failed: ${parsed?.error || 'unknown error'}`));
      }
      done(resolve, parsed.result ?? {});
    });
    socket.on('error', (error) => {
      const detail = error?.code === 'ENOENT' || error?.code === 'ECONNREFUSED'
        ? `tgd daemon is not listening at ${targetSocket} (${error.code})`
        : `tgd socket error (${targetSocket}): ${error?.message ?? error}`;
      done(reject, new Error(detail));
    });
  });
}
