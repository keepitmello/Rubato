// Shared Browser Agent mirror, interactive takeover, and recording service.
// Supports both `ego` (ego-browser nodejs) and `aside` (aside repl / aside session).
import { execFile as execFileCb } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  asideCliSearchDirs, resolveWorkerNode,
  readBrowserAgentSettings,
} from "../../../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs";
import { desktopResolution, readCuaCheckpoint, saveCuaCheckpoint, saveWorkerResult, requestWorkerStop, readWorkerProgressSteps, stopWorker, workerFiles } from "../../../pi-runtime/features/media-tools/src/research/worker-control.mjs";
import { resolveRuntimePaths, withStandardToolEnv } from "../../../rubato-pi/src/runtime-paths.mjs";

const execFileDefault = promisify(execFileCb);
export function canReconcile(pending) {
  const proof = pending?.readback;
  return !!proof && Number.isInteger(proof.pid) && Number.isInteger(proof.window) &&
    [proof.context, proof.identity, proof.expected].every(hash => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash));
}

export async function reconcileInEngine(pending, runtime = resolveRuntimePaths()) {
  if (!canReconcile(pending)) return false;
  const entry = path.join(runtime.engine.piRoot, "rubato-features/media-tools/src/research/cua-worker-run.mjs");
  const { command, stripElectronNode } = resolveWorkerNode();
  const env = withStandardToolEnv(process.env, { runAsNode: !stripElectronNode });
  if (stripElectronNode) delete env.ELECTRON_RUN_AS_NODE;
  try {
    const { stdout } = await execFileDefault(command, [entry, "--readback", JSON.stringify(pending.readback)],
      { env, timeout: 16000, windowsHide: true });
    return stdout.trim() === "verified";
  } catch { return false; }
}

const MARKER = "RUBATO_MIRROR_JSON:";
const MAX_RECENT_SESSIONS = 12;
const FRAME_CACHE_MS = 350;
const RECORD_INTERVAL_MS = 500;
const CAPTURE_TIMEOUT_MS = 12_000;
const INPUT_TIMEOUT_MS = 12_000;
const FFMPEG_TIMEOUT_MS = 60_000;

export function parseMarkedJson(stdout) {
  if (typeof stdout !== "string" || !stdout) return null;
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const idx = lines[i].indexOf(MARKER);
    if (idx === -1) continue;
    const raw = lines[i].slice(idx + MARKER.length).trim();
    try {
      return JSON.parse(raw);
    } catch {
      // Keep scanning earlier lines.
    }
  }
  return null;
}

function withLocalBinEnv(baseEnv = process.env, platform = process.platform) {
  const extraPathDirs = platform === "win32" ? asideCliSearchDirs({ platform: "win32", env: baseEnv }) : [];
  return withStandardToolEnv(baseEnv, { platform, extraPathDirs });
}

export function buildEgoCaptureScript({ targetId = null, spaceId = null } = {}) {
  const optsJson = JSON.stringify({ targetId, spaceId });
  return `
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
await (async () => {
const opts = ${optsJson};
const spaces = await listTaskSpaces();
if (!Array.isArray(spaces) || spaces.length === 0) {
  console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, empty: true, error: "No active Ego Browser task space yet." }));
} else {
  const agentSpaces = spaces.filter((s) => s.ownership === "agent");
  const candidates = opts.spaceId != null
    ? spaces.filter((s) => s.id === opts.spaceId)
    : [...agentSpaces].reverse();
  let chosen = null;
  let task = null;
  let rawTabs = [];
  for (const s of candidates) {
    try {
      const t = await taskSpace(s.id);
      const tabsRes = await t.tabs();
      chosen = s;
      task = t;
      rawTabs = Array.isArray(tabsRes) ? tabsRes : [];
      break;
    } catch {
      // Ended or unassigned space; try next candidate.
    }
  }
  if (!chosen || !task) {
    console.log("RUBATO_MIRROR_JSON:" + JSON.stringify({ ok: false, empty: true, tabs: [], error: "실행 중인 Ego 작업 공간이 없어. 브라우저 에이전트가 시작되면 자동으로 화면이 표시돼." }));
    return;
  }
  const tabs = rawTabs.map((t) => ({
    targetId: String(t.targetId ?? t.label ?? ""),
    title: String(t.title ?? ""),
    url: String(t.url ?? ""),
    active: Boolean(t.active),
  }));
  const tab = (opts.targetId ? rawTabs.find((t) => String(t.targetId ?? t.label ?? "") === opts.targetId) : null)
    || rawTabs.find((t) => t.active)
    || rawTabs[0];
  if (!tab) {
    console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, empty: true, spaceId: chosen.id, tabs: [], error: "No open tab in Ego Browser." }));
  } else {
    const targetPage = tab.page || (await task.pages())[0] || (await task.adopt(tab.page));
    const tmp = path.join(os.tmpdir(), "rubato-ego-frame-" + process.pid + "-" + Date.now() + ".png");
    try {
      const shotPath = await targetPage.screenshot({ path: tmp });
      const buf = fs.readFileSync(typeof shotPath === "string" ? shotPath : tmp);
      let url = String(tab.url ?? "");
      let title = String(tab.title ?? "");
      let width = 1280;
      let height = 800;
      try { url = await targetPage.url(); } catch {}
      try { title = await targetPage.title(); } catch {}
      try {
        const dims = await targetPage.evaluate(() => ({ w: window.innerWidth || 1280, h: window.innerHeight || 800 }));
        if (dims && dims.w > 0 && dims.h > 0) { width = dims.w; height = dims.h; }
      } catch {}
      console.log(${JSON.stringify(MARKER)} + JSON.stringify({
        ok: true,
        backend: "ego",
        spaceId: chosen.id,
        targetId: String(tab.targetId ?? tab.label ?? ""),
        url,
        title,
        width,
        height,
        mimeType: "image/png",
        base64: buf.toString("base64"),
        tabs,
      }));
    } finally {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
}
})();
`.trim();
}

export function buildEgoInputScript(action, payload = {}, { targetId = null, spaceId = null } = {}) {
  const optsJson = JSON.stringify({ action, payload, targetId, spaceId });
  return `
const opts = ${optsJson};
const spaces = await listTaskSpaces();
if (!Array.isArray(spaces) || spaces.length === 0) {
  console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, error: "No active Ego Browser task space." }));
} else {
  const agentSpaces = spaces.filter((s) => s.ownership === "agent");
  const chosen = (opts.spaceId != null ? spaces.find((s) => s.id === opts.spaceId) : null) || agentSpaces[agentSpaces.length - 1] || spaces[spaces.length - 1];
  const task = await taskSpace(chosen.id);
  const rawTabs = await task.tabs();
  const tab = (opts.targetId ? rawTabs.find((t) => String(t.targetId ?? t.label ?? "") === opts.targetId) : null)
    || rawTabs.find((t) => t.active)
    || rawTabs[0];
  if (!tab) {
    console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, error: "No open tab in Ego Browser." }));
  } else {
    const targetPage = tab.page || (await task.pages())[0] || (await task.adopt(tab.page));
    const p = opts.payload || {};
    switch (opts.action) {
      case "click":
        await targetPage.mouse.click(Number(p.x) || 0, Number(p.y) || 0);
        break;
      case "dblclick":
        await targetPage.mouse.click(Number(p.x) || 0, Number(p.y) || 0);
        await targetPage.mouse.click(Number(p.x) || 0, Number(p.y) || 0);
        break;
      case "scroll":
        await targetPage.mouse.move(Number(p.x) || 100, Number(p.y) || 100);
        await targetPage.mouse.wheel(Number(p.deltaX) || 0, Number(p.deltaY) || 0);
        break;
      case "type":
        if (typeof p.text === "string" && p.text.length > 0) await targetPage.keyboard.insertText(p.text);
        break;
      case "press":
        if (typeof p.key === "string" && p.key.length > 0) await targetPage.keyboard.press(p.key);
        break;
      case "goto":
        if (typeof p.url === "string" && p.url.trim()) await targetPage.goto(p.url.trim());
        break;
      case "reload":
        await targetPage.reload();
        break;
      case "back":
        await targetPage.evaluate(() => history.back());
        break;
      case "forward":
        await targetPage.evaluate(() => history.forward());
        break;
      default:
        throw new Error("Unsupported action: " + opts.action);
    }
    console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: true, action: opts.action }));
  }
}
`.trim();
}

export function buildAsideCaptureScript({ targetId = null, excludeTargetIds = [] } = {}) {
  const optsJson = JSON.stringify({ targetId, excludeTargetIds });
  return `
const opts = ${optsJson};
const rawTabs = await listBrowserTabs();
const list = Array.isArray(rawTabs) ? rawTabs : [];
const tabs = list.map((t) => ({
  targetId: String(t.targetId ?? t.id ?? ""),
  title: String(t.title ?? ""),
  url: String(t.url ?? ""),
  active: Boolean(t.active),
}));
const excluded = new Set(Array.isArray(opts.excludeTargetIds) ? opts.excludeTargetIds.map(String) : []);
const workerList = opts.targetId
  ? list
  : list.filter((t) => !excluded.has(String(t.targetId ?? t.id ?? "")));
const httpTabs = workerList.filter((t) => typeof t.url === "string" && /^https?:/i.test(t.url));
const ordered = opts.targetId
  ? list.filter((t) => String(t.targetId ?? t.id ?? "") === opts.targetId)
  : [
      ...httpTabs.filter((t) => t.active && t.focusedWindow),
      ...httpTabs.filter((t) => t.active && !t.focusedWindow),
      ...httpTabs.filter((t) => !t.active).reverse(),
      ...workerList.filter((t) => !httpTabs.includes(t)).reverse(),
    ];
const seen = new Set();
const candidates = ordered.filter((t) => {
  const k = String(t.targetId ?? t.id ?? "");
  if (!k || seen.has(k)) return false;
  seen.add(k);
  return true;
}).slice(0, 6);
if (candidates.length === 0) {
  console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, empty: true, tabs: [], error: excluded.size > 0 ? "워커가 연 Aside 탭을 기다리는 중..." : "No open tab in Aside Browser." }));
} else {
  const withTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("attach timeout")), ms)),
  ]);
  let captured = null;
  let lastErr = "No responsive tab in Aside Browser.";
  for (const cand of candidates) {
    const tid = String(cand.targetId ?? cand.id ?? "");
    try {
      const targetPage = await withTimeout(attachBrowserTab(tid), 2500);
      const buf = await withTimeout(targetPage.screenshot({ type: "jpeg", quality: 72 }), 4000);
      const vp = (typeof targetPage.viewportSize === "function" ? targetPage.viewportSize() : null) || { width: 1280, height: 800 };
      let title = String(cand.title ?? "");
      try { title = await targetPage.title(); } catch {}
      const url = typeof targetPage.url === "function" ? targetPage.url() : String(cand.url ?? "");
      captured = {
        ok: true,
        backend: "aside",
        targetId: tid,
        url,
        title,
        width: vp.width || 1280,
        height: vp.height || 800,
        mimeType: "image/jpeg",
        base64: Buffer.from(buf).toString("base64"),
        tabs,
      };
      break;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  console.log(${JSON.stringify(MARKER)} + JSON.stringify(captured || { ok: false, empty: true, tabs, error: lastErr }));
}
`.trim();
}

export function buildAsideInputScript(action, payload = {}, { targetId = null } = {}) {
  const optsJson = JSON.stringify({ action, payload, targetId });
  return `
const opts = ${optsJson};
const rawTabs = await listBrowserTabs();
const list = Array.isArray(rawTabs) ? rawTabs : [];
const httpTabs = list.filter((t) => typeof t.url === "string" && /^https?:/i.test(t.url));
const preferred = (opts.targetId ? list.find((t) => String(t.targetId ?? t.id ?? "") === opts.targetId) : null)
  || httpTabs.find((t) => t.active && t.focusedWindow)
  || httpTabs.find((t) => t.active)
  || httpTabs[httpTabs.length - 1]
  || list[list.length - 1];
if (!preferred) {
  console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, error: "No open tab in Aside Browser." }));
} else {
  const tid = String(preferred.targetId ?? preferred.id ?? "");
  const targetPage = await attachBrowserTab(tid);
  const p = opts.payload || {};
  switch (opts.action) {
    case "click":
      await targetPage.mouse.click(Number(p.x) || 0, Number(p.y) || 0, { button: p.button === "right" ? "right" : "left" });
      break;
    case "dblclick":
      await targetPage.mouse.dblclick(Number(p.x) || 0, Number(p.y) || 0);
      break;
    case "scroll":
      await targetPage.mouse.move(Number(p.x) || 100, Number(p.y) || 100);
      await targetPage.mouse.wheel(Number(p.deltaX) || 0, Number(p.deltaY) || 0);
      break;
    case "type":
      if (typeof p.text === "string" && p.text.length > 0) await targetPage.keyboard.insertText(p.text);
      break;
    case "press":
      if (typeof p.key === "string" && p.key.length > 0) await targetPage.keyboard.press(p.key);
      break;
    case "goto":
      if (typeof p.url === "string" && p.url.trim()) await targetPage.goto(p.url.trim());
      break;
    case "reload":
      await targetPage.reload();
      break;
    case "back":
      await targetPage.goBack();
      break;
    case "forward":
      await targetPage.goForward();
      break;
    default:
      throw new Error("Unsupported action: " + opts.action);
  }
  console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: true, action: opts.action }));
}
`.trim();
}

export function createBrowserMirrorService({
  execFile = execFileDefault,
  env = process.env,
  platform = process.platform,
  now = () => Date.now(),
  readSettings = readBrowserAgentSettings,
  recordingsDir,
  stopWorkerFn = stopWorker,
  workerHome = os.homedir(),
  reconcile = reconcileInEngine,
} = {}) {
  const sessions = new Map();
  let activeSessionId = null;
  let autoOpenSeq = 0;
  let selectedBackendOverride = null;
  let selectedTargetId = null;
  let selectedSpaceId = null;
  let latestFrame = null;
  let captureInFlight = null;
  let lastCaptureError = null;

  function isPidAlive(pid) {
    if (!Number.isSafeInteger(pid) || pid < 1) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error?.code === "EPERM";
    }
  }

  function reapStaleActiveSession() {
    const active = activeSessionId ? sessions.get(activeSessionId) : null;
    if (!active || active.status !== "running") return;
    const ts = now();
    const hasResult = Boolean(
      active.workerDir && (
        existsSync(workerFiles(active.workerDir).result)
        || existsSync(path.join(active.workerDir, "final.json"))
      ),
    );
    // Aside exec may exit while jobs.mjs inspects the still-running remote session; only reap ego/cua on PID exit.
    const pidDead = active.backend !== "aside" && typeof active.workerPid === "number" && !isPidAlive(active.workerPid);
    const expired = ts - (active.updatedAt ?? active.startedAt ?? ts) > 45 * 60_000;
    if (hasResult || pidDead || expired) {
      active.status = "completed";
      active.updatedAt = ts;
      active.finishedAt = ts;
      activeSessionId = null;
    }
  }

  function snapshotAsidePersonalTabs(entry) {
    if (entry.backend !== "aside") return;
    entry.snapshotState = "pending";
    const script = `const list = await listBrowserTabs(); console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ids: Array.isArray(list) ? list.map((t) => String(t.targetId ?? t.id ?? "")).filter(Boolean) : [] }));`;
    void execFile("aside", ["repl", "--", script], {
      env: withLocalBinEnv(env, platform),
      timeout: 3_500,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    })
      .then((res) => {
        const parsed = parseMarkedJson([res?.stdout ?? "", res?.stderr ?? ""].filter(Boolean).join("\n"));
        if (Array.isArray(parsed?.ids)) {
          entry.excludeTargetIds = parsed.ids.map(String);
          entry.snapshotState = "ready";
        } else {
          entry.snapshotState = "failed";
        }
      })
      .catch(() => {
        entry.snapshotState = "failed";
      });
  }

  const recording = {
    active: false,
    id: null,
    dir: null,
    ext: "jpg",
    startedAt: null,
    frameCount: 0,
    timer: null,
    lastPath: null,
    lastDurationMs: null,
    lastFrameCount: 0,
    lastError: null,
  };

  function resolveDefaultBackend() {
    try {
      return readSettings({ env }).effectiveBackend === "ego" ? "ego" : "aside";
    } catch {
      return "aside";
    }
  }

  function resolveEffectiveBackend(requested) {
    if (requested === "ego" || requested === "aside") return requested;
    if (selectedBackendOverride === "ego" || selectedBackendOverride === "aside") {
      return selectedBackendOverride;
    }
    const active = activeSessionId ? sessions.get(activeSessionId) : null;
    if (active && (active.backend === "ego" || active.backend === "aside")) {
      return active.backend;
    }
    return resolveDefaultBackend();
  }

  function resolveRecordingsDir() {
    if (recordingsDir) return recordingsDir;
    const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
    return path.join(home, ".rubato", "recordings");
  }

  function trimSessions() {
    if (sessions.size <= MAX_RECENT_SESSIONS) return;
    const ordered = [...sessions.values()].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
    while (sessions.size > MAX_RECENT_SESSIONS && ordered.length > 0) {
      const oldest = ordered.shift();
      if (oldest && oldest.id !== activeSessionId) sessions.delete(oldest.id);
    }
  }

  function sessionStart(input = {}) {
    const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : randomUUID();
    const backend = input.backend === "ego" || input.backend === "aside"
      ? input.backend
      : resolveDefaultBackend();
    const ts = now();
    const entry = {
      id,
      backend,
      prompt: typeof input.prompt === "string" ? input.prompt.slice(0, 600) : "",
      threadId: typeof input.threadId === "string" && input.threadId.trim() ? input.threadId.trim() : null,
      asideSessionId: typeof input.asideSessionId === "string" && input.asideSessionId.trim()
        ? input.asideSessionId.trim()
        : null,
      workerDir: typeof input.workerDir === "string" && path.isAbsolute(input.workerDir) ? input.workerDir : null,
      workerPid: Number.isSafeInteger(input.workerPid) && input.workerPid > 0 ? input.workerPid : null,
      excludeTargetIds: Array.isArray(input.excludeTargetIds) ? input.excludeTargetIds.map(String) : [],
      snapshotState: Array.isArray(input.excludeTargetIds) ? "ready" : (input.snapshotTabs === true ? "pending" : "untracked"),
      status: "running",
      startedAt: ts,
      updatedAt: ts,
      finishedAt: null,
      error: null,
    };
    sessions.set(id, entry);
    activeSessionId = id;
    selectedBackendOverride = backend;
    autoOpenSeq += 1;
    latestFrame = null;
    trimSessions();
    if (input.snapshotTabs === true && entry.excludeTargetIds.length === 0) snapshotAsidePersonalTabs(entry);
    return { ok: true, session: entry, autoOpenSeq };
  }

  async function sessionStop(input = {}) {
    const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : activeSessionId;
    const entry = id ? sessions.get(id) : null;
    const ts = now();
    if (entry) {
      if (typeof input.asideSessionId === "string" && input.asideSessionId.trim()) {
        entry.asideSessionId = input.asideSessionId.trim();
      }
      if (input.killBackend === true && entry.status === "running") {
        try {
          if (entry.backend === "ego") {
            if (!entry.workerDir) throw new Error("이 워커는 중단 확인을 지원하지 않아. 작업이 끝난 뒤 조작해줘.");
            await stopWorkerFn(entry.workerDir);
          } else {
            if (!entry.asideSessionId) throw new Error("Aside 작업을 아직 멈출 수 없어. 작업이 끝난 뒤 조작해줘.");
            await execFile("aside", ["session", "stop", entry.asideSessionId], {
              env: withLocalBinEnv(env, platform),
              timeout: INPUT_TIMEOUT_MS,
              windowsHide: true,
            });
          }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }
      entry.status = entry.status === "stopped" ? "stopped" : input.status === "failed"
        ? "failed"
        : input.status === "stopped"
          ? "stopped"
          : "completed";
      entry.updatedAt = ts;
      entry.finishedAt = ts;
      entry.error = typeof input.error === "string" && input.error.trim() ? input.error.trim() : null;
      if (activeSessionId === entry.id) activeSessionId = null;

    }
    return { ok: true, session: entry ?? null };
  }

  function getStatus() {
    reapStaleActiveSession();
    const activeSession = activeSessionId ? sessions.get(activeSessionId) ?? null : null;
    const recentSessions = [...sessions.values()]
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 8);
    const activeSteps = activeSession?.workerDir
      ? readWorkerProgressSteps(activeSession.workerDir, 8)
      : [];
    return {
      ok: true,
      activeSession,
      activeSteps,
      recentSessions,
      defaultBackend: resolveDefaultBackend(),
      effectiveBackend: resolveEffectiveBackend(),
      selectedBackend: selectedBackendOverride,
      selectedTargetId,
      autoOpenSeq,
      lastCaptureError,
      latestFrameMeta: latestFrame
        ? {
            backend: latestFrame.backend,
            url: latestFrame.url,
            title: latestFrame.title,
            width: latestFrame.width,
            height: latestFrame.height,
            targetId: latestFrame.targetId,
            capturedAt: latestFrame.capturedAt,
            tabs: latestFrame.tabs,
          }
        : null,
      recording: {
        active: recording.active,
        startedAt: recording.startedAt,
        frameCount: recording.frameCount,
        lastPath: recording.lastPath,
        lastDurationMs: recording.lastDurationMs,
        lastFrameCount: recording.lastFrameCount,
        lastError: recording.lastError,
      },
    };
  }

  // Handles never contain a caller-selected path. Re-open and revalidate at use.
  const desktopControls = new Map();
  const decisions = new Map();
  const checking = new Set();
  const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  function desktop(dir) {
    try {
      const root = realpathSync(path.join(workerHome, ".rubato-pi", "agent", "sessions"));
      const session = path.dirname(path.dirname(dir));
      const files = workerFiles(dir);
      const jobFile = path.join(dir, "job.json");
      const final = path.join(dir, "final.json");
      if (!dir.startsWith(root + path.sep) || realpathSync(dir) !== dir || path.basename(path.dirname(dir)) !== "research" ||
          !path.basename(session).endsWith("-artifacts") || [jobFile, files.cuaState, files.result, final, files.progress].some(
            file => existsSync(file) && !lstatSync(file).isFile())) return null;
      const job = JSON.parse(readFileSync(jobFile, "utf8"));
      if (job.name !== "computer_use" || job.backend !== "cua" || job.id !== path.basename(dir) ||
          !/^[a-f0-9-]{36}$/i.test(job.id) || realpathSync(job.dir) !== dir) return null;
      const state = readCuaCheckpoint(dir);
      const live = !existsSync(files.result) && !existsSync(final) && isPidAlive(job.pid);
      const receipt = !live && state?.unresolved && state.pending?.id ? state.pending : null;
      const approval = live && !state?.unresolved && state?.approval?.jobId === job.id && state.approval.expiresAt > now() &&
        !existsSync(files.stop) ? state.approval : null;
      const binding = { jobId: job.id, sessionKey: digest(session), approvalId: approval?.approvalId ?? receipt?.id ?? null,
        generation: approval?.generation ?? receipt?.generation ?? 0 };
      const key = digest([job.pid, job.started, binding, approval, receipt]);
      return { dir, pid: job.pid, started: job.started, live, receipt, approval, state, key, binding };
    } catch { return null; }
  }

  const resident = new Map();
  let surfaceUntil = 0;
  function registerWorker({ dir, pid }) {
    try {
      const job = desktop(realpathSync(dir));
      if (!job?.live || job.pid !== pid) return { ok: false };
      resident.set(job.binding.jobId, { dir: job.dir, pid, started: job.started, until: now() + 20000 });
      if (resident.size > 32) resident.delete(resident.keys().next().value);
      return { ok: true };
    } catch { return { ok: false }; }
  }
  function activeWorkers(interactive) {
    if (interactive) surfaceUntil = now() + 6000;
    const jobs = [];
    for (const [jobId, owner] of resident) {
      const current = desktop(owner.dir);
      if (!current?.live || owner.until < now() || owner.pid !== current.pid || current.started !== owner.started) {
        resident.delete(jobId);
        continue;
      }
      const step = readWorkerProgressSteps(owner.dir, 1).at(-1);
      const app = /^[\p{L}\p{N} ._-]{1,48}$/u.test(step?.app ?? '') ? step.app : 'Desktop';
      const phase = current.approval ? 'awaiting_approval' :
        ['waiting','observing','planning','acting','verifying','foreground_active'].includes(step?.phase) ? step.phase : 'waiting';
      jobs.push({ jobId, generation: current.binding.generation, app, phase, since: step?.since ?? current.started,
        stopping: existsSync(workerFiles(owner.dir).stop),
        ...(interactive ? controls(current) : {}) });
    }
    return { ok: true, jobs };
  }

  function controls(current) {
    if (!current?.live && !current?.receipt) return { control: null };
    const { key, dir, binding, receipt, approval } = current;
    for (const [id, entry] of desktopControls) if (entry.until <= now()) desktopControls.delete(id);
    for (const [id, entry] of decisions) if (entry.approval.expiresAt <= now()) decisions.delete(id);
    const token = [...desktopControls].find(([, entry]) => entry.key === key)?.[0] ?? randomUUID();
    desktopControls.set(token, { dir, key, until: now() + 60_000 });
    if (desktopControls.size > 128) desktopControls.delete(desktopControls.keys().next().value);
    return { control: { ...binding, token },
      approval: approval && !decisions.has(approval.approvalId) ? { summary: approval.redactedSummary, severity: approval.severity ?? "consequential", expiresAt: approval.expiresAt } : null,
      receipt: receipt ? { summary: receipt.redactedSummary ?? receipt.kind, canReconcile: canReconcile(receipt), before: "대상 확인", after: "결과 미확인",
        reason: "이미 실행됐을 수 있어요. 같은 동작을 반복하지 마세요." } : null };
  }

  function bound(input) {
    const owner = desktopControls.get(input?.token);
    if (!owner || owner.until <= now() || "progressPath" in input) return null;
    const current = desktop(owner.dir);
    if (current?.key !== owner.key || Object.entries(current.binding).some(([k, v]) => input[k] !== v)) return null;
    return current;
  }

  function stopDesktopWorker(input) {
    const current = bound(input);
    return { ok: !!current?.live && requestWorkerStop(current.dir) };
  }

  // A bridge reader can never create a decision. Retain the spent id until expiry.
  function workerDecision(input) {
    const entry = decisions.get(input.approvalId);
    if (!entry || entry.spent || entry.approval.expiresAt <= now() || digest(input) !== digest(entry.approval) ||
        desktop(entry.dir)?.key !== entry.key) return { decision: null, reachable: (surfaceUntil > now() && resident.has(input.jobId) && desktop(resident.get(input.jobId).dir)?.approval?.approvalId === input.approvalId) || [...desktopControls.values()].some(owner =>
          owner.until > now() && path.basename(owner.dir) === input.jobId && desktop(owner.dir)?.key === owner.key) };
    entry.spent = true;
    return { decision: entry.decision };
  }

  async function desktopAction(action, input) {
    const current = bound(input);
    if (!current) return { ok: false };
    const { dir, key, approval, receipt, state } = current;
    if (approval && ["worker-approve", "worker-reject"].includes(action)) {
      if (decisions.has(approval.approvalId)) return { ok: false };
      decisions.set(approval.approvalId, { dir, key, approval, decision: action.slice(7) });
      return { ok: true };
    }
    if (!receipt || checking.has(dir) || !["worker-confirm-complete", "worker-end", "worker-reconcile"].includes(action)) return { ok: false };
    checking.add(dir);
    try {
      if (action === "worker-reconcile" && !await reconcile(receipt)) return { ok: false, uncertain: true };
      if (desktop(dir)?.key !== key) return { ok: false };
      const resolution = action === "worker-end" ? "ended" : action === "worker-confirm-complete" ? "user_confirmed" : "controller_verified";
      const resolved = { ...state, resolution, attempted: receipt, unresolved: false, pending: null };
      saveCuaCheckpoint(dir, resolved);
      const result = desktopResolution(resolved);
      saveWorkerResult(dir, result);
      return { ok: true, resolution };
    } finally { checking.delete(dir); }
  }

  function getWorkerProgress(input = {}) {
    const rawPath = typeof input.progressPath === "string" ? input.progressPath.trim() : "";
    if (!rawPath || !path.isAbsolute(rawPath) || path.basename(rawPath) !== "progress.jsonl") {
      return { ok: false, steps: [], done: false, error: "Invalid progress path." };
    }
    if (!existsSync(rawPath)) {
      return { ok: false, steps: [], done: false, error: "Progress file not found." };
    }
    let canonicalFile;
    try {
      if (lstatSync(rawPath).isSymbolicLink()) {
        return { ok: false, steps: [], done: false, error: "Symlink progress paths are not allowed." };
      }
      canonicalFile = realpathSync(rawPath);
    } catch {
      return { ok: false, steps: [], done: false, error: "Unreadable progress path." };
    }
    const resolvedDir = path.dirname(canonicalFile);
    const home = workerHome;
    const registeredDirs = new Set(
      [...sessions.values()]
        .map((s) => s.workerDir)
        .filter((d) => typeof d === "string" && existsSync(d))
        .map((d) => { try { return realpathSync(d); } catch { return null; } })
        .filter(Boolean),
    );
    const allowedRoots = [path.join(home, ".rubato"), path.join(home, ".rubato-pi")]
      .filter((r) => existsSync(r))
      .map((r) => { try { return realpathSync(r); } catch { return path.resolve(r); } });
    const isAllowed = registeredDirs.has(resolvedDir)
      || allowedRoots.some((root) => resolvedDir === root || resolvedDir.startsWith(root + path.sep));
    if (!isAllowed) {
      return { ok: false, steps: [], done: false, error: "Progress path outside allowed directories." };
    }
    const steps = readWorkerProgressSteps(resolvedDir, 24);
    const resultPath = workerFiles(resolvedDir).result;
    const finalPath = path.join(resolvedDir, "final.json");
    let result = null;
    for (const candidate of [resultPath, finalPath]) {
      if (existsSync(candidate)) {
        try {
          if (!lstatSync(candidate).isSymbolicLink()) {
            result = JSON.parse(readFileSync(candidate, "utf8"));
            break;
          }
        } catch { /* ignore */ }
      }
    }
    const current = desktop(resolvedDir);
    result = desktopResolution(current?.state) ?? result;
    return {
      ok: true,
      steps,
      done: Boolean(result || current?.receipt),
      resolution: result?.resolution,
      stopped: result?.stopped === true,
      uncertain: !!current?.receipt || result?.uncertain === true,
      ...(input.interactive === true && (rawPath === canonicalFile || path.join(realpathSync(home), path.relative(home, rawPath)) === canonicalFile) ? controls(current) : { control: null }),
      succeeded: result ? result.ok === true : null,
      model: typeof result?.model === "string" ? result.model : null,
      workerError: typeof result?.error === "string" ? result.error : null,
    };
  }

  async function runCaptureOnce(backend, excludeTargetIds = []) {
    const runEnv = withLocalBinEnv(env, platform);
    let stdout = "";
    if (backend === "ego") {
      const script = buildEgoCaptureScript({ targetId: selectedTargetId, spaceId: selectedSpaceId });
      const res = await execFile("ego-browser", ["nodejs", "-e", script], {
        env: runEnv,
        timeout: CAPTURE_TIMEOUT_MS,
        maxBuffer: 24 * 1024 * 1024,
        windowsHide: true,
      });
      stdout = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n");
    } else {
      const script = buildAsideCaptureScript({ targetId: selectedTargetId, excludeTargetIds });
      const res = await execFile("aside", ["repl", "--", script], {
        env: runEnv,
        timeout: CAPTURE_TIMEOUT_MS,
        maxBuffer: 24 * 1024 * 1024,
        windowsHide: true,
      });
      stdout = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n");
    }
    const parsed = parseMarkedJson(stdout);
    if (!parsed) {
      throw new Error(`${backend} mirror returned unreadable capture output.`);
    }
    if (!parsed.ok) {
      return {
        ok: false,
        empty: Boolean(parsed.empty),
        backend,
        tabs: Array.isArray(parsed.tabs) ? parsed.tabs : [],
        error: typeof parsed.error === "string" ? parsed.error : `Failed to capture ${backend} browser frame.`,
      };
    }
    if (typeof parsed.spaceId === "number") selectedSpaceId = parsed.spaceId;
    const frame = {
      ok: true,
      backend,
      targetId: typeof parsed.targetId === "string" ? parsed.targetId : "",
      url: typeof parsed.url === "string" ? parsed.url : "",
      title: typeof parsed.title === "string" ? parsed.title : "",
      width: Number(parsed.width) || 1280,
      height: Number(parsed.height) || 800,
      mimeType: parsed.mimeType === "image/png" ? "image/png" : "image/jpeg",
      base64: typeof parsed.base64 === "string" ? parsed.base64 : "",
      tabs: Array.isArray(parsed.tabs) ? parsed.tabs : [],
      capturedAt: now(),
    };
    latestFrame = frame;
    lastCaptureError = null;
    await appendRecordingFrameIfNeeded(frame);
    return frame;
  }

  async function appendRecordingFrameIfNeeded(frame) {
    if (!recording.active || !recording.dir || !frame?.base64) return;
    try {
      const ext = frame.mimeType === "image/png" ? "png" : "jpg";
      if (recording.frameCount === 0) recording.ext = ext;
      recording.frameCount += 1;
      const filename = `frame-${String(recording.frameCount).padStart(5, "0")}.${recording.ext}`;
      await writeFile(path.join(recording.dir, filename), Buffer.from(frame.base64, "base64"));
    } catch (error) {
      recording.lastError = error instanceof Error ? error.message : String(error);
    }
  }

  async function captureFrame(input = {}) {
    reapStaleActiveSession();
    const backend = resolveEffectiveBackend(input.backend);
    if (typeof input.targetId === "string" && input.targetId.trim()) {
      selectedTargetId = input.targetId.trim();
    }
    if (input.backend === "ego" || input.backend === "aside") {
      selectedBackendOverride = input.backend;
    }
    const active = activeSessionId ? sessions.get(activeSessionId) : null;
    if (backend === "aside" && input.workerOnly === true && (!active || active.status !== "running")) {
      return {
        ok: false,
        empty: true,
        backend: "aside",
        tabs: [],
        error: "실행 중인 Aside 워커가 없어.",
      };
    }
    if (backend === "aside" && input.workerOnly === true && !selectedTargetId && active?.snapshotState !== "ready") {
      return {
        ok: false,
        empty: true,
        backend: "aside",
        tabs: [],
        error: active?.snapshotState === "failed"
          ? "개인 Aside 탭과 구분할 수 없어 미러링을 보류했어."
          : "워커가 연 Aside 탭을 확인하는 중...",
      };
    }
    const excludeTargetIds = backend === "aside" && active?.status === "running" && Array.isArray(active.excludeTargetIds)
      ? active.excludeTargetIds
      : [];
    const force = input.force === true;
    if (!force && latestFrame && latestFrame.backend === backend && now() - latestFrame.capturedAt < FRAME_CACHE_MS) {
      return latestFrame;
    }
    if (captureInFlight) return captureInFlight;
    captureInFlight = runCaptureOnce(backend, excludeTargetIds)
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        lastCaptureError = message;
        return { ok: false, backend, error: message, tabs: latestFrame?.tabs ?? [] };
      })
      .finally(() => {
        captureInFlight = null;
      });
    return captureInFlight;
  }

  async function sendInput(input = {}) {
    const action = typeof input.action === "string" ? input.action.trim() : "";
    if (!action) return { ok: false, error: "action is required." };

    if (action === "selectBackend") {
      if (input.backend === "ego" || input.backend === "aside") {
        selectedBackendOverride = input.backend;
        selectedTargetId = null;
        latestFrame = null;
        return { ok: true, backend: selectedBackendOverride };
      }
      return { ok: false, error: "backend must be 'ego' or 'aside'." };
    }

    if (action === "selectTab") {
      selectedTargetId = typeof input.targetId === "string" && input.targetId.trim() ? input.targetId.trim() : null;
      latestFrame = null;
      return { ok: true, targetId: selectedTargetId };
    }

    const backend = resolveEffectiveBackend(input.backend);

    if (action === "steer") {
      const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
      if (!prompt) return { ok: false, error: "prompt is required for steer." };
      const active = activeSessionId ? sessions.get(activeSessionId) : null;
      if (backend === "aside" && active?.asideSessionId) {
        try {
          await execFile("aside", ["session", "steer", active.asideSessionId, "--", prompt], {
            env: withLocalBinEnv(env, platform),
            timeout: INPUT_TIMEOUT_MS,
            windowsHide: true,
          });
          return { ok: true, action: "steer", backend: "aside" };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }
      return {
        ok: false,
        error: backend === "ego"
          ? "ego 모드는 중간 프롬프트 지시 대신 화면 클릭·키보드로 바로 조작할 수 있어."
          : "현재 연결된 Aside 세션 ID가 없어. 화면 클릭·키보드 조작을 사용해줘.",
      };
    }

    // The mirror is not a second controller while a worker is active. Stop first,
    // then refresh the view; never dispatch a click against the pre-stop snapshot.
    const running = [...sessions.values()].filter((entry) => entry.backend === backend && entry.status === "running");
    if (running.length) {
      const stopped = await Promise.all(running.map((entry) => sessionStop({ id: entry.id, status: "stopped", killBackend: true })));
      const failed = stopped.find((result) => !result.ok);
      return failed ?? { ok: false, error: "워커를 멈췄어. 새 화면을 확인한 뒤 다시 조작해줘." };
    }

    const runEnv = withLocalBinEnv(env, platform);
    try {
      let stdout = "";
      if (backend === "ego") {
        const script = buildEgoInputScript(action, input, { targetId: selectedTargetId, spaceId: selectedSpaceId });
        const res = await execFile("ego-browser", ["nodejs", "-e", script], {
          env: runEnv,
          timeout: INPUT_TIMEOUT_MS,
          windowsHide: true,
        });
        stdout = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n");
      } else {
        const script = buildAsideInputScript(action, input, { targetId: selectedTargetId });
        const res = await execFile("aside", ["repl", "--", script], {
          env: runEnv,
          timeout: INPUT_TIMEOUT_MS,
          windowsHide: true,
        });
        stdout = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n");
      }
      latestFrame = null;
      const parsed = parseMarkedJson(stdout);
      if (parsed && parsed.ok === false) return parsed;
      return { ok: true, action, backend };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function startRecording(input = {}) {
    if (recording.active) {
      return {
        ok: true,
        alreadyActive: true,
        startedAt: recording.startedAt,
        frameCount: recording.frameCount,
      };
    }
    const id = randomUUID().slice(0, 8);
    const dir = await mkdtemp(path.join(os.tmpdir(), `rubato-browser-rec-${id}-`));
    recording.active = true;
    recording.id = id;
    recording.dir = dir;
    recording.ext = "jpg";
    recording.startedAt = now();
    recording.frameCount = 0;
    recording.lastError = null;

    const backend = resolveEffectiveBackend(input.backend);
    const workerOnly = backend === "aside" && input.workerOnly !== false;
    void captureFrame({ backend, force: true, workerOnly });
    recording.timer = setInterval(() => {
      if (!recording.active) return;
      void captureFrame({ backend, force: true, workerOnly });
    }, RECORD_INTERVAL_MS);
    recording.timer.unref?.();

    return { ok: true, id, startedAt: recording.startedAt };
  }

  async function stopRecording() {
    if (!recording.active) {
      return {
        ok: true,
        alreadyStopped: true,
        path: recording.lastPath,
        durationMs: recording.lastDurationMs,
        frameCount: recording.lastFrameCount,
      };
    }
    recording.active = false;
    if (recording.timer) {
      clearInterval(recording.timer);
      recording.timer = null;
    }
    const dir = recording.dir;
    const frameCount = recording.frameCount;
    const startedAt = recording.startedAt ?? now();
    const durationMs = Math.max(500, now() - startedAt);
    const ext = recording.ext || "jpg";
    recording.dir = null;

    if (!dir || frameCount === 0) {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
      recording.lastError = "No frames were captured during recording.";
      return { ok: false, error: recording.lastError, frameCount: 0, durationMs };
    }

    const outDir = resolveRecordingsDir();
    await mkdir(outDir, { recursive: true });
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const mp4Path = path.join(outDir, `browser-agent-${stamp}.mp4`);
    const fps = Math.max(1, Math.min(10, Math.round((frameCount / (durationMs / 1000)) * 10) / 10));

    let finalPath = mp4Path;
    try {
      await execFile(
        "ffmpeg",
        [
          "-y",
          "-framerate", String(fps),
          "-i", path.join(dir, `frame-%05d.${ext}`),
          "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
          "-c:v", "libx264",
          "-pix_fmt", "yuv420p",
          "-movflags", "+faststart",
          mp4Path,
        ],
        { env: withLocalBinEnv(env, platform), timeout: FFMPEG_TIMEOUT_MS, windowsHide: true },
      );
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    } catch (error) {
      const fallbackPath = path.join(outDir, `browser-agent-${stamp}.${ext}`);
      const lastFrameFile = path.join(dir, `frame-${String(frameCount).padStart(5, "0")}.${ext}`);
      await copyFile(lastFrameFile, fallbackPath).catch(() => {});
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      finalPath = fallbackPath;
      recording.lastError = `ffmpeg encode failed (${error instanceof Error ? error.message : String(error)}); saved last frame instead.`;
    }

    recording.lastPath = finalPath;
    recording.lastDurationMs = durationMs;
    recording.lastFrameCount = frameCount;
    return {
      ok: true,
      path: finalPath,
      durationMs,
      frameCount,
      warning: recording.lastError,
    };
  }

  return {
    sessionStart,
    sessionStop,
    getStatus,
    getWorkerProgress,
    desktopAction, workerDecision, stopDesktopWorker, registerWorker, activeWorkers,
    captureFrame,
    sendInput,
    startRecording,
    stopRecording,
    dispose() {
      if (recording.timer) {
        clearInterval(recording.timer);
        recording.timer = null;
      }
      recording.active = false;
    },
  };
}

export const defaultBrowserMirrorService = createBrowserMirrorService();
