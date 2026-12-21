import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { PRODUCT_MODEL_ORDER } from "../model-picker/product-model-catalog.mjs";
import { runtimeFactoriesFeature } from "../runtime-factories/feature.mjs";
import { feature as mediaTools } from "../media-tools/patches.mjs";
import { compactionFeature } from "./feature.mjs";

const featureDir = dirname(fileURLToPath(import.meta.url));
const sourceRoot = resolve(featureDir, "../..");
const scratch = mkdtempSync(join(tmpdir(), "rubato-summary-parity-"));
const isolatedHome = join(scratch, "home");
mkdirSync(isolatedHome);

const previousEnv = {
  HOME: process.env.HOME,
  PI_OFFLINE: process.env.PI_OFFLINE,
  RUBATO_CONTEXT_MODE: process.env.RUBATO_CONTEXT_MODE,
};
process.env.HOME = isolatedHome;
process.env.PI_OFFLINE = "1";
delete process.env.RUBATO_CONTEXT_MODE;

const staged = await stagePiRuntime({
  sourceRoot,
  outputRoot: join(scratch, "stage"),
  features: [runtimeFactoriesFeature, mediaTools, compactionFeature],
});
const runtime = resolvePiRuntime({ root: staged.root });
const sdk = await import(pathToFileURL(runtime.sdkEntry));
const { AssistantMessageEventStream } = await import(pathToFileURL(join(
  runtime.packages["@earendil-works/pi-ai"].dir,
  "dist/utils/event-stream.js",
)).href);
// 0.86.0: provider stream 입력이 Context -> TranscriptContext 로 바뀌어
// 시스템 프롬프트는 context.systemPrompt 가 아니라 messages 에서 읽는다.
const { getCurrentSystemPrompt } = await import(pathToFileURL(join(
  runtime.packages["@earendil-works/pi-ai"].dir,
  "dist/utils/transcript.js",
)).href);
const anthropicMessages = await import(pathToFileURL(join(
  runtime.packages["@earendil-works/pi-ai"].dir,
  "dist/api/anthropic-messages.js",
)).href);
const stockCompaction = await import(pathToFileURL(join(
  runtime.codingAgentDir,
  "dist/core/compaction/compaction.js",
)).href);
const compaction = await import(pathToFileURL(join(
  staged.root,
  "rubato-features/compaction/index.mjs",
)).href);

// The copy the staged pi-ai params patch actually imports.
const contextBudget = await import(pathToFileURL(join(
  runtime.packages["@earendil-works/pi-ai"].dir,
  "dist/rubato-features/compaction/context-budget.mjs",
)).href);

const { COMPACTION_BRIEFING_GUIDANCE } = compaction;
const CONTEXT_WINDOW = 200_000;
const PRODUCT_RATIO = 0.9;
// 서버 컴팩션 지원 목록은 현재 세대 id 를 담는다 — 여기서 손으로 적으면 세대가 바뀔 때마다 깨진다.
const FABLE = { provider: "anthropic", id: PRODUCT_MODEL_ORDER.anthropic[0] };

after(() => {
  restoreEnv("HOME", previousEnv.HOME);
  restoreEnv("PI_OFFLINE", previousEnv.PI_OFFLINE);
  restoreEnv("RUBATO_CONTEXT_MODE", previousEnv.RUBATO_CONTEXT_MODE);
  rmSync(scratch, { recursive: true, force: true });
});

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function withMode(t, mode) {
  if (mode === undefined) delete process.env.RUBATO_CONTEXT_MODE;
  else process.env.RUBATO_CONTEXT_MODE = mode;
  t.after(() => delete process.env.RUBATO_CONTEXT_MODE);
}

function assistant(text = "<summary>briefing</summary>") {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "parity-test",
    model: "fake-model",
    usage: {
      input: 4000,
      output: 4,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 4004,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

function complete(message) {
  const stream = new AssistantMessageEventStream();
  stream.push({ type: "start", partial: { ...message, content: [], stopReason: "pending" } });
  stream.push({ type: "done", reason: message.stopReason, message });
  return stream;
}

function pad(label) {
  return label + " " + "x".repeat(5000);
}

function model(overrides = {}) {
  return {
    provider: overrides.provider ?? "parity-test",
    id: overrides.id ?? "fake-model",
    name: overrides.name ?? "Offline parity fixture",
    api: overrides.api ?? "openai-completions",
    baseUrl: overrides.baseUrl ?? "http://127.0.0.1:9/v1",
    reasoning: false,
    input: ["text"],
    contextWindow: overrides.contextWindow ?? CONTEXT_WINDOW,
    maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ...overrides,
  };
}

function textSse(text) {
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
        usage: { input_tokens: 2, output_tokens: 0 },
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

function sseResponse(body) {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function contextText(context) {
  const parts = [];
  const messages = context?.messages ?? [];
  // 0.86.0 부터 시스템 프롬프트는 context.systemPrompt 가 아니라 messages 안에 있다.
  // 예전 줄을 그대로 두면 조용히 무동작이 되어, 프롬프트에만 있는 문자열을 찾는
  // 단언이 이유 없이 통과한다.
  if (messages.length > 0) {
    const prompt = getCurrentSystemPrompt(messages);
    if (typeof prompt === "string" && prompt !== "") parts.push(prompt);
  }
  for (const message of messages) {
    if (typeof message.content === "string") parts.push(message.content);
    else if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
      }
    }
  }
  return parts.join("\n");
}

function compactEdit(body) {
  const edits = body?.context_management?.edits;
  if (!Array.isArray(edits)) return undefined;
  return edits.find((entry) => entry && entry.type === "compact_20260112");
}

function betaList({ headers, body }) {
  const fromHeader = String(headers?.["anthropic-beta"] ?? headers?.["Anthropic-Beta"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const fromBody = Array.isArray(body?.betas) ? body.betas.map(String) : [];
  return [...new Set([...fromHeader, ...fromBody])];
}

async function drain(stream) {
  const events = [];
  for await (const event of stream) events.push(event);
  const last = events.at(-1);
  if (last?.type === "error") throw new Error(String(last.error?.errorMessage ?? last.error).slice(0, 400));
  return events;
}

async function captureAnthropicRequest(mode, overrides = {}) {
  process.env.RUBATO_CONTEXT_MODE = mode;
  const captured = { url: undefined, headers: undefined, body: undefined };
  const stream = anthropicMessages.streamSimple(
    model({
      ...FABLE,
      api: "anthropic-messages",
      baseUrl: "http://127.0.0.1:9",
      contextWindow: CONTEXT_WINDOW,
      ...overrides,
    }),
    {
      systemPrompt: "parity-system",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 }],
    },
    {
      apiKey: "sk-ant-test-offline",
      maxRetries: 0,
      env: process.env,
      fetch: async (input, init = {}) => {
        const request = typeof input === "string" || input instanceof URL ? undefined : input;
        captured.url = typeof input === "string" ? input : input?.url ?? String(input);
        captured.headers = Object.fromEntries(new Headers(request?.headers ?? init.headers ?? {}).entries());
        const raw = init.body ?? (request ? await request.clone().text() : undefined);
        captured.body = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw ?? "null").toString("utf8"));
        return sseResponse(textSse("ok"));
      },
    },
  );
  await drain(stream);
  return captured;
}

function project(name) {
  const cwd = join(scratch, name);
  const agentDir = join(scratch, name + "-agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  return { cwd, agentDir };
}

async function createFixture({ cwd, agentDir, includeOverlay = true, settings }) {
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify(settings));
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      "parity-test": {
        baseUrl: "http://127.0.0.1:9/v1",
        api: "openai-completions",
        apiKey: "offline-fixture-key",
        models: [{ id: "fake-model", input: ["text"], contextWindow: CONTEXT_WINDOW, maxTokens: 4096 }],
      },
    },
  }));
  const settingsManager = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: true });
  const services = await sdk.createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager,
    modelRuntimeSignal: AbortSignal.timeout(5_000),
    createExtensionFactories: ({ settingsManager: canonicalSettings }) => (
      includeOverlay
        ? compaction.createCompactionExtensionFactories({
          settingsManager: canonicalSettings,
          env: process.env,
        })
        : []
    ),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
    },
  });
  const result = await sdk.createAgentSessionFromServices({
    services,
    sessionManager: sdk.SessionManager.inMemory(cwd),
    model: model(),
    tools: ["read"],
  });
  const errors = [];
  await result.session.bindExtensions({
    mode: "rpc",
    uiContext: { notify() {}, setStatus() {}, setWidget() {} },
    onError(error) { errors.push(error); },
  });
  assert.deepEqual(result.extensionsResult.errors, []);
  return { ...result, services, settingsManager, errors };
}

test("stock shouldCompact uses product 0.9 and settings.thresholdRatio", () => {
  const defaultSettings = sdk.SettingsManager.inMemory({
    compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 10 },
  }).getCompactionSettings();
  const ratioSettings = sdk.SettingsManager.inMemory({
    compaction: { enabled: true, reserveTokens: 1, keepRecentTokens: 10, thresholdRatio: 0.88 },
  }).getCompactionSettings();

  assert.equal(defaultSettings.thresholdRatio, undefined);
  assert.equal(ratioSettings.thresholdRatio, 0.88);

  const window = 100_000;
  const productTrigger = Math.floor(window * PRODUCT_RATIO);
  assert.equal(stockCompaction.shouldCompact(productTrigger, window, { enabled: true }), true);
  assert.equal(stockCompaction.shouldCompact(productTrigger - 1, window, { enabled: true }), false);
  assert.equal(stockCompaction.shouldCompact(productTrigger, window, defaultSettings), true);
  assert.equal(stockCompaction.shouldCompact(productTrigger - 1, window, defaultSettings), false);

  const overrideTrigger = Math.floor(window * 0.88);
  assert.equal(stockCompaction.shouldCompact(overrideTrigger, window, { enabled: true, thresholdRatio: 0.88 }), true);
  assert.equal(stockCompaction.shouldCompact(overrideTrigger - 1, window, { enabled: true, thresholdRatio: 0.88 }), false);
  assert.equal(stockCompaction.shouldCompact(overrideTrigger, window, ratioSettings), true);
  assert.equal(stockCompaction.shouldCompact(overrideTrigger - 1, window, ratioSettings), false);
});

test("client compact prompt contains COMPACTION_BRIEFING_GUIDANCE", async (t) => {
  withMode(t, "summary");
  const dirs = project("client-prompt");
  const fixture = await createFixture({
    ...dirs,
    settings: {
      compaction: {
        enabled: true,
        reserveTokens: 1,
        keepRecentTokens: 10,
        thresholdRatio: PRODUCT_RATIO,
      },
    },
  });
  t.after(() => fixture.session.dispose());
  const prompts = [];
  fixture.session.agent.streamFunction = (_model, context) => {
    prompts.push(contextText(context));
    return complete(assistant());
  };
  await fixture.session.prompt(pad("turn-one"));
  await fixture.session.prompt(pad("turn-two"));
  await fixture.session.compact();
  const summarizer = prompts.find((text) => text.includes("conversation to summarize") || text.includes(COMPACTION_BRIEFING_GUIDANCE));
  assert.ok(summarizer, "stock compact did not issue a summarizer request");
  assert.equal(summarizer.includes(COMPACTION_BRIEFING_GUIDANCE), true);
});

for (const mode of ["summary", "history-notes"]) {
  test(`Anthropic ${mode} request carries compact-2026-01-12 and a compact_20260112 edit at the hard safety line`, async (t) => {
    t.after(() => delete process.env.RUBATO_CONTEXT_MODE);
    const captured = await captureAnthropicRequest(mode);
    assert.ok(captured.body, "mock fetch was not called");
    assert.equal(betaList(captured).includes("compact-2026-01-12"), true);
    const edit = compactEdit(captured.body);
    assert.ok(edit, "missing compact_20260112 edit: notes must not switch server compaction off");
    assert.equal(edit.instructions, COMPACTION_BRIEFING_GUIDANCE);
    assert.deepEqual(edit.trigger, {
      type: "input_tokens",
      value: contextBudget.hardSafetyLine({ contextWindow: CONTEXT_WINDOW, maxTokens: 4096 }),
    });
  });
}

test("1M Claude: the server trigger is window - output reserve - margin, not 65%", async (t) => {
  t.after(() => delete process.env.RUBATO_CONTEXT_MODE);
  const claude = { contextWindow: 1_000_000, maxTokens: 128_000 };
  const captured = await captureAnthropicRequest("history-notes", claude);
  const trigger = compactEdit(captured.body)?.trigger;
  const line = contextBudget.hardSafetyLine(claude);
  assert.deepEqual(trigger, { type: "input_tokens", value: line });
  assert.equal(line, claude.contextWindow - contextBudget.outputReserveTokens(claude) - contextBudget.safetyMarginTokens(claude));
  assert.notEqual(trigger.value, 650_000);
});

test("split-turn retries keep the request options and bound both excerpts after repeated tool calls", async () => {
  const user = { role: "user", content: "first" + "x".repeat(30_000) + "last", timestamp: 1 };
  const preparation = {
    firstKeptEntryId: "kept", messagesToSummarize: [user], turnPrefixMessages: [user], isSplitTurn: true,
    tokensBefore: 20_000, fileOps: { read: new Set(), written: new Set(), edited: new Set() },
  };
  const calls = [];
  const stream = (_model, _context, options) => {
    calls.push(options);
    return complete({ ...assistant(), stopReason: "toolUse", content: [{ type: "toolCall", name: "read" }] });
  };
  const result = await stockCompaction.compact(preparation, { maxTokens: 1000 }, "fixture", {}, undefined,
    undefined, undefined, stream, undefined, undefined, undefined, "summary-route");
  assert.equal(calls.length, 4);
  for (const options of calls) {
    assert.equal(options.apiKey, "fixture");
    assert.equal(options.sessionId, "summary-route");
    assert.equal(options.cacheRetention, "none");
  }
  assert.match(result.summary, /<conversation-excerpt>.*first.*last.*<\/conversation-excerpt>/s);
  assert.match(result.summary, /<turn-prefix-excerpt>.*first.*last.*<\/turn-prefix-excerpt>/s);
  assert.ok(result.summary.length < 7000);
});

test("indexed compaction deltas replay the summary, drop earlier thinking and charge one iteration", async () => {
  const { stream } = anthropicMessages;
  const model = {
    ...FABLE, api: "anthropic-messages",
    baseUrl: "https://api.anthropic.com", input: ["text"], contextWindow: 1_000_000, maxTokens: 32_000,
    cost: { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 },
  };
  const iterations = [{ type: "compaction", input_tokens: 3, output_tokens: 4 }];
  const events = [
    { type: "message_start", message: { id: "m1", model: model.id, usage: { input_tokens: 8, iterations } } },
    { type: "content_block_start", index: 2, content_block: { type: "thinking", thinking: "old", signature: "sig" } },
    { type: "content_block_stop", index: 2 },
    { type: "content_block_start", index: 5, content_block: { type: "compaction", content: null } },
    { type: "content_block_start", index: 8, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 5, delta: { type: "compaction_delta", content: "summary" } },
    { type: "content_block_stop", index: 5 },
    { type: "content_block_delta", index: 8, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 8 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2, iterations } },
    { type: "message_stop" },
  ];
  const sse = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  const client = { beta: { messages: { create: () => ({ asResponse: async () =>
    sseResponse(sse) }) } } };
  const user = { role: "user", content: "hello", timestamp: 1 };
  const reply = await stream(model, { messages: [user] }, { client }).result();
  assert.equal(reply.stopReason, "stop", reply.errorMessage);
  assert.equal(reply.usage.cost.total, 17);
  assert.equal(reply.usage.compaction.input, 3);
  assert.deepEqual(reply.content[1].raw, { type: "compaction", content: "summary" });
  let payload;
  await stream(model, { messages: [user, reply, user] }, { client, onPayload: (body) => { payload = body; } }).result();
  assert.deepEqual(payload.messages.find((message) => message.role === "assistant").content.map((block) => block.type), ["compaction", "text"]);
});
