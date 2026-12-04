import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createOnboardingService, handleOnboardingRequest } from "../src/onboarding/service.mjs";
import { shouldStripPath } from "../packaging/stage-rubato-bundle.mjs";

test("onboarding status counts all 5 steps and only sets allDone when 5/5 complete", async () => {
  let segnoEnabled = false;
  const service = createOnboardingService({
    platform: "win32",
    getAuthStatus: async () => ({ providers: [{ id: "xai", state: "connected" }] }),
    getBrowserStatus: async () => ({
      effectiveBackend: "ego",
      asideSupported: false,
      installed: { aside: false, ego: true },
      egoModel: "xai/grok-4.7",
    }),
    checkComputerUse: () => ({ done: true, installed: true, running: true, permissionsGranted: true, platform: "win32" }),
    checkMemory: () => ({ done: true, redis: true, python: true, java: true, apiKey: true, expectedJava: "17", dockerAvailable: true, uvAvailable: true }),
    getCompanionStatus: async () => ({ settings: { enabled: segnoEnabled } }),
    enableCompanion: async () => { segnoEnabled = true; },
  });

  const before = await service.handle("status");
  assert.equal(before.completedCount, 4);
  assert.equal(before.totalCount, 5);
  assert.equal(before.allDone, false);
  assert.equal(before.steps.segno.done, false);

  const after = await service.handle("enable-segno");
  assert.equal(after.completedCount, 5);
  assert.equal(after.totalCount, 5);
  assert.equal(after.allDone, true);
  assert.equal(after.steps.segno.done, true);
});

test("handleOnboardingRequest serves status over HTTP and returns 404 on unknown action", async () => {
  const service = createOnboardingService({
    platform: "darwin",
    getAuthStatus: async () => ({ providers: [] }),
    getBrowserStatus: async () => ({ effectiveBackend: "aside", asideSupported: true, installed: { aside: false, ego: false } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "darwin" }),
    checkMemory: () => ({ done: false, redis: false, python: false, java: false, apiKey: false, expectedJava: "17", dockerAvailable: true, uvAvailable: false }),
    getCompanionStatus: async () => ({ settings: { enabled: false } }),
  });

  const ok = await handleOnboardingRequest(
    service,
    new Request("http://local/rubato/onboarding/status", { method: "POST", body: "{}" }),
  );
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.completedCount, 0);
  assert.equal(body.allDone, false);

  const missing = await handleOnboardingRequest(
    service,
    new Request("http://local/rubato/onboarding/nope", { method: "POST", body: "{}" }),
  );
  assert.equal(missing.status, 404);
});

test("onboarding memory probe detects user-home ~/.rubato/msearch/.venv and redis-cli ping fallback", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-onb-msearch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const home = join(root, "home");
  const harnessDir = join(root, "bundled-harness");
  const msearchDir = join(harnessDir, "msearch");
  const userVenvBin = join(home, ".rubato", "msearch", ".venv", "bin");
  const fakeBin = join(root, "fakebin");
  mkdirSync(msearchDir, { recursive: true });
  mkdirSync(userVenvBin, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });

  writeFileSync(join(msearchDir, "runtime.lock"), "JAVA_MAJOR=17\n");
  writeFileSync(join(msearchDir, "msearch_env.py"), "# stub\n");
  const fakePy = join(userVenvBin, "python");
  writeFileSync(fakePy, "#!/bin/sh\nexit 0\n");
  chmodSync(fakePy, 0o755);
  const fakeRedisCli = join(fakeBin, "redis-cli");
  writeFileSync(fakeRedisCli, "#!/bin/sh\necho PONG\n");
  chmodSync(fakeRedisCli, 0o755);
  const fakeJava = join(fakeBin, "java");
  writeFileSync(fakeJava, '#!/bin/sh\necho \'openjdk version "17.0.12"\' >&2\n');
  chmodSync(fakeJava, 0o755);

  const service = createOnboardingService({
    platform: "darwin",
    harnessDir,
    env: {
      HOME: home,
      PATH: `${fakeBin}:/usr/bin:/bin`,
      OPENAI_API_KEY: "sk-test",
    },
    getAuthStatus: async () => ({ providers: [{ id: "anthropic", state: "connected" }] }),
    getBrowserStatus: async () => ({ effectiveBackend: "ego", asideSupported: true, installed: { aside: false, ego: true } }),
    checkComputerUse: () => ({ done: true, installed: true, running: true, permissionsGranted: true, platform: "darwin" }),
    getCompanionStatus: async () => ({ settings: { enabled: true } }),
  });

  const status = await service.handle("status");
  assert.equal(status.steps.memory.redis, true);
  assert.equal(status.steps.memory.python, true);
  assert.equal(status.steps.memory.java, true);
  assert.equal(status.steps.memory.apiKey, true);
  assert.equal(status.steps.memory.done, true);
});

test("onboarding memory probe detects OPENAI_API_KEY in msearch-state/.env (including export syntax) and saves there", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-onb-msearch-key-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const home = join(root, "home");
  const harnessDir = join(root, "bundled-harness");
  const msearchDir = join(harnessDir, "msearch");
  const stateDir = join(home, ".rubato", "memory", "msearch-state");
  mkdirSync(msearchDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(msearchDir, "runtime.lock"), "JAVA_MAJOR=17\n");

  const service = createOnboardingService({
    platform: "darwin",
    harnessDir,
    env: { HOME: home, PATH: "/usr/bin:/bin" },
    getAuthStatus: async () => ({ providers: [] }),
    getBrowserStatus: async () => ({ effectiveBackend: "aside", asideSupported: true, installed: { aside: false, ego: false } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "darwin" }),
    getCompanionStatus: async () => ({ settings: { enabled: false } }),
  });

  // Initially no key
  assert.equal((await service.handle("status")).steps.memory.apiKey, false);

  // Shell export syntax in ~/.rubato/memory/msearch-state/.env is detected
  writeFileSync(join(stateDir, ".env"), "export OPENAI_API_KEY='sk-from-state'\n");
  assert.equal((await service.handle("status")).steps.memory.apiKey, true);

  // Saving via onboarding overwrites the key in msearch-state/.env
  const saved = await service.handle("save-memory-key", { apiKey: "sk-updated" });
  assert.equal(saved.steps.memory.apiKey, true);
});

test("stage-rubato-bundle keeps harness/msearch runtime files and strips .venv and __pycache__", () => {
  assert.equal(shouldStripPath("harness/msearch/msearch", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("harness/msearch/redis-service.sh", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("harness/msearch/msearch_env.py", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("harness/msearch/.venv/bin/python", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("harness/msearch/__pycache__/msearch_env.cpython-313.pyc", "darwin", "arm64"), true);
  assert.equal(shouldStripPath("harness/prompts/browser-soul.md", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("harness/scripts/apply-browser-soul.mjs", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("harness/prompts/browser-soul.md", "win32", "x64"), false);
  assert.equal(shouldStripPath("harness/scripts/apply-browser-soul.mjs", "win32", "x64"), false);
});

test("apply-browser-soul applies bundled browser-soul.md to Aside profiles with backup and is idempotent", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-onb-soul-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const home = join(root, "home");
  const u0 = join(home, ".aside", "u", "0");
  const u1 = join(home, ".aside", "u", "1");
  mkdirSync(u0, { recursive: true });
  mkdirSync(u1, { recursive: true });
  writeFileSync(join(u0, "SOUL.md"), "# Old Soul\nold content\n");

  const realHarnessDir = resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const bundleContent = readFileSync(join(realHarnessDir, "prompts", "browser-soul.md"), "utf8");

  const service = createOnboardingService({
    platform: "darwin",
    harnessDir: realHarnessDir,
    env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    getAuthStatus: async () => ({ providers: [] }),
    getBrowserStatus: async () => ({ effectiveBackend: "aside", asideSupported: true, installed: { aside: true, ego: false } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "darwin" }),
    checkMemory: () => ({ done: false, redis: false, python: false, java: false, apiKey: false, expectedJava: "17", dockerAvailable: true, uvAvailable: false }),
    getCompanionStatus: async () => ({ settings: { enabled: false } }),
  });

  const before = await service.handle("status");
  assert.equal(before.steps.browser.soul.applied, false);

  const first = await service.handle("apply-browser-soul", { target: "aside" });
  assert.equal(first.ok, true);
  assert.equal(first.applied.length, 2);
  assert.equal(first.backups.length, 1);
  assert.equal(existsSync(first.backups[0]), true);
  assert.equal(readFileSync(first.backups[0], "utf8"), "# Old Soul\nold content\n");
  assert.equal(readFileSync(join(u0, "SOUL.md"), "utf8"), bundleContent);
  assert.equal(readFileSync(join(u1, "SOUL.md"), "utf8"), bundleContent);
  assert.equal(first.status.steps.browser.soul.applied, true);

  const second = await service.handle("apply-browser-soul", { target: "aside" });
  assert.equal(second.applied.length, 0);
  assert.equal(second.unchanged.length, 2);
  assert.equal(second.backups.length, 0);
});

test("apply-browser-soul returns actionable error when Aside dir is missing or target is ego", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-onb-soul-err-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const realHarnessDir = resolve(fileURLToPath(new URL("../..", import.meta.url)));

  const service = createOnboardingService({
    platform: "darwin",
    harnessDir: realHarnessDir,
    env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    getAuthStatus: async () => ({ providers: [] }),
    getBrowserStatus: async () => ({ effectiveBackend: "ego", asideSupported: true, installed: { aside: false, ego: true } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "darwin" }),
    checkMemory: () => ({ done: false, redis: false, python: false, java: false, apiKey: false, expectedJava: "17", dockerAvailable: true, uvAvailable: false }),
    getCompanionStatus: async () => ({ settings: { enabled: false } }),
  });

  await assert.rejects(
    () => service.handle("apply-browser-soul", { target: "aside" }),
    (err) => err?.code === "browser-soul-failed" && /Aside 설정 폴더/.test(err.message),
  );

  await assert.rejects(
    () => service.handle("apply-browser-soul", { target: "ego" }),
    (err) => err?.code === "browser-soul-failed" && /ego \(lite\)/.test(err.message),
  );
});

test("onboarding status preserves authError on models step instead of silently swallowing it", async () => {
  const service = createOnboardingService({
    platform: "win32",
    getAuthStatus: async () => { throw new Error("rubato auth could not start: spawn /bin/sh ENOENT"); },
    getBrowserStatus: async () => ({ effectiveBackend: "ego", asideSupported: false, installed: { aside: false, ego: false } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "win32" }),
    checkMemory: () => ({ done: false, redis: false, python: false, java: false, apiKey: false, expectedJava: "17", dockerAvailable: true, uvAvailable: false }),
    getCompanionStatus: async () => ({ settings: { enabled: false } }),
  });

  const status = await service.handle("status");
  assert.equal(status.steps.models.done, false);
  assert.match(status.steps.models.authError, /rubato auth could not start/);
});
