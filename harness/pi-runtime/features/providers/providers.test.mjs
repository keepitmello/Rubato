import assert from "node:assert/strict";
import http from "node:http";
import http2 from "node:http2";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { CURSOR_GROK_BASE_ID, PRODUCT_MODEL_ORDER } from "../model-picker/product-model-catalog.mjs";
import { createMessageThreads, MESSAGE_THREADS_BETA } from "../../../rubato-pi/src/anthropic-message-threads.mjs";
import { providersFeature } from "./patches.mjs";

const PROVIDER_IDS = Object.freeze([
  "openai-codex",
  "xai",
  "cursor",
  "anthropic",
  "kiro",
  "opencode",
  "google-vertex",
]);
const ZERO_COST = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

const sourceRuntimeRoot = join(import.meta.dirname, "../..");
const scratchRoot = mkdtempSync(join(tmpdir(), "rubato-providers-"));
const stagedRoot = join(scratchRoot, "runtime");
const isolatedHome = join(scratchRoot, "home");
mkdirSync(isolatedHome);

after(() => rmSync(scratchRoot, { recursive: true, force: true }));

const staged = await stagePiRuntime({
  sourceRoot: sourceRuntimeRoot,
  outputRoot: stagedRoot,
  features: [providersFeature],
});
const runtime = resolvePiRuntime({ root: staged.root });
const piAiRoot = runtime.packages["@earendil-works/pi-ai"].dir;
const sdk = await import(pathToFileURL(join(runtime.codingAgentDir, "dist/index.js")).href);
const feature = await import(
  pathToFileURL(join(piAiRoot, "dist/rubato-features/providers/extension.mjs")).href
);
process.env.CURSOR_CONVERSATION_ID_STORE = join(scratchRoot, "cursor-rotation.json");
const cursorApi = await import(pathToFileURL(join(piAiRoot, "dist/api/cursor-agent.js")).href);
const cursorProto = await import(
  pathToFileURL(join(piAiRoot, "dist/api/cursor-agent/gen/agent_pb.js")).href
);
const cursorFactory = await import(pathToFileURL(join(piAiRoot, "dist/providers/cursor.js")).href);
const cursorLazy = await import(
  pathToFileURL(join(piAiRoot, "dist/rubato-features/providers/cursor-lazy.mjs")).href
);
const cursorEventStream = await import(
  pathToFileURL(join(piAiRoot, "dist/rubato-features/providers/cursor-event-stream.mjs")).href
);
const stockLazy = await import(pathToFileURL(join(piAiRoot, "dist/api/lazy.js")).href);
const stockEventStream = await import(pathToFileURL(join(piAiRoot, "dist/utils/event-stream.js")).href);
const speedStores = await import(
  pathToFileURL(join(piAiRoot, "dist/rubato-features/providers/src/speed-index-store.mjs")).href
);
const networkHealth = await import(
  pathToFileURL(join(piAiRoot, "dist/rubato-features/providers/src/network-health.mjs")).href
);
const extensionEvents = await import(pathToFileURL(join(runtime.codingAgentDir, "dist/core/extensions/runner.js")).href);

function environment(extra = {}) {
  return {
    HOME: isolatedHome,
    PI_OFFLINE: "1",
    RUBATO_SPEED_INDEX: "0",
    RUBATO_NO_KIRO_ENSURE: "1",
    RUBATO_PI_CODING_AGENT_DIR: join(scratchRoot, "never-default-agent"),
    PATH: process.env.PATH,
    ...extra,
  };
}

function model({ provider, id, api, baseUrl, input = ["text"] }) {
  return {
    provider,
    id,
    name: `${provider} fixture`,
    api,
    baseUrl,
    reasoning: true,
    input,
    contextWindow: 64_000,
    maxTokens: 4_096,
    cost: { ...ZERO_COST },
  };
}

function textSse(text, usage = { input_tokens: 2, output_tokens: 0 }) {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_local",
        type: "message",
        role: "assistant",
        model: "local",
        content: [],
        stop_reason: null,
        usage,
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  ];
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

function authData() {
  return {
    kiro: { type: "api_key", key: "kiro-test-not-real" },
    cursor: {
      type: "oauth",
      access: "cursor-test-not-real",
      refresh: "cursor-refresh-test-not-real",
      expires: Date.now() + 60 * 60 * 1000,
    },
    "google-antigravity": {
      type: "oauth",
      access: "antigravity-test-not-real",
      refresh: "antigravity-refresh-test-not-real",
      expires: Date.now() + 60 * 60 * 1000,
      env: { RUBATO_ANTIGRAVITY_PROJECT: "local-project" },
    },
  };
}

async function startSession(t, { selectedModel, env, observers = [], speedIndexStore, providerOptions = {}, enableTools = false }) {
  const root = mkdtempSync(join(scratchRoot, "session-"));
  const cwd = join(root, "cwd");
  const agentDir = join(root, "agent");
  mkdirSync(cwd);
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "auth.json"), `${JSON.stringify(authData(), null, 2)}\n`, { mode: 0o600 });

  const settingsManager = sdk.SettingsManager.inMemory();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      {
        name: "rubato-providers",
        factory: feature.createProvidersExtension({
          env: { ...env, RUBATO_PI_CODING_AGENT_DIR: agentDir },
          kiro: { ensureKiro: async () => {} },
          speedIndexStore,
          ...providerOptions,
        }),
      },
      ...observers.map((factory, index) => ({ name: `observer-${index}`, factory })),
    ],
  });
  await resourceLoader.reload();
  const result = await sdk.createAgentSession({
    cwd,
    agentDir,
    model: selectedModel,
    settingsManager,
    resourceLoader,
    sessionManager: sdk.SessionManager.inMemory(cwd),
    noTools: enableTools ? undefined : "all",
  });
  assert.deepEqual(result.extensionsResult.errors, []);
  const extensionErrors = [];
  await result.session.bindExtensions({ onError: (error) => extensionErrors.push(error) });
  assert.deepEqual(extensionErrors, []);
  t.after(() => result.session.dispose());
  return result.session;
}

function assistantText(session) {
  const message = session.agent.state.messages.at(-1);
  assert.equal(message?.role, "assistant");
  assert.equal(message.stopReason, "stop");
  return message.content.filter((item) => item.type === "text").map((item) => item.text).join("");
}

function connectFrame(bytes) {
  const frame = Buffer.alloc(5 + bytes.length);
  frame.writeUInt32BE(bytes.length, 1);
  Buffer.from(bytes).copy(frame, 5);
  return frame;
}

function cursorInteraction(caseName, value) {
  return toBinary(
    cursorProto.AgentServerMessageSchema,
    create(cursorProto.AgentServerMessageSchema, {
      message: {
        case: "interactionUpdate",
        value: create(cursorProto.InteractionUpdateSchema, {
          message: { case: caseName, value },
        }),
      },
    }),
  );
}

async function drain(stream) {
  const events = [];
  for await (const event of stream) events.push(event);
  return { events, result: await stream.result() };
}

test("the installed runtime can load the default Cursor SDK without a session", async () => {
  const route = await import(pathToFileURL(join(piAiRoot, "dist/rubato-features/providers/src/cursor-sdk-route.mjs")).href);
  const cursorSdk = await route.loadCursorSdk({ engineRoot: staged.root });
  assert.equal(typeof cursorSdk.Agent.create, "function");
});

test("feature stages one stock-bound closure and its default factory builds the admitted nine", async () => {
  assert.equal(providersFeature.id, "providers");
  assert.ok(providersFeature.files.every((entry) =>
    entry.packageName === "@earendil-works/pi-ai"
    || (entry.packageName === "@earendil-works/pi-coding-agent"
      && [
        "dist/rubato-features/providers/auth-pool/runtime-pool.mjs",
        "dist/rubato-features/providers/provider-switch.mjs",
        "dist/rubato-features/providers/product-model-catalog.mjs",
        "dist/rubato-features/providers/model-label.mjs",
      ].includes(entry.path))
  ));
  assert.ok(providersFeature.files.every((entry) => !entry.sourcePath.includes("/rubato/node_modules/")));
  assert.match(readFileSync(join(piAiRoot, "dist/rubato-features/providers/THIRD_PARTY_NOTICES.md"), "utf8"), /MIT License/);

  const providers = await feature.createRubatoProviders({
    env: environment(),
    kiro: { ensureKiro: async () => {} },
  });
  assert.deepEqual(providers.map((provider) => provider.id), PROVIDER_IDS);
  assert.ok(providers.every((provider) => typeof provider.streamSimple === "function"));
  assert.equal(providers[2].getModels().length, 0, "Cursor remains account-discovered, not a fake static catalog");
  assert.equal(staged.receipt.addedFiles.length, providersFeature.files.length);
});

test("stock Gemini 4 uses thinking levels and treats MALFORMED_RESPONSE as an error", async () => {
  const googleShared = await import(pathToFileURL(join(piAiRoot, "dist/api/google-shared.js")).href);
  assert.equal(googleShared.usesGoogleThinkingLevel({ id: "gemini-4-argon" }), true);
  assert.equal(googleShared.mapStopReason("MALFORMED_RESPONSE"), "error");
  assert.equal(googleShared.mapStopReason("STOP"), "stop");
});

test("Cursor adapter restores grouped catalogs and forwards local-work state through lazy setup", async () => {
  const provider = cursorFactory.cursorProvider();
  const legacyModel = (id) => model({
    provider: "cursor",
    id,
    api: "cursor-agent",
    baseUrl: "https://api2.cursor.sh",
  });
  await provider.refreshModels({
    stored: {
      checkedAt: 1,
      models: [legacyModel(`${CURSOR_GROK_BASE_ID}-low`), legacyModel(`${CURSOR_GROK_BASE_ID}-high`)],
    },
    allowNetwork: false,
    signal: new AbortController().signal,
    publish: async (publication) => {
      publication.update?.();
      return true;
    },
  });
  assert.deepEqual(provider.getModels().map((entry) => entry.id), [CURSOR_GROK_BASE_ID]);

  const inner = new cursorEventStream.AssistantMessageEventStream();
  let finishWork;
  const pending = new Promise((resolve) => { finishWork = resolve; });
  const localWork = inner.trackLocalWork(pending);
  const selectedModel = model({ provider: "cursor", id: "lazy", api: "cursor-agent", baseUrl: "http://127.0.0.1:9" });
  const outer = cursorLazy.lazyStream(selectedModel, async () => inner);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(outer.hasPendingLocalWork(), true);
  finishWork();
  await localWork;
  const message = {
    role: "assistant",
    content: [{ type: "text", text: "done" }],
    api: selectedModel.api,
    provider: selectedModel.provider,
    model: selectedModel.id,
    usage: { ...ZERO_COST, totalTokens: 0, cost: { ...ZERO_COST, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
  inner.push({ type: "done", reason: "stop", message });
  const settled = await drain(outer);
  assert.equal(settled.result.stopReason, "stop");
  assert.equal(outer.hasPendingLocalWork(), false);
});

test("stock lazy streams expose inner local-work", async () => {
  const inner = new stockEventStream.AssistantMessageEventStream();
  let finishWork;
  const pending = new Promise((resolve) => { finishWork = resolve; });
  const localWork = inner.trackLocalWork(pending);
  const outer = stockLazy.lazyStream(model({ provider: "openai-codex", id: "lazy", api: "openai-responses" }), async () => inner);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(outer.hasPendingLocalWork(), true);
  finishWork();
  await localWork;
  const message = {
    role: "assistant",
    content: [{ type: "text", text: "done" }],
    api: "openai-responses",
    provider: "openai-codex",
    model: "lazy",
    usage: { ...ZERO_COST, totalTokens: 0, cost: { ...ZERO_COST, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
  inner.push({ type: "done", reason: "stop", message });
  const settled = await drain(outer);
  assert.equal(settled.result.stopReason, "stop");
  assert.equal(outer.hasPendingLocalWork(), false);
});

const openAICompletionsLazy = await import(pathToFileURL(join(piAiRoot, "dist/api/openai-completions.lazy.js")).href);
const anthropicMessagesLazy = await import(pathToFileURL(join(piAiRoot, "dist/api/anthropic-messages.lazy.js")).href);
const anthropicMessages = await import(pathToFileURL(join(piAiRoot, "dist/api/anthropic-messages.js")).href);

async function withFetchCount(run) {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("network forbidden in this test"); };
  try {
    return { value: await run(), calls: () => calls };
  } finally {
    globalThis.fetch = original;
  }
}

test("b.ai key refuses a non-DeepSeek model before any request, whichever API or provider carries it", async () => {
  const cases = [
    // b-ai 목록에 claude 가 끼어든 경우 (models.json 수정)
    { api: openAICompletionsLazy.openAICompletionsApi(), model: model({ provider: "b-ai", id: "claude-opus-5-5", api: "openai-completions", baseUrl: "https://api.b.ai/v1" }) },
    // anthropic 의 주소가 b.ai 로 바뀐 경우
    { api: anthropicMessagesLazy.anthropicMessagesApi(), model: model({ provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages", baseUrl: "https://api.b.ai" }) },
  ];
  for (const { api, model: target } of cases) {
    for (const method of ["stream", "streamSimple"]) {
      const { value: settled, calls } = await withFetchCount(() =>
        drain(api[method](target, { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "sk-test" })),
      );
      assert.equal(settled.result.stopReason, "error", `${target.provider}/${target.id} ${method}`);
      assert.match(settled.result.errorMessage, /DeepSeek-only/);
      assert.equal(calls(), 0);
    }
  }
});

test("b.ai guard lets DeepSeek through and leaves other hosts alone", async () => {
  let loads = 0;
  const inner = () => {
    const stream = new stockEventStream.AssistantMessageEventStream();
    stream.end({ role: "assistant", content: [], stopReason: "stop", usage: { ...ZERO_COST, totalTokens: 0, cost: { ...ZERO_COST, total: 0 } }, timestamp: 0 });
    return stream;
  };
  const api = stockLazy.lazyApi(async () => { loads++; return { stream: inner, streamSimple: inner }; });
  const allowed = [
    model({ provider: "b-ai", id: "deepseek-v4.1-flash", api: "openai-completions", baseUrl: "https://api.b.ai/v1" }),
    model({ provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages", baseUrl: "https://api.anthropic.com" }),
  ];
  for (const target of allowed) {
    const settled = await drain(api.streamSimple(target, { messages: [] }, {}));
    assert.equal(settled.result.stopReason, "stop", `${target.provider}/${target.id}`);
  }
  assert.equal(loads, allowed.length);
});

test("actual stock SDK registers only Rubato providers and completes a Kiro Anthropic request", async (t) => {
  const captured = {};
  const server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    captured.url = request.url;
    captured.apiKey = request.headers["x-api-key"];
    captured.body = JSON.parse(raw);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(textSse("kiro-ok"));
  });
  const baseUrl = await listen(server);
  t.after(() => closeServer(server));
  const selectedModel = model({
    provider: "kiro",
    id: "claude-opus-5",
    api: "anthropic-messages",
    baseUrl,
    input: ["text", "image"],
  });
  const session = await startSession(t, {
    selectedModel,
    env: environment({ KIRO_BASE_URL: baseUrl, KIRO_API_KEY: "kiro-test-not-real" }),
  });

  assert.deepEqual(session.modelRuntime.getRegisteredProviderIds(), PROVIDER_IDS);
  assert.deepEqual(
    session.modelRuntime.getProviders().map((provider) => provider.id).sort(),
    [...PROVIDER_IDS].sort(),
  );
  assert.equal(session.modelRuntime.getProviders().some((provider) => provider.id === "openai"), false);
  await session.prompt("hello Kiro");
  assert.equal(assistantText(session), "kiro-ok");
  assert.equal(captured.url, "/v1/messages?beta=true");
  assert.equal(captured.apiKey, "kiro-test-not-real");
  assert.equal(captured.body.model, "claude-opus-5");
});

test("actual stock SDK carries the shared Speed and final requested tier through message_end JSON", async (t) => {
  let sent;
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    sent = JSON.parse(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(textSse("speed-ok", {
      input_tokens: 20_000, cache_read_input_tokens: 60_000, output_tokens: 0,
    }));
  });
  const baseUrl = await listen(server);
  t.after(() => closeServer(server));
  const store = speedStores.createSpeedIndexStore({
    agentDir: join(scratchRoot, "speed-fixture"),
    probesEnabled: false,
  });
  t.after(() => store.stop());
  const session = await startSession(t, {
    selectedModel: model({ provider: "kiro", id: "claude-opus-5", api: "anthropic-messages", baseUrl }),
    env: environment({ KIRO_BASE_URL: baseUrl, KIRO_API_KEY: "kiro-test-not-real" }),
    speedIndexStore: store,
    enableTools: true,
    observers: [(pi) => pi.on("before_provider_request", (event) => ({ ...event.payload, speed: "fast" }))],
  });
  const messages = [];
  session.subscribe((event) => {
    if (event.type === "message_end" && event.message?.role === "assistant") {
      messages.push(JSON.parse(JSON.stringify(event)).message);
    }
  });
  await session.prompt("hello Speed");
  assert.equal(assistantText(session), "speed-ok");
  assert.equal(sent.speed, "fast");
  const samples = readFileSync(store.ownPath, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].tierRequestSource, "payload");
  assert.equal(samples[0].requestedServiceTier, "fast");
  assert.equal(samples[0].servedServiceTier, "unknown");
  assert.equal(messages.length, 1);
  const expected = store.getCachedScore(samples[0]);
  assert.equal(expected.status, "ready", JSON.stringify({ expected, sample: samples[0] }));
  assert.deepEqual(messages[0].rubatoSpeedIndex, {
    version: 1, metricVersion: 1, status: "ready", score: expected.score,
  });
  assert.deepEqual(session.agent.state.messages.at(-1).rubatoSpeedIndex, messages[0].rubatoSpeedIndex);
});

test("a session-owned Speed store stops probing when its session shuts down", async (t) => {
  let connects = 0;
  let owned;
  const session = await startSession(t, {
    selectedModel: model({ provider: "kiro", id: "claude-opus-5", api: "anthropic-messages", baseUrl: "http://127.0.0.1:9" }),
    env: environment(),
    providerOptions: {
      createSessionSpeedStore: (agentDir) => owned = speedStores.createSpeedIndexStore({
        agentDir,
        probesEnabled: true,
        networkHealth: networkHealth.createNetworkHealth({
          intervalMs: 5,
          connect: async () => { connects += 1; return { ok: true, rttMs: 1 }; },
        }),
      }),
    },
  });
  assert.ok(owned, "the extension built its own store");
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const warm = networkHealth.PROBE_CLASSIFY_AFTER * owned.networkHealth.origins.length;
  for (let waited = 0; connects <= warm && waited < 2_000; waited += 10) await sleep(10);
  assert.ok(connects > warm, `interval probes ran before shutdown (${connects})`);
  await extensionEvents.emitSessionShutdownEvent(session.extensionRunner, { type: "session_shutdown", reason: "unload" });
  const atShutdown = connects;
  await sleep(60);
  assert.equal(connects, atShutdown);
});

test("actual stock SDK completes Cursor HTTP/2 Connect and exposes the request hook", async (t) => {
  const captured = {};
  const server = http2.createServer();
  server.on("stream", (stream, headers) => {
    let input = Buffer.alloc(0);
    let replied = false;
    stream.on("data", (chunk) => {
      input = Buffer.concat([input, chunk]);
      if (replied || input.length < 5) return;
      const length = input.readUInt32BE(1);
      if (input.length < 5 + length) return;
      replied = true;
      captured.headers = headers;
      captured.request = fromBinary(cursorProto.AgentClientMessageSchema, input.subarray(5, 5 + length));
      stream.respond({ ":status": 200, "content-type": "application/connect+proto" });
      stream.write(connectFrame(cursorInteraction(
        "textDelta",
        create(cursorProto.TextDeltaUpdateSchema, { text: "cursor-ok" }),
      )));
      stream.write(connectFrame(cursorInteraction(
        "turnEnded",
        create(cursorProto.TurnEndedUpdateSchema, { inputTokens: 2n, outputTokens: 1n }),
      )));
    });
  });
  const baseUrl = await listen(server);
  t.after(() => closeServer(server));
  const payloads = [];
  const observer = (pi) => pi.on("before_provider_request", (event) => {
    payloads.push(event.payload);
    return event.payload;
  });
  const selectedModel = model({ provider: "cursor", id: "cursor-local", api: "cursor-agent", baseUrl });
  const session = await startSession(t, {
    selectedModel,
    env: { ...environment(), RUBATO_CURSOR_BACKEND: "connect" },
    observers: [observer],
  });

  await session.prompt("hello Cursor");
  assert.equal(assistantText(session), "cursor-ok");
  assert.equal(captured.headers[":path"], "/agent.v1.AgentService/Run");
  assert.equal(captured.headers.authorization, "Bearer cursor-test-not-real");
  assert.equal(captured.request.message.case, "runRequest");
  assert.equal(payloads.length, 1);
});

test("Kiro aborts with one terminal; Cursor abort and clean EOF do the same", async (t) => {
  const providers = await feature.createRubatoProviders({
    env: environment(),
    kiro: { ensureKiro: async () => {} },
  });
  const byId = new Map(providers.map((provider) => [provider.id, provider]));

  for (const [id, selectedModel, extraOptions] of [
    [
      "kiro",
      model({ provider: "kiro", id: "claude-opus-5", api: "anthropic-messages", baseUrl: "http://127.0.0.1:9" }),
      {},
    ],
  ]) {
    const controller = new AbortController();
    const fetch = async (_input, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      queueMicrotask(() => controller.abort(new DOMException("Aborted", "AbortError")));
    });
    const stream = byId.get(id).streamSimple(
      selectedModel,
      { messages: [{ role: "user", content: "abort", timestamp: Date.now() }] },
      {
        apiKey: `${id}-test-not-real`,
        fetch,
        signal: controller.signal,
        maxRetries: 0,
        ...extraOptions,
      },
    );
    const settled = await drain(stream);
    assert.equal(settled.result.stopReason, "aborted", `${id} result`);
    assert.equal(
      settled.events.filter((event) => event.type === "done" || event.type === "error").length,
      1,
      `${id} terminal count`,
    );
  }

  async function cursorTerminal(mode) {
    const server = http2.createServer();
    let controller;
    server.on("stream", (stream) => {
      stream.once("data", () => {
        stream.respond({ ":status": 200, "content-type": "application/connect+proto" });
        if (mode === "abort") controller.abort(new DOMException("Aborted", "AbortError"));
        else stream.end();
      });
    });
    const baseUrl = await listen(server);
    t.after(() => closeServer(server));
    controller = new AbortController();
    const stream = cursorApi.streamSimple(
      model({ provider: "cursor", id: `cursor-${mode}`, api: "cursor-agent", baseUrl }),
      { messages: [{ role: "user", content: mode, timestamp: Date.now() }] },
      {
        apiKey: "cursor-test-not-real",
        sessionId: `cursor-${mode}`,
        signal: controller.signal,
        streamStallMaxRetries: 0,
      },
    );
    const settled = await drain(stream);
    assert.equal(
      settled.events.filter((event) => event.type === "done" || event.type === "error").length,
      1,
      `cursor ${mode} terminal count`,
    );
    return settled.result;
  }

  assert.equal((await cursorTerminal("abort")).stopReason, "aborted");
  const eof = await cursorTerminal("eof");
  assert.equal(eof.stopReason, "error");
  assert.match(eof.errorMessage, /before turnEnded/);
});

function cursorUpdateHarness() {
  const events = [];
  let currentTextBlock = null;
  let currentThinkingBlock = null;
  return {
    events,
    stream: { push: (event) => events.push(event) },
    state: {
      get currentTextBlock() {
        return currentTextBlock;
      },
      get currentThinkingBlock() {
        return currentThinkingBlock;
      },
      setTextBlock: (block) => {
        currentTextBlock = block;
      },
      setThinkingBlock: (block) => {
        currentThinkingBlock = block;
      },
      openToolCalls: new Map(),
      resolvedMcpToolCallIds: new Set(),
    },
    output: {
      role: "assistant",
      content: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
    },
    usageState: { sawTokenDelta: false, sawTurnEndedUsage: false },
  };
}

function applyCursorUpdate(session, updateCase, value = {}) {
  cursorApi.processInteractionUpdate(
    { message: { case: updateCase, value } },
    session.output,
    session.stream,
    session.state,
    session.usageState,
  );
}

test("Cursor textDelta closes thinking so the answer does not keep the thinking run open", () => {
  const session = cursorUpdateHarness();
  applyCursorUpdate(session, "thinkingDelta", { text: "plan first" });
  applyCursorUpdate(session, "textDelta", { text: "here is the answer" });

  assert.deepEqual(session.events.map((event) => event.type), [
    "thinking_start",
    "thinking_delta",
    "thinking_end",
    "text_start",
    "text_delta",
  ]);
  const thinking = session.output.content.find((block) => block.type === "thinking");
  assert.equal(thinking.thinking, "plan first");
  assert.equal(typeof thinking.startedAt, "number");
  assert.equal(typeof thinking.endedAt, "number");
  assert.ok(thinking.endedAt >= thinking.startedAt);
  assert.equal(session.state.currentThinkingBlock, null);
});

test("Cursor thinkingCompleted applies thinkingDurationMs", () => {
  const session = cursorUpdateHarness();
  applyCursorUpdate(session, "thinkingDelta", { text: "reason" });
  applyCursorUpdate(session, "thinkingCompleted", { thinkingDurationMs: 1500 });

  const thinking = session.output.content[0];
  assert.equal(thinking.endedAt - thinking.startedAt, 1500);
  assert.equal(session.events.at(-1).type, "thinking_end");
});

test("Cursor interaction queries get an immediate client response so the turn is not held", () => {
  const writes = [];
  cursorApi.handleInteractionQuery(
    create(cursorProto.InteractionQuerySchema, {
      id: 7,
      query: { case: "webSearchRequestQuery", value: create(cursorProto.WebSearchRequestQuerySchema, {}) },
    }),
    { write: (frame) => writes.push(frame) },
  );
  assert.equal(writes.length, 1);
  const length = writes[0].readUInt32BE(1);
  const reply = fromBinary(cursorProto.AgentClientMessageSchema, writes[0].subarray(5, 5 + length));
  assert.equal(reply.message.case, "interactionResponse");
  assert.equal(reply.message.value.id, 7);
  assert.equal(reply.message.value.result.case, "webSearchRequestResponse");
  assert.equal(reply.message.value.result.value.result.case, "rejected");
});

test("Cursor exec abort control trips the in-flight exec controller", () => {
  const controller = new AbortController();
  const state = { execAborts: new Map([[9, controller]]) };
  cursorApi.handleExecServerControlMessage(
    create(cursorProto.ExecServerControlMessageSchema, {
      message: { case: "abort", value: create(cursorProto.ExecServerAbortSchema, { id: 9 }) },
    }),
    state,
  );
  assert.equal(controller.signal.aborted, true);
});

test("Cursor step, shell, and user-append updates are ingested without throwing", () => {
  const session = cursorUpdateHarness();
  applyCursorUpdate(session, "stepStarted", { stepId: 3 });
  applyCursorUpdate(session, "stepCompleted", { stepId: 3, stepDurationMs: 12 });
  applyCursorUpdate(session, "shellOutputDelta", {});
  applyCursorUpdate(session, "userMessageAppended", {
    userMessage: { text: "hi", messageId: "u1", isSimulatedMsg: false },
  });
  applyCursorUpdate(session, "userMessageAppended", {
    userMessage: { text: "sim", messageId: "u2", isSimulatedMsg: true },
  });
  assert.equal(session.usageState.lastStepId, 3);
  assert.equal(session.usageState.lastStepStatus, "completed");
  assert.equal(session.usageState.lastStepDurationMs, 12);
  assert.equal(session.usageState.lastAppendedUserMessageId, "u1");
});

test("Cursor summary frames are kept as cursor-summary, not Anthropic compaction", () => {
  const session = cursorUpdateHarness();
  applyCursorUpdate(session, "thinkingDelta", { text: "still thinking" });
  applyCursorUpdate(session, "summaryStarted", {});
  applyCursorUpdate(session, "summary", { summary: "earlier turns " });
  applyCursorUpdate(session, "summary", { summary: "were folded" });
  applyCursorUpdate(session, "summaryCompleted", {});

  assert.equal(session.usageState.cursorSummary, "earlier turns were folded");
  const block = session.output.content.find((item) => item.type === "providerNative");
  assert.equal(block.subtype, "cursor-summary");
  assert.deepEqual(block.raw, { type: "cursor-summary", content: "earlier turns were folded" });
  assert.notEqual(block.subtype, "compaction");
  assert.equal(session.state.currentThinkingBlock, null);
  assert.ok(session.events.some((event) => event.type === "thinking_end"));
});

test("a burst of provider registrations ends in one refresh, not one each", async (t) => {
  // 회귀: 확장이 프로바이더를 등록·해제할 때마다 전체 refresh 가 따로 떠서, 대화 하나를 여는 데
  // 51번이 겹쳐 돌았다(모델 목록 복제·프로바이더마다 인증 확인·Keychain 100번).
  const session = await startSession(t, {
    selectedModel: model({ provider: "kiro", id: "claude-opus-5", api: "anthropic-messages", baseUrl: "http://127.0.0.1:9" }),
    env: environment({ KIRO_API_KEY: "kiro-test-not-real" }),
  });
  const runtime = session.modelRuntime;
  await new Promise((resolve) => setTimeout(resolve, 100));
  let refreshes = 0;
  const original = runtime.refresh.bind(runtime);
  runtime.refresh = (options) => { refreshes += 1; return original(options); };
  const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve)); await runtime.registrationRefreshRun; };
  const removable = runtime.getRegisteredProviderIds().filter((id) => id !== "kiro");
  assert.ok(removable.length >= 3);
  for (const id of removable.slice(0, -1)) runtime.unregisterProvider(id);
  assert.equal(runtime.getRegisteredProviderIds().includes(removable[0]), false, "the snapshot changes at once");
  await settle();
  assert.equal(refreshes, 1);
  runtime.unregisterProvider(removable.at(-1));
  await settle();
  assert.equal(refreshes, 2, "a change after the refresh ran gets its own");
});

const laneAuth = () => ({
  ...authData(),
  anthropic: {
    type: "api_key",
    key: "anthropic-default-test-not-real",
    accounts: ["default", "sub", "sub2"].map((name) => ({ name, key: `anthropic-${name}-test-not-real` })),
  },
});

function answeredBy(modelId) {
  return {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: modelId,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...ZERO_COST, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

// Opens a conversation from its transcript the way the engine does (services first, so extension
// providers are registered before the session picks its model).
async function openTranscript(t, sessionManager) {
  const root = mkdtempSync(join(scratchRoot, "resume-"));
  const cwd = join(root, "cwd");
  const agentDir = join(root, "agent");
  mkdirSync(cwd);
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "auth.json"), `${JSON.stringify(laneAuth(), null, 2)}\n`, { mode: 0o600 });
  const services = await sdk.createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager: sdk.SettingsManager.inMemory(),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [{
        name: "rubato-providers",
        factory: feature.createProvidersExtension({
          env: { ...environment(), RUBATO_PI_CODING_AGENT_DIR: agentDir },
          kiro: { ensureKiro: async () => {} },
        }),
      }],
    },
  });
  const result = await sdk.createAgentSessionFromServices({ services, sessionManager, noTools: "all" });
  t.after(() => result.session.dispose());
  return result.session;
}

function transcript(entries) {
  const sessionManager = sdk.SessionManager.inMemory(process.cwd());
  for (const entry of entries) {
    if (typeof entry === "string") sessionManager.appendModelChange("anthropic", entry);
    else sessionManager.appendMessage(entry);
  }
  return sessionManager;
}

async function resumedModel(t, entries) {
  return (await openTranscript(t, transcript(entries))).model?.id;
}

async function anthropicRows(t) {
  const models = (await openTranscript(t, transcript([]))).modelRuntime.getModels("anthropic");
  const ids = new Set(models.map((item) => item.id));
  const lane = models.find((item) => item.id.endsWith("-sub2") && ids.has(item.id.slice(0, -"-sub2".length)));
  assert.ok(lane, "the third Anthropic account adds -sub2 rows");
  const base = models.find((item) => item.id === lane.id.slice(0, -"-sub2".length));
  const sub = models.find((item) => item.id === `${base.id}-sub`);
  assert.ok(sub, "the second Anthropic account adds -sub rows");
  const other = models.find((item) => !/-sub2?$/.test(item.id) && item.id !== base.id);
  assert.ok(other, "another Anthropic model to answer through");
  return { lane, sub, base, other };
}

const asked = () => ({ role: "user", content: [{ type: "text", text: "hi" }], timestamp: Date.now() });

test("Sonnet transcripts reopen on the original model and account even after picker retirement", async (t) => {
  const current = PRODUCT_MODEL_ORDER.anthropic.find((id) => id.startsWith("claude-sonnet-"));
  for (const base of [current, "claude-sonnet-5-5"]) {
    for (const suffix of ["", "-sub", "-sub2"]) {
      const selected = base + suffix;
      assert.equal(await resumedModel(t, [selected, asked(), answeredBy(base)]), selected);
    }
  }
});

// An account row (`…-sub2`) sends its base id, so its answers name the base model. Reopening the
// conversation from its transcript (an engine wake, not the app's next turn) must keep the account.
test("a resumed conversation keeps the account row its answers came through", async (t) => {
  const { lane, base, other } = await anthropicRows(t);
  assert.equal(await resumedModel(t, [lane.id, asked(), answeredBy(base.id)]), lane.id);
  // Only the base model's answers keep the row; any other model that answered still wins.
  assert.equal(await resumedModel(t, [lane.id, asked(), answeredBy(other.id)]), other.id);
  assert.equal(await resumedModel(t, [base.id, asked(), answeredBy(base.id)]), base.id);
  assert.equal(await resumedModel(t, [lane.id, asked(), answeredBy(base.id), base.id, asked(), answeredBy(base.id)]), base.id);
});

// A tree move changes the branch but not the active model. Before the next prompt the session records
// the active selection when the branch implies another; answers cannot show a row, so rows count.
test("a prompt after a tree move records the active account row, or the move off one", async (t) => {
  const { lane, sub, base } = await anthropicRows(t);
  const promptOn = async (entries, active, { fromRoot = false } = {}) => {
    const sessionManager = transcript(entries);
    const session = await openTranscript(t, sessionManager);
    if (fromRoot) {
      // Opening records an initial selection; a move to the root leaves a branch with none.
      sessionManager.resetLeaf();
      assert.equal(sessionManager.getBranch().length, 0);
    }
    session.agent.state.model = active; // what navigateTree leaves: the branch says otherwise
    session._recordSelection(); // runs before every prompt (_runAgentPrompt)
    sessionManager.appendMessage(asked());
    sessionManager.appendMessage(answeredBy(base.id));
    return (await openTranscript(t, sessionManager)).model?.id;
  };
  assert.equal(await promptOn([sub.id, asked(), answeredBy(base.id)], base), base.id);
  assert.equal(await promptOn([sub.id, asked(), answeredBy(base.id)], lane), lane.id);
  assert.equal(await promptOn([asked(), answeredBy(base.id)], lane), lane.id);
  assert.equal(await promptOn([], lane, { fromRoot: true }), lane.id);
  assert.equal(await promptOn([lane.id, asked(), answeredBy(base.id)], lane), lane.id);
});

// A silent reply converts to no Anthropic blocks. A system update held for the next assistant
// must not be released in front of the following user message: Anthropic rejects the whole
// request with "role 'system' must precede an 'assistant' message or end the array".
test("a system update before a silent reply waits for the next real assistant on the Anthropic wire", async () => {
  const claude = {
    ...model({ provider: "anthropic", id: "claude-sonnet-5-5", api: "anthropic-messages", baseUrl: "https://api.anthropic.com" }),
    compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolChanges: true, supportsMidConvoEffort: true },
  };
  const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} } });
  const user = (text) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
  const answer = (content) => ({
    role: "assistant", content, api: claude.api, provider: claude.provider, model: claude.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...ZERO_COST, total: 0 } },
    stopReason: "stop", timestamp: 1,
  });
  const messages = [
    { role: "system", content: "base", toolsAdded: [tool("read")], timestamp: 1 },
    user("wake 1"),
    { role: "system", content: "", toolsAdded: [tool("companion_settings")], toolsRemoved: [tool("schedule")], timestamp: 1 },
    answer([{ type: "text", text: "" }]),
    user("wake 2"),
    answer([{ type: "text", text: "hello" }]),
    user("wake 3"),
  ];
  const client = {
    beta: { messages: { create: () => ({ asResponse: async () => new Response(textSse("ok"), { headers: { "content-type": "text/event-stream" } }) }) } },
  };
  let payload;
  const result = await anthropicMessages.stream(claude, { systemPrompt: "base", messages, tools: [tool("read"), tool("companion_settings")] }, {
    apiKey: "sk-ant-api-test-not-real",
    client,
    onPayload: (next) => { payload = next; return next; },
  }).result();
  assert.equal(result.stopReason, "stop");

  const wire = payload.messages.filter((message) => !(message.role === "system" && message.content.length === 0 && message.output_config));
  assert.deepEqual(wire.map((message) => message.role), ["user", "user", "system", "assistant", "user"]);
  assert.deepEqual(wire[2].content.map((block) => block.type), ["tool_removal", "tool_addition"]);
});

test("only Rubato creates Anthropic threads, never for cache warming or when switched off", async () => {
  const claude = {
    ...model({ provider: "anthropic", api: "anthropic-messages", id: "local", baseUrl: "https://api.anthropic.com" }),
    compat: { supportsMessageThreads: true },
  };
  const messages = [{ role: "user", content: "hello", timestamp: 1 }];
  for (const [mode, maxTokens, threaded] of [["off", 64, false], ["on", 1, false], ["on", 64, true]]) {
    const requests = [];
    const threads = createMessageThreads({ env: { RUBATO_MESSAGE_THREADS: mode } });
    const wrapped = threads.wrapFetch(async (_input, init) => {
      requests.push({ body: JSON.parse(init.body), betas: new Headers(init.headers).get("anthropic-beta")?.split(",") ?? [] });
      return new Response(textSse("ok"), { headers: { "content-type": "text/event-stream" } });
    });
    const before = [];
    const result = await anthropicMessages.stream(claude, { messages }, {
      apiKey: "sk-ant-api-test-not-real", sessionId: "thread-owner", maxTokens, maxRetries: 0,
      fetch: (url, init) => {
        before.push(JSON.parse(init.body));
        return wrapped(url, init);
      },
    }).result();
    assert.equal(result.stopReason, "stop", result.errorMessage);
    assert.equal(before.length, 1);
    assert.equal(before[0].thread, undefined);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].body.thread, threaded ? { type: "create" } : undefined);
    assert.equal(requests[0].betas.filter((beta) => beta.trim() === MESSAGE_THREADS_BETA).length, Number(threaded));
  }
});
