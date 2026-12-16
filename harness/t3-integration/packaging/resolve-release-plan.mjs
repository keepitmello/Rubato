#!/usr/bin/env node
// Resolves which platform jobs (macOS, Windows, Android, iOS, Mobile OTA, or Android APK
// carry-forward) need to run for a Rubato release.
//
// Why materialized-tree comparison instead of path globs alone:
// Shared overlays in harness/t3-integration/*.mjs can touch packages/contracts, packages/shared,
// packages/client-runtime, or apps/mobile inside T3 even when no file under mobile/ changed.
// Preflight already checks out the pinned T3 tree and runs apply.mjs, so when the previous
// release tag shares the same upstreamCommit we also materialize the previous tag's overlay in a
// temporary T3 worktree and compare SHA-256 digests of every mobile-reachable file.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(HERE, "../../..");

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

const MOBILE_TREE_ROOTS = [
  "apps/mobile",
  "packages/contracts",
  "packages/shared",
  "packages/client-runtime",
];

const MOBILE_ROOT_FILES = [
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];

const RUBATO_MOBILE_BUILD_PREFIXES = [
  "harness/t3-integration/mobile/",
  "harness/t3-integration/assets/mobile/",
];

const RUBATO_NATIVE_MOBILE_FILES = new Set([
  "harness/t3-integration/mobile/build-ios.sh",
  "harness/t3-integration/mobile/build-android.sh",
  "harness/t3-integration/mobile/rubato-android.gradle",
  "harness/t3-integration/mobile/windows-cmake.gradle",
  "harness/t3-integration/mobile/android-runtime.mjs",
  "harness/t3-integration/mobile/generate-icon.sh",
  "harness/t3-integration/mobile/deps-edits.mjs",
  "harness/t3-integration/mobile/deps-lock.json",
  "harness/t3-integration/mobile/shell-edits.mjs",
]);

function git(repoDir, args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", ["-C", repoDir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (err) {
    if (allowFail) return null;
    throw err;
  }
}

function parseSemverTag(tag) {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(String(tag || "").trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemverTagsDesc(a, b) {
  const pa = parseSemverTag(a);
  const pb = parseSemverTag(b);
  if (!pa && !pb) return b.localeCompare(a);
  if (!pa) return 1;
  if (!pb) return -1;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pb[i] - pa[i];
  }
  return 0;
}

/**
 * Find the most recent vX.Y.Z tag that is an ancestor of HEAD (excluding currentTag
 * and excluding tags pointing at HEAD itself when HEAD is tagged).
 */
export function findPreviousReleaseTag(repoRoot, { currentTag = "" } = {}) {
  const headSha = git(repoRoot, ["rev-parse", "HEAD"], { allowFail: true });
  if (!headSha) return null;

  const rawMerged = git(repoRoot, ["tag", "--merged", "HEAD", "--list", "v*.*.*"], { allowFail: true });
  if (!rawMerged) return null;

  const candidates = rawMerged
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((tag) => parseSemverTag(tag) !== null && tag !== currentTag);

  candidates.sort(compareSemverTagsDesc);

  for (const tag of candidates) {
    const tagCommit = git(repoRoot, ["rev-list", "-n", "1", tag], { allowFail: true });
    if (!tagCommit) continue;
    if (tagCommit === headSha && currentTag) continue;
    if (tagCommit === headSha && !currentTag) continue;
    return tag;
  }
  return null;
}

/**
 * Decide whether a changed relative POSIX path requires a native mobile rebuild
 * ("native") vs a JS-only OTA update ("js") vs non-mobile ("none").
 */
export function classifyMobileChangedPath(relPosix) {
  const p = relPosix.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!p) return "none";

  // Ignore test-only and store-metadata files
  if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(p)) return "none";
  if (p.startsWith("harness/t3-integration/mobile/store/")) return "none";

  if (p.startsWith("harness/t3-integration/assets/mobile/")) return "native";
  if (RUBATO_NATIVE_MOBILE_FILES.has(p)) return "native";
  if (p === "harness/t3-integration/mobile/update-mobile.sh") return "js";

  if (p.startsWith("harness/t3-integration/mobile/")) {
    // Overlay definition modules under mobile/: shell-edits and deps-edits are already handled above;
    // any other edit module is resolved accurately when T3 tree materialization runs, or treated as JS/native conservatively.
    return "js";
  }

  // Paths inside materialized T3 tree (prefixed with t3:)
  if (p.startsWith("t3:")) {
    const t3Rel = p.slice(3);
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(t3Rel)) return "none";
    if (t3Rel === "pnpm-lock.yaml" || t3Rel === "pnpm-workspace.yaml") return "native";
    if (t3Rel.endsWith("/package.json") || t3Rel === "apps/mobile/package.json") return "native";
    if (
      /^apps\/mobile\/(?:app\.config\.[^/]+|app\.json|eas\.json|babel\.config\.[^/]+|metro\.config\.[^/]+)$/.test(
        t3Rel,
      )
    ) {
      return "native";
    }
    if (t3Rel.startsWith("apps/mobile/ios/") || t3Rel.startsWith("apps/mobile/android/")) return "native";
    if (t3Rel.startsWith("apps/mobile/assets/")) return "native";
    if (/^apps\/mobile\/modules\/[^/]+\/(?:ios|android)\//.test(t3Rel)) return "native";
    if (/^apps\/mobile\/modules\/[^/]+\/(?:expo-module\.config\.json|[^/]+\.podspec)$/.test(t3Rel)) {
      return "native";
    }
    if (
      t3Rel.startsWith("apps/mobile/") ||
      t3Rel.startsWith("packages/contracts/") ||
      t3Rel.startsWith("packages/shared/") ||
      t3Rel.startsWith("packages/client-runtime/")
    ) {
      return "js";
    }
    return "none";
  }

  return "none";
}

async function hashTreeFiles(rootDir, relPaths) {
  const digests = new Map();

  const walk = async (absDir, relPrefix) => {
    const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.name === "build" ||
        entry.name === ".cxx" ||
        entry.name === "Pods"
      ) {
        continue;
      }
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel);
      } else if (entry.isFile()) {
        const bytes = await readFile(full);
        digests.set(rel, createHash("sha256").update(bytes).digest("hex"));
      }
    }
  };

  for (const rel of relPaths) {
    const full = path.join(rootDir, rel);
    if (!existsSync(full)) continue;
    const info = await stat(full).catch(() => null);
    if (!info) continue;
    if (info.isDirectory()) {
      await walk(full, rel);
    } else if (info.isFile()) {
      const bytes = await readFile(full);
      digests.set(rel, createHash("sha256").update(bytes).digest("hex"));
    }
  }
  return digests;
}

function diffDigestMaps(prevMap, nextMap, prefix = "") {
  const changed = [];
  const keys = new Set([...prevMap.keys(), ...nextMap.keys()]);
  for (const key of [...keys].sort()) {
    if (prevMap.get(key) !== nextMap.get(key)) {
      changed.push(`${prefix}${key}`);
    }
  }
  return changed;
}

async function computeMaterializedT3MobileChanges({ repoRoot, t3AppliedHeadDir, prevTag, t3Pin }) {
  const scratch = await mkdtemp(path.join(tmpdir(), "rubato-release-plan-"));
  const prevT3Dir = path.join(scratch, "t3-prev");
  const prevIntegrationDir = path.join(scratch, "integration-prev");
  let worktreeAdded = false;
  try {
    await mkdir(prevIntegrationDir, { recursive: true });
    execFileSync("git", ["-C", t3AppliedHeadDir, "worktree", "add", "--detach", prevT3Dir, t3Pin], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    worktreeAdded = true;

    const tarBuf = execFileSync("git", ["-C", repoRoot, "archive", `${prevTag}:harness/t3-integration`], {
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    execFileSync("tar", ["-x", "-C", prevIntegrationDir], {
      input: tarBuf,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const prevApplyPath = path.join(prevIntegrationDir, "apply.mjs");
    if (!existsSync(prevApplyPath)) {
      return { ok: false, reason: `Previous tag ${prevTag} has no harness/t3-integration/apply.mjs` };
    }
    execFileSync(process.execPath, [prevApplyPath, "--t3", prevT3Dir], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

    const targets = [...MOBILE_TREE_ROOTS, ...MOBILE_ROOT_FILES];
    const [prevDigests, headDigests] = await Promise.all([
      hashTreeFiles(prevT3Dir, targets),
      hashTreeFiles(t3AppliedHeadDir, targets),
    ]);
    return {
      ok: true,
      changedFiles: diffDigestMaps(prevDigests, headDigests, "t3:"),
    };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (worktreeAdded) {
      try {
        execFileSync("git", ["-C", t3AppliedHeadDir, "worktree", "remove", "--force", prevT3Dir], {
          stdio: "ignore",
        });
      } catch {
        // cleaned up by rm below
      }
    }
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Verify that a directory holds a valid, matching Rubato.apk + Rubato.json pair
 * before carrying it forward onto a new GitHub Release.
 */
export async function verifyAndroidReleasePair(dir) {
  const jsonPath = path.join(dir, "Rubato.json");
  const apkPath = path.join(dir, "Rubato.apk");
  if (!existsSync(jsonPath)) throw new Error(`Missing Rubato.json in ${dir}`);
  if (!existsSync(apkPath)) throw new Error(`Missing Rubato.apk in ${dir}`);

  const meta = JSON.parse(await readFile(jsonPath, "utf8"));
  if (!meta || typeof meta !== "object") throw new Error("Rubato.json is not a JSON object");
  if (!Number.isInteger(meta.versionCode) || meta.versionCode <= 0) {
    throw new Error(`Invalid versionCode in Rubato.json: ${meta.versionCode}`);
  }
  if (!Number.isInteger(meta.size) || meta.size <= 0) {
    throw new Error(`Invalid size in Rubato.json: ${meta.size}`);
  }
  if (typeof meta.sha256 !== "string" || !SHA256_HEX_RE.test(meta.sha256)) {
    throw new Error("Invalid sha256 in Rubato.json");
  }

  const apkBytes = await readFile(apkPath);
  if (apkBytes.length !== meta.size) {
    throw new Error(`Rubato.apk byte size (${apkBytes.length}) does not match Rubato.json (${meta.size})`);
  }
  const actualSha = createHash("sha256").update(apkBytes).digest("hex");
  if (actualSha !== meta.sha256.toLowerCase()) {
    throw new Error(`Rubato.apk SHA-256 (${actualSha}) does not match Rubato.json (${meta.sha256})`);
  }
  return { ok: true, versionCode: meta.versionCode, runtime: meta.runtime ?? null, size: meta.size, sha256: actualSha };
}

/**
 * Compute the complete release execution plan.
 */
export async function resolveReleasePlan({
  repoRoot = DEFAULT_REPO_ROOT,
  t3AppliedHeadDir = null,
  prevT3AppliedDir = null,
  prevT3PinOverride = null,
  repoChangedFilesOverride = null,
  currentTag = "",
  prevTag = null,
  forceAllPlatforms = false,
  skipMacos = false,
  skipWindows = false,
  skipAndroid = false,
  skipIos = false,
  mobileOta = false,
  dryRun = false,
  hasExpoToken = false,
  prevHasAndroidApk = false,
} = {}) {
  // A desktop release tag always ships both desktop OSes so every electron-updater feed
  // (latest-mac.yml and latest.yml) exists. Skip inputs only apply to manual dispatch runs.
  if (currentTag) {
    skipMacos = false;
    skipWindows = false;
  }

  const resolvedRepo = path.resolve(repoRoot);
  const headUpstreamRaw = JSON.parse(
    await readFile(path.join(resolvedRepo, "harness/t3-integration/upstream.json"), "utf8"),
  );
  const headT3Pin = String(headUpstreamRaw.upstreamCommit || "");

  // Explicit manual mobile_ota override
  if (mobileOta) {
    return {
      prevTag: prevTag || null,
      mobileChange: "js-only-forced",
      changedMobileFiles: [],
      runMacos: !skipMacos,
      runWindows: !skipWindows,
      runAndroid: false,
      runIos: false,
      runMobileOta: !dryRun,
      carryAndroidFrom: !skipAndroid && !dryRun && prevTag && prevHasAndroidApk ? prevTag : "",
      reason: "Explicit mobile_ota input enabled",
    };
  }

  if (forceAllPlatforms) {
    return {
      prevTag: prevTag || null,
      mobileChange: "forced",
      changedMobileFiles: [],
      runMacos: !skipMacos,
      runWindows: !skipWindows,
      runAndroid: !skipAndroid,
      runIos: !skipIos,
      runMobileOta: false,
      carryAndroidFrom: "",
      reason: "force_all_platforms input enabled",
    };
  }

  const resolvedPrevTag = prevTag || findPreviousReleaseTag(resolvedRepo, { currentTag });
  // A failed release still leaves a Git tag. Without its published Android pair
  // we cannot assume its mobile changes reached TestFlight either.
  if (!resolvedPrevTag || (currentTag && !dryRun && !prevHasAndroidApk)) {
    return {
      prevTag: resolvedPrevTag || null,
      mobileChange: "native",
      changedMobileFiles: [],
      runMacos: !skipMacos,
      runWindows: !skipWindows,
      runAndroid: !skipAndroid,
      runIos: !skipIos,
      runMobileOta: false,
      carryAndroidFrom: "",
      reason: resolvedPrevTag
        ? `No published Android pair for ${resolvedPrevTag}; rebuilding both mobile platforms`
        : "No previous release tag found in git history; building all non-skipped platforms",
    };
  }

  // Check if upstream T3 commit changed since prevTag
  let prevT3Pin = prevT3PinOverride;
  if (!prevT3Pin) {
    const prevUpstreamText = git(resolvedRepo, ["show", `${resolvedPrevTag}:harness/t3-integration/upstream.json`], {
      allowFail: true,
    });
    try {
      prevT3Pin = prevUpstreamText ? String(JSON.parse(prevUpstreamText).upstreamCommit || "") : null;
    } catch {
      prevT3Pin = null;
    }
  }

  if (!prevT3Pin || prevT3Pin !== headT3Pin) {
    return {
      prevTag: resolvedPrevTag,
      mobileChange: "native",
      changedMobileFiles: ["harness/t3-integration/upstream.json"],
      runMacos: !skipMacos,
      runWindows: !skipWindows,
      runAndroid: !skipAndroid,
      runIos: !skipIos,
      runMobileOta: false,
      carryAndroidFrom: "",
      reason: `Pinned T3 commit changed (${prevT3Pin || "unknown"} -> ${headT3Pin}); full native mobile builds required`,
    };
  }

  // Collect repo-side mobile build/asset file diffs between prevTag and HEAD
  let repoChangedFiles = repoChangedFilesOverride;
  if (!Array.isArray(repoChangedFiles)) {
    const rawDiff = git(resolvedRepo, ["diff", "--name-only", `${resolvedPrevTag}..HEAD`], { allowFail: true });
    if (rawDiff === null) {
      return {
        prevTag: resolvedPrevTag,
        mobileChange: "native",
        changedMobileFiles: [],
        runMacos: !skipMacos,
        runWindows: !skipWindows,
        runAndroid: !skipAndroid,
        runIos: !skipIos,
        runMobileOta: false,
        carryAndroidFrom: "",
        reason: `Could not diff ${resolvedPrevTag}..HEAD; defaulting to full builds`,
      };
    }
    repoChangedFiles = rawDiff
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const repoMobileChanged = repoChangedFiles.filter((rel) =>
    RUBATO_MOBILE_BUILD_PREFIXES.some((prefix) => rel.startsWith(prefix)),
  );

  // Materialize previous tag's overlay onto T3 and compare mobile-reachable files
  let t3MobileChanged = [];
  if (prevT3AppliedDir && t3AppliedHeadDir && existsSync(prevT3AppliedDir) && existsSync(t3AppliedHeadDir)) {
    const targets = [...MOBILE_TREE_ROOTS, ...MOBILE_ROOT_FILES];
    const [prevDigests, headDigests] = await Promise.all([
      hashTreeFiles(path.resolve(prevT3AppliedDir), targets),
      hashTreeFiles(path.resolve(t3AppliedHeadDir), targets),
    ]);
    t3MobileChanged = diffDigestMaps(prevDigests, headDigests, "t3:");
  } else if (t3AppliedHeadDir && existsSync(t3AppliedHeadDir)) {
    const mat = await computeMaterializedT3MobileChanges({
      repoRoot: resolvedRepo,
      t3AppliedHeadDir: path.resolve(t3AppliedHeadDir),
      prevTag: resolvedPrevTag,
      t3Pin: headT3Pin,
    });
    if (!mat.ok) {
      return {
        prevTag: resolvedPrevTag,
        mobileChange: "native",
        changedMobileFiles: repoMobileChanged,
        runMacos: !skipMacos,
        runWindows: !skipWindows,
        runAndroid: !skipAndroid,
        runIos: !skipIos,
        runMobileOta: false,
        carryAndroidFrom: "",
        reason: `Overlay materialization comparison fallback (${mat.reason}); running full builds`,
      };
    }
    t3MobileChanged = mat.changedFiles;
  } else {
    // Fallback if no T3 checkout was supplied: any harness/t3-integration change outside packaging/desktop-only triggers conservative check
    const anyOverlayChanged = repoChangedFiles.some(
      (f) => f.startsWith("harness/t3-integration/") && !f.startsWith("harness/t3-integration/packaging/"),
    );
    if (anyOverlayChanged && repoMobileChanged.length === 0) {
      return {
        prevTag: resolvedPrevTag,
        mobileChange: "native",
        changedMobileFiles: repoChangedFiles.filter((f) => f.startsWith("harness/t3-integration/")),
        runMacos: !skipMacos,
        runWindows: !skipWindows,
        runAndroid: !skipAndroid,
        runIos: !skipIos,
        runMobileOta: false,
        carryAndroidFrom: "",
        reason: "No materialized T3 directory provided to verify shared overlays; running full builds",
      };
    }
  }

  const allMobileCandidates = [...new Set([...repoMobileChanged, ...t3MobileChanged])];
  let hasNativeChange = false;
  let hasJsChange = false;
  const effectiveMobileFiles = [];

  for (const file of allMobileCandidates) {
    const kind = classifyMobileChangedPath(file);
    if (kind === "native") {
      hasNativeChange = true;
      effectiveMobileFiles.push(file);
    } else if (kind === "js") {
      hasJsChange = true;
      effectiveMobileFiles.push(file);
    }
  }

  if (!hasNativeChange && !hasJsChange) {
    const canCarryAndroid = !skipAndroid && (dryRun || prevHasAndroidApk);
    return {
      prevTag: resolvedPrevTag,
      mobileChange: "none",
      changedMobileFiles: [],
      runMacos: !skipMacos,
      runWindows: !skipWindows,
      runAndroid: !skipAndroid && !canCarryAndroid,
      runIos: false,
      runMobileOta: false,
      carryAndroidFrom: !skipAndroid && !dryRun && prevHasAndroidApk ? resolvedPrevTag : "",
      reason: prevHasAndroidApk || dryRun
        ? `Zero mobile changes since ${resolvedPrevTag}; skipping iOS & Android native builds${!dryRun && prevHasAndroidApk ? ` and carrying forward verified Android APK from ${resolvedPrevTag}` : ""}`
        : `Zero mobile changes since ${resolvedPrevTag}; skipping iOS build, but ${resolvedPrevTag} has no Android APK asset to carry forward so Android will build`,
    };
  }

  if (!hasNativeChange && hasJsChange) {
    if (hasExpoToken && !dryRun) {
      const canCarryAndroid = !skipAndroid && prevHasAndroidApk;
      return {
        prevTag: resolvedPrevTag,
        mobileChange: "js-only",
        changedMobileFiles: effectiveMobileFiles,
        runMacos: !skipMacos,
        runWindows: !skipWindows,
        runAndroid: !skipAndroid && !canCarryAndroid,
        runIos: false,
        runMobileOta: true,
        carryAndroidFrom: canCarryAndroid ? resolvedPrevTag : "",
        reason: `JS-only mobile changes (${effectiveMobileFiles.length} file(s)) since ${resolvedPrevTag} with identical native fingerprint inputs; publishing EAS OTA update${canCarryAndroid ? ` and carrying forward base Android APK from ${resolvedPrevTag}` : ""}`,
      };
    }
    return {
      prevTag: resolvedPrevTag,
      mobileChange: "js-only-fallback-native",
      changedMobileFiles: effectiveMobileFiles,
      runMacos: !skipMacos,
      runWindows: !skipWindows,
      runAndroid: !skipAndroid,
      runIos: !skipIos,
      runMobileOta: false,
      carryAndroidFrom: "",
      reason: dryRun
        ? `JS-only mobile changes (${effectiveMobileFiles.length} file(s)) since ${resolvedPrevTag} in dry_run mode; running native verification builds`
        : `JS-only mobile changes (${effectiveMobileFiles.length} file(s)) since ${resolvedPrevTag}, but EXPO_TOKEN is not configured; falling back to full native builds`,
    };
  }

  return {
    prevTag: resolvedPrevTag,
    mobileChange: "native",
    changedMobileFiles: effectiveMobileFiles,
    runMacos: !skipMacos,
    runWindows: !skipWindows,
    runAndroid: !skipAndroid,
    runIos: !skipIos,
    runMobileOta: false,
    carryAndroidFrom: "",
    reason: `Native mobile inputs changed (${effectiveMobileFiles.length} file(s)) since ${resolvedPrevTag}; running full Android & iOS builds`,
  };
}

function parseBool(v) {
  return v === true || v === "true" || v === "1";
}

async function parseCli(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") opts.repoRoot = argv[++i];
    else if (a === "--t3-dir") opts.t3AppliedHeadDir = argv[++i];
    else if (a === "--prev-t3-dir") opts.prevT3AppliedDir = argv[++i];
    else if (a === "--prev-t3-pin") opts.prevT3PinOverride = argv[++i];
    else if (a === "--repo-changed-file") {
      const p = argv[++i];
      opts.repoChangedFilesOverride = p && existsSync(p)
        ? (await readFile(p, "utf8")).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
        : [];
    }
    else if (a === "--current-tag") opts.currentTag = argv[++i] ?? "";
    else if (a === "--prev-tag") opts.prevTag = argv[++i] ?? "";
    else if (a === "--force-all") opts.forceAllPlatforms = parseBool(argv[++i] ?? "true");
    else if (a === "--skip-macos") opts.skipMacos = parseBool(argv[++i] ?? "true");
    else if (a === "--skip-windows") opts.skipWindows = parseBool(argv[++i] ?? "true");
    else if (a === "--skip-android") opts.skipAndroid = parseBool(argv[++i] ?? "true");
    else if (a === "--skip-ios") opts.skipIos = parseBool(argv[++i] ?? "true");
    else if (a === "--mobile-ota") opts.mobileOta = parseBool(argv[++i] ?? "true");
    else if (a === "--dry-run") opts.dryRun = parseBool(argv[++i] ?? "true");
    else if (a === "--has-expo-token") opts.hasExpoToken = parseBool(argv[++i] ?? "true");
    else if (a === "--prev-has-android-apk") opts.prevHasAndroidApk = parseBool(argv[++i] ?? "true");
    else if (a === "--github-output") opts.githubOutput = argv[++i];
    else if (a === "--github-summary") opts.githubSummary = argv[++i];
    else if (a === "--verify-android-pair") opts.verifyAndroidPairDir = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = await parseCli(process.argv.slice(2));
  if (opts.verifyAndroidPairDir) {
    const verified = await verifyAndroidReleasePair(path.resolve(opts.verifyAndroidPairDir));
    process.stdout.write(`${JSON.stringify(verified, null, 2)}\n`);
    process.exit(0);
  }

  const plan = await resolveReleasePlan(opts);
  if (opts.githubOutput) {
    const { appendFile } = await import("node:fs/promises");
    const lines = [
      `prev_tag=${plan.prevTag ?? ""}`,
      `mobile_change=${plan.mobileChange}`,
      `run_macos=${plan.runMacos}`,
      `run_windows=${plan.runWindows}`,
      `run_android=${plan.runAndroid}`,
      `run_ios=${plan.runIos}`,
      `run_mobile_ota=${plan.runMobileOta}`,
      `carry_android_from=${plan.carryAndroidFrom}`,
    ];
    await appendFile(opts.githubOutput, `${lines.join("\n")}\n`, "utf8");
  }
  if (opts.githubSummary) {
    const { appendFile } = await import("node:fs/promises");
    const md = [
      "### Release Platform Plan",
      "",
      `- **Previous tag**: \`${plan.prevTag || "none"}\``,
      `- **Mobile change**: \`${plan.mobileChange}\``,
      `- **Reason**: ${plan.reason}`,
      `- **Jobs**: macOS=\`${plan.runMacos}\`, Windows=\`${plan.runWindows}\`, Android=\`${plan.runAndroid}\`${plan.carryAndroidFrom ? ` (carry-forward from \`${plan.carryAndroidFrom}\`)` : ""}, iOS=\`${plan.runIos}\`, Mobile OTA=\`${plan.runMobileOta}\``,
      ...(plan.changedMobileFiles.length > 0
        ? [
            `- **Changed mobile inputs (${plan.changedMobileFiles.length})**: ${plan.changedMobileFiles
              .slice(0, 15)
              .map((f) => `\`${f}\``)
              .join(", ")}${plan.changedMobileFiles.length > 15 ? ", ..." : ""}`,
          ]
        : []),
      "",
    ].join("\n");
    await appendFile(opts.githubSummary, `${md}\n`, "utf8");
  }
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
}
