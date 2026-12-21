import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { PI_PACKAGES, PI_VERSION, resolvePiRuntime } from "../resolve-runtime.mjs";

const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// 레지스트리 tarball 의 SRI. 락이 진짜 값을 들고 있는지 보는 독립 기준이라
// 락에서 읽으면 동어반복이 된다 — 그래서 손으로 박는다.
//
// Independently fetched via npm registry package metadata (dist.integrity).
const expectedIntegrity = {
  "@earendil-works/pi-agent-core":
    "sha512-dxsOeeJIWmTJyWPFvQkfCZcQCLlmqcmRRNnxjzJ6RbgedqqPqs1XfxyXgKd1zllgk7oXAk54Iw6tFb+1F6GC5g==",
  "@earendil-works/pi-ai":
    "sha512-hLqgzg3X5kNHgNAHo38LX/er0U3nDpsoO/bWRpGu79LcHzXv95oN1kuGx3xJBBIOu4TdEWhbZ0os2Bz7DEon8g==",
  "@earendil-works/pi-codemode":
    "sha512-IRnv8LrzH/6W7Eb84MZpOMZiMazBX6BrOvOeOGOoFVF09Aan7nAvv4RuFJ68PB33Jpt+GeZsdWKLqdA0ymXXBA==",
  "@earendil-works/pi-coding-agent":
    "sha512-9300XHCA+1ZeRH8QeDhA2JVKhDhRAtyUZ5/goIzDMy0dfmNH+K4/wtLZczrSy10KyULW3c2a6E8XLmHqr6rArg==",
  "@earendil-works/pi-mcp":
    "sha512-GI0f3pUrA1i2wk3kVlMslHeRwc+euBygW2EiZTWrUxRdRxgVZUSy4Z8sq87YwDpzYnUd0y22Atmm9ZGvzQJyVA==",
  "@earendil-works/pi-schema":
    "sha512-G3moKAoiX9rrv6OXdT4JFyOuzJB7rqbqWE2iYFS+gu0brg+vttdL3iitEoTqztcmPBVMHwtmCSt0fDE1f7WCBQ==",
  "@earendil-works/pi-telemetry":
    "sha512-70R8gy/oSRns1e58w1JJQiQjOtWcUdd7+uw5JJmtwRXkPZRsQGsJsmrZVs2qzlzadUKv8eNS9H7E4odUTXIqHw==",
  "@earendil-works/pi-tui":
    "sha512-EGXnXCExtIJ8Zl0VjSyeFz64rJ7Zu4Myheknr53R2AsfcPOrnoKbC1NlrNFK5H92B8S9SInXbOQVCMOWcsPIdg==",
};

function cleanEnv(profile) {
  const env = { ...process.env, PI_CODING_AGENT_DIR: profile };
  delete env.NODE_OPTIONS;
  return env;
}

function runNode(args, profile) {
  return spawnSync(process.execPath, args, {
    cwd: runtimeRoot,
    encoding: "utf8",
    env: cleanEnv(profile),
    timeout: 10_000,
  });
}

function assertSuccess(result, label) {
  assert.equal(result.error, undefined, `${label}: ${result.error?.message}`);
  assert.equal(result.signal, null, `${label}: terminated by ${result.signal}`);
  assert.equal(result.status, 0, `${label}: ${result.stderr}`);
}

test("lock pins hoisted stock Pi integrity and the Windows shim generator", () => {
  const manifest = JSON.parse(readFileSync(join(runtimeRoot, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(runtimeRoot, "package-lock.json"), "utf8"));

  for (const [packageName, integrity] of Object.entries(expectedIntegrity)) {
    const path = `node_modules/${packageName}`;
    const entry = lock.packages[path];
    assert.equal(entry.version, PI_VERSION, packageName);
    assert.equal(entry.resolved, `https://registry.npmjs.org/${packageName}/-/${packageName.split("/")[1]}-${PI_VERSION}.tgz`);
    assert.equal(entry.integrity, integrity, packageName);
  }

  assert.equal(manifest.dependencies["cmd-shim"], "8.0.0");
  assert.deepEqual(lock.packages["node_modules/cmd-shim"], {
    version: "8.0.0",
    resolved: "https://registry.npmjs.org/cmd-shim/-/cmd-shim-8.0.0.tgz",
    integrity:
      "sha512-Jk/BK6NCapZ58BKUxlSI+ouKRbjH1NLZCgJkYoab+vEHUY3f6OzpNBN9u7HFSv9J6TRDGs4PLOHezoKGaFRSCA==",
    license: "ISC",
    engines: { node: "^20.17.0 || >=22.9.0" },
  });
});

test("installed runtime exposes one coherent stock suite and an importable SDK", () => {
  const runtime = resolvePiRuntime({ root: runtimeRoot });
  assert.deepEqual(Object.keys(runtime.packages), PI_PACKAGES);

  const profile = realpathSync(mkdtempSync(join(tmpdir(), "rubato-pi-sdk-profile-")));
  try {
    const result = runNode(
      [
        "--input-type=module",
        "-e",
        'const sdk = await import(process.argv[1]); process.stdout.write(JSON.stringify({ version: sdk.VERSION, createAgentSession: typeof sdk.createAgentSession, discoverAndLoadExtensions: typeof sdk.discoverAndLoadExtensions }));',
        pathToFileURL(runtime.sdkEntry).href,
      ],
      profile,
    );
    assertSuccess(result, "SDK import");
    assert.deepEqual(JSON.parse(result.stdout), {
      version: PI_VERSION,
      createAgentSession: "function",
      discoverAndLoadExtensions: "function",
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test("bundled and unbundled CLI/RPC entries report the selected stock version", () => {
  const runtime = resolvePiRuntime({ root: runtimeRoot });
  const profile = realpathSync(mkdtempSync(join(tmpdir(), "rubato-pi-entry-profile-")));

  try {
    for (const [label, entry] of [
      ["bundled CLI", runtime.cliEntry],
      ["unbundled CLI", runtime.patchableCliEntry],
      ["bundled RPC", runtime.rpcEntry],
      ["unbundled RPC", runtime.patchableRpcEntry],
    ]) {
      const result = runNode([entry, "--version"], profile);
      assertSuccess(result, label);
      assert.equal(result.stdout.trim(), PI_VERSION, label);
      assert.equal(result.stderr, "", label);
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
