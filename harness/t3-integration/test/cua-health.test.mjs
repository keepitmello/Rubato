import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { repairRegistration } from "../overlay/apps/desktop/src/permissions/CuaDaemon.ts";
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
