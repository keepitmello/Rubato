import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rewriteBaseDir } from '../remote-server.mjs';

test('pair in the discovered desktop home, not the source install, for both CLI flag forms', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rb-ssh-auth-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const desktop = join(home, 'custom desktop home');
  const installed = join(home, 'installed');
  const pair = ['auth', 'pairing', 'create'];
  const args = [...pair, '--base-dir', desktop, '--json'];
  // An SSH-managed standalone server and its pairing still go to the same configured home.
  assert.deepEqual(rewriteBaseDir(['serve', '--base-dir', desktop], installed), ['serve', '--base-dir', installed]);
  assert.deepEqual(rewriteBaseDir(args, installed), [...pair, '--base-dir', installed, '--json']);
  assert.throws(() => rewriteBaseDir(args, installed, true), /unavailable/);
  mkdirSync(join(desktop, 'userdata'), { recursive: true });
  mkdirSync(join(desktop, 'wsl-runtime'));
  assert.throws(() => rewriteBaseDir(args, installed), /unavailable/);
  assert.throws(() => rewriteBaseDir(['serve', '--base-dir', desktop], installed), /unavailable/);
  const record = join(desktop, 'userdata/server-runtime.json');
  writeFileSync(record, '{}');
  assert.throws(() => rewriteBaseDir(args, installed), /Invalid/);
  writeFileSync(record, JSON.stringify({ pid: process.pid }));
  assert.deepEqual(rewriteBaseDir(args, installed), args);
  const inline = [...pair, `--base-dir=${desktop}`, '--json'];
  assert.deepEqual(rewriteBaseDir(inline, installed, true), inline);
});
