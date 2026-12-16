import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { defaultAgySpeedStateDir } from '../agy-speed.mjs';
import { pidIsAlive } from '../session-state.mjs';
import { resolveTaskStatePath, TASK_ID } from './transcript.mjs';

export function defaultAgentControlDir(env = process.env, home = homedir()) {
  return env.RUBATO_AGENT_CONTROL_DIR?.trim() || path.join(defaultAgySpeedStateDir(env, home), 'agent-control');
}

// The project selects a namespace, never an endpoint or a credential. Only a parent
// registered in the user's private control directory can receive a request.
export function readAgentControlEndpoint(controlDir, stateDir, taskId, { cwd = process.cwd(), home } = {}) {
  if (!controlDir || !stateDir || typeof taskId !== 'string' || !TASK_ID.test(taskId)) return null;
  const resolved = resolveTaskStatePath(cwd, stateDir, home);
  let canonical;
  try { canonical = realpathSync(resolved); } catch { canonical = resolved; }
  const prefix = createHash('sha256').update(canonical).digest('hex').slice(0, 16);
  try {
    const file = path.join(controlDir, `${prefix}-${taskId}.json`);
    // The publisher writes a regular file by atomic rename. Don't follow links
    // back into a project, even if they use the correct private filename.
    if (!lstatSync(controlDir).isDirectory() || !lstatSync(file).isFile()) return null;
    const entry = JSON.parse(readFileSync(file, 'utf8'));
    if (entry.version !== 1 || entry.taskId !== taskId || entry.stateDir !== canonical) return null;
    const { url, token, pid, parentSessionId } = entry;
    if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)
      || typeof token !== 'string' || !token.trim() || !pidIsAlive(pid)) return null;
    return { url, token, pid, parentSessionId };
  } catch { return null; }
}

export async function postAgentControl(endpoint, body, pathname = '/control') {
  const response = await fetch(`${endpoint.url}${pathname}`, {
    method: 'POST',
    redirect: 'error',
    headers: { authorization: endpoint.token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw Object.assign(new Error(detail || `Agent control HTTP ${response.status}`), {
      status: response.status, code: 'agent-control-failed',
    });
  }
  return await response.json();
}
