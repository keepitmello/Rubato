import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    RUBATO_AUTH_PATH: path.join(home, ".rubato-pi", "agent", "auth.json"),
    RUBATO_AUTH_POOL_STATE: path.join(home, ".rubato-pi", "agent", "pool.json"),
    RUBATO_CLAUDE_ACCOUNT: "sub",
    RUBATO_CLAUDE_SETUP_TOKEN_FILE: path.join(home, ".claude", "auth", "setup-token-sub"),
    MSEARCH_STATE_DIR: path.join(home, ".rubato", "msearch-state"),
    TEST_KIRO_KEY: "kiro-headless-secret-key",
    TEST_OPENAI_KEY: "sk-headless-memory-key",
    TEST_CLAUDE_TOKEN: "sk-ant-oat-headless-token",
  };
  const authService = createAuthService({ env });
  const browserService = createBrowserAgentService({
    platform,
    env,
    detectInstalled: () => ({ aside: false, ego: true }),
  });
  const companionService = createCompanionService({ env });
  const onboardingService = createOnboardingService({
    platform,
    env,
    getAuthStatus: () => authService.handle("status"),
    getBrowserStatus: () => browserService.handle("status"),
    getCompanionStatus: () => companionService.handle("status"),
    enableCompanion: () => companionService.handle("save-settings", { patch: { enabled: true } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform }),
    checkMemory: () => ({
      done: existsSync(path.join(env.MSEARCH_STATE_DIR, ".env")),
      embedded: true,
      sqlite: true,
      gateway: false,
      gatewayUrl: null,
      apiKey: existsSync(path.join(env.MSEARCH_STATE_DIR, ".env")),
      mode: existsSync(path.join(env.MSEARCH_STATE_DIR, ".env")) ? "custom-key" : "unavailable",
    }),
  });
  return { home, env, platform, authService, browserService, companionService, onboardingService };
}

test("headless agent onboarding completes models, browser, memory key, and segno via JSON CLI without GUI", async (t) => {
  const f = await fixture(t, { platform: "win32" });
  const deps = {
    env: f.env,
    platform: f.platform,
    authService: f.authService,
    browserService: f.browserService,
    companionService: f.companionService,
    onboardingService: f.onboardingService,
  };

  // 1. Initial status shows models, memory, segno incomplete with actionable nextActions.
  {
    const io = capture();
    const code = await onboardMain(["status", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    const data = JSON.parse(io.out());
    assert.equal(data.platform, "win32");
    assert.equal(data.steps.models.done, false);
    assert.equal(data.steps.browser.backend, "aside");
    assert.equal(data.steps.browser.done, false);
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
    const code = await onboardMain(["set-browser", "--backend", "ego", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.equal(res.browser.effectiveBackend, "ego");
  }

  // 4. Save memory OpenAI key via env var.
  {
    const io = capture();
    const code = await onboardMain(["set-memory-key", "--key-env", "TEST_OPENAI_KEY", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    assert.equal(io.out().includes("sk-headless-memory-key"), false);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.equal(res.status.steps.memory.done, true);
  }

  // 5. Enable Segno companion.
  {
    const io = capture();
    const code = await onboardMain(["enable-segno", "--json"], { ...deps, ...io });
    assert.equal(code, 0);
    const res = JSON.parse(io.out());
    assert.equal(res.ok, true);
    assert.equal(res.status.steps.segno.done, true);
  }

  // 6. verify --require passes for completed subset, fails for incomplete computerUse.
  {
    const io = capture();
    const code = await onboardMain(["verify", "--require", "models,browser,memory,segno", "--json"], { ...deps, ...io });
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
    assert.deepEqual(res.failed, ["computerUse"]);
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
