// 현재 폴더가 쓰는 기억 저장소를 정한다.
//
// 규칙은 하나이고 세 곳에 똑같이 있다: 엔진 기억 컴포넌트와 꿈 CLI 가 쓰는
// `packages/memory-core/src/identity/project.ts`, 그리고 이 파일. 규칙이 갈라지면
// 검색이 엉뚱한 저장소를 가리키므로 셋을 함께 고친다.
//
//   1. 폴더 설정의 `memory.agent`(비어 있지 않고 "auto" 가 아님)가 있으면 그 이름.
//   2. git 작업 트리 안이면 저장소 루트(`git rev-parse --show-toplevel`)를 store.json
//      `roots` 에 가진 저장소. 없으면 루트 이름을 slug 로, 그 이름을 다른 루트의 저장소가
//      이미 쓰고 있으면 루트 경로의 짧은 해시를 붙인다.
//   3. 홈 디렉터리 그 자체면 `home`.
//   4. 그 밖에는 저장소가 없다.
//
// 사용자에 대한 기억은 공용 사용자 저장소(`USER_STORE`) 하나에 있다. 어느 폴더도 그 이름으로
// 풀리지 않는다(위 규칙이 만드는 이름은 [a-z0-9-] 뿐이고 이 이름엔 점이 있다).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const STORE_FILE = 'store.json';
/** 엔진 `packages/memory-core/src/identity/layout.ts` 의 USER_STORE_ID 와 같다. */
export const USER_STORE = 'user.shared';
export const HOME_STORE = 'home';
export const FALLBACK_SLUG = 'agent';
export const MAX_SLUG_LENGTH = 40;
export const NO_STORE = 'no-store';
export const EMPTY_PROJECT = 'empty-project';

export function sanitizeToSlug(value) {
  const folded = String(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const collapsed = folded.replace(/[^a-z0-9]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  const capped = collapsed.slice(0, MAX_SLUG_LENGTH).replace(/-+$/, '');
  return capped || FALLBACK_SLUG;
}

export function shortHash(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 8);
}

/** 이름 붙인 저장소의 디렉터리 이름. slug 안전하면 그대로, 아니면 해시를 붙인다. */
export function explicitStoreName(value) {
  const trimmed = String(value).trim();
  const slug = sanitizeToSlug(trimmed);
  return trimmed === slug ? slug : `${slug}-${shortHash(trimmed)}`;
}

function realpath(p) {
  try { return realpathSync(p); } catch { return path.resolve(p); }
}

function isFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

/** cwd 에서 위로 올라가며 처음 만난 `.rubato/rubato.jsonc` 의 memory.agent. 주석이 섞인 jsonc 라 정규식으로 뽑는다. */
export function explicitAgentName(cwd) {
  let dir = realpath(cwd);
  for (;;) {
    const config = path.join(dir, '.rubato', 'rubato.jsonc');
    if (isFile(config)) {
      let text;
      try { text = readFileSync(config, 'utf8'); } catch { return null; }
      text = text.replace(/\/\/[^\n]*/g, '');
      const match = /"memory"\s*:\s*\{[^{}]*"agent"\s*:\s*"([^"]*)"/.exec(text);
      if (!match) return null;
      const value = match[1].trim();
      return value === '' || value === 'auto' ? null : value;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function gitRoot(cwd) {
  let result;
  try {
    result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 5000, windowsHide: true });
  } catch {
    return null;
  }
  const out = String(result.stdout ?? '').trim();
  if (result.status !== 0 || !out) return null;
  return realpath(out);
}

export function readStoreRecord(storeDir) {
  let value;
  try { value = JSON.parse(readFileSync(path.join(storeDir, STORE_FILE), 'utf8')); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    roots: Array.isArray(value.roots) ? value.roots.filter((item) => typeof item === 'string') : [],
    home: value.home === true,
  };
}

export function listStoreDirs(agentsDir) {
  try {
    return readdirSync(agentsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || (entry.isSymbolicLink() && isDir(path.join(agentsDir, entry.name))))
      .map((entry) => entry.name)
      .sort(byCodePoint);
  } catch {
    return [];
  }
}

function isDir(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

/** Python 의 문자열 정렬(코드 포인트 순)과 같은 비교. localeCompare 는 순서가 다르다. */
export function byCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function storeForRoot(agentsDir, root) {
  for (const store of listStoreDirs(agentsDir)) {
    const record = readStoreRecord(path.join(agentsDir, store));
    if (record && record.roots.includes(root)) return store;
  }
  const name = sanitizeToSlug(path.basename(root));
  const taken = readStoreRecord(path.join(agentsDir, name));
  if (taken && (taken.home || taken.roots.length > 0)) return `${name}-${shortHash(root)}`;
  return name;
}

/** cwd 가 쓰는 저장소 이름. 없으면 null. 아무것도 만들지 않는다. */
export function resolveStore(cwd, agentsDir, home) {
  const explicit = explicitAgentName(cwd);
  if (explicit !== null) return explicitStoreName(explicit);
  const root = gitRoot(cwd);
  if (root !== null) return storeForRoot(agentsDir, root);
  if (home && realpath(cwd) === realpath(home)) return HOME_STORE;
  return null;
}

/**
 * 검색할 저장소 집합과 결과에 붙일 알림. 집합이 null 이면 전체.
 * 기본은 현재 저장소와 사용자 저장소. 묻지 않으면 넓히지 않는다.
 */
export function searchScopes(current, indexed, { everything = false, scope = null, userOnly = false } = {}) {
  if (everything) return { scopes: null, notice: null };
  if (scope) return { scopes: new Set([scope]), notice: null };
  if (userOnly) return { scopes: new Set([USER_STORE]), notice: null };
  if (current === null || current === undefined) return { scopes: new Set([USER_STORE]), notice: NO_STORE };
  return { scopes: new Set([current, USER_STORE]), notice: indexed.includes(current) ? null : EMPTY_PROJECT };
}

/** 색인의 rel_path(`<저장소>/repo/...`)가 집합 안의 저장소 것인가. null 이면 전부. */
export function inScopes(relPath, scopes) {
  return scopes === null || scopes === undefined || scopes.has(String(relPath).split('/', 1)[0]);
}
