import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { createBrowserMirrorService } from '../src/browser-mirror/service.mjs';

function desktopFixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'rubato-card-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const stops = [];
  const service = createBrowserMirrorService({ env: { HOME: home }, stopWorkerFn: async dir => {
    stops.push(dir);
    return { stopped: true };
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
