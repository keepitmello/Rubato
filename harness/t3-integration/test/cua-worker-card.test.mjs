import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { uncertainDesktopResult } from "../../pi-runtime/features/media-tools/src/research/worker-control.mjs";
import { createBrowserMirrorService, reconcileInEngine } from "../src/browser-mirror/service.mjs";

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
  return execFileSync("bun", ["build", path, "--format=cjs", "--packages=external", "--external=../*", "--external=./*"], { encoding: "utf8" });
}

for (const mode of ["stop", "approval", "receipt", "destructive"]) test(`worker card executes ${mode} controls`, async (t) => {
  const code = overlay("web/src/components/chat/RubatoWorkerCard.tsx");
  const buttons = [];
  const calls = [];
  const progress = mode !== "stop" ? await receiptThroughHttp(t, mode) : {
    control: { jobId: "test", token: "one" }, done: false, [mode]: { summary: "fill", expiresAt: 9000 }, steps: [{ summary: "Notes", since: 1000 }] };
  const { control } = progress;
  function jsx(type, props) {
    if (type?.name === "ApprovalActions") return type(props);
    if (type === "button") buttons.push(props);
    return props.children;
  }
  const state = [false, progress, "idle", 6000, null, false, false, false, Date.now()];
  const modules = { jsx, jsxDEV: jsx, jsxs: jsx, useEffect() {}, useState: () => [state.shift(), () => {}],
    useTurnItemDetail: () => ({}), turnItemNeedsDetailFetch: () => false, cn: () => "",
    toolOutputText: () => "Progress: /test/progress.jsonl", workCardModelLabel: () => "",
    postBrowserMirror: async (...args) => { calls.push(args); return { ok: true }; } };
  const mod = { exports: {} };
  Function("module", "exports", "require", code)(mod, mod.exports, () => modules);
  const view = mod.exports.RubatoTimelineWorkerCard({ projectedItem: { item: { type: "dynamic_tool", toolName: "computer_use" } }, environmentId: "local" });
  if (mode !== "stop") {
    if (mode === "destructive") {
      assert.match(JSON.stringify(view), /삭제 확인/);
      buttons.find(b => b.children === "요청 검토").onClick({ detail: 1 });
      assert.equal(calls.length, 0);
      return;
    }
    if (mode === "approval") {
      const approve = buttons.find(b => b.children === "한 번 승인");
      for (const key of ["Enter", " "]) {
        let prevented = false;
        approve.onKeyDown({ key, repeat: true, nativeEvent: {}, preventDefault() { prevented = true; } });
        assert.ok(prevented);
      }
      approve.onClick({ detail: 2 });
      assert.equal(calls.length, 0);
    }
    const actions = mode === "receipt" ? [["다시 확인", "reconcile"], ["완료를 직접 확인했어요", "confirm-complete"], ["작업 종료", "end"]]
      : [["한 번 승인", "approve"], ["거절", "reject"]];
    assert.doesNotMatch(JSON.stringify(view), /Retry/);
    assert.match(JSON.stringify(view), mode === "receipt" ? /Chat · Send/ : /승인 대기/);
    for (const [label, action] of actions) {
      buttons.find(b => b.children === label).onClick({ detail: 1 });
      assert.deepEqual(calls.pop(), ["local", "worker-" + action, control]);
    }
    return;
  }
  assert.match(JSON.stringify(view), /5초/);
  buttons.find((button) => button.children === "중단").onClick();
  assert.deepEqual(calls, [["local", "worker-stop", control]]);
});

const readback = { pid: 1, window: 2, context: "a".repeat(64), identity: "b".repeat(64), expected: "c".repeat(64) };
async function receiptThroughHttp(t, mode) {
  const home = mkdtempSync(join(tmpdir(), "worker-http-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const id = randomUUID();
  const dir = join(home, ".rubato-pi/agent/sessions/thread-artifacts/research", id);
  mkdirSync(dir, { recursive: true });
  const save = (name, value) => writeFileSync(join(dir, name), JSON.stringify(value));
  save("job.json", { dir, id, pid: mode !== "receipt" ? process.pid : -1, name: "computer_use", backend: "cua", started: 1 });
  save("progress.jsonl", {});
  const state = { version: 1, unresolved: true, pending: { id: randomUUID(), readback, redactedSummary: "Chat · Send" } };
  if (mode !== "receipt") {
    save("cua-state.json", { version: 1, unresolved: false, approval: { severity: mode === "destructive" ? "destructive" : "reversible", jobId: id, approvalId: randomUUID(), generation: 1,
      redactedSummary: "Finder", expiresAt: Date.now() + 90000 } });
  } else {
    save("cua-state.json", state);
    save("worker-result.json", uncertainDesktopResult(state));
  }
  const service = createBrowserMirrorService({ workerHome: home });
  const modules = { readPreparedConnection: () => ({ httpBaseUrl: "http://localhost", httpAuthorization: { token: "user" } }),
    TaggedError: () => () => Error, is: () => () => false, optionalKey: () => null };
  const mod = { exports: {} };
  const fetch = async (_, init) => Response.json(service.getWorkerProgress({ ...JSON.parse(init.body), interactive: true }));
  Function("module", "exports", "require", "fetch", overlay("web/src/state/rubatoHttp.ts"))(mod, mod.exports, () => modules, fetch);
  const result = await mod.exports.postRubato("local", "/rubato/browser-mirror", "worker-progress", { progressPath: join(dir, "progress.jsonl") }, "workers");
  if (mode === "receipt") assert.ok(result.done && result.uncertain && result.workerError && result.receipt.canReconcile);
  return result;
}

test("packaged readback executes staged entry without checkout modules", async t => {
  const root = mkdtempSync(join(tmpdir(), "worker-packaged-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const piRoot = join(root, "engine/pi");
  const dir = join(piRoot, "rubato-features/media-tools/src/research");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cua-worker-run.mjs"), `if (process.argv[2] === "--readback" && JSON.parse(process.argv[3]).pid === 1) console.log("verified");`);
  assert.equal(await reconcileInEngine({ readback }, { engine: { piRoot } }), true);
  assert.equal(await reconcileInEngine({}, { engine: { piRoot } }), false);
});

test("Korean desktop dictation reaches the ordinary composer without authorizing an action", async () => {
  const { voiceEdits } = await import("../voice-edits.mjs");
  const wiring = voiceEdits["apps/web/src/components/chat/ChatComposer.tsx"].find(([, code]) => code.includes("commitDraft:"))[1];
  const body = wiring.split("commitDraft: (text, cursor) => {")[1].split("\n    },")[0];
  const commit = Function("text", "cursor", "promptRef", "setPrompt", "setComposerCursor", "setComposerTrigger", "window",
    "collapseExpandedComposerCursor", body);
  const prompt = "계산기에서 최근 계산 결과를 읽어 줘";
  const ref = {};
  let draft;
  commit(prompt, prompt.length, ref, value => { draft = value; }, () => {}, () => {}, { requestAnimationFrame() {} }, (_, index) => index);
  assert.equal(ref.current, prompt);
  assert.equal(draft, prompt);
});
