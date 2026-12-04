#!/usr/bin/env node
// Cross-platform launcher for `rubato dream` and `rubato memory` subcommands.
// Avoids /bin/sh on Windows, prefers pre-bundled Node ESM CLIs in packaged apps
// (zero Bun requirement at runtime), and falls back to Bun + TypeScript source in checkouts.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');

const SUBCOMMANDS = {
  dream: {
    bundled: ['packages', 'rubato-runtime', 'src', 'dream', 'cli.bundled.mjs'],
    source: ['packages', 'rubato-runtime', 'src', 'dream', 'cli.ts'],
  },
  memory: {
    bundled: ['packages', 'rubato-runtime', 'src', 'user-memory', 'cli.bundled.mjs'],
    source: ['packages', 'rubato-runtime', 'src', 'user-memory', 'cli.ts'],
  },
};

function findPathKey(env, platform) {
  if (platform !== 'win32') return 'PATH';
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'Path';
}

export function resolveBunExecutable({ env = process.env, platform = process.platform } = {}) {
  const home = env.HOME || env.USERPROFILE || homedir();
  const binName = platform === 'win32' ? 'bun.exe' : 'bun';
  const candidates = [];
  if (env.BUN_INSTALL?.trim()) {
    candidates.push(path.join(env.BUN_INSTALL.trim(), 'bin', binName));
  }
  candidates.push(path.join(home, '.bun', 'bin', binName));
  if (platform !== 'win32') {
    candidates.push('/opt/homebrew/bin/bun', '/usr/local/bin/bun');
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  const pathKey = findPathKey(env, platform);
  const rawPath = String(env[pathKey] ?? '');
  for (const dir of rawPath.split(path.delimiter).filter(Boolean)) {
    const file = path.join(dir, binName);
    if (existsSync(file)) return file;
  }
  return null;
}

export function resolveMemoryCliInvocation(
  subcommand,
  args = [],
  {
    repoRoot = REPO_ROOT,
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
    isElectron = Boolean(process.versions?.electron),
  } = {},
) {
  const spec = SUBCOMMANDS[subcommand];
  if (!spec) {
    return { ok: false, error: `Unknown rubato memory CLI subcommand: ${subcommand}` };
  }
  const childEnv = { ...env };
  if (typeof childEnv.ANTHROPIC_AUTH_TOKEN === 'string' && childEnv.ANTHROPIC_AUTH_TOKEN.startsWith('sk-ant-oat')) {
    delete childEnv.ANTHROPIC_AUTH_TOKEN;
  }

  const bundledPath = path.join(repoRoot, ...spec.bundled);
  if (existsSync(bundledPath)) {
    if (isElectron) childEnv.ELECTRON_RUN_AS_NODE = '1';
    return {
      ok: true,
      command: execPath,
      args: [bundledPath, ...args],
      env: childEnv,
    };
  }

  const sourcePath = path.join(repoRoot, ...spec.source);
  if (!existsSync(sourcePath)) {
    return {
      ok: false,
      error: `rubato ${subcommand} runtime is not bundled in this build (${bundledPath}).`,
    };
  }
  const bun = resolveBunExecutable({ env: childEnv, platform });
  if (!bun) {
    return {
      ok: false,
      error: `rubato ${subcommand} requires Bun when running from a source checkout.`,
    };
  }
  return {
    ok: true,
    command: bun,
    args: [sourcePath, ...args],
    env: childEnv,
  };
}

export function runMemoryCli(argv = process.argv.slice(2), options = {}) {
  const [subcommand, ...rest] = argv;
  if (!subcommand) {
    process.stderr.write('usage: rubato-memory-cli.mjs <dream|memory> [args...]\n');
    return 2;
  }
  const invocation = resolveMemoryCliInvocation(subcommand, rest, options);
  if (!invocation.ok) {
    process.stderr.write(`rubato ${subcommand}: ${invocation.error}\n`);
    return 1;
  }
  const res = spawnSync(invocation.command, invocation.args, {
    stdio: 'inherit',
    env: invocation.env,
    windowsHide: true,
  });
  if (res.error) {
    process.stderr.write(`rubato ${subcommand}: ${res.error.message}\n`);
    return 1;
  }
  return typeof res.status === 'number' ? res.status : 1;
}

function isDirectEntrypoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  const normalize = (p) => {
    const resolved = path.resolve(p);
    try { return realpathSync(resolved); } catch { return resolved; }
  };
  const left = normalize(entry);
  const right = normalize(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

if (isDirectEntrypoint()) {
  process.exitCode = runMemoryCli(process.argv.slice(2));
}
