// Lightweight, zero-dependency client for the shared `rubato-tools` AGY MCP daemon.
// Imported by the thin stdio proxy (`agy-mcp-server.mjs`) so per-thread proxies stay ~20-35 MB
// RSS and start in milliseconds while the heavy Pi runtime lives once in `agy-mcp-daemon.mjs`.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, closeSync, constants as fsConstants, openSync, statSync } from "node:fs";
import { mkdir, open, readFile, realpath, unlink } from "node:fs/promises";
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DAEMON_ENTRY_FILE = path.join(HERE, "agy-mcp-daemon.mjs");
const STAMP_FILES = Object.freeze([
  path.join(HERE, "agy-mcp-daemon.mjs"),
  path.join(HERE, "agy-mcp-client.mjs"),
  path.join(HERE, "agy-mcp-server.mjs"),
  path.join(HERE, "agy-native-tools.mjs"),
  path.join(HERE, "src", "session-state.mjs"),
  path.join(HERE, "src", "agy-speed.mjs"),
]);

// Session- and thread-scoped variables that must NEVER leak into the shared daemon's process.env.
// Each session sends its own env map in `session.open` instead.
export const DAEMON_STRIPPED_ENV_KEYS = Object.freeze([
  "T3CODE_THREAD_ID",
  "T3CODE_PROJECT_ID",
  "T3_ACP_MCP_URL",
  "T3_ACP_MCP_TOKEN",
  "T3_ACP_MCP_SERVER_NAME",
  "RUBATO_AGY_WORKSPACE",
  "RUBATO_AGY_MODEL",
  "RUBATO_AGY_APPROVAL_URL",
  "RUBATO_AGY_APPROVAL_TOKEN",
  "RUBATO_AGY_MCP_READY_URL",
  "RUBATO_AGY_MCP_READY_TOKEN",
  "RUBATO_AGY_CHILD_WAKE_URL",
  "RUBATO_AGY_CHILD_WAKE_TOKEN",
  "RUBATO_AGY_CHILD_AWAITING_URL",
  "RUBATO_TASK_MEMBER",
  "SENPI_TASK_MEMBER",
  "RUBATO_TASK_MEMBER_TASK_ID",
  "RUBATO_TASK_TEAM_CONFIG",
  "SENPI_TASK_TEAM_CONFIG",
  "RUBATO_MEMBER_TOOLS_ONLY",
  "RUBATO_PI_ROLE",
  "RUBATO_COMPANION_ID",
  "RUBATO_COMPANION_HOME",
  "RUBATO_COMPANION_EXTENSIONS",
  "RUBATO_COMPANION_MODEL",
]);

const DAEMON_STRIPPED_KEY_SET = new Set(DAEMON_STRIPPED_ENV_KEYS);
const DEFAULT_SPAWN_TIMEOUT_MS = 20_000;
const STALE_LOCK_MS = 25_000;
const AUTH_TIMEOUT_MS = 5_000;
const MAX_DAEMON_LOG_BYTES = 1024 * 1024;
const nodeVersionCache = new Map();

/** Matches `harness/pi-runtime/package.json` engines.node (`^24.15.0 || >=26.0.0`). */
export function isSupportedPiNodeVersion(versionText) {
  const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(String(versionText ?? ""));
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return (major === 24 && minor >= 15) || major >= 26;
}

export function readNodeBinaryVersion(candidate) {
  if (nodeVersionCache.has(candidate)) return nodeVersionCache.get(candidate);
  let version = null;
  try {
    const out = execFileSync(candidate, ["-v"], {
      encoding: "utf8",
      timeout: 2_000,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
    if (out) version = out;
  } catch { /* unreadable/unusable binary */ }
  nodeVersionCache.set(candidate, version);
  return version;
}

export function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export function computeAgyDaemonCodeStamp({ runtimeRoot = "", files = STAMP_FILES } = {}) {
  const runtimeFiles = runtimeRoot ? ["model-guide-runtime.mjs", "agent-allocation.mjs"].map(file =>
    path.join(runtimeRoot, "rubato-features", "session-link", file)) : [];
  const parts = [...files, ...runtimeFiles].map((file) => {
    try {
      const info = statSync(file);
      return `${file}:${info.mtimeMs}:${info.size}`;
    } catch {
      return `${file}:missing`;
    }
  });
  if (runtimeRoot) parts.push(`runtime:${runtimeRoot}`);
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

export function daemonDescriptorPath(daemonDir, { agentDir, runtimeRoot, codeStamp }) {
  const bucket = createHash("sha256")
    .update(`${agentDir}\0${runtimeRoot}\0${codeStamp}`)
    .digest("hex")
    .slice(0, 12);
  return path.join(daemonDir, `agy-mcp-daemon-${bucket}.json`);
}

/**
 * Prefer a plain Node binary that satisfies Pi's runtime requirement (`^24.15.0 || >=26.0.0`)
 * over Electron so the shared daemon avoids Electron startup overhead, while skipping older
 * PATH nodes (e.g. v22) that would crash on startup.
 */
export function resolveDaemonNode(
  env = process.env,
  platform = process.platform,
  { readVersion = readNodeBinaryVersion, execPath = process.execPath, isElectron = Boolean(process.versions.electron) } = {},
) {
  const bundledNode = env.RUBATO_ENGINE_NODE?.trim();
  if (bundledNode) {
    try {
      accessSync(bundledNode, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
      if (isSupportedPiNodeVersion(readVersion(bundledNode))) return bundledNode;
    } catch { /* fall through to process.execPath / PATH */ }
  }
  if (!isElectron && isSupportedPiNodeVersion(process.version)) return execPath;
  const pathValue = env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path;
  if (pathValue) {
    const binary = platform === "win32" ? "node.exe" : "node";
    const delimiter = platform === "win32" ? ";" : ":";
    for (const dir of pathValue.split(delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, binary);
      try {
        accessSync(candidate, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
        if (isSupportedPiNodeVersion(readVersion(candidate))) return candidate;
      } catch { /* try next PATH entry */ }
    }
  }
  return execPath;
}

function openDaemonStderrLog(daemonDir) {
  const logPath = path.join(daemonDir, "agy-mcp-daemon.log");
  try {
    let flags = "a";
    try {
      if (statSync(logPath).size > MAX_DAEMON_LOG_BYTES) flags = "w";
    } catch { /* new file */ }
    return { fd: openSync(logPath, flags, 0o600), logPath };
  } catch {
    return { fd: null, logPath };
  }
}

/**
 * Strip thread-, member-, companion-, and child-wake-scoped variables before spawning the shared
 * daemon so `process.env` inside the daemon is completely neutral across concurrent sessions.
 */
export function sanitizeDaemonEnv(env = process.env) {
  const clean = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (DAEMON_STRIPPED_KEY_SET.has(key)) continue;
    clean[key] = value;
  }
  clean.RUBATO_EXTERNAL_WAKE = "1";
  clean.PI_OFFLINE = "1";
  if (process.versions.electron) clean.ELECTRON_RUN_AS_NODE = "1";
  return clean;
}

/** Copy string env entries into a plain JSON-serializable object for per-session RPC open. */
export function extractSessionEnv(env = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

export async function resolveDaemonTarget(env = process.env) {
  const home = env.HOME || homedir();
  const agentDir = await realpath(env.RUBATO_PI_CODING_AGENT_DIR || path.join(home, ".rubato-pi", "agent"));
  const connectionPath = path.join(agentDir, "server", "connection.json");
  let runtimeRoot = null;
  let connectionError = null;
  try {
    const raw = await readFile(connectionPath, "utf8");
    const descriptor = JSON.parse(raw);
    if (!descriptor || typeof descriptor.runtimeRoot !== "string" || !descriptor.runtimeRoot.trim()) {
      throw new Error("The Rubato engine does not advertise its installed runtime");
    }
    runtimeRoot = await realpath(descriptor.runtimeRoot);
  } catch (error) {
    connectionError = error;
    const fallbackRoot = env.RUBATO_PI_ENGINE_DIR?.trim() || env.RUBATO_STOCK_ENGINE_DIR?.trim();
    if (fallbackRoot) {
      try {
        runtimeRoot = await realpath(fallbackRoot);
      } catch { /* keep connectionError */ }
    }
  }
  if (!runtimeRoot) {
    throw connectionError ?? new Error("The Rubato engine does not advertise its installed runtime");
  }
  const daemonDir = typeof env.RUBATO_AGY_DAEMON_DIR === "string" && env.RUBATO_AGY_DAEMON_DIR.trim()
    ? path.resolve(env.RUBATO_AGY_DAEMON_DIR.trim())
    : path.join(agentDir, "server");
  const codeStamp = computeAgyDaemonCodeStamp({ runtimeRoot });
  const descriptorPath = daemonDescriptorPath(daemonDir, { agentDir, runtimeRoot, codeStamp });
  return { agentDir, runtimeRoot, daemonDir, codeStamp, descriptorPath };
}

async function readValidDescriptor(descriptorPath, expectedStamp) {
  try {
    const parsed = JSON.parse(await readFile(descriptorPath, "utf8"));
    if (
      !parsed
      || parsed.version !== 1
      || !Number.isInteger(parsed.pid)
      || !pidIsAlive(parsed.pid)
      || !Number.isInteger(parsed.port)
      || parsed.port <= 0
      || parsed.port > 65535
      || typeof parsed.token !== "string"
      || !parsed.token
      || (expectedStamp && parsed.codeStamp !== expectedStamp)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function acquireSpawnLock(lockPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
      } finally {
        await handle.close();
      }
      return async () => {
        await unlink(lockPath).catch(() => {});
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const raw = await readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw);
        const dead = Number.isInteger(parsed?.pid) && !pidIsAlive(parsed.pid);
        const expired = Number.isFinite(parsed?.createdAt) && Date.now() - parsed.createdAt > STALE_LOCK_MS;
        if (dead || expired) {
          await unlink(lockPath).catch(() => {});
          continue;
        }
      } catch {
        // Lock file may have been removed or is mid-write; let caller retry.
      }
      return null;
    }
  }
  return null;
}

function connectDaemonSocket({ port, token, codeStamp, onMessage, onClose }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    socket.setNoDelay(true);
    let settled = false;
    let authed = false;
    let buffer = "";
    const authTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error("AGY MCP daemon auth timed out"));
    }, AUTH_TIMEOUT_MS);
    authTimer.unref?.();

    const failConnect = (error) => {
      clearTimeout(authTimer);
      if (!settled) {
        settled = true;
        reject(error);
      } else {
        onClose?.(error);
      }
    };

    const send = (frame) => {
      if (socket.destroyed || !socket.writable) {
        throw new Error("AGY MCP daemon connection is closed");
      }
      socket.write(`${JSON.stringify(frame)}\n`);
    };

    socket.on("error", failConnect);
    socket.on("close", () => {
      clearTimeout(authTimer);
      if (!settled) {
        settled = true;
        reject(new Error("AGY MCP daemon closed during handshake"));
      } else {
        onClose?.(new Error("AGY MCP daemon disconnected"));
      }
    });

    socket.on("connect", () => {
      try {
        send({ type: "auth", token, codeStamp });
      } catch (error) {
        failConnect(error);
      }
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          continue;
        }
        if (!authed) {
          clearTimeout(authTimer);
          if (frame?.type === "auth.ok") {
            authed = true;
            settled = true;
            resolve({
              pid: frame.pid,
              send,
              destroy() {
                socket.destroy();
              },
              get alive() {
                return !socket.destroyed;
              },
            });
          } else {
            settled = true;
            socket.destroy();
            reject(new Error(frame?.message || `AGY MCP daemon auth failed (${frame?.code ?? "unknown"})`));
          }
          continue;
        }
        onMessage?.(frame);
      }
    });
  });
}

/**
 * Connect to (or auto-spawn) the shared `rubato-tools` daemon and expose a session-scoped
 * `{ list, call, close }` interface with automatic reconnect if the daemon dies.
 */
export function createAgyDaemonClient({
  cwd = process.cwd(),
  env = process.env,
  elicit,
  hasClientElicit = typeof elicit === "function",
  daemonEntry = DAEMON_ENTRY_FILE,
  spawnTimeoutMs = DEFAULT_SPAWN_TIMEOUT_MS,
  resolveTarget = resolveDaemonTarget,
} = {}) {
  const sessionEnv = extractSessionEnv(env);
  let closed = false;
  let activeConn = null;
  let connectingPromise = null;
  let nextReqId = 1;
  let lastDaemonPid = null;

  const openConnection = async () => {
    if (closed) throw new Error("AGY MCP client is closed");
    if (activeConn && activeConn.alive) return activeConn;
    if (connectingPromise) return await connectingPromise;

    connectingPromise = (async () => {
      const target = await resolveTarget(env);
      const pendingReqs = new Map();
      const activeElicits = new Map();
      let raw = null;

      const handleDisconnect = (error) => {
        if (activeConn && activeConn.pendingReqs === pendingReqs) {
          activeConn = null;
        }
        for (const [, controller] of activeElicits) controller.abort();
        activeElicits.clear();
        for (const [, waiter] of pendingReqs) {
          waiter.reject(error || new Error("AGY MCP daemon disconnected"));
        }
        pendingReqs.clear();
      };

      const handleMessage = (frame) => {
        const sendOnRaw = (payload) => {
          try { raw?.send(payload); } catch {}
        };
        if (!frame || typeof frame !== "object") return;
        if (frame.type === "response" || frame.type === "error") {
          const waiter = pendingReqs.get(frame.id);
          if (!waiter) return;
          pendingReqs.delete(frame.id);
          if (frame.type === "error") {
            waiter.reject(new Error(frame.message || "AGY MCP daemon error"));
          } else {
            waiter.resolve(frame.result);
          }
          return;
        }
        if (frame.type === "elicit.request" && typeof frame.elicitId === "string") {
          const elicitId = frame.elicitId;
          const sendResp = (value) => {
            sendOnRaw({ type: "elicit.response", elicitId, value });
          };
          if (typeof elicit !== "function") {
            sendResp(undefined);
            return;
          }
          const controller = new AbortController();
          activeElicits.set(elicitId, controller);
          Promise.resolve()
            .then(() => elicit(frame.message, frame.requestedSchema, controller.signal))
            .then(
              (value) => {
                activeElicits.delete(elicitId);
                if (!controller.signal.aborted) sendResp(value);
              },
              () => {
                activeElicits.delete(elicitId);
                if (!controller.signal.aborted) sendResp(undefined);
              },
            );
          return;
        }
        if (frame.type === "elicit.cancel" && typeof frame.elicitId === "string") {
          const controller = activeElicits.get(frame.elicitId);
          if (controller) {
            activeElicits.delete(frame.elicitId);
            controller.abort();
          }
        }
      };

      const tryConnect = async () => {
        const desc = await readValidDescriptor(target.descriptorPath, target.codeStamp);
        if (!desc) return null;
        try {
          return await connectDaemonSocket({
            port: desc.port,
            token: desc.token,
            codeStamp: target.codeStamp,
            onMessage: handleMessage,
            onClose: handleDisconnect,
          });
        } catch {
          return null;
        }
      };

      raw = await tryConnect();
      if (!raw) {
        await mkdir(target.daemonDir, { recursive: true, mode: 0o700 });
        if (target.agentDir) {
          await mkdir(target.agentDir, { recursive: true, mode: 0o700 });
        }
        const lockPath = `${target.descriptorPath}.lock`;
        const deadline = Date.now() + spawnTimeoutMs;
        let spawnFailure = null;
        while (!raw && !closed && !spawnFailure && Date.now() < deadline) {
          const releaseLock = await acquireSpawnLock(lockPath, Math.max(200, deadline - Date.now()));
          if (releaseLock) {
            try {
              raw = await tryConnect();
              if (!raw) {
                const nodeBin = resolveDaemonNode(env);
                const daemonEnv = sanitizeDaemonEnv(env);
                daemonEnv.RUBATO_PI_CODING_AGENT_DIR = target.agentDir;
                daemonEnv.PI_CODING_AGENT_DIR = target.agentDir;
                daemonEnv.RUBATO_AGY_DAEMON_DIR = target.daemonDir;
                const { fd: logFd, logPath } = openDaemonStderrLog(target.daemonDir);
                let child;
                try {
                  child = spawn(
                    nodeBin,
                    [
                      daemonEntry,
                      "--agent-dir", target.agentDir,
                      "--runtime-root", target.runtimeRoot,
                      "--daemon-dir", target.daemonDir,
                      "--descriptor", target.descriptorPath,
                      "--code-stamp", target.codeStamp,
                    ],
                    {
                      cwd: target.agentDir || target.daemonDir,
                      detached: true,
                      stdio: ["ignore", "ignore", logFd ?? "ignore"],
                      env: daemonEnv,
                      windowsHide: true,
                    },
                  );
                } finally {
                  if (logFd !== null) {
                    try { closeSync(logFd); } catch {}
                  }
                }
                child.once("error", (err) => {
                  spawnFailure ??= new Error(`Shared rubato-tools daemon failed to spawn (${err?.message ?? err}); see ${logPath}`);
                });
                child.once("exit", (code, signal) => {
                  spawnFailure ??= new Error(`Shared rubato-tools daemon exited early (code=${code ?? "null"}, signal=${signal ?? "null"}); see ${logPath}`);
                });
                child.unref();
                while (!raw && !closed && !spawnFailure && Date.now() < deadline) {
                  await sleep(30);
                  raw = await tryConnect();
                }
                if (!raw && spawnFailure) {
                  raw = await tryConnect();
                }
              }
            } finally {
              await releaseLock();
            }
          } else {
            await sleep(40);
            raw = await tryConnect();
          }
        }
        if (!raw && spawnFailure) {
          throw spawnFailure;
        }
      }

      if (!raw) {
        throw new Error("Could not connect to or start the shared rubato-tools daemon");
      }

      const rpc = (frame, { signal } = {}) => new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason ?? new Error("Aborted"));
          return;
        }
        const id = nextReqId++;
        const onAbort = () => {
          if (!pendingReqs.delete(id)) return;
          try { raw.send({ type: "tools.cancel", id }); } catch {}
          reject(signal.reason ?? new Error("Aborted"));
        };
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        pendingReqs.set(id, {
          resolve(value) {
            if (signal) signal.removeEventListener("abort", onAbort);
            resolve(value);
          },
          reject(err) {
            if (signal) signal.removeEventListener("abort", onAbort);
            reject(err);
          },
        });
        try {
          raw.send({ ...frame, id });
        } catch (error) {
          pendingReqs.delete(id);
          if (signal) signal.removeEventListener("abort", onAbort);
          reject(error);
        }
      });

      const conn = {
        raw,
        pendingReqs,
        rpc,
        get alive() {
          return raw.alive;
        },
      };
      // close() ran while this attempt was still finding the daemon: it saw no connection to
      // close, so this one must not outlive it.
      if (closed) {
        raw.destroy();
        throw new Error("AGY MCP client is closed");
      }
      activeConn = conn;
      lastDaemonPid = raw.pid ?? null;

      try {
        await rpc({
          type: "session.open",
          cwd,
          env: sessionEnv,
          hasClientElicit: Boolean(hasClientElicit),
        });
      } catch (error) {
        activeConn = null;
        raw.destroy();
        throw error;
      }

      return conn;
    })().finally(() => {
      connectingPromise = null;
    });

    return await connectingPromise;
  };

  return {
    get daemonPid() {
      return lastDaemonPid;
    },
    isConnected() {
      return Boolean(activeConn?.alive);
    },
    async connect() {
      await openConnection();
    },
    async list() {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const conn = await openConnection();
        try {
          const res = await conn.rpc({ type: "tools.list" });
          return Array.isArray(res?.tools) ? res.tools : [];
        } catch (error) {
          if (closed || attempt > 0 || conn.alive) throw error;
          // Daemon died mid-list: reconnect once automatically.
        }
      }
      return [];
    },
    async call(name, args, options = {}) {
      const conn = await openConnection();
      return await conn.rpc(
        { type: "tools.call", name, args },
        { signal: options?.signal },
      );
    },
    async close() {
      if (closed) return;
      closed = true;
      const conn = activeConn;
      activeConn = null;
      if (!conn) return;
      try {
        if (conn.alive) {
          await Promise.race([
            conn.rpc({ type: "session.close" }).catch(() => {}),
            sleep(1_000),
          ]);
        }
      } finally {
        conn.raw.destroy();
      }
    },
  };
}
