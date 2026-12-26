import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { acquireDesktopLease } from '../../pi-runtime/features/media-tools/src/research/desktop-runtime.mjs';
import { buildNextActions } from '../../scripts/rubato-onboard.mjs';
import { doctor } from '../../scripts/control/doctor.mjs';
import { createOnboardingService } from '../src/onboarding/service.mjs';
import { CUA_APP, CUA_APP_BIN, createComputerUseService } from '../src/computer-use/service.mjs';
import {
  applyBrowserSoul, installAside, installGit, probeGit, probeAside, probeBrowserSoul, probeComputerUse, setupComputerUse,
} from '../src/onboarding/installers.mjs';

function fixture(t, platform) {
  const home = mkdtempSync(join(tmpdir(), 'onboard installers '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const local = join(home, 'AppData', 'Local');
  const win = platform === 'win32';
  const bin = join(home, '.local', 'bin');
  const app = win ? join(local, 'Aside/Application/aside.exe') : join(home, 'Applications/Aside.app/Contents/MacOS/Aside');
  const cli = win ? join(local, 'Aside/CLI/current/aside.exe') : join(bin, 'aside');
  const driver = win ? join(local, 'Programs/Cua/cua-driver/bin/cua-driver.exe') : join(bin, 'cua-driver');
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: local, PATH: '' };
  const calls = [];
  function put(file, content = '') {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  const state = {
    home, local, app, cli, driver, calls, put, running: false,
    permissions: win ? { uia: true, post_message: true, elevated: false } : { accessibility: true, screen_recording: true },
  };
  state.options = {
    platform, env, arch: win ? 'x64' : 'arm64',
    exists: file => file.startsWith(home) && existsSync(file),
    wait: async () => {},
    launch: async (file, args) => { calls.push([file, ...args].join(' ')); state.running = true; },
    run: async (file, args, overrides) => {
      const command = [file, ...args].join(' ');
      calls.push(command);
      if (command.includes('StartMenuInternet')) return { stdout: '' };
      if (command.includes('aside.com/api/download/')) put(app);
      else if (command.includes('releases.aside.com/install.')) put(cli);
      else if (command.includes('cua.ai/driver/install.')) {
        assert.equal(overrides.env.CUA_DRIVER_NO_CONNECT, '1');
        assert.equal(overrides.env.CUA_DRIVER_NO_TEST, '1');
        if (platform === 'win32') {
          assert.equal(overrides.env.CUA_DRIVER_RS_HOME, join(home, '.cua-driver'));
          assert.equal(overrides.env.CUA_DRIVER_RS_INSTALL_DIR, join(local, 'Programs', 'Cua', 'cua-driver', 'bin'));
          assert.equal(overrides.input, 'n\r\n');
          assert.ok(!args.includes('-NonInteractive'));
        }
        put(driver);
      } else if (args[0] === 'status') return { stdout: `Cua Driver daemon is ${state.running ? '' : 'not '}running` };
      else if (args[0] === 'permissions') return { stdout: JSON.stringify(state.permissions) };
      else if (args[0] === 'stop') state.running = false;
      else if (file === '/usr/bin/open') state.running = true;
      else if (file === cli && args[0] === '--version') return { stdout: 'Aside CLI' };
      else throw new Error(`Unexpected command: ${command}`);
      return { stdout: '' };
    },
  };
  return state;
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: install missing browser and CLI, verify both, and preserve a configured backend`, async t => {
    const f = fixture(t, platform);
    const settings = join(f.home, '.rubato/browser-agent.json');
    f.put(settings, '{"backend":"ego"}');
    assert.equal((await probeAside(f.options)).done, false);
    assert.equal((await installAside(f.options)).ok, true);
    assert.equal((await installAside(f.options)).done, true);
    const downloads = f.calls.filter(c => c.includes('https://'));
    assert.equal(downloads.length, 2);
    if (platform === 'win32') {
      assert.match(downloads[0], /download\/windows\?arch=x64/);
      assert.ok(downloads.every(c => c.includes('Get-AuthenticodeSignature')));
      assert.match(downloads[1], /releases.aside.com\/install.ps1/);
    } else {
      assert.match(downloads[0], /download\/macos\?arch=arm64/);
      assert.match(downloads[0], /hdiutil detach/);
      assert.match(downloads[1], /releases.aside.com\/install.sh/);
    }
    assert.equal(readFileSync(settings, 'utf8'), '{"backend":"ego"}');
  });

  test(`${platform}: installing a missing CLI never reinstalls an existing browser`, async t => {
    const f = fixture(t, platform);
    f.put(f.app);
    assert.equal((await installAside(f.options)).done, true);
    assert.equal(f.calls.some(c => c.includes('/api/download/')), false);
  });

  test(`${platform}: install driver, start once, recheck grants; repeat without changes`, async t => {
    const f = fixture(t, platform);
    assert.equal((await probeComputerUse(f.options)).installed, false);
    assert.deepEqual(f.calls, []);
    assert.equal((await setupComputerUse(f.options)).ok, true);
    assert.equal((await setupComputerUse(f.options)).permissionsGranted, true);
    const commands = f.calls.filter(c => c.includes('cua.ai'));
    assert.equal(commands.length, 1);
    assert.match(commands[0], platform === 'win32' ? /install.ps1.*-NoAutoStart/ : /install.sh.*--no-connect/);
    assert.equal(f.calls.filter(c => c === `${f.driver} serve`).length, 1);
    assert.equal(f.calls.filter(c => c.endsWith('permissions status --json')).length, 2);
    assert.equal(f.options.env.CUA_DRIVER_NO_CONNECT, undefined);
    if (platform === 'win32') {
      const settings = createComputerUseService(f.options);
      assert.equal((await settings.handle('status')).installed.cuaDriver, true);
    }
  });

  test(`${platform}: a successful command without installed files never passes`, async t => {
    const f = fixture(t, platform);
    f.options.run = async () => ({ stdout: '' });
    assert.equal((await installAside(f.options)).nextAction, 'install-aside-browser');
    assert.equal((await setupComputerUse(f.options)).nextAction, 'install-cua-driver');
  });
}

test('macOS starts the app via LaunchServices and reports only the missing approval', async t => {
  const f = fixture(t, 'darwin');
  f.options.exists = file => file === '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
  f.permissions = { accessibility: { granted: true }, screenRecording: { granted: false } };
  const result = await setupComputerUse(f.options);
  assert.equal(result.running, true);
  assert.equal(result.done, false);
  assert.equal(result.nextAction, 'grant-cua-permissions');
  assert.equal(result.accessibility, 'granted');
  assert.equal(result.screenRecording, 'denied');
  assert.ok(f.calls.includes('/usr/bin/open -g -a /Applications/CuaDriver.app'));
  assert.ok(!f.calls.some(c => c.includes('permissions grant')));
  f.permissions = { accessibility: true, screen_recording: true, screen_recording_capturable: false };
  assert.equal((await probeComputerUse(f.options)).nextAction, 'restart-cua-driver');
});

test('macOS: after approval CLI and doctor request a restart; resume stops, reopens and verifies screen access once', async t => {
  const f = fixture(t, 'darwin');
  f.running = true;
  f.permissions.screen_recording_capturable = false;
  f.options.exists = file => file === CUA_APP_BIN;
  const run = f.options.run;
  f.options.run = async (file, args) => {
    const result = await run(file, args);
    if (file === '/usr/bin/open') f.permissions.screen_recording_capturable = true;
    return result;
  };
  const service = createOnboardingService({ env: f.options.env, platform: f.options.platform,
    agySignedIn: () => false, getAuthStatus: () => ({ providers: [{ id: 'agy', state: 'connected' }] }),
    getBrowserStatus: () => ({ effectiveBackend: 'ego', installed: { ego: true } }),
    checkComputerUse: () => probeComputerUse(f.options), setupComputerUse: () => setupComputerUse(f.options),
    getCompanionStatus: () => ({ settings: { enabled: true }, sessionId: 'room', modelReady: true }),
    auxiliaryStatus: () => ({ done: true }), configureAuxiliary: () => ({ done: true }),
    smokeAuxiliary: () => ({ dream: { done: true }, title: { done: true } }),
  });
  const before = await service.handle('status');
  assert.equal(before.steps.computerUse.permissionsGranted, true);
  assert.equal(before.steps.computerUse.done, false);
  const hint = buildNextActions(before).nextActions.find(a => a.step === 'computerUse');
  assert.match(hint.reason, /Restart Cua Driver/);
  assert.match(hint.commands[0], /setup-computer-use/);
  const report = await doctor({ env: f.options.env }, { onboarding: { show: async () => ({ values: before }) } });
  const action = report.nextActions.find(a => a.check === 'computerUse');
  assert.equal(action.reason, hint.reason);
  assert.equal(action.operation, 'setup-computer-use');
  assert.ok(!f.calls.some(c => c.endsWith(' stop')));
  assert.equal((await service.handle('setup', { phone: 'skip' })).allDone, true);
  assert.equal((await service.handle('setup')).allDone, true);
  const stop = CUA_APP_BIN + ' stop';
  const open = '/usr/bin/open -g -a ' + CUA_APP;
  assert.deepEqual(f.calls.filter(c => c === stop || c === open), [stop, open]);
  assert.ok(f.calls.slice(f.calls.indexOf(open)).some(c => c.endsWith('permissions status --json')));
});

test('macOS: no second daemon when stop fails and no success while capture still fails', async t => {
  const f = fixture(t, 'darwin');
  f.put(f.driver);
  f.running = true;
  f.permissions.screen_recording_capturable = false;
  const run = f.options.run;
  f.options.run = async (file, args) => {
    if (args[0] === 'stop') throw new Error('blocked');
    return run(file, args);
  };
  const blocked = await setupComputerUse(f.options);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Restart/);
  assert.ok(!f.calls.some(c => c.endsWith(' serve')));
  f.options.run = run;
  const failed = await setupComputerUse(f.options);
  assert.equal(failed.ok, false);
  assert.equal(failed.nextAction, 'restart-cua-driver');
  assert.match(failed.error, /screen/i);
  assert.equal(f.calls.filter(c => c.endsWith(' serve')).length, 1);
});

test('macOS does not interrupt a live computer control session to apply new permissions', async t => {
  const f = fixture(t, 'darwin');
  f.put(f.driver);
  f.running = true;
  f.permissions.screen_recording_capturable = false;
  mkdirSync(join(f.home, '.rubato'));
  const lease = await acquireDesktopLease({ lockPath: join(f.home, '.rubato/desktop.sqlite'), signal: AbortSignal.timeout(1000) });
  try {
    const result = await setupComputerUse(f.options);
    assert.equal(result.ok, false);
    assert.match(result.error, /Wait for computer control/);
    assert.ok(!f.calls.some(c => c.endsWith(' stop')));
  } finally { lease.release(); }
});

test('Windows requires a live permission response, not elevation or just a successful status command', async t => {
  const f = fixture(t, 'win32');
  f.put(f.driver);
  assert.equal((await probeComputerUse(f.options)).running, false);
  assert.equal(f.calls.length, 1);
  f.running = true;
  for (const report of [{ status: 'unknown' }, { uia: false, post_message: true }, null, { ...f.permissions, daemon_running: false }]) {
    f.permissions = report;
    assert.equal((await probeComputerUse(f.options)).done, false);
  }
});

test('driver startup must be verified; retry a slow daemon but never launch a second one', async t => {
  const f = fixture(t, 'win32');
  f.put(f.driver);
  let attempts = 0;
  f.options.launch = async () => { attempts++; };
  assert.equal((await setupComputerUse(f.options)).nextAction, 'start-cua-driver');
  assert.equal(attempts, 1);
  f.options.wait = async () => { f.running = true; };
  assert.equal((await setupComputerUse(f.options)).done, true);
  assert.equal(attempts, 2);
});

test('real subprocess probes use only fixture executables and reject failed status and malformed JSON',
  { skip: process.platform === 'win32' }, async t => {
    const f = fixture(t, 'darwin');
    delete f.options.run;
    f.put(f.app);
    f.put(f.cli, '#!/bin/sh\n[ "$1" = --version ] && echo "Aside CLI"\n');
    chmodSync(f.cli, 0o755);
    assert.equal((await probeAside(f.options)).done, true);
    f.put(f.driver, `#!/bin/sh
case "$*" in
  status) echo "Cua Driver daemon is running"; exit "$STATUS" ;;
  "permissions status --json") echo "$PERMISSIONS" ;;
  *) exit 1 ;;
esac
`);
    chmodSync(f.driver, 0o755);
    f.options.env.STATUS = '1';
    assert.equal((await probeComputerUse(f.options)).running, false);
    f.options.env.STATUS = '0';
    f.options.env.PERMISSIONS = 'not JSON';
    assert.equal((await probeComputerUse(f.options)).nextAction, 'check-cua-permissions');
    f.options.env.PERMISSIONS = JSON.stringify(f.permissions);
    assert.equal((await probeComputerUse(f.options)).done, true);
  });

test('unsupported platforms do not run installers', async t => {
  const f = fixture(t, 'linux');
  assert.equal((await installAside(f.options)).nextAction, 'unsupported-platform');
  assert.equal((await setupComputerUse(f.options)).nextAction, 'unsupported-platform');
  assert.deepEqual(f.calls, []);
});

test('automatic soul setup fills missing profiles only; explicit manual replacement keeps a backup', t => {
  const f = fixture(t, 'win32');
  const opts = { env: f.options.env, preserveExisting: true, target: 'aside' };
  assert.equal(probeBrowserSoul(opts).ready, false);
  assert.equal(applyBrowserSoul(opts).applied.length, 1);
  assert.equal(probeBrowserSoul(opts).applied, true);
  const custom = join(f.home, '.aside/u/1/SOUL.md');
  f.put(custom, 'custom instructions');
  f.put(join(f.home, '.aside/u/2/SOUL.md'));
  assert.equal(probeBrowserSoul(opts).ready, false);
  const result = applyBrowserSoul(opts);
  assert.equal(result.applied.length, 1);
  assert.deepEqual(result.preserved, [custom]);
  assert.equal(readFileSync(custom, 'utf8'), 'custom instructions');
  assert.equal(probeBrowserSoul(opts).ready, true);
  assert.equal(probeBrowserSoul(opts).applied, false);
  assert.equal(applyBrowserSoul(opts).applied.length, 0);
  const manual = applyBrowserSoul({ ...opts, preserveExisting: false });
  assert.equal(readFileSync(manual.backups[0], 'utf8'), 'custom instructions');
  assert.equal(probeBrowserSoul(opts).applied, true);
});

test('macOS Git diagnosis avoids the installer stub; launching Command Line Tools is not readiness', async () => {
  const calls = [];
  const options = { platform: 'darwin', run: async (file, args) => {
    calls.push([file, ...args]);
    if (file === '/usr/bin/which') return { stdout: '/usr/bin/git\n' };
    if (args[0] === '-p') throw new Error('not installed');
  } };
  assert.equal((await probeGit(options)).nextAction, 'install-git');
  assert.deepEqual(calls, [['/usr/bin/which', 'git'], ['/usr/bin/xcode-select', '-p']]);
  const result = await installGit(options);
  assert.equal(result.done, false);
  assert.equal(result.nextAction, 'recheck');
  assert.deepEqual(calls[4], ['/usr/bin/xcode-select', '--install']);
  assert.ok(!calls.some(([file]) => file === 'git'));
});

test('Git from outside Apple tools works; Windows verifies Git.Git on PATH before reporting success', async () => {
  let installed = false;
  const runs = [];
  const run = async (file, args) => {
    if (file === '/usr/bin/which') return { stdout: '/opt/homebrew/bin/git' };
    if (file === 'git') {
      assert.deepEqual(args, ['--version']);
      if (!installed) throw new Error('unavailable');
      return { stdout: 'git version 2.52.0' };
    }
    runs.push([file, ...args]);
    installed = true;
  };
  const options = { platform: 'win32', exists: () => false, run };
  assert.equal((await installGit(options)).done, true);
  assert.equal((await installGit(options)).done, true);
  assert.equal((await installGit({ platform: 'darwin', run })).done, true);
  assert.deepEqual(runs, [['winget.exe', 'install', '--id', 'Git.Git', '--exact', '--source', 'winget']]);
});

test('Windows missing WinGet gives manual guidance; an existing Git outside PATH is not reinstalled', async () => {
  const run = async () => { throw new Error('private output'); };
  const options = { platform: 'win32', run, exists: () => false };
  const failed = await installGit(options);
  assert.equal(failed.done, false);
  assert.match(failed.next, /git-scm\.com/);
  assert.doesNotMatch(failed.error, /private output/);
  assert.equal((await installGit({ ...options, exists: () => true })).nextAction, 'check-path');
});
