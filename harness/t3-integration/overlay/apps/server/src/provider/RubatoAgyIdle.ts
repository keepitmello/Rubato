// @effect-diagnostics nodeBuiltinImport:off -- reads local agy-control JSON and probes loopback.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import * as Effect from "effect/Effect";

export const DEFAULT_AGY_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const AGY_IDLE_TIMEOUT_ENV = "RUBATO_AGY_IDLE_TIMEOUT_MS";
const LOOPBACK_URL_RE = /^http:\/\/127\.0\.0\.1:\d+$/;
const DEFAULT_PROBE_TIMEOUT_MS = 2_000;

/**
 * Resolves the idle auto-sleep timeout for ordinary AGY ACP threads.
 * Defaults to 30 minutes after the last turn settles; configurable via
 * `RUBATO_AGY_IDLE_TIMEOUT_MS` (positive milliseconds, e.g. for tests or power users).
 */
export function resolveAgyIdleTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[AGY_IDLE_TIMEOUT_ENV];
  if (typeof raw !== "string" || !raw.trim()) return DEFAULT_AGY_IDLE_TIMEOUT_MS;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_AGY_IDLE_TIMEOUT_MS;
  return Math.max(1, Math.floor(parsed));
}

export function defaultAgyStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.RUBATO_AGY_SPEED_DIR;
  if (typeof override === "string" && override.trim()) return override.trim();
  const home = env.HOME || homedir();
  const t3Home = typeof env.T3CODE_HOME === "string" && env.T3CODE_HOME.trim()
    ? env.T3CODE_HOME.trim()
    : path.join(home, ".rubato", "t3-home");
  return path.join(t3Home, "userdata", "rubato-session-state");
}

function safeControlFilePath(stateDir: string, threadId: string): string | undefined {
  if (!stateDir || typeof threadId !== "string" || !threadId.trim()) return undefined;
  const safe = threadId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(stateDir, `agy-control-${safe}.json`);
}

function defaultPidIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export interface RubatoAgyPendingWorkProbeOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly stateDir?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly pidIsAlive?: (pid: number) => boolean;
}

/**
 * Checks whether an AGY thread's `rubato-tools` MCP session currently has pending
 * background work (subagents, resident teams, background bash/monitor, detached eval,
 * or deep_research) by querying its authenticated loopback control endpoint.
 *
 * Fail-safe: if a live control process exists for the thread and the probe fails or times
 * out transiently, returns `true` so an active background task is never evicted.
 */
export async function hasRubatoAgyPendingWork(
  threadId: string,
  options: RubatoAgyPendingWorkProbeOptions = {},
): Promise<boolean> {
  const env = options.env ?? process.env;
  const stateDir = options.stateDir ?? defaultAgyStateDir(env);
  const file = safeControlFilePath(stateDir, threadId);
  if (!file) return false;
  const checkPid = options.pidIsAlive ?? defaultPidIsAlive;

  let endpoint: { url: string; token: string; pid: number };
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as {
      url?: unknown;
      token?: unknown;
      pid?: unknown;
    };
    const url = typeof parsed?.url === "string" ? parsed.url.trim() : "";
    const token = typeof parsed?.token === "string" ? parsed.token.trim() : "";
    const pid = typeof parsed?.pid === "number" && Number.isInteger(parsed.pid) ? parsed.pid : 0;
    if (!LOOPBACK_URL_RE.test(url) || !token || !checkPid(pid)) return false;
    endpoint = { url, token, pid };
  } catch {
    return false;
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Math.max(50, options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
  try {
    const response = await doFetch(`${endpoint.url}/pending-work`, {
      method: "GET",
      redirect: "error",
      headers: { authorization: endpoint.token },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      // 403/404 on a live shared daemon means this thread's control token was unregistered
      // (closed/stale session), so it must not pin idle sleep.
      if (response.status === 403 || response.status === 404) return false;
      return checkPid(endpoint.pid);
    }
    const body = (await response.json()) as {
      pending?: unknown;
      active?: unknown;
      undelivered?: unknown;
      items?: unknown;
    };
    if (body?.pending === true) return true;
    if (typeof body?.active === "number" && Number.isFinite(body.active) && body.active > 0) return true;
    if (typeof body?.undelivered === "number" && Number.isFinite(body.undelivered) && body.undelivered > 0) {
      return true;
    }
    if (Array.isArray(body?.items) && body.items.length > 0) return true;
    return false;
  } catch {
    return checkPid(endpoint.pid);
  }
}

export function hasRubatoAgyPendingWorkEffect(
  threadId: string,
  options?: RubatoAgyPendingWorkProbeOptions,
): Effect.Effect<boolean> {
  return Effect.promise(() => hasRubatoAgyPendingWork(threadId, options).catch(() => true));
}
