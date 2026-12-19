// User-level settings only. Keep default selection shared with Dream, Titles and Models;
// never replace a manual ladder or change store switches, rules, or other model assignments.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { connectedDreamModels } from '../../../../packages/model-core/src/dream-defaults.mjs';
import { isAgyModelId } from '../../../../packages/model-core/src/agy-acp-run.mjs';
import { launchProductModel } from '../../../../packages/model-core/src/product-model-catalog.mjs';
import { ALLOCATION_VERSION, DEFAULTS_VERSION, readAllocation, resolveSeat } from '../../../pi-runtime/features/session-link/agent-allocation.mjs';
import { TITLE_SYSTEM_PROMPT, buildTitlePrompt, parseTitle, resolveDefaultTitleModels, titleConfigPath, titleLadder } from '../../../pi-runtime/features/session-title/session-title.mjs';
import { withStandardToolEnv } from '../../../rubato-pi/src/runtime-paths.mjs';
import { resolveMemoryCliInvocation } from '../../../scripts/rubato-memory-cli.mjs';
import { runPrint, stockEngineLaunch } from '../stats/stories.mjs';

const harness = fileURLToPath(new URL('../../../', import.meta.url));
const jsonc = createRequire(resolve(harness, '../packages/rubato-config-core/package.json'))('jsonc-parser');
const aliases = new Map([['codex', 'openai-codex'], ['claude', 'anthropic'], ['claude-code', 'anthropic'], ['antigravity', 'agy']]);
const provider = (value) => aliases.get(value) ?? value;
const flatten = ({ provider, id, reasoning }) => ({ model: `${provider}/${id}`, ...(reasoning && { reasoning }) });

function readConfig(path) {
  try {
    if (!lstatSync(path).isFile()) throw new Error('Not a regular config file');
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

function save(path, original, text) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (original === undefined) return writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    if (readConfig(path) !== original) throw new Error('Config changed');
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function inspect({ env = process.env, connectedProviders = [] }, configure = false) {
  const path = titleConfigPath(env.HOME ?? env.USERPROFILE ?? homedir());
  const original = readConfig(path);
  let text = original?.trim() ? original : '{\n}\n';
  const errors = [];
  const config = jsonc.parse(text, errors, { allowTrailingComma: true });
  const invalid = (x) => x !== undefined && (!x || typeof x !== 'object' || Array.isArray(x));
  if (errors.length || !config || [config, config.memory, config.memory?.dream, config.titles, config.providers].some(invalid)) {
    return { done: false, error: 'invalid-config' };
  }
  // Same layer order as the dream CLI's Senpi view. Titles read the root setting only.
  const profileName = env.RUBATO_PROFILE || env.OCX_PROFILE || env.OPENCODE_CONFIG_DIR?.match(/(?:^|[\\/])profiles[\\/]([^\\/]+)[\\/]*$/)?.[1];
  const profile = profileName ? config.profiles?.[profileName] : undefined;
  const layers = [config, config['[senpi]'], profile, profile?.['[senpi]']].filter(Boolean);
  const disabled = new Set(layers.flatMap((layer) => layer.providers?.disabled ?? []).map((id) => provider(id.trim().toLowerCase())));
  const connected = new Set(connectedProviders.map((id) => provider(id.trim().toLowerCase())).filter((id) => !disabled.has(id)));
  const available = ({ model }) => connected.has(model.split('/')[0]);
  const allocation = readAllocation({ env, connected });
  if (allocation.configError) return { done: false, error: 'invalid-allocation' };
  const workers = resolveSeat(allocation.allocation, 'workerMain').models;
  const edits = [];
  const dream = layers.reduce((merged, layer) => ({ ...merged, ...layer.memory?.dream }), {});
  // Don't shadow a pending category migration.
  const legacy = layers.some((layer) => layer.categories || layer.memory?.dream?.category !== undefined);
  if (configure && dream.models === undefined && !legacy) {
    const models = connectedDreamModels(connected).map(({ model, thinking }) => ({ model, ...(thinking && { reasoning: thinking }) }));
    if (models.length) edits.push([['memory', 'dream', 'models'], models]);
  }
  if (configure && config.titles?.models === undefined) {
    const models = resolveDefaultTitleModels({ connected }).map(flatten);
    if (models.length) edits.push([['titles', 'models'], models]);
  }
  if (edits.length) {
    const formattingOptions = { insertSpaces: true, tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' };
    for (const [keys, models] of edits) text = jsonc.applyEdits(text, jsonc.modify(text, keys, models, { formattingOptions }));
    save(path, original, text);
  }
  if (configure && workers.length && !allocation.stored && readConfig(allocation.configPath) === undefined) {
    const payload = { version: ALLOCATION_VERSION, acknowledgedDefaultsVersion: DEFAULTS_VERSION, seats: { workerMain: { models: workers } }, rules: [] };
    save(allocation.configPath, undefined, `${JSON.stringify(payload, null, 2)}\n`);
  }
  if (configure) return inspect({ env, connectedProviders });
  const dreamModels = titleLadder(dream?.models).map(flatten);
  const titleModels = titleLadder(config.titles?.models).map(flatten);
  const done = [dreamModels, titleModels, workers].every((models) => models.some(available));
  return { done, dreamModels, titleModels, workers, connectedProviders: [...connected], ...(!done && { error: connected.size ? 'missing-usable-model' : 'no-connected-provider' }) };
}

export async function auxiliaryStatus(options = {}) {
  try { return inspect(options); } catch { return { done: false, error: 'unreadable-config' }; }
}

export async function configureAuxiliary(options = {}) {
  try { return inspect(options, true); } catch { return { done: false, error: 'config-update-failed' }; }
}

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
