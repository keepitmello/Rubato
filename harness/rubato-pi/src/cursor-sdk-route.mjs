// Official @cursor/sdk provider route for rubato-pi (Grok Build).
//
// Replaces the private Connect HTTP/2 endpoint (`api2.cursor.sh`) with Cursor's
// supported local SDK runtime (`@cursor/sdk` 1.7.0), keeping session reuse,
// model/param separation, and real `RunResult.usage` cache accounting.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { presentCursorPicker } from "./cursor-picker.mjs";

export const CURSOR_SDK_PROVIDER_ID = "cursor";
export const CURSOR_SDK_DISPLAY_NAME = "Grok Build";
export const CURSOR_SDK_API = "cursor-sdk";
export const CURSOR_SDK_BASE_URL = "https://api2.cursor.sh";

const VALID_KEY_PREFIX = /^(?:grok|crsr)_/;
const DEFAULT_CONTEXT_WINDOW = 200_000;
const DEFAULT_MAX_TOKENS = 64_000;

export function isCursorSdkApiKey(value) {
  return typeof value === "string" && VALID_KEY_PREFIX.test(value.trim());
}

/**
 * Resolve an official @cursor/sdk API key (`grok_` / `crsr_`).
 * Refuses private Connect OAuth tokens so callers prompt for a fresh SDK login.
 */
export function cursorSdkAuthFromCredential(credential, env = process.env) {
  const fromEnv = typeof env?.CURSOR_API_KEY === "string" ? env.CURSOR_API_KEY.trim() : "";
  if (isCursorSdkApiKey(fromEnv)) return { apiKey: fromEnv, source: "env:CURSOR_API_KEY" };

  const candidates = [
    ["credential.sdkApiKey", credential?.sdkApiKey],
    ["credential.apiKey", credential?.apiKey],
    ["credential.key", credential?.key],
    ["credential.access", credential?.access],
  ];
  for (const [source, raw] of candidates) {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (isCursorSdkApiKey(value)) return { apiKey: value, source };
  }
  return null;
}

/**
 * Split model ID from SDK parameters so effort/fast/context options are never
 * smuggled through bare-ID guesswork.
 */
export function cursorSdkModelSelection(model, options = {}, catalogEntry) {
  const rawId = typeof model === "string" ? model.trim() : (typeof model?.id === "string" ? model.id.trim() : "");
  if (!rawId) throw new Error("Cursor SDK requires a model ID");
  const declared = Array.isArray(catalogEntry?.sdkParameters)
    ? catalogEntry.sdkParameters
    : (Array.isArray(model?.sdkParameters) ? model.sdkParameters : null);
  const findDeclared = (ids) => declared?.find((p) => ids.includes(p?.id));
  const pickAllowed = (def, value) => {
    if (!def || !Array.isArray(def.values) || def.values.length === 0) return value;
    return def.values.some((v) => String(v?.value ?? v) === value) ? value : undefined;
  };

  const params = [];
  const addParam = (id, value) => {
    if (typeof value !== "string" && typeof value !== "boolean") return;
    const normalized = String(value).trim();
    if (!normalized) return;
    if (!params.some((item) => item.id === id)) params.push({ id, value: normalized });
  };

  const effort = options?.reasoning ?? options?.reasoningEffort ?? options?.effort;
  if (typeof effort === "string" && effort.trim() !== "") {
    const effortDef = findDeclared(["effort", "reasoning_effort", "reasoning"]);
    const effortId = effortDef?.id ?? "effort";
    const value = pickAllowed(effortDef, effort.trim());
    if (value) addParam(effortId, value);
  }
  if (options?.fastMode === true || options?.fast === true) {
    const fastDef = findDeclared(["fast"]);
    if (!declared || fastDef) addParam("fast", "true");
  }
  const contextWindow = options?.contextWindow;
  if (typeof contextWindow === "string" && contextWindow.trim() !== "") {
    const ctxDef = findDeclared(["context"]);
    const value = pickAllowed(ctxDef, contextWindow.trim());
    if (value) addParam("context", value);
  }
  if (declared) {
    const thinkingDef = findDeclared(["thinking"]);
    if (thinkingDef && typeof options?.thinking === "boolean") {
      const value = pickAllowed(thinkingDef, String(options.thinking));
      if (value) addParam("thinking", value);
    }
  }
  if (Array.isArray(options?.params)) {
    for (const item of options.params) {
      if (item && typeof item.id === "string") addParam(item.id.trim(), item.value);
    }
  }

  return params.length > 0 ? { id: rawId, params } : { id: rawId };
}

/**
 * Convert @cursor/sdk TokenUsage to Pi usage shape.
 * Cursor's `inputTokens` already includes `cacheReadTokens` and `cacheWriteTokens`,
 * so subtract them to obtain uncached input without double-counting.
 */
export function extractCursorSdkUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const hasAny =
    typeof usage.inputTokens === "number" ||
    typeof usage.outputTokens === "number" ||
    typeof usage.cacheReadTokens === "number" ||
    typeof usage.cacheWriteTokens === "number";
  if (!hasAny) return null;

  const rawInput = Number.isFinite(usage.inputTokens) ? Math.max(0, usage.inputTokens) : 0;
  const cacheRead = Number.isFinite(usage.cacheReadTokens) ? Math.max(0, usage.cacheReadTokens) : 0;
  const cacheWrite = Number.isFinite(usage.cacheWriteTokens) ? Math.max(0, usage.cacheWriteTokens) : 0;
  const output = Number.isFinite(usage.outputTokens) ? Math.max(0, usage.outputTokens) : 0;
  const uncachedInput = Math.max(0, rawInput - cacheRead - cacheWrite);
  const totalTokens = Number.isFinite(usage.totalTokens)
    ? Math.max(0, usage.totalTokens)
    : uncachedInput + cacheRead + cacheWrite + output;

  return {
    input: uncachedInput,
    output,
    cacheRead,
    cacheWrite,
    totalTokens,
    ...(Number.isFinite(usage.reasoningTokens) ? { reasoningTokens: usage.reasoningTokens } : {}),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function emptyUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function cursorSdkModelsFromCatalog(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof (item.id ?? item.modelId) === "string")
    .map((item) => {
      const id = (item.id ?? item.modelId).trim();
      const params = Array.isArray(item.parameters ?? item.params) ? (item.parameters ?? item.params) : [];
      const hasReasoning =
        typeof item.reasoning === "boolean"
          ? item.reasoning
          : params.some((p) => p?.id === "effort" || p?.id === "reasoning" || p?.id === "thinking");
      return {
        id,
        name: typeof (item.displayName ?? item.name) === "string" && (item.displayName ?? item.name).trim()
          ? (item.displayName ?? item.name).trim()
          : id,
        provider: CURSOR_SDK_PROVIDER_ID,
        api: CURSOR_SDK_API,
        baseUrl: CURSOR_SDK_BASE_URL,
        reasoning: hasReasoning,
        input: ["text", "image"],
        contextWindow: Number.isFinite(item.contextWindow) && item.contextWindow > 0
          ? item.contextWindow
          : DEFAULT_CONTEXT_WINDOW,
        maxTokens: Number.isFinite(item.maxTokens) && item.maxTokens > 0
          ? item.maxTokens
          : DEFAULT_MAX_TOKENS,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        ...(params.length > 0 ? { sdkParameters: params } : {}),
        ...(Array.isArray(item.variants) ? { sdkVariants: item.variants } : {}),
      };
    });
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part?.type === "text" && typeof part.text === "string") return part.text;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function latestUserPrompt(context) {
  const messages = Array.isArray(context?.messages) ? context.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") return messageText(messages[i].content);
  }
  return "";
}

function fullPromptWithHistory(context) {
  const messages = Array.isArray(context?.messages) ? context.messages : [];
  const parts = [];
  if (typeof context?.systemPrompt === "string" && context.systemPrompt.trim()) {
    parts.push(context.systemPrompt.trim());
  }
  for (const msg of messages) {
    const text = messageText(msg?.content);
    if (!text) continue;
    if (msg?.role === "user") parts.push(text);
    else if (msg?.role === "assistant") parts.push(`Assistant: ${text}`);
    else if (msg?.role === "toolResult") parts.push(`Tool result: ${text}`);
  }
  return parts.join("\n\n");
}

function toolSurfaceKey(context) {
  const tools = Array.isArray(context?.tools) ? context.tools : [];
  return tools
    .map((tool) => tool?.name ?? "")
    .filter(Boolean)
    .sort()
    .join(",");
}

function poolKey({ sessionId, cwd, modelSelection, tools }) {
  return JSON.stringify([
    sessionId ?? "",
    cwd ?? "",
    modelSelection.id,
    modelSelection.params ?? [],
    tools,
  ]);
}

/**
 * Load `@cursor/sdk` lazily. Accepts an injected module for offline tests,
 * or resolves from `engineRoot/node_modules/@cursor/sdk` / bare specifier.
 */
export async function loadCursorSdk({ sdk, engineRoot } = {}) {
  if (sdk) return sdk;
  if (typeof engineRoot === "string" && engineRoot.trim() !== "") {
    const entry = join(engineRoot, "node_modules", "@cursor", "sdk", "dist", "esm", "index.js");
    if (existsSync(entry)) return import(pathToFileURL(entry).href);
  }
  return import("@cursor/sdk");
}

/**
 * Official browser login via `Cursor.auth.login()`. Mints a personal fine-grained
 * API key (`grok_`) with `cli:session` scope instead of reusing private Connect tokens.
 */
export async function cursorSdkLogin({
  sdk,
  openUrl,
  onProgress,
  apiKeyName = "Rubato",
  apiKeyTtlMs,
  signal,
} = {}) {
  if (!sdk?.Cursor?.auth?.login) {
    throw new Error("@cursor/sdk is missing Cursor.auth.login");
  }
  let saved;
  const store = {
    load: async () => saved,
    save: async (creds) => { saved = creds; },
    clear: async () => { saved = undefined; },
  };
  const result = await sdk.Cursor.auth.login({
    store,
    apiKeyName,
    ...(Number.isFinite(apiKeyTtlMs) ? { apiKeyTtlMs } : {}),
    openBrowser: openUrl ?? false,
    ...(onProgress ? { onLoginUrl: (url) => onProgress({ type: "auth_url", url }) } : {}),
    ...(signal ? { signal } : {}),
  });
  const apiKey = result?.apiKey ?? saved?.apiKey;
  if (!apiKey) {
    throw new Error("Cursor SDK login did not return an API key");
  }
  const expires = result?.apiKeyExpiresAtMs ?? saved?.apiKeyExpiresAtMs;
  const email = result?.email ?? saved?.email;
  return {
    type: "api_key",
    key: apiKey,
    ...(saved?.backendUrl ? { backendUrl: saved.backendUrl } : {}),
    ...(expires ? { expires } : {}),
    ...(email ? { email } : {}),
  };
}

export function createCursorSdkAgentPool() {
  const agents = new Map();
  return {
    get: (key) => agents.get(key),
    set: (key, entry) => {
      agents.set(key, entry);
      return entry;
    },
    delete: (key) => agents.delete(key),
    clear: () => agents.clear(),
    size: () => agents.size,
  };
}

function createAsyncEventStream(run) {
  const queue = [];
  let done = false;
  let wake = null;
  const push = (event) => {
    queue.push(event);
    if (wake) {
      const fn = wake;
      wake = null;
      fn();
    }
  };
  const finish = () => {
    done = true;
    if (wake) {
      const fn = wake;
      wake = null;
      fn();
    }
  };

  let finalResult;
  const completion = Promise.resolve()
    .then(() => run(push))
    .then((result) => {
      finalResult = result;
    })
    .catch((error) => {
      push({
        type: "error",
        reason: "error",
        error: {
          role: "assistant",
          content: [],
          api: CURSOR_SDK_API,
          provider: CURSOR_SDK_PROVIDER_ID,
          stopReason: "error",
          errorMessage: error instanceof Error ? error.message : String(error),
          usage: emptyUsage(),
          timestamp: Date.now(),
        },
      });
    })
    .finally(finish);

  return {
    result: async () => {
      await completion;
      return finalResult;
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (queue.length > 0) {
          yield queue.shift();
          continue;
        }
        if (done) return;
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}

function messageDeltaText(msg) {
  if (!msg || typeof msg !== "object") return "";
  if (typeof msg.text === "string") return msg.text;
  if (typeof msg.delta === "string") return msg.delta;
  if (Array.isArray(msg.message?.content)) return messageText(msg.message.content);
  return "";
}

export function createCursorSdkStream({
  sdk,
  agentPool = createCursorSdkAgentPool(),
  resolveApiKey,
  getCatalog,
  store,
  cwd = process.cwd(),
  customTools,
  mcpServers,
} = {}) {
  return function stream(model, context = {}, options = {}) {
    return createAsyncEventStream(async (push) => {
      const signal = options?.signal;
      if (signal?.aborted) {
        throw signal.reason ?? new Error("Aborted");
      }
      const apiKey = (typeof options?.apiKey === "string" && isCursorSdkApiKey(options.apiKey))
        ? options.apiKey.trim()
        : await resolveApiKey?.();
      if (!isCursorSdkApiKey(apiKey)) {
        throw new Error(
          "Cursor SDK requires an official API key (grok_/crsr_). Sign in again with Cursor SDK login or set CURSOR_API_KEY.",
        );
      }
      const activeSdk = await loadCursorSdk({ sdk });
      const rawId = typeof model === "string" ? model.trim() : (typeof model?.id === "string" ? model.id.trim() : "");
      const catalogEntry = typeof getCatalog === "function"
        ? getCatalog().find((entry) => entry.id === rawId)
        : undefined;
      const modelSelection = cursorSdkModelSelection(model, options, catalogEntry);
      const sessionId = typeof options?.sessionId === "string" ? options.sessionId : "";
      const runCwd = typeof options?.cwd === "string" && options.cwd.trim() ? options.cwd : cwd;
      const key = poolKey({
        sessionId,
        cwd: runCwd,
        modelSelection,
        tools: toolSurfaceKey(context),
      });

      let pooled = sessionId ? agentPool.get(key) : undefined;
      const isResume = Boolean(pooled?.agent);
      if (!isResume) {
        const agent = await activeSdk.Agent.create({
          apiKey,
          model: modelSelection,
          local: {
            cwd: runCwd,
            ...(store ? { store } : {}),
            ...(customTools ? { customTools } : {}),
            ...(mcpServers ? { mcpServers } : {}),
          },
        });
        pooled = { agent, agentId: agent.id };
        if (sessionId) agentPool.set(key, pooled);
      }

      const prompt = isResume ? latestUserPrompt(context) : fullPromptWithHistory(context);
      const activeRun = await pooled.agent.send(prompt, {
        ...(signal ? { signal } : {}),
      });

      const onAbort = () => {
        activeRun.cancel?.().catch(() => {});
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });

      const partial = {
        role: "assistant",
        content: [],
        api: CURSOR_SDK_API,
        provider: CURSOR_SDK_PROVIDER_ID,
        model: modelSelection.id,
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      };
      push({ type: "start", partial });

      let collectedText = "";
      let collectedThinking = "";
      try {
        for await (const msg of activeRun.stream()) {
          if (msg?.type === "assistant" || msg?.type === "text_delta") {
            const delta = messageDeltaText(msg);
            if (delta) {
              collectedText += delta;
              push({ type: "text_delta", contentIndex: 0, delta, partial });
            }
          } else if (msg?.type === "thinking" || msg?.type === "thinking_delta") {
            const delta = messageDeltaText(msg);
            if (delta) {
              collectedThinking += delta;
              push({ type: "thinking_delta", contentIndex: 0, delta, partial });
            }
          }
        }
        const runResult = await activeRun.wait();
        if (runResult?.status === "error" || runResult?.status === "failed") {
          const errorMessage = runResult.error?.message ?? "Cursor SDK run failed";
          partial.stopReason = "error";
          partial.errorMessage = errorMessage;
          partial.usage = extractCursorSdkUsage(runResult.usage) ?? emptyUsage();
          push({ type: "error", reason: "error", error: partial });
          return partial;
        }
        if (!collectedText && typeof runResult?.result === "string" && runResult.result.length > 0) {
          collectedText = runResult.result;
          push({ type: "text_delta", contentIndex: 0, delta: collectedText, partial });
        }
        const content = [];
        if (collectedThinking) content.push({ type: "thinking", thinking: collectedThinking });
        if (collectedText) content.push({ type: "text", text: collectedText });
        partial.content = content;
        partial.usage = extractCursorSdkUsage(runResult?.usage) ?? emptyUsage();
        push({ type: "done", reason: "stop", message: partial });
        return partial;
      } finally {
        signal?.removeEventListener?.("abort", onAbort);
      }
    });
  };
}

/**
 * Pi-compatible native provider backed by official `@cursor/sdk`.
 */
export async function cursorSdkDirectProvider({
  sdk,
  engineRoot,
  env = process.env,
  listModels,
  agentPool = createCursorSdkAgentPool(),
  store,
  cwd,
  customTools,
  mcpServers,
} = {}) {
  const activeSdk = await loadCursorSdk({ sdk, engineRoot });
  let cachedModels = [];
  const stream = createCursorSdkStream({
    sdk: activeSdk,
    agentPool,
    getCatalog: () => cachedModels,
    store,
    cwd,
    customTools,
    mcpServers,
    resolveApiKey: async () => cursorSdkAuthFromCredential(null, env)?.apiKey ?? null,
  });

  return {
    id: CURSOR_SDK_PROVIDER_ID,
    name: CURSOR_SDK_DISPLAY_NAME,
    api: CURSOR_SDK_API,
    baseUrl: CURSOR_SDK_BASE_URL,
    auth: {
      apiKey: {
        label: "Cursor SDK API Key (grok_/crsr_)",
        envVar: "CURSOR_API_KEY",
        resolve: async ({ credential } = {}) => {
          const found = cursorSdkAuthFromCredential(credential, env);
          return found ? { auth: { apiKey: found.apiKey }, source: found.source } : undefined;
        },
      },
      oauth: {
        label: "Cursor SDK Browser Login",
        login: async ({ openUrl, onProgress, signal } = {}) =>
          cursorSdkLogin({ sdk: activeSdk, openUrl, onProgress, signal }),
      },
    },
    getModels: () => cachedModels,
    getAllModels: () => cachedModels,
    filterModels: (models) => presentCursorPicker(models),
    refreshModels: async ({ credential, allowNetwork = true, publish } = {}) => {
      if (!allowNetwork) return;
      const found = cursorSdkAuthFromCredential(credential, env);
      const fetchList = listModels
        ?? (activeSdk?.Cursor?.models?.list ? (opts) => activeSdk.Cursor.models.list(opts) : null);
      if (!fetchList || !found?.apiKey) return;
      const raw = await fetchList({ apiKey: found.apiKey });
      const items = Array.isArray(raw) ? raw : (raw?.models ?? []);
      cachedModels = cursorSdkModelsFromCatalog(items);
      if (typeof publish === "function" && cachedModels.length > 0) {
        await publish({ persist: { models: cachedModels }, update: () => {} });
      }
    },
    stream,
    streamSimple: stream,
  };
}
