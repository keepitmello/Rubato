// Settings > Providers: user-defined custom models cloned from an existing sibling model.
// Stored under `providers.customModels` in ~/.rubato/rubato.jsonc so direct providers pick
// them up live on the next catalogue refresh (no engine restart), while models.json-backed
// providers (OpenGateway, NanoGPT) also stay synced in models.json.
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CUSTOM_MODELS_PATH,
  cloneModelRow,
  customModelsConfigPath,
  isValidCustomModelProvider,
  isValidModelId,
  normalizeCustomModelsMap,
  readCustomModels,
  toPlainCustomModelsMap,
} from "../../../rubato-pi/src/custom-models.mjs";
import {
  DEFAULT_NANOGPT_PROVIDER,
  DEFAULT_OPENGATEWAY_PROVIDER,
  NANOGPT_PROVIDER_ID,
  OPENGATEWAY_PROVIDER_ID,
} from "../../../rubato-pi/src/session-defaults.mjs";
import { resolveSpeedIndexAgentDir } from "../../../rubato-pi/src/speed-index-store.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..", "..");
const jsonc = createRequire(path.join(repoRoot, "packages", "rubato-config-core", "package.json"))("jsonc-parser");

const MODELS_JSON_SYNC_PROVIDERS = new Set([OPENGATEWAY_PROVIDER_ID, NANOGPT_PROVIDER_ID]);
const DEFAULT_MODELS_JSON_PROVIDERS = Object.freeze({
  [OPENGATEWAY_PROVIDER_ID]: DEFAULT_OPENGATEWAY_PROVIDER,
  [NANOGPT_PROVIDER_ID]: DEFAULT_NANOGPT_PROVIDER,
});
const BUILTIN_MODELS_JSON_IDS = Object.freeze({
  [OPENGATEWAY_PROVIDER_ID]: new Set(DEFAULT_OPENGATEWAY_PROVIDER.models.map((m) => m.id)),
  [NANOGPT_PROVIDER_ID]: new Set(DEFAULT_NANOGPT_PROVIDER.models.map((m) => m.id)),
});
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 3_000;

export class CustomModelRequestError extends Error {
  constructor(message, status = 400, code = "bad-request") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function defaultAgentDir(env, home) {
  const fromEnv =
    (typeof env?.RUBATO_PI_CODING_AGENT_DIR === "string" && env.RUBATO_PI_CODING_AGENT_DIR.trim()) ||
    (typeof env?.PI_CODING_AGENT_DIR === "string" && env.PI_CODING_AGENT_DIR.trim());
  if (fromEnv) return fromEnv;
  const speedDir = resolveSpeedIndexAgentDir(env);
  if (typeof speedDir === "string" && speedDir.trim()) return speedDir;
  return path.join(home, ".rubato-pi", "agent");
}

function writeAtomic(filePath, content) {
  if (existsSync(filePath) && lstatSync(filePath).isSymbolicLink()) {
    throw new CustomModelRequestError(`Refusing to write symlink: ${filePath}`, 400, "symlink-target");
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, filePath);
}

function withFileLock(lockPath, fn) {
  mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lockPath, "wx", 0o600);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new CustomModelRequestError("Custom model settings are busy. Try again.", 409, "busy");
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    return fn();
  } finally {
    try { closeSync(fd); } catch {}
    try { unlinkSync(lockPath); } catch {}
  }
}

function parseJsoncObject(raw, label) {
  const errors = [];
  const parsed = jsonc.parse(raw, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CustomModelRequestError(`${label} is malformed and cannot be safely edited.`, 400, "invalid-config");
  }
  return parsed;
}

function isPlainObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function prepareModelsJsonMutation(agentDir, providerId, action, entry) {
  if (!MODELS_JSON_SYNC_PROVIDERS.has(providerId) || !agentDir) return null;
  const modelsPath = path.join(agentDir, "models.json");
  const exists = existsSync(modelsPath);
  if (!exists && action !== "add") return null;

  let parsed;
  if (exists) {
    try {
      parsed = JSON.parse(readFileSync(modelsPath, "utf8"));
    } catch {
      throw new CustomModelRequestError("models.json is malformed and cannot be safely updated.", 400, "invalid-models-json");
    }
    if (!isPlainObject(parsed)) {
      throw new CustomModelRequestError("models.json is malformed and cannot be safely updated.", 400, "invalid-models-json");
    }
  } else {
    parsed = {};
  }
  if (parsed.providers !== undefined && !isPlainObject(parsed.providers)) {
    throw new CustomModelRequestError("models.json providers must be an object.", 400, "invalid-models-json");
  }
  if (isPlainObject(parsed.providers) && Object.hasOwn(parsed.providers, providerId)) {
    const existingProvider = parsed.providers[providerId];
    if (existingProvider !== undefined && !isPlainObject(existingProvider)) {
      throw new CustomModelRequestError(`models.json provider '${providerId}' must be an object.`, 400, "invalid-models-json");
    }
    if (isPlainObject(existingProvider) && existingProvider.models !== undefined && !Array.isArray(existingProvider.models)) {
      throw new CustomModelRequestError(`models.json provider '${providerId}'.models must be an array.`, 400, "invalid-models-json");
    }
  }
  const defaultTemplate = DEFAULT_MODELS_JSON_PROVIDERS[providerId];
  if (action === "add") {
    if (parsed.providers === undefined) {
      parsed.providers = {};
    }
    if (!Object.hasOwn(parsed.providers, providerId) || parsed.providers[providerId] === undefined) {
      parsed.providers[providerId] = structuredClone(defaultTemplate);
    } else if (parsed.providers[providerId].models === undefined) {
      parsed.providers[providerId] = { ...structuredClone(defaultTemplate), ...parsed.providers[providerId], models: structuredClone(defaultTemplate.models) };
    }
  }
  const providers = parsed.providers;
  if (!isPlainObject(providers) || !Object.hasOwn(providers, providerId)) return null;
  const provider = providers[providerId];
  if (!isPlainObject(provider) || !Array.isArray(provider.models)) return null;

  if (action === "add") {
    if (provider.models.some((m) => m?.id === entry.id)) {
      throw new CustomModelRequestError(`Model '${entry.id}' already exists in models.json.`, 409, "duplicate-model");
    }
    const template =
      provider.models.find((m) => m?.id === entry.baseId) ??
      defaultTemplate?.models.find((m) => m?.id === entry.baseId) ??
      provider.models[0] ??
      defaultTemplate?.models[0];
    if (!template) return null;
    provider.models = [...provider.models, cloneModelRow(template, entry)];
    return { modelsPath, content: `${JSON.stringify(parsed, null, 2)}\n` };
  }

  if (action === "remove") {
    const builtinIds = BUILTIN_MODELS_JSON_IDS[providerId];
    if (builtinIds?.has(entry.id)) return null;
    const nextModels = provider.models.filter((m) => !(m?.id === entry.id && m?.customModel === true));
    if (nextModels.length === provider.models.length) return null;
    provider.models = nextModels;
    return { modelsPath, content: `${JSON.stringify(parsed, null, 2)}\n` };
  }
  return null;
}

export function createCustomModelStore(options = {}) {
  const env = options.env ?? process.env;
  const home = options.home ?? (env.HOME || homedir());
  const agentDir = options.agentDir ?? defaultAgentDir(env, home);

  function list() {
    return { providers: readCustomModels({ home }) };
  }

  function mutate({ provider, action, entry, mutator }) {
    const configPath = customModelsConfigPath(home);
    const lockPath = `${configPath}.custom-models.lock`;
    return withFileLock(lockPath, () => {
      const existed = existsSync(configPath);
      const existing = existed ? readFileSync(configPath, "utf8") : "{}";
      const parsed = parseJsoncObject(existing, path.basename(configPath));
      const currentMap = normalizeCustomModelsMap(parsed?.providers?.customModels);

      const outcome = mutator(currentMap);
      const nextMap = toPlainCustomModelsMap(outcome.nextMap);
      const shouldSyncModelsJson = outcome.syncModelsJson !== false;
      const modelsMutation = shouldSyncModelsJson
        ? prepareModelsJsonMutation(agentDir, provider, action, entry)
        : null;

      const value = Object.keys(nextMap).length > 0 ? nextMap : undefined;
      const edits = jsonc.modify(existing, [...CUSTOM_MODELS_PATH], value, {
        formattingOptions: { tabSize: 2, insertSpaces: true },
      });
      const updated = jsonc.applyEdits(existing, edits);
      const finalText = updated.endsWith("\n") ? updated : `${updated}\n`;
      parseJsoncObject(finalText, path.basename(configPath));

      writeAtomic(configPath, finalText);
      if (modelsMutation) {
        try {
          writeAtomic(modelsMutation.modelsPath, modelsMutation.content);
        } catch (error) {
          // Best-effort rollback of rubato.jsonc so two-file state does not diverge.
          try {
            if (existed) writeAtomic(configPath, existing);
            else unlinkSync(configPath);
          } catch {}
          throw error;
        }
      }
      return { providers: nextMap };
    });
  }

  function add(input = {}) {
    const provider = typeof input.provider === "string" ? input.provider.trim() : "";
    const id = typeof input.id === "string" ? input.id.trim() : "";
    const baseId = typeof input.baseId === "string" ? input.baseId.trim() : "";
    const rawName = typeof input.name === "string" ? input.name.trim() : "";
    const name = rawName ? rawName.slice(0, 120) : undefined;

    if (!isValidCustomModelProvider(provider)) {
      throw new CustomModelRequestError("Custom models are not supported for this provider.");
    }
    if (!isValidModelId(id)) {
      throw new CustomModelRequestError("Model ID must start with a letter or number, contain no spaces, and not end in -sub/-sub2.");
    }
    if (!isValidModelId(baseId)) {
      throw new CustomModelRequestError("Choose a valid base model to copy settings from.");
    }
    if (id === baseId) {
      throw new CustomModelRequestError("New model ID must be different from the base model.");
    }

    const entry = name ? { id, baseId, name } : { id, baseId };
    return mutate({
      provider,
      action: "add",
      entry,
      mutator: (current) => {
        const existing = Object.hasOwn(current, provider) ? current[provider] : [];
        if (existing.some((item) => item.id === id)) {
          throw new CustomModelRequestError(`Model '${id}' is already added.`, 409, "duplicate-model");
        }
        const nextMap = toPlainCustomModelsMap(current);
        nextMap[provider] = [...existing, entry];
        return { nextMap, syncModelsJson: true };
      },
    });
  }

  function remove(input = {}) {
    const provider = typeof input.provider === "string" ? input.provider.trim() : "";
    const id = typeof input.id === "string" ? input.id.trim() : "";

    if (!isValidCustomModelProvider(provider)) {
      throw new CustomModelRequestError("Custom models are not supported for this provider.");
    }
    if (!isValidModelId(id)) {
      throw new CustomModelRequestError("Model ID is missing or malformed.");
    }

    return mutate({
      provider,
      action: "remove",
      entry: { id },
      mutator: (current) => {
        const existing = Object.hasOwn(current, provider) ? current[provider] : [];
        const existedInStore = existing.some((item) => item.id === id);
        const next = existing.filter((item) => item.id !== id);
        const nextMap = toPlainCustomModelsMap(current);
        if (next.length > 0) nextMap[provider] = next;
        else delete nextMap[provider];
        return { nextMap, syncModelsJson: existedInStore };
      },
    });
  }

  return { list, add, remove };
}
