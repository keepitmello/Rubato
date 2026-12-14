import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Anthropic enforces a minimum Claude Code version per model generation.
 *
 *   Fable 5.1 -> 2.1.251, Opus 5.5 -> 2.1.280, Fable 5.2 -> 2.1.290
 *
 * When a user's machine has a newer official Claude Code CLI installed, Rubato
 * sends that live local version instead of a stale hardcoded literal. This floor
 * only kicks in if the local CLI is absent or older than what current models accept.
 */
export const CLAUDE_CODE_MIN_VERSION = "2.1.290";
export const CLAUDE_CODE_LATEST_URL = "https://downloads.claude.ai/claude-code-releases/latest";

const DETECT_TIMEOUT_MS = 1_500;
const VERSION_CACHE_TTL_MS = 30 * 60_000;
const AUTO_UPDATE_INTERVAL_MS = 6 * 60 * 60_000;
const LATEST_FETCH_TIMEOUT_MS = 4_000;
const UPDATE_TIMEOUT_MS = 120_000;

let cachedVersion = null;
let cachedAt = 0;
let lastAutoUpdateCheckAt = 0;
let autoUpdateInFlight = null;

/** Parse a `X.Y.Z` semver token from `claude --version` or release channel output. */
export function parseClaudeCodeVersion(raw) {
  if (typeof raw !== "string") return null;
  const match = /\b(\d+\.\d+\.\d+)\b/.exec(raw.trim());
  return match ? match[1] : null;
}

/** Compare two `X.Y.Z` semver strings numerically. */
export function compareSemver(a, b) {
  const pa = parseClaudeCodeVersion(a)?.split(".").map(Number);
  const pb = parseClaudeCodeVersion(b)?.split(".").map(Number);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function candidateClaudeCommands({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const home = env.HOME || env.USERPROFILE || homedir();
  const list = [platform === "win32" ? "claude.exe" : "claude"];
  const extra = platform === "win32"
    ? [
        join(home, ".local", "bin", "claude.exe"),
        ...(env.APPDATA ? [join(env.APPDATA, "npm", "claude.cmd")] : []),
      ]
    : [
        join(home, ".local", "bin", "claude"),
        "/opt/homebrew/bin/claude",
        "/usr/local/bin/claude",
      ];
  for (const path of extra) {
    if (exists(path) && !list.includes(path)) list.push(path);
  }
  return list;
}

/**
 * Locate the installed official Claude Code binary and read its version.
 * Returns `{ command, version }` or `null` when unavailable.
 */
export function detectInstalledClaudeCode({
  exec = execFileSync,
  env = process.env,
  platform = process.platform,
  exists = existsSync,
  timeoutMs = DETECT_TIMEOUT_MS,
} = {}) {
  for (const command of candidateClaudeCommands({ env, platform, exists })) {
    try {
      const output = exec(command, ["--version"], {
        encoding: "utf8",
        timeout: timeoutMs,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
        env,
      });
      const version = parseClaudeCodeVersion(output);
      if (version) return { command, version };
    } catch {
      // Try next candidate path.
    }
  }
  return null;
}

export function detectInstalledClaudeCodeVersion(options = {}) {
  return detectInstalledClaudeCode(options)?.version ?? null;
}

export function resetClaudeCodeVersionCache() {
  cachedVersion = null;
  cachedAt = 0;
  lastAutoUpdateCheckAt = 0;
  autoUpdateInFlight = null;
}

/**
 * Resolve the Claude Code version to send on OAuth wire requests.
 * Prefers the user's installed Claude Code CLI version whenever it meets the model floor.
 */
export function resolveClaudeCodeVersion({
  refresh = false,
  now = Date.now,
  ttlMs = VERSION_CACHE_TTL_MS,
  minVersion = CLAUDE_CODE_MIN_VERSION,
  detect = detectInstalledClaudeCodeVersion,
} = {}) {
  const usingDefaultResolver = detect === detectInstalledClaudeCodeVersion && minVersion === CLAUDE_CODE_MIN_VERSION;
  const currentNow = now();
  if (usingDefaultResolver && !refresh && cachedVersion && currentNow - cachedAt < ttlMs) {
    return cachedVersion;
  }
  const installed = detect();
  const resolved = installed && compareSemver(installed, minVersion) >= 0 ? installed : minVersion;
  if (usingDefaultResolver) {
    cachedVersion = resolved;
    cachedAt = currentNow;
  }
  return resolved;
}

export function claudeCodeBillingHeader(version = resolveClaudeCodeVersion()) {
  return `x-anthropic-billing-header: cc_version=${version}; cc_entrypoint=cli;`;
}

function defaultRunUpdate(command, timeoutMs = UPDATE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = spawn(command, ["update"], {
        stdio: "ignore",
        windowsHide: true,
      });
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        finish({ ok: false, error: "timeout" });
      }, timeoutMs);
      timer.unref?.();
      child.once("error", (error) => {
        clearTimeout(timer);
        finish({ ok: false, error: error instanceof Error ? error.message : String(error) });
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        finish(code === 0 ? { ok: true } : { ok: false, error: `exit ${code}` });
      });
    } catch (error) {
      finish({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

/**
 * Check Anthropic's official Claude Code release channel and update the local CLI
 * when installed < latest, then refresh the cached wire version.
 */
export async function checkAndUpdateClaudeCode({
  fetchImpl = globalThis.fetch,
  detect = detectInstalledClaudeCode,
  runUpdate = defaultRunUpdate,
  latestUrl = CLAUDE_CODE_LATEST_URL,
  latestTimeoutMs = LATEST_FETCH_TIMEOUT_MS,
  updateTimeoutMs = UPDATE_TIMEOUT_MS,
  onWarn = (message) => console.error(message),
} = {}) {
  const local = detect();
  if (!local) return { status: "not_installed" };
  let latest = null;
  try {
    const response = await fetchImpl(latestUrl, {
      signal: AbortSignal.timeout(latestTimeoutMs),
    });
    if (response.ok) latest = parseClaudeCodeVersion(await response.text());
  } catch {
    return { status: "check_failed", installed: local.version };
  }
  if (!latest) return { status: "check_failed", installed: local.version };
  if (compareSemver(local.version, latest) >= 0) {
    return { status: "up_to_date", installed: local.version, latest };
  }
  const updated = await runUpdate(local.command, updateTimeoutMs);
  if (updated?.ok) {
    cachedVersion = null;
    cachedAt = 0;
    const after = detect()?.version ?? latest;
    if (compareSemver(after, CLAUDE_CODE_MIN_VERSION) >= 0) {
      cachedVersion = after;
      cachedAt = Date.now();
    }
    return { status: "updated", previous: local.version, current: after, latest };
  }
  onWarn?.(`[rubato] Claude Code CLI ${local.version} is behind latest ${latest} (auto-update failed: ${updated?.error ?? "unknown"}). Run '${local.command} update'.`);
  return { status: "update_failed", installed: local.version, latest, error: updated?.error };
}

/**
 * Trigger a throttled, non-blocking background update check for the local Claude Code CLI.
 * Never throws or delays requests. Disabled in test runs or when RUBATO_CLAUDE_AUTO_UPDATE=0.
 */
export function scheduleClaudeCodeAutoUpdate({
  force = false,
  now = Date.now,
  intervalMs = AUTO_UPDATE_INTERVAL_MS,
  env = process.env,
  ...checkOptions
} = {}) {
  if (!force && (env.RUBATO_CLAUDE_AUTO_UPDATE === "0" || env.NODE_TEST_CONTEXT)) {
    return null;
  }
  const currentNow = now();
  if (autoUpdateInFlight) return autoUpdateInFlight;
  if (!force && lastAutoUpdateCheckAt > 0 && currentNow - lastAutoUpdateCheckAt < intervalMs) {
    return null;
  }
  lastAutoUpdateCheckAt = currentNow;
  autoUpdateInFlight = checkAndUpdateClaudeCode(checkOptions)
    .catch(() => ({ status: "check_failed" }))
    .finally(() => {
      autoUpdateInFlight = null;
    });
  return autoUpdateInFlight;
}
