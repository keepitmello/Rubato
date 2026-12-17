// Shared client for calling Rubato's local T3 bridge (`/rubato/device/*` and `/rubato/browser-mirror/*`).
// Reads ~/.rubato/t3-local-bridge.json written by the running Rubato GUI server.
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function defaultBridgePath(env = process.env) {
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
  return env.RUBATO_T3_BRIDGE_PATH || path.join(home, ".rubato", "t3-local-bridge.json");
}

export function readLocalBridge(bridgePath = defaultBridgePath()) {
  try {
    const raw = JSON.parse(readFileSync(bridgePath, "utf8"));
    if (typeof raw?.url === "string" && typeof raw?.token === "string" && raw.url && raw.token) {
      return { url: raw.url.replace(/\/+$/, ""), token: raw.token };
    }
  } catch {
    // Missing or unreadable bridge file.
  }
  return null;
}

export async function callLocalT3Bridge(routePath, body = {}, options = {}) {
  const bridge = readLocalBridge(options.bridgePath);
  if (!bridge) {
    return {
      ok: false,
      error: "Rubato GUI server bridge is not running (~/.rubato/t3-local-bridge.json missing). Open Rubato desktop first.",
    };
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  try {
    const response = await fetchImpl(`${bridge.url}${routePath}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bridge.token}`,
      },
      body: JSON.stringify(body),
      signal: options.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: typeof data?.error === "string" ? data.error : `Bridge returned HTTP ${response.status}`,
        data,
      };
    }
    return { ok: true, status: response.status, data };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function callDeviceBridge(action, input = {}, options = {}) {
  return callLocalT3Bridge(`/rubato/device/${action}`, input, options);
}

export function callPeerBridge(action, input = {}, options = {}) {
  return callLocalT3Bridge(`/rubato/peer/${action}`, input, options);
}

export function callBrowserMirrorBridge(action, input = {}, options = {}) {
  return callLocalT3Bridge(`/rubato/browser-mirror/${action}`, input, options);
}

/** Best-effort fire-and-forget notification so headless/CLI runs never fail or stall. */
export async function notifyBrowserMirror(action, input = {}, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2000);
  timer.unref?.();
  try {
    return await callBrowserMirrorBridge(action, input, {
      ...options,
      signal: options.signal ?? controller.signal,
    });
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}
