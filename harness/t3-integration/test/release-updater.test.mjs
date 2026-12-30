// The packaged app's release updater (overlay RubatoReleaseUpdater.ts) against a stand-in
// electron-updater: one check at a time, each version downloads once, an install never checks or
// downloads again, macOS unpacks only at install, Windows keeps install-on-quit, a call refuses
// the install, a failed install brings the app back, and the next launch says when it did not apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { createRubatoReleaseUpdater, compareReleaseVersions, NOT_APPLIED_MESSAGE } = await import(
  pathToFileURL(path.join(here, '..', 'overlay', 'apps', 'desktop', 'src', 'updates', 'RubatoReleaseUpdater.ts')).href
);

const FEED = { provider: 'github', owner: 'keepitmello', repo: 'Rubato' };
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A stand-in electron-updater whose check and download the test resolves by hand. */
function fakeUpdater({ latest = '0.1.48', current = '0.1.47' } = {}) {
  const listeners = new Map();
  const calls = { check: 0, download: 0, quitAndInstall: [], feed: [] };
  const fake = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: true,
    allowPrerelease: true,
    latest,
    checkError: null,
    downloadError: null,
    holdDownload: false,
    pendingDownload: null,
    onQuitAndInstall: null,
    setFeedURL(options) { calls.feed.push(options); },
    on(event, listener) { listeners.set(event, [...(listeners.get(event) ?? []), listener]); },
    emit(event, ...args) { for (const listener of listeners.get(event) ?? []) listener(...args); },
    async checkForUpdates() {
      calls.check += 1;
      await tick();
      if (fake.checkError) { const error = fake.checkError; fake.emit('error', error); throw error; }
      if (compareReleaseVersions(fake.latest, current) > 0) fake.emit('update-available', { version: fake.latest });
      else fake.emit('update-not-available', { version: current });
      return { updateInfo: { version: fake.latest } };
    },
    async downloadUpdate() {
      calls.download += 1;
      const version = fake.latest;
      if (fake.holdDownload) await new Promise((resolve) => { fake.pendingDownload = resolve; });
      await tick();
      if (fake.downloadError) throw fake.downloadError;
      fake.emit('download-progress', { percent: 50.4 });
      fake.emit('update-downloaded', { version });
      return [];
    },
    quitAndInstall(isSilent, isForceRunAfter) {
      calls.quitAndInstall.push([isSilent, isForceRunAfter]);
      fake.onQuitAndInstall?.();
    },
  };
  return { fake, calls };
}

function makeUpdater(options = {}) {
  const { fake, calls } = fakeUpdater(options);
  const events = [];
  let record = options.record ?? null;
  const timers = [];
  const updater = createRubatoReleaseUpdater({
    updater: fake,
    fastPatch: options.fastPatch,
    feed: FEED,
    currentVersion: options.current ?? '0.1.47',
    platform: options.platform ?? 'darwin',
    disabledReason: options.disabledReason ?? null,
    prepareInstall: async () => {
      events.push('prepare');
      return options.prepare ? options.prepare() : { allowed: true };
    },
    recoverInstall: async () => { events.push('recover'); },
    readInstallRecord: async () => record,
    writeInstallRecord: async (value) => { record = value; events.push(`record:${value.targetVersion}`); },
    clearInstallRecord: async () => { record = null; events.push('clear-record'); },
    setTimer: (callback, ms) => {
      const timer = { callback, ms, cancelled: false, cancel() { timer.cancelled = true; } };
      timers.push(timer);
      return timer;
    },
  });
  return { updater, fake, calls, events, timers, record: () => record };
}

test('release versions compare as semver', () => {
  assert.equal(compareReleaseVersions('0.1.48', '0.1.47'), 1);
  assert.equal(compareReleaseVersions('0.1.10', '0.1.9'), 1);
  assert.equal(compareReleaseVersions('v0.2.0', '0.10.0'), -1);
  assert.equal(compareReleaseVersions('0.1.48-rc.1', '0.1.48'), -1);
  assert.equal(compareReleaseVersions('0.1.48', '0.1.48'), 0);
});

test('macOS: the updater never downloads on its own and Squirrel unpacks only at install', () => {
  const { updater, fake, calls, timers } = makeUpdater({ platform: 'darwin' });
  updater.start();
  assert.equal(fake.autoDownload, false);
  assert.equal(fake.autoInstallOnAppQuit, false);
  assert.equal(fake.allowDowngrade, false);
  assert.equal(fake.allowPrerelease, false);
  assert.deepEqual(calls.feed, [FEED]);
  assert.equal(timers[0].ms, 45_000, 'the first check waits for startup');
});

test('Windows: quitting the app still installs a downloaded release (NSIS install-on-quit)', () => {
  const { updater, fake } = makeUpdater({ platform: 'win32' });
  updater.start();
  assert.equal(fake.autoDownload, false);
  assert.equal(fake.autoInstallOnAppQuit, true);
});

test('other platforms leave electron-updater alone and say why', () => {
  const { updater, fake, calls } = makeUpdater({ platform: 'linux', disabledReason: 'Automatic updates are available on macOS and Windows.' });
  updater.start();
  assert.equal(updater.getState().phase, 'disabled');
  assert.equal(fake.autoDownload, true, 'untouched');
  assert.deepEqual(calls.feed, []);
});

test('one check at a time: concurrent checks share the first, and the offer downloads once', async () => {
  const { updater, calls } = makeUpdater();
  updater.start();
  const [a, b, c] = await Promise.all([updater.check('startup'), updater.check('manual'), updater.check('menu')]);
  assert.equal(calls.check, 1, 'one electron-updater check');
  assert.equal(calls.download, 1, 'one download');
  assert.equal(a.phase, 'downloaded');
  assert.equal(b, c);
  assert.equal(updater.getState().downloadedVersion, '0.1.48');
  // A later check that finds the same release does not download it again.
  await updater.check('poll');
  assert.equal(calls.check, 2);
  assert.equal(calls.download, 1);
  assert.equal(updater.getState().phase, 'downloaded');
});

test('no check runs while a download runs; progress shows', async () => {
  const { updater, fake, calls } = makeUpdater();
  updater.start();
  fake.holdDownload = true;
  const first = updater.check('manual');
  while (!fake.pendingDownload) await tick();
  assert.equal(updater.getState().phase, 'downloading');
  assert.equal(updater.getState().downloadPercent, 0);
  const second = updater.check('manual');
  assert.equal(calls.check, 1, 'the second press waits for the download');
  fake.pendingDownload();
  await Promise.all([first, second]);
  assert.equal(calls.check, 1);
  assert.equal(updater.getState().phase, 'downloaded');
});

test('nothing new: up to date', async () => {
  const { updater, calls } = makeUpdater({ latest: '0.1.47' });
  updater.start();
  assert.equal((await updater.check('manual')).phase, 'up-to-date');
  assert.equal(calls.download, 0);
});

test('a failed check is an error, and a failed download retries on the next check', async () => {
  const { updater, fake, calls } = makeUpdater();
  updater.start();
  fake.checkError = new Error('HttpError: 404 https://github.com/keepitmello/Rubato/releases/download/v0.1.48/latest-mac.yml');
  const failed = await updater.check('manual');
  assert.equal(failed.phase, 'error');
  assert.equal(failed.errorContext, 'check');
  assert.doesNotMatch(failed.message, /https:/, 'no feed URL in the message');
  fake.checkError = null;
  fake.downloadError = new Error('socket hang up');
  const downloadFailed = await updater.check('manual');
  assert.equal(downloadFailed.phase, 'error');
  assert.equal(downloadFailed.errorContext, 'download');
  fake.downloadError = null;
  assert.equal((await updater.check('manual')).phase, 'downloaded');
  assert.equal(calls.download, 2);
});

test('install drains first, records the target, then quits into the release without checking or downloading', async () => {
  const { updater, calls, events, record } = makeUpdater();
  updater.start();
  await updater.check('manual');
  const before = { check: calls.check, download: calls.download };
  const result = await updater.install('manual');
  assert.equal(result.accepted, true);
  assert.deepEqual(events, ['prepare', 'record:0.1.48']);
  assert.deepEqual(calls.quitAndInstall, [[true, true]]);
  assert.deepEqual({ check: calls.check, download: calls.download }, before, 'no second check or download during install');
  assert.deepEqual(record(), { fromVersion: '0.1.47', targetVersion: '0.1.48' });
  assert.equal(updater.getState().phase, 'installing');
  // Nothing else runs while installing.
  await updater.check('poll');
  assert.equal(calls.check, before.check);
});

test('a second install while one runs is refused', async () => {
  const { updater, calls } = makeUpdater({ prepare: () => new Promise((resolve) => setTimeout(() => resolve({ allowed: true }), 20)) });
  updater.start();
  await updater.check('manual');
  const first = updater.install('sidebar');
  const second = await updater.install('settings');
  assert.equal(second.accepted, false);
  assert.match(second.reason, /already installing/);
  assert.equal((await first).accepted, true);
  assert.equal(calls.quitAndInstall.length, 1);
});

test('nothing downloaded: install is refused without touching the engine', async () => {
  const { updater, events, calls } = makeUpdater();
  updater.start();
  const result = await updater.install('manual');
  assert.equal(result.accepted, false);
  assert.deepEqual(events, []);
  assert.equal(calls.quitAndInstall.length, 0);
});

test('a companion call refuses the install; the release stays ready', async () => {
  const { updater, events, calls, record } = makeUpdater({ prepare: () => ({ allowed: false, reason: 'A companion call is on.' }) });
  updater.start();
  await updater.check('manual');
  const result = await updater.install('manual');
  assert.equal(result.accepted, false);
  assert.equal(result.reason, 'A companion call is on.');
  assert.deepEqual(events, ['prepare']);
  assert.equal(calls.quitAndInstall.length, 0);
  assert.equal(record(), null);
  assert.equal(updater.getState().phase, 'downloaded');
  assert.equal(updater.getState().errorContext, 'install');
});

test('macOS: Squirrel failing to unpack brings the app back and keeps the release to retry', async () => {
  const { updater, fake, events, record } = makeUpdater({ platform: 'darwin' });
  updater.start();
  await updater.check('manual');
  assert.equal((await updater.install('manual')).accepted, true);
  fake.emit('error', new Error('Update bundle no longer exists'));
  await tick(); await tick();
  assert.deepEqual(events, ['prepare', 'record:0.1.48', 'clear-record', 'recover']);
  assert.equal(record(), null);
  const state = updater.getState();
  assert.equal(state.phase, 'downloaded');
  assert.equal(state.errorContext, 'install');
  assert.match(state.message, /no longer exists/);
});

test('macOS: an app still running long after quitAndInstall counts the install as failed', async () => {
  const { updater, timers, events } = makeUpdater({ platform: 'darwin' });
  updater.start();
  await updater.check('manual');
  await updater.install('manual');
  const installTimer = timers.find((timer) => timer.ms === 5 * 60_000);
  assert.ok(installTimer, 'a timeout guards the unpack');
  installTimer.callback();
  await tick(); await tick();
  assert.ok(events.includes('recover'));
  assert.equal(updater.getState().phase, 'downloaded');
});

test('Windows: an installer error reported synchronously is a refused install', async () => {
  const { updater, fake, events } = makeUpdater({ platform: 'win32' });
  updater.start();
  await updater.check('manual');
  fake.onQuitAndInstall = () => fake.emit('error', new Error("No update filepath provided, can't quit and install"));
  const result = await updater.install('manual');
  await tick();
  assert.equal(result.accepted, false);
  assert.ok(events.includes('recover'));
});

test('the next launch says when the last install did not apply, once', async () => {
  const stale = makeUpdater({ record: { fromVersion: '0.1.47', targetVersion: '0.1.48' } });
  stale.updater.start();
  await tick();
  assert.equal(stale.updater.getState().notAppliedVersion, '0.1.48');
  assert.equal(stale.updater.getState().message, NOT_APPLIED_MESSAGE('0.1.48', '0.1.47'));
  assert.equal(stale.record(), null, 'read once');
  const applied = makeUpdater({ current: '0.1.48', latest: '0.1.48', record: { fromVersion: '0.1.47', targetVersion: '0.1.48' } });
  applied.updater.start();
  await tick();
  assert.equal(applied.updater.getState().notAppliedVersion, null);
  assert.equal(applied.record(), null);
});

test("a phone's update checks, downloads and installs in one go", async () => {
  const { updater, calls } = makeUpdater({ platform: 'win32' });
  updater.start();
  const result = await updater.updateNow('phone');
  assert.equal(result.accepted, true);
  assert.deepEqual({ check: calls.check, download: calls.download, install: calls.quitAndInstall.length }, { check: 1, download: 1, install: 1 });
  const again = await updater.updateNow('phone');
  assert.equal(again.accepted, false, 'not twice');
});

test("a phone's update on a current app says it is current", async () => {
  const { updater, calls } = makeUpdater({ latest: '0.1.47' });
  updater.start();
  const result = await updater.updateNow('phone');
  assert.equal(result.accepted, false);
  assert.match(result.reason, /newest version/);
  assert.equal(calls.quitAndInstall.length, 0);
});

test('a newer release while one is downloaded downloads once more and installs the newest', async () => {
  const { updater, fake, calls } = makeUpdater();
  updater.start();
  await updater.check('startup');
  fake.latest = '0.1.49';
  await updater.check('poll');
  assert.equal(calls.download, 2);
  assert.equal(updater.getState().downloadedVersion, '0.1.49');
  await updater.check('poll');
  assert.equal(calls.download, 2);
});

test('state listeners hear every change', async () => {
  const { updater } = makeUpdater();
  const phases = [];
  updater.subscribe((state) => phases.push(state.phase));
  updater.start();
  await updater.check('manual');
  assert.deepEqual(phases.filter((phase, index) => phase !== phases[index - 1]), ['checking', 'available', 'downloading', 'downloaded']);
});

test('quitAndInstall throwing is a refused install that brings the app back', async () => {
  const { updater, fake, events } = makeUpdater({ platform: 'darwin' });
  updater.start();
  await updater.check('manual');
  fake.onQuitAndInstall = () => { throw new Error('boom'); };
  const result = await updater.install('manual');
  assert.equal(result.accepted, false);
  assert.match(result.reason, /boom/);
  assert.ok(events.includes('recover'));
  assert.equal(updater.getState().phase, 'downloaded');
});

test('polling keeps going after a refused install, so the release is offered again', async () => {
  const { updater, timers, calls } = makeUpdater({ prepare: () => ({ allowed: false, reason: 'A companion call is on.' }) });
  updater.start();
  await updater.check('manual');
  await updater.install('manual');
  const startup = timers[0];
  assert.equal(startup.cancelled, false, 'install does not stop the poll');
  startup.callback();
  await tick(); await tick(); await tick();
  assert.equal(calls.check, 2, 'the scheduled check still runs');
  assert.ok(timers.some((timer) => timer.ms === 4 * 60 * 60_000 && !timer.cancelled), 'and the next poll is scheduled');
});

test("a phone update never installs an older cached release after the newer download fails", async () => {
  const { updater, fake, calls, events } = makeUpdater();
  updater.start();
  await updater.check('startup'); // 0.1.48 is ready, but the user has not restarted yet.
  fake.latest = '0.1.49';
  fake.downloadError = new Error('connection lost');

  const failed = await updater.updateNow('phone');
  assert.equal(failed.accepted, false);
  assert.match(failed.reason, /Could not download Rubato 0\.1\.49/);
  assert.equal(calls.quitAndInstall.length, 0);
  assert.deepEqual(events, [], 'do not stop running work for the wrong release');
  assert.equal(failed.state.downloadedVersion, '0.1.48', 'the existing local download is preserved');

  fake.downloadError = null;
  const recovered = await updater.updateNow('phone');
  assert.equal(recovered.accepted, true);
  assert.equal(recovered.state.downloadedVersion, '0.1.49');
  assert.deepEqual(events, ['prepare', 'record:0.1.49']);
  assert.equal(calls.quitAndInstall.length, 1);
});

test("a phone update does not install the cached release when the PC cannot check the feed", async () => {
  const { updater, fake, calls, events } = makeUpdater({ platform: 'win32' });
  updater.start();
  await updater.check('startup'); // PC has 0.1.48 ready. The phone separately offered 0.1.49.
  fake.latest = '0.1.49';
  fake.checkError = new Error('feed is unavailable');

  const failed = await updater.updateNow('phone');
  assert.equal(failed.accepted, false);
  assert.match(failed.reason, /feed is unavailable/);
  assert.equal(failed.state.phase, 'downloaded', 'the local installer remains available for an explicit restart');
  assert.equal(failed.state.downloadedVersion, '0.1.48');
  assert.equal(calls.quitAndInstall.length, 0);
  assert.deepEqual(events, [], 'the failed remote check must not drain the engine');

  fake.checkError = null;
  const recovered = await updater.updateNow('phone');
  assert.equal(recovered.accepted, true);
  assert.deepEqual(events, ['prepare', 'record:0.1.49']);
  assert.equal(calls.quitAndInstall.length, 1);
});

test('Windows constrained hardware postpones only background discovery', async () => {
  const { releaseStartupDelay, RUBATO_RELEASE_STARTUP_DELAY_MS } = await import('../overlay/apps/desktop/src/updates/RubatoReleaseUpdater.ts');
  const gib = 1024 ** 3;
  for (const [cores, ram] of [[4, 16], [8, 8]]) {
    assert.ok(releaseStartupDelay('win32', cores, ram * gib) > 180_000);
    assert.equal(releaseStartupDelay('darwin', cores, ram * gib), RUBATO_RELEASE_STARTUP_DELAY_MS);
  }
  assert.equal(releaseStartupDelay('win32', 8, 16 * gib), RUBATO_RELEASE_STARTUP_DELAY_MS);
  const { updater, calls, timers } = makeUpdater({ platform: 'win32' });
  updater.start();
  assert.equal(timers[0].ms, releaseStartupDelay('win32'));
  await updater.check('manual');
  assert.equal(calls.download, 1);
});

test('remote updates serialize atomic publication, coalesce download ticks and cancel stale progress', async (t) => {
  const { createRemoteStateWriter, REMOTE_UPDATER_STATE_FILE } = await import('../overlay/apps/desktop/src/updates/RubatoRemoteRestart.ts');
  const { mkdtemp, readdir, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const directory = await mkdtemp(path.join(tmpdir(), 'rb-updater-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const updates = [];
  const writer = createRemoteStateWriter(async (_, value) => updates.push(value.state), 10);
  const progress = (downloadPercent) => writer.publish({ phase: 'downloading', downloadPercent }, { directory });
  for (let i = 0; i <= 90; i++) progress(i);
  assert.equal(updates.length, 0);
  await new Promise(resolve => setTimeout(resolve, 30));
  await writer.settled();
  assert.deepEqual(updates.map(x => x.downloadPercent), [0, 90]);
  progress(99);
  writer.publish({ phase: 'downloaded' }, { directory });
  await new Promise(resolve => setTimeout(resolve, 30));
  await writer.settled();
  assert.deepEqual(updates.map(x => x.phase), ['downloading', 'downloading', 'downloaded']);
  const disk = createRemoteStateWriter();
  for (const phase of ['checking', 'available', 'downloading', 'downloaded']) disk.publish({ phase }, { directory });
  await disk.settled();
  assert.deepEqual(await readdir(directory), [REMOTE_UPDATER_STATE_FILE]);
  assert.equal(JSON.parse(await readFile(path.join(directory, REMOTE_UPDATER_STATE_FILE), 'utf8')).state.phase, 'downloaded');
});

test('a compatible Windows patch drains before activation and never calls NSIS', async () => {
  const { updater, events, calls, fake } = makeUpdater({ platform: 'win32', fastPatch: {
    effectiveVersion: '0.1.47',
    prepare: async version => ({ eligible: true, activate: async () => { events.push(`activate:${version}`); } }),
    relaunch: () => events.push('relaunch'),
  } });
  updater.start();
  assert.equal((await updater.check('manual')).phase, 'downloaded');
  assert.deepEqual(events, []);
  assert.equal((await updater.install('manual')).accepted, true);
  assert.deepEqual(events, ['prepare', 'record:0.1.48', 'activate:0.1.48', 'relaunch']);
  assert.equal(fake.autoInstallOnAppQuit, false);
  assert.equal(calls.download, 0);
  assert.deepEqual(calls.quitAndInstall, []);
});

test('effective version rejects an old cached NSIS and version checks against the shell', async () => {
  const { updater, fake, calls } = makeUpdater({ platform: 'win32', fastPatch: {
    effectiveVersion: '0.1.50', prepare: async () => ({ eligible: false, reason: 'incompatible' }),
  } });
  updater.start();
  assert.equal((await updater.check('manual')).phase, 'up-to-date');
  assert.equal(updater.getState().currentVersion, '0.1.50');
  fake.emit('update-downloaded', { version: '0.1.49' });
  assert.equal(updater.getState().downloadedVersion, null);
  assert.equal(fake.autoInstallOnAppQuit, false);
  assert.equal(calls.download, 0);
  fake.latest = '0.1.51';
  assert.equal((await updater.check('manual')).downloadedVersion, '0.1.51');
  assert.equal(fake.autoInstallOnAppQuit, true);
  assert.equal(calls.download, 1);
});

for (const failAt of ['prepare', 'activate']) test(`Windows ${failAt} failure falls back to NSIS`, async () => {
  const { updater, calls, fake, events } = makeUpdater({ platform: 'win32', fastPatch: {
    effectiveVersion: '0.1.47', prepare: async () => {
      if (failAt === 'prepare') throw new Error('network');
      return { eligible: true, activate: async () => { throw new Error('stale'); } };
    },
    relaunch: () => assert.fail('no relaunch'),
  } });
  updater.start();
  assert.equal((await updater.updateNow('phone')).accepted, true);
  assert.equal(calls.download, 1);
  assert.deepEqual(calls.quitAndInstall, [[true, true]]);
  assert.equal(fake.autoInstallOnAppQuit, true);
  assert.equal(events.includes('recover'), failAt === 'activate');
});

test('a newer fast patch disarms a previously downloaded NSIS, even during a refused restart', async () => {
  const { updater, fake, calls } = makeUpdater({ platform: 'win32', prepare: () => ({ allowed: false }), fastPatch: {
    effectiveVersion: '0.1.47', prepare: async version => version === '0.1.48' ? { eligible: false, reason: 'missing' } :
      { eligible: true, activate: async () => assert.fail('cannot activate during call') },
  } });
  updater.start();
  await updater.check('startup');
  assert.equal(fake.autoInstallOnAppQuit, true);
  fake.latest = '0.1.49';
  await updater.check('poll');
  assert.equal(fake.autoInstallOnAppQuit, false);
  fake.emit('update-downloaded', { version: '0.1.48' });
  assert.equal((await updater.install('manual')).accepted, false);
  assert.equal(updater.getState().downloadedVersion, '0.1.49');
  assert.equal(fake.autoInstallOnAppQuit, false);
  assert.equal(calls.download, 1);
});

test('installing the cached release during an offline feed check does not recover the engine while quitting', async () => {
  const { updater, fake, calls, events } = makeUpdater({
    // Give the feed error time to arrive while an install would be draining running work.
    prepare: async () => { await tick(); return { allowed: true }; },
  });
  updater.start();
  await updater.check('startup');
  fake.checkError = new Error('offline');
  const poll = updater.check('poll');
  assert.equal(updater.getState().phase, 'downloaded', 'Settings still offers the cached release');
  const install = updater.install('manual');
  await poll;
  const result = await install;
  assert.deepEqual({ accepted: result.accepted, phase: result.state.phase, events, quits: calls.quitAndInstall.length },
    { accepted: true, phase: 'installing', events: ['prepare', 'record:0.1.48'], quits: 1 });
});

test('a click on the cached release never silently installs a different release found by an outstanding check', async () => {
  const { updater, fake, calls, events } = makeUpdater();
  updater.start();
  await updater.check('startup');
  fake.latest = '0.1.49';
  const poll = updater.check('poll');
  const install = updater.install('manual');
  await poll;
  const result = await install;
  assert.deepEqual({ accepted: result.accepted, ready: updater.getState().downloadedVersion, events, quits: calls.quitAndInstall.length },
    { accepted: false, ready: '0.1.49', events: [], quits: 0 });
  assert.equal((await updater.install('manual')).accepted, true, 'the newly displayed release installs on the next click');
});

test('confirming an open menu prompt installs only the version named in that prompt', async () => {
  const { updater, fake, calls, events, record } = makeUpdater();
  updater.start();
  const shown = await updater.check('menu');
  fake.latest = '0.1.49';
  await updater.check('poll');
  assert.equal(shown.downloadedVersion, '0.1.48');
  assert.equal(updater.getState().downloadedVersion, '0.1.49');
  const stale = await updater.install('menu', shown.downloadedVersion);
  assert.equal(stale.accepted, false);
  assert.match(stale.reason, /ready release changed/i);
  assert.deepEqual(events, [], 'declining a stale confirmation must not drain the engine');
  assert.deepEqual(calls.quitAndInstall, []);
  const current = await updater.check('menu');
  assert.equal((await updater.install('menu', current.downloadedVersion)).accepted, true);
  assert.equal(record().targetVersion, '0.1.49');
  assert.equal(calls.quitAndInstall.length, 1);
});
