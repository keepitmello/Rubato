// Shared Browser Agent mirror, interactive takeover, and recording service.
// Supports both `ego` (ego-browser nodejs) and `aside` (aside repl / aside session).
import { execFile as execFileCb } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  asideCliSearchDirs,
  defaultBackendForPlatform,
  readBrowserAgentSettings,
} from "../../../pi-runtime/features/media-tools/src/research/browser-agent-config.mjs";
import { activeAside, inspectOwnedAside, stopOwnedAside } from "../../../pi-runtime/features/media-tools/src/research/aside-session.mjs";
import { withEgoWorkerFrame } from "../../../pi-runtime/features/media-tools/src/research/ego-app-lifetime.mjs";
import { readWorkerProgressSteps, stopWorker, UNCONFIRMED_SHUTDOWN, workerFiles } from "../../../pi-runtime/features/media-tools/src/research/worker-control.mjs";
import { resolveFfmpegCommand } from "../../../pi-runtime/features/media-tools/src/read-media/ffmpeg.mjs";
import { withStandardToolEnv } from "../../../rubato-pi/src/runtime-paths.mjs";

const korean = new Map([
  ["No active Ego Browser task space yet.", "실행 중인 Ego 작업 공간이 없어. 브라우저 에이전트가 시작되면 자동으로 화면이 표시돼."],
  ["Waiting for the worker’s Aside tab…", "워커가 연 Aside 탭을 기다리는 중..."],
  ["Cannot stop Aside yet. Wait for the task to finish.", "Aside 작업을 아직 멈출 수 없어. 작업이 끝난 뒤 조작해줘."],
  ["No active Aside worker.", "실행 중인 Aside 워커가 없어."],
  ["Mirroring paused because personal Aside tabs cannot be distinguished.", "개인 Aside 탭과 구분할 수 없어 미러링을 보류했어."],
  ["Checking which Aside tab the worker opened…", "워커가 연 Aside 탭을 확인하는 중..."],
  ["Use clicks or the keyboard to control Ego directly.", "ego 모드는 중간 프롬프트 지시 대신 화면 클릭·키보드로 바로 조작할 수 있어."],
  ["No connected Aside session. Use clicks or the keyboard.", "현재 연결된 Aside 세션 ID가 없어. 화면 클릭·키보드 조작을 사용해줘."],
  ["Worker stopped. Check the refreshed screen before trying again.", "워커를 멈췄어. 새 화면을 확인한 뒤 다시 조작해줘."],
  ["Invalid browser worker.", "브라우저 작업을 확인할 수 없어."],
  ["No active desktop job at this path.", "이 경로에 실행 중인 컴퓨터 제어 작업이 없어."],
  [UNCONFIRMED_SHUTDOWN, "워커 종료를 확인하지 못했어. 아직 직접 조작하지 마."],
  ["Desktop stop was not confirmed.", "컴퓨터 제어 중지를 확인하지 못했어."],
  ["Invalid worker record.", "작업 기록을 확인할 수 없어."],
  ["No open tab in Aside Browser.", "Aside 브라우저에 열린 탭이 없어."],
  ["No open tab in Ego Browser.", "Ego 브라우저에 열린 탭이 없어."],
  ["No active Ego Browser task space.", "실행 중인 Ego 작업 공간이 없어."],
  ["No frames were captured during recording.", "녹화 중에 화면을 캡처하지 못했어."],
]);

const execFileDefault = promisify(execFileCb);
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

export function buildEgoCaptureScript({ targetId = null, spaceId = null, spaceName = null } = {}) {
  const optsJson = JSON.stringify({ targetId, spaceId, spaceName });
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
  const agentSpaces = spaces.filter((s) => s.ownership === "agent" && (!opts.spaceName || s.name === opts.spaceName));
  const candidates = opts.spaceId != null
    ? agentSpaces.filter((s) => s.id === opts.spaceId)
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
      rawTabs = Array.isArray(tabsRes) ? tabsRes.filter(t => !opts.spaceName || t.openedBy === "agent") : [];
      break;
    } catch {
      // Ended or unassigned space; try next candidate.
    }
  }
  if (!chosen || !task) {
    console.log("RUBATO_MIRROR_JSON:" + JSON.stringify({ ok: false, empty: true, tabs: [], error: "No active Ego Browser task space yet." }));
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
    const targetPage = tab.page || (tab.label && await task.page(tab.label));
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

export function buildEgoInputScript(action, payload = {}, { targetId = null, spaceId = null, spaceName = null } = {}) {
  const optsJson = JSON.stringify({ action, payload, targetId, spaceId, spaceName });
  return `
const opts = ${optsJson};
const spaces = await listTaskSpaces();
if (!Array.isArray(spaces) || spaces.length === 0) {
  console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, error: "No active Ego Browser task space." }));
} else {
  const agentSpaces = spaces.filter((s) => s.ownership === "agent" && (!opts.spaceName || s.name === opts.spaceName));
  const chosen = opts.spaceId != null ? agentSpaces.find((s) => s.id === opts.spaceId) : agentSpaces.at(-1);
  if (!chosen) throw new Error("No active Ego Browser task space.");
  const task = await taskSpace(chosen.id);
  const rawTabs = (await task.tabs()).filter(t => !opts.spaceName || t.openedBy === "agent");
  const tab = (opts.targetId ? rawTabs.find((t) => String(t.targetId ?? t.label ?? "") === opts.targetId) : null)
    || rawTabs.find((t) => t.active)
    || rawTabs[0];
  if (!tab) {
    console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, error: "No open tab in Ego Browser." }));
  } else {
    const targetPage = tab.page || (tab.label && await task.page(tab.label));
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
const excluded = new Set(opts.excludeTargetIds);
const workerList = (Array.isArray(rawTabs) ? rawTabs : []).filter((t) => {
  const id = String(t.targetId ?? t.id ?? "");
  return id && !excluded.has(id) && (!opts.targetId || id === opts.targetId);
});
const tabs = workerList.map((t) => ({
  targetId: String(t.targetId ?? t.id ?? ""),
  title: String(t.title ?? ""),
  url: String(t.url ?? ""),
  active: Boolean(t.active),
}));
const httpTabs = workerList.filter((t) => typeof t.url === "string" && /^https?:/i.test(t.url));
const ordered = opts.targetId
  ? workerList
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
  console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, empty: true, tabs: [], error: excluded.size > 0 ? "Waiting for the worker’s Aside tab…" : "No open tab in Aside Browser." }));
} else {
  const withTimeout = async (promise, ms) => {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("attach timeout")), ms);
      })]);
    } finally { clearTimeout(timer); }
  };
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
const preferred = opts.targetId ? list.find((t) => String(t.targetId ?? t.id ?? "") === opts.targetId)
  : httpTabs.find((t) => t.active && t.focusedWindow)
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
} = {}) {
  const sessions = new Map();
  let autoOpenSeq = 0;
  // Never put a frame or an in-flight promise in the public session history.
  const views = new WeakMap();
  function newView() {
    return { latestFrame: null, captureInFlight: null, lastCaptureError: null,
      selectedBackend: null, selectedTargetId: null, spaceId: null, spaceName: null,
      recording: { active: false, startedAt: null, frameCount: 0, lastPath: null,
        lastDurationMs: null, lastFrameCount: 0, lastError: null } };
  }
  const manual = newView();
  const invalid = { ok: false, empty: true, tabs: [], error: "Invalid browser worker." };

  function activeFor(threadId) {
    return [...sessions.values()].reverse().find(entry => entry.threadId === threadId && entry.status === "running");
  }

  function resolveView(input) {
    if (input.threadId === undefined && input.sessionId === undefined && !input.workerOnly) return manual;
    const entry = sessions.get(input.sessionId);
    if (!entry?.threadId || entry.threadId !== input.threadId || (input.backend && entry.backend !== input.backend)) return null;
    reap(entry);
    const view = views.get(entry);
    return entry.status === "running" || view?.takeover ? view : null;
  }

  function finish(entry, status) {
    const view = views.get(entry);
    entry.status = status;
    entry.updatedAt = entry.finishedAt = now();
    if (!view) return;
    clearTimeout(view.cacheExpiry);
    view.latestFrame = null;
    if (view.recording.active) void stopRecordingView(view).catch(() => {});
    if (!view.takeover && !view.stopping) views.delete(entry);
    trimSessions();
  }

  function isPidAlive(pid) {
    if (!Number.isSafeInteger(pid) || pid < 1) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error?.code === "EPERM";
    }
  }

  function reap(entry) {
    if (entry.status !== "running" || views.get(entry)?.stopping) return;
    const done = entry.workerDir && (existsSync(workerFiles(entry.workerDir).result) || existsSync(path.join(entry.workerDir, "final.json")));
    const dead = entry.workerPid && !isPidAlive(entry.workerPid);
    if (done || dead || now() - entry.startedAt > 45 * 60_000) finish(entry, "completed");
  }

  function asideArgs(job, profile = true) {
    const target = Array.isArray(job?.target) ? job.target.filter(arg => /^--(?:host|account)=/.test(arg)) : [];
    return [...target, ...(profile && job?.asideProfile ? [`--profile=${job.asideProfile}`] : [])];
  }

  async function queryAside(command, job, id) {
    const { stdout } = await execFile("aside", ["session", command, "--json", ...asideArgs(job, false), ...(id ? [id] : [])], {
      env: withLocalBinEnv(env, platform), timeout: CAPTURE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
    });
    return JSON.parse(stdout);
  }

  async function asideTab(entry, job) {
    const session = await inspectOwnedAside(job, queryAside, entry.asideSessionId);
    if (!session || !activeAside.has(session.status)) return null;
    entry.asideSessionId = session.id;
    const target = session.activeTabTargetId;
    if (typeof target !== "string" || target === session.browserBinding?.anchorTargetId || entry.excludeTargetIds.includes(target)) return null;
    return target;
  }

  function snapshotAsidePersonalTabs(entry, job) {
    if (entry.backend !== "aside") return;
    entry.snapshotState = "pending";
    const script = `const list = await listBrowserTabs(); console.log(${JSON.stringify(MARKER)} + JSON.stringify({ ids: Array.isArray(list) ? list.map((t) => String(t.targetId ?? t.id ?? "")).filter(Boolean) : [] }));`;
    void execFile("aside", ["repl", ...asideArgs(job), "--", script], {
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

  function resolveDefaultBackend() {
    try {
      return readSettings({ env, platform }).effectiveBackend ?? defaultBackendForPlatform(platform);
    } catch {
      return defaultBackendForPlatform(platform);
    }
  }

  function resolveEffectiveBackend(view, requested) {
    return view.entry?.backend ?? (["ego", "aside"].includes(requested) ? requested : view.selectedBackend ?? resolveDefaultBackend());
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
      if (oldest && oldest.status !== "running") sessions.delete(oldest.id);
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
    const job = browserJob(entry);
    if (input.workerDir != null || entry.threadId) {
      if (!job || input.backend !== job.backend) return { ok: false, error: "Invalid browser worker." };
      entry.workerPid = job.pid;
    }
    for (const previous of sessions.values()) reap(previous);
    if (sessions.get(id)?.status === "running") return invalid;
    const view = newView();
    view.entry = entry;
    view.selectedBackend = backend;
    views.set(entry, view);
    sessions.set(id, entry);
    entry.autoOpenSeq = ++autoOpenSeq;
    trimSessions();
    if (entry.threadId && input.snapshotTabs === true && entry.excludeTargetIds.length === 0) snapshotAsidePersonalTabs(entry, job);
    return { ok: true, session: entry, autoOpenSeq };
  }

  async function sessionStop(input = {}) {
    const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;
    const entry = id ? sessions.get(id) : null;
    if (entry) {
      if (typeof input.asideSessionId === "string" && input.asideSessionId.trim()) {
        entry.asideSessionId = input.asideSessionId.trim();
      }
      if (input.killBackend === true && entry.status === "running") {
        const view = views.get(entry);
        if (!view || view.stopping) return invalid;
        view.stopping = true;
        try {
          const job = browserJob(entry);
          if (!job?.live) throw new Error("Invalid browser worker.");
          if (entry.backend === "ego") {
            const receipt = await stopWorkerFn(job.dir, { keepBrowser: true });
            if (receipt?.shutdownConfirmed === false) throw new Error(UNCONFIRMED_SHUTDOWN);
            view.takeover = Boolean(receipt?.stopped && view.spaceName && view.spaceId != null);
          } else {
            if (!entry.asideSessionId || !view.latestFrame?.targetId) throw new Error("Cannot stop Aside yet. Wait for the task to finish.");
            const targetId = view.latestFrame.targetId;
            await stopOwnedAside(job, queryAside, entry.asideSessionId);
            view.selectedTargetId = targetId;
            view.takeover = true;
          }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        } finally {
          view.stopping = false;
        }
      }
      entry.error = typeof input.error === "string" && input.error.trim() ? input.error.trim() : null;
      finish(entry, entry.status === "stopped" || input.status === "stopped" ? "stopped" : input.status === "failed" ? "failed" : "completed");
    }
    return { ok: true, session: entry ?? null };
  }

  function getStatus(input = {}) {
    const threadId = input.threadId ?? null;
    const owned = [...sessions.values()].filter(entry => entry.threadId === threadId);
    for (const entry of owned) reap(entry);
    const activeSessions = owned.filter(entry => entry.status === "running");
    const requested = input.selectedSessionId ? activeSessions.find(entry => entry.id === input.selectedSessionId) : null;
    // A stopped worker stays visible only to an already open interactive view.
    const held = owned.find(entry => entry.id === input.sessionId && views.get(entry)?.takeover);
    const activeSession = requested ?? held ?? activeFor(threadId) ?? null;
    const recentSessions = owned
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 8);
    const view = activeSession ? views.get(activeSession) : threadId ? newView() : manual;
    const { selectedTargetId, latestFrame, lastCaptureError, recording } = view;
    const activeSteps = activeSession && browserJob(activeSession)
      ? readWorkerProgressSteps(activeSession.workerDir, 8)
      : [];
    return {
      ok: true,
      activeSession,
      activeSessions,
      takeover: !!view.takeover,
      activeSteps,
      recentSessions,
      defaultBackend: resolveDefaultBackend(),
      effectiveBackend: resolveEffectiveBackend(view),
      selectedBackend: view.selectedBackend,
      selectedTargetId,
      autoOpenSeq: activeSession?.autoOpenSeq ?? 0,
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

  // A bridge registration is a hint, never authority to read or interrupt a job.
  function validatedJob(dir) {
    try {
      if (typeof dir !== "string" || !path.isAbsolute(dir) ||
          dir.split(process.platform === "win32" ? /[\\/]/ : path.sep).some(part => part === ".." || part === ".") ||
          path.relative(dir, realpathSync(dir))) return null;
      const home = realpathSync(env.HOME ?? env.USERPROFILE ?? os.homedir());
      const parent = path.dirname(dir);
      const session = path.dirname(parent);
      const inline = !path.relative(path.join(home, ".rubato", "research", "inline"), parent);
      const saved = path.basename(parent) === "research" && path.basename(session).endsWith("-artifacts") &&
        ["sessions", "agy-bridge-sessions"].some(name => {
          const relative = path.relative(path.join(home, ".rubato-pi", "agent", name), session);
          return relative && !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
        });
      if (!saved && !inline) return null;
      const files = workerFiles(dir);
      const record = path.join(dir, "job.json");
      for (const file of [record, files.progress, files.result, files.stop, path.join(dir, "final.json")]) {
        try { if (!lstatSync(file).isFile()) return null; }
        catch (error) { if (error.code !== "ENOENT") return null; }
      }
      const job = JSON.parse(readFileSync(record, "utf8"));
      if (job.id !== path.basename(dir) || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(job.id) ||
          !path.isAbsolute(job.dir) || path.relative(job.dir, dir) || path.relative(realpathSync(job.dir), dir) ||
          !Number.isSafeInteger(job.pid) || job.pid < 1) return null;
      const desktop = job.name === "computer_use" && job.backend === "cua" && saved;
      const browser = job.name === "browser_agent" && ["ego", "aside"].includes(job.backend);
      if (!desktop && !browser) return null;
      return { ...job, dir, desktop, live: isPidAlive(job.pid) && !existsSync(files.result) && !existsSync(path.join(dir, "final.json")) };
    } catch { return null; }
  }

  function browserJob(entry) {
    const job = validatedJob(entry.workerDir);
    return job && !job.desktop && job.id === entry.id && job.backend === entry.backend &&
      (job.backend === "aside" || entry.workerPid == null || entry.workerPid === job.pid) ? job : null;
  }

  function progressJob(file) {
    if (typeof file !== "string" || path.basename(file) !== "progress.jsonl" || !existsSync(file)) return null;
    return validatedJob(path.dirname(file));
  }

  async function stopDesktopWorker({ progressPath } = {}) {
    const job = progressJob(progressPath);
    if (!job?.desktop || !job.live) return { ok: false, error: "No active desktop job at this path." };
    try {
      const receipt = await stopWorkerFn(job.dir);
      if (receipt?.shutdownConfirmed === false) return { ok: false, shutdownConfirmed: false, error: UNCONFIRMED_SHUTDOWN };
      return { ok: true, stopped: receipt?.stopped === true };
    } catch { return { ok: false, error: "Desktop stop was not confirmed." }; }
  }

  function getWorkerProgress(input = {}) {
    const job = progressJob(input.progressPath);
    if (!job) return { ok: false, steps: [], done: false, error: "Invalid worker record." };
    const resolvedDir = job.dir;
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
    return {
      ok: true,
      steps,
      done: Boolean(result),
      succeeded: result ? result.ok === true : null,
      model: typeof result?.model === "string" ? result.model : null,
      error: typeof result?.error === "string" ? result.error : null,
    };
  }

  async function runCaptureOnce(view, backend, spaceName) {
    const { entry, selectedTargetId, spaceId } = view;
    if (entry && (view.stopping || (!view.takeover && entry.status !== "running"))) return invalid;
    if (entry && backend === "ego") {
      if (view.takeover) spaceName = view.spaceName;
      if (!spaceName || (view.spaceName && view.spaceName !== spaceName)) return invalid;
      view.spaceName = spaceName;
    }
    const runEnv = withLocalBinEnv(env, platform);
    let stdout = "";
    if (backend === "ego") {
      const script = buildEgoCaptureScript({ targetId: selectedTargetId, spaceId, spaceName });
      const res = await execFile("ego-browser", ["nodejs", "-e", script], {
        env: runEnv,
        timeout: CAPTURE_TIMEOUT_MS,
        maxBuffer: 24 * 1024 * 1024,
        windowsHide: true,
      });
      stdout = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n");
    } else {
      const job = entry && browserJob(entry);
      if (entry && !job) return invalid;
      const targetId = entry && !view.takeover ? await asideTab(entry, job) : selectedTargetId;
      if (entry && (!targetId || (!view.takeover && entry.status !== "running"))) {
        return { ok: false, empty: true, backend, tabs: [], error: "Waiting for the worker’s Aside tab…" };
      }
      const script = buildAsideCaptureScript({ targetId, excludeTargetIds: entry?.excludeTargetIds });
      const res = await execFile("aside", ["repl", ...asideArgs(job), "--", script], {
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
    if (entry && (view.stopping || views.get(entry) !== view)) return invalid;
    if (entry && !view.takeover) {
      reap(entry);
      if (entry.status !== "running") return invalid;
    }
    if (typeof parsed.spaceId === "number") view.spaceId = parsed.spaceId;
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
    // The short frame cache is only for coalescing polls. Never retain image
    // bytes after a viewer switches threads or closes an interactive takeover.
    view.latestFrame = frame;
    clearTimeout(view.cacheExpiry);
    view.cacheExpiry = setTimeout(() => {
      if (view.latestFrame) view.latestFrame = { ...view.latestFrame, base64: undefined };
    }, FRAME_CACHE_MS);
    view.cacheExpiry.unref?.();
    view.lastCaptureError = null;
    await appendRecordingFrameIfNeeded(view.recording, frame);
    return frame;
  }

  async function appendRecordingFrameIfNeeded(recording, frame) {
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
    const view = resolveView(input);
    if (!view) return { ...invalid, backend: input.backend ?? resolveDefaultBackend() };
    const { entry, latestFrame } = view;
    const backend = resolveEffectiveBackend(view, input.backend);
    if (!entry) {
      view.selectedBackend = backend;
      if (input.targetId) view.selectedTargetId = input.targetId;
    }
    if (entry && backend === "aside" && entry.snapshotState !== "ready") {
      return { ok: false, empty: true, backend, tabs: [], error: entry.snapshotState === "failed"
        ? "Mirroring paused because personal Aside tabs cannot be distinguished." : "Checking which Aside tab the worker opened…" };
    }
    if (!input.force && latestFrame?.base64 && latestFrame.backend === backend && now() - latestFrame.capturedAt < FRAME_CACHE_MS) return latestFrame;
    if (view.captureInFlight) return view.captureInFlight;
    const capture = space => runCaptureOnce(view, backend, space);
    view.captureInFlight = (backend === "ego" && entry
      ? withEgoWorkerFrame(capture, { env, platform, workerPid: entry.workerPid, takeover: view.takeover }).then(frame => frame ?? {
        ok: false, empty: true, backend, tabs: [], error: "No active Ego Browser task space yet.",
      }) : capture())
      .catch(error => {
        view.lastCaptureError = error instanceof Error ? error.message : String(error);
        return { ok: false, backend, error: view.lastCaptureError, tabs: [] };
      }).finally(() => { view.captureInFlight = null; });
    return view.captureInFlight;
  }

  async function sendInput(input = {}) {
    const view = resolveView(input);
    if (!view) return invalid;
    const active = view.entry;
    if (view.stopping || (view.takeover && !view.latestFrame)) return invalid;
    const action = typeof input.action === "string" ? input.action.trim() : "";
    if (active && (action === "selectBackend" || action === "selectTab")) return invalid;
    if (!action) return { ok: false, error: "action is required." };

    if (action === "selectBackend") {
      if (input.backend === "ego" || input.backend === "aside") {
        view.selectedBackend = input.backend;
        view.selectedTargetId = null;
        view.latestFrame = null;
        return { ok: true, backend: view.selectedBackend };
      }
      return { ok: false, error: "backend must be 'ego' or 'aside'." };
    }

    if (action === "selectTab") {
      view.selectedTargetId = typeof input.targetId === "string" && input.targetId.trim() ? input.targetId.trim() : null;
      view.latestFrame = null;
      return { ok: true, targetId: view.selectedTargetId };
    }

    const backend = resolveEffectiveBackend(view, input.backend);

    if (action === "steer") {
      const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
      if (!prompt) return { ok: false, error: "prompt is required for steer." };
      if (backend === "aside" && active?.asideSessionId) {
        try {
          await execFile("aside", ["session", "steer", ...asideArgs(browserJob(active), false), active.asideSessionId, "--", prompt], {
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
          ? "Use clicks or the keyboard to control Ego directly."
          : "No connected Aside session. Use clicks or the keyboard.",
      };
    }

    // The mirror is not a second controller while a worker is active. Stop first,
    // then refresh the view; never dispatch a click against the pre-stop snapshot.
    const running = (active ? [active] : [...sessions.values()].filter(entry => !entry.threadId)).filter(entry => entry.backend === backend && entry.status === "running");
    if (running.length) {
      const stopped = await Promise.all(running.map((entry) => sessionStop({ id: entry.id, status: "stopped", killBackend: true })));
      const failed = stopped.find((result) => !result.ok);
      return failed ?? { ok: false, error: "Worker stopped. Check the refreshed screen before trying again." };
    }

    const runEnv = withLocalBinEnv(env, platform);
    try {
      let stdout = "";
      if (backend === "ego") {
        const script = buildEgoInputScript(action, input, { targetId: view.selectedTargetId, spaceId: view.spaceId, spaceName: view.spaceName });
        const res = await execFile("ego-browser", ["nodejs", "-e", script], {
          env: runEnv,
          timeout: INPUT_TIMEOUT_MS,
          windowsHide: true,
        });
        stdout = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n");
      } else {
        const script = buildAsideInputScript(action, input, { targetId: view.selectedTargetId });
        const res = await execFile("aside", ["repl", ...asideArgs(active && browserJob(active)), "--", script], {
          env: runEnv,
          timeout: INPUT_TIMEOUT_MS,
          windowsHide: true,
        });
        stdout = [res.stdout ?? "", res.stderr ?? ""].filter(Boolean).join("\n");
      }
      view.latestFrame = null;
      const parsed = parseMarkedJson(stdout);
      if (parsed && parsed.ok === false) return parsed;
      return { ok: true, action, backend };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function startRecording(input = {}) {
    const view = resolveView(input);
    if (!view) return invalid;
    const { recording } = view;
    if (view.takeover || view.stopping || recording.saving) return invalid;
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
    if (recording.active || recording.saving || resolveView(input) !== view) {
      await rm(dir, { recursive: true, force: true });
      return invalid;
    }
    recording.active = true;
    recording.id = id;
    recording.dir = dir;
    recording.ext = "jpg";
    recording.startedAt = now();
    recording.frameCount = 0;
    recording.lastError = null;

    const capture = () => void captureFrame({ ...input, force: true });
    capture();
    recording.timer = setInterval(capture, RECORD_INTERVAL_MS);
    recording.timer.unref?.();
    return { ok: true, id, startedAt: recording.startedAt };
  }

  async function stopRecording(input = {}) {
    const view = resolveView(input);
    return view ? stopRecordingView(view) : invalid;
  }

  async function stopRecordingView(view) {
    const { recording } = view;
    if (!recording.active) {
      return {
        ok: true,
        alreadyStopped: true,
        path: recording.lastPath,
        durationMs: recording.lastDurationMs,
        frameCount: recording.lastFrameCount,
      };
    }
    recording.saving = true;
    try {
      return await saveRecording(view, recording);
    } finally {
      recording.saving = false;
    }
  }

  async function saveRecording(view, recording) {
    recording.active = false;
    if (recording.timer) {
      clearInterval(recording.timer);
      recording.timer = null;
    }
    await view.captureInFlight;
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
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-").slice(0, 19) + "-" + recording.id;
    const mp4Path = path.join(outDir, `browser-agent-${stamp}.mp4`);
    const fps = Math.max(1, Math.min(10, Math.round((frameCount / (durationMs / 1000)) * 10) / 10));

    let finalPath = mp4Path;
    try {
      const ffmpegEnv = withLocalBinEnv(env, platform);
      const ffmpegArgs = [
        "-y",
        "-framerate", String(fps),
        "-i", path.join(dir, `frame-%05d.${ext}`),
        "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        mp4Path,
      ];
      const runEncode = (bin) => execFile(bin, ffmpegArgs, { env: ffmpegEnv, timeout: FFMPEG_TIMEOUT_MS, windowsHide: true });
      try {
        await runEncode("ffmpeg");
      } catch (firstError) {
        if (firstError?.code !== "ENOENT") throw firstError;
        const resolvedBin = await resolveFfmpegCommand("ffmpeg", { env: ffmpegEnv, platform });
        await runEncode(resolvedBin);
      }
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

  // Translate only fixed service messages, never worker or application output.
  function localized(input, result) {
    return /^ko(?:[-_]|$)/i.test(input?.locale ?? env.LANG ?? "") && korean.has(result?.error)
      ? { ...result, error: korean.get(result.error) } : result;
  }
  return {
    sessionStart: input => localized(input, sessionStart(input)),
    sessionStop: async input => localized(input, await sessionStop(input)),
    getStatus,
    getWorkerProgress: input => localized(input, getWorkerProgress(input)),
    stopDesktopWorker: async input => localized(input, await stopDesktopWorker(input)),
    captureFrame: async input => localized(input, await captureFrame(input)),
    sendInput: async input => localized(input, await sendInput(input)),
    startRecording,
    stopRecording,
    dispose() {
      for (const view of [manual, ...[...sessions.values()].map(entry => views.get(entry))]) {
        if (!view) continue;
        const { recording } = view;
        clearTimeout(view.cacheExpiry);
        clearInterval(recording.timer);
        recording.active = false;
        if (recording.dir) void rm(recording.dir, { recursive: true, force: true }).catch(() => {});
        view.latestFrame = null;
      }
      sessions.clear();
    },
  };
}

export const defaultBrowserMirrorService = createBrowserMirrorService();
