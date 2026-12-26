#!/usr/bin/env node
// Generates the electron-builder configuration for Rubato packaged desktop releases.
// Supports macOS arm64 (dmg + zip) and Windows x64 (nsis .exe) with GitHub Releases
// auto-updater metadata (keepitmello/Rubato).

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_ARCHIVE_FILENAME, BUNDLE_ARCHIVE_MANIFEST } from "../../rubato-pi/src/bundle-archive.mjs";
import { parseTarget } from "./stage-rubato-bundle.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(HERE, "../../..");

export const RUBATO_APP_ID = "app.rubato.t3";
export const RUBATO_PRODUCT_NAME = "Rubato";
export const RUBATO_PUBLISH_CONFIG = Object.freeze({
  provider: "github",
  owner: "keepitmello",
  repo: "Rubato",
  releaseType: "release",
});

/**
 * Detect whether macOS signing/notarization or Windows signing is configured
 * from environment variables. Empty strings are treated as unset.
 */
export function resolveSigningOptions(platform, env = process.env, overrides = {}) {
  const nonEmpty = (key) => typeof env[key] === "string" && env[key].trim().length > 0;

  if (platform === "darwin") {
    const hasCert = nonEmpty("CSC_LINK") || nonEmpty("CSC_NAME");
    const hasNotary =
      nonEmpty("APPLE_API_KEY") && nonEmpty("APPLE_API_KEY_ID") && nonEmpty("APPLE_API_ISSUER");
    const signed = overrides.signed ?? hasCert;
    const notarize = overrides.notarize ?? (signed && hasNotary);
    return { signed: Boolean(signed), notarize: Boolean(notarize), mode: signed ? "csc" : "unsigned" };
  }

  if (platform === "win32") {
    const hasAzure =
      nonEmpty("AZURE_TRUSTED_SIGNING_ENDPOINT") &&
      nonEmpty("AZURE_TRUSTED_SIGNING_ACCOUNT_NAME") &&
      nonEmpty("AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME") &&
      nonEmpty("AZURE_TRUSTED_SIGNING_PUBLISHER_NAME");
    const hasCert = nonEmpty("WIN_CSC_LINK") || nonEmpty("CSC_LINK");
    const signed = overrides.signed ?? (hasAzure || hasCert);
    const mode = !signed ? "unsigned" : hasAzure ? "azure" : "csc";
    return {
      signed: Boolean(signed),
      notarize: false,
      mode,
      ...(hasAzure && signed
        ? {
            azureSignOptions: {
              endpoint: env.AZURE_TRUSTED_SIGNING_ENDPOINT.trim(),
              codeSigningAccountName: env.AZURE_TRUSTED_SIGNING_ACCOUNT_NAME.trim(),
              certificateProfileName: env.AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME.trim(),
              publisherName: env.AZURE_TRUSTED_SIGNING_PUBLISHER_NAME.trim(),
            },
          }
        : {}),
    };
  }

  return { signed: false, notarize: false, mode: "unsigned" };
}

/**
 * Build a complete electron-builder configuration object for Rubato.
 */
export function createRubatoBuilderConfig({
  target = `${process.platform}-${process.arch}`,
  stagedRubatoDir,
  rubatoArchiveDir,
  serverAsarPath,
  serverAsarUnpackedPath,
  outputDir = "dist-release",
  repoRoot = DEFAULT_REPO_ROOT,
  signed,
  notarize,
  env = process.env,
  extraResources = [],
} = {}) {
  const parsed = parseTarget(target);
  const useWindowsArchive = parsed.platform === "win32" && Boolean(rubatoArchiveDir);
  if (!useWindowsArchive && !stagedRubatoDir) {
    throw new Error(
      parsed.platform === "win32"
        ? "createRubatoBuilderConfig requires rubatoArchiveDir (or stagedRubatoDir)"
        : "createRubatoBuilderConfig requires stagedRubatoDir",
    );
  }
  const resolvedRepo = path.resolve(repoRoot);
  const assetsDir = path.join(resolvedRepo, "harness/t3-integration/assets");
  const packagingDir = path.join(resolvedRepo, "harness/t3-integration/packaging");
  const signing = resolveSigningOptions(parsed.platform, env, { signed, notarize });

  // T3's desktop loads its backend from <app>/apps/server/dist/bin.mjs on macOS
  // (inside app.asar) and from resources/server.asar (containing apps/server/dist/bin.mjs)
  // on Windows (see DesktopBackendConfiguration.ts / build-desktop-artifact.ts).
  const files =
    parsed.platform === "win32"
      ? [
          "package.json",
          "apps/desktop/dist-electron/**/*",
          "apps/desktop/prod-resources/**/*",
          "apps/desktop/node_modules/**/*",
          "node_modules/**/*",
          "!**/*.map",
          "!**/*.d.ts",
        ]
      : [
          "package.json",
          "apps/desktop/dist-electron/**/*",
          "apps/desktop/prod-resources/**/*",
          "apps/desktop/node_modules/**/*",
          "apps/server/dist/**/*",
          "apps/server/node_modules/**/*",
          "node_modules/**/*",
          "!**/*.map",
          "!**/*.d.ts",
        ];

  const resolvedServerAsar = serverAsarPath ? path.resolve(serverAsarPath) : "server.asar";
  const resolvedServerAsarUnpacked = serverAsarUnpackedPath
    ? path.resolve(serverAsarUnpackedPath)
    : `${resolvedServerAsar}.unpacked`;
  const includeServerUnpacked =
    Boolean(serverAsarUnpackedPath) || !serverAsarPath || existsSync(resolvedServerAsarUnpacked);
  const windowsServerExtra =
    parsed.platform === "win32"
      ? [
          {
            from: resolvedServerAsar,
            to: "server.asar",
          },
          ...(includeServerUnpacked
            ? [
                {
                  from: resolvedServerAsarUnpacked,
                  to: "server.asar.unpacked",
                  filter: ["**/*"],
                },
                // electron-builder's createFilter() drops top-level `node_modules` under any
                // extraResources `from` dir; copy server.asar.unpacked/node_modules explicitly.
                {
                  from: path.join(resolvedServerAsarUnpacked, "node_modules"),
                  to: "server.asar.unpacked/node_modules",
                  filter: ["**/*"],
                },
              ]
            : []),
        ]
      : [];

  // macOS keeps unpacked Resources/rubato/ (required by codesign --deep and notarization).
  // Windows ships a single zstd-compressed tar archive + manifest so NSIS installs ~110 files
  // instead of ~28,000 loose files.
  const rubatoBundleResources = useWindowsArchive
    ? [
        {
          from: path.join(path.resolve(rubatoArchiveDir), BUNDLE_ARCHIVE_FILENAME),
          to: BUNDLE_ARCHIVE_FILENAME,
        },
        {
          from: path.join(path.resolve(rubatoArchiveDir), BUNDLE_ARCHIVE_MANIFEST),
          to: BUNDLE_ARCHIVE_MANIFEST,
        },
      ]
    : [
        {
          from: path.resolve(stagedRubatoDir),
          to: "rubato",
          filter: ["**/*"],
        },
        {
          from: path.join(path.resolve(stagedRubatoDir), "node_modules"),
          to: "rubato/node_modules",
          filter: ["**/*"],
        },
      ];

  const config = {
    appId: RUBATO_APP_ID,
    productName: RUBATO_PRODUCT_NAME,
    copyright: "Copyright © Rubato",
    artifactName: "Rubato-${version}-${arch}.${ext}",
    files,
    asar: parsed.platform === "win32" ? { smartUnpack: false } : true,
    asarUnpack:
      parsed.platform === "win32"
        ? ["**/*.node", "**/*.dll", "**/*.exe"]
        : ["**/node_modules/@transcribe-cpp/**/*.{dylib,so,so.*}"],
    directories: {
      output: path.resolve(outputDir),
    },
    extraResources: [
      ...rubatoBundleResources,
      ...windowsServerExtra,
      ...extraResources,
    ],
    publish: [{ ...RUBATO_PUBLISH_CONFIG }],
  };

  if (parsed.platform === "darwin") {
    // Stabilize immutable dependency timestamps before signing and archiving.
    config.afterPack = path.join(packagingDir, "mac-dependency-timestamps.cjs");
    const macIcon = path.join(assetsDir, "Rubato.icns");
    const entitlements = path.join(packagingDir, "entitlements.mac.plist");
    config.mac = {
      target: [
        { target: "dmg", arch: [parsed.arch] },
        { target: "zip", arch: [parsed.arch] },
      ],
      icon: macIcon,
      category: "public.app-category.developer-tools",
      hardenedRuntime: signing.signed,
      gatekeeperAssess: false,
      entitlements,
      entitlementsInherit: entitlements,
      notarize: signing.notarize,
      ...(signing.signed ? {} : { identity: null }),
      extendInfo: {
        CFBundleDisplayName: RUBATO_PRODUCT_NAME,
        CFBundleName: RUBATO_PRODUCT_NAME,
        NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac: true,
        NSLocalNetworkUsageDescription:
          "Rubato connects to devices on your local network for companion devices and remote environments.",
        NSCalendarsUsageDescription:
          "Commands you run in Rubato may need access to your calendars.",
        NSCalendarsFullAccessUsageDescription:
          "Commands you run in Rubato may need to read and write your calendar events.",
        NSCalendarsWriteOnlyAccessUsageDescription:
          "Commands you run in Rubato may need to add events to your calendars.",
        NSScreenCaptureUsageDescription:
          "Rubato captures the active window when you use screen capture.",
        NSCameraUsageDescription:
          "Rubato lets you and tools you run use the camera.",
        NSMicrophoneUsageDescription:
          "Rubato uses the microphone for voice input and companion calls.",
        NSAppleEventsUsageDescription:
          "Rubato uses Apple Events to automate macOS apps when requested.",
      },
      protocols: [
        {
          name: RUBATO_PRODUCT_NAME,
          schemes: ["rubato"],
        },
      ],
    };
    config.dmg = {
      title: "Rubato ${version}",
      icon: macIcon,
      format: "ULFO",
      contents: [
        { x: 166, y: 214, type: "file" },
        { x: 474, y: 214, type: "link", path: "/Applications" },
      ],
    };
  }

  if (parsed.platform === "win32") {
    const winIcon = path.join(assetsDir, "Rubato.ico");
    config.npmRebuild = false;
    config.win = {
      target: [{ target: "nsis", arch: [parsed.arch] }],
      icon: winIcon,
      signAndEditExecutable: true,
      ...(signing.azureSignOptions ? { azureSignOptions: signing.azureSignOptions } : {}),
    };
    config.nsis = {
      oneClick: true,
      perMachine: false,
      differentialPackage: true,
      // Write zstd directly to resources, not through LZMA + 7z-out + CopyFiles.
      preCompressedFileExtensions: [".zst"],
      shortcutName: RUBATO_PRODUCT_NAME,
      uninstallDisplayName: RUBATO_PRODUCT_NAME,
      include: path.join(packagingDir, "installer.nsh"),
    };
  }

  return config;
}

export async function writeRubatoBuilderConfig(outputPath, options) {
  const config = createRubatoBuilderConfig(options);
  const resolved = path.resolve(outputPath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return { configPath: resolved, config };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target") opts.target = argv[++i];
    else if (arg === "--staged-rubato") opts.stagedRubatoDir = argv[++i];
    else if (arg === "--rubato-archive-dir") opts.rubatoArchiveDir = argv[++i];
    else if (arg === "--output-dir") opts.outputDir = argv[++i];
    else if (arg === "--write") opts.writePath = argv[++i];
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
  if (opts.help || (!opts.stagedRubatoDir && !opts.rubatoArchiveDir)) {
    console.error("Usage: node electron-builder.rubato.mjs --staged-rubato <dir> [--rubato-archive-dir <dir>] [--target darwin-arm64|win32-x64] [--output-dir <dir>] [--write <file>] [--signed|--unsigned]");
    process.exit(opts.help ? 0 : 2);
  }
  if (opts.writePath) {
    const written = await writeRubatoBuilderConfig(opts.writePath, opts);
    process.stdout.write(`${written.configPath}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(createRubatoBuilderConfig(opts), null, 2)}\n`);
  }
}
