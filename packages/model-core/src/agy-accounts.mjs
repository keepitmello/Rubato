import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, readFileSync } from "node:fs";
import path from "node:path";

const CONFIG_MESSAGES = Object.freeze({
  "authentication-required": "Antigravity could not use the child account's sign-in. Check the Antigravity login on the machine running this session.",
  "no-eligible-account": "No eligible Antigravity ACP account is configured. Enable an official rubato-lead account with an absolute binary path and personal OAuth in T3 settings; refusing to use ambient CLI login.",
  "invalid-settings": "Antigravity account settings are invalid JSON. Repair T3 settings.json before starting a child.",
});

/** Only authored configuration diagnostics may cross the public runner boundary. */
export class AgyAccountConfigurationError extends Error {
  #code;
  constructor(code) {
    super(CONFIG_MESSAGES[code]);
    this.name = "AgyAccountConfigurationError";
    this.#code = code;
  }
  static publicMessage(error) {
    return error instanceof AgyAccountConfigurationError ? CONFIG_MESSAGES[error.#code] : undefined;
  }
}

export function parseAgySettings(raw) {
  try {
    const settings = JSON.parse(raw);
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error();
    return settings;
  } catch {
    throw new AgyAccountConfigurationError("invalid-settings");
  }
}

function flagsOf(instance) {
  return new Map(instance?.environment?.map(({ name, value }) => [name, value]));
}

function isAbsoluteBinaryPath(value) {
  return path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value);
}

function lstatNoSymlink(targetPath, expectedType) {
  try {
    const info = lstatSync(targetPath);
    if (info.isSymbolicLink()) return null;
    if (expectedType === "dir" && !info.isDirectory()) return null;
    if (expectedType === "file" && !info.isFile()) return null;
    return info;
  } catch {
    return null;
  }
}

/**
 * Resolves T3's managed Antigravity CLI executable under `<t3Home>/tools/antigravity-acp/<platform>-<arch>`.
 * Mirrors T3's release-record validation and rejects symlinks/junctions throughout the managed tree.
 */
export function resolveManagedAgyBinary({
  t3Home,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const root = typeof t3Home === "string" ? t3Home.trim() : "";
  if (!root || !isAbsoluteBinaryPath(root)) return null;
  const managedDir = path.join(root, "tools", "antigravity-acp", `${platform}-${arch}`);
  const versionsDir = path.join(managedDir, "versions");
  const activePath = path.join(managedDir, "active.json");
  if (!lstatNoSymlink(managedDir, "dir") || !lstatNoSymlink(versionsDir, "dir") || !lstatNoSymlink(activePath, "file")) {
    return null;
  }
  let active;
  try {
    active = JSON.parse(readFileSync(activePath, "utf8"));
  } catch {
    return null;
  }
  const releaseId = typeof active?.releaseId === "string" ? active.releaseId.trim() : "";
  if (!/^[a-f0-9]{64}$/.test(releaseId)) {
    return null;
  }
  const versionDir = path.join(versionsDir, releaseId);
  const recordPath = path.join(versionDir, "release.json");
  if (!lstatNoSymlink(versionDir, "dir") || !lstatNoSymlink(recordPath, "file")) {
    return null;
  }
  let record;
  try {
    record = JSON.parse(readFileSync(recordPath, "utf8"));
  } catch {
    return null;
  }
  const expectedExeName = platform === "win32" ? "agy.exe" : "antigravity";
  const recordedName = typeof record?.executable?.name === "string" ? record.executable.name.trim() : "";
  const recordedBytes = record?.executable?.bytes;
  if (
    record?.releaseId !== releaseId ||
    recordedName !== expectedExeName ||
    !Number.isSafeInteger(recordedBytes) ||
    recordedBytes <= 0
  ) {
    return null;
  }
  const candidate = path.join(versionDir, expectedExeName);
  const info = lstatNoSymlink(candidate, "file");
  if (!info || info.size !== recordedBytes) return null;
  if (platform !== "win32" && (info.mode & 0o111) === 0) return null;
  return candidate;
}

/**
 * Resolves the executable for an eligible AGY instance: explicit env override, configured
 * absolute `binaryPath`, or T3's managed Antigravity runtime when `binaryPath` is blank.
 */
export function resolveAgyBinaryPath(
  instance,
  { env = process.env, stateDir, t3Home, platform = process.platform, arch = process.arch } = {},
) {
  const override = typeof env?.RUBATO_AGY_BINARY === "string" ? env.RUBATO_AGY_BINARY.trim() : "";
  if (override) {
    return isAbsoluteBinaryPath(override) ? override : null;
  }
  const rawBinary = instance?.config?.binaryPath;
  if (typeof rawBinary !== "string") return null;
  const configured = rawBinary.trim();
  if (configured) {
    return isAbsoluteBinaryPath(configured) ? configured : null;
  }
  const resolvedT3Home =
    (typeof t3Home === "string" && t3Home.trim()) ||
    (typeof env?.RUBATO_GUI_T3_HOME === "string" && env.RUBATO_GUI_T3_HOME.trim()) ||
    (typeof stateDir === "string" && stateDir.trim() ? path.dirname(stateDir.trim()) : "");
  return resolveManagedAgyBinary({ t3Home: resolvedT3Home, platform, arch });
}

export function eligibleAgyInstances(instances) {
  return Object.entries(instances ?? {}).filter(([, instance]) => {
    const flags = flagsOf(instance);
    const rawBinary = instance?.config?.binaryPath;
    const configuredBinary = typeof rawBinary === "string" ? rawBinary.trim() : null;
    // Explicit empty string ("") selects T3's managed Antigravity runtime; missing/relative values are ineligible.
    const validBinary =
      configuredBinary !== null &&
      (configuredBinary === "" || isAbsoluteBinaryPath(configuredBinary));
    return instance?.enabled && instance.driver === "antigravity" &&
      flags.get("RUBATO_LOCAL_AGY_AGENT") === "rubato-lead" &&
      !flags.get("RUBATO_LOCAL_AGY_LOGIN") &&
      validBinary &&
      (!instance.config?.authMethod || instance.config.authMethod === "oauth-personal");
  });
}

export function isIsolatedAgyInstance(instance) {
  return /^(1|true)$/i.test(flagsOf(instance).get("RUBATO_LOCAL_AGY_ISOLATED") ?? "");
}

export function agyBracketTag(instance) {
  return /\[([^\]]+)\]\s*$/.exec(String(instance?.displayName ?? "").trim())?.[1].trim() ?? "";
}

export function agyAccountRawLabel(instanceId, instance, accountNames) {
  const isolated = isIsolatedAgyInstance(instance);
  const key = isolated ? instanceId : "agy-cli";
  const custom = typeof accountNames?.[key] === "string" ? accountNames[key].trim() : "";
  if (custom) return custom;
  const tag = agyBracketTag(instance);
  if (tag) return tag;
  const display = String(instance?.displayName ?? "").trim();
  if (display && !/^(antigravity|루바토\s*리드)$/i.test(display)) return display;
  return isolated ? instanceId : "main";
}

export function isPrimaryAgySlotId(instanceId) {
  return /^agy-rubato-lead-main\d*$/i.test(String(instanceId ?? ""));
}

/**
 * Resolves the primary Antigravity account: an account explicitly labeled `main`/`default`,
 * otherwise the non-isolated CLI login, otherwise an account assigned the primary `main` slot.
 * Isolated sub accounts are never auto-promoted to primary.
 */
export function primaryAgyInstance(settings) {
  const eligible = eligibleAgyInstances(settings?.providerInstances);
  return eligible.find(([id, instance]) => /^(main|default)$/i.test(
    agyAccountRawLabel(id, instance, settings?.rubatoAccountNames),
  ))
    ?? eligible.find(([, instance]) => !isIsolatedAgyInstance(instance))
    ?? eligible.find(([id]) => isPrimaryAgySlotId(id));
}

export function agyInstanceProfile(instanceId, instance, stateDir, home) {
  return isIsolatedAgyInstance(instance)
    ? path.join(stateDir, "providers", "antigravity", createHash("sha256").update(instanceId).digest("hex"))
    : path.join(home, ".gemini");
}

export function primaryAgyProfileArgs(settings, stateDir, home) {
  const selected = primaryAgyInstance(settings);
  if (!selected) throw new AgyAccountConfigurationError("no-eligible-account");
  const [id, instance] = selected;
  return isIsolatedAgyInstance(instance)
    ? ["--gemini-dir", agyInstanceProfile(id, instance, stateDir, home), "--app-data-dir", "antigravity-acp"]
    : [];
}

// Agent and research model pickers repeatedly ask for this during a turn. On
// Windows even misses can block on every PATH directory. Keep one short-lived
// result (including a miss); environment changes take effect immediately.
let lastLookup;
export function findLocalAgySync(env = process.env, platform = process.platform) {
  const windows = platform === "win32";
  const override = env.RUBATO_AGY_BINARY?.trim();
  const search = windows ? Object.keys(env).findLast(key => key.toUpperCase() === "PATH") : "PATH";
  const value = search ? env[search] : undefined;
  const home = env.HOME || (windows ? env.USERPROFILE : undefined);
  const key = JSON.stringify([platform, override, value, home]);
  if (windows && lastLookup?.key === key && Date.now() < lastLookup.until) return lastLookup.binary;
  const isAbsolute = windows ? path.win32.isAbsolute : path.posix.isAbsolute;
  const directories = (value ?? "").split(windows ? ";" : ":").filter(entry => isAbsolute(entry));
  if (home) directories.push(path.join(home, ".local", "bin"));
  const candidates = override ? (isAbsolute(override) ? [override] : [])
    : directories.map(dir => path.join(dir, windows ? "agy.exe" : "agy"));
  let binary;
  for (const candidate of new Set(candidates)) {
    try {
      accessSync(candidate, windows ? constants.F_OK : constants.X_OK);
      binary = candidate;
      break;
    } catch { /* Try the next directory. */ }
  }
  // Pick up a newly installed CLI promptly without rescanning PATH for every model.
  if (windows) lastLookup = { key, binary, until: Date.now() + (binary ? 60_000 : 10_000) };
  return binary;
}
