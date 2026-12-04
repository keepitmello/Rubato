// Settings > Onboarding ("시작하기"): aggregates real setup status across the 5 checklist items
// (1. Models, 2. Browser agent, 3. Computer use & permissions, 4. Memory search, 5. Segno)
// and provides one-click local setup helpers for macOS and Windows.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authService } from '../auth/service.mjs';
import { browserAgentService } from '../browser-agent/service.mjs';
import { companionService } from '../companion/service.mjs';
import { findAsideSoulTargets } from '../../../scripts/apply-browser-soul.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARNESS_DIR = path.resolve(HERE, '../../..');

export const EGO_INSTALLER_URLS = Object.freeze({
  darwin: 'https://cdn.ego.app/setup/macos/arm64/egolite-Y7MbxKIuhzFB.dmg',
  win32: 'https://cdn.ego.app/setup/windows/x64/egoliteSetup-Y7MbxKIuhzFB.exe',
});

export class OnboardingError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function hasExecutable(name, { platform = process.platform, env = process.env } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (platform !== 'win32') {
    if (existsSync(path.join(home, '.local', 'bin', name))) return true;
  } else {
    const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    if (existsSync(path.join(localAppData, 'cua-driver', `${name}.exe`))) return true;
  }
  const checker = platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(checker, [name], { stdio: 'ignore', timeout: 3_000, env, windowsHide: true });
  return result.status === 0;
}

function resolveCuaDriverBin({ platform = process.platform, env = process.env } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  if (platform === 'darwin') {
    const appBin = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    if (existsSync(appBin)) return appBin;
    const localBin = path.join(home, '.local', 'bin', 'cua-driver');
    if (existsSync(localBin)) return localBin;
    return 'cua-driver';
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    const winBin = path.join(localAppData, 'cua-driver', 'cua-driver.exe');
    if (existsSync(winBin)) return winBin;
    return 'cua-driver';
  }
  const localBin = path.join(home, '.local', 'bin', 'cua-driver');
  return existsSync(localBin) ? localBin : 'cua-driver';
}

function readRuntimeLock(harnessDir) {
  const lockPath = path.join(harnessDir, 'msearch', 'runtime.lock');
  const values = {};
  try {
    for (const raw of readFileSync(lockPath, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const [k, v] = line.split('=', 2);
      values[k.trim()] = v.trim();
    }
  } catch { /* ignore */ }
  return values;
}

function expandHome(value, home) {
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(home, value.slice(2));
  }
  return value;
}

/** Matches msearch_config.py STATE_DIR resolution: MSEARCH_STATE_DIR > ROO_MEMORY_STATE_DIR > <root>/../msearch-state. */
export function resolveMsearchStateDir({ env = process.env } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const explicit = env.MSEARCH_STATE_DIR?.trim() || env.ROO_MEMORY_STATE_DIR?.trim();
  if (explicit) return expandHome(explicit, home);
  const rootRaw = env.MSEARCH_ROOT?.trim() || env.ROO_MEMORY_ROOT?.trim();
  const memoryRoot = rootRaw ? expandHome(rootRaw, home) : path.join(home, '.rubato', 'memory', 'agents');
  return path.join(path.dirname(memoryRoot), 'msearch-state');
}

function envFileHasOpenAiKey(filePath) {
  if (!existsSync(filePath)) return false;
  try {
    const content = readFileSync(filePath, 'utf8');
    return /^\s*(?:export\s+)?OPENAI_API_KEY\s*=\s*["']?[^\s"'#]+/m.test(content);
  } catch {
    return false;
  }
}

function probeBrowserSoul({ env = process.env, harnessDir = HARNESS_DIR } = {}) {
  const bundlePath = path.join(harnessDir, 'prompts', 'browser-soul.md');
  const scriptPath = path.join(harnessDir, 'scripts', 'apply-browser-soul.mjs');
  const { targets } = findAsideSoulTargets({ env });
  let applied = false;
  if (existsSync(bundlePath) && targets.length > 0) {
    try {
      const expected = readFileSync(bundlePath, 'utf8');
      applied = targets.some((dest) => existsSync(dest) && readFileSync(dest, 'utf8') === expected);
    } catch {
      applied = false;
    }
  }
  return { applied, bundlePath, scriptPath, targets };
}

function probeComputerUse({ platform = process.platform, env = process.env } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const cuaBin = resolveCuaDriverBin({ platform, env });
  if (platform === 'darwin') {
    const appInstalled = existsSync('/Applications/CuaDriver.app') || hasExecutable('cua-driver', { platform, env });
    let running = false;
    let permissionsGranted = false;
    if (appInstalled) {
      const st = spawnSync(cuaBin, ['status'], { encoding: 'utf8', timeout: 3_000, env, windowsHide: true });
      running = st.status === 0 || /daemon is running/.test(`${st.stdout ?? ''}${st.stderr ?? ''}`);
      if (running) {
        const perm = spawnSync(cuaBin, ['permissions', 'status', '--json'], { encoding: 'utf8', timeout: 3_000, env, windowsHide: true });
        if (perm.status === 0) {
          try {
            const parsed = JSON.parse(perm.stdout || '{}');
            const accessibility = parsed.accessibility === true || parsed.accessibility?.granted === true;
            const screen = parsed.screen_recording === true || parsed.screenRecording === true || parsed.screen_recording?.granted === true;
            permissionsGranted = Boolean(accessibility && screen);
          } catch { /* ignore */ }
        }
      }
    }
    return {
      done: Boolean(appInstalled && running && permissionsGranted),
      installed: appInstalled,
      running,
      permissionsGranted,
      platform,
    };
  }
  // Windows / Linux: cua-driver CLI/daemon check
  const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  const installed = hasExecutable('cua-driver', { platform, env })
    || existsSync(path.join(localAppData, 'cua-driver', 'cua-driver.exe'));
  let running = false;
  if (installed) {
    const st = spawnSync(cuaBin, ['status'], { encoding: 'utf8', timeout: 3_000, env, windowsHide: true });
    running = st.status === 0;
  }
  return {
    done: Boolean(installed && running),
    installed,
    running,
    permissionsGranted: installed,
    platform,
  };
}

function probeMemorySearch({ platform = process.platform, env = process.env, harnessDir = HARNESS_DIR } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const msearchDir = path.join(harnessDir, 'msearch');
  const lock = readRuntimeLock(harnessDir);
  const expectedJava = lock.JAVA_MAJOR || '17';

  // 1. Redis (macOS Homebrew launchd / Windows·Linux Docker)
  let redis = false;
  if (platform === 'win32') {
    const d = spawnSync('docker', ['exec', env.MSEARCH_REDIS_CONTAINER || 'rubato-msearch-redis', 'redis-cli', 'ping'], {
      encoding: 'utf8', timeout: 3_000, env, windowsHide: true,
    });
    redis = d.status === 0 && (d.stdout || '').trim().toUpperCase() === 'PONG';
    if (!redis) {
      const port = env.MSEARCH_REDIS_PORT || '6380';
      const cli = spawnSync('redis-cli', ['-p', String(port), 'ping'], { encoding: 'utf8', timeout: 3_000, env, windowsHide: true });
      redis = cli.status === 0 && (cli.stdout || '').trim().toUpperCase() === 'PONG';
    }
  } else {
    const script = path.join(msearchDir, 'redis-service.sh');
    if (existsSync(script)) {
      const r = spawnSync('bash', [script, '--check'], { stdio: 'ignore', timeout: 4_000, env, windowsHide: true });
      redis = r.status === 0;
    }
    if (!redis) {
      const port = env.MSEARCH_REDIS_PORT || '6380';
      const cli = spawnSync('redis-cli', ['-p', String(port), 'ping'], { encoding: 'utf8', timeout: 3_000, env, windowsHide: true });
      redis = cli.status === 0 && (cli.stdout || '').trim().toUpperCase() === 'PONG';
    }
  }

  // 2. Python venv matching requirements.lock (repo checkout .venv or user-home ~/.rubato/msearch/.venv)
  const userVenvDir = env.MSEARCH_VENV_DIR || path.join(home, '.rubato', 'msearch', '.venv');
  const venvCandidates = [
    ...(env.MSEARCH_PYTHON ? [env.MSEARCH_PYTHON] : []),
    ...[path.join(msearchDir, '.venv'), userVenvDir].map((dir) =>
      platform === 'win32'
        ? path.join(dir, 'Scripts', 'python.exe')
        : path.join(dir, 'bin', 'python'),
    ),
  ];
  const envCheckScript = path.join(msearchDir, 'msearch_env.py');
  let python = false;
  for (const venvPy of venvCandidates) {
    if (!venvPy || !existsSync(venvPy)) continue;
    if (existsSync(envCheckScript)) {
      const pyCheck = spawnSync(venvPy, [envCheckScript], { stdio: 'ignore', timeout: 4_000, env, windowsHide: true });
      if (pyCheck.status === 0) {
        python = true;
        break;
      }
    }
  }

  // 3. JDK 17 (KoNLPy)
  let java = false;
  const javaCandidates = [
    ...(env.JAVA_HOME ? [path.join(env.JAVA_HOME, 'bin', platform === 'win32' ? 'java.exe' : 'java')] : []),
    'java',
  ];
  for (const javaBin of javaCandidates) {
    const javaOut = spawnSync(javaBin, ['-version'], { encoding: 'utf8', timeout: 3_000, env, windowsHide: true });
    const verText = `${javaOut.stderr || ''}${javaOut.stdout || ''}`;
    if (javaOut.status === 0 && verText.includes(`version "${expectedJava}`)) {
      java = true;
      break;
    }
  }

  // 4. OpenAI API key for embeddings
  const stateEnvFile = path.join(resolveMsearchStateDir({ env }), '.env');
  const legacyEnvFile = path.join(home, '.rubato', 'msearch', '.env');
  let apiKey = Boolean(env.OPENAI_API_KEY && env.OPENAI_API_KEY.trim());
  if (!apiKey) {
    apiKey = envFileHasOpenAiKey(stateEnvFile) || envFileHasOpenAiKey(legacyEnvFile);
  }

  const dockerAvailable = platform === 'win32' ? hasExecutable('docker', { platform, env }) : true;
  const uvAvailable = hasExecutable('uv', { platform, env });

  return {
    done: Boolean(redis && python && java && apiKey),
    redis,
    python,
    java,
    apiKey,
    expectedJava,
    dockerAvailable,
    uvAvailable,
  };
}

function saveMemoryApiKey(apiKey, { env = process.env } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new OnboardingError('invalid-key', 'OpenAI API key is required.');
  }
  const dir = resolveMsearchStateDir({ env });
  const envFile = path.join(dir, '.env');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let lines = [];
  if (existsSync(envFile)) {
    try {
      lines = readFileSync(envFile, 'utf8')
        .split(/\r?\n/)
        .filter((line) => !/^\s*(?:export\s+)?OPENAI_API_KEY\s*=/.test(line));
    } catch { lines = []; }
  }
  lines.push(`OPENAI_API_KEY=${apiKey.trim()}`);
  const tmp = `${envFile}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${lines.filter(Boolean).join('\n')}\n`, { mode: 0o600 });
  renameSync(tmp, envFile);
}

export async function launchEgoInstaller({ platform = process.platform, downloadOnly = false } = {}) {
  const url = platform === 'win32' ? EGO_INSTALLER_URLS.win32 : EGO_INSTALLER_URLS.darwin;
  const filename = platform === 'win32' ? 'egoliteSetup.exe' : 'egolite.dmg';
  const dest = path.join(tmpdir(), `rubato-${Date.now()}-${filename}`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new OnboardingError('download-failed', `Failed to download ego (lite) installer (HTTP ${res.status}).`, 502);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(dest, buf);
  if (downloadOnly) {
    return { launched: false, path: dest, url };
  }
  if (platform === 'win32') {
    const child = spawn('cmd', ['/c', 'start', '', dest], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
  } else {
    const child = spawn('open', [dest], { detached: true, stdio: 'ignore' });
    child.unref();
  }
  return { launched: true, path: dest, url };
}

export function setupMsearchVenv({ platform = process.platform, env = process.env, harnessDir = HARNESS_DIR } = {}) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const msearchDir = path.join(harnessDir, 'msearch');
  const reqFile = path.join(msearchDir, 'requirements.lock');
  if (!existsSync(reqFile)) {
    throw new OnboardingError('msearch-requirements-missing', `msearch requirements.lock not found: ${reqFile}`, 500);
  }
  const venvDir = env.MSEARCH_VENV_DIR || path.join(home, '.rubato', 'msearch', '.venv');
  mkdirSync(path.dirname(venvDir), { recursive: true });
  const venvPy = platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');

  if (hasExecutable('uv', { platform, env })) {
    const lock = readRuntimeLock(harnessDir);
    const pySpec = lock.PYTHON_VERSION || '3.12';
    const create = spawnSync('uv', ['venv', '--python', pySpec, venvDir], {
      encoding: 'utf8', timeout: 120_000, env, windowsHide: true,
    });
    if (create.status !== 0) {
      throw new OnboardingError('venv-create-failed', (create.stderr || create.stdout || 'uv venv failed').trim(), 500);
    }
    const install = spawnSync('uv', ['pip', 'install', '--python', venvPy, '-r', reqFile], {
      encoding: 'utf8', timeout: 300_000, env, windowsHide: true,
    });
    if (install.status !== 0) {
      throw new OnboardingError('venv-install-failed', (install.stderr || install.stdout || 'uv pip install failed').trim(), 500);
    }
    return { venvDir, python: venvPy, installer: 'uv' };
  }

  const basePy = platform === 'win32' ? 'python' : 'python3';
  if (!hasExecutable(basePy, { platform, env })) {
    throw new OnboardingError('python-missing', 'Neither uv nor Python was found on PATH. Install uv or Python 3.12+ first.', 400);
  }
  const create = spawnSync(basePy, ['-m', 'venv', venvDir], {
    encoding: 'utf8', timeout: 120_000, env, windowsHide: true,
  });
  if (create.status !== 0) {
    throw new OnboardingError('venv-create-failed', (create.stderr || create.stdout || 'python -m venv failed').trim(), 500);
  }
  const install = spawnSync(venvPy, ['-m', 'pip', 'install', '-r', reqFile], {
    encoding: 'utf8', timeout: 300_000, env, windowsHide: true,
  });
  if (install.status !== 0) {
    throw new OnboardingError('venv-install-failed', (install.stderr || install.stdout || 'pip install failed').trim(), 500);
  }
  return { venvDir, python: venvPy, installer: 'pip' };
}

export function createOnboardingService({
  platform = process.platform,
  env = process.env,
  harnessDir = HARNESS_DIR,
  getAuthStatus,
  getBrowserStatus,
  getCompanionStatus,
  enableCompanion,
  checkComputerUse,
  checkMemory,
  installEgo,
} = {}) {
  const readAuth = getAuthStatus ?? (async () => authService().handle('status'));
  const readBrowser = getBrowserStatus ?? (async () => browserAgentService().handle('status'));
  const readCompanion = getCompanionStatus ?? (async () => companionService().handle('status'));
  const turnOnCompanion = enableCompanion ?? (async () => companionService().handle('save-settings', { patch: { enabled: true } }));
  const readCua = checkComputerUse ?? (() => probeComputerUse({ platform, env }));
  const readMemory = checkMemory ?? (() => probeMemorySearch({ platform, env, harnessDir }));
  const runInstallEgo = installEgo ?? ((opts = {}) => launchEgoInstaller({ platform, ...opts }));

  async function buildStatus() {
    let authError = null;
    const [auth, browser, companion] = await Promise.all([
      Promise.resolve().then(readAuth).catch((err) => {
        authError = err instanceof Error ? err.message : String(err);
        return { providers: [] };
      }),
      Promise.resolve().then(readBrowser).catch(() => ({
        effectiveBackend: platform === 'win32' ? 'ego' : 'aside',
        asideSupported: platform !== 'win32',
        installed: { aside: false, ego: false },
      })),
      Promise.resolve().then(readCompanion).catch(() => ({ settings: { enabled: false }, items: [] })),
    ]);

    const connectedProviders = (auth?.providers ?? [])
      .filter((p) => p?.state === 'connected')
      .map((p) => p.id ?? p.name)
      .filter(Boolean);
    const modelsStep = {
      done: connectedProviders.length > 0,
      connectedCount: connectedProviders.length,
      connectedProviders,
      ...(authError ? { authError } : {}),
    };

    const activeBackend = browser?.effectiveBackend ?? (platform === 'win32' ? 'ego' : 'aside');
    const browserInstalled = activeBackend === 'ego'
      ? Boolean(browser?.installed?.ego)
      : Boolean(browser?.installed?.aside);
    const browserStep = {
      done: browserInstalled,
      backend: activeBackend,
      asideSupported: Boolean(browser?.asideSupported ?? platform !== 'win32'),
      installed: {
        aside: Boolean(browser?.installed?.aside),
        ego: Boolean(browser?.installed?.ego),
      },
      egoModel: browser?.egoModel ?? 'xai/grok-4.7',
      soul: probeBrowserSoul({ env, harnessDir }),
    };

    const computerUseStep = await Promise.resolve().then(readCua);
    const memoryStep = await Promise.resolve().then(readMemory);

    const segnoEnabled = Boolean(
      companion?.settings?.enabled
      ?? companion?.items?.some?.((item) => item?.settings?.enabled),
    );
    const segnoStep = {
      done: segnoEnabled,
      enabled: segnoEnabled,
    };

    const steps = {
      models: modelsStep,
      browser: browserStep,
      computerUse: computerUseStep,
      memory: memoryStep,
      segno: segnoStep,
    };
    const ordered = [modelsStep, browserStep, computerUseStep, memoryStep, segnoStep];
    const completedCount = ordered.filter((s) => s.done).length;
    const totalCount = ordered.length;

    return {
      platform,
      completedCount,
      totalCount,
      allDone: completedCount === totalCount,
      steps,
    };
  }

  return {
    async handle(action, input = {}) {
      if (action === 'status') {
        return buildStatus();
      }
      if (action === 'install-ego') {
        const result = await runInstallEgo({ downloadOnly: Boolean(input?.downloadOnly) });
        return { ...result, status: await buildStatus() };
      }
      if (action === 'apply-browser-soul') {
        const scriptPath = path.join(harnessDir, 'scripts', 'apply-browser-soul.mjs');
        const bundlePath = path.join(harnessDir, 'prompts', 'browser-soul.md');
        if (!existsSync(scriptPath)) {
          throw new OnboardingError('browser-soul-script-missing', `말투 지침 적용 스크립트를 찾지 못했습니다: ${scriptPath}`, 500);
        }
        const target = typeof input?.target === 'string' && input.target.trim() ? input.target.trim() : 'auto';
        const childEnv = process.versions.electron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env;
        const out = spawnSync(
          process.execPath,
          [scriptPath, '--target', target, '--source', bundlePath, '--json'],
          { encoding: 'utf8', timeout: 15_000, env: childEnv, windowsHide: true },
        );
        let parsed = null;
        try { parsed = JSON.parse((out.stdout || '').trim()); } catch { /* ignore */ }
        if (out.status !== 0 || !parsed?.ok) {
          const message = parsed?.error || (out.stderr || out.stdout || '말투 지침 적용에 실패했습니다.').trim();
          throw new OnboardingError('browser-soul-failed', message, 500);
        }
        return { ...parsed, status: await buildStatus() };
      }
      if (action === 'save-memory-key') {
        saveMemoryApiKey(input?.apiKey, { env });
        return buildStatus();
      }
      if (action === 'enable-segno') {
        await turnOnCompanion();
        return buildStatus();
      }
      if (action === 'setup-msearch-redis') {
        const script = path.join(harnessDir, 'msearch', 'redis-service.sh');
        if (platform !== 'win32' && existsSync(script)) {
          const out = spawnSync('bash', [script, '--apply'], { encoding: 'utf8', timeout: 60_000, env, windowsHide: true });
          if (out.status !== 0) {
            throw new OnboardingError('redis-setup-failed', (out.stderr || out.stdout || 'Redis setup failed').trim(), 500);
          }
        } else if (platform === 'win32') {
          const lock = readRuntimeLock(harnessDir);
          const image = `redis:${lock.REDIS_VERSION || '8.4.0'}`;
          const container = env.MSEARCH_REDIS_CONTAINER || 'rubato-msearch-redis';
          const port = env.MSEARCH_REDIS_PORT || '6380';
          const out = spawnSync('docker', [
            'run', '-d', '--name', container, '--restart', 'unless-stopped',
            '-p', `127.0.0.1:${port}:6379`, image, 'redis-server', '--save', '300 10', '--dir', '/data',
          ], { encoding: 'utf8', timeout: 60_000, env, windowsHide: true });
          if (out.status !== 0) {
            const start = spawnSync('docker', ['start', container], { encoding: 'utf8', timeout: 20_000, env, windowsHide: true });
            if (start.status !== 0) {
              throw new OnboardingError('redis-setup-failed', (out.stderr || start.stderr || 'Docker Redis setup failed. Is Docker Desktop running?').trim(), 500);
            }
          }
        }
        return buildStatus();
      }
      if (action === 'setup-msearch-venv') {
        const result = setupMsearchVenv({ platform, env, harnessDir });
        return { ...result, status: await buildStatus() };
      }
      throw new OnboardingError('unknown-action', `Unknown onboarding action: ${action}`, 404);
    },
  };
}

export async function handleOnboardingRequest(service, request) {
  const action = new URL(request.url).pathname.split('/').filter(Boolean).at(-1) ?? '';
  let input = {};
  if (request.method === 'POST') {
    try { input = await request.json(); } catch {
      return Response.json({ error: { code: 'bad-request', message: 'Request body must be JSON.' } }, { status: 400 });
    }
  } else if (request.method === 'GET') {
    input = Object.fromEntries(new URL(request.url).searchParams);
  } else {
    return Response.json({ error: { code: 'method', message: 'Use GET or POST.' } }, { status: 405 });
  }
  try {
    return Response.json(await service.handle(action, input));
  } catch (error) {
    const known = error instanceof OnboardingError;
    return Response.json(
      { error: { code: known ? error.code : 'failed', message: error instanceof Error ? error.message : String(error) } },
      { status: known ? error.status : 500 },
    );
  }
}

let shared;
export function onboardingService() {
  shared ??= createOnboardingService();
  return shared;
}
