// Selectable models for a companion's dedicated voice-call front (`settings.call.voiceModel`).
// Reads connected native Pi providers and signed-in Antigravity ACP accounts directly from local
// state so companion settings and agent tools answer immediately without spawning a runtime.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  PRODUCT_MODEL_ORDER,
  PRODUCT_PROVIDER_ORDER,
  productCatalogLabel,
} from '../../../../packages/model-core/src/product-model-catalog.mjs';
import {
  agyAccountRawLabel,
  eligibleAgyInstances,
  isIsolatedAgyInstance,
  parseAgySettings,
  primaryAgyInstance,
} from '../../../../packages/model-core/src/agy-accounts.mjs';
import { accountHome } from '../../../companion/home.mjs';
import { agySignedIn } from '../../../companion/providers.mjs';
import { detectConnectedAuth } from '../../../pi-runtime/features/session-link/agent-allocation.mjs';

const PROVIDER_LABELS = Object.freeze({
  'openai-codex': 'OpenAI',
  anthropic: 'Anthropic',
  agy: 'Antigravity',
  xai: 'xAI',
  kiro: 'Kiro',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  'b-ai': 'b.ai',
  opengateway: 'OpenGateway',
  nanogpt: 'NanoGPT',
  'google-vertex': 'Vertex AI',
  google: 'Gemini API',
});

function readT3Settings(env, home) {
  const stateDir =
    env?.RUBATO_T3_STATE_DIR?.trim()
    || path.join(env?.RUBATO_T3_HOME?.trim() || env?.T3CODE_HOME?.trim() || path.join(home, '.rubato', 't3-home'), 'userdata');
  const settingsPath = path.join(stateDir, 'settings.json');
  if (!existsSync(settingsPath)) return null;
  try {
    return parseAgySettings(readFileSync(settingsPath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Returns selectable `{ model, name, provider, group }` entries for `settings.call.voiceModel`.
 * Primary Antigravity models use `agy/<id>`; isolated Antigravity accounts use
 * `agy/<instanceId>/<id>`; native Pi models use `<provider>/<id>`.
 */
export function availableVoiceModels(env = process.env, options = {}) {
  const home = accountHome(env);
  const authEnv = {
    ...env,
    HOME: home,
    PI_CODING_AGENT_DIR: env.RUBATO_PI_CODING_AGENT_DIR || env.PI_CODING_AGENT_DIR,
  };
  const isAgySignedIn = options.agySignedIn ?? agySignedIn;
  const readAuth = options.detectConnectedAuth ?? detectConnectedAuth;
  const t3Settings = readT3Settings(env, home);
  const eligible = t3Settings ? eligibleAgyInstances(t3Settings.providerInstances) : [];
  const primary = t3Settings ? primaryAgyInstance(t3Settings) : undefined;
  const primarySignedIn = isAgySignedIn({ env, model: 'agy/gemini-helium' });
  const active = readAuth(authEnv, { agyReady: primarySignedIn });

  const models = [];
  const seenModels = new Set();
  const push = (entry) => {
    if (seenModels.has(entry.model)) return;
    seenModels.add(entry.model);
    models.push(entry);
  };

  for (const provider of PRODUCT_PROVIDER_ORDER) {
    if (provider === 'agy') {
      const agyIds = PRODUCT_MODEL_ORDER.agy ?? [];
      const seenInstances = new Set();
      if (primarySignedIn) {
        for (const id of agyIds) {
          push({
            model: `agy/${id}`,
            name: productCatalogLabel({ provider: 'agy', id }),
            provider: 'agy',
            group: PROVIDER_LABELS.agy,
          });
        }
        if (primary) seenInstances.add(primary[0]);
      }
      for (const [instanceId, instance] of eligible) {
        if (seenInstances.has(instanceId) || !isIsolatedAgyInstance(instance)) continue;
        if (!isAgySignedIn({ env, model: `agy/${instanceId}/gemini-helium` })) continue;
        seenInstances.add(instanceId);
        const label = agyAccountRawLabel(instanceId, instance, t3Settings?.rubatoAccountNames);
        for (const id of agyIds) {
          push({
            model: `agy/${instanceId}/${id}`,
            name: productCatalogLabel({ provider: 'agy', id }),
            provider: 'agy',
            group: `${PROVIDER_LABELS.agy} · ${label}`,
          });
        }
      }
      continue;
    }
    if (!active?.all?.has(provider)) continue;
    const group = PROVIDER_LABELS[provider] ?? provider;
    for (const id of PRODUCT_MODEL_ORDER[provider] ?? []) {
      push({
        model: `${provider}/${id}`,
        name: productCatalogLabel({ provider, id }),
        provider,
        group,
      });
    }
  }
  return models;
}
