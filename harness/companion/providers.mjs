// Pi and Antigravity keep separate sign-ins. Resolve defaults at launch, not when
// onboarding runs: a later login or a disabled provider must take effect too.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveAgyTarget } from '../../packages/model-core/src/agy-acp-run.mjs';
import { connectedDreamModels } from '../../packages/model-core/src/dream-defaults.mjs';
import { PRODUCT_MODEL_ORDER } from '../../packages/model-core/src/product-model-catalog.mjs';
import { detectConnectedAuth, readAllocation } from '../pi-runtime/features/session-link/agent-allocation.mjs';
import { accountHome } from './home.mjs';

// A configured but signed-out instance is not a login. Check presence only,
// never read the OAuth file. Some local CLI installs use the OS keychain.
export function agySignedIn({ env, platform = process.platform, model = 'agy/check' }) {
  try {
    const home = accountHome(env, platform);
    const { binaryPath, isolated, profileArgs } = resolveAgyTarget(model, { ...env, HOME: home }, platform);
    if (!existsSync(binaryPath)) return false;
    const profile = isolated ? path.join(profileArgs[1], 'antigravity-acp') : path.join(home, '.gemini', 'antigravity-cli');
    if (
      existsSync(path.join(profile, 'antigravity-oauth-token-unified')) ||
      existsSync(path.join(profile, 'antigravity-oauth-token'))
    ) return true;
    if (isolated) return false;
    const recent = JSON.parse(readFileSync(path.join(home, '.rubato', 'agy-usage.json'), 'utf8'));
    return !recent.unavailable && Array.isArray(recent.windows) && Date.now() - Date.parse(recent.checkedAt) < 300_000;
  } catch { return false; }
}

function providerEnv(env) {
  const agentDir = env.RUBATO_PI_CODING_AGENT_DIR || env.PI_CODING_AGENT_DIR;
  return { ...env, HOME: accountHome(env), PI_CODING_AGENT_DIR: agentDir };
}

export function defaultDreamModels(env) {
  const active = detectConnectedAuth(providerEnv(env), { agyReady: agySignedIn({ env }) });
  return connectedDreamModels(active.all);
}

/** Pi normally chooses a native model itself. Fill only an unresolved initial
 * selection; a saved selection is restored separately, never replaced here. */
export function initialCompanionModel(current, env, hasNativeModel = () => true) {
  if (current?.provider && current.provider !== 'unknown' && current.id && current.id !== 'unknown') return null;
  const authEnv = providerEnv(env);
  // An enabled ACP instance is only a candidate. Verify the particular account
  // below: a saved Primary entry may name a signed-in secondary profile.
  const active = detectConnectedAuth(authEnv);
  const { stored, recommendedModels } = readAllocation({ env: authEnv, connected: active });
  // Honor the user's Primary pool first. Keep the product's existing order
  // otherwise, across every connected provider in the catalog.
  const candidates = new Set((stored?.seats.leadMain?.models ?? []).map(entry => entry.model));
  for (const [provider, models] of Object.entries(PRODUCT_MODEL_ORDER)) {
    if (!active.all.has(provider)) continue;
    for (const id of models) candidates.add(`${provider}/${id}`);
  }
  for (const { model } of recommendedModels.leadMain) candidates.add(model);
  for (const model of candidates) {
    const split = model.indexOf('/');
    const provider = model.slice(0, split);
    if (!active.all.has(provider)) continue;
    // ACP registers with Pi only after the account has been selected.
    if (provider === 'agy' ? !agySignedIn({ env, model }) : !hasNativeModel(provider, model.slice(split + 1))) continue;
    return { instanceId: 'rubato-pi', model };
  }
  return null;
}
