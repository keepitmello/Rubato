import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MSEARCH_MJS, resolveMsearchExec } from '../../../msearch/msearch.mjs';
import { loadConfig } from '../../../msearch/src/config.mjs';
import { BLOCK_HEADER } from '../../../msearch/src/intent.mjs';
import { resolveStore, USER_STORE, HOME_STORE } from '../../../msearch/src/scope.mjs';

// -k limits memory only. Reserve a separate share for intent records appended last.
export function boundSearchOutput(raw) {
  const text = raw.trim();
  const split = text.indexOf(`\n${BLOCK_HEADER}`);
  if (text.length <= 8000 || split < 0) return text.slice(0, 8000);
  const memory = Math.min(split, Math.max(5000, 8000 - (text.length - split)));
  return text.slice(0, memory) + text.slice(split, split + 8000 - memory);
}

export async function search(query, root, limit = 5, { env = process.env, run = promisify(execFile) } = {}) {
  const { memoryRoot, home } = loadConfig(env);
  const store = root === undefined ? null : resolveStore(root, memoryRoot, home);
  if (root !== undefined && (!store || store === USER_STORE || store === HOME_STORE)) throw new Error('No project store');
  const scope = store ? ['--scope', store] : ['--all'];
  const spec = resolveMsearchExec(MSEARCH_MJS, [...scope, '-k', String(limit), '--', query], { env });
  const { stdout } = await run(spec.command, spec.args, {
    cwd: root ?? home, env: spec.env, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024,
  });
  return boundSearchOutput(stdout);
}
