import { createHash } from "node:crypto"
import { accessSync, constants, readFileSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

export const AGY_PROVIDER_ID = "agy"

/** Gemini models exposed to Rubato's Agent tool through the user's official `agy` CLI. */
export const AGY_AGENT_MODELS = Object.freeze([
  `${AGY_PROVIDER_ID}/gemini-4-neon`,
  `${AGY_PROVIDER_ID}/gemini-4-hydrogen`,
  `${AGY_PROVIDER_ID}/gemini-4-argon`,
] as const)

const AGY_MODEL_SET = new Set<string>(AGY_AGENT_MODELS)

export function isAgyAgentModel(model: string | undefined): model is string {
  return typeof model === "string" && AGY_MODEL_SET.has(model.trim().toLowerCase())
}

export function agyModelSlug(model: string): string {
  const normalized = model.trim().toLowerCase()
  return normalized.startsWith(`${AGY_PROVIDER_ID}/`)
    ? normalized.slice(AGY_PROVIDER_ID.length + 1)
    : normalized
}

export function resolveAgyUserHome(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  return env.HOME || (platform === "win32" ? env.USERPROFILE : undefined) || homedir()
}

/**
 * Locate the official `agy` binary on PATH or under `~/.local/bin` (Windows: `agy.exe`).
 * Returns an absolute path, or undefined when `agy` is not installed.
 */
export function findLocalAgySync(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const override = env.RUBATO_AGY_BINARY?.trim()
  if (override) {
    const isAbs = platform === "win32" ? path.win32.isAbsolute(override) : path.posix.isAbsolute(override)
    if (isAbs) {
      try {
        accessSync(override, platform === "win32" ? constants.F_OK : constants.X_OK)
        return override
      } catch {
        return undefined
      }
    }
    return undefined
  }

  const windows = platform === "win32"
  const pathValue = windows
    ? Object.entries(env).findLast(([key]) => key.toUpperCase() === "PATH")?.[1]
    : env.PATH
  const isAbs = windows ? path.win32.isAbsolute : path.posix.isAbsolute
  const directories = (pathValue ?? "").split(windows ? ";" : ":").filter((entry) => isAbs(entry))
  const home = env.HOME || (windows ? env.USERPROFILE : undefined)
  if (home) directories.push(path.join(home, ".local", "bin"))

  const binaryName = windows ? "agy.exe" : "agy"
  const mode = windows ? constants.F_OK : constants.X_OK
  for (const directory of directories) {
    const candidate = path.join(directory, binaryName)
    try {
      accessSync(candidate, mode)
      return candidate
    } catch {
      // try next directory
    }
  }
  return undefined
}

/** Returns `agy/*` Agent models only when the official `agy` binary is installed locally. */
export function availableAgyAgentModels(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  return findLocalAgySync(env, platform) !== undefined ? AGY_AGENT_MODELS : []
}

const MINIMAL_ENV_KEYS = new Set([
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "PATHEXT",
  "COMSPEC",
  "HOMEDRIVE",
  "HOMEPATH",
  "PROGRAMDATA",
])

/** Build a clean environment for `agy` without leaking Rubato secrets or endpoint overrides. */
export function minimalAgyEnv(env: NodeJS.ProcessEnv, home: string): Record<string, string> {
  const clean: Record<string, string> = { HOME: home }
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && MINIMAL_ENV_KEYS.has(key.toUpperCase()) && key.toUpperCase() !== "HOME") {
      clean[key] = value
    }
  }
  return clean
}

/**
 * T3 keeps each isolated profile's Google sign-in in that profile's own token file. agy started on
 * the profile without these signs in from the shared OS keyring as another account, and the
 * profile's sign-in can disappear (main was logged out this way on 2026-12-01).
 */
export const ISOLATED_AGY_TOKEN_ENV: Readonly<Record<string, string>> = Object.freeze({
  AGY_ACP_FORCE_FILE_STORAGE: "1",
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
  SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
})

/** The environment for agy on these profile arguments: an isolated profile keeps its own sign-in. */
export function agyProfileEnv(clean: Record<string, string>, profileArgs: readonly string[]): Record<string, string> {
  return profileArgs.includes("--gemini-dir") ? { ...clean, ...ISOLATED_AGY_TOKEN_ENV } : clean
}

type T3SettingsProviderInstance = {
  readonly driver?: string
  readonly displayName?: string
  readonly enabled?: boolean
  readonly environment?: ReadonlyArray<{ readonly name?: string; readonly value?: unknown }>
  readonly config?: { readonly authMethod?: string; readonly binaryPath?: string }
}

type T3SettingsFile = {
  readonly providerInstances?: Readonly<Record<string, T3SettingsProviderInstance>>
  readonly rubatoAccountNames?: Readonly<Record<string, string>>
}

function instanceEnvValue(instance: T3SettingsProviderInstance, name: string): string | undefined {
  const entry = instance.environment?.find((item) => item?.name === name)
  return typeof entry?.value === "string" ? entry.value.trim() || undefined : undefined
}

/**
 * Resolve `--gemini-dir` / `--app-data-dir` arguments for the single `main` Antigravity ACP
 * account configured in T3 settings, matching ordinary T3 Code threads. Fails closed if T3
 * settings define Antigravity accounts without a unique `main` account so subagents never
 * silently spill onto `sub` accounts or an unrelated default CLI login.
 */
export function resolveMainAgyProfileArgs(
  env: NodeJS.ProcessEnv,
  home: string,
): readonly string[] {
  const stateDir =
    env.RUBATO_T3_STATE_DIR?.trim() ||
    path.join(env.RUBATO_T3_HOME?.trim() || env.T3CODE_HOME?.trim() || path.join(home, ".rubato", "t3-home"), "userdata")
  const settingsPath = path.join(stateDir, "settings.json")
  let raw: string
  try {
    raw = readFileSync(settingsPath, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return []
    throw error
  }
  const settings = JSON.parse(raw) as T3SettingsFile
  const eligible = Object.entries(settings.providerInstances ?? {}).filter(([, inst]) => {
    if (!inst?.enabled || inst.driver !== "antigravity") return false
    if (instanceEnvValue(inst, "RUBATO_LOCAL_AGY_AGENT") !== "rubato-lead") return false
    if (instanceEnvValue(inst, "RUBATO_LOCAL_AGY_LOGIN") !== undefined) return false
    const auth = inst.config?.authMethod
    return !auth || auth === "oauth-personal"
  })
  if (eligible.length === 0) return []

  const accountNames = settings.rubatoAccountNames ?? {}
  const isMain = ([id, inst]: [string, T3SettingsProviderInstance]) => {
    const named = accountNames[id]?.trim().toLowerCase()
    if (named) return named === "main"
    return (inst.displayName ?? "").trim().toLowerCase() === "main"
  }
  const mainMatches = eligible.filter(isMain)
  if (mainMatches.length !== 1) {
    throw new Error(
      mainMatches.length === 0
        ? "No 'main' Antigravity ACP account is configured in T3 settings; refusing to fall back to another account."
        : `Multiple 'main' Antigravity ACP accounts found (${mainMatches.map(([id]) => id).join(", ")}); refusing to guess.`,
    )
  }
  const [resolvedId, instance] = mainMatches[0]!
  const isolated = /^(1|true)$/i.test(instanceEnvValue(instance, "RUBATO_LOCAL_AGY_ISOLATED") ?? "")
  if (!isolated) return []
  const profileDir = path.join(
    stateDir,
    "providers",
    "antigravity",
    createHash("sha256").update(resolvedId).digest("hex"),
  )
  return ["--gemini-dir", profileDir, "--app-data-dir", "antigravity-acp"]
}
