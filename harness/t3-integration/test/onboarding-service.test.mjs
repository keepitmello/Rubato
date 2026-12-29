import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createOnboardingService, handleOnboardingRequest } from "../src/onboarding/service.mjs";
import { shouldStripPath } from "../packaging/stage-rubato-bundle.mjs";

function fixtureHome(t) {
  const home = mkdtempSync(join(tmpdir(), "rubato-onboarding-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { HOME: home, USERPROFILE: home };
}

test("onboarding status requires smoke evidence and a phone decision in addition to the original four steps", async (t) => {
  let segnoEnabled = false;
  let sessionId = null;
  const service = createOnboardingService({
    env: fixtureHome(t),
    agySignedIn: () => false,
    probeAside: async () => ({ done: false }),
    platform: "win32",
    getAuthStatus: async () => ({ providers: [{ id: "xai", state: "connected" }] }),
    getBrowserStatus: async () => ({
      effectiveBackend: "ego",
      asideSupported: false,
      installed: { aside: false, ego: true },
      egoModel: "xai/grok-4.7",
    }),
    checkComputerUse: () => ({ done: true, installed: true, running: true, permissionsGranted: true, platform: "win32" }),
    companionWaitMs: 0,
    getCompanionStatus: async () => ({ settings: { enabled: segnoEnabled }, sessionId, modelReady: Boolean(sessionId) }),
    enableCompanion: async () => { segnoEnabled = true; },
  });

  const before = await service.handle("status");
  assert.equal(before.completedCount, 3);
  assert.equal(before.totalCount, 6);
  assert.equal(before.allDone, false);
  assert.equal(before.steps.segno.done, false);
  assert.equal("memory" in before.steps, false);

  const starting = await service.handle("enable-segno");
  assert.equal(starting.steps.segno.enabled, true);
  assert.equal(starting.steps.segno.done, false);
  assert.equal(starting.completedCount, before.completedCount);
  sessionId = "room";
  const after = await service.handle("status");
  assert.equal(after.completedCount, 4);
  assert.equal(after.totalCount, 6);
  assert.equal(after.allDone, false);
  assert.equal(after.steps.segno.done, true);
});

test("handleOnboardingRequest serves status over HTTP and returns 404 on unknown action", async (t) => {
  const service = createOnboardingService({
    env: fixtureHome(t),
    agySignedIn: () => false,
    probeAside: async () => ({ done: false }),
    platform: "darwin",
    getAuthStatus: async () => ({ providers: [] }),
    getBrowserStatus: async () => ({ effectiveBackend: "aside", asideSupported: true, installed: { aside: false, ego: false } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "darwin" }),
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

test("stage-rubato-bundle keeps harness/msearch runtime files and strips .venv and __pycache__", () => {
  assert.equal(shouldStripPath("harness/msearch/msearch", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("harness/msearch/msearch.mjs", "darwin", "arm64"), false);
  assert.equal(shouldStripPath("harness/msearch/src/store.mjs", "darwin", "arm64"), false);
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
    agySignedIn: () => false,
    probeAside: async () => ({ done: false }),
    platform: "darwin",
    harnessDir: realHarnessDir,
    env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    getAuthStatus: async () => ({ providers: [] }),
    getBrowserStatus: async () => ({ effectiveBackend: "aside", asideSupported: true, installed: { aside: true, ego: false } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "darwin" }),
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
    agySignedIn: () => false,
    probeAside: async () => ({ done: false }),
    platform: "darwin",
    harnessDir: realHarnessDir,
    env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    getAuthStatus: async () => ({ providers: [] }),
    getBrowserStatus: async () => ({ effectiveBackend: "ego", asideSupported: true, installed: { aside: false, ego: true } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "darwin" }),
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

test("onboarding status preserves authError on models step instead of silently swallowing it", async (t) => {
  const service = createOnboardingService({
    env: fixtureHome(t),
    agySignedIn: () => false,
    probeAside: async () => ({ done: false }),
    platform: "win32",
    getAuthStatus: async () => { throw new Error("rubato auth could not start: spawn /bin/sh ENOENT"); },
    getBrowserStatus: async () => ({ effectiveBackend: "ego", asideSupported: false, installed: { aside: false, ego: false } }),
    checkComputerUse: () => ({ done: false, installed: false, running: false, permissionsGranted: false, platform: "win32" }),
    getCompanionStatus: async () => ({ settings: { enabled: false } }),
  });

  const status = await service.handle("status");
  assert.equal(status.steps.models.done, false);
  assert.match(status.steps.models.authError, /rubato auth could not start/);
});

test("onboarding exposes probe-ffmpeg / install-ffmpeg and installs missing ffmpeg during setup", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "rubato-onb-ffmpeg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let installed = false;
  const service = createOnboardingService({
    env: { HOME: root, USERPROFILE: root },
    agySignedIn: () => false,
    probeAside: async () => ({ done: false }),
    platform: "win32",
    getAuthStatus: async () => ({ providers: [{ id: "xai", state: "connected" }] }),
    getBrowserStatus: async () => ({
      effectiveBackend: "ego",
      asideSupported: false,
      installed: { aside: false, ego: true },
      egoModel: "xai/grok-4.7",
    }),
    checkComputerUse: () => ({ done: true, installed: true, running: true, permissionsGranted: true, platform: "win32" }),
    getCompanionStatus: async () => ({ settings: { enabled: true } }),
    configureAuxiliary: async () => ({ done: true }),
    smokeAuxiliary: async () => ({ done: true }),
    companionWaitMs: 0,
    probeFfmpeg: () => ({ done: installed, installed, ffmpeg: installed ? "C:\\ffmpeg\\bin\\ffmpeg.exe" : null, ffprobe: installed ? "C:\\ffmpeg\\bin\\ffprobe.exe" : null }),
    installFfmpeg: async () => {
      installed = true;
      return { done: true, installed: true, method: "winget", ffmpeg: "C:\\ffmpeg\\bin\\ffmpeg.exe", ffprobe: "C:\\ffmpeg\\bin\\ffprobe.exe" };
    },
  });

  assert.equal((await service.handle("probe-ffmpeg")).done, false);
  const setupRes = await service.handle("setup", { phone: "skip" });
  assert.equal(setupRes.totalCount, 6);
  assert.equal((await service.handle("probe-ffmpeg")).done, true);
});

test('automatic native and ACP selections come from the running engine, never a failed fallback', async t => {
  const { createCompanionService } = await import('../src/companion/service.mjs');
  const { writeSettings, writeState } = await import('../../companion/companion.mjs');
  const env = fixtureHome(t);
  writeSettings({ enabled: true }, env);
  writeState({ sessionId: 'room' }, env);
  let state = { model: { provider: 'native', id: 'test' } };
  const service = createCompanionService({ env, liveModel: async id => { assert.equal(id, 'room'); return state; } });
  assert.equal((await service.handle('status')).activeModelSelection.model, 'native/test');
  state = { model: { provider: 'rubato-companion-acp-segno', id: 'test' }, companionSelection: { instanceId: 'rubato-pi', model: 'agy/main/test' } };
  assert.deepEqual((await service.handle('status')).activeModelSelection, state.companionSelection);
  state.companionModelError = 'cannot restore';
  assert.equal((await service.handle('status')).modelReady, false);
});

test("a remote Aside browser is ready without local CLI or instructions", async t => {
  const capabilities = { browser_agent: "aside", computer_use: "cua" };
  const service = createOnboardingService({
    env: fixtureHome(t), platform: "linux", agySignedIn: () => false,
    getBrowserStatus: async () => ({ effectiveBackend: capabilities.browser_agent, capabilities, installed: { aside: false, ego: false } }),
    getAuthStatus: async () => ({ providers: [] }), getCompanionStatus: async () => ({ settings: {} }),
    probeAside: () => assert.fail("no local probe"), checkComputerUse: () => ({ done: false }),
  });
  const { steps } = await service.handle("status");
  assert.equal(steps.browser.done, true);
  assert.deepEqual(steps.browser.capabilities, capabilities);
  assert.equal(steps.computerUse.done, true);
});
