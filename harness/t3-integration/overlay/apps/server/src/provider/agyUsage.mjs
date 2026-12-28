// Antigravity quota, read with agy's own `agy usage --json`.
//
// The terms (Dec 1, 2026) let other programs run the official CLI, and `agy usage --json`
// exists for scripts. Rubato never reads agy's login itself: agy reads, renews and stores it.
//
// `agy usage` has no --gemini-dir/--app-data-dir. It reads the sign-in from
// ~/.gemini/antigravity-cli, while a T3 profile keeps it in <profile>/antigravity-acp. As
// upstream T3 does (#47750), each profile gets a small home, the sign-in file is copied into
// its .gemini/antigravity-cli before every read, and agy runs with HOME pointing there. The
// copy keeps a renewal by `agy usage` away from the file the sessions use.
//
// One account is read at most once per AGY_USAGE_MAX_AGE_MS, however many instances (aliases
// on one login, a second server process, `rubato auth usage`) ask: the answer is kept in a
// file next to that home and shared.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const AGY_USAGE_MAX_AGE_MS = 5 * 60_000;
// A failed read (signed out, offline) is retried sooner, still without a burst.
export const AGY_USAGE_FAILURE_MAX_AGE_MS = 60_000;
const RUN_TIMEOUT_MS = 30_000;
const WINDOW_MINS = { "5h": 5 * 60, weekly: 7 * 24 * 60 };
// Upstream T3's name, so a later pin bump keeps the same folder.
const USAGE_HOME = "usage-home";
const TOKEN_FILE = "antigravity-oauth-token";
const TOKEN_FILES = [
  "antigravity-oauth-token-unified",
  "antigravity-oauth-token-unified-session",
  TOKEN_FILE,
];
const PRIMARY_TOKEN_FILES = new Set(["antigravity-oauth-token-unified", TOKEN_FILE]);
const SIGN_IN_MESSAGE = "Sign in with Google to see Antigravity limits.";

/** Where a profile's usage home lives, and where its last answer is kept. */
export function agyUsagePaths({ profileDirectory, home = homedir() } = {}) {
  if (!profileDirectory) return { home: undefined, cache: join(home, ".rubato", "agy-usage.json") };
  const usageHome = join(profileDirectory, USAGE_HOME);
  const sourceDir = join(profileDirectory, "antigravity-acp");
  const usageDir = join(usageHome, ".gemini", "antigravity-cli");
  return {
    home: usageHome,
    token: join(sourceDir, TOKEN_FILE),
    usageToken: join(usageDir, TOKEN_FILE),
    tokenPairs: TOKEN_FILES.map((name) => ({
      name,
      source: join(sourceDir, name),
      target: join(usageDir, name),
    })),
    cache: join(usageHome, "rubato-usage.json"),
  };
}

/** One key per sign-in: instances sharing a login share its profile directory. */
export function agyUsageAccountKey(profileDirectory) {
  return createHash("sha256").update(`agy-usage\0${profileDirectory ?? "local-login"}`).digest("hex");
}

function familyOf(bucketId, groupName) {
  // Argon and Carbon are metered apart from the shared Gemini pair.
  if (/^gemini-(argon|carbon)-/.test(bucketId)) return groupName || bucketId;
  if (bucketId.startsWith("gemini-")) return "Gemini";
  if (bucketId.startsWith("3p-")) return "Claude & GPT (shared)";
  return groupName || bucketId;
}

function resetIso(value) {
  const at = Date.parse(value ?? "");
  // Buckets nobody used report the epoch.
  return Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : undefined;
}

/** `agy usage --json` stdout → usage windows. Throws when it is not a usage answer. */
export function agyUsageWindows(stdout) {
  const body = JSON.parse(stdout);
  const groups = body?.command?.data?.groups;
  if (body?.status !== "SUCCESS" || !Array.isArray(groups)) {
    throw new Error(typeof body?.response === "string" && body.response.trim() ? body.response.trim() : "agy usage gave no quota.");
  }
  const windows = new Map();
  for (const group of groups) {
    const groupName = typeof group?.name === "string" ? group.name.trim() : "";
    for (const bucket of group?.buckets ?? []) {
      const remaining = Number(bucket?.remaining_fraction);
      if (typeof bucket?.id !== "string" || !bucket.id || bucket.remaining_fraction == null || !Number.isFinite(remaining)) continue;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      // A full bucket with no description has not started: its reset only rolls forward.
      const untouched = remaining >= 1 && !bucket.description;
      const resetsAt = untouched ? undefined : resetIso(bucket.reset_time);
      const windowDurationMins = WINDOW_MINS[bucket.window];
      windows.set(bucket.id, {
        id: bucket.id,
        label: `${familyOf(bucket.id, groupName)} · ${weekly ? "Weekly" : session ? "5-hour" : (typeof bucket.name === "string" && bucket.name.trim()) || "Quota"}`,
        kind: weekly ? "weekly" : session ? "session" : "other",
        usedPercent: (1 - Math.max(0, Math.min(1, remaining))) * 100,
        ...(resetsAt ? { resetsAt } : {}),
        ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
      });
    }
  }
  return [...windows.values()];
}

/** Copies the profile's current sign-in into its usage home; false when it has none. */
async function copySignIn(paths) {
  await mkdir(dirname(paths.usageToken), { recursive: true, mode: 0o700 });
  let copiedPrimary = false;
  for (const pair of paths.tokenPairs ?? [{ name: TOKEN_FILE, source: paths.token, target: paths.usageToken }]) {
    try {
      await copyFile(pair.source, pair.target);
      await chmod(pair.target, 0o600).catch(() => undefined);
      if (PRIMARY_TOKEN_FILES.has(pair.name)) copiedPrimary = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      // Signed out or migrated token filename: never leave a stale copy behind.
      await rm(pair.target, { force: true });
    }
  }
  return copiedPrimary;
}

function usageEnvironment(env, usageHome) {
  const next = { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "1" };
  if (!usageHome) return next;
  delete next.GEMINI_HOME;
  return {
    ...next,
    HOME: usageHome,
    USERPROFILE: usageHome,
    // Keep agy on the copied file, not the keyring entry every profile shares. agy 1.5.16+
    // needs the CLI switch; upstream sets the other two.
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    SSH_CONNECTION: env.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
  };
}

function runAgy(executable, args, env) {
  return new Promise((resolve) => {
    execFile(executable, args, { env, timeout: RUN_TIMEOUT_MS, maxBuffer: 1 << 20, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: String(stdout), stderr: String(stderr), error });
    });
  });
}

function failureMessage({ stdout, stderr, error }) {
  const line = `${stderr}\n${stdout}`.split("\n").map((text) => text.trim()).find(Boolean);
  if (/please sign in/i.test(line ?? "")) return SIGN_IN_MESSAGE;
  if (line) return line.replace(/^Error:\s*/, "");
  return error?.code === "ENOENT" ? "agy is not installed." : "agy usage failed.";
}

async function readCache(file) {
  try {
    const cached = JSON.parse(await readFile(file, "utf8"));
    return cached && typeof cached.checkedAt === "string" && Array.isArray(cached.windows) ? cached : undefined;
  } catch {
    return undefined;
  }
}

async function writeCache(file, value) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value));
  await rename(temporary, file);
}

const fresh = (cached, now) => {
  const age = now - Date.parse(cached.checkedAt);
  return age >= 0 && age < (cached.unavailable ? AGY_USAGE_FAILURE_MAX_AGE_MS : AGY_USAGE_MAX_AGE_MS);
};

const inFlight = new Map();

/**
 * The account's quota as `{ checkedAt, windows }`, or `{ checkedAt, windows: [], unavailable }`.
 * Without `profileDirectory` it reads the login agy already holds for this user.
 *
 * @param {object} input
 * @param {string} [input.executable]  agy's path, or "agy" on PATH
 * @param {string} [input.profileDirectory]  a T3 Antigravity profile (its sign-in lives in antigravity-acp)
 * @param {NodeJS.ProcessEnv} [input.env]
 * @param {() => number} [input.now]
 * @param {string} [input.home]  the user's home, for the cache of the unprofiled login
 * @param {typeof runAgy} [input.run]
 */
export function readAgyUsage({
  executable = "agy",
  profileDirectory,
  env = process.env,
  now = Date.now,
  home = homedir(),
  run = runAgy,
} = {}) {
  const paths = agyUsagePaths({ profileDirectory, home });
  const pending = inFlight.get(paths.cache);
  if (pending) return pending;
  const read = (async () => {
    const cached = await readCache(paths.cache);
    if (cached && fresh(cached, now())) return cached;
    const checkedAt = new Date(now()).toISOString();
    let answer;
    try {
      if (paths.home && !(await copySignIn(paths))) throw new Error(SIGN_IN_MESSAGE);
      const result = await run(executable, ["usage", "--json"], usageEnvironment(env, paths.home));
      if (result.code !== 0) throw new Error(failureMessage(result));
      answer = { checkedAt, windows: agyUsageWindows(result.stdout) };
    } catch (error) {
      const message = error instanceof SyntaxError ? "agy usage gave no quota." : error.message;
      // Signed out is not a failed read; upstream T3 reports it the same way.
      answer = { checkedAt, windows: [], unavailable: { reason: message === SIGN_IN_MESSAGE ? "unsupported" : "probeFailed", message } };
    }
    await writeCache(paths.cache, answer).catch(() => undefined);
    return answer;
  })().finally(() => inFlight.delete(paths.cache));
  inFlight.set(paths.cache, read);
  return read;
}

/** After a sign-in or sign-out the kept answer and copy belong to the previous account. */
export async function forgetAgyUsage({ profileDirectory, home = homedir() } = {}) {
  const paths = agyUsagePaths({ profileDirectory, home });
  const targets = [
    paths.cache,
    paths.usageToken,
    ...(paths.tokenPairs?.map((pair) => pair.target) ?? []),
  ].filter(Boolean);
  await Promise.all([...new Set(targets)].map((file) => rm(file, { force: true })));
}
