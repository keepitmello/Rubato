import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  collectSessionPendingWork,
  createAgyLeadControlServer,
} from "../agy-native-tools.mjs";
import { agyIdleEdits, agyIdleOverlays } from "../agy-idle-edits.mjs";
import {
  agyControlEndpointFile,
  readAgyControlEndpoint,
  removeAgyControlEndpoint,
  writeAgyControlEndpoint,
} from "../src/session-state.mjs";
import { defaultAgySpeedStateDir } from "../src/agy-speed.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const RUBATO_AGY_IDLE_TS = path.join(ROOT, "overlay/apps/server/src/provider/RubatoAgyIdle.ts");

test("collectSessionPendingWork and control server /pending-work cover agents, teams, bash/monitor, research, and detached eval", async (t) => {
  let taskActive = 1;
  let terminalActive = 0;
  let terminalWatching = 0;
  let terminalRunningBackgrounds = 0;
  let researchActive = 0;
  const detachedEvalIds = new Set();

  const fakeSession = {
    extensionRunner: {
      extensions: [
        {
          rpcHandlers: new Map([
            ["rubato.task.pending-work", async () => ({ active: taskActive, undelivered: 0 })],
            ["rubato.terminal.pending-work", async () => ({ active: terminalActive, undelivered: 0, watching: terminalWatching, runningBackgrounds: terminalRunningBackgrounds })],
            ["rubato.terminal.awaited-wakes", async () => ({
              items: terminalActive > 0 ? [{ id: "mon_1", description: "deploy watcher" }] : [],
            })],
            ["rubato.research.pending-work", async () => ({ active: researchActive, undelivered: 0 })],
          ]),
        },
      ],
    },
  };

  const server = await createAgyLeadControlServer(fakeSession, {
    getPendingWork: () => collectSessionPendingWork(fakeSession, { detachedEvalIds }),
  });
  t.after(() => server.close());

  const probe = async () => {
    const res = await fetch(`${server.url}/pending-work`, {
      headers: { authorization: server.token },
    });
    assert.equal(res.status, 200);
    return await res.json();
  };

  // 1. Active subagent / team blocks sleep.
  let body = await probe();
  assert.equal(body.pending, true);
  assert.equal(body.active, 1);

  // 2. Background bash / monitor blocks sleep.
  taskActive = 0;
  terminalActive = 1;
  body = await probe();
  assert.equal(body.pending, true);
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].id, "mon_1");

  // 3. Active deep_research blocks sleep.
  terminalActive = 0;
  researchActive = 1;
  body = await probe();
  assert.equal(body.pending, true);

  // 4. Detached eval blocks sleep.
  researchActive = 0;
  detachedEvalIds.add("cell_42");
  body = await probe();
  assert.equal(body.pending, true);
  assert.equal(body.items[0].id, "eval:cell_42");

  // 5. A live watch that already reported holds no turn, but sleeping would kill it.
  detachedEvalIds.clear();
  terminalWatching = 1;
  body = await probe();
  assert.equal(body.pending, true);
  assert.equal(body.active, 0);
  assert.equal(body.watching, 1);
  assert.deepEqual(body.items, []);

  // 5b. A live unbounded background bash past its 30m one-shot cap still blocks sleep.
  terminalWatching = 0;
  terminalRunningBackgrounds = 1;
  body = await probe();
  assert.equal(body.pending, true);
  assert.equal(body.active, 0);
  assert.equal(body.runningBackgrounds, 1);

  // 6. All background work settled -> eligible for idle sleep.
  terminalRunningBackgrounds = 0;
  body = await probe();
  assert.equal(body.pending, false);
  assert.equal(body.active, 0);
  assert.equal(body.undelivered, 0);
  assert.deepEqual(body.items, []);

  // 7. Auth & Origin protections on /pending-work.
  const noAuth = await fetch(`${server.url}/pending-work`);
  assert.equal(noAuth.status, 403);
  const badOrigin = await fetch(`${server.url}/pending-work`, {
    headers: { authorization: server.token, origin: "http://evil.local" },
  });
  assert.equal(badOrigin.status, 403);
});

test("removeAgyControlEndpoint preserves a newer session endpoint on the same daemon PID", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "rb-agy-ctrl-token-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const oldEp = { url: "http://127.0.0.1:41001", token: "Bearer old-token", pid: process.pid };
  const newEp = { url: "http://127.0.0.1:41001", token: "Bearer new-token", pid: process.pid };

  writeAgyControlEndpoint(dir, "thread-same-pid", oldEp);
  writeAgyControlEndpoint(dir, "thread-same-pid", newEp);

  // Closing the old session on the same daemon PID must NOT erase the replacement endpoint.
  assert.equal(removeAgyControlEndpoint(dir, "thread-same-pid", process.pid, oldEp.token), false);
  assert.deepEqual(readAgyControlEndpoint(dir, "thread-same-pid"), newEp);

  // Closing the current session DOES remove it.
  assert.equal(removeAgyControlEndpoint(dir, "thread-same-pid", process.pid, newEp.token), true);
  assert.equal(existsSync(agyControlEndpointFile(dir, "thread-same-pid")), false);
});

test("RubatoAgyIdle overlay handles timeout env parsing and live /pending-work probing", async (t) => {
  // Verify the TypeScript overlay directly (strip Effect import for standalone node:test execution).
  const dir = await mkdtemp(path.join(tmpdir(), "rb-agy-idle-overlay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const source = await readFile(RUBATO_AGY_IDLE_TS, "utf8");
  assert.match(source, /DEFAULT_AGY_IDLE_TIMEOUT_MS = 30 \* 60 \* 1000/);
  assert.match(source, /AGY_IDLE_TIMEOUT_ENV = "RUBATO_AGY_IDLE_TIMEOUT_MS"/);

  // Create a minimal shim for effect/Effect so we can execute RubatoAgyIdle.ts natively under Node TS.
  const shimDir = path.join(dir, "shim");
  await mkdir(shimDir, { recursive: true });
  const runnable = source
    .replace('import * as Effect from "effect/Effect";', "const Effect = { promise: (f) => f, tryPromise: (f) => ({ pipe: () => f }), catchCause: () => (x) => x, succeed: (v) => v };")
    .replace(/: Effect.Effect<boolean>/g, "");
  const runnableFile = path.join(shimDir, "RubatoAgyIdle.ts");
  await writeFile(runnableFile, runnable);

  const mod = await import(`file://${runnableFile}`);
  assert.equal(mod.resolveAgyIdleTimeoutMs({}), 30 * 60 * 1000);
  assert.equal(mod.resolveAgyIdleTimeoutMs({ RUBATO_AGY_IDLE_TIMEOUT_MS: "2500" }), 2500);
  assert.equal(mod.resolveAgyIdleTimeoutMs({ RUBATO_AGY_IDLE_TIMEOUT_MS: "invalid" }), 30 * 60 * 1000);
  assert.equal(mod.resolveAgyIdleTimeoutMs({ RUBATO_AGY_IDLE_TIMEOUT_MS: "0" }), 30 * 60 * 1000);

  // Live control server probe.
  let active = 1;
  const fakeSession = {
    extensionRunner: {
      extensions: [{ rpcHandlers: new Map([["rubato.task.pending-work", async () => ({ active, undelivered: 0 })]]) }],
    },
  };
  const control = await createAgyLeadControlServer(fakeSession);
  t.after(() => control.close());
  writeAgyControlEndpoint(dir, "thread-idle-check", control);

  assert.equal(await mod.hasRubatoAgyPendingWork("thread-idle-check", { stateDir: dir }), true);
  active = 0;
  assert.equal(await mod.hasRubatoAgyPendingWork("thread-idle-check", { stateDir: dir }), false);

  // Live PID + unreachable server fails safe (blocks eviction).
  assert.equal(
    await mod.hasRubatoAgyPendingWork("thread-idle-check", {
      stateDir: dir,
      fetchImpl: () => Promise.reject(new Error("timeout")),
    }),
    true,
  );

  // Missing thread has no pending work.
  assert.equal(await mod.hasRubatoAgyPendingWork("thread-absent", { stateDir: dir }), false);

  // Default state directory resolution (NO explicit stateDir) matches defaultAgySpeedStateDir.
  const fakeHome = await mkdtemp(path.join(tmpdir(), "rb-agy-idle-defhome-"));
  t.after(() => rm(fakeHome, { recursive: true, force: true }));
  const expectedDir = defaultAgySpeedStateDir({ HOME: fakeHome }, fakeHome);
  assert.equal(mod.defaultAgyStateDir({ HOME: fakeHome }), expectedDir);
  assert.ok(expectedDir.endsWith(path.join("userdata", "rubato-session-state")));
  const customT3 = path.join(fakeHome, "custom-t3");
  assert.equal(
    mod.defaultAgyStateDir({ HOME: fakeHome, T3CODE_HOME: customT3 }),
    defaultAgySpeedStateDir({ HOME: fakeHome, T3CODE_HOME: customT3 }, fakeHome),
  );
  active = 1;
  writeAgyControlEndpoint(expectedDir, "thread-default-dir", control);
  assert.equal(await mod.hasRubatoAgyPendingWork("thread-default-dir", { env: { HOME: fakeHome } }), true);

  // HTTP 403/404 from a live shared daemon means stale/closed session token -> false (do not pin).
  for (const status of [403, 404]) {
    assert.equal(
      await mod.hasRubatoAgyPendingWork("thread-default-dir", {
        env: { HOME: fakeHome },
        pidIsAlive: () => true,
        fetchImpl: async () => new Response("", { status }),
      }),
      false,
    );
  }
});

test("agyIdleEdits wire timeout, pending-approval protection, and Rubato MCP pending-work into T3 targets", async () => {
  assert.ok(agyIdleOverlays.includes("apps/server/src/provider/RubatoAgyIdle.ts"));
  assert.ok(agyIdleOverlays.includes("apps/server/src/provider/RubatoAgyIdle.test.ts"));
  assert.ok(Array.isArray(agyIdleEdits["apps/server/src/orchestration-v2/ProviderSessionManager.ts"]));
  assert.ok(Array.isArray(agyIdleEdits["packages/provider-acp/src/server/adapter.ts"]));
  assert.ok(Array.isArray(agyIdleEdits["apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts"]));

  // If T3_SOURCE is present, verify the full combined edits transform and reverse cleanly on the pinned commit.
  const t3Source = process.env.T3_SOURCE || "/Users/wy/.rubato/t3-source";
  if (!existsSync(path.join(t3Source, ".git"))) return;
  const pin = JSON.parse(await readFile(path.join(ROOT, "upstream.json"), "utf8"));
  const { applyIntegration, integrationOverlays } = await import("../apply.mjs");
  const tmp = await mkdtemp(path.join(tmpdir(), "rb-agy-idle-apply-"));
  try {
    for (const rel of Object.keys(pin.targets)) {
      await mkdir(path.dirname(path.join(tmp, rel)), { recursive: true });
      await writeFile(path.join(tmp, rel), execFileSync("git", ["-C", t3Source, "show", `${pin.upstreamCommit}:${rel}`], { maxBuffer: 1 << 28 }));
    }
    for (const rel of integrationOverlays) {
      await mkdir(path.dirname(path.join(tmp, rel)), { recursive: true });
    }
    const applied = await applyIntegration({ t3: tmp });
    assert.equal(applied.compatible, true);

    const psm = await readFile(path.join(tmp, "apps/server/src/orchestration-v2/ProviderSessionManager.ts"), "utf8");
    assert.match(psm, /runtime\.idleTimeoutMs \?\?/);
    assert.match(psm, /runtime\.driver === "antigravity"\s*\? resolveAgyIdleTimeoutMs\(\)/);
    assert.match(psm, /hasPendingRuntimeRequests/);
    assert.match(psm, /keepIf: hasPendingRuntimeRequests/);
    assert.match(psm, /const remaining = \(yield\* Ref\.get\(sessions\)\)\.get\(key\);/);

    const piAdapter = await readFile(path.join(tmp, "packages/provider-pi/src/server/adapter.ts"), "utf8");
    assert.match(piAdapter, /get idleTimeoutMs\(\)/);
    assert.match(piAdapter, /options\.hasPendingBackgroundWork\(input\.threadId\)/);

    const acp = await readFile(path.join(tmp, "packages/provider-acp/src/server/adapter.ts"), "utf8");
    assert.match(acp, /hasExtraPendingBackgroundWork/);
    assert.match(acp, /\(followsAgentWorkState \|\| flavor\.wakeOnDetachedRequest\) && agentRequests\.size > 0/);

    const agyAdapter = await readFile(path.join(tmp, "apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts"), "utf8");
    assert.match(agyAdapter, /hasExtraPendingBackgroundWork: \(threadId\) => hasRubatoAgyPendingWorkEffect\(threadId\)/);

    const removed = await applyIntegration({ t3: tmp, remove: true });
    assert.equal(removed.compatible, true);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
