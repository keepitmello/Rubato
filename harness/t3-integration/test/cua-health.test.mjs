import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { repairRegistration, syncCuaDriverWithAppUpdate } from "../overlay/apps/desktop/src/permissions/CuaDaemon.ts";
import { driverHealth } from "../../pi-runtime/features/media-tools/src/research/cua-health.mjs";

test("skipped direct capture and bundle mismatch do not imply lost AX", () => {
  const status = driverHealth({ checks: [{ name: "bundle_identity", status: "fail" },
    { name: "screen_capture_capability", status: "skip" }] }, { probes: [{ label: "duplicate copies", status: "warn" }] });
  assert.equal(status.captureVerified, false);
  assert.equal(status.bundleMismatch, true);
  assert.equal(status.accessibilityDenied, false);
  assert.equal(status.duplicate, true);
});

test("registration repair requires live findings, confirmation and an exclusive desktop lease", async t => {
  const home = mkdtempSync(join(tmpdir(), "cua-repair-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, "desktop.sqlite");
  const db = new DatabaseSync(path);
  let calls = 0;
  const run = (approve, found) => repairRegistration(path, async () => approve, async () => found, async () => calls++);
  db.exec("BEGIN IMMEDIATE");
  await assert.rejects(run(true, true));
  db.close();
  assert.equal(await run(false, true), false);
  assert.equal(await run(true, false), false);
  assert.equal(calls, 0);
  assert.equal(await run(true, true), true);
  assert.equal(calls, 1);
});

test("syncCuaDriverWithAppUpdate updates once per Rubato version, skips when busy or uninstalled, and retries after offline check", async t => {
  const root = mkdtempSync(join(tmpdir(), "cua-autoupdate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const statePath = join(root, ".rubato", "cua-driver-synced-version");
  const lockPath = join(root, ".rubato", "desktop.sqlite");

  let checks = 0, updates = 0, starts = 0;
  const makeHost = (overrides = {}) => ({
    appVersion: "0.1.85",
    statePath,
    lockPath,
    installed: async () => true,
    checkUpdate: async () => { checks++; return { updateAvailable: true }; },
    applyUpdate: async () => { updates++; },
    ensureRunning: async () => { starts++; },
    ...overrides,
  });

  // Uninstalled users are never touched.
  assert.equal(await syncCuaDriverWithAppUpdate(makeHost({ installed: async () => false })), "not-installed");
  assert.equal(checks + updates + starts, 0);

  // Offline check-update does not lock out future attempts and still starts the daemon.
  assert.equal(await syncCuaDriverWithAppUpdate(makeHost({ checkUpdate: async () => null })), "check-failed");
  assert.equal(updates, 0);
  assert.equal(starts, 1);

  // Active desktop lease defers update cleanly without marking the version synced.
  const { mkdirSync: mk } = await import("node:fs");
  mk(join(root, ".rubato"), { recursive: true });
  const busyDb = new DatabaseSync(lockPath);
  busyDb.exec("BEGIN IMMEDIATE");
  assert.equal(await syncCuaDriverWithAppUpdate(makeHost()), "busy");
  busyDb.close();
  assert.equal(updates, 0);

  // Once free, updates once and records the app version so repeat launches skip check/update.
  assert.equal(await syncCuaDriverWithAppUpdate(makeHost()), "updated");
  assert.equal(updates, 1);
  assert.equal(await syncCuaDriverWithAppUpdate(makeHost()), "already-synced");
  assert.equal(updates, 1);

  // Next Rubato release version triggers a fresh check and records up-to-date.
  const beforeChecks = checks;
  assert.equal(await syncCuaDriverWithAppUpdate(makeHost({
    appVersion: "0.1.86",
    checkUpdate: async () => { checks++; return { updateAvailable: false }; },
  })), "up-to-date");
  assert.equal(checks, beforeChecks + 1);
  assert.equal(updates, 1);
});
import { createComputerUseService } from '../src/computer-use/service.mjs';
import { writeFileSync } from 'node:fs';

test('anonymous export reconstructs only safe enums, booleans, version and bounded counters', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cua-diagnostics-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const privateValue = 'PRIVATE /Users/private/example someone@example.org';
  const service = createComputerUseService({ env: { HOME: root }, platform: 'darwin' });
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(root, '.rubato'));
  writeFileSync(join(root, '.rubato/desktop-usage.json'), JSON.stringify({ turns: 42, elapsed: 2310,
    processed: 1510, code: privateValue, url: privateValue, prompt: privateValue, stderr: privateValue }));
  const data = await service.handle('diagnostics', { version: privateValue, accessibility: 'denied',
    screenRecording: privateValue, diagnostics: { duplicate: true, bundleMismatch: privateValue, path: privateValue } });
  assert.deepEqual(data, { schema: 1, platform: 'darwin', nodeMajor: Number(process.versions.node.split('.')[0]),
    driver: null, accessibility: 'denied', screenRecording: 'unknown', duplicate: true, bundleMismatch: false,
    turns: 25, seconds: 2, thousandsOfTokens: 2, errorCode: null });
});
