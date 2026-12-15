import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createBrowserMirrorService } from "../src/browser-mirror/service.mjs";

test("desktop stop is bound to a live server-owned job, not a caller path", (t) => {
  const home = mkdtempSync(join(tmpdir(), "worker-card-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let now = 0;
  const service = createBrowserMirrorService({ workerHome: home, now: () => now });
  const id = randomUUID();
  const dir = join(home, ".rubato-pi/agent/sessions/thread-artifacts/research", id);
  mkdirSync(dir, { recursive: true });
  const job = { dir, id, pid: process.pid, name: "computer_use", backend: "cua", started: 1 };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const progressPath = join(dir, "progress.jsonl");
  writeFileSync(progressPath, JSON.stringify({ event: "desktop", phase: "planning", seq: 1, app: "Notes", since: 123, secret: "omit-me" }));
  const progress = service.getWorkerProgress({ progressPath, interactive: true });
  assert.equal(progress.steps[0].since, 123);
  assert.doesNotMatch(JSON.stringify(progress), /omit-me/);
  assert.equal(service.stopDesktopWorker({ progressPath }).ok, false);
  assert.equal(service.stopDesktopWorker({ ...progress.control, jobId: randomUUID() }).ok, false);
  assert.equal(existsSync(join(dir, "worker-stop")), false);
  now += 61_000;
  assert.equal(service.stopDesktopWorker(progress.control).ok, false);
  const { control } = service.getWorkerProgress({ progressPath, interactive: true });
  assert.equal(service.stopDesktopWorker(control).ok, true);
  assert.equal(service.stopDesktopWorker(control).ok, true);
  assert.ok(existsSync(join(dir, "worker-stop")));
  writeFileSync(join(dir, "worker-result.json"), JSON.stringify({ stopped: true, uncertain: true }));
  assert.equal(service.stopDesktopWorker(control).ok, false);
  assert.equal(service.getWorkerProgress({ progressPath, interactive: true }).uncertain, true);
});

function overlay(file) {
  const path = fileURLToPath(new URL("../overlay/apps/" + file, import.meta.url));
  if (!file.endsWith("tsx")) return readFileSync(path, "utf8");
  return execFileSync("bun", ["build", path, "--format=cjs", "--packages=external", "--external=../*", "--external=./*"], { encoding: "utf8" });
}

for (const mode of ["stop", "approval", "receipt"]) test(`worker card executes ${mode} controls`, () => {
  const code = overlay("web/src/components/chat/RubatoWorkerCard.tsx");
  const buttons = [];
  const calls = [];
  const control = { jobId: "test", token: "one" };
  const progress = { control, done: mode === "receipt", [mode]: { summary: "fill" }, steps: [{ summary: "Notes", since: 1000 }] };
  function jsx(type, props) {
    if (type === "button") buttons.push(props);
    return props.children;
  }
  const state = [false, progress, "idle", 6000];
  const modules = { jsx, jsxDEV: jsx, jsxs: jsx, useEffect() {}, useState: () => [state.shift(), () => {}],
    useTurnItemDetail: () => ({}), turnItemNeedsDetailFetch: () => false, cn: () => "",
    toolOutputText: () => "Progress: /test/progress.jsonl", workCardModelLabel: () => "",
    postBrowserMirror: async (...args) => { calls.push(args); return { ok: true }; } };
  const mod = { exports: {} };
  Function("module", "exports", "require", code)(mod, mod.exports, () => modules);
  const view = mod.exports.RubatoTimelineWorkerCard({ projectedItem: { item: { type: "dynamic_tool", toolName: "computer_use" } }, environmentId: "local" });
  if (mode !== "stop") {
    const actions = mode === "receipt" ? [["Check again", "reconcile"], ["I verified it completed", "confirm-complete"], ["End task", "end"]]
      : [["Approve once", "approve"], ["Reject", "reject"]];
    assert.doesNotMatch(JSON.stringify(view), /Retry/);
    for (const [label, action] of actions) {
      buttons.find(b => b.children === label).onClick();
      assert.deepEqual(calls.pop(), ["local", "worker-" + action, control]);
    }
    return;
  }
  assert.match(JSON.stringify(view), /5초/);
  buttons.find((button) => button.children === "중단").onClick();
  assert.deepEqual(calls, [["local", "worker-stop", control]]);
});
