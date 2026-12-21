// Check the effective Dream, Titles and worker defaults without pinning them into user settings.
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { connectedDreamModels } from '../../../../packages/model-core/src/dream-defaults.mjs';
import { isAgyModelId } from '../../../../packages/model-core/src/agy-acp-run.mjs';
import { launchProductModel } from '../../../../packages/model-core/src/product-model-catalog.mjs';
import { readAllocation, resolveSeat } from '../../../pi-runtime/features/session-link/agent-allocation.mjs';
import { TITLE_SYSTEM_PROMPT, buildTitlePrompt, parseTitle, resolveDefaultTitleModels, titleLadder } from '../../../pi-runtime/features/session-title/session-title.mjs';
import { withStandardToolEnv } from '../../../rubato-pi/src/runtime-paths.mjs';
import { resolveMemoryCliInvocation } from '../../../scripts/rubato-memory-cli.mjs';
import { runPrint, stockEngineLaunch } from '../stats/stories.mjs';
import { hasPendingDreamCategory, readUserDreamConfig } from '../memory/dream-config.mjs';

const harness = fileURLToPath(new URL('../../../', import.meta.url));
const aliases = new Map([['codex', 'openai-codex'], ['claude', 'anthropic'], ['claude-code', 'anthropic'], ['antigravity', 'agy']]);
const provider = (value) => aliases.get(value) ?? value;
const flatten = ({ provider, id, reasoning }) => ({ model: `${provider}/${id}`, ...(reasoning && { reasoning }) });

function inspect({ env = process.env, connectedProviders = [] }) {
  const { config, layers } = readUserDreamConfig(env);
  const invalid = (x) => x !== undefined && (!x || typeof x !== 'object' || Array.isArray(x));
  if (invalid(config.titles) || layers.some(({ value }) => [value, value?.memory, value?.memory?.dream, value?.providers].some(invalid))) {
    return { done: false, error: 'invalid-config' };
  }
  const disabledIds = layers.findLast(({ value }) => value.providers?.disabled !== undefined)?.value.providers.disabled ?? [];
  const disabled = new Set(disabledIds.map((id) => provider(id.trim().toLowerCase())));
  const connected = new Set(connectedProviders.map((id) => provider(id.trim().toLowerCase())).filter((id) => !disabled.has(id)));
  const available = ({ model }) => connected.has(model.split('/')[0]);
  const allocation = readAllocation({ env, connected });
  if (allocation.configError) return { done: false, error: 'invalid-allocation' };
  const workers = resolveSeat(allocation.allocation, 'workerMain').models;
  const lightWorkers = resolveSeat(allocation.allocation, 'workerLight').models;
  const dream = layers.findLast(({ value }) => value.memory?.dream?.models !== undefined)?.value.memory.dream.models;
  const dreamModels = (Array.isArray(dream) && dream.length > 0
    ? titleLadder(dream).map(flatten)
    : hasPendingDreamCategory(layers) ? []
      : connectedDreamModels(connected).map(({ model, thinking }) => ({ model, ...(thinking && { reasoning: thinking }) })));
  const explicitTitles = titleLadder(config.titles?.models);
  const titleModels = (explicitTitles.length ? explicitTitles : resolveDefaultTitleModels({ connected })).map(flatten);
  const done = [dreamModels, titleModels, workers, lightWorkers].every((models) => models.some(available));
  return { done, dreamModels, titleModels, workers, lightWorkers, connectedProviders: [...connected], ...(!done && { error: connected.size ? 'missing-usable-model' : 'no-connected-provider' }) };
}

export async function auxiliaryStatus(options = {}) {
  try { return inspect(options); } catch { return { done: false, error: 'unreadable-config' }; }
}

// Keep the onboarding action available for existing clients; there is nothing to write.
export const configureAuxiliary = auxiliaryStatus;

async function checkDream(models, context) {
  const cli = resolveMemoryCliInvocation('dream', ['--onboarding-smoke', JSON.stringify(models)], context);
  if (!cli.ok) return { done: false, error: 'dream-runtime-unavailable' };
  const { stdout } = await promisify(execFile)(cli.command, cli.args, { env: cli.env, windowsHide: true, timeout: 180_000 });
  const result = JSON.parse(stdout);
  if (result.done && !(result.records > 0 && result.models?.length >= 2 && result.models.every((id) => models.some(({ model }) => model === id)))) {
    return { done: false, error: 'invalid-dream-result' };
  }
  return result;
}

async function checkTitle(models, { repoRoot, env }) {
  const prompt = buildTitlePrompt([{ n: 1, text: 'Add CSV exports to the inventory report.' }], '', 'English');
  for (const { model, reasoning } of models) {
    try {
      const launch = isAgyModelId(model) ? undefined : await stockEngineLaunch(repoRoot, env);
      // Some print-mode models answer in plain text. Ask once more for the actual wire format;
      // only a response the session-title parser accepts counts as success.
      for (const message of [prompt, `${prompt}\n\nReturn the title enclosed in <title> and </title> tags.`]) {
        const raw = await runPrint({ launch, env, model: launchProductModel(model), reasoning, systemPrompt: TITLE_SYSTEM_PROMPT, prompt: message, timeoutMs: 45_000 });
        const title = parseTitle(raw);
        if (title) return { done: true, model, title };
      }
    } catch { /* Try the next configured model. Never expose provider stderr. */ }
  }
  return { done: false, error: 'title-generation-failed' };
}

export async function smokeAuxiliary(options = {}) {
  const status = await auxiliaryStatus(options);
  if (!status.done) return status;
  const { platform = process.platform, harnessDir = harness } = options;
  const env = withStandardToolEnv(options.env ?? process.env, { platform, ensureAgentDir: true });
  const context = { env, platform, repoRoot: resolve(harnessDir, '..') };
  const available = ({ model }) => status.connectedProviders.includes(model.split('/')[0]);
  const dream = await checkDream(status.dreamModels.filter(available), context).catch(() => ({ done: false, error: 'dream-runtime-failed' }));
  const title = await checkTitle(status.titleModels.filter(available), context);
  return { done: dream.done === true && title.done, dream, title };
}
