#!/usr/bin/env node
// msearch — 기억 검색 한 줄 진입점 (Windows, macOS, Linux).
//
// Node 24+ 하나로 돈다: 색인은 Node 내장 SQLite(FTS5 BM25 + 벡터), 한국어는 조사·어미를 떼는
// 질의 처리와 FTS5 앞부분 일치로 찾는다. Docker·Redis·JDK·Python 은 쓰지 않는다.
// 임베딩·번역은 OPENAI_API_KEY 가 있으면 OpenAI 로, 없으면 Rubato AI 게이트웨이로 간다.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MSEARCH_MJS = fileURLToPath(import.meta.url);
export const MSEARCH_DIR = path.dirname(MSEARCH_MJS);

export const HELP_TEXT = [
  'msearch — 기억 검색 한 줄 진입점.',
  '',
  "  msearch '찾을 내용'      현재 프로젝트 기억과 사용자에 대한 기억에서 검색",
  "  msearch -u '내용'       사용자에 대한 기억에서만 검색",
  "  msearch -a '내용'       모든 기억에서 검색",
  "  msearch --scope <id> '내용'  한 저장소로 좁혀서",
  '  msearch --list-scopes    색인된 저장소 목록',
  '  msearch --index          색인 갱신 (바뀐 파일만)',
  '  msearch --reindex        전체 재색인',
  '  msearch --doctor         설치 상태 진단 (--json 이면 구조화된 결과)',
  '',
].join('\n');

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
  // MSEARCH_BIN may still point at an older Python wrapper on some machines; UTF-8 keeps its Korean output
  // readable on Windows pipes. Harmless for the Node entry point.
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

/** The checks a session start runs: can search run here at all (node:sqlite with FTS5, the index openable). */
async function health(env, stderr) {
  const { nodeVersionOk, MIN_NODE } = await import('./src/doctor.mjs');
  if (!nodeVersionOk()) {
    stderr.write(`Node ${process.versions.node} 은 node:sqlite 가 없다 — Node ${MIN_NODE.join('.')}+ 필요 (msearch --doctor)\n`);
    return 1;
  }
  try {
    const { loadConfig } = await import('./src/config.mjs');
    const { openStore } = await import('./src/store.mjs');
    const store = await openStore(loadConfig(env));
    store.get("SELECT count(*) AS n FROM chunks_fts WHERE chunks_fts MATCH 'msearch'");
    store.close();
    return 0;
  } catch (error) {
    stderr.write(`색인 DB 를 못 연다: ${error?.message ?? error} (msearch --doctor)\n`);
    return 1;
  }
}

/** One msearch command. Returns the exit code. */
export async function runMsearchCli(argv = process.argv.slice(2), {
  env = process.env, cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr, fetchImpl = globalThis.fetch,
} = {}) {
  const first = argv[0] ?? '';
  if (first === '' || first === '-h' || first === '--help') {
    stdout.write(HELP_TEXT);
    return 0;
  }
  try {
    if (first === '--doctor') {
      const { runDoctorCli } = await import('./src/doctor.mjs');
      return await runDoctorCli(argv.slice(1), { env, stdout, fetchImpl });
    }
    if (first === '--health') return await health(env, stderr);
    if (first === '--index' || first === '--reindex') {
      const { runIndexCli } = await import('./src/cli.mjs');
      return await runIndexCli({ incremental: first === '--index', env, stdout, stderr, fetchImpl });
    }
    const { runSearchCli } = await import('./src/cli.mjs');
    return await runSearchCli(argv, { env, cwd, stdout, stderr, fetchImpl });
  } catch (error) {
    if (error?.code === 'ERR_UNKNOWN_BUILTIN_MODULE' || /node:sqlite/.test(String(error?.message))) {
      stderr.write(`msearch: 이 Node(${process.versions.node})에는 node:sqlite 가 없다. Node 22.13+ 가 필요하다 (msearch --doctor).\n`);
      return 1;
    }
    stderr.write(`msearch: ${error?.stack ?? error}\n`);
    return 1;
  }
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
  const code = await runMsearchCli(process.argv.slice(2));
  // stdout 이 파이프일 때 다 비운 뒤에 끝낸다.
  process.exitCode = code;
}
