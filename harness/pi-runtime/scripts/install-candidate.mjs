import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { stageAndPublishInstall, withInstallLock } from "./install-transaction.mjs";
import { lockPublishedPayload, removeTree } from "./payload-lock.mjs";
import { changedInputs, describeSourceInputs, inputFingerprint, snapshotFingerprint, snapshotSources } from "./source-fingerprint.mjs";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const defaultSourceRoot = resolve(here, "..");
const INSTALL_RECEIPT = "rubato-install.json";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function requireNodeEngine() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (!((major === 24 && minor >= 15) || major >= 26)) {
    throw new Error(`Candidate install requires Node ^24.15 || >=26, got ${process.version}`);
  }
}

function requireAbsolute(path, label) {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error(`${label} requires an absolute path`);
  return resolve(path);
}

function npmCli(execPath = process.execPath) {
  return join(dirname(execPath), process.platform === "win32" ? "npm.cmd" : "npm");
}

/** Node 20+ on Windows rejects execFile of `.cmd` without a shell (spawn EINVAL). */
function runNpm(execPath, args, options) {
  if (process.platform === "win32") {
    return run(
      execPath,
      [join(dirname(execPath), "node_modules", "npm", "bin", "npm-cli.js"), ...args],
      options,
    );
  }
  return run(npmCli(execPath), args, options);
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.NODE_OPTIONS;
  delete env.NODE_COMPILE_CACHE;
  return env;
}

/** Prefer a trash move when recursive delete is blocked by a local wrapper. */
export async function retirePath(path, { trashRoot } = {}) {
  try {
    // removeTree clears Darwin's user-immutable flag when that is what blocks
    // the delete. Without it every retired engine fails here and lands in the
    // fallback below, which nothing ever revisits.
    await removeTree(path);
    return { method: "rm", path };
  } catch (error) {
    // A fresh mkdtemp per failure mints a trash root that nothing ever
    // revisits, so the fallback leaked exactly when it was needed. Keep one
    // stable root instead; scripts/sweep-scratch.mjs collects it.
    const trash = trashRoot ?? join(tmpdir(), "rubato-isolated-trash");
    await mkdir(trash, { recursive: true });
    const dest = join(trash, `${Date.now()}-${process.pid}-${basename(path)}`);
    await rename(path, dest);
    return { method: "trash", path, trash: dest, error: error instanceof Error ? error.message : String(error) };
  }
}

async function pathExists(path) {
  return lstat(path).then(() => true, (error) => { if (error.code === "ENOENT") return false; throw error; });
}

function previousDir(outputRoot) {
  return `${outputRoot}.previous`;
}

async function npmCi({ sourceRoot, npmRoot, execPath = process.execPath }) {
  // Status/build-check can load this module before standalone dependencies exist.
  const { resolvePiRuntime } = await import("../resolve-runtime.mjs");
  const { validatePiInstall } = await import("../validate-install.mjs");
  await copyFile(join(sourceRoot, "package.json"), join(npmRoot, "package.json"));
  await copyFile(join(sourceRoot, "package-lock.json"), join(npmRoot, "package-lock.json"));
  const lockBefore = sha256(await readFile(join(npmRoot, "package-lock.json")));
  const result = await runNpm(execPath, ["ci", "--workspaces=false", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: npmRoot,
    env: cleanEnv(),
    timeout: 300_000,
    maxBuffer: 12 * 1024 * 1024,
  });
  const lockAfter = sha256(await readFile(join(npmRoot, "package-lock.json")));
  if (lockBefore !== lockAfter) throw new Error("npm ci mutated the pinned lock");
  const runtime = resolvePiRuntime({ root: npmRoot });
  const validated = await validatePiInstall(runtime);
  return {
    runtime,
    validated,
    lockSha256: lockAfter,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

async function requiredFeatures() {
  const { CANDIDATE_FEATURE_NAMES } = await import("../features/rubato-components/candidate-main.mjs");
  return [...CANDIDATE_FEATURE_NAMES, "rubato-components"];
}

// Which repo files one build consumed: modules the build process resolved while it
// ran (the feature catalog and every patch module it imports), files the stage
// copied by sourcePath, and Bun's own bundle inputs from the component receipt.
function recordResolvedModules() {
  const urls = new Set();
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (result?.url?.startsWith("file:")) urls.add(result.url);
      return result;
    },
  });
  let active = true;
  return {
    stop() { if (active) { active = false; hooks.deregister(); } },
    paths: () => [...urls].map((url) => fileURLToPath(url)),
  };
}

async function candidateSourceInputs(repo, stagingRoot, resolvedModules) {
  const { loadPiFeatures } = await import("../feature-catalog.mjs");
  const { CANDIDATE_FEATURE_NAMES } = await import("../features/rubato-components/candidate-main.mjs");
  const staged = (await loadPiFeatures(CANDIDATE_FEATURE_NAMES)).flatMap((feature) => (feature.files ?? []).map((file) => file.sourcePath));
  const build = JSON.parse(await readFile(join(stagingRoot, "rubato-features/rubato-components/rubato-build.json"), "utf8"));
  const bundled = [...(build.sources ?? []).map((source) => source.path), ...(build.assets ?? []).map((asset) => asset.source)]
    .filter((path) => typeof path === "string" && !path.startsWith("generated:"));
  return describeSourceInputs(repo, [...resolvedModules, ...staged, ...bundled]);
}

async function writeInstallReceipt(outputRoot, receipt) {
  await writeFile(join(outputRoot, INSTALL_RECEIPT), `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o644 });
}

async function stageCandidate({ sourceRoot, npmRoot, outputRoot, bunExecutable, repoRoot }) {
  const { buildRubatoCandidate } = await import("../build-candidate.mjs");
  const { validateCandidateIsolation } = await import("../validate-install.mjs");
  const staged = await buildRubatoCandidate({
    sourceRoot: npmRoot,
    outputRoot,
    repoRoot,
    bunExecutable,
  });
  const required = await requiredFeatures();
  const isolation = await validateCandidateIsolation(staged.runtime, { requiredFeatures: required });
  const missing = required.filter((name) => !staged.receipt.features.includes(name));
  if (missing.length > 0) throw new Error(`Staged candidate is missing CANDIDATE_FEATURE_NAMES: ${missing.join(", ")}`);
  return { staged, isolation };
}

/** Build a fresh candidate first; publish it only after validation succeeds.
 * Does not switch the launcher marker or touch auth/session files.
 */
export async function installRubatoCandidate({
  outputRoot,
  sourceRoot = defaultSourceRoot,
  repoRoot,
  bunExecutable,
  execPath = process.execPath,
  mode = "install",
} = {}) {
  requireNodeEngine();
  const dest = requireAbsolute(outputRoot, "Candidate install");
  const source = requireAbsolute(sourceRoot, "Candidate source");
  const repo = requireAbsolute(repoRoot ?? resolve(defaultSourceRoot, "../.."), "Candidate repository");
  const result = await stageAndPublishInstall(dest, {
    mode,
    retire: retirePath,
    async build(stagingRoot, currentRoot) {
      let previous = null;
      if (currentRoot) {
        const priorBytes = await readFile(join(currentRoot, INSTALL_RECEIPT));
        const prior = JSON.parse(priorBytes);
        previous = {
          dir: previousDir(dest), installSha256: sha256(priorBytes),
          lockSha256: prior.hashes?.lock, stockVersion: prior.stockVersion, features: prior.features,
        };
      }
      const snapshot = await snapshotSources(repo);
      const npmRoot = await mkdtemp(join(tmpdir(), "rubato-candidate-npmci-"));
      const resolved = recordResolvedModules();
      try {
        const ci = await npmCi({ sourceRoot: source, npmRoot, execPath });
        const { staged, isolation } = await stageCandidate({ sourceRoot: source, npmRoot, outputRoot: stagingRoot, bunExecutable, repoRoot: repo });
        resolved.stop();
        const stageBytes = await readFile(join(stagingRoot, "rubato-pi-stage.json"));
        // Only what this build read decides whether the sources moved under it. Another
        // session editing a skill or a test while the engine builds is not a reason to
        // throw the build away; an edit to anything it read still is.
        const sourceInputs = await candidateSourceInputs(repo, stagingRoot, resolved.paths());
        const sourceSha256 = snapshotFingerprint(snapshot, sourceInputs);
        if (await inputFingerprint(repo, sourceInputs) !== sourceSha256) {
          const changed = await changedInputs(repo, snapshot, sourceInputs);
          throw new Error(`Candidate sources changed during build; current install was not replaced (${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", …" : ""})`);
        }
        const receipt = {
          version: 1, state: "ready", mode: "isolated-candidate", fullRubatoParity: false,
          stockVersion: staged.receipt.stockVersion,
          node: { version: process.version, execPath },
          features: staged.receipt.features,
          candidateEntry: "rubato-features/rubato-components/candidate-main.mjs",
          sourceSha256, sourceInputs,
          hashes: {
            package: staged.receipt.packageSha256, lock: staged.receipt.lockSha256,
            stageReceipt: sha256(stageBytes), npmLock: ci.lockSha256,
          },
          npmCi: {
            lockSha256: ci.lockSha256,
            directDependencies: ci.validated.directDependencies.map(({ name, version, integrity }) => ({ name, version, integrity })),
            stockPackages: ci.validated.packages.map(({ name, version, integrity }) => ({ name, version, integrity })),
          },
          senpiPty: isolation.senpiPty, previous, installedAt: new Date().toISOString(),
        };
        await writeInstallReceipt(stagingRoot, receipt);
        return { root: dest, receipt, staged, previous };
      } finally {
        resolved.stop();
        await retirePath(npmRoot);
      }
    },
  });
  // Lock only after the directory rename. The staging tree is deleted on
  // failure, and an immutable file would make that cleanup throw.
  await lockPublishedPayload(dest);
  // stagePiRuntime's return value contains absolute paths. Rebind those public
  // paths after the relocatable installation has been renamed into place.
  const { resolvePiRuntime } = await import("../resolve-runtime.mjs");
  return { ...result, staged: { ...result.staged, root: dest,
    runtime: resolvePiRuntime({ root: dest }), candidateEntry: join(dest, result.receipt.candidateEntry) } };
}

export async function updateRubatoCandidate(options) {
  return installRubatoCandidate({ ...options, mode: "update" });
}

export async function rollbackRubatoCandidate({ outputRoot } = {}) {
  const dest = requireAbsolute(outputRoot, "Candidate rollback");
  return withInstallLock(dest, async () => {
    const snapshot = previousDir(dest);
    if (!await pathExists(snapshot)) throw new Error("Candidate rollback requires a previous snapshot next to the install");
    // Validate before moving the currently working directory out of the way.
    const receipt = JSON.parse(await readFile(join(snapshot, INSTALL_RECEIPT), "utf8"));
    if (receipt.state !== "ready") throw new Error("Previous candidate is not ready");
    const discard = `${dest}.discard-${Date.now()}`;
    const present = await pathExists(dest);
    if (present) await rename(dest, discard);
    try {
      await rename(snapshot, dest);
    } catch (error) {
      if (present) await rename(discard, dest);
      throw error;
    }
    return { root: dest, receipt, discarded: present ? discard : null };
  });
}

export async function chmodSenpiTraps(trapRoot) {
  const names = ["senpi", "senpi-ai", "senpi-codemode", "senpi-tui"];
  const created = [];
  for (const name of names) {
    const dir = join(trapRoot, "node_modules", "@code-yeongyu", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), `${JSON.stringify({ name: `@code-yeongyu/${name}`, version: "0.0.0-unreadable-trap", type: "module", exports: { ".": "./index.js" } })}\n`);
    await writeFile(join(dir, "index.js"), "throw new Error(\"Senpi app package must not load from an isolated candidate\");\n");
    await chmod(dir, 0o000);
    created.push(dir);
  }
  return created;
}

export async function chmodRestoreTraps(dirs) {
  for (const dir of dirs ?? []) {
    await chmod(dir, 0o755).catch(() => {});
  }
}

function parseArgs(argv) {
  let outputRoot;
  let sourceRoot;
  let mode = "install";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--output") outputRoot = argv[++i];
    else if (arg === "--source") sourceRoot = argv[++i];
    else if (arg === "--update") mode = "update";
    else if (arg === "--rollback") mode = "rollback";
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!outputRoot) throw new Error("Usage: node scripts/install-candidate.mjs --output /absolute/dir [--update|--rollback]");
  return { outputRoot, sourceRoot, mode };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outputRoot, sourceRoot, mode } = parseArgs(process.argv.slice(2));
  const run = () => mode === "rollback"
    ? rollbackRubatoCandidate({ outputRoot })
    : installRubatoCandidate({ outputRoot, sourceRoot, mode });
  // Writing the install the profile engine runs restarts that engine onto it
  // (harness/scripts/replace-live-engine.mjs). Any other output dir is a scratch candidate.
  const runInstall = (async () => {
    const { resolveLaunchEngine } = await import("../../rubato-pi/src/engine-selection.mjs");
    if (resolve(outputRoot) !== resolve(resolveLaunchEngine({ env: process.env }).root)) return run();
    const { replaceLiveEngine, HOSTED_EXIT, APP_OWNED_EXIT } = await import("../../scripts/replace-live-engine.mjs");
    let result;
    const code = await replaceLiveEngine({ replace: async () => { result = await run(); } });
    if (code === HOSTED_EXIT || code === APP_OWNED_EXIT) throw new Error("live engine install left unchanged");
    if (code !== 0) process.exitCode = code;
    return result;
  })();
  runInstall.then((result) => {
    process.stdout.write(`${JSON.stringify({
      root: result.root, node: result.receipt.node, stockVersion: result.receipt.stockVersion,
      features: result.receipt.features, hashes: result.receipt.hashes,
      candidateEntry: result.receipt.candidateEntry, previous: result.receipt.previous ?? null,
      discarded: result.discarded,
    }, null, 2)}\n`);
  }).catch((error) => { console.error(error); process.exitCode = 1; });
}
