import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildWindowsCuaInstallerInvocation,
  CUA_WINDOWS_INSTALL_SCRIPT,
  repairRegistration,
  syncCuaDriverWithAppUpdate,
} from "../overlay/apps/desktop/src/permissions/CuaDaemon.ts";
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

test("Windows Cua Driver install/update avoids UAC autostart registration and stale-daemon Read-Host elevation", () => {
  const inv = buildWindowsCuaInstallerInvocation(
    { USERPROFILE: "C:\\Users\\alice", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
    "C:\\Users\\alice",
  );
  assert.equal(inv.file, "powershell.exe");
  assert.ok(!inv.args.includes("-NonInteractive"));
  assert.equal(inv.args.at(-1), CUA_WINDOWS_INSTALL_SCRIPT);
  assert.match(CUA_WINDOWS_INSTALL_SCRIPT, /https:\/\/cua\.ai\/driver\/install\.ps1/);
  assert.match(CUA_WINDOWS_INSTALL_SCRIPT, /-NoAutoStart\b/);
  assert.match(CUA_WINDOWS_INSTALL_SCRIPT, /-NoConnect\b/);
  assert.match(CUA_WINDOWS_INSTALL_SCRIPT, /-NoTest\b/);
  assert.equal(inv.env.CUA_DRIVER_NO_CONNECT, "1");
  assert.equal(inv.env.CUA_DRIVER_NO_TEST, "1");
  assert.equal(inv.env.CUA_DRIVER_RS_HOME, "C:\\Users\\alice\\.cua-driver");
  assert.equal(inv.env.CUA_DRIVER_RS_INSTALL_DIR, "C:\\Users\\alice\\AppData\\Local\\Programs\\Cua\\cua-driver\\bin");
  assert.equal(inv.stdin, "n\r\n");

  // Explicit user overrides are preserved.
  const custom = buildWindowsCuaInstallerInvocation({
    USERPROFILE: "C:\\Users\\alice",
    CUA_DRIVER_RS_HOME: "D:\\cua-home",
    CUA_DRIVER_RS_INSTALL_DIR: "D:\\cua-bin",
  });
  assert.equal(custom.env.CUA_DRIVER_RS_HOME, "D:\\cua-home");
  assert.equal(custom.env.CUA_DRIVER_RS_INSTALL_DIR, "D:\\cua-bin");

  // RubatoPermissions.ts must never invoke `cua-driver update --apply` or bare `irm ... | iex` on Windows.
  const permSource = readFileSync(
    fileURLToPath(new URL("../overlay/apps/desktop/src/permissions/RubatoPermissions.ts", import.meta.url)),
    "utf8",
  );
  assert.doesNotMatch(permSource, /irm https:\/\/cua\.ai\/driver\/install\.ps1 \| iex/);
  const cuaActionSrc = permSource.match(/async function cuaAction[\s\S]*?\n\}/)?.[0] ?? "";
  const winBranch = cuaActionSrc.match(/if \(process\.platform === "win32"\) \{[\s\S]*?return;\s*\}/)?.[0] ?? "";
  assert.match(winBranch, /buildWindowsCuaInstallerInvocation/);
  assert.doesNotMatch(winBranch, /update.*--apply/);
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
