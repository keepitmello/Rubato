// Exercise the exact packaged shell entry and preload, replacing only T3's bin
// with a recorder. The engine and IPC drain are real when a bundle is supplied.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

const bundle = process.env.RUBATO_WSL_TEST_BUNDLE;
test('WSL pairing does not launch an engine; desktop owns exactly the staged engine and keeps stdin',
  { skip: process.platform === 'win32' }, async t => {
    const root = await realpath(await mkdtemp('/tmp/ws test.'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const dist = path.join(root, 'apps/server/dist');
    await mkdir(dist, { recursive: true });
    await mkdir(path.join(root, 'bin'));
    await symlink(process.execPath, path.join(root, 'bin/node'));
    for (const file of ['wsl-engine.mjs', 'wsl-preload.mjs']) {
      await copyFile(path.resolve(import.meta.dirname, '../packaging', file), path.join(root, file));
    }
    await writeFile(path.join(dist, 'bin.mjs'), `
      import { readFileSync } from 'node:fs';
      process.stdout.write(JSON.stringify({ args: process.argv.slice(2), descriptor: process.env.RUBATO_WSL_DESCRIPTOR,
        input: readFileSync(0, 'utf8'), state: process.env.RUBATO_T3_STATE_DIR }));`);
    const t3Home = path.join(root, 'custom home');
    const entry = path.resolve(import.meta.dirname, '../packaging/wsl-entry.sh');
    await copyFile(entry, path.join(root, 't3'));
    const launch = (...args) => spawnSync('sh', [path.join(root, 't3'), ...args], {
      cwd: root, input: 'desktop-bootstrap', encoding: 'utf8', timeout: 30_000,
      env: { PATH: process.env.PATH, HOME: root, T3CODE_HOME: t3Home },
    });
    for (const args of [['--version'], ['auth', 'pairing', 'create']]) {
      const probe = launch(...args);
      assert.equal(probe.status, 0, probe.stderr);
      assert.deepEqual(JSON.parse(probe.stdout), { args, input: 'desktop-bootstrap' });
    }
    const broken = launch('--bootstrap-fd', '0');
    assert.notEqual(broken.status, 0);
    assert.equal(broken.stdout, '');
    if (!bundle) return;
    await symlink(bundle, path.join(root, 'rubato'));
    const desktop = launch('--bootstrap-fd', '0');
    assert.equal(desktop.status, 0, desktop.stderr);
    const server = path.join(root, '.rubato-pi/agent/server');
    assert.deepEqual(JSON.parse(desktop.stdout), { args: ['--bootstrap-fd', '0'], input: 'desktop-bootstrap',
      descriptor: path.join(server, 'connection.json'), state: path.join(t3Home, 'userdata') });
    for (let n = 0; n < 200 && existsSync(path.join(server, 'owner.lock')); n++) await delay(50);
    assert.equal(existsSync(path.join(server, 'owner.lock')), false);
  });
