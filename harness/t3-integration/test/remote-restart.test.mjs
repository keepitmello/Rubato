// A paired phone restarts a packaged Rubato (macOS or Windows): the server it talks to writes a
// request (src/app/service.mjs), the desktop app takes it and restarts (RubatoRemoteRestart.ts),
// and the app that comes up next reports the restart done. These run the two real halves together.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAppService, remoteRestartDirectory } from '../src/app/service.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = await import(pathToFileURL(path.join(here, '..', 'overlay', 'apps', 'desktop', 'src', 'updates', 'RubatoRemoteRestart.ts')).href);

async function packaged(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-remote-restart-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bundleDir = path.join(home, 'bundle');
  await mkdir(bundleDir);
  await writeFile(path.join(bundleDir, 'bundle.json'), JSON.stringify({ version: '0.1.28', commit: 'a'.repeat(40) }));
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const service = createAppService({ env, bundleDir, fetch: async () => new Response('', { status: 404 }) });
  return { home, env, service, directory: remoteRestartDirectory(env) };
}

test('the server and the desktop app meet in the same folder', async (t) => {
  const f = await packaged(t);
  assert.equal(f.directory, desktop.remoteRestartDirectory(f.env));
  assert.equal(remoteRestartDirectory({ USERPROFILE: 'C:\\Users\\wy' }), desktop.remoteRestartDirectory({ USERPROFILE: 'C:\\Users\\wy' }));
});

test("an update requested after desktop startup is taken without waiting for a polling interval", async (t) => {
  const f = await packaged(t);
  let notified;
  const taken = new Promise((resolve) => { notified = resolve; });
  let updates = 0;
  const app = desktop.watchRemoteRestart({
    directory: f.directory, intervalMs: 60_000,
    restart: async () => { throw new Error('expected an update'); },
    update: async () => { updates++; notified(); return { accepted: true }; },
  });
  t.after(() => app.stop());
  await app.ready;
  await f.service.handle('update-app');
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('no directory notification')), 4_000);
    taken.then(() => { clearTimeout(timeout); resolve(); });
  });
  assert.equal(updates, 1);
  assert.equal((await f.service.handle('update-status')).result.kind, 'update');
});

test('the safety poll reconciles a restart even when no file changes as the old process exits', async (t) => {
  const f = await packaged(t);
  await mkdir(f.directory, { recursive: true });
  const file = path.join(f.directory, 'result.json');
  await writeFile(file, JSON.stringify({ token: 'prior', kind: 'restart', pid: 1234, status: 'running' }));
  let oldAlive = true;
  const app = desktop.watchRemoteRestart({
    directory: f.directory, pid: 5678, alive: () => oldAlive, intervalMs: 25,
    restart: async () => { throw new Error('no new request'); },
  });
  t.after(() => app.stop());
  await app.ready;
  assert.equal(JSON.parse(await readFile(file, 'utf8')).status, 'running');
  oldAlive = false;
  const deadline = Date.now() + 4_000;
  while (JSON.parse(await readFile(file, 'utf8')).status === 'running' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(JSON.parse(await readFile(file, 'utf8')).status, 'succeeded');
});

test("a phone's restart reaches the packaged app, and the next app reports it done", async (t) => {
  const f = await packaged(t);
  const started = await f.service.handle('restart-app');
  assert.equal(typeof started.token, 'string');
  assert.equal((await f.service.handle('restart-status')).busy, true, 'the request waits for the app');
  await assert.rejects(f.service.handle('restart-app'), { code: 'restarting' });

  // The running app takes the request and restarts; this stand-in pid stays "alive" until it quits.
  let restarts = 0;
  let oldAppAlive = true;
  const oldApp = desktop.watchRemoteRestart({
    directory: f.directory, pid: 4242, alive: () => oldAppAlive, intervalMs: 60_000,
    restart: async () => { restarts += 1; return { accepted: true }; },
  });
  t.after(() => oldApp.stop());
  await oldApp.ready;
  assert.equal(restarts, 1);
  assert.ok(!existsSync(path.join(f.directory, 'request.json')), 'the app took the request');
  let status = await f.service.handle('restart-status');
  assert.deepEqual(status.result, { token: started.token, kind: 'restart', status: 'running', message: null });

  // The old app is gone; the reopened one marks the restart done.
  oldAppAlive = false;
  const newApp = desktop.watchRemoteRestart({
    directory: f.directory, pid: 4343, alive: () => false, intervalMs: 60_000,
    restart: async () => { throw new Error('no second restart'); },
  });
  t.after(() => newApp.stop());
  await newApp.ready;
  status = await f.service.handle('restart-status');
  assert.equal(status.busy, false);
  assert.deepEqual(status.result, { token: started.token, kind: 'restart', status: 'succeeded', message: null });
  assert.equal(restarts, 1);
});

test('a restart the app refuses comes back to the phone with its reason', async (t) => {
  const f = await packaged(t);
  const started = await f.service.handle('restart-app');
  const app = desktop.watchRemoteRestart({
    directory: f.directory, pid: 4242, alive: () => true, intervalMs: 60_000,
    restart: async () => ({ accepted: false, reason: 'A companion call is in progress.' }),
  });
  t.after(() => app.stop());
  await app.ready;
  const status = await f.service.handle('restart-status');
  assert.equal(status.busy, false);
  assert.deepEqual(status.result, { token: started.token, kind: 'restart', status: 'failed', message: 'A companion call is in progress.' });
});

test('a request left from long ago is dropped, not run at the next launch', async (t) => {
  const f = await packaged(t);
  await mkdir(f.directory, { recursive: true });
  await writeFile(path.join(f.directory, 'request.json'), JSON.stringify({ token: 'old', requestedAt: new Date(Date.now() - 10 * 60_000).toISOString() }));
  assert.equal((await f.service.handle('restart-status')).busy, false);
  let restarts = 0;
  const app = desktop.watchRemoteRestart({ directory: f.directory, pid: 4242, intervalMs: 60_000, restart: async () => { restarts += 1; return { accepted: true }; } });
  t.after(() => app.stop());
  await app.ready;
  assert.equal(restarts, 0);
  assert.ok(!existsSync(path.join(f.directory, 'request.json')));
});

test('a packaged app still leaves updating to the app itself', async (t) => {
  const f = await packaged(t);
  await assert.rejects(f.service.handle('check'), { code: 'packaged-app' });
  await assert.rejects(f.service.handle('restart-now'), { code: 'not-running' });
  assert.equal((await f.service.handle('version')).release, '0.1.28');
});

// ---------------------------------------------------------------- a phone's update (macOS & Windows)

for (const platform of ['darwin', 'win32']) {
  test(`a phone's update reaches the packaged app's release updater, and the new release reports it done (${platform})`, async (t) => {
    const f = await packaged(t);
    const started = await f.service.handle('update-app');
    assert.equal(started.kind, 'update');
    assert.equal((await f.service.handle('update-status')).busy, true);
    await assert.rejects(f.service.handle('restart-app'), { code: 'restarting', message: /An update/ });

    let updates = 0;
    let restarts = 0;
    let oldAlive = true;
    const oldApp = desktop.watchRemoteRestart({
      directory: f.directory, pid: 4242, alive: () => oldAlive, intervalMs: 60_000, version: '0.1.47',
      restart: async () => { restarts += 1; return { accepted: true }; },
      update: async () => {
        updates += 1;
        // The updater publishes its progress while it downloads and installs.
        desktop.writeRemoteUpdaterState({ phase: 'installing', downloadedVersion: '0.1.48' }, { directory: f.directory, pid: process.pid });
        return { accepted: true };
      },
    });
    t.after(() => oldApp.stop());
    await oldApp.ready;
    assert.deepEqual({ updates, restarts }, { updates: 1, restarts: 0 });
    let status = await f.service.handle('update-status');
    assert.deepEqual(status.result, { token: started.token, kind: 'update', status: 'running', message: null });
    assert.equal(status.updater.phase, 'installing', 'the phone sees the live updater state');
    await assert.rejects(f.service.handle('update-app'), { code: 'restarting' }, 'no second update while one runs');

    oldAlive = false;
    const newApp = desktop.watchRemoteRestart({
      directory: f.directory, pid: 4343, alive: () => false, intervalMs: 60_000, version: '0.1.48',
      restart: async () => { throw new Error('no restart'); },
      update: async () => { throw new Error('no second update'); },
    });
    t.after(() => newApp.stop());
    await newApp.ready;
    status = await f.service.handle('update-status');
    assert.deepEqual(status.result, { token: started.token, kind: 'update', status: 'succeeded', message: null });
  });
}

test("an update that reopened the old release is reported failed, not done", async (t) => {
  const f = await packaged(t);
  const started = await f.service.handle('update-app');
  const oldApp = desktop.watchRemoteRestart({
    directory: f.directory, pid: 4242, alive: () => true, intervalMs: 60_000, version: '0.1.47',
    restart: async () => ({ accepted: true }), update: async () => ({ accepted: true }),
  });
  await oldApp.ready;
  oldApp.stop();
  const reopened = desktop.watchRemoteRestart({
    directory: f.directory, pid: 4343, alive: () => false, intervalMs: 60_000, version: '0.1.47',
    restart: async () => ({ accepted: true }), update: async () => ({ accepted: true }),
  });
  t.after(() => reopened.stop());
  await reopened.ready;
  const status = await f.service.handle('update-status');
  assert.equal(status.result.token, started.token);
  assert.equal(status.result.status, 'failed');
  assert.match(status.result.message, /did not apply/);
});

test("an update the app refuses (a call, nothing newer) comes back with its reason", async (t) => {
  const f = await packaged(t);
  const started = await f.service.handle('update-app');
  const app = desktop.watchRemoteRestart({
    directory: f.directory, pid: 4242, alive: () => true, intervalMs: 60_000, version: '0.1.48',
    restart: async () => ({ accepted: true }),
    update: async () => ({ accepted: false, reason: 'Rubato 0.1.48 is the newest version.' }),
  });
  t.after(() => app.stop());
  await app.ready;
  const status = await f.service.handle('update-status');
  assert.deepEqual(status.result, { token: started.token, kind: 'update', status: 'failed', message: 'Rubato 0.1.48 is the newest version.' });
});

test('an older request without a kind is still a restart', async (t) => {
  const f = await packaged(t);
  await mkdir(f.directory, { recursive: true });
  await writeFile(path.join(f.directory, 'request.json'), JSON.stringify({ token: 'legacy', requestedAt: new Date().toISOString() }));
  let restarts = 0;
  const app = desktop.watchRemoteRestart({
    directory: f.directory, pid: 4242, alive: () => true, intervalMs: 60_000,
    restart: async () => { restarts += 1; return { accepted: true }; },
    update: async () => { throw new Error('not an update'); },
  });
  t.after(() => app.stop());
  await app.ready;
  assert.equal(restarts, 1);
});

test('update-app needs POST and the maintain scope, like restart-app', async () => {
  const route = readFileSync(path.join(here, '..', 'overlay', 'apps', 'server', 'src', 'RubatoServiceRoute.ts'), 'utf8');
  const maintainOnly = /if\s*\(([^)]*)\)\s*\{\s*return \[AuthEnvironmentMaintainScope\]/.exec(route)?.[1];
  const { handleAppRequest } = await import('../src/app/service.mjs');
  const service = { handle: async (action) => ({ action }) };
  for (const action of ['restart-app', 'update-app']) {
    assert.ok(maintainOnly?.split(/\s*\|\|\s*/).includes(`action === "${action}"`), `${action} requires maintain`);
    const url = `http://x/rubato/app/${action}`;
    assert.equal((await handleAppRequest(service, new Request(url))).status, 405);
    const response = await handleAppRequest(service, new Request(url, { method: 'POST' }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { action });
  }
});
