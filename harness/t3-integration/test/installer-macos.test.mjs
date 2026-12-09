import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INTEGRATION_DIR = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(INTEGRATION_DIR, "../..");
const BUILD_SCRIPT = path.join(INTEGRATION_DIR, "installer/macos/build-macos-installer.sh");

const IS_MACOS = process.platform === "darwin";

let workDir = "";
let buildOutDir = "";
let appBundlePath = "";
let installerBin = "";
let dmgPath = "";

async function runInstaller(args, env = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(installerBin, args, {
      env: { ...process.env, ...env },
      timeout: 60_000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? "",
    };
  }
}

function parseLastJSON(stdout) {
  const lines = stdout
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  assert.ok(lines.length > 0, `Expected JSON line in stdout, got empty output`);
  return JSON.parse(lines[lines.length - 1]);
}

async function createDummyRubatoZip(dir, versionLabel) {
  const stageRoot = path.join(dir, `stage-${versionLabel}`);
  const appDir = path.join(stageRoot, "Rubato.app");
  const macosDir = path.join(appDir, "Contents/MacOS");
  const resDir = path.join(appDir, "Contents/Resources");
  await mkdir(macosDir, { recursive: true });
  await mkdir(resDir, { recursive: true });

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>app.rubato.t3</string>
  <key>CFBundleName</key>
  <string>Rubato</string>
  <key>CFBundleShortVersionString</key>
  <string>${versionLabel}</string>
  <key>CFBundleExecutable</key>
  <string>Rubato</string>
</dict>
</plist>
`;
  await writeFile(path.join(appDir, "Contents/Info.plist"), infoPlist, "utf8");
  const binPath = path.join(macosDir, "Rubato");
  await writeFile(binPath, `#!/bin/sh\necho "Rubato ${versionLabel}"\n`, "utf8");
  await chmod(binPath, 0o755);
  await writeFile(path.join(resDir, "version.txt"), versionLabel, "utf8");
  await symlink("version.txt", path.join(resDir, "current-version.txt"));

  const zipPath = path.join(dir, `Rubato-${versionLabel}-arm64.zip`);
  execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", appDir, zipPath]);
  const zipBytes = await readFile(zipPath);
  const sha512 = createHash("sha512").update(zipBytes).digest("base64");
  return { zipPath, zipBytes, sha512, size: zipBytes.length };
}

before(async () => {
  if (!IS_MACOS) return;
  workDir = await mkdtemp(path.join(tmpdir(), "rubato-mac-installer-test-"));
  buildOutDir = path.join(workDir, "out");
  execFileSync("bash", [BUILD_SCRIPT, "--unsigned", "--version", "0.99.0", "--output-dir", buildOutDir], {
    stdio: "pipe",
    timeout: 120_000,
  });
  appBundlePath = path.join(buildOutDir, "Install Rubato.app");
  installerBin = path.join(appBundlePath, "Contents/MacOS/Install Rubato");
  dmgPath = path.join(buildOutDir, "Rubato-Installer.dmg");
});

after(async () => {
  if (workDir) {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("macOS installer: builds universal arm64+x86_64 app and compact DMG containing Install Rubato.app", { skip: !IS_MACOS }, async () => {
  const lipoOut = execFileSync("/usr/bin/lipo", ["-info", installerBin], { encoding: "utf8" });
  assert.match(lipoOut, /arm64/, `Expected arm64 slice in universal binary: ${lipoOut}`);
  assert.match(lipoOut, /x86_64/, `Expected x86_64 slice in universal binary: ${lipoOut}`);

  const dmgStat = await stat(dmgPath);
  assert.ok(dmgStat.size > 100_000, `DMG unexpectedly small: ${dmgStat.size}`);
  assert.ok(dmgStat.size < 5 * 1024 * 1024, `DMG exceeded lightweight 5 MB bound: ${dmgStat.size}`);

  const plist = await readFile(path.join(appBundlePath, "Contents/Info.plist"), "utf8");
  assert.match(plist, /app\.rubato\.installer/);
  assert.match(plist, /<string>0\.99\.0<\/string>/);

  const mountPoint = path.join(workDir, "mnt-dmg");
  await mkdir(mountPoint, { recursive: true });
  execFileSync("/usr/bin/hdiutil", ["attach", dmgPath, "-nobrowse", "-readonly", "-mountpoint", mountPoint], {
    stdio: "pipe",
  });
  try {
    const entries = await readdir(mountPoint);
    assert.ok(entries.includes("Install Rubato.app"), `Expected Install Rubato.app in DMG, got: ${entries.join(", ")}`);
    const mountedPlist = await readFile(path.join(mountPoint, "Install Rubato.app/Contents/Info.plist"), "utf8");
    assert.match(mountedPlist, /app\.rubato\.installer/);
  } finally {
    execFileSync("/usr/bin/hdiutil", ["detach", mountPoint, "-force"], { stdio: "pipe" });
  }
});

test("macOS installer: parses live latest-mac.yml format, fallbacks, and rejects invalid feeds", { skip: !IS_MACOS }, async () => {
  const validFeed = [
    "version: 0.1.43",
    "files:",
    "  - url: Rubato-0.1.43-arm64.zip",
    "    sha512: mFC0z5ehROSWZFbpXugiDJyupfOc4mbbNG0U4vylHQW4wzdZZVNA5TgH9vwSTRpt8oMHAnJF5NFFkpbEXQaURQ==",
    "    size: 416593733",
    "  - url: Rubato-0.1.43-arm64.dmg",
    "    sha512: cJt/PGyX00R5M1q/erstWfwrj2DOBZwKijGh+AODgVd5K7tcec5F8g3QLmLMXg2nwDrh8lDa5LWJmIllC9iSfQ==",
    "    size: 407759421",
    "path: Rubato-0.1.43-arm64.zip",
    "sha512: mFC0z5ehROSWZFbpXugiDJyupfOc4mbbNG0U4vylHQW4wzdZZVNA5TgH9vwSTRpt8oMHAnJF5NFFkpbEXQaURQ==",
    "releaseDate: '2026-12-09T04:11:01.491Z'",
    "",
  ].join("\n");

  const validPath = path.join(workDir, "valid-latest-mac.yml");
  await writeFile(validPath, validFeed, "utf8");
  const validRes = await runInstaller(["--parse-feed", validPath]);
  assert.equal(validRes.code, 0, validRes.stderr);
  const parsed = parseLastJSON(validRes.stdout);
  assert.equal(parsed.version, "0.1.43");
  assert.equal(parsed.path, "Rubato-0.1.43-arm64.zip");
  assert.equal(parsed.size, 416593733);
  assert.equal(parsed.filesCount, 2);
  assert.equal(
    parsed.sha512,
    "mFC0z5ehROSWZFbpXugiDJyupfOc4mbbNG0U4vylHQW4wzdZZVNA5TgH9vwSTRpt8oMHAnJF5NFFkpbEXQaURQ=="
  );

  // CRLF + quoted values + fallback to files[] entry when top-level path/sha512 absent
  const fallbackFeed = [
    'version: "0.2.0"',
    "files:",
    "  - url: 'Rubato-0.2.0-arm64.zip'",
    "    sha512: 'mFC0z5ehROSWZFbpXugiDJyupfOc4mbbNG0U4vylHQW4wzdZZVNA5TgH9vwSTRpt8oMHAnJF5NFFkpbEXQaURQ=='",
    "    size: 123456",
  ].join("\r\n");
  const fallbackPath = path.join(workDir, "fallback-latest-mac.yml");
  await writeFile(fallbackPath, fallbackFeed, "utf8");
  const fallbackRes = await runInstaller(["--parse-feed", fallbackPath]);
  assert.equal(fallbackRes.code, 0, fallbackRes.stderr);
  const parsedFallback = parseLastJSON(fallbackRes.stdout);
  assert.equal(parsedFallback.version, "0.2.0");
  assert.equal(parsedFallback.path, "Rubato-0.2.0-arm64.zip");
  assert.equal(parsedFallback.size, 123456);

  // Reject non-.zip path
  const dmgOnlyPath = path.join(workDir, "dmg-only.yml");
  await writeFile(
    dmgOnlyPath,
    "version: 0.1.43\npath: Rubato-0.1.43-arm64.dmg\nsha512: mFC0z5ehROSWZFbpXugiDJyupfOc4mbbNG0U4vylHQW4wzdZZVNA5TgH9vwSTRpt8oMHAnJF5NFFkpbEXQaURQ==\n"
  );
  const dmgOnlyRes = await runInstaller(["--parse-feed", dmgOnlyPath]);
  assert.notEqual(dmgOnlyRes.code, 0);
  assert.match(dmgOnlyRes.stderr, /\.zip/i);

  // Reject malformed sha512 length
  const badShaPath = path.join(workDir, "bad-sha.yml");
  await writeFile(badShaPath, "version: 0.1.43\npath: Rubato-0.1.43-arm64.zip\nsha512: not-valid-sha512\n");
  const badShaRes = await runInstaller(["--parse-feed", badShaPath]);
  assert.notEqual(badShaRes.code, 0);
  assert.match(badShaRes.stderr, /sha512/i);
});

test("macOS installer: verifies SHA-512 match and rejects mismatch", { skip: !IS_MACOS }, async () => {
  const samplePath = path.join(workDir, "sample.bin");
  const payload = Buffer.from("rubato-installer-integrity-check-payload\n", "utf8");
  await writeFile(samplePath, payload);
  const expected = createHash("sha512").update(payload).digest("base64");
  const wrong = createHash("sha512").update(Buffer.from("tampered-payload", "utf8")).digest("base64");

  const okRes = await runInstaller(["--verify-sha512", samplePath, expected]);
  assert.equal(okRes.code, 0, okRes.stderr);
  assert.equal(parseLastJSON(okRes.stdout).ok, true);

  const badRes = await runInstaller(["--verify-sha512", samplePath, wrong]);
  assert.equal(badRes.code, 2, `Expected exit code 2 on mismatch, got ${badRes.code}`);
  const badJson = parseLastJSON(badRes.stdout);
  assert.equal(badJson.ok, false);
  assert.equal(badJson.expected, wrong);
  assert.equal(badJson.actual, expected);
});

test("macOS installer: Intel architecture guard blocks cleanly with bilingual guidance", { skip: !IS_MACOS }, async () => {
  const koRes = await runInstaller(["--check-arch", "--simulate-arch", "intel", "--lang", "ko"]);
  assert.equal(koRes.code, 3);
  const koJson = parseLastJSON(koRes.stdout);
  assert.equal(koJson.architecture, "intel");
  assert.equal(koJson.supported, false);
  assert.match(koJson.title, /Apple Silicon/);
  assert.match(koJson.message, /Intel/);

  const enRes = await runInstaller(["--check-arch", "--simulate-arch", "intel", "--lang", "en"]);
  assert.equal(enRes.code, 3);
  const enJson = parseLastJSON(enRes.stdout);
  assert.equal(enJson.supported, false);
  assert.match(enJson.title, /Apple Silicon Mac Required/);
  assert.match(enJson.message, /M1 or later/);

  // Full headless run on simulated Intel fails fast before any network or disk activity
  const headlessRes = await runInstaller([
    "--headless",
    "--simulate-arch",
    "intel",
    "--feed-url",
    "http://127.0.0.1:1/never-called/latest-mac.yml",
    "--install-dir",
    path.join(workDir, "intel-dest"),
    "--no-launch",
  ]);
  assert.equal(headlessRes.code, 3);
  assert.equal(parseLastJSON(headlessRes.stdout).error, "unsupportedArchitecture");
});

test("macOS installer: end-to-end 2-hop redirect -> download -> SHA-512 -> ditto extract -> atomic install & upgrade & mismatch safety", { skip: !IS_MACOS }, async () => {
  const pkgV1 = await createDummyRubatoZip(workDir, "9.1.0");
  const pkgV2 = await createDummyRubatoZip(workDir, "9.2.0");

  let activeTag = "v9.1.0";
  let activePkg = pkgV1;
  let corruptPayload = false;
  const requestedPaths = [];

  const server = createServer((req, res) => {
    const reqPath = (req.url || "/").split("?")[0];
    requestedPaths.push(reqPath);

    // Hop 0 -> Hop 1 (tag-pinned GitHub-like URL)
    if (reqPath === "/releases/latest/download/latest-mac.yml") {
      res.writeHead(302, { Location: `/releases/download/${activeTag}/latest-mac.yml` });
      res.end();
      return;
    }

    // Hop 1 -> Hop 2 (signed per-asset CDN UUID blob URL, mirroring release-assets.githubusercontent.com)
    if (reqPath === `/releases/download/${activeTag}/latest-mac.yml`) {
      res.writeHead(302, {
        Location: `/github-production-release-asset/1351079201/50e5f33c-674e-4582-bbd9-b40feb5dfbb9?token=test`,
      });
      res.end();
      return;
    }

    // Hop 2: serve YAML body
    if (reqPath === "/github-production-release-asset/1351079201/50e5f33c-674e-4582-bbd9-b40feb5dfbb9") {
      const version = activeTag.replace(/^v/, "");
      const yaml = [
        `version: ${version}`,
        "files:",
        `  - url: Rubato-${version}-arm64.zip`,
        `    sha512: ${activePkg.sha512}`,
        `    size: ${activePkg.size}`,
        `path: Rubato-${version}-arm64.zip`,
        `sha512: ${activePkg.sha512}`,
        "",
      ].join("\n");
      res.writeHead(200, { "Content-Type": "text/yaml; charset=utf-8" });
      res.end(yaml);
      return;
    }

    // Tag-pinned zip download (also redirects to a blob URL, matching GitHub)
    if (reqPath === "/releases/download/v9.1.0/Rubato-9.1.0-arm64.zip") {
      res.writeHead(302, { Location: "/cdn-zip/v9-1-0-blob" });
      res.end();
      return;
    }
    if (reqPath === "/releases/download/v9.2.0/Rubato-9.2.0-arm64.zip") {
      res.writeHead(302, { Location: "/cdn-zip/v9-2-0-blob" });
      res.end();
      return;
    }

    if (reqPath === "/cdn-zip/v9-1-0-blob" || reqPath === "/cdn-zip/v9-2-0-blob") {
      const body = corruptPayload ? Buffer.from("corrupted-zip-bytes") : activePkg.zipBytes;
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Length": String(body.length),
      });
      res.end(body);
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const feedUrl = `http://127.0.0.1:${port}/releases/latest/download/latest-mac.yml`;
  const destDir = path.join(workDir, "Applications-mock");
  await mkdir(destDir, { recursive: true });

  try {
    // 1. Fresh install v9.1.0
    const res1 = await runInstaller([
      "--headless",
      "--feed-url",
      feedUrl,
      "--install-dir",
      destDir,
      "--no-launch",
    ]);
    assert.equal(res1.code, 0, `Fresh install failed: ${res1.stderr}\n${res1.stdout}`);
    const out1 = parseLastJSON(res1.stdout);
    assert.equal(out1.ok, true);
    assert.equal(out1.version, "9.1.0");
    assert.equal(out1.payloadUrl, `http://127.0.0.1:${port}/releases/download/v9.1.0/Rubato-9.1.0-arm64.zip`);
    assert.equal(out1.launched, false);
    assert.ok(
      requestedPaths.includes("/releases/download/v9.1.0/Rubato-9.1.0-arm64.zip"),
      `Expected tag-pinned payload request, saw: ${requestedPaths.join(", ")}`
    );

    // Verify bundle, symlink preservation, and executable permission preservation
    const installedApp = path.join(destDir, "Rubato.app");
    const installedVer = await readFile(path.join(installedApp, "Contents/Resources/version.txt"), "utf8");
    assert.equal(installedVer, "9.1.0");
    const linkStat = await lstat(path.join(installedApp, "Contents/Resources/current-version.txt"));
    assert.ok(linkStat.isSymbolicLink(), "ditto must preserve symlinks inside Rubato.app");
    assert.equal(await readlink(path.join(installedApp, "Contents/Resources/current-version.txt")), "version.txt");
    const binStat = await stat(path.join(installedApp, "Contents/MacOS/Rubato"));
    assert.ok((binStat.mode & 0o111) !== 0, "ditto must preserve executable permissions");

    // 2. Upgrade in-place to v9.2.0 and confirm no leftover staging/backup artifacts
    activeTag = "v9.2.0";
    activePkg = pkgV2;
    const res2 = await runInstaller([
      "--headless",
      "--feed-url",
      feedUrl,
      "--install-dir",
      destDir,
      "--no-launch",
    ]);
    assert.equal(res2.code, 0, `Upgrade install failed: ${res2.stderr}\n${res2.stdout}`);
    const out2 = parseLastJSON(res2.stdout);
    assert.equal(out2.version, "9.2.0");
    assert.equal(await readFile(path.join(installedApp, "Contents/Resources/version.txt"), "utf8"), "9.2.0");
    const destEntries = await readdir(destDir);
    assert.deepEqual(destEntries, ["Rubato.app"], `Expected clean install dir, found: ${destEntries.join(", ")}`);

    // 3. Corrupted download (SHA-512 mismatch) must abort BEFORE extracting and preserve existing v9.2.0
    corruptPayload = true;
    const res3 = await runInstaller([
      "--headless",
      "--feed-url",
      feedUrl,
      "--install-dir",
      destDir,
      "--no-launch",
    ]);
    assert.equal(res3.code, 2, `Expected checksum mismatch exit code 2, got ${res3.code}`);
    assert.equal(parseLastJSON(res3.stdout).error, "checksumMismatch");
    assert.equal(
      await readFile(path.join(installedApp, "Contents/Resources/version.txt"), "utf8"),
      "9.2.0",
      "Existing Rubato.app must remain untouched after SHA-512 failure"
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("macOS installer: live smoke check against GitHub latest-mac.yml", {
  skip: !IS_MACOS || process.env.RUBATO_LIVE_NETWORK_TEST !== "1",
}, async () => {
  const res = await runInstaller(["--check-feed"]);
  assert.equal(res.code, 0, `Live feed check failed: ${res.stderr}`);
  const data = parseLastJSON(res.stdout);
  assert.match(data.version, /^\d+\.\d+\.\d+/);
  assert.match(data.path, /\.zip$/);
  assert.match(
    data.payloadUrl,
    /^https:\/\/github\.com\/keepitmello\/Rubato\/releases\/download\/v[^/]+\/Rubato-.*-arm64\.zip$/
  );
  assert.equal(Buffer.from(data.sha512, "base64").length, 64);
});

test("macOS build script: handles empty ORIG_KEYCHAINS under /bin/bash 3.2 set -u, strips data: prefix on CSC_LINK, and checks notarytool JSON status", {
  skip: !IS_MACOS,
}, async () => {
  const mockRoot = await mkdtemp(path.join(tmpdir(), "rubato-mac-sign-reg-"));
  const binDir = path.join(mockRoot, "bin");
  const outAccepted = path.join(mockRoot, "out-accepted");
  const outInvalid = path.join(mockRoot, "out-invalid");
  const logFile = path.join(mockRoot, "calls.log");
  const decodedP12Copy = path.join(mockRoot, "decoded.p12");
  await mkdir(binDir, { recursive: true });

  const writeStub = async (name, body) => {
    const p = path.join(binDir, name);
    await writeFile(p, `#!/bin/sh\n${body}\n`, "utf8");
    await chmod(p, 0o755);
  };

  // Stub swiftc/lipo/strip/codesign/security/xcrun so build-macos-installer.sh runs fast under /bin/bash 3.2
  await writeStub(
    "swiftc",
    `
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi
  shift
done
printf '#!/bin/sh\\necho stub\\n' > "$out"
chmod 755 "$out"
`
  );
  await writeStub(
    "lipo",
    `
if [ "$1" = "-create" ]; then
  out=""
  while [ $# -gt 0 ]; do
    if [ "$1" = "-output" ]; then out="$2"; shift 2; continue; fi
    shift
  done
  printf '#!/bin/sh\\necho uni\\n' > "$out"
  chmod 755 "$out"
else
  echo "Architectures in the fat file: stub are: x86_64 arm64"
fi
`
  );
  await writeStub("strip", "exit 0");
  await writeStub("codesign", `echo "codesign $*" >> "${logFile}"`);
  await writeStub(
    "security",
    `
echo "security $*" >> "${logFile}"
case "$1" in
  list-keychains)
    # Return EMPTY user keychain list on read (no -s) to test bash 3.2 set -u empty ORIG_KEYCHAINS
    exit 0
    ;;
  import)
    cp "$2" "${decodedP12Copy}"
    exit 0
    ;;
  find-identity)
    echo '  1) DEADBEEF "Developer ID Application: Rubato Test (TEAM123)"'
    exit 0
    ;;
  *)
    exit 0
    ;;
esac
`
  );
  await writeStub(
    "xcrun",
    `
echo "xcrun $*" >> "${logFile}"
if [ "$1" = "--show-sdk-path" ]; then
  echo "/fake/MacOSX.sdk"
  exit 0
fi
if [ "$1" = "notarytool" ] && [ "$2" = "submit" ]; then
  if [ "\${MOCK_NOTARY_STATUS:-Accepted}" = "Invalid" ]; then
    echo '{"status":"Invalid","id":"notary-bad-42","message":"Package Invalid"}'
  else
    echo '{"status":"Accepted","id":"notary-ok-99","message":"Processing complete"}'
  fi
  exit 0
fi
if [ "$1" = "notarytool" ] && [ "$2" = "log" ]; then
  echo '{"issues":[{"message":"Mock unsigned nested binary"}]}'
  exit 0
fi
if [ "$1" = "stapler" ]; then
  exit 0
fi
exit 0
`
  );

  const rawP12Payload = "FAKE-P12-BINARY-CONTENT-12345";
  const cscDataUri = `data:application/x-pkcs12;base64,${Buffer.from(rawP12Payload, "utf8").toString("base64")}`;
  const fakeP8B64 = Buffer.from("-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n", "utf8").toString("base64");

  const baseEnv = {
    ...process.env,
    PATH: `${binDir}:/usr/bin:/bin`,
    CSC_LINK: cscDataUri,
    CSC_KEY_PASSWORD: "secret",
    APPLE_API_KEY: fakeP8B64,
    APPLE_API_KEY_ID: "KEYID123",
    APPLE_API_ISSUER: "ISSUER123",
  };

  try {
    // 1. Accepted path under /bin/bash 3.2 with empty ORIG_KEYCHAINS and data: URI CSC_LINK
    await execFileAsync(
      "/bin/bash",
      [BUILD_SCRIPT, "--require-signing", "--skip-dmg", "--version", "0.99.1", "--output-dir", outAccepted],
      { env: { ...baseEnv, MOCK_NOTARY_STATUS: "Accepted" }, timeout: 30_000 }
    );

    assert.equal(
      await readFile(decodedP12Copy, "utf8"),
      rawP12Payload,
      "CSC_LINK data:...;base64, prefix must be stripped before base64 decoding"
    );
    const calls1 = await readFile(logFile, "utf8");
    assert.match(calls1, /security list-keychains -d user -s .*rubato-installer-signing\.keychain-db/);
    assert.match(calls1, /security delete-keychain .*rubato-installer-signing\.keychain-db/);
    assert.match(calls1, /xcrun notarytool submit .* --wait --output-format json/);
    assert.match(calls1, /xcrun stapler staple /);

    // 2. Invalid notarization status must fetch notarytool log and fail BEFORE stapler
    await writeFile(logFile, "", "utf8");
    let failedErr = null;
    try {
      await execFileAsync(
        "/bin/bash",
        [BUILD_SCRIPT, "--require-signing", "--skip-dmg", "--version", "0.99.1", "--output-dir", outInvalid],
        { env: { ...baseEnv, MOCK_NOTARY_STATUS: "Invalid" }, timeout: 30_000 }
      );
    } catch (err) {
      failedErr = err;
    }
    assert.ok(failedErr, "Expected build-macos-installer.sh to fail when notarytool returns Invalid");
    assert.match(failedErr.stderr, /notarization failed/i);
    assert.match(failedErr.stderr, /Mock unsigned nested binary/);
    const calls2 = await readFile(logFile, "utf8");
    assert.match(calls2, /xcrun notarytool log notary-bad-42/);
    assert.doesNotMatch(calls2, /xcrun stapler staple/, "Must not run stapler after Invalid notarization");
  } finally {
    await rm(mockRoot, { recursive: true, force: true });
  }
});
