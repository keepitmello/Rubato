import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import {
  anthropicUsageWindows as observedAnthropicWindows,
  createUsageObserver,
  readObservedUsage,
} from "../pi-runtime/features/providers/auth-pool/usage-observed.mjs";
import {
  ANTHROPIC_USAGE_MAX_AGE_MS,
  formatUsageOneLine,
  formatUsageText,
  recommendLeadPools,
  anthropicUsageWindows,
  codexUsageWindows,
  collectUsage,
  cursorUsageWindows,
  grokUsageWindows,
} from "./rubato-usage.mjs";
import { usageJson } from "./rubato-auth.mjs";
import { recordGeminiRequest } from "../rubato-pi/src/gemini-request-count.mjs";

const scratch = mkdtempSync(join(tmpdir(), "rubato-usage-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const NOW = Date.parse("2026-10-17T18:00:00Z");

// What Anthropic sent with a real reply on a setup-token account (2026-10-17).
const REPLY_HEADERS = {
  "anthropic-ratelimit-unified-5h-status": "allowed",
  "anthropic-ratelimit-unified-5h-utilization": "0.5",
  "anthropic-ratelimit-unified-5h-reset": "1792267200",
  "anthropic-ratelimit-unified-7d-utilization": "0.72",
  "anthropic-ratelimit-unified-7d-reset": "1792404000",
  "anthropic-ratelimit-unified-reset": "1792267200",
  "anthropic-ratelimit-unified-fallback-percentage": "0.5",
};

test("reply headers become the same windows the usage endpoint names", () => {
  assert.deepEqual(observedAnthropicWindows(new Headers(REPLY_HEADERS)), [
    { id: "five_hour", kind: "session", label: "Session", windowDurationMins: 300, usedPercent: 50, resetsAt: "2026-10-17T20:00:00.000Z" },
    { id: "seven_day", kind: "weekly", label: "Weekly", windowDurationMins: 10080, usedPercent: 72, resetsAt: "2026-10-19T10:00:00.000Z" },
  ]);
  assert.equal(observedAnthropicWindows(new Headers({ "content-type": "text/event-stream" })), undefined);
  const scoped = observedAnthropicWindows({ "anthropic-ratelimit-unified-7d_opus-utilization": "0.25" });
  assert.deepEqual(scoped.map((window) => [window.id, window.label, window.usedPercent]), [["seven_day_opus", "Weekly · Opus", 25]]);
});

test("the observer files a reply under its account and skips repeats within the interval", () => {
  const path = join(scratch, "observer", "usage-observed.json");
  let now = NOW;
  const observe = createUsageObserver({ path, now: () => now });
  observe("anthropic", "setup-token", new Headers(REPLY_HEADERS));
  const first = readObservedUsage(path).accounts["anthropic/setup-token"];
  assert.equal(first.observedAt, "2026-10-17T18:00:00.000Z");
  assert.equal(first.windows[0].usedPercent, 50);

  now += 5_000;
  observe("anthropic", "setup-token", new Headers({ ...REPLY_HEADERS, "anthropic-ratelimit-unified-5h-utilization": "0.6" }));
  assert.equal(readObservedUsage(path).accounts["anthropic/setup-token"].windows[0].usedPercent, 50, "same resets, too soon: no write");

  now += 30_000;
  observe("anthropic", "setup-token", new Headers({ ...REPLY_HEADERS, "anthropic-ratelimit-unified-5h-utilization": "0.6" }));
  assert.equal(readObservedUsage(path).accounts["anthropic/setup-token"].windows[0].usedPercent, 60);

  observe("anthropic", "login-2", new Headers({ ...REPLY_HEADERS, "anthropic-ratelimit-unified-5h-utilization": "0.02" }));
  observe("xai", "default", new Headers(REPLY_HEADERS));
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, "utf8")).accounts).sort(), ["anthropic/login-2", "anthropic/setup-token"]);
});

test("provider answers map to windows the Usage page draws", () => {
  assert.deepEqual(codexUsageWindows({
    plan_type: "pro",
    rate_limit: {
      primary_window: { used_percent: 62, limit_window_seconds: 604800, reset_at: 1792651174 },
      secondary_window: null,
    },
  }), [{ id: "primary", kind: "weekly", label: "Weekly", usedPercent: 62, windowDurationMins: 10080, resetsAt: "2026-10-22T06:39:34.000Z" }]);

  assert.deepEqual(anthropicUsageWindows({
    five_hour: { utilization: 2.0, resets_at: "2026-10-17T20:59:59.830584+00:00" },
    seven_day: { utilization: 13.0, resets_at: "2026-10-22T08:59:59.830604+00:00" },
    seven_day_opus: null,
    tangelo: { utilization: 99 },
  }).map((window) => [window.id, window.usedPercent, window.resetsAt]), [
    ["five_hour", 2, "2026-10-17T20:59:59.830Z"],
    ["seven_day", 13, "2026-10-22T08:59:59.830Z"],
  ]);

  assert.deepEqual(cursorUsageWindows({
    billingCycleEnd: "1794846840000",
    planUsage: { totalPercentUsed: 0.08, autoPercentUsed: 0.06, apiPercentUsed: 0.74 },
  }).map((window) => [window.id, window.label, window.kind]), [
    ["totalPercentUsed", "Overall", "monthly"],
    ["autoPercentUsed", "Cursor Models", "monthly"],
    ["apiPercentUsed", "Other Models", "monthly"],
  ]);

  assert.deepEqual(grokUsageWindows({
    config: { creditUsagePercent: 5, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2026-10-23T21:06:17.270640+00:00" } },
  }), [{ id: "subscription", kind: "weekly", label: "Weekly", usedPercent: 5, resetsAt: "2026-10-23T21:06:17.270Z" }]);
  assert.deepEqual(grokUsageWindows({
    config: { creditUsagePercent: 6, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-11-20T21:06:17.270640+00:00", end: "2026-11-27T21:06:17.270640+00:00" } },
  })[0].windowDurationMins, 10080, "a period with a start reports its length");
  assert.deepEqual(grokUsageWindows({ config: {} }), []);
});

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), authorization: init?.headers?.authorization, userAgent: init?.headers?.["user-agent"] });
    const route = routes[String(url)];
    if (!route) return new Response("", { status: 404 });
    const { status = 200, body } = typeof route === "function" ? route(init) : route;
    return new Response(JSON.stringify(body ?? {}), { status });
  };
  return { fetchImpl, calls };
}

const PROVIDERS = [
  { id: "openai-codex", label: "Codex" },
  { id: "anthropic", label: "Anthropic" },
  { id: "opengateway", label: "OpenGateway" },
];

test("every account gets its own row; setup-token reads its last reply, failures say why", async () => {
  const credentials = {
    "openai-codex": { type: "oauth", access: "codex-access", refresh: "r", expires: NOW + 3_600_000 },
    anthropic: {
      type: "oauth",
      access: "oauth-a",
      refresh: "r",
      expires: NOW + 3_600_000,
      accounts: [
        { name: "default", source: "login", access: "oauth-a", refresh: "r", expires: NOW + 3_600_000 },
        { name: "login-2", source: "login", access: "oauth-b", refresh: "r", expires: NOW + 3_600_000 },
      ],
    },
    opengateway: { type: "api_key", key: "og" },
  };
  const accounts = {
    "openai-codex": [{ name: "default", source: "login" }],
    anthropic: [
      { name: "default", source: "login" },
      { name: "login-2", source: "login" },
      { name: "setup-token", source: "setup-token" },
      { name: "ANTHROPIC_API_KEY", source: "env" },
    ],
    opengateway: [{ name: "default", source: "login" }],
  };
  const { fetchImpl, calls } = fakeFetch({
    "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits": {
      body: { available_count: 3, credits: [
        { status: "available", expires_at: "2026-12-12T22:26:47Z" },
        { status: "available", expires_at: "2026-11-30T19:58:34Z" },
        { status: "redeemed", expires_at: "2026-11-20T00:00:00Z" },
        { status: "available", is_supported_by_plan: false, expires_at: "2026-12-01T00:00:00Z" },
      ] },
    },
    "https://chatgpt.com/backend-api/wham/usage": {
      body: { email: "me@example.com", plan_type: "pro", rate_limit: { primary_window: { used_percent: 62, limit_window_seconds: 604800, reset_at: 1792651174 } }, rate_limit_reset_credits: { available_count: 3, applicable_available_count: 0 } },
    },
    "https://api.anthropic.com/api/oauth/usage": () => {
      throw new Error("Anthropic OAuth usage endpoint must never be called");
    },
  });
  const observed = {
    version: 1,
    accounts: {
      "anthropic/default": { observedAt: "2026-10-17T17:58:00.000Z", windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 2 }] },
      "anthropic/setup-token": { observedAt: "2026-10-17T17:55:00.000Z", windows: observedAnthropicWindows(new Headers(REPLY_HEADERS)) },
    },
  };
  const { accounts: rows } = await collectUsage({
    providers: PROVIDERS,
    accountsOf: async (id) => accounts[id] ?? [],
    credentialOf: async (id) => credentials[id],
    slotOf: (credential, name) => credential?.accounts?.find((slot) => slot.name === name) ?? (name === "default" ? credential : undefined),
    observed,
    fetchImpl,
    now: () => NOW,
  });

  const byAccount = Object.fromEntries(rows.map((row) => [`${row.provider}/${row.account}`, row]));
  assert.deepEqual(Object.keys(byAccount), [
    "openai-codex/default",
    "anthropic/default",
    "anthropic/login-2",
    "anthropic/setup-token",
  ], "an env API key and a provider with no subscription reader get no row");
  assert.equal(byAccount["openai-codex/default"].email, "me@example.com");
  assert.equal(byAccount["openai-codex/default"].plan, "ChatGPT Pro");
  assert.deepEqual(byAccount["openai-codex/default"].resetCredits, [
    { expiresAt: "2026-11-30T19:58:34.000Z" },
    { expiresAt: "2026-12-12T22:26:47.000Z" },
  ], "usable reset passes ride on the account row, soonest expiry first");
  assert.equal(byAccount["anthropic/default"].usageLimits.windows[0].usedPercent, 2);
  assert.equal(byAccount["anthropic/default"].usageLimits.checkedAt, "2026-10-17T17:58:00.000Z");

  const unobserved = byAccount["anthropic/login-2"].usageLimits;
  assert.deepEqual(unobserved.windows, []);
  assert.equal(unobserved.unavailable.reason, "probeFailed");
  assert.match(unobserved.unavailable.message, /No reply from this account yet/);

  const setupToken = byAccount["anthropic/setup-token"].usageLimits;
  assert.equal(setupToken.checkedAt, "2026-10-17T17:55:00.000Z", "a reply's reading is as old as the reply");
  assert.deepEqual(setupToken.windows.map((window) => window.usedPercent), [50, 72]);
  assert.equal(calls.filter((call) => call.url.includes("anthropic")).length, 0, "no Anthropic account calls the OAuth usage endpoint");
});

test("rows name each account's lane and list the main account before the sub", async () => {
  const observed = { version: 1, accounts: {} };
  const { accounts: rows } = await collectUsage({
    providers: PROVIDERS,
    accountsOf: async (id) => id === "anthropic"
      ? [{ name: "default", source: "login", modelSuffix: "-sub" }, { name: "setup-token", source: "setup-token", modelSuffix: "" }]
      : [],
    credentialOf: async () => undefined,
    slotOf: () => undefined,
    observed,
    fetchImpl: async () => new Response("{}", { status: 404 }),
    now: () => NOW,
  });
  assert.deepEqual(rows.map((row) => [row.account, row.modelSuffix]), [["setup-token", ""], ["default", "-sub"]]);
});

test("an OAuth account reads its last reply headers passively without probing the usage endpoint", async () => {
  const { fetchImpl, calls } = fakeFetch({
    "https://api.anthropic.com/api/oauth/usage": () => { throw new Error("must not call"); },
  });
  const { accounts: rows } = await collectUsage({
    providers: [{ id: "anthropic", label: "Anthropic" }],
    accountsOf: async () => [{ name: "login-2", source: "login" }],
    credentialOf: async () => ({ type: "oauth", accounts: [{ name: "login-2", access: "oauth-b" }] }),
    slotOf: (credential, name) => credential.accounts.find((slot) => slot.name === name),
    observed: { accounts: { "anthropic/login-2": { observedAt: "2026-10-17T17:00:00.000Z", windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 3 }] } } },
    fetchImpl,
    now: () => NOW,
  });
  assert.equal(rows[0].usageLimits.unavailable, undefined);
  assert.equal(rows[0].usageLimits.windows[0].usedPercent, 3);
  assert.equal(rows[0].usageLimits.checkedAt, "2026-10-17T17:00:00.000Z");
  assert.equal(calls.length, 0);
});

test("an OAuth account never probes the usage endpoint even when the last observed reply is older than 5m", async () => {
  const observedPath = join(scratch, "anthropic-shared-cache", "usage-observed.json");
  let now = NOW;
  const { fetchImpl, calls } = fakeFetch({
    "https://api.anthropic.com/api/oauth/usage": {
      body: { five_hour: { utilization: 17, resets_at: "2026-10-17T21:00:00Z" } },
    },
  });
  const run = (observed) => collectUsage({
    providers: [{ id: "anthropic", label: "Anthropic" }],
    accountsOf: async () => [{ name: "default", source: "login" }],
    credentialOf: async () => ({ type: "oauth", accounts: [{ name: "default", access: "oauth-a" }] }),
    slotOf: (credential, name) => credential.accounts.find((slot) => slot.name === name),
    observed,
    observedPath,
    fetchImpl,
    now: () => now,
  });

  // Fresh real-call observation (< 5m): skips the OAuth usage endpoint completely.
  const freshReplyAt = new Date(now - ANTHROPIC_USAGE_MAX_AGE_MS + 30_000).toISOString();
  const first = await run({
    accounts: { "anthropic/default": { observedAt: freshReplyAt, windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 41 }] } },
  });
  assert.equal(calls.length, 0, "fresh observation must not hit the OAuth usage endpoint");
  assert.equal(first.accounts[0].usageLimits.windows[0].usedPercent, 41);
  assert.equal(first.accounts[0].usageLimits.checkedAt, freshReplyAt);

  // Stale observation (>= 5m): still returns the last observed reply without calling the usage endpoint.
  const staleReplyAt = new Date(now - ANTHROPIC_USAGE_MAX_AGE_MS - 1_000).toISOString();
  const second = await run({
    accounts: { "anthropic/default": { observedAt: staleReplyAt, windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 41 }] } },
  });
  assert.equal(calls.length, 0, "stale observation must not trigger background OAuth usage probes");
  assert.equal(second.accounts[0].usageLimits.windows[0].usedPercent, 41);
  assert.equal(second.accounts[0].usageLimits.checkedAt, staleReplyAt);

  // No observation yet: waits for the next real call instead of probing.
  const third = await run({ accounts: {} });
  assert.equal(calls.length, 0);
  assert.equal(third.accounts[0].usageLimits.unavailable?.reason, "probeFailed");
});

test("direct google-antigravity usage is disconnected and makes no requests", async () => {
  const { fetchImpl, calls } = fakeFetch({});
  const credential = { type: "oauth", access: "stale", refresh: "keep", expires: NOW - 1, env: { RUBATO_ANTIGRAVITY_PROJECT: "p" } };
  const { accounts: rows } = await collectUsage({
    providers: [{ id: "google-antigravity", label: "Antigravity" }],
    accountsOf: async () => [{ name: "default", source: "login" }],
    credentialOf: async () => credential,
    slotOf: (value) => value,
    observed: { accounts: {} },
    fetchImpl,
    now: () => NOW,
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(rows, []);
});

test("usageJson asks agy for each Antigravity login, never Google directly", async () => {
  // Antigravity Terms §6(a): agy's OAuth login is not used outside agy, so agy reads it.
  const home = join(scratch, "agy-home");
  const state = join(home, ".rubato", "t3-home", "userdata");
  const agy = (displayName, owner) => ({
    driver: "antigravity", displayName, enabled: true, config: { authMethod: "oauth-personal", binaryPath: "/opt/agy" },
    environment: [
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead" },
      { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1" },
      ...(owner ? [{ name: "RUBATO_LOCAL_AGY_LOGIN", value: owner }] : []),
    ],
  });
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "settings.json"), JSON.stringify({
    providerInstances: { "agy-main": agy("main"), "agy-sub": agy("sub"), "agy-sub-helena": agy("헬레나", "agy-sub") },
  }));
  const profileOf = (id) => join(state, "providers", "antigravity", createHash("sha256").update(id).digest("hex"));
  const asked = [];
  const readAgy = async (input) => {
    asked.push(input);
    return { checkedAt: new Date(NOW).toISOString(), windows: [{ id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 40 }] };
  };
  const { fetchImpl, calls } = fakeFetch({});
  const result = await usageJson({ env: { HOME: home }, home, credentials: { read: async () => undefined } }, {
    providers: [], fetchImpl, now: () => NOW, readAgy,
  });
  assert.deepEqual(calls, []);
  // The alias shares its owner's login, so it is not read again.
  assert.deepEqual(asked, [
    { profileDirectory: profileOf("agy-main"), executable: "/opt/agy" },
    { profileDirectory: profileOf("agy-sub"), executable: "/opt/agy" },
  ]);
  assert.deepEqual(result.accounts.map((row) => [row.provider, row.account, row.accountLabel, row.usageLimits.windows[0].usedPercent]), [
    ["google-antigravity", "agy-main", "main", 40],
    ["google-antigravity", "agy-sub", "sub", 40],
  ]);
});

test("without T3 logins, the agy login on this machine is one row, and none when signed out", async () => {
  const input = (usage) => ({
    providers: [], accountsOf: async () => [], credentialOf: async () => undefined, slotOf: () => undefined,
    observed: { accounts: {} }, now: () => NOW, readAgy: async () => usage,
  });
  const signedIn = { checkedAt: new Date(NOW).toISOString(), windows: [{ id: "gemini-weekly", label: "Gemini · Weekly", kind: "weekly", usedPercent: 55 }] };
  assert.deepEqual((await collectUsage(input(signedIn))).accounts.map((row) => [row.provider, row.account]), [["google-antigravity", "agy"]]);
  const signedOut = { checkedAt: signedIn.checkedAt, windows: [], unavailable: { reason: "unsupported", message: "Sign in with Google to see Antigravity limits." } };
  assert.deepEqual((await collectUsage(input(signedOut))).accounts, []);
});

test("usageJson reads accounts and observations from the agent directory", async () => {
  const home = join(scratch, "home");
  const agentDir = join(home, ".rubato-pi", "agent");
  const observe = createUsageObserver({ path: join(agentDir, "usage-observed.json"), now: () => NOW });
  observe("anthropic", "setup-token", new Headers(REPLY_HEADERS));
  const { fetchImpl } = fakeFetch({});
  const result = await usageJson({
    env: { HOME: home, RUBATO_PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_DIR: agentDir },
    home,
    credentials: { read: async () => undefined },
  }, {
    providers: [{ id: "anthropic", label: "Anthropic" }],
    accountsOf: async () => [{ name: "setup-token", source: "setup-token" }],
    fetchImpl,
  });
  assert.deepEqual(result.accounts.map((row) => [row.account, row.usageLimits.windows.length]), [["setup-token", 2]]);
});

test("Gemini API is removed from usage collection", async () => {
  const home = join(scratch, "gemini-home");
  const agentDir = join(home, ".rubato-pi", "agent");
  for (let index = 0; index < 3; index += 1) recordGeminiRequest(join(agentDir, "gemini-requests.json"), "gemini-4-hydrogen", NOW);
  const result = await usageJson({
    env: { HOME: home, RUBATO_PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_DIR: agentDir },
    home,
    credentials: { read: async () => undefined },
  }, {
    providers: [{ id: "google", label: "Gemini API" }],
    accountsOf: async () => [{ name: "keychain", source: "gemini Keychain" }],
    now: () => NOW,
  });
  assert.equal(result.accounts.length, 0);
});

test("the text view says what is left, when it resets, and when each reset pass expires", () => {
  const text = formatUsageText({ accounts: [
    { provider: "openai-codex", providerLabel: "Codex", account: "default", modelSuffix: "",
      resetCredits: [{ expiresAt: "2026-11-30T19:58:34Z" }],
      usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 92.6, resetsAt: "2026-11-29T08:26:08Z" }] } },
    { provider: "anthropic", providerLabel: "Anthropic", account: "setup-token", modelSuffix: "",
      usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 7 }] } },
    { provider: "anthropic", providerLabel: "Anthropic", account: "default", modelSuffix: "-sub",
      usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 99 }] } },
  ] }, { timeZone: "Asia/Seoul" });
  assert.match(text, /^Codex: weekly 7% left \(resets 11-29 17:26\) \+ 1 reset pass of 100% each, .*expire 12-01 04:58/m);
  assert.match(text, /^Anthropic main: weekly 93% left$/m);
  assert.match(text, /^Anthropic sub: weekly 1% left$/m);
  assert.match(text, /Anthropic weekly, all accounts: 94% left of 200%/);
});

test("formatUsageOneLine summarizes Anthropic main/sub, Codex + passes, and Neon weekly/5h", () => {
  const now = Date.parse("2026-11-26T00:00:00Z");
  const line = formatUsageOneLine({ accounts: [
    { provider: "anthropic", providerLabel: "Anthropic", account: "setup-token", modelSuffix: "",
      usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 50, resetsAt: "2026-11-30T10:00:00Z" }] } },
    { provider: "anthropic", providerLabel: "Anthropic", account: "default", modelSuffix: "-sub",
      usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 39, resetsAt: "2026-12-01T10:00:00Z" }] } },
    { provider: "openai-codex", providerLabel: "Codex", account: "default", modelSuffix: "",
      resetCredits: [{ expiresAt: "2026-12-01T22:31:00Z" }, { expiresAt: "2026-12-12T22:26:00Z" }],
      usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 12, resetsAt: "2026-11-30T20:10:00Z" }] } },
    { provider: "google-antigravity", providerLabel: "Antigravity (agy)", account: "agy",
      usageLimits: { windows: [
        { label: "Gemini 4 Argon · Weekly", kind: "weekly", usedPercent: 1 },
        { label: "Gemini · Weekly", kind: "weekly", usedPercent: 49, resetsAt: "2026-12-01T09:18:00Z" },
        { label: "Gemini · 5-hour", kind: "session", usedPercent: 23, resetsAt: "2026-11-26T13:52:00Z" },
        { label: "Claude & GPT (shared) · Weekly", kind: "weekly", usedPercent: 4 },
      ] } },
    { provider: "google-antigravity", providerLabel: "Antigravity (agy)", account: "agy-sub", accountLabel: "sub",
      usageLimits: { windows: [
        { label: "Gemini · Weekly", kind: "weekly", usedPercent: 100, resetsAt: "2026-12-01T09:18:00Z" },
      ] } },
    { provider: "xai", providerLabel: "xAI", account: "default", modelSuffix: "",
      usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 70 }] } },
  ] }, { timeZone: "Asia/Seoul", now });
  assert.equal(
    line,
    "Recommend: Claude (11.3%/d, -13%) > Neon (9.5%/d, -26%) | Claude 50% (11-30) · sub 61% | Codex 88% +2p | Neon 51% (12-01) · 5h 77%",
  );
  assert.equal(formatUsageOneLine({ accounts: [] }), "");
});

test("recommendLeadPools prefers better daily headroom and pace over raw remaining percent", () => {
  // Claude main: 90% left, resets in 6d 11h (~3% deficit); Neon main: 82% left, resets in 5d 14h (on pace).
  const now = Date.parse("2026-12-01T00:00:00Z");
  const hour = 3_600_000;
  const usage = {
    accounts: [
      { provider: "anthropic", account: "main", modelSuffix: "",
        usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 10, resetsAt: new Date(now + (6 * 24 + 11) * hour).toISOString() }] } },
      { provider: "anthropic", account: "sub", modelSuffix: "-sub",
        usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 100, resetsAt: new Date(now + 12 * hour).toISOString() }] } },
      { provider: "google-antigravity", account: "agy-main", accountLabel: "main",
        usageLimits: { windows: [{ label: "Gemini · Weekly", kind: "weekly", usedPercent: 18, resetsAt: new Date(now + (5 * 24 + 14) * hour).toISOString() }] } },
      { provider: "google-antigravity", account: "agy-sub", accountLabel: "sub",
        usageLimits: { windows: [{ label: "Gemini · Weekly", kind: "weekly", usedPercent: 0, resetsAt: new Date(now + 24 * hour).toISOString() }] } },
    ],
  };
  const ranked = recommendLeadPools(usage, { now });
  assert.deepEqual(ranked.map((r) => r.label), ["Neon", "Claude"]);
  const oneLine = formatUsageOneLine(usage, { timeZone: "Asia/Seoul", now });
  assert.match(oneLine, /^Recommend: Neon \(14\.7%\/d, \+2%\) > Claude \(13\.9%\/d, -2%\) \|/);
  assert.doesNotMatch(oneLine, /agy-sub|Neon sub/);
  const text = formatUsageText(usage, { timeZone: "Asia/Seoul", now });
  assert.match(text, /^Recommended lead: Neon \(14\.7%\/d, \+2%\) > Claude \(13\.9%\/d, -2%\)$/m);
});

test("recommendLeadPools falls back to Claude sub only when primary accounts are out, and demotes low 5h session", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const day = 24 * 3_600_000;
  const lowSession = recommendLeadPools({
    accounts: [
      { provider: "anthropic", account: "main", modelSuffix: "",
        usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 50, resetsAt: new Date(now + 5 * day).toISOString() }] } },
      { provider: "google-antigravity", account: "agy-main", accountLabel: "main",
        usageLimits: { windows: [
          { label: "Gemini · Weekly", kind: "weekly", usedPercent: 10, resetsAt: new Date(now + 3 * day).toISOString() },
          { label: "Gemini · 5-hour", kind: "session", usedPercent: 90 },
        ] } },
    ],
  }, { now });
  assert.deepEqual(lowSession.map((r) => r.label), ["Claude", "Neon"]);

  const subFallback = recommendLeadPools({
    accounts: [
      { provider: "anthropic", account: "main", modelSuffix: "",
        usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 100 }] } },
      { provider: "anthropic", account: "sub", modelSuffix: "-sub",
        usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 40 }] } },
      { provider: "google-antigravity", account: "agy-main", accountLabel: "main",
        usageLimits: { windows: [{ label: "Gemini · Weekly", kind: "weekly", usedPercent: 100 }] } },
    ],
  }, { now });
  assert.deepEqual(subFallback.map((r) => r.label), ["Claude sub"]);
});
