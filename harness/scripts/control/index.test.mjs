import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_COMPANION_ID } from "../../companion/registry.mjs";
import { authJsonPath, PROVIDERS } from "../rubato-auth.mjs";
import { control } from "./index.mjs";

function fixture(t) {
  const HOME = mkdtempSync(join(tmpdir(), "rubato-control-"));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const env = { HOME, USERPROFILE: HOME, PATH: process.env.PATH };
  const cwd = join(HOME, "workspace");
  mkdirSync(cwd);
  const home = join(HOME, ".rubato");
  mkdirSync(home);
  const ctx = { env, cwd, home };
  const show = (domain, input) => control({ action: "show", domain, input }, ctx);
  const change = (domain, operation, input) => control({ action: "change", domain, operation, input }, ctx);
  const cli = (args, input) => spawnSync(process.execPath, [join(import.meta.dirname, "../rubato-control.mjs"), ...args], {
    cwd, env, input, encoding: "utf8", timeout: 15_000,
  });
  return { ctx, show, change, cli };
}

test("CLI and tool share the live catalog and config-core JSONC layer, including project overrides", async t => {
  const { ctx, show, change, cli } = fixture(t);
  const catalog = await show();
  assert.deepEqual(JSON.parse(cli(["show"]).stdout), catalog);
  assert.match(catalog.domains.companions.operations["telegram-set-token"], /\$env/);
  const jsonc = join(ctx.home, "rubato.jsonc");
  writeFileSync(jsonc, '{\n // local notes\n "memory": { "search": { "enabled": true } }\n}');
  const path = ["memory", "search", "enabled"];
  const result = cli(["change", "config", "set", "--stdin"], JSON.stringify({ path, value: false }));
  assert.equal(result.status, 0, result.stderr);
  const { choices, values } = await show("config");
  assert.ok(choices.properties.memory);
  assert.equal(values.memory.search.enabled, false);
  assert.match(readFileSync(jsonc, "utf8"), /local notes/);
  await assert.rejects(change("config", "set", { path, value: "yes" }), /Invalid setting/);
  await change("config", "set", { scope: "project", path, value: true });
  assert.equal((await show("config", { scope: "project" })).values.memory.search.enabled, true);
  assert.equal((await show("config")).values.memory.search.enabled, false);
  await change("config", "reset", { path });
  assert.equal((await show("config")).values.memory?.search?.enabled, undefined);
});

test("headless lead and user prompts round trip; session picker registers, reads, renames and forgets a file", async t => {
  const { ctx, show, change } = fixture(t);
  await change("prompts", "save-agents", { text: "Instructions." });
  await change("prompts", "save-lead", { text: "Lead override." });
  const { values } = await show("prompts");
  assert.equal(values.agents.text.trim(), "Instructions.");
  assert.equal(values.lead.text.trim(), "Lead override.");
  await change("prompts", "reset-lead");
  assert.equal((await show("prompts", { target: "lead" })).values.isCustom, false);
  writeFileSync(join(ctx.cwd, "draft.md"), "---\nname: Draft\n---\nTest body.");
  const { result: { id } } = await change("sessionPrompts", "register", { path: "draft.md" });
  assert.ok((await show("sessionPrompts")).choices.id.includes(id));
  await change("sessionPrompts", "rename", { id, label: "Revised" });
  const item = (await show("sessionPrompts", { id })).values;
  assert.equal(item.text.trim(), "Test body.");
  assert.equal(item.label, "Revised");
  await change("sessionPrompts", "unregister", { id });
  assert.ok(!(await show("sessionPrompts")).choices.id.includes(id));
  assert.match(readFileSync(join(ctx.cwd, "draft.md"), "utf8"), /Test body/);
});

test("doctor isolates a failed service and reports actionable, non-sensitive health for every subsystem", async t => {
  const { ctx } = fixture(t);
  const secret = randomUUID();
  mkdirSync(join(ctx.home, "companion"));
  writeFileSync(join(ctx.home, "companion/settings.json"), JSON.stringify({ enabled: true }));
  const replies = {
    "/rubato/onboarding/status": { steps: {
      models: { done: true, connectedProviders: ["fixture"] },
      browser: { done: true, backend: "aside", installed: { aside: false }, capabilities: { deep_research: "aside" } },
      computerUse: { done: true, installed: true, running: true, permissionsGranted: true },
    } },
    "/rubato/memory/search-config": { route: "gateway", effectiveRoute: "gateway" },
    "/rubato/app/mobile-setup": { tailscale: { state: "ready" } },
    "/rubato/companion/companions": { companions: [{ id: DEFAULT_COMPANION_ID }] },
    "/rubato/schedule/list": { tasks: [{ enabled: true, prompt: secret }], scheduler: { running: true } },
  };
  ctx.request = async path => replies[path] ?? Promise.reject(new Error(secret));
  const doctor = () => control({ action: "doctor" }, ctx);
  const healthy = await doctor();
  assert.deepEqual(healthy.nextActions, []);
  assert.equal(healthy.ok, true);
  assert.equal(healthy.checks.browser.capabilities.deep_research, "aside");
  assert.deepEqual(Object.keys(healthy.checks).sort(), ["browser", "companions", "computerUse", "mcp",
    "memory", "models", "phone", "schedules", "skills"]);
  assert.ok(!JSON.stringify(healthy).includes(secret));
  delete replies["/rubato/memory/search-config"];
  replies["/rubato/schedule/list"].scheduler.running = false;
  replies["/rubato/onboarding/status"].steps.computerUse.done = false;
  const degraded = await doctor();
  assert.equal(degraded.ok, false);
  assert.equal(degraded.checks.memory.status, "unavailable");
  assert.equal(degraded.checks.models.status, "ready");
  assert.equal(degraded.checks.schedules.status, "attention");
  assert.equal(degraded.nextActions.find(a => a.check === "schedules").operation, "start-scheduler");
  assert.match(degraded.nextActions.find(a => a.check === "computerUse").reason, /Accessibility/);
  assert.ok(!JSON.stringify(degraded).includes(secret));
  writeFileSync(join(ctx.home, "rubato.jsonc"), '{"providers":{"disabled":["fixture"]}}');
  writeFileSync(join(ctx.home, "mcp.json"), JSON.stringify({ mcpServers: {
    broken: { command: process.execPath, args: [join(ctx.cwd, "gone.mjs")] },
  } }));
  const broken = await doctor();
  assert.equal(broken.checks.models.status, "attention");
  assert.deepEqual(broken.checks.mcp.invalid, ["broken"]);
});

test("live bridge uses bearer on loopback only, accepts registered methods and shows rejection reasons without secrets", async t => {
  const { ctx, show, change } = fixture(t);
  const token = randomUUID(), secret = randomUUID(), bridge = join(ctx.home, "t3-local-bridge.json");
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push([req.url, req.method, req.headers.authorization === `Bearer ${token}`, body && JSON.parse(body)]);
    res.setHeader("content-type", "application/json");
    if (req.method === "GET") res.end(JSON.stringify({ validBackends: ["fixture"], botToken: secret, access_token: secret }));
    else {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { code: "invalid-backend", message: seen.length === 2 ? secret : `Unknown account: ${token} password=${secret}` } }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  writeFileSync(bridge, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, token }));
  const result = await show("browser");
  assert.deepEqual(result.choices.backend, ["fixture"]);
  assert.ok(!JSON.stringify(result).includes(secret));
  await assert.rejects(change("browser", "update", { backend: "other" }), e =>
    e.message.includes("invalid-backend") && !e.message.includes(secret));
  assert.deepEqual(seen, [["/rubato/browser-agent/status", "GET", true, ""],
    ["/rubato/browser-agent/update", "POST", true, { backend: "other" }]]);
  await assert.rejects(change("browser", "update", { backend: "other" }), e =>
    e.message.includes("HTTP 400: invalid-backend. Unknown account:") && !e.message.includes(token) && !e.message.includes(secret));
  writeFileSync(bridge, JSON.stringify({ url: "http://example.invalid:9876", token }));
  await assert.rejects(show("browser"), /Invalid local bridge/);
});

test("secret references reach the auth owner, not output, CLI parse errors or nested service errors", async t => {
  const { ctx, change, cli } = fixture(t);
  const key = randomUUID();
  writeFileSync(join(ctx.cwd, "private"), `${key}\n`);
  const { id: provider } = PROVIDERS.find(p => p.methods.includes("api_key") && p.methods.includes("oauth"));
  const result = await change("auth", "set-key", { provider, apiKey: { $file: "private" } });
  assert.ok(result.result.ok && !JSON.stringify(result).includes(key));
  assert.ok(readFileSync(authJsonPath(ctx.env), "utf8").includes(key));
  const malformed = cli(["change", "auth", "set-key", "--stdin"], `{${key}`);
  assert.equal(malformed.status, 1);
  assert.ok(!(malformed.stdout + malformed.stderr).includes(key));
  ctx.env.FIXTURE = key;
  ctx.request = async (_path, { body }) => { throw new Error(`Bad argument ${body.value}`); };
  await assert.rejects(change("auth", "answer", { value: { $env: "FIXTURE" } }), /Bad argument \[redacted\]/);
  await assert.rejects(change("auth", "answer", { value: { $env: "MISSING" } }), /empty or missing/);
});

test("context settings expose runtime bounds; invalid thresholds do not reach the active session", async t => {
  const { ctx, show, change } = fixture(t);
  let writes = 0;
  ctx.request = async (path, request) => {
    if (request) { writes++; return request.body; }
    return path.endsWith("compact") ? { settings: {} } : { threads: { thread: { sessionId: "active" } } };
  };
  const { choices } = await show("context");
  assert.deepEqual(choices.activeSessions, ["active"]);
  const nudgePercent = choices.nudgePercent.max;
  assert.equal((await change("context", "thresholds", { nudgePercent })).result.nudgePercent, nudgePercent);
  await assert.rejects(change("context", "thresholds", { nudgePercent: nudgePercent + 1 }), /thresholds/);
  assert.equal(writes, 1);
});

test('native and ACP control use the same role and verified turn origin, never model-supplied input', async t => {
  const { ctx } = fixture(t);
  const params = { action: 'change', domain: 'companions', operation: 'settings',
    input: { companionId: DEFAULT_COMPANION_ID, patch: { heartbeat: { dailyCap: 1 } } } };
  const user = { type: 'message', message: { role: 'user' } };
  for (const role of ['lead', 'companion']) {
    const env = { ...ctx.env, RUBATO_PI_ROLE: role };
    for (const what of ['schedule', 'heartbeat', 'greeting']) {
      const wake = { type: 'custom_message', customType: 'rubato-session-message', details: { kind: 'wake', what } };
      const call = getBranch => control(params, { ...ctx, env, getBranch });
      if (role === 'companion') {
        await assert.rejects(call(undefined), /user-opened/);
        await assert.rejects(call(() => [user, wake]), /user-opened/);
      } else await call(() => [wake]);
      await call(() => [wake, user]);
    }
  }
});

test("schedules keeps local calls local and scopes linked reads, previews and writes", async t => {
  const {ctx, show, change} = fixture(t);
  const calls = [];
  ctx.request = async (path, {body}) => { calls.push({path,body}); return {tasks:[]}; };
  await show("schedules", {});
  await show("schedules", {environments:true});
  await show("schedules", {environment:["Mac","server"]});
  const input = {environment:"Mac", destination:"server",taskId:"daily",patch:{cwd:"/project"}};
  await show("schedules", input);
  await change("schedules", "move", {...input,updatedAt:"version"});
  assert.equal(calls[0].path,"/rubato/schedule/list");
  assert.ok(calls.slice(1).every(({path})=>path==="/rubato/peer/schedule"));
  assert.deepEqual(calls.slice(1).map(c=>c.body.operation),["environments","list","move-preview","move"]);
  assert.equal(calls.at(-1).body.destination,"server");
});

test("browser control only configures backend", async t => {
  const { ctx, change, show } = fixture(t);
  await change("browser", "update", { backend: "aside" });
  assert.ok((await show("browser")).values.capabilities);
  await assert.rejects(change("browser", "update", { host: "https://host" }), /Expected backend/);
  assert.deepEqual(JSON.parse(readFileSync(join(ctx.home, "browser-agent.json"))), { backend: "aside" });
});

test("theme domain shows live Rubato theme choices and dispatches set/undo/reset", async t => {
  const { ctx, change, show } = fixture(t);
  const calls = [];
  ctx.request = async (path, init) => {
    calls.push({ path, body: init?.body });
    if (init?.body?.action === "get") {
      return {
        theme: { themeId: "nocturne", appearance: "dark", updatedAt: null, canUndo: false },
        choices: { themeIds: ["ocean", "nocturne"], appearances: ["light", "dark", "system"], overrideTokens: ["accent"] },
      };
    }
    return { theme: { themeId: init?.body?.themeId ?? null, appearance: init?.body?.appearance ?? null, updatedAt: "2027-01-02T00:00:00Z", canUndo: true } };
  };
  const shown = await show("theme");
  assert.match(shown.description, /\(desktop\/web\)/);
  assert.equal(shown.values.themeId, "nocturne");
  assert.deepEqual(shown.choices.appearances, ["light", "dark", "system"]);
  await change("theme", "set", { themeId: "dusk", appearance: "dark", overrides: { accent: "#f59e0b" } });
  await change("theme", "undo", {});
  await change("theme", "reset", {});
  assert.deepEqual(calls.map((c) => c.path), Array(4).fill("/rubato/companion/theme"));
  assert.deepEqual(calls.map((c) => c.body.action), ["get", "set", "undo", "reset"]);

  // Companion turns must be user-opened to mutate global app theme (set/undo/reset).
  const user = { type: "message", message: { role: "user" } };
  for (const operation of ["set", "undo", "reset"]) {
    const input = operation === "set" ? { themeId: "dusk" } : {};
    const params = { action: "change", domain: "theme", operation, input };
    for (const what of ["schedule", "heartbeat", "greeting"]) {
      const wake = { type: "custom_message", customType: "rubato-session-message", details: { kind: "wake", what } };
      const companionCall = (getBranch) =>
        control(params, { ...ctx, env: { ...ctx.env, RUBATO_PI_ROLE: "companion" }, getBranch });
      await assert.rejects(companionCall(undefined), /user-opened/);
      await assert.rejects(companionCall(() => [user, wake]), /user-opened/);
      await companionCall(() => [wake, user]);
      // Lead sessions can still change theme without a companion user-origin block.
      await control(params, { ...ctx, env: { ...ctx.env, RUBATO_PI_ROLE: "lead" }, getBranch: () => [wake] });
    }
  }
});
