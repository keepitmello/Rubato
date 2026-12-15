import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBrowserMirrorService } from "../src/browser-mirror/service.mjs";

const code = execFileSync("bun", ["build", fileURLToPath(new URL("../overlay/apps/server/src/RubatoBrowserMirrorRoute.ts", import.meta.url)),
  "--format=cjs", "--packages=external", "--external=./*"], { encoding: "utf8" });
const mod = { exports: {} };
const mocks = { gen: fn => fn, unwrap: fn => fn, authorized: function* (_, req) { return req.gui; }, isLocalBridgeAuthorized: req => req.bridge };
Function("module", "exports", "require", code)(mod, mod.exports, () => mocks);
const { workerAccess, handleWorkerAction } = mod.exports;

test("bridge-only auth cannot authorize any interactive write or mint handles", () => {
  for (const action of ["worker-active", "worker-approve", "worker-reject", "worker-end", "worker-confirm-complete", "worker-reconcile"]) {
    assert.equal(workerAccess({}, { bridge: true, gui: false }, action)().next().value.allowed, false);
    assert.equal(workerAccess({}, { bridge: false, gui: true }, action)().next().value.allowed, true);
    assert.equal(handleWorkerAction({ desktopAction: assert.fail }, action, { interactive: true }, false).ok, false);
  }
  assert.equal(workerAccess({}, { bridge: true, gui: false }, "worker-progress")().next().value.allowed, true);
});

function fixture(t, exited = false) {
  const home = mkdtempSync(join(tmpdir(), "approval-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const id = randomUUID();
  const dir = join(home, ".rubato-pi/agent/sessions/thread-artifacts/research", id);
  mkdirSync(dir, { recursive: true });
  const save = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data));
  save("job.json", { id, name: "computer_use", backend: "cua", pid: exited ? -1 : process.pid, dir, started: 1 });
  save("progress.jsonl", {});
  const progressPath = join(dir, "progress.jsonl");
  const approval = { jobId: id, generation: 2, approvalId: randomUUID(), kind: "fill", actionDigest: "a", targetDigest: "b", expiresAt: 5000, redactedSummary: "fill" };
  if (exited) save("worker-result.json", { uncertain: true });
  save("cua-state.json", { version: 1, unresolved: exited, ...(exited ? { pending: { id: randomUUID(), kind: "fill" } } : { approval }) });
  let now = 1;
  const create = () => createBrowserMirrorService({ workerHome: home, now: () => now, reconcile: async p => p.kind === "fill" });
  const svc = create();
  const call = (action, body, gui = true) => handleWorkerAction(svc, "worker-" + action, body, gui);
  assert.equal(call("progress", { progressPath, interactive: true }, false).control, null);
  const { control } = call("progress", { progressPath });
  assert.ok(control.token);
  return { create, call, control, approval, progressPath, dir, expire() { now = 5000; } };
}

for (const action of ["approve", "reject"]) test(action + " is bound and consumed once", async t => {
  const { control, call, approval, progressPath } = fixture(t);
  for (const k of Object.keys(control)) assert.equal((await call(action, { ...control, [k]: "wrong" })).ok, false);
  assert.equal((await call(action, { ...control, progressPath })).ok, false);
  assert.ok((await call(action, control)).ok);
  assert.equal((await call(action, control)).ok, false);
  assert.equal(call("decision", { ...approval, actionDigest: "changed" }, false).decision, null);
  assert.equal(call("decision", approval, false).decision, action);
  assert.equal(call("decision", approval, false).decision, null);
});
test("expired handle cannot approve", async t => {
  const f = fixture(t); f.expire();
  assert.equal((await f.call("approve", f.control)).ok, false);
});
for (const [action, resolution] of [["reconcile", "controller_verified"], ["confirm-complete", "user_confirmed"], ["end", "ended"]]) {
  test("post-exit receipt: " + action, async t => {
    const { create, control, call, progressPath, dir } = fixture(t, true);
    assert.equal((await call(action, control)).resolution, resolution);
    assert.equal((await call(action, control)).ok, false);
    const reopened = create().getWorkerProgress({ progressPath, interactive: true });
    assert.equal(reopened.control, null);
    assert.equal(reopened.resolution, resolution);
    assert.equal(JSON.parse(readFileSync(join(dir, "worker-result.json"))).ok, resolution !== "ended");
  });
}

test("resident approval and Stop survive unmounted cards; bridge cannot mint handles", t => {
  const { create, dir, approval } = fixture(t);
  const service = create();
  assert.equal(service.registerWorker({ dir, pid: -1 }).ok, false);
  assert.ok(service.registerWorker({ dir, pid: process.pid }).ok);
  assert.equal(service.workerDecision(approval).reachable, false);
  const result = handleWorkerAction(service, "worker-active", {}, true);
  assert.equal(result.jobs[0].phase, "awaiting_approval");
  assert.equal(service.workerDecision(approval).reachable, true);
  assert.ok(service.stopDesktopWorker(result.jobs[0].control).ok);
});
