import { AGY_CLAUDE_EFFORTS, AGY_CLAUDE_MODEL, isSupportedAgyModel } from '../../../packages/model-core/src/product-model-catalog.mjs';

// This entry is written with the session header, before inventory can open the thread.
export const SCHEDULED_AGY_ENTRY = 'rubato.scheduled-agy';
export const SCHEDULED_ACCOUNT_ERROR = 'Could not open scheduled Antigravity account';

/** The efforts an Antigravity route can be created at; the route keeps it for the session. */
export const SCHEDULED_AGY_EFFORTS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'off']);
export const SCHEDULED_AGY_CLAUDE_EFFORTS = AGY_CLAUDE_EFFORTS;
const THINKING = new Set(SCHEDULED_AGY_EFFORTS);
const CLAUDE_THINKING = new Set(SCHEDULED_AGY_CLAUDE_EFFORTS);
const HIGH_DEFAULT_AGY_MODELS = new Set(['gemini-4-neon', 'gemini-helium', 'claude-opus-5-5', 'claude-sonnet-5-5']);
const MEDIUM_DEFAULT_AGY_MODELS = new Set(['gemini-4-carbon', 'gemini-4-argon', 'gemini-4-hydrogen']);

/** Default reasoning effort for built-in Antigravity models when no effort is explicitly requested. */
export function defaultAgyThinkingLevel(model) {
  const base = typeof model === 'string' ? model.trim().toLowerCase() : '';
  if (HIGH_DEFAULT_AGY_MODELS.has(base)) return 'high';
  if (MEDIUM_DEFAULT_AGY_MODELS.has(base)) return 'medium';
  return null;
}

function validateScheduledEffort(model, slug, thinking) {
  if (thinking == null) return;
  if (!THINKING.has(thinking)) {
    throw new Error(`Invalid scheduled Antigravity selection: ${model}`);
  }
  if (AGY_CLAUDE_MODEL.test(slug) && !CLAUDE_THINKING.has(thinking)) {
    throw new Error(`Invalid scheduled Antigravity effort "${thinking}" for ${model}; supported: ${SCHEDULED_AGY_CLAUDE_EFFORTS.join(', ')}`);
  }
}

export function scheduledAgy(model, thinking) {
  if (typeof model !== 'string') return null;
  if (thinking != null && !THINKING.has(thinking)) {
    throw new Error(`Invalid scheduled Antigravity selection: ${model}`);
  }
  if (/^agy\//.test(model)) {
    const parts = model.split('/');
    if (parts.length === 2 && isSupportedAgyModel(parts[1])) {
      validateScheduledEffort(model, parts[1], thinking);
      return { provider: 'agy', instanceId: 'default', alias: 'default', model: parts[1], thinking: thinking ?? null };
    }
    if (parts.length === 3 && /^[\w.:-]+$/.test(parts[1]) && isSupportedAgyModel(parts[2])) {
      validateScheduledEffort(model, parts[2], thinking);
      return { provider: 'agy', instanceId: parts[1], alias: parts[1], model: parts[2], thinking: thinking ?? null };
    }
    throw new Error(`Invalid scheduled Antigravity selection: ${model}`);
  }
  if (!/^rubato-agy-(cli|profile)\//.test(model)) return null;
  const [provider, instanceId, slug, ...extra] = model.split('/');
  if (extra.length || !/^[\w.:-]+$/.test(instanceId) || !isSupportedAgyModel(slug ?? ''))
    throw new Error(`Invalid scheduled Antigravity selection: ${model}`);
  validateScheduledEffort(model, slug, thinking);
  return { provider, instanceId, model: slug, isolated: provider.endsWith('-profile'), thinking: thinking ?? null };
}
