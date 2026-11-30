// Settings > General > About's server half: the checkout's version, an update
// check (the rubato update --check call is injected; the rest is real git), and
// the restart handed to the one-shot updater, and that job's status; the Android build it offers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAppService, handleAppRequest } from '../src/app/service.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();

async function checkout(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-app-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const origin = path.join(home, 'origin');
  const root = path.join(home, 'rubato');
  execFileSync('git', ['init', '-q', '-b', 'rubato/base', origin]);
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'first');
  execFileSync('git', ['clone', '-q', origin, root]);
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'second: new thing');
  git(root, 'fetch', '-q');
  return { home, root };
}

test('version names the checkout commit and the pins', async (t) => {
  const f = await checkout(t);
  const version = await createAppService({ root: f.root, env: { ...process.env, HOME: f.home } }).handle('version');
  assert.equal(version.subject, 'first');
  assert.equal(version.branch, 'rubato/base');
  assert.equal(version.revision, git(f.root, 'rev-parse', 'HEAD'));
  assert.equal(version.localChanges, 0);
});

test('check lists what an available update brings', async (t) => {
  const f = await checkout(t);
  const service = createAppService({
    root: f.root, env: { ...process.env, HOME: f.home },
    checkForUpdate: async () => ({ available: true, revision: 'x', commits: 1 }),
  });
  const result = await service.handle('check');
  assert.equal(result.available, true);
  assert.deepEqual(result.changes.map((change) => change.subject), ['second: new thing']);
  const none = createAppService({ root: f.root, env: { ...process.env, HOME: f.home }, checkForUpdate: async () => ({ available: false }) });
  assert.deepEqual(await none.handle('check'), { available: false, commits: 0, changes: [] });
  const offline = createAppService({ root: f.root, env: { ...process.env, HOME: f.home }, checkForUpdate: async () => { throw new Error('offline'); } });
  await assert.rejects(offline.handle('check'), /offline/);
});

// The restart goes through the one-shot updater: `restart TOKEN APP_PID`, detached,
// without this server's ELECTRON_RUN_AS_NODE, which would reach the bundle rebuild.
test('restart hands `rubato restart` to the updater, detached and without Electron node mode', async (t) => {
  const f = await checkout(t);
  const seen = path.join(f.home, 'seen.json');
  const service = createAppService({
    root: f.root, appPid: 4242,
    env: { ...process.env, HOME: f.home, ELECTRON_RUN_AS_NODE: '1' },
    runner: [process.execPath, '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv.slice(1), env: process.env }))`],
  });
  const started = await service.handle('restart');
  assert.match(started.token, /^[a-f0-9-]{36}$/);
  assert.match(started.log, /gui-update\/update\.log$/);
  let ran = null;
  for (let i = 0; i < 100 && !ran; i += 1) {
    ran = JSON.parse(await readFile(seen, 'utf8').catch(() => 'null'));
    if (!ran) await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(ran.argv, ['restart', started.token, '4242']);
  assert.equal(ran.env.ELECTRON_RUN_AS_NODE, undefined);
  const response = await handleAppRequest(service, new Request('http://x/rubato/app/nope', { method: 'POST' }));
  assert.equal(response.status, 404);
});

test('the remote Mac restart requires POST and a desktop app, and requests a full relaunch', async (t) => {
  const f = await checkout(t);
  const seen = path.join(f.home, 'seen.json');
  const options = {
    root: f.root,
    env: { ...process.env, HOME: f.home },
    runner: [process.execPath, '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv.slice(1), reopen: process.env.RUBATO_GUI_RESTART_APP }))`],
  };
  const url = 'http://x/rubato/app/restart-app';
  const service = createAppService({ ...options, appPid: 4242 });
  assert.equal((await handleAppRequest(service, new Request(url))).status, 405);
  const headless = createAppService({ ...options, appPid: 0 });
  assert.equal((await handleAppRequest(headless, new Request(url, { method: 'POST' }))).status, 409);
  const response = await handleAppRequest(service, new Request(url, { method: 'POST' }));
  if (process.platform !== 'darwin') {
    assert.equal(response.status, 409);
    return;
  }
  assert.equal(response.status, 200);
  const { token } = await response.json();
  let ran = null;
  for (let i = 0; i < 100 && !ran; i += 1) {
    ran = JSON.parse(await readFile(seen, 'utf8').catch(() => 'null'));
    if (!ran) await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(ran, { argv: ['restart', token, '4242'], reopen: '1' });
});

test('restart is refused while an update or restart holds the updater', async (t) => {
  const f = await checkout(t);
  const directory = path.join(f.home, '.rubato-pi', 'gui-update');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'lock.json'), JSON.stringify({ pid: process.pid, token: 'x' }));
  const service = createAppService({ root: f.root, env: { ...process.env, HOME: f.home }, runner: ['/usr/bin/false'] });
  await assert.rejects(service.handle('restart'), /already running/);
  const status = await service.handle('restart-status');
  assert.equal(status.busy, true);
});

test('restart-status reports the job result the page waits for', async (t) => {
  const f = await checkout(t);
  const service = createAppService({ root: f.root, env: { ...process.env, HOME: f.home } });
  assert.deepEqual((await service.handle('restart-status')).result, null);
  const directory = path.join(f.home, '.rubato-pi', 'gui-update');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'result.json'),
    JSON.stringify({ token: 't1', kind: 'restart', status: 'failed', message: 'The restart did not finish (1). Check the log.' }));
  const status = await service.handle('restart-status');
  assert.equal(status.busy, false);
  assert.deepEqual(status.result, { token: 't1', kind: 'restart', status: 'failed', message: 'The restart did not finish (1). Check the log.' });
});

// A scheduled job lets running work finish; the page's second press tells it to stop waiting.
test('restart-now asks the running job to stop waiting, and the status shows what it waits on', async (t) => {
  const f = await checkout(t);
  const service = createAppService({ root: f.root, env: { ...process.env, HOME: f.home } });
  await assert.rejects(service.handle('restart-now'), /No update or restart is running/);
  const directory = path.join(f.home, '.rubato-pi', 'gui-update');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'lock.json'), JSON.stringify({ pid: process.pid, token: 'job-1' }));
  assert.deepEqual((await service.handle('restart-status')).job, { token: 'job-1', stage: 'building', now: false });
  // restart-profile-engine.mjs marks the wait for running work.
  await writeFile(path.join(directory, 'stage.json'), JSON.stringify({ token: 'job-1', stage: 'draining' }));
  assert.deepEqual(await service.handle('restart-now'), { token: 'job-1' });
  assert.deepEqual((await service.handle('restart-status')).job, { token: 'job-1', stage: 'draining', now: true });
  // A file a past job left names another token and answers nothing.
  await writeFile(path.join(directory, 'lock.json'), JSON.stringify({ pid: process.pid, token: 'job-2' }));
  assert.deepEqual((await service.handle('restart-status')).job, { token: 'job-2', stage: 'building', now: false });
});

test('a paired phone is offered the last Android build, and gets the APK only by GET', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'rb-app-android-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.rubato', 't3-mobile-build');
  const service = createAppService({ env: { ...process.env, HOME: home } });
  assert.deepEqual(await service.handle('android'), { android: null });
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'Rubato.apk'), 'APK-BYTES');
  const info = { versionCode: 29966000, runtime: 'b7fd3d01', sha256: 'abc', size: 9, builtAt: '2026-12-01T00:00:00.000Z' };
  writeFileSync(path.join(dir, 'Rubato.json'), JSON.stringify(info));
  assert.deepEqual(await service.handle('android'), { android: info });
  const url = 'http://mac:3773/rubato/app/android-apk';
  const apk = await handleAppRequest(service, new Request(url));
  assert.equal(apk.status, 200);
  assert.equal(apk.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(await apk.text(), 'APK-BYTES');
  assert.equal((await handleAppRequest(service, new Request(url, { method: 'POST' }))).status, 405);
  // An APK that is not the one Rubato.json describes (a build still copying) is not offered.
  writeFileSync(path.join(dir, 'Rubato.apk'), 'APK-BYTES-AND-MORE');
  assert.deepEqual(await service.handle('android'), { android: null });
  const missing = await handleAppRequest(service, new Request(url));
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'no-android-build');
});
