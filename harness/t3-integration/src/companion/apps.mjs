import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { landsInside, segnoPaths, writeFileAtomic } from '../../../companion/home.mjs';
import { runtimeFor, staticFile } from '../../../companion/apps/runtime.mjs';
import { createScheduleService } from '../schedule/service.mjs';

const prefix = '/rubato/companion-apps/';
const COMPANION_APPS_SKILL_PATH = fileURLToPath(new URL('../../../companion/skills/companion-apps/SKILL.md', import.meta.url));
const sessions = new Map();
const mediaTokens = new Map();
const mediaTokenByScope = new Map();
const sessionMs = 12 * 60 * 60_000;
const mediaRotateMs = Math.floor(sessionMs / 2);
const ROOT_ESCAPE_PREFIX = '__rubato_root__/';
const GATEWAY_COOKIES = /^(?:rubato_app|rubato_session|t3[_-](?:session|auth))$/i;
const ASSET_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'svg', 'ico']);

function getMediaToken(companionId, home) {
  const scopeKey = `${companionId}\0${home}`;
  const existing = mediaTokenByScope.get(scopeKey);
  if (existing) {
    const entry = mediaTokens.get(existing);
    if (entry && entry.expires - Date.now() > mediaRotateMs) return existing;
  }
  const token = randomBytes(24).toString('base64url');
  const entry = { companionId, home, scopeKey, expires: Date.now() + sessionMs };
  mediaTokens.set(token, entry);
  mediaTokenByScope.set(scopeKey, token);
  const expire = () => {
    if (mediaTokens.get(token) !== entry) return;
    const remaining = entry.expires - Date.now();
    if (remaining > 0) {
      setTimeout(expire, remaining).unref();
      return;
    }
    mediaTokens.delete(token);
    if (mediaTokenByScope.get(scopeKey) === token) mediaTokenByScope.delete(scopeKey);
  };
  setTimeout(expire, sessionMs).unref();
  return token;
}

export function revokeMediaTokens(companionId, home) {
  for (const [token, entry] of mediaTokens) {
    if (entry.companionId === companionId && (!home || entry.home === home)) {
      mediaTokens.delete(token);
      if (mediaTokenByScope.get(entry.scopeKey) === token) mediaTokenByScope.delete(entry.scopeKey);
    }
  }
}

function authorizeMedia(request, companionId, url) {
  const now = Date.now();
  const token = url.searchParams.get('__rubato_media');
  if (token) {
    const entry = mediaTokens.get(token);
    if (entry && entry.companionId === companionId && entry.expires > now) {
      return entry.home;
    }
  }
  const cookie = request.headers.get('cookie')?.match(/(?:^|;\s*)rubato_app=([\w-]+)/)?.[1];
  if (cookie) {
    const sess = sessions.get(cookie);
    if (sess && !sess.ticket && sess.expires > now && sess.scope.startsWith(`${prefix}${companionId}/`)) {
      return sess.home;
    }
  }
  return null;
}

function appendMediaToken(urlPath, token) {
  const sep = urlPath.includes('?') ? '&' : '?';
  return `${urlPath}${sep}__rubato_media=${encodeURIComponent(token)}`;
}

function assetWallpaperPath(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  if (/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/i.test(value)) return null;
  if (value.startsWith('/') || value.startsWith('\\') || /(^|[\\/])\.\.([\\/]|$)/.test(value)) return null;
  const normalized = value.replace(/^(?:\.\/)+/, '').replace(/\\/g, '/');
  if (!normalized || !/\.(?:png|jpe?g|webp|gif|avif|svg|ico)$/i.test(normalized)) return null;
  return normalized;
}

function decorateApp(app, companionId, home) {
  if (!app || typeof app !== 'object' || typeof app.iconUrl !== 'string' || !app.iconUrl.startsWith(prefix)) return app;
  return { ...app, iconUrl: appendMediaToken(app.iconUrl, getMediaToken(companionId, home)) };
}

function decorateRoom(room, companionId, home) {
  if (!room || typeof room !== 'object') return room;
  let next = room;
  const wallRel = assetWallpaperPath(room.wallpaper);
  if (wallRel) {
    const base = `${prefix}${encodeURIComponent(companionId)}/_asset?path=${encodeURIComponent(wallRel)}`;
    next = { ...next, wallpaperUrl: appendMediaToken(base, getMediaToken(companionId, home)) };
  }
  if (room.portal && typeof room.portal === 'object') {
    const portalBgRel = assetWallpaperPath(room.portal.background);
    const portalIconRel = assetWallpaperPath(room.portal.icon);
    if (portalBgRel || portalIconRel) {
      const token = getMediaToken(companionId, home);
      const decoratedPortal = { ...room.portal };
      if (portalBgRel) {
        const base = `${prefix}${encodeURIComponent(companionId)}/_asset?path=${encodeURIComponent(portalBgRel)}`;
        decoratedPortal.backgroundUrl = appendMediaToken(base, token);
      }
      if (portalIconRel) {
        const base = `${prefix}${encodeURIComponent(companionId)}/_asset?path=${encodeURIComponent(portalIconRel)}`;
        decoratedPortal.iconUrl = appendMediaToken(base, token);
      }
      next = { ...next, portal: decoratedPortal };
    }
  }
  const chatWallRel = assetWallpaperPath(room.chatTheme?.wallpaper);
  if (chatWallRel) {
    const base = `${prefix}${encodeURIComponent(companionId)}/_asset?path=${encodeURIComponent(chatWallRel)}`;
    next = {
      ...next,
      chatTheme: {
        ...room.chatTheme,
        wallpaperUrl: appendMediaToken(base, getMediaToken(companionId, home)),
      },
    };
  }
  return next;
}

function decoratePayload(payload, companionId, home) {
  if (!payload || typeof payload !== 'object') return payload;
  const next = { ...payload };
  if (Array.isArray(next.apps)) next.apps = next.apps.map(app => decorateApp(app, companionId, home));
  if (next.app && typeof next.app === 'object') next.app = decorateApp(next.app, companionId, home);
  if (next.room && typeof next.room === 'object') next.room = decorateRoom(next.room, companionId, home);
  return next;
}

function issue(scope, home, ticket = false) {
  const key = randomBytes(24).toString('base64url');
  const duration = ticket ? 60_000 : sessionMs;
  const entry = { scope, home, ticket, active: 0, expires: Date.now() + duration };
  sessions.set(key, entry);
  const expire = () => {
    if (!sessions.has(key)) return;
    if (entry.active > 0) {
      entry.expires = Date.now() + sessionMs;
      setTimeout(expire, sessionMs).unref();
      return;
    }
    const remaining = entry.expires - Date.now();
    if (remaining > 0) setTimeout(expire, remaining).unref();
    else sessions.delete(key);
  };
  setTimeout(expire, duration).unref();
  return key;
}

function isLocalApp(app) {
  const src = app?.source;
  return !src || src === 'local' || (typeof src === 'object' && src.type === 'local');
}

function validateRelativePath(raw, { allowEmpty = false, platform = process.platform } = {}) {
  if (raw === undefined || raw === null || raw === '') {
    if (allowEmpty) return '';
    throw new Error('Expected a relative file path');
  }
  if (typeof raw !== 'string') throw new Error('Expected a relative file path');
  if (raw.includes('\0') || /(^|[\\/])\.\.([\\/]|$)/.test(raw) || path.isAbsolute(raw) || /^[\\/]/.test(raw) || (platform === 'win32' && raw.includes(':'))) {
    throw new Error('Expected a relative file path');
  }
  return raw;
}

function writeAtomicData(file, content) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  try { renameSync(tmp, file); } catch (err) { try { rmSync(tmp, { force: true }); } catch {} throw err; }
}

async function host(env, app, { method, params = {} }, send, options = {}) {
  if (!isLocalApp(app) && !['data.read', 'data.write', 'data.list', 'data.delete'].includes(method) && !app.permissions.includes(method))
    throw new Error(`Permission not granted: ${method}`);
  const { home, memory } = segnoPaths(env);
  const id = env.RUBATO_COMPANION_ID || 'segno';
  if (method === 'message') {
    if (typeof params.text !== 'string' || !params.text.trim()) throw new Error('Missing message');
    await send(`[Companion app: ${app.id}]\n${params.text}`);
    return true;
  }
  if (method === 'apps.list') {
    return decoratePayload(await runtimeFor(home).run({ action: 'list', companionId: id }), id, home);
  }
  if (method === 'apps.url') {
    const targetId = typeof params.appId === 'string' ? params.appId.trim() : '';
    if (!targetId) throw new Error('Expected appId');
    const runtime = runtimeFor(home);
    const { app: targetApp, manifest } = await runtime.run({ action: 'get', appId: targetId, companionId: id });
    if (!manifest) throw new Error(targetApp.error || `App "${targetId}" is invalid`);
    const readyApp = manifest.mode === 'server'
      ? (await runtime.run({ action: 'start', appId: targetId, companionId: id })).app
      : targetApp;
    const scope = `${prefix}${id}/${targetId}/`;
    const ticketPath = `${scope}?__rubato_ticket=${issue(scope, home, true)}`;
    const url = options.origin ? new URL(ticketPath, options.origin).href : ticketPath;
    return { app: decorateApp(readyApp, id, home), path: ticketPath, url };
  }
  if (method === 'room.get') {
    const { room } = await runtimeFor(home).run({ action: 'list', companionId: id });
    return decorateRoom(room, id, home);
  }
  if (method === 'room.set') {
    const input = params && typeof params === 'object' ? params : {};
    const { room } = await runtimeFor(home).run({
      action: 'set_room',
      companionId: id,
      ...('dock' in input ? { dock: input.dock } : {}),
      ...('items' in input ? { items: input.items } : {}),
      ...('shellAppId' in input ? { shellAppId: input.shellAppId } : {}),
      ...('defaultView' in input ? { defaultView: input.defaultView } : {}),
      ...('wallpaper' in input ? { wallpaper: input.wallpaper } : {}),
      ...('customCss' in input ? { customCss: input.customCss } : {}),
      ...('portal' in input ? { portal: input.portal } : {}),
      ...('chatTheme' in input ? { chatTheme: input.chatTheme } : {}),
    });
    return decorateRoom(room, id, home);
  }
  if (method === 'room.undo') {
    const input = params && typeof params === 'object' ? params : {};
    const { room } = await runtimeFor(home).run({
      action: 'undo_shell',
      companionId: id,
      ...('reset' in input ? { reset: input.reset } : {}),
    });
    return decorateRoom(room, id, home);
  }
  if (method === 'tabs.list') {
    const { tabs, defaultTab } = await runtimeFor(home).run({ action: 'list' });
    return { tabs, defaultTab };
  }
  if (method === 'tabs.set') {
    const input = params && typeof params === 'object' ? params : {};
    return runtimeFor(home).run({
      action: 'set_tabs',
      ...('tabs' in input ? { tabs: input.tabs } : {}),
      ...('defaultTab' in input ? { defaultTab: input.defaultTab } : {}),
    });
  }
  if (/^schedule\.(list|create|update|toggle|delete)$/.test(method)) {
    const schedule = createScheduleService({ env });
    const sendTo = id === 'segno' ? 'companion' : `companion:${id}`;
    if (method === 'schedule.list') return (await schedule.handle('list', {})).tasks.filter(t => t.sendTo === sendTo);
    if (method === 'schedule.create') {
      const { name, prompt, schedule: when } = params;
      return schedule.handle('create', { task: { name, prompt, schedule: when, sendTo } });
    }
    const taskId = typeof params.taskId === 'string' ? params.taskId : typeof params.id === 'string' ? params.id : '';
    if (!taskId) throw new Error('Expected taskId');
    const owned = (await schedule.handle('list', {})).tasks.find(t => t.id === taskId && t.sendTo === sendTo);
    if (!owned) throw new Error(`Schedule task not found: ${taskId}`);
    if (method === 'schedule.update') {
      const patch = params.patch && typeof params.patch === 'object'
        ? { ...params.patch }
        : Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'taskId' && k !== 'id'));
      delete patch.sendTo;
      return schedule.handle('update', { taskId, patch });
    }
    if (method === 'schedule.toggle') {
      const enabled = typeof params.enabled === 'boolean' ? params.enabled : !owned.enabled;
      return schedule.handle('set-enabled', { taskId, enabled });
    }
    return schedule.handle('delete', { taskId });
  }
  if (!/^(home|data|memory)\.(read|write|list|delete)$/.test(method)) throw new Error('Unknown host method');
  const [area, operation] = method.split('.');
  const rawRoot = area === 'home' ? home : area === 'memory' ? memory : path.join(home, 'apps', app.id, 'data');
  const effectiveRoot = area === 'data' && existsSync(rawRoot) ? realpathSync(rawRoot) : rawRoot;
  const rel = validateRelativePath(params.path, { allowEmpty: operation === 'list' });
  const target = rel ? path.join(effectiveRoot, rel) : effectiveRoot;
  const checkBoundary = (candidate) => {
    if (path.resolve(candidate) === path.resolve(effectiveRoot)) return true;
    if (!landsInside(effectiveRoot, candidate)) return false;
    if (area !== 'data' && !landsInside(home, candidate)) return false;
    return true;
  };
  if (!checkBoundary(target)) throw new Error('Invalid file path');
  if (operation === 'list') {
    let entries;
    try {
      entries = await readdir(target, { withFileTypes: true });
    } catch (err) {
      if (err?.code === 'ENOENT' && !rel && area === 'data') return [];
      throw err;
    }
    const list = [];
    for (const item of entries) {
      const full = path.join(target, item.name);
      let info;
      try { info = await stat(full); } catch { continue; }
      if (!info.isFile() && !info.isDirectory()) continue;
      list.push({
        name: item.name,
        type: info.isDirectory() ? 'dir' : 'file',
        size: info.isDirectory() ? 0 : info.size,
        mtimeMs: info.mtimeMs,
      });
    }
    list.sort((a, b) => (a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.name.localeCompare(b.name)));
    return list;
  }
  if (operation === 'delete') {
    if (path.resolve(target) === path.resolve(effectiveRoot)) throw new Error('Expected a relative file path');
    await rm(target, { recursive: Boolean(params.recursive), force: false });
    return true;
  }
  if (operation === 'read') {
    if (params.encoding === 'base64') return (await readFile(target)).toString('base64');
    if (params.encoding !== undefined && params.encoding !== 'utf8' && params.encoding !== 'utf-8')
      throw new Error(`Unsupported encoding: ${params.encoding}`);
    return readFile(target, 'utf8');
  }
  if (params.encoding === 'base64') {
    const payload = typeof params.data === 'string' ? params.data : params.text;
    if (typeof payload !== 'string') throw new Error('Expected base64 data');
    const buf = Buffer.from(payload, 'base64');
    if (area === 'data') writeAtomicData(target, buf);
    else writeFileAtomic(target, buf, env);
    return true;
  }
  if (params.encoding !== undefined && params.encoding !== 'utf8' && params.encoding !== 'utf-8')
    throw new Error(`Unsupported encoding: ${params.encoding}`);
  if (typeof params.text !== 'string') throw new Error('Expected text');
  if (area === 'data') writeAtomicData(target, params.text);
  else writeFileAtomic(target, params.text, env);
  return true;
}

function localRoomContext(id, home) {
  const appsRoot = path.join(home, 'apps');
  return {
    companionId: id,
    companionHome: home,
    appsRoot,
    ...(existsSync(COMPANION_APPS_SKILL_PATH) ? { skillPath: COMPANION_APPS_SKILL_PATH } : {}),
  };
}

export async function manageApps(env, input, send, options = {}) {
  const { home } = segnoPaths(env);
  const id = env.RUBATO_COMPANION_ID || 'segno';
  const runtime = runtimeFor(home);
  const { action, appId } = input;
  if (action === 'host' || action === 'launch') {
    const { app, manifest } = await runtime.run({ action: 'get', appId, companionId: id });
    if (!manifest) throw new Error(app.error);
    if (action === 'host') return { result: await host(env, { ...app, source: manifest.source }, input, send, options) };
    const { launchApp } = await import('../../../companion/apps/launch.mjs');
    const { liveBridge } = await import('../bridge.mjs');
    const bridge = liveBridge();
    const delivery = await launchApp(env, app, async ({ companionId, sessionId, item }) => {
      if (!await bridge?.companionSession(sessionId) || bridge.companionIdOf(sessionId) !== companionId)
        throw new Error('No current companion room');
      const thread = await bridge.roomThread?.(sessionId);
      if (!thread) throw new Error('Open the companion room first');
      await bridge.appendSessionMessage(thread, item);
    });
    return { app: decorateApp(app, id, home), ...delivery };
  }
  const result = decoratePayload(await runtime.run({ ...input, companionId: id }), id, home);
  if (options.localBridge === true) {
    if (action === 'list') {
      return { ...localRoomContext(id, home), ...result };
    }
    if (action === 'get' || action === 'validate') {
      const appsRoot = path.join(home, 'apps');
      return { ...result, companionId: id, appsRoot, appDir: path.join(appsRoot, appId) };
    }
  }
  if (action === 'remove' || action === 'open') {
    const scope = `${prefix}${id}/${appId}/`;
    if (action === 'remove') {
      for (const [key, entry] of sessions) if (entry.scope === scope && entry.home === home) sessions.delete(key);
    } else {
      const ticketPath = `${scope}?__rubato_ticket=${issue(scope, home, true)}`;
      const url = options.origin ? new URL(ticketPath, options.origin).href : ticketPath;
      return { ...result, path: ticketPath, url };
    }
  }
  return result;
}

const types = {
  html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  avif: 'image/avif', woff: 'font/woff', woff2: 'font/woff2', otf: 'font/otf', ttf: 'font/ttf',
  mp4: 'video/mp4', mp3: 'audio/mpeg', webm: 'video/webm', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  pdf: 'application/pdf', csv: 'text/csv; charset=utf-8', md: 'text/markdown; charset=utf-8',
  geojson: 'application/geo+json', map: 'application/json',
  txt: 'text/plain; charset=utf-8', xml: 'application/xml', webmanifest: 'application/manifest+json',
};
const staticHeaders = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'accept-ranges': 'bytes',
};

async function serveStatic(request, target, relative) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  const file = await staticFile(target.root, decodeURIComponent(relative || 'index.html'));
  const { size } = await stat(file);
  const contentType = types[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
  const rangeHeader = request.headers.get('range');
  if (rangeHeader && /^bytes=/i.test(rangeHeader.trim())) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match || (match[1] === '' && match[2] === '') || size === 0) {
      return new Response(null, { status: 416, headers: { ...staticHeaders, 'content-range': `bytes */${size}` } });
    }
    let start, end;
    if (match[1] === '') {
      const suffix = Number(match[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) {
        return new Response(null, { status: 416, headers: { ...staticHeaders, 'content-range': `bytes */${size}` } });
      }
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || start > end) {
      return new Response(null, { status: 416, headers: { ...staticHeaders, 'content-range': `bytes */${size}` } });
    }
    const headers = {
      ...staticHeaders,
      'content-type': contentType,
      'content-length': String(end - start + 1),
      'content-range': `bytes ${start}-${end}/${size}`,
    };
    return new Response(request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file, { start, end })), { status: 206, headers });
  }
  const headers = { ...staticHeaders, 'content-length': String(size), 'content-type': contentType };
  return new Response(request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file)), { headers });
}

async function streamImageFile(request, file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!ASSET_IMAGE_EXTS.has(ext)) return new Response('Unsupported image type', { status: 403 });
  let info;
  try { info = await stat(file); } catch { return new Response('Not found', { status: 404 }); }
  if (!info.isFile()) return new Response('Not found', { status: 404 });
  const headers = {
    'content-type': types[ext] ?? 'application/octet-stream',
    'content-length': String(info.size),
    'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff',
    ...(ext === 'svg' ? { 'content-security-policy': 'sandbox' } : {}),
  };
  return new Response(request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file)), { headers });
}

async function serveCompanionAsset(request, home, rawPath) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  let rel;
  try { rel = validateRelativePath(rawPath); } catch { return new Response('Invalid asset path', { status: 400 }); }
  const segs = rel.split(/[\\/]/).filter(seg => seg && seg !== '.');
  if (!segs.length) return new Response('Invalid asset path', { status: 400 });
  if (segs.some(seg => seg === '..' || seg.startsWith('.'))) return new Response('Forbidden asset path', { status: 403 });
  const top = segs[0].toLowerCase();
  if (top === 'messenger' || top === 'capabilities') return new Response('Forbidden asset path', { status: 403 });
  if (top === 'apps' && segs[2]?.toLowerCase() === 'data') return new Response('Forbidden asset path', { status: 403 });
  const ext = path.extname(segs.at(-1)).slice(1).toLowerCase();
  if (!ASSET_IMAGE_EXTS.has(ext)) return new Response('Unsupported asset type', { status: 403 });
  const candidate = path.resolve(home, ...segs);
  if (!landsInside(home, candidate)) return new Response('Asset path escapes companion home', { status: 403 });
  let realFile;
  try { realFile = realpathSync(candidate); } catch { return new Response('Asset not found', { status: 404 }); }
  if (!landsInside(home, realFile)) return new Response('Asset path escapes companion home', { status: 403 });
  return streamImageFile(request, realFile);
}

async function serveAppIcon(request, home, appId) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  let resolved;
  try {
    resolved = runtimeFor(home).iconFile(appId);
  } catch (error) {
    const status = typeof error?.status === 'number' ? error.status : 404;
    return new Response(error instanceof Error ? error.message : 'Icon not found', { status });
  }
  if (!landsInside(resolved.baseDir, resolved.file)) {
    return new Response('Icon path escapes app directory', { status: 403 });
  }
  return streamImageFile(request, resolved.file);
}

// Strip only Rubato's own gateway credentials (rubato_app/desktop cookies, DPoP, x-rubato-*)
// and hop-by-hop headers while preserving upstream app cookies, authorization, and referer.
function forwardHeaders(request, base) {
  const headers = new Headers(request.headers);
  for (const key of [...headers.keys()]) {
    if (/^(host|connection|upgrade|content-length|transfer-encoding|accept-encoding|proxy-.*|sec-.*|x-forwarded-.*|dpop|x-rubato-.*)$/i.test(key)) headers.delete(key);
  }
  const auth = headers.get('authorization');
  if (auth && /^dpop\s+/i.test(auth)) headers.delete('authorization');
  const cookie = headers.get('cookie');
  if (cookie) {
    const kept = cookie.split(';').map(part => part.trim()).filter(part => {
      const eq = part.indexOf('=');
      const name = eq >= 0 ? part.slice(0, eq).trim() : part;
      return name && !GATEWAY_COOKIES.test(name);
    });
    if (kept.length) headers.set('cookie', kept.join('; '));
    else headers.delete('cookie');
  }
  const referer = headers.get('referer');
  if (referer && (referer.includes('__rubato_ticket=') || referer.includes('__rubato_media='))) {
    try {
      const parsed = new URL(referer);
      parsed.searchParams.delete('__rubato_ticket');
      parsed.searchParams.delete('__rubato_media');
      headers.set('referer', parsed.href);
    } catch {}
  }
  if (headers.has('origin')) headers.set('origin', base.origin);
  return headers;
}

function isFileLikePath(pathname) {
  if (pathname.endsWith('/')) return false;
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  return /\.[^./]+$/.test(last);
}

function upstreamBaseDir(base) {
  if (base.pathname.endsWith('/')) return base.pathname;
  if (isFileLikePath(base.pathname)) return base.pathname.slice(0, base.pathname.lastIndexOf('/') + 1) || '/';
  return `${base.pathname}/`;
}

async function forward(request, upstream, mount, base, baseDir, release) {
  const response = await fetch(upstream, { method: request.method, headers: forwardHeaders(request, base),
    body: request.body, duplex: 'half', redirect: 'manual', signal: request.signal });
  const headers = new Headers(response.headers);
  for (const name of ['content-length', 'content-encoding', 'transfer-encoding', 'connection',
    'x-frame-options', 'clear-site-data', 'service-worker-allowed']) headers.delete(name);
  const setCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  if (setCookies.some(value => /^\s*rubato_app=/i.test(value))) {
    headers.delete('set-cookie');
    for (const value of setCookies) {
      if (!/^\s*rubato_app=/i.test(value)) headers.append('set-cookie', value);
    }
  }
  const location = headers.get('location');
  if (location) {
    const next = new URL(location, upstream);
    if (next.origin === base.origin) {
      if (next.pathname === base.pathname) {
        headers.set('location', mount + next.search + next.hash);
      } else if (next.pathname.startsWith(baseDir)) {
        headers.set('location', mount + next.pathname.slice(baseDir.length) + next.search + next.hash);
      } else {
        headers.set('location', `${mount}${ROOT_ESCAPE_PREFIX}${next.pathname.replace(/^\/+/, '')}${next.search}${next.hash}`);
      }
    } else {
      headers.set('location', next.href);
    }
  }
  let body = null;
  if (response.body) {
    const stream = Readable.fromWeb(response.body);
    stream.once('close', release);
    body = Readable.toWeb(stream);
  } else release();
  return new Response(body, { headers, status: response.status });
}

// The one-use ticket comes from the authenticated management route. Both a scoped cookie
// and a path token keep app traffic working across desktop iframes and mobile WebViews.
export async function serveApp(request, env = process.env) {
  const url = new URL(request.url);
  if (url.pathname === `${prefix}_sdk.js`) return new Response(await readFile(new URL('./app-sdk.js', import.meta.url)),
    { headers: { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' } });
  if (url.pathname === `${prefix}_kit.css`) return new Response(await readFile(new URL('./app-kit.css', import.meta.url)),
    { headers: { 'content-type': 'text/css; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-cache' } });
  const assetMatch = /^\/rubato\/companion-apps\/([\w-]+)\/_asset$/.exec(url.pathname);
  if (assetMatch) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const home = authorizeMedia(request, assetMatch[1], url);
    if (!home) return new Response('Unauthorized', { status: 401, headers: { 'cache-control': 'private, no-store' } });
    return serveCompanionAsset(request, home, url.searchParams.get('path'));
  }
  const iconMatch = /^\/rubato\/companion-apps\/([\w-]+)\/_icon\/([\w-]+)$/.exec(url.pathname);
  if (iconMatch) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const home = authorizeMedia(request, iconMatch[1], url);
    if (!home) return new Response('Unauthorized', { status: 401, headers: { 'cache-control': 'private, no-store' } });
    return serveAppIcon(request, home, iconMatch[2]);
  }
  const match = /^\/rubato\/companion-apps\/([\w-]+)\/([\w-]+)\/(?:~([\w-]+)\/)?(.*)$/.exec(url.pathname);
  if (!match) return new Response(null, { status: 404 });
  const [, id, appId, token, relative] = match;
  const scope = `${prefix}${id}/${appId}/`;
  const ticket = url.searchParams.get('__rubato_ticket');
  const cookie = request.headers.get('cookie')?.match(/(?:^|;\s*)rubato_app=([\w-]+)/)?.[1];
  const key = ticket ?? token ?? cookie;
  const entry = sessions.get(key);
  if (!entry || entry.scope !== scope || entry.expires <= Date.now() || entry.ticket !== (ticket !== null))
    return new Response('Reopen this app from the room.', { status: 401 });
  if (ticket) {
    sessions.delete(key);
    const session = issue(scope, entry.home);
    return new Response(null, { status: 303, headers: { 'referrer-policy': 'no-referrer',
      'cache-control': 'private, no-store', location: `${scope}~${session}/`,
      'set-cookie': `rubato_app=${session}; HttpOnly; SameSite=Strict; Path=${scope}; Max-Age=${Math.floor(sessionMs / 1000)}` } });
  }
  entry.expires = Date.now() + sessionMs;
  if (request.method === 'OPTIONS' && request.headers.has('access-control-request-method')) {
    const reqOrigin = request.headers.get('origin');
    return new Response(null, { status: 204, headers: {
      'cache-control': 'private, no-store',
      'access-control-allow-origin': reqOrigin || '*',
      ...(reqOrigin ? { vary: 'Origin' } : {}),
      ...(reqOrigin && reqOrigin !== 'null' ? { 'access-control-allow-credentials': 'true' } : {}),
      'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': request.headers.get('access-control-request-headers') ?? '*' } });
  }
  let target;
  let finish = () => {};
  try {
    target = await runtimeFor(entry.home).target(appId);
    if (target.mode === 'static') {
      const response = await serveStatic(request, target, relative);
      target.release();
      return response;
    }
    entry.active += 1;
    let done = false;
    finish = () => {
      if (done) return;
      done = true;
      entry.active = Math.max(0, entry.active - 1);
      entry.expires = Date.now() + sessionMs;
      target.release();
    };
    const base = new URL(target.url);
    const baseDir = upstreamBaseDir(base);
    const upstream = new URL(base);
    // Preserve exact URL entry points (including file-like endpoints and queries) without appending '/'.
    if (relative.startsWith(ROOT_ESCAPE_PREFIX)) {
      upstream.pathname = '/' + relative.slice(ROOT_ESCAPE_PREFIX.length);
    } else if (relative) {
      upstream.pathname = baseDir + relative;
    }
    if (relative || url.search) upstream.search = url.search;
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      upstream.protocol = upstream.protocol === 'https:' ? 'wss:' : 'ws:';
      return { socket: upstream.href, headers: Object.fromEntries(forwardHeaders(request, base)), release: finish };
    }
    return await forward(request, upstream, token ? `${scope}~${token}/` : scope, base, baseDir, finish);
  } catch (error) {
    if (target) {
      if (target.mode === 'static') target.release();
      else finish();
    }
    const status = typeof error?.status === 'number' && error.status >= 400 && error.status < 600
      ? error.status
      : target?.mode === 'static' ? 404 : 502;
    const message = error instanceof Error ? error.message : String(error || 'Companion app proxy error');
    return new Response(message, {
      status,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store' },
    });
  }
}
