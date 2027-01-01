import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { landsInside, segnoPaths, writeFileAtomic } from '../../../companion/home.mjs';
import { runtimeFor, staticFile } from '../../../companion/apps/runtime.mjs';
import { createScheduleService } from '../schedule/service.mjs';

const prefix = '/rubato/companion-apps/';
const sessions = new Map();
const sessionMs = 15 * 60_000;
function issue(scope, home, ticket = false) {
  const key = randomBytes(24).toString('base64url');
  const duration = ticket ? 60_000 : sessionMs;
  const entry = { scope, home, ticket, expires: Date.now() + duration };
  sessions.set(key, entry);
  const expire = () => {
    if (!sessions.has(key)) return;
    const remaining = entry.expires - Date.now();
    if (remaining > 0) setTimeout(expire, remaining).unref();
    else sessions.delete(key);
  };
  setTimeout(expire, duration).unref();
  return key;
}

async function host(env, app, { method, params = {} }, send) {
  if (!['data.read', 'data.write'].includes(method) && !app.permissions.includes(method))
    throw new Error(`Permission not granted: ${method}`);
  const { home, memory } = segnoPaths(env);
  const id = env.RUBATO_COMPANION_ID || 'segno';
  if (method === 'message') {
    if (typeof params.text !== 'string' || !params.text.trim()) throw new Error('Missing message');
    await send(`[Companion app: ${app.id}]\n${params.text}`);
    return true;
  }
  if (method === 'schedule.list' || method === 'schedule.create') {
    const schedule = createScheduleService({ env });
    const sendTo = id === 'segno' ? 'companion' : `companion:${id}`;
    if (method === 'schedule.list') return (await schedule.handle('list', {})).tasks.filter(t => t.sendTo === sendTo);
    const { name, prompt, schedule: when } = params;
    return schedule.handle('create', { task: { name, prompt, schedule: when, sendTo } });
  }
  if (!/^(home|data|memory)\.(read|write)$/.test(method)) throw new Error('Unknown host method');
  const [area, operation] = method.split('.');
  const root = area === 'home' ? home : area === 'memory' ? memory : path.join(home, 'apps', app.id, 'data');
  if (!params.path || typeof params.path !== 'string' || /(^|[\\/])\.\.([\\/]|$)|[:\0]/.test(params.path) || path.isAbsolute(params.path))
    throw new Error('Expected a relative file path');
  const file = path.join(root, params.path);
  if (!landsInside(home, file) || !landsInside(root, file)) throw new Error('Invalid file path');
  if (operation === 'read') return readFile(file, 'utf8');
  if (typeof params.text !== 'string') throw new Error('Expected text');
  writeFileAtomic(file, params.text, env);
  return true;
}

export async function manageApps(env, input, send) {
  const { home } = segnoPaths(env);
  const runtime = runtimeFor(home);
  const { action, appId } = input;
  if (action === 'host' || action === 'launch') {
    const { app, manifest } = await runtime.run({ action: 'get', appId });
    if (!manifest) throw new Error(app.error);
    if (action === 'host') return { result: await host(env, app, input, send) };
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
    return { app, ...delivery };
  }
  const result = await runtime.run(input);
  const scope = `${prefix}${env.RUBATO_COMPANION_ID || 'segno'}/${appId}/`;
  if (action === 'remove') {
    for (const [key, entry] of sessions) if (entry.scope === scope && entry.home === home) sessions.delete(key);
  }
  if (action === 'open') return { ...result, url: `${scope}?__rubato_ticket=${issue(scope, home, true)}` };
  return result;
}

const types = {
  html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', wasm: 'application/wasm', svg: 'image/svg+xml', png: 'image/png',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', mp4: 'video/mp4', mp3: 'audio/mpeg', webm: 'video/webm',
  txt: 'text/plain; charset=utf-8', xml: 'application/xml', webmanifest: 'application/manifest+json',
};
const isolated = {
  'referrer-policy': 'no-referrer', 'cache-control': 'private, no-store',
  'content-security-policy': 'sandbox allow-scripts allow-forms allow-modals allow-downloads',
  'access-control-allow-origin': 'null', 'x-content-type-options': 'nosniff',
};

async function serveStatic(request, target, relative) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  const file = await staticFile(target.root, decodeURIComponent(relative || 'index.html'));
  const { size } = await stat(file);
  const headers = { ...isolated, 'content-length': String(size),
    'content-type': types[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream' };
  return new Response(request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file)), { headers });
}

// Keep app traffic independent of the environment's auth. In particular, never send the
// desktop cookie, paired-device credentials, origin or capability-bearing referrer upstream.
function forwardHeaders(request, base) {
  const headers = new Headers(request.headers);
  for (const key of [...headers.keys()]) {
    if (/^(authorization|cookie|host|referer|connection|upgrade|content-length|transfer-encoding|accept-encoding|proxy-.*|sec-.*|x-forwarded-.*|dpop|x-rubato-.*)$/i.test(key)) headers.delete(key);
  }
  if (headers.has('origin')) headers.set('origin', base.origin);
  return headers;
}

async function forward(request, upstream, mount, base, release) {
  const response = await fetch(upstream, { method: request.method, headers: forwardHeaders(request, base),
    body: request.body, duplex: 'half', redirect: 'manual', signal: request.signal });
  const headers = new Headers(response.headers);
  for (const name of ['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'set-cookie',
    'x-frame-options', 'clear-site-data', 'service-worker-allowed', 'refresh', 'access-control-allow-credentials']) headers.delete(name);
  for (const [name, value] of Object.entries(isolated)) headers.set(name, value);
  const location = headers.get('location');
  if (location) {
    const next = new URL(location, upstream);
    if (next.origin !== base.origin || !next.pathname.startsWith(base.pathname)) throw new Error('Redirect outside app');
    headers.set('location', mount + next.pathname.slice(base.pathname.length) + next.search + next.hash);
  }
  let body = null;
  if (response.body) {
    const stream = Readable.fromWeb(response.body);
    stream.once('close', release);
    body = Readable.toWeb(stream);
  } else release();
  return new Response(body, { headers, status: response.status });
}

// The one-use ticket comes from the authenticated management route. A scoped path token
// also works inside an opaque sandbox where cross-site cookies and storage are disabled.
export async function serveApp(request) {
  const url = new URL(request.url);
  if (url.pathname === `${prefix}_sdk.js`) return new Response(await readFile(new URL('./app-sdk.js', import.meta.url)),
    { headers: { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' } });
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
    return new Response(null, { status: 303, headers: { ...isolated, location: `${scope}~${session}/`,
      'set-cookie': `rubato_app=${session}; HttpOnly; SameSite=Strict; Path=${scope}; Max-Age=${sessionMs / 1000}` } });
  }
  entry.expires = Date.now() + sessionMs;
  if (request.method === 'OPTIONS' && request.headers.has('access-control-request-method'))
    return new Response(null, { status: 204, headers: { ...isolated,
      'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': request.headers.get('access-control-request-headers') ?? '*' } });
  const target = await runtimeFor(entry.home).target(appId);
  try {
    if (target.mode === 'static') {
      const response = await serveStatic(request, target, relative);
      target.release();
      return response;
    }
    const base = new URL(target.url);
    const upstream = new URL(base);
    // Preserve exact URL entry points (including file-like endpoints and queries).
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    if (relative) upstream.pathname = base.pathname + relative;
    if (relative || url.search) upstream.search = url.search;
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      upstream.protocol = upstream.protocol === 'https:' ? 'wss:' : 'ws:';
      return { socket: upstream.href, headers: Object.fromEntries(forwardHeaders(request, base)), release: target.release };
    }
    return await forward(request, upstream, token ? `${scope}~${token}/` : scope, base, target.release);
  } catch {
    target.release();
    return new Response(null, { status: target.mode === 'static' ? 404 : 502 });
  }
}
