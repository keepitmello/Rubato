import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isInsideRealDir, runtimeFor, staticFile } from '../apps/runtime.mjs';
import {
  buildSpawnOptions,
  createLogBuffer,
  killProcessTree,
  windowsTaskkillCandidates,
} from '../apps/runtime-process.mjs';

function makeHome(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rubato-apps-runtime-'));
  const home = path.join(dir, 'companion');
  mkdirSync(home, { recursive: true });
  t.after(async () => {
    const rt = runtimeFor(home);
    await rt.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, home, appsDir: path.join(home, 'apps') };
}

function writeApp(appsDir, slug, manifest, files = {}) {
  const appDir = path.join(appsDir, slug);
  mkdirSync(appDir, { recursive: true });
  if (manifest !== null) {
    writeFileSync(
      path.join(appDir, 'rubato-app.json'),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2),
    );
  }
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(appDir, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return appDir;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function waitFor(fn, { timeoutMs = 5_000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await delay(intervalMs);
  }
  throw lastErr ?? new Error(`Condition not met within ${timeoutMs}ms`);
}

test('runtimeFor validates path and caches singleton per normalized home', async (t) => {
  assert.throws(() => runtimeFor(''), TypeError);
  assert.throws(() => runtimeFor('relative/path'), TypeError);
  assert.throws(() => runtimeFor(null), TypeError);

  const { home } = makeHome(t);
  const a = runtimeFor(home);
  const b = runtimeFor(`${home}${path.sep}.`);
  assert.equal(a, b);
  await a.dispose();
  const c = runtimeFor(home);
  assert.notEqual(a, c);
});

test('staticFile resolves safe files, rejects traversal/symlinks/private root files', (t) => {
  const base = mkdtempSync(path.join(tmpdir(), 'rubato-static-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const outside = path.join(base, 'outside');
  const root = path.join(base, 'site');
  mkdirSync(path.join(root, 'assets'), { recursive: true });
  mkdirSync(path.join(root, 'sub'), { recursive: true });
  mkdirSync(outside, { recursive: true });

  writeFileSync(path.join(root, 'index.html'), '<h1>Home</h1>');
  writeFileSync(path.join(root, 'assets', 'app.js'), 'console.log(1);');
  writeFileSync(path.join(root, 'sub', 'index.html'), '<h1>Sub</h1>');
  writeFileSync(path.join(root, 'sub', 'real.txt'), 'ok');
  writeFileSync(path.join(outside, 'secret.txt'), 'nope');
  mkdirSync(path.join(root, 'empty-dir'), { recursive: true });
  mkdirSync(path.join(root, 'data'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'chart.json'), '{}');

  symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape-file.txt'));
  symlinkSync(outside, path.join(root, 'escape-dir'));
  symlinkSync(path.join(outside, 'missing.txt'), path.join(root, 'dangling.txt'));
  symlinkSync(path.join(root, 'sub', 'real.txt'), path.join(root, 'internal-link.txt'));

  const realRoot = realpathSync(root);
  assert.equal(staticFile(root, ''), path.join(realRoot, 'index.html'));
  assert.equal(staticFile(root, '/'), path.join(realRoot, 'index.html'));
  assert.equal(staticFile(root, 'index.html'), path.join(realRoot, 'index.html'));
  assert.equal(staticFile(root, '/index.html'), path.join(realRoot, 'index.html'));
  assert.equal(staticFile(root, './assets/app.js'), path.join(realRoot, 'assets', 'app.js'));
  assert.equal(staticFile(root, 'sub/'), path.join(realRoot, 'sub', 'index.html'));
  assert.equal(staticFile(root, 'sub'), path.join(realRoot, 'sub', 'index.html'));
  assert.equal(staticFile(root, 'internal-link.txt'), path.join(realRoot, 'sub', 'real.txt'));
  // Plain folder without rubato-app.json allows data/.
  assert.equal(staticFile(root, 'data/chart.json'), path.join(realRoot, 'data', 'chart.json'));

  const badCases = [
    '../outside/secret.txt',
    'sub/../../outside/secret.txt',
    '..\\outside\\secret.txt',
    '/../outside/secret.txt',
    '//etc/passwd',
    '\\\\server\\share\\file',
    'C:\\Windows\\win.ini',
    'C:/Windows/win.ini',
    'index.html\0.png',
    'escape-file.txt',
    'escape-dir/secret.txt',
    'dangling.txt',
    'empty-dir',
    'does-not-exist.html',
  ];
  for (const rel of badCases) {
    assert.throws(() => staticFile(root, rel), `expected throw for ${JSON.stringify(rel)}`);
  }
  assert.throws(() => staticFile('relative-root', 'index.html'));
  assert.throws(() => staticFile(root, null));

  // Once rubato-app.json exists at root, private root files are blocked.
  writeFileSync(path.join(root, 'rubato-app.json'), '{}');
  assert.throws(() => staticFile(root, 'rubato-app.json'), (err) => err.status === 403);
  assert.throws(() => staticFile(root, 'data/chart.json'), (err) => err.status === 403);
  symlinkSync(path.join(root, 'data', 'chart.json'), path.join(root, 'alias.json'));
  assert.throws(() => staticFile(root, 'alias.json'), (err) => err.status === 403);
  assert.throws(() => staticFile(root, 'data'), (err) => err.status === 403);
  assert.equal(staticFile(root, 'assets/app.js'), path.join(realRoot, 'assets', 'app.js'));
});

test('discovery, validation, app shape, and manifest repair work cleanly', async (t) => {
  const { home, appsDir, dir } = makeHome(t);
  const rt = runtimeFor(home);

  // Missing apps/ dir returns empty list.
  assert.deepEqual(await rt.run({ action: 'list' }), {
    apps: [],
    room: {
      dock: [],
      items: [],
      shellAppId: null,
      defaultView: 'chat',
      canUndo: false,
    },
    tabs: [{ id: 'chat', kind: 'chat', label: 'Chat' }],
    defaultTab: 'chat',
  });

  // Wait for fs.watch transition when apps/ is created later.
  writeApp(appsDir, 'map-app', {
    id: 'map-app',
    name: 'Food Map',
    description: 'Saved places',
    icon: 'map-pin',
    mode: 'static',
    version: '1.2.3',
    permissions: ['companion.read', 'companion.read', 'clipboard'],
    source: 'local',
  }, {
    'app/index.html': '<!doctype html><html><body>map</body></html>',
    'data/private.json': '{"secret":true}',
  });

  writeApp(appsDir, 'root-static', {
    id: 'root-static',
    name: 'Root Static',
    mode: 'static',
  }, {
    'index.html': '<h1>Root</h1>',
  });

  writeApp(appsDir, 'ext-docs', {
    id: 'ext-docs',
    name: 'Docs Link',
    mode: 'url',
    url: 'https://example.com/docs',
    permissions: ['notify'],
  });

  // Ignored folders: hidden and missing manifest.
  mkdirSync(path.join(appsDir, '.hidden'), { recursive: true });
  writeFileSync(path.join(appsDir, '.hidden', 'rubato-app.json'), '{"id":".hidden"}');
  mkdirSync(path.join(appsDir, 'staging-only'), { recursive: true });

  // Invalid manifests.
  writeApp(appsDir, 'bad-mismatch', { id: 'other-id', name: 'Mismatch', mode: 'static' }, { 'index.html': 'ok' });
  writeApp(appsDir, 'bad-url', { id: 'bad-url', name: 'Bad URL', mode: 'url', url: 'javascript:alert(1)' });
  writeApp(appsDir, 'bad-static', { id: 'bad-static', name: 'No Index', mode: 'static' });
  writeApp(appsDir, 'bad-server', { id: 'bad-server', name: 'Bad Cmd', mode: 'server', command: '' });
  writeApp(appsDir, 'bad-health', { id: 'bad-health', name: 'Bad Health', mode: 'server', command: 'node -v', healthcheck: 'no-slash' });
  writeApp(appsDir, 'bad-idle', { id: 'bad-idle', name: 'Bad Idle', mode: 'server', command: 'node -v', idleSeconds: -5 });
  writeApp(appsDir, 'bad-startup', { id: 'bad-startup', name: 'Bad Startup', mode: 'server', command: 'node -v', startupTimeoutSeconds: 0 });
  writeApp(appsDir, 'bad-json', '{not valid json');

  // Valid symlinks for apps/<slug>, app/, and data/ are allowed; dangling symlinks remain errors.
  const outsideDir = path.join(dir, 'outside-code');
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(path.join(outsideDir, 'index.html'), '<h1>linked code</h1>');
  const outsideData = path.join(dir, 'outside-data');
  mkdirSync(outsideData, { recursive: true });
  writeFileSync(path.join(outsideData, 'records.json'), '{"ok":true}');
  const linkedAppDir = writeApp(appsDir, 'linked-parts', { id: 'linked-parts', name: 'Linked Parts', mode: 'static' });
  symlinkSync(outsideDir, path.join(linkedAppDir, 'app'));
  symlinkSync(outsideData, path.join(linkedAppDir, 'data'));

  const externalApp = path.join(dir, 'external-app');
  mkdirSync(externalApp, { recursive: true });
  writeFileSync(path.join(externalApp, 'rubato-app.json'), JSON.stringify({ id: 'linked-slug', name: 'Linked Slug', mode: 'static' }));
  writeFileSync(path.join(externalApp, 'index.html'), '<h1>linked slug</h1>');
  symlinkSync(externalApp, path.join(appsDir, 'linked-slug'));

  const danglingAppDir = writeApp(appsDir, 'bad-symlink', { id: 'bad-symlink', name: 'Dangling', mode: 'static' });
  symlinkSync(path.join(dir, 'does-not-exist'), path.join(danglingAppDir, 'app'));

  const { apps } = await rt.run({ action: 'list' });
  const byId = new Map(apps.map((a) => [a.id, a]));

  assert.equal(byId.has('.hidden'), false);
  assert.equal(byId.has('staging-only'), false);

  assert.deepEqual(byId.get('map-app'), {
    id: 'map-app',
    name: 'Food Map',
    description: 'Saved places',
    icon: 'map-pin',
    mode: 'static',
    version: '1.2.3',
    source: 'local',
    pinned: false,
    lastOpenedAt: null,
    permissions: ['companion.read', 'clipboard'],
    status: 'ready',
  });
  assert.equal('error' in byId.get('map-app'), false);
  assert.equal(byId.get('root-static').status, 'ready');
  assert.equal(byId.get('ext-docs').status, 'ready');
  assert.equal(byId.get('linked-parts').status, 'ready');
  assert.equal(byId.get('linked-slug').status, 'ready');

  for (const id of ['bad-mismatch', 'bad-url', 'bad-static', 'bad-server', 'bad-health', 'bad-idle', 'bad-startup', 'bad-json', 'bad-symlink']) {
    const app = byId.get(id);
    assert.ok(app, `expected ${id} in list`);
    assert.equal(app.status, 'error', `${id} should be error`);
    assert.equal(typeof app.error, 'string');
    assert.ok(app.error.length > 0);
  }

  // validate does not throw on invalid manifest, and repair flips status immediately.
  const validatedBad = await rt.run({ action: 'validate', appId: 'bad-static' });
  assert.equal(validatedBad.app.status, 'error');
  await assert.rejects(() => rt.run({ action: 'start', appId: 'bad-static' }));

  writeFileSync(path.join(appsDir, 'bad-static', 'index.html'), '<h1>Fixed</h1>');
  const validatedGood = await rt.run({ action: 'validate', appId: 'bad-static' });
  assert.equal(validatedGood.app.status, 'ready');
  assert.equal('error' in validatedGood.app, false);

  // target() checks exact shape for static (with app/) and root static and url.
  const mapTarget = await rt.target('map-app');
  assert.equal(mapTarget.mode, 'static');
  assert.equal(mapTarget.root, path.join(realpathSync(path.join(appsDir, 'map-app')), 'app'));
  assert.equal(mapTarget.data, path.join(realpathSync(path.join(appsDir, 'map-app')), 'data'));
  assert.equal('url' in mapTarget, false);
  assert.deepEqual(mapTarget.permissions, ['companion.read', 'clipboard']);
  assert.equal(typeof mapTarget.release, 'function');
  mapTarget.release();
  mapTarget.release(); // idempotent

  const urlTarget = await rt.target('ext-docs');
  assert.equal(urlTarget.mode, 'url');
  assert.equal(urlTarget.url, 'https://example.com/docs');
  urlTarget.release();

  const linkedTarget = await rt.target('linked-parts');
  assert.equal(linkedTarget.root, realpathSync(outsideDir));
  assert.equal(linkedTarget.data, realpathSync(outsideData));
  linkedTarget.release();

  // Removing a symlinked app archives the symlink safely without deleting the external target.
  assert.deepEqual(await rt.run({ action: 'remove', appId: 'linked-slug' }), { removed: true });
  assert.equal(existsSync(path.join(externalApp, 'index.html')), true);

  // Invalid slug / missing app errors.
  await assert.rejects(() => rt.run({ action: 'get', appId: '../escape' }), (err) => err.status === 400);
  await assert.rejects(() => rt.run({ action: 'get', appId: 'missing-app' }), (err) => err.status === 404);
});

test('pin and recents persist across runtime instances and drive sort order', async (t) => {
  const { home, appsDir } = makeHome(t);
  writeApp(appsDir, 'alpha', { id: 'alpha', name: 'Alpha', mode: 'static' }, { 'index.html': 'a' });
  writeApp(appsDir, 'beta', { id: 'beta', name: 'Beta', mode: 'static' }, { 'index.html': 'b' });
  writeApp(appsDir, 'gamma', { id: 'gamma', name: 'Gamma', mode: 'static' }, { 'index.html': 'c' });

  const rt1 = runtimeFor(home);
  await assert.rejects(() => rt1.run({ action: 'pin', appId: 'alpha', pinned: 'yes' }), (err) => err.status === 400);

  await rt1.run({ action: 'open', appId: 'alpha' });
  await delay(20);
  await rt1.run({ action: 'open', appId: 'beta' });
  await rt1.run({ action: 'pin', appId: 'gamma', pinned: true });
  await rt1.dispose();

  const rt2 = runtimeFor(home);
  const { apps } = await rt2.run({ action: 'list' });
  assert.deepEqual(apps.map((a) => a.id), ['gamma', 'beta', 'alpha']);
  assert.equal(apps[0].pinned, true);
  assert.ok(apps[1].lastOpenedAt);
  assert.ok(apps[2].lastOpenedAt);
});

test('server lifecycle: env, cwd, healthcheck, logs, concurrency, busy hold, idle sleep, restart, grandchild cleanup, remove archive', async (t) => {
  const { home, appsDir } = makeHome(t);

  const serverScript = `
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const dataDir = process.env.RUBATO_APP_DATA;
const countFile = path.join(dataDir, 'spawns.log');
fs.appendFileSync(countFile, String(process.pid) + '\\n');

// Spawn a grandchild process to verify full process-tree cleanup on stop.
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
fs.writeFileSync(path.join(dataDir, 'grandchild.pid'), String(grandchild.pid));

let ready = false;
setTimeout(() => { ready = true; }, 180);

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(ready ? 200 : 503);
    res.end(ready ? 'ok' : 'warming');
    return;
  }
  if (req.url === '/crash') {
    console.error('boom-before-exit');
    res.writeHead(200);
    res.end('bye');
    setTimeout(() => process.exit(42), 20);
    return;
  }
  console.log('hit ' + req.url);
  console.error('warn ' + req.url);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    pid: process.pid,
    cwd: process.cwd(),
    host: process.env.HOST,
    port: process.env.PORT,
    dataDir,
    companionHome: process.env.RUBATO_COMPANION_HOME,
    tag: process.env.TEST_TAG || 'v1',
  }));
});

server.listen(Number(process.env.PORT), process.env.HOST, () => {
  console.log('listening on ' + process.env.HOST + ':' + process.env.PORT);
});
process.on('SIGTERM', () => {
  try { grandchild.kill('SIGTERM'); } catch {}
  server.close(() => process.exit(0));
});
`;

  writeApp(appsDir, 'srv-app', {
    id: 'srv-app',
    name: 'Test Server',
    mode: 'server',
    command: `node server.js`,
    healthcheck: '/health',
    idleSeconds: 0.4,
    permissions: ['companion.message'],
  }, {
    'app/server.js': serverScript,
  });

  const rt = runtimeFor(home);
  const initial = await rt.run({ action: 'get', appId: 'srv-app' });
  assert.equal(initial.app.status, 'stopped');

  // Concurrent target() calls coalesce to a single spawn and hold busy refcount.
  const targets = await Promise.all([
    rt.target('srv-app'),
    rt.target('srv-app'),
    rt.target('srv-app'),
  ]);
  const url = targets[0].url;
  assert.ok(url && url.startsWith('http://127.0.0.1:'));
  assert.equal(targets[1].url, url);
  assert.equal(targets[2].url, url);

  const expectedRoot = realpathSync(path.join(appsDir, 'srv-app', 'app'));
  const expectedData = realpathSync(path.join(appsDir, 'srv-app', 'data'));
  assert.equal(targets[0].root, expectedRoot);
  assert.equal(targets[0].data, expectedData);

  const info = await (await fetch(`${url}/info`)).json();
  assert.equal(info.cwd, expectedRoot);
  assert.equal(info.host, '127.0.0.1');
  assert.equal(info.dataDir, expectedData);
  assert.equal(info.companionHome, realpathSync(home));
  assert.equal(info.tag, 'v1');

  const spawns = readFileSync(path.join(expectedData, 'spawns.log'), 'utf8').trim().split('\n');
  assert.equal(spawns.length, 1, 'concurrent starts must spawn only once');
  const firstPid = Number(spawns[0]);
  const grandchildPid = Number(readFileSync(path.join(expectedData, 'grandchild.pid'), 'utf8'));

  // Logs captured stdout and stderr.
  await waitFor(async () => {
    const { logs } = await rt.run({ action: 'logs', appId: 'srv-app' });
    return logs.some((l) => l.includes('hit /info')) && logs.some((l) => l.includes('[stderr] warn /info'));
  });

  // Busy hold prevents idle auto-sleep (idleSeconds=0.4).
  await delay(650);
  assert.equal((await rt.run({ action: 'get', appId: 'srv-app' })).app.status, 'running');

  // Releasing 2 of 3 holds still keeps it busy.
  targets[0].release();
  targets[1].release();
  targets[1].release(); // duplicate release must not drop count below 1
  await delay(650);
  assert.equal((await rt.run({ action: 'get', appId: 'srv-app' })).app.status, 'running');

  // Releasing final hold allows idle auto-sleep.
  targets[2].release();
  await waitFor(async () => (await rt.run({ action: 'get', appId: 'srv-app' })).app.status === 'stopped', { timeoutMs: 4_000 });
  assert.equal(pidAlive(firstPid), false);
  assert.equal(pidAlive(grandchildPid), false);

  // Restart reloads updated manifest command.
  const manifestPath = path.join(appsDir, 'srv-app', 'rubato-app.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.command = 'TEST_TAG=v2 node server.js';
  manifest.idleSeconds = 0; // disable auto-sleep
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const restarted = await rt.run({ action: 'restart', appId: 'srv-app' });
  assert.equal(restarted.app.status, 'running');
  const t2 = await rt.target('srv-app');
  const info2 = await (await fetch(`${t2.url}/info`)).json();
  assert.equal(info2.tag, 'v2');
  const secondPid = info2.pid;
  const secondGrandchildPid = Number(readFileSync(path.join(expectedData, 'grandchild.pid'), 'utf8'));
  assert.notEqual(secondPid, firstPid);
  t2.release();

  // Unexpected crash sets status to error and keeps logs.
  await fetch(`${t2.url}/crash`);
  await waitFor(async () => (await rt.run({ action: 'get', appId: 'srv-app' })).app.status === 'error');
  const { logs: crashLogs } = await rt.run({ action: 'logs', appId: 'srv-app' });
  assert.ok(crashLogs.some((l) => l.includes('boom-before-exit')));
  assert.equal(pidAlive(secondPid), false);
  await waitFor(() => !pidAlive(secondGrandchildPid), { timeoutMs: 2_000 });

  // Remove stops server and archives safely preserving app/ and data/.
  await rt.run({ action: 'start', appId: 'srv-app' });
  const t3 = await rt.target('srv-app');
  const thirdInfo = await (await fetch(`${t3.url}/info`)).json();
  t3.release();
  await rt.run({ action: 'pin', appId: 'srv-app', pinned: true });

  const removed = await rt.run({ action: 'remove', appId: 'srv-app' });
  assert.deepEqual(removed, { removed: true });
  assert.equal(pidAlive(thirdInfo.pid), false);
  assert.equal(existsSync(path.join(appsDir, 'srv-app')), false);
  assert.deepEqual(await rt.run({ action: 'list' }), {
    apps: [],
    room: {
      dock: [],
      items: [],
      shellAppId: null,
      defaultView: 'chat',
      canUndo: false,
    },
    tabs: [{ id: 'chat', kind: 'chat', label: 'Chat' }],
    defaultTab: 'chat',
  });

  const archiveEntries = readdirSync(path.join(appsDir, '.archive'));
  assert.equal(archiveEntries.length, 1);
  const archived = path.join(appsDir, '.archive', archiveEntries[0]);
  assert.equal(existsSync(path.join(archived, 'app', 'server.js')), true);
  assert.equal(existsSync(path.join(archived, 'data', 'spawns.log')), true);

  const stateJson = JSON.parse(readFileSync(path.join(appsDir, '.state.json'), 'utf8'));
  assert.equal('srv-app' in stateJson.apps, false);
});

test('server early exit captures stderr and stop aborts slow startup promptly', async (t) => {
  const { home, appsDir } = makeHome(t);
  writeApp(appsDir, 'crash-boot', {
    id: 'crash-boot',
    name: 'Crash Boot',
    mode: 'server',
    command: `node -e "console.error('fatal-config-error'); process.exit(7)"`,
  });
  writeApp(appsDir, 'slow-boot', {
    id: 'slow-boot',
    name: 'Slow Boot',
    mode: 'server',
    command: `node -e "setInterval(() => {}, 10000)"`,
  });

  const rt = runtimeFor(home);
  await assert.rejects(() => rt.run({ action: 'start', appId: 'crash-boot' }), /fatal-config-error/);
  const failed = await rt.run({ action: 'get', appId: 'crash-boot' });
  assert.equal(failed.app.status, 'error');
  assert.match(failed.app.error, /fatal-config-error/);
  const { logs } = await rt.run({ action: 'logs', appId: 'crash-boot' });
  assert.ok(logs.some((l) => l.includes('[stderr] fatal-config-error')));

  const startPromise = rt.run({ action: 'start', appId: 'slow-boot' });
  await delay(120);
  const stopResult = await rt.run({ action: 'stop', appId: 'slow-boot' });
  assert.equal(stopResult.app.status, 'stopped');
  await assert.rejects(() => startPromise, (err) => err.code === 'ABORT_ERR');

  // Custom startupTimeoutSeconds controls healthcheck timeout.
  writeApp(appsDir, 'short-timeout', {
    id: 'short-timeout',
    name: 'Short Timeout',
    mode: 'server',
    command: `node -e "setInterval(() => {}, 10000)"`,
    startupTimeoutSeconds: 0.25,
  });
  await assert.rejects(() => rt.run({ action: 'start', appId: 'short-timeout' }), /timed out/);
});

test('log buffer bounds lines, chars, and flushes partial chunks cleanly', () => {
  const buf = createLogBuffer({ maxLines: 5, maxChars: 40, maxLine: 12 });
  buf.pushChunk('stdout', Buffer.from('hello '));
  buf.pushChunk('stdout', Buffer.from('world\nsecond'));
  buf.pushChunk('stderr', Buffer.from('oops\n'));
  buf.flush();
  assert.deepEqual(buf.list(), ['hello world', '[stderr] oop…', 'second']);
  assert.deepEqual(buf.list(2), ['[stderr] oop…', 'second']);
  assert.deepEqual(buf.list(0), []);

  for (let i = 0; i < 10; i += 1) buf.pushLine(`line-${i}`);
  assert.ok(buf.list().length <= 5);
  buf.clear();
  assert.deepEqual(buf.list(), []);
});

test('Windows path, spawn options, and taskkill tree termination helpers', async () => {
  assert.equal(isInsideRealDir('C:\\Users\\Me\\apps\\demo', 'c:\\users\\me\\apps\\demo\\index.html', 'win32'), true);
  assert.equal(isInsideRealDir('C:\\Users\\Me\\apps\\demo', 'c:\\users\\me\\apps\\other\\index.html', 'win32'), false);

  const winOpts = buildSpawnOptions({ cwd: 'C:\\app', env: { PORT: '1' }, platform: 'win32' });
  assert.equal(winOpts.shell, true);
  assert.equal(winOpts.detached, false);
  assert.equal(winOpts.windowsHide, true);

  const posixOpts = buildSpawnOptions({ cwd: '/app', env: { PORT: '1' }, platform: 'linux' });
  assert.equal(posixOpts.shell, true);
  assert.equal(posixOpts.detached, true);

  const candidates = windowsTaskkillCandidates({ SystemRoot: 'C:\\Windows', WINDIR: 'D:\\Win' });
  assert.deepEqual(candidates, [
    'C:\\Windows\\System32\\taskkill.exe',
    'D:\\Win\\System32\\taskkill.exe',
    'taskkill.exe',
  ]);

  const fakeChild = new EventEmitter();
  fakeChild.pid = 4321;
  fakeChild.exitCode = null;
  fakeChild.signalCode = null;
  fakeChild.kill = () => { throw new Error('should not fallback when taskkill succeeds'); };

  const calls = [];
  await killProcessTree(fakeChild, {
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    graceMs: 100,
    runSync: (cmd, args) => {
      calls.push([cmd, args]);
      fakeChild.exitCode = 1;
      fakeChild.emit('exit', 1, null);
      return { status: 0 };
    },
  });
  assert.deepEqual(calls, [['C:\\Windows\\System32\\taskkill.exe', ['/F', '/T', '/PID', '4321']]]);
});

test('dynamic tabs: automatic defaults, set_tabs validation/dedup/persistence, reset, and pruning on remove', async (t) => {
  const { home, appsDir } = makeHome(t);
  const rt1 = runtimeFor(home);

  // Empty home defaults to [chat] only with defaultTab "chat".
  assert.deepEqual(await rt1.run({ action: 'list' }), {
    apps: [],
    room: {
      dock: [],
      items: [],
      shellAppId: null,
      defaultView: 'chat',
      canUndo: false,
    },
    tabs: [{ id: 'chat', kind: 'chat', label: 'Chat' }],
    defaultTab: 'chat',
  });

  // Adding an app automatically surfaces the "Mini apps" shelf tab.
  writeApp(appsDir, 'home-os', { id: 'home-os', name: 'Home OS', mode: 'static' }, { 'index.html': '<h1>Home</h1>' });
  writeApp(appsDir, 'places', { id: 'places', name: 'Places', mode: 'static' }, { 'index.html': '<h1>Places</h1>' });
  const auto = await rt1.run({ action: 'list' });
  assert.deepEqual(auto.tabs, [
    { id: 'chat', kind: 'chat', label: 'Chat' },
    { id: 'apps', kind: 'apps', label: 'Mini apps' },
  ]);
  assert.equal(auto.defaultTab, 'chat');

  // Invalid set_tabs payloads are rejected without mutating state.
  await assert.rejects(() => rt1.run({ action: 'set_tabs' }), (err) => err.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_tabs', tabs: [{ id: 'apps', kind: 'apps', label: 'Apps' }] }), /chat/);
  await assert.rejects(() => rt1.run({ action: 'set_tabs', tabs: [{ id: 'main', kind: 'chat', label: 'Chat' }] }), /id "chat"/);
  await assert.rejects(() => rt1.run({ action: 'set_tabs', tabs: [{ id: 'chat', kind: 'apps', label: 'Chat' }] }), /reserved/);
  await assert.rejects(() => rt1.run({ action: 'set_tabs', tabs: [
    { id: 'chat', kind: 'chat', label: 'Chat' },
    { id: 'bad-tab', kind: 'app', label: 'Bad', appId: '../escape' },
  ] }), /appId/);
  await assert.rejects(() => rt1.run({ action: 'set_tabs', tabs: [
    { id: 'chat', kind: 'chat', label: 'Chat' },
  ], defaultTab: 'missing' }), /does not match/);

  // Custom tabs deduplicate IDs, preserve order/icons, and persist in apps/.state.json.
  const saved = await rt1.run({
    action: 'set_tabs',
    tabs: [
      { id: 'home-os', kind: 'app', label: 'Home', appId: 'home-os', icon: 'home' },
      { id: 'chat', kind: 'chat', label: 'Talk', icon: '💬' },
      { id: 'places', kind: 'app', label: 'Places', appId: 'places', icon: '📍' },
      { id: 'places', kind: 'app', label: 'Duplicate Places', appId: 'places' },
    ],
    defaultTab: 'home-os',
  });
  assert.deepEqual(saved, {
    tabs: [
      { id: 'home-os', kind: 'app', label: 'Home', appId: 'home-os', icon: 'home' },
      { id: 'chat', kind: 'chat', label: 'Talk', icon: '💬' },
      { id: 'places', kind: 'app', label: 'Places', appId: 'places', icon: '📍' },
    ],
    defaultTab: 'home-os',
  });

  const stateOnDisk = JSON.parse(readFileSync(path.join(appsDir, '.state.json'), 'utf8'));
  assert.deepEqual(stateOnDisk.tabs, saved.tabs);
  assert.equal(stateOnDisk.defaultTab, 'home-os');

  // Persists across runtime restart.
  await rt1.dispose();
  const rt2 = runtimeFor(home);
  const reloaded = await rt2.run({ action: 'list' });
  assert.deepEqual(reloaded.tabs, saved.tabs);
  assert.equal(reloaded.defaultTab, 'home-os');

  // Updating defaultTab alone preserves existing custom tabs.
  const updatedDefault = await rt2.run({ action: 'set_tabs', defaultTab: 'places' });
  assert.deepEqual(updatedDefault.tabs, saved.tabs);
  assert.equal(updatedDefault.defaultTab, 'places');

  // Removing an app prunes its tab and resets defaultTab to "chat" when it pointed there.
  await rt2.run({ action: 'remove', appId: 'places' });
  const afterRemove = await rt2.run({ action: 'list' });
  assert.deepEqual(afterRemove.tabs, [
    { id: 'home-os', kind: 'app', label: 'Home', appId: 'home-os', icon: 'home' },
    { id: 'chat', kind: 'chat', label: 'Talk', icon: '💬' },
  ]);
  assert.equal(afterRemove.defaultTab, 'chat');

  // Resetting tabs with null restores automatic defaults.
  const reset = await rt2.run({ action: 'set_tabs', tabs: null });
  assert.deepEqual(reset, {
    tabs: [
      { id: 'chat', kind: 'chat', label: 'Chat' },
      { id: 'apps', kind: 'apps', label: 'Mini apps' },
    ],
    defaultTab: 'chat',
  });
  const stateAfterReset = JSON.parse(readFileSync(path.join(appsDir, '.state.json'), 'utf8'));
  assert.equal('tabs' in stateAfterReset, false);
});

test('room OS state: auto-seed dock & grid, set_room validation/persistence, bounded undo history, reset, and remove pruning', async (t) => {
  const { home, appsDir } = makeHome(t);
  for (const slug of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'my-shell']) {
    writeApp(appsDir, slug, { id: slug, name: slug, mode: 'static' }, { 'index.html': `<h1>${slug}</h1>` });
  }
  const rt1 = runtimeFor(home);
  await rt1.run({ action: 'pin', appId: 'delta', pinned: true });
  await rt1.run({ action: 'open', appId: 'beta' });

  // Uncustomized room auto-seeds dock with top 4 pinned/recent apps and places all apps in a clean grid.
  const initial = await rt1.run({ action: 'list' });
  assert.deepEqual(initial.room.dock, ['delta', 'beta', 'alpha', 'epsilon']);
  assert.equal(initial.room.items.length, 6);
  assert.deepEqual(initial.room.items[0], { id: 'app-delta', kind: 'app', appId: 'delta', x: 0, y: 0, w: 2, h: 2 });
  assert.deepEqual(initial.room.items[5], { id: 'app-my-shell', kind: 'app', appId: 'my-shell', x: 10, y: 0, w: 2, h: 2 });
  assert.equal(initial.room.shellAppId, null);
  assert.equal(initial.room.defaultView, 'chat');
  assert.equal(initial.room.canUndo, false);

  // Validation rejects invalid set_room payloads without mutating state.
  await assert.rejects(() => rt1.run({ action: 'set_room' }), (err) => err.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', dock: ['../bad'] }), (err) => err.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', items: [{ id: 'w1', kind: 'widget', appId: 'alpha', x: -1, y: 0, w: 4, h: 3 }] }), (err) => err.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', items: [{ id: 'w1', kind: 'bad', appId: 'alpha', x: 0, y: 0, w: 4, h: 3 }] }), (err) => err.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', shellAppId: '../escape' }), (err) => err.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', defaultView: 'desktop' }), (err) => err.status === 400);
  await assert.rejects(() => rt1.run({ action: 'undo_shell', reset: 'yes' }), (err) => err.status === 400);

  // Updating dock, grid items (with widget + dedup), defaultView, and shellAppId pushes undo snapshots.
  const layoutRes = await rt1.run({
    action: 'set_room',
    dock: ['beta', 'alpha', 'beta'],
    items: [
      { id: 'w-alpha', kind: 'widget', appId: 'alpha', x: 0, y: 0, w: 6, h: 4, title: 'Alpha Live' },
      { id: 'w-alpha', kind: 'widget', appId: 'beta', x: 6, y: 0, w: 6, h: 4 },
      { id: 'a-gamma', kind: 'app', appId: 'gamma', x: 6, y: 0, w: 2, h: 2 },
    ],
    defaultView: 'room',
  });
  assert.deepEqual(layoutRes.room, {
    dock: ['beta', 'alpha'],
    items: [
      { id: 'w-alpha', kind: 'widget', appId: 'alpha', x: 0, y: 0, w: 6, h: 4, title: 'Alpha Live' },
      { id: 'a-gamma', kind: 'app', appId: 'gamma', x: 6, y: 0, w: 2, h: 2 },
    ],
    itemsCustomized: true,
    shellAppId: null,
    defaultView: 'room',
    canUndo: true,
  });

  // Mount custom OS shell and verify persistence across restart.
  const shellRes = await rt1.run({ action: 'set_room', shellAppId: 'my-shell' });
  assert.equal(shellRes.room.shellAppId, 'my-shell');
  assert.equal(shellRes.room.canUndo, true);

  await rt1.dispose();
  const rt2 = runtimeFor(home);
  const reloaded = await rt2.run({ action: 'list' });
  assert.deepEqual(reloaded.room, shellRes.room);

  // undo_shell pops previous snapshot step-by-step.
  const afterUndo1 = await rt2.run({ action: 'undo_shell' });
  assert.equal(afterUndo1.room.shellAppId, null);
  assert.deepEqual(afterUndo1.room.dock, ['beta', 'alpha']);
  assert.equal(afterUndo1.room.defaultView, 'room');
  assert.equal(afterUndo1.room.canUndo, true);

  const afterUndo2 = await rt2.run({ action: 'undo_shell' });
  assert.deepEqual(afterUndo2.room.dock, ['delta', 'beta', 'alpha', 'epsilon']);
  assert.equal(afterUndo2.room.defaultView, 'chat');
  assert.equal(afterUndo2.room.canUndo, false);

  // History stack is bounded to max 10 snapshots.
  for (let i = 0; i < 14; i += 1) {
    await rt2.run({
      action: 'set_room',
      items: [{ id: `tile-${i}`, kind: 'widget', appId: 'alpha', x: i % 6, y: 0, w: 2, h: 2 }],
    });
  }
  const diskState = JSON.parse(readFileSync(path.join(appsDir, '.state.json'), 'utf8'));
  assert.equal(diskState.room.history.length, 10);

  // undo_shell({ reset: true }) resets shellAppId directly to null while keeping layout.
  await rt2.run({ action: 'set_room', shellAppId: 'my-shell', dock: ['my-shell', 'alpha'] });
  const afterReset = await rt2.run({ action: 'undo_shell', reset: true });
  assert.equal(afterReset.room.shellAppId, null);
  assert.deepEqual(afterReset.room.dock, ['my-shell', 'alpha']);

  // Removing an app prunes it from dock, items, shellAppId, and saved history snapshots.
  await rt2.run({
    action: 'set_room',
    dock: ['my-shell', 'alpha'],
    items: [
      { id: 'w-shell', kind: 'widget', appId: 'my-shell', x: 0, y: 0, w: 4, h: 3 },
      { id: 'a-alpha', kind: 'app', appId: 'alpha', x: 4, y: 0, w: 2, h: 2 },
    ],
    shellAppId: 'my-shell',
  });
  await rt2.run({ action: 'remove', appId: 'my-shell' });
  const afterRemove = await rt2.run({ action: 'list' });
  assert.deepEqual(afterRemove.room.dock, ['alpha']);
  assert.deepEqual(afterRemove.room.items, [{ id: 'a-alpha', kind: 'app', appId: 'alpha', x: 4, y: 0, w: 2, h: 2 }]);
  assert.equal(afterRemove.room.shellAppId, null);
  const diskAfterRemove = JSON.parse(readFileSync(path.join(appsDir, '.state.json'), 'utf8'));
  assert.equal(diskAfterRemove.room.history.some((h) => h.shellAppId === 'my-shell'), false);
  assert.equal(diskAfterRemove.room.history.some((h) => h.dock?.includes('my-shell')), false);
});

test('room wallpaper, customCss (64 KB bound, undo/reset), and custom app icon detection', async (t) => {
  const { dir, home, appsDir } = makeHome(t);
  const outsideIcon = path.join(dir, 'outside-secret.png');
  writeFileSync(outsideIcon, 'NOT_ALLOWED');

  // 1. manifest.icon relative image path inside app/
  writeApp(appsDir, 'manifest-icon', { id: 'manifest-icon', name: 'Manifest Icon', icon: 'assets/logo.svg', mode: 'static' }, {
    'index.html': '<h1>Hi</h1>',
    'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  });
  // 2. default icon.png in app root
  writeApp(appsDir, 'root-icon', { id: 'root-icon', name: 'Root Icon', icon: 'map', mode: 'static' }, {
    'index.html': '<h1>Root</h1>',
  });
  writeFileSync(path.join(appsDir, 'root-icon', 'icon.png'), Buffer.from([137, 80, 78, 71]));
  // 3. default icon.webp in app/
  writeApp(appsDir, 'nested-icon', { id: 'nested-icon', name: 'Nested Icon', mode: 'static' }, {
    'index.html': '<h1>Nested</h1>',
    'icon.webp': Buffer.from('RIFF....WEBP'),
  });
  // 4. symlink escape icon must be rejected
  writeApp(appsDir, 'escape-icon', { id: 'escape-icon', name: 'Escape Icon', icon: '../outside-secret.png', mode: 'static' }, {
    'index.html': '<h1>Escape</h1>',
  });
  symlinkSync(outsideIcon, path.join(appsDir, 'escape-icon', 'icon.png'));

  const rt = runtimeFor(home);
  const listed = await rt.run({ action: 'list', companionId: 'garden' });
  const byId = new Map(listed.apps.map((a) => [a.id, a]));
  assert.match(byId.get('manifest-icon').iconUrl, /^\/rubato\/companion-apps\/garden\/_icon\/manifest-icon\?v=\d+$/);
  assert.match(byId.get('root-icon').iconUrl, /^\/rubato\/companion-apps\/garden\/_icon\/root-icon\?v=\d+$/);
  assert.match(byId.get('nested-icon').iconUrl, /^\/rubato\/companion-apps\/garden\/_icon\/nested-icon\?v=\d+$/);
  assert.equal('iconUrl' in byId.get('escape-icon'), false);
  assert.ok(rt.iconFile('manifest-icon').file.endsWith(path.join('assets', 'logo.svg')));
  assert.ok(rt.iconFile('root-icon').file.endsWith('icon.png'));
  assert.ok(rt.iconFile('nested-icon').file.endsWith('icon.webp'));
  assert.throws(() => rt.iconFile('escape-icon'), (err) => err.status === 404);

  // Wallpaper & customCss validation
  await assert.rejects(() => rt.run({ action: 'set_room', wallpaper: '../secret.png' }), (err) => err.status === 400);
  await assert.rejects(() => rt.run({ action: 'set_room', wallpaper: 'javascript:alert(1)' }), (err) => err.status === 400);
  await assert.rejects(() => rt.run({ action: 'set_room', wallpaper: 'linear-gradient(red, blue); background: url(x)' }), (err) => err.status === 400);
  for (const badWallpaper of [
    'linear-gradient(135deg, #111, #222), image-set("https://evil.example/p.png" 1x)',
    'linear-gradient(135deg, #111, #222), \\75rl(https://evil.example/p.png)',
    'linear-gradient(135deg, #111, #222), cross-fade(50% red, blue)',
    'linear-gradient(135deg, #111, #222), src("https://evil.example/p.png")',
    'linear-gradient(135deg, #111, #222), element(#secret)',
    'linear-gradient(135deg, #111, #222), linear-gradient(red, blue)',
    'linear-gradient(135deg, rgb(1, 2, 3)',
    'linear-gradient(135deg, #111, #222))',
  ]) {
    await assert.rejects(() => rt.run({ action: 'set_room', wallpaper: badWallpaper }), (err) => err.status === 400);
  }
  await assert.rejects(() => rt.run({ action: 'set_room', customCss: 'a'.repeat(64 * 1024 + 1) }), (err) => err.status === 400);
  await assert.rejects(() => rt.run({ action: 'set_room', customCss: '.x {} </style><script>1</script>' }), (err) => err.status === 400);
  for (const badCss of [
    '@import url("https://evil.example/leak.css");',
    '@import "https://evil.example/leak.css";',
    '& { background: url("https://evil.example/bg.png"); }',
    '& { background: image-set("https://evil.example/bg.png" 1x); }',
    '& { background: -webkit-image-set("https://evil.example/bg.png" 1x); }',
    '& { background: cross-fade(50% "https://evil.example/bg.png", red); }',
    '& { background: src("https://evil.example/bg.png"); }',
    '& { background: element(#secret); }',
    '@font-face { font-family: x; src: local(a); }',
    '& { background: \\75rl("https://evil.example/bg.png"); }',
  ]) {
    await assert.rejects(() => rt.run({ action: 'set_room', customCss: badCss }), (err) => err.status === 400);
  }
  // Valid nested gradient functions with balanced parens remain allowed.
  const nestedGrad = 'linear-gradient(145deg, var(--card), color-mix(in oklch, var(--info) 44%, var(--card)), var(--card))';
  const wNested = await rt.run({ action: 'set_room', wallpaper: nestedGrad });
  assert.equal(wNested.room.wallpaper, nestedGrad);
  await rt.run({ action: 'undo_shell', reset: true });
  await rt.run({ action: 'undo_shell' });

  // Valid wallpaper forms + customCss persist and participate in undo snapshots
  const w1 = await rt.run({
    action: 'set_room',
    wallpaper: 'assets/bg.webp',
    customCss: '.room-dock { border-radius: 999px; }',
  });
  assert.equal(w1.room.wallpaper, 'assets/bg.webp');
  assert.equal(w1.room.customCss, '.room-dock { border-radius: 999px; }');
  assert.equal(w1.room.canUndo, true);

  const w2 = await rt.run({
    action: 'set_room',
    wallpaper: 'linear-gradient(135deg, #102030, #304050)',
    customCss: '.room-tile { border-radius: 50%; }',
  });
  assert.equal(w2.room.wallpaper, 'linear-gradient(135deg, #102030, #304050)');
  assert.equal(w2.room.customCss, '.room-tile { border-radius: 50%; }');

  // Persist across runtime restart
  await rt.dispose();
  const rt2 = runtimeFor(home);
  const reloaded = await rt2.run({ action: 'list' });
  assert.equal(reloaded.room.wallpaper, 'linear-gradient(135deg, #102030, #304050)');
  assert.equal(reloaded.room.customCss, '.room-tile { border-radius: 50%; }');

  // Undo pops back to w1, then back to default
  const u1 = await rt2.run({ action: 'undo_shell' });
  assert.equal(u1.room.wallpaper, 'assets/bg.webp');
  assert.equal(u1.room.customCss, '.room-dock { border-radius: 999px; }');

  const u2 = await rt2.run({ action: 'undo_shell' });
  assert.equal('wallpaper' in u2.room, false);
  assert.equal('customCss' in u2.room, false);
  assert.equal(u2.room.canUndo, false);

  // https:// wallpaper + reset: true clears wallpaper, customCss, and shellAppId directly
  await rt2.run({
    action: 'set_room',
    wallpaper: 'https://images.example.com/room.jpg',
    customCss: '.room-grid { gap: 32px; }',
    shellAppId: 'root-icon',
  });
  const afterReset = await rt2.run({ action: 'undo_shell', reset: true });
  assert.equal(afterReset.room.shellAppId, null);
  assert.equal('wallpaper' in afterReset.room, false);
  assert.equal('customCss' in afterReset.room, false);

  // Explicit null resets wallpaper and customCss
  await rt2.run({ action: 'set_room', wallpaper: '#1a2b3c', customCss: '.room-dock { bottom: 32px; }' });
  const cleared = await rt2.run({ action: 'set_room', wallpaper: null, customCss: null });
  assert.equal('wallpaper' in cleared.room, false);
  assert.equal('customCss' in cleared.room, false);
});

test('room portal customization and built-in OS widgets (itemsCustomized, empty items, persistence, undo/reset, remove safety)', async (t) => {
  const { home, appsDir } = makeHome(t);
  // Intentionally install a user app named "clock" to prove removing it does not prune the built-in clock widget.
  writeApp(appsDir, 'clock', { id: 'clock', name: 'My Clock App', mode: 'static' }, { 'index.html': '<h1>Clock</h1>' });
  writeApp(appsDir, 'places', { id: 'places', name: 'Places', mode: 'static' }, { 'index.html': '<h1>Places</h1>' });

  const rt1 = runtimeFor(home);
  const initial = await rt1.run({ action: 'list' });
  assert.equal('itemsCustomized' in initial.room, false);
  assert.equal('portal' in initial.room, false);

  // Validation rejects bad built-in widgets and bad portal payloads.
  await assert.rejects(() => rt1.run({ action: 'set_room', items: [{ id: 'b1', kind: 'builtin', builtin: 'weather', x: 0, y: 0, w: 2, h: 2 }] }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', items: [{ id: 'b1', kind: 'builtin', builtin: 'clock', appId: 'tasks', x: 0, y: 0, w: 2, h: 2 }] }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', items: [{ id: 'a1', kind: 'app', appId: 'places', builtin: 'clock', x: 0, y: 0, w: 2, h: 2 }] }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: 'bad' }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: { background: '../escape.png' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: { icon: '../escape.svg' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: { icon: '🏠' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: { icon: 'javascript:alert(1)' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: { icon: 'not a valid icon!' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: { showPreview: 'no' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: { customCss: 'x'.repeat(16 * 1024 + 1) } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', portal: { customCss: '.p {} </style><script>1</script>' } }), (e) => e.status === 400);
  await assert.rejects(
    () => rt1.run({ action: 'set_room', portal: { background: 'linear-gradient(90deg, #111, #222), image-set("https://evil.example/b.png" 1x)' } }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    () => rt1.run({ action: 'set_room', portal: { background: 'linear-gradient(90deg, #111, #222), \\75rl(https://evil.example/b.png)' } }),
    (e) => e.status === 400,
  );
  for (const badPortalCss of [
    '@import url("https://evil.example/leak.css");',
    '& { background: url("https://evil.example/bg.png"); }',
    '& { background: image-set("https://evil.example/bg.png" 1x); }',
    '& { background: cross-fade(50% "https://evil.example/bg.png", red); }',
    '& { background: src("https://evil.example/bg.png"); }',
    '& { background: element(#secret); }',
    '@font-face { font-family: x; src: local(a); }',
    '& { background: \\75rl("https://evil.example/bg.png"); }',
  ]) {
    await assert.rejects(() => rt1.run({ action: 'set_room', portal: { customCss: badPortalCss } }), (e) => e.status === 400);
  }

  // Mix built-in widgets (by builtin or appId) with user apps/widgets plus custom portal.
  const custom = await rt1.run({
    action: 'set_room',
    items: [
      { id: 'builtin-clock', kind: 'builtin', builtin: 'clock', x: 0, y: 0, w: 3, h: 2 },
      { id: 'builtin-calendar', kind: 'builtin', appId: 'calendar', x: 3, y: 0, w: 3, h: 2 },
      { id: 'builtin-tasks', kind: 'builtin', builtin: 'tasks', x: 6, y: 0, w: 6, h: 2, title: 'My Tasks' },
      { id: 'builtin-records', kind: 'builtin', builtin: 'records', x: 0, y: 2, w: 6, h: 2 },
      { id: 'app-clock', kind: 'app', appId: 'clock', x: 6, y: 2, w: 2, h: 2 },
      { id: 'w-places', kind: 'widget', appId: 'places', x: 8, y: 2, w: 4, h: 2 },
    ],
    portal: {
      title: 'My Studio',
      subtitle: 'Quick launch',
      icon: 'assets/home.svg',
      background: 'assets/portal.webp',
      showPreview: false,
      customCss: '.room-portal { border-radius: 24px; }',
    },
  });
  assert.equal(custom.room.itemsCustomized, true);
  assert.deepEqual(custom.room.items[0], { id: 'builtin-clock', kind: 'builtin', appId: 'clock', builtin: 'clock', x: 0, y: 0, w: 3, h: 2 });
  assert.deepEqual(custom.room.items[1], { id: 'builtin-calendar', kind: 'builtin', appId: 'calendar', builtin: 'calendar', x: 3, y: 0, w: 3, h: 2 });
  assert.deepEqual(custom.room.portal, {
    title: 'My Studio',
    subtitle: 'Quick launch',
    icon: 'assets/home.svg',
    background: 'assets/portal.webp',
    showPreview: false,
    customCss: '.room-portal { border-radius: 24px; }',
  });
  assert.equal(custom.room.canUndo, true);

  // Persists across runtime restart.
  await rt1.dispose();
  const rt2 = runtimeFor(home);
  const reloaded = await rt2.run({ action: 'list' });
  assert.deepEqual(reloaded.room, custom.room);

  // Removing user app "clock" prunes app-clock but keeps builtin-clock untouched.
  await rt2.run({ action: 'remove', appId: 'clock' });
  const afterRemove = await rt2.run({ action: 'list' });
  assert.equal(afterRemove.room.items.some((it) => it.id === 'app-clock'), false);
  assert.equal(afterRemove.room.items.some((it) => it.id === 'builtin-clock' && it.kind === 'builtin'), true);
  assert.deepEqual(afterRemove.room.portal, custom.room.portal);

  // Intentionally empty items: [] preserves itemsCustomized: true; items: null resets to uncustomized defaults.
  const emptied = await rt2.run({ action: 'set_room', items: [] });
  assert.deepEqual(emptied.room.items, []);
  assert.equal(emptied.room.itemsCustomized, true);

  // undo_shell restores previous built-in layout; reset: true clears portal while keeping layout.
  const undone = await rt2.run({ action: 'undo_shell' });
  assert.equal(undone.room.items.some((it) => it.id === 'builtin-clock'), true);
  const resetPortal = await rt2.run({ action: 'undo_shell', reset: true });
  assert.equal('portal' in resetPortal.room, false);
  assert.equal(resetPortal.room.itemsCustomized, true);

  // items: null restores uncustomized auto-seeded items without itemsCustomized.
  const restoredDefaults = await rt2.run({ action: 'set_room', items: null });
  assert.equal('itemsCustomized' in restoredDefaults.room, false);
  assert.deepEqual(restoredDefaults.room.items.map((it) => it.appId), ['places']);

  // Empty portal object normalizes to null (unset).
  const keyIcon = await rt2.run({ action: 'set_room', portal: { icon: 'Home' } });
  assert.deepEqual(keyIcon.room.portal, { icon: 'home' });
  const httpsIcon = await rt2.run({ action: 'set_room', portal: { icon: 'https://cdn.example.com/home.png' } });
  assert.deepEqual(httpsIcon.room.portal, { icon: 'https://cdn.example.com/home.png' });
  const clearedPortal = await rt2.run({ action: 'set_room', portal: {} });
  assert.equal('portal' in clearedPortal.room, false);
});

test('room.chatTheme validates wallpaper and safe CSS bubble colors, persists, undoes, and resets', async (t) => {
  const { home } = makeHome(t);
  const rt1 = runtimeFor(home);
  assert.equal('chatTheme' in (await rt1.run({ action: 'list' })).room, false);

  // Validation rejects unsafe CSS or traversal paths.
  await assert.rejects(() => rt1.run({ action: 'set_room', chatTheme: 'bad' }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', chatTheme: { wallpaper: '../secret.png' } }), (e) => e.status === 400);
  await assert.rejects(
    () => rt1.run({ action: 'set_room', chatTheme: { wallpaper: 'linear-gradient(0deg, #000, #111), image-set("https://evil.example/c.png" 1x)' } }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    () => rt1.run({ action: 'set_room', chatTheme: { wallpaper: 'linear-gradient(0deg, #000, #111), \\75rl(https://evil.example/c.png)' } }),
    (e) => e.status === 400,
  );
  await assert.rejects(() => rt1.run({ action: 'set_room', chatTheme: { sentBubble: 'red; background: url(x)' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', chatTheme: { sentBubble: 'var(--x, \\75rl(https://evil.example/a))' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', chatTheme: { sentBubble: 'var(--x, image-set("https://evil.example/a.png" 1x))' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', chatTheme: { sentBubble: 'rgb(1, 2, 3), rgb(4, 5, 6)' } }), (e) => e.status === 400);
  await assert.rejects(() => rt1.run({ action: 'set_room', chatTheme: { accent: 'not a color!!' } }), (e) => e.status === 400);

  const saved = await rt1.run({
    action: 'set_room',
    chatTheme: {
      wallpaper: 'assets/chat-bg.webp',
      sentBubble: '#2563eb',
      sentBubbleText: '#ffffff',
      receivedBubble: 'oklch(0.95 0.01 240)',
      receivedBubbleText: 'rgb(24, 24, 27)',
      accent: 'var(--primary)',
    },
  });
  assert.deepEqual(saved.room.chatTheme, {
    wallpaper: 'assets/chat-bg.webp',
    sentBubble: '#2563eb',
    sentBubbleText: '#ffffff',
    receivedBubble: 'oklch(0.95 0.01 240)',
    receivedBubbleText: 'rgb(24, 24, 27)',
    accent: 'var(--primary)',
  });
  assert.equal(saved.room.canUndo, true);

  // Persists across restart.
  await rt1.dispose();
  const rt2 = runtimeFor(home);
  assert.deepEqual((await rt2.run({ action: 'list' })).room.chatTheme, saved.room.chatTheme);

  // Undo restores previous state; reset clears chatTheme directly.
  const step2 = await rt2.run({ action: 'set_room', chatTheme: { sentBubble: '#10b981' } });
  assert.deepEqual(step2.room.chatTheme, { sentBubble: '#10b981' });
  const undone = await rt2.run({ action: 'undo_shell' });
  assert.deepEqual(undone.room.chatTheme, saved.room.chatTheme);
  const reset = await rt2.run({ action: 'undo_shell', reset: true });
  assert.equal('chatTheme' in reset.room, false);

  // Empty object or null clears chatTheme.
  await rt2.run({ action: 'set_room', chatTheme: { accent: '#ec4899' } });
  assert.equal('chatTheme' in (await rt2.run({ action: 'set_room', chatTheme: {} })).room, false);
  await rt2.run({ action: 'set_room', chatTheme: { accent: '#ec4899' } });
  assert.equal('chatTheme' in (await rt2.run({ action: 'set_room', chatTheme: null })).room, false);
});
