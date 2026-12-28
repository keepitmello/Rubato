import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lockOwnerState, ownerLockPath, ownerPidPath, reapDeadProfileLock } from '../src/profile-server.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const preload = fileURLToPath(new URL('./fixtures/sigterm-at-listen.mjs', import.meta.url));

// A restart sends SIGTERM as soon as the socket answers. Before the engine had finished
// starting, the lock library took that signal for an unhandled one: it deleted the profile
// lock while the engine kept serving, and the engine only went down when its next lock
// refresh (5 s later) found the lock gone — or never, when a second copy of that library was
// loaded, and the restart timed out.
test('a SIGTERM that arrives while the engine is still starting shuts it down and frees the profile', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-cli-signal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent');
  const child = spawn(process.execPath, ['--import', preload, cli, '--agent-dir', agentDir], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: root, RUBATO_STOCK_ENGINE_DIR: path.join(root, 'no-engine') },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const started = Date.now();
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const timeout = new Promise((resolve) => setTimeout(() => resolve('still running'), 15000).unref());
  const result = await Promise.race([exited, timeout]);
  if (result === 'still running') child.kill('SIGKILL');
  assert.notEqual(result, 'still running', `engine ignored the SIGTERM it got while starting\n${output}`);
  assert.equal(result.code, 0, output);
  assert.ok(Date.now() - started < 3000, `shutdown took ${Date.now() - started} ms; it waited for the lock refresh\n${output}`);
  assert.doesNotMatch(output, /owner\.lock|compromised/i, 'the lock was taken from a running engine');
  assert.equal(existsSync(path.join(agentDir, 'server', 'owner.lock')), false, 'profile lock was left behind');
  assert.equal(existsSync(path.join(agentDir, 'server', 'pi.sock')), false, 'socket was left behind');
});

test('lockOwnerState requires matching lock identity before trusting owner.pid on Windows', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-lock-owner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent');
  const lockPath = ownerLockPath(agentDir);
  await mkdir(lockPath, { recursive: true });

  // Missing owner.pid on Windows must never fall back to POSIX pgrep/ps and steal a live lock.
  assert.equal(lockOwnerState(agentDir, { platform: 'win32', listener: () => undefined }), 'unknown');
  assert.equal(lockOwnerState(agentDir, { platform: 'darwin', listener: () => undefined }), 'dead');
  assert.equal(lockOwnerState(agentDir, { platform: 'darwin', listener: () => 4242 }), 'alive');

  // Legacy plain-integer or mismatched-identity owner.pid (e.g. leftover dead PID after a new
  // engine acquired a fresh owner.lock) must NEVER classify the new live lock as dead on Windows.
  await writeFile(ownerPidPath(agentDir), '999999\n');
  assert.equal(lockOwnerState(agentDir, { platform: 'win32', pidAlive: () => false }), 'unknown');

  await writeFile(ownerPidPath(agentDir), JSON.stringify({ pid: 999999, lockIno: '0', lockBirthNs: '0' }) + '\n');
  assert.equal(lockOwnerState(agentDir, { platform: 'win32', pidAlive: () => false }), 'unknown');

  // Only an owner.pid bound to this exact owner.lock instance authorizes dead-lock classification.
  const st = await stat(lockPath, { bigint: true });
  const bound = JSON.stringify({ pid: 999999, lockIno: st.ino.toString(), lockBirthNs: st.birthtimeNs.toString() }) + '\n';
  await writeFile(ownerPidPath(agentDir), bound);
  assert.equal(lockOwnerState(agentDir, { platform: 'win32', pidAlive: () => true }), 'alive');
  assert.equal(lockOwnerState(agentDir, { platform: 'win32', pidAlive: () => false }), 'dead');
});

test('reapDeadProfileLock serializes takeover and refuses to reap a replaced live lock', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-lock-reap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent');
  const lockPath = ownerLockPath(agentDir);
  const guardPath = path.join(agentDir, 'server', 'owner.takeover.lock');
  await mkdir(lockPath, { recursive: true });
  const st = await stat(lockPath, { bigint: true });
  await writeFile(ownerPidPath(agentDir), JSON.stringify({
    pid: 999999,
    lockIno: st.ino.toString(),
    lockBirthNs: st.birthtimeNs.toString(),
  }) + '\n');

  // Concurrent waiter already holding the takeover guard blocks a second reaper.
  await mkdir(guardPath);
  assert.equal(reapDeadProfileLock(agentDir, { platform: 'win32', pidAlive: () => false }), false);
  assert.equal(existsSync(lockPath), true);

  // Once the guard clears, a dead bound lock is reaped and the guard is removed.
  await rm(guardPath, { recursive: true, force: true });
  assert.equal(reapDeadProfileLock(agentDir, { platform: 'win32', pidAlive: () => false }), true);
  assert.equal(existsSync(lockPath), false);
  assert.equal(existsSync(ownerPidPath(agentDir)), false);
  assert.equal(existsSync(guardPath), false);

  // A freshly acquired lock whose owner.pid is not bound yet is never reaped on Windows.
  await mkdir(lockPath, { recursive: true });
  assert.equal(reapDeadProfileLock(agentDir, { platform: 'win32', pidAlive: () => false }), false);
  assert.equal(existsSync(lockPath), true);
});
