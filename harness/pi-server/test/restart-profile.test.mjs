import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { restartProfileEngine, restartSucceeded, reportRestart } from '../../scripts/restart-profile-engine.mjs';
import { ensureProfileEngine, socketAlive } from '../src/discovery.mjs';
import { SessionClient } from '../src/client.mjs';

const helper = fileURLToPath(new URL('../../scripts/restart-profile-engine.mjs', import.meta.url));
function runHelper(descriptorPath) {
  return spawnSync(process.execPath, [helper, descriptorPath], { encoding: 'utf8' });
}

test('SIGTERM of a spawned profile engine releases the socket; the next client respawns the same identity', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-restart-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const descriptorPath = path.join(root, 'server', 'connection.json');
  const env = { ...process.env, HOME: root, RUBATO_STOCK_ENGINE_DIR: path.join(root, 'no-engine') };
  const first = await ensureProfileEngine({ descriptorPath, runtimeRoot: null, env, timeoutMs: 20000 });
  t.after(async () => {
    const again = await restartProfileEngine({ descriptorPath, waitMs: 4000 }).catch(() => {});
    if (again?.pid) try { process.kill(again.pid, 'SIGTERM'); } catch {}
  });
  assert.equal(await socketAlive(first.socketPath), true);
  const client = await new SessionClient(first).connect();
  const created = await client.create({ cwd: root, title: 'Keep' });
  await client.close();
  const result = await restartProfileEngine({ descriptorPath, waitMs: 8000 });
  assert.equal(result.restarted, true, JSON.stringify(result));
  assert.equal(await socketAlive(first.socketPath), false);
  const second = await ensureProfileEngine({ descriptorPath, runtimeRoot: null, env, timeoutMs: 20000 });
  assert.equal(second.serverId, first.serverId);
  const resumed = await new SessionClient(second).connect();
  t.after(() => resumed.close());
  assert.equal((await resumed.list()).some((item) => item.sessionId === created.sessionId), true);
  await restartProfileEngine({ descriptorPath, waitMs: 4000 });
});

test('a restart that handed work over starts the next engine at once', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-restart-handover-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const descriptorPath = path.join(root, 'server', 'connection.json');
  const env = { ...process.env, HOME: root, RUBATO_STOCK_ENGINE_DIR: path.join(root, 'no-engine') };
  await ensureProfileEngine({ descriptorPath, runtimeRoot: null, env, timeoutMs: 20000 });
  // What a draining engine leaves for the next one (drain.mjs).
  await writeFile(path.join(root, 'server', 'resume.json'), JSON.stringify({ version: 1, writtenAt: Date.now(), sessions: [] }));
  const started = [];
  const result = await restartProfileEngine({ descriptorPath, waitMs: 8000, startEngine: async (target) => { started.push(target); } });
  assert.equal(result.restarted, true, JSON.stringify(result));
  assert.equal(result.handedOver, true);
  assert.deepEqual(started, [descriptorPath]);
});

// An engine still finishing running work after the stop (drain.mjs) gets a second stop when the
// person asks for the restart now; that one ends its wait.
test('a restart cut short sends the second stop that ends the engine\'s wait', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-restart-now-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const server = path.join(root, 'server');
  await mkdir(server, { recursive: true });
  const socketPath = path.join(server, 'pi.sock');
  const descriptorPath = path.join(server, 'connection.json');
  await writeFile(descriptorPath, JSON.stringify({ version: 1, serverId: 'x', socketPath }));
  // Named like the engine so the pid lookup finds it: it ignores the first stop, as a drain does.
  const fake = path.join(root, 'fake', 'cli.mjs');
  await mkdir(path.dirname(fake), { recursive: true });
  await writeFile(fake, `import net from 'node:net';
let stops = 0;
const server = net.createServer((socket) => socket.end()).listen(${JSON.stringify(socketPath)});
process.on('SIGTERM', () => { stops += 1; if (stops === 2) server.close(() => process.exit(0)); });`);
  const child = spawn(process.execPath, [fake, '--agent-dir', root], { stdio: 'ignore' });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  for (let i = 0; i < 100 && !(await socketAlive(socketPath)); i++) await new Promise((r) => setTimeout(r, 20));
  const seen = [];
  let asked = false;
  setTimeout(() => { asked = true; }, 300);
  const result = await restartProfileEngine({ descriptorPath, waitMs: 8000, startEngine: async () => {},
    onDraining: async () => { seen.push('draining'); }, cutShort: async () => asked });
  assert.equal(result.restarted, true, JSON.stringify(result));
  assert.equal(result.cut, true);
  assert.deepEqual(seen, ['draining']);
});

test('restart is a no-op when no profile engine is listening', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-restart-none-'));
  const descriptorPath = path.join(root, 'server', 'connection.json');
  const result = await restartProfileEngine({ descriptorPath });
  assert.equal(result.restarted, false);
  assert.equal(result.reason, 'missing');
  const cli = runHelper(descriptorPath);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.trim(), 'missing');
  await rm(root, { force: true, recursive: true });
});

test('a stale descriptor with a dead socket reports dead, not a successful restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-restart-dead-'));
  const serverDir = path.join(root, 'server');
  await mkdir(serverDir, { recursive: true });
  const socketPath = path.join(serverDir, 'pi.sock');
  const descriptorPath = path.join(serverDir, 'connection.json');
  await writeFile(descriptorPath, JSON.stringify({ version: 1, serverId: 'stale', socketPath }) + '\n');
  const result = await restartProfileEngine({ descriptorPath });
  assert.equal(result.restarted, false);
  assert.equal(result.reason, 'dead');
  const cli = runHelper(descriptorPath);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.trim(), 'dead');
  await rm(root, { force: true, recursive: true });
});

// The app starts its engine as `cli.mjs --supervised`, which the pid lookup cannot match. On
// 2026-12-09/10 a live engine without a pid counted as "not hosting", so a conversation rebuilt
// the engine it ran on. A live socket whose pid is unknown must count as hosting.
test('a live engine whose pid cannot be found counts as hosting the caller', async (t) => {
  const { createServer } = await import('node:net');
  const { profileEngineHostsCaller } = await import('../../scripts/restart-profile-engine.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'rb-hosted-nopid-'));
  const serverDir = path.join(root, 'server');
  await mkdir(serverDir, { recursive: true });
  const socketPath = path.join(serverDir, 'pi.sock');
  const descriptorPath = path.join(serverDir, 'connection.json');
  await writeFile(descriptorPath, JSON.stringify({ version: 1, serverId: 'supervised', socketPath }) + '\n');
  const server = createServer((socket) => socket.end());
  await new Promise((resolve) => server.listen(socketPath, resolve));
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await rm(root, { force: true, recursive: true }); });

  assert.equal(await profileEngineHostsCaller({ descriptorPath, findPid: () => undefined, ancestors: () => new Set() }), true);
  assert.equal(await profileEngineHostsCaller({ descriptorPath, findPid: () => 4242, ancestors: () => new Set() }), false,
    'a found pid that is not an ancestor is still not hosting');
  assert.equal(await profileEngineHostsCaller({ descriptorPath, findPid: () => 4242, ancestors: () => new Set([4242]) }), true);
});

// A build that replaces the install restarts a real (scratch) profile engine onto it, and refuses
// to when the command runs inside a conversation that engine hosts.
test('a rebuild through build-active-engine restarts the live profile engine; a hosted caller is refused', async (t) => {
  const { buildActiveEngine } = await import('../../scripts/build-active-engine.mjs');
  const { HOSTED_EXIT, replaceLiveEngine } = await import('../../scripts/replace-live-engine.mjs');
  const { profileEngineHostsCaller } = await import('../../scripts/restart-profile-engine.mjs');
  const { listenerPid } = await import('../../scripts/profile-engine-pid.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'rb-rebuild-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const descriptorPath = path.join(root, 'server', 'connection.json');
  const env = { ...process.env, HOME: root, RUBATO_PI_CODING_AGENT_DIR: root, RUBATO_STOCK_ENGINE_DIR: path.join(root, 'no-engine') };
  for (const name of ['SENPI_CODING_AGENT_DIR', 'PI_CODING_AGENT_DIR', 'RUBATO_PROFILE_RESTART_OWNER']) delete env[name];
  const first = await ensureProfileEngine({ descriptorPath, runtimeRoot: null, env, timeoutMs: 20000 });
  t.after(async () => { await restartProfileEngine({ descriptorPath, waitMs: 4000 }).catch(() => {}); });
  const pid = listenerPid(root);
  assert.ok(pid, 'the scratch engine has a pid');

  assert.equal(await profileEngineHostsCaller({ descriptorPath }), false, 'this test is not a conversation of that engine');
  assert.equal(await profileEngineHostsCaller({ descriptorPath, ancestors: () => new Set([pid]) }), true);
  let builds = 0;
  const hosted = await replaceLiveEngine({ env, replace: async () => { builds += 1; }, stderr: { write() {} },
    hostsCaller: () => profileEngineHostsCaller({ descriptorPath, ancestors: () => new Set([pid]) }) });
  assert.equal(hosted, HOSTED_EXIT);
  assert.equal(builds, 0);
  assert.equal(await socketAlive(first.socketPath), true, 'a refused build leaves the engine alone');

  const repo = path.join(root, 'repo');
  await mkdir(repo);
  const code = await buildActiveEngine({ env, repoRoot: repo, args: ['--force'], startSpeedData: () => {},
    update: async () => { builds += 1; } });
  assert.equal(code, 0);
  assert.equal(builds, 1);
  assert.equal(await socketAlive(first.socketPath), false, 'the engine running the old build is gone');
  const second = await ensureProfileEngine({ descriptorPath, runtimeRoot: null, env, timeoutMs: 20000 });
  assert.equal(await socketAlive(second.socketPath), true, 'the next client starts it again');
  // Stop the respawned scratch engine before the directory goes; the after-hook above runs too late.
  const stopped = await restartProfileEngine({ descriptorPath, waitMs: 8000 });
  assert.equal(stopped.restarted, true, JSON.stringify(stopped));
});

// An engine with running conversations closes its socket before it has closed them and let go of
// the profile lock. The next engine cannot serve before that, so the restart waits for the old
// process to end before it starts (or, under launchd, asks for) the next one.
async function slowClosingEngine(t, closeMs) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-slow-'));
  const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/slow-close/cli.mjs', import.meta.url)),
    '--agent-dir', root, '--close-ms', String(closeMs)], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(async () => { try { child.kill('SIGKILL'); } catch {} await rm(root, { force: true, recursive: true }); });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  // What a draining engine leaves for the next one (drain.mjs).
  await writeFile(path.join(root, 'server', 'resume.json'), JSON.stringify({ version: 1, writtenAt: Date.now(), sessions: [] }));
  return { child, descriptorPath: path.join(root, 'server', 'connection.json') };
}
// An ended child the test has not collected yet is a zombie: ended, though kill(pid, 0) still finds it.
const processAlive = (pid) => {
  const stat = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
  return stat !== '' && !stat.startsWith('Z');
};

test('a restart waits for the old engine to end, not just its socket, before it starts the next one', async (t) => {
  const { child, descriptorPath } = await slowClosingEngine(t, 1500);
  const started = [];
  const result = await restartProfileEngine({ descriptorPath, waitMs: 500, closeWaitMs: 10_000, pollMs: 20,
    startEngine: async () => { started.push(processAlive(child.pid)); } });
  assert.equal(result.restarted, true, JSON.stringify(result));
  assert.equal(result.pid, child.pid);
  assert.equal(result.resumeError, undefined);
  assert.deepEqual(started, [false], 'the next engine was started once, after the old one had ended');
});

test('an engine that never ends after closing its socket is a timeout, not a restart', async (t) => {
  const { child, descriptorPath } = await slowClosingEngine(t, 60_000);
  const started = [];
  const result = await restartProfileEngine({ descriptorPath, waitMs: 200, closeWaitMs: 500, pollMs: 20,
    startEngine: async () => { started.push(true); } });
  assert.deepEqual([result.restarted, result.reason, result.pid], [false, 'timeout', child.pid]);
  assert.deepEqual(started, []);
});

test('a retry while the old engine is already closing is not reported as dead', async (t) => {
  const { child, descriptorPath } = await slowClosingEngine(t, 1000);
  child.kill('SIGTERM');
  const socket = path.join(path.dirname(descriptorPath), 'pi.sock');
  for (let i = 0; i < 100 && await socketAlive(socket); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await socketAlive(socket), false);
  const result = await restartProfileEngine({ descriptorPath, waitMs: 500, closeWaitMs: 5000,
    startEngine: async () => { assert.equal(processAlive(child.pid), false); } });
  assert.equal(result.restarted, true, JSON.stringify(result));
  assert.equal(result.pid, child.pid);
});

test('failure to start the replacement engine is a failed restart, not a success with a warning', async (t) => {
  const { descriptorPath } = await slowClosingEngine(t, 100);
  const result = await restartProfileEngine({ descriptorPath, waitMs: 500, closeWaitMs: 5000,
    startEngine: async () => { throw new Error('replacement unavailable'); } });
  assert.equal(result.restarted, false);
  assert.equal(restartSucceeded(result), false);
  let note = '';
  assert.equal(reportRestart(result, { write(text) { note += text; } }), 'start-failed');
  assert.match(note, /재시작이 완료되지 않았습니다.*replacement unavailable/);
});

test('`rubato restart` over an engine still closing its conversations: the restart reports success and the hub step finds the next engine', async (t) => {
  // The two steps `rubato restart` runs (rubato-pi.sh): the restart helper, then the hub helper,
  // whose first move is ensureProfileEngine. A temp HOME with no engine build: nothing reaches launchd.
  const { child, descriptorPath } = await slowClosingEngine(t, 2500);
  const root = path.dirname(path.dirname(descriptorPath));
  const env = { ...process.env, HOME: root, RUBATO_STOCK_ENGINE_DIR: path.join(root, 'no-engine') };
  const { serverId } = JSON.parse(await (await import('node:fs/promises')).readFile(descriptorPath, 'utf8'));
  const helper = fileURLToPath(new URL('../../scripts/restart-profile-engine.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [helper, descriptorPath], { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'restarted');
  assert.doesNotMatch(run.stderr, /새 엔진을 바로 띄우지 못했습니다|did not start/);
  assert.equal(processAlive(child.pid), false);
  const next = await ensureProfileEngine({ descriptorPath, env, runtimeRoot: null, timeoutMs: 20_000 });
  t.after(async () => { await restartProfileEngine({ descriptorPath, waitMs: 4000 }).catch(() => {}); });
  assert.equal(await socketAlive(next.socketPath), true);
  assert.equal(next.serverId, serverId, 'the next engine keeps the profile identity');
});
