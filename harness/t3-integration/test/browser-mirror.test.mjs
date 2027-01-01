import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildAsideCaptureScript,
  buildAsideInputScript,
  buildEgoCaptureScript,
  buildEgoInputScript,
  createBrowserMirrorService,
  parseMarkedJson,
} from "../src/browser-mirror/service.mjs";
import { handleMcpRequest } from "../agy-mcp-server.mjs";

const MARKER = "RUBATO_MIRROR_JSON:";
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

test("the fresh mirror picks ego without opening the app for idle worker-only polling", async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "rubato-ego-mirror-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const svc = createBrowserMirrorService({
    platform: "darwin", env: { HOME: home },
    execFile: async () => assert.fail("an idle worker-only poll must not start the browser"),
  });
  t.after(() => svc.dispose());
  assert.equal(svc.getStatus().effectiveBackend, "ego");
  const frame = await svc.captureFrame({ workerOnly: true, force: true });
  assert.equal(frame.empty, true);
  assert.equal(frame.backend, "ego");
});

test("parseMarkedJson extracts JSON even with noisy stdout lines", () => {
  const out = "warning: something\n" + MARKER + '{"ok":true,"url":"https://example.com"}\ntrailer';
  assert.deepEqual(parseMarkedJson(out), { ok: true, url: "https://example.com" });
  assert.equal(parseMarkedJson("no marker here"), null);
});

test("sessionStart increments autoOpenSeq and sessionStop finalizes state", async () => {
  const calls = [];
  let clock = 1_700_000_000_000;
  const svc = createBrowserMirrorService({
    now: () => (clock += 1000),
    readSettings: () => ({ effectiveBackend: "aside" }),
    execFile: async (cmd, args) => {
      calls.push([cmd, args]);
      return { stdout: "", stderr: "" };
    },
  });

  const s1 = svc.sessionStart({ id: "s-1", backend: "ego", prompt: "open docs" });
  assert.equal(s1.autoOpenSeq, 1);
  assert.equal(svc.getStatus().activeSession?.backend, "ego");
  assert.equal(svc.getStatus().effectiveBackend, "ego");

  await svc.sessionStop({ id: "s-1", status: "completed" });
  assert.equal(svc.getStatus().activeSession, null);
  assert.equal(svc.getStatus().recentSessions[0]?.status, "completed");

  const s2 = svc.sessionStart({
    id: "s-2",
    backend: "aside",
    prompt: "check pricing",
    asideSessionId: "aside-xyz",
  });
  assert.equal(s2.autoOpenSeq, 2);
  const denied = await svc.sessionStop({ id: "s-2", status: "stopped", killBackend: true });
  assert.equal(denied.ok, false);
  assert.equal(calls.length, 0);
  svc.dispose();
});

test("captureFrame and sendInput dispatch to ego-browser and aside cleanly", async () => {
  const calls = [];
  let clock = 10_000;
  const svc = createBrowserMirrorService({
    platform: "darwin",
    now: () => (clock += 1000),
    readSettings: () => ({ effectiveBackend: "aside" }),
    execFile: async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "ego-browser" && args[2].includes("screenshot")) {
        return {
          stdout:
            MARKER +
            JSON.stringify({
              ok: true,
              backend: "ego",
              spaceId: 7,
              targetId: "t-ego",
              url: "https://ego.example",
              title: "Ego Page",
              width: 1280,
              height: 800,
              mimeType: "image/png",
              base64: TINY_PNG_B64,
              tabs: [{ targetId: "t-ego", title: "Ego Page", url: "https://ego.example", active: true }],
            }),
        };
      }
      if (cmd === "aside" && args[2].includes("screenshot")) {
        return {
          stdout:
            MARKER +
            JSON.stringify({
              ok: true,
              backend: "aside",
              targetId: "t-aside",
              url: "https://aside.example",
              title: "Aside Page",
              width: 1440,
              height: 900,
              mimeType: "image/jpeg",
              base64: TINY_PNG_B64,
              tabs: [{ targetId: "t-aside", title: "Aside Page", url: "https://aside.example", active: true }],
            }),
        };
      }
      return { stdout: MARKER + JSON.stringify({ ok: true }) };
    },
  });

  const asideFrame = await svc.captureFrame({ backend: "aside", force: true });
  assert.equal(asideFrame.ok, true);
  assert.equal(asideFrame.url, "https://aside.example");
  assert.equal(calls[0][0], "aside");

  const clickRes = await svc.sendInput({ action: "click", x: 120, y: 240 });
  assert.equal(clickRes.ok, true);
  assert.equal(calls[1][0], "aside");
  assert.match(calls[1][1][2], /mouse\.click/);

  await svc.sendInput({ action: "selectBackend", backend: "ego" });
  const egoFrame = await svc.captureFrame({ force: true });
  assert.equal(egoFrame.ok, true);
  assert.equal(egoFrame.url, "https://ego.example");
  assert.equal(calls[2][0], "ego-browser");

  const typeRes = await svc.sendInput({ action: "type", text: "hello" });
  assert.equal(typeRes.ok, true);
  assert.equal(calls[3][0], "ego-browser");
  assert.match(calls[3][1][2], /keyboard\.insertText/);

  // Verify script builders include expected API calls
  assert.match(buildEgoCaptureScript(), /listTaskSpaces/);
  assert.match(buildEgoInputScript("goto", { url: "https://x.test" }), /targetPage\.goto/);
  assert.match(buildAsideCaptureScript(), /listBrowserTabs/);
  assert.match(buildAsideInputScript("press", { key: "Enter" }), /keyboard\.press/);
  svc.dispose();
});

test("Aside capture and click work on Windows and Linux too", async () => {
  for (const platform of ["linux", "win32"]) {
    const calls = [];
    const svc = createBrowserMirrorService({
      platform,
      readSettings: () => ({ effectiveBackend: "aside" }),
      execFile: async (cmd, args, opts) => {
        calls.push([cmd, args, opts]);
        if (cmd === "aside" && args[2].includes("screenshot")) {
          return {
            stdout: `RUBATO_MIRROR_JSON:${JSON.stringify({
              ok: true,
              backend: "aside",
              targetId: "t-win",
              url: "https://aside.win.example",
              title: "Aside Win",
              viewport: { width: 1280, height: 720 },
              mimeType: "image/png",
              imageBase64: "iVBORw0KGgo=",
              tabs: [{ targetId: "t-win", title: "Aside Win", url: "https://aside.win.example", active: true }],
            })}\n`,
            stderr: "",
          };
        }
        return { stdout: `RUBATO_MIRROR_JSON:${JSON.stringify({ ok: true })}\n`, stderr: "" };
      },
    });
    try {
      const capture = await svc.captureFrame({ backend: "aside", force: true });
      assert.equal(capture.ok, true);
      assert.equal(capture.url, "https://aside.win.example");
      const click = await svc.sendInput({ action: "click", x: 1, y: 2 });
      assert.equal(click.ok, true);
      assert.equal(calls.length, 2);
      assert.equal(calls[0][0], "aside");
      assert.equal(calls[1][0], "aside");
    } finally {
      svc.dispose();
    }
  }
});

test("recording captures frames and encodes mp4 via ffmpeg", async () => {
  const recDir = mkdtempSync(path.join(os.tmpdir(), "rubato-rec-test-"));
  const calls = [];
  let clock = 50_000;
  const svc = createBrowserMirrorService({
    now: () => (clock += 500),
    recordingsDir: recDir,
    readSettings: () => ({ effectiveBackend: "ego" }),
    execFile: async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "ego-browser") {
        return {
          stdout:
            MARKER +
            JSON.stringify({
              ok: true,
              backend: "ego",
              targetId: "t1",
              url: "https://example.com",
              title: "Example",
              width: 640,
              height: 480,
              mimeType: "image/png",
              base64: TINY_PNG_B64,
              tabs: [],
            }),
        };
      }
      if (cmd === "ffmpeg") {
        const outPath = args[args.length - 1];
        writeFileSync(outPath, "fake-mp4-bytes");
        return { stdout: "", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
  });

  try {
    const started = await svc.startRecording({ backend: "ego", workerOnly: false });
    assert.equal(started.ok, true);
    // Capture a second frame explicitly so frameCount >= 2 deterministically
    await svc.captureFrame({ backend: "ego", force: true });
    const stopped = await svc.stopRecording();
    assert.equal(stopped.ok, true);
    assert.ok(stopped.frameCount >= 1);
    assert.match(stopped.path, /\.mp4$/);
    assert.ok(calls.some(([cmd]) => cmd === "ffmpeg"));
  } finally {
    svc.dispose();
    rmSync(recDir, { recursive: true, force: true });
  }
});

test("AGY MCP browser_agent respects ego backend setting and notifies browser mirror", async () => {
  const mirrorEvents = [];
  const execCalls = [];
  const response = await handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "browser_agent", arguments: { prompt: "check release notes" } },
    },
    {
    readBrowserAgentSettings: () => ({
      effectiveBackend: "ego",
      egoModel: "agy/gemini-4-argon",
      egoThinking: "low",
    }),
    notifyBrowserMirror: async (action, payload) => {
      mirrorEvents.push({ action, payload });
      return { ok: true };
    },
    execFile: async (cmd, args) => {
      execCalls.push([cmd, args]);
      return {
        stdout: JSON.stringify({ ok: true, answer: "ego-result-ok" }),
        stderr: "",
      };
    },
    },
  );

  assert.equal(response.result.isError, undefined);
  assert.match(response.result.content[0].text, /ego-result-ok/);
  assert.equal(execCalls.length, 1);
  assert.match(execCalls[0][1][0], /ego-browser-run\.mjs$/);
  assert.equal(mirrorEvents.length, 2);
  assert.equal(mirrorEvents[0].action, "session-start");
  assert.equal(mirrorEvents[0].payload.backend, "ego");
  assert.equal(mirrorEvents[1].action, "session-stop");
  assert.equal(mirrorEvents[1].payload.status, "completed");
});

test("workerOnly blocks idle personal Aside capture, excludes personal tabs, reaps stale sessions, and reads worker progress", async () => {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "rubato-mirror-guard-")));
  const id = "a".repeat(32);
  const dir = path.join(home, ".rubato", "research", "inline", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "job.json"), JSON.stringify({ id, dir, pid: process.pid, name: "browser_agent", backend: "aside", asideTitle: `Rubato-${id}` }));
  try {
    const seenScripts = [];
    const svc = createBrowserMirrorService({
      env: { HOME: home },
      platform: "darwin",
      readSettings: () => ({ effectiveBackend: "aside" }),
      execFile: async (_cmd, args) => {
        const session = { id: "aside-job-1", title: `Rubato-${id}`, activeTabTargetId: "worker-tab-2", status: "running" };
        if (args[1] === "list") return { stdout: JSON.stringify({ sessions: [session] }) };
        if (args[1] === "inspect") return { stdout: JSON.stringify({ session }) };
        seenScripts.push(args[2] ?? "");
        return {
          stdout:
            MARKER +
            JSON.stringify({
              ok: true,
              backend: "aside",
              targetId: "worker-tab-2",
              url: "https://worker.example",
              title: "Worker Tab",
              width: 1280,
              height: 800,
              mimeType: "image/jpeg",
              base64: TINY_PNG_B64,
              tabs: [],
            }),
        };
      },
    });

    // Without an active worker session, workerOnly refuses to capture personal Aside tabs.
    const idle = await svc.captureFrame({ backend: "aside", workerOnly: true, force: true });
    assert.equal(idle.ok, false);
    assert.equal(idle.empty, true);
    assert.equal(seenScripts.length, 0);

    // Starting a worker session with pre-existing personal tabs excludes them from capture.
    svc.sessionStart({
      id,
      backend: "aside",
      threadId: "mine", workerDir: dir,
      excludeTargetIds: ["personal-tab-1"],
    });
    const activeFrame = await svc.captureFrame({ threadId: "mine", sessionId: id, backend: "aside", workerOnly: true, force: true });
    assert.equal(activeFrame.ok, true);
    assert.equal(seenScripts.length, 1);
    assert.match(seenScripts[0], /personal-tab-1/);

    // Writing progress.jsonl exposes steps via getWorkerProgress and getStatus().activeSteps.
    const progressPath = path.join(dir, "progress.jsonl");
    writeFileSync(
      progressPath,
      `${JSON.stringify({ time: "2026-12-03T00:00:00Z", event: "aside_step", tool: "navigate", summary: "navigate: https://worker.example" })}\n`,
    );
    const prog = svc.getWorkerProgress({ progressPath });
    assert.equal(prog.ok, true);
    assert.equal(prog.done, false);
    assert.equal(prog.steps[0]?.summary, "navigate: https://worker.example");
    assert.equal(svc.getStatus({ threadId: "mine" }).activeSteps?.[0]?.summary, "navigate: https://worker.example");

    // Once worker-result.json appears on disk, stale running sessions are automatically reaped.
    writeFileSync(path.join(dir, "worker-result.json"), JSON.stringify({ ok: true, model: "agy/gemini-4-neon" }));
    const after = svc.getStatus({ threadId: "mine" });
    assert.equal(after.activeSession, null);
    const progDone = svc.getWorkerProgress({ progressPath });
    assert.equal(progDone.done, true);
    assert.equal(progDone.succeeded, true);
    assert.equal(progDone.model, "agy/gemini-4-neon");

    // Paths outside allowed directories are rejected.
    const rejected = svc.getWorkerProgress({ progressPath: "/etc/progress.jsonl" });
    assert.equal(rejected.ok, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function scopedWorkers(t, backend, options = {}) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "rubato-scoped-mirror-")));
  const svc = createBrowserMirrorService({ env: { HOME: home }, platform: "darwin", ...options });
  t.after(() => { svc.dispose(); rmSync(home, { recursive: true, force: true }); });
  function start(letter, threadId = letter, pid = process.pid) {
    const id = letter.repeat(32);
    const dir = path.join(home, ".rubato", "research", "inline", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "job.json"), JSON.stringify({
      dir, id, name: "browser_agent", backend, pid, asideTitle: `Rubato-${id}`, target: ["--host=local"],
    }));
    assert.ok(svc.sessionStart({ id, threadId, backend, workerDir: dir, excludeTargetIds: ["personal"] }).ok);
    return { threadId, sessionId: id, backend, workerOnly: true };
  }
  return { home, svc, start };
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

test("Aside isolates concurrent captures, even with personal and other workers' tabs opened after launch", async t => {
  const sessions = ["a", "b", "c"].map(letter => ({ id: `session-${letter}`, title: `Rubato-${letter.repeat(32)}`,
    status: "running", activeTabTargetId: letter, browserBinding: { anchorTargetId: "anchor" } }));
  const attached = [];
  const gates = new Map();
  const { svc, start } = scopedWorkers(t, "aside", {
    execFile: async (cmd, args) => {
      assert.equal(cmd, "aside");
      assert.ok(args.includes("--host=local"));
      if (args[1] === "list") return { stdout: JSON.stringify({ sessions }) };
      if (args[1] === "inspect") return { stdout: JSON.stringify({ session: sessions.find(row => row.id === args.at(-1)) }) };
      const tabs = ["personal", "new-user-tab", "a", "b", "c"].map(targetId => ({ targetId,
        url: `https://${targetId}.example`, active: targetId === "new-user-tab", focusedWindow: true }));
      let stdout;
      const run = new AsyncFunction("listBrowserTabs", "attachBrowserTab", "console", "setTimeout", args.at(-1));
      await run(() => tabs, async id => {
        attached.push(id);
        if (gates.has(id)) await gates.get(id).promise;
        return { screenshot: () => Buffer.from(id), title: () => id };
      }, { log: text => { stdout = text; } }, () => {});
      return { stdout };
    },
  });
  const a = start("a"), b = start("b");
  assert.equal(svc.getStatus(a).activeSession.id, a.sessionId);
  assert.deepEqual(svc.getStatus(b).recentSessions.map(session => session.id), [b.sessionId]);
  assert.equal(svc.getStatus({ threadId: "other" }).activeSession, null);
  assert.equal(svc.getStatus().activeSession, null);
  for (const request of [{ ...a, threadId: b.threadId }, { ...b, backend: "ego" }, { workerOnly: true }]) {
    assert.equal((await svc.captureFrame(request)).ok, false);
    assert.equal((await svc.sendInput({ ...request, action: "click" })).ok, false);
    assert.equal((await svc.startRecording(request)).ok, false);
  }
  gates.set("a", Promise.withResolvers());
  const first = svc.captureFrame({ ...a, targetId: "new-user-tab" });
  const second = await svc.captureFrame(b);
  assert.equal(second.targetId, "b");
  assert.deepEqual(second.tabs.map(tab => tab.targetId), ["b"]);
  gates.get("a").resolve();
  assert.equal((await first).targetId, "a");
  assert.equal((await svc.captureFrame(a)).targetId, "a");
  assert.equal(svc.getStatus(b).latestFrameMeta.targetId, "b");
  assert.deepEqual(attached.sort(), ["a", "b"]);
  const c = start("c", "a");
  assert.equal(svc.getStatus(a).activeSession.id, c.sessionId);
  const pending = svc.captureFrame(c);
  await svc.sessionStop({ id: c.sessionId });
  assert.equal((await pending).ok, false);
  assert.equal(svc.getStatus(a).activeSession.id, a.sessionId);
  for (const target of ["personal", "anchor", null, "missing"]) {
    sessions[0].activeTabTargetId = target;
    assert.equal((await svc.captureFrame({ ...a, force: true })).ok, false);
  }
  assert.deepEqual(attached, ["a", "b"]);
  await svc.sessionStop({ id: a.sessionId });
  assert.equal((await svc.captureFrame(a)).ok, false);
  assert.equal(svc.getStatus(a).latestFrameMeta, null);
  assert.equal(svc.getStatus(b).activeSession.id, b.sessionId);
});

test("Ego resolves the exact worker lease, never another space or a user tab, and stops only its owner", async t => {
  const stopped = [], captured = [];
  const { home, svc, start } = scopedWorkers(t, "ego", {
    stopWorkerFn: async dir => { stopped.push(path.basename(dir)); return { stopped: true }; },
    execFile: async (cmd, args) => {
      assert.equal(cmd, "ego-browser");
      const spaces = ["a", "b", "foreign"].map((name, id) => ({ id, name, ownership: "agent" }));
      const script = args.at(-1).replace(/^import .*;$/gm, "");
      const run = new AsyncFunction("listTaskSpaces", "taskSpace", "console", "fs", "os", "path", script);
      let stdout;
      await run(() => spaces, async id => ({ tabs: async () => [
        { targetId: "private", openedBy: "user", active: true },
        { targetId: spaces[id].name, openedBy: "agent", page: { screenshot: () => captured.push(id) } },
      ] }), { log: text => { stdout = text; } }, { readFileSync: () => Buffer.from("image"), unlinkSync() {} }, os, path);
      return { stdout };
    },
  });
  const a = start("a"), b = start("b", "b", process.ppid);
  const lease = path.join(home, ".rubato", "ego-app-lifetime.json");
  const save = tasks => writeFileSync(lease, JSON.stringify({ tasks }));
  const other = { pid: process.ppid, space: "b" };
  save([other]);
  assert.equal((await svc.captureFrame(a)).ok, false);
  assert.deepEqual(captured, []);
  save([other, { pid: process.pid, space: "a" }]);
  const frame = await svc.captureFrame(a);
  assert.deepEqual(frame.tabs.map(tab => tab.targetId), ["a"]);
  assert.deepEqual(captured, [0]);
  assert.equal((await svc.captureFrame(b)).targetId, "b");
  const click = await svc.sendInput({ ...a, action: "click" });
  assert.equal(click.ok, false);
  assert.deepEqual(stopped, [a.sessionId]);
  assert.equal(svc.getStatus(b).activeSession.id, b.sessionId);
  assert.equal(svc.getStatus({ threadId: "a" }).activeSession, null);
  assert.equal(svc.getStatus(a).takeover, true);
});

test("recording cannot cross threads and auto-finalizes when its worker ends", async t => {
  const saved = Promise.withResolvers();
  const { svc, start } = scopedWorkers(t, "aside", {
    execFile: async (cmd, args) => {
      if (cmd === "ffmpeg") {
        saved.resolve(args.at(-1));
        return { stdout: "" };
      }
      const session = { id: "session-a", title: `Rubato-${"a".repeat(32)}`, activeTabTargetId: "only-a", status: "running" };
      if (args[1] === "list") return { stdout: JSON.stringify({ sessions: [session] }) };
      if (args[1] === "inspect") return { stdout: JSON.stringify({ session }) };
      return { stdout: MARKER + JSON.stringify({ ok: true, targetId: "only-a", base64: TINY_PNG_B64 }) };
    },
  });
  const a = start("a"), b = start("b");
  assert.equal((await svc.startRecording(a)).ok, true);
  await svc.captureFrame(a);
  assert.equal(svc.getStatus(a).recording.active, true);
  assert.equal(svc.getStatus(b).recording.active, false);
  assert.equal((await svc.stopRecording({ ...a, threadId: "b" })).ok, false);
  assert.equal(svc.getStatus(a).recording.active, true);
  await svc.sessionStop({ id: a.sessionId });
  assert.match(await saved.promise, /\.mp4$/);
  assert.equal(svc.getStatus(a).recording.active, false);
  assert.equal(svc.getStatus(b).activeSession.id, b.sessionId);
});

test("getStatus exposes concurrent activeSessions on the same thread and honors selectedSessionId", (t) => {
  const { svc, start } = scopedWorkers(t, "ego");
  const first = start("1", "same");
  const second = start("2", "same");
  const defaultStatus = svc.getStatus({ threadId: "same" });
  assert.deepEqual(defaultStatus.activeSessions.map((s) => s.id), [first.sessionId, second.sessionId]);
  assert.equal(defaultStatus.activeSession.id, second.sessionId);
  const selectedStatus = svc.getStatus({ threadId: "same", selectedSessionId: first.sessionId });
  assert.equal(selectedStatus.activeSession.id, first.sessionId);
});

test("AGY MCP browser_agent passes ownerSessionId and validated inline job.json when T3CODE_THREAD_ID is set", async (t) => {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "rubato-agy-mirror-home-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const mirrorEvents = [];
  const response = await handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "browser_agent", arguments: { prompt: "check docs" } },
    },
    {
      env: { ...process.env, HOME: home, T3CODE_THREAD_ID: "thread-acp-1" },
      readBrowserAgentSettings: () => ({ effectiveBackend: "ego" }),
      notifyBrowserMirror: async (action, payload) => {
        mirrorEvents.push({ action, payload });
        return { ok: true };
      },
      execFile: async () => ({ stdout: JSON.stringify({ ok: true, answer: "done" }), stderr: "" }),
    },
  );
  assert.equal(response.result.isError, undefined);
  assert.equal(mirrorEvents[0].action, "session-start");
  assert.equal(mirrorEvents[0].payload.ownerSessionId, "thread-acp-1");
  assert.ok(mirrorEvents[0].payload.workerDir?.startsWith(path.join(home, ".rubato", "research", "inline")));
});
