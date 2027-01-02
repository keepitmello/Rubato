import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch as fsWatch, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { allocatePort, buildSpawnOptions, createLogBuffer, killProcessTree, killProcessTreeSync, waitForHealth } from './runtime-process.mjs';

const MANIFEST = 'rubato-app.json';
const STATE = '.state.json';
const ARCHIVE = '.archive';
const MODES = ['static', 'server', 'url'];
const ACTIONS = new Set(['list', 'get', 'validate', 'start', 'stop', 'restart', 'pin', 'open', 'logs', 'remove', 'set_tabs', 'set_room', 'undo_shell']);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TAB_KINDS = new Set(['chat', 'apps', 'app']);
const TAB_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const DEFAULT_CHAT_TAB = Object.freeze({ id: 'chat', kind: 'chat', label: 'Chat' });
const DEFAULT_APPS_TAB = Object.freeze({ id: 'apps', kind: 'apps', label: 'Mini apps' });
const ROOM_ITEM_KINDS = new Set(['app', 'widget', 'builtin']);
const ROOM_BUILTIN_WIDGETS = new Set(['clock', 'calendar', 'tasks', 'records']);
const ROOM_VIEWS = new Set(['chat', 'room']);
const ROOM_HISTORY_LIMIT = 10;
const ROOM_WALLPAPER_MAX_LEN = 2048;
const ROOM_CUSTOM_CSS_MAX_BYTES = 64 * 1024;
const ROOM_PORTAL_TITLE_MAX_LEN = 80;
const ROOM_PORTAL_SUBTITLE_MAX_LEN = 120;
const ROOM_PORTAL_ICON_MAX_LEN = 2048;
const ROOM_PORTAL_ICON_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const EMOJI_RE = /\p{Extended_Pictographic}/u;
const ROOM_PORTAL_CSS_MAX_BYTES = 16 * 1024;
const CHAT_THEME_COLOR_FIELDS = Object.freeze(['sentBubble', 'sentBubbleText', 'receivedBubble', 'receivedBubbleText', 'accent']);
const CHAT_THEME_COLOR_MAX_LEN = 128;
const ICON_EXT_RE = /\.(?:png|webp|jpe?g|svg|gif|avif|ico)$/i;
const DEFAULT_ICON_FILES = ['icon.png', 'icon.webp', 'icon.jpg', 'icon.svg'];
const WALLPAPER_GRADIENT_START_RE = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i;
const WALLPAPER_GRADIENT_RE = /^(?:repeating-)?(?:linear|radial|conic)-gradient\([^;{}<>\\"'`]+\)$/i;
const WALLPAPER_COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color|color-mix)\([^;{}<>\\"'`]+\)|var\(--[\w-]+(?:\s*,[^;{}<>\\"'`]+)?\)|transparent|currentcolor|[a-z]{3,24})$/i;
const UNSAFE_WALLPAPER_CSS_RE = /[;{}<>\\]|<\/\s*style|@import\b|@font-face\b|\b(?:url|image-set|cross-fade|src|element)\s*\(/i;
const FORBIDDEN_CUSTOM_CSS_RE = /\0|<\/\s*style|\\|@import\b|@font-face\b|\b(?:url|image-set|cross-fade|src|element)\s*\(/i;
const DEFAULT_ROOM_GRID_COLS = 12;
const DEFAULT_ROOM_ITEM_SIZE = 2;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const DRIVE_RE = /^[a-zA-Z]:/;
const runtimes = new Map();
const liveProcs = new Set();
let exitHooked = false;

const fail = (msg, status = 400, code) => Object.assign(new Error(msg), { status, ...(code ? { code } : {}) });
const real = (p) => { try { return realpathSync(p); } catch { return null; } };
const validSlug = (v) => typeof v === 'string' && SLUG_RE.test(v);

function hasBalancedOuterParens(value) {
  const openIdx = value.indexOf('(');
  if (openIdx < 0 || !value.endsWith(')')) return false;
  let depth = 0;
  for (let i = openIdx; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && i < value.length - 1) return false;
    }
  }
  return depth === 0;
}

export function isInsideRealDir(root, target, platform = process.platform) {
  const lib = platform === 'win32' ? path.win32 : path.posix;
  const a = lib.resolve(root), b = lib.resolve(target);
  const rel = lib.relative(platform === 'win32' ? a.toLowerCase() : a, platform === 'win32' ? b.toLowerCase() : b);
  return rel === '' || (!rel.startsWith('..') && !lib.isAbsolute(rel));
}

function staysInside(root, target) {
  const realRoot = real(root) ?? path.resolve(root);
  const rel = path.relative(path.resolve(root), path.resolve(target));
  if (!rel) return true;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let cur = path.resolve(root);
  for (const part of rel.split(path.sep)) {
    if (!part) continue;
    cur = path.join(cur, part);
    let st;
    try { st = lstatSync(cur); } catch (e) { return e?.code === 'ENOENT'; }
    if (!st.isSymbolicLink()) continue;
    const targetReal = real(cur);
    if (!targetReal || !isInsideRealDir(realRoot, targetReal)) return false;
  }
  return true;
}

export function staticFile(root, decodedRelativePath) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw fail('Static root must be absolute', 400, 'ERR_INVALID_ROOT');
  if (typeof decodedRelativePath !== 'string' || decodedRelativePath.includes('\0')) throw fail('Invalid path', 400, 'ERR_INVALID_PATH');
  const realRoot = real(root);
  if (!realRoot || !statSync(realRoot).isDirectory()) throw fail('Static root unavailable', 404, 'ENOENT');

  let raw = decodedRelativePath;
  if (DRIVE_RE.test(raw) || raw.startsWith('\\\\') || raw.startsWith('//') || raw.startsWith('\\')) throw fail('Absolute path forbidden', 403, 'EACCES');
  if (raw.startsWith('/')) {
    raw = raw.slice(1);
    if (raw.startsWith('/') || raw.startsWith('\\') || DRIVE_RE.test(raw)) throw fail('Absolute path forbidden', 403, 'EACCES');
  }
  const parts = [];
  for (const seg of raw.split(/[\\/]/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..' || DRIVE_RE.test(seg)) throw fail('Path traversal forbidden', 403, 'EACCES');
    parts.push(seg);
  }
  if (!parts.length) parts.push('index.html');
  const first = parts[0].toLowerCase();
  if ((first === MANIFEST || first === 'data') && existsSync(path.join(realRoot, MANIFEST))) {
    throw fail(`Access to private path "${parts[0]}" is forbidden`, 403, 'EACCES');
  }

  let candidate = path.resolve(realRoot, ...parts);
  if (raw.endsWith('/') || raw.endsWith('\\')) candidate = path.join(candidate, 'index.html');
  let resolved = real(candidate);
  if (!resolved) throw fail(`File not found: ${decodedRelativePath}`, 404, 'ENOENT');
  if (!isInsideRealDir(realRoot, resolved)) throw fail('Path escapes static root', 403, 'EACCES');
  if (statSync(resolved).isDirectory()) {
    resolved = real(path.join(resolved, 'index.html'));
    if (!resolved) throw fail(`File not found: ${decodedRelativePath}`, 404, 'ENOENT');
    if (!isInsideRealDir(realRoot, resolved)) throw fail('Index escapes static root', 403, 'EACCES');
  }
  // An internal link in a root-layout app must not turn its private data into an asset.
  const resolvedFirst = path.relative(realRoot, resolved).split(path.sep)[0].toLowerCase();
  if ((resolvedFirst === MANIFEST || resolvedFirst === 'data') && existsSync(path.join(realRoot, MANIFEST)))
    throw fail('Private app file', 403, 'EACCES');
  if (!statSync(resolved).isFile()) throw fail(`Not a file: ${decodedRelativePath}`, 404, 'ENOENT');
  return resolved;
}

function resolveIconCandidate(baseDir, relPath) {
  if (!relPath || typeof relPath !== 'string' || relPath.includes('\0') || CTRL_RE.test(relPath)) return null;
  if (DRIVE_RE.test(relPath) || relPath.startsWith('/') || relPath.startsWith('\\')) return null;
  const parts = [];
  for (const seg of relPath.split(/[\\/]/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..' || DRIVE_RE.test(seg)) return null;
    parts.push(seg);
  }
  if (!parts.length) return null;
  const first = parts[0].toLowerCase();
  if (first === 'data' || first === MANIFEST) return null;
  const candidate = path.resolve(baseDir, ...parts);
  if (!staysInside(baseDir, candidate)) return null;
  const resolved = real(candidate);
  if (!resolved || !isInsideRealDir(baseDir, resolved)) return null;
  const resolvedFirst = path.relative(baseDir, resolved).split(path.sep)[0].toLowerCase();
  if (resolvedFirst === 'data' || resolvedFirst === MANIFEST) return null;
  let st;
  try { st = statSync(resolved); } catch { return null; }
  if (!st.isFile() || !ICON_EXT_RE.test(resolved)) return null;
  return { file: resolved, baseDir, mtimeMs: Math.trunc(st.mtimeMs) };
}

function findAppIcon(realApp, root, manifestIcon) {
  const trimmed = typeof manifestIcon === 'string' ? manifestIcon.trim() : '';
  if (trimmed && !/^https?:\/\//i.test(trimmed) && ICON_EXT_RE.test(trimmed)) {
    const fromApp = resolveIconCandidate(realApp, trimmed);
    if (fromApp) return fromApp;
    if (root !== realApp) {
      const fromRoot = resolveIconCandidate(root, trimmed);
      if (fromRoot) return fromRoot;
    }
  }
  for (const name of DEFAULT_ICON_FILES) {
    const fromApp = resolveIconCandidate(realApp, name);
    if (fromApp) return fromApp;
  }
  if (root !== realApp) {
    for (const name of DEFAULT_ICON_FILES) {
      const fromRoot = resolveIconCandidate(root, name);
      if (fromRoot) return fromRoot;
    }
  }
  return null;
}

function loadApp(appsDir, slug) {
  const appDir = path.join(appsDir, slug);
  const meta = { id: slug, name: slug, description: '', icon: '', mode: 'static', version: '0.0.0', permissions: [] };
  const bad = (error, root = appDir) => ({ ok: false, error, meta, paths: { appDir, root, data: path.join(appDir, 'data'), icon: null } });
  if (!validSlug(slug)) return bad(`Invalid app folder slug "${slug}"`);
  const realApps = real(appsDir), realApp = real(appDir);
  if (!realApps || !realApp || !statSync(realApp).isDirectory()) {
    return bad(`App directory "${slug}" is missing or not a directory`);
  }
  const manifestPath = path.join(realApp, MANIFEST);
  const realManifest = real(manifestPath);
  if (!realManifest || !statSync(realManifest).isFile()) return bad(`Missing or invalid ${MANIFEST}`);

  let raw;
  try { raw = JSON.parse(readFileSync(realManifest, 'utf8')); } catch (e) { return bad(`Invalid ${MANIFEST}: ${e.message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad(`${MANIFEST} must be a JSON object`);

  if (typeof raw.name === 'string' && raw.name.trim()) meta.name = raw.name.trim();
  if (typeof raw.description === 'string') meta.description = raw.description.trim();
  if (typeof raw.icon === 'string') meta.icon = raw.icon.trim();
  if (MODES.includes(raw.mode)) meta.mode = raw.mode;
  if (typeof raw.version === 'string' && raw.version.trim()) meta.version = raw.version.trim();

  // Optional app/ code dir and data/ private dir (symlinks to local folders are allowed).
  let root = realApp;
  const nested = path.join(realApp, 'app');
  try {
    lstatSync(nested);
    const rn = real(nested);
    if (!rn || !statSync(rn).isDirectory()) return bad('Invalid app/ directory');
    root = rn;
  } catch (e) { if (e?.code !== 'ENOENT') return bad(`Invalid app/ directory: ${e.message}`); }

  let data = path.join(realApp, 'data');
  try {
    lstatSync(data);
    const rd = real(data);
    if (!rd || !statSync(rd).isDirectory()) return bad('Invalid data/ directory');
    data = rd;
  } catch (e) { if (e?.code !== 'ENOENT') return bad(`Invalid data/ directory: ${e.message}`); }

  const icon = findAppIcon(realApp, root, meta.icon);
  const paths = { appDir: realApp, root, data, icon };
  const err = (msg) => ({ ok: false, error: msg, meta, paths });
  if (typeof raw.id !== 'string' || raw.id.trim() !== slug) return err(`Manifest id "${raw.id ?? ''}" must match folder slug "${slug}"`);
  if (typeof raw.name !== 'string' || !raw.name.trim() || CTRL_RE.test(raw.name)) return err('Field "name" must be a non-empty string');
  if (!MODES.includes(raw.mode)) return err(`Field "mode" must be one of ${MODES.join(', ')}`);
  if (raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions) || raw.permissions.some((p) => typeof p !== 'string' || !p.trim())) {
      return err('Field "permissions" must be an array of non-empty strings');
    }
    meta.permissions = [...new Set(raw.permissions.map((p) => p.trim()))];
  }
  if (raw.source !== undefined && raw.source !== null && typeof raw.source !== 'string' && (typeof raw.source !== 'object' || Array.isArray(raw.source))) {
    return err('Field "source" must be a string or object');
  }

  const spec = { ...meta, source: raw.source };
  if (meta.mode === 'static') {
    try { staticFile(root, 'index.html'); } catch (e) { return err(`Static app requires index.html: ${e.message}`); }
  } else if (meta.mode === 'server') {
    if (typeof raw.command !== 'string' || !raw.command.trim() || CTRL_RE.test(raw.command)) return err('Server app requires a non-empty "command" string');
    const hc = raw.healthcheck ?? '/';
    if (typeof hc !== 'string' || !hc.startsWith('/') || hc.startsWith('//') || /\s/.test(hc) || CTRL_RE.test(hc)) {
      return err('Field "healthcheck" must be a path starting with a single "/"');
    }
    const idle = raw.idleSeconds ?? 300;
    if (typeof idle !== 'number' || !Number.isFinite(idle) || idle < 0) return err('Field "idleSeconds" must be a finite number >= 0');
    const startupTimeout = raw.startupTimeoutSeconds ?? 15;
    if (typeof startupTimeout !== 'number' || !Number.isFinite(startupTimeout) || startupTimeout <= 0) return err('Field "startupTimeoutSeconds" must be a finite number > 0');
    Object.assign(spec, { command: raw.command.trim(), healthcheck: hc, healthcheckExplicit: raw.healthcheck !== undefined, idleSeconds: idle, startupTimeoutSeconds: startupTimeout });
  } else {
    let parsed;
    try { parsed = new URL(String(raw.url ?? '')); } catch { return err('Field "url" must be a valid URL'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) return err('Field "url" must use http: or https:');
    spec.url = parsed.toString();
  }
  return { ok: true, meta, spec, paths };
}

function normalizeTab(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw fail(`tabs[${index}] must be an object`, 400, 'ERR_INVALID_TABS');
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !TAB_ID_RE.test(id)) {
    throw fail(`tabs[${index}].id must be a valid tab id`, 400, 'ERR_INVALID_TABS');
  }
  if (!TAB_KINDS.has(raw.kind)) {
    throw fail(`tabs[${index}].kind must be one of "chat", "apps", "app"`, 400, 'ERR_INVALID_TABS');
  }
  if (raw.kind === 'chat' && id !== 'chat') {
    throw fail('A "chat" tab must have id "chat"', 400, 'ERR_INVALID_TABS');
  }
  if (raw.kind !== 'chat' && id === 'chat') {
    throw fail('Tab id "chat" is reserved for kind "chat"', 400, 'ERR_INVALID_TABS');
  }
  const label = typeof raw.label === 'string' ? raw.label.trim() : '';
  if (!label || label.length > 64 || CTRL_RE.test(label)) {
    throw fail(`tabs[${index}].label must be a non-empty string`, 400, 'ERR_INVALID_TABS');
  }
  const tab = { id, kind: raw.kind, label };
  if (raw.kind === 'app') {
    if (!validSlug(raw.appId)) {
      throw fail(`tabs[${index}].appId must be a valid app slug`, 400, 'ERR_INVALID_TABS');
    }
    tab.appId = raw.appId;
  }
  if (raw.icon !== undefined) {
    if (typeof raw.icon !== 'string' || CTRL_RE.test(raw.icon)) {
      throw fail(`tabs[${index}].icon must be a valid string`, 400, 'ERR_INVALID_TABS');
    }
    const icon = raw.icon.trim();
    if (icon) tab.icon = icon;
  }
  return tab;
}

function normalizeTabs(rawTabs, { lenient = false } = {}) {
  if (!Array.isArray(rawTabs)) {
    if (lenient) return undefined;
    throw fail('tabs must be an array', 400, 'ERR_INVALID_TABS');
  }
  const seen = new Set();
  const tabs = [];
  for (let i = 0; i < rawTabs.length; i += 1) {
    let tab;
    try { tab = normalizeTab(rawTabs[i], i); } catch (err) {
      if (lenient) continue;
      throw err;
    }
    if (seen.has(tab.id)) continue;
    seen.add(tab.id);
    tabs.push(tab);
  }
  if (!tabs.some((t) => t.id === 'chat' && t.kind === 'chat')) {
    if (lenient) return undefined;
    throw fail('tabs must include a "chat" tab', 400, 'ERR_INVALID_TABS');
  }
  return tabs;
}

function normalizeRoomDock(rawDock, { lenient = false } = {}) {
  if (!Array.isArray(rawDock)) {
    if (lenient) return undefined;
    throw fail('dock must be an array of app slugs', 400, 'ERR_INVALID_ROOM');
  }
  const seen = new Set();
  const dock = [];
  for (let i = 0; i < rawDock.length; i += 1) {
    const slug = rawDock[i];
    if (!validSlug(slug)) {
      if (lenient) continue;
      throw fail(`dock[${i}] must be a valid app slug`, 400, 'ERR_INVALID_ROOM');
    }
    if (seen.has(slug)) continue;
    seen.add(slug);
    dock.push(slug);
  }
  return dock;
}

function normalizeRoomItem(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw fail(`items[${index}] must be an object`, 400, 'ERR_INVALID_ROOM');
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !TAB_ID_RE.test(id)) {
    throw fail(`items[${index}].id must be a valid item id`, 400, 'ERR_INVALID_ROOM');
  }
  if (!ROOM_ITEM_KINDS.has(raw.kind)) {
    throw fail(`items[${index}].kind must be "app", "widget", or "builtin"`, 400, 'ERR_INVALID_ROOM');
  }
  let appId;
  let builtin;
  if (raw.kind === 'builtin') {
    const rawBuiltin = typeof raw.builtin === 'string' ? raw.builtin.trim() : undefined;
    const rawAppId = typeof raw.appId === 'string' ? raw.appId.trim() : undefined;
    if (raw.builtin !== undefined && typeof raw.builtin !== 'string') {
      throw fail(`items[${index}].builtin must be a built-in widget id`, 400, 'ERR_INVALID_ROOM');
    }
    if (raw.appId !== undefined && typeof raw.appId !== 'string') {
      throw fail(`items[${index}].appId must be a string`, 400, 'ERR_INVALID_ROOM');
    }
    if (rawBuiltin && rawAppId && rawBuiltin !== rawAppId) {
      throw fail(`items[${index}].appId must match builtin "${rawBuiltin}"`, 400, 'ERR_INVALID_ROOM');
    }
    const resolved = rawBuiltin || rawAppId || '';
    if (!ROOM_BUILTIN_WIDGETS.has(resolved)) {
      throw fail(`items[${index}].builtin must be one of ${[...ROOM_BUILTIN_WIDGETS].join(', ')}`, 400, 'ERR_INVALID_ROOM');
    }
    builtin = resolved;
    appId = resolved;
  } else {
    if (raw.builtin !== undefined) {
      throw fail(`items[${index}].builtin is only valid for kind "builtin"`, 400, 'ERR_INVALID_ROOM');
    }
    if (!validSlug(raw.appId)) {
      throw fail(`items[${index}].appId must be a valid app slug`, 400, 'ERR_INVALID_ROOM');
    }
    appId = raw.appId;
  }
  if (!Number.isInteger(raw.x) || raw.x < 0 || !Number.isInteger(raw.y) || raw.y < 0) {
    throw fail(`items[${index}] coordinates x and y must be non-negative integers`, 400, 'ERR_INVALID_ROOM');
  }
  if (!Number.isInteger(raw.w) || raw.w < 1 || !Number.isInteger(raw.h) || raw.h < 1) {
    throw fail(`items[${index}] dimensions w and h must be positive integers`, 400, 'ERR_INVALID_ROOM');
  }
  const item = {
    id,
    kind: raw.kind,
    appId,
    ...(builtin ? { builtin } : {}),
    x: raw.x,
    y: raw.y,
    w: raw.w,
    h: raw.h,
  };
  if (raw.title !== undefined) {
    if (typeof raw.title !== 'string' || CTRL_RE.test(raw.title)) {
      throw fail(`items[${index}].title must be a valid string`, 400, 'ERR_INVALID_ROOM');
    }
    const title = raw.title.trim();
    if (title.length > 80) throw fail(`items[${index}].title is too long`, 400, 'ERR_INVALID_ROOM');
    if (title) item.title = title;
  }
  return item;
}

function normalizeRoomItems(rawItems, { lenient = false } = {}) {
  if (!Array.isArray(rawItems)) {
    if (lenient) return undefined;
    throw fail('items must be an array of room items', 400, 'ERR_INVALID_ROOM');
  }
  const seen = new Set();
  const items = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    let item;
    try { item = normalizeRoomItem(rawItems[i], i); } catch (err) {
      if (lenient) continue;
      throw err;
    }
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return items;
}

function normalizeRoomWallpaper(raw, { lenient = false } = {}) {
  if (raw === undefined || raw === null) return null;
  const reject = (msg) => {
    if (lenient) return null;
    throw fail(msg, 400, 'ERR_INVALID_ROOM');
  };
  if (typeof raw !== 'string') return reject('wallpaper must be a string or null');
  const value = raw.trim();
  if (!value) return null;
  if (value.length > ROOM_WALLPAPER_MAX_LEN || CTRL_RE.test(value)) {
    return reject('wallpaper is invalid or too long');
  }
  if (/^https:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'https:' && parsed.hostname) return parsed.toString();
    } catch {}
    return reject('wallpaper URL must be a valid https:// URL');
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    return reject('wallpaper must be a relative image path, CSS gradient/color, or https:// URL');
  }
  if (WALLPAPER_GRADIENT_START_RE.test(value)) {
    if (!WALLPAPER_GRADIENT_RE.test(value) || !hasBalancedOuterParens(value) || UNSAFE_WALLPAPER_CSS_RE.test(value)) {
      return reject('wallpaper gradient contains unsafe or invalid CSS');
    }
    return value;
  }
  if (WALLPAPER_COLOR_RE.test(value) && !ICON_EXT_RE.test(value)) {
    if (UNSAFE_WALLPAPER_CSS_RE.test(value) || (value.includes('(') && !hasBalancedOuterParens(value))) {
      return reject('wallpaper color contains unsafe or invalid CSS');
    }
    return value;
  }
  if (value.startsWith('/') || value.startsWith('\\') || DRIVE_RE.test(value) || /(^|[\\/])\.\.([\\/]|$)/.test(value)) {
    return reject('wallpaper path must be a relative image path inside companion home');
  }
  const normalized = value.replace(/^(?:\.\/)+/, '').replace(/\\/g, '/');
  if (!normalized || !ICON_EXT_RE.test(normalized)) {
    return reject('wallpaper must be an image path, CSS gradient/color, or https:// URL');
  }
  return normalized;
}

function normalizeRoomCustomCss(raw, { lenient = false } = {}) {
  if (raw === undefined || raw === null) return null;
  const reject = (msg) => {
    if (lenient) return null;
    throw fail(msg, 400, 'ERR_INVALID_ROOM');
  };
  if (typeof raw !== 'string') return reject('customCss must be a string or null');
  if (FORBIDDEN_CUSTOM_CSS_RE.test(raw)) return reject('customCss contains forbidden sequence');
  if (!raw.trim()) return null;
  if (Buffer.byteLength(raw, 'utf8') > ROOM_CUSTOM_CSS_MAX_BYTES) {
    return reject(`customCss exceeds ${ROOM_CUSTOM_CSS_MAX_BYTES} byte limit`);
  }
  return raw;
}

function normalizeRoomPortalIcon(raw, { lenient = false } = {}) {
  if (raw === undefined || raw === null) return null;
  const reject = (msg) => {
    if (lenient) return null;
    throw fail(msg, 400, 'ERR_INVALID_ROOM');
  };
  if (typeof raw !== 'string') return reject('portal.icon must be a string or null');
  const value = raw.trim();
  if (!value) return null;
  if (value.length > ROOM_PORTAL_ICON_MAX_LEN || CTRL_RE.test(value)) {
    return reject('portal.icon is invalid or too long');
  }
  if (EMOJI_RE.test(value)) {
    return reject('portal.icon must not use raw emojis; use an image/SVG path, icon key, or https:// URL');
  }
  if (/^https:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'https:' && parsed.hostname) return parsed.toString();
    } catch {}
    return reject('portal.icon URL must be a valid https:// URL');
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    return reject('portal.icon must be a relative image/SVG path, icon key, or https:// URL');
  }
  if (ROOM_PORTAL_ICON_KEY_RE.test(value) && !ICON_EXT_RE.test(value)) {
    return value.toLowerCase();
  }
  if (value.startsWith('/') || value.startsWith('\\') || DRIVE_RE.test(value) || /(^|[\\/])\.\.([\\/]|$)/.test(value)) {
    return reject('portal.icon path must be a relative image/SVG path inside companion home');
  }
  const normalized = value.replace(/^(?:\.\/)+/, '').replace(/\\/g, '/');
  if (!normalized || !ICON_EXT_RE.test(normalized)) {
    return reject('portal.icon must be a relative image/SVG path, icon key, or https:// URL');
  }
  return normalized;
}

function normalizeRoomPortal(raw, { lenient = false } = {}) {
  if (raw === undefined || raw === null) return null;
  const reject = (msg) => {
    if (lenient) return null;
    throw fail(msg, 400, 'ERR_INVALID_ROOM');
  };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return reject('portal must be an object or null');
  }
  const portal = {};
  if (raw.title !== undefined && raw.title !== null) {
    if (typeof raw.title !== 'string' || CTRL_RE.test(raw.title)) {
      return reject('portal.title must be a valid string or null');
    }
    const title = raw.title.trim();
    if (title.length > ROOM_PORTAL_TITLE_MAX_LEN) {
      return reject(`portal.title exceeds ${ROOM_PORTAL_TITLE_MAX_LEN} characters`);
    }
    if (title) portal.title = title;
  }
  if (raw.subtitle !== undefined && raw.subtitle !== null) {
    if (typeof raw.subtitle !== 'string' || CTRL_RE.test(raw.subtitle)) {
      return reject('portal.subtitle must be a valid string or null');
    }
    const subtitle = raw.subtitle.trim();
    if (subtitle.length > ROOM_PORTAL_SUBTITLE_MAX_LEN) {
      return reject(`portal.subtitle exceeds ${ROOM_PORTAL_SUBTITLE_MAX_LEN} characters`);
    }
    if (subtitle) portal.subtitle = subtitle;
  }
  if (raw.icon !== undefined && raw.icon !== null) {
    const icon = normalizeRoomPortalIcon(raw.icon, { lenient });
    if (icon) portal.icon = icon;
  }
  if (raw.background !== undefined && raw.background !== null) {
    const bg = normalizeRoomWallpaper(raw.background, { lenient });
    if (bg) portal.background = bg;
  }
  if (raw.showPreview !== undefined && raw.showPreview !== null) {
    if (typeof raw.showPreview !== 'boolean') {
      return reject('portal.showPreview must be a boolean or null');
    }
    portal.showPreview = raw.showPreview;
  }
  if (raw.customCss !== undefined && raw.customCss !== null) {
    if (typeof raw.customCss !== 'string') {
      return reject('portal.customCss must be a string or null');
    }
    if (FORBIDDEN_CUSTOM_CSS_RE.test(raw.customCss)) {
      return reject('portal.customCss contains forbidden sequence');
    }
    if (raw.customCss.trim()) {
      if (Buffer.byteLength(raw.customCss, 'utf8') > ROOM_PORTAL_CSS_MAX_BYTES) {
        return reject(`portal.customCss exceeds ${ROOM_PORTAL_CSS_MAX_BYTES} byte limit`);
      }
      portal.customCss = raw.customCss;
    }
  }
  return Object.keys(portal).length > 0 ? portal : null;
}

function normalizeSafeCssColor(raw, fieldName, { lenient = false } = {}) {
  if (raw === undefined || raw === null) return null;
  const reject = (msg) => {
    if (lenient) return null;
    throw fail(msg, 400, 'ERR_INVALID_ROOM');
  };
  if (typeof raw !== 'string') return reject(`${fieldName} must be a CSS color string or null`);
  const value = raw.trim();
  if (!value) return null;
  if (value.length > CHAT_THEME_COLOR_MAX_LEN || CTRL_RE.test(value) || UNSAFE_WALLPAPER_CSS_RE.test(value)) {
    return reject(`${fieldName} contains unsafe or invalid CSS`);
  }
  if (!WALLPAPER_COLOR_RE.test(value) || ICON_EXT_RE.test(value) || (value.includes('(') && !hasBalancedOuterParens(value))) {
    return reject(`${fieldName} must be a valid CSS color`);
  }
  return value;
}

function normalizeRoomChatTheme(raw, { lenient = false } = {}) {
  if (raw === undefined || raw === null) return null;
  const reject = (msg) => {
    if (lenient) return null;
    throw fail(msg, 400, 'ERR_INVALID_ROOM');
  };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return reject('chatTheme must be an object or null');
  }
  const chatTheme = {};
  if (raw.wallpaper !== undefined && raw.wallpaper !== null) {
    const wp = normalizeRoomWallpaper(raw.wallpaper, { lenient });
    if (wp) chatTheme.wallpaper = wp;
  }
  for (const field of CHAT_THEME_COLOR_FIELDS) {
    if (raw[field] !== undefined && raw[field] !== null) {
      const color = normalizeSafeCssColor(raw[field], `chatTheme.${field}`, { lenient });
      if (color) chatTheme[field] = color;
    }
  }
  return Object.keys(chatTheme).length > 0 ? chatTheme : null;
}

function normalizeRoomSnapshot(raw, { lenient = false } = {}) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const dock = obj.dock !== undefined && obj.dock !== null ? normalizeRoomDock(obj.dock, { lenient }) : undefined;
  const items = obj.items !== undefined && obj.items !== null ? normalizeRoomItems(obj.items, { lenient }) : undefined;
  let shellAppId = null;
  if (obj.shellAppId !== undefined && obj.shellAppId !== null) {
    if (validSlug(obj.shellAppId)) shellAppId = obj.shellAppId;
    else if (!lenient) throw fail('shellAppId must be a valid app slug or null', 400, 'ERR_INVALID_ROOM');
  }
  let defaultView = 'chat';
  if (obj.defaultView !== undefined && obj.defaultView !== null) {
    if (ROOM_VIEWS.has(obj.defaultView)) defaultView = obj.defaultView;
    else if (!lenient) throw fail('defaultView must be "chat" or "room"', 400, 'ERR_INVALID_ROOM');
  }
  const wallpaper = obj.wallpaper !== undefined && obj.wallpaper !== null
    ? normalizeRoomWallpaper(obj.wallpaper, { lenient })
    : null;
  const customCss = obj.customCss !== undefined && obj.customCss !== null
    ? normalizeRoomCustomCss(obj.customCss, { lenient })
    : null;
  const portal = obj.portal !== undefined && obj.portal !== null
    ? normalizeRoomPortal(obj.portal, { lenient })
    : null;
  const chatTheme = obj.chatTheme !== undefined && obj.chatTheme !== null
    ? normalizeRoomChatTheme(obj.chatTheme, { lenient })
    : null;
  return {
    ...(dock !== undefined ? { dock } : {}),
    ...(items !== undefined ? { items } : {}),
    shellAppId,
    defaultView,
    ...(wallpaper !== null ? { wallpaper } : {}),
    ...(customCss !== null ? { customCss } : {}),
    ...(portal !== null ? { portal } : {}),
    ...(chatTheme !== null ? { chatTheme } : {}),
  };
}

function emptyRoomState() {
  return { dock: undefined, items: undefined, shellAppId: null, defaultView: 'chat', wallpaper: null, customCss: null, portal: null, chatTheme: null, history: [] };
}

function cloneRoomSnapshot(room) {
  return {
    ...(room.dock !== undefined ? { dock: [...room.dock] } : {}),
    ...(room.items !== undefined ? { items: room.items.map((it) => ({ ...it })) } : {}),
    shellAppId: room.shellAppId ?? null,
    defaultView: room.defaultView ?? 'chat',
    ...(room.wallpaper ? { wallpaper: room.wallpaper } : {}),
    ...(room.customCss ? { customCss: room.customCss } : {}),
    ...(room.portal ? { portal: { ...room.portal } } : {}),
    ...(room.chatTheme ? { chatTheme: { ...room.chatTheme } } : {}),
  };
}

function pruneAppFromSnapshot(snap, appId) {
  return {
    ...(snap.dock !== undefined ? { dock: snap.dock.filter((id) => id !== appId) } : {}),
    ...(snap.items !== undefined ? { items: snap.items.filter((it) => it.kind === 'builtin' || it.appId !== appId) } : {}),
    shellAppId: snap.shellAppId === appId ? null : (snap.shellAppId ?? null),
    defaultView: snap.defaultView ?? 'chat',
    ...(snap.wallpaper ? { wallpaper: snap.wallpaper } : {}),
    ...(snap.customCss ? { customCss: snap.customCss } : {}),
    ...(snap.portal ? { portal: { ...snap.portal } } : {}),
    ...(snap.chatTheme ? { chatTheme: { ...snap.chatTheme } } : {}),
  };
}

function readState(home) {
  try {
    const raw = JSON.parse(readFileSync(path.join(home, 'apps', STATE), 'utf8'));
    const apps = {};
    if (raw?.apps && typeof raw.apps === 'object') {
      for (const [id, v] of Object.entries(raw.apps)) {
        if (!validSlug(id) || !v || typeof v !== 'object') continue;
        apps[id] = { pinned: v.pinned === true, lastOpenedAt: typeof v.lastOpenedAt === 'string' ? v.lastOpenedAt : null };
      }
    }
    const tabs = Array.isArray(raw?.tabs) ? normalizeTabs(raw.tabs, { lenient: true }) : undefined;
    let defaultTab;
    if (typeof raw?.defaultTab === 'string') {
      const candidate = raw.defaultTab.trim();
      if (candidate && TAB_ID_RE.test(candidate) && (!tabs || tabs.some((t) => t.id === candidate))) {
        defaultTab = candidate;
      }
    }
    let room = emptyRoomState();
    if (raw?.room && typeof raw.room === 'object' && !Array.isArray(raw.room)) {
      const snap = normalizeRoomSnapshot(raw.room, { lenient: true });
      const rawHistory = Array.isArray(raw.room.history) ? raw.room.history : [];
      const history = rawHistory
        .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
        .map((entry) => normalizeRoomSnapshot(entry, { lenient: true }))
        .slice(-ROOM_HISTORY_LIMIT);
      room = {
        dock: snap.dock,
        items: snap.items,
        shellAppId: snap.shellAppId,
        defaultView: snap.defaultView,
        wallpaper: snap.wallpaper ?? null,
        customCss: snap.customCss ?? null,
        portal: snap.portal ?? null,
        chatTheme: snap.chatTheme ?? null,
        history,
      };
    }
    return { apps, tabs, defaultTab, room };
  } catch { return { apps: {}, tabs: undefined, defaultTab: undefined, room: emptyRoomState() }; }
}

function writeState(home, state) {
  const appsDir = path.join(home, 'apps');
  const file = path.join(appsDir, STATE);
  if (!staysInside(home, file)) throw fail('State path escapes companion home', 403, 'EACCES');
  mkdirSync(appsDir, { recursive: true, mode: 0o700 });
  const r = state.room ?? emptyRoomState();
  const hasRoom = r.dock !== undefined || r.items !== undefined || r.shellAppId !== null || r.defaultView !== 'chat' || r.wallpaper !== null || r.customCss !== null || r.portal !== null || r.chatTheme !== null || (r.history && r.history.length > 0);
  const roomPayload = hasRoom
    ? {
      ...cloneRoomSnapshot(r),
      ...(r.history && r.history.length > 0 ? { history: r.history.slice(-ROOM_HISTORY_LIMIT).map(cloneRoomSnapshot) } : {}),
    }
    : undefined;
  const payload = {
    version: 1,
    apps: state.apps,
    ...(state.tabs ? { tabs: state.tabs } : {}),
    ...(state.defaultTab ? { defaultTab: state.defaultTab } : {}),
    ...(roomPayload ? { room: roomPayload } : {}),
  };
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  try { renameSync(tmp, file); } catch (e) { try { rmSync(tmp, { force: true }); } catch {} throw e; }
}

async function archiveApp(home, appsDir, slug) {
  const appDir = path.join(appsDir, slug);
  if (!staysInside(home, appsDir) || path.dirname(path.resolve(appDir)) !== path.resolve(appsDir)) throw fail('Refusing to archive path outside home', 403, 'EACCES');
  const st = lstatSync(appDir);
  if (!st.isSymbolicLink() && !st.isDirectory()) throw fail(`Cannot archive non-directory "${slug}"`, 403, 'EACCES');
  const archRoot = path.join(appsDir, ARCHIVE);
  if (!staysInside(home, archRoot)) throw fail('Archive path escapes home', 403, 'EACCES');
  mkdirSync(archRoot, { recursive: true, mode: 0o700 });
  const dest = path.join(archRoot, `${slug}-${new Date().toISOString().replace(/[-:.]/g, '')}-${randomBytes(4).toString('hex')}`);
  for (let i = 0; i < 6; i += 1) {
    try { renameSync(appDir, dest); return dest; } catch (e) {
      if (i === 5 || !['EBUSY', 'EPERM', 'EACCES'].includes(e?.code)) throw e;
      await delay(50 * (i + 1));
    }
  }
}

function ensureExitHook() {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => {
    for (const p of liveProcs) killProcessTreeSync(p.pid, { env: p.env });
    liveProcs.clear();
  });
}

function createRuntime(home, key) {
  const appsDir = path.join(home, 'apps');
  const entries = new Map();
  const state = readState(home);
  let disposed = false;
  let watcher = null, watchTarget = null, watchTimer = null;
  const subWatchers = new Map();

  const getState = (id) => Object.hasOwn(state.apps, id) ? state.apps[id] : { pinned: false, lastOpenedAt: null };
  const patchState = (id, patch) => {
    const cur = getState(id);
    const next = { pinned: patch.pinned ?? cur.pinned, lastOpenedAt: patch.lastOpenedAt !== undefined ? patch.lastOpenedAt : cur.lastOpenedAt };
    if (!next.pinned && next.lastOpenedAt === null) delete state.apps[id]; else state.apps[id] = next;
    writeState(home, state);
  };
  const resolveTabs = (appCount) => {
    const tabs = state.tabs
      ? state.tabs.map((t) => ({ ...t }))
      : (appCount > 0 ? [{ ...DEFAULT_CHAT_TAB }, { ...DEFAULT_APPS_TAB }] : [{ ...DEFAULT_CHAT_TAB }]);
    const defaultTab = state.defaultTab && tabs.some((t) => t.id === state.defaultTab)
      ? state.defaultTab
      : 'chat';
    return { tabs, defaultTab };
  };
  const listApps = (companionId = 'segno') => {
    const apps = listSlugs().map((s) => shape(loadApp(appsDir, s), entries.get(s), companionId));
    apps.sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : (Date.parse(b.lastOpenedAt || 0) - Date.parse(a.lastOpenedAt || 0)) || a.id.localeCompare(b.id)));
    return apps;
  };
  const resolveRoom = (apps) => {
    const r = state.room;
    const dock = r.dock !== undefined
      ? [...r.dock]
      : apps.slice(0, 4).map((a) => a.id);
    const perRow = Math.floor(DEFAULT_ROOM_GRID_COLS / DEFAULT_ROOM_ITEM_SIZE);
    const items = r.items !== undefined
      ? r.items.map((it) => ({ ...it }))
      : apps.map((a, i) => ({
        id: `app-${a.id}`,
        kind: 'app',
        appId: a.id,
        x: (i % perRow) * DEFAULT_ROOM_ITEM_SIZE,
        y: Math.floor(i / perRow) * DEFAULT_ROOM_ITEM_SIZE,
        w: DEFAULT_ROOM_ITEM_SIZE,
        h: DEFAULT_ROOM_ITEM_SIZE,
      }));
    return {
      dock,
      items,
      ...(r.items !== undefined ? { itemsCustomized: true } : {}),
      shellAppId: r.shellAppId ?? null,
      defaultView: r.defaultView ?? 'chat',
      ...(r.wallpaper ? { wallpaper: r.wallpaper } : {}),
      ...(r.customCss ? { customCss: r.customCss } : {}),
      ...(r.portal ? { portal: { ...r.portal } } : {}),
      ...(r.chatTheme ? { chatTheme: { ...r.chatTheme } } : {}),
      canUndo: r.history.length > 0 || r.shellAppId !== null || r.wallpaper !== null || r.customCss !== null || r.portal !== null || r.chatTheme !== null,
    };
  };
  const getEntry = (id) => {
    let e = entries.get(id);
    if (!e) {
      e = { id, logs: createLogBuffer(), proc: null, live: null, port: null, status: 'stopped', error: undefined, busy: 0, lastAt: 0, idleTimer: null, idleSeconds: 0, starting: null, abort: null, stopping: false, chain: Promise.resolve(), gen: 0 };
      entries.set(id, e);
    }
    return e;
  };
  const appExists = (id) => { try { const s = lstatSync(path.join(appsDir, id)); return s.isDirectory() || s.isSymbolicLink(); } catch { return false; } };
  const readApp = (id) => { if (!appExists(id)) throw fail(`App "${id}" not found`, 404, 'ENOENT'); return loadApp(appsDir, id); };
  const exclusive = (e, fn) => { const p = e.chain.then(fn, fn); e.chain = p.catch(() => {}); return p; };
  const clearIdle = (e) => { if (e.idleTimer) { clearTimeout(e.idleTimer); e.idleTimer = null; } };
  const scheduleIdle = (e) => {
    clearIdle(e);
    if (disposed || e.status !== 'running' || e.busy > 0 || !(e.idleSeconds > 0)) return;
    const ms = Math.max(10, Math.round(e.idleSeconds * 1_000));
    e.idleTimer = setTimeout(() => {
      e.idleTimer = null;
      if (disposed || e.status !== 'running' || e.busy > 0) return;
      if (Date.now() - e.lastAt < ms - 5) return scheduleIdle(e);
      e.logs.pushLine(`[runtime] idle for ${e.idleSeconds}s; stopping`);
      void stopEntry(e.id).catch(() => {});
    }, Math.max(10, ms - Math.max(0, Date.now() - e.lastAt)));
    e.idleTimer.unref?.();
  };
  const shape = (v, e, companionId = 'segno') => {
    const st = getState(v.meta.id);
    const source = v.spec?.source;
    const owner = typeof companionId === 'string' && companionId.trim() ? companionId.trim() : 'segno';
    const iconUrl = v.paths?.icon
      ? `/rubato/companion-apps/${encodeURIComponent(owner)}/_icon/${encodeURIComponent(v.meta.id)}?v=${v.paths.icon.mtimeMs}`
      : undefined;
    const app = {
      ...v.meta,
      ...(iconUrl ? { iconUrl } : {}),
      ...(source !== undefined && source !== null ? { source } : {}),
      pinned: st.pinned,
      lastOpenedAt: st.lastOpenedAt,
      permissions: [...v.meta.permissions],
    };
    if (!v.ok) return { ...app, status: 'error', error: v.error };
    if (v.spec.mode !== 'server') return { ...app, status: 'ready' };
    app.status = e ? e.status : 'stopped';
    if (app.status === 'error' && e?.error) app.error = e.error;
    return app;
  };
  const listSlugs = () => {
    try {
      return readdirSync(appsDir, { withFileTypes: true })
        .filter((d) => !d.name.startsWith('.') && (d.isDirectory() || d.isSymbolicLink()) && existsSync(path.join(appsDir, d.name, MANIFEST)))
        .map((d) => d.name);
    } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
  };

  function closeWatch() {
    clearTimeout(watchTimer); watchTimer = null;
    try { watcher?.close(); } catch {}
    watcher = null; watchTarget = null;
    for (const w of subWatchers.values()) try { w.close(); } catch {}
    subWatchers.clear();
  }
  function onWatch(name) {
    if (disposed) return;
    const head = name ? String(name).split(/[\\/]/)[0] : '';
    if (head === ARCHIVE || head.startsWith(STATE)) return;
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      watchTimer = null;
      if (disposed) return;
      if ((watchTarget === 'home' && existsSync(appsDir)) || (watchTarget === 'apps' && !existsSync(appsDir))) ensureWatch();
      else if (watchTarget === 'apps') syncSubWatchers();
      for (const [id, e] of entries) {
        if (!e.proc && !e.starting) continue;
        const current = appExists(id) && loadApp(appsDir, id);
        if (!current?.ok || current.spec.mode !== 'server') {
          e.logs.pushLine('[runtime] server manifest unavailable; stopping');
          void stopEntry(id).catch(() => {});
        }
      }
    }, 50);
    watchTimer.unref?.();
  }
  function syncSubWatchers() {
    const slugs = new Set(listSlugs());
    for (const [id, w] of subWatchers) if (!slugs.has(id)) { try { w.close(); } catch {} subWatchers.delete(id); }
    for (const id of slugs) {
      if (subWatchers.has(id)) continue;
      try {
        const w = fsWatch(path.join(appsDir, id), (_, file) => { if (!file || file === MANIFEST) onWatch(id); });
        w.on('error', () => { try { w.close(); } catch {} subWatchers.delete(id); }).unref?.();
        subWatchers.set(id, w);
      } catch {}
    }
  }
  function ensureWatch() {
    if (disposed) return;
    const want = existsSync(appsDir) ? 'apps' : existsSync(home) ? 'home' : null;
    if (!want) return closeWatch();
    if (watchTarget === want && watcher) return;
    closeWatch();
    try {
      if (want === 'apps') {
        // Watch just the app roots, not databases, build outputs or dependency trees.
        watcher = fsWatch(appsDir, (_ev, f) => onWatch(f));
        syncSubWatchers();
      } else {
        watcher = fsWatch(home, (_ev, f) => { if (!f || String(f) === 'apps') onWatch(f); });
      }
      watchTarget = want;
      watcher.on('error', closeWatch).unref?.();
    } catch { closeWatch(); }
  }

  async function spawnServer(e, v, ac) {
    ensureExitHook();
    mkdirSync(v.paths.data, { recursive: true, mode: 0o700 });
    const dataDir = realpathSync(v.paths.data);
    const port = await allocatePort();
    if (ac.signal.aborted) throw fail('Startup aborted', 409, 'ABORT_ERR');

    const gen = ++e.gen;
    const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', RUBATO_APP_DATA: dataDir, RUBATO_COMPANION_HOME: real(home) ?? home };
    const startIdx = e.logs.list().length;
    e.logs.pushLine(`[runtime] starting "${v.spec.command}" on http://127.0.0.1:${port}`);

    let exited = false, exitInfo = { code: null, signal: null, error: null };
    const child = spawn(v.spec.command, buildSpawnOptions({ cwd: v.paths.root, env }));
    const live = child.pid > 0 ? { pid: child.pid, env } : null;
    e.proc = child; e.port = port; e.idleSeconds = v.spec.idleSeconds; e.live = live;
    if (live) liveProcs.add(live);

    child.stdout?.on('data', (c) => e.logs.pushChunk('stdout', c));
    child.stderr?.on('data', (c) => e.logs.pushChunk('stderr', c));
    const closed = new Promise((r) => child.once('close', r));
    child.once('error', (error) => { exited = true; exitInfo.error = error; e.logs.pushLine(`[runtime] spawn error: ${error.message}`); });
    child.once('exit', (code, signal) => {
      exited = true; exitInfo = { code, signal, error: exitInfo.error };
      // Reap any detached grandchildren left behind if the server exited on its own.
      if (child.pid > 0) killProcessTreeSync(child.pid, { env });
      e.logs.flush();
      e.logs.pushLine(`[runtime] exited (code=${code}, signal=${signal})`);
      if (e.gen === gen) {
        if (live) liveProcs.delete(live);
        e.live = null; e.proc = null; e.port = null; clearIdle(e);
        if (e.status === 'running' && !e.stopping) {
          e.status = 'error';
          e.error = `Server exited unexpectedly (code=${code}, signal=${signal})`;
        }
      }
    });

    try {
      await waitForHealth({ port, healthcheck: v.spec.healthcheck, explicit: v.spec.healthcheckExplicit, timeoutMs: Math.round(v.spec.startupTimeoutSeconds * 1_000), signal: ac.signal, isExited: () => exited, getExit: () => exitInfo, getTail: () => e.logs.list(20) });
    } catch (err) {
      const exitedBeforeKill = exited;
      await killProcessTree(child, { env });
      if (exited) await Promise.race([closed, delay(150)]);
      e.logs.flush();
      if (e.gen === gen) { if (live) liveProcs.delete(live); e.live = null; e.proc = null; e.port = null; }
      if (exitedBeforeKill && !ac.signal.aborted && err.code !== 'ABORT_ERR') {
        const tail = e.logs.list().slice(startIdx).slice(-5).join(' | ');
        if (tail && !err.message.includes(tail)) throw new Error(`Server exited before healthy (code=${exitInfo.code}, signal=${exitInfo.signal}): ${tail}`);
      }
      throw err;
    }
    if (ac.signal.aborted || e.gen !== gen || exited) {
      await killProcessTree(child, { env });
      if (e.gen === gen) { if (live) liveProcs.delete(live); e.live = null; e.proc = null; e.port = null; }
      throw fail('Startup aborted', 409, 'ABORT_ERR');
    }
    e.status = 'running'; e.error = undefined; e.stopping = false; e.lastAt = Date.now();
    e.logs.pushLine(`[runtime] healthy on http://127.0.0.1:${port}`);
    scheduleIdle(e);
  }

  function startEntry(id) {
    const v = readApp(id);
    if (!v.ok) throw fail(`App "${id}" is invalid: ${v.error}`, 400, 'ERR_INVALID_MANIFEST');
    const e = getEntry(id);
    if (v.spec.mode !== 'server') return Promise.resolve({ v, e });
    if (e.status === 'running' && e.proc && e.port) {
      e.lastAt = Date.now(); e.idleSeconds = v.spec.idleSeconds; scheduleIdle(e);
      return Promise.resolve({ v, e });
    }
    if (e.starting && !e.abort?.signal.aborted) return e.starting;

    const ac = new AbortController();
    const p = exclusive(e, async () => {
      if (ac.signal.aborted) throw fail('Startup aborted', 409, 'ABORT_ERR');
      const fresh = readApp(id);
      if (!fresh.ok) throw fail(`App "${id}" is invalid: ${fresh.error}`, 400, 'ERR_INVALID_MANIFEST');
      if (fresh.spec.mode !== 'server') return { v: fresh, e };
      if (e.status === 'running' && e.proc && e.port) {
        e.lastAt = Date.now(); e.idleSeconds = fresh.spec.idleSeconds; scheduleIdle(e);
        return { v: fresh, e };
      }
      clearIdle(e); e.status = 'starting'; e.error = undefined; e.stopping = false;
      try { await spawnServer(e, fresh, ac); return { v: fresh, e }; }
      catch (err) {
        e.status = (err.code === 'ABORT_ERR' || ac.signal.aborted) ? 'stopped' : 'error';
        e.error = e.status === 'error' ? err.message : undefined;
        throw err;
      }
    }).finally(() => { if (e.starting === p) e.starting = null; if (e.abort === ac) e.abort = null; });
    e.abort = ac; e.starting = p;
    return p;
  }

  async function stopEntry(id) {
    const e = entries.get(id);
    if (!e) return;
    e.stopping = true; clearIdle(e); e.abort?.abort();
    await exclusive(e, async () => {
      clearIdle(e);
      if (e.proc) { await killProcessTree(e.proc, { env: e.live?.env ?? process.env }); e.logs.flush(); }
      if (e.live) liveProcs.delete(e.live);
      e.live = null; e.proc = null; e.port = null; e.status = 'stopped'; e.error = undefined; e.stopping = false;
    });
  }

  async function run({ action, companionId = 'segno', appId, pinned, tail, tabs, defaultTab, dock, items, shellAppId, defaultView, wallpaper, customCss, portal, chatTheme, reset } = {}) {
    if (disposed) throw fail('Runtime disposed', 500, 'ERR_DISPOSED');
    if (!ACTIONS.has(action)) throw fail(`Unknown action "${action}"`, 400, 'ERR_INVALID_ACTION');
    ensureWatch();
    if (action === 'list') {
      const apps = listApps(companionId);
      return { apps, room: resolveRoom(apps), ...resolveTabs(apps.length) };
    }
    if (action === 'set_room') {
      if (dock === undefined && items === undefined && shellAppId === undefined && defaultView === undefined && wallpaper === undefined && customCss === undefined && portal === undefined && chatTheme === undefined) {
        throw fail('set_room requires at least one of "dock", "items", "shellAppId", "defaultView", "wallpaper", "customCss", "portal", or "chatTheme"', 400, 'ERR_INVALID_ROOM');
      }
      const nextDock = dock === undefined ? state.room.dock : (dock === null ? undefined : normalizeRoomDock(dock));
      const nextItems = items === undefined ? state.room.items : (items === null ? undefined : normalizeRoomItems(items));
      let nextShellAppId = state.room.shellAppId;
      if (shellAppId !== undefined) {
        if (shellAppId === null) nextShellAppId = null;
        else if (validSlug(shellAppId)) nextShellAppId = shellAppId;
        else throw fail('shellAppId must be a valid app slug or null', 400, 'ERR_INVALID_ROOM');
      }
      let nextDefaultView = state.room.defaultView;
      if (defaultView !== undefined) {
        if (defaultView === null) nextDefaultView = 'chat';
        else if (ROOM_VIEWS.has(defaultView)) nextDefaultView = defaultView;
        else throw fail('defaultView must be "chat" or "room"', 400, 'ERR_INVALID_ROOM');
      }
      const nextWallpaper = wallpaper === undefined ? state.room.wallpaper : normalizeRoomWallpaper(wallpaper);
      const nextCustomCss = customCss === undefined ? state.room.customCss : normalizeRoomCustomCss(customCss);
      const nextPortal = portal === undefined ? state.room.portal : normalizeRoomPortal(portal);
      const nextChatTheme = chatTheme === undefined ? state.room.chatTheme : normalizeRoomChatTheme(chatTheme);
      const prevSnap = cloneRoomSnapshot(state.room);
      const nextSnap = cloneRoomSnapshot({
        dock: nextDock,
        items: nextItems,
        shellAppId: nextShellAppId,
        defaultView: nextDefaultView,
        wallpaper: nextWallpaper,
        customCss: nextCustomCss,
        portal: nextPortal,
        chatTheme: nextChatTheme,
      });
      const nextHistory = state.room.history.map(cloneRoomSnapshot);
      if (JSON.stringify(prevSnap) !== JSON.stringify(nextSnap)) {
        nextHistory.push(prevSnap);
        if (nextHistory.length > ROOM_HISTORY_LIMIT) {
          nextHistory.splice(0, nextHistory.length - ROOM_HISTORY_LIMIT);
        }
      }
      const nextRoom = {
        dock: nextDock,
        items: nextItems,
        shellAppId: nextShellAppId,
        defaultView: nextDefaultView,
        wallpaper: nextWallpaper,
        customCss: nextCustomCss,
        portal: nextPortal,
        chatTheme: nextChatTheme,
        history: nextHistory,
      };
      writeState(home, { ...state, room: nextRoom });
      state.room = nextRoom;
      return { room: resolveRoom(listApps(companionId)) };
    }
    if (action === 'undo_shell') {
      if (reset !== undefined && typeof reset !== 'boolean') {
        throw fail('undo_shell reset must be a boolean', 400, 'ERR_INVALID_ROOM');
      }
      let nextRoom = state.room;
      if (reset === true) {
        if (state.room.shellAppId !== null || state.room.wallpaper !== null || state.room.customCss !== null || state.room.portal !== null || state.room.chatTheme !== null) {
          nextRoom = { ...state.room, shellAppId: null, wallpaper: null, customCss: null, portal: null, chatTheme: null };
          writeState(home, { ...state, room: nextRoom });
          state.room = nextRoom;
        }
      } else if (state.room.history.length > 0) {
        const restored = cloneRoomSnapshot(state.room.history.at(-1));
        nextRoom = {
          dock: restored.dock,
          items: restored.items,
          shellAppId: restored.shellAppId,
          defaultView: restored.defaultView,
          wallpaper: restored.wallpaper ?? null,
          customCss: restored.customCss ?? null,
          portal: restored.portal ?? null,
          chatTheme: restored.chatTheme ?? null,
          history: state.room.history.slice(0, -1),
        };
        writeState(home, { ...state, room: nextRoom });
        state.room = nextRoom;
      } else if (state.room.shellAppId !== null || state.room.wallpaper !== null || state.room.customCss !== null || state.room.portal !== null || state.room.chatTheme !== null) {
        nextRoom = { ...state.room, shellAppId: null, wallpaper: null, customCss: null, portal: null, chatTheme: null };
        writeState(home, { ...state, room: nextRoom });
        state.room = nextRoom;
      }
      return { room: resolveRoom(listApps(companionId)) };
    }
    if (action === 'set_tabs') {
      if (tabs === undefined && defaultTab === undefined) {
        throw fail('set_tabs requires "tabs" (array or null) or "defaultTab"', 400, 'ERR_INVALID_TABS');
      }
      if (defaultTab !== undefined && defaultTab !== null && (typeof defaultTab !== 'string' || !defaultTab.trim())) {
        throw fail('defaultTab must be a non-empty tab id string or null', 400, 'ERR_INVALID_TABS');
      }
      let nextTabs = state.tabs;
      if (tabs !== undefined) {
        nextTabs = tabs === null ? undefined : normalizeTabs(tabs);
      }
      const appCount = listSlugs().length;
      const effectiveTabs = nextTabs ?? (appCount > 0 ? [DEFAULT_CHAT_TAB, DEFAULT_APPS_TAB] : [DEFAULT_CHAT_TAB]);
      let nextDefault = state.defaultTab;
      if (defaultTab === null) {
        nextDefault = undefined;
      } else if (typeof defaultTab === 'string') {
        const candidate = defaultTab.trim();
        if (!effectiveTabs.some((t) => t.id === candidate)) {
          throw fail(`defaultTab "${candidate}" does not match any configured tab id`, 400, 'ERR_INVALID_TABS');
        }
        nextDefault = candidate;
      } else if (nextDefault && !effectiveTabs.some((t) => t.id === nextDefault)) {
        nextDefault = 'chat';
      }
      writeState(home, { ...state, tabs: nextTabs, defaultTab: nextDefault });
      state.tabs = nextTabs;
      state.defaultTab = nextDefault;
      return resolveTabs(appCount);
    }
    if (!validSlug(appId)) throw fail(`Invalid app id "${appId}"`, 400, 'ERR_INVALID_APP_ID');
    if (action === 'get' || action === 'validate') {
      const v = readApp(appId);
      return { app: shape(v, entries.get(appId), companionId), ...(v.ok && { manifest: v.spec }) };
    }
    if (action === 'start') { const { v, e } = await startEntry(appId); return { app: shape(v, e, companionId) }; }
    if (action === 'stop') {
      if (!appExists(appId) && !entries.has(appId)) throw fail(`App "${appId}" not found`, 404, 'ENOENT');
      await stopEntry(appId);
      if (!appExists(appId)) {
        const st = getState(appId);
        return { app: { id: appId, name: appId, description: '', icon: '', mode: 'server', version: '0.0.0', pinned: st.pinned, lastOpenedAt: st.lastOpenedAt, permissions: [], status: 'stopped' } };
      }
      return { app: shape(readApp(appId), entries.get(appId), companionId) };
    }
    if (action === 'restart') {
      if (!appExists(appId) && !entries.has(appId)) throw fail(`App "${appId}" not found`, 404, 'ENOENT');
      await stopEntry(appId);
      const { v, e } = await startEntry(appId);
      return { app: shape(v, e, companionId) };
    }
    if (action === 'pin') {
      if (typeof pinned !== 'boolean') throw fail('pin requires boolean "pinned"', 400);
      const v = readApp(appId);
      patchState(appId, { pinned });
      return { app: shape(v, entries.get(appId), companionId) };
    }
    if (action === 'open') {
      const v = readApp(appId);
      if (!v.ok) throw fail(v.error, 400, 'ERR_INVALID_MANIFEST');
      patchState(appId, { lastOpenedAt: new Date().toISOString() });
      return { app: shape(v, entries.get(appId), companionId) };
    }
    if (action === 'logs') {
      if (!appExists(appId) && !entries.has(appId)) throw fail(`App "${appId}" not found`, 404, 'ENOENT');
      return { logs: entries.get(appId)?.logs.list(tail) ?? [] };
    }
    if (!appExists(appId)) throw fail(`App "${appId}" not found`, 404, 'ENOENT');
    await stopEntry(appId);
    await archiveApp(home, appsDir, appId);
    const e = entries.get(appId);
    if (e) { clearIdle(e); e.logs.clear(); entries.delete(appId); }
    const sw = subWatchers.get(appId); if (sw) { try { sw.close(); } catch {} subWatchers.delete(appId); }
    delete state.apps[appId];
    if (state.tabs) {
      const pruned = state.tabs.filter((t) => !(t.kind === 'app' && t.appId === appId));
      state.tabs = pruned;
      if (state.defaultTab && !pruned.some((t) => t.id === state.defaultTab)) {
        state.defaultTab = 'chat';
      }
    } else if (state.defaultTab && state.defaultTab !== 'chat' && listSlugs().length === 0) {
      state.defaultTab = 'chat';
    }
    const prunedRoom = pruneAppFromSnapshot(state.room, appId);
    state.room = {
      dock: prunedRoom.dock,
      items: prunedRoom.items,
      shellAppId: prunedRoom.shellAppId,
      defaultView: prunedRoom.defaultView,
      wallpaper: prunedRoom.wallpaper ?? null,
      customCss: prunedRoom.customCss ?? null,
      portal: prunedRoom.portal ?? null,
      chatTheme: prunedRoom.chatTheme ?? null,
      history: state.room.history.map((snap) => pruneAppFromSnapshot(snap, appId)),
    };
    writeState(home, state);
    return { removed: true };
  }

  function iconFile(appId) {
    if (disposed) throw fail('Runtime disposed', 500, 'ERR_DISPOSED');
    if (!validSlug(appId)) throw fail(`Invalid app id "${appId}"`, 400, 'ERR_INVALID_APP_ID');
    const v = readApp(appId);
    if (!v.paths?.icon?.file) throw fail(`Icon not found for "${appId}"`, 404, 'ENOENT');
    return { file: v.paths.icon.file, baseDir: v.paths.icon.baseDir };
  }

  async function target(appId) {
    if (disposed) throw fail('Runtime disposed', 500, 'ERR_DISPOSED');
    ensureWatch();
    if (!validSlug(appId)) throw fail(`Invalid app id "${appId}"`, 400, 'ERR_INVALID_APP_ID');
    const initial = readApp(appId);
    if (!initial.ok) throw fail(`App "${appId}" is invalid: ${initial.error}`, 400, 'ERR_INVALID_MANIFEST');
    const e = getEntry(appId);
    e.busy += 1; e.lastAt = Date.now(); clearIdle(e);
    let released = false;
    const release = () => { if (!released) { released = true; e.busy = Math.max(0, e.busy - 1); e.lastAt = Date.now(); scheduleIdle(e); } };
    try {
      mkdirSync(initial.paths.data, { recursive: true, mode: 0o700 });
      const data = realpathSync(initial.paths.data);
      let v = initial, url;
      if (v.spec.mode === 'server') {
        const started = await startEntry(appId);
        v = started.v;
        url = `http://127.0.0.1:${started.e.port}`;
      } else if (v.spec.mode === 'url') url = v.spec.url;
      const now = Date.now(), prev = getState(appId).lastOpenedAt;
      if (!prev || now - Date.parse(prev) >= 5_000) try { patchState(appId, { lastOpenedAt: new Date(now).toISOString() }); } catch {}
      e.lastAt = now;
      return { mode: v.spec.mode, root: v.paths.root, data, ...(url ? { url } : {}), permissions: [...v.spec.permissions], release };
    } catch (err) { release(); throw err; }
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    closeWatch();
    await Promise.allSettled([...entries.keys()].map(stopEntry));
    entries.clear();
    if (runtimes.get(key) === api) runtimes.delete(key);
  }

  const api = { run, target, iconFile, dispose };
  return api;
}

export function runtimeFor(homeAbsoluteString) {
  if (typeof homeAbsoluteString !== 'string' || !homeAbsoluteString.trim() || !path.isAbsolute(homeAbsoluteString)) {
    throw new TypeError('runtimeFor requires an absolute companion home path string');
  }
  const resolved = path.resolve(homeAbsoluteString);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  let rt = runtimes.get(key);
  if (!rt) { rt = createRuntime(resolved, key); runtimes.set(key, rt); }
  return rt;
}
