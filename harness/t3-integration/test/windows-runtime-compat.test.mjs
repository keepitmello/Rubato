import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MSEARCH_MJS, resolveMsearchExec } from '../../msearch/msearch.mjs';
import { resolveMemoryCliInvocation } from '../../scripts/rubato-memory-cli.mjs';
import { syncCliShims } from '../../rubato-pi/src/runtime-paths.mjs';
import { createAppService } from '../src/app/service.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');

test('resolveMsearchExec routes Windows msearch and .mjs scripts through Node with ELECTRON_RUN_AS_NODE', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rb-msearch-exec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bashPath = path.join(dir, 'msearch');
  const mjsPath = path.join(dir, 'msearch.mjs');
  writeFileSync(bashPath, '#!/usr/bin/env bash\n');
  writeFileSync(mjsPath, '// stub\n');

  // Windows extensionless bash wrapper maps to sibling msearch.mjs on Electron/Node
  const winMapped = resolveMsearchExec(bashPath, ['-a', 'hello'], {
    platform: 'win32',
    execPath: 'C:\\Program Files\\Rubato\\Rubato.exe',
    isElectron: true,
    env: {},
  });
  assert.equal(winMapped.command, 'C:\\Program Files\\Rubato\\Rubato.exe');
  assert.deepEqual(winMapped.args, [mjsPath, '-a', 'hello']);
  assert.equal(winMapped.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(winMapped.env.PYTHONUTF8, '1');
  assert.equal(winMapped.shell, false);
  assert.equal(winMapped.windowsHide, true);

  // Windows bare 'msearch' falls back to bundled msearch.mjs
  const winBare = resolveMsearchExec('msearch', ['--doctor'], {
    platform: 'win32',
    execPath: 'C:\\Rubato.exe',
    isElectron: true,
    fallbackMjs: mjsPath,
    env: {},
  });
  assert.equal(winBare.command, 'C:\\Rubato.exe');
  assert.deepEqual(winBare.args, [mjsPath, '--doctor']);

  // Windows .cmd wrapper runs via shell
  const winCmd = resolveMsearchExec('C:\\Users\\u\\.rubato\\bin\\msearch.cmd', ['--health'], {
    platform: 'win32',
    env: {},
  });
  assert.equal(winCmd.command, 'C:\\Users\\u\\.rubato\\bin\\msearch.cmd');
  assert.equal(winCmd.shell, true);

  // POSIX custom executable stays untouched
  const macCustom = resolveMsearchExec('/fake/msearch', ['-u', 'q'], {
    platform: 'darwin',
    env: {},
  });
  assert.equal(macCustom.command, '/fake/msearch');
  assert.deepEqual(macCustom.args, ['-u', 'q']);
  assert.equal(macCustom.shell, false);

  // macOS/POSIX also unifies bare 'msearch' and sibling msearch.mjs onto Node without bash
  const macUnified = resolveMsearchExec(bashPath, ['-a', 'hello'], {
    platform: 'darwin',
    execPath: '/Applications/Rubato.app/Contents/MacOS/Rubato',
    isElectron: true,
    env: {},
  });
  assert.equal(macUnified.command, '/Applications/Rubato.app/Contents/MacOS/Rubato');
  assert.deepEqual(macUnified.args, [mjsPath, '-a', 'hello']);
  assert.equal(macUnified.env.ELECTRON_RUN_AS_NODE, '1');
});

test('msearch.mjs CLI serves --help directly under Node without bash', () => {
  const res = spawnSync(process.execPath, [MSEARCH_MJS, '--help'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /msearch --doctor/);
});

test('resolveMemoryCliInvocation prefers bundled ESM CLI, strips sk-ant-oat token, and fails cleanly if absent', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-memcli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dreamDir = path.join(root, 'packages', 'rubato-runtime', 'src', 'dream');
  mkdirSync(dreamDir, { recursive: true });

  // Missing both bundled and source
  const missing = resolveMemoryCliInvocation('dream', ['--json'], { repoRoot: root, env: {} });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /not bundled/);

  // Bundled ESM CLI present -> runs on execPath with ELECTRON_RUN_AS_NODE=1 and strips sk-ant-oat
  const bundled = path.join(dreamDir, 'cli.bundled.mjs');
  writeFileSync(bundled, 'export {};\n');
  const inv = resolveMemoryCliInvocation('dream', ['--json'], {
    repoRoot: root,
    execPath: 'C:\\Rubato.exe',
    isElectron: true,
    env: { ANTHROPIC_AUTH_TOKEN: 'sk-ant-oat01-secret', OTHER: '1' },
  });
  assert.equal(inv.ok, true);
  assert.equal(inv.command, 'C:\\Rubato.exe');
  assert.deepEqual(inv.args, [bundled, '--json']);
  assert.equal(inv.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(inv.env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(inv.env.OTHER, '1');
});

test('syncCliShims installs msearch.cmd alongside rubato-onboard.cmd and rubato-auth.cmd on Windows', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'rb-shims-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const res = await syncCliShims({
    home,
    harnessDir: path.join(REPO_ROOT, 'harness'),
    execPath: 'C:\\Users\\keepi\\AppData\\Local\\Programs\\rubato\\Rubato.exe',
    platform: 'win32',
  });
  const names = res.written.map((file) => path.basename(file)).sort();
  assert.deepEqual(names, ['msearch.cmd', 'rubato-auth.cmd', 'rubato-control.cmd', 'rubato-onboard.cmd']);
});

test('app service packaged manifest mode refuses the checkout update and leaves restart to the app', async (t) => {
  // A temporary HOME: a packaged restart writes the request the running desktop app takes and acts on.
  const home = mkdtempSync(path.join(tmpdir(), 'rb-app-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bundleDir = path.join(home, 'bundle');
  mkdirSync(bundleDir);
  writeFileSync(
    path.join(bundleDir, 'bundle.json'),
    JSON.stringify({ version: '0.1.18', commit: '1234567890abcdef', t3Commit: 'abcdef123456', platform: 'win32', arch: 'x64', builtAt: '2026-12-04T00:00:00Z' }),
  );
  const svc = createAppService({ bundleDir, env: { ...process.env, HOME: home, USERPROFILE: home } });
  const version = await svc.handle('version');
  assert.equal(version.release, '0.1.18');
  await assert.rejects(
    () => svc.handle('check'),
    (err) => err?.status === 409 && err?.code === 'packaged-app',
  );
  const started = await svc.handle('restart');
  assert.equal(typeof started.token, 'string');
  assert.ok(existsSync(path.join(home, '.rubato-pi', 'app-restart', 'request.json')));
});
