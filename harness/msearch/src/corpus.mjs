// 색인 대상 파일 목록. 색인과 신선도 검사가 같은 목록을 본다 — 네트워크도 내용 읽기도 없다.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { byCodePoint } from './scope.mjs';

function realpath(p) {
  try { return realpathSync(p); } catch { return path.resolve(p); }
}

function stat(p) {
  try { return statSync(p); } catch { return null; }
}

const toPosix = (p) => p.split(path.sep).join('/');

/** `child` 가 `parent` 안이면 posix 상대경로, 아니면 null. */
export function relativeInside(parent, child) {
  const rel = path.relative(parent, child);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return rel === '' ? '' : null;
  return toPosix(rel);
}

/**
 * 루트 기준 이름. 루트 밖(링크로 걸린 레포 문서 같은 것)은 `~/` 로 시작하는 홈 기준이나 절대 경로다.
 * 접두어가 없으면 홈의 work/x.md 와 루트의 work/x.md 가 같은 이름(같은 file id·조각 키)이 되어
 * 한쪽이 사라진다.
 */
export function relPath(file, root, home) {
  const resolved = realpath(file);
  const inside = relativeInside(realpath(root), resolved);
  if (inside) return inside;
  const underHome = home ? relativeInside(realpath(home), resolved) : null;
  if (underHome) return `~/${underHome}`;
  return toPosix(resolved);
}

export function sha1(text) {
  return createHash('sha1').update(text, 'utf8').digest('hex');
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function fileId(rel) {
  return sha1(rel).slice(0, 16);
}

/**
 * 링크된 폴더는 실제 경로로 한 번씩만 따라간다. 링크가 위로 되돌아오는 고리여도 끝난다.
 * `skipDir(realDir)` 가 true 인 폴더는 들어가지 않는다 — 제외 규칙에 걸린 폴더(.git 등)의
 * 파일은 어차피 빠지므로 걸어 들어갈 이유가 없다.
 */
export function* walkMarkdown(directory, skipDir = () => false) {
  const seen = new Set();
  function* walk(dir) {
    const real = realpath(dir);
    if (seen.has(real)) return;
    seen.add(real);
    if (skipDir(real)) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const dirs = [];
    const files = [];
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      let kind = entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : null;
      if (entry.isSymbolicLink()) {
        const target = stat(full);
        kind = target?.isDirectory() ? 'dir' : target?.isFile() ? 'file' : null;
      }
      if (kind === 'dir') dirs.push(entry.name);
      else if (kind === 'file' && entry.name.endsWith('.md')) files.push(full);
    }
    files.sort((a, b) => byCodePoint(path.basename(a), path.basename(b)));
    yield* files;
    dirs.sort(byCodePoint);
    for (const name of dirs) yield* walk(path.join(dir, name));
  }
  yield* walk(directory);
}

function excluded(rel, config) {
  const wrapped = `/${rel}/`;
  if (config.excludeFragments.some((fragment) => wrapped.includes(fragment))) return true;
  return config.include === null && rel.startsWith('archive/');
}

/** 선택된 코퍼스: 색인과 신선도가 같은 목록을 쓴다. `[{ file, rel }]`, rel 순. */
export function corpusFiles(config) {
  const root = config.memoryRoot;
  const realRoot = realpath(root);
  const found = new Map();
  const nameOf = (resolved) => relativeInside(realRoot, resolved) || toPosix(resolved);
  // 폴더 이름만으로 이미 제외가 확정되면 들어가지 않는다. `/x/` 꼴의 조각은 폴더 안 모든 파일에 같이 걸린다.
  const skipDir = (realDir) => {
    const rel = nameOf(realDir);
    if (!rel) return false;
    return config.excludeFragments.some((fragment) => `/${rel}/`.includes(fragment))
      || (config.include === null && `${rel}/`.startsWith('archive/'));
  };
  for (const relative of config.include ?? ['.']) {
    const source = path.join(root, relative);
    const info = stat(source);
    const paths = info?.isFile() ? [source] : info?.isDirectory() ? walkMarkdown(source, skipDir) : [];
    for (const file of paths) {
      if (!file.endsWith('.md') || !stat(file)?.isFile()) continue;
      const resolved = realpath(file);
      const rel = nameOf(resolved);
      if (excluded(rel, config)) continue;
      if (!found.has(resolved)) found.set(resolved, file);
    }
  }
  return [...found.values()]
    .map((file) => ({ file, rel: relPath(file, root, config.home) }))
    .sort((a, b) => byCodePoint(a.rel, b.rel));
}

export const FINGERPRINT_VERSION = 'node-v3';

export function fingerprintOf(bytes) {
  return `${FINGERPRINT_VERSION}:${sha256(bytes)}`;
}

export function readFingerprint(file) {
  return fingerprintOf(readFileSync(file));
}

/** 크기와 나노초 수정 시각. 둘 다 같으면 내용을 다시 해시하지 않는다. */
export function statKey(file) {
  try {
    const info = statSync(file, { bigint: true });
    return `${info.size}:${info.mtimeNs}`;
  } catch {
    return '';
  }
}
