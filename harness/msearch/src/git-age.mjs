// 기록의 최신성은 파일 수정 시각이 아니라 git 이력의 마지막 실질 커밋 시각에서 구한다.
// `Rubato-No-Bump-Age: true` 트레일러가 붙은 정리·망각 커밋과 과거 영어 번역 커밋은
// 최신성을 갱신하지 않는다.

import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const NO_BUMP_TRAILER_RE = /^Rubato-No-Bump-Age:\s*true\s*$/i;
const TRANSLATE_SUBJECT_RE = /^dream:\s+translate\b.*\binto English\b/i;

export function isNoBumpCommit(message) {
  const stripped = String(message).trim();
  if (!stripped) return false;
  const firstLine = stripped.split(/\r?\n/)[0].trim();
  if (TRANSLATE_SUBJECT_RE.test(firstLine)) return true;
  const paragraphs = stripped.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length) {
    for (const line of paragraphs.at(-1).split(/\r?\n/)) {
      if (NO_BUMP_TRAILER_RE.test(line.trim())) return true;
    }
  }
  return false;
}

function git(args, timeout) {
  try {
    const result = spawnSync('git', args, { encoding: 'utf8', timeout, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
    return result.status === 0 ? String(result.stdout ?? '') : null;
  } catch {
    return null;
  }
}

/** One cache per index run: repository roots and each repository's whole log, read once. */
export class GitAge {
  constructor() {
    this.roots = new Map();
    this.logs = new Map();
  }

  findRoot(directory) {
    const visited = [];
    let cur = directory;
    let found = null;
    for (;;) {
      if (this.roots.has(cur)) { found = this.roots.get(cur); break; }
      visited.push(cur);
      if (existsSync(path.join(cur, '.git'))) { found = cur; break; }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    for (const p of visited) this.roots.set(p, found);
    return found;
  }

  repoTimes(root) {
    let cached = this.logs.get(root);
    if (cached) return cached;
    const substantive = new Map();
    const oldest = new Map();
    cached = { substantive, oldest };
    this.logs.set(root, cached);
    const out = git(['-c', 'core.quotepath=off', '-C', root, 'log', '--no-merges', '--name-only', '--format=%x1e%ct%x1f%B%x1f'], 30_000);
    if (out === null) return cached;
    for (const record of out.split('\x1e')) {
      if (!record.trim()) continue;
      const parts = record.split('\x1f');
      if (parts.length < 3) continue;
      const ts = Number.parseFloat(parts[0].trim());
      if (!Number.isFinite(ts)) continue;
      const noBump = isNoBumpCommit(parts[1]);
      for (const line of parts.slice(2).join('\x1f').split(/\r?\n/)) {
        const rel = line.trim();
        if (!rel) continue;
        oldest.set(rel, ts);
        if (!noBump && !substantive.has(rel)) substantive.set(rel, ts);
      }
    }
    return cached;
  }

  follow(root, rel) {
    const out = git(['-c', 'core.quotepath=off', '-C', root, 'log', '--no-merges', '--follow', '--format=%x1e%ct%x1f%B', '--', rel], 10_000);
    if (out === null) return null;
    let fallback = null;
    for (const record of out.split('\x1e')) {
      if (!record.trim()) continue;
      const cut = record.indexOf('\x1f');
      if (cut < 0) continue;
      const ts = Number.parseFloat(record.slice(0, cut).trim());
      if (!Number.isFinite(ts)) continue;
      fallback = ts;
      if (!isNoBumpCommit(record.slice(cut + 1))) return ts;
    }
    return fallback;
  }

  /** Committer time (seconds) of the newest non-merge, non-maintenance commit touching the file; else its mtime. */
  mtime(file) {
    let resolved;
    try { resolved = realpathSync(file); } catch { resolved = path.resolve(file); }
    const root = this.findRoot(path.dirname(resolved));
    if (root !== null) {
      const rel = path.relative(root, resolved).split(path.sep).join('/');
      if (rel && !rel.startsWith('..')) {
        const { substantive, oldest } = this.repoTimes(root);
        if (substantive.has(rel)) return substantive.get(rel);
        const followed = this.follow(root, rel);
        if (followed !== null) return followed;
        if (oldest.has(rel)) return oldest.get(rel);
      }
    }
    return statSync(file).mtimeMs / 1000;
  }
}
