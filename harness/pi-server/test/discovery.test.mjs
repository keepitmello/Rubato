import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { ensureProfileEngine, isConversationLaunch, socketAlive } from '../src/discovery.mjs';
import { perfProfile } from '../../rubato-pi/src/perf-profile.mjs';
import lockfile from 'proper-lockfile';
import { serveProfile } from '../src/profile-server.mjs';

test('slow boot keeps the owner heartbeat and tolerates delayed pipe connections', async t => {
  for (const [platform, mode, stale, timeout] of [['win32', 'normal', 60000, 5000],
    ['linux', 'constrained', 60000, 5000], ['darwin', 'normal', 30000, 3000]]) {
    const profile = perfProfile({ platform, env: { RUBATO_PERF_PROFILE: mode } });
    assert.equal(profile.ownerStaleMs, stale);
    assert.equal(profile.socketTimeoutMs, timeout);
  }
  const root = await mkdtemp(path.join(tmpdir(), 'rb-slow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const lock = t.mock.method(lockfile, 'lock');
  const server = await serveProfile({ agentDir: root, workerFactory() { throw new Error('unexpected worker'); } });
  try {
    const options = lock.mock.calls[0].arguments[1];
    assert.equal(options.stale, perfProfile().ownerStaleMs);
    assert.equal(options.update, 5000);
  } finally { await server.close(); }
  for (const timeoutMs of [undefined, 10]) {
    const socket = new EventEmitter();
    socket.destroy = t.mock.fn();
    socket.setTimeout = (ms, expire) => {
      assert.equal(ms, timeoutMs ?? perfProfile().socketTimeoutMs);
      if (ms <= 1500) expire();
      socket.emit('connect');
      expire();
    };
    assert.equal(await socketAlive('pipe', { open: () => socket, timeoutMs }), timeoutMs === undefined);
    assert.equal(socket.destroy.mock.callCount(), 1);
  }
});

test('CLI maintenance remains one-shot; all conversation modes share the engine', () => {
  for (const args of [[], ['hello'], ['-p', 'hi'], ['--mode', 'rpc'], ['--mode', 'json'], ['--', '--help']]) assert.equal(isConversationLaunch(args), true);
  for (const args of [['auth', 'status'], ['update'], ['config'], ['-h'], ['--help'], ['--list-models=foo'], ['--export', 'a']]) assert.equal(isConversationLaunch(args), false);
});
test('live legacy engine is reused by GUI and never silently replaced by a shared CLI', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-discovery-'));
  const server = await serveProfile({ agentDir: root, workerFactory() { throw new Error('Discovery must not open SDK actors'); } });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const options = { descriptorPath: server.descriptorPath, runtimeRoot: null };
  const [a, b] = await Promise.all([ensureProfileEngine(options), ensureProfileEngine(options)]);
  assert.equal(a.serverId, b.serverId);
  await assert.rejects(ensureProfileEngine({ ...options, requireTerminal: true }), /No second engine was started/);
  assert.equal(server.host.metrics.runtimeStarts, 0);
});

test('app-owned timeout recovers a prior failed boot but not a failure before a healthy descriptor', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'logs'));
  const log = path.join(root, 'logs', 'pi-server.log');
  const options = { descriptorPath: path.join(root, 'server', 'connection.json'), runtimeRoot: null,
    env: { RUBATO_ENGINE_OWNER: 'app' }, timeoutMs: 0 };
  const healthy = 'rubato-pi-server: obsolete\n{"version":1,"serverId":"healthy"}\n';
  const failure = 'rubato-pi-server: Candidate stage payload hash mismatch: worker.mjs';
  await writeFile(log, `${healthy}${failure}\n${'noise\n'.repeat(200)}`);
  await assert.rejects(ensureProfileEngine(options), { message: `The Rubato app's engine did not come up\n${failure}` });
  await writeFile(log, healthy);
  await assert.rejects(ensureProfileEngine(options), { message: "The Rubato app's engine did not come up" });
});
