#!/usr/bin/env node
// Cross-platform entry point for msearch (Windows, macOS, Linux).
// Mirrors harness/msearch/msearch without requiring /bin/bash.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MSEARCH_MJS = fileURLToPath(import.meta.url);
export const MSEARCH_DIR = path.dirname(MSEARCH_MJS);

const HELP_TEXT = [
  'msearch — 기억 검색 한 줄 진입점.',
  '',
  "  msearch '찾을 내용'      현재 프로젝트 기억과 사용자에 대한 기억에서 검색",
  "  msearch -u '내용'       사용자에 대한 기억에서만 검색",
  "  msearch -a '내용'       모든 기억에서 검색",
  '  msearch --list-scopes    색인된 저장소 목록',
  '  msearch --index          색인 갱신 (바뀐 파일만)',
  '  msearch --reindex        전체 재색인',
  '  msearch --doctor         설치 상태 진단',
  '',
].join('\n');

function resolveHome(env) {
  return env.HOME || env.USERPROFILE || homedir();
}

function pythonChildEnv(env, msearchDir) {
  const existingPyPath = env.PYTHONPATH ? `${msearchDir}${path.delimiter}${env.PYTHONPATH}` : msearchDir;
  return { ...env, PYTHONUTF8: '1', PYTHONPATH: existingPyPath };
}

function checkEnvLock(pyCmd, pyArgs, msearchDir, env) {
  const envScript = path.join(msearchDir, 'msearch_env.py');
  if (!existsSync(envScript)) return false;
  const res = spawnSync(pyCmd, [...pyArgs, envScript], {
    stdio: 'ignore',
    env: pythonChildEnv(env, msearchDir),
    windowsHide: true,
    timeout: 15_000,
  });
  return res.status === 0;
}

function canRunPython(cmd, args, env) {
  const res = spawnSync(cmd, [...args, '-c', 'import sys; print(sys.executable)'], {
    stdio: 'ignore',
    env,
    windowsHide: true,
    timeout: 5_000,
  });
  return res.status === 0;
}

/**
 * Pick the Python interpreter for msearch following harness/msearch/msearch order:
 * 1. Explicit MSEARCH_PYTHON
 * 2. Bundled <msearchDir>/.venv or user ~/.rubato/msearch/.venv that passes msearch_env.py
 * 3. System Python fallback (python / py -3 / python3 on Windows, python3 on POSIX)
 */
export function resolveMsearchPython({
  msearchDir = MSEARCH_DIR,
  env = process.env,
  platform = process.platform,
} = {}) {
  const explicit = typeof env.MSEARCH_PYTHON === 'string' ? env.MSEARCH_PYTHON.trim() : '';
  if (explicit) {
    return {
      command: explicit,
      prefixArgs: [],
      envOk: checkEnvLock(explicit, [], msearchDir, env),
    };
  }

  const home = resolveHome(env);
  const userVenv = (env.MSEARCH_VENV_DIR && env.MSEARCH_VENV_DIR.trim()) || path.join(home, '.rubato', 'msearch', '.venv');
  for (const venvDir of [path.join(msearchDir, '.venv'), userVenv]) {
    if (!venvDir) continue;
    const candidates = platform === 'win32'
      ? [path.join(venvDir, 'Scripts', 'python.exe'), path.join(venvDir, 'bin', 'python')]
      : [path.join(venvDir, 'bin', 'python'), path.join(venvDir, 'Scripts', 'python.exe')];
    for (const venvPy of candidates) {
      if (existsSync(venvPy) && checkEnvLock(venvPy, [], msearchDir, env)) {
        return { command: venvPy, prefixArgs: [], envOk: true };
      }
    }
  }

  const fallbacks = platform === 'win32'
    ? [['python', []], ['py', ['-3']], ['python3', []]]
    : [['python3', []]];
  for (const [cmd, prefixArgs] of fallbacks) {
    if (canRunPython(cmd, prefixArgs, env)) {
      return { command: cmd, prefixArgs, envOk: checkEnvLock(cmd, prefixArgs, msearchDir, env) };
    }
  }
  const defaultCmd = platform === 'win32' ? 'python' : 'python3';
  return { command: defaultCmd, prefixArgs: [], envOk: false };
}

function pingRedis(py, msearchDir, env, timeoutSec) {
  const code = [
    'import sys, msearch_config, redis',
    timeoutSec
      ? `redis.Redis.from_url(msearch_config.REDIS_URL, socket_connect_timeout=${timeoutSec}, socket_timeout=${timeoutSec}).ping()`
      : 'redis.from_url(msearch_config.REDIS_URL).ping()',
  ].join('; ');
  const res = spawnSync(py.command, [...py.prefixArgs, '-c', code], {
    stdio: 'ignore',
    env: pythonChildEnv(env, msearchDir),
    windowsHide: true,
    timeout: 10_000,
  });
  return res.status === 0;
}

function runPythonScript(py, scriptPath, args, msearchDir, env) {
  const res = spawnSync(py.command, [...py.prefixArgs, scriptPath, ...args], {
    stdio: 'inherit',
    env: pythonChildEnv(env, msearchDir),
    windowsHide: true,
  });
  if (res.error) {
    process.stderr.write(`msearch: failed to start Python (${py.command}): ${res.error.message}\n`);
    return 1;
  }
  return typeof res.status === 'number' ? res.status : 1;
}

/**
 * Resolve how any Node caller should execute msearch cleanly across macOS/Linux/Windows.
 * - `.mjs` targets run on `execPath` (with `ELECTRON_RUN_AS_NODE=1` when under Electron).
 * - An extensionless wrapper path (`.../msearch`) with a sibling `msearch.mjs` (or bare
 *   `'msearch'` when `fallbackMjs` exists) is transparently routed to `msearch.mjs` on all OSes,
 *   while explicit custom test stubs without a sibling `.mjs` run directly.
 * - On Windows, `.cmd`/`.bat` wrappers set `shell: true`.
 */
export function resolveMsearchExec(
  bin,
  args = [],
  {
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
    isElectron = Boolean(process.versions?.electron),
    fallbackMjs = MSEARCH_MJS,
  } = {},
) {
  const baseEnv = { ...env, PYTHONUTF8: '1' };
  const target = typeof bin === 'string' && bin.trim() ? bin.trim() : 'msearch';
  const runNodeScript = (scriptPath) => ({
    command: execPath,
    args: [scriptPath, ...args],
    env: isElectron ? { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' } : baseEnv,
    shell: false,
    windowsHide: true,
  });

  if (/\.mjs$/i.test(target)) {
    return runNodeScript(target);
  }

  if (target === 'msearch' && fallbackMjs && existsSync(fallbackMjs)) {
    return runNodeScript(fallbackMjs);
  }
  if (!/\.(exe|cmd|bat|com|ps1)$/i.test(target)) {
    const siblingMjs = `${target}.mjs`;
    if (existsSync(siblingMjs)) {
      return runNodeScript(siblingMjs);
    }
  }
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(target)) {
    return { command: target, args: [...args], env: baseEnv, shell: true, windowsHide: true };
  }

  return { command: target, args: [...args], env: baseEnv, shell: false, windowsHide: true };
}

export function runMsearchCli(argv = process.argv.slice(2), { msearchDir = MSEARCH_DIR, env = process.env, platform = process.platform } = {}) {
  const first = argv[0] ?? '';
  if (first === '' || first === '-h' || first === '--help') {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  const py = resolveMsearchPython({ msearchDir, env, platform });
  const doctor = path.join(msearchDir, 'msearch_doctor.py');

  if (first === '--doctor') {
    return runPythonScript(py, doctor, argv.slice(1), msearchDir, env);
  }

  if (first === '--health') {
    if (!py.envOk) {
      process.stderr.write('python 환경이 잠금과 다르다 (msearch --doctor)\n');
      return 1;
    }
    if (!pingRedis(py, msearchDir, env, 2)) {
      process.stderr.write('Redis 가 응답하지 않는다 (msearch --doctor)\n');
      return 1;
    }
    return 0;
  }

  if (!py.envOk) {
    process.stderr.write('msearch: Python 환경이 저장소 잠금과 다릅니다.\n\n');
    return runPythonScript(py, doctor, [], msearchDir, env);
  }

  if (first === '--index') {
    return runPythonScript(py, path.join(msearchDir, 'memory-index.py'), ['--incremental'], msearchDir, env);
  }
  if (first === '--reindex') {
    return runPythonScript(py, path.join(msearchDir, 'memory-index.py'), ['--force'], msearchDir, env);
  }

  if (!pingRedis(py, msearchDir, env, 0)) {
    process.stderr.write('msearch: 검색 백엔드에 연결하지 못했습니다.\n\n');
    return runPythonScript(py, doctor, [], msearchDir, env);
  }

  return runPythonScript(py, path.join(msearchDir, 'memory-search.py'), argv, msearchDir, env);
}

function isDirectEntrypoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  const normalize = (p) => {
    const resolved = path.resolve(p);
    try { return realpathSync(resolved); } catch { return resolved; }
  };
  const left = normalize(entry);
  const right = normalize(MSEARCH_MJS);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

if (isDirectEntrypoint()) {
  process.exitCode = runMsearchCli(process.argv.slice(2));
}
