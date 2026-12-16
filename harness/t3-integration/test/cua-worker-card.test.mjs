import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { createBrowserMirrorService } from '../src/browser-mirror/service.mjs';

function desktopFixture(t, receipt = { stopped: true }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rubato-card-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const stops = [];
  const service = createBrowserMirrorService({ env: { HOME: home }, execFile: assert.fail, stopWorkerFn: async dir => {
    stops.push(dir);
    return receipt;
  } });
  function job(root) {
    const id = 'a'.repeat(32);
    const dir = join(home, '.rubato-pi', 'agent', root, 'thread-artifacts', 'research', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'job.json'), JSON.stringify({ dir, id, name: 'computer_use', backend: 'cua', pid: process.pid }));
    const progressPath = join(dir, 'progress.jsonl');
    writeFileSync(progressPath, '');
    return { dir, progressPath };
  }
  return { service, stops, job, home };
}

test('desktop card validates Pi and AGY jobs on disk even without a browser registration', async t => {
  const { job, service, stops } = desktopFixture(t);
  for (const root of ['sessions', 'agy-bridge-sessions']) {
    const entry = job(root);
    assert.equal(service.getWorkerProgress(entry).ok, true);
    assert.equal((await service.stopDesktopWorker(entry)).stopped, true);
    assert.equal(stops.at(-1), entry.dir);
    writeFileSync(join(entry.dir, 'worker-result.json'), JSON.stringify({ ok: true }));
    assert.equal(service.getWorkerProgress(entry).done, true);
    assert.equal((await service.stopDesktopWorker(entry)).ok, false);
  }
  assert.equal(stops.length, 2);
});

test('sibling roots, traversal and escaping symlinks cannot read desktop state or request a stop', async t => {
  const { job, service, stops, home } = desktopFixture(t);
  const bad = job('sessions-copy'), good = job('sessions');
  const link = join(home, '.rubato-pi', 'agent', 'sessions', 'linked');
  symlinkSync(bad.dir, link, 'junction');
  for (const progressPath of [bad.progressPath, join(link, 'progress.jsonl'),
    good.dir + sep + '..' + sep + 'a'.repeat(32) + sep + 'progress.jsonl']) {
    assert.equal(service.getWorkerProgress({ progressPath }).ok, false);
    assert.equal((await service.stopDesktopWorker({ progressPath })).ok, false);
  }
  assert.deepEqual(stops, []);
});

import { dispatchBrowserMirror } from '../overlay/apps/server/src/RubatoBrowserMirrorDispatch.ts';

test('route dispatch through the real mirror service never grants the bridge takeover authority', async t => {
  const { job, service, stops } = desktopFixture(t);
  const { dir, progressPath } = job('sessions');
  const id = 'a'.repeat(32);
  const registration = { id, backend: 'ego', workerDir: dir };
  const dispatch = (action, body, bridge = true) => dispatchBrowserMirror(service, action, body, bridge);
  assert.equal((await dispatch('session-start', registration)).ok, false);
  const record = join(dir, 'job.json');
  const browser = { id, dir, pid: process.pid, name: 'browser_agent', backend: 'ego' };
  rmSync(record);
  assert.equal((await dispatch('worker-progress', { progressPath })).ok, false);
  for (const bad of [{}, { ...browser, name: 'computer_use' }, { ...browser, backend: 'cua' }, { ...browser, id: 'other' }]) {
    writeFileSync(record, JSON.stringify(bad));
    assert.equal((await dispatch('session-start', registration)).ok, false);
    assert.equal((await dispatch('worker-progress', { progressPath })).ok, false);
  }
  writeFileSync(record, JSON.stringify(browser));
  assert.equal((await dispatch('session-start', registration)).ok, true);
  await assert.rejects(dispatch('input', { action: 'click' }), /Interactive/);
  await assert.rejects(dispatch('session-stop', { id, killBackend: true }), /Interactive/);
  await assert.rejects(dispatch('worker-stop', { progressPath }), /Interactive/);
  assert.equal((await dispatch('worker-stop', { progressPath }, false)).ok, false);
  writeFileSync(record, JSON.stringify({ ...browser, name: 'computer_use', backend: 'cua' }));
  assert.equal((await dispatch('input', { action: 'click', backend: 'ego' }, false)).ok, false);
  assert.deepEqual(stops, []);
  writeFileSync(record, JSON.stringify(browser));
  await dispatch('input', { action: 'click', backend: 'ego' }, false);
  assert.deepEqual(stops, [dir]);
  writeFileSync(record, JSON.stringify({ ...browser, backend: 'aside', sessionId: 'owned' }));
  assert.equal((await dispatch('session-start', { ...registration, backend: 'aside', asideSessionId: 'wrong' })).ok, true);
  assert.equal((await dispatch('session-stop', { id, killBackend: true }, false)).ok, false);
});

test('desktop errors follow the requesting UI language, not the server locale', async t => {
  const { service } = desktopFixture(t);
  for (const [locale, message] of [['ko', /컴퓨터 제어/], ['en', /desktop job/]]) {
    const result = await dispatchBrowserMirror(service, 'worker-stop', { locale }, false);
    assert.match(result.error, message);
  }
});

test('mirror Stop refuses takeover if a provider survives the worker receipt', async t => {
  const { service, job } = desktopFixture(t, { stopped: true, shutdownConfirmed: false });
  const result = await service.stopDesktopWorker({ ...job('sessions'), locale: 'en' });
  assert.equal(result.ok, false);
  assert.equal(result.shutdownConfirmed, false);
  assert.match(result.error, /do not take over/i);
});
