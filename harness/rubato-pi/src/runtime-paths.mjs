// Where Rubato's runtime files are, for the packaged desktop app and for a source checkout.
//
// The packaged app carries its runtime in resources/rubato, a pinned
// RUBATO_BUNDLE_DIR or Windows packs. A ready generation lives under
// %LOCALAPPDATA%/Rubato/rt/v2-<hash> (legacy: rt/<hash>; desktop overlay
// RubatoBundleUnpack.ts) and hands on as RUBATO_BUNDLE_DIR. That folder mirrors the repository's relative layout — `harness/...`,
// `packages/...` — so every relative import in pi-server, the T3 bridge and the engine features
// resolves exactly as it does in a checkout, and the prebuilt engine sits beside it:
//
//   bundle.json      { version, commit, t3Commit, platform, arch, builtAt }
//   engine/pi/       the Pi candidate (rubato-install.json), as `npm run build` makes ~/.rubato-pi/pi
//   engine/plugin/   the Rubato runtime plugin, as ~/.rubato-pi/engine/plugin
//   harness/         pi-server, rubato-pi, t3-integration/src, prompts, skills, companion, ...
//   packages/        the workspace packages those import
//
// Packaged mode never needs a git checkout, ~/.rubato/t3-source or a system Node: the engine runs
// on the app's own Electron in Node mode. A checkout (no bundle) resolves as it always did.
//
// The app hands the packaged answer to every process it starts through environment variables
// (packagedRuntimeEnv), which the existing readers already honour: RUBATO_PI_ENGINE_DIR
// (engine-selection.mjs), RUBATO_ENGINE_DIR (engine-paths.mjs), RUBATO_PROMPTS_DIR
// (system-prompt.mjs). Importing this module has no side effects.
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { chmod, copyFile, cp, link, lstat, mkdir, readFile, readdir, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { availableParallelism, homedir, totalmem, userInfo } from "node:os";
import { dirname, isAbsolute, join, posix as posixPath, relative, resolve, win32 as win32Path } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";

export const BUNDLE_DIR_ENV = "RUBATO_BUNDLE_DIR";
/** `app` when the desktop app owns the engine: nothing else starts one (pi-server discovery.mjs). */
export const ENGINE_OWNER_ENV = "RUBATO_ENGINE_OWNER";
/** The bridge module the T3 server loads; overrides the path saved in its settings (RubatoPiDriver.ts). */
export const BRIDGE_MODULE_ENV = "RUBATO_BRIDGE_MODULE";
export const BUNDLE_MANIFEST = "bundle.json";
/** Beside the archive in a Windows build's resources: { schema: 1, archive, version, commit, sha256, ... }. */
export const ARCHIVE_MANIFEST = "rubato-bundle.json";
/** Written into an unpacked archive's folder last, before it is moved into place: { schema: 1, sha256, ... }. */
export const READY_MARKER = ".rubato-bundle-ready.json";
/** Under the state dir (~/.rubato-pi): the bundled prompts and skills as the running version left them. */
export const SYNCED_BUNDLE_DIRNAME = "bundle";

const here = dirname(fileURLToPath(import.meta.url));
/** The checkout this file lives in (harness/rubato-pi/src -> repo). In a bundle, the bundle root. */
export const sourceRoot = resolve(here, "..", "..", "..");

const nonEmpty = (value) => typeof value === "string" && value.trim() !== "";

function stateHome(env) {
  if (nonEmpty(env?.HOME)) return env.HOME;
  if (nonEmpty(env?.USERPROFILE)) return env.USERPROFILE;
  try { return userInfo().homedir; } catch { return homedir(); }
}

/** Canonical Pi/Rubato agent profile directory (`~/.rubato-pi/agent` unless explicitly pinned). */
export function resolveAgentDir(env = process.env, home) {
  const explicit = env?.RUBATO_PI_CODING_AGENT_DIR?.trim()
    || env?.SENPI_CODING_AGENT_DIR?.trim()
    || env?.PI_CODING_AGENT_DIR?.trim()
    || env?.RUBATO_PI_AGENT_DIR?.trim();
  const effectiveHome = nonEmpty(home) ? home : stateHome(env);
  if (explicit) {
    if (explicit === "~") return effectiveHome;
    if (explicit.startsWith("~/") || explicit.startsWith("~\\")) return join(effectiveHome, explicit.slice(2));
    return resolve(explicit);
  }
  return join(effectiveHome, ".rubato-pi", "agent");
}

/**
 * Canonical tool search PATH for packaged apps (launched from Dock/Start menu with a minimal PATH)
 * and background services. Preserves Windows `Path` key casing and never injects Unix paths on win32.
 */
export function buildToolSearchPath(env = process.env, { home, platform = process.platform, extraDirs = [] } = {}) {
  const effectiveHome = nonEmpty(home) ? home : stateHome(env);
  const p = platform === "win32" ? win32Path : posixPath;
  const delim = platform === "win32" ? ";" : ":";
  if (platform === "win32") {
    const pathKeys = Object.keys(env ?? {}).filter((key) => key.toUpperCase() === "PATH");
    const pathKey = pathKeys.at(-1) ?? "Path";
    const existing = pathKeys.flatMap((key) => String(env?.[key] ?? "").split(delim)).filter(Boolean);
    const prepended = [
      p.join(effectiveHome, ".bun", "bin"),
      p.join(effectiveHome, ".rubato", "bin"),
      p.join(effectiveHome, ".local", "bin"),
      ...extraDirs,
    ].filter(nonEmpty);
    const seen = new Set();
    const parts = [];
    for (const dir of [...prepended, ...existing]) {
      const key = dir.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(dir);
    }
    return { pathKey, value: parts.join(delim) };
  }
  const existing = String(env?.PATH ?? "/usr/bin:/bin").split(delim).filter(Boolean);
  const prepended = [
    p.join(effectiveHome, ".bun", "bin"),
    p.join(effectiveHome, ".local", "share", "vite-plus", "bin"),
    p.join(effectiveHome, ".rubato", "bin"),
    p.join(effectiveHome, ".local", "bin"),
    ...extraDirs,
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ].filter(nonEmpty);
  const seen = new Set();
  const parts = [];
  for (const dir of [...prepended, ...existing]) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    parts.push(dir);
  }
  return { pathKey: "PATH", value: parts.join(delim) };
}

/**
 * Enriches a child process environment with the canonical tool PATH and, optionally,
 * the canonical agentDir env vars and ELECTRON_RUN_AS_NODE=1.
 */
export function withStandardToolEnv(
  env = process.env,
  { home, platform = process.platform, runAsNode = false, ensureAgentDir = false, extraPathDirs = [] } = {},
) {
  const next = { ...(env ?? {}) };
  const { pathKey, value } = buildToolSearchPath(next, { home, platform, extraDirs: extraPathDirs });
  if (platform === "win32") {
    for (const key of Object.keys(next)) {
      if (key.toUpperCase() === "PATH" && key !== pathKey) delete next[key];
    }
  }
  next[pathKey] = value;
  if (ensureAgentDir) {
    const agentDir = resolveAgentDir(next);
    next.PI_CODING_AGENT_DIR = agentDir;
    next.RUBATO_PI_CODING_AGENT_DIR = agentDir;
  }
  if (runAsNode) next.ELECTRON_RUN_AS_NODE = "1";
  return next;
}

/** Where a Windows build unpacks its runtime archives: `%LOCALAPPDATA%/Rubato/rt`. */
export function unpackedRuntimeBase(env = process.env) {
  const local = nonEmpty(env.LOCALAPPDATA) ? env.LOCALAPPDATA : join(stateHome(env), "AppData", "Local");
  return join(local, "Rubato", "rt");
}

/**
 * The unpacked folder of a Windows build's runtime archive, when the app already unpacked it
 * completely (its ready marker names the archive's SHA-256 and bundle.json is there); else null.
 */
export function findUnpackedArchiveDir({ env = process.env, resourcesPath = process.resourcesPath, exists = existsSync,
  readText = (file) => readFileSync(file, "utf8") } = {}) {
  if (!nonEmpty(resourcesPath)) return null;
  const manifestFile = join(resourcesPath, ARCHIVE_MANIFEST);
  if (!exists(manifestFile)) return null;
  let sha256, schema;
  try { ({ sha256, schema } = JSON.parse(readText(manifestFile))); } catch { return null; }
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256)) return null;
  const dir = join(unpackedRuntimeBase(env), `${schema === 2 ? "v2-" : ""}${sha256.slice(0, 12).toLowerCase()}`);
  let marker;
  try { marker = JSON.parse(readText(join(dir, READY_MARKER))); } catch { return null; }
  if (schema === 2 && marker?.schema !== 2) return null;
  if (typeof marker?.sha256 !== "string" || marker.sha256.toLowerCase() !== sha256.toLowerCase()) return null;
  return exists(join(dir, BUNDLE_MANIFEST)) ? dir : null;
}

/**
 * The packaged bundle folder, or null for a source checkout. A non-empty RUBATO_BUNDLE_DIR is
 * authoritative (a missing manifest there fails in readBundleManifest instead of falling back to
 * a checkout); otherwise a packaged Electron's `<resourcesPath>/rubato` counts when it has its
 * manifest, and then a Windows build's unpacked runtime archive (findUnpackedArchiveDir).
 */
export function findBundleDir({ env = process.env, resourcesPath = process.resourcesPath, exists = existsSync, readText } = {}) {
  if (nonEmpty(env[BUNDLE_DIR_ENV])) return resolve(env[BUNDLE_DIR_ENV]);
  if (nonEmpty(resourcesPath)) {
    const candidate = join(resourcesPath, "rubato");
    if (exists(join(candidate, BUNDLE_MANIFEST))) return candidate;
    return findUnpackedArchiveDir({ env, resourcesPath, exists, ...(readText ? { readText } : {}) });
  }
  return null;
}

/** bundle.json, checked. Throws when it is missing or does not say which build it is. */
export function readBundleManifest(bundleDir, { read = (file) => readFileSync(file, "utf8") } = {}) {
  const file = join(bundleDir, BUNDLE_MANIFEST);
  let value;
  try { value = JSON.parse(read(file)); } catch (error) {
    throw new Error(`rubato: packaged bundle manifest unreadable at ${file}: ${error.message}`);
  }
  for (const key of ["version", "commit"]) {
    if (!nonEmpty(value?.[key])) throw new Error(`rubato: packaged bundle manifest ${file} has no ${key}`);
  }
  return {
    version: value.version, commit: value.commit, t3Commit: value.t3Commit ?? null,
    platform: value.platform ?? null, arch: value.arch ?? null, builtAt: value.builtAt ?? null,
  };
}

/** What changes when the app is replaced by another build: the key the asset sync compares. */
export const bundleFingerprint = (manifest) => `${manifest.version}+${manifest.commit}+${manifest.builtAt ?? ""}`;

const t3Keys = ["RUBATO_T3_STATE_DIR", "RUBATO_T3_HOME", "T3CODE_HOME", "RUBATO_GUI_T3_HOME"];
const t3Overrides = env => Object.fromEntries(t3Keys.filter(key => nonEmpty(env[key])).map(key => [key, env[key]]));

/** Paths both modes share once the root is known. */
function layout(root) {
  const harness = join(root, "harness");
  return {
    root,
    harnessDir: harness,
    piServerCli: join(harness, "pi-server", "src", "cli.mjs"),
    bridgeModule: join(harness, "t3-integration", "src", "bridge.mjs"),
    appServiceModule: join(harness, "t3-integration", "src", "app", "service.mjs"),
    promptsDir: join(harness, "prompts"),
    skillsDir: join(harness, "skills"),
    companionDir: join(harness, "companion"),
  };
}

/**
 * The one answer to "where is Rubato's runtime". `mode` is `packaged` with a bundle, else `dev`.
 * Packaged: everything from the bundle; the engine from `engine/pi` and `engine/plugin`, prompts
 * from the synced copy under ~/.rubato-pi/bundle (syncBundledAssets). Dev: this checkout, and the
 * engine where `npm run build` installs it (or where RUBATO_PI_ENGINE_DIR / RUBATO_ENGINE_DIR pin it).
 */
export function resolveRuntimePaths({ env = process.env, resourcesPath = process.resourcesPath,
  exists = existsSync, read, platform = process.platform } = {}) {
  const home = stateHome(env);
  const stateDir = join(home, ".rubato-pi");
  const agentDir = resolveAgentDir(env);
  const toolPath = buildToolSearchPath(env, { home, platform });
  const bundleDir = findBundleDir({ env, resourcesPath, exists });
  if (bundleDir) {
    const manifest = readBundleManifest(bundleDir, read ? { read } : undefined);
    const synced = join(stateDir, SYNCED_BUNDLE_DIRNAME, "current");
    return {
      mode: "packaged", bundleDir, manifest, t3Env: t3Overrides(env), home, stateDir, agentDir, toolPath, ...layout(bundleDir),
      engine: { piRoot: join(bundleDir, "engine", "pi"), pluginDir: join(bundleDir, "engine", "plugin") },
      synced: { root: synced, promptsDir: join(synced, "prompts"), skillsDir: join(synced, "skills") },
    };
  }
  const pinnedPi = env.RUBATO_PI_ENGINE_DIR || env.RUBATO_STOCK_ENGINE_DIR;
  return {
    mode: "dev", bundleDir: null, manifest: null, home, stateDir, agentDir, toolPath, ...layout(sourceRoot),
    engine: {
      piRoot: nonEmpty(pinnedPi) ? pinnedPi : join(stateDir, "pi"),
      pluginDir: nonEmpty(env.RUBATO_ENGINE_DIR) ? env.RUBATO_ENGINE_DIR : join(stateDir, "engine", "plugin"),
    },
    synced: null,
  };
}

/**
 * The environment a packaged app gives every process it starts (the engine, the T3 server and
 * what they start), so each finds the bundle the same way. Empty in dev mode: a checkout keeps
 * its own wiring.
 */
export function packagedRuntimeEnv(paths, { platform = process.platform, env = paths.t3Env ?? process.env } = {}) {
  if (paths.mode !== "packaged") return {};
  const agentDir = nonEmpty(paths.agentDir)
    ? paths.agentDir
    : (nonEmpty(paths.stateDir) ? join(paths.stateDir, "agent") : undefined);
  const toolPath = paths.toolPath
    ?? (nonEmpty(paths.home) ? buildToolSearchPath({}, { home: paths.home, platform }) : undefined);
  // Patched Pi imports ../rubato-features from the app and hoisted packages
  // from its root. Realpath would instead search inside engine-deps. Preserve
  // the logical root for both imports and the stock RPC child entry point.
  const mounted = /^v2-[a-f0-9]{12}$/.test(posixPath.basename(paths.bundleDir.replaceAll("\\", "/"))) &&
    lstatSync(join(paths.engine.piRoot, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink();
  const nodeOptions = env.NODE_OPTIONS ?? process.env.NODE_OPTIONS ?? "";
  return {
    ...paths.t3Env, ...t3Overrides(env),
    [BUNDLE_DIR_ENV]: paths.bundleDir,
    ...(mounted ? { NODE_OPTIONS: `${nodeOptions} --preserve-symlinks --preserve-symlinks-main`.trim() } : {}),
    RUBATO_PI_ENGINE_DIR: paths.engine.piRoot,
    RUBATO_ENGINE_DIR: paths.engine.pluginDir,
    RUBATO_PROMPTS_DIR: paths.synced.promptsDir,
    [BRIDGE_MODULE_ENV]: paths.bridgeModule,
    [ENGINE_OWNER_ENV]: "app",
    // The app owns the engine; a launchd job would be a second one (pi-server launchd.mjs).
    RUBATO_NO_ENGINE_LAUNCHD: "1",
    ...(agentDir ? { PI_CODING_AGENT_DIR: agentDir, RUBATO_PI_CODING_AGENT_DIR: agentDir } : {}),
    ...(toolPath ? { [toolPath.pathKey]: toolPath.value } : {}),
  };
}

/** Whether the desktop app owns this profile's engine, so no other caller may start one. */
export const appOwnsEngine = (env = process.env) => env[ENGINE_OWNER_ENV] === "app";

async function readJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return null; }
}

export const ASSET_HASH_FILE = ".rubato-asset-hashes.json";
const MANAGED_SKILL_MARKER = ".rubato-managed.json";

const inside = (parent, child, platform = process.platform) => {
  const a = platform === "win32" ? resolve(parent).toLowerCase() : resolve(parent);
  const b = platform === "win32" ? resolve(child).toLowerCase() : resolve(child);
  const rel = relative(a, b);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** Computed when staging Windows, not by opening every asset on each update.
 * Older bundles without an index compute it once when the version changes. */
export async function bundledAssetHashes(harnessDir) {
  const hashes = {};
  async function walk(rel) {
    const at = join(harnessDir, rel);
    const entries = await readdir(at, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const file = `${rel}/${entry.name}`;
      if (entry.isDirectory()) await walk(file);
      else hashes[file] = createHash("sha256").update(await readFile(join(harnessDir, file))).digest("hex");
    }
  }
  for (const rel of ["prompts", "skills"]) if (existsSync(join(harnessDir, rel))) await walk(rel);
  return hashes;
}

function skillFingerprints(hashes) {
  const grouped = new Map();
  for (const [file, digest] of Object.entries(hashes ?? {})) {
    const [kind, name] = file.split("/");
    if (kind !== "skills") continue;
    if (!grouped.has(name)) grouped.set(name, createHash("sha256"));
    grouped.get(name).update(JSON.stringify([file, digest]));
  }
  return new Map([...grouped].map(([name, hash]) => [name, hash.digest("hex")]));
}

async function renameAsset(from, to, platform) {
  for (let attempt = 0; ; attempt++) {
    try { await rename(from, to); return; }
    catch (error) {
      if (platform !== "win32" || attempt >= 6 || !["EBUSY", "EPERM", "EACCES"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

// Publish complete directories only. If the second rename fails, retry
// restoration too; keep the retired copy if restoration itself is blocked.
async function publishDirectory(stage, destination, replace, platform) {
  const previous = `${stage}.previous`;
  if (replace) await renameAsset(destination, previous, platform);
  try { await renameAsset(stage, destination, platform); }
  catch (error) {
    if (replace) {
      try { await renameAsset(previous, destination, platform); }
      catch (rollback) { throw new AggregateError([error, rollback], `Could not restore ${destination} from ${previous}`); }
    }
    throw error;
  }
  // Once published, an AV lock on the retired copy must not prevent the
  // remaining skills, receipt and CLI shims from being installed.
  if (replace) await rm(previous, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }).catch(() => {});
}

// Use real source paths rather than taking filenames from an on-disk receipt.
// Linking within the private staging area keeps the generation swap atomic
// without copying unchanged data. Never share inodes with user-facing skills.
async function stageAssets(harnessDir, current, stage, hashes, previous) {
  async function walk(rel) {
    await mkdir(join(stage, rel), { recursive: true });
    for (const entry of await readdir(join(harnessDir, rel), { withFileTypes: true })) {
      const file = `${rel}/${entry.name}`;
      if (entry.isDirectory()) { await walk(file); continue; }
      const dest = join(stage, file);
      if (hashes[file] && hashes[file] === previous?.[file]) {
        try {
          const old = join(current, file);
          if ((await lstat(old)).isFile()) { await link(old, dest); continue; }
        } catch { /* Missing or locked: fall back to the release payload. */ }
      }
      await copyFile(join(harnessDir, file), dest);
    }
  }
  for (const name of ["prompts", "skills"]) if (existsSync(join(harnessDir, name))) await walk(name);
}

/**
 * Links ~/.agents/skills/<name> to the synced copy of each bundled skill. A name the person (or a
 * checkout's installer) already has stays theirs; only a missing entry, a dangling link, or a link
 * this sync made earlier is (re)pointed.
 *
 * On Windows, junctions created by packaged Electron processes trigger Windows 11 RedirectionGuard
 * (ERROR_UNTRUSTED_MOUNT_POINT), making linked skills unreadable by other processes. Instead,
 * Windows copies each managed skill directory with a `.rubato-managed.json` marker (migrating any
 * legacy Rubato junction in place) while still preserving user-owned skill directories untouched.
 */
async function linkSkills({ skillsDir, agentsSkillsDir, managedRoot, platform, fingerprint = null, hashes }) {
  let names = [];
  try { names = (await readdir(skillsDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name); }
  catch { return { linked: [], kept: [] }; }
  await mkdir(agentsSkillsDir, { recursive: true });
  const linked = [];
  const kept = [];
  const sorted = names.sort();
  const fingerprints = skillFingerprints(hashes);
  const syncOne = async (name) => {
    const target = join(skillsDir, name);
    const at = join(agentsSkillsDir, name);
    let info = null;
    try { info = await lstat(at); } catch { /* missing */ }
    if (platform === "win32") {
      const content = fingerprints.get(name) ?? fingerprint;
      if (info) {
        if (info.isSymbolicLink()) {
          let current = null;
          try { current = resolve(dirname(at), await readlink(at)); } catch { /* broken */ }
          const ours = current !== null && inside(managedRoot, current, platform);
          if (!ours && current !== null && existsSync(current)) { kept.push(name); return; }
        } else if (info.isDirectory()) {
          const markerPath = join(at, MANAGED_SKILL_MARKER);
          if (!existsSync(markerPath)) { kept.push(name); return; }
          const marker = await readJson(markerPath);
          if (marker?.managedBy !== "rubato") { kept.push(name); return; }
          if (content && marker.fingerprint === content && marker.source === target) return;
        } else {
          kept.push(name);
          return;
        }
      }
      const stage = join(agentsSkillsDir, `.rubato-stage-${randomUUID()}`);
      try {
        await cp(target, stage, { recursive: true });
        await writeFile(join(stage, MANAGED_SKILL_MARKER),
          `${JSON.stringify({ managedBy: "rubato", source: target, fingerprint: content }, null, 2)}\n`, "utf8");
        await publishDirectory(stage, at, Boolean(info), platform);
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
      linked.push(name);
      return;
    }
    if (info) {
      if (!info.isSymbolicLink()) { kept.push(name); return; }
      const current = resolve(dirname(at), await readlink(at));
      if (current === target) { kept.push(name); return; }
      const ours = inside(managedRoot, current, platform);
      if (!ours && existsSync(current)) { kept.push(name); return; }
      await rm(at, { force: true });
    }
    await symlink(target, at, "dir");
    linked.push(name);
  };
  if (platform === "win32") {
    const concurrency = availableParallelism() <= 4 || totalmem() <= 8 * 1024 ** 3 ? 2 : 4;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, sorted.length) }, async () => {
      while (cursor < sorted.length) {
        const next = sorted[cursor++];
        await syncOne(next);
      }
    });
    await Promise.all(workers);
    linked.sort();
    kept.sort();
  } else {
    for (const name of sorted) await syncOne(name);
  }
  return { linked, kept };
}

/**
 * Writes lightweight CLI wrappers under ~/.rubato/bin/ pointing at the packaged app's
 * own Electron binary (ELECTRON_RUN_AS_NODE=1) and bundled scripts so external agents
 * (Claude Code, Codex, Antigravity, Cursor, etc.) can run onboarding and auth headlessly
 * on Windows and macOS without needing a separate global Node install or GUI clicks.
 */
export async function syncCliShims({
  home,
  harnessDir,
  execPath = process.execPath,
  platform = process.platform,
  binDir = join(home, ".rubato", "bin"),
} = {}) {
  const entries = [
    { name: "rubato-control", script: join(harnessDir, "scripts", "rubato-control.mjs") },
    { name: "rubato-onboard", script: join(harnessDir, "scripts", "rubato-onboard.mjs") },
    { name: "rubato-auth", script: join(harnessDir, "scripts", "rubato-auth.mjs") },
    { name: "msearch", script: join(harnessDir, "msearch", "msearch.mjs") },
  ];
  const existing = entries.filter((entry) => existsSync(entry.script));
  if (existing.length === 0 || !execPath) return { written: [], binDir };
  await mkdir(binDir, { recursive: true });
  const written = [];
  for (const entry of existing) {
    if (platform === "win32") {
      const dest = join(binDir, `${entry.name}.cmd`);
      const content = [
        "@echo off",
        "setlocal",
        "set ELECTRON_RUN_AS_NODE=1",
        "set \"NODE_OPTIONS=--preserve-symlinks --preserve-symlinks-main %NODE_OPTIONS%\"",
        `"${execPath}" --preserve-symlinks --preserve-symlinks-main "${entry.script}" %*`,
        "exit /b %ERRORLEVEL%",
        "",
      ].join("\r\n");
      if (await readFile(dest, "utf8").catch(() => null) === content) continue;
      await writeFile(dest, content, "utf8");
      written.push(dest);
    } else {
      const dest = join(binDir, entry.name);
      const q = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
      const content = [
        "#!/bin/sh",
        `ELECTRON_RUN_AS_NODE=1 exec ${q(execPath)} ${q(entry.script)} "$@"`,
        "",
      ].join("\n");
      if (await readFile(dest, "utf8").catch(() => null) === content && ((await lstat(dest)).mode & 0o111) === 0o111) continue;
      await writeFile(dest, content, { encoding: "utf8", mode: 0o755 });
      await chmod(dest, 0o755).catch(() => {});
      written.push(dest);
    }
  }
  return { written, binDir };
}

/**
 * Copies the bundle's prompts and skills into ~/.rubato-pi/bundle/current when the app build
 * changed (bundle.json fingerprint), and links the skills where every Rubato reader looks
 * (~/.agents/skills). The copy is staged beside `current` and swapped in by rename, so a reader
 * never sees half of it. Nothing happens in dev mode or when the fingerprint matches.
 */
export async function syncBundledAssets(paths, { platform = process.platform, agentsSkillsDir, execPath = process.execPath, binDir } = {}) {
  if (paths.mode !== "packaged") return { synced: false, reason: "dev" };
  const base = join(paths.stateDir, SYNCED_BUNDLE_DIRNAME);
  const receiptFile = join(base, "installed.json");
  const fingerprint = bundleFingerprint(paths.manifest);
  const skillsHome = agentsSkillsDir ?? join(paths.home, ".agents", "skills");
  const receipt = await readJson(receiptFile);
  const current = paths.synced.root;
  const installed = existsSync(current);
  // Publish the content index *in* the generation. If power fails between
  // swapping current and updating installed.json, never reuse stale hashes.
  const windows = platform === "win32";
  const previous = windows && installed ? await readJson(join(current, ASSET_HASH_FILE)) : null;
  const digest = (index) => createHash("sha256").update(JSON.stringify(index)).digest("hex");
  const previousDigest = previous ? digest(previous) : null;
  const sameBuild = receipt?.fingerprint === fingerprint && installed &&
    (!windows || (previousDigest !== null && previousDigest === receipt.assetDigest));
  const hashes = windows ? (sameBuild ? previous :
    await readJson(join(paths.harnessDir, ASSET_HASH_FILE)) ?? await bundledAssetHashes(paths.harnessDir)) : undefined;
  const assetDigest = hashes ? digest(hashes) : undefined;
  const sameAssets = windows && installed && previousDigest === assetDigest;
  if (!sameBuild) {
    await mkdir(base, { recursive: true, mode: 0o700 });
    const stage = join(base, `.stage-${randomUUID()}`);
    const temporary = `${stage}.json`;
    try {
      if (!sameAssets) {
        await mkdir(stage);
        if (hashes) {
          await stageAssets(paths.harnessDir, current, stage, hashes, previous);
          await writeFile(join(stage, ASSET_HASH_FILE), JSON.stringify(hashes));
        } else for (const name of ["prompts", "skills"]) {
          const from = join(paths.harnessDir, name);
          if (existsSync(from)) await cp(from, join(stage, name), { recursive: true, dereference: true });
        }
        await publishDirectory(stage, current, installed, platform);
      }
      await writeFile(temporary, `${JSON.stringify({ version: 1, fingerprint, bundleVersion: paths.manifest.version,
        commit: paths.manifest.commit, syncedAt: new Date().toISOString(), assetDigest }, null, 2)}\n`, { mode: 0o600 });
      await renameAsset(temporary, receiptFile, platform);
    } catch (error) {
      await rm(stage, { recursive: true, force: true });
      await rm(temporary, { force: true });
      throw error;
    }
  }
  const links = await linkSkills({ skillsDir: paths.synced.skillsDir, agentsSkillsDir: skillsHome, managedRoot: base, platform, fingerprint, hashes });
  const shims = await syncCliShims({ home: paths.home, harnessDir: paths.harnessDir, execPath, platform, binDir });
  return { synced: !sameBuild && !sameAssets, reason: sameBuild || sameAssets ? "current" : receipt ? "changed" : "first", fingerprint, links, shims };
}
