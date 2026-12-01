import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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

test("macOS service supports switching between aside and ego and saving ego model/thinking", async (t) => {
  const configPath = makeTmp(t);
  const service = createBrowserAgentService({
    configPath,
    platform: "darwin",
    detectInstalled: () => ({ aside: true, ego: true }),
  });

  const s0 = await service.handle("status");
  assert.equal(s0.effectiveBackend, "aside");
  assert.equal(s0.asideSupported, true);
  assert.deepEqual(s0.installed, { aside: true, ego: true });

  const s1 = await service.handle("update", {
    backend: "ego",
    egoModel: "anthropic/claude-haiku-5-5",
    egoThinking: "minimal",
  });
  assert.equal(s1.effectiveBackend, "ego");
  assert.equal(s1.egoModel, "anthropic/claude-haiku-5-5");
  assert.equal(s1.egoThinking, "minimal");
});

test("Windows service defaults to ego and rejects aside with 400", async (t) => {
  const configPath = makeTmp(t);
  const service = createBrowserAgentService({
    configPath,
    platform: "win32",
    detectInstalled: () => ({ aside: false, ego: true }),
  });

  const statusRes = await handleBrowserAgentRequest(
    service,
    new Request("http://local/rubato/browser-agent/status", { method: "POST", body: "{}" }),
  );
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json();
  assert.equal(statusBody.effectiveBackend, "ego");
  assert.equal(statusBody.asideSupported, false);

  const badRes = await handleBrowserAgentRequest(
    service,
    new Request("http://local/rubato/browser-agent/update", {
      method: "POST",
      body: JSON.stringify({ backend: "aside" }),
    }),
  );
  assert.equal(badRes.status, 400);
  const badBody = await badRes.json();
  assert.equal(badBody.error.code, "aside-unsupported");
});
