import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./stage-release-assets.mjs', import.meta.url));

function fixture(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), 'rubato-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = path.join(root, 'downloads');
  const output = path.join(root, 'assets');
  mkdirSync(input);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(input, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return { input, output, run: () => spawnSync(process.execPath, [script, input, output], { encoding: 'utf8' }) };
}

test('flat and nested platform artifacts become one directory of uploadable files', (t) => {
  const inputs = {
    'release-macos/Rubato.dmg': 'dmg',
    'release-windows/release-windows/Rubato.exe': 'installer',
    'release-windows/wsl/wsl-runtime.tar.gz': 'runtime',
    'release-windows/wsl/wsl-runtime.tar.gz.sha256': 'checksum',
    'release-android/Rubato.apk': 'apk',
  };
  const { output, run } = fixture(t, inputs);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(output).sort(), Object.keys(inputs).map((name) => path.basename(name)).sort());
  for (const [name, content] of Object.entries(inputs)) {
    assert.equal(readFileSync(path.join(output, path.basename(name)), 'utf8'), content);
  }
});

test('duplicate filenames fail before any file is moved or overwritten', (t) => {
  const { input, output, run } = fixture(t, { 'a/latest.yml': 'a', 'b/latest.yml': 'b' });
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Duplicate release asset latest\.yml/);
  assert.equal(readFileSync(path.join(input, 'a/latest.yml'), 'utf8'), 'a');
  assert.equal(readFileSync(path.join(input, 'b/latest.yml'), 'utf8'), 'b');
  assert.throws(() => readdirSync(output), { code: 'ENOENT' });
});

test('an empty download fails before staging', (t) => {
  const { run } = fixture(t, {});
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /No release assets were downloaded/);
});
