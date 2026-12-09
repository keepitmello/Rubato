// Built-in Rubato AI gateway fallback when the user has not configured a personal OPENAI_API_KEY.
// A personal key (saved in voice.json or OPENAI_API_KEY) always wins and talks directly to OpenAI.
import { createHash } from 'node:crypto';
import { homedir, hostname } from 'node:os';

export const DEFAULT_AI_GATEWAY_URL = 'https://rubato-ai-gateway.keepitmello.workers.dev';

const DISABLED_VALUES = new Set(['', '0', 'off', 'none', 'false', 'disabled']);

/**
 * Resolve the Rubato AI gateway base URL, or null when explicitly disabled.
 * Unset -> DEFAULT_AI_GATEWAY_URL. Explicitly empty / "off" / "none" -> null.
 */
export function resolveAiGatewayUrl(env = process.env) {
  if (env && Object.prototype.hasOwnProperty.call(env, 'RUBATO_AI_GATEWAY_URL')) {
    const raw = typeof env.RUBATO_AI_GATEWAY_URL === 'string' ? env.RUBATO_AI_GATEWAY_URL.trim() : '';
    if (DISABLED_VALUES.has(raw.toLowerCase())) return null;
    return raw.replace(/\/+$/, '');
  }
  return DEFAULT_AI_GATEWAY_URL;
}

/** Stable opaque device identifier for per-device daily rate-limit bucketing on the gateway. */
export function resolveVoiceDeviceId(env = process.env) {
  const explicit = typeof env?.RUBATO_DEVICE_ID === 'string' ? env.RUBATO_DEVICE_ID.trim() : '';
  if (/^[A-Za-z0-9._:-]{8,64}$/.test(explicit)) return explicit;
  const seed = `${hostname()}:${env?.HOME ?? env?.USERPROFILE ?? homedir()}`;
  return `rubato-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;
}
