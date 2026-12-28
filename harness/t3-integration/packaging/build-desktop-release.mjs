#!/usr/bin/env node
// End-to-end Rubato desktop release builder for both local verification (with-test-tree.sh
// or an isolated T3 worktree) and GitHub Actions CI.
//
// Safety: refuses to run directly against ~/.rubato/t3-source so the live checkout is never mutated.

import { spawnSync } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, open, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RUBATO_PRODUCT_NAME, writeRubatoBuilderConfig } from "./electron-builder.rubato.mjs";
import { DEFAULT_REPO_ROOT, parseTarget, pruneStagedNodeModules, stageRubatoBundle } from "./stage-rubato-bundle.mjs";
import { prepareCallRuntime } from "./call-runtime.mjs";
import { verifyDesktopPackage } from "./verify-desktop-package.mjs";
import {
  packWindowsBundleV2,
} from "../../rubato-pi/src/bundle-archive.mjs";

function runCommand(cmd, args, { cwd, env }) {
  const res = spawnSync(cmd, args, {
    cwd,
    env,
    stdio: "inherit",
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd),
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

/**
 * Scrub empty signing environment variables because electron-builder treats
 * empty strings (e.g. CSC_LINK="") as signing enabled.
 */
export function sanitizeBuilderEnv(baseEnv, targetPlatform) {
  const env = { ...baseEnv };
  const signingKeys = [
    "CSC_LINK",
    "CSC_KEY_PASSWORD",
    "CSC_NAME",
    "WIN_CSC_LINK",
    "WIN_CSC_KEY_PASSWORD",
    "APPLE_API_KEY",
    "APPLE_API_KEY_ID",
    "APPLE_API_ISSUER",
    "APPLE_ID",
    "APPLE_APP_SPECIFIC_PASSWORD",
    "APPLE_TEAM_ID",
    "AZURE_TENANT_ID",
    "AZURE_CLIENT_ID",
    "AZURE_CLIENT_SECRET",
    "AZURE_TRUSTED_SIGNING_ENDPOINT",
    "AZURE_TRUSTED_SIGNING_ACCOUNT_NAME",
    "AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME",
    "AZURE_TRUSTED_SIGNING_PUBLISHER_NAME",
  ];
  for (const key of signingKeys) {
    if (typeof env[key] === "string" && env[key].trim() === "") {
      delete env[key];
    }
  }
  if (targetPlatform === "win32") {
    if (!env.CSC_LINK && env.WIN_CSC_LINK) env.CSC_LINK = env.WIN_CSC_LINK;
    if (!env.CSC_KEY_PASSWORD && env.WIN_CSC_KEY_PASSWORD) env.CSC_KEY_PASSWORD = env.WIN_CSC_KEY_PASSWORD;
  }
  return env;
}

export function assertIsolatedT3Dir(t3Dir) {
  const resolved = path.resolve(t3Dir);
  const liveSource = path.resolve(homedir(), ".rubato", "t3-source");
  if (resolved === liveSource) {
    throw new Error(
      `Refusing to package directly inside live ${liveSource}. Use an isolated T3 worktree or with-test-tree.sh.`,
    );
  }
}

/** Windows reports the effective version at runtime. Keep volatile release metadata out of
 * compiled JS; stageElectronAppRoot still gives both archive roots the real release version. */
export async function stampReleasePackageJsons(t3Dir, version, platform) {
  const stamp = async (rel, fields) => {
    const pkgPath = path.join(t3Dir, rel, "package.json");
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    Object.assign(pkg, platform === "win32" ? {} : { version }, fields);
    await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    return pkgPath;
  };
  return [
    await stamp("apps/desktop", { productName: RUBATO_PRODUCT_NAME }),
    await stamp("apps/server", {}),
  ];
}

/**
 * Place Rubato's web splash/favicon/PWA icons, macOS runtime icon, and Windows .ico
 * into the T3 checkout before `build:desktop`, matching install-gui.sh so packaged
 * releases never ship upstream T3 splash or taskbar icons.
 */
export async function applyRubatoBrandIcons(repoRoot, t3Dir) {
  const assetsDir = path.join(repoRoot, "harness/t3-integration/assets");
  const rubatoPng = path.join(assetsDir, "Rubato.png");
  if (existsSync(rubatoPng)) {
    const pngStat = await stat(rubatoPng);
    for (const rel of ["assets/prod/black-macos-1024.png", "assets/prod/black-universal-1024.png"]) {
      const dest = path.join(t3Dir, rel);
      if (existsSync(dest)) {
        await copyFile(rubatoPng, dest);
        await utimes(dest, pngStat.atime, pngStat.mtime);
      }
    }
  }

  const rubatoIco = path.join(assetsDir, "Rubato.ico");
  const t3AssetsDir = path.join(t3Dir, "assets");
  if (existsSync(rubatoIco) && existsSync(t3AssetsDir)) {
    for (const entry of await readdir(t3AssetsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const subDir = path.join(t3AssetsDir, entry.name);
      for (const file of await readdir(subDir)) {
        if (file.endsWith("-windows.ico")) {
          await copyFile(rubatoIco, path.join(subDir, file));
        }
      }
    }
  }

  const webIconsDir = path.join(assetsDir, "web");
  const publicDir = path.join(t3Dir, "apps/web/public");
  if (existsSync(webIconsDir) && existsSync(publicDir)) {
    for (const file of await readdir(webIconsDir)) {
      const src = path.join(webIconsDir, file);
      if ((await stat(src)).isFile()) {
        await copyFile(src, path.join(publicDir, file));
      }
    }
  }
}

/**
 * Re-apply Rubato's web icons onto `apps/server/dist/client` after `build:desktop`,
 * because upstream `apps/server/scripts/cli.ts` runs `applyDevelopmentIconOverrides`
 * when copying `apps/web/dist` into `apps/server/dist/client` and overwrites
 * `apple-touch-icon.png` with T3's development icon.
 */
export async function applyRubatoBuiltClientIcons(repoRoot, t3Dir) {
  const webIconsDir = path.join(repoRoot, "harness/t3-integration/assets/web");
  const clientDir = path.join(t3Dir, "apps/server/dist/client");
  if (!existsSync(webIconsDir) || !existsSync(clientDir)) return;
  for (const file of await readdir(webIconsDir)) {
    const src = path.join(webIconsDir, file);
    if ((await stat(src)).isFile()) {
      await copyFile(src, path.join(clientDir, file));
    }
  }
}
// Vite appends worker entries as each compiler finishes. Sort the index before packaging;
// preserve each entry (including the order of imports, chunks and styles) exactly as emitted.
export async function stabilizeWindowsClientManifest(t3Dir) {
  const file = path.join(t3Dir, "apps/server/dist/client/.vite/manifest.json");
  if (!existsSync(file)) return;
  const manifest = JSON.parse(await readFile(file, "utf8"));
  const sorted = Object.fromEntries(Object.keys(manifest).sort().map(key => [key, manifest[key]]));
  await writeFile(file, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
}

function resolveUnpackedAppPath(outputDir, platform, arch) {
  if (platform === "darwin") {
    const dirName = arch === "x64" ? "mac" : `mac-${arch}`;
    return path.join(outputDir, dirName, `${RUBATO_PRODUCT_NAME}.app`);
  }
  const dirName = arch === "x64" ? "win-unpacked" : `win-${arch}-unpacked`;
  return path.join(outputDir, dirName);
}

/**
 * Parse top-level pnpm `catalog:` entries from T3's pnpm-workspace.yaml so staged
 * package.json files resolve `catalog:` specs to concrete versions without external YAML deps.
 */
function parsePnpmCatalog(yamlText) {
  const catalog = {};
  let inCatalog = false;
  for (const line of yamlText.split(/\r?\n/)) {
    if (/^catalog:\s*$/.test(line)) {
      inCatalog = true;
      continue;
    }
    if (inCatalog) {
      if (/^\S/.test(line)) break;
      const match = line.match(/^\s{2}(?:"([^"]+)"|'([^']+)'|([^:\s]+)):\s*(?:"([^"]+)"|'([^']+)'|([^#\s]+))/);
      if (match) {
        const name = match[1] ?? match[2] ?? match[3];
        const ver = match[4] ?? match[5] ?? match[6];
        if (name && ver) catalog[name] = ver;
      }
    }
  }
  return catalog;
}

export function buildStagedPackageDeps(rawDeps, catalog = {}) {
  const cleanDeps = {};
  for (const [dep, rawSpec] of Object.entries(rawDeps || {})) {
    if (dep === "electron") continue;
    if (typeof rawSpec !== "string") continue;
    if (rawSpec.startsWith("workspace:")) continue;
    if (rawSpec === "catalog:" || rawSpec.startsWith("catalog:")) {
      const resolved = catalog[dep];
      if (resolved) cleanDeps[dep] = resolved;
      continue;
    }
    cleanDeps[dep] = rawSpec;
  }
  return cleanDeps;
}

export function resolveT3AsarModule(resolvedT3) {
  const candidates = [
    path.join(resolvedT3, "scripts/package.json"),
    path.join(resolvedT3, "package.json"),
    path.join(resolvedT3, "apps/desktop/package.json"),
  ];
  for (const pkgPath of candidates) {
    if (!existsSync(pkgPath)) continue;
    try {
      const req = createRequire(pkgPath);
      return req("@electron/asar");
    } catch {
      // try next base
    }
  }
  throw new Error(`Could not resolve @electron/asar from T3 tree at ${resolvedT3}`);
}

/** Keep stable WASM, fonts and models, then dependencies, before changing JS. */
export function serverAsarOrder(files) {
  const stable = files.filter((file) => /\.(?:wasm|zst|glb|woff2?|bcmap|ttf|otf)$/i.test(file));
  const modules = files.filter((file) => /^node_modules[\\/]/.test(file));
  return [...new Set([...stable.sort(), ...modules.sort()])];
}

/**
 * Rewrite any Windows backslash (`\`) symlink targets inside an ASAR header to POSIX `/`.
 * `@electron/asar`'s `resolveLink()` returns `path.relative(...)` verbatim, which embeds
 * backslashes on Windows and causes Electron's POSIX ASAR loader to fail resolving modules.
 */
export async function normalizeAsarHeaderLinks(asarPath, { alignPayload = false } = {}) {
  const fh = await open(asarPath, "r");
  let header;
  let oldPayloadOffset;
  try {
    const prefix = Buffer.alloc(16);
    const { bytesRead } = await fh.read(prefix, 0, 16, 0);
    if (bytesRead < 16 || prefix.readUInt32LE(0) !== 4) {
      throw new Error(`Invalid ASAR pickle header in ${asarPath}`);
    }
    const headerBufSize = prefix.readUInt32LE(4);
    const stringLen = prefix.readUInt32LE(12);
    if (stringLen === 0 || stringLen > 64 * 1024 * 1024) {
      throw new Error(`Invalid ASAR header length (${stringLen}) in ${asarPath}`);
    }
    const jsonBuf = Buffer.alloc(stringLen);
    const readJson = await fh.read(jsonBuf, 0, stringLen, 16);
    if (readJson.bytesRead < stringLen) {
      throw new Error(`Truncated ASAR header in ${asarPath}`);
    }
    header = JSON.parse(jsonBuf.toString("utf8"));
    oldPayloadOffset = 8 + headerBufSize;
  } finally {
    await fh.close();
  }

  let fixedLinks = 0;
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.link === "string" && node.link.includes("\\")) {
      node.link = node.link.replace(/\\/g, "/");
      fixedLinks += 1;
    }
    if (node.files && typeof node.files === "object") {
      for (const child of Object.values(node.files)) {
        walk(child);
      }
    }
  };
  walk(header);

  if (fixedLinks === 0 && !alignPayload) {
    return { fixedLinks: 0 };
  }

  const raw = await readFile(asarPath);
  let newJsonBuf = Buffer.from(JSON.stringify(header), "utf8");
  // Keep the stable dependency payload at a fixed offset through header churn.
  // JSON permits trailing spaces; ASAR still sees an ordinary pickle string.
  if (alignPayload) {
    const alignment = 256 * 1024;
    const spaces = (alignment - ((16 + newJsonBuf.length) % alignment)) % alignment;
    newJsonBuf = Buffer.concat([newJsonBuf, Buffer.alloc(spaces, 32)]);
  }
  const padLen = (4 - (newJsonBuf.length % 4)) % 4;
  const alignedStringSize = newJsonBuf.length + padLen;
  const newHeaderBufSize = alignedStringSize + 8;
  const newPrefix = Buffer.alloc(16);
  newPrefix.writeUInt32LE(4, 0);
  newPrefix.writeUInt32LE(newHeaderBufSize, 4);
  newPrefix.writeUInt32LE(alignedStringSize + 4, 8);
  newPrefix.writeUInt32LE(newJsonBuf.length, 12);
  const padBuf = Buffer.alloc(padLen);
  const payload = raw.subarray(oldPayloadOffset);
  await writeFile(asarPath, Buffer.concat([newPrefix, newJsonBuf, padBuf, payload]));
  return { fixedLinks };
}

function extractAllowBuildsBlock(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  const out = [];
  let inBlock = false;
  for (const line of lines) {
    if (/^allowBuilds:\s*$/.test(line)) {
      inBlock = true;
      out.push(line);
      continue;
    }
    if (inBlock) {
      if (/^\S/.test(line)) break;
      out.push(line);
    }
  }
  return out.length > 0 ? `${out.join("\n")}\n` : "";
}

function parseTsStringArrayConst(sourceText, constName) {
  const re = new RegExp(`(?:export\\s+)?const\\s+${constName}\\s*=\\s*\\[([\\s\\S]*?)\\]`, "m");
  const match = sourceText.match(re);
  if (!match) return null;
  const items = [];
  for (const strMatch of match[1].matchAll(/["']([^"']+)["']/g)) {
    items.push(strMatch[1]);
  }
  return items.length > 0 ? items : null;
}

/**
 * Filter T3 server & desktop dependencies down to only packages left external by T3's
 * bundler (scripts/lib/cli-external-packages.ts and desktop-external-packages.ts),
 * matching upstream T3's build-desktop-artifact.ts instead of re-installing massive
 * already-bundled packages like @anthropic-ai/claude-agent-sdk (~150 MB).
 * Falls back safely to raw dependencies when the external list files are absent.
 */
export async function selectT3RuntimeExternalDeps(
  resolvedT3,
  { serverDeps = {}, desktopDeps = {}, platform, arch },
) {
  const cliExtPath = path.join(resolvedT3, "scripts/lib/cli-external-packages.ts");
  const deskExtPath = path.join(resolvedT3, "scripts/lib/desktop-external-packages.ts");

  let selectedServer = { ...serverDeps };
  if (existsSync(cliExtPath)) {
    const cliSrc = await readFile(cliExtPath, "utf8");
    const prefixes = parseTsStringArrayConst(cliSrc, "CLI_RUNTIME_EXTERNAL_PREFIXES");
    const exactOrSub = parseTsStringArrayConst(cliSrc, "CURSOR_RUNTIME_DEPENDENCIES") ?? [];
    if (prefixes) {
      selectedServer = Object.fromEntries(
        Object.entries(serverDeps).filter(
          ([name]) =>
            prefixes.some((p) => name.startsWith(p)) ||
            exactOrSub.some((n) => name === n || name.startsWith(`${n}/`)),
        ),
      );
      const fffVersion = serverDeps["@ff-labs/fff-node"];
      if (typeof fffVersion === "string" && fffVersion.trim()) {
        if (platform === "darwin") {
          selectedServer[`@ff-labs/fff-bin-darwin-${arch}`] = fffVersion;
        } else if (platform === "linux") {
          selectedServer[`@ff-labs/fff-bin-linux-${arch}-gnu`] = fffVersion;
        } else if (platform === "win32") {
          selectedServer[`@ff-labs/fff-bin-win32-${arch}`] = fffVersion;
        }
      }
    }
  }

  let selectedDesktop = { ...desktopDeps };
  if (existsSync(deskExtPath)) {
    const deskSrc = await readFile(deskExtPath, "utf8");
    const prefixes = parseTsStringArrayConst(deskSrc, "DESKTOP_RUNTIME_EXTERNAL_PREFIXES");
    if (prefixes) {
      selectedDesktop = Object.fromEntries(
        Object.entries(desktopDeps).filter(([name]) => prefixes.some((p) => name.startsWith(p))),
      );
    }
  }

  return { selectedServer, selectedDesktop };
}

async function installHoistedProdDeps(
  targetDir,
  { pnpmBin, cleanEnv, allowBuildsYaml = "", platform, arch, includeWsl = false },
) {
  // pnpm 12+ reads nodeLinker/shamefullyHoist from pnpm-workspace.yaml and ignores .npmrc;
  // keep .npmrc as well for older pnpm versions.
  await writeFile(path.join(targetDir, ".npmrc"), "node-linker=hoisted\nshamefully-hoist=true\n", "utf8");
  const wslTargets = includeWsl ? "    - linux\n  libc:\n    - glibc\n" : "";
  const archBlock =
    platform && arch
      ? `supportedArchitectures:\n  os:\n    - ${platform}\n${wslTargets}  cpu:\n    - ${arch}\n`
      : "";
  const wsYaml = `packages: []\nnodeLinker: hoisted\nshamefullyHoist: true\nstrictDepBuilds: false\n${archBlock}${allowBuildsYaml}`;
  await writeFile(path.join(targetDir, "pnpm-workspace.yaml"), wsYaml, "utf8");
  runCommand(pnpmBin, ["install", "--prod", "--no-frozen-lockfile", "--prefer-offline"], {
    cwd: targetDir,
    env: cleanEnv,
  });
  // Remove .bin symlinks which are unused at runtime and break ASAR symlink resolution on Windows.
  await rm(path.join(targetDir, "node_modules", ".bin"), { recursive: true, force: true });
  if (platform && arch) {
    await pruneStagedNodeModules(path.join(targetDir, "node_modules"), {
      targetPlatform: platform,
      targetArch: arch,
      includeWsl,
    });
  }
}

export async function stageWslServer(resolvedT3, runtime, version) {
  assertIsolatedT3Dir(resolvedT3);
  const workspace = await readFile(path.join(resolvedT3, "pnpm-workspace.yaml"), "utf8");
  const server = JSON.parse(await readFile(path.join(resolvedT3, "apps/server/package.json"), "utf8"));
  const { selectedServer } = await selectT3RuntimeExternalDeps(resolvedT3, {
    serverDeps: server.dependencies, platform: "linux", arch: "x64",
  });
  await cp(path.join(resolvedT3, "apps/server/dist"), path.join(runtime, "apps/server/dist"), {
    recursive: true, dereference: true,
    filter: (src) => !src.endsWith(".map"),
  });
  const dependencies = buildStagedPackageDeps(selectedServer, parsePnpmCatalog(workspace));
  await writeFile(path.join(runtime, "package.json"), JSON.stringify({
    name: "rubato-wsl-server", version, private: true, type: "module", dependencies,
  }));
  await installHoistedProdDeps(runtime, {
    pnpmBin: "pnpm", cleanEnv: process.env, allowBuildsYaml: extractAllowBuildsBlock(workspace),
    platform: "linux", arch: "x64",
  });
}

async function stageElectronAppRoot({ resolvedT3, appRootDir, version, platform, arch, pnpmBin, cleanEnv }) {
  await rm(appRootDir, { recursive: true, force: true });
  await mkdir(appRootDir, { recursive: true });

  const desktopPkg = JSON.parse(await readFile(path.join(resolvedT3, "apps/desktop/package.json"), "utf8"));
  const serverPkg = JSON.parse(await readFile(path.join(resolvedT3, "apps/server/package.json"), "utf8"));
  const workspaceYaml = existsSync(path.join(resolvedT3, "pnpm-workspace.yaml"))
    ? await readFile(path.join(resolvedT3, "pnpm-workspace.yaml"), "utf8")
    : "";
  const catalog = parsePnpmCatalog(workspaceYaml);
  const allowBuildsYaml = extractAllowBuildsBlock(workspaceYaml);

  const copyDir = async (rel) => {
    const src = path.join(resolvedT3, rel);
    if (existsSync(src)) {
      await cp(src, path.join(appRootDir, rel), { recursive: true, dereference: true });
    }
  };
  await copyDir("apps/desktop/dist-electron");
  await copyDir("apps/desktop/prod-resources");
  await copyDir("apps/server/dist");

  const serverEntry = path.join(appRootDir, "apps/server/dist/bin.mjs");
  if (!existsSync(serverEntry)) {
    throw new Error(`Missing built T3 backend entry at ${serverEntry}; run T3 build before packaging.`);
  }

  const { selectedServer, selectedDesktop } = await selectT3RuntimeExternalDeps(resolvedT3, {
    serverDeps: serverPkg.dependencies || {},
    desktopDeps: desktopPkg.dependencies || {},
    platform,
    arch,
  });

  // electron-builder forbids "electron" in dependencies and rejects pnpm workspace:/catalog: specs.
  const electronVersion = desktopPkg.dependencies?.electron || desktopPkg.devDependencies?.electron;
  const rawAppDeps =
    platform === "win32"
      ? { ...selectedDesktop }
      : { ...selectedServer, ...selectedDesktop };
  const cleanDeps = buildStagedPackageDeps(rawAppDeps, catalog);

  const rootPkg = {
    name: "rubato",
    version,
    private: true,
    type: "module",
    productName: RUBATO_PRODUCT_NAME,
    main: "apps/desktop/dist-electron/boot.cjs",
    dependencies: cleanDeps,
    devDependencies: {
      ...(electronVersion ? { electron: electronVersion } : {}),
    },
  };
  await writeFile(path.join(appRootDir, "package.json"), `${JSON.stringify(rootPkg, null, 2)}\n`, "utf8");
  await installHoistedProdDeps(appRootDir, { pnpmBin, cleanEnv, allowBuildsYaml, platform, arch });

  let serverAsarPath;
  let serverAsarUnpackedPath;
  if (platform === "win32") {
    const serverStageDir = path.join(path.dirname(appRootDir), "server-stage");
    await rm(serverStageDir, { recursive: true, force: true });
    await mkdir(serverStageDir, { recursive: true });
    await cp(path.join(resolvedT3, "apps/server/dist"), path.join(serverStageDir, "apps/server/dist"), {
      recursive: true,
      dereference: true,
    });
    const serverDeps = buildStagedPackageDeps(selectedServer, catalog);
    await writeFile(
      path.join(serverStageDir, "package.json"),
      `${JSON.stringify({ name: "rubato-server", version, private: true, type: "module", dependencies: serverDeps }, null, 2)}\n`,
      "utf8",
    );
    // Packaged Windows builds run WSL from the dedicated Linux wsl-runtime.tar.gz archive
    // (wsl-engine-edits.mjs forbids mounted Windows fallback), so server.asar only needs win32-x64 natives.
    await installHoistedProdDeps(serverStageDir, {
      pnpmBin, cleanEnv, allowBuildsYaml, platform, arch, includeWsl: false,
    });
    serverAsarPath = path.join(path.dirname(appRootDir), "server.asar");
    await rm(`${serverAsarPath}.unpacked`, { recursive: true, force: true });
    const { createPackageWithOptions } = resolveT3AsarModule(resolvedT3);
    const ordering = path.join(path.dirname(appRootDir), "server-asar-order.txt");
    await writeFile(ordering, serverAsarOrder(await readdir(serverStageDir, { recursive: true })).join("\n"));
    await createPackageWithOptions(serverStageDir, serverAsarPath, {
      ordering,
      dot: true,
      unpack: "*.{node,dll,exe}",
      globOptions: {
        cwd: serverStageDir,
        ignore: ["**/node_modules/.bin", "**/node_modules/.bin/**", "**/*.map"],
      },
    });
    await normalizeAsarHeaderLinks(serverAsarPath, { alignPayload: true });
    if (existsSync(`${serverAsarPath}.unpacked`)) {
      serverAsarUnpackedPath = `${serverAsarPath}.unpacked`;
    }
  }

  return { appRootDir, serverAsarPath, serverAsarUnpackedPath };
}

// CI's Windows Node distribution includes its license next to node.exe. Probe both
// the input and the installed copy: Electron accepts the flag but stays near 4 GiB.
export async function windowsNodeResources(exe, run = spawnSync) {
  const license = path.join(path.dirname(exe), "LICENSE");
  if (!(await stat(license)).size) throw new Error("Windows Node license is empty");
  const probe = run(exe, ["--max-old-space-size=8192", "-e", `
    require("node:sqlite");
    if (process.platform !== "win32" || process.arch !== "x64" || process.versions.electron ||
        !process.allowedNodeEnvironmentFlags.has("--max-old-space-size-percentage") ||
        require("node:v8").getHeapStatistics().heap_size_limit < 8192 * 2**20) process.exit(1);
  `], { windowsHide: true, timeout: 15_000, encoding: "utf8" });
  if (probe.status !== 0) throw new Error(`Windows engine requires standalone x64 Node with a large heap: ${probe.error ?? probe.stderr ?? exe}`);
  return [{ from: exe, to: "engine/node.exe" }, { from: license, to: "engine/LICENSE" }];
}

export async function wslRuntimeResources(dir, { includeArchive = true } = {}) {
  if (!dir) throw new Error("Windows packaging requires RUBATO_WSL_RUNTIME_DIR from build-wsl-runtime.mjs");
  const name = "wsl-runtime.tar.gz";
  const archive = path.resolve(dir, name);
  const expected = (await readFile(`${archive}.sha256`, "utf8")).trim();
  if (!/^[a-f0-9]{64}$/i.test(expected)) throw new Error("Invalid WSL runtime SHA-256");
  if (includeArchive || existsSync(archive)) {
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(archive)) digest.update(chunk);
    if (expected !== digest.digest("hex")) throw new Error("WSL runtime SHA-256 mismatch");
  }
  const files = includeArchive ? [name, `${name}.sha256`] : [`${name}.sha256`];
  return files.map(to => ({ from: path.resolve(dir, to), to }));
}

export async function buildDesktopRelease({
  t3Dir,
  target = `${process.platform}-${process.arch}`,
  version,
  outputDir,
  stageDir,
  repoRoot = DEFAULT_REPO_ROOT,
  engineDir,
  signed,
  notarize,
  applyOverlay = false,
  skipT3Build = false,
  skipVerify = false,
  publishMode = "never",
  env = process.env,
} = {}) {
  if (!t3Dir) throw new Error("buildDesktopRelease requires --t3-dir <isolated-t3-checkout>");
  assertIsolatedT3Dir(t3Dir);

  const parsed = parseTarget(target);
  const resolvedRepo = path.resolve(repoRoot);
  const resolvedT3 = path.resolve(t3Dir);
  const resolvedOutput = path.resolve(outputDir || path.join(resolvedT3, "dist-rubato-release"));
  const resolvedStage = path.resolve(stageDir || path.join(resolvedT3, ".rubato-stage"));
  const stagedRubatoDir = path.join(resolvedStage, "rubato");

  const resolvedVersion =
    version ||
    env.RUBATO_RELEASE_VERSION ||
    JSON.parse(await readFile(path.join(resolvedRepo, "package.json"), "utf8")).version;

  const cleanEnv = sanitizeBuilderEnv(env, parsed.platform);
  const embedWslArchive = cleanEnv.RUBATO_EMBED_WSL_RUNTIME === "1";
  const extraResources = parsed.platform === "win32" ? [
    ...await wslRuntimeResources(env.RUBATO_WSL_RUNTIME_DIR, { includeArchive: embedWslArchive }),
    ...await windowsNodeResources(process.execPath),
  ] : [];

  if (applyOverlay) {
    runCommand(process.execPath, [path.join(resolvedRepo, "harness/t3-integration/apply.mjs"), "--t3", resolvedT3], {
      cwd: resolvedRepo,
      env: cleanEnv,
    });
  }

  await applyRubatoBrandIcons(resolvedRepo, resolvedT3);

  const desktopDir = path.join(resolvedT3, "apps/desktop");
  await stampReleasePackageJsons(resolvedT3, resolvedVersion, parsed.platform);

  if (!skipT3Build) {
    const pnpmBin = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    const buildEnv = { ...cleanEnv };
    if (parsed.platform === "win32") {
      // T3 Vite config also consults APP_VERSION when compiling the server and web client.
      delete buildEnv.APP_VERSION;
      delete buildEnv.RUBATO_RELEASE_VERSION;
    }
    runCommand(pnpmBin, ["run", "build:desktop"], {
      cwd: resolvedT3,
      env: buildEnv,
    });
  }

  await applyRubatoBuiltClientIcons(resolvedRepo, resolvedT3);
  if (parsed.platform === "win32") await stabilizeWindowsClientManifest(resolvedT3);

  await rm(resolvedOutput, { recursive: true, force: true });
  await mkdir(resolvedStage, { recursive: true });

  const staged = await stageRubatoBundle({
    outputDir: stagedRubatoDir,
    callRuntimeDir: env.RUBATO_CALL_RUNTIME_DIR || await prepareCallRuntime(parsed.key, resolvedStage),
    target: parsed.key,
    version: resolvedVersion,
    repoRoot: resolvedRepo,
    engineDir,
  });

  let rubatoArchiveDir;
  let archive = null;
  if (parsed.platform === "win32") {
    rubatoArchiveDir = path.join(resolvedStage, "rubato-archive");
    await rm(rubatoArchiveDir, { recursive: true, force: true });
    await mkdir(rubatoArchiveDir, { recursive: true });
    archive = await packWindowsBundleV2(stagedRubatoDir, {
      outputDir: rubatoArchiveDir,
      manifestMeta: staged.bundle,
    });
  }

  const pnpmBin = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const { appRootDir, serverAsarPath, serverAsarUnpackedPath } = await stageElectronAppRoot({
    resolvedT3,
    appRootDir: path.join(resolvedStage, "app-root"),
    version: resolvedVersion,
    platform: parsed.platform,
    arch: parsed.arch,
    pnpmBin,
    cleanEnv,
  });

  const builderConfigPath = path.join(resolvedStage, "electron-builder.rubato.json");
  const { config } = await writeRubatoBuilderConfig(builderConfigPath, {
    target: parsed.key,
    stagedRubatoDir,
    extraResources,
    rubatoArchiveDir,
    serverAsarPath,
    serverAsarUnpackedPath,
    outputDir: resolvedOutput,
    repoRoot: resolvedRepo,
    signed,
    notarize,
    env: cleanEnv,
  });

  const platformFlag = parsed.platform === "darwin" ? "--mac" : "--win";
  const archFlag = `--${parsed.arch}`;
  runCommand(
    pnpmBin,
    [
      "exec",
      "electron-builder",
      platformFlag,
      archFlag,
      "--projectDir",
      appRootDir,
      "--config",
      builderConfigPath,
      "--publish",
      publishMode,
    ],
    { cwd: desktopDir, env: cleanEnv },
  );

  const unpackedAppPath = resolveUnpackedAppPath(resolvedOutput, parsed.platform, parsed.arch);
  if (parsed.platform === "win32") {
    await wslRuntimeResources(path.join(unpackedAppPath, "resources"), { includeArchive: embedWslArchive });
    await windowsNodeResources(path.join(unpackedAppPath, "resources", "engine", "node.exe"));
    const packagedAppAsar = path.join(unpackedAppPath, "resources", "app.asar");
    if (existsSync(packagedAppAsar)) {
      await normalizeAsarHeaderLinks(packagedAppAsar);
    }
  }
  let verification = null;
  if (!skipVerify) {
    verification = await verifyDesktopPackage({
      appPath: unpackedAppPath,
      target: parsed.key,
      expectedVersion: resolvedVersion,
      expectUpdater: true,
      artifactsDir: resolvedOutput,
    });
    if (!verification.ok) {
      throw new Error(`Desktop package verification failed:\n- ${verification.errors.join("\n- ")}`);
    }
  }

  return {
    version: resolvedVersion,
    target: parsed.key,
    outputDir: resolvedOutput,
    unpackedAppPath,
    staged,
    archive,
    config,
    verification,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--t3-dir") opts.t3Dir = argv[++i];
    else if (arg === "--target") opts.target = argv[++i];
    else if (arg === "--version") opts.version = argv[++i];
    else if (arg === "--output-dir") opts.outputDir = argv[++i];
    else if (arg === "--stage-dir") opts.stageDir = argv[++i];
    else if (arg === "--repo") opts.repoRoot = argv[++i];
    else if (arg === "--engine-dir") opts.engineDir = argv[++i];
    else if (arg === "--publish") opts.publishMode = argv[++i];
    else if (arg === "--apply-overlay") opts.applyOverlay = true;
    else if (arg === "--skip-t3-build") opts.skipT3Build = true;
    else if (arg === "--skip-verify") opts.skipVerify = true;
    else if (arg === "--signed") opts.signed = true;
    else if (arg === "--unsigned") opts.signed = false;
    else if (arg === "--notarize") opts.notarize = true;
    else if (arg === "--no-notarize") opts.notarize = false;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || !opts.t3Dir) {
    console.error(
      "Usage: node build-desktop-release.mjs --t3-dir <dir> [--target darwin-arm64|win32-x64] [--version <ver>] [--output-dir <dir>] [--apply-overlay] [--signed|--unsigned]",
    );
    process.exit(opts.help ? 0 : 2);
  }
  const result = await buildDesktopRelease(opts);
  process.stdout.write(`${JSON.stringify({ ok: true, version: result.version, target: result.target, outputDir: result.outputDir }, null, 2)}\n`);
}
