#!/usr/bin/env node
// Fast local preflight before tagging a release:
// 1. Runs release-asset, overlay registration, and companion tests under an isolated empty HOME
//    so tests cannot pass locally by accidentally reading ~/.agents/rubato or ~/.rubato files.
// 2. Applies the full Rubato overlay onto a clean detached worktree of the pinned T3 commit
//    (never mutates ~/.rubato/t3-source, cleans up immediately).
// 3. Runs mobile overlay anchor/undo & style checks (`T3_SOURCE=<worktree>`) and verifies clean
//    `--remove` roundtrip back to the upstream pin.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const upstreamPath = path.join(repoRoot, 'harness/t3-integration/upstream.json');
const upstream = JSON.parse(readFileSync(upstreamPath, 'utf8'));
const pinnedCommit = upstream.upstreamCommit;

const args = process.argv.slice(2);
const t3ArgIndex = args.indexOf('--t3-source');
const t3Source = t3ArgIndex >= 0 && args[t3ArgIndex + 1]
  ? path.resolve(args[t3ArgIndex + 1])
  : path.join(homedir(), '.rubato', 't3-source');
const skipWebGates = args.includes('--skip-web-gates');
const requireWebGates = args.includes('--require-web-gates');

function run(cmd, cmdArgs, options = {}) {
  const label = [cmd, ...cmdArgs].join(' ');
  console.log(`\n[preflight] ${label}`);
  execFileSync(cmd, cmdArgs, { stdio: 'inherit', cwd: repoRoot, ...options });
}

const started = Date.now();
const cleanHome = mkdtempSync(path.join(tmpdir(), 'rubato-preflight-home-'));
const isolatedEnv = {
  ...process.env,
  HOME: cleanHome,
  USERPROFILE: cleanHome,
};
delete isolatedEnv.RUBATO_PROMPTS_DIR;
delete isolatedEnv.RUBATO_HOME;

try {
  // 1. Registration, release-asset, and companion checks under a CI-like empty HOME.
  run('node', ['scripts/check-no-prose-tests.mjs'], { env: isolatedEnv });
  run('node', ['--test', 'scripts/check-no-prose-tests.test.mjs'], { env: isolatedEnv });
  run('node', ['--test', 'scripts/stage-release-assets.test.mjs'], { env: isolatedEnv });
  run('node', ['--test', 'scripts/t3-typecheck-gate.test.mjs'], { env: isolatedEnv });
  run('node', ['--test', 'scripts/t3-web-smoke.test.mjs'], { env: isolatedEnv });
  run('node', ['--test', 'harness/t3-integration/test/apply.test.mjs'], { env: isolatedEnv });
  run('node', ['--test', 'harness/t3-integration/test/bundle-windows-runtime.test.mjs'], { env: isolatedEnv });
  const hasCompanionDeps = existsSync(path.join(repoRoot, 'packages/rubato-config-core/node_modules'))
    && existsSync(path.join(repoRoot, 'harness/companion/call-agent/node_modules'));
  if (hasCompanionDeps) {
    run('npm', ['--prefix', 'harness/companion', 'test'], { env: isolatedEnv });
  } else {
    run('node', [
      '--test',
      'harness/companion/test/media-retain.test.mjs',
      'harness/companion/test/settlement.test.mjs',
      'harness/companion/test/settings.test.mjs',
    ], { env: isolatedEnv });
  }

  // 2. Clean apply against the exact pinned T3 commit using a temporary git worktree.
  if (existsSync(path.join(t3Source, '.git'))) {
    const worktreeDir = mkdtempSync(path.join(tmpdir(), 'rubato-preflight-t3-'));
    try {
      run('git', ['-C', t3Source, 'worktree', 'add', '--detach', worktreeDir, pinnedCommit]);
      run('node', ['harness/t3-integration/apply.mjs', '--t3', worktreeDir]);
      run('node', ['harness/t3-integration/apply.mjs', '--t3', worktreeDir, '--verify']);
      run('node', [
        '--test',
        'harness/t3-integration/test/mobile-shell.test.mjs',
        'harness/t3-integration/test/mobile-style.test.mjs',
        'harness/t3-integration/test/mobile-settings-redesign.test.mjs',
      ], { env: { ...isolatedEnv, T3_SOURCE: worktreeDir } });
      run('node', ['harness/t3-integration/apply.mjs', '--t3', worktreeDir, '--remove']);
      const dirty = execFileSync('git', ['-C', worktreeDir, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
      if (dirty) {
        throw new Error(`Clean --remove roundtrip left modified files in T3 worktree:\n${dirty}`);
      }
    } finally {
      try {
        execFileSync('git', ['-C', t3Source, 'worktree', 'remove', '--force', worktreeDir], { stdio: 'ignore' });
      } catch {
        rmSync(worktreeDir, { recursive: true, force: true });
      }
    }
  } else {
    console.log(`[preflight] Skipping clean worktree apply (${t3Source} not found); pass --t3-source <path> to enable.`);
  }

  // 3. T3 web TypeScript typecheck gate + headless `/` boot smoke against the installed T3 tree.
  if (!skipWebGates) {
    const tsgoBin = path.join(
      t3Source,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'effect-tsgo.cmd' : 'effect-tsgo',
    );
    const builtIndex = path.join(t3Source, 'apps', 'web', 'dist', 'index.html');
    if (existsSync(tsgoBin)) {
      run('node', ['scripts/t3-typecheck-gate.mjs', '--t3', t3Source]);
    } else if (requireWebGates) {
      throw new Error(`Missing ${tsgoBin}; install T3 dependencies in ${t3Source} before running preflight.`);
    } else {
      console.log(`[preflight] Skipping web typecheck gate (${tsgoBin} not found).`);
    }
    if (existsSync(builtIndex)) {
      run('node', ['scripts/t3-web-smoke.mjs', '--t3', t3Source]);
    } else if (requireWebGates) {
      throw new Error(`Missing ${builtIndex}; build apps/web in ${t3Source} before running preflight.`);
    } else {
      console.log(`[preflight] Skipping web boot smoke (${builtIndex} not found).`);
    }
  }
} finally {
  rmSync(cleanHome, { recursive: true, force: true });
}

const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n[preflight] All checks passed in ${elapsedSec}s (pinned T3: ${pinnedCommit.slice(0, 10)})`);
