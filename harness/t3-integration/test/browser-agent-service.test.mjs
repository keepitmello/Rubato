import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("worker availability includes every usable capability without changing the local installation", async t => {
  const capabilities = { browser_agent: "aside", deep_research: "aside", computer_use: "cua", gemini_task: "gemini" };
  const service = createBrowserAgentService({
    platform: "linux", configPath: makeTmp(t), detectInstalled: () => ({ aside: false, ego: false }),
    relay: async () => ({ peers: [{ capabilities }] }),
  });
  const status = await service.handle("status");
  assert.deepEqual(status.capabilities, capabilities);
  assert.equal(status.effectiveBackend, "aside");
  assert.equal(status.installed.aside, false);
});

test("the loopback client and peer job host run an Aside CLI subprocess and transfer only its answer", { skip: process.platform === "win32" }, async t => {
  const { createServer } = await import("node:http");
  const { dirname } = await import("node:path");
  const { createPeerWorker } = await import("../src/peer-worker.mjs");
  const { researchJobs, BROWSER_AGENT } = await import("../../pi-runtime/features/media-tools/src/research/jobs.mjs");
  const { callPeerWorker } = await import("../../pi-runtime/features/media-tools/src/research/peer-worker.mjs");
  const configPath = makeTmp(t);
  const root = dirname(configPath);
  const bridge = join(root, "bridge.json");
  const previous = process.env.PATH;
  process.env.PATH = root;
  t.after(() => { process.env.PATH = previous; });
  writeFileSync(join(root, "aside"), `#!/bin/sh
[ "$1" = exec ] || exit 1
printf '%s\\n' '{"answer":"peer-side evidence"}'
`, { mode: 0o700 });
  const host = createPeerWorker({ createJobs: options => researchJobs({ ...options, notifyMirror: null, interval: 10 }) });
  const server = createServer(async (request, response) => {
    assert.equal(request.url, "/rubato/peer-worker/forward");
    assert.equal(request.headers.authorization, "Bearer fixture");
    let data = "";
    for await (const chunk of request) data += chunk;
    const input = JSON.parse(data);
    const result = input.action === "discover" ? { peers: [{ environmentId: "mac", ...await host(root, "link", { action: "probe" }) }] }
      : await host(root, "link", input);
    response.end(JSON.stringify(result));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  writeFileSync(bridge, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, token: "fixture" }));
  const env = { HOME: root, PATH: "", RUBATO_T3_BRIDGE_PATH: bridge };
  const caller = researchJobs({ workerOptions: { env, platform: "linux" }, interval: 10,
    inlineRoot: () => join(root, "inline"), relay: (input, signal) => callPeerWorker(input, signal, env) });
  t.after(() => caller.close());
  const { result } = await caller.run(BROWSER_AGENT, { prompt: "docs" }, root, AbortSignal.timeout(5_000));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.backend, "aside");
  assert.ok(result.response.startsWith(join(root, "inline")));
  assert.equal(readFileSync(result.response, "utf8"), "peer-side evidence");
  writeFileSync(bridge, JSON.stringify({ url: "https://unpaired.invalid", token: "fixture" }));
  await assert.rejects(callPeerWorker({ action: "discover" }, undefined, env), /Invalid local bridge/);
});
