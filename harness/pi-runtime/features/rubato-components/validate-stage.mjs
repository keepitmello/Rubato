import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { setImmediate } from "node:timers/promises";

const factoryHooks = ["dist/main.js", "dist/main.d.ts", "dist/core/agent-session-services.js", "dist/core/agent-session-services.d.ts"];
const codingPackage = "node_modules/@earendil-works/pi-coding-agent/";

// This stage also runs standalone before the harness is available. Limit live
// buffers, yield to the lock heartbeat and drain all reads before reporting the
// first error in manifest order (the caller may start repairing the stage).
export async function validateInBatches(entries, validate, profile = process.env.RUBATO_PERF_PROFILE) {
  const small = profile === "constrained" ||
    (profile !== "normal" && (totalmem() <= 8 * 1024 ** 3 || availableParallelism() <= 4));
  const width = small ? 2 : 4;
  for (let i = 0; i < entries.length; i += width) {
    if (i) await setImmediate();
    const results = await Promise.allSettled(entries.slice(i, i + width).map(async entry => validate(entry)));
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}

// This also runs without the desktop or a harness checkout. A generation may
// reference only the fixed roots in the sibling committed store. Never trust
// an absolute path or an extra mount supplied by the generation receipt.
const packRoots = {
  deps: ["node_modules", "harness/pi-server/node_modules", "harness/companion/call-agent/node_modules",
    "packages/rubato-config-core/node_modules", "harness/companion/call-agent/vendor"],
  "engine-deps": ["engine/pi/node_modules"],
  assets: ["harness/skills", "harness/prompts"],
  app: [],
};
async function validateMountedStage(root) {
  const generation = join(root, "../..");
  const marker = join(generation, ".rubato-bundle-ready.json");
  if (!existsSync(marker)) return;
  const ready = JSON.parse(await readFile(marker, "utf8"));
  if (ready?.schema !== 2) return;
  const m = ready.manifest;
  const kinds = Object.keys(packRoots);
  if (m?.schema !== 2 || m.platform !== "win32" || m.arch !== "x64" || typeof m.nodeAbi !== "string" || !/^\d+$/.test(m.nodeAbi) ||
      !Array.isArray(m.packs) || m.packs.length !== kinds.length || typeof ready.mounted !== "boolean" ||
      kinds.some((kind, i) => m.packs[i]?.kind !== kind || !/^[a-f0-9]{64}$/.test(m.packs[i].sha256) ||
        JSON.stringify(m.packs[i].mountPoints) !== JSON.stringify(packRoots[kind]))) {
    throw new Error("Invalid candidate stage pack manifest");
  }
  const digest = createHash("sha256").update(JSON.stringify([2, m.platform, m.arch, m.nodeAbi, m.version, m.commit,
    m.stageSha256, m.packs.map(p => [p.kind, p.sha256, p.archiveBytes, p.fileCount, p.unpackedBytes])])).digest("hex");
  if (digest !== ready.sha256 || m.sha256 !== digest || basename(generation) !== `v2-${digest.slice(0, 12)}` ||
      basename(dirname(generation)) !== "rt" || relative(join(generation, "engine/pi"), root) ||
      createHash("sha256").update(await readFile(join(root, "rubato-pi-stage.json"))).digest("hex") !== m.stageSha256) {
    throw new Error("Candidate stage generation digest mismatch");
  }
  const store = join(generation, "../../packs");
  const mounts = {};
  for (const { kind, sha256 } of m.packs) {
    if (kind === "app") continue;
    const dir = join(store, `${kind}-${sha256.slice(0, 12)}`);
    if (ready.mounted) {
      const committed = JSON.parse(await readFile(join(dir, ".rubato-pack-ready.json"), "utf8"));
      if (relative(dir, await realpath(dir)) || committed.schema !== 2 || committed.kind !== kind || committed.sha256 !== sha256 ||
          committed.nodeAbi !== m.nodeAbi || committed.arch !== m.arch || committed.platform !== m.platform) {
        throw new Error(`Invalid candidate stage pack: ${kind}`);
      }
    }
    for (const point of packRoots[kind]) {
      const at = join(generation, point);
      const target = ready.mounted ? join(dir, point) : at;
      if (relative(target, await realpath(at))) throw new Error(`Candidate stage payload escaped runtime: ${point}`);
      if (ready.mounted) mounts[point] = target;
    }
  }
  if (JSON.stringify(ready.mounts) !== JSON.stringify(mounts)) throw new Error("Invalid candidate stage mount map");
  return { modules: mounts["engine/pi/node_modules"], mounts, manifest: m };
}

/** Detect incomplete/stale selected payloads before importing stock main. This
 * validates the local build receipt, not an externally signed trust chain.
 */
export async function validateCandidateStage(root, receipt) {
  if (!Array.isArray(receipt.files) || !Array.isArray(receipt.addedFiles) || !Array.isArray(receipt.binShims)) {
    throw new Error("Candidate stage is missing its payload records");
  }
  for (const path of factoryHooks) {
    const record = receipt.files.find((entry) => entry.path === `${codingPackage}${path}`);
    if (!record?.patches?.includes(`runtime-factories/${path}`)) {
      throw new Error(`Candidate stage is missing required factory hook: ${path}`);
    }
  }
  const canonicalRoot = await realpath(root);
  const mounted = await validateMountedStage(canonicalRoot);
  if (receipt.deployed !== undefined) {
    // The original factory records describe compiler inputs. Only deployed
    // output bytes are executable. The signed pack manifest pins this receipt.
    const { schema, files } = receipt.deployed ?? {};
    // Derive the trust boundary from the caller's slot, not a redirected pi root.
    const generation = await realpath(join(root, "../.."));
    if (relative(join(generation, "engine/pi"), canonicalRoot)) throw new Error("Candidate stage payload escaped runtime: engine/pi");
    const receiptFile = join(canonicalRoot, "rubato-pi-stage.json");
    if (schema !== 2 || !Array.isArray(files) || !files.length ||
        (mounted && files.length + 1 !== mounted.manifest.fileCount) ||
        relative(receiptFile, await realpath(receiptFile))) throw new Error("Invalid deployed stage seal");
    const bytes = await readFile(receiptFile);
    if (JSON.stringify(receipt) !== JSON.stringify(JSON.parse(bytes))) throw new Error("Candidate stage receipt mismatch");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const seen = new Set();
    await validateInBatches(files, async entry => {
      const path = entry?.path;
      if (typeof path !== "string" || /[:\\\0]/.test(path) || path.split("/").some(p => !p || p === "." || p === "..") ||
          seen.has(path) || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error(`Invalid deployed stage path: ${path}`);
      seen.add(path);
      const mount = Object.keys(mounted?.mounts ?? {}).find(key => path.startsWith(`${key}/`));
      const expected = mount ? join(mounted.mounts[mount], path.slice(mount.length + 1)) : join(generation, path);
      const resolved = await realpath(join(generation, path));
      if (relative(expected, resolved)) throw new Error(`Candidate stage payload escaped runtime: ${path}`);
      let data = await readFile(resolved);
      if (path === "engine/pi/rubato-install.json") {
        const install = JSON.parse(data);
        if (install.hashes?.stageReceipt !== digest) throw new Error("Candidate stage install digest mismatch");
        install.hashes.stageReceipt = "";
        data = JSON.stringify(install);
      }
      if (createHash("sha256").update(data).digest("hex") !== entry.sha256) throw new Error(`Candidate stage payload hash mismatch: ${path}`);
    });
    for (const key of ["engine/pi/rubato-install.json", "engine/pi/rubato-features/rubato-components/bootstrap.mjs", "bundle.json"]) {
      if (!seen.has(key)) throw new Error(`Missing deployed stage output: ${key}`);
    }
    return;
  }
  // Packaged desktop apps sign native binaries (.node/.dylib/.dll/.exe) after staging
  // (macOS codesign / Windows signtool), sealing the whole bundle via CodeResources/Authenticode.
  const isPackagedBundle = existsSync(join(canonicalRoot, "..", "..", "bundle.json"));
  const NATIVE_BINARY_RE = /\.(?:node|dylib|dll|exe)$/i;
  const entries = [
    { path: "package.json", sha256: receipt.packageSha256 },
    { path: "package-lock.json", sha256: receipt.lockSha256 },
    ...receipt.files.map((entry) => ({ path: entry.path, sha256: entry.after })),
    ...receipt.addedFiles,
    ...receipt.binShims,
  ];
  const seen = new Set();
  await validateInBatches(entries, async entry => {
    const path = entry?.path;
    if (typeof path !== "string" || !path || isAbsolute(path) || path.split(/[\\/]/).includes("..") ||
        seen.has(path) || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error(`Invalid candidate stage payload record: ${String(path)}`);
    }
    seen.add(path);
    const resolved = await realpath(join(canonicalRoot, path));
    const owner = mounted?.modules && path.startsWith("node_modules/") ? mounted.modules : canonicalRoot;
    const location = relative(owner, resolved);
    if (!location || location === ".." || location.startsWith(`..${sep}`) || isAbsolute(location) || !(await stat(resolved)).isFile()) {
      throw new Error(`Candidate stage payload escaped runtime: ${path}`);
    }
    const bytes = await readFile(resolved);
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== entry.sha256) {
      if (!mounted && isPackagedBundle && NATIVE_BINARY_RE.test(path) && bytes.length > 0) return;
      throw new Error(`Candidate stage payload hash mismatch: ${path}`);
    }
  });
}
