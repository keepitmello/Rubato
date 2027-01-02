#!/usr/bin/env node
// Fast local preflight before tagging a release:
// 1. Runs release-asset, overlay registration, and companion tests under an isolated empty HOME
//    so tests cannot pass locally by accidentally reading ~/.agents/rubato or ~/.rubato files.
// 2. Applies the full Rubato overlay onto a clean detached worktree of the pinned T3 commit
//    (never mutates ~/.rubato/t3-source, cleans up immediately).
// 3. Runs mobile overlay anchor/undo & style checks (`T3_SOURCE=<worktree>`) and verifies clean
//    `--remove` roundtrip back to the upstream pin.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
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

// Read-only borrow of installed node_modules from t3Source into the disposable worktree,
// rewiring `@t3tools/*` workspace links to the freshly overlaid worktree packages so
// `effect-tsgo tsrs` typechecks the current Rubato overlay without mutating t3Source.
function linkWorktreeNodeModules(t3Dir, worktreeDir) {
  const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir';
  const created = [];
  const rootSrc = path.join(t3Dir, 'node_modules');
  const rootDst = path.join(worktreeDir, 'node_modules');
  if (existsSync(rootSrc) && !existsSync(rootDst)) {
    symlinkSync(rootSrc, rootDst, dirLinkType);
    created.push(rootDst);
  }
  for (const parent of ['apps', 'packages']) {
    const parentDir = path.join(t3Dir, parent);
    if (!existsSync(parentDir)) continue;
    for (const pkg of readdirSync(parentDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      const srcNm = path.join(parentDir, pkg.name, 'node_modules');
      const dstPkg = path.join(worktreeDir, parent, pkg.name);
      const dstNm = path.join(dstPkg, 'node_modules');
      if (!existsSync(srcNm) || !existsSync(dstPkg) || existsSync(dstNm)) continue;
      mkdirSync(dstNm, { recursive: true });
      created.push(dstNm);
      for (const entry of readdirSync(srcNm, { withFileTypes: true })) {
        const entrySrc = path.join(srcNm, entry.name);
        const entryDst = path.join(dstNm, entry.name);
        if (entry.name === '@t3tools' && entry.isDirectory()) {
          mkdirSync(entryDst, { recursive: true });
          for (const scoped of readdirSync(entrySrc, { withFileTypes: true })) {
            const scopedSrc = path.join(entrySrc, scoped.name);
            const scopedDst = path.join(entryDst, scoped.name);
            let target = scopedSrc;
            try {
              if (lstatSync(scopedSrc).isSymbolicLink()) {
                const resolved = path.resolve(entrySrc, readlinkSync(scopedSrc));
                const relToT3 = path.relative(t3Dir, resolved).replace(/\\/g, '/');
                if (relToT3.startsWith('packages/')) {
                  const worktreePkg = path.join(worktreeDir, relToT3);
                  if (existsSync(worktreePkg)) target = worktreePkg;
                }
              }
            } catch {}
            symlinkSync(target, scopedDst, dirLinkType);
          }
          continue;
        }
        const type = entry.isDirectory() || (entry.isSymbolicLink() && existsSync(entrySrc) && lstatSync(entrySrc).isSymbolicLink())
          ? dirLinkType
          : 'file';
        symlinkSync(entrySrc, entryDst, type);
      }
    }
  }
  return () => {
    for (const p of created.reverse()) rmSync(p, { recursive: true, force: true });
  };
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
  run('node', [
    '--test',
    'harness/t3-integration/test/gui-style.test.mjs',
    'harness/t3-integration/test/branding.test.mjs',
    'harness/t3-integration/test/windows-runtime-compat.test.mjs',
    'harness/t3-integration/test/windows-paths.test.mjs',
    'harness/t3-integration/test/release-acceptance-ci-packaging.test.mjs',
  ], { env: isolatedEnv });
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
      'harness/companion/test/apps-prompt.test.mjs',
    ], { env: isolatedEnv });
  }

  // 2. Clean apply against the exact pinned T3 commit using a temporary git worktree.
  let ranWorktreeTypecheck = false;
  const tsgoBin = path.join(
    t3Source,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'effect-tsgo.cmd' : 'effect-tsgo',
  );
  if (existsSync(path.join(t3Source, '.git'))) {
    const worktreeDir = mkdtempSync(path.join(tmpdir(), 'rubato-preflight-t3-'));
    try {
      run('git', ['-C', t3Source, 'worktree', 'add', '--detach', worktreeDir, pinnedCommit]);
      run('node', ['harness/t3-integration/apply.mjs', '--t3', worktreeDir]);
      run('node', ['harness/t3-integration/apply.mjs', '--t3', worktreeDir, '--verify']);
      const hasT3Deps = existsSync(path.join(t3Source, 'node_modules'));
      const unlinkNodeModules = hasT3Deps ? linkWorktreeNodeModules(t3Source, worktreeDir) : () => {};
      try {
        run('node', [
          '--test',
          'harness/t3-integration/test/mobile-shell.test.mjs',
          'harness/t3-integration/test/mobile-style.test.mjs',
          'harness/t3-integration/test/mobile-settings-redesign.test.mjs',
          'harness/t3-integration/test/polish.test.mjs',
          'harness/t3-integration/test/themes.test.mjs',
          ...(hasT3Deps ? ['harness/t3-integration/test/route-tree.test.mjs'] : []),
        ], { env: { ...isolatedEnv, T3_SOURCE: worktreeDir } });
        if (!skipWebGates && existsSync(tsgoBin)) {
          run('node', ['scripts/t3-typecheck-gate.mjs', '--t3', worktreeDir]);
          ranWorktreeTypecheck = true;
        }
      } finally {
        unlinkNodeModules();
      }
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
    const builtIndex = path.join(t3Source, 'apps', 'web', 'dist', 'index.html');
    if (!ranWorktreeTypecheck) {
      if (existsSync(tsgoBin)) {
        run('node', ['scripts/t3-typecheck-gate.mjs', '--t3', t3Source]);
      } else if (requireWebGates) {
        throw new Error(`Missing ${tsgoBin}; install T3 dependencies in ${t3Source} before running preflight.`);
      } else {
        console.log(`[preflight] Skipping web typecheck gate (${tsgoBin} not found).`);
      }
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
