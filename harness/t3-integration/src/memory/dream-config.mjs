import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { matchesLegacyDreamDefaults } from '../../../../packages/model-core/src/dream-defaults.mjs';
import { titleConfigPath } from '../../../pi-runtime/features/session-title/session-title.mjs';

const jsonc = createRequire(new URL('../../../../packages/rubato-config-core/package.json', import.meta.url))('jsonc-parser');
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const at = (doc, path) => path.reduce((value, key) => record(value) && Object.hasOwn(value, key) ? value[key] : undefined, doc);
const reasoningLevels = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
export const DREAM_MODELS_VERSION_KEY = 'models_defaults_version';

// Match resolveRubatoConfigView's order. Dream's global runner uses the user's home
// as its working directory; neither an unrelated profile nor a project's file belongs here.
export function userDreamLayers(config, env) {
  const profile = env.RUBATO_PROFILE || env.OCX_PROFILE || env.OPENCODE_CONFIG_DIR?.match(/(?:^|[\\/])profiles[\\/]([^\\/]+)[\\/]*$/)?.[1];
  const paths = [[], ['[senpi]']];
  if (profile) paths.push(['profiles', profile], ['profiles', profile, '[senpi]']);
  return paths.map((path) => ({ path, value: at(config, path) })).filter(({ value }) => value !== undefined);
}

function regularText(path) {
  try {
    if (!lstatSync(path).isFile()) throw new Error('Not a regular Rubato configuration file.');
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export function readUserDreamConfig(env = process.env) {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const jsoncFile = join(home, '.rubato', 'rubato.jsonc');
  // lstat takes precedence over exists(): a dangling JSONC symlink must not make
  // us fall through and edit rubato.json.
  const path = (() => {
    try { lstatSync(jsoncFile); return jsoncFile; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return titleConfigPath(home); }
  })();
  const text = regularText(path);
  if (text === undefined) return { path, config: {}, layers: [], text };
  const errors = [];
  const offset = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const tree = jsonc.parseTree(text.slice(offset), errors, { allowTrailingComma: true });
  const hasUniqueKeys = (node) => {
    if (node.type === 'object') {
      const keys = node.children?.map((prop) => prop.children[0].value) ?? [];
      if (keys.includes('__proto__') || new Set(keys).size !== keys.length) return false;
    }
    return node.children?.every(hasUniqueKeys) ?? true;
  };
  if (errors.length || tree?.type !== 'object' || !hasUniqueKeys(tree)) throw new Error('Invalid Rubato configuration.');
  const config = jsonc.getNodeValue(tree);
  return { path, config, layers: userDreamLayers(config, env), text, offset };
}

// An override always has a single owning layer. Editing that layer keeps Settings
// and the running Dream in sync, instead of creating a new shadowed base override.
export function dreamModelsPath(layers) {
  return [...(layers.findLast(({ value }) => value?.memory?.dream?.models !== undefined)?.path ?? []), 'memory', 'dream', 'models'];
}

export function hasPendingDreamCategory(layers) {
  return layers.some(({ value }) => value?.categories !== undefined || value?.memory?.dream?.category !== undefined);
}

function validLadder(models) {
  return Array.isArray(models) && models.every((model) => {
    if (typeof model === 'string') return model.length > 0;
    return record(model) && typeof model.model === 'string' && model.model.length > 0
      && Object.keys(model).every((key) => key === 'model' || key === 'reasoning')
      && (model.reasoning === undefined || reasoningLevels.has(model.reasoning));
  });
}

function validDreamLayer(layer) {
  if (!record(layer)) return false;
  if (layer.memory === undefined) return true;
  if (!record(layer.memory)) return false;
  const dream = layer.memory.dream;
  if (dream === undefined) return true;
  return record(dream)
    && ['models', 'skill_triage_models', 'skill_draft_models'].every((key) => dream[key] === undefined || validLadder(dream[key]))
    && (dream.min_hours_between === undefined || (Number.isInteger(dream.min_hours_between) && dream.min_hours_between > 0))
    && (dream.stores === undefined || (record(dream.stores) && Object.values(dream.stores).every((store) =>
      record(store) && Object.keys(store).every((key) => key === 'enabled') && (store.enabled === undefined || typeof store.enabled === 'boolean'))))
    && (dream[DREAM_MODELS_VERSION_KEY] === undefined || (Number.isInteger(dream[DREAM_MODELS_VERSION_KEY]) && dream[DREAM_MODELS_VERSION_KEY] > 0));
}

export function dreamDefaultsPlan(document, { acknowledgedVersion, version }) {
  const { layers, config } = document;
  if ((acknowledgedVersion ?? 0) >= version || (config.profiles !== undefined && !record(config.profiles))
      || !layers.every(({ value }) => validDreamLayer(value)) || hasPendingDreamCategory(layers)) return [];
  const overrides = layers.filter(({ value }) => value?.memory?.dream?.models !== undefined);
  // An explicit empty ladder already follows the connected defaults. It masks
  // older layers, so leave both it and anything below it alone.
  const pins = overrides.slice(overrides.findLastIndex(({ value }) => value.memory.dream.models.length === 0) + 1);
  // Remove all applicable legacy pins together, or none. Never reveal a shadowed
  // model override as if the user's choice were now following the upstream ladder.
  if (!pins.every(({ value }) => {
    const dream = value.memory.dream;
    if (dream[DREAM_MODELS_VERSION_KEY] !== undefined) return dream[DREAM_MODELS_VERSION_KEY] < version;
    // Uncustomized v6 onboarding snapshots auto-follow the upstream ladder at runtime without
    // nagging the user; only users with an explicit allocation version (custom setup) see a notice.
    return acknowledgedVersion !== null;
  })) return [];
  return pins.flatMap(({ path, value }) => [
    [...path, 'memory', 'dream', 'models'],
    ...(value.memory.dream[DREAM_MODELS_VERSION_KEY] === undefined ? [] : [[...path, 'memory', 'dream', DREAM_MODELS_VERSION_KEY]]),
  ]);
}

export function clearDreamDefaults({ path, text, offset = 0 }, edits) {
  if (edits.length === 0) return;
  let next = text.slice(offset);
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol: next.includes('\r\n') ? '\r\n' : '\n' };
  for (const key of edits) next = jsonc.applyEdits(next, jsonc.modify(next, key, undefined, { formattingOptions }));
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, text.slice(0, offset) + next, { flag: 'wx', mode: 0o600 });
    if (regularText(path) !== text) throw new Error('Rubato configuration changed. Retry adopting defaults.');
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Keep an active profile's choice editable even when it shadows the base file.
export function selfImprovementSetting(layers, env) {
  const owner = layers.findLast(({ value }) => value?.memory?.dream?.self_improvement?.enabled !== undefined);
  const disabled = env.RUBATO_DISABLE_SKILL_PROPOSALS === '1';
  return {
    path: [...(owner?.path ?? []), 'memory', 'dream', 'self_improvement', 'enabled'],
    selfImprovementEnabled: !disabled && owner?.value.memory.dream.self_improvement.enabled !== false,
    selfImprovementDisabledByEnv: disabled,
  };
}
