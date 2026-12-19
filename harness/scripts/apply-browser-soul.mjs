#!/usr/bin/env node
// Apply Rubato's bundled browser conversation guide (harness/prompts/browser-soul.md)
// to local Aside SOUL.md files (with timestamped backup) or report clear guidance when
// a browser backend (e.g. ego lite) has no local SOUL.md file path so an agent can apply it.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SOURCE_PATH = path.resolve(HERE, '../prompts/browser-soul.md');

function resolveHome(env = process.env) {
  return env.HOME ?? env.USERPROFILE ?? homedir();
}

export function findAsideSoulTargets({ env = process.env } = {}) {
  const home = resolveHome(env);
  const asideRoot = path.join(home, '.aside');
  if (!existsSync(asideRoot)) {
    return { asideRoot, targets: [] };
  }
  const usersDir = path.join(asideRoot, 'u');
  const targets = [];
  if (existsSync(usersDir)) {
    for (const entry of readdirSync(usersDir)) {
      const full = path.join(usersDir, entry);
      try {
        if (statSync(full).isDirectory()) {
          targets.push(path.join(full, 'SOUL.md'));
        }
      } catch { /* ignore unreadable entries */ }
    }
  }
  targets.sort();
  return { asideRoot, targets };
}

export function probeBrowserSoul({ env = process.env, harnessDir = path.dirname(HERE) } = {}) {
  const bundlePath = path.join(harnessDir, 'prompts', 'browser-soul.md');
  const scriptPath = path.join(harnessDir, 'scripts', 'apply-browser-soul.mjs');
  const result = { applied: false, ready: false, targets: [], custom: [], bundlePath, scriptPath };
  try {
    const { targets } = findAsideSoulTargets({ env });
    result.targets = targets;
    const expected = readFileSync(bundlePath, 'utf8');
    if (!expected.trim()) return result;
    const configured = targets.filter(dest => {
      const actual = existsSync(dest) ? readFileSync(dest, 'utf8') : '';
      if (actual === expected) return true;
      if (actual.trim()) result.custom.push(dest);
      return false;
    });
    result.applied = targets.length > 0 && configured.length === targets.length;
    result.ready = targets.length > 0 && configured.length + result.custom.length === targets.length;
  } catch {
    // A missing bundle or an unreadable profile must not break the other onboarding checks.
  }
  return result;
}

function formatBackupStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function writeFileAtomic(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

export function applyBrowserSoul({
  target = 'auto',
  harnessDir = path.dirname(HERE),
  sourcePath = path.join(harnessDir, 'prompts', 'browser-soul.md'),
  env = process.env,
  dryRun = false,
  preserveExisting = false,
} = {}) {
  if (!existsSync(sourcePath)) {
    throw new Error(`번들 말투 지침 파일을 찾지 못했습니다: ${sourcePath}`);
  }
  const content = readFileSync(sourcePath, 'utf8');
  if (!content.trim()) throw new Error(`번들 말투 지침 파일이 비어 있습니다: ${sourcePath}`);
  const normalizedTarget = String(target || 'auto').trim().toLowerCase();
  if (!['auto', 'aside', 'ego'].includes(normalizedTarget)) {
    throw new Error(`지원하지 않는 대상입니다: ${target} (aside, ego, auto 중 하나를 사용하세요)`);
  }

  if (normalizedTarget === 'ego') {
    throw new Error(
      `ego (lite)는 자동으로 덮어쓸 로컬 SOUL.md 파일 경로가 없습니다. 번들 지침(${sourcePath})을 에이전트가 직접 ego 설정에 적용하거나 복사해 붙여넣어 주세요.`,
    );
  }

  const { asideRoot, targets } = findAsideSoulTargets({ env });
  if (!existsSync(asideRoot) && !preserveExisting) {
    throw new Error(
      `Aside 설정 폴더(${asideRoot})를 찾지 못했습니다. Aside를 먼저 설치·실행하거나, ego를 사용 중이라면 에이전트로 번들 지침(${sourcePath})을 적용해 주세요.`,
    );
  }

  const resolvedTargets = targets.length > 0 ? targets : [path.join(asideRoot, 'u', '0', 'SOUL.md')];
  const applied = [];
  const unchanged = [];
  const preserved = [];
  const backups = [];
  const stamp = formatBackupStamp();

  for (const dest of resolvedTargets) {
    let prev = null;
    if (existsSync(dest)) {
      prev = readFileSync(dest, 'utf8');
    }
    if (prev === content) {
      unchanged.push(dest);
      continue;
    }
    if (preserveExisting && prev?.trim()) {
      preserved.push(dest);
      continue;
    }
    if (!dryRun) {
      if (prev !== null && prev.trim().length > 0) {
        const backupPath = `${dest}.bak-${stamp}`;
        writeFileAtomic(backupPath, prev);
        backups.push(backupPath);
      }
      writeFileAtomic(dest, content);
    }
    applied.push(dest);
  }

  return {
    ok: true,
    target: 'aside',
    sourcePath,
    dryRun,
    applied,
    unchanged,
    preserved,
    backups,
  };
}

function parseArgs(argv) {
  const opts = { target: 'auto', sourcePath: DEFAULT_SOURCE_PATH, json: false, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--preserve-existing') opts.preserveExisting = true;
    else if (arg === '--target' && argv[i + 1]) { opts.target = argv[++i]; }
    else if (arg.startsWith('--target=')) { opts.target = arg.slice('--target='.length); }
    else if (arg === '--source' && argv[i + 1]) { opts.sourcePath = path.resolve(argv[++i]); }
    else if (arg.startsWith('--source=')) { opts.sourcePath = path.resolve(arg.slice('--source='.length)); }
  }
  return opts;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  try {
    const result = applyBrowserSoul(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      const total = result.applied.length + result.unchanged.length;
      process.stdout.write(`Aside 말투 지침 적용 완료 (${total}개 프로필: 변경 ${result.applied.length}, 이미 최신 ${result.unchanged.length})\n`);
      for (const b of result.backups) {
        process.stdout.write(`백업: ${b}\n`);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: message, sourcePath: opts.sourcePath })}\n`);
    } else {
      process.stderr.write(`${message}\n`);
    }
    process.exit(1);
  }
}
