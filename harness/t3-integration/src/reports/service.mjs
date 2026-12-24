// Error reports, the server half of the app's /rubato/reports route (RubatoServiceRoute.ts). When the
// provider status banner shows an error, the app reports it by itself: the app version, the OS, the
// error text, and redacted engine, bridge, server and desktop diagnostics, once a day per error.
// "Send logs" on the banner sends the same redacted tails on demand, bypassing the once-a-day rule.
// Both go to the Rubato relay (harness/push-relay, POST /v1/reports), which keeps them in its D1
// table for 90 days; the answer's report id is what the person can read out.
//
//   POST error { source?, message }   → { sent: false } when this error went out in the last day, else { sent: true, reportId }
//   POST logs  { source?, message? }  → { reportId }
//
// Kept on this machine, under ~/.rubato/reports:
//   install-id   a random id, so reports from one install can be told apart; nothing else identifies it
//   sent.json    which errors went out when, for the once-a-day rule
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, openSync, readSync, closeSync, fstatSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBundleDir, readBundleManifest } from '../../../rubato-pi/src/runtime-paths.mjs';
import { resolveSpeedIndexAgentDir } from '../../../rubato-pi/src/speed-index-store.mjs';
import { t3StateDirOf } from '../../../pi-server/src/companion-agy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..', '..');

export const REPORTS_RELAY = 'https://rubato-push-relay.keepitmello.workers.dev';
/** One error goes out at most once in this long. */
export const RESEND_AFTER_MS = 24 * 60 * 60 * 1000;
/** How much of each log's end a report carries; the relay keeps 256 KB of logs in a 320 KB body. */
export const ENGINE_LOG_TAIL = 160 * 1024;
export const SERVER_LOG_TAIL = 16 * 1024;
export const MAX_LOGS_BYTES = 256 * 1024;
export const MAX_REPORT_BODY_BYTES = 320 * 1024;
const SEND_TIMEOUT_MS = 15_000;

export class ReportsRequestError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/** Keys and tokens a log line can carry, cut down to their first characters. */
const SECRETS = [
  /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{4})[A-Za-z0-9_-]{12,}/g,
  /\b(AIza[A-Za-z0-9_-]{4})[A-Za-z0-9_-]{20,}/g,
  /\b(gh[pousr]_[A-Za-z0-9]{4})[A-Za-z0-9]{16,}/g,
  /\b(xox[abprs]-[A-Za-z0-9]{2})[A-Za-z0-9-]{10,}/g,
  /\b(ya29\.[A-Za-z0-9_-]{4})[A-Za-z0-9._-]{16,}/g,
  /(\bBearer\s+[A-Za-z0-9._~+/-]{4})[A-Za-z0-9._~+/=-]{12,}/gi,
  /("(?:access_?token|refresh_?token|id_?token|api_?key|apiKey|token|secret|password|authorization)"\s*:\s*"[^"]{0,4})[^"]*"/gi,
];

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATH_SEP = '(?:\\\\\\\\|\\\\|\\/)';
const PATH_END = `(?=$|${PATH_SEP}|[\\s'"\`()[\\]{}<>,;:|])`;
const POSIX_PREFIX = `(^|[\\s'"\`([{<=:,;]|file:\\/\\/)`;

const HOME_PATHS = [
  // Windows user homes: C:\Users\<user>, C:\\Users\\<user>, C:/Users/<user> (case-insensitive).
  {
    pattern: new RegExp(`(?<![A-Za-z0-9])[A-Za-z]:${PATH_SEP}Users${PATH_SEP}[^\\\\/\\s'"\`()[\\]{}<>,;:*?|]+${PATH_END}`, 'gi'),
    replace: () => '~',
  },
  // POSIX user homes: /Users/<user> or /home/<user> at a path boundary (not inside an http(s) URL path).
  {
    pattern: new RegExp(`${POSIX_PREFIX}\\/(?:Users|home)\\/[^\\\\/\\s'"\`()[\\]{}<>,;:|]+${PATH_END}`, 'g'),
    replace: (_match, prefix) => `${prefix === 'file://' ? 'file:///' : prefix}~`,
  },
];

function homePattern(home) {
  if (typeof home !== 'string') return null;
  const normalized = home.replace(/[\\/]+$/, '');
  if (!normalized || /^[A-Za-z]:$/.test(normalized)) return null;
  const parts = normalized.split(/[\\/]+/).filter(Boolean).map(escapeRegExp);
  if (!parts.length) return null;
  if (/^[A-Za-z]:$/.test(parts[0])) {
    return {
      pattern: new RegExp(`(?<![A-Za-z0-9])${parts.join(PATH_SEP)}${PATH_END}`, 'gi'),
      replace: () => '~',
    };
  }
  return {
    pattern: new RegExp(`${POSIX_PREFIX}${PATH_SEP}${parts.join(PATH_SEP)}${PATH_END}`, 'g'),
    replace: (_match, prefix) => `${prefix === 'file://' ? 'file:///' : prefix}~`,
  };
}

export function redact(text, { home } = {}) {
  let value = SECRETS.reduce((current, pattern) => current.replace(pattern, (_match, kept) => `${kept}…[redacted]${kept.startsWith('"') ? '"' : ''}`), text);
  const patterns = home ? [homePattern(home), ...HOME_PATHS].filter(Boolean) : HOME_PATHS;
  for (const { pattern, replace } of patterns) value = value.replace(pattern, replace);
  return value;
}

/** Keep the last `maxBytes` UTF-8 bytes of `text`, starting at a whole line when possible. */
function trimFront(text, maxBytes) {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const buf = Buffer.from(text, 'utf8');
  let slice = buf.subarray(Math.max(0, buf.length - maxBytes));
  let start = 0;
  while (start < slice.length && (slice[start] & 0xc0) === 0x80) start += 1;
  const str = slice.subarray(start).toString('utf8');
  const nl = str.indexOf('\n');
  return nl >= 0 && nl < str.length - 1 ? str.slice(nl + 1) : str;
}

function joinWithinBytes(parts, maxBytes) {
  const joined = parts.map((part) => part.header + part.body).join('\n');
  if (Buffer.byteLength(joined, 'utf8') <= maxBytes) return joined;
  const overhead = parts.reduce((sum, part) => sum + Buffer.byteLength(part.header, 'utf8'), 0) + Math.max(0, parts.length - 1);
  if (overhead >= maxBytes) return trimFront(joined, maxBytes);
  let remaining = maxBytes - overhead;
  const sizes = parts.map((part) => Buffer.byteLength(part.body, 'utf8'));
  const order = sizes.map((size, i) => ({ size, i })).sort((a, b) => a.size - b.size);
  const caps = new Array(parts.length);
  for (let idx = 0; idx < order.length; idx += 1) {
    const share = Math.floor(remaining / (order.length - idx));
    const cap = Math.min(order[idx].size, share);
    caps[order[idx].i] = cap;
    remaining -= cap;
  }
  const fitted = parts.map((part, i) => part.header + trimFront(part.body, caps[i])).join('\n');
  return Buffer.byteLength(fitted, 'utf8') <= maxBytes ? fitted : trimFront(fitted, maxBytes);
}

/** The last `bytes` of a file, starting at a whole line; null when it cannot be read. */
export function tail(file, bytes) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    const text = buffer.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

// Trace attributes, links and event payloads can include user content. Keep
// lifecycle timing and failure reasons only; skip torn lines and polling noise.
function traceTail(file, bytes) {
  const text = tail(file, 512 * 1024);
  if (text === null) return null;
  const entries = [];
  for (const line of text.split('\n')) {
    let span;
    try { span = JSON.parse(line); } catch { continue; }
    if (typeof span?.name !== 'string') continue;
    const failure = span.exit?._tag === 'Failure' || span.status?.code === 2;
    const warnings = Array.isArray(span.events) ? span.events.filter(event =>
      /^(warn(ing)?|error|fatal)$/i.test(event?.attributes?.['effect.logLevel'])).map(event => event.name) : [];
    if (!failure && !warnings.length && !/rubato|provider|engine|catalogue|startturn|backend.*(start|stop|exit|crash)/i.test(span.name)) continue;
    const cause = span.exit?.cause ?? span.status?.message;
    entries.push([span.endTimeUnixNano, span.name, span.durationMs != null ? `${span.durationMs}ms` : null,
      span.exit?._tag ?? span.status?.code, typeof cause === 'string' ? cause : null, ...warnings]
      .filter(value => typeof value === 'string' || typeof value === 'number').join(' '));
  }
  return trimFront(entries.join('\n'), bytes);
}

function appVersion(env) {
  const bundleDir = findBundleDir({ env });
  if (bundleDir) { try { return readBundleManifest(bundleDir).version; } catch { /* no manifest */ } }
  try { return `${JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version}-dev`; } catch { return 'unknown'; }
}

export function createReportsService(options = {}) {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? homedir();
  const dir = options.dir ?? path.join(home, '.rubato', 'reports');
  const relay = (options.relay ?? env.RUBATO_REPORTS_URL ?? REPORTS_RELAY).replace(/\/+$/, '');
  const send = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const version = options.version ?? appVersion(env);
  const agentDir = options.agentDir ?? resolveSpeedIndexAgentDir(env, home) ?? path.join(home, '.rubato-pi', 'agent');
  const logDir = path.join(t3StateDirOf({ ...env, HOME: home }).state, 'logs');
  const logs = options.logs ?? [
    { name: 'engine', file: path.join(agentDir, 'logs', 'pi-server.log'), bytes: ENGINE_LOG_TAIL },
    { name: 'server', file: path.join(logDir, 'server-child.log'), bytes: SERVER_LOG_TAIL },
    { name: 'bridge', file: path.join(home, '.rubato-pi', 'logs', 't3-bridge.log'), bytes: 16 * 1024 },
    { name: 'server trace', file: path.join(logDir, 'server.trace.ndjson'), bytes: 40 * 1024, trace: true },
    { name: 'desktop trace', file: path.join(logDir, 'desktop.trace.ndjson'), bytes: 16 * 1024, trace: true },
  ];

  const sentFile = path.join(dir, 'sent.json');
  const installId = () => {
    const file = path.join(dir, 'install-id');
    try { const id = readFileSync(file, 'utf8').trim(); if (id) return id; } catch { /* first report */ }
    const id = randomUUID();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, `${id}\n`, { mode: 0o600 });
    return id;
  };
  const readSent = () => { try { return JSON.parse(readFileSync(sentFile, 'utf8')) ?? {}; } catch { return {}; } };
  const writeSent = (sent) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const fresh = Object.fromEntries(Object.entries(sent).filter(([, at]) => now() - at < RESEND_AFTER_MS));
    writeFileSync(`${sentFile}.tmp`, JSON.stringify(fresh), { mode: 0o600 });
    renameSync(`${sentFile}.tmp`, sentFile);
  };

  function collectLogs() {
    if (!logs.length) return null;
    const parts = logs.map(({ name, file, bytes, trace }) => {
      const content = trace ? traceTail(file, bytes) : tail(file, bytes);
      return {
        header: `===== ${name}: ${redact(file, { home })}\n`,
        body: content === null ? '(missing)' : redact(content, { home }),
      };
    });
    return joinWithinBytes(parts, MAX_LOGS_BYTES);
  }

  function fitBody(body) {
    let payload = {
      installId: installId(),
      appVersion: version,
      platform: env.RUBATO_REPORT_PLATFORM ?? process.platform,
      arch: process.arch,
      ...body,
    };
    let serialized = JSON.stringify(payload);
    while (typeof payload.logs === 'string' && Buffer.byteLength(serialized, 'utf8') > MAX_REPORT_BODY_BYTES) {
      const excess = Buffer.byteLength(serialized, 'utf8') - MAX_REPORT_BODY_BYTES;
      const currentBytes = Buffer.byteLength(payload.logs, 'utf8');
      const nextBytes = Math.max(0, currentBytes - Math.max(excess, Math.ceil(currentBytes / 8)));
      const trimmed = trimFront(payload.logs, nextBytes);
      if (trimmed.trim()) {
        payload = { ...payload, logs: trimmed };
      } else if (payload.kind === 'error') {
        const { logs: _dropped, ...rest } = payload;
        payload = rest;
      } else {
        break;
      }
      serialized = JSON.stringify(payload);
    }
    return serialized;
  }

  async function post(body) {
    const response = await send(`${relay}/v1/reports`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: fitBody(body), signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })
      .catch((error) => { throw new ReportsRequestError(502, 'unreachable', `Could not reach the report server: ${error.message}`); });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok || typeof answer.reportId !== 'string')
      throw new ReportsRequestError(502, 'refused', `The report server answered ${response.status}${answer.message ? `: ${answer.message}` : ''}`);
    return answer.reportId;
  }

  const text = (value, name, { optional = false } = {}) => {
    if (optional && (value === undefined || value === null || value === '')) return null;
    if (typeof value !== 'string' || !value.trim()) throw new ReportsRequestError(400, 'invalid', `${name} is required`);
    return value.trim();
  };

  return {
    async error(input) {
      const source = text(input.source, 'source', { optional: true });
      const message = redact(text(input.message, 'message'), { home });
      const key = createHash('sha256').update(`${version}\0${source ?? ''}\0${message}`).digest('hex').slice(0, 32);
      const sent = readSent();
      if (sent[key] !== undefined && now() - sent[key] < RESEND_AFTER_MS) return { sent: false };
      const attachedLogs = collectLogs();
      const reportId = await post({ kind: 'error', source, message, ...(attachedLogs ? { logs: attachedLogs } : {}) });
      writeSent({ ...sent, [key]: now() });
      return { sent: true, reportId };
    },
    async logs(input) {
      const source = text(input.source, 'source', { optional: true });
      const message = redact(text(input.message, 'message', { optional: true }) ?? 'Sent from the app', { home });
      const attachedLogs = collectLogs();
      return { reportId: await post({ kind: 'logs', source, message, logs: attachedLogs ?? '(no logs configured)' }) };
    },
  };
}

export async function handleReportsRequest(service, request) {
  if (request.method !== 'POST') return Response.json({ error: { code: 'method', message: 'Use POST.' } }, { status: 405 });
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input = {};
  try { input = (await request.json()) ?? {}; } catch { input = {}; }
  try {
    if (action !== 'error' && action !== 'logs') throw new ReportsRequestError(404, 'unknown-action', `Unknown reports action ${action}`);
    return Response.json(await service[action](input));
  } catch (error) {
    const status = error instanceof ReportsRequestError ? error.status : 500;
    const code = error instanceof ReportsRequestError ? error.code : 'failed';
    return Response.json({ error: { code, message: error instanceof Error ? error.message : String(error) } }, { status });
  }
}

let shared;
/** The instance the T3 server uses. */
export function reportsService() {
  shared ??= createReportsService();
  return shared;
}
