import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { announceUnloadOnDispose, appendFreshCompanionWindow, loadHostedRuntime, workerEnv } from '../src/hosted-runtime.mjs';
import { COMPANION_ROLE } from '../../companion/companion.mjs';
import { resolveRole } from '../../rubato-pi/src/role-contract.mjs';
import { serveProfile } from '../src/profile-server.mjs';
import { RpcWorker } from '../src/rpc-worker.mjs';

test('incomplete engine CLI never implicitly opens the normal profile', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'rb-engine-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await assert.rejects(promisify(execFile)(process.execPath,
    [fileURLToPath(new URL('../src/cli.mjs', import.meta.url)), '--runtime-root', '/candidate'],
    { env: { HOME: home, PATH: process.env.PATH } }), error => {
    assert.match(error.stderr, /requires an explicit --agent-dir/);
    return error.code === 1;
  });
  await assert.rejects(access(path.join(home, '.rubato')), { code: 'ENOENT' });
});

test('hosted runtime requires absolute identity before loading any agent code', async () => {
  await assert.rejects(loadHostedRuntime({ runtimeRoot: 'relative', agentDir: '/profile' }), /absolute/);
  await assert.rejects(loadHostedRuntime({ runtimeRoot: '/build', agentDir: 'relative' }), /absolute/);
});

test('hosted worker dispose delegates to the original cleanup with reason unload, not quit', async () => {
  const calls = [];
  const runtime = { session: {}, async dispose(reason = 'quit') { calls.push({ self: this, reason }); return 'cleaned'; } };
  assert.equal(announceUnloadOnDispose(runtime), runtime);
  const once = runtime.dispose;
  assert.equal(announceUnloadOnDispose(runtime).dispose, once, 'a second announce keeps the same dispose');
  assert.equal(await runtime.dispose(), 'cleaned');
  assert.equal(await runtime.dispose(), 'cleaned', 'repeat disposal reaches the original each time');
  assert.deepEqual(calls.map(call => call.reason), ['unload', 'unload']);
  assert.ok(calls.every(call => call.self === runtime), 'the original runs with its own this');
  // The CLI cursor owns its own lifecycle and must keep it.
  const cursor = { lifecycle: {}, dispose: async () => 'cursor' };
  assert.equal(announceUnloadOnDispose(cursor).dispose, cursor.dispose);
});

test('failed engine selection releases the profile owner rather than blocking recovery', async t => {
  const agentDir = await mkdtemp(path.join(tmpdir(), 'rb-engine-failed-'));
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  await assert.rejects(serveProfile({ agentDir, runtimeRoot: path.join(agentDir, 'missing-build') }), { code: 'ENOENT' });
  const cliPath = fileURLToPath(new URL('./fixtures/rpc.mjs', import.meta.url));
  const recovered = await serveProfile({ agentDir, workerFactory: metadata => new RpcWorker(metadata, { cliPath }) });
  await recovered.close();
});

test("the companion's conversation runs under the companion role, and every other keeps its creator's", () => {
  const base = { HOME: '/home', RUBATO_PI_ROLE: 'lead' };
  assert.equal(resolveRole({ env: workerEnv({ companion: true }, undefined, base) }), COMPANION_ROLE);
  assert.equal(resolveRole({ env: workerEnv({ companion: true }, { env: { RUBATO_PI_ROLE: 'owner' } }, base) }), COMPANION_ROLE);
  assert.equal(resolveRole({ env: workerEnv({}, undefined, base) }), 'lead');
  assert.equal(workerEnv({}, { env: { A: '1' } }, base).A, '1');
  assert.equal(base.RUBATO_PI_ROLE, 'lead', 'the engine environment is never written');
});

test('appendFreshCompanionWindow records a new-window compaction at the current leaf and refreshes live context', () => {
  const branch = [
    { type: 'message', id: 'm1', message: { role: 'user', content: 'hi' } },
    { type: 'compaction', id: 'c1', details: { source: 'new-window', window: 2 } },
    { type: 'custom', id: 'sel1', customType: 'rubato.companion-model', data: { instanceId: 'main', model: 'gemini-4-neon-high' } },
  ];
  const appended = [];
  let refreshed = 0;
  const session = {
    sessionManager: {
      getBranch: () => branch,
      getLeafId: () => 'sel1',
      appendCompaction: (summary, firstKeptEntryId, tokensBefore, details, fromHook) => {
        appended.push({ summary, firstKeptEntryId, tokensBefore, details, fromHook });
        return 'c2';
      },
      buildSessionContext: () => ({ messages: [] }),
    },
    _refreshFinalizedContext: () => { refreshed += 1; },
  };
  const cut = appendFreshCompanionWindow(session);
  assert.deepEqual(cut, { id: 'c2', window: 3, firstKeptEntryId: 'sel1' });
  assert.deepEqual(appended, [{
    summary: '',
    firstKeptEntryId: 'sel1',
    tokensBefore: 0,
    details: { source: 'new-window', window: 3 },
    fromHook: true,
  }]);
  assert.equal(refreshed, 1);
});
