// install-windows-launcher.sh on a stand-in Git Bash: uname, cygpath and powershell.exe are stubs,
// so the launcher files it writes under a scratch HOME are the real output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const integration = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(integration, 'install-windows-launcher.sh');

function stubWindows(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'rb-win-launcher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const appdata = path.join(root, 'appdata');
  const bin = path.join(root, 'bin');
  for (const dir of [home, appdata, bin]) mkdirSync(dir, { recursive: true });
  const stub = (name, body) => { writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  stub('uname', 'echo MINGW64_NT-10.0');
  stub('cygpath', 'echo "${@: -1}"');
  // The real PowerShell saves the shortcut; the stub only makes the file the script checks for.
  stub('powershell.exe', `mkdir -p "$APPDATA/Microsoft/Windows/Start Menu/Programs" && : > "$APPDATA/Microsoft/Windows/Start Menu/Programs/Rubato.lnk"`);
  const run = () => spawnSync('bash', [SCRIPT], { encoding: 'utf8', env: { ...process.env, HOME: home, APPDATA: appdata, PATH: `${bin}:${process.env.PATH}` } });
  return { home, run };
}

test('an existing Launch-Rubato.vbs becomes the same launcher as Rubato.vbs', (t) => {
  const { home, run } = stubWindows(t);
  const legacy = path.join(home, '.rubato', 'Launch-Rubato.vbs');
  mkdirSync(path.dirname(legacy), { recursive: true });
  writeFileSync(legacy, 'CreateObject("WScript.Shell").Run """C:\\gone\\electron.exe""", 1, False\r\n');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const launcher = readFileSync(path.join(home, '.rubato', 'Rubato.vbs'), 'utf8');
  assert.match(launcher, /start-gui\.sh/);
  assert.equal(readFileSync(legacy, 'utf8'), launcher);
});

test('no Launch-Rubato.vbs is created where there was none', (t) => {
  const { home, run } = stubWindows(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(path.join(home, '.rubato', 'Rubato.vbs')));
  assert.ok(!existsSync(path.join(home, '.rubato', 'Launch-Rubato.vbs')));
});
