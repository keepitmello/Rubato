import { existsSync as existsSyncFs, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL_ID, DEFAULT_PROVIDER } from "./defaults.mjs";
import {
  CUSTOM_PROVIDER_IDS,
  OPENGATEWAY_PROVIDER_ID,
  SUPPORTED_PROVIDER_IDS,
  builtinProviderIds,
  foreignProviderIds,
} from "./provider-ids.mjs";
import { BAI_BASE_URL, BAI_FLASH_MODEL_ID, BAI_PROVIDER_ID, isBaiAllowedModelId } from "./bai-route.mjs";
import { cloneModelRow, currentCustomModels, readCustomModels } from "./custom-models.mjs";

export { BAI_FLASH_MODEL_ID, BAI_PROVIDER_ID, OPENGATEWAY_PROVIDER_ID };

export function settingsPath(agentDir) {
  return join(agentDir, "settings.json");
}

export function modelsPath(agentDir) {
  return join(agentDir, "models.json");
}

/**
 * DeepSeek V4.1 Flash 계열의 능력. b.ai 와 OpenGateway 가 같은 모델을 서로 다른 주소로
 * 판다. 능력은 벤더 사실이라 템플릿이 소유하고, 두 프로바이더가 이 한 벌을 나눠 쓴다.
 *
 * 이미지: 실측으로 두 주소 모두 이미지 블록을 그대로 보내면 읽는다. `["text"]` 로 두면
 * read 툴이 이미지를 빼고 안내 문구만 돌려주고, pi-ai 는 요청에서 이미지를
 * 자리표시자로 바꾼다 — 붙여넣은 스크린샷이 조용히 사라지고 모델은 그게
 * 왜 왔는지도 모른다.
 */
const DEEPSEEK_FLASH_CAPABILITIES = Object.freeze({
  contextWindow: 1_000_000,
  maxTokens: 384_000,
  input: Object.freeze(["text", "image"]),
  reasoning: true,
  thinkingLevelMap: Object.freeze({
    minimal: null,
    low: "low",
    medium: null,
    high: "high",
    max: "max",
  }),
  compat: Object.freeze({
    supportsStore: false,
    supportsDeveloperRole: false,
    supportsReasoningEffort: true,
    maxTokensField: "max_tokens",
    requiresReasoningContentOnAssistantMessages: true,
    thinkingFormat: "deepseek",
  }),
});

/** Pi custom provider. The key stays local (`$BAI_API_KEY` or a literal apiKey). */
export const DEFAULT_BAI_PROVIDER = Object.freeze({
  name: "B.AI",
  baseUrl: BAI_BASE_URL,
  api: "openai-completions",
  apiKey: "$BAI_API_KEY",
  authHeader: true,
  models: Object.freeze([
    Object.freeze({ id: BAI_FLASH_MODEL_ID, name: "v4.1 Flash", ...DEEPSEEK_FLASH_CAPABILITIES }),
  ]),
});

export const OPENGATEWAY_BASE_URL = "https://apis.opengateway.ai/v1";
/** OpenGateway 모델 id 는 `제작사/모델` 이라 슬래시를 품는다. 피커 슬러그는 `opengateway/deepseek/…`. */
export const OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID = "deepseek/deepseek-v4.1-flash-ultrafast";
/** Ultrafast 와 같은 모델을 더 느리고 훨씬 싸게 판다. 배치·밤샘 에이전트용이다. */
export const OPENGATEWAY_FLASH_ECO_MODEL_ID = "deepseek/deepseek-v4.1-flash-eco";
/** 텍스트 전용·출력 131k. 실측(`GET /v1/models`)으로 image 미지원이라 capabilities 를 따로 둔다. */
export const OPENGATEWAY_FLASH_SANTA_MODEL_ID = "deepseek/deepseek-v4.1-flash-santa";

const OPENGATEWAY_FLASH_SANTA_CAPABILITIES = Object.freeze({
  ...DEEPSEEK_FLASH_CAPABILITIES,
  maxTokens: 131_072,
  input: Object.freeze(["text"]),
});

/**
 * Pi custom provider. 키는 `rubato auth` 가 auth.json 에 두고, 환경변수는 대체 경로다.
 * 값은 게이트웨이가 일정에 따라 할인율을 바꾸므로 `cost` 를 박지 않는다 — `GET /v1/models` 의 pricing 이 정본이다.
 */
export const DEFAULT_OPENGATEWAY_PROVIDER = Object.freeze({
  name: "OpenGateway",
  baseUrl: OPENGATEWAY_BASE_URL,
  api: "openai-completions",
  apiKey: "$OPENGATEWAY_API_KEY",
  authHeader: true,
  models: Object.freeze([
    Object.freeze({
      id: OPENGATEWAY_FLASH_ULTRAFAST_MODEL_ID,
      name: "v4.1 Flash Ultrafast",
      ...DEEPSEEK_FLASH_CAPABILITIES,
    }),
    Object.freeze({
      id: OPENGATEWAY_FLASH_ECO_MODEL_ID,
      name: "v4.1 Flash Eco",
      ...DEEPSEEK_FLASH_CAPABILITIES,
    }),
    Object.freeze({
      id: OPENGATEWAY_FLASH_SANTA_MODEL_ID,
      name: "v4.1 Flash Santa",
      ...OPENGATEWAY_FLASH_SANTA_CAPABILITIES,
    }),
  ]),
});

function hasBaiProvider(providers) {
  const bai = providers?.[BAI_PROVIDER_ID];
  return bai != null && typeof bai === "object" && !Array.isArray(bai);
}

export function baiProviderLooksCurrent(providers) {
  if (!hasBaiProvider(providers)) return false;
  const models = providers[BAI_PROVIDER_ID].models;
  if (!Array.isArray(models)) return false;
  // b-ai 목록의 DeepSeek 아닌 행은 매 요청 거부된다(bai-route.mjs). 남겨 두면
  // 피커에 고를 수 없는 모델이 보이니 현재가 아니다.
  if (models.some((model) => !isBaiAllowedModelId(model?.id))) return false;
  const ours = models.find((model) => model?.id === BAI_FLASH_MODEL_ID);
  // id 만 보면 이미 설치된 파일이 영원히 현재로 남아, 능력을 고쳐도 그 기기는
  // 안 바뀐다. 이미지 능력을 현재성의 일부로 본다.
  return Boolean(ours) && Array.isArray(ours.input) && ours.input.includes("image");
}

function ensureBaiProvider(providers) {
  const next = { ...providers };
  const existing = hasBaiProvider(next) ? next[BAI_PROVIDER_ID] : null;
  if (!existing) {
    next[BAI_PROVIDER_ID] = structuredClone(DEFAULT_BAI_PROVIDER);
    return next;
  }
  const template = DEFAULT_BAI_PROVIDER.models[0];
  const models = Array.isArray(existing.models)
    ? existing.models.filter((model) => isBaiAllowedModelId(model?.id))
    : [];
  const index = models.findIndex((model) => model?.id === BAI_FLASH_MODEL_ID);
  if (index === -1) models.push(structuredClone(template));
  else models[index] = { ...models[index], input: [...template.input] };
  next[BAI_PROVIDER_ID] = { ...structuredClone(DEFAULT_BAI_PROVIDER), ...existing, models };
  return next;
}

function isPlainObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/** 템플릿이 소유한 필드가 전부 같아야 현재다. 사용자가 덧붙인 필드는 보지 않는다. */
function rowMatchesTemplate(row, template) {
  return Object.entries(template).every(([key, value]) => JSON.stringify(row?.[key]) === JSON.stringify(value));
}

export function openGatewayProviderLooksCurrent(providers) {
  const provider = providers?.[OPENGATEWAY_PROVIDER_ID];
  if (!isPlainObject(provider) || !Array.isArray(provider.models)) return false;
  return DEFAULT_OPENGATEWAY_PROVIDER.models.every((template) =>
    provider.models.some((model) => model?.id === template.id && rowMatchesTemplate(model, template)),
  );
}

// b.ai 와 달리 OpenGateway 는 다른 모델 행을 걷지 않는다 — 이 키로 나가는 요청의 모델
// 경계는 피커 카탈로그가 정한다. 우리 행만 템플릿으로 맞추고 나머지는 사용자 몫이다.
function ensureOpenGatewayProvider(providers) {
  const next = { ...providers };
  const existing = isPlainObject(next[OPENGATEWAY_PROVIDER_ID]) ? next[OPENGATEWAY_PROVIDER_ID] : null;
  const models = Array.isArray(existing?.models) ? [...existing.models] : [];
  for (const template of DEFAULT_OPENGATEWAY_PROVIDER.models) {
    const index = models.findIndex((model) => model?.id === template.id);
    if (index === -1) models.push(structuredClone(template));
    else {
      const { customModel: _dropped, ...rest } = models[index];
      models[index] = { ...rest, ...structuredClone(template) };
    }
  }
  next[OPENGATEWAY_PROVIDER_ID] = { ...structuredClone(DEFAULT_OPENGATEWAY_PROVIDER), ...existing, models };
  return next;
}

/** Pi builtin 에 없는 id 라 b-ai 처럼 disabledProviders 와 부딪히지 않는다. */
export const NANOGPT_PROVIDER_ID = "nanogpt";
/** API 키 연동용 호스트. 웹 호스트(nano-gpt.com)보다 긴 요청과 큰 본문을 받는다. */
export const NANOGPT_BASE_URL = "https://api.nano-gpt.com/api/v1";
export const NANOGPT_GLM_UNCENSORED_MODEL_ID = "z-ai/glm-5.3-uncensored";
export const NANOGPT_GLM_FLASH_UNCENSORED_MODEL_ID = "z-ai/glm-5.3-flash-uncensored";

/** 두 행이 같이 쓰는 요청 형식. 추론은 `reasoning_effort` 로 켜고 응답은 `delta.reasoning`
 * 으로 오는데, pi-ai 기본 openai 형식이 둘 다 그대로 다룬다. */
const NANOGPT_COMPAT = Object.freeze({
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: true,
  maxTokensField: "max_tokens",
  thinkingFormat: "openai",
});

/**
 * Pi custom provider. 키는 `rubato auth` 가 auth.json 에 두고, 환경변수는 대체 경로다.
 * 능력·가격은 `GET /api/v1/models?detailed=true` 의 각 모델 행이 정본이다(가격은 백만 토큰당 USD).
 * - GLM 5.3 Uncensored: 1M 문맥, 출력 128K, 글자만, 추론 노력 low·high·max.
 * - GLM 5.3 Flash Uncensored: 1M 문맥, 출력 32K, 글자+이미지, 추론 노력 low·high.
 */
export const DEFAULT_NANOGPT_PROVIDER = Object.freeze({
  name: "NanoGPT",
  baseUrl: NANOGPT_BASE_URL,
  api: "openai-completions",
  apiKey: "$NANOGPT_API_KEY",
  authHeader: true,
  models: Object.freeze([
    Object.freeze({
      id: NANOGPT_GLM_UNCENSORED_MODEL_ID,
      name: "GLM 5.3 Uncensored",
      contextWindow: 1_048_576,
      maxTokens: 131_072,
      input: Object.freeze(["text"]),
      reasoning: true,
      cost: Object.freeze({ input: 1.25, output: 2.25, cacheRead: 0.3, cacheWrite: 0 }),
      thinkingLevelMap: Object.freeze({ minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" }),
      compat: NANOGPT_COMPAT,
    }),
    Object.freeze({
      id: NANOGPT_GLM_FLASH_UNCENSORED_MODEL_ID,
      name: "GLM 5.3 Flash Uncensored",
      contextWindow: 1_048_576,
      maxTokens: 32_768,
      input: Object.freeze(["text", "image"]),
      reasoning: true,
      cost: Object.freeze({ input: 0.2, output: 0.8, cacheRead: 0.07, cacheWrite: 0 }),
      thinkingLevelMap: Object.freeze({ minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: null }),
      compat: NANOGPT_COMPAT,
    }),
  ]),
});

export function nanoGptProviderLooksCurrent(providers) {
  const provider = providers?.[NANOGPT_PROVIDER_ID];
  if (!isPlainObject(provider) || !Array.isArray(provider.models)) return false;
  return DEFAULT_NANOGPT_PROVIDER.models.every((template) =>
    provider.models.some((model) => model?.id === template.id && rowMatchesTemplate(model, template)),
  );
}

// OpenGateway 와 같은 방식이다: 우리 행만 템플릿으로 맞추고 사용자가 더한 행은 둔다.
function ensureNanoGptProvider(providers) {
  const next = { ...providers };
  const existing = isPlainObject(next[NANOGPT_PROVIDER_ID]) ? next[NANOGPT_PROVIDER_ID] : null;
  const models = Array.isArray(existing?.models) ? [...existing.models] : [];
  for (const template of DEFAULT_NANOGPT_PROVIDER.models) {
    const index = models.findIndex((model) => model?.id === template.id);
    if (index === -1) models.push(structuredClone(template));
    else {
      const { customModel: _dropped, ...rest } = models[index];
      models[index] = { ...rest, ...structuredClone(template) };
    }
  }
  next[NANOGPT_PROVIDER_ID] = { ...structuredClone(DEFAULT_NANOGPT_PROVIDER), ...existing, models };
  return next;
}

/**
 * 끄는 built-in OAuth extension.
 *
 * `cursor-cli-oauth` 는 real `cursor-agent` binary 를 띄우는 별개 lane 이고, native
 * Connect-RPC 와 동시에 노출하지 않는다(설계). 그런데 이것을 끄지 않으면 그 lane 의
 * catalog 가 **우리 모델 id 를 가린다** — `gemini-3.8-flash` 를 `input: ["text"]` 로 들고
 * 있어서, 같은 id 인 Antigravity 모델이 이미지 능력을 잃고 도구 결과 변환에서 죽는다.
 *
 * 시험이 이 목록을 다시 적지 않게 내보낸다. 실 세션과 다른 구성을 검증하면 그 검증은
 * 실 세션에 대해 아무것도 말하지 않는다.
 */
export const DISABLED_OAUTH_EXTENSIONS = ["claude-sdk-oauth", "cursor-cli-oauth"];

/**
 * 끄는 built-in 웹 검색 extension.
 *
 * `anthropic-web-search` 는 벤더 서버가 직접 도는 `web_search` 도구를 붙이고 시스템
 * 프롬프트에 그 사용법 문단까지 얹는다. 그 경로는 우리가 통제하지 못하는 축을 둘
 * 들여온다: 검색 실행이 모델 벤더의 과금·정책에 묶이고, 결과가 `encrypted_content`
 * 를 실은 provider-native 블록으로 대화에 남아 다른 모델로 갈아탈 때 replay 대상이
 * 된다. 웹은 Aside 로 간다 — 로그인 세션과 차단 우회까지 한 경로가 맡는다.
 *
 * `websearch` 를 함께 끄는 이유는 그것이 남으면 **거짓말을 하기 때문**이다. 그 확장은
 * `anthropic-web-search` 가 켜져 있다고 보고(판정이 env 만 읽는다) "provider 네이티브가
 * 처리한다"는 안내를 돌려주는데, 네이티브를 끈 뒤에는 아무도 처리하지 않는다. 게다가
 * 이 기기에는 `websearch.json` 이 없어 실제로 부를 수 있는 백엔드도 없다.
 *
 * `webfetch` 는 남긴다. URL 하나를 가져오는 것은 브라우저를 띄울 값이 아니다.
 */
export const DISABLED_WEB_SEARCH_EXTENSIONS = ["anthropic-web-search", "websearch"];

/** settings.json 에 적히는 전체 목록. 두 갈래를 한 곳에서 합친다. */
export const DISABLED_BUILTIN_EXTENSIONS = [...DISABLED_OAUTH_EXTENSIONS, ...DISABLED_WEB_SEARCH_EXTENSIONS];

/** Subtracted from the model cache TTL so a foreground wait never straddles expiry. */
export const PROMPT_CACHE_SAFETY_BUFFER_SECONDS = 300;

function promptCacheDefaults(current) {
  const existing =
    current.promptCache && typeof current.promptCache === "object" && !Array.isArray(current.promptCache)
      ? current.promptCache
      : {};
  // Policy-owned keys stay current. Other user subkeys (keepAlive, goalBackstop, …) survive.
  return {
    ...existing,
    cacheAwareTimeouts: true,
    safetyBufferSeconds: PROMPT_CACHE_SAFETY_BUFFER_SECONDS,
  };
}

function promptCacheLooksCurrent(current) {
  return (
    current.promptCache?.cacheAwareTimeouts === true &&
    current.promptCache?.safetyBufferSeconds === PROMPT_CACHE_SAFETY_BUFFER_SECONDS
  );
}

function readJson(path, { exists, readFile }) {
  if (!exists(path)) return {};
  try {
    const parsed = JSON.parse(readFile(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function settingsLookCurrent(current) {
  if (!current || typeof current !== "object") return false;
  if (typeof current.defaultProvider !== "string" || current.defaultProvider.length === 0) return false;
  if (typeof current.defaultModel !== "string" || current.defaultModel.length === 0) return false;
  if (current.tips !== false) return false;
  if (typeof current.hideThinkingBlock !== "boolean") return false;
  if (!Array.isArray(current.disabledBuiltinExtensions)) return false;
  if (!DISABLED_BUILTIN_EXTENSIONS.every((id) => current.disabledBuiltinExtensions.includes(id))) return false;
  if (current.retry?.maxRetries == null) return false;
  if (current.retry?.modelFallback == null) return false;
  if (!promptCacheLooksCurrent(current)) return false;
  return true;
}

export function modelsLookCurrent(current) {
  if (!current || typeof current !== "object") return false;
  if (!Array.isArray(current.disabledProviders) || current.disabledProviders.length === 0) return false;
  // vercel 한 줄만 보면 잘린 목록도 현재로 승격된다. openai API 가 피커에
  // 남은 이유가 그것이다 — foreign 전부를 끄고 우리 id 는 끄지 않았는지를 본다.
  const required = foreignProviderIds(builtinProviderIds());
  if (!required.every((id) => current.disabledProviders.includes(id))) return false;
  const ours = [...SUPPORTED_PROVIDER_IDS, ...CUSTOM_PROVIDER_IDS];
  if (ours.some((id) => current.disabledProviders.includes(id))) return false;
  return (
    baiProviderLooksCurrent(current.providers) &&
    openGatewayProviderLooksCurrent(current.providers) &&
    nanoGptProviderLooksCurrent(current.providers)
  );
}

const MODELS_JSON_CUSTOM_PROVIDERS = Object.freeze([
  Object.freeze([OPENGATEWAY_PROVIDER_ID, DEFAULT_OPENGATEWAY_PROVIDER]),
  Object.freeze([NANOGPT_PROVIDER_ID, DEFAULT_NANOGPT_PROVIDER]),
]);

function resolveCustomModelsOption(options = {}) {
  if (options.customModels && typeof options.customModels === "object") return options.customModels;
  if (options.home) return readCustomModels({ home: options.home });
  return currentCustomModels(options.env?.HOME || homedir());
}

function expectedCustomModelRow(models, defaultTemplate, entry) {
  const template =
    defaultTemplate.models.find((m) => m?.id === entry.baseId) ??
    models.find((m) => m?.id === entry.baseId && m?.customModel !== true) ??
    models.find((m) => m?.customModel !== true) ??
    defaultTemplate.models[0];
  return template ? cloneModelRow(template, entry) : null;
}

function customRowsMatch(row, expected) {
  return (
    row?.customModel === true &&
    rowMatchesTemplate(row, expected)
  );
}

function syncProviderCustomModels(providers, providerId, defaultTemplate, entries) {
  const provider = isPlainObject(providers[providerId]) ? providers[providerId] : null;
  if (!provider) return providers;
  const models = Array.isArray(provider.models) ? [...provider.models] : [];
  const builtinIds = new Set(defaultTemplate.models.map((m) => m.id));
  const desiredById = new Map();
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (!entry?.id || builtinIds.has(entry.id) || desiredById.has(entry.id)) continue;
      desiredById.set(entry.id, entry);
    }
  }

  let changed = false;
  const nextModels = [];
  for (const row of models) {
    if (row?.customModel === true) {
      if (builtinIds.has(row.id) || !desiredById.has(row.id)) {
        changed = true;
        continue;
      }
      const expected = expectedCustomModelRow(models, defaultTemplate, desiredById.get(row.id));
      if (expected && !customRowsMatch(row, expected)) {
        nextModels.push(expected);
        changed = true;
        continue;
      }
    }
    nextModels.push(row);
  }

  for (const [id, entry] of desiredById) {
    if (nextModels.some((m) => m?.id === id)) continue;
    const expected = expectedCustomModelRow(nextModels, defaultTemplate, entry);
    if (!expected) continue;
    nextModels.push(expected);
    changed = true;
  }
  if (!changed) return providers;
  return { ...providers, [providerId]: { ...provider, models: nextModels } };
}

function customModelsLookCurrent(providers, customModels) {
  const custom = customModels && typeof customModels === "object" ? customModels : {};
  for (const [providerId, defaultTemplate] of MODELS_JSON_CUSTOM_PROVIDERS) {
    const entries = Object.hasOwn(custom, providerId) ? custom[providerId] : null;
    const models = Array.isArray(providers?.[providerId]?.models) ? providers[providerId].models : null;
    const builtinIds = new Set(defaultTemplate.models.map((m) => m.id));
    const desiredById = new Map();
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (!entry?.id || builtinIds.has(entry.id) || desiredById.has(entry.id)) continue;
        desiredById.set(entry.id, entry);
      }
    }
    if (models === null) {
      if (desiredById.size > 0) return false;
      continue;
    }
    for (const row of models) {
      if (row?.customModel === true) {
        if (builtinIds.has(row.id) || !desiredById.has(row.id)) return false;
        const expected = expectedCustomModelRow(models, defaultTemplate, desiredById.get(row.id));
        if (expected && !customRowsMatch(row, expected)) return false;
      }
    }
    for (const id of desiredById.keys()) {
      if (!models.some((m) => m?.id === id)) return false;
    }
  }
  return true;
}

const MANAGED_MODELS_JSON_PROVIDERS = Object.freeze([BAI_PROVIDER_ID, OPENGATEWAY_PROVIDER_ID, NANOGPT_PROVIDER_ID]);

function readModelsState(path, { exists, readFile }) {
  if (!exists(path)) return { ok: true, data: {}, existed: false };
  let parsed;
  try {
    parsed = JSON.parse(readFile(path, "utf8"));
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
  if (!isPlainObject(parsed)) return { ok: false, reason: "invalid-root" };
  if (parsed.providers !== undefined && !isPlainObject(parsed.providers)) {
    return { ok: false, reason: "invalid-providers" };
  }
  if (isPlainObject(parsed.providers)) {
    for (const providerId of MANAGED_MODELS_JSON_PROVIDERS) {
      if (!Object.hasOwn(parsed.providers, providerId)) continue;
      const entry = parsed.providers[providerId];
      if (entry !== undefined && !isPlainObject(entry)) return { ok: false, reason: `invalid-provider:${providerId}` };
      if (isPlainObject(entry) && entry.models !== undefined && !Array.isArray(entry.models)) {
        return { ok: false, reason: `invalid-models:${providerId}` };
      }
    }
  }
  return { ok: true, data: parsed, existed: true };
}

export function sessionDefaultsLookCurrent(
  agentDir,
  { exists = existsSyncFs, readFile = readFileSync, customModels, home, env } = {},
) {
  const settingsOk = settingsLookCurrent(readJson(settingsPath(agentDir), { exists, readFile }));
  const modelsState = readModelsState(modelsPath(agentDir), { exists, readFile });
  if (!modelsState.ok) return settingsOk;
  const custom = resolveCustomModelsOption({ customModels, home, env });
  return (
    settingsOk &&
    modelsLookCurrent(modelsState.data) &&
    customModelsLookCurrent(modelsState.data.providers, custom)
  );
}

export function ensureSessionDefaults(
  agentDir,
  { exists = existsSyncFs, readFile = readFileSync, writeFile = writeFileSync, customModels, home, env } = {},
) {
  const path = settingsPath(agentDir);
  const current = readJson(path, { exists, readFile });
  const modelsState = readModelsState(modelsPath(agentDir), { exists, readFile });
  const custom = resolveCustomModelsOption({ customModels, home, env });
  const modelsCurrent = !modelsState.ok || (
    modelsLookCurrent(modelsState.data) &&
    customModelsLookCurrent(modelsState.data.providers, custom)
  );
  if (settingsLookCurrent(current) && modelsCurrent) {
    return current;
  }
  const disabled = new Set([
    ...(current.disabledBuiltinExtensions ?? []),
    ...DISABLED_BUILTIN_EXTENSIONS,
  ]);
  const next = {
    ...current,
    defaultProvider: current.defaultProvider ?? DEFAULT_PROVIDER,
    defaultModel: current.defaultModel ?? DEFAULT_MODEL_ID,
    // true 는 "안 보여준다" 가 아니라 "접어 둔다" 는 뜻이다. 렌더러는
    // hideThinkingBlock && !thinkingExpanded 로 판정하므로, true 여야 라벨을
    // 눌러 펴고 그 안에서 사고가 흐른다. false 로 두면 접기 자체가 사라져
    // 산문이 본문에 그대로 쏟아진다.
    hideThinkingBlock: current.hideThinkingBlock ?? true,
    // 기본 3회(2+4+8초)는 provider 가 잠깐 흔들리는 경우를 못 덮는다. 5회(약
    // 62초)는 핫스팟처럼 연결이 10초씩 막히는 회선에서 한 턴이 3분 가까이 다
    // 쓰고 끝났다(2026-09-25). 8회면 2+4+8+16+32+60+60+60 ≈ 4분을 버틴다.
    // 사용자가 적어 둔 값은 건드리지 않는다 — 이미 5 가 적힌 설치는 그대로 5 다.
    //
    // modelFallback 은 엔진 기본이 true 다(senpi retry-fallback/settings.js).
    // 켜져 있으면 거절(refusal)을 만났을 때 같은 모델로 재시도하는 대신 체인의
    // 다음 모델로 갈아타고, 그 전환은 pinned 라 쿨다운 뒤에도 안 돌아온다 —
    // 사용자가 고른 모델이 조용히 바뀐 채로 세션이 이어진다. 우리는 거기서
    // 턴을 멈추고 에러를 그대로 보여주는 쪽을 고른다.
    retry: { maxRetries: 8, modelFallback: false, ...current.retry },
    promptCache: promptCacheDefaults(current),
    tips: false,
    disabledBuiltinExtensions: [...disabled],
  };
  writeFile(path, `${JSON.stringify(next, null, 2)}\n`);
  ensureModelsConfig(agentDir, { exists, readFile, writeFile, customModels: custom, home, env });
  return next;
}

/**
 * disabledProviders 는 계산된 값이지 사용자가 쌓아 올린 목록이 아니다. 예전에는
 * 기존 항목을 그대로 합치기만 해서, 한 번 disabled 로 박힌 id 는 나중에 우리
 * 프로바이더가 되어도 파일에 영원히 남았다 — openai-codex 가 피커에서 사라진
 * 정체가 그것이다. 그래서 우리 것으로 돌아온 id(ours)는 여기서 회수한다.
 */
export function mergeDisabledProviders(current, required, ours = []) {
  const reclaimed = new Set(ours);
  const existing = Array.isArray(current?.disabledProviders) ? current.disabledProviders : [];
  return [...new Set([...existing, ...required])].filter(
    (id) => typeof id === "string" && id.length > 0 && !reclaimed.has(id),
  );
}

export function ensureModelsConfig(
  agentDir,
  { exists = existsSyncFs, readFile = readFileSync, writeFile = writeFileSync, customModels, home, env } = {},
) {
  const path = modelsPath(agentDir);
  const modelsState = readModelsState(path, { exists, readFile });
  if (!modelsState.ok) return null;
  const current = modelsState.data;
  let providers = ensureNanoGptProvider(
    ensureOpenGatewayProvider(ensureBaiProvider(isPlainObject(current.providers) ? current.providers : {})),
  );
  const custom = resolveCustomModelsOption({ customModels, home, env });
  for (const [providerId, defaultTemplate] of MODELS_JSON_CUSTOM_PROVIDERS) {
    const entries = Object.hasOwn(custom, providerId) ? custom[providerId] : null;
    providers = syncProviderCustomModels(providers, providerId, defaultTemplate, entries);
  }
  const next = {
    ...current,
    providers,
    disabledProviders: mergeDisabledProviders(
      current,
      foreignProviderIds(builtinProviderIds()),
      [...SUPPORTED_PROVIDER_IDS, ...CUSTOM_PROVIDER_IDS],
    ),
  };
  writeFile(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}
