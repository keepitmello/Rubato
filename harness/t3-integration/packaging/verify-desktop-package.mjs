#!/usr/bin/env node
// Post-package smoke verifier for Rubato desktop builds (macOS arm64 & Windows x64).
// Verifies Rubato identity, app.rubato.t3, Resources/rubato/ completeness,
// app-update.yml feed, zero "T3 Code" branding leaks, and zero wrong-platform binaries.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, lstat, mkdtemp, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CALL_VENDOR, callBundledBinaries } from "./call-runtime.mjs";
import { RUBATO_APP_ID, RUBATO_PRODUCT_NAME, RUBATO_PUBLISH_CONFIG } from "./electron-builder.rubato.mjs";
import { findStrippedImportTargets, parseTarget, readEngineReceiptProtectedPaths, shouldStripPath } from "./stage-rubato-bundle.mjs";
import { validateCandidateStage } from "../../pi-runtime/features/rubato-components/validate-stage.mjs";
import {
  BUNDLE_ARCHIVE_FILENAME,
  BUNDLE_ARCHIVE_MANIFEST,
  extractBundleArchive,
  validateBundleArchiveManifest,
} from "../../rubato-pi/src/bundle-archive.mjs";

const REQUIRED_BUNDLE_FIELDS = ["version", "commit", "t3Commit", "platform", "arch", "builtAt"];
const REQUIRED_RUBATO_DIRS = [
  "engine/pi",
  "engine/plugin",
  "harness/pi-server",
  "harness/rubato-pi",
  "harness/t3-integration/src",
  "harness/prompts/.build",
  "harness/skills",
  "harness/companion",
  "harness/scheduler",
];
const REQUIRED_PROMPT_FILES = [
  "harness/prompts/.build/lead.pi.md",
  "harness/prompts/.build/teammate.pi.md",
  "harness/prompts/.build/agent.pi.md",
];

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse simple string values out of an XML Info.plist (with plutil fallback on macOS
 * if electron-builder produced a binary plist).
 */
export async function asarHasEntry(asarPath, relPosixPath) {
  return (await readAsarEntry(asarPath, relPosixPath)) !== null;
}

export async function readAsarHeader(asarPath) {
  const fh = await open(asarPath, "r");
  try {
    const prefix = Buffer.alloc(16);
    const { bytesRead } = await fh.read(prefix, 0, 16, 0);
    if (bytesRead < 16 || prefix.readUInt32LE(0) !== 4) {
      throw new Error(`Invalid ASAR pickle header in ${asarPath}`);
    }
    const stringLen = prefix.readUInt32LE(12);
    if (stringLen === 0 || stringLen > 64 * 1024 * 1024) {
      throw new Error(`Invalid ASAR header length (${stringLen}) in ${asarPath}`);
    }
    const jsonBuf = Buffer.alloc(stringLen);
    const readJson = await fh.read(jsonBuf, 0, stringLen, 16);
    if (readJson.bytesRead < stringLen) {
      throw new Error(`Truncated ASAR header in ${asarPath}`);
    }
    return JSON.parse(jsonBuf.toString("utf8"));
  } finally {
    await fh.close();
  }
}

export async function readAsarEntry(asarPath, relPosixPath) {
  const header = await readAsarHeader(asarPath);
  let node = header;
  for (const part of relPosixPath.replace(/\\/g, "/").replace(/^\/+/, "").split("/")) {
    if (!node || typeof node !== "object" || !node.files || !(part in node.files)) {
      return null;
    }
    node = node.files[part];
  }
  return node && typeof node === "object" ? node : null;
}

export async function inspectAsarHeader(asarPath) {
  const header = await readAsarHeader(asarPath);
  const backslashLinks = [];
  const unpackedFiles = [];
  const walk = (node, rel) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.link === "string" && node.link.includes("\\")) {
      backslashLinks.push({ path: rel, link: node.link });
    }
    if (node.files && typeof node.files === "object") {
      for (const [name, child] of Object.entries(node.files)) {
        walk(child, rel ? `${rel}/${name}` : name);
      }
    } else if (node.unpacked === true && rel) {
      unpackedFiles.push(rel);
    }
  };
  walk(header, "");
  return { backslashLinks, unpackedFiles };
}

async function verifyT3Backend(resourcesDir, platform, checks, errors, rubatoDir = path.join(resourcesDir, "rubato")) {
  const appAsar = path.join(resourcesDir, "app.asar");
  const unpackedBackend = path.join(resourcesDir, "app", "apps", "server", "dist", "bin.mjs");
  const serverAsar = path.join(resourcesDir, "server.asar");

  const verifyClientAssetsInAsar = async (asarPath, asarLabel) => {
    if (!(await asarHasEntry(asarPath, "apps/server/dist/client/index.html"))) {
      errors.push(`${asarLabel} is missing packaged web client apps/server/dist/client/index.html (${asarPath})`);
    } else {
      checks.push(`Packaged web client present in ${asarLabel} (apps/server/dist/client/index.html)`);
    }
    const splashEntry = await readAsarEntry(asarPath, "apps/server/dist/client/apple-touch-icon.png");
    const expectedIconPath = path.join(
      rubatoDir,
      "harness",
      "t3-integration",
      "assets",
      "web",
      "apple-touch-icon.png",
    );
    if (!splashEntry) {
      errors.push(`${asarLabel} is missing packaged web splash icon apps/server/dist/client/apple-touch-icon.png`);
    } else if (!(await exists(expectedIconPath))) {
      errors.push(`Missing reference Rubato splash icon at ${expectedIconPath}`);
    } else {
      const expectedSha = createHash("sha256").update(await readFile(expectedIconPath)).digest("hex");
      const actualSha = splashEntry.integrity?.hash;
      if (!actualSha) {
        errors.push(
          `Packaged web splash icon in ${asarLabel} (apps/server/dist/client/apple-touch-icon.png) is missing ASAR integrity hash`,
        );
      } else if (actualSha !== expectedSha) {
        errors.push(
          `Packaged web splash icon in ${asarLabel} (apps/server/dist/client/apple-touch-icon.png) does not match Rubato icon (expected ${expectedSha.slice(0, 12)}, got ${actualSha.slice(0, 12)})`,
        );
      } else {
        checks.push(`Packaged web splash icon in ${asarLabel} matches Rubato apple-touch-icon.png`);
      }
    }
  };

  if (platform === "darwin") {
    if (await exists(appAsar)) {
      try {
        if (await asarHasEntry(appAsar, "apps/server/dist/bin.mjs")) {
          checks.push("T3 backend present in app.asar (apps/server/dist/bin.mjs)");
          if (await asarHasEntry(appAsar, "apps/web/dist/index.html")) {
            errors.push("app.asar duplicates apps/web/dist alongside apps/server/dist/client (~200MB bloat)");
          }
          await verifyClientAssetsInAsar(appAsar, "app.asar");
          return;
        }
        errors.push(`app.asar is missing T3 backend entry apps/server/dist/bin.mjs (${appAsar})`);
      } catch (err) {
        errors.push(`Unreadable app.asar (${appAsar}): ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    if (await exists(unpackedBackend)) {
      checks.push("T3 backend present in unpacked app (apps/server/dist/bin.mjs)");
      return;
    }
    errors.push(`Missing T3 backend: neither app.asar nor app/apps/server/dist/bin.mjs found in ${resourcesDir}`);
    return;
  }

  if (await exists(serverAsar)) {
    try {
      if (await asarHasEntry(serverAsar, "apps/server/dist/bin.mjs")) {
        checks.push("T3 backend present in server.asar (apps/server/dist/bin.mjs)");
        await verifyClientAssetsInAsar(serverAsar, "server.asar");
        const serverAudit = await inspectAsarHeader(serverAsar);
        if (serverAudit.backslashLinks.length > 0) {
          const sample = serverAudit.backslashLinks
            .slice(0, 5)
            .map((item) => `${item.path} -> ${item.link}`)
            .join(", ");
          errors.push(
            `server.asar contains ${serverAudit.backslashLinks.length} Windows backslash symlink(s) that Electron cannot resolve (e.g. ${sample})`,
          );
        } else {
          checks.push("server.asar header has zero backslash symlinks");
        }
        if (serverAudit.unpackedFiles.length > 0) {
          const unpackedRoot = `${serverAsar}.unpacked`;
          const missingUnpacked = [];
          for (const rel of serverAudit.unpackedFiles) {
            if (!(await exists(path.join(unpackedRoot, ...rel.split("/"))))) {
              missingUnpacked.push(rel);
            }
          }
          if (missingUnpacked.length > 0) {
            errors.push(
              `server.asar.unpacked is missing ${missingUnpacked.length} unpacked native file(s) (e.g. ${missingUnpacked.slice(0, 5).join(", ")})`,
            );
          } else {
            checks.push(`server.asar.unpacked carries all ${serverAudit.unpackedFiles.length} unpacked file(s)`);
          }
        }
        if (await exists(appAsar)) {
          const appAudit = await inspectAsarHeader(appAsar);
          if (appAudit.backslashLinks.length > 0) {
            const sample = appAudit.backslashLinks
              .slice(0, 5)
              .map((item) => `${item.path} -> ${item.link}`)
              .join(", ");
            errors.push(
              `app.asar contains ${appAudit.backslashLinks.length} Windows backslash symlink(s) (e.g. ${sample})`,
            );
          } else {
            checks.push("app.asar header has zero backslash symlinks");
          }
        }
        return;
      }
      errors.push(`server.asar is missing T3 backend entry apps/server/dist/bin.mjs (${serverAsar})`);
      return;
    } catch (err) {
      errors.push(`Unreadable server.asar (${serverAsar}): ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }
  if (await exists(appAsar)) {
    try {
      if (await asarHasEntry(appAsar, "apps/server/dist/bin.mjs")) {
        checks.push("T3 backend present in app.asar (apps/server/dist/bin.mjs)");
        return;
      }
    } catch (err) {
      errors.push(`Unreadable app.asar (${appAsar}): ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }
  if (await exists(unpackedBackend)) {
    checks.push("T3 backend present in unpacked app (apps/server/dist/bin.mjs)");
    return;
  }
  errors.push(`Missing T3 backend: neither server.asar nor app.asar with apps/server/dist/bin.mjs found in ${resourcesDir}`);
}

export function readPlistXml(plistPath, rawBuffer) {
  let text = rawBuffer.toString("utf8");
  if (rawBuffer.subarray(0, 6).toString("ascii") === "bplist" && process.platform === "darwin") {
    text = execFileSync("plutil", ["-convert", "xml1", "-o", "-", plistPath], { encoding: "utf8" });
  }
  const getString = (key) => {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = text.match(new RegExp(`<key>${escaped}<\\/key>\\s*<string>([^<]*)<\\/string>`));
    return match ? match[1] : null;
  };
  return { rawText: text, getString };
}

async function walkFiles(dir, prefix = "") {
  const entries = await readdir(dir, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walkFiles(full, rel)));
    } else {
      out.push(rel);
    }
  }
  return out;
}

/**
 * Verify a packaged macOS Rubato.app or Windows win-unpacked directory.
 */
export async function verifyDesktopPackage({
  appPath,
  target = `${process.platform}-${process.arch}`,
  expectedVersion,
  expectUpdater = true,
  artifactsDir,
} = {}) {
  if (!appPath) throw new Error("verifyDesktopPackage requires appPath");
  const resolvedApp = path.resolve(appPath);
  const parsed = parseTarget(target);
  const errors = [];
  const checks = [];

  if (!(await exists(resolvedApp))) {
    return { ok: false, target: parsed.key, checks, errors: [`Packaged app path does not exist: ${resolvedApp}`] };
  }

  let resourcesDir;
  if (parsed.platform === "darwin") {
    resourcesDir = path.join(resolvedApp, "Contents", "Resources");
    const infoPlistPath = path.join(resolvedApp, "Contents", "Info.plist");
    if (!(await exists(infoPlistPath))) {
      errors.push(`Missing Info.plist at ${infoPlistPath}`);
    } else {
      const plist = readPlistXml(infoPlistPath, await readFile(infoPlistPath));
      const bundleId = plist.getString("CFBundleIdentifier");
      const bundleName = plist.getString("CFBundleName") || plist.getString("CFBundleDisplayName");
      const shortVersion = plist.getString("CFBundleShortVersionString");

      if (bundleId !== RUBATO_APP_ID) {
        errors.push(`Expected CFBundleIdentifier "${RUBATO_APP_ID}", got "${bundleId}"`);
      } else {
        checks.push(`CFBundleIdentifier=${bundleId}`);
      }
      if (bundleName !== RUBATO_PRODUCT_NAME) {
        errors.push(`Expected CFBundleName/DisplayName "${RUBATO_PRODUCT_NAME}", got "${bundleName}"`);
      } else {
        checks.push(`CFBundleName=${bundleName}`);
      }
      if (expectedVersion && shortVersion !== expectedVersion) {
        errors.push(`Expected CFBundleShortVersionString "${expectedVersion}", got "${shortVersion}"`);
      }
      if (/T3\s*Code/i.test(plist.rawText)) {
        errors.push("Branding leak: Info.plist still contains 'T3 Code'");
      } else {
        checks.push("Info.plist has zero 'T3 Code' branding leaks");
      }
    }
  } else if (parsed.platform === "win32") {
    resourcesDir = path.join(resolvedApp, "resources");
    const exePath = path.join(resolvedApp, `${RUBATO_PRODUCT_NAME}.exe`);
    if (!(await exists(exePath))) {
      errors.push(`Missing Windows executable: ${exePath}`);
    } else {
      checks.push(`Executable=${RUBATO_PRODUCT_NAME}.exe`);
    }
    const entries = await readdir(resolvedApp);
    const leakedExe = entries.find((name) => /t3\s*code/i.test(name));
    if (leakedExe) {
      errors.push(`Branding leak: found T3 Code file in unpacked Windows app: ${leakedExe}`);
    } else {
      checks.push("Windows unpacked directory has zero 'T3 Code' branding leaks");
    }
  }

  // Check app-update.yml
  if (expectUpdater) {
    const updateYmlPath = path.join(resourcesDir, "app-update.yml");
    if (!(await exists(updateYmlPath))) {
      errors.push(`Missing updater manifest: ${updateYmlPath}`);
    } else {
      const yml = await readFile(updateYmlPath, "utf8");
      if (!yml.includes(`owner: ${RUBATO_PUBLISH_CONFIG.owner}`) || !yml.includes(`repo: ${RUBATO_PUBLISH_CONFIG.repo}`)) {
        errors.push(`app-update.yml does not point to ${RUBATO_PUBLISH_CONFIG.owner}/${RUBATO_PUBLISH_CONFIG.repo}`);
      } else {
        checks.push(`app-update.yml points to ${RUBATO_PUBLISH_CONFIG.owner}/${RUBATO_PUBLISH_CONFIG.repo}`);
      }
      if (/T3\s*Code/i.test(yml)) {
        errors.push("Branding leak: app-update.yml contains 'T3 Code'");
      }
    }
  }

  let rubatoDir = null;
  let tempExtractDir = null;
  let archiveManifest = null;

  try {
    if (parsed.platform === "win32") {
      const looseRubatoDir = path.join(resourcesDir, "rubato");
      if (await exists(looseRubatoDir)) {
        errors.push(
          `Unexpected loose rubato directory in Windows package (must ship single archive only): ${looseRubatoDir}`,
        );
      } else {
        checks.push("Windows package has zero loose resources/rubato directory");
      }

      const archiveManifestPath = path.join(resourcesDir, BUNDLE_ARCHIVE_MANIFEST);
      const defaultArchivePath = path.join(resourcesDir, BUNDLE_ARCHIVE_FILENAME);
      if (!(await exists(archiveManifestPath))) {
        errors.push(`Missing Windows bundle archive manifest: ${archiveManifestPath}`);
      } else {
        try {
          archiveManifest = JSON.parse(await readFile(archiveManifestPath, "utf8"));
          const manifestErrors = validateBundleArchiveManifest(archiveManifest);
          for (const err of manifestErrors) {
            errors.push(`rubato-bundle.json: ${err}`);
          }
          if (archiveManifest.archive !== BUNDLE_ARCHIVE_FILENAME) {
            errors.push(
              `rubato-bundle.json archive mismatch: expected ${BUNDLE_ARCHIVE_FILENAME}, got ${archiveManifest.archive}`,
            );
          }
          if (archiveManifest.platform !== parsed.platform || archiveManifest.arch !== parsed.arch) {
            errors.push(
              `rubato-bundle.json target mismatch: expected ${parsed.platform}-${parsed.arch}, got ${archiveManifest.platform}-${archiveManifest.arch}`,
            );
          }
          if (expectedVersion && archiveManifest.version !== expectedVersion) {
            errors.push(
              `rubato-bundle.json version mismatch: expected ${expectedVersion}, got ${archiveManifest.version}`,
            );
          }
        } catch (err) {
          errors.push(`Invalid rubato-bundle.json: ${err instanceof Error ? err.message : String(err)}`);
          archiveManifest = null;
        }
      }

      const archivePath =
        archiveManifest && typeof archiveManifest.archive === "string"
          ? path.join(resourcesDir, archiveManifest.archive)
          : defaultArchivePath;
      if (!(await exists(archivePath))) {
        errors.push(`Missing Windows bundle archive: ${archivePath}`);
      } else if (archiveManifest) {
        const archiveStat = await stat(archivePath);
        if (archiveStat.size !== archiveManifest.archiveBytes) {
          errors.push(
            `rubato-bundle.json archiveBytes mismatch: expected ${archiveManifest.archiveBytes}, got ${archiveStat.size}`,
          );
        }
        tempExtractDir = await mkdtemp(path.join(tmpdir(), "rubato-verify-bundle-"));
        try {
          const extracted = await extractBundleArchive(archivePath, tempExtractDir, {
            expectedSha256: archiveManifest.sha256,
            totalFiles: archiveManifest.fileCount,
            totalBytes: archiveManifest.unpackedBytes,
          });
          if (extracted.filesExtracted !== archiveManifest.fileCount) {
            errors.push(
              `rubato-bundle.json fileCount mismatch: expected ${archiveManifest.fileCount}, extracted ${extracted.filesExtracted}`,
            );
          }
          if (extracted.bytesExtracted !== archiveManifest.unpackedBytes) {
            errors.push(
              `rubato-bundle.json unpackedBytes mismatch: expected ${archiveManifest.unpackedBytes}, extracted ${extracted.bytesExtracted}`,
            );
          }
          rubatoDir = tempExtractDir;
          checks.push(
            `Windows bundle archive verified & extracted (${extracted.filesExtracted} files, ${archiveManifest.archiveBytes} bytes, sha256=${archiveManifest.sha256.slice(0, 12)})`,
          );
        } catch (err) {
          errors.push(
            `Windows bundle archive extraction/integrity failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } else {
      rubatoDir = path.join(resourcesDir, "rubato");
      if (!(await exists(rubatoDir))) {
        errors.push(`Missing bundled Rubato directory: ${rubatoDir}`);
        rubatoDir = null;
      }
    }

    // Verify T3 backend (apps/server/dist/bin.mjs inside app.asar / server.asar)
    await verifyT3Backend(resourcesDir, parsed.platform, checks, errors, rubatoDir ?? path.join(resourcesDir, "rubato"));

    if (!rubatoDir) {
      return { ok: false, target: parsed.key, checks, errors };
    }

  // Check bundle.json
  const bundleJsonPath = path.join(rubatoDir, "bundle.json");
  if (!(await exists(bundleJsonPath))) {
    errors.push(`Missing bundle.json at ${bundleJsonPath}`);
  } else {
    try {
      const bundle = JSON.parse(await readFile(bundleJsonPath, "utf8"));
      for (const field of REQUIRED_BUNDLE_FIELDS) {
        if (typeof bundle[field] !== "string" || !bundle[field].trim()) {
          errors.push(`bundle.json missing or empty required field "${field}"`);
        }
      }
      if (bundle.platform !== parsed.platform || bundle.arch !== parsed.arch) {
        errors.push(`bundle.json target mismatch: expected ${parsed.platform}-${parsed.arch}, got ${bundle.platform}-${bundle.arch}`);
      }
      if (expectedVersion && bundle.version !== expectedVersion) {
        errors.push(`bundle.json version mismatch: expected ${expectedVersion}, got ${bundle.version}`);
      }
      if (archiveManifest) {
        if (bundle.version !== archiveManifest.version) {
          errors.push(`bundle.json version (${bundle.version}) does not match rubato-bundle.json (${archiveManifest.version})`);
        }
        if (bundle.commit !== archiveManifest.commit) {
          errors.push(`bundle.json commit (${bundle.commit}) does not match rubato-bundle.json (${archiveManifest.commit})`);
        }
      }
      if (errors.length === 0) {
        checks.push(`bundle.json valid (${bundle.version}, ${bundle.platform}-${bundle.arch})`);
      }
    } catch (err) {
      errors.push(`Invalid bundle.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Check required subdirectories and prompt build outputs
  for (const rel of REQUIRED_RUBATO_DIRS) {
    const full = path.join(rubatoDir, rel);
    if (!(await exists(full))) {
      errors.push(`Missing required bundle directory: rubato/${rel}`);
    } else {
      const items = await readdir(full);
      if (items.length === 0) {
        errors.push(`Required bundle directory is empty: rubato/${rel}`);
      }
    }
  }
  const engineReceipt = path.join(rubatoDir, "engine", "pi", "rubato-install.json");
  if (!(await exists(engineReceipt))) {
    errors.push("Missing Pi engine receipt: rubato/engine/pi/rubato-install.json");
  }

  for (const rel of REQUIRED_PROMPT_FILES) {
    const full = path.join(rubatoDir, rel);
    if (!(await exists(full))) {
      errors.push(`Missing built prompt file: rubato/${rel}`);
    }
  }

  // Verify engine/pi receipt integrity paths exist and exempt them from strip scan
  const { files: engineReceiptFiles, withAncestors: engineProtectedPaths } = await readEngineReceiptProtectedPaths(
    path.join(rubatoDir, "engine", "pi"),
  );
  const missingReceiptFiles = [];
  for (const rel of engineReceiptFiles) {
    if (!(await exists(path.join(rubatoDir, rel)))) {
      missingReceiptFiles.push(rel);
    }
  }
  if (missingReceiptFiles.length > 0) {
    errors.push(
      `engine/pi is missing ${missingReceiptFiles.length} file(s) required by rubato-pi-stage.json: ${missingReceiptFiles.slice(0, 10).join(", ")}`,
    );
  } else if (engineReceiptFiles.size > 0) {
    checks.push(`engine/pi receipt integrity complete (${engineReceiptFiles.size} sealed files present)`);
  }

  for (const { binary } of callBundledBinaries(parsed.key)) {
    const rel = `${CALL_VENDOR}/${binary}`;
    const info = await lstat(path.join(rubatoDir, rel)).catch(() => null);
    if (!info?.isFile() || !info.size) errors.push(`Missing or empty call runtime: ${rel}`);
    else if (parsed.platform === "darwin" && !(info.mode & 0o111)) errors.push(`Call runtime is not executable: ${rel}`);
    else checks.push(`Bundled call runtime: ${rel}`);
  }

  // Verify companion-dream dynamic import and call-agent openai/resources/evals survived staging
  const dreamChildEnv = path.join(rubatoDir, "packages", "rubato-runtime", "src", "dream", "child-env.ts");
  if (!(await exists(dreamChildEnv))) {
    errors.push("Missing companion-dream helper: rubato/packages/rubato-runtime/src/dream/child-env.ts");
  }
  const callOpenaiDir = path.join(rubatoDir, "harness", "companion", "call-agent", "node_modules", "openai");
  const rootOpenaiDir = path.join(rubatoDir, "node_modules", "openai");
  const openaiDir = (await exists(callOpenaiDir)) ? callOpenaiDir : rootOpenaiDir;
  if (await exists(openaiDir)) {
    const evalsEntry = path.join(openaiDir, "resources", "evals", "evals.mjs");
    if (!(await exists(evalsEntry))) {
      errors.push("call-agent openai/resources/evals/evals.mjs was stripped (breaks voice calls)");
    } else {
      checks.push("call-agent openai/resources/evals intact");
    }
  }

  // Verify top-level rubato/node_modules survived electron-builder extraResources copy
  if (await exists(path.join(rubatoDir, "harness", "pi-runtime", "features", "session-title", "session-title.mjs"))) {
    const jsoncPkg = path.join(rubatoDir, "node_modules", "jsonc-parser", "package.json");
    if (!(await exists(jsoncPkg))) {
      errors.push("Missing rubato/node_modules/jsonc-parser (dropped by extraResources or not staged)");
    } else {
      checks.push("rubato/node_modules runtime packages present (jsonc-parser verified)");
    }
  }

  // Scan rubato/ for wrong-platform binaries, source maps, or leaked test files
  const bundledFiles = await walkFiles(rubatoDir);
  const violations = [];
  for (const rel of bundledFiles) {
    if (!engineProtectedPaths.has(rel) && shouldStripPath(rel, parsed.platform, parsed.arch)) {
      violations.push(rel);
    }
  }
  if (violations.length > 0) {
    errors.push(
      `Found ${violations.length} forbidden/wrong-platform file(s) in Resources/rubato: ${violations.slice(0, 10).join(", ")}`,
    );
  } else {
    checks.push(`Resources/rubato clean (${bundledFiles.length} files, zero forbidden/wrong-platform files)`);
  }

  // A strip rule must never remove a file that shipped code imports (v0.1.5/0.1.6 lost yaml/dist/doc).
  const strippedImports = await findStrippedImportTargets(rubatoDir, parsed.platform, parsed.arch, { protectedPaths: engineProtectedPaths });
  if (strippedImports.length > 0) {
    errors.push(
      `Found ${strippedImports.length} import(s) of file(s) the packaging strip rules removed: ${strippedImports.slice(0, 10).join(", ")}`,
    );
  } else {
    checks.push("Resources/rubato node_modules import no stripped file");
  }

  // On macOS, non-ASCII filenames in Resources/rubato break HFS+ DMG codesign (NFC vs NFD normalization)
  if (parsed.platform === "darwin") {
    const nonAscii = bundledFiles.filter((rel) => /[^\x00-\x7F]/.test(rel));
    if (nonAscii.length > 0) {
      errors.push(
        `Found ${nonAscii.length} non-ASCII path(s) in macOS Resources/rubato (breaks HFS+ DMG codesign): ${nonAscii.slice(0, 5).join(", ")}`,
      );
    } else {
      checks.push("Resources/rubato has zero non-ASCII filenames (DMG NFC/NFD safe)");
    }
  }

  // Run validateCandidateStage() on engine/pi (catches post-codesign hash mismatches or missing receipt files)
  const stageReceiptPath = path.join(rubatoDir, "engine", "pi", "rubato-pi-stage.json");
  if (await exists(stageReceiptPath)) {
    try {
      const stageReceipt = JSON.parse(await readFile(stageReceiptPath, "utf8"));
      if (stageReceipt?.state === "ready" && Array.isArray(stageReceipt.files) && Array.isArray(stageReceipt.binShims)) {
        await validateCandidateStage(path.join(rubatoDir, "engine", "pi"), stageReceipt);
        checks.push("engine/pi validateCandidateStage passed (post-sign compatible)");
      }
    } catch (err) {
      errors.push(`engine/pi validateCandidateStage failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // On macOS host, verify Developer ID codesign integrity on the app (and inside .dmg when artifactsDir is provided)
  if (parsed.platform === "darwin" && process.platform === "darwin") {
    let isDevIdSigned = false;
    try {
      const info = execFileSync("codesign", ["-dvv", resolvedApp], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      isDevIdSigned = /Developer ID Application/.test(info);
    } catch (err) {
      const stderr = String(err?.stderr || "");
      isDevIdSigned = /Developer ID Application/.test(stderr);
    }
    if (isDevIdSigned) {
      try {
        execFileSync("codesign", ["--verify", "--deep", "--strict", resolvedApp], { stdio: ["ignore", "pipe", "pipe"] });
        checks.push("macOS Rubato.app codesign --verify --deep --strict passed");
      } catch (err) {
        errors.push(`macOS Rubato.app codesign verification failed: ${String(err?.stderr || err?.message || err).trim()}`);
      }
      if (artifactsDir && (await exists(path.resolve(artifactsDir)))) {
        const dmgName = (await readdir(path.resolve(artifactsDir))).find((f) => /\.dmg$/i.test(f));
        if (dmgName) {
          const mnt = await mkdtemp(path.join(tmpdir(), "rubato-verify-dmg-"));
          try {
            execFileSync("hdiutil", ["attach", path.join(path.resolve(artifactsDir), dmgName), "-nobrowse", "-readonly", "-mountpoint", mnt], { stdio: "ignore" });
            execFileSync("codesign", ["--verify", "--deep", "--strict", path.join(mnt, `${RUBATO_PRODUCT_NAME}.app`)], { stdio: ["ignore", "pipe", "pipe"] });
            checks.push(`macOS DMG ${dmgName} codesign --verify --deep --strict passed`);
          } catch (err) {
            errors.push(`macOS DMG ${dmgName} codesign verification failed: ${String(err?.stderr || err?.message || err).trim()}`);
          } finally {
            try { execFileSync("hdiutil", ["detach", mnt], { stdio: "ignore" }); } catch {}
            await rm(mnt, { recursive: true, force: true }).catch(() => {});
          }
        }
      }
    }
  }

  // Optional artifacts directory verification
  if (artifactsDir) {
    const resolvedArtifacts = path.resolve(artifactsDir);
    if (!(await exists(resolvedArtifacts))) {
      errors.push(`Artifacts directory does not exist: ${resolvedArtifacts}`);
    } else {
      const files = await readdir(resolvedArtifacts);
      const expectedPatterns =
        parsed.platform === "darwin"
          ? [
              { label: ".dmg installer", re: /\.dmg$/i },
              { label: ".zip updater archive", re: /\.zip$/i },
              { label: "latest-mac.yml", re: /^latest-mac\.yml$/ },
            ]
          : [
              { label: "NSIS .exe installer", re: /\.exe$/i },
              { label: "latest.yml", re: /^latest\.yml$/ },
            ];
      for (const { label, re } of expectedPatterns) {
        if (!files.some((f) => re.test(f))) {
          errors.push(`Missing release artifact (${label}) in ${resolvedArtifacts}`);
        } else {
          checks.push(`Artifact present: ${label}`);
        }
      }
    }
  }

  return { ok: errors.length === 0, target: parsed.key, checks, errors };
  } finally {
    if (tempExtractDir) {
      await rm(tempExtractDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--app") opts.appPath = argv[++i];
    else if (arg === "--target") opts.target = argv[++i];
    else if (arg === "--version") opts.expectedVersion = argv[++i];
    else if (arg === "--artifacts-dir") opts.artifactsDir = argv[++i];
    else if (arg === "--no-expect-updater") opts.expectUpdater = false;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || !opts.appPath) {
    console.error("Usage: node verify-desktop-package.mjs --app <path> [--target darwin-arm64|win32-x64] [--version <ver>] [--artifacts-dir <dir>]");
    process.exit(opts.help ? 0 : 2);
  }
  const result = await verifyDesktopPackage(opts);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exit(1);
}
