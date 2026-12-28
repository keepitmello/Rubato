#!/usr/bin/env node
// Stages Resources/rubato/ for packaged desktop builds (darwin-arm64, win32-x64).
//
// Bundle layout contract (shared with runtime-owner):
//   bundle.json                  { version, commit, t3Commit, platform, arch, builtAt }
//   library.json                 Release-matched articles for rubato_guide
//   engine/pi/                   prebuilt Pi engine (rubato-install.json; stripped of maps, tests, wrong-platform prebuilds)
//   engine/plugin/               prebuilt Rubato runtime plugin
//   harness/pi-server/
//   harness/rubato-pi/
//   harness/t3-integration/src/
//   harness/prompts/             built .build/ prompts + runtime prompt pieces (no evals/)
//   harness/skills/
//   harness/companion/
//   (+ full transitive local import closure & path-loaded runtime modules)

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { builtinModules, createRequire } from "node:module";
import { existsSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CALL_VENDOR, callAssets } from "./call-runtime.mjs";
import { collapsePureJsPackages } from "./collapse-windows-packages.mjs";
import { buildPromptsInto } from "../../prompts/manifest.mjs";
import { ASSET_HASH_FILE, bundledAssetHashes } from "../../rubato-pi/src/runtime-paths.mjs";
import { buildLibrary } from "../../scripts/library.mjs";

export { buildPromptsInto };

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(HERE, "../../..");

export const SUPPORTED_TARGETS = new Set(["darwin-arm64", "win32-x64"]);

/**
 * Normalize target strings like "mac-arm64", "darwin-arm64", "win-x64", "win32-x64"
 * into canonical Node platform/arch tuples.
 */
export function parseTarget(rawTarget) {
  const normalized = String(rawTarget || `${process.platform}-${process.arch}`).trim().toLowerCase();
  const [rawPlatform, rawArch] = normalized.split("-");
  const platform = rawPlatform === "mac" ? "darwin" : rawPlatform === "win" ? "win32" : rawPlatform;
  const arch = rawArch;
  const key = `${platform}-${arch}`;
  if (!SUPPORTED_TARGETS.has(key)) {
    throw new Error(`Unsupported target "${rawTarget}". Supported targets: ${[...SUPPORTED_TARGETS].join(", ")}`);
  }
  return { platform, arch, key };
}

const TEST_DIR_NAMES = new Set(["test", "tests", "__tests__", "__mocks__", "evals", "fixtures", ".git", ".github", ".venv", "__pycache__", ".pytest_cache"]);
const NODE_MODULES_STRIP_DIRS = new Set(["test", "tests", "__tests__", "__mocks__", "fixtures", "example", "examples", "docs", "doc", "coverage", ".github", ".vscode"]);
const NODE_MODULES_STRIP_EXT_RE = /\.(?:md|markdown|scss|sass|less|h|hpp|cc|cpp|ts|tsx|mts|cts|tsbuildinfo|gyp|gypi|flow)$/i;
const NODE_MODULES_STRIP_NAME_RE = /^(?:\.eslintrc.*|\.prettierrc.*|\.nycrc.*|\.npmignore|\.editorconfig|Makefile|CMakeLists\.txt|tsconfig(?:\.[^.]+)?\.json)$/i;
const LICENSE_FILE_RE = /^(?:license|licence|notice)/i;
/** Packages patched in-place by sub-package postinstall (e.g. pi-server Windows IPC) must not be deduped to root. */
const DEDUPE_PROTECTED_PREFIXES = ["@earendil-works/"];
const DEDUPE_PROTECTED_PACKAGES = new Set(["@earendil-works/pi-client", "@earendil-works/pi-server"]);
const DEDUPE_SUB_NODE_MODULES = [
  "engine/pi/node_modules",
  "harness/pi-server/node_modules",
  "harness/companion/call-agent/node_modules",
];
const DEV_ONLY_SCRIPT_NAMES = new Set(["measurement-rpc-smoke.mjs", "aside-cursor-cache-probe.mjs"]);
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const SOURCE_MAP_RE = /\.map$/i;
const DEV_ONLY_FILE_RE = /\.d\.[cm]?ts$/i;
const PREBUILD_SEGMENT_RE = /(?:^|\/)prebuilds\/(darwin|linux|win32|freebsd|android)-([a-z0-9_+]+)(?:\/|$)/i;
const VENDOR_RIPGREP_RE = /(?:^|\/)vendor\/ripgrep\/(arm64|x64)-(darwin|linux|win32)(?:\/|$)/i;
const PLATFORM_PKG_RE = /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+-(darwin|linux|win32|freebsd|android)-(arm64|x64|ia32|arm|s390x|ppc64)(?:-gnu|-musl|-msvc)?(?:\/|$)/i;
const ONNX_RUNTIME_BIN_RE = /(?:^|\/)onnxruntime-node\/bin\/napi-v\d+\/(darwin|linux|win32)\/(arm64|x64|ia32|arm)(?:\/|$)/i;

/**
 * Decide whether a relative POSIX path inside the staged bundle should be stripped
 * for the target platform/arch.
 */
export function shouldStripPath(relativePosixPath, targetPlatform, targetArch) {
  const rel = relativePosixPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!rel) return false;
  const segments = rel.split("/");
  const base = segments[segments.length - 1];

  if (base === ".DS_Store" || base === "Thumbs.db") return true;
  if (DEV_ONLY_SCRIPT_NAMES.has(base)) return true;
  if (rel === "harness/companion/skills/prompting-principles" || rel.startsWith("harness/companion/skills/prompting-principles/")) return true;
  if (SOURCE_MAP_RE.test(base)) return true;
  if (TEST_FILE_RE.test(base)) return true;
  if (DEV_ONLY_FILE_RE.test(base)) return true;

  const nmIndex = segments.indexOf("node_modules");
  const repoSegments = nmIndex === -1 ? segments : segments.slice(0, nmIndex);
  for (const seg of repoSegments) {
    if (TEST_DIR_NAMES.has(seg)) return true;
  }
  if (nmIndex !== -1) {
    const afterNm = segments.slice(nmIndex + 1);
    if (afterNm[0] === "@typescript" && /^typescript-/.test(afterNm[1] ?? "")) return true;
    // Folder names are only docs/tests directly under a package root (node_modules/<pkg>/docs/…).
    // Deeper down they can be runtime code: yaml keeps its Document class in dist/doc/, and
    // stripping it at any depth shipped v0.1.5/v0.1.6 with no working model catalogue.
    const lastNm = segments.lastIndexOf("node_modules");
    const inPkg = segments.slice(lastNm + 1);
    if (inPkg[0] === ".bin") return true;
    const pkgLen = inPkg[0]?.startsWith("@") ? 2 : 1;
    if (inPkg.length > pkgLen + 1 && NODE_MODULES_STRIP_DIRS.has(inPkg[pkgLen])) return true;
    if (!LICENSE_FILE_RE.test(base) && (NODE_MODULES_STRIP_EXT_RE.test(base) || NODE_MODULES_STRIP_NAME_RE.test(base))) {
      return true;
    }
  }

  // Check prebuilds/<platform>-<arch> directories (e.g. prebuilds/linux-x64, prebuilds/darwin-arm64+x64)
  const prebuildMatch = rel.match(PREBUILD_SEGMENT_RE);
  if (prebuildMatch) {
    const plat = prebuildMatch[1].toLowerCase();
    const arches = prebuildMatch[2].toLowerCase().split("+");
    if (plat !== targetPlatform || !arches.includes(targetArch)) {
      return true;
    }
  }

  // Check vendored multi-platform ripgrep folders (e.g. vendor/ripgrep/x64-linux)
  const ripgrepMatch = rel.match(VENDOR_RIPGREP_RE);
  if (ripgrepMatch) {
    const arch = ripgrepMatch[1].toLowerCase();
    const plat = ripgrepMatch[2].toLowerCase();
    if (plat !== targetPlatform || arch !== targetArch) {
      return true;
    }
  }

  // Check platform-specific optional native npm packages (e.g. @esbuild/linux-x64, foo-win32-x64)
  const pkgMatch = rel.match(PLATFORM_PKG_RE);
  if (pkgMatch) {
    const plat = pkgMatch[1].toLowerCase();
    const arch = pkgMatch[2].toLowerCase();
    if (plat !== targetPlatform || arch !== targetArch) {
      return true;
    }
  }

  // Check onnxruntime-node multi-platform native binaries (bin/napi-v6/<platform>/<arch>/)
  const onnxMatch = rel.match(ONNX_RUNTIME_BIN_RE);
  if (onnxMatch) {
    const plat = onnxMatch[1].toLowerCase();
    const arch = onnxMatch[2].toLowerCase();
    if (plat !== targetPlatform || arch !== targetArch) {
      return true;
    }
  }

  // Strip wrong-platform compiled native binaries by extension
  const lowerBase = base.toLowerCase();
  if (targetPlatform === "linux") {
    if (
      lowerBase.endsWith(".dylib") ||
      lowerBase.endsWith(".dll") ||
      lowerBase.endsWith(".exe") ||
      lowerBase.endsWith(".pdb") ||
      lowerBase.endsWith(".lib")
    ) {
      return true;
    }
  }
  if (targetPlatform === "darwin") {
    if (
      lowerBase.endsWith(".dll") ||
      lowerBase.endsWith(".exe") ||
      lowerBase.endsWith(".pdb") ||
      lowerBase.endsWith(".lib") ||
      lowerBase.endsWith(".so") ||
      /\.so\.[0-9.]+$/.test(lowerBase)
    ) {
      return true;
    }
  } else if (targetPlatform === "win32") {
    if (
      lowerBase.endsWith(".dylib") ||
      lowerBase.endsWith(".pdb") ||
      lowerBase.endsWith(".so") ||
      /\.so\.[0-9.]+$/.test(lowerBase)
    ) {
      return true;
    }
  }

  return false;
}

const RELATIVE_IMPORT_RE = /(?:require\(\s*|\bfrom\s+|\bimport\(\s*|\bimport\s+)["'](\.{1,2}\/[^"'\n]+)["']/g;
const IMPORT_SUFFIXES = ["", ".js", ".cjs", ".mjs", ".json", ".node", "/index.js", "/index.cjs", "/index.mjs", "/index.json"];

/**
 * Relative imports in kept node_modules JavaScript that point at a file the strip rules remove.
 * `rootDir` is a staged bundle (targets already gone) or an installed tree (targets still there);
 * either way a hit means shouldStripPath() would ship a package that cannot load.
 * Returns ["<importer> -> <specifier>", …] with bundle-relative POSIX importer paths.
 */
export async function findStrippedImportTargets(rootDir, targetPlatform, targetArch, { protectedPaths = null } = {}) {
  const hits = [];
  const walk = async (absDir, rel) => {
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(absDir, entry.name);
      if (entry.isDirectory()) { await walk(full, childRel); continue; }
      if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name) || !childRel.split("/").includes("node_modules")) continue;
      if (shouldStripPath(childRel, targetPlatform, targetArch)) continue;
      const info = await stat(full).catch(() => null);
      if (!info || info.size > 4_000_000) continue;
      const source = await readFile(full, "utf8").catch(() => "");
      for (const match of source.matchAll(RELATIVE_IMPORT_RE)) {
        const spec = match[1];
        // JSDoc `import('../types/x.d.ts')` is a type reference, not a runtime load.
        if (spec.includes("${") || spec.includes("*") || /\.d\.[cm]?ts$|\.tsx?$/.test(spec)) continue;
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(childRel), spec));
        if (base.startsWith("..")) continue;
        const candidates = IMPORT_SUFFIXES.map((suffix) => base + suffix);
        const existing = candidates.find((candidate) => existsSync(path.join(rootDir, candidate)));
        const stripped = existing
          ? !protectedPaths?.has(existing) && shouldStripPath(existing, targetPlatform, targetArch)
          : candidates.some((candidate) => shouldStripPath(candidate, targetPlatform, targetArch));
        const hit = `${childRel} -> ${spec}`;
        if (stripped && !hits.includes(hit)) hits.push(hit);
      }
    }
  };
  await walk(rootDir, "");
  return hits;
}

async function readPackageMeta(pkgDir) {
  try {
    const raw = await readFile(path.join(pkgDir, "package.json"), "utf8");
    const pkg = JSON.parse(raw);
    if (typeof pkg?.name !== "string" || typeof pkg?.version !== "string") return null;
    const deps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ];
    return { name: pkg.name, version: pkg.version, deps };
  } catch {
    return null;
  }
}

async function countTree(dir) {
  let files = 0;
  let bytes = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = await countTree(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => null);
      if (info) {
        files += 1;
        bytes += info.size;
      }
    }
  }
  return { files, bytes };
}

// A shrinkwrapped package can install private JS leaves even when the next
// Node lookup would find the same bytes. Compare the *nearest* copy, not
// necessarily the root: e.g. engine/pi can shadow the root's typebox.
async function identicalJsTree(local, fallback) {
  const entries = await readdir(local, { withFileTypes: true });
  const other = new Map((await readdir(fallback, { withFileTypes: true })).map((item) => [item.name, item]));
  if (entries.length !== other.size) return false;
  for (const entry of entries) {
    const peer = other.get(entry.name);
    const a = path.join(local, entry.name), b = path.join(fallback, entry.name);
    if (entry.name === "node_modules" || /\.(?:node|dll|exe|wasm)$/i.test(entry.name)) return false;
    if (entry.isDirectory() && peer?.isDirectory()) {
      if (!await identicalJsTree(a, b)) return false;
    } else if (!entry.isFile() || !peer?.isFile() || !(await readFile(a)).equals(await readFile(b))) return false;
  }
  return true;
}

/**
 * Removes packages inside sub-package node_modules (engine/pi, pi-server, call-agent) when an
 * identical name+version already exists in Resources/rubato/node_modules, relying on standard
 * Node upward module resolution. Skips packages that are patched (@earendil-works/*), sealed by
 * rubato-pi-stage.json, carry nested node_modules, or depend on a sub-package version that does
 * not match Resources/rubato/node_modules.
 */
export async function dedupeSubNodeModules(resolvedOutput, stats = null, protectedPaths = null, platform = process.platform) {
  const rootNm = path.join(resolvedOutput, "node_modules");
  if (!existsSync(rootNm)) return { packages: 0, files: 0, bytes: 0 };

  const rootVersions = new Map();
  const collectTopLevel = async (nmDir) => {
    const result = [];
    const entries = await readdir(nmDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const full = path.join(nmDir, entry.name);
      if (entry.name.startsWith("@")) {
        const scoped = await readdir(full, { withFileTypes: true }).catch(() => []);
        for (const sub of scoped) {
          if (!sub.isDirectory()) continue;
          result.push({ name: `${entry.name}/${sub.name}`, dir: path.join(full, sub.name), scopeDir: full });
        }
      } else {
        result.push({ name: entry.name, dir: full, scopeDir: null });
      }
    }
    return result;
  };

  for (const pkg of await collectTopLevel(rootNm)) {
    const meta = await readPackageMeta(pkg.dir);
    if (meta && meta.name === pkg.name && !existsSync(path.join(pkg.dir, "node_modules"))) {
      rootVersions.set(pkg.name, meta.version);
    }
  }

  let packages = 0;
  let files = 0;
  let bytes = 0;

  for (const relSubNm of DEDUPE_SUB_NODE_MODULES) {
    const subNm = path.join(resolvedOutput, relSubNm);
    if (!existsSync(subNm)) continue;
    const subPkgs = await collectTopLevel(subNm);
    const subMetas = new Map();
    for (const pkg of subPkgs) {
      const meta = await readPackageMeta(pkg.dir);
      if (meta && meta.name === pkg.name) subMetas.set(pkg.name, meta);
    }
    const touchedScopes = new Set();
    // Removable = identical name+version at root, no nested node_modules, not protected; then drop,
    // until stable, any package whose dependency stays in subNm (version-mismatched or itself kept):
    // after hoisting, the root copy would resolve the root dependency instead of the sub one
    // (v0.1.12: @livekit/protocol hoisted onto root @bufbuild/protobuf 2.x and crashed the call agent).
    const removable = new Set();
    for (const pkg of subPkgs) {
      if (
        DEDUPE_PROTECTED_PACKAGES.has(pkg.name) ||
        DEDUPE_PROTECTED_PREFIXES.some((prefix) => pkg.name.startsWith(prefix))
      ) {
        continue;
      }
      const pkgBundleRel = `${relSubNm}/${pkg.name}`;
      if (protectedPaths?.has(pkgBundleRel)) continue;
      const rootVersion = rootVersions.get(pkg.name);
      if (!rootVersion) continue;
      // Preserve packages with their own nested node_modules to avoid altering resolution.
      if (existsSync(path.join(pkg.dir, "node_modules"))) continue;
      const meta = subMetas.get(pkg.name);
      if (!meta || meta.name !== pkg.name || meta.version !== rootVersion) continue;
      removable.add(pkg.name);
    }
    for (let changed = true; changed; ) {
      changed = false;
      for (const name of removable) {
        if (subMetas.get(name).deps.some((dep) => subMetas.has(dep) && !removable.has(dep))) {
          removable.delete(name);
          changed = true;
        }
      }
    }
    for (const pkg of subPkgs) {
      if (!removable.has(pkg.name)) continue;
      const removed = await countTree(pkg.dir);
      await rm(pkg.dir, { recursive: true, force: true });
      packages += 1;
      files += removed.files;
      bytes += removed.bytes;
      if (pkg.scopeDir) touchedScopes.add(pkg.scopeDir);
    }
    for (const scopeDir of touchedScopes) {
      const remaining = await readdir(scopeDir).catch(() => []);
      if (remaining.length === 0) await rm(scopeDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (platform === "win32") {
    // Only private pure JS leaves. Never collapse a patched package itself,
    // native payload, bin shim, or a dependency/peer resolution boundary.
    const owner = path.join(resolvedOutput, "engine/pi/node_modules/@earendil-works/pi-coding-agent");
    const lookup = createRequire(path.join(owner, "package.json"));
    for (const pkg of await collectTopLevel(path.join(owner, "node_modules"))) {
      if (pkg.name.startsWith("@") || protectedPaths?.has(path.relative(resolvedOutput, pkg.dir).split(path.sep).join("/"))) continue;
      const meta = await readPackageMeta(pkg.dir);
      if (!meta || meta.name !== pkg.name || meta.deps.length) continue;
      if (JSON.parse(await readFile(path.join(pkg.dir, "package.json"), "utf8")).bin) continue;
      const fallback = lookup.resolve.paths(pkg.name)?.map((dir) => path.join(dir, pkg.name))
        .find((dir) => dir !== pkg.dir && dir.startsWith(resolvedOutput + path.sep) && existsSync(dir));
      if (!fallback || !(await lstat(fallback)).isDirectory() || !await identicalJsTree(pkg.dir, fallback)) continue;
      const removed = await countTree(pkg.dir);
      await rm(pkg.dir, { recursive: true, force: true });
      packages++;
      files += removed.files;
      bytes += removed.bytes;
    }
  }

  if (stats) {
    stats.dedupedPackages = (stats.dedupedPackages ?? 0) + packages;
    stats.dedupedFiles = (stats.dedupedFiles ?? 0) + files;
    stats.dedupedBytes = (stats.dedupedBytes ?? 0) + bytes;
  }
  return { packages, files, bytes };
}

/**
 * Prune an already-installed node_modules directory in-place using shouldStripPath()
 * so staged Electron app-root / Windows server-stage trees shed docs, tests, source
 * maps, TypeScript sources, and wrong-platform prebuilds before signing & packaging.
 */
export async function pruneStagedNodeModules(nodeModulesDir, { targetPlatform, targetArch, includeWsl = false }) {
  if (!existsSync(nodeModulesDir)) return { filesRemoved: 0, bytesRemoved: 0 };
  let filesRemoved = 0;
  let bytesRemoved = 0;

  const walk = async (absDir, relPrefix) => {
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const relPosix = `${relPrefix}/${entry.name}`;
      const full = path.join(absDir, entry.name);
      if (
        shouldStripPath(relPosix, targetPlatform, targetArch) &&
        (!includeWsl || shouldStripPath(relPosix, "linux", targetArch))
      ) {
        const removed = entry.isDirectory()
          ? await countTree(full)
          : { files: 1, bytes: (await stat(full).catch(() => ({ size: 0 }))).size };
        await rm(full, { recursive: true, force: true });
        filesRemoved += removed.files;
        bytesRemoved += removed.bytes;
        continue;
      }
      if (entry.isDirectory()) {
        await walk(full, relPosix);
        const left = await readdir(full).catch(() => ["keep"]);
        if (left.length === 0) await rm(full, { recursive: true, force: true }).catch(() => {});
      }
    }
  };

  await walk(nodeModulesDir, "node_modules");
  return { filesRemoved, bytesRemoved };
}

/**
 * Copy a directory tree recursively while stripping excluded files and normalizing
 * permissions (so read-only/locked engine files remain packagable by electron-builder).
 */
/**
 * Read the file paths sealed by engine/pi/rubato-pi-stage.json so staging never strips
 * files checked by verifyStagedRuntime() at engine boot.
 * Returns { files: Set<string>, withAncestors: Set<string> } keyed by bundle-relative POSIX paths (engine/pi/...).
 */
export async function readEngineReceiptProtectedPaths(enginePiDir) {
  const files = new Set();
  const withAncestors = new Set();
  const receiptPath = path.join(enginePiDir, "rubato-pi-stage.json");
  if (!existsSync(receiptPath)) return { files, withAncestors };
  let parsed;
  try {
    parsed = JSON.parse(await readFile(receiptPath, "utf8"));
  } catch {
    return { files, withAncestors };
  }
  const addRel = (raw) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    const norm = `engine/pi/${raw.replace(/\\/g, "/").replace(/^\/+/, "")}`;
    files.add(norm);
    const parts = norm.split("/");
    for (let i = 1; i <= parts.length; i += 1) {
      withAncestors.add(parts.slice(0, i).join("/"));
    }
  };
  if (parsed.deployed?.schema === 2) {
    for (const entry of parsed.deployed.files) {
      if (entry.path.startsWith("engine/pi/")) addRel(entry.path.slice("engine/pi/".length));
    }
    return { files, withAncestors };
  }
  for (const list of [parsed.files, parsed.addedFiles, parsed.binShims]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      addRel(typeof entry === "string" ? entry : entry?.path);
    }
  }
  return { files, withAncestors };
}

async function copyFilteredTree(srcDir, destDir, { targetPlatform, targetArch, stats, rootPrefix = "", protectedPaths = null }) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const relPosix = rootPrefix ? `${rootPrefix}/${entry.name}` : entry.name;
    if (!protectedPaths?.has(relPosix) && shouldStripPath(relPosix, targetPlatform, targetArch)) {
      stats.filesStripped += 1;
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    const info = await lstat(srcPath);
    if (info.isSymbolicLink()) {
      // Dereference symlinks when target exists inside repo; skip broken links.
      let targetStat;
      try {
        targetStat = await stat(srcPath);
      } catch {
        stats.filesStripped += 1;
        continue;
      }
      if (targetStat.isDirectory()) {
        await copyFilteredTree(srcPath, destPath, { targetPlatform, targetArch, stats, rootPrefix: relPosix, protectedPaths });
      } else if (targetStat.isFile()) {
        await copyFile(srcPath, destPath);
        await chmod(destPath, (targetStat.mode & 0o777) | 0o600).catch(() => {});
        stats.filesCopied += 1;
        stats.bytes += targetStat.size;
      }
      continue;
    }
    if (info.isDirectory()) {
      await copyFilteredTree(srcPath, destPath, { targetPlatform, targetArch, stats, rootPrefix: relPosix, protectedPaths });
    } else if (info.isFile()) {
      await copyFile(srcPath, destPath);
      await chmod(destPath, (info.mode & 0o777) | 0o600).catch(() => {});
      stats.filesCopied += 1;
      stats.bytes += info.size;
    }
  }
}

function readGitCommit(repoRoot) {
  try {
    return execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

const IMPORT_SPECIFIER_RE =
  /(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gm;

export const BUNDLE_CLOSURE_ENTRIES = [
  "harness/scripts/rubato-control.mjs",
  "harness/pi-server/src/cli.mjs",
  "harness/t3-integration/src/bridge.mjs",
  "harness/t3-integration/src/app/service.mjs",
  "harness/companion/settings.mjs",
  "harness/companion/control-tower-service.mjs",
  "harness/companion/dream/service.mjs",
  "harness/companion/messenger/service.mjs",
  "harness/companion/call-agent/service.mjs",
  "harness/scheduler/src/service.mjs",
  "harness/rubato-pi/src/runtime-paths.mjs",
];

const PATH_LOADED_RUNTIME_DIRS = [
  "packages/schedule-core",
  "packages/rubato-config-core",
  "packages/model-core",
  "harness/msearch",
  "harness/scripts",
  "harness/push-relay",
  "harness/pi-runtime",
  "harness/t3-integration/assets",
  "harness/t3-integration/overlay/apps/server/src/provider",
];

const PATH_LOADED_RUNTIME_FILES = [
  "packages/rubato-runtime/src/dream/child-env.ts",
  "harness/t3-integration/write-gui-settings.mjs",
  "harness/t3-integration/agy-lead.mjs",
  "harness/t3-integration/agy-acp-approval.mjs",
  "harness/t3-integration/agy-mcp-server.mjs",
  "harness/t3-integration/agy-mcp-daemon.mjs",
  "harness/t3-integration/agy-mcp-client.mjs",
];

const NODE_CLI_BUNDLES = [
  { dir: "harness/scripts/control", entry: "config-worker.ts", out: "config-worker.bundled.mjs" },
  { dir: "packages/rubato-runtime/src/dream", entry: "cli.ts", out: "cli.bundled.mjs" },
  { dir: "packages/rubato-runtime/src/user-memory", entry: "cli.ts", out: "cli.bundled.mjs" },
];

function findStagingBun(env = process.env, platform = process.platform) {
  const binName = platform === "win32" ? "bun.exe" : "bun";
  const home = env.HOME || env.USERPROFILE || "";
  const candidates = [];
  if (env.BUN_INSTALL?.trim()) candidates.push(path.join(env.BUN_INSTALL.trim(), "bin", binName));
  if (home) candidates.push(path.join(home, ".bun", "bin", binName));
  if (platform !== "win32") candidates.push("/opt/homebrew/bin/bun", "/usr/local/bin/bun");
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return binName;
}

async function bundleNodeClis({ resolvedRepo, resolvedOutput, stats }) {
  const bunBin = findStagingBun();
  // Bun can use isolated workspace installs instead of a hoisted @rubato/config-core.
  const installed = ["node_modules/@rubato/config-core", "packages/rubato-config-core/node_modules/zod"]
    .some(rel => existsSync(path.join(resolvedRepo, rel)));
  if (!installed && existsSync(path.join(resolvedRepo, "bun.lock"))) {
    const install = spawnSync(
      bunBin,
      ["install", "--frozen-lockfile", "--ignore-scripts"],
      { cwd: resolvedRepo, encoding: "utf8", timeout: 120_000, windowsHide: true },
    );
    if (install.status !== 0) {
      const detail = (install.stderr || install.stdout || install.error?.message || "unknown error").trim();
      throw new Error(`Failed to install Rubato workspace dependencies for CLI bundling: ${detail}`);
    }
  }
  for (const spec of NODE_CLI_BUNDLES) {
    const srcDir = path.join(resolvedRepo, spec.dir);
    const srcEntry = path.join(srcDir, spec.entry);
    if (!existsSync(srcEntry)) continue;
    const destDir = path.join(resolvedOutput, spec.dir);
    const destFile = path.join(destDir, spec.out);
    await mkdir(destDir, { recursive: true });
    const build = spawnSync(
      bunBin,
      ["build", srcEntry, "--outfile", destFile, "--target=node", "--format=esm"],
      { cwd: resolvedRepo, encoding: "utf8", timeout: 60_000, windowsHide: true },
    );
    if (build.status !== 0 || !existsSync(destFile)) {
      const detail = (build.stderr || build.stdout || build.error?.message || "unknown error").trim();
      throw new Error(`Failed to bundle ${spec.dir}/${spec.entry}: ${detail}`);
    }
    const outInfo = await stat(destFile);
    stats.filesCopied += 1;
    stats.bytes += outInfo.size;
    const entries = await readdir(srcDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(md|py)$/i.test(entry.name)) continue;
      const srcAsset = path.join(srcDir, entry.name);
      const destAsset = path.join(destDir, entry.name);
      const info = await stat(srcAsset);
      await copyFile(srcAsset, destAsset);
      await chmod(destAsset, (info.mode & 0o777) | 0o600).catch(() => {});
      stats.filesCopied += 1;
      stats.bytes += info.size;
    }
  }
}

async function collectCodeFiles(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectCodeFiles(full)));
    } else if (entry.isFile() && /\.(m?js|cjs|ts)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function extractRelativeSpecifiers(text) {
  const specifiers = [];
  for (const match of text.matchAll(IMPORT_SPECIFIER_RE)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (spec && spec.startsWith(".")) specifiers.push(spec);
  }
  return specifiers;
}

async function pullTransitiveLocalImports({ resolvedRepo, resolvedOutput, targetPlatform, targetArch, stats }) {
  const seedDirs = [
    "harness/pi-server",
    "harness/rubato-pi",
    "harness/t3-integration/src",
    "harness/companion",
    "harness/scripts",
    "harness/push-relay",
    "packages",
  ];
  const queue = [];
  for (const rel of seedDirs) {
    const dir = path.join(resolvedOutput, rel);
    if (existsSync(dir)) queue.push(...(await collectCodeFiles(dir)));
  }
  for (const rel of PATH_LOADED_RUNTIME_FILES) {
    const file = path.join(resolvedOutput, rel);
    if (existsSync(file)) queue.push(file);
  }
  const visited = new Set();
  while (queue.length > 0) {
    const stagedFile = queue.pop();
    if (visited.has(stagedFile)) continue;
    visited.add(stagedFile);
    if (!/\.(m?js|cjs|ts)$/.test(stagedFile) || stagedFile.includes(`${path.sep}node_modules${path.sep}`)) continue;
    const text = await readFile(stagedFile, "utf8").catch(() => "");
    for (const specifier of extractRelativeSpecifiers(text)) {
      const targetInBundle = path.resolve(path.dirname(stagedFile), specifier);
      if (!targetInBundle.startsWith(resolvedOutput + path.sep)) continue;
      if (existsSync(targetInBundle)) {
        queue.push(targetInBundle);
        continue;
      }
      const targetRel = path.relative(resolvedOutput, targetInBundle);
      const targetRelPosix = targetRel.replace(/\\/g, "/");
      if (shouldStripPath(targetRelPosix, targetPlatform, targetArch)) continue;
      const srcCandidate = path.resolve(resolvedRepo, targetRel);
      if (!srcCandidate.startsWith(resolvedRepo + path.sep) || !existsSync(srcCandidate)) continue;
      const info = await stat(srcCandidate).catch(() => null);
      if (!info) continue;
      if (info.isFile()) {
        await mkdir(path.dirname(targetInBundle), { recursive: true });
        await copyFile(srcCandidate, targetInBundle);
        await chmod(targetInBundle, (info.mode & 0o777) | 0o600).catch(() => {});
        stats.filesCopied += 1;
        stats.bytes += info.size;
        queue.push(targetInBundle);
      } else if (info.isDirectory()) {
        await copyFilteredTree(srcCandidate, targetInBundle, {
          targetPlatform,
          targetArch,
          stats,
          rootPrefix: targetRelPosix,
        });
        queue.push(...(await collectCodeFiles(targetInBundle)));
      }
    }
  }
}

const NODE_BUILTINS = new Set(builtinModules);

function extractBarePackages(text) {
  const out = [];
  for (const match of text.matchAll(IMPORT_SPECIFIER_RE)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (!spec || spec.startsWith(".") || spec.startsWith("node:") || spec.startsWith("#") || spec.startsWith("/")) continue;
    if (spec.includes("${")) continue;
    const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
    if (!NODE_BUILTINS.has(pkg)) out.push(pkg);
  }
  return out;
}

/**
 * Copy bare npm packages imported by the staged runtime closure (plus their transitive
 * package.json dependencies) into <bundle>/node_modules/ so the engine boots with zero
 * checkout node_modules.
 */
async function pullRuntimeNpmPackages({ resolvedRepo, resolvedOutput, targetPlatform, targetArch, stats }) {
  await mkdir(path.join(resolvedOutput, "node_modules"), { recursive: true });
  const nmSearchRoots = [
    path.join(resolvedRepo, "harness/pi-server/node_modules"),
    path.join(resolvedRepo, "harness/pi-runtime/node_modules"),
    path.join(resolvedRepo, "harness/companion/call-agent/node_modules"),
    path.join(resolvedRepo, "harness/companion/node_modules"),
    path.join(resolvedRepo, "harness/node_modules"),
    path.join(resolvedRepo, "packages/rubato-live-cli/node_modules"),
    path.join(resolvedRepo, "node_modules"),
  ].filter((d) => existsSync(d));

  // Collect all reachable local files from BUNDLE_CLOSURE_ENTRIES
  const seenFiles = new Set();
  const fileStack = BUNDLE_CLOSURE_ENTRIES.map((e) => path.join(resolvedOutput, e));
  const pkgQueue = [];
  // The pairing encoder shares the live CLI's CommonJS QR implementation.
  if (existsSync(path.join(resolvedOutput, "harness/scripts/control/connections-qr.mjs"))) pkgQueue.push("qrcode-terminal");
  while (fileStack.length > 0) {
    const file = fileStack.pop();
    if (seenFiles.has(file) || !existsSync(file)) continue;
    seenFiles.add(file);
    if (!/\.(m?js|cjs|ts)$/.test(file) || file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    const text = await readFile(file, "utf8").catch(() => "");
    for (const pkg of extractBarePackages(text)) {
      // The call worker already ships its closed npm install. Copying its SDK
      // again at root also pulls a different protobuf major from pi-runtime.
      const calls = path.join(resolvedOutput, "harness/companion/call-agent");
      if (targetPlatform === "win32" && file.startsWith(calls + path.sep) &&
          existsSync(path.join(calls, "node_modules", pkg, "package.json"))) continue;
      pkgQueue.push(pkg);
    }
    for (const spec of extractRelativeSpecifiers(text)) {
      const target = path.resolve(path.dirname(file), spec);
      if (target.startsWith(resolvedOutput + path.sep) && existsSync(target)) fileStack.push(target);
    }
  }

  const copiedPkgs = new Set();
  const missingDirectPkgs = new Set();
  const directPkgs = new Set(pkgQueue);
  while (pkgQueue.length > 0) {
    const pkgName = pkgQueue.pop();
    if (copiedPkgs.has(pkgName)) continue;
    copiedPkgs.add(pkgName);
    let srcPkgDir = null;
    for (const root of nmSearchRoots) {
      const candidate = path.join(root, pkgName);
      if (existsSync(candidate)) {
        srcPkgDir = candidate;
        break;
      }
    }
    if (!srcPkgDir) {
      if (directPkgs.has(pkgName) && !existsSync(path.join(resolvedOutput, "harness/pi-server/node_modules", pkgName)) && !existsSync(path.join(resolvedOutput, "harness/companion/call-agent/node_modules", pkgName))) {
        missingDirectPkgs.add(pkgName);
      }
      continue;
    }
    const destPkgDir = path.join(resolvedOutput, "node_modules", pkgName);
    if (!existsSync(destPkgDir)) {
      await copyFilteredTree(srcPkgDir, destPkgDir, {
        targetPlatform,
        targetArch,
        stats,
        rootPrefix: `node_modules/${pkgName}`,
      });
    }
    const pkgJsonPath = path.join(srcPkgDir, "package.json");
    if (existsSync(pkgJsonPath)) {
      try {
        const pkgJson = JSON.parse(await readFile(pkgJsonPath, "utf8"));
        for (const dep of Object.keys(pkgJson.dependencies ?? {})) {
          if (!copiedPkgs.has(dep)) pkgQueue.push(dep);
        }
      } catch {
        // ignore unreadable package.json
      }
    }
  }
  if (missingDirectPkgs.size > 0) {
    throw new Error(
      `Staged bundle is missing required runtime npm package(s): ${[...missingDirectPkgs].sort().join(", ")}. Run npm ci in harness/pi-server and harness/pi-runtime before staging.`,
    );
  }
}

function sanitizeJsonValue(value, { resolvedRepo, sourceEngineDir, userHome }) {
  if (typeof value === "string") {
    let out = value;
    for (const prefix of [sourceEngineDir, resolvedRepo].filter(Boolean)) {
      const norm = prefix.replace(/\\/g, "/").replace(/\/+$/, "");
      if (out === prefix || out === norm) return ".";
      if (out.startsWith(prefix + path.sep)) return out.slice(prefix.length + 1).replace(/\\/g, "/");
      if (out.startsWith(norm + "/")) return out.slice(norm.length + 1);
    }
    if (userHome && (out.startsWith(userHome + path.sep) || out.startsWith(userHome.replace(/\\/g, "/") + "/"))) {
      // Relativize known ~/.rubato-pi/stock-engine or stage paths; otherwise redact build-machine home path.
      const idx = out.indexOf("node_modules");
      if (idx !== -1) return out.slice(idx).replace(/\\/g, "/");
      return path.basename(out);
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, { resolvedRepo, sourceEngineDir, userHome }));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "previous") continue;
      out[k] = sanitizeJsonValue(v, { resolvedRepo, sourceEngineDir, userHome });
    }
    return out;
  }
  return value;
}

async function sanitizeEngineReceipts({ resolvedOutput, resolvedRepo, sourceEngineDir }) {
  const userHome = homedir();
  const candidates = [
    path.join(resolvedOutput, "engine/pi/rubato-install.json"),
    path.join(resolvedOutput, "engine/pi/rubato-pi-stage.json"),
    path.join(resolvedOutput, "engine/plugin/rubato-build.json"),
    path.join(resolvedOutput, "engine/pi/rubato-features/rubato-components/rubato-build.json"),
  ];
  let stageReceiptUpdated = false;
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const original = await readFile(file, "utf8");
      const parsed = JSON.parse(original);
      const cleaned = sanitizeJsonValue(parsed, { resolvedRepo, sourceEngineDir, userHome });
      if (JSON.stringify(cleaned) === JSON.stringify(parsed)) continue;
      await writeFile(file, `${JSON.stringify(cleaned, null, 2)}\n`, "utf8");
      if (file.endsWith("rubato-pi-stage.json")) stageReceiptUpdated = true;
    } catch {
      // leave non-JSON files untouched
    }
  }
  if (stageReceiptUpdated) {
    const stageFile = path.join(resolvedOutput, "engine/pi/rubato-pi-stage.json");
    const installFile = path.join(resolvedOutput, "engine/pi/rubato-install.json");
    if (existsSync(stageFile) && existsSync(installFile)) {
      try {
        const stageBytes = await readFile(stageFile);
        const installJson = JSON.parse(await readFile(installFile, "utf8"));
        if (installJson?.hashes && typeof installJson.hashes === "object") {
          installJson.hashes.stageReceipt = createHash("sha256").update(stageBytes).digest("hex");
          await writeFile(installFile, `${JSON.stringify(installJson, null, 2)}\n`, "utf8");
        }
      } catch {}
    }
  }
}

export async function verifyBundleImportClosure(bundleRoot, entries = BUNDLE_CLOSURE_ENTRIES) {
  const root = path.resolve(bundleRoot);
  const leaks = {};
  const seen = new Set();
  const stack = entries.map((entry) => path.join(root, entry));
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) {
      leaks[path.relative(root, file)] = "missing";
      continue;
    }
    if (!/\.(m?js|cjs|ts)$/.test(file) || file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    const text = await readFile(file, "utf8");
    for (const specifier of extractRelativeSpecifiers(text)) {
      const target = path.resolve(path.dirname(file), specifier);
      if (!target.startsWith(root + path.sep)) {
        leaks[path.relative(root, target)] = `outside bundle (from ${path.relative(root, file)})`;
        continue;
      }
      if (!existsSync(target)) {
        leaks[path.relative(root, target)] = `missing (from ${path.relative(root, file)})`;
        continue;
      }
      stack.push(target);
    }
  }
  return leaks;
}

async function readDefaultT3Commit(repoRoot) {
  const upstreamPath = path.join(repoRoot, "harness/t3-integration/upstream.json");
  const raw = JSON.parse(await readFile(upstreamPath, "utf8"));
  return String(raw.upstreamCommit || "unknown");
}

async function readDefaultVersion(repoRoot) {
  const pkgPath = path.join(repoRoot, "package.json");
  const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
  return String(pkg.version || "0.0.0");
}

/**
 * Stage the full Resources/rubato/ bundle for a target platform and architecture.
 */
export async function stageRubatoBundle({
  outputDir,
  target = `${process.platform}-${process.arch}`,
  version,
  commit,
  t3Commit,
  repoRoot = DEFAULT_REPO_ROOT,
  engineDir,
  pluginDir,
  callRuntimeDir,
  buildEngine,
  buildPlugin,
  builtAt = new Date().toISOString(),
} = {}) {
  if (!outputDir) throw new Error("stageRubatoBundle requires outputDir");
  const resolvedOutput = path.resolve(outputDir);
  const resolvedRepo = path.resolve(repoRoot);
  // Linux is a WSL backend payload, not an Electron desktop target.
  const parsedTarget = target === "wsl-x64"
    ? { platform: "linux", arch: "x64", key: target }
    : parseTarget(target);

  const resolvedVersion = version || process.env.RUBATO_RELEASE_VERSION || (await readDefaultVersion(resolvedRepo));
  const resolvedCommit = commit || process.env.GITHUB_SHA || readGitCommit(resolvedRepo);
  const resolvedT3Commit = t3Commit || (await readDefaultT3Commit(resolvedRepo));

  await rm(resolvedOutput, { recursive: true, force: true });
  await mkdir(resolvedOutput, { recursive: true });

  const stats = { filesCopied: 0, filesStripped: 0, bytes: 0 };

  // 1. Engine (prebuilt Pi engine)
  let tempEngineRoot = null;
  let sourceEngineDir = engineDir ? path.resolve(engineDir) : null;
  try {
    if (!sourceEngineDir) {
      tempEngineRoot = await realpath(await mkdtemp(path.join(tmpdir(), "rubato-stage-engine-")));
      sourceEngineDir = path.join(tempEngineRoot, "engine");
      if (typeof buildEngine === "function") {
        await buildEngine({ outputRoot: sourceEngineDir, repoRoot: resolvedRepo, target: parsedTarget });
      } else {
        const { installRubatoCandidate } = await import("../../pi-runtime/scripts/install-candidate.mjs");
        await installRubatoCandidate({
          outputRoot: sourceEngineDir,
          repoRoot: resolvedRepo,
          sourceRoot: path.join(resolvedRepo, "harness/pi-runtime"),
        });
      }
    }
    const piDest = path.join(resolvedOutput, "engine", "pi");
    const { withAncestors: engineProtectedPaths } = await readEngineReceiptProtectedPaths(sourceEngineDir);
    await copyFilteredTree(sourceEngineDir, piDest, {
      targetPlatform: parsedTarget.platform,
      targetArch: parsedTarget.arch,
      stats,
      rootPrefix: "engine/pi",
      protectedPaths: engineProtectedPaths,
    });

    // 1b. Runtime plugin under engine/plugin/
    const pluginDest = path.join(resolvedOutput, "engine", "plugin");
    const embeddedPluginSrc = path.join(sourceEngineDir, "rubato-features", "rubato-components");
    if (pluginDir) {
      await copyFilteredTree(path.resolve(pluginDir), pluginDest, {
        targetPlatform: parsedTarget.platform,
        targetArch: parsedTarget.arch,
        stats,
        rootPrefix: "engine/plugin",
      });
    } else if (existsSync(embeddedPluginSrc)) {
      await copyFilteredTree(embeddedPluginSrc, pluginDest, {
        targetPlatform: parsedTarget.platform,
        targetArch: parsedTarget.arch,
        stats,
        rootPrefix: "engine/plugin",
      });
    } else if (typeof buildPlugin === "function") {
      await mkdir(pluginDest, { recursive: true });
      await buildPlugin({ outputRoot: pluginDest, repoRoot: resolvedRepo, target: parsedTarget });
    } else {
      await mkdir(pluginDest, { recursive: true });
      await writeFile(
        path.join(pluginDest, "package.json"),
        `${JSON.stringify({ name: "rubato-stock-components", private: true, type: "module", standIn: true }, null, 2)}\n`,
        "utf8",
      );
      stats.filesCopied += 1;
    }
    await sanitizeEngineReceipts({ resolvedOutput, resolvedRepo, sourceEngineDir });
  } finally {
    if (tempEngineRoot) {
      // Use removeTree if available (clears Darwin uchg flags set by lockPublishedPayload)
      try {
        const { removeTree } = await import("../../pi-runtime/scripts/payload-lock.mjs");
        await removeTree(tempEngineRoot);
      } catch {
        await rm(tempEngineRoot, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  // 2. Harness runtime directories
  const harnessDirs = [
    ["harness/pi-server", "harness/pi-server"],
    ["harness/rubato-pi", "harness/rubato-pi"],
    ["harness/t3-integration/src", "harness/t3-integration/src"],
    ["harness/skills", "harness/skills"],
    ["harness/companion", "harness/companion"],
    ["harness/scheduler", "harness/scheduler"],
  ];
  for (const [srcRel, destRel] of harnessDirs) {
    const srcAbs = path.join(resolvedRepo, srcRel);
    const destAbs = path.join(resolvedOutput, destRel);
    await copyFilteredTree(srcAbs, destAbs, {
      targetPlatform: parsedTarget.platform,
      targetArch: parsedTarget.arch,
      stats,
      rootPrefix: destRel,
    });
  }

  // Replace any local checkout binaries with only this target's verified runtime.
  if (callRuntimeDir) {
    for (const name of ["livekit", "node"]) {
      await rm(path.join(resolvedOutput, CALL_VENDOR, name), { recursive: true, force: true });
    }
    for (const { binary } of callAssets[parsedTarget.key]) {
      const name = path.dirname(binary);
      const rootPrefix = `${CALL_VENDOR}/${name}`;
      await copyFilteredTree(path.join(callRuntimeDir, name), path.join(resolvedOutput, rootPrefix), {
        targetPlatform: parsedTarget.platform, targetArch: parsedTarget.arch, stats, rootPrefix,
      });
    }
  }

  // 2b. Path-loaded runtime directories and files
  for (const rel of PATH_LOADED_RUNTIME_DIRS) {
    const srcAbs = path.join(resolvedRepo, rel);
    if (!existsSync(srcAbs)) continue;
    const skipNodeModules = rel === "harness/pi-runtime";
    if (skipNodeModules) {
      const destAbs = path.join(resolvedOutput, rel);
      await mkdir(destAbs, { recursive: true });
      const topEntries = await readdir(srcAbs, { withFileTypes: true });
      for (const entry of topEntries) {
        if (entry.name === "node_modules" || entry.name === ".rubato") continue;
        const childRel = `${rel}/${entry.name}`;
        if (shouldStripPath(childRel, parsedTarget.platform, parsedTarget.arch)) continue;
        const cSrc = path.join(srcAbs, entry.name);
        const cDest = path.join(destAbs, entry.name);
        if (entry.isDirectory()) {
          await copyFilteredTree(cSrc, cDest, {
            targetPlatform: parsedTarget.platform,
            targetArch: parsedTarget.arch,
            stats,
            rootPrefix: childRel,
          });
        } else if (entry.isFile()) {
          const info = await stat(cSrc);
          await copyFile(cSrc, cDest);
          await chmod(cDest, (info.mode & 0o777) | 0o600).catch(() => {});
          stats.filesCopied += 1;
          stats.bytes += info.size;
        }
      }
      continue;
    }
    await copyFilteredTree(srcAbs, path.join(resolvedOutput, rel), {
      targetPlatform: parsedTarget.platform,
      targetArch: parsedTarget.arch,
      stats,
      rootPrefix: rel,
    });
  }
  for (const rel of PATH_LOADED_RUNTIME_FILES) {
    const srcAbs = path.join(resolvedRepo, rel);
    if (!existsSync(srcAbs)) continue;
    const destAbs = path.join(resolvedOutput, rel);
    const info = await stat(srcAbs);
    await mkdir(path.dirname(destAbs), { recursive: true });
    await copyFile(srcAbs, destAbs);
    await chmod(destAbs, (info.mode & 0o777) | 0o600).catch(() => {});
    stats.filesCopied += 1;
    stats.bytes += info.size;
  }

  // 2b2. Package the config schema/writer and memory CLIs without requiring Bun at runtime.
  await bundleNodeClis({ resolvedRepo, resolvedOutput, stats });

  // 2c. Pull full transitive local import closure + required runtime npm packages
  await pullTransitiveLocalImports({
    resolvedRepo,
    resolvedOutput,
    targetPlatform: parsedTarget.platform,
    targetArch: parsedTarget.arch,
    stats,
  });
  await pullRuntimeNpmPackages({
    resolvedRepo,
    resolvedOutput,
    targetPlatform: parsedTarget.platform,
    targetArch: parsedTarget.arch,
    stats,
  });
  const engineProtected = await readEngineReceiptProtectedPaths(path.join(resolvedOutput, "engine/pi"));
  await dedupeSubNodeModules(resolvedOutput, stats, engineProtected.withAncestors, parsedTarget.platform);
  if (parsedTarget.platform === "win32") {
    await collapsePureJsPackages(resolvedOutput, { bun: findStagingBun(), protectedPaths: engineProtected.withAncestors });
  }

  // 3. Prompts: copy runtime prompt pieces (excluding evals/) and synthesize fresh .build/
  const promptsSrc = path.join(resolvedRepo, "harness/prompts");
  const promptsDest = path.join(resolvedOutput, "harness/prompts");
  await copyFilteredTree(promptsSrc, promptsDest, {
    targetPlatform: parsedTarget.platform,
    targetArch: parsedTarget.arch,
    stats,
    rootPrefix: "harness/prompts",
  });
  await buildPromptsInto(promptsSrc, path.join(promptsDest, ".build"));

  if (parsedTarget.platform === "win32") {
    const harness = path.join(resolvedOutput, "harness");
    await writeFile(path.join(harness, ASSET_HASH_FILE), JSON.stringify(await bundledAssetHashes(harness)));
  }

  // 4. bundle.json (agreed layout contract)
  const bundle = {
    version: resolvedVersion,
    commit: resolvedCommit,
    t3Commit: resolvedT3Commit,
    platform: parsedTarget.platform,
    arch: parsedTarget.arch,
    builtAt,
  };
  await writeFile(path.join(resolvedOutput, "bundle.json"), `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
  const library = JSON.stringify(buildLibrary(resolvedRepo, bundle));
  await writeFile(path.join(resolvedOutput, "library.json"), library);
  stats.filesCopied++;
  stats.bytes += Buffer.byteLength(library);

  const leaks = await verifyBundleImportClosure(resolvedOutput);
  const leakEntries = Object.entries(leaks);
  if (leakEntries.length > 0) {
    const summary = leakEntries.slice(0, 15).map(([k, v]) => `${k}: ${v}`).join("; ");
    throw new Error(`Staged bundle is not import-closed (${leakEntries.length} unresolved imports): ${summary}`);
  }

  if (parsedTarget.platform === "win32") {
    const engine = path.join(resolvedOutput, "engine/pi");
    const install = JSON.parse(await readFile(path.join(engine, "rubato-install.json"), "utf8"));
    // An explicitly supplied stand-in has no stock candidate or import graph.
    if (install.candidateEntry || existsSync(path.join(engine, "rubato-features/rubato-components/candidate-main.mjs"))) {
      const { bundleWindowsRuntime } = await import("./bundle-windows-runtime.mjs");
      const { validateCandidateStage } = await import("../../pi-runtime/features/rubato-components/validate-stage.mjs");
      const validate = async root => validateCandidateStage(root, JSON.parse(await readFile(path.join(root, "rubato-pi-stage.json"), "utf8")));
      await validate(engine);
      const compiled = await mkdtemp(`${resolvedOutput}-compiled-`);
      try {
        stats.compiled = await bundleWindowsRuntime(resolvedOutput, compiled);
        await validate(path.join(compiled, "engine/pi"));
        const missing = Object.entries(await verifyBundleImportClosure(compiled));
        if (missing.length) throw new Error(`Windows runtime imports missing: ${JSON.stringify(missing.slice(0, 10))}`);
        await rm(resolvedOutput, { recursive: true, force: true });
        await rename(compiled, resolvedOutput);
      } finally {
        await rm(compiled, { recursive: true, force: true });
      }
    }
  }

  return {
    outputDir: resolvedOutput,
    target: parsedTarget,
    bundle,
    stats,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--output" || arg === "-o") opts.outputDir = argv[++i];
    else if (arg === "--target") opts.target = argv[++i];
    else if (arg === "--version") opts.version = argv[++i];
    else if (arg === "--commit") opts.commit = argv[++i];
    else if (arg === "--t3-commit") opts.t3Commit = argv[++i];
    else if (arg === "--repo") opts.repoRoot = argv[++i];
    else if (arg === "--engine-dir") opts.engineDir = argv[++i];
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || !opts.outputDir) {
    console.error("Usage: node stage-rubato-bundle.mjs --output <dir> [--target darwin-arm64|win32-x64] [--version <ver>] [--engine-dir <dir>]");
    process.exit(opts.help ? 0 : 2);
  }
  const result = await stageRubatoBundle(opts);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
