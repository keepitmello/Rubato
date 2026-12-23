import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  accountState,
  bestState,
  createCliInteraction,
  createFileCredentials,
  describeState,
  formatAllocationNow,
  handleAuthArgs,
  handleJsonArgs,
  main,
  printStatus,
  resolveLoginMethod,
  resolveLoginProvider,
  slotPresence,
  statusJson,
  storeApiKey,
  usageJson,
  writeSetupToken,
} from "./rubato-auth.mjs";
import { moveCursor, normalizeKey, renderMenu } from "./auth-menu.mjs";

/** 미리 정한 키를 차례로 내주는 읽개. TTY 없이 방향키 화면을 몰고 다닌다. */
function scriptedKeys(actions) {
  const queue = [...actions];
  return {
    next: async () => queue.shift() ?? "quit",
    suspend() {},
    resume() {},
    close() {},
  };
}

function tempHome() {
  return mkdtempSync(join(tmpdir(), "rubato-auth-"));
}

function isolatedEnv(dir, extra = {}) {
  return {
    HOME: dir,
    RUBATO_AUTH_PATH: join(dir, "auth.json"),
    RUBATO_AUTH_POOL_STATE: join(dir, "pool.json"),
    RUBATO_CLAUDE_ACCOUNT: "sub",
    RUBATO_CLAUDE_SETUP_TOKEN_FILE: join(dir, "missing-setup-token"),
    ...extra,
  };
}

function capture() {
  let out = "";
  return {
    stdout: { write(chunk) { out += chunk; } },
    text: () => out,
  };
}

test("login aliases map to engine provider ids", () => {
  assert.deepEqual(resolveLoginProvider("xai"), { id: "xai" });
  assert.deepEqual(resolveLoginProvider("grok"), { id: "xai" });
  assert.deepEqual(resolveLoginProvider("codex"), { id: "openai-codex" });
  assert.deepEqual(resolveLoginProvider("antigravity"), { error: "unknown", name: "antigravity" });
  assert.deepEqual(resolveLoginProvider("claude"), { id: "anthropic" });
  assert.deepEqual(resolveLoginProvider("anthropic"), { id: "anthropic" });
  assert.deepEqual(resolveLoginProvider("kiro"), { id: "kiro" });
  assert.deepEqual(resolveLoginProvider("opencode"), { id: "opencode" });
  assert.deepEqual(resolveLoginProvider("deepseek"), { id: "b-ai" });
  assert.deepEqual(resolveLoginProvider("b-ai"), { id: "b-ai" });
  assert.deepEqual(resolveLoginProvider("opengateway"), { id: "opengateway" });
  assert.deepEqual(resolveLoginMethod("opengateway"), { id: "api_key" });
  assert.deepEqual(resolveLoginProvider("nanogpt"), { id: "nanogpt" });
  assert.deepEqual(resolveLoginProvider("nano-gpt"), { id: "nanogpt" });
  assert.equal(resolveLoginProvider("nope").error, "unknown");
});

test("login methods follow each provider", () => {
  assert.deepEqual(resolveLoginMethod("anthropic"), { id: "oauth" });
  assert.deepEqual(resolveLoginMethod("anthropic", "token"), { id: "setup-token" });
  assert.deepEqual(resolveLoginMethod("anthropic", "oauth"), { id: "oauth" });
  assert.deepEqual(resolveLoginMethod("kiro"), { id: "api_key" });
  assert.deepEqual(resolveLoginMethod("b-ai"), { id: "api_key" });
  assert.deepEqual(resolveLoginMethod("xai", "key"), { id: "api_key" });
  assert.equal(resolveLoginMethod("openai-codex", "token").error, "method");
});

// 액세스 토큰 만료는 고장이 아니다. 런타임이 쓰기 직전에 갱신하므로 refresh 가
// 남아 있는 한 연결된 것이고, 갱신할 것이 없을 때만 재로그인을 말한다.
test("an expired access token with a refresh token still counts as connected", () => {
  const now = Date.now();
  assert.equal(slotPresence(undefined).ok, false);
  assert.equal(slotPresence({ access: "tok" }).state, "connected");
  assert.equal(slotPresence({ access: "tok", expires: now + 3_600_000 }).state, "connected");
  assert.equal(slotPresence({ access: "tok", expires: now - 86_400_000, refresh: "r" }).state, "connected");
  assert.equal(slotPresence({ access: "tok", expires: now - 1000 }).state, "stale");
});

// 회귀: pool 이 실제 호출에서 차단한 계정을 파일만 보고 "연결됨"으로 보여 줬다.
test("a pool block outranks a healthy-looking credential", () => {
  const slot = { access: "tok", refresh: "r", expires: Date.now() + 86_400_000 };
  assert.equal(accountState(slot, { source: "login" }), "connected");
  assert.equal(accountState(slot, { source: "login", blocked: true }), "blocked");
  assert.equal(bestState(["blocked", "connected"]), "connected");
  assert.equal(bestState(["blocked", "absent"]), "blocked");
  assert.equal(describeState("blocked"), "차단됨 · 재로그인 필요");
});

test("status lists every admitted provider and login hints", async () => {
  const dir = tempHome();
  const authPath = join(dir, "auth.json");
  writeFileSync(authPath, JSON.stringify({
    xai: { type: "oauth", access: "a", refresh: "r" },
    "openai-codex": {
      type: "oauth",
      access: "a",
      refresh: "r",
      accounts: [
        { name: "default", source: "login", access: "a", refresh: "r", expires: 0 },
        { name: "login-2", source: "login", access: "b", refresh: "r", expires: 0 },
      ],
    },
  }));
  const { stdout, text } = capture();
  await printStatus({
    stdout,
    env: isolatedEnv(dir, { RUBATO_AUTH_PATH: authPath }),
    home: dir,
  });
  const out = text();
  assert.match(out, /xAI/);
  assert.match(out, /Codex/);
  assert.match(out, /login-2/);
  assert.match(out, /Anthropic/);
  assert.match(out, /Kiro/);
  assert.match(out, /OpenCode/);
  assert.match(out, /DeepSeek/);
  assert.match(out, /rubato auth login anthropic oauth/);
  assert.match(out, /rubato auth login anthropic token/);
  assert.doesNotMatch(out, /senpi \/login/);
});

test("auth_url notification opens the browser with the URL", async () => {
  const opened = [];
  let out = "";
  const interaction = await createCliInteraction({
    stdout: { write(chunk) { out += chunk; } },
    stdin: new PassThrough(),
    openUrl: (url) => opened.push(url),
  });
  interaction.notify({ type: "auth_url", url: "https://example.test/oauth", instructions: "Continue in the browser" });
  assert.deepEqual(opened, ["https://example.test/oauth"]);
  assert.match(out, /https:\/\/example\.test\/oauth/);
});

test("writeSetupToken keeps the token out of auth.json", () => {
  const dir = tempHome();
  const env = { HOME: dir, RUBATO_CLAUDE_ACCOUNT: "work" };
  const path = writeSetupToken("sk-ant-oat-test-token", { env, home: dir });
  assert.match(path, /setup-token-work$/);
  assert.equal(readFileSync(path, "utf8").trim(), "sk-ant-oat-test-token");
  assert.equal(existsOrMissing(join(dir, "auth.json")), false);
});

test("storeApiKey appends another stored account", async () => {
  const dir = tempHome();
  const authPath = join(dir, "auth.json");
  const credentials = createFileCredentials(authPath);
  await storeApiKey(credentials, "kiro", "first-key");
  await storeApiKey(credentials, "kiro", "second-key");
  const stored = await credentials.read("kiro");
  assert.equal(stored.accounts.length, 2);
  assert.equal(stored.accounts[1].key, "second-key");
});

test("login deepseek key goes to the b-ai api_key method", async () => {
  const calls = [];
  const dir = tempHome();
  const ctx = {
    ...capture(),
    env: { HOME: dir, RUBATO_AUTH_PATH: join(dir, "auth.json") },
    home: dir,
    login: async (id, method) => { calls.push({ id, method }); },
  };
  assert.equal(await handleAuthArgs(["login", "deepseek", "key"], ctx), "ok");
  assert.deepEqual(calls, [{ id: "b-ai", method: "api_key" }]);
});

test("login opengateway key goes to the opengateway api_key method and stores it", async () => {
  const dir = tempHome();
  const authPath = join(dir, "auth.json");
  const ctx = {
    ...capture(),
    env: { HOME: dir, RUBATO_AUTH_PATH: authPath },
    home: dir,
    readLine: async () => "apik_test_key",
  };
  assert.equal(await handleAuthArgs(["login", "opengateway", "key"], ctx), "ok");
  const stored = JSON.parse(readFileSync(authPath, "utf8")).opengateway;
  assert.equal(stored.type, "api_key");
  assert.equal(stored.key, "apik_test_key");
});

test("login nanogpt key stores the key under the nanogpt provider", async () => {
  const dir = tempHome();
  const authPath = join(dir, "auth.json");
  const ctx = {
    ...capture(),
    env: { HOME: dir, RUBATO_AUTH_PATH: authPath },
    home: dir,
    readLine: async () => "nano_test_key",
  };
  assert.equal(await handleAuthArgs(["login", "nanogpt", "key"], ctx), "ok");
  const stored = JSON.parse(readFileSync(authPath, "utf8")).nanogpt;
  assert.equal(stored.type, "api_key");
  assert.equal(stored.key, "nano_test_key");
});

test("login anthropic oauth and token go through the same command", async () => {
  const calls = [];
  const dir = tempHome();
  const ctx = {
    ...capture(),
    env: { HOME: dir, RUBATO_AUTH_PATH: join(dir, "auth.json") },
    home: dir,
    login: async (id, method) => { calls.push({ id, method }); },
  };
  assert.equal(await handleAuthArgs(["login", "claude"], ctx), "ok");
  assert.equal(await handleAuthArgs(["add", "anthropic", "token"], ctx), "ok");
  assert.deepEqual(calls, [
    { id: "anthropic", method: "oauth" },
    { id: "anthropic", method: "setup-token" },
  ]);
});

test("pin and remove operate on stored oauth slots", async () => {
  const dir = tempHome();
  const authPath = join(dir, "auth.json");
  writeFileSync(authPath, JSON.stringify({
    "openai-codex": {
      type: "oauth",
      access: "a",
      refresh: "r",
      expires: 1,
      accounts: [
        { name: "default", source: "login", access: "a", refresh: "r", expires: 1 },
        { name: "login-2", source: "login", access: "b", refresh: "r", expires: 1 },
      ],
    },
  }));
  const ctx = {
    ...capture(),
    env: { HOME: dir, RUBATO_AUTH_PATH: authPath, RUBATO_AUTH_POOL_STATE: join(dir, "pool.json") },
    home: dir,
  };
  assert.equal(await handleAuthArgs(["pin", "codex", "login-2"], ctx), "ok");
  assert.equal(JSON.parse(readFileSync(authPath, "utf8"))["openai-codex"].pinned, "login-2");
  assert.equal(await handleAuthArgs(["remove", "codex", "login-2"], ctx), "ok");
  const after = JSON.parse(readFileSync(authPath, "utf8"))["openai-codex"];
  assert.equal(after.accounts.length, 1);
  assert.notEqual(after.pinned, "login-2");
});

test("setup-token is removable and deletes the token file without touching auth.json", async () => {
  const dir = tempHome();
  const env = isolatedEnv(dir);
  const tokenPath = writeSetupToken("sk-ant-oat-keep", { env, home: dir });
  env.RUBATO_CLAUDE_SETUP_TOKEN_FILE = tokenPath;
  const ctx = { ...capture(), env, home: dir };
  const before = await statusJson(ctx);
  const beforeAccount = before.providers.find((p) => p.id === "anthropic").accounts.find((a) => a.source === "setup-token");
  assert.equal(beforeAccount?.removable, true);
  assert.equal(await handleAuthArgs(["remove", "anthropic", "setup-token"], ctx), "ok");
  assert.equal(existsSync(tokenPath), false);
  assert.equal(existsSync(env.RUBATO_AUTH_PATH), false);
  const after = await statusJson(ctx);
  assert.equal(after.providers.find((p) => p.id === "anthropic").accounts.length, 0);
});

test("arrow keys alone reach a provider and start oauth", async () => {
  const dir = tempHome();
  const calls = [];
  const { stdout, text } = capture();
  await main([], {
    stdout,
    stdin: { isTTY: true },
    interactive: true,
    env: isolatedEnv(dir),
    home: dir,
    // Anthropic 까지 ↓×3, Enter 로 진입, 계정이 없으니 첫 항목이 "브라우저로 로그인".
    keys: scriptedKeys(["down", "down", "down", "enter", "enter", "quit", "quit"]),
    login: async (id, method) => { calls.push({ id, method }); },
  });
  assert.deepEqual(calls, [{ id: "anthropic", method: "oauth" }]);
  assert.match(text(), /Anthropic/);
  assert.match(text(), /브라우저로 로그인/);
});

test("number keys still jump straight to a provider", async () => {
  const dir = tempHome();
  const calls = [];
  const { stdout } = capture();
  await main([], {
    stdout,
    stdin: { isTTY: true },
    interactive: true,
    env: isolatedEnv(dir),
    home: dir,
    keys: scriptedKeys(["5", "enter", "quit", "quit"]),
    login: async (id, method) => { calls.push({ id, method }); },
  });
  assert.deepEqual(calls, [{ id: "kiro", method: "api_key" }]);
});

test("menu keys and rendering stay arrow-only", () => {
  assert.equal(normalizeKey("", { name: "up" }), "up");
  assert.equal(normalizeKey("\r", { name: "return" }), "enter");
  assert.equal(normalizeKey("", { name: "c", ctrl: true }), "quit");
  assert.equal(normalizeKey("z", { name: "z" }), undefined);
  const items = [{ label: "a", value: 1 }, { separator: true, label: "" }, { label: "b", value: 2 }];
  assert.equal(moveCursor(items, 0, 1), 2, "구분선은 건너뛴다");
  const lines = renderMenu({ title: "T", items, cursor: 2, hint: "h" });
  assert.match(lines.join("\n"), /❯/);
});

test("bare rubato auth is status-only when stdin is not a TTY", async () => {
  const dir = tempHome();
  const lines = [];
  const { stdout, text } = capture();
  await main([], {
    stdout,
    stdin: { isTTY: false },
    env: { HOME: dir, RUBATO_AUTH_PATH: join(dir, "auth.json") },
    home: dir,
    readLine: async () => {
      lines.push("read");
      return "q";
    },
  });
  assert.deepEqual(lines, []);
  assert.match(text(), /rubato auth/);
});

/** JSON 줄 계약을 몰고 다닌다: 이벤트가 올 때마다 `answer` 가 stdin 에 쓸 줄을 고른다. */
function jsonSession(answer) {
  const stdin = new PassThrough();
  const events = [];
  const stdout = {
    write(chunk) {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        const event = JSON.parse(line);
        events.push(event);
        const reply = answer(event);
        if (reply) setImmediate(() => stdin.write(`${JSON.stringify(reply)}\n`));
      }
    },
  };
  return { stdin, stdout, events };
}

test("status --json reports every provider with typed accounts", async () => {
  const dir = tempHome();
  const authPath = join(dir, "auth.json");
  writeFileSync(authPath, JSON.stringify({
    xai: { type: "oauth", access: "a", refresh: "r" },
    "b-ai": { type: "api_key", key: "k" },
  }));
  const { stdout, text } = capture();
  await main(["status", "--json"], { stdout, env: isolatedEnv(dir), home: dir });
  const status = JSON.parse(text());
  const byId = Object.fromEntries(status.providers.map((provider) => [provider.id, provider]));
  assert.equal(byId.xai.state, "connected");
  assert.equal(byId.xai.accounts[0].type, "oauth");
  assert.equal(byId["b-ai"].accounts[0].type, "api_key");
  assert.equal(byId.kiro.state, "absent");
  assert.deepEqual(byId.anthropic.methods, ["oauth", "setup-token"]);
  assert.match(status.setupToken.path, /missing-setup-token$/);
});

test("disable --json hides a provider without touching its login, and enable brings it back", async () => {
  const dir = tempHome();
  const authPath = join(dir, "auth.json");
  const auth = JSON.stringify({ xai: { type: "oauth", access: "a", refresh: "r" } });
  writeFileSync(authPath, auth);
  const run = async (...args) => {
    const { stdout, text } = capture();
    await main([...args, "--json"], { stdout, env: isolatedEnv(dir), home: dir });
    return JSON.parse(text().trim().split("\n").at(-1));
  };
  assert.deepEqual(await run("disable", "xai"), { ok: true, disabled: ["xai"] });
  const status = await run("status");
  const xai = status.providers.find((provider) => provider.id === "xai");
  assert.equal(xai.disabled, true);
  assert.equal(xai.state, "connected", "the login stays");
  assert.equal(readFileSync(authPath, "utf8"), auth, "auth.json is untouched");
  assert.equal(status.providers.find((provider) => provider.id === "anthropic").disabled, false);
  assert.deepEqual(await run("enable", "xai"), { ok: true, disabled: [] });
  assert.equal((await run("status")).providers.find((provider) => provider.id === "xai").disabled, false);
});

test("usageJson skips disabled providers so hidden logins do not probe or warn, and enable brings them back", async () => {
  const dir = tempHome();
  const env = isolatedEnv(dir);
  writeFileSync(join(dir, "auth.json"), JSON.stringify({
    cursor: { type: "oauth", access: "expired-cursor-token", refresh: "r" },
    "openai-codex": { type: "oauth", access: "codex-token", refresh: "r" },
  }));
  const run = async (...args) => {
    const { stdout, text } = capture();
    await main([...args, "--json"], { stdout, env, home: dir });
    return JSON.parse(text().trim().split("\n").at(-1));
  };
  const calledUrls = [];
  const fetchImpl = async (url) => {
    calledUrls.push(String(url));
    if (String(url).includes("cursor.sh")) return new Response("unauthorized", { status: 401 });
    if (String(url).includes("rate-limit-reset-credits")) return new Response(JSON.stringify({ reset_credits: [] }), { status: 200 });
    return new Response(JSON.stringify({
      plan_type: "plus",
      rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: 1796805000 } },
    }), { status: 200 });
  };

  await run("disable", "cursor");
  const hidden = await usageJson({ env, home: dir }, { fetchImpl, readAgyProfiles: async () => [] });
  assert.deepEqual(hidden.accounts.map((row) => row.provider), ["openai-codex"]);
  assert.equal(calledUrls.some((url) => url.includes("cursor.sh")), false, "disabled provider is not probed");

  await run("enable", "cursor");
  const shown = await usageJson({ env, home: dir }, { fetchImpl, readAgyProfiles: async () => [] });
  assert.deepEqual(shown.accounts.map((row) => row.provider), ["openai-codex", "cursor"]);
  assert.equal(shown.accounts.find((row) => row.provider === "cursor")?.usageLimits.unavailable?.reason, "probeFailed");
});

test("login --json asks for the key over the line contract and stores it", async () => {
  const dir = tempHome();
  const env = isolatedEnv(dir);
  const session = jsonSession((event) => (event.type === "prompt" ? { id: event.id, value: "kiro-key" } : undefined));
  await main(["login", "kiro", "key", "--json"], { ...session, env, home: dir });
  assert.equal(session.events[0].kind, "secret");
  assert.equal(session.events.at(-1).type, "done");
  assert.equal(JSON.parse(readFileSync(env.RUBATO_AUTH_PATH, "utf8")).kiro.key, "kiro-key");
});

test("login --json setup-token stays out of auth.json", async () => {
  const dir = tempHome();
  const env = isolatedEnv(dir, { RUBATO_CLAUDE_SETUP_TOKEN_FILE: join(dir, "token") });
  const session = jsonSession((event) => (event.type === "prompt" ? { id: event.id, value: "sk-ant-oat-gui" } : undefined));
  await main(["login", "claude", "token", "--json"], { ...session, env, home: dir });
  assert.equal(session.events.at(-1).type, "done");
  assert.equal(readFileSync(join(dir, "token"), "utf8").trim(), "sk-ant-oat-gui");
  assert.equal(existsOrMissing(env.RUBATO_AUTH_PATH), false);
});

test("login --json cancel and an empty answer both end as cancelled without a key", async () => {
  for (const reply of [{ type: "cancel" }, { value: "" }]) {
    const dir = tempHome();
    const env = isolatedEnv(dir);
    const session = jsonSession((event) => (event.type === "prompt" ? { id: event.id, ...reply } : undefined));
    assert.equal(await handleJsonArgs(["login", "deepseek", "key"], { ...session, env, home: dir }), "error");
    assert.equal(session.events.at(-1).type, "cancelled");
    assert.equal(existsOrMissing(env.RUBATO_AUTH_PATH), false);
  }
});

test("json errors come back as one object, not prose", async () => {
  const dir = tempHome();
  const { stdout, text } = capture();
  assert.equal(await handleJsonArgs(["remove", "kiro", "nope"], { stdout, env: isolatedEnv(dir), home: dir }), "error");
  assert.equal(JSON.parse(text()).error.code, "failed");
});

function existsOrMissing(path) {
  try {
    readFileSync(path);
    return true;
  } catch {
    return false;
  }
}

// ── Vertex: 자격증명이 auth.json 이 아니라 Keychain 서비스 vertex 에 산다 ─────────

const VERTEX_ACCOUNT_JSON = JSON.stringify({
  type: "service_account",
  project_id: "demo-project-123",
  private_key: "-----BEGIN PRIVATE KEY-----\nnot-a-key\n-----END PRIVATE KEY-----\n",
  client_email: "rubato@demo-project-123.iam.gserviceaccount.com",
});

/** 진짜 Keychain 을 건드리지 않는 가짜. */
function fakeVertexKeychain(initial) {
  const state = { value: initial, removed: 0 };
  return {
    state,
    read: async () => state.value,
    store: async (value) => { state.value = value; },
    remove: async () => { state.value = undefined; state.removed += 1; },
  };
}

test("vertex resolves from aliases and is a key provider", () => {
  assert.deepEqual(resolveLoginProvider("vertex"), { id: "google-vertex" });
  assert.deepEqual(resolveLoginProvider("google-vertex"), { id: "google-vertex" });
  assert.deepEqual(resolveLoginMethod("google-vertex", "key"), { id: "api_key" });
});

test("status reports vertex connected only when the Keychain holds a usable secret", async () => {
  const dir = tempHome();
  const row = async (secret) => {
    const body = await statusJson({ env: isolatedEnv(dir), home: dir, vertexKeychain: fakeVertexKeychain(secret) });
    return body.providers.find((provider) => provider.id === "google-vertex");
  };
  const connected = await row(VERTEX_ACCOUNT_JSON);
  assert.equal(connected.state, "connected");
  assert.deepEqual(connected.accounts.map((account) => [account.name, account.type, account.removable]), [["keychain", "api_key", true]]);
  assert.equal((await row("AQ.express-api-key")).state, "connected");
  assert.equal((await row(undefined)).state, "absent");
  // JSON 처럼 생겼지만 서비스 계정이 아닌 값은 키로 쓰이지 않으니 연결로 세지 않는다.
  assert.equal((await row('{"type":"authorized_user"}')).state, "absent");
});

test("login vertex key stores the secret in the Keychain, not in auth.json", async () => {
  const dir = tempHome();
  const keychain = fakeVertexKeychain(undefined);
  const ctx = { ...capture(), env: isolatedEnv(dir), home: dir, vertexKeychain: keychain, readLine: async () => VERTEX_ACCOUNT_JSON };
  assert.equal(await handleAuthArgs(["login", "vertex", "key"], ctx), "ok");
  assert.equal(keychain.state.value, VERTEX_ACCOUNT_JSON);
  assert.equal(existsSync(join(dir, "auth.json")), false, "no credential file is written");
});

test("login vertex key reads a service account key file when given its path", async () => {
  const dir = tempHome();
  const file = join(dir, "sa.json");
  writeFileSync(file, VERTEX_ACCOUNT_JSON);
  const keychain = fakeVertexKeychain(undefined);
  const ctx = { ...capture(), env: isolatedEnv(dir), home: dir, vertexKeychain: keychain, readLine: async () => file };
  assert.equal(await handleAuthArgs(["login", "vertex", "key"], ctx), "ok");
  assert.equal(keychain.state.value, VERTEX_ACCOUNT_JSON);
});

test("remove vertex clears the Keychain item; an unknown account is refused", async () => {
  const dir = tempHome();
  const keychain = fakeVertexKeychain(VERTEX_ACCOUNT_JSON);
  const ctx = { ...capture(), env: isolatedEnv(dir), home: dir, vertexKeychain: keychain };
  assert.equal(await handleAuthArgs(["remove", "vertex", "nope"], ctx), "error");
  assert.equal(keychain.state.removed, 0);
  assert.equal(await handleAuthArgs(["remove", "vertex", "keychain"], ctx), "ok");
  assert.equal(keychain.state.value, undefined);
});

test("storing a Vertex secret replaces old Keychain items and rejects unusable values", async () => {
  const { storeVertexKeychainSecret, VERTEX_KEYCHAIN_SERVICE } = await import("../rubato-pi/src/vertex-keychain.mjs");
  const calls = [];
  let items = 2;
  const execFileImpl = (_cmd, args, _opts, done) => {
    calls.push(args);
    if (args[0] === "delete-generic-password") {
      if (items > 0) { items -= 1; done(null); } else done(new Error("not found"));
      return;
    }
    done(null);
  };
  await assert.rejects(storeVertexKeychainSecret('{"type":"authorized_user"}', { execFileImpl }), /서비스 계정 JSON/);
  assert.equal(calls.length, 0, "an unusable value touches nothing");
  await storeVertexKeychainSecret(VERTEX_ACCOUNT_JSON, { execFileImpl });
  assert.deepEqual(calls.map((args) => args[0]), ["delete-generic-password", "delete-generic-password", "delete-generic-password", "add-generic-password"]);
  assert.deepEqual(calls.at(-1).slice(0, 5), ["add-generic-password", "-s", VERTEX_KEYCHAIN_SERVICE, "-a", "rubato"]);
  assert.equal(calls.at(-1).at(-1), VERTEX_ACCOUNT_JSON);
});

// ── Gemini API: 키가 Keychain 서비스 gemini 에 있으면 계정 하나로 보인다 ─────────

test("gemini api is removed from Rubato providers while vertex stays", async () => {
  assert.deepEqual(resolveLoginProvider("gemini"), { error: "unknown", name: "gemini" });
  const dir = tempHome();
  const ctx = { ...capture(), env: isolatedEnv(dir), home: dir };
  const ids = (await statusJson(ctx)).providers.map((provider) => provider.id);
  assert.equal(ids.includes("google"), false);
  assert.equal(ids.includes("google-vertex"), true);
});

test("check hands the provider refresh a real signal, renews the slot and lifts its block", async () => {
  const dir = tempHome();
  const env = isolatedEnv(dir);
  writeFileSync(env.RUBATO_AUTH_PATH, JSON.stringify({
    anthropic: {
      type: "api_key",
      key: "main-key",
      accounts: [
        { name: "default", source: "login", key: "main-key" },
        { name: "sub", source: "login", access: "a1", refresh: "r1", expires: Date.now() + 60_000 },
      ],
    },
  }));
  writeFileSync(env.RUBATO_AUTH_POOL_STATE, JSON.stringify({
    schemaVersion: 1,
    installationKey: "k",
    providers: { anthropic: { lanes: { stored: { slots: { sub: { failureCount: 2, blockReason: "auth_error" } } } } } },
  }));
  // Anthropic's refresh passes the signal straight to AbortSignal.any, which throws on undefined.
  const refresh = async (credential, signal) => {
    AbortSignal.any([signal]);
    assert.equal(credential.refresh, "r1");
    return { type: "oauth", access: "a2", refresh: "r2", expires: Date.now() + 120_000 };
  };
  const ctx = {
    ...capture(),
    env,
    home: dir,
    engineRuntime: async () => ({ runtime: { models: { providers: new Map([["anthropic", { auth: { oauth: { refresh } } }]]) } } }),
  };
  assert.equal(await handleAuthArgs(["check", "anthropic", "sub"], ctx), "ok", ctx.text());
  const sub = JSON.parse(readFileSync(env.RUBATO_AUTH_PATH, "utf8")).anthropic.accounts.find((slot) => slot.name === "sub");
  assert.equal(sub.refresh, "r2");
  const state = JSON.parse(readFileSync(env.RUBATO_AUTH_POOL_STATE, "utf8")).providers.anthropic.lanes.stored.slots.sub;
  assert.equal(state.blockReason, undefined);
  assert.equal(state.failureCount, 0);
});

test("auth usage ends with every seat from Settings › Models in quota-aware order when enabled", () => {
  const home = mkdtempSync(join(tmpdir(), "rubato-auth-alloc-"));
  const config = join(home, "agent-allocation.json");
  writeFileSync(config, JSON.stringify({ version: 1, considerQuota: true,
    seats: {
      leadMain: { usual: [{ model: "anthropic/claude-opus-5-5", effort: "high" }, { model: "agy/main/gemini-4-neon", effort: "medium" }], reserve: [] },
      leadLight: { usual: [{ model: "anthropic/claude-sonnet-5-5", effort: "high" }], reserve: [] },
    },
    rules: [{ kind: "approval", models: ["xai/grok-4.7"] }] }));
  const usage = { accounts: [
    { provider: "google-antigravity", account: "agy", accountLabel: "main",
      usageLimits: { windows: [{ label: "Gemini · Weekly", kind: "weekly", usedPercent: 100 }] } },
  ] };
  assert.equal(formatAllocationNow(usage, { HOME: home, RUBATO_AGENT_ALLOCATION_CONFIG: config }), [
    "Allocation (Settings › Models), in the order to use now:",
    "Lead main → anthropic/claude-opus-5-5 (high)",
    "Lead light → anthropic/claude-sonnet-5-5 (high)",
    "Team owner → anthropic/claude-opus-5-5 (high)",
    "Team verifier → anthropic/claude-opus-5-5 (high)",
    "Subagent main → anthropic/claude-opus-5-5 (high)",
    "Subagent light → anthropic/claude-sonnet-5-5 (high)",
    "Research → default model",
    "Browser & Computer Use → default model",
    "Only with the user's approval: xai/grok-4.7",
  ].join("\n"));
});

test("auth usage follows the global quota toggle, not a legacy seat's spreadQuota", () => {
  const home = mkdtempSync(join(tmpdir(), "rubato-auth-nospread-"));
  const config = join(home, "agent-allocation.json");
  writeFileSync(config, JSON.stringify({
    version: 1,
    seats: {
      leadMain: {
        usual: [
          { model: "anthropic/claude-opus-5-5", effort: "high" },
          { model: "agy/main/gemini-4-neon", effort: "medium" },
        ],
        reserve: [],
        spreadQuota: false,
      },
    },
    rules: [],
  }));
  const usage = {
    accounts: [
      { provider: "anthropic", account: "main", usageLimits: { windows: [{ label: "Weekly", kind: "weekly", usedPercent: 80 }] } },
      { provider: "google-antigravity", account: "agy", accountLabel: "main", usageLimits: { windows: [{ label: "Gemini · Weekly", kind: "weekly", usedPercent: 5 }] } },
    ],
  };
  const env = { HOME: home, RUBATO_AGENT_ALLOCATION_CONFIG: config };
  assert.match(formatAllocationNow(usage, env), /Lead main → anthropic\/claude-opus-5-5 \(high\) > agy\/main\/gemini-4-neon \(medium\)/);
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), considerQuota: true }));
  assert.match(formatAllocationNow(usage, env), /Lead main → agy\/main\/gemini-4-neon \(medium\) > anthropic\/claude-opus-5-5 \(high\)/);
});

test("custom-models, add-custom-model, and remove-custom-model work in text and --json modes", async () => {
  const root = mkdtempSync(join(tmpdir(), "rubato-auth-custom-cli-"));
  const agentDir = join(root, ".rubato-pi", "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      opengateway: {
        name: "OpenGateway",
        baseUrl: "https://apis.opengateway.ai/v1",
        api: "openai-completions",
        apiKey: "$OPENGATEWAY_API_KEY",
        authHeader: true,
        models: [{ id: "deepseek/deepseek-v4.1-flash-eco", name: "v4.1 Flash Eco", input: ["text", "image"] }],
      },
    },
  }));
  const makeIo = () => {
    let out = "";
    let err = "";
    return {
      env: { HOME: root, PI_CODING_AGENT_DIR: agentDir },
      home: root,
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { err += s; } },
      text: () => out,
      errText: () => err,
    };
  };
  try {
    const addJson = makeIo();
    assert.equal(await handleJsonArgs([
      "add-custom-model", "opengateway", "deepseek/deepseek-v4.1-flash-eco", "deepseek/deepseek-v4.1-flash-custom", "--name", "My Custom",
    ], addJson), "ok");
    const added = JSON.parse(addJson.text());
    assert.deepEqual(added.providers.opengateway, [
      { id: "deepseek/deepseek-v4.1-flash-custom", baseId: "deepseek/deepseek-v4.1-flash-eco", name: "My Custom" },
    ]);

    const listText = makeIo();
    assert.equal(await handleAuthArgs(["custom-models", "opengateway"], listText), "ok");
    assert.match(listText.text(), /deepseek\/deepseek-v4\.1-flash-custom \(My Custom\)/);

    const listJson = makeIo();
    assert.equal(await handleJsonArgs(["custom-models"], listJson), "ok");
    assert.equal(JSON.parse(listJson.text()).providers.opengateway.length, 1);

    const badProvider = makeIo();
    assert.equal(await handleJsonArgs(["add-custom-model", "agy", "gemini-4-neon", "gemini-9"], badProvider), "usage");

    const removeText = makeIo();
    assert.equal(await handleAuthArgs(["remove-custom-model", "opengateway", "deepseek/deepseek-v4.1-flash-custom"], removeText), "ok");
    assert.match(removeText.text(), /Removed custom model opengateway\/deepseek\/deepseek-v4\.1-flash-custom/);

    const emptyJson = makeIo();
    assert.equal(await handleJsonArgs(["custom-models"], emptyJson), "ok");
    assert.deepEqual(JSON.parse(emptyJson.text()), { providers: {} });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
