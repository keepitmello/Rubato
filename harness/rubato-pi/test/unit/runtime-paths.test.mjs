// One answer to "where is Rubato's runtime": the packaged app's bundle, or this checkout.
import test from "node:test";
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ASSET_HASH_FILE, bundledAssetHashes, ARCHIVE_MANIFEST, BRIDGE_MODULE_ENV, BUNDLE_DIR_ENV, ENGINE_OWNER_ENV, READY_MARKER, appOwnsEngine, bundleFingerprint,
  buildToolSearchPath, findBundleDir, findUnpackedArchiveDir, packagedRuntimeEnv, resolveAgentDir, unpackedRuntimeBase,
  readBundleManifest, resolveRuntimePaths, sourceRoot, syncBundledAssets, syncCliShims, withStandardToolEnv,
} from "../../src/runtime-paths.mjs";

const manifest = { version: "0.1.1", commit: "abc1234def", t3Commit: "59651c17", platform: "darwin", arch: "arm64", builtAt: "2026-12-01T00:00:00Z" };

async function bundle(t, extra = {}) {
  const root = await mkdtemp(join(tmpdir(), "rb-paths-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resources = join(root, "Resources");
  const dir = join(resources, "rubato");
  await mkdir(join(dir, "harness", "prompts", ".build"), { recursive: true });
  await writeFile(join(dir, "harness", "prompts", ".build", "lead.pi.md"), "lead prompt\n");
  await mkdir(join(dir, "harness", "skills", "dispatching"), { recursive: true });
  await writeFile(join(dir, "harness", "skills", "dispatching", "SKILL.md"), "v1\n");
  await mkdir(join(dir, "harness", "skills", "model-guide"), { recursive: true });
  await writeFile(join(dir, "harness", "skills", "model-guide", "SKILL.md"), "guide\n");
  await writeFile(join(dir, "bundle.json"), JSON.stringify({ ...manifest, ...extra }));
  const home = join(root, "home");
  await mkdir(home);
  return { root, resources, dir, home };
}

test("a checkout without a bundle resolves to itself (dev mode)", () => {
  const paths = resolveRuntimePaths({ env: { HOME: "/h" }, resourcesPath: undefined });
  assert.equal(paths.mode, "dev");
  assert.equal(paths.root, sourceRoot);
  assert.equal(paths.piServerCli, join(sourceRoot, "harness", "pi-server", "src", "cli.mjs"));
  assert.equal(paths.bridgeModule, join(sourceRoot, "harness", "t3-integration", "src", "bridge.mjs"));
  assert.equal(paths.engine.piRoot, join("/h", ".rubato-pi", "pi"));
  assert.equal(paths.engine.pluginDir, join("/h", ".rubato-pi", "engine", "plugin"));
  assert.deepEqual(packagedRuntimeEnv(paths), {}, "dev mode hands nothing down");
  // Pins still win in dev mode, as engine-selection.mjs and engine-paths.mjs read them.
  const pinned = resolveRuntimePaths({ env: { HOME: "/h", RUBATO_PI_ENGINE_DIR: "/p", RUBATO_ENGINE_DIR: "/x" }, resourcesPath: undefined });
  assert.deepEqual(pinned.engine, { piRoot: "/p", pluginDir: "/x" });
  assert.ok(existsSync(paths.piServerCli), "the checkout's own pi-server is where dev mode says");
});

test("a packaged Electron's resources/rubato is the bundle, and everything resolves inside it", async (t) => {
  const f = await bundle(t);
  assert.equal(findBundleDir({ env: {}, resourcesPath: f.resources }), f.dir);
  const paths = resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources });
  assert.equal(paths.mode, "packaged");
  assert.deepEqual(paths.manifest, manifest);
  assert.equal(paths.piServerCli, join(f.dir, "harness", "pi-server", "src", "cli.mjs"));
  assert.equal(paths.bridgeModule, join(f.dir, "harness", "t3-integration", "src", "bridge.mjs"));
  assert.equal(paths.appServiceModule, join(f.dir, "harness", "t3-integration", "src", "app", "service.mjs"));
  assert.equal(paths.skillsDir, join(f.dir, "harness", "skills"));
  assert.equal(paths.companionDir, join(f.dir, "harness", "companion"));
  assert.deepEqual(paths.engine, { piRoot: join(f.dir, "engine", "pi"), pluginDir: join(f.dir, "engine", "plugin") });
  for (const value of [paths.piServerCli, paths.bridgeModule, paths.engine.piRoot, paths.promptsDir]) {
    assert.ok(!value.startsWith(sourceRoot) || f.dir.startsWith(sourceRoot), `${value} leaks into the checkout`);
    assert.doesNotMatch(value, /t3-source/);
  }
  const env = packagedRuntimeEnv(paths);
  assert.equal(env[BUNDLE_DIR_ENV], f.dir);
  assert.equal(env.RUBATO_PI_ENGINE_DIR, join(f.dir, "engine", "pi"));
  assert.equal(env.RUBATO_ENGINE_DIR, join(f.dir, "engine", "plugin"));
  assert.equal(env.RUBATO_PROMPTS_DIR, join(f.home, ".rubato-pi", "bundle", "current", "prompts"));
  assert.equal(env[BRIDGE_MODULE_ENV], paths.bridgeModule);
  assert.equal(env[ENGINE_OWNER_ENV], "app");
  assert.equal(env.RUBATO_NO_ENGINE_LAUNCHD, "1");
  assert.equal(appOwnsEngine(env), true);
  assert.equal(appOwnsEngine({}), false);
});

test("RUBATO_BUNDLE_DIR is authoritative, and a bundle without a usable manifest fails instead of falling back", async (t) => {
  const f = await bundle(t);
  const paths = resolveRuntimePaths({ env: { HOME: f.home, [BUNDLE_DIR_ENV]: f.dir }, resourcesPath: undefined });
  assert.equal(paths.bundleDir, f.dir);
  const empty = join(f.root, "empty");
  await mkdir(empty);
  assert.throws(() => resolveRuntimePaths({ env: { HOME: f.home, [BUNDLE_DIR_ENV]: empty }, resourcesPath: undefined }), /manifest unreadable/);
  await writeFile(join(empty, "bundle.json"), JSON.stringify({ version: "0.1.1" }));
  assert.throws(() => readBundleManifest(empty), /has no commit/);
  // Resources without bundle.json (a dev Electron) are not a bundle.
  assert.equal(findBundleDir({ env: {}, resourcesPath: join(f.root, "nowhere") }), null);
});

// A Windows build ships the runtime as one archive and unpacks it on first launch (desktop overlay
// RubatoBundleUnpack.ts): resources hold rubato-bundle.json, the runtime lives under LOCALAPPDATA.
async function archivedBundle(t, { ready = true, markerSha, withManifest = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "rb-paths-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const resources = join(root, "resources");
  await mkdir(resources, { recursive: true });
  const sha256 = "ABCDEF0123456789".toLowerCase() + "0".repeat(48);
  await writeFile(join(resources, ARCHIVE_MANIFEST), JSON.stringify({ schema: 1, archive: "rubato-bundle.tar.zst", version: "0.1.44", commit: "c0ffee", sha256 }));
  const localAppData = join(root, "AppData", "Local");
  const dir = join(localAppData, "Rubato", "rt", sha256.slice(0, 12));
  await mkdir(dir, { recursive: true });
  if (withManifest) await writeFile(join(dir, "bundle.json"), JSON.stringify({ ...manifest, version: "0.1.44", platform: "win32", arch: "x64" }));
  if (ready) await writeFile(join(dir, READY_MARKER), JSON.stringify({ schema: 1, sha256: markerSha ?? sha256 }));
  return { root, resources, dir, localAppData, sha256, home: join(root, "home") };
}

test("a Windows build's unpacked runtime archive is the bundle once it is completely unpacked", async (t) => {
  const f = await archivedBundle(t);
  const env = { HOME: f.home, LOCALAPPDATA: f.localAppData };
  assert.equal(unpackedRuntimeBase(env), join(f.localAppData, "Rubato", "rt"));
  assert.equal(findBundleDir({ env, resourcesPath: f.resources }), f.dir);
  const paths = resolveRuntimePaths({ env, resourcesPath: f.resources });
  assert.equal(paths.mode, "packaged");
  assert.equal(paths.bundleDir, f.dir);
  assert.equal(paths.manifest.version, "0.1.44");
  assert.equal(paths.piServerCli, join(f.dir, "harness", "pi-server", "src", "cli.mjs"));
  assert.equal(packagedRuntimeEnv(paths)[BUNDLE_DIR_ENV], f.dir);
  // Without LOCALAPPDATA the folder is under the home's AppData\Local, as the app computes it.
  assert.equal(unpackedRuntimeBase({ USERPROFILE: "/u" }), join("/u", "AppData", "Local", "Rubato", "rt"));
});

test("an archive that is not unpacked, half unpacked or unpacked from another build resolves to no bundle", async (t) => {
  for (const [label, options] of [["no ready marker", { ready: false }], ["marker of another archive", { markerSha: "f".repeat(64) }],
    ["no bundle.json", { withManifest: false }]]) {
    const f = await archivedBundle(t, options);
    const env = { HOME: f.home, LOCALAPPDATA: f.localAppData };
    assert.equal(findUnpackedArchiveDir({ env, resourcesPath: f.resources }), null, label);
    assert.equal(findBundleDir({ env, resourcesPath: f.resources }), null, label);
    assert.equal(resolveRuntimePaths({ env, resourcesPath: f.resources }).mode, "dev", label);
  }
});

test("resources/rubato and RUBATO_BUNDLE_DIR still come before an archive", async (t) => {
  const f = await archivedBundle(t);
  const env = { HOME: f.home, LOCALAPPDATA: f.localAppData };
  await mkdir(join(f.resources, "rubato"));
  await writeFile(join(f.resources, "rubato", "bundle.json"), JSON.stringify(manifest));
  assert.equal(findBundleDir({ env, resourcesPath: f.resources }), join(f.resources, "rubato"));
  assert.equal(findBundleDir({ env: { ...env, [BUNDLE_DIR_ENV]: "/pinned" }, resourcesPath: f.resources }), resolve("/pinned"));
});

test("bundled prompts and skills sync into ~/.rubato-pi once per build, and skills link where readers look", async (t) => {
  const f = await bundle(t);
  const agentsSkills = join(f.home, ".agents", "skills");
  await mkdir(agentsSkills, { recursive: true });
  // The person's own skill of the same name stays theirs.
  await mkdir(join(agentsSkills, "model-guide"));
  await writeFile(join(agentsSkills, "model-guide", "SKILL.md"), "mine\n");
  // A dangling link (a deleted checkout) is repointed.
  await symlink(join(f.root, "deleted-checkout", "dispatching"), join(agentsSkills, "dispatching"));
  // Conversations and settings beside the sync are not touched.
  await mkdir(join(f.home, ".rubato-pi", "agent", "sessions"), { recursive: true });
  await writeFile(join(f.home, ".rubato-pi", "agent", "sessions", "keep.jsonl"), "conversation\n");

  const paths = resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources });
  const first = await syncBundledAssets(paths, { platform: "darwin" });
  assert.equal(first.synced, true);
  assert.equal(first.reason, "first");
  assert.equal(await readFile(join(paths.synced.promptsDir, ".build", "lead.pi.md"), "utf8"), "lead prompt\n");
  assert.deepEqual(first.links.linked, ["dispatching"]);
  assert.deepEqual(first.links.kept, ["model-guide"]);
  assert.equal(resolve(join(agentsSkills, "dispatching"), "..", await readlink(join(agentsSkills, "dispatching"))),
    join(paths.synced.skillsDir, "dispatching"));
  assert.equal(await readFile(join(agentsSkills, "dispatching", "SKILL.md"), "utf8"), "v1\n");
  assert.equal(await readFile(join(agentsSkills, "model-guide", "SKILL.md"), "utf8"), "mine\n");
  assert.ok((await lstat(join(agentsSkills, "model-guide"))).isDirectory());

  const again = await syncBundledAssets(paths, { platform: "darwin" });
  assert.equal(again.synced, false, "the same build syncs nothing");
  assert.equal(again.reason, "current");

  // A new build of the app: its prompts replace the old copy; the link keeps pointing at current.
  await writeFile(join(f.dir, "harness", "skills", "dispatching", "SKILL.md"), "v2\n");
  await writeFile(join(f.dir, "bundle.json"), JSON.stringify({ ...manifest, version: "0.1.2", commit: "fff0000" }));
  const next = resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources });
  const updated = await syncBundledAssets(next, { platform: "darwin" });
  assert.equal(updated.synced, true);
  assert.equal(updated.reason, "changed");
  assert.equal(updated.fingerprint, bundleFingerprint(next.manifest));
  assert.equal(await readFile(join(agentsSkills, "dispatching", "SKILL.md"), "utf8"), "v2\n");
  const receipt = JSON.parse(await readFile(join(f.home, ".rubato-pi", "bundle", "installed.json"), "utf8"));
  assert.equal(receipt.bundleVersion, "0.1.2");
  assert.equal(await readFile(join(f.home, ".rubato-pi", "agent", "sessions", "keep.jsonl"), "utf8"), "conversation\n");
});

test("Windows syncBundledAssets copies managed skills as plain directories, migrates legacy junctions, and preserves user skills", async (t) => {
  const manifest = { version: "0.1.18", commit: "abc1234", platform: "win32", arch: "x64", builtAt: "2026-12-04T00:00:00Z" };
  const f = await bundle(t, { manifest });
  await mkdir(join(f.dir, "harness", "skills", "rubato-onboarding"), { recursive: true });
  await mkdir(join(f.dir, "harness", "skills", "user-owned"), { recursive: true });
  await writeFile(join(f.dir, "harness", "skills", "rubato-onboarding", "SKILL.md"), "win-v1\n");
  await writeFile(join(f.dir, "harness", "skills", "user-owned", "SKILL.md"), "bundled\n");

  const agentsSkills = join(f.home, ".agents", "skills");
  await mkdir(join(agentsSkills, "user-owned"), { recursive: true });
  await writeFile(join(agentsSkills, "user-owned", "SKILL.md"), "mine\n");

  const paths = resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources });
  const first = await syncBundledAssets(paths, { platform: "win32" });
  assert.equal(first.synced, true);
  assert.deepEqual(first.links.linked, ["dispatching", "model-guide", "rubato-onboarding"]);
  assert.deepEqual(first.links.kept, ["user-owned"]);
  const onbStat = await lstat(join(agentsSkills, "rubato-onboarding"));
  assert.ok(onbStat.isDirectory() && !onbStat.isSymbolicLink(), "Windows skill must be a real directory, not a junction");
  assert.equal(await readFile(join(agentsSkills, "rubato-onboarding", "SKILL.md"), "utf8"), "win-v1\n");
  assert.equal(await readFile(join(agentsSkills, "user-owned", "SKILL.md"), "utf8"), "mine\n");

  // Upgrading the bundle refreshes the managed skill copy while still preserving the user-owned skill.
  await writeFile(join(f.dir, "harness", "skills", "rubato-onboarding", "SKILL.md"), "win-v2\n");
  await writeFile(join(f.dir, "bundle.json"), JSON.stringify({ ...manifest, version: "0.1.19", commit: "def5678" }));
  const next = resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources });
  const updated = await syncBundledAssets(next, { platform: "win32" });
  assert.equal(updated.synced, true);
  assert.equal(await readFile(join(agentsSkills, "rubato-onboarding", "SKILL.md"), "utf8"), "win-v2\n");
  assert.equal(await readFile(join(agentsSkills, "user-owned", "SKILL.md"), "utf8"), "mine\n");

  // Same fingerprint on repeat start skips delete+recopy (linked is empty, no missing-file window).
  const repeat = await syncBundledAssets(next, { platform: "win32" });
  assert.equal(repeat.synced, false);
  assert.deepEqual(repeat.links.linked, []);
  assert.equal(await readFile(join(agentsSkills, "rubato-onboarding", "SKILL.md"), "utf8"), "win-v2\n");
});

test("dev mode syncs nothing", async () => {
  const result = await syncBundledAssets(resolveRuntimePaths({ env: { HOME: "/nonexistent-home" }, resourcesPath: undefined }));
  assert.deepEqual(result, { synced: false, reason: "dev" });
});

test("syncCliShims writes cross-platform ELECTRON_RUN_AS_NODE wrappers for onboarding and auth", async (t) => {
  const f = await bundle(t);
  await mkdir(join(f.dir, "harness", "scripts"), { recursive: true });
  await writeFile(join(f.dir, "harness", "scripts", "rubato-onboard.mjs"), "// onboard\n");
  await writeFile(join(f.dir, "harness", "scripts", "rubato-auth.mjs"), "// auth\n");

  const winBin = join(f.root, "win-bin");
  const winRes = await syncCliShims({
    home: f.home,
    harnessDir: join(f.dir, "harness"),
    execPath: "C:\\Users\\wy\\AppData\\Local\\Programs\\Rubato\\Rubato.exe",
    platform: "win32",
    binDir: winBin,
  });
  assert.equal(winRes.written.length, 2);
  const winCmd = await readFile(join(winBin, "rubato-onboard.cmd"), "utf8");
  assert.match(winCmd, /set ELECTRON_RUN_AS_NODE=1/);
  assert.match(winCmd, /--preserve-symlinks --preserve-symlinks-main/);
  assert.match(winCmd, /Rubato\.exe/);
  assert.match(winCmd, /rubato-onboard\.mjs/);

  const macBin = join(f.root, "mac-bin");
  const macRes = await syncCliShims({
    home: f.home,
    harnessDir: join(f.dir, "harness"),
    execPath: "/Applications/Rubato.app/Contents/MacOS/Rubato",
    platform: "darwin",
    binDir: macBin,
  });
  assert.equal(macRes.written.length, 2);
  const macSh = await readFile(join(macBin, "rubato-onboard"), "utf8");
  assert.match(macSh, /ELECTRON_RUN_AS_NODE=1 exec/);
  assert.match(macSh, /rubato-onboard\.mjs/);
});

test("packagedRuntimeEnv populates PI_CODING_AGENT_DIR and preserves explicit profile overrides", async (t) => {
  const f = await bundle(t);
  const defaultPaths = resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources });
  const defaultEnv = packagedRuntimeEnv(defaultPaths);
  const expectedDefault = join(f.home, ".rubato-pi", "agent");
  assert.equal(defaultEnv.PI_CODING_AGENT_DIR, expectedDefault);
  assert.equal(defaultEnv.RUBATO_PI_CODING_AGENT_DIR, expectedDefault);

  const t3 = { RUBATO_T3_STATE_DIR: "state", RUBATO_T3_HOME: "home", T3CODE_HOME: "code", RUBATO_GUI_T3_HOME: "gui" };
  const customDir = join(f.root, "custom-agent");
  const customPaths = resolveRuntimePaths({
    env: { HOME: f.home, ...t3, RUBATO_PI_CODING_AGENT_DIR: customDir },
    resourcesPath: f.resources,
  });
  const customEnv = packagedRuntimeEnv(customPaths);
  for (const [key, value] of Object.entries(t3)) assert.equal(customEnv[key], value);
  assert.deepEqual(packagedRuntimeEnv({ mode: "dev" }, { env: t3 }), {});
  assert.equal(customEnv.PI_CODING_AGENT_DIR, resolve(customDir));
  assert.equal(customEnv.RUBATO_PI_CODING_AGENT_DIR, resolve(customDir));
  assert.ok(defaultEnv.PATH || defaultEnv.Path, "packagedRuntimeEnv must provide unified tool search PATH");
  assert.equal(resolveAgentDir({ HOME: f.home, RUBATO_PI_AGENT_DIR: customDir }), resolve(customDir));

  const winEnv = withStandardToolEnv(
    { USERPROFILE: "C:\\Users\\wy", PATH: "C:\\Old", Path: "C:\\Windows\\System32", PI_CODING_AGENT_DIR: "/stale/pi", RUBATO_PI_CODING_AGENT_DIR: "/canonical/rubato" },
    { platform: "win32", runAsNode: true, ensureAgentDir: true },
  );
  assert.equal(winEnv.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(winEnv.PATH, undefined);
  assert.ok(winEnv.Path.includes("C:\\Users\\wy\\.bun\\bin"));
  assert.ok(winEnv.Path.includes("C:\\Old"));
  assert.ok(winEnv.Path.includes("C:\\Windows\\System32"));
  assert.equal(winEnv.Path.includes("/opt/homebrew/bin"), false);
  assert.equal(winEnv.PI_CODING_AGENT_DIR, resolve("/canonical/rubato"));
  assert.equal(winEnv.RUBATO_PI_CODING_AGENT_DIR, resolve("/canonical/rubato"));

  const posixPath = buildToolSearchPath({ HOME: "/home/u", PATH: "/usr/bin:/bin" }, { platform: "darwin" });
  assert.equal(posixPath.pathKey, "PATH");
  assert.ok(posixPath.value.startsWith("/home/u/.bun/bin:"));
  assert.ok(posixPath.value.includes("/opt/homebrew/bin"));
});

test("Windows patch releases skip identical assets, refresh only changed skills and recover a stale receipt", async (t) => {
  const f = await bundle(t, { platform: "win32" });
  const source = join(f.dir, "harness");
  const install = async (version) => {
    await writeFile(join(source, ASSET_HASH_FILE), JSON.stringify(await bundledAssetHashes(source)));
    await writeFile(join(f.dir, "bundle.json"), JSON.stringify({ ...manifest, version, platform: "win32" }));
    return syncBundledAssets(resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources }), { platform: "win32" });
  };
  const current = join(f.home, ".rubato-pi", "bundle", "current");
  const receipt = join(current, "..", "installed.json");
  const prompt = join(current, "prompts", ".build", "lead.pi.md");
  const skill = (name) => join(f.home, ".agents", "skills", name, "SKILL.md");
  const identity = async (file) => {
    const { ino, mtimeNs } = await lstat(file, { bigint: true });
    return [ino, mtimeNs];
  };
  await install("1.0.0");
  const baseline = await Promise.all([current, prompt, skill("dispatching"), skill("model-guide")].map(identity));
  const patch = await install("1.0.1");
  assert.equal(patch.synced, false);
  assert.deepEqual(patch.links.linked, []);
  assert.deepEqual(await Promise.all([current, prompt, skill("dispatching"), skill("model-guide")].map(identity)), baseline);
  const oldReceipt = await readFile(receipt, "utf8");
  assert.equal(JSON.parse(oldReceipt).bundleVersion, "1.0.1");
  await writeFile(join(source, "skills", "dispatching", "SKILL.md"), "v2\n");
  assert.deepEqual((await install("1.0.2")).links.linked, ["dispatching"]);
  assert.equal(await readFile(skill("dispatching"), "utf8"), "v2\n");
  assert.deepEqual(await identity(skill("model-guide")), baseline[3]);
  assert.deepEqual(await identity(prompt), baseline[1]);
  // Power cut after switching current but before publishing installed.json; boot the prior build.
  await writeFile(receipt, oldReceipt);
  await writeFile(join(source, "skills", "dispatching", "SKILL.md"), "v1\n");
  assert.deepEqual((await install("1.0.1")).links.linked, ["dispatching"]);
  assert.equal(await readFile(skill("dispatching"), "utf8"), "v1\n");
  await writeFile(join(source, "prompts", ".build", "lead.pi.md"), "updated\n");
  assert.deepEqual((await install("1.0.3")).links.linked, []);
  assert.equal(await readFile(prompt, "utf8"), "updated\n");
});

test("identical CLI shims are left alone and a moved app refreshes the command", async (t) => {
  const f = await bundle(t);
  const options = { home: f.home, harnessDir: join(f.dir, "harness"), platform: "win32", execPath: "C:\\Rubato.exe" };
  await mkdir(join(options.harnessDir, "scripts"));
  await writeFile(join(options.harnessDir, "scripts", "rubato-auth.mjs"), "");
  const [shim] = (await syncCliShims(options)).written;
  const before = await lstat(shim, { bigint: true });
  assert.deepEqual((await syncCliShims(options)).written, []);
  assert.equal((await lstat(shim, { bigint: true })).mtimeNs, before.mtimeNs);
  assert.deepEqual((await syncCliShims({ ...options, execPath: "D:\\Rubato.exe" })).written, [shim]);
});

// Patch the real built-in bindings only for the duration of the operation;
// exercise directory swaps, receipt publication and skill copies together.
async function withAssetFaults(t, faults, run) {
  const { default: fs } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  for (const [name, fault] of Object.entries(faults)) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => fault(original, ...args));
  }
  syncBuiltinESMExports();
  try { await run(); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
}

test("Windows retries retirement and promotion, then finishes skills and shims despite locked retired copies", async (t) => {
  const f = await bundle(t, { platform: "win32" });
  const paths = resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources });
  const options = { platform: "win32" };
  await syncBundledAssets(paths, options);
  await mkdir(join(paths.harnessDir, "scripts"));
  await writeFile(join(paths.harnessDir, "scripts", "rubato-auth.mjs"), "");
  await writeFile(join(paths.harnessDir, "skills", "dispatching", "SKILL.md"), "v2");
  const next = { ...paths, manifest: { ...paths.manifest, version: "2.0.0" } };
  let retire = 0, promote = 0, locked = 0;
  await withAssetFaults(t, {
    async rename(original, from, to) {
      if (from === paths.synced.root && retire++ === 0) throw Object.assign(new Error(), { code: "EBUSY" });
      if (to === paths.synced.root && promote++ === 0) throw Object.assign(new Error(), { code: "EPERM" });
      return original(from, to);
    },
    async rm(original, path, opts) {
      if (!path.endsWith(".previous")) return original(path, opts);
      if (opts.maxRetries === 6 && opts.retryDelay === 100) locked++;
      throw Object.assign(new Error(), { code: "ENOTEMPTY" });
    },
  }, async () => {
    const result = await syncBundledAssets(next, options);
    assert.deepEqual([retire, promote, locked], [2, 2, 2]);
    assert.deepEqual(result.links.linked, ["dispatching"]);
    assert.equal(result.shims.written.length, 1);
    assert.equal((await syncBundledAssets(next, options)).synced, false);
  });
});

test("a failed asset promotion retries Windows rollback and preserves the original error and contents", async (t) => {
  const f = await bundle(t, { platform: "win32" });
  const paths = resolveRuntimePaths({ env: { HOME: f.home }, resourcesPath: f.resources });
  await syncBundledAssets(paths, { platform: "win32" });
  await writeFile(join(paths.harnessDir, "prompts", ".build", "lead.pi.md"), "new");
  let attempts = 0;
  await withAssetFaults(t, { async rename(original, from, to) {
    if (to === paths.synced.root) {
      if (!from.endsWith(".previous")) throw Object.assign(new Error("promotion failed"), { code: "ENOSPC" });
      if (++attempts === 1) throw Object.assign(new Error(), { code: "EACCES" });
    }
    return original(from, to);
  } }, async () => {
    const next = { ...paths, manifest: { ...paths.manifest, version: "2.0.0" } };
    await assert.rejects(syncBundledAssets(next, { platform: "win32" }), /promotion failed/);
    assert.equal(attempts, 2);
    assert.equal(await readFile(join(paths.synced.promptsDir, ".build", "lead.pi.md"), "utf8"), "lead prompt\n");
  });
});
