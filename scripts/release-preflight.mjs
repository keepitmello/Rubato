#!/usr/bin/env node
// Fast local preflight before tagging a release:
// 1. Runs apply.test.mjs (verifies every edited T3 file is registered in upstream.json) and fast harness tests.
// 2. Applies the full Rubato overlay onto a clean detached worktree of the pinned T3 commit
//    (never mutates ~/.rubato/t3-source, cleans up immediately).
// 3. Runs mobile overlay anchor/undo & style checks (`T3_SOURCE=<worktree>`) and verifies clean `--remove` roundtrip.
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

function run(cmd, cmdArgs, options = {}) {
  const label = [cmd, ...cmdArgs].join(' ');
  console.log(`\n[preflight] ${label}`);
  execFileSync(cmd, cmdArgs, { stdio: 'inherit', cwd: repoRoot, ...options });
}

const started = Date.now();

// 1. Registration & contract checks.
run('node', ['--test', 'harness/t3-integration/test/apply.test.mjs']);
run('node', ['--test', 'harness/companion/test/media-retain.test.mjs']);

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
    ], { env: { ...process.env, T3_SOURCE: worktreeDir } });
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

const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n[preflight] All checks passed in ${elapsedSec}s (pinned T3: ${pinnedCommit.slice(0, 10)})`);
