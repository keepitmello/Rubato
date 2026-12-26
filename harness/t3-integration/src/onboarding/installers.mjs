import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { acquireDesktopLease } from '../../../pi-runtime/features/media-tools/src/research/desktop-runtime.mjs';
import { asideCliSearchDirs } from '../../../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs';
import { ensureFfmpeg, findFfmpegPair } from '../../../pi-runtime/features/media-tools/src/read-media/ffmpeg.mjs';
import { CUA_APP, CUA_APP_BIN, resolveCuaDriverBin } from '../computer-use/service.mjs';

export { applyBrowserSoul, probeBrowserSoul } from '../../../scripts/apply-browser-soul.mjs';

const execute = promisify(execFile);
const installTimeout = 300_000;
const powershell = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'];

function runExec(file, args, options) {
  const { input, ...execOptions } = options;
  if (input === undefined) return execute(file, args, execOptions);
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, execOptions, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout, stderr });
    });
    child.stdin?.end(input);
  });
}

function context(options) {
  const { env = process.env, platform = process.platform, arch = process.arch, exists = existsSync } = options;
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const run = options.run ?? ((file, args, overrides) =>
    runExec(file, args, { env, windowsHide: true, timeout: 4_000, ...overrides }));
  return { ...options, home, local, env, platform, arch, exists, run };
}

// Never expose command lines, downloaded scripts or raw subprocess output to the UI.
function failure(stage, error) {
  const reason = error.killed ? 'timeout' : (error.code ?? 'failed');
  return `${stage} (${reason})`;
}

// Git protects local companion history, but missing Git must not block chat.
export async function probeGit(options = {}) {
  const { platform, run, env, exists, local } = context(options);
  try {
    // Apple's stub can launch an installer even for --version. Keep status read-only.
    if (platform === 'darwin') {
      const { stdout } = await run('/usr/bin/which', ['git']);
      if (stdout.trim() === '/usr/bin/git') await run('/usr/bin/xcode-select', ['-p']);
    }
    const { stdout } = await run('git', ['--version']);
    if (/^git version \d/.test(stdout)) return { done: true, platform };
  } catch { /* missing, broken or not visible to the running service */ }
  if (platform === 'win32' && [env.ProgramFiles, join(local, 'Programs')].some(root =>
    root && exists(join(root, 'Git', 'cmd', 'git.exe')))) {
    return { done: false, platform, nextAction: 'check-path',
      next: 'Git is installed but not usable. Check PATH and fully restart Rubato before rechecking.' };
  }
  return { done: false, platform, nextAction: ['darwin', 'win32'].includes(platform) ? 'install-git' : 'manual',
    next: platform === 'darwin' ? 'Install Apple Command Line Tools (xcode-select --install), then recheck status.'
      : platform === 'win32' ? 'Install Git for Windows with WinGet or https://git-scm.com/download/win, then fully restart Rubato and recheck status.'
      : 'Install Git with your package manager, then recheck status.' };
}

export async function installGit(options = {}) {
  const ctx = context(options);
  const before = await probeGit(ctx);
  if (before.nextAction !== 'install-git') return before;
  try {
    if (ctx.platform === 'darwin') await ctx.run('/usr/bin/xcode-select', ['--install']);
    else await ctx.run('winget.exe', ['install', '--id', 'Git.Git', '--exact', '--source', 'winget'], { timeout: installTimeout });
  } catch (error) {
    return { ...before, error: failure('Git installation', error) };
  }
  // A successful installer launch is not evidence of a usable Git on this PATH.
  const after = await probeGit(ctx);
  return after.done ? after : { ...after, nextAction: 'recheck', next: ctx.platform === 'darwin'
    ? 'Finish installing Apple Command Line Tools, then recheck status.'
    : 'Fully restart Rubato to refresh PATH, then recheck status.' };
}

const macBrowser = `set -euo pipefail
work=$(mktemp -d)
trap 'rmdir "$work/mount" 2>/dev/null || true; rm -f "$work/Aside.dmg"; rmdir "$work" || true' EXIT
curl --proto '=https' --proto-redir '=https' -fsSL "$1" -o "$work/Aside.dmg"
mkdir "$work/mount"
hdiutil attach "$work/Aside.dmg" -readonly -nobrowse -mountpoint "$work/mount"
trap 'hdiutil detach "$work/mount"; rm -f "$work/Aside.dmg"; rmdir "$work/mount" 2>/dev/null || true; rmdir "$work"' EXIT
app="$work/mount/Aside.app"
spctl --assess --type execute "$app"
codesign --verify -R='identifier "at.studio.AsideBrowser"' "$app"
dest=/Applications
if [[ ! -w "$dest" ]]; then dest="$HOME/Applications"; mkdir -p "$dest"; fi
test ! -e "$dest/Aside.app"
ditto "$app" "$dest/Aside.app"
`;

// Follow Aside's documented Authenticode checks before executing either download.
function windowsAside(url, cli) {
  return `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$installer = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString() + '${cli ? '.ps1' : '.exe'}')
try {
  Invoke-WebRequest -UseBasicParsing -Uri '${url}' -OutFile $installer
  $sig = Get-AuthenticodeSignature -LiteralPath $installer
  if ($sig.Status -ne 'Valid' -or $null -eq $sig.TimeStamperCertificate -or
      $sig.SignerCertificate.Subject -notmatch '^CN=AT YOUR SIDE INC,') { throw 'Invalid Aside signature' }
  ${cli ? `& powershell.exe -NoLogo -NonInteractive -NoProfile -ExecutionPolicy Bypass -File $installer
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }` : `$p = Start-Process -FilePath $installer -PassThru
  $p.WaitForExit()
  if ($p.ExitCode -ne 0) { exit $p.ExitCode }`}
} finally { Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue }`;
}

async function asideApp({ platform, env, home, local, exists, run }) {
  if (platform === 'darwin') {
    return ['/Applications/Aside.app', join(home, 'Applications/Aside.app')]
      .find(app => exists(join(app, 'Contents/MacOS/Aside')));
  }
  if (platform !== 'win32') return;
  for (const root of [local, join(local, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean)) {
    for (const name of ['Aside', 'Aside Browser']) {
      for (const exe of ['aside.exe', 'AsideBrowser.exe']) {
        const bin = join(root, name, 'Application', exe);
        if (exists(bin)) return bin;
      }
    }
  }
  // Chromium installers register per-user as well as machine-wide browser paths.
  const script = String.raw`foreach ($root in 'HKCU:', 'HKLM:') {
    Get-ItemProperty "$root\Software\Clients\StartMenuInternet\*\shell\open\command" -ErrorAction SilentlyContinue |
      ForEach-Object { $_.'(default)' }
    Get-ItemProperty "$root\Software\Microsoft\Windows\CurrentVersion\App Paths\aside.exe" -ErrorAction SilentlyContinue |
      ForEach-Object { $_.'(default)' }
  }
  exit 0`;
  const result = await run('powershell.exe', [...powershell, script]).catch(() => null);
  return result?.stdout?.split(/\r?\n/).map(line => line.match(/^"?([^"]*\\aside(?:browser)?\.exe)"?(?:\s|$)/i)?.[1])
    .find(file => file && !/\\CLI\\/i.test(file) && exists(file));
}

export async function probeAside(options = {}) {
  const ctx = context(options);
  const { platform, env, exists, run } = ctx;
  const win = platform === 'win32';
  const app = await asideApp(ctx);
  const dirs = [...asideCliSearchDirs(ctx), ...(env.PATH ?? env.Path ?? '').split(win ? ';' : ':')];
  if (!win && env.ASIDE_CLI_BIN_DIR) dirs.unshift(env.ASIDE_CLI_BIN_DIR);
  const bin = dirs.filter(Boolean).map(dir => join(dir, win ? 'aside.exe' : 'aside')).find(exists);
  const cli = Boolean(bin && await run(bin, ['--version']).then(
    result => (result.stdout || result.stderr || '').trim(), () => false,
  ));
  const done = Boolean(app && cli);
  return { platform, appInstalled: Boolean(app), cliInstalled: cli, installed: done, done,
    nextAction: !app ? 'install-aside-browser' : !cli ? 'install-aside-cli' : null };
}

export async function installAside(options = {}) {
  const ctx = context(options);
  const { platform, arch, run } = ctx;
  const win = platform === 'win32';
  if ((!win && platform !== 'darwin') || !['arm64', 'x64'].includes(arch)) {
    return { ok: false, installed: false, done: false, platform, nextAction: 'unsupported-platform' };
  }
  let status = await probeAside(ctx);
  const url = `https://aside.com/api/download/${win ? 'windows' : 'macos'}?arch=${arch}`;
  const errors = [];
  if (!status.appInstalled) {
    try {
      if (win) await run('powershell.exe', [...powershell, windowsAside(url, false)], { timeout: installTimeout });
      else await run('/bin/bash', ['-c', macBrowser, 'aside', url], { timeout: installTimeout });
    } catch (error) { errors.push(failure('Aside browser', error)); }
    status = await probeAside(ctx);
  }
  if (!status.cliInstalled) {
    try {
      if (win) {
        await run('powershell.exe', [...powershell, windowsAside('https://releases.aside.com/install.ps1', true)], { timeout: installTimeout });
      } else {
        await run('/bin/bash', ['-o', 'pipefail', '-c', "curl --proto '=https' --proto-redir '=https' -fsSL https://releases.aside.com/install.sh | /bin/bash"], { timeout: installTimeout });
      }
    } catch (error) { errors.push(failure('Aside CLI', error)); }
    status = await probeAside(ctx);
  }
  return { ...status, ok: status.done, ...(status.done ? {} : {
    error: errors.join('; ') || 'Aside installation could not be verified.',
    downloadUrl: status.appInstalled ? 'https://docs.aside.com/help/developers' : url,
  }) };
}

function grant(value) {
  const flag = value?.granted ?? value;
  if (flag === true || flag === 'granted') return 'granted';
  if (flag === false || flag === 'denied') return 'denied';
  return 'unknown';
}

export async function probeComputerUse(options = {}) {
  const ctx = context(options);
  const { platform, run } = ctx;
  const win = platform === 'win32';
  const supported = win || platform === 'darwin';
  const bin = supported && resolveCuaDriverBin(ctx);
  const state = {
    platform, installed: Boolean(bin), running: false, permissionsGranted: false, done: false,
    nextAction: supported ? 'install-cua-driver' : 'unsupported-platform',
    ...(win ? { uia: 'unknown', postMessage: 'unknown' } : { accessibility: 'unknown', screenRecording: 'unknown' }),
  };
  if (!bin) return state;
  state.nextAction = 'start-cua-driver';
  const status = await run(bin, ['status']).catch(() => null);
  if (!status || !/\bdaemon is running\b/i.test(`${status.stdout} ${status.stderr}`)) return state;
  state.running = true;
  state.nextAction = 'check-cua-permissions';
  // Only query a running daemon. On macOS the CLI can otherwise launch the app on a read.
  try {
    const { stdout } = await run(bin, ['permissions', 'status', '--json']);
    const report = JSON.parse(stdout);
    if (report.daemon_running === false) return { ...state, running: false, nextAction: 'start-cua-driver' };
    if (report.status === 'unknown') return state;
    if (win) {
      // No TCC prompts or administrator rights are necessary for ordinary Windows UI control.
      state.uia = grant(report.uia);
      state.postMessage = grant(report.post_message);
      state.permissionsGranted = state.uia === 'granted' && state.postMessage === 'granted';
    } else {
      state.accessibility = grant(report.accessibility);
      state.screenRecording = grant(report.screen_recording ?? report.screenRecording);
      state.permissionsGranted = state.accessibility === 'granted' && state.screenRecording === 'granted';
      if ([state.accessibility, state.screenRecording].includes('denied')) state.nextAction = 'grant-cua-permissions';
      if (state.permissionsGranted && report.screen_recording_capturable === false) {
        return { ...state, nextAction: 'restart-cua-driver', captureVerified: false };
      }
    }
  } catch { return state; }
  if (state.permissionsGranted) return { ...state, done: true, nextAction: null };
  return state;
}

function launchDetached(bin, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

async function installDriver({ platform, run, env, home, local }) {
  // Don't let the upstream installer modify Codex/Claude/Cursor or register an elevated
  // scheduled task. Launch only the user daemon needed for this session.
  if (platform === 'win32') {
    // Explicit CUA_DRIVER_RS_HOME / CUA_DRIVER_RS_INSTALL_DIR at the canonical paths triggers
    // install.ps1's $SkipIsolatedAutostart guard so an existing `cua-driver-serve` scheduled task
    // is never re-registered via UAC. Stdin "n\r\n" declines stale-daemon UAC repair prompts.
    const overrides = {
      timeout: installTimeout,
      input: 'n\r\n',
      env: {
        ...env,
        CUA_DRIVER_NO_CONNECT: '1',
        CUA_DRIVER_NO_TEST: '1',
        CUA_DRIVER_RS_HOME: env.CUA_DRIVER_RS_HOME || join(home, '.cua-driver'),
        CUA_DRIVER_RS_INSTALL_DIR: env.CUA_DRIVER_RS_INSTALL_DIR || join(local, 'Programs', 'Cua', 'cua-driver', 'bin'),
      },
    };
    await run('powershell.exe', [
      '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
      "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; $script = Invoke-RestMethod https://cua.ai/driver/install.ps1; & ([scriptblock]::Create($script)) -NoAutoStart -NoConnect -NoTest",
    ], overrides);
  } else {
    const overrides = { timeout: installTimeout, env: { ...env, CUA_DRIVER_NO_CONNECT: '1', CUA_DRIVER_NO_TEST: '1' } };
    await run('/bin/bash', ['-o', 'pipefail', '-c',
      "curl --proto '=https' --proto-redir '=https' -fsSL https://cua.ai/driver/install.sh | /bin/bash -s -- --no-connect --no-test",
    ], overrides);
  }
}

export async function setupComputerUse(options = {}) {
  const ctx = context(options);
  let status = await probeComputerUse(ctx);
  let error;
  if (status.nextAction === 'install-cua-driver') {
    try { await installDriver(ctx); }
    catch (cause) { error = failure('Install Cua Driver', cause); }
    status = await probeComputerUse(ctx);
    if (!status.installed) return { ...status, ok: false, error: error ?? 'Cua Driver not found after installation.' };
  }
  if (status.nextAction === 'restart-cua-driver') return restartDriver(ctx, status);
  if (status.nextAction === 'start-cua-driver') return startDriver(ctx);
  return { ...status, ok: status.done };
}

async function restartDriver(ctx, status) {
  // Never stop the daemon underneath a Computer Use worker. Check again under its lock.
  const root = join(ctx.home, '.rubato');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lease = await acquireDesktopLease({ lockPath: join(root, 'desktop.sqlite'), signal: AbortSignal.timeout(1000) })
    .catch(() => null);
  if (!lease) return { ...status, ok: false, error: 'Wait for computer control to finish before restarting Cua Driver.' };
  try {
    status = await probeComputerUse(ctx);
    if (status.nextAction === 'restart-cua-driver') {
      await ctx.run(resolveCuaDriverBin(ctx), ['stop']);
      for (let i = 0; i < 12; i++) {
        await (ctx.wait ?? delay)(250);
        status = await probeComputerUse(ctx);
        if (!status.running) break;
      }
      if (status.running) return { ...status, ok: false, error: 'Cua Driver did not stop. Quit it and retry.' };
    }
    if (status.nextAction !== 'start-cua-driver') return { ...status, ok: status.done };
    const result = await startDriver(ctx);
    if (result.nextAction !== 'restart-cua-driver') return result;
    return { ...result, error: 'Cua Driver still cannot capture the screen after restarting.' };
  } catch (cause) {
    return { ...status, ok: false, error: failure('Restart Cua Driver', cause) };
  } finally { lease.release(); }
}

async function startDriver(ctx) {
  const { run, env, launch = launchDetached, wait = delay } = ctx;
  let status, error;
  const bin = resolveCuaDriverBin(ctx);
  try {
    if (bin === CUA_APP_BIN) await run('/usr/bin/open', ['-g', '-a', CUA_APP]);
    else await launch(bin, ['serve'], env);
  } catch (cause) { error = failure('Start Cua Driver', cause); }
  for (let attempt = 0; attempt < 12; attempt++) {
    if (attempt) await wait(500);
    status = await probeComputerUse(ctx);
    if (status.running || !status.installed || error) break;
  }
  if (!status.running) return { ...status, ok: false, error: error ?? 'Cua Driver did not start.' };
  return { ...status, ok: status.done };
}

export function probeFfmpeg(options = {}) {
  const ctx = context(options);
  const pair = findFfmpegPair({ env: ctx.env, platform: ctx.platform, home: ctx.home, exists: ctx.exists });
  return { done: Boolean(pair), installed: Boolean(pair), ffmpeg: pair?.ffmpeg ?? null, ffprobe: pair?.ffprobe ?? null };
}

export async function installFfmpeg(options = {}) {
  const ctx = context(options);
  const result = await ensureFfmpeg({
    env: ctx.env,
    platform: ctx.platform,
    home: ctx.home,
    exists: ctx.exists,
    ...(options.run ? { exec: (cmd, args, opts) => ctx.run(cmd, args, opts) } : {}),
  });
  return {
    done: result.ok,
    installed: result.ok,
    ffmpeg: result.ffmpeg ?? null,
    ffprobe: result.ffprobe ?? null,
    ...(result.method ? { method: result.method } : {}),
    ...(!result.ok ? { error: result.reason, hint: result.hint } : {}),
  };
}
