import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { chmodSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { runUpdate, stateDirectory, readJson, alive } from '../gui-update.mjs';
import { createRubatoUpdater, attachRubatoUpdates } from '../overlay/apps/desktop/src/updates/RubatoUpdates.ts';

const workerModule = fileURLToPath(new URL('../gui-update.mjs', import.meta.url));
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'rubato-gui-update-'));
  const env = { ...process.env, HOME: root, USERPROFILE: root };
  const directory = stateDirectory(env);
  await mkdir(directory, { recursive: true });
  t.after(async () => {
    const pid = Number(await readFile(path.join(root, 'app.pid'), 'utf8').catch(() => ''));
    if (alive(pid)) { try { process.kill(-pid, 'SIGTERM'); } catch {} }
    await rm(root, { recursive: true, force: true });
  });
  const script = path.join(root, 'update.mjs');
  await writeFile(script, `
    import {spawn} from 'node:child_process';
    import {writeFileSync} from 'node:fs';
    const app=spawn(process.execPath,['-e',${JSON.stringify(`
      const fs=require('node:fs'),path=require('node:path');
      const token=process.env.RUBATO_GUI_UPDATE_TOKEN;
      const dir=path.join(process.env.HOME,'.rubato-pi','gui-update');
      fs.writeFileSync(path.join(dir,'ready-'+token+'.json'),JSON.stringify({token,pid:process.pid}));
      setInterval(()=>{},1000);
    `)}],{detached:true,stdio:'ignore',env:process.env});
    writeFileSync(${JSON.stringify(path.join(root, 'app.pid'))},String(app.pid));
    app.unref();
  `);
  return { root, env, directory, script, options: {
    root, env, token: randomUUID(), parentPid: process.pid,
    command: process.execPath, args: [script], notify: async () => {},
    readyTimeoutMs: 3000, updateTimeoutMs: 5000,
  } };
}

function waitForJson(file, predicate, timeout = 10_000) {
  return new Promise((resolve, reject) => {
    let watcher;
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true; clearTimeout(timer); watcher?.close();
      if (error) reject(error); else resolve(value);
    };
    const check = () => { void readJson(file).then((value) => {
      if (predicate(value)) finish(null, value);
    }, (error) => finish(error)); };
    const timer = setTimeout(() => finish(new Error(`Timed out: ${file}`)), timeout);
    watcher = watch(path.dirname(file), check);
    check();
  });
}

test('successful job waits for a different live app and removes lock/readiness files', async (t) => {
  const h = await fixture(t);
  const result = await runUpdate(h.options);
  assert.equal(result.status, 'succeeded');
  assert.ok(alive(result.appPid));
  assert.equal(await readJson(path.join(h.directory, 'lock.json')), null);
  assert.equal(await readJson(path.join(h.directory, `ready-${h.options.token}.json`)), null);
  assert.deepEqual(await readJson(path.join(h.directory, 'result.json')), result);
});

test('failure preserves a result, releases its lock, and permits retry', async (t) => {
  const h = await fixture(t);
  const messages = [];
  const result = await runUpdate({ ...h.options, args: ['-e', 'process.exit(7)'],
    notify: async (message) => messages.push(message) });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /7/);
  assert.equal(messages.length, 1);
  assert.equal(await readJson(path.join(h.directory, 'lock.json')), null);
  assert.equal((await runUpdate({ ...h.options, token: randomUUID() })).status, 'succeeded');
});

test('another live worker is not overwritten or launched twice', async (t) => {
  const h = await fixture(t);
  const owner = { pid: process.pid, token: randomUUID() };
  await writeFile(path.join(h.directory, 'lock.json'), JSON.stringify(owner));
  assert.deepEqual(await runUpdate(h.options), { duplicate: true });
  assert.deepEqual(await readJson(path.join(h.directory, 'lock.json')), owner);
  assert.equal(await readJson(path.join(h.directory, 'result.json')), null);
});

test('a dead worker lock can be recovered', async (t) => {
  const h = await fixture(t);
  await writeFile(path.join(h.directory, 'lock.json'), JSON.stringify({ pid: 99999999, token: randomUUID() }));
  assert.equal((await runUpdate(h.options)).status, 'succeeded');
  assert.equal(await readJson(path.join(h.directory, 'recover.lock')), null);
});

test('exit zero without a new loaded window is a failure, not update success', async (t) => {
  const h = await fixture(t);
  const result = await runUpdate({ ...h.options, args: ['-e', ''], readyTimeoutMs: 50 });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /did not confirm it reopened/);
  assert.equal(await readJson(path.join(h.directory, 'lock.json')), null);
});

test('a stale acknowledgement from the old app cannot certify restart', async (t) => {
  const h = await fixture(t);
  await writeFile(path.join(h.directory, `ready-${h.options.token}.json`),
    JSON.stringify({ token: h.options.token, pid: process.pid }));
  const result = await runUpdate({ ...h.options, args: ['-e', ''], readyTimeoutMs: 50 });
  assert.equal(result.status, 'failed');
});

// Settings > About's restart runs through this job: same lock, same result file,
// same reopen handshake, with its own words.
test('a restart waits for the reopened app and records itself as a restart', async (t) => {
  const h = await fixture(t);
  const result = await runUpdate({ ...h.options, kind: 'restart' });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.kind, 'restart');
  assert.ok(alive(result.appPid));
  assert.equal(await readJson(path.join(h.directory, 'lock.json')), null);
});

test('a desktop restart requires a full relaunch, even if the old app reports staying open', async (t) => {
  const h = await fixture(t);
  const kept = path.join(h.directory, `kept-${h.options.token}.json`);
  const result = await runUpdate({ ...h.options, kind: 'restart', readyTimeoutMs: 50,
    args: ['-e', `
      require('node:assert/strict').equal(process.env.RUBATO_GUI_RESTART_APP, '1');
      require('node:fs').writeFileSync(${JSON.stringify(kept)}, JSON.stringify({
        token: process.env.RUBATO_GUI_UPDATE_TOKEN,
      }));
    `] });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /did not confirm it reopened/);
});

test('a restart that fails says so as a restart, in the result and the notice', async (t) => {
  const h = await fixture(t);
  const notices = [];
  const result = await runUpdate({ ...h.options, kind: 'restart', args: ['-e', 'process.exit(1)'],
    notify: async (message, title) => notices.push({ message, title }) });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /^The restart did not finish \(1\)/);
  assert.deepEqual(notices, [{ message: result.message, title: 'Rubato restart failed' }]);
  assert.equal((await readJson(path.join(h.directory, 'result.json'))).kind, 'restart');
});

test('a restart with no app here succeeds on exit 0 and never asks for a reopen', async (t) => {
  const h = await fixture(t);
  const envFile = path.join(h.root, 'job-env.json');
  const result = await runUpdate({ ...h.options, kind: 'restart', parentPid: 0, readyTimeoutMs: 60_000,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(envFile)},JSON.stringify(process.env))`] });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.appPid, undefined);
  const jobEnv = await readJson(envFile);
  assert.equal(jobEnv.RUBATO_GUI_UPDATE_RELAUNCH, undefined, 'no app here, so none is opened');
  assert.equal(jobEnv.RUBATO_GUI_RESTART_APP, undefined);
  assert.equal(jobEnv.RUBATO_GUI_UPDATE, undefined, 'the update-only mode stays off');
});

// The app keeps the environment its launcher had and hands it to its next job.
test('a job does not pass an agent session or an earlier job\'s markers on to the app it reopens', async (t) => {
  const h = await fixture(t);
  const envFile = path.join(h.root, 'job-env.json');
  const result = await runUpdate({ ...h.options, kind: 'restart', parentPid: 0, readyTimeoutMs: 60_000,
    env: { ...h.options.env, PI_SESSION_ID: 'agent-session', PI_SESSION_FILE: '/tmp/agent.jsonl', PI_MODEL: 'm',
      RUBATO_GUI_RESTART_APP: '1', RUBATO_GUI_UPDATE: '1', RUBATO_GUI_UPDATE_RELAUNCH: '1', KEEP_ME: 'yes' },
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(envFile)},JSON.stringify(process.env))`] });
  assert.equal(result.status, 'succeeded');
  const jobEnv = await readJson(envFile);
  for (const key of ['PI_SESSION_ID', 'PI_SESSION_FILE', 'PI_MODEL', 'RUBATO_GUI_RESTART_APP', 'RUBATO_GUI_UPDATE', 'RUBATO_GUI_UPDATE_RELAUNCH'])
    assert.equal(jobEnv[key], undefined, key);
  assert.equal(jobEnv.KEEP_ME, 'yes');
});

// restart-gui.sh leaves the app open when nothing it runs changed. The job must
// not wait for a reopened window that never comes and report a failure.
test('an update that kept the app open succeeds without a reopened window', async (t) => {
  const h = await fixture(t);
  const kept = path.join(h.directory, `kept-${h.options.token}.json`);
  const result = await runUpdate({ ...h.options, kind: 'update', readyTimeoutMs: 60_000,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(kept)}, JSON.stringify({ token: ${JSON.stringify(h.options.token)} }))`] });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.kept, true);
  assert.equal(result.appPid, process.pid);
  assert.equal(await readJson(kept), null);
  assert.equal(await readJson(path.join(h.directory, 'lock.json')), null);
});

test('a kept marker of another job does not certify this update', async (t) => {
  const h = await fixture(t);
  await writeFile(path.join(h.directory, `kept-${h.options.token}.json`), JSON.stringify({ token: randomUUID() }));
  const result = await runUpdate({ ...h.options, kind: 'update', args: ['-e', ''], readyTimeoutMs: 50 });
  assert.equal(result.status, 'failed');
});

test('an update and a restart do not run at once', async (t) => {
  const h = await fixture(t);
  await writeFile(path.join(h.directory, 'lock.json'), JSON.stringify({ pid: process.pid, token: randomUUID() }));
  assert.deepEqual(await runUpdate({ ...h.options, kind: 'restart' }), { duplicate: true });
});

test('a timed-out updater is terminated and releases its lock', async (t) => {
  const h = await fixture(t);
  const pidFile = path.join(h.root, 'updater.pid');
  // Exercise process-group termination, not whether another Node VM starts
  // before this short deadline while the rest of the suite loads the machine.
  const result = await runUpdate({ ...h.options, command: '/bin/sh', updateTimeoutMs: 200,
    args: ['-c', `printf '%s' "$$" > ${JSON.stringify(pidFile)}; while :; do sleep 1; done`] });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /took too long/);
  const pid = Number(await readFile(pidFile, 'utf8'));
  assert.equal(alive(pid), false);
  assert.equal(await readJson(path.join(h.directory, 'lock.json')), null);
});

test('a relaunched app survives the updater killing its own process group', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rubato-detach-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = path.join(root, 'start.sh');
  const pidFile = path.join(root, 'app.pid');
  const plainPidFile = path.join(root, 'plain.pid');
  const detach = fileURLToPath(new URL('../detach-gui.mjs', import.meta.url));
  await writeFile(start, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e `
    + `'require("node:fs").writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000)'\n`);
  chmodSync(start, 0o755);
  // The worker owns a group with a plain child (the control) and hands the app
  // off through detach-gui.mjs, exactly as restart-gui.sh does.
  const worker = spawn(process.execPath, ['-e', `
    const {spawn}=require('node:child_process'),fs=require('node:fs');
    const plain=spawn(${JSON.stringify(process.execPath)},['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
    fs.writeFileSync(${JSON.stringify(plainPidFile)},String(plain.pid));
    spawn(process.execPath,[${JSON.stringify(detach)},${JSON.stringify(start)},${JSON.stringify(path.join(root, 'app.log'))}],{stdio:'ignore'});
    setInterval(()=>{},1000);
  `], { detached: true, stdio: 'ignore' });
  t.after(() => { try { process.kill(-worker.pid, 'SIGKILL'); } catch {} });
  const appPid = Number(await waitForJson(pidFile, (value) => value));
  const plainPid = Number(await waitForJson(plainPidFile, (value) => value));
  t.after(() => { if (alive(appPid)) { try { process.kill(appPid, 'SIGKILL'); } catch {} } });
  // The timeout path kills the updater's whole group. A child in that group dies
  // with it, so the relaunched app must have left the group.
  process.kill(-worker.pid, 'SIGKILL');
  await delay(300);
  assert.equal(alive(plainPid), false, 'control: a plain child of the updater dies with the group');
  assert.equal(alive(appPid), true, 'relaunched app must outlive the updater group');
});

test('real detached worker survives its parent process-group exit, relaunches and exits', async (t) => {
  const h = await fixture(t);
  const runner = path.join(h.root, 'runner.mjs');
  await writeFile(runner, `
    import {runUpdate} from ${JSON.stringify(pathToFileURL(workerModule).href)};
    const options=${JSON.stringify(h.options)};
    options.notify=async()=>{};
    const result=await runUpdate(options);
    process.exitCode=result.status==='succeeded'?0:1;
  `);
  const parent = spawn(process.execPath, ['-e', `
    const {spawn}=require('node:child_process');
    const fs=require('node:fs');
    const child=spawn(process.execPath,[${JSON.stringify(runner)}],{detached:true,stdio:'ignore'});
    fs.writeFileSync(${JSON.stringify(path.join(h.root, 'worker.json'))},JSON.stringify({pid:child.pid}));
    child.unref(); setInterval(()=>{},1000);
  `], { detached: true, stdio: 'ignore', env: h.env });
  t.after(() => { try { process.kill(-parent.pid, 'SIGTERM'); } catch {} });
  const worker = await waitForJson(path.join(h.root, 'worker.json'), (value) => value?.pid);
  t.after(() => { if (alive(worker.pid)) { try { process.kill(-worker.pid, 'SIGTERM'); } catch {} } });
  // Stop the parent group, not the worker's group.
  process.kill(-parent.pid, 'SIGTERM');
  await new Promise((resolve) => parent.once('exit', resolve));
  const result = await waitForJson(path.join(h.directory, 'result.json'), (value) => value?.status === 'succeeded');
  assert.ok(alive(result.appPid));
  await waitForJson(path.join(h.directory, 'lock.json'), (value) => value === null);
  assert.equal(await readJson(path.join(h.directory, 'lock.json')), null);
  const deadline = Date.now() + 3000;
  while (alive(worker.pid) && Date.now() < deadline) await delay(20);
  assert.equal(alive(worker.pid), false, 'one-shot worker must actually exit');
  assert.notEqual(worker.pid, result.appPid);
});

function uiHarness(t, h, responses = [1], overrides = {}) {
  const window = new EventEmitter();
  const bars = [];
  const dialogs = [];
  const launched = [];
  const notices = [];
  window.isDestroyed = () => false;
  window.setProgressBar = (value) => bars.push(value);
  const electron = {
    dialog: { showMessageBox: async (...args) => {
      dialogs.push(args.at(-1)); return { response: responses.shift() ?? 1 };
    } },
    shell: { openPath: async () => '' },
  };
  const options = {
    stateDir: h.directory, helper: '/unused', now: () => 1000,
    check: async () => ({ available: true, revision: 'revision-1', commits: 2 }),
    launch: async (token) => { launched.push(token); }, watchMs: 10_000,
    notify: async (notice) => { notices.push(notice); },
    ...overrides,
  };
  const controller = createRubatoUpdater(window, { ...options, message: electron.dialog.showMessageBox });
  t.after(() => controller.stop());
  return { controller, dialogs, launched, bars, notices };
}

test('in-app prompt: later never launches; repeated checks do not nag', async (t) => {
  const h = await fixture(t);
  const ui = uiHarness(t, h);
  await ui.controller.tick();
  await ui.controller.tick();
  assert.equal(ui.dialogs.length, 1);
  assert.deepEqual(ui.dialogs[0].buttons, ['Update', 'Later']);
  assert.deepEqual(ui.launched, []);
  assert.equal((await readJson(path.join(h.directory, 'later.json'))).revision, 'revision-1');
});

test('in-app prompt: update starts one job and shows progress without another window', async (t) => {
  const h = await fixture(t);
  const ui = uiHarness(t, h, [0]);
  await Promise.all([ui.controller.tick(), ui.controller.tick()]);
  assert.equal(ui.launched.length, 1);
  assert.equal(ui.dialogs.length, 1);
  assert.ok(ui.bars.includes(2));
});

test('update IPC rejects preview windows, child frames and foreign origins', { skip: process.platform !== 'darwin' }, async (t) => {
  const h = await fixture(t);
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  process.env.HOME = h.root;
  process.env.USERPROFILE = h.root;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousProfile;
  });
  const handlers = new Map();
  const window = new EventEmitter();
  const mainFrame = { url: 'http://127.0.0.1:3773/' };
  window.webContents = { id: 7727, mainFrame, send() {}, isLoadingMainFrame: () => false };
  window.isDestroyed = () => false;
  window.isVisible = () => true;
  const electron = { ipcMain: { handle: (name, handler) => handlers.set(name, handler) } };
  attachRubatoUpdates(window, electron, path.join(h.root, 'missing-settings.json'), mainFrame.url);
  t.after(() => window.emit('closed'));
  const invoke = handlers.get('rubato:update:action');
  assert.ok(invoke);
  await handlers.get('rubato:update:get')({ sender: window.webContents, senderFrame: mainFrame });
  await assert.rejects(invoke({ sender: { id: 111 }, senderFrame: mainFrame }, {}), /Untrusted/);
  await assert.rejects(invoke({ sender: window.webContents, senderFrame: { url: mainFrame.url } }, {}), /Untrusted/);
  mainFrame.url = 'https://example.com/';
  await assert.rejects(invoke({ sender: window.webContents, senderFrame: mainFrame }, {}), /origin/);
  mainFrame.url = 'http://127.0.0.1:3773/';
  await assert.rejects(invoke({ sender: window.webContents, senderFrame: mainFrame }, { id: 'fake', action: 'update' }), /Expired/);
});

test('a failed job is visible once after reopening, with access to its log', async (t) => {
  const h = await fixture(t);
  const token = randomUUID();
  await writeFile(path.join(h.directory, 'result.json'), JSON.stringify({ token, status: 'failed', message: 'test failure' }));
  const ui = uiHarness(t, h);
  await ui.controller.tick();
  await ui.controller.tick();
  assert.equal(ui.dialogs.filter((dialog) => dialog.type === 'error').length, 1);
  assert.ok(ui.dialogs[0].detail && !ui.dialogs[0].detail.includes('test failure'));
  assert.equal((await readJson(path.join(h.directory, 'seen.json'))).token, token);
});

test('a failed restart is shown as a restart after reopening', async (t) => {
  const h = await fixture(t);
  await writeFile(path.join(h.directory, 'result.json'),
    JSON.stringify({ token: randomUUID(), kind: 'restart', status: 'failed', message: 'build failed' }));
  const ui = uiHarness(t, h);
  await ui.controller.tick();
  const errors = ui.dialogs.filter((dialog) => dialog.type === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, 'The restart did not finish');
  assert.match(errors[0].detail, /restart/i);
  assert.ok(!errors[0].detail.includes('build failed'));
});

// A restart builds before it quits the app so work goes on meanwhile; the update's
// covering "Updating Rubato" dialog would block exactly that.
test('a running restart reports its kind, so the app is not covered while it builds', async (t) => {
  const h = await fixture(t);
  await writeFile(path.join(h.directory, 'result.json'),
    JSON.stringify({ token: randomUUID(), kind: 'restart', status: 'running', pid: process.pid }));
  const kinds = [];
  const ui = uiHarness(t, h, [1], { progress: (value, kind) => kinds.push([value, kind]) });
  await ui.controller.tick();
  assert.deepEqual(kinds, [[2, 'restart']]);
  assert.equal(ui.dialogs.length, 0);
});

test('in-app prompt: closing without a choice does not snooze; the next launch asks again', async (t) => {
  const h = await fixture(t);
  const first = uiHarness(t, h, [-1]);
  await first.controller.tick();
  assert.equal(first.dialogs.length, 1);
  assert.equal(await readJson(path.join(h.directory, 'later.json')), null);
  first.controller.stop();
  const relaunched = uiHarness(t, h, [1]);
  await relaunched.controller.tick();
  assert.equal(relaunched.dialogs.length, 1);
});

test('menu check: skips the snooze and interval, and answers up-to-date and failures', async (t) => {
  const h = await fixture(t);
  const snoozed = uiHarness(t, h, [1, 1]);
  await snoozed.controller.tick();
  await snoozed.controller.tick();
  assert.equal(snoozed.dialogs.length, 1);
  await snoozed.controller.tick(true);
  assert.equal(snoozed.dialogs.length, 2);

  const current = uiHarness(t, h, [], { check: async () => ({ available: false }) });
  await current.controller.tick();
  assert.deepEqual(current.notices, []);
  await current.controller.tick(true);
  assert.equal(current.notices.length, 1);
  assert.equal(current.notices[0].type, 'info');

  const broken = uiHarness(t, h, [], { check: async () => { throw new Error('현재 브랜치는 dev 입니다.'); } });
  await broken.controller.tick();
  assert.deepEqual(broken.notices, []);
  await broken.controller.tick(true);
  assert.equal(broken.notices[0].type, 'error');
  assert.match(broken.notices[0].detail, /branch/i);

  const brokenKo = uiHarness(t, h, [], {
    locale: () => 'ko-KR',
    check: async () => { throw new Error('현재 브랜치는 dev 입니다.'); },
  });
  await brokenKo.controller.tick(true);
  assert.equal(brokenKo.notices[0].type, 'error');
  assert.match(brokenKo.notices[0].detail, /브랜치/);
});

test('menu check: a click during the startup check is carried, not dropped', async (t) => {
  const h = await fixture(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let checks = 0;
  const ui = uiHarness(t, h, [], { check: async () => { checks++; await gate; return { available: false }; } });
  const startup = ui.controller.tick();
  await delay(0);
  await ui.controller.tick(true);
  release();
  await startup;
  assert.equal(checks, 1);
  assert.equal(ui.notices.length, 1);
});

test('menu check: a prompt already on screen answers it; closing it does not re-open it', async (t) => {
  const h = await fixture(t);
  let answer;
  const window = new EventEmitter();
  window.isDestroyed = () => false;
  window.setProgressBar = () => {};
  const dialogs = [];
  const controller = createRubatoUpdater(window, {
    stateDir: h.directory, helper: '/unused', now: () => 1000,
    check: async () => ({ available: true, revision: 'revision-1', commits: 1 }),
    message: (prompt) => { dialogs.push(prompt); return new Promise((resolve) => { answer = resolve; }); },
  });
  t.after(() => controller.stop());
  const shown = controller.tick();
  // The claim is about a click while the prompt is on screen. The tick reads the
  // result and snooze files first, so wait for the prompt itself, not a timer turn.
  for (let i = 0; i < 500 && dialogs.length === 0; i += 1) await delay(2);
  assert.equal(dialogs.length, 1, 'the prompt is on screen before the menu click');
  await controller.tick(true);
  answer({ response: -1 });
  await shown;
  await delay(0);
  assert.equal(dialogs.length, 1);
});

// An updater script that reopens an "app" running `appCode` with the job's environment.
async function launcherScript(h, appCode, { waitForLaunching = false } = {}) {
  const script = path.join(h.root, `launch-${randomUUID()}.mjs`);
  await writeFile(script, `
    import {spawn} from 'node:child_process';
    import {existsSync,writeFileSync} from 'node:fs';
    const app=spawn(process.execPath,['-e',${JSON.stringify(`
      const fs=require('node:fs'),path=require('node:path');
      const token=process.env.RUBATO_GUI_UPDATE_TOKEN;
      const dir=path.join(process.env.HOME,'.rubato-pi','gui-update');
      ${appCode}
    `)}],{detached:true,stdio:'ignore',env:process.env});
    writeFileSync(${JSON.stringify(path.join(h.root, 'app.pid'))},String(app.pid));
    app.unref();
    ${waitForLaunching ? `
    // Establish the startup state this test measures before the updater exits.
    const launching=${JSON.stringify(path.join(h.directory, `launching-${h.options.token}.json`))};
    const by=Date.now()+10000;
    while(!existsSync(launching)){
      if(app.exitCode!==null || Date.now()>=by) throw new Error('Fixture app never announced startup');
      await new Promise(resolve=>setTimeout(resolve,10));
    }` : ''}
  `);
  return script;
}

test('a reopened app still starting its backend is waited for past the ready limit', async (t) => {
  const h = await fixture(t);
  // Launching at once; the window acknowledges only after a slow first start.
  const script = await launcherScript(h, `
    fs.writeFileSync(path.join(dir,'launching-'+token+'.json'),JSON.stringify({token,pid:process.pid}));
    setTimeout(()=>fs.writeFileSync(path.join(dir,'ready-'+token+'.json'),JSON.stringify({token,pid:process.pid})),1500);
    setInterval(()=>{},1000);
  `, { waitForLaunching: true });
  const result = await runUpdate({ ...h.options, kind: 'restart', args: [script], readyTimeoutMs: 300, launchTimeoutMs: 20_000 });
  assert.equal(result.status, 'succeeded');
  assert.equal(await readJson(path.join(h.directory, `launching-${h.options.token}.json`)), null);
});

test('a reopened app that quits while starting fails at once, not at the long limit', async (t) => {
  const h = await fixture(t);
  const script = await launcherScript(h, `
    fs.writeFileSync(path.join(dir,'launching-'+token+'.json'),JSON.stringify({token,pid:process.pid}));
    setTimeout(()=>process.exit(1),300);
  `, { waitForLaunching: true });
  const started = Date.now();
  const result = await runUpdate({ ...h.options, kind: 'restart', args: [script], readyTimeoutMs: 100, launchTimeoutMs: 60_000 });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /quit while starting/);
  assert.ok(Date.now() - started < 15_000, 'failed without waiting for the launch limit');
});

test('a launching note from the old app or another restart does not extend the wait', async (t) => {
  const h = await fixture(t);
  await writeFile(path.join(h.directory, `launching-${h.options.token}.json`),
    JSON.stringify({ token: h.options.token, pid: h.options.parentPid }));
  const started = Date.now();
  const result = await runUpdate({ ...h.options, kind: 'restart', args: ['-e', ''], readyTimeoutMs: 200, launchTimeoutMs: 60_000 });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /did not confirm it reopened/);
  assert.ok(Date.now() - started < 15_000);
});

test('the reopened app notes its launch before its window exists', async () => {
  const source = await readFile(fileURLToPath(new URL('../overlay/apps/desktop/src/updates/RubatoUpdates.ts', import.meta.url)), 'utf8');
  assert.match(source, /void announceLaunch\(\)\.catch\(console\.warn\);/);
  assert.match(source, /`launching-\$\{restartToken\}\.json`/);
});
