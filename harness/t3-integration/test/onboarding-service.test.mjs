import assert from "node:assert/strict";
import test from "node:test";
import { createOnboardingService, handleOnboardingRequest } from "../src/onboarding/service.mjs";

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
