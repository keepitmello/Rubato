import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { repairRegistration } from "../overlay/apps/desktop/src/permissions/CuaDaemon.ts";
import { driverHealth } from "../../pi-runtime/features/media-tools/src/research/cua-v2/health.mjs";

test("0.73.7 skipped direct capture and bundle mismatch do not imply lost AX", () => {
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
