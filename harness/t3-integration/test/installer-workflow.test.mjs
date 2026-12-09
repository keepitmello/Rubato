import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INTEGRATION_DIR = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(INTEGRATION_DIR, "../..");

const WORKFLOW_PATH = path.join(REPO_ROOT, ".github/workflows/build-installer.yml");
const README_KO_PATH = path.join(REPO_ROOT, "README.md");
const README_EN_PATH = path.join(REPO_ROOT, "README.en.md");

const MAC_DOWNLOAD_URL =
  "https://github.com/keepitmello/Rubato/releases/download/installer/Rubato-Installer.dmg";
const WIN_DOWNLOAD_URL =
  "https://github.com/keepitmello/Rubato/releases/download/installer/Rubato-Installer.exe";

test("build-installer.yml: exists, defines macOS + Windows + non-latest publish jobs, and supports dry_run", () => {
  assert.ok(existsSync(WORKFLOW_PATH), `Missing workflow: ${WORKFLOW_PATH}`);
  const yml = readFileSync(WORKFLOW_PATH, "utf8");

  // Triggers & dry_run input
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /\bdry_run:/);
  assert.match(yml, /skip_macos:/);
  assert.match(yml, /skip_windows:/);
  assert.match(yml, /permissions:\s*\n\s*contents:\s*write/);

  // macOS job: runs on macos-15, tests + builds + signs/notarizes + uploads Rubato-Installer.dmg
  assert.match(yml, /macos-installer:/);
  assert.match(yml, /runs-on:\s*macos-15/);
  assert.match(yml, /build-macos-installer\.sh/);
  assert.match(yml, /CSC_LINK:\s*\$\{\{\s*secrets\.CSC_LINK\s*\}\}/);
  assert.match(yml, /CSC_KEY_PASSWORD:\s*\$\{\{\s*secrets\.CSC_KEY_PASSWORD\s*\}\}/);
  assert.match(yml, /APPLE_API_KEY:\s*\$\{\{\s*secrets\.APPLE_API_KEY\s*\}\}/);
  assert.match(yml, /APPLE_API_KEY_ID:\s*\$\{\{\s*secrets\.APPLE_API_KEY_ID\s*\}\}/);
  assert.match(yml, /APPLE_API_ISSUER:\s*\$\{\{\s*secrets\.APPLE_API_ISSUER\s*\}\}/);
  assert.match(yml, /Rubato-Installer\.dmg/);

  // Windows job: runs on windows-latest, invokes win-owner build.ps1, forwards optional signing secrets, uploads Rubato-Installer.exe
  assert.match(yml, /windows-installer:/);
  assert.match(yml, /runs-on:\s*windows-latest/);
  assert.match(yml, /\.\/harness\/t3-integration\/installer\/windows\/build\.ps1[^\n]*-PreviewDir/);
  assert.match(yml, /WIN_CSC_LINK:\s*\$\{\{\s*secrets\.WIN_CSC_LINK\s*\}\}/);
  assert.match(yml, /AZURE_TRUSTED_SIGNING_ENDPOINT:\s*\$\{\{\s*secrets\.AZURE_TRUSTED_SIGNING_ENDPOINT\s*\}\}/);
  assert.match(yml, /Rubato-Installer\.exe/);
  assert.match(yml, /Rubato-Installer-windows-previews/);

  // Publish job: fixed 'installer' tag with --latest=false (NEVER changes GitHub Latest) and guarded by !inputs.dry_run
  assert.match(yml, /publish-installer:/);
  assert.match(yml, /!inputs\.dry_run/);
  assert.match(yml, /gh release create installer[\s\S]*?--latest=false/);
  assert.match(yml, /gh release upload installer[\s\S]*?--clobber/);
  assert.match(yml, /gh release edit installer --latest=false/);
  assert.doesNotMatch(yml, /--latest=true/, "Installer workflow must never mark the installer tag as Latest");
});

test("build-installer.yml: referenced scripts exist in repository", () => {
  assert.ok(
    existsSync(path.join(INTEGRATION_DIR, "installer/macos/build-macos-installer.sh")),
    "macOS build script must exist"
  );
  assert.ok(
    existsSync(path.join(INTEGRATION_DIR, "installer/macos/dmg/make-dmg.sh")),
    "macOS styled DMG helper must exist"
  );
  assert.ok(
    existsSync(path.join(INTEGRATION_DIR, "installer/windows/build.ps1")),
    "Windows build.ps1 script must exist"
  );
  assert.ok(
    existsSync(path.join(INTEGRATION_DIR, "installer/windows/tests/run-core-tests.sh")),
    "Windows cross-platform core test script must exist"
  );
});

test("README.md and README.en.md: expose prominent direct download links for macOS and Windows installers", () => {
  const ko = readFileSync(README_KO_PATH, "utf8");
  const en = readFileSync(README_EN_PATH, "utf8");

  for (const [name, content] of [
    ["README.md", ko],
    ["README.en.md", en],
  ]) {
    assert.ok(content.includes(MAC_DOWNLOAD_URL), `${name} must link directly to ${MAC_DOWNLOAD_URL}`);
    assert.ok(content.includes(WIN_DOWNLOAD_URL), `${name} must link directly to ${WIN_DOWNLOAD_URL}`);
    assert.ok(
      content.includes("https://github.com/keepitmello/Rubato/releases"),
      `${name} should retain secondary Releases link`
    );
    // Ensure direct download buttons appear near the top of the README (within first 15 lines)
    const top = content.split(/\r?\n/).slice(0, 15).join("\n");
    assert.ok(top.includes(MAC_DOWNLOAD_URL), `${name} must show macOS direct download near top`);
    assert.ok(top.includes(WIN_DOWNLOAD_URL), `${name} must show Windows direct download near top`);
  }

  // SmartScreen guidance present in both languages
  assert.match(ko, /추가 정보/);
  assert.match(en, /SmartScreen/i);
});
