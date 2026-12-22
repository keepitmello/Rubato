import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { main as onboardMain } from "./rubato-onboard.mjs";
import { createAuthService } from "../t3-integration/src/auth/service.mjs";
import { createBrowserAgentService } from "../t3-integration/src/browser-agent/service.mjs";
import { createCompanionService } from "../t3-integration/src/companion/service.mjs";
import { createOnboardingService } from "../t3-integration/src/onboarding/service.mjs";

function capture() {
  let out = "";
  let err = "";
  return {
    stdout: { write(chunk) { out += String(chunk); } },
    stderr: { write(chunk) { err += String(chunk); } },
    out: () => out,
    err: () => err,
  };
}

async function fixture(t, { platform = "win32" } = {}) {
  const home = await mkdtemp(path.join(tmpdir(), "rb-onboard-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    RUBATO_HOME: path.join(home, ".rubato"),
    USERPROFILE: home,
    RUBATO_AUTH_PATH: path.join(home, ".rubato-pi", "agent", "auth.json"),
    RUBATO_AUTH_POOL_STATE: path.join(home, ".rubato-pi", "agent", "pool.json"),
    RUBATO_CLAUDE_ACCOUNT: "sub",
    RUBATO_CLAUDE_SETUP_TOKEN_FILE: path.join(home, ".claude", "auth", "setup-token-sub"),
    TEST_KIRO_KEY: "kiro-headless-secret-key",
    TEST_CLAUDE_TOKEN: "sk-ant-oat-headless-token",
  };
  const authService = createAuthService({ env });
  const browserService = createBrowserAgentService({
    platform,
    env,
    detectInstalled: () => ({ aside: false, ego: true }),
  });
  const companionService = createCompanionService({ env });
  let sessionId = null;
  const onboardingService = createOnboardingService({
    platform,
    env,
    getAuthStatus: () => authService.handle("status"),
    getBrowserStatus: () => browserService.handle("status"),
    getCompanionStatus: async () => ({ ...await companionService.handle("status"), sessionId }),
    enableCompanion: async () => {
      await companionService.handle("save-settings", { patch: { enabled: true } });
      // Stand in for the resident engine, not part of the standalone CLI.
      setTimeout(() => { sessionId = "room"; }, 50);
    },
    probeAside: async () => ({ done: false }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform }),
  });
  return { home, env, platform, authService, browserService, companionService, onboardingService };
}

test("headless agent onboarding completes models, browser, and segno via JSON CLI without GUI", async (t) => {
  const f = await fixture(t, { platform: "win32" });
  const deps = {
    env: f.env,
    platform: f.platform,
    authService: f.authService,
    browserService: f.browserService,
    companionService: f.companionService,
    onboardingService: f.onboardingService,
  };

  // 1. Initial status recognizes the installed default browser without writing settings.
  {
    const io = capture();
    const code = await onboardMain(["status", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    const data = JSON.parse(io.out());
    assert.equal(data.platform, "win32");
    assert.equal(data.steps.models.done, false);
    assert.equal(data.steps.browser.backend, "ego");
    assert.equal(data.steps.browser.done, true);
    assert.equal(data.steps.segno.done, false);
    assert.ok(data.missing.includes("models"));
    assert.ok(data.nextActions.some((a) => a.step === "models"));
  }

  // 2. Non-interactive API key + Claude setup-token without leaking secrets.
  {
    const io = capture();
    const code = await onboardMain(["auth", "set-key", "kiro", "--key-env", "TEST_KIRO_KEY", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    assert.equal(io.out().includes("kiro-headless-secret-key"), false);
    const res = JSON.parse(io.out());
    assert.deepEqual(res, { ok: true, provider: "kiro", method: "api_key" });
  }
  {
    const io = capture();
    const code = await onboardMain(
      ["auth", "set-setup-token", "--token-stdin", "--json"],
      { ...deps, ...io, stdin: Readable.from(["sk-ant-oat-stdin-secret\n"]) },
    );
    assert.equal(code, 0);
    assert.equal(io.out().includes("sk-ant-oat-stdin-secret"), false);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.equal((await readFile(f.env.RUBATO_CLAUDE_SETUP_TOKEN_FILE, "utf8")).trim(), "sk-ant-oat-stdin-secret");
  }

  // 3. Configure browser backend headlessly.
  {
    const io = capture();
    const code = await onboardMain(["set-browser", "--backend", "aside", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.equal(res.browser.effectiveBackend, "aside");
    assert.equal((await f.onboardingService.handle("status")).steps.browser.backend, "aside");
    const reset = await f.browserService.handle("update", { backend: null });
    assert.equal(reset.effectiveBackend, "ego");
  }

  // 4. Enable Segno companion.
  {
    const io = capture();
    const code = await onboardMain(["enable-segno", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.equal(res.status.steps.segno.done, true);
  }

  // 5. verify --require passes for completed subset, fails for incomplete computerUse.
  {
    const io = capture();
    const code = await onboardMain(["verify", "--require", "models,browser,segno", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.deepEqual(res.failed, []);
  }
  {
    const io = capture();
    const code = await onboardMain(["verify", "--json"], { ...deps, ...io });
    assert.equal(code, 1);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, false);
    assert.deepEqual(res.failed, ["computerUse", "auxiliary", "phone"]);
  }
});

test("guide --json emits OS-specific headless runbook", async () => {
  const io = capture();
  const code = await onboardMain(["guide", "--json"], { platform: "win32", ...io });
  assert.equal(code, 0);
  const data = JSON.parse(io.out());
  assert.equal(data.platform, "win32");
  assert.ok(data.workflow.some((line) => line.includes("rubato-onboard.cmd")));
});

test("external-companion CLI manages add, status, setup, rotate, disable, and remove headlessly", async (t) => {
  const f = await fixture(t, { platform: "darwin" });
  const t3Userdata = path.join(f.home, ".rubato", "t3-home", "userdata");
  await mkdir(t3Userdata, { recursive: true });
  await writeFile(path.join(t3Userdata, "environment-id"), "env-headless-test-1\n", "utf8");

  const setupExternalCompanion = async (id, preset, serverPort, httpsPort) => ({
    ready: true,
    reason: null,
    mcpUrl: `https://mac.tailnet.ts.net${httpsPort === 443 ? "" : `:${httpsPort}`}/rubato/external-companion/${id}/mcp`,
    signalUrl: `https://mac.tailnet.ts.net${httpsPort === 443 ? "" : `:${httpsPort}`}/rubato/external-companion/${id}/signal`,
    prompt: `Setup ${preset} for ${id} on ${serverPort}`,
  });
  const deps = {
    env: f.env,
    platform: f.platform,
    authService: f.authService,
    browserService: f.browserService,
    companionService: f.companionService,
    onboardingService: f.onboardingService,
    setupExternalCompanion,
  };

  // 1. Add external companion headlessly and get one-time tokens + secret-free setup prompt.
  let createdId;
  let firstMcpToken;
  {
    const io = capture();
    const code = await onboardMain(
      ["external-companion", "add", "--name", "Meta Muse", "--preset", "muse", "--json"],
      { ...deps, ...io },
    );
    assert.equal(code, 0);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.equal(res.title, "Meta Muse");
    assert.equal(res.preset, "muse");
    assert.equal(res.environmentId, "env-headless-test-1");
    assert.equal(res.ready, true);
    assert.ok(res.mcpUrl.includes(`/rubato/external-companion/${res.id}/mcp`));
    assert.ok(res.tokens.mcpToken && res.tokens.signalToken);
    assert.equal(res.prompt.includes(res.tokens.mcpToken), false);
    assert.equal(res.prompt.includes(res.tokens.signalToken), false);
    createdId = res.id;
    firstMcpToken = res.tokens.mcpToken;
  }

  // 2. status & setup never leak tokens.
  {
    const io = capture();
    const code = await onboardMain(["external-companion", "status", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    assert.equal(io.out().includes(firstMcpToken), false);
    const res = JSON.parse(io.out());
    assert.equal(res.ready, true);
    assert.equal(res.companions.length, 1);
    assert.equal(res.companions[0].id, createdId);
  }
  {
    const io = capture();
    const code = await onboardMain(["external-companion", "setup", createdId, "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    assert.equal(io.out().includes(firstMcpToken), false);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.equal(res.ready, true);
  }

  // 3. rotate issues fresh tokens, disable & remove revoke cleanly.
  {
    const io = capture();
    const code = await onboardMain(["external-companion", "rotate", createdId, "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.notEqual(res.tokens.mcpToken, firstMcpToken);
  }
  {
    const io = capture();
    const code = await onboardMain(["external-companion", "disable", createdId, "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    assert.equal(JSON.parse(io.out()).enabled, false);
  }
  {
    const io = capture();
    const code = await onboardMain(["external-companion", "remove", createdId, "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    assert.equal(JSON.parse(io.out()).removed, true);
  }
  {
    const io = capture();
    const code = await onboardMain(["external-companion", "status", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    assert.equal(JSON.parse(io.out()).companions.length, 0);
  }
});
