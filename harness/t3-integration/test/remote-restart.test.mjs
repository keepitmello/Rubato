// A paired phone restarts a packaged Rubato (macOS or Windows): the server it talks to writes a
// request (src/app/service.mjs), the desktop app takes it and restarts (RubatoRemoteRestart.ts),
// and the app that comes up next reports the restart done. These run the two real halves together.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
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
