import assert from "node:assert/strict";
import test from "node:test";
import {
  CURSOR_SDK_API,
  CURSOR_SDK_DISPLAY_NAME,
  CURSOR_SDK_PROVIDER_ID,
  createCursorSdkAgentPool,
  cursorSdkAuthFromCredential,
  cursorSdkDirectProvider,
  cursorSdkLogin,
  cursorSdkModelSelection,
  cursorSdkModelsFromCatalog,
  extractCursorSdkUsage,
  isCursorSdkApiKey,
} from "../../src/cursor-sdk-route.mjs";
import { CURSOR_PICKER_IDS } from "../../src/cursor-picker.mjs";

function fakeSdk({
  chunks = [],
  runResult = { status: "completed", result: "" },
  loginCredentials = {
    apiKey: "grok_test_key_123",
    backendUrl: "https://api2.cursor.sh",
    apiKeyExpiresAtMs: 1_900_000_000_000,
    email: "user@example.com",
  },
  listModels = [],
} = {}) {
  const calls = { create: [], send: [], cancel: 0, login: [] };
  let seq = 0;
  return {
    calls,
    Cursor: {
      auth: {
        login: async (opts) => {
          calls.login.push(opts);
          await opts.store.save(loginCredentials);
          opts.onLoginUrl?.("https://cursor.com/loginDeepControl?sdk=1");
          return loginCredentials;
        },
      },
      models: {
        list: async () => listModels,
      },
    },
    Agent: {
      create: async (opts) => {
        seq += 1;
        calls.create.push(opts);
        return {
          id: `agent-${seq}`,
          send: async (prompt, sendOpts) => {
            calls.send.push({ agentId: `agent-${seq}`, prompt, sendOpts });
            return {
              id: `run-${seq}`,
              agentId: `agent-${seq}`,
              stream: async function* () {
                for (const chunk of chunks) yield chunk;
              },
              wait: async () => runResult,
              cancel: async () => {
                calls.cancel += 1;
              },
            };
          },
        };
      },
    },
  };
}

test("isCursorSdkApiKey accepts grok_ and crsr_ keys only", () => {
  assert.equal(isCursorSdkApiKey("grok_abc123"), true);
  assert.equal(isCursorSdkApiKey("crsr_xyz789"), true);
  assert.equal(isCursorSdkApiKey("eyJhbGciOiJIUzI1NiJ9.private"), false);
  assert.equal(isCursorSdkApiKey(""), false);
  assert.equal(isCursorSdkApiKey(null), false);
});

test("cursorSdkAuthFromCredential resolves CURSOR_API_KEY or SDK key and rejects legacy OAuth token", () => {
  assert.deepEqual(
    cursorSdkAuthFromCredential({ access: "eyJ.old" }, { CURSOR_API_KEY: "grok_env" }),
    { apiKey: "grok_env", source: "env:CURSOR_API_KEY" },
  );
  assert.deepEqual(
    cursorSdkAuthFromCredential({ key: "crsr_stored" }, {}),
    { apiKey: "crsr_stored", source: "credential.key" },
  );
  assert.equal(cursorSdkAuthFromCredential({ access: "eyJ.legacy_connect_token" }, {}), null);
});

test("cursorSdkModelSelection separates model id from effort/fast/context params", () => {
  assert.deepEqual(
    cursorSdkModelSelection("claude-opus-5-6", { reasoning: "high", fastMode: true, contextWindow: "1m" }),
    {
      id: "claude-opus-5-6",
      params: [
        { id: "effort", value: "high" },
        { id: "fast", value: "true" },
        { id: "context", value: "1m" },
      ],
    },
  );
  assert.deepEqual(cursorSdkModelSelection({ id: "gpt-6.3-astra" }), { id: "gpt-6.3-astra" });
  assert.deepEqual(
    cursorSdkModelSelection(
      { id: "claude-opus-5-6", sdkParameters: [{ id: "reasoning_effort", values: [{ value: "low" }, { value: "medium" }] }] },
      { reasoning: "medium" },
    ),
    { id: "claude-opus-5-6", params: [{ id: "reasoning_effort", value: "medium" }] },
  );
  assert.deepEqual(
    cursorSdkModelSelection(
      { id: "gpt-6.3-astra", sdkParameters: [{ id: "reasoning", values: [{ value: "high" }] }] },
      { reasoning: "high" },
    ),
    { id: "gpt-6.3-astra", params: [{ id: "reasoning", value: "high" }] },
  );
});

test("extractCursorSdkUsage subtracts cacheRead and cacheWrite from inputTokens without double counting", () => {
  const usage = extractCursorSdkUsage({
    inputTokens: 1000,
    outputTokens: 200,
    cacheReadTokens: 800,
    cacheWriteTokens: 150,
    totalTokens: 1200,
    reasoningTokens: 50,
  });
  assert.equal(usage.input, 50);
  assert.equal(usage.cacheRead, 800);
  assert.equal(usage.cacheWrite, 150);
  assert.equal(usage.output, 200);
  assert.equal(usage.totalTokens, 1200);
  assert.equal(usage.reasoningTokens, 50);
  assert.equal(extractCursorSdkUsage(undefined), null);
});

test("cursorSdkLogin stores minted grok_ api key via Cursor.auth.login", async () => {
  const sdk = fakeSdk();
  const cred = await cursorSdkLogin({ sdk, apiKeyName: "Rubato Test" });
  assert.equal(cred.type, "api_key");
  assert.equal(cred.key, "grok_test_key_123");
  assert.equal(cred.email, "user@example.com");
  assert.equal(sdk.calls.login.length, 1);
  assert.equal(sdk.calls.login[0].apiKeyName, "Rubato Test");
});

test("cursorSdkDirectProvider streams text, thinking, real usage, and reuses agent across turns", async () => {
  const sdk = fakeSdk({
    chunks: [
      { type: "thinking_delta", delta: "hmm" },
      { type: "text_delta", delta: "hel" },
      { type: "text_delta", delta: "lo" },
    ],
    runResult: {
      status: "completed",
      result: "hello",
      usage: {
        inputTokens: 500,
        outputTokens: 10,
        cacheReadTokens: 400,
        cacheWriteTokens: 0,
        totalTokens: 510,
      },
    },
  });
  const pool = createCursorSdkAgentPool();
  const provider = await cursorSdkDirectProvider({
    sdk,
    agentPool: pool,
    env: { CURSOR_API_KEY: "grok_live_test" },
    cwd: "/tmp/work",
  });
  assert.equal(provider.id, CURSOR_SDK_PROVIDER_ID);
  assert.equal(provider.name, CURSOR_SDK_DISPLAY_NAME);
  assert.equal(provider.api, CURSOR_SDK_API);

  const run1 = provider.streamSimple(
    { id: "claude-opus-5-6" },
    {
      systemPrompt: "Be concise.",
      messages: [{ role: "user", content: "first question" }],
    },
    { sessionId: "s-1", reasoning: "medium" },
  );
  const events1 = [];
  for await (const ev of run1) events1.push(ev);
  const done1 = events1.at(-1);
  assert.equal(done1.type, "done");
  assert.equal(done1.message.content[0].thinking, "hmm");
  assert.equal(done1.message.content[1].text, "hello");
  assert.equal(done1.message.usage.input, 100);
  assert.equal(done1.message.usage.cacheRead, 400);
  assert.equal(sdk.calls.create.length, 1);
  assert.match(sdk.calls.send[0].prompt, /Be concise/);

  const run2 = provider.streamSimple(
    { id: "claude-opus-5-6" },
    {
      systemPrompt: "Be concise.",
      messages: [
        { role: "user", content: "first question" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "second turn only" },
      ],
    },
    { sessionId: "s-1", reasoning: "medium" },
  );
  for await (const _ev of run2) { /* drain */ }
  assert.equal(sdk.calls.create.length, 1);
  assert.equal(sdk.calls.send.length, 2);
  assert.equal(sdk.calls.send[1].prompt, "second turn only");
});

test("cursorSdkDirectProvider rejects legacy OAuth tokens with clear message", async () => {
  const sdk = fakeSdk();
  const provider = await cursorSdkDirectProvider({ sdk, env: {} });
  const events = [];
  for await (const ev of provider.streamSimple(
    { id: "claude-opus-5-6" },
    { messages: [{ role: "user", content: "hi" }] },
    { apiKey: "eyJ.old_connect_token" },
  )) {
    events.push(ev);
  }
  assert.equal(events.at(-1).type, "error");
  assert.match(events.at(-1).error.errorMessage, /grok_\/crsr_/);
});

test("cursorSdkDirectProvider keeps all curated models via presentCursorPicker", async () => {
  const sdk = fakeSdk({
    listModels: [
      { id: "grok-4.7-high-fast", name: "Grok 4.7 High Fast" },
      { id: "gpt-6.3-astra-medium", name: "GPT-6.3 Astra" },
      { id: "gpt-6.2-sol-medium", name: "GPT-6.2 Sol" },
      { id: "claude-fable-5-2-medium", name: "Claude Fable 5.2 1M" },
      { id: "claude-opus-5-5-medium", name: "Claude Opus 5.5 1M" },
      { id: "claude-opus-5-6-medium", name: "Claude Opus 5.6" },
      { id: "claude-sonnet-5-6-medium", name: "Claude Sonnet 5.6" },
      { id: "claude-haiku-5-5-thinking-medium", name: "Claude Haiku 5.5" },
      { id: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen" },
      { id: "gemini-helium-medium", name: "Gemini Helium" },
      { id: "kimi-k3", name: "Kimi K3" },
      { id: "composer-2.5", name: "Composer 2.5" },
      { id: "claude-opus-4-7", name: "Old Opus" },
    ],
  });
  const provider = await cursorSdkDirectProvider({
    sdk,
    env: { CURSOR_API_KEY: "grok_live_test" },
  });
  let persisted = [];
  await provider.refreshModels({
    credential: { key: "grok_live_test" },
    allowNetwork: true,
    publish: async (p) => { persisted = p.persist.models; },
  });
  assert.equal(persisted.length, 13);
  const filtered = provider.filterModels(persisted);
  assert.deepEqual(filtered.map((m) => m.id), [...CURSOR_PICKER_IDS]);
  assert.equal(cursorSdkModelsFromCatalog([{ id: "m1", parameters: [{ id: "effort" }] }])[0].reasoning, true);
});
