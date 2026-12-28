// @effect-diagnostics nodeBuiltinImport:off -- the agy home is prepared with plain file calls before the CLI starts.
// @effect-diagnostics globalDate:off -- local TTL cache for `agy agents` verification runs outside Effect Clock.
import { execFile } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import { access, copyFile, lstat, mkdir, readlink, rm, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { availableParallelism, totalmem } from "node:os";

export const LOCAL_AGY_AGENT = "RUBATO_LOCAL_AGY_AGENT";
export const LOCAL_AGY_ISOLATED = "RUBATO_LOCAL_AGY_ISOLATED";
/** On an isolated instance: the instance whose Google login (profile) it runs on, instead of its own. */
export const LOCAL_AGY_LOGIN = "RUBATO_LOCAL_AGY_LOGIN";
export const LOCAL_AGY_APPROVAL_BRIDGE = "RUBATO_LOCAL_AGY_APPROVAL_BRIDGE";

/** A provider instance's environment: a value is a string or a reference to a stored secret. */
type InstanceEnvironment = ReadonlyArray<{ readonly name: string; readonly value: unknown }> | undefined;

/** The named plain value, trimmed; a secret reference or a missing entry is none. */
function plainValue(environment: InstanceEnvironment, name: string): string | undefined {
  const value = environment?.find((entry) => entry.name === name)?.value;
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

/** Prefer a plain Node executable over Electron (ELECTRON_RUN_AS_NODE) to save ~70MB RSS per thread. */
export function resolveApprovalBridgeNode(
  pathValue: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!pathValue) return undefined;
  const binary = platform === "win32" ? "node.exe" : "node";
  const delimiter = platform === "win32" ? ";" : ":";
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binary);
    try {
      accessSync(candidate, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
      return candidate;
    } catch { /* try next PATH entry */ }
  }
  return undefined;
}

export function localAgyApprovalSpawn<T extends {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
}>(spawn: T, environment: InstanceEnvironment): T {
  const bridge = plainValue(environment, LOCAL_AGY_APPROVAL_BRIDGE);
  if (!bridge || !path.isAbsolute(bridge)) return spawn;
  const pathValue = spawn.env?.PATH ?? spawn.env?.Path ?? process.env.PATH ?? process.env.Path;
  const plainNode = process.versions.electron ? resolveApprovalBridgeNode(pathValue) : undefined;
  return {
    ...spawn,
    command: plainNode ?? process.execPath,
    args: [bridge, spawn.command, ...spawn.args],
    env: {
      ...spawn.env,
      // Always keep ELECTRON_RUN_AS_NODE=1 even when the bridge itself runs on plain node,
      // because packaged mcp_config.json may point rubato-tools at the Electron app binary.
      ELECTRON_RUN_AS_NODE: "1",
    },
  };
}

export function localAgyAgent(environment: InstanceEnvironment) {
  return plainValue(environment, LOCAL_AGY_AGENT);
}

/** Whether a local agy instance runs behind Rubato's stdio approval bridge. */
export function localAgyUsesApprovalBridge(environment: InstanceEnvironment) {
  const bridge = plainValue(environment, LOCAL_AGY_APPROVAL_BRIDGE);
  return localAgyAgent(environment) !== undefined && bridge !== undefined && path.isAbsolute(bridge);
}

export function localAgyIsolated(environment: InstanceEnvironment) {
  const raw = plainValue(environment, LOCAL_AGY_ISOLATED)?.toLowerCase();
  return raw === "1" || raw === "true";
}

/** The instance whose isolated login this one shares, or undefined for its own login. */
export function localAgyLoginOwner(environment: InstanceEnvironment) {
  return plainValue(environment, LOCAL_AGY_LOGIN);
}

// Windows keeps the profile and temp folders in its own variables, and Path in any case.
const AGY_SYSTEM_ENV = [
  "PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL",
  "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "WINDIR", "TEMP", "TMP",
  "PATHEXT", "COMSPEC", "HOMEDRIVE", "HOMEPATH", "PROGRAMDATA",
];
// T3 thread/MCP identity and Rubato engine/memory configuration needed by rubato-tools MCP.
const AGY_THREAD_ENV = [
  "T3CODE_THREAD_ID", "T3CODE_PROJECT_ID", "T3CODE_HOME",
  "T3_ACP_MCP_URL", "T3_ACP_MCP_TOKEN", "T3_ACP_MCP_SERVER_NAME",
  "RUBATO_PI_CODING_AGENT_DIR", "RUBATO_MEMORY_ROOT", "RUBATO_MSEARCH_CLI",
  "MSEARCH_PYTHON", "MSEARCH_REDIS_URL",
];

function localAgyEnv(home: string, environment: NodeJS.ProcessEnv, keys: ReadonlyArray<string>) {
  const env = { HOME: home } as Record<string, string>;
  const wanted = new Set(keys);
  for (const [key, value] of Object.entries(environment)) {
    if (value !== undefined && wanted.has(key.toUpperCase()) && key.toUpperCase() !== "HOME") env[key] = value;
  }
  return env;
}

export function localAgySpawn(
  binary: string,
  agent: string,
  cwd: string,
  home: string,
  environment: NodeJS.ProcessEnv,
) {
  // Start real agy with its normal home and login, without handing it secrets,
  // provider endpoint overrides, or another agent's environment.
  const env = localAgyEnv(home, environment, [...AGY_SYSTEM_ENV, ...AGY_THREAD_ENV]);
  env.RUBATO_AGY_WORKSPACE = cwd;
  return {
    command: binary,
    args: ["acp", "--sandbox", "--agent", agent],
    cwd,
    env,
    shell: false as const,
    extendEnv: false as const,
  };
}

/** Startup delay and interval for `agy update`; the new binary is used from the next launch. */
export const AGY_UPDATE_FIRST_DELAY_MS = 2 * 60 * 1000;
export function agyUpdateDelayMs(profile: string | undefined, memoryBytes = totalmem(), cores = availableParallelism()) {
  const constrained = profile === "constrained" ||
    (profile !== "normal" && (memoryBytes <= 8 * 1024 ** 3 || cores <= 4));
  return constrained ? 15 * 60 * 1000 : AGY_UPDATE_FIRST_DELAY_MS;
}
export const AGY_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const AGY_UPDATE_TIMEOUT_MS = 10 * 60 * 1000;
const agyUpdateBinaries = new Set<string>();

export function localAgyUpdateSpawn(binary: string, home: string, environment: NodeJS.ProcessEnv) {
  return { command: binary, args: ["update"], env: localAgyEnv(home, environment, AGY_SYSTEM_ENV) };
}

type AgyUpdateSpawn = ReturnType<typeof localAgyUpdateSpawn>;

function runAgyUpdate(spawn: AgyUpdateSpawn) {
  return new Promise<void>((resolve) => {
    execFile(spawn.command, spawn.args, { env: spawn.env, timeout: AGY_UPDATE_TIMEOUT_MS, windowsHide: true }, () => resolve());
  });
}

function scheduleAgyUpdate(run: () => void, delayMs: number) {
  setTimeout(run, delayMs).unref();
}

/**
 * Keeps the shared agy binary current. Rubato's isolated `--gemini-dir` launches skip agy's own
 * updater, so without this a machine that runs Gemini only through Rubato stays on its install.
 * One loop per binary per process, however many instances use it.
 */
export function keepLocalAgyUpdated(
  binary: string,
  home: string,
  environment: NodeJS.ProcessEnv,
  deps: {
    readonly run?: (spawn: AgyUpdateSpawn) => Promise<void>;
    readonly schedule?: (run: () => void, delayMs: number) => void;
  } = {},
) {
  if (agyUpdateBinaries.has(binary)) return false;
  agyUpdateBinaries.add(binary);
  const run = deps.run ?? runAgyUpdate;
  const schedule = deps.schedule ?? scheduleAgyUpdate;
  const spawn = localAgyUpdateSpawn(binary, home, environment);
  const tick = () => {
    void run(spawn).catch(() => undefined).finally(() => schedule(tick, AGY_UPDATE_INTERVAL_MS));
  };
  schedule(tick, agyUpdateDelayMs(environment.RUBATO_PERF_PROFILE));
  return true;
}

export function localAgyWithAgentArgs<Spawn extends {
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}>(
  spawn: Spawn,
  agent: string,
): Spawn {
  return {
    ...spawn,
    args: [...spawn.args, "--sandbox", "--agent", agent],
    ...(spawn.cwd ? { env: { ...spawn.env, RUBATO_AGY_WORKSPACE: spawn.cwd } } : {}),
  };
}

/**
 * Link the user's `~/.gemini/config/agents` and `mcp_config.json` into an isolated
 * Antigravity profile so extra Google accounts share the Rubato lead agent and MCP tools.
 * (Skills are already linked by upstream `linkAntigravityUserConfig`.)
 */
export async function linkLocalAgyProfileConfig(
  profileDirectory: string,
  userHome: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const userConfig = path.join(userHome, ".gemini", "config");
  const profileConfig = path.join(profileDirectory, "config");
  await mkdir(profileConfig, { recursive: true });

  const linkOrSkip = async (name: string, kind: "dir" | "file") => {
    const target = path.join(userConfig, name);
    try { await access(target); } catch { return; }
    const dest = path.join(profileConfig, name);
    if (platform === "win32" && kind === "file") {
      try { await copyFile(target, dest); } catch { /* best-effort */ }
      return;
    }
    let existing = null;
    try { existing = await lstat(dest); } catch { /* absent */ }
    if (existing !== null) {
      if (existing.isSymbolicLink()) {
        const current = path.resolve(profileConfig, await readlink(dest));
        if (current === path.resolve(target)) return;
        await rm(dest, { force: true });
      } else {
        return;
      }
    }
    const symlinkType = kind === "dir" ? (platform === "win32" ? "junction" : "dir") : "file";
    await symlink(target, dest, symlinkType);
  };

  try { await linkOrSkip("agents", "dir"); } catch { /* best-effort */ }
  try { await linkOrSkip("mcp_config.json", "file"); } catch { /* best-effort */ }
}

const LOCAL_AGY_SUPPORTED_MODEL =
  /^(?:gemini-(?:(?:[4-9]|[1-9]\d+)(?:[.-]|$)|helium(?:[.-]|$))|claude-(?:opus|sonnet)-5-5(?:-(?:minimal|low|medium|high|xhigh|max))?$)/i;
const LOCAL_AGY_CLAUDE_LABELS: Readonly<Record<string, string>> = {
  "claude-opus-5-5": "Opus 5.5 (Antigravity)",
  "claude-sonnet-5-5": "Sonnet 5.5 (Antigravity)",
};

export function localAgyModels<Model extends { readonly slug: string; readonly name: string }>(
  models: ReadonlyArray<Model>,
  _agentLabel?: string,
): ReadonlyArray<Model> {
  return models
    .filter((model) => LOCAL_AGY_SUPPORTED_MODEL.test(model.slug))
    .map((model) => {
      const match = /^(claude-(?:opus|sonnet)-5-5)(?:-(minimal|low|medium|high|xhigh|max))?$/i.exec(model.slug);
      if (!match) return model;
      const label = LOCAL_AGY_CLAUDE_LABELS[match[1]!.toLowerCase()];
      if (!label) return model;
      const effort = match[2];
      const name = effort ? `${label} (${effort[0]!.toUpperCase()}${effort.slice(1).toLowerCase()})` : label;
      return { ...model, name };
    });
}

// `agy agents` prints one agent per line; agy silently falls back to its default for an unknown name.
export function hasLocalAgyAgent(listing: string, agent: string) {
  return listing.split(/\r?\n/).some((line) => line.trim() === agent);
}

const LOCAL_AGY_AGENT_CACHE_TTL_MS = 5 * 60_000;
const localAgyAgentCache = new Map<string, { readonly stamp: string; readonly expiresAt: number }>();

async function agentDirectoryStamp(userHome: string, agent: string): Promise<string | undefined> {
  const agentsDir = path.join(userHome, ".gemini", "config", "agents");
  const [dirStat, fileStat] = await Promise.all([
    stat(agentsDir).catch(() => undefined),
    stat(path.join(agentsDir, `${agent}.md`)).catch(() => undefined),
  ]);
  if (!dirStat || !fileStat) return undefined;
  return `${dirStat.mtimeMs}:${fileStat.mtimeMs}:${fileStat.size}`;
}

/**
 * Avoids re-spawning `agy agents` (~500ms) on every thread open when the same binary
 * already confirmed `agent` and neither `~/.gemini/config/agents` nor `<agent>.md` changed.
 */
export async function isLocalAgyAgentCached(
  binary: string,
  userHome: string,
  agent: string,
  now: number = Date.now(),
): Promise<boolean> {
  const key = `${binary}\0${userHome}\0${agent}`;
  const entry = localAgyAgentCache.get(key);
  if (!entry || entry.expiresAt <= now) return false;
  const stamp = await agentDirectoryStamp(userHome, agent);
  if (!stamp || stamp !== entry.stamp) {
    localAgyAgentCache.delete(key);
    return false;
  }
  return true;
}

export async function rememberLocalAgyAgent(
  binary: string,
  userHome: string,
  agent: string,
  now: number = Date.now(),
): Promise<void> {
  const stamp = await agentDirectoryStamp(userHome, agent);
  if (!stamp) return;
  localAgyAgentCache.set(`${binary}\0${userHome}\0${agent}`, {
    stamp,
    expiresAt: now + LOCAL_AGY_AGENT_CACHE_TTL_MS,
  });
}
