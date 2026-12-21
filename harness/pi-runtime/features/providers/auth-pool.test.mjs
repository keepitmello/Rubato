import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";

import { resolvePiRuntime } from "../../resolve-runtime.mjs";
import { stagePiRuntime } from "../../stage-runtime.mjs";
import { providersFeature } from "./patches.mjs";
import { appendLoginSlot, listSlots, mergeRefreshed, mergeRefreshedSlot, projectSlot } from "./auth-pool/slots.mjs";
import { classifyCredentialFailure, rateLimitCooldown, serverRetryAfterMs } from "./auth-pool/classify.mjs";
import { requiredSlotUnavailableMessage } from "./auth-pool/rotation-stream.mjs";
import { selectSlot, sha256SlotHasher } from "./auth-pool/select.mjs";
import { discoverEnvSlots } from "./auth-pool/env-slots.mjs";
import { loginIdentityResolver } from "./auth-pool/login-identity.mjs";

const sourceRuntimeRoot = join(import.meta.dirname, "../..");
const scratchRoot = mkdtempSync(join(tmpdir(), "rubato-auth-pool-"));
const isolatedHome = join(scratchRoot, "home");
mkdirSync(isolatedHome);
after(() => rmSync(scratchRoot, { recursive: true, force: true }));

const staged = await stagePiRuntime({
  sourceRoot: sourceRuntimeRoot,
  outputRoot: join(scratchRoot, "runtime"),
  features: [providersFeature],
});
const runtime = resolvePiRuntime({ root: staged.root });
const piAiRoot = runtime.packages["@earendil-works/pi-ai"].dir;
const sdk = await import(pathToFileURL(join(runtime.codingAgentDir, "dist/index.js")).href);
const feature = await import(pathToFileURL(join(piAiRoot, "dist/rubato-features/providers/extension.mjs")).href);
const poolSlots = await import(pathToFileURL(join(piAiRoot, "dist/rubato-features/providers/auth-pool/slots.mjs")).href);

test("staged provider catch blocks retain the cause of a terminated stream without retrying it", async () => {
  const cause = Object.assign(new Error("private socket detail"), { code: "UND_ERR_SOCKET" });
  const error = new TypeError("terminated", { cause });
  const { normalizeProviderError, formatProviderError } = await import(
    pathToFileURL(join(piAiRoot, "dist/utils/error-body.js")).href);
  assert.equal(formatProviderError(normalizeProviderError(error)), "terminated [cause: UND_ERR_SOCKET]");

  const { stream } = await import(pathToFileURL(join(piAiRoot, "dist/api/anthropic-messages.js")).href);
  let requests = 0;
  const response = new Response(new ReadableStream({ start(controller) { controller.error(error); } }),
    { headers: { "content-type": "text/event-stream" } });
  const output = await stream({
    ...mockXaiProvider([]).models[0], api: "anthropic-messages", provider: "anthropic", baseUrl: "http://127.0.0.1:9",
  }, { messages: [{ role: "user", content: [{ type: "text", text: "test" }], timestamp: 1 }] }, {
    client: { beta: { messages: { create() {
      requests++;
      return { asResponse: async () => response };
    } } } },
  }).result();
  assert.equal(output.stopReason, "error");
  assert.equal(output.errorMessage, "terminated [cause: UND_ERR_SOCKET]");
  assert.equal(requests, 1, "diagnostics never replay a model request");
});

test("login appends a sibling slot and keeps the original flat projection", () => {
  const first = { type: "api_key", key: "key-a" };
  const pooled = appendLoginSlot(first, { type: "api_key", key: "key-b" });
  assert.equal(pooled.key, "key-a");
  assert.deepEqual(listSlots(pooled).map((slot) => slot.key), ["key-a", "key-b"]);
  assert.equal(projectSlot(pooled, "sub").key, "key-b");
});

// `default` and `login-2` on xAI were one human logging in twice: identical JWT subject, two
// slots, and a `[sub]` picker row for an account that did not exist.
const accountJwt = (subject, issuer = "https://auth.x.ai") =>
  `header.${Buffer.from(JSON.stringify({ iss: issuer, sub: subject })).toString("base64url")}.signature`;

test("re-login as the same account refreshes its slot instead of minting a sibling", () => {
  const current = { type: "oauth", access: accountJwt("user-1"), refresh: "r1", expires: 1 };
  const again = appendLoginSlot(current, { type: "oauth", access: accountJwt("user-1"), refresh: "r1-next", expires: 2 });
  assert.deepEqual(listSlots(again).map((slot) => slot.name), ["default"]);
  assert.equal(again.refresh, "r1-next");
  assert.equal(projectSlot(again, "default").refresh, "r1-next");

  const second = appendLoginSlot(again, { type: "oauth", access: accountJwt("user-2"), refresh: "r2", expires: 3 });
  assert.deepEqual(listSlots(second).map((slot) => slot.name), ["default", "sub"]);
  const secondAgain = appendLoginSlot(second, { type: "oauth", access: accountJwt("user-2"), refresh: "r2-next", expires: 4 });
  assert.deepEqual(listSlots(secondAgain).map((slot) => slot.name), ["default", "sub"]);
  assert.equal(projectSlot(secondAgain, "sub").refresh, "r2-next");
  assert.equal(secondAgain.refresh, "r1-next", "the secondary slot must stay off the flat projection");

  assert.deepEqual(
    listSlots(appendLoginSlot({ type: "api_key", key: "key-a" }, { type: "api_key", key: "key-a" })).map((slot) => slot.name),
    ["default"],
  );
});

test("an opaque access token is unknown, not the same account", () => {
  const current = { type: "oauth", access: "opaque-1", refresh: "r1", expires: 1 };
  const appended = appendLoginSlot(current, { type: "oauth", access: "opaque-2", refresh: "r2", expires: 2 });
  assert.deepEqual(listSlots(appended).map((slot) => slot.name), ["default", "sub"]);
});

// 2026-11-18: the `[sub]` row's setup-token slot was blocked, the same human logged in through the
// browser, and the login landed in `login-3`, which no picker row reaches.
const anthropicPool = () => ({
  type: "api_key",
  key: "sk-ant-oat01-main",
  accounts: [
    { name: "default", source: "login", key: "sk-ant-oat01-main" },
    { name: "sub", source: "login", key: "sk-ant-oat01-setup-sub" },
    { name: "login-2", source: "login", access: "sk-ant-oat01-other", refresh: "sk-ant-ort01-other", expires: Date.now() + 60_000 },
  ],
});
const reLogin = { type: "oauth", access: "sk-ant-oat01-fresh-sub", refresh: "sk-ant-ort01-fresh-sub", expires: Date.now() + 60_000 };

function anthropicFetch({ plan = "claude_max", orgs = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const token = init.headers.authorization?.replace("Bearer ", "") ?? init.headers["x-api-key"];
    calls.push({ path: new URL(url).pathname, token });
    if (new URL(url).pathname === "/api/oauth/profile") {
      return new Response(JSON.stringify({ organization: { uuid: orgs[token], organization_type: plan } }));
    }
    return orgs[token]
      ? new Response("{}", { headers: { "anthropic-organization-id": orgs[token] } })
      : new Response("{}", { status: 401 });
  };
  return { fetchImpl, calls };
}

const sameHumanOrgs = {
  "sk-ant-oat01-main": "org-main",
  "sk-ant-oat01-setup-sub": "org-sub",
  "sk-ant-oat01-other": "org-other",
  "sk-ant-oat01-fresh-sub": "org-sub",
};

test("an Anthropic re-login on a personal plan replaces the slot of the same organization", async () => {
  const { fetchImpl } = anthropicFetch({ orgs: sameHumanOrgs });
  const identityOf = await loginIdentityResolver("anthropic", anthropicPool(), reLogin, { fetchImpl });
  const next = appendLoginSlot(anthropicPool(), reLogin, identityOf);
  assert.deepEqual(listSlots(next).map((slot) => slot.name), ["default", "sub", "login-2"]);
  const sub = listSlots(next).find((slot) => slot.name === "sub");
  assert.equal(sub.key, undefined, "the old setup-token must not outlive the browser login");
  assert.equal(projectSlot(next, "sub").type, "oauth");
  assert.equal(projectSlot(next, "sub").refresh, "sk-ant-ort01-fresh-sub");
  assert.equal(next.key, "sk-ant-oat01-main");
});

test("an Anthropic login on a shared plan or an unreadable slot stays a new slot", async () => {
  const team = anthropicFetch({ plan: "claude_team", orgs: sameHumanOrgs });
  const teamIdentity = await loginIdentityResolver("anthropic", anthropicPool(), reLogin, { fetchImpl: team.fetchImpl });
  assert.equal(team.calls.length, 1, "one organization holds many humans; stored slots are not probed");
  assert.deepEqual(listSlots(appendLoginSlot(anthropicPool(), reLogin, teamIdentity)).map((slot) => slot.name),
    ["default", "sub", "login-2", "login-3"]);

  const expired = anthropicPool();
  expired.accounts[2] = { ...expired.accounts[2], expires: Date.now() - 1 };
  const { fetchImpl, calls } = anthropicFetch({ orgs: { ...sameHumanOrgs, "sk-ant-oat01-other": "org-sub" } });
  const identityOf = await loginIdentityResolver("anthropic", expired, reLogin, { fetchImpl });
  assert.ok(!calls.some((call) => call.token === "sk-ant-oat01-other"), "an expired access token is not sent");
  assert.equal(identityOf(expired.accounts[2]), undefined);
});

test("oauth refresh merges into the matching slot and leaves siblings", () => {
  const current = {
    type: "oauth",
    access: "a1",
    refresh: "r1",
    expires: 1,
    accounts: [
      { name: "default", source: "login", access: "a1", refresh: "r1", expires: 1 },
      { name: "login-2", source: "login", access: "a2", refresh: "r2", expires: 2 },
    ],
  };
  const merged = mergeRefreshed(current, { type: "oauth", access: "a1-next", refresh: "r1-next", expires: 9 });
  assert.equal(merged.access, "a1-next");
  assert.equal(merged.accounts[0].access, "a1-next");
  assert.equal(merged.accounts[1].access, "a2");
});

test("named slot merge keeps a secondary slot off the flat projection", () => {
  const current = {
    type: "oauth",
    access: "a1",
    refresh: "r1",
    expires: 1,
    accounts: [
      { name: "default", source: "login", access: "a1", refresh: "r1", expires: 1 },
      { name: "login-2", source: "login", access: "a2", refresh: "r2", expires: 2 },
    ],
  };
  const secondary = mergeRefreshedSlot(current, "login-2", { type: "oauth", access: "a2-next", refresh: "r2-next", expires: 9 });
  assert.equal(secondary.access, "a1");
  assert.equal(secondary.accounts[0].access, "a1");
  assert.equal(secondary.accounts[1].access, "a2-next");
  const primary = mergeRefreshedSlot(current, "default", { type: "oauth", access: "a1-next", refresh: "r1-next", expires: 9 });
  assert.equal(primary.access, "a1-next");
  assert.equal(primary.accounts[0].access, "a1-next");
  assert.equal(primary.accounts[1].access, "a2");
});

test("unnamed slot merge uses the flat-projection path; missing names fail closed", () => {
  const current = {
    type: "oauth",
    access: "a1",
    refresh: "r1",
    expires: 1,
    accounts: [
      { name: "default", source: "login", access: "a1", refresh: "r1", expires: 1 },
      { name: "login-2", source: "login", access: "a2", refresh: "r2", expires: 2 },
    ],
  };
  const unnamed = mergeRefreshedSlot(current, "", { type: "oauth", access: "a1-next", refresh: "r1-next", expires: 9 });
  assert.equal(unnamed.access, "a1-next");
  assert.equal(unnamed.accounts[0].access, "a1-next");
  assert.throws(
    () => mergeRefreshedSlot(current, "gone", { type: "oauth", access: "x", refresh: "y", expires: 9 }),
    /missing credential slot 'gone'/,
  );
});

test("429 failovers; 401 blocks the account", () => {
  const rate = classifyCredentialFailure(Object.assign(new Error("Too Many Requests"), { status: 429 }));
  assert.equal(rate.kind, "failover");
  assert.equal(rate.block.reason, "rate_limit");
  const auth = classifyCredentialFailure(Object.assign(new Error("Unauthorized"), { status: 401 }));
  assert.equal(auth.kind, "failover");
  assert.equal(auth.block.reason, "auth_error");
});

// 2026-10-01: fast mode on the sub account (no usage credits) came back 429. Read as a rate
// limit, it blocked the account and every later request said only "Account 'sub' is unavailable".
test("fast mode refused for missing usage credits fails the request without blocking the account", () => {
  const error = Object.assign(
    new Error('429 {"type":"error","error":{"type":"rate_limit_error","message":"Usage credits are required for fast mode."}}'),
    { status: 429 },
  );
  assert.deepEqual(classifyCredentialFailure(error), { kind: "fail_request" });
});

// 2026-09-25 핫스팟 세션: SDK 의 "Connection error." 와 undici 의 "terminated" 가 네트워크
// 실패로 안 잡혀, 아무것도 안 나간 연결 실패도 풀 안의 즉시 재시도를 못 받았다.
test("연결 단계 실패 문구는 같은 계정 즉시 재시도 대상이다", () => {
  for (const text of ["Connection error.", "terminated", "other side closed", "Request timed out."]) {
    assert.equal(classifyCredentialFailure(new Error(text)).kind, "retry_same", text);
  }
  assert.equal(classifyCredentialFailure(new Error("Request was aborted")).kind, "fail_request");
});

test("pin wins over HRW; numbered env slots are gap-tolerant", () => {
  const slots = [{ name: "default" }, { name: "login-2" }];
  const pinned = selectSlot(slots, { pinnedSlot: "login-2", hasher: sha256SlotHasher, affinityKey: "session-1" });
  assert.equal(pinned.name, "login-2");
  const envSlots = discoverEnvSlots("xai", (name) => ({ XAI_API_KEY: "a", XAI_API_KEY_3: "c" }[name]));
  assert.deepEqual(envSlots.map((slot) => slot.name), ["env", "env-3"]);
});

function mockXaiProvider(hits, failKey = "xai-key-a") {
  const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  return {
    id: "xai",
    name: "xAI",
    models: [{
      provider: "xai",
      id: "grok-4.7",
      name: "grok",
      api: "openai-responses",
      reasoning: false,
      input: ["text"],
      contextWindow: 1000,
      maxTokens: 16,
      cost: ZERO_COST,
    }],
    auth: {
      apiKey: {
        resolve: async ({ credential }) => credential?.key
          ? { auth: { apiKey: credential.key }, source: "api_key" }
          : undefined,
        login: async () => ({ type: "api_key", key: `xai-key-${hits.length + 1}` }),
      },
    },
    streamSimple(_model, _context, options) {
      hits.push(options.apiKey);
      if (options.apiKey === failKey) {
        const error = new Error("Too Many Requests");
        error.status = 429;
        throw error;
      }
      return (async function* () {
        yield { type: "start" };
        yield { type: "text", text: "ok" };
      })();
    },
    stream(model, context, options) {
      return this.streamSimple(model, context, options);
    },
    getModels() {
      return this.models;
    },
  };
}

async function createPooledRuntime(auth) {
  const agentDir = mkdtempSync(join(scratchRoot, "agent-"));
  writeFileSync(join(agentDir, "auth.json"), `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  return { agentDir, modelRuntime };
}

test("candidate ModelRuntime keeps a session on the first account after a pre-output 429", async () => {
  const hits = [];
  const { modelRuntime } = await createPooledRuntime({
    xai: {
      type: "api_key",
      key: "xai-key-a",
      accounts: [
        { name: "default", source: "login", key: "xai-key-a" },
        { name: "login-2", source: "login", key: "xai-key-b" },
      ],
    },
  });
  let firstKey;
  const provider = mockXaiProvider(hits, "never");
  provider.streamSimple = function (_model, _context, options) {
    hits.push(options.apiKey);
    if (firstKey === undefined) firstKey = options.apiKey;
    if (options.apiKey === firstKey) {
      const error = new Error("Too Many Requests");
      error.status = 429;
      throw error;
    }
    return (async function* () {
      yield { type: "start" };
      yield { type: "text", text: "ok" };
    })();
  };
  modelRuntime.registerNativeProvider(provider);
  const model = modelRuntime.getModels().find((entry) => entry.provider === "xai") ?? modelRuntime.getModel("xai", "grok-4.7");
  assert.ok(model, "expected a registered xai model");
  const first = await modelRuntime.streamSimple(model, { messages: [{ role: "user", content: "hi" }] }, { sessionId: "affinity-1" }).result();
  assert.equal(first.stopReason, "error");
  assert.match(String(first.errorMessage ?? ""), /Too Many Requests|no-turn-retry/);
  assert.equal(hits.length, 1);
  const retry = await modelRuntime.streamSimple(model, { messages: [{ role: "user", content: "hi" }] }, { sessionId: "affinity-1" }).result();
  assert.equal(retry.stopReason, "error");
  assert.deepEqual(hits, [firstKey, firstKey]);

  // A second session on the same base id is pinned to the same account: `requiredAccountSlotName`
  // sends the base row to the primary slot and leaves the second login to the `-sub` rows. So once
  // the primary is rate-limited the pool reports the pinned account instead of quietly spending the
  // other login, and it never reaches the provider. Rotation across accounts is covered by
  // "session affinity stays on the first slot after 429; a new session can use the other".
  const second = await modelRuntime.streamSimple(model, { messages: [{ role: "user", content: "hi" }] }, { sessionId: "affinity-2" }).result();
  assert.equal(hits.length, 2);
  assert.equal(second.stopReason, "error");
  // 이유와 풀리는 때를 말한다 — "unavailable" 만으로는 살아 있는 토큰을 의심하게 된다.
  assert.match(String(second.errorMessage ?? ""), /Account 'default' hit its rate limit; Rubato retries it after \d{4}-\d\d-\d\d \d\d:\d\d/);
});

// 실측(2026-10-13): 429 헤더의 리셋 시각을 버리고 60s × 2^실패횟수로만 쉬게 해, 실패 19번째에
// 상한 48h 로 몇 시간짜리 구독 한도를 이틀 잠갔다.
test("429 의 서버 리셋 시각이 그대로 계정 쉬는 시간이 된다", async () => {
  const hits = [];
  const { agentDir, modelRuntime } = await createPooledRuntime({
    xai: {
      type: "api_key",
      key: "xai-key-a",
      accounts: [
        { name: "default", source: "login", key: "xai-key-a" },
        { name: "login-2", source: "login", key: "xai-key-b" },
      ],
    },
  });
  const statePath = join(agentDir, "credential-pool-state.json");
  writeFileSync(statePath, `${JSON.stringify({
    schemaVersion: 1,
    installationKey: await new CredentialSlotRepository(statePath).installationKey(),
    providers: { xai: { lanes: { stored: { slots: { default: { failureCount: 18, stateVersion: 1 } } } } } },
  })}\n`);
  const provider = mockXaiProvider(hits, "never");
  provider.streamSimple = function (_model, _context, options) {
    hits.push(options.apiKey);
    // rubato-stream 이 fetch 에서 하는 일: 429 응답 헤더를 넘긴다.
    options.onRateLimitResponse?.(new Headers({ "retry-after": "7200" }));
    const error = new Error("Too Many Requests");
    error.status = 429;
    throw error;
  };
  modelRuntime.registerNativeProvider(provider);
  const model = modelRuntime.getModel("xai", "grok-4.7");
  const before = Date.now();
  const result = await modelRuntime.streamSimple(model, { messages: [{ role: "user", content: "hi" }] }, { sessionId: "reset-1" }).result();
  assert.equal(result.stopReason, "error");
  assert.deepEqual(hits, ["xai-key-a"]);
  const slot = JSON.parse(readFileSync(statePath, "utf8")).providers.xai.lanes.stored.slots.default;
  assert.equal(slot.blockReason, "rate_limit");
  const cooldown = slot.blockedUntil - before;
  assert.ok(cooldown >= 7_200_000 && cooldown < 7_200_000 + 60_000, `2시간이어야 하는데 ${cooldown}ms`);
});

// The Usage page reads a setup-token account only from what its replies said, so the pool
// must file each reply's quota headers under the account that answered.
function mockAnthropicProvider(hits, utilizationByKey) {
  const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const model = (id) => ({
    provider: "anthropic", id, name: id, api: "anthropic-messages", reasoning: false,
    input: ["text"], contextWindow: 1000, maxTokens: 16, cost: ZERO_COST,
  });
  return {
    id: "anthropic",
    name: "Anthropic",
    models: [model("claude-usage-test"), model("claude-usage-test-sub")],
    auth: {
      apiKey: {
        resolve: async ({ credential }) => credential?.key
          ? { auth: { apiKey: credential.key }, source: "api_key" }
          : undefined,
      },
    },
    streamSimple(_model, _context, options) {
      hits.push(options.apiKey);
      // rubato-stream 이 fetch 에서 하는 일: 응답 헤더를 넘긴다.
      options.onResponseHeaders?.(new Headers({
        "anthropic-ratelimit-unified-5h-utilization": String(utilizationByKey[options.apiKey]),
        "anthropic-ratelimit-unified-5h-reset": "1792267200",
        "anthropic-ratelimit-unified-7d-utilization": "0.72",
        "anthropic-ratelimit-unified-7d-reset": "1792404000",
      }));
      return (async function* () {
        yield { type: "start" };
        yield { type: "done", reason: "stop", message: { role: "assistant", content: [], stopReason: "stop" } };
      })();
    },
    stream(model, context, options) {
      return this.streamSimple(model, context, options);
    },
    getModels() {
      return this.models;
    },
  };
}

// No setup-token from this machine's file or Keychain may join the pool under test.
const NO_SETUP_TOKEN_ENV = {
  RUBATO_CLAUDE_ACCOUNT: "usage-test-none",
  RUBATO_CLAUDE_SETUP_TOKEN_FILE: join(scratchRoot, "no-setup-token"),
};

test("a reply's quota headers are filed under the account that answered", async () => {
  const hits = [];
  const { agentDir, modelRuntime } = await createPooledRuntime({
    anthropic: {
      type: "api_key",
      key: "ant-key-a",
      accounts: [
        { name: "default", source: "login", key: "ant-key-a" },
        { name: "login-2", source: "login", key: "ant-key-b" },
      ],
    },
  });
  modelRuntime.registerNativeProvider(mockAnthropicProvider(hits, { "ant-key-a": 0.1, "ant-key-b": 0.5 }));
  for (const id of ["claude-usage-test", "claude-usage-test-sub"]) {
    await modelRuntime.streamSimple(
      modelRuntime.getModel("anthropic", id),
      { messages: [{ role: "user", content: "hi" }] },
      { sessionId: `usage-${id}`, env: NO_SETUP_TOKEN_ENV },
    ).result();
  }
  assert.deepEqual(hits, ["ant-key-a", "ant-key-b"]);
  const observed = JSON.parse(readFileSync(join(agentDir, "usage-observed.json"), "utf8")).accounts;
  assert.deepEqual(Object.keys(observed).sort(), ["anthropic/default", "anthropic/login-2"]);
  const session = (key) => observed[key].windows.find((window) => window.id === "five_hour");
  assert.equal(session("anthropic/default").usedPercent, 10);
  assert.equal(session("anthropic/login-2").usedPercent, 50);
  assert.equal(session("anthropic/login-2").resetsAt, "2026-10-17T20:00:00.000Z");
});

test("a single stored account is the one a reply is filed under", async () => {
  const hits = [];
  const { agentDir, modelRuntime } = await createPooledRuntime({
    anthropic: { type: "api_key", key: "ant-key-only" },
  });
  modelRuntime.registerNativeProvider(mockAnthropicProvider(hits, { "ant-key-only": 0.3 }));
  await modelRuntime.streamSimple(
    modelRuntime.getModel("anthropic", "claude-usage-test"),
    { messages: [{ role: "user", content: "hi" }] },
    { sessionId: "usage-single", env: NO_SETUP_TOKEN_ENV },
  ).result();
  assert.deepEqual(hits, ["ant-key-only"]);
  const observed = JSON.parse(readFileSync(join(agentDir, "usage-observed.json"), "utf8")).accounts;
  assert.deepEqual(Object.keys(observed), ["anthropic/default"]);
});

test("서버 리셋 시각은 retry-after, HTTP 날짜, Anthropic 구독 리셋 순서로 읽는다", () => {
  const now = Date.parse("2026-10-13T00:00:00Z");
  assert.equal(serverRetryAfterMs(new Headers({ "retry-after-ms": "1500", "retry-after": "9" }), now), 1_500);
  assert.equal(serverRetryAfterMs(new Headers({ "retry-after": "120" }), now), 120_000);
  assert.equal(serverRetryAfterMs({ "retry-after": "Tue, 13 Oct 2026 01:00:00 GMT" }, now), 3_600_000);
  assert.equal(
    serverRetryAfterMs(new Headers({ "anthropic-ratelimit-unified-reset": String(now / 1_000 + 3 * 3_600) }), now),
    3 * 3_600_000,
  );
  assert.equal(serverRetryAfterMs(new Headers({ "x-other": "1" }), now), undefined);
  assert.equal(serverRetryAfterMs(undefined, now), undefined);
});

test("쉬는 시간: 서버 값이 있으면 그 값, 없을 때만 지수 백오프", () => {
  assert.equal(rateLimitCooldown(19, 2 * 3_600_000).cooldownMs, 2 * 3_600_000);
  assert.equal(rateLimitCooldown(0, 5 * 24 * 3_600_000).retryAfterWasCapped, true);
  assert.equal(rateLimitCooldown(0, 5 * 24 * 3_600_000).cooldownMs, 48 * 3_600_000);
  assert.equal(rateLimitCooldown(2, undefined).cooldownMs, 240_000);
  const error = Object.assign(new Error("Too Many Requests"), { status: 429 });
  assert.equal(classifyCredentialFailure(error, { failureCount: 19, serverRetryAfterMs: 600_000 }).block.cooldownMs, 600_000);
});

test("고른 계정이 쉬고 있으면 이유와 풀리는 때를 말한다", () => {
  const now = Date.now();
  assert.match(
    requiredSlotUnavailableMessage("setup-token", { blockReason: "rate_limit", blockedUntil: now + 3_600_000 }, now),
    /^Account 'setup-token' hit its rate limit; Rubato retries it after \d{4}-\d\d-\d\d \d\d:\d\d$/,
  );
  assert.match(requiredSlotUnavailableMessage("sub", { blockReason: "auth_error" }, now), /failed authentication/);
  assert.match(requiredSlotUnavailableMessage("sub", { blockReason: "account_disabled" }, now), /disabled or out of credits/);
  assert.equal(requiredSlotUnavailableMessage("sub2", undefined, now), "Account 'sub2' is unavailable");
});

test("candidate ModelRuntime does not rotate after committed output", async () => {
  const hits = [];
  const { modelRuntime } = await createPooledRuntime({
    xai: {
      type: "api_key",
      key: "xai-key-a",
      accounts: [
        { name: "default", source: "login", key: "xai-key-a" },
        { name: "login-2", source: "login", key: "xai-key-b" },
      ],
    },
  });
  const provider = mockXaiProvider(hits, "never");
  provider.streamSimple = function (_model, _context, options) {
    hits.push(options.apiKey);
    return (async function* () {
      yield { type: "start" };
      yield { type: "text", text: "partial" };
      const error = new Error("Too Many Requests");
      error.status = 429;
      throw error;
    })();
  };
  modelRuntime.registerNativeProvider(provider);
  const model = modelRuntime.getModels().find((entry) => entry.provider === "xai") ?? modelRuntime.getModel("xai", "grok-4.7");
  assert.ok(model, "expected a registered xai model");
  const result = await modelRuntime.streamSimple(model, { messages: [] }, { sessionId: "affinity-1" }).result();
  assert.equal(result.stopReason, "error");
  assert.match(String(result.errorMessage ?? ""), /Too Many Requests|no-turn-retry/);
  assert.equal(hits.length, 1);
});

test("login appends a slot on the stock Models path", async () => {
  const hits = [];
  const { modelRuntime, agentDir } = await createPooledRuntime({
    xai: { type: "api_key", key: "xai-key-a" },
  });
  modelRuntime.registerNativeProvider(mockXaiProvider(hits));
  try {
    await modelRuntime.login("xai", "api_key", { prompt: async () => "unused" });
  } catch (error) {
    assert.equal(error.name, "CredentialSynchronizationError");
  }
  const stored = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8")).xai;
  assert.equal(listSlots(stored).length, 2);
  assert.equal(stored.key, "xai-key-a");
});

test("an Anthropic re-login on the stock Models path refills its slot and lifts its block", async (t) => {
  const { modelRuntime, agentDir } = await createPooledRuntime({ anthropic: anthropicPool() });
  const poolState = new CredentialSlotRepository(join(agentDir, "credential-pool-state.json"));
  await poolState.mutateSlotState("anthropic", "stored", "sub", () => ({ failureCount: 2, blockReason: "auth_error" }));
  await poolState.mutateSlotState("anthropic", "stored", "login-2", () => ({ failureCount: 0, lastSuccessAt: 1 }));
  t.mock.method(globalThis, "fetch", anthropicFetch({ orgs: sameHumanOrgs }).fetchImpl);
  const anthropic = mockXaiProvider([]);
  modelRuntime.registerNativeProvider({
    ...anthropic,
    id: "anthropic",
    name: "Anthropic",
    models: anthropic.models.map((model) => ({ ...model, provider: "anthropic", id: "claude-test" })),
    auth: { ...anthropic.auth, oauth: { login: async () => reLogin, toAuth: async (credential) => ({ apiKey: credential.access }) } },
  });
  try {
    await modelRuntime.login("anthropic", "oauth", { prompt: async () => "unused" });
  } catch (error) {
    assert.equal(error.name, "CredentialSynchronizationError");
  }
  const stored = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8")).anthropic;
  assert.deepEqual(listSlots(stored).map((slot) => slot.name), ["default", "sub", "login-2"]);
  assert.equal(projectSlot(stored, "sub").access, "sk-ant-oat01-fresh-sub");
  const lanes = await poolState.listSlots("anthropic", "stored");
  assert.equal(lanes.sub, undefined, "the block belonged to the replaced credential");
  assert.equal(lanes["login-2"].lastSuccessAt, 1);
});

test("legacy credential import copies Codex without overwriting the target", async () => {
  const root = mkdtempSync(join(scratchRoot, "import-"));
  const legacyPath = join(root, "legacy-auth.json");
  const targetPath = join(root, "target-auth.json");
  writeFileSync(legacyPath, JSON.stringify({
    "openai-codex": { type: "oauth", access: "codex-access-test", refresh: "codex-refresh-test", expires: Date.now() + 60_000 },
    xai: { type: "api_key", key: "legacy-xai" },
  }), { mode: 0o600 });
  writeFileSync(targetPath, JSON.stringify({ xai: { type: "api_key", key: "keep-me" } }), { mode: 0o600 });
  const env = {
    HOME: isolatedHome,
    RUBATO_LEGACY_AUTH_PATH: legacyPath,
    RUBATO_TARGET_AUTH_PATH: targetPath,
    RUBATO_PI_CODING_AGENT_DIR: root,
    PI_OFFLINE: "1",
  };
  const registered = [];
  const unregistered = [];
  const commands = [];
  await feature.createProvidersExtension({ env, agentDir: root })({
    registerProvider: (provider) => registered.push(provider.id),
    unregisterProvider: (id) => unregistered.push(id),
    registerCommand: (name) => commands.push(name),
  });
  const target = JSON.parse(readFileSync(targetPath, "utf-8"));
  assert.equal(target["openai-codex"].access, "codex-access-test");
  assert.equal(target.xai.key, "keep-me");
  assert.ok(registered.includes("xai"));
  assert.ok(!registered.includes("google"));
  assert.ok(unregistered.includes("google"));
  assert.ok(unregistered.includes("openai"));
  assert.ok(commands.includes("account"));
});

function mockOauthXai(refreshImpl) {
  const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  return {
    id: "xai",
    name: "xAI",
    models: [{
      provider: "xai",
      id: "grok-4.7",
      name: "grok",
      api: "openai-responses",
      reasoning: false,
      input: ["text"],
      contextWindow: 1000,
      maxTokens: 16,
      cost: ZERO_COST,
    }],
    getModels() { return this.models; },
    auth: {
      oauth: {
        refresh: refreshImpl,
        toAuth: async (credential) => ({ apiKey: credential.access }),
      },
    },
    streamSimple: async function* () { yield { type: "start" }; },
    stream(model, context, options) { return this.streamSimple(model, context, options); },
  };
}

test("patched resolve refresh writes mergeRefreshedSlot through to auth.json", async () => {
  const past = Date.now() - 60_000;
  const future = Date.now() + 60 * 60 * 1000;
  const { modelRuntime, agentDir } = await createPooledRuntime({
    xai: {
      type: "oauth",
      access: "a1",
      refresh: "r1",
      expires: past,
      accounts: [
        { name: "default", source: "login", access: "a1", refresh: "r1", expires: past },
        { name: "login-2", source: "login", access: "a2", refresh: "r2", expires: past },
      ],
    },
  });
  const seen = [];
  modelRuntime.registerNativeProvider(mockOauthXai(async (credential) => {
    seen.push(credential.access);
    return { type: "oauth", access: `${credential.access}-next`, refresh: `${credential.refresh}-next`, expires: future };
  }));
  const model = modelRuntime.getModels().find((entry) => entry.provider === "xai");
  assert.ok(model, "expected a registered xai model");
  const auth = await modelRuntime.getAuth(model, { slotName: "login-2" });
  assert.equal(auth.auth.apiKey, "a2-next");
  assert.deepEqual(seen, ["a2"]);
  const stored = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8")).xai;
  assert.equal(stored.access, "a1");
  assert.equal(stored.refresh, "r1");
  assert.equal(stored.accounts[0].access, "a1");
  assert.equal(stored.accounts[1].access, "a2-next");
  assert.equal(stored.accounts[1].refresh, "r2-next");
  assert.equal(stored.accounts[1].expires, future);
});

// The real Anthropic pool on a user's Mac: two setup-tokens stored as keys, then a browser login
// appended an OAuth slot. Projected as a key, that slot handed the provider nothing ("Provider is
// not configured"), and a refresh of it was dropped because the pool's flat type is not oauth.
test("an OAuth slot inside an API-key pool resolves and its refresh is written to that slot", async () => {
  const past = Date.now() - 60_000;
  const future = Date.now() + 60 * 60 * 1000;
  const { modelRuntime, agentDir } = await createPooledRuntime({
    xai: {
      type: "api_key",
      key: "k1",
      accounts: [
        { name: "default", source: "login", key: "k1" },
        { name: "sub", source: "login", key: "k2" },
        { name: "login-2", source: "login", access: "a3", refresh: "r3", expires: past },
      ],
    },
  });
  const seen = [];
  const provider = mockOauthXai(async (credential) => {
    seen.push(credential.access);
    return { type: "oauth", access: `${credential.access}-next`, refresh: `${credential.refresh}-next`, expires: future };
  });
  provider.auth.apiKey = { resolve: async ({ credential }) => (credential?.key ? { auth: { apiKey: credential.key }, source: "stored" } : undefined) };
  modelRuntime.registerNativeProvider(provider);
  const model = modelRuntime.getModels().find((entry) => entry.provider === "xai");
  const auth = await modelRuntime.getAuth(model, { slotName: "login-2" });
  assert.equal(auth.auth.apiKey, "a3-next");
  assert.deepEqual(seen, ["a3"]);
  const stored = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8")).xai;
  assert.equal(stored.type, "api_key");
  assert.equal(stored.key, "k1");
  assert.equal(stored.accounts[1].key, "k2");
  assert.equal(stored.accounts[2].access, "a3-next");
  assert.equal(stored.accounts[2].refresh, "r3-next");
  assert.equal(stored.accounts[2].expires, future);
  // Still fresh: the next request uses the stored token without refreshing again.
  const again = await modelRuntime.getAuth(model, { slotName: "login-2" });
  assert.equal(again.auth.apiKey, "a3-next");
  assert.deepEqual(seen, ["a3"]);
});

test("projectSlot reads an OAuth slot of an API-key pool as OAuth and a key slot as a key", () => {
  const pool = {
    type: "api_key",
    key: "k1",
    accounts: [
      { name: "default", source: "login", key: "k1" },
      { name: "login-2", source: "login", access: "a3", refresh: "r3", expires: 5 },
    ],
  };
  assert.deepEqual(projectSlot(pool, "login-2"), { type: "oauth", access: "a3", refresh: "r3", expires: 5 });
  assert.deepEqual(projectSlot(pool, "default"), { type: "api_key", key: "k1" });
  const merged = mergeRefreshedSlot(pool, "login-2", { type: "oauth", access: "a3-next", refresh: "r3-next", expires: 9 });
  assert.equal(merged.type, "api_key");
  assert.equal(merged.key, "k1");
  assert.deepEqual(merged.accounts[1], { name: "login-2", source: "login", access: "a3-next", refresh: "r3-next", expires: 9 });
  assert.equal(mergeRefreshedSlot(pool, "", { type: "oauth", access: "x", refresh: "y", expires: 9 }), pool);
});

test("providers extension requires agentDir and does not invent a legacy path", async () => {
  await assert.rejects(
    () => feature.createProvidersExtension({ env: { HOME: isolatedHome, PI_OFFLINE: "1" } })({
      registerProvider() {},
      unregisterProvider() {},
      registerCommand() {},
    }),
    /agentDir is required/,
  );
  const root = mkdtempSync(join(scratchRoot, "no-legacy-"));
  const commands = [];
  await feature.createProvidersExtension({
    agentDir: root,
    env: { HOME: isolatedHome, PI_OFFLINE: "1", RUBATO_PI_CODING_AGENT_DIR: root },
  })({
    registerProvider() {},
    unregisterProvider() {},
    registerCommand: (name) => commands.push(name),
  });
  assert.ok(commands.includes("account"));
});

// 계정 풀을 지난 결과를 stock 재시도 판정(패치된 utils/retry.js)에 그대로 넣어 본다.
// 사고만 나오고 끊긴 턴은 세션 재시도를 받아야 하고, 텍스트가 나간 턴은 받지 않아야 한다.
test("candidate ModelRuntime: 사고만 나간 뒤 끊긴 턴은 세션 재시도 대상, 텍스트 뒤는 아니다", async () => {
  const { isRetryableAssistantError } = await import(pathToFileURL(join(piAiRoot, "dist/utils/retry.js")).href);
  const run = async (delta) => {
    const hits = [];
    const { modelRuntime } = await createPooledRuntime({
      xai: {
        type: "api_key",
        key: "xai-key-a",
        accounts: [
          { name: "default", source: "login", key: "xai-key-a" },
          { name: "login-2", source: "login", key: "xai-key-b" },
        ],
      },
    });
    const provider = mockXaiProvider(hits, "never");
    provider.streamSimple = function (_model, _context, options) {
      hits.push(options.apiKey);
      const content = delta.type === "thinking_delta"
        ? [{ type: "thinking", thinking: delta.delta }]
        : [{ type: "text", text: delta.delta }];
      const failed = {
        role: "assistant",
        content,
        stopReason: "error",
        errorMessage: "terminated",
        usage: { input: 1200, output: 3, cacheRead: 0, cacheWrite: 0, totalTokens: 1203 },
      };
      return (async function* () {
        yield { type: "start", partial: { role: "assistant", content: [] } };
        yield delta;
        yield { type: "error", reason: "error", error: failed };
      })();
    };
    modelRuntime.registerNativeProvider(provider);
    const model = modelRuntime.getModels().find((entry) => entry.provider === "xai") ?? modelRuntime.getModel("xai", "grok-4.7");
    const result = await modelRuntime.streamSimple(model, { messages: [] }, { sessionId: "affinity-1" }).result();
    return { result, hits };
  };

  const thinking = await run({ type: "thinking_delta", delta: "생각" });
  assert.equal(thinking.result.errorMessage, "terminated");
  assert.deepEqual(thinking.result.content, [{ type: "thinking", thinking: "생각" }], "사고와 usage 가 빈 메시지로 바뀌지 않는다");
  assert.equal(thinking.result.usage.input, 1200);
  assert.equal(isRetryableAssistantError(thinking.result), true);
  assert.equal(thinking.hits.length, 1);

  const text = await run({ type: "text_delta", delta: "안녕" });
  assert.match(text.result.errorMessage, /no-turn-retry:terminated$/);
  assert.equal(isRetryableAssistantError(text.result), false);
});

test("coding-agent runtime-pool import is package-relative", () => {
  const text = readFileSync(join(runtime.codingAgentDir, "dist/core/model-runtime.js"), "utf8");
  assert.match(text, /from "\.\.\/rubato-features\/providers\/auth-pool\/runtime-pool\.mjs"/);
  assert.doesNotMatch(text, /node_modules\/@earendil-works\/pi-ai/);
});

test("staged pool helpers match the source copies", () => {
  assert.equal(typeof poolSlots.appendLoginSlot, "function");
  assert.equal(typeof poolSlots.mergeRefreshed, "function");
  assert.equal(typeof poolSlots.mergeRefreshedSlot, "function");
});
import { listRotationSlots } from "./auth-pool/rotation-stream.mjs";
import { CredentialSlotRepository } from "./auth-pool/state-store.mjs";

test("anthropic stored oauth plus setup-token are both rotation slots", async () => {
  const slots = await listRotationSlots({
    providerId: "anthropic",
    credential: {
      type: "oauth",
      access: "oauth-access",
      refresh: "oauth-refresh",
      expires: Date.now() + 60_000,
      accounts: [
        { name: "default", source: "login", access: "oauth-access", refresh: "oauth-refresh", expires: Date.now() + 60_000 },
      ],
    },
    env: () => undefined,
    repository: new CredentialSlotRepository(),
    discoverExtraSlots: async () => [{
      name: "setup-token",
      lane: "setup-token",
      envVarName: "claude-setup-token",
      key: "sk-ant-oat-test",
      source: "setup-token",
    }],
  });
  assert.deepEqual(slots.map((slot) => `${slot.lane}:${slot.name}`), ["stored:default", "setup-token:setup-token"]);
});

test("anthropic stored oauth plus setup-token are both rotation slots", async () => {
  const slots = await listRotationSlots({
    providerId: "anthropic",
    credential: {
      type: "oauth",
      access: "oauth-access",
      refresh: "oauth-refresh",
      expires: Date.now() + 60_000,
      accounts: [
        { name: "default", source: "login", access: "oauth-access", refresh: "oauth-refresh", expires: Date.now() + 60_000 },
      ],
    },
    env: () => undefined,
    repository: new CredentialSlotRepository(),
    discoverExtraSlots: async () => [{
      name: "setup-token",
      lane: "setup-token",
      envVarName: "claude-setup-token",
      key: "sk-ant-oat-test",
      source: "setup-token",
    }],
  });
  assert.deepEqual(slots.map((slot) => `${slot.lane}:${slot.name}`), ["stored:default", "setup-token:setup-token"]);
});

test("a switched-off provider leaves the available list but keeps its auth and its models by id", async () => {
  const { modelRuntime } = await createPooledRuntime({
    xai: { type: "api_key", key: "xai-key" },
    anthropic: { type: "api_key", key: "anthropic-key" },
  });
  const home = mkdtempSync(join(scratchRoot, "switch-home-"));
  mkdirSync(join(home, ".rubato"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const providersOf = (models) => [...new Set(models.map((model) => model.provider))].sort();
    const before = providersOf(await modelRuntime.getAvailable());
    assert.ok(before.includes("xai") && before.includes("anthropic"), `both providers start available: ${before}`);

    writeFileSync(join(home, ".rubato", "rubato.jsonc"), '{ "providers": { "disabled": ["xai"] } }\n');
    assert.ok(!providersOf(modelRuntime.getAvailableSnapshot()).includes("xai"), "the snapshot every picker reads drops xai");
    assert.ok(providersOf(modelRuntime.getAvailableSnapshot()).includes("anthropic"));
    assert.deepEqual(await modelRuntime.getAvailable("xai"), []);
    assert.ok(modelRuntime.getModel("xai", "grok-4.7"), "a session already on the model still resolves it");
    assert.equal(modelRuntime.hasConfiguredAuth("xai"), true, "auth stays");

    writeFileSync(join(home, ".rubato", "rubato.jsonc"), "{}\n");
    assert.ok(providersOf(modelRuntime.getAvailableSnapshot()).includes("xai"), "switching it back on brings it back");
  } finally {
    process.env.HOME = previousHome;
  }
});

test("cancellation during a locked OAuth refresh still saves the rotated slot and keeps siblings", async () => {
  const { refreshStoredOAuthCredential } = await import(pathToFileURL(join(piAiRoot, "dist/auth/resolve.js")).href);
  const controller = new AbortController();
  let current = appendLoginSlot(
    { type: "oauth", access: "first", refresh: "r1", expires: 1 },
    { type: "oauth", access: "second", refresh: "r2", expires: 1 },
  );
  const credentials = { async modify(_id, update, { signal }) {
    const next = await update(current);
    signal.throwIfAborted();
    current = next ?? current;
    return current;
  } };
  const oauth = { async refresh(slot, signal) {
    assert.equal(slot.refresh, "r2");
    controller.abort();
    signal.throwIfAborted();
    return { ...slot, access: "next", refresh: "r3", expires: 100 };
  } };
  const result = await refreshStoredOAuthCredential(credentials, "test", oauth, () => true, controller.signal, "sub");
  assert.equal(result.refresh, "r3");
  assert.equal(projectSlot(current, "sub").refresh, "r3");
  assert.equal(projectSlot(current, "default").refresh, "r1");
});
