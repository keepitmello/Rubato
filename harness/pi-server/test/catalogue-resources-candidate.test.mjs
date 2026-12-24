// The hosted runtime binds one profile per process. Exercise registration in
// its own production-mode profile, separate from live session tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { loadHostedRuntime } from '../src/hosted-runtime.mjs';
import { ensureSessionDefaults } from '../../rubato-pi/src/session-defaults.mjs';

test('production catalogue registration leaves no pollers or TCP warmups', { skip: !process.env.RUBATO_TEST_CANDIDATE }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'catalogue-resources-'));
  const agentDir = path.join(home, 'agent');
  await mkdir(agentDir);
  const prompt = path.join(home, 'prompt.md');
  await writeFile(prompt, 'test');
  const original = process.env;
  const { PATH, SystemRoot, RUBATO_TEST_CANDIDATE } = original;
  process.env = { PATH, SystemRoot, RUBATO_TEST_CANDIDATE, HOME: home, USERPROFILE: home,
    PI_OFFLINE: '1', RUBATO_SYSTEM_PROMPT_FILE: prompt, GIT_CEILING_DIRECTORIES: home };
  const active = new Set();
  t.after(async () => {
    for (const timer of active) clearInterval(timer);
    process.env = original;
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  ensureSessionDefaults(agentDir);
  const hosted = await loadHostedRuntime({ runtimeRoot: process.env.RUBATO_TEST_CANDIDATE, agentDir });
  const connect = t.mock.method(net, 'connect', () => {
    const socket = new net.Socket();
    queueMicrotask(() => socket.emit('timeout'));
    return socket;
  });
  const { setInterval: schedule, clearInterval: cancel } = globalThis;
  t.mock.method(globalThis, 'setInterval', (...args) => {
    const timer = schedule(...args);
    active.add(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearInterval', timer => { active.delete(timer); cancel(timer); });
  for (let i = 0; i < 3; i++) {
    await hosted.catalogue(home, new AbortController().signal);
    const counts = { intervals: active.size, connects: connect.mock.callCount() };
    t.diagnostic(`catalogue ${i + 1}: ${JSON.stringify(counts)}`);
    assert.deepEqual(counts, { intervals: 0, connects: 0 });
  }
});
