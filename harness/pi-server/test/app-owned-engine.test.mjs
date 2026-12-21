// The packaged desktop app owns its engine (desktop RubatoEngineLifecycle.ts). Two halves are
// checked here: nothing else starts a second engine for that profile (discovery waits instead),
// and the engine the app starts with --supervised stops over the IPC channel, which is how the
// app drains it on Windows too, and stops on its own when the app is gone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureProfileEngine } from '../src/discovery.mjs';
import { serveProfile } from '../src/profile-server.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('with the app owning the engine, discovery starts nothing and waits for the app\'s engine', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-ao-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent');
  const descriptorPath = path.join(agentDir, 'server', 'connection.json');
  const env = { ...process.env, HOME: root, RUBATO_ENGINE_OWNER: 'app' };
  let asked = 0;
  const launchd = { manages: () => { asked++; return true; }, kickstart: async () => { asked++; return true; } };
  const nodeBin = path.join(root, 'must-not-run');
  await assert.rejects(ensureProfileEngine({ descriptorPath, env, nodeBin, runtimeRoot: null, timeoutMs: 600, launchd }),
    /app's engine did not come up/);
  assert.equal(asked, 0, 'launchd was asked to start an engine');
  assert.equal(existsSync(path.join(agentDir, 'server', 'owner.lock')), false, 'an engine was started');

  // The app's engine comes up while discovery waits: discovery attaches to it.
  const waiting = ensureProfileEngine({ descriptorPath, env, nodeBin, runtimeRoot: null, timeoutMs: 10_000, launchd });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const server = await serveProfile({ agentDir, workerFactory() { throw new Error('no SDK actors'); } });
  t.after(() => server.close());
  const descriptor = await waiting;
  assert.equal(descriptor.serverId, server.descriptor.serverId);
});

test('with the app owning the engine, discovery waits past a stale runtimeRoot until the expected runtime comes up', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-ao-stale-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent');
  const oldRuntime = path.join(root, 'rt-old');
  const newRuntime = path.join(root, 'rt-new');
  const { mkdir, realpath, writeFile } = await import('node:fs/promises');
  const { createServer } = await import('node:net');
  await Promise.all([
    mkdir(path.join(agentDir, 'server'), { recursive: true }),
    mkdir(oldRuntime, { recursive: true }),
    mkdir(newRuntime, { recursive: true }),
  ]);
  const [realOld, realNew] = await Promise.all([realpath(oldRuntime), realpath(newRuntime)]);
  const descriptorPath = path.join(agentDir, 'server', 'connection.json');
  const env = { ...process.env, HOME: root, RUBATO_ENGINE_OWNER: 'app' };
  const launchd = { manages: () => false, kickstart: async () => false };
  const nodeBin = path.join(root, 'must-not-run');

  const listen = async (sockPath) => {
    const srv = createServer();
    await new Promise((resolve, reject) => srv.listen(sockPath, resolve).once('error', reject));
    t.after(() => new Promise((resolve) => srv.close(() => resolve())));
    return srv;
  };
  const staleSock = path.join(root, 'stale.sock');
  const freshSock = path.join(root, 'fresh.sock');
  await listen(staleSock);
  await writeFile(descriptorPath, JSON.stringify({
    version: 1,
    serverId: 'stale-srv',
    socketPath: staleSock,
    runtimeRoot: realOld,
    pid: process.pid,
    token: 'tok-old',
  }));

  const waiting = ensureProfileEngine({ descriptorPath, env, nodeBin, runtimeRoot: newRuntime, timeoutMs: 10_000, launchd });
  await new Promise((resolve) => setTimeout(resolve, 250));
  await listen(freshSock);
  await writeFile(descriptorPath, JSON.stringify({
    version: 1,
    serverId: 'fresh-srv',
    socketPath: freshSock,
    runtimeRoot: realNew,
    pid: process.pid,
    token: 'tok-new',
  }));

  const descriptor = await waiting;
  assert.equal(descriptor.serverId, 'fresh-srv');
  assert.equal(descriptor.runtimeRoot, realNew);
});

function startSupervised(root) {
  const agentDir = path.join(root, 'agent');
  const child = spawn(process.execPath, [cli, '--agent-dir', agentDir, '--supervised'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, HOME: root, RUBATO_STOCK_ENGINE_DIR: path.join(root, 'no-engine') },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`engine did not start\n${output}`)), 20_000);
    child.stdout.on('data', () => { if (output.includes('"descriptorPath"')) { clearTimeout(timer); resolve(); } });
  });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { child, agentDir, ready, exited, output: () => output };
}

async function within(promise, ms, child) {
  const result = await Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('still running'), ms).unref())]);
  if (result === 'still running') child.kill('SIGKILL');
  return result;
}

test('a supervised engine stops cleanly when its app asks over IPC', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-sv-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const engine = startSupervised(root);
  await engine.ready;
  assert.equal(engine.child.send({ type: 'rubato:engine-stop', now: false }), true);
  const result = await within(engine.exited, 15_000, engine.child);
  assert.notEqual(result, 'still running', `engine ignored the stop message\n${engine.output()}`);
  assert.equal(result.code, 0, engine.output());
  assert.equal(existsSync(path.join(engine.agentDir, 'server', 'owner.lock')), false, 'profile lock was left behind');
});

test('a supervised engine stops on its own when its app goes away', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-sg-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const engine = startSupervised(root);
  await engine.ready;
  engine.child.disconnect();
  const result = await within(engine.exited, 15_000, engine.child);
  assert.notEqual(result, 'still running', `engine outlived its app\n${engine.output()}`);
  assert.equal(result.code, 0, engine.output());
});

test('other messages on the channel do not stop the engine', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-so-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const engine = startSupervised(root);
  await engine.ready;
  engine.child.send({ type: 'something-else' });
  const result = await within(engine.exited, 1_000, { kill: () => {} });
  assert.equal(result, 'still running', 'an unrelated message stopped the engine');
  engine.child.send({ type: 'rubato:engine-stop', now: true });
  const stopped = await within(engine.exited, 15_000, engine.child);
  assert.equal(stopped.code, 0, engine.output());
});
