// Pi and Antigravity keep separate sign-ins. Resolve defaults at launch, not when
// onboarding runs: a later login or a disabled provider must take effect too.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveAgyTarget } from '../../packages/model-core/src/agy-acp-run.mjs';
import { connectedDreamModels } from '../../packages/model-core/src/dream-defaults.mjs';
import { PRODUCT_MODEL_ORDER } from '../../packages/model-core/src/product-model-catalog.mjs';
import { detectConnectedAuth } from '../pi-runtime/features/session-link/agent-allocation.mjs';
import { accountHome } from './home.mjs';

// A configured but signed-out instance is not a login. Check presence only,
// never read the OAuth file. Some local CLI installs use the OS keychain.
export function agySignedIn({ env, platform = process.platform }) {
  try {
    const home = accountHome(env, platform);
    const { binaryPath, isolated, profileArgs } = resolveAgyTarget('agy/main/check', { ...env, HOME: home }, platform);
    if (!existsSync(binaryPath)) return false;
    const profile = isolated ? path.join(profileArgs[1], 'antigravity-acp') : path.join(home, '.gemini', 'antigravity-cli');
    if (existsSync(path.join(profile, 'antigravity-oauth-token'))) return true;
    if (isolated) return false;
    const recent = JSON.parse(readFileSync(path.join(home, '.rubato', 'agy-usage.json'), 'utf8'));
    return !recent.unavailable && Array.isArray(recent.windows) && Date.now() - Date.parse(recent.checkedAt) < 300_000;
  } catch { return false; }
}

function connected(env) {
  const agentDir = env.RUBATO_PI_CODING_AGENT_DIR || env.PI_CODING_AGENT_DIR;
  return detectConnectedAuth({ ...env, HOME: accountHome(env), PI_CODING_AGENT_DIR: agentDir },
    { agyReady: agySignedIn({ env }) }).all;
}

export function defaultDreamModels(env) {
  return connectedDreamModels(connected(env));
}

/** Pi normally chooses a native model itself. Fill only an unresolved initial
 * selection; a saved selection is restored separately, never replaced here. */
export function initialCompanionModel(current, env) {
  if (current?.provider && current.provider !== 'unknown' && current.id && current.id !== 'unknown') return null;
  const active = connected(env);
  for (const provider of ['openai-codex', 'anthropic', 'agy']) {
    if (!active.has(provider)) continue;
    const model = PRODUCT_MODEL_ORDER[provider][0];
    return { instanceId: 'rubato-pi', model: provider === 'agy' ? `agy/main/${model}` : `${provider}/${model}` };
  }
  return null;
}
