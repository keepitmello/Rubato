// Advanced, local registration. The built-in companion keeps its historical home and identity.
// Private names, paths and extension settings belong in the user's registry, never this bundle.
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { accountHome } from './home.mjs';
import path from 'node:path';

export const DEFAULT_COMPANION_ID = 'segno';
const ID = /^[a-z][a-z0-9-]{0,47}$/;
const PRIVATE_ENV = /^RUBATO_COMPANION_|^ROO_|^MSEARCH_/;
// The app's provider instance slug (t3code contracts providerInstance.ts PROVIDER_SLUG_PATTERN).
const INSTANCE_ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const EXTERNAL_COMPANION_PRESETS = Object.freeze(['muse', 'generic']);
const EXTERNAL_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const TOKEN_HASH = /^[0-9a-f]{64}$/;
const MODEL_LIMIT = 200;

/**
 * The model a companion's first conversation was chosen to open on, in the app's ModelSelection
 * shape cut to its two routing fields: `{ instanceId, model }`. Anything else (effort options, the
 * legacy `provider` key) is refused rather than dropped, so a choice is never kept half. Returns the
 * trimmed copy; throws TypeError.
 */
export function validModelSelection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('modelSelection is { instanceId, model }');
  const extra = Object.keys(value).filter((key) => key !== 'instanceId' && key !== 'model');
  if (extra.length) throw new TypeError(`modelSelection takes only instanceId and model, not ${extra.join(', ')}`);
  const instanceId = typeof value.instanceId === 'string' ? value.instanceId.trim() : '';
  if (!INSTANCE_ID.test(instanceId)) throw new TypeError('modelSelection.instanceId is a provider instance id');
  const model = typeof value.model === 'string' ? value.model.trim() : '';
  if (!model || model.length > MODEL_LIMIT || /[\u0000-\u001f]/.test(model))
    throw new TypeError(`modelSelection.model is 1 to ${MODEL_LIMIT} characters`);
  return { instanceId, model };
}

/**
 * Whether this companion lives on Rubato's own texts: Segno, and every companion the app made
 * (registry `madeInApp`). Those read the product's work rules, tools, wake, recall, greetings and
 * persona; a hand-registered existing home reads only the texts it mapped and never borrows these.
 */
export function usesProductTexts(env = process.env) {
  return !env.RUBATO_COMPANION_ID || env.RUBATO_COMPANION_ID === DEFAULT_COMPANION_ID || env.RUBATO_COMPANION_MADE_IN_APP === '1';
}

// The two Gardener jobs share an execution contract, not a companion's identity.
export function usesGardener(env = process.env) {
  return env.RUBATO_COMPANION_DREAM_MODE === 'gardener' ||
    (usesProductTexts(env) && !env.RUBATO_COMPANION_DREAM_INSTRUCTIONS);
}

function canonicalHome(home) {
  try { return realpathSync(home); }
  catch {
    const parent = path.dirname(home);
    return parent === home ? home : path.join(canonicalHome(parent), path.basename(home));
  }
}
function validateCall(call, ports) {
  if (call === undefined) return;
  if (!call || typeof call !== 'object' || typeof call.enabled !== 'boolean')
    throw new TypeError('call needs an explicit enabled setting');
  if (call.enabled) {
    if (!Number.isInteger(call.port) || call.port < 1 || call.port > 65535 || ports.has(call.port))
      throw new TypeError('each enabled call needs a distinct port');
    if (call.host !== undefined && !['127.0.0.1', '::1', 'localhost'].includes(call.host))
      throw new TypeError('call host must be loopback');
    ports.add(call.port);
  }
  for (const key of ['stateDir', 'transcriptDir'])
    if (call[key] !== undefined && (typeof call[key] !== 'string' || path.isAbsolute(call[key]) || call[key].split(/[\\/]/).includes('..')))
      throw new TypeError(`call.${key} must stay in the home`);
}

export function registryPath(env = process.env) {
  return env.RUBATO_COMPANIONS_FILE || path.join(accountHome(env), '.rubato', 'companions.json');
}

export function appDataDir(env = process.env, id = env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID) {
  return path.join(path.dirname(registryPath(env)), 'companion-app', id);
}

export function listCompanions(env = process.env) {
  // `aliases`: other names people call it by, so a lead's session_list finds its conversation by them.
  const builtin = { id: DEFAULT_COMPANION_ID, title: 'Segno', aliases: ['세뇨'],
    home: path.resolve(env.RUBATO_DEFAULT_COMPANION_HOME || env.RUBATO_COMPANION_HOME || path.join(accountHome(env), '.rubato', 'companion')),
    memoryAgent: 'segno', telegram: false, call: { enabled: true, host: '127.0.0.1', port: 18760 } };
  try {
    const file = path.join(appDataDir(env, DEFAULT_COMPANION_ID), 'profile.json');
    const name = JSON.parse(readFileSync(file, 'utf8'))?.facts?.name;
    if (typeof name === 'string' && name.trim() && name.length <= 120) {
      if (name !== builtin.title) builtin.aliases.push(builtin.title);
      builtin.title = name.trim();
    }
  } catch { /* An installation without a profile keeps the product name. */ }
  let data;
  try { data = JSON.parse(readFileSync(registryPath(env), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return [builtin]; throw error; }
  if (!Array.isArray(data?.companions)) throw new TypeError('companions must be a list');
  // Replace the entire bridge setting so an explicit opt-out releases the default port.
  if (data.default !== undefined) {
    if (!data.default || typeof data.default !== 'object' || Object.keys(data.default).some(key => !['call', 'telegram'].includes(key)))
      throw new TypeError('default only configures optional call/telegram capabilities');
    if (data.default.telegram !== undefined && typeof data.default.telegram !== 'boolean') throw new TypeError('telegram must be boolean');
    Object.assign(builtin, data.default);
  }
  const seen = new Set([builtin.id]);
  const homes = new Set([canonicalHome(builtin.home)]);
  const agents = new Set([builtin.memoryAgent]);
  const callPorts = new Set();
  validateCall(builtin.call, callPorts);
  return [builtin, ...data.companions.map((value) => {
    if (!ID.test(value?.id) || seen.has(value.id)) throw new TypeError('each additional companion needs a unique id');
    if (typeof value.home !== 'string' || !path.isAbsolute(value.home) || [...homes].some(known => {
      const own = canonicalHome(value.home);
      return own === known || own.startsWith(known + path.sep) || known.startsWith(own + path.sep);
    }))
      throw new TypeError('each companion needs a distinct absolute home');
    if (!ID.test(value.memoryAgent) || agents.has(value.memoryAgent)) throw new TypeError('each companion needs a distinct memory agent');
    if (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 120) throw new TypeError('companion title is missing');
    if (value.env && (typeof value.env !== 'object' || Array.isArray(value.env)
      || Object.entries(value.env).some(([key, item]) => !/^[A-Z][A-Z0-9_]*$/.test(key) || typeof item !== 'string')))
      throw new TypeError('companion env must contain string environment settings');
    for (const [key, file] of Object.entries(value.promptFiles ?? {}))
      if (typeof file !== 'string' || !path.isAbsolute(file)) throw new TypeError(`promptFiles.${key} must be absolute`);
    for (const [key, file] of Object.entries(value.layout ?? {}))
      if (typeof file !== 'string' || path.isAbsolute(file) || file.split(/[\\/]/).includes('..'))
        throw new TypeError(`layout.${key} must stay in the home`);
    for (const key of ['historyPaths', 'dreamReadPaths', 'dreamWritePaths', 'searchPaths', 'searchExclude']) {
      if (value[key] !== undefined && (!Array.isArray(value[key]) || value[key].some(file =>
        typeof file !== 'string' || !file || path.isAbsolute(file) || file.split(/[\\/]/).includes('..'))))
        throw new TypeError(`${key} must name paths inside the home`);
    }
    if (value.dreamInstructions !== undefined && (typeof value.dreamInstructions !== 'string' || !path.isAbsolute(value.dreamInstructions)))
      throw new TypeError('dreamInstructions must be absolute');
    if (value.dreamMode !== undefined && value.dreamMode !== 'gardener')
      throw new TypeError('dreamMode must be gardener or omitted');
    if (value.skillDirs !== undefined && (!Array.isArray(value.skillDirs) ||
      value.skillDirs.some(dir => typeof dir !== 'string' || !path.isAbsolute(dir)))) throw new TypeError('skillDirs must be absolute');
    if (value.extensions !== undefined && (!Array.isArray(value.extensions) ||
      value.extensions.some(file => typeof file !== 'string' || !path.isAbsolute(file)))) throw new TypeError('extensions must be absolute');
    if (value.madeInApp !== undefined && typeof value.madeInApp !== 'boolean') throw new TypeError('madeInApp must be true or false');
    const modelSelection = value.modelSelection === undefined ? undefined : validModelSelection(value.modelSelection);
    validateCall(value.call, callPorts);
    seen.add(value.id); homes.add(canonicalHome(value.home)); agents.add(value.memoryAgent);
    return { ...value, home: path.resolve(value.home), title: value.title.trim(), telegram: value.telegram === true,
      ...(modelSelection ? { modelSelection } : {}) };
  })];
}

export function companionProfile(id = DEFAULT_COMPANION_ID, env = process.env, profiles = listCompanions(env)) {
  const profile = profiles.find((item) => item.id === id);
  if (!profile) throw new TypeError(`Unknown companion: ${id}`);
  return profile;
}

export function companionAliases(profile) {
  return Array.isArray(profile?.aliases)
    ? profile.aliases.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim())
    : [];
}

export function formatCompanionTarget(profile) {
  const aliases = companionAliases(profile);
  return aliases.length
    ? `${profile.title} (companion:${profile.id}, aliases: ${aliases.join(', ')})`
    : `${profile.title} (companion:${profile.id})`;
}

function matchCompanionProfiles(query, profiles) {
  const needle = query.toLowerCase();
  const byId = profiles.find((profile) => profile.id.toLowerCase() === needle);
  if (byId) return { kind: 'matched', profile: byId };
  const byTitle = profiles.filter((profile) => profile.title.toLowerCase() === needle);
  if (byTitle.length === 1) return { kind: 'matched', profile: byTitle[0] };
  if (byTitle.length > 1) return { kind: 'ambiguous', query, matches: byTitle, profiles };
  const byAlias = profiles.filter((profile) => companionAliases(profile).some((alias) => alias.toLowerCase() === needle));
  if (byAlias.length === 1) return { kind: 'matched', profile: byAlias[0] };
  if (byAlias.length > 1) return { kind: 'ambiguous', query, matches: byAlias, profiles };
  return null;
}

/**
 * Resolves a companion target string (`"companion"`, `"companion:<id|name|alias>"`, or a bare
 * registered companion id/title/alias) against the live companion registry.
 */
export function resolveCompanionProfile(ref, env = process.env) {
  if (typeof ref !== 'string') return { kind: 'none' };
  const trimmed = ref.trim();
  if (!trimmed) return { kind: 'none' };
  const lower = trimmed.toLowerCase();
  const explicit = lower === 'companion' || lower.startsWith('companion:');
  let profiles;
  try { profiles = listCompanions(env); }
  catch (error) {
    if (explicit) throw error;
    return { kind: 'none' };
  }
  if (lower === 'companion') return { kind: 'matched', profile: profiles[0] };
  if (lower.startsWith('companion:')) {
    const query = trimmed.slice('companion:'.length).trim();
    if (!query) return { kind: 'unknown', query: '', profiles };
    return matchCompanionProfiles(query, profiles) ?? { kind: 'unknown', query, profiles };
  }
  return matchCompanionProfiles(trimmed, profiles) ?? { kind: 'none' };
}

/**
 * The model a companion was made to open its first conversation on (registry `modelSelection`,
 * written with its entry before its control tower first runs), or null: Segno, a hand-registered
 * companion and one made without a choice open on the engine's own default as before. Inside a
 * companion's scoped environment (companionEnv) the id defaults to that companion. It is the choice
 * as made; the conversation's own model changes after that are the conversation's.
 */
export function companionModelSelection(id, env = process.env) {
  return companionProfile(id ?? (env.RUBATO_COMPANION_ID || DEFAULT_COMPANION_ID), env).modelSelection ?? null;
}

/** Never inherit another companion's private environment into a lead or sibling companion. */
export function clearCompanionEnv(env = process.env) {
  const privateKeys = new Set(JSON.parse(env.RUBATO_COMPANION_PRIVATE_ENV_KEYS || '[]'));
  return Object.fromEntries(Object.entries(env).filter(([key, value]) =>
    !privateKeys.has(key) && !PRIVATE_ENV.test(key) && !(key === 'RUBATO_PI_ROLE' && value === 'companion')));
}

export function companionEnv(id = DEFAULT_COMPANION_ID, env = process.env, profiles = listCompanions(env)) {
  const profile = companionProfile(id, env, profiles);
  return { ...clearCompanionEnv(env), ...profile.env,
    RUBATO_COMPANIONS_FILE: registryPath(env),
    RUBATO_DEFAULT_COMPANION_HOME: profiles[0].home,
    RUBATO_COMPANION_ID: profile.id, RUBATO_COMPANION_TITLE: profile.title,
    RUBATO_COMPANION_HOME: profile.home, RUBATO_COMPANION_MEMORY_AGENT: profile.memoryAgent,
    RUBATO_COMPANION_LAYOUT: JSON.stringify(profile.layout ?? {}),
    RUBATO_COMPANION_PROMPT_FILES: JSON.stringify(profile.promptFiles ?? {}),
    RUBATO_COMPANION_SKILL_DIRS: JSON.stringify(profile.skillDirs ?? []),
    RUBATO_COMPANION_EXTENSIONS: JSON.stringify(profile.extensions ?? []),
    RUBATO_COMPANION_PRIVATE_ENV_KEYS: JSON.stringify(Object.keys(profile.env ?? {})),
    RUBATO_COMPANION_CALL: JSON.stringify(profile.call ?? { enabled: false }),
    RUBATO_COMPANION_HISTORY_PATHS: JSON.stringify(profile.historyPaths ?? []),
    RUBATO_COMPANION_DREAM_READ_PATHS: JSON.stringify(profile.dreamReadPaths ?? []),
    RUBATO_COMPANION_DREAM_WRITE_PATHS: JSON.stringify(profile.dreamWritePaths ?? []),
    ...(profile.dreamMode ? { RUBATO_COMPANION_DREAM_MODE: profile.dreamMode } : {}),
    ...(profile.searchPaths ? { RUBATO_COMPANION_SEARCH_PATHS: JSON.stringify(profile.searchPaths) } : {}),
    ...(profile.searchExclude ? { RUBATO_COMPANION_SEARCH_EXCLUDE: JSON.stringify(profile.searchExclude) } : {}),
    ...(profile.dreamInstructions ? { RUBATO_COMPANION_DREAM_INSTRUCTIONS: profile.dreamInstructions } : {}),
    RUBATO_COMPANION_TELEGRAM: profile.telegram ? '1' : '0',
    RUBATO_COMPANION_AUTO_RECALL: '0',
    ...(profile.madeInApp ? { RUBATO_COMPANION_MADE_IN_APP: '1' } : {}),
    // A home the app made is Rubato's own layout, like Segno's; a registered existing home keeps its own instructions out.
    RUBATO_COMPANION_RECORDS_ONLY: profile.id === DEFAULT_COMPANION_ID || profile.madeInApp ? '0' : '1' };
}

export function companionServiceName(kind, id = DEFAULT_COMPANION_ID) {
  return id === DEFAULT_COMPANION_ID ? kind : `${kind}:${id}`;
}

// The app writes the registry instead of the person (intent companion-manage). Every write is a
// whole-file replace under a short lock, and the result must pass listCompanions before it lands,
// so a write never leaves a registry the engine would refuse.
const LOCK_STALE_MS = 10_000;

function withRegistryLock(env, work) {
  const file = registryPath(env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  const deadline = Date.now() + 5000;
  for (;;) {
    try { closeSync(openSync(lock, 'wx', 0o600)); break; }
    catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) { rmSync(lock, { force: true }); continue; } }
      catch { continue; }
      if (Date.now() > deadline) throw new Error('The companion registry is busy; try again');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { return work(file); } finally { rmSync(lock, { force: true }); }
}

function readRegistryFile(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { companions: [] }; throw error; }
}

function writeRegistryFile(file, data, env) {
  // Refuse anything the engine itself would refuse to load.
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  try {
    const checkEnv = { ...env, RUBATO_COMPANIONS_FILE: temporary };
    listCompanions(checkEnv);
    readAllExternalCompanions(checkEnv);
  }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
  renameSync(temporary, file);
}

/** Where the app puts the homes it makes: beside the registry, one folder per companion. */
export function appHomesDir(env = process.env) {
  return path.join(path.dirname(registryPath(env)), 'companions');
}

/** A fresh id nobody used: never a reused one, so an old memory store or picture cannot attach to a new companion. */
export function newCompanionId(env = process.env, random = () => randomBytes(4).toString('hex')) {
  const taken = new Set(listCompanions(env).map((profile) => profile.id));
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `companion-${random()}`;
    if (!taken.has(id) && ID.test(id)) return id;
  }
  throw new Error('Could not pick a new companion id');
}

/** Adds one app-made companion to the registry; existing entries and fields stay as they were. */
export function registerCompanion(entry, env = process.env) {
  return withRegistryLock(env, (file) => {
    const data = readRegistryFile(file);
    if (!Array.isArray(data.companions)) throw new TypeError('companions must be a list');
    data.companions.push(entry);
    writeRegistryFile(file, data, env);
    return companionProfile(entry.id, env);
  });
}

/** Renames an app-made companion (its onboarding gave it a name). Hand-registered entries are the person's. */
export function retitleCompanion(id, title, env = process.env) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 120) throw new TypeError('a name is 1 to 120 characters');
  return withRegistryLock(env, (file) => {
    const data = readRegistryFile(file);
    const entry = (data.companions ?? []).find((item) => item?.id === id);
    if (!entry) throw new TypeError(`Unknown companion: ${id}`);
    if (entry.madeInApp !== true) throw new TypeError('Only a companion the app made is renamed here');
    entry.title = title.trim();
    writeRegistryFile(file, data, env);
    return companionProfile(id, env);
  });
}

/** Removes a registered companion from the registry; the built-in default companion cannot be removed. */
export function unregisterCompanion(id, env = process.env) {
  if (typeof id !== 'string' || !id.trim()) throw new TypeError('companion id is required');
  if (id === DEFAULT_COMPANION_ID) throw new TypeError('The default companion cannot be deleted');
  return withRegistryLock(env, (file) => {
    const data = readRegistryFile(file);
    const list = Array.isArray(data.companions) ? data.companions : [];
    const index = list.findIndex((item) => item?.id === id);
    if (index === -1) throw new TypeError(`Unknown companion: ${id}`);
    const [removed] = list.splice(index, 1);
    data.companions = list;
    writeRegistryFile(file, data, env);
    return removed;
  });
}

function validEnvironmentId(value) {
  if (typeof value !== 'string') throw new TypeError('environmentId is required');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f]/.test(trimmed))
    throw new TypeError('environmentId must be 1 to 200 printable characters');
  return trimmed;
}

function validExternalTitle(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120)
    throw new TypeError('a title is 1 to 120 characters');
  return value.trim();
}

function validExternalPreset(value) {
  if (!EXTERNAL_COMPANION_PRESETS.includes(value))
    throw new TypeError(`preset must be one of ${EXTERNAL_COMPANION_PRESETS.join(', ')}`);
  return value;
}

function hashExternalToken(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function generateExternalTokens() {
  const mcpToken = randomBytes(32).toString('base64url');
  let signalToken = randomBytes(32).toString('base64url');
  while (signalToken === mcpToken) signalToken = randomBytes(32).toString('base64url');
  return {
    mcpToken,
    signalToken,
    mcpTokenHash: hashExternalToken(mcpToken),
    signalTokenHash: hashExternalToken(signalToken),
  };
}

function validateExternalCompanions(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new TypeError('externalCompanions must be a list');
  const seen = new Set();
  return raw.map((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new TypeError('each external companion must be an object');
    if (typeof value.id !== 'string' || !EXTERNAL_ID.test(value.id) || seen.has(value.id))
      throw new TypeError('each external companion needs a unique id');
    const title = validExternalTitle(value.title);
    const preset = validExternalPreset(value.preset);
    const environmentId = validEnvironmentId(value.environmentId);
    if (typeof value.enabled !== 'boolean')
      throw new TypeError('external companion enabled must be true or false');
    if (typeof value.mcpTokenHash !== 'string' || !TOKEN_HASH.test(value.mcpTokenHash))
      throw new TypeError('external companion mcpTokenHash must be a sha256 hex digest');
    if (typeof value.signalTokenHash !== 'string' || !TOKEN_HASH.test(value.signalTokenHash))
      throw new TypeError('external companion signalTokenHash must be a sha256 hex digest');
    if (value.mcpTokenHash === value.signalTokenHash)
      throw new TypeError('external companion mcpTokenHash and signalTokenHash must be distinct');
    if (typeof value.createdAt !== 'string' || !value.createdAt.trim() || Number.isNaN(Date.parse(value.createdAt)))
      throw new TypeError('external companion createdAt must be an ISO timestamp');
    seen.add(value.id);
    return {
      id: value.id,
      title,
      preset,
      environmentId,
      enabled: value.enabled,
      mcpTokenHash: value.mcpTokenHash,
      signalTokenHash: value.signalTokenHash,
      createdAt: value.createdAt,
    };
  });
}

function readAllExternalCompanions(env = process.env) {
  let data;
  try { data = JSON.parse(readFileSync(registryPath(env), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return validateExternalCompanions(data?.externalCompanions);
}

function newExternalCompanionId(existingExternal, existingLocal) {
  const taken = new Set([DEFAULT_COMPANION_ID, ...existingExternal.map((item) => item.id), ...existingLocal.map((item) => item?.id)]);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `ext-${randomBytes(8).toString('hex')}`;
    if (!taken.has(id) && EXTERNAL_ID.test(id)) return id;
  }
  throw new Error('Could not pick a new external companion id');
}

/** Full matching external companion rows (including token hashes for internal auth) bound to `environmentId`. */
export function listExternalCompanions(environmentId, env = process.env) {
  const envId = validEnvironmentId(environmentId);
  return readAllExternalCompanions(env)
    .filter((entry) => entry.environmentId === envId)
    .map((entry) => ({ ...entry }));
}

/** Creates, updates, rotates tokens for, or deletes one external companion bound to `environmentId`. */
export function mutateExternalCompanion(environmentId, input, env = process.env) {
  const envId = validEnvironmentId(environmentId);
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new TypeError('external companion mutation input must be an object');
  const action = input.action;
  if (!['create', 'update', 'rotate', 'delete'].includes(action))
    throw new TypeError(`Unknown external companion action: ${String(action)}`);
  if (action !== 'create' && (typeof input.id !== 'string' || !input.id.trim()))
    throw new TypeError('external companion id is required');
  if (action === 'create') {
    validExternalTitle(input.title);
    validExternalPreset(input.preset);
  }
  if (action === 'update') {
    if (input.title !== undefined) validExternalTitle(input.title);
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean')
      throw new TypeError('external companion enabled must be true or false');
  }
  return withRegistryLock(env, (file) => {
    const data = readRegistryFile(file);
    if (!Array.isArray(data.companions)) throw new TypeError('companions must be a list');
    const list = validateExternalCompanions(data.externalCompanions);
    if (action === 'create') {
      const id = newExternalCompanionId(list, data.companions);
      const { mcpToken, signalToken, mcpTokenHash, signalTokenHash } = generateExternalTokens();
      list.push({
        id,
        title: validExternalTitle(input.title),
        preset: validExternalPreset(input.preset),
        environmentId: envId,
        enabled: true,
        mcpTokenHash,
        signalTokenHash,
        createdAt: new Date().toISOString(),
      });
      data.externalCompanions = list;
      writeRegistryFile(file, data, env);
      return { id, tokens: { mcpToken, signalToken } };
    }
    const index = list.findIndex((item) => item.id === input.id && item.environmentId === envId);
    if (index === -1) throw new TypeError(`Unknown external companion: ${input.id}`);
    if (action === 'delete') {
      list.splice(index, 1);
      data.externalCompanions = list;
      writeRegistryFile(file, data, env);
      return { id: input.id };
    }
    const entry = list[index];
    if (action === 'update') {
      if (input.title !== undefined) entry.title = validExternalTitle(input.title);
      if (input.enabled !== undefined) entry.enabled = input.enabled;
      data.externalCompanions = list;
      writeRegistryFile(file, data, env);
      return { id: entry.id };
    }
    const { mcpToken, signalToken, mcpTokenHash, signalTokenHash } = generateExternalTokens();
    entry.mcpTokenHash = mcpTokenHash;
    entry.signalTokenHash = signalTokenHash;
    data.externalCompanions = list;
    writeRegistryFile(file, data, env);
    return { id: entry.id, tokens: { mcpToken, signalToken } };
  });
}
