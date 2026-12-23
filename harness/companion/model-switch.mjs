// A request belongs to the session that accepted it. The control tower consumes it only
// when idle, via the same desktop route as a picker change (including thread persistence).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { companionHomeFor, writeFileAtomic } from './home.mjs';
import { validModelSelection } from './registry.mjs';

const file = env => path.join(companionHomeFor(env), 'model-switch.json');
function save(env, value) {
  writeFileAtomic(file(env), JSON.stringify(value) + '\n', env);
  return value;
}
export function modelSwitch(env, sessionId) {
  let value;
  try { value = JSON.parse(readFileSync(file(env), 'utf8')); } catch { return null; }
  return sessionId && value?.sessionId === sessionId ? value : null;
}
export function queueSwitch(env, sessionId, threadId, modelSelection, freshContext) {
  const { options, ...target } = modelSelection ?? {};
  const selection = validModelSelection(target);
  if (options !== undefined && !Array.isArray(options)) throw new Error('Expected model options');
  return save(env, { id: randomUUID(), sessionId, threadId, status: 'queued',
    modelSelection: { ...selection, ...(options ? { options } : {}) }, freshContext, at: Date.now() });
}
export async function flushSwitch(env, sessionId, request) {
  const pending = modelSwitch(env, sessionId);
  if (pending?.status !== 'queued') return false;
  const { threadId, modelSelection, freshContext } = pending;
  let status = 'applied';
  try {
    if (Date.now() - pending.at > 3600_000) throw new Error('Expired');
    if (!request) {
      const { createContext } = await import('../scripts/control/context.mjs');
      request = createContext({ env }).request;
    }
    await request('/rubato/companion-room/model', { method: 'POST', body: { threadId, modelSelection, freshContext } });
  } catch (error) {
    if (error.message.includes('Wait for the companion to finish')) return true;
    status = 'failed';
  }
  if (modelSwitch(env, sessionId)?.id === pending.id) save(env, { ...pending, status, finishedAt: Date.now() });
  return true;
}
