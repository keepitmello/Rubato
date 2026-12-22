import { AGY_GEMINI_MODEL } from '../../../packages/model-core/src/product-model-catalog.mjs';

// This entry is written with the session header, before inventory can open the thread.
export const SCHEDULED_AGY_ENTRY = 'rubato.scheduled-agy';
export const SCHEDULED_ACCOUNT_ERROR = 'Could not open scheduled Antigravity account';

/** The efforts an Antigravity route can be created at; the route keeps it for the session. */
export const SCHEDULED_AGY_EFFORTS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'off']);
const THINKING = new Set(SCHEDULED_AGY_EFFORTS);

export function scheduledAgy(model, thinking) {
  if (typeof model !== 'string') return null;
  if (thinking != null && !THINKING.has(thinking)) {
    throw new Error(`Invalid scheduled Antigravity selection: ${model}`);
  }
  if (/^agy\//.test(model)) {
    const parts = model.split('/');
    if (parts.length === 2 && AGY_GEMINI_MODEL.test(parts[1])) {
      return { provider: 'agy', instanceId: 'default', alias: 'default', model: parts[1], thinking: thinking ?? null };
    }
    if (parts.length === 3 && /^[\w.:-]+$/.test(parts[1]) && AGY_GEMINI_MODEL.test(parts[2])) {
      return { provider: 'agy', instanceId: parts[1], alias: parts[1], model: parts[2], thinking: thinking ?? null };
    }
    throw new Error(`Invalid scheduled Antigravity selection: ${model}`);
  }
  if (!/^rubato-agy-(cli|profile)\//.test(model)) return null;
  const [provider, instanceId, slug, ...extra] = model.split('/');
  if (extra.length || !/^[\w.:-]+$/.test(instanceId) || !AGY_GEMINI_MODEL.test(slug ?? ''))
    throw new Error(`Invalid scheduled Antigravity selection: ${model}`);
  return { provider, instanceId, model: slug, isolated: provider.endsWith('-profile'), thinking: thinking ?? null };
}
