import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createBrowserAgentService,
  handleBrowserAgentRequest,
} from "../src/browser-agent/service.mjs";

function makeTmp(t) {
  const dir = mkdtempSync(join(tmpdir(), "rubato-ba-svc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "browser-agent.json");
}

test("macOS service supports switching between aside and ego with simplified backend-only status", async (t) => {
  const configPath = makeTmp(t);
  const service = createBrowserAgentService({
    configPath,
    platform: "darwin",
    detectInstalled: () => ({ aside: true, ego: true }),
  });

  const s0 = await service.handle("status");
  assert.equal(s0.effectiveBackend, "ego");
  assert.equal(s0.asideSupported, true);
  assert.deepEqual(s0.installed, { aside: true, ego: true });
  assert.equal("egoModels" in s0, false);
  assert.equal("validTiers" in s0, false);

  const s1 = await service.handle("update", { backend: "aside" });
  assert.equal(s1.effectiveBackend, "aside");
  assert.equal((await service.handle("status")).backend, "aside");
});

test("Windows service defaults to ego and allows switching between aside and ego", async (t) => {
  const configPath = makeTmp(t);
  const service = createBrowserAgentService({
    configPath,
    platform: "win32",
    detectInstalled: () => ({ aside: true, ego: true }),
  });

  const statusRes = await handleBrowserAgentRequest(
    service,
    new Request("http://local/rubato/browser-agent/status", { method: "POST", body: "{}" }),
  );
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json();
  assert.equal(statusBody.effectiveBackend, "ego");
  assert.equal(statusBody.asideSupported, true);
  assert.deepEqual(statusBody.installed, { aside: true, ego: true });

  const switchRes = await handleBrowserAgentRequest(
    service,
    new Request("http://local/rubato/browser-agent/update", {
      method: "POST",
      body: JSON.stringify({ backend: "ego" }),
    }),
  );
  assert.equal(switchRes.status, 200);
  const switchBody = await switchRes.json();
  assert.equal(switchBody.effectiveBackend, "ego");
  assert.equal(switchBody.asideSupported, true);

  const switchBackRes = await handleBrowserAgentRequest(
    service,
    new Request("http://local/rubato/browser-agent/update", {
      method: "POST",
      body: JSON.stringify({ backend: "aside" }),
    }),
  );
  assert.equal(switchBackRes.status, 200);
  const switchBackBody = await switchBackRes.json();
  assert.equal(switchBackBody.effectiveBackend, "aside");
});

test("Windows service detects Aside CLI under LOCALAPPDATA\\Aside\\CLI\\current\\aside.exe", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rubato-ba-win-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const localAppData = join(dir, "AppData", "Local");
  const currentDir = join(localAppData, "Aside", "CLI", "current");
  mkdirSync(currentDir, { recursive: true });
  writeFileSync(join(currentDir, "aside.exe"), "");

  const service = createBrowserAgentService({
    configPath: join(dir, "browser-agent.json"),
    platform: "win32",
    env: { USERPROFILE: dir, LOCALAPPDATA: localAppData, PATH: "" },
  });
  const status = await service.handle("status");
  assert.equal(status.asideSupported, true);
  assert.equal(status.installed.aside, true);
});
