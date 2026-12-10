#!/usr/bin/env node
// Shared loopback backend daemon for AGY's `rubato-tools` MCP server.
// Loads the Pi runtime & extensions ONCE per (agentDir, runtimeRoot, codeStamp) and hosts
// isolated per-thread sessions for thin stdio `agy-mcp-server.mjs` proxies.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DAEMON_STRIPPED_ENV_KEYS,
  computeAgyDaemonCodeStamp,
  daemonDescriptorPath,
  pidIsAlive,
  resolveDaemonTarget,
} from "./agy-mcp-client.mjs";
import { handleAgyLeadControlRequest, openAgyNativeTools } from "./agy-native-tools.mjs";
import { exitEngine, installExitGuard } from "../pi-server/src/exit-guard.mjs";

const DEFAULT_IDLE_SHUTDOWN_MS = 60_000;
const DEFAULT_HANDOFF_GRACE_MS = 15_000;
const REWINDING_CHECK_TIMEOUT_MS = 1_000;
const AUTH_TIMEOUT_MS = 5_000;
const MAX_LINE_BYTES = 64 * 1024 * 1024;
const APPROVAL_FORM_URL_RE = /^http:\/\/127\.0\.0\.1:\d+\/form$/;

async function defaultCheckRewinding(approvalUrl, approvalToken) {
  try {
    const rewindingUrl = new URL("/rewinding", approvalUrl).href;
    const response = await fetch(rewindingUrl, {
      method: "GET",
      redirect: "error",
      headers: { authorization: approvalToken },
      signal: AbortSignal.timeout(REWINDING_CHECK_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.rewinding === true;
  } catch {
    return false;
  }
}

function sessionHandoffKey(cwd, sessionEnv, approvalUrl, approvalToken) {
  if (sessionEnv.RUBATO_TASK_MEMBER || sessionEnv.RUBATO_AGY_CHILD_WAKE_URL) return null;
  if (!approvalUrl || !approvalToken || !APPROVAL_FORM_URL_RE.test(approvalUrl)) return null;
  const threadId = typeof sessionEnv.T3CODE_THREAD_ID === "string" ? sessionEnv.T3CODE_THREAD_ID.trim() : "";
  return JSON.stringify([approvalUrl, threadId, cwd]);
}

function parseIdleMs(env = process.env) {
  const raw = env?.RUBATO_AGY_DAEMON_IDLE_MS;
  if (typeof raw !== "string" || !raw.trim()) return DEFAULT_IDLE_SHUTDOWN_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_IDLE_SHUTDOWN_MS;
  return Math.max(100, Math.floor(parsed));
}

function tokenEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function cleanupStaleDescriptors(daemonDir) {
  try {
    for (const name of readdirSync(daemonDir)) {
      if (!name.startsWith("agy-mcp-daemon-") || !name.endsWith(".json")) continue;
      const full = path.join(daemonDir, name);
      try {
        const parsed = JSON.parse(readFileSync(full, "utf8"));
        if (Number.isInteger(parsed?.pid) && !pidIsAlive(parsed.pid)) {
          rmSync(full, { force: true });
        }
      } catch { /* ignore unreadable/racing files */ }
    }
  } catch { /* best-effort */ }
}

function removeOwnDescriptor(descriptorPath, expectedPid, expectedToken) {
  if (!descriptorPath) return;
  try {
    const parsed = JSON.parse(readFileSync(descriptorPath, "utf8"));
    if (parsed?.pid !== expectedPid || parsed?.token !== expectedToken) return;
    rmSync(descriptorPath, { force: true });
  } catch { /* already gone */ }
}

function writeDescriptorAtomic(descriptorPath, payload) {
  mkdirSync(path.dirname(descriptorPath), { recursive: true, mode: 0o700 });
  const tmp = `${descriptorPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
  renameSync(tmp, descriptorPath);
}

/**
 * Start a shared `rubato-tools` backend daemon on loopback.
 * Accepts an optional `openSession` override for fast unit tests without booting Pi.
 */
export async function startAgyMcpDaemon({
  agentDir,
  runtimeRoot = "",
  daemonDir,
  descriptorPath,
  codeStamp = computeAgyDaemonCodeStamp({ runtimeRoot }),
  idleTimeoutMs = parseIdleMs(process.env),
  handoffGraceMs = DEFAULT_HANDOFF_GRACE_MS,
  checkRewinding = defaultCheckRewinding,
  openSession = openAgyNativeTools,
  onIdleShutdown,
} = {}) {
  const token = randomBytes(32).toString("hex");
  const controlRegistry = new Map();
  const controlServer = createHttpServer(async (req, res) => {
    if (req.headers.origin) {
      res.writeHead(403);
      res.end();
      return;
    }
    const auth = req.headers.authorization ?? "";
    let matched = null;
    for (const [entryToken, entry] of controlRegistry.entries()) {
      if (tokenEquals(auth, entryToken)) {
        matched = entry;
        break;
      }
    }
    if (!matched) {
      res.writeHead(403);
      res.end();
      return;
    }
    await handleAgyLeadControlRequest(matched.session, req, res, {
      getPendingWork: matched.getPendingWork,
    });
  });

  await new Promise((resolve, reject) => {
    controlServer.once("error", reject);
    controlServer.listen(0, "127.0.0.1", () => resolve());
  });
  const controlAddr = controlServer.address();
  if (!controlAddr || typeof controlAddr === "string") {
    controlServer.close();
    throw new Error("Could not bind shared AGY control HTTP server");
  }
  const controlBaseUrl = `http://127.0.0.1:${controlAddr.port}`;

  const registerControlEndpoint = (session, { getPendingWork } = {}) => {
    const entryToken = `Bearer ${randomUUID()}${randomUUID()}`;
    controlRegistry.set(entryToken, { session, getPendingWork });
    return {
      url: controlBaseUrl,
      token: entryToken,
      pid: process.pid,
      close() {
        controlRegistry.delete(entryToken);
      },
    };
  };

  const connections = new Set();
  // Live lead sessions parked briefly while agy-native lands a rewind (session/close -> session/resume),
  // so the respawned stdio MCP proxy reattaches without killing running subagents or teams.
  const parkedSessions = new Map();
  const disconnectingByKey = new Map();
  let closing = false;
  let idleTimer = null;

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const armIdleTimer = () => {
    if (closing || connections.size > 0 || parkedSessions.size > 0 || idleTimeoutMs === Infinity) return;
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (closing || connections.size > 0 || parkedSessions.size > 0) return;
      void shutdown().then(() => onIdleShutdown?.());
    }, idleTimeoutMs);
    idleTimer.unref?.();
  };

  const closeSessionPromise = async (pendingSession) => {
    if (!pendingSession) return;
    try {
      const opened = await pendingSession.catch(() => null);
      await opened?.close?.();
    } catch { /* best-effort teardown */ }
  };

  const parkSession = (key, pendingSession) => {
    const existing = parkedSessions.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      parkedSessions.delete(key);
      void closeSessionPromise(existing.sessionPromise);
    }
    const timer = setTimeout(() => {
      const current = parkedSessions.get(key);
      if (current?.timer !== timer) return;
      parkedSessions.delete(key);
      void closeSessionPromise(current.sessionPromise).finally(() => armIdleTimer());
    }, handoffGraceMs);
    timer.unref?.();
    parkedSessions.set(key, { sessionPromise: pendingSession, timer });
  };

  const claimSessionForHandoff = (key) => {
    if (!key) return null;
    const parked = parkedSessions.get(key);
    if (parked) {
      clearTimeout(parked.timer);
      parkedSessions.delete(key);
      return parked.sessionPromise;
    }
    const disconnecting = disconnectingByKey.get(key);
    if (disconnecting && !disconnecting.claimed) {
      disconnecting.claimed = true;
      disconnectingByKey.delete(key);
      return disconnecting.sessionPromise;
    }
    return null;
  };

  const tcpServer = net.createServer((socket) => {
    if (closing) {
      socket.destroy();
      return;
    }
    socket.setNoDelay(true);
    clearIdleTimer();

    let authed = false;
    let buffer = "";
    let sessionPromise = null;
    let handoffMeta = null;
    let sessionClosed = false;
    const inFlightCalls = new Map();
    const pendingElicits = new Map();

    const send = (frame) => {
      if (socket.destroyed || !socket.writable) return;
      try {
        socket.write(`${JSON.stringify(frame)}\n`);
      } catch { /* socket closed */ }
    };

    const cleanupConnection = async () => {
      if (sessionClosed) return;
      sessionClosed = true;
      for (const [, controller] of inFlightCalls) controller.abort();
      inFlightCalls.clear();
      for (const [, finish] of pendingElicits) finish(undefined);
      pendingElicits.clear();
      const pendingSession = sessionPromise;
      sessionPromise = null;
      const meta = handoffMeta;
      handoffMeta = null;
      if (pendingSession) {
        let keepAlive = false;
        if (!closing && meta && handoffGraceMs > 0) {
          const pendingHandoff = { sessionPromise: pendingSession, claimed: false };
          disconnectingByKey.set(meta.key, pendingHandoff);
          let rewinding = false;
          try {
            rewinding = Boolean(await checkRewinding(meta.approvalUrl, meta.approvalToken));
          } catch {
            rewinding = false;
          }
          if (disconnectingByKey.get(meta.key) === pendingHandoff) {
            disconnectingByKey.delete(meta.key);
          }
          if (pendingHandoff.claimed) {
            keepAlive = true;
          } else if (rewinding && !closing) {
            parkSession(meta.key, pendingSession);
            keepAlive = true;
          }
        }
        if (!keepAlive) {
          await closeSessionPromise(pendingSession);
        }
      }
      connections.delete(connRecord);
      armIdleTimer();
    };

    const connRecord = { socket, cleanup: cleanupConnection };
    connections.add(connRecord);

    const authTimer = setTimeout(() => {
      if (!authed) {
        send({ type: "auth.error", code: "auth_timeout", message: "Authentication timed out" });
        socket.destroy();
      }
    }, AUTH_TIMEOUT_MS);
    authTimer.unref?.();

    const makeClientElicit = () => (message, requestedSchema, signal) => {
      if (socket.destroyed || sessionClosed || signal?.aborted) return Promise.resolve(undefined);
      const elicitId = `elicit-${randomUUID()}`;
      return new Promise((resolve) => {
        const finish = (value) => {
          if (!pendingElicits.delete(elicitId)) return;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        };
        const onAbort = () => {
          if (!socket.destroyed) send({ type: "elicit.cancel", elicitId });
          finish(undefined);
        };
        const timer = setTimeout(onAbort, 120_000);
        timer.unref?.();
        pendingElicits.set(elicitId, finish);
        signal?.addEventListener("abort", onAbort, { once: true });
        send({ type: "elicit.request", elicitId, message, requestedSchema });
      });
    };

    const makeApprovalUrlElicit = (url, approvalToken) => async (message, requestedSchema, signal) => {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { authorization: approvalToken, "content-type": "application/json" },
        body: JSON.stringify({ message, requestedSchema }),
      }).catch(() => undefined);
      return response?.ok ? await response.json() : undefined;
    };

    const handleFrame = async (frame) => {
      if (!frame || typeof frame !== "object") return;
      if (!authed) {
        clearTimeout(authTimer);
        if (frame.type !== "auth" || !tokenEquals(frame.token, token)) {
          send({ type: "auth.error", code: "unauthorized", message: "Invalid daemon token" });
          socket.destroy();
          return;
        }
        if (codeStamp && frame.codeStamp !== codeStamp) {
          send({ type: "auth.error", code: "stamp_mismatch", message: "Daemon code stamp mismatch" });
          socket.destroy();
          return;
        }
        authed = true;
        send({ type: "auth.ok", pid: process.pid, version: 1 });
        return;
      }

      const id = frame.id;
      if (frame.type === "elicit.response" && typeof frame.elicitId === "string") {
        pendingElicits.get(frame.elicitId)?.(frame.value);
        return;
      }
      if (frame.type === "tools.cancel") {
        inFlightCalls.get(id)?.abort();
        return;
      }
      if (frame.type === "session.open") {
        if (sessionPromise) {
          send({ type: "response", id, result: { ok: true } });
          return;
        }
        const sessionEnv = frame.env && typeof frame.env === "object" && !Array.isArray(frame.env)
          ? frame.env
          : {};
        const cwd = typeof frame.cwd === "string" && frame.cwd ? frame.cwd : process.cwd();
        const approvalUrl = typeof sessionEnv.RUBATO_AGY_APPROVAL_URL === "string"
          ? sessionEnv.RUBATO_AGY_APPROVAL_URL
          : "";
        const approvalToken = typeof sessionEnv.RUBATO_AGY_APPROVAL_TOKEN === "string"
          ? sessionEnv.RUBATO_AGY_APPROVAL_TOKEN
          : "";
        const key = sessionHandoffKey(cwd, sessionEnv, approvalUrl, approvalToken);
        const claimed = claimSessionForHandoff(key);
        handoffMeta = key ? { key, approvalUrl, approvalToken } : null;
        const elicit = approvalUrl && approvalToken && APPROVAL_FORM_URL_RE.test(approvalUrl)
          ? makeApprovalUrlElicit(approvalUrl, approvalToken)
          : frame.hasClientElicit
            ? makeClientElicit()
            : undefined;
        sessionPromise = claimed ?? Promise.resolve().then(() =>
          openSession({
            cwd,
            env: sessionEnv,
            elicit,
            registerControlEndpoint,
          }),
        );
        try {
          await sessionPromise;
          if (sessionClosed) return;
          send({ type: "response", id, result: { ok: true } });
        } catch (error) {
          sessionPromise = null;
          handoffMeta = null;
          send({ type: "error", id, message: error?.message ?? String(error) });
        }
        return;
      }
      if (frame.type === "tools.list") {
        if (!sessionPromise) {
          send({ type: "error", id, message: "Session is not open" });
          return;
        }
        try {
          const opened = await sessionPromise;
          const tools = await opened.list();
          send({ type: "response", id, result: { tools } });
        } catch (error) {
          send({ type: "error", id, message: error?.message ?? String(error) });
        }
        return;
      }
      if (frame.type === "tools.call") {
        if (!sessionPromise) {
          send({ type: "error", id, message: "Session is not open" });
          return;
        }
        const controller = new AbortController();
        inFlightCalls.set(id, controller);
        try {
          const opened = await sessionPromise;
          const result = await opened.call(frame.name, frame.args, { signal: controller.signal });
          if (!controller.signal.aborted) {
            send({ type: "response", id, result });
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            send({ type: "error", id, message: error?.message ?? String(error) });
          }
        } finally {
          inFlightCalls.delete(id);
        }
        return;
      }
      if (frame.type === "session.close") {
        await cleanupConnection();
        send({ type: "response", id, result: { ok: true } });
        socket.end();
        return;
      }
      if (id !== undefined) {
        send({ type: "error", id, message: `Unknown daemon message type: ${String(frame.type)}` });
      }
    };

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (Buffer.byteLength(buffer, "utf8") > MAX_LINE_BYTES) {
        socket.destroy();
        return;
      }
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          socket.destroy();
          return;
        }
        void handleFrame(frame);
      }
    });

    socket.on("close", () => {
      clearTimeout(authTimer);
      void cleanupConnection();
    });
    socket.on("error", () => {
      clearTimeout(authTimer);
      void cleanupConnection();
    });
  });

  await new Promise((resolve, reject) => {
    tcpServer.once("error", reject);
    tcpServer.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = tcpServer.address();
  if (!addr || typeof addr === "string") {
    tcpServer.close();
    controlServer.close();
    throw new Error("Could not bind AGY MCP daemon TCP server");
  }

  const effectiveDescriptorPath = descriptorPath
    || (daemonDir && agentDir
      ? daemonDescriptorPath(daemonDir, { agentDir, runtimeRoot, codeStamp })
      : null);

  if (daemonDir) cleanupStaleDescriptors(daemonDir);
  if (effectiveDescriptorPath) {
    writeDescriptorAtomic(effectiveDescriptorPath, {
      version: 1,
      pid: process.pid,
      port: addr.port,
      controlPort: controlAddr.port,
      token,
      agentDir: agentDir ?? null,
      runtimeRoot: runtimeRoot || null,
      codeStamp,
      startedAt: Date.now(),
    });
  }

  async function shutdown() {
    if (closing) return;
    closing = true;
    clearIdleTimer();
    removeOwnDescriptor(effectiveDescriptorPath, process.pid, token);
    const parked = [...parkedSessions.values()];
    parkedSessions.clear();
    disconnectingByKey.clear();
    for (const entry of parked) clearTimeout(entry.timer);
    const active = [...connections];
    await Promise.allSettled([
      ...active.map(async (conn) => {
        try { await conn.cleanup(); } finally { conn.socket.destroy(); }
      }),
      ...parked.map((entry) => closeSessionPromise(entry.sessionPromise)),
    ]);
    await Promise.allSettled([
      new Promise((resolve) => tcpServer.close(() => resolve())),
      new Promise((resolve) => {
        controlServer.close(() => resolve());
        controlServer.closeAllConnections?.();
      }),
    ]);
  }

  armIdleTimer();

  return {
    pid: process.pid,
    port: addr.port,
    controlPort: controlAddr.port,
    controlBaseUrl,
    token,
    codeStamp,
    descriptorPath: effectiveDescriptorPath,
    get sessionCount() {
      return connections.size + parkedSessions.size;
    },
    close: shutdown,
  };
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (typeof value !== "string") continue;
    if (flag === "--agent-dir") { out.agentDir = value; i += 1; }
    else if (flag === "--runtime-root") { out.runtimeRoot = value; i += 1; }
    else if (flag === "--daemon-dir") { out.daemonDir = value; i += 1; }
    else if (flag === "--descriptor") { out.descriptorPath = value; i += 1; }
    else if (flag === "--code-stamp") { out.codeStamp = value; i += 1; }
  }
  return out;
}

const realOrSelf = (file) => { try { return realpathSync(file); } catch { return path.resolve(file); } };
const isMain = process.argv[1] && realOrSelf(process.argv[1]) === realOrSelf(fileURLToPath(import.meta.url));

if (isMain) {
  installExitGuard({
    report: (error) => process.stderr.write(`agy-mcp-daemon: ${error?.stack ?? error}\n`),
  });
  // Defense-in-depth: scrub any session-scoped vars from daemon process.env immediately.
  for (const key of DAEMON_STRIPPED_ENV_KEYS) delete process.env[key];
  process.env.RUBATO_EXTERNAL_WAKE = "1";
  process.env.PI_OFFLINE = "1";

  const cli = parseCliArgs(process.argv.slice(2));
  const resolved = (!cli.agentDir || !cli.descriptorPath)
    ? await resolveDaemonTarget(process.env)
    : null;

  const daemon = await startAgyMcpDaemon({
    agentDir: cli.agentDir ?? resolved?.agentDir,
    runtimeRoot: cli.runtimeRoot ?? resolved?.runtimeRoot ?? "",
    daemonDir: cli.daemonDir ?? resolved?.daemonDir,
    descriptorPath: cli.descriptorPath ?? resolved?.descriptorPath,
    codeStamp: cli.codeStamp ?? resolved?.codeStamp,
    onIdleShutdown: () => {
      exitEngine(0);
    },
  });

  const stop = () => {
    void daemon.close().finally(() => exitEngine(0));
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
