import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isSubModelId } from "./picker-catalog.mjs";
import { OPENGATEWAY_PROVIDER_ID, SUPPORTED_PROVIDER_IDS } from "./provider-ids.mjs";

export const CUSTOM_MODELS_PATH = Object.freeze(["providers", "customModels"]);

const NANOGPT_PROVIDER_ID = "nanogpt";
const UNSUPPORTED_CUSTOM_MODEL_PROVIDERS = new Set(["agy", "b-ai"]);
export const SUPPORTED_CUSTOM_MODEL_PROVIDERS = Object.freeze(
  new Set(
    [...SUPPORTED_PROVIDER_IDS, OPENGATEWAY_PROVIDER_ID, NANOGPT_PROVIDER_ID].filter(
      (id) => !UNSUPPORTED_CUSTOM_MODEL_PROVIDERS.has(id),
    ),
  ),
);

// Model IDs may carry vendor prefixes with slashes (OpenGateway/NanoGPT) or colons,
// while rejecting whitespace, path traversal (`..`), leading/trailing slashes, empty segments,
// and reserved account-lane suffixes (`-sub`, `-sub2`).
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,198}$/;
const MAX_DISPLAY_NAME_LENGTH = 120;

export function isValidCustomModelProvider(value) {
  return typeof value === "string" && SUPPORTED_CUSTOM_MODEL_PROVIDERS.has(value);
}

export function isValidModelId(value) {
  if (typeof value !== "string" || !MODEL_ID_PATTERN.test(value)) return false;
  if (value.endsWith("/") || value.includes("//") || value.includes("..")) return false;
  if (isSubModelId(value)) return false;
  return true;
}

export function normalizeCustomModelEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const baseId = typeof raw.baseId === "string" ? raw.baseId.trim() : "";
  if (!isValidModelId(id) || !isValidModelId(baseId)) return null;
  const rawName = typeof raw.name === "string" ? raw.name.trim() : "";
  const name = rawName ? rawName.slice(0, MAX_DISPLAY_NAME_LENGTH) : undefined;
  return name ? { id, baseId, name } : { id, baseId };
}

export function normalizeCustomModelsMap(raw) {
  const result = Object.create(null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return result;
  for (const [provider, entries] of Object.entries(raw)) {
    if (!isValidCustomModelProvider(provider) || !Array.isArray(entries)) continue;
    const seen = new Set();
    const list = [];
    for (const entry of entries) {
      const normalized = normalizeCustomModelEntry(entry);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      list.push(normalized);
    }
    if (list.length > 0) result[provider] = list;
  }
  return result;
}

export function toPlainCustomModelsMap(map) {
  const plain = {};
  for (const [provider, entries] of Object.entries(normalizeCustomModelsMap(map))) {
    plain[provider] = entries;
  }
  return plain;
}

/**
 * Strip line/block comments and trailing commas from JSONC without pulling
 * a parser dependency into standalone `rubato-pi` imports.
 */
export function stripJsonc(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (lineComment) {
      if (ch === "\n") {
        lineComment = false;
        out += ch;
      }
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }

    if (ch === "\"") {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      lineComment = true;
      i += 1;
    } else if (ch === "/" && next === "*") {
      blockComment = true;
      i += 1;
    } else {
      out += ch;
    }
  }

  let cleaned = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j += 1;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    cleaned += ch;
  }
  return cleaned;
}

export function customModelsConfigPath(home = process.env.HOME || homedir()) {
  const jsonc = join(home, ".rubato", "rubato.jsonc");
  const json = join(home, ".rubato", "rubato.json");
  return !existsSync(jsonc) && existsSync(json) ? json : jsonc;
}

export function readCustomModels({ home = process.env.HOME || homedir(), readFile = readFileSync } = {}) {
  try {
    const raw = readFile(customModelsConfigPath(home), "utf8");
    const parsed = JSON.parse(stripJsonc(raw));
    return toPlainCustomModelsMap(parsed?.providers?.customModels);
  } catch {
    return {};
  }
}

let cached;

/** Cached reader that re-reads rubato.jsonc only when its mtime or size changes. */
export function currentCustomModels(home = process.env.HOME || homedir()) {
  const file = customModelsConfigPath(home);
  let stamp = "missing";
  try {
    const stat = statSync(file);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    // Missing config means no custom models.
  }
  if (cached?.file === file && cached.stamp === stamp) return cached.value;
  const value = stamp === "missing" ? {} : readCustomModels({ home });
  cached = { file, stamp, value };
  return value;
}

export function cloneModelRow(template, entry) {
  const clone = typeof structuredClone === "function" ? structuredClone(template) : { ...template };
  clone.id = entry.id;
  clone.name = entry.name || entry.id;
  // The product catalog admits rows by id; this mark is how a user-registered id gets through.
  clone.customModel = true;
  // Variant-only routing overrides (e.g. Codex `-fast` upstreamModelId/serviceTier)
  // must not redirect the new model id back to the template's wire id.
  delete clone.upstreamModelId;
  delete clone.serviceTier;
  return clone;
}

/**
 * Derive custom model rows by cloning an existing template row in the same provider.
 * Upstream/native rows always take precedence when an id is later added officially.
 */
export function deriveCustomModels(nativeModels, entries) {
  if (!Array.isArray(nativeModels) || nativeModels.length === 0) return [];
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const nativeIds = new Set(nativeModels.map((model) => model?.id).filter(Boolean));
  const byId = new Map();
  for (const model of nativeModels) {
    if (model?.id && !byId.has(model.id)) byId.set(model.id, model);
  }
  const fallbackTemplate = nativeModels.find((model) => model?.id && !isSubModelId(model.id)) ?? nativeModels[0];
  if (!fallbackTemplate) return [];

  const derived = [];
  const addedIds = new Set();
  for (const raw of entries) {
    const entry = normalizeCustomModelEntry(raw);
    if (!entry) continue;
    if (nativeIds.has(entry.id) || addedIds.has(entry.id)) continue;
    const template = byId.get(entry.baseId) ?? fallbackTemplate;
    derived.push(cloneModelRow(template, entry));
    addedIds.add(entry.id);
  }
  return derived;
}

/**
 * Re-tag rows that match `providers.customModels` (for `models.json`-backed providers whose
 * `customModel` flag is stripped by stock Pi's `modelFromJson`). Upstream catalog rows always
 * win: if an ID is in the official catalog, any stale `customModel` flag is cleared so the
 * official label/identity prevails.
 */
export function tagCustomModelRows(models, customMap, { isCatalogSlug = () => false } = {}) {
  if (!Array.isArray(models) || models.length === 0) return models;
  const normalized = normalizeCustomModelsMap(customMap);
  let changed = false;
  const next = models.map((model) => {
    if (!model || typeof model.provider !== "string" || typeof model.id !== "string") return model;
    const slug = `${model.provider}/${model.id}`;
    if (isCatalogSlug(slug)) {
      if (model.customModel !== true) return model;
      changed = true;
      const { customModel: _dropped, ...rest } = model;
      return rest;
    }
    if (model.customModel === true) return model;
    const entries = Object.hasOwn(normalized, model.provider) ? normalized[model.provider] : null;
    if (!entries) return model;
    const entry = entries.find((item) => item.id === model.id);
    if (!entry) return model;
    changed = true;
    return {
      ...model,
      customModel: true,
      ...(entry.name ? { name: entry.name } : {}),
    };
  });
  return changed ? next : models;
}

/**
 * Layer user-defined custom models onto a direct provider without mutating its
 * upstream catalog or losing picker visibility through allowlist filters.
 */
export function withCustomModels(provider, { readCustomModels: readMap, env = process.env } = {}) {
  const nativeGetModels = provider.getModels.bind(provider);
  const nativeFilter = provider.filterModels;
  const loadEntries = () => {
    const map = readMap ? readMap() : currentCustomModels(env?.HOME || homedir());
    if (!map || typeof map !== "object" || !Object.hasOwn(map, provider.id)) return [];
    const list = map[provider.id];
    if (!Array.isArray(list)) return [];
    return list.map(normalizeCustomModelEntry).filter(Boolean);
  };

  return {
    ...provider,
    getModels: () => {
      const native = nativeGetModels();
      const entries = loadEntries();
      if (entries.length === 0) return native;
      const extra = deriveCustomModels(native, entries);
      return extra.length > 0 ? [...native, ...extra] : native;
    },
    filterModels: (models, credential) => {
      const filtered = nativeFilter ? nativeFilter(models, credential) : models;
      const entries = loadEntries();
      if (entries.length === 0 || !Array.isArray(models) || models.length === 0) return filtered;

      const keptIds = new Set(filtered.map((model) => model?.id));
      const byId = new Map();
      for (const model of models) {
        if (model?.id && !isSubModelId(model.id) && !byId.has(model.id)) byId.set(model.id, model);
      }

      const appended = [];
      for (const entry of entries) {
        if (!keptIds.has(entry.id) && byId.has(entry.id)) {
          appended.push(byId.get(entry.id));
          keptIds.add(entry.id);
        }
      }
      return appended.length > 0 ? [...filtered, ...appended] : filtered;
    },
  };
}
